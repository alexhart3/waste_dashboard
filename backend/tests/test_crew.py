import itertools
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
from endpoints import crew
from main import app
from utils.auth import require_admin

WEEK = ["MON", "TUE", "WED", "THU", "FRI"]


def schedule(days_for_brighton="MON"):
    def svc(account, location, stream, days, containers=1):
        return {"account": account, "key": f"{account}-{stream}", "location": location, "category": "Academic",
                "stream": stream, "containers": containers, "size": "4YD", "recommended_days": days,
                "time_window": "5:00-7:00 AM"}
    return {"generated": "2026-12-01", "schedule": [
        svc("1", "ALPINE", "Trash", "MON/WED/FRI", 2),
        svc("2", "ALPINE", "Recycling", "TUE"),
        svc("3", "AMADOR", "Organics", "TUE/THU"),
        svc("5", "BRIGHTON", "Trash", days_for_brighton),
    ]}


class FakeTable:
    """Just enough of the Supabase query builder for the crew endpoints."""
    ids = itertools.count(1)

    def __init__(self, store, name):
        self.store, self.name, self.op, self.payload, self.filters = store, name, "select", None, []
        self.sort, self.desc, self.max = None, False, None

    def select(self, _):
        return self

    def insert(self, data):
        self.op, self.payload = "insert", data
        return self

    def update(self, data):
        self.op, self.payload = "update", data
        return self

    def delete(self):
        self.op = "delete"
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def order(self, column, desc=False):
        self.sort, self.desc = column, desc
        return self

    def limit(self, n):
        self.max = n
        return self

    def execute(self):
        rows = self.store.setdefault(self.name, [])
        match = [r for r in rows if all(r.get(c) == v for c, v in self.filters)]
        if self.op == "insert":
            row = {"id": f"id-{next(self.ids)}", "active": True, **self.payload}
            if self.name in (crew.PLANS, crew.SCHEDULES):
                row["id"] = len(rows) + 1
            if self.name == crew.SCHEDULES:
                row["saved_at"] = f"2026-12-01T12:00:{len(rows):02d}Z"
            rows.append(row)
            return SimpleNamespace(data=[row])
        if self.op == "update":
            for r in match:
                r.update(self.payload)
            return SimpleNamespace(data=match)
        if self.op == "delete":
            self.store[self.name] = [r for r in rows if r not in match]
            return SimpleNamespace(data=match)
        out = sorted(match, key=lambda r: r[self.sort], reverse=self.desc) if self.sort else match
        return SimpleNamespace(data=out[: self.max] if self.max else out)


class FakeSupabase:
    def __init__(self):
        self.store = {}

    def table(self, name):
        return FakeTable(self.store, name)


class ApiTestBase(unittest.TestCase):
    def setUp(self):
        app.dependency_overrides[require_admin] = lambda: {"username": "test-admin"}
        self.addCleanup(app.dependency_overrides.pop, require_admin, None)
        self.db = FakeSupabase()
        p = patch.object(crew, "database", return_value=self.db)
        p.start()
        self.addCleanup(p.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name) / "pickup-data.json"
        self.write_schedule(schedule())
        env = patch.dict(os.environ, {"PICKUP_DATA_PATH": str(self.data)})
        env.start()
        self.addCleanup(env.stop)
        self.client = TestClient(app)

    def write_schedule(self, data):
        self.data.write_text(json.dumps(data), encoding="utf-8")

    def add(self, name, streams, days=WEEK, cap=40):
        r = self.client.post("/crew/workers", json={"name": name, "streams": streams, "days": days, "max_lifts_per_shift": cap})
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()["worker"]


