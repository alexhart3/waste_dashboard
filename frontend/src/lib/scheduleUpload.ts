/**
 * Read a pickup schedule someone keeps in a spreadsheet and match it to the services in the scheduler.
 * Pure functions (no DOM), so they are unit-tested; the Schedule tab feeds them the file's rows.
 *
 * Understood layouts (column names are matched loosely, any order, header can be in the first 10 rows):
 *   account / location (building) + waste type + one "days" column ("Mon/Wed/Fri", "MWF", "M-F", "Tue & Thu")
 *   account / location + waste type + one column per day (MON..SAT) marked X / yes / 1
 *   this tool's own Export CSV
 */

export const UPLOAD_DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export type UploadDay = (typeof UPLOAD_DAYS)[number];
export type Cell = string | number | boolean | Date | null | undefined;

/** A service in the scheduler (pickup-data.json's schedule row). */
export type Service = { key: string; account: string; location: string; stream: string; recommended_days?: string };

export type UploadMatch = { key: string; location: string; stream: string; days: UploadDay[]; row: number };
export type UploadProblem = { row: number; text: string; reason: string };
export type UploadResult = {
    sheet?: string;
    headerRow: number;
    columns: string[];        // what each recognised column was read as, for the preview
    rows: number;             // data rows looked at
    matches: UploadMatch[];   // one per service (last row wins if a service appears twice)
    problems: UploadProblem[];
    duplicates: number;
};

// ---------------------------------------------------------------- text helpers
export const norm = (v: Cell) => (v instanceof Date ? "" : String(v ?? "")).trim();
export const simple = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Waste type in the client data's own names (Trash / Recycling / Organics), or null. */
export function parseStream(v: Cell): string | null {
    const s = simple(norm(v));
    if (!s) return null;
    if (/\b(recycl\w*|commingled|single stream|mixed recycling|cardboard|occ)\b/.test(s)) return "Recycling";
    if (/\b(organic\w*|compost\w*|food\w*|green waste|yard waste)\b/.test(s)) return "Organics";
    if (/\b(trash|landfill|garbage|refuse|msw|solid waste|waste|rubbish)\b/.test(s)) return "Trash";
    return null;
}

const DAY_WORDS: Record<string, UploadDay> = {
    mon: "MON", monday: "MON", mo: "MON", m: "MON",
    tue: "TUE", tues: "TUE", tuesday: "TUE", tu: "TUE",
    wed: "WED", weds: "WED", wednesday: "WED", we: "WED", w: "WED",
    thu: "THU", thur: "THU", thurs: "THU", thursday: "THU", th: "THU", r: "THU",
    fri: "FRI", friday: "FRI", fr: "FRI", f: "FRI",
    sat: "SAT", saturday: "SAT", sa: "SAT",
};

function range(a: UploadDay, b: UploadDay): UploadDay[] {
    const i = UPLOAD_DAYS.indexOf(a), j = UPLOAD_DAYS.indexOf(b);
    return i <= j ? UPLOAD_DAYS.slice(i, j + 1) : [];
}

