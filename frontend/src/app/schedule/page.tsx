import type { Metadata } from "next";
import ScheduleWorkspace from "@/components/ScheduleWorkspace";

export const metadata: Metadata = {
  title: "Pickup schedule · Waste Collection Dashboard",
  description: "Plan pickup days for every scheduled service, save them for the team and see overflow risk as you change them.",
};

/** Crew/truck capacity in container lifts per day. Set it to the real number. */
const MAX_LIFTS_PER_DAY = 100;

export default function SchedulePage() {
  return <ScheduleWorkspace maxLiftsPerDay={MAX_LIFTS_PER_DAY} />;
}
