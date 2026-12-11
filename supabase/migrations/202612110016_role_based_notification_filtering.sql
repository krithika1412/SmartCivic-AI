-- SmartCivic AI — Migration 0016: Role-Based Notification Filtering & Authorization
-- 1. Adds `target_role` column to `public.notifications` without deleting any existing records.
-- 2. Backfills `target_role` across existing notification history by event/recipient role.
-- 3. Updates DB trigger `notify_on_complaint_submitted` and RPC `submit_citizen_resolution_verification`
--    to populate `target_role` accurately.
-- 4. Enforces role-based notification filtering and officer complaint-scope authorization in RLS.

-- ============================================================================
-- 1. Add target_role column and composite index on public.notifications
-- ============================================================================
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS target_role text
  CHECK (target_role IS NULL OR target_role IN ('citizen', 'officer', 'department_head', 'supervisor', 'admin'));

CREATE INDEX IF NOT EXISTS idx_notifications_user_role_unread
  ON public.notifications (user_id, target_role, is_read, created_at DESC);

-- ============================================================================
-- 2. Backfill target_role on existing notification history (no rows deleted)
-- ============================================================================
UPDATE public.notifications n
   SET target_role = 'citizen'
 WHERE n.target_role IS NULL
   AND (
     n.title LIKE 'Complaint Submitted:%'
     OR n.title LIKE 'AI Analysis Completed:%'
     OR n.title ~ '^Complaint .+ (Triaged|Assigned|Submitted)$'
     OR n.title LIKE 'Officer Accepted:%'
     OR n.title LIKE 'Work Started:%'
     OR n.title LIKE 'Your Complaint Has Been Resolved!%'
     OR n.title LIKE 'Complaint % Put On Hold'
     OR n.title LIKE 'Complaint % Rejected'
     OR n.title LIKE 'Complaint Closed:%'
     OR (n.title LIKE 'Complaint Reopened:%' AND n.notification_type = 'status_update')
     OR n.title LIKE 'Feedback Requested:%'
     OR n.title LIKE 'Additional Information Requested:%'
     OR n.title LIKE 'Officer Update on %'
     OR n.title LIKE 'Officer Assigned for %'
     OR n.title LIKE 'Escalation Update:%'
     OR n.title LIKE 'Supervisor Reviewed Verification:%'
     OR n.title LIKE 'Complaint % Escalated'
     OR n.notification_type IN ('feedback_request', 'info_request', 'resolution')
   );

UPDATE public.notifications n
   SET target_role = 'officer'
 WHERE n.target_role IS NULL
   AND (
     n.title LIKE 'New Ticket Assigned:%'
     OR n.title LIKE '[HIGH PRIORITY] Assigned %'
     OR n.title LIKE 'Ticket Assigned:%'
     OR n.title LIKE 'Potential Duplicate Suggestion:%'
     OR n.title LIKE 'Duplicate Complaint Linked:%'
     OR n.title LIKE 'Supporting Report Received:%'
     OR n.title LIKE 'SLA Warning:%'
     OR n.title LIKE 'Action Required — Reopened:%'
     OR n.title LIKE 'Work Approved:%'
     OR n.title LIKE 'Supervisor Escalation Response:%'
     OR n.title LIKE 'Complaint Cancelled:%'
   );

UPDATE public.notifications n
   SET target_role = 'department_head'
 WHERE n.target_role IS NULL
   AND (
     n.title LIKE '[HIGH PRIORITY] Department Ticket %'
     OR n.title LIKE 'Department Ticket Routed:%'
   );

UPDATE public.notifications n
   SET target_role = 'supervisor'
 WHERE n.target_role IS NULL
   AND (
     n.title LIKE '[HIGH SEVERITY ESCALATION]%'
     OR n.title LIKE 'Escalated Complaint:%'
     OR n.title LIKE 'Approved Escalation:%'
     OR n.title LIKE 'Routing Review Alert:%'
     OR n.title LIKE 'Unacknowledged Ticket Escalated:%'
     OR n.title LIKE 'SLA Breach Escalation%'
     OR n.title LIKE 'Disputed Partial Resolution:%'
     OR n.title LIKE 'Assistance / Reassignment Requested:%'
     OR n.title LIKE 'Repeated Unresolved Complaint:%'
   );

UPDATE public.notifications n
   SET target_role = 'admin'
 WHERE n.target_role IS NULL
   AND (
     n.title LIKE 'Central Routing Review Needed:%'
     OR n.title LIKE 'Unassigned Department Ticket:%'
   );

-- Fall back remaining rows strictly using recipient's current DB role (or 'citizen' if complaint owner)
UPDATE public.notifications n
   SET target_role = COALESCE(
     (
       SELECT CASE
                WHEN c.citizen_id = n.user_id
                     AND NOT EXISTS (
                       SELECT 1 FROM public.officers o
                        WHERE o.user_id = n.user_id AND o.is_active = true
                     )
                THEN 'citizen'
                ELSE u.role
              END
         FROM public.users u
         LEFT JOIN public.complaints c ON c.id = n.complaint_id
        WHERE u.id = n.user_id
     ),
     'citizen'
   )
 WHERE n.target_role IS NULL;

-- ============================================================================
-- 3. Tag citizen submission trigger notification with target_role = 'citizen'
-- ============================================================================
CREATE OR REPLACE FUNCTION public.notify_on_complaint_submitted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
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
    NEW.citizen_id,
    NEW.id,
    format('Complaint Submitted: %s', NEW.complaint_number),
    format('Your complaint "%s" has been received and queued for AI analysis.', NEW.title),
    'info',
    'citizen',
    false
  );
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 4. Tag citizen verification reopen/dispute alerts with recipient staff role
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

-- ============================================================================
-- 5. Enforce role-based notification SELECT isolation & officer scope in RLS
-- ============================================================================
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notifications_select_own_or_admin" ON public.notifications;
CREATE POLICY "notifications_select_own_or_admin" ON public.notifications
  FOR SELECT TO authenticated
  USING (
    public.is_db_admin()
    OR (
      user_id = auth.uid()
      AND (target_role IS NULL OR target_role = public.get_db_user_role())
      AND (
        public.get_db_user_role() <> 'officer'
        OR complaint_id IS NULL
        OR public.can_access_complaint(complaint_id)
      )
    )
  );
