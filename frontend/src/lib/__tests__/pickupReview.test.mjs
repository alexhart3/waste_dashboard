import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDay, changedSince, dropDay, matchLocation, reviewPickups } from '../pickupReview.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T18:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();

const services = [
    { key: '1-Trash', location: 'MENDOCINO', stream: 'Trash', recommended_days: 'MON/WED/FRI',
      drop_threshold: 0.42, right_sizing_rule: 'Drop to 2x (TUE/THU) if audit shows bins average <= 42% full' },
    { key: '2-Recycling', location: 'THE WELL FL', stream: 'Recycling', recommended_days: 'TUE/THU' },
    { key: '3-Organics', location: 'DINING COMMONS', stream: 'Organics', recommended_days: 'MON/THU' },
    { key: '4-Trash', location: 'ALPINE', stream: 'Trash', recommended_days: 'WED' },
    { key: '5-Trash', location: 'UNIVERSITY UNION', stream: 'Trash', recommended_days: 'MON/WED/FRI' },
    { key: '6-Trash', location: 'UNIV UNION E.DOCK', stream: 'Trash', recommended_days: 'TUE' },
];
const model = new Map(services.map((s) => [s.key, s.recommended_days.split('/')]));
const pickup = (building, stream, daysAgo, fullness, overflow = false) =>
    ({ building, stream, collectedAt: ago(daysAgo), fullness, overflow });
const run = (pickups, extra = {}) => reviewPickups({
    services, currentDays: model, pickups, history: [], dataSince: '2026-10-01', now: NOW, ...extra,
});
const find = (result, key) => result.suggestions.find((s) => s.key === key);

/** Every scheduled day for `weeks` weeks back, at the given fullness. */
function regular(building, stream, days, weeks, fullness) {
    const out = [];
    for (let d = 1; d <= weeks * 7; d++) {
        const dow = new Date(NOW - d * DAY).getUTCDay(); // 0 = Sun
        if (days.includes(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][dow])) out.push(pickup(building, stream, d, fullness));
    }
    return out;
}

test('matches logged building names to scheduled locations', () => {
    const locations = services.map((s) => s.location);
    assert.equal(matchLocation('Mendocino Hall', locations), 'MENDOCINO');
    assert.equal(matchLocation('The WELL', locations), 'THE WELL FL');
    assert.equal(matchLocation('University Union', locations), 'UNIVERSITY UNION'); // exact beats "UNIV UNION E.DOCK"
    assert.equal(matchLocation('Union', locations), null); // two candidates: ambiguous
    assert.equal(matchLocation('Library Quad', locations), null);
});

