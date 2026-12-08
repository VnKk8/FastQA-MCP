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
// (a plain wait over its cap takes 10 s: it runs beside this section, in its own session, and is checked at its end)
const capped = (async () => {
  const c = await connect({ prefix: 'fq-motion-wait-' });
  await c.call('open', { url: `${base}/motion/calm` });
  const long = await c.call('act', { steps: [{ do: 'wait', value: '15000' }] });
  const short = await c.call('act', { steps: [{ do: 'wait', value: '50' }] });
  await c.close();
  return { long, short };
})();
const MOVING = 'while it was moving \\(an animation that never ends moves it about';
const stepMs = (o, label) => Number(new RegExp(`✓ ${label}[^\\n]*\\((\\d+)ms\\)`).exec(o)?.[1] ?? NaN);
// a click that must not land: the click (a failed action ends its batch), then that nothing on the page says it was clicked
const refused = async (target, said, run = act) => [await run([{ do: 'click', target, timeout: 1500 }]), await run([{ do: 'expect_no_text', value: said, timeout: 300 }])].join('\n');

// a bob (a CSS animation that repeats for ever): clicked while it moves, and said
await open('/motion/wobble');
out = await act([{ do: 'click', target: 'Pick a zone' }, { do: 'expect_text', value: 'Zones open' }]);
has('a click on a control that bobs for ever lands, and says it was moving', out,
  'PASSED 2/2', new RegExp(`✓ click "Pick a zone" \\(\\d+ms\\)\\n  ↳ clicked ${MOVING} 1[0-2]px\\)`));
check('…promptly: one turn of its animation is watched, not the whole 5 s a click waits', stepMs(out, 'click "Pick a zone"') < 2500, out);
lacks('…it is not called covered, and it did not fail', out, 'is covered by', 'kept moving');
out = await act([{ do: 'hover', target: 'Pick a zone' }]);
has('a hover on it lands too', out, new RegExp(`✓ hover "Pick a zone" \\(\\d+ms\\)\\n  ↳ hovered ${MOVING}`));
out = await act([{ do: 'click', target: 'Still button' }, { do: 'expect_text', value: 'Still clicked' }]);
has('a control that stands still is clicked as before', out, 'PASSED 2/2');
lacks('…without a word about moving', out, 'moving');

// other movement that never ends and stays over one spot
await open('/motion/moves');
for (const [name, how] of [['Pulse button', 'its box grows and shrinks'], ['Turn button', 'it turns'], ['Shake button', 'it shakes'], ['Carried button', 'its parent carries the animation']]) {
  out = await act([{ do: 'click', target: name }, { do: 'expect_text', value: `${name} clicked` }]);
  has(`${how}: clicked while it moves`, out, 'PASSED 2/2', new RegExp(`✓ click "${name}" \\(\\d+ms\\)\\n  ↳ clicked ${MOVING} \\d+px\\)`));
}
out = await act([{ do: 'click', target: 'Shimmer button' }, { do: 'expect_text', value: 'Shimmer button clicked' }]);
has('a shimmer on its parent moves nothing: clicked as a still control', out, 'PASSED 2/2');
lacks('…without a word about moving', out, 'moving');
check('…and without watching it first (a watch of its 1 s animation would take over a second)', stepMs(out, 'click "Shimmer button"') < 800, out);

// movement that travels is not clicked this way: the failure and its explanation are as before
out = await open('/motion/far');
out += await act([{ do: 'click', target: 'Slide button', timeout: 1500 }]);
has('a control that slides far back and forth is not clicked: the click fails, and says why', out,
  /✗ click "Slide button" — Timeout 1500ms exceeded/, /↳ "Slide button" kept moving \(an animation\): a click waits until it holds still, which it never did\. press "Enter" on e\d+ clicks it by keyboard/);
