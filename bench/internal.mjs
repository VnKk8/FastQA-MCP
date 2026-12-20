import test from 'node:test';
import assert from 'node:assert/strict';
import { jpegPixels, computeContext, stopCompute, withImagePage } from '../dist/compute.js';
import { acceptsForms, answerOf, nativeForm, formOf, refuseQuestion } from '../dist/ask.js';
import { Marks, checkPlace, checkKey } from '../dist/marks.js';

test('bounded JPEG dimensions, progressive, truncated and invalid lengths',()=>{
  const header = Buffer.from('ffd8ffe000040102ffc0000b0801e0028001011100ffd9','hex');
  assert.equal(jpegPixels(header),640*480);
  header[9]=0xc2;
  assert.equal(jpegPixels(header),640*480);
  for(let n=0;n<header.length;n++) assert.equal(jpegPixels(header.subarray(0,n)),undefined);
  for(const size of [0,1,7,65535]){
    header.writeUInt16BE(size,10);
    assert.equal(jpegPixels(header),undefined);
  }
});
test('form capabilities, invalid and unavailable forms',async()=>{
  for(const c of [{},{form:{}},{form:{},url:{}}]) assert.ok(acceptsForms(c));
  for(const c of [undefined,{url:{}},true,[],{form:null},{form:false}]) assert.ok(!acceptsForms(c));
  const q={message:'Label?'};
  for(const answer of [undefined,false,5,{},'x'.repeat(2001)]) assert.equal(answerOf({action:'accept',content:{answer}},q),undefined);
  assert.equal(answerOf({action:'accept',content:{answer:''}},q).answer,'');
  for(const action of ['decline','cancel']) assert.equal(answerOf({action},q).action,action);
  assert.ok(refuseQuestion({...q,choices:['one','one']}));
  const bad=await nativeForm({elicit:async()=>{throw new Error('test')}},formOf(q));
  assert.equal(bad.error,'Form transport failed');
});
test('ordered repeated parameters and explicit record containers',()=>{
  const u='https://example.org/a';
  assert.equal(checkPlace(u+'?b=1&a=2&utm_source=t'),checkPlace(u+'?a=2&b=1'));
  assert.notEqual(checkPlace(u+'?id=A&id=B'),checkPlace(u+'?id=B&id=A'));
  const key=within=>checkKey({do:'expect_text',value:'paid',within},'Status',u);
  assert.notEqual(key('Invoice A'),key('Invoice B'));
  assert.equal(key('Invoice A'),key('Invoice A'));
  const m = new Marks();
  const url = u + '?id=privateone#privatetwo';
  m.ran(checkPlace(url),false,()=>({url,steps:['Open '+url]}));
  assert.doesNotMatch(JSON.stringify(m.dump()),/privateone|privatetwo/);
});
test('unknown or attached browser is never used for internal work',async()=>{
  const app={newContext(){throw Error('visible context')}};
  const [a,b]=await Promise.all([computeContext(app),computeContext(app)]);
  try{
    assert.notEqual(a,b);
    assert.equal(a.browser(),b.browser());
    const page=await a.newPage();
    await page.evaluate(()=>{window.localCanary=1});
    assert.equal(await (await b.newPage()).evaluate(()=>window.localCanary),undefined);
    await assert.rejects(computeContext(app,AbortSignal.abort()));
  }finally{await Promise.all([a.close(),b.close()]);await stopCompute(4000)}
  assert.equal(a.browser().isConnected(),false);
});

