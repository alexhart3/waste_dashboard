import type { CollectionCostRecord, ScheduleRecord } from "../types/dashboard";
import type { PickupRecord, WasteStream } from "../types/pickup";

/** Filters as held by DashboardDataProvider (empty string = "all"). */
export type ReportFilters = {
    startDate: string;
    endDate: string;
    containerSize: string;
    driver: string;
    building: string;
    stream: string;
};

export type ReportInput = {
    pickups: PickupRecord[];          // already filtered by the dashboard
    schedule: ScheduleRecord[];       // already filtered by the dashboard
    costs: CollectionCostRecord[];    // all monthly cost records (filtered here by building + months)
    filters: ReportFilters;
    generatedAt: Date;
    demo: boolean;
};

export type GroupStats = {
    name: string;
    pickups: number;
    scheduled: number;
    missed: number;
    avgFullness: number | null;
    excess: number;
    overflows: number;
    contaminated: number;
    contaminationRate: number | null;
    costCents: number;
};

export type MissingCost = { building: string; month: string; pickups: number; expectedCents: number | null };
export type UnusualCost = { building: string; month: string; amountCents: number; typicalCents: number; change: number };
export type FollowUp = { when: string; building: string; binId: string; stream: string; issue: string; driver: string; photoUrl: string | null };

export type ReportModel = {
    title: string;
    filterSummary: string[];
    generatedAt: Date;
    demo: boolean;
    totals: GroupStats & { delayed: number; incomplete: number; completionRate: number | null };
    streams: GroupStats[];
    buildings: GroupStats[];
    costMonths: string[];
    costTotalCents: number;
    costPerPickupCents: number | null;
    costByMonth: { month: string; amountCents: number }[];
    missingCosts: MissingCost[];
    unusualCosts: UnusualCost[];
    followUps: FollowUp[];
};

const STREAMS: WasteStream[] = ["Landfill", "Recycling", "Compost"];
export const EXCESS_BELOW = 50;          // pickups under this % full count as excess
export const UNUSUAL_COST_CHANGE = 0.3;  // flag a month more than 30% from the building's typical cost

const dateOf = (iso: string) => iso.slice(0, 10);
const monthOf = (iso: string) => iso.slice(0, 7);

