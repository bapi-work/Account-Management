import { h, api, qs, toast, pill, icon, field, input, select, check, form, act, dialog, foot, confirmBox, table, money, compact, qty, day, mon, when } from './ui.js';
import { spendChart } from './chart.js';
import { countries, currencyOf } from './countries.js';

export const session = { user: null, branding: null };
const can = p => session.user.can.includes(p);
const go = path => { location.hash = path; };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
export const reload = () => window.dispatchEvent(new Event('hashchange'));

const CHECK = { verified: ['good', 'Verified'], discrepancy: ['bad', 'Discrepancy'], unverified: ['none', 'Not verified'] };
const STATUS = { pending: ['warn', 'Needs review'], approved: ['good', 'Approved'], rejected: ['bad', 'Rejected'] };
const checkPill = i => [pill(...CHECK[i.check_status]), i.verified_at && h('div.sub', {}, 'By hand')];
const statusPill = i => i.paid_on ? pill('good', 'Paid') : pill(...STATUS[i.status]);
const head = (title, sub, ...actions) => h('div.head', {}, h('div', {}, h('h1', {}, title), sub && h('p.muted', {}, sub)), h('div.row', {}, actions));
const panel = (title, body, extra) => h('section.panel', {}, title && h('header', {}, h('h2', {}, title), extra), body);
/** A country list that fills in the currency field beside it. */
const currencyFields = (country, name, label, value, hint, countryHint = 'Fills in the currency.') => {
  const cur = input(name, value, { maxlength: 3 });
  return [field('Country', select('country', [['', 'Choose a country'], ...countries], country, { onchange: e => { cur.value = currencyOf[e.target.value] ?? cur.value; } }), countryHint), field(label, cur, hint)];
};
const serviceOptions = (list, first) => [['', first], ...list.map(x => [x.id, x.active ? x.name : `${x.name} (turned off)`])];

// ---------- Dashboard
export async function dashboard(_a, query) {
  const d = await api("GET", "/dashboard" + qs(query));
  const color = new Map(d.services.map((x, i) => [x.id, i < 7 ? `var(--s${i + 1})` : 'var(--s0)'])); // fixed per service
  const at = (rows, id) => d.months.map(m => rows.find(r => r.service_id === id && r.month === m)?.amount ?? 0);
  const sum = a => a.reduce((x, y) => x + y, 0);
  const rows = [...d.services, { id: null, name: 'No service set' }].map(x => ({ ...x, inv: at(d.invoiced, x.id), use: at(d.usage, x.id) })).filter(x => x.inv.some(Boolean) || x.use.some(Boolean) || (x.active && x.id));
  const named = rows.filter(x => x.id && color.get(x.id) !== 'var(--s0)' && x.inv.some(Boolean)).map(x => ({ name: x.name, color: color.get(x.id), values: x.inv }));
  const rest = rows.filter(x => (!x.id || color.get(x.id) === 'var(--s0)') && x.inv.some(Boolean));
  if (rest.length) named.push({ name: rest.length === 1 ? rest[0].name : 'Other', color: 'var(--s0)', values: d.months.map((_, i) => sum(rest.map(r => r.inv[i]))) });
  const totalInv = sum(rows.map(r => sum(r.inv))), totalUse = sum(rows.map(r => sum(r.use)));
  const nav = patch => go('/' + qs({ months: d.months.length, currency: d.currency, ...patch }));

  let asTable = false;
  const chartBox = h('div');
  const toggle = h('button.link.small', { onclick: () => { asTable = !asTable; paint(); } });
  const paint = () => {
    toggle.textContent = asTable ? 'View as chart' : 'View as table';
    chartBox.replaceChildren(...(!named.length ? [h('div.empty', {}, 'No invoices in this period. Import an invoice to see spending here.')]
      : asTable ? [table([['Month', r => mon(r.m)], ...named.map(x => [x.name, r => money(x.values[r.i]), 'n']), ['Total', r => money(sum(named.map(x => x.values[r.i]))), 'n']], d.months.map((m, i) => ({ m, i })))]
      : [named.length > 1 ? h('div.legend', {}, named.map(x => h('span', {}, h('i', { style: { background: x.color } }), x.name))) : '', spendChart(d.months, named, d.currency)]));
  };
  paint();

  const budget = r => {
    if (!r.monthly_budget || r.currency !== d.currency) return '–';
    const i = r.inv.findLastIndex(Boolean);
    if (i < 0) return h('span.muted', {}, `${money(r.monthly_budget)} a month`);
    const pct = r.inv[i] / r.monthly_budget * 100;
    return h('div', {}, h('span', {}, `${Math.round(pct)}% of ${money(r.monthly_budget)}`), h('span.muted', {}, ` in ${mon(d.months[i])}`), pct > 100 && h('span.bad', {}, ' · over'), h(pct > 100 ? 'div.meter.over' : 'div.meter', {}, h('i', { style: { width: `${Math.min(100, Math.max(0, pct))}%` } })));
  };
  const diff = r => {
    if (!sum(r.inv) || !sum(r.use)) return h('span.muted', {}, 'Nothing to compare');
    const v = sum(r.inv) - sum(r.use);
    return Math.abs(v) < 0.05 ? '0.00' : `${v > 0 ? '+' : ''}${money(v)}`;
  };
  const tile = (label, value, sub, href) => h(href ? 'a.tile' : 'div.tile', { href }, h('div.muted', {}, label), h('div.v', {}, value), h('div.small.muted', {}, sub));
  return [
    head('Dashboard', 'Amounts are before tax. Rejected invoices are left out.',
      select('months', [[3, 'Last 3 months'], [6, 'Last 6 months'], [12, 'Last 12 months'], [24, 'Last 24 months']], d.months.length, { 'aria-label': 'Period', onchange: e => nav({ months: e.target.value }) }),
      d.currencies.length > 1 && select('currency', d.currencies.map(c => [c, c]), d.currency, { 'aria-label': 'Currency', onchange: e => nav({ currency: e.target.value }) })),
    h('div.tiles', {},
      tile('Invoiced', compact(totalInv, d.currency), `${money(totalInv, d.currency)} in ${d.months.length} months`),
      tile('Recorded usage', compact(totalUse, d.currency), 'Cost of usage you recorded or imported'),
      tile('Invoices to review', d.open.pending, d.open.discrepancies ? `${d.open.discrepancies} with discrepancies` : 'None with discrepancies', '#/invoices?status=pending'),
      tile('Approved, not paid', d.open.unpaid, d.open.overdue ? `${d.open.overdue} past the due date` : 'None past the due date', '#/invoices?status=unpaid')),
    panel(`Invoiced per month, ${d.currency}`, chartBox, named.length > 0 && toggle),
    panel('Invoiced against recorded usage', table([
      ['Service', r => r.id ? h('a', { href: `#/invoices?service=${r.id}` }, r.name) : r.name],
      ['Invoiced', r => money(sum(r.inv)), 'n'], ['Recorded usage', r => money(sum(r.use)), 'n'], ['Difference', diff, 'n'], ['Budget', budget],
    ], rows, { empty: 'Add a service to start.' })),
    d.renewals.length > 0 && panel('Upcoming renewals', table([['Service', r => r.name], ['Renews on', r => day(r.renewal_date)]], d.renewals)),
  ];
}

