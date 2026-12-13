// 1.0.5: parallel QA lanes (FQA-16, FQA-17, FQA-18, FQA-21) over one real MCP stdio connection. Lane A is held on a
// request the test releases itself, so "B finished while A was still running" is shown by the order of the answers,
// not by timing. Every check names what it proves.
import http from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { rawServer, connect, suite } from './lib.mjs';

const { check, has, lacks, done } = suite('lanes');
const html = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;

const held = new Map(); // key -> release function of a request the test holds open
const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body, headers = {}) => { res.writeHead(code, { 'content-type': type, 'content-length': Buffer.byteLength(body), ...headers }); res.end(body); };
  if (u.pathname === '/work') {
    return send(200, 'text/html', html('Work', `<button type="button" id="w">Wait for A</button> <button type="button" id="q">Quick</button> <button type="button" id="m">Mark</button>
<label for="n">Name</label><input id="n"><p role="status" id="st"></p>`,
    `const st = document.getElementById('st');
document.getElementById('w').onclick = async () => { await fetch('/api/block?k=' + (new URLSearchParams(location.search).get('k') || 'A')); st.textContent = 'A done'; };
document.getElementById('q').onclick = () => { st.textContent = 'Quick done'; };
document.getElementById('m').onclick = () => { st.textContent = 'Marked'; };`));
  }
  if (u.pathname === '/api/block') { held.set(u.searchParams.get('k'), () => send(200, 'application/json', '{"ok":true}')); return; }
  if (u.pathname === '/set') return send(200, 'text/html', html('Set', `<p>cookie set</p>`), { 'set-cookie': `who=${u.searchParams.get('v')}; Path=/` });
  if (u.pathname === '/whoami') return send(200, 'text/html', html('Who', `<p id="c">none</p>`, `document.getElementById('c').textContent = 'cookie: ' + (document.cookie || 'none');`));
  if (u.pathname === '/echo') return send(200, 'text/html', html('Echo', `<p id="e"></p>`, `document.getElementById('e').textContent = 'shown: ' + new URLSearchParams(location.search).get('msg');`));
  send(404, 'text/plain', 'not found');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
const release = (k) => { const f = held.get(k); held.delete(k); f?.(); return !!f; };
const until = async (cond, ms = 10000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); return cond(); };

