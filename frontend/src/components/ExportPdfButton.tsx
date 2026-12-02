"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "./AuthGate";
import { useDashboardData } from "./DashboardDataProvider";
import { restoreSession, restoreDemoSession, SignInRequiredError } from "@/lib/authApi";
import { buildReportModel, reportFilename } from "@/lib/pdfReport";

/** Downloads a PDF report of what the current filters show: summary, costs, missing invoices, follow-ups. */
export default function ExportPdfButton() {
    const { filteredPickups, filteredSchedule, costs, filters } = useDashboardData();
    const { token, demoMode, signOut } = useAuth();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState({ message: "", selection: "" });
    const selection = JSON.stringify(filters);
    const message = notice.selection === selection ? notice.message : "";
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);
    const empty = !filteredPickups.length && !filteredSchedule.length;

    async function exportPdf() {
        if (request.current || empty) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice({ message: "", selection });
        try {
            if (demoMode) restoreDemoSession(token);
            else await restoreSession(token, controller.signal);
            if (controller.signal.aborted) return;
            const model = buildReportModel({
                pickups: filteredPickups, schedule: filteredSchedule, costs, filters,
                generatedAt: new Date(), demo: demoMode,
            });
            // Loaded on first use so the PDF library is not part of the dashboard's initial download.
            const { createReportPdf } = await import("@/lib/pdfDocument");
            if (controller.signal.aborted) return;
            const url = URL.createObjectURL(createReportPdf(model));
            const link = document.createElement("a");
            link.href = url;
            link.download = reportFilename(filters, demoMode);
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
            const missing = model.missingCosts.length;
            setNotice({
                message: `PDF prepared${missing ? ` · ${missing} missing invoice${missing === 1 ? "" : "s"} flagged` : ""}.`,
                selection,
            });
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error instanceof SignInRequiredError) { signOut(); return; }
            console.warn("PDF export failed.", error);
            setNotice({ message: "Couldn’t create the PDF. Please try again.", selection });
        } finally {
            request.current = null;
            if (!controller.signal.aborted) setBusy(false);
        }
    }

    return <div className="export-control">
        <button className="filter-reset export-button" type="button" onClick={exportPdf}
            disabled={busy || empty}
            title={empty ? "No pickups match these filters" : "Download a PDF report of the current filters: costs, analytics, missing invoices and follow-ups"}>
            {busy ? "Preparing…" : "Export PDF"}
        </button>
        {message && <span className="export-status" role="status">{message}</span>}
    </div>;
}
