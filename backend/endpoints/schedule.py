"""Pickup days saved for review and sharing with the collection provider."""
import logging
import os
from pathlib import Path
from typing import Optional
from postgrest import APIError
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from utils import schedule_data as data
from utils.registry import pickup_write_client as database

router = APIRouter(prefix="/schedule", tags=["schedule"])
logger = logging.getLogger(__name__)
SCHEDULES = "pickup_schedules"
DEFAULT_SCHEDULE = Path(__file__).resolve().parents[2] / "frontend/public/pickup/pickup-data.json"
BUNDLED_SCHEDULE = Path(__file__).resolve().parents[1] / "data/pickup-data.json"


def load_model_schedule():
    configured = os.getenv("PICKUP_DATA_PATH")
    path = Path(configured) if configured else DEFAULT_SCHEDULE if DEFAULT_SCHEDULE.exists() else BUNDLED_SCHEDULE
    try:
        return data.load_schedule(path)
    except FileNotFoundError:
        raise HTTPException(503, f"Schedule data not found at {path}. Set PICKUP_DATA_PATH or copy pickup-data.json there.")
    except (ValueError, OSError):
        raise HTTPException(503, "Schedule data could not be read. Check PICKUP_DATA_PATH and pickup-data.json.")


def run(query, what):
    try:
        return query.execute().data
    except APIError as error:
        logger.warning("Schedule database request failed during %s", what)
        if "does not exist" in str(error) or getattr(error, "code", "") in ("42P01", "PGRST205"):
            raise HTTPException(503, "Schedule table is missing. Run backend/schedule_schema.sql in Supabase.")
        raise HTTPException(502, f"Could not {what}. Please try again.")
    except Exception:
        logger.exception("Schedule database request failed during %s", what)
        raise HTTPException(502, f"Could not {what}. Please try again.")


def latest_saved_schedule():
    rows = run(database().table(SCHEDULES).select("*").order("id", desc=True).limit(1), "load the saved schedule")
    return rows[0] if rows else None


class Assignment(BaseModel):
    key: Optional[str] = Field(default=None, max_length=80)
    account: Optional[str] = Field(default=None, max_length=40)
    stream: Optional[str] = Field(default=None, max_length=40)
    days: list[str] = Field(max_length=7)


class ScheduleIn(BaseModel):
    assignments: list[Assignment] = Field(min_length=1, max_length=5000)


def model_days(schedule):
    return {data.service_key(r): [d for d in str(r.get("recommended_days") or "").split("/") if d in data.DAYS]
            for r in schedule["schedule"]}


@router.get("")
def get_schedule():
    """The saved team schedule (or null: the model's recommended days are in use)."""
    saved = latest_saved_schedule()
    return {"saved": None if saved is None else {"saved_at": saved["saved_at"], "assignments": saved["assignments"]}}


@router.post("")
def save_schedule(body: ScheduleIn):
    """Save pickup days; the user exports them to share with the provider."""
    model = load_model_schedule()
    known = model_days(model)
    clean, unknown, seen = [], 0, set()
    for a in body.assignments:
        key = a.key or (f"{a.account}-{a.stream}" if a.account and a.stream else None)
        if key not in known:
            unknown += 1
            continue
        if key in seen:
            raise HTTPException(422, f"Service {key} appears more than once.")
        seen.add(key)
        days = {d.strip().upper() for d in a.days}
        bad = days - set(data.DAYS)
        if bad:
            raise HTTPException(422, f"Unknown day(s) for {key}: {', '.join(sorted(bad))}. Use {', '.join(data.DAYS)}.")
        clean.append({"key": key, "days": [d for d in data.DAYS if d in days]})
    if not clean:
        raise HTTPException(422, "None of these services are in the current schedule data.")
    changed = sum(1 for a in clean if a["days"] != known[a["key"]])
    rows = run(database().table(SCHEDULES).insert({"assignments": clean, "services": len(clean),
                                                          "changed_from_model": changed}), "save the schedule")
    saved = rows[0] if rows else {"saved_at": None, "assignments": clean}

    return {"saved": {"saved_at": saved.get("saved_at"), "assignments": clean},
            "services": len(clean), "changed_from_model": changed, "not_in_data": unknown}
