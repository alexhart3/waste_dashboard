"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "./AuthGate";
import ChartCard from "./ChartCard";
import ExportSchedulePdfButton from "./ExportSchedulePdfButton";
import PickupSchedule from "./PickupSchedule";
import { SignInRequiredError } from "@/lib/authApi";
import { sameSchedule, scheduleApi, type SavedSchedule, type ScheduleAssignment } from "@/lib/scheduleApi";
import { matchUpload, type Service, type UploadResult } from "@/lib/scheduleUpload";
import { readSpreadsheet } from "@/lib/readSpreadsheet";
import { resolvedSchedule } from "@/lib/scheduleState";

type Widget = HTMLElement & {
    ready?: boolean;
    data?: { schedule: (Service & { recommended_days: string })[] };
    getSchedule?: () => { key: string; days: string[] }[];
    setSchedule?: (list: ScheduleAssignment[]) => number;
};
type Banner = { tone: "good" | "warn" | "crit"; text: string; action?: "load-team" | "crew" | "retry-team" } | null;

const LOCAL_KEY = "sac-pickup-schedule"; // where the widget keeps this browser's edits
const findWidget = () => document.querySelector<Widget>("sac-pickup-schedule");
const current = (el: Widget): ScheduleAssignment[] => (el.getSchedule?.() ?? []).map((r) => ({ key: r.key, days: r.days }));
const modelDays = (el: Widget): ScheduleAssignment[] =>
    (el.data?.schedule ?? []).map((r) => ({ key: r.key, days: (r.recommended_days || "").split("/").filter(Boolean) }));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "");
const STREAM_LABEL: Record<string, string> = { Trash: "Landfill", Organics: "Compost", Recycling: "Recycling" };
const dayList = (days: string[]) => (days.length ? days.map((d) => d[0] + d.slice(1).toLowerCase()).join("/") : "none");
type Upload = UploadResult & { file: string; changes: { key: string; location: string; stream: string; from: string[]; to: string[] }[] };

const localSavedAt = () => {
    try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || "null")?.saved ?? null; } catch { return null; }
};

/**
 * The Schedule tab: the pickup-day planner plus the team schedule. Saving stores the days on the server for
 * everyone and re-plans the crew's routes on them; opening the tab loads the team schedule.
 */
