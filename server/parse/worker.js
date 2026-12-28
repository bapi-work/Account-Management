import { parentPort, workerData as w } from 'node:worker_threads';
import { readFile, readRaw, ImportError } from './readers.js';
import { extractInvoice } from './extract.js';
import { extractUsage } from './usage.js';

try {
  const buf = Buffer.from(w.buf);
  const result = w.mode === 'usage'
    ? extractUsage(await readRaw(buf, w.kind), w.options)
    : extractInvoice(await readFile(buf, w.kind), w.options);
  parentPort.postMessage({ result });
} catch (e) {
  if (!(e instanceof ImportError)) console.error('Import failed:', e.message);
  parentPort.postMessage({ error: e instanceof ImportError ? e.message : 'This file could not be read. It may be damaged or password-protected.' });
}
