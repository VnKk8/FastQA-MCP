// FASTQA_VIEWPORT: the size of the page, or "maximized". A size is the size of the page in every session, as before.
// "maximized" is for a person who watches: the headed window that fastqa started fills the screen and the page takes
// the size of the window. A session with no such window (a headless browser, a device profile) keeps the size it always
// had, and a value that is neither is an error that names the setting. What reads the size of the page (the frames on
// the screen, the window size in a bug report) reads the real one. End to end over MCP; the headed part needs a display.
import http from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { connect, suite } from './lib.mjs';
import { chromium } from 'playwright';
import { viewportOf } from '../dist/session.js';
import { jpegSize } from '../dist/compute.js';
import { frameScale } from '../dist/visual-frame.js';

const { check, has, lacks, done } = suite('viewport');

// a page that says its own size and the screen's, with a frame fixed to its bottom right corner
const srv = http.createServer((q, r) => {
  r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  // a canvas as large as the window that says where it was pressed and released, a red corner at its bottom right, a
  // button near that corner and a password field that holds a value
  if (q.url === '/board') return r.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Board</title><style>html,body{margin:0;height:100%;overflow:hidden}canvas{display:block}
    #far{position:fixed;right:150px;bottom:60px;width:120px;height:40px}#pw{position:fixed;right:300px;top:100px;width:200px;height:30px}#st{position:fixed;left:10px;top:10px;margin:0}</style></head><body>
    <canvas id="c" aria-label="Board"></canvas><p id="st" role="status">nothing yet</p><button type="button" id="far" onclick="document.getElementById('st').textContent = 'Far pressed'">Far</button>
    <label style="position:fixed;right:510px;top:105px">Secret <input id="pw" type="password" value="hunter2-not-real"></label>
    <script>const c = document.getElementById('c'); c.width = innerWidth; c.height = innerHeight; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#e00000'; g.fillRect(c.width - 100, c.height - 100, 100, 100);
    let down = ''; c.addEventListener('mousedown', (e) => { down = e.clientX + ',' + e.clientY; }); c.addEventListener('mouseup', (e) => { document.getElementById('st').textContent = 'pressed ' + down + ' released ' + e.clientX + ',' + e.clientY + ' in ' + innerWidth + 'x' + innerHeight; });</script></body></html>`);
  if (q.url === '/inner') return r.end('<!doctype html><html lang="en"><head><title>Inner</title></head><body><button type="button">Inside</button></body></html>');
  r.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Size</title><style>body{margin:0}</style></head><body><main><h1>Size</h1><p id="sz"></p>
    <button type="button" onclick="window.open('/inner', 'w', 'width=500,height=400')">Open a small window</button></main>
    <iframe title="Inner" src="/inner" style="position:fixed;right:40px;bottom:40px;width:300px;height:120px;border:0"></iframe>
    <script>const say = () => { document.getElementById('sz').textContent = 'Page ' + innerWidth + 'x' + innerHeight + ' of ' + screen.availWidth + 'x' + screen.availHeight + ' outer ' + outerWidth + 'x' + outerHeight; }; say(); addEventListener('resize', say); setInterval(say, 100);</script></body></html>`);
});
srv.keepAliveTimeout = 60_000;
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${srv.address().port}/`;
const sizes = (out) => { const m = /Page (\d+)x(\d+) of (\d+)x(\d+) outer (\d+)x(\d+)/.exec(out); return m ? { w: +m[1], h: +m[2], aw: +m[3], ah: +m[4], ow: +m[5], oh: +m[6] } : undefined; };
const said = (s) => s.stderr.join('');
// the sizes the page says a moment after it was opened (a window that was just shown has no outer size yet)
const sizesNow = async (s, lane) => { await new Promise((ok) => setTimeout(ok, 400)); return sizes(await s.call('act', { steps: [{ do: 'read', value: 'Page' }], ...(lane ? { lane } : {}) })); };

// 1. the setting, read
check('no value is 1280×800', JSON.stringify(viewportOf(undefined)) === '{"width":1280,"height":800}' && JSON.stringify(viewportOf('  ')) === '{"width":1280,"height":800}');
check('a size is read as width and height', JSON.stringify(viewportOf('1024x600')) === '{"width":1024,"height":600}' && JSON.stringify(viewportOf(' 1920 X 1080 ')) === '{"width":1920,"height":1080}' && JSON.stringify(viewportOf('800×600')) === '{"width":800,"height":600}');
check('"maximized" is read in its spellings', ['maximized', 'Maximized', 'MAXIMISED', 'max', 'maximize'].every((v) => viewportOf(v).maximized === true));
for (const bad of ['banana', '1280', '1280x', 'x800', '0x800', '1280x0', '1280x800x2', '-1280x800', 'fullscreen']) {
  let said; try { viewportOf(bad); } catch (e) { said = String(e.message); }
  check(`${JSON.stringify(bad)} is refused with the setting's name and what it takes`, !!said && said.includes('FASTQA_VIEWPORT') && said.includes(JSON.stringify(bad)) && said.includes('WIDTHxHEIGHT') && said.includes('maximized'), said);
}

