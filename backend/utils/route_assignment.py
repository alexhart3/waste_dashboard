"""Assign the week's pickup routes to crew members with Google OR-Tools (CP-SAT).

Pure functions: no database access, so the API, the tests and the data-update script all share them.

A *route* is one truck (waste stream) on one day. Its *stops* come from the recommended schedule in
pickup-data.json: every service picked up that day. Stops at the same building, stream and day are
kept together as one *group*, so one driver empties all of a building's bins of that stream.

The model gives each group to at most one worker, such that
  * the worker is active, works that day and can drive that truck (stream)
  * the worker is on shift for at least MIN_OVERLAP_MIN of the stop's time window (shift_start-shift_end)
  * a worker's stops fit in their hours: for every span of time, the lifts whose windows fall inside it
    take at most MINUTES_PER_LIFT each of the worker's on-shift minutes in that span
  * a worker drives at most MAX_TRUCKS_PER_DAY trucks per day (a second truck only when short-staffed)
  * a worker's lifts that day stay within their max lifts per shift plus their overtime allowance
and minimizes, in order of weight:
  UNSTAFFED_PER_LIFT   container lifts nobody can cover (reported, never hidden)
  SECOND_TRUCK_PENALTY a worker running a second truck the same day
  OVERTIME_PER_LIFT    each lift over a worker's normal max per shift
  SHIFT_COST           each driver-shift used, so a truck is run by as few people as possible
  SHIFT_BALANCE_WEIGHT sum of squared shifts per worker, so shifts are shared out evenly
                       (a new worker takes shifts from whoever has the most)
  MAX_LOAD_WEIGHT      the most lifts any one worker gets in the week
  ROUTE_CHANGE_PENALTY a truck-day whose driver in the previous plan no longer drives it (keeps routes familiar)
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"]
STREAMS = ["Landfill", "Recycling", "Compost"]
# The client data uses Trash/Organics; the dashboard uses Landfill/Compost.
STREAM_NAMES = {"Trash": "Landfill", "Organics": "Compost", "Recycling": "Recycling"}

UNSTAFFED_PER_LIFT = 1000
SHIFT_COST = 40
SHIFT_BALANCE_WEIGHT = 20
MAX_LOAD_WEIGHT = 2
ROUTE_CHANGE_PENALTY = 30
# Short-staffed: routes may grow past the normal limit (overtime) and a driver may run a second truck the same day.
# Both cost far less than leaving stops uncovered, and more than sharing the work out normally.
MAX_TRUCKS_PER_DAY = 2
SECOND_TRUCK_PENALTY = 150
OVERTIME_PER_LIFT = 25
TIME_LIMIT_S = 8  # a good plan in seconds; the last few seconds rarely change more than a few lifts
# Shift hours. A worker without hours set gets the default shift.
DEFAULT_SHIFT = ("05:00", "13:30")
MIN_OVERLAP_MIN = 30   # on shift at least this long inside a stop's window (or the whole window, if shorter)
MINUTES_PER_LIFT = 3   # assumed time per container lift, including the short drive between bins


# ---------------------------------------------------------------- inputs
def load_schedule(path: str | Path) -> dict:
    """The model output exported by waste-optimization (src/export_dashboard.py)."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("schedule"), list):
        raise ValueError(f"{path} has no schedule list")
    return data


def start_minutes(window: str) -> int:
    """'5:30-7:00 AM' -> 330, '1:00-3:00 PM' -> 780. Unknown formats sort last."""
    m = re.match(r"\s*(\d{1,2}):(\d{2})\s*(AM|PM)?(?:\s*-\s*(\d{1,2}):\d{2}\s*(AM|PM)?)?", window or "", re.I)
    if not m:
        return 24 * 60
    h, mins = int(m.group(1)) % 12, int(m.group(2))
    end_h = int(m.group(4)) % 12 if m.group(4) else None
    meridiem = (m.group(3) or "").upper()
    if not meridiem and (m.group(5) or "").upper() == "PM" and (end_h is None or h <= end_h):
        meridiem = "PM"  # '1:00-3:00 PM' starts in the afternoon; '11:00-1:00 PM' starts in the morning
    return (h + (12 if meridiem == "PM" else 0)) * 60 + mins


