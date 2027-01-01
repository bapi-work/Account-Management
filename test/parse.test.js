import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseNumber, parseDate, parseMonth, findPeriod, findMoney } from '../server/parse/values.js';
import { readFile, readRaw, detectKind, textToRows, checkZip } from '../server/parse/readers.js';
import { extractInvoice } from '../server/parse/extract.js';
import { extractUsage, aggregate } from '../server/parse/usage.js';
import { verifyInvoice, compareUsage } from '../server/verify.js';

const services = [{ id: 1, name: 'Amazon Web Services', keywords: ['aws'] }, { id: 2, name: 'Microsoft Azure', keywords: ['azure'] }, { id: 3, name: 'Microsoft 365', keywords: ['office 365'] }];
const load = async f => { const b = readFileSync(new URL(f, import.meta.url)); return extractInvoice(await readFile(b, detectKind(b, f)), { services }); };
const hasPoppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('numbers', () => {
  for (const [s, n] of [['1,234.56', 1234.56], ['1.234,56', 1234.56], ['$1,200', 1200], ['1,23,456.00', 123456], ['(12.50)', -12.5], ['-$3.10', -3.1], ['USD 9.99', 9.99], ['12,50 €', 12.5], ['0.0116', 0.0116], ['01.11.2026', null], ['2026-11-01', null], ['E3', null], ['20%', null], ['', null]]) assert.equal(parseNumber(s), n, s);
  assert.equal(findMoney('Total due on 3 Dec 2026: $1,204.50'), 1204.5);
});
test('dates', () => {
  assert.equal(parseDate('03/04/2026', 'DMY'), '2026-04-03');
  assert.equal(parseDate('03/04/2026', 'MDY'), '2026-03-04');
  assert.equal(parseDate('12/25/2026', 'DMY'), '2026-12-25');
  assert.equal(parseDate('25/12/2026', 'MDY'), '2026-12-25');
  assert.equal(parseDate('December 3, 2026'), '2026-12-03');
  assert.equal(parseDate('3-Dec-26'), '2026-12-03');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseMonth('Nov 2026'), '2026-11-01');
  assert.deepEqual(findPeriod('December 15 - January 14, 2027'), ['2026-12-15', '2027-01-14']);
  assert.deepEqual(findPeriod('November 2026'), ['2026-11-01', '2026-11-30']);
});

const checkAws = r => {
  assert.equal(r.service_id, 1);
  assert.equal(r.invoice_number, 'SAMPLE-20261101');
  assert.deepEqual([r.invoice_date, r.due_date, r.period_start, r.period_end], ['2026-12-03', '2027-01-02', '2026-11-01', '2026-11-30']);
  assert.deepEqual([r.currency, r.subtotal, r.tax, r.total], ['USD', 692.62, 69.26, 761.88]);
  assert.deepEqual(r.lines.map(l => [l.quantity, l.unit_price, l.amount]), [[1460, 0.192, 280.32], [5200, 0.023, 119.6], [730, 0.29, 211.7], [900, 0.09, 81]]);
  assert.deepEqual(r.missing, []);
};
test('PDF invoice', { skip: !hasPoppler }, async () => checkAws(await load('../samples/sample-aws-invoice.pdf')));
test('scanned PDF invoice (OCR)', { skip: !hasPoppler }, async () => { const r = await load('./scanned-invoice.pdf'); assert.equal(r.ocr, true); checkAws(r); });
test('Word invoice: tax and per-line totals are not mistaken for the amount', async () => {
  const r = await load('../samples/sample-microsoft-365-invoice.docx');
  assert.deepEqual([r.service_id, r.invoice_number, r.invoice_date, r.period_start, r.subtotal, r.tax, r.total], [3, 'E0400SAMPLE', '2026-12-01', '2026-11-01', 1590, 159, 1749]);
  assert.deepEqual(r.lines.map(l => [l.description, l.quantity, l.amount]), [['Microsoft 365 E3', 40, 1440], ['Microsoft 365 Business Basic', 25, 150]]);
});
test('Excel invoice', async () => {
  const r = await load('../samples/sample-azure-invoice.xlsx');
  assert.deepEqual([r.service_id, r.invoice_number, r.invoice_date, r.subtotal, r.tax, r.total, r.lines.length], [2, 'AZ-SAMPLE-118', '2026-12-03', 717, 71.7, 788.7, 3]);
});
test('PDF text without a table header', () => {
  const r = extractInvoice({ positional: true, rows: textToRows(`
Amazon Web Services
Invoice number:                 1234567890
Invoice date:                                December 3, 2026
TOTAL AMOUNT DUE ON December 3, 2026                $110.00
This invoice is for the billing period November 1 - November 30, 2026
Detail
Amazon Elastic Compute Cloud                         $60.00
    Charges                                          $60.00
Amazon Simple Storage Service                        $40.00
    Charges                                          $40.00
Total before tax                                     $100.00
Total tax                                            $10.00`) }, { services });
  assert.deepEqual([r.invoice_number, r.total, r.subtotal, r.tax, r.period_start], ['1234567890', 110, 100, 10, '2026-11-01']);
  assert.deepEqual(r.lines.map(l => l.amount), [60, 40]);
});

