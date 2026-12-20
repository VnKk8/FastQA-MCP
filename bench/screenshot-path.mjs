// A screenshot the agent asks for is kept in artifacts/ like a failure screenshot, and its path is one line of the result:
// the same switch (artifacts.screenshots), the same bound (artifacts.maxScreenshots), the same lane name in the file. A
// phone session keeps its touch screen after any screenshot.
import http from 'node:http';
import path from 'node:path';
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { connect, suite } from './lib.mjs';

const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  res.setHeader('content-type', 'text/html');
  const red = 'background:#f00;border:0;margin:0;display:block';
  // a phone page that says, on a button press, what the page reads about its screen: touch points, pointer, hover, size,
  // pixel ratio and zoom; a strip that counts the touch swipes it gets; a panel taller than a phone's screen
  if (p === '/phone') return res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gallery</title><body style="margin:0">
<h1>Gallery</h1><button type="button" id="read">Read the screen</button><p id="sig" role="status"></p><p id="swiped"></p>
<div id="strip" style="height:120px;background:#cde;touch-action:none">Photos</div>
<div id="panel" style="height:2400px;background:linear-gradient(#eee,#999)">Long panel</div>
<script>
const q = (m) => matchMedia(m).matches; let n = 0;
document.getElementById('read').onclick = () => { document.getElementById('sig').textContent = 'touch points ' + navigator.maxTouchPoints + ', pointer ' + (q('(pointer: coarse)') ? 'coarse' : 'fine') + ', hover ' + (q('(hover: none)') ? 'none' : 'hover') + ', screen ' + innerWidth + 'x' + innerHeight + ' at ' + devicePixelRatio + ', zoom ' + visualViewport.scale; };
document.getElementById('strip').addEventListener('touchend', () => { document.getElementById('swiped').textContent = 'touch swipe ' + (++n) + ' on the strip'; });
</script>`);
  if (p === '/tall') return res.end('<!doctype html><title>Tall</title><body style="margin:0"><h1>Trail map</h1><div style="height:2600px;background:linear-gradient(#eee,#999)">a long page</div><p>The end</p>');
  res.end(`<!doctype html><title>Invoices</title><body style="margin:0"><h1>Invoices</h1><button type="button">Pay</button>
