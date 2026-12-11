import logging
import re
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.core.supabase_client import SupabaseBackendClient
from app.schemas.admin import (
    TestCredentialPreviewItem,
    TestCredentialProvisionResultItem,
    TestCredentialsCreateResponse,
    TestCredentialsPreviewResponse,
)
from app.services.bulk_officer_service import (
    _build_officer_email,
    _natural_ward_sort_key,
    _slugify,
    generate_secure_initial_password,
)

logger = logging.getLogger(__name__)


def _build_supervisor_email(
    *,
    zone_code: str,
    zone_name: str,
    email_domain: str,
    email_prefix: Optional[str],
) -> str:
    raw = zone_code.strip().lower()
    if raw.startswith("zn-"):
        raw = raw[3:]
    zone_slug = _slugify(raw)
    if zone_slug == "unit":
        zone_slug = _slugify(zone_name)[:12]
    domain = email_domain.strip().lower().lstrip("@")
    if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", domain):
        raise ValueError(f"Invalid email domain '{email_domain}'. Provide a valid domain such as smartcivic.gov.")
    local_token = f"supervisor.{zone_slug}"
    prefix = (email_prefix or "").strip().lower()
    if prefix:
        safe_prefix = re.sub(r"[^a-z0-9._-]+", "", prefix.split("@", 1)[0]) or "civic"
        return f"{safe_prefix}+{local_token}@{domain}"
    return f"{local_token}@{domain}"


async def _load_full_staff_snapshot(client: SupabaseBackendClient) -> Dict[str, Any]:
    zones = await client.select("zones", select_cols="id,zone_name,zone_code")
    wards = await client.select("wards", select_cols="id,ward_number,ward_name,zone_id,is_active")
    departments = await client.select("departments", select_cols="id,department_name,department_code,is_active")
    mappings = await client.select(
        "department_ward_mapping",
        select_cols="id,department_id,ward_id,zone_id,routing_priority",
    )
    officers = await client.select(
        "officers",
        select_cols="id,user_id,department_id,ward_id,zone_id,designation,is_active",
    )
    users = await client.select("users", select_cols="id,email,full_name,role")
    sup_assignments = await client.select(
        "supervisor_assignments",
        select_cols="id,user_id,zone_id,ward_id,department_id,is_active",
    )
    auth_users = await client.list_auth_users()
    return {
        "zones": zones,
        "wards": wards,
        "departments": departments,
        "mappings": mappings,
        "officers": officers,
        "users": users,
        "supervisor_assignments": sup_assignments,
        "auth_users": auth_users,
    }


