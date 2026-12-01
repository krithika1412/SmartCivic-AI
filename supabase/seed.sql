-- SmartCivic AI — Seed Data (Idempotent)
-- Seeds Zones, Wards (with GeoJSON), Hierarchical Departments, Categories,
-- Department-Ward Mappings, SLA Rules, and Sample Test Users/Complaints.

-- ============================================================================
-- 1. Zones
-- ============================================================================
INSERT INTO public.zones (zone_name, zone_code)
VALUES
  ('Central Civic Zone', 'ZN-CENTRAL'),
  ('North Municipal Zone', 'ZN-NORTH'),
  ('South Municipal Zone', 'ZN-SOUTH')
ON CONFLICT (zone_code) DO UPDATE
  SET zone_name = EXCLUDED.zone_name;

-- ============================================================================
-- 2. Wards (with GeoJSON boundaries)
-- ============================================================================
INSERT INTO public.wards (ward_number, ward_name, zone_id, boundary_geojson, is_active)
SELECT v.ward_number, v.ward_name, z.id, v.geojson::jsonb, true
FROM (
  VALUES
    ('W-01', 'Civic Center Ward', 'ZN-CENTRAL', '{"type":"Polygon","coordinates":[[[77.585,12.970],[77.595,12.970],[77.595,12.980],[77.585,12.980],[77.585,12.970]]]}'),
    ('W-02', 'Market Square Ward', 'ZN-CENTRAL', '{"type":"Polygon","coordinates":[[[77.595,12.970],[77.605,12.970],[77.605,12.980],[77.595,12.980],[77.595,12.970]]]}'),
    ('W-03', 'North Ridge Ward', 'ZN-NORTH', '{"type":"Polygon","coordinates":[[[77.585,12.980],[77.595,12.980],[77.595,12.990],[77.585,12.990],[77.585,12.980]]]}'),
    ('W-04', 'Tech Corridor Ward', 'ZN-NORTH', '{"type":"Polygon","coordinates":[[[77.595,12.980],[77.605,12.980],[77.605,12.990],[77.595,12.990],[77.595,12.980]]]}'),
    ('W-05', 'Lakeside South Ward', 'ZN-SOUTH', '{"type":"Polygon","coordinates":[[[77.585,12.960],[77.595,12.960],[77.595,12.970],[77.585,12.970],[77.585,12.960]]]}'),
    ('W-06', 'Greenbelt South Ward', 'ZN-SOUTH', '{"type":"Polygon","coordinates":[[[77.595,12.960],[77.605,12.960],[77.605,12.970],[77.595,12.970],[77.595,12.960]]]}')
) AS v(ward_number, ward_name, zone_code, geojson)
JOIN public.zones z ON z.zone_code = v.zone_code
ON CONFLICT (ward_number) DO UPDATE
  SET ward_name = EXCLUDED.ward_name,
      zone_id = EXCLUDED.zone_id,
      boundary_geojson = EXCLUDED.boundary_geojson,
      is_active = true;

-- ============================================================================
-- 3. Departments (Main + Hierarchical Sub-Departments)
-- ============================================================================
INSERT INTO public.departments (department_name, department_code, description, main_department_id, contact_email, is_active)
VALUES
  ('Public Works & Infrastructure', 'DEPT-PWD', 'Umbrella department for municipal roads, bridges, and lighting.', NULL, 'pwd@smartcivic.gov', true),
  ('Water & Sanitation Directorate', 'DEPT-WSD', 'Umbrella department for drinking water, sewage, and waste management.', NULL, 'sanitation@smartcivic.gov', true),
  ('Parks & Urban Environment', 'DEPT-ENV', 'Maintains public parks, avenue trees, and urban green spaces.', NULL, 'parks@smartcivic.gov', true)
ON CONFLICT (department_code) DO UPDATE
  SET department_name = EXCLUDED.department_name,
      description = EXCLUDED.description,
      contact_email = EXCLUDED.contact_email,
      is_active = true;

