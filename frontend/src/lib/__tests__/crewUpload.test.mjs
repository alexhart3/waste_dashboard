import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchCrewUpload, parseTrucks } from '../crewUpload.ts';

const crew = [
    { id: 'w-ana', name: 'Ana Lopez', employee_id: 'E100', streams: ['Landfill'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], max_lifts_per_shift: 40, overtime_lifts: 10, active: true },
    { id: 'w-luis', name: 'Luis Ortega', employee_id: null, streams: ['Landfill', 'Recycling'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], max_lifts_per_shift: 40, overtime_lifts: 10, active: true },
    { id: 'w-mei', name: 'Mei Chen', employee_id: null, streams: ['Recycling', 'Compost'], days: ['MON', 'WED'], max_lifts_per_shift: 40, overtime_lifts: 10, active: true },
];

test('reads trucks written different ways', () => {
    assert.deepEqual(parseTrucks('Landfill, Recycling'), ['Landfill', 'Recycling']);
    assert.deepEqual(parseTrucks('Trash / Organics'), ['Landfill', 'Compost']);
    assert.deepEqual(parseTrucks('All'), ['Landfill', 'Recycling', 'Compost']);
    assert.deepEqual(parseTrucks('recycling and compost'), ['Recycling', 'Compost']);
    assert.equal(parseTrucks('Forklift'), null);
});

test('adds new people, updates changed ones, leaves the rest', () => {
    const rows = [
        ['Crew roster – Spring 2027'],
        ['Name', 'Employee ID', 'Days Available', 'Trucks', 'Max per shift', 'Overtime'],
        ['Bob Smith', 'E200', 'Mon-Fri', 'All', 35, 15],
        ['Ana Lopez', 'E100', 'MWF', 'Landfill', 40, 10],               // matched by ID: days change
        ['luis ortega', '', 'Mon-Fri', 'Landfill, Recycling', '40', '10'], // matched by name (any case): no change
    ];
    const r = matchCrewUpload([{ name: 'Roster', rows }], crew);
    assert.equal(r.headerRow, 2);
    assert.deepEqual(r.added.map((a) => [a.row.name, a.row.days.join('/'), a.row.streams.join('/'), a.row.max_lifts_per_shift, a.row.overtime_lifts]),
        [['Bob Smith', 'MON/TUE/WED/THU/FRI', 'Landfill/Recycling/Compost', 35, 15]]);
    assert.deepEqual(r.updated.map((u) => [u.existing.id, u.changes]), [['w-ana', ['days Mon Tue Wed Thu Fri → Mon Wed Fri']]]);
    assert.deepEqual(r.unchanged.map((u) => u.existing.id), ['w-luis']);
    assert.deepEqual(r.notInFile.map((w) => w.id), ['w-mei']);
    assert.deepEqual(r.problems, []);
});

