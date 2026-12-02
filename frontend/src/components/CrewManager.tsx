"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./AuthGate";
import ChartCard from "./ChartCard";
import StreamTag from "./StreamTag";
import WorkerForm from "./WorkerForm";
import { SignInRequiredError } from "@/lib/authApi";
import { matchCrewUpload, type CrewRow, type CrewUploadResult } from "@/lib/crewUpload";
import { readSpreadsheet } from "@/lib/readSpreadsheet";
import {
    CREW_DAYS, CREW_DEMO_STORAGE_KEY, CREW_DEMO_URL, CREW_STREAMS, crewApi, dayLabel,
    type CrewDemo, type RouteStatus, type StaleReason, type Worker, type WorkerInput,
} from "@/lib/crewApi";

const REASON_TEXT: Record<StaleReason, string> = {
    none: "No routes have been assigned yet.",
    schedule: "The pickup schedule has changed since the routes were assigned (new data, or the team schedule was saved).",
    crew: "The crew has changed since the routes were assigned.",
};

const when = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "—";
const sameCrew = (a: Worker[], b: Worker[]) => {
    const key = (ws: Worker[]) => JSON.stringify([...ws].sort((x, y) => x.id.localeCompare(y.id))
        .map((w) => [w.id, w.streams, w.days, w.max_lifts_per_shift, w.overtime_lifts ?? 0, w.active]));
    return key(a) === key(b);
};