function monthsBetween(start: string, end: string): string[] {
    if (!start || !end || start > end) return [];
    const out: string[] = [];
    let [y, m] = start.slice(0, 7).split("-").map(Number);
    const [ey, em] = end.slice(0, 7).split("-").map(Number);
    while (y < ey || (y === ey && m <= em)) {
        out.push(`${y}-${String(m).padStart(2, "0")}`);
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    return out;
}

function lastDayOfMonth(month: string): string {
    const [y, m] = month.split("-").map(Number);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function median(values: number[]): number | null {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function missedService(service: ScheduleRecord, now: number) {
    return !service.fulfilled && !service.pickupId && new Date(service.scheduledAt).getTime() <= now;
}

function stats(name: string, pickups: PickupRecord[], schedule: ScheduleRecord[], costCents: number, now: number): GroupStats {
    const done = pickups.filter((p) => p.status !== "Missed");
    const readings = done.map((p) => p.fullness).filter((f): f is number => f !== null);
    const contaminated = done.filter((p) => p.contaminated).length;
    return {
        name,
        pickups: done.length,
        scheduled: schedule.length,
        missed: schedule.filter((s) => missedService(s, now)).length,
        avgFullness: readings.length ? readings.reduce((a, b) => a + b, 0) / readings.length : null,
        excess: readings.filter((f) => f < EXCESS_BELOW).length,
        overflows: done.filter((p) => p.overflow).length,
        contaminated,
        contaminationRate: done.length ? contaminated / done.length : null,
        costCents,
    };
}

export function buildReportModel(input: ReportInput): ReportModel {
    const { pickups, schedule, costs, filters, generatedAt, demo } = input;

    // Months covered: the date filter, or else the span of the data.
    const dates = [...pickups.map((p) => dateOf(p.collectedAt)), ...schedule.map((s) => dateOf(s.scheduledAt))].sort();
    const start = filters.startDate || dates[0] || "";
    const end = filters.endDate || dates.at(-1) || "";
    const costMonths = monthsBetween(start, end);
    const monthSet = new Set(costMonths);

    // Costs are per building per month, so only the building filter applies to them.
    const periodCosts = costs.filter((c) => monthSet.has(monthOf(c.month)) && (!filters.building || c.building === filters.building));
    const costBy = (building: string) => periodCosts.filter((c) => c.building === building).reduce((a, c) => a + c.amountCents, 0);
    const costTotalCents = periodCosts.reduce((a, c) => a + c.amountCents, 0);

    const now = generatedAt.getTime();
    const totals = stats("All", pickups, schedule, costTotalCents, now);
    const due = schedule.filter((service) => new Date(service.scheduledAt).getTime() <= now);
    const completionRate = due.length ? due.filter((service) => service.fulfilled || service.pickupId).length / due.length : null;

    const streams = STREAMS.map((s) => stats(s, pickups.filter((p) => p.stream === s), schedule.filter((r) => r.stream === s), 0, now))
        .filter((g) => g.pickups || g.scheduled);

    const buildingNames = [...new Set([...pickups.map((p) => p.building), ...schedule.map((s) => s.building), ...periodCosts.map((c) => c.building)])].sort();
    const buildings = buildingNames
        .map((b) => stats(b, pickups.filter((p) => p.building === b), schedule.filter((s) => s.building === b), costBy(b), now))
        .sort((a, b) => b.costCents - a.costCents || b.pickups - a.pickups || a.name.localeCompare(b.name));

    const costByMonth = costMonths.map((month) => ({
        month,
        amountCents: periodCosts.filter((c) => monthOf(c.month) === month).reduce((a, c) => a + c.amountCents, 0),
    }));

    // Missing cost records (invoices): a finished month in which a building had pickups but no cost record.
    const today = generatedAt.toISOString().slice(0, 10);
    const missingCosts: MissingCost[] = [];
    for (const month of costMonths) {
        if (lastDayOfMonth(month) >= today) continue; // month not finished yet
        const active = new Map<string, number>();
        for (const p of pickups) if (monthOf(p.collectedAt) === month) active.set(p.building, (active.get(p.building) ?? 0) + 1);
        for (const [building, count] of active) {
            const has = costs.some((c) => c.building === building && monthOf(c.month) === month);
            if (has) continue;
            const history = costs.filter((c) => c.building === building).sort((a, b) => b.month.localeCompare(a.month)).slice(0, 6);
            const typical = median(history.map((c) => c.amountCents));
            missingCosts.push({ building, month, pickups: count, expectedCents: typical === null ? null : Math.round(typical) });
        }
    }
    missingCosts.sort((a, b) => a.month.localeCompare(b.month) || a.building.localeCompare(b.building));

    // Unusual costs: a month far from the building's median of its other months.
    const unusualCosts: UnusualCost[] = [];
    for (const c of periodCosts) {
        const others = costs.filter((o) => o.building === c.building && o.id !== c.id).map((o) => o.amountCents);
        const typical = median(others);
        if (typical === null || others.length < 3 || typical === 0) continue;
        const change = (c.amountCents - typical) / typical;
        if (Math.abs(change) > UNUSUAL_COST_CHANGE) {
            unusualCosts.push({ building: c.building, month: monthOf(c.month), amountCents: c.amountCents, typicalCents: Math.round(typical), change });
        }
    }
    unusualCosts.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));

    // Follow-ups: missed services, overflows, contamination, incomplete or delayed pickups.
    const followUps: FollowUp[] = [];
    for (const s of schedule) {
        if (missedService(s, now)) followUps.push({ when: s.scheduledAt, building: s.building, binId: s.binId, stream: s.stream, issue: "Missed", driver: s.driver, photoUrl: null });
    }
    for (const p of pickups) {
        const issues = [
            p.status === "Missed" && "Missed",
            p.status === "Incomplete" && "Incomplete",
            p.overflow && "Overflow",
            p.contaminated && (p.contaminationCategory ? `Contaminated: ${p.contaminationCategory}` : "Contaminated"),
        ].filter(Boolean) as string[];
        if (issues.length) followUps.push({ when: p.collectedAt, building: p.building, binId: p.binId, stream: p.stream, issue: issues.join(", "), driver: p.driver, photoUrl: p.photoUrl });
    }
    const rank = (f: FollowUp) => (f.issue.startsWith("Missed") ? 0 : f.issue.includes("Overflow") ? 1 : 2);
    followUps.sort((a, b) => rank(a) - rank(b) || b.when.localeCompare(a.when));

    const filterSummary = [
        start || end ? `${start || "start"} to ${end || "latest"}` : "All dates",
        filters.building || "All locations",
        filters.stream || "All streams",
        filters.driver || "All drivers",
        filters.containerSize || "All container sizes",
    ];

    return {
        title: "Waste Collection Report",
        filterSummary,
        generatedAt,
        demo,
        totals: {
            ...totals,
            delayed: pickups.filter((p) => p.status === "Delayed").length,
            incomplete: pickups.filter((p) => p.status === "Incomplete").length,
            completionRate,
        },
        streams,
        buildings,
        costMonths,
        costTotalCents,
        costPerPickupCents: totals.pickups && costTotalCents ? Math.round(costTotalCents / totals.pickups) : null,
        costByMonth,
        missingCosts,
        unusualCosts,
        followUps,
    };
}

export function reportFilename(filters: ReportFilters, demo: boolean) {
    const location = filters.building ? filters.building.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 80) : "all-locations";
    return `${demo ? "demo-" : ""}waste-report_${location}_${filters.startDate || "all-dates"}_${filters.endDate || "latest"}.pdf`;
}
