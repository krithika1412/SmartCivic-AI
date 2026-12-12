export type UserRole = 'citizen' | 'officer' | 'department_head' | 'supervisor' | 'admin';

export type ComplaintSeverity = 'Low' | 'Medium' | 'High';

export type ComplaintStatus =
  | 'submitted'
  | 'triaged'
  | 'assigned'
  | 'accepted'
  | 'in_progress'
  | 'on_hold'
  | 'awaiting_verification'
  | 'escalated'
  | 'resolved'
  | 'closed'
  | 'rejected'
  | 'reopened';

export type OfficerAvailability = 'available' | 'busy' | 'on_leave' | 'offline';

export type NotificationType =
  | 'info'
  | 'assignment'
  | 'status_update'
  | 'escalation'
  | 'sla_warning'
  | 'resolution'
  | 'alert'
  | 'info_request'
  | 'feedback_request';

export interface OfficerProfile {
  id: string;
  user_id: string;
  department_id: string | null;
  ward_id?: string | null;
  zone_id: string;
  designation: string;
  availability_status: OfficerAvailability;
  escalation_supervisor_id?: string | null;
  is_active: boolean;
}

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  phone?: string | null;
  role: UserRole;
  profile_image?: string | null;
  created_at?: string;
  officer?: OfficerProfile | null;
}

export interface Zone {
  id: string;
  zone_name: string;
  zone_code: string;
}

export interface Ward {
  id: string;
  ward_number: string;
  ward_name: string;
  zone_id: string;
  boundary_geojson?: unknown;
  is_active: boolean;
  zones?: Zone | null;
}

export interface Department {
  id: string;
  department_name: string;
  department_code: string;
  description?: string | null;
  main_department_id?: string | null;
  contact_email?: string | null;
  require_resolution_proof?: boolean;
  is_active: boolean;
}

export interface Complaint {
  id: string;
  complaint_number: string;
  citizen_id: string;
  title: string;
  description: string;
  category: string;
  subcategory?: string | null;
  severity: ComplaintSeverity;
  ai_severity?: ComplaintSeverity | null;
  human_severity?: ComplaintSeverity | null;
  severity_override_reason?: string | null;
  needs_human_review?: boolean;
  risk_assessment?: Record<string, unknown> | null;
  ai_confidence?: number | null;
  status: ComplaintStatus;
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
  ward_id?: string | null;
  zone_id?: string | null;
  location_verification_status?:
    | 'verified_polygon'
    | 'manual_unverified'
    | 'outside_boundaries'
    | 'missing_boundaries'
    | 'unverified';
  needs_location_verification?: boolean;
  assigned_department_id?: string | null;
  assigned_officer_id?: string | null;
  routing_status?:
    | 'pending'
    | 'assigned'
    | 'fallback_assigned'
    | 'department_assigned'
    | 'central_review_queue';
  routing_explanation?: string | null;
  duplicate_parent_id?: string | null;
  supporting_reports_count?: number;
  duplicate_confidence?: number | null;
  duplicate_review_status?:
    | 'none'
    | 'suggested_review'
    | 'confirmed_duplicate'
    | 'linked_primary'
    | 'dismissed';
  risk_score: number;
  created_at: string;
  updated_at: string;
  due_at?: string | null;
  resolved_at?: string | null;
  accepted_at?: string | null;
  started_at?: string | null;
  assigned_at?: string | null;
  is_priority?: boolean;
  sla_breached?: boolean;
  escalation_monitoring_started_at?: string | null;
  info_requested_at?: string | null;
  info_request_message?: string | null;
  work_completion_summary?: string | null;
  rejection_reason?: string | null;
  reassignment_requested?: boolean;
  reassignment_reason?: string | null;
  resolution_cycle?: number;
  citizen_verification_status?:
    | 'pending'
    | 'accepted'
    | 'partially_resolved'
    | 'not_resolved';
  reopen_count?: number;
  supervisor_verification_status?: 'not_requested' | 'pending' | 'approved' | 'rejected';
  supervisor_verified_by?: string | null;
  supervisor_verified_at?: string | null;
  supervisor_verification_remarks?: string | null;
}

export type MediaPurpose =
  | 'citizen_evidence'
  | 'citizen_dispute'
  | 'officer_inspection'
  | 'officer_resolution';

export interface ComplaintMedia {
  id: string;
  complaint_id: string;
  file_path: string;
  media_type: 'image' | 'video' | 'audio' | 'document';
  media_purpose?: MediaPurpose;
  uploaded_by?: string | null;
  uploaded_at: string;
}

