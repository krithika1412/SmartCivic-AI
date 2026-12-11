-- Migration 0017: Zone-Wide Supervisor Access Across All Departments (Hardened)
-- Proposed migration: review before applying in Supabase SQL Editor.
-- Enforces:
--   1. Strict non-null zone_id for all supervisors (no zone_id IS NULL wildcard access).
--   2. Zone-wide supervisors (ward_id IS NULL, department_id IS NULL) access all departments in their assigned zone.
--   3. Inactive supervisors cannot retain access via supervisor_assignments or complaint_escalations.
--   4. Department heads remain strictly isolated to OLD and NEW assigned_department_id within is_department_in_scope().
--   5. Supervisor updates validate NEW.(zone_id, ward_id, assigned_department_id) and target officer scope without bypass.
--   6. Explicit pre-flight checks for existing NULL zone_ids and duplicate supervisor_assignments before constraints/indexes.

-- ============================================================================
-- 1. Allow NULL department_id on public.officers ONLY for role = 'supervisor'
--    and require non-null zone_id for every staff profile
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'officers'
      AND column_name = 'department_id'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.officers
      ALTER COLUMN department_id DROP NOT NULL;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_officer_department_requirement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  IF NEW.zone_id IS NULL THEN
    RAISE EXCEPTION 'zone_id is required for all officers, department heads, and supervisors.';
  END IF;

  IF NEW.department_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT u.role INTO v_role
  FROM public.users u
  WHERE u.id = NEW.user_id;

  IF COALESCE(v_role, 'officer') <> 'supervisor' THEN
    RAISE EXCEPTION 'department_id is required for role %. Only zone-wide supervisors may omit department_id.', COALESCE(v_role, 'unknown');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_officers_require_department_for_non_supervisors ON public.officers;
CREATE TRIGGER trg_officers_require_department_for_non_supervisors
  BEFORE INSERT OR UPDATE ON public.officers
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_officer_department_requirement();

REVOKE ALL ON FUNCTION public.enforce_officer_department_requirement() FROM PUBLIC, anon, authenticated;

-- Prevent switching a zone-wide supervisor (department_id IS NULL) to officer or department_head
-- without assigning a department_id first.
CREATE OR REPLACE FUNCTION public.enforce_user_role_change_department_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role IN ('officer', 'department_head') AND NEW.role IS DISTINCT FROM OLD.role THEN
    IF EXISTS (
      SELECT 1
      FROM public.officers o
      WHERE o.user_id = NEW.id
        AND o.department_id IS NULL
    ) THEN
      RAISE EXCEPTION 'Assign a department_id to the staff profile before changing role to %.', NEW.role;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_require_dept_on_role_change ON public.users;
CREATE TRIGGER trg_users_require_dept_on_role_change
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_user_role_change_department_check();

REVOKE ALL ON FUNCTION public.enforce_user_role_change_department_check() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 2. Pre-flight data integrity checks for supervisor_assignments (never silently delete)
--    Enforce non-null zone_id and create unique scope index
-- ============================================================================
DO $$
DECLARE
  v_null_zone_count integer := 0;
  v_dup_count integer := 0;
BEGIN
  SELECT COUNT(*) INTO v_null_zone_count
  FROM public.supervisor_assignments
  WHERE zone_id IS NULL;

  IF v_null_zone_count > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce non-null zone_id on supervisor_assignments: % existing row(s) have zone_id IS NULL. Assign explicit zone_id values before re-running this migration.',
      v_null_zone_count;
  END IF;

  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT
      user_id,
      zone_id,
      COALESCE(ward_id, '00000000-0000-0000-0000-000000000000'::uuid) AS norm_ward,
      COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid) AS norm_dept
    FROM public.supervisor_assignments
    GROUP BY 1, 2, 3, 4
    HAVING COUNT(*) > 1
  ) dup_groups;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION
      'Cannot create uq_supervisor_assignments_scope: % duplicate supervisor_assignments scope group(s) found. Resolve duplicates explicitly before re-running this migration.',
      v_dup_count;
  END IF;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'supervisor_assignments'
      AND column_name = 'zone_id'
      AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE public.supervisor_assignments
      ALTER COLUMN zone_id SET NOT NULL;
  END IF;
