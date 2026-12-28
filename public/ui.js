// Small DOM helpers. All text goes in as text nodes, so data can't inject markup.
export function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  apply(el, props);
  el.append(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}
export function s(tag, props = {}, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(el, props);
  el.append(...kids.flat(2).filter(Boolean));
  return el;
}
function apply(el, props) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'required' || k === 'hidden' || k === 'multiple') el[k] = Boolean(v);
    else el.setAttribute(k, v);
  }
}

export class ApiError extends Error { constructor(m, status, data) { super(m); this.status = status; this.data = data; } }
export async function api(method, path, body) {
  const file = body instanceof Blob;
  let res;
  try {
    res = await fetch('/api' + path, { method, headers: { 'X-Requested-With': 'app', ...(body ? { 'Content-Type': file ? 'application/octet-stream' : 'application/json' } : {}) }, body: body ? (file ? body : JSON.stringify(body)) : undefined });
  } catch { throw new ApiError('The server can’t be reached. Check that it is running, then try again.', 0); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(data.error ?? 'Something went wrong. Try again.', res.status, data);
  }
  return data;
}
export const qs = o => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined)); return p.size ? '?' + p : ''; };

export function toast(msg) {
  const t = h('div.toast', {}, msg);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), 4500);
}
const P = { good: 'M3 8.5l3.2 3.2L13 5', bad: 'M8 3v6M8 12.4v.2', warn: 'M8 3v6M8 12.4v.2', none: 'M4 8h8' };
export const icon = kind => s('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, s('path', { d: P[kind] }));
export const pill = (kind, label) => h(`span.pill${kind === 'none' ? '' : '.' + kind}`, {}, icon(kind), label);

export const field = (label, control, hint) => h('label.field', {}, label, control, hint && h('small', {}, hint));
export const input = (name, value = '', props = {}) => h('input', { name, value: value ?? '', ...props });
export const select = (name, options, value, props = {}) => {
  const el = h('select', { name, ...props }, options.map(([v, t]) => h('option', { value: v }, t)));
  el.value = value ?? '';
  return el;
};
export const check = (name, label, checked) => h('label.check', {}, h('input', { type: 'checkbox', name, checked }), label);
export const formData = form => Object.fromEntries([...form.elements].filter(e => e.name).map(e => [e.name, e.type === 'checkbox' ? e.checked : e.value]));

/** Wires a form: shows errors next to the button and blocks double submits. */
export function form(props, onsubmit, ...kids) {
  const error = h('p.error.wide', { role: 'alert' });
  const f = h('form', { ...props, novalidate: '' }, ...kids, error);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    error.textContent = '';
    const btns = f.querySelectorAll('button');
    btns.forEach(b => b.disabled = true);
    try { await onsubmit(formData(f), f); }
    catch (err) { error.textContent = err.message; }
    finally { btns.forEach(b => b.disabled = false); }
  });
  return f;
}
export const act = fn => async e => {
  const b = e?.currentTarget;
  if (b) b.disabled = true;
  try { await fn(); } catch (err) { toast(err.message); } finally { if (b) b.disabled = false; }
};

export function dialog(title, build) {
  const d = h('dialog', { 'aria-label': title });
  const close = () => { d.close(); };
  d.addEventListener('close', () => d.remove());
  d.append(h('div.pad', {}, h('h2', {}, title), build(close)));
  document.body.append(d);
  d.showModal();
  return d;
}
export const foot = (close, label, danger) => h('div.foot.wide', {}, h('button', { type: 'button', onclick: close }, 'Cancel'), h(`button.${danger ? 'danger' : 'primary'}`, {}, label));
export const confirmBox = (title, text, label, fn) => dialog(title, close => form({}, async () => { await fn(); close(); }, h('p', {}, text), h('br'), foot(close, label, true)));

/** cols: [label, cell(row), 'n' for numbers] */
export function table(cols, rows, { empty = 'Nothing here yet.', rowClass, foot: footRow } = {}) {
  if (!rows.length) return h('div.empty', {}, empty);
  const td = (c, v) => h(c[2] ? `td.${c[2]}` : 'td', {}, v ?? '–');
  return h('div.scroll', {}, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h(c[2] === 'n' ? 'th.n' : 'th', { scope: 'col' }, c[0])))),
    h('tbody', {}, rows.map(r => h(rowClass?.(r) ? `tr.${rowClass(r)}` : 'tr', {}, cols.map(c => td(c, c[1](r)))))), footRow));
}

const LOCALE = navigator.language;
export const money = (n, cur) => n === null || n === undefined ? '–' : cur ? new Intl.NumberFormat(LOCALE, { style: 'currency', currency: cur, currencyDisplay: 'code' }).format(n) : new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
export const compact = (n, cur) => new Intl.NumberFormat(LOCALE, { ...(cur ? { style: 'currency', currency: cur } : {}), notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const qty = n => n === null || n === undefined ? '–' : new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 4 }).format(n);
const utc = d => new Date(d.slice(0, 10) + 'T00:00:00Z');
export const day = d => d ? utc(d).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
export const mon = (d, year = true) => d ? utc(d).toLocaleDateString(LOCALE, { month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }) : '–';
export const when = t => t ? new Date(t).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';
