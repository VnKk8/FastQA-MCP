// What the pointer itself does between the move to a point and the first press, in a real browser, counted by what the
// page told the server it received:
//   N144-01 (R77, R78): the call is cancelled while the look under the pointer is still unanswered. The page holds
//     that look itself: it keeps its main thread busy right after the pointer arrives (or after the first click of a
//     double click), and tells the server first. The test cancels the call when the server has heard it, and only
//     then does the page answer. Nothing may be pressed after the cancel.
//   N144-06 (R87, R88): the pointer at the start of a drag makes the page show a covered field (a password field, an
//     element of privacy.maskSelectors that takes no clicks, a strip one pixel wide, one that moves in) on the path or
//     at its end, changes what lies at the end, or scrolls the page; the start stays the same element. No button may
//     go down, and the result says the pointer moved. A drag where the pointer changes only the look of the start is
//     sent whole.
// No timing decides an outcome: the page's busy wait is far longer than the cancel takes to arrive, and every other
// change is made by the page when the pointer arrives, before the look that follows it.
import http from 'node:http';
import { connect, rawServer, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-hover');

const head = (title, style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;font:14px system-ui}${style}</style></head><body>`;
// every press and release, with the id of what it reached, told to the server in the order it arrived
const RECORD = `for (const t of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel']) document.addEventListener(t, (e) => fetch('/api/' + t + '-' + (e.target.id || e.target.tagName.toLowerCase()), { method: 'POST' }), { passive: true });`;

// N144-01: a button whose page holds the look after the pointer arrives (on: 'move') or after the first click (on: 'click')
const BUSY_MS = 2500;
const HOLD = (on) => `${head('Hold')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Hold</h1>
<button type="button" id="go" style="position:absolute;left:300px;top:100px;width:200px;height:60px">Go</button>
<script>${RECORD}
let held = false;
const hold = (what) => { if (held) return; held = true; fetch('/api/held-' + what, { method: 'POST' }); setTimeout(() => { const t = Date.now(); while (Date.now() - t < ${BUSY_MS}) {} }, 0); };
document.getElementById('go').addEventListener('${on === 'click' ? 'click' : 'mousemove'}', () => hold('${on}'));
</script></body></html>`;

// N144-06: a drag from #start (150, 300) to #end (750, 300). What the pointer at #start brings about, by mode:
//   pw: a password field on the path · sel: an element of privacy.maskSelectors that takes no clicks, on the path
//   thin: such an element one pixel wide · movein: a password field that moves onto the path from below
//   atend: a password field over the end · swap: another thing at the end (a Delete zone where Archive lay)
//   scroll: the page scrolls by 40 px (the start is fixed: the same element stays under the pointer)
//   look: only the look of the start changes (the control: the drag is sent whole) · none: nothing
const DRAG = (mode) => `${head('Drag', `#start{position:${mode === 'scroll' ? 'fixed' : 'absolute'};left:100px;top:270px;width:100px;height:60px;background:#ccd}
#end,#del{position:absolute;left:700px;top:270px;width:100px;height:60px;background:#dfd}#del{background:#c0392b}
.pw{position:absolute;left:400px;top:280px;width:120px;height:40px}.private{position:absolute;left:400px;top:250px;width:60px;height:100px;background:#eee;pointer-events:none}
.thin{position:absolute;left:451px;top:200px;width:1px;height:200px;background:#000;pointer-events:none}
#start:hover{background:#99a}`)}
<h1 style="position:absolute;left:20px;top:10px;margin:0">Drag</h1>
<div id="start">Card</div>
<div id="end">Archive</div>
${mode === 'scroll' ? '<div style="height:3000px"></div>' : ''}
<script>${RECORD}
const start = document.getElementById('start');
let once = false;
start.addEventListener('mouseenter', () => {
  if (once) return; once = true;
  const add = (html) => document.body.insertAdjacentHTML('beforeend', html);
  ${mode === 'pw' ? `add('<input type="password" class="pw" value="sentinel-value" aria-label="Code">');` : ''}
  ${mode === 'sel' ? `add('<div class="private" id="secret">sentinel</div>');` : ''}
  ${mode === 'thin' ? `add('<div class="private thin" id="secret"></div>');` : ''}
  ${mode === 'movein' ? `add('<input type="password" class="pw" id="mover" value="sentinel-value" aria-label="Code" style="top:700px">'); document.getElementById('mover').getBoundingClientRect(); document.getElementById('mover').style.top = '280px';` : ''}
  ${mode === 'atend' ? `add('<input type="password" class="pw" value="sentinel-value" aria-label="Code" style="left:740px;top:290px;width:40px;height:20px">');` : ''}
  ${mode === 'swap' ? `document.getElementById('end').outerHTML = '<div id="del">Delete</div>';` : ''}
  ${mode === 'scroll' ? 'window.scrollBy(0, 40);' : ''}
});
</script></body></html>`;

// a button for the click observation: the pointer brings an element of privacy.maskSelectors that takes no clicks over it
const OVER = `${head('Over', '.private{position:absolute;left:300px;top:100px;width:200px;height:60px;background:rgba(0,0,0,.05);pointer-events:none}')}
<button type="button" id="save" style="position:absolute;left:300px;top:100px;width:200px;height:60px">Save</button>
<script>${RECORD}
let once = false;
document.getElementById('save').addEventListener('mouseenter', () => { if (once) return; once = true; document.body.insertAdjacentHTML('beforeend', '<div class="private" id="secret"></div>'); });
</script></body></html>`;

// ---------------------------------------------------------------- the server: what arrived
const got = []; const heard = new Map();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(t); };
  if (u.pathname === '/hold') return page(HOLD(u.searchParams.get('on')));
  if (u.pathname === '/drag') return page(DRAG(u.searchParams.get('mode') ?? 'none'));
  if (u.pathname === '/over') return page(OVER);
  if (u.pathname.startsWith('/api/')) {
    const what = u.pathname.slice(5); got.push(what);
    heard.get(what)?.(); heard.delete(what);
    res.writeHead(200); return res.end('ok');
  }
  res.writeHead(404); res.end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const hear = (what) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error(`the page did not tell ${what}`)), 10_000); heard.set(what, () => { clearTimeout(t); ok(); }); });
const presses = (list) => list.filter((x) => /^(mousedown|mouseup|click|dblclick|contextmenu|wheel)-/.test(x));
let n = 0;

// ---------------------------------------------------------------- N144-01: a cancel while the look is held by the page
{
  const r = await rawServer({ prefix: 'fq-hover-cancel-' });
  let id = 10;
  const call = async (name, args) => { const k = ++id; const p = r.answer(k); r.write(r.tool(k, name, args)); return r.textOf(await p); };
  const cancelled = async (name, path, step, on, expectPresses) => {
    await call('open', { url: `${base}${path}&case=${++n}` });
    const f = /Visual frame (V-[0-9a-f]{8})/.exec(await call('screenshot', { visual: true }))?.[1];
    check(`${name}: a frame is given`, !!f);
    got.length = 0;
    const k = ++id;
    const told = hear(`held-${on}`);
    r.write(r.tool(k, 'act', { steps: [{ ...step, point: { frame: f, x: 400, y: 130 } }] }));
    await told; // the pointer arrived (or the first click did), and the page holds its main thread: the look waits
    r.write(r.notify('notifications/cancelled', { requestId: k, reason: 'test' }));
    await settle(BUSY_MS + 1500); // the page answers again, and whatever the server still sends arrives
    const list = presses(got.splice(0));
    check(`${name}: after the cancel, nothing more was pressed (${expectPresses.join(',') || 'nothing'} before it)`, list.join() === expectPresses.join(), list.join() || 'nothing');
    // the lane works afterwards
    const after = await call('snapshot', {});
    has(`…${name}: the lane answers afterwards`, after, 'Hold');
  };
  await cancelled('R77 a click cancelled while the page holds the look under the pointer', '/hold?on=move', { do: 'click' }, 'move', []);
  await cancelled('R77 a right click, the same', '/hold?on=move', { do: 'rightclick' }, 'move', []);
  await cancelled('R77 a scroll, the same', '/hold?on=move', { do: 'scroll', value: 'down 100' }, 'move', []);
  await cancelled('R78 a double click cancelled while the page holds the look after its first click', '/hold?on=click', { do: 'dblclick' }, 'click', ['mousedown-go', 'mouseup-go', 'click-go']);
  // the control: the same page, no cancel: the click waits for the look and is sent
  await call('open', { url: `${base}/hold?on=move&case=${++n}` });
  const f = /Visual frame (V-[0-9a-f]{8})/.exec(await call('screenshot', { visual: true }))?.[1];
  got.length = 0;
  const out = await call('act', { steps: [{ do: 'click', point: { frame: f, x: 400, y: 130 } }] });
  has('control: no cancel, the page holds the look for a while: the click is sent once the page answers', out, 'PASSED 1/1');
  await settle(300);
  check('…control: it arrived once', presses(got.splice(0)).join() === 'mousedown-go,mouseup-go,click-go');
  await r.close();
}

// ---------------------------------------------------------------- N144-06: what the pointer at the start of a drag brings about
{
  const s = await connect({ prefix: 'fq-hover-', config: { privacy: { maskSelectors: ['.private'] } } });
  const drag = async (mode) => {
    await s.call('open', { url: `${base}/drag?mode=${mode}&case=${++n}` });
    const f = frameOf(await s.raw('screenshot', { visual: true }));
    got.length = 0;
    const out = await s.call('act', { steps: [{ do: 'drag', point: { frame: f.id, x: 150, y: 300 }, to: { x: 750, y: 300 } }] });
    await settle(250);
    return { out, list: presses(got.splice(0)) };
  };
  for (const [mode, what] of [['pw', 'a password field on the path'], ['sel', 'an element of privacy.maskSelectors that takes no clicks, on the path'],
    ['thin', 'such an element one pixel wide on the path'], ['movein', 'a password field that moves onto the path'], ['atend', 'a password field over the end'],
    ['swap', 'another thing at the end of the drag'], ['scroll', 'the page scrolls (the start is fixed and stays under the pointer)']]) {
    const { out, list } = await drag(mode);
    check(`R87/R88 the pointer at the start of a drag brings ${what}: no button goes down`, list.length === 0, `${list.join()}\n${out}`);
    has(`…${mode}: said as the pointer having moved, nothing pressed`, out, 'input may have run', 'nothing was pressed');
    lacks(`…${mode}: never as a drag that was sent`, out, 'PASSED', 'dragged');
    console.log(`# ${mode}: ${(out.split('\n').find((l) => /input may have run/.test(l)) ?? '').trim().slice(0, 260)}`);
  }
  for (const mode of ['look', 'none']) {
    const { out, list } = await drag(mode);
    has(`R88 control (${mode}): the drag is sent whole`, out, 'PASSED 1/1', 'dragged');
    check(`…control (${mode}): pressed at the start and released at the end`, list.join() === 'mousedown-start,mouseup-end,click-body', list.join() || 'nothing');
  }
  // the click: the pointer brings a covered element that takes no clicks over the button. The click goes to the same
  // button the image showed (checked by identity); whether a cover that takes no clicks is looked for there is shown
  {
    await s.call('open', { url: `${base}/over?case=${++n}` });
    const f = frameOf(await s.raw('screenshot', { visual: true }));
    got.length = 0;
    const out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 400, y: 130 } }] });
    await settle(250);
    console.log(`# observed: a click where the pointer brings a covered element that takes no clicks over the button: ${presses(got.splice(0)).join() || 'nothing pressed'} · ${out.split('\n')[0]}`);
  }
  await s.close();
}

srv.close();
process.exit(done() ? 1 : 0);
