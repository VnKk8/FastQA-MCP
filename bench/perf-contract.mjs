// Contract engine benchmark: CPU and memory of loading, matching and validating OpenAPI contracts, apart from browser I/O.
// Usage:
//   node bench/perf-contract.mjs [--dist=dist] [--samples=30] [--warmup=5] [--cold=10] [--json=out.json]
//   node bench/perf-contract.mjs --baseline=<other checkout> [--rounds=3] ...   paired: baseline and candidate alternate
//   --only=memory,cold,lookup,checkbody   run some sections; --match=<text> only the cases whose name contains it
// Lookups are timed in batches (many requests per sample) and reported per request. Cold load = a cache miss in a warm
// process (the file's mtime is moved); warm load = a repeat open of an unchanged file. Memory runs first, in a process
// that has loaded nothing else, so its heap figures are differences from a clean start.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'yaml';
import { genContract, requestPath, validBody, invalidBody } from './contract-gen.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const SAMPLES = Number(args.samples || 30);
const WARMUP = Number(args.warmup || 5);
const COLD = Number(args.cold || 10);
const ONLY = args.only ? new Set(String(args.only).split(',')) : undefined;
const section = (s) => !ONLY || ONLY.has(s);
const picked = (name) => !args.match || name.includes(args.match);

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: q(0.5), p95: q(0.95), min: s[0], max: s[s.length - 1] };
};

