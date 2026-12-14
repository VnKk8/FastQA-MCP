// Long batches: one act with 10, 25 and 50 clicks on a page of 50 controls, each click changing the page and sending a
// request. Measures the act's wall time and the result size per batch length, so the cost per step can be compared
// between builds. Usage: node bench/perf-scale.mjs [--rounds=5] [--json=out.json] [--dist=dist/index.js]
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RUNTIME } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const ROUNDS = Number(args.rounds || 5);
const N = 50;
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scale</title></head><body><h1>Items</h1>
<ul>${Array.from({ length: N }, (_, i) => `<li><span>Item ${i}</span> <button type="button" data-i="${i}">Mark ${i}</button></li>`).join('')}</ul>
<p role="status" id="st"></p>
<script>document.addEventListener('click', async (e) => { const i = e.target.dataset?.i; if (i === undefined) return;
await fetch('/api/mark?i=' + i, { method: 'POST', body: '{}' }); document.getElementById('st').textContent = 'Marked ' + i; e.target.textContent = 'Marked ' + i; });</script></body></html>`;
const srv = http.createServer((req, res) => {
  if (req.url.startsWith('/api/mark')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(page);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const transport = new StdioClientTransport({ command: RUNTIME.exe, args: RUNTIME.args(path.resolve(args.dist || 'dist/index.js')), env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-perf-scale-')) } });
const c = new Client({ name: 'perf-scale', version: '0' });
await c.connect(transport);
const call = async (name, a) => (await c.callTool({ name, arguments: a })).content.map((x) => x.text ?? '').join('\n');

const batch = async (n) => {
  await call('open', { url: base, fresh: true });
  const steps = Array.from({ length: n }, (_, i) => ({ do: 'click', target: `Mark ${i}` }));
  const t = performance.now();
  const out = await call('act', { steps, snapshot: 'none' });
  const ms = performance.now() - t;
  if (!out.startsWith('PASSED')) throw new Error(out.slice(0, 500));
  return { ms, chars: out.length };
};
await batch(10); // warm-up
const res = { 10: [], 25: [], 50: [] };
for (let r = 0; r < ROUNDS; r++) for (const n of [10, 25, 50]) res[n].push(await batch(n));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const out = Object.fromEntries(Object.entries(res).map(([n, xs]) => [n, { medianMs: +median(xs.map((x) => x.ms)).toFixed(0), msPerStep: +(median(xs.map((x) => x.ms)) / Number(n)).toFixed(1), chars: xs[0].chars, raw: xs.map((x) => +x.ms.toFixed(0)) }]));
const result = { when: new Date().toISOString(), node: process.version, rounds: ROUNDS, steps: out };
console.log(JSON.stringify(result, null, 2));
if (args.json) writeFileSync(args.json, JSON.stringify(result, null, 2) + '\n');
await call('close', {});
await c.close();
srv.close();
