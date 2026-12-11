-- SmartCivic AI — Migration 0015: Fix Citizen Complaint Insert & History RLS
-- Safe, idempotent migration designed to tolerate pre-existing `ensure_current_user_profile()`
-- and verify optional columns (`ai_severity`, `human_severity` from migration 0005) before referencing them.

-- ============================================================================
-- 1. Backfill any auth.users accounts missing a public.users profile row
-- ============================================================================
INSERT INTO public.users (id, full_name, email, phone, role)
SELECT
  au.id,
  COALESCE(
    NULLIF(btrim(au.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(split_part(COALESCE(au.email, ''), '@', 1), ''),
    'Citizen'
  ),
  COALESCE(NULLIF(au.email, ''), au.id::text || '@noemail.smartcivic.local'),
  NULLIF(btrim(au.raw_user_meta_data ->> 'phone'), ''),
  'citizen'
FROM auth.users au
WHERE NOT EXISTS (
  SELECT 1
    FROM public.users pu
   WHERE pu.id = au.id
)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 2. Create ensure_current_user_profile() ONLY if not already defined
-- ============================================================================
DO $$
BEGIN
  IF to_regprocedure('public.ensure_current_user_profile()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.ensure_current_user_profile()
      RETURNS uuid
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = public, auth
      AS $body$
      DECLARE
        v_uid uuid := auth.uid();
        v_email text;
        v_full_name text;
        v_phone text;
      BEGIN
        IF v_uid IS NULL THEN
          RAISE EXCEPTION 'Authentication required to initialize user profile.'
            USING ERRCODE = '42501';
        END IF;

        IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_uid) THEN
          RETURN v_uid;
        END IF;

        SELECT
          COALESCE(NULLIF(au.email, ''), v_uid::text || '@noemail.smartcivic.local'),
          COALESCE(
            NULLIF(btrim(au.raw_user_meta_data ->> 'full_name'), ''),
            NULLIF(split_part(COALESCE(au.email, ''), '@', 1), ''),
            'Citizen'
          ),
          NULLIF(btrim(au.raw_user_meta_data ->> 'phone'), '')
          INTO v_email, v_full_name, v_phone
          FROM auth.users au
         WHERE au.id = v_uid;

        INSERT INTO public.users (id, full_name, email, phone, role)
        VALUES (
          v_uid,
          COALESCE(v_full_name, 'Citizen'),
          COALESCE(v_email, v_uid::text || '@noemail.smartcivic.local'),
          v_phone,
          'citizen'
        )
        ON CONFLICT DO NOTHING;

        RETURN v_uid;
      END;
      $body$;
    $fn$;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_current_user_profile() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ensure_current_user_profile() TO authenticated;

-- ============================================================================
-- 3. Allow complaint owner (`c.citizen_id = auth.uid()`) in can_access_complaint
--    while preserving 0010 officer, department_head, and supervisor scopes
--    and exact helper signatures:
--      - is_department_in_scope(p_target_dept_id uuid, p_my_dept_id uuid)
--      - is_supervisor_in_scope(p_supervisor_user_id uuid, p_zone_id uuid, p_ward_id uuid, p_department_id uuid)
-- ============================================================================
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
-- 4. Re-affirm scoped SELECT and INSERT policies on public.complaints
-- ============================================================================
ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "complaints_select_scoped" ON public.complaints;
CREATE POLICY "complaints_select_scoped" ON public.complaints
  FOR SELECT TO authenticated
  USING (
    citizen_id = auth.uid()
    OR public.can_access_complaint(id)
  );

DO $$
DECLARE
  v_has_ai_sev boolean;
  v_has_human_sev boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'complaints'
       AND column_name = 'ai_severity'
  ) INTO v_has_ai_sev;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'complaints'
       AND column_name = 'human_severity'
  ) INTO v_has_human_sev;

  EXECUTE 'DROP POLICY IF EXISTS "complaints_insert_citizen_or_admin" ON public.complaints';

  IF v_has_ai_sev AND v_has_human_sev THEN
    EXECUTE $pol$
      CREATE POLICY "complaints_insert_citizen_or_admin" ON public.complaints
        FOR INSERT TO authenticated
        WITH CHECK (
          public.is_db_admin()
          OR (
            auth.uid() IS NOT NULL
            AND citizen_id = auth.uid()
            AND status = 'submitted'
            AND assigned_department_id IS NULL
            AND assigned_officer_id IS NULL
            AND resolved_at IS NULL
            AND ai_severity IS NULL
            AND human_severity IS NULL
            AND risk_score = 0
          )
        )
    $pol$;
  ELSE
    EXECUTE $pol$
      CREATE POLICY "complaints_insert_citizen_or_admin" ON public.complaints
        FOR INSERT TO authenticated
        WITH CHECK (
          public.is_db_admin()
          OR (
            auth.uid() IS NOT NULL
            AND citizen_id = auth.uid()
            AND status = 'submitted'
            AND assigned_department_id IS NULL
            AND assigned_officer_id IS NULL
            AND resolved_at IS NULL
            AND risk_score = 0
          )
        )
    $pol$;
  END IF;
END;
$$;
