import json
from pathlib import Path
import re
from typing import Any, Dict, List

import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import FeatureUnion, Pipeline

DEFAULT_DATASET_PATH = Path(__file__).resolve().parent / "data" / "civic_complaints_dataset.json"
DEFAULT_ARTIFACT_PATH = Path(__file__).resolve().parent / "artifacts" / "civic_tfidf_model.joblib"


def normalize_complaint_text(text: str) -> str:
    """Normalize punctuation, spacing, and elongated typo characters cleanly for TF-IDF."""
    lowered = (text or "").lower()
    collapsed = re.sub(r"(.)\1{2,}", r"\1\1", lowered)
    cleaned = re.sub(r"[^a-z0-9\s\-']", " ", collapsed)
    return re.sub(r"\s+", " ", cleaned).strip()


def load_training_dataset(dataset_path: Path = DEFAULT_DATASET_PATH) -> List[Dict[str, str]]:
    """Load and validate labeled civic complaint examples from JSON."""
    with dataset_path.open("r", encoding="utf-8") as fh:
        raw = json.load(fh)

    if not isinstance(raw, list) or len(raw) == 0:
        raise ValueError("Training dataset must be a non-empty list of labeled complaints.")

    records: List[Dict[str, str]] = []
    for idx, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError(f"Dataset record at index {idx} must be an object.")
        for key in ("title", "description", "category", "subcategory"):
            if not isinstance(item.get(key), str) or not item[key].strip():
                raise ValueError(f"Dataset record at index {idx} is missing required field '{key}'.")
        records.append(
            {
                "title": item["title"].strip(),
                "description": item["description"].strip(),
                "category": item["category"].strip(),
                "subcategory": item["subcategory"].strip(),
            }
        )
    return records


def build_category_pipeline() -> Pipeline:
    """Create the supervised Word + Char-Ngram TF-IDF + Logistic Regression main category pipeline."""
    return Pipeline(
        [
            (
                "features",
                FeatureUnion(
                    [
                        (
                            "word",
                            TfidfVectorizer(
                                ngram_range=(1, 2),
                                sublinear_tf=True,
                                stop_words="english",
                                min_df=1,
                                max_features=6000,
                            ),
                        ),
                        (
                            "char",
                            TfidfVectorizer(
                                analyzer="char_wb",
                                ngram_range=(3, 5),
                                sublinear_tf=True,
                                min_df=2,
                                max_features=12000,
                            ),
                        ),
                    ],
                    transformer_weights={"word": 1.0, "char": 0.85},
                ),
            ),
            (
                "clf",
                LogisticRegression(
                    C=4.0,
                    max_iter=1500,
                    class_weight="balanced",
                    random_state=42,
                ),
            ),
        ]
    )


def build_subcategory_pipeline() -> Pipeline:
    """Create a supervised Word + Char-Ngram TF-IDF + Logistic Regression subcategory pipeline."""
    return Pipeline(
        [
            (
                "features",
                FeatureUnion(
                    [
                        (
                            "word",
                            TfidfVectorizer(
                                ngram_range=(1, 2),
                                sublinear_tf=True,
                                stop_words="english",
                                min_df=1,
                                max_features=3000,
                            ),
                        ),
                        (
                            "char",
                            TfidfVectorizer(
                                analyzer="char_wb",
                                ngram_range=(3, 5),
                                sublinear_tf=True,
                                min_df=1,
                                max_features=5000,
                            ),
                        ),
                    ],
                    transformer_weights={"word": 1.0, "char": 0.8},
                ),
            ),
            (
                "clf",
                LogisticRegression(
                    C=3.5,
                    max_iter=1500,
                    class_weight="balanced",
                    random_state=42,
                ),
            ),
        ]
    )


def train_and_save_model(
    dataset_path: Path = DEFAULT_DATASET_PATH,
    artifact_path: Path = DEFAULT_ARTIFACT_PATH,
) -> Dict[str, Any]:
    """Train category & subcategory supervised models and serialize them with joblib."""
    records = load_training_dataset(dataset_path)
    texts = [normalize_complaint_text(f"{r['title']} {r['description']}") for r in records]
    categories = [r["category"] for r in records]

    category_pipeline = build_category_pipeline()
    category_pipeline.fit(texts, categories)

    # Train per-category subcategory models where at least 2 distinct subcategories exist
    subcategory_models: Dict[str, Any] = {}
    grouped: Dict[str, List[Dict[str, str]]] = {}
    for row in records:
        grouped.setdefault(row["category"], []).append(row)

    for cat_name, cat_rows in grouped.items():
        sub_labels = [r["subcategory"] for r in cat_rows]
        unique_subs = sorted(set(sub_labels))
        if len(unique_subs) >= 2:
            sub_texts = [normalize_complaint_text(f"{r['title']} {r['description']}") for r in cat_rows]
            sub_pipe = build_subcategory_pipeline()
            sub_pipe.fit(sub_texts, sub_labels)
            subcategory_models[cat_name] = sub_pipe
        else:
            subcategory_models[cat_name] = unique_subs[0]

    artifact: Dict[str, Any] = {
        "model_type": "tfidf_logistic_regression_baseline",
        "sample_count": len(records),
        "classes": list(category_pipeline.classes_),
        "category_pipeline": category_pipeline,
        "subcategory_models": subcategory_models,
    }

    artifact_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(artifact, artifact_path)
    return artifact
