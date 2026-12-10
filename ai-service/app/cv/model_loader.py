from functools import lru_cache
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

import cv2
import joblib
import numpy as np

from app.core.config import get_settings
from app.cv.base import (
    BaseImageClassifier,
    ImagePrediction,
    UNCERTAIN_IMAGE_CATEGORY,
    VisualFeatures,
)

ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"
DEFAULT_CV_ONNX_PATH = ARTIFACTS_DIR / "civic_image_model.onnx"
DEFAULT_CV_META_PATH = ARTIFACTS_DIR / "civic_image_model_meta.json"
DEFAULT_CV_ARTIFACT_PATH = ARTIFACTS_DIR / "civic_image_model.joblib"


def preprocess_bgr_for_cnn(
    image_bgr: np.ndarray,
    *,
    input_size: int = 224,
    mean: Optional[List[float]] = None,
    std: Optional[List[float]] = None,
) -> np.ndarray:
    """
    Convert decoded OpenCV BGR image into NCHW float32 RGB tensor normalized
    with ImageNet channel statistics matching torchvision eval preprocessing.
    """
    norm_mean = np.array(mean or [0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
    norm_std = np.array(std or [0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)

    h, w = image_bgr.shape[:2]
    resize_short = max(input_size, int(round(input_size * 256 / 224)))
    if h < w:
        new_h = resize_short
        new_w = max(input_size, int(round(w * (resize_short / float(h)))))
    else:
        new_w = resize_short
        new_h = max(input_size, int(round(h * (resize_short / float(w)))))

    resized = cv2.resize(image_bgr, (new_w, new_h), interpolation=cv2.INTER_AREA)
    top = max(0, (new_h - input_size) // 2)
    left = max(0, (new_w - input_size) // 2)
    cropped_bgr = resized[top : top + input_size, left : left + input_size]
    if cropped_bgr.shape[0] != input_size or cropped_bgr.shape[1] != input_size:
        cropped_bgr = cv2.resize(cropped_bgr, (input_size, input_size), interpolation=cv2.INTER_AREA)

    rgb = cv2.cvtColor(cropped_bgr, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    normalized = (rgb - norm_mean) / norm_std
    nchw = np.transpose(normalized, (2, 0, 1))[np.newaxis, :, :, :]
    return np.ascontiguousarray(nchw, dtype=np.float32)


class FallbackUncertainImageClassifier(BaseImageClassifier):
    """
    Honest OpenCV-only fallback used when no trained CV weights exist.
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


class OnnxCnnImageClassifier(BaseImageClassifier):
    """
    MobileNetV3 transfer-learned CNN inference wrapper running natively via ONNX Runtime.
    Paired with civic_image_model.onnx and civic_image_model_meta.json.
    """

    def __init__(
        self,
        onnx_path: Path = DEFAULT_CV_ONNX_PATH,
        meta_path: Optional[Path] = None,
    ) -> None:
        self.onnx_path = onnx_path
        self.meta_path = meta_path or onnx_path.with_name(f"{onnx_path.stem}_meta.json")
        self._session: Optional[Any] = None
        self._input_name: str = "input"
        self._meta: Dict[str, Any] = {}

    @property
    def is_model_loaded(self) -> bool:
        return self._session is not None and bool(self._meta.get("classes"))

    @property
    def classes(self) -> List[str]:
        return list(self._meta.get("classes") or [])

    def load(self) -> None:
        if not self.onnx_path.exists() or not self.meta_path.exists():
            return
        try:
            import onnxruntime as ort

            meta = json.loads(self.meta_path.read_text(encoding="utf-8"))
            if not isinstance(meta.get("classes"), list) or len(meta["classes"]) < 2:
                return
            session = ort.InferenceSession(
                str(self.onnx_path),
                providers=["CPUExecutionProvider"],
            )
            self._meta = meta
            self._input_name = session.get_inputs()[0].name
            self._session = session
        except Exception:
            self._session = None
            self._meta = {}

    def predict(self, image_bgr: np.ndarray, features: VisualFeatures) -> ImagePrediction:
        if not self.is_model_loaded:
            return FallbackUncertainImageClassifier().predict(image_bgr, features)

        model_type = str(self._meta.get("model_type", "mobilenet_v3_small_onnx_transfer"))

        if features.is_low_detail or (features.is_blurred and features.is_too_dark):
            return ImagePrediction(
                predicted_image_category=UNCERTAIN_IMAGE_CATEGORY,
                visible_damage_indicators=features.visible_indicators,
                image_confidence=None,
                image_analysis_summary=(
                    "Image quality is too degraded (blurred/dark/low-detail) for reliable CNN inference."
                ),
                model_type=model_type,
                model_loaded=True,
                fallback_used=True,
                uncertainty_reason="Image quality below CNN inference threshold.",
            )

        input_size = int(self._meta.get("input_size", 224))
        mean = self._meta.get("mean")
        std = self._meta.get("std")
        threshold = float(self._meta.get("confidence_threshold", 0.55))
        classes = self.classes

        tensor = preprocess_bgr_for_cnn(
            image_bgr,
            input_size=input_size,
            mean=mean,
            std=std,
        )
        logits = self._session.run(None, {self._input_name: tensor})[0][0]
        shifted = logits - np.max(logits)
        exp_scores = np.exp(shifted)
        probs = exp_scores / np.sum(exp_scores)

        top_idx = int(np.argmax(probs))
        top_conf = round(float(probs[top_idx]), 4)
        top_label = str(classes[top_idx])

        sorted_probs = np.sort(probs)[::-1]
        margin = float(sorted_probs[0] - sorted_probs[1]) if len(sorted_probs) > 1 else 1.0

        if top_conf < threshold or margin < 0.08:
            return ImagePrediction(
                predicted_image_category=UNCERTAIN_IMAGE_CATEGORY,
                visible_damage_indicators=features.visible_indicators,
                image_confidence=top_conf,
                image_analysis_summary=(
                    f"CNN top visual match '{top_label}' ({int(round(top_conf * 100))}%) "
                    f"was below confidence threshold ({int(round(threshold * 100))}%). "
                    "Marked Uncertain for manual/text verification."
                ),
                model_type=model_type,
                model_loaded=True,
                fallback_used=True,
                uncertainty_reason=(
                    f"Low visual classification confidence ({top_conf:.2f} < {threshold:.2f} or ambiguous margin)."
                ),
            )

        return ImagePrediction(
            predicted_image_category=top_label,
            visible_damage_indicators=features.visible_indicators,
            image_confidence=top_conf,
            image_analysis_summary=(
                f"Classified as '{top_label}' ({int(round(top_conf * 100))}% confidence) "
                "using transfer-learned MobileNetV3 ONNX model."
            ),
            model_type=model_type,
            model_loaded=True,
            fallback_used=False,
        )


class CustomTrainedFeatureImageClassifier(BaseImageClassifier):
    """
    Optional custom-trained tabular feature classifier loaded from genuine scikit-learn joblib.
    """

    def __init__(self, artifact_path: Path = DEFAULT_CV_ARTIFACT_PATH) -> None:
        self.artifact_path = artifact_path
        self._artifact: Optional[Dict[str, Any]] = None

    @property
    def is_model_loaded(self) -> bool:
        return self._artifact is not None

    def load(self) -> None:
        if self.artifact_path.exists():
            try:
                loaded = joblib.load(self.artifact_path)
                if isinstance(loaded, dict) and "pipeline" in loaded:
                    self._artifact = loaded
            except Exception:
                self._artifact = None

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
                "by loaded custom CV model."
            ),
            model_type=str(self._artifact.get("model_type", "custom_cv_model")),
            model_loaded=True,
            fallback_used=False,
        )


_override_image_classifier: Optional[BaseImageClassifier] = None


@lru_cache(maxsize=1)
def load_image_classifier() -> BaseImageClassifier:
    """Load trained ONNX CNN or genuine scikit-learn joblib CV model; else return honest OpenCV fallback."""
    settings = get_settings()
    custom_env_path = Path(settings.cv_model_path.strip()) if settings.cv_model_path.strip() else None

    onnx_candidate = (
        custom_env_path
        if custom_env_path and custom_env_path.suffix.lower() == ".onnx"
        else DEFAULT_CV_ONNX_PATH
    )
    if onnx_candidate.exists():
        onnx_clf = OnnxCnnImageClassifier(onnx_candidate)
        onnx_clf.load()
        if onnx_clf.is_model_loaded:
            return onnx_clf

    joblib_candidate = (
        custom_env_path
        if custom_env_path and custom_env_path.suffix.lower() == ".joblib"
        else DEFAULT_CV_ARTIFACT_PATH
    )
    if joblib_candidate.exists():
        custom = CustomTrainedFeatureImageClassifier(joblib_candidate)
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
