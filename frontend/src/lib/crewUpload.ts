/**
 * Read a staff list someone keeps in a spreadsheet and match it to the crew on the Crew page.
 * Pure functions (no DOM), unit-tested. Column names are matched loosely, in any order; the header can be in the
 * first 10 rows. Needed: a name column, and days (one column like "Mon-Fri" / "MWF", or one column per day marked X).
 * Optional: employee ID, trucks (one column like "Landfill, Recycling" / "All", or one column per truck), max per
 * shift, overtime, active.
 */
import { norm, parseDays, parseStream, simple, TRUTHY, UPLOAD_DAYS, type Cell, type UploadDay } from "./scheduleUpload.ts";

export const CREW_TRUCKS = ["Landfill", "Recycling", "Compost"] as const;
export type CrewTruck = (typeof CREW_TRUCKS)[number];
const DASHBOARD_NAME: Record<string, CrewTruck> = { Trash: "Landfill", Recycling: "Recycling", Organics: "Compost" };
export const DEFAULT_MAX = 40;
export const DEFAULT_OVERTIME = 10;

export type ExistingWorker = {
    id: string; name: string; employee_id: string | null; streams: string[]; days: string[];
    max_lifts_per_shift: number; overtime_lifts?: number; active: boolean;
};
export type CrewRow = {
    row: number; name: string; employee_id: string | null; streams: CrewTruck[]; days: UploadDay[];
    max_lifts_per_shift: number; overtime_lifts: number; active: boolean;
};
export type CrewChange = { row: CrewRow; existing: ExistingWorker | null; changes: string[] };
export type CrewUploadResult = {
    sheet?: string;
    headerRow: number;
    columns: string[];
    defaults: string[];          // settings the file didn't have, filled with defaults (shown in the preview)
    rows: number;
    added: CrewChange[];
    updated: CrewChange[];
    unchanged: CrewChange[];
    notInFile: ExistingWorker[]; // active crew the file doesn't mention
    problems: { row: number; text: string; reason: string }[];
};

/** "Landfill, Recycling", "Trash/Compost", "All", "any" -> trucks. null if a part isn't a truck. */
export function parseTrucks(v: Cell): CrewTruck[] | null {
    const s = simple(norm(v));
    if (!s) return [];
    if (/^(all|any|all trucks|any truck|all streams|everything|all 3|all three)$/.test(s)) return [...CREW_TRUCKS];
    const out = new Set<CrewTruck>();
    for (const part of norm(v).split(/[,;/&+|]|\band\b/i).map((p) => p.trim()).filter(Boolean)) {
        const stream = parseStream(part);
        if (!stream) return null;
        out.add(DASHBOARD_NAME[stream]);
    }
    return CREW_TRUCKS.filter((t) => out.has(t));
}

type Columns = {
    name?: number; first?: number; last?: number; employee?: number; days?: number; trucks?: number;
    max?: number; overtime?: number; active?: number;
    perDay: Partial<Record<UploadDay, number>>; perTruck: Partial<Record<CrewTruck, number>>;
};
const DAY_HEADERS: Record<string, UploadDay> = {
    mon: "MON", monday: "MON", tue: "TUE", tues: "TUE", tuesday: "TUE", wed: "WED", wednesday: "WED",
    thu: "THU", thur: "THU", thurs: "THU", thursday: "THU", fri: "FRI", friday: "FRI", sat: "SAT", saturday: "SAT",
};

function findColumns(header: Cell[]): Columns {
    const c: Columns = { perDay: {}, perTruck: {} };
    header.forEach((h, i) => {
        const s = simple(norm(h));
        if (!s) return;
        if (DAY_HEADERS[s]) { c.perDay[DAY_HEADERS[s]] ??= i; return; }
        const set = (k: Exclude<keyof Columns, "perDay" | "perTruck">) => { if (c[k] === undefined) c[k] = i; };
        if (/^(name|full name|worker|worker name|employee name|driver|driver name|staff|staff name|crew member|employee)$/.test(s)) set("name");
        else if (/^(first|first name|given name)$/.test(s)) set("first");
        else if (/^(last|last name|surname|family name)$/.test(s)) set("last");
        else if (/^(employee id|emp id|employee no|employee number|employee num|id|badge|badge no|staff id|worker id)$/.test(s)) set("employee");
        else if (/^(days|day|available days|days available|availability|work days|working days|days worked|schedule|shift days)$/.test(s)) set("days");
        else if (/^(trucks|truck|streams|stream|can drive|drives|routes|waste types|waste type|certified for|qualified for)$/.test(s)) set("trucks");
        else if (/^(max|max lifts|max per shift|max lifts per shift|max containers|capacity|lifts per shift|containers per shift|max per day)$/.test(s)) set("max");
        else if (/^(overtime|ot|overtime lifts|extra lifts|extra|overtime if short|ot lifts)$/.test(s)) set("overtime");
        else if (/^(active|status|employment status)$/.test(s)) set("active");
        else {
            const stream = parseStream(h);
            if (stream && s.split(" ").length <= 2) c.perTruck[DASHBOARD_NAME[stream]] ??= i;
        }
    });
    return c;
}

