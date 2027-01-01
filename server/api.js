import { Router, raw, json } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { q, one, tx, audit } from './db.js';
import { HttpError, parse } from './http.js';
import * as auth from './auth.js';
import { getSetting, setSetting, encrypt } from './settings.js';
import { sendMail, mailReady, notifyDiscrepancy } from './mail.js';
import * as inv from './invoices.js';
import { parseInWorker } from './parse/index.js';
import { detectKind, MIME } from './parse/readers.js';
import { aggregate } from './parse/usage.js';
import { monthStart } from './parse/values.js';

export const api = Router();
const { can } = auth;
const MAX_MB = 15;

// ---- field types
const text = (max = 200) => z.string().trim().max(max);
const need = (name, max = 200) => text(max).min(1, `Enter ${name}.`);
const emptyNull = s => z.preprocess(v => v === '' || v === undefined ? null : v, s.nullable());
const country = emptyNull(z.string().regex(/^[A-Z]{2}$/, 'Choose a country from the list.'));
const isDate = z.iso.date('Enter a valid date.');
const num = z.coerce.number('Enter a number.').refine(n => Math.abs(n) < 1e11, 'This number is too large.');
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, such as USD.');
const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
const password = z.string().min(10, 'Use at least 10 characters.').refine(p => Buffer.byteLength(p) <= 72, 'Use 72 characters or fewer.');
const id = v => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, 'Not found.'); return n; };
const found = row => { if (!row) throw new HttpError(404, 'Not found.'); return row; };

