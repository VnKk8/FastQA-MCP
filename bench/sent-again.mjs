// "Sent again" on a failed call (FQA-179): the note `· sent again …s later and answered …` under a NET-4XX/5XX finding
// tells that the page sent the same call once more after it failed (a retry that may have succeeded). A later step of
// the test that sends the same form again is the test's own submission, not the page's retry, and is not said so.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

let tries = 0; let dataTries = 0;
const page = (retry) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Form</title></head><body><h1>Note</h1>
<label for="n">Name</label> <input id="n"> <button id="b">Save</button> <button id="w">Slow</button><p id="m" role="status"></p><script>
document.getElementById('w').onclick = () => { fetch('/api/slow'); };
const send = () => fetch('/api/note', { method: 'POST', body: document.getElementById('n').value });
document.getElementById('b').onclick = async () => {
  const r = await send(); document.getElementById('m').textContent = r.ok ? 'Saved.' : 'Not saved.';
  ${retry ? "if (!r.ok) setTimeout(async () => { const again = await send(); document.getElementById('m').textContent = again.ok ? 'Saved on a second try.' : 'Not saved.'; }, 300);" : ''}
};
</script></body></html>`;
// /plain: an empty name is refused, a name is saved. /flaky: every other call is refused, whatever it holds.
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/data') { dataTries++; res.writeHead(dataTries === 1 ? 500 : 200, { 'content-type': 'application/json' }); res.end('{}'); return; }
  if (u.pathname === '/retryget') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Data</title></head><body><h1>Data</h1><button id="g" disabled>Go</button><p id="m"></p><script>
const load = async () => { const r = await fetch('/api/data'); if (r.ok) document.getElementById('g').disabled = false; else setTimeout(load, 700); };
document.getElementById('g').onclick = () => { document.getElementById('m').textContent = 'Went.'; };
load();
</script></body></html>`);
    return;
  }
  if (u.pathname === '/api/slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }, 4000); return; }
  if (u.pathname === '/api/note') {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => { tries++; const flaky = (req.headers.referer ?? '').includes('/flaky'); const ok = flaky ? tries % 2 === 0 : body.trim() !== '';
      res.writeHead(ok ? 201 : 422, { 'content-type': 'application/json' }); res.end(ok ? '{"ok":true}' : '{"error":"refused"}'); });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(u.pathname === '/flaky'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('sent-again');
const s = await connect({ prefix: 'fq-again-' });
const SAID = /sent again \d+(ms|\.\d+s|s) later and answered 201/;

// the test sends the refused form again, each time in a step of its own: no retry of the page
await s.call('open', { url: `${base}/plain`, fresh: true });
const a1 = await s.call('act', { steps: [{ do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Not saved.' }] });
has('control: the refused call is a finding', a1, /NET-4XX POST \/api\/note returned 422/);
const a2 = await s.call('act', { steps: [{ do: 'click', target: 'Save' }] });
has('control: the second refusal is the known finding seen again', a2, /F-001 LOW NET-4XX POST \/api\/note returned 422/);
lacks('the test\'s own second submission is not called a retry of the page', a2, /sent again/);
const a3 = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ada' }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved.' }] });
lacks('…nor its third, which succeeded', a3, /sent again/);

// the page itself sends the failed call again: said, with what came back
tries = 0;
await s.call('open', { url: `${base}/flaky`, fresh: true });
const f1 = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ada' }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved on a second try.' }] });
has('a retry of the page is still said, with its answer', f1, SAID);

// the page retries, then a later step of the test sends the form again (refused): the page's retry keeps its answer
const f2 = await s.call('act', { steps: [{ do: 'click', target: 'Save' }] });
has('page retry, then a later step of the test: the page\'s retry is still said with its own answer', f2, SAID);
lacks('…and the test\'s later step is not counted as one more try', f2, /more tries/);

// a slow request of an earlier step still in flight makes the correlation of the later submission ambiguous: it is
// still the test's own submission, not a retry of the page
await s.call('open', { url: `${base}/plain?slow=1`, fresh: true });
const sl = await s.call('act', { steps: [{ do: 'click', target: 'Save' }, { do: 'click', target: 'Slow' }, { do: 'click', target: 'Save' }] });
has('control: a slow request was in flight', sl, /GET \/api\/slow/);
lacks('a later submission correlated ambiguously is not called a retry of the page', sl, /sent again/);

// a step that sends the call twice itself (a double submit inside one click): its second call is the page's, and said
tries = 0;
await s.call('open', { url: `${base}/flaky`, fresh: true });
const d1 = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ada' }, { do: 'dblclick', target: 'Save' }] });
check('a double click: two calls were sent and refused, and the second is said as sent again', /NET-4XX/.test(d1) && /sent again/.test(d1), d1);
check('fixture: the server saw the calls', tries >= 2, String(tries));

// the page retries while a later step of the test only types: the call may be the page's or that step's. It is never
// hidden: said as sent again, or as a call during a typing step whose sender is not known
tries = 0; // the next call is refused, the page's retry is answered
await s.call('open', { url: `${base}/flaky`, fresh: true });
const t1 = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ada' }, { do: 'click', target: 'Save' }, { do: 'type', target: 'Name', value: ' Lovelace and a long text typed slowly enough to overlap the retry' }] });
check('a retry during a later typing step is not hidden', /sent again|while a later step of the test ran: sent by that step or by the page, not known/.test(t1), t1);

// the page sends a failed read again while the test's click still waits for its button: never hidden either
dataTries = 0;
await s.call('open', { url: `${base}/retryget`, fresh: true });
const g1 = await s.call('act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_text', value: 'Went.' }] });
const g2 = await s.call('evidence', { finding: 'F-001' });
check('a page retry while a later click waits is not hidden', /^PASSED/.test(g1) && /GET \/api\/data/.test(g2) && /sent again|while a later step of the test ran/.test(g2), g2);

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
