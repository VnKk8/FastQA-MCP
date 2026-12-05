// Layout leads, seen in a real QA pass on a mobile site and generalised: inline controls that wrap over lines are not
// overlaps; a cover is said once with what it is (size, place, whether it paints, where its clicks come from) and
// whether it was moving when the page opened; a layout shift names what moved. Each lead has its negative case: a
// legitimate layout that must stay silent. The fixtures are served here, by their own server on port 0.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('visual leads');
const VERBOSE = !!process.env.VERBOSE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// a real font file for the late web font (any font works: it changes the line metrics when it arrives)
const require = createRequire(import.meta.url);
const fontFile = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/vite/traceViewer/codicon.DCmgc-ay.ttf');
const font = readFileSync(fontFile);

const page = (title, body, { css = '', script = '' } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
body{margin:0;font:16px/20px monospace}button{font:inherit}${css}</style></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
// five buttons in a row, the page's ordinary controls
const five = '<main style="padding:120px 40px">' + ['Map', 'List', 'Saved', 'Search', 'Help'].map((n) => `<button type="button" style="margin:0 16px;width:120px;height:40px">${n}</button>`).join('') + '</main>';
const grow = (id, steps, px, every = 60) => `let k = 0; const t = setInterval(() => { k++; document.getElementById('${id}').style.height = (k * ${px}) + 'px'; if (k >= ${steps}) clearInterval(t); }, ${every});`;

let other = ''; // the cross-origin server's address
const pages = {
  // ---------------------------------------------------------------- 1. inline controls that wrap
  // (16px monospace: 22 characters to a 220px line) the first link runs from the end of line 1 into line 2, the next
  // link sits on line 2 inside the box that holds both lines of the first
  '/wrap/para': () => page('Wrapping paragraph', `<p style="width:220px;margin:40px">Data by <a href="#a">trail data contributors</a> <a href="#b">Tiles</a> and <a href="#c">Terms</a></p>`),
  '/wrap/nav': () => page('Wrapping breadcrumb', `<nav style="width:200px;margin:40px"><a href="#h">Home</a> › <a href="#r">Regions of the north coast</a> › <a href="#v">Rivers</a> › <a href="#p">This page</a></nav>`),
  '/wrap/inline-button': () => page('Inline buttons', `<p style="width:220px;margin:40px">See <span role="button" tabindex="0">our shipping and returns policy</span> · <span role="button" tabindex="0">Chat</span></p>`),
  '/wrap/three-lines': () => page('A link over three lines', `<p style="width:130px;margin:40px"><a href="#back">Back</a> <a href="#long">a link whose text runs over three lines</a> <a href="#next">Next</a></p>`),
  '/wrap/inline-block': () => page('Inline-block controls', `<div style="width:260px;margin:40px">${['Invoices', 'Orders', 'Returns', 'Customers', 'Reports'].map((n) => `<button type="button" style="display:inline-block;width:110px;margin:2px">${n}</button>`).join(' ')}</div>`),
  '/wrap/overlap': () => page('Links on top of each other', `<a href="#one" style="position:absolute;left:40px;top:40px;width:120px">First link</a><a href="#two" style="position:absolute;left:50px;top:42px;width:120px">Second link</a>`),
  '/wrap/overlap-wrapped': () => page('A link over a wrapped link', `<p style="width:220px;margin:40px">See <a href="#w">the invoices of the last twelve months</a> here</p><a href="#over" style="position:absolute;left:40px;top:60px;background:#fff">Covering link</a>`),

  // ---------------------------------------------------------------- 2 and 3. covers
  // a splash that fades out 1.5 s after load (a timer starts the fade: nothing in the page says so before it starts)
  '/cover/splash-timer': () => page('Splash by timer', `${five}<div id="splash" style="position:fixed;inset:0;background:#fff;transition:opacity .4s"><p style="margin:300px auto;text-align:center">Welcome</p></div>`,
    { script: `setTimeout(() => { const s = document.getElementById('splash'); s.style.opacity = '0'; s.addEventListener('transitionend', () => s.remove()); }, 1500);` }),
  // the same splash faded by a CSS animation with a delay: it is running from the start
  '/cover/splash-css': () => page('Splash by animation', `${five}<div id="splash" style="position:fixed;inset:0;background:#fff;animation:out .4s ease 1.5s forwards"><p style="margin:300px auto;text-align:center">Welcome</p></div>`,
    { css: '@keyframes out{to{opacity:0;visibility:hidden}}', script: `document.getElementById('splash').addEventListener('animationend', (e) => e.target.remove());` }),
  // a loader with a spinner, removed when the data arrives
  '/cover/loader': () => page('Loader', `${five}<div id="loader" style="position:fixed;inset:0;background:#fff"><div class="spin" style="width:40px;height:40px;margin:300px auto;border:4px solid #888;border-top-color:transparent;border-radius:50%"></div></div>`,
    { css: '.spin{animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}', script: `fetch('/api/slow?ms=600').then(() => document.getElementById('loader').remove());` }),
  // a skeleton with a shimmer that never ends, removed by a timer 1.5 s after load
  '/cover/skeleton': () => page('Skeleton', `${five}<div id="skeleton" style="position:absolute;left:0;top:100px;width:100%;height:100px;background:#eee"><div class="shine" style="height:100px;background:#ddd"></div></div>`,
    { css: '.shine{animation:shine 1s linear infinite}@keyframes shine{to{opacity:.3}}', script: `setTimeout(() => document.getElementById('skeleton').remove(), 1500);` }),
  // a consent banner fixed at the bottom over the last control of the screen (no dialog role)
  '/cover/banner': () => page('Consent banner', `<main style="height:2000px"><button type="button" style="position:absolute;left:40px;top:720px">Load more</button></main><div id="consent" style="position:fixed;left:0;right:0;bottom:0;height:110px;background:#222;color:#fff;padding:10px">We use cookies to run this shop. <button type="button">Accept</button></div>`),
  // a fixed header over the first control (the page has no room for it), and a sticky header that takes its room
  '/cover/fixed-header': () => page('Fixed header', `<header id="top" style="position:fixed;left:0;right:0;top:0;height:60px;background:#036;color:#fff">Shop</header><main><button type="button" style="margin:10px">Departments</button><p>Text</p></main>`),
  '/cover/sticky-header': () => page('Sticky header', `<header id="top" style="position:sticky;top:0;height:60px;background:#036;color:#fff">Shop</header><main style="height:2000px"><button type="button" style="margin:10px">Departments</button></main>`),
  // a chat bubble in the corner, over a link, and the same bubble where nothing is under it
  '/cover/chat': () => page('Chat bubble', `<a href="#next" style="position:absolute;right:30px;bottom:30px">Next page</a><div id="chat" style="position:fixed;right:16px;bottom:16px;width:64px;height:64px;border-radius:50%;background:#2a7"></div>`),
  '/cover/chat-free': () => page('Chat bubble, free corner', `<a href="#next" style="position:absolute;left:30px;top:30px">Next page</a><div id="chat" style="position:fixed;right:16px;bottom:16px;width:64px;height:64px;border-radius:50%;background:#2a7"></div>`),
  // a full-screen shade that never leaves: a real defect
  '/cover/stuck': () => page('Stuck overlay', `${five}<div id="shade" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>`),
  // a modal dialog covers on purpose
  '/cover/dialog': () => page('Dialog', `${five}<div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"><p style="background:#fff;margin:200px">Sign in to continue</p></div>`),
  // an empty element in a layer that lets clicks through; an unrelated class rule makes it take clicks again
  '/cover/rule': () => page('Rule', `<button type="button" style="position:absolute;left:0;top:0;width:60px;height:40px">Language</button><div class="layer"><i class="mark tag"></i></div>${five}`,
    { css: '.layer{position:fixed;inset:0;pointer-events:none}.mark{position:absolute;left:0;top:0;width:36px;height:30px}.tag{pointer-events:auto}' }),
  '/cover/rule-media': () => page('Rule in a media block', `<button type="button" style="position:absolute;left:0;top:0;width:60px;height:40px">Language</button><div class="layer"><i class="mark tag"></i></div>`,
    { css: '.layer{position:fixed;inset:0;pointer-events:none}.mark{position:absolute;left:0;top:0;width:36px;height:30px}@media screen{.tag{pointer-events:auto}}' }),
  '/cover/inline-style': () => page('Style attribute', `<button type="button" style="position:absolute;left:0;top:0;width:60px;height:40px">Language</button><div class="layer"><i class="mark" style="pointer-events:auto"></i></div>`,
    { css: '.layer{position:fixed;inset:0;pointer-events:none}.mark{position:absolute;left:0;top:0;width:36px;height:30px}' }),
  '/cover/cross-origin': () => page('Cross-origin rule', `<link rel="stylesheet" href="${other}/x.css"><button type="button" style="position:absolute;left:0;top:0;width:60px;height:40px">Language</button><div class="layer"><i class="mark tag"></i></div>`,
    { css: '.layer{position:fixed;inset:0;pointer-events:none}.mark{position:absolute;left:0;top:0;width:36px;height:30px}' }),
  // a permanent cover that shows nothing: transparent, and one with text at opacity 0
  '/cover/invisible': () => page('Invisible cover', `${five}<div id="ghost" style="position:absolute;left:40px;top:110px;width:200px;height:60px"></div>`),
  '/cover/faded': () => page('Faded cover', `${five}<div id="ghost" style="position:absolute;left:40px;top:110px;width:200px;height:60px;opacity:0;background:#fff">Notice</div>`),

  // ---------------------------------------------------------------- 4. layout shift
  // a bottom sheet that slides shut after load (its top moves)
  '/shift/sheet': () => page('Sheet', `<main><p>Trail list</p></main><div id="sheet" style="position:fixed;left:0;right:0;top:260px;height:460px;background:#eee">Sheet</div>`,
    { script: `let k = 0; const t = setInterval(() => { k++; document.getElementById('sheet').style.top = (260 + k * 80) + 'px'; if (k >= 5) clearInterval(t); }, 60);` }),
  // images without dimensions, loaded one after another (as a lazy loader does)
  '/shift/images': () => page('Images', `<main>${[1, 2, 3].map(() => '<img alt="" style="display:block">').join('')}<p id="body" style="height:400px;background:#f4f4f4">Article text under the images</p></main>`,
    { script: `document.querySelectorAll('img').forEach((img, k) => setTimeout(() => { img.src = '/img?ms=0&k=' + k; }, 400 + k * 300));` }),
  // late web fonts (three files, arriving one after another) that change the line height of the text above the content
  '/shift/font': () => page('Font', `<main>${[1, 2, 3].map((k) => `<h2 style="font-family:late${k},monospace;line-height:normal;margin:0">${'Heading words '.repeat(10)}</h2>`).join('')}<p id="body" style="height:400px;background:#f4f4f4">Text under the headings</p></main>`,
    { css: [1, 2, 3].map((k) => `@font-face{font-family:late${k};src:url(/font.ttf?ms=${200 * k});font-display:swap;ascent-override:300%}`).join('') }),
  // a banner injected at the top, growing in
  '/shift/banner': () => page('Banner', `<div id="promo" style="height:0;overflow:hidden;background:#fc0">Free delivery this week</div><main id="content" style="height:600px;background:#f4f4f4">Products</main>`, { script: grow('promo', 3, 60) }),
  // an ad slot that gets its size late
  '/shift/ad': () => page('Ad slot', `<main><p>Article start</p><div id="slot" style="height:0;background:#ddd"></div><article id="story" style="height:600px;background:#f4f4f4">Story</article></main>`, { script: grow('slot', 3, 90) }),
  // content inserted above the fold, one item at a time
  '/shift/inserted': () => page('Inserted', `<main><ul id="list"></ul><section id="rest" style="height:600px;background:#f4f4f4">Older items</section></main>`,
    { script: `let k = 0; const t = setInterval(() => { k++; const li = document.createElement('li'); li.style.height = '70px'; li.textContent = 'New item ' + k; document.getElementById('list').prepend(li); if (k >= 3) clearInterval(t); }, 60);` }),
  // a panel that moves and is then removed: its node is gone when the check runs
  '/shift/removed': () => page('Removed', `<main><div id="spacer" style="height:0"></div><section id="panel" style="height:500px;background:#f4f4f4">Panel</section></main>`,
    { script: `let k = 0; const t = setInterval(() => { k++; document.getElementById('spacer').style.height = (k * 90) + 'px'; if (k >= 3) { clearInterval(t); setTimeout(() => document.getElementById('panel').remove(), 60); } }, 60);` }),
  // no shift: images with their size declared, and a sheet that slides by transform
  '/shift/none': () => page('No shift', `<main>${[150, 300, 450].map((ms) => `<img src="/img?ms=${ms}" width="600" height="150" alt="">`).join('')}<p style="height:400px">Article</p></main>`),
  '/shift/transform': () => page('Transform', `<main><p>Trail list</p></main><div id="sheet" style="position:fixed;left:0;right:0;top:260px;height:460px;background:#eee;transition:transform .3s">Sheet</div>`,
    { script: `setTimeout(() => { document.getElementById('sheet').style.transform = 'translateY(400px)'; }, 50);` }),
};

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/slow') { await wait(Number(u.searchParams.get('ms')) || 0); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
  if (u.pathname === '/img') {
    await wait(Number(u.searchParams.get('ms')) || 0);
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="150"><rect width="600" height="150" fill="#9bd"/></svg>');
  }
  if (u.pathname === '/font.ttf') { await wait(Number(u.searchParams.get('ms')) || 0); res.writeHead(200, { 'content-type': 'font/ttf' }); return res.end(font); }
  const p = pages[u.pathname];
  if (!p) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(p());
});
const xo = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/css' }); res.end('.tag{pointer-events:auto}'); });
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
await new Promise((r) => xo.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
other = `http://127.0.0.1:${xo.address().port}`;

const s = await connect({ prefix: 'fq-visual-leads-' });
/** the ↳ layout line of an open (or '' when there is none) and the full view asked right after */
const look = async (p, { after = 0 } = {}) => {
  const out = await s.call('open', { url: `${base}${p}` });
  const line = /\n(↳ layout: [^\n]*)/.exec(out)?.[1] ?? '';
  if (after) await wait(after);
  // the refs (e12) a snapshot gave the controls are left out: the expectations are about names and geometry
  const view = (await s.call('evidence', { view: 'visual' })).replace(/ e\d+(?=[ ,)]|$)/gm, '');
  if (VERBOSE) console.log(`\n### ${p}\nopen: ${line || '(no layout line)'}\n${view}\n`);
  return { line, view };
};
let r;

