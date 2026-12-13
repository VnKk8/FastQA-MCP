// The run view's words (ui-view.ts): what a person reads in the MCP App, made from the result text the agent reads.
// No refs (e1) and no tool syntax: steps as sentences, page changes as before → after, the QA line in parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { humanResult, humanJournal, learnNames } from '../dist/ui-view.js';

const passed = [
  'PASSED 1/1 steps in 16ms',
  '✓ read "#evil" (9ms)',
  '  ↳ read /: "<img src=x onerror=\\"parent.pwned=1\\"> shown as text"',
  '--- changes ---',
  'url: http://127.0.0.1:65080/',
  '- e1 button "Go"',
  '+ e1 button "Done"',
  '+ e7 link "Checkout"',
  '- e3 button "Retry"',
  'QA: clean · 0 requests observed · no assertions · session time 4s',
].join('\n');

test('a passed batch: headline, steps as sentences, changes without refs, the QA line in parts', () => {
  const v = humanResult(passed, new Map());
  assert.equal(v.status, 'passed');
  assert.equal(v.headline, '1 step passed');
  assert.deepEqual(v.steps.map((s) => [s.ok, s.text]), [[true, 'Read "#evil"']]);
  assert.match(v.steps[0].notes[0], /^The page says: ".*shown as text"$/);
  assert.deepEqual(v.changes, ['Button "Go" is now "Done"', 'New link "Checkout"', 'Gone: button "Retry"']);
  assert.deepEqual(v.diff, [{ kind: 'changed', role: 'button', from: 'Go', to: 'Done' }, { kind: 'added', role: 'link', to: 'Checkout' }, { kind: 'removed', role: 'button', from: 'Retry' }]);
  assert.equal(v.page.url, 'http://127.0.0.1:65080/');
  assert.equal(v.qa.verdict, 'clean');
  assert.deepEqual(v.qa.parts, ['0 requests observed', 'no assertions', 'session time 4s']);
  assert.ok(!JSON.stringify(v).match(/\be\d+\b/), 'no ref anywhere');
});

test('a failed batch: the failed step with its reason in plain words, notes under the step they belong to', () => {
  const text = [
    'FAILED at step 3/3 after 2688ms',
    '✓ check "css=#card-hoodie .tc" (16ms)',
    '✓ click "Add Grey hoodie to cart" (29ms)',
    '  ↳ POST /api/cart/hoodie 500 312ms',
    '✗ expect_text "Added to cart: Grey hoodie" — text "Added to cart: Grey hoodie" not found. Nearest on the page: "Added to cart: Blue T-shirt" | "Grey hoodie"',
    'screenshot saved: C:\\tmp\\fail.jpg',
    '--- page now ---',
    'url: http://127.0.0.1:58491/account',
    'title: Account – DemoShop',
    'e4 button "Log out"',
    '… 17 lines as listed before',
    'QA: 1 finding · 3 requests observed · 0/1 assertions passed',
  ].join('\n');
  const v = humanResult(text, new Map());
  assert.equal(v.status, 'failed');
  assert.equal(v.headline, 'Failed at step 3 of 3');
  assert.deepEqual(v.steps.map((s) => [s.ok, s.text]), [[true, 'Ticked "css=#card-hoodie .tc"'], [true, 'Clicked "Add Grey hoodie to cart"'], [false, 'Checked that the page shows "Added to cart: Grey hoodie"']]);
  assert.deepEqual(v.steps[1].notes, ['POST /api/cart/hoodie 500 312ms']);
  assert.match(v.steps[2].reason, /not found\. Nearest on the page/);
  assert.equal(v.page.title, 'Account – DemoShop');
  assert.deepEqual(v.changes, [], 'a listing of the page now is not a change');
  assert.equal(v.qa.verdict, '1 finding');
});

test('a step on a ref reads with the name the agent was shown for it', () => {
  const names = new Map();
  learnNames('url: http://x/\ne5 button "Save"\ne6 textbox "Email" [required] type:email', names);
  const v = humanResult('PASSED 2/2 steps in 40ms\n✓ click "e5" (12ms)\n✓ fill "e6" "ana@example.com" (8ms)', names);
  assert.deepEqual(v.steps.map((s) => s.text), ['Clicked "Save" (button)', 'Filled "Email" (textbox) with "ana@example.com"']);
});

