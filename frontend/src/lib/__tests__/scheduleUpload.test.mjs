import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchUpload, parseCsv, parseDays, parseStream } from '../scheduleUpload.ts';

const services = [
    { key: '201003-Trash', account: '201003', location: 'ALPINE', stream: 'Trash' },
    { key: '201003-Recycling', account: '201003', location: 'ALPINE', stream: 'Recycling' },
    { key: '202442-Trash', account: '202442', location: 'FOLSOM HALL', stream: 'Trash' },
    { key: '202442-Organics', account: '202442', location: 'FOLSOM HALL', stream: 'Organics' },
    { key: '201009-Organics', account: '201009', location: 'BRIGHTON', stream: 'Organics' },
];

test('reads the ways people write pickup days', () => {
    const cases = {
        'Mon/Wed/Fri': ['MON', 'WED', 'FRI'], 'MWF': ['MON', 'WED', 'FRI'], 'M W F': ['MON', 'WED', 'FRI'],
        'TTh': ['TUE', 'THU'], 'Tue & Thu': ['TUE', 'THU'], 'tuesday, thursday': ['TUE', 'THU'],
        'M-F': ['MON', 'TUE', 'WED', 'THU', 'FRI'], 'Mon - Fri': ['MON', 'TUE', 'WED', 'THU', 'FRI'], 'daily': ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        'Tue-Thu': ['TUE', 'WED', 'THU'], 'MTWRF': ['MON', 'TUE', 'WED', 'THU', 'FRI'], 'Sat': ['SAT'], 'MON/TUE/WED/THU/FRI/SAT': ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
        '': [], 'on call': [],
    };
    for (const [text, days] of Object.entries(cases)) assert.deepEqual(parseDays(text), days, text);
    assert.equal(parseDays('every other week'), null);
    assert.equal(parseDays('3x'), null);
});

test('reads waste types in the dashboard and client names', () => {
    assert.equal(parseStream('Landfill'), 'Trash');
    assert.equal(parseStream('MSW'), 'Trash');
    assert.equal(parseStream('Single Stream Recycling'), 'Recycling');
    assert.equal(parseStream('Compost'), 'Organics');
    assert.equal(parseStream('Food waste'), 'Organics');
    assert.equal(parseStream('Glass'), null);
});

test('a days column, matched on account number and waste type', () => {
    const rows = [
        ['Campus pickup schedule 2027'],          // title rows above the header are skipped
        [],
        ['Account #', 'Building', 'Waste Type', 'Pickup Days'],
        [201003, 'Alpine', 'Landfill', 'M/W/F'],
        [201003, 'Alpine', 'Recycling', 'Tue'],
        ['202442', 'Folsom Hall', 'Compost', 'TTh'],
    ];
    const r = matchUpload([{ name: 'Sheet1', rows }], services);
    assert.equal(r.headerRow, 3);
    assert.deepEqual(r.matches.map((m) => [m.key, m.days.join('/'), m.row]), [
        ['201003-Trash', 'MON/WED/FRI', 4], ['201003-Recycling', 'TUE', 5], ['202442-Organics', 'TUE/THU', 6],
    ]);
    assert.deepEqual(r.problems, []);
});

test('one column per day marked X, matched on building name', () => {
    const rows = [
        ['Location', 'Stream', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        ['Brighton', 'Organics', '', 'X', '', 'x', '', ''],
        ['Folsom', 'Trash', 'yes', '', 'yes', '', 'yes', ''],
    ];
    const r = matchUpload([{ rows }], services);
    assert.deepEqual(r.matches.map((m) => [m.key, m.days.join('/')]), [['201009-Organics', 'TUE/THU'], ['202442-Trash', 'MON/WED/FRI']]);
});

test('this tool’s own Export CSV loads back', () => {
    const csv = 'account,location,category,stream,containers,size,pickups_per_week,MON,TUE,WED,THU,FRI,SAT,time_window,overflow_risk_at_70pct\n' +
        '201003,ALPINE,Academic,Landfill,2,4YD,3,X,,X,,X,,5:00-7:00 AM,27.2%\n' +
        '"201009","BRIGHTON","Academic","Compost",1,64GAL,1,,X,,,,,"5:00-7:00 AM",0.0%\n';
    const r = matchUpload([{ rows: parseCsv(csv) }], services);
    assert.deepEqual(r.matches.map((m) => [m.key, m.days.join('/')]), [['201003-Trash', 'MON/WED/FRI'], ['201009-Organics', 'TUE']]);
});

test('rows it cannot use are reported with the reason, not guessed', () => {
    const rows = [
        ['Account', 'Building', 'Type', 'Days'],
        ['999999', 'Unknown Hall', 'Trash', 'Mon'],         // not a service
        ['201003', 'Alpine', '', 'Mon'],                     // Alpine has two waste types: ambiguous
        ['201003', 'Alpine', 'Glass', 'Mon'],                // unknown waste type
        ['201009', 'Brighton', 'Organics', 'every other week'], // unreadable days
        ['201009', 'Brighton', 'Organics', 'Fri'],
    ];
    const r = matchUpload([{ rows }], services);
    assert.deepEqual(r.problems.map((p) => p.row), [2, 3, 4, 5]);
    assert.match(r.problems[1].reason, /more than one waste type/i);
    assert.deepEqual(r.matches.map((m) => [m.key, m.days.join('/')]), [['201009-Organics', 'FRI']]);
});

test('a service listed twice keeps the last row', () => {
    const rows = [['Account', 'Type', 'Days'], ['201009', 'Organics', 'Mon'], ['201009', 'Organics', 'Thu']];
    const r = matchUpload([{ rows }], services);
    assert.equal(r.duplicates, 1);
    assert.deepEqual(r.matches[0].days, ['THU']);
});

test('a file without usable columns explains what is needed', () => {
    assert.throws(() => matchUpload([{ rows: [['Name', 'Notes'], ['x', 'y']] }], services), /account or building column/);
});

test('CSV with quotes and semicolons', () => {
    assert.deepEqual(parseCsv('a;b\n"x;1";"say ""hi"""\n'), [['a', 'b'], ['x;1', 'say "hi"']]);
});
