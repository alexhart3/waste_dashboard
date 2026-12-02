"""Write frontend/public/pickup/crew-demo.json: a sample crew and its OR-Tools route plan, for demo mode.

Run after pickup-data.json changes (waste-optimization's src/update_dashboard.py does this for you):
    backend/.venv/Scripts/python backend/scripts/make_crew_demo.py
"""
import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from utils.route_assignment import assign_routes, load_schedule  # noqa: E402

PUBLIC = BACKEND.parent / "frontend" / "public" / "pickup"
WEEK = ["MON", "TUE", "WED", "THU", "FRI"]
SAMPLE_CREW = [
    {"id": "demo-ana", "name": "Ana (sample)", "employee_id": None, "streams": ["Landfill"], "days": WEEK, "max_lifts_per_shift": 40, "overtime_lifts": 10, "active": True},
    {"id": "demo-bob", "name": "Bob (sample)", "employee_id": None, "streams": ["Landfill", "Recycling", "Compost"], "days": WEEK, "max_lifts_per_shift": 35, "overtime_lifts": 10, "active": True},
    {"id": "demo-jordan", "name": "Jordan (sample)", "employee_id": None, "streams": ["Landfill", "Compost"], "days": WEEK + ["SAT"], "max_lifts_per_shift": 40, "overtime_lifts": 10, "active": True},
    {"id": "demo-luis", "name": "Luis (sample)", "employee_id": None, "streams": ["Landfill", "Recycling"], "days": WEEK, "max_lifts_per_shift": 40, "overtime_lifts": 10, "active": True},
    {"id": "demo-mei", "name": "Mei (sample)", "employee_id": None, "streams": ["Recycling", "Compost"], "days": WEEK, "max_lifts_per_shift": 40, "overtime_lifts": 10, "active": True},
]


def main(previous_path: Path = PUBLIC / "crew-demo.json"):
    schedule = load_schedule(PUBLIC / "pickup-data.json")
    previous = None
    if previous_path.exists():
        try:
            previous = json.loads(previous_path.read_text(encoding="utf-8")).get("plan")
        except (ValueError, OSError):
            previous = None
    plan = assign_routes(SAMPLE_CREW, schedule, previous=previous)
    # Short-staffed example: two people out. Routes grow (overtime, two trucks a day) to cover the stops.
    out = {"demo-jordan", "demo-luis", "demo-mei"}
    short_crew = [{**w, "active": w["id"] not in out} for w in SAMPLE_CREW]
    short_plan = assign_routes(short_crew, schedule, previous=plan)
    short = {"label": "Short-staffed: Jordan, Luis and Mei out", "workers": short_crew, "plan": short_plan}
    (PUBLIC / "crew-demo.json").write_text(json.dumps({"workers": SAMPLE_CREW, "plan": plan, "short": short}, indent=1),
                                           encoding="utf-8")
    for label, p in (("full crew", plan), ("short-staffed", short_plan)):
        t = p["totals"]
        print(f"crew-demo.json, {label}: {t['workers']} workers, {t['shifts']} shifts, {t['lifts']} lifts, "
              f"{t['unstaffed_stops']} unstaffed stops, {t['overtime_lifts']} overtime lifts, {t['two_truck_days']} two-truck days, "
              f"solver {p['solver']['status']} in {p['solver']['seconds']}s")


if __name__ == "__main__":
    main()
