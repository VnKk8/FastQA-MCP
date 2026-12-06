// A target named by its text that several elements match, when the first of them is out of view: another slide of a
// carousel, a pane a clipping box hides, an item far up a long list, a field in a closed drawer. A person acts on the
// match they see. So does the step, and it says which one it took. A page whose first match is in view, or with no
// match in view at all, is treated as before, and everything that refused before still refuses. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, done } = suite('on-screen');

const html = (title, style, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0}${style}</style></head><body>${body}<p role="status" id="st" style="position:fixed;right:0;bottom:0"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;
// three slides side by side in a scroller 600px wide; "Next plan" moves it on by one slide
const strip = (tag, word, last = '') => `<button type="button" id="next">Next plan</button>
<${tag === 'li' ? 'ul' : 'div'} class="strip" id="strip">${['Alpha', 'Beta', 'Gamma'].map((p, i) => `<${tag} class="slide"><h2>${p}</h2><button type="button" aria-label="${word} ${p}" onclick="say('${word} ${p}: done')"${i === 2 ? last : ''}>${word} ›</button></${tag}>`).join('')}</${tag === 'li' ? 'ul' : 'div'}>`;
const STRIP = '.strip{display:flex;overflow-x:auto;width:600px;margin:0;padding:0;list-style:none}.slide{flex:0 0 600px;height:200px}';
const NEXT = "document.getElementById('next').onclick = () => { document.getElementById('strip').scrollLeft += 600; };";

const pages = {
  // a scroller: after "Next plan" the first slide is left of the screen, the third is on the screen but cut off
  '/slides': () => html('Slides', STRIP, strip('div', 'Open', ' disabled'), NEXT),
  // the slides in a shadow root, the scroller outside it and 620px from the left: two slides on, the first is left of
  // the screen, the second is on the screen but cut off by the scroller, the third is in view
  '/shadow': () => html('Shadow', `${STRIP}.strip{margin-left:620px}`,
    `<button type="button" id="next">Next plan</button><div class="strip" id="strip"><div id="host" style="display:flex;flex:0 0 1800px"></div></div>`,
    `${NEXT} document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(['Alpha', 'Beta', 'Gamma'].map((p) => `<div style="flex:0 0 600px;height:200px"><h2>${p}</h2><button type="button" aria-label="Open ${p}" onclick="say('Open ${p}: done')">Open ›</button></div>`).join(''))};`),
  // the same slides as list items: one label in several records, which was refused before and still is
  '/items': () => html('Items', STRIP, strip('li', 'Open'), NEXT),
  // the same slides with a destructive label
  '/remove': () => html('Remove', STRIP, strip('div', 'Delete'), NEXT),
  // nothing scrolls: a box that clips, and a track moved by a transform. Every pane keeps a place inside the viewport
  '/track': () => html('Track', '.box{margin-left:400px;width:300px;overflow:hidden}.track{display:flex;width:900px}.pane{flex:0 0 300px;height:120px}',
    `<button type="button" id="fwd">Forward</button><div class="box"><div class="track" id="track">${['Small', 'Medium', 'Large'].map((p) => `<div class="pane"><button type="button" aria-label="Choose ${p}" onclick="say('Chose ${p}')">Choose</button></div>`).join('')}</div></div>`,
    "document.getElementById('fwd').onclick = () => { document.getElementById('track').style.transform = 'translateX(-300px)'; };"),
  // a long list, scrolled down by a link: the same link text in every item, the first far above the screen
  '/list': () => html('List', '.item{height:400px}.item h3{margin:0;padding:20px 0}',
    `<button type="button" id="jump">Jump to item 11</button>${Array.from({ length: 30 }, (_, i) => `<div class="item" id="i${i + 1}"><h3>Item ${i + 1}</h3><a href="#" onclick="say('Details of item ${i + 1}');return false">Details</a></div>`).join('')}`,
    "document.getElementById('jump').onclick = () => { document.getElementById('i11').scrollIntoView(); };"),
  // a field label used twice: in a closed drawer left of the screen, and in the page
  '/drawer': () => html('Drawer', '.drawer{position:fixed;top:0;left:-320px;width:300px}main{padding:40px}',
    `<div class="drawer"><form><label>Email <input name="e1" oninput="say('drawer: ' + this.value)"></label></form></div><main><form><label>Email <input name="e2" oninput="say('page: ' + this.value)"></label></form></main>`),
  // the first match is in view although a parent of it clips: an absolutely placed menu is not cut off by that parent
  '/menu': () => html('Menu', '',
    `<div style="overflow:hidden;width:120px;height:30px"><div style="position:absolute;left:300px;top:120px"><button type="button" onclick="say('Menu edit')">Edit</button></div></div>
<div style="margin-top:220px"><button type="button" onclick="say('Page edit')">Edit</button></div>`),
  // no match is in view: both are below the fold
  '/below': () => html('Below', '', `<div style="margin-top:2000px"><button type="button" onclick="say('More A')">More</button><div style="height:300px"></div><button type="button" onclick="say('More B')">More</button></div>`),
};

const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const body = pages[u.pathname]?.();
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000; // a refused step here idles over 5 s; see bench/motion.mjs
const base = `http://127.0.0.1:${app.address().port}`;
const IN_VIEW = /matches \d+ elements: took/;

const s = await connect({ prefix: 'fq-view-' });