/** Crew list plus the OR-Tools route plan: who drives which truck each day, and each driver's stops in order. */
export default function CrewManager() {
    const { token, demoMode, signOut } = useAuth();
    const [workers, setWorkers] = useState<Worker[]>([]);
    const [status, setStatus] = useState<RouteStatus | null>(null);
    const [demo, setDemo] = useState<CrewDemo | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<"assign" | "save" | null>(null);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [editing, setEditing] = useState<Worker | "new" | null>(null);
    const [selected, setSelected] = useState<string>("");
    const [demoView, setDemoView] = useState<"full" | "short">("full");
    const [crewUpload, setCrewUpload] = useState<(CrewUploadResult & { file: string }) | null>(null);
    const [deactivateMissing, setDeactivateMissing] = useState(false);
    const crewFile = useRef<HTMLInputElement>(null);
    const autoAssigned = useRef(false);

    const fail = useCallback((e: unknown) => {
        if (e instanceof SignInRequiredError) { signOut(); return; }
        setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    }, [signOut]);

    const assign = useCallback(async (why: string) => {
        setBusy("assign");
        setError("");
        setNotice("Assigning routes with OR-Tools…");
        try {
            const next = await crewApi.assign(token);
            setStatus(next);
            const t = next.plan?.totals;
            const changed = t?.routes_with_new_driver;
            setNotice(`${why ? `${why} ` : ""}Routes updated${changed !== null && changed !== undefined ? ` · ${changed} truck-day${changed === 1 ? "" : "s"} changed driver` : ""}.`);
        } catch (e) {
            setNotice("");
            fail(e);
        } finally {
            setBusy(null);
        }
    }, [token, fail]);

    // ---------- load
    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                if (demoMode) {
                    const res = await fetch(CREW_DEMO_URL, { signal: controller.signal });
                    if (!res.ok) throw new Error("The sample crew could not be loaded.");
                    const sample: CrewDemo = await res.json();
                    let local = sample.workers;
                    try {
                        const saved = JSON.parse(localStorage.getItem(CREW_DEMO_STORAGE_KEY) || "null");
                        if (Array.isArray(saved)) local = saved;
                    } catch { /* storage blocked: use the sample crew */ }
                    setDemo(sample);
                    setWorkers(local);
                    setStatus({ plan: sample.plan, stale: !sameCrew(local, sample.workers), reasons: sameCrew(local, sample.workers) ? [] : ["crew"], dataGenerated: sample.plan.data_generated });
                } else {
                    const [list, routes] = await Promise.all([crewApi.workers(token, controller.signal), crewApi.routes(token, controller.signal)]);
                    setWorkers(list);
                    setStatus(routes);
                    // New data or crew edits made elsewhere: re-solve once, automatically.
                    if (routes.stale && list.some((w) => w.active) && !autoAssigned.current) {
                        autoAssigned.current = true;
                        const why = routes.reasons.includes("schedule") ? "New schedule data found." : routes.reasons.includes("crew") ? "Crew changed." : "First assignment.";
                        void assign(why);
                    }
                }
            } catch (e) {
                if (!controller.signal.aborted) fail(e);
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        })();
        return () => controller.abort();
    }, [demoMode, token, assign, fail]);

    // ---------- crew edits
    async function save(input: WorkerInput) {
        const current = editing;
        setBusy("save");
        setError("");
        try {
            if (demoMode) {
                const next = current && current !== "new"
                    ? workers.map((w) => (w.id === current.id ? { ...current, ...input } : w))
                    : [...workers, { ...input, id: `local-${Date.now()}` }];
                setWorkers(next);
                try { localStorage.setItem(CREW_DEMO_STORAGE_KEY, JSON.stringify(next)); } catch { /* this visit only */ }
                if (demo) setStatus((s) => s && { ...s, stale: !sameCrew(next, demo.workers), reasons: sameCrew(next, demo.workers) ? [] : ["crew"] });
                setEditing(null);
                setNotice(`${input.name} saved in this browser (demo mode).`);
            } else {
                const savedWorker = current && current !== "new"
                    ? await crewApi.updateWorker(token, current.id, input)
                    : await crewApi.addWorker(token, input);
                setWorkers(await crewApi.workers(token));
                setEditing(null);
                setBusy(null);
                await assign(`${savedWorker.name} saved.`);
            }
        } catch (e) {
            fail(e);
        } finally {
            setBusy((b) => (b === "save" ? null : b));
        }
    }

    async function remove(worker: Worker) {
        if (!window.confirm(`Remove ${worker.name} from the crew? Their routes will be reassigned.`)) return;
        setError("");
        try {
            if (demoMode) {
                const next = workers.filter((w) => w.id !== worker.id);
                setWorkers(next);
                try { localStorage.setItem(CREW_DEMO_STORAGE_KEY, JSON.stringify(next)); } catch { /* this visit only */ }
                if (demo) setStatus((s) => s && { ...s, stale: !sameCrew(next, demo.workers), reasons: sameCrew(next, demo.workers) ? [] : ["crew"] });
            } else {
                await crewApi.removeWorker(token, worker.id);
                setWorkers(await crewApi.workers(token));
                await assign(`${worker.name} removed.`);
            }
        } catch (e) {
            fail(e);
        }
    }

    function showDemo(view: "full" | "short") {
        if (!demo) return;
        setDemoView(view);
        setEditing(null);
        setNotice("");
        if (view === "short" && demo.short) {
            setWorkers(demo.short.workers);
            setStatus({ plan: demo.short.plan, stale: false, reasons: [], dataGenerated: demo.short.plan.data_generated });
        } else {
            setWorkers(demo.workers);
            setStatus({ plan: demo.plan, stale: false, reasons: [], dataGenerated: demo.plan.data_generated });
        }
    }

    // ---------- staff list upload
    async function onCrewFile(file: File | undefined) {
        if (!file) return;
        setCrewUpload(null);
        setDeactivateMissing(false);
        setEditing(null);
        setError("");
        try {
            setCrewUpload({ ...matchCrewUpload(await readSpreadsheet(file), workers), file: file.name });
        } catch (e) {
            setError(`${file.name}: ${e instanceof Error ? e.message : "couldn’t be read."}`);
        } finally {
            if (crewFile.current) crewFile.current.value = "";
        }
    }

    async function applyCrewUpload() {
        if (!crewUpload) return;
        const input = (r: CrewRow): WorkerInput => ({
            name: r.name, employee_id: r.employee_id, streams: r.streams, days: r.days,
            max_lifts_per_shift: r.max_lifts_per_shift, overtime_lifts: r.overtime_lifts, active: r.active,
        });
        const adds = crewUpload.added.map((c) => input(c.row));
        const updates = crewUpload.updated.map((c) => ({ ...input(c.row), id: c.existing!.id }));
        const off = deactivateMissing ? crewUpload.notInFile.map((w) => w.id) : [];
        const summary = `${adds.length} added, ${updates.length} updated${off.length ? `, ${off.length} marked inactive` : ""}`;
        setBusy("save");
        setError("");
        try {
            if (demoMode) {
                const byId = new Map(updates.map((u) => [u.id, u]));
                const next = [
                    ...workers.map((w) => byId.has(w.id) ? { ...w, ...byId.get(w.id)! } : off.includes(w.id) ? { ...w, active: false } : w),
                    ...adds.map((a, i) => ({ ...a, id: `local-${Date.now()}-${i}` })),
                ];
                setWorkers(next);
                try { localStorage.setItem(CREW_DEMO_STORAGE_KEY, JSON.stringify(next)); } catch { /* this visit only */ }
                if (demo) setStatus((st) => st && { ...st, stale: true, reasons: ["crew"] });
                setNotice(`${crewUpload.file}: ${summary} (in this browser, demo mode).`);
            } else {
                setNotice("Saving the crew list and re-planning routes with OR-Tools…");
                const result = await crewApi.importWorkers(token, [...adds, ...updates], off);
                setWorkers(result.workers);
                if (result.plan) setStatus({ plan: result.plan, stale: false, reasons: [], dataGenerated: result.plan.data_generated });
                const t = result.plan?.totals;
                setNotice(`${crewUpload.file}: ${summary}.` + (t ? ` Routes re-planned: ${t.stops - t.unstaffed_stops} of ${t.stops} stops covered.` : ""));
            }
            setCrewUpload(null);
        } catch (e) {
            setNotice("");
            fail(e);
        } finally {
            setBusy(null);
        }
    }

    function resetDemo() {
        if (!demo) return;
        setDemoView("full");
        try { localStorage.removeItem(CREW_DEMO_STORAGE_KEY); } catch { /* ignore */ }
        setWorkers(demo.workers);
        setStatus({ plan: demo.plan, stale: false, reasons: [], dataGenerated: demo.plan.data_generated });
        setNotice("Sample crew restored.");
    }

    // ---------- derived
    const plan = status?.plan ?? null;
    const sheets = useMemo(() => new Map((plan?.workers ?? []).map((s) => [s.worker_id, s])), [plan]);
    const routeAt = (day: string, stream: string) => plan?.routes.find((r) => r.day === day && r.stream === stream);
    const days = CREW_DAYS.filter((d) => plan?.routes.some((r) => r.day === d));
    const sheetId = selected && sheets.has(selected) ? selected : plan?.workers.find((w) => w.shifts.length)?.worker_id ?? "";
    const sheet = sheets.get(sheetId);
    const canAssign = !demoMode && workers.some((w) => w.active) && busy === null;

    if (loading) return <div className="grid"><section className="card wide"><p role="status">Loading crew and routes…</p></section></div>;

    return (
        <div className="grid">
            <ChartCard
                title="Routes this week"
                subtitle={plan
                    ? `Assigned by ${plan.solver.name} on ${when(plan.created_at)} from ${plan.saved_schedule
                        ? `the team schedule saved ${when(plan.saved_schedule.saved_at)} (${plan.saved_schedule.changed_from_model} service${plan.saved_schedule.changed_from_model === 1 ? "" : "s"} moved from the model's days)`
                        : "the model's recommended days"}, schedule data of ${plan.data_generated ?? "—"}. Each cell is one truck: who drives it and how many container lifts.`
                    : "Add your crew below, then assign routes."}
                right={<div className="filter-actions">
                    <button className="filter-reset export-button" type="button" disabled={!canAssign}
                        onClick={() => void assign("")}
                        title={demoMode ? "Assigning routes runs OR-Tools on the server; turn off demo mode and sign in." : "Re-solve the week’s routes for the current crew and schedule"}>
                        {busy === "assign" ? "Assigning…" : "Assign routes"}
                    </button>
                </div>}
                wide
            >
                {demoMode && demo?.short && (
                    <div className="crew-demo-switch" role="group" aria-label="Sample week">
                        <span className="lbl">Sample week</span>
                        <button type="button" className={`chip${demoView === "full" ? " on" : ""}`} aria-pressed={demoView === "full"}
                            onClick={() => showDemo("full")}>Full crew</button>
                        <button type="button" className={`chip${demoView === "short" ? " on" : ""}`} aria-pressed={demoView === "short"}
                            onClick={() => showDemo("short")}>{demo.short.label}</button>
                    </div>
                )}
                {status?.stale && (
                    <p className="crew-banner warn" role="status">
                        {status.reasons.map((r) => REASON_TEXT[r]).join(" ")}{" "}
                        {demoMode
                            ? "Demo mode can’t re-solve routes (OR-Tools runs on the server), so these are the sample crew’s routes."
                            : busy === "assign" ? "Updating now…" : "Press Assign routes to update them."}
                        {demoMode && <> <button className="auth-text-button" type="button" onClick={resetDemo}>Restore sample crew</button></>}
                    </p>
                )}
                {plan && plan.totals.unstaffed_stops > 0 && (
                    <p className="crew-banner crit" role="alert">
                        {plan.totals.unstaffed_stops} stop{plan.totals.unstaffed_stops === 1 ? "" : "s"} ({plan.totals.unstaffed_lifts} lifts) have nobody available.
                        Add a worker who can drive that truck on that day, or raise someone’s max lifts per shift or overtime lifts.
                    </p>
                )}
                {plan && ((plan.totals.overtime_lifts ?? 0) > 0 || (plan.totals.two_truck_days ?? 0) > 0) && (
                    <p className="crew-banner warn" role="status">
                        Short-staffed: routes were made bigger to cover every stop.
                        {(plan.totals.overtime_lifts ?? 0) > 0 && <> {plan.totals.workers_on_overtime} {plan.totals.workers_on_overtime === 1 ? "person works" : "people work"} overtime ({plan.totals.overtime_lifts} extra lifts this week).</>}
                        {(plan.totals.two_truck_days ?? 0) > 0 && <> {plan.totals.two_truck_days} time{plan.totals.two_truck_days === 1 ? "" : "s"} a driver runs two trucks in one day.</>}
                        {" "}Marked <span className="crew-ot">OT</span> and <span className="crew-ot">2 trucks</span> below.
                    </p>
                )}
                {notice && <p className="crew-banner good" role="status">{notice}</p>}
                {error && <p className="crew-banner crit" role="alert">{error}</p>}

                {plan ? (
                    <div className="tscroll">
                        <table className="crew-week">
                            <thead>
                                <tr><th>Truck</th>{days.map((d) => <th key={d}>{dayLabel[d]}</th>)}</tr>
                            </thead>
                            <tbody>
                                {CREW_STREAMS.map((s) => (
                                    <tr key={s}>
                                        <th scope="row"><StreamTag stream={s} /></th>
                                        {days.map((d) => {
                                            const r = routeAt(d, s);
                                            if (!r) return <td key={d} className="muted">—</td>;
                                            const missing = r.unstaffed.reduce((a, g) => a + g.lifts, 0);
                                            return (
                                                <td key={d}>
                                                    {r.drivers.map((drv) => (
                                                        <button key={drv.worker_id} type="button"
                                                            className={`crew-driver${drv.worker_id === sheetId ? " on" : ""}`}
                                                            onClick={() => setSelected(drv.worker_id)}>
                                                            <span>{drv.name}
                                                                {(drv.day_overtime ?? 0) > 0 && <span className="crew-ot" title={`${drv.day_lifts} lifts that day, ${drv.day_overtime} over their normal max`}>+{drv.day_overtime} OT</span>}
                                                                {(drv.trucks_that_day ?? 1) > 1 && <span className="crew-ot" title="Runs two trucks this day">2 trucks</span>}
                                                            </span>
                                                            <span className="mono">{drv.lifts}</span>
                                                        </button>
                                                    ))}
                                                    {missing > 0 && <span className="crew-unstaffed">Nobody · <span className="mono">{missing}</span></span>}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="empty-state">No routes yet.</p>}
            </ChartCard>

            <ChartCard
                title="Crew"
                subtitle={demoMode ? "Sample crew. Changes stay in this browser." : "Everyone who can be given a route. Saving a change re-assigns the routes."}
                right={<div className="filter-actions">
                    <input ref={crewFile} type="file" accept=".xlsx,.csv,.txt" hidden onChange={(e) => void onCrewFile(e.target.files?.[0])} />
                    <button className="btn" type="button" onClick={() => crewFile.current?.click()} disabled={busy !== null}
                        title="Add or update many people from an Excel (.xlsx) or CSV staff list">Upload crew</button>
                    {editing === null && <button className="btn" type="button" onClick={() => setEditing("new")}>Add worker</button>}
                </div>}
                wide
            >
                {crewUpload && (
                    <section className="upload-preview" aria-label="Uploaded crew list preview">
                        <h3>Uploaded: {crewUpload.file}{crewUpload.sheet ? ` · sheet “${crewUpload.sheet}”` : ""}</h3>
                        <p className="muted">Read row {crewUpload.headerRow} as the header: {crewUpload.columns.join(", ")}.</p>
                        {crewUpload.defaults.map((d) => <p key={d} className="muted">Note: {d}.</p>)}
                        <p>
                            <b>{crewUpload.added.length}</b> new, <b>{crewUpload.updated.length}</b> with changes, {crewUpload.unchanged.length} unchanged
                            {crewUpload.problems.length > 0 && <>, <b className="upload-bad">{crewUpload.problems.length}</b> row{crewUpload.problems.length === 1 ? "" : "s"} skipped (below)</>}.
                        </p>
                        {(crewUpload.added.length > 0 || crewUpload.updated.length > 0) && (
                            <div className="tscroll">
                                <table>
                                    <thead><tr><th>Person</th><th>What happens</th></tr></thead>
                                    <tbody>
                                        {crewUpload.added.map((c) => (
                                            <tr key={`a${c.row.row}`}>
                                                <td><b>{c.row.name}</b> <span className="crew-ot">new</span></td>
                                                <td>{c.row.streams.join(", ")} · {c.row.days.map((d) => dayLabel[d]).join(" ")} · max {c.row.max_lifts_per_shift}, +{c.row.overtime_lifts} OT{c.row.active ? "" : " · inactive"}</td>
                                            </tr>
                                        ))}
                                        {crewUpload.updated.map((c) => (
                                            <tr key={`u${c.row.row}`}><td><b>{c.existing!.name}</b></td><td>{c.changes.join("; ")}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        {crewUpload.notInFile.length > 0 && (
                            <label className="chip crew-active">
                                <input type="checkbox" checked={deactivateMissing} onChange={(e) => setDeactivateMissing(e.target.checked)} />
                                Mark the {crewUpload.notInFile.length} {crewUpload.notInFile.length === 1 ? "person" : "people"} not in this file as inactive
                                ({crewUpload.notInFile.map((w) => w.name).join(", ")})
                            </label>
                        )}
                        {crewUpload.problems.length > 0 && (
                            <details open={!crewUpload.added.length && !crewUpload.updated.length}>
                                <summary>Skipped rows ({crewUpload.problems.length})</summary>
                                <ul>{crewUpload.problems.slice(0, 20).map((p) => <li key={p.row}><span className="mono">Row {p.row}</span> {p.reason} <span className="muted">{p.text}</span></li>)}</ul>
                            </details>
                        )}
                        <div className="crew-form-actions">
                            <button className="filter-reset export-button" type="button" onClick={() => void applyCrewUpload()}
                                disabled={busy !== null || (!crewUpload.added.length && !crewUpload.updated.length && !deactivateMissing)}>
                                {busy === "save" ? "Saving…" : demoMode ? "Apply (this browser)" : "Apply and re-plan routes"}
                            </button>
                            <button className="btn" type="button" onClick={() => setCrewUpload(null)} disabled={busy !== null}>Cancel</button>
                        </div>
                    </section>
                )}
                {editing !== null && (
                    <WorkerForm key={editing === "new" ? "new" : editing.id} worker={editing === "new" ? null : editing}
                        busy={busy === "save"} onSave={(w) => void save(w)} onCancel={() => setEditing(null)} />
                )}
                {workers.length ? (
                    <div className="tscroll">
                        <table>
                            <thead><tr><th>Name</th><th>Trucks</th><th>Days</th><th>Max / shift</th><th>Overtime</th><th>This week</th><th /></tr></thead>
                            <tbody>
                                {[...workers].sort((a, b) => a.name.localeCompare(b.name)).map((w) => {
                                    const s = sheets.get(w.id);
                                    return (
                                        <tr key={w.id} className={w.active ? undefined : "crew-inactive"}>
                                            <td>
                                                <button type="button" className="crew-name" onClick={() => setSelected(w.id)}>{w.name}</button>
                                                {!w.active && <span className="muted"> · inactive</span>}
                                                {w.employee_id && <div className="muted mono">{w.employee_id}</div>}
                                            </td>
                                            <td>{w.streams.join(", ")}</td>
                                            <td className="nowrap">{w.days.map((d) => dayLabel[d]).join(" ")}</td>
                                            <td className="mono">{w.max_lifts_per_shift}</td>
                                            <td className="mono">{w.overtime_lifts ? `+${w.overtime_lifts}` : <span className="muted">none</span>}</td>
                                            <td className="nowrap">{s ? <>{`${s.shifts.length} shift${s.shifts.length === 1 ? "" : "s"} · ${s.lifts} lifts`}
                                                {(s.overtime_lifts ?? 0) > 0 && <span className="crew-ot">+{s.overtime_lifts} OT</span>}</> : <span className="muted">not in plan</span>}</td>
                                            <td className="nowrap">
                                                <button className="btn" type="button" onClick={() => setEditing(w)} disabled={busy !== null}>Edit</button>{" "}
                                                <button className="btn" type="button" onClick={() => void remove(w)} disabled={busy !== null}>Remove</button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="empty-state">No workers yet. Add the first one to assign routes.</p>}
            </ChartCard>

            <ChartCard
                title="Route sheet"
                subtitle="One driver’s week, stops in order. Order is by time window, then building: the data has no addresses, so it is not a driving-distance order."
                right={plan?.workers.length ? (
                    <label className="crew-pick">
                        <span className="lbl">Driver</span>
                        <select className="ctl" value={sheetId} onChange={(e) => setSelected(e.target.value)}>
                            {plan.workers.map((w) => <option key={w.worker_id} value={w.worker_id}>{w.name}</option>)}
                        </select>
                    </label>
                ) : undefined}
                wide
            >
                {sheet ? (sheet.shifts.length ? (
                    <div className="crew-sheet">
                        {sheet.shifts.map((sh) => (
                            <section key={`${sh.day}-${sh.stream}`} className="crew-shift">
                                <h3><span>{dayLabel[sh.day]}</span> <StreamTag stream={sh.stream} />
                                    <span className="muted"> · {sh.groups.length} stops · {sh.lifts} lifts</span>
                                    {(sh.trucks_that_day ?? 1) > 1 && <span className="crew-ot">2 trucks today · {sh.day_lifts} lifts in all</span>}
                                    {(sh.day_overtime ?? 0) > 0 && <span className="crew-ot">{sh.day_lifts} of {sheet.max_lifts_per_shift} · +{sh.day_overtime} overtime</span>}</h3>
                                <ol>
                                    {sh.groups.map((g) => (
                                        <li key={g.id}>
                                            <span className="mono crew-time">{g.time_window}</span>
                                            <span className="crew-stop">{g.location}</span>
                                            <span className="muted">{g.stops.map((s) => `${s.containers} × ${s.size}`).join(", ")} · acct {g.stops.map((s) => s.account).join(", ")}</span>
                                        </li>
                                    ))}
                                </ol>
                            </section>
                        ))}
                    </div>
                ) : <p className="empty-state">{sheet.name} has no routes this week. Their trucks and days are covered by others, or they are needed only if someone is out.</p>)
                    : <p className="empty-state">Pick a driver to see their stops.</p>}
            </ChartCard>
        </div>
    );
}
