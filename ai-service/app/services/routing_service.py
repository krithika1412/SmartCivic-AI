from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.ml.taxonomy import CIVIC_TAXONOMY
from app.schemas.complaint import RoutingRequest, RoutingResponse
from app.services.sla_monitor_service import resolve_sla_rule_hours

OPEN_WORKLOAD_STATUSES = {
    "submitted",
    "triaged",
    "assigned",
    "accepted",
    "in_progress",
    "on_hold",
    "awaiting_verification",
    "escalated",
    "reopened",
}
CENTRAL_REVIEW_CODE = "DEPT-REVIEW"


@dataclass
class RoutingExecutionResult:
    routing_status: str
    department_id: Optional[str]
    department_code: Optional[str]
    department_name: Optional[str]
    officer_id: Optional[str]
    fallback_officer_id: Optional[str]
    routing_priority: Optional[int]
    sla_hours: int
    used_fallback: bool
    escalated: bool
    explanation: str


class ComplaintRoutingService:
    """
    Deterministic, auditable automated routing service.

    Routes complaints using:
    - Category / subcategory -> department mapping
    - Ward / zone -> department_ward_mapping (ordered by routing_priority)
    - Active available ward officers (lowest open workload, never random, never inactive)
    - Admin-configured routing_fallback_rules when local ward officer is unavailable
    - Central Review Queue (DEPT-REVIEW) when mappings are missing
    - High-severity escalation & department head / supervisor notifications
    """

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()

    async def resolve_department(self, payload: RoutingRequest) -> RoutingResponse:
        """Preview department, SLA, and local officer availability without mutating complaint state."""
        client = SupabaseBackendClient(self.settings)
        if not client.is_configured:
            return RoutingResponse(
                status="not_configured",
                message="Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in ai-service/.env to query routing tables.",
            )

        plan = await self._compute_routing_plan(
            client=client,
            category=payload.category,
            subcategory=payload.subcategory,
            severity=payload.priority,
            ward_id=payload.ward_id,
            ward_code=payload.ward_code,
            zone_id=payload.zone_id,
        )

        return RoutingResponse(
            status="resolved" if plan.department_code and plan.routing_status != "central_review_queue" else plan.routing_status,
            department_id=plan.department_id,
            department_code=plan.department_code,
            department_name=plan.department_name,
            officer_id=plan.officer_id,
            routing_status=plan.routing_status,
            routing_priority=plan.routing_priority,
            used_fallback=plan.used_fallback,
            escalated=plan.escalated,
            sla_hours=plan.sla_hours,
            explanation=plan.explanation,
            message=plan.explanation,
        )

    async def route_and_notify(
        self,
        *,
        client: SupabaseBackendClient,
        complaint_id: str,
        complaint_number: str,
        category: str,
        subcategory: Optional[str],
        severity: str,
        ward_id: Optional[str],
        ward_code: Optional[str],
        zone_id: Optional[str],
    ) -> RoutingExecutionResult:
        """Compute deterministic routing, record routing_history, escalate High complaints, and notify staff."""
        plan = await self._compute_routing_plan(
            client=client,
            category=category,
            subcategory=subcategory,
            severity=severity,
            ward_id=ward_id,
            ward_code=ward_code,
            zone_id=zone_id,
        )

        # Resolve dept head, supervisor, and admins for notifications & escalations
        notified_users: set[str] = set()
        all_officers = await client.select(
            "officers",
            select_cols="id,user_id,department_id,ward_id,zone_id,designation,availability_status,escalation_supervisor_id,is_active",
        )
        all_users = await client.select("users", select_cols="id,role,full_name")
        role_by_user: Dict[str, str] = {u["id"]: u["role"] for u in all_users}

        all_depts = await client.select(
            "departments",
            select_cols="id,department_name,department_code,main_department_id,is_active",
        )
        dept_by_id: Dict[str, Dict[str, Any]] = {d["id"]: d for d in all_depts}

        target_dept = dept_by_id.get(plan.department_id) if plan.department_id else None
        main_dept_id = target_dept.get("main_department_id") if target_dept else None
        family_dept_ids = {d_id for d_id in (plan.department_id, main_dept_id) if d_id}

        # 1. Notify assigned officer (tagged strictly with recipient role)
        assigned_officer_row = next((o for o in all_officers if o["id"] == plan.officer_id), None)
        if assigned_officer_row:
            off_uid = assigned_officer_row["user_id"]
            notified_users.add(off_uid)
            await client.insert_row(
                "notifications",
                {
                    "user_id": off_uid,
                    "complaint_id": complaint_id,
                    "title": (
                        f"[HIGH PRIORITY] Assigned {complaint_number}"
                        if severity == "High"
                        else f"New Ticket Assigned: {complaint_number}"
                    ),
                    "message": plan.explanation,
                    "notification_type": "alert" if severity == "High" else "assignment",
                    "target_role": role_by_user.get(off_uid, "officer"),
                    "is_read": False,
                },
            )

        # 2. Notify Department Head(s) for target / main department
        dept_head_notified = False
        for off in all_officers:
            if not off.get("is_active"):
                continue
            uid = off["user_id"]
            if role_by_user.get(uid) == "department_head" and off.get("department_id") in family_dept_ids:
                dept_head_notified = True
                if uid not in notified_users:
                    notified_users.add(uid)
                    await client.insert_row(
                        "notifications",
                        {
                            "user_id": uid,
                            "complaint_id": complaint_id,
                            "title": (
                                f"[HIGH PRIORITY] Department Ticket {complaint_number}"
                                if severity == "High"
                                else f"Department Ticket Routed: {complaint_number}"
                            ),
                            "message": plan.explanation,
                            "notification_type": "alert" if (severity == "High" or plan.used_fallback) else "assignment",
                            "target_role": "department_head",
                            "is_read": False,
                        },
                    )

        # 3. Identify supervisor(s) strictly in matching zone/ward/department scope
        #    Checks both active officers rows and supervisor_assignments (canonical activation rule)
        zone_supervisor_ids: List[str] = []
        officer_by_user: Dict[str, List[Dict[str, Any]]] = {}
        for off in all_officers:
            officer_by_user.setdefault(str(off["user_id"]), []).append(off)

        sup_assignments: List[Dict[str, Any]] = []
        try:
            sup_assignments = await client.select(
                "supervisor_assignments",
                select_cols="user_id,zone_id,ward_id,department_id,is_active",
            )
        except Exception:
            sup_assignments = []

        assignments_by_user: Dict[str, List[Dict[str, Any]]] = {}
        for sa in sup_assignments:
            assignments_by_user.setdefault(str(sa["user_id"]), []).append(sa)

        def _is_supervisor_active(uid: str) -> bool:
            if role_by_user.get(uid) != "supervisor":
                return False
            user_officers = officer_by_user.get(uid, [])
            if not user_officers or any(not o.get("is_active") for o in user_officers):
                return False
            user_sas = assignments_by_user.get(uid, [])
            if user_sas:
                return any(sa.get("is_active") is True for sa in user_sas)
            return True

        def _scope_matches(scope_zone: Optional[str], scope_ward: Optional[str], scope_dept: Optional[str]) -> bool:
            if zone_id is None or scope_zone != zone_id:
                return False
            if scope_ward is not None and scope_ward != ward_id:
                return False
            if scope_dept is not None and scope_dept not in family_dept_ids:
                return False
            return True

        if assigned_officer_row and assigned_officer_row.get("escalation_supervisor_id"):
            esc_sup_uid = str(assigned_officer_row["escalation_supervisor_id"])
            if _is_supervisor_active(esc_sup_uid):
                zone_supervisor_ids.append(esc_sup_uid)

        for uid in role_by_user:
            if not _is_supervisor_active(uid):
                continue
            user_sas = assignments_by_user.get(uid, [])
            matched = False
            if user_sas:
                matched = any(
                    sa.get("is_active") is True
                    and _scope_matches(sa.get("zone_id"), sa.get("ward_id"), sa.get("department_id"))
                    for sa in user_sas
                )
            else:
                matched = any(
                    o.get("is_active") is True
                    and _scope_matches(o.get("zone_id"), o.get("ward_id"), o.get("department_id"))
                    for o in officer_by_user.get(uid, [])
                )
            if matched and uid not in zone_supervisor_ids:
                zone_supervisor_ids.append(uid)

        supervisor_user_id: Optional[str] = zone_supervisor_ids[0] if zone_supervisor_ids else None

        escalated = False
        if severity == "High" and supervisor_user_id:
            escalated = True
            await client.insert_row(
                "complaint_escalations",
                {
                    "complaint_id": complaint_id,
                    "escalated_to": supervisor_user_id,
                    "escalation_level": 1,
                    "reason": f"High-severity complaint ({category}) auto-escalated during automated routing.",
                },
            )
            for sup_uid in zone_supervisor_ids:
                if sup_uid not in notified_users:
                    notified_users.add(sup_uid)
                    await client.insert_row(
                        "notifications",
                        {
                            "user_id": sup_uid,
                            "complaint_id": complaint_id,
                            "title": f"[HIGH SEVERITY ESCALATION] {complaint_number}",
                            "message": plan.explanation,
                            "notification_type": "escalation",
                            "target_role": "supervisor",
                            "is_read": False,
                        },
                    )
        elif (plan.used_fallback or plan.routing_status in ("department_assigned", "central_review_queue")) and supervisor_user_id:
            for sup_uid in zone_supervisor_ids:
                if sup_uid not in notified_users:
                    notified_users.add(sup_uid)
                    await client.insert_row(
                        "notifications",
                        {
                            "user_id": sup_uid,
                            "complaint_id": complaint_id,
                            "title": f"Routing Review Alert: {complaint_number}",
                            "message": plan.explanation,
                            "notification_type": "alert",
                            "target_role": "supervisor",
                            "is_read": False,
                        },
                    )
        elif supervisor_user_id:
            # Keep the matching Zone Supervisor informed on new ward/zone routed complaints
            for sup_uid in zone_supervisor_ids:
                if sup_uid not in notified_users:
                    notified_users.add(sup_uid)
                    await client.insert_row(
                        "notifications",
                        {
                            "user_id": sup_uid,
                            "complaint_id": complaint_id,
                            "title": f"Zone Routing Notice: {complaint_number}",
                            "message": plan.explanation,
                            "notification_type": "info",
                            "target_role": "supervisor",
                            "is_read": False,
                        },
                    )

        # 4. If routed to central review queue (or unassigned dept queue with no active head), inform administrators
        if plan.routing_status == "central_review_queue" or (
            plan.routing_status == "department_assigned" and not dept_head_notified
        ):
            for uid, urole in role_by_user.items():
                if urole == "admin" and uid not in notified_users:
                    notified_users.add(uid)
                    await client.insert_row(
                        "notifications",
                        {
                            "user_id": uid,
                            "complaint_id": complaint_id,
                            "title": (
                                f"Central Routing Review Needed: {complaint_number}"
                                if plan.routing_status == "central_review_queue"
                                else f"Unassigned Department Ticket: {complaint_number}"
                            ),
                            "message": plan.explanation,
                            "notification_type": "alert",
                            "target_role": "admin",
                            "is_read": False,
                        },
                    )

        # 5. Record routing_history audit entry
        await client.insert_row(
            "routing_history",
            {
                "complaint_id": complaint_id,
                "category": category,
                "subcategory": subcategory,
                "ward_id": ward_id,
                "zone_id": zone_id,
                "department_id": plan.department_id,
                "officer_id": plan.officer_id,
                "fallback_officer_id": plan.fallback_officer_id,
                "routing_status": plan.routing_status,
                "routing_priority": plan.routing_priority,
                "used_fallback": plan.used_fallback,
                "escalated": escalated,
                "explanation": plan.explanation,
            },
        )

        return RoutingExecutionResult(
            routing_status=plan.routing_status,
            department_id=plan.department_id,
            department_code=plan.department_code,
            department_name=plan.department_name,
            officer_id=plan.officer_id,
            fallback_officer_id=plan.fallback_officer_id,
            routing_priority=plan.routing_priority,
            sla_hours=plan.sla_hours,
            used_fallback=plan.used_fallback,
            escalated=escalated,
            explanation=plan.explanation,
        )

    async def _compute_routing_plan(
        self,
        *,
        client: SupabaseBackendClient,
        category: str,
        subcategory: Optional[str],
        severity: str,
        ward_id: Optional[str],
        ward_code: Optional[str],
        zone_id: Optional[str],
    ) -> RoutingExecutionResult:
        # Resolve ward_id / zone_id from ward_code if only ward_code was passed
        if not ward_id and ward_code:
            ward_rows = await client.select(
                "wards",
                select_cols="id,zone_id,ward_number",
                filters={"ward_number": f"eq.{ward_code}", "is_active": "eq.true"},
                limit=1,
            )
            if ward_rows:
                ward_id = ward_rows[0]["id"]
                zone_id = zone_id or ward_rows[0].get("zone_id")

        taxonomy_entry = CIVIC_TAXONOMY.get(category)
        lookup_category = taxonomy_entry.legacy_db_category if taxonomy_entry else category

        all_depts = await client.select(
            "departments",
            select_cols="id,department_name,department_code,main_department_id,is_active",
        )
        dept_by_id: Dict[str, Dict[str, Any]] = {d["id"]: d for d in all_depts}
        central_review_dept = next(
            (d for d in all_depts if d.get("department_code") == CENTRAL_REVIEW_CODE and d.get("is_active")),
            None,
        )

        # Fetch all active SLA rules once; resolve after target department is determined below
        all_sla_rules = await client.select("sla_rules", select_cols="*")
        sla_hours, _ = resolve_sla_rule_hours(
            sla_rules=all_sla_rules,
            category=category,
            severity=severity,
            department_id=None,
            is_priority=(severity == "High"),
        )
        if sla_hours == (24 if severity == "High" else 72 if severity == "Medium" else 120) and lookup_category != category:
            sla_hours, _ = resolve_sla_rule_hours(
                sla_rules=all_sla_rules,
                category=lookup_category,
                severity=severity,
                department_id=None,
                is_priority=(severity == "High"),
            )

        # 1. Category-to-department mapping
        cat_rows = await client.select(
            "complaint_categories",
            select_cols="category_name,default_department_id",
            filters={"category_name": f"eq.{category}", "active": "eq.true"},
            limit=1,
        )
        if not cat_rows and lookup_category != category:
            cat_rows = await client.select(
                "complaint_categories",
                select_cols="category_name,default_department_id",
                filters={"category_name": f"eq.{lookup_category}", "active": "eq.true"},
                limit=1,
            )

        base_dept_id: Optional[str] = cat_rows[0].get("default_department_id") if cat_rows else None
        if not base_dept_id or base_dept_id not in dept_by_id or not dept_by_id[base_dept_id].get("is_active"):
            explanation = (
                f"No active category-to-department mapping found for '{category}'; "
                "routed to Central Routing Review Queue instead of random assignment."
            )
            return RoutingExecutionResult(
                routing_status="central_review_queue",
                department_id=central_review_dept["id"] if central_review_dept else None,
                department_code=CENTRAL_REVIEW_CODE if central_review_dept else None,
                department_name=central_review_dept["department_name"] if central_review_dept else "Central Routing Review Queue",
                officer_id=None,
                fallback_officer_id=None,
                routing_priority=None,
                sla_hours=sla_hours,
                used_fallback=False,
                escalated=False,
                explanation=explanation,
            )

        # 2. Department-ward mapping & routing priority
        resolved_dept_id = base_dept_id
        routing_priority: Optional[int] = None

        base_dept = dept_by_id[base_dept_id]
        allowed_dept_ids = {
            d["id"]
            for d in all_depts
            if d.get("is_active")
            and (
                d["id"] == base_dept_id
                or d.get("main_department_id") == base_dept_id
                or (base_dept.get("main_department_id") and d["id"] == base_dept.get("main_department_id"))
            )
        }

        if ward_id:
            mappings = await client.select(
                "department_ward_mapping",
                select_cols="department_id,ward_id,zone_id,routing_priority",
                filters={"ward_id": f"eq.{ward_id}"},
                order="routing_priority.asc",
            )
            matching_mappings = [m for m in mappings if m.get("department_id") in allowed_dept_ids]
            if matching_mappings:
                best_mapping = matching_mappings[0]
                resolved_dept_id = str(best_mapping["department_id"])
                routing_priority = int(best_mapping.get("routing_priority", 1))
                zone_id = zone_id or best_mapping.get("zone_id")

        resolved_dept = dept_by_id[resolved_dept_id]
        # Re-evaluate SLA hours with resolved department_id override if configured by Admin
        dept_sla_rules = [
            r
            for r in all_sla_rules
            if r.get("category") in {category, lookup_category}
            and r.get("severity") == severity
        ]
        if dept_sla_rules:
            matched_dept_category = (
                category
                if any(r.get("category") == category for r in dept_sla_rules)
                else lookup_category
            )
            sla_hours, _ = resolve_sla_rule_hours(
                sla_rules=dept_sla_rules,
                category=matched_dept_category,
                severity=severity,
                department_id=resolved_dept_id,
                is_priority=(severity == "High"),
            )
        dept_family_ids = {
            d_id
            for d_id in (resolved_dept_id, resolved_dept.get("main_department_id"))
            if d_id
        }

        # 3. Deterministic workload calculation across active open complaints
        officers = await client.select(
            "officers",
            select_cols="id,user_id,department_id,ward_id,zone_id,designation,availability_status,escalation_supervisor_id,is_active",
            filters={"is_active": "eq.true"},
        )
        users = await client.select("users", select_cols="id,role,full_name")
        user_by_id: Dict[str, Dict[str, Any]] = {u["id"]: u for u in users}

        open_complaints = await client.select(
            "complaints",
            select_cols="id,assigned_officer_id,status",
        )
        workload_by_officer: Dict[str, int] = {}
        for cmp_row in open_complaints:
            off_id = cmp_row.get("assigned_officer_id")
            if off_id and cmp_row.get("status") in OPEN_WORKLOAD_STATUSES:
                workload_by_officer[off_id] = workload_by_officer.get(off_id, 0) + 1

        def sort_key(off: Dict[str, Any]) -> Tuple[int, str]:
            return (workload_by_officer.get(off["id"], 0), str(off["id"]))

        # 4. Local ward officer selection (never inactive, only 'available', matching dept + ward + zone scope, lowest workload)
        local_candidates = [
            o
            for o in officers
            if o.get("is_active") is True
            and o.get("availability_status") == "available"
            and o.get("department_id") in dept_family_ids
            and ward_id is not None
            and o.get("ward_id") == ward_id
            and (zone_id is None or o.get("zone_id") is None or o.get("zone_id") == zone_id)
            and user_by_id.get(o["user_id"], {}).get("role") == "officer"
        ]

        if local_candidates:
            local_candidates.sort(key=sort_key)
            chosen = local_candidates[0]
            chosen_name = user_by_id.get(chosen["user_id"], {}).get("full_name", chosen["designation"])
            wl = workload_by_officer.get(chosen["id"], 0)
            explanation = (
                f"Category '{category}' mapped to {resolved_dept['department_name']} ({resolved_dept['department_code']})"
                + (f" at priority {routing_priority}" if routing_priority is not None else "")
                + f". Assigned to available ward officer {chosen_name} (active workload: {wl})."
            )
            return RoutingExecutionResult(
                routing_status="assigned",
                department_id=resolved_dept_id,
                department_code=resolved_dept["department_code"],
                department_name=resolved_dept["department_name"],
                officer_id=chosen["id"],
                fallback_officer_id=None,
                routing_priority=routing_priority,
                sla_hours=sla_hours,
                used_fallback=False,
                escalated=(severity == "High"),
                explanation=explanation,
            )

        # 5. Local ward officer missing or unavailable -> consult configured routing_fallback_rules
        fallback_rules = await client.select(
            "routing_fallback_rules",
            select_cols="id,department_id,zone_id,ward_id,fallback_officer_id,fallback_strategy,notify_supervisor,notify_main_department,is_active",
            filters={"is_active": "eq.true"},
        )

        matched_rule = self._select_most_specific_rule(
            fallback_rules,
            department_id=resolved_dept_id,
            zone_id=zone_id,
            ward_id=ward_id,
        )
        strategy = matched_rule.get("fallback_strategy", "zone_least_loaded") if matched_rule else "zone_least_loaded"

        fallback_officer: Optional[Dict[str, Any]] = None

        if strategy == "central_review_queue":
            explanation = (
                f"No available ward officer for {resolved_dept['department_name']}; "
                "configured fallback rule directed ticket to Central Routing Review Queue."
            )
            return RoutingExecutionResult(
                routing_status="central_review_queue",
                department_id=central_review_dept["id"] if central_review_dept else resolved_dept_id,
                department_code=CENTRAL_REVIEW_CODE if central_review_dept else resolved_dept["department_code"],
                department_name=central_review_dept["department_name"] if central_review_dept else resolved_dept["department_name"],
                officer_id=None,
                fallback_officer_id=None,
                routing_priority=routing_priority,
                sla_hours=sla_hours,
                used_fallback=True,
                escalated=(severity == "High"),
                explanation=explanation,
            )

        if strategy == "designated_officer" and matched_rule and matched_rule.get("fallback_officer_id"):
            designated = next(
                (
                    o
                    for o in officers
                    if o["id"] == matched_rule["fallback_officer_id"]
                    and o.get("is_active") is True
                    and o.get("availability_status") == "available"
                ),
                None,
            )
            if designated:
                fallback_officer = designated

        if not fallback_officer and strategy in ("zone_least_loaded", "designated_officer"):
            zone_candidates = [
                o
                for o in officers
                if o.get("is_active") is True
                and o.get("availability_status") == "available"
                and o.get("department_id") in dept_family_ids
                and (
                    o.get("zone_id") == zone_id
                    if zone_id is not None
                    else o.get("zone_id") is None
                )
                and user_by_id.get(o["user_id"], {}).get("role") == "officer"
            ]
            if zone_candidates:
                zone_candidates.sort(key=sort_key)
                fallback_officer = zone_candidates[0]

        if not fallback_officer and (
            strategy == "department_head"
            or (zone_id is not None and strategy in ("zone_least_loaded", "designated_officer"))
        ):
            head_candidates = [
                o
                for o in officers
                if o.get("is_active") is True
                and o.get("availability_status") == "available"
                and o.get("department_id") in dept_family_ids
                and user_by_id.get(o["user_id"], {}).get("role") == "department_head"
            ]
            if head_candidates:
                head_candidates.sort(key=sort_key)
                fallback_officer = head_candidates[0]

        if fallback_officer:
            fb_name = user_by_id.get(fallback_officer["user_id"], {}).get("full_name", fallback_officer["designation"])
            wl = workload_by_officer.get(fallback_officer["id"], 0)
            explanation = (
                f"Category '{category}' mapped to {resolved_dept['department_name']}. "
                f"Local ward officer unavailable; applied fallback strategy '{strategy}' "
                f"to assign {fb_name} (active workload: {wl})."
            )
            return RoutingExecutionResult(
                routing_status="fallback_assigned",
                department_id=resolved_dept_id,
                department_code=resolved_dept["department_code"],
                department_name=resolved_dept["department_name"],
                officer_id=fallback_officer["id"],
                fallback_officer_id=fallback_officer["id"],
                routing_priority=routing_priority,
                sla_hours=sla_hours,
                used_fallback=True,
                escalated=(severity == "High"),
                explanation=explanation,
            )

        explanation = (
            f"Category '{category}' mapped to {resolved_dept['department_name']}. "
            "No active available officer found in ward or fallback pool; "
            "assigned to department queue and alerted department head/supervisor."
        )
        return RoutingExecutionResult(
            routing_status="department_assigned",
            department_id=resolved_dept_id,
            department_code=resolved_dept["department_code"],
            department_name=resolved_dept["department_name"],
            officer_id=None,
            fallback_officer_id=None,
            routing_priority=routing_priority,
            sla_hours=sla_hours,
            used_fallback=True,
            escalated=(severity == "High"),
            explanation=explanation,
        )

    @staticmethod
    def _select_most_specific_rule(
        rules: List[Dict[str, Any]],
        *,
        department_id: str,
        zone_id: Optional[str],
        ward_id: Optional[str],
    ) -> Optional[Dict[str, Any]]:
        scored: List[Tuple[int, Dict[str, Any]]] = []
        for rule in rules:
            r_dept = rule.get("department_id")
            r_zone = rule.get("zone_id")
            r_ward = rule.get("ward_id")

            if r_dept and r_dept != department_id:
                continue
            if r_zone and r_zone != zone_id:
                continue
            if r_ward and r_ward != ward_id:
                continue

            specificity = (4 if r_ward else 0) + (2 if r_zone else 0) + (1 if r_dept else 0)
            scored.append((specificity, rule))

        if not scored:
            return None
        scored.sort(key=lambda item: item[0], reverse=True)
        return scored[0][1]