class CrewApiTests(ApiTestBase):
    def test_requires_sign_in(self):
        app.dependency_overrides.pop(require_admin, None)
        self.assertEqual(TestClient(app).get("/crew/workers").status_code, 401)

    def test_add_worker_validates_and_normalizes(self):
        bad = self.client.post("/crew/workers", json={"name": "Bob", "streams": ["Glass"], "days": ["MON"]})
        self.assertEqual(bad.status_code, 422)
        self.assertEqual(self.client.post("/crew/workers", json={"name": "  ", "streams": ["Landfill"], "days": ["MON"]}).status_code, 422)
        bob = self.add("  Bob   Smith ", ["Compost", "Landfill"], ["fri", "mon"])
        self.assertEqual((bob["name"], bob["streams"], bob["days"]), ("Bob Smith", ["Landfill", "Compost"], ["MON", "FRI"]))
        self.assertEqual(bob["overtime_lifts"], 10)  # default allowance
        too_much = {"name": "Al", "streams": ["Landfill"], "days": ["MON"], "overtime_lifts": -1}
        self.assertEqual(self.client.post("/crew/workers", json=too_much).status_code, 422)
        self.assertEqual([w["name"] for w in self.client.get("/crew/workers").json()["workers"]], ["Bob Smith"])

    def test_assign_needs_a_worker(self):
        self.assertEqual(self.client.post("/crew/routes/assign").status_code, 409)

    def test_routes_go_stale_when_the_crew_or_the_data_changes(self):
        self.assertEqual(self.client.get("/crew/routes").json()["reasons"], ["none"])
        ana = self.add("Ana", ["Landfill", "Recycling", "Compost"])
        self.add("Luis", ["Landfill", "Recycling", "Compost"])
        first = self.client.post("/crew/routes/assign").json()
        self.assertEqual(first["plan"]["totals"]["unstaffed_stops"], 0)
        self.assertFalse(self.client.get("/crew/routes").json()["stale"])

        # renaming does not change routes; changing days does
        edit = {"name": "Ana Lopez", "streams": ana["streams"], "days": ana["days"], "max_lifts_per_shift": 40}
        self.client.put(f"/crew/workers/{ana['id']}", json=edit)
        renamed = self.client.get("/crew/routes").json()
        self.assertFalse(renamed["stale"])
        self.assertIn("Ana Lopez", [worker["name"] for worker in renamed["plan"]["workers"]])
        self.client.put(f"/crew/workers/{ana['id']}", json={**edit, "days": ["MON"]})
        self.assertEqual(self.client.get("/crew/routes").json()["reasons"], ["crew"])
        self.client.post("/crew/routes/assign")

        # new data arrives: Brighton moves to Tuesday
        self.write_schedule(schedule("TUE"))
        status = self.client.get("/crew/routes").json()
        self.assertEqual(status["reasons"], ["schedule"])
        again = self.client.post("/crew/routes/assign").json()["plan"]
        def stops(day):
            route = next((r for r in again["routes"] if r["day"] == day and r["stream"] == "Landfill"), None)
            return [] if route is None else [g["location"] for d in route["drivers"] for g in d["groups"]] +                 [g["location"] for g in route["unstaffed"]]
        self.assertEqual(stops("TUE"), ["BRIGHTON"])
        self.assertNotIn("BRIGHTON", stops("MON"))
        # Tuesday now has three trucks but only Luis works Tuesdays: he runs two, the third is reported as unstaffed
        self.assertEqual(again["totals"]["unstaffed_stops"], 1)
        self.assertEqual(again["totals"]["two_truck_days"], 1)
        self.assertEqual(len(self.db.store[crew.PLANS]), 3)

    def test_adding_bob_gives_him_routes(self):
        for name in ("Ana", "Luis"):
            self.add(name, ["Landfill", "Recycling", "Compost"])
        self.client.post("/crew/routes/assign")
        self.add("Bob", ["Landfill", "Recycling", "Compost"])
        self.assertEqual(self.client.get("/crew/routes").json()["reasons"], ["crew"])
        plan = self.client.post("/crew/routes/assign").json()["plan"]
        bob = next(w for w in plan["workers"] if w["name"] == "Bob")
        self.assertTrue(bob["shifts"])

    def test_remove_worker(self):
        bob = self.add("Bob", ["Landfill"])
        self.assertEqual(self.client.delete(f"/crew/workers/{bob['id']}").status_code, 200)
        self.assertEqual(self.client.delete(f"/crew/workers/{bob['id']}").status_code, 404)

    def test_missing_schedule_file_is_a_clear_error(self):
        self.data.unlink()
        r = self.client.get("/crew/routes")
        self.assertEqual(r.status_code, 503)
        self.assertIn("PICKUP_DATA_PATH", r.json()["detail"])

    def test_deployment_without_frontend_folder_uses_bundled_schedule(self):
        with patch.dict(os.environ, {"PICKUP_DATA_PATH": ""}), patch.object(crew, "DEFAULT_SCHEDULE", Path(self.tmp.name) / "missing.json"):
            self.assertEqual(crew.schedule_path(), crew.BUNDLED_SCHEDULE)
            self.assertTrue(crew.load_model_schedule()["schedule"])

    def test_bundled_schedule_matches_the_frontend_export(self):
        if not crew.DEFAULT_SCHEDULE.exists():
            self.skipTest("Backend-only checkout")
        self.assertEqual(crew.DEFAULT_SCHEDULE.read_bytes(), crew.BUNDLED_SCHEDULE.read_bytes(),
                         "Run python backend/sync_schedule_data.py after changing model data")

    def test_removing_last_active_worker_does_not_return_old_route_assignments(self):
        worker = self.add("Ana", ["Landfill", "Recycling", "Compost"])
        self.client.post("/crew/routes/assign")
        self.client.delete(f"/crew/workers/{worker['id']}")
        self.assertIsNone(self.client.get("/crew/routes").json()["plan"])


