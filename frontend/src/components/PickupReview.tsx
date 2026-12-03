"use client";

import { useMemo, useState } from "react";
import { useDashboardData } from "./DashboardDataProvider";
import { reviewPickups, RULES, type ReviewService, type ScheduleVersion, type Suggestion } from "@/lib/pickupReview";
import type { ScheduleAssignment } from "@/lib/scheduleApi";

const SKIP_KEY = "pickup-review-skipped"; // this browser's skipped suggestions: { "key|kind|days": skippedAtMs }
const DAY_MS = 86_400_000;
const STREAM_LABEL: Record<string, string> = { Trash: "Landfill", Organics: "Compost", Recycling: "Recycling" };
const dayList = (days: string[]) => (days.length ? days.map((d) => d[0] + d.slice(1).toLowerCase()).join("/") : "none");
const skipId = (s: Suggestion) => `${s.key}|${s.kind}|${s.to.join("/")}`;

function readSkips(): Record<string, number> {
    try { return JSON.parse(localStorage.getItem(SKIP_KEY) || "{}") ?? {}; } catch { return {}; }
}

/** A skipped add comes back after a week, a skipped cut after the next 4-week review. */
function stillSkipped(s: Suggestion, skips: Record<string, number>, now: number) {
    const at = skips[skipId(s)];
    if (!at) return false;
    return now - at < (s.kind === "add" ? RULES.addWindowDays : RULES.cutWindowDays) * DAY_MS;
}

type Props = {
    services: ReviewService[];
    currentDays: Map<string, string[]>;
    history: ScheduleVersion[];
    dataSince: string | null;
    now: number;
    busy: boolean;
    onApprove: (changes: ScheduleAssignment[], thenSave: boolean) => void;
};

/**
 * Pickup review on the Schedule tab: weekly adds for bins that keep coming back full, monthly cuts for bins
 * that have run light for 4 weeks, worked out from the fullness the crew logs. Approving puts the change in
 * the scheduler; saving shares it with the team and re-plans crew routes as usual.
 */
