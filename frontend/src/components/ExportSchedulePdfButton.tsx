"use client";

import { useEffect, useState } from "react";
import { buildScheduleModel, scheduleFilename, type ScheduleRow } from "@/lib/scheduleReport";

type ScheduleElement = HTMLElement & { ready?: boolean; getSchedule?: () => ScheduleRow[] };

const findWidget = () => document.querySelector<ScheduleElement>("sac-pickup-schedule");

/** Downloads a PDF of the pickup schedule as it is edited on the page: lifts per day, highest-risk services, every service's days. */
export default function ExportSchedulePdfButton({ maxLiftsPerDay }: { maxLiftsPerDay?: number }) {
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");

    // The widget fetches its data after it mounts, so "sps-ready" always arrives after this listener is added.
    useEffect(() => {
        const onReady = () => setReady(true);
        const onEdit = () => setMessage("");
        document.addEventListener("sps-ready", onReady);
        document.addEventListener("sps-schedule-change", onEdit);
        if (findWidget()?.ready) onReady();
        return () => {
            document.removeEventListener("sps-ready", onReady);
            document.removeEventListener("sps-schedule-change", onEdit);
        };
    }, []);

    async function exportPdf() {
        const el = findWidget();
        const schedule = el?.getSchedule?.() ?? [];
        if (busy || !schedule.length) return;
        setBusy(true);
        setMessage("");
        try {
            const generatedAt = new Date();
            const model = buildScheduleModel(schedule, { generatedAt, maxLiftsPerDay });
            // Loaded on first use so the PDF library is not part of the page's initial download.
            const { createSchedulePdf } = await import("@/lib/schedulePdf");
            const url = URL.createObjectURL(createSchedulePdf(model));
            const link = document.createElement("a");
            link.href = url;
            link.download = scheduleFilename(generatedAt);
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
            setMessage(`PDF prepared · ${model.services} services.`);
        } catch (error) {
            console.warn("Schedule PDF export failed.", error);
            setMessage("Couldn’t create the PDF. Please try again.");
        } finally {
            setBusy(false);
        }
    }

    return <div className="filter-actions">
        <button className="filter-reset export-button" type="button" onClick={exportPdf}
            disabled={!ready || busy}
            title={ready ? "Download a PDF of this schedule, including your edits" : "Waiting for the schedule to load"}>
            {busy ? "Preparing…" : "Export PDF"}
        </button>
        {message && <span className="export-status" role="status">{message}</span>}
    </div>;
}
