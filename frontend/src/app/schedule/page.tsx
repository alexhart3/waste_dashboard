import type { Metadata } from "next";
import ScheduleWorkspace from "@/components/ScheduleWorkspace";

export const metadata: Metadata = {
  title: "Pickup schedule · Waste Collection Dashboard",
  description: "Plan pickup days for every scheduled service, save them for the team and see overflow risk as you change them.",
};

export default function SchedulePage() {
  return <ScheduleWorkspace />;
}
