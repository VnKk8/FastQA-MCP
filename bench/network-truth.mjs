// A response is judged by what the page did with it, not by its status alone: an answer of 200 that is not what the page
// asked for (an HTML error page, a sign-in page, a bot check, a cut body) where the page wanted JSON. End to end over real
// MCP stdio, with its own servers: the app on 127.0.0.1 (first party) and another host, "localhost" (third party).
//
// What is checked, per case and per way of reading:
//   finding  the page read the answer as JSON and the parse failed (fetch .json(), XMLHttpRequest responseType "json")
//   mark     no parse was seen, but the request's Accept asked for JSON and the answer was text/html (network view, and a
//            note on the QA line when JSON was all the request accepted)
//   silent   a healthy call, a deliberate text read, an empty body, an abort, a navigation, a call the page never reads
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { check, has, lacks, done } = suite('network-truth');

const RULE = 'NET-UNPARSED';
const NOTE = 'asked for JSON and got text/html';

const doc = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
/** a page that runs `script` when it loads and writes what it got into its status line */
const page = (title, script, body = '') => doc(title, `<h1>${title}</h1><p role="status" id="st">loading</p>${body}<script>
const st = document.getElementById('st');
const say = (t) => { st.textContent = t; };
(async () => { ${script} })();
</script>`);

const ERROR_PAGE = doc('Database unavailable', '<h1>Service temporarily unavailable</h1><p>The database server is not reachable. Reference 4471-private.</p>');
const SIGN_IN = doc('Sign in', '<h1>Sign in</h1><form><label>Email <input name="email"></label><button>Continue</button></form>');
const BOT_CHECK = doc('Just a moment', '<h1>Checking your browser</h1><p>This takes a few seconds.</p>');
const JSON_OK = '{"items":[{"id":1,"name":"Ridge trail"},{"id":2,"name":"Lake loop"}]}';

let ext = ''; // the third-party origin, known once both servers listen

// Stand-ins for the two common libraries: they send the same headers and parse the same way.
// axios-style: Accept "application/json, text/plain, */*"; JSON.parse is tried on every text answer and the raw string is kept when it fails.
const AXIOS_LIKE = `const client = (url) => new Promise((resolve, reject) => {
  const x = new XMLHttpRequest(); x.open('GET', url); x.setRequestHeader('Accept', 'application/json, text/plain, */*');
  x.onloadend = () => { let data = x.responseText; try { data = JSON.parse(data); } catch { /* silent: the string is the data */ } x.status >= 200 && x.status < 300 ? resolve({ data, status: x.status }) : reject(new Error('status ' + x.status)); };
  x.send();
});`;
// jQuery-style dataType "json": Accept "application/json, text/javascript, */*; q=0.01"; a parse error goes to the error callback.
const JQUERY_LIKE = `const ajax = (url) => new Promise((resolve) => {
  const x = new XMLHttpRequest(); x.open('GET', url); x.setRequestHeader('Accept', 'application/json, text/javascript, */*; q=0.01'); x.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
  x.onload = () => { try { resolve({ ok: true, data: JSON.parse(x.responseText) }); } catch { resolve({ ok: false, error: 'parsererror' }); } };
  x.send();
});`;
const XHR_JSON = `const xhrJson = (url) => new Promise((resolve) => { const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'json'; x.onloadend = () => resolve(x.response); x.send(); });`;
const XHR_TEXT = `const xhrText = (url, accept) => new Promise((resolve) => { const x = new XMLHttpRequest(); x.open('GET', url); if (accept) x.setRequestHeader('Accept', accept); x.onloadend = () => resolve(x.responseText); x.send(); });`;