def window_minutes(window: str) -> tuple[int, int] | None:
    """'5:30-7:00 AM' -> (330, 420); '11:00-1:00 PM' -> (660, 780). None when the window has no clear times."""
    m = re.match(r"\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*-\s*(\d{1,2}):(\d{2})\s*(AM|PM)?", window or "", re.I)
    if not m:
        return None
    start = start_minutes(window)
    end_h, end_m = int(m.group(4)) % 12, int(m.group(5))
    end_mer = (m.group(6) or m.group(3) or "").upper()
    end = (end_h + (12 if end_mer == "PM" else 0)) * 60 + end_m
    if end <= start:
        end += 12 * 60 if end + 12 * 60 > start else 24 * 60
    return start, end


def clock_minutes(value: str | None, fallback: str) -> int:
    """'05:30' or '5:30' -> 330."""
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", str(value or fallback))
    if not m:
        m = re.fullmatch(r"(\d{1,2}):(\d{2})", fallback)
    return int(m.group(1)) * 60 + int(m.group(2))


def clock_text(minutes: int) -> str:
    """330 -> '5:30 AM'."""
    h, mins = divmod(minutes % (24 * 60), 60)
    return f"{(h % 12) or 12}:{mins:02d} {'AM' if h < 12 else 'PM'}"


def overlap(a: tuple[int, int], b: tuple[int, int]) -> int:
    return max(0, min(a[1], b[1]) - max(a[0], b[0]))


def can_cover(shift: tuple[int, int], window: tuple[int, int] | None) -> bool:
    """On shift long enough inside the stop's window. Stops without clear times fit any shift."""
    if window is None:
        return True
    return overlap(shift, window) >= min(MIN_OVERLAP_MIN, window[1] - window[0])


def build_groups(schedule: dict) -> list[dict]:
    """One group per (day, stream, building): the stops one driver handles together."""
    groups: dict[tuple, dict] = {}
    for r in schedule["schedule"]:
        stream = STREAM_NAMES.get(r["stream"], r["stream"])
        for day in [d for d in str(r.get("recommended_days") or "").split("/") if d in DAYS]:
            gid = f"{day}|{stream}|{r['location']}"
            g = groups.setdefault(gid, {
                "id": gid, "day": day, "stream": stream, "location": r["location"], "category": r.get("category", ""),
                "time_window": r.get("time_window", ""), "start": start_minutes(r.get("time_window", "")),
                "window": window_minutes(r.get("time_window", "")), "lifts": 0, "stops": [],
            })
            g["lifts"] += int(round(r.get("containers") or 0))
            g["start"] = min(g["start"], start_minutes(r.get("time_window", "")))
            w = window_minutes(r.get("time_window", ""))
            if g["window"] is not None and w is not None:
                g["window"] = (min(g["window"][0], w[0]), max(g["window"][1], w[1]))
            else:
                g["window"] = None  # any stop without clear times: the whole group fits any shift
            g["stops"].append({"account": str(r["account"]), "containers": r.get("containers"), "size": r.get("size", ""),
                               "time_window": r.get("time_window", "")})
            if r.get("oncall"):
                g.setdefault("oncall", []).append(r["oncall"])
    return sorted(groups.values(), key=lambda g: (DAYS.index(g["day"]), STREAMS.index(g["stream"]) if g["stream"] in STREAMS else 9,
                                                  g["start"], g["location"]))


SEASONS = ("semester", "break")


def for_season(schedule: dict, season: str) -> dict:
    """The model's schedule for a season. "break" (summer and other breaks) uses the model's summer days, with the
    semester days kept as `semester_days`; "semester" is the schedule as exported."""
    if season != "break":
        return {**schedule, "season": "semester"}
    rows = [{**r, "semester_days": r.get("recommended_days"),
             "recommended_days": r.get("summer_days") or r.get("recommended_days"),
             "pickups_per_week": r.get("summer_pickups_per_week", r.get("pickups_per_week"))}
            for r in schedule["schedule"]]
    return {**schedule, "schedule": rows, "season": "break"}


def service_key(r: dict) -> str:
    return r.get("key") or f"{r['account']}-{r['stream']}"


