// The headed indicator, where it must be certain: a capture is called free of it only when the page itself said that
// none of this session's layers is left; a removal that was not confirmed is asked about again and stays "unknown"
// until it is; a draw that was asked before a removal is never made after it; and only what the session put into the
// page is ever taken away. The browser is a stand-in that answers as told; the last tests use a real page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Indicator, layerInPage, clearInPage, OFF_MAX_MS } from '../dist/indicator.js';

/** A page and its connection that record what they were asked. `clear`, `sweep`: what the page answers to a removal. */
const rig = ({ clear = () => 0, sweep = () => 0, world = async () => {} } = {}) => {
  const sent = []; const r = { sent, closed: false, clear, sweep };
  const s = {
    send: async (method, p) => {
      sent.push(method === 'Runtime.evaluate' ? (/function clearInPage/.test(p.expression) ? 'clear' : /function layerInPage/.test(p.expression) ? 'draw' : 'fade') : method);
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F' } } };
      if (method === 'Page.createIsolatedWorld') { await world(); return { executionContextId: 7 }; }
      if (/function clearInPage/.test(p.expression)) return { result: { value: await r.clear() } };
      return { result: { value: 'label' } };
    },
    detach: async () => {},
  };
  r.page = { isClosed: () => r.closed, context: () => ({ newCDPSession: async () => s }), evaluate: async () => { sent.push('sweep'); return r.sweep(); } };
  return r;
};
const tick = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
// The indicator's own timers never hold a process open (the server's connection does that). Here nothing else does,
// and a wait on one of them alone would end the test run early on some Node versions: one timer of the file's own.
const alive = setInterval(() => {}, 1000);
test.after(() => clearInterval(alive));

test('I01 a layer that is shown is taken away and confirmed before a capture', async () => {
  const r = rig(); const ind = new Indicator();
  assert.equal(await ind.clear(r.page), true); // none was ever drawn: nothing is asked of the page
  assert.deepEqual(r.sent, []);
  ind.show(r.page); await tick(); // the layer is in the page
  assert.equal(await ind.clear(r.page), true);
  assert.deepEqual(r.sent, ['Page.getFrameTree', 'Page.createIsolatedWorld', 'draw', 'clear']);
  assert.equal(ind.broken, false);
  assert.equal(ind.resume, true); // it comes back when the call has ended, without fading in
});

test('I02 a removal the page does not answer: not called gone, asked again, and gone once the page says so', { timeout: 20_000 }, async () => {
  let answer; const r = rig({ clear: () => new Promise((ok) => { answer = ok; }), sweep: () => undefined });
  const ind = new Indicator();
  ind.show(r.page); await tick(); // the layer is in the page
  const t0 = Date.now();
  assert.equal(await ind.clear(r.page), false);
  assert.ok(Date.now() - t0 >= OFF_MAX_MS - 50 && Date.now() - t0 < OFF_MAX_MS + 3000);
  assert.equal(ind.broken, true); // nothing more is drawn in this session
  assert.equal(await ind.clear(r.page), false); // still unknown at the next capture
  ind.show(r.page); await tick();
  assert.equal(r.sent.filter((x) => x === 'draw').length, 1);
  // another window of the session is not the page in doubt
  assert.equal(await ind.clear(rig().page), true);
  // the page answers at last: the removal that stood is done, and the doubt is over
  answer(0); await tick();
  assert.equal(await ind.clear(r.page), true);
});

test('I02 a page asked again that says none is left ends the doubt', { timeout: 20_000 }, async () => {
  const r = rig({ clear: () => new Promise(() => {}), sweep: () => 1 });
  const ind = new Indicator();
  ind.show(r.page); await tick(); // the layer is in the page
  assert.equal(await ind.clear(r.page), false);
  r.sweep = () => 0;
  assert.equal(await ind.clear(r.page), true);
  assert.equal(await ind.clear(r.page), true);
});

test('I03 a removal that leaves a layer behind is not confirmed', async () => {
  const r = rig({ clear: () => 1, sweep: () => 1 });
  const ind = new Indicator();
  ind.show(r.page); await tick(); // the layer is in the page
  assert.equal(await ind.clear(r.page), false);
  assert.equal(ind.broken, true);
  assert.deepEqual(r.sent.slice(-3), ['clear', 'sweep', 'sweep']); // its own world, then the page, then once more for the capture
  r.closed = true; // a page that is gone holds nothing
  assert.equal(await ind.clear(r.page), true);
});

test('I03 a connection that fails is answered by the page itself', async () => {
  const r = rig({ clear: () => { throw new Error('context destroyed'); }, sweep: () => 0 });
  const ind = new Indicator();
  ind.show(r.page); await tick(); // the layer is in the page
  assert.equal(await ind.clear(r.page), true);
  assert.equal(ind.broken, false);
});

test('I04 a draw asked before a removal is not made after it', async () => {
  let open; const r = rig({ world: () => new Promise((ok) => { open = ok; }) });
  const ind = new Indicator();
  ind.show(r.page); await tick();
  assert.deepEqual(r.sent, ['Page.getFrameTree', 'Page.createIsolatedWorld']); // its world is still being made
  const gone = ind.clear(r.page);
  open(); // the world is there now, after the removal was asked
  assert.equal(await gone, true);
  assert.equal(r.sent.includes('draw'), false);
  // and a layer taken away before the browser was asked at all is never drawn
  const q = rig(); const two = new Indicator();
  two.show(q.page);
  assert.equal(await two.clear(q.page), true);
  await tick();
  assert.equal(q.sent.includes('draw'), false);
});

test('I05 only a layer with the session\'s mark is replaced or taken away: an element of the page with the same name stays', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body><p>app</p></body></html>');
    // the application has an element of that name itself, and one that carries another session's mark
    await page.evaluate(() => { for (const m of ['', 'other']) { const e = document.createElement('fastqa-visual'); if (m) e.setAttribute('data-fqv', m); e.id = m || 'own'; document.documentElement.append(e); } });
    const count = () => page.evaluate(() => Array.from(document.documentElement.children).filter((e) => e.localName === 'fastqa-visual').map((e) => e.id || e.getAttribute('data-fqv')));
    const draw = (mark) => page.evaluate(`(${layerInPage})(${JSON.stringify({ ttl: 60_000, mark })})`);
    await draw('m1');
    assert.deepEqual(await count(), ['own', 'other', 'm1']);
    await draw('m1'); // drawn again: its own layer is replaced, nothing else
    assert.deepEqual(await count(), ['own', 'other', 'm1']);
    assert.equal(await page.evaluate(`(${clearInPage})("m1")`), 0);
    assert.deepEqual(await count(), ['own', 'other']);
    assert.equal(await page.evaluate(`(${clearInPage})("m1")`), 0); // none to take away: nothing is touched
    assert.deepEqual(await count(), ['own', 'other']);
  } finally { await browser.close(); }
});