// 2. headless: a size is the page's size; "maximized" has no window to maximize
{
  const s = await connect({ prefix: 'fq-view-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: '' } });
  has('no setting: the page is 1280×800', await s.call('open', { url }), 'Page 1280x800 of');
  lacks('…and nothing is said about a window', said(s), 'FASTQA_VIEWPORT');
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-view-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: '1024x600' } });
  has('a size: the page has it', await s.call('open', { url }), 'Page 1024x600 of');
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-view-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: 'maximized' } });
  const out = await s.call('open', { url });
  has('"maximized" in a headless session: the page is 1280×800, as with no setting', out, 'Page 1280x800 of');
  has('…the frame in its corner is on the screen', out, 'frame "Inner"', 'button "Inside"');
  has('…and the server says once why', said(s), 'FASTQA_VIEWPORT=maximized is for a headed window (FASTQA_HEADED=true)', '1280×800');
  await s.call('open', { url, fresh: true });
  check('…once', said(s).split('FASTQA_VIEWPORT=maximized').length === 2, said(s));
  has('a device keeps its own screen', await s.call('open', { url, device: 'iPhone 13' }), 'Page 390x');
  const shot = await s.raw('screenshot', { visual: true });
  check('a visual frame is returned as before', shot.content.some((c) => c.type === 'image') && /Visual frame V-[0-9a-f]{8} · 390×\d+ px/.test(shot.content.map((c) => c.text ?? '').join('\n')), JSON.stringify(shot.content.map((c) => c.text ?? c.type)).slice(0, 300));
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-view-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: 'banana' } });
  const r = await s.raw('open', { url });
  const out = r.content.map((c) => c.text ?? '').join('\n');
  check('a value that is no size is an error of the open, with the setting named', !!r.isError && out.includes('FASTQA_VIEWPORT is "banana"') && out.includes('WIDTHxHEIGHT'), out.slice(0, 400));
  await s.close();
}

