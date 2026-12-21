// A page that opens another window (window.open, a link with target=_blank, a picker that answers its opener): the
// result says which window is acted on and that the others are still open, a step meant for another window says where
// its target is, the window step goes from one to another or closes one, and a window that closes hands the session
// back to the one it came from. A session of one window says nothing of windows. A flow that changes window replays in
// fastqa and is refused by a strict export. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('windows');

const html = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (body) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(body); };
  switch (u.pathname) {
    case '/app': return send(html('Invoices', `<h1>Invoices</h1>
<label>Name <input name="name"></label>
<button type="button" onclick="window.open('/help', 'help', 'width=420,height=320')">Open help window</button>
<a href="/terms" target="_blank">Terms</a>
<a href="/terms?v=2" target="_blank">Terms of 2025</a>
<button type="button" onclick="window.open('/picker', 'picker', 'width=420,height=320')">Pick customer</button>
<button type="button" onclick="window.open('/keeper', 'keeper', 'width=420,height=320')">Pick project</button>
<p id="customer">Customer: none</p><p id="project">Project: none</p>`,
    `window.addEventListener('message', (e) => { const [k, v] = String(e.data).split('='); document.getElementById(k).textContent = (k === 'customer' ? 'Customer: ' : 'Project: ') + v; });`));
    case '/help': return send(html('Help', '<h1>Help</h1><p>How invoices work</p><button type="button" onclick="window.close()">Close help</button>'));
    case '/terms': return send(html(u.searchParams.get('v') ? 'Terms of 2025' : 'Terms', '<h1>Terms</h1><p>The terms</p>'));
    // answers its opener and closes itself, as a picker does
    case '/picker': return send(html('Pick a customer', '<h1>Pick a customer</h1><button type="button" onclick="window.opener.postMessage(\'customer=Acme\', \'*\'); window.close()">Acme</button>'));
    // answers its opener and stays open
    case '/keeper': return send(html('Pick a project', '<h1>Pick a project</h1><button type="button" onclick="window.opener.postMessage(\'project=Alpha\', \'*\'); say(\'picked\')">Alpha</button>'));
    default: res.writeHead(404); res.end('no');
  }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const s = await connect();
const HOW = '{do: "window", target: "<number, or part of its address or title>"} acts in another; value "close" closes it';

// ---------------------------------------------------------------- one window: nothing is said of windows
let out = await s.call('open', { url: `${base}/app` });
lacks('a session of one window says nothing of windows', out, 'windows:', 'window 1');
out = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ann' }, { do: 'expect_value', target: 'Name', value: 'Ann' }] });
lacks('…nor does an act in it', out, 'windows:', 'window 1');
out = await s.call('act', { steps: [{ do: 'window', target: '1', value: 'close' }] });
has('the only window is not closed by a step', out, '✗ window "1" "close" — the only open window is not closed by a step (the close tool ends the session); nothing was done');
out = await s.call('act', { steps: [{ do: 'window', target: '1' }] });
has('the window step on the window acted on says so', out, '✓ window "1" — window 1 /app is the one acted on already');