export default function PickupReview({ services, currentDays, history, dataSince, now, busy, onApprove }: Props) {
    const { allPickups, dataSource } = useDashboardData();
    const [skips, setSkips] = useState<Record<string, number>>(() => (typeof window === "undefined" ? {} : readSkips()));
    const [approved, setApproved] = useState<Set<string>>(new Set());

    const review = useMemo(
        () => reviewPickups({ services, currentDays, pickups: allPickups, history, dataSince, now }),
        [services, currentDays, allPickups, history, dataSince, now],
    );
    const visible = review.suggestions.filter((s) => !stillSkipped(s, skips, now));
    const actions = visible.filter((s) => s.kind === "add" || s.kind === "cut");
    const adds = actions.filter((s) => s.kind === "add");
    const cuts = actions.filter((s) => s.kind === "cut");
    const watch = visible.filter((s) => s.kind === "watch");
    const noData = review.suggestions.filter((s) => s.kind === "no-data").length;
    const pending = actions.filter((s) => !approved.has(skipId(s)));

    function skip(s: Suggestion) {
        const next = { ...readSkips(), [skipId(s)]: now };
        localStorage.setItem(SKIP_KEY, JSON.stringify(next));
        setSkips(next);
    }

    function approve(list: Suggestion[], thenSave: boolean) {
        if (!list.length) return;
        setApproved((prev) => new Set([...prev, ...list.map(skipId)]));
        onApprove(list.map((s) => ({ key: s.key, days: s.to })), thenSave);
    }

    if (dataSource === "error") {
        return <section className="review-panel" aria-label="Pickup review"><h3>Pickup review</h3>
            <p className="muted">Needs the logged pickups, and the server is offline.</p></section>;
    }

    const summary = [
        adds.length && `${adds.length} to add`,
        cuts.length && `${cuts.length} to cut`,
        watch.length && `${watch.length} running light`,
    ].filter(Boolean).join(" · ") || "no changes suggested";

    const row = (s: Suggestion) => {
        const done = approved.has(skipId(s));
        return (
            <tr key={s.key}>
                <td>
                    <span className={`review-kind ${s.kind}`}>{s.kind === "add" ? "Add" : "Cut"}</span>{" "}
                    {s.location} <span className="muted">· {STREAM_LABEL[s.stream] ?? s.stream}</span>
                </td>
                <td className="mono">{dayList(s.from)} → <b>{dayList(s.to)}</b></td>
                <td className="review-why">{s.reason}</td>
                <td className="review-actions">
                    {done ? <span className="muted">Approved</span> : <>
                        <button className="btn" type="button" disabled={busy} onClick={() => approve([s], false)}>Approve</button>
                        <button className="btn" type="button" disabled={busy} onClick={() => skip(s)}
                            title={s.kind === "add" ? "Hide for a week" : "Hide until the next 4-week review"}>Skip</button>
                    </>}
                </td>
            </tr>
        );
    };

    return (
        <details className="review-panel" open={actions.length > 0} aria-label="Pickup review">
            <summary>
                <h3>Pickup review</h3>
                <span className="muted">{summary}</span>
            </summary>
            <p className="muted">
                From the fullness the crew logs at each pickup ({review.matchedPickups} readings matched to services).
                Adds are checked weekly: {RULES.addMinFullPickups}+ pickups {RULES.fullAt}%+ full or overflowing in the last 7 days.
                Cuts are checked monthly: 4 weeks on the same days, nothing {RULES.fullAt}%+ full, and the audit threshold met.
                Approved changes go into the scheduler below; save the schedule to share them and re-plan crew routes.
            </p>
            {actions.length > 0 ? (
                <div className="tscroll">
                    <table className="review-table">
                        <thead><tr><th>Service</th><th>Days (now → suggested)</th><th>Why</th><th /></tr></thead>
                        <tbody>{actions.map(row)}</tbody>
                    </table>
                </div>
            ) : (
                <p>No changes to suggest right now.{allPickups.length === 0 ? " No pickups have been logged yet." : ""}</p>
            )}
            {pending.length > 1 && (
                <div className="crew-form-actions">
                    <button className="filter-reset export-button" type="button" disabled={busy} onClick={() => approve(pending, false)}>
                        Approve all {pending.length}
                    </button>
                    <button className="btn" type="button" disabled={busy} onClick={() => approve(pending, true)}>
                        Approve all and save for the team
                    </button>
                </div>
            )}
            {watch.length > 0 && (
                <details>
                    <summary>Running light, not ready to cut ({watch.length})</summary>
                    <ul>{watch.map((s) => (
                        <li key={s.key}>{s.location} <span className="muted">· {STREAM_LABEL[s.stream] ?? s.stream} · {dayList(s.from)}</span> — {s.reason}</li>
                    ))}</ul>
                </details>
            )}
            {(noData > 0 || review.unmatched.length > 0) && (
                <p className="muted">
                    {noData > 0 && <>{noData} of {services.length} services have no fullness logged in the last 4 weeks. </>}
                    {review.unmatched.length > 0 && <>Pickups for {review.unmatched.length} building and waste-stream pair{review.unmatched.length === 1 ? "" : "s"} couldn’t be matched to a scheduled service (below).</>}
                </p>
            )}
            {review.unmatched.length > 0 && (
                <details>
                    <summary>Unmatched pickups ({review.unmatched.length})</summary>
                    <ul>{review.unmatched.slice(0, 20).map((u) => (
                        <li key={`${u.building}|${u.stream}`}>{u.building} <span className="muted">· {u.stream} · {u.pickups} pickup{u.pickups === 1 ? "" : "s"}</span></li>
                    ))}</ul>
                    <p className="muted">Either the building name doesn’t match a location on the schedule, or that building has no scheduled service for that waste stream. To link a bin by hand, set its <code>service_key</code> (for example 201003-Trash) in the dumpsters table.</p>
                </details>
            )}
        </details>
    );
}
