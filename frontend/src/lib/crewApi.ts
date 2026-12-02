import { fetchBackend, SignInRequiredError } from "./authApi";

export const CREW_DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export const CREW_STREAMS = ["Landfill", "Recycling", "Compost"] as const;
export type CrewDay = (typeof CREW_DAYS)[number];
export type CrewStream = (typeof CREW_STREAMS)[number];

export type Worker = {
    id: string;
    name: string;
    employee_id: string | null;
    streams: CrewStream[];
    days: CrewDay[];
    max_lifts_per_shift: number;
    /** Extra lifts this person can take on a day when the crew is short (overtime). 0 = never. */
    overtime_lifts: number;
    active: boolean;
};
export type WorkerInput = Omit<Worker, "id">;

export type RouteStop = { account: string; containers: number; size: string; time_window: string };
export type StopGroup = { id: string; location: string; category: string; time_window: string; lifts: number; stops: RouteStop[] };
export type RouteDriver = {
    worker_id: string; name: string; lifts: number; groups: StopGroup[];
    /** That worker's lifts that day across all trucks, how many are overtime, and how many trucks they run. */
    day_lifts?: number; day_overtime?: number; trucks_that_day?: number;
};
export type Route = { day: CrewDay; stream: CrewStream; lifts: number; drivers: RouteDriver[]; unstaffed: StopGroup[] };
export type WorkerSheet = {
    worker_id: string; name: string; max_lifts_per_shift: number; overtime_allowance?: number; lifts: number;
    overtime_lifts?: number; two_truck_days?: number;
    shifts: { day: CrewDay; stream: CrewStream; lifts: number; groups: StopGroup[]; day_lifts?: number; day_overtime?: number; trucks_that_day?: number }[];
};
export type RoutePlan = {
    created_at: string;
    data_generated: string | null;
    /** The team schedule saved on the Schedule tab that the routes follow; null = the model's recommended days. */
    saved_schedule?: { saved_at: string | null; services: number; changed_from_model: number; not_matched: number } | null;
    solver: { name: string; status: string; seconds: number };
    totals: {
        lifts: number; stops: number; workers: number; shifts: number; unstaffed_stops: number; unstaffed_lifts: number;
        routes_with_new_driver: number | null; overtime_lifts?: number; workers_on_overtime?: number; two_truck_days?: number;
    };
    routes: Route[];
    workers: WorkerSheet[];
};
export type StaleReason = "none" | "schedule" | "crew";
export type RouteStatus = { plan: RoutePlan | null; stale: boolean; reasons: StaleReason[]; dataGenerated: string | null };

async function call<T>(token: string, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const response = await fetchBackend(path, {
        ...init,
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    }, timeoutMs);
    if (response.status === 401) throw new SignInRequiredError("Please sign in again.");
    if (!response.ok) {
        let message = `The server returned ${response.status}.`;
        try {
            const body = await response.json();
            if (typeof body?.detail === "string") message = body.detail;
            else if (Array.isArray(body?.detail)) message = body.detail.map((d: { msg?: string }) => d.msg?.replace(/^Value error, /, "")).filter(Boolean).join(" ");
        } catch { /* keep the status message */ }
        throw new Error(message);
    }
    return response.json() as Promise<T>;
}

export const crewApi = {
    workers: (token: string, signal?: AbortSignal) => call<{ workers: Worker[] }>(token, "/crew/workers", { signal }).then((r) => r.workers),
    addWorker: (token: string, worker: WorkerInput) =>
        call<{ worker: Worker }>(token, "/crew/workers", { method: "POST", body: JSON.stringify(worker) }).then((r) => r.worker),
    updateWorker: (token: string, id: string, worker: WorkerInput) =>
        call<{ worker: Worker }>(token, `/crew/workers/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(worker) }).then((r) => r.worker),
    removeWorker: (token: string, id: string) => call<unknown>(token, `/crew/workers/${encodeURIComponent(id)}`, { method: "DELETE" }),
    /** Add/update many workers (an uploaded staff list) and re-plan once; can take a few seconds. */
    importWorkers: (token: string, workers: (WorkerInput & { id?: string })[], deactivate: string[]) =>
        call<{ added: number; updated: number; deactivated: number; workers: Worker[]; plan: RoutePlan | null }>(
            token, "/crew/workers/import", { method: "POST", body: JSON.stringify({ workers, deactivate }) }, 45_000),
    routes: (token: string, signal?: AbortSignal) => call<RouteStatus>(token, "/crew/routes", { signal }),
    // The solver runs for up to ~8 s on the server; allow for that plus the network.
    assign: (token: string) => call<RouteStatus>(token, "/crew/routes/assign", { method: "POST" }, 45_000),
};

/** Sample crew and its OR-Tools plan, made by backend/scripts/make_crew_demo.py, for demo mode (no server). */
export type CrewDemo = { workers: Worker[]; plan: RoutePlan; short?: { label: string; workers: Worker[]; plan: RoutePlan } };
export const CREW_DEMO_URL = "/pickup/crew-demo.json";
export const CREW_DEMO_STORAGE_KEY = "waste-dashboard-demo-crew";

export const dayLabel: Record<CrewDay, string> = { MON: "Mon", TUE: "Tue", WED: "Wed", THU: "Thu", FRI: "Fri", SAT: "Sat" };
