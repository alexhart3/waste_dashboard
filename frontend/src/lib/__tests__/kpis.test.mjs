import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeKpis, delta, periodName, previousRange } from '../kpis.ts';

test('the previous period is the same length, just before', () => {
    assert.deepEqual(previousRange('2026-11-01', '2026-11-30'), { start: '2026-10-02', end: '2026-10-31', days: 30 });
    assert.deepEqual(previousRange('2026-11-15', '2026-11-28'), { start: '2026-11-01', end: '2026-11-14', days: 14 });
    assert.equal(previousRange('', '2026-11-30'), null);
    assert.equal(previousRange('2026-11-30', '2026-11-01'), null);
});

test('names the comparison', () => {
    assert.equal(periodName('2026-11-01', '2026-11-30'), 'October');
    assert.equal(periodName('2026-01-01', '2026-01-31'), 'December');
    assert.equal(periodName('2026-11-15', '2026-11-28'), 'previous 14 days');
});

test('card numbers', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const pickups = [{ fullness: 30, contaminated: false }, { fullness: 70, contaminated: true }, { fullness: null, contaminated: false }];
    const schedule = [
        { scheduledAt: '2026-11-29T07:00:00Z', fulfilled: true, pickupId: 'a' },
        { scheduledAt: '2026-11-29T07:00:00Z', fulfilled: false, pickupId: null },
        { scheduledAt: '2026-12-01T07:00:00Z', fulfilled: false, pickupId: null }, // not due yet
    ];
    const k = computeKpis(pickups, schedule, now);
    assert.deepEqual([k.pickups, k.missed, k.due, k.missedRate, k.underHalf, k.avgFullness, k.contaminationRate], [3, 1, 2, 50, 1, 50, 33]);
});

test('says which way a change went, and whether that is good', () => {
    assert.deepEqual(delta(4, 7, 'count', 'down', 'October'), { text: '−3 vs October', tone: 'good' });
    assert.deepEqual(delta(12, 9, 'pts', 'down', 'October'), { text: '+3 pts vs October', tone: 'bad' });
    assert.deepEqual(delta(58, 46, 'pts', 'either', 'October'), { text: '+12 pts vs October', tone: 'neutral' });
    assert.deepEqual(delta(5, 5, 'count', 'up', 'October'), { text: 'no change vs October', tone: 'neutral' });
    assert.equal(delta(5, null, 'count', 'up', 'October'), null);
});