test('each kind of step has its own sentence', () => {
  const lines = [
    '✓ goto "http://x/a" (1ms)', '✓ press "Enter" (1ms)', '✓ select "Country" "France" (1ms)', '✓ uncheck "News" (1ms)',
    '✓ expect_no_text "Error" (1ms)', '✓ expect_url "/done" (1ms)', '✓ expect_value "Qty" "2" (1ms)', '✓ expect_visible "Basket" (1ms)',
    '✓ expect_count "row" "3" (1ms)', '✓ expect_request "POST /api/orders" "2xx" (1ms)', '✓ expect_no_errors (1ms)', '✓ wait "800" (1ms)',
  ];
  const v = humanResult(['PASSED 12/12 steps in 9ms', ...lines].join('\n'), new Map());
  assert.deepEqual(v.steps.map((s) => s.text), [
    'Opened http://x/a', 'Pressed Enter', 'Chose "France" in "Country"', 'Unticked "News"',
    'Checked that the page does not show "Error"', 'Checked that the address is "/done"', 'Checked that "Qty" holds "2"', 'Checked that "Basket" is visible',
    'Checked that there are 3 "row"', 'Checked that POST /api/orders answered 2xx', 'Checked that there were no errors', 'Waited 800 ms',
  ]);
});

test('a paused script: the checkpoint and its data; the hint meant for the agent is left out', () => {
  const text = [
    'PAUSED script R-1 at C-1 "rows counted" after 15ms: 0 actions, 1 read, 0 checks passed',
    'checkpoint data: {"rows":2}',
    'url: http://127.0.0.1:63983/',
    '↳ go on: act {run: {op: "resume", id: "R-1"}} (value: what qa.checkpoint returns) · stop: {op: "cancel"}',
    'QA: clean · 0 requests observed · no assertions · session time 0s',
  ].join('\n');
  const v = humanResult(text, new Map());
  assert.equal(v.status, 'paused');
  assert.equal(v.headline, 'Script paused at "rows counted"');
  assert.equal(v.checkpoint.data, '{"rows":2}');
  assert.ok(!JSON.stringify(v).includes('go on'), 'no agent hint');
  const done = humanResult('PASSED script R-1 in 161ms: 1 action, 0 reads, 1 check passed\nreturned: 2', new Map());
  assert.equal(done.headline, 'Script finished: 1 action, 1 check passed');
  assert.equal(done.returned, '2');
});

test('a run\'s journal reads as events in plain words', () => {
  const j = humanJournal([
    'run R-1 (completed) · events 1–6 of 6',
    '1 +0.0s run started (212 characters of script)',
    '2 +0.1s checkpoint paused at C-1 "rows counted": {"rows":2}',
    '3 +0.1s checkpoint resumed at C-1',
    '4 +0.2s action ✓ click page.getByRole("button", { "name": "Go" })',
    '5 +0.2s check ✓ expect(page.getByRole("button")).toHaveText("Done")',
    '6 +0.2s check ✗ expect(page.getByLabel("Qty")).not.toHaveValue("0")',
    '7 +0.3s run completed',
    'next: evidence {view: "run", run: "R-1", after: 7}',
  ].join('\n'));
  assert.equal(j.state, 'completed');
  assert.equal(j.cursor, 7);
  assert.deepEqual(j.events.map((e) => [e.seq, e.ok, e.text]), [
    [1, null, 'Script started'], [2, null, 'Paused at "rows counted"'], [3, null, 'Resumed'],
    [4, true, 'Clicked button "Go"'], [5, true, 'Checked that button shows "Done"'], [6, false, 'Checked that "Qty" does not hold "0"'], [7, null, 'Script finished'],
  ]);
});

test('roots: a working folder no project lives in (where a server asks the client for its roots)', async () => {
  const { outsideProject } = await import('../dist/dirs.js');
  // paths of the platform the test runs on: a Windows path is not an absolute path elsewhere
  if (process.platform === 'win32') {
    const H = String.raw`C:\Users\Ana`;
    const cases = [
      [H, true], [String.raw`C:\ `.trim(), true],
      [String.raw`C:\Users\Ana\AppData\Local\AnthropicClaude\app-1.2.3`, true],
      [String.raw`C:\Users\Ana\AppData\Local\npm-cache\_npx\abc\node_modules\fastqa-mcp`, true],
      [String.raw`C:\Windows\System32`, true],
      [String.raw`C:\Users\Ana\AppData\Local\Temp\scratch-app`, false],
      [String.raw`C:\Users\Ana\Desktop\shop`, false],
    ];
    for (const [p, want] of cases) assert.equal(outsideProject(p, H), want, p);
  } else {
    assert.equal(outsideProject('/home/ana', '/home/ana'), true);
    assert.equal(outsideProject('/home/ana/.npm/_npx/abc/node_modules/fastqa-mcp', '/home/ana'), true);
    assert.equal(outsideProject('/tmp/scratch-app', '/home/ana'), false);
    assert.equal(outsideProject('/Users/ana/Library/Application Support/Claude', '/Users/ana'), true);
    assert.equal(outsideProject('/home/ana/code/shop', '/home/ana'), false);
    assert.equal(outsideProject('/', '/home/ana'), true);
  }
});
