import { jsPDF } from "jspdf";
import { autoTable, type RowInput } from "jspdf-autotable";
import { HIGH_RISK, SCHEDULE_DAYS, type ScheduleReportModel } from "./scheduleReport";

// Same palette as pdfDocument.ts (globals.css, light mode).
const INK = "#0f1623";
const MUTED = "#737d8c";
const LINE = "#e3e6eb";
const PANEL = "#f8f9fb";
const CRIT = "#b3322a";
const CRIT_BG = "#fae1de";
const WARN = "#9a6414";
const WARN_BG = "#fbefd9";
const STREAM_COLORS: Record<string, string> = { Landfill: "#55508f", Recycling: "#2f8fd6", Compost: "#4a9a3a" };

// Landscape letter, so all six days fit beside the service details.
const PAGE = { w: 792, h: 612, m: 36 };
const W = PAGE.w - PAGE.m * 2;

type Doc = jsPDF & { lastAutoTable?: { finalY: number } };

const pct = (v: number | undefined) => (v === undefined ? "—" : `${Math.round(v * 100)}%`);

/** Builds the pickup schedule PDF. Returns the file as a Blob. */
export function createSchedulePdf(model: ScheduleReportModel): Blob {
    const doc = new jsPDF({ unit: "pt", format: "letter", orientation: "landscape" }) as Doc;
    doc.setProperties({ title: model.title, creator: "Waste Collection Dashboard" });
    let y = PAGE.m;

    const ensure = (needed: number) => {
        if (y + needed > PAGE.h - 44) { doc.addPage(); y = PAGE.m; }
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
    const table = (head: string[], body: RowInput[], opts: { right?: number[]; center?: number[]; widths?: Record<number, number>; streamCol?: number; riskCol?: number } = {}) => {
        autoTable(doc, {
            startY: y,
            head: [head],
            body,
            margin: { left: PAGE.m, right: PAGE.m, top: PAGE.m, bottom: 44 },
            theme: "plain",
            showHead: "everyPage",
            styles: { font: "helvetica", fontSize: 7.5, textColor: INK, cellPadding: { top: 3.5, bottom: 3.5, left: 4, right: 4 }, lineColor: LINE, lineWidth: { bottom: 0.4 } },
            headStyles: { fontStyle: "bold", fontSize: 7, textColor: MUTED, fillColor: PANEL },
            alternateRowStyles: { fillColor: "#fbfcfd" },
            columnStyles: (() => {
                const cs: Record<number, { halign?: "right" | "center"; cellWidth?: number }> = {};
                Object.entries(opts.widths ?? {}).forEach(([i, w]) => { cs[+i] = { ...cs[+i], cellWidth: w }; });
                (opts.right ?? []).forEach((i) => { cs[i] = { ...cs[i], halign: "right" }; });
                (opts.center ?? []).forEach((i) => { cs[i] = { ...cs[i], halign: "center" }; });
                return cs;
            })(),
            didParseCell: (data) => {
                const i = data.column.index;
                if (data.section === "head") {
                    if ((opts.right ?? []).includes(i)) data.cell.styles.halign = "right";
                    if ((opts.center ?? []).includes(i)) data.cell.styles.halign = "center";
                    return;
                }
                if (data.section !== "body") return;
                if (opts.streamCol === i) {
                    const c = STREAM_COLORS[String(data.cell.raw)];
                    if (c) data.cell.styles.textColor = c;
                }
                if (opts.riskCol === i) {
                    const v = parseFloat(String(data.cell.raw));
                    if (!Number.isNaN(v) && v / 100 >= HIGH_RISK) { data.cell.styles.textColor = CRIT; data.cell.styles.fontStyle = "bold"; }
                }
            },
        });
        y = (doc.lastAutoTable?.finalY ?? y) + 8;
    };

    // ---------- title
    doc.setFont("helvetica", "bold").setFontSize(18).setTextColor(INK).text(model.title, PAGE.m, y + 10);
    y += 26;
    doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(MUTED)
        .text(`Sac State Office of Sustainability  ·  ${model.services} scheduled services  ·  ${model.liftsPerWeek} container lifts per week  ·  ${model.changed} services moved from current days`, PAGE.m, y);
    y += 11;
    doc.text(`Generated ${model.generatedAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}`, PAGE.m, y);
    y += 12;

    banner("Overflow risk is a model estimate. The client data has no fill levels, so the model assumes bins average 70% full at pickup. " +
        "Use it to compare schedules, not as a measured rate.", WARN, WARN_BG);
    const over = model.liftsByDay.filter((d) => d.over);
    if (over.length && model.maxLiftsPerDay) {
        banner(`${over.map((d) => d.day).join(", ")} ${over.length === 1 ? "is" : "are"} over the provider workload reference of ${model.maxLiftsPerDay} lifts per day.`, CRIT, CRIT_BG);
    }

    // ---------- lifts per day
    heading("Container lifts per day", model.maxLiftsPerDay ? `Provider workload reference: ${model.maxLiftsPerDay} lifts per day.` : undefined);
    table(["", ...SCHEDULE_DAYS, "Week"],
        [
            ["Lifts", ...model.liftsByDay.map((d) => d.over ? { content: String(d.lifts), styles: { textColor: CRIT, fontStyle: "bold" as const } } : d.lifts), model.liftsPerWeek],
            ["Services", ...model.liftsByDay.map((d) => d.services), ""],
        ],
        { right: [1, 2, 3, 4, 5, 6, 7], widths: { 0: 90 } });

    // ---------- highest risk
    if (model.highRisk.length) {
        heading("Highest overflow risk", `Services with an estimated overflow risk of ${Math.round(HIGH_RISK * 100)}% or more on their current pickup days. Consider an extra pickup or a larger container.`);
        table(["Location", "Account", "Stream", "Containers", "Days", "Overflow risk"],
            model.highRisk.slice(0, 15).map((r) => [r.location, r.account, r.streamLabel, `${r.containers} × ${r.size}`, r.days.join(" / ") || "none", pct(r.overflow_risk)]),
            { streamCol: 2, riskCol: 5, right: [5] });
    }

    // ---------- full schedule
    heading("Full schedule", "• = pickup day. * = days changed from the current schedule.");
    const dayCol = 5;
    table(["Location", "Account", "Type", "Stream", "Containers", ...SCHEDULE_DAYS, "Time window", "Overflow risk"],
        model.rows.map((r) => [
            r.changed ? `${r.location} *` : r.location,
            r.account, r.category, r.streamLabel, `${r.containers} × ${r.size}`,
            ...SCHEDULE_DAYS.map((d) => (r.days.includes(d) ? "•" : "")),
            r.time_window, pct(r.overflow_risk),
        ]),
        {
            streamCol: 3, riskCol: dayCol + SCHEDULE_DAYS.length + 1,
            center: SCHEDULE_DAYS.map((_, i) => dayCol + i),
            right: [dayCol + SCHEDULE_DAYS.length + 1],
            widths: { 0: 130, 4: 62, ...Object.fromEntries(SCHEDULE_DAYS.map((_, i) => [dayCol + i, 30])) },
        });

    // ---------- footer on every page
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(MUTED);
        doc.text(`${model.title} · ${model.generatedAt.toLocaleDateString("en-US", { dateStyle: "medium" })}`, PAGE.m, PAGE.h - 20);
        doc.text(`Page ${i} of ${pages}`, PAGE.w - PAGE.m, PAGE.h - 20, { align: "right" });
    }
    return doc.output("blob");
}
