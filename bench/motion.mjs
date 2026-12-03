// Pages that move (found testing a real mobile site): a click on a control that never holds still says why it did not
// happen; a control listed by its title is found by that name; a page a script keeps changing is said once; swipe
// gestures by touch and by mouse, recorded, replayed and exported; prefers-reduced-motion. Fixtures: bench/motion-pages.mjs.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { start } from './demo-server.mjs';
import { connect, suite } from './lib.mjs';

const srv = await start();
// some calls here idle over 5 s (a click that never lands, a resolve that runs out): on some machines Chromium then hangs on
// the socket Node closed after its default 5 s keep-alive, and the next page never loads
srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('motion');

const s = await connect({ prefix: 'fq-motion-' });
const open = (p, extra = {}) => s.call('open', { url: `${base}${p}`, ...extra });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
let out;

// ---------------------------------------------------------------- 1. a control that never holds still
await open('/motion/wobble');
out = await act([{ do: 'click', target: 'Pick a zone', timeout: 1500 }]);
has('a click on a control that keeps moving fails, and says why', out,
  /✗ click "Pick a zone" — Timeout 1500ms exceeded/, /↳ "Pick a zone" kept moving \(an animation\): a click waits until it holds still, which it never did\. press "Enter" on e\d+ clicks it by keyboard/);
lacks('…it is not called covered', out, 'is covered by');
const ref = /press "Enter" on (e\d+)/.exec(out)?.[1];
check('…the ref it names is the moving button', !!ref && new RegExp(`${ref} button "Pick a zone"`).test(out), out);
out = await act([{ do: 'press', target: ref ?? 'e0', value: 'Enter' }, { do: 'expect_text', value: 'Zones open' }]);
has('…and the keyboard way the fact points to works', out, 'PASSED 2/2');
out = await act([{ do: 'hover', target: 'Pick a zone', timeout: 1000 }]);
has('a hover on it says why too, without the keyboard hint', out, /↳ "Pick a zone" kept moving \(an animation\): a hover waits until it holds still, which it never did\n/);
lacks('…a hover has no keyboard way', out, 'press "Enter"');
out = await act([{ do: 'click', target: 'Still button' }, { do: 'expect_text', value: 'Still clicked' }]);
has('a control that stands still is clicked as before', out, 'PASSED 2/2');
lacks('…without a word about moving', out, 'kept moving');

// ---------------------------------------------------------------- 2. a control listed by its title
out = await open('/motion/titled');
has('a button whose title is not its text is listed by its title', out, /e\d+ button "Lift hours"/);
out = await act([{ do: 'click', target: 'Lift hours', timeout: 2000 }, { do: 'expect_text', value: 'Opens at 08:30' }]);
has('…and the name it is listed by finds it', out, 'PASSED 2/2', '✓ click "Lift hours"');
out = await act([{ do: 'click', target: 'Lift closed', timeout: 2000 }]);
has('…its visible text still finds it as well', out, 'PASSED 1/1');

// ---------------------------------------------------------------- 3. a page a script keeps changing
{
  const c = await connect({ prefix: 'fq-motion-busy-' });
  const said = [];
  said.push(await c.call('open', { url: `${base}/motion/busy` }));
  const first = await c.call('act', { steps: [{ do: 'click', target: 'Show message' }] });
  said.push(first);
  has('a page that never pauses still gets the effect of the action', first, 'Message shown');
  said.push(await c.call('act', { steps: [{ do: 'hover', target: 'Show message' }], snapshot: 'none' }));
  const all = said.join('\n');
  const lines = all.split('\n').filter((l) => l.startsWith('↳ busy page'));
  check('a busy page is said once per page, not on every result', lines.length === 1, all);
  has('…with what keeps changing, and what it costs', lines[0] ?? '',
    /^↳ busy page: the page changed for \d+ms without an 80 ms pause: a script keeps changing style of div\.dot \(\d+×\)\. Every action here waits the full settle, and on a slow device this work competes with scrolling and transitions$/);
  out = await c.call('open', { url: `${base}/motion/calm` });
  const t0 = Date.now();
  out += await c.call('act', { steps: [{ do: 'click', target: 'Show message' }] });
  const ms = Date.now() - t0;
  has('the same page without the moving dot: the message, and no busy line', out, 'Message shown');
  lacks('…no busy line', out, 'busy page');
  check('…and its action settles early (under 1200 ms)', ms < 1200, `${ms}ms`);
  out = await c.call('open', { url: `${base}/motion/titled` });
  out += await c.call('act', { steps: [{ do: 'click', target: 'Lift hours' }] });
  lacks('a still page never says busy', out, 'busy page');
  await c.close();
}

