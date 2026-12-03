"""The team's pickup schedule: days chosen on the Schedule tab, saved for everyone and used to plan crew routes.

There are two seasons: "semester" and "break" (summer and other breaks). Each has its own saved team schedule; the
current season decides which one the crew runs, and which model days (semester or summer) it starts from."""
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from endpoints import crew
from utils import route_assignment as ra

router = APIRouter(prefix="/schedule", tags=["schedule"])
Season = Literal["semester", "break"]
HISTORY_LIMIT = 60


class Assignment(BaseModel):
    key: Optional[str] = Field(default=None, max_length=80)
    account: Optional[str] = Field(default=None, max_length=40)
    stream: Optional[str] = Field(default=None, max_length=40)
    days: list[str] = Field(max_length=7)


class ScheduleIn(BaseModel):
    assignments: list[Assignment] = Field(min_length=1, max_length=5000)
    # which season's schedule this is; the current season when omitted
    season: Optional[Season] = None


class SeasonIn(BaseModel):
    season: Season


def model_days(schedule):
    return {ra.service_key(r): [d for d in str(r.get("recommended_days") or "").split("/") if d in ra.DAYS]
            for r in schedule["schedule"]}


def season_or_current(season: Optional[str]) -> str:
    return season if season in ra.SEASONS else crew.current_season()["season"]


def replan_quietly():
    """Re-plan the routes; a planning failure is reported with the save rather than failing it."""
    try:
        return crew.replan(), None
    except HTTPException as error:
        return None, str(error.detail)


@router.get("")
def get_schedule(season: Optional[Season] = None):
    """A season's saved team schedule (or null: the model's days are in use). The current season by default."""
    season = season_or_current(season)
    saved = crew.latest_saved_schedule(season)
    return {"season": season,
            "saved": None if saved is None else {"saved_at": saved["saved_at"], "assignments": saved["assignments"]}}


@router.get("/season")
def get_season():
    """Which schedule the crew runs now: "semester", or "break" (summer and other breaks), and since when."""
    return crew.current_season()


@router.post("/season")
def set_season(body: SeasonIn):
    """Switch between the semester and break schedules. Re-plans the crew's routes on the new season's days."""
    now = crew.current_season()
    if now["season"] == body.season:
        return {**now, "changed": False, "routes": None, "planning_error": None}
    rows = crew.run(crew.database().table(crew.SEASON).insert({"season": body.season}), "switch the season")
    routes, planning_error = replan_quietly()
    return {"season": body.season, "set_at": (rows[0] if rows else {}).get("set_at"), "changed": True,
            "routes": routes, "planning_error": planning_error}


@router.get("/history")
def schedule_history(season: Optional[Season] = None):
    """Recent saved team schedules for a season, newest first. The pickup review uses these to tell when each
    service's days last changed, so a new schedule is judged on its own data."""
    season = season_or_current(season)
    rows = crew.run(crew.database().table(crew.SCHEDULES).select("*").order("id", desc=True)
                    .limit(HISTORY_LIMIT), "load the schedule history")
    return {"season": season,
            "versions": [{"saved_at": r.get("saved_at"), "assignments": r.get("assignments") or []}
                         for r in rows if (r.get("season") or "semester") == season]}


@router.post("")
def save_schedule(body: ScheduleIn):
    """Save a season's team schedule. If it's the current season, re-plan the crew's routes on it."""
    current = crew.current_season()["season"]
    season = body.season or current
    known = model_days(crew.load_season_model(season))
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
    row = {"assignments": clean, "services": len(clean), "changed_from_model": changed}
    if season != "semester":
        row["season"] = season  # the column only needs to exist once break schedules are saved
    rows = crew.run(crew.database().table(crew.SCHEDULES).insert(row), "save the schedule")
    saved = rows[0] if rows else {"saved_at": None, "assignments": clean}

    routes, planning_error = replan_quietly() if season == current else (None, None)
    return {"season": season, "saved": {"saved_at": saved.get("saved_at"), "assignments": clean},
            "services": len(clean), "changed_from_model": changed, "not_in_data": unknown,
            "routes": routes, "planning_error": planning_error}
