-- SmartCivic AI — Migration 0010: Department Head & Supervisor Governance Scopes and Approval Controls

-- ============================================================================
-- 1. Optional Supervisor Multi-Scope Assignments (wards, zones, or departments)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.supervisor_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  zone_id uuid REFERENCES public.zones(id) ON DELETE CASCADE,
  ward_id uuid REFERENCES public.wards(id) ON DELETE CASCADE,
  department_id uuid REFERENCES public.departments(id) ON DELETE CASCADE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_supervisor_assignment_scope CHECK (
    zone_id IS NOT NULL OR ward_id IS NOT NULL OR department_id IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_supervisor_assignments_user_id
  ON public.supervisor_assignments (user_id, is_active);

ALTER TABLE public.supervisor_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "supervisor_assignments_select_own_or_admin" ON public.supervisor_assignments;
CREATE POLICY "supervisor_assignments_select_own_or_admin" ON public.supervisor_assignments
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_db_admin());

DROP POLICY IF EXISTS "supervisor_assignments_admin_manage" ON public.supervisor_assignments;
CREATE POLICY "supervisor_assignments_admin_manage" ON public.supervisor_assignments
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 2. Escalation Approval & Review Tracking on complaint_escalations
-- ============================================================================
ALTER TABLE public.complaint_escalations
  ADD COLUMN IF NOT EXISTS escalated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'resolved')),
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS review_notes text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

DROP POLICY IF EXISTS "complaint_escalations_update_head_supervisor_admin" ON public.complaint_escalations;
CREATE POLICY "complaint_escalations_update_head_supervisor_admin" ON public.complaint_escalations
  FOR UPDATE TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('department_head', 'supervisor')
      AND (escalated_to = auth.uid() OR public.can_access_complaint(complaint_id))
    )
  )
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('department_head', 'supervisor')
      AND (escalated_to = auth.uid() OR public.can_access_complaint(complaint_id))
    )
  );

-- ============================================================================
-- 3. Helper: Check whether a zone/ward/department matches supervisor scope
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_supervisor_in_scope(
  p_supervisor_user_id uuid,
  p_zone_id uuid,
  p_ward_id uuid,
  p_department_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.officers o
     WHERE o.user_id = p_supervisor_user_id
       AND o.is_active = true
       AND (p_zone_id IS NULL OR p_zone_id = o.zone_id)
       AND (o.ward_id IS NULL OR p_ward_id = o.ward_id)
       AND (
         o.department_id IS NULL
         OR p_department_id IS NULL
         OR public.is_department_in_scope(p_department_id, o.department_id)
       )
  )
  OR EXISTS (
    SELECT 1
      FROM public.supervisor_assignments sa
     WHERE sa.user_id = p_supervisor_user_id
       AND sa.is_active = true
       AND (sa.zone_id IS NULL OR p_zone_id = sa.zone_id)
       AND (sa.ward_id IS NULL OR p_ward_id = sa.ward_id)
       AND (
         sa.department_id IS NULL
         OR public.is_department_in_scope(p_department_id, sa.department_id)
       )
  );
$$;