const usable = (c: Columns) => (c.name !== undefined || c.first !== undefined) &&
    (c.days !== undefined || Object.keys(c.perDay).length >= 3);

function describe(c: Columns, header: Cell[]) {
    const n = (i?: number) => `"${norm(header[i!])}"`;
    const out: string[] = [];
    if (c.name !== undefined) out.push(`name ${n(c.name)}`);
    else out.push(`name ${[c.first, c.last].filter((i) => i !== undefined).map(n).join(" + ")}`);
    if (c.employee !== undefined) out.push(`employee ID ${n(c.employee)}`);
    if (c.days !== undefined) out.push(`days ${n(c.days)}`);
    if (Object.keys(c.perDay).length) out.push(`one column per day (${Object.keys(c.perDay).join(", ")})`);
    if (c.trucks !== undefined) out.push(`trucks ${n(c.trucks)}`);
    if (Object.keys(c.perTruck).length) out.push(`one column per truck (${Object.keys(c.perTruck).join(", ")})`);
    if (c.max !== undefined) out.push(`max per shift ${n(c.max)}`);
    if (c.overtime !== undefined) out.push(`overtime ${n(c.overtime)}`);
    if (c.active !== undefined) out.push(`active ${n(c.active)}`);
    return out;
}

const personKey = (name: string) => simple(name);
const idText = (v: Cell) => norm(typeof v === "number" ? Math.round(v) : v).replace(/\.0+$/, "");

function whole(v: Cell, fallback: number, lo: number, hi: number): number | null {
    const t = norm(v);
    if (!t) return fallback;
    const n = Number(t.replace(/[^0-9.]/g, ""));
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}

function readActive(v: Cell): boolean | null {
    const s = simple(norm(v));
    if (!s) return true;
    if (/^(yes|y|true|1|active|current|working|x)$/.test(s)) return true;
    if (/^(no|n|false|0|inactive|on leave|leave|out|terminated|former|retired|not active)$/.test(s)) return false;
    return null;
}

export function matchCrewUpload(sheets: { name?: string; rows: Cell[][] }[], crew: ExistingWorker[]): CrewUploadResult {
    for (const sheet of sheets) {
        for (let h = 0; h < Math.min(10, sheet.rows.length); h++) {
            const cols = findColumns(sheet.rows[h] ?? []);
            if (usable(cols)) return readRows(sheet, h, cols, crew);
        }
    }
    throw new Error("Couldn't find the columns. The file needs a name column, plus the days each person can work: " +
        "one column like “Mon–Fri” or “MWF”, or one column per day (Mon–Sat) marked X.");
}

