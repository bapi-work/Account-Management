import { q, one, tx } from './db.js';
import { getSetting } from './settings.js';
import { HttpError } from './http.js';
import { verifyInvoice } from './verify.js';
import { monthStart, monthEnd } from './parse/values.js';

const FIELDS = ['service_id', 'invoice_number', 'invoice_date', 'due_date', 'period_start', 'period_end', 'currency', 'subtotal', 'tax', 'total'];
const net = f => f.subtotal ?? (f.total === null ? null : Math.round((f.total - (f.tax ?? 0)) * 100) / 100);
const month = f => { const d = f.period_start ?? f.invoice_date; return d ? monthStart(d) : null; };
export const COLUMNS = `i.id, i.service_id, i.filename, i.mime, i.invoice_number, i.invoice_date, i.due_date, i.period_start, i.period_end, i.month, i.currency, i.subtotal, i.tax, i.total, i.net,
  i.check_status, i.status, i.review_note, i.reviewed_at, i.paid_on, i.created_at, i.revision, i.verified_at`;

const UNVERIFY = `verified_at = NULL, verified_by = NULL, verified_note = ''`;

async function saveLines(db, id, lines) {
  await db.q('DELETE FROM invoice_lines WHERE invoice_id = $1', [id]);
  if (lines.length) await db.q(`INSERT INTO invoice_lines (invoice_id, position, description, quantity, unit, unit_price, amount)
    SELECT $1, x.ord, x.r->>'description', (x.r->>'quantity')::numeric, coalesce(x.r->>'unit',''), (x.r->>'unit_price')::numeric, (x.r->>'amount')::numeric
    FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS x(r, ord)`, [id, JSON.stringify(lines)]);
}
export const createInvoice = (file, f, user) => tx(async db => {
  const { id } = await db.one(`INSERT INTO invoices (filename, mime, file, sha256, uploaded_by, extraction, net, month, ${FIELDS.join(', ')})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,${FIELDS.map((_, i) => `$${i + 9}`).join(',')}) RETURNING id`,
  [file.filename, file.mime, file.data, file.sha256, user.id, JSON.stringify({ missing: f.missing, ocr: f.ocr }), net(f), month(f), ...FIELDS.map(k => f[k])]);
  await saveLines(db, id, f.lines);
  return id;
});
// Returns false if someone approved or rejected it in the meantime.
export const updateInvoice = (id, f) => tx(async db => {
  const ok = await db.one(`UPDATE invoices SET revision = revision + 1, ${UNVERIFY}, net = $2, month = $3, extraction = extraction - 'missing', ${FIELDS.map((k, i) => `${k} = $${i + 4}`).join(', ')} WHERE id = $1 AND status = 'pending' RETURNING id`, [id, net(f), month(f), ...FIELDS.map(k => f[k])]);
  if (ok) await saveLines(db, id, f.lines);
  return Boolean(ok);
});
// Returns the deleted lines, or null if the invoice is no longer pending or any line has gone.
export const deleteLines = (id, ids) => tx(async db => {
  if (!await db.one(`SELECT 1 FROM invoices WHERE id = $1 AND status = 'pending' FOR UPDATE`, [id])) return null;
  const gone = await db.q('SELECT description FROM invoice_lines WHERE invoice_id = $1 AND id = ANY($2::int[]) ORDER BY position', [id, ids]);
  if (gone.length !== ids.length) return null;
  await db.q('DELETE FROM invoice_lines WHERE invoice_id = $1 AND id = ANY($2::int[])', [id, ids]);
  await db.q(`UPDATE invoices SET revision = revision + 1, ${UNVERIFY} WHERE id = $1`, [id]);
  return gone;
});
// Returns the invoices as they were, or null if any is gone or no longer pending.
export const assignService = (ids, serviceId) => tx(async db => {
  const before = await db.q(`SELECT id, service_id, invoice_number, filename FROM invoices WHERE id = ANY($1::int[]) AND status = 'pending' ORDER BY id FOR UPDATE`, [ids]);
  if (before.length !== ids.length) return null;
  await db.q(`UPDATE invoices SET service_id = $2, revision = revision + 1, ${UNVERIFY} WHERE id = ANY($1::int[])`, [ids, serviceId]);
  return before;
});
export const getLines = id => q('SELECT id, description, quantity, unit, unit_price, amount FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [id]);

// What failed, in enough detail to tell whether a later check found something new.
const failures = v => (v.checks ?? []).filter(c => c.status === 'fail').map(c => c.label !== 'Usage match' ? c.detail
  : c.detail + (v.comparison ?? []).map(r => [r.item, r.billed_qty, r.recorded_qty, r.billed_amount, r.recorded_amount].join('|')).join('\n'));

export async function reverify(id) {
  const inv = await one(`SELECT ${COLUMNS}, i.verification FROM invoices i WHERE id = $1`, [id]);
  if (!inv || inv.status !== 'pending') return null; // decided invoices keep the result that was reviewed
  const ctx = { usage: [], service: null, duplicate: null, previousNet: null, monthNet: null, months: 1, tolerancePct: (await getSetting('general')).tolerancePct };
  if (inv.service_id) {
    ctx.service = await one('SELECT * FROM services WHERE id = $1', [inv.service_id]);
    if (inv.invoice_number) ctx.duplicate = (await one(`SELECT filename FROM invoices WHERE service_id = $1 AND lower(invoice_number) = lower($2) AND id <> $3 AND status <> 'rejected' LIMIT 1`, [inv.service_id, inv.invoice_number, id]))?.filename;
    if (inv.month) {
      const end = inv.period_end ?? monthEnd(inv.month);
      const [y1, m1] = inv.month.split('-').map(Number), [y2, m2] = end.split('-').map(Number);
      ctx.months = Math.max(1, (y2 - y1) * 12 + m2 - m1 + 1);
      // Usage copied from invoices is not independent evidence, so it is left out.
      ctx.usage = await q(`SELECT item, quantity, unit, amount, currency FROM usage_records WHERE service_id = $1 AND month BETWEEN $2 AND $3 AND source <> 'invoice'`, [inv.service_id, inv.month, end]);
      ctx.monthNet = (await one(`SELECT sum(net) AS n FROM invoices WHERE service_id = $1 AND month = $2 AND currency = $3 AND status <> 'rejected'`, [inv.service_id, inv.month, inv.currency])).n;
      ctx.previousNet = (await one(`SELECT net FROM invoices WHERE service_id = $1 AND month < $2 AND currency = $3 AND status <> 'rejected' AND net IS NOT NULL ORDER BY month DESC, id DESC LIMIT 1`, [inv.service_id, inv.month, inv.currency]))?.net ?? null;
    }
  }
  const result = verifyInvoice(inv, await getLines(id), ctx);
  // Verification by a person stands until the checks pass by themselves or find a problem that person did not see.
  const accepted = failures(inv.verification);
  const byHand = Boolean(inv.verified_at) && result.status !== 'verified' && failures(result).every(f => accepted.includes(f));
  const status = byHand ? 'verified' : result.status;
  await q(`UPDATE invoices SET verification = $2, check_status = $3, verified_at = CASE WHEN $4 THEN verified_at END, verified_by = CASE WHEN $4 THEN verified_by END,
    verified_note = CASE WHEN $4 THEN verified_note ELSE '' END WHERE id = $1 AND status = 'pending'`, [id, JSON.stringify(result), status, byHand]);
  return { inv, service: ctx.service, result, status };
}
export async function reverifyPending(serviceIds = null) {
  for (const { id } of await q(`SELECT id FROM invoices WHERE status = 'pending' AND ($1::int[] IS NULL OR service_id = ANY($1))`, [serviceIds])) await reverify(id);
}

// Each of these changes every listed invoice or none. items: [{ id, revision }], as the person saw them.
const SEEN = 'FROM jsonb_to_recordset($1::jsonb) AS x(id int, revision int) WHERE i.id = x.id AND i.revision = x.revision';
const allOf = (rows, items, message) => { if (rows.length !== items.length) throw new HttpError(409, message); return rows; };
export async function approve(items, note, user) {
  for (const { id } of items) await reverify(id); // decide on current usage, not an old check
  return tx(async db => {
    const rows = allOf(await db.q(`UPDATE invoices i SET status = 'approved', review_note = $2, reviewed_by = $3, reviewed_at = now() ${SEEN} AND i.status = 'pending'
      RETURNING i.invoice_number, i.filename, i.check_status`, [JSON.stringify(items), note, user.id]), items, 'Some of these invoices have changed since the page was loaded. Reload it and select them again.');
    const n = rows.filter(r => r.check_status === 'discrepancy').length;
    if (n && !note) throw new HttpError(400, `${n} of these invoices ${n === 1 ? 'has' : 'have'} discrepancies. Add a note explaining why ${n === 1 ? 'it is' : 'they are'} being approved.`);
    return rows;
  });
}
export async function setVerified(items, on, note, user) {
  for (const { id } of items) await reverify(id);
  const list = JSON.stringify(items);
  return tx(async db => {
    if (!on) return allOf(await db.q(`UPDATE invoices i SET check_status = i.verification->>'status', ${UNVERIFY} ${SEEN} AND i.verified_at IS NOT NULL
      RETURNING i.invoice_number, i.filename`, [list]), items, 'This invoice has changed. Reload the page and try again.');
    const rows = allOf(await db.q(`UPDATE invoices i SET check_status = 'verified', verified_at = now(), verified_by = $2, verified_note = $3 ${SEEN} AND i.status <> 'rejected' AND i.check_status <> 'verified'
      RETURNING i.invoice_number, i.filename, i.verification->>'status' AS found`, [list, user.id, note]), items, 'Some of these invoices have changed, or are already verified or rejected. Reload the page and select them again.');
    const n = rows.filter(r => r.found === 'discrepancy').length;
    if (n && !note) throw new HttpError(400, `${n} of these invoices ${n === 1 ? 'has' : 'have'} discrepancies. Add a note explaining why ${n === 1 ? 'it is' : 'they are'} correct.`);
    return rows;
  });
}
export async function deleteInvoices(items, approvedToo) {
  const rows = await tx(async db => {
    const gone = allOf(await db.q(`DELETE FROM invoices i USING jsonb_to_recordset($1::jsonb) AS x(id int, revision int) WHERE i.id = x.id AND i.revision = x.revision
      RETURNING i.invoice_number, i.filename, i.service_id, i.status`, [JSON.stringify(items)]), items, 'Some of these invoices have changed since the page was loaded. Reload it and select them again.');
    if (!approvedToo && gone.some(r => r.status === 'approved')) throw new HttpError(403, 'Only an Admin can delete approved invoices.');
    return gone;
  });
  // Duplicate and budget checks on the remaining invoices may have depended on these.
  const services = [...new Set(rows.map(r => r.service_id).filter(Boolean))];
  if (services.length) await reverifyPending(services);
  return rows;
}

export const UPSERT_USAGE = `INSERT INTO usage_records (service_id, month, item, quantity, unit, amount, currency, source, invoice_id, created_by)
  SELECT r.service_id, r.month, r.item, r.quantity, coalesce(r.unit,''), r.amount, r.currency, $2, $3, $4
  FROM jsonb_to_recordset($1::jsonb) AS r(service_id int, month date, item text, quantity numeric, unit text, amount numeric, currency text)
  ON CONFLICT (service_id, month, lower(item), lower(unit), currency)`;
