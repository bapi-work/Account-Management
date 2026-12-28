// Reads usage exports (Excel/CSV) into { service, month, item, quantity, unit, amount, currency }.
import { parseNumber, parseMonth, findCurrency } from './values.js';

const COLS = {
  service: /^(service|vendor|provider|application|platform)$/,
  month: /^(month|date|period|usage ?date|usage ?start ?date|billing ?(month|period)|start ?date)$/,
  item: /^(item|description|metric|resource|product( ?(name|title))?|service ?name|meter ?category|sku( ?name)?|usage ?type|licen[sc]e( ?name)?)$/,
  quantity: /^(quantity|qty|usage|usage ?(quantity|amount)|units|seats|users|total ?licen[sc]es|hours)$/,
  unit: /^(unit|uom|unit ?of ?measure)$/,
  amount: /^(amount|cost|total|total ?cost|charges?|unblended ?cost|cost ?in ?billing ?currency|pre-?tax ?cost)$/,
  currency: /^(currency|billing ?currency( ?code)?|currency ?code)$/,
};
const norm = s => String(s ?? '').replace(/\(.*?\)/g, '').replace(/[_:]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

export function extractUsage(rows, { dateOrder = 'DMY' } = {}) {
  const errors = [];
  let head = -1, cols = {};
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const found = {};
    rows[i].forEach((c, x) => { for (const k in COLS) if (found[k] === undefined && COLS[k].test(norm(c))) { found[k] = x; break; } });
    // "Service" alone means the thing being billed, not an entry in our register.
    if (found.item === undefined && found.service !== undefined) { found.item = found.service; delete found.service; }
    if (found.item !== undefined && (found.quantity !== undefined || found.amount !== undefined)) { head = i; cols = found; break; }
  }
  if (head < 0) return pivot(rows, dateOrder) ?? { records: [], errors: ['No header row found. The file needs an "Item" column and a "Quantity" or "Amount" column.'] };

  const records = [];
  rows.slice(head + 1).forEach((r, i) => {
    const get = k => cols[k] === undefined ? '' : clean(r[cols[k]]);
    const item = get('item');
    if (!item || /^(grand )?total\b/i.test(item)) return;
    const n = head + i + 2;
    const quantity = parseNumber(get('quantity')), amount = parseNumber(get('amount'));
    if (quantity === null && amount === null) { errors.push(`Row ${n}: "${item.slice(0, 60)}" has no quantity or amount.`); return; }
    const month = get('month') ? parseMonth(get('month'), dateOrder) : null;
    if (get('month') && !month) { errors.push(`Row ${n}: "${get('month').slice(0, 30)}" is not a date.`); return; }
    const currency = get('currency').toUpperCase() || findCurrency(get('amount'), 'USD');
    records.push({ service: get('service') || null, month, item: item.slice(0, 300), quantity, unit: get('unit').slice(0, 40), amount, currency: /^[A-Z]{3}$/.test(currency ?? '') ? currency : null });
  });
  return { records, errors };
}

// AWS Cost Explorer style: dates down the side, one column per item.
function pivot(rows, dateOrder) {
  const h = rows.findIndex(r => r.length > 1 && /^(service|date|linked account|usage type|region)$/.test(norm(r[0])));
  if (h < 0) return null;
  const records = [];
  for (const r of rows.slice(h + 1)) {
    const month = parseMonth(r[0], dateOrder);
    if (!month) continue;
    rows[h].forEach((name, x) => {
      const amount = x && parseNumber(r[x]);
      if (!amount || /^total/.test(norm(name))) return;
      records.push({ service: null, month, item: clean(name).replace(/\s*\(.*?\)$/, '').slice(0, 300), quantity: null, unit: '', amount, currency: findCurrency(String(name), 'USD') });
    });
  }
  return records.length ? { records, errors: [] } : null;
}

// Daily rows roll up to one record per service/month/item/unit/currency.
export function aggregate(records) {
  const map = new Map();
  for (const r of records) {
    const key = JSON.stringify([r.service_id, r.month, r.item.toLowerCase(), r.unit.toLowerCase(), r.currency]);
    const e = map.get(key);
    if (!e) map.set(key, { ...r });
    else for (const k of ['quantity', 'amount']) if (r[k] !== null) e[k] = (e[k] ?? 0) + r[k];
  }
  return [...map.values()];
}
