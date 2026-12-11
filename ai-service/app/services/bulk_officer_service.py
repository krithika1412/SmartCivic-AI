from collections import defaultdict
import logging
import re
import secrets
import string
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.core.supabase_client import SupabaseBackendClient
from app.schemas.admin import (
    BulkOfficerCreateResponse,
    BulkOfficerPreviewItem,
    BulkOfficerPreviewResponse,
    BulkOfficerProvisionItemResult,
    BulkOfficerVerificationReport,
    DepartmentCoverageSummary,
    WardCoverageSummary,
)

logger = logging.getLogger(__name__)


def _slugify(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "", value.strip().lower())
    return cleaned or "unit"


def _dept_slug(department_code: str, department_name: str) -> str:
    raw = department_code.strip().lower()
    if raw.startswith("dept-"):
        raw = raw[5:]
    slug = _slugify(raw)
    if slug == "unit":
        slug = _slugify(department_name)[:12]
    return slug


def _build_officer_email(
    *,
    ward_number: str,
    department_code: str,
    department_name: str,
    email_domain: str,
    email_prefix: Optional[str],
) -> str:
    ward_part = _slugify(ward_number)
    dept_part = _dept_slug(department_code, department_name)
    domain = email_domain.strip().lower().lstrip("@")
    if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", domain):
        raise ValueError(f"Invalid email domain '{email_domain}'. Provide a valid domain such as smartcivic.gov.")
    local_token = f"officer.{ward_part}.{dept_part}"
    prefix = (email_prefix or "").strip().lower()
    if prefix:
        safe_prefix = re.sub(r"[^a-z0-9._-]+", "", prefix.split("@", 1)[0]) or "civic"
        return f"{safe_prefix}+{local_token}@{domain}"
    return f"{local_token}@{domain}"


def generate_secure_initial_password(length: int = 16) -> str:
    """Generate a CSPRNG password guaranteed to include upper, lower, digit, and symbol."""
    if length < 12:
        length = 12
    symbols = "!@#$%^&*-_"
    required = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice(symbols),
    ]
    alphabet = string.ascii_letters + string.digits + symbols
    rest = [secrets.choice(alphabet) for _ in range(length - len(required))]
    combined = required + rest
    secrets.SystemRandom().shuffle(combined)
    return "".join(combined)


def _natural_ward_sort_key(ward_number: str) -> Tuple[int, str]:
    digits = re.findall(r"\d+", ward_number)
    return (int(digits[0]) if digits else 9999, ward_number)


async def _load_reference_snapshot(
    client: SupabaseBackendClient,
) -> Dict[str, Any]:
    zones = await client.select("zones", select_cols="id,zone_name,zone_code")
    wards = await client.select("wards", select_cols="id,ward_number,ward_name,zone_id,is_active")
    departments = await client.select(
        "departments",
        select_cols="id,department_name,department_code,is_active",
    )
    mappings = await client.select(
        "department_ward_mapping",
        select_cols="id,department_id,ward_id,zone_id,routing_priority",
    )
    officers = await client.select(
        "officers",
        select_cols="id,user_id,department_id,ward_id,zone_id,is_active",
    )
    users = await client.select("users", select_cols="id,email,role")
    return {
        "zones": zones,
        "wards": wards,
        "departments": departments,
        "mappings": mappings,
        "officers": officers,
        "users": users,
    }


