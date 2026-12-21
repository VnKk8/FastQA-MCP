// Which browser runs a session. A touch swipe on a scroll-snap track must end on a card, as it does in Chrome. In
// Playwright's headless shell a swipe that ends with a fling never ends its scroll: the track stays where the finger left
// it, and a tester reports a stuck carousel that no visitor ever sees (found testing a real mobile site). So a session
// with a touch device runs in the full Chromium; the other sessions keep the headless shell, where nothing differs for
// them and which costs less. When the full Chromium is not installed, the shell runs touch sessions too, and says so.
// The fixtures are served here; each page works out its own snap positions from its layout.
import http from 'node:http';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';
import { launch } from '../dist/session.js';

const ZONES = ['North ridge', 'Lake loop', 'Pine forest', 'Old quarry', 'River bend', 'South meadow'];
const page = (css, card = () => '', script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Trail zones</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font: 16px sans-serif; } .card { box-sizing: border-box; border: 1px solid #888; padding: 16px; } ${css}</style></head><body>
<div id="track" role="region" aria-label="Zones">
${ZONES.map((n, i) => `  <div class="card" style="${card(i)}">Zone ${i + 1}: ${n}</div>`).join('\n')}
</div>
<button id="read">Read position</button>
<script>
  ${script}
  // where the track rests, and where it may rest: the snap position of every card, from the layout
  document.getElementById('read').onclick = () => {
    const t = document.getElementById('track');
    const x = getComputedStyle(t).scrollSnapType.startsWith('x');
    const pos = x ? t.scrollLeft : t.scrollTop;
    const view = x ? t.clientWidth : t.clientHeight;
    const max = (x ? t.scrollWidth : t.scrollHeight) - view;
    const box = t.getBoundingClientRect();
    const snaps = [...t.children].map((c) => {
      const r = c.getBoundingClientRect();
      const start = (x ? r.left - box.left : r.top - box.top) + pos;
      const centred = getComputedStyle(c).scrollSnapAlign === 'center';
      return Math.min(max, Math.max(0, centred ? start + (x ? r.width : r.height) / 2 - view / 2 : start));
    });
    fetch('/rest', { method: 'POST', body: JSON.stringify({ pos, snaps, pdf: navigator.pdfViewerEnabled }) });
  };
</script></body></html>`;
const ROW = '#track { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; } .card { height: 260px; }';
const WIDTHS = [220, 330, 260, 370, 240, 300];
const WIDE = `${ROW} #track { touch-action: pan-x; } .card { flex: 0 0 100%; scroll-snap-align: center; scroll-snap-stop: always; }`;
const PAGES = {
  // a card almost as wide as the phone: one card per screen
  '/row': page(`${ROW} .card { flex: 0 0 360px; scroll-snap-align: start; }`),
  // cards of different widths, each snapping to the middle of the track
  '/mixed': page(`${ROW} .card { scroll-snap-align: center; }`, (i) => `flex: 0 0 ${WIDTHS[i]}px`),
  // a column of panels, one above the other
  '/column': page('#track { height: 420px; overflow-y: auto; scroll-snap-type: y mandatory; } .card { height: 380px; scroll-snap-align: start; }'),
  // a card carousel: one card per screen, and no swipe passes two of them
  '/wide': page(WIDE),
  // the same on a busy page: a script holds the page 45 ms of every frame, so it answers every touch move late
  '/busy': page(WIDE, undefined, 'const burn = () => { const t = performance.now(); while (performance.now() - t < 45) {} requestAnimationFrame(burn); }; requestAnimationFrame(burn);'),
  // the same on a page that keeps its own clock, an hour ahead (as a page does that shows a server's time, or a test that sets the time)
  '/clock': page(WIDE, undefined, 'const real = Date.now.bind(Date); Date.now = () => real() + 3600000;'),
};

let reported;
const srv = http.createServer((req, res) => {
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { res.writeHead(204); res.end(); reported?.(JSON.parse(body)); });
    return;
  }
  const html = PAGES[req.url];
  res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' });
  res.end(html ?? 'not found');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 120_000; // an act here idles 2.5 s; see bench/motion.mjs
const base = `http://127.0.0.1:${srv.address().port}`;
const { check, has, lacks, done } = suite('engine');

// the test chooses the browser: nothing from the shell it was started in
const OWN = { FASTQA_CHROME: '', FASTQA_HEADED: '', FASTQA_CDP_URL: '' };
const SETTLE_MS = 2500;
const PHONE = { device: 'iPhone 13' };
/**
 * Opens a fixture, swipes its track once (when `value` is given) and reads where the track rests 2.5 s later.
 * `how`: the device and the lane of the session.
 */
async function rest(s, p, value, how = PHONE) {
  const lane = how.lane ? { lane: how.lane } : {};
  const opened = await s.call('open', { url: base + p, fresh: true, ...how });
  const report = new Promise((resolve) => { reported = resolve; setTimeout(() => resolve(undefined), SETTLE_MS + 15_000); });
  const out = await s.call('act', { steps: [
    ...(value ? [{ do: 'swipe', target: 'css=#track', value }, { do: 'wait', value: String(SETTLE_MS) }] : []),
    { do: 'click', target: 'Read position' },
  ], snapshot: 'none', ...lane });
  const r = await report;
  // how far the track rests from the nearest card
  const off = r ? Math.min(...r.snaps.map((x) => Math.abs(x - r.pos))) : NaN;
  return { opened, out, off, ...(r ?? { pos: NaN, snaps: [], pdf: undefined }) };
}
/** The browser the session's report (summary.json) says it ran in. */
async function reportedBrowser(s) {
  const dir = /Session bundle written: (.+)/.exec(await s.call('evidence', { report: true }))?.[1].trim();
  try { return String(JSON.parse(readFileSync(path.join(dir, 'summary.json'), 'utf8')).environment.browser); } catch (e) { return `no summary.json: ${e}`; }
}
// the full Chromium has a PDF viewer, the headless shell has none: a page can tell which of the two it runs in
const FULL = true; const SHELL = false;

// ---------------------------------------------------------------- 1. a touch session: a swipe ends on a card
{
  const s = await connect({ prefix: 'fq-engine-', env: OWN });
  let first;
  for (const [p, value] of [
    ['/row', 'left 50'], ['/row', 'left 100'], ['/row', 'left 150'], ['/row', 'left 200'],
    ['/mixed', 'left 80'], ['/mixed', 'left 180'],
    ['/column', 'up 90'], ['/column', 'up 190'],
  ]) {
    const r = await rest(s, p, value);
    first ??= r;
    has(`${p} swipe ${value}: sent by touch`, r.out, 'PASSED 3/3', /↳ swiped \d+px (left|up) by touch/);
    check(`${p} swipe ${value}: the track rests on a card within ${SETTLE_MS} ms`, r.off <= 1, `rests at ${r.pos}, ${r.off}px from the nearest of ${JSON.stringify(r.snaps)}\n${r.out}`);
  }
  check('a touch session runs in the full Chromium', first.pdf === FULL, JSON.stringify(first));
  lacks('…and its open result does not speak of the browser', first.opened, 'browser:', 'headless shell');
  const named = await reportedBrowser(s);
  check('…its report names the browser without a remark', /^chromium [\d.]+$/.test(named), named);

  // ---------------------------------------------------------------- 2. the other sessions keep the browser they had
  const desk = await rest(s, '/row', undefined, { lane: 'desk' });
  has('a desktop session beside it opens and acts', desk.out, 'PASSED 1/1');
  check('…in the headless shell, as before', desk.pdf === SHELL, JSON.stringify(desk));
  lacks('…with no word about the browser: nothing differs there', desk.opened, 'browser:', 'headless shell');
  const again = await rest(s, '/row', 'left 150');
  check('the touch session still swipes onto a card while both browsers run', again.pdf === FULL && again.off <= 1, `${JSON.stringify(again)}\n${again.out}`);
  const phone = await rest(s, '/row', undefined, { lane: 'desk', device: 'Pixel 7' });
  check('a session that changes to a touch device moves to the full Chromium', phone.pdf === FULL, `${JSON.stringify(phone)}\n${phone.opened}`);
  const back = await rest(s, '/row', undefined, { lane: 'desk', device: '' });
  check('…and back to the desktop, to the shell', back.pdf === SHELL, `${JSON.stringify(back)}\n${back.opened}`);
  has('closing the lane', await s.call('close', { lane: 'desk' }), 'closed lane desk');
  has('…and the last session closes both browsers', await s.call('close'), /^closed$/);
  const reopened = await rest(s, '/row', 'left 150');
  check('a touch session opened after that starts the full Chromium again', reopened.pdf === FULL && reopened.off <= 1, `${JSON.stringify(reopened)}\n${reopened.out}`);

  // ---------------------------------------------------------------- 2b. a swipe is the finger's, however busy the page
  // A page answers every touch move, and a busy page answers late. Waiting for each answer before the next move made the
  // moves arrive 60 ms and more apart, which a browser reads as a finger that stopped before it lifted: no fling, and a
  // card carousel sprang back after a swipe that moves it for a person (found testing a real mobile site: 30 of 30).
  // A finger does not wait for the page: the moves go out at its own pace, each with the finger's time.
  const next = (r) => Math.abs(r.pos - r.snaps[1]) <= 1;
  for (const [p, value, ms] of [['/busy', 'left 130', 160], ['/busy', 'left 130 in 150ms', 150], ['/wide', 'left 130 in 150ms', 150], ['/wide', 'left 130', 160]]) {
    const r = await rest(s, p, value);
    check(`${p} swipe ${value}: the carousel goes to the next card`, next(r), `rests at ${r.pos}, cards at ${JSON.stringify(r.snaps)}\n${r.out}`);
    has(`${p} swipe ${value}: the step says the finger's time, not how long the page took to answer`, r.out, `↳ swiped 130px left by touch in ${ms}ms, x 195 → 65\n`);
  }
  const own = await rest(s, '/clock', 'left 130 in 150ms');
  check('a page that keeps its own clock: the swipe goes to the next card there too', next(own), `rests at ${own.pos}, cards at ${JSON.stringify(own.snaps)}\n${own.out}`);
  has('…sent at the pace of the finger, with the time that took', own.out, /↳ swiped 130px left by touch in \d+ms, x 195 → 65\n/);
  await s.close();
}

// ---------------------------------------------------------------- 3. only the headless shell is installed: it runs, and says so
{
  // A browsers folder that holds the headless shell and nothing else, as "playwright install --only-shell" leaves it.
  const exe = chromium.executablePath().split(path.sep); // …/ms-playwright/chromium-<revision>/…
  const at = exe.findLastIndex((d) => /^chromium-\d+$/.test(d));
  const shell = at > 0 ? path.join(exe.slice(0, at).join(path.sep), exe[at].replace('chromium-', 'chromium_headless_shell-')) : '';
  if (!shell || !existsSync(shell)) {
    console.log(`not checked: the fallback to the headless shell (no headless shell is installed${shell ? ` at ${shell}` : ''})`);
  } else {
    const root = mkdtempSync(path.join(tmpdir(), 'fq-engine-shell-'));
    cpSync(shell, path.join(root, path.basename(shell)), { recursive: true });
    const s = await connect({ prefix: 'fq-engine-', env: { ...OWN, PLAYWRIGHT_BROWSERS_PATH: root } });
    const NOTE = '\n↳ browser: headless shell (full Chromium is not installed): a touch swipe can end without momentum or scroll snap, unlike in Chrome\n';
    const r = await rest(s, '/row');
    has('without the full Chromium a touch session still opens and acts', r.out, 'PASSED 1/1');
    check('…in the headless shell', r.pdf === SHELL, JSON.stringify(r));
    has('…and its open result says so, with what that means', r.opened, NOTE);
    check('…once', r.opened.split('headless shell').length === 2, r.opened);
    has('…on every open of the touch session', await s.call('open', { url: `${base}/mixed` }), NOTE);
    const named = await reportedBrowser(s);
    check('…and its report names the headless shell as its browser', /^chromium [\d.]+ \(headless shell\)$/.test(named), named);
    const desk = await rest(s, '/row', undefined, { lane: 'desk' });
    check('a desktop session there runs in the shell as it always did', desk.pdf === SHELL && desk.out.startsWith('PASSED 1/1'), `${JSON.stringify(desk)}\n${desk.out}`);
    lacks('…with nothing to say about it', desk.opened, 'browser:', 'headless shell');
    await s.call('close', { lane: 'desk' });
    await s.close();
    try { rmSync(root, { recursive: true, force: true }); } catch { /* a file still held by a browser that is closing */ }
  }
}

// ---------------------------------------------------------------- 4. what the full Chromium contacts by itself
// The headless shell contacts nobody. The full Chromium has services of its own that call Google when it starts; fastqa
// points them at a closed local port (FULL_QUIET; Chromium 160 was as quiet without it, earlier ones were not). A net log
// of the browser shows what is left: a request for the time
// and, where the computer's DNS server offers DNS over HTTPS, lookups sent to that server. No page here asks for anything
// outside this computer, so every outside host in the log is the browser's own doing.
{
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'fq-engine-net-')), 'net.json');
  let b;
  // started by the server's own launch, with the flags it gives a session: only the log is added here
  const start = chromium.launch; let ran;
  chromium.launch = (o) => { ran = o; return start.call(chromium, { ...o, args: [...(o?.args ?? []), `--log-net-log=${log}`] }); };
  try { b = await launch(true); } catch (e) { console.log(`not checked: what the full Chromium contacts by itself (${String(e).split('\n')[0]})`); }
  finally { chromium.launch = start; }
  if (b && ran.channel !== 'chromium') { console.log('not checked: what the full Chromium contacts by itself (it is not installed)'); await b.close(); b = undefined; }
  if (b) {
    const p = await (await b.newContext()).newPage();
    await p.goto(`${base}/row`);
    await new Promise((r) => setTimeout(r, 12_000)); // its services start within seconds of the launch, not at once
    await b.close();
    const text = readFileSync(log, 'utf8');
    let j; try { j = JSON.parse(text); } catch { j = JSON.parse(`${text.trimEnd().replace(/,$/, '')}]}`); } // a log cut off at exit
    const types = Object.fromEntries(Object.entries(j.constants.logEventTypes).map(([k, v]) => [v, k]));
    const local = (h) => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(h);
    const hostOf = (u) => String(u).replace(/^[a-z]+:\/\//, '').split(/[/:?]/)[0];
    const requests = []; const lookups = new Set();
    for (const e of j.events) {
      const t = types[e.type];
      if (t === 'URL_REQUEST_START_JOB' && e.params?.url && !local(hostOf(e.params.url))) requests.push(String(e.params.url));
      if (/^HOST_RESOLVER_(MANAGER_REQUEST|DNS_TASK)$/.test(t) && e.params?.host && !local(hostOf(e.params.host))) lookups.add(hostOf(e.params.host));
    }
    const time = (u) => /^https?:\/\/clients2\.google\.com\/time\//.test(u);
    const doh = (u) => /^https:\/\/[^/]+\/dns-query(\?|$)/.test(u);
    const other = requests.filter((u) => !time(u) && !doh(u)).map((u) => u.slice(0, 120));
    check('control: the log holds the request for the page itself', j.events.some((e) => types[e.type] === 'URL_REQUEST_START_JOB' && String(e.params?.url).startsWith(base)), `${j.events.length} events`);
    check('the full Chromium sends nothing of its own but a request for the time and DNS lookups over HTTPS', other.length === 0, JSON.stringify([...new Set(other)], null, 1));
    const known = new Set(requests.filter((u) => time(u) || doh(u)).map(hostOf));
    const strange = [...lookups].filter((h) => !known.has(h) && h !== 'clients2.google.com');
    check('…and looks up no other host', strange.length === 0, JSON.stringify(strange));
    console.log(`  its own requests here: ${requests.filter(time).length} for the time, ${requests.filter(doh).length} DNS over HTTPS (${[...new Set(requests.filter(doh).map(hostOf))].join(', ') || 'none: the DNS server of this computer offers none'})`);
    try { rmSync(path.dirname(log), { recursive: true, force: true }); } catch { /* still held */ }
  }
}

