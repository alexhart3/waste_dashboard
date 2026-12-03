"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import ChartCard from "./ChartCard";
import OnCallEventForm, { type EventInput } from "./OnCallEventForm";
import StreamTag from "./StreamTag";
import { SignInRequiredError } from "@/lib/authApi";
import type { CrewStream, RoutePlan } from "@/lib/crewApi";
import {
    campusToday, checkRequest, frequentServices, FREQUENT_MIN, FREQUENT_WINDOW_DAYS, ONCALL_DAYS_AHEAD, requestState,
    type OnCallRequest, type OnCallService, type RequestState,
} from "@/lib/oncall";
import { oncallApi } from "@/lib/oncallApi";

const STREAM: Record<string, CrewStream> = { Trash: "Landfill", Organics: "Compost", Recycling: "Recycling" };
const STATE_TEXT: Record<RequestState, string> = {
    today: "Today", "this-week": "This week", upcoming: "Requested", overdue: "Date passed, not done", done: "Done", cancelled: "Cancelled",
};
const fmtDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Props = {
    token: string;
    plan: RoutePlan | null;
    signOut: () => void;
    /** The server re-planned the routes (a request for this week was added or closed): reload them. */
    onRoutesChanged: () => void;
};

/**
 * On-call pickups on the Crew page: request a roll-off haul or an event-bin pickup for a date. Requests for this week
 * go onto that day's routes (the server re-plans with OR-Tools); each is tracked until it's marked done or cancelled.
 */
