import unittest
from unittest.mock import AsyncMock, MagicMock

from app.services.routing_service import ComplaintRoutingService


def make_mock_client(table_data: dict) -> MagicMock:
    client = MagicMock()
    client.is_configured = True
    inserted = []

    async def fake_select(table, select_cols="*", filters=None, order=None, limit=None):
        rows = list(table_data.get(table, []))
        if filters:
            for col, expr in filters.items():
                if isinstance(expr, str) and expr.startswith("eq."):
                    expected = expr[3:]
                    rows = [
                        r
                        for r in rows
                        if str(r.get(col)).lower() == expected.lower()
                    ]
        if limit is not None:
            rows = rows[:limit]
        return rows

    async def fake_insert(table, values):
        inserted.append((table, values))
        return [values]

    client.select = AsyncMock(side_effect=fake_select)
    client.insert_row = AsyncMock(side_effect=fake_insert)
    client._inserted = inserted
    return client


BASE_DEPARTMENTS = [
    {"id": "dept-pwd", "department_name": "Public Works", "department_code": "DEPT-PWD", "main_department_id": None, "is_active": True},
    {"id": "dept-roads", "department_name": "Roads & Potholes", "department_code": "DEPT-ROADS", "main_department_id": "dept-pwd", "is_active": True},
    {"id": "dept-review", "department_name": "Central Routing Review Queue", "department_code": "DEPT-REVIEW", "main_department_id": None, "is_active": True},
]

BASE_USERS = [
    {"id": "u-off-inactive", "role": "officer", "full_name": "Inactive Officer"},
    {"id": "u-off-busy", "role": "officer", "full_name": "Busy Officer"},
    {"id": "u-off-a", "role": "officer", "full_name": "Officer A"},
    {"id": "u-off-b", "role": "officer", "full_name": "Officer B"},
    {"id": "u-off-zone", "role": "officer", "full_name": "Zone Backup Officer"},
    {"id": "u-head", "role": "department_head", "full_name": "PWD Dept Head"},
    {"id": "u-sup", "role": "supervisor", "full_name": "Central Supervisor"},
    {"id": "u-admin", "role": "admin", "full_name": "System Admin"},
]


