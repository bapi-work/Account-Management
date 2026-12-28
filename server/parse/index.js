// Files are untrusted: parse them off the main thread with memory and time limits.
import { Worker } from 'node:worker_threads';

let active = 0;
const queue = [];
export async function parseInWorker(mode, buf, kind, options) {
  while (active >= 2) await new Promise(r => queue.push(r));
  active++;
  try {
    return await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: { mode, buf, kind, options }, resourceLimits: { maxOldGenerationSizeMb: 384 } });
      const fail = message => reject(Object.assign(new Error(message), { status: 422 }));
      const timer = setTimeout(() => { fail('Reading this file took too long. Try a smaller file.'); worker.terminate(); }, 240_000);
      worker.once('message', m => { m.error ? fail(m.error) : resolve(m.result); worker.terminate(); });
      worker.once('error', () => fail('This file is too complex to read.'));
      worker.once('exit', () => { clearTimeout(timer); fail('This file could not be read.'); });
    });
  } finally {
    active--;
    queue.shift()?.();
  }
}