// ---------------------------------------------------------------- 4. swipe, by mouse on a desktop page
await open('/motion/sheet', { fresh: true });
out = await act([{ do: 'swipe', target: 'Drag handle', value: 'up' }, { do: 'expect_text', value: 'Sheet expanded' }]);
has('swipe up on a bottom sheet handle (mouse, no touch screen)', out, 'PASSED 2/2', /✓ swipe "Drag handle" "up" \(\d+ms\)\n  ↳ swiped \d+px up by mouse/);
out = await act([{ do: 'swipe', target: 'Drag handle', value: 'down 200' }, { do: 'expect_text', value: 'Sheet collapsed' }]);
has('swipe with a distance in pixels', out, 'PASSED 2/2', '↳ swiped 200px down by mouse');
out = await act([{ do: 'swipe', target: 'Drag handle', value: 'sideways' }]);
has('a swipe without a direction is refused, with the forms it takes', out,
  'FAILED at step 1/1', 'swipe needs a direction: "up", "down", "left" or "right", optionally with a distance ("up 300", "left 50%")');
out = await act([{ do: 'swipe', target: 'Drag handle' }]);
has('…and so is a swipe with no value', out, 'FAILED at step 1/1', 'swipe needs a direction');

// recorded, replayed without the model, exported as an executable spec
await open('/motion/sheet', { fresh: true });
out = await act([{ do: 'swipe', target: 'Drag handle', value: 'up' }, { do: 'expect_text', value: 'Sheet expanded' }]);
has('…recorded run passes', out, 'PASSED 2/2');
has('…saved', await s.call('flow', { action: 'save', name: 'swipe-sheet' }), 'Saved 3 steps');
has('…shown as recorded', await s.call('flow', { action: 'show', name: 'swipe-sheet' }), '2. swipe "Drag handle" "up"');
has('…replayed without the model', await s.call('flow', { action: 'run', name: 'swipe-sheet' }), '1/1 flows passed');
out = await s.call('flow', { action: 'export', name: 'swipe-sheet', mode: 'strict' });
has('…exported in strict mode as executable code', out, 'await fq.swipe(page.getByRole(\'button\', { name: "Drag handle", exact: true }).first(), "up");', 'async swipe(');
lacks('…nothing left out', out, 'fastqa:unsupported');
{
  writeFileSync(path.join(s.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  let spec = '';
  try {
    spec = (await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${s.dir}/playwright.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })).stdout;
  } catch (e) { spec = `FAILED\n${e.stdout}${e.stderr}`; }
  has('…and the exported spec passes under @playwright/test', spec, '1 passed');
}

// ---------------------------------------------------------------- 5. swipe by touch on a phone
has('the page opens on a phone', await open('/motion/sheet', { device: 'iPhone 13' }), 'h1 "Rides"');
out = await act([{ do: 'swipe', target: 'Slide 1', value: 'left' }, { do: 'expect_text', value: 'Swiped to slide 2' }]);
has('a carousel that only listens to touch events moves on a phone', out, 'PASSED 2/2', /↳ swiped \d+px left by touch/);
out = await act([{ do: 'swipe', target: 'Drag handle', value: 'up 40%' }, { do: 'expect_text', value: 'Sheet expanded' }]);
has('a pointer-event sheet answers a touch swipe too (distance as a share of the screen)', out, 'PASSED 2/2', /↳ swiped \d+px up by touch/);

// ---------------------------------------------------------------- 6. prefers-reduced-motion
out = await open('/motion/prefers', { device: '', motion: 'reduce' });
has('open with motion "reduce": the page reads prefers-reduced-motion: reduce', out, 'Motion: reduce');
// a later open of the same page lists only what changed: the text is asked for
await open('/motion/prefers', { fresh: true });
has('…it stays for later opens of the session, like a device', await act([{ do: 'expect_text', value: 'Motion: reduce' }]), 'PASSED 1/1');
await open('/motion/prefers', { motion: 'no-preference' });
has('…until it is set back', await act([{ do: 'expect_text', value: 'Motion: full' }]), 'PASSED 1/1');