// ---- request guards
api.use((req, _res, next) => {
  // A custom header cannot be sent cross-site without a CORS preflight, which this app never allows.
  if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Requested-With') !== 'app') throw new HttpError(403, 'Request blocked.');
  next();
});
api.use(json({ limit: '2mb' }));
api.use(auth.loadUser);
const limiter = (limit, extra) => rateLimit({ windowMs: 15 * 60_000, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes and try again.' }, ...extra });

// ---- public
api.get('/health', async (_req, res) => { await q('SELECT 1'); res.json({ ok: true }); });
api.get('/branding', async (_req, res) => res.json(await getSetting('branding')));
api.get('/branding/logo', async (_req, res) => {
  const a = found(await one(`SELECT mime, data FROM assets WHERE key = 'logo'`));
  res.set('Cache-Control', 'public, max-age=86400').type(a.mime).send(a.data);
});
api.get('/me', async (req, res) => res.json({ user: req.user && auth.publicUser(req.user) }));
api.post('/login', limiter(10, { skipSuccessfulRequests: true }), async (req, res) => {
  const b = parse(z.object({ email: text(), password: z.string().max(200) }), req.body);
  const u = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [b.email]);
  const ok = await auth.checkPassword(b.password, u?.password_hash);
  if (!ok || !u?.password_hash || !u.active) {
    await audit(null, 'Sign-in failed', b.email, `From ${req.ip}`);
    throw new HttpError(401, 'The email or password is wrong.');
  }
  await q('UPDATE users SET last_login = now() WHERE id = $1', [u.id]);
  await auth.startSession(res, u.id);
  await audit(u, 'Signed in', '', `From ${req.ip}`);
  res.json({ user: auth.publicUser(u) });
});
api.post('/logout', async (req, res) => { await auth.endSession(req, res); res.json({ ok: true }); });
api.post('/forgot', limiter(5), async (req, res) => {
  const b = parse(z.object({ email: text() }), req.body);
  const [u, ready] = [await one('SELECT * FROM users WHERE lower(email) = lower($1) AND active', [b.email]), await mailReady()];
  // Same reply either way, so this can't be used to find out who has an account.
  if (u && ready) auth.passwordLink(u.id, 1)
    .then(url => sendMail(u.email, { subject: 'Reset your password', paragraphs: [`Hello ${u.name},`, 'Use this link to choose a new password. It works once and expires in one hour. If you did not ask for it, ignore this email.'], action: { label: 'Choose a new password', url } }))
    .catch(e => audit(null, 'Email failed', 'Password reset', e.message));
  res.json({ ok: true });
});
api.post('/set-password', limiter(20), async (req, res) => {
  const b = parse(z.object({ token: z.string().max(100), password }), req.body);
  const t = await auth.takeToken(b.token);
  if (!t) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
  const u = await one('UPDATE users SET password_hash = $2, must_change_password = false, last_login = now() WHERE id = $1 AND active RETURNING *', [t.user_id, await auth.hashPassword(b.password)]);
  if (!u) throw new HttpError(403, 'This account is turned off.');
  await q('DELETE FROM sessions WHERE user_id = $1', [u.id]);
  await auth.startSession(res, u.id);
  await audit(u, 'Set password');
  res.json({ user: auth.publicUser(u) });
});
api.post('/change-password', limiter(20), async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Sign in to continue.');
  const b = parse(z.object({ current: z.string().max(200), password }), req.body);
  if (!await auth.checkPassword(b.current, req.user.password_hash)) throw new HttpError(400, 'Your current password is wrong.');
  if (b.current === b.password) throw new HttpError(400, 'Choose a password different from the current one.');
  await q('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [req.user.id, await auth.hashPassword(b.password)]);
  await q('DELETE FROM sessions WHERE user_id = $1', [req.user.id]);
  await auth.startSession(res, req.user.id);
  await audit(req.user, 'Changed password');
  res.json({ ok: true });
});

// ---- everything below needs a signed-in user
api.use(auth.signedIn);

// Services
const Service = z.object({
  name: need('a name'), vendor: text(), category: text(), account_ref: text(), owner: text(), country, currency,
  monthly_budget: emptyNull(num.pipe(z.number().min(0, 'Enter zero or more.'))), renewal_date: emptyNull(isDate),
  keywords: z.array(text(80).min(2, 'Use at least 2 characters.')).max(30), notes: text(2000), active: z.boolean(),
});
const serviceParams = b => [b.name, b.vendor, b.category, b.account_ref, b.owner, b.currency, b.monthly_budget, b.renewal_date, b.keywords, b.notes, b.active, b.country];
api.get('/services', async (_req, res) => res.json(await q('SELECT * FROM services ORDER BY active DESC, lower(name)')));
api.post('/services', can('services'), async (req, res) => {
  const b = parse(Service, req.body);
  const s = await one('INSERT INTO services (name, vendor, category, account_ref, owner, currency, monthly_budget, renewal_date, keywords, notes, active, country) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *', serviceParams(b));
  await audit(req.user, 'Added service', s.name);
  res.status(201).json(s);
});
api.put('/services/:id', can('services'), async (req, res) => {
  const b = parse(Service, req.body);
  const s = found(await one('UPDATE services SET name=$1, vendor=$2, category=$3, account_ref=$4, owner=$5, currency=$6, monthly_budget=$7, renewal_date=$8, keywords=$9, notes=$10, active=$11, country=$12 WHERE id=$13 RETURNING *', [...serviceParams(b), id(req.params.id)]));
  await inv.reverifyPending([s.id]);
  await audit(req.user, 'Edited service', s.name);
  res.json(s);
});
api.delete('/services/:id', can('services'), async (req, res) => {
  const s = found(await one('DELETE FROM services WHERE id = $1 RETURNING name', [id(req.params.id)]));
  await audit(req.user, 'Deleted service', s.name);
  res.json({ ok: true });
});

// Usage
const Usage = z.object({ service_id: z.coerce.number('Choose a service.').int().positive('Choose a service.'), month: isDate, item: need('an item', 300), quantity: emptyNull(num), unit: text(40), amount: emptyNull(num), currency })
  .refine(u => u.quantity !== null || u.amount !== null, 'Enter a quantity, a cost, or both.');
api.get('/usage', async (req, res) => {
  const f = parse(z.object({ service: emptyNull(z.coerce.number().int()), month: emptyNull(isDate) }), req.query);
  res.json(await q(`SELECT u.*, s.name AS service FROM usage_records u JOIN services s ON s.id = u.service_id
    WHERE ($1::int IS NULL OR u.service_id = $1) AND ($2::date IS NULL OR u.month = date_trunc('month', $2::date)) ORDER BY u.month DESC, lower(s.name), lower(u.item) LIMIT 2000`, [f.service, f.month]));
});
api.post('/usage', can('usage'), async (req, res) => {
  const b = parse(Usage, req.body);
  const [r] = await q(`${inv.UPSERT_USAGE} DO NOTHING RETURNING id`, [JSON.stringify([{ ...b, month: monthStart(b.month) }]), 'manual', null, req.user.id]);
  if (!r) throw new HttpError(409, 'Usage for this item and month is already recorded. Edit that record instead.');
  await inv.reverifyPending([b.service_id]);
  await audit(req.user, 'Added usage', b.item, b.month.slice(0, 7));
  res.status(201).json(r);
});
api.put('/usage/:id', can('usage'), async (req, res) => {
  const b = parse(Usage, req.body), rid = id(req.params.id);
  const old = found(await one('SELECT service_id FROM usage_records WHERE id = $1', [rid]));
  await q(`UPDATE usage_records SET service_id=$2, month=$3, item=$4, quantity=$5, unit=$6, amount=$7, currency=$8, source='manual', invoice_id=NULL, updated_at=now() WHERE id=$1`, [rid, b.service_id, monthStart(b.month), b.item, b.quantity, b.unit, b.amount, b.currency]);
  await inv.reverifyPending([old.service_id, b.service_id]);
  await audit(req.user, 'Edited usage', b.item, b.month.slice(0, 7));
  res.json({ ok: true });
});
api.delete('/usage/:id', can('usage'), async (req, res) => {
  const r = found(await one('DELETE FROM usage_records WHERE id = $1 RETURNING *', [id(req.params.id)]));
  await inv.reverifyPending([r.service_id]);
  await audit(req.user, 'Deleted usage', r.item, r.month.slice(0, 7));
  res.json({ ok: true });
});

// Waiting files are held in memory, so only so many are accepted at once.
let uploads = 0;
const slot = (_req, res, next) => {
  if (uploads >= 20) throw new HttpError(429, 'Many files are being read right now. Try again in a minute.');
  uploads++;
  res.once('close', () => uploads--);
  next();
};
const upload = [slot, raw({ type: 'application/octet-stream', limit: MAX_MB * 1024 * 1024 })];
function readUpload(req) {
  const filename = parse(z.object({ filename: need('a file name', 255) }), req.query).filename.replace(/[\x00-\x1f\x7f\/\\]/g, '_');
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'The file is empty.');
  return { filename, data: req.body, kind: detectKind(req.body, filename) };
}
// commit=1 saves; otherwise returns a preview.
api.post('/usage/import', can('usage'), upload, async (req, res) => {
  const f = readUpload(req);
  const o = parse(z.object({ service: emptyNull(z.coerce.number().int()), month: emptyNull(isDate), commit: z.string().optional() }), req.query);
  if (!['csv', 'xls', 'xlsx'].includes(f.kind)) throw new HttpError(415, 'Usage data must be an Excel (.xlsx, .xls) or CSV file.');
  const g = await getSetting('general');
  const services = await q('SELECT id, name, vendor, keywords, currency FROM services');
  const { records, errors } = await parseInWorker('usage', f.data, f.kind, { dateOrder: g.dateOrder });
  const rows = [], unknown = new Set();
  let noMonth = 0;
  for (const r of records) {
    const n = r.service?.toLowerCase();
    const s = (n && services.find(s => [s.name, ...s.keywords].some(k => k.toLowerCase() === n))) || (o.service && services.find(s => s.id === o.service));
    if (!s) { unknown.add(r.service ?? ''); continue; }
    const month = r.month ?? (o.month && monthStart(o.month));
    if (!month) { noMonth++; continue; }
    rows.push({ ...r, service_id: s.id, service: s.name, month, currency: r.currency ?? s.currency });
  }
  if (unknown.has('')) errors.unshift('Choose a service: the file does not name one.');
  for (const u of unknown) if (u) errors.push(`No service is called "${u}". Add it, or choose a service for these rows.`);
  if (noMonth) errors.unshift('Choose a month: the file does not give one for every row.');
  const out = aggregate(rows);
  if (!o.commit) return res.json({ rows: out.slice(0, 200), total: out.length, errors: errors.slice(0, 20), errorCount: errors.length });
  if (!out.length) throw new HttpError(422, errors[0] ?? 'No usage was found in this file.');
  await q(`${inv.UPSERT_USAGE} DO UPDATE SET quantity = excluded.quantity, amount = excluded.amount, source = 'import', invoice_id = NULL, created_by = excluded.created_by, updated_at = now()`, [JSON.stringify(out), 'import', null, req.user.id]);
  await inv.reverifyPending([...new Set(out.map(r => r.service_id))]);
  await audit(req.user, 'Imported usage', f.filename, `${out.length} records`);
  res.json({ saved: out.length });
});

