/** Builds the data for the pickup schedule PDF from the widget's getSchedule() output. Pure: no DOM, no PDF library. */

export const SCHEDULE_DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export const HIGH_RISK = 0.2; // overflow risk at or above this is flagged

/** The client data uses Trash/Organics; this dashboard uses Landfill/Compost. */
const STREAM_NAMES: Record<string, string> = { Trash: "Landfill", Organics: "Compost" };
export const streamName = (s: string) => STREAM_NAMES[s] ?? s;

export type ScheduleRow = {
    key: string;
    account: string;
    location: string;
    category: string;
    stream: string;
    containers: number;
    size: string;
    days: string[];
    time_window: string;
    current_days?: string[];
    overflow_risk?: number;
    safe_fill?: number;
};

export type ScheduleReportRow = ScheduleRow & { streamLabel: string; changed: boolean };

export type ScheduleReportModel = {
    title: string;
    generatedAt: Date;
    maxLiftsPerDay: number | null;
    services: number;
    liftsPerWeek: number;
    liftsByDay: { day: string; lifts: number; services: number; over: boolean }[];
    changed: number;
    highRisk: ScheduleReportRow[];
    rows: ScheduleReportRow[];
};

const same = (a: string[], b: string[]) => a.length === b.length && a.every((d) => b.includes(d));

export function buildScheduleModel(schedule: ScheduleRow[], opts: { generatedAt: Date; maxLiftsPerDay?: number | null }): ScheduleReportModel {
    const cap = opts.maxLiftsPerDay && opts.maxLiftsPerDay > 0 ? opts.maxLiftsPerDay : null;
    const rows: ScheduleReportRow[] = schedule
        .map((r) => ({
            ...r,
            streamLabel: streamName(r.stream),
            changed: Array.isArray(r.current_days) && !same(r.days, r.current_days),
        }))
        .sort((a, b) => a.location.localeCompare(b.location) || a.streamLabel.localeCompare(b.streamLabel) || a.account.localeCompare(b.account));

    const liftsByDay = SCHEDULE_DAYS.map((day) => {
        const on = rows.filter((r) => r.days.includes(day));
        const lifts = on.reduce((a, r) => a + r.containers, 0);
        return { day, lifts, services: on.length, over: cap !== null && lifts > cap };
    });

    return {
        title: "Pickup schedule",
        generatedAt: opts.generatedAt,
        maxLiftsPerDay: cap,
        services: rows.length,
        liftsPerWeek: liftsByDay.reduce((a, d) => a + d.lifts, 0),
        liftsByDay,
        changed: rows.filter((r) => r.changed).length,
        highRisk: rows
            .filter((r) => (r.overflow_risk ?? 0) >= HIGH_RISK)
            .sort((a, b) => (b.overflow_risk ?? 0) - (a.overflow_risk ?? 0)),
        rows,
    };
}

export function scheduleFilename(generatedAt: Date) {
    const d = generatedAt;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `pickup-schedule-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.pdf`;
}
