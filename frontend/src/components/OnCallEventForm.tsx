"use client";

import { type FormEvent, useMemo, useState } from "react";
import StreamTag from "./StreamTag";
import type { CrewStream } from "@/lib/crewApi";
import { checkEvent, dayAfter, type OnCallService } from "@/lib/oncall";

const STREAM: Record<string, CrewStream> = { Trash: "Landfill", Organics: "Compost", Recycling: "Recycling" };
const fmtDate = (iso: string) => iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }) : "";

export type EventInput = { name: string; event_date: string; pickup_date: string | null; service_keys: string[]; note: string | null };

/**
 * Add event: name and date of a game, festival or move-in, and the bins it uses. Each chosen bin gets a pickup
 * request for the morning after (or the date picked), all at once. Bins are grouped by location; event and
 * temporary bins come first, roll-offs after.
 */
export default function OnCallEventForm({ services, today, busy, onSubmit, onCancel }: {
    services: OnCallService[];
    today: string;
    busy: boolean;
    onSubmit: (event: EventInput) => void;
    onCancel: () => void;
}) {
    const [name, setName] = useState("");
    const [eventDate, setEventDate] = useState("");
    const [pickupDate, setPickupDate] = useState(""); // "" = the morning after
    const [note, setNote] = useState("");
    const [chosen, setChosen] = useState<Set<string>>(new Set());
    const [error, setError] = useState("");

    // locations, event/temporary bins first, then roll-offs
    const locations = useMemo(() => {
        const byLocation = new Map<string, OnCallService[]>();
        for (const s of services) byLocation.set(s.location, [...(byLocation.get(s.location) ?? []), s]);
        const rank = (list: OnCallService[]) => (list.some((s) => /event|temp/i.test(s.type)) ? 0 : 1);
        return [...byLocation.entries()].sort((a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0]));
    }, [services]);

    const toggle = (keys: string[], on: boolean) => setChosen((prev) => {
        const next = new Set(prev);
        for (const k of keys) { if (on) next.add(k); else next.delete(k); }
        return next;
    });
    const effectivePickup = pickupDate || dayAfter(eventDate);

    function submit(e: FormEvent) {
        e.preventDefault();
        const body = { name: name.trim().replace(/\s+/g, " "), event_date: eventDate, pickup_date: pickupDate, service_keys: [...chosen] };
        const problem = checkEvent(body, today);
        if (problem) { setError(problem); return; }
        setError("");
        onSubmit({ ...body, pickup_date: pickupDate || null, note: note.trim() || null });
    }

    return (
        <form className="oncall-event" onSubmit={submit} aria-label="Add an event">
            <h3>Add event</h3>
            <p className="muted">The bins you pick get a pickup the morning after the event (Monday if that’s a Sunday), all at once.</p>
            <div className="oncall-form">
                <label className="crew-field">
                    <span className="lbl">Event</span>
                    <input className="ctl" value={name} maxLength={120} placeholder="e.g. Homecoming game" autoFocus onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="crew-field crew-field-narrow">
                    <span className="lbl">Event date</span>
                    <input className="ctl" type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
                </label>
                <label className="crew-field crew-field-narrow" title="Leave as is for the morning after">
                    <span className="lbl">Pickup date</span>
                    <input className="ctl" type="date" min={eventDate || today} value={effectivePickup} onChange={(e) => setPickupDate(e.target.value)} />
                </label>
                <label className="crew-field">
                    <span className="lbl">Note (optional)</span>
                    <input className="ctl" maxLength={300} value={note} placeholder="e.g. stadium lot gate C" onChange={(e) => setNote(e.target.value)} />
                </label>
            </div>
            {effectivePickup && <p className="muted">Pickup: <b>{fmtDate(effectivePickup)}</b>{!pickupDate && " (the morning after)"}.</p>}

            <fieldset className="oncall-bins">
                <legend className="lbl">Bins to pick up · {chosen.size} chosen</legend>
                {locations.map(([location, list]) => {
                    const keys = list.map((s) => s.key);
                    const all = keys.every((k) => chosen.has(k));
                    const some = !all && keys.some((k) => chosen.has(k));
                    return (
                        <div key={location} className="oncall-bin-row">
                            <label className="oncall-bin-location">
                                <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = some; }}
                                    onChange={(e) => toggle(keys, e.target.checked)} />
                                <b>{location}</b> <span className="muted">· {list[0].type}</span>
                            </label>
                            <span className="chip-row">
                                {list.map((s) => (
                                    <label key={s.key} className="chip">
                                        <input type="checkbox" checked={chosen.has(s.key)} onChange={(e) => toggle([s.key], e.target.checked)} />
                                        <StreamTag stream={STREAM[s.stream] ?? (s.stream as CrewStream)} />
                                        <span className="muted">{s.containers} × {s.size}</span>
                                    </label>
                                ))}
                            </span>
                        </div>
                    );
                })}
            </fieldset>
            {error && <p className="crew-error" role="alert">{error}</p>}
            <div className="crew-form-actions">
                <button className="filter-reset export-button" type="submit" disabled={busy}>
                    {busy ? "Saving…" : `Add event${chosen.size ? ` · ${chosen.size} pickup${chosen.size === 1 ? "" : "s"}` : ""}`}
                </button>
                <button className="btn" type="button" onClick={onCancel} disabled={busy}>Cancel</button>
            </div>
        </form>
    );
}
