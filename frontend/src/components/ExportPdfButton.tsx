"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "./AuthGate";
import { useDashboardData } from "./DashboardDataProvider";
import { restoreSession, SignInRequiredError } from "@/lib/authApi";
import {
    clampBlankRows, DEFAULT_BLANK_ROWS, DRAFT_KEY, emptyRow, MAX_ROWS, rowProblems, startingRows, type InvoiceRow,
} from "@/lib/invoiceRows";
import { buildReportModel, reportFilename } from "@/lib/pdfReport";

type Draft = { rows: InvoiceRow[]; blankRows: number };

function readDraft(): Draft | null {
    try {
        const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
        return d && Array.isArray(d.rows) ? { rows: d.rows, blankRows: clampBlankRows(Number(d.blankRows)) } : null;
    } catch { return null; }
}
function saveDraft(d: Draft) {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { /* storage blocked: this export only */ }
}

const COLUMNS: { key: keyof InvoiceRow; label: string; type?: string; placeholder?: string; width: string }[] = [
    { key: "building", label: "Location", placeholder: "Building", width: "22%" },
    { key: "month", label: "Month", type: "month", width: "13%" },
    { key: "invoice", label: "Invoice #", width: "14%" },
    { key: "amount", label: "Amount $", placeholder: "0.00", width: "11%" },
    { key: "received", label: "Received", type: "date", width: "14%" },
    { key: "initials", label: "Initials", width: "8%" },
];

/**
 * Export PDF: first a step to edit the "Invoice record" rows (the missing invoices the report found, plus rows you add)
 * and how many blank rows to print, then the download. Rows are kept in this browser as a draft between exports.
 */
