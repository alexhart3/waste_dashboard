import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from utils.route_assignment import assign_routes, build_groups, data_version, start_minutes, workers_version

WEEK = ["MON", "TUE", "WED", "THU", "FRI"]


def service(account, location, stream, days, containers=1, window="5:00-7:00 AM"):
    return {"account": account, "key": f"{account}-{stream}", "location": location, "category": "Academic",
            "stream": stream, "containers": containers, "size": "4YD", "recommended_days": days, "time_window": window}


def worker(wid, name, streams, days=WEEK, cap=40, active=True, overtime=0):
    return {"id": wid, "name": name, "streams": streams, "days": days, "max_lifts_per_shift": cap, "active": active,
            "overtime_lifts": overtime}


SCHEDULE = {"generated": "2026-12-01", "schedule": [
    service("1", "ALPINE", "Trash", "MON/WED/FRI", 2),
    service("2", "ALPINE", "Recycling", "TUE"),
    service("3", "AMADOR", "Trash", "MON/THU", 3, "6:00-9:00 AM (day after event)"),
    service("4", "AMADOR", "Organics", "TUE/THU"),
    service("5", "BRIGHTON", "Trash", "MON", 1, "5:30-7:00 AM"),
]}


LANDFILL_ONLY = {"generated": "2026-12-01", "schedule": [r for r in SCHEDULE["schedule"] if r["stream"] == "Trash"]}


def shifts(plan):
    return {(sh["day"], sh["stream"]): w["name"] for w in plan["workers"] for sh in w["shifts"]}


class GroupTests(unittest.TestCase):
    def test_groups_split_by_day_stream_building_and_rename_streams(self):
        groups = build_groups(SCHEDULE)
        ids = {g["id"] for g in groups}
        self.assertIn("MON|Landfill|ALPINE", ids)
        self.assertIn("TUE|Compost|AMADOR", ids)
        self.assertEqual(sum(g["lifts"] for g in groups), 2 * 3 + 1 + 3 * 2 + 2 + 1)

    def test_start_minutes_reads_the_window_start(self):
        self.assertEqual(start_minutes("5:30-7:00 AM"), 330)
        self.assertEqual(start_minutes("1:00-3:00 PM"), 13 * 60)
        self.assertEqual(start_minutes("6:00-9:00 AM (day after event)"), 360)
        self.assertEqual(start_minutes("on call"), 24 * 60)

    def test_versions_change_with_the_data_and_the_crew(self):
        changed = {**SCHEDULE, "schedule": [*SCHEDULE["schedule"][:-1], service("5", "BRIGHTON", "Trash", "TUE")]}
        self.assertNotEqual(data_version(SCHEDULE), data_version(changed))
        crew = [worker("a", "Ana", ["Landfill"])]
        self.assertEqual(workers_version(crew), workers_version([{**crew[0], "name": "Ana Renamed"}]))
        self.assertNotEqual(workers_version(crew), workers_version([{**crew[0], "days": ["MON"]}]))
        self.assertNotEqual(workers_version(crew), workers_version([{**crew[0], "overtime_lifts": 5}]))

    def test_location_changes_invalidate_routes_but_row_order_does_not(self):
        changed = {**SCHEDULE, "schedule": [{**row, "location": "NEW BUILDING"} for row in SCHEDULE["schedule"]]}
        self.assertNotEqual(data_version(SCHEDULE), data_version(changed))
        self.assertEqual(data_version(SCHEDULE), data_version({**SCHEDULE, "schedule": list(reversed(SCHEDULE["schedule"]))}))