def _compute_verification_report(snapshot: Dict[str, Any]) -> BulkOfficerVerificationReport:
    zone_by_id = {str(z["id"]): z for z in snapshot["zones"]}
    ward_by_id = {str(w["id"]): w for w in snapshot["wards"]}
    dept_by_id = {str(d["id"]): d for d in snapshot["departments"]}
    role_by_uid = {str(u["id"]): str(u.get("role") or "") for u in snapshot["users"]}

    valid_mappings: List[Dict[str, Any]] = []
    expected_by_ward: Dict[str, int] = defaultdict(int)
    expected_by_dept: Dict[str, int] = defaultdict(int)
    valid_pair_keys = set()

    for m in snapshot["mappings"]:
        ward_id = str(m["ward_id"])
        dept_id = str(m["department_id"])
        ward = ward_by_id.get(ward_id)
        dept = dept_by_id.get(dept_id)
        if not ward or not dept:
            continue
        if ward.get("is_active") is False or dept.get("is_active") is False:
            continue
        if (dept_id, ward_id) in valid_pair_keys:
            continue
        valid_pair_keys.add((dept_id, ward_id))
        valid_mappings.append(m)
        expected_by_ward[ward_id] += 1
        expected_by_dept[dept_id] += 1

    active_ward_officers_by_ward: Dict[str, int] = defaultdict(int)
    active_ward_officers_by_dept: Dict[str, int] = defaultdict(int)
    covered_pairs = set()
    total_active_ward_officers = 0

    for off in snapshot["officers"]:
        if not off.get("is_active"):
            continue
        uid = str(off.get("user_id") or "")
        if role_by_uid.get(uid, "officer") != "officer":
            continue
        ward_id = off.get("ward_id")
        dept_id = off.get("department_id")
        if not ward_id or not dept_id:
            continue
        ward_id_s = str(ward_id)
        dept_id_s = str(dept_id)
        total_active_ward_officers += 1
        active_ward_officers_by_ward[ward_id_s] += 1
        active_ward_officers_by_dept[dept_id_s] += 1
        if (dept_id_s, ward_id_s) in valid_pair_keys:
            covered_pairs.add((dept_id_s, ward_id_s))

    counts_by_ward: List[WardCoverageSummary] = []
    for ward_id in sorted(
        expected_by_ward.keys(),
        key=lambda wid: _natural_ward_sort_key(str(ward_by_id[wid].get("ward_number", ""))),
    ):
        ward = ward_by_id[ward_id]
        zone = zone_by_id.get(str(ward.get("zone_id")), {})
        counts_by_ward.append(
            WardCoverageSummary(
                ward_id=ward_id,
                ward_number=str(ward.get("ward_number", "")),
                ward_name=str(ward.get("ward_name", "")),
                zone_code=str(zone.get("zone_code", "")),
                officer_count=active_ward_officers_by_ward[ward_id],
                expected_count=expected_by_ward[ward_id],
            )
        )

    counts_by_department: List[DepartmentCoverageSummary] = []
    for dept_id in sorted(
        expected_by_dept.keys(),
        key=lambda did: str(dept_by_id[did].get("department_code", "")),
    ):
        dept = dept_by_id[dept_id]
        counts_by_department.append(
            DepartmentCoverageSummary(
                department_id=dept_id,
                department_code=str(dept.get("department_code", "")),
                department_name=str(dept.get("department_name", "")),
                officer_count=active_ward_officers_by_dept[dept_id],
                expected_count=expected_by_dept[dept_id],
            )
        )

    total_expected = len(valid_pair_keys)
    total_covered = len(covered_pairs)
    return BulkOfficerVerificationReport(
        total_expected_mappings=total_expected,
        total_covered_mappings=total_covered,
        total_active_ward_officers=total_active_ward_officers,
        coverage_complete=(total_expected > 0 and total_covered == total_expected),
        counts_by_ward=counts_by_ward,
        counts_by_department=counts_by_department,
    )