// Invoices
const Invoice = z.object({
  service_id: emptyNull(z.coerce.number().int().positive()), invoice_number: emptyNull(text(80)), invoice_date: emptyNull(isDate), due_date: emptyNull(isDate),
  period_start: emptyNull(isDate), period_end: emptyNull(isDate), currency: emptyNull(currency), subtotal: emptyNull(num), tax: emptyNull(num), total: emptyNull(num),
  lines: z.array(z.object({ description: need('a description for every line', 300), quantity: emptyNull(num), unit: text(40), unit_price: emptyNull(num), amount: num })).max(2000),
}).refine(i => !i.period_start || !i.period_end || i.period_start <= i.period_end, 'The billing period ends before it starts.');

api.get('/invoices', async (req, res) => {
  const f = parse(z.object({ service: emptyNull(z.coerce.number().int()), status: emptyNull(z.enum(['pending', 'approved', 'rejected', 'unpaid'])), check: emptyNull(z.enum(['verified', 'discrepancy', 'unverified'])), q: emptyNull(text(100)) }), req.query);
  res.json(await q(`SELECT ${inv.COLUMNS}, s.name AS service,
      (SELECT left(string_agg(c->>'detail', ' '), 400) FROM jsonb_array_elements(i.verification->'checks') c WHERE c->>'status' = 'fail') AS problems FROM invoices i LEFT JOIN services s ON s.id = i.service_id
    WHERE ($1::int IS NULL OR i.service_id = $1) AND ($2::text IS NULL OR i.status = $2 OR ($2 = 'unpaid' AND i.status = 'approved' AND i.paid_on IS NULL))
      AND ($3::text IS NULL OR i.check_status = $3) AND ($4::text IS NULL OR strpos(lower(coalesce(i.invoice_number,'') || ' ' || i.filename), lower($4)) > 0)
    ORDER BY coalesce(i.invoice_date, i.created_at::date) DESC, i.id DESC LIMIT 1000`, [f.service, f.status, f.check, f.q]));
});
api.post('/invoices', can('invoices'), upload, async (req, res) => {
  const f = readUpload(req);
  if (!f.kind) throw new HttpError(415, 'Use a PDF, Word (.docx, .doc), Excel (.xlsx, .xls) or CSV file.');
  const sha256 = createHash('sha256').update(f.data).digest('hex');
  const dup = await one('SELECT id FROM invoices WHERE sha256 = $1', [sha256]);
  if (dup) throw new HttpError(409, 'This file has already been imported.', { id: dup.id });
  const g = await getSetting('general');
  const fields = await parseInWorker('invoice', f.data, f.kind, { ...g, services: await q('SELECT id, name, keywords, country, currency FROM services WHERE active ORDER BY id') });
  const newId = await inv.createInvoice({ ...f, mime: MIME[f.kind], sha256 }, fields, req.user);
  const v = await inv.reverify(newId);
  await audit(req.user, 'Imported invoice', f.filename, v.result.status);
  notifyDiscrepancy(v.inv, v.service?.name, v.result).catch(e => console.error(e.message));
  res.status(201).json({ id: newId, filename: f.filename, invoice_number: fields.invoice_number, service: v.service?.name ?? null, total: fields.total, currency: fields.currency, check_status: v.result.status, missing: fields.missing });
});
api.get('/invoices/:id', async (req, res) => {
  const i = found(await one(`SELECT ${inv.COLUMNS}, i.verification, i.extraction, s.name AS service, r.name AS reviewed_by, u.name AS uploaded_by, p.name AS verified_by, i.verified_note,
    (SELECT count(*) FROM usage_records x WHERE x.invoice_id = i.id) AS usage_saved
    FROM invoices i LEFT JOIN services s ON s.id = i.service_id LEFT JOIN users r ON r.id = i.reviewed_by LEFT JOIN users u ON u.id = i.uploaded_by LEFT JOIN users p ON p.id = i.verified_by WHERE i.id = $1`, [id(req.params.id)]));
  res.json({ ...i, lines: await inv.getLines(i.id) });
});
api.get('/invoices/:id/file', async (req, res) => {
  const f = found(await one('SELECT filename, mime, file FROM invoices WHERE id = $1', [id(req.params.id)]));
  res.attachment(f.filename).type(f.mime).set('Cache-Control', 'no-store').send(f.file);
});
api.put('/invoices/:id', can('invoices'), async (req, res) => {
  const b = parse(Invoice, req.body), iid = id(req.params.id);
  found(await one('SELECT 1 FROM invoices WHERE id = $1', [iid]));
  if (!await inv.updateInvoice(iid, b)) throw new HttpError(409, 'This invoice has been approved or rejected. Reopen it to make changes.');
  await inv.reverify(iid);
  await audit(req.user, 'Edited invoice', b.invoice_number ?? iid);
  res.json({ ok: true });
});
api.post('/invoices/service', can('invoices'), async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.number().int().min(1).max(2147483647)).min(1, 'Select at least one invoice.').max(1000), service_id: z.number('Choose a service.').int().min(1).max(2147483647).nullable() }), req.body);
  const ids = [...new Set(b.ids)];
  const service = b.service_id && found(await one('SELECT id, name FROM services WHERE id = $1', [b.service_id]));
  const before = await inv.assignService(ids, b.service_id);
  if (!before) throw new HttpError(409, 'Some of these invoices have been approved, rejected or deleted. Reload the page and try again.');
  // Other invoices for the old and new services are checked too: duplicates and budgets depend on them.
  const affected = [...new Set([b.service_id, ...before.map(i => i.service_id)].filter(Boolean))];
  if (affected.length) await inv.reverifyPending(affected);
  if (!service) for (const i of ids) await inv.reverify(i);
  await audit(req.user, service ? 'Assigned service' : 'Cleared service', service ? service.name : `${ids.length} invoices`, before.map(i => i.invoice_number ?? i.filename).join(', '));
  res.json({ updated: ids.length });
});
const Items = z.array(z.object({ id: z.number().int().min(1).max(2147483647), revision: z.number().int().min(0).max(2147483647) })).min(1, 'Select at least one invoice.').max(1000)
  .transform(l => [...new Map(l.map(i => [i.id, i])).values()]);