const pages = {
  // ------------------------------------------------------------------------------------------------ reported: a finding
  // the real case: the first server answers 502, the fallback answers 200 with an HTML error page; the page catches the
  // parse error and logs nothing
  '/p/fallback-broken': () => page('Trail map', `let data = null;
for (const url of ['${ext}/down', '${ext}/api/html/fallback']) { try { const r = await fetch(url); if (!r.ok) continue; data = await r.json(); break; } catch { /* try the next server */ } }
say(data ? 'trails: ' + data.items.length : 'done');`),
  '/p/first-html': () => page('Invoices', `let n = 'none'; try { n = (await (await fetch('/api/html/first')).json()).items.length; } catch { /* caught, nothing logged */ } say('done ' + n);`),
  '/p/signin-direct': () => page('Orders', `let n = 'none'; try { n = (await (await fetch('/api/signin/orders')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/signin-redirect': () => page('Reports', `let n = 'none'; try { n = (await (await fetch('/api/moved/reports')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/bot-check': () => page('Prices', `let n = 'none'; try { n = (await (await fetch('/api/check/prices')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/bot-check-403': () => page('Stock', `let n = 'none'; try { n = (await (await fetch('/api/blocked/stock')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/cut': () => page('Cut short', `let n = 'none'; try { n = (await (await fetch('/api/cut/known')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/cut-mid': () => page('Cut in a value', `let n = 'none'; try { n = (await (await fetch('/api/cutmid/known')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/xhr-json': () => page('XHR json', `${XHR_JSON} const d = await xhrJson('/api/html/xhrjson'); say('done ' + (d ? d.items.length : 'none'));`),
  '/p/post': () => page('Save', `let ok = 'no'; try { ok = (await (await fetch('/api/html/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' })).json()).ok; } catch {} say('done ' + ok);`),
  '/p/uncaught': () => page('Uncaught', `say('started'); const r = await fetch('/api/html/uncaught'); const d = await r.json(); say('done ' + d.items.length);`),
  // the failing read on a page that replaced Promise with a subclass, patched then() and wraps fetch and json() itself
  '/p/patched-fail': () => page('Patched, failing', `const NativePromise = window.Promise; window.Promise = class Poly extends NativePromise {};
const nativeThen = NativePromise.prototype.then; let thens = 0; NativePromise.prototype.then = function (...a) { thens++; return nativeThen.apply(this, a); };
const nativeFetch = window.fetch; window.fetch = (...a) => nativeFetch(...a);
const nativeJson = Response.prototype.json; Response.prototype.json = function () { return nativeJson.call(this); };
let got = 'none'; try { got = (await (await fetch('/api/html/patchedfail')).json()).items.length; } catch (e) { got = e.name; }
say('done ' + got + ' thens ' + thens);`),
  // the body arrives two seconds after its headers: after the result of the open step was returned
  // every copy of the answer is read as JSON and fails: no copy is left to read another way
  '/p/clone-both': () => page('Both copies', `const r = await fetch('/api/html/cloneboth'); let n = 'none'; try { n = (await r.clone().json()).items.length; } catch { try { n = (await r.json()).items.length; } catch { /* caught */ } } say('done ' + n);`),
  '/p/slow': () => page('Slow body', `say('waiting'); let n = 'none'; try { n = (await (await fetch('/api/slowhtml/late')).json()).items.length; } catch {} say('done ' + n);`),
  '/p/frame': () => page('Framed', `say('done');`, '<iframe src="/p/frame-inner" title="inner"></iframe>'),
  '/p/frame-inner': () => page('Inner', `let n = 'none'; try { n = (await (await fetch('/api/html/inframe')).json()).items.length; } catch {} say('done ' + n);`),
  // ------------------------------------------------------------------------------------------------ marked, not judged
  '/p/text-parse-accept': () => page('Text then parse, Accept JSON', `let n = 'none'; try { n = JSON.parse(await (await fetch('/api/html/textaccept', { headers: { Accept: 'application/json' } })).text()).items.length; } catch {} say('done ' + n);`),
  '/p/xhr-text-accept': () => page('XHR text, Accept JSON', `${XHR_TEXT} let n = 'none'; try { n = JSON.parse(await xhrText('/api/html/xhraccept', 'application/json')).items.length; } catch {} say('done ' + n);`),
  '/p/jquery-like': () => page('jQuery style', `${JQUERY_LIKE} const r = await ajax('/api/html/jq'); say('done ' + (r.ok ? r.data.items.length : r.error));`),
  '/p/axios-like': () => page('axios style', `${AXIOS_LIKE} const r = await client('/api/html/ax'); say('done ' + typeof r.data);`),
  '/p/worker': () => page('Worker', `const w = new Worker('/worker.js'); say('done ' + await new Promise((r) => { w.onmessage = (e) => r(e.data); }));`),
  '/p/empty-unknown': () => page('Empty, size unknown', `const d = await (await fetch('/api/emptychunked/a')).json().catch(() => null); say('done ' + d);`),
  // ------------------------------------------------------------------------------------------------ silent
  '/s/text-parse': () => page('Text then parse', `let n = 'none'; try { n = JSON.parse(await (await fetch('/api/html/textplain')).text()).items.length; } catch {} say('done ' + n);`),
  '/s/xhr-text': () => page('XHR text', `${XHR_TEXT} let n = 'none'; try { n = JSON.parse(await xhrText('/api/html/xhrplain')).items.length; } catch {} say('done ' + n);`),
  '/s/fragment': () => page('Fragment', `document.body.insertAdjacentHTML('beforeend', await (await fetch('/frag.html')).text()); say('done');`),
  '/s/healthy': () => page('Healthy', `const d = await (await fetch('/api/json/healthy')).json(); say('done ' + d.items.length);`),
  '/s/fallback-works': () => page('Trail map', `let data = null;
for (const url of ['${ext}/down', '${ext}/api/json/fallback']) { try { const r = await fetch(url); if (!r.ok) continue; data = await r.json(); break; } catch {} }
say(data ? 'trails: ' + data.items.length : 'done');`),
  // try JSON first, take the text when that fails: the page keeps a copy of the answer for it, and gets its data
  '/s/try-json-then-text': () => page('Note', `const r = await fetch('/api/plain/note'); let v; try { v = (await r.clone().json()).text; } catch { v = await r.text(); } say('done ' + v);`),
  '/s/try-json-then-copy': () => page('Note', `const r = await fetch('/api/plain/copy'); const c = r.clone(); let v; try { v = (await r.json()).text; } catch { v = await c.text(); } say('done ' + v);`),
  '/s/clone': () => page('Clone', `const r = await fetch('/api/json/clone'); const a = await r.clone().json(); const b = await r.json(); say('done ' + (a.items.length + b.items.length));`),
  '/s/abort': () => page('Abort', `const c = new AbortController(); const r = await fetch('/api/hold/abort', { signal: c.signal }); const p = r.json().then(() => 'parsed', (e) => e.name); setTimeout(() => c.abort(), 60); say('done ' + await p);`),
  '/s/navigate': () => page('Leaving', `const r = await fetch('/api/hold/leave'); r.json().catch(() => {}); setTimeout(() => { location.replace('/s/healthy-after'); }, 60); say('leaving');`),
  '/s/healthy-after': () => page('Arrived', `const d = await (await fetch('/api/json/after')).json(); say('arrived ' + d.items.length);`),
  '/s/analytics': () => page('Analytics', `fetch('${ext}/collect', { method: 'POST', mode: 'no-cors', body: 'v=1' }).catch(() => {}); say('done');`),
  '/s/empty': () => page('Empty', `const a = await (await fetch('/api/nocontent/a', { method: 'DELETE' })).json().catch(() => null); const b = await (await fetch('/api/empty/b')).json().catch(() => null);
const c = await (await fetch('/api/json/head', { method: 'HEAD' })).json().catch(() => null); say('done ' + a + b + c);`),
  '/s/envelope': () => page('Refund', `const d = await (await fetch('/api/envelope/refund')).json(); say('done ' + d.success);`),
  '/s/mislabelled': () => page('Mislabelled', `const d = await (await fetch('/api/mislabelled/a')).json(); ${XHR_JSON} const e = await xhrJson('/api/mislabelled/b'); say('done ' + (d.items.length + e.items.length));`),
  '/s/xhr-json-ok': () => page('XHR json ok', `${XHR_JSON} const d = await xhrJson('/api/json/xhr'); const e = await xhrJson('/api/empty/xhr'); say('done ' + d.items.length + e);`),
  // part 2: what a page weighs. A stylesheet, two scripts (one without a declared size), an image and a JSON call
  '/w/page': () => doc('Heavy', `<link rel="stylesheet" href="/w/site.css"><h1>Heavy</h1><img src="/w/photo.png" alt="A photo" width="10" height="10">
<script src="/w/app.js"></script><script src="/w/stream.js"></script><script>fetch('/api/json/weight').then((r) => r.json());</script>`),
  // a page that patches fetch, wraps and subclasses Response, and watches unhandled rejections: all must work as without fastqa
  '/s/patched': () => page('Patched', `const out = [];
const nativeFetch = window.fetch; let calls = 0;
window.fetch = function (...a) { calls++; return nativeFetch.apply(this, a); };
const nativeJson = Response.prototype.json; let jsons = 0;
Response.prototype.json = function () { jsons++; return nativeJson.call(this); };
class Wrapped extends Response { async json() { return { wrapped: await super.json() }; } }
const r1 = await fetch('/api/json/patched'); const p1 = r1.json();
out.push(p1 instanceof Promise, p1.constructor === Promise, (await p1).items.length === 2, r1.bodyUsed === true);
const r2 = await fetch('/api/json/patched'); const c = r2.clone();
out.push((await c.json()).items.length === 2, r2.bodyUsed === false, (await r2.text()).length > 10);
const w = new Wrapped(await (await fetch('/api/json/patched')).text(), { status: 200, headers: { 'content-type': 'application/json' } });
out.push((await w.json()).wrapped.items.length === 2);
out.push(await new Response('<p>not json</p>').json().then(() => false, (e) => e instanceof SyntaxError && /not valid JSON|Unexpected token/.test(e.message)));
const r3 = await fetch('/api/json/patched'); await r3.text();
out.push(await r3.json().then(() => false, (e) => e instanceof TypeError));
out.push(await Response.prototype.json.call({}).then(() => false, (e) => e instanceof TypeError));
out.push(calls === 4 && jsons === 6);
out.push(Response.prototype.json.length === 0 && XMLHttpRequest.prototype.send.length === 0);
const x = new XMLHttpRequest(); x.open('GET', '/api/json/patched'); x.responseType = 'json';
out.push(await new Promise((r) => { x.onload = () => r(x.response.items.length === 2); x.send(); }));
// a page that patches then() (as zone.js does) sees no call it would not see without fastqa
const nativeThen = Promise.prototype.then; let thens = 0;
Promise.prototype.then = function (...a) { thens++; return nativeThen.apply(this, a); };
try { const d = await (await fetch('/api/json/patched')).json(); out.push(d.items.length === 2 && thens === 0); } finally { Promise.prototype.then = nativeThen; }
say(out.every(Boolean) ? 'patched ok ' + out.length : 'patched BROKEN ' + out.map((v, i) => (v ? '' : i)).join(' '));`),
};

const handler = (cors) => (req, res) => {
  const u = new URL(req.url, 'http://x');
  const extra = cors ? { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } : {};
  const send = (code, type, body, more = {}) => { res.writeHead(code, { ...(type ? { 'content-type': type } : {}), 'content-length': Buffer.byteLength(body), ...extra, ...more }); res.end(body); };
  /** no content-length: the size is not declared */
  const chunked = (code, type, body) => { res.writeHead(code, { 'content-type': type, ...extra }); res.end(body); };
  if (req.method === 'OPTIONS') return send(204, '', '');
  const p = u.pathname;
  if (!cors && pages[p]) return send(200, 'text/html', pages[p]());
  if (p === '/worker.js') return send(200, 'text/javascript', `fetch('/api/html/worker', { headers: { Accept: 'application/json' } }).then((r) => r.json()).then((d) => postMessage('items ' + d.items.length), () => postMessage('none'));`);
  if (p === '/w/site.css') return send(200, 'text/css', `h1 { color: #224; }\n/* ${'x'.repeat(2960)} */`);
  if (p === '/w/app.js') return send(200, 'text/javascript', `window.app = 1; // ${'x'.repeat(51980)}`);
  if (p === '/w/stream.js') return chunked(200, 'text/javascript', `window.stream = 1; // ${'x'.repeat(9000)}`);
  if (p === '/w/photo.png') return send(200, 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  if (p === '/frag.html') return send(200, 'text/html', '<section><h2>Latest news</h2><p>Nothing new today.</p></section>');
  if (p === '/signin') return send(200, 'text/html', SIGN_IN);
  if (p === '/down') return send(502, 'text/html', doc('Bad gateway', '<h1>502 Bad Gateway</h1>'));
  if (p === '/collect') return send(200, 'text/html', 'ok');
  if (p.startsWith('/api/html/')) return send(200, 'text/html; charset=utf-8', ERROR_PAGE);
  if (p.startsWith('/api/slowhtml/')) { res.writeHead(200, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(ERROR_PAGE), ...extra }); res.flushHeaders(); setTimeout(() => res.end(ERROR_PAGE), 2000); return; }
  if (p.startsWith('/api/plain/')) return send(200, 'text/plain', 'saved at noon');
  if (p.startsWith('/api/json/')) return send(200, 'application/json', JSON_OK);
  if (p.startsWith('/api/signin/')) return send(200, 'text/html', SIGN_IN);
  if (p.startsWith('/api/moved/')) { res.writeHead(302, { location: '/signin?next=' + encodeURIComponent(p), 'content-length': 0, ...extra }); return res.end(); }
  if (p.startsWith('/api/check/')) return send(200, 'text/html', BOT_CHECK);
  if (p.startsWith('/api/blocked/')) return send(403, 'text/html', BOT_CHECK);
  if (p.startsWith('/api/cut/')) return send(200, 'application/json', JSON_OK.slice(0, 10)); // {"items":[
  if (p.startsWith('/api/cutmid/')) return send(200, 'application/json', JSON_OK.slice(0, 30)); // ends inside a string
  if (p.startsWith('/api/empty/')) return send(200, 'application/json', '');
  if (p.startsWith('/api/emptychunked/')) return chunked(200, 'application/json', '');
  if (p.startsWith('/api/nocontent/')) { res.writeHead(204, extra); return res.end(); }
  if (p.startsWith('/api/envelope/')) return send(200, 'application/json', '{"success":false,"error":"declined-private-88"}');
  if (p.startsWith('/api/mislabelled/')) return send(200, 'text/html', JSON_OK);
  // headers and the start of a body that never ends: the page aborts it, or leaves
  if (p.startsWith('/api/hold/')) { res.writeHead(200, { 'content-type': 'application/json', ...extra }); res.write('{"items":['); req.on('close', () => res.destroy()); return; }
  send(404, 'text/plain', 'not found');
};
const listen = (srv, host) => new Promise((r) => { srv.keepAliveTimeout = 60000; host ? srv.listen(0, host, r) : srv.listen(0, r); });
const app = http.createServer(handler(false));
const other = http.createServer(handler(true));
await listen(app, '127.0.0.1');
await listen(other); // every interface: "localhost" may resolve to ::1
const base = `http://127.0.0.1:${app.address().port}`;
ext = `http://localhost:${other.address().port}`;
const extHost = `localhost:${other.address().port}`;

const qaLine = (out) => out.split('\n').filter((l) => /^QA:|^ {2}F-|^ {2}→|^ {2}\+/.test(l)).join('\n');
/** NET_SHOW=1 prints a few results as they are, for reading */
const show = (title, text) => { if (process.env.NET_SHOW) console.log(`--- ${title} ---\n${text}\n---`); };
const s = await connect({ prefix: 'fq-net-' });
const open = async (path) => s.call('open', { url: `${base}${path}` });
const network = (path) => s.call('evidence', { view: 'network', path, limit: 100 });
const row = (net, path) => net.split('\n').find((l) => l.includes(path)) ?? '';

// ================================================================================================= findings
{
  // 1. the real case: 502, then a fallback that answers 200 with an HTML error page (third party)
  const out = await open('/p/fallback-broken');
  console.log('--- the result for the real case ---\n' + qaLine(out) + '\n---');
  has('real case: the 200 text/html answer the page could not parse is a finding on the QA line', out, /^QA: 1 new candidate finding/m, RULE,
    `GET ${extHost}/api/html/fallback answered 200 text/html; the page read it as JSON and could not parse it`);
  has('real case: third party, so the lowest severity that is shown', out, new RegExp(`F-\\d+ LOW ${RULE}`));
  has('real case: the impact is a hypothesis and says the console is clean', out, 'no error was logged after it', '(not verified)');
  has('real case: a safe next check that reads the page', out, /Next: [^\n]*snapshot/);
  has('real case: the 502 of the first server is still said, not judged', out, '1 third-party request failed (not judged)');
  lacks('real case: nothing from the body is shown', out, 'Database unavailable', '4471-private', 'Service temporarily');
  const net = await network('/api/html/fallback');
  has('real case: the row is marked in the network view', row(net, '/api/html/fallback'), '→ 200 text/html, read as JSON: not parsed', 'third-party');
  const f = await s.call('evidence', { view: 'findings', path: '/api/html/fallback', details: true });
  has('real case: the finding detail says the body was not captured, and why', f, 'body: not captured (capture-off)');
  lacks('real case: the detail shows nothing from the body either', f, 'Database unavailable', '4471-private');
  show('real case: network view', net); show('real case: finding detail', f);
}
{
  const out = await open('/p/first-html');
  has('first party: the same failure is MEDIUM', out, new RegExp(`F-\\d+ MEDIUM ${RULE} GET /api/html/first answered 200 text/html; the page read it as JSON and could not parse it`));
  has('first party: tied to the open step', out, /A-\d+ goto/);
}
{
  const out = await open('/p/signin-direct');
  has('sign-in page, direct: reported', out, `${RULE} GET /api/signin/orders answered 200 text/html; the page read it as JSON and could not parse it`);
  lacks('sign-in page: its title is not shown', qaLine(out), 'Sign in');
}
{
  const out = await open('/p/signin-redirect');
  has('sign-in page after a redirect: reported with the call that was redirected', out, `${RULE} GET /api/moved/reports was redirected to /signin, which answered 200 text/html; the page read it as JSON and could not parse it`);
  has('redirect: the row of the final answer is marked', row(await network('/signin'), 'GET /signin'), '→ 200 text/html, read as JSON: not parsed');
}
{
  const out = await open('/p/bot-check');
  has('bot check answering 200: reported, and the hypothesis names a bot check', out, `${RULE} GET /api/check/prices answered 200 text/html`, 'bot check');
  const out403 = await open('/p/bot-check-403');
  has('bot check answering 403: the status already says it failed (NET-4XX, informational like every 403)', `${out403}\n${await s.call('evidence', { view: 'findings', path: '/api/blocked/stock' })}`, '1 info', 'NET-4XX', 'GET /api/blocked/stock returned 403');
  lacks('bot check answering 403: not reported a second time', out403, RULE);
}
{
  const out = await open('/p/cut');
  has('cut JSON with a declared size: reported as ended early', out, `${RULE} GET /api/cut/known answered 200 application/json; the page read it as JSON and it ended before the JSON was complete (10 bytes)`);
  has('cut JSON: marked in the network view', row(await network('/api/cut/known'), '/api/cut/known'), '→ 200 application/json, read as JSON: ended early ·');
  const mid = await open('/p/cut-mid');
  has('JSON cut inside a value: the parser met something it could not read', mid, `${RULE} GET /api/cutmid/known answered 200 application/json; the page read it as JSON and could not parse it`);
}
{
  const out = await open('/p/xhr-json');
  has('XMLHttpRequest responseType "json": null for a body that is there is reported', out, `${RULE} GET /api/html/xhrjson answered 200 text/html; the page asked for JSON (XMLHttpRequest responseType "json") and got null`);
  has('XMLHttpRequest responseType "json": marked', row(await network('/api/html/xhrjson'), '/api/html/xhrjson'), '→ 200 text/html, read as JSON: null');
}
{
  const out = await open('/p/post');
  has('a write: reported, and the next check never submits again', out, `${RULE} POST /api/html/save answered 200 text/html`, 'without submitting it again');
}
{
  const out = await open('/p/uncaught');
  has('an uncaught parse error still reaches the page as before (JS-EXCEPTION)', out, 'JS-EXCEPTION', /Unexpected token|not valid JSON/);
  has('uncaught: the failed call is reported too', out, `${RULE} GET /api/html/uncaught`);
  lacks('uncaught: "no error was logged" is not claimed', out, 'no error was logged after it');
}
{
  const out = await open('/p/patched-fail');
  has('a page with its own Promise, then(), fetch and json() patches: the failure is still reported', out, `${RULE} GET /api/html/patchedfail answered 200 text/html`);
  has('patched page: it got the same SyntaxError, and its then() saw no extra call', out, 'done SyntaxError thens 0');
}
{
  const out = await open('/p/slow');
  lacks('slow body: nothing is said before the body is there', out, RULE);
  const later = await s.call('act', { steps: [{ do: 'wait', value: '2600' }, { do: 'expect_text', value: 'done none' }] });
  has('slow body: the finding is made when the parse fails and shown in the next result, marked late', later, new RegExp(`${RULE} GET /api/slowhtml/late answered 200 text/html[^\\n]*late`));
}
{
  const out = await open('/p/clone-both');
  has('a clone and the answer itself both fail to parse: reported once the last copy failed', out, `${RULE} GET /api/html/cloneboth answered 200 text/html; the page read it as JSON and could not parse it`, 'done none');
  has('…and the row is marked as not parsed', row(await network('/api/html/cloneboth'), '/api/html/cloneboth'), '→ 200 text/html, read as JSON: not parsed');
  lacks('…without the note of a copy kept', row(await network('/api/html/cloneboth'), '/api/html/cloneboth'), 'unread copy');
}
{
  const out = await open('/p/frame');
  has('a call made in a first-party iframe is reported', out, `${RULE} GET /api/html/inframe answered 200 text/html`);
}

// ================================================================================================= marks
{
  const out = await open('/p/text-parse-accept');
  lacks('JSON.parse(await res.text()): the parse is not seen, so no finding', out, RULE);
  has('text + Accept: application/json: said on the QA line as not judged', out, `1 call ${NOTE} (not judged; evidence {view:"network"})`);
  has('text + Accept: marked in the network view', row(await network('/api/html/textaccept'), '/api/html/textaccept'), '→ 200 text/html, Accept asks for JSON');
}
{
  const out = await open('/p/xhr-text-accept');
  lacks('XHR + JSON.parse(responseText): no finding', out, RULE);
  has('XHR text + Accept: application/json: said as not judged', out, `1 call ${NOTE} (not judged`);
  has('XHR text + Accept: marked', row(await network('/api/html/xhraccept'), '/api/html/xhraccept'), '→ 200 text/html, Accept asks for JSON');
}
{
  const out = await open('/p/jquery-like');
  lacks('jQuery-style dataType json: no finding', out, RULE);
  has('jQuery-style: JSON is all it accepts at full weight: said as not judged', out, `1 call ${NOTE} (not judged`, 'done parsererror');
  has('jQuery-style: marked', row(await network('/api/html/jq'), '/api/html/jq'), '→ 200 text/html, Accept asks for JSON');
  show('jQuery-style: result and row', qaLine(out) + '\n' + row(await network('/api/html/jq'), '/api/html/jq'));
}
{
  const out = await open('/p/axios-like');
  lacks('axios-style: no finding, and no note (its Accept is sent with every call and allows anything)', out, RULE, NOTE);
  has('axios-style: the page got the raw string', out, 'done string');
  has('axios-style: still marked in the network view', row(await network('/api/html/ax'), '/api/html/ax'), '→ 200 text/html, Accept names JSON');
}
{
  const out = await open('/p/worker');
  lacks('a call made in a worker: the parse is not seen there, so no finding', out, RULE);
  has('worker: the header evidence is still said', out, `1 call ${NOTE} (not judged`, 'done none');
  has('worker: marked', row(await network('/api/html/worker'), '/api/html/worker'), '→ 200 text/html, Accept asks for JSON');
}
{
  const out = await open('/p/empty-unknown');
  lacks('an empty body of undeclared size: empty and cut short cannot be told apart, so no finding', out, RULE);
  has('empty, size unknown: marked only', row(await network('/api/emptychunked/a'), '/api/emptychunked/a'), '→ 200 application/json, read as JSON: ended early (empty or cut short)');
}

// ================================================================================================= silent
// a session of its own: with no earlier lead open, a quiet result must say "clean"
const q = await connect({ prefix: 'fq-net-quiet-' });
const quietNetwork = (path) => q.call('evidence', { view: 'network', path, limit: 100 });
const silent = async (name, path, ...expect) => {
  const out = await q.call('open', { url: `${base}${path}` });
  lacks(`${name}: no finding and no note`, out, RULE, NOTE);
  has(`${name}: QA is clean and the page worked`, out, /^QA: clean/m, ...expect);
  return out;
};
{
  await silent('JSON.parse(await res.text()) without an Accept header', '/s/text-parse', 'done none');
  lacks('text without Accept: the row is not marked', row(await quietNetwork('/api/html/textplain'), '/api/html/textplain'), 'text/html');
  await silent('XHR + JSON.parse(responseText) without an Accept header', '/s/xhr-text', 'done none');
  await silent('an HTML fragment read with .text()', '/s/fragment', 'Latest news');
  lacks('fragment: the row is not marked', row(await quietNetwork('/frag.html'), '/frag.html'), 'text/html');
  await silent('.json() on a healthy JSON answer', '/s/healthy', 'done 2');
  await silent('res.clone().json() that succeeds', '/s/clone', 'done 4');
  await silent('try res.clone().json(), then res.text(): the page got its data', '/s/try-json-then-text', 'done saved at noon');
  has('…the row says the parse failed with a copy kept, not judged', row(await quietNetwork('/api/plain/note'), '/api/plain/note'), '→ 200 text/plain, read as JSON: not parsed, with an unread copy kept (not judged');
  await silent('try res.json(), then the text of a clone made before', '/s/try-json-then-copy', 'done saved at noon');
  await silent('.json() on an aborted request', '/s/abort', 'done AbortError');
  await silent('.json() on a call the page leaves by navigating', '/s/navigate', 'arrived 2');
  await silent('a third-party analytics call the page never reads', '/s/analytics', 'done');
  await silent('.json() on an empty 204, on an empty 200 (content-length 0) and on a HEAD answer', '/s/empty', 'done nullnullnull');
  lacks('empty with a declared size of 0: not even marked', await quietNetwork('/api/empty/b'), 'read as JSON');
  await silent('JSON whose shape is an error (200 with success false): not read without payload capture', '/s/envelope', 'done false');
  await silent('JSON sent with a text/html label, read with .json() and XHR responseType json', '/s/mislabelled', 'done 4');
  await silent('XHR responseType json: healthy JSON, and null for an empty body', '/s/xhr-json-ok', 'done 2null');
}
{
  const out = await q.call('open', { url: `${base}/s/fallback-works` });
  lacks('502 then a fallback that works: no content finding', out, RULE, NOTE);
  has('fallback works: the page has its data and the 502 is said, not judged', out, 'trails: 2', '1 third-party request failed (not judged)');
  lacks('fallback works: the row is not marked', row(await quietNetwork('/api/json/fallback'), '/api/json/fallback'), 'read as JSON');
}
{
  const out = await silent('a page that patches fetch, wraps and subclasses Response', '/s/patched', 'patched ok 15');
  lacks('patched page: nothing broke', out, 'BROKEN');
  has('the quiet session ends without a single finding of any status', await q.call('evidence', { view: 'findings', status: 'all' }), /^No findings in session/);
}
await q.close();

// ================================================================================================= the whole session
{
  const all = await s.call('evidence', { view: 'findings', status: 'all', limit: 100 });
  const ids = all.split('\n').filter((l) => l.includes(RULE)).map((l) => /answered|redirected/.test(l) ? l.replace(/^.*?(GET|POST) /, '$1 ').split(' ').slice(0, 2).join(' ') : l).sort();
  const want = [`GET ${extHost}/api/html/fallback`, 'GET /api/html/first', 'GET /api/signin/orders', 'GET /api/moved/reports', 'GET /api/check/prices', 'GET /api/cut/known', 'GET /api/cutmid/known', 'GET /api/html/xhrjson', 'POST /api/html/save', 'GET /api/html/uncaught', 'GET /api/html/patchedfail', 'GET /api/slowhtml/late', 'GET /api/html/cloneboth', 'GET /api/html/inframe'].sort();
  check('the session holds exactly the expected findings of this rule', JSON.stringify(ids) === JSON.stringify(want), `got ${JSON.stringify(ids)}\nwant ${JSON.stringify(want)}`);
  lacks('nothing from any response body is in the findings', all, 'Database unavailable', '4471-private', 'declined-private-88', 'Checking your browser');
}
await s.close();

// ================================================================================================= with payload capture
{
  // capture allowed for this origin: a short excerpt of the answer (its title) is added to the finding's evidence
  const c = await connect({ prefix: 'fq-net-cap-', config: { capture: { payloads: 'json', allowedOrigins: [base] } } });
  const out = await c.call('open', { url: `${base}/p/first-html` });
  has('capture on: still a finding', out, `${RULE} GET /api/html/first`);
  lacks('capture on: the excerpt is not on the QA line', out, 'Database unavailable');
  const f = await c.call('evidence', { view: 'findings', path: '/api/html/first', details: true });
  has('capture on: the detail shows the title of the answer, bounded', f, /body: captured \d+ bytes excerpt "Database unavailable"/);
  lacks('capture on: never the rest of the body', f, '4471-private');
  show('capture on: finding detail', f);
  const env = await c.call('open', { url: `${base}/s/envelope` });
  has('capture on: an error envelope with 200 is the existing ENVELOPE-ERROR lead', env, 'ENVELOPE-ERROR');
  await c.close();
}
// ================================================================================================= part 2: weight
{
  const w = await connect({ prefix: 'fq-net-weight-' });
  await w.call('open', { url: `${base}/w/page` });
  const sum = await w.call('evidence', { view: 'summary' });
  const weight = sum.split('\n').find((l) => l.startsWith('weight:')) ?? '';
  const largest = sum.split('\n').find((l) => l.startsWith('largest:')) ?? '';
  has('weight: totals by resource type from the declared content-length', weight, 'script 2 ≥52 kB (1 unknown)', 'stylesheet 1 3.0 kB', 'image 1 70 B', /fetch 1 \d+ B/, /document 1 \d+ B/);
  has('weight: the total says "at least" because one answer declared no size', weight, /^weight: ≥\d+ kB \(1 unknown\) in 6 answers \(content-length as declared: the size on the wire\)/);
  has('weight: the three largest answers, largest first', largest, /^largest: 52 kB script \/w\/app\.js · 3\.0 kB stylesheet \/w\/site\.css · \d+ B /);
  lacks('weight: an answer without a declared size is never given one', largest, 'stream.js');
  show('weight', weight + '\n' + largest);
  await w.close();
}
// ================================================================================================= part 3: the path a call was sent to
{
  // A booking list whose buttons call the API by booking number. Calls are grouped by route (/api/bookings/{id}) for
  // counting; a result names each by the path it was sent to, and a group of different paths by its route and how many
  // paths it holds, so that "{id}" is never read as what the page sent.
  const list = doc('Bookings', `<h1>Bookings</h1><p role="status" id="st"></p><label>Code <input id="code"></label>
<button type="button" onclick="call('POST', '/api/bookings/3/cancel')">Cancel 3</button>
<button type="button" onclick="call('GET', '/api/bookings/7')">Load 7</button>
<button type="button" onclick="call('GET', '/api/bookings/7'); call('GET', '/api/bookings/7')">Load 7 twice</button>
<button type="button" onclick="for (const n of [1, 2, 3]) call('GET', '/api/bookings/' + n)">Load three</button>
<button type="button" onclick="call('POST', '/api/bookings/4/cancel'); call('POST', '/api/bookings/5/cancel')">Cancel 4 and 5</button>
<button type="button" onclick="call('GET', '/api/codes/' + document.getElementById('code').value)">Check code</button>
<button type="button" onclick="call('GET', '/api/orders/550e8400-e29b-41d4-a716-446655440000/items')">Open order</button>
<button type="button" onclick="call('GET', '/api/files/9f86d081884c7d659a2feaa0c55ad015')">Open file</button>
<button type="button" onclick="call('GET', '/api/carts/550e8400-e29b-41d4-a716-446655440000'); call('GET', '/api/carts/7c9e6679-7425-40de-944b-e07fc1f90ae7')">Open two carts</button>
<script>const call = (m, u) => fetch(u, { method: m }).then((r) => { document.getElementById('st').textContent = m + ' ' + r.status; });</script>`);
  const bk = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/list') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(list); }
    if (/^\/api\/bookings\/\d+\/cancel$/.test(p)) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"failed"}'); }
    if (/^\/api\/orders\/[\w-]+\/items$/.test(p)) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"failed"}'); }
    if (/^\/api\/(files|carts)\/[\w-]+$/.test(p)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    if (/^\/api\/(bookings|codes)\/\w+$/.test(p)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => bk.listen(0, '127.0.0.1', r));
  bk.keepAliveTimeout = 120_000;
  const bb = `http://127.0.0.1:${bk.address().port}`;
  const b = await connect({ prefix: 'fq-net-paths-' });
  const bact = (steps) => b.call('act', { steps, snapshot: 'none' });
  await b.call('open', { url: `${bb}/list` });
  let out = await bact([{ do: 'click', target: 'Cancel 3' }]);
  has('path: a failed call is said by the path it was sent to', out, /✓ click "Cancel 3" \(\d+ms\)\n  ↳ POST \/api\/bookings\/3\/cancel 500 \d+ms/);
  has('path: …and so is its finding', out, 'NET-5XX POST /api/bookings/3/cancel returned 500');
  lacks('path: …no number replaced', out, '{id}');
  out = await bact([{ do: 'click', target: 'Load 7' }]);
  has('path: a passed call too', out, /↳ GET \/api\/bookings\/7 200 \d+ms/);
  out = await bact([{ do: 'click', target: 'Load 7 twice' }]);
  has('path: the same call twice is counted under its path', out, '↳ GET /api/bookings/7 200 ×2');
  lacks('path: …which is one path', out, 'different paths', '{id}');
  out = await bact([{ do: 'click', target: 'Load three' }]);
  has('path: calls to different paths of one route are folded, and the line says they went to different paths', out, '↳ GET /api/bookings/{id} 200 ×3 (3 different paths)');
  out = await bact([{ do: 'click', target: 'Cancel 4 and 5' }]);
  has('path: …failed ones the same', out, '↳ POST /api/bookings/{id}/cancel 500 ×2 (2 different paths)');
  const f = await b.call('evidence', { view: 'findings' });
  has('path: a finding that holds calls to different paths names the route and how many paths', f, 'POST /api/bookings/{id}/cancel returned 500 (3 different paths)');
  lacks('path: …and no longer the path of its first call', f, 'POST /api/bookings/3/cancel returned');
  has('path: the findings view finds it by a path that was sent and by its route', await b.call('evidence', { view: 'findings', path: '/api/bookings/5/cancel' }), '(3 different paths)');
  has('path: …by its route too', await b.call('evidence', { view: 'findings', path: '/api/bookings/{id}/cancel' }), '(3 different paths)');
  // expect_request: the path that was sent, and the route a result names
  out = await bact([{ do: 'click', target: 'Load 7' }, { do: 'expect_request', target: 'GET /api/bookings/7', value: '200' }, { do: 'expect_request', target: 'GET /api/bookings/{id}', value: '200' }, { do: 'expect_request', target: '/api/bookings/{n}', value: '2xx' }]);
  has('path: expect_request matches the path that was sent and the route with its placeholder', out, /^PASSED 4\/4/);
  out = await bact([{ do: 'click', target: 'Load 7' }, { do: 'expect_request', target: 'GET /api/orders/{id}', value: '200', timeout: 500 }]);
  has('path: …and a route that no call matches still fails', out, /^FAILED at step 2\/2/, 'no GET request matching "/api/orders/{id}"');
  // a long id (a UUID, a hash) costs tokens in every line and says nothing more there: a result cuts it to its first and
  // last 4 characters; the evidence views keep it whole, as a bug report needs it
  out = await bact([{ do: 'click', target: 'Open order' }]);
  has('path: a long id is cut in the step line', out, /↳ GET \/api\/orders\/550e…0000\/items 500 \d+ms/);
  has('path: …and in the title of its finding', out, 'NET-5XX GET /api/orders/550e…0000/items returned 500');
  lacks('path: …whole nowhere in the result', out, '550e8400-e29b-41d4-a716-446655440000');
  has('path: the network view keeps the whole path', await b.call('evidence', { view: 'network', path: '/api/orders/' }), '/api/orders/550e8400-e29b-41d4-a716-446655440000/items');
  has('path: …and so does the findings view', await b.call('evidence', { view: 'findings', path: '/api/orders/550e8400-e29b-41d4-a716-446655440000/items' }), 'GET /api/orders/550e8400-e29b-41d4-a716-446655440000/items returned 500');
  out = await bact([{ do: 'click', target: 'Open file' }, { do: 'expect_request', target: 'GET /api/files/9f86d081884c7d659a2feaa0c55ad015', value: '200' }, { do: 'expect_request', target: 'GET /api/files/{hash}', value: '200' }]);
  has('path: a long hash is cut the same way', out, /↳ GET \/api\/files\/9f86…d015 200 \d+ms/);
  has('path: …and expect_request with the whole path, or its route, passes', out, /^PASSED 3\/3/);
  out = await bact([{ do: 'click', target: 'Open two carts' }]);
  has('path: two long ids of one route read as two paths', out, '↳ GET /api/carts/{uuid} 200 ×2 (2 different paths)');
  out = await bact([{ do: 'click', target: 'Load 7' }]);
  has('path: a short id stays as sent', out, /↳ GET \/api\/bookings\/7 200 \d+ms/);
  // a value the user passed as a secret is masked in the path, as it is everywhere
  out = await bact([{ do: 'fill', target: 'Code', value: '{{password}}' }, { do: 'click', target: 'Check code' }]);
  has('path: a secret in the path is masked as before', out, /↳ GET \/api\/codes\/\{\{password\}\} 200/);
  lacks('path: …never shown', out, 'secret123');
  // a route as an expect_request target is replayed and exported alike
  await b.call('open', { url: `${bb}/list` });
  await bact([{ do: 'click', target: 'Load 7' }, { do: 'expect_request', target: 'GET /api/bookings/{id}', value: '200' }]);
  has('path: the flow is saved', await b.call('flow', { action: 'save', name: 'paths' }), 'Saved');
  has('path: its replay passes', await b.call('flow', { action: 'run', name: 'paths' }), '1/1 flows passed');
  has('path: its export keeps the route as the target', await b.call('flow', { action: 'export', name: 'paths' }), 'expectRequest("GET /api/bookings/{id}", "200")');
  const { writeFileSync } = await import('node:fs');
  const { exec } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const path = await import('node:path');
  writeFileSync(path.join(b.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  const run = await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${b.dir}/playwright.config.mjs"`, { cwd: b.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })
    .then((x) => ({ ok: true, text: x.stdout }), (e) => ({ ok: false, text: `${e.stdout}${e.stderr}` }));
  check('path: …and the exported spec passes, matching the route there too', run.ok && /1 passed/.test(run.text), run.text);
  await b.close();
  bk.close();
}
// quality off: nothing is installed in the page and nothing is reported
{
  const off = await connect({ prefix: 'fq-net-off-', env: { FASTQA_QUALITY: 'off' } });
  const out = await off.call('open', { url: `${base}/p/first-html` });
  lacks('quality off: no finding', out, RULE, 'QA:');
  await off.close();
}

app.close(); other.close();
app.closeAllConnections?.(); other.closeAllConnections?.();
process.exit(done() ? 1 : 0);
