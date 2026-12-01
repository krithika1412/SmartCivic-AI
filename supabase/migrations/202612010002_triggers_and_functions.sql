-- SmartCivic AI — Migration 0002: Database Triggers & Automation Functions

-- ============================================================================
-- 1. updated_at automatic maintenance
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_set_updated_at ON public.complaints;
CREATE TRIGGER trg_complaints_set_updated_at
  BEFORE UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. Human-readable complaint_number & SLA due_at / resolved_at handling
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prepare_complaint_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sla_hours integer;
BEGIN
  IF NEW.complaint_number IS NULL OR btrim(NEW.complaint_number) = '' THEN
    NEW.complaint_number := format(
      'SC-%s-%s',
      to_char(now(), 'YYYY'),
      lpad(nextval('public.complaint_number_seq')::text, 5, '0')
    );
  END IF;

  IF NEW.due_at IS NULL THEN
    SELECT sr.resolution_hours
      INTO v_sla_hours
      FROM public.sla_rules sr
     WHERE sr.category = NEW.category
       AND sr.severity = NEW.severity
     LIMIT 1;

    IF v_sla_hours IS NULL THEN
      v_sla_hours := CASE NEW.severity
        WHEN 'High' THEN 24
        WHEN 'Medium' THEN 72
        ELSE 120
      END;
    END IF;

    NEW.due_at := COALESCE(NEW.created_at, now()) + make_interval(hours => v_sla_hours);
  END IF;

  IF NEW.status IN ('resolved', 'closed') AND NEW.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_prepare_defaults ON public.complaints;
CREATE TRIGGER trg_complaints_prepare_defaults
  BEFORE INSERT ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.prepare_complaint_defaults();

CREATE OR REPLACE FUNCTION public.handle_complaint_update_timestamps()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  IF auth.uid() IS NOT NULL AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    SELECT u.role INTO v_caller_role FROM public.users u WHERE u.id = auth.uid();
    IF v_caller_role IS DISTINCT FROM 'admin' THEN
      IF NEW.complaint_number IS DISTINCT FROM OLD.complaint_number
         OR NEW.citizen_id IS DISTINCT FROM OLD.citizen_id
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Cannot modify immutable complaint identity fields';
      END IF;
    END IF;
  END IF;

  IF NEW.status IN ('resolved', 'closed') AND OLD.status NOT IN ('resolved', 'closed') AND NEW.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  ELSIF NEW.status NOT IN ('resolved', 'closed') AND OLD.status IN ('resolved', 'closed') THEN
    NEW.resolved_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_resolution_ts ON public.complaints;
CREATE TRIGGER trg_complaints_resolution_ts
  BEFORE UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_complaint_update_timestamps();

-- ============================================================================
-- 3. Automatic complaint_history audit logging on insert & status transitions
-- ============================================================================
CREATE OR REPLACE FUNCTION public.log_complaint_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.complaint_history (complaint_id, changed_by, old_status, new_status, remarks)
    VALUES (NEW.id, COALESCE(auth.uid(), NEW.citizen_id), NULL, NEW.status, 'Complaint submitted');
  ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.complaint_history (complaint_id, changed_by, old_status, new_status, remarks)
    VALUES (NEW.id, auth.uid(), OLD.status, NEW.status, 'Status updated');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaints_audit_history ON public.complaints;
CREATE TRIGGER trg_complaints_audit_history
  AFTER INSERT OR UPDATE ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.log_complaint_history();

-- ============================================================================
-- 4. Prevent privilege escalation on public.users.role
--    Never trust client-supplied role updates unless caller is a verified DB admin
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_non_admin_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
BEGIN
  -- Allow privileged backend migrations / service_role where auth.uid() is NULL
  IF auth.uid() IS NULL OR current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    SELECT u.role INTO v_caller_role FROM public.users u WHERE u.id = auth.uid();
    IF v_caller_role IS DISTINCT FROM 'admin' THEN
      RAISE EXCEPTION 'Only database-verified administrators may change user roles';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_prevent_role_escalation ON public.users;
CREATE TRIGGER trg_users_prevent_role_escalation
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_non_admin_role_change();

-- ============================================================================
-- 5. Sync new auth.users signups into public.users strictly as 'citizen'
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, full_name, email, phone, role)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(COALESCE(NEW.email, 'citizen'), '@', 1)),
    COALESCE(NEW.email, ''),
    NULLIF(btrim(NEW.raw_user_meta_data ->> 'phone'), ''),
    'citizen'
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.users.full_name);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();
