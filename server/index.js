import express from 'express';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { pool, one, q, migrate } from './db.js';
import { api } from './api.js';
import { hashPassword, secure } from './auth.js';
import { dailyNotices } from './mail.js';

for (const k of ['DATABASE_URL', 'APP_SECRET']) if (!process.env[k]) { console.error(`${k} is not set. See .env.example.`); process.exit(1); }

await migrate();
if (!(await one('SELECT 1 FROM users LIMIT 1'))) {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password || password.length < 10) { console.error('Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 10 characters to create the first admin.'); process.exit(1); }
  await q(`INSERT INTO users (email, name, password_hash, role, must_change_password) VALUES (lower($1), 'Administrator', $2, 'admin', true)`, [email.trim(), await hashPassword(password)]);
  console.log('Created the first admin account.');
}

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.use(helmet({
  hsts: secure,
  contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'blob:'], objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] } },
}));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, api);
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { setHeaders: res => res.set('Cache-Control', 'no-cache') }));

app.use((err, _req, res, _next) => {
  if (res.headersSent) return res.end();
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'This file is too large. Invoices can be up to 15 MB and logos up to 1 MB.' });
  if (err.code === '23505') return res.status(409).json({ error: 'An entry with the same name, address or details already exists.' });
  if (err.code === '23503') return res.status(409).json({ error: 'This is linked to other records, such as invoices or usage. A service in use can be turned off instead of deleted.' });
  if (['22021', '22P05'].includes(err.code)) return res.status(400).json({ error: 'The text contains a character that cannot be saved.' });
  if (err.code === '22003') return res.status(400).json({ error: 'A number is too large.' });
  const status = err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server. Try again.' : err.message, ...err.extra });
});

const server = app.listen(process.env.PORT ?? 3000, () => console.log('Account Management is running.'));
const tick = () => dailyNotices().catch(e => console.error('Notices failed:', e.message));
setTimeout(tick, 30_000).unref();
setInterval(tick, 3600_000).unref();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => pool.end().then(() => process.exit(0))));
