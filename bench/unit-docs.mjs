// The JSON examples people copy from the docs must be valid: every ```json block in README.md and docs/REFERENCE.md
// parses and has no duplicate keys (JSON.parse accepts those silently, but editors and schema checks flag them).
// Run with: node --test bench/unit-docs.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** Keys that appear twice in the same object. */
function duplicateKeys(text) {
  const out = []; const stack = []; let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1; while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const key = text.slice(i + 1, j); i = j + 1;
      let k = i; while (/\s/.test(text[k])) k++;
      const top = stack[stack.length - 1];
      if (text[k] === ':' && top instanceof Set) { if (top.has(key)) out.push(key); top.add(key); }
      continue;
    }
    if (c === '{') stack.push(new Set()); else if (c === '[') stack.push('array'); else if (c === '}' || c === ']') stack.pop();
    i++;
  }
  return out;
}

for (const file of ['README.md', 'docs/REFERENCE.md']) {
  test(`${file}: every JSON example parses and has no duplicate keys`, () => {
    const md = readFileSync(file, 'utf8');
    const blocks = [...md.matchAll(/```json\r?\n([\s\S]*?)```/g)];
    assert.ok(blocks.length > 0, 'no JSON examples found');
    for (const m of blocks) {
      const line = md.slice(0, m.index).split('\n').length;
      assert.doesNotThrow(() => JSON.parse(m[1]), `${file}:${line} does not parse`);
      assert.deepEqual(duplicateKeys(m[1]), [], `${file}:${line} has duplicate keys`);
    }
  });
}

// The agent guide is sent as MCP server instructions; clients may not show those, so the docs carry the same text.
test('README and the reference carry the agent guide word for word (the same text as the server instructions)', async () => {
  const { AGENT_GUIDE } = await import('../dist/guide.js');
  for (const file of ['README.md', 'docs/REFERENCE.md']) {
    const md = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    assert.ok(md.includes(AGENT_GUIDE), `${file} does not contain the agent guide of src/guide.ts`);
  }
});

test('the duplicate-key check finds a repeated key and ignores the same key in sibling objects', () => {
  assert.deepEqual(duplicateKeys('{"a":1,"b":{"a":2},"a":3}'), ['a']);
  assert.deepEqual(duplicateKeys('{"x":{"k":1},"y":{"k":2},"z":[{"k":1},{"k":2}]}'), []);
});

// The reference must not fall behind the server: a new step or setting that it does not mention is a test failure.
test('the reference lists exactly the step kinds the server accepts', async () => {
  const { STEP_KINDS } = await import('../dist/runner.js');
  const ref = readFileSync('docs/REFERENCE.md', 'utf8');
  const line = /^Step kinds: (.+)\.$/m.exec(ref)?.[1];
  assert.ok(line, 'the "Step kinds:" line');
  assert.deepEqual(line.replace(/`/g, '').split(/\s+/).sort(), [...STEP_KINDS].sort());
});

test('the reference names every FASTQA_ environment variable the server reads', async () => {
  const { readdirSync } = await import('node:fs');
  const ref = readFileSync('docs/REFERENCE.md', 'utf8');
  const files = readdirSync('src', { recursive: true }).filter((f) => String(f).endsWith('.ts'));
  const vars = new Set(files.flatMap((f) => [...readFileSync(`src/${f}`, 'utf8').matchAll(/\bFASTQA_[A-Z_]*[A-Z]\b/g)].map((m) => m[0])));
  assert.ok(vars.size >= 10, 'found the variables');
  for (const v of vars) assert.ok(ref.includes(`\`${v}`), `${v} is not in docs/REFERENCE.md`);
});