const count = l => `${l.length} ${l.length === 1 ? 'invoice' : 'invoices'}`;
const numbers = l => l.map(i => i.invoice_number ?? i.filename).join(', ');
api.post('/invoices/approve', can('approve'), async (req, res) => {
  const b = parse(z.object({ items: Items, note: text(1000) }), req.body);
  const done = await inv.approve(b.items, b.note, req.user);
  await audit(req.user, 'Approved invoices', count(done), numbers(done) + (b.note && `. Note: ${b.note}`));
  res.json({ updated: done.length });
});
api.post('/invoices/verify', can('approve'), async (req, res) => {
  const b = parse(z.object({ items: Items, verified: z.boolean(), note: text(1000).default('') }), req.body);
  const done = await inv.setVerified(b.items, b.verified, b.note, req.user);
  await audit(req.user, b.verified ? 'Verified invoices by hand' : 'Removed verification', count(done), numbers(done) + (b.note && `. Note: ${b.note}`));
  res.json({ updated: done.length });
});
api.post('/invoices/delete', can('approve'), async (req, res) => {
  const b = parse(z.object({ items: Items }), req.body);
  const done = await inv.deleteInvoices(b.items, auth.ROLES[req.user.role].can.includes('admin'));
  await audit(req.user, 'Deleted invoices', count(done), done.map(i => `${i.invoice_number ?? i.filename} (${i.status})`).join(', '));
  res.json({ deleted: done.length });
});
// The invoice totals stay as billed, so the checks show any gap the deletion leaves.
api.post('/invoices/:id/lines/delete', can('invoices'), async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.number().int().min(1).max(2147483647)).min(1, 'Select at least one item.').max(2000) }), req.body), iid = id(req.params.id);
  const i = found(await one('SELECT invoice_number, filename FROM invoices WHERE id = $1', [iid]));
  const gone = await inv.deleteLines(iid, [...new Set(b.ids)]);
  if (!gone) throw new HttpError(409, 'This invoice has changed. Reload the page and try again.');
  await inv.reverify(iid);
  await audit(req.user, 'Deleted invoice items', i.invoice_number ?? i.filename, gone.map(l => l.description).join(', '));
  res.json({ deleted: gone.length });
});
api.post('/invoices/:id/decision', can('approve'), async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected', 'pending']), note: text(1000), revision: z.number().int().optional() }), req.body), iid = id(req.params.id);
  if (b.decision !== 'pending' && b.revision === undefined) throw new HttpError(400, 'Reload the page and try again.');
  const fresh = b.decision === 'pending' ? null : await inv.reverify(iid); // decide on current usage, not an old check
  if (b.decision === 'approved' && fresh?.status === 'discrepancy' && !b.note) throw new HttpError(400, 'This invoice has discrepancies. Add a note explaining why it is being approved.');
  if (b.decision === 'rejected' && !b.note) throw new HttpError(400, 'Add a note explaining why it is being rejected.');
  const i = b.decision === 'pending'
    ? await one(`UPDATE invoices SET status='pending', review_note='', reviewed_by=NULL, reviewed_at=NULL, paid_on=NULL WHERE id=$1 AND status<>'pending' RETURNING *`, [iid])
    : await one(`UPDATE invoices SET status=$2, review_note=$3, reviewed_by=$4, reviewed_at=now() WHERE id=$1 AND status='pending' AND revision=$5 RETURNING *`, [iid, b.decision, b.note, req.user.id, b.revision]);
  if (!i) throw new HttpError(409, 'This invoice has changed since you opened it. Reload the page and review it again.');
  if (b.decision === 'pending') await inv.reverify(iid);
  await audit(req.user, { approved: 'Approved invoice', rejected: 'Rejected invoice', pending: 'Reopened invoice' }[b.decision], i.invoice_number ?? i.filename, b.note);
  res.json({ ok: true });
});
api.post('/invoices/:id/paid', can('approve'), async (req, res) => {
  const b = parse(z.object({ paid_on: emptyNull(isDate) }), req.body);
  const i = await one(`UPDATE invoices SET paid_on = $2 WHERE id = $1 AND status = 'approved' RETURNING *`, [id(req.params.id), b.paid_on]);
  if (!i) throw new HttpError(409, 'Only approved invoices can be marked paid.');
  await audit(req.user, b.paid_on ? 'Marked invoice paid' : 'Marked invoice unpaid', i.invoice_number ?? i.filename);
  res.json({ ok: true });
});
// Copies line items into usage for services with no usage feed of their own.
api.post('/invoices/:id/usage', can('usage'), async (req, res) => {
  const i = found(await one('SELECT * FROM invoices WHERE id = $1', [id(req.params.id)]));
  if (!i.service_id || !i.month || !i.currency) throw new HttpError(400, 'Set the service, billing period and currency first.');
  const lines = aggregate((await inv.getLines(i.id)).map(l => ({ service_id: i.service_id, month: i.month, item: l.description, quantity: l.quantity, unit: l.unit, amount: l.amount, currency: i.currency })));
  // An item already recorded is skipped even if its unit is worded differently.
  const have = new Set((await q('SELECT lower(item) AS item FROM usage_records WHERE service_id = $1 AND month = $2 AND currency = $3', [i.service_id, i.month, i.currency])).map(r => r.item));
  const rows = lines.filter(l => !have.has(l.item.toLowerCase()));
  const saved = await q(`${inv.UPSERT_USAGE} DO NOTHING RETURNING id`, [JSON.stringify(rows), 'invoice', i.id, req.user.id]);
  await audit(req.user, 'Saved invoice lines as usage', i.invoice_number ?? i.filename, `${saved.length} records`);
  res.json({ saved: saved.length, skipped: lines.length - saved.length });
});

