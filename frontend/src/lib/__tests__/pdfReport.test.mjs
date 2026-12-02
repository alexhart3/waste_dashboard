import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReportModel, reportFilename } from '../pdfReport.ts';

const pickup = (extras = {}) => ({
    id: 'PU-1', collectedAt: '2026-10-05T16:00:00Z', driver: 'Driver', building: 'Library',
    binId: 'B-1', stream: 'Recycling', containerSize: '64GAL', fullness: 75,
    contaminated: false, contaminationCategory: null, overflow: false,
    status: 'Completed', photoUrl: null, ...extras,
});
const scheduled = (extras = {}) => ({
    id: 'S-1', scheduledAt: '2026-10-05T15:00:00Z', pickupId: 'PU-1', fulfilled: true, driver: 'Driver',
    building: 'Library', binId: 'B-1', stream: 'Recycling', containerSize: '64GAL', ...extras,
});
const cost = (building, month, dollars) => ({ id: `C-${building}-${month}`, building, month: `${month}-01`, amountCents: dollars * 100, currency: 'USD' });
const filters = { startDate: '2026-09-01', endDate: '2026-10-31', containerSize: '', driver: '', building: '', stream: '' };
const generatedAt = new Date('2026-11-19T12:00:00Z');

test('totals count missed services, excess, overflows and contamination', () => {
    const model = buildReportModel({
        pickups: [pickup(), pickup({ id: 'PU-2', fullness: 25, contaminated: true }), pickup({ id: 'PU-3', fullness: 100, overflow: true })],
        schedule: [scheduled(), scheduled({ id: 'S-2' }), scheduled({ id: 'S-3' }), scheduled({ id: 'S-4', fulfilled: false, pickupId: null })],
        costs: [], filters, generatedAt, demo: false,
    });
    assert.equal(model.totals.pickups, 3);
    assert.equal(model.totals.missed, 1);
    assert.equal(model.totals.excess, 1);
    assert.equal(model.totals.overflows, 1);
    assert.equal(model.totals.contaminated, 1);
    assert.equal(Math.round(model.totals.avgFullness), 67);
    assert.equal(model.totals.completionRate, 0.75);
});

test('a finished month with pickups but no cost record is reported as a missing invoice', () => {
    const costs = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].map((m) => cost('Library', m, 1000));
    const model = buildReportModel({ pickups: [pickup()], schedule: [scheduled()], costs, filters, generatedAt, demo: false });
    assert.deepEqual(model.missingCosts.map((m) => [m.building, m.month, m.expectedCents]), [['Library', '2026-10', 100000]]);
});

test('the current, unfinished month is not reported as missing', () => {
    const model = buildReportModel({
        pickups: [pickup({ collectedAt: '2026-11-05T16:00:00Z' })], schedule: [],
        costs: [], filters: { ...filters, endDate: '2026-11-30' }, generatedAt, demo: false,
    });
    assert.equal(model.missingCosts.length, 0);
});

test('costs follow the location filter and flag unusual months', () => {
    const costs = [...['2026-05', '2026-06', '2026-07', '2026-08'].map((m) => cost('Library', m, 1000)),
        cost('Library', '2026-09', 1000), cost('Library', '2026-10', 1800), cost('Union', '2026-10', 500)];
    const model = buildReportModel({ pickups: [pickup()], schedule: [], costs, filters: { ...filters, building: 'Library' }, generatedAt, demo: false });
    assert.equal(model.costTotalCents, 280000);
    assert.deepEqual(model.unusualCosts.map((u) => [u.month, Math.round(u.change * 100)]), [['2026-10', 80]]);
});

test('PDF filenames are safe and mark demo exports', () => {
    assert.equal(reportFilename({ ...filters, building: 'The WELL / Union' }, true), 'demo-waste-report_The-WELL-Union_2026-09-01_2026-10-31.pdf');
    assert.equal(reportFilename({ ...filters, startDate: '', endDate: '' }, false), 'waste-report_all-locations_all-dates_latest.pdf');
});

test('future services and linked pickups are excluded from missed totals and follow-ups', () => {
    const model = buildReportModel({ pickups: [], schedule: [
        scheduled({ id: 'past', fulfilled: false, pickupId: null }),
        scheduled({ id: 'linked', fulfilled: false, pickupId: 'PU-1' }),
        scheduled({ id: 'future', scheduledAt: '2027-01-01T12:00:00Z', fulfilled: false, pickupId: null }),
    ], costs: [], filters, generatedAt, demo: false });
    assert.equal(model.totals.missed, 1);
    assert.equal(model.followUps.length, 1);
    assert.equal(model.totals.completionRate, 0.5);
});
