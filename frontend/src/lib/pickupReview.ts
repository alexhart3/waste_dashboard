/**
 * Pickup review: reads the fullness the crew logs at each pickup and suggests schedule changes.
 *
 * - Adds are weekly: a service whose bins came back 90%+ full or overflowing at 2+ pickups in the last
 *   7 days gets one more pickup day, right away.
 * - Cuts are monthly: a service is only offered one fewer pickup after 4 weeks on the same days with
 *   readings in at least 3 of those weeks, no overflows, nothing 90%+ full, and an average low enough
 *   that the remaining pickups would still be comfortable.
 *
 * Only readings taken since the service's days last changed count, so a new schedule is judged on its own data.
 * Pure functions (no React, no fetch) so the rules can be tested directly.
 */

export const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI"];
const DAY_MS = 86_400_000;

export const RULES = {
    /** Adds: look back this many days. */
    addWindowDays: 7,
    /** A pickup at or above this % full (or overflowing) counts as full. */
    fullAt: 90,
    /** Full pickups in the add window that trigger an add. */
    addMinFullPickups: 2,
    /** Cuts: look back this many days, and the days must have been unchanged this long. */
    cutWindowDays: 28,
    /** Cuts need readings in at least this many separate weeks of the window... */
    cutMinWeeks: 3,
    /** ...and at least this share of the pickups the schedule should have made (never fewer than cutMinVisits). */
    cutMinShare: 0.6,
    cutMinVisits: 4,
    /** When the model gives no audit threshold: after the cut, bins should average no more than this % full. */
    cutProjectedMax: 70,
} as const;

/** One scheduled service, as in pickup-data.json. */
export type ReviewService = {
    key: string;
    location: string;
    stream: string; // "Trash" | "Recycling" | "Organics"
    recommended_days: string;
    drop_threshold?: number | null;
    right_sizing_rule?: string | null;
};

/** One logged pickup, as the dashboard API returns it. */
export type ReviewPickup = {
    building: string;
    stream: string; // "Landfill" | "Recycling" | "Compost"
    collectedAt: string;
    fullness: number | null;
    overflow: boolean;
    serviceKey?: string | null;
};

export type ScheduleVersion = { saved_at: string | null; assignments: { key: string; days: string[] }[] };

export type SuggestionKind = "add" | "cut" | "watch" | "keep" | "no-data";

export type Suggestion = {
    key: string;
    location: string;
    stream: string;
    kind: SuggestionKind;
    from: string[];
    to: string[];
    reason: string;
    /** Logged pickups (separate days) and their average fullness in the window the decision used. */
    visits: number;
    avgFull: number | null;
    fullPickups: number;
    /** When this service's days last changed (null: not known, treated as long ago). */
    since: string | null;
};

export type ReviewResult = {
    suggestions: Suggestion[];
    /** Logged buildings that couldn't be matched to a scheduled service. */
    unmatched: { building: string; stream: string; pickups: number }[];
    matchedPickups: number;
};

export type ReviewInput = {
    services: ReviewService[];
    /** The days each service runs now (the team schedule, else the model's days). */
    currentDays: Map<string, string[]>;
    pickups: ReviewPickup[];
    /** Saved team schedules, any order. */
    history: ScheduleVersion[];
    /** When the model's days took effect (pickup-data.json "generated"), or null if unknown. */
    dataSince: string | null;
    now: number;
};

const STREAM_TO_SERVICE: Record<string, string> = { Landfill: "Trash", Compost: "Organics", Recycling: "Recycling" };
const STOP_WORDS = new Set(["HALL", "THE", "BLDG", "BUILDING", "BLD"]);
const ABBREVIATIONS: Record<string, string> = { UNIV: "UNIVERSITY", CTR: "CENTER", ENGR: "ENGINEERING", SCI: "SCIENCE" };

function tokens(name: string): string[] {
    return name.toUpperCase().replace(/[^A-Z0-9]+/g, " ").split(" ")
        .filter(Boolean).map((t) => ABBREVIATIONS[t] ?? t).filter((t) => !STOP_WORDS.has(t));
}

/**
 * The scheduled location a logged building name refers to: the same words ("Mendocino Hall" = "MENDOCINO"),
 * else the one location whose name contains all of them ("The WELL" → "THE WELL FL"). Ambiguous → null.
 */
export function matchLocation(building: string, locations: string[]): string | null {
    const want = tokens(building);
    if (!want.length) return null;
    const key = want.join(" ");
    const exact = locations.filter((l) => tokens(l).join(" ") === key);
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    const containing = locations.filter((l) => {
        const have = new Set(tokens(l));
        return want.every((t) => have.has(t));
    });
    return containing.length === 1 ? containing[0] : null;
}

const daysOf = (s: string | null | undefined) => (s ?? "").split("/").map((d) => d.trim().toUpperCase()).filter((d) => (DAYS as readonly string[]).includes(d));
const ordered = (days: Iterable<string>) => DAYS.filter((d) => new Set(days).has(d));
const same = (a: string[], b: string[]) => ordered(a).join("/") === ordered(b).join("/");

