// What a step says is what happened: a dialog's fate, a selector that cannot be parsed, text over a line break, the value
// of a control that is not a text field, a target found only by a loose match, the right mouse button, a value a step
// does not use, a goto to the page that is already open. End to end over MCP; the exported spec is run as well.
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('steps-truth');

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px}${style}</style></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;

const pages = {
  // native dialogs: a prompt and a confirm
  '/dialogs': () => html('Dialogs', `<button type="button" onclick="const v = prompt('Enter a value'); say(v === null ? 'no value' : 'got ' + v.length + ' chars')">Ask value</button>
<button type="button" onclick="say(confirm('Remove this row?') ? 'removed' : 'kept')">Remove row</button>`),
  // a few elements for selectors to look for
  '/plain': () => html('Plain', '<div class="b">Box</div><label>Name <input name="n"></label><section class="card"><button type="button">Go</button></section>'),
  // text over a line break, non-breaking spaces and a tab
  '/text': () => html('Text', `<div class="cart">Shopping cart<br>(1)</div>
<p class="price">Total:&nbsp;&nbsp;10&nbsp;EUR</p>
<pre class="qty">Qty:\t2</pre>
<section class="box"><h2>Basket</h2><p>Shopping cart<br>(1)</p></section>`),
  // controls whose value is not text: checkbox, radio, switches, a progress bar that fills up, progress, meter; a field
  // and a select; an element that is no field at all
  '/value': () => html('Value', `<label><input type="checkbox" id="agree" checked> Agree</label>
<label><input type="radio" name="plan" value="a"> Plan A</label>
<button type="button" role="switch" aria-checked="false" aria-label="Dark mode" onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')">Dark</button>
<div role="switch" aria-checked="true" tabindex="0">Night mode</div>
<div role="progressbar" id="bar" aria-label="Upload" aria-valuemin="0" aria-valuemax="100" aria-valuenow="40" style="width:200px;height:10px;background:#ccc"></div>
<label for="pg">Download</label><progress id="pg" value="70" max="100"></progress>
<meter id="disk" aria-label="Disk" value="0.6">60%</meter>
<label>Size <select><option>S</option><option selected>M</option></select></label>
<label>Name <input value="Ann"></label>
<div contenteditable="true" aria-label="Notes">Call back<br>tomorrow</div>
<p class="total">Total: 10</p>
<div class="cart">Shopping cart<br>(1)</div>
<div id="row" oncontextmenu="event.preventDefault(); say('menu for row')">Row 3</div>`,
  "setTimeout(() => document.getElementById('bar').setAttribute('aria-valuenow', '100'), 400);"),
  // targets that only a loose match finds
  '/loose': () => html('Loose', '<button type="button" aria-label="Open chat" onclick="say(\'chat open\')">…</button> <button type="button" onclick="say(\'saved\')">Save</button> <label>Email address <input name="mail"></label>'),
  // the right mouse button: a row with a menu of its own, plain text, a button that only listens, one that asks first,
  // and a bobbing one with a menu of its own
  '/menu': () => html('Menu', `<div id="row" oncontextmenu="event.preventDefault(); say('menu for row')">Row 3</div>
<p>Plain text</p>
<button type="button" onclick="say('left click')" oncontextmenu="say('context seen')">Item</button>
<button type="button" onclick="say('left click')" oncontextmenu="event.preventDefault(); say(confirm('Delete row?') ? 'deleted' : 'not deleted')">Danger</button>
<p><button type="button" class="lift" oncontextmenu="event.preventDefault(); say('moving menu')">Moving item</button></p>
<label><input type="checkbox" onchange="say('checked ' + this.checked)"> Remember me</label>`, '',
  '@keyframes lift{from{transform:translateY(0)}to{transform:translateY(-5px)}}.lift{display:inline-block;animation:lift .4s ease-in-out infinite alternate}'),
  // an app that routes by the part after #, with a state that a fresh load forgets, and a load counter
  '/spa': () => html('App', `<p id="view"></p><button type="button" onclick="window.state = 'filtered'; render()">Apply filter</button>`,
    `const loads = Number(sessionStorage.loads || 0) + 1; sessionStorage.loads = loads; window.state = 'fresh';
function render() { document.getElementById('view').textContent = 'route ' + (location.hash || 'none') + ' state ' + window.state + ' load ' + loads; }
addEventListener('hashchange', render); render();`),
};