lacks('…it is not called covered, and nothing was clicked', out, 'is covered by', 'Slide button clicked');
const ref = /press "Enter" on (e\d+)/.exec(out)?.[1];
check('…the ref it names is the moving button', !!ref && new RegExp(`${ref} button "Slide button"`).test(out), out);
out = await act([{ do: 'press', target: ref ?? 'e0', value: 'Enter' }, { do: 'expect_text', value: 'Slide button clicked' }]);
has('…and the keyboard way the fact points to works', out, 'PASSED 2/2');
out = await act([{ do: 'hover', target: 'Slide button', timeout: 1000 }]);
has('a hover on it says why too, without the keyboard hint', out, /↳ "Slide button" kept moving \(an animation\): a hover waits until it holds still, which it never did\n/);
lacks('…a hover has no keyboard way', out, 'press "Enter"');
out = await refused('Marquee button', 'Marquee button clicked');
has('a control on a marquee tape is not clicked', out, /✗ click "Marquee button" — Timeout 1500ms exceeded/, '"Marquee button" kept moving', '✓ expect_no_text "Marquee button clicked"');
// the rule is the control's own size: the same 14 px of travel leaves a 16 px icon no spot it always covers, a 200 px button plenty
out = await refused('Far icon', 'Far icon clicked');
has('a 16 px icon that moves 14 px is not clicked', out, /✗ click "Far icon" — Timeout 1500ms exceeded/, '"Far icon" kept moving', '✓ expect_no_text "Far icon clicked"');
out = await act([{ do: 'click', target: 'Wide button' }, { do: 'expect_text', value: 'Wide button clicked' }]);
has('a 200 px button that moves the same 14 px is clicked', out, 'PASSED 2/2', new RegExp(`clicked ${MOVING} 14px\\)`));
out = await act([{ do: 'click', target: 'Near icon' }, { do: 'expect_text', value: 'Near icon clicked' }]);
has('a 16 px icon that moves 10 px still covers one spot: clicked', out, 'PASSED 2/2', new RegExp(`clicked ${MOVING} 10px\\)`));

// the other checks of a click still hold for a moving control
await open('/motion/guarded');
out = await refused('Covered button', 'clicked');
has('a bobbing control under another element is not clicked, and is called covered', out,
  /✗ click "Covered button" — Timeout 1500ms exceeded/, '↳ "Covered button" is covered by <div id="veil" class="veil">');
has('…the click was not forced through: neither the button nor the veil got it', out, '✓ expect_no_text "clicked"');
lacks('…and it is not said to have been clicked', out, 'while it was moving');
out = await refused('Disabled button', 'clicked');
has('a bobbing control that is disabled fails as a disabled control does', out, /✗ click "Disabled button" — Timeout 1500ms exceeded/, '↳ "Disabled button" stayed disabled', '✓ expect_no_text "clicked"');

await open('/motion/swallowed');
out = [await act([{ do: 'click', target: 'Deaf button', timeout: 3000 }]), await act([{ do: 'expect_text', value: 'Swallowed 1' }, { do: 'expect_no_text', value: 'clicked', timeout: 300 }])].join('\n');
has('a click that was sent and not seen to land (the page swallows it) is not called done, and is not sent again', out,
  '✗ click "Deaf button" — the click was sent to the moving control, but no pointer event of it was seen there: not known where it went, and not tried again',
  '✓ expect_text "Swallowed 1"', '✓ expect_no_text "clicked"');

// moved by a script on every frame: nothing says it never ends, so the click waits as before, and lands when the wait is over
await open('/motion/scripted');
out = await act([{ do: 'click', target: 'Script button', timeout: 1500 }, { do: 'expect_text', value: 'Script button clicked' }]);
has('a control a script moves a little on every frame is clicked once the wait is over, and says so', out,
  'PASSED 2/2', /✓ click "Script button" \(\d+ms\)\n  ↳ clicked while it was moving \(it moves about 1[0-2]px and did not hold still in the 1500 ms the click waited\)/);
check('…after the wait, not before', stepMs(out, 'click "Script button"') >= 1500, out);
out = await refused('Script slide button', 'Script slide button clicked');
has('a control a script slides far is not clicked', out, /✗ click "Script slide button" — Timeout 1500ms exceeded/, '"Script slide button" kept moving', '✓ expect_no_text "Script slide button clicked"');

// movement that ends is waited for, as a person waits
await open('/motion/enter', { fresh: true });
out = await act([{ do: 'click', target: 'Open menu' }, { do: 'click', target: 'Menu item' }, { do: 'expect_text', value: 'Menu item clicked' }]);
has('a menu that is sliding in (a transition) is waited for, then clicked', out, 'PASSED 3/3');
lacks('…without a word about moving', out, 'moving');
out = await act([{ do: 'click', target: 'Open dialog' }, { do: 'click', target: 'Dialog button' }, { do: 'expect_text', value: 'Dialog button clicked' }]);
has('a dialog that is dropping in (an animation that runs once) is waited for, then clicked', out, 'PASSED 3/3');
lacks('…without a word about moving', out, 'moving');
out = await act([{ do: 'click', target: 'Open offer' }, { do: 'click', target: 'Offer button' }, { do: 'expect_text', value: 'Offer button clicked' }]);
has('a pulsing button in a dialog that is dropping in: the entrance is waited for, the pulse is clicked through', out,
  'PASSED 3/3', new RegExp(`✓ click "Offer button" \\(\\d+ms\\)\\n  ↳ clicked ${MOVING} \\d+px\\)`));
check('…the pulse is not counted as travelling 200 px with the dialog', Number(/"Offer button"[^\n]*\n[^\n]*about (\d+)px/.exec(out)?.[1]) < 40 && stepMs(out, 'click "Offer button"') < 4000, out);