// Dashboard: amounts before tax, one currency at a time
api.get('/dashboard', async (req, res) => {
  const o = parse(z.object({ currency: emptyNull(currency), months: z.coerce.number().int().min(1).max(36).default(12) }), req.query);
  const g = await getSetting('general');
  const currencies = (await q(`SELECT currency, sum(n) AS n FROM (SELECT currency, count(*) n FROM invoices WHERE currency IS NOT NULL GROUP BY 1 UNION ALL SELECT currency, count(*) FROM usage_records GROUP BY 1) x GROUP BY 1 ORDER BY 2 DESC`)).map(r => r.currency);
  const cur = o.currency ?? (currencies.includes(g.baseCurrency) ? g.baseCurrency : currencies[0] ?? g.baseCurrency);
  const months = (await q(`SELECT to_char(d, 'YYYY-MM-DD') AS m FROM generate_series(date_trunc('month', current_date) - make_interval(months => $1 - 1), date_trunc('month', current_date), '1 month') d`, [o.months])).map(r => r.m);
  const [invoiced, usage, services, open, renewals] = await Promise.all([
    q(`SELECT service_id, month, sum(net) AS amount FROM invoices WHERE status <> 'rejected' AND currency = $1 AND month BETWEEN $2 AND $3 AND net IS NOT NULL GROUP BY 1, 2`, [cur, months[0], months.at(-1)]),
    q(`SELECT service_id, month, sum(amount) AS amount FROM usage_records WHERE source <> 'invoice' AND currency = $1 AND month BETWEEN $2 AND $3 AND amount IS NOT NULL GROUP BY 1, 2`, [cur, months[0], months.at(-1)]),
    q('SELECT id, name, currency, monthly_budget, active FROM services ORDER BY id'),
    one(`SELECT count(*) FILTER (WHERE status = 'pending') AS pending, count(*) FILTER (WHERE status = 'pending' AND check_status = 'discrepancy') AS discrepancies,
      count(*) FILTER (WHERE status = 'approved' AND paid_on IS NULL) AS unpaid, count(*) FILTER (WHERE status = 'approved' AND paid_on IS NULL AND due_date < current_date) AS overdue FROM invoices`),
    q('SELECT id, name, renewal_date FROM services WHERE active AND renewal_date BETWEEN current_date AND current_date + $1::int ORDER BY renewal_date', [Math.max(g.renewalDays, 60)]),
  ]);
  res.json({ currency: cur, currencies: [...new Set([cur, ...currencies])], months, invoiced, usage, services, open, renewals });
});

