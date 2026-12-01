-- SmartCivic AI — Migration 0007: Automated Routing History, Fallback Rules & Central Review Queue

-- ============================================================================
-- 1. Add routing_status and routing_explanation to public.complaints
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS routing_status text NOT NULL DEFAULT 'pending'
    CHECK (routing_status IN (
      'pending',
      'assigned',
      'fallback_assigned',
      'department_assigned',
      'central_review_queue'
    )),
  ADD COLUMN IF NOT EXISTS routing_explanation text;

CREATE INDEX IF NOT EXISTS idx_complaints_routing_status
  ON public.complaints (routing_status);

-- ============================================================================
-- 2. Routing Fallback Rules (Admin-configurable fallback when local officer unavailable)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.routing_fallback_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid REFERENCES public.departments(id) ON DELETE CASCADE,
  zone_id uuid REFERENCES public.zones(id) ON DELETE CASCADE,
  ward_id uuid REFERENCES public.wards(id) ON DELETE CASCADE,
  fallback_officer_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  fallback_strategy text NOT NULL DEFAULT 'zone_least_loaded'
    CHECK (fallback_strategy IN (
      'designated_officer',
      'zone_least_loaded',
      'department_head',
      'central_review_queue'
    )),
  notify_supervisor boolean NOT NULL DEFAULT true,
  notify_main_department boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_routing_fallback_dept_zone
  ON public.routing_fallback_rules (department_id, zone_id, ward_id);

ALTER TABLE public.routing_fallback_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "routing_fallback_select_authenticated" ON public.routing_fallback_rules;
CREATE POLICY "routing_fallback_select_authenticated" ON public.routing_fallback_rules
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "routing_fallback_admin_manage" ON public.routing_fallback_rules;
CREATE POLICY "routing_fallback_admin_manage" ON public.routing_fallback_rules
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 3. Routing History Audit Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.routing_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  category text NOT NULL,
  subcategory text,
  ward_id uuid REFERENCES public.wards(id) ON DELETE SET NULL,
  zone_id uuid REFERENCES public.zones(id) ON DELETE SET NULL,
  department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  officer_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  fallback_officer_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  routing_status text NOT NULL
    CHECK (routing_status IN (
      'assigned',
      'fallback_assigned',
      'department_assigned',
      'central_review_queue'
    )),
  routing_priority integer,
  used_fallback boolean NOT NULL DEFAULT false,
  escalated boolean NOT NULL DEFAULT false,
  explanation text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_routing_history_complaint_id
  ON public.routing_history (complaint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_routing_history_dept_id
  ON public.routing_history (department_id, created_at DESC);

ALTER TABLE public.routing_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "routing_history_select_scoped" ON public.routing_history;
CREATE POLICY "routing_history_select_scoped" ON public.routing_history
  FOR SELECT TO authenticated
  USING (public.is_db_admin() OR public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "routing_history_admin_manage" ON public.routing_history;
CREATE POLICY "routing_history_admin_manage" ON public.routing_history
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

-- ============================================================================
-- 4. Designated Central Review Queue Department & Default Fallback Rule
-- ============================================================================
INSERT INTO public.departments (department_name, department_code, description, main_department_id, contact_email, is_active)
VALUES (
  'Central Routing Review Queue',
  'DEPT-REVIEW',
  'Designated central triage queue for complaints lacking category, ward, or department routing mappings.',
  NULL,
  'routing-review@smartcivic.gov',
  true
)
ON CONFLICT (department_code) DO NOTHING;

INSERT INTO public.routing_fallback_rules (
  department_id,
  zone_id,
  ward_id,
  fallback_officer_id,
  fallback_strategy,
  notify_supervisor,
  notify_main_department,
  is_active
)
SELECT NULL, NULL, NULL, NULL, 'zone_least_loaded', true, true, true
WHERE NOT EXISTS (
  SELECT 1 FROM public.routing_fallback_rules
  WHERE department_id IS NULL AND zone_id IS NULL AND ward_id IS NULL
);
