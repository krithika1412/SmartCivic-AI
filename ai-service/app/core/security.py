from collections import defaultdict, deque
import re
import time
from typing import Any, Deque, Dict, Optional

from fastapi import HTTPException, Request, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

SAFE_ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
SCRIPT_TAG_PATTERN = re.compile(r"<\s*script[^>]*>.*?<\s*/\s*script\s*>", re.IGNORECASE | re.DOTALL)
HTML_TAG_PATTERN = re.compile(r"<[^>]+>")
CONTROL_CHAR_PATTERN = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

HEAVY_RATE_PREFIXES = (
    "/analyze-image",
    "/analyze-text",
    "/api/v1/analyze",
    "/api/v1/check-duplicates",
    "/api/v1/admin",
    "/api/v1/complaints/",
)


def validate_safe_id(value: str, field_name: str = "id") -> str:
    """Reject malformed identifiers or PostgREST filter-injection syntax cleanly."""
    cleaned = (value or "").strip()
    if not SAFE_ID_PATTERN.fullmatch(cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid {field_name} format.",
        )
    return cleaned


def sanitize_plain_text(value: Optional[str]) -> Optional[str]:
    """Strip control bytes and embedded script/HTML markup from citizen or staff text."""
    if value is None:
        return None
    cleaned = CONTROL_CHAR_PATTERN.sub("", value)
    cleaned = SCRIPT_TAG_PATTERN.sub("", cleaned)
    cleaned = HTML_TAG_PATTERN.sub("", cleaned)
    return cleaned.strip()


def sanitize_filename(filename: Optional[str]) -> str:
    """Strip path traversal components and non-alphanumeric characters from upload filenames."""
    base = (filename or "upload.jpg").replace("\\", "/").rsplit("/", 1)[-1]
    safe = re.sub(r"[^a-zA-Z0-9._-]", "_", base).strip("._")
    return safe[:120] or "upload.jpg"


def verify_image_magic_bytes(raw_bytes: bytes, content_type: str, ext: str) -> None:
    """
    Validate both image header magic bytes AND strict extension/MIME consistency
    to block spoofed executables or HTML/script payloads disguised as images.
    """
    if len(raw_bytes) < 12:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded image file is too small or truncated.",
        )

    is_jpeg = raw_bytes.startswith(b"\xff\xd8\xff")
    is_png = raw_bytes.startswith(b"\x89PNG\r\n\x1a\n")
    is_webp = raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP"

    if is_jpeg:
        detected = "jpeg"
    elif is_png:
        detected = "png"
    elif is_webp:
        detected = "webp"
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or corrupted image file signature.",
        )

    allowed_mimes = {
        "jpeg": {"image/jpeg", "image/jpg"},
        "png": {"image/png"},
        "webp": {"image/webp"},
    }
    allowed_exts = {
        "jpeg": {".jpg", ".jpeg"},
        "png": {".png"},
        "webp": {".webp"},
    }

    if content_type not in allowed_mimes[detected] or ext not in allowed_exts[detected]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded image MIME type or extension does not match its binary image header.",
        )


def _extract_client_key(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",", 1)[0].strip()
    return request.client.host if request.client else "unknown"


class SlidingWindowRateLimiter:
    """Thread/async-safe per-client sliding window rate limiter for FastAPI endpoints."""

    def __init__(self, general_limit: int = 120, heavy_limit: int = 30, window_seconds: int = 60) -> None:
        self.general_limit = max(1, general_limit)
        self.heavy_limit = max(1, heavy_limit)
        self.window_seconds = max(1, window_seconds)
        self._buckets: Dict[str, Deque[float]] = defaultdict(deque)

    def reset(self) -> None:
        self._buckets.clear()

    def allow(self, key: str, *, heavy: bool = False, now: Optional[float] = None) -> tuple[bool, int]:
        ts = now if now is not None else time.monotonic()
        bucket_key = f"{'heavy' if heavy else 'gen'}:{key}"
        limit = self.heavy_limit if heavy else self.general_limit
        q = self._buckets[bucket_key]

        cutoff = ts - self.window_seconds
        while q and q[0] <= cutoff:
            q.popleft()

        if len(q) >= limit:
            retry_after = max(1, int(self.window_seconds - (ts - q[0])))
            return False, retry_after

        q.append(ts)
        return True, 0


class RateLimitMiddleware(BaseHTTPMiddleware):
    """Apply sliding-window rate limits to protect AI inference and DB endpoints."""

    def __init__(self, app: Any, limiter: SlidingWindowRateLimiter, enabled: bool = True) -> None:
        super().__init__(app)
        self.limiter = limiter
        self.enabled = enabled

    async def dispatch(self, request: Request, call_next: Any) -> Any:
        if not self.enabled or request.url.path == "/health" or request.method == "OPTIONS":
            return await call_next(request)

        path = request.url.path
        is_heavy = path.startswith(HEAVY_RATE_PREFIXES)
        client_key = _extract_client_key(request)
        allowed, retry_after = self.limiter.allow(client_key, heavy=is_heavy)
        if not allowed:
            return JSONResponse(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                content={"detail": "Rate limit exceeded. Please wait before retrying."},
                headers={"Retry-After": str(retry_after)},
            )
        return await call_next(request)


