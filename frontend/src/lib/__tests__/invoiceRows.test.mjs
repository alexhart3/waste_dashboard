import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampBlankRows, emptyRow, rowProblems, startingRows } from '../invoiceRows.ts';

const missing = (building, month, cents = 125000) => ({ building, month, pickups: 10, expectedCents: cents });

test('starts from the missing invoices', () => {
    const rows = startingRows([missing('Library', '2026-10'), missing('The WELL', '2026-10', null)], null);
    assert.deepEqual(rows.map((r) => [r.building, r.month, r.expected, r.missing]),
        [['Library', '2026-10', '$1,250', true], ['The WELL', '2026-10', '', true]]);
});

test('keeps what was typed last time, adds new missing invoices, drops ones since recorded', () => {
    const draft = [
        { ...emptyRow(), building: 'Library', month: '2026-10', missing: true, invoice: 'INV-77' },   // typed in: kept
        { ...emptyRow(), building: 'Mendocino Hall', month: '2026-09', missing: true },             // recorded since, untouched: dropped
        { ...emptyRow(), building: 'Storage yard', month: '2026-10', amount: '300' },                // added by hand: kept
    ];
    const rows = startingRows([missing('Library', '2026-10'), missing('Dining Commons', '2026-10')], draft);
    assert.deepEqual(rows.map((r) => [r.building, r.invoice || r.amount]),
        [['Library', 'INV-77'], ['Storage yard', '300'], ['Dining Commons', '']]);
});

test('flags amounts and months that would print wrong', () => {
    const ok = { ...emptyRow(), amount: '$1,250.50', month: '2026-10' };
    const badAmount = { ...emptyRow(), amount: 'twelve' };
    const badMonth = { ...emptyRow(), month: 'Oct' };
    const p = rowProblems([ok, badAmount, badMonth, emptyRow()]);
    assert.equal(p.size, 2);
    assert.match(p.get(badAmount.id), /Amount/);
    assert.match(p.get(badMonth.id), /Month/);
});

test('blank rows stay between 0 and 100', () => {
    assert.deepEqual([clampBlankRows(-3), clampBlankRows(7.4), clampBlankRows(500), clampBlankRows(NaN)], [0, 7, 100, 5]);
});

test('the PDF carries every row onto extra pages', async () => {
    const { createReportPdf } = await import('../pdfDocument.ts');
    const { buildReportModel } = await import('../pdfReport.ts');
    const model = buildReportModel({ pickups: [], schedule: [], costs: [], generatedAt: new Date('2026-12-02T12:00:00Z'), demo: false,
        filters: { startDate: '2026-10-01', endDate: '2026-10-31', containerSize: '', driver: '', building: '', stream: '' } });
    const rows = Array.from({ length: 60 }, (_, i) => ({ ...emptyRow(), building: `Building ${i + 1}`, month: '2026-10', invoice: `INV-${i + 1}` }));
    const count = async (blob) => {
        const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');
        return { pages: (text.match(/\/Type \/Page[^s]/g) ?? []).length, fields: (text.match(/\/T \(invoice_\d+_building\)/g) ?? []).length,
            last: text.includes('(INV-60)'), blank: text.includes('/T (invoice_69_building)') };
    };
    const big = await count(createReportPdf(model, { rows, blankRows: 10 }));
    assert.equal(big.fields, 70);       // 60 rows + 10 blank, none cut off
    assert.ok(big.last && big.blank);
    const small = await count(createReportPdf(model, { rows: rows.slice(0, 3), blankRows: 2 }));
    assert.equal(small.fields, 5);
    assert.ok(big.pages >= small.pages + 2, `${big.pages} pages vs ${small.pages}`);
});