-- Upgrade can_view_officer and can_access_complaint to honor supervisor_assignments
CREATE OR REPLACE FUNCTION public.can_view_officer(
  p_target_user_id uuid,
  p_target_dept_id uuid,
  p_target_zone_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_target_user_id = auth.uid()
     OR public.is_db_admin()
     OR (
       public.get_db_user_role() IN ('department_head', 'supervisor', 'officer')
       AND EXISTS (
         SELECT 1
           FROM public.officers me
          WHERE me.user_id = auth.uid()
            AND me.is_active = true
            AND (
              public.is_department_in_scope(p_target_dept_id, me.department_id)
              OR (public.get_db_user_role() = 'supervisor' AND p_target_zone_id = me.zone_id)
            )
       )
     )
     OR (
       public.get_db_user_role() = 'supervisor'
       AND public.is_supervisor_in_scope(auth.uid(), p_target_zone_id, NULL, p_target_dept_id)
     );
$$;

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
         OR (u.role = 'citizen' AND c.citizen_id = auth.uid())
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

-- ============================================================================
-- 4. Trigger Guard: Prevent Cross-Department / Cross-Zone Assignment Tampering
-- ============================================================================
CREATE OR REPLACE FUNCTION public.enforce_staff_complaint_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_my_dept_id uuid;
  v_target_dept_id uuid;
  v_target_zone_id uuid;
  v_target_ward_id uuid;
BEGIN
  -- Service role / internal automation / admin bypass
  IF auth.uid() IS NULL OR public.is_db_admin() THEN
    RETURN NEW;
  END IF;

  v_role := public.get_db_user_role();

  IF v_role = 'officer' THEN
    IF NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id
       OR NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id THEN
      RAISE EXCEPTION 'Officers cannot directly reassign tickets across officers or departments; submit a reassignment request instead.';
    END IF;
    RETURN NEW;
  END IF;

  IF v_role = 'department_head' THEN
    SELECT o.department_id INTO v_my_dept_id
      FROM public.officers o
     WHERE o.user_id = auth.uid()
       AND o.is_active = true
     LIMIT 1;

    IF v_my_dept_id IS NULL THEN
      RAISE EXCEPTION 'Department head has no active department assignment.';
    END IF;

    IF NEW.assigned_department_id IS DISTINCT FROM OLD.assigned_department_id THEN
      IF NOT public.is_department_in_scope(NEW.assigned_department_id, v_my_dept_id) THEN
        RAISE EXCEPTION 'Department head cannot assign complaint outside their department scope.';
      END IF;
    END IF;

    IF NEW.assigned_officer_id IS NOT NULL
       AND NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id THEN
      SELECT o.department_id INTO v_target_dept_id
        FROM public.officers o
       WHERE o.id = NEW.assigned_officer_id
         AND o.is_active = true
       LIMIT 1;

      IF v_target_dept_id IS NULL
         OR NOT public.is_department_in_scope(v_target_dept_id, v_my_dept_id) THEN
        RAISE EXCEPTION 'Department head cannot assign an inactive officer or an officer from another department.';
      END IF;
    END IF;
  END IF;

  IF v_role = 'supervisor' THEN
    IF NEW.assigned_officer_id IS NOT NULL
       AND NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id THEN
      SELECT o.department_id, o.zone_id, o.ward_id
        INTO v_target_dept_id, v_target_zone_id, v_target_ward_id
        FROM public.officers o
       WHERE o.id = NEW.assigned_officer_id
         AND o.is_active = true
       LIMIT 1;

      IF v_target_dept_id IS NULL THEN
        RAISE EXCEPTION 'Cannot assign inactive or nonexistent officer.';
      END IF;

      IF NOT (
        public.is_supervisor_in_scope(auth.uid(), v_target_zone_id, v_target_ward_id, v_target_dept_id)
        OR public.can_access_complaint(OLD.id)
      ) THEN
        RAISE EXCEPTION 'Supervisor cannot assign an officer outside their authorized scope.';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_enforce_staff_scope ON public.complaints;
CREATE TRIGGER trg_complaints_enforce_staff_scope
  BEFORE UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_staff_complaint_scope();

-- ============================================================================
-- 5. Allow supervisors & department heads to contact scoped staff via notifications
-- ============================================================================
DROP POLICY IF EXISTS "notifications_insert_staff_scoped" ON public.notifications;
CREATE POLICY "notifications_insert_staff_scoped" ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND complaint_id IS NOT NULL
      AND public.can_access_complaint(complaint_id)
    )
    OR (
      public.get_db_user_role() IN ('supervisor', 'department_head')
      AND complaint_id IS NULL
      AND EXISTS (
        SELECT 1
          FROM public.users target_u
          JOIN public.officers target_o ON target_o.user_id = target_u.id AND target_o.is_active = true
         WHERE target_u.id = notifications.user_id
           AND target_u.role IN ('officer', 'department_head', 'supervisor')
           AND public.can_view_officer(target_u.id, target_o.department_id, target_o.zone_id)
      )
    )
  );
