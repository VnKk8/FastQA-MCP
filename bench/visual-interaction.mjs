// Visual targeting, end to end over MCP: screenshot {visual: true} gives an image whose pixels are coordinates, and an
// act step aims at one of them (point) when a name cannot say what is meant: a node drawn on a canvas, one of several
// controls that look the same. The input is the browser's own (the pages record every pointer event and whether the
// browser made it, and the server keeps what it received); the action is observed like any click (its requests, a
// failure behind a success message, a dialog, a new window); and the result says what was sent and what lay there,
// never that a graphical outcome was reached. A session that asks for no frame is the session it was before.
import { readFileSync } from 'node:fs';
import { connect, suite } from './lib.mjs';
import { startVisualApp, frameOf, AT } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-interaction');
const app = await startVisualApp();
const s = await connect();
const frame = async () => frameOf(await s.raw('screenshot', { visual: true }));
/** the pointer events the page got since the last flush, as the server received them */
const events = async () => { app.state.events.length = 0; await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }] }); return app.state.events.splice(0); };
const jpeg = (b) => { for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) return; const t = b[i + 1]; const n = b.readUInt16BE(i + 2); if (t >= 0xc0 && t <= 0xc2) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }; i += 2 + n; } };

// ---------------------------------------------------------------- the frame
let out = await s.call('screenshot', { visual: true });
has('no page: no frame', out, 'No page open');
await s.call('open', { url: `${app.base}/board` });
let f = await frame();
check('a frame: an image and a text that names it', !!f.image && /^V-[0-9a-f]{8}$/.test(f.id ?? ''), f.text);
const size = f.image ? jpeg(f.image) : undefined;
check('the size it says is the size of the image returned', !!size && size.w === f.width && size.h === f.height && f.width === 1280 && f.height === 800, `${JSON.stringify(size)} vs ${f.width}×${f.height}`);
has('…and it says how a step uses it, in two lines', f.text, `point: {frame: "${f.id}", x: …, y: …}`, 'for one action', 'x,y are pixels of this image, 0,0 at its top left');
check('the text of a frame stays short', f.text.split('\n').filter((l) => !l.startsWith('screenshot saved')).length === 2, f.text);
const plain = await s.raw('screenshot', {});
lacks('a plain screenshot is no frame and says nothing of one', plain.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), 'Visual frame', 'point');
out = await s.call('screenshot', { visual: true, full_page: true });
has('a frame of the whole page is refused', out, 'not with target or full_page', 'Nothing was captured');
out = await s.call('screenshot', { visual: true, target: 'Save board' });
has('a frame of an element is refused', out, 'not with target or full_page');

// ---------------------------------------------------------------- a canvas: select, link by a drag, save by name
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.board.alpha }, intent: 'Alpha node' }, { do: 'expect_text', value: 'Selected: Alpha' }] });
has('a click at a point of the frame, then a check by name, in one call', out, 'PASSED 2/2', `✓ click [visual] "Alpha node" — input sent to a canvas at ${AT.board.alpha.x},${AT.board.alpha.y} of ${f.id}`, 'what it drew is not observed: the outcome is not established by this step', '✓ expect_text "Selected: Alpha"');
let ev = await events();
check('the page got a real click there: made by the browser, at that place, once', ev.filter((e) => e.t === 'click').length === 1 && ev.filter((e) => e.t !== 'mouseover').every((e) => e.trusted && e.x === AT.board.alpha.x && e.y === AT.board.alpha.y && e.on === 'board'), JSON.stringify(ev));
f = await frame();
out = await s.call('act', { steps: [
  { do: 'drag', point: { frame: f.id, ...AT.board.alpha }, to: AT.board.beta, intent: 'Alpha onto Beta' },
  { do: 'expect_text', value: 'Links: Alpha→Beta' }, { do: 'click', target: 'Save board' }, { do: 'expect_text', value: 'Saved 1 link' }, { do: 'expect_request', target: 'POST /api/board', value: '200' }] });
