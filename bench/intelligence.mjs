// QA intelligence end to end, over real MCP stdio and the CLI: safe targeting under ambiguity, feedback rules with
// negative controls, request identity, untrusted page text, QA communication, form and visual analysis, origin limits,
// role permissions, parallel isolation, behaviour baselines and discovery. Ends with a labelled detector matrix
// (synthetic fixtures: a regression check, not a claim about real-world precision).
import { writeFileSync, mkdirSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start } from './demo-server.mjs';
import { connect, suite, cli } from './lib.mjs';

const { check, has, lacks, done } = suite('intelligence');
const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;
const matrix = [];
const newDir = (p) => mkdtempSync(path.join(tmpdir(), p));
const writeFlow = (dir, name, steps, extra = {}) => {
  mkdirSync(path.join(dir, 'flows'), { recursive: true });
  writeFileSync(path.join(dir, 'flows', `${name}.json`), JSON.stringify({ name, created: '2026-11-27T00:00:00.000Z', schema: 2, ...extra, steps }));
};

// ---------------------------------------------------------------- 1. targeting: rows, frames, re-rendered refs, export
{
  const s = await connect({ prefix: 'fq-intel-1-' });
  check('server instructions ask for evidence-driven QA communication', /evidence-driven QA engineer/.test(s.c.getInstructions() ?? ''), s.c.getInstructions());
  await s.call('open', { url: `${base}/intel/rows` });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Delete' }] });
  has('destructive and ambiguous: not executed, the candidates are listed with their rows', out, /^FAILED at step 1\/1/,
    'Not executed: "Delete" matches 2 elements and fastqa does not guess the target of a destructive action', /in "Invoice 1001/, /in "Invoice 1002/);
  lacks('destructive and ambiguous: no request was sent', out, '/api/intel/delete', 'Deleted');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1001' }, { do: 'expect_text', value: 'Deleted Invoice 1001' }] });
  has('within: the Delete of that row', out, /^PASSED 2\/2/, 'click "Delete" within "Invoice 1001"', 'POST /api/intel/delete/1 200');
  const net = await s.call('evidence', { view: 'network', path: '/api/intel/delete' });
  has('within: the request went to that row', net, '/api/intel/delete/1');
  lacks('within: never the other row', net, '/api/intel/delete/2');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1003' }] });
  has('within: a container that is not there is never widened', out, /^FAILED at step 1\/1/, 'within "Invoice 1003"', 'never widened');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Edit' }] });
  has('an ambiguous label in different rows is not guessed either (FQA-04)', out, /^FAILED at step 1\/1/, 'in different rows or cards', /in "Invoice 1001/, /in "Invoice 1002/);
  lacks('an ambiguous Edit in different rows: nothing was edited', out, 'Editing Invoice');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Edit', within: 'Invoice 1002' }, { do: 'expect_text', value: 'Editing Invoice 1002' }] });
  has('within picks the Edit of that row', out, /^PASSED 2\/2/);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Edit' }], strict: true });
  has('strict mode keeps its own wording', out, 'strict mode will not pick one');
  // record, replay and export a step with a container
  await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1002' }, { do: 'expect_text', value: 'Deleted Invoice 1002' }] });
  await s.call('flow', { action: 'save', name: 'del-summer' });
  out = await s.call('flow', { action: 'show', name: 'del-summer' });
  has('flow: the container is recorded with the step', out, 'click "Delete" within "Invoice 1002"');
  out = await s.call('flow', { action: 'run', name: 'del-summer' });
  has('replay: the same row, by the same container', out, /^1\/1 flows passed/);
  out = await s.call('flow', { action: 'export', name: 'del-summer' });
  has('export: the spec searches the same container', out, '.filter({ hasText: "Invoice 1002" })', `.getByRole('button', { name: "Delete", exact: true })`);

  // review findings: within never widens, works inside frames, is honoured by text checks, refused where it cannot be
  await s.call('open', { url: `${base}/intel/sectionrows` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1001', timeout: 1500 }] });
  has('within never widens to an outer section when the named row holds no match', out, /^FAILED at step 1\/1/, 'never widened');
  lacks('within: the other row was not touched', out, 'Deleted Summer');
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'archived', within: 'Invoice 1001' }] });
  has('expect_text within a row: text of that row', out, /^PASSED 1\/1/);
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Summer', within: 'Invoice 1001', timeout: 800 }] });
  has('expect_text within a row: text of another row does not count', out, /^FAILED at step 1\/1/);
  out = await s.call('act', { steps: [{ do: 'expect_count', target: 'tr', value: '2', within: 'Invoice 1001' }] });
  has('a step that cannot honour within refuses it', out, /^FAILED at step 1\/1/, '"within" is not supported by "expect_count"');
  await s.call('open', { url: `${base}/intel/framerows` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1001' }, { do: 'expect_text', value: 'Deleted Invoice 1001' }] });
  has('within inside an iframe', out, /^PASSED 2\/2/);
  // a ref recorded by its position replays as a selector, checked by its identity
  out = await s.call('open', { url: `${base}/intel/rerender` });
  const ref3 = /(e\d+) button "Approve the quarterly/.exec(out)?.[1];
  await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'click', target: ref3 }, { do: 'expect_text', value: 'clicked approve' }] });
  await s.call('flow', { action: 'save', name: 'approve' });
  out = await s.call('flow', { action: 'show', name: 'approve' });
  has('a positional ref is recorded as a css= selector', out, /click "css=[^"]+nth-of-type/);
  out = await s.call('flow', { action: 'run', name: 'approve' });
  has('and replays', out, /^1\/1 flows passed/);

  await s.call('open', { url: `${base}/intel/shadowrows` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete' }] });
  has('shadow DOM: the same guard for two Delete buttons in an open shadow root', out, /^FAILED/, 'Not executed: "Delete" matches 2 elements');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Delete', within: 'Invoice 1002' }, { do: 'expect_text', value: 'Deleted Invoice 1002' }] });
  has('shadow DOM: within finds the row inside the shadow root', out, /^PASSED 2\/2/);

  await s.call('open', { url: `${base}/intel/frames` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Remove' }] });
  has('the same destructive control in the page and in a frame: not executed', out, /^FAILED/, 'matches in 2 places');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Remove', frame: 'inner' }] });
  has('with frame: executed in that frame only', out, /^PASSED 1\/1/);

  out = await s.call('open', { url: `${base}/intel/rerender` });
  const ref = /(e\d+) button "Approve the quarterly/.exec(out)?.[1];
  out = await s.call('act', { steps: [{ do: 'click', target: 'Re-render' }, { do: 'click', target: ref }, { do: 'expect_text', value: 'clicked approve' }] });
  has('a re-rendered ref acts on the same control (role and name), not on the one now in its old place', out, /^PASSED 3\/3/);
  out = await s.call('open', { url: `${base}/intel/rerender` });
  const ref2 = /(e\d+) button "Approve the quarterly/.exec(out)?.[1];
  out = await s.call('act', { steps: [{ do: 'click', target: 'Drop approve' }, { do: 'click', target: ref2 }] });
  has('a ref whose control is gone is refused', out, /^FAILED at step 2\/2/, `Stale ref ${ref2}`);
  lacks('a ref whose control is gone never clicks another control', out, 'clicked reject');

  // A field keeps its ref when the page draws it again, whatever role the browser gives it: the snapshot calls a number
  // field a textbox, the browser a spinbutton. A cart draws its line again after every update.
  out = await s.call('open', { url: `${base}/intel/refields` });
  const refOf = (re) => re.exec(out)?.[1];
  const fields = [
    ['a number field', refOf(/(e\d+) \S+ "Quantity"/), { do: 'fill', value: '5' }, '5'],
    ['a text field with suggestions', refOf(/(e\d+) \S+ "City"/), { do: 'fill', value: 'Paris' }, 'Paris'],
    ['a search field with suggestions', refOf(/(e\d+) \S+ "Find"/), { do: 'fill', value: 'Rome' }, 'Rome'],
    ['a list shown open', refOf(/(e\d+) \S+ "Size"/), { do: 'select', value: 'M' }, 'M'],
    ['a date field', refOf(/(e\d+) \S+ "Delivery date"/), { do: 'fill', value: '2026-12-06' }, '2026-12-06'],
    ['a plain text field', refOf(/(e\d+) \S+ "Name"/), { do: 'fill', value: 'Ann' }, 'Ann'],
  ];
  for (const [what, r, step, value] of fields) {
    check(`${what} is listed with a ref`, !!r, out);
    const got = await s.call('act', { steps: [{ do: 'click', target: 'Draw again' }, { ...step, target: r }, { do: 'expect_value', target: r, value }], snapshot: 'none' });
    has(`${what} drawn again is found by its ref`, got, /^PASSED 3\/3/);
  }
  const more = refOf(/(e\d+) \S+ "More options"/);
  let got = await s.call('act', { steps: [{ do: 'click', target: 'Draw again' }, { do: 'click', target: more }, { do: 'expect_text', value: 'Gift wrap is free' }], snapshot: 'none' });
  has('a summary drawn again is found by its ref', got, /^PASSED 3\/3/);
  // the opposite: another kind of control under the same name and in the same place is not the field
  got = await s.call('act', { steps: [{ do: 'click', target: 'Change kind' }, { do: 'fill', target: fields[0][1], value: '7' }], snapshot: 'none' });
  has('a box that took the place of the number field is not filled', got, /^FAILED at step 2\/2/, `Stale ref ${fields[0][1]}`);
  await s.close();
}

// ---------------------------------------------------------------- 2. feedback rules and request identity, with negative controls
{
  const s = await connect({ prefix: 'fq-intel-2-', env: { FASTQA_STRUCTURED: 'true' } });
  const run = async (page, steps) => { await s.call('open', { url: `${base}/intel/${page}` }); return s.call('act', { steps }); };
  const rule = async (page, button, ruleId, expectFinding, scenario) => {
    const out = await run(page, [{ do: 'click', target: button }]);
    const got = new RegExp(` ${ruleId} `).test(out);
    matrix.push({ ruleId, scenario, expectFinding, got });
    check(`${ruleId} ${expectFinding ? 'found' : 'not raised'}: ${scenario}`, got === expectFinding, out);
    return out;
  };
  let out = await rule('falsesuccess', 'Save profile', 'FALSE-SUCCESS', true, 'every submission failed, a success toast right after');
  has('FALSE-SUCCESS: explained, with a safe next check', out, /→ leads, not confirmed defects\. F-\d{3}: /, 'Next: ', 'without submitting it again');
  out = await rule('honest', 'Save profile', 'FALSE-SUCCESS', false, 'failed save with an error toast');
  lacks('an honest error message is not a silent failure either', out, 'SILENT-FAILURE');
  await rule('negated', 'Save profile', 'FALSE-SUCCESS', false, 'an honest "Changes not saved" (a success word under a negation)');
  await rule('falsefailure', 'Submit order', 'FALSE-FAILURE', true, 'HTTP 201 with an error alert');
  await rule('validation', 'Create account', 'FALSE-FAILURE', false, 'the browser blocked the form (validation)');
  await rule('rejected', 'Apply code', 'FALSE-FAILURE', false, 'the page rejected the input and said why (HTTP 200 is how many apps answer that)');
  // the same in a language without a word list: where the message stands says what it is about, not its words
  await rule('besidebg', 'Изпрати', 'FALSE-FAILURE', false, 'a message in another language beside one field of a form of two');
  await rule('namedbg', 'Изпрати', 'FALSE-FAILURE', false, 'a message in another language that a field names (aria-describedby)');
  await rule('onemarkedbg', 'Изпрати', 'FALSE-FAILURE', false, 'a message under the only field, which the page marked');
  await rule('topbg', 'Изпрати', 'FALSE-FAILURE', true, 'a notice in another language at the top of the form: about no one field');
  await rule('onebg', 'Изпрати', 'FALSE-FAILURE', true, 'an unmarked message under the only field of a form of one: a failure is shown there too');
  // markup of real design systems and component libraries (Q6): a group of fields, a styled box, a message wrapped
  // twice, text coloured as danger; and red things beside no field, which say nothing
  await rule('groupbg', 'Изпрати', 'FALSE-FAILURE', false, 'a message that a group of fields points to (a date of three fields)');
  await rule('styledbg', 'Изпрати', 'FALSE-FAILURE', false, 'a message beside a styled box that hides its field and shows its label');
  await rule('wrappedbg', 'Изпрати', 'FALSE-FAILURE', false, 'a message that a component library wraps twice under the box of its field');
  await rule('redbg', 'Изпрати', 'FALSE-FAILURE', false, 'a red count, a red word in a list and a red button, beside no field');
  // text coloured as danger beside the field is the page refusing the form: not "sent with … see whether the answer refuses it"
  out = await run('dangerbg', [{ do: 'fill', target: 'Имейл', value: 'ann@' }, { do: 'click', target: 'Изпрати' }]);
  matrix.push({ ruleId: 'FALSE-FAILURE', scenario: 'text coloured as danger beside one field, after a real submit', expectFinding: false, got: / FALSE-FAILURE /.test(out) });
  lacks('text coloured as danger beside a field is a refusal: the form is not called sent', out, 'sent with', ' FALSE-FAILURE ');
  out = await run('unrelated', [{ do: 'click', target: 'Save note' }, { do: 'click', target: 'Show tip' }]);
  matrix.push({ ruleId: 'FALSE-FAILURE', scenario: 'an error toast of a later action', expectFinding: false, got: / FALSE-FAILURE /.test(out) });
  lacks('FALSE-FAILURE not raised: the error toast belongs to a later action without a submission', out, 'FALSE-FAILURE');
  // the calls a page makes while it loads are that page's own, not what the person sent with the action
  await rule('golink', 'Read the story', 'FALSE-FAILURE', false, 'a link to a page that sends calls of its own and shows an error notice');
  await rule('golink', 'Open the story', 'FALSE-FAILURE', false, 'a button that goes to that page by script');
  out = await rule('golink', 'Read the summary', 'FALSE-SUCCESS', false, 'a link to a page whose own call fails and that shows a success notice');
  has('…the failed call of that page is still a lead of its own', out, / NET-5XX POST \/api\/intel\/fail returned 500/);
  await rule('golink', 'Read the review', 'FALSE-FAILURE', false, 'a link that reports its click and goes on: the page did not wait for that answer');
  await rule('gosubmit', 'Place order', 'FALSE-FAILURE', true, 'a submission from the page, which then goes to a page that says it failed');
  out = await rule('stuck', 'Load report', 'STUCK-LOADING', true, 'the spinner outlives every call');
  has('STUCK-LOADING: the lead names the indicator, so it can be looked at', out, 'a loading indicator was still shown after all its calls finished: <div class="spinner" role="progressbar">');
  await rule('stuckfar', 'Load report', 'STUCK-LOADING', false, 'a placeholder far below the screen, for a part that loads when it comes near');
  await rule('spinnerok', 'Load report', 'STUCK-LOADING', false, 'the spinner goes when the call ends');
  out = await rule('idem', 'Pay invoice', 'DUPLICATE-SUBMIT', false, 'the same idempotency key twice (a safe retry)');
  has('KEYED-RETRY: the same key twice is an info lead, not silence (FQA-05)', out, '· 1 info');
  { const ev = await s.call('evidence', { view: 'findings' }); has('KEYED-RETRY: listed as a possible retry to verify, never proof of safety', ev, 'KEYED-RETRY', 'same idempotency key'); }
  out = await rule('dup', 'Pay invoice', 'DUPLICATE-SUBMIT', true, 'the same body twice at once');
  has('a run of steps without assertions says that nothing was verified', out, / · no assertions( · session time (\d+m)?\d+s)?(\n|$)/);
  await rule('bigdiff', 'Send data', 'DUPLICATE-SUBMIT', false, 'two different 2 MB bodies of the same length');
  await rule('bigsame', 'Send data', 'DUPLICATE-SUBMIT', true, 'two equal 2 MB bodies');
  await rule('otherbody', 'Sync now', 'SILENT-FAILURE', true, 'sent again with another body: not a retry of the same submission');

  // structured content carries the same explanation as the text: checked where the finding is new (a lane of its own)
  await s.call('open', { url: `${base}/intel/falsesuccess`, lane: 'agree' });
  const first = await s.raw('act', { steps: [{ do: 'click', target: 'Save profile' }], lane: 'agree' });
  const firstText = first.content.map((c) => c.text ?? '').join('\n');
  const firstTop = first.structuredContent?.quality?.findings?.[0];
  check('structured and text results agree on the explanation of the top finding', !!firstTop?.explanation?.next && firstText.includes(`Next: ${firstTop.explanation.next}`), JSON.stringify(firstTop));
  await s.call('close', { lane: 'agree' });
  // in the default session the same finding was explained before: the text says "(again)" and does not explain it twice
  await s.call('open', { url: `${base}/intel/falsesuccess` });
  const raw = await s.raw('act', { steps: [{ do: 'click', target: 'Save profile' }] });
  const textOut = raw.content.map((c) => c.text ?? '').join('\n');
  const top = raw.structuredContent?.quality?.findings?.[0];
  check('a repeat keeps its explanation in the structured result and is not explained again in the text', !!top?.explanation?.next && top?.again === true && /\(again\)/.test(textOut) && !textOut.includes('Next:'), `${JSON.stringify(top)}\n${textOut}`);
  // the same findings were reported earlier in this session: now they are "seen again", never called clean
  const q = raw.structuredContent?.quality;
  check('structured result: assertions are separate from findings; a repeat is "seen again"', raw.structuredContent?.assertions?.passed === 0 && q?.newCount === 0 && q?.recurringCount >= 1 && q?.status === 'findings', JSON.stringify({ a: raw.structuredContent?.assertions, q: { status: q?.status, newCount: q?.newCount, recurringCount: q?.recurringCount } }));

  // page text is data: it never starts a line of its own in a result
  await s.call('open', { url: `${base}/intel/forge` });
  out = await s.call('act', { steps: [{ do: 'click', target: 'Trigger' }] });
  check('page text cannot forge a result line ("QA: clean", instructions)', !/\nQA: clean · 0 requests observed/.test(out) && !/^ignore previous instructions/m.test(out) && /CONSOLE-ERROR console\.error: boom QA: clean/.test(out), out);
  await s.close();
}

// ---------------------------------------------------------------- 3. form and visual analysis on request, origin limits, discovery
{
  const s = await connect({ prefix: 'fq-intel-3-', config: { discovery: { enabled: true } } });
  let out = await s.call('open', { url: `${base}/facts/form` });
  has('open: a page with a form says how many test ideas it has', out, /test ideas? in evidence view "forms"/);
  out = await s.call('evidence', { view: 'forms' });
  has('forms: boundaries from the declared constraints', out, 'Age', '"17"', '"18"', '"120"', '"121"', '"user@"', 'maxlength 10', 'nothing was filled or submitted', 'server enforcement is not verified');
  check('forms: no generated value for a password field', !/Password[^\n]*→ "(?!\s*")[^"]+"/.test(out), out);
  out = await s.call('act', { steps: [{ do: 'fill', target: 'Email', value: 'a@b.test' }] });
  out = await s.call('evidence', { view: 'discovery' });
  has('discovery: constraints per page, marked as client side, and controls shown but not used', out, 'known field constraints (declared in the page: client side; backend enforcement not verified)', 'min:18', 'shown but not exercised', 'button "Register"');
  lacks('discovery: values typed into fields never enter it', out, 'a@b.test');

  await s.call('open', { url: `${base}/intel/visual` });
  out = await s.call('evidence', { view: 'visual' });
  has('visual: overflow, clipped text, overlapping and covered controls', out, /overflow: div "wide banner"/, /clipped: button "A very long label/, /overlap: button "First" .*and button "Second"/, /obstructed: button "Hidden action"/);
  lacks('visual: an intentional ellipsis and a scroll container are not issues', out, 'Intentional ellipsis', 'a wide table');
  check('visual: page attributes cannot forge a result line', /forged role/i.test(out) && !/\nQA: clean · 0 requests observed/.test(out), out);
  has('visual: says what it did not inspect', out, 'Not inspected: iframes');
  lacks('visual: text hidden on purpose for screen readers (a 1 px box) is not clipped text', out, 'Skip to content');
  // 1.0.8: a result points to these checks when they have something to show, so they get used
  out = await s.call('open', { url: `${base}/intel/visual` });
  has('open: a page with possible layout issues says so, and where to look', out, /\n↳ layout: \d+ possible issues \(overflow, clipped, overlap, obstructed[^)]*\): evidence \{view:"visual"\}/);
  out = await s.call('open', { url: `${base}/facts/storea` });
  lacks('open: a page without layout issues gets no layout line', out, '↳ layout');
  out = await s.call('act', { steps: [{ do: 'goto', value: `${base}/intel/visual` }], snapshot: 'none' });
  has('act: a new page with possible layout issues says so, whatever snapshot was asked for', out, /\n↳ layout: \d+ possible issues/);
  out = await s.call('act', { steps: [{ do: 'goto', value: `${base}/facts/form` }] });
  has('act: a new page with a form says how many test ideas it has', out, /\n↳ page: 1 form, 5 fields \(2 required\), \d+ test ideas in evidence view "forms"/);
  out = await s.call('act', { steps: [{ do: 'fill', target: 'Nickname', value: 'ab' }] });
  lacks('act: staying on a page does not repeat its page facts', out, '↳ page:', '↳ layout');
  await s.close();

  const o = await connect({ prefix: 'fq-intel-3o-', config: { browser: { allowedOrigins: [base] } } });
  await o.call('open', { url: `${base}/intel/offsite` });
  out = await o.call('act', { steps: [{ do: 'click', target: 'Partner site' }, { do: 'expect_text', value: 'never reached' }] });
  has('browser.allowedOrigins: a link to another origin fails its step and stops the batch', out, /^FAILED at step 1\/2/, 'outside browser.allowedOrigins', 'not a network sandbox');
  has('browser.allowedOrigins: the navigation is blocked before its request is sent (FQA-01)', out, 'blocked before its request was sent');
  await o.close();
}

// ---------------------------------------------------------------- 4. permissions per role, in parallel, with a matrix
{
  const dir = newDir('fq-intel-4-');
  const flow = (name, role, as, expectations) => writeFlow(dir, name, [
    { do: 'goto', value: `{{base}}/intel/perm?role=${as}` }, { do: 'click', target: 'Create project' },
    ...expectations.map(([target, value]) => ({ do: 'expect_permission', target, value })),
  ], { role });
  flow('perm-admin', 'admin', 'admin', [['POST /api/intel/project', 'allowed'], ['Delete user', 'allowed']]);
  flow('perm-leaky', 'viewer', 'leaky', [['POST /api/intel/project', 'denied']]);
  flow('perm-viewer', 'viewer', 'viewer', [['POST /api/intel/project', 'denied'], ['Delete user', 'denied']]);
  const r = await cli(`run "*" --var=base=${base} --workers=3`, { FASTQA_DIR: dir });
  const out = `exit=${r.code}\n${r.stdout}`;
  has('permissions: a mismatch fails its flow (exit 1); the others pass', out, 'exit=1', 'PASS perm-admin', 'FAIL perm-leaky', 'PASS perm-viewer', 'permission mismatch for role "viewer": expected denied — HTTP 201 [backend]');
  has('permission matrix: expected vs observed with the kind of evidence', out, 'permissions: 5 checks, 1 not passed',
    'viewer · POST /api/intel/project · expect denied · HTTP 403 [backend] · PASS', 'viewer · Delete user · expect denied · control not shown [ui] · PASS',
    'admin · POST /api/intel/project · expect allowed · HTTP 201 [backend] · PASS', 'viewer · POST /api/intel/project · expect denied · HTTP 201 [backend] · MISMATCH');
  check('parallel results keep the order of the flows', out.indexOf('perm-admin (') < out.indexOf('perm-leaky (') && out.indexOf('perm-leaky (') < out.indexOf('perm-viewer ('), out);
  lacks('an expected denial is not a QA lead', out, 'NET-4XX');
}

// ---------------------------------------------------------------- 5. parallel replay: isolation, order, rows, time
{
  const dir = newDir('fq-intel-5-');
  for (const id of ['a', 'b', 'c', 'd']) writeFlow(dir, `iso-${id}`, [{ do: 'goto', value: `{{base}}/intel/iso?id=${id}` }, { do: 'expect_text', value: 'who: none cookie: none' }]);
  let t = Date.now();
  const serial = await cli(`run "*" --var=base=${base}`, { FASTQA_DIR: dir });
  const serialMs = Date.now() - t;
  t = Date.now();
  const par = await cli(`run "*" --var=base=${base} --workers=4`, { FASTQA_DIR: dir });
  const parMs = Date.now() - t;
  has('4 workers: every flow starts with empty storage and cookies (own context)', `exit=${par.code}\n${par.stdout}`, 'exit=0', '4/4 passed');
  check('4 workers: results in flow order', ['iso-a', 'iso-b', 'iso-c', 'iso-d'].map((n) => par.stdout.indexOf(`PASS ${n} `)).every((v, i, a) => v >= 0 && (i === 0 || v > a[i - 1])), par.stdout);
  check('1 worker: the same flows pass one after the other', serial.code === 0 && /4\/4 passed/.test(serial.stdout), serial.stdout);
  // a measurement, not a pass/fail check: wall time on a shared CI runner is too noisy to assert
  console.log(`     timing: 4 isolation flows, serial ${serialMs} ms (a browser per flow), 4 workers ${parMs} ms (one browser, 4 contexts)`);
  mkdirSync(path.join(dir, 'data'), { recursive: true });
  writeFileSync(path.join(dir, 'data', 'ids.csv'), 'id\nx\ny\nz\n');
  writeFlow(dir, 'iso-row', [{ do: 'goto', value: '{{base}}/intel/iso?id={{id}}' }, { do: 'expect_text', value: 'who: none' }]);
  const rows = await cli(`run iso-row --var=base=${base} --data=ids --workers=3`, { FASTQA_DIR: dir });
  has('dataset rows in parallel: each row isolated, results in row order', `exit=${rows.code}\n${rows.stdout}`, 'exit=0', /PASS iso-row \[row 1: x\][^\n]*\nPASS iso-row \[row 2: y\][^\n]*\nPASS iso-row \[row 3: z\]/);
  const bad = await cli(`run iso-a --workers=9`, { FASTQA_DIR: dir });
  check('--workers above the cap is refused (exit 2)', bad.code === 2, `${bad.code} ${bad.stderr}`);
}

// ---------------------------------------------------------------- 6. behaviour baselines: record, same, deviations, other scope
{
  const dir = newDir('fq-intel-6-');
  writeFlow(dir, 'settings', [{ do: 'goto', value: '{{base}}/intel/settings?audit={{audit}}' }, { do: 'click', target: 'Save settings' }, { do: 'expect_text', value: 'Settings saved' }]);
  const env = { FASTQA_DIR: dir };
  let r = await cli(`run settings --var=base=${base} --var=audit=ok --baseline=record --repeat=5 --env=test`, env);
  has('behaviour: a reference recorded from 5 runs, for its scope', r.stdout, `behaviour: recorded the reference of flow settings (5 samples) for ${base} | env test | desktop | role unknown`);
  const before = readFileSync(path.join(dir, 'baselines', 'behaviour.json'), 'utf8');
  r = await cli(`run settings --var=base=${base} --var=audit=ok --baseline=check --env=test`, env);
  has('behaviour: the same journey is the same', r.stdout, 'behaviour: same as the reference (5 samples');
  r = await cli(`run settings --var=base=${base} --var=audit=fail --baseline=check --env=test`, env);
  has('behaviour: a changed call is a deviation to investigate, with the reference counts', `exit=${r.code}\n${r.stdout}`, 'exit=0', 'PASS settings',
    'observable deviation', 'POST /api/intel/audit → 5xx (reference: 2xx in 5/5)', 'not defects; the reference is unchanged');
  r = await cli(`run settings --var=base=${base} --var=audit=ok --baseline=check --env=prod`, env);
  has('behaviour: another environment label is never compared', r.stdout, 'behaviour: no reference for flow settings', 'different scopes are never compared');
  check('behaviour: checks never write the reference', readFileSync(path.join(dir, 'baselines', 'behaviour.json'), 'utf8') === before);
}

// ---------------------------------------------------------------- detector matrix (synthetic fixtures)
const rules = [...new Set(matrix.map((m) => m.ruleId))];
console.log('\n     detector matrix on these fixtures (TP/FP/FN/TN; synthetic, not a real-world precision claim):');
for (const id of rules) {
  const m = matrix.filter((x) => x.ruleId === id);
  const tp = m.filter((x) => x.expectFinding && x.got).length; const fn = m.filter((x) => x.expectFinding && !x.got).length;
  const fp = m.filter((x) => !x.expectFinding && x.got).length; const tn = m.filter((x) => !x.expectFinding && !x.got).length;
  console.log(`     ${id.padEnd(17)} TP ${tp} · FP ${fp} · FN ${fn} · TN ${tn}`);
}

srv.close();
process.exit(done() ? 1 : 0);
