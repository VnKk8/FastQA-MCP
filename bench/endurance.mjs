// Endurance (FQA-47 / FQA-53): one server, several lanes at once for a set time. Each lane loops: open (fresh), an act
// with a failing call (a finding), an act that is quiet, an evidence query, sometimes a close; some calls are cancelled
// while they run; the contract file changes between sessions. Every window records calls/s, p50/p95/p99 latency, server
// RSS and errors; at the end every lane closes and all 8 browser sessions open again (no capacity leaked).
// Usage: node bench/endurance.mjs [--minutes=1] [--lanes=4] [--window=15] [--json=out.json] [--dist=dist/index.js]
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start } from './demo-server.mjs';
import { RUNTIME } from './lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v = 'true'] = a.replace(/^--/, '').split('='); return [k, v]; }));
const MINUTES = Number(args.minutes || 1);
const LANES = Number(args.lanes || 4);
const WINDOW_S = Number(args.window || 15);
const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;
const dir = mkdtempSync(path.join(tmpdir(), 'fq-soak-'));
mkdirSync(path.join(dir, 'contracts'), { recursive: true });
const contract = path.join(dir, 'contracts', 'shop.json');
const shop = JSON.parse(readFileSync('bench/fixtures/openapi-shop.json', 'utf8'));
copyFileSync('bench/fixtures/openapi-shop.json', contract);
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ quality: { contracts: [{ spec: 'contracts/shop.json' }] }, capture: { payloads: 'json', allowedOrigins: [base] } }));
let stderr = '';
const transport = new StdioClientTransport({ command: RUNTIME.exe, args: RUNTIME.args(path.resolve(args.dist || 'dist/index.js')), env: { ...process.env, FASTQA_DIR: dir, FASTQA_VAR_password: 'soak-secret-4417' }, stderr: 'pipe' });
transport.stderr?.on('data', (d) => { stderr += d; });
const c = new Client({ name: 'soak', version: '0' });
await c.connect(transport);

const rssKb = () => {
  try {
    if (process.platform === 'win32') { const m = /"([\d.,\s ]+) K"/.exec(execSync(`tasklist /FI "PID eq ${transport.pid}" /FO CSV /NH`, { encoding: 'utf8' })); return m ? Number(m[1].replace(/[^\d]/g, '')) : null; }
    return Number(/VmRSS:\s+(\d+)/.exec(execSync(`cat /proc/${transport.pid}/status`, { encoding: 'utf8' }))?.[1]) || null;
  } catch { return null; }
};
const stats = { calls: 0, errors: 0, cancelled: 0, wrongLane: 0, secretLeaks: 0, findings: 0, contractChanges: 0, errorSamples: [] };
let window = { start: performance.now(), lat: [], calls: 0, errors: 0 };
const windows = [];
const closeWindow = () => {
  const s = [...window.lat].sort((a, b) => a - b); const q = (p) => (s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(0) : null);
  windows.push({ t: Math.round((performance.now() - t0) / 1000), callsPerS: +(window.calls / ((performance.now() - window.start) / 1000)).toFixed(2), p50: q(0.5), p95: q(0.95), p99: q(0.99), errors: window.errors, rssMb: Math.round((rssKb() ?? 0) / 1024) });
  console.error(`window ${windows.length}: ${JSON.stringify(windows[windows.length - 1])}`);
  window = { start: performance.now(), lat: [], calls: 0, errors: 0 };
};
const call = async (lane, name, a, signal) => {
  const t = performance.now();
  try {
    const r = await c.callTool({ name, arguments: { ...a, lane } }, signal ? { signal, timeout: 60_000 } : { timeout: 60_000 });
    const text = r.content.map((x) => x.text ?? '').join('\n');
    if (r.isError && !/Cancelled/.test(text)) { stats.errors++; window.errors++; if (stats.errorSamples.length < 5) stats.errorSamples.push(`${name} ${lane}: ${text.slice(0, 160)}`); }
    // every named lane's result carries its own lane tag; a secret never appears
    if (/· lane [\w-]+ \(S-/.test(text) && !text.includes(`· lane ${lane} (`)) stats.wrongLane++;
    if (text.includes('soak-secret-4417')) stats.secretLeaks++;
    if (/F-\d{3} HIGH NET-5XX/.test(text)) stats.findings++;
    return text;
  } catch (e) {
    if (signal?.aborted || /abort|cancel/i.test(String(e))) { stats.cancelled++; return ''; }
    stats.errors++; window.errors++; if (stats.errorSamples.length < 5) stats.errorSamples.push(`${name} ${lane}: ${String(e).slice(0, 160)}`); return '';
  } finally { stats.calls++; window.calls++; window.lat.push(performance.now() - t); }
};
const place = [{ do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }];
const t0 = performance.now();
const until = t0 + MINUTES * 60_000;
let iteration = 0;
const ticker = setInterval(closeWindow, WINDOW_S * 1000);
async function lane(name, i) {
  let n = 0; let open = false;
  while (performance.now() < until) {
    n++; iteration++;
    open = true;
    await call(name, 'open', { url: `${base}/orders?notify=${n % 2 ? 500 : 'off'}`, fresh: true });
    await call(name, 'act', { steps: place });
    await call(name, 'act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] });
    if (n % 3 === 0) await call(name, 'evidence', { view: 'summary' });
    if (n % 4 === 0) { // a call cancelled while it runs: the lane keeps working afterwards
      const ac = new AbortController(); setTimeout(() => ac.abort(), 150);
      await call(name, 'act', { steps: [{ do: 'wait', value: '1500' }] }, ac.signal);
    }
    if (i === 0 && n % 5 === 0) { // the contract changes between sessions (same size)
      shop.info.version = String(Number(shop.info.version === '1' ? 2 : 1)); writeFileSync(contract, JSON.stringify(shop)); stats.contractChanges++;
    }
    if (n % 6 === 0) { await call(name, 'close', {}); open = false; }
  }
  if (open) await call(name, 'close', {});
}
await Promise.all(Array.from({ length: LANES }, (_, i) => lane(`soak-${i}`, i)));
clearInterval(ticker); closeWindow();
// capacity: every browser session can be opened again, then closed
const reopen = await Promise.all(Array.from({ length: 8 }, (_, i) => call(`final-${i}`, 'open', { url: `${base}/orders?notify=off`, fresh: true })));
const capacityOk = reopen.every((t) => /· lane final-\d \(S-/.test(t));
await Promise.all(Array.from({ length: 8 }, (_, i) => call(`final-${i}`, 'close', {})));
const rssAfter = rssKb();
await c.close(); srv.close();
const warm = windows.slice(1, -1);
const slope = warm.length > 2 ? +(((warm[warm.length - 1].rssMb - warm[0].rssMb) / Math.max(1, warm[warm.length - 1].t - warm[0].t)) * 60).toFixed(1) : null;
const out = {
  when: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`, minutes: MINUTES, lanes: LANES, ...stats,
  capacityOk, rssAfterCloseMb: Math.round((rssAfter ?? 0) / 1024), rssSlopeMbPerMin: slope, unhandled: (stderr.match(/fastqa: /g) ?? []).length, windows,
};
console.log(JSON.stringify(out, null, 1));
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + '\n');
const ok = capacityOk && !stats.wrongLane && !stats.secretLeaks && stats.errors === 0;
console.log(ok ? 'endurance: OK' : 'endurance: FAILED');
process.exit(ok ? 0 : 1);
