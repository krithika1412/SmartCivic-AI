from typing import List, Optional
from pydantic import BaseModel


class ImageQualityMetricsSchema(BaseModel):
    original_width: int
    original_height: int
    resized_width: int
    resized_height: int
    blur_score: float
    mean_brightness: float
    contrast_std: float
    edge_density: float
    is_blurred: bool
    is_too_dark: bool
    is_overexposed: bool
    is_low_detail: bool


class SingleImageAnalysisResult(BaseModel):
    filename: str
    content_type: str
    file_size_bytes: int
    predicted_image_category: str
    visible_damage_indicators: List[str]
    image_confidence: Optional[float] = None
    image_analysis_summary: str
    model_type: str
    model_loaded: bool
    fallback_used: bool
    uncertainty_reason: Optional[str] = None
    quality_metrics: ImageQualityMetricsSchema


class AnalyzeImagesResponse(BaseModel):
    total_images: int
    usable_images: int
    predicted_image_category: str
    visible_damage_indicators: List[str]
    image_confidence: Optional[float] = None
    image_analysis_summary: str
    model_type: str
    model_loaded: bool
    fallback_used: bool
    results: List[SingleImageAnalysisResult]
