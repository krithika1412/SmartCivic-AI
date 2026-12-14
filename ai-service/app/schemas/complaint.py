from typing import Any, Dict, Optional
from pydantic import BaseModel, Field, field_validator

from app.core.security import sanitize_plain_text


class HealthResponse(BaseModel):
    """Service health and module readiness response."""

    status: str
    service: str
    environment: str
    modules: dict[str, str]


class AnalyzeTextRequest(BaseModel):
    """Input payload for POST /analyze-text NLP classification."""

    title: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=5000)

    @field_validator("title", "description")
    @classmethod
    def must_contain_non_whitespace(cls, value: str) -> str:
        cleaned = sanitize_plain_text(value) or ""
        if not cleaned:
            raise ValueError("Field cannot be blank or whitespace only.")
        return cleaned


class AlternativeCategoryItem(BaseModel):
    """Alternative predicted civic category with probability score."""

    category: str
    confidence: float


class AnalyzeTextResponse(BaseModel):
    """Structured NLP classification response for POST /analyze-text."""

    predicted_category: str
    predicted_subcategory: str
    confidence: float
    alternative_categories: list[AlternativeCategoryItem]
    keywords: list[str]
    reason: str
    model_type: str
    confidence_threshold: float
    fallback_used: bool
    suggested_priority: str
    suggested_department_code: str
    model_version: str = "tfidf_logreg_v1"


class ComplaintAnalysisRequest(BaseModel):
    """Input payload for AI complaint analysis."""

    title: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=5000)
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    address: Optional[str] = Field(default=None, max_length=300)


class ComplaintAnalysisResponse(BaseModel):
    """Structured result from the AI complaint analysis pipeline."""

    status: str
    suggested_category: Optional[str] = None
    suggested_priority: Optional[str] = None
    suggested_department_code: Optional[str] = None
    confidence: Optional[float] = None
    message: str


class RoutingRequest(BaseModel):
    """Input payload for automated department routing."""

    category: str
    subcategory: Optional[str] = None
    priority: str
    ward_code: Optional[str] = None
    ward_id: Optional[str] = None
    zone_id: Optional[str] = None


class RoutingResponse(BaseModel):
    """Automated department routing response."""

    status: str
    department_id: Optional[str] = None
    department_code: Optional[str] = None
    department_name: Optional[str] = None
    officer_id: Optional[str] = None
    routing_status: Optional[str] = None
    routing_priority: Optional[int] = None
    used_fallback: bool = False
    escalated: bool = False
    sla_hours: Optional[int] = None
    explanation: Optional[str] = None
    message: str


class WardLookupRequest(BaseModel):
    """Coordinates for ward and zone resolution."""

    latitude: float = Field(..., ge=-90.0, le=90.0)
    longitude: float = Field(..., ge=-180.0, le=180.0)


class WardLookupResponse(BaseModel):
    """Resolved ward and zone metadata from GeoJSON point-in-polygon analysis."""

    status: str
    ward_id: Optional[str] = None
    ward_code: Optional[str] = None
    ward_name: Optional[str] = None
    zone_id: Optional[str] = None
    zone_code: Optional[str] = None
    zone_name: Optional[str] = None
    mapping_confidence: float = 0.0
    location_verified: bool = False
    requires_staff_verification: bool = True
    message: str


class DuplicateCheckRequest(BaseModel):
    """Payload for duplicate complaint detection."""

    title: str
    description: str
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    category: Optional[str] = None


class DuplicateCheckResponse(BaseModel):
    """Duplicate detection result."""

    status: str
    potential_duplicates: list[str] = Field(default_factory=list)
    similarity_threshold: float = 0.82
    message: str


class ProcessComplaintPayload(BaseModel):
    """Optional multi-modal CV evidence passed by client after uploading images."""

    image_category: Optional[str] = Field(default=None, max_length=120)
    image_confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    visible_damage_indicators: list[str] = Field(default_factory=list, max_length=12)
    image_usable_count: int = Field(default=0, ge=0, le=20)


class ComplaintProcessResponse(BaseModel):
    """Result from automated server-side complaint triage, ward mapping, and routing."""

    complaint_id: str
    complaint_number: str
    status: str
    category: str
    severity: str
    ai_confidence: Optional[float] = None
    text_predicted_category: Optional[str] = None
    text_confidence: Optional[float] = None
    image_predicted_category: Optional[str] = None
    image_confidence: Optional[float] = None
    needs_human_review: bool = False
    ward_code: Optional[str] = None
    zone_code: Optional[str] = None
    assigned_department_code: Optional[str] = None
    assigned_department_name: Optional[str] = None
    assigned_officer_id: Optional[str] = None
    routing_status: Optional[str] = None
    routing_explanation: Optional[str] = None
    escalated: bool = False
    due_at: Optional[str] = None
    message: str


class CorroborateComplaintRequest(BaseModel):
    """Payload for a citizen to support/corroborate an existing incident by complaint number."""

    complaint_number: str = Field(..., min_length=4, max_length=40)
    additional_description: str = Field(..., min_length=5, max_length=2000)


class CorroborateComplaintResponse(BaseModel):
    """Result after recording a corroborating report on an existing complaint."""

    complaint_number: str
    status: str
    message: str


class StaffComplaintAssignRequest(BaseModel):
    """Authorized staff request to assign or reassign a complaint to an active officer."""

    officer_id: str = Field(..., min_length=1, max_length=64)
    reason: str = Field(..., min_length=5, max_length=1500)
    pending_reassignment_id: Optional[str] = Field(default=None, max_length=64)


class StaffComplaintAssignResponse(BaseModel):
    """Result after authorized staff assignment with synchronized routing audit state."""

    complaint: Dict[str, Any]
    routing_status: str
    assigned_department_id: Optional[str] = None
    assigned_officer_id: str
    message: str
