// A scroll step by name over a target that something else covers (N144-04, R85). Two scrollable panels keep their own
// journals on the fixture server (every wheel event and every scroll position they reach), so what took the wheel is
// read from the page, never from the step's own line. Panel B lies over the middle of panel A as a sibling: there from
// the start, or shown only when the pointer comes over A (a hover). A scroll of "Panel A" must not pass while B took
// the wheel; it fails before the wheel is turned and says what covers it. Controls that must keep working: a panel with
// a child in its middle, the page without a target, a panel already at its end (said truthfully), and a recorded flow,
// which replays with the same check when the cover is there at replay time.
// Run: npm run build && node bench/scroll-cover.mjs
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { check, done } = suite('scroll-cover');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let coverOn = false; // the replay case: the cover is put on the page after the flow was recorded

const page = (mode) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Panels</title><link rel="icon" href="data:,">
<style>body{margin:0;font:14px system-ui} .p{position:absolute;overflow:auto;border:1px solid #888;background:#fff}
#a{left:20px;top:60px;width:320px;height:220px} #b{left:90px;top:120px;width:180px;height:100px;background:#eef;${mode === 'hover' ? 'display:none;' : ''}}
#kid{margin:70px 40px;height:80px;background:#efe}</style></head><body><p>Ready</p>
<div class="p" id="a" role="region" aria-label="Panel A"><div style="height:1600px">${mode === 'nested' ? '<div id="kid">Inner card</div>' : ''}Panel A text</div></div>
${mode === 'covered' || mode === 'hover' ? '<div class="p" id="b" role="region" aria-label="Panel B"><div style="height:1600px">Panel B text</div></div>' : ''}
<div style="height:3000px"></div>
<script>
const CASE = new URLSearchParams(location.search).get('case');
const rc = (ev) => { const x = new XMLHttpRequest(); x.open('POST', '/api/r?case=' + CASE + '&ev=' + encodeURIComponent(ev), false); try { x.send(); } catch (e) {} };
for (const id of ['a', 'b']) { const el = document.getElementById(id); if (!el) continue;
  el.addEventListener('wheel', () => rc(id + ':wheel'), { passive: true });
  el.addEventListener('scroll', () => rc(id + ':top=' + Math.round(el.scrollTop))); }
window.addEventListener('scroll', () => rc('page:y=' + Math.round(scrollY)));
${mode === 'hover' ? "document.getElementById('a').addEventListener('mouseover', () => { document.getElementById('b').style.display = 'block'; });" : ''}
</script></body></html>`;

const ledger = new Map();
const seen = (c) => { let l = ledger.get(c); if (!l) ledger.set(c, (l = {})); return l; };
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  q.resume();
  q.on('end', () => {
    if (u.pathname === '/api/r') { const l = seen(u.searchParams.get('case')); const e = u.searchParams.get('ev'); l[e] = (l[e] ?? 0) + 1; r.writeHead(204); return r.end(); }
    if (u.pathname === '/panels') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(page(u.searchParams.get('mode') === 'replay' ? (coverOn ? 'covered' : 'plain') : u.searchParams.get('mode'))); }
    r.writeHead(404); r.end();
  });
});
srv.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;
const has = (l, prefix) => Object.keys(l).filter((k) => k.startsWith(prefix));
const stepBlock = (out, verb) => { const lines = out.split('\n'); const i = lines.findIndex((l) => new RegExp(`^\\s*(\\d+\\. )?[✓✗] ${verb}\\b`).test(l)); if (i < 0) return ''; const own = [lines[i]]; for (let k = i + 1; k < lines.length && /^\s+↳/.test(lines[k]); k++) own.push(lines[k]); return own.join('\n'); };

const s = await connect({ prefix: 'fq-scroll-cover-', env: { FASTQA_TIMEOUT_MS: '3000' } });
try {
  // ---- a cover that is there from the start, and one the hover shows
  for (const mode of ['covered', 'hover']) {
    const c = `${mode}.1`;
    await s.call('open', { url: `${base}/panels?mode=${mode}&case=${c}` });
    const out = await s.call('act', { steps: [{ do: 'scroll', target: 'Panel A', value: 'down 200' }, { do: 'wait', value: '300' }] });
    await sleep(200);
    const l = { ...seen(c) };
    const line = stepBlock(out, 'scroll');
    const bTook = (l['b:wheel'] ?? 0) > 0 || has(l, 'b:top=').length > 0;
    const aMoved = has(l, 'a:top=').length > 0;
    console.log(`CASE ${mode.padEnd(8)} journal ${JSON.stringify(l)}\n     ${line.replace(/\n/g, '\n     ')}`);
    check(`${mode}: R85: a scroll of Panel A does not pass while Panel B lies over it (journal: A moved ${aMoved}, B took the wheel ${bTook})`, /✗ scroll/.test(line), out);
    check(`${mode}: R85: …it says what covers it`, /is covered by <div[ >]/.test(line), line);
    check(`${mode}: R85: …no wheel was turned: Panel B got no wheel and did not scroll`, !bTook, JSON.stringify(l));
    check(`${mode}: R85: …and it does not say the wheel may have reached the page`, !/may have/.test(line), line);
  }
  // ---- controls: a child in the middle of the panel, the page itself, a panel at its end
  {
    const c = 'nested.1';
    await s.call('open', { url: `${base}/panels?mode=nested&case=${c}` });
    const out = await s.call('act', { steps: [{ do: 'scroll', target: 'Panel A', value: 'down 200' }, { do: 'wait', value: '300' }] });
    const l = { ...seen(c) };
    console.log(`CASE nested   journal ${JSON.stringify(l)}\n     ${stepBlock(out, 'scroll').replace(/\n/g, '\n     ')}`);
    check('nested: a panel with a child in its middle scrolls and the step passes', /✓ scroll/.test(stepBlock(out, 'scroll')) && has(l, 'a:top=').length > 0, `${JSON.stringify(l)}\n${out}`);
    check('nested: …and its fact says the panel scrolled', /scrolled 200px down by wheel|scrolled/.test(stepBlock(out, 'scroll')), stepBlock(out, 'scroll'));
    const end = await s.call('act', { steps: [{ do: 'scroll', target: 'Panel A', value: 'bottom' }, { do: 'wait', value: '300' }, { do: 'scroll', target: 'Panel A', value: 'down 100' }] });
    const last = end.split('\n').filter((x) => /^\s*(\d+\. )?[✓✗] scroll/.test(x)).pop() ?? '';
    const lastBlock = end.split('\n').slice(end.split('\n').lastIndexOf(last)).join('\n');
    // at its end the wheel goes on to the page around it (scroll chaining): said as the page moving, never as the panel
    check('end: a panel already at its end passes and does not say the panel moved', /✓ scroll/.test(last) && !/"Panel A" y/.test(lastBlock) && /scrolled|nothing scrolled/.test(lastBlock), end);
  }
  {
    const c = 'page.1';
    await s.call('open', { url: `${base}/panels?mode=covered&case=${c}` });
    const out = await s.call('act', { steps: [{ do: 'scroll', value: 'down 300' }, { do: 'wait', value: '300' }] });
    const l = { ...seen(c) };
    console.log(`CASE page     journal ${JSON.stringify(l)}`);
    check('page: a scroll without a target is not checked for a cover and still scrolls what lies in the middle of the screen', /✓ scroll/.test(stepBlock(out, 'scroll')) && Object.keys(l).length > 0, `${JSON.stringify(l)}\n${out}`);
  }
  // ---- replay: recorded without a cover, replayed with one
  {
    coverOn = false;
    const c = 'replay.1';
    await s.call('open', { url: `${base}/panels?mode=replay&case=${c}`, fresh: true });
    const rec = await s.call('act', { steps: [{ do: 'scroll', target: 'Panel A', value: 'down 200' }, { do: 'wait', value: '300' }] });
    check('replay: control: recorded without a cover, the scroll passed and Panel A moved', /✓ scroll/.test(stepBlock(rec, 'scroll')) && has(seen(c), 'a:top=').length > 0, rec);
    await s.call('flow', { action: 'save', name: 'panels-replay' });
    coverOn = true;
    const before = { ...seen(c) };
    const ran = await s.call('flow', { action: 'run', name: 'panels-replay' });
    await sleep(300);
    const after = { ...seen(c) };
    const bTook = Object.keys(after).some((k) => k.startsWith('b:') && (after[k] ?? 0) > (before[k] ?? 0));
    console.log(`CASE replay   journal ${JSON.stringify(after)}\n     ${ran.split('\n').slice(0, 4).join('\n     ')}`);
    check('replay: R85: the replayed scroll does not pass while Panel B covers Panel A', /FAIL panels-replay/.test(ran) && /covered by/.test(ran), ran);
    check('replay: R85: …and Panel B took no wheel', !bTook, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  }
} finally {
  await s.close().catch(() => {});
  srv.close();
}
process.exit(done() ? 1 : 0);