export interface ComplaintHistory {
  id: string;
  complaint_id: string;
  changed_by?: string | null;
  old_status?: string | null;
  new_status: string;
  remarks?: string | null;
  created_at: string;
}

export interface ComplaintReport {
  id: string;
  complaint_id: string;
  citizen_id: string;
  additional_description: string;
  created_at: string;
}

export type VerificationOutcome = 'accepted' | 'partially_resolved' | 'not_resolved';
export type SupervisorDisputeStatus =
  | 'none'
  | 'pending_review'
  | 'confirmed_reopen'
  | 'closed_after_review';

export interface ComplaintFeedback {
  id: string;
  complaint_id: string;
  citizen_id: string;
  rating: number;
  feedback_text?: string | null;
  verification_outcome?: VerificationOutcome;
  resolution_cycle?: number;
  reopened_complaint?: boolean;
  supervisor_review_status?: SupervisorDisputeStatus;
  supervisor_reviewed_by?: string | null;
  supervisor_review_notes?: string | null;
  supervisor_reviewed_at?: string | null;
  created_at: string;
}

export interface ComplaintCategory {
  id: string;
  category_name: string;
  subcategories: string[];
  default_department_id?: string | null;
  active: boolean;
}

export interface DepartmentWardMapping {
  id: string;
  department_id: string;
  ward_id: string;
  zone_id: string;
  routing_priority: number;
}

export interface SlaRule {
  id: string;
  category: string;
  severity: ComplaintSeverity;
  department_id?: string | null;
  priority_tier?: 'standard' | 'priority' | 'critical' | null;
  resolution_hours: number;
  acknowledgement_hours?: number;
  is_active?: boolean;
}

export interface EscalationNotificationPolicy {
  id: string;
  policy_name: string;
  department_id?: string | null;
  severity?: ComplaintSeverity | null;
  unacknowledged_escalation_hours: number;
  sla_warning_before_hours: number;
  escalation_cooldown_hours: number;
  auto_escalate_high_severity: boolean;
  notify_in_app: boolean;
  notify_email: boolean;
  is_active: boolean;
  updated_at?: string;
}

export type EscalationStatus = 'pending' | 'approved' | 'rejected' | 'resolved';

export interface ComplaintEscalation {
  id: string;
  complaint_id: string;
  escalated_to: string;
  escalated_by?: string | null;
  escalation_level: number;
  reason: string;
  status?: EscalationStatus;
  reviewed_by?: string | null;
  review_notes?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface SupervisorAssignment {
  id: string;
  user_id: string;
  zone_id?: string | null;
  ward_id?: string | null;
  department_id?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface ReassignmentRequestRecord {
  id: string;
  complaint_id: string;
  requested_by: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by?: string | null;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  complaint_id?: string | null;
  title: string;
  message: string;
  notification_type: NotificationType;
  target_role?: UserRole | null;
  is_read: boolean;
  created_at: string;
}

export interface AIServiceHealth {
  status: string;
  service: string;
  environment: string;
  modules: Record<string, string>;
}

export interface ServiceResult<T> {
  data: T | null;
  error: string | null;
  isUnconfigured?: boolean;
}

export type FallbackStrategy =
  | 'designated_officer'
  | 'zone_least_loaded'
  | 'department_head'
  | 'central_review_queue';

export interface RoutingFallbackRule {
  id: string;
  department_id?: string | null;
  zone_id?: string | null;
  ward_id?: string | null;
  fallback_officer_id?: string | null;
  fallback_strategy: FallbackStrategy;
  notify_supervisor: boolean;
  notify_main_department: boolean;
  is_active: boolean;
  created_at: string;
}

export interface RoutingHistoryEntry {
  id: string;
  complaint_id: string;
  category: string;
  subcategory?: string | null;
  ward_id?: string | null;
  zone_id?: string | null;
  department_id?: string | null;
  officer_id?: string | null;
  fallback_officer_id?: string | null;
  routing_status: string;
  routing_priority?: number | null;
  used_fallback: boolean;
  escalated: boolean;
  explanation: string;
  created_at: string;
}

export interface ComplaintMergeHistoryEntry {
  id: string;
  primary_complaint_id: string;
  duplicate_complaint_id?: string | null;
  merged_by?: string | null;
  confidence_score?: number | null;
  action:
    | 'linked_duplicate'
    | 'corroborated_report'
    | 'suggested_for_review'
    | 'staff_confirmed_merge'
    | 'staff_dismissed';
  notes?: string | null;
  created_at: string;
}
