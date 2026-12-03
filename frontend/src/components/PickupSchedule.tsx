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
  /** Optional daily workload reference supplied by the collection provider. */
  maxLiftsPerDay?: number;
  /** Backend endpoint for the "Save to server" button (POST JSON). Omit to hide the button. */
  saveUrl?: string;
  /** Show days without editing controls. */
  readOnly?: boolean;
  /** Called with the full schedule after every edit. */
  onScheduleChange?: (schedule: ScheduledService[]) => void;
};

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
  maxLiftsPerDay,
  saveUrl,
  readOnly = false,
  onScheduleChange,
}: Props) {
  const ref = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    loadWidget().catch(() => setFailed(true));
  }, []);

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
      src={DATA_SRC}
      heading=""
      sections={sections}
      stream-labels={STREAM_LABELS}
      max-lifts-per-day={maxLiftsPerDay === undefined ? undefined : String(maxLiftsPerDay)}
      save-url={saveUrl}
      readonly={readOnly ? "" : undefined}
      style={THEME}
    />
  );
}
