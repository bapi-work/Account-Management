import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { q, one } from './db.js';

export const DEFAULTS = {
  branding: { appName: 'Account Management', company: '', color: '#1f5f8b', tagline: '', logo: 0 },
  smtp: { host: '', port: 587, security: 'starttls', user: '', password: '', fromName: '', fromEmail: '' },
  general: { country: null, baseCurrency: 'USD', dateOrder: 'DMY', tolerancePct: 1, renewalDays: 30, recipients: [], notifyDiscrepancy: true, notifyBudget: true, notifyRenewal: true },
};
export const getSetting = async key => ({ ...DEFAULTS[key], ...(await one('SELECT value FROM settings WHERE key = $1', [key]))?.value });
export const setSetting = (key, value) => q('INSERT INTO settings VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);

let key;
const secretKey = () => key ??= scryptSync(process.env.APP_SECRET, 'account-management-smtp', 32);
export function encrypt(text) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
export function decrypt(b64) {
  const b = Buffer.from(b64, 'base64'), d = createDecipheriv('aes-256-gcm', secretKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
