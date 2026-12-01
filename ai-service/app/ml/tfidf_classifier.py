from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np

from app.ml.base import (
    AlternativeCategoryScore,
    BaseComplaintClassifier,
    ClassificationPrediction,
)
from app.ml.taxonomy import (
    CIVIC_TAXONOMY,
    UNKNOWN_FALLBACK_CATEGORY,
    UNKNOWN_FALLBACK_SUBCATEGORY,
)
from app.ml.trainer import (
    DEFAULT_ARTIFACT_PATH,
    DEFAULT_DATASET_PATH,
    train_and_save_model,
)


class TfidfComplaintClassifier(BaseComplaintClassifier):
    """
    Supervised TF-IDF + Logistic Regression baseline classifier.
    Separated cleanly behind BaseComplaintClassifier so transformer or LLM models
    can replace it without changing API handlers.
    """

    def __init__(
        self,
        artifact_path: Path = DEFAULT_ARTIFACT_PATH,
        dataset_path: Path = DEFAULT_DATASET_PATH,
    ) -> None:
        self.artifact_path = artifact_path
        self.dataset_path = dataset_path
        self._artifact: Optional[Dict[str, Any]] = None

    @property
    def is_loaded(self) -> bool:
        return self._artifact is not None

    def load(self) -> None:
        """Load trained joblib model artifact, training from dataset if not yet built."""
        if self.artifact_path.exists():
            self._artifact = joblib.load(self.artifact_path)
        else:
            self._artifact = train_and_save_model(
                dataset_path=self.dataset_path,
                artifact_path=self.artifact_path,
            )

    def _ensure_loaded(self) -> Dict[str, Any]:
        if self._artifact is None:
            self.load()
        assert self._artifact is not None
        return self._artifact

    def _extract_keywords(
        self,
        category_pipeline: Any,
        text: str,
        target_class_index: int,
        limit: int = 5,
    ) -> List[str]:
        vectorizer = category_pipeline.named_steps["tfidf"]
        clf = category_pipeline.named_steps["clf"]

        vec = vectorizer.transform([text])
        nonzero_indices = vec.nonzero()[1]
        if len(nonzero_indices) == 0:
            return []

        feature_names = vectorizer.get_feature_names_out()
        class_coefs = clf.coef_[target_class_index]

        scored_terms = []
        for col_idx in nonzero_indices:
            tfidf_val = float(vec[0, col_idx])
            coef_val = float(class_coefs[col_idx])
            # Prefer terms positively associated with the predicted class, weighted by TF-IDF
            contribution = tfidf_val * max(coef_val, 0.05)
            scored_terms.append((contribution, str(feature_names[col_idx])))

        scored_terms.sort(key=lambda item: item[0], reverse=True)
        seen = set()
        keywords: List[str] = []
        for _, term in scored_terms:
            if term not in seen:
                seen.add(term)
                keywords.append(term)
            if len(keywords) >= limit:
                break
        return keywords

    def _predict_subcategory(
        self,
        artifact: Dict[str, Any],
        predicted_category: str,
        text: str,
    ) -> str:
        sub_models = artifact["subcategory_models"]
        sub_entry = sub_models.get(predicted_category)
        if isinstance(sub_entry, str):
            return sub_entry
        if sub_entry is not None and hasattr(sub_entry, "predict"):
            return str(sub_entry.predict([text])[0])

        taxonomy_entry = CIVIC_TAXONOMY.get(predicted_category)
        if taxonomy_entry and taxonomy_entry.subcategories:
            return taxonomy_entry.subcategories[0]
        return UNKNOWN_FALLBACK_SUBCATEGORY

    def predict(
        self,
        title: str,
        description: str,
        confidence_threshold: float = 0.25,
    ) -> ClassificationPrediction:
        artifact = self._ensure_loaded()
        category_pipeline = artifact["category_pipeline"]
        combined_text = f"{title.strip()} {description.strip()}".strip()

        vectorizer = category_pipeline.named_steps["tfidf"]
        vec = vectorizer.transform([combined_text])
        has_known_vocabulary = vec.nnz > 0

        probs: np.ndarray = category_pipeline.predict_proba([combined_text])[0]
        classes: List[str] = list(category_pipeline.classes_)
        ranked_indices = np.argsort(probs)[::-1]

        top_idx = int(ranked_indices[0])
        top_category = classes[top_idx]
        top_confidence = round(float(probs[top_idx]), 4)

        alternatives = [
            AlternativeCategoryScore(
                category=classes[int(idx)],
                confidence=round(float(probs[int(idx)]), 4),
            )
            for idx in ranked_indices[1:4]
        ]

        keywords = self._extract_keywords(category_pipeline, combined_text, top_idx)

        if not has_known_vocabulary or top_confidence < confidence_threshold:
            fallback_sub = UNKNOWN_FALLBACK_SUBCATEGORY
            reason = (
                "No recognized civic domain terms matched the trained vocabulary; "
                f"assigned fallback category '{UNKNOWN_FALLBACK_CATEGORY}'."
                if not has_known_vocabulary
                else f"Top model confidence ({top_confidence:.2f}) was below threshold ({confidence_threshold:.2f}); "
                f"assigned fallback category '{UNKNOWN_FALLBACK_CATEGORY}'."
            )
            return ClassificationPrediction(
                predicted_category=UNKNOWN_FALLBACK_CATEGORY,
                predicted_subcategory=fallback_sub,
                confidence=top_confidence,
                alternative_categories=[
                    AlternativeCategoryScore(category=top_category, confidence=top_confidence),
                    *alternatives[:2],
                ],
                keywords=keywords,
                reason=reason,
                model_type="tfidf_logistic_regression_fallback",
                fallback_used=True,
            )

        predicted_subcategory = self._predict_subcategory(artifact, top_category, combined_text)
        kw_summary = ", ".join(keywords[:4]) if keywords else "contextual n-grams"
        reason = (
            f"Predicted '{top_category}' ({predicted_subcategory}) using supervised TF-IDF + "
            f"Logistic Regression ({int(round(top_confidence * 100))}% confidence) driven by: {kw_summary}."
        )

        return ClassificationPrediction(
            predicted_category=top_category,
            predicted_subcategory=predicted_subcategory,
            confidence=top_confidence,
            alternative_categories=alternatives,
            keywords=keywords,
            reason=reason,
            model_type=str(artifact.get("model_type", "tfidf_logistic_regression_baseline")),
            fallback_used=False,
        )
