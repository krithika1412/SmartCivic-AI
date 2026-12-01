from datetime import datetime, timezone
import math
from typing import Any, Dict, List, Optional
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.ml.taxonomy import CIVIC_TAXONOMY
from app.schemas.duplicate import (
    DuplicateCandidate,
    DuplicateCheckPayload,
    DuplicateCheckResultResponse,
    DuplicateConfigSchema,
    UpdateDuplicateConfigRequest,
)

EXCLUDED_CANDIDATE_STATUSES = {"closed", "rejected"}
EARTH_RADIUS_METERS = 6_371_000.0


def haversine_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in meters between two WGS84 coordinate pairs."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lambda / 2.0) ** 2)
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_METERS * c


def _normalize_category(cat: Optional[str]) -> str:
    if not cat:
        return ""
    cleaned = cat.strip()
    if cleaned in CIVIC_TAXONOMY:
        return CIVIC_TAXONOMY[cleaned].legacy_db_category.lower()
    return cleaned.lower()


def _parse_iso_datetime(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def _cosine_vec_similarity(v1: List[float], v2: List[float]) -> Optional[float]:
    if not v1 or not v2 or len(v1) != len(v2):
        return None
    a = np.array(v1, dtype=float)
    b = np.array(v2, dtype=float)
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom <= 1e-9:
        return None
    return max(0.0, min(1.0, float(np.dot(a, b) / denom)))


class DuplicateDetectionService:
    """
    Multi-signal AI Duplicate Incident Detection Service.
    Combines TF-IDF cosine text similarity, category/subcategory matching, Haversine GPS distance,
    ward matching, temporal proximity, and optional image feature similarity while preserving
    reporting citizen identities privately.
    """

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()

    async def check_duplicates(
        self,
        payload: DuplicateCheckPayload,
        client: Optional[SupabaseBackendClient] = None,
    ) -> DuplicateCheckResultResponse:
        backend = client or SupabaseBackendClient(self.settings)
        if not backend.is_configured:
            return DuplicateCheckResultResponse(
                status="not_configured",
                has_potential_duplicates=False,
                potential_duplicates=[],
                candidates=[],
                similarity_threshold=payload.similarity_threshold,
                suggestion_threshold=payload.suggestion_threshold,
                max_distance_meters=payload.max_distance_meters,
                message="Supabase backend not configured; duplicate lookup skipped.",
            )

        effective_payload = payload
        try:
            cfg_rows = await backend.select(
                "duplicate_detection_config",
                select_cols="similarity_threshold,suggestion_threshold,max_distance_meters,max_time_window_hours",
                filters={"is_active": "eq.true"},
                limit=1,
            )
            if cfg_rows:
                row = cfg_rows[0]
                effective_payload = payload.model_copy(
                    update={
                        "similarity_threshold": float(row.get("similarity_threshold", payload.similarity_threshold)),
                        "suggestion_threshold": float(row.get("suggestion_threshold", payload.suggestion_threshold)),
                        "max_distance_meters": float(row.get("max_distance_meters", payload.max_distance_meters)),
                        "max_time_window_hours": float(row.get("max_time_window_hours", payload.max_time_window_hours)),
                    }
                )
        except Exception:
            pass

        existing = await backend.select(
            "complaints",
            select_cols=(
                "id,complaint_number,title,description,category,subcategory,status,"
                "latitude,longitude,address,ward_id,duplicate_parent_id,created_at"
            ),
            order="created_at.desc",
            limit=200,
        )

        return self.evaluate_candidates(payload=effective_payload, existing_complaints=existing)

    async def get_active_config(
        self,
        client: Optional[SupabaseBackendClient] = None,
    ) -> DuplicateConfigSchema:
        backend = client or SupabaseBackendClient(self.settings)
        if not backend.is_configured:
            return DuplicateConfigSchema()
        try:
            rows = await backend.select(
                "duplicate_detection_config",
                select_cols="similarity_threshold,suggestion_threshold,max_distance_meters,max_time_window_hours",
                filters={"is_active": "eq.true"},
                limit=1,
            )
            if rows:
                r = rows[0]
                return DuplicateConfigSchema(
                    similarity_threshold=float(r["similarity_threshold"]),
                    suggestion_threshold=float(r["suggestion_threshold"]),
                    max_distance_meters=int(r["max_distance_meters"]),
                    max_time_window_hours=int(r["max_time_window_hours"]),
                )
        except Exception:
            pass
        return DuplicateConfigSchema()

    async def update_config(
        self,
        admin_user_id: str,
        payload: UpdateDuplicateConfigRequest,
        client: Optional[SupabaseBackendClient] = None,
    ) -> DuplicateConfigSchema:
        current = await self.get_active_config(client=client)
        merged = DuplicateConfigSchema(
            similarity_threshold=(
                payload.similarity_threshold
                if payload.similarity_threshold is not None
                else current.similarity_threshold
            ),
            suggestion_threshold=(
                payload.suggestion_threshold
                if payload.suggestion_threshold is not None
                else current.suggestion_threshold
            ),
            max_distance_meters=(
                payload.max_distance_meters
                if payload.max_distance_meters is not None
                else current.max_distance_meters
            ),
            max_time_window_hours=(
                payload.max_time_window_hours
                if payload.max_time_window_hours is not None
                else current.max_time_window_hours
            ),
        )
        if merged.similarity_threshold < merged.suggestion_threshold:
            raise ValueError("similarity_threshold must be >= suggestion_threshold.")

        backend = client or SupabaseBackendClient(self.settings)
        if backend.is_configured:
            await backend.upsert_rows(
                "duplicate_detection_config",
                {
                    "config_name": "default",
                    "similarity_threshold": merged.similarity_threshold,
                    "suggestion_threshold": merged.suggestion_threshold,
                    "max_distance_meters": merged.max_distance_meters,
                    "max_time_window_hours": merged.max_time_window_hours,
                    "is_active": True,
                    "updated_by": admin_user_id,
                },
                on_conflict="config_name",
            )
        return merged

    def evaluate_candidates(
        self,
        *,
        payload: DuplicateCheckPayload,
        existing_complaints: List[Dict[str, Any]],
        now_utc: Optional[datetime] = None,
    ) -> DuplicateCheckResultResponse:
        now = now_utc or datetime.now(timezone.utc)
        candidate_text = f"{payload.title} {payload.description}".strip()
        cand_cat_norm = _normalize_category(payload.category)
        cand_sub = (payload.subcategory or "").strip().lower()

        # Filter to open primary complaints within the temporal window
        filtered_rows: List[Dict[str, Any]] = []
        time_diffs: Dict[str, float] = {}
        distances: Dict[str, Optional[float]] = {}

        for row in existing_complaints:
            cid = str(row.get("id", ""))
            if not cid or cid == payload.exclude_complaint_id:
                continue
            if row.get("duplicate_parent_id") is not None:
                # Match against primary incidents only
                continue
            if str(row.get("status", "")).lower() in EXCLUDED_CANDIDATE_STATUSES:
                continue

            # Temporal context check
            created_dt = _parse_iso_datetime(row.get("created_at"))
            if created_dt is not None:
                diff_hours = max(0.0, (now - created_dt).total_seconds() / 3600.0)
                if diff_hours > payload.max_time_window_hours:
                    continue
            else:
                diff_hours = 0.0

            # Category incompatibility guard (never merge unrelated categories)
            row_cat_norm = _normalize_category(row.get("category"))
            if cand_cat_norm and row_cat_norm and cand_cat_norm != row_cat_norm:
                continue

            # Spatial distance guard
            row_lat = row.get("latitude")
            row_lon = row.get("longitude")
            dist_m: Optional[float] = None
            if (
                payload.latitude is not None
                and payload.longitude is not None
                and row_lat is not None
                and row_lon is not None
            ):
                dist_m = haversine_distance_meters(
                    payload.latitude,
                    payload.longitude,
                    float(row_lat),
                    float(row_lon),
                )
                if dist_m > payload.max_distance_meters:
                    continue
            else:
                # Without GPS on both, require explicit same ward to avoid random cross-city matches
                if not (payload.ward_id and row.get("ward_id") == payload.ward_id):
                    continue

            filtered_rows.append(row)
            time_diffs[cid] = round(diff_hours, 2)
            distances[cid] = round(dist_m, 1) if dist_m is not None else None

        if not filtered_rows:
            return DuplicateCheckResultResponse(
                status="clear",
                has_potential_duplicates=False,
                potential_duplicates=[],
                candidates=[],
                similarity_threshold=payload.similarity_threshold,
                suggestion_threshold=payload.suggestion_threshold,
                max_distance_meters=payload.max_distance_meters,
                message="No similar open incidents found within spatial and temporal bounds.",
            )

        # Compute TF-IDF cosine text similarity in one vectorized batch
        corpus = [candidate_text] + [
            f"{r.get('title', '')} {r.get('description', '')}".strip() for r in filtered_rows
        ]
        vectorizer = TfidfVectorizer(ngram_range=(1, 2), stop_words="english", min_df=1)
        try:
            matrix = vectorizer.fit_transform(corpus)
            text_sims = cosine_similarity(matrix[0:1], matrix[1:])[0]
        except ValueError:
            text_sims = np.zeros(len(filtered_rows))

        matches: List[DuplicateCandidate] = []
        for idx, row in enumerate(filtered_rows):
            cid = str(row["id"])
            text_sim = float(text_sims[idx])

            # Hard guard: never merge completely unrelated descriptions even in same ward
            if text_sim < 0.20:
                continue

            dist_m = distances[cid]
            diff_h = time_diffs[cid]
            same_ward = bool(payload.ward_id and row.get("ward_id") == payload.ward_id)

            # Without GPS, require strong text similarity so same-ward unrelated complaints stay separate
            if dist_m is None and text_sim < 0.55:
                continue

            row_cat_norm = _normalize_category(row.get("category"))
            if cand_cat_norm and row_cat_norm:
                cat_score = 1.0 if cand_cat_norm == row_cat_norm else 0.0
            else:
                cat_score = 0.5

            row_sub = (row.get("subcategory") or "").strip().lower()
            if cand_sub and row_sub:
                sub_score = 1.0 if cand_sub == row_sub else 0.2
            else:
                sub_score = 0.5

            temporal_score = max(0.15, 1.0 - (diff_h / payload.max_time_window_hours) * 0.85)
            ward_score = 1.0 if same_ward else 0.0

            if dist_m is not None:
                spatial_score = max(0.0, 1.0 - (dist_m / payload.max_distance_meters))
                composite = (
                    0.45 * text_sim
                    + 0.25 * spatial_score
                    + 0.15 * cat_score
                    + 0.05 * sub_score
                    + 0.05 * temporal_score
                    + 0.05 * ward_score
                )
            else:
                composite = (
                    0.65 * text_sim
                    + 0.20 * cat_score
                    + 0.10 * sub_score
                    + 0.05 * temporal_score
                )

            img_sim: Optional[float] = None
            if payload.image_feature_vector and isinstance(row.get("image_feature_vector"), list):
                img_sim = _cosine_vec_similarity(
                    payload.image_feature_vector,
                    row["image_feature_vector"],
                )
                if img_sim is not None:
                    composite = 0.85 * composite + 0.15 * img_sim

            composite = round(max(0.0, min(1.0, composite)), 4)

            if composite < payload.suggestion_threshold:
                continue

            match_level = "high" if composite >= payload.similarity_threshold else "suggestion"
            reasons = [f"Text similarity {int(round(text_sim * 100))}%"]
            if dist_m is not None:
                reasons.append(f"{dist_m:.0f}m apart")
            elif same_ward:
                reasons.append("Same ward")
            if cand_cat_norm and row_cat_norm == cand_cat_norm:
                reasons.append("Matching category")
            reasons.append(f"Reported {diff_h:.1f}h ago")

            matches.append(
                DuplicateCandidate(
                    complaint_id=cid,
                    complaint_number=str(row.get("complaint_number", "")),
                    title=str(row.get("title", "")),
                    category=str(row.get("category", "")),
                    subcategory=row.get("subcategory"),
                    status=str(row.get("status", "")),
                    address=row.get("address"),
                    ward_id=row.get("ward_id"),
                    distance_meters=dist_m,
                    time_diff_hours=diff_h,
                    text_similarity=round(text_sim, 4),
                    image_similarity=round(img_sim, 4) if img_sim is not None else None,
                    similarity_score=composite,
                    match_level=match_level,
                    reasons=reasons,
                )
            )

        matches.sort(key=lambda m: m.similarity_score, reverse=True)
        top_matches = matches[:5]

        return DuplicateCheckResultResponse(
            status="matches_found" if top_matches else "clear",
            has_potential_duplicates=len(top_matches) > 0,
            potential_duplicates=[m.complaint_number for m in top_matches],
            candidates=top_matches,
            similarity_threshold=payload.similarity_threshold,
            suggestion_threshold=payload.suggestion_threshold,
            max_distance_meters=payload.max_distance_meters,
            message=(
                f"Found {len(top_matches)} potentially similar active incident(s) nearby."
                if top_matches
                else "No similar active incidents met the similarity threshold."
            ),
        )
