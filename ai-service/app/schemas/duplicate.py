from typing import List, Literal, Optional
from pydantic import BaseModel, Field


class DuplicateCheckPayload(BaseModel):
    """Input payload for multi-signal duplicate incident detection."""

    title: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=5000)
    category: Optional[str] = None
    subcategory: Optional[str] = None
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    ward_id: Optional[str] = None
    exclude_complaint_id: Optional[str] = None
    image_feature_vector: Optional[List[float]] = None

    # Configurable thresholds
    similarity_threshold: float = Field(default=0.72, ge=0.1, le=1.0)
    suggestion_threshold: float = Field(default=0.50, ge=0.1, le=1.0)
    max_distance_meters: float = Field(default=250.0, gt=0.0, le=5000.0)
    max_time_window_hours: float = Field(default=168.0, gt=0.0, le=2160.0)


class DuplicateCandidate(BaseModel):
    """Privacy-preserving duplicate incident match (never exposes reporting citizen PII)."""

    complaint_id: str
    complaint_number: str
    title: str
    category: str
    subcategory: Optional[str] = None
    status: str
    address: Optional[str] = None
    ward_id: Optional[str] = None
    distance_meters: Optional[float] = None
    time_diff_hours: Optional[float] = None
    text_similarity: float
    image_similarity: Optional[float] = None
    similarity_score: float
    match_level: Literal["high", "suggestion"]
    reasons: List[str] = Field(default_factory=list)


class DuplicateCheckResultResponse(BaseModel):
    """Structured response from DuplicateDetectionService."""

    status: str
    has_potential_duplicates: bool
    potential_duplicates: List[str] = Field(default_factory=list)
    candidates: List[DuplicateCandidate] = Field(default_factory=list)
    similarity_threshold: float
    suggestion_threshold: float
    max_distance_meters: float
    message: str


class SupportingReportSummary(BaseModel):
    """Anonymized citizen corroboration or linked duplicate summary for Officer UI."""

    source_type: Literal["corroboration_report", "linked_duplicate"]
    reporter_label: str
    complaint_number: Optional[str] = None
    title: Optional[str] = None
    description: str
    status: Optional[str] = None
    duplicate_confidence: Optional[float] = None
    created_at: str


class MergeHistoryItem(BaseModel):
    id: str
    primary_complaint_id: str
    duplicate_complaint_id: Optional[str] = None
    confidence_score: Optional[float] = None
    action: str
    notes: Optional[str] = None
    created_at: str


class OfficerDuplicateOverviewResponse(BaseModel):
    """Officer view of a primary incident, anonymized supporting reports, and merge history."""

    primary_complaint: dict
    supporting_reports_count: int
    duplicate_confidence: Optional[float] = None
    duplicate_review_status: str
    supporting_items: List[SupportingReportSummary] = Field(default_factory=list)
    merge_history: List[MergeHistoryItem] = Field(default_factory=list)


class StaffMergeDecisionRequest(BaseModel):
    action: Literal["confirm", "dismiss"]
    primary_complaint_id: Optional[str] = None
    notes: Optional[str] = Field(default=None, max_length=500)


class DuplicateConfigSchema(BaseModel):
    similarity_threshold: float = Field(default=0.72, ge=0.30, le=0.99)
    suggestion_threshold: float = Field(default=0.50, ge=0.20, le=0.95)
    max_distance_meters: int = Field(default=250, ge=10, le=10000)
    max_time_window_hours: int = Field(default=168, ge=1, le=8760)


class UpdateDuplicateConfigRequest(BaseModel):
    similarity_threshold: Optional[float] = Field(default=None, ge=0.30, le=0.99)
    suggestion_threshold: Optional[float] = Field(default=None, ge=0.20, le=0.95)
    max_distance_meters: Optional[int] = Field(default=None, ge=10, le=10000)
    max_time_window_hours: Optional[int] = Field(default=None, ge=1, le=8760)
