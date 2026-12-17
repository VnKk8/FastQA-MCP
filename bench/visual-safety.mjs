// Visual targeting, where it must refuse: a point is acted on only when its frame is this lane's, shows the page as it
// is and has not been used; when it lies in the image and on nothing the image covers; and when what lies under it may
// be acted on. Each refusal is decided before any input (the pages record every pointer event), says why, and moves,
// rounds or repeats nothing. What a frame shows is covered as any screenshot is, in the page and in its frames; asking
// for one changes nothing the page can see. An action aimed by a point is never part of a saved flow.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { connect, rawServer, suite } from './lib.mjs';
import { startVisualApp, frameOf, AT } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-safety');
const app = await startVisualApp();
const s = await connect({ prefix: 'fq-visual-', config: { privacy: { maskSelectors: ['.card-number'] } } });
const frame = async (extra = {}) => frameOf(await s.raw('screenshot', { visual: true, ...extra }));
/** the pointer events the page got since the last flush */
const events = async (extra = {}) => { app.state.events.length = 0; await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }], ...extra }); return app.state.events.splice(0); };
const point = (f, at, more = {}) => ({ do: 'click', point: { frame: f.id, ...at }, ...more });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- what a frame shows is covered, and a point on it refused
{
  // the colour of a place in a JPEG, decoded in a browser of the test's own
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  const grey = (img, box) => tab.evaluate(async ([src, b]) => {
    const im = new Image(); im.src = src; await im.decode();
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(b.x, b.y, b.w, b.h).data; let n = 0;
    // the mask colour #6b7280, as a JPEG keeps it
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 0x6b) < 12 && Math.abs(d[i + 1] - 0x72) < 12 && Math.abs(d[i + 2] - 0x80) < 12) n++;
    return n / (b.w * b.h);
  }, [`data:image/jpeg;base64,${img.toString('base64')}`, box]);

  await s.call('open', { url: `${app.base}/secret` });
  await events();
  const f = await frame();
  has('a frame says what it covers, as any screenshot does', f.text, '1 filled password field', '1 element from privacy.maskSelectors', "FastQA's, not part of the page");
  check('the filled password field is a grey box in the image', (await grey(f.image, { x: 110, y: 105, w: 220, h: 20 })) > 0.95);
  check('the element of privacy.maskSelectors is a grey box in the image', (await grey(f.image, { x: 110, y: 155, w: 220, h: 20 })) > 0.95);
  check('a password field inside an embedded document is covered too', (await grey(f.image, { x: 100, y: 260, w: 300, h: 120 })) > 0.02, String(await grey(f.image, { x: 100, y: 260, w: 300, h: 120 })));
  check('the rest of the screen is not covered', (await grey(f.image, { x: 100, y: 200, w: 100, h: 30 })) < 0.5);
  const saved = /screenshot saved: (.+\.jpg)/.exec(f.text)?.[1];
  check('the file kept of a frame is the covered image itself', !!saved && existsSync(saved) && readFileSync(saved).equals(f.image), String(saved));
  await browser.close();

  let out = await s.call('act', { steps: [point(f, AT.secret.password, { intent: 'password field' })] });
  has('a point on the covered password field is refused', out, '✗ click [visual] "password field" — refused before input (masked_target)', 'a place the image covers with a grey box', 'nothing was sent');
  out = await s.call('act', { steps: [point(f, AT.secret.card, { intent: 'card number' })] });
  has('…and one on an element of privacy.maskSelectors', out, 'refused before input (masked_target)');
  out = await s.call('act', { steps: [{ do: 'drag', point: { frame: f.id, x: 50, y: 115 }, to: { x: 500, y: 115 }, intent: 'across the field' }] });
  has('a drag whose path crosses a covered place is refused', out, 'refused before input (masked_target): the drag touches a place the image covers');
  out = await s.call('act', { steps: [point(f, AT.secret.inner, { intent: 'inner button' })] });
  has('a point inside an embedded document is refused, with the way that works', out, 'refused before input (unsupported_geometry)', 'inside an embedded document (an iframe)', 'act on it by name');
  // the frame was never used: a point that may be acted on still is
  out = await s.call('act', { steps: [point(f, AT.secret.go, { intent: 'sign in' }), { do: 'expect_text', value: 'Signed in' }] });
  has('a refusal uses no frame up: a point that may be acted on is, in the same frame', out, 'PASSED 2/2', 'input sent to button "Sign in"');
  check('the form was sent once', app.state.logins === 1, String(app.state.logins));
  const ev = await events();
  check('the page got the one click, on the button: none of the four refused points sent anything', ev.filter((e) => e.t === 'click').length === 1 && ev.filter((e) => e.t !== 'mouseover').every((e) => e.on === 'go'), JSON.stringify(ev));

  // what the agent says it aims at is text like any other: a secret in it is not shown
  const f2 = await frame();
  out = await s.call('act', { steps: [point(f2, AT.secret.go, { intent: 'the button under secret123' })] });
  lacks('a secret in the words of an intent is not shown', out, 'secret123');
  out = await s.call('evidence', { view: 'timeline' });
  lacks('…nor kept in the timeline', out, 'secret123');
  has('the timeline keeps the refusals as refusals, with their reason', out, '[aimed by point 220,115 of ', 'refused before input (masked_target)]');

  // asking for a frame changes nothing the page can see
  // (the page tells the server of every change of its document and of every new global, as it happens)
  await pause(300); app.state.seen.length = 0;
  const f3 = await frame(); await pause(300);
  // on a page with covered fields the cover is the browser driver's own element, there for the moment of the capture
  // (as in every screenshot): nothing else, and no global
  check('a frame of a page with covered fields: the cover comes and goes, nothing else, and no global', app.state.seen.length <= 4 && app.state.seen.every((x) => x === 'mutation 1'), app.state.seen.join());
  await s.call('act', { steps: [point(f3, { x: 2000, y: 2000 }), ] }); await pause(100);
  out = await s.call('act', { steps: [point(f3, AT.secret.password)] }); await pause(300);
  check('nor does a point that is refused', !app.state.seen.includes('global') , app.state.seen.join());
  await s.call('open', { url: `${app.base}/grid` });
  await pause(300); app.state.seen.length = 0;
  const f4 = await frame(); await pause(300);
  check('a frame of a page with nothing to cover changes nothing the page can see: no element, attribute, text or global', app.state.seen.length === 0 && !!f4.id, app.state.seen.join());
}