def apply_saved_schedule(schedule: dict, saved: dict | None) -> dict:
    """The schedule the crew should run: the model's recommended days, replaced by the team's saved days where
    a service has them (matched on account + waste stream, so saved edits survive new data). Returns a copy with
    `saved_schedule` describing what was applied."""
    if not saved or not saved.get("assignments"):
        return {**schedule, "saved_schedule": None}
    days_by_key = {}
    for a in saved["assignments"]:
        key = a.get("key") or (f"{a['account']}-{a['stream']}" if a.get("account") and a.get("stream") else None)
        if key and isinstance(a.get("days"), list):
            days_by_key[key] = [d for d in DAYS if d in {str(x).upper() for x in a["days"]}]
    rows, changed, matched = [], 0, 0
    for r in schedule["schedule"]:
        days = days_by_key.get(service_key(r))
        if days is None:
            rows.append(r)
            continue
        matched += 1
        new = "/".join(days)
        if new != (r.get("recommended_days") or ""):
            changed += 1
        rows.append({**r, "recommended_days": new, "model_days": r.get("recommended_days")})
    return {**schedule, "schedule": rows,
            "saved_schedule": {"saved_at": saved.get("saved_at"), "services": matched, "changed_from_model": changed,
                               "not_matched": len(days_by_key) - matched}}


ONCALL_DAYS_AHEAD = 6   # requests for today through the next 6 days go on this week's routes
ONCALL_FALLBACK_WINDOW = "7:00-9:00 AM"


def add_oncall_requests(schedule: dict, requests: list[dict], today) -> dict:
    """The schedule plus this week's open on-call requests (roll-offs, event bins) as one-off stops on their day.
    Each becomes a row like a scheduled service, marked `oncall`, at its location type's usual time window."""
    services = {s.get("key") or f"{s['account']}-{s['stream']}": s for s in schedule.get("oncall") or []}
    windows = {w.get("category"): w.get("time_window") for w in schedule.get("time_windows") or []}
    rows, skipped = [], []
    for req in requests:
        if req.get("status") != "requested":
            continue
        service = services.get(req.get("service_key"))
        try:
            when = req["requested_for"] if hasattr(req["requested_for"], "weekday") else \
                datetime.fromisoformat(str(req["requested_for"])[:10]).date()
        except (KeyError, ValueError):
            continue
        ahead = (when - today).days
        if service is None or not 0 <= ahead <= ONCALL_DAYS_AHEAD:
            continue
        if when.weekday() > 5:
            skipped.append(req.get("id"))  # Sunday: no routes that day
            continue
        rows.append({
            "account": service["account"], "key": f"oncall-{req['id']}", "location": service["location"],
            "category": service.get("category", ""), "stream": service["stream"],
            "containers": service.get("containers") or 1, "size": service.get("size", ""),
            "recommended_days": DAYS[when.weekday()],
            "time_window": windows.get(service.get("category")) or ONCALL_FALLBACK_WINDOW,
            "oncall": {"id": req["id"], "date": when.isoformat(), "note": req.get("note") or "", "type": service.get("type", "")},
        })
    return {**schedule, "schedule": schedule["schedule"] + rows,
            "oncall_requests": {"on_routes": len(rows), "sunday_skipped": skipped}}


def clean_worker(w: dict) -> dict:
    return {
        "id": str(w["id"]), "name": str(w.get("name") or "").strip(),
        "employee_id": (str(w["employee_id"]).strip() or None) if w.get("employee_id") else None,
        "streams": [s for s in STREAMS if s in (w.get("streams") or [])],
        "days": [d for d in DAYS if d in (w.get("days") or [])],
        "max_lifts_per_shift": max(1, int(w.get("max_lifts_per_shift") or 1)),
        "overtime_lifts": max(0, int(w.get("overtime_lifts") or 0)),
        "shift_start": clock_text(clock_minutes(w.get("shift_start"), DEFAULT_SHIFT[0])),
        "shift_end": clock_text(clock_minutes(w.get("shift_end"), DEFAULT_SHIFT[1])),
        "shift": _shift_of(w),
        "active": bool(w.get("active", True)),
    }


def _shift_of(w: dict) -> tuple[int, int]:
    start = clock_minutes(w.get("shift_start"), DEFAULT_SHIFT[0])
    end = clock_minutes(w.get("shift_end"), DEFAULT_SHIFT[1])
    return (start, end if end > start else end + 24 * 60)  # an overnight shift ends the next morning