def _build_credentials_plan(
    snapshot: Dict[str, Any],
    *,
    email_domain: str,
    email_prefix: Optional[str],
) -> Tuple[List[TestCredentialPreviewItem], int, int]:
    zone_by_id = {str(z["id"]): z for z in snapshot["zones"]}
    ward_by_id = {str(w["id"]): w for w in snapshot["wards"]}
    dept_by_id = {str(d["id"]): d for d in snapshot["departments"]}
    user_by_id = {str(u["id"]): u for u in snapshot["users"]}

    auth_email_by_id: Dict[str, str] = {}
    auth_emails_lower = set()
    for au in snapshot["auth_users"]:
        email_val = str(au.get("email") or "").strip().lower()
        if email_val:
            auth_emails_lower.add(email_val)
            if au.get("id"):
                auth_email_by_id[str(au["id"])] = email_val

    public_emails_lower = {
        str(u.get("email") or "").strip().lower()
        for u in snapshot["users"]
        if u.get("email")
    }
    all_known_emails = auth_emails_lower | public_emails_lower

    existing_supervisor_by_zone: Dict[str, Dict[str, Any]] = {}
    existing_officer_by_pair: Dict[Tuple[str, str], Dict[str, Any]] = {}
    extra_existing_items: List[TestCredentialPreviewItem] = []

    officers_found = 0
    supervisors_found = 0

    for off in snapshot["officers"]:
        uid = str(off.get("user_id") or "")
        user_rec = user_by_id.get(uid, {})
        urole = str(user_rec.get("role") or "")
        if not off.get("is_active"):
            continue
        if urole == "supervisor":
            supervisors_found += 1
            if off.get("zone_id"):
                existing_supervisor_by_zone.setdefault(
                    str(off["zone_id"]),
                    {"officer": off, "user": user_rec},
                )
        elif urole == "officer":
            officers_found += 1
            if off.get("department_id") and off.get("ward_id"):
                existing_officer_by_pair.setdefault(
                    (str(off["department_id"]), str(off["ward_id"])),
                    {"officer": off, "user": user_rec},
                )

    for sa in snapshot["supervisor_assignments"]:
        if not sa.get("is_active") or not sa.get("zone_id"):
            continue
        uid = str(sa.get("user_id") or "")
        user_rec = user_by_id.get(uid, {})
        if str(user_rec.get("role") or "") == "supervisor" and sa.get("department_id") is None:
            existing_supervisor_by_zone.setdefault(
                str(sa["zone_id"]),
                {"officer": None, "user": user_rec},
            )

    seen_emails = set()
    items: List[TestCredentialPreviewItem] = []
    represented_officer_ids = set()

    # 1. Plan Zone Supervisors (1 per zone, zone-wide across all departments)
    for zone in sorted(snapshot["zones"], key=lambda z: str(z.get("zone_code") or "")):
        zone_id = str(zone["id"])
        zone_code = str(zone.get("zone_code") or "")
        zone_name = str(zone.get("zone_name") or "")

        planned_email = _build_supervisor_email(
            zone_code=zone_code,
            zone_name=zone_name,
            email_domain=email_domain,
            email_prefix=email_prefix,
        )
        if planned_email in seen_emails:
            local, dom = planned_email.split("@", 1)
            planned_email = f"{local}.{_slugify(zone_id[:6])}@{dom}"

        existing = existing_supervisor_by_zone.get(zone_id)
        if existing:
            ex_user = existing["user"]
            ex_off = existing["officer"]
            ex_uid = str(ex_user.get("id") or "")
            ex_email = str(ex_user.get("email") or auth_email_by_id.get(ex_uid) or planned_email).lower()
            seen_emails.add(ex_email)
            if ex_off and ex_off.get("id"):
                represented_officer_ids.add(str(ex_off["id"]))
            items.append(
                TestCredentialPreviewItem(
                    slot_key=f"supervisor:{zone_id}",
                    role="supervisor",
                    email=ex_email,
                    full_name=str(ex_user.get("full_name") or f"{zone_name} Supervisor"),
                    designation=str((ex_off or {}).get("designation") or f"{zone_code} Zone Supervisor"),
                    zone_id=zone_id,
                    zone_code=zone_code,
                    zone_name=zone_name,
                    ward_id=None,
                    ward_number=None,
                    ward_name="All Wards in Zone",
                    department_id=None,
                    department_code="ALL",
                    department_name="All Departments in Zone (Zone-Wide)",
                    is_active=True,
                    account_status="existing",
                    action="skip_existing",
                    reason=f"Existing supervisor already assigned to {zone_code} (preserved untouched).",
                    existing_user_id=ex_uid or None,
                    existing_officer_id=str(ex_off["id"]) if ex_off and ex_off.get("id") else None,
                )
            )
            continue

        seen_emails.add(planned_email)
        if planned_email in all_known_emails:
            items.append(
                TestCredentialPreviewItem(
                    slot_key=f"supervisor:{zone_id}",
                    role="supervisor",
                    email=planned_email,
                    full_name=f"{zone_name} Supervisor",
                    designation=f"{zone_code} Zone Supervisor",
                    zone_id=zone_id,
                    zone_code=zone_code,
                    zone_name=zone_name,
                    ward_id=None,
                    ward_number=None,
                    ward_name="All Wards in Zone",
                    department_id=None,
                    department_code="ALL",
                    department_name="All Departments in Zone (Zone-Wide)",
                    is_active=True,
                    account_status="existing",
                    action="skip_existing",
                    reason=f"Email {planned_email} already exists in Supabase Auth or public.users (preserved).",
                )
            )
            continue

        items.append(
            TestCredentialPreviewItem(
                slot_key=f"supervisor:{zone_id}",
                role="supervisor",
                email=planned_email,
                full_name=f"{zone_name} Supervisor",
                designation=f"{zone_code} Zone Supervisor",
                zone_id=zone_id,
                zone_code=zone_code,
                zone_name=zone_name,
                ward_id=None,
                ward_number=None,
                ward_name="All Wards in Zone",
                department_id=None,
                department_code="ALL",
                department_name="All Departments in Zone (Zone-Wide)",
                is_active=True,
                account_status="will_create",
                action="create",
            )
        )

    # 2. Plan Ward x Operational Department Officers from department_ward_mapping
    sorted_mappings = sorted(
        snapshot["mappings"],
        key=lambda m: (
            _natural_ward_sort_key(str(ward_by_id.get(str(m.get("ward_id")), {}).get("ward_number", ""))),
            str(dept_by_id.get(str(m.get("department_id")), {}).get("department_code", "")),
        ),
    )

    seen_pairs = set()
    for m in sorted_mappings:
        ward_id = str(m["ward_id"])
        dept_id = str(m["department_id"])
        ward = ward_by_id.get(ward_id)
        dept = dept_by_id.get(dept_id)
        if not ward or not dept:
            continue
        if ward.get("is_active") is False or dept.get("is_active") is False:
            continue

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

        planned_email = _build_officer_email(
            ward_number=ward_number,
            department_code=dept_code,
            department_name=dept_name,
            email_domain=email_domain,
            email_prefix=email_prefix,
        )
        if planned_email in seen_emails:
            local, dom = planned_email.split("@", 1)
            planned_email = f"{local}.{_slugify(dept_id[:6])}@{dom}"

        existing = existing_officer_by_pair.get(pair_key)
        if existing:
            ex_user = existing["user"]
            ex_off = existing["officer"]
            ex_uid = str(ex_user.get("id") or "")
            ex_email = str(ex_user.get("email") or auth_email_by_id.get(ex_uid) or planned_email).lower()
            seen_emails.add(ex_email)
            represented_officer_ids.add(str(ex_off["id"]))
            items.append(
                TestCredentialPreviewItem(
                    slot_key=f"officer:{ward_id}:{dept_id}",
                    role="officer",
                    email=ex_email,
                    full_name=str(ex_user.get("full_name") or f"{ward_number} {dept_name} Officer"),
                    designation=str(ex_off.get("designation") or f"{ward_number} {dept_name} Officer"),
                    zone_id=str(ex_off.get("zone_id") or zone_id),
                    zone_code=zone_code,
                    zone_name=zone_name,
                    ward_id=ward_id,
                    ward_number=ward_number,
                    ward_name=ward_name,
                    department_id=dept_id,
                    department_code=dept_code,
                    department_name=dept_name,
                    is_active=True,
                    account_status="existing",
                    action="skip_existing",
                    reason=f"Existing officer ({ex_off['id']}) already mapped to {ward_number} / {dept_code} (preserved).",
                    existing_user_id=ex_uid or None,
                    existing_officer_id=str(ex_off["id"]),
                )
            )
            continue

        seen_emails.add(planned_email)
        if planned_email in all_known_emails:
            items.append(
                TestCredentialPreviewItem(
                    slot_key=f"officer:{ward_id}:{dept_id}",
                    role="officer",
                    email=planned_email,
                    full_name=f"{ward_number} {dept_name} Officer",
                    designation=f"{ward_number} {dept_name} Officer",
                    zone_id=zone_id,
                    zone_code=zone_code,
                    zone_name=zone_name,
                    ward_id=ward_id,
                    ward_number=ward_number,
                    ward_name=ward_name,
                    department_id=dept_id,
                    department_code=dept_code,
                    department_name=dept_name,
                    is_active=True,
                    account_status="existing",
                    action="skip_existing",
                    reason=f"Email {planned_email} already exists in Supabase Auth or public.users (preserved).",
                )
            )
            continue

        items.append(
            TestCredentialPreviewItem(
                slot_key=f"officer:{ward_id}:{dept_id}",
                role="officer",
                email=planned_email,
                full_name=f"{ward_number} {dept_name} Officer",
                designation=f"{ward_number} {dept_name} Officer",
                zone_id=zone_id,
                zone_code=zone_code,
                zone_name=zone_name,
                ward_id=ward_id,
                ward_number=ward_number,
                ward_name=ward_name,
                department_id=dept_id,
                department_code=dept_code,
                department_name=dept_name,
                is_active=True,
                account_status="will_create",
                action="create",
            )
        )

    # 3. Also include any other pre-existing active officers (e.g. legacy umbrella department officer)
    for off in snapshot["officers"]:
        if not off.get("is_active"):
            continue
        off_id = str(off.get("id") or "")
        if off_id in represented_officer_ids:
            continue
        uid = str(off.get("user_id") or "")
        user_rec = user_by_id.get(uid, {})
        urole = str(user_rec.get("role") or "")
        if urole not in {"officer", "supervisor"}:
            continue
        dept = dept_by_id.get(str(off.get("department_id") or ""), {})
        ward = ward_by_id.get(str(off.get("ward_id") or ""), {})
        zone = zone_by_id.get(str(off.get("zone_id") or ""), {})
        ex_email = str(user_rec.get("email") or auth_email_by_id.get(uid) or "").lower()
        extra_existing_items.append(
            TestCredentialPreviewItem(
                slot_key=f"existing:{off_id}",
                role="supervisor" if urole == "supervisor" else "officer",
                email=ex_email or f"existing-{off_id[:8]}",
                full_name=str(user_rec.get("full_name") or off.get("designation") or "Existing Staff"),
                designation=str(off.get("designation") or "Existing Staff"),
                zone_id=str(off.get("zone_id") or ""),
                zone_code=str(zone.get("zone_code") or ""),
                zone_name=str(zone.get("zone_name") or ""),
                ward_id=str(off["ward_id"]) if off.get("ward_id") else None,
                ward_number=str(ward["ward_number"]) if ward.get("ward_number") else None,
                ward_name=str(ward["ward_name"]) if ward.get("ward_name") else None,
                department_id=str(off["department_id"]) if off.get("department_id") else None,
                department_code=str(dept["department_code"]) if dept.get("department_code") else None,
                department_name=str(dept["department_name"]) if dept.get("department_name") else None,
                is_active=True,
                account_status="existing",
                action="skip_existing",
                reason="Pre-existing active staff account (preserved without modification).",
                existing_user_id=uid or None,
                existing_officer_id=off_id,
            )
        )

    all_items = extra_existing_items + items
    return all_items, officers_found, supervisors_found