// ---------------------------------------------------------------- a frame is this lane's, current and unused
{
  await s.call('open', { url: `${app.base}/moving` });
  await events();
  let f = await frame();
  app.state.events.length = 0;
  let out = await s.call('act', { steps: [{ do: 'click', point: { frame: 'V-00000000', ...AT.moving.press } }] });
  has('an id that is no frame of the session', out, 'refused before input (invalid_frame)', 'not a frame of this lane');
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: 'e12', ...AT.moving.press } }] });
  has('an id that is no frame id at all', out, 'refused before input (invalid_frame)', 'is not a frame id');
  await s.call('open', { url: `${app.base}/moving`, lane: 'other' });
  out = await s.call('act', { lane: 'other', steps: [point(f, AT.moving.press)] });
  has('a frame of one lane is no frame of another', out, 'refused before input (invalid_frame)', 'not a frame of this lane');
  check('…and the other lane\'s page got nothing', (await events({ lane: 'other' })).length === 0);
  await s.call('close', { lane: 'other' });

  for (const [x, y, what] of [[1280, 100, 'the right edge'], [-1, 100, 'left of the image'], [100, 800, 'the bottom edge'], [0.4, 0.3, null]]) {
    if (what === null) continue; // a share of the image (0.4, 0.3) is a valid pixel near the corner: it cannot be told apart, and is not guessed
    out = await s.call('act', { steps: [point(f, { x, y })] });
    has(`a point at ${what} is outside the image`, out, 'refused before input (out_of_bounds)', 'outside the 1280×800 px image', 'x is 0 to 1279, y is 0 to 799');
  }

  await s.call('act', { steps: [point(f, AT.moving.press), { do: 'expect_text', value: 'pressed' }] });
  { const ev = await events(); check('nothing of all that reached the page: its first click is the one of a point in order', ev.filter((e) => e.t === 'mousedown').length === 1 && ev.find((e) => e.t === 'mousedown').on === 'mv', JSON.stringify(ev)); }
  // anything that may have changed the page ends the frame
  f = await frame();
  await s.call('act', { steps: [{ do: 'click', target: 'Press' }] });
  out = await s.call('act', { steps: [point(f, AT.moving.press)] });
  has('after an action by name', out, 'refused before input (stale_frame)', 'an action ran since it was captured', 'screenshot {visual: true} gives a frame of the screen as it is now');
  // a page that scrolls by itself between the frame and the point
  await s.call('open', { url: `${app.base}/moving?scroll=1200` });
  f = await frame();
  await pause(1800);
  out = await s.call('act', { steps: [point(f, AT.moving.press)] });
  has('after a scroll the session did not make', out, 'refused before input (stale_frame)', 'the page scrolled since it was captured');
  await s.call('open', { url: `${app.base}/moving` });
  const older = await frame(); f = await frame();
  out = await s.call('act', { steps: [point(older, AT.moving.press)] });
  has('after a newer frame was asked for', out, 'refused before input (stale_frame)', 'a newer frame was asked for');
  out = await s.call('act', { steps: [point(f, AT.moving.press), { do: 'expect_text', value: 'pressed' }] });
  has('the newest frame is acted on', out, 'PASSED 2/2');
  out = await s.call('act', { steps: [point(f, AT.moving.press)] });
  has('a frame is for one action', out, 'refused before input (stale_frame)', 'it was used by an action');
  f = await frame();
  await s.call('open', { url: `${app.base}/rows` });
  out = await s.call('act', { steps: [point(f, AT.rows.edit[0])] });
  has('after a navigation', out, 'refused before input (stale_frame)');
  check('no row was edited by a point of another page', app.state.edits.length === 0, app.state.edits.join());
  // a page that leaves by itself between the frame and the point
  await s.call('open', { url: `${app.base}/self?ms=1500` });
  f = await frame();
  await new Promise((r) => setTimeout(r, 2500));
  out = await s.call('act', { steps: [point(f, AT.moving.press)] });
  has('after the page went elsewhere by itself', out, 'refused before input (stale_frame)', 'the page navigated since it was captured');
  check('…and the page it went to got no click', app.state.edits.length === 0);
  await s.call('open', { url: `${app.base}/moving`, fresh: true });
  out = await s.call('act', { steps: [point(f, AT.moving.press)] });
  has('after the session was opened afresh', out, /refused before input \((invalid|stale)_frame\)/);
}

