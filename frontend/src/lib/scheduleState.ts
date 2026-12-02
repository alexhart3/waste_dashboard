export type Assignment = { key: string; days: string[] };

/** Resolve saved overrides against the current model, ignoring retired services. */
export function resolvedSchedule(model: Assignment[], saved: Assignment[]): Assignment[] {
    const overrides = new Map(saved.map((row) => [row.key, row.days]));
    return model.map((row) => ({ key: row.key, days: [...(overrides.get(row.key) ?? row.days)] }));
}
