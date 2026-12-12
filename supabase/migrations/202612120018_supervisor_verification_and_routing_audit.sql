-- SmartCivic AI — Migration 0018: Supervisor Resolution Verification Workflow & Routing Audit
-- Backward-compatible additive migration. Preserves existing tables, triggers, RPCs, and RLS policies.
--
-- Enforces:
--   1. Dedicated Supervisor verification audit columns on public.complaints
--      (supervisor_verification_status, supervisor_verified_by, supervisor_verified_at, supervisor_verification_remarks).
--   2. Officers CANNOT directly mark complaints as finally verified ('closed') or directly resolve ('resolved')
--      without Supervisor verification; officers submit completed work as 'awaiting_verification'
--      (Pending Supervisor Verification).
--   3. Automatic SECURITY DEFINER notification dispatch to active in-scope Zone Supervisors whenever a
--      complaint enters 'awaiting_verification' (Pending Supervisor Verification).
--   4. Citizen resolution verification / feedback unlocks ONLY after Supervisor approval (status IN ('resolved', 'closed')
--      and supervisor_verification_status <> 'pending').

-- ============================================================================
-- 1. Add Supervisor Verification Tracking Columns to public.complaints
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS supervisor_verification_status text NOT NULL DEFAULT 'not_requested'
    CHECK (supervisor_verification_status IN ('not_requested', 'pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS supervisor_verified_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supervisor_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS supervisor_verification_remarks text;

CREATE INDEX IF NOT EXISTS idx_complaints_supervisor_verification
  ON public.complaints (zone_id, status, supervisor_verification_status);

-- ============================================================================
-- 2. BEFORE UPDATE Trigger: Enforce Officer -> Pending Supervisor Verification -> Supervisor Verified / Reopened
-- ============================================================================
CREATE OR REPLACE FUNCTION public.enforce_supervisor_verification_workflow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  -- Trusted migrations, service_role backend, and DB Admins pass through
  IF auth.uid() IS NULL OR public.is_db_admin() THEN
    RETURN NEW;
  END IF;

  SELECT u.role INTO v_role
    FROM public.users u
   WHERE u.id = auth.uid();

  -- Citizens are strictly guarded by trg_complaints_enforce_staff_scope + _citizen_rpc_verification_context
  IF v_role IS NULL OR v_role = 'citizen' THEN
    IF NEW.supervisor_verification_status IS DISTINCT FROM OLD.supervisor_verification_status
       OR NEW.supervisor_verified_by IS DISTINCT FROM OLD.supervisor_verified_by
       OR NEW.supervisor_verified_at IS DISTINCT FROM OLD.supervisor_verified_at
       OR NEW.supervisor_verification_remarks IS DISTINCT FROM OLD.supervisor_verification_remarks THEN
      RAISE EXCEPTION 'Citizens cannot modify supervisor verification audit fields.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  -- Officers cannot bypass Supervisor Verification or tamper with supervisor decision fields
  IF v_role = 'officer' THEN
    IF NEW.supervisor_verification_status IN ('approved', 'rejected')
       OR NEW.supervisor_verified_by IS DISTINCT FROM OLD.supervisor_verified_by
       OR NEW.supervisor_verified_at IS DISTINCT FROM OLD.supervisor_verified_at
       OR NEW.supervisor_verification_remarks IS DISTINCT FROM OLD.supervisor_verification_remarks THEN
      RAISE EXCEPTION 'Only an authorized Zone Supervisor or Admin may approve or reject resolution verification.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
      RAISE EXCEPTION 'Officers cannot directly close or finalize a complaint; submit completed work for Supervisor Verification.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.status = 'resolved'
       AND OLD.status IS DISTINCT FROM 'resolved'
       AND COALESCE(OLD.supervisor_verification_status, 'not_requested') <> 'approved' THEN
      RAISE EXCEPTION 'Officers must submit completed work for Supervisor Verification (awaiting_verification) instead of marking it resolved directly.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.status = 'awaiting_verification' AND OLD.status IS DISTINCT FROM 'awaiting_verification' THEN
      NEW.supervisor_verification_status := 'pending';
      NEW.supervisor_verified_by := NULL;
      NEW.supervisor_verified_at := NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- Supervisors verifying completed field work
  IF v_role = 'supervisor' THEN
    IF NOT public.is_supervisor_active(auth.uid()) THEN
      RAISE EXCEPTION 'Inactive supervisor accounts cannot verify or reject complaint resolutions.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.supervisor_verification_status = 'approved'
       AND OLD.supervisor_verification_status IS DISTINCT FROM 'approved' THEN
      IF OLD.status NOT IN ('awaiting_verification', 'resolved', 'in_progress', 'escalated') THEN
        RAISE EXCEPTION 'Cannot approve resolution verification while complaint status is %.', OLD.status
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF NEW.status NOT IN ('resolved', 'closed') THEN
        RAISE EXCEPTION 'Approving resolution verification must set status to resolved or closed.'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      NEW.supervisor_verified_by := auth.uid();
      NEW.supervisor_verified_at := COALESCE(NEW.supervisor_verified_at, now());
      NEW.resolved_at := COALESCE(NEW.resolved_at, now());
    ELSIF NEW.supervisor_verification_status = 'rejected'
          AND OLD.supervisor_verification_status IS DISTINCT FROM 'rejected' THEN
      IF NEW.status <> 'reopened' THEN
        RAISE EXCEPTION 'Rejecting a resolution must return the complaint to reopened status.'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF NEW.supervisor_verification_remarks IS NULL OR char_length(btrim(NEW.supervisor_verification_remarks)) < 5 THEN
        RAISE EXCEPTION 'Mandatory supervisor remarks (minimum 5 characters) are required when rejecting a resolution.'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      NEW.supervisor_verified_by := auth.uid();
      NEW.supervisor_verified_at := now();
      NEW.resolved_at := NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- Department heads retain existing management controls, but cannot impersonate supervisor verification actor
  IF v_role = 'department_head' THEN
    IF NEW.supervisor_verified_by IS NOT NULL AND NEW.supervisor_verified_by IS DISTINCT FROM OLD.supervisor_verified_by THEN
      NEW.supervisor_verified_by := auth.uid();
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_supervisor_verification_guard ON public.complaints;
CREATE TRIGGER trg_complaints_supervisor_verification_guard
  BEFORE UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_supervisor_verification_workflow();

REVOKE ALL ON FUNCTION public.enforce_supervisor_verification_workflow() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. AFTER UPDATE Trigger: Notify Active In-Scope Zone Supervisors When Pending Verification
-- ============================================================================
CREATE OR REPLACE FUNCTION public.notify_supervisors_on_verification_pending()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sup record;
  v_notified uuid[] := ARRAY[]::uuid[];
  v_summary text;
BEGIN
  IF NEW.status <> 'awaiting_verification' OR OLD.status = 'awaiting_verification' THEN
    RETURN NEW;
  END IF;

  v_summary := COALESCE(
    NULLIF(btrim(NEW.work_completion_summary), ''),
    'Field officer uploaded completion evidence and requested supervisor verification.'
  );

  FOR v_sup IN
    SELECT DISTINCT u.id AS supervisor_user_id
      FROM public.users u
     WHERE u.role = 'supervisor'
       AND public.is_supervisor_active(u.id) = true
       AND (
         public.is_supervisor_in_scope(u.id, NEW.zone_id, NEW.ward_id, NEW.assigned_department_id)
         OR EXISTS (
           SELECT 1
             FROM public.officers off_rec
            WHERE off_rec.id = NEW.assigned_officer_id
              AND off_rec.escalation_supervisor_id = u.id
         )
       )
  LOOP
    IF NOT (v_sup.supervisor_user_id = ANY(v_notified)) THEN
      v_notified := array_append(v_notified, v_sup.supervisor_user_id);
      IF NOT EXISTS (
        SELECT 1
          FROM public.notifications n
         WHERE n.user_id = v_sup.supervisor_user_id
           AND n.complaint_id = NEW.id
           AND n.target_role = 'supervisor'
           AND n.title = format('Verification Required: %s', NEW.complaint_number)
           AND n.created_at > now() - interval '2 minutes'
      ) THEN
        INSERT INTO public.notifications (
          user_id,
          complaint_id,
          title,
          message,
          notification_type,
          target_role,
          is_read
        )
        VALUES (
          v_sup.supervisor_user_id,
          NEW.id,
          format('Verification Required: %s', NEW.complaint_number),
          format(
            '%s submitted completion proof for verification: %s',
            NEW.category,
            left(v_summary, 280)
          ),
          'status_update',
          'supervisor',
          false
        );
      END IF;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_notify_supervisors_verification ON public.complaints;
CREATE TRIGGER trg_complaints_notify_supervisors_verification
  AFTER UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_supervisors_on_verification_pending();

REVOKE ALL ON FUNCTION public.notify_supervisors_on_verification_pending() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. Update Citizen Resolution Verification RPC to Require Supervisor Approval
--    (Preserves _citizen_rpc_verification_context from migration 0017)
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

  IF v_comp.status NOT IN ('resolved', 'closed')
     OR COALESCE(v_comp.supervisor_verification_status, 'not_requested') = 'pending' THEN
    RAISE EXCEPTION 'Feedback and verification unlock only after Supervisor Verification approval.';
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

  INSERT INTO public._citizen_rpc_verification_context (
    txid,
    complaint_id,
    citizen_id,
    verification_outcome
  )
  VALUES (
    pg_current_xact_id(),
    p_complaint_id,
    v_caller,
    p_verification_outcome
  )
  ON CONFLICT (txid, complaint_id) DO UPDATE
    SET citizen_id = EXCLUDED.citizen_id,
        verification_outcome = EXCLUDED.verification_outcome;

  UPDATE public.complaints
     SET status = v_next_status,
         citizen_verification_status = p_verification_outcome,
         reopen_count = CASE WHEN v_should_reopen THEN v_comp.reopen_count + 1 ELSE v_comp.reopen_count END
   WHERE id = p_complaint_id;

  DELETE FROM public._citizen_rpc_verification_context
   WHERE txid = pg_current_xact_id()
     AND complaint_id = p_complaint_id;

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

  IF p_verification_outcome IN ('not_resolved', 'partially_resolved') THEN
    FOR v_staff_rec IN
      SELECT DISTINCT
             o.user_id,
             CASE
               WHEN o.id = v_comp.assigned_officer_id THEN 'officer'
               WHEN u.role IN ('department_head', 'supervisor') THEN u.role
               ELSE 'supervisor'
             END AS target_role
        FROM public.officers o
        JOIN public.users u ON u.id = o.user_id
       WHERE o.is_active = true
         AND (
           o.id = v_comp.assigned_officer_id
           OR (u.role = 'department_head' AND public.is_department_in_scope(v_comp.assigned_department_id, o.department_id))
           OR (
             u.role = 'supervisor'
             AND public.is_supervisor_active(u.id)
             AND (
               public.is_supervisor_in_scope(u.id, v_comp.zone_id, v_comp.ward_id, v_comp.assigned_department_id)
               OR o.user_id IN (
                 SELECT o2.escalation_supervisor_id FROM public.officers o2 WHERE o2.id = v_comp.assigned_officer_id
               )
             )
           )
         )
      UNION
      SELECT DISTINCT
             sa.user_id,
             'supervisor' AS target_role
        FROM public.supervisor_assignments sa
       WHERE sa.is_active = true
         AND public.is_supervisor_active(sa.user_id)
         AND public.is_supervisor_in_scope(sa.user_id, v_comp.zone_id, v_comp.ward_id, v_comp.assigned_department_id)
    LOOP
      IF NOT (v_staff_rec.user_id = ANY(v_notified)) THEN
        v_notified := array_append(v_notified, v_staff_rec.user_id);
        INSERT INTO public.notifications (
          user_id,
          complaint_id,
          title,
          message,
          notification_type,
          target_role,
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
          v_staff_rec.target_role,
          false
        );
      END IF;
    END LOOP;
  END IF;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_citizen_resolution_verification(uuid, text, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_citizen_resolution_verification(uuid, text, integer, text, boolean) TO authenticated;
