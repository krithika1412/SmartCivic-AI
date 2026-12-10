from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import List, Optional
import numpy as np

CIVIC_IMAGE_CATEGORIES: List[str] = [
    "Road potholes",
    "Road cracks and damaged pavement",
    "Garbage accumulation",
    "Overflowing waste bins",
    "Drainage blockage",
    "Water leakage",
    "Broken streetlights",
    "Fallen trees",
    "Damaged public infrastructure",
    "Pothole and road surface damage",
    "Flooding and water accumulation",
    "Broken streetlights or visible infrastructure damage",
    "Open drainage or exposed hazards",
]

UNCERTAIN_IMAGE_CATEGORY = "Uncertain"


@dataclass
class VisualFeatures:
    original_width: int
    original_height: int
    resized_width: int
    resized_height: int
    blur_score: float
    mean_brightness: float
    contrast_std: float
    edge_density: float
    green_ratio: float
    dark_surface_ratio: float
    high_saturation_ratio: float
    bright_spot_ratio: float
    water_sheen_ratio: float
    is_blurred: bool
    is_too_dark: bool
    is_overexposed: bool
    is_low_detail: bool
    visible_indicators: List[str] = field(default_factory=list)


@dataclass
class ImagePrediction:
    predicted_image_category: str
    visible_damage_indicators: List[str]
    image_confidence: Optional[float]
    image_analysis_summary: str
    model_type: str
    model_loaded: bool
    fallback_used: bool
    uncertainty_reason: Optional[str] = None


class BaseImageClassifier(ABC):
    """Replaceable interface for civic image classifiers (custom CNN, ONNX, YOLO, etc.)."""

    @property
    @abstractmethod
    def is_model_loaded(self) -> bool:
        """Whether real trained semantic CV weights are loaded."""

    @abstractmethod
    def load(self) -> None:
        """Load trained model weights into memory if available."""

    @abstractmethod
    def predict(self, image_bgr: np.ndarray, features: VisualFeatures) -> ImagePrediction:
        """Analyze resized BGR image and extracted visual features."""
