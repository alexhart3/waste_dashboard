/**
 * On-call pickups (roll-offs, event bins): pure helpers for the requests panel. No React, no fetch, so they're tested
 * directly. Requests for today through the next ONCALL_DAYS_AHEAD days go onto that day's routes on the server.
 */

export const ONCALL_DAYS_AHEAD = 6;
/** Requested this many times (not cancelled) in FREQUENT_WINDOW_DAYS: it probably belongs on the regular schedule. */
export const FREQUENT_MIN = 4;
export const FREQUENT_WINDOW_DAYS = 28;

export type OnCallService = {
    key: string; account: string; location: string; category: string; stream: string;
    containers: number; size: string; type: string; recommendation?: string;
};
export type OnCallRequest = {
    id: string | number; service_key: string; location: string; stream: string;
    requested_for: string; note: string | null; fill_percent: number | null;
    status: "requested" | "done" | "cancelled"; created_at?: string; done_at?: string | null;
    /** Requests made by "Add event": the event they're for. */
    event_name?: string | null; event_date?: string | null;
};

/** The morning after an event ("YYYY-MM-DD"); Monday when that's a Sunday (no routes on Sundays). */
export function dayAfter(eventDate: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return "";
    const next = new Date(Date.parse(`${eventDate}T12:00:00Z`) + 86_400_000);
    if (next.getUTCDay() === 0) next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
}

/** Checks a new event before it's sent: null when fine, else what to fix. */
export function checkEvent(input: { name: string; event_date: string; pickup_date: string; service_keys: string[] }, today: string): string | null {
    if (!input.name.trim()) return "Give the event a name.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.event_date)) return "Pick the event date.";
    if (!input.service_keys.length) return "Pick at least one bin to pick up after the event.";
    const pickup = input.pickup_date || dayAfter(input.event_date);
    if (pickup < input.event_date) return "The pickup can't be before the event.";
    if (pickup < today) return "The pickup date has passed. Pick today or a later date.";
    if (new Date(`${pickup}T00:00:00Z`).getUTCDay() === 0) return "There are no routes on Sundays. Pick Monday–Saturday for the pickup.";
    return null;
}
export type RequestState = "upcoming" | "this-week" | "today" | "overdue" | "done" | "cancelled";

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);

/** Where a request stands on a given day (both as "YYYY-MM-DD"). */
export function requestState(r: Pick<OnCallRequest, "status" | "requested_for">, today: string): RequestState {
    if (r.status === "done") return "done";
    if (r.status === "cancelled") return "cancelled";
    const ahead = dayNumber(r.requested_for) - dayNumber(today);
    if (ahead < 0) return "overdue";
    if (ahead === 0) return "today";
    return ahead <= ONCALL_DAYS_AHEAD ? "this-week" : "upcoming";
}

/** Services requested so often lately that a fixed pickup day would be simpler. */
export function frequentServices(requests: OnCallRequest[], today: string): { key: string; location: string; stream: string; count: number }[] {
    const from = dayNumber(today) - FREQUENT_WINDOW_DAYS;
    const counts = new Map<string, { key: string; location: string; stream: string; count: number }>();
    for (const r of requests) {
        const d = dayNumber(r.requested_for);
        if (r.status === "cancelled" || d <= from || d > dayNumber(today)) continue;
        const c = counts.get(r.service_key) ?? { key: r.service_key, location: r.location, stream: r.stream, count: 0 };
        c.count++;
        counts.set(r.service_key, c);
    }
    return [...counts.values()].filter((c) => c.count >= FREQUENT_MIN).sort((a, b) => b.count - a.count);
}

/** Checks a new request before it's sent: null when fine, else what to fix. */
export function checkRequest(input: { service_key: string; requested_for: string; fill_percent?: number | null }, today: string): string | null {
    if (!input.service_key) return "Pick the bin or roll-off.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.requested_for)) return "Pick the date.";
    if (input.requested_for < today) return "Pick today or a later date.";
    if (new Date(`${input.requested_for}T00:00:00Z`).getUTCDay() === 0) return "There are no routes on Sundays. Pick Monday–Saturday.";
    if (input.fill_percent != null && (!Number.isInteger(input.fill_percent) || input.fill_percent < 0 || input.fill_percent > 100)) {
        return "Fill level must be a whole number from 0 to 100.";
    }
    return null;
}

/** Today's date on campus (Pacific time), as "YYYY-MM-DD". */
export function campusToday(now = new Date()): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}