// ---------- Services
function serviceForm(x = { currency: 'USD', active: true, keywords: [] }) {
  dialog(x.id ? `Edit ${x.name}` : 'Add service', close => form({ class: 'grid' }, async v => {
    await api(x.id ? 'PUT' : 'POST', x.id ? `/services/${x.id}` : '/services', { ...v, keywords: v.keywords.split(',').map(k => k.trim()).filter(Boolean) });
    close(); toast('Service saved'); reload();
  },
  field('Name', input('name', x.name, { required: true, placeholder: 'e.g. Google Workspace' })), field('Vendor', input('vendor', x.vendor)),
  field('Category', input('category', x.category, { placeholder: 'e.g. Cloud, Software licences' })), field('Account or subscription ID', input('account_ref', x.account_ref)),
  field('Owner', input('owner', x.owner, { placeholder: 'Person or team' })), currencyFields(x.country, 'currency', 'Currency', x.currency, 'Used for its budget, and when an invoice only shows “$”.'),
  field('Monthly budget, before tax', input('monthly_budget', x.monthly_budget, { inputmode: 'decimal' })), field('Next renewal', input('renewal_date', x.renewal_date, { type: 'date' })),
  h('div.wide', {}, field('Words that identify its invoices', input('keywords', x.keywords.join(', ')), 'Separate with commas. An imported invoice containing these is matched to this service.')),
  h('div.wide', {}, field('Notes', h('textarea', { name: 'notes', value: x.notes ?? '' }))),
  h('div.wide', {}, check('active', 'In use', x.active)), foot(close, 'Save service')));
}
export async function services() {
  const list = await api('GET', '/services');
  return [head('Services', 'What you pay for, and the budget for each.', can('services') && h('button.primary', { onclick: () => serviceForm() }, 'Add service')),
    panel(null, table([
      ['Service', r => [h('div', {}, r.name), r.account_ref && h('div.sub', {}, r.account_ref)]], ['Vendor', r => r.vendor || '–'], ['Category', r => r.category || '–'], ['Owner', r => r.owner || '–'],
      ['Monthly budget', r => r.monthly_budget === null ? '–' : money(r.monthly_budget, r.currency), 'n'], ['Renews', r => day(r.renewal_date), 'nowrap'], ['State', r => r.active ? pill('good', 'In use') : pill('none', 'Turned off')],
      ...(can('services') ? [['', r => [h('button.link', { onclick: () => serviceForm(r) }, 'Edit'), h('button.link.danger', { onclick: () => confirmBox(`Delete ${r.name}?`, 'This works only if it has no invoices or usage. Otherwise, edit it and clear “In use”.', 'Delete service', async () => { await api('DELETE', `/services/${r.id}`); toast('Service deleted'); reload(); }) }, 'Delete')], 'actions']] : []),
    ], list, { rowClass: r => r.active ? '' : 'off' }))];
}