def _build_plan_from_snapshot(
    snapshot: Dict[str, Any],
    *,
    email_domain: str,
    email_prefix: Optional[str],
) -> Tuple[List[BulkOfficerPreviewItem], BulkOfficerVerificationReport]:
    zone_by_id = {str(z["id"]): z for z in snapshot["zones"]}
    ward_by_id = {str(w["id"]): w for w in snapshot["wards"]}
    dept_by_id = {str(d["id"]): d for d in snapshot["departments"]}
    role_by_uid = {str(u["id"]): str(u.get("role") or "") for u in snapshot["users"]}
    existing_emails = {
        str(u.get("email") or "").strip().lower()
        for u in snapshot["users"]
        if u.get("email")
    }

    # Index existing ward+department officer rows (preserve existing inactive or active accounts)
    existing_pair_officer: Dict[Tuple[str, str], str] = {}
    zone_supervisor_by_zone: Dict[str, str] = {}
    for off in snapshot["officers"]:
        uid = str(off.get("user_id") or "")
        if role_by_uid.get(uid) == "supervisor" and off.get("is_active") and off.get("zone_id"):
            zone_supervisor_by_zone.setdefault(str(off["zone_id"]), uid)
        if off.get("department_id") and off.get("ward_id") and role_by_uid.get(uid, "officer") == "officer":
            key = (str(off["department_id"]), str(off["ward_id"]))
            existing_pair_officer.setdefault(key, str(off["id"]))

    seen_pairs = set()
    seen_planned_emails = set()
    items: List[BulkOfficerPreviewItem] = []

    sorted_mappings = sorted(
        snapshot["mappings"],
        key=lambda m: (
            _natural_ward_sort_key(str(ward_by_id.get(str(m.get("ward_id")), {}).get("ward_number", ""))),
            str(dept_by_id.get(str(m.get("department_id")), {}).get("department_code", "")),
        ),
    )

    for m in sorted_mappings:
        ward_id = str(m["ward_id"])
        dept_id = str(m["department_id"])
        ward = ward_by_id.get(ward_id)
        dept = dept_by_id.get(dept_id)
        if not ward or not dept:
            continue
        if ward.get("is_active") is False or dept.get("is_active") is False:
            continue

        # Inherit authoritative zone_id from ward (verified parent zone)
        zone_id = str(ward.get("zone_id") or "")
        zone = zone_by_id.get(zone_id)
        if not zone_id or not zone:
            continue

        pair_key = (dept_id, ward_id)
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)

        ward_number = str(ward.get("ward_number") or "")
        ward_name = str(ward.get("ward_name") or "")
        dept_code = str(dept.get("department_code") or "")
        dept_name = str(dept.get("department_name") or "")
        zone_code = str(zone.get("zone_code") or "")
        zone_name = str(zone.get("zone_name") or "")

        email = _build_officer_email(
            ward_number=ward_number,
            department_code=dept_code,
            department_name=dept_name,
            email_domain=email_domain,
            email_prefix=email_prefix,
        )
        # Ensure uniqueness inside the generated batch even if codes normalize similarly
        if email in seen_planned_emails:
            local, dom = email.split("@", 1)
            email = f"{local}.{_slugify(dept_id[:6])}@{dom}"
        seen_planned_emails.add(email)

        existing_off_id = existing_pair_officer.get(pair_key)
        if existing_off_id:
            action = "skip_existing_mapping"
            skip_reason = f"Existing officer record ({existing_off_id}) already mapped to {ward_number} / {dept_code}."
        elif email in existing_emails:
            action = "skip_existing_email"
            skip_reason = f"Existing user account already uses email {email}."
        else:
            action = "create"
            skip_reason = None

        items.append(
            BulkOfficerPreviewItem(
                mapping_id=str(m["id"]),
                department_id=dept_id,
                department_code=dept_code,
                department_name=dept_name,
                ward_id=ward_id,
                ward_number=ward_number,
                ward_name=ward_name,
                zone_id=zone_id,
                zone_code=zone_code,
                zone_name=zone_name,
                email=email,
                full_name=f"{ward_number} {dept_name} Officer",
                designation=f"{ward_number} {dept_name} Officer",
                role="officer",
                is_active=True,
                escalation_supervisor_id=zone_supervisor_by_zone.get(zone_id),
                action=action,
                skip_reason=skip_reason,
                existing_officer_id=existing_off_id,
            )
        )

    report = _compute_verification_report(snapshot)
    return items, report


async def preview_bulk_ward_officers(
    client: SupabaseBackendClient,
    *,
    email_domain: str = "smartcivic.gov",
    email_prefix: Optional[str] = None,
) -> BulkOfficerPreviewResponse:
    snapshot = await _load_reference_snapshot(client)
    items, report = _build_plan_from_snapshot(
        snapshot,
        email_domain=email_domain,
        email_prefix=email_prefix,
    )
    will_create = sum(1 for item in items if item.action == "create")
    return BulkOfficerPreviewResponse(
        total_mappings=len(items),
        will_create_count=will_create,
        skipped_count=len(items) - will_create,
        items=items,
        verification_report=report,
    )


