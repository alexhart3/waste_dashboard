/**
 * The dashboard's summary cards, and how they compare with the period just before. Pure functions, tested directly.
 * "Previous period" is the same number of days immediately before the selected date range, with the same
 * building / stream / driver / size filters, so picking November compares with October.
 */

type PickupLike = { fullness: number | null; contaminated: boolean };
type ServiceLike = { scheduledAt: string; fulfilled: boolean; pickupId: string | null };

export type Kpis = {
    pickups: number;
    scheduled: number;
    /** Scheduled services already due (at or before `now`) with no pickup logged. */
    missed: number;
    due: number;
    missedRate: number;
    underHalf: number;
    withFullness: number;
    underHalfRate: number;
    avgFullness: number;
    contaminated: number;
    contaminationRate: number;
};

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

export function computeKpis(pickups: PickupLike[], schedule: ServiceLike[], now: number): Kpis {
    const due = schedule.filter((s) => new Date(s.scheduledAt).getTime() <= now);
    const missed = due.filter((s) => !s.fulfilled && !s.pickupId).length;
    const fullness = pickups.map((p) => p.fullness).filter((v): v is number => v !== null);
    const underHalf = fullness.filter((v) => v < 50).length;
    const contaminated = pickups.filter((p) => p.contaminated).length;
    return {
        pickups: pickups.length, scheduled: schedule.length,
        missed, due: due.length, missedRate: pct(missed, due.length),
        underHalf, withFullness: fullness.length, underHalfRate: pct(underHalf, fullness.length),
        avgFullness: fullness.length ? Math.round(fullness.reduce((a, v) => a + v, 0) / fullness.length) : 0,
        contaminated, contaminationRate: pct(contaminated, pickups.length),
    };
}

const DAY = 86_400_000;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fromDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The same number of days just before [start, end] (inclusive "YYYY-MM-DD" dates), or null without a full range. */
export function previousRange(start: string, end: string): { start: string; end: string; days: number } | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return null;
    const days = Math.round((toDay(end) - toDay(start)) / DAY) + 1;
    return { start: fromDay(toDay(start) - days * DAY), end: fromDay(toDay(start) - DAY), days };
}

/** How to say the comparison period: "last month" for a calendar month, else "previous 14 days". */
export function periodName(start: string, end: string): string {
    const r = previousRange(start, end);
    if (!r) return "previous period";
    const s = new Date(toDay(start)), e = new Date(toDay(end) + DAY);
    const wholeMonth = s.getUTCDate() === 1 && e.getUTCDate() === 1 && (e.getUTCMonth() - s.getUTCMonth() + 12) % 12 === 1;
    if (wholeMonth) {
        const prev = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 1, 1));
        return prev.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    }
    return `previous ${r.days} day${r.days === 1 ? "" : "s"}`;
}

export type Delta = { text: string; tone: "good" | "bad" | "neutral" } | null;

/**
 * "+12 vs October", "−4 pts vs previous 14 days". `better` says which way is good ("down" for missed pickups and
 * contamination); "either" shows the change without calling it good or bad. null when there's nothing to compare.
 */
export function delta(now: number, before: number | null, unit: "count" | "pts", better: "up" | "down" | "either", period: string): Delta {
    if (before === null) return null;
    const d = now - before;
    if (d === 0) return { text: `no change vs ${period}`, tone: "neutral" };
    const sign = d > 0 ? "+" : "−";
    const tone = better === "either" ? "neutral" : (d > 0) === (better === "up") ? "good" : "bad";
    return { text: `${sign}${Math.abs(d)}${unit === "pts" ? " pts" : ""} vs ${period}`, tone };
}