const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const body = pages[u.pathname]?.();
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000; // some steps here wait over 5 s; see bench/motion.mjs
const base = `http://127.0.0.1:${app.address().port}`;

const s = await connect({ prefix: 'fq-truth-' });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
/** the result and how long the call took */
const timed = async (steps) => { const t = Date.now(); const out = await act(steps); return { out, ms: Date.now() - t }; };
let out;

// ---------------------------------------------------------------- 1. a dialog's fate, said once and truthfully
{
  await s.call('open', { url: `${base}/dialogs` });
  out = await act([{ do: 'dialog', value: 'accept:Quokka-42' }, { do: 'click', target: 'Ask value' }, { do: 'expect_text', value: 'got 9 chars' }]);
  has('dialog: an accepted prompt is said to be accepted, apart from its message', out, /^PASSED 3\/3/, '↳ prompt "Enter a value" was accepted as armed');
  lacks('dialog: an accepted prompt is never called dismissed, and the answer never shows', out, 'was dismissed', '(accepted as armed)', 'Quokka-42');

  out = await act([{ do: 'dialog', value: 'dismiss' }, { do: 'click', target: 'Remove row' }, { do: 'expect_text', value: 'kept' }]);
  has('dialog: a dismissed armed confirm says so', out, /^PASSED 3\/3/, '↳ confirm "Remove this row?" was dismissed as armed');
  lacks('dialog: its message is the page\'s alone', out, '(dismissed as armed)');

  out = await act([{ do: 'click', target: 'Remove row' }, { do: 'expect_text', value: 'kept' }]);
  has('dialog: an unarmed confirm is dismissed, as before', out, /^PASSED 2\/2/, /↳ confirm "Remove this row\?" was dismissed(\n|$| ·)/);

  out = await act([{ do: 'dialog', value: 'accept', target: 'Delete everything' }, { do: 'click', target: 'Remove row' }]);
  has('dialog: another dialog than the armed one is dismissed, and the line says why', out, /^FAILED at step 2\/2/, '↳ confirm "Remove this row?" was dismissed: not the expected dialog');
  lacks('dialog: FastQA\'s words are not inside the page\'s message', out, '(dismissed: not the expected dialog)');
}

// ---------------------------------------------------------------- 2. a selector that cannot be parsed fails at once
{
  await s.call('open', { url: `${base}/plain` });
  const cases = [
    ['click', [{ do: 'click', target: "css=[data-x='a'], css=.b" }]],
    ['fill', [{ do: 'fill', target: 'css=input[', value: 'x' }]],
    ['expect_visible', [{ do: 'expect_visible', target: 'xpath=//*[' }]],
    ['expect_text with a target', [{ do: 'expect_text', target: 'css=div[', value: 'Box' }]],
    ['within of a click', [{ do: 'click', target: 'Go', within: 'css=section[' }]],
    ['within of expect_text', [{ do: 'expect_text', value: 'Go', within: 'css=section[' }]],
    ['expect_count', [{ do: 'expect_count', target: 'css=div[', value: '1' }]],
  ];
  for (const [name, steps] of cases) {
    const r = await timed(steps);
    has(`invalid selector: ${name} says the selector is invalid`, r.out, /^FAILED at step 1\/1/, /invalid selector/);
    lacks(`invalid selector: ${name} is not reported as "no element matches"`, r.out, 'No visible element matches', 'no container shows', 'count is');
    check(`invalid selector: ${name} fails at once, not after the timeout`, r.ms < 2500, `${r.ms}ms\n${r.out}`);
  }
  const r = await timed([{ do: 'click', target: "css=[data-x='a'], css=.b" }]);
  has('invalid selector: the parser\'s reason is given in a few words', r.out, /invalid selector "css=\[data-x='a'\], css=\.b": [^\n]{3,90}\n/);
  const within = await timed([{ do: 'click', target: 'Go', within: 'css=section[' }]);
  has('invalid selector: a bad within is named as the within', within.out, /invalid selector in within "css=section\["/);
  const none = await timed([{ do: 'expect_visible', target: 'css=.nothing', timeout: 800 }]);
  has('a valid selector that matches nothing still waits and says so', none.out, /^FAILED at step 1\/1/, 'No visible element matches "css=.nothing"');
  check('…after its timeout', none.ms >= 800, `${none.ms}ms`);
}

