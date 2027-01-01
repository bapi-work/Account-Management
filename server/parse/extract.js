// Reads invoice fields and line items out of rows of cells. Best effort: a
// person reviews every result, and `missing` lists what was not found.
import { parseNumber, findMoney, parseDate, findPeriod, findCurrency } from './values.js';

const SUMMARY = /^(sub[\s-]*total|(grand |invoice )?total\b|(total )?amount (due|payable|paid)|balance|net (amount|total)|(total |estimated |us )*(sales )?tax\b|vat\b|[cis]?gst\b|hst\b|charges$|credits?$|discounts?$|payments?\b)/i;
const round2 = n => Math.round(n * 100) / 100;

// Maps header cells to roles. Other columns become "_n" so that their values
// are recognised and ignored instead of being read as something else.
function columnRoles(row) {
  const roles = {};
  for (const [i, c] of row.entries()) {
    const t = c.t.toLowerCase().replace(/\(.*?\)/g, '').replace(/[:.]/g, '').trim();
    if (parseNumber(c.t) !== null || t.length > 40) return null;
    let k = null;
    if (/date|period|^tax|^vat|^gst|%|^#$/.test(t)) k = null;
    else if (/^(description|particulars|details)/.test(t)) {
      if (roles.desc) roles[`_d${i}`] = roles.desc;
      roles.desc = c;
      continue;
    } else if (/(unit|list|effective) ?(price|cost|rate)|^(rate|price)$|price per|price\/unit/.test(t)) k = 'price';
    else if (/^(unit|uom|unit of measure)$/.test(t)) k = 'unit';
    else if (/^(qty|quantity|units|usage|usage quantity|hours|licen[sc]es|seats|users|billed quantity)$/.test(t)) k = 'qty';
    else if (/^(line )?total( price)?$/.test(t)) k = 'total';
    else if (/(amount|cost|charges?|extended|sub-?total|net)$/.test(t) || /^(amount|cost|net)\b/.test(t)) k = 'amount';
    else if (/^(item|service|product|resource|meter|sku|plan|subscription|usage type|name)/.test(t)) k = 'desc';
    roles[k && !roles[k] ? k : `_${i}`] = c;
  }
  if (!roles.amount && roles.total) { roles.amount = roles.total; delete roles.total; }
  return roles.desc && roles.amount ? roles : null;
}

function assign(row, roles, positional) {
  const cols = Object.entries(roles);
  const out = {};
  for (const c of row) {
    let k = null, top = -Infinity;
    for (const [name, h] of cols) {
      const score = Math.min(c.b, h.b) - Math.max(c.a, h.a);
      if (score > top) { top = score; k = name; }
    }
    if (positional ? top < -25 : top < 1) continue;
    if (positional && ['qty', 'price', 'amount'].includes(k) && !/\d/.test(c.t)) k = 'desc';
    if (out[k] === undefined) out[k] = c.t;
    else if (k === 'desc') out.desc += ` ${c.t}`;
  }
  return out;
}

function toLine(cells) {
  const amount = parseNumber(cells.amount);
  if (amount === null || !cells.desc || !/[a-z]/i.test(cells.desc)) return null;
  let quantity = null, unit = cells.unit ?? '';
  if (cells.qty) {
    quantity = parseNumber(cells.qty);
    const m = quantity === null && /^([\d.,]+)\s+(.{1,40})$/.exec(cells.qty);
    if (m) { quantity = parseNumber(m[1]); unit ||= m[2]; }
  }
  return { description: cells.desc.slice(0, 300), quantity, unit: unit.slice(0, 40), unit_price: findMoney(cells.price ?? ''), amount: round2(amount) };
}

function lineTables(rows, positional) {
  const tables = [];
  const headers = new Set();
  rows.forEach((row, i) => {
    if (headers.has(i)) return;
    const roles = row.length >= 2 && columnRoles(row);
    if (!roles) return;
    headers.add(i);
    const lines = [];
    let adjacent = false;
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j];
      if (!r.length) { adjacent = false; continue; }
      if (r.map(c => c.t).join() === row.map(c => c.t).join()) { headers.add(j); continue; } // repeated on a new page
      if (r.length >= 2 && columnRoles(r)) break; // a different table starts
      if (r.some(c => SUMMARY.test(c.t)) && r.some(c => findMoney(c.t) !== null)) break;
      const cells = assign(r, roles, positional);
      const line = toLine(cells);
      if (line) { lines.push(line); adjacent = true; }
      else {
        // A wrapped description continues on the next line.
        if (positional && adjacent && r.length === 1 && cells.desc && r[0].t.length < 60) lines.at(-1).description = `${lines.at(-1).description} ${r[0].t}`.slice(0, 300);
        adjacent = false;
      }
    }
    if (lines.length) tables.push(lines);
  });
  // No header row: "Amazon Elastic Compute Cloud    $812.40"
  const plain = [];
  for (const [i, r] of rows.entries()) {
    if (headers.has(i) || r.length < 2 || SUMMARY.test(r[0].t) || /:$/.test(r[0].t)) continue;
    const last = r.at(-1).t;
    if (!/[a-z]{3}/i.test(r[0].t) || !/[$€£₹]|[.,]\d{2}\)?$/.test(last)) continue;
    const line = toLine({ desc: r[0].t, amount: last });
    if (line) plain.push(line);
  }
  if (plain.length) tables.push(plain);
  return { tables, headers };
}

