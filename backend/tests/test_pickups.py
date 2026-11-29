import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from main import app
from endpoints import pickups
from utils.auth import require_admin


class PickupTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.entry = {
            "submission_id": "b4f160c1-0910-49cd-8d21-42532901960e",
            "dumpster_id": "LIB_RECYCLE", "driver_name": "Test driver",
            "collected_at": "2026-01-01T10:00:00-08:00", "fill_level": "overflow",
            "contaminated": True, "contamination_category_id": "plastic_film", "schedule_id": 1,
        }

    def authorized(self):
        app.dependency_overrides[require_admin] = lambda: {"username": "test"}
        self.addCleanup(app.dependency_overrides.pop, require_admin, None)

    def test_public_form_does_not_require_dashboard_authentication(self):
        database = Mock()
        database.rpc.return_value.execute.return_value = SimpleNamespace(data={"alreadySaved": False})
        with patch.object(pickups, "pickup_write_client", return_value=database):
            self.assertEqual(self.client.post("/pickups", json=self.entry).status_code, 201)
        with patch.object(pickups, "fetch_all_rows", return_value=[]):
            self.assertEqual(self.client.get("/pickups/options").status_code, 200)
        self.assertEqual(self.client.get("/dashboard/").status_code, 401)
        self.assertEqual(self.client.get("/get_entries/fulfilled_pickups").status_code, 401)

    def test_overflow_and_schedule_are_sent_to_atomic_save_with_stable_id(self):
        self.authorized()
        database = Mock()
        database.rpc.return_value.execute.return_value = SimpleNamespace(data={"alreadySaved": False})
        with patch.object(pickups, "pickup_write_client", return_value=database):
            for _ in range(2):
                result = self.client.post("/pickups", json=self.entry)
                self.assertEqual(result.status_code, 201)
        self.assertEqual(database.rpc.call_args_list[0], database.rpc.call_args_list[1])
        data = database.rpc.call_args.kwargs if database.rpc.call_args.kwargs else database.rpc.call_args.args[1]
        entry = data["entry"]
        self.assertEqual(entry["percent_full"], 100)
        self.assertTrue(entry["is_overflow"])
        self.assertEqual(entry["schedule_id"], 1)
        self.assertEqual(entry["fulfilled_at"], 1767290400)

    def test_rejects_missing_categories_future_dates_incomplete_without_notes_and_bad_cost(self):
        self.authorized()
        cases = [
            {"contamination_category_id": None},
            {"collected_at": "2099-01-01T00:00:00Z"},
            {"collected_at": "2026-01-01T10:00:00"},
            {"fill_level": "150"},
            {"status": "Incomplete"},
            {"photo_url": "javascript:alert(1)"},
            {"cost": {"month": "2026-13-01", "amount_cents": -1}},
        ]
        with patch.object(pickups, "pickup_write_client") as database:
            for change in cases:
                with self.subTest(change=change):
                    self.assertEqual(self.client.post("/pickups", json={**self.entry, **change}).status_code, 422)
            database.assert_not_called()

    def test_database_failure_never_reports_success(self):
        self.authorized()
        database = Mock()
        database.rpc.return_value.execute.side_effect = RuntimeError("connection lost")
        with patch.object(pickups, "pickup_write_client", return_value=database), self.assertLogs(pickups.logger, level="ERROR"):
            result = self.client.post("/pickups", json=self.entry)
        self.assertEqual(result.status_code, 502)
        self.assertNotIn("saved", result.json())


if __name__ == "__main__":
    unittest.main()
