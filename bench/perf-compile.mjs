// FQA-54/55: first-time schema compilation vs warm validation, and the cost of resolving the documented response
// repeatedly for one record. CPU only. node bench/perf-compile.mjs [--dist=dist] [--ops=2500] [--json=out.json]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { genContract, requestPath, validBody, invalidBody } from './contract-gen.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const OPS = Number(args.ops || 2500);
const dist = path.resolve(args.dist || 'dist');
const { loadContracts } = await import(pathToFileURL(path.join(dist, 'contract', 'openapi.js')).href);
const dir = mkdtempSync(path.join(tmpdir(), 'fq-perf-compile-'));
writeFileSync(path.join(dir, 'c.json'), JSON.stringify(genContract({ ops: OPS, style: 'mixed' })));
const rec = (p) => ({ method: 'GET', path: p, origin: 'o', firstParty: true, status: 200, contentType: 'application/json' });
const t = (fn) => { const a = performance.now(); fn(); return performance.now() - a; };
const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const out = { node: process.version, dist, ops: OPS };

// a fresh process-level cache entry: a new basePath is a new contract instance with no compiled validator yet
const fresh = (i) => loadContracts([{ spec: 'c.json', basePath: `/b${i}` }], dir).checker;
// first compile of the first validator of an instance (creates its Ajv and registers the document)
const firsts = [];
for (let i = 0; i < 12; i++) { const c = fresh(i); const r = rec(`/b${i}${requestPath('mixed', 4)}`); firsts.push(t(() => c.checkBody(r, validBody(4)))); }
out.firstValidatorOfInstanceMs = +med(firsts.slice(2)).toFixed(2);
// later first compiles in a warm instance: 200 different operations
const c = fresh(100);
c.checkBody(rec(`/b100${requestPath('mixed', 0)}`), validBody(0));
const compiles = [];
for (let i = 1; i <= 200; i++) { const r = rec(`/b100${requestPath('mixed', i * 2)}`); compiles.push(t(() => c.checkBody(r, validBody(i)))); }
out.nextFirstCompileMs = +med(compiles).toFixed(3);
// warm validation of the same operations (new record each time: matching + resolution + validation)
const warm = [];
for (let round = 0; round < 5; round++) for (let i = 1; i <= 200; i++) { const r = rec(`/b100${requestPath('mixed', i * 2)}`); warm.push(t(() => c.checkBody(r, round % 2 ? invalidBody(i) : validBody(i)))); }
out.warmCheckBodyMs = +med(warm).toFixed(4);
// FQA-55: one record through the observer's sequence (status check, two body questions, body check) vs the body check alone
const seq = []; const single = [];
for (let k = 0; k < 20; k++) {
  const recs = Array.from({ length: 500 }, (_, i) => rec(`/b100${requestPath('mixed', (i % 200) * 2 + 2)}`));
  seq.push(t(() => { for (const r of recs) { c.checkResponse(r); c.wantsBody(r); c.wantsBody(r); c.checkBody(r, validBody(1)); } }) / 500 * 1000);
  const recs2 = Array.from({ length: 500 }, (_, i) => rec(`/b100${requestPath('mixed', (i % 200) * 2 + 2)}`));
  single.push(t(() => { for (const r of recs2) c.checkBody(r, validBody(1)); }) / 500 * 1000);
}
out.observerSequenceUs = +med(seq).toFixed(2);
out.checkBodyAloneUs = +med(single).toFixed(2);
console.log(JSON.stringify(out));
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + '\n');
