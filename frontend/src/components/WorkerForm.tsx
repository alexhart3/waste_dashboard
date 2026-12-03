"use client";

import { type FormEvent, useState } from "react";
import { CREW_DAYS, CREW_STREAMS, DEFAULT_SHIFT, dayLabel, type CrewDay, type CrewStream, type Worker, type WorkerInput } from "@/lib/crewApi";
import { WASTE_STREAMS } from "@/lib/wasteStreams";

const empty: WorkerInput = {
    name: "", employee_id: null, streams: ["Landfill"], days: ["MON", "TUE", "WED", "THU", "FRI"], max_lifts_per_shift: 40, overtime_lifts: 10,
    shift_start: DEFAULT_SHIFT.start, shift_end: DEFAULT_SHIFT.end, active: true,
};

/** Add or edit one crew member: name, trucks they can drive, days they work and how many lifts fit in a shift. */
export default function WorkerForm({ worker, busy, onSave, onCancel }: {
    worker: Worker | null;
    busy: boolean;
    onSave: (input: WorkerInput) => void;
    onCancel: () => void;
}) {
    const [form, setForm] = useState<WorkerInput>(() => (worker ? {
        ...worker, overtime_lifts: worker.overtime_lifts ?? 0,
        shift_start: worker.shift_start || DEFAULT_SHIFT.start, shift_end: worker.shift_end || DEFAULT_SHIFT.end,
    } : { ...empty }));
    const [error, setError] = useState("");

    const toggle = <T extends string>(list: T[], value: T, order: readonly T[]) =>
        list.includes(value) ? list.filter((v) => v !== value) : order.filter((v) => v === value || list.includes(v));

    function submit(event: FormEvent) {
        event.preventDefault();
        const name = form.name.trim().replace(/\s+/g, " ");
        if (!name) return setError("Enter the worker’s name.");
        if (!form.streams.length) return setError("Pick at least one truck they can drive.");
        if (!form.days.length) return setError("Pick at least one day they work.");
        if (!Number.isInteger(form.max_lifts_per_shift) || form.max_lifts_per_shift < 1 || form.max_lifts_per_shift > 500) {
            return setError("Max lifts per shift must be a whole number from 1 to 500.");
        }
        if (!Number.isInteger(form.overtime_lifts) || form.overtime_lifts < 0 || form.overtime_lifts > 200) {
            return setError("Overtime lifts must be a whole number from 0 to 200.");
        }
        if (!/^\d{2}:\d{2}$/.test(form.shift_start) || !/^\d{2}:\d{2}$/.test(form.shift_end)) {
            return setError("Enter the shift’s start and end times.");
        }
        if (form.shift_start === form.shift_end) return setError("The shift has to end at a different time than it starts.");
        setError("");
        onSave({ ...form, name, employee_id: form.employee_id?.trim() || null });
    }

    return (
        <form className="crew-form" onSubmit={submit} aria-label={worker ? `Edit ${worker.name}` : "Add a worker"}>
            <div className="crew-form-row">
                <label className="crew-field">
                    <span className="lbl">Name</span>
                    <input className="ctl" value={form.name} maxLength={80} autoFocus
                        onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Bob Smith" />
                </label>
                <label className="crew-field">
                    <span className="lbl">Employee ID (optional)</span>
                    <input className="ctl" value={form.employee_id ?? ""} maxLength={40}
                        onChange={(e) => setForm({ ...form, employee_id: e.target.value })} />
                </label>
                <label className="crew-field crew-field-narrow">
                    <span className="lbl">Max lifts per shift</span>
                    <input className="ctl" type="number" min={1} max={500} step={1} value={form.max_lifts_per_shift}
                        onChange={(e) => setForm({ ...form, max_lifts_per_shift: Number(e.target.value) })} />
                </label>
                <label className="crew-field crew-field-narrow" title="When the crew is short, this person's route can grow by up to this many lifts in a day. 0 = never.">
                    <span className="lbl">Overtime lifts if short</span>
                    <input className="ctl" type="number" min={0} max={200} step={1} value={form.overtime_lifts}
                        onChange={(e) => setForm({ ...form, overtime_lifts: Number(e.target.value) })} />
                </label>
            </div>
            <div className="crew-form-row">
                <label className="crew-field crew-field-narrow" title="Routes only give this person stops whose pickup window falls in their hours.">
                    <span className="lbl">Shift starts</span>
                    <input className="ctl" type="time" step={900} value={form.shift_start} required
                        onChange={(e) => setForm({ ...form, shift_start: e.target.value })} />
                </label>
                <label className="crew-field crew-field-narrow">
                    <span className="lbl">Shift ends</span>
                    <input className="ctl" type="time" step={900} value={form.shift_end} required
                        onChange={(e) => setForm({ ...form, shift_end: e.target.value })} />
                </label>
            </div>
            <fieldset className="crew-field">
                <legend className="lbl">Trucks they can drive</legend>
                <div className="chip-row">
                    {CREW_STREAMS.map((s: CrewStream) => (
                        <label key={s} className="chip">
                            <input type="checkbox" checked={form.streams.includes(s)}
                                onChange={() => setForm({ ...form, streams: toggle(form.streams, s, CREW_STREAMS) })} />
                            <i className="sw" style={{ background: WASTE_STREAMS.find((w) => w.name === s)?.color }} aria-hidden="true" />
                            {s}
                        </label>
                    ))}
                </div>
            </fieldset>
            <fieldset className="crew-field">
                <legend className="lbl">Days they work</legend>
                <div className="chip-row">
                    {CREW_DAYS.map((d: CrewDay) => (
                        <label key={d} className="chip">
                            <input type="checkbox" checked={form.days.includes(d)}
                                onChange={() => setForm({ ...form, days: toggle(form.days, d, CREW_DAYS) })} />
                            {dayLabel[d]}
                        </label>
                    ))}
                </div>
            </fieldset>
            <label className="chip crew-active">
                <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                Active (gets routes)
            </label>
            {error && <p className="crew-error" role="alert">{error}</p>}
            <div className="crew-form-actions">
                <button className="filter-reset export-button" type="submit" disabled={busy}>
                    {busy ? "Saving…" : worker ? "Save changes" : "Add worker"}
                </button>
                <button className="btn" type="button" onClick={onCancel} disabled={busy}>Cancel</button>
            </div>
        </form>
    );
}
