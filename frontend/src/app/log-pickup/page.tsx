"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { fetchPickupOptions, savePickup, type PickupOptions, type PickupSubmission } from "@/lib/pickupApi";

function localTimeNow() {
    const date = new Date();
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function scheduledDate(value: number) {
    return new Date(value < 100_000_000_000 ? value * 1000 : value).toLocaleString();
}

export default function LogPickupPage() {
    const [options, setOptions] = useState<PickupOptions | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [savedId, setSavedId] = useState("");
    const [pending, setPending] = useState(false);
    const [locked, setLocked] = useState(false);
    const [binId, setBinId] = useState("");
    const [contaminated, setContaminated] = useState("");
    const [status, setStatus] = useState("Completed");
    const [includeCost, setIncludeCost] = useState(false);
    const formRef = useRef<HTMLFormElement>(null);
    const submission = useRef<PickupSubmission | null>(null);
    const saving = useRef(false);

    useEffect(() => {
        const controller = new AbortController();
        fetchPickupOptions(controller.signal).then((data) => {
            setOptions(data); setLoadError("");
        }).catch((reason: unknown) => {
            if (controller.signal.aborted) return;
            setLoadError(reason instanceof Error ? reason.message : "Could not load bins and scheduled services. Please retry.");
        });
        return () => controller.abort();
    }, [attempt]);

    // Populate the local time after the form mounts with its loaded options.
    useEffect(() => {
        if (!options) return;
        const input = formRef.current?.elements.namedItem("collectedAt") as HTMLInputElement | null;
        if (input && !input.value) input.value = localTimeNow();
    }, [options, savedId]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (saving.current) return;
        const form = event.currentTarget;
        if (!submission.current) {
            const data = new FormData(form);
            const collected = new Date(String(data.get("collectedAt")));
            if (!Number.isFinite(collected.getTime()) || collected.getTime() > Date.now()) {
                setError("Enter a valid service time that is not in the future."); return;
            }
            const costValue = String(data.get("costAmount") ?? "");
            if (includeCost && (!/^\d+(\.\d{1,2})?$/.test(costValue) || Number(costValue) > 21474836.47)) {
                setError("Enter a valid cost with up to two decimal places."); return;
            }
            submission.current = {
                submission_id: crypto.randomUUID(), dumpster_id: binId,
                driver_name: String(data.get("driver")).trim(), employee_id: String(data.get("employee") ?? "").trim() || null,
                collected_at: collected.toISOString(), fill_level: String(data.get("fillLevel")),
                contaminated: contaminated === "yes",
                contamination_category_id: contaminated === "yes" ? String(data.get("category")) : null,
                status, notes: String(data.get("notes") ?? "").trim() || null,
                photo_url: String(data.get("photoUrl") ?? "").trim() || null,
                schedule_id: data.get("schedule") ? Number(data.get("schedule")) : null,
                cost: includeCost ? { month: `${data.get("costMonth")}-01`, amount_cents: Math.round(Number(costValue) * 100) } : null,
            };
        }
        saving.current = true; setPending(true); setLocked(true); setError("");
        try {
            const result = await savePickup(submission.current);
            setSavedId(result.id);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "Could not save. Please retry.");
        } finally { saving.current = false; setPending(false); }
    }

    const bin = options?.bins.find((item) => item.id === binId);
    const schedules = options?.schedule.filter((item) => item.binId === binId) ?? [];

    return <main className="pickup-page">
        <p><Link href="/">Open dashboard</Link></p>
        <header className="pickup-heading"><h1>Log a pickup</h1><p>Record one bin service. Saved collections appear in the dashboard and records.</p></header>
        {savedId ? <section className="pickup-success" aria-live="polite">
                <h2>Collection saved</h2><p>Your submission is stored in the database and will appear when the dashboard loads.</p>
                <div className="pickup-actions"><Link className="btn" href="/records">View records</Link><Link className="btn" href="/">View dashboard</Link>
                    <button className="btn" onClick={() => { submission.current = null; setLocked(false); setSavedId(""); setBinId(""); setContaminated(""); setStatus("Completed"); setIncludeCost(false); setOptions(null); setAttempt((n) => n + 1); }}>Log another pickup</button></div>
            </section> : loadError ? <div className="pickup-notice" role="alert"><p>{loadError}</p><button className="btn" onClick={() => { setLoadError(""); setAttempt((n) => n + 1); }}>Retry loading</button></div>
                : !options ? <p role="status">Loading bins and scheduled services…</p>
                    : <form ref={formRef} onSubmit={submit} className="pickup-form" aria-busy={pending}>
                        <p className="pickup-help">Fields marked * are required. Dates and times use your device’s local timezone.</p>
                        <fieldset disabled={pending || locked}>
                            <legend>Service details</legend>
                            <div className="pickup-fields">
                                <label className="pickup-full">Bin *<select name="bin" required value={binId} onChange={(e) => setBinId(e.target.value)}>
                                    <option value="">Select a bin</option>{options.bins.map((item) => <option key={item.id} value={item.id}>{item.building ?? "Unknown building"} — {item.id} ({item.stream})</option>)}
                                </select></label>
                                {bin && <p className="pickup-bin-info pickup-full">{bin.building} · {bin.stream} · {bin.containerSize ?? "Size not recorded"}</p>}
                                <label className="pickup-full">Scheduled service<select key={binId} name="schedule" disabled={!binId} defaultValue="">
                                    <option value="">Unscheduled service — do not update a schedule</option>{schedules.map((item) => <option key={item.id} value={item.id}>{scheduledDate(item.scheduledAt)}{item.driver ? ` — ${item.driver}` : ""}</option>)}
                                </select><span className="pickup-help">Select the exact service this collection fulfills.</span></label>
                                <label>Driver name *<input name="driver" autoComplete="name" required maxLength={200} /></label>
                                <label>Employee ID<input name="employee" maxLength={200} /></label>
                                <label>Service date and time *<input name="collectedAt" type="datetime-local" required /></label>
                                <label>Service status *<select name="status" value={status} onChange={(e) => setStatus(e.target.value)}><option>Completed</option><option>Delayed</option><option>Incomplete</option></select><span className="pickup-help">Delayed means collected late. Incomplete leaves the scheduled service unfulfilled.</span></label>
                            </div>
                        </fieldset>
                        <fieldset disabled={pending || locked}>
                            <legend>Bin condition before collection</legend>
                            <div className="pickup-fields">
                                <label>Fill level *<select name="fillLevel" required defaultValue=""><option value="">Select fill level</option><option value="0">Empty (0%)</option>{[25, 50, 75, 100].map((n) => <option key={n} value={n}>{n}% full</option>)}<option value="overflow">Overflowing</option></select><span className="pickup-help">Overflowing means material outside the bin; recorded as 100% full plus overflow.</span></label>
                                <label>Contamination present? *<select required value={contaminated} onChange={(e) => setContaminated(e.target.value)}><option value="">Select Yes or No</option><option value="no">No</option><option value="yes">Yes</option></select></label>
                                {contaminated === "yes" && <label className="pickup-full">Contamination category *<select name="category" required defaultValue=""><option value="">Select a category</option>{options.categories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
                                <label className="pickup-full">Photo URL<input name="photoUrl" type="url" maxLength={2048} placeholder="https://…" /><span className="pickup-help">Optional link to an existing photo.</span></label>
                                <label className="pickup-full">Notes{status === "Incomplete" ? " *" : ""}<textarea name="notes" rows={3} maxLength={5000} required={status === "Incomplete"} placeholder={status === "Incomplete" ? "Explain why collection was incomplete" : "Access issues, contamination details, or other observations"} /></label>
                            </div>
                        </fieldset>
                        <fieldset disabled={pending || locked}>
                            <legend>Collection cost (optional)</legend>
                            <label className="pickup-checkbox"><input type="checkbox" checked={includeCost} onChange={(e) => setIncludeCost(e.target.checked)} /> Add a cost entry for this building</label>
                            <p className="pickup-help">Only enter a new charge. Do not repeat a monthly invoice on every pickup.</p>
                            {includeCost && <div className="pickup-fields"><label>Billing month *<input name="costMonth" type="month" required /></label><label>Amount (USD) *<input name="costAmount" type="number" min="0" max="21474836.47" step="0.01" required /></label></div>}
                        </fieldset>
                        {error && <div role="alert" className="pickup-error"><p>{error}</p><p>The submitted details are kept for a safe retry. If you need to change them, start a new submission after checking Records for a saved copy.</p></div>}
                        <div className="pickup-actions"><button className="auth-submit" type="submit" disabled={pending || !options.bins.length}>{pending ? "Saving collection…" : locked ? "Retry save" : "Save collection"}</button>
                            {locked && !pending && <button className="btn" type="button" onClick={() => { submission.current = null; setLocked(false); setError(""); }}>Edit submission</button>}
                        </div>
                    </form>}
    </main>;
}
