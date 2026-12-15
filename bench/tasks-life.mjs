// The lifecycle of a task (FQA-201), on the raw wire of the 2026-07-28 protocol, where a client chooses its request ids:
// a task's request id is not its identity. Once the task answer has been sent the id may be used again, and the new
// call is its own: it neither shares the task's cancellation nor gets around the lane the task holds. A finished task
// leaves nothing behind for a later call. Expired tasks are gone on every lookup. A task whose call needs the person's
// answer (a script's qa.ask) waits as input_required with its question; tasks/update answers it and the task goes on,
// an answer for another key is ignored, and a cancel while it waits ends the run that waits (FQA-220).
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
async function modern({ elicit = false } = {}) {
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
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'tl', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASKS]: {} }, ...(elicit ? { elicitation: { form: {} } } : {}) } };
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
check('a call that reuses the running task\'s request id is refused while the task holds the lane', again.result?.isError === true && c.textOf(again).includes(`lane is busy with task ${t.result.taskId}`), c.textOf(again).slice(0, 200));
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

c.close();

// a task that asks the person
const d = await modern({ elicit: true });
await d.tool(1, 'open', { url: `${base}/` });
hits = 0;
const ta = await d.tool(2, 'act', { script: "const a = await qa.ask('Is the Hit button meant to be red?', { choices: ['yes', 'no'] }); await page.getByRole('button', { name: 'Hit' }).click(); return a;" });
const ga = await settle(d, ta.result.taskId);
const key = Object.keys(ga.inputRequests ?? {})[0];
check('a task whose script asks the person waits as input_required, the question in inputRequests', ga.status === 'input_required' && ga.inputRequests[key]?.method === 'elicitation/create' && /meant to be red/.test(ga.inputRequests[key].params?.message ?? ''), JSON.stringify(ga).slice(0, 300));
const wrong = await d.request('w1', 'tasks/update', { taskId: ta.result.taskId, inputResponses: { 'not-a-key': { action: 'accept', content: { answer: 'yes' } } } });
const gw = await d.request('w2', 'tasks/get', { taskId: ta.result.taskId });
check('…an answer for a key it did not ask is ignored: it still waits, nothing ran', !wrong.error && gw.result?.status === 'input_required' && hits === 0, JSON.stringify(gw.result).slice(0, 200));
const up = await d.request('u3', 'tasks/update', { taskId: ta.result.taskId, inputResponses: { [key]: { action: 'accept', content: { answer: 'no' } } } });
const gd = await settle(d, ta.result.taskId);
check('…tasks/update with the answer: the task goes on with it and completes', !up.error && gd.status === 'completed' && /PASSED script/.test(d.textOf({ result: gd })) && /returned: "no"/.test(d.textOf({ result: gd })) && hits === 1, `${JSON.stringify(up).slice(0, 120)} · ${gd.status} · ${d.textOf({ result: gd }).split('\n').slice(0, 2).join(' | ')} · hits=${hits}`);
const tc = await d.tool(3, 'act', { script: "await qa.ask('Second question?', { choices: ['a', 'b'] }); await page.getByRole('button', { name: 'Hit' }).click();" });
const gc = await settle(d, tc.result.taskId);
const cc = await d.request('c3', 'tasks/cancel', { taskId: tc.result.taskId });
const gx = await d.request('c4', 'tasks/get', { taskId: tc.result.taskId });
const next = await d.tool(4, 'act', { script: 'return 7;' });
const gn = next.result?.resultType === 'task' ? await settle(d, next.result.taskId) : next.result;
check('a task cancelled while it waits for the answer is cancelled, its run ends, the lane takes a new script', gc.status === 'input_required' && !cc.error && gx.result?.status === 'cancelled' && hits === 1 && /PASSED script/.test(d.textOf({ result: gn })), `${gc.status} → ${gx.result?.status} · hits=${hits} · ${d.textOf({ result: gn }).split('\n')[0]}`);
d.close();

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
