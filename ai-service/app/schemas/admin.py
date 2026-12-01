from typing import Literal, Optional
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
