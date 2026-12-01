from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import List


@dataclass
class AlternativeCategoryScore:
    category: str
    confidence: float


@dataclass
class ClassificationPrediction:
    predicted_category: str
    predicted_subcategory: str
    confidence: float
    alternative_categories: List[AlternativeCategoryScore]
    keywords: List[str]
    reason: str
    model_type: str
    fallback_used: bool


class BaseComplaintClassifier(ABC):
    """Replaceable interface for civic complaint text classifiers (TF-IDF, Transformer, LLM, etc.)."""

    @abstractmethod
    def load(self) -> None:
        """Load trained weights, vectorizers, or model artifacts into memory."""

    @abstractmethod
    def predict(
        self,
        title: str,
        description: str,
        confidence_threshold: float = 0.25,
    ) -> ClassificationPrediction:
        """Run inference on complaint title + description and return structured prediction."""