class RoutingEngineTests(unittest.IsolatedAsyncioTestCase):
    async def test_routes_to_lowest_workload_active_available_ward_officer_and_escalates_high(self) -> None:
        client = make_mock_client(
            {
                "sla_rules": [{"category": "Roads & Traffic", "severity": "High", "resolution_hours": 24}],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [
                    {"department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "routing_priority": 1}
                ],
                "officers": [
                    # Inactive officer with 0 workload must NEVER be selected
                    {"id": "off-inactive", "user_id": "u-off-inactive", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup", "is_active": False},
                    # Busy officer must NOT be selected
                    {"id": "off-busy", "user_id": "u-off-busy", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "busy", "escalation_supervisor_id": "u-sup", "is_active": True},
                    # Officer A has 3 open tickets
                    {"id": "off-a", "user_id": "u-off-a", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup", "is_active": True},
                    # Officer B has 1 open ticket -> MUST be selected deterministically
                    {"id": "off-b", "user_id": "u-off-b", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup", "is_active": True},
                    {"id": "off-head", "user_id": "u-head", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Chief Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                    {"id": "off-sup", "user_id": "u-sup", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Zone Supervisor", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [
                    {"id": "c1", "assigned_officer_id": "off-a", "status": "assigned"},
                    {"id": "c2", "assigned_officer_id": "off-a", "status": "in_progress"},
                    {"id": "c3", "assigned_officer_id": "off-a", "status": "assigned"},
                    {"id": "c4", "assigned_officer_id": "off-b", "status": "in_progress"},
                ],
                "routing_fallback_rules": [],
            }
        )

        service = ComplaintRoutingService()
        result = await service.route_and_notify(
            client=client,
            complaint_id="cmp-100",
            complaint_number="SC-2026-01001",
            category="Roads and potholes",
            subcategory="Deep pothole",
            severity="High",
            ward_id="ward-1",
            ward_code="W-01",
            zone_id="zone-1",
        )

        self.assertEqual(result.routing_status, "assigned")
        self.assertEqual(result.department_id, "dept-roads")
        self.assertEqual(result.officer_id, "off-b")
        self.assertFalse(result.used_fallback)
        self.assertTrue(result.escalated)
        self.assertIn("Officer B", result.explanation)

        tables_written = [t for t, _ in client._inserted]
        self.assertIn("complaint_escalations", tables_written)
        self.assertIn("routing_history", tables_written)
        notified_ids = {vals["user_id"] for t, vals in client._inserted if t == "notifications"}
        self.assertEqual(notified_ids, {"u-off-b", "u-head", "u-sup"})
        role_by_target = {
            vals["user_id"]: vals.get("target_role")
            for t, vals in client._inserted
            if t == "notifications"
        }
        self.assertEqual(role_by_target["u-off-b"], "officer")
        self.assertEqual(role_by_target["u-head"], "department_head")
        self.assertEqual(role_by_target["u-sup"], "supervisor")

    async def test_unavailable_local_officer_applies_configured_fallback_rule(self) -> None:
        client = make_mock_client(
            {
                "sla_rules": [{"category": "Roads & Traffic", "severity": "Medium", "resolution_hours": 72}],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [
                    {"department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "routing_priority": 1}
                ],
                "officers": [
                    {"id": "off-a", "user_id": "u-off-a", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "on_leave", "escalation_supervisor_id": "u-sup", "is_active": True},
                    {"id": "off-zone", "user_id": "u-off-zone", "department_id": "dept-roads", "ward_id": None, "zone_id": "zone-1", "designation": "Zone Backup", "availability_status": "available", "escalation_supervisor_id": "u-sup", "is_active": True},
                    {"id": "off-head", "user_id": "u-head", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Chief Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                    {"id": "off-sup", "user_id": "u-sup", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Zone Supervisor", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [
                    {
                        "id": "rule-1",
                        "department_id": "dept-roads",
                        "zone_id": "zone-1",
                        "ward_id": "ward-1",
                        "fallback_officer_id": "off-zone",
                        "fallback_strategy": "designated_officer",
                        "notify_supervisor": True,
                        "notify_main_department": True,
                        "is_active": True,
                    }
                ],
            }
        )

        service = ComplaintRoutingService()
        result = await service.route_and_notify(
            client=client,
            complaint_id="cmp-101",
            complaint_number="SC-2026-01002",
            category="Roads and potholes",
            subcategory="Deep pothole",
            severity="Medium",
            ward_id="ward-1",
            ward_code="W-01",
            zone_id="zone-1",
        )

        self.assertEqual(result.routing_status, "fallback_assigned")
        self.assertEqual(result.officer_id, "off-zone")
        self.assertEqual(result.fallback_officer_id, "off-zone")
        self.assertTrue(result.used_fallback)
        self.assertFalse(result.escalated)
        self.assertIn("fallback", result.explanation.lower())

    async def test_missing_category_mapping_routes_to_central_review_queue_never_random(self) -> None:
        client = make_mock_client(
            {
                "sla_rules": [],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [],
                "department_ward_mapping": [],
                "officers": [
                    {"id": "off-a", "user_id": "u-off-a", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Road Insp", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [],
            }
        )

        service = ComplaintRoutingService()
        result = await service.route_and_notify(
            client=client,
            complaint_id="cmp-102",
            complaint_number="SC-2026-01003",
            category="Unmapped Niche Category",
            subcategory=None,
            severity="Low",
            ward_id="ward-1",
            ward_code="W-01",
            zone_id="zone-1",
        )

        self.assertEqual(result.routing_status, "central_review_queue")
        self.assertEqual(result.department_code, "DEPT-REVIEW")
        self.assertIsNone(result.officer_id)
        self.assertIn("Central Routing Review Queue", result.explanation)

        notified_ids = {vals["user_id"] for t, vals in client._inserted if t == "notifications"}
        self.assertIn("u-admin", notified_ids)
        self.assertNotIn("u-off-a", notified_ids)

    async def test_no_suitable_officer_keeps_unassigned_department_queue_and_enforces_scope(self) -> None:
        client = make_mock_client(
            {
                "sla_rules": [{"category": "Roads & Traffic", "severity": "Medium", "resolution_hours": 72}],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [
                    {"department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-1", "routing_priority": 1}
                ],
                "officers": [
                    # Officer belongs to DIFFERENT department and DIFFERENT zone -> must NOT be assigned
                    {"id": "off-other-dept", "user_id": "u-off-a", "department_id": "dept-other", "ward_id": "ward-1", "zone_id": "zone-2", "designation": "Other Insp", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                    # Officer in dept-roads is in wrong zone-2 -> must NOT be assigned to zone-1
                    {"id": "off-other-zone", "user_id": "u-off-zone", "department_id": "dept-roads", "ward_id": "ward-9", "zone_id": "zone-2", "designation": "Other Zone Insp", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [],
            }
        )

        service = ComplaintRoutingService()
        result = await service.route_and_notify(
            client=client,
            complaint_id="cmp-103",
            complaint_number="SC-2026-01004",
            category="Roads and potholes",
            subcategory="Deep pothole",
            severity="Medium",
            ward_id="ward-1",
            ward_code="W-01",
            zone_id="zone-1",
        )

        self.assertEqual(result.routing_status, "department_assigned")
        self.assertEqual(result.department_id, "dept-roads")
        self.assertIsNone(result.officer_id)
        notified_ids = {vals["user_id"] for t, vals in client._inserted if t == "notifications"}
        # Without department head mapped for dept-roads, admin fallback alert must be created
        self.assertIn("u-admin", notified_ids)
        self.assertNotIn("u-off-a", notified_ids)
        self.assertNotIn("u-off-zone", notified_ids)

    async def test_unverified_location_blocks_arbitrary_zone_officers_and_allows_unzoned_or_explicit_fallback(self) -> None:
        # 1) Unverified location (ward_id=None, zone_id=None) with only zone-bound officers & dept head
        #    must stay at department_assigned with officer_id=None under default zone_least_loaded
        client_zoned_only = make_mock_client(
            {
                "sla_rules": [{"category": "Roads & Traffic", "severity": "Medium", "resolution_hours": 72}],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [],
                "officers": [
                    {"id": "off-krithika", "user_id": "u-off-a", "department_id": "dept-pwd", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Junior Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                    {"id": "off-head", "user_id": "u-head", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Chief Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [
                    {"id": "rule-global", "department_id": None, "zone_id": None, "ward_id": None, "fallback_strategy": "zone_least_loaded", "is_active": True}
                ],
            }
        )
        service = ComplaintRoutingService()
        res_unassigned = await service.route_and_notify(
            client=client_zoned_only,
            complaint_id="cmp-unzoned-1",
            complaint_number="SC-2026-09001",
            category="Roads and potholes",
            subcategory="Asphalt crack or cave-in",
            severity="Medium",
            ward_id=None,
            ward_code=None,
            zone_id=None,
        )
        self.assertEqual(res_unassigned.routing_status, "department_assigned")
        self.assertEqual(res_unassigned.department_id, "dept-roads")
        self.assertIsNone(res_unassigned.officer_id)

        # 2) Explicit city-wide / unzoned officer (zone_id=None) is allowed under zone_least_loaded
        client_citywide = make_mock_client(
            {
                "sla_rules": [],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [],
                "officers": [
                    {"id": "off-krithika", "user_id": "u-off-a", "department_id": "dept-pwd", "ward_id": "ward-1", "zone_id": "zone-1", "designation": "Junior Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                    {"id": "off-citywide", "user_id": "u-off-b", "department_id": "dept-roads", "ward_id": None, "zone_id": None, "designation": "Citywide Crew", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [
                    {"id": "rule-global", "department_id": None, "zone_id": None, "ward_id": None, "fallback_strategy": "zone_least_loaded", "is_active": True}
                ],
            }
        )
        res_citywide = await service.route_and_notify(
            client=client_citywide,
            complaint_id="cmp-unzoned-2",
            complaint_number="SC-2026-09002",
            category="Roads and potholes",
            subcategory="Deep pothole",
            severity="Medium",
            ward_id=None,
            ward_code=None,
            zone_id=None,
        )
        self.assertEqual(res_citywide.routing_status, "fallback_assigned")
        self.assertEqual(res_citywide.officer_id, "off-citywide")

        # 3) Explicit department_head and designated_officer fallback rules remain preserved
        client_dept_head_rule = make_mock_client(
            {
                "sla_rules": [],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [],
                "officers": [
                    {"id": "off-head", "user_id": "u-head", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-1", "designation": "Chief Engineer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [
                    {"id": "rule-head", "department_id": "dept-roads", "zone_id": None, "ward_id": None, "fallback_strategy": "department_head", "is_active": True}
                ],
            }
        )
        res_head = await service.route_and_notify(
            client=client_dept_head_rule,
            complaint_id="cmp-unzoned-3",
            complaint_number="SC-2026-09003",
            category="Roads and potholes",
            subcategory=None,
            severity="Medium",
            ward_id=None,
            ward_code=None,
            zone_id=None,
        )
        self.assertEqual(res_head.routing_status, "fallback_assigned")
        self.assertEqual(res_head.officer_id, "off-head")

        client_designated = make_mock_client(
            {
                "sla_rules": [],
                "departments": BASE_DEPARTMENTS,
                "complaint_categories": [
                    {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True}
                ],
                "department_ward_mapping": [],
                "officers": [
                    {"id": "off-zone", "user_id": "u-off-zone", "department_id": "dept-roads", "ward_id": None, "zone_id": "zone-1", "designation": "Triage Officer", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                ],
                "users": BASE_USERS,
                "complaints": [],
                "routing_fallback_rules": [
                    {"id": "rule-desig", "department_id": "dept-roads", "zone_id": None, "ward_id": None, "fallback_officer_id": "off-zone", "fallback_strategy": "designated_officer", "is_active": True}
                ],
            }
        )
        res_desig = await service.route_and_notify(
            client=client_designated,
            complaint_id="cmp-unzoned-4",
            complaint_number="SC-2026-09004",
            category="Roads and potholes",
            subcategory=None,
            severity="Medium",
            ward_id=None,
            ward_code=None,
            zone_id=None,
        )
        self.assertEqual(res_desig.routing_status, "fallback_assigned")
        self.assertEqual(res_desig.officer_id, "off-zone")


if __name__ == "__main__":
    unittest.main()
