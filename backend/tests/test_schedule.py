import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from postgrest import APIError
from endpoints import schedule
from main import app
from utils.auth import require_admin


class FakeTable:
    def __init__(self, rows):
        self.rows, self.payload = rows, None

    def select(self, _):
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, _):
        return self

    def insert(self, payload):
        self.payload = payload
        return self

    def execute(self):
        if self.payload is not None:
            self.rows.append({**self.payload, "saved_at": "2026-12-02T12:00:00Z"})
        return SimpleNamespace(data=self.rows[-1:])


class ScheduleApiTests(unittest.TestCase):
    def setUp(self):
        app.dependency_overrides[require_admin] = lambda: {"username": "test-admin"}
        self.addCleanup(app.dependency_overrides.pop, require_admin, None)
        self.rows, self.tables = [], []

        def table(name):
            self.tables.append(name)
            return FakeTable(self.rows)

        database = patch.object(schedule, "database", return_value=SimpleNamespace(table=table))
        database.start()
        self.addCleanup(database.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "pickup-data.json"
        self.path.write_text(json.dumps({"schedule": [
            {"key": "1-Trash", "recommended_days": "MON/WED/FRI"},
            {"account": "2", "stream": "Recycling", "recommended_days": "TUE"},
        ]}), encoding="utf-8")
        env = patch.dict(os.environ, {"PICKUP_DATA_PATH": str(self.path)})
        env.start()
        self.addCleanup(env.stop)
        self.client = TestClient(app)

    def save(self, assignments):
        return self.client.post("/schedule", json={"assignments": assignments})

    def test_empty_saved_schedule(self):
        self.assertEqual(self.client.get("/schedule").json(), {"saved": None})

    def test_save_normalizes_and_persists_days_using_only_schedule_table(self):
        response = self.save([
            {"key": "1-Trash", "days": [" fri ", "mon", "MON"]},
            {"account": "2", "stream": "Recycling", "days": ["TUE"]},
        ])
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(set(body), {"saved", "services", "changed_from_model", "not_in_data"})
        self.assertEqual((body["services"], body["changed_from_model"]), (2, 1))
        self.assertEqual(body["saved"]["assignments"][0]["days"], ["MON", "FRI"])
        self.assertEqual(self.client.get("/schedule").json()["saved"], body["saved"])
        self.assertEqual(set(self.tables), {"pickup_schedules"})

    def test_invalid_changes_never_write(self):
        for assignments in [
            [],
            [{"key": "1-Trash", "days": ["SUN"]}],
            [{"key": "1-Trash", "days": ["MON"]}, {"key": "1-Trash", "days": ["TUE"]}],
            [{"key": "retired-service", "days": ["MON"]}],
        ]:
            with self.subTest(assignments=assignments):
                self.assertEqual(self.save(assignments).status_code, 422)
                self.assertEqual(self.rows, [])

    def test_retired_services_reported_and_remaining_services_can_be_saved(self):
        response = self.save([
            {"key": "retired-service", "days": ["MON"]},
            {"key": "1-Trash", "days": []},
        ])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["not_in_data"], 1)
        self.assertEqual(response.json()["saved"]["assignments"], [{"key": "1-Trash", "days": []}])

    def test_latest_save_is_loaded(self):
        self.save([{"key": "1-Trash", "days": ["MON"]}])
        self.save([{"key": "1-Trash", "days": ["SAT"]}])
        self.assertEqual(self.client.get("/schedule").json()["saved"]["assignments"][0]["days"], ["SAT"])

    def test_missing_model_is_actionable_and_does_not_write(self):
        self.path.unlink()
        response = self.save([{"key": "1-Trash", "days": ["MON"]}])
        self.assertEqual(response.status_code, 503)
        self.assertIn("PICKUP_DATA_PATH", response.json()["detail"])
        self.assertEqual(self.rows, [])

    def test_deployment_falls_back_to_bundled_model(self):
        with patch.dict(os.environ, {"PICKUP_DATA_PATH": ""}), patch.object(schedule, "DEFAULT_SCHEDULE", self.path.parent / "missing.json"):
            model = schedule.load_model_schedule()
        self.assertEqual(model, json.loads(schedule.BUNDLED_SCHEDULE.read_text()))
        frontend = Path(__file__).resolve().parents[2] / "frontend/public/pickup/pickup-data.json"
        self.assertEqual(model, json.loads(frontend.read_text()))

    def test_database_errors_are_actionable_without_exposing_details(self):
        for error, status, message in [
            (APIError({"code": "42P01", "message": "relation does not exist"}), 503, "schedule_schema.sql"),
            (RuntimeError("private connection detail"), 502, "Could not load"),
        ]:
            with self.subTest(status=status), patch.object(FakeTable, "execute", side_effect=error):
                response = self.client.get("/schedule")
                self.assertEqual(response.status_code, status)
                self.assertIn(message, response.json()["detail"])
                self.assertNotIn("private connection detail", response.text)

    def test_read_and_save_require_sign_in(self):
        app.dependency_overrides.pop(require_admin)
        self.assertEqual(self.client.get("/schedule").status_code, 401)
        self.assertEqual(self.save([{"key": "1-Trash", "days": ["MON"]}]).status_code, 401)