// ---------------------------------------------------------------- a window the page opens
out = await s.call('act', { steps: [{ do: 'click', target: 'Open help window' }] });
has('a window the page opens: said, with both windows numbered', out, '↳ a new window opened and is acted on now: window 2 /help; window 1 stays open', 'title: Help', `windows: 1 /app · 2 /help (acted on) — ${HOW}`, 'button "Close help"');
lacks('…not as an address the page went to', out, '→ /help');
out = await s.call('snapshot');
has('a snapshot says which window it lists', out, 'windows: 1 /app · 2 /help (acted on)');
lacks('…and how to change window is said once', out, HOW);
out = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Bea' }] });
has('a step meant for the first window: the result says where its target is', out, '✗ fill "Name" "Bea" — No visible element matches "Name"', '↳ "Name" is in window 1 /app, not in the window acted on: {do: "window", target: "1"} before the step acts there', HOW);
out = await s.call('act', { steps: [{ do: 'click', target: 'No such control' }] });
lacks('a target no window shows is not said to be in one', out, 'is in window');
out = await s.call('act', { steps: [{ do: 'window', target: '1' }, { do: 'fill', target: 'Name', value: 'Bea' }, { do: 'expect_value', target: 'Name', value: 'Bea' }] });
has('the window step acts in the first window', out, 'PASSED 3/3', '✓ window "1" — window 1 /app is acted on now (2 open)', 'windows: 1 /app (acted on) · 2 /help');
out = await s.call('act', { steps: [{ do: 'window', target: 'help' }, { do: 'click', target: 'Close help' }, { do: 'expect_value', target: 'Name', value: 'Bea' }] });
// The window closes inside its own click handler. Mostly the browser confirms the click first and the batch passes. When
// the close comes first the click cannot be confirmed: the step then fails saying that the click may have reached the
// window and is not sent again (never a plain "page closed"), window 1 is acted on, and the steps left run on a resume.
if (/✗ click "Close help" — the window closed while the click was being sent: the click may have reached it \(a window that answers and closes does this\) and is not sent again/.test(out)) {
  has('a window that closes itself before its click is confirmed: said as input that may have arrived, and window 1 is acted on', out, 'FAILED at step 2/3', '✓ window "help" — window 2 /help is acted on now (2 open)', 'url: ' + base + '/app');
  const id = /act \{resume: "(B-\d+)"\}/.exec(out)?.[1];
  out = await s.call('act', { resume: id });
  has('…and the steps after it run on a resume, in the window it came from', out, '✓ expect_value "Name" "Bea"');
} else {
  has('a window that closes itself hands back to the one it came from', out, 'PASSED 3/3', '✓ window "help" — window 2 /help is acted on now (2 open)', '↳ the window closed: window 1 /app is acted on again');
}
lacks('…and one window is left: no windows line', out, 'windows:');

// ---------------------------------------------------------------- a link with target=_blank
out = await s.call('act', { steps: [{ do: 'click', target: 'Terms' }] });
has('a link that opens a new window', out, '↳ a new window opened and is acted on now: window 3 /terms; window 1 stays open', 'windows: 1 /app · 3 /terms (acted on)');
out = await s.call('act', { steps: [{ do: 'window', target: 'Invoices' }, { do: 'click', target: 'Terms of 2025' }] });
has('a window is named by its title; a second one opens', out, '✓ window "Invoices" — window 1 /app is acted on now (2 open)', 'window 4 /terms?v=2', 'windows: 1 /app · 3 /terms · 4 /terms?v=2 (acted on)');
out = await s.call('act', { steps: [{ do: 'window', target: 'terms' }] });
has('a text that several windows match is refused with them', out, '✗ window "terms" — 2 open windows match "terms" (3 /terms · 4 /terms?v=2): give the number');
out = await s.call('act', { steps: [{ do: 'window', target: '9' }] });
has('a window that is not open is refused with the open ones', out, '✗ window "9" — no window 9 is open. Open: 1 /app · 3 /terms · 4 /terms?v=2');
out = await s.call('act', { steps: [{ do: 'window', target: 'nowhere' }] });
has('a text no window matches is refused', out, '✗ window "nowhere" — no open window matches "nowhere" by address or title. Open: 1 /app · 3 /terms · 4 /terms?v=2');
out = await s.call('act', { steps: [{ do: 'window', target: '1', value: 'shut' }] });
has('a value the step does not know is refused', out, '✗ window "1" "shut"');
out = await s.call('act', { steps: [{ do: 'window', target: '3', value: 'close' }, { do: 'window', value: 'close' }, { do: 'expect_visible', target: 'Pick customer' }] });
has('windows are closed by number, and the one acted on without a target', out, 'PASSED 3/3', '✓ window "3" "close" — closed window 3 /terms; window 4 /terms?v=2 is acted on', /✓ window "close" — closed window 4 \/terms\?v=2; window 1 \/app is acted on/);
lacks('…one window is left', out, 'windows:');