export default function OnCallRequests({ token, plan, signOut, onRoutesChanged }: Props) {
    const [services, setServices] = useState<OnCallService[]>([]);
    const [requests, setRequests] = useState<OnCallRequest[]>([]);
    const [today, setToday] = useState(() => campusToday());
    const [form, setForm] = useState({ service_key: "", requested_for: "", note: "", fill: "" });
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "good" | "warn" | "crit"; text: string } | null>(null);
    const [unavailable, setUnavailable] = useState("");
    const [addingEvent, setAddingEvent] = useState(false);

    // links from the Schedule tab: /crew#add-event opens the event form, /crew#oncall jumps to this card
    useEffect(() => {
        const hash = window.location.hash;
        if (hash !== "#add-event" && hash !== "#oncall") return;
        if (hash === "#add-event") setAddingEvent(true); // eslint-disable-line react-hooks/set-state-in-effect -- reading the URL once on arrival
        const timer = window.setTimeout(() => document.getElementById("oncall")?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
        return () => window.clearTimeout(timer);
    }, []);

    const fail = useCallback((e: unknown) => {
        if (e instanceof SignInRequiredError) { signOut(); return; }
        setMessage({ tone: "crit", text: e instanceof Error ? e.message : "Something went wrong. Please try again." });
    }, [signOut]);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const listing = await oncallApi.list(token, controller.signal);
                setServices(listing.services);
                setRequests(listing.requests);
                setToday(listing.today);
            } catch (e) {
                if (controller.signal.aborted) return;
                if (e instanceof SignInRequiredError) { signOut(); return; }
                setUnavailable(e instanceof Error ? e.message : "On-call requests couldn’t be loaded.");
            }
        })();
        return () => controller.abort();
    }, [token, signOut]);

    const byKey = useMemo(() => new Map(services.map((s) => [s.key, s])), [services]);
    // who drives each on-call stop on this week's routes
    const driverOf = useMemo(() => {
        const out = new Map<string, string>();
        for (const r of plan?.routes ?? []) for (const d of r.drivers) for (const g of d.groups) {
            for (const oc of g.oncall ?? []) out.set(String(oc.id), d.name);
        }
        for (const r of plan?.routes ?? []) for (const g of r.unstaffed) {
            for (const oc of g.oncall ?? []) out.set(String(oc.id), "");
        }
        return out;
    }, [plan]);
    const frequent = useMemo(() => frequentServices(requests, today), [requests, today]);
    const shown = useMemo(() => [...requests]
        .filter((r) => r.status === "requested" || r.requested_for >= plusDays(today, -14))
        .sort((a, b) => (a.status === "requested" ? 0 : 1) - (b.status === "requested" ? 0 : 1) || a.requested_for.localeCompare(b.requested_for)),
    [requests, today]);
    const chosen = byKey.get(form.service_key);
    const isRollOff = /roll/i.test(chosen?.type ?? "");

    async function submit(event: FormEvent) {
        event.preventDefault();
        const fill = form.fill.trim() === "" ? null : Number(form.fill);
        const problem = checkRequest({ service_key: form.service_key, requested_for: form.requested_for, fill_percent: fill }, today);
        if (problem) { setMessage({ tone: "crit", text: problem }); return; }
        const service = byKey.get(form.service_key)!;
        const body = { service_key: form.service_key, requested_for: form.requested_for, note: form.note.trim() || null, fill_percent: isRollOff ? fill : null };
        setBusy(true);
        setMessage(null);
        try {
            setMessage({ tone: "good", text: "Saving the request…" });
            const result = await oncallApi.add(token, body);
            setRequests((rs) => [...rs, result.request]);
            const t = result.routes;
            setMessage({
                tone: t && t.unstaffed_stops ? "warn" : "good",
                text: `Requested ${service.location} for ${fmtDate(body.requested_for)}. ` + (result.on_routes
                    ? (t ? `Added to this week’s routes: ${t.stops - t.unstaffed_stops} of ${t.stops} stops covered.` : "Add your crew to put it on a route.")
                    : `It goes on the routes once it’s within ${ONCALL_DAYS_AHEAD} days.`),
            });
            if (result.on_routes && t) onRoutesChanged();
            setForm({ service_key: "", requested_for: "", note: "", fill: "" });
        } catch (e) {
            fail(e);
        } finally {
            setBusy(false);
        }
    }

    async function addEvent(ev: EventInput) {
        const n = ev.service_keys.length;
        setBusy(true);
        setMessage(null);
        try {
            setMessage({ tone: "good", text: "Saving the event’s pickups…" });
            const result = await oncallApi.addEvent(token, ev);
            setRequests((rs) => [...rs, ...result.requests]);
            const t = result.routes;
            setMessage({
                tone: t && t.unstaffed_stops ? "warn" : "good",
                text: `Added ${ev.name}: ${n} pickup${n === 1 ? "" : "s"} on ${fmtDate(result.pickup_date)}. ` + (result.on_routes
                    ? (t ? `On this week’s routes: ${t.stops - t.unstaffed_stops} of ${t.stops} stops covered.` : "Add your crew to put them on a route.")
                    : `They go on the routes once they’re within ${ONCALL_DAYS_AHEAD} days.`),
            });
            if (result.on_routes && t) onRoutesChanged();
            setAddingEvent(false);
        } catch (e) {
            fail(e);
        } finally {
            setBusy(false);
        }
    }

    async function setStatus(r: OnCallRequest, status: OnCallRequest["status"]) {
        setBusy(true);
        setMessage(null);
        try {
            const result = await oncallApi.setStatus(token, r.id, status);
            setRequests((rs) => rs.map((x) => (x.id === r.id ? result.request : x)));
            if (result.routes) onRoutesChanged();
        } catch (e) {
            fail(e);
        } finally {
            setBusy(false);
        }
    }

    const groups = [...new Set(services.map((s) => s.type || "On call"))].sort();

    return (
        <ChartCard
            id="oncall"
            title="On-call pickups"
            subtitle={`Roll-offs and event bins aren’t on a fixed day. Request a pickup for a date: anything within ${ONCALL_DAYS_AHEAD} days goes on that day’s routes and a driver is assigned.`}
            right={!unavailable && !addingEvent ? (
                <div className="filter-actions">
                    <button className="filter-reset export-button" type="button" disabled={busy || !services.length} onClick={() => setAddingEvent(true)}>
                        + Add event
                    </button>
                </div>
            ) : undefined}
            wide
        >
            {unavailable ? <p className="crew-banner warn" role="status">{unavailable}</p> : <>
                {message && <p className={`crew-banner ${message.tone}`} role={message.tone === "crit" ? "alert" : "status"}>{message.text}</p>}
                {frequent.length > 0 && (
                    <p className="crew-banner warn" role="status">
                        Requested {FREQUENT_MIN}+ times in {FREQUENT_WINDOW_DAYS} days, so a regular pickup day may be simpler:{" "}
                        {frequent.map((f) => `${f.location} (${STREAM[f.stream] ?? f.stream}, ${f.count}×)`).join(", ")}.
                    </p>
                )}
                <form className="oncall-form" onSubmit={(e) => void submit(e)} aria-label="Request an on-call pickup">
                    <label className="crew-field">
                        <span className="lbl">Bin or roll-off</span>
                        <select className="ctl" value={form.service_key} onChange={(e) => setForm({ ...form, service_key: e.target.value })}>
                            <option value="">Choose…</option>
                            {groups.map((g) => (
                                <optgroup key={g} label={g}>
                                    {services.filter((s) => (s.type || "On call") === g).map((s) => (
                                        <option key={s.key} value={s.key}>{s.location} · {STREAM[s.stream] ?? s.stream} · {s.containers} × {s.size}</option>
                                    ))}
                                </optgroup>
                            ))}
                        </select>
                    </label>
                    <label className="crew-field crew-field-narrow">
                        <span className="lbl">Date</span>
                        <input className="ctl" type="date" min={today} value={form.requested_for} onChange={(e) => setForm({ ...form, requested_for: e.target.value })} />
                    </label>
                    {isRollOff && (
                        <label className="crew-field crew-field-narrow" title="How full the roll-off is now (optional)">
                            <span className="lbl">How full (%)</span>
                            <input className="ctl" type="number" min={0} max={100} step={5} value={form.fill} onChange={(e) => setForm({ ...form, fill: e.target.value })} />
                        </label>
                    )}
                    <label className="crew-field">
                        <span className="lbl">Note (optional)</span>
                        <input className="ctl" maxLength={300} value={form.note} placeholder="e.g. after Saturday’s game"
                            onChange={(e) => setForm({ ...form, note: e.target.value })} />
                    </label>
                    <button className="filter-reset export-button" type="submit" disabled={busy || !services.length}>
                        {busy ? "Saving…" : "Request pickup"}
                    </button>
                </form>
                {chosen?.recommendation && <p className="muted">{chosen.recommendation}</p>}
                {addingEvent && (
                    <OnCallEventForm services={services} today={today} busy={busy} onSubmit={(ev) => void addEvent(ev)} onCancel={() => setAddingEvent(false)} />
                )}

                {shown.length ? (
                    <div className="tscroll">
                        <table>
                            <thead><tr><th>Date</th><th>Bin or roll-off</th><th>Note</th><th>Status</th><th>Driver</th><th /></tr></thead>
                            <tbody>
                                {shown.map((r) => {
                                    const state = requestState(r, today);
                                    const driver = driverOf.get(String(r.id));
                                    return (
                                        <tr key={String(r.id)} className={state === "cancelled" ? "crew-inactive" : undefined}>
                                            <td className="nowrap">{fmtDate(r.requested_for)}</td>
                                            <td>{r.location} <StreamTag stream={STREAM[r.stream] ?? (r.stream as CrewStream)} /></td>
                                            <td>{r.event_name && <span className="crew-ot" title={r.event_date ? `Event on ${fmtDate(r.event_date)}` : undefined}>Event</span>}{" "}
                                                {r.note || <span className="muted">—</span>}{r.fill_percent != null && <span className="muted"> · {r.fill_percent}% full</span>}</td>
                                            <td><span className={`oncall-state ${state}`}>{STATE_TEXT[state]}</span></td>
                                            <td>{state === "done" || state === "cancelled" ? <span className="muted">—</span>
                                                : driver ? driver
                                                    : driver === "" ? <span className="upload-bad">Nobody available</span>
                                                        : state === "upcoming" ? <span className="muted">From {fmtDate(plusDays(r.requested_for, -ONCALL_DAYS_AHEAD))}</span>
                                                            : <span className="muted">Not on routes yet</span>}</td>
                                            <td className="nowrap">
                                                {r.status === "requested" ? <>
                                                    <button className="btn" type="button" disabled={busy} onClick={() => void setStatus(r, "done")}>Done</button>{" "}
                                                    <button className="btn" type="button" disabled={busy} onClick={() => void setStatus(r, "cancelled")}>Cancel</button>
                                                </> : (
                                                    <button className="btn" type="button" disabled={busy} onClick={() => void setStatus(r, "requested")}>Reopen</button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="empty-state">No on-call pickups requested.</p>}
            </>}
        </ChartCard>
    );
}
