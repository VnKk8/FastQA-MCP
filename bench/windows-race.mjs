// A window that closes while a click on it is still being answered (R61). The browser driver then reports the click as
// failed, although its events may have reached the page: a picker that answers its opener and closes is the common case.
// The moment is made certain by a barrier: the handler of the click holds in a request the server keeps open, the
// window is closed from outside meanwhile, and the request is answered after. What is checked is what the result
// says, what reached the server, and that nothing is sent a second time.
import http from 'node:http';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('windows-race');
const html = (t, b) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title><link rel="icon" href="data:,"></head><body>${b}</body></html>`;
let held; let arrived; let receipts = 0;
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/api/picked') { receipts++; held = () => { r.writeHead(200); r.end('ok'); }; arrived?.(); return; }
  // answers its opener, then tells the server: the server's answer is the barrier
  if (u.pathname === '/picker') return r.end(html('Pick a customer', `<h1>Pick a customer</h1><button type="button" id="acme">Acme</button><button type="button" id="late" disabled>Later</button><script>
document.getElementById('acme').addEventListener('click', () => { window.opener.postMessage('customer=Acme', '*'); const x = new XMLHttpRequest(); x.open('POST', '/api/picked', false); try { x.send(); } catch {} });</script>`));
  r.end(html('App', `<h1>App</h1><p id="c">Customer: none</p><button type="button" onclick="window.open('/picker', 'picker', 'width=420,height=320')">Pick customer</button><script>addEventListener('message', (e) => { document.getElementById('c').textContent = 'Customer: ' + String(e.data).split('=')[1]; });</script>`));
}).listen(0);
await new Promise((r) => srv.once('listening', r)); srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;
const port = 9300 + Math.floor(Math.random() * 500);
const app = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
const s = await connect({ prefix: 'fq-race-', env: { FASTQA_CDP_URL: `http://127.0.0.1:${port}`, FASTQA_TIMEOUT_MS: '3000' } });
const outside = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const picker = () => outside.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('/picker'));
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the window closes while the click is being sent: its handler ran (the server has the receipt)
{
  receipts = 0;
  await s.call('open', { url: `${base}/?case=1`, fresh: true });
  const got = new Promise((r) => { arrived = r; });
  void got.then(async () => { await picker()?.close().catch(() => {}); setTimeout(() => held(), 150); });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Pick customer' }, { do: 'click', target: 'Acme' }, { do: 'expect_text', value: 'Customer: Acme' }] });
  check('the click reached the server once', receipts === 1, String(receipts));
  has('the step says what happened: the window closed while the click was being sent, and it may have run', out, '✗ click "Acme" — the window closed while the click was being sent', 'may have reached');
  lacks('…never as a failure of the browser or of the target', out, 'Target page, context or browser has been closed', 'No visible element');
  lacks('…and never as nothing sent', out, 'nothing was sent', 'refused before input');
  has('…the steps after it did not run, and can be run without the click', out, 'FAILED at step 2/3', 'the failed step is not run again');
  const id = /resume: "(B-\d+)"/.exec(out)?.[1];
  const rest = await s.call('act', { resume: id });
  has('the rest of the batch runs in the window that is left, and shows what the click did', rest, '✓ expect_text "Customer: Acme"');
  await settle(300);
  check('…and the click was not sent a second time', receipts === 1, String(receipts));
}

// ---- the counterpart: the window closes before any event of the click left (its button cannot be clicked yet)
{
  receipts = 0;
  await s.call('open', { url: `${base}/?case=2`, fresh: true });
  await s.call('act', { steps: [{ do: 'click', target: 'Pick customer' }] });
  setTimeout(() => { void picker()?.close().catch(() => {}); }, 500);
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Later' }] });
  lacks('a window that closes before the click could be sent is not said to have taken it', out, 'while the click was being sent', 'may have reached');
  has('…it is a failed step', out, '✗ click "Later"');
  check('…and nothing reached the server', receipts === 0, String(receipts));
}

// ---- the counterpart: the window closes after the click was answered (no race): the batch goes on, as before
{
  receipts = 0;
  await s.call('open', { url: `${base}/?case=3`, fresh: true });
  const got = new Promise((r) => { arrived = r; });
  void got.then(() => { held(); setTimeout(() => { void picker()?.close().catch(() => {}); }, 30); });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Pick customer' }, { do: 'click', target: 'Acme' }, { do: 'expect_text', value: 'Customer: Acme' }] });
  has('a click that was answered before the window closed is a passed step', out, '✓ click "Acme"');
  check('…and reached the server once', receipts === 1, String(receipts));
}

await s.close(); await outside.close().catch(() => {}); await app.close(); srv.close();
process.exit(done() ? 1 : 0);
