"""The team's pickup schedule: days chosen on the Schedule tab, saved for everyone and used to plan crew routes."""
from typing import Optional
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from endpoints import crew
from utils import route_assignment as ra

router = APIRouter(prefix="/schedule", tags=["schedule"])


class Assignment(BaseModel):
    key: Optional[str] = Field(default=None, max_length=80)
    account: Optional[str] = Field(default=None, max_length=40)
    stream: Optional[str] = Field(default=None, max_length=40)
    days: list[str] = Field(max_length=7)


class ScheduleIn(BaseModel):
    assignments: list[Assignment] = Field(min_length=1, max_length=5000)


def model_days(schedule):
    return {ra.service_key(r): [d for d in str(r.get("recommended_days") or "").split("/") if d in ra.DAYS]
            for r in schedule["schedule"]}


@router.get("")
def get_schedule():
    """The saved team schedule (or null: the model's recommended days are in use)."""
    saved = crew.latest_saved_schedule()
    return {"saved": None if saved is None else {"saved_at": saved["saved_at"], "assignments": saved["assignments"]}}


@router.post("")
def save_schedule(body: ScheduleIn):
    """Save the team schedule, then re-plan the crew's routes on it (if there is a crew)."""
    model = crew.load_model_schedule()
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
        bad = days - set(ra.DAYS)
        if bad:
            raise HTTPException(422, f"Unknown day(s) for {key}: {', '.join(sorted(bad))}. Use {', '.join(ra.DAYS)}.")
        clean.append({"key": key, "days": [d for d in ra.DAYS if d in days]})
    if not clean:
        raise HTTPException(422, "None of these services are in the current schedule data.")
    changed = sum(1 for a in clean if a["days"] != known[a["key"]])
    rows = crew.run(crew.database().table(crew.SCHEDULES).insert({"assignments": clean, "services": len(clean),
                                                          "changed_from_model": changed}), "save the schedule")
    saved = rows[0] if rows else {"saved_at": None, "assignments": clean}

    workers = crew.list_workers()
    plan, planning_error = None, None
    if any(w.get("active", True) for w in workers):
        try:
            plan = crew.assign_and_save(ra.apply_saved_schedule(model, saved), workers)
        except HTTPException as error:
            planning_error = str(error.detail)
    return {"saved": {"saved_at": saved.get("saved_at"), "assignments": clean},
            "services": len(clean), "changed_from_model": changed, "not_in_data": unknown,
            "routes": None if plan is None else plan["totals"], "planning_error": planning_error}