// ---------------------------------------------------------------- 3. text over a line break, a tab, non-breaking spaces
{
  await s.call('open', { url: `${base}/text` });
  out = await act([
    { do: 'expect_text', target: 'css=.cart', value: 'Shopping cart (1)' },
    { do: 'expect_text', value: 'Shopping cart (1)' },
    { do: 'expect_text', within: 'css=.box', value: 'Shopping cart (1)' },
    { do: 'expect_text', target: 'css=.price', value: 'Total: 10 EUR' },
    { do: 'expect_text', value: 'Total: 10 EUR' },
    { do: 'expect_text', target: 'css=.qty', value: 'Qty: 2' },
    { do: 'expect_text', target: 'css=.cart', value: 'Shopping  cart\n(1)' },
    { do: 'expect_text', target: 'css=.cart', value: '/cart \\(1\\)/' },
    { do: 'expect_text', target: 'css=.cart', value: '/^\\(1\\)$/m' },
  ], { keep_going: true });
  has('text: white space of any kind counts as one space, in all three forms of expect_text', out, /^PASSED 9\/9/);
  out = await act([{ do: 'expect_no_text', target: 'css=.cart', value: 'Shopping cart (1)', timeout: 500 }]);
  has('text: expect_no_text on a target finds the text over a line break (no false pass)', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', within: 'css=.box', value: 'Shopping cart (1)', timeout: 500 }]);
  has('text: expect_no_text within a container finds it too', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', target: 'css=.cart', value: '/^\\(1\\)$/m', timeout: 500 }]);
  has('text: a regex still sees the page\'s own lines (no false pass for a line anchor)', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', value: 'Shopping cart (2)', timeout: 300 }]);
  has('text: text that is not there still passes expect_no_text', out, /^PASSED 1\/1/);
}

// ---------------------------------------------------------------- 4. expect_value on something that is not a text field
{
  await s.call('open', { url: `${base}/value` });
  out = await act([
    { do: 'expect_value', target: 'Agree', value: 'checked' },
    { do: 'expect_value', target: 'Plan A', value: 'unchecked' },
    { do: 'expect_value', target: 'Dark mode', value: 'unchecked' },
    { do: 'click', target: 'Dark mode' },
    { do: 'expect_value', target: 'Dark mode', value: 'checked' },
    { do: 'expect_value', target: 'Night mode', value: 'checked' },
    { do: 'expect_value', target: 'css=#bar', value: '/^\\d+$/' },
    { do: 'expect_value', target: 'Upload', value: '100' },
    { do: 'expect_value', target: 'Download', value: '70' },
    { do: 'expect_value', target: 'Disk', value: '0.6' },
    { do: 'expect_value', target: 'Size', value: 'M' },
    { do: 'expect_value', target: 'Name', value: 'Ann' },
    { do: 'expect_value', target: 'Notes', value: 'Call back tomorrow' },
  ]);
  has('value: a checkbox, a radio, switches, a progress bar, progress, meter, select, a field and an editable element each give the value a person sees', out, /^PASSED 13\/13/);
  let r = await timed([{ do: 'expect_value', target: 'Agree', value: 'on' }]);
  has('value: a checkbox asked for another value says which two it has', r.out, /^FAILED at step 1\/1/, /"Agree" is a checkbox: its value is "checked" or "unchecked"/);
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'expect_value', target: 'Agree', value: 'unchecked', timeout: 600 }]);
  has('value: a checkbox in the other state fails with its state', r.out, /^FAILED at step 1\/1/, 'value is "checked", expected "unchecked"');
  r = await timed([{ do: 'expect_value', target: 'css=.total', value: '10' }]);
  has('value: an element that is no field says so and names expect_text', r.out, /^FAILED at step 1\/1/, 'is not a field and has no value', 'expect_text');
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
}