/** "Mon/Wed/Fri", "M W F", "MWF", "TTh", "M-F", "Mon - Fri", "daily", "weekdays" -> days. null if it can't tell. */
export function parseDays(v: Cell): UploadDay[] | null {
    const raw = norm(v);
    if (!raw) return [];
    const s = raw.toLowerCase().replace(/\band\b|&|\+/g, " ").trim();
    if (/^(none|no pickup|on call|on-call|call in|as needed|-|n\/?a)$/.test(s)) return [];
    if (/^(daily|every ?day|weekdays|mon(day)?\s*(-|to|thru|through)\s*fri(day)?|m\s*-\s*f)$/.test(s)) return range("MON", "FRI");
    if (/^(mon(day)?\s*(-|to|thru|through)\s*sat(urday)?|m\s*-\s*sa|6 days)$/.test(s)) return range("MON", "SAT");

    const out = new Set<UploadDay>();
    // ranges written with words: "tue-thu"
    const rest = s.replace(/([a-z]+)\s*(?:-|to|thru|through)\s*([a-z]+)/g, (whole, a: string, b: string) => {
        const da = DAY_WORDS[a], db = DAY_WORDS[b];
        if (da && db && (a.length > 1 || b.length > 1)) { range(da, db).forEach((d) => out.add(d)); return " "; }
        return whole;
    });
    for (const token of rest.split(/[\s,;/|.]+/).filter(Boolean)) {
        if (DAY_WORDS[token]) { out.add(DAY_WORDS[token]); continue; }
        // compact letters: "mwf", "tth", "mtwrf", "tuth"
        let t = token, ok = true;
        const found: UploadDay[] = [];
        while (t && ok) {
            const two = t.slice(0, 2), three = t.slice(0, 3);
            if (["tue", "wed", "thu", "fri", "sat", "mon"].includes(three)) { found.push(DAY_WORDS[three]); t = t.slice(3); }
            else if (["th", "tu", "sa", "mo", "we", "fr"].includes(two)) { found.push(DAY_WORDS[two]); t = t.slice(2); }
            else if (t[0] === "t") { found.push("TUE"); t = t.slice(1); }
            else if ("mwrf".includes(t[0])) { found.push(DAY_WORDS[t[0]]); t = t.slice(1); }
            else if (t[0] === "s") { found.push("SAT"); t = t.slice(1); }
            else ok = false;
        }
        if (!ok) return null;
        found.forEach((d) => out.add(d));
    }
    return UPLOAD_DAYS.filter((d) => out.has(d));
}

export const TRUTHY = /^(x|✓|✔|y|yes|true|1|pickup|p|•)$/i;

// ---------------------------------------------------------------- columns
type Columns = { key?: number; account?: number; location?: number; stream?: number; days?: number; perDay: Partial<Record<UploadDay, number>> };

function findColumns(header: Cell[]): Columns {
    const c: Columns = { perDay: {} };
    header.forEach((h, i) => {
        const s = simple(norm(h));
        if (!s) return;
        const day = DAY_WORDS[s] ?? (UPLOAD_DAYS.find((d) => s === d.toLowerCase()));
        if (day && s.length >= 2) { c.perDay[day] ??= i; return; }
        if (c.key === undefined && s === "key") c.key = i;
        else if (c.account === undefined && /^(account|acct|account no|account number|account num|account id|acct no|acct number)$/.test(s)) c.account = i;
        else if (c.location === undefined && /^(location|building|site|building name|location name|name|address|facility|property)$/.test(s)) c.location = i;
        else if (c.stream === undefined && /^(stream|waste stream|waste type|type|material|service|service type|container type|commodity)$/.test(s)) c.stream = i;
        else if (c.days === undefined && /^(days|day|pickup days|service days|collection days|schedule|pickup schedule|recommended days|current days)$/.test(s)) c.days = i;
    });
    return c;
}

const usable = (c: Columns) =>
    (c.key !== undefined || c.account !== undefined || c.location !== undefined) &&
    (c.days !== undefined || Object.keys(c.perDay).length >= 3);

function describe(c: Columns, header: Cell[]): string[] {
    const name = (i?: number) => (i === undefined ? "" : `"${norm(header[i])}"`);
    const out: string[] = [];
    if (c.key !== undefined) out.push(`service key ${name(c.key)}`);
    if (c.account !== undefined) out.push(`account ${name(c.account)}`);
    if (c.location !== undefined) out.push(`building ${name(c.location)}`);
    if (c.stream !== undefined) out.push(`waste type ${name(c.stream)}`);
    if (c.days !== undefined) out.push(`days ${name(c.days)}`);
    const per = Object.keys(c.perDay);
    if (per.length) out.push(`one column per day (${per.join(", ")})`);
    return out;
}

// ---------------------------------------------------------------- matching
const accountText = (v: Cell) => norm(typeof v === "number" ? Math.round(v) : v).replace(/\.0+$/, "");
const placeKey = (v: string) => simple(v).replace(/\b(hall|bldg|building|the)\b/g, "").replace(/\s+/g, " ").trim();

