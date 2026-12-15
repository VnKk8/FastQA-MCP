import test from 'node:test';
import assert from 'node:assert/strict';
import { jpegPixels, computeContext, stopCompute } from '../dist/compute.js';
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