async def preview_test_credentials(
    client: SupabaseBackendClient,
    *,
    email_domain: str = "smartcivic.gov",
    email_prefix: Optional[str] = None,
) -> TestCredentialsPreviewResponse:
    snapshot = await _load_full_staff_snapshot(client)
    items, officers_found, supervisors_found = _build_credentials_plan(
        snapshot,
        email_domain=email_domain,
        email_prefix=email_prefix,
    )
    will_create = sum(1 for i in items if i.action == "create")
    return TestCredentialsPreviewResponse(
        officers_found=officers_found,
        supervisors_found=supervisors_found,
        auth_users_checked=len(snapshot["auth_users"]),
        total_planned_accounts=len(items),
        will_create_count=will_create,
        existing_count=len(items) - will_create,
        items=items,
    )


async def _verify_created_account_login_and_permissions(
    client: SupabaseBackendClient,
    *,
    expected_user_id: str,
    email: str,
    password: str,
    expected_role: str,
    expected_zone_id: str,
    expected_ward_id: Optional[str],
    expected_dept_id: Optional[str],
) -> Tuple[bool, bool, str]:
    """
    Verify actual Supabase Auth password-grant login, DB user role, officer/supervisor scope,
    and RLS-authenticated PostgREST access using the newly created user's JWT.
    """
    try:
        login_res = await client.verify_password_login(email=email, password=password)
        if not login_res or not login_res.get("access_token"):
            return False, False, "Supabase Auth password login check did not return an access token."

        access_token = str(login_res["access_token"])
        auth_user = login_res.get("user") or {}
        if auth_user.get("id") and str(auth_user["id"]) != expected_user_id:
            return False, False, "Auth token user ID mismatch."

        # Verify RLS-protected reads using the user's own JWT (NOT service role)
        user_rows = await client.select_with_user_token(
            "users",
            access_token=access_token,
            select_cols="id,role",
            filters={"id": f"eq.{expected_user_id}"},
            limit=1,
        )
        if not user_rows or str(user_rows[0].get("role")) != expected_role:
            return True, False, f"Verified login, but public.users role mismatch (expected {expected_role})."

        officer_rows = await client.select_with_user_token(
            "officers",
            access_token=access_token,
            select_cols="id,user_id,department_id,ward_id,zone_id,is_active",
            filters={"user_id": f"eq.{expected_user_id}"},
            limit=1,
        )
        if not officer_rows or officer_rows[0].get("is_active") is not True:
            return True, False, "Verified login, but active officers scope record not readable via RLS."

        off_row = officer_rows[0]
        if (
            str(off_row.get("zone_id") or "") != expected_zone_id
            or (off_row.get("ward_id") or None) != expected_ward_id
            or (off_row.get("department_id") or None) != expected_dept_id
        ):
            return True, False, "Verified login, but officer zone/ward/department assignment does not match."

        if expected_role == "supervisor":
            sa_rows = await client.select_with_user_token(
                "supervisor_assignments",
                access_token=access_token,
                select_cols="id,zone_id,ward_id,department_id,is_active",
                filters={"user_id": f"eq.{expected_user_id}", "is_active": "eq.true"},
            )
            if not any(
                str(sa.get("zone_id") or "") == expected_zone_id and sa.get("department_id") is None
                for sa in sa_rows
            ):
                return True, False, "Verified login, but zone-wide supervisor_assignments scope missing."

        return True, True, "Verified Supabase Auth login, role, scope, and RLS permissions."
    except httpx.HTTPStatusError as exc:
        return False, False, f"Verification HTTP failure (status={exc.response.status_code})."
    except Exception:  # noqa: BLE001
        return False, False, "Verification failed due to unexpected backend error."