// ---------------------------------------------------------------- pickers
out = await s.call('act', { steps: [{ do: 'click', target: 'Pick customer' }, { do: 'click', target: 'Acme' }, { do: 'expect_text', value: 'Customer: Acme' }] });
// (the window can close before the browser answered the last event of the click: about one run in forty on a loaded
// machine. The step then says so and the rest is run by resume; bench/windows-race.mjs makes that moment certain.)
if (/the window closed while the click was being sent/.test(out)) {
  const rest = await s.call('act', { resume: /resume: "(B-\d+)"/.exec(out)?.[1] });
  has('a picker that closes while its click is sent: the step says so, and the rest runs in the first window', `${out}\n${rest}`, 'window 5 /picker', 'may have reached', '✓ expect_text "Customer: Acme"');
} else has('a picker that answers and closes: the batch goes on in the first window', out, 'PASSED 3/3', 'window 5 /picker', '↳ the window closed: window 1 /app is acted on again', '✓ expect_text "Customer: Acme"');
out = await s.call('act', { steps: [{ do: 'click', target: 'Pick project' }, { do: 'click', target: 'Alpha' }, { do: 'expect_text', value: 'picked' }, { do: 'window', target: '1' }, { do: 'expect_text', value: 'Project: Alpha' }, { do: 'window', target: 'Pick a project', value: 'close' }] });
has('a picker that stays open: the window step goes back, then closes it', out, 'PASSED 6/6', 'window 6 /keeper', '✓ window "1" — window 1 /app is acted on now (2 open)', '✓ expect_text "Project: Alpha"', '✓ window "Pick a project" "close" — closed window 6 /keeper; window 1 /app is acted on');
out = await s.call('evidence', {});
lacks('windows that open and close are no finding', out, 'RAW-DOCUMENT', 'DEAD-CLICK');

// ---------------------------------------------------------------- a script
out = await s.call('act', { script: "await page.getByRole('link', {name: 'Terms', exact: true}).click(); const there = await page.title(); await qa.window('1'); const here = await page.title(); await qa.window('Terms', {close: true}); return [there, here];" });
has('a script goes from window to window', out, 'PASSED script', 'returned: ["Terms","Invoices"]');
lacks('…and one window is left after it', out, 'windows:');
out = await s.call('act', { script: "await page.getByRole('button', {name: 'Open help window'}).click(); await page.getByLabel('Name').fill('Cy');" });
has('a script that fails in the window it opened says which windows are open', out, 'FAILED script', `windows: 1 /app · 8 /help (acted on) — ${HOW}`);
await s.call('act', { steps: [{ do: 'window', value: 'close' }] });

// ---------------------------------------------------------------- a flow that changes window
await s.call('open', { url: `${base}/app`, fresh: true });
await s.call('flow', { action: 'start' });
await s.call('act', { steps: [{ do: 'click', target: 'Pick project' }, { do: 'click', target: 'Alpha' }, { do: 'window', target: '1' }, { do: 'expect_text', value: 'Project: Alpha' }] });
out = await s.call('flow', { action: 'save', name: 'windows-flow' });
has('a flow with window steps is saved', out, 'Saved');
out = await s.call('flow', { action: 'run', name: 'windows-flow' });
has('…and replays in fastqa: the windows have the same numbers in its own session', out, '1/1 flows passed', 'PASS windows-flow');
out = await s.call('flow', { action: 'export', name: 'windows-flow', mode: 'strict' }).catch((e) => String(e.message));
has('a strict export refuses it: a spec of one page does not follow windows', out, 'Export refused (strict)', 'click (the flow goes on in another window, which a spec of one page does not follow)', 'window (which window is acted on cannot be exported to a spec of one page)');
out = await s.call('flow', { action: 'export', name: 'windows-flow' });
has('an export that is not strict says what it could not export', out, /unsupported|not exported|cannot/i, 'window');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
