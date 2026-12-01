-- SmartCivic AI — Migration 0008: Duplicate Incident Detection & Merge History

-- ============================================================================
-- 1. Supporting duplicate metadata on public.complaints
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS supporting_reports_count integer NOT NULL DEFAULT 0
    CHECK (supporting_reports_count >= 0),
  ADD COLUMN IF NOT EXISTS duplicate_confidence numeric(5, 4)
    CHECK (duplicate_confidence IS NULL OR (duplicate_confidence >= 0 AND duplicate_confidence <= 1)),
  ADD COLUMN IF NOT EXISTS duplicate_review_status text NOT NULL DEFAULT 'none'
    CHECK (duplicate_review_status IN (
      'none',
      'suggested_review',
      'confirmed_duplicate',
      'linked_primary',
      'dismissed'
    ));

CREATE INDEX IF NOT EXISTS idx_complaints_duplicate_review_status
  ON public.complaints (duplicate_review_status)
  WHERE duplicate_review_status <> 'none';

-- ============================================================================
-- 2. Complaint Merge History Audit Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_merge_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  primary_complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  duplicate_complaint_id uuid REFERENCES public.complaints(id) ON DELETE SET NULL,
  merged_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  confidence_score numeric(5, 4)
    CHECK (confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 1)),
  action text NOT NULL
    CHECK (action IN (
      'linked_duplicate',
      'corroborated_report',
      'suggested_for_review',
      'staff_confirmed_merge',
      'staff_dismissed'
    )),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_merge_history_primary_id
  ON public.complaint_merge_history (primary_complaint_id, created_at DESC);

ALTER TABLE public.complaint_merge_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "merge_history_select_scoped" ON public.complaint_merge_history;
CREATE POLICY "merge_history_select_scoped" ON public.complaint_merge_history
  FOR SELECT TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(primary_complaint_id)
    )
  );

DROP POLICY IF EXISTS "merge_history_insert_staff_or_admin" ON public.complaint_merge_history;
CREATE POLICY "merge_history_insert_staff_or_admin" ON public.complaint_merge_history
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(primary_complaint_id)
    )
  );