test('one column per day and per truck, first and last name columns', () => {
    const rows = [
        ['First Name', 'Last Name', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Landfill', 'Recycling', 'Compost'],
        ['Jordan', 'Lee', 'x', 'x', '', 'x', 'x', 'x', 'x', '', 'x'],
    ];
    const r = matchCrewUpload([{ rows }], []);
    const j = r.added[0].row;
    assert.deepEqual([j.name, j.days.join('/'), j.streams.join('/')], ['Jordan Lee', 'MON/TUE/THU/FRI/SAT', 'Landfill/Compost']);
});

test('without trucks or limits columns, current people keep theirs and new people get defaults', () => {
    const rows = [['Worker', 'Availability'], ['Mei Chen', 'Mon/Wed/Fri'], ['Sam Diaz', 'TTh']];
    const r = matchCrewUpload([{ rows }], crew);
    assert.deepEqual(r.updated[0].changes, ['days Mon Wed → Mon Wed Fri']);
    assert.deepEqual(r.updated[0].row.streams, ['Recycling', 'Compost']);
    assert.deepEqual([r.added[0].row.streams.length, r.added[0].row.max_lifts_per_shift, r.added[0].row.overtime_lifts], [3, 40, 10]);
    assert.equal(r.defaults.length, 4); // trucks, max, overtime, shift hours
});

test('status column can mark someone inactive', () => {
    const rows = [['Name', 'Days', 'Status'], ['Ana Lopez', 'M-F', 'On leave']];
    const r = matchCrewUpload([{ rows }], crew);
    assert.deepEqual(r.updated[0].changes, ['marked inactive']);
    assert.equal(r.updated[0].row.active, false);
});

test('rows it cannot use are reported, not guessed', () => {
    const rows = [
        ['Name', 'Days', 'Trucks', 'Max'],
        ['', 'Mon', 'All', 40],
        ['Kim', 'weekends', 'All', 40],
        ['Lee', 'Mon', 'Forklift', 40],
        ['Pat', 'Mon', 'All', 'lots'],
        ['Ray', '', 'All', 40],
        ['Sky', 'Tue', 'All', 40],
    ];
    const r = matchCrewUpload([{ rows }], []);
    assert.deepEqual(r.problems.map((p) => p.row), [2, 3, 4, 5, 6]);
    assert.deepEqual(r.added.map((a) => a.row.name), ['Sky']);
});

test('a file without a name and days explains what is needed', () => {
    assert.throws(() => matchCrewUpload([{ rows: [['Account', 'Building'], ['1', 'x']] }], crew), /name column/);
});

test('an upload without IDs or status preserves existing employee IDs and inactive status', () => {
    const inactive = [{ ...crew[0], active: false }];
    const result = matchCrewUpload([{ rows: [['Name', 'Days'], ['Ana Lopez', 'MWF']] }], inactive);
    assert.equal(result.updated.length, 1);
    assert.equal(result.updated[0].row.employee_id, 'E100');
    assert.equal(result.updated[0].row.active, false);
});

test('conflicting IDs and ambiguous names cannot overwrite or deactivate existing workers', () => {
    const conflict = matchCrewUpload([{ rows: [['Name', 'Employee ID', 'Days'], ['Ana Lopez', 'WRONG', 'MWF']] }], crew);
    assert.equal(conflict.updated.length, 0);
    assert.equal(conflict.problems.length, 1);
    assert.equal(conflict.notInFile.some((w) => w.id === 'w-ana'), false);
    const duplicates = [crew[0], { ...crew[0], id: 'other', employee_id: 'E999' }];
    const ambiguous = matchCrewUpload([{ rows: [['Name', 'Days'], ['Ana Lopez', 'MWF']] }], duplicates);
    assert.equal(ambiguous.updated.length, 0);
    assert.equal(ambiguous.problems.length, 1);
    assert.equal(ambiguous.notInFile.length, 0);
});

test('reads shift hours written the usual ways', async () => {
    const { parseClock, parseShift } = await import('../crewUpload.ts');
    assert.equal(parseClock('5:30 AM'), '05:30');
    assert.equal(parseClock('5am'), '05:00');
    assert.equal(parseClock('1:30 p.m.'), '13:30');
    assert.equal(parseClock('17:00'), '17:00');
    assert.equal(parseClock('noon'), '12:00');
    assert.equal(parseClock(0.25), '06:00'); // Excel time
    assert.equal(parseClock('soon'), null);
    assert.equal(parseClock('13:00 PM'), null);
    assert.deepEqual(parseShift('5:00 AM - 1:30 PM'), ['05:00', '13:30']);
    assert.deepEqual(parseShift('5am-1:30pm'), ['05:00', '13:30']);
    assert.deepEqual(parseShift('05:00–13:30'), ['05:00', '13:30']);
    assert.deepEqual(parseShift('6 to 2:30'), ['06:00', '14:30']); // a bare end before the start is the afternoon
    assert.equal(parseShift('5:00 AM'), null);
});

test('shift hours from a staff list: one column, or start and end', async () => {
    const { matchCrewUpload } = await import('../crewUpload.ts');
    const one = matchCrewUpload([{ rows: [['Name', 'Days', 'Shift'], ['Ana', 'M-F', '6:00 AM - 2:30 PM'], ['Bo', 'MWF', 'whenever']] }], []);
    assert.equal(one.added[0].row.shift_start, '06:00');
    assert.equal(one.added[0].row.shift_end, '14:30');
    assert.match(one.problems[0].reason, /shift hours “whenever”/);
    const two = matchCrewUpload([{ rows: [['Name', 'Days', 'Start time', 'End time'], ['Ana', 'M-F', '7:30', '4']] }], []);
    assert.deepEqual([two.added[0].row.shift_start, two.added[0].row.shift_end], ['07:30', '16:00']);
    const existing = [{ id: 'w1', name: 'Ana', employee_id: null, streams: ['Landfill'], days: ['MON'], max_lifts_per_shift: 40, shift_start: '05:00', shift_end: '13:30', active: true }];
    const keep = matchCrewUpload([{ rows: [['Name', 'Days'], ['Ana', 'Mon']] }], existing);
    assert.equal(keep.unchanged.length, 1); // no hours column: keeps her hours
    assert.equal(keep.unchanged[0].row.shift_start, '05:00');
    const change = matchCrewUpload([{ rows: [['Name', 'Days', 'Hours'], ['Ana', 'Mon', '6am-2:30pm']] }], existing);
    assert.deepEqual(change.updated[0].changes, ['hours 05:00–13:30 → 06:00–14:30']);
});