test('image work: one page is kept between uses, shared, never in an unknown browser, and made again when it is gone', async () => {
  const app = { newContext() { throw Error('visible context'); } };
  try {
    const seen = [];
    const one = await withImagePage(app, undefined, async (page) => { seen.push(page); return 'a'; });
    const two = await withImagePage(app, undefined, async (page) => { seen.push(page); return 'b'; });
    assert.deepEqual([one, two], ['a', 'b']);
    assert.equal(seen[0], seen[1], 'the same page is used again');
    assert.equal(seen[0].url(), 'about:blank');
    const both = await Promise.all([withImagePage(app, undefined, async (p) => p), withImagePage(app, undefined, async (p) => p)]);
    assert.equal(both[0], both[1], 'work at the same time shares it');
    assert.equal(seen[0].context().browser().contexts().length, 1, 'one context for all of it');
    // a call that was cancelled does no work, and work that fails gives its own error and leaves the page
    let ran = false;
    await assert.rejects(withImagePage(app, AbortSignal.abort(), async () => { ran = true; }));
    assert.equal(ran, false);
    await assert.rejects(withImagePage(app, undefined, async () => { throw new Error('work failed'); }), /work failed/);
    assert.equal(await withImagePage(app, undefined, async (p) => p), seen[0]);
    // a page that went away is not used: another is made
    await seen[0].context().close();
    const again = await withImagePage(app, undefined, async (page) => page);
    assert.notEqual(again, seen[0]); assert.equal(again.isClosed(), false);
    // the helper is stopped (as at shutdown): the kept page goes with it, and the next use starts both again
    const old = again.context().browser();
    await stopCompute(4000);
    assert.equal(old.isConnected(), false);
    const fresh = await withImagePage(app, undefined, async (page) => page);
    assert.notEqual(fresh.context().browser(), old); assert.equal(fresh.isClosed(), false);
  } finally { await stopCompute(4000); }
});
test('image work: a kept page whose process crashed is not used again', { timeout: 40_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  try {
    const page = await withImagePage(app, undefined, async (p) => p);
    // the page's process dies while work is under way: the driver still calls the page open
    const crashed = new Promise((ok) => page.once('crash', ok));
    await assert.rejects(withImagePage(app, undefined, async (p) => {
      const s = await p.context().newCDPSession(p);
      s.send('Page.crash').catch(() => {});
      await crashed;
      return p.evaluate(() => 1, undefined);
    }));
    assert.equal(page.isClosed(), false, 'a crashed page is still "open" to the driver');
    const next = await withImagePage(app, undefined, async (p) => [p, await p.evaluate(() => 1 + 1)]);
    assert.notEqual(next[0], page, 'another page is made');
    assert.equal(next[1], 2, 'and it works');
    // (the crashed one is closed in the background: nothing of it stays)
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(next[0].context().browser().contexts().length, 1);
  } finally { await stopCompute(4000); }
});
// R59: work that never ends must not hold its caller for ever, and a caller that was cancelled is let go at once
test('image work: a cancelled call ends while its work is still under way (R59)', { timeout: 30_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
  try {
    const ctl = new AbortController();
    const stalled = withImagePage(app, ctl.signal, (p) => p.evaluate(() => new Promise(() => {})));
    setTimeout(() => ctl.abort(), 300);
    const got = await settles(stalled, 3000);
    assert.ok(got instanceof Error, `a cancelled call is rejected, not left waiting: ${got}`);
    // work of another caller on the same page is not ended by that, and the page serves on
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
  } finally { await stopCompute(4000); }
});
test('image work: work that never ends is given up after its bound, and its page is not used again (R59)', { timeout: 30_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
  try {
    const first = await withImagePage(app, undefined, async (p) => p);
    const got = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => new Promise(() => {})), 600), 4000);
    assert.ok(got instanceof Error && /did not end/.test(got.message), `given up with a reason: ${got instanceof Error ? got.message : got}`);
    const next = await withImagePage(app, undefined, async (p) => [p, await p.evaluate(() => 1 + 1)]);
    assert.notEqual(next[0], first, 'a page whose work did not end is not trusted with the next piece');
    assert.equal(next[1], 2);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(next[0].context().browser().contexts().length, 1, 'and nothing of it stays');
  } finally { await stopCompute(4000); }
});
// R58: a kept page that died while nothing used it is taken away when it is found, not when its idle time runs out
test('image work: a kept page that crashed while idle is disposed of when the next work finds it (R58)', { timeout: 30_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  try {
    const page = await withImagePage(app, undefined, async (p) => p);
    const crashed = new Promise((ok) => page.once('crash', ok));
    (await page.context().newCDPSession(page)).send('Page.crash').catch(() => {});
    await crashed;
    const next = await withImagePage(app, undefined, async (p) => p);
    assert.notEqual(next, page);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(next.context().browser().contexts().length, 1, 'the crashed one is gone well before its idle time');
  } finally { await stopCompute(4000); }
});
// R57: many pieces of work at once on the one page: each gets the answer to its own images
test('image work: thirty comparisons at once, of images of their own colours and sizes, each get their own answer (R57)', { timeout: 60_000 }, async () => {
  const { samePixels } = await import('../dist/visual-watch.js');
  const { chromium } = await import('playwright');
  const app = { newContext() { throw Error('visible context'); } };
  const b = await chromium.launch(); const tab = await b.newPage();
  const jpeg = async (w, h, colour) => Buffer.from(await tab.evaluate(async ({ w, h, colour }) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, w, h); const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }, { w, h, colour }), 'base64');
  try {
    const colours = ['#c0392b', '#19a88f', '#2c3e50', '#f1c40f', '#8e44ad', '#ecf0f1'];
    const images = await Promise.all(colours.map((c, i) => jpeg(200 + i * 40, 120 + i * 30, c)));
    const twins = await Promise.all(colours.map((c, i) => jpeg(200 + i * 40, 120 + i * 30, c === '#ecf0f1' ? '#ecf0f0' : c))); // other bytes, the same picture
    const other = await Promise.all(colours.map((c, i) => jpeg(200 + i * 40, 120 + i * 30, colours[(i + 1) % colours.length])));
    const jobs = []; const want = [];
    for (let round = 0; round < 5; round++) for (let i = 0; i < colours.length; i++) {
      const area = [{ x: 10, y: 10, w: 80, h: 60, strict: true }];
      const kind = (round + i) % 3;
      // the same picture in other bytes · another colour at the same size · another size
      if (kind === 0) { jobs.push(samePixels(app, images[i], await jpeg(200 + i * 40, 120 + i * 30, colours[i]), area)); want.push(true); }
      else if (kind === 1) { jobs.push(samePixels(app, images[i], other[i], area)); want.push(false); }
      else { jobs.push(samePixels(app, images[i], images[(i + 1) % colours.length], area)); want.push(false); }
    }
    void twins;
    assert.deepEqual(await Promise.all(jobs), want);
  } finally { await b.close(); await stopCompute(4000); }
});
test('image work: the kept page is closed when nothing used it for a while', { timeout: 40_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  try {
    const page = await withImagePage(app, undefined, async (p) => p);
    await new Promise((r) => setTimeout(r, 8_000));
    assert.equal(page.isClosed(), false);
    assert.equal(await withImagePage(app, undefined, async (p) => p), page, 'a use starts the time anew');
    await new Promise((r) => setTimeout(r, 17_000));
    assert.equal(page.isClosed(), true, 'closed after fifteen seconds without a use');
  } finally { await stopCompute(4000); }
});
// M4: the kept page is still being made (its browser starting) when the call is cancelled: the caller is let go then
test('image work: a cancelled call ends while the kept page is still being made', { timeout: 30_000 }, async () => {
  const app = { newContext() { throw Error('visible context'); } };
  const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
  try {
    await stopCompute(4000); // no helper browser: the first use starts one, which takes far longer than the wait below
    const ctl = new AbortController(); let ran = false;
    const call = withImagePage(app, ctl.signal, async () => { ran = true; });
    setTimeout(() => ctl.abort(), 10);
    const got = await settles(call, 120);
    assert.ok(got instanceof Error, `a call cancelled while the page is made is rejected at once: ${got}`);
    assert.equal(ran, false, 'and its work never runs');
    // the page that was being made serves the next call
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
  } finally { await stopCompute(4000); }
});
// M2: a page that draws its rows anew gives them new refs: what is kept of the lines shown stays bounded all the same
test('lines shown: rows drawn anew with new refs do not grow what is kept without end', async () => {
  const { Session } = await import('../dist/session.js');
  const s = new Session();
  let ref = 0;
  for (let round = 0; round < 40; round++) s.noteShown(Array.from({ length: 2000 }, (_, i) => `e${++ref} button "Row ${i}"`));
  assert.ok(s.shownLines.size <= 2000, `lines without refs: ${s.shownLines.size}`);
  assert.ok(s.shownExact.size <= 42_000, `lines with refs: ${s.shownExact.size}`);
});
// M1: how long the lines of a page take to be folded grows with how many there are, not with its square
test('foldLines: 10,000 and 60,000 lines with one line in every row', async () => {
  const { foldLines } = await import('../dist/util/text.js');
  for (const n of [10_000, 60_000]) {
    const lines = []; for (let i = 0; i < n / 2; i++) lines.push(`Row ${i}`, 'Edit');
    const t = performance.now(); const out = foldLines(lines); const ms = performance.now() - t;
    assert.ok(ms < 100, `${n} lines took ${ms.toFixed(1)} ms`);
    assert.equal(out.reduce((a, [, k]) => a + k, 0), n, 'every line is counted');
  }
});

