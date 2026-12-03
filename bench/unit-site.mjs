// fastqa-mcp.com: one static page in site/, published by GitHub Pages (.github/workflows/pages.yml).
// The page is also what Anthropic's reviewer reads for a Verified request: it has to name the person behind FastQA,
// the same legal name as in the request. Like FastQA itself it sends nothing: no scripts, fonts or images from elsewhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const html = readFileSync('site/index.html', 'utf8').replace(/\r\n/g, '\n');
const readme = readFileSync('README.md', 'utf8').replace(/\r\n/g, '\n');
const text = (s) => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

test('the page says what FastQA is and who makes it', () => {
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /<title>FastQA[^<]*<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]{50,200}">/);
  assert.match(text(html), /QA mindset, not just browser control/);
  assert.match(text(html), /Ivan Velkov Velev/, 'the legal name given in the Verified request');
  assert.doesNotMatch(text(html), /QA browser|browser tools|a browser for|browser execution/i, 'FastQA is not described as a browser');
});

test('the page loads nothing from other sites', () => {
  assert.doesNotMatch(html, /<script/i, 'no scripts');
  assert.doesNotMatch(html, /<(img|link|iframe|source|video|audio|embed|object)\b[^>]*\b(src|srcset|href)="(https?:)?\/\//i, 'no images, stylesheets or fonts from elsewhere');
  assert.doesNotMatch(html, /@import|url\(\s*["']?(https?:)?\/\//i, 'no CSS from elsewhere');
});

test('the benchmark report loads nothing from other sites: its font is inside the file, with its license', () => {
  const report = readFileSync('docs/benchmarks/qa-benchmark.html', 'utf8');
  assert.doesNotMatch(report, /<(img|link|iframe|source|video|audio|embed|object|script)\b[^>]*\b(src|srcset|href)="(https?:)?\/\//i, 'no fonts, stylesheets or scripts from elsewhere');
  assert.doesNotMatch(report, /@import|url\(\s*["']?(https?:)?\/\//i, 'no CSS from elsewhere');
  const face = /@font-face\s*\{([^}]*)\}/.exec(report)?.[1] ?? '';
  assert.match(face, /font-family:\s*"Libre Franklin"/);
  assert.match(face, /font-weight:\s*100 900/, 'one variable font for every weight the page uses');
  const b64 = /url\("data:font\/woff2;base64,([A-Za-z0-9+/=]+)"\)/.exec(face)?.[1];
  assert.ok(b64, 'the font as a data URL');
  assert.equal(Buffer.from(b64, 'base64').subarray(0, 4).toString('latin1'), 'wOF2', 'a real woff2 file');
  assert.match(report, /Libre Franklin[^*]*Copyright 2020 The Libre Franklin Project Authors[^*]*SIL Open Font License/, 'the font\'s copyright and license travel with it');
  assert.match(report, /font:[^;]*"Libre Franklin"/, 'the page uses it');
});

test('the links lead to the project, and every link inside the page has its target', () => {
  for (const href of ['https://github.com/VnKk8/FastQA-MCP', 'https://www.npmjs.com/package/fastqa-mcp',
    'https://github.com/VnKk8/FastQA-MCP/blob/main/PRIVACY.md', 'https://github.com/VnKk8/FastQA-MCP/blob/main/SECURITY.md',
    'https://github.com/VnKk8/FastQA-MCP/blob/main/docs/REFERENCE.md', 'benchmark/']) assert.ok(html.includes(`href="${href}"`), href);
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes(`id="${id}"`), `#${id}`);
});

test('the result shown is the real output the README quotes, line for line', () => {
  const pre = /<pre class="result"[^>]*><code>([\s\S]*?)<\/code><\/pre>/.exec(html);
  assert.ok(pre, 'a result transcript');
  const lines = text(pre[1]).split('\n').filter((l) => l.trim());
  assert.ok(lines.length >= 8);
  for (const l of lines) assert.ok(readme.includes(l.replace(/\s+$/, '')), `in the README: ${l}`);
  assert.ok(lines.some((l) => l.includes('POST /api/notifications 500')) && lines.some((l) => l.startsWith('PASSED')));
});

test('install lines and figures are the ones the README gives', () => {
  for (const line of ['/plugin install fastqa --marketplace VnKk8/FastQA-MCP', 'claude mcp add fastqa -- npx -y fastqa-mcp@latest']) {
    assert.ok(readme.includes(line), `README: ${line}`);
    assert.ok(text(html).includes(line), `page: ${line}`);
  }
  const json = /<pre class="cmd"><code>(\{[\s\S]*?\})<\/code><\/pre>/.exec(html)?.[1];
  assert.ok(json, 'the JSON entry for other clients');
  const entry = JSON.parse(text(json));
  assert.deepEqual(entry, { mcpServers: { fastqa: { command: 'npx', args: ['-y', 'fastqa-mcp@latest'] } } });
  assert.equal(text(json), JSON.stringify(entry, null, 2), 'printed the standard way, so a copy reads like the file');
  assert.ok(text(json).split('\n').every((l) => l.length <= 30), 'no line wraps on a phone');
  for (const figure of ['11 / 11', '28–42%', '29–58%', '62%']) {
    assert.ok(readme.includes(figure), `README: ${figure}`);
    assert.ok(text(html).includes(figure), `page: ${figure}`);
  }
});

test('the benchmark charts are the README pictures, light and dark, with the same description, and lead to the report', () => {
  const alt = /<img src="docs\/benchmarks\/qa-benchmark-light\.png" width="960" alt="([^"]+)"/.exec(readme)?.[1];
  assert.ok(alt, 'the README chart and its alt text');
  const pic = /<a href="benchmark\/"[^>]*>\s*<picture>([\s\S]*?)<\/picture>\s*<\/a>/.exec(html);
  assert.ok(pic, 'a picture that links to the report');
  assert.match(pic[1], /<source media="\(prefers-color-scheme: dark\)" srcset="media\/qa-benchmark-dark\.png">/);
  assert.match(pic[1], /<img src="media\/qa-benchmark-light\.png" width="2236" height="1274" loading="lazy" alt="([^"]+)">/);
  assert.equal(/alt="([^"]+)"/.exec(pic[1])[1], alt);
});

test('GitHub Pages publishes the page, the logo and the benchmark report from main', () => {
  const wf = parse(readFileSync('.github/workflows/pages.yml', 'utf8'));
  assert.deepEqual(wf.on.push.branches, ['main']);
  assert.ok('workflow_dispatch' in wf.on);
  for (const p of ['site/**', 'plugin/logo.svg', 'docs/benchmarks/**', '.github/workflows/pages.yml']) assert.ok(wf.on.push.paths.includes(p), p);
  assert.deepEqual(wf.permissions, { contents: 'read', pages: 'write', 'id-token': 'write' });
  const job = Object.values(wf.jobs)[0];
  const run = job.steps.map((s) => s.run ?? '').join('\n');
  for (const [from, to] of [['site/.', '_site/'], ['plugin/logo.svg', '_site/logo.svg'], ['docs/benchmarks/qa-benchmark.html', '_site/benchmark/index.html'],
    ['docs/benchmarks/qa-benchmark-light.png', '_site/media/'], ['docs/benchmarks/qa-benchmark-dark.png', '_site/media/']]) {
    assert.ok(run.includes(`cp -R ${from} ${to}`) || run.includes(`cp ${from} ${to}`), `${from} -> ${to}`);
    if (!from.endsWith('/.')) assert.ok(existsSync(from), from);
  }
  const uses = job.steps.map((s) => s.uses ?? '');
  assert.ok(uses.some((u) => u.startsWith('actions/upload-pages-artifact@')));
  assert.ok(uses.some((u) => u.startsWith('actions/deploy-pages@')));
  assert.equal(job.environment.name, 'github-pages');
  assert.ok(html.includes('href="logo.svg"') && html.includes('src="logo.svg"'), 'the logo as favicon and in the header');
});
