import { jsPDF, AcroFormTextField } from "jspdf";
import { autoTable, type RowInput } from "jspdf-autotable";
import { EXCESS_BELOW, UNUSUAL_COST_CHANGE, type GroupStats, type ReportModel } from "./pdfReport.ts";
import type { InvoiceRow } from "./invoiceRows.ts";

// Colors from globals.css (light mode).
const INK = "#0f1623";
const INK2 = "#465062";
const MUTED = "#737d8c";
const LINE = "#e3e6eb";
const PANEL = "#f8f9fb";
const CRIT = "#b3322a";
const CRIT_BG = "#fae1de";
const WARN = "#9a6414";
const WARN_BG = "#fbefd9";
const STREAM_COLORS: Record<string, string> = { Landfill: "#55508f", Recycling: "#2f8fd6", Compost: "#4a9a3a" };

const money = (cents: number | null) =>
    cents === null ? "—" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents >= 100_000 ? 0 : 2 });
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const pctOf100 = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });

const PAGE = { w: 612, h: 792, m: 40 };
const W = PAGE.w - PAGE.m * 2;

type Doc = jsPDF & { lastAutoTable?: { finalY: number } };

/**
 * Builds the report PDF. Returns the file as a Blob. `invoice` sets the rows of the Invoice record pages (edited
 * before export) and how many blank rows follow; without it, the missing invoices plus blank rows to fill a page.
 */