// ---------------------------------------------------------------- FQA-16: lanes overlap; each lane keeps its order
{
  const r = await rawServer({ prefix: 'fq-lanes-1-' });
  let p = Promise.all([1, 2].map(r.answer));
  r.write(r.tool(1, 'open', { url: `${base}/work?k=A`, lane: 'a' }) + r.tool(2, 'open', { url: `${base}/work`, lane: 'b' }));
  const opened = (await p).map(r.textOf);
  has('lanes: both lanes open, each says which lane and session it is', opened.join('\n'), / · lane a \(S-[0-9a-f]{8}\)/, / · lane b \(S-[0-9a-f]{8}\)/);
  // A is held on a request until the test releases it; B runs a whole batch in the meantime
  const aDone = r.answer(10);
  r.write(r.tool(10, 'act', { lane: 'a', steps: [{ do: 'click', target: 'Wait for A' }, { do: 'expect_text', value: 'A done', timeout: 15000 }] }));
  check('lanes: lane A is waiting on its held request', await until(() => held.has('A')), [...held.keys()].join(','));
  p = r.answer(11);
  r.write(r.tool(11, 'act', { lane: 'b', steps: [{ do: 'click', target: 'Quick' }, { do: 'expect_text', value: 'Quick done' }] }));
  const b = r.textOf(await p);
  has('lanes: lane B completes a batch while lane A is still running', b, /^PASSED 2\/2 steps in \d+ms · lane b/);
  check('lanes: B was answered before A (true overlap, not a queue)', !r.order.includes(10) && r.order.includes(11), r.order.join(','));
  // the default session is a lane of its own and unaffected
  p = r.answer(12);
  r.write(r.tool(12, 'open', { url: `${base}/work` }));
  const d = r.textOf(await p);
  has('lanes: the default session works while lane A runs, and its output carries no lane tag', d, 'button "Quick"');
  lacks('lanes: the default session output is unchanged (no lane tag)', d, '· lane ');
  // same-lane order, despite async validation: a big act and a small snapshot written together run in arrival order
  const sameLane = Promise.all([13, 14].map(r.answer));
  r.write(r.tool(13, 'act', { lane: 'b', steps: [{ do: 'fill', target: 'Name', value: 'first' }, { do: 'wait', value: '200' }, { do: 'fill', target: 'Name', value: 'second' }, { do: 'expect_value', target: 'Name', value: 'second' }] }) + r.tool(14, 'snapshot', { lane: 'b' }));
  const [, snapB] = (await sameLane).map(r.textOf);
  has('lanes: a snapshot sent after an act of the same lane sees its result', snapB, 'textbox "Name" ="second"');
  check('lanes: same-lane calls answered in arrival order', r.order.indexOf(13) < r.order.indexOf(14), r.order.join(','));
  check('lanes: lane A still held after all that', !r.order.includes(10));
  release('A');
  const a = r.textOf(await aDone);
  has('lanes: lane A then completes normally', a, /^PASSED 2\/2 steps in \d+ms · lane a/);
  // refs belong to their lane: a ref is looked up in the lane that uses it, never in another lane's page
  const ref = /(e\d+) textbox "Name"/.exec(snapB)?.[1];
  p = Promise.all([15, 151].map(r.answer));
  r.write(r.tool(15, 'act', { lane: 'a', steps: [{ do: 'fill', target: ref, value: 'from-a', timeout: 300 }] }) + r.tool(151, 'snapshot', { lane: 'b' }));
  const [, snapB1] = (await p).map(r.textOf);
  has('lanes: a ref used in lane A never touches lane B\'s page', snapB1, 'textbox "Name" ="second"');
  lacks('lanes: lane B never sees what lane A typed', snapB1, 'from-a');
  // invalid, unknown and closed lanes are refused and never fall back to the default session
  p = Promise.all([16, 17].map(r.answer));
  r.write(r.tool(16, 'snapshot', { lane: '../a' }) + r.tool(17, 'snapshot', { lane: 'nobody' }));
  const [bad, unknown] = (await p).map(r.textOf);
  has('lanes: an invalid lane name is refused', bad, 'Invalid lane');
  has('lanes: an unknown lane is refused with how to start it', unknown, 'No lane "nobody"', 'open {url, lane:"nobody"}');
  // fresh on lane A resets A only
  p = Promise.all([18, 19].map(r.answer));
  r.write(r.tool(18, 'open', { url: `${base}/work`, lane: 'a', fresh: true }) + r.tool(19, 'snapshot', { lane: 'b' }));
  const [, snapB2] = (await p).map(r.textOf);
  has('lanes: fresh on lane A leaves lane B as it was', snapB2, 'textbox "Name" ="second"');
  // close A while B continues
  p = r.answer(20);
  r.write(r.tool(20, 'close', { lane: 'a' }));
  has('lanes: closing lane A says where its evidence stays', r.textOf(await p), /closed lane a\. Its evidence stays readable: evidence \{session:"S-[0-9a-f]{8}"\}/);
  p = Promise.all([21, 22].map(r.answer));
  r.write(r.tool(21, 'act', { lane: 'b', steps: [{ do: 'click', target: 'Mark' }, { do: 'expect_text', value: 'Marked' }] }) + r.tool(22, 'snapshot', { lane: 'a' }));
  const [afterB, closedA] = (await p).map(r.textOf);
  has('lanes: lane B keeps working after lane A closed', afterB, /^PASSED 2\/2/);
  has('lanes: a closed lane is refused with where its evidence is', closedA, 'Lane "a" is closed', 'evidence {session:"S-');
  await r.close();
}

