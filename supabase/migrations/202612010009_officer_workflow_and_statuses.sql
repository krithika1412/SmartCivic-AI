-- SmartCivic AI — Migration 0009: Officer Workflow Statuses, Proof Media & Reassignment Requests

-- ============================================================================
-- 1. Expand complaints.status CHECK constraint for full Officer Workflow
-- ============================================================================
ALTER TABLE public.complaints
  DROP CONSTRAINT IF EXISTS complaints_status_check;

ALTER TABLE public.complaints
  ADD CONSTRAINT complaints_status_check CHECK (
    status IN (
      'submitted',
      'triaged',
      'assigned',
      'accepted',
      'in_progress',
      'on_hold',
      'awaiting_verification',
      'escalated',
      'resolved',
      'closed',
      'rejected',
      'reopened'
    )
  );

ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS work_completion_summary text,
  ADD COLUMN IF NOT EXISTS rejection_reason text,
  ADD COLUMN IF NOT EXISTS reassignment_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reassignment_reason text,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz;

-- ============================================================================
-- 2. Department configuration for mandatory resolution proof
-- ============================================================================
ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS require_resolution_proof boolean NOT NULL DEFAULT true;

-- ============================================================================
-- 3. Track photo purpose & uploader in complaint_media
-- ============================================================================
ALTER TABLE public.complaint_media
  ADD COLUMN IF NOT EXISTS media_purpose text NOT NULL DEFAULT 'citizen_evidence'
    CHECK (media_purpose IN ('citizen_evidence', 'officer_inspection', 'officer_resolution')),
  ADD COLUMN IF NOT EXISTS uploaded_by uuid REFERENCES public.users(id) ON DELETE SET NULL;

-- ============================================================================
-- 4. Officer Reassignment Requests Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_reassignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_complaint_reassignments_complaint_id
  ON public.complaint_reassignments (complaint_id, created_at DESC);

ALTER TABLE public.complaint_reassignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "reassignments_select_scoped" ON public.complaint_reassignments;
CREATE POLICY "reassignments_select_scoped" ON public.complaint_reassignments
  FOR SELECT TO authenticated
  USING (public.is_db_admin() OR public.can_access_complaint(complaint_id));

DROP POLICY IF EXISTS "reassignments_insert_staff_scoped" ON public.complaint_reassignments;
CREATE POLICY "reassignments_insert_staff_scoped" ON public.complaint_reassignments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
      AND requested_by = auth.uid()
    )
  );

DROP POLICY IF EXISTS "reassignments_manage_head_supervisor_admin" ON public.complaint_reassignments;
CREATE POLICY "reassignments_manage_head_supervisor_admin" ON public.complaint_reassignments
  FOR UPDATE TO authenticated
  USING (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
    )
  )
  WITH CHECK (
    public.is_db_admin()
    OR (
      public.get_db_user_role() IN ('department_head', 'supervisor')
      AND public.can_access_complaint(complaint_id)
    )
  );

-- ============================================================================
-- 5. Allow scoped staff to insert citizen/supervisor notifications for accessible complaints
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
  );
