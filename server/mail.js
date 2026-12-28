import nodemailer from 'nodemailer';
import { q, audit } from './db.js';
import { getSetting, decrypt } from './settings.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const mailReady = async () => { const s = await getSetting('smtp'); return Boolean(s.host && s.fromEmail); };

/** content: { subject, paragraphs: [], action?: { label, url } } */
export async function sendMail(to, { subject, paragraphs, action }) {
  const [smtp, brand] = [await getSetting('smtp'), await getSetting('branding')];
  if (!smtp.host || !smtp.fromEmail) throw new Error('Email is not set up.');
  let pass = '';
  if (smtp.password) try { pass = decrypt(smtp.password); } catch { throw new Error('The saved SMTP password can no longer be read. Enter it again.'); }
  const transport = nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.security === 'tls', requireTLS: smtp.security === 'starttls', ignoreTLS: smtp.security === 'none',
    auth: smtp.user ? { user: smtp.user, pass } : undefined,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, disableFileAccess: true, disableUrlAccess: true,
  });
  const name = brand.company || brand.appName;
  const html = `<div style="font:15px/1.5 system-ui,Segoe UI,Arial,sans-serif;color:#191919;max-width:560px">
<p style="font-weight:600;border-bottom:3px solid ${esc(brand.color)};padding-bottom:8px">${esc(name)}</p>
${paragraphs.map(p => `<p>${esc(p)}</p>`).join('\n')}
${action ? `<p><a href="${esc(action.url)}" style="color:#191919;font-weight:600">${esc(action.label)}</a></p>` : ''}</div>`;
  const text = [...paragraphs, ...(action ? [`${action.label}: ${action.url}`] : [])].join('\n\n');
  await transport.sendMail({ from: { name: smtp.fromName || name, address: smtp.fromEmail }, to, subject, text, html });
}

// Background notifications: a failure is logged, never shown to whoever triggered it.
export async function notify(content) {
  const { recipients } = await getSetting('general');
  if (!recipients.length || !(await mailReady())) return false;
  try { await sendMail(recipients, content); return true; }
  catch (e) { await audit(null, 'Email failed', content.subject, e.message); return false; }
}

const appUrl = path => `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}/#${path}`;
export async function notifyDiscrepancy(inv, serviceName, verification) {
  if (!(await getSetting('general')).notifyDiscrepancy || verification.status !== 'discrepancy') return;
  await notify({
    subject: `Invoice ${inv.invoice_number ?? inv.filename} needs attention`,
    paragraphs: [`${serviceName ?? 'An invoice'}: ${inv.invoice_number ?? inv.filename} did not pass verification.`, ...verification.checks.filter(c => c.status === 'fail').map(c => `${c.label}: ${c.detail}`)],
    action: { label: 'Review the invoice', url: appUrl(`/invoices/${inv.id}`) },
  });
}

// Runs hourly; `notices` makes sure each event is emailed once.
export async function dailyNotices() {
  const g = await getSetting('general');
  const once = async (key, content) => {
    if ((await q('INSERT INTO notices (key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key', [key])).length && !(await notify(content)))
      await q('DELETE FROM notices WHERE key = $1', [key]); // try again next time
  };
  if (!g.recipients.length || !(await mailReady())) return;
  if (g.notifyRenewal) for (const s of await q('SELECT id, name, renewal_date FROM services WHERE active AND renewal_date BETWEEN current_date AND current_date + $1::int', [g.renewalDays]))
    await once(`renewal:${s.id}:${s.renewal_date}`, { subject: `${s.name} renews on ${s.renewal_date}`, paragraphs: [`${s.name} is due for renewal on ${s.renewal_date}.`], action: { label: 'Open services', url: appUrl('/services') } });
  if (g.notifyBudget) for (const b of await q(`SELECT s.id, s.name, s.currency, s.monthly_budget, i.month, sum(i.net) AS net FROM invoices i JOIN services s ON s.id = i.service_id
      WHERE i.status <> 'rejected' AND i.currency = s.currency AND s.monthly_budget > 0 AND i.month >= current_date - interval '3 months'
        AND (i.period_end IS NULL OR i.period_end < i.month + interval '1 month') GROUP BY s.id, i.month HAVING sum(i.net) > s.monthly_budget`))
    await once(`budget:${b.id}:${b.month}`, { subject: `${b.name} is over budget for ${b.month.slice(0, 7)}`, paragraphs: [`Invoices for ${b.month.slice(0, 7)} come to ${b.currency} ${b.net.toFixed(2)} before tax. The monthly budget is ${b.currency} ${b.monthly_budget.toFixed(2)}.`], action: { label: 'Open the dashboard', url: appUrl('/') } });
}