END;
$$;

ALTER TABLE public.supervisor_assignments
  DROP CONSTRAINT IF EXISTS chk_supervisor_assignments_zone_required;
ALTER TABLE public.supervisor_assignments
  ADD CONSTRAINT chk_supervisor_assignments_zone_required CHECK (zone_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS uq_supervisor_assignments_scope
  ON public.supervisor_assignments (
    user_id,
    zone_id,
    COALESCE(ward_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS idx_supervisor_assignments_zone_active
  ON public.supervisor_assignments (zone_id, is_active)
  WHERE is_active = true;

-- ============================================================================
-- 3. Canonical supervisor activation & strict zone-isolated scope checks
-- ============================================================================
-- Canonical activation rule:
--   A supervisor is active ONLY if:
--     1. users.role = 'supervisor'
--     2. At least one active officers row exists (is_active = true) and ZERO inactive officers rows exist
--     3. If supervisor_assignments rows exist for the user, at least one row has is_active = true
CREATE OR REPLACE FUNCTION public.is_supervisor_active(
  p_supervisor_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = p_supervisor_user_id
        AND u.role = 'supervisor'
    )
    AND EXISTS (
      SELECT 1
      FROM public.officers o_act
      WHERE o_act.user_id = p_supervisor_user_id
        AND o_act.is_active = true
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.officers o_inactive
      WHERE o_inactive.user_id = p_supervisor_user_id
        AND o_inactive.is_active = false
    )
    AND (
      NOT EXISTS (
        SELECT 1
        FROM public.supervisor_assignments sa_any
        WHERE sa_any.user_id = p_supervisor_user_id
      )
      OR EXISTS (
        SELECT 1
        FROM public.supervisor_assignments sa_act
        WHERE sa_act.user_id = p_supervisor_user_id
          AND sa_act.is_active = true
      )
    );
$$;

REVOKE ALL ON FUNCTION public.is_supervisor_active(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_supervisor_active(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_supervisor_in_scope(
  p_supervisor_user_id uuid,
  p_zone_id uuid,
  p_ward_id uuid DEFAULT NULL,
  p_department_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p_zone_id IS NOT NULL
    AND public.is_supervisor_active(p_supervisor_user_id)
    AND (
      -- When supervisor_assignments rows exist, ONLY active supervisor_assignments govern scope
      -- (prevents falling back to officers over deactivated supervisor_assignments rows).
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM public.supervisor_assignments sa_any
          WHERE sa_any.user_id = p_supervisor_user_id
        ) THEN EXISTS (
          SELECT 1
          FROM public.supervisor_assignments sa
          WHERE sa.user_id = p_supervisor_user_id
            AND sa.is_active = true
            AND sa.zone_id IS NOT NULL
            AND p_zone_id = sa.zone_id
            AND (
              sa.ward_id IS NULL
              OR (p_ward_id IS NOT NULL AND p_ward_id = sa.ward_id)
            )
            AND (
              sa.department_id IS NULL
              OR (p_department_id IS NOT NULL AND public.is_department_in_scope(p_department_id, sa.department_id))
            )
        )
        -- If no supervisor_assignments row exists yet, use the active officers zone scope.
        ELSE EXISTS (
          SELECT 1
          FROM public.officers o
          WHERE o.user_id = p_supervisor_user_id
            AND o.is_active = true
            AND o.zone_id IS NOT NULL
            AND p_zone_id = o.zone_id
            AND (
              o.ward_id IS NULL
              OR (p_ward_id IS NOT NULL AND p_ward_id = o.ward_id)
            )
            AND (
              o.department_id IS NULL
              OR (p_department_id IS NOT NULL AND public.is_department_in_scope(p_department_id, o.department_id))
            )
        )
      END
    );
$$;

REVOKE ALL ON FUNCTION public.is_supervisor_in_scope(uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_supervisor_in_scope(uuid, uuid, uuid, uuid) TO authenticated, service_role;

-- Update can_access_complaint so inactive supervisors lose both zone-scope and escalation access immediately,
-- while preserving 0015 owner/citizen, officer, department_head, and admin rules.
CREATE OR REPLACE FUNCTION public.can_access_complaint(p_complaint_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.complaints c
      LEFT JOIN public.users u ON u.id = auth.uid()
      LEFT JOIN public.officers o ON o.user_id = auth.uid() AND o.is_active = true
     WHERE c.id = p_complaint_id
       AND (
         u.role = 'admin'
         OR c.citizen_id = auth.uid()
         OR (
           u.role = 'officer'
           AND o.id IS NOT NULL
           AND (
             c.assigned_officer_id = o.id
             OR (
               public.is_department_in_scope(c.assigned_department_id, o.department_id)
               AND (o.ward_id IS NULL OR c.ward_id = o.ward_id)
             )
           )
         )
         OR (
           u.role = 'department_head'
           AND o.id IS NOT NULL
           AND public.is_department_in_scope(c.assigned_department_id, o.department_id)
         )
         OR (
           u.role = 'supervisor'
           AND public.is_supervisor_active(auth.uid())
           AND (
             public.is_supervisor_in_scope(
               auth.uid(),
               c.zone_id,
               c.ward_id,
               c.assigned_department_id
             )
             OR EXISTS (
               SELECT 1
                 FROM public.complaint_escalations ce
                WHERE ce.complaint_id = c.id
                  AND ce.escalated_to = auth.uid()
             )
           )
         )
       )
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_complaint(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_complaint(uuid) TO authenticated, service_role;

-- ============================================================================
-- 4. RPC-only citizen resolution verification context & hardened trigger
-- ============================================================================
-- Private transaction-scoped verification proof table.
-- No privileges are granted to PUBLIC, anon, authenticated, or service_role, and RLS has zero
-- permissive policies (without FORCE ROW LEVEL SECURITY, so the migration/function owner
-- running SECURITY DEFINER RPC/trigger functions can still access it), preventing any client forgery.
CREATE TABLE IF NOT EXISTS public._citizen_rpc_verification_context (
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  complaint_id uuid NOT NULL,
  citizen_id uuid NOT NULL,
  verification_outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (txid, complaint_id)
);

ALTER TABLE public._citizen_rpc_verification_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._citizen_rpc_verification_context NO FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public._citizen_rpc_verification_context FROM PUBLIC, anon, authenticated, service_role;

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

  -- Record unforgeable transaction-local RPC proof for enforce_staff_complaint_scope()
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

  -- Immediately revoke proof so subsequent statements in the same transaction cannot reuse it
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
             AND public.is_supervisor_active(o.user_id)
             AND (
               public.is_supervisor_in_scope(o.user_id, v_comp.zone_id, v_comp.ward_id, v_comp.assigned_department_id)
               OR o.user_id IN (
                 SELECT o2.escalation_supervisor_id FROM public.officers o2 WHERE o2.id = v_comp.assigned_officer_id
               )
             )
           )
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

REVOKE ALL ON FUNCTION public.submit_citizen_resolution_verification(uuid, text, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_citizen_resolution_verification(uuid, text, integer, text, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.enforce_staff_complaint_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_dept_id uuid;
  v_ward_id uuid;
  v_zone_id uuid;
  v_target_dept_id uuid;
  v_target_ward_id uuid;
  v_target_zone_id uuid;
  v_target_active boolean;
  v_routing_changed boolean;
BEGIN
  IF auth.uid() IS NULL OR public.is_db_admin() THEN
    RETURN NEW;
  END IF;

  SELECT u.role INTO v_role
  FROM public.users u
  WHERE u.id = auth.uid();

  -- Citizens: MUST originate from submit_citizen_resolution_verification() RPC
  -- (validated via unforgeable _citizen_rpc_verification_context row for current txid),
  -- AND enforce strict column immutability + exact status transitions.
  IF v_role IS NULL OR v_role = 'citizen' THEN
    IF OLD.citizen_id <> auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized complaint modification.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public._citizen_rpc_verification_context ctx
      WHERE ctx.txid = pg_current_xact_id()
        AND ctx.complaint_id = OLD.id
        AND ctx.citizen_id = auth.uid()
        AND ctx.verification_outcome = NEW.citizen_verification_status
    ) THEN
      RAISE EXCEPTION 'Direct citizen updates on complaints are blocked; use submit_citizen_resolution_verification().'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF OLD.status NOT IN ('resolved', 'closed', 'awaiting_verification') THEN
      RAISE EXCEPTION 'Citizens can only verify or reopen complaints after resolution.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF (to_jsonb(NEW) - ARRAY['status', 'citizen_verification_status', 'reopen_count'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status', 'citizen_verification_status', 'reopen_count'])
    THEN
      RAISE EXCEPTION 'Citizens cannot modify protected complaint fields, timestamps, severity, or workflow routing.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT (
      (
        NEW.status = 'closed'
        AND NEW.reopen_count = OLD.reopen_count
        AND NEW.citizen_verification_status IN ('accepted', 'not_resolved')
      )
      OR (
        NEW.status = OLD.status
        AND NEW.reopen_count = OLD.reopen_count
        AND NEW.citizen_verification_status = 'partially_resolved'
      )
      OR (
        NEW.status = 'reopened'
        AND NEW.reopen_count = OLD.reopen_count + 1
        AND NEW.citizen_verification_status = 'not_resolved'
      )
    ) THEN
      RAISE EXCEPTION 'Unauthorized citizen status or verification transition (% -> %).', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
    END IF;

    RETURN NEW;
  END IF;

  SELECT o.department_id, o.ward_id, o.zone_id
    INTO v_dept_id, v_ward_id, v_zone_id
  FROM public.officers o
  WHERE o.user_id = auth.uid()
    AND o.is_active = true
  LIMIT 1;

  IF v_role = 'officer' THEN
    IF v_dept_id IS NULL THEN
      RAISE EXCEPTION 'Officer account is inactive or missing department scope.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id
       OR NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
       OR NEW.ward_id IS DISTINCT FROM OLD.ward_id
       OR NEW.zone_id IS DISTINCT FROM OLD.zone_id
    THEN
      RAISE EXCEPTION 'Officers cannot reassign complaints across departments, officers, or wards.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF v_role = 'department_head' THEN
    IF v_dept_id IS NULL OR NOT public.is_department_in_scope(OLD.assigned_department_id, v_dept_id) THEN
      RAISE EXCEPTION 'Department head can only update complaints assigned to their department scope.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Validate NEW.assigned_department_id even when assigned_officer_id IS NULL or unchanged
    IF NEW.assigned_department_id IS NULL
       OR NOT public.is_department_in_scope(NEW.assigned_department_id, v_dept_id) THEN
      RAISE EXCEPTION 'Department head cannot move complaints outside their authorized department scope.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_routing_changed := (
      NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
      OR NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id
    );

    IF v_routing_changed AND NEW.assigned_officer_id IS NOT NULL THEN
      SELECT o.department_id, o.ward_id, o.zone_id, o.is_active
        INTO v_target_dept_id, v_target_ward_id, v_target_zone_id, v_target_active
      FROM public.officers o
      WHERE o.id = NEW.assigned_officer_id;

      IF NOT FOUND OR v_target_active IS NOT TRUE OR v_target_dept_id IS NULL THEN
        RAISE EXCEPTION 'Target officer is inactive, missing department scope, or does not exist.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF NOT public.is_department_in_scope(v_target_dept_id, v_dept_id) THEN
        RAISE EXCEPTION 'Department head cannot assign complaints to officers outside their department.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF NOT (
        public.is_department_in_scope(NEW.assigned_department_id, v_target_dept_id)
        OR v_target_dept_id = NEW.assigned_department_id
      ) THEN
        RAISE EXCEPTION 'Target officer department does not match complaint assigned_department_id.' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  IF v_role = 'supervisor' THEN
    -- Enforce canonical supervisor activation before allowing any scope or escalation update
    IF NOT public.is_supervisor_active(auth.uid()) THEN
      RAISE EXCEPTION 'Inactive supervisor accounts cannot modify complaints.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT (
      public.is_supervisor_in_scope(auth.uid(), OLD.zone_id, OLD.ward_id, OLD.assigned_department_id)
      OR EXISTS (
        SELECT 1
        FROM public.complaint_escalations ce
        WHERE ce.complaint_id = OLD.id
          AND ce.escalated_to = auth.uid()
      )
    ) THEN
      RAISE EXCEPTION 'Supervisor can only update complaints within their assigned zone/scope.' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Validate NEW.zone_id, NEW.ward_id, and NEW.assigned_department_id whenever ANY changes
    IF NEW.zone_id IS DISTINCT FROM OLD.zone_id
       OR NEW.ward_id IS DISTINCT FROM OLD.ward_id
       OR NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id
    THEN
      IF NOT public.is_supervisor_in_scope(auth.uid(), NEW.zone_id, NEW.ward_id, NEW.assigned_department_id) THEN
        RAISE EXCEPTION 'Supervisor cannot move complaint zone, ward, or department outside their authorized scope.' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;

    v_routing_changed := (
      NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
      OR NEW.zone_id IS DISTINCT FROM OLD.zone_id
      OR NEW.ward_id IS DISTINCT FROM OLD.ward_id
      OR NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id
    );

    -- Validate target officer whenever assigned_officer_id or routing fields change (no bypass when unchanged)
    IF v_routing_changed AND NEW.assigned_officer_id IS NOT NULL THEN
      SELECT o.department_id, o.ward_id, o.zone_id, o.is_active
        INTO v_target_dept_id, v_target_ward_id, v_target_zone_id, v_target_active
      FROM public.officers o
      WHERE o.id = NEW.assigned_officer_id;

      IF NOT FOUND OR v_target_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Target officer is inactive or does not exist.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF v_target_dept_id IS NULL OR v_target_zone_id IS NULL THEN
        RAISE EXCEPTION 'Target officer must belong to a specific department and zone.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF NOT public.is_supervisor_in_scope(auth.uid(), v_target_zone_id, v_target_ward_id, v_target_dept_id) THEN
        RAISE EXCEPTION 'Supervisor cannot assign complaints to officers outside their zone/ward/department scope.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF NEW.zone_id IS NULL OR v_target_zone_id <> NEW.zone_id THEN
        RAISE EXCEPTION 'Target officer zone does not match complaint zone_id.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF v_target_ward_id IS NOT NULL AND NEW.ward_id IS NOT NULL AND v_target_ward_id <> NEW.ward_id THEN
        RAISE EXCEPTION 'Target officer ward does not match complaint ward_id.' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF NEW.assigned_department_id IS NOT NULL AND NOT (
        public.is_department_in_scope(NEW.assigned_department_id, v_target_dept_id)
        OR v_target_dept_id = NEW.assigned_department_id
      ) THEN
        RAISE EXCEPTION 'Target officer department does not match complaint assigned_department_id.' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unsupported role % for complaint update.', v_role USING ERRCODE = 'insufficient_privilege';
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_staff_complaint_scope() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. Idempotently synchronize existing supervisor officer profiles into supervisor_assignments
-- ============================================================================
INSERT INTO public.supervisor_assignments (user_id, zone_id, ward_id, department_id, is_active)
SELECT o.user_id, o.zone_id, o.ward_id, o.department_id, o.is_active
FROM public.officers o
JOIN public.users u ON u.id = o.user_id
WHERE u.role = 'supervisor'
  AND o.zone_id IS NOT NULL
ON CONFLICT DO NOTHING;