// ---------------------------------------------------------------- parts that do not go together: the call is refused whole
{
  await s.call('open', { url: `${app.base}/rows`, fresh: true });
  await events();
  const f = await frame();
  app.state.events.length = 0;
  const p = { frame: f.id, ...AT.rows.edit[0] };
  const refused = async (name, steps, ...expect) => has(name, await s.call('act', { steps }), 'Nothing ran.', ...expect);
  await refused('a point and a target', [{ do: 'click', target: 'Edit', point: p }], 'a step takes a point or a target, not both');
  await refused('a point on a step that takes none', [{ do: 'fill', point: p, value: 'x' }], '"fill" takes no point');
  await refused('a drag without its end', [{ do: 'drag', point: p }], 'drag takes point');
  await refused('a drag without a point', [{ do: 'drag', target: 'Edit' }], 'drag takes point');
  await refused('an end without a drag', [{ do: 'click', point: p, to: { x: 1, y: 2 } }], '"to" belongs to drag');
  // words about a step by name are only words: the step runs as it would without them (seen in a real host)
  const named = await s.call('act', { steps: [{ do: 'expect_text', value: 'Invoice 1000', intent: 'the first row' }] });
  has('an intent on a step by name is ignored: the step runs', named, 'PASSED 1/1', '✓ expect_text "Invoice 1000"');
  lacks('…and is not taken for a step aimed by a point', named, '[visual]');
  await refused('a value on a click by point', [{ do: 'click', point: p, value: 'x' }], 'takes no value');
  await refused('a point with within', [{ do: 'click', point: p, within: 'Invoices' }], '"within" and "frame" do not limit it');
  await refused('a scroll by point without a direction', [{ do: 'scroll', point: p }], 'scroll with a point takes its value');
  await refused('two points in one call', [{ do: 'click', point: p }, { do: 'click', point: { ...p, y: 145 } }], 'A frame is for one action');
  await refused('an action before the point', [{ do: 'fill', target: 'Note', value: 'x' }, { do: 'click', point: p }], 'the step with the point goes first');
  let out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: '340', y: 95 } }] }).catch((e) => String(e));
  has('a coordinate that is no number is refused by the schema', out, /Invalid|expected number/i);
  out = await s.call('act', { steps: [{ do: 'click', point: { ...p, selector: '#x' } }] }).catch((e) => String(e));
  has('a point with a part it does not have is refused by the schema', out, /Invalid|Unrecognized/i);
  check('none of it reached the server', app.state.edits.length === 0, app.state.edits.join());
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Invoice 1000' }, { do: 'click', point: p, intent: 'Edit of invoice 1000' }, { do: 'expect_text', value: 'Editing: Invoice 1000' }] });
  has('checks before the point are in order, and the frame was still good after every refusal', out, 'PASSED 3/3');
  { const ev = await events(); check('the page got that one click and nothing before it', ev.filter((e) => e.t === 'click').length === 1 && app.state.edits.join() === '1000', JSON.stringify(ev)); }
  out = await s.call('act', { steps: [{ do: 'scroll', point: { frame: (await frame()).id, x: 300, y: 300 }, value: 'sideways' }] });
  has('a scroll value that is no direction is refused before input', out, 'refused before input (scope_mismatch)');
}

