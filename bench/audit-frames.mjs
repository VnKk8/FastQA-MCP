// The accessibility audit on a page with frames. axe keeps some rules for the top document of a page (a title, a
// language, a way past repeated blocks) and has rules of its own for a frame. fastqa runs axe frame by frame, so each
// frame must be run as the frame it is: otherwise every frame, a blank helper frame included, is told that it lacks a
// title and a language, the top document waits for frames that cannot answer yet, and a second audit counts a frame's
// issues twice. Checked against axe's own run of the whole page through its frames, and end to end over MCP: the audit
// tool, a repeated audit, expect_accessible, and the exported spec under @playwright/test.
import http from 'node:http';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';
import { auditA11y } from '../dist/a11y.js';

const { check, has, lacks, done } = suite('audit-frames');

const doc = (head, body, attrs = '') => `<!doctype html><html${attrs}><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const frame = (title, src, more = '') => `<iframe title="${title}" src="${src}" width="300" height="80"${more}></iframe>`;
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const pages = {
  // a top document with nothing wrong, and four frames: a button with no name, a blank helper frame, a frame taken out
  // of the tab order that holds a button, and a frame that holds a frame with an image that has no text
  '/': () => doc('<title>Frames</title>', `<main><h1>Frames</h1>${frame('Inner', '/inner')}${frame('Helper', 'about:blank')}${frame('Quiet', '/quiet', ' tabindex="-1"')}${frame('Outer', '/outer')}</main>`, ' lang="en"'),
  '/inner': () => doc('', '<button type="button"></button><p>Some text</p>'),
  '/quiet': () => doc('', '<button type="button">Play</button>'),
  '/outer': () => doc('', `<p>Outer text</p>${frame('Deep', '/deep')}`),
  '/deep': () => doc('', `<img src="${PIXEL}" width="10" height="10">`),
  // nothing wrong anywhere: the frame has no title and no language of its own, which a frame does not need
  '/shell': () => doc('<title>Shell</title>', `<main><h1>Shell</h1>${frame('Plain', '/plain')}</main>`, ' lang="en"'),
  '/plain': () => doc('', '<main><h2>Hello</h2><p>Some text</p></main>'),
  // a top document that does lack both
  '/untitled': () => doc('', '<main><h1>No title</h1><p>Some text</p></main>'),
};
const app = http.createServer((req, res) => {
  const body = pages[new URL(req.url, 'http://x').pathname]?.();
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${app.address().port}`;
const OPTS = { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] };

// ---------------------------------------------------------------- 1. the same answer as axe's own run through the frames
{
  const browser = await chromium.launch({ executablePath: process.env.FASTQA_CHROME || undefined });
  const page = await browser.newPage();
  await page.goto(`${base}/`, { waitUntil: 'load' });
  const tally = (list) => JSON.stringify(Object.entries(list.reduce((m, v) => ({ ...m, [v.id]: (m[v.id] ?? 0) + v.count }), {})).sort());
  const first = await auditA11y(page, (f) => new URL(f.url()).pathname);
  // every frame has axe now, so axe itself can run the whole page from the top document
  const truth = await page.evaluate(async (o) => (await window.axe.run(document, o)).violations.map((v) => ({ id: v.id, count: v.nodes.length })), OPTS);
  check('the audit counts what axe counts when it runs the page through its frames', tally(first) === tally(truth), `fastqa ${tally(first)}\naxe    ${tally(truth)}`);
  check('axe finds the three issues the frames hold, so the comparison is not empty', tally(truth) === JSON.stringify([['button-name', 1], ['frame-focusable-content', 1], ['image-alt', 1]]), tally(truth));
  const again = await auditA11y(page, (f) => new URL(f.url()).pathname);
  check('a second audit of the same page counts the same', tally(again) === tally(first), `first  ${tally(first)}\nsecond ${tally(again)}`);
  check('each issue is said with its frame', first.map((i) => `${i.id}@${i.frame}`).sort().join(' ') === 'button-name@/inner frame-focusable-content@/quiet image-alt@/deep', first.map((i) => `${i.id}@${i.frame}`).sort().join(' '));
  await browser.close();
}

const s = await connect({ prefix: 'fq-audit-' });
const body = (out) => out.split('\nQA:')[0];

// ---------------------------------------------------------------- 2. the audit tool
{
  await s.call('open', { url: `${base}/` });
  const one = await s.call('audit', {});
  lacks('audit: a frame is not told that it lacks a title or a language', one, 'document-title', 'html-has-lang');
  has('audit: what a frame does hold is reported with its frame', one, /^3 rule\(s\) violated/, /\[critical\] button-name: .* ×1 \(frame ".*\/inner"\)/, /\[critical\] image-alt: .* ×1 \(frame ".*\/deep"\)/);
  has('audit: a frame out of the tab order that holds a button is reported, as axe does', one, /frame-focusable-content: .* ×1 \(frame ".*\/quiet"\)/);
  const two = await s.call('audit', {});
  check('audit: a second call says the same, with nothing counted twice', body(two) === body(one), `first\n${body(one)}\nsecond\n${body(two)}`);

  await s.call('open', { url: `${base}/untitled` });
  const top = await s.call('audit', {});
  has('audit: the top document is still told when it lacks a title and a language', top, /\[serious\] document-title: .* ×1\n/, /\[serious\] html-has-lang: .* ×1\n/);
  lacks('audit: …and that is not said of a frame', top, '(frame');
}

// ---------------------------------------------------------------- 3. expect_accessible, replayed and exported
{
  await s.call('open', { url: `${base}/shell` });
  has('a page whose frame needs no title of its own has no violations', await s.call('audit', {}), 'No WCAG 2.1 A/AA violations found');
  await s.call('flow', { action: 'start' });
  const out = await s.call('act', { steps: [{ do: 'expect_accessible' }] });
  has('expect_accessible passes on it', out, /^PASSED 1\/1/);
  await s.call('flow', { action: 'save', name: 'shell' });
  has('…and in a replay', await s.call('flow', { action: 'run', name: 'shell' }), '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'shell' });
  has('the exported spec runs each frame the same way', spec, 'await fq.expectAccessible("serious");', 'runPartial', 'initiator: false');
  // the spec asks for axe-core next to it (the reference says to install it): a copy, as an import does not read NODE_PATH
  mkdirSync(path.join(s.dir, 'node_modules', 'axe-core'), { recursive: true });
  for (const f of ['package.json', 'axe.js']) copyFileSync(path.resolve('node_modules/axe-core', f), path.join(s.dir, 'node_modules', 'axe-core', f));
  writeFileSync(path.join(s.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  let ran = '';
  try {
    ran = (await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${s.dir}/playwright.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })).stdout;
  } catch (e) { ran = `FAILED\n${e.stdout}${e.stderr}`; }
  has('…and passes under @playwright/test', ran, '1 passed');

  await s.call('open', { url: `${base}/` });
  const bad = await s.call('act', { steps: [{ do: 'expect_accessible' }] });
  has('expect_accessible still fails on what the frames hold, and on nothing else', bad, /^FAILED at step 1\/1/, '3 accessibility rule(s) violated');
  lacks('…without a title or a language asked of a frame', bad, 'document-title', 'html-has-lang');
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