export default function ScheduleWorkspace({ maxLiftsPerDay }: { maxLiftsPerDay: number }) {
    const { token, signOut } = useAuth();
    const [team, setTeam] = useState<SavedSchedule | null | undefined>(undefined); // undefined = not loaded yet
    const [widgetReady, setWidgetReady] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [banner, setBanner] = useState<Banner>(null);
    const [upload, setUpload] = useState<Upload | null>(null);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const fileInput = useRef<HTMLInputElement>(null);
    const baseline = useRef<ScheduleAssignment[] | null>(null); // what "no unsaved changes" means
    const applying = useRef(false);
    const reconciled = useRef(false);

    const fail = useCallback((e: unknown) => {
        if (e instanceof SignInRequiredError) { signOut(); return; }
        setBanner({ tone: "crit", text: e instanceof Error ? e.message : "Something went wrong. Please try again." });
    }, [signOut]);

    // load the team schedule
    useEffect(() => {
        const controller = new AbortController();
        scheduleApi.get(token, controller.signal)
            .then((saved) => setTeam(saved))
            .catch((e) => {
                if (controller.signal.aborted) return;
                if (e instanceof SignInRequiredError) { signOut(); return; }
                setBanner({ tone: "crit", text: `${e instanceof Error ? e.message : "Could not load the team schedule."} Retry before saving changes.`, action: "retry-team" });
            });
        return () => controller.abort();
    }, [token, signOut, loadAttempt]);

    // widget events: ready, and every edit
    useEffect(() => {
        const onReady = () => setWidgetReady(true);
        const onEdit = () => {
            const el = findWidget();
            if (applying.current || !el || !baseline.current) return;
            setDirty(!sameSchedule(current(el), baseline.current));
        };
        document.addEventListener("sps-ready", onReady);
        document.addEventListener("sps-schedule-change", onEdit);
        if (findWidget()?.ready) onReady();
        return () => {
            document.removeEventListener("sps-ready", onReady);
            document.removeEventListener("sps-schedule-change", onEdit);
        };
    }, []);

    const applyTeam = useCallback((saved: SavedSchedule) => {
        const el = findWidget();
        if (!el?.setSchedule) return;
        applying.current = true;
        try { el.setSchedule(resolvedSchedule(modelDays(el), saved.assignments)); } finally { applying.current = false; }
        baseline.current = current(el);
        setDirty(false);
    }, []);

    // once both are in: show the team schedule, unless this browser has newer unsaved edits
    useEffect(() => {
        const el = findWidget();
        if (!widgetReady || !el || reconciled.current) return;
        if (team === undefined) return;
        reconciled.current = true;
        if (team === null) {
            baseline.current = modelDays(el);
            setDirty(!sameSchedule(current(el), baseline.current));
            return;
        }
        const mine = current(el);
        const teamDays = resolvedSchedule(modelDays(el), team.assignments);
        if (sameSchedule(mine, teamDays)) {
            baseline.current = teamDays;
            setDirty(false);
            setBanner({ tone: "good", text: `Showing the team schedule saved ${when(team.saved_at)}.` });
        } else if (Date.parse(localSavedAt() ?? "") > Date.parse(team.saved_at ?? "")) {
            baseline.current = teamDays;
            setDirty(true);
            setBanner({ tone: "warn", text: `This browser has changes made after the team schedule was saved (${when(team.saved_at)}). Save them for the team, or load the team schedule.`, action: "load-team" });
        } else {
            applyTeam(team);
            setBanner({ tone: "good", text: `Loaded the team schedule saved ${when(team.saved_at)}.` });
        }
    }, [widgetReady, team, applyTeam]);

    async function onFile(file: File | undefined) {
        const el = findWidget();
        if (!file || !el?.data) return;
        setUpload(null);
        try {
            const result = matchUpload(await readSpreadsheet(file), el.data.schedule);
            const now = new Map(current(el).map((a) => [a.key, a.days]));
            const changes = result.matches
                .map((m) => ({ key: m.key, location: m.location, stream: m.stream, from: now.get(m.key) ?? [], to: m.days as string[] }))
                .filter((c) => c.from.join("/") !== c.to.join("/"));
            setUpload({ ...result, file: file.name, changes });
            setBanner(null);
        } catch (e) {
            setBanner({ tone: "crit", text: `${file.name}: ${e instanceof Error ? e.message : "couldn’t be read."}` });
        } finally {
            if (fileInput.current) fileInput.current.value = "";
        }
    }

    function applyUpload(thenSave: boolean) {
        const el = findWidget();
        if (!el?.setSchedule || !upload) return;
        el.setSchedule(upload.matches.map((m) => ({ key: m.key, days: m.days })));
        const n = upload.changes.length;
        setUpload(null);
        setBanner({ tone: "good", text: `Applied ${upload.file}: ${n} service${n === 1 ? "" : "s"} changed days. ` +
            (thenSave ? "Saving for the team…" : "Review the scheduler, then press Save schedule to share it and re-plan crew routes.") });
        if (thenSave) void save();
    }

    async function save() {
        const el = findWidget();
        if (!el || busy || team === undefined) return;
        setBusy(true);
        setBanner({ tone: "good", text: "Saving the schedule and re-planning crew routes…" });
        try {
            const result = await scheduleApi.save(token, current(el));
            setTeam(result.saved);
            baseline.current = resolvedSchedule(modelDays(el), result.saved.assignments);
            const newerEdits = !sameSchedule(current(el), baseline.current);
            setDirty(newerEdits);
            const r = result.routes;
            const routes = r
                ? ` Crew routes re-planned: ${r.stops - r.unstaffed_stops} of ${r.stops} stops covered` +
                  `${r.unstaffed_stops ? `, ${r.unstaffed_stops} with nobody available` : ""}` +
                  `${r.overtime_lifts ? `, ${r.overtime_lifts} overtime lifts` : ""}.`
                : result.planning_error ? ` The schedule was saved, but routes could not be updated: ${result.planning_error} Open Crew to retry route assignment.`
                    : " Add your crew on the Crew page to plan routes from it.";
            setBanner({
                tone: newerEdits || result.not_in_data || result.planning_error || (r && r.unstaffed_stops) ? "warn" : "good",
                text: `Saved for the team: ${result.changed_from_model} of ${result.services} services differ from the model's recommended days.${routes}`
                    + (newerEdits ? " Newer edits are still unsaved." : "")
                    + (result.not_in_data ? ` ${result.not_in_data} services were not found in the server's current data; update the backend schedule data.` : ""),
                action: "crew",
            });
        } catch (e) {
            fail(e);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="grid">
            <ChartCard
                title="Pickup schedule"
                subtitle={team
                    ? `Team schedule saved ${when(team.saved_at)}. The Crew page plans routes from it. Overflow risk is a model estimate, assuming bins average 70% full at pickup.`
                    : "Choose pickup days per service, then save them for the team; the Crew page plans routes from the saved days. Overflow risk is a model estimate, assuming bins average 70% full at pickup."}
                right={<div className="filter-actions">
                    {dirty && <span className="schedule-dirty" role="status">Unsaved changes</span>}
                    <input ref={fileInput} type="file" accept=".xlsx,.csv,.txt" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
                    <button className="filter-reset" type="button" onClick={() => fileInput.current?.click()} disabled={!widgetReady || busy}
                        title="Load pickup days from an Excel (.xlsx) or CSV file">
                        Upload schedule
                    </button>
                    <button className="filter-reset export-button" type="button" onClick={() => void save()}
                        disabled={busy || !widgetReady || team === undefined || (!dirty && team !== null)}
                        title={!dirty && team ? "No changes since the team schedule was saved" : "Save these days for everyone and re-plan crew routes"}>
                        {busy ? "Saving…" : "Save schedule"}
                    </button>
                    <ExportSchedulePdfButton maxLiftsPerDay={maxLiftsPerDay} />
                </div>}
                wide
            >
                {banner && (
                    <p className={`crew-banner ${banner.tone}`} role={banner.tone === "crit" ? "alert" : "status"}>
                        {banner.text}{" "}
                        {banner.action === "retry-team" && <button className="btn" type="button" onClick={() => { setBanner(null); setLoadAttempt((value) => value + 1); }}>Retry loading</button>}
                        {banner.action === "load-team" && team && (
                            <button className="auth-text-button" type="button" onClick={() => { applyTeam(team); setBanner({ tone: "good", text: "Loaded the team schedule." }); }}>
                                Load team schedule
                            </button>
                        )}
                        {banner.action === "crew" && <Link className="auth-text-button" href="/crew">Open the Crew page</Link>}
                    </p>
                )}
                {upload && (
                    <section className="upload-preview" aria-label="Uploaded schedule preview">
                        <h3>Uploaded: {upload.file}{upload.sheet ? ` · sheet “${upload.sheet}”` : ""}</h3>
                        <p className="muted">Read row {upload.headerRow} as the header: {upload.columns.join(", ")}.</p>
                        <p>
                            <b>{upload.matches.length}</b> of {upload.rows} rows matched a service: <b>{upload.changes.length}</b> change days,{" "}
                            {upload.matches.length - upload.changes.length} already match.
                            {upload.problems.length > 0 && <> <b className="upload-bad">{upload.problems.length}</b> row{upload.problems.length === 1 ? "" : "s"} skipped (below).</>}
                            {upload.duplicates > 0 && <> {upload.duplicates} service{upload.duplicates === 1 ? " was" : "s were"} listed twice; the last row is used.</>}
                            {" "}Services not in the file keep their current days.
                        </p>
                        {upload.changes.length > 0 && (
                            <div className="tscroll">
                                <table>
                                    <thead><tr><th>Building</th><th>Change (now → file)</th></tr></thead>
                                    <tbody>
                                        {upload.changes.slice(0, 12).map((c) => (
                                            <tr key={c.key}>
                                                <td>{c.location} <span className="muted">· {STREAM_LABEL[c.stream] ?? c.stream}</span></td>
                                                <td className="mono">{dayList(c.from)} → <b>{dayList(c.to)}</b></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {upload.changes.length > 12 && <p className="muted">…and {upload.changes.length - 12} more.</p>}
                            </div>
                        )}
                        {upload.problems.length > 0 && (
                            <details open={upload.matches.length === 0}>
                                <summary>Skipped rows ({upload.problems.length})</summary>
                                <ul>{upload.problems.slice(0, 20).map((p) => <li key={p.row}><span className="mono">Row {p.row}</span> {p.reason} <span className="muted">{p.text}</span></li>)}</ul>
                                {upload.problems.length > 20 && <p className="muted">…and {upload.problems.length - 20} more.</p>}
                            </details>
                        )}
                        <div className="crew-form-actions">
                            <button className="filter-reset export-button" type="button" disabled={!upload.changes.length || busy} onClick={() => applyUpload(false)}>
                                Apply to scheduler
                            </button>
                                                            <button className="btn" type="button" disabled={!upload.changes.length || busy} onClick={() => applyUpload(true)}>
                                    Apply and save for the team
                                </button>
                            <button className="btn" type="button" onClick={() => setUpload(null)}>Cancel</button>
                        </div>
                    </section>
                )}
                <PickupSchedule maxLiftsPerDay={maxLiftsPerDay} />
            </ChartCard>
        </div>
    );
}