async def get_bulk_officer_verification_report(
    client: SupabaseBackendClient,
) -> BulkOfficerVerificationReport:
    snapshot = await _load_reference_snapshot(client)
    return _compute_verification_report(snapshot)


async def execute_bulk_ward_officers_creation(
    client: SupabaseBackendClient,
    *,
    email_domain: str = "smartcivic.gov",
    email_prefix: Optional[str] = None,
) -> BulkOfficerCreateResponse:
    snapshot = await _load_reference_snapshot(client)
    items, _ = _build_plan_from_snapshot(
        snapshot,
        email_domain=email_domain,
        email_prefix=email_prefix,
    )

    results: List[BulkOfficerProvisionItemResult] = []
    created_count = 0
    skipped_count = 0
    failed_count = 0
    attempted_count = 0

    for item in items:
        if item.action != "create":
            skipped_count += 1
            results.append(
                BulkOfficerProvisionItemResult(
                    mapping_id=item.mapping_id,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    status="skipped",
                    officer_id=item.existing_officer_id,
                    detail=item.skip_reason or "Existing account preserved without modification.",
                )
            )
            continue

        attempted_count += 1
        initial_password = generate_secure_initial_password(16)
        try:
            created_auth = await client.create_auth_user(
                email=item.email,
                password=initial_password,
                full_name=item.full_name,
            )
            new_user_id = str(created_auth["id"])

            await client.upsert_rows(
                "users",
                {
                    "id": new_user_id,
                    "full_name": item.full_name,
                    "email": item.email,
                    "role": "officer",
                },
                on_conflict="id",
            )
            officer_rows = await client.upsert_rows(
                "officers",
                {
                    "user_id": new_user_id,
                    "department_id": item.department_id,
                    "ward_id": item.ward_id,
                    "zone_id": item.zone_id,
                    "designation": item.designation,
                    "availability_status": "available",
                    "escalation_supervisor_id": item.escalation_supervisor_id,
                    "is_active": True,
                },
                on_conflict="user_id",
            )
            officer_id = str(officer_rows[0]["id"]) if officer_rows else None
            created_count += 1
            results.append(
                BulkOfficerProvisionItemResult(
                    mapping_id=item.mapping_id,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    status="created",
                    user_id=new_user_id,
                    officer_id=officer_id,
                    initial_password=initial_password,
                    detail="Created auth.users, public.users (officer), and public.officers.",
                )
            )
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            logger.warning(
                "Bulk officer provisioning upstream HTTP error for %s/%s (status=%s)",
                item.ward_number,
                item.department_code,
                status_code,
            )
            failed_count += 1
            results.append(
                BulkOfficerProvisionItemResult(
                    mapping_id=item.mapping_id,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    status="failed",
                    detail=f"Provisioning rejected by Supabase upstream (HTTP {status_code}).",
                )
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Bulk officer provisioning error for %s/%s: %s",
                item.ward_number,
                item.department_code,
                type(exc).__name__,
            )
            failed_count += 1
            results.append(
                BulkOfficerProvisionItemResult(
                    mapping_id=item.mapping_id,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    status="failed",
                    detail="Provisioning failed due to unexpected backend error.",
                )
            )

    post_snapshot = await _load_reference_snapshot(client)
    verification_report = _compute_verification_report(post_snapshot)

    return BulkOfficerCreateResponse(
        total_mappings=len(items),
        attempted_count=attempted_count,
        created_count=created_count,
        skipped_count=skipped_count,
        failed_count=failed_count,
        results=results,
        verification_report=verification_report,
        message=(
            f"Bulk provisioning finished: {created_count} created, "
            f"{skipped_count} skipped (existing preserved), {failed_count} failed."
        ),
    )