// 3. a view larger than a frame is returned as: the image is smaller, and a point of it is a place on the page
check('a view that fits is not scaled', frameScale(1280, 800) === 1 && frameScale(1920, 1080) === 1 && frameScale(2000, 1300) === 1 && frameScale(390, 844) === 1);
check('a larger one is scaled to fit 2000 px an edge and 2.6 million pixels', Math.abs(frameScale(2560, 1305) - 0.78125) < 1e-9 && frameScale(1300, 2600) < 1 && frameScale(2000, 1301) < 1 && 3840 * 2000 * frameScale(3840, 2000) ** 2 <= 2_600_001);
const words = (r) => r.content.map((c) => c.text ?? '').join('\n');
const picture = (r) => Buffer.from(r.content.find((c) => c.type === 'image')?.data ?? '', 'base64');
const frameId = (r) => /Visual frame (V-[0-9a-f]{8})/.exec(words(r))?.[1];
{
  const s = await connect({ prefix: 'fq-view-big-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: '2560x1305' } });
  await s.call('open', { url: url + 'board' });
  let f = await s.raw('screenshot', { visual: true });
  const size = jpegSize(picture(f));
  check('a 2560×1305 view: the frame\'s image is 2000×1020', size?.width === 2000 && size?.height === 1020, JSON.stringify(size));
  has('…its line gives the size of the image, and says once that the window is larger', words(f), /Visual frame V-[0-9a-f]{8} · 2000×1020 px · x,y are pixels of this image, 0,0 at its top left \(the window is 2560×1305 px and is shown smaller here: a point is still a pixel of this image\)/);
  // the image is the whole view made smaller, not a part of it: the red corner of the page is the corner of the image
  const b = await chromium.launch(); const tab = await b.newPage();
  const px = await tab.evaluate(async (src) => { const im = new Image(); im.src = src; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3); return { corner: at(1970, 990), before: at(1900, 920), mid: at(1000, 510) }; }, `data:image/jpeg;base64,${picture(f).toString('base64')}`);
  await b.close();
  check('…the whole view, smaller: the page\'s bottom right corner is the image\'s', px.corner[0] > 180 && px.corner[1] < 80 && px.before[1] > 200 && px.mid[1] > 200, JSON.stringify(px));
  let out = await s.call('act', { steps: [{ do: 'click', point: { frame: frameId(f), x: 1000, y: 510 }, intent: 'the middle' }, { do: 'expect_text', value: 'pressed 1280,65' }] });
  has('a point of the image is pressed at its place on the page (1000,510 of 2000×1020 is 1280,652.5 of 2560×1305)', out, /PASSED 2\/2/, 'released 1280,65', 'in 2560x1305');
  has('…and the line names the point as it was given', out, 'at 1000,510 of V-');
  f = await s.raw('screenshot', { visual: true });
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: frameId(f), x: 1836, y: 953 }, intent: 'Far' }, { do: 'expect_text', value: 'Far pressed' }] });
  has('a control far in the corner is found under its point of the image', out, /PASSED 2\/2/, 'input sent to button "Far" at 1836,953');
  f = await s.raw('screenshot', { visual: true });
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: frameId(f), x: 2100, y: 510 } }] });
  has('a place of the page that is no pixel of the image is refused: points are the image\'s', out, 'out_of_bounds', 'outside the 2000×1020 px image', 'x is 0 to 1999');
  has('…nothing was pressed', await s.call('act', { steps: [{ do: 'expect_text', value: 'Far pressed' }] }), /PASSED/);
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: frameId(f), x: 1690, y: 90 }, intent: "the field" }] });
  has('the covered field is refused at its place in the image', out, 'masked_target');
  out = await s.call('act', { steps: [{ do: 'drag', point: { frame: frameId(f), x: 400, y: 400 }, to: { x: 800, y: 600 }, intent: 'across' }, { do: 'expect_text', value: 'pressed 512,51' }] });
  has('a drag is pressed and released at the places of its two points', out, /PASSED 2\/2/, 'released 1024,76', 'from 400,400 to 800,600');
  f = await s.raw('screenshot', { visual: true });
  out = await s.call('act', { steps: [{ do: 'drag', point: { frame: frameId(f), x: 1500, y: 60 }, to: { x: 1990, y: 140 }, intent: 'over the field' }] });
  has('a drag across the covered field is refused', out, 'masked_target');
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-view-big-', env: { FASTQA_HEADED: '', FASTQA_VIEWPORT: '1920x1080' } });
  await s.call('open', { url: url + 'board' });
  const f = await s.raw('screenshot', { visual: true });
  const size = jpegSize(picture(f));
  check('a 1920×1080 view: the frame is the view, pixel for pixel', size?.width === 1920 && size?.height === 1080 && !words(f).includes('shown smaller'), words(f).slice(0, 200));
  has('…and a point is that pixel of the page', await s.call('act', { steps: [{ do: 'click', point: { frame: frameId(f), x: 1500, y: 900 } }, { do: 'expect_text', value: 'pressed 1500,900 released 1500,900' }] }), /PASSED 2\/2/);
  await s.close();
}

