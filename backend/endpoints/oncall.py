"""On-call pickups: roll-offs and event/temporary bins that aren't on a fixed day. Someone requests a pickup for a
date; requests for this week go onto that day's routes (OR-Tools gives them to a driver like any other stop) and are
tracked requested -> done (or cancelled)."""
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from endpoints import crew
from utils import route_assignment as ra

router = APIRouter(prefix="/oncall", tags=["oncall"])
HISTORY_DAYS = 90  # requests shown, and used to spot services requested so often they belong on the schedule


class RequestIn(BaseModel):
    service_key: str = Field(min_length=1, max_length=80)
    requested_for: date
    note: Optional[str] = Field(default=None, max_length=300)
    # roll-offs: how full it is when called in (optional)
    fill_percent: Optional[int] = Field(default=None, ge=0, le=100)


class EventIn(BaseModel):
    """An event (game, festival, move-in...): its bins get picked up the morning after."""
    name: str = Field(min_length=1, max_length=120)
    event_date: date
    # when to pick up; the day after the event when omitted (Monday if that's a Sunday)
    pickup_date: Optional[date] = None
    service_keys: list[str] = Field(min_length=1, max_length=60)
    note: Optional[str] = Field(default=None, max_length=300)


def day_after(d: date) -> date:
    """The morning after an event; Monday when that's a Sunday (no routes on Sundays)."""
    nxt = d + timedelta(days=1)
    return nxt + timedelta(days=1) if nxt.weekday() == 6 else nxt


class StatusIn(BaseModel):
    status: Literal["requested", "done", "cancelled"]


def services():
    return crew.load_model_schedule().get("oncall") or []


def service_key(s):
    return s.get("key") or f"{s['account']}-{s['stream']}"


@router.get("")
def list_requests():
    """The on-call services and recent requests (newest date first)."""
    since = (crew.today() - timedelta(days=HISTORY_DAYS)).isoformat()
    rows = crew.run(crew.database().table(crew.ONCALL).select("*").gte("requested_for", since)
                    .order("requested_for", desc=True), "load on-call requests")
    return {"today": crew.today().isoformat(), "days_ahead": ra.ONCALL_DAYS_AHEAD,
            "services": [{**s, "key": service_key(s)} for s in services()], "requests": rows}


@router.post("/requests", status_code=201)
def add_request(body: RequestIn):
    """Request a pickup. If it's for this week, the routes are re-planned with it."""
    known = {service_key(s): s for s in services()}
    service = known.get(body.service_key)
    if service is None:
        raise HTTPException(422, "That isn't an on-call service in the current schedule data.")
    today = crew.today()
    if body.requested_for < today:
        raise HTTPException(422, "Pick today or a later date.")
    if body.requested_for.weekday() == 6:
        raise HTTPException(422, "There are no routes on Sundays. Pick Monday–Saturday.")
    rows = crew.run(crew.database().table(crew.ONCALL).insert({
        "service_key": body.service_key, "location": service["location"], "stream": service["stream"],
        "requested_for": body.requested_for.isoformat(), "note": (body.note or "").strip() or None,
        "fill_percent": body.fill_percent, "status": "requested",
    }), "save the request")
    this_week = (body.requested_for - today).days <= ra.ONCALL_DAYS_AHEAD
    return {"request": rows[0] if rows else None, "on_routes": this_week,
            "routes": crew.replan() if this_week else None}


@router.post("/events", status_code=201)
def add_event(body: EventIn):
    """Add an event: one pickup request per chosen bin, for the morning after (or the date given), all at once.
    Re-plans the routes once if the pickups are this week."""
    known = {service_key(s): s for s in services()}
    keys = list(dict.fromkeys(body.service_keys))
    unknown = [k for k in keys if k not in known]
    if unknown:
        raise HTTPException(422, f"Not on-call services in the current schedule data: {', '.join(unknown)}.")
    today = crew.today()
    pickup = body.pickup_date or day_after(body.event_date)
    if pickup < today:
        raise HTTPException(422, "The pickup date has passed. Pick today or a later date.")
    if pickup < body.event_date:
        raise HTTPException(422, "The pickup can't be before the event.")
    if pickup.weekday() == 6:
        raise HTTPException(422, "There are no routes on Sundays. Pick Monday–Saturday for the pickup.")
    name = " ".join(body.name.split())
    note = f"After {name}" + (f": {body.note.strip()}" if body.note and body.note.strip() else "")
    rows = []
    for k in keys:
        s = known[k]
        rows += crew.run(crew.database().table(crew.ONCALL).insert({
            "service_key": k, "location": s["location"], "stream": s["stream"],
            "requested_for": pickup.isoformat(), "note": note[:300], "status": "requested",
            "event_name": name, "event_date": body.event_date.isoformat(),
        }), "save the event's pickups")
    this_week = (pickup - today).days <= ra.ONCALL_DAYS_AHEAD
    return {"requests": rows, "pickup_date": pickup.isoformat(), "on_routes": this_week,
            "routes": crew.replan() if this_week else None}


@router.patch("/requests/{request_id}")
def set_status(request_id: str, body: StatusIn):
    """Mark a request done or cancelled (or open it again). Re-plans the routes if it was on this week's."""
    data = {"status": body.status,
            "done_at": datetime.now(timezone.utc).isoformat() if body.status == "done" else None}
    rows = crew.run(crew.database().table(crew.ONCALL).update(data).eq("id", request_id), "update the request")
    if not rows:
        raise HTTPException(404, "That request no longer exists.")
    when = date.fromisoformat(str(rows[0]["requested_for"])[:10])
    this_week = 0 <= (when - crew.today()).days <= ra.ONCALL_DAYS_AHEAD
    return {"request": rows[0], "routes": crew.replan() if this_week else None}