if __name__ == "__main__":
    unittest.main()


class CrewImportTests(ApiTestBase):
    """An uploaded staff list: many workers at once, then one re-plan."""

    def test_adds_updates_and_deactivates_then_replans_once(self):
        ana = self.add("Ana", ["Landfill"])
        mei = self.add("Mei", ["Recycling", "Compost"])
        r = self.client.post("/crew/workers/import", json={
            "workers": [
                {"name": "Bob", "streams": ["Landfill", "Recycling", "Compost"], "days": ["MON", "TUE", "WED", "THU", "FRI"],
                 "max_lifts_per_shift": 35, "overtime_lifts": 15},
                {**{k: ana[k] for k in ("name", "streams", "max_lifts_per_shift", "overtime_lifts", "active")},
                 "id": ana["id"], "days": ["MON", "WED", "FRI"]},
            ],
            "deactivate": [mei["id"]],
        })
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual((body["added"], body["updated"], body["deactivated"]), (1, 1, 1))
        by_name = {w["name"]: w for w in body["workers"]}
        self.assertEqual(by_name["Ana"]["days"], ["MON", "WED", "FRI"])
        self.assertFalse(by_name["Mei"]["active"])
        self.assertEqual(len(self.db.store[crew.PLANS]), 1)  # one re-plan for the whole file
        self.assertNotIn("Mei", {w["name"] for w in body["plan"]["workers"]})
        self.assertFalse(self.client.get("/crew/routes").json()["stale"])

    def test_bad_rows_reject_the_whole_file(self):
        r = self.client.post("/crew/workers/import", json={"workers": [
            {"name": "Ok", "streams": ["Landfill"], "days": ["MON"]},
            {"name": "Bad", "streams": ["Forklift"], "days": ["MON"]},
        ]})
        self.assertEqual(r.status_code, 422)
        self.assertNotIn(crew.WORKERS, self.db.store)  # nothing written

    def test_stale_ids_are_refused(self):
        r = self.client.post("/crew/workers/import", json={"workers": [], "deactivate": ["gone"]})
        self.assertEqual(r.status_code, 409)