test('usage files', async () => {
  const csv = s => readRaw(Buffer.from(s), 'csv');
  const u = extractUsage(await csv(readFileSync(new URL('../samples/sample-usage.csv', import.meta.url), 'utf8')));
  assert.equal(u.records.length, 9); assert.deepEqual(u.errors, []);
  const daily = extractUsage(await csv('Date,MeterCategory,Quantity,CostInBillingCurrency\n2026-11-01,Storage,10,1.5\n2026-11-02,Storage,20,2.5\nbad,Storage,1,1\n'));
  assert.equal(daily.errors.length, 1);
  assert.deepEqual(aggregate(daily.records).map(r => [r.month, r.quantity, r.amount]), [['2026-11-01', 30, 4]]);
  const pivot = extractUsage(await csv('Service,EC2-Instances($),S3($),Total costs($)\nService total,30,3,33\n2026-10-01,10,1,11\n2026-11-01,20,2,22\n'));
  assert.deepEqual(pivot.records.map(r => [r.month, r.item, r.amount]), [['2026-10-01', 'EC2-Instances', 10], ['2026-10-01', 'S3', 1], ['2026-11-01', 'EC2-Instances', 20], ['2026-11-01', 'S3', 2]]);
});

const inv = { service_id: 1, invoice_number: 'A1', invoice_date: '2026-12-01', month: '2026-11-01', currency: 'USD', subtotal: 100, tax: 10, total: 110, net: 100 };
const line = (description, quantity, unit_price, amount) => ({ description, quantity, unit: '', unit_price, amount });
const use = (item, quantity, amount) => ({ item, quantity, unit: '', amount, currency: 'USD' });
const ctx = (usage, x) => ({ usage, service: { currency: 'USD', monthly_budget: null }, duplicate: null, previousNet: null, monthNet: 100, months: 1, tolerancePct: 1, ...x });
const failed = r => r.checks.filter(c => c.status === 'fail').map(c => c.label);
test('verification', () => {
  const lines = [line('Amazon EC2', 10, 10, 100)];
  assert.equal(verifyInvoice(inv, lines, ctx([use('EC2', 10, 100)])).status, 'verified');
  assert.equal(verifyInvoice(inv, lines, ctx([])).status, 'unverified');
  assert.deepEqual(failed(verifyInvoice(inv, lines, ctx([use('EC2', 8, 100)]))), ['Usage match']);
  assert.deepEqual(failed(verifyInvoice(inv, lines, ctx([use('S3', 10, 100)]))), ['Usage match']);
  assert.deepEqual(failed(verifyInvoice(inv, lines, ctx([use('EC2', 10, 100)], { duplicate: 'x.pdf' }))), ['Duplicate invoice']);
  assert.deepEqual(failed(verifyInvoice({ ...inv, total: 120 }, lines, ctx([use('EC2', 10, 100)]))), ['Total']);
  assert.deepEqual(failed(verifyInvoice(inv, [line('EC2', 10, 9, 100)], ctx([use('EC2', 10, 100)]))), ['Line arithmetic']);
  assert.deepEqual(failed(verifyInvoice(inv, [line('EC2', 9, 10, 90)], ctx([use('EC2', 9, 90)]))), ['Lines add up']);
  assert.deepEqual(failed(verifyInvoice({ ...inv, total: null, net: null, subtotal: null }, lines, ctx([]))), ['Required details']);
});
test('similar product names are not confused', () => {
  const r = compareUsage([line('Microsoft 365 E3', 5, 1, 5), line('Microsoft 365 E5', 7, 1, 7)], [use('Microsoft 365 E5', 7, 7), use('Microsoft 365 E3', 5, 5)], 1);
  assert.deepEqual(r.map(x => x.result), ['match', 'match']);
  assert.equal(compareUsage([line('Microsoft 365 E3', 5, 1, 5)], [use('Microsoft 365 E5', 5, 5)], 1)[0].result, 'not_recorded');
});

test('refuses files that unpack to more than the limit', () => {
  const docx = readFileSync(new URL('../samples/sample-microsoft-365-invoice.docx', import.meta.url));
  checkZip(docx);
  assert.throws(() => checkZip(docx, 500), /too large once unpacked/);
  assert.throws(() => checkZip(docx.subarray(0, docx.length - 30)), /could not be read/);
});

test('a very large comparison finishes quickly', () => {
  const name = i => `shared common words ${i.toString(36).replace(/\d/g, 'z')}`;
  const usage = Array.from({ length: 20000 }, (_, i) => ({ item: name(i) + ' recorded', quantity: 1, unit: '', amount: null }));
  const lines = Array.from({ length: 2000 }, (_, i) => ({ description: name(i) + ' billed', quantity: 1, unit: '', amount: 1 }));
  const start = performance.now();
  compareUsage(lines, usage, 1);
  assert.ok(performance.now() - start < 3000);
});

test('a bare $ follows the country of the matched service', async () => {
  const file = Buffer.from('Acme Hosting\nInvoice number,A-1\nInvoice date,2026-11-05\n\nDescription,Amount\nHosting,$10.00\n\nTotal,$10.00\n');
  const read = async s => extractInvoice(await readFile(file, 'csv'), { services: [{ id: 1, name: 'Acme Hosting', keywords: [], ...s }], baseCurrency: 'CAD' }).currency;
  assert.equal(await read({ country: 'AU', currency: 'AUD' }), 'AUD');
  assert.equal(await read({ country: 'IN', currency: 'INR' }), 'USD');
  assert.equal(await read({ country: null, currency: 'USD' }), 'CAD');
});