// ---------------------------------------------------------------- a flow never holds an action aimed by a point
{
  await s.call('open', { url: `${app.base}/board`, fresh: true });
  await s.call('flow', { action: 'start' });
  let f = await frame();
  await s.call('act', { steps: [point(f, { x: 2000, y: 10 })] });
  let out = await s.call('flow', { action: 'save', name: 'only-refused' });
  has('a point that was refused before input changed nothing: the flow is saved', out, 'Saved');
  await s.call('flow', { action: 'start' });
  f = await frame();
  await s.call('act', { steps: [point(f, AT.board.alpha, { intent: 'Alpha node' }), { do: 'click', target: 'Save board' }] });
  out = await s.call('flow', { action: 'save', name: 'with-visual' });
  has('a recording with an action aimed by a point is not saved, and says why', out, 'Not saved: 1 action of this recording was aimed by a point of a screenshot', 'run the rest on a page in another state');
  check('…no file was written', !existsSync(path.join(s.dir, 'flows', 'with-visual.json')));
  lacks('…and it is not listed', await s.call('flow', { action: 'list' }), 'with-visual');
  await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'click', target: 'Save board' }, { do: 'expect_text', value: 'Saved' }] });
  out = await s.call('flow', { action: 'save', name: 'after-visual' });
  has('a recording started after it is saved as before', out, 'Saved');
  // a flow file written by hand with a point in it
  mkdirSync(path.join(s.dir, 'flows'), { recursive: true });
  const made = { name: 'by-hand', steps: [{ do: 'goto', value: `${app.base}/board`, code: 'await page.goto("x");' }, { do: 'click', point: { frame: 'V-00000000', x: 137, y: 142 }, code: 'await page.mouse.click(137, 142);' }] };
  writeFileSync(path.join(s.dir, 'flows', 'by-hand.json'), JSON.stringify(made));
  writeFileSync(path.join(s.dir, 'flows', 'by-hand-drag.json'), JSON.stringify({ name: 'by-hand-drag', steps: [made.steps[0], { do: 'drag', code: 'x' }] }));
  app.state.events.length = 0;
  for (const name of ['by-hand', 'by-hand-drag']) {
    out = await s.call('flow', { action: 'run', name }).catch((e) => String(e));
    has(`a flow written by hand with a visual step is not run (${name})`, out, 'a step aimed by a point of an image');
    out = await s.call('flow', { action: 'export', name }).catch((e) => String(e));
    has(`…nor exported (${name})`, out, 'a step aimed by a point of an image');
    out = await s.call('flow', { action: 'show', name }).catch((e) => String(e));
    has(`…nor shown as steps to run (${name})`, out, 'a step aimed by a point of an image');
  }
}
// ---------------------------------------------------------------- a paused script: a frame and a point are an intervention
{
  await s.call('open', { url: `${app.base}/board`, fresh: true }); app.state.boards.length = 0;
  const script = "await qa.checkpoint('The Alpha node is drawn on a canvas: it needs a visual target'); await expect(page.getByText('Selected: Alpha')).toBeVisible(); await page.getByRole('button', { name: 'Save board' }).click(); await expect(page.getByText('Saved 0 links')).toBeVisible(); return 'saved';";
  let out = await s.call('act', { script });
  has('the script pauses where a name cannot go on', out, 'PAUSED script R-1 at C-1', 'the lane can be read and acted on meanwhile');
  const stale = await frame();
  const f = await frame();
  out = await s.call('act', { steps: [point(f, AT.board.alpha, { intent: 'Alpha node' }), { do: 'expect_text', value: 'Selected: Alpha' }] });
  has('a frame and an action by a point in the paused lane', out, 'PASSED 2/2', 'input sent to a canvas');
  out = await s.call('evidence', { view: 'run', run: 'R-1' });
  has('the run keeps it as an intervention, and how it was aimed', out, /intervention act B-\d+: 2 of 2 steps ran, passed, one of them aimed by a point of a screenshot/);
  const held = await frame();
  out = await s.call('act', { run: { op: 'resume', id: 'R-1' } });
  has('the script goes on from its checkpoint and its own checks decide', out, /PASSED script/, 'returned: "saved"');
  check('…the board was saved once, with what the point selected', app.state.boards.length === 1 && app.state.boards[0].selected === 'Alpha', JSON.stringify(app.state.boards));
  out = await s.call('act', { steps: [point(held, AT.board.beta)] });
  has('a frame captured before the script went on is not acted on after it', out, 'refused before input (stale_frame)');
  out = await s.call('act', { steps: [point(stale, AT.board.beta)] });
  has('nor one that a newer frame replaced', out, /refused before input \((stale|invalid)_frame\)/);
  out = await s.call('flow', { action: 'save', name: 'paused-visual' });
  has('the recording holds an action aimed by a point: not saved', out, 'Not saved: 1 action of this recording was aimed by a point');
}
await s.close();

