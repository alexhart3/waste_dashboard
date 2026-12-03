import { fetchBackend, SignInRequiredError } from "./authApi";

/** One service's pickup days, matched on account number + waste stream ("201003-Trash"). */
export type ScheduleAssignment = { key: string; days: string[] };
export type SavedSchedule = { saved_at: string | null; assignments: ScheduleAssignment[] };
export type SaveResult = {
    saved: SavedSchedule;
    services: number;
    changed_from_model: number;
    not_in_data: number;
    /** Totals of the re-planned crew routes, or null when there is no crew yet. */
    routes: { stops: number; unstaffed_stops: number; overtime_lifts?: number; two_truck_days?: number } | null;
    /** Set when the schedule was saved but the routes couldn't be re-planned. */
    planning_error?: string | null;
};

async function call<T>(token: string, init: RequestInit = {}, timeoutMs?: number, path = ""): Promise<T> {
    const response = await fetchBackend(`/schedule${path}`, {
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

export type ScheduleHistory = { versions: SavedSchedule[] };
/** "semester", or "break" (summer and other breaks): which schedule the crew runs. Each has its own saved schedule. */
export type Season = "semester" | "break";
export type SeasonState = { season: Season; set_at: string | null };
const q = (season: Season) => `?season=${season}`;

export const scheduleApi = {
    get: (token: string, season: Season, signal?: AbortSignal) =>
        call<{ saved: SavedSchedule | null }>(token, { signal }, undefined, q(season)).then((r) => r.saved),
    /** Recent saved schedules for a season, newest first. */
    history: (token: string, season: Season, signal?: AbortSignal) => call<ScheduleHistory>(token, { signal }, undefined, `/history${q(season)}`),
    // Saving also re-plans the crew's routes with OR-Tools (up to ~8 s on the server) when it's the current season.
    save: (token: string, assignments: ScheduleAssignment[], season: Season) =>
        call<SaveResult>(token, { method: "POST", body: JSON.stringify({ assignments, season }) }, 45_000),
    season: (token: string, signal?: AbortSignal) => call<SeasonState>(token, { signal }, undefined, "/season"),
    /** Switch seasons; re-plans the routes on the new season's days. */
    setSeason: (token: string, season: Season) =>
        call<SeasonState & { changed: boolean; routes: SaveResult["routes"]; planning_error?: string | null }>(token, { method: "POST", body: JSON.stringify({ season }) }, 45_000, "/season"),
};

/** Same days for every service in both lists (order of services and days ignored). */
export function sameSchedule(a: ScheduleAssignment[], b: ScheduleAssignment[]) {
    const norm = (list: ScheduleAssignment[]) => new Map(list.map((x) => [x.key, [...x.days].sort().join("/")]));
    const ma = norm(a), mb = norm(b);
    if (ma.size !== mb.size) return false;
    for (const [k, v] of ma) if (mb.get(k) !== v) return false;
    return true;
}