// ---------- Usage
function usageForm(list, x = {}) {
  dialog(x.id ? 'Edit usage' : 'Add usage', close => {
    const cur = input('currency', x.currency ?? 'USD', { maxlength: 3 });
    return form({ class: 'grid' }, async v => {
      await api(x.id ? 'PUT' : 'POST', x.id ? `/usage/${x.id}` : '/usage', { ...v, month: v.month && `${v.month}-01` });
      close(); toast('Usage saved'); reload();
    },
    field('Service', select('service_id', serviceOptions(list, 'Choose a service'), x.service_id, { onchange: e => { const s = list.find(s => s.id === +e.target.value); if (s) cur.value = s.currency; } })),
    field('Month', input('month', (x.month ?? today()).slice(0, 7), { type: 'month', placeholder: 'YYYY-MM' })),
    h('div.wide', {}, field('Item', input('item', x.item, { placeholder: 'e.g. EC2 instance hours, Microsoft 365 E3' }), 'Use wording close to the invoice line so the two can be matched.')),
    field('Quantity', input('quantity', x.quantity, { inputmode: 'decimal' })), field('Unit', input('unit', x.unit, { placeholder: 'hours, GB, licences' })),
    field('Cost, before tax', input('amount', x.amount, { inputmode: 'decimal' }), 'Optional if you enter a quantity.'), field('Currency', cur),
    foot(close, 'Save usage'));
  });
}
function usageImport(list) {
  dialog('Import usage', close => {
    const result = h('div.wide.stack'), save = h('button.primary', { type: 'button', disabled: true }, 'Save usage');
    const file = h('input', { type: 'file', name: 'file', accept: '.xlsx,.xls,.csv' });
    const service = select('service', serviceOptions(list, 'Named in the file')), month = input('month', '', { type: 'month', placeholder: 'YYYY-MM' });
    let run = 0;
    const send = commit => api('POST', '/usage/import' + qs({ filename: file.files[0].name, service: service.value, month: month.value && `${month.value}-01`, commit }), file.files[0]);
    const preview = async () => {
      save.disabled = true;
      if (!file.files[0]) return result.replaceChildren();
      const me = ++run;
      result.replaceChildren(h('p.muted', {}, 'Reading the file…'));
      try {
        const p = await send('');
        if (me !== run) return;
        result.replaceChildren(
          ...(p.errors.length ? [h('div.note', {}, p.errors.map(e => h('div', {}, e)), p.errorCount > p.errors.length && h('div', {}, `And ${p.errorCount - p.errors.length} more.`))] : []),
          ...(p.total ? [h('p', {}, `${p.total} record${p.total > 1 ? 's' : ''} ready to save${p.errorCount ? '; the rows above will be skipped' : ''}. Existing records for the same service, month and item are replaced.`),
            h('div.panel', {}, table([['Service', r => r.service], ['Month', r => mon(r.month), 'nowrap'], ['Item', r => r.item], ['Quantity', r => `${qty(r.quantity)} ${r.unit}`, 'n'], ['Cost', r => money(r.amount, r.currency), 'n']], p.rows.slice(0, 8)))] : []));
        save.disabled = !p.total;
      } catch (e) { if (me === run) result.replaceChildren(h('p.error', { role: 'alert' }, e.message)); }
    };
    [file, service, month].forEach(c => c.addEventListener('change', preview));
    save.addEventListener('click', act(async () => { const r = await send(1); close(); toast(`${r.saved} usage records saved`); reload(); }));
    return h('div.grid', {},
      h('div.wide', {}, field('Excel or CSV file', file, 'Needs a heading row with an item, plus a quantity, a cost, or both. Month, unit, currency and service columns are used if present. Daily rows are added up by month.')),
      field('Service', service), field('Month', month, 'Only if the file has no dates.'), result,
      h('div.foot.wide', {}, h('button', { type: 'button', onclick: close }, 'Cancel'), save));
  });
}
export async function usage(_a, query) {
  const [list, rows] = await Promise.all([api('GET', '/services'), api('GET', '/usage' + qs({ service: query.service, month: query.month && `${query.month}-01` }))]);
  const nav = patch => go('/usage' + qs({ ...query, ...patch }));
  const SRC = { manual: 'Entered', import: 'Imported', invoice: 'From invoice' };
  return [head('Usage', 'What each service actually used. Invoices are checked against these records.',
    h('a.btn', { href: '/api/export/usage', download: '' }, 'Export CSV'), can('usage') && h('button', { onclick: () => usageImport(list) }, 'Import usage'), can('usage') && h('button.primary', { onclick: () => usageForm(list) }, 'Add usage')),
  h('div.row', {}, select('service', serviceOptions(list, 'All services'), query.service, { 'aria-label': 'Service', onchange: e => nav({ service: e.target.value }) }), input('month', query.month, { type: 'month', 'aria-label': 'Month', onchange: e => nav({ month: e.target.value }) })),
  panel(null, table([
    ['Month', r => mon(r.month), 'nowrap'], ['Service', r => r.service], ['Item', r => r.item], ['Quantity', r => `${qty(r.quantity)} ${r.unit}`, 'n'], ['Cost', r => money(r.amount, r.currency), 'n'],
    ['Source', r => r.invoice_id ? h('a', { href: `#/invoices/${r.invoice_id}` }, SRC[r.source]) : SRC[r.source], 'nowrap'],
    ...(can('usage') ? [['', r => [h('button.link', { onclick: () => usageForm(list, r) }, 'Edit'), h('button.link.danger', { onclick: () => confirmBox('Delete this usage record?', `${r.item}, ${mon(r.month)}. Open invoices for ${r.service} will be checked again without it.`, 'Delete record', async () => { await api('DELETE', `/usage/${r.id}`); toast('Usage deleted'); reload(); }) }, 'Delete')], 'actions']] : []),
  ], rows, { empty: query.service || query.month ? 'No usage matches these filters.' : 'No usage recorded yet. Add it by hand or import a cost or usage export.' }))];
}