function readRows(sheet: { name?: string; rows: Cell[][] }, h: number, c: Columns, crew: ExistingWorker[]): CrewUploadResult {
    const byId = new Map(crew.filter((w) => w.employee_id).map((w) => [w.employee_id!.trim().toLowerCase(), w]));
    const byName = new Map<string, ExistingWorker[]>();
    for (const worker of crew) {
        const key = personKey(worker.name);
        byName.set(key, [...(byName.get(key) ?? []), worker]);
    }
    const seen = new Map<string, CrewRow>(); // last row wins per person
    const problems: CrewUploadResult["problems"] = [];
    let rows = 0;

    sheet.rows.slice(h + 1).forEach((r, i) => {
        const rowNumber = h + i + 2;
        const cells = r ?? [];
        if (!cells.some((v) => norm(v))) return;
        rows++;
        const text = cells.map(norm).filter(Boolean).join(" · ").slice(0, 90);
        const bad = (reason: string) => problems.push({ row: rowNumber, text, reason });

        const name = (c.name !== undefined ? norm(cells[c.name])
            : [c.first, c.last].filter((x) => x !== undefined).map((x) => norm(cells[x!])).join(" ")).replace(/\s+/g, " ").trim();
        if (!name) return bad("No name.");
        if (name.length > 80) return bad("Name is longer than 80 characters.");

        const days = c.days !== undefined ? parseDays(cells[c.days])
            : UPLOAD_DAYS.filter((d) => c.perDay[d] !== undefined && TRUTHY.test(norm(cells[c.perDay[d]!])));
        if (days === null) return bad(`Couldn't read the days “${norm(cells[c.days!])}”. Write them like Mon-Fri or MWF (Mon–Sat only).`);
        if (!days.length) return bad("No working days.");

        let streams: CrewTruck[] | null = [...CREW_TRUCKS];
        if (c.trucks !== undefined) streams = parseTrucks(cells[c.trucks]);
        else if (Object.keys(c.perTruck).length) streams = CREW_TRUCKS.filter((t) => c.perTruck[t] !== undefined && TRUTHY.test(norm(cells[c.perTruck[t]!])));
        if (streams === null) return bad(`Couldn't read the trucks “${norm(cells[c.trucks!])}”. Use Landfill, Recycling, Compost or All.`);
        if (!streams.length) return bad("No trucks this person can drive.");

        const max = c.max !== undefined ? whole(cells[c.max], DEFAULT_MAX, 1, 500) : DEFAULT_MAX;
        if (max === null) return bad(`Max per shift “${norm(cells[c.max!])}” must be a whole number from 1 to 500.`);
        const overtime = c.overtime !== undefined ? whole(cells[c.overtime], DEFAULT_OVERTIME, 0, 200) : DEFAULT_OVERTIME;
        if (overtime === null) return bad(`Overtime “${norm(cells[c.overtime!])}” must be a whole number from 0 to 200.`);
        const active = c.active !== undefined ? readActive(cells[c.active]) : true;
        if (active === null) return bad(`Couldn't tell if “${norm(cells[c.active!])}” means active or not.`);

        const employee_id = c.employee !== undefined ? idText(cells[c.employee]) || null : null;
        const key = employee_id ? `id:${employee_id.toLowerCase()}` : `name:${personKey(name)}`;
        seen.set(key, { row: rowNumber, name, employee_id, streams, days, max_lifts_per_shift: max, overtime_lifts: overtime, active });
    });

    const added: CrewChange[] = [], updated: CrewChange[] = [], unchanged: CrewChange[] = [];
    const matchedIds = new Set<string>();
    const fmt = (xs: string[]) => xs.join(", ") || "none";
    const fmtDays = (xs: string[]) => xs.map((d) => d[0] + d.slice(1).toLowerCase()).join(" ") || "none";
    for (const row of seen.values()) {
        const idMatch = row.employee_id ? byId.get(row.employee_id.toLowerCase()) : null;
        const nameMatches = byName.get(personKey(row.name)) ?? [];
        if (!idMatch && nameMatches.length > 1) {
            problems.push({ row: row.row, text: row.name, reason: "More than one worker has this name. Supply the matching employee ID." });
            nameMatches.forEach((worker) => matchedIds.add(worker.id));
            continue;
        }
        const existing = idMatch || nameMatches[0] || null;
        if (existing && row.employee_id && existing.employee_id && existing.employee_id.toLowerCase() !== row.employee_id.toLowerCase()) {
            problems.push({ row: row.row, text: row.name, reason: "This name matches a worker with a different employee ID. Check the ID before importing." });
            matchedIds.add(existing.id);
            continue;
        }
        if (!existing) { added.push({ row, existing: null, changes: [] }); continue; }
        matchedIds.add(existing.id);
        if (!row.employee_id) row.employee_id = existing.employee_id;
        if (c.active === undefined) row.active = existing.active;
        const changes: string[] = [];
        // same name apart from capitals or spacing: keep the crew's spelling
        if (personKey(existing.name) !== personKey(row.name)) changes.push(`name ${existing.name} → ${row.name}`);
        else row.name = existing.name;
        if (row.employee_id && existing.employee_id !== row.employee_id) changes.push(`employee ID → ${row.employee_id}`);
        if (existing.days.join() !== row.days.join()) changes.push(`days ${fmtDays(existing.days)} → ${fmtDays(row.days)}`);
        if (c.trucks !== undefined || Object.keys(c.perTruck).length) {
            if (existing.streams.join() !== row.streams.join()) changes.push(`trucks ${fmt(existing.streams)} → ${fmt(row.streams)}`);
        } else row.streams = existing.streams as CrewTruck[]; // file has no trucks column: keep theirs
        if (c.max !== undefined) {
            if (existing.max_lifts_per_shift !== row.max_lifts_per_shift) changes.push(`max ${existing.max_lifts_per_shift} → ${row.max_lifts_per_shift}`);
        } else row.max_lifts_per_shift = existing.max_lifts_per_shift;
        if (c.overtime !== undefined) {
            if ((existing.overtime_lifts ?? 0) !== row.overtime_lifts) changes.push(`overtime ${existing.overtime_lifts ?? 0} → ${row.overtime_lifts}`);
        } else row.overtime_lifts = existing.overtime_lifts ?? DEFAULT_OVERTIME;
        if (existing.active !== row.active) changes.push(row.active ? "back to active" : "marked inactive");
        (changes.length ? updated : unchanged).push({ row, existing, changes });
    }

    const defaults: string[] = [];
    if (c.trucks === undefined && !Object.keys(c.perTruck).length) defaults.push("no trucks column: new people can drive all trucks, current people keep theirs");
    if (c.max === undefined) defaults.push(`no max-per-shift column: new people get ${DEFAULT_MAX}, current people keep theirs`);
    if (c.overtime === undefined) defaults.push(`no overtime column: new people get ${DEFAULT_OVERTIME}, current people keep theirs`);

    return {
        sheet: sheet.name, headerRow: h + 1, columns: describe(c, sheet.rows[h] ?? []), defaults, rows,
        added, updated, unchanged,
        notInFile: crew.filter((w) => w.active && !matchedIds.has(w.id)),
        problems,
    };
}