// ---------------------------------------------------------------- FQA-17: nothing is shared between lanes
{
  const s = await connect({ prefix: 'fq-lanes-2-' });
  await s.call('open', { url: `${base}/set?v=alice`, lane: 'one' });
  await s.call('open', { url: `${base}/whoami`, lane: 'two' });
  const one = await s.call('open', { url: `${base}/whoami`, lane: 'one' });
  const two = await s.call('snapshot', { lane: 'two', mode: 'full' });
  has('isolation: lane one sees its own cookie', await s.call('snapshot', { lane: 'one', mode: 'full' }), 'cookie: who=alice');
  has('isolation: lane two has no cookie of lane one', two, 'cookie: none');
  check('isolation: lane one opened', /lane one/.test(one), one.slice(0, 200));
  // a token lane one learned (a secret query parameter) is masked in lane one only: lane two neither hides nor rewrites
  // its own text with it
  const TOKEN = 'Tok3n-only-in-lane-one-881';
  const learned = await s.call('open', { url: `${base}/echo?token=${TOKEN}&msg=${TOKEN}`, lane: 'one' }) + await s.call('snapshot', { lane: 'one', mode: 'full' });
  lacks('isolation: lane one masks the token it learned from a secret parameter, in its text too', learned, TOKEN);
  const other = await s.call('open', { url: `${base}/echo?msg=${TOKEN}`, lane: 'two' });
  has('isolation: lane two shows its own page as it is (no secret of lane one applied)', other + await s.call('snapshot', { lane: 'two', mode: 'full' }), `shown: ${TOKEN}`);
  // evidence by session id: a lane only reads its own; the default session may read any (the coordinating agent)
  const sidTwo = /lane two \((S-[0-9a-f]{8})\)/.exec(other)?.[1];
  has('isolation: lane one cannot read lane two\'s evidence', await s.call('evidence', { view: 'summary', session: sidTwo, lane: 'one' }), 'is not one of lane "one"');
  has('isolation: the default session can read a lane\'s evidence by its id', await s.call('evidence', { view: 'summary', session: sidTwo }), sidTwo);
  // FQA-21: one lane never replaces another lane's flow
  has('flows: lane one saves its flow', await s.call('flow', { action: 'save', name: 'shared-name', lane: 'one' }), 'Saved');
  has('flows: lane two cannot replace it', await s.call('flow', { action: 'save', name: 'shared-name', lane: 'two' }), 'Not saved', 'lane "one"');
  await s.call('open', { url: `${base}/work` });
  has('flows: the default session cannot replace it either', await s.call('flow', { action: 'save', name: 'shared-name' }), 'Not saved', 'lane "one"');
  has('flows: lane one may save over its own flow', await s.call('flow', { action: 'save', name: 'shared-name', lane: 'one' }), 'Saved');
  const run = await s.call('flow', { action: 'run', name: 'shared-name', lane: 'two' });
  has('flows: any lane can replay a saved flow (own context)', run, '1/1 flows passed', '· lane two');
  await s.close();
}
// the shared browser is never closed under running work: a replay of the default session (which never opened a page)
// keeps running while the last lane closes; a flow name differing only in case or punctuation is the same flow file
{
  const s = await connect({ prefix: 'fq-lanes-host-' });
  await s.call('open', { url: `${base}/work`, lane: 'b' });
  await s.call('act', { lane: 'b', steps: [{ do: 'wait', value: '1500' }, { do: 'click', target: 'Quick' }, { do: 'expect_text', value: 'Quick done' }] });
  has('host: lane b saves a slow flow', await s.call('flow', { action: 'save', name: 'Slow Flow', lane: 'b' }), 'Saved');
  const run = s.call('flow', { action: 'run', name: 'Slow Flow' });
  await new Promise((r) => setTimeout(r, 500));
  const closed = await s.call('close', { lane: 'b' });
  has('host: the last lane closes while the default session replays', closed, 'closed lane b');
  has('host: the replay is not killed by that close', await run, '1/1 flows passed');
  await s.call('open', { url: `${base}/work` });
  has('flows: a name that differs only in case or punctuation is the same file, owned by lane b', await s.call('flow', { action: 'save', name: 'slow-flow' }), 'Not saved', 'lane "b"');
  await s.close();
}

