// Throughput of parallel lanes: the same 8 journeys (the perf.mjs login, cart and currency journey on the demo shop),
// run through 1, 2 and 4 lanes of one server over one MCP connection. Measures wall time, journeys per second and server
// memory. Usage: node bench/perf-lanes.mjs [--rounds=3] [--jobs=8] [--lanes=1,2,4] [--json=out.json] [--dist=dist/index.js]
// (--lanes=1,2,4,8 adds eight lanes: the whole browser session budget)
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { mkdtempSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start } from './demo-server.mjs';
import { RUNTIME } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const ROUNDS = Number(args.rounds || 3);
const JOBS = Number(args.jobs || 8);
const COUNTS = String(args.lanes || '1,2,4').split(',').map(Number);
const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;
const transport = new StdioClientTransport({
  command: RUNTIME.exe, args: RUNTIME.args(path.resolve(args.dist || 'dist/index.js')),
  env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-perf-lanes-')), FASTQA_VAR_password: 'secret123' },
});
const c = new Client({ name: 'perf-lanes', version: '0' });
await c.connect(transport);
const call = async (name, a) => (await c.callTool({ name, arguments: a })).content.map((x) => x.text ?? '').join('\n');

const journey = async (lane) => {
  await call('open', { url: base + '/login', fresh: true, lane });
  const r = await call('act', { lane, steps: [
    { do: 'fill', target: 'Email', value: 'john@example.com' },
    { do: 'fill', target: 'Password', value: '{{password}}' },
    { do: 'click', target: 'Log in' },
    { do: 'expect_text', value: 'Welcome back' },
    { do: 'check', target: 'css=#card-tshirt .tc' },
    { do: 'click', target: 'Add Blue T-shirt to cart' },
    { do: 'expect_text', value: 'Added to cart: Blue T-shirt' },
    { do: 'select', target: 'Currency', value: 'GBP' },
    { do: 'expect_value', target: 'Currency', value: 'GBP' },
  ] });
  if (!r.startsWith('PASSED')) throw new Error(r);
};
/** JOBS journeys spread over `lanes` lanes; each lane runs its share one after the other */
const run = async (lanes) => {
  const names = Array.from({ length: lanes }, (_, i) => `perf-${lanes}-${i}`);
  const t = performance.now();
  await Promise.all(names.map(async (lane, i) => { for (let k = i; k < JOBS; k += lanes) await journey(lane); }));
  const ms = performance.now() - t;
  await Promise.all(names.map((lane) => call('close', { lane })));
  return ms;
};
const rssKb = (pid) => {
  try {
    if (process.platform === 'win32') { const m = /"([\d.,\s ]+) K"/.exec(execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8' })); return m ? Number(m[1].replace(/[^\d]/g, '')) : null; }
    return Number(/VmRSS:\s+(\d+)/.exec(execSync(`cat /proc/${pid}/status`, { encoding: 'utf8' }))?.[1]) || null;
  } catch { return null; }
};

await run(2); // warm-up: browser start and first contexts
const results = Object.fromEntries(COUNTS.map((n) => [n, []]));
for (let r = 0; r < ROUNDS; r++) for (const n of COUNTS) results[n].push(await run(n)); // interleaved
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const out = {
  when: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`, jobs: JOBS, rounds: ROUNDS,
  lanes: Object.fromEntries(Object.entries(results).map(([n, xs]) => [n, { medianMs: +median(xs).toFixed(0), journeysPerSecond: +(JOBS / (median(xs) / 1000)).toFixed(2), raw: xs.map((x) => +x.toFixed(0)) }])),
  serverRssKbAfter: rssKb(transport.pid),
};
out.speedup = Object.fromEntries(COUNTS.filter((n) => n > 1 && out.lanes[1]).map((n) => [`lanes${n}`, +(out.lanes[1].medianMs / out.lanes[n].medianMs).toFixed(2)]));
console.log(JSON.stringify(out, null, 2));
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + '\n');
await call('close', {});
await c.close();
srv.close();
