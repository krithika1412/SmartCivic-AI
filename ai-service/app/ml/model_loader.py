from functools import lru_cache
from pathlib import Path
from typing import Optional

from app.core.config import get_settings
from app.ml.base import BaseComplaintClassifier
from app.ml.tfidf_classifier import TfidfComplaintClassifier

_override_classifier: Optional[BaseComplaintClassifier] = None


@lru_cache(maxsize=1)
def load_complaint_classifier() -> BaseComplaintClassifier:
    """Instantiate and load the default supervised complaint classifier (respecting MODEL_PATH if set)."""
    settings = get_settings()
    custom_path = settings.model_path.strip()
    classifier = (
        TfidfComplaintClassifier(artifact_path=Path(custom_path))
        if custom_path
        else TfidfComplaintClassifier()
    )
    classifier.load()
    return classifier


def get_complaint_classifier() -> BaseComplaintClassifier:
    """Return the active classifier instance (allows swapping models in tests or upgrades)."""
    if _override_classifier is not None:
        return _override_classifier
    return load_complaint_classifier()


def set_complaint_classifier(classifier: Optional[BaseComplaintClassifier]) -> None:
    """Override the active complaint classifier implementation (e.g., transformer/LLM or test stub)."""
    global _override_classifier
    _override_classifier = classifier
