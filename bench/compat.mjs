// Backward compatibility with the previous release (1.0.7): tool schemas, response formats, flow files, CLI exit codes
// and reports. The same call script that produced bench/fixtures/legacy/responses-1.0.7.txt (recorded from the published 1.0.7
// build, see capture-baseline.mjs) runs against the current build. Everything must be byte for byte what 1.0.7
// printed, except what this release changed on purpose, which is listed where the comparison is made.
import { readFileSync, mkdirSync, copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runContractScript, slashes } from './capture-baseline.mjs';
import { start } from './demo-server.mjs';
import { connect, suite, cli } from './lib.mjs';

const { check, has, done } = suite('compat');
const legacyTools = JSON.parse(readFileSync('bench/fixtures/legacy/tools-1.0.7.json', 'utf8'));
// the session id is random; the data directory and the screenshot name change with every run
const stable = (s) => s.replace(/session S-\w+/g, 'session S-N').replace(/legacy-shop-[\w-]+\.jpg/g, 'legacy-shop-N.jpg');
const baseline = stable(slashes(readFileSync('bench/fixtures/legacy/responses-1.0.7.txt', 'utf8').replace(/\r\n/g, '\n')));

// ---- 1. the 1.0.7 script, output compared section by section
// What 1.0.8 changed on purpose is taken out of the comparison, and nothing else:
//  - an act result's QA line ends with the session clock (" · session time 12s")
//  - new fact lines: "↳ text …" (what the page says after the batch) and "↳ layout …" (possible layout issues); act
//    gives the "↳ page: …" line of a page it arrived at, as open always did
//  - a new page folds the lines listed earlier in the session into one line: FASTQA_FOLD=off prints the 1.0.7 listing
//  - the first clean QA line of a session says what clean covers: "QA: clean (no failed request …) · …" (1.0.12);
//    since 1.0.13 also what it does not: "…; whether the content is right is not checked"
//  - 1.0.12: a failed expect_text on the whole page names the nearest lines of the page ("Nearest on the page: …") in
//    place of the start of its text ("Visible text starts: …"); on both sides the line is compared up to "not found."
//  - 1.0.13: the "↳ page: …" line names up to three of its test ideas with their values (", e.g. …"); compared without them
//  - 1.2.0: a failed check's id and count ("↳ C-1 · failed 1 of 1 time …", "↳ C-1 passed this time …"), the marks
//    since the last result, and close's line of what failed and how much of it is marked ("review: …")
const now = await runContractScript({ FASTQA_FOLD: 'off' });
const EXAMPLES = /^(↳ page: .* test ideas? in evidence view "forms"), e\.g\. .*$/;
const ADDED = /^\s*↳ (text|layout) |^↳ C-\d+ (·|passed this time)|^↳ marked since the last result: |^review: \d+ failed checks?, /;
const CLOCK = /^(QA: .*) · session time (\d+m)?\d+s$/;
const COVERS = /^QA: clean \(no failed request to the site, no JS or console error; whether the content is right is not checked\) · /;
const NEAR = / not found\. (?:Visible text starts|Nearest on the page): .*$/gm;
const strip = (s) => stable(s).split('\n').filter((l) => !ADDED.test(l)).map((l) => l.replace(CLOCK, '$1').replace(COVERS, 'QA: clean · ').replace(EXAMPLES, '$1')).join('\n').replace(NEAR, ' not found. …');
const sections = (s) => new Map(s.split(/^### /m).filter(Boolean).map((b) => { const i = b.indexOf('\n'); return [b.slice(0, i), b.slice(i + 1).trimEnd()]; }));
const want = sections(baseline.replace(NEAR, ' not found. …')); const got = sections(strip(now.responses));
for (const [key, body] of got) if (key.startsWith('act ')) got.set(key, body.split('\n').filter((l) => !/^↳ page: /.test(l)).join('\n'));
check('same sections as the 1.0.7 script', [...want.keys()].join('|') === [...got.keys()].join('|'), `${[...want.keys()].join('\n')}\n--- vs ---\n${[...got.keys()].join('\n')}`);
for (const [key, expected] of want) {
  const actual = got.get(key) ?? '(missing)';
  const title = `identical to 1.0.7 apart from what 1.0.8 adds: ${key.length > 70 ? key.slice(0, 70) + '…' : key}`;
  if (key.startsWith('cli --version')) { has(title, actual, 'exit=0', /\d+\.\d+\.\d+/); continue; }
  check(title, actual === expected, `--- 1.0.7 ---\n${expected}\n--- now ---\n${actual}`);
}

// ---- 2. tool schemas: same eight tools; every 1.0.7 input still accepted with the same type; nothing new is required
const tools = now.tools;
// Changed on purpose: open no longer calls FastQA "the QA browser" (1.0.11); FastQA is QA for the agent, not a browser.
const REWORDED = { open: (d) => d.replace('in the QA browser', 'in a browser') };
check('the same eight tools in the same order', tools.map((t) => t.name).join(',') === legacyTools.map((t) => t.name).join(','), tools.map((t) => t.name).join(','));
for (const old of legacyTools) {
  const cur = tools.find((t) => t.name === old.name);
  const oldProps = old.inputSchema.properties ?? {}; const curProps = cur?.inputSchema.properties ?? {};
  // "Still accepted with the same type": everything 1.0.7 declared is declared the same way now. Three things may differ,
  // because none of them rejects an input that 1.0.7 accepted: descriptions, more allowed values in an enum (a new step
  // kind), and more optional properties of an object.
  const same = (a, b, key) => {
    if (key === 'description') return true;
    if (key === 'additionalProperties' && a === false && b === undefined) return true;
    if (a && typeof a === 'object' && b && typeof b === 'object' && !Array.isArray(a)) {
      const { propertyNames, ...rest } = b;
      if (propertyNames && !('propertyNames' in a) && JSON.stringify(propertyNames) === '{"type":"string"}') b = rest;
      if (a.additionalProperties === false && !('additionalProperties' in b)) { const { additionalProperties, ...ra } = a; a = ra; }
    }
    if (key === 'enum') return Array.isArray(a) && Array.isArray(b) && a.every((v) => b.includes(v));
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
    if (a && typeof a === 'object') return !!b && typeof b === 'object' && Object.keys(a).every((k) => same(a[k], b[k], k)) && Object.keys(b).every((k) => k in a || k === 'description' || key === 'properties');
    return a === b;
  };
  const changed = Object.keys(oldProps).filter((k) => !curProps[k] || !same(oldProps[k], curProps[k]));
  check(`${old.name}: every 1.0.7 parameter keeps its name and type`, changed.length === 0, `changed or removed: ${changed.join(', ')}`);
  // a parameter that was required may become optional (act steps, with resume): an old call stays valid; a new required one would not
  check(`${old.name}: no new required parameter`, (cur?.inputSchema.required ?? []).every((k) => (old.inputSchema.required ?? []).includes(k)), JSON.stringify(cur?.inputSchema.required));
  check(`${old.name}: the 1.0.7 description is still the start of the description`, (cur?.description ?? '').startsWith((REWORDED[old.name] ?? String)(old.description).slice(0, 60)), cur?.description);
}

// ---- 3. flow files saved by 0.3.2 and by 1.0.7 replay unchanged (MCP and CLI), with the 0.3.2 report files
const srv = await start();
const base = `http://127.0.0.1:${srv.address().port}`;
const dir = mkdtempSync(path.join(tmpdir(), 'fq-compat-'));
mkdirSync(path.join(dir, 'flows'), { recursive: true });
copyFileSync('bench/fixtures/legacy/flows/legacy-shop.json', path.join(dir, 'flows', 'legacy-shop.json'));
copyFileSync('bench/fixtures/legacy/flows/legacy-shop-1.0.7.json', path.join(dir, 'flows', 'shop-107.json'));
const s = await connect({ dir });
let out = await s.call('flow', { action: 'run', name: 'legacy-shop', vars: { base } });
has('0.3.2 flow file replays through MCP', out, /^1\/1 flows passed\nPASS legacy-shop \(\d+ms\)/, /\nreport: .+\.html\njunit: .+\.junit\.xml$/);
has('1.0.7 flow file replays through MCP', await s.call('flow', { action: 'run', name: 'shop-107', vars: { base } }), /^1\/1 flows passed\nPASS shop-107 \(\d+ms\)/);
out = await s.call('flow', { action: 'export', name: 'legacy-shop' });
has('0.3.2 flow file exports: comment-only QA steps become executable', out, 'await fq.expectRequest("POST /api/cart/tshirt", "2xx");', 'await fq.expectNoErrors("");');
await s.close();
const env = { FASTQA_DIR: dir, FASTQA_VAR_password: 'secret123' };
let r = await cli(`run legacy-shop --var=base=${base}`, env);
has('CLI: exit 0 and the 0.3.2 lines on success', `exit=${r.code}\n${r.stdout}`, 'exit=0', /PASS legacy-shop \(\d+ms\)\n/, '1/1 passed\nreport: ', '\njunit:  ');
r = await cli(`run legacy-shop --var=base=${base} --var=password=wrong`, env);
has('CLI: exit 1 when a step fails', `exit=${r.code}\n${r.stdout}`, 'exit=1', 'FAIL legacy-shop', '5. ✗ expect_url "/account"', '0/1 passed');
r = await cli('run no-such-flow', env);
check('CLI: exit 2 on a missing flow', r.code === 2, `exit=${r.code}`);
const reports = readdirSync(path.join(dir, 'reports'));
check('reports: timestamped files plus latest.html and latest.junit.xml', reports.includes('latest.html') && reports.includes('latest.junit.xml') && reports.some((f) => /^\d{4}-.*\.junit\.xml$/.test(f)), reports.join(', '));
const junit = readFileSync(path.join(dir, 'reports', 'latest.junit.xml'), 'utf8');
has('JUnit keeps the 0.3.2 structure', junit, '<testsuite name="fastqa" tests="1" failures="1"', '<testcase classname="fastqa.flows" name="legacy-shop"', '<failure message="');
has('HTML report keeps its title', readFileSync(path.join(dir, 'reports', 'latest.html'), 'utf8'), '<h1>fastqa test report</h1>');
srv.close();
process.exit(done() ? 1 : 0);