// CSV export. A leading quote stops spreadsheets running text as a formula.
const cell = v => { let s = v === null || v === undefined ? '' : String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
api.get('/export/:what', async (req, res) => {
  const sql = {
    invoices: `SELECT s.name AS service, i.invoice_number, i.invoice_date, i.due_date, i.period_start, i.period_end, i.currency, i.net AS before_tax, i.tax, i.total, i.check_status AS verification, i.verified_at IS NOT NULL AS verified_by_hand, i.verified_note, i.status, i.paid_on, i.review_note, i.filename FROM invoices i LEFT JOIN services s ON s.id = i.service_id ORDER BY i.invoice_date DESC NULLS LAST, i.id DESC`,
    usage: `SELECT s.name AS service, to_char(u.month, 'YYYY-MM') AS month, u.item, u.quantity, u.unit, u.amount, u.currency, u.source FROM usage_records u JOIN services s ON s.id = u.service_id ORDER BY u.month DESC, s.name, u.item`,
  }[req.params.what];
  if (!sql) throw new HttpError(404, 'Not found.');
  const rows = await q(sql);
  const head = Object.keys(rows[0] ?? { 'no records': 1 });
  res.attachment(`${req.params.what}.csv`).type('text/csv').send('\ufeff' + [head.join(','), ...rows.map(r => head.map(h => cell(r[h])).join(','))].join('\r\n'));
});

// ---- admin only
api.use(can('admin'));

const User = z.object({ name: need('a name'), email, role: z.enum(Object.keys(auth.ROLES)), active: z.boolean() });
async function linkFor(u, invite) {
  const url = await auth.passwordLink(u.id, invite ? 72 : 24);
  if (await mailReady()) try {
    const { appName } = await getSetting('branding');
    await sendMail(u.email, { subject: invite ? `Your ${appName} account` : 'Reset your password', paragraphs: [`Hello ${u.name},`, invite ? `An account has been created for you in ${appName}. Choose a password to sign in. The link works once and expires in 3 days.` : 'Use this link to choose a new password. It works once and expires in 24 hours.'], action: { label: 'Choose a password', url } });
    return { emailed: true };
  } catch (e) { return { emailed: false, url, error: e.message }; }
  return { emailed: false, url };
}
api.get('/users', async (_req, res) => res.json({ users: await q('SELECT id, name, email, role, active, last_login, password_hash IS NULL AS invited FROM users ORDER BY active DESC, lower(name)'), roles: Object.entries(auth.ROLES).map(([key, r]) => ({ key, label: r.label, about: r.about })) }));
api.post('/users', async (req, res) => {
  const b = parse(User, req.body);
  const u = await one('INSERT INTO users (name, email, role, active) VALUES ($1,$2,$3,$4) RETURNING id, name, email', [b.name, b.email, b.role, b.active]);
  await audit(req.user, 'Added user', u.email, auth.ROLES[b.role].label);
  res.status(201).json(await linkFor(u, true));
});
api.put('/users/:id', async (req, res) => {
  const b = parse(User, req.body), uid = id(req.params.id);
  await tx(async db => {
    await db.q('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE'); // two admins can't demote each other at once
    const old = found(await db.one('SELECT email FROM users WHERE id = $1', [uid]));
    found(await db.one('UPDATE users SET name=$2, email=$3, role=$4, active=$5 WHERE id=$1 RETURNING id', [uid, b.name, b.email, b.role, b.active]));
    if (!(await db.one(`SELECT 1 FROM users WHERE role = 'admin' AND active AND password_hash IS NOT NULL LIMIT 1`))) throw new HttpError(400, 'At least one active admin is needed.');
    if (!b.active) { await db.q('DELETE FROM sessions WHERE user_id = $1', [uid]); }
    // A link sent to the old address must stop working.
    if (!b.active || b.email !== old.email) await db.q('DELETE FROM password_tokens WHERE user_id = $1', [uid]);
  });
  await audit(req.user, 'Edited user', b.email, `${auth.ROLES[b.role].label}, ${b.active ? 'active' : 'turned off'}`);
  res.json({ ok: true });
});
api.post('/users/:id/reset', async (req, res) => {
  const u = found(await one('SELECT id, name, email, password_hash FROM users WHERE id = $1 AND active', [id(req.params.id)]));
  await audit(req.user, 'Sent password link', u.email);
  res.json(await linkFor(u, !u.password_hash));
});

const Branding = z.object({ appName: need('an app name', 60), company: text(100), tagline: text(160), color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Choose a color.') });
api.put('/settings/branding', async (req, res) => {
  const b = parse(Branding, req.body);
  await setSetting('branding', { ...b, logo: (await getSetting('branding')).logo });
  await audit(req.user, 'Changed branding');
  res.json(await getSetting('branding'));
});
api.put('/settings/logo', raw({ type: 'application/octet-stream', limit: '1mb' }), async (req, res) => {
  const d = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const mime = d.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : d.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : d.subarray(0, 4).toString() === 'RIFF' && d.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
  if (!mime) throw new HttpError(415, 'Use a PNG, JPEG or WebP image.');
  await q(`INSERT INTO assets VALUES ('logo',$1,$2) ON CONFLICT (key) DO UPDATE SET mime = excluded.mime, data = excluded.data`, [mime, d]);
  await setSetting('branding', { ...await getSetting('branding'), logo: Date.now() });
  await audit(req.user, 'Changed logo');
  res.json(await getSetting('branding'));
});
api.delete('/settings/logo', async (req, res) => {
  await q(`DELETE FROM assets WHERE key = 'logo'`);
  await setSetting('branding', { ...await getSetting('branding'), logo: 0 });
  await audit(req.user, 'Removed logo');
  res.json(await getSetting('branding'));
});

const smtpView = ({ password: p, ...s }) => ({ ...s, hasPassword: Boolean(p) });
const Smtp = z.object({ host: text(), port: z.coerce.number().int().min(1).max(65535), security: z.enum(['starttls', 'tls', 'none']), user: text(), password: z.string().max(500), clearPassword: z.boolean().default(false), fromName: text(100), fromEmail: z.union([z.literal(''), email]) });
api.get('/settings', async (_req, res) => res.json({ branding: await getSetting('branding'), smtp: smtpView(await getSetting('smtp')), general: await getSetting('general') }));
api.put('/settings/smtp', async (req, res) => {
  const { password: p, clearPassword, ...b } = parse(Smtp, req.body);
  if (b.host && !b.fromEmail) throw new HttpError(400, 'Enter the address emails are sent from.');
  const old = await getSetting('smtp');
  // Never hand the saved password to a different server.
  if (old.password && !p && !clearPassword && b.host && (b.host !== old.host || b.port !== old.port || (b.security === 'none' && old.security !== 'none')))
    throw new HttpError(400, 'Enter the password again when changing the server, port or security.');
  await setSetting('smtp', { ...b, password: p ? encrypt(p) : clearPassword || !b.host ? '' : old.password });
  await audit(req.user, 'Changed email settings', b.host);
  res.json(smtpView(await getSetting('smtp')));
});
api.post('/settings/smtp/test', async (req, res) => {
  const b = parse(z.object({ to: email }), req.body);
  try { await sendMail(b.to, { subject: 'Test email', paragraphs: ['Email is working. Invitations, password resets and alerts will be sent from this address.'] }); }
  catch (e) { throw new HttpError(502, `The email was not sent: ${e.message}`); }
  await audit(req.user, 'Sent test email', b.to);
  res.json({ ok: true });
});
api.put('/settings/general', async (req, res) => {
  const b = parse(z.object({ country, baseCurrency: currency, dateOrder: z.enum(['DMY', 'MDY']), tolerancePct: num.pipe(z.number().min(0).max(50)), renewalDays: z.coerce.number().int().min(1).max(365), recipients: z.array(email).max(20), notifyDiscrepancy: z.boolean(), notifyBudget: z.boolean(), notifyRenewal: z.boolean() }), req.body);
  await setSetting('general', b);
  await inv.reverifyPending();
  await audit(req.user, 'Changed general settings');
  res.json(b);
});
api.get('/audit', async (req, res) => {
  const { before } = parse(z.object({ before: emptyNull(z.coerce.number().int()) }), req.query);
  res.json(await q('SELECT id, at, actor, action, target, detail FROM audit_log WHERE $1::bigint IS NULL OR id < $1 ORDER BY id DESC LIMIT 100', [before]));
});
api.use(() => { throw new HttpError(404, 'Not found.'); });
