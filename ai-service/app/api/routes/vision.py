from typing import List
from fastapi import APIRouter, File, UploadFile

from app.schemas.image import AnalyzeImagesResponse
from app.services.image_analysis_service import ImageAnalysisService

router = APIRouter(tags=["cv-image-analysis"])


@router.post("/analyze-image", response_model=AnalyzeImagesResponse)
async def analyze_image_endpoint(
    files: List[UploadFile] = File(..., description="One or more civic complaint photos (JPG, PNG, WebP)"),
) -> AnalyzeImagesResponse:
    """Analyze uploaded civic complaint photos using OpenCV quality/feature checks and replaceable CV classifier."""
    service = ImageAnalysisService()
    return await service.analyze_uploads(files)