export default function ExportPdfButton() {
    const { filteredPickups, filteredSchedule, costs, filters, options } = useDashboardData();
    const { token, signOut } = useAuth();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState({ message: "", selection: "" });
    const [rows, setRows] = useState<InvoiceRow[]>([]);
    const [blankRows, setBlankRows] = useState(DEFAULT_BLANK_ROWS);
    const [missingCount, setMissingCount] = useState(0);
    const [showProblems, setShowProblems] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const selection = JSON.stringify(filters);
    const message = notice.selection === selection ? notice.message : "";
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);
    const empty = !filteredPickups.length && !filteredSchedule.length;
    const problems = rowProblems(rows);

    const model = () => buildReportModel({ pickups: filteredPickups, schedule: filteredSchedule, costs, filters, generatedAt: new Date(), demo: false });

    function open() {
        if (empty) return;
        const missing = model().missingCosts;
        const draft = readDraft();
        setRows(startingRows(missing, draft?.rows ?? null));
        setBlankRows(draft?.blankRows ?? DEFAULT_BLANK_ROWS);
        setMissingCount(missing.length);
        setShowProblems(false);
        dialog.current?.showModal();
    }

    const update = (id: string, key: keyof InvoiceRow, value: string) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, [key]: value } : r)));
    const addRow = () => setRows((rs) => (rs.length >= MAX_ROWS ? rs : [...rs, emptyRow()]));
    const removeRow = (id: string) => setRows((rs) => rs.filter((r) => r.id !== id));

    async function exportPdf() {
        if (request.current || empty) return;
        if (problems.size) { setShowProblems(true); return; }
        const blank = clampBlankRows(blankRows);
        saveDraft({ rows, blankRows: blank });
        dialog.current?.close();
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setNotice({ message: "", selection });
        try {
            await restoreSession(token, controller.signal);
            if (controller.signal.aborted) return;
            const report = model();
            // Loaded on first use so the PDF library is not part of the dashboard's initial download.
            const { createReportPdf } = await import("@/lib/pdfDocument");
            if (controller.signal.aborted) return;
            const url = URL.createObjectURL(createReportPdf(report, { rows, blankRows: blank }));
            const link = document.createElement("a");
            link.href = url;
            link.download = reportFilename(filters, false);
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
            const missing = report.missingCosts.length;
            setNotice({
                message: `PDF prepared · ${rows.length} invoice row${rows.length === 1 ? "" : "s"} + ${blank} blank` +
                    `${missing ? ` · ${missing} missing invoice${missing === 1 ? "" : "s"} flagged` : ""}.`,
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
        <button className="filter-reset export-button" type="button" onClick={open}
            disabled={busy || empty}
            title={empty ? "No pickups match these filters" : "Download a PDF report of the current filters: costs, analytics, missing invoices and follow-ups"}>
            {busy ? "Preparing…" : "Export PDF"}
        </button>
        {message && <span className="export-status" role="status">{message}</span>}

        <dialog ref={dialog} className="invoice-dialog" aria-labelledby="invoice-dialog-title">
            <form method="dialog" onSubmit={(e) => { e.preventDefault(); void exportPdf(); }}>
                <h2 id="invoice-dialog-title">Invoice rows for the PDF</h2>
                <p className="muted">
                    The PDF ends with an Invoice record page you can type into or print. It lists these rows, then the blank rows,
                    over as many pages as needed. {missingCount > 0
                        ? `${missingCount} missing invoice${missingCount === 1 ? " is" : "s are"} filled in from the report.`
                        : "The report found no missing invoices for these dates."} Your rows are kept in this browser for next time.
                </p>
                <datalist id="invoice-buildings">{options.buildings.map((b) => <option key={b} value={b} />)}</datalist>
                <div className="tscroll invoice-rows">
                    <table>
                        <thead>
                            <tr>{COLUMNS.map((c) => <th key={c.key} style={{ width: c.width }}>{c.label}</th>)}<th>Expected</th><th /></tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <tr key={r.id} className={problems.has(r.id) && showProblems ? "invoice-bad" : undefined}>
                                    {COLUMNS.map((c) => (
                                        <td key={c.key}>
                                            <input className="ctl" type={c.type ?? "text"} value={String(r[c.key] ?? "")} placeholder={c.placeholder}
                                                list={c.key === "building" ? "invoice-buildings" : undefined}
                                                inputMode={c.key === "amount" ? "decimal" : undefined}
                                                maxLength={c.key === "initials" ? 6 : 80}
                                                aria-label={`${c.label}, row ${i + 1}`}
                                                onChange={(e) => update(r.id, c.key, e.target.value)} />
                                        </td>
                                    ))}
                                    <td className="mono muted nowrap">{r.expected || "—"}</td>
                                    <td>
                                        <button className="btn" type="button" onClick={() => removeRow(r.id)} aria-label={`Remove row ${i + 1}`} title="Remove this row">✕</button>
                                    </td>
                                </tr>
                            ))}
                            {!rows.length && <tr><td colSpan={COLUMNS.length + 2} className="muted">No rows yet. Add one, or just use blank rows.</td></tr>}
                        </tbody>
                    </table>
                </div>
                {showProblems && problems.size > 0 && (
                    <p className="crew-banner crit" role="alert">
                        Fix the highlighted row{problems.size === 1 ? "" : "s"}: {[...new Set(problems.values())].join(" ")}
                    </p>
                )}
                <div className="invoice-dialog-actions">
                    <button className="btn" type="button" onClick={addRow} disabled={rows.length >= MAX_ROWS}>+ Add row</button>
                    <label className="crew-field crew-field-narrow">
                        <span className="lbl">Blank rows</span>
                        <input className="ctl" type="number" min={0} max={100} step={1} value={blankRows}
                            onChange={(e) => setBlankRows(Number(e.target.value))} />
                    </label>
                    <span className="muted">{rows.length + clampBlankRows(blankRows)} rows in all</span>
                    <span className="invoice-dialog-spacer" />
                    <button className="btn" type="button" onClick={() => dialog.current?.close()}>Cancel</button>
                    <button className="filter-reset export-button" type="submit">Download PDF</button>
                </div>
            </form>
        </dialog>
    </div>;
}
