/**
 * Rows for the PDF's "Invoice record" pages, edited before export: the missing invoices the report found, plus any
 * rows someone adds. Pure functions (no DOM), tested directly. The rows are also kept in the browser as a draft, so
 * an unfinished list isn't lost between exports.
 */
import type { MissingCost } from "./pdfReport.ts";

export type InvoiceRow = {
    id: string;
    building: string;
    /** "YYYY-MM" */
    month: string;
    /** Expected amount shown for missing invoices (text, e.g. "$1,250"); empty for added rows. */
    expected: string;
    invoice: string;
    amount: string;
    /** Date received, "YYYY-MM-DD" or as typed. */
    received: string;
    initials: string;
    /** Came from the report's missing invoices (rather than added by hand). */
    missing?: boolean;
};

export const DEFAULT_BLANK_ROWS = 5;
export const MAX_ROWS = 300;
export const DRAFT_KEY = "waste-dashboard-invoice-rows";

const money = (cents: number | null) =>
    cents === null ? "" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents >= 100_000 ? 0 : 2 });
const key = (r: { building: string; month: string }) => `${r.building.trim().toLowerCase()}|${r.month}`;

let counter = 0;
export const newRowId = () => `row-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function emptyRow(): InvoiceRow {
    return { id: newRowId(), building: "", month: "", expected: "", invoice: "", amount: "", received: "", initials: "" };
}

/**
 * The rows to start from: everything in the saved draft (what someone typed is kept), then each missing invoice the
 * draft doesn't already have. Missing-invoice rows in the draft that are no longer missing and were never filled in
 * are dropped, so the list doesn't keep invoices that have since been recorded.
 */
export function startingRows(missing: MissingCost[], draft: InvoiceRow[] | null): InvoiceRow[] {
    const stillMissing = new Set(missing.map(key));
    const typedIn = (r: InvoiceRow) => !!(r.invoice || r.amount || r.received || r.initials);
    const kept = (draft ?? []).filter((r) => !r.missing || stillMissing.has(key(r)) || typedIn(r));
    const have = new Set(kept.map(key));
    const added = missing.filter((m) => !have.has(key(m))).map((m): InvoiceRow => ({
        ...emptyRow(), building: m.building, month: m.month, expected: money(m.expectedCents), missing: true,
    }));
    return [...kept, ...added].slice(0, MAX_ROWS);
}

/** Problems that would make a row wrong in the PDF, by row id. Empty rows are fine (they print blank). */
export function rowProblems(rows: InvoiceRow[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of rows) {
        const amount = r.amount.replace(/[$,\s]/g, "");
        if (amount && !/^\d+(\.\d{1,2})?$/.test(amount)) out.set(r.id, "Amount should be a number, like 1250 or 1,250.00.");
        else if (r.month && !/^\d{4}-\d{2}$/.test(r.month)) out.set(r.id, "Month should be like 2026-10.");
    }
    return out;
}

/** Blank rows wanted, kept in range. */
export function clampBlankRows(n: number): number {
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : DEFAULT_BLANK_ROWS;
}
