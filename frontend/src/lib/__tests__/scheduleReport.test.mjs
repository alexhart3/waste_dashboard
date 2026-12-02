import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildScheduleModel, scheduleFilename } from '../scheduleReport.ts';

const row = (extras = {}) => ({
    key: '201003-Trash', account: '201003', location: 'ALPINE', category: 'Academic', stream: 'Trash',
    containers: 2, size: '4YD', days: ['MON', 'WED', 'FRI'], time_window: '5:00-7:00 AM',
    current_days: ['MON', 'WED', 'FRI'], overflow_risk: 0.05, safe_fill: 0.6, ...extras,
});
const generatedAt = new Date(2026, 11, 1, 9, 30);

test('counts lifts per day and per week from containers', () => {
    const m = buildScheduleModel([
        row(),
        row({ key: '201005-Organics', account: '201005', location: 'AMADOR', stream: 'Organics', containers: 1, days: ['TUE'] }),
    ], { generatedAt });
    assert.equal(m.services, 2);
    assert.deepEqual(m.liftsByDay.map((d) => d.lifts), [2, 1, 2, 0, 2, 0]);
    assert.equal(m.liftsPerWeek, 7);
});

test('renames Trash and Organics to the dashboard stream names', () => {
    const m = buildScheduleModel([row(), row({ key: 'x-Organics', stream: 'Organics' }), row({ key: 'x-Recycling', stream: 'Recycling' })], { generatedAt });
    assert.deepEqual(m.rows.map((r) => r.streamLabel).sort(), ['Compost', 'Landfill', 'Recycling']);
});

test('flags days over capacity only when a capacity is given', () => {
    const rows = [row({ containers: 60 }), row({ key: 'b', account: 'b', containers: 50, days: ['MON'] })];
    assert.equal(buildScheduleModel(rows, { generatedAt }).liftsByDay.some((d) => d.over), false);
    const m = buildScheduleModel(rows, { generatedAt, maxLiftsPerDay: 100 });
    assert.deepEqual(m.liftsByDay.filter((d) => d.over).map((d) => d.day), ['MON']);
});

test('marks services whose days differ from the current schedule, ignoring order', () => {
    const m = buildScheduleModel([
        row({ days: ['FRI', 'MON', 'WED'] }),
        row({ key: 'b', account: 'b', days: ['TUE', 'THU'] }),
        row({ key: 'c', account: 'c', current_days: undefined }),
    ], { generatedAt });
    assert.equal(m.changed, 1);
    assert.equal(m.rows.find((r) => r.account === 'b').changed, true);
});

test('lists high-risk services, riskiest first', () => {
    const m = buildScheduleModel([
        row({ key: 'a', account: 'a', overflow_risk: 0.25 }),
        row({ key: 'b', account: 'b', overflow_risk: 0.6 }),
        row({ key: 'c', account: 'c', overflow_risk: 0.1 }),
    ], { generatedAt });
    assert.deepEqual(m.highRisk.map((r) => r.account), ['b', 'a']);
});

test('filename uses the local date', () => {
    assert.equal(scheduleFilename(generatedAt), 'pickup-schedule-2026-12-01.pdf');
});
