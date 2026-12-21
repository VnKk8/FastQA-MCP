// fastqa-mcp.com: one static page in site/, published by GitHub Pages (.github/workflows/pages.yml).
// The page is also what Anthropic's reviewer reads for a Verified request: it has to name the person behind FastQA,
// the same legal name as in the request. Like FastQA itself it sends nothing: no scripts, fonts or images from elsewhere,
// and its one inline script plays the animations and copies commands (no network call of any kind, and a Content-Security-Policy that
// would refuse one).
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
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/i, 'no script files');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.equal(scripts.length, 1, 'exactly one inline script: animations and copy buttons');
  for (const call of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource', 'import(', 'new Image', '.src']) {
    assert.ok(!scripts[0].includes(call), `the script makes no request: ${call}`);
  }
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
  assert.ok(csp, 'a Content-Security-Policy');
  assert.match(csp, /(^|;)\s*default-src 'none'/, 'nothing is allowed unless named');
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

test('the vision part shows real output, names refusal codes of the reference, and its picture is drawn in the page', () => {
  const ref = readFileSync('docs/REFERENCE.md', 'utf8').replace(/\r\n/g, '\n');
  const part = /<section class="part" id="sight">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  assert.ok(part, 'the part');
  const pre = /<pre class="result still"><code>([\s\S]*?)<\/code><\/pre>/.exec(part);
  assert.ok(pre, 'its result');
  const lines = text(pre[1]).split('\n').filter((l) => l.trim());
  // the shapes the product writes: a frame line, a step sent by a point, a step refused before input
  assert.ok(lines.some((l) => /^Visual frame V-[0-9a-f]{8} · \d+×\d+ px · x,y are pixels of this image, 0,0 at its top left$/.test(l)), 'the frame line');
  assert.ok(lines.some((l) => /^✓ click \[visual\] "[^"]+" — input sent to a canvas at \d+,\d+ of V-[0-9a-f]{8} · what it drew is not observed: the outcome is not established by this step/.test(l)), 'a click that claims only that input was sent');
  assert.ok(lines.some((l) => /^✗ click \[visual\] "[^"]+" — refused before input \(stale_frame\): .*; nothing was sent$/.test(l)), 'a refusal before input');
  assert.equal(new Set(lines.join(' ').match(/V-[0-9a-f]{8}/g)).size, 1, 'one frame through the whole example');
  const codes = [...part.matchAll(/<ul class="refuse">([\s\S]*?)<\/ul>/g)].flatMap((m) => [...m[1].matchAll(/<code>([a-z_]+)<\/code>/g)].map((c) => c[1]));
  assert.ok(codes.length >= 4 && new Set(codes).size === codes.length, 'refusal codes, each once');
  for (const c of codes) assert.ok(ref.includes('`' + c + '`'), `${c} is a refusal code in the reference`);
  assert.match(part, /role="img" aria-label="[^"]{60,}"/, 'the picture has a description');
  assert.match(part, /illustration/, 'and is said to be an illustration');
  // the cursor's moves are played by the script; as written (no script, or reduced motion) the picture is their last frame, the one the result lines describe
  assert.match(part, /<svg viewBox="[^"]+" data-sel="14"[^>]*>[\s\S]*<text class="status"[^>]*>Desk 14 selected<\/text>/, 'as written: desk 14 selected');
  assert.match(part, /<g class="cursor" transform="translate\(450 115\)">/, 'as written: the cursor on desk 14');
  assert.match(part, /<button type="button" class="replay" hidden>Play again<\/button>/, 'the moves can be played again');
  const stops = /var stops = (\[\[[^;]+\]\]);/.exec(html);
  assert.ok(stops, 'the stops of the cursor');
  const desks = [...stops[1].matchAll(/\['(\d+)'/g)].map((m) => m[1]);
  assert.ok(desks.length >= 3 && desks.at(-1) === '14', 'several clicks, the last on desk 14');
  for (const d of desks) assert.match(part, new RegExp(`<rect class="desk d${d}"`), `desk ${d} is a free desk of the plan`);
  assert.doesNotMatch(part, /<img\b/, 'drawn in the page: no picture file');
  assert.match(part, /only says that input was sent/, 'the limit is on the page');
  assert.doesNotMatch(text(part), /computer use|sees the page|understands/i, 'no claim past what it does');
});

test('the skills the page names are the README\'s eight, with what each helps with, and are said to come from the server', () => {
  const part = /<section class="part" id="skills">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  assert.ok(part, 'the part');
  const onPage = [...part.matchAll(/<li[^>]*><code>(fastqa-[a-z-]+)<\/code><span>([^<]+)<\/span><\/li>/g)].map((m) => [m[1], text(m[2])]);
  const inReadme = [...readme.matchAll(/^\| `(fastqa-[a-z-]+)` \| (.+?) \|$/gm)].map((m) => [m[1], m[2]]);
  assert.equal(inReadme.length, 8, 'the README table');
  assert.deepEqual(onPage, inReadme, 'the same eight, the same words, the same order');
  assert.match(text(part), /MCP server serves eight short skills along with its eight tools/, 'they come from the server');
  assert.match(text(part), /loads a skill's text only when the agent decides it helps/, 'loaded when needed');
  assert.match(text(part), /grants nothing/, 'a skill grants no permission');
  for (const said of ['Claude Code 2.1.332 or later', 'experimental.mcp_skills', 'about 2,500 characters', 'about 2,600']) {
    assert.ok(text(part).includes(said), `page: ${said}`);
    assert.ok(readme.replace(/\*\*/g, '').includes(said.replace(/^about /, '')), `README: ${said}`);
  }
  assert.ok(html.includes('href="https://github.com/VnKk8/FastQA-MCP/blob/main/docs/REFERENCE.md#agent-skills-130"'), 'leads to the reference');
  assert.match(readFileSync('docs/REFERENCE.md', 'utf8'), /^#+ Agent Skills \(1\.3\.0\)$/m, 'which has that heading');
});

test('a link to the page is shown with a picture: og:image is a 1200×630 PNG the site publishes', () => {
  assert.match(html, /<meta property="og:image" content="https:\/\/fastqa-mcp\.com\/og\.png">/, 'a full address: a share preview does not resolve a relative one');
  assert.match(html, /<meta property="og:image:width" content="1200">\s*<meta property="og:image:height" content="630">/);
  assert.match(html, /<meta property="og:image:alt" content="[^"]{20,}">/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  const png = readFileSync('site/og.png');
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], 'the size the page states');
  assert.ok(png.length < 300_000, 'small enough for a preview to fetch');
  assert.ok(existsSync('docs/media/make-og.mjs'), 'and the script that draws it from the page');
});

test('the finding line is the one red thing on the page', () => {
  assert.match(html, /<span class="bug">F-001 HIGH <b class="stamp">NET-5XX<\/b> POST \/api\/notifications returned 500/, 'the finding line is marked');
  assert.equal(html.match(/class="bug"/g).length, 1, 'only that line');
  const uses = [...html.matchAll(/^([^{\n]*)\{[^}\n]*var\(--bug\)/gm)].map((m) => m[1].trim());
  assert.deepEqual(uses, ['.result .bug', '.stamp', '.stamp::after'], 'the red is used by the finding line and its stamp, nothing else');
});

test('the rules the page names are the rules of the reference, every one of them', () => {
  const ref = readFileSync('docs/REFERENCE.md', 'utf8').replace(/\r\n/g, '\n');
  const table = /\n### Rules\n([\s\S]*?)\n#/.exec(ref)?.[1] ?? '';
  const rows = table.split('\n').filter((l) => /^\| `/.test(l));
  assert.ok(rows.length >= 15, 'the Rules table of docs/REFERENCE.md');
  const inRef = new Set(rows.flatMap((l) => [...l.split('|')[1].matchAll(/`([A-Z0-9]+(?:-[A-Z0-9]+)+)`/g)].map((m) => m[1])));
  const part = /<section class="part" id="finds">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  const lists = [...part.matchAll(/<ul class="hides[^"]*">([\s\S]*?)<\/ul>/g)].map((m) => m[1]).join('');
  const onPage = [...lists.matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1]);
  assert.equal(new Set(onPage).size, onPage.length, 'each rule once');
  for (const c of onPage) assert.ok(inRef.has(c), `${c} is a rule in the reference`);
  for (const c of inRef) assert.ok(onPage.includes(c), `${c} of the reference is on the page`);
  // any other rule-like code on the page (the stamp in the result) is a rule too
  for (const [, c] of html.matchAll(/<(?:code|b class="stamp")>([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)<\/(?:code|b)>/g)) assert.ok(inRef.has(c), c);
  assert.match(part, /off until you set them up[\s\S]*?href="https:\/\/github\.com\/VnKk8\/FastQA-MCP\/blob\/main\/docs\/REFERENCE\.md#rules"/, 'the rules that need settings say so and lead to the reference');
});

test('install lines and figures are the ones the README gives', () => {
  const line = 'claude mcp add fastqa -- npx -y fastqa-mcp@latest';
  assert.ok(readme.includes(line), `README: ${line}`);
  assert.equal(text(html).split(line).length - 1, 2, 'the page gives it at the top and under Install');
  assert.doesNotMatch(html, /plugin|marketplace/i, 'the page offers no plugin: it is not in a directory a reader can install from');
  const json = /<pre class="cmd"[^>]*><code>(\{[\s\S]*?\})<\/code><\/pre>/.exec(html)?.[1];
  assert.ok(json, 'the JSON entry for other clients');
  const entry = JSON.parse(text(json));
  assert.deepEqual(entry, { mcpServers: { fastqa: { command: 'npx', args: ['-y', 'fastqa-mcp@latest'] } } });
  assert.equal(text(json), JSON.stringify(entry, null, 2), 'printed the standard way, so a copy reads like the file');
  assert.ok(text(json).split('\n').every((l) => l.length <= 30), 'no line wraps on a phone');
  for (const figure of ['11 / 11', '39–50%', '50–66%', '69%', '52–62%', '16–32%', '37–54%']) {
    assert.ok(readme.includes(figure), `README: ${figure}`);
    assert.ok(text(html).includes(figure), `page: ${figure}`);
  }
});

test('every command block gets a Copy button that names what it copies, and copying sends nothing', () => {
  const blocks = [...html.matchAll(/<pre class="cmd"([^>]*)><code>([\s\S]*?)<\/code><\/pre>/g)];
  assert.equal(blocks.length, (html.match(/<pre class="cmd"/g) || []).length, 'every command block has its code inside');
  assert.ok(blocks.length >= 3, 'the hero command and the two install ways');
  for (const [, attrs, code] of blocks) {
    assert.match(attrs, /^ data-copy="the [^"]+"$/, `a name for the Copy button: ${text(code).slice(0, 40)}`);
    assert.doesNotMatch(text(code), /^\s*[$>#]\s/, 'no prompt sign is copied');
    assert.equal(text(code), text(code).trim(), 'no blank line or space is copied around the command');
  }
  assert.doesNotMatch(html, /<pre class="result"[^>]*data-copy/, 'the played result has no Copy button');
  const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)][0][1];
  assert.match(script, /querySelectorAll\('pre\.cmd'\)/, 'the script adds a button to every command block (none without JS)');
  assert.match(script, /type = 'button'/, 'a real button');
  assert.match(script, /aria-live', 'polite'/, 'Copied is announced');
  assert.match(script, /navigator\.clipboard\.writeText\(text\)/, 'copies with the clipboard API');
  assert.match(script, /execCommand\('copy'\)/, 'falls back to the selection when the clipboard API is refused');
  assert.match(script, /'Selected'/, 'and says so when it can only select');
});

test('the page is dark only: no theme button, no colour-scheme rule, no light picture', () => {
  assert.match(html, /<meta name="color-scheme" content="dark">/);
  assert.doesNotMatch(html, /prefers-color-scheme|data-theme|class="theme"|localStorage/, 'one theme, nothing to switch or keep');
  for (const [name, text] of [['page', html], ['pages.yml', readFileSync('.github/workflows/pages.yml', 'utf8')], ['README', readme]]) {
    assert.doesNotMatch(text, /qa-benchmark(-sites)?-light\.png/, `${name}: no light chart picture`);
  }
});

test('the benchmark charts are the README picture and the real-site picture, dark, with their real size, and lead to the report', () => {
  const alt = /<img src="docs\/benchmarks\/qa-benchmark-dark\.png" width="960" alt="([^"]+)"/.exec(readme)?.[1];
  assert.ok(alt, 'the README chart and its alt text');
  const size = (f) => { const png = readFileSync(`docs/benchmarks/${f}`); return [png.readUInt32BE(16), png.readUInt32BE(20)]; };
  const first = /<a href="benchmark\/" class="chart[^"]*"><img src="media\/qa-benchmark-dark\.png" width="(\d+)" height="(\d+)" loading="lazy" alt="([^"]+)"><\/a>/.exec(html);
  assert.ok(first, 'the dark chart, linked to the report, with its size and a description');
  assert.deepEqual([+first[1], +first[2]], size('qa-benchmark-dark.png'), 'the width and height of the picture itself');
  assert.equal(first[3], alt, 'the README description');
  // the chart of the real sites, which leads to that part of the report
  const sites = /<a href="benchmark\/#real-sites" class="chart[^"]*"><img src="media\/qa-benchmark-sites-dark\.png" width="(\d+)" height="(\d+)" loading="lazy" alt="([^"]+)"><\/a>/.exec(html);
  assert.ok(sites, 'the dark real-site chart, linked to its part of the report, with its size and a description');
  assert.deepEqual([+sites[1], +sites[2]], size('qa-benchmark-sites-dark.png'), 'the width and height of the picture itself');
  assert.match(readFileSync('docs/benchmarks/qa-benchmark.html', 'utf8'), /id="real-sites"/, 'the report has the part the link leads to');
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
    ['docs/benchmarks/qa-benchmark-dark.png', '_site/media/'], ['docs/benchmarks/qa-benchmark-sites-dark.png', '_site/media/']]) {
    assert.ok(run.includes(`cp -R ${from} ${to}`) || run.includes(`cp ${from} ${to}`), `${from} -> ${to}`);
    if (!from.endsWith('/.')) assert.ok(existsSync(from), from);
  }
  assert.deepEqual(run.match(/cp \S+\.png \S+/g), ['cp docs/benchmarks/qa-benchmark-dark.png _site/media/', 'cp docs/benchmarks/qa-benchmark-sites-dark.png _site/media/'], 'exactly the two dark pictures');
  const uses = job.steps.map((s) => s.uses ?? '');
  assert.ok(uses.some((u) => u.startsWith('actions/upload-pages-artifact@')));
  assert.ok(uses.some((u) => u.startsWith('actions/deploy-pages@')));
  assert.equal(job.environment.name, 'github-pages');
  assert.ok(html.includes('href="logo.svg"') && html.includes('src="logo.svg"'), 'the logo as favicon and in the header');
});
