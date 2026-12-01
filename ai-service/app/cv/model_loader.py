from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Optional

import joblib
import numpy as np

from app.cv.base import (
    BaseImageClassifier,
    ImagePrediction,
    UNCERTAIN_IMAGE_CATEGORY,
    VisualFeatures,
)

DEFAULT_CV_ARTIFACT_PATH = Path(__file__).resolve().parent / "artifacts" / "civic_image_model.joblib"


class FallbackUncertainImageClassifier(BaseImageClassifier):
    """
    Honest OpenCV-only fallback used when no custom trained CV model weights exist.
    Extracts real visual quality & surface indicators via OpenCV while marking semantic
    classification as 'Uncertain' with image_confidence = None.
    """

    @property
    def is_model_loaded(self) -> bool:
        return False

    def load(self) -> None:
        return None

    def predict(self, image_bgr: np.ndarray, features: VisualFeatures) -> ImagePrediction:
        quality_issues = []
        if features.is_blurred:
            quality_issues.append("blurred")
        if features.is_too_dark:
            quality_issues.append("too dark")
        if features.is_overexposed:
            quality_issues.append("overexposed")
        if features.is_low_detail:
            quality_issues.append("low-detail/blank")

        if quality_issues:
            issue_str = ", ".join(quality_issues)
            reason = (
                f"Image quality check flagged photo as {issue_str}; "
                "visual evidence may be unreliable and requires a clearer photo or manual review."
            )
            summary = (
                f"Uncertain image classification ({issue_str}). "
                f"Resized {features.original_width}x{features.original_height} to "
                f"{features.resized_width}x{features.resized_height}. "
                "Upload a sharper, well-lit photo for clearer visual inspection."
            )
        else:
            reason = (
                "No trained computer vision classification weights are currently loaded; "
                "OpenCV visual features were extracted without fabricating semantic confidence."
            )
            summary = (
                f"Image quality acceptable ({features.resized_width}x{features.resized_height}, "
                f"blur score {features.blur_score:.1f}, brightness {features.mean_brightness:.1f}/255). "
                "Semantic image category marked Uncertain pending custom CV model weights."
            )

        return ImagePrediction(
            predicted_image_category=UNCERTAIN_IMAGE_CATEGORY,
            visible_damage_indicators=features.visible_indicators,
            image_confidence=None,
            image_analysis_summary=summary,
            model_type="opencv_feature_extractor_uncertain_fallback",
            model_loaded=False,
            fallback_used=True,
            uncertainty_reason=reason,
        )


class CustomTrainedFeatureImageClassifier(BaseImageClassifier):
    """
    Optional custom-trained image classifier loaded from joblib when a custom
    civic image dataset has been trained and saved to `civic_image_model.joblib`.
    """

    def __init__(self, artifact_path: Path = DEFAULT_CV_ARTIFACT_PATH) -> None:
        self.artifact_path = artifact_path
        self._artifact: Optional[Dict[str, Any]] = None

    @property
    def is_model_loaded(self) -> bool:
        return self._artifact is not None

    def load(self) -> None:
        if self.artifact_path.exists():
            self._artifact = joblib.load(self.artifact_path)

    def predict(self, image_bgr: np.ndarray, features: VisualFeatures) -> ImagePrediction:
        if self._artifact is None:
            return FallbackUncertainImageClassifier().predict(image_bgr, features)

        if features.is_low_detail or (features.is_blurred and features.is_too_dark):
            return ImagePrediction(
                predicted_image_category=UNCERTAIN_IMAGE_CATEGORY,
                visible_damage_indicators=features.visible_indicators,
                image_confidence=None,
                image_analysis_summary="Image is too degraded (blurred/dark/blank) for reliable CV inference.",
                model_type=str(self._artifact.get("model_type", "custom_cv_model")),
                model_loaded=True,
                fallback_used=True,
                uncertainty_reason="Image quality below inference requirements.",
            )

        pipeline = self._artifact["pipeline"]
        feature_vec = np.array(
            [
                [
                    features.blur_score,
                    features.mean_brightness,
                    features.contrast_std,
                    features.edge_density,
                    features.green_ratio,
                    features.dark_surface_ratio,
                    features.high_saturation_ratio,
                    features.bright_spot_ratio,
                    features.water_sheen_ratio,
                ]
            ]
        )
        probs = pipeline.predict_proba(feature_vec)[0]
        classes = list(pipeline.classes_)
        top_idx = int(np.argmax(probs))
        top_conf = round(float(probs[top_idx]), 4)
        top_label = str(classes[top_idx])

        return ImagePrediction(
            predicted_image_category=top_label,
            visible_damage_indicators=features.visible_indicators,
            image_confidence=top_conf,
            image_analysis_summary=(
                f"Classified as '{top_label}' ({int(round(top_conf * 100))}% confidence) "
                f"by loaded custom CV model."
            ),
            model_type=str(self._artifact.get("model_type", "custom_cv_model")),
            model_loaded=True,
            fallback_used=False,
        )


_override_image_classifier: Optional[BaseImageClassifier] = None


@lru_cache(maxsize=1)
def load_image_classifier() -> BaseImageClassifier:
    """Load custom trained CV model if weights exist; otherwise return honest OpenCV fallback."""
    if DEFAULT_CV_ARTIFACT_PATH.exists():
        custom = CustomTrainedFeatureImageClassifier(DEFAULT_CV_ARTIFACT_PATH)
        custom.load()
        if custom.is_model_loaded:
            return custom

    fallback = FallbackUncertainImageClassifier()
    fallback.load()
    return fallback


def get_image_classifier() -> BaseImageClassifier:
    if _override_image_classifier is not None:
        return _override_image_classifier
    return load_image_classifier()


def set_image_classifier(classifier: Optional[BaseImageClassifier]) -> None:
    global _override_image_classifier
    _override_image_classifier = classifier
