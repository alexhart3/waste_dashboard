"""Read the schedule model shared by the dashboard and backend deployment."""
import json

DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"]


def load_schedule(path):
    with open(path, encoding="utf-8") as source:
        data = json.load(source)
    if not isinstance(data, dict) or not isinstance(data.get("schedule"), list):
        raise ValueError("Schedule data must contain a schedule list.")
    return data


def service_key(row):
    return row.get("key") or f"{row['account']}-{row['stream']}"
