-- SmartCivic AI — Migration 0001: Extensions, Core Tables, Constraints, and Indexes

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. users (linked 1:1 with Supabase auth.users)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  email text NOT NULL UNIQUE,
  phone text,
  role text NOT NULL DEFAULT 'citizen'
    CHECK (role IN ('citizen', 'officer', 'department_head', 'supervisor', 'admin')),
  profile_image text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_role ON public.users (role);
CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (email);

-- ============================================================================
-- 2. zones
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_name text NOT NULL,
  zone_code text NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_zones_code ON public.zones (zone_code);

-- ============================================================================
-- 3. wards
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.wards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ward_number text NOT NULL UNIQUE,
  ward_name text NOT NULL,
  zone_id uuid NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  boundary_geojson jsonb,
  is_active boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_wards_zone_id ON public.wards (zone_id);
CREATE INDEX IF NOT EXISTS idx_wards_active ON public.wards (is_active);

-- ============================================================================
-- 4. departments (supports hierarchical sub-departments via main_department_id)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_name text NOT NULL,
  department_code text NOT NULL UNIQUE,
  description text,
  main_department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  contact_email text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_departments_main_id ON public.departments (main_department_id);
CREATE INDEX IF NOT EXISTS idx_departments_active ON public.departments (is_active);

-- ============================================================================
-- 5. officers (staff assignments for officers, supervisors, department heads)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.officers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
  ward_id uuid REFERENCES public.wards(id) ON DELETE SET NULL,
  zone_id uuid NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  designation text NOT NULL,
  availability_status text NOT NULL DEFAULT 'available'
    CHECK (availability_status IN ('available', 'busy', 'on_leave', 'offline')),
  escalation_supervisor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_officers_department_id ON public.officers (department_id);
CREATE INDEX IF NOT EXISTS idx_officers_ward_id ON public.officers (ward_id);
CREATE INDEX IF NOT EXISTS idx_officers_zone_id ON public.officers (zone_id);
CREATE INDEX IF NOT EXISTS idx_officers_supervisor_id ON public.officers (escalation_supervisor_id);

-- ============================================================================
-- 6. complaints
-- ============================================================================
CREATE SEQUENCE IF NOT EXISTS public.complaint_number_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_number text NOT NULL UNIQUE,
  citizen_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  title text NOT NULL,
  description text NOT NULL,
  category text NOT NULL,
  subcategory text,
  severity text NOT NULL DEFAULT 'Medium'
    CHECK (severity IN ('Low', 'Medium', 'High')),
  ai_confidence numeric(5, 4)
    CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1)),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN (
      'submitted',
      'triaged',
      'assigned',
      'in_progress',
      'on_hold',
      'escalated',
      'resolved',
      'closed',
      'rejected'
    )),
  latitude double precision
    CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude double precision
    CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  address text,
  ward_id uuid REFERENCES public.wards(id) ON DELETE SET NULL,
  zone_id uuid REFERENCES public.zones(id) ON DELETE SET NULL,
  assigned_department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  assigned_officer_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  duplicate_parent_id uuid REFERENCES public.complaints(id) ON DELETE SET NULL,
  risk_score numeric(5, 2) NOT NULL DEFAULT 0
    CHECK (risk_score >= 0 AND risk_score <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz,
  resolved_at timestamptz,
  CONSTRAINT chk_complaints_not_self_duplicate CHECK (duplicate_parent_id IS NULL OR duplicate_parent_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_complaints_citizen_id ON public.complaints (citizen_id);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON public.complaints (status);
CREATE INDEX IF NOT EXISTS idx_complaints_severity ON public.complaints (severity);
CREATE INDEX IF NOT EXISTS idx_complaints_category ON public.complaints (category);
CREATE INDEX IF NOT EXISTS idx_complaints_ward_id ON public.complaints (ward_id);
CREATE INDEX IF NOT EXISTS idx_complaints_zone_id ON public.complaints (zone_id);
CREATE INDEX IF NOT EXISTS idx_complaints_department_id ON public.complaints (assigned_department_id);
CREATE INDEX IF NOT EXISTS idx_complaints_officer_id ON public.complaints (assigned_officer_id);
CREATE INDEX IF NOT EXISTS idx_complaints_duplicate_parent ON public.complaints (duplicate_parent_id);
CREATE INDEX IF NOT EXISTS idx_complaints_created_at ON public.complaints (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_geo ON public.complaints (latitude, longitude);

-- ============================================================================
-- 7. complaint_media
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  file_path text NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('image', 'video', 'audio', 'document')),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_complaint_media_complaint_id ON public.complaint_media (complaint_id);

-- ============================================================================
-- 8. complaint_history
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  changed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  old_status text,
  new_status text NOT NULL,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_complaint_history_complaint_id ON public.complaint_history (complaint_id, created_at DESC);

-- ============================================================================
-- 9. complaint_reports (citizen follow-up reports / duplicate corroboration)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  citizen_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  additional_description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_complaint_reports_complaint_id ON public.complaint_reports (complaint_id);
CREATE INDEX IF NOT EXISTS idx_complaint_reports_citizen_id ON public.complaint_reports (citizen_id);

-- ============================================================================
-- 10. complaint_feedback
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  citizen_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  feedback_text text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_complaint_feedback_citizen UNIQUE (complaint_id, citizen_id)
);

CREATE INDEX IF NOT EXISTS idx_complaint_feedback_complaint_id ON public.complaint_feedback (complaint_id);

-- ============================================================================
-- 11. notifications
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  complaint_id uuid REFERENCES public.complaints(id) ON DELETE CASCADE,
  title text NOT NULL,
  message text NOT NULL,
  notification_type text NOT NULL DEFAULT 'info'
    CHECK (notification_type IN ('info', 'assignment', 'status_update', 'escalation', 'sla_warning', 'resolution', 'alert')),
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications (user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_complaint_id ON public.notifications (complaint_id);

-- ============================================================================
-- 12. complaint_categories
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_name text NOT NULL UNIQUE,
  subcategories text[] NOT NULL DEFAULT '{}',
  default_department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_complaint_categories_active ON public.complaint_categories (active);

-- ============================================================================
-- 13. department_ward_mapping
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.department_ward_mapping (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE CASCADE,
  ward_id uuid NOT NULL REFERENCES public.wards(id) ON DELETE CASCADE,
  zone_id uuid NOT NULL REFERENCES public.zones(id) ON DELETE CASCADE,
  routing_priority integer NOT NULL DEFAULT 1 CHECK (routing_priority >= 1),
  CONSTRAINT uq_department_ward_mapping UNIQUE (department_id, ward_id)
);

CREATE INDEX IF NOT EXISTS idx_dept_ward_mapping_ward ON public.department_ward_mapping (ward_id, routing_priority);
CREATE INDEX IF NOT EXISTS idx_dept_ward_mapping_zone ON public.department_ward_mapping (zone_id);

-- ============================================================================
-- 14. sla_rules
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.sla_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('Low', 'Medium', 'High')),
  resolution_hours integer NOT NULL CHECK (resolution_hours > 0),
  CONSTRAINT uq_sla_rules_category_severity UNIQUE (category, severity)
);

-- ============================================================================
-- 15. complaint_escalations
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.complaint_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  escalated_to uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  escalation_level integer NOT NULL DEFAULT 1 CHECK (escalation_level >= 1),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_complaint_escalations_complaint_id ON public.complaint_escalations (complaint_id);
CREATE INDEX IF NOT EXISTS idx_complaint_escalations_escalated_to ON public.complaint_escalations (escalated_to);