test('adds a pickup day, spaced away from the others', () => {
    assert.deepEqual(addDay(['WED']), ['MON', 'WED']);
    assert.deepEqual(addDay(['MON', 'THU']), ['MON', 'THU', 'FRI']);
    assert.deepEqual(addDay(['MON', 'TUE', 'WED', 'THU', 'FRI']), ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
    assert.equal(addDay(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']), null);
});

test("drops a day using the model's audit pattern when the service is on the model's days", () => {
    assert.deepEqual(dropDay(['MON', 'WED', 'FRI'], services[0]), ['TUE', 'THU']);
    assert.deepEqual(dropDay(['MON', 'TUE', 'FRI'], services[0]), ['TUE', 'FRI']); // not the model's days: most even spacing
    assert.equal(dropDay(['WED'], services[3]), null);
});

test('weekly: two full pickups in 7 days suggests an add right away', () => {
    const result = run([
        pickup('Dining Commons', 'Compost', 1, 95), pickup('Dining Commons', 'Compost', 4, 60, true),
        pickup('Dining Commons', 'Compost', 9, 100), // outside the week
    ]);
    const s = find(result, '3-Organics');
    assert.equal(s.kind, 'add');
    assert.deepEqual(s.to, ['MON', 'THU', 'FRI']);
    assert.match(s.reason, /2 of 2 pickups in the last 7 days/);
});

test('one full pickup is not enough to add', () => {
    assert.equal(find(run([pickup('Dining Commons', 'Compost', 1, 95), pickup('Dining Commons', 'Compost', 4, 70)]), '3-Organics').kind, 'keep');
});

test('monthly: four light weeks suggests a cut', () => {
    const result = run(regular('Mendocino Hall', 'Landfill', ['MON', 'WED', 'FRI'], 4, 35));
    const s = find(result, '1-Trash');
    assert.equal(s.kind, 'cut');
    assert.deepEqual(s.to, ['TUE', 'THU']);
    assert.match(s.reason, /42% audit threshold/);
});

test('no cut over the audit threshold, or with any full pickup', () => {
    assert.equal(find(run(regular('Mendocino Hall', 'Landfill', ['MON', 'WED', 'FRI'], 4, 50)), '1-Trash').kind, 'keep');
    const light = regular('Mendocino Hall', 'Landfill', ['MON', 'WED', 'FRI'], 4, 30);
    light[0] = { ...light[0], fullness: 92 }; // one full pickup in the month (one is not enough for an add)
    assert.equal(find(run(light), '1-Trash').kind, 'keep');
});

test('without a model threshold, cuts when the remaining pickups would average 70% or less', () => {
    assert.equal(find(run(regular('The WELL', 'Recycling', ['TUE', 'THU'], 4, 34)), '2-Recycling').kind, 'cut'); // → ~68%
    assert.equal(find(run(regular('The WELL', 'Recycling', ['TUE', 'THU'], 4, 40)), '2-Recycling').kind, 'keep'); // → 80%
});

test('light but too little data waits instead of cutting', () => {
    const s = find(run(regular('Mendocino Hall', 'Landfill', ['MON', 'WED', 'FRI'], 2, 30)), '1-Trash');
    assert.equal(s.kind, 'watch');
    assert.match(s.reason, /Needs 8 pickups across 3\+ weeks/);
});

test('cuts wait 4 weeks after the days change, and older readings do not count', () => {
    const history = [{ saved_at: ago(10), assignments: [{ key: '1-Trash', days: ['MON', 'WED', 'FRI'] }] },
        { saved_at: ago(40), assignments: [{ key: '1-Trash', days: ['MON', 'TUE', 'WED', 'FRI'] }] }];
    const s = find(run(regular('Mendocino Hall', 'Landfill', ['MON', 'WED', 'FRI'], 4, 30), { history }), '1-Trash');
    assert.equal(s.kind, 'watch');
    assert.match(s.reason, /days changed Nov 22\. Cut review opens Dec 20/);
    assert.ok(s.visits <= 5);
});

test('works out when each service last changed days', () => {
    const history = [
        { saved_at: ago(5), assignments: [{ key: '1-Trash', days: ['TUE', 'THU'] }] },
        { saved_at: ago(20), assignments: [{ key: '1-Trash', days: ['TUE', 'THU'] }] },
        { saved_at: ago(30), assignments: [{ key: '1-Trash', days: ['MON', 'WED', 'FRI'] }] },
    ];
    const current = new Map([...model, ['1-Trash', ['TUE', 'THU']]]);
    const since = changedSince({ services, currentDays: current, history, dataSince: '2026-10-01', now: NOW });
    assert.equal(since.get('1-Trash'), ago(20));
    assert.equal(since.get('2-Recycling'), '2026-10-01'); // never edited: since the data
});

test('reports logged buildings that match no service', () => {
    const result = run([pickup('Library Quad', 'Landfill', 1, 50), pickup('Library Quad', 'Landfill', 2, 50)]);
    assert.deepEqual(result.unmatched, [{ building: 'Library Quad', stream: 'Landfill', pickups: 2 }]);
    assert.equal(find(result, '4-Trash').kind, 'no-data');
});

test('an explicit service key on the bin beats name matching', () => {
    const p = { ...pickup('Somewhere else', 'Landfill', 1, 99), serviceKey: '4-Trash' };
    const result = run([p, { ...p, collectedAt: ago(3) }]);
    assert.equal(find(result, '4-Trash').kind, 'add');
    assert.equal(result.unmatched.length, 0);
});