async function worker() {
  const dist = path.resolve(args.dist || path.join(here, '..', 'dist'));
  const { loadContracts } = await import(pathToFileURL(path.join(dist, 'contract', 'openapi.js')).href);
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-perf-contract-'));
  const out = { node: process.version, dist, samples: {}, memory: {} };
  const record = (name, xs) => { out.samples[name] = xs; };
  const write = (name, doc, asYaml = false) => { writeFileSync(path.join(dir, name), asYaml ? yaml.stringify(doc) : JSON.stringify(doc)); return name; };
  let bump = 0;
  const touch = (name) => { const f = path.join(dir, name); const t = new Date(Date.UTC(2026, 0, 1) + ++bump * 1000); utimesSync(f, t, t); };
  const time = (fn) => { const a = performance.now(); fn(); return performance.now() - a; };
  const rec = (method, p, status = 200) => ({ method, path: p, origin: 'https://app.example.test', firstParty: true, status, contentType: 'application/json' });

  // ---- memory: one 2,500-operation contract with 400 compiled validators, 60 distinct configurations, open/close churn
  if (section('memory') && global.gc) {
    const heap = () => { global.gc(); global.gc(); return process.memoryUsage(); };
    const file = write('mem.json', genContract({ ops: 2500, style: 'mixed' }));
    const m0 = heap();
    let checker = loadContracts([{ spec: file }], dir).checker;
    const m1 = heap();
    out.memory.oneContractHeapMB = (m1.heapUsed - m0.heapUsed) / 2 ** 20;
    for (let i = 0; i < 400; i++) checker.checkBody(rec('GET', requestPath('mixed', i * 3, '/v1')), validBody(i));
    const m2 = heap();
    out.memory.validators400HeapMB = (m2.heapUsed - m1.heapUsed) / 2 ** 20;
    checker = undefined;
    // sessions that each configure the contract differently (another base path) and end
    for (let i = 0; i < 60; i++) loadContracts([{ spec: file, basePath: `/b${i}` }], dir);
    const m3 = heap();
    out.memory.after60ConfigsHeapMB = (m3.heapUsed - m0.heapUsed) / 2 ** 20;
    // 2,000 sessions opening the same configuration and checking a body: must not grow the heap
    for (let i = 0; i < 2000; i++) loadContracts([{ spec: file }], dir).checker.checkBody(rec('GET', requestPath('mixed', i % 50, '/v1')), validBody(i));
    const m4 = heap();
    out.memory.after2000OpensHeapMB = (m4.heapUsed - m0.heapUsed) / 2 ** 20;
    out.memory.rssMB = m4.rss / 2 ** 20;
  }

  // ---- cold load (cache miss) and warm load (cache hit)
  const coldCases = [
    ['cold.json.50', 50, 'mixed', false, false], ['cold.json.500', 500, 'mixed', false, false], ['cold.json.2500', 2500, 'mixed', false, false],
    ['cold.json.5000', 5000, 'mixed', false, false], ['cold.yaml.2500', 2500, 'mixed', false, true], ['cold.swagger.2500', 2500, 'mixed', true, false],
  ].filter(([name]) => section('cold') && picked(name));
  for (const [name, ops, style, swagger, asYaml] of coldCases) {
    const file = write(`${name}.${asYaml ? 'yaml' : 'json'}`, genContract({ ops, style, swagger }), asYaml);
    out.memory[`${name}.bytes`] = statSync(path.join(dir, file)).size;
    const xs = [];
    for (let i = 0; i < Math.max(2, Math.ceil(WARMUP / 2)) + COLD; i++) {
      touch(file);
      const t = time(() => { const r = loadContracts([{ spec: file }], dir); if (!r.checker || r.warnings.length) throw new Error(`${name}: ${r.warnings}`); });
      if (i >= Math.max(2, Math.ceil(WARMUP / 2))) xs.push(t);
    }
    record(name, xs);
    const ws = [];
    for (let i = 0; i < WARMUP + SAMPLES; i++) { const t = time(() => { for (let k = 0; k < 20; k++) loadContracts([{ spec: file }], dir); }) / 20; if (i >= WARMUP) ws.push(t); }
    record(name.replace('cold.', 'warm.'), ws);
  }

  // ---- lookup: 1,000 requests per sample (90% documented, 10% no match), new records every sample
  for (const ops of section('lookup') ? [50, 500, 2500, 5000] : []) {
    for (const style of ['literal', 'template', 'mixed']) {
      if (!picked(`lookup.${style}.${ops}`)) continue;
      const file = write(`lookup-${style}-${ops}.json`, genContract({ ops, style }));
      const { checker } = loadContracts([{ spec: file }], dir);
      const nPaths = Math.ceil(ops / 2);
      let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const plan = Array.from({ length: 1000 }, (_, k) => (k % 10 === 9 ? '/v1/api/unknown/' + k : requestPath(style, Math.floor(rnd() * nPaths), '/v1')));
      const lookup = []; const pipeline = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const recs = plan.map((p) => rec('GET', p));
        const t1 = time(() => { for (const r of recs) checker.checkResponse(r); }) / plan.length;
        // what the quality engine and the observer do for one response: status/media, two body questions, the body check
        const recs2 = plan.map((p) => rec('GET', p));
        const t2 = time(() => { for (const r of recs2) { checker.checkResponse(r); if (checker.wantsBody(r) && checker.wantsBody(r)) checker.checkBody(r, { id: 1 }); } }) / plan.length;
        if (i >= WARMUP) { lookup.push(t1 * 1000); pipeline.push(t2 * 1000); }
      }
      record(`lookup.${style}.${ops}.us`, lookup);
      record(`pipeline.${style}.${ops}.us`, pipeline);
    }
  }

  // ---- checkBody on a compiled schema, a new record each time: matching plus validation of a valid / an invalid body (µs)
  if (section('checkbody')) {
    const file = write('validate.json', genContract({ ops: 2500, style: 'mixed' }));
    const { checker } = loadContracts([{ spec: file }], dir);
    const r = rec('GET', requestPath('mixed', 10, '/v1'));
    checker.checkBody(r, validBody(10));
    for (const [name, body] of [['checkbody.valid.us', validBody(10)], ['checkbody.invalid.us', invalidBody(10)]]) {
      const xs = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) { const t = time(() => { for (let k = 0; k < 500; k++) checker.checkBody(rec('GET', r.path), body); }) / 500; if (i >= WARMUP) xs.push(t * 1000); }
      record(name, xs);
    }
  }
  process.stdout.write(JSON.stringify(out));
}