class ScheduleApiTests(ApiTestBase):
    """The Schedule tab saves the team schedule; the crew's routes follow it."""

    def landfill_stops(self, plan, day):
        route = next((r for r in plan["routes"] if r["day"] == day and r["stream"] == "Landfill"), None)
        if route is None:
            return []
        return sorted([g["location"] for d in route["drivers"] for g in d["groups"]] + [g["location"] for g in route["unstaffed"]])

    def test_nothing_saved_means_the_model_days(self):
        self.assertIsNone(self.client.get("/schedule").json()["saved"])

    def test_duplicate_services_are_rejected_before_saving(self):
        response = self.client.post("/schedule", json={"assignments": [
            {"key": "5-Trash", "days": ["MON"]}, {"key": "5-Trash", "days": ["TUE"]},
        ]})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(crew.SCHEDULES, self.db.store)

    def test_route_failure_reports_schedule_saved_and_keeps_the_new_days(self):
        from fastapi import HTTPException
        self.add("Ana", ["Landfill"])
        with patch.object(crew, "assign_and_save", side_effect=HTTPException(503, "Solver unavailable")):
            response = self.client.post("/schedule", json={"assignments": [{"key": "5-Trash", "days": ["TUE"]}]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["planning_error"], "Solver unavailable")
        self.assertEqual(self.client.get("/schedule").json()["saved"]["assignments"][0]["days"], ["TUE"])

    def test_save_without_a_crew_just_saves(self):
        r = self.client.post("/schedule", json={"assignments": [{"key": "5-Trash", "days": ["tue"]}, {"key": "1-Trash", "days": ["MON", "WED", "FRI"]}]})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual((body["changed_from_model"], body["services"], body["routes"]), (1, 2, None))
        self.assertEqual(self.client.get("/schedule").json()["saved"]["assignments"][0], {"key": "5-Trash", "days": ["TUE"]})

    def test_saving_replans_the_routes_on_the_saved_days(self):
        self.add("Ana", ["Landfill", "Recycling", "Compost"])
        self.add("Luis", ["Landfill", "Recycling", "Compost"])
        first = self.client.post("/crew/routes/assign").json()["plan"]
        self.assertIn("BRIGHTON", self.landfill_stops(first, "MON"))

        # Brighton's Landfill pickup moves from Monday to Tuesday on the Schedule tab
        saved = self.client.post("/schedule", json={"assignments": [{"account": "5", "stream": "Trash", "days": ["TUE"]}]}).json()
        self.assertEqual(saved["routes"]["unstaffed_stops"], 0)
        status = self.client.get("/crew/routes").json()
        self.assertFalse(status["stale"])  # already re-planned by the save
        plan = status["plan"]
        self.assertNotIn("BRIGHTON", self.landfill_stops(plan, "MON"))
        self.assertIn("BRIGHTON", self.landfill_stops(plan, "TUE"))
        self.assertEqual(plan["saved_schedule"]["changed_from_model"], 1)

    def test_saved_days_survive_new_data(self):
        self.client.post("/schedule", json={"assignments": [{"key": "5-Trash", "days": ["TUE"]}]})
        data = schedule()
        data["schedule"].append({**data["schedule"][0], "account": "9", "key": "9-Trash", "location": "NEW HALL", "recommended_days": "MON"})
        self.write_schedule(data)
        self.add("Ana", ["Landfill", "Recycling", "Compost"])
        plan = self.client.post("/crew/routes/assign").json()["plan"]
        self.assertIn("BRIGHTON", self.landfill_stops(plan, "TUE"))   # saved edit still applied
        self.assertIn("NEW HALL", self.landfill_stops(plan, "MON"))   # new service uses the model's days

    def test_bad_saves_are_refused(self):
        bad_day = self.client.post("/schedule", json={"assignments": [{"key": "5-Trash", "days": ["SUN"]}]})
        self.assertEqual(bad_day.status_code, 422)
        self.assertIn("SUN", bad_day.json()["detail"])
        self.assertEqual(self.client.post("/schedule", json={"assignments": [{"key": "nope", "days": ["MON"]}]}).status_code, 422)
        mixed = self.client.post("/schedule", json={"assignments": [{"key": "nope", "days": ["MON"]}, {"key": "5-Trash", "days": ["MON"]}]})
        self.assertEqual((mixed.json()["not_in_data"], mixed.json()["changed_from_model"]), (1, 0))

    def test_schedule_requires_sign_in(self):
        app.dependency_overrides.pop(require_admin, None)
        self.assertEqual(TestClient(app).get("/schedule").status_code, 401)
