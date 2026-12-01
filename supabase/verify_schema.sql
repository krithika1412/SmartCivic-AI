-- SmartCivic AI — Database Relationship, Constraint & RLS Verification Script

-- 1. Verify all 26 SmartCivic AI tables exist in public schema
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'users',
    'wards',
    'zones',
    'departments',
    'officers',
    'complaints',
    'complaint_media',
    'complaint_history',
    'complaint_reports',
    'complaint_feedback',
    'notifications',
    'complaint_categories',
    'department_ward_mapping',
    'sla_rules',
    'complaint_escalations',
    'risk_engine_config',
    'complaint_severity_audit',
    'routing_fallback_rules',
    'routing_history',
    'complaint_merge_history',
    'complaint_reassignments',
    'supervisor_assignments',
    'escalation_notification_policies',
    'notification_dispatch_log',
    'duplicate_detection_config',
    'ai_inference_logs'
  )
ORDER BY table_name;

-- 1b. Verify private Storage bucket & Realtime publication tables
SELECT id, name, public, file_size_limit, allowed_mime_types
FROM storage.buckets
WHERE id = 'complaint-media';

SELECT pubname, schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
ORDER BY tablename;

-- 2. Verify Row Level Security (RLS) is enabled on all 15 tables
SELECT relname AS table_name, relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY relname;

-- 3. Verify all foreign key constraints
SELECT
  tc.table_name,
  kcu.column_name,
  ccu.table_name AS foreign_table_name,
  ccu.column_name AS foreign_column_name,
  rc.delete_rule
FROM information_schema.table_constraints AS tc
JOIN information_schema.key_column_usage AS kcu
  ON tc.constraint_name = kcu.constraint_name
JOIN information_schema.constraint_column_usage AS ccu
  ON ccu.constraint_name = tc.constraint_name
JOIN information_schema.referential_constraints AS rc
  ON rc.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'FOREIGN KEY'
  AND tc.table_schema = 'public'
ORDER BY tc.table_name, kcu.column_name;

-- 4. Verify seeded reference & operational counts
SELECT 'zones' AS entity, count(*) AS row_count FROM public.zones
UNION ALL SELECT 'wards', count(*) FROM public.wards
UNION ALL SELECT 'departments', count(*) FROM public.departments
UNION ALL SELECT 'complaint_categories', count(*) FROM public.complaint_categories
UNION ALL SELECT 'department_ward_mapping', count(*) FROM public.department_ward_mapping
UNION ALL SELECT 'sla_rules', count(*) FROM public.sla_rules
UNION ALL SELECT 'users', count(*) FROM public.users
UNION ALL SELECT 'officers', count(*) FROM public.officers
UNION ALL SELECT 'complaints', count(*) FROM public.complaints
UNION ALL SELECT 'complaint_history', count(*) FROM public.complaint_history
UNION ALL SELECT 'complaint_media', count(*) FROM public.complaint_media
UNION ALL SELECT 'complaint_reports', count(*) FROM public.complaint_reports
UNION ALL SELECT 'complaint_feedback', count(*) FROM public.complaint_feedback
UNION ALL SELECT 'complaint_escalations', count(*) FROM public.complaint_escalations
UNION ALL SELECT 'notifications', count(*) FROM public.notifications;
