-- SmartCivic AI — Migration 0003: Row Level Security (RLS) Policies
-- All authorization checks read verified records from public.users and public.officers.
-- Client-supplied JWT metadata or frontend role claims are NEVER trusted.

-- ============================================================================
-- Helper functions (SECURITY DEFINER with locked search_path)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_db_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.role
    FROM public.users u
   WHERE u.id = auth.uid()
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_db_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_db_user_role() = 'admin', false);
$$;

CREATE OR REPLACE FUNCTION public.get_my_officer_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id
    FROM public.officers o
   WHERE o.user_id = auth.uid()
     AND o.is_active = true
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_department_in_scope(p_target_dept_id uuid, p_my_dept_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_target_dept_id IS NOT NULL
     AND p_my_dept_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.departments d
        WHERE d.id = p_target_dept_id
          AND (d.id = p_my_dept_id OR d.main_department_id = p_my_dept_id)
     );
$$;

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
             (
               o.id IS NOT NULL
               AND c.zone_id = o.zone_id
               AND (
                 o.department_id IS NULL
                 OR public.is_department_in_scope(c.assigned_department_id, o.department_id)
               )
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
-- Enable RLS on all 15 tables
-- ============================================================================
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.officers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_ward_mapping ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sla_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.complaint_escalations ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 1. users policies
-- ============================================================================
DROP POLICY IF EXISTS "users_select_policy" ON public.users;
CREATE POLICY "users_select_policy" ON public.users
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_db_admin()
    OR public.get_db_user_role() IN ('department_head', 'supervisor')
    OR (
      public.get_db_user_role() = 'officer'
      AND (
        role IN ('officer', 'supervisor', 'department_head')
        OR EXISTS (
          SELECT 1 FROM public.complaints c
           WHERE c.citizen_id = public.users.id
             AND public.can_access_complaint(c.id)
        )
      )
    )
  );

DROP POLICY IF EXISTS "users_update_own_or_admin" ON public.users;
CREATE POLICY "users_update_own_or_admin" ON public.users
  FOR UPDATE TO authenticated
  USING (id = auth.uid() OR public.is_db_admin())
  WITH CHECK (id = auth.uid() OR public.is_db_admin());

DROP POLICY IF EXISTS "users_admin_insert_delete" ON public.users;
CREATE POLICY "users_admin_insert_delete" ON public.users
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 2, 3, 4, 12, 13, 14: Reference / Configuration tables
-- ============================================================================
DROP POLICY IF EXISTS "zones_select_authenticated" ON public.zones;
CREATE POLICY "zones_select_authenticated" ON public.zones
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "zones_admin_manage" ON public.zones;
CREATE POLICY "zones_admin_manage" ON public.zones
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

DROP POLICY IF EXISTS "wards_select_authenticated" ON public.wards;
CREATE POLICY "wards_select_authenticated" ON public.wards
  FOR SELECT TO authenticated USING (is_active = true OR public.is_db_admin());

DROP POLICY IF EXISTS "wards_admin_manage" ON public.wards;
CREATE POLICY "wards_admin_manage" ON public.wards
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

DROP POLICY IF EXISTS "departments_select_authenticated" ON public.departments;
CREATE POLICY "departments_select_authenticated" ON public.departments
  FOR SELECT TO authenticated USING (is_active = true OR public.is_db_admin());

DROP POLICY IF EXISTS "departments_admin_manage" ON public.departments;
CREATE POLICY "departments_admin_manage" ON public.departments
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

DROP POLICY IF EXISTS "categories_select_authenticated" ON public.complaint_categories;
CREATE POLICY "categories_select_authenticated" ON public.complaint_categories
  FOR SELECT TO authenticated USING (active = true OR public.is_db_admin());

DROP POLICY IF EXISTS "categories_admin_manage" ON public.complaint_categories;
CREATE POLICY "categories_admin_manage" ON public.complaint_categories
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

DROP POLICY IF EXISTS "dept_ward_mapping_select_authenticated" ON public.department_ward_mapping;
CREATE POLICY "dept_ward_mapping_select_authenticated" ON public.department_ward_mapping
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "dept_ward_mapping_admin_manage" ON public.department_ward_mapping;
CREATE POLICY "dept_ward_mapping_admin_manage" ON public.department_ward_mapping
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

DROP POLICY IF EXISTS "sla_rules_select_authenticated" ON public.sla_rules;
CREATE POLICY "sla_rules_select_authenticated" ON public.sla_rules
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "sla_rules_admin_manage" ON public.sla_rules;
CREATE POLICY "sla_rules_admin_manage" ON public.sla_rules
  FOR ALL TO authenticated USING (public.is_db_admin()) WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 5. officers policies
-- ============================================================================
DROP POLICY IF EXISTS "officers_select_scope" ON public.officers;
CREATE POLICY "officers_select_scope" ON public.officers
  FOR SELECT TO authenticated
  USING (public.can_view_officer(user_id, department_id, zone_id));

DROP POLICY IF EXISTS "officers_update_own_availability" ON public.officers;
CREATE POLICY "officers_update_own_availability" ON public.officers
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.is_db_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_db_admin());