// ---------------------------------------------------------------- 5. Playwright's Chromium is not on the computer
// The server fetches it by itself (browsers.ts). Here its folder is empty and the download cannot get through, so
// nothing large is fetched: what is checked is that the installer really runs beside the MCP channel, that a
// session waits for it, and that a session which then runs in the installed Chrome or Edge says so. A computer with
// neither gets the error, which says the same. The download itself was run by hand (an empty folder, 20 s).
{
  const LINE = /\n↳ browser: the installed (Chrome|Edge), not Playwright's Chromium \d+: /;
  const root = mkdtempSync(path.join(tmpdir(), 'fq-engine-none-'));
  const off = await connect({ prefix: 'fq-engine-', env: { ...OWN, PLAYWRIGHT_BROWSERS_PATH: root, PLAYWRIGHT_DOWNLOAD_HOST: 'http://127.0.0.1:9', FASTQA_BROWSER_INSTALL: 'off' } });
  await off.c.listTools();
  const o = await off.call('open', { url: `${base}/row` });
  const OFF = 'that is not on this computer and its download is turned off (FASTQA_BROWSER_INSTALL=off). A result can differ between the two\n';
  const OFF_ERR = 'Could not launch a browser. Playwright\'s Chromium is not on this computer and its download is turned off (FASTQA_BROWSER_INSTALL=off). Run "npx playwright install chromium" or set FASTQA_CHROME.';
  check('turned off: a session in the installed browser says so and why, or no browser starts and the error says why', (LINE.test(o) && o.includes(OFF)) || o.includes(OFF_ERR), o);
  check('…and nothing was fetched', readdirSync(root).length === 0, readdirSync(root).join(' '));
  await off.close();

  const s = await connect({ prefix: 'fq-engine-', env: { ...OWN, PLAYWRIGHT_BROWSERS_PATH: root, PLAYWRIGHT_DOWNLOAD_HOST: 'http://127.0.0.1:9', FASTQA_BROWSER_INSTALL: '' } });
  await s.c.listTools();
  const t = Date.now();
  const first = await s.call('open', { url: `${base}/row` });
  const took = Date.now() - t;
  const FAILED = /its download failed \([^\n]*ECONNREFUSED[^\n]*\)\. "npx playwright install chromium" gets it; a result can differ between the two\n/;
  const FAILED_ERR = /Could not launch a browser\. The download of Playwright's Chromium failed \([^\n]*ECONNREFUSED[^\n]*\)\. Run "npx playwright install chromium" or set FASTQA_CHROME\./;
  const inOther = LINE.test(first) && FAILED.test(first);
  check('a download that fails: the session waited for it and says why it runs elsewhere, or the error says why', inOther || FAILED_ERR.test(first), first);
  check('…within the time a session waits for a download', took < 45_000, `${took} ms`);
  const t2 = Date.now();
  const again = await s.call('open', { url: `${base}/row` });
  check('…and the next open says the same, with no second download', (inOther ? FAILED.test(again) : FAILED_ERR.test(again)) && Date.now() - t2 < 5000, `${Date.now() - t2} ms\n${again}`);
  if (inOther) has('…in a session that works', await s.call('act', { steps: [{ do: 'expect_text', value: 'Zone 1: North ridge' }], snapshot: 'none' }), 'PASSED 1/1');
  await s.close();
  try { rmSync(root, { recursive: true, force: true }); } catch { /* a file still held */ }
}

srv.close();
process.exit(done() ? 1 : 0);
