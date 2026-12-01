-- SmartCivic AI — Migration 0013: Citizen Resolution Verification, Feedback Cycles, and Dispute Review

-- ============================================================================
-- 1. Extend complaint_media media_purpose for citizen dispute supporting photos
-- ============================================================================
ALTER TABLE public.complaint_media
  DROP CONSTRAINT IF EXISTS complaint_media_media_purpose_check;

ALTER TABLE public.complaint_media
  ADD CONSTRAINT complaint_media_media_purpose_check CHECK (
    media_purpose IN (
      'citizen_evidence',
      'citizen_dispute',
      'officer_inspection',
      'officer_resolution'
    )
  );

-- ============================================================================
-- 2. Track Resolution Cycles & Citizen Verification Status on public.complaints
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS resolution_cycle integer NOT NULL DEFAULT 1
    CHECK (resolution_cycle >= 1),
  ADD COLUMN IF NOT EXISTS citizen_verification_status text NOT NULL DEFAULT 'pending'
    CHECK (
      citizen_verification_status IN (
        'pending',
        'accepted',
        'partially_resolved',
        'not_resolved'
      )
    ),
  ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0
    CHECK (reopen_count >= 0);

-- ============================================================================
-- 3. Extend public.complaint_feedback for Resolution Outcomes & Cycles
-- ============================================================================
ALTER TABLE public.complaint_feedback
  DROP CONSTRAINT IF EXISTS uq_complaint_feedback_citizen;

ALTER TABLE public.complaint_feedback
  ADD COLUMN IF NOT EXISTS verification_outcome text NOT NULL DEFAULT 'accepted'
    CHECK (verification_outcome IN ('accepted', 'partially_resolved', 'not_resolved')),
  ADD COLUMN IF NOT EXISTS resolution_cycle integer NOT NULL DEFAULT 1
    CHECK (resolution_cycle >= 1),
  ADD COLUMN IF NOT EXISTS reopened_complaint boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS supervisor_review_status text NOT NULL DEFAULT 'none'
    CHECK (
      supervisor_review_status IN (
        'none',
        'pending_review',
        'confirmed_reopen',
        'closed_after_review'
      )
    ),
  ADD COLUMN IF NOT EXISTS supervisor_reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supervisor_review_notes text,
  ADD COLUMN IF NOT EXISTS supervisor_reviewed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_complaint_feedback_cycle
  ON public.complaint_feedback (complaint_id, citizen_id, resolution_cycle);

-- Supervisors and Admins can update disputed feedback review fields
DROP POLICY IF EXISTS "complaint_feedback_update_supervisor_admin" ON public.complaint_feedback;
CREATE POLICY "complaint_feedback_update_supervisor_admin" ON public.complaint_feedback
  FOR UPDATE TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() = 'supervisor'
      AND public.can_access_complaint(complaint_id)
    )
  )
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() = 'supervisor'
      AND public.can_access_complaint(complaint_id)
    )
  );

