-- SmartCivic AI — Reference Seed Data (Idempotent, Sections 1 to 6)
-- Seeds Zones, Wards (with GeoJSON boundaries), Main & Sub-Departments,
-- Complaint Categories, SLA Rules, and Department-Ward Mappings.
-- Excludes demo auth/user accounts and sample operational complaints.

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
ON CONFLICT (
  category,
  severity,
  (COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid)),
  (COALESCE(priority_tier, ''))
) DO UPDATE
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