class AssignTests(unittest.TestCase):
    def test_every_stop_is_covered_by_a_qualified_available_worker(self):
        crew = [worker("a", "Ana", ["Landfill"]), worker("m", "Mei", ["Recycling"]), worker("j", "Jo", ["Compost"])]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)
        for (day, stream), name in shifts(plan).items():
            self.assertEqual(name, {"Landfill": "Ana", "Recycling": "Mei", "Compost": "Jo"}[stream])

    def test_short_staffed_driver_runs_a_second_truck(self):
        # Tuesday has a Recycling and a Compost stop; Mei is the only one who drives either, so she runs both.
        crew = [worker("a", "Ana", ["Landfill"]), worker("m", "Mei", ["Recycling", "Compost"])]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)
        mei = next(w for w in plan["workers"] if w["name"] == "Mei")
        self.assertEqual(sorted(sh["stream"] for sh in mei["shifts"] if sh["day"] == "TUE"), ["Compost", "Recycling"])
        self.assertEqual(mei["two_truck_days"], 1)
        self.assertEqual(plan["totals"]["two_truck_days"], 1)

    def test_no_more_than_two_trucks_a_day(self):
        three_trucks = {"generated": "x", "schedule": [service("1", "A", "Trash", "MON"), service("2", "B", "Recycling", "MON"),
                                                       service("3", "C", "Organics", "MON")]}
        plan = assign_routes([worker("a", "Ana", ["Landfill", "Recycling", "Compost"])], three_trucks, time_limit_s=5)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 1)

    def test_overtime_covers_stops_that_would_otherwise_be_missed(self):
        # Monday Landfill is 2 + 3 + 1 = 6 lifts; Ana's normal max is 5.
        no_ot = assign_routes([worker("a", "Ana", ["Landfill"], cap=5)], LANDFILL_ONLY, time_limit_s=5)
        self.assertGreater(no_ot["totals"]["unstaffed_lifts"], 0)
        with_ot = assign_routes([worker("a", "Ana", ["Landfill"], cap=5, overtime=2)], LANDFILL_ONLY, time_limit_s=5)
        self.assertEqual(with_ot["totals"]["unstaffed_stops"], 0)
        self.assertEqual(with_ot["totals"]["overtime_lifts"], 1)
        monday = next(sh for sh in with_ot["workers"][0]["shifts"] if sh["day"] == "MON")
        self.assertEqual((monday["day_lifts"], monday["day_overtime"]), (6, 1))

    def test_overtime_only_when_needed(self):
        crew = [worker("a", "Ana", ["Landfill"], cap=5, overtime=10), worker("b", "Bob", ["Landfill"], cap=5, overtime=10)]
        plan = assign_routes(crew, LANDFILL_ONLY, time_limit_s=5)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)
        # Monday's 6 lifts could go to one person on overtime or be split; one person with 1 lift of overtime is cheaper
        # than sending a second driver out for a single bin, and nothing else needs overtime.
        self.assertLessEqual(plan["totals"]["overtime_lifts"], 1)

    def test_one_truck_per_day_when_there_are_enough_people(self):
        crew = [worker("a", "Ana", ["Landfill", "Recycling", "Compost"]), worker("b", "Bob", ["Landfill", "Recycling", "Compost"])]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        for w in plan["workers"]:
            days = [sh["day"] for sh in w["shifts"]]
            self.assertEqual(len(days), len(set(days)), w)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)  # TUE and THU need two trucks: both work

    def test_stops_nobody_can_cover_are_reported_not_dropped(self):
        crew = [worker("a", "Ana", ["Landfill"], days=["MON"])]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        missing = {g["id"] for r in plan["routes"] for g in r["unstaffed"]}
        self.assertIn("WED|Landfill|ALPINE", missing)
        self.assertIn("TUE|Recycling|ALPINE", missing)
        self.assertNotIn("MON|Landfill|ALPINE", missing)
        self.assertEqual(plan["totals"]["unstaffed_lifts"], sum(g["lifts"] for r in plan["routes"] for g in r["unstaffed"]))

    def test_shift_capacity_splits_a_busy_truck_between_drivers(self):
        crew = [worker("a", "Ana", ["Landfill"], cap=3), worker("b", "Bob", ["Landfill"], cap=3)]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        monday = next(r for r in plan["routes"] if r["day"] == "MON" and r["stream"] == "Landfill")
        self.assertEqual(monday["lifts"], 6)
        self.assertEqual(len(monday["drivers"]), 2)
        self.assertTrue(all(d["lifts"] <= 3 for d in monday["drivers"]))

    def test_inactive_workers_get_nothing(self):
        crew = [worker("a", "Ana", ["Landfill"]), worker("z", "Zed", ["Landfill"], active=False)]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        self.assertNotIn("Zed", {w["name"] for w in plan["workers"]})

    def test_new_worker_takes_shifts_but_most_routes_keep_their_driver(self):
        all_streams = ["Landfill", "Recycling", "Compost"]
        crew = [worker("a", "Ana", all_streams), worker("l", "Luis", all_streams)]
        first = assign_routes(crew, SCHEDULE, time_limit_s=5)
        second = assign_routes([*crew, worker("b", "Bob", all_streams)], SCHEDULE, previous=first, time_limit_s=5)
        bob = next(w for w in second["workers"] if w["name"] == "Bob")
        self.assertGreater(len(bob["shifts"]), 0)
        before, after = shifts(first), shifts(second)
        kept = sum(1 for k in before if after.get(k) == before[k])
        self.assertGreaterEqual(kept, len(before) - len(bob["shifts"]))
        self.assertEqual(second["totals"]["routes_with_new_driver"], len(bob["shifts"]))

    def test_stops_are_ordered_by_time_window(self):
        crew = [worker("a", "Ana", ["Landfill"])]
        plan = assign_routes(crew, SCHEDULE, time_limit_s=5)
        monday = next(r for r in plan["routes"] if r["day"] == "MON" and r["stream"] == "Landfill")
        self.assertEqual([g["location"] for g in monday["drivers"][0]["groups"]], ["ALPINE", "BRIGHTON", "AMADOR"])