def _digest(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()[:16]


def data_version(schedule: dict) -> str:
    """Changes whenever the recommended days or containers change, i.e. when new data is exported."""
    return _digest([schedule.get("season", "semester")] + sorted(
        (service_key(r), r.get("recommended_days"), r.get("containers"), r.get("time_window"), r.get("location"),
         r.get("stream"), r.get("category"), r.get("size")) for r in schedule["schedule"]))


def workers_version(workers: list[dict]) -> str:
    keep = ("id", "streams", "days", "max_lifts_per_shift", "overtime_lifts", "shift_start", "shift_end", "active")
    return _digest(sorted(([w[k] for k in keep] for w in map(clean_worker, workers)), key=lambda x: x[0]))


# ---------------------------------------------------------------- solver
def _on_shift(w: dict, g: dict) -> int:
    """Minutes the worker is on shift inside the stop's window (a whole shift for stops without clear times)."""
    return overlap(w["shift"], g["window"]) if g["window"] is not None else w["shift"][1] - w["shift"][0]


def unstaffed_reason(g: dict, crew: list[dict]) -> str:
    """Why nobody could take a stop, for the route page."""
    day_name = {"MON": "Monday", "TUE": "Tuesday", "WED": "Wednesday", "THU": "Thursday", "FRI": "Friday", "SAT": "Saturday"}[g["day"]]
    able = [w for w in crew if g["day"] in w["days"] and g["stream"] in w["streams"]]
    if not able:
        return f"Nobody who drives the {g['stream'].lower()} truck works {day_name}."
    on_shift = [w for w in able if can_cover(w["shift"], g["window"])]
    if not on_shift:
        return f"Nobody who drives it on {day_name} is on shift during {g['time_window']}."
    return "Everyone on shift then already has a full route (lifts or time)."


def assign_routes(workers: list[dict], schedule: dict, previous: dict | None = None,
                  time_limit_s: float = TIME_LIMIT_S) -> dict:
    """Returns a plan (plain JSON-able dict). `previous` is an earlier plan, used to keep drivers on familiar stops."""
    from ortools.sat.python import cp_model

    crew = [w for w in map(clean_worker, workers) if w["active"]]
    groups = build_groups(schedule)
    prev_drivers = defaultdict(set)  # (day, stream) -> worker ids that drove it in the previous plan
    for route in (previous or {}).get("routes", []):
        for drv in route.get("drivers", []):
            prev_drivers[route["day"], route["stream"]].add(drv["worker_id"])

    m = cp_model.CpModel()
    x: dict[tuple[str, str], cp_model.IntVar] = {}
    unstaffed = {}
    shift: dict[tuple[str, str, str], cp_model.IntVar] = {}
    second_trucks = []
    for w in crew:
        for d in w["days"]:
            day_shifts = []
            for s in w["streams"]:
                shift[w["id"], d, s] = m.new_bool_var(f"shift_{w['id']}_{d}_{s}")
                day_shifts.append(shift[w["id"], d, s])
            m.add(sum(day_shifts) <= MAX_TRUCKS_PER_DAY)
            if len(day_shifts) > 1:
                extra = m.new_int_var(0, MAX_TRUCKS_PER_DAY - 1, f"extra_{w['id']}_{d}")
                m.add(extra >= sum(day_shifts) - 1)
                second_trucks.append(extra)

    limit = {w["id"]: w["max_lifts_per_shift"] + w["overtime_lifts"] for w in crew}
    for g in groups:
        options = []
        for w in crew:
            if ((w["id"], g["day"], g["stream"]) in shift and g["lifts"] <= limit[w["id"]]
                    and can_cover(w["shift"], g["window"]) and g["lifts"] * MINUTES_PER_LIFT <= _on_shift(w, g)):
                v = m.new_bool_var(f"x_{g['id']}_{w['id']}")
                x[g["id"], w["id"]] = v
                m.add_implication(v, shift[w["id"], g["day"], g["stream"]])
                options.append(v)
        unstaffed[g["id"]] = m.new_bool_var(f"u_{g['id']}")
        m.add_exactly_one(options + [unstaffed[g["id"]]])

    # a shift (one truck, one day) is only used if it has stops
    by_day_stream = defaultdict(list)
    by_day = defaultdict(list)
    for g in groups:
        by_day_stream[g["day"], g["stream"]].append(g)
        by_day[g["day"]].append(g)
    for (wid, d, s), sv in shift.items():
        mine = [x[g["id"], wid] for g in by_day_stream.get((d, s), []) if (g["id"], wid) in x]
        if mine:
            m.add(sum(mine) >= 1).only_enforce_if(sv)
        else:
            m.add(sv == 0)

    # a worker's lifts that day, across trucks: normal max plus overtime allowance; lifts over the normal max are overtime
    overtime: dict[tuple[str, str], cp_model.IntVar] = {}
    for w in crew:
        for d in w["days"]:
            terms = [g["lifts"] * x[g["id"], w["id"]] for g in by_day.get(d, []) if (g["id"], w["id"]) in x]
            if not terms:
                continue
            m.add(sum(terms) <= limit[w["id"]])
            if w["overtime_lifts"]:
                ot = m.new_int_var(0, w["overtime_lifts"], f"ot_{w['id']}_{d}")
                m.add(ot >= sum(terms) - w["max_lifts_per_shift"])
                overtime[w["id"], d] = ot

    # a worker's stops fit in their hours: for every span [a, b] between window starts and ends, the lifts of
    # their stops whose windows lie inside it need at most their on-shift minutes in that span. (For work that can
    # be done in any order within its window, this check on every span is exactly what makes a timetable possible.)
    for w in crew:
        for d in w["days"]:
            mine = [g for g in by_day.get(d, []) if (g["id"], w["id"]) in x and g["window"] is not None]
            starts = sorted({g["window"][0] for g in mine})
            ends = sorted({g["window"][1] for g in mine})
            for a in starts:
                for b in ends:
                    inside = [g for g in mine if a <= g["window"][0] and g["window"][1] <= b]
                    if b <= a or len(inside) < 2:
                        continue  # one stop alone was already checked when it was offered to the worker
                    m.add(sum(g["lifts"] * MINUTES_PER_LIFT * x[g["id"], w["id"]] for g in inside)
                          <= overlap(w["shift"], (a, b)))

    total_lifts = sum(g["lifts"] for g in groups) + 1
    max_load = m.new_int_var(0, total_lifts, "max_load")
    shift_squares = []
    for w in crew:
        m.add(max_load >= sum(g["lifts"] * x[g["id"], w["id"]] for g in groups if (g["id"], w["id"]) in x))
        n = m.new_int_var(0, len(DAYS) * MAX_TRUCKS_PER_DAY, f"n_{w['id']}")
        m.add(n == sum(v for (wid, _, _), v in shift.items() if wid == w["id"]))
        sq = m.new_int_var(0, (len(DAYS) * MAX_TRUCKS_PER_DAY) ** 2, f"sq_{w['id']}")
        m.add_multiplication_equality(sq, [n, n])
        shift_squares.append(sq)

    # a truck-day loses its previous driver: penalize, so routes stay familiar unless there is a reason to move them
    change_terms = []
    for (d, s), wids in prev_drivers.items():
        keep = [shift[wid, d, s] for wid in wids if (wid, d, s) in shift]
        if (d, s) in by_day_stream:
            lost = m.new_bool_var(f"lost_{d}_{s}")
            if keep:
                m.add_bool_or(keep).only_enforce_if(lost.Not())
            else:
                m.add(lost == 1)
            change_terms.append(lost)

    m.minimize(UNSTAFFED_PER_LIFT * sum(g["lifts"] * unstaffed[g["id"]] for g in groups)
               + SECOND_TRUCK_PENALTY * sum(second_trucks) + OVERTIME_PER_LIFT * sum(overtime.values())
               + SHIFT_COST * sum(shift.values())
               + SHIFT_BALANCE_WEIGHT * sum(shift_squares) + MAX_LOAD_WEIGHT * max_load
               + ROUTE_CHANGE_PENALTY * sum(change_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_s
    solver.parameters.num_workers = 8
    solver.parameters.random_seed = 7
    status = solver.solve(m)
    status_name = solver.status_name(status)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise RuntimeError(f"Route assignment found no solution ({status_name}).")

    # ---------------------------------------------------------------- read the answer
    names = {w["id"]: w["name"] for w in crew}
    hours = {w["id"]: (w["shift_start"], w["shift_end"]) for w in crew}
    routes = []
    for d in DAYS:
        for s in STREAMS:
            gs = by_day_stream.get((d, s), [])
            if not gs:
                continue
            drivers = defaultdict(list)
            missing = []
            for g in gs:
                who = next((wid for (gid, wid), v in x.items() if gid == g["id"] and solver.boolean_value(v)), None)
                (drivers[who] if who else missing).append(g)
            routes.append({
                "day": d, "stream": s,
                "lifts": sum(g["lifts"] for g in gs),
                "drivers": [{"worker_id": wid, "name": names[wid], "lifts": sum(g["lifts"] for g in gl), "groups": _ordered(gl),
                             "shift_start": hours[wid][0], "shift_end": hours[wid][1]}
                            for wid, gl in sorted(drivers.items(), key=lambda kv: names[kv[0]].lower())],
                "unstaffed": [{**o, "reason": unstaffed_reason(next(g for g in missing if g["id"] == o["id"]), crew)}
                              for o in _ordered(missing)],
            })

    # per worker per day: total lifts across trucks, overtime, number of trucks
    day_lifts, day_trucks = defaultdict(int), defaultdict(int)
    for r in routes:
        for drv in r["drivers"]:
            day_lifts[drv["worker_id"], r["day"]] += drv["lifts"]
            day_trucks[drv["worker_id"], r["day"]] += 1
    caps = {w["id"]: w["max_lifts_per_shift"] for w in crew}
    day_ot = {k: max(0, v - caps[k[0]]) for k, v in day_lifts.items()}
    for r in routes:
        for drv in r["drivers"]:
            k = (drv["worker_id"], r["day"])
            drv.update(day_lifts=day_lifts[k], day_overtime=day_ot[k], trucks_that_day=day_trucks[k])

    sheets = []
    for w in sorted(crew, key=lambda w: w["name"].lower()):
        shifts = [{"day": r["day"], "stream": r["stream"], "lifts": drv["lifts"], "groups": drv["groups"],
                   "day_lifts": drv["day_lifts"], "day_overtime": drv["day_overtime"], "trucks_that_day": drv["trucks_that_day"]}
                  for r in routes for drv in r["drivers"] if drv["worker_id"] == w["id"]]
        sheets.append({"worker_id": w["id"], "name": w["name"], "max_lifts_per_shift": w["max_lifts_per_shift"],
                       "shift_start": w["shift_start"], "shift_end": w["shift_end"],
                       "overtime_allowance": w["overtime_lifts"],
                       "shifts": shifts, "lifts": sum(sh["lifts"] for sh in shifts),
                       "overtime_lifts": sum(v for (wid, _), v in day_ot.items() if wid == w["id"]),
                       "two_truck_days": sum(1 for (wid, _), n in day_trucks.items() if wid == w["id"] and n > 1)})

    moved = sum(1 for v in change_terms if solver.boolean_value(v))
    missing_groups = [g for r in routes for g in r["unstaffed"]]
    return {
        "created_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "data_generated": schedule.get("generated"),
        "saved_schedule": schedule.get("saved_schedule"),
        "season": schedule.get("season", "semester"),
        "oncall_requests": schedule.get("oncall_requests"),
        "data_version": data_version(schedule),
        "workers_version": workers_version(workers),
        "solver": {"name": "OR-Tools CP-SAT", "status": status_name, "seconds": round(solver.wall_time, 2),
                   "objective": solver.objective_value},
        "totals": {
            "lifts": sum(g["lifts"] for g in groups), "stops": len(groups), "workers": len(crew),
            "shifts": sum(len(sh["shifts"]) for sh in sheets),
            "unstaffed_stops": len(missing_groups), "unstaffed_lifts": sum(g["lifts"] for g in missing_groups),
            "routes_with_new_driver": moved if previous else None,
            "overtime_lifts": sum(day_ot.values()),
            "workers_on_overtime": len({wid for (wid, _), v in day_ot.items() if v > 0}),
            "two_truck_days": sum(1 for n in day_trucks.values() if n > 1),
        },
        "routes": routes,
        "workers": sheets,
    }


def _ordered(groups: list[dict]) -> list[dict]:
    """Stop order within a driver's route: earliest time window first, then building name.
    The data has no addresses, so this is not a driving-distance order."""
    return [{**{k: g[k] for k in ("id", "location", "category", "time_window", "lifts", "stops")},
             **({"oncall": g["oncall"]} if g.get("oncall") else {})}
            for g in sorted(groups, key=lambda g: (g["start"], g["location"]))]