// ---------- Invoices
const MISSING = { service_id: 'service', invoice_number: 'invoice number', invoice_date: 'invoice date', period_start: 'billing period', currency: 'currency', total: 'total', lines: 'line items' };
function uploader() {
  const results = h('div'), rows = [];
  const file = h('input', { type: 'file', multiple: true, hidden: true, accept: '.pdf,.docx,.doc,.xlsx,.xls,.csv', onchange: () => { add([...file.files]); file.value = ''; } });
  const paint = () => results.replaceChildren(panel('Import results', table([
    ['File', r => r.id ? h('a', { href: `#/invoices/${r.id}` }, r.name) : r.name], ['Service', r => r.service ?? '–'], ['Total', r => money(r.total, r.currency), 'n'],
    ['Result', r => r.state === 'error' ? h('span.bad', {}, r.error) : r.state !== 'done' ? h('span.muted', {}, r.state === 'busy' ? 'Reading…' : 'Waiting') : [checkPill(r), r.missing.length > 0 && h('div.sub', {}, `Not found: ${r.missing.map(m => MISSING[m]).join(', ')}`)]],
  ], rows), !rows.some(r => ['busy', 'wait'].includes(r.state)) && h('button.link', { onclick: reload }, 'Done')));
  let busy = false;
  async function add(files) {
    rows.push(...files.map(f => ({ f, name: f.name, state: 'wait' })));
    if (rows.length) paint();
    if (busy) return;
    busy = true;
    for (let r; (r = rows.find(r => r.state === 'wait'));) {
      r.state = 'busy'; paint();
      try { Object.assign(r, await api('POST', '/invoices' + qs({ filename: r.name }), r.f), { state: 'done' }); }
      catch (e) { Object.assign(r, { state: 'error', error: e.message, id: e.data?.id }); }
      paint();
    }
    busy = false;
  }
  const drop = h('div.drop', {
    ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); },
  }, h('button.primary', { onclick: () => file.click() }, 'Import invoices'), h('p.muted', {}, 'Or drop files here. PDF (including scans), Word, Excel or CSV, up to 15 MB each.'), file);
  return h('div.stack', {}, drop, results);
}
/** Tick boxes for table rows, with one in the heading for all of them. */
function picker(rows, { all: allLabel, name, locked = () => null, onchange }) {
  const picked = new Set(), boxes = [], open = rows.filter(r => !locked(r));
  const tick = (label, props) => h('input', { type: 'checkbox', 'aria-label': label, ...props });
  const update = () => {
    all.checked = picked.size > 0 && picked.size === open.length;
    all.indeterminate = picked.size > 0 && !all.checked;
    onchange(picked.size);
  };
  const set = (b, r) => b.checked ? picked.add(r.id) : picked.delete(r.id);
  const all = tick(allLabel, { disabled: !open.length, onchange: () => { const on = all.checked; for (const [b, r] of boxes) { b.checked = on; set(b, r); } update(); } });
  const box = r => {
    if (locked(r)) return tick(name(r), { disabled: true, title: locked(r) });
    const b = tick(name(r), { onchange: () => { set(b, r); update(); } });
    boxes.push([b, r]);
    return b;
  };
  return { picked, column: [all, box, 'pick'] };
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const VERIFY_TEXT = 'Do this when you have checked the invoice yourself. Your name and the date are recorded. If the invoice is edited later, it has to be verified again.';
const seen = list => list.map(r => ({ id: r.id, revision: r.revision }));
const canVerify = r => r.status !== 'rejected' && r.check_status !== 'verified';
const canDelete = r => can('approve') && (r.status !== 'approved' || can('admin'));
const summary = list => h('div.pick-list.wide', {}, table([['Invoice', r => [h('div', {}, r.invoice_number ?? r.filename), r.problems && h('div.sub', {}, r.problems)]], ['Total', r => money(r.total, r.currency ?? undefined), 'n'], ['Check', checkPill], ['Status', statusPill]], list));
const noteField = (list, why) => {
  const bad = list.filter(r => r.check_status === 'discrepancy').length;
  return h('div.wide', {}, field(bad ? `${why} (${bad} of ${list.length})` : 'Note (optional)', h('textarea', { name: 'note' }), list.length > 1 && 'Saved with every invoice in this list.'));
};
/** Confirms an action on one or more invoices; done runs afterwards. */
const invoicesBox = (verb, past, list, send, done, danger, ...body) => {
  const what = `${verb} ${plural(list.length, 'invoice')}`;
  dialog(`${what}?`, close => form({ class: 'grid' }, async f => { await send(f); close(); toast(`${plural(list.length, 'invoice')} ${past}`); done(); }, body, foot(close, what, danger)));
};
const verifyBox = (list, done) => invoicesBox('Verify', 'verified', list, f => api('POST', '/invoices/verify', { items: seen(list), verified: true, note: f.note }), done, false,
  h('p.wide', {}, VERIFY_TEXT), summary(list), noteField(list, 'Why are they correct despite the discrepancies?'));
const approveBox = (list, done) => invoicesBox('Approve', 'approved', list, f => api('POST', '/invoices/approve', { items: seen(list), note: f.note }), done, false,
  summary(list), noteField(list, 'Why approve despite the discrepancies?'));
const deleteBox = (list, done) => invoicesBox('Delete', 'deleted', list, () => api('POST', '/invoices/delete', { items: seen(list) }), done, true,
  h('p.wide', {}, 'The files, their line items and any usage saved from them are removed. This cannot be undone.'), summary(list));

function invoicesPanel(rows, list, empty) {
  const on = can('invoices') && rows.length > 0;
  const status = h('span.muted', { 'aria-live': 'polite' });
  const approver = can('approve');
  const byId = new Map(rows.map(r => [r.id, r]));
  const chosen = test => [...pick.picked].map(id => byId.get(id)).filter(test);
  const pending = () => chosen(r => r.status === 'pending');
  const choice = select('assign', [['', 'Choose a service'], ...serviceOptions(list, '').slice(1), ['none', 'Not set']], '', { 'aria-label': 'Service to assign', onchange: () => update() });
  const update = () => {
    const n = pick.picked.size;
    const p = pending().length, u = chosen(canVerify).length, d = chosen(canDelete).length;
    status.textContent = n ? `${plural(n, 'invoice')} selected` : approver ? 'Tick invoices to verify, approve or delete them' : 'Tick invoices to assign a service';
    choice.disabled = !p;
    assign.disabled = !p || !choice.value;
    verify.disabled = !u; verify.textContent = u ? `Verify ${u}` : 'Verify';
    remove.disabled = !d; remove.textContent = d ? `Delete ${d}` : 'Delete';
    approve.disabled = !p; approve.textContent = p ? `Approve ${p}` : 'Approve';
  };
  const verify = h('button', { title: 'For invoices that are not verified or have a discrepancy', onclick: () => verifyBox(chosen(canVerify), reload) }, 'Verify');
  const approve = h('button.primary', { onclick: () => approveBox(pending(), reload) }, 'Approve');
  const remove = h('button.danger', { title: can('admin') ? null : 'Only an Admin can delete approved invoices', onclick: () => deleteBox(chosen(canDelete), reload) }, 'Delete');
  const assign = h('button', { title: 'For invoices that need review. Reopen approved ones first.', onclick: act(async () => {
    const r = await api('POST', '/invoices/service', { ids: pending().map(r => r.id), service_id: choice.value === 'none' ? null : Number(choice.value) });
    toast(choice.value === 'none' ? `Service cleared on ${plural(r.updated, 'invoice')}` : `${plural(r.updated, 'invoice')} assigned to ${choice.selectedOptions[0].text}`);
    reload();
  }) }, 'Assign service');
  const pick = picker(rows, { all: 'Select all invoices', name: r => `Select ${r.invoice_number ?? r.filename}`, onchange: update,
    locked: r => approver || r.status === 'pending' ? null : `${STATUS[r.status][1]} invoices can’t be changed. Open it and choose Reopen first.` });
  update();
  const body = table([
    ...(on ? [pick.column] : []),
    ['Invoice', r => [h('a', { href: `#/invoices/${r.id}` }, r.invoice_number ?? r.filename), r.invoice_number && h('div.sub', {}, r.filename)]], ['Service', r => r.service ?? h('span.muted', {}, 'Not set')],
    ['Month', r => mon(r.month), 'nowrap'], ['Due', r => day(r.due_date), 'nowrap'], ['Total', r => money(r.total, r.currency ?? undefined), 'n'], ['Check', checkPill], ['Status', statusPill],
  ], rows, { empty });
  return h('section.panel', {}, on && h('header', {}, status, h('div.row', {}, choice, assign, approver && [remove, verify, approve])), body);
}
export async function invoices(_a, query) {
  const [list, rows] = await Promise.all([api('GET', '/services'), api('GET', '/invoices' + qs(query))]);
  const nav = patch => go('/invoices' + qs({ ...query, ...patch }));
  return [head('Invoices', null, h('a.btn', { href: '/api/export/invoices', download: '' }, 'Export CSV')), can('invoices') && uploader(),
    h('div.row', {},
      select('service', serviceOptions(list, 'All services'), query.service, { 'aria-label': 'Service', onchange: e => nav({ service: e.target.value }) }),
      select('status', [['', 'Any status'], ['pending', 'Needs review'], ['approved', 'Approved'], ['unpaid', 'Approved, not paid'], ['rejected', 'Rejected']], query.status, { 'aria-label': 'Status', onchange: e => nav({ status: e.target.value }) }),
      select('check', [['', 'Any check result'], ...Object.entries(CHECK).map(([k, v]) => [k, v[1]])], query.check, { 'aria-label': 'Check result', onchange: e => nav({ check: e.target.value }) }),
      input('q', query.q, { type: 'search', placeholder: 'Number or file name', 'aria-label': 'Search invoices', onchange: e => nav({ q: e.target.value }) })),
    invoicesPanel(rows, list, Object.keys(query).length ? 'No invoices match these filters.' : 'No invoices yet.')];
}

const RESULT = { match: ['good', 'Match'], mismatch: ['bad', 'Differs'], not_recorded: ['bad', 'No usage recorded'], not_billed: ['warn', 'Not billed'], credit: ['none', 'Credit'], not_comparable: ['none', 'Can’t compare'] };
export async function invoice([id], query) {
  const [i, list] = await Promise.all([api('GET', `/invoices/${id}`), api('GET', '/services')]);
  const v = i.verification, cur = i.currency ?? undefined, open = i.status === 'pending';
  const post = (path, body, msg) => async () => { await api('POST', `/invoices/${id}${path}`, body); toast(msg); reload(); };
  const decide = decision => dialog(decision === 'approved' ? 'Approve invoice' : 'Reject invoice', close => form({ class: 'grid' }, async f => { await post('/decision', { decision, note: f.note, revision: i.revision }, decision === 'approved' ? 'Invoice approved' : 'Invoice rejected')(); close(); },
    h('div.wide', {}, field(decision === 'approved' && i.check_status !== 'discrepancy' ? 'Note (optional)' : decision === 'approved' ? 'Why approve despite the discrepancies?' : 'Why is it rejected?', h('textarea', { name: 'note' }))), foot(close, decision === 'approved' ? 'Approve invoice' : 'Reject invoice', decision !== 'approved')));
  const self = [{ ...i, problems: (v.checks ?? []).filter(c => c.status === 'fail').map(c => c.detail).join(' ') }];
  const unverify = async () => { await api('POST', '/invoices/verify', { items: seen(self), verified: false }); toast('Verification removed'); reload(); };
  const pay = () => dialog('Mark as paid', close => form({ class: 'grid' }, async f => { if (!f.paid_on) throw new Error('Enter the payment date.'); await post('/paid', f, 'Invoice marked paid')(); close(); }, field('Paid on', input('paid_on', today(), { type: 'date' })), foot(close, 'Mark as paid')));

  if (query.edit && open && can('invoices')) return editInvoice(i, list);
  const missing = i.extraction.missing ?? [];
  const fact = (k, val) => h('div', {}, h('div.muted.small', {}, k), h('div', {}, val));
  return [
    head(i.invoice_number ? `Invoice ${i.invoice_number}` : i.filename, i.service ?? 'No service set', statusPill(i),
      h('a.btn', { href: `/api/invoices/${id}/file`, download: '' }, 'Download file'),
      open && can('invoices') && h('button', { onclick: () => go(`/invoices/${id}?edit=1`) }, 'Edit details'),
      can('approve') && canVerify(i) && h('button', { onclick: () => verifyBox(self, reload) }, 'Verify'),
      open && can('approve') && h('button.danger', { onclick: () => decide('rejected') }, 'Reject'),
      open && can('approve') && h('button.primary', { onclick: () => decide('approved') }, 'Approve'),
      !open && can('approve') && h('button', { onclick: act(post('/decision', { decision: 'pending', note: '' }, 'Invoice reopened')) }, 'Reopen'),
      i.status === 'approved' && can('approve') && (i.paid_on ? h('button', { onclick: act(post('/paid', { paid_on: null }, 'Payment removed')) }, 'Mark as not paid') : h('button.primary', { onclick: pay }, 'Mark as paid'))),
    open && (missing.length > 0 || i.extraction.ocr) && h('div.note', {},
      i.extraction.ocr && h('div', {}, 'This is a scanned document. Compare the amounts with the original, as text recognition can misread digits.'),
      missing.length > 0 && h('div', {}, `Not found in the file: ${missing.map(m => MISSING[m]).join(', ')}. Use Edit details to fill in what is missing.`)),
    i.reviewed_at && h('p.muted', {}, `${STATUS[i.status][1]} by ${i.reviewed_by ?? 'a former user'} on ${when(i.reviewed_at)}${i.review_note ? `: ${i.review_note}` : '.'}${i.paid_on ? ` Paid on ${day(i.paid_on)}.` : ''}`),
    i.verified_at && h('p.muted', {}, `Verified by hand by ${i.verified_by ?? 'a former user'} on ${when(i.verified_at)}${i.verified_note ? `: ${i.verified_note}` : '.'} `, can('approve') && i.status !== 'rejected' && h('button.link', { onclick: act(unverify) }, 'Remove verification')),
    h('div.cols', {},
      h('div.stack', {},
        panel('Details', h('div.pad.grid', {}, fact('Invoice date', day(i.invoice_date)), fact('Due', day(i.due_date)), fact('Billing period', i.period_start ? `${day(i.period_start)} to ${day(i.period_end)}` : '–'), fact('Before tax', money(i.net, cur)), fact('Tax', money(i.tax, cur)), fact('Total', h('b', {}, money(i.total, cur))), fact('Imported', `${when(i.created_at)}${i.uploaded_by ? ` by ${i.uploaded_by}` : ''}`))),
        v.comparison?.length > 0 && panel('Billed against recorded usage', table([
          ['Item', r => [h('div', {}, r.item), r.recorded_item && r.recorded_item.toLowerCase() !== r.item.toLowerCase() && h('div.sub', {}, `Recorded as ${r.recorded_item}`)]],
          ['Billed', r => qty(r.billed_qty), 'n'], ['Used', r => qty(r.recorded_qty), 'n'], ['Billed cost', r => money(r.billed_amount), 'n'], ['Recorded cost', r => money(r.recorded_amount), 'n'], ['Result', r => pill(...RESULT[r.result])],
        ], v.comparison, { rowClass: r => ['mismatch', 'not_recorded'].includes(r.result) ? 'flag' : '' })),
        linesPanel(i, open && can('invoices'),
          can('usage') && i.lines.length > 0 && !i.usage_saved && h('button.link.small', { onclick: () => confirmBox('Save these lines as usage?', 'Use this when the service has no usage report of its own. These records show on the Usage page, but are not used to verify invoices.', 'Save as usage', async () => { const r = await api('POST', `/invoices/${id}/usage`); toast(`${r.saved} saved${r.skipped ? `, ${r.skipped} already recorded` : ''}`); reload(); }) }, 'Save as usage'))),
      panel('Checks', h('ul.checks', {}, (v.checks ?? []).map(c => { const k = { pass: 'good', fail: 'bad', warn: 'warn', skip: 'none' }[c.status]; return h('li', {}, h(k === 'none' ? 'span.muted' : `span.${k}`, { title: { pass: 'Passed', fail: 'Failed', warn: 'Warning', skip: 'Not checked' }[c.status] }, icon(k)), h('div', {}, h('b', {}, c.label), h('span.muted', {}, c.detail))); })), h('div', {}, checkPill(i)))),
    canDelete(i) && h('div', {}, h('button.link.danger', { onclick: () => deleteBox(self, () => go('/invoices')) }, 'Delete invoice')),
  ];
}
function linesPanel(i, selectable, extra) {
  const { picked, column } = picker(i.lines, { all: 'Select all items', name: r => `Select ${r.description}`, onchange: n => {
    del.disabled = !n;
    del.textContent = n ? `Delete ${count()}` : 'Delete selected';
  } });
  const count = () => plural(picked.size, 'item');
  const del = h('button.danger', { disabled: true, onclick: () => confirmBox(`Delete ${count()}?`, 'The invoice is checked again without them. Its subtotal and total stay as they are; use Edit details if those should change too. This cannot be undone, but the original file is kept.', `Delete ${count()}`, async () => {
    const r = await api('POST', `/invoices/${i.id}/lines/delete`, { ids: [...picked] });
    toast(`${plural(r.deleted, 'item')} deleted`); reload();
  }) }, 'Delete selected');
  const on = selectable && i.lines.length > 0;
  return panel('Line items', table([...(on ? [column] : []), ['Description', r => r.description], ['Quantity', r => `${qty(r.quantity)} ${r.unit}`, 'n'], ['Unit price', r => qty(r.unit_price), 'n'], ['Amount', r => money(r.amount), 'n']], i.lines, { empty: 'This invoice has no line items.' }), h('div.row', {}, extra, on && del));
}
function editInvoice(i, list) {
  const body = h('tbody');
  const cell = (name, val, n) => h(n ? 'td.n' : 'td', {}, h('input', { 'data-k': name, value: val ?? '', 'aria-label': name.replace('_', ' '), ...(n ? { inputmode: 'decimal' } : {}) }));
  const addLine = (l = {}) => { const tr = h('tr', {}, cell('description', l.description), cell('quantity', l.quantity, 1), cell('unit', l.unit), cell('unit_price', l.unit_price, 1), cell('amount', l.amount, 1), h('td', {}, h('button.link', { type: 'button', onclick: () => tr.remove() }, 'Remove'))); body.append(tr); return tr; };
  i.lines.forEach(addLine);
  const back = `/invoices/${i.id}`;
  return [head('Edit invoice', i.filename, h('a.btn', { href: `/api/invoices/${i.id}/file`, download: '' }, 'Download file')),
    form({ class: 'stack' }, async v => {
      const lines = [...body.rows].map(tr => Object.fromEntries([...tr.querySelectorAll('input')].map(x => [x.dataset.k, x.value.trim()])))
        .filter(l => Object.values(l).some(Boolean));
      if (lines.some(l => !l.amount)) throw new Error('Enter an amount for every line, or remove the line.');
      await api('PUT', `/invoices/${i.id}`, { ...v, lines });
      toast('Invoice saved and checked again'); go(back);
    },
    panel('Details', h('div.pad.grid', {},
      field('Service', select('service_id', serviceOptions(list, 'Not set'), i.service_id)), field('Invoice number', input('invoice_number', i.invoice_number)), field('Invoice date', input('invoice_date', i.invoice_date, { type: 'date' })), field('Due date', input('due_date', i.due_date, { type: 'date' })),
      field('Period from', input('period_start', i.period_start, { type: 'date' })), field('Period to', input('period_end', i.period_end, { type: 'date' })), currencyFields('', 'currency', 'Currency', i.currency, 'Amounts are not converted.', 'Optional. Fills in the currency.'),
      field('Subtotal, before tax', input('subtotal', i.subtotal, { inputmode: 'decimal' })), field('Tax', input('tax', i.tax, { inputmode: 'decimal' })), field('Total', input('total', i.total, { inputmode: 'decimal' })))),
    panel('Line items', h('div.pad', {}, h('div.scroll', {}, h('table.edit-lines', {}, h('thead', {}, h('tr', {}, ['Description', 'Quantity', 'Unit', 'Unit price', 'Amount', ''].map(t => h('th', {}, t)))), body)), h('p', {}, h('button.link', { type: 'button', onclick: () => addLine().querySelector('input').focus() }, 'Add line')))),
    h('div.foot', {}, h('button', { type: 'button', onclick: () => go(back) }, 'Cancel'), h('button.primary', {}, 'Save invoice')))];
}

// ---------- Users
const linkResult = (r, name) => {
  if (r.emailed) return toast(`Email sent to ${name}`);
  dialog('Send this link yourself', close => h('div.stack', {}, h('p', {}, r.error ? `The email could not be sent: ${r.error}` : 'Email is not set up yet, so nothing was sent.'), field(`Link for ${name} to choose a password`, h('input', { value: r.url, readonly: '', onfocus: e => e.target.select() }), 'It works once. Anyone with the link can use it, so send it privately.'),
    h('div.foot', {}, h('button', { onclick: close }, 'Close'), h('button.primary', { onclick: act(async () => { await navigator.clipboard.writeText(r.url); toast('Link copied'); }) }, 'Copy link'))));
};
function userForm(roles, u = { role: 'viewer', active: true }) {
  dialog(u.id ? `Edit ${u.name}` : 'Add user', close => form({ class: 'grid' }, async v => {
    const r = await api(u.id ? 'PUT' : 'POST', u.id ? `/users/${u.id}` : '/users', { active: true, ...v });
    close(); await reload(); if (u.id) toast('User saved'); else linkResult(r, v.name);
  }, field('Name', input('name', u.name)), field('Email', input('email', u.email, { type: 'email' })),
  h('div.wide', {}, field('Role', select('role', roles.map(r => [r.key, `${r.label}: ${r.about}`]), u.role))), u.id && h('div.wide', {}, check('active', 'Can sign in', u.active)), foot(close, u.id ? 'Save user' : 'Add user')));
}
export async function users() {
  const { users: list, roles } = await api('GET', '/users');
  const label = Object.fromEntries(roles.map(r => [r.key, r.label]));
  return [head('Users', null, h('button.primary', { onclick: () => userForm(roles) }, 'Add user')),
    panel(null, table([['Name', r => [h('div', {}, r.name), h('div.sub', {}, r.email)]], ['Role', r => label[r.role]], ['Last sign-in', r => when(r.last_login), 'nowrap'], ['State', r => !r.active ? pill('none', 'Turned off') : r.invited ? pill('warn', 'Invited') : pill('good', 'Active')],
      ['', r => [h('button.link', { onclick: () => userForm(roles, r) }, 'Edit'), r.active && h('button.link', { onclick: act(async () => linkResult(await api('POST', `/users/${r.id}/reset`), r.name)) }, r.invited ? 'Resend invitation' : 'Reset password')], 'actions']], list, { rowClass: r => r.active ? '' : 'off' })),
    panel('What each role can do', table([['Role', r => r.label], ['Access', r => r.about]], roles))];
}

// ---------- Settings
export async function settings(_a, query) {
  const s = await api('GET', '/settings'), tab = query.tab ?? 'branding', b = s.branding, m = s.smtp, g = s.general;
  const tabs = h('div.row', {}, [['branding', 'Branding'], ['email', 'Email (SMTP)'], ['general', 'Checks and alerts']].map(([k, t]) => h(k === tab ? 'button.primary' : 'button', { onclick: () => go(`/settings?tab=${k}`), 'aria-pressed': String(k === tab) }, t)));
  const branded = msg => { toast(msg); window.dispatchEvent(new Event('branding')); };
  const file = h('input', { type: 'file', accept: '.png,.jpg,.jpeg,.webp', hidden: true, onchange: act(async () => { if (file.files[0]) { await api('PUT', '/settings/logo', file.files[0]); branded('Logo saved'); } }) });
  const views = {
    branding: () => [panel('Logo', h('div.pad.row', {}, b.logo ? h('img', { src: `/api/branding/logo?v=${b.logo}`, alt: 'Current logo', height: 44 }) : h('span.muted', {}, 'No logo yet.'), h('button', { onclick: () => file.click() }, b.logo ? 'Replace logo' : 'Upload logo'), b.logo > 0 && h('button.danger', { onclick: act(async () => { await api('DELETE', '/settings/logo'); branded('Logo removed'); }) }, 'Remove'), h('span.muted.small', {}, 'PNG, JPEG or WebP, up to 1 MB.'), file)),
      panel('Name and color', form({ class: 'pad grid' }, async v => { await api('PUT', '/settings/branding', v); branded('Branding saved'); }, field('App name', input('appName', b.appName)), field('Company', input('company', b.company), 'Shown at the top of emails.'), field('Sign-in message', input('tagline', b.tagline)), field('Brand color', input('color', b.color, { type: 'color' })), h('div.foot.wide', {}, h('button.primary', {}, 'Save branding'))))],
    email: () => [panel('Mail server', form({ class: 'pad grid' }, async v => { await api('PUT', '/settings/smtp', v); toast('Email settings saved'); reload(); },
      field('Server', input('host', m.host, { placeholder: 'smtp.example.com' }), 'Leave empty to turn email off.'), field('Port', input('port', m.port, { inputmode: 'numeric' })),
      field('Security', select('security', [['starttls', 'STARTTLS (usually port 587)'], ['tls', 'TLS (usually port 465)'], ['none', 'None (not encrypted)']], m.security)), field('Username', input('user', m.user, { autocomplete: 'off' })),
      field('Password', input('password', '', { type: 'password', autocomplete: 'new-password', placeholder: m.hasPassword ? 'Saved' : '' }), m.hasPassword ? 'Leave empty to keep the saved password.' : 'Stored encrypted.'),
      field('From name', input('fromName', m.fromName)), field('From address', input('fromEmail', m.fromEmail, { type: 'email' })), m.hasPassword && h('div.wide', {}, check('clearPassword', 'Remove the saved password', false)), h('div.foot.wide', {}, h('button.primary', {}, 'Save email settings')))),
      m.host && panel('Send a test email', form({ class: 'pad grid' }, async v => { await api('POST', '/settings/smtp/test', v); toast('Test email sent'); }, field('To', input('to', '', { type: 'email' })), h('div.foot.wide', {}, h('button', {}, 'Send test email'))))],
    general: () => [form({ class: 'stack' }, async v => { await api('PUT', '/settings/general', { ...v, recipients: v.recipients.split(',').map(x => x.trim()).filter(Boolean) }); toast('Settings saved'); },
      panel('Reading and checking invoices', h('div.pad.grid', {}, currencyFields(g.country, 'baseCurrency', 'Main currency', g.baseCurrency, 'Assumed when an invoice only shows “$”, unless its service has a country.'), field('Dates like 03/04/2026', select('dateOrder', [['DMY', 'Day first: 3 April'], ['MDY', 'Month first: March 4']], g.dateOrder)), field('Allowed difference, %', input('tolerancePct', g.tolerancePct, { inputmode: 'decimal' }), 'Billed and recorded usage within this range counts as a match.'))),
      panel('Email alerts', h('div.pad.grid', {}, h('div.wide', {}, field('Send alerts to', input('recipients', g.recipients.join(', ')), m.host ? 'Separate addresses with commas.' : 'Separate addresses with commas. Alerts start once email is set up.')), h('div.wide.stack', { style: { gap: '10px' } }, check('notifyDiscrepancy', 'An imported invoice has a discrepancy', g.notifyDiscrepancy), check('notifyBudget', 'A service goes over its monthly budget', g.notifyBudget), check('notifyRenewal', 'A service is about to renew', g.notifyRenewal)), field('Days before a renewal', input('renewalDays', g.renewalDays, { inputmode: 'numeric' })))),
      h('div.foot', {}, h('button.primary', {}, 'Save settings')))],
  };
  return [head('Settings'), tabs, ...(views[tab] ?? views.branding)()];
}

export async function activity(_a, query) {
  const rows = await api('GET', '/audit' + qs(query));
  return [head('Activity log', 'Sign-ins, changes and approvals, newest first.'), panel(null, table([['When', r => when(r.at), 'nowrap'], ['Who', r => r.actor], ['Action', r => r.action], ['Item', r => r.target || '–'], ['Detail', r => r.detail || '–']], rows)),
    rows.length === 100 && h('div', {}, h('button', { onclick: () => go(`/activity?before=${rows.at(-1).id}`) }, 'Older entries'))];
}

export function passwordForm(done) {
  return form({ class: 'stack' }, async (v, f) => {
    if (v.password !== v.again) throw new Error('The new passwords do not match.');
    await api('POST', '/change-password', { current: v.current, password: v.password });
    f.reset(); done();
  }, field('Current password', input('current', '', { type: 'password', autocomplete: 'current-password' })), field('New password', input('password', '', { type: 'password', autocomplete: 'new-password' }), 'At least 10 characters.'), field('New password again', input('again', '', { type: 'password', autocomplete: 'new-password' })), h('button.primary', {}, 'Change password'));
}
export async function account() {
  return [head('Your account', `${session.user.name}, ${session.user.email}`), h('div', { style: { maxWidth: '420px' } }, panel('Change password', h('div.pad', {}, passwordForm(() => toast('Password changed. Other devices are signed out.')))))];
}
