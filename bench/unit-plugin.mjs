// The Claude plugin (plugin/) and the repo's plugin marketplace (.claude-plugin/marketplace.json).
// The plugin starts the npm package pinned to the version in package.json, so it always names a published release:
// package.json only changes on main through the release job, which runs bench/set-version.mjs for every file here.
// The folder follows the Claude directory's checks: plain text and image files, small files, no package manager files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';

const json = (...p) => JSON.parse(readFileSync(path.join(...p), 'utf8'));
const pkg = json('package.json');
const PLUGIN = 'plugin';
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('plugin.json names the plugin, the release and where to find help', () => {
  const m = json(PLUGIN, '.claude-plugin', 'plugin.json');
  assert.equal(m.name, 'fastqa');
  assert.match(m.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(m.version, pkg.version);
  assert.equal(m.license, pkg.license);
  assert.ok(m.description && m.description.length <= 200, 'a short description');
  assert.ok(m.author?.name);
  for (const k of ['homepage', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl']) assert.match(m[k] ?? '', /^https:\/\/github\.com\/VnKk8\/FastQA-MCP/, k);
});

test('the plugin has its logo, a plain SVG with nothing that runs or loads', () => {
  const m = json(PLUGIN, '.claude-plugin', 'plugin.json');
  assert.equal(m.icon, './logo.svg');
  const svg = readFileSync(path.join(PLUGIN, m.icon), 'utf8');
  assert.match(svg, /^<svg [^>]*viewBox="0 0 256 256"/, 'square, drawn at 256');
  assert.doesNotMatch(svg, /<script|<foreignObject|<image|href=|url\(|\son\w+=/i, 'no script, no embedded or linked content');
  assert.ok(svg.length < 2048, 'a small file');
});

test('FastQA is described as QA for an agent, not as a browser', () => {
  const market = json('.claude-plugin', 'marketplace.json');
  const texts = {
    'plugin.json': json(PLUGIN, '.claude-plugin', 'plugin.json').description,
    'marketplace.json': market.description,
    'marketplace.json plugin': market.plugins[0].description,
    'server.json': json('server.json').description,
    'plugin README': readFileSync(path.join(PLUGIN, 'README.md'), 'utf8').split('\n## ')[0],
    'qa skill': readFileSync(path.join(PLUGIN, 'skills', 'qa', 'SKILL.md'), 'utf8').split('\n---')[0],
    // up to "See it in action": the headline and "Why FastQA?" (later sections compare FastQA with general browser tools)
    'README intro': readFileSync('README.md', 'utf8').split('\n## See it in action')[0],
  };
  for (const [where, text] of Object.entries(texts)) assert.doesNotMatch(text, /QA browser|browser tools|a browser for|browser execution/i, where);
  assert.match(texts['plugin.json'], /QA mindset, not just browser control/, 'the README headline');
});

test('SECURITY.md says how to report a vulnerability privately', () => {
  const s = readFileSync('SECURITY.md', 'utf8');
  assert.match(s, /https:\/\/github\.com\/VnKk8\/FastQA-MCP\/security\/advisories\/new/);
  assert.match(s, /not .*public issue/i, 'not in a public issue');
});

test('the MCP server is the npm package at exactly the version in package.json, started without a shell', () => {
  const m = json(PLUGIN, '.mcp.json');
  assert.deepEqual(Object.keys(m.mcpServers), ['fastqa']);
  assert.deepEqual(m.mcpServers.fastqa, { command: 'npx', args: ['-y', `fastqa-mcp@${pkg.version}`] });
});

test('the repo is a plugin marketplace that lists the plugin folder', () => {
  const m = json('.claude-plugin', 'marketplace.json');
  assert.equal(m.name, 'fastqa');
  assert.ok(m.owner?.name);
  assert.equal(m.plugins.length, 1);
  assert.equal(m.plugins[0].name, 'fastqa');
  assert.equal(m.plugins[0].source, './plugin');
  assert.equal(m.plugins[0].version, pkg.version);
});

test('the plugin folder passes the directory file checks', () => {
  const all = files(PLUGIN);
  assert.ok(all.length <= 512, 'at most 512 files');
  for (const f of all) {
    const ext = path.extname(f).toLowerCase();
    assert.ok(['.md', '.json', '.svg', '.png'].includes(ext), `${f}: only text and image files`);
    if (!['.svg', '.png'].includes(ext)) assert.ok(statSync(f).size <= 256 * 1024, `${f}: at most 256 KiB`);
    assert.ok(!/^(package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc|bunfig\.toml|uv\.toml)$/.test(path.basename(f)), `${f}: no package manager files`);
    if (ext === '.json') JSON.parse(readFileSync(f, 'utf8'));
  }
  const readme = readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');
  assert.ok(readme.split(/\s+/).filter(Boolean).length >= 40, 'README of at least 40 words');
  // the directory asks the README to say everything the plugin runs, sends or fetches
  for (const w of ['npx', 'npm', 'Chrome', 'sends', '.fastqa']) assert.ok(readme.includes(w), `README says: ${w}`);
});

test('the qa skill has a name and says when to use it', () => {
  const s = readFileSync(path.join(PLUGIN, 'skills', 'qa', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(s);
  assert.ok(front, 'front matter');
  assert.match(front[1], /^name: qa$/m);
  assert.match(front[1], /^description: .{40,400}$/m);
});

test('set-version moves every version together and leaves the rest as it was', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-version-'));
  for (const f of ['server.json', 'plugin/.claude-plugin/plugin.json', 'plugin/.mcp.json', '.claude-plugin/marketplace.json']) cpSync(f, path.join(dir, f), { recursive: true });
  execFileSync(process.execPath, [path.resolve('bench/set-version.mjs'), '9.8.7', dir]);
  const at = (...p) => json(dir, ...p);
  const server = at('server.json');
  assert.equal(server.version, '9.8.7');
  assert.ok(server.packages.every((p) => p.version === '9.8.7'));
  assert.equal(at('plugin', '.claude-plugin', 'plugin.json').version, '9.8.7');
  assert.deepEqual(at('plugin', '.mcp.json').mcpServers.fastqa.args, ['-y', 'fastqa-mcp@9.8.7']);
  assert.equal(at('.claude-plugin', 'marketplace.json').plugins[0].version, '9.8.7');
  // nothing else changes: the same keys, the description untouched
  assert.equal(at('plugin', '.claude-plugin', 'plugin.json').description, json(PLUGIN, '.claude-plugin', 'plugin.json').description);
  assert.deepEqual(Object.keys(server), Object.keys(json('server.json')));
  assert.throws(() => execFileSync(process.execPath, [path.resolve('bench/set-version.mjs'), 'latest', dir], { stdio: 'pipe' }), 'only an exact version');
});

test('the files are written the way set-version writes them, so a release changes only the version', () => {
  for (const f of ['server.json', 'plugin/.claude-plugin/plugin.json', 'plugin/.mcp.json', '.claude-plugin/marketplace.json']) {
    const raw = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2) + '\n', f);
  }
});

// The Claude directory reads the branch claude-directory: each new commit there is a version for its review. Only the
// label "anthropic" (or the box in a manual run) moves it, so an npm release alone never lands in the directory's queue.
const wf = parse(readFileSync('.github/workflows/publish.yml', 'utf8'));
const planScript = wf.jobs.plan.steps.find((s) => s.id === 'plan').run;
const hasBash = (() => { try { execFileSync('bash', ['-c', 'true'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const plan = (env) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-plan-'));
  // a stand-in for gh: prints the labels of the merged pull request the way the real call's --jq does
  writeFileSync(path.join(dir, 'gh'), '#!/usr/bin/env bash\necho "$FAKE_LABELS"\n', { mode: 0o755 });
  writeFileSync(path.join(dir, 'out'), '');
  execFileSync('bash', ['-c', planScript], { env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, 'out'), GITHUB_REPOSITORY: 'o/r', SHA: 'abc', ...env }, stdio: 'pipe' });
  return Object.fromEntries(readFileSync(path.join(dir, 'out'), 'utf8').trim().split('\n').map((l) => l.split('=')));
};

test('the labels decide: release:* publishes to npm, anthropic sends to the Claude directory', { skip: !hasBash && 'no bash here (CI has it)' }, () => {
  const pr = (labels) => plan({ EVENT: 'push', FAKE_LABELS: labels });
  assert.deepEqual(pr('release:patch'), { release: 'patch', anthropic: 'false' });
  assert.deepEqual(pr('release:patch,anthropic'), { release: 'patch', anthropic: 'true' });
  assert.deepEqual(pr('anthropic'), { release: '', anthropic: 'true' });
  assert.deepEqual(pr('documentation'), { release: '', anthropic: 'false' });
  assert.deepEqual(pr('anthropic-later,release:minor'), { release: 'minor', anthropic: 'false' }, 'the whole label, not a prefix');
  const manual = (bump, box, exact = '') => plan({ EVENT: 'workflow_dispatch', BUMP: bump, EXACT: exact, ANTHROPIC_INPUT: box });
  assert.deepEqual(manual('patch', 'false'), { release: 'patch', anthropic: 'false' });
  assert.deepEqual(manual('none', 'true'), { release: '', anthropic: 'true' });
  assert.deepEqual(manual('minor', 'true', 'v2.0.0'), { release: '2.0.0', anthropic: 'true' });
});

test('a manual run can send to the directory without a new npm release', () => {
  const inputs = wf.on.workflow_dispatch.inputs;
  assert.ok(inputs.bump.options.includes('none'));
  assert.equal(inputs.anthropic.type, 'boolean');
  assert.equal(wf.jobs.plan.steps.find((s) => s.id === 'plan').env.ANTHROPIC_INPUT, '${{ inputs.anthropic }}');
});

test('the claude-directory branch moves forward only, after npm shows the version the plugin starts', () => {
  const job = wf.jobs['claude-directory'];
  assert.ok(job, 'a claude-directory job');
  assert.deepEqual(job.needs, ['plan', 'release']);
  // with the label alone the release job is skipped, and the branch still moves; never after a failed release
  assert.match(job.if, /always\(\)/);
  assert.match(job.if, /needs\.plan\.outputs\.anthropic == 'true'/);
  assert.match(job.if, /needs\.release\.result == 'success' \|\| needs\.release\.result == 'skipped'/);
  assert.deepEqual(job.permissions, { contents: 'write' });
  const run = job.steps.map((s) => s.run ?? '').join('\n');
  assert.match(run, /npm view "fastqa-mcp@\$VERSION" version/, 'waits for npm');
  assert.match(run, /git push origin HEAD:refs\/heads\/claude-directory/);
  assert.doesNotMatch(run, /--force|\s-f\b|\+HEAD/, 'never forced: the branch only ever holds commits of main');
  assert.match(run, /already/, 'a version the directory already has is skipped, with a notice');
  const checkout = job.steps.find((s) => s.uses?.startsWith('actions/checkout'));
  assert.match(checkout.with.ref, /needs\.release\.outputs\.version/, 'the release commit when there is one');
  assert.equal(checkout.with['fetch-depth'], 0);
});

test('the npm package does not ship the plugin', () => {
  assert.ok(!pkg.files.some((f) => f.startsWith('plugin') || f.startsWith('.claude-plugin')));
});
