-- SmartCivic AI — Migration 0005: Hybrid Risk Engine Config & Separate AI/Human Severity Audit

-- ============================================================================
-- 1. Separate AI Severity vs Human-Revised Severity & Risk Assessment on complaints
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS ai_severity text
    CHECK (ai_severity IS NULL OR ai_severity IN ('Low', 'Medium', 'High')),
  ADD COLUMN IF NOT EXISTS human_severity text
    CHECK (human_severity IS NULL OR human_severity IN ('Low', 'Medium', 'High')),
  ADD COLUMN IF NOT EXISTS severity_override_reason text,
  ADD COLUMN IF NOT EXISTS severity_overridden_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS severity_overridden_at timestamptz,
  ADD COLUMN IF NOT EXISTS needs_human_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS risk_assessment jsonb;

CREATE INDEX IF NOT EXISTS idx_complaints_needs_human_review
  ON public.complaints (needs_human_review)
  WHERE needs_human_review = true;

-- ============================================================================
-- 2. Admin-Configurable Risk Engine Thresholds & Factor Weights
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.risk_engine_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_name text NOT NULL UNIQUE DEFAULT 'default',
  medium_threshold numeric(5, 2) NOT NULL DEFAULT 30.00
    CHECK (medium_threshold > 0 AND medium_threshold < 100),
  high_threshold numeric(5, 2) NOT NULL DEFAULT 60.00
    CHECK (high_threshold > medium_threshold AND high_threshold <= 100),
  review_confidence_threshold numeric(5, 4) NOT NULL DEFAULT 0.6000
    CHECK (review_confidence_threshold >= 0 AND review_confidence_threshold <= 1),
  factor_weights jsonb NOT NULL DEFAULT '{
    "injury_to_people": 0.14,
    "risk_to_vehicles": 0.08,
    "risk_to_pedestrians": 0.10,
    "vulnerable_population": 0.10,
    "road_blockage": 0.08,
    "flooding": 0.09,
    "electrical_hazards": 0.12,
    "open_manholes": 0.10,
    "severe_infrastructure_damage": 0.08,
    "public_accessibility": 0.04,
    "traffic_density_context": 0.04,
    "supporting_reports": 0.03
  }'::jsonb,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.risk_engine_config (config_name)
VALUES ('default')
ON CONFLICT (config_name) DO NOTHING;

DROP TRIGGER IF EXISTS trg_risk_engine_config_set_updated_at ON public.risk_engine_config;
CREATE TRIGGER trg_risk_engine_config_set_updated_at
  BEFORE UPDATE ON public.risk_engine_config
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.risk_engine_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "risk_config_select_authenticated" ON public.risk_engine_config;
CREATE POLICY "risk_config_select_authenticated" ON public.risk_engine_config
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "risk_config_admin_manage" ON public.risk_engine_config;
CREATE POLICY "risk_config_admin_manage" ON public.risk_engine_config
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 3. Severity Adjustment Audit Log (records every authorized staff override)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_severity_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  changed_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  previous_severity text NOT NULL CHECK (previous_severity IN ('Low', 'Medium', 'High')),
  new_severity text NOT NULL CHECK (new_severity IN ('Low', 'Medium', 'High')),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_severity_audit_complaint_id
  ON public.complaint_severity_audit (complaint_id, created_at DESC);

ALTER TABLE public.complaint_severity_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "severity_audit_select_scoped" ON public.complaint_severity_audit;
CREATE POLICY "severity_audit_select_scoped" ON public.complaint_severity_audit
  FOR SELECT TO authenticated
  USING (public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "severity_audit_insert_staff_or_admin" ON public.complaint_severity_audit;
CREATE POLICY "severity_audit_insert_staff_or_admin" ON public.complaint_severity_audit
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
      AND changed_by = auth.uid()
    )
  );
