import pg from 'pg';
import { readFile } from 'node:fs/promises';

pg.types.setTypeParser(1700, Number);       // numeric
pg.types.setTypeParser(20, Number);         // bigint
pg.types.setTypeParser(1082, v => v);       // date stays YYYY-MM-DD

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
pool.on('error', e => console.error('Database connection lost:', e.message));

export const q = async (sql, params) => (await pool.query(sql, params)).rows;
export const one = async (sql, params) => (await q(sql, params))[0] ?? null;

export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn({ q: async (s, p) => (await c.query(s, p)).rows, one: async (s, p) => (await c.query(s, p)).rows[0] ?? null });
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

export async function migrate() {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
  if (!(await one('SELECT 1 FROM settings WHERE key = $1', ['seeded']))) {
    await tx(async db => {
      for (const [name, vendor, category, keywords] of [
        ['Amazon Web Services', 'Amazon Web Services', 'Cloud', ['aws', 'amazon web services', 'amazon elastic compute cloud']],
        ['Microsoft Azure', 'Microsoft', 'Cloud', ['azure', 'microsoft azure']],
        ['Microsoft 365', 'Microsoft', 'Software licences', ['microsoft 365', 'office 365', 'microsoft office', 'm365', 'exchange online']],
      ]) await db.q('INSERT INTO services (name, vendor, category, keywords) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [name, vendor, category, keywords]);
      await db.q(`INSERT INTO settings VALUES ('seeded', 'true')`);
    });
  }
}

export const audit = (user, action, target = '', detail = '') =>
  q('INSERT INTO audit_log (user_id, actor, action, target, detail) VALUES ($1,$2,$3,$4,$5)', [user?.id ?? null, user?.name ?? 'System', action, String(target), String(detail).slice(0, 1000)]);
