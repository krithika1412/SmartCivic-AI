# SmartCivic AI — Supabase Database Migrations & Integration

## Migration Order
Run the SQL files in `supabase/migrations/` in numeric order using the Supabase CLI (`supabase db push`) or the Supabase Dashboard SQL Editor:
1. `migrations/202612010001_extensions_and_tables.sql` — All 15 tables, UUID PKs, foreign keys, cascading rules, `CHECK` constraints, and indexes.
2. `migrations/202612010002_triggers_and_functions.sql` — `updated_at` trigger, `SC-YYYY-NNNNN` complaint number generator, SLA `due_at` calculation, `complaint_history` audit trail, role escalation protection, and `auth.users` signup sync.
3. `migrations/202612010003_rls_policies.sql` — Database-verified Row Level Security policies for `citizen`, `officer`, `department_head`, `supervisor`, and `admin` roles.
4. `migrations/202612010004_storage_and_realtime.sql` — Private `complaint-media` storage bucket + RLS policies + Realtime publication setup.
5. `migrations/202612010005_risk_engine_and_severity_audit.sql` — Admin-configurable `risk_engine_config`, separate `ai_severity` / `human_severity` columns, and `complaint_severity_audit` logging.
6. `migrations/202612010006_location_verification.sql` — `location_verification_status` and `needs_location_verification` flags on `complaints`.
7. `migrations/202612010007_routing_engine_and_history.sql` — `routing_history`, `routing_fallback_rules`, `DEPT-REVIEW` central queue, and complaint routing audit fields.
8. `migrations/202612010008_duplicate_detection_and_merges.sql` — `supporting_reports_count`, `duplicate_confidence`, `duplicate_review_status`, and `complaint_merge_history`.
9. `migrations/202612010009_officer_workflow_and_statuses.sql` — Officer workflow statuses (`accepted`, `awaiting_verification`, `reopened`), `media_purpose`, `require_resolution_proof`, `complaint_reassignments`, and staff notification RLS.
10. `migrations/202612010010_department_head_and_supervisor_workflow.sql` — Supervisor multi-scope assignments (`supervisor_assignments`), escalation approval tracking (`complaint_escalations.status/reviewed_by`), cross-scope assignment trigger guard (`trg_complaints_enforce_staff_scope`), and staff-to-staff notification RLS.
11. `migrations/202612010011_sla_policies_notifications_and_escalation_monitor.sql` — Admin-configurable department/priority `sla_rules`, `escalation_notification_policies`, `notification_dispatch_log` deduplication, submission notification trigger, and SLA breach tracking columns.
12. `migrations/202612010012_admin_ai_and_duplicate_settings.sql` — Admin-configurable `duplicate_detection_config` table (similarity threshold, suggestion threshold, spatial distance, time window) with Admin-only write RLS.
13. `migrations/202612010013_citizen_resolution_verification_and_feedback.sql` — Resolution verification outcomes, per-cycle unique feedback tracking, citizen dispute photo purpose, supervisor dispute review fields, and atomic `submit_citizen_resolution_verification` RPC + notifications.
14. `migrations/202612010014_security_audit_hardening.sql` — `restrict_officer_self_update` trigger, scoped `users_select_policy` PII protection, hardened `complaint-media` storage object RLS (`try_parse_uuid` + `can_access_complaint`), citizen insert safeguards, notification recipient constraints, `complaints.ai_model_version`, and `ai_inference_logs`.

## Seed & Verification
1. Run `seed.sql` to populate zones, wards (with GeoJSON boundaries), hierarchical departments, categories, SLA rules, ward-department routing mappings, and demo accounts/complaints.
2. Run `verify_schema.sql` to verify all 26 tables, RLS flags, storage bucket configuration, foreign key cascade rules, and row counts.

## Security Policy
- Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy `VITE_SUPABASE_ANON_KEY`) are exposed to the React frontend.
- `SUPABASE_SERVICE_ROLE_KEY` must remain strictly on the backend (`ai-service/.env` or Render server secrets).
- RLS policies never trust frontend claims or JWT `user_metadata`; authorization reads verified rows from `public.users` and `public.officers`.
