import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.main import app


def make_mock_client(seed: dict) -> MagicMock:
    tables = {k: [dict(row) for row in v] for k, v in seed.items()}
    client = MagicMock()
    client.is_configured = True

    async def fake_select(table, select_cols="*", filters=None, order=None, limit=None):
        rows = [dict(r) for r in tables.get(table, [])]
        if filters:
            for col, expr in filters.items():
                if isinstance(expr, str) and expr.startswith("eq."):
                    expected = expr[3:]
                    rows = [r for r in rows if str(r.get(col)).lower() == expected.lower()]
        if limit is not None:
            rows = rows[:limit]
        return rows

    async def fake_insert(table, values):
        row = dict(values)
        row.setdefault("id", f"{table}-{len(tables.get(table, [])) + 1}")
        tables.setdefault(table, []).append(row)
        return [row]

    async def fake_update(table, values, filters):
        updated = []
        for r in tables.get(table, []):
            matched = True
            for col, expr in filters.items():
                if isinstance(expr, str) and expr.startswith("eq."):
                    if str(r.get(col)).lower() != expr[3:].lower():
                        matched = False
            if matched:
                r.update(values)
                updated.append(dict(r))
        return updated

    client.select = AsyncMock(side_effect=fake_select)
    client.insert_row = AsyncMock(side_effect=fake_insert)
    client.update_rows = AsyncMock(side_effect=fake_update)
    client._tables = tables
    return client


class FeedbackAndVerificationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def _base_seed(self) -> dict:
        return {
            "users": [
                {"id": "cit-owner", "role": "citizen"},
                {"id": "cit-other", "role": "citizen"},
                {"id": "u-off-1", "role": "officer"},
                {"id": "u-head-1", "role": "department_head"},
                {"id": "u-sup-1", "role": "supervisor"},
            ],
            "officers": [
                {
                    "id": "off-1",
                    "user_id": "u-off-1",
                    "department_id": "dept-water",
                    "zone_id": "zone-1",
                    "escalation_supervisor_id": "u-sup-1",
                    "is_active": True,
                },
                {
                    "id": "off-head",
                    "user_id": "u-head-1",
                    "department_id": "dept-water",
                    "zone_id": "zone-1",
                    "escalation_supervisor_id": None,
                    "is_active": True,
                },
                {
                    "id": "off-sup",
                    "user_id": "u-sup-1",
                    "department_id": "dept-water",
                    "zone_id": "zone-1",
                    "escalation_supervisor_id": None,
                    "is_active": True,
                },
            ],
            "complaints": [
                {
                    "id": "cmp-res-1",
                    "complaint_number": "SC-2026-4401",
                    "citizen_id": "cit-owner",
                    "status": "resolved",
                    "assigned_department_id": "dept-water",
                    "assigned_officer_id": "off-1",
                    "zone_id": "zone-1",
                    "resolution_cycle": 1,
                    "reopen_count": 0,
                }
            ],
            "complaint_feedback": [],
            "complaint_history": [],
            "notifications": [],
        }

    def test_prevents_unauthorized_citizen_verification(self) -> None:
        mock_db = make_mock_client(self._base_seed())
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-other"})

        with patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db):
            resp = self.client.post(
                "/api/v1/complaints/cmp-res-1/verify-resolution",
                headers={"Authorization": "Bearer cit-other-jwt"},
                json={"verification_outcome": "accepted", "rating": 5},
            )
        self.assertEqual(resp.status_code, 403)

    def test_issue_not_resolved_reopens_notifies_staff_and_blocks_duplicate_cycle(self) -> None:
        mock_db = make_mock_client(self._base_seed())
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-owner"})

        with patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db):
            resp = self.client.post(
                "/api/v1/complaints/cmp-res-1/verify-resolution",
                headers={"Authorization": "Bearer cit-owner-jwt"},
                json={
                    "verification_outcome": "not_resolved",
                    "rating": 1,
                    "feedback_text": "Pipe is still leaking near gate after patch.",
                    "reopen_if_not_resolved": True,
                },
            )
        self.assertEqual(resp.status_code, 201)
        body = resp.json()
        self.assertTrue(body["reopened_complaint"])
        self.assertEqual(body["new_complaint_status"], "reopened")
        self.assertEqual(body["supervisor_review_status"], "pending_review")
        self.assertEqual(body["notified_staff_count"], 3)

        notified_uids = {n["user_id"] for n in mock_db._tables["notifications"]}
        self.assertEqual(notified_uids, {"u-off-1", "u-head-1", "u-sup-1"})

        # Restore status to resolved on same cycle -> second feedback attempt on cycle 1 MUST fail 409
        mock_db._tables["complaints"][0]["status"] = "resolved"
        with patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db):
            dup_resp = self.client.post(
                "/api/v1/complaints/cmp-res-1/verify-resolution",
                headers={"Authorization": "Bearer cit-owner-jwt"},
                json={"verification_outcome": "accepted", "rating": 5},
            )
        self.assertEqual(dup_resp.status_code, 409)

    def test_supervisor_reviews_disputed_resolution(self) -> None:
        seed = self._base_seed()
        seed["complaints"][0]["status"] = "reopened"
        seed["complaint_feedback"] = [
            {
                "id": "fb-1",
                "complaint_id": "cmp-res-1",
                "citizen_id": "cit-owner",
                "rating": 1,
                "verification_outcome": "not_resolved",
                "supervisor_review_status": "pending_review",
            }
        ]
        mock_db = make_mock_client(seed)
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-sup-1"})

        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            resp = self.client.post(
                "/api/v1/supervisor/disputes/fb-1/review",
                headers={"Authorization": "Bearer sup-jwt"},
                json={
                    "decision": "confirmed_reopen",
                    "notes": "Confirmed site leak persists; assigned backup team.",
                },
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["supervisor_review_status"], "confirmed_reopen")
        self.assertEqual(mock_db._tables["notifications"][0]["user_id"], "cit-owner")
