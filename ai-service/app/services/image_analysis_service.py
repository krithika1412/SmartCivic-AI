from typing import List, Optional, Sequence
from fastapi import HTTPException, UploadFile, status

from app.core.security import sanitize_filename, verify_image_magic_bytes
from app.cv.base import UNCERTAIN_IMAGE_CATEGORY
from app.cv.feature_extractor import decode_and_resize_image, extract_visual_features
from app.cv.model_loader import get_image_classifier
from app.schemas.image import (
    AnalyzeImagesResponse,
    ImageQualityMetricsSchema,
    SingleImageAnalysisResult,
)

ALLOWED_IMAGE_CONTENT_TYPES = {"image/jpeg", "image/jpg", "image/png", "image/webp"}
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_IMAGES_PER_REQUEST = 10


class ImageAnalysisService:
    """Validates, resizes, extracts OpenCV visual features, and analyzes one or more complaint images."""

    async def analyze_uploads(self, files: Sequence[UploadFile]) -> AnalyzeImagesResponse:
        if not files:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="At least one image file must be uploaded.",
            )
        if len(files) > MAX_IMAGES_PER_REQUEST:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Maximum {MAX_IMAGES_PER_REQUEST} images allowed per request.",
            )

        classifier = get_image_classifier()
        per_image_results: List[SingleImageAnalysisResult] = []
        aggregated_indicators: List[str] = []

        for upload in files:
            filename = sanitize_filename(upload.filename)
            content_type = (upload.content_type or "").lower().split(";", 1)[0].strip()
            ext = f".{filename.rsplit('.', 1)[-1].lower()}" if "." in filename else ""

            if content_type not in ALLOWED_IMAGE_CONTENT_TYPES or ext not in ALLOWED_EXTENSIONS:
                raise HTTPException(
                    status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                    detail=f"Unsupported image format for '{filename}'. Allowed formats: JPG, PNG, WebP.",
                )

            raw_bytes = await upload.read(MAX_IMAGE_SIZE_BYTES + 1)
            if not raw_bytes:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Uploaded file '{filename}' is empty.",
                )
            if len(raw_bytes) > MAX_IMAGE_SIZE_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"File '{filename}' exceeds the 10 MB maximum size limit.",
                )

            verify_image_magic_bytes(raw_bytes, content_type, ext)

            try:
                resized_bgr, orig_size = decode_and_resize_image(raw_bytes)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid image content in '{filename}': {exc}",
                ) from exc

            features = extract_visual_features(resized_bgr, orig_size)
            prediction = classifier.predict(resized_bgr, features)

            for indicator in prediction.visible_damage_indicators:
                if indicator not in aggregated_indicators:
                    aggregated_indicators.append(indicator)

            per_image_results.append(
                SingleImageAnalysisResult(
                    filename=filename,
                    content_type=content_type or "image/unknown",
                    file_size_bytes=len(raw_bytes),
                    predicted_image_category=prediction.predicted_image_category,
                    visible_damage_indicators=prediction.visible_damage_indicators,
                    image_confidence=prediction.image_confidence,
                    image_analysis_summary=prediction.image_analysis_summary,
                    model_type=prediction.model_type,
                    model_loaded=prediction.model_loaded,
                    fallback_used=prediction.fallback_used,
                    uncertainty_reason=prediction.uncertainty_reason,
                    quality_metrics=ImageQualityMetricsSchema(
                        original_width=features.original_width,
                        original_height=features.original_height,
                        resized_width=features.resized_width,
                        resized_height=features.resized_height,
                        blur_score=features.blur_score,
                        mean_brightness=features.mean_brightness,
                        contrast_std=features.contrast_std,
                        edge_density=features.edge_density,
                        is_blurred=features.is_blurred,
                        is_too_dark=features.is_too_dark,
                        is_overexposed=features.is_overexposed,
                        is_low_detail=features.is_low_detail,
                    ),
                )
            )

        usable_count = sum(
            1
            for item in per_image_results
            if not (
                item.quality_metrics.is_blurred
                or item.quality_metrics.is_too_dark
                or item.quality_metrics.is_low_detail
            )
        )

        # Aggregate predicted category & confidence across images
        confident_results = [
            item
            for item in per_image_results
            if item.image_confidence is not None
            and item.predicted_image_category != UNCERTAIN_IMAGE_CATEGORY
        ]

        if confident_results:
            best = max(confident_results, key=lambda r: r.image_confidence or 0.0)
            overall_category = best.predicted_image_category
            overall_confidence: Optional[float] = best.image_confidence
            overall_fallback = False
            overall_summary = (
                f"Analyzed {len(per_image_results)} image(s) ({usable_count} clear/usable). "
                f"Top visual match: '{overall_category}' ({int(round((overall_confidence or 0) * 100))}% confidence)."
            )
        else:
            overall_category = UNCERTAIN_IMAGE_CATEGORY
            overall_confidence = None
            overall_fallback = True
            overall_summary = (
                f"Analyzed {len(per_image_results)} image(s) with OpenCV ({usable_count} clear/usable). "
                "Image category marked Uncertain because no trained CV weights are loaded or image quality was insufficient."
            )

        return AnalyzeImagesResponse(
            total_images=len(per_image_results),
            usable_images=usable_count,
            predicted_image_category=overall_category,
            visible_damage_indicators=aggregated_indicators[:8],
            image_confidence=overall_confidence,
            image_analysis_summary=overall_summary,
            model_type=per_image_results[0].model_type,
            model_loaded=per_image_results[0].model_loaded,
            fallback_used=overall_fallback,
            results=per_image_results,
        )
