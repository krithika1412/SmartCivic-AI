from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field, model_validator

SeverityLevel = Literal["LOW", "MEDIUM", "HIGH"]
DbSeverityLevel = Literal["Low", "Medium", "High"]
EvidenceSource = Literal["text", "image", "location", "reports", "history"]


class RiskAssessmentRequest(BaseModel):
    """Comprehensive multi-modal inputs for the Hybrid Risk & Severity Engine."""

    title: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=5000)

    # 1-3: NLP inputs
    nlp_category: Optional[str] = None
    nlp_subcategory: Optional[str] = None
    text_confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)

    # 4-5: Computer Vision inputs
    image_category: Optional[str] = None
    image_confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    visual_damage_indicators: List[str] = Field(default_factory=list)
    image_usable_count: int = Field(default=0, ge=0)

    # 6-10 & 12: Location, exposure, and contextual impact inputs
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    ward_code: Optional[str] = None
    zone_code: Optional[str] = None
    address: Optional[str] = None
    location_context: Optional[str] = Field(
        default=None,
        description="Optional context such as school, hospital, highway, market, residential, park",
    )
    public_exposure: Optional[Literal["low", "moderate", "high"]] = None
    potential_hazard: Optional[str] = None
    traffic_impact: Optional[Literal["none", "low", "moderate", "high"]] = None
    infrastructure_damage_level: Optional[Literal["none", "minor", "moderate", "severe"]] = None

    # 11 & 13: Corroboration & historical context
    supporting_reports_count: int = Field(default=0, ge=0)
    similar_history_count: int = Field(default=0, ge=0)


class RiskFactorScore(BaseModel):
    """Transparent breakdown for one evaluated risk factor."""

    factor_key: str
    label: str
    score: float = Field(..., ge=0.0, le=100.0)
    weight: float = Field(..., ge=0.0)
    weighted_contribution: float = Field(..., ge=0.0)
    explanation: str
    evidence_sources: List[EvidenceSource] = Field(default_factory=list)
    evidence_available: bool


class RiskEngineConfigSchema(BaseModel):
    """Configurable severity thresholds and factor weights."""

    medium_threshold: float = Field(default=30.0, gt=0.0, lt=100.0)
    high_threshold: float = Field(default=60.0, gt=0.0, le=100.0)
    review_confidence_threshold: float = Field(default=0.60, ge=0.0, le=1.0)
    factor_weights: Dict[str, float]

    @model_validator(mode="after")
    def validate_thresholds(self) -> "RiskEngineConfigSchema":
        if self.high_threshold <= self.medium_threshold:
            raise ValueError("high_threshold must be strictly greater than medium_threshold.")
        return self


class UpdateRiskConfigRequest(BaseModel):
    """Admin payload to update risk thresholds and/or weights."""

    medium_threshold: Optional[float] = Field(default=None, gt=0.0, lt=100.0)
    high_threshold: Optional[float] = Field(default=None, gt=0.0, le=100.0)
    review_confidence_threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    factor_weights: Optional[Dict[str, float]] = None


class RiskAssessmentResponse(BaseModel):
    """Structured, explainable Hybrid Risk & Severity Engine output."""

    risk_score: float = Field(..., ge=0.0, le=100.0)
    severity: SeverityLevel
    db_severity: DbSeverityLevel
    factor_scores: List[RiskFactorScore]
    reason: str
    confidence: float = Field(..., ge=0.0, le=1.0)
    uncertainty_notes: List[str] = Field(default_factory=list)
    review_recommended: bool
    review_reason: Optional[str] = None
    corroborating_sources_count: int
    high_severity_capped: bool = False
    thresholds_used: Dict[str, float]


class SeverityOverrideRequest(BaseModel):
    """Authorized staff payload to revise severity with a mandatory recorded reason."""

    new_severity: DbSeverityLevel
    reason: str = Field(..., min_length=5, max_length=1000)


class SeverityOverrideResponse(BaseModel):
    """Result after recording a human severity revision while preserving original AI severity."""

    complaint_id: str
    ai_severity: Optional[DbSeverityLevel] = None
    human_severity: DbSeverityLevel
    active_severity: DbSeverityLevel
    reason: str
    changed_by: str
    message: str