-- ============================================================================
-- 4. Atomic Citizen Resolution Verification RPC (enforces ownership, 1-per-cycle, reopen, & notifications)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.submit_citizen_resolution_verification(
  p_complaint_id uuid,
  p_verification_outcome text,
  p_rating integer,
  p_feedback_text text DEFAULT NULL,
  p_reopen_if_not_resolved boolean DEFAULT true
)
RETURNS public.complaint_feedback
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_comp public.complaints%ROWTYPE;
  v_inserted public.complaint_feedback%ROWTYPE;
  v_should_reopen boolean := false;
  v_next_status text;
  v_supervisor_status text := 'none';
  v_remark text;
  v_staff_rec record;
  v_notified uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_verification_outcome NOT IN ('accepted', 'partially_resolved', 'not_resolved') THEN
    RAISE EXCEPTION 'Invalid verification outcome.';
  END IF;

  IF p_rating < 1 OR p_rating > 5 THEN
    RAISE EXCEPTION 'Rating must be between 1 and 5.';
  END IF;

  SELECT * INTO v_comp
    FROM public.complaints
   WHERE id = p_complaint_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found.';
  END IF;

  IF v_comp.citizen_id <> v_caller THEN
    RAISE EXCEPTION 'Unauthorized: only the reporting citizen may verify this resolution.';
  END IF;

  IF v_comp.status NOT IN ('resolved', 'closed', 'awaiting_verification') THEN
    RAISE EXCEPTION 'Feedback and verification unlock only after complaint resolution.';
  END IF;

  IF p_verification_outcome IN ('not_resolved', 'partially_resolved')
     AND (p_feedback_text IS NULL OR char_length(btrim(p_feedback_text)) < 5) THEN
    RAISE EXCEPTION 'Please enter comments (minimum 5 characters) explaining why the issue is unresolved or partial.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.complaint_feedback cf
     WHERE cf.complaint_id = p_complaint_id
       AND cf.citizen_id = v_caller
       AND cf.resolution_cycle = v_comp.resolution_cycle
  ) THEN
    RAISE EXCEPTION 'Feedback has already been submitted for this resolution cycle.';
  END IF;

  IF p_verification_outcome = 'not_resolved' AND p_reopen_if_not_resolved THEN
    v_should_reopen := true;
    v_next_status := 'reopened';
    v_supervisor_status := 'pending_review';
  ELSIF p_verification_outcome = 'partially_resolved' THEN
    v_next_status := v_comp.status;
    v_supervisor_status := 'pending_review';
  ELSE
    v_next_status := 'closed';
  END IF;

  INSERT INTO public.complaint_feedback (
    complaint_id,
    citizen_id,
    rating,
    feedback_text,
    verification_outcome,
    resolution_cycle,
    reopened_complaint,
    supervisor_review_status
  )
  VALUES (
    p_complaint_id,
    v_caller,
    p_rating,
    NULLIF(btrim(COALESCE(p_feedback_text, '')), ''),
    p_verification_outcome,
    v_comp.resolution_cycle,
    v_should_reopen,
    v_supervisor_status
  )
  RETURNING * INTO v_inserted;

  UPDATE public.complaints
     SET status = v_next_status,
         citizen_verification_status = p_verification_outcome,
         reopen_count = CASE WHEN v_should_reopen THEN v_comp.reopen_count + 1 ELSE v_comp.reopen_count END
   WHERE id = p_complaint_id;

  v_remark := format(
    'Citizen verification (cycle %s): %s (rating %s/5). %s',
    v_comp.resolution_cycle,
    replace(p_verification_outcome, '_', ' '),
    p_rating,
    COALESCE(NULLIF(btrim(p_feedback_text), ''), 'Verified by citizen.')
  );

  INSERT INTO public.complaint_history (
    complaint_id,
    changed_by,
    old_status,
    new_status,
    remarks
  )
  VALUES (
    p_complaint_id,
    v_caller,
    v_comp.status,
    v_next_status,
    v_remark
  );

  -- Notify assigned officer, department head(s), and zone supervisor when reopened or disputed
  IF p_verification_outcome IN ('not_resolved', 'partially_resolved') THEN
    FOR v_staff_rec IN
      SELECT DISTINCT o.user_id
        FROM public.officers o
        JOIN public.users u ON u.id = o.user_id
       WHERE o.is_active = true
         AND (
           o.id = v_comp.assigned_officer_id
           OR (u.role = 'department_head' AND public.is_department_in_scope(v_comp.assigned_department_id, o.department_id))
           OR (u.role = 'supervisor' AND (o.zone_id = v_comp.zone_id OR o.user_id IN (
             SELECT o2.escalation_supervisor_id FROM public.officers o2 WHERE o2.id = v_comp.assigned_officer_id
           )))
         )
    LOOP
      IF NOT (v_staff_rec.user_id = ANY(v_notified)) THEN
        v_notified := array_append(v_notified, v_staff_rec.user_id);
        INSERT INTO public.notifications (
          user_id,
          complaint_id,
          title,
          message,
          notification_type,
          is_read
        )
        VALUES (
          v_staff_rec.user_id,
          p_complaint_id,
          CASE
            WHEN v_should_reopen THEN format('Complaint Reopened by Citizen: %s', v_comp.complaint_number)
            ELSE format('Disputed Partial Resolution: %s', v_comp.complaint_number)
          END,
          v_remark,
          CASE WHEN v_should_reopen THEN 'escalation' ELSE 'alert' END,
          false
        );
      END IF;
    END LOOP;
  END IF;

  RETURN v_inserted;
END;
$$;

-- Automatically advance resolution_cycle when a reopened complaint is resolved again
CREATE OR REPLACE FUNCTION public.advance_resolution_cycle_on_reresolve()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'resolved'
     AND OLD.status IS DISTINCT FROM 'resolved'
     AND EXISTS (
       SELECT 1
         FROM public.complaint_feedback cf
        WHERE cf.complaint_id = NEW.id
          AND cf.resolution_cycle = OLD.resolution_cycle
     ) THEN
    NEW.resolution_cycle := OLD.resolution_cycle + 1;
    NEW.citizen_verification_status := 'pending';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_advance_resolution_cycle ON public.complaints;
CREATE TRIGGER trg_complaints_advance_resolution_cycle
  BEFORE UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.advance_resolution_cycle_on_reresolve();