// the rest of the click family
await open('/motion/family');
out = await act([{ do: 'check', target: 'css=#news' }, { do: 'expect_text', value: 'Newsletter on' }]);
has('check on a bobbing checkbox', out, 'PASSED 2/2', new RegExp(`✓ check "css=#news" \\(\\d+ms\\)\\n  ↳ checked ${MOVING}`));
out = await act([{ do: 'check', target: 'css=#news' }]);
has('…a box that is already checked is left alone', out, 'PASSED 1/1');
lacks('…and nothing is said to have been done to it', out, 'while it was moving', 'Newsletter off');
out = await act([{ do: 'uncheck', target: 'css=#news' }, { do: 'expect_text', value: 'Newsletter off' }]);
has('uncheck on it', out, 'PASSED 2/2', new RegExp(`↳ unchecked ${MOVING}`));
out = await act([{ do: 'dblclick', target: 'Twice button' }, { do: 'expect_text', value: 'Clicked twice' }]);
has('dblclick on a bobbing button', out, 'PASSED 2/2', new RegExp(`↳ double-clicked ${MOVING}`));
out = await act([{ do: 'hover', target: 'Over button' }, { do: 'expect_text', value: 'Pointer over' }]);
has('hover on a bobbing button', out, 'PASSED 2/2', new RegExp(`↳ hovered ${MOVING}`));
out = await act([{ do: 'click', target: 'Moving link' }, { do: 'expect_text', value: 'Second page' }, { do: 'expect_url', value: '/motion/back2' }]);
has('a bobbing link is followed, and the click that left the page is still known to have landed', out, 'PASSED 3/3', new RegExp(`↳ clicked ${MOVING}`));

// inside an iframe, inside an open shadow root, and on a phone
await open('/motion/framed');
out = await act([{ do: 'click', target: 'Pick a zone' }, { do: 'expect_text', value: 'Zones open' }]);
has('a bobbing control inside an iframe', out, 'PASSED 2/2', new RegExp(`↳ clicked ${MOVING}`));
await open('/motion/veiled');
out = [await act([{ do: 'click', target: 'Pick a zone', timeout: 1500 }]), await act([{ do: 'expect_no_text', value: 'Veil clicked', timeout: 300 }, { do: 'expect_no_text', value: 'Zones open', timeout: 300 }])].join('\n');
has('…under a veil of the page around the iframe: not clicked, and called covered', out, /✗ click "Pick a zone" — Timeout 1500ms exceeded/, '↳ "Pick a zone" is covered by <div id="veil" class="veil">');
has('…neither the button in the frame nor the veil over it got the click', out, '✓ expect_no_text "Veil clicked"', '✓ expect_no_text "Zones open"');
await open('/motion/shadow');
out = await act([{ do: 'click', target: 'Shadow button' }, { do: 'expect_text', value: 'Shadow button clicked' }]);
has('a bobbing control inside an open shadow root', out, 'PASSED 2/2', new RegExp(`↳ clicked ${MOVING}`));
{
  const c = await connect({ prefix: 'fq-motion-phone-' });
  await c.call('open', { url: `${base}/motion/wobble`, device: 'iPhone 13' });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Pick a zone' }, { do: 'expect_text', value: 'Zones open' }] });
  has('a bobbing control on a phone (a touch screen)', out, 'PASSED 2/2', new RegExp(`↳ clicked ${MOVING}`));
  await c.call('open', { url: `${base}/motion/guarded` });
  out = await refused('Covered button', 'clicked', (steps) => c.call('act', { steps }));
  has('…and a covered one is not clicked there either', out, '↳ "Covered button" is covered by <div id="veil" class="veil">', '✓ expect_no_text "clicked"');
  await c.close();
}

