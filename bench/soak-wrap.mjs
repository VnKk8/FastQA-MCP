// Development only (the wrapper of bench/soak-mixed.mjs): runs the server named in FQ_DIST in this process. Every
// FQ_SAMPLE_S seconds it writes one JSON line to FQ_SAMPLES: the heap in use after a forced full collection, the size of
// the process, and what the process holds open (handles and timers, by kind). It adds nothing to the server and the
// server does not know it is there.
// What it measures: this one process, from inside. What it does not measure: the browser the server drives (the harness
// reads that from outside) or anything the server keeps that is not a handle or a timer.
// Command line (the harness starts it; do not run it by hand): FQ_DIST=dist/index.js FQ_SAMPLES=samples.jsonl node bench/soak-wrap.mjs
import fs from 'node:fs'; import v8 from 'node:v8'; import vm from 'node:vm'; import { pathToFileURL } from 'node:url';
v8.setFlagsFromString('--expose-gc'); const gc = vm.runInNewContext('gc');
const mb = (n) => +(n / 1048576).toFixed(2);
const t0 = Date.now();
const sample = (tag) => {
  try {
    gc(); gc(); const m = process.memoryUsage(); const kinds = {};
    for (const k of process.getActiveResourcesInfo()) kinds[k] = (kinds[k] ?? 0) + 1;
    // `at` is the wall clock, so the harness can place a sample in its own windows; `t` counts from the start of this process
    fs.appendFileSync(process.env.FQ_SAMPLES, JSON.stringify({ at: Date.now(), t: Math.round((Date.now() - t0) / 1000), tag, pid: process.pid, heapMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), arrayBuffersMb: mb(m.arrayBuffers), rssMb: mb(m.rss), resources: kinds, total: Object.values(kinds).reduce((a, b) => a + b, 0) }) + '\n');
  } catch { /* a sample that could not be written is no error of the server */ }
};
setInterval(() => sample('tick'), Number(process.env.FQ_SAMPLE_S || 30) * 1000).unref();
process.stdin.on('end', () => sample('end')); process.stdin.on('close', () => sample('end'));
await import(pathToFileURL(process.env.FQ_DIST).href);
