import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campusToday, checkRequest, frequentServices, requestState } from '../oncall.ts';

const TODAY = '2026-12-02'; // Wednesday
const req = (requested_for, status = 'requested', service_key = '9-Trash') =>
    ({ id: requested_for + service_key, service_key, location: 'ALUMNI CENTER TEMP', stream: 'Trash', requested_for, note: null, fill_percent: null, status });

test('where a request stands', () => {
    assert.equal(requestState(req('2026-12-02'), TODAY), 'today');
    assert.equal(requestState(req('2026-12-08'), TODAY), 'this-week');   // 6 days ahead: on this week's routes
    assert.equal(requestState(req('2026-12-09'), TODAY), 'upcoming');
    assert.equal(requestState(req('2026-12-01'), TODAY), 'overdue');
    assert.equal(requestState(req('2026-12-01', 'done'), TODAY), 'done');
    assert.equal(requestState(req('2026-12-05', 'cancelled'), TODAY), 'cancelled');
});

test('services requested 4+ times in 4 weeks are flagged for the regular schedule', () => {
    const weekly = ['2026-11-01', '2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02'].map((d) => req(d));
    const rare = [req('2026-11-20', 'requested', '8-Trash'), req('2026-11-27', 'cancelled', '8-Trash')];
    const out = frequentServices([...weekly, ...rare, req('2026-11-30', 'cancelled')], TODAY);
    assert.deepEqual(out.map((f) => [f.key, f.count]), [['9-Trash', 4]]); // Nov 1 is outside the 4 weeks; cancelled ones don't count
});

test('checks a new request before sending it', () => {
    assert.equal(checkRequest({ service_key: '9-Trash', requested_for: '2026-12-04' }, TODAY), null);
    assert.match(checkRequest({ service_key: '', requested_for: '2026-12-04' }, TODAY), /Pick the bin/);
    assert.match(checkRequest({ service_key: '9-Trash', requested_for: '2026-12-01' }, TODAY), /today or a later/);
    assert.match(checkRequest({ service_key: '9-Trash', requested_for: '2026-12-06' }, TODAY), /Sundays/);
    assert.match(checkRequest({ service_key: '9-Trash', requested_for: '2026-12-04', fill_percent: 120 }, TODAY), /0 to 100/);
});

test('today is campus time', () => {
    assert.equal(campusToday(new Date('2026-12-03T05:00:00Z')), '2026-12-02'); // 9 PM in Sacramento
});

test('events are picked up the morning after; Saturday events on Monday', async () => {
    const { dayAfter, checkEvent } = await import('../oncall.ts');
    assert.equal(dayAfter('2026-12-03'), '2026-12-04'); // Thu -> Fri
    assert.equal(dayAfter('2026-12-05'), '2026-12-07'); // Sat -> Mon
    assert.equal(dayAfter('2026-12-31'), '2027-01-01');
    assert.equal(dayAfter('soon'), '');
    const ok = { name: 'Homecoming', event_date: '2026-12-03', pickup_date: '', service_keys: ['9-Trash'] };
    assert.equal(checkEvent(ok, TODAY), null);
    assert.match(checkEvent({ ...ok, name: ' ' }, TODAY), /name/);
    assert.match(checkEvent({ ...ok, service_keys: [] }, TODAY), /at least one bin/);
    assert.match(checkEvent({ ...ok, pickup_date: '2026-12-02', event_date: '2026-12-03' }, TODAY), /before the event/);
    assert.match(checkEvent({ ...ok, event_date: '2026-11-20' }, TODAY), /passed/);
    assert.match(checkEvent({ ...ok, pickup_date: '2026-12-06' }, TODAY), /Sundays/);
});
