"""Public collection form; one server-validated database transaction per submission."""
import logging
from datetime import datetime, timezone
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException
from postgrest import APIError
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator

from endpoints.dashboard import fetch_all_rows, normalize_stream
from utils.registry import pickup_write_client

router = APIRouter(prefix="/pickups", tags=["pickups"])
logger = logging.getLogger(__name__)


class CostInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])-01$")
    amount_cents: int = Field(strict=True, ge=0, le=2_147_483_647)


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
    photo_url: Optional[HttpUrl] = None
    schedule_id: Optional[int] = Field(default=None, gt=0)
    cost: Optional[CostInput] = None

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
def submit_pickup(body: PickupInput):
    client = pickup_write_client()
    data = body.model_dump(mode="json")
    data["form_id"] = f"FORM-{body.submission_id}"
    data["fulfilled_at"] = int(body.collected_at.timestamp())
    data["percent_full"] = 100 if body.fill_level == "overflow" else int(body.fill_level)
    data["is_overflow"] = body.fill_level == "overflow"
    try:
        result = client.rpc("submit_dashboard_pickup", {"entry": data}).execute()
        return {"id": data["form_id"], "saved": True, "result": result.data}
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