if __name__ == "__main__":
    unittest.main()


class ShiftHoursTests(unittest.TestCase):
    """Workers only get stops whose time window falls in their shift, and their stops must fit in their hours."""

    def plan(self, workers, schedule):
        return assign_routes(workers, schedule, time_limit_s=5)

    def day_schedule(self, *rows):
        return {"generated": "2026-12-01", "schedule": list(rows)}

    def test_stops_go_to_whoever_is_on_shift(self):
        schedule = self.day_schedule(service("1", "ALPINE", "Trash", "MON", 2, "5:00-7:00 AM"),
                                     service("2", "MT WHITNEY", "Trash", "MON", 2, "8:00-10:00 AM"))
        early = {**worker("e", "Early", ["Landfill"]), "shift_start": "05:00", "shift_end": "08:00"}
        late = {**worker("l", "Late", ["Landfill"]), "shift_start": "08:00", "shift_end": "16:30"}
        plan = self.plan([early, late], schedule)
        by_stop = {g["location"]: d["name"] for r in plan["routes"] for d in r["drivers"] for g in d["groups"]}
        self.assertEqual(by_stop, {"ALPINE": "Early", "MT WHITNEY": "Late"})
        sheet = next(w for w in plan["workers"] if w["name"] == "Late")
        self.assertEqual((sheet["shift_start"], sheet["shift_end"]), ("8:00 AM", "4:30 PM"))

    def test_nobody_on_shift_is_reported_with_the_reason(self):
        schedule = self.day_schedule(service("2", "MT WHITNEY", "Trash", "MON", 2, "8:00-10:00 AM"))
        early = {**worker("e", "Early", ["Landfill"]), "shift_start": "04:00", "shift_end": "07:45"}
        plan = self.plan([early], schedule)
        missing = plan["routes"][0]["unstaffed"]
        self.assertEqual(len(missing), 1)
        self.assertIn("on shift during 8:00-10:00 AM", missing[0]["reason"])

    def test_a_little_overlap_is_not_enough(self):
        schedule = self.day_schedule(service("1", "ALPINE", "Trash", "MON", 1, "5:00-7:00 AM"))
        starts_late = {**worker("a", "Al", ["Landfill"]), "shift_start": "06:45", "shift_end": "15:00"}  # 15 min of the window
        self.assertEqual(self.plan([starts_late], schedule)["totals"]["unstaffed_stops"], 1)

    def test_too_much_work_in_one_window_is_shared(self):
        # 25 lifts × 3 min = 75 min each; two of them don't fit one driver's 2-hour window
        schedule = self.day_schedule(service("1", "ALPINE", "Trash", "MON", 25, "5:00-7:00 AM"),
                                     service("2", "BRIGHTON", "Trash", "MON", 25, "5:00-7:00 AM"))
        a = {**worker("a", "Al", ["Landfill"], cap=100), "shift_start": "05:00", "shift_end": "13:30"}
        b = {**worker("b", "Bo", ["Landfill"], cap=100), "shift_start": "05:00", "shift_end": "13:30"}
        plan = self.plan([a, b], schedule)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)
        self.assertEqual(len(plan["routes"][0]["drivers"]), 2)
        alone = self.plan([a], schedule)
        self.assertEqual(alone["totals"]["unstaffed_stops"], 1)
        self.assertIn("full route", alone["routes"][0]["unstaffed"][0]["reason"])

    def test_workers_without_hours_get_the_default_shift(self):
        plan = self.plan([worker("a", "Al", ["Landfill"])], LANDFILL_ONLY)
        self.assertEqual(plan["totals"]["unstaffed_stops"], 0)
        self.assertEqual(plan["workers"][0]["shift_start"], "5:00 AM")

    def test_changing_hours_changes_the_crew_version(self):
        a = worker("a", "Al", ["Landfill"])
        self.assertNotEqual(workers_version([a]), workers_version([{**a, "shift_start": "06:00"}]))