// a named lane never replaces a flow file that exists, also one another process wrote
{
  const s = await connect({ prefix: 'fq-lanes-21-' });
  await s.call('open', { url: `${base}/work` });
  await s.call('flow', { action: 'save', name: 'pre' });
  const s2 = await connect({ dir: s.dir });
  await s2.call('open', { url: `${base}/work`, lane: 'x' });
  has('flows: a lane in another process does not replace an existing flow', await s2.call('flow', { action: 'save', name: 'pre', lane: 'x' }), 'Not saved', 'exists already');
  await s2.close(); await s.close();
}

// ---------------------------------------------------------------- capacity
{
  const s = await connect({ prefix: 'fq-lanes-cap-' });
  const names = Array.from({ length: 8 }, (_, i) => `c${i}`);
  const outs = await Promise.all(names.map((lane) => s.call('open', { url: `${base}/work`, lane })));
  check('capacity: 8 lanes open at the same time', outs.every((o) => /button "Quick"/.test(o)), outs.map((o) => o.slice(0, 80)).join('\n'));
  has('capacity: a 9th lane is refused, not queued or evicted', await s.call('open', { url: `${base}/work`, lane: 'c8' }), 'Capacity reached', 'close {lane}');
  await s.call('close', { lane: 'c0' });
  has('capacity: after closing one, a new lane opens', await s.call('open', { url: `${base}/work`, lane: 'c8' }), 'button "Quick"');
  // the session without a lane name is one of the 8 (FQA-119): it is refused like a 9th lane, and opens when one is free
  let out = await s.call('open', { url: `${base}/work` });
  has('capacity: the session without a lane is refused as a 9th, with the open lanes listed', out, 'Capacity reached: 8 browser sessions are open', 'c8', 'close {lane}');
  lacks('capacity: …and opened no page', out, 'button "Quick"');
  has('capacity: a lane that is open still works', await s.call('act', { lane: 'c8', steps: [{ do: 'click', target: 'Quick' }] }), '· lane c8 (');
  await s.call('close', { lane: 'c1' });
  has('capacity: after closing one, the session without a lane opens', await s.call('open', { url: `${base}/work` }), 'button "Quick"');
  has('capacity: with it and 7 lanes open, a further lane is refused and names it', await s.call('open', { url: `${base}/work`, lane: 'c9' }), 'Capacity reached', '(default, ');
  // a replay always gets one browser session; when lanes hold all 8 it runs one over the budget and says so
  await s.call('act', { lane: 'c8', steps: [{ do: 'goto', value: `${base}/work` }, { do: 'click', target: 'Quick' }] });
  await s.call('flow', { action: 'save', name: 'over', lane: 'c8' });
  out = await s.call('flow', { action: 'run', name: 'over', lane: 'c8' });
  has('capacity: a replay with all 8 held runs, and says that it ran one over the budget', out, '1/1 flows passed', 'all 8 browser sessions were in use: this run used one more');
  await s.call('close', { lane: 'c2' });
  lacks('capacity: a replay with a session free says nothing of it', await s.call('flow', { action: 'run', name: 'over', lane: 'c8' }), 'in use', 'held by lanes');
  await s.close();
}
{
  // admission is decided when the call arrives: 8 lanes and the session without a lane, opened at the same moment, are 8 sessions
  const s = await connect({ prefix: 'fq-lanes-cap9-' });
  const outs = await Promise.all([s.call('open', { url: `${base}/work` }), ...Array.from({ length: 8 }, (_, i) => s.call('open', { url: `${base}/work`, lane: `d${i}` }))]);
  check('capacity: 9 opens at the same moment give 8 sessions and one refusal', outs.filter((o) => /button "Quick"/.test(o)).length === 8 && outs.filter((o) => /Capacity reached/.test(o)).length === 1, outs.map((o) => o.slice(0, 90)).join('\n'));
  // a refused open holds nothing: once a lane closes, the next open is served
  const refused = outs.findIndex((o) => /Capacity reached/.test(o));
  await s.call('close', { lane: refused === 1 ? 'd1' : 'd0' });
  has('capacity: the refused one opens after a close', await s.call('open', refused === 0 ? { url: `${base}/work` } : { url: `${base}/work`, lane: `d${refused - 1}` }), 'button "Quick"');
  // an open that fails keeps no session beyond its lane's close
  await s.call('close', { lane: 'd3' });
  has('capacity: an open that cannot load its page', await s.call('open', { url: 'http://127.0.0.1:1/', lane: 'bad' }), /FAILED|ERR_|refused|not load/i);
  await s.call('close', { lane: 'bad' });
  has('capacity: after its close the place is free again', await s.call('open', { url: `${base}/work`, lane: 'd8' }), 'button "Quick"');
  await s.close();
}
{
  // a replay holds a place while it runs: a lane that opens in that time is refused and told what holds the place,
  // and opens once the replay is over. The replay waits on a request the test releases, so nothing here is timing.
  const s = await connect({ prefix: 'fq-lanes-rep-' });
  for (let i = 0; i < 8; i++) await s.call('open', { url: `${base}/work?k=R`, lane: `r${i}` });
  const rec = s.call('act', { lane: 'r0', steps: [{ do: 'goto', value: `${base}/work?k=R` }, { do: 'click', target: 'Wait for A' }, { do: 'expect_text', value: 'A done', timeout: 15000 }] });
  await until(() => held.has('R')); release('R'); await rec;
  await s.call('flow', { action: 'save', name: 'slow', lane: 'r0' });
  const run = s.call('flow', { action: 'run', name: 'slow', lane: 'r0' });
  check('capacity: the replay is running, held on its request', await until(() => held.has('R')), [...held.keys()].join(','));
  await s.call('close', { lane: 'r1' });
  const out = await s.call('open', { url: `${base}/work`, lane: 'r1' });
  has('capacity: a lane that opens while a replay holds the last place is refused, and the replay is named', out, 'Capacity reached: 8 browser sessions are open', '1 replay running');
  lacks('capacity: …and the closed lane is not among the ones named', out, 'r1,', 'r1)');
  release('R');
  has('capacity: the replay ends as it would have, and says that it ran over the budget', await run, '1/1 flows passed', 'all 8 browser sessions were in use: this run used one more');
  has('capacity: after the replay the lane opens', await s.call('open', { url: `${base}/work`, lane: 'r1' }), 'button "Quick"');
  await s.close();
}

