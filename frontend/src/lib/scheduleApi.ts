import { fetchBackend, SignInRequiredError } from "./authApi";

/** One service's pickup days, matched on account number + waste stream ("201003-Trash"). */
export type ScheduleAssignment = { key: string; days: string[] };
export type SavedSchedule = { saved_at: string | null; assignments: ScheduleAssignment[] };
export type SaveResult = {
    saved: SavedSchedule;
    services: number;
    changed_from_model: number;
    not_in_data: number;
    planning_error?: string | null;
    /** Totals of the re-planned crew routes, or null when there is no crew yet. */
    routes: { stops: number; unstaffed_stops: number; overtime_lifts?: number; two_truck_days?: number } | null;
};

async function call<T>(token: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const response = await fetchBackend("/schedule", {
        ...init,
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    }, timeoutMs);
    if (response.status === 401) throw new SignInRequiredError("Please sign in again.");
    if (!response.ok) {
        let message = `The server returned ${response.status}.`;
        try {
            const body = await response.json();
            if (typeof body?.detail === "string") message = body.detail;
        } catch { /* keep the status message */ }
        throw new Error(message);
    }
    return response.json() as Promise<T>;
}

export const scheduleApi = {
    get: (token: string, signal?: AbortSignal) => call<{ saved: SavedSchedule | null }>(token, { signal }).then((r) => r.saved),
    // Saving also re-plans the crew's routes with OR-Tools (up to ~8 s on the server).
    save: (token: string, assignments: ScheduleAssignment[]) =>
        call<SaveResult>(token, { method: "POST", body: JSON.stringify({ assignments }) }, 45_000),
};

/** Same days for every service in both lists (order of services and days ignored). */
export function sameSchedule(a: ScheduleAssignment[], b: ScheduleAssignment[]) {
    const norm = (list: ScheduleAssignment[]) => new Map(list.map((x) => [x.key, [...x.days].sort().join("/")]));
    const ma = norm(a), mb = norm(b);
    if (ma.size !== mb.size) return false;
    for (const [k, v] of ma) if (mb.get(k) !== v) return false;
    return true;
}