has('a drag between two points of one frame, then the save by name', out, 'PASSED 5/5', `✓ drag [visual] "Alpha onto Beta" — dragged to a canvas from ${AT.board.alpha.x},${AT.board.alpha.y} to ${AT.board.beta.x},${AT.board.beta.y} of ${f.id}`, '✓ expect_request "POST /api/board" "200"');
check('the server got the link the drag made', app.state.boards.length === 1 && app.state.boards[0].links.join() === 'Alpha>Beta', JSON.stringify(app.state.boards));
ev = await events();
check('the drag was one press and one release, both made by the browser', ev.filter((e) => e.t === 'mousedown' && e.on === 'board').length === 1 && ev.filter((e) => e.t === 'mouseup' && e.on === 'board').length === 1 && ev.every((e) => e.trusted), JSON.stringify(ev.filter((e) => e.t !== 'mouseover')));
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.board.empty }, intent: 'empty part of the board' }, { do: 'expect_text', value: 'Links: Alpha→Beta' }] });
has('a click on an empty part of the canvas is sent and says no more than that', out, 'PASSED 2/2', 'input sent to a canvas');
lacks('…and is no finding: a canvas is not judged by the document', out, 'DEAD-CLICK', 'new candidate finding');
out = await s.call('evidence', { view: 'timeline' });
has('the timeline says which actions were aimed by a point, where and at what', out, /A-\d+ click \[visual\] "Alpha node" ✓ \[aimed by point 137,142 of V-[0-9a-f]{8}: a canvas; input sent\]/, /drag \[visual\] "Alpha onto Beta" ✓ \[aimed by point 137,142 to 437,242 of V-/);

// ---------------------------------------------------------------- a name that matches nothing, on a page that draws: the way to aim is said, once
out = await s.call('act', { steps: [{ do: 'click', target: 'Gamma', timeout: 600 }] });
has('a click by a name nothing has, on a page with a canvas: the result says how to aim at what is drawn', out, 'No visible element matches "Gamma"', /↳ the page draws on a canvas \(\d+×\d+ px\): what is drawn there has no name to target\. screenshot \{visual: true\}/);
out = await s.call('act', { steps: [{ do: 'click', target: 'Delta', timeout: 600 }] });
lacks('…once a session', out, 'draws on a canvas');

// ---------------------------------------------------------------- canvases that only draw; a real dead button; a disabled one
await s.call('open', { url: `${app.base}/quiet` });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.plain }, intent: 'plain layer' }] });
has('a canvas that only draws: input sent, outcome not established', out, 'PASSED 1/1', 'input sent to a canvas', 'the outcome is not established by this step');
lacks('…no finding and no claim that nothing happened', out, 'DEAD-CLICK', 'new candidate finding', 'no effect');
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.pressable }, intent: 'layer toggle' }] });
has('a canvas with the role of a button: the same', out, 'PASSED 1/1', 'input sent to a canvas');
lacks('…it is not called a dead button', out, 'DEAD-CLICK', 'new candidate finding');
out = await s.call('act', { steps: [{ do: 'click', target: 'Toggle layer' }] });
lacks('nor when it is clicked by its name', out, 'DEAD-CLICK');
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.dead }, intent: 'refresh button' }] });
has('a button of the document that does nothing is still a lead, aimed by a point or not', out, 'input sent to button "Refresh layers"', /DEAD-CLICK/);
await events(); // what the page got so far
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.off }, intent: 'publish button' }] });
has('a point on a disabled button is refused: the state of the application, not a limit of targeting', out, '✗ click [visual] "publish button" — refused before input (disabled_target): the point lies on button "Publish", which is disabled: not clicked', 'nothing was sent');
ev = await events();
check('…and nothing reached the page', ev.length === 0, JSON.stringify(ev));
f = await frame();
out = await s.call('act', { steps: [{ do: 'hover', point: { frame: f.id, ...AT.quiet.off }, intent: 'publish button' }] });
has('a pointer moved over a disabled button presses nothing: it is sent (to read why the button is disabled)', out, '✓ hover [visual] "publish button" — pointer moved to button "Publish"');
// an editor drawn with other elements holds what a person typed, as a field does: it is named by its label only
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.editor } }] });
has('a point on an editor names it by its label', out, 'input sent to', '"Message"');
lacks('…never by the text typed into it', out, 'private draft');
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.quiet.bare } }] });
has('an editor without a label: the input is sent', out, 'input sent to');
lacks('…and its text is not taken for a name', out, 'second draft');
await events();

