// Turns a file into rows of cells: { t: text, a: start, b: end }.
// For PDFs a/b are character positions on the page; for tables, column indexes.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';

const run = promisify(execFile);
const OPTS = { timeout: 60_000, maxBuffer: 20 * 1024 * 1024 };
const MAX_ROWS = 20_000;
export class ImportError extends Error {}

export function detectKind(buf, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (buf.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    if (buf.includes('word/')) return 'docx';
    if (buf.includes('xl/')) return 'xlsx';
  }
  if (buf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    if (ext === '.doc') return 'doc';
    if (ext === '.xls') return 'xls';
  }
  if (ext === '.csv' && !buf.subarray(0, 4096).includes(0)) return 'csv';
  return null;
}
export const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', csv: 'text/csv',
};

// A small .docx or .xlsx can unpack to gigabytes. Unpack each entry with a hard
// limit first, since the sizes a file declares can't be trusted.
const MAX_UNPACKED = 200 * 1024 * 1024;
export function checkZip(buf, max = MAX_UNPACKED) {
  const bad = () => new ImportError('This file could not be read. It may be damaged or password-protected.');
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > buf.length) throw bad();
  let at = buf.readUInt32LE(end + 16), left = max;
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw bad();
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), local = buf.readUInt32LE(at + 42);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw bad();
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (from + size > buf.length || ![0, 8].includes(method)) throw bad();
    if (method === 0) left -= size;
    else if (size) try { left -= inflateRawSync(buf.subarray(from, from + size), { maxOutputLength: Math.max(left, 1) }).length; }
    catch (e) { if (e.code === 'ERR_BUFFER_TOO_LARGE') left = -1; else throw bad(); }
    if (left < 0) throw new ImportError('This file is too large once unpacked.');
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
}

export function textToRows(text) {
  return text.split(/\r?\n|\f/).slice(0, MAX_ROWS).map(line => {
    const cells = [];
    for (const m of line.slice(0, 2000).matchAll(/\S+(?: \S+)*/g)) cells.push({ t: m[0], a: m.index, b: m.index + m[0].length });
    return cells;
  });
}
const tableRow = cells => cells.map((t, i) => ({ t: String(t ?? '').replace(/\s+/g, ' ').trim(), a: i, b: i + 1 })).filter(c => c.t);

// OCR words come with pixel boxes. Words closer than about one letter height
// belong to the same cell; positions are scaled to roughly one unit per letter.
function tsvToRows(tsv) {
  const lines = new Map();
  for (const l of tsv.split('\n').slice(1)) {
    const f = l.split('\t');
    if (f[0] !== '5' || !/[^\s|_]/.test(f[11] ?? '')) continue;
    const key = f.slice(1, 5).join();
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push({ t: f[11].trim().replace(/^\||\|$/g, ''), x: +f[6], w: +f[8], h: +f[9] });
  }
  return [...lines.values()].map(words => {
    const height = words.map(w => w.h).sort((a, b) => a - b)[words.length >> 1];
    const cells = [];
    for (const w of words) {
      const last = cells.at(-1);
      if (last && w.x - last.end < height * 0.9) { last.t += ` ${w.t}`; last.end = w.x + w.w; }
      else cells.push({ t: w.t, x: w.x, end: w.x + w.w });
    }
    return cells.map(c => ({ t: c.t, a: c.x / 14, b: c.end / 14 }));
  });
}

