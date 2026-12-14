// Shared helpers for the MCP stdio tests: one real client per server process, the same way agents connect.
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** The build under test. FASTQA_TEST_DIST points the suites at another build (used to show a regression test failing on an older one). */
export const DIST = path.resolve(process.env.FASTQA_TEST_DIST || 'dist/index.js');

/**
 * The runtime the server under test runs on (FQA-204): FASTQA_TEST_RUNTIME is "node" (the default: the Node that runs
 * the tests) or the path of a Bun executable, which runs the server with --bun (so that bun never hands it to Node
 * because of its shebang). The test runner itself stays on Node; only the server and its CLI change runtime.
 */
const runtimeExe = (() => {
  const r = process.env.FASTQA_TEST_RUNTIME;
  if (!r || r === 'node') return process.execPath;
  return path.resolve(r);
})();
export const RUNTIME = { exe: runtimeExe, bun: /(^|[\\/])bun(\.exe)?$/i.test(runtimeExe), args: (...a) => (/(^|[\\/])bun(\.exe)?$/i.test(runtimeExe) ? ['--bun', ...a] : a) };
/** The command line that starts the server under test (argument arrays, never a shell string). */
export const server = (...extra) => ({ command: RUNTIME.exe, args: RUNTIME.args(DIST, ...extra) });

/**
 * What a running process really is: its executable, read from the operating system (FQA-204: a server that bun handed
 * to Node would otherwise pass as running on Bun).
 */
export function processExe(pid) {
  try {
    if (process.platform === 'win32') return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").ExecutablePath`], { encoding: 'utf8' }).trim();
    if (process.platform === 'linux') return execFileSync('readlink', [`/proc/${Number(pid)}/exe`], { encoding: 'utf8' }).trim();
    return execFileSync('ps', ['-o', 'comm=', '-p', String(Number(pid))], { encoding: 'utf8' }).trim();
  } catch { return ''; }
}
/** The runtime of the executable that runs a process: 'bun', 'node' or '' (unknown). */
export const runtimeOf = (exe) => (/(^|[\\/])bun(\.exe)?$/i.test(exe) ? 'bun' : /(^|[\\/])node(\.exe)?$/i.test(exe) ? 'node' : '');

/** Starts a fastqa server with its own FASTQA_DIR. `config` is written to <dir>/config.json before the server starts. */
export async function connect({ env = {}, config, dir, prefix = 'fq-' } = {}) {
  dir ??= mkdtempSync(path.join(tmpdir(), prefix));
  if (config) { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2)); }
  const transport = new StdioClientTransport({ ...server(), env: { ...process.env, FASTQA_DIR: dir, FASTQA_VAR_password: 'secret123', ...env }, stderr: 'pipe' });
  const stderr = [];
  transport.stderr?.on('data', (d) => stderr.push(String(d)));
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(transport);
  const raw = (name, args = {}) => c.callTool({ name, arguments: args });
  const call = async (name, args = {}) => (await raw(name, args)).content.map((x) => (x.type === 'text' ? x.text : `[${x.type}]`)).join('\n');
  return { c, call, raw, dir, stderr, transport, close: async () => { await call('close').catch(() => {}); await c.close(); } };
}

/**
 * A fastqa server spoken to in raw JSON-RPC, for tests that must control how requests reach it
 * (several requests in one write, cancellations). `order` lists the ids in the order they were answered.
 */
export async function rawServer({ env = {}, prefix = 'fq-raw-' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const s = server();
  const child = spawn(s.command, s.args, { env: { ...process.env, FASTQA_DIR: dir, FASTQA_VAR_password: 'secret123', ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiters = new Map(); const order = []; let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.id !== undefined && ('result' in m || 'error' in m)) { order.push(m.id); waiters.get(m.id)?.(m); }
    }
  });
  const frame = (m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`;
  /** resolves with the response to request `id` */
  const answer = (id) => new Promise((resolve) => waiters.set(id, resolve));
  /** the text of one tools/call request, to be written alone or joined with others */
  const tool = (id, name, args = {}) => frame({ id, method: 'tools/call', params: { name, arguments: args } });
  const notify = (method, params) => frame({ method, params });
  const write = (text) => child.stdin.write(text);
  const textOf = (m) => (m.result?.content ?? []).map((c) => c.text ?? `[${c.type}]`).join('\n') || JSON.stringify(m.error);
  const ready = answer('init');
  write(frame({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw-test', version: '0' } } }));
  await ready;
  write(notify('notifications/initialized'));
  const close = async () => { const p = answer('close'); write(tool('close', 'close')); await p; child.stdin.end(); };
  return { dir, order, answer, tool, notify, write, textOf, close, child };
}

export function suite(title) {
  let fails = 0; let n = 0;
  const check = (name, cond, detail = '') => {
    n++;
    if (!cond) fails++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : `\n     ${String(detail).split('\n').join('\n     ')}`}`);
    return !!cond;
  };
  /** every expectation must be found in `out` (string = substring, RegExp = match) */
  const has = (name, out, ...expect) => {
    const missing = expect.filter((e) => !(e instanceof RegExp ? e.test(out) : out.includes(e)));
    return check(name, missing.length === 0, `missing: ${missing.map(String).join(' | ')}\n--- got ---\n${out}`);
  };
  const lacks = (name, out, ...forbid) => {
    const found = forbid.filter((e) => (e instanceof RegExp ? e.test(out) : out.includes(e)));
    return check(name, found.length === 0, `must not contain: ${found.map(String).join(' | ')}\n--- got ---\n${out}`);
  };
  const done = () => { console.log(`\n${title}: ${fails ? `${fails} of ${n} FAILED` : `all ${n} checks passed`}`); return fails; };
  return { check, has, lacks, done };
}

/** Splits a CLI argument string as a shell would for the simple quoting the suites use ('…', "…", plain words). */
const argv = (s) => [...s.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/** Runs the CLI on the runtime under test and resolves with { code, stdout, stderr } (never rejects). */
export const cli = (args, env = {}) => new Promise((resolve) => {
  const s = server(...argv(args));
  execFile(s.command, s.args, { env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024 }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' }));
});
