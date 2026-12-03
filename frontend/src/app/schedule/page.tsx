import type { Metadata } from "next";
import ScheduleSeasons from "@/components/ScheduleSeasons";

export const metadata: Metadata = {
  title: "Pickup schedule · Waste Collection Dashboard",
  description: "Plan pickup days for every scheduled service, save them for the team and see overflow risk as you change them.",
};

/** Crew/truck capacity in container lifts per day. Set it to the real number. */
const MAX_LIFTS_PER_DAY = 100;

export default function SchedulePage() {
  return <ScheduleSeasons maxLiftsPerDay={MAX_LIFTS_PER_DAY} />;
}