INSERT INTO public.departments (department_name, department_code, description, main_department_id, contact_email, is_active)
SELECT v.department_name, v.department_code, v.description, parent.id, v.contact_email, true
FROM (
  VALUES
    ('Roads & Pothole Maintenance', 'DEPT-ROADS', 'Road surfacing, pothole repairs, and footpath restoration.', 'DEPT-PWD', 'roads@smartcivic.gov'),
    ('Street Lighting & Electrical', 'DEPT-LIGHT', 'Streetlight outages, exposed wiring, and smart poles.', 'DEPT-PWD', 'lighting@smartcivic.gov'),
    ('Water Supply & Pipelines', 'DEPT-WATER', 'Pipe bursts, low pressure, and water contamination issues.', 'DEPT-WSD', 'water@smartcivic.gov'),
    ('Solid Waste & Drainage', 'DEPT-WASTE', 'Garbage collection, overflowing bins, and storm drain clearing.', 'DEPT-WSD', 'waste@smartcivic.gov')
) AS v(department_name, department_code, description, parent_code, contact_email)
JOIN public.departments parent ON parent.department_code = v.parent_code
ON CONFLICT (department_code) DO UPDATE
  SET department_name = EXCLUDED.department_name,
      description = EXCLUDED.description,
      main_department_id = EXCLUDED.main_department_id,
      contact_email = EXCLUDED.contact_email,
      is_active = true;

-- ============================================================================
-- 4. Complaint Categories
-- ============================================================================
INSERT INTO public.complaint_categories (category_name, subcategories, default_department_id, active)
SELECT v.category_name, v.subcategories, d.id, true
FROM (
  VALUES
    ('Roads & Traffic', ARRAY['Pothole', 'Damaged Footpath', 'Road Cave-in', 'Missing Signage'], 'DEPT-ROADS'),
    ('Street Lighting', ARRAY['Pole Outage', 'Flickering Lamp', 'Exposed Cable', 'Timer Malfunction'], 'DEPT-LIGHT'),
    ('Water Supply', ARRAY['Pipe Leakage', 'No Water Supply', 'Contaminated Water', 'Broken Valve'], 'DEPT-WATER'),
    ('Sanitation & Waste', ARRAY['Uncollected Garbage', 'Overflowing Bin', 'Blocked Drain', 'Illegal Dumping'], 'DEPT-WASTE'),
    ('Parks & Trees', ARRAY['Fallen Tree', 'Damaged Park Bench', 'Overgrown Vegetation'], 'DEPT-ENV')
) AS v(category_name, subcategories, dept_code)
JOIN public.departments d ON d.department_code = v.dept_code
ON CONFLICT (category_name) DO UPDATE
  SET subcategories = EXCLUDED.subcategories,
      default_department_id = EXCLUDED.default_department_id,
      active = true;

-- ============================================================================
-- 5. SLA Rules
-- ============================================================================
INSERT INTO public.sla_rules (category, severity, resolution_hours)
VALUES
  ('Roads & Traffic', 'Low', 120),
  ('Roads & Traffic', 'Medium', 72),
  ('Roads & Traffic', 'High', 24),
  ('Street Lighting', 'Low', 96),
  ('Street Lighting', 'Medium', 48),
  ('Street Lighting', 'High', 12),
  ('Water Supply', 'Low', 72),
  ('Water Supply', 'Medium', 36),
  ('Water Supply', 'High', 12),
  ('Sanitation & Waste', 'Low', 72),
  ('Sanitation & Waste', 'Medium', 48),
  ('Sanitation & Waste', 'High', 18),
  ('Parks & Trees', 'Low', 144),
  ('Parks & Trees', 'Medium', 72),
  ('Parks & Trees', 'High', 24)
ON CONFLICT (category, severity) DO UPDATE
  SET resolution_hours = EXCLUDED.resolution_hours;

-- ============================================================================
-- 6. Department-Ward Mapping
-- ============================================================================
INSERT INTO public.department_ward_mapping (department_id, ward_id, zone_id, routing_priority)
SELECT d.id, w.id, w.zone_id, 1
FROM public.departments d
CROSS JOIN public.wards w
WHERE d.department_code IN ('DEPT-ROADS', 'DEPT-LIGHT', 'DEPT-WATER', 'DEPT-WASTE', 'DEPT-ENV')
ON CONFLICT (department_id, ward_id) DO UPDATE
  SET zone_id = EXCLUDED.zone_id,
      routing_priority = EXCLUDED.routing_priority;

-- ============================================================================
-- 7. Sample Test Accounts, Officers & End-to-End Complaints (for Supabase SQL Editor)
-- ============================================================================
DO $$
DECLARE
  v_citizen_id uuid := '11111111-1111-4111-8111-111111111101';
  v_officer_id uuid := '11111111-1111-4111-8111-111111111102';
  v_dept_head_id uuid := '11111111-1111-4111-8111-111111111103';
  v_supervisor_id uuid := '11111111-1111-4111-8111-111111111104';
  v_admin_id uuid := '11111111-1111-4111-8111-111111111105';

  v_zone_central uuid;
  v_ward_w01 uuid;
  v_dept_roads uuid;
  v_dept_pwd uuid;
  v_officer_record_id uuid;
  v_complaint_1_id uuid;
  v_complaint_2_id uuid;