function runWorker(dist) {
  const a = ['--expose-gc', fileURLToPath(import.meta.url), '--worker', `--dist=${dist}`, `--samples=${SAMPLES}`, `--warmup=${WARMUP}`, `--cold=${COLD}`];
  if (args.only) a.push(`--only=${args.only}`);
  if (args.match) a.push(`--match=${args.match}`);
  return JSON.parse(execFileSync(process.execPath, a, { encoding: 'utf8', maxBuffer: 64 * 2 ** 20 }));
}

const fmt = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const unit = (name) => (name.endsWith('.us') ? 'µs' : 'ms');

async function main() {
  const candidate = path.resolve(args.dist || path.join(here, '..', 'dist'));
  if (!args.baseline) {
    const r = runWorker(candidate);
    console.log(`contract benchmark · node ${r.node} · ${SAMPLES} samples (+${WARMUP} warmup), cold ${COLD}`);
    for (const [k, xs] of Object.entries(r.samples)) { const s = stats(xs); console.log(`${k.padEnd(28)} median ${fmt(s.median)} ${unit(k)} · p95 ${fmt(s.p95)}`); }
    console.log('memory', JSON.stringify(r.memory));
    if (args.json) writeFileSync(args.json, JSON.stringify(r, null, 1));
    return;
  }
  const baseline = path.resolve(args.baseline, 'dist');
  const rounds = Number(args.rounds || 3);
  const runs = { baseline: [], candidate: [] };
  for (let i = 0; i < rounds; i++) {
    // alternate the order so neither side always runs on a warmer machine
    for (const side of i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) runs[side].push(runWorker(side === 'baseline' ? baseline : candidate));
    console.error(`round ${i + 1}/${rounds} done`);
  }
  const pool = (side, k) => runs[side].flatMap((r) => r.samples[k] ?? []);
  const rows = [];
  console.log(`paired contract benchmark · node ${runs.candidate[0].node} · ${rounds} rounds × ${SAMPLES} samples (+${WARMUP} warmup), cold ${COLD} per round`);
  console.log(`${'metric'.padEnd(28)} ${'baseline med/p95'.padStart(20)} ${'candidate med/p95'.padStart(20)}   Δ median   per-round medians baseline | candidate`);
  for (const k of Object.keys(runs.candidate[0].samples)) {
    const b = stats(pool('baseline', k)); const c = stats(pool('candidate', k));
    const per = (side) => runs[side].map((r) => fmt(stats(r.samples[k]).median)).join(' / ');
    const delta = ((c.median - b.median) / b.median) * 100;
    rows.push({ metric: k, unit: unit(k), baseline: b, candidate: c, deltaMedianPct: delta });
    console.log(`${k.padEnd(28)} ${`${fmt(b.median)} / ${fmt(b.p95)}`.padStart(20)} ${`${fmt(c.median)} / ${fmt(c.p95)}`.padStart(20)}   ${((delta >= 0 ? '+' : '') + delta.toFixed(1) + '%').padEnd(9)}  ${per('baseline')} | ${per('candidate')} ${unit(k)}`);
  }
  const mem = (side) => runs[side].map((r) => Object.fromEntries(Object.entries(r.memory).filter(([k]) => !k.endsWith('.bytes')).map(([k, v]) => [k, Math.round(v * 10) / 10])));
  if (Object.keys(mem('candidate')[0]).length) {
    console.log('memory baseline ', JSON.stringify(mem('baseline')));
    console.log('memory candidate', JSON.stringify(mem('candidate')));
  }
  if (args.json) writeFileSync(args.json, JSON.stringify({ rows, runs }, null, 1));
}

await (args.worker ? worker() : main());