async def execute_test_credentials_provisioning(
    client: SupabaseBackendClient,
    *,
    email_domain: str = "smartcivic.gov",
    email_prefix: Optional[str] = None,
) -> TestCredentialsCreateResponse:
    snapshot = await _load_full_staff_snapshot(client)
    items, officers_found, supervisors_found = _build_credentials_plan(
        snapshot,
        email_domain=email_domain,
        email_prefix=email_prefix,
    )

    used_passwords = set()
    zone_supervisor_user_id: Dict[str, str] = {}
    for item in items:
        if item.role == "supervisor" and item.account_status == "existing" and item.existing_user_id:
            zone_supervisor_user_id[item.zone_id] = item.existing_user_id

    results: List[TestCredentialProvisionResultItem] = []
    created_count = 0
    existing_count = 0
    failed_count = 0
    verified_login_count = 0

    for item in items:
        if item.action != "create":
            existing_count += 1
            results.append(
                TestCredentialProvisionResultItem(
                    slot_key=item.slot_key,
                    role=item.role,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    zone_name=item.zone_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    ward_name=item.ward_name,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    account_status="existing",
                    initial_password=None,
                    user_id=item.existing_user_id,
                    officer_id=item.existing_officer_id,
                    login_verified=None,
                    permission_verified=None,
                    detail=item.reason or "Existing account preserved without modification.",
                )
            )
            continue

        initial_password = generate_secure_initial_password(16)
        while initial_password in used_passwords:
            initial_password = generate_secure_initial_password(16)
        used_passwords.add(initial_password)

        try:
            created_auth = await client.create_auth_user(
                email=item.email,
                password=initial_password,
                full_name=item.full_name,
            )
            new_uid = str(created_auth["id"])

            await client.upsert_rows(
                "users",
                {
                    "id": new_uid,
                    "full_name": item.full_name,
                    "email": item.email,
                    "role": item.role,
                },
                on_conflict="id",
            )

            esc_sup_id = zone_supervisor_user_id.get(item.zone_id) if item.role == "officer" else None
            officer_rows = await client.upsert_rows(
                "officers",
                {
                    "user_id": new_uid,
                    "department_id": item.department_id,
                    "ward_id": item.ward_id,
                    "zone_id": item.zone_id,
                    "designation": item.designation,
                    "availability_status": "available",
                    "escalation_supervisor_id": esc_sup_id,
                    "is_active": True,
                },
                on_conflict="user_id",
            )
            new_officer_id = str(officer_rows[0]["id"]) if officer_rows else None

            if item.role == "supervisor":
                await client.insert_row(
                    "supervisor_assignments",
                    {
                        "user_id": new_uid,
                        "zone_id": item.zone_id,
                        "ward_id": None,
                        "department_id": None,
                        "is_active": True,
                    },
                )
                zone_supervisor_user_id[item.zone_id] = new_uid
                supervisors_found += 1
            else:
                officers_found += 1

            login_ok, perm_ok, verify_detail = await _verify_created_account_login_and_permissions(
                client,
                expected_user_id=new_uid,
                email=item.email,
                password=initial_password,
                expected_role=item.role,
                expected_zone_id=item.zone_id,
                expected_ward_id=item.ward_id,
                expected_dept_id=item.department_id,
            )
            if login_ok and perm_ok:
                verified_login_count += 1

            created_count += 1
            results.append(
                TestCredentialProvisionResultItem(
                    slot_key=item.slot_key,
                    role=item.role,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    zone_name=item.zone_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    ward_name=item.ward_name,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    account_status="created",
                    initial_password=initial_password,
                    user_id=new_uid,
                    officer_id=new_officer_id,
                    login_verified=login_ok,
                    permission_verified=perm_ok,
                    detail=verify_detail,
                )
            )
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            logger.warning(
                "Test credential provisioning upstream error for role=%s zone=%s (status=%s)",
                item.role,
                item.zone_code,
                status_code,
            )
            failed_count += 1
            results.append(
                TestCredentialProvisionResultItem(
                    slot_key=item.slot_key,
                    role=item.role,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    zone_name=item.zone_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    ward_name=item.ward_name,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    account_status="failed",
                    login_verified=False,
                    permission_verified=False,
                    detail=f"Supabase Admin provisioning failed (HTTP {status_code}).",
                )
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Test credential provisioning error for role=%s zone=%s (%s)",
                item.role,
                item.zone_code,
                type(exc).__name__,
            )
            failed_count += 1
            results.append(
                TestCredentialProvisionResultItem(
                    slot_key=item.slot_key,
                    role=item.role,
                    email=item.email,
                    full_name=item.full_name,
                    designation=item.designation,
                    zone_id=item.zone_id,
                    zone_code=item.zone_code,
                    zone_name=item.zone_name,
                    ward_id=item.ward_id,
                    ward_number=item.ward_number,
                    ward_name=item.ward_name,
                    department_id=item.department_id,
                    department_code=item.department_code,
                    department_name=item.department_name,
                    account_status="failed",
                    login_verified=False,
                    permission_verified=False,
                    detail="Account provisioning failed due to unexpected backend error.",
                )
            )

    return TestCredentialsCreateResponse(
        officers_found=officers_found,
        supervisors_found=supervisors_found,
        created_count=created_count,
        existing_count=existing_count,
        failed_count=failed_count,
        verified_login_count=verified_login_count,
        results=results,
        message=(
            f"Test credentials provisioning finished: {created_count} newly created "
            f"({verified_login_count} login/RLS verified), {existing_count} existing preserved, "
            f"{failed_count} failed."
        ),
    )