// ---------------------------------------------------------------- FQA-18: cancelling a running call
{
  const r = await rawServer({ prefix: 'fq-lanes-cancel-' });
  let p = r.answer(1); r.write(r.tool(1, 'open', { url: `${base}/work`, lane: 'a' })); await p;
  // call 2 waits on a text that never comes, then would click Mark. It is cancelled while it waits.
  r.write(r.tool(2, 'act', { lane: 'a', steps: [{ do: 'expect_text', value: 'never shown', timeout: 8000 }, { do: 'click', target: 'Mark' }] }));
  await new Promise((res) => setTimeout(res, 400));
  const t0 = Date.now();
  p = r.answer(3);
  r.write(r.notify('notifications/cancelled', { requestId: 2, reason: 'test' }) + r.tool(3, 'snapshot', { lane: 'a', mode: 'full' }));
  const snap = r.textOf(await p);
  check('cancel: the next call of the lane starts soon after the cancel (the wait stopped), not after the 8 s timeout', Date.now() - t0 < 4000, `${Date.now() - t0}ms`);
  lacks('cancel: the step after the cancelled one never ran', snap, 'Marked');
  check('cancel: the cancelled call gets no answer', !r.order.includes(2), r.order.join(','));
  // the server is still healthy, and closes cleanly when its input ends
  r.write(r.tool(4, 'act', { lane: 'a', steps: [{ do: 'click', target: 'Mark' }, { do: 'expect_text', value: 'Marked' }] }));
  has('cancel: the lane works normally afterwards', r.textOf(await r.answer(4)), /^PASSED 2\/2/);
  const exited = new Promise((res) => r.child.once('exit', (code) => res(code)));
  r.child.stdin.end();
  const code = await Promise.race([exited, new Promise((res) => setTimeout(() => res('timeout'), 15000))]);
  check('shutdown: closing the input ends the server with every lane closed, within bounds', code === 0, String(code));
}