// ---------------------------------------------------------------- a failure behind a success message, on a canvas
await s.call('open', { url: `${app.base}/fail` });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.fail.apply }, intent: 'Apply discount' }, { do: 'expect_text', value: 'Discount saved' }] });
has('a canvas click whose call fails: the failed call is on the click that made it', out, '✓ click [visual] "Apply discount"', /POST \/api\/discount (returned |→ )?500/, /NET-5XX/);
const act5xx = /NET-5XX[^\n]*— (A-\d+) click \[visual\] "Apply discount"/.exec(out);
check('…the finding names the visual action as its action', !!act5xx, out);
has('…and the success message over a failed call is a lead too', out, /FALSE-SUCCESS|SILENT-FAILURE/);
check('the click was sent once', app.state.discounts === 1, String(app.state.discounts));

// ---------------------------------------------------------------- controls of the document that look the same
await s.call('open', { url: `${app.base}/rows` });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[1] }, intent: 'Edit of invoice 1001' }, { do: 'expect_text', value: 'Editing: Invoice 1001' }, { do: 'expect_request', target: 'POST /api/edit', value: '200' }] });
has('one of three buttons of one name, by its place: the result names the control that lay there', out, 'PASSED 3/3', 'input sent to button "Edit" at 340,145', /, listed as e\d+/);
{ const ref = /listed as (e\d+)/.exec(out)?.[1]; app.state.edits.length = 0;
  out = await s.call('act', { steps: [{ do: 'click', target: ref }, { do: 'expect_text', value: 'Editing: Invoice 1001' }] });
  has('…and the ref it gives is that control: a later step names it', out, 'PASSED 2/2'); check('the same row again, by its ref', app.state.edits.join() === '1001', app.state.edits.join()); app.state.edits.length = 0; app.state.edits.push('1001'); }
lacks('…a control of the document is not said to be a drawing', out, 'what it drew is not observed');
check('the server got the edit of that row only', app.state.edits.join() === '1001', app.state.edits.join());
await s.call('act', { steps: [{ do: 'fill', target: 'Note', value: 'call back' }] });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.send }, intent: 'Add note' }, { do: 'expect_text', value: 'Note saved' }] });
has('a form sent by a click at a point is observed as one', out, 'PASSED 2/2', 'input sent to button "Add note"', 'POST /api/note');

// ---------------------------------------------------------------- other input: double click, right click, hover, wheel
await s.call('open', { url: `${app.base}/grid` });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 123, y: 77 }, intent: 'a place on the grid' }, { do: 'expect_text', value: 'clicked 123,77 dpr 1' }] });
has('the place a click arrives at is the place of the point, to the pixel', out, 'PASSED 2/2');
f = await frame();
await s.call('act', { steps: [{ do: 'dblclick', point: { frame: f.id, x: 200, y: 200 }, intent: 'grid' }] });
f = await frame();
await s.call('act', { steps: [{ do: 'rightclick', point: { frame: f.id, x: 210, y: 210 }, intent: 'grid' }] });
f = await frame();
out = await s.call('act', { steps: [{ do: 'hover', point: { frame: f.id, x: 300, y: 300 }, intent: 'grid' }] });
has('a hover moves the pointer and says so', out, '✓ hover [visual] "grid" — pointer moved to a canvas at 300,300');
ev = await events();
check('a double click, a right click and a hover arrived as such', ev.some((e) => e.t === 'dblclick' && e.x === 200 && e.trusted) && ev.some((e) => e.t === 'contextmenu' && e.x === 210 && e.b === 2 && e.trusted), JSON.stringify(ev.filter((e) => e.t !== 'mouseover')));
f = await frame();
out = await s.call('act', { steps: [{ do: 'scroll', point: { frame: f.id, x: 400, y: 300 }, value: 'down 300', intent: 'the grid' }, { do: 'expect_text', value: 'wheel 0,300 at 400,300' }] });
has('the wheel turns over the point', out, 'PASSED 2/2', '✓ scroll [visual] "the grid" "down 300" — wheel turned to a canvas at 400,300');