export function extractInvoice({ rows, positional, ocr }, { services = [], dateOrder = 'DMY', baseCurrency = 'USD' } = {}) {
  const text = rows.map(r => r.map(c => c.t).join('  ')).join('\n');
  const { tables, headers } = lineTables(rows, positional);

  // Value for a label: rest of the cell, then the cell to the right, then below.
  const labelled = (re, get, { money = false } = {}) => {
    const hits = [];
    rows.forEach((row, i) => {
      if (money && headers.has(i)) return;
      row.forEach((cell, j) => {
        const m = re.exec(cell.t);
        if (!m) return;
        const rest = cell.t.slice(m.index + m[0].length).replace(/^[\s:#]+/, '');
        let v = rest ? get(rest) : null;
        if (v === null) for (const c of money ? row.slice(j + 1).reverse() : row.slice(j + 1, j + 2)) if ((v = get(c.t)) !== null) break;
        if (v === null && !money) for (const next of rows.slice(i + 1, i + 3)) {
          const below = next.find(c => Math.min(c.b, cell.b) - Math.max(c.a, cell.a) > 0);
          if (below && (v = get(below.t)) !== null) break;
        }
        if (v !== null) hits.push({ v, label: m[0].toLowerCase() });
      });
    });
    return hits;
  };
  const first = (re, get) => labelled(re, get)[0]?.v ?? null;
  const last = re => labelled(re, findMoney, { money: true }).at(-1)?.v ?? null;
  const date = s => parseDate(s.slice(0, 40), dateOrder);
  const ref = s => { const m = /^([A-Z0-9][A-Z0-9\-\/_.]{2,39})(?:\s|$)/i.exec(s); return m && /\d/.test(m[1]) ? m[1] : null; };

  const invoice_number = first(/\b(invoice|bill|document)\s*(number|num\b|no\b\.?|#|id\b|ref(erence)?\b)/i, ref)
    ?? /\binvoice\s*[:#]?\s*([A-Z]{0,8}-?\d[\w-]{2,})/i.exec(text)?.[1] ?? null;
  const invoice_date = first(/\b(invoice|bill(ing)?|issue|document|statement)\s*date\b|\bdate of issue\b|\bissued( on)?\b/i, date) ?? first(/^date\b/i, date);
  const due_date = first(/\b(payment )?due\s*(date|on|by)\b|\bpay by\b/i, date);

  let period = null;
  rows.forEach((row, i) => {
    if (period) return;
    const line = row.map(c => c.t).join('  ');
    const m = /\b(billing|service|usage|invoice|statement|subscription|charge)\s*(period|cycle|dates?\s*range|month)\b|^period\b|\bcharges for\b/i.exec(line);
    if (!m) return;
    period = findPeriod(line.slice(m.index + m[0].length), dateOrder);
    if (!period) {
      const at = row.find(c => /period|cycle|month/i.test(c.t));
      const below = at && rows[i + 1]?.find(c => Math.min(c.b, at.b) - Math.max(c.a, at.a) > 0);
      if (below) period = findPeriod(below.t, dateOrder);
    }
  });

  let subtotal = last(/^(sub[\s-]*total|net (amount|total)|total (before|excl\w*|net of) ?(tax|vat|gst)?)\b/i);
  const TAX = String.raw`(sales tax|tax|vat|[cis]?gst|hst)\b(?!\s*(id|no\b|number|reg|invoice|rate|summary|registration))`;
  let tax = last(new RegExp(`^total ${TAX}`, 'i'));
  if (tax === null) {
    const hits = labelled(new RegExp(`^((estimated|us|state|central|integrated)\\s+)*${TAX}`, 'i'), findMoney, { money: true });
    const split = [...new Map(hits.map(h => [h.label.trim(), h.v]))].filter(([l]) => /[cs]gst/.test(l));
    if (split.length) tax = round2(split.reduce((s, [, v]) => s + v, 0));
    else if (hits.length) tax = hits.at(-1).v;
  }
  const NOT = '(?!\\s*(tax|vat|gst|before|excl|net|usage|hours|licen|quantity|users|for this service))';
  let total = null;
  for (const re of ['^(grand|invoice) total\\b', '^total (invoice )?amount( due| payable)?\\b', '^total (due|payable)\\b', `^total\\b${NOT}`, '^(amount|balance) (due|payable)\\b']) {
    total = last(new RegExp(re, 'i'));
    if (total !== null) break;
  }
  if (tax === null && subtotal !== null && total !== null) tax = round2(total - subtotal);
  if (subtotal === null && total !== null && tax !== null) subtotal = round2(total - tax);

  // Prefer the table that adds up to the invoice; otherwise the longest one.
  const sum = t => t.reduce((s, l) => s + l.amount, 0);
  const targets = [subtotal, total].filter(v => v !== null);
  const lines = tables.find(t => targets.some(v => Math.abs(sum(t) - v) < 0.05)) ?? tables.sort((a, b) => b.length - a.length)[0] ?? [];

  const low = text.toLowerCase();
  let service_id = null, bestScore = 0;
  for (const s of services) {
    let score = 0;
    for (const k of new Set([s.name, ...s.keywords].map(k => k.toLowerCase().trim()).filter(k => k.length > 1))) {
      const n = low.match(new RegExp(`(?<![a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'g'))?.length ?? 0;
      if (n) score += 10 + Math.min(n, 9);
    }
    if (score > bestScore) { bestScore = score; service_id = s.id; }
  }

  // A bare "$" means the dollar of the service's country, when one is set.
  const local = services.find(s => s.id === service_id && s.country)?.currency;
  const f = { service_id, invoice_number, invoice_date, due_date, period_start: period?.[0] ?? null, period_end: period?.[1] ?? null, currency: findCurrency(text, local ?? baseCurrency), subtotal, tax, total };
  const missing = ['service_id', 'invoice_number', 'invoice_date', 'period_start', 'currency', 'total'].filter(k => f[k] === null);
  if (!lines.length) missing.push('lines');
  return { ...f, lines: lines.slice(0, 2000), missing, ocr };
}
