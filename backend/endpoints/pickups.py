"""Public collection form; one server-validated database transaction per submission."""
import logging
from datetime import datetime, timezone
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from postgrest import APIError
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from endpoints.dashboard import fetch_all_rows, normalize_stream
from utils.registry import pickup_write_client
from utils.pickup_photos import MAX_PHOTO_BYTES, upload_photo

router = APIRouter(prefix="/pickups", tags=["pickups"])
logger = logging.getLogger(__name__)


class PickupInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    submission_id: UUID
    dumpster_id: str = Field(min_length=1, max_length=200)
    driver_name: str = Field(min_length=1, max_length=200)
    employee_id: Optional[str] = Field(default=None, max_length=200)
    collected_at: datetime
    fill_level: Literal["0", "25", "50", "75", "100", "overflow"]
    contaminated: bool = Field(strict=True)
    contamination_category_id: Optional[str] = Field(default=None, max_length=200)
    status: Literal["Completed", "Delayed", "Incomplete"] = "Completed"
    notes: Optional[str] = Field(default=None, max_length=5000)
    schedule_id: Optional[int] = Field(default=None, gt=0)

    @model_validator(mode="after")
    def validate_details(self):
        if self.collected_at.tzinfo is None:
            raise ValueError("Service time must include a timezone.")
        if self.collected_at > datetime.now(timezone.utc):
            raise ValueError("Service time cannot be in the future.")
        if self.contaminated and not self.contamination_category_id:
            raise ValueError("Choose a contamination category.")
        if not self.contaminated and self.contamination_category_id:
            raise ValueError("A contamination category requires contamination to be Yes.")
        if self.status == "Incomplete" and not self.notes:
            raise ValueError("Explain why the service was incomplete.")
        return self


@router.get("/options")
def pickup_options():
    try:
        bins = fetch_all_rows("dumpsters", "id")
        categories = fetch_all_rows("contamination_categories", "id")
        schedule = fetch_all_rows("pickup_schedule_entries", "id")
        return {
            "bins": [{"id": b["id"], "building": b.get("building_group"),
                      "stream": normalize_stream(b.get("waste_type"), b["id"]),
                      "containerSize": b.get("bin_size")} for b in bins],
            "categories": categories,
            "schedule": [{"id": s["id"], "binId": s.get("dumpster_id"),
                          "scheduledAt": s.get("scheduled_at"), "driver": s.get("driver_name")}
                         for s in schedule if not s.get("is_fulfilled") and not s.get("form_id")],
        }
    except Exception:
        logger.exception("Could not load collection form options")
        raise HTTPException(502, "Could not load bins and scheduled services. Please retry.")


@router.post("", status_code=201)
async def submit_pickup(request: Request):
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > MAX_PHOTO_BYTES + 64_000:
        raise HTTPException(413, "Choose a photo up to 3 MB.")
    photo = None
    try:
        if request.headers.get("content-type", "").startswith("multipart/form-data"):
            async with request.form(max_files=1, max_fields=1, max_part_size=64_000) as form:
                payload = form.get("entry")
                if not isinstance(payload, str):
                    raise HTTPException(422, "Collection details are missing.")
                body = PickupInput.model_validate_json(payload)
                uploaded = form.get("photo")
                if uploaded is not None:
                    if not isinstance(uploaded, UploadFile):
                        raise HTTPException(422, "Choose a photo file.")
                    photo = await uploaded.read(MAX_PHOTO_BYTES + 1)
                    if len(photo) > MAX_PHOTO_BYTES:
                        raise HTTPException(413, "Choose a photo up to 3 MB.")
        else:
            body = PickupInput.model_validate(await request.json())
    except ValidationError as error:
        raise HTTPException(422, detail=error.errors(include_context=False))
    except ValueError:
        raise HTTPException(422, "Collection details must be valid JSON.")
    return await run_in_threadpool(save_collection, body, photo)


def save_collection(body: PickupInput, photo=None):
    client = pickup_write_client()
    data = body.model_dump(mode="json")
    data["form_id"] = f"FORM-{body.submission_id}"
    data["fulfilled_at"] = int(body.collected_at.timestamp())
    data["percent_full"] = 100 if body.fill_level == "overflow" else int(body.fill_level)
    data["is_overflow"] = body.fill_level == "overflow"
    try:
        existing = client.table("fulfilled_pickups").select("form_id").eq("form_id", data["form_id"]).limit(1).execute().data
        if existing:
            return {"id": data["form_id"], "saved": True, "result": {"alreadySaved": True}}
        data["photo_url"] = upload_photo(client, str(body.submission_id), photo) if photo is not None else None
        result = client.rpc("submit_dashboard_pickup", {"entry": data}).execute()
        return {"id": data["form_id"], "saved": True, "result": result.data}
    except HTTPException:
        raise
    except APIError as error:
        code = str(error.code)
        if code in {"P0001", "23503", "23514", "22007"}:
            raise HTTPException(422, "The bin, category, date, or scheduled service is invalid. Reload the form and try again.")
        if code == "23505":
            raise HTTPException(409, "This scheduled service already has a submission. Reload the form.")
        logger.exception("Collection submission failed")
        raise HTTPException(502, "Could not save the collection. Your form has been kept; please retry.")
    except Exception:
        logger.exception("Collection database connection failed")
        raise HTTPException(502, "Could not confirm the save. Retry this form; it will not create a duplicate.")
