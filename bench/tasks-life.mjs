// The lifecycle of a task (FQA-201), on the raw wire of the 2026-07-28 protocol, where a client chooses its request ids:
// a task's request id is not its identity. Once the task answer has been sent the id may be used again, and the new
// call is its own: it neither shares the task's cancellation nor gets around the lane the task holds. A finished task
// leaves nothing behind for a later call. Expired tasks are gone on every lookup.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { suite, DIST, RUNTIME } from './lib.mjs';

let hits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/hit') { hits++; res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>T</title><main><h1>Tasks</h1><button onclick="fetch(\'/hit\')">Hit</button></main>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { check, done } = suite('tasks-life');
const TASKS = 'io.modelcontextprotocol/tasks';

/** A raw 2026-07-28 client: every request carries the protocol version, client info and capabilities in its _meta. */
async function modern() {
  const child = spawn(RUNTIME.exe, RUNTIME.args(DIST), { env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-tl-')), FASTQA_HEADED: 'false' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiters = new Map(); let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.id !== undefined && ('result' in m || 'error' in m)) { const w = waiters.get(m.id); waiters.delete(m.id); w?.(m); }
    }
  });
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'tl', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASKS]: {} } } };
  const request = (id, method, params = {}) => new Promise((resolve) => { waiters.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } })}\n`); });
  await request('d', 'server/discover');
  const tool = (id, name, args) => request(id, 'tools/call', { name, arguments: args });
  const textOf = (m) => (m.result?.content ?? m.result?.result?.content ?? []).map((c) => c.text ?? '').join('\n') || JSON.stringify(m.error ?? m.result).slice(0, 300);
  return { request, tool, textOf, close: () => { child.stdin.end(); child.kill(); } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(c, taskId) {
  for (let i = 0; i < 120; i++) { const g = await c.request(`g${i}-${taskId}`, 'tasks/get', { taskId }); if (g.result?.status !== 'working') return g.result ?? g; await sleep(250); }
  throw new Error('task did not end');
}
const long = (extra = []) => ({ steps: [{ do: 'wait', value: '1500' }, ...Array.from({ length: 12 }, () => ({ do: 'click', target: 'Hit' })), ...extra] });

const c = await modern();
await c.tool(1, 'open', { url: `${base}/` });

// an id used again while its task still runs: the new call does not share the task's lane or its cancellation
const t = await c.tool(7, 'act', long());
check('a long act is a task', t.result?.resultType === 'task', JSON.stringify(t).slice(0, 200));
const again = await c.tool(7, 'snapshot', {});
check('a call that reuses the running task\'s request id is refused while the task holds the lane', /busy|still running|request id/i.test(c.textOf(again)), c.textOf(again).slice(0, 200));
await settle(c, t.result.taskId);

// an id used again after its task was cancelled: the new call is not born cancelled
const t2 = await c.tool(9, 'act', long());
await sleep(300);
await c.request('c9', 'tasks/cancel', { taskId: t2.result.taskId });
const g2 = await settle(c, t2.result.taskId);
check('the task was cancelled', g2.status === 'cancelled', JSON.stringify(g2).slice(0, 200));
hits = 0;
const after = await c.tool(9, 'act', { steps: [{ do: 'click', target: 'Hit' }] });
await sleep(300);
check('a later call with the same request id runs as its own call (not cancelled by the old task)', /^PASSED 1\/1/.test(c.textOf(after)) && hits === 1, `${c.textOf(after).split('\n')[0]} hits=${hits}`);

// get and cancel of unknown or ended tasks answer with an error, never with another task's state
const unknown = await c.request('u1', 'tasks/get', { taskId: 'T-999-nope' });
check('tasks/get of an unknown task is an error', !!unknown.error, JSON.stringify(unknown).slice(0, 200));
const ended = await c.request('u2', 'tasks/cancel', { taskId: t2.result.taskId });
check('tasks/cancel of an ended task is an error', !!ended.error, JSON.stringify(ended).slice(0, 200));

c.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
