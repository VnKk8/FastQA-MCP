// The Agent Skills catalog (skills/, 1.3.0) as files: exactly the eight skills the server expects, each a folder with a
// SKILL.md whose frontmatter has only a name (the folder's) and a description, plain Markdown and nothing that runs,
// references that the skill points to and that exist, small enough to load on demand, and wording that leaves the
// agent its own judgement: no forced sequences, minimum counts or "always" rules about method. The SDK's strict loader
// must accept it as it is; the package must ship it.
// Run with: node --test bench/unit-skills.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const ROOT = path.resolve('skills');
const { SKILL_NAMES, SKILLS_DIR } = await import('../dist/skills.js');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? [p, ...walk(p)] : [p];
});
const all = walk(ROOT);
const skillDirs = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const split = (text) => {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r/g, ''));
  assert.ok(m, 'frontmatter between --- lines');
  return { front: parse(m[1]), body: m[2] };
};
const words = (s) => s.split(/\s+/).filter(Boolean).length;
const read = (...p) => readFileSync(path.join(ROOT, ...p), 'utf8');

test('the folder holds exactly the eight skills the server expects', () => {
  assert.deepEqual(skillDirs, [...SKILL_NAMES].sort());
  assert.equal(SKILL_NAMES.length, 8);
  assert.equal(path.resolve(SKILLS_DIR), ROOT, 'the server reads the package folder next to dist/');
});

test('only Markdown files, no links, no special files, nothing nested deeper than references/', () => {
  for (const p of all) {
    const st = lstatSync(p);
    assert.ok(!st.isSymbolicLink(), `${p} is a link`);
    if (st.isDirectory()) { assert.match(path.relative(ROOT, p).split(path.sep).join('/'), /^fastqa-[a-z-]+(\/references)?$/, p); continue; }
    assert.ok(st.isFile(), `${p} is not a regular file`);
    assert.match(path.relative(ROOT, p).split(path.sep).join('/'), /^fastqa-[a-z-]+\/(SKILL\.md|references\/[a-z0-9-]+\.md)$/, p);
  }
});

test('frontmatter: only name and description, the name is the folder, a description that says when and when not', () => {
  for (const name of skillDirs) {
    const { front } = split(read(name, 'SKILL.md'));
    assert.deepEqual(Object.keys(front).sort(), ['description', 'name'], `${name}: no allowed-tools, hooks or other keys`);
    assert.equal(front.name, name);
    assert.match(front.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(words(front.description) >= 20 && words(front.description) <= 45, `${name}: description of ${words(front.description)} words`);
    assert.match(front.description, /\bUse (when|for|to)\b/, `${name}: says when to use it`);
    assert.match(front.description, /\bnot (for|to|exhaustive)\b/, `${name}: says when it is not needed`);
  }
  const descriptions = skillDirs.map((n) => split(read(n, 'SKILL.md')).front.description);
  assert.equal(new Set(descriptions).size, 8, 'distinct descriptions');
});

test('bodies are short enough to load on demand; the whole catalog stays small', () => {
  let total = 0;
  for (const p of all) if (lstatSync(p).isFile()) total += lstatSync(p).size;
  assert.ok(total < 40 * 1024, `catalog is ${total} bytes`);
  for (const name of skillDirs) {
    const n = words(split(read(name, 'SKILL.md')).body);
    assert.ok(n >= 180 && n <= 450, `${name}: body of ${n} words`);
  }
});

test('every reference is named by its skill, and every named reference exists', () => {
  for (const name of skillDirs) {
    const body = split(read(name, 'SKILL.md')).body;
    const named = [...body.matchAll(/`(references\/[a-z0-9-]+\.md)`/g)].map((m) => m[1]).sort();
    const present = all.filter((p) => p.includes(path.join(name, 'references') + path.sep)).map((p) => `references/${path.basename(p)}`).sort();
    assert.deepEqual(named, present, name);
  }
});

test('no skill loads another, prescribes a fixed method or a minimum, or turns missing data into permission', () => {
  const rules = [
    [/\balways (use|load|call|check|take|run|search|ask)\b/i, '"always <method>"'],
    [/\bmust (call|load|use|search|check|run)\b/i, '"must <method>"'],
    [/\bat least (\d+|one|two|three) (tool|lane|call|screenshot|search|source|subagent)/i, 'a minimum count'],
    [/\bbefore (answering|responding|you answer)\b/i, 'a precondition on answering'],
    [/\brepeat until\b|\bretry until\b|\buntil (it )?pass/i, 'a retry loop'],
    [/\b(load|read|use) (the )?(fastqa-[a-z-]+) skill\b|skill:\/\/|\/fastqa:/i, 'chaining to another skill'],
    [/\ballowed-tools\b|\$ARGUMENTS|!`/i, 'host-specific execution'],
    [/\bstep 1\b|^\s*1\.\s/im, 'a numbered procedure'],
    [/\b(insert|write|create) (the )?(missing )?(data|records?) (directly )?in(to)? the database\b/i, 'a database write'],
  ];
  for (const p of all.filter((x) => lstatSync(x).isFile())) {
    const text = readFileSync(p, 'utf8');
    for (const [re, what] of rules) assert.doesNotMatch(text, re, `${path.relative(ROOT, p)}: ${what}`);
  }
});

test('neutral, generic examples: no host or company names, no real addresses or credentials', () => {
  for (const p of all.filter((x) => lstatSync(x).isFile())) {
    const text = readFileSync(p, 'utf8');
    assert.doesNotMatch(text, /https?:\/\/(?!localhost:3000\b)/, `${p}: only the placeholder localhost address`);
    assert.doesNotMatch(text, /\b(Claude|OpenCode|Codex|Anthropic|OpenAI)\b/, `${p}: host-neutral`);
    assert.doesNotMatch(text, /(api[_-]?key|password|secret|token)\s*[:=]\s*\S/i, `${p}: no credential values`);
  }
});

test('the SDK strict loader accepts the catalog as it is', async () => {
  const warnings = [];
  const catalog = await loadSkills(ROOT, { strict: true, onWarning: (w) => warnings.push(w) });
  assert.deepEqual(warnings, []);
  assert.deepEqual(catalog.entries.map((e) => e.frontmatter.name).sort(), [...SKILL_NAMES].sort());
  for (const e of catalog.entries) assert.match(e.uri, /^skill:\/\/fastqa-[a-z-]+\/SKILL\.md$/);
});

test('the package ships the folder; skill files keep LF bytes on every platform', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.ok(pkg.files.includes('skills'), 'package.json files has skills');
  assert.match(readFileSync('.gitattributes', 'utf8'), /^skills\/\*\* text eol=lf$/m);
});