test('form ownership, bounded capacity and expiry use the original question',async()=>{
  const { askLater, takeAnswer, clearQuestions, giveUpWaiting, matchesCall } = await import('../dist/ask.js');
  const q = { message:'Label?' }, call = { script:'one' };
  const ctx = { call, form:true, modern:true };
  const responses = { ask:{action:'accept', content:{answer:'blue'}} };
  let ended = 0;
  const make = lane => askLater(ctx,'run',lane,'R-1',formOf(q),q,()=>{ended++}).requestState;
  const clock = Date.now, t = clock();
  try {
    Date.now = () => t;
    const first = make('l0');
    const current = make('l0');
    await giveUpWaiting(first);
    assert.equal(ended,0);
    const reply = {...ctx,state:current,responses};
    assert.equal(matchesCall(reply,{script:'two'}),false);
    assert.ok(takeAnswer(reply,'elsewhere').refused);
    for(let i=1;i<64;i++) make('l'+i);
    assert.throws(()=>make('overflow'),/Too many/);
    assert.equal(takeAnswer(reply,'l0').owner,q);
    assert.ok(takeAnswer(reply,'l0').refused);
    const expiring=make('l0');
    Date.now=()=>t+600001;
    assert.ok(takeAnswer({...reply,state:expiring},'l0').refused);
    await giveUpWaiting(expiring);
    await giveUpWaiting(expiring);
    assert.equal(ended,1);
  } finally {
    Date.now=clock;
    for(let i=0;i<64;i++) clearQuestions('l'+i);
  }
});
