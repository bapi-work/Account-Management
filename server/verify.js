// Checks an invoice against itself and against independently recorded usage.
const STOP = new Set(['amazon', 'aws', 'azure', 'microsoft', 'google', 'the', 'for', 'of', 'and', 'service', 'services', 'charges', 'usage']);
const tokens = s => {
  const all = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = all.filter(t => !STOP.has(t));
  return new Set(kept.length ? kept : all);
};
const describe = name => { const words = tokens(name); return { words, digits: [...words].filter(t => /\d/.test(t)).sort().join() }; };
function similarity(a, b) {
  // Differing numbers mean different products ("E3" vs "E5", "P1" vs "P2").
  if (a.digits && b.digits && a.digits !== b.digits) return 0;
  let shared = 0;
  for (const t of a.words) if (b.words.has(t)) shared++;
  return shared / (a.words.size + b.words.size - shared);
}
const MAX_COMPARISONS = 500_000; // keeps huge imports from blocking the server
const r2 = n => Math.round(n * 100) / 100;
const money = (n, c) => `${c ? c + ' ' : ''}${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const same = (a, b, pct) => Math.abs(a - b) <= Math.max(0.05, Math.abs(b) * pct / 100);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function group(rows, name) {
  const map = new Map();
  for (const r of rows) {
    const k = r[name].toLowerCase().trim();
    const e = map.get(k);
    if (!e) { map.set(k, { item: r[name], quantity: r.quantity, unit: r.unit, amount: r.amount }); continue; }
    if (r.amount !== null) e.amount = (e.amount ?? 0) + r.amount;
    if ((e.unit || '').toLowerCase() !== (r.unit || '').toLowerCase()) e.quantity = null; // different units don't add up
    else if (r.quantity !== null && e.quantity !== null) e.quantity += r.quantity;
  }
  return [...map.values()];
}

export function compareUsage(lines, usage, pct) {
  const billed = group(lines, 'description'), recorded = group(usage, 'item');
  const match = new Map(), used = new Set();
  // Identical names first; only what is left needs the slower comparison by word.
  const byName = new Map(recorded.map((u, j) => [u.item.toLowerCase().trim(), j]));
  billed.forEach((b, i) => { const j = byName.get(b.item.toLowerCase().trim()); if (j !== undefined) { match.set(i, j); used.add(j); } });
  const byWord = new Map();
  const names = recorded.map((u, j) => {
    if (used.has(j)) return null;
    const d = describe(u.item);
    for (const w of d.words) byWord.has(w) ? byWord.get(w).push(j) : byWord.set(w, [j]);
    return d;
  });
  const pairs = [];
  let budget = MAX_COMPARISONS;
  billed.forEach((b, i) => {
    if (match.has(i) || budget <= 0) return;
    const d = describe(b.item), seen = new Set();
    for (const w of d.words) for (const j of byWord.get(w) ?? []) {
      if (budget-- <= 0) return;
      if (seen.has(j)) continue;
      seen.add(j);
      const s = similarity(d, names[j]);
      if (s >= 0.5) pairs.push({ i, j, s });
    }
  });
  pairs.sort((a, b) => b.s - a.s);
  for (const p of pairs) if (!match.has(p.i) && !used.has(p.j)) { match.set(p.i, p.j); used.add(p.j); }
  const rows = billed.map((b, i) => {
    const u = recorded[match.get(i)];
    let result = 'match';
    if (!u) result = b.amount <= 0 ? 'credit' : 'not_recorded';
    else {
      const qty = b.quantity !== null && u.quantity !== null, amt = u.amount !== null;
      if ((qty && !same(b.quantity, u.quantity, pct)) || (amt && !same(b.amount, u.amount, pct))) result = 'mismatch';
      else if (!qty && !amt) result = 'not_comparable';
    }
    return { item: b.item, recorded_item: u?.item ?? null, billed_qty: b.quantity, recorded_qty: u?.quantity ?? null, unit: b.unit || u?.unit || '', billed_amount: r2(b.amount), recorded_amount: u?.amount == null ? null : r2(u.amount), result };
  });
  recorded.forEach((u, j) => {
    if (!used.has(j)) rows.push({ item: u.item, recorded_item: u.item, billed_qty: null, recorded_qty: u.quantity, unit: u.unit, billed_amount: null, recorded_amount: u.amount === null ? null : r2(u.amount), result: 'not_billed' });
  });
  return rows;
}

/** ctx: { service, usage, duplicate, previousNet, monthNet, months, tolerancePct } */
export function verifyInvoice(inv, lines, ctx) {
  const checks = [];
  const add = (label, status, detail) => checks.push({ label, status, detail });
  const cur = inv.currency ?? '';
  const pct = ctx.tolerancePct ?? 1;

  const missing = [[inv.service_id, 'service'], [inv.invoice_number, 'invoice number'], [inv.invoice_date, 'invoice date'], [inv.currency, 'currency'], [inv.total, 'total']].filter(([v]) => v === null || v === undefined).map(([, n]) => n);
  add('Required details', missing.length ? 'fail' : 'pass', missing.length ? `Missing: ${missing.join(', ')}.` : 'Service, number, date, currency and total are present.');

  if (ctx.duplicate) add('Duplicate invoice', 'fail', `Invoice ${inv.invoice_number} is already recorded for this service (${ctx.duplicate}).`);
  else if (inv.invoice_number && inv.service_id) add('Duplicate invoice', 'pass', 'No other invoice for this service has this number.');

  if (lines.length) {
    const priced = lines.filter(l => l.quantity !== null && l.unit_price !== null);
    const bad = priced.filter(l => Math.abs(l.quantity * l.unit_price - l.amount) > Math.max(0.02, Math.abs(l.amount) * 0.005));
    if (priced.length) add('Line arithmetic', bad.length ? 'fail' : 'pass', bad.length
      ? bad.slice(0, 5).map(l => `${l.description}: ${l.quantity} × ${l.unit_price} = ${money(l.quantity * l.unit_price)}, billed ${money(l.amount)}`).join('; ') + '.'
      : `Quantity × unit price is right on ${plural(priced.length, 'line', 'lines')}.`);
    const sum = r2(lines.reduce((s, l) => s + l.amount, 0));
    if (inv.net !== null) {
      const ok = Math.abs(sum - inv.net) <= 0.01 * lines.length + 0.01;
      add('Lines add up', ok ? 'pass' : 'fail', ok ? `Lines total ${money(sum, cur)}, matching the amount before tax.` : `Lines total ${money(sum, cur)}, but the amount before tax is ${money(inv.net, cur)}.`);
    }
  } else add('Lines add up', 'warn', 'There are no line items, so only totals can be checked.');

  if (inv.subtotal !== null && inv.total !== null) {
    const want = r2(inv.subtotal + (inv.tax ?? 0)), ok = Math.abs(want - inv.total) <= 0.02;
    add('Total', ok ? 'pass' : 'fail', `Subtotal ${money(inv.subtotal, cur)} + tax ${money(inv.tax ?? 0, cur)} = ${money(want, cur)}${ok ? '.' : `, but the invoice total is ${money(inv.total, cur)}.`}`);
  }

  let comparison = [];
  const usage = ctx.usage.filter(u => !inv.currency || u.currency === inv.currency || u.amount === null);
  if (!inv.service_id || !inv.month) add('Usage match', 'skip', 'Set the service and billing period to compare with recorded usage.');
  else if (!usage.length) add('Usage match', 'skip', ctx.usage.length ? `Recorded usage is in a different currency from this invoice (${cur}).` : 'No usage is recorded for this service and period. Add or import usage to verify what was billed.');
  else if (lines.length) {
    comparison = compareUsage(lines, usage, pct);
    const n = r => comparison.filter(c => c.result === r).length;
    const problems = [];
    if (n('mismatch')) problems.push(plural(n('mismatch'), 'item differs', 'items differ') + ' from recorded usage');
    if (n('not_recorded')) problems.push(plural(n('not_recorded'), 'item was', 'items were') + ' billed with no recorded usage');
    if (problems.length) add('Usage match', 'fail', problems.join('; ') + '.');
    else if (!n('match')) add('Usage match', 'skip', 'The recorded usage has no quantity or amount that can be compared with the invoice lines.');
    else add('Usage match', 'pass', `${plural(n('match'), 'item matches', 'items match')} recorded usage within ${pct}%.`);
    if (n('not_billed')) add('Unbilled usage', 'warn', `${plural(n('not_billed'), 'recorded item is', 'recorded items are')} not on this invoice.`);
  } else if (inv.net !== null && usage.some(u => u.amount !== null)) {
    const rec = r2(usage.reduce((s, u) => s + (u.amount ?? 0), 0)), ok = same(inv.net, rec, pct);
    add('Usage match', ok ? 'pass' : 'fail', `Billed ${money(inv.net, cur)} before tax; recorded usage is ${money(rec, cur)}.`);
  } else add('Usage match', 'skip', 'Recorded usage has no amounts to compare with the invoice total.');

  const s = ctx.service;
  if (s && inv.currency && s.currency !== inv.currency) add('Currency', 'warn', `The service is set up in ${s.currency}; this invoice is in ${inv.currency}.`);
  else if (s?.monthly_budget && ctx.monthNet !== null) {
    const budget = s.monthly_budget * ctx.months;
    add('Budget', ctx.monthNet > budget ? 'warn' : 'pass', `${money(ctx.monthNet, cur)} invoiced for this period against a budget of ${money(budget, cur)}.`);
  }
  if (ctx.previousNet && inv.net !== null) {
    const change = (inv.net - ctx.previousNet) / Math.abs(ctx.previousNet) * 100;
    add('Change since last invoice', Math.abs(change) > 25 ? 'warn' : 'pass', `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change).toFixed(0)}% from ${money(ctx.previousNet, cur)}.`);
  }

  const usagePassed = checks.some(c => c.label === 'Usage match' && c.status === 'pass');
  const status = checks.some(c => c.status === 'fail') ? 'discrepancy' : usagePassed ? 'verified' : 'unverified';
  return { status, checks, comparison };
}