/** Read rows (first sheet that looks like a schedule) and match them to services. */
export function matchUpload(sheets: { name?: string; rows: Cell[][] }[], services: Service[]): UploadResult {
    for (const sheet of sheets) {
        for (let h = 0; h < Math.min(10, sheet.rows.length); h++) {
            const cols = findColumns(sheet.rows[h] ?? []);
            if (usable(cols)) return matchRows(sheet, h, cols, services);
        }
    }
    throw new Error("Couldn't find the columns. The file needs an account or building column, plus a days column " +
        "(like “Mon/Wed/Fri”) or one column per day (Mon–Sat). A waste type column is needed when a building has more than one bin type.");
}

function matchRows(sheet: { name?: string; rows: Cell[][] }, h: number, c: Columns, services: Service[]): UploadResult {
    const byKey = new Map(services.map((s) => [s.key, s]));
    const byAccount = new Map<string, Service[]>(), byPlace = new Map<string, Service[]>();
    for (const s of services) {
        byAccount.set(s.account, [...(byAccount.get(s.account) ?? []), s]);
        const p = placeKey(s.location);
        byPlace.set(p, [...(byPlace.get(p) ?? []), s]);
    }
    const found = new Map<string, UploadMatch>();
    const problems: UploadProblem[] = [];
    let rows = 0, duplicates = 0;

    sheet.rows.slice(h + 1).forEach((r, i) => {
        const rowNumber = h + i + 2; // 1-based, as a spreadsheet shows it
        const cells = r ?? [];
        if (!cells.some((v) => norm(v))) return;
        rows++;
        const text = cells.map(norm).filter(Boolean).join(" · ").slice(0, 90);
        const stream = c.stream !== undefined ? parseStream(cells[c.stream]) : null;
        if (c.stream !== undefined && norm(cells[c.stream]) && !stream) {
            problems.push({ row: rowNumber, text, reason: `Unknown waste type “${norm(cells[c.stream])}”.` });
            return;
        }

        // which service
        let candidates: Service[] = [];
        if (c.key !== undefined && byKey.has(norm(cells[c.key]))) candidates = [byKey.get(norm(cells[c.key]))!];
        else if (c.account !== undefined && byAccount.has(accountText(cells[c.account]))) candidates = byAccount.get(accountText(cells[c.account]))!;
        else if (c.location !== undefined && byPlace.has(placeKey(norm(cells[c.location])))) candidates = byPlace.get(placeKey(norm(cells[c.location])))!;
        if (stream) candidates = candidates.filter((s) => s.stream === stream);
        if (!candidates.length) {
            const who = [c.account !== undefined ? accountText(cells[c.account]) : "", c.location !== undefined ? norm(cells[c.location]) : ""].filter(Boolean).join(" / ");
            problems.push({ row: rowNumber, text, reason: `No service matches ${who || "this row"}${stream ? ` (${stream})` : ""}.` });
            return;
        }
        if (candidates.length > 1) {
            problems.push({ row: rowNumber, text, reason: `More than one waste type at ${candidates[0].location}: add a waste type column.` });
            return;
        }
        const service = candidates[0];

        // which days
        let days: UploadDay[] | null;
        if (c.days !== undefined) days = parseDays(cells[c.days]);
        else days = UPLOAD_DAYS.filter((d) => c.perDay[d] !== undefined && TRUTHY.test(norm(cells[c.perDay[d]!])));
        if (days === null) {
            problems.push({ row: rowNumber, text, reason: `Couldn't read the days “${norm(cells[c.days!])}”. Write them like Mon/Wed/Fri or MWF.` });
            return;
        }
        if (found.has(service.key)) duplicates++;
        found.set(service.key, { key: service.key, location: service.location, stream: service.stream, days, row: rowNumber });
    });

    return {
        sheet: sheet.name, headerRow: h + 1, columns: describe(c, sheet.rows[h] ?? []), rows,
        matches: [...found.values()], problems, duplicates,
    };
}

/** Plain CSV (quoted fields, commas or semicolons) -> rows. */
export function parseCsv(text: string): string[][] {
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
    const rows: string[][] = [];
    let row: string[] = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') quoted = false;
            else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === sep) { row.push(cell); cell = ""; }
        else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n") i++;
            row.push(cell); rows.push(row); row = []; cell = "";
        } else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
}
