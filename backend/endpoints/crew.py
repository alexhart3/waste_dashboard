"""Crew list and OR-Tools route assignment for the Crew page."""
import logging
import os
import copy
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from postgrest import APIError
from pydantic import BaseModel, Field, field_validator

from utils import route_assignment as ra
from utils.registry import pickup_write_client as database

router = APIRouter(prefix="/crew", tags=["crew"])
logger = logging.getLogger(__name__)

WORKERS, PLANS, SCHEDULES = "crew_workers", "crew_route_plans", "pickup_schedules"
DEFAULT_SCHEDULE = Path(__file__).resolve().parents[2] / "frontend" / "public" / "pickup" / "pickup-data.json"
BUNDLED_SCHEDULE = Path(__file__).resolve().parents[1] / "data" / "pickup-data.json"


def schedule_path() -> Path:
    """The model's schedule (exported by waste-optimization). Override with PICKUP_DATA_PATH."""
    configured = os.getenv("PICKUP_DATA_PATH")
    return Path(configured) if configured else DEFAULT_SCHEDULE if DEFAULT_SCHEDULE.exists() else BUNDLED_SCHEDULE


def load_model_schedule():
    """The model's recommended schedule, as exported, without the team's saved edits."""
    path = schedule_path()
    try:
        return ra.load_schedule(path)
    except FileNotFoundError:
        raise HTTPException(503, f"Schedule data not found at {path}. Set PICKUP_DATA_PATH or copy pickup-data.json there.")
    except ValueError as error:
        raise HTTPException(503, f"Schedule data could not be read: {error}")


class WorkerIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    employee_id: Optional[str] = Field(default=None, max_length=40)
    streams: list[str] = Field(min_length=1)
    days: list[str] = Field(min_length=1)
    max_lifts_per_shift: int = Field(default=40, ge=1, le=500)
    # extra lifts this person can take on a day when the crew is short (overtime); 0 = never
    overtime_lifts: int = Field(default=10, ge=0, le=200)
    active: bool = True

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str):
        v = " ".join(v.split())
        if not v:
            raise ValueError("Name is required.")
        return v

    @field_validator("employee_id")
    @classmethod
    def strip_employee_id(cls, v):
        return v.strip() or None if isinstance(v, str) else None

    @field_validator("streams")
    @classmethod
    def check_streams(cls, v: list[str]):
        bad = [s for s in v if s not in ra.STREAMS]
        if bad:
            raise ValueError(f"Unknown truck(s): {', '.join(bad)}. Use {', '.join(ra.STREAMS)}.")
        return [s for s in ra.STREAMS if s in v]

    @field_validator("days")
    @classmethod
    def check_days(cls, v: list[str]):
        v = [d.upper() for d in v]
        bad = [d for d in v if d not in ra.DAYS]
        if bad:
            raise ValueError(f"Unknown day(s): {', '.join(bad)}. Use {', '.join(ra.DAYS)}.")
        return [d for d in ra.DAYS if d in v]


def run(query, what: str):
    try:
        return query.execute().data
    except APIError as error:
        logger.warning("Crew %s failed: %s", what, error)
        if "does not exist" in str(error) or getattr(error, "code", "") in ("42P01", "PGRST205"):
            raise HTTPException(503, "Crew tables are missing. Run backend/crew_schema.sql in Supabase.")
        raise HTTPException(502, f"Couldn’t {what}. Please try again.")
    except Exception:
        logger.exception("Crew database request failed during %s", what)
        raise HTTPException(502, f"Couldn’t {what}. Please try again.")


def list_workers():
    return run(database().table(WORKERS).select("*").order("name"), "load the crew")


def latest_plan():
    rows = run(database().table(PLANS).select("*").order("id", desc=True).limit(1), "load the route plan")
    return rows[0] if rows else None


def latest_saved_schedule():
    rows = run(database().table(SCHEDULES).select("*").order("id", desc=True).limit(1), "load the saved schedule")
    return rows[0] if rows else None


def load_schedule():
    """What the crew runs: the model's days, with the team's saved Schedule-tab edits applied."""
    return ra.apply_saved_schedule(load_model_schedule(), latest_saved_schedule())


def assign_and_save(schedule, workers):
    previous = latest_plan()
    try:
        plan = ra.assign_routes(workers, schedule, previous=previous["plan"] if previous else None)
    except RuntimeError as error:
        raise HTTPException(500, str(error))
    run(database().table(PLANS).insert({"data_version": plan["data_version"], "workers_version": plan["workers_version"],
                                      "plan": plan}), "save the route plan")
    return plan


