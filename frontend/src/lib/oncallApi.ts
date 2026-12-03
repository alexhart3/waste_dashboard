import { fetchBackend, SignInRequiredError } from "./authApi";
import type { RoutePlan } from "./crewApi";
import type { OnCallRequest, OnCallService } from "./oncall";

async function call<T>(token: string, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const response = await fetchBackend(path, {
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
            else if (Array.isArray(body?.detail)) message = body.detail.map((d: { msg?: string }) => d.msg?.replace(/^Value error, /, "")).filter(Boolean).join(" ");
        } catch { /* keep the status message */ }
        throw new Error(message);
    }
    return response.json() as Promise<T>;
}

export type OnCallListing = { today: string; days_ahead: number; services: OnCallService[]; requests: OnCallRequest[] };
type Totals = RoutePlan["totals"] | null;

export const oncallApi = {
    list: (token: string, signal?: AbortSignal) => call<OnCallListing>(token, "/oncall", { signal }),
    // Requests for this week re-plan the routes with OR-Tools (up to ~8 s).
    add: (token: string, body: { service_key: string; requested_for: string; note: string | null; fill_percent: number | null }) =>
        call<{ request: OnCallRequest; on_routes: boolean; routes: Totals }>(token, "/oncall/requests", { method: "POST", body: JSON.stringify(body) }, 45_000),
    /** An event: one request per chosen bin for the morning after (or pickup_date), routes re-planned once. */
    addEvent: (token: string, body: { name: string; event_date: string; pickup_date: string | null; service_keys: string[]; note: string | null }) =>
        call<{ requests: OnCallRequest[]; pickup_date: string; on_routes: boolean; routes: Totals }>(token, "/oncall/events",
            { method: "POST", body: JSON.stringify(body) }, 45_000),
    setStatus: (token: string, id: string | number, status: OnCallRequest["status"]) =>
        call<{ request: OnCallRequest; routes: Totals }>(token, `/oncall/requests/${encodeURIComponent(String(id))}`,
            { method: "PATCH", body: JSON.stringify({ status }) }, 45_000),
};