// ---------------------------------------------------------------- what a click opens is said as for any click
await s.call('open', { url: `${app.base}/moving` });
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.moving.ask }, intent: 'Remove' }] });
has('a dialog the click opens is reported and answered as for a click by name', out, 'input sent to button "Remove"', /dialog|confirm/i, 'Remove it?');
f = await frame();
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.moving.pop }, intent: 'Open rows' }] });
has('a window the click opens is acted on and said', out, 'a new window opened and is acted on now: window 2 /rows; window 1 stays open');
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.moving.press }, intent: 'Press' }] });
has('the frame of the first window is not a frame of the second', out, 'refused before input (stale_frame)', 'nothing was sent');
await s.call('act', { steps: [{ do: 'window', value: 'close' }] });

// ---------------------------------------------------------------- an emulated phone: three device pixels to one of the page
await s.call('open', { url: `${app.base}/grid`, device: 'iPhone 13' });
f = await frame();
check('a frame of a phone is in the pixels of the page, not of its screen (390 wide, not 1170)', f.width === 390 && jpeg(f.image)?.w === 390 && f.height === jpeg(f.image)?.h, f.text);
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 123, y: 77 }, intent: 'a place on the grid' }, { do: 'expect_text', value: 'clicked 123,77 dpr 3' }] });
has('…and a point of it arrives at that place, on a page wider than the screen too', out, 'PASSED 2/2');
await s.call('open', { url: `${app.base}/legacy` });
f = await frame();
check('a page the phone shows zoomed out gets no frame: a pixel of its image is no place on it', !f.id && !f.image, f.text);
has('…with the reason and the way that works', f.text, 'no frame (unsupported_geometry)', 'zoomed', 'act by name');
await s.call('open', { url: `${app.base}/rows`, device: '' });

// ---------------------------------------------------------------- the calls the execution skill's reference shows, as written
{
  const ref = readFileSync('skills/fastqa-execution/references/scripts-and-batches.md', 'utf8').replace(/\r/g, '');
  const blocks = [...ref.matchAll(/```json (\w+) visual\n([\s\S]*?)\n```/g)].map((m) => ({ tool: m[1], body: m[2] }));
  check('the reference shows a frame, a click by a point and a drag', blocks.map((b) => b.tool).join() === 'screenshot,act,act', blocks.map((b) => b.tool).join());
  await s.call('open', { url: `${app.base}/board`, fresh: true }); app.state.boards.length = 0;
  for (const b of blocks.slice(1)) {
    const fr = frameOf(await s.raw('screenshot', JSON.parse(blocks[0].body)));
    const args = JSON.parse(b.body.replace(/V-[0-9a-f]{8}/g, fr.id));
    out = await s.call('act', args);
    has(`the reference's ${args.steps[0].do} by a point runs as written and proves what it says`, out, `PASSED ${args.steps.length}/${args.steps.length}`);
  }
  check('…and the board it saved holds the link', app.state.boards.length === 1 && app.state.boards[0].links.join() === 'Alpha>Beta', JSON.stringify(app.state.boards));
}

// ---------------------------------------------------------------- a session that asks for no frame is unchanged
await s.call('open', { url: `${app.base}/rows`, fresh: true });
out = await s.call('act', { steps: [{ do: 'fill', target: 'Note', value: 'x' }, { do: 'click', target: 'Add note' }, { do: 'expect_text', value: 'Note saved' }] });
has('steps by name run as before', out, 'PASSED 3/3', '✓ click "Add note"');
lacks('…and say nothing of frames or points', out, 'visual', 'frame', 'point');
out = await s.call('act', { steps: [{ do: 'click', target: 'Gamma', timeout: 600 }] });
lacks('a name that matches nothing on a page without a canvas says nothing of frames', out, 'canvas', 'visual');
out = await s.call('flow', { action: 'save', name: 'no-visual' });
has('…and their flow is saved', out, 'Saved 4 steps');

await s.close();
app.close();
process.exit(done() ? 1 : 0);