BEGIN
  PERFORM set_config('search_path', 'public, extensions, auth', true);

  SELECT id INTO v_zone_central FROM public.zones WHERE zone_code = 'ZN-CENTRAL' LIMIT 1;
  SELECT id INTO v_ward_w01 FROM public.wards WHERE ward_number = 'W-01' LIMIT 1;
  SELECT id INTO v_dept_roads FROM public.departments WHERE department_code = 'DEPT-ROADS' LIMIT 1;
  SELECT id INTO v_dept_pwd FROM public.departments WHERE department_code = 'DEPT-PWD' LIMIT 1;

  -- Create sample auth.users rows if running with auth schema privileges (idempotent)
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  VALUES
    (v_citizen_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'citizen.demo@smartcivic.gov', crypt('SmartCivic!2026', gen_salt('bf')), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{"full_name":"Aarav Citizen"}', now(), now()),
    (v_officer_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'officer.demo@smartcivic.gov', crypt('SmartCivic!2026', gen_salt('bf')), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{"full_name":"Maya Field Officer"}', now(), now()),
    (v_dept_head_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'depthead.demo@smartcivic.gov', crypt('SmartCivic!2026', gen_salt('bf')), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{"full_name":"Rohan Dept Head"}', now(), now()),
    (v_supervisor_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'supervisor.demo@smartcivic.gov', crypt('SmartCivic!2026', gen_salt('bf')), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{"full_name":"Priya Zone Supervisor"}', now(), now()),
    (v_admin_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin.demo@smartcivic.gov', crypt('SmartCivic!2026', gen_salt('bf')), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{"full_name":"Vikram System Admin"}', now(), now())
  ON CONFLICT (id) DO NOTHING;

  -- Ensure email provider identities exist for GoTrue password sign-in
  INSERT INTO auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  )
  SELECT
    u.id,
    u.id,
    u.id::text,
    jsonb_build_object('sub', u.id::text, 'email', u.email),
    'email',
    now(),
    now(),
    now()
  FROM auth.users u
  WHERE u.id IN (v_citizen_id, v_officer_id, v_dept_head_id, v_supervisor_id, v_admin_id)
    AND NOT EXISTS (
      SELECT 1 FROM auth.identities i WHERE i.user_id = u.id AND i.provider = 'email'
    );

  -- Assign verified roles in public.users
  UPDATE public.users SET role = 'citizen', full_name = 'Aarav Citizen', phone = '+1-555-0101' WHERE id = v_citizen_id;
  UPDATE public.users SET role = 'officer', full_name = 'Maya Field Officer', phone = '+1-555-0102' WHERE id = v_officer_id;
  UPDATE public.users SET role = 'department_head', full_name = 'Rohan Dept Head', phone = '+1-555-0103' WHERE id = v_dept_head_id;
  UPDATE public.users SET role = 'supervisor', full_name = 'Priya Zone Supervisor', phone = '+1-555-0104' WHERE id = v_supervisor_id;
  UPDATE public.users SET role = 'admin', full_name = 'Vikram System Admin', phone = '+1-555-0105' WHERE id = v_admin_id;

  -- Create officer / supervisor / dept-head scope records in public.officers
  INSERT INTO public.officers (user_id, department_id, ward_id, zone_id, designation, availability_status, escalation_supervisor_id, is_active)
  VALUES
    (v_officer_id, v_dept_roads, v_ward_w01, v_zone_central, 'Junior Road Inspector', 'available', v_supervisor_id, true),
    (v_dept_head_id, v_dept_pwd, NULL, v_zone_central, 'Chief Engineer - Public Works', 'available', NULL, true),
    (v_supervisor_id, v_dept_pwd, NULL, v_zone_central, 'Central Zone Vigilance Supervisor', 'available', NULL, true)
  ON CONFLICT (user_id) DO UPDATE
    SET department_id = EXCLUDED.department_id,
        ward_id = EXCLUDED.ward_id,
        zone_id = EXCLUDED.zone_id,
        designation = EXCLUDED.designation,
        escalation_supervisor_id = EXCLUDED.escalation_supervisor_id,
        is_active = true;

  SELECT id INTO v_officer_record_id FROM public.officers WHERE user_id = v_officer_id LIMIT 1;

  -- Seed sample parent complaint & duplicate/resolved complaints
  INSERT INTO public.complaints (
    id, complaint_number, citizen_id, title, description, category, subcategory,
    severity, ai_confidence, status, latitude, longitude, address,
    ward_id, zone_id, assigned_department_id, assigned_officer_id, risk_score
  )
  VALUES (
    '22222222-2222-4222-8222-222222222201',
    'SC-2026-00001',
    v_citizen_id,
    'Deep pothole on MG Road near Metro Gate 2',
    'Large water-filled pothole causing two-wheeler skids during peak traffic.',
    'Roads & Traffic',
    'Pothole',
    'High',
    0.9450,
    'in_progress',
    12.9752,
    77.5901,
    'MG Road, Metro Gate 2, Civic Center Ward',
    v_ward_w01,
    v_zone_central,
    v_dept_roads,
    v_officer_record_id,
    82.50
  )
  ON CONFLICT (complaint_number) DO NOTHING;

  SELECT id INTO v_complaint_1_id FROM public.complaints WHERE complaint_number = 'SC-2026-00001' LIMIT 1;

  INSERT INTO public.complaints (
    id, complaint_number, citizen_id, title, description, category, subcategory,
    severity, ai_confidence, status, latitude, longitude, address,
    ward_id, zone_id, assigned_department_id, assigned_officer_id, duplicate_parent_id, risk_score
  )
  VALUES (
    '22222222-2222-4222-8222-222222222202',
    'SC-2026-00002',
    v_citizen_id,
    'Road surface crater near Civic Metro Entrance',
    'Severe asphalt damage right outside Gate 2 causing congestion.',
    'Roads & Traffic',
    'Pothole',
    'Medium',
    0.8920,
    'resolved',
    12.9754,
    77.5903,
    'MG Road, Civic Center Ward',
    v_ward_w01,
    v_zone_central,
    v_dept_roads,
    v_officer_record_id,
    v_complaint_1_id,
    55.00
  )
  ON CONFLICT (complaint_number) DO NOTHING;

  SELECT id INTO v_complaint_2_id FROM public.complaints WHERE complaint_number = 'SC-2026-00002' LIMIT 1;

  -- Seed media, report, feedback, escalation, and notification
  IF v_complaint_1_id IS NOT NULL THEN
    INSERT INTO public.complaint_media (complaint_id, file_path, media_type)
    SELECT v_complaint_1_id, '11111111-1111-4111-8111-111111111101/SC-2026-00001/pothole.jpg', 'image'
    WHERE NOT EXISTS (
      SELECT 1 FROM public.complaint_media WHERE complaint_id = v_complaint_1_id
    );

    INSERT INTO public.complaint_reports (complaint_id, citizen_id, additional_description)
    SELECT v_complaint_1_id, v_citizen_id, 'Waterlogging after evening rain has widened the pothole.'
    WHERE NOT EXISTS (
      SELECT 1 FROM public.complaint_reports WHERE complaint_id = v_complaint_1_id
    );

    INSERT INTO public.complaint_escalations (complaint_id, escalated_to, escalation_level, reason)
    SELECT v_complaint_1_id, v_supervisor_id, 1, 'High traffic risk zone requiring priority repair'
    WHERE NOT EXISTS (
      SELECT 1 FROM public.complaint_escalations WHERE complaint_id = v_complaint_1_id
    );

    INSERT INTO public.notifications (user_id, complaint_id, title, message, notification_type, is_read)
    SELECT v_citizen_id, v_complaint_1_id, 'Complaint Routed to Roads & Pothole Maintenance', 'Your complaint SC-2026-00001 has been assigned to a field officer.', 'assignment', false
    WHERE NOT EXISTS (
      SELECT 1 FROM public.notifications WHERE complaint_id = v_complaint_1_id AND user_id = v_citizen_id
    );
  END IF;

  IF v_complaint_2_id IS NOT NULL THEN
    INSERT INTO public.complaint_feedback (complaint_id, citizen_id, rating, feedback_text)
    VALUES (v_complaint_2_id, v_citizen_id, 5, 'Prompt inspection and road patching completed.')
    ON CONFLICT (complaint_id, citizen_id) DO NOTHING;
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped auth.users demo seeding due to insufficient privileges; reference data seeded.';
END $$;