// ---------------------------------------------------------------- 7. back
await open('/motion/back1', { fresh: true });
out = await act([{ do: 'click', target: 'Next page' }, { do: 'expect_text', value: 'Second page' }, { do: 'back' }, { do: 'expect_url', value: '/motion/back1' }, { do: 'expect_text', value: 'First page' }]);
has('back returns to the page before', out, 'PASSED 5/5', /✓ back \(\d+ms\)/);
await open('/motion/spa');
out = await act([{ do: 'click', target: 'Open sheet' }, { do: 'expect_text', value: 'Sheet open' }, { do: 'back' }, { do: 'expect_text', value: 'Sheet closed' }, { do: 'expect_url', value: '/motion/spa' }]);
has('back on a page that keeps its own history (a sheet opened as #sheet) runs the page\'s own Back', out, 'PASSED 5/5');
await open('/motion/titled', { fresh: true });
out = await act([{ do: 'click', target: 'Lift hours' }, { do: 'back' }, { do: 'expect_text', value: 'Opens at 08:30' }]);
has('back with no earlier page in the tab: the step runs, the page stays, and it says Back would leave the site', out,
  'PASSED 3/3', /✓ back \(\d+ms\)\n  ↳ no earlier page in this tab: a person pressing Back here leaves the site/);
await open('/motion/back1', { fresh: true });
await act([{ do: 'click', target: 'Next page' }, { do: 'back' }, { do: 'expect_text', value: 'First page' }]);
await s.call('flow', { action: 'save', name: 'go-back' });
has('…recorded and replayed', await s.call('flow', { action: 'run', name: 'go-back' }), '1/1 flows passed');
out = await s.call('flow', { action: 'export', name: 'go-back', mode: 'strict' });
has('…and exported as page.goBack()', out, 'await page.goBack();');

// ---------------------------------------------------------------- 8. a slower CPU, and the frames of each action
{
  const c = await connect({ prefix: 'fq-motion-cpu-' });
  const took = (o) => Number(/Work took (\d+) ms/.exec(o)?.[1] ?? NaN);
  await c.call('open', { url: `${base}/motion/cpu`, cpu: 1 });
  const fast = took(await c.call('act', { steps: [{ do: 'click', target: 'Run work' }] }));
  out = await c.call('open', { url: `${base}/motion/cpu`, cpu: 4 });
  const slow = took(await c.call('act', { steps: [{ do: 'click', target: 'Run work' }] }));
  check('cpu: 4 makes the same work at least 2.5 times slower', slow / fast >= 2.5, `cpu 1: ${fast} ms, cpu 4: ${slow} ms`);

  await c.call('open', { url: `${base}/motion/calm` });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Show message' }] });
  has('with cpu set, an action on a smooth page says its frames', out, /✓ click "Show message" \(\d+ms\)\n(  ↳ .*\n)*  ↳ frames: \d+ fps over \d+ms at CPU ×4, no frame over 50 ms/);
  // the menu's work per frame: about 24 ms on this machine's full CPU (2e7 square roots took `fast` ms)
  await c.call('open', { url: `${base}/motion/jank?n=${Math.round((2e7 * 24) / Math.max(fast, 1))}` });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Open menu' }, { do: 'expect_text', value: 'Menu open' }] });
  const m =/↳ frames: (\d+) fps over (\d+)ms at CPU ×4, (\d+) frames over 50 ms \(longest (\d+) ms(; script ([^ ]+) (\d+) ms)?\)/.exec(out);
  // about 100 ms a frame: some ten frames over 50 ms in the second of sliding
  check('a menu that drops frames on a slow CPU: the fps, the slow frames and the longest', !!m && Number(m[1]) < 30 && Number(m[3]) >= 5 && Number(m[4]) >= 50, out);
  check('…the whole slide is inside the measured window (it lasts a second)', !!m && Number(m[2]) >= 900, out);
  check('…and the script that made them, when the browser can tell', !!m && /\/motion\/jank$/.test(m[6] ?? ''), out);
  out = await c.call('open', { url: `${base}/motion/calm`, cpu: 0 });
  out += await c.call('act', { steps: [{ do: 'click', target: 'Show message' }] });
  lacks('cpu: 0 turns it off: no frames line', out, '↳ frames');
  await c.close();
}
{
  const c = await connect({ prefix: 'fq-motion-nocpu-' });
  await c.call('open', { url: `${base}/motion/jank` });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Open menu' }, { do: 'expect_text', value: 'Menu open' }] });
  lacks('without cpu nothing is measured: no frames line', out, '↳ frames');
  await c.close();
}

await s.close();
{
  const c = await connect({ prefix: 'fq-motion-default-' });
  has('a session that never asked emulates nothing', await c.call('open', { url: `${base}/motion/prefers` }), 'Motion: full');
  await c.close();
}

srv.close();
process.exit(done() ? 1 : 0);
