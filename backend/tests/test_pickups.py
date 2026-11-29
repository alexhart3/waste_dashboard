import sys
import io
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from PIL import Image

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
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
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
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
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
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
        database.rpc.return_value.execute.side_effect = RuntimeError("connection lost")
        with patch.object(pickups, "pickup_write_client", return_value=database), self.assertLogs(pickups.logger, level="ERROR"):
            result = self.client.post("/pickups", json=self.entry)
        self.assertEqual(result.status_code, 502)
        self.assertNotIn("saved", result.json())

    def test_multipart_photo_saved_to_private_storage_and_reference_sent_to_database(self):
        database = Mock()
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
        database.rpc.return_value.execute.return_value = SimpleNamespace(data={"alreadySaved": False})
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "green").save(image, "PNG")
        with patch.object(pickups, "pickup_write_client", return_value=database):
            response = self.client.post("/pickups", data={"entry": json.dumps(self.entry)},
                files={"photo": ("photo.png", image.getvalue(), "image/png")})
        self.assertEqual(response.status_code, 201, response.text)
        database.storage.from_.assert_called_with("pickup-photos")
        path, content, options = database.storage.from_.return_value.upload.call_args.args
        self.assertTrue(path.startswith(self.entry["submission_id"] + "/"))
        self.assertEqual(Image.open(io.BytesIO(content)).format, "JPEG")
        self.assertEqual(options["content-type"], "image/jpeg")
        entry = database.rpc.call_args.args[1]["entry"]
        self.assertEqual(entry["photo_url"], "storage://pickup-photos/" + path)
        self.assertNotIn("cost", entry)

    def test_rejects_fake_images_and_oversized_uploads_without_saving(self):
        database = Mock()
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
        with patch.object(pickups, "pickup_write_client", return_value=database):
            for contents, expected in [(b"not an image", 422), (b"x" * (3 * 1024 * 1024 + 1), 413)]:
                response = self.client.post("/pickups", data={"entry": json.dumps(self.entry)},
                    files={"photo": ("photo.jpg", contents, "image/jpeg")})
                self.assertEqual(response.status_code, expected, response.text)
        database.rpc.assert_not_called()
        database.storage.from_.return_value.upload.assert_not_called()

    def test_multipart_without_photo_still_saves(self):
        database = Mock()
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[])
        database.rpc.return_value.execute.return_value = SimpleNamespace(data={})
        with patch.object(pickups, "pickup_write_client", return_value=database):
            response = self.client.post("/pickups", files={"entry": (None, json.dumps(self.entry))})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertIsNone(database.rpc.call_args.args[1]["entry"]["photo_url"])

    def test_retry_of_saved_submission_does_not_upload_again(self):
        database = Mock()
        database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[{"form_id": "existing"}])
        with patch.object(pickups, "pickup_write_client", return_value=database):
            response = self.client.post("/pickups", json=self.entry)
        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.json()["result"]["alreadySaved"])
        database.storage.from_.return_value.upload.assert_not_called()
        database.rpc.assert_not_called()


if __name__ == "__main__":
    unittest.main()
