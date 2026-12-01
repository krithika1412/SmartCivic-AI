-- SmartCivic AI — Migration 0011: Configurable SLA Rules, Notification & Escalation Policies, and Monitoring Logs

-- ============================================================================
-- 1. Expand public.sla_rules to support optional Department & Priority scope
-- ============================================================================
ALTER TABLE public.sla_rules
  DROP CONSTRAINT IF EXISTS uq_sla_rules_category_severity;

ALTER TABLE public.sla_rules
  ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS priority_tier text
    CHECK (priority_tier IS NULL OR priority_tier IN ('standard', 'priority', 'critical')),
  ADD COLUMN IF NOT EXISTS acknowledgement_hours integer NOT NULL DEFAULT 4
    CHECK (acknowledgement_hours > 0),
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_sla_rules_composite
  ON public.sla_rules (
    category,
    severity,
    COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(priority_tier, '')
  );

-- ============================================================================
-- 2. Complaint SLA & High-Severity Monitoring Timestamps
-- ============================================================================
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS is_priority boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS sla_breached boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS escalation_monitoring_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS info_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS info_request_message text;

-- Update prepare_complaint_defaults() to check department + category + severity + priority_tier
CREATE OR REPLACE FUNCTION public.prepare_complaint_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sla_hours integer;
  v_priority_tier text;
BEGIN
  IF NEW.complaint_number IS NULL OR btrim(NEW.complaint_number) = '' THEN
    NEW.complaint_number := format(
      'SC-%s-%s',
      to_char(now(), 'YYYY'),
      lpad(nextval('public.complaint_number_seq')::text, 5, '0')
    );
  END IF;

  IF NEW.severity = 'High' THEN
    NEW.is_priority := true;
    v_priority_tier := 'priority';
    IF NEW.escalation_monitoring_started_at IS NULL THEN
      NEW.escalation_monitoring_started_at := now();
    END IF;
  END IF;

  IF NEW.due_at IS NULL THEN
    SELECT sr.resolution_hours
      INTO v_sla_hours
      FROM public.sla_rules sr
     WHERE sr.is_active = true
       AND sr.category = NEW.category
       AND sr.severity = NEW.severity
       AND (sr.department_id IS NULL OR sr.department_id = NEW.assigned_department_id)
       AND (sr.priority_tier IS NULL OR sr.priority_tier = v_priority_tier)
     ORDER BY
       (sr.department_id IS NOT NULL) DESC,
       (sr.priority_tier IS NOT NULL) DESC,
       sr.resolution_hours ASC
     LIMIT 1;

    IF v_sla_hours IS NOT NULL THEN
      NEW.due_at := COALESCE(NEW.created_at, now()) + make_interval(hours => v_sla_hours);
    END IF;
  END IF;

  IF NEW.status IN ('resolved', 'closed') AND NEW.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  END IF;

  RETURN NEW;
END;
$$;

-- Trigger: record initial 'Complaint submitted' notification automatically on insert
CREATE OR REPLACE FUNCTION public.notify_on_complaint_submitted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.notifications (
    user_id,
    complaint_id,
    title,
    message,
    notification_type,
    is_read
  )
  VALUES (
    NEW.citizen_id,
    NEW.id,
    format('Complaint Submitted: %s', NEW.complaint_number),
    format('Your complaint "%s" has been received and queued for AI analysis.', NEW.title),
    'info',
    false
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_notify_submitted ON public.complaints;
CREATE TRIGGER trg_complaints_notify_submitted
  AFTER INSERT ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_on_complaint_submitted();

-- ============================================================================
-- 3. Admin-Configurable Notification & Escalation Policies
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.escalation_notification_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_name text NOT NULL UNIQUE,
  department_id uuid REFERENCES public.departments(id) ON DELETE CASCADE,
  severity text CHECK (severity IS NULL OR severity IN ('Low', 'Medium', 'High')),
  unacknowledged_escalation_hours integer NOT NULL DEFAULT 2 CHECK (unacknowledged_escalation_hours > 0),
  sla_warning_before_hours integer NOT NULL DEFAULT 4 CHECK (sla_warning_before_hours >= 0),
  escalation_cooldown_hours integer NOT NULL DEFAULT 6 CHECK (escalation_cooldown_hours >= 1),
  auto_escalate_high_severity boolean NOT NULL DEFAULT true,
  notify_in_app boolean NOT NULL DEFAULT true,
  notify_email boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.escalation_notification_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "policies_select_authenticated" ON public.escalation_notification_policies;
CREATE POLICY "policies_select_authenticated" ON public.escalation_notification_policies
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "policies_admin_manage" ON public.escalation_notification_policies;
CREATE POLICY "policies_admin_manage" ON public.escalation_notification_policies
  FOR ALL TO authenticated
  USING (public.is_db_admin())
  WITH CHECK (public.is_db_admin());

INSERT INTO public.escalation_notification_policies (
  policy_name,
  severity,
  unacknowledged_escalation_hours,
  sla_warning_before_hours,
  escalation_cooldown_hours,
  auto_escalate_high_severity,
  notify_in_app,
  notify_email,
  is_active
)
VALUES
  ('Default High Severity Policy', 'High', 2, 4, 4, true, true, false, true),
  ('Default Medium Severity Policy', 'Medium', 12, 8, 12, false, true, false, true),
  ('Default Low Severity Policy', 'Low', 24, 12, 24, false, true, false, true)
ON CONFLICT (policy_name) DO NOTHING;

-- ============================================================================
-- 4. Deduplicated Notification Dispatch Log (prevents repeated SLA alerts)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_dispatch_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  recipient_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('in_app', 'email')),
  dispatched_at timestamptz NOT NULL DEFAULT now(),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT uq_notification_dispatch_event UNIQUE (complaint_id, event_key, recipient_user_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_notification_dispatch_complaint_event
  ON public.notification_dispatch_log (complaint_id, event_key);

ALTER TABLE public.notification_dispatch_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "dispatch_log_select_admin" ON public.notification_dispatch_log;
CREATE POLICY "dispatch_log_select_admin" ON public.notification_dispatch_log
  FOR SELECT TO authenticated
  USING (public.is_db_admin() OR recipient_user_id = auth.uid());

-- Add 'feedback_request' and 'info_request' notification types cleanly
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_notification_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_notification_type_check CHECK (
    notification_type IN (
      'info',
      'assignment',
      'status_update',
      'escalation',
      'sla_warning',
      'resolution',
      'alert',
      'info_request',
      'feedback_request'
    )
  );
