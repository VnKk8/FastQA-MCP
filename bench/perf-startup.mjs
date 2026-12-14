// Cold start: a fresh server process per sample, timed from spawn to MCP initialize, tools/list, the first open (browser
// launch included) and the first act, plus server RSS. Builds alternate sample by sample, so both see the same machine.
// Usage: node bench/perf-startup.mjs [--samples=10] [--dist=dist/index.js] [--compare=<other dist/index.js>,...] [--json=out.json]
//        [--contract=json|yaml]   configure the demo shop contract (JSON or YAML), with payload capture for its origin
//        [--think=ms]             wait this long after tools/list before the first open, as a model does before its first call
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'yaml';
import { start } from './demo-server.mjs';
import { RUNTIME } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const SAMPLES = Number(args.samples || 10);
const THINK = Number(args.think || 0);
const dists = [path.resolve(args.dist || 'dist/index.js'), ...String(args.compare || '').split(',').filter(Boolean).map((d) => path.resolve(d))];
const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;

const rssKb = (pid) => {
  try {
    if (process.platform === 'win32') { const m = /"([\d.,\s ]+) K"/.exec(execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8' })); return m ? Number(m[1].replace(/[^\d]/g, '')) : null; }
    return Number(/VmRSS:\s+(\d+)/.exec(execSync(`cat /proc/${pid}/status`, { encoding: 'utf8' }))?.[1]) || null;
  } catch { return null; }
};

function fastqaDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-startup-'));
  if (args.contract) {
    mkdirSync(path.join(dir, 'contracts'), { recursive: true });
    const spec = args.contract === 'yaml' ? 'contracts/shop.yaml' : 'contracts/shop.json';
    if (args.contract === 'yaml') writeFileSync(path.join(dir, spec), yaml.stringify(JSON.parse(readFileSync('bench/fixtures/openapi-shop.json', 'utf8'))));
    else copyFileSync('bench/fixtures/openapi-shop.json', path.join(dir, spec));
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ quality: { contracts: [{ spec }] }, capture: { payloads: 'json', allowedOrigins: [base] } }));
  }
  return dir;
}

async function sample(dist) {
  const t0 = performance.now();
  const transport = new StdioClientTransport({ command: RUNTIME.exe, args: RUNTIME.args(dist), env: { ...process.env, FASTQA_DIR: fastqaDir() }, stderr: 'ignore' });
  const c = new Client({ name: 'perf-startup', version: '0' });
  await c.connect(transport); // spawn + initialize
  const tInit = performance.now();
  await c.listTools();
  const tTools = performance.now();
  if (THINK) await new Promise((r) => setTimeout(r, THINK));
  await c.callTool({ name: 'open', arguments: { url: `${base}/orders?notify=off` } });
  const tOpen = performance.now();
  await c.callTool({ name: 'act', arguments: { steps: [{ do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }] } });
  const tAct = performance.now();
  const rss = rssKb(transport.pid);
  await c.close();
  return { initMs: tInit - t0, toolsMs: tTools - t0, firstOpenMs: tOpen - t0, firstActMs: tAct - t0, openOnlyMs: tOpen - tTools, actOnlyMs: tAct - tOpen, rssKb: rss };
}

const runs = dists.map(() => []);
for (let i = 0; i < SAMPLES + 1; i++) {
  for (const [k, d] of (i % 2 ? [...dists.entries()].reverse() : [...dists.entries()])) {
    const r = await sample(d);
    if (i > 0) runs[k].push(r); // the first round warms the disk cache and the browser binary, for every build
  }
}
const stat = (xs) => { const s = [...xs].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1) }; };
const out = { when: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`, samples: SAMPLES, thinkMs: THINK, contract: args.contract ?? 'none', builds: {} };
for (const [k, d] of dists.entries()) {
  const r = runs[k];
  out.builds[d] = Object.fromEntries(['initMs', 'toolsMs', 'firstOpenMs', 'firstActMs', 'openOnlyMs', 'actOnlyMs', 'rssKb'].map((m) => [m, stat(r.map((x) => x[m]).filter((v) => v !== null))]));
  out.builds[d].raw = r;
}
for (const [d, b] of Object.entries(out.builds)) console.log(d, JSON.stringify(Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'raw'))));
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + '\n');
srv.close();
process.exit(0);
