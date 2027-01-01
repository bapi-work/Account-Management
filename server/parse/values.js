// Number, date and currency parsing shared by invoice and usage imports.
const CODES = 'USD|EUR|GBP|INR|AUD|CAD|SGD|AED|JPY|CHF|NZD|ZAR|MYR|SEK|NOK|DKK|HKD|BRL|MXN|SAR|QAR|BDT|LKR|PKR|PHP|THB|IDR|PLN';
const NUM = new RegExp(`^(-)?\\s*(?:(?:${CODES})\\s*)?(?:[A-Z]{0,3}[$€£₹¥]|Rs\\.?|RM)?\\s*(-)?\\s*(\\d[\\d.,' \\u00a0]*)\\s*(?:${CODES}|[€$£₹¥])?\\s*(-)?$`, 'i');

export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v ?? '').trim();
  if (!s || s.length > 40) return null;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) s = paren[1];
  const m = NUM.exec(s);
  if (!m) return null;
  let d = m[3].replace(/[' \u00a0]/g, '').replace(/[.,]$/, '');
  const dots = d.split('.').length - 1, commas = d.split(',').length - 1;
  if (dots && commas) {
    const dec = d.lastIndexOf('.') > d.lastIndexOf(',') ? '.' : ',';
    if (d.split(dec).length > 2) return null;
    d = d.replaceAll(dec === '.' ? ',' : '.', '').replace(dec, '.');
  } else if (commas) {
    if (/^\d{1,3}(,\d{2,3})*,\d{3}$/.test(d)) d = d.replaceAll(',', '');
    else if (commas === 1) d = d.replace(',', '.');
    else return null;
  } else if (dots > 1) {
    if (!/^\d{1,3}(\.\d{3})+$/.test(d)) return null; // 01.11.2026 is a date
    d = d.replaceAll('.', '');
  }
  const n = Number(d);
  if (!Number.isFinite(n)) return null;
  return paren || m[1] || m[2] || m[4] ? -n : n;
}

// Finds an amount inside a longer string: "Total due on 3 Dec: $1,204.50"
export function findMoney(s) {
  const whole = parseNumber(s);
  if (whole !== null) return whole;
  const all = String(s).match(/\(?-?\s?[$€£₹¥]\s?-?\d[\d.,]*\)?|-?\b\d[\d.,]*[.,]\d{2}\b(?!\s*%|[.\/-]\d)/g);
  return all ? parseNumber(all.at(-1)) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const mon = s => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const PATTERNS = [
  [/\b(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/i, m => [m[1], m[2], m[3]]],
  [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+${MON}[\\s,-]+(\\d{4}|\\d{2})\\b`, 'i'), m => [m[3], mon(m[2]), m[1]]],
  [new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s+(\\d{4})\\b`, 'i'), m => [m[3], mon(m[1]), m[2]]],
  [/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?!\d)/i, (m, order) => {
    let day = +m[1], month = +m[2];
    if (order === 'MDY') [day, month] = [month, day];
    if (month > 12 && day <= 12) [day, month] = [month, day]; // only one reading is possible
    return [m[3], month, day];
  }],
];
function iso([y, m, d]) {
  y = +y; m = +m; d = +d;
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2100) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

export function findDates(text, order = 'DMY') {
  const out = [];
  let s = String(text ?? '').slice(0, 5000);
  while (out.length < 10) {
    let best = null;
    for (const [re, get] of PATTERNS) {
      const m = re.exec(s);
      if (m && (!best || m.index < best.m.index)) best = { m, get };
    }
    if (!best) break;
    const d = iso(best.get(best.m, order));
    if (d) out.push(d);
    s = s.slice(best.m.index + best.m[0].length);
  }
  return out;
}
export const parseDate = (s, order) => findDates(s, order)[0] ?? null;

export const monthStart = d => d.slice(0, 7) + '-01';
export function monthEnd(d) {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

// Any date, "2026-11", "11/2026" or "November 2026" -> first of month
export function parseMonth(s, order) {
  const t = String(s ?? '').trim();
  const d = parseDate(t, order);
  if (d) return monthStart(d);
  let m = /^(\d{4})[-\/](\d{1,2})$/.exec(t);
  if (m) return iso([m[1], m[2], 1]);
  m = /^(\d{1,2})[-\/](\d{4})$/.exec(t);
  if (m) return iso([m[2], m[1], 1]);
  m = new RegExp(`\\b${MON}[\\s,'-]+(\\d{4}|\\d{2})\\b`, 'i').exec(t);
  return m ? iso([m[2], mon(m[1]), 1]) : null;
}

export function findPeriod(text, order) {
  // "November 1 - November 30, 2026"
  const m = new RegExp(`${MON}\\s+(\\d{1,2})\\s*(?:-|–|to|through)\\s*(?:${MON}\\s+)?(\\d{1,2})\\s*,?\\s*(\\d{4})`, 'i').exec(text);
  if (m) {
    const m1 = mon(m[1]), m2 = m[3] ? mon(m[3]) : m1;
    const a = iso([m1 > m2 ? m[5] - 1 : m[5], m1, m[2]]), b = iso([m[5], m2, m[4]]);
    if (a && b) return [a, b];
  }
  const d = findDates(text, order);
  if (d.length >= 2 && d[0] <= d[1]) return [d[0], d[1]];
  if (d.length === 0) {
    const mo = parseMonth(text, order);
    if (mo) return [mo, monthEnd(mo)];
  }
  return null;
}

const DOLLARS = new Set('USD AUD CAD SGD NZD HKD TWD MXN ARS CLP COP DOP UYU BRL BBD BMD BND BSD BZD FJD GYD JMD KYD LRD NAD SBD SRD TTD XCD'.split(' '));
export function findCurrency(text, base = 'USD') {
  const count = {};
  for (const c of text.match(new RegExp(`\\b(${CODES})\\b`, 'g')) ?? []) count[c] = (count[c] ?? 0) + 1;
  const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  if (top) return top[0];
  if (/€/.test(text)) return 'EUR';
  if (/£/.test(text)) return 'GBP';
  if (/₹|\bRs\.?\s?\d/.test(text)) return 'INR';
  if (/\bA\$/.test(text)) return 'AUD';
  if (/\bC\$|\bCA\$/.test(text)) return 'CAD';
  if (/\bS\$/.test(text)) return 'SGD';
  if (/\$/.test(text)) return DOLLARS.has(base) ? base : 'USD';
  return null;
}