/** Smallest gap, in days around the week, between pickups (7 when there is only one). */
function minGap(days: string[]): number {
    const idx = days.map((d) => DAYS.indexOf(d as (typeof DAYS)[number])).sort((a, b) => a - b);
    if (idx.length < 2) return 7;
    let gap = 7 - idx[idx.length - 1] + idx[0];
    for (let i = 1; i < idx.length; i++) gap = Math.min(gap, idx[i] - idx[i - 1]);
    return gap;
}

/** How evenly spaced a pattern is: larger smallest gap first, then smaller sum of squared gaps. Higher is better. */
function spacing(days: string[]): [number, number] {
    const idx = days.map((d) => DAYS.indexOf(d as (typeof DAYS)[number])).sort((a, b) => a - b);
    const gaps = idx.map((v, i) => (i ? v - idx[i - 1] : 7 - idx[idx.length - 1] + v));
    return [minGap(days), -gaps.reduce((a, g) => a + g * g, 0)];
}
const better = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/** The most evenly spaced of these patterns (first one wins a tie). */
function mostEven(patterns: string[][]): string[] {
    let best = patterns[0];
    for (const p of patterns.slice(1)) if (better(spacing(p), spacing(best))) best = p;
    return ordered(best);
}

/** One more day, spaced as far as possible from the others (weekdays first, Saturday last). */
export function addDay(days: string[]): string[] | null {
    const options = WEEKDAYS.filter((d) => !days.includes(d));
    if (!options.length) return days.includes("SAT") ? null : ordered([...days, "SAT"]);
    return mostEven(options.map((d) => [...days, d]));
}

/** One fewer day: the model's audit pattern when the service is on the model's days, else the most even spacing. */
export function dropDay(days: string[], service: ReviewService): string[] | null {
    if (days.length < 2) return null;
    const pattern = /Drop to \d+x \(([A-Z/]+)\)/.exec(service.right_sizing_rule ?? "")?.[1];
    if (pattern && same(days, daysOf(service.recommended_days))) {
        const p = daysOf(pattern);
        if (p.length === days.length - 1) return ordered(p);
    }
    return mostEven(days.map((d) => days.filter((x) => x !== d)));
}

/** When each service's days last changed, from the saved schedules (null: unchanged since before we know). */
export function changedSince(input: Pick<ReviewInput, "services" | "currentDays" | "history" | "dataSince" | "now">): Map<string, string | null> {
    const versions = [...input.history].filter((v) => v.saved_at)
        .sort((a, b) => Date.parse(b.saved_at!) - Date.parse(a.saved_at!));
    const result = new Map<string, string | null>();
    for (const s of input.services) {
        const model = daysOf(s.recommended_days);
        const now = input.currentDays.get(s.key) ?? model;
        const daysIn = (v: ScheduleVersion) => v.assignments.find((a) => a.key === s.key)?.days ?? model;
        let since: string | null = null;
        let i = 0;
        while (i < versions.length && same(daysIn(versions[i]), now)) i++;
        if (i < versions.length) since = i > 0 ? versions[i - 1].saved_at : new Date(input.now).toISOString(); // changed at version i-1 (i = 0: not saved yet)
        else if (versions.length && !same(model, now)) since = versions[versions.length - 1].saved_at; // first saved this way
        else since = input.dataSince; // the model's days, unchanged since the data was made
        result.set(s.key, since);
    }
    return result;
}