// ---------------------------------------------------------------- 1. inline controls that wrap over lines
for (const p of ['/wrap/para', '/wrap/nav', '/wrap/inline-button', '/wrap/three-lines', '/wrap/inline-block']) {
  r = await look(p);
  check(`${p}: controls that wrap over lines are not reported as overlapping or covered (open)`, r.line === '', r.line);
  lacks(`${p}: …nor in the full view`, r.view, 'overlap:', 'obstructed:');
}
r = await look('/wrap/overlap');
has('two links that really sit on top of each other are still an overlap (open)', r.line, /↳ layout: 2 possible issues \(overlap, obstructed\)/);
has('…and in the full view', r.view, /overlap: a "First link" and a "Second link" — overlap by \d+% of the smaller one/);
r = await look('/wrap/overlap-wrapped');
has('a link placed over the second line of a wrapped link is still an overlap', r.view, /overlap: a "the invoices of the last twel…" and a "Covering link"/);

// ---------------------------------------------------------------- 2. covers at the moment of open, said once per cover
r = await look('/cover/stuck', { after: 2200 });
has('a full-screen overlay that never leaves: five controls, one cover, said once (open)', r.line, /^↳ layout: 1 possible issue \(obstructed\): 5 controls covered by div #shade \(the whole viewport\): evidence \{view:"visual"\}$/);
has('…the full view says the same, a while later', r.view, /visual: 1 possible visual issue/, /obstructed: button "Map", button "List", button "Saved" and 2 more — 5 controls covered at their center by div #shade \(\d+×\d+px at 0,0, the whole viewport, fixed\)/);
lacks('…and no gone-cover note: it is still there', r.view, 'when the page opened');

r = await look('/cover/splash-timer', { after: 2600 });
has('a splash a timer fades later: open says plainly what covered the controls then', r.line, /^↳ layout: 1 possible issue \(obstructed\): 5 controls covered by div "Welcome" \(the whole viewport\): evidence/);
has('…the full view asked after it left says it found nothing now, and that the cover open saw is gone', r.view, /visual: no visual issue found/, /when the page opened, div "Welcome" covered 5 controls; it covers none now/);

r = await look('/cover/splash-css', { after: 2600 });
has('a splash that is already animating when the page opens is said to be animating, not as a lasting cover', r.line, /5 controls covered by div "Welcome" \(the whole viewport, animating then\)/);
has('…and is gone in the full view later', r.view, /visual: no visual issue found/, /when the page opened, div "Welcome" covered 5 controls; it covers none now/);

r = await look('/cover/loader');
check('a loader removed when its data arrives is gone before the check: nothing on open', r.line === '', r.line);
lacks('…nor in the full view', r.view, 'obstructed:');

r = await look('/cover/skeleton', { after: 2000 });
has('a skeleton with a shimmer that never ends is a plain cover at open (an endless animation is not leaving)', r.line, /5 controls covered by div #skeleton \(\d+% of the viewport\)/);
lacks('…it is not called animating', r.line, 'animating');
has('…and the full view later says it is gone', r.view, /when the page opened, div #skeleton covered 5 controls; it covers none now/);

r = await look('/cover/banner');
has('a consent banner over a control is reported, with its place and that it is fixed (open)', r.line, /↳ layout: 1 possible issue \(obstructed\): evidence/);
has('…the full view names the banner and its geometry; a visible cover needs no rule lookup', r.view, /obstructed: button "Load more" — covered at its center by div "We use cookies to run this sh…" \(\d+×\d+px at 0,\d+, \d+% of the viewport, fixed\)/);
lacks('…no rule and no paints-nothing for a visible banner', r.view, 'from rule', 'paints nothing');

r = await look('/cover/fixed-header');
has('a fixed header over the first control is reported', r.view, /obstructed: button "Departments" — covered at its center by header "Shop" \(\d+×60px at 0,0, fixed\)/);
r = await look('/cover/sticky-header');
check('a sticky header that takes its room covers nothing: silent', r.line === '', r.line);

r = await look('/cover/chat');
has('a chat bubble over a link in the corner is reported with its size and place', r.view, /obstructed: a "Next page" — covered at its center by div #chat \(64×64px at \d+,\d+, fixed\)/);
r = await look('/cover/chat-free');
check('the same chat bubble over nothing: silent', r.line === '', r.line);

r = await look('/cover/dialog');
check('a modal dialog covers on purpose: silent', r.line === '', r.line);

r = await look('/cover/invisible', { after: 500 });
has('a permanent invisible cover over one control: one issue on open', r.line, /^↳ layout: 1 possible issue \(obstructed\): evidence \{view:"visual"\}$/);
has('…the same count in the full view, and it paints nothing', r.view, /visual: 1 possible visual issue/, /obstructed: button "Map" — covered at its center by div #ghost \(200×60px at 40,110, paints nothing\)/);

// ---------------------------------------------------------------- 3. where a cover's clicks come from
r = await look('/cover/rule');
has('an empty element that a class rule makes take clicks: size, place, paints nothing and the rule', r.view,
  /obstructed: button "Language" — covered at its center by i \.mark \(36×30px at 0,0, fixed, paints nothing, pointer-events:auto from rule "\.tag"\)/);
r = await look('/cover/rule-media');
has('…a rule inside a media block is found too', r.view, /pointer-events:auto from rule "\.tag"/);
r = await look('/cover/inline-style');
has('…a style attribute is named as such', r.view, /i \.mark \(36×30px at 0,0, fixed, paints nothing, pointer-events:auto from its style attribute\)/);
r = await look('/cover/cross-origin');
has('…with the rule in a cross-origin stylesheet: the facts, and nothing about the rule', r.view, /i \.mark \(36×30px at 0,0, fixed, paints nothing\)/);
lacks('…no guess about the rule', r.view, 'from rule', 'style attribute');
r = await look('/cover/faded');
has('a cover with text at opacity 0 paints nothing', r.view, /covered at its center by div "Notice" \(200×60px at 40,110, paints nothing\)/);
lacks('…its pointer-events are its parent\'s: no rule lookup', r.view, 'from rule');

// ---------------------------------------------------------------- 4. what moved in a layout shift
const shift = /layout-shift: page — cumulative layout shift (\d+\.\d+) from (\d+) shifts without user input[^\n]*; most from /;
r = await look('/shift/sheet');
has('a sheet that slides: the shift names the sheet, from → to', r.view, shift, /most from div "Sheet" \(0,260 \d+×460 → 0,\d+ \d+×\d+\)/);
r = await look('/shift/images', { after: 1500 });
has('images without dimensions: the shift names the text they pushed down', r.view, shift, /most from p "Article text under the images" \(/);
r = await look('/shift/font');
has('a late web font: the shift names the text it moved', r.view, shift, /most from p "Text under the headings" \(/);
r = await look('/shift/banner');
has('a banner injected at the top: the shift names the content it pushed down', r.view, shift, /most from main "Products" \(0,0 \d+×600 → 0,\d+ \d+×600\)/);
r = await look('/shift/ad');
has('an ad slot that gets its size late: the shift names the story it pushed down', r.view, shift, /most from article "Story" \(/);
r = await look('/shift/inserted');
has('content inserted above the fold: the shift names what it pushed down', r.view, shift, /most from section "Older items" \(/);
r = await look('/shift/removed');
has('a moved element that is gone by the check is said as removed', r.view, shift, /most from an element since removed \(/);
for (const p of ['/shift/none', '/shift/transform']) {
  r = await look(p);
  lacks(`${p}: no shift, no lead`, `${r.line}\n${r.view}`, 'layout-shift');
}

await s.close();
srv.close(); xo.close();
process.exit(done() ? 1 : 0);
