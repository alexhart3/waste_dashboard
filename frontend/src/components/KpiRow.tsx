"use client";

import { useEffect, useState } from "react";
import KpiCard from "@/components/KpiCard";
import { useDashboardData } from "@/components/DashboardDataProvider";
import { computeKpis, delta } from "@/lib/kpis";

export default function KpiRow() {
    const { filteredPickups, filteredSchedule, dataSource, previous } = useDashboardData();
    const [now, setNow] = useState<number | null>(null);

    useEffect(() => {
        const updateNow = () => setNow(Date.now());
        updateNow();
        const timer = window.setInterval(updateNow, 60_000);
        return () => window.clearInterval(timer);
    }, []);

    // before the clock is known, nothing counts as due yet (keeps the server and browser renders the same)
    const k = computeKpis(filteredPickups, filteredSchedule, now ?? -Infinity);
    const p = previous && (previous.pickups.length || previous.schedule.length)
        ? computeKpis(previous.pickups, previous.schedule, now ?? -Infinity) : null;
    const name = previous?.name ?? "";
    const pFull = p && p.withFullness ? p : null; // fullness only compares when both periods recorded it

    const available = dataSource === "api";
    const show = (d: ReturnType<typeof delta>) => (available ? d : null);
    return (
        <section className="kpis" aria-label="Pickup summary">
            <KpiCard
                label="Total pickups"
                value={available ? String(k.pickups) : "—"}
                sub={available ? `of ${k.scheduled} scheduled services` : "Server offline"}
                color="var(--accent)"
                change={show(delta(k.pickups, p?.pickups ?? null, "count", "either", name))}
            />
            <KpiCard
                label="Total missed"
                value={available ? String(k.missed) : "—"}
                sub={available ? `${k.missedRate}% of due scheduled services` : "Server offline"}
                color="var(--crit)"
                change={show(delta(k.missed, p?.missed ?? null, "count", "down", name))}
            />
            <KpiCard
                label="Under 50% full"
                value={available ? String(k.underHalf) : "—"}
                sub={available ? `${k.underHalfRate}% of pickups with fullness recorded` : "Server offline"}
                color="var(--warn)"
                change={show(k.withFullness ? delta(k.underHalfRate, pFull?.underHalfRate ?? null, "pts", "down", name) : null)}
            />
            <KpiCard
                label="Avg fullness"
                value={available ? String(k.avgFullness) : "—"}
                unit={available ? "%" : undefined}
                sub={available ? "of pickups with fullness recorded" : "Server offline"}
                color="var(--ink-2)"
                change={show(k.withFullness ? delta(k.avgFullness, pFull?.avgFullness ?? null, "pts", "either", name) : null)}
            />
            <KpiCard
                label="Contamination"
                value={available ? String(k.contaminationRate) : "—"}
                unit={available ? "%" : undefined}
                sub={available ? `${k.contaminated} contaminated pickups` : "Server offline"}
                color="var(--serious)"
                change={show(k.pickups && p?.pickups ? delta(k.contaminationRate, p.contaminationRate, "pts", "down", name) : null)}
            />
        </section>
    );
}