const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function reviewPickups(input: ReviewInput): ReviewResult {
    const { services, currentDays, now } = input;
    const locations = [...new Set(services.map((s) => s.location))];
    const byLocationStream = new Map(services.map((s) => [`${s.location}|${s.stream}`, s]));
    const byKey = new Map(services.map((s) => [s.key, s]));
    const since = changedSince(input);

    // match each logged pickup to a service
    const readings = new Map<string, { t: number; full: number; overflow: boolean }[]>();
    const unmatched = new Map<string, { building: string; stream: string; pickups: number }>();
    const locationCache = new Map<string, string | null>();
    let matchedPickups = 0;
    for (const p of input.pickups) {
        const t = Date.parse(p.collectedAt);
        if (!Number.isFinite(t) || t > now) continue;
        let service = p.serviceKey ? byKey.get(p.serviceKey) : undefined;
        if (!service) {
            if (!locationCache.has(p.building)) locationCache.set(p.building, matchLocation(p.building, locations));
            const location = locationCache.get(p.building);
            service = location ? byLocationStream.get(`${location}|${STREAM_TO_SERVICE[p.stream] ?? p.stream}`) : undefined;
        }
        if (!service) {
            const k = `${p.building}|${p.stream}`;
            const u = unmatched.get(k) ?? { building: p.building, stream: p.stream, pickups: 0 };
            u.pickups++;
            unmatched.set(k, u);
            continue;
        }
        if (p.fullness === null && !p.overflow) continue; // nothing to learn from
        matchedPickups++;
        const list = readings.get(service.key) ?? [];
        list.push({ t, full: p.fullness ?? 100, overflow: p.overflow });
        readings.set(service.key, list);
    }

    const suggestions: Suggestion[] = services.map((s) => {
        const days = currentDays.get(s.key) ?? daysOf(s.recommended_days);
        const sinceIso = since.get(s.key) ?? null;
        const sinceMs = sinceIso ? Date.parse(sinceIso) : -Infinity;
        const base = { key: s.key, location: s.location, stream: s.stream, from: days, to: days, since: sinceIso };
        const all = (readings.get(s.key) ?? []).filter((r) => r.t >= sinceMs);
        const isFull = (r: { full: number; overflow: boolean }) => r.overflow || r.full >= RULES.fullAt;
        const summarize = (rs: typeof all) => {
            const visitDays = new Set(rs.map((r) => Math.floor(r.t / DAY_MS)));
            return {
                visits: visitDays.size,
                avgFull: rs.length ? Math.round(rs.reduce((a, r) => a + r.full, 0) / rs.length) : null,
                fullPickups: new Set(rs.filter(isFull).map((r) => Math.floor(r.t / DAY_MS))).size,
            };
        };

        // weekly: add a pickup when bins keep coming back full
        const week = all.filter((r) => r.t > now - RULES.addWindowDays * DAY_MS);
        const w = summarize(week);
        if (w.fullPickups >= RULES.addMinFullPickups) {
            const to = addDay(days);
            const what = `${w.fullPickups} of ${plural(w.visits, "pickup")} in the last 7 days were ${RULES.fullAt}%+ full or overflowing`;
            return to
                ? { ...base, ...w, kind: "add", to, reason: `${what}.` }
                : { ...base, ...w, kind: "keep", reason: `${what}, but it's already picked up 6 days a week. Consider a bigger container.` };
        }

        // monthly: cut a pickup when bins have run light for 4 weeks
        const windowStart = now - RULES.cutWindowDays * DAY_MS;
        const month = all.filter((r) => r.t > windowStart);
        const m = summarize(month);
        if (!month.length) return { ...base, ...m, kind: "no-data", reason: "No fullness logged in the last 4 weeks." };
        if (days.length < 2) return { ...base, ...m, kind: "keep", reason: `Averaged ${m.avgFull}% full. Already picked up once a week.` };

        const n = days.length;
        const projected = Math.round((m.avgFull! * n) / (n - 1));
        const threshold = s.drop_threshold != null ? Math.round(s.drop_threshold * 100) : null;
        const light = m.fullPickups === 0 && !month.some((r) => r.overflow)
            && (threshold !== null ? m.avgFull! <= threshold : projected <= RULES.cutProjectedMax);
        if (!light) return { ...base, ...m, kind: "keep", reason: `Averaged ${m.avgFull}% full over ${plural(m.visits, "pickup")}.` };

        const weeks = new Set(month.map((r) => Math.floor((r.t - windowStart) / (7 * DAY_MS)))).size;
        const needed = Math.max(RULES.cutMinVisits, Math.ceil(RULES.cutMinShare * n * (RULES.cutWindowDays / 7)));
        const lightText = `Averaging ${m.avgFull}% full`;
        if (sinceMs > windowStart) {
            const opens = sinceMs + RULES.cutWindowDays * DAY_MS;
            return { ...base, ...m, kind: "watch", reason: `${lightText}, but its days changed ${shortDate(sinceMs)}. Cut review opens ${shortDate(opens)}.` };
        }
        if (weeks < RULES.cutMinWeeks || m.visits < needed) {
            return { ...base, ...m, kind: "watch", reason: `${lightText}, but only ${plural(m.visits, "pickup")} logged in ${plural(weeks, "week")}. Needs ${needed} pickups across ${RULES.cutMinWeeks}+ weeks.` };
        }
        const to = dropDay(days, s)!;
        const bar = threshold !== null ? `under the ${threshold}% audit threshold` : `with one fewer pickup they'd average about ${projected}%`;
        return { ...base, ...m, kind: "cut", to, reason: `${lightText} over ${plural(m.visits, "pickup")} in 4 weeks, never ${RULES.fullAt}%+ full: ${bar}.` };
    });

    const rank: Record<SuggestionKind, number> = { add: 0, cut: 1, watch: 2, keep: 3, "no-data": 4 };
    suggestions.sort((a, b) => rank[a.kind] - rank[b.kind] || (b.fullPickups - a.fullPickups) || (a.avgFull ?? 0) - (b.avgFull ?? 0) || a.location.localeCompare(b.location));
    return {
        suggestions,
        unmatched: [...unmatched.values()].sort((a, b) => b.pickups - a.pickups),
        matchedPickups,
    };
}