DROP POLICY IF EXISTS "officers_admin_manage" ON public.officers;
CREATE POLICY "officers_admin_manage" ON public.officers
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 6. complaints policies
-- ============================================================================
DROP POLICY IF EXISTS "complaints_select_scoped" ON public.complaints;
CREATE POLICY "complaints_select_scoped" ON public.complaints
  FOR SELECT TO authenticated
  USING (public.can_access_complaint(id));

DROP POLICY IF EXISTS "complaints_insert_citizen_or_admin" ON public.complaints;
CREATE POLICY "complaints_insert_citizen_or_admin" ON public.complaints
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      citizen_id = auth.uid()
      AND status = 'submitted'
      AND assigned_officer_id IS NULL
      AND resolved_at IS NULL
    )
  );

DROP POLICY IF EXISTS "complaints_update_staff_or_admin" ON public.complaints;
CREATE POLICY "complaints_update_staff_or_admin" ON public.complaints
  FOR UPDATE TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(id)
    )
  )
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(id)
    )
  );

DROP POLICY IF EXISTS "complaints_admin_delete" ON public.complaints;
CREATE POLICY "complaints_admin_delete" ON public.complaints
  FOR DELETE TO authenticated
  USING (public.is_db_admin());

-- ============================================================================
-- 7. complaint_media policies
-- ============================================================================
DROP POLICY IF EXISTS "complaint_media_select_scoped" ON public.complaint_media;
CREATE POLICY "complaint_media_select_scoped" ON public.complaint_media
  FOR SELECT TO authenticated
  USING (public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "complaint_media_insert_scoped" ON public.complaint_media;
CREATE POLICY "complaint_media_insert_scoped" ON public.complaint_media
  FOR INSERT TO authenticated
  WITH CHECK (public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "complaint_media_admin_delete" ON public.complaint_media;
CREATE POLICY "complaint_media_admin_delete" ON public.complaint_media
  FOR DELETE TO authenticated
  USING (public.is_db_admin());

-- ============================================================================
-- 8. complaint_history policies
-- ============================================================================
DROP POLICY IF EXISTS "complaint_history_select_scoped" ON public.complaint_history;
CREATE POLICY "complaint_history_select_scoped" ON public.complaint_history
  FOR SELECT TO authenticated
  USING (public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "complaint_history_insert_staff_or_admin" ON public.complaint_history;
CREATE POLICY "complaint_history_insert_staff_or_admin" ON public.complaint_history
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
    )
  );

-- ============================================================================
-- 9. complaint_reports policies
-- ============================================================================
DROP POLICY IF EXISTS "complaint_reports_select_scoped" ON public.complaint_reports;
CREATE POLICY "complaint_reports_select_scoped" ON public.complaint_reports
  FOR SELECT TO authenticated
  USING (
    citizen_id = auth.uid()
    OR public.can_access_complaint(complaint_id)
  );

DROP POLICY IF EXISTS "complaint_reports_insert_citizen" ON public.complaint_reports;
CREATE POLICY "complaint_reports_insert_citizen" ON public.complaint_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      citizen_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.complaints c
         WHERE c.id = complaint_id
           AND c.citizen_id = auth.uid()
      )
    )
  );

-- ============================================================================
-- 10. complaint_feedback policies
-- ============================================================================
DROP POLICY IF EXISTS "complaint_feedback_select_scoped" ON public.complaint_feedback;
CREATE POLICY "complaint_feedback_select_scoped" ON public.complaint_feedback
  FOR SELECT TO authenticated
  USING (
    citizen_id = auth.uid()
    OR public.can_access_complaint(complaint_id)
  );

DROP POLICY IF EXISTS "complaint_feedback_insert_citizen" ON public.complaint_feedback;
CREATE POLICY "complaint_feedback_insert_citizen" ON public.complaint_feedback
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      citizen_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.complaints c
         WHERE c.id = complaint_id
           AND c.citizen_id = auth.uid()
           AND c.status IN ('resolved', 'closed')
      )
    )
  );

-- ============================================================================
-- 11. notifications policies
-- ============================================================================
DROP POLICY IF EXISTS "notifications_select_own_or_admin" ON public.notifications;
CREATE POLICY "notifications_select_own_or_admin" ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_db_admin());

DROP POLICY IF EXISTS "notifications_update_own_read" ON public.notifications;
CREATE POLICY "notifications_update_own_read" ON public.notifications
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.is_db_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_db_admin());

DROP POLICY IF EXISTS "notifications_admin_insert_delete" ON public.notifications;
CREATE POLICY "notifications_admin_insert_delete" ON public.notifications
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 15. complaint_escalations policies
-- ============================================================================
DROP POLICY IF EXISTS "complaint_escalations_select_scoped" ON public.complaint_escalations;
CREATE POLICY "complaint_escalations_select_scoped" ON public.complaint_escalations
  FOR SELECT TO authenticated
  USING (
    escalated_to = auth.uid()
    OR public.can_access_complaint(complaint_id)
  );

DROP POLICY IF EXISTS "complaint_escalations_insert_staff_or_admin" ON public.complaint_escalations;
CREATE POLICY "complaint_escalations_insert_staff_or_admin" ON public.complaint_escalations
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
    )
  );