// recorded, replayed without the model, exported as a spec that clicks the same way
{
  const c = await connect({ prefix: 'fq-motion-rec-' });
  await c.call('open', { url: `${base}/motion/wobble` });
  out = await c.call('act', { steps: [{ do: 'click', target: 'Pick a zone' }, { do: 'expect_text', value: 'Zones open' }, { do: 'click', target: 'Still button' }, { do: 'expect_text', value: 'Still clicked' }] });
  has('a click on a moving control: the recorded run passes', out, 'PASSED 4/4');
  has('…saved', await c.call('flow', { action: 'save', name: 'moving-click' }), 'Saved 5 steps');
  has('…replayed without the model: the replay clicks it the same way', await c.call('flow', { action: 'run', name: 'moving-click' }), '1/1 flows passed');
  out = await c.call('flow', { action: 'export', name: 'moving-click', mode: 'strict' });
  has('…exported in strict mode: the moving click as the same code, the still one as a plain click', out,
    'await fq.act(page.getByRole(\'button\', { name: "Pick a zone", exact: true }).first(), "click");', 'async act(',
    'await page.getByRole(\'button\', { name: "Still button", exact: true }).first().click();');
  lacks('…nothing left out', out, 'fastqa:unsupported');
  writeFileSync(path.join(c.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  let spec = '';
  try {
    spec = (await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${c.dir}/playwright.config.mjs"`, { cwd: c.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })).stdout;
  } catch (e) { spec = `FAILED\n${e.stdout}${e.stderr}`; }
  has('…and the exported spec passes under @playwright/test', spec, '1 passed');
  await c.close();
}

// a plain wait is capped at 10 s, and says so
{
  const { long, short } = await capped;
  // about 10 s, not 15: a timer can fire a millisecond before the clock says its time is up (seen on Node 20: 9999ms)
  has('a wait of 15000 runs 10 s and says it was capped', long, /✓ wait "15000" \((99|100)\d\dms\)\n  ↳ waited 10000 ms: a wait is capped at 10 s \(asked 15000\)/);
  has('a wait under the cap passes', short, 'PASSED 1/1');
  lacks('…without a word about a cap', short, 'capped');
}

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
    /^↳ busy page: the page changed for \d+ms without an 80 ms pause: a script keeps changing style of div\.dot \(\d+×\)\. Once they have gone on for a second with no action, waits here leave these changes out and last the full settle only when nothing else changes; on a slow device this work competes with scrolling and transitions$/);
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
// A finger goes down on something: a swipe with no target is refused. The grammar an agent reads has to say so before
// it tries (in a trial, six first swipes of six came without a target, four of them with "from 70%" meant as a place on
// the screen), and that "from" is a place on that target.
out = await act([{ do: 'swipe', value: 'up' }]);
has('a swipe with no target is refused', out, 'FAILED at step 1/1', '✗ swipe "up" — "swipe" needs "target"');
{
  const grammar = (await s.c.listTools()).tools.find((t) => t.name === 'act').inputSchema.properties.steps.items.properties.value.description;
  has('the swipe grammar says that a swipe needs a target', grammar, 'swipe (needs target): "<dir> ');
  has('…and that "from" is a place on it', grammar, '[from left|right|top|bottom|N% of it]');
}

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

// ---------------------------------------------------------------- 5b. swipe: where the finger goes down, how fast, what moved
// Only checks that hold in both browsers fastqa runs: the headless shell (the default) leaves a scroll-snap carousel
// where the finger let go, full Chrome (FASTQA_CHROME) snaps it, so no check here depends on snapping.
{
  const phone = 'iPhone 13'; const desk = '';
  const swipe = async (p, device, target, value, more = []) => {
    await open(p, { device, fresh: true });
    return act([{ do: 'swipe', target, value }, ...more]);
  };
  // a carousel as wide as the phone's screen (390 px): from its middle there are only 194 px to the left edge. Without
  // "from" the finger goes down as near the middle as lets the whole distance fit, and no second call is needed
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 300');
  has('a swipe that would be cut short from the middle of its element starts where it fits, and says so', out,
    /↳ swiped 300px left by touch in \d+ms, x 301 → 1 \(the finger went down right of the element's middle so that the 300px fit\)\n/);
  lacks('…with nothing cut short', out, 'asked 300px');
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 150');
  has('a swipe that fits from the middle starts there, as before, and says nothing more', out, /↳ swiped 150px left by touch in \d+ms, x 195 → 45\n/);
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left');
  has('half the screen on an element as wide as the screen is not reported as cut short for one pixel', out, /↳ swiped 195px left by touch in \d+ms, x 196 → 1\n/);
  // nearly as long as the screen: the start goes as far out on the element as the distance needs, to its very edge
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 380');
  has('a swipe nearly as long as the screen fits on an element as wide as the screen', out,
    /↳ swiped 380px left by touch in \d+ms, x 381 → 1 \(the finger went down right of the element's middle so that the 380px fit\)\n/);
  lacks('…and is not sent to look for an element further right, which the screen does not have', out, 'asked 380px');
  // longer than the element has room for (a photo 204 px wide at the left of the screen): as far as fits from its own
  // edge, and where the finger would have to go down for all of it
  out = await swipe('/motion/list', phone, 'Photo 1', 'left 300');
  has('a swipe longer than its element has room for goes as far as fits, and says what a longer one needs', out,
    /↳ swiped 202px left by touch in \d+ms, x 203 → 1: asked 300px, but only 202px fit on this element, from its right edge to the edge of the screen\. For 300px the finger must go down right of x 301: swipe an element further right on the screen\n/);
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 500');
  has('a swipe longer than the screen says how long a swipe can be there', out,
    'asked 500px, but only 388px fit on this element, from its right edge to the edge of the screen. No swipe left is longer than 388px on this screen');
  // with "from" the finger goes down where it was told
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 300 from 30%');
  has('with "from", a swipe cut short says that its start is why, and what leaving "from" out does', out,
    /↳ swiped 116px left by touch in \d+ms, x 117 → 1: asked 300px, but only 116px fit from this start to the edge of the screen\. Without "from", the finger goes down where the most fits \(300px on this element\)\n/);
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 380 from right');
  has('…also from a named place, which is 10% in from its edge', out,
    'asked 380px, but only 350px fit from this start to the edge of the screen. Without "from", the finger goes down where the most fits (380px on this element)');
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 500 from 100%');
  has('…and when no start on the element fits more, what a longer swipe needs', out,
    'asked 500px, but only 388px fit from this start to the edge of the screen. No swipe left is longer than 388px on this screen');
  out = await swipe('/motion/list', phone, 'Stop 3', 'down 650');
  has('a swipe down is worded for its direction', out, /asked 650px, but only \d+px fit on this element, from its top edge to the edge of the screen\. For 650px the finger must go down above y 13: swipe an element higher on the screen\n/);
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 350 from right');
  has('…and that value swipes all of it', out, /↳ swiped 350px left by touch in \d+ms, x 351 → 1\n/);
  lacks('…with nothing left to ask for', out, 'asked 350px');
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 300 from right');
  has('"from right": the finger goes down near the right edge and the whole 300 px are swiped', out, /↳ swiped 300px left by touch in \d+ms, x 351 → 51\n/);
  has('…and the carousel that scrolled is named, with its offsets', out, /↳ scrolled: "Trail cards" scrollLeft 0 → [1-9]\d*\n/);
  lacks('…nothing about a request it could not meet', out, 'asked 300px');
  out = await swipe('/motion/snap', desk, 'Trail 1', 'left 300');
  has('a mouse drag does not scroll a carousel, and the result says nothing scrolled and what was checked', out,
    '↳ nothing scrolled: the scroll positions are as before the swipe (checked "Trail cards", the page); the element and its 1 parent element kept their place and size; nothing else on the page was checked');
  out = await swipe('/motion/snap', phone, 'Trail 1', 'up 200');
  has('a vertical swipe on a horizontal carousel scrolls the page', out, /↳ scrolled: the page scrollTop 0 → [1-9]\d*(; [^\n]*: it went on after the finger lifted[^\n]*)?\n/);
  out = await swipe('/motion/list', phone, 'Stop 3', 'up 200');
  has('a vertical list scrolls, and is named', out, /↳ scrolled: "Stop list" scrollTop 0 → [1-9]\d*(; [^\n]*: it went on after the finger lifted[^\n]*)?\n/);
  out = await swipe('/motion/list', phone, 'Photo 1', 'left 150');
  has('a strip nested in the list scrolls across', out, /↳ scrolled: "Photo strip" scrollLeft 0 → [1-9]\d*(; [^\n]*: it went on after the finger lifted[^\n]*)?\n/);
  out = await swipe('/motion/list', phone, 'Photo 1', 'up 150');
  has('…and a vertical swipe on it scrolls the list around it', out, /↳ scrolled: "Stop list" scrollTop 0 → [1-9]\d*(; [^\n]*: it went on after the finger lifted[^\n]*)?\n/);
  lacks('…not the strip', out, '"Photo strip" scrollLeft');
  // A flick coasts: a touch swipe at the default speed carries the page on after the finger lifts, as on a phone. The
  // line says how far the page went against the finger, and once in a session how to drag without that; a slow drag,
  // a mouse drag and a carousel that snaps get no such words. A session of its own, for the "once".
  {
    const c = await connect({ prefix: 'fq-coast-' });
    const copen = (p, device) => c.call('open', { url: `${base}${p}`, device, fresh: true });
    const cswipe = (target, value) => c.call('act', { steps: [{ do: 'swipe', target, value }], snapshot: 'none' });
    const opened = await copen('/motion/guide', phone);
    if (/headless shell/.test(opened)) console.log('skip  a flick that coasts: the headless shell has no touch momentum here (the wording is checked in bench/unit-facts.mjs)');
    else {
      out = await cswipe('css=#part1', 'up 332');
      has('a flick that carries the page on after the finger lifts says how far against the finger, and how to drag without that', out,
        /↳ scrolled: the page scrollTop 0 → (\d+); the page moved \1px for the finger's 332px: it went on after the finger lifted; "up 332 in 600ms" drags about as far as the finger\n/);
      await copen('/motion/guide', phone);
      out = await cswipe('css=#part1', 'up 332');
      has('…a second one in the session gives the numbers, not the advice again', out, /↳ scrolled: the page scrollTop 0 → (\d+); the page moved \1px for the finger's 332px: it went on after the finger lifted\n/);
      lacks('…once', out, 'in 600ms"');
      await copen('/motion/guide', phone);
      out = await cswipe('css=#part1', 'up 332 in 600ms');
      has('a slow drag moves the page about as far as the finger, and nothing more is said', out, /↳ swiped 332px up by touch in \d+ms[^\n]*\n {2}↳ scrolled: the page scrollTop 0 → \d+\n/);
      check('…about as far: less than half as far again', Number(/scrollTop 0 → (\d+)/.exec(out)?.[1]) < 498, out);
      await copen('/motion/snap', phone);
      out = await cswipe('Trail 1', 'left 150');
      lacks('a carousel that snaps on to its next card is not said to have gone on', out, 'went on after the finger lifted');
    }
    await copen('/motion/guide', desk);
    out = await cswipe('css=#part1', 'up 332');
    lacks('a mouse drag does not fling: nothing of the kind is said', out, 'went on after the finger lifted');
    await c.close();
  }
  // past half a card, so that the carousel ends away from 0 whether the browser snaps it or not
  out = await swipe('/motion/rtl', phone, 'Trail 1', 'right 300 from left');
  has('right to left: scrollLeft goes negative, and the line says so', out,
    /↳ scrolled: "Trail cards" scrollLeft 0 → -[1-9]\d* \(right to left: scrollLeft is 0 at the start and goes negative\)/);
  for (const [device, how] of [[phone, 'touch'], [desk, 'mouse']]) {
    out = await swipe('/motion/sheet', device, 'Drag handle', 'up 300', [{ do: 'expect_text', value: 'Sheet expanded' }]);
    // what moved comes first, then that no scroll position changed: a swipe that worked does not read as a failure
    has(`a bottom sheet pulled up (${how}): the sheet's box changed, and after it that nothing scrolled`, out, 'PASSED 2/2',
      /↳ div\.sheet changed its box: y \d+ → \d+, height 160 → \d+; no scroll position changed \(checked the page\)\n/);
    lacks(`…it does not begin with "nothing scrolled" (${how})`, out, 'nothing scrolled');
    out = await act([{ do: 'swipe', target: 'Drag handle', value: 'down 300' }, { do: 'expect_text', value: 'Sheet collapsed' }]);
    has(`…and pushed down again (${how})`, out, 'PASSED 2/2', /div\.sheet changed its box: y \d+ → \d+, height \d+ → 160/);
    out = await swipe('/motion/gestures', device, 'Price limit', 'right 100');
    has(`a range slider (${how}): its value, then that nothing scrolled`, out, /↳ value 50 → (5[1-9]|[6-9]\d|100); no scroll position changed \(checked the page\)\n/);
    {
      const line = /↳ value [^\n]*/.exec(out)?.[0] ?? '';
      const old = `↳ nothing scrolled: the scroll positions are as before the swipe (checked the page); ${line.slice(2).split('; no scroll')[0]}`;
      check(`…a line no longer than the one it replaces (${how})`, !!line && line.length <= old.length, `${line}\n${old}`);
    }
    out = await swipe('/motion/gestures', device, 'Trail map', 'left 120');
    has(`a map that pans (${how}): the layer inside it moved`, out, '↳ div.layer (inside the element) changed its box: x 0 → -120; no scroll position changed (checked the page)\n');
    // the carousel decides by the speed of the swipe (more than 0.5 px/ms moves on), the same in every browser
    out = await swipe('/motion/gestures', device, 'Offers', 'left 120 in 80ms', [{ do: 'expect_text', value: 'Offer 2 shown (fast swipe)' }]);
    has(`a fast swipe ("in 80ms", ${how}) moves the carousel on`, out, 'PASSED 2/2', /↳ swiped 120px left by \w+ in \d+ms/, 'div.track (inside the element) changed its box: x 0 → -300');
    out = await swipe('/motion/gestures', device, 'Offers', 'left 120 in 1500ms', [{ do: 'expect_text', value: 'Offer 1 shown (sprang back)' }]);
    const took = Number(/swiped 120px left by \w+ in (\d+)ms/.exec(out)?.[1]);
    check(`…a slow one ("in 1500ms", ${how}) of the same length springs back, and takes the time asked`, /PASSED 2\/2/.test(out) && took >= 1500 && took < 2500, out);
    has(`…what was checked is said (${how})`, out, 'the element and 3 elements inside it kept their place and size; nothing else on the page was checked');
    out = await swipe('/motion/gestures', device, 'Tag', 'right 100 from right');
    has(`"from right" on a small element (44 px, ${how})`, out, /↳ swiped 100px right by \w+ in \d+ms, x 40 → 140\n/);
    out = await swipe('/motion/gestures', device, 'Peek box', 'right 100 from left');
    has(`"from left" on an element partly off the screen is measured on the part on it, and says so (${how})`, out,
      /↳ swiped 100px right by \w+ in \d+ms, x 15 → 115 \(the element is partly off the screen: "from" is measured on the part on it\)/);
  }
  out = await swipe('/motion/gestures', phone, 'Invoice row', 'left 90', [{ do: 'expect_text', value: 'Delete shown' }]);
  has('a row swiped aside by touch shows its action, and the row\'s own box moved', out, 'PASSED 2/2', '↳ "Invoice row" (the element) changed its box: x 0 → -80; no scroll position changed (checked the page)\n');
  out = await swipe('/motion/gestures', desk, 'Invoice row', 'left 90');
  has('…a row that only listens to touch events does not move under the mouse, and the result says so', out,
    '↳ nothing scrolled: the scroll positions are as before the swipe (checked the page); the element and its 1 parent element kept their place and size; nothing else on the page was checked');
  out = await swipe('/motion/gestures', desk, 'css=body', 'left 90');
  has('a swipe on the body says what was checked', out, /↳ nothing scrolled: [^\n]* kept (its|their) place and size/);
  lacks('…and never counts fewer than one element', out, /-\d+ parent|its 0 parent|\b0 elements? inside/);
  out = await swipe('/motion/frame', phone, 'Trail 1', 'left 300 from right');
  has('in a frame: "from right" and the full distance', out, /↳ swiped 300px left by touch in \d+ms, x 351 → 51\n/);
  has('…and the carousel in the frame is the one that scrolled', out, /↳ scrolled: "Trail cards" scrollLeft 0 → [1-9]\d*\n/);
  out = await swipe('/motion/frame', phone, 'Trail 1', 'left 300');
  has('…a swipe that fits only off the middle finds its start in a frame too', out, /↳ swiped 300px left by touch in \d+ms, x 301 → 1 \(the finger went down right of the element's middle so that the 300px fit\)\n/);
  out = await swipe('/motion/frame', phone, 'Trail 1', 'up 100');
  has('…a vertical swipe scrolls the page in the frame', out, /↳ scrolled: the page in the frame scrollTop 0 → [1-9]\d*(; [^\n]*: it went on after the finger lifted[^\n]*)?\n/);
  out = await swipe('/motion/frame', desk, 'Trail 1', 'up 100');
  has('…what is checked from a frame: its scrollers, its page and the page around it', out, 'nothing scrolled: the scroll positions are as before the swipe (checked "Trail cards", the page in the frame, the page)');
  out = await swipe('/motion/frame?cross', desk, 'Trail 1', 'up 100');
  has('…a frame of another origin: the page around it is said as not checked', out, '; the page around the frame was not checked (another origin)');
  // A page a phone lays out wider than its screen: drawn at 50% (780×1328 page pixels on the 390×664 screen) or with no
  // viewport tag (980 pixels wide). The element's box, the touch points and the page's own events are all in the page's
  // pixels, so the screen is measured in them too, and the swipe says so. The strip sits where the page is wider and
  // taller than the screen in its own pixels; the page's touch listeners say where the finger went down and lifted.
  out = await swipe('/motion/zoomhalf', phone, 'Gallery strip', 'left', [{ do: 'expect_text', value: 'touch on strip from 590,860 to 200,860' }]);
  has('a page drawn at 50%: a swipe on an element on the screen goes by touch, down on the element and over it', out, 'PASSED 2/2',
    /↳ swiped 390px left by touch in \d+ms, x 590 → 200 \(in page pixels: the screen shows this page at 50%\)\n/);
  lacks('…it is not refused as off the screen', out, 'not on the screen');
  out = await act([{ do: 'swipe', target: 'Gallery strip', value: 'up 50%' }, { do: 'expect_text', value: 'touch on strip from 590,860 to 590,196' }]);
  has('…a share of the screen is a share of what the screen shows', out, 'PASSED 2/2', /↳ swiped 664px up by touch in \d+ms, y 860 → 196 \(in page pixels: the screen shows this page at 50%\)\n/);
  out = await act([{ do: 'swipe', target: 'Gallery strip', value: 'left 200' }, { do: 'expect_text', value: 'touch on strip from 590,860 to 390,860' }]);
  has('…and a distance in pixels is in the page\'s pixels, as its own events count them', out, 'PASSED 2/2', /↳ swiped 200px left by touch in \d+ms, x 590 → 390 \(in page pixels: the screen shows this page at 50%\)\n/);
  out = await swipe('/motion/nometa', phone, 'Gallery strip', 'left', [{ do: 'expect_text', value: 'touch on strip from 590,860 to 100,860' }]);
  has('a page with no viewport tag (980 pixels wide on the phone): the same', out, 'PASSED 2/2',
    /↳ swiped 490px left by touch in \d+ms, x 590 → 100 \(in page pixels: the screen shows this page at 40%\)\n/);
  out = await swipe('/motion/zoomfull', phone, 'Gallery strip', 'left', [{ do: 'expect_text', value: 'touch on strip from 196,400 to 1,400' }]);
  has('a normal phone page swipes as before, without a word about page pixels', out, 'PASSED 2/2', /↳ swiped 195px left by touch in \d+ms, x 196 → 1\n/);
  out = await swipe('/motion/zoomfull', desk, 'Gallery strip', 'right 300', [{ do: 'expect_text', value: 'mouse on strip from 195,400 to 495,400' }]);
  has('…and so does a desktop page', out, 'PASSED 2/2', /↳ swiped 300px right by mouse in \d+ms, x 195 → 495\n/);
  out = await swipe('/motion/zoomhalf', desk, 'Gallery strip', 'left 300', [{ do: 'expect_text', value: 'mouse on strip from' }]);
  lacks('…a desktop browser does not zoom by the viewport tag: no word about page pixels', out, 'page pixels');
  // "from" as a share of the element, with or without "of it"
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 100 from 50%');
  has('"from 50%": the finger goes down half way along the element', out, 'PASSED 1/1', /↳ swiped 100px left by touch in \d+ms, x 195 → 95\n/);
  out = await swipe('/motion/snap', phone, 'Trail 1', 'left 100 from 50% of it');
  has('…"from 50% of it", as the grammar writes it, is the same', out, 'PASSED 1/1', /↳ swiped 100px left by touch in \d+ms, x 195 → 95\n/);
  // the value's grammar
  await open('/motion/snap', { device: phone, fresh: true });
  out = await act([{ do: 'swipe', target: 'Trail 1', value: 'left 300 from top' }]);
  has('"from" must fit the direction', out, 'FAILED at step 1/1', '"from top" does not fit a swipe left: use left, right, middle or a share of the element such as 80%');
  out = await act([{ do: 'swipe', target: 'Trail 1', value: 'left in 5ms' }]);
  has('"in" has a range', out, 'FAILED at step 1/1', '"in 5ms": a swipe takes from 20ms to 5000ms');
  out = await act([{ do: 'swipe', target: 'Trail 1', value: 'left in 1s from right' }]);
  has('…and the parts come in one order, which the refusal names', out, 'FAILED at step 1/1', '("in 600ms"), in that order');
  out = await act([{ do: 'swipe', target: 'Trail 1', value: 'left 100 from 50% of that' }]);
  has('a mistyped "of it" is still refused, with the forms a swipe takes', out, 'FAILED at step 1/1', 'swipe needs a direction: "up", "down", "left" or "right", optionally with a distance');

  // recorded with "from" and "in", replayed and exported: the spec swipes the same way (the page decides by speed)
  await open('/motion/gestures', { device: desk, fresh: true });
  out = await act([
    { do: 'swipe', target: 'Offers', value: 'left 120 from 60% in 1500ms' }, { do: 'expect_text', value: 'Offer 1 shown (sprang back)' },
    { do: 'swipe', target: 'Offers', value: 'left 120 from 60% in 80ms' }, { do: 'expect_text', value: 'Offer 2 shown (fast swipe)' },
  ]);
  has('a slow then a fast swipe, recorded', out, 'PASSED 4/4');
  has('…saved', await s.call('flow', { action: 'save', name: 'swipe-speed' }), 'Saved 5 steps');
  has('…replayed without the model', await s.call('flow', { action: 'run', name: 'swipe-speed' }), '1/1 flows passed');
  out = await s.call('flow', { action: 'export', name: 'swipe-speed', mode: 'strict' });
  has('…exported with the same values', out, '"left 120 from 60% in 1500ms");', '"left 120 from 60% in 80ms");');
  writeFileSync(path.join(s.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  let spec = '';
  try {
    spec = (await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${s.dir}/playwright.config.mjs" swipe-speed`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })).stdout;
  } catch (e) { spec = `FAILED\n${e.stdout}${e.stderr}`; }
  has('…and the exported spec passes under @playwright/test', spec, '1 passed');
}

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
  const m =/↳ frames: (\d+) fps over (\d+)ms at CPU ×4, (\d+) frames over 50 ms \(longest (\d+) ms(; (.+?) (\d+) ms)?\)/.exec(out);
  // about 100 ms a frame: some ten frames over 50 ms in the second of sliding
  check('a menu that drops frames on a slow CPU: the fps, the slow frames and the longest', !!m && Number(m[1]) < 30 && Number(m[3]) >= 5 && Number(m[4]) >= 50, out);
  check('…the whole slide is inside the measured window (it lasts a second)', !!m && Number(m[2]) >= 900, out);
  // the jank page's script is written in the page itself: named as an inline script with its function, not by the page's address
  check('…and the script that made them, when the browser can tell', !!m && /^inline script frame\(\) /.test(m[6] ?? ''), out);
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
