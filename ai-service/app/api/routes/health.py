from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.cv.model_loader import get_image_classifier
from app.ml.model_loader import get_complaint_classifier
from app.schemas.complaint import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/")
async def root_status(settings: Settings = Depends(get_settings)) -> dict[str, str]:
    """Provide basic service discovery metadata for direct root URL probes."""
    return {
        "status": "ok",
        "service": settings.app_name,
        "environment": settings.app_env,
        "health": "/health",
    }


@router.get("/health", response_model=HealthResponse)
async def health_check(settings: Settings = Depends(get_settings)) -> HealthResponse:
    """Report FastAPI AI service health and module readiness."""
    classifier = get_complaint_classifier()
    cv_classifier = get_image_classifier()
    supabase_client = SupabaseBackendClient(settings)
    db_status = "connected_config" if supabase_client.is_configured else "awaiting_supabase_env"
    if cv_classifier.is_model_loaded:
        trained_classes = getattr(cv_classifier, "classes", None)
        cv_status = (
            f"model_loaded ({cv_classifier.__class__.__name__}: {', '.join(trained_classes)})"
            if trained_classes
            else f"model_loaded ({cv_classifier.__class__.__name__})"
        )
    else:
        cv_status = "opencv_quality_fallback_no_weights"
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        environment=settings.app_env,
        modules={
            "supabase_backend": db_status,
            "ai_analysis": f"ready ({classifier.__class__.__name__})",
            "image_analysis": cv_status,
            "risk_engine": "ready (HybridRiskEngine)",
            "complaint_routing": "ready" if supabase_client.is_configured else "awaiting_supabase_env",
            "ward_mapping": "ready" if supabase_client.is_configured else "awaiting_supabase_env",
            "duplicate_detection": "ready (DuplicateDetectionService)",
        },
    )