<div id="secret" style="width:200px;height:100px;${red}"></div><input type="password" aria-label="Password" style="width:200px;height:60px;${red}"></body>`);
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('screenshot-path');

const { chromium } = await import('playwright');
const browser = await chromium.launch();
const page = await browser.newPage();
/** size of a JPEG and how many strongly red pixels it has */
const look = (b64) => page.evaluate(async (src) => {
  const img = new Image(); img.src = src; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let red = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 70 && d[i + 2] < 70) red++;
  return { w: img.width, h: img.height, red };
}, `data:image/jpeg;base64,${b64}`);

const shot = async (s, args = {}) => {
  const r = await s.raw('screenshot', args);
  const img = r.content.find((x) => x.type === 'image');
  const text = r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
  const file = /^screenshot saved: (.+)$/m.exec(text)?.[1];
  return { r, img: img?.data, text, file, saved: file && existsSync(file) ? readFileSync(file) : undefined };
};
const shots = (s) => readdirSync(path.join(s.dir, 'artifacts')).filter((n) => /^shot-/.test(n)).sort();
const isJpeg = (b) => !!b && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

// ---------------------------------------------------------------- the default: the path is one line, the file is a JPEG
{
  const s = await connect({ prefix: 'fq-shotpath-1-' });
  await s.call('open', { url: `${base}/`, fresh: true });
  let g = await shot(s);
  console.log(`--- viewport result:\n${g.r.content.map((x) => (x.type === 'text' ? x.text : `[${x.type}]`)).join('\n')}`);
  has('the result says where the screenshot is, in the form of the failure line', g.text, /^screenshot saved: .*artifacts[\\/]shot-\d{13}\.jpg$/m);
  check('…one line, and the path is absolute inside the data directory', g.file && path.isAbsolute(g.file) && g.file.startsWith(path.join(s.dir, 'artifacts')) && g.text.split('\n').filter((l) => /saved/.test(l)).length === 1, g.text);
  check('…the file exists and is a JPEG', isJpeg(g.saved), String(g.file));
  const kept = await look(g.saved.toString('base64'));
  const sent = await look(g.img);
  check('viewport: the file is the page as taken, at full size', kept.w === 1280 && kept.h === 800, JSON.stringify(kept));
  check('…while the image returned is scaled down, and says so', sent.w < kept.w && /shown at \d+% of 1280×800 px/.test(g.text), JSON.stringify(sent) + g.text);

  g = await shot(s, { target: 'Pay' });
  has('target: the path too', g.text, /^screenshot saved: .*shot-\d{13}\.jpg$/m);
  const el = await look(g.saved.toString('base64'));
  const elSent = await look(g.img);
  check('…the file is the element, the same size as the image returned', isJpeg(g.saved) && el.w === elSent.w && el.h === elSent.h && el.w < 200, JSON.stringify({ el, elSent }));

  await s.call('open', { url: `${base}/tall` });
  g = await shot(s, { full_page: true });
  has('full_page: the path too', g.text, /^screenshot saved: .*shot-\d{13}\.jpg$/m);
  const full = await look(g.saved.toString('base64'));
  check('…the file is the whole page', isJpeg(g.saved) && full.w === 1280 && full.h > 2600, JSON.stringify(full));

  // a failure screenshot has the same line, from the same folder
  const bad = await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 500 }] });
  has('a failed step says its screenshot in the same form', bad, /^screenshot saved: .*artifacts[\\/]fail-\d{13}\.jpg$/m);
  check('every screenshot has a file of its own', new Set(shots(s)).size === 3 && shots(s).length === 3, shots(s).join(','));
  // the unmasked page has red in it: the file holds it (the checks below depend on this)
  await s.call('open', { url: `${base}/` });
  g = await shot(s);
  check('without masks the red boxes are in the file (control for the masks below)', (await look(g.saved.toString('base64'))).red > 5000, JSON.stringify(await look(g.saved.toString('base64'))));
  await s.close();
}

// ---------------------------------------------------------------- a lane's name is in the file name
{
  const s = await connect({ prefix: 'fq-shotpath-2-' });
  await s.call('open', { url: `${base}/`, fresh: true, lane: 'checkout' });
  const g = await shot(s, { lane: 'checkout' });
  has('lane: the lane name is in the file name, as for failure screenshots', g.text, /^screenshot saved: .*artifacts[\\/]shot-checkout-\d{13}\.jpg$/m);
  check('…and the file is there', isJpeg(g.saved));
  await s.call('open', { url: `${base}/`, lane: 'cart', fresh: true });
  const h = await shot(s, { lane: 'cart' });
  check('…another lane has its own', /shot-cart-\d{13}\.jpg$/.test(h.file ?? '') && h.file !== g.file, `${g.file} ${h.file}`);
  await s.call('close', { lane: 'cart' });
  await s.close();
}

// ---------------------------------------------------------------- masks: the file is the masked image, never the page behind it
{
  const s = await connect({ prefix: 'fq-shotpath-3-', config: { privacy: { maskSelectors: ['#secret'] } } });
  await s.call('open', { url: `${base}/`, fresh: true });
  await s.call('act', { steps: [{ do: 'fill', target: 'Password', value: 'hunter2' }] });
  for (const [name, args] of [['viewport', {}], ['full page', { full_page: true }]]) {
    const g = await shot(s, args);
    const k = await look(g.saved.toString('base64'));
    const t = await look(g.img);
    has(`masks, ${name}: the note about the covers is still there, with the path`, g.text, /1 filled password field and 1 element from privacy\.maskSelectors/, /^screenshot saved: /m);
    check(`masks, ${name}: nothing red (the covered fields) in the file or in the image returned`, k.red < 50 && t.red < 50, JSON.stringify({ k, t }));
  }
  await s.close();
}

// ---------------------------------------------------------------- the bound is shared, and requested screenshots go first
{
  const s = await connect({ prefix: 'fq-shotpath-4-', config: { artifacts: { maxScreenshots: 3 } } });
  await s.call('open', { url: `${base}/`, fresh: true });
  const bad = await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 500 }] });
  const failFile = /^screenshot saved: (.+)$/m.exec(bad)?.[1];
  mkdirSync(path.join(s.dir, 'artifacts'), { recursive: true });
  writeFileSync(path.join(s.dir, 'artifacts', 'notes.txt'), 'mine');
  // one asked for every two minutes: an image kept within the last minute is still named by its result and stays
  // (1.4.4), so each is made two minutes old before the next
  const old = (f) => { if (!existsSync(f)) return; const t = new Date(Date.now() - 120_000); utimesSync(f, t, t); };
  const files = [];
  for (let i = 0; i < 5; i++) { if (i) old(files[i - 1]); files.push((await shot(s)).file); }
  const left = readdirSync(path.join(s.dir, 'artifacts')).filter((n) => /\.jpg$/.test(n));
  check('max 3: three pictures are left, however many were asked for', left.length === 3, left.join(','));
  check('…the newest two screenshots asked for', !files.slice(0, 3).some(existsSync) && files.slice(3).every(existsSync), files.map((f) => `${path.basename(f)}:${existsSync(f)}`).join(' '));
  check('…and the failure screenshot is kept: it is not pushed out by screenshots asked for', !!failFile && existsSync(failFile), String(failFile));
  check('…and a file that is not a screenshot is never touched', existsSync(path.join(s.dir, 'artifacts', 'notes.txt')));
  // when only failures fill the bound, the oldest of them go, as before
  old(files[4]);
  for (let i = 0; i < 4; i++) await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 300 }] });
  // 1.4.4: an image asked for a moment ago is not what makes room, also with the bound full of failure screenshots
  const fresh = (await shot(s)).file;
  const fresh2 = (await shot(s)).file;
  check('an image asked for a moment ago stays when the next one is kept, with the bound full of failure screenshots', existsSync(fresh) && existsSync(fresh2) && readdirSync(path.join(s.dir, 'artifacts')).filter((n) => /\.jpg$/.test(n)).length === 3, `${existsSync(fresh)} ${existsSync(fresh2)}`);
  // …and neither is the failure screenshot of a step that fails right then: its result names the file
  const fresh3 = (await shot(s)).file;
  const failed = await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 300 }] });
  const named = /^screenshot saved: (.+)$/m.exec(failed)?.[1];
  check('a failure screenshot stays when the bound is full of images asked for a moment ago', !!named && existsSync(named) && readdirSync(path.join(s.dir, 'artifacts')).filter((n) => /\.jpg$/.test(n)).length === 3, `${named} ${named && existsSync(named)}`);
  old(fresh3);
  old(fresh); old(fresh2);
  for (let i = 0; i < 2; i++) await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 300 }] });
  check('failure screenshots alone are still bounded', readdirSync(path.join(s.dir, 'artifacts')).filter((n) => /^fail-.*\.jpg$/.test(n)).length === 3);
  await s.close();
}

// ---------------------------------------------------------------- the switch off: the result is what it was
{
  const s = await connect({ prefix: 'fq-shotpath-5-', config: { artifacts: { screenshots: false } } });
  await s.call('open', { url: `${base}/`, fresh: true });
  let g = await shot(s);
  check('artifacts.screenshots false: the image and the scale note, as before; no path', g.r.content.length === 2 && /^shown at \d+% of 1280×800 px: screenshot \{target\} gives a part at full size$/.test(g.text) && !g.file, g.text);
  g = await shot(s, { target: 'Pay' });
  check('…for an element too', g.r.content.length === 1 && g.r.content[0].type === 'image');
  check('…and nothing is written', !existsSync(path.join(s.dir, 'artifacts')) || readdirSync(path.join(s.dir, 'artifacts')).length === 0);
  const bad = await s.call('act', { steps: [{ do: 'click', target: 'Nothing like this', timeout: 500 }] });
  lacks('…a failed step has no screenshot either', bad, 'screenshot saved');
  await s.close();
  const u = await connect({ prefix: 'fq-shotpath-7-', config: { artifacts: { screenshots: false } }, env: { FASTQA_SCREENSHOT_SCALE: 'off' } });
  await u.call('open', { url: `${base}/`, fresh: true });
  g = await shot(u);
  check('…unscaled, it is the image alone: the result of 1.0.7', g.r.content.length === 1 && g.r.content[0].type === 'image');
  await u.close();
  const m = await connect({ prefix: 'fq-shotpath-6-', config: { artifacts: { screenshots: false }, privacy: { maskSelectors: ['#secret'] } }, env: { FASTQA_SCREENSHOT_SCALE: 'off' } });
  await m.call('open', { url: `${base}/`, fresh: true });
  g = await shot(m);
  check('off, with a mask: the note about the cover is the only text', g.r.content.length === 2 && /^privacy: 1 element from privacy\.maskSelectors is covered by a grey box in screenshots; the box is FastQA's, not part of the page$/.test(g.text), g.text);
  await m.close();
}

// ---------------------------------------------------------------- a phone keeps its touch screen after every screenshot
// A screenshot of more than the screen (the whole page, an element taller than the screen) made Chromium drop the touch
// screen of the session: no touch points, a fine pointer that hovers, swipes by mouse. The page says what it reads.
{
  const s = await connect({ prefix: 'fq-shotpath-touch-' });
  await s.call('open', { url: `${base}/phone`, device: 'iPhone 13', fresh: true });
  const PHONE = 'touch points 1, pointer coarse, hover none, screen 390x664 at 3, zoom 1';
  const read = () => s.call('act', { steps: [{ do: 'click', target: 'Read the screen' }, { do: 'expect_text', value: PHONE, timeout: 1000 }] });
  let swipes = 0;
  const swipe = () => s.call('act', { steps: [{ do: 'swipe', target: 'css=#strip', value: 'left 100' }, { do: 'expect_text', value: `touch swipe ${++swipes} on the strip`, timeout: 1000 }] });
  has('a phone session: the page reads a touch screen before any screenshot', await read(), 'PASSED 2/2');
  for (const [name, args] of [['a screenshot of the screen', {}], ['a screenshot of a small element', { target: 'Read the screen' }],
    ['a full-page screenshot', { full_page: true }], ['a screenshot of an element taller than the screen', { target: 'css=#panel' }]]) {
    const g = await shot(s, args);
    check(`${name} is taken`, !!g.img, g.text);
    has(`after ${name}: touch points, pointer, hover, screen size, pixel ratio and zoom read as before`, await read(), 'PASSED 2/2');
    has('…a swipe goes by touch, and the page gets its touch events', await swipe(), 'PASSED 2/2', /↳ swiped 100px left by touch/);
  }
  await s.call('open', { url: `${base}/phone` });
  has('…and so after the page is loaded again', await read(), 'PASSED 2/2');
  await s.close();
  const d = await connect({ prefix: 'fq-shotpath-desk-' });
  await d.call('open', { url: `${base}/phone`, fresh: true });
  await shot(d, { full_page: true });
  has('a desktop session after a full-page screenshot: no touch screen, as before', await d.call('act', { steps: [{ do: 'click', target: 'Read the screen' }, { do: 'expect_text', value: 'touch points 0, pointer fine, hover hover, screen 1280x800 at 1, zoom 1', timeout: 1000 }] }), 'PASSED 2/2');
  has('…and a swipe there is a mouse drag', await d.call('act', { steps: [{ do: 'swipe', target: 'css=#strip', value: 'left 100' }] }), /↳ swiped 100px left by mouse/);
  await d.close();
}

await browser.close();
srv.close();
process.exit(done() ? 1 : 0);
