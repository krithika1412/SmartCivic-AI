-- SmartCivic AI — Migration 0014: Security Audit Hardening, Privacy Scoping & AI Audit Logs

-- ============================================================================
-- 1. Helper: safe UUID parse for storage folder RLS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.try_parse_uuid(p_text text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_text IS NULL OR p_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN p_text::uuid;
END;
$$;

-- ============================================================================
-- 2. Prevent officer self-escalation on public.officers
--    Non-admin staff can ONLY update their own availability_status; department,
--    ward, zone, supervisor, and active flags are strictly admin-controlled.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.restrict_officer_self_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NOT public.is_db_admin() THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.department_id IS DISTINCT FROM OLD.department_id
       OR NEW.ward_id IS DISTINCT FROM OLD.ward_id
       OR NEW.zone_id IS DISTINCT FROM OLD.zone_id
       OR NEW.designation IS DISTINCT FROM OLD.designation
       OR NEW.escalation_supervisor_id IS DISTINCT FROM OLD.escalation_supervisor_id
       OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'Only database-verified administrators may modify officer department, ward, zone, or active status.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_officers_restrict_self_update ON public.officers;
CREATE TRIGGER trg_officers_restrict_self_update
  BEFORE UPDATE ON public.officers
  FOR EACH ROW
  EXECUTE FUNCTION public.restrict_officer_self_update();

-- ============================================================================
-- 3. Tighten public.users SELECT policy to protect citizen PII (phone, email)
--    Department heads & supervisors can no longer read unrelated citizens citywide.
-- ============================================================================
DROP POLICY IF EXISTS "users_select_policy" ON public.users;
CREATE POLICY "users_select_policy" ON public.users
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_db_admin()
    OR EXISTS (
      SELECT 1
        FROM public.officers target_o
       WHERE target_o.user_id = public.users.id
         AND public.can_view_officer(target_o.user_id, target_o.department_id, target_o.zone_id)
    )
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND EXISTS (
        SELECT 1
          FROM public.complaints c
         WHERE c.citizen_id = public.users.id
           AND public.can_access_complaint(c.id)
      )
    )
  );

-- ============================================================================
-- 4. Prevent citizens from forging server-derived AI/routing fields on insert
-- ============================================================================
DROP POLICY IF EXISTS "complaints_insert_citizen_or_admin" ON public.complaints;
CREATE POLICY "complaints_insert_citizen_or_admin" ON public.complaints
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      citizen_id = auth.uid()
      AND status = 'submitted'
      AND assigned_department_id IS NULL
      AND assigned_officer_id IS NULL
      AND resolved_at IS NULL
      AND ai_severity IS NULL
      AND human_severity IS NULL
      AND risk_score = 0
    )
  );

-- ============================================================================
-- 5. Tighten storage.objects policies on complaint-media bucket
--    Scope staff object reads to complaints they are authorized to access.
-- ============================================================================
DROP POLICY IF EXISTS "complaint_media_storage_upload" ON storage.objects;
CREATE POLICY "complaint_media_storage_upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'complaint-media'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND array_length(storage.foldername(name), 1) >= 2
  );

DROP POLICY IF EXISTS "complaint_media_storage_read" ON storage.objects;
CREATE POLICY "complaint_media_storage_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'complaint-media'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_db_admin()
      OR (
        public.try_parse_uuid((storage.foldername(name))[2]) IS NOT NULL
        AND public.can_access_complaint(public.try_parse_uuid((storage.foldername(name))[2]))
      )
    )
  );

-- ============================================================================
-- 6. Prevent staff notification spoofing to unrelated citizens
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
      AND (
        EXISTS (
          SELECT 1 FROM public.complaints c
           WHERE c.id = notifications.complaint_id
             AND c.citizen_id = notifications.user_id
        )
        OR EXISTS (
          SELECT 1 FROM public.users u
           WHERE u.id = notifications.user_id
             AND u.role IN ('officer', 'department_head', 'supervisor', 'admin')
        )
      )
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

-- ============================================================================
-- 7. AI Model Version Tracking & Inference Audit Logs
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS ai_model_version text;

CREATE TABLE IF NOT EXISTS public.ai_inference_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  model_version text NOT NULL,
  predicted_category text NOT NULL,
  predicted_subcategory text,
  predicted_severity text NOT NULL CHECK (predicted_severity IN ('Low', 'Medium', 'High')),
  confidence numeric(5, 4) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  risk_score numeric(5, 2) CHECK (risk_score IS NULL OR (risk_score >= 0 AND risk_score <= 100)),
  fallback_used boolean NOT NULL DEFAULT false,
  needs_human_review boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_inference_logs_complaint_id
  ON public.ai_inference_logs (complaint_id, created_at DESC);

ALTER TABLE public.ai_inference_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_inference_logs_select_scoped" ON public.ai_inference_logs;
CREATE POLICY "ai_inference_logs_select_scoped" ON public.ai_inference_logs
  FOR SELECT TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
    )
  );
