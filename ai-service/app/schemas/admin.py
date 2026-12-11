from typing import List, Literal, Optional
from pydantic import BaseModel, Field

StaffCreatableRole = Literal["citizen", "officer", "department_head", "supervisor", "admin"]
StaffAssignmentRole = Literal["officer", "department_head", "supervisor"]


class AdminCreateStaffRequest(BaseModel):
    """Admin-only payload to provision and assign a municipal user or staff account."""

    email: str = Field(..., min_length=5, max_length=254)
    password: str = Field(..., min_length=8, max_length=128)
    full_name: str = Field(..., min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=30)
    role: StaffCreatableRole
    department_id: Optional[str] = None
    zone_id: Optional[str] = None
    ward_id: Optional[str] = None
    designation: Optional[str] = Field(default=None, max_length=120)
    escalation_supervisor_id: Optional[str] = None


class AdminCreateStaffResponse(BaseModel):
    """Response after provisioning a verified user/staff record."""

    user_id: str
    email: str
    full_name: str
    role: StaffCreatableRole
    officer_id: Optional[str] = None
    message: str


class BulkOfficerPlanRequest(BaseModel):
    """Parameters controlling email formatting for bulk officer preview/creation."""

    email_domain: str = Field(default="smartcivic.gov", min_length=3, max_length=120)
    email_prefix: Optional[str] = Field(default=None, max_length=64)


class BulkOfficerCreateRequest(BulkOfficerPlanRequest):
    """Explicit admin confirmation payload to execute bulk ward-department officer creation."""

    confirm: bool = False


class BulkOfficerPreviewItem(BaseModel):
    mapping_id: str
    department_id: str
    department_code: str
    department_name: str
    ward_id: str
    ward_number: str
    ward_name: str
    zone_id: str
    zone_code: str
    zone_name: str
    email: str
    full_name: str
    designation: str
    role: Literal["officer"] = "officer"
    is_active: bool = True
    escalation_supervisor_id: Optional[str] = None
    action: Literal["create", "skip_existing_mapping", "skip_existing_email"]
    skip_reason: Optional[str] = None
    existing_officer_id: Optional[str] = None


class WardCoverageSummary(BaseModel):
    ward_id: str
    ward_number: str
    ward_name: str
    zone_code: str
    officer_count: int
    expected_count: int


class DepartmentCoverageSummary(BaseModel):
    department_id: str
    department_code: str
    department_name: str
    officer_count: int
    expected_count: int


class BulkOfficerVerificationReport(BaseModel):
    total_expected_mappings: int
    total_covered_mappings: int
    total_active_ward_officers: int
    coverage_complete: bool
    counts_by_ward: List[WardCoverageSummary]
    counts_by_department: List[DepartmentCoverageSummary]


class BulkOfficerPreviewResponse(BaseModel):
    total_mappings: int
    will_create_count: int
    skipped_count: int
    items: List[BulkOfficerPreviewItem]
    verification_report: BulkOfficerVerificationReport


class BulkOfficerProvisionItemResult(BaseModel):
    mapping_id: str
    department_id: str
    department_code: str
    department_name: str
    ward_id: str
    ward_number: str
    zone_id: str
    zone_code: str
    email: str
    full_name: str
    designation: str
    status: Literal["created", "skipped", "failed"]
    user_id: Optional[str] = None
    officer_id: Optional[str] = None
    initial_password: Optional[str] = None
    detail: Optional[str] = None


class BulkOfficerCreateResponse(BaseModel):
    total_mappings: int
    attempted_count: int
    created_count: int
    skipped_count: int
    failed_count: int
    results: List[BulkOfficerProvisionItemResult]
    verification_report: BulkOfficerVerificationReport
    message: str


class TestCredentialPreviewItem(BaseModel):
    slot_key: str
    role: Literal["officer", "supervisor"]
    email: str
    full_name: str
    designation: str
    zone_id: str
    zone_code: str
    zone_name: str
    ward_id: Optional[str] = None
    ward_number: Optional[str] = None
    ward_name: Optional[str] = None
    department_id: Optional[str] = None
    department_code: Optional[str] = None
    department_name: Optional[str] = None
    is_active: bool = True
    account_status: Literal["will_create", "existing"]
    action: Literal["create", "skip_existing"]
    reason: Optional[str] = None
    existing_user_id: Optional[str] = None
    existing_officer_id: Optional[str] = None


class TestCredentialsPreviewResponse(BaseModel):
    officers_found: int
    supervisors_found: int
    auth_users_checked: int
    total_planned_accounts: int
    will_create_count: int
    existing_count: int
    items: List[TestCredentialPreviewItem]


class TestCredentialProvisionResultItem(BaseModel):
    slot_key: str
    role: Literal["officer", "supervisor"]
    email: str
    full_name: str
    designation: str
    zone_id: str
    zone_code: str
    zone_name: str
    ward_id: Optional[str] = None
    ward_number: Optional[str] = None
    ward_name: Optional[str] = None
    department_id: Optional[str] = None
    department_code: Optional[str] = None
    department_name: Optional[str] = None
    account_status: Literal["created", "existing", "failed"]
    initial_password: Optional[str] = None
    user_id: Optional[str] = None
    officer_id: Optional[str] = None
    login_verified: Optional[bool] = None
    permission_verified: Optional[bool] = None
    detail: Optional[str] = None


class TestCredentialsCreateResponse(BaseModel):
    officers_found: int
    supervisors_found: int
    created_count: int
    existing_count: int
    failed_count: int
    verified_login_count: int
    results: List[TestCredentialProvisionResultItem]
    message: str