async function readPdf(buf) {
  const dir = await mkdtemp(path.join(tmpdir(), 'inv-'));
  try {
    const file = path.join(dir, 'in.pdf');
    await writeFile(file, buf);
    let text;
    try {
      text = (await run('pdftotext', ['-layout', '-enc', 'UTF-8', '-l', '50', file, '-'], OPTS)).stdout;
    } catch (e) {
      if (/password/i.test(e.stderr ?? '')) throw new ImportError('This PDF is password-protected. Remove the password and import it again.');
      throw new ImportError('This PDF could not be read. It may be damaged.');
    }
    if (text.replace(/\s/g, '').length >= 40) return { rows: textToRows(text), positional: true, ocr: false };

    // No text layer: a scan. Rasterise and OCR the first 8 pages.
    await run('pdftoppm', ['-gray', '-scale-to', '2600', '-l', '8', '-png', file, path.join(dir, 'p')], OPTS);
    const pages = (await readdir(dir)).filter(f => f.endsWith('.png')).sort();
    const rows = [];
    for (const p of pages) {
      const { stdout } = await run('tesseract', [path.join(dir, p), '-', '--psm', '6', 'tsv'], { ...OPTS, env: { ...process.env, OMP_THREAD_LIMIT: '2' } });
      rows.push(...tsvToRows(stdout), []);
    }
    if (rows.flat().map(c => c.t).join('').length < 20) throw new ImportError('No readable text was found in this PDF, even with OCR.');
    return { rows, positional: true, ocr: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function sheetRows(buf, kind) {
  const wb = kind === 'csv'
    ? XLSX.read(new TextDecoder().decode(buf), { type: 'string', raw: true })
    : XLSX.read(buf, { type: 'buffer', cellNF: true, sheetRows: MAX_ROWS });
  const rows = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws['!ref']) continue;
    const r = XLSX.utils.decode_range(ws['!ref']);
    r.e.c = Math.min(r.e.c, 200);
    for (let y = r.s.r; y <= Math.min(r.e.r, MAX_ROWS) && rows.length < MAX_ROWS; y++) {
      const row = [];
      for (let x = r.s.c; x <= r.e.c; x++) {
        const c = ws[XLSX.utils.encode_cell({ r: y, c: x })];
        if (!c || c.v == null) { row.push(''); continue; }
        if (c.t === 'n' && c.z && XLSX.SSF.is_date(c.z)) {
          const d = XLSX.SSF.parse_date_code(c.v);
          row.push(d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : '');
        } else if (c.t === 'n') {
          // Raw value avoids display rounding; keep the symbol so currency can be read.
          const sym = /[€£₹$]/.exec(c.w ?? '')?.[0] ?? '';
          row.push(sym + (Math.abs(c.v) < 1e15 ? Number(c.v.toFixed(8)).toString() : c.v));
        } else row.push(c.t === 'e' ? '' : c.v);
      }
      rows.push(row);
    }
    rows.push([]);
  }
  return rows;
}

const decode = s => s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
function htmlRows(html) {
  const rows = [];
  // Table rows become cell rows; other blocks become text split on wide gaps.
  for (const m of html.matchAll(/<tr>(.*?)<\/tr>|<(p|h[1-6]|li)>(.*?)<\/\2>|<\/table>/gs)) {
    if (m[1] !== undefined) rows.push(tableRow([...m[1].matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(c => decode(c[1]))));
    else if (m[3] !== undefined) for (const part of m[3].split(/<br\s*\/?>/)) rows.push(tableRow(decode(part).split(/\t|\s{2,}/)));
    else rows.push([]);
  }
  return rows;
}

export async function readRaw(buf, kind) {
  if (!['csv', 'xls', 'xlsx'].includes(kind)) throw new ImportError('Usage data must be an Excel or CSV file.');
  if (kind === 'xlsx') checkZip(buf);
  return sheetRows(buf, kind);
}
export async function readFile(buf, kind) {
  if (kind === 'pdf') return readPdf(buf);
  if (['docx', 'xlsx'].includes(kind)) checkZip(buf);
  if (kind === 'docx') {
    const { value } = await mammoth.convertToHtml({ buffer: buf }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) });
    return { rows: htmlRows(value), positional: false, ocr: false };
  }
  if (kind === 'doc') {
    const doc = await new WordExtractor().extract(buf);
    return { rows: doc.getBody().split(/\r?\n/).map(l => tableRow(l.split(/\t|\s{2,}/))), positional: false, ocr: false };
  }
  return { rows: sheetRows(buf, kind).map(tableRow), positional: false, ocr: false };
}