// ---------------------------------------------------------------- a cancelled call sends no point
{
  const r = await rawServer({ prefix: 'fq-visual-cancel-' });
  let p = r.answer(1); r.write(r.tool(1, 'open', { url: `${app.base}/rows` })); await p;
  p = r.answer(2); r.write(r.tool(2, 'screenshot', { visual: true }));
  const id = /Visual frame (V-[0-9a-f]{8})/.exec(r.textOf(await p))?.[1];
  app.state.edits.length = 0;
  // the call waits on a text that never comes, then would click by the point. It is cancelled while it waits.
  r.write(r.tool(3, 'act', { keep_going: true, steps: [{ do: 'expect_text', value: 'never shown', timeout: 6000 }, { do: 'click', point: { frame: id, ...AT.rows.edit[0] } }] }));
  await new Promise((res) => setTimeout(res, 500));
  p = r.answer(4);
  r.write(r.notify('notifications/cancelled', { requestId: 3, reason: 'test' }) + r.tool(4, 'snapshot', { mode: 'full' }));
  const snap = r.textOf(await p);
  lacks('cancelled while it waited: the point was never sent', snap, 'Editing:');
  check('…the server got no edit', app.state.edits.length === 0, app.state.edits.join());
  p = r.answer(5); r.write(r.tool(5, 'act', { steps: [{ do: 'click', point: { frame: id, ...AT.rows.edit[0] } }, { do: 'expect_text', value: 'Editing: Invoice 1000' }] }));
  has('the lane works afterwards, and the unused frame with it', r.textOf(await p), /^PASSED 2\/2/);
  await r.close();
}

app.close();
process.exit(done() ? 1 : 0);