// ---------------------------------------------------------------- 5. a target found only by a loose match
{
  await s.call('open', { url: `${base}/loose` });
  out = await act([{ do: 'expect_visible', target: 'EN' }]);
  has('loose: an assertion says what it took when no exact match was found', out, /^PASSED 1\/1/, '✓ expect_visible "EN" → button "Open chat" (not an exact match)');
  out = await act([{ do: 'click', target: 'save' }, { do: 'expect_text', value: 'saved' }]);
  has('loose: so does an action (a name in another letter case)', out, /^PASSED 2\/2/, '✓ click "save" → button "Save" (not an exact match)');
  out = await act([{ do: 'fill', target: 'Email', value: 'a@example.test' }]);
  has('loose: and a field found by part of its label', out, /^PASSED 1\/1/, '✓ fill "Email" "a@example.test" → textbox "Email address" (not an exact match)');
  out = await act([{ do: 'click', target: 'Save' }, { do: 'expect_visible', target: 'Open chat' }]);
  lacks('loose: an exact match adds nothing to the line', out, '→', 'not an exact match');
}

// ---------------------------------------------------------------- 6. the right mouse button, and a value a step does not use
{
  await s.call('open', { url: `${base}/menu` });
  out = await act([{ do: 'rightclick', target: 'Row 3' }, { do: 'expect_text', value: 'menu for row' }]);
  has('rightclick: a page that handles it itself is said', out, /^PASSED 2\/2/, /✓ rightclick "Row 3" — the page handled it itself/);
  out = await act([{ do: 'rightclick', target: 'Plain text' }]);
  has('rightclick: a page that does not handle it: the browser\'s own menu', out, /^PASSED 1\/1/, /✓ rightclick "Plain text" — the page did not handle it: a person gets the browser's own menu/);
  out = await act([{ do: 'rightclick', target: 'Item' }, { do: 'expect_text', value: 'context seen' }]);
  has('rightclick: a page that only listens does not handle it either', out, /^PASSED 2\/2/, 'the page did not handle it');
  lacks('rightclick: and it is no left click', out, 'left click');
  out = await act([{ do: 'dialog', value: 'accept' }, { do: 'rightclick', target: 'Danger' }, { do: 'expect_text', value: 'deleted' }]);
  has('rightclick: a dialog it opens goes through the armed dialog step', out, /^PASSED 3\/3/, 'confirm "Delete row?" was accepted as armed');
  out = await act([{ do: 'rightclick', target: 'Moving item' }, { do: 'expect_text', value: 'moving menu' }]);
  has('rightclick: a moving control is right-clicked as it moves', out, /^PASSED 2\/2/, '↳ right-clicked while it was moving');

  let r = await timed([{ do: 'click', target: 'Item', value: 'right' }]);
  has('value: a click with value "right" is refused and names rightclick', r.out, /^FAILED at step 1\/1/, /✗ click "Item" "right" — [^\n]*rightclick/);
  lacks('value: …and nothing was clicked', r.out, 'left click');
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
  for (const [kind, target] of [['dblclick', 'Item'], ['rightclick', 'Row 3'], ['hover', 'Item'], ['check', 'Remember me'], ['uncheck', 'Remember me']]) {
    r = await timed([{ do: kind, target, value: 'yes' }]);
    has(`value: ${kind} with a value is refused`, r.out, /^FAILED at step 1\/1/, `"${kind}" takes no value`);
  }
  out = await act([{ do: 'check', target: 'Remember me', value: '' }, { do: 'expect_text', value: 'checked true' }]);
  has('value: an empty value is still accepted', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 7. goto to the page that is already open
{
  await s.call('open', { url: `${base}/spa#/` });
  out = await act([{ do: 'click', target: 'Apply filter' }, { do: 'expect_text', value: 'state filtered' }, { do: 'goto', value: `${base}/spa#/` }, { do: 'expect_text', value: 'state fresh' }]);
  has('goto: the open address with a # loads the page again', out, /^PASSED 4\/4/);
  out = await act([{ do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa#/cart` }, { do: 'expect_text', value: 'route #/cart state filtered' }]);
  has('goto: an address that differs only after the # stays in the page, and says so', out, /^PASSED 3\/3/, /✓ goto "[^"]+#\/cart" — [^\n]*not loaded again/);
  out = await act([{ do: 'goto', value: `${base}/spa` }, { do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa` }, { do: 'expect_text', value: 'route none state fresh' }]);
  has('goto: the open address without a # loads the page again, as before', out, /^PASSED 4\/4/);
  lacks('goto: a load says nothing more', out, 'not loaded again');
  await act([{ do: 'goto', value: `${base}/spa#/` }, { do: 'click', target: 'Apply filter' }]);
  out = await s.call('open', { url: `${base}/spa#/` });
  has('open: the open address with a # is loaded again too', out, 'state fresh');
}

// ---------------------------------------------------------------- 8. the description says the dialog values and the new step
{
  const { tools } = await s.c.listTools();
  const actTool = tools.find((t) => t.name === 'act');
  const step = actTool.inputSchema.properties.steps.items;
  check('description: rightclick is a step', step.properties.do.enum.includes('rightclick'), step.properties.do.enum.join(' '));
  has('description: the dialog values are described', step.properties.value.description, 'dialog: "accept", "dismiss" or "accept:<answer>"');
}

// ---------------------------------------------------------------- recorded, replayed and exported alike
{
  await s.call('open', { url: `${base}/spa#/` });
  await act([{ do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa#/` }, { do: 'expect_text', value: 'state fresh' },
    { do: 'goto', value: `${base}/spa#/cart` }, { do: 'expect_text', value: 'route #/cart' }]);
  out = await act([{ do: 'goto', value: `${base}/value` },
    { do: 'expect_value', target: 'Agree', value: 'checked' }, { do: 'expect_value', target: 'Plan A', value: 'unchecked' },
    { do: 'click', target: 'Dark mode' }, { do: 'expect_value', target: 'Dark mode', value: 'checked' },
    { do: 'expect_value', target: 'Upload', value: '100' }, { do: 'expect_value', target: 'Download', value: '70' },
    { do: 'expect_value', target: 'Disk', value: '0.6' }, { do: 'expect_value', target: 'Size', value: 'M' },
    { do: 'expect_value', target: 'Notes', value: 'Call back' },
    { do: 'expect_text', value: 'Shopping cart (1)' }, { do: 'expect_text', target: 'css=.cart', value: 'Shopping cart (1)' },
    { do: 'rightclick', target: 'Row 3' }, { do: 'expect_text', value: 'menu for row' }]);
  has('flow: the journey passes', out, /^PASSED 14\/14/);
  has('flow: saved', await s.call('flow', { action: 'save', name: 'truth' }), 'Saved');
  has('flow: a replay does the same', await s.call('flow', { action: 'run', name: 'truth' }), '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'truth' });
  has('export: a checked control is asserted as checked, an unchecked one as not checked', spec, '.toBeChecked();', '.not.toBeChecked();');
  has('export: a progress bar by its attribute, a progress or meter by its property', spec, "toHaveAttribute('aria-valuenow', \"100\")", "toHaveJSProperty('value', 70)", "toHaveJSProperty('value', 0.6)");
  has('export: a right-click is a click with the right button', spec, ".click({ button: 'right' })");
  has('export: an editable element that is no input is asserted by its text', spec, '.toHaveText(new RegExp("Call\\\\s*back"))');
  has('export: a goto to the open address with a # loads it again', spec, 'page.reload()');
  lacks('export: no step is left out', spec, 'fastqa:unsupported step');
  writeFileSync(path.join(s.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  const run = await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${s.dir}/playwright.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })
    .then((x) => ({ ok: true, text: x.stdout }), (e) => ({ ok: false, text: `${e.stdout}${e.stderr}` }));
  check('export: the exported spec passes against the same pages', run.ok, run.text);
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
