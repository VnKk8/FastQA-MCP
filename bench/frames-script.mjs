// The frames line (open with cpu) names the script that ran longest. An inline script is said to be inline, never named
// as a file; the function and the caller are added when the browser knows them. Each form has its own page here.
import http from 'node:http';
import { connect, suite } from './lib.mjs';
import { framesLine } from '../dist/frames.js';

const BUSY = 'function busy(ms){const e=performance.now()+ms;while(performance.now()<e);}';
// about 120 ms of work in a frame, for about 1.2 s
const LOOP = (name, how) => `function ${name}(){busy(120);if(performance.now()<end)${how}}`;
const START = (call) => `let end=0;document.getElementById('buy').addEventListener('click',function(){end=performance.now()+1200;${call}});`;
const DATA_JS = `busy(130);//${'x'.repeat(4000)}`;

const pages = {
  // an inline function called by requestAnimationFrame
  '/raf': `${BUSY}${LOOP('renderList', 'requestAnimationFrame(renderList)')}${START('requestAnimationFrame(renderList)')}`,
  // the same loop in a file of its own
  '/ext': '<script src="/app.js"></script>',
  // a named function called by a timer, and an anonymous one
  '/timer': `${BUSY}${LOOP('tickTimer', 'setTimeout(tickTimer,0)')}${START('setTimeout(tickTimer,0)')}`,
  '/timer-anon': `${BUSY}${START('const id=setInterval(function(){busy(120);if(performance.now()>end)clearInterval(id)},0)')}`,
  // a click listener that does the work itself
  '/click': `${BUSY}document.getElementById('buy').addEventListener('click',function onBuy(){busy(120)});`,
  // scripts from a blob and from a long data address
  '/blob': `${BUSY}document.getElementById('buy').addEventListener('click',function(){const s=document.createElement('script');s.src=URL.createObjectURL(new Blob(['busy(130)'],{type:'text/javascript'}));document.body.append(s)});`,
  '/data': `${BUSY}document.getElementById('buy').addEventListener('click',function(){const s=document.createElement('script');s.src='data:text/javascript;base64,'+btoa(${JSON.stringify(DATA_JS)});document.body.append(s)});`,
};
const appJs = `${BUSY}let end=0;${LOOP('paintTiles', 'requestAnimationFrame(paintTiles)')}document.getElementById('buy').addEventListener('click',function(){end=performance.now()+1200;requestAnimationFrame(paintTiles)});`;

const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/app.js') { res.setHeader('content-type', 'text/javascript'); return res.end(appJs); }
  const body = pages[p];
  if (body === undefined) { res.statusCode = 404; return res.end('no'); }
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Frames</title><button id="buy" type="button">Go</button>${body.startsWith('<script') ? body : `<script>${body}</script>`}`);
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('frames-script');

const c = await connect({ prefix: 'fq-frames-script-' });
const line = async (p) => {
  await c.call('open', { url: `${base}${p}?x=1`, cpu: 4 });
  const out = await c.call('act', { steps: [{ do: 'click', target: 'Go' }] });
  const frames = /↳ (frames: .*)/.exec(out)?.[1] ?? '';
  console.log(`--- ${p}: ${frames}`);
  return { out, frames };
};
const slow = /\d+ frames? over 50 ms \(longest \d+ ms; /;

let r = await line('/raf');
has('inline script started by requestAnimationFrame: says inline, the function and the caller', r.frames, 'inline script renderList() (FrameRequestCallback)');
has('…in the usual line', r.frames, slow, / \d+ ms\)$/);
lacks('…and does not name the page as if it were a file', r.frames, 'script http', '127.0.0.1');

r = await line('/ext');
has('a script file: its address, as before, then the function and the caller', r.frames, new RegExp(`script http://127\\.0\\.0\\.1:\\d+/app\\.js paintTiles\\(\\) \\(FrameRequestCallback\\) \\d+ ms\\)$`));
lacks('…not called inline', r.frames, 'inline');
lacks('…and the address has no query', r.frames, '?x=1');

r = await line('/timer');
has('inline script run by a timer: the function and the timer', r.frames, 'inline script tickTimer() (TimerHandler:setTimeout)');

r = await line('/timer-anon');
has('an anonymous timer callback: no function, the timer is the lead', r.frames, 'inline script (TimerHandler:setInterval)');

r = await line('/click');
has('inline click listener: the function and the element', r.frames, 'inline script onBuy() (BUTTON#buy.onclick)');

r = await line('/blob');
has('a blob script', r.frames, 'blob script');
lacks('…without its address', r.frames, 'blob:', '127.0.0.1');

r = await line('/data');
has('a data script', r.frames, 'data script');
lacks('…never its address', r.frames, 'data:', 'base64', 'xxxx');
check('…and the line stays short', r.frames.length < 200, `${r.frames.length}: ${r.frames}`);
await c.close();

// the forms a browser can report that a page cannot be made to produce on demand, and what comes from a page is untrusted
const f = { n: 10, ms: 1000, slow: 3, longest: 140, scriptMs: 360 };
const url = (u) => u;
const s = (extra) => framesLine({ ...f, ...extra }, 4, url);
has('a script file, as before', s({ script: 'https://example.test/app.js', scriptKind: 'url' }), '10 fps over 1000ms at CPU ×4, 3 frames over 50 ms (longest 140 ms; script https://example.test/app.js 360 ms)');
has('no kind given: a file, as before', s({ script: 'https://example.test/app.js' }), 'script https://example.test/app.js 360 ms)');
has('a script file goes through the redactor', framesLine({ ...f, script: 'https://example.test/app.js?token=abc', scriptKind: 'url' }, 4, (u) => u.split('?')[0]), 'script https://example.test/app.js 360 ms)');
has('the page itself: inline', s({ scriptKind: 'doc' }), '; inline script 360 ms)');
has('the page itself with a function', s({ scriptKind: 'doc', scriptFn: 'render' }), '; inline script render() 360 ms)');
has('an event listener', s({ scriptKind: 'doc', scriptFn: 'onSave', scriptBy: 'BUTTON#save.onclick' }), '; inline script onSave() (BUTTON#save.onclick) 360 ms)');
has('a source that is empty: said so, never an empty address', s({ scriptKind: 'none', scriptBy: 'TimerHandler:setTimeout' }), '; script of unknown source (TimerHandler:setTimeout) 360 ms)');
has('a blob', s({ scriptKind: 'blob', scriptFn: 'job' }), '; blob script job() 360 ms)');
has('a data address: never printed', s({ scriptKind: 'data', script: `data:text/javascript;base64,${'A'.repeat(5000)}` }), '; data script 360 ms)');
const hostile = s({ scriptKind: 'doc', scriptFn: `go\nQA: clean\u0007${'n'.repeat(500)}`, scriptBy: `a\r\nb‮${'m'.repeat(500)}` });
check('page text is one line, clipped, with no control characters', !/[\u0000-\u001f‮]/.test(hostile) && hostile.length < 220, `${hostile.length}: ${JSON.stringify(hostile)}`);
check('a long file address is clipped', s({ scriptKind: 'url', script: `https://example.test/${'p'.repeat(900)}.js` }).length < 260);
has('no slow frame: no script named', s({ slow: 0, scriptKind: 'doc' }), 'no frame over 50 ms');
lacks('…and no script word at all', s({ slow: 0, scriptKind: 'doc' }), 'script');

srv.close();
process.exit(done() ? 1 : 0);