// ---------------------------------------------------------------- FQA-120: a call cancelled before it starts
{
  // Through the real transport: a large call and its cancel arrive in one write (and 1 ms apart). The cancelled call
  // loads no page, also after the time its turn is given up, and the next call of the lane runs once, in its order.
  const loads = [];
  const hit = http.createServer((req, res) => { loads.push(req.url); res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>T</title><h1>Hit</h1><p>ok</p>'); });
  await new Promise((res) => hit.listen(0, '127.0.0.1', res));
  const at = `http://127.0.0.1:${hit.address().port}`;
  const r = await rawServer({ prefix: 'fq-lanes-early-' });
  r.write(r.tool(1, 'open', { url: `${at}/first` })); await r.answer(1);
  const many = Array.from({ length: 60 }, (_, i) => ({ do: 'goto', value: `${at}/cancelled-${i}` }));
  for (const [label, id, gap] of [['in the same write', 2, 0], ['1 ms later', 4, 1]]) {
    if (gap) { r.write(r.tool(id, 'act', { steps: many })); await new Promise((res) => setTimeout(res, gap)); r.write(r.notify('notifications/cancelled', { requestId: id, reason: 'test' })); }
    else r.write(r.tool(id, 'act', { steps: many }) + r.notify('notifications/cancelled', { requestId: id, reason: 'test' }));
    await new Promise((res) => setTimeout(res, 1400)); // past the time after which a cancelled call that never started is given up
    r.write(r.tool(id + 1, 'act', { steps: [{ do: 'goto', value: `${at}/next-${id}` }, { do: 'expect_text', value: 'ok' }] }));
    has(`early cancel (${label}): the next call of the lane runs`, r.textOf(await r.answer(id + 1)), /^PASSED 2\/2/);
    await new Promise((res) => setTimeout(res, 300));
    const pages = loads.filter((u) => !/favicon/.test(u));
    check(`early cancel (${label}): the cancelled call loaded no page, at most its first`, pages.filter((u) => u.startsWith('/cancelled-')).every((u) => u === '/cancelled-0'), pages.join(', '));
    check(`early cancel (${label}): the next call ran once`, pages.filter((u) => u === `/next-${id}`).length === 1, pages.join(', '));
  }
  await r.close(); hit.close(); hit.closeAllConnections?.();
}

// ---------------------------------------------------------------- CDP: lanes are refused over a shared attached browser
{
  const s = await connect({ prefix: 'fq-lanes-cdp-', env: { FASTQA_CDP_URL: 'http://127.0.0.1:9' } });
  const out = await s.raw('open', { url: `${base}/work`, lane: 'a' });
  has('cdp: a lane over an attached browser is refused with what to do instead', out.content.map((c) => c.text).join(''), 'one shared context', 'one fastqa process per agent');
  await s.c.close();
}

app.close();
process.exit(done() ? 1 : 0);
