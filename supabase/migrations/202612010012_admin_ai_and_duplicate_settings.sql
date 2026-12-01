-- SmartCivic AI — Migration 0012: Admin-Configurable Duplicate Detection Settings

CREATE TABLE IF NOT EXISTS public.duplicate_detection_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_name text NOT NULL UNIQUE DEFAULT 'default',
  similarity_threshold numeric(4, 3) NOT NULL DEFAULT 0.720
    CHECK (similarity_threshold >= 0.30 AND similarity_threshold <= 0.99),
  suggestion_threshold numeric(4, 3) NOT NULL DEFAULT 0.500
    CHECK (suggestion_threshold >= 0.20 AND suggestion_threshold <= 0.95),
  max_distance_meters integer NOT NULL DEFAULT 250
    CHECK (max_distance_meters >= 10 AND max_distance_meters <= 10000),
  max_time_window_hours integer NOT NULL DEFAULT 168
    CHECK (max_time_window_hours >= 1 AND max_time_window_hours <= 8760),
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_duplicate_thresholds_order CHECK (similarity_threshold >= suggestion_threshold)
);

ALTER TABLE public.duplicate_detection_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "duplicate_config_select_authenticated" ON public.duplicate_detection_config;
CREATE POLICY "duplicate_config_select_authenticated" ON public.duplicate_detection_config
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "duplicate_config_admin_manage" ON public.duplicate_detection_config;
CREATE POLICY "duplicate_config_admin_manage" ON public.duplicate_detection_config
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

INSERT INTO public.duplicate_detection_config (
  config_name,
  similarity_threshold,
  suggestion_threshold,
  max_distance_meters,
  max_time_window_hours,
  is_active
)
VALUES ('default', 0.720, 0.500, 250, 168, true)
ON CONFLICT (config_name) DO NOTHING;