def stale_reasons(row, schedule, workers):
    if row is None:
        return ["none"]
    reasons = []
    if row["data_version"] != ra.data_version(schedule):
        reasons.append("schedule")
    if row["workers_version"] != ra.workers_version(workers):
        reasons.append("crew")
    return reasons


@router.get("/workers")
def get_workers():
    return {"workers": list_workers()}


@router.post("/workers", status_code=201)
def add_worker(body: WorkerIn):
    rows = run(database().table(WORKERS).insert(body.model_dump()), "add the worker")
    return {"worker": rows[0] if rows else None}


@router.put("/workers/{worker_id}")
def update_worker(worker_id: str, body: WorkerIn):
    data = {**body.model_dump(), "updated_at": datetime.now(timezone.utc).isoformat()}
    rows = run(database().table(WORKERS).update(data).eq("id", worker_id), "save the worker")
    if not rows:
        raise HTTPException(404, "That worker no longer exists.")
    return {"worker": rows[0]}


@router.delete("/workers/{worker_id}")
def remove_worker(worker_id: str):
    rows = run(database().table(WORKERS).delete().eq("id", worker_id), "remove the worker")
    if not rows:
        raise HTTPException(404, "That worker no longer exists.")
    return {"removed": worker_id}


class WorkerImport(WorkerIn):
    id: Optional[str] = Field(default=None, max_length=64)  # an existing worker to update; omitted = add


class CrewImport(BaseModel):
    workers: list[WorkerImport] = Field(default_factory=list, max_length=1000)
    deactivate: list[str] = Field(default_factory=list, max_length=1000)  # existing workers to mark inactive


@router.post("/workers/import")
def import_workers(body: CrewImport):
    """Add and update many workers at once (an uploaded staff list), then re-plan routes once."""
    if not body.workers and not body.deactivate:
        raise HTTPException(422, "Nothing to import.")
    ids = [worker.id for worker in body.workers if worker.id]
    if len(ids) != len(set(ids)) or set(ids) & set(body.deactivate):
        raise HTTPException(422, "A worker cannot appear twice or be updated and deactivated in the same import.")
    existing = {w["id"]: w for w in list_workers()}
    missing = [w.id for w in body.workers if w.id and w.id not in existing] + [i for i in body.deactivate if i not in existing]
    if missing:
        raise HTTPException(409, "Some of these workers were removed since the file was read. Upload it again.")
    now = datetime.now(timezone.utc).isoformat()
    added = updated = deactivated = 0
    for w in body.workers:
        data = w.model_dump(exclude={"id"})
        if w.id:
            run(database().table(WORKERS).update({**data, "updated_at": now}).eq("id", w.id), "save a worker")
            updated += 1
        else:
            run(database().table(WORKERS).insert(data), "add a worker")
            added += 1
    for wid in body.deactivate:
        if existing[wid].get("active", True):
            run(database().table(WORKERS).update({"active": False, "updated_at": now}).eq("id", wid), "update a worker")
            deactivated += 1

    workers = list_workers()
    plan, planning_error = None, None
    if any(w.get("active", True) for w in workers):
        try:
            plan = assign_and_save(load_schedule(), workers)
        except HTTPException as error:
            planning_error = str(error.detail)
    return {"added": added, "updated": updated, "deactivated": deactivated, "workers": workers,
            "plan": plan, "routes": None if plan is None else plan["totals"], "planning_error": planning_error}


@router.get("/routes")
def get_routes():
    """The current plan, and whether it is out of date (new schedule data, or the crew changed since)."""
    schedule = load_schedule()
    row = latest_plan()
    workers = list_workers()
    reasons = stale_reasons(row, schedule, workers)
    plan = copy.deepcopy(row["plan"]) if row else None
    if plan:
        names = {str(w["id"]): w["name"] for w in workers}
        for sheet in plan.get("workers", []):
            sheet["name"] = names.get(sheet["worker_id"], sheet["name"])
        for route in plan.get("routes", []):
            for driver in route["drivers"]:
                driver["name"] = names.get(driver["worker_id"], driver["name"])
        if not any(w.get("active", True) for w in workers):
            plan = None
    return {"plan": plan, "stale": bool(reasons), "reasons": reasons,
            "dataGenerated": schedule.get("generated")}


@router.post("/routes/assign")
def assign():
    """Solve the week's routes for the current crew and schedule, keeping the previous plan's drivers where it can."""
    schedule = load_schedule()
    workers = list_workers()
    if not any(w.get("active", True) for w in workers):
        raise HTTPException(409, "Add at least one active worker before assigning routes.")
    plan = assign_and_save(schedule, workers)
    return {"plan": plan, "stale": False, "reasons": [], "dataGenerated": schedule.get("generated")}