// 4. headed: the window fills the screen and the page has the window's size
const headed = process.env.FASTQA_TEST_HEADED !== '0' && (process.platform !== 'linux' || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY);
if (!headed) console.log('skip the headed part: no display, or FASTQA_TEST_HEADED=0');
if (headed) {
  const s = await connect({ prefix: 'fq-view-headed-', env: { FASTQA_HEADED: '1', FASTQA_VIEWPORT: 'maximized' } });
  const out = await s.call('open', { url });
  const z = await sizesNow(s);
  check('headed and "maximized": the window is as wide and as high as the screen leaves it', !!z && z.ow >= z.aw - 4 && z.oh >= z.ah - 4, out.slice(0, 300));
  check('…and the page is as wide as the window, with the height the browser\'s own bars leave', !!z && z.w >= z.aw - 40 && z.h > z.ah - 260 && z.h <= z.ah, JSON.stringify(z));
  lacks('…nothing is said about a missing window', said(s), 'FASTQA_VIEWPORT');
  has('the frame in the bottom right corner of the window is on the screen', out, 'frame "Inner"', 'button "Inside"');
  has('…and is acted in', await s.call('act', { steps: [{ do: 'click', target: 'Inside' }] }), /PASSED|✓/);
  // what a report says of a failed check: the size the page had, not "unknown"
  await s.call('act', { steps: [{ do: 'expect_text', value: 'No such words on this page', timeout_ms: 300 }] }).catch(() => {});
  await s.call('evidence', { mark: { id: 'C-1', as: 'bug' } });
  await s.call('evidence', { view: 'review', report: true });
  const dir = path.join(s.dir, 'reports'); const run = readdirSync(dir)[0];
  const report = readFileSync(path.join(dir, run, 'all.md'), 'utf8');
  check('a bug report names the size of the window', !!z && report.includes(`window ${z.w}×${z.h}`), (/.{0,40}window .{0,30}/.exec(report) ?? [report.slice(0, 300)])[0]);
  // a window the page opens with a size of its own keeps it
  const pop = await s.call('act', { steps: [{ do: 'click', target: 'Open a small window' }, { do: 'expect_text', value: 'Inside' }] });
  has('a window the page opens is acted in', pop, /PASSED/);
  await s.call('act', { steps: [{ do: 'window', target: '1' }] });
  // a second lane has a window of its own, maximized as well
  await s.call('open', { url, lane: 'second' });
  const lane = await sizesNow(s, 'second');
  check('a second lane has a maximized window of its own', !!lane && !!z && lane.ow >= lane.aw - 4 && lane.w === z.w, JSON.stringify(lane));
  // a device is shown at the device's size, in the same server
  has('a device keeps its own screen in a headed server', await s.call('open', { url, device: 'iPhone 13', lane: 'phone' }), 'Page 390x');
  await s.call('close', { lane: 'second' }).catch(() => {}); await s.call('close', { lane: 'phone' }).catch(() => {});
  await s.close();
}
if (headed) {
  const s = await connect({ prefix: 'fq-view-headed-', env: { FASTQA_HEADED: '1', FASTQA_VIEWPORT: '1024x600' } });
  has('headed with a size: the page has that size, as before', await s.call('open', { url }), 'Page 1024x600 of');
  await s.close();
}
if (headed) {
  const s = await connect({ prefix: 'fq-view-headed-', env: { FASTQA_HEADED: '1', FASTQA_VIEWPORT: '' } });
  has('headed with no setting: the page is 1280×800, as before', await s.call('open', { url }), 'Page 1280x800 of');
  await s.close();
}

srv.close();
done();
