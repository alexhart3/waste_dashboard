import type { Metadata } from "next";
import CrewManager from "@/components/CrewManager";

export const metadata: Metadata = {
  title: "Crew & routes · Waste Collection Dashboard",
  description: "Add crew members and see which truck each one drives each day, assigned by OR-Tools from the pickup schedule.",
};

export default function CrewPage() {
  return <CrewManager />;
}
