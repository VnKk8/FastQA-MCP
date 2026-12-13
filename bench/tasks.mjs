// The MCP Tasks extension (io.modelcontextprotocol/tasks, 2026-07-28) around act: a client that declares the extension
// gets a task for a long act and follows it with tasks/get; tasks/cancel stops it (no later step runs); another call of
// the lane is refused while the task runs, a call of another lane is not; a client that does not declare it (and a
// 2025 connection) gets the ordinary answer. Official MCP SDK v2 client, explicit-schema requests; the wire is real.
import http from 'node:http';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { suite, DIST, RUNTIME } from './lib.mjs';

let clicks = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/hit') { clicks++; res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>T</title><main><h1>Tasks</h1><p id="n">0</p><button onclick="fetch(\'/hit\').then(()=>{const p=document.getElementById(\'n\');p.textContent=String(+p.textContent+1)})">Hit</button></main>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, check, done } = suite('tasks');
const TASKS = 'io.modelcontextprotocol/tasks';
const Any = z.object({}).passthrough();

async function client(o = {}) {
  const t = new StdioClientTransport({ command: RUNTIME.exe, args: RUNTIME.args(DIST), env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-tasks-')), FASTQA_HEADED: 'false' }, stderr: 'ignore' });
  const c = new Client({ name: 'tasks-test', version: '0' }, { ...(o.modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}), capabilities: o.tasks ? { extensions: { [TASKS]: {} } } : {} });
  if (o.tasks) c.acceptResultType?.('tools/call', 'task');
  await c.connect(t);
  return c;
}
const call = (c, name, args) => c.request({ method: 'tools/call', params: { name, arguments: args } }, Any);
const text = (r) => (r?.content ?? r?.result?.content ?? []).map((x) => x.text ?? '').join('\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(c, taskId) {
  for (let i = 0; i < 120; i++) { const g = await c.request({ method: 'tasks/get', params: { taskId } }, Any); if (g.status !== 'working') return g; await sleep(g.pollIntervalMs ?? 250); }
  throw new Error('task did not end');
}

// a modern client that declares the extension: a long act is a task
const m = await client({ modern: true, tasks: true });
has('the server advertises the Tasks extension', JSON.stringify(m.getServerCapabilities?.() ?? {}), TASKS);
await call(m, 'open', { url: `${base}/` });
const steps = Array.from({ length: 12 }, () => ({ do: 'click', target: 'Hit' }));
const t1 = await call(m, 'act', { steps });
check('a long act is answered with a task (resultType task, status working)', t1.resultType === 'task' && t1.status === 'working' && typeof t1.taskId === 'string', JSON.stringify(t1));
const busy = await call(m, 'snapshot', {});
has('another call of the same lane is refused while the task runs', text(busy), /lane is busy with task T-/);
const other = await call(m, 'open', { url: `${base}/`, lane: 'b' });
has('a call of another lane runs', text(other), 'title: T');
const g1 = await settle(m, t1.taskId);
check('tasks/get gives the completed task with the act\'s own result', g1.status === 'completed' && /^PASSED 12\/12 steps/.test(text(g1)), JSON.stringify(g1).slice(0, 300));
check('…all twelve clicks ran once', clicks === 12, String(clicks));

// cancel: no step after the cancel runs
clicks = 0;
const t2 = await call(m, 'act', { steps: [{ do: 'wait', value: '1500' }, ...steps] });
await sleep(300);
const c2 = await m.request({ method: 'tasks/cancel', params: { taskId: t2.taskId } }, Any);
const g2 = await settle(m, t2.taskId);
// (the client lifts the wire-only resultType out of a decoded result: an answer, not an error, is what is checked)
check('tasks/cancel is answered and ends the task as cancelled', !!c2 && g2.status === 'cancelled', JSON.stringify(g2).slice(0, 200));
check('…and no click after the cancel ran', clicks === 0, String(clicks));
let threw = '';
try { await m.request({ method: 'tasks/get', params: { taskId: 'T-999-nope' } }, Any); } catch (e) { threw = String(e?.message ?? e); }
check('an unknown task id is an error, not a result', /Unknown task/.test(threw), threw);

// a short act stays an ordinary call, even for a client that takes tasks
const s1 = await call(m, 'act', { steps: [{ do: 'click', target: 'Hit' }] });
check('a short act is answered at once, as ever', s1.resultType !== 'task' && /^PASSED 1\/1/.test(text(s1)), JSON.stringify(s1).slice(0, 200));
await m.close();

// clients that do not take tasks: the ordinary answer, always
for (const [label, o] of [['a modern client without the extension', { modern: true }], ['a 2025 client', {}]]) {
  const c = await client(o);
  await call(c, 'open', { url: `${base}/` });
  const r = await call(c, 'act', { steps });
  check(`${label} gets the act's ordinary answer`, r.resultType !== 'task' && /^PASSED 12\/12 steps/.test(text(r)), JSON.stringify(r).slice(0, 200));
  await c.close();
}

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
