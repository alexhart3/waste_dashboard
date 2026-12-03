"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

/** Files served from frontend/public/pickup/ */
const SCRIPT_SRC = "/pickup/sac-pickup-schedule.js";
const DATA_SRC = "/pickup/pickup-data.json";

/** The client data uses Trash/Organics; this dashboard uses Landfill/Compost. */
const STREAM_LABELS = "Trash=Landfill,Organics=Compost";

/** Map the widget's colors and fonts onto this dashboard's tokens in globals.css (light + dark). */
const THEME = {
  "--sps-font": "var(--sans)",
  "--sps-font-display": "var(--sans)",
  "--sps-display-weight": "800",
  "--sps-bg": "var(--surface)",
  "--sps-panel": "var(--surface-2)",
  "--sps-fg": "var(--ink)",
  "--sps-muted": "var(--muted)",
  "--sps-line": "var(--line)",
  "--sps-accent": "var(--accent)",
  "--sps-accent-2": "var(--line-2)",
  "--sps-ok": "var(--good)",
  "--sps-warn": "var(--warn)",
  "--sps-bad": "var(--crit)",
  "--sps-radius": "12px",
  "--sps-trash": "var(--lf)",
  "--sps-recycling": "var(--rc)",
  "--sps-organics": "var(--cp)",
} as CSSProperties;

export type ScheduledService = {
  key: string;
  account: string;
  location: string;
  category: string;
  stream: string;
  containers: number;
  size: string;
  days: string[];
  time_window: string;
  current_days?: string[];
  /** Model estimate at 70% average fill, 0–1. */
  overflow_risk?: number;
  safe_fill?: number;
};

type Props = {
  /** Which parts to show, in order. */
  sections?: string;
  /** Crew/truck capacity in container lifts per day; days above it turn red. */
  maxLiftsPerDay?: number;
  /** Backend endpoint for the "Save to server" button (POST JSON). Omit to hide the button. */
  saveUrl?: string;
  /** Show days without editing controls. */
  readOnly?: boolean;
  /** Called with the full schedule after every edit. */
  onScheduleChange?: (schedule: ScheduledService[]) => void;
  /** "break": plan from the model's summer days (summer and other breaks), with edits kept apart from the semester's. */
  season?: "semester" | "break";
};

type Row = Record<string, unknown> & { recommended_days?: string; summer_days?: string; pickups_per_week?: number; summer_pickups_per_week?: number };

/** The model data for the break season: summer days as the recommended days (semester days kept as semester_days). */
export function breakSeasonData<T extends { schedule: Row[] }>(data: T): T {
  return {
    ...data,
    schedule: data.schedule.map((r) => ({
      ...r,
      semester_days: r.recommended_days,
      recommended_days: r.summer_days || r.recommended_days,
      pickups_per_week: r.summer_pickups_per_week ?? r.pickups_per_week,
    })),
  };
}

let loading: Promise<void> | null = null;

function loadWidget(): Promise<void> {
  if (customElements.get("sac-pickup-schedule")) return Promise.resolve();
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = SCRIPT_SRC;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        loading = null;
        s.remove();
        reject(new Error("load failed"));
      };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export default function PickupSchedule({
  sections = "summary,chart,scheduler,route,moves,times,audit,oncall,method",
  maxLiftsPerDay = 100,
  saveUrl,
  readOnly = false,
  onScheduleChange,
  season = "semester",
}: Props) {
  const ref = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadWidget()
      .then(async () => {
        if (season !== "break") return;
        // break season: hand the widget the summer days instead of letting it load the semester data itself
        const res = await fetch(DATA_SRC, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = breakSeasonData(await res.json());
        if (!cancelled && ref.current) (ref.current as HTMLElement & { data?: unknown }).data = data;
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [season]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !onScheduleChange) return;
    const handler = (e: Event) =>
      onScheduleChange((e as CustomEvent<{ schedule: ScheduledService[] }>).detail.schedule);
    el.addEventListener("sps-schedule-change", handler);
    return () => el.removeEventListener("sps-schedule-change", handler);
  }, [onScheduleChange]);

  if (failed) {
    return (
      <p className="muted">
        The pickup schedule could not load. Check that <span className="mono">public{SCRIPT_SRC}</span> exists.
      </p>
    );
  }

  return (
    <sac-pickup-schedule
      ref={ref}
      src={season === "break" ? undefined : DATA_SRC}
      storage-key={season === "break" ? "sac-pickup-schedule-break" : undefined}
      heading=""
      sections={sections}
      stream-labels={STREAM_LABELS}
      oncall-href={readOnly ? undefined : "/crew"}
      max-lifts-per-day={String(maxLiftsPerDay)}
      save-url={saveUrl}
      readonly={readOnly ? "" : undefined}
      style={THEME}
    />
  );
}