// ---------------------------------------------------------------- 1. a carousel moved on by one slide
{
  await s.call('open', { url: `${base}/slides` });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Open' }, { do: 'expect_text', value: 'Open Alpha: done' }] });
  has('slides: with the first slide in view, "Open" is the first slide\'s button, as before', out, /^PASSED 2\/2/);
  lacks('slides: and nothing is said about a choice', out, IN_VIEW);

  out = await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'click', target: 'Open' }, { do: 'expect_text', value: 'Open Beta: done' }] });
  has('slides: after the carousel moved on, "Open" is the button of the slide in view', out, /^PASSED 3\/3/);
  has('slides: the step says which of the matches it took, and that the first is out of view', out,
    '↳ "Open" matches 3 elements: took "Open Beta", the only one in view (the first, "Open Alpha", is out of view)');

  out = await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'expect_disabled', target: 'Open' }] });
  has('slides: an assertion with that target looks at the slide in view too (its button is disabled)', out, /^PASSED 2\/2/);

  out = await s.call('act', { steps: [{ do: 'click', target: 'Open' }], strict: true });
  has('slides: strict mode still picks none of several matches', out, /^FAILED at step 1\/1/, 'strict mode will not pick one');
}

// ---------------------------------------------------------------- 2. the choice is recorded, replayed and exported
{
  await s.call('open', { url: `${base}/slides` });
  await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'click', target: 'Open' }, { do: 'expect_text', value: 'Open Beta: done' }] });
  await s.call('flow', { action: 'save', name: 'second-slide' });
  const run = await s.call('flow', { action: 'run', name: 'second-slide' });
  has('flow: a replay takes the slide in view again', run, '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'second-slide' });
  // "Open" is a word of the buttons' names ("Open Beta"): the spec says so in a form a person reads
  has('flow: the exported spec clicks the element that was clicked, not the first match', spec, /getByRole\('button', \{ name: \/\\bOpen\\b\/i \}\)\.nth\(1\)\.click\(\)/);
}

// ---------------------------------------------------------------- 3. what refused before still refuses
{
  await s.call('open', { url: `${base}/items` });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'click', target: 'Open' }] });
  has('items: one label in several list items is still refused, whichever is in view', out, /^FAILED at step 2\/2/, 'in different rows or cards');
  lacks('items: and nothing was opened', out, ': done');

  await s.call('open', { url: `${base}/remove` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'click', target: 'Delete' }] });
  has('remove: a destructive label with several matches is still refused', out, /^FAILED at step 2\/2/, 'does not guess the target of a destructive action');
  lacks('remove: and nothing was deleted', out, ': done');
}

// ---------------------------------------------------------------- 4. a clipping box, with every pane inside the viewport
{
  await s.call('open', { url: `${base}/track` });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Forward' }, { do: 'click', target: 'Choose' }, { do: 'expect_text', value: 'Chose Medium' }] });
  has('track: the pane the box shows is taken, not a pane the box hides', out, /^PASSED 3\/3/);
  has('track: and the step says so', out, '↳ "Choose" matches 3 elements: took "Choose Medium", the only one in view (the first, "Choose Small", is out of view)');
}

// ---------------------------------------------------------------- 4b. slides in a shadow root, clipped by a parent outside it
{
  await s.call('open', { url: `${base}/shadow` });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Next plan' }, { do: 'click', target: 'Next plan' }, { do: 'click', target: 'Open' }, { do: 'expect_text', value: 'Open Gamma: done' }] });
  has('shadow: a slide that a scroller outside its shadow root cuts off is not taken for one in view', out, /^PASSED 4\/4/,
    '↳ "Open" matches 3 elements: took "Open Gamma", the only one in view (the first, "Open Alpha", is out of view)');
}

// ---------------------------------------------------------------- 5. a long list scrolled down
{
  await s.call('open', { url: `${base}/list` });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Jump to item 11' }, { do: 'click', target: 'Details' }, { do: 'expect_text', value: 'Details of item 11' }] });
  has('list: the first link in view is taken, not the one far above the screen', out, /^PASSED 3\/3/);
  has('list: equal names are not repeated, and the step says how many are in view', out, '↳ "Details" matches 30 elements: took the first of the 2 in view (the first in the page is out of view)');
}

// ---------------------------------------------------------------- 6. a field label
{
  await s.call('open', { url: `${base}/drawer` });
  const out = await s.call('act', { steps: [{ do: 'fill', target: 'Email', value: 'a@example.test' }, { do: 'expect_text', value: 'page: a@example.test' }] });
  has('drawer: the field in view is filled, not the one in the closed drawer', out, /^PASSED 2\/2/);
  has('drawer: and the step says so, without what was typed', out, '↳ "Email" matches 2 elements: took the only one in view (the first in the page is out of view)');
}

// ---------------------------------------------------------------- 7. the first match stays when it is in view, or when none is
{
  await s.call('open', { url: `${base}/menu` });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Edit' }, { do: 'expect_text', value: 'Menu edit' }] });
  has('menu: a menu placed outside a clipping parent is in view and stays the target', out, /^PASSED 2\/2/);
  lacks('menu: nothing is said about a choice', out, IN_VIEW);

  await s.call('open', { url: `${base}/below` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'More' }, { do: 'expect_text', value: 'More A' }] });
  has('below: with no match in view the first one is taken, as before', out, /^PASSED 2\/2/);
  lacks('below: nothing is said about a choice', out, IN_VIEW);
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