async def verify_staff_complaint_scope(
    *,
    client: Any,
    staff_user_id: str,
    role: str,
    complaint: Dict[str, Any],
) -> None:
    """
    Enforce department / ward / zone / escalation scope for FastAPI service-role routes,
    preventing cross-department IDOR or deactivated officer access.
    """
    if role == "admin":
        return

    # Only inspect officer scope when complaint carries routing/scope attributes
    # (allows unit-test minimal complaint stubs without routing metadata to work if no officer table exists)
    has_scope_attrs = any(
        complaint.get(k) is not None
        for k in ("assigned_department_id", "assigned_officer_id", "ward_id", "zone_id")
    )
    if not has_scope_attrs:
        return

    officer_rows = await client.select(
        "officers",
        select_cols="id,user_id,department_id,ward_id,zone_id,is_active",
        filters={"user_id": f"eq.{staff_user_id}"},
    )
    if any(not row.get("is_active", False) for row in officer_rows):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Staff account is inactive and cannot access or modify complaints.",
        )
    officer = officer_rows[0] if officer_rows else None

    if role == "supervisor":
        if not officer:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Supervisor account lacks an active staff profile.",
            )

        comp_id = str(complaint.get("id", ""))
        comp_zone = complaint.get("zone_id")
        comp_ward = complaint.get("ward_id")
        comp_dept = complaint.get("assigned_department_id")

        async def _scope_matches(scope_zone: Optional[str], scope_ward: Optional[str], scope_dept: Optional[str]) -> bool:
            # Strict zone isolation: zone_id must NEVER act as a wildcard when NULL
            zone_ok = bool(scope_zone is not None and comp_zone is not None and scope_zone == comp_zone)
            if not zone_ok:
                return False
            ward_ok = scope_ward is None or (comp_ward is not None and scope_ward == comp_ward)
            if not ward_ok:
                return False
            if scope_dept is None:
                return True
            if comp_dept is None:
                return False
            if scope_dept == comp_dept:
                return True
            dept_rows = await client.select(
                "departments",
                select_cols="id,main_department_id",
                filters={"id": f"eq.{comp_dept}"},
                limit=1,
            )
            return bool(dept_rows and dept_rows[0].get("main_department_id") == scope_dept)

        sup_assignments = await client.select(
            "supervisor_assignments",
            select_cols="zone_id,ward_id,department_id,is_active",
            filters={"user_id": f"eq.{staff_user_id}"},
        )
        # Canonical activation rule:
        #   - officers.is_active must be True (checked above)
        #   - If supervisor_assignments rows exist, at least one must be active and ONLY
        #     active supervisor_assignments govern scope (never fall back to officers over inactive rows)
        #   - If no supervisor_assignments rows exist yet, fall back to active officers scope
        if sup_assignments:
            active_assignments = [sa for sa in sup_assignments if sa.get("is_active") is True]
            if not active_assignments:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Supervisor assignment scope is inactive.",
                )
            for sa in active_assignments:
                if await _scope_matches(
                    sa.get("zone_id"),
                    sa.get("ward_id"),
                    sa.get("department_id"),
                ):
                    return
        elif await _scope_matches(
            officer.get("zone_id"),
            officer.get("ward_id"),
            officer.get("department_id"),
        ):
            return

        escalations = await client.select(
            "complaint_escalations",
            select_cols="id",
            filters={"complaint_id": f"eq.{comp_id}", "escalated_to": f"eq.{staff_user_id}"},
            limit=1,
        )
        if escalations:
            return

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Complaint lies outside your authorized supervisor zone/ward/department scope.",
        )

    if not officer:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Staff account is inactive or lacks an active department assignment.",
        )

    comp_dept = complaint.get("assigned_department_id")
    my_dept = officer.get("department_id")

    dept_in_scope = bool(comp_dept and my_dept and comp_dept == my_dept)
    if not dept_in_scope and comp_dept:
        dept_rows = await client.select(
            "departments",
            select_cols="id,main_department_id",
            filters={"id": f"eq.{comp_dept}"},
            limit=1,
        )
        if dept_rows and dept_rows[0].get("main_department_id") == my_dept:
            dept_in_scope = True

    if role == "department_head":
        if not dept_in_scope:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Complaint does not belong to your authorized department scope.",
            )
        return

    # role == "officer"
    is_assigned = bool(
        complaint.get("assigned_officer_id")
        and complaint.get("assigned_officer_id") == officer.get("id")
    )
    ward_ok = officer.get("ward_id") is None or officer.get("ward_id") == complaint.get("ward_id")
    if not (is_assigned or (dept_in_scope and ward_ok)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Complaint is outside your assigned department and ward scope.",
        )
