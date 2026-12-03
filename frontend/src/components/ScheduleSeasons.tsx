"use client";

import { useEffect, useState } from "react";
import { useAuth } from "./AuthGate";
import ScheduleWorkspace from "./ScheduleWorkspace";
import { SignInRequiredError } from "@/lib/authApi";
import { scheduleApi, type Season, type SeasonState } from "@/lib/scheduleApi";

const LABEL: Record<Season, string> = { semester: "Semester", break: "Summer & breaks" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium" }) : "");

/**
 * The Schedule tab: which season the crew runs ("Semester", or "Summer & breaks" with the model's summer days), and
 * the schedule for the season being viewed. Each season keeps its own saved team schedule, so the break schedule
 * can be prepared before the semester ends. Switching the crew's season re-plans the routes on it.
 */
export default function ScheduleSeasons({ maxLiftsPerDay }: { maxLiftsPerDay: number }) {
    const { token, signOut } = useAuth();
    const [current, setCurrent] = useState<SeasonState | null>(null);
    const [viewing, setViewing] = useState<Season | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "good" | "warn" | "crit"; text: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            let state: SeasonState = { season: "semester", set_at: null };
            try { state = await scheduleApi.season(token, controller.signal); } catch (e) {
                if (controller.signal.aborted) return;
                if (e instanceof SignInRequiredError) { signOut(); return; }
                // older server without seasons: the semester schedule, as before
            }
            if (controller.signal.aborted) return;
            setCurrent(state);
            setViewing(state.season);
        })();
        return () => controller.abort();
    }, [token, signOut]);

    async function switchTo(season: Season) {
        if (!current || busy) return;
        const other = LABEL[season].toLowerCase();
        if (!window.confirm(`Switch the crew to the ${other} schedule? Routes will be re-planned on its days, and the pickup review starts fresh from today.`)) return;
        setBusy(true);
        setMessage(null);
        try {
            setMessage({ tone: "good", text: "Switching and re-planning crew routes…" });
            const result = await scheduleApi.setSeason(token, season);
            setCurrent({ season: result.season, set_at: result.set_at });
            const r = result.routes;
            setMessage({
                tone: (r && r.unstaffed_stops) || result.planning_error ? "warn" : "good",
                text: `The crew now runs the ${other} schedule.` + (r ? ` Routes re-planned: ${r.stops - r.unstaffed_stops} of ${r.stops} stops covered.`
                    : result.planning_error ? ` Routes could not be updated: ${result.planning_error} Open Crew to retry.` : ""),
            });
            setViewing(season);
        } catch (e) {
            if (e instanceof SignInRequiredError) { signOut(); return; }
            setMessage({ tone: "crit", text: e instanceof Error ? e.message : "Couldn’t switch. Please try again." });
        } finally {
            setBusy(false);
        }
    }

    if (!current || !viewing) return <div className="grid"><section className="card wide"><p role="status">Loading the schedule…</p></section></div>;
    const other: Season = current.season === "break" ? "semester" : "break";

    return (
        <>
            <section className="season-bar" aria-label="Season">
                <div>
                    <span className="lbl">Crew is running</span>{" "}
                    <b>{LABEL[current.season]}</b>
                    {current.set_at && <span className="muted"> since {when(current.set_at)}</span>}
                </div>
                <div className="chip-row" role="group" aria-label="Schedule to view">
                    <span className="lbl">View</span>
                    {(["semester", "break"] as Season[]).map((s) => (
                        <button key={s} type="button" className={`chip${viewing === s ? " on" : ""}`} aria-pressed={viewing === s}
                            onClick={() => setViewing(s)}>
                            {LABEL[s]}{s === current.season ? " (now)" : ""}
                        </button>
                    ))}
                </div>
                <button className="btn" type="button" disabled={busy} onClick={() => void switchTo(other)}
                    title={`Routes use the ${LABEL[other].toLowerCase()} schedule from now on`}>
                    {busy ? "Switching…" : `Switch crew to ${LABEL[other]}`}
                </button>
            </section>
            {message && <p className={`crew-banner ${message.tone} season-message`} role={message.tone === "crit" ? "alert" : "status"}>{message.text}</p>}
            {viewing !== current.season && (
                <p className="crew-banner warn season-message" role="status">
                    You’re viewing the {LABEL[viewing].toLowerCase()} schedule. The crew runs {LABEL[current.season].toLowerCase()} right now, so saving
                    this one prepares it for when you switch; today’s routes don’t change.
                </p>
            )}
            <ScheduleWorkspace
                key={`${viewing}-${current.set_at ?? ""}`}
                maxLiftsPerDay={maxLiftsPerDay}
                season={viewing}
                isCurrentSeason={viewing === current.season}
                seasonSince={viewing === current.season ? current.set_at : null}
            />
        </>
    );
}
