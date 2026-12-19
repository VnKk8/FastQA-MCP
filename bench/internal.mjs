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