export function createReportPdf(model: ReportModel, invoice?: { rows: InvoiceRow[]; blankRows: number }): Blob {
    const doc = new jsPDF({ unit: "pt", format: "letter" }) as Doc;
    doc.setProperties({ title: model.title, subject: model.filterSummary.join(" · "), creator: "Waste Collection Dashboard" });
    let y = PAGE.m;

    const ensure = (needed: number) => {
        if (y + needed > PAGE.h - 50) { doc.addPage(); y = PAGE.m; }
    };
    const heading = (text: string, sub?: string) => {
        ensure(60);
        y += 14;
        doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(INK).text(text, PAGE.m, y);
        y += 6;
        if (sub) {
            doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(MUTED);
            const lines = doc.splitTextToSize(sub, W);
            doc.text(lines, PAGE.m, y + 9);
            y += lines.length * 10 + 2;
        }
        y += 4;
    };
    const banner = (text: string, fg: string, bg: string) => {
        doc.setFont("helvetica", "normal").setFontSize(9);
        const lines = doc.splitTextToSize(text, W - 16);
        const h = lines.length * 11 + 10;
        ensure(h + 6);
        doc.setFillColor(bg).setDrawColor(fg).setLineWidth(0.5).rect(PAGE.m, y, W, h, "FD");
        doc.setTextColor(fg).text(lines, PAGE.m + 8, y + 14);
        y += h + 8;
    };
    const table = (head: string[], body: RowInput[], opts: { right?: number[]; widths?: number[]; streamCol?: number } = {}) => {
        autoTable(doc, {
            startY: y,
            head: [head],
            body,
            margin: { left: PAGE.m, right: PAGE.m },
            theme: "plain",
            styles: { font: "helvetica", fontSize: 8, textColor: INK, cellPadding: { top: 4, bottom: 4, left: 5, right: 5 }, lineColor: LINE, lineWidth: { bottom: 0.4 } },
            headStyles: { fontStyle: "bold", fontSize: 7, textColor: MUTED, fillColor: PANEL },
            alternateRowStyles: { fillColor: "#fbfcfd" },
            columnStyles: (() => {
                const cs: Record<number, { halign?: "right"; cellWidth?: number }> = {};
                (opts.widths ?? []).forEach((w, i) => { cs[i] = { ...cs[i], cellWidth: w }; });
                (opts.right ?? []).forEach((i) => { cs[i] = { ...cs[i], halign: "right" }; });
                return cs;
            })(),
            didParseCell: (data) => {
                if (opts.streamCol !== undefined && data.section === "body" && data.column.index === opts.streamCol) {
                    const c = STREAM_COLORS[String(data.cell.raw)];
                    if (c) data.cell.styles.textColor = c;
                }
                if (data.section === "head" && (opts.right ?? []).includes(data.column.index)) data.cell.styles.halign = "right";
            },
        });
        y = (doc.lastAutoTable?.finalY ?? y) + 8;
    };

    // ---------- title
    doc.setFont("helvetica", "bold").setFontSize(18).setTextColor(INK).text(model.title, PAGE.m, y + 10);
    y += 26;
    doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(MUTED)
        .text(`Sac State Office of Sustainability  ·  ${model.filterSummary.join("  ·  ")}`, PAGE.m, y);
    y += 11;
    doc.text(`Generated ${model.generatedAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}`, PAGE.m, y);
    y += 12;

    if (model.demo) banner("DEMO DATA. This report was made from the dashboard's offline demo records, not real pickups.", WARN, WARN_BG);
    if (model.missingCosts.length) {
        const months = [...new Set(model.missingCosts.map((m) => monthLabel(m.month)))].join(", ");
        const expected = model.missingCosts.reduce((a, m) => a + (m.expectedCents ?? 0), 0);
        banner(`${model.missingCosts.length} cost record${model.missingCosts.length === 1 ? "" : "s"} (invoices) missing for ${months}, about ${money(expected)} expected. ` +
            "See \"Missing invoices\" and record them on the Invoice record page.", CRIT, CRIT_BG);
    }

    // ---------- KPI tiles
    const t = model.totals;
    const tiles: [string, string, string, string?][] = [
        ["Pickups", String(t.pickups), `of ${t.scheduled} scheduled services`],
        ["Missed", String(t.missed), `${pct(t.completionRate)} completed · ${t.delayed} delayed`, t.missed ? CRIT : undefined],
        ["Avg fullness", pctOf100(t.avgFullness), "at time of collection"],
        ["Excess pickups", String(t.excess), `under ${EXCESS_BELOW}% full`, t.excess ? WARN : undefined],
        ["Overflows", String(t.overflows), "bins over capacity", t.overflows ? CRIT : undefined],
        ["Contamination", pct(t.contaminationRate), `${t.contaminated} contaminated pickups`],
        ["Collection cost", money(model.costTotalCents), model.costMonths.length ? `${monthLabel(model.costMonths[0])} – ${monthLabel(model.costMonths.at(-1)!)}` : "no months in range"],
        ["Cost per pickup", money(model.costPerPickupCents), "cost ÷ pickups in period"],
    ];
    const tw = W / 4, th = 54;
    ensure(th * 2 + 10);
    tiles.forEach(([label, value, sub, color], i) => {
        const x = PAGE.m + (i % 4) * tw, ty = y + Math.floor(i / 4) * th;
        doc.setDrawColor(LINE).setLineWidth(0.5).rect(x, ty, tw, th);
        doc.setFont("helvetica", "normal").setFontSize(6.5).setTextColor(MUTED).text(label.toUpperCase(), x + 8, ty + 13);
        doc.setFont("helvetica", "bold").setFontSize(16).setTextColor(color ?? INK).text(value, x + 8, ty + 32);
        doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(INK2).text(doc.splitTextToSize(sub, tw - 14)[0], x + 8, ty + 45);
    });
    y += th * 2 + 6;

    // ---------- streams
    const row = (g: GroupStats, withCost: boolean): RowInput => [
        g.name, g.pickups, g.missed, pctOf100(g.avgFullness), g.excess, g.overflows, pct(g.contaminationRate),
        ...(withCost ? [money(g.costCents || null)] : []),
    ];
    heading("By waste stream");
    table(["Stream", "Pickups", "Missed", "Avg full", "Excess", "Overflows", "Contamination"],
        [...model.streams.map((g) => row(g, false)), [{ content: "Total", styles: { fontStyle: "bold" } }, ...(row(t, false) as unknown[]).slice(1)] as RowInput],
        { right: [1, 2, 3, 4, 5, 6], streamCol: 0 });

    // ---------- costs
    heading("Collection costs", "Monthly cost records for the months in the date range" +
        (model.filterSummary[1] !== "All locations" ? " at this location." : ". Costs are recorded per building per month, so the stream, driver and size filters do not change them."));
    if (model.costByMonth.length) {
        table(["Month", "Cost"], model.costByMonth.map((m) => [monthLabel(m.month), m.amountCents ? money(m.amountCents) : "—"]), { right: [1], widths: [W * 0.6, W * 0.4] });
    }

    // ---------- buildings
    heading("By location");
    table(["Location", "Pickups", "Missed", "Avg full", "Excess", "Overflows", "Contam.", "Cost"],
        model.buildings.map((g) => row(g, true)), { right: [1, 2, 3, 4, 5, 6, 7], widths: [W * 0.3] });

    // ---------- invoices
    heading("Missing invoices", "A finished month in which a location had pickups but no cost record. " +
        "Expected amount = the location's typical (median) monthly cost from its latest records.");
    if (model.missingCosts.length) {
        table(["Location", "Month", "Pickups that month", "Expected"],
            model.missingCosts.map((m) => [m.building, monthLabel(m.month), m.pickups, money(m.expectedCents)]), { right: [2, 3] });
    } else {
        doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(INK).text("Every finished month with pickups has a cost record.", PAGE.m, y + 4);
        y += 14;
    }
    if (model.unusualCosts.length) {
        heading("Costs to check", `Months more than ${Math.round(UNUSUAL_COST_CHANGE * 100)}% away from the location's typical monthly cost.`);
        table(["Location", "Month", "Recorded", "Typical", "Difference"],
            model.unusualCosts.slice(0, 25).map((u) => [u.building, monthLabel(u.month), money(u.amountCents), money(u.typicalCents), `${u.change > 0 ? "+" : ""}${Math.round(u.change * 100)}%`]),
            { right: [2, 3, 4] });
    }

    // ---------- follow ups
    const groups: [string, (i: string) => boolean][] = [
        ["Missed", (i) => i.startsWith("Missed")],
        ["Overflow", (i) => !i.startsWith("Missed") && i.includes("Overflow")],
        ["Contamination / incomplete", (i) => !i.startsWith("Missed") && !i.includes("Overflow")],
    ];
    const PER_GROUP = 20;
    const shown = groups.flatMap(([, test]) => model.followUps.filter((f) => test(f.issue)).slice(0, PER_GROUP));
    const counts = groups.map(([label, test]) => `${model.followUps.filter((f) => test(f.issue)).length} ${label.toLowerCase()}`).join(", ");
    heading("Follow up", `${counts}.` + (shown.length < model.followUps.length ? ` Showing the newest ${PER_GROUP} of each; Export CSV has every pickup.` : ""));
    if (model.followUps.length) {
        table(["When", "Location", "Bin", "Stream", "Issue", "Driver"],
            shown.map((f) => [when(f.when), f.building, f.binId, f.stream, f.issue, f.driver]),
            { streamCol: 3, widths: [80, 104, 52, 54] });
    } else {
        doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(INK).text("Nothing to follow up.", PAGE.m, y + 4);
        y += 14;
    }

    // ---------- fillable invoice record pages: every row given, plus blank rows, over as many pages as it takes
    const invoiceRows: InvoiceRow[] = invoice?.rows ?? model.missingCosts.map((m) => ({
        id: `${m.building}-${m.month}`, building: m.building, month: m.month, expected: money(m.expectedCents),
        invoice: "", amount: "", received: "", initials: "", missing: true,
    }));
    const blankRows = invoice ? invoice.blankRows : Math.max(18 - invoiceRows.length, 4);
    doc.addPage();
    y = PAGE.m;
    doc.setFont("helvetica", "bold").setFontSize(16).setTextColor(INK).text("Invoice record", PAGE.m, y + 10);
    y += 26;
    doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(INK2);
    const intro = doc.splitTextToSize("For your files. Type into the boxes and save this PDF, or print it and fill it in by hand. " +
        "Rows for missing invoices are filled in already; use the blank rows for any other invoice. " +
        "Then add the amounts to the dashboard's cost records so the next report stops flagging them.", W);
    doc.text(intro, PAGE.m, y);
    y += intro.length * 11 + 8;

    const cols: [string, keyof InvoiceRow, number][] = [["Location", "building", 0.25], ["Month", "month", 0.11], ["Expected", "expected", 0.11],
        ["Invoice #", "invoice", 0.15], ["Amount $", "amount", 0.12], ["Received", "received", 0.14], ["Initials", "initials", 0.12]];
    const rowH = 22;
    const bottom = PAGE.h - 50; // leave room for the footer
    const header = (continued: boolean) => {
        if (continued) {
            doc.setFont("helvetica", "bold").setFontSize(10).setTextColor(INK).text("Invoice record (continued)", PAGE.m, y + 8);
            y += 18;
        }
        doc.setFillColor(PANEL).rect(PAGE.m, y, W, 18, "F");
        let hx = PAGE.m;
        doc.setFont("helvetica", "bold").setFontSize(7).setTextColor(MUTED);
        for (const [label, , frac] of cols) { doc.text(label.toUpperCase(), hx + 4, y + 12); hx += frac * W; }
        y += 18;
    };
    header(false);

    const cellText = (r: InvoiceRow | undefined, key: keyof InvoiceRow) => {
        const v = String(r?.[key] ?? "");
        return key === "month" && /^\d{4}-\d{2}$/.test(v) ? monthLabel(v) : v;
    };
    const total = invoiceRows.length + blankRows;
    for (let r = 0; r < total; r++) {
        if (y + rowH > bottom) { doc.addPage(); y = PAGE.m; header(true); }
        const pre = invoiceRows[r];
        let x = PAGE.m;
        for (const [, key, frac] of cols) {
            const w = frac * W;
            if (key === "expected") {
                doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(MUTED).text(cellText(pre, key), x + w - 4, y + 14, { align: "right" });
            } else {
                const f = new AcroFormTextField();
                f.fieldName = `invoice_${r}_${key}`;
                f.x = x + 1.5; f.y = y + 3; f.width = w - 3; f.height = rowH - 6;
                f.fontSize = 7.5;
                f.value = cellText(pre, key);
                doc.addField(f);
                doc.setDrawColor("#b9c0cb").setLineWidth(0.5).rect(f.x, f.y, f.width, f.height);
            }
            x += w;
        }
        doc.setDrawColor(LINE).line(PAGE.m, y + rowH, PAGE.m + W, y + rowH);
        y += rowH;
    }
    if (y + 12 + 5 + 50 + 30 > bottom) { doc.addPage(); y = PAGE.m; } // notes and sign-off stay together
    y += 12;
    doc.setFont("helvetica", "bold").setFontSize(8.5).setTextColor(INK).text("Notes", PAGE.m, y);
    y += 5;
    const notes = new AcroFormTextField();
    notes.fieldName = "invoice_notes"; notes.multiline = true;
    notes.x = PAGE.m; notes.y = y; notes.width = W; notes.height = 50; notes.fontSize = 8;
    doc.addField(notes);
    doc.setDrawColor("#b9c0cb").rect(PAGE.m, y, W, 50);
    y += 72;
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(MUTED);
    doc.text("Recorded by", PAGE.m, y); doc.setDrawColor(INK).line(PAGE.m + 60, y + 2, PAGE.m + 300, y + 2);
    doc.text("Date", PAGE.m + 330, y); doc.line(PAGE.m + 356, y + 2, PAGE.m + W, y + 2);

    // ---------- footer on every page
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(MUTED);
        doc.text(`${model.title}${model.demo ? " · DEMO DATA" : ""} · ${model.filterSummary[0]}`, PAGE.m, PAGE.h - 24);
        doc.text(`Page ${i} of ${pages}`, PAGE.w - PAGE.m, PAGE.h - 24, { align: "right" });
    }
    return doc.output("blob");
}
