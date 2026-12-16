// FastQA's Agent Skills over the wire (1.3.0): the real server process, the SDK's own Skills client, both protocol eras.
// What a host sees (capability, skills/list, skills/get, resources/list), what it reads (exact bytes, digests), what it
// cannot read (other files, traversal, other schemes), what a client that does not use skills sees (the eight tools,
// unchanged), and what happens when the packaged catalog is missing or broken (the tools, no half extension).
import { Client } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SkillsClient, SKILLS_EXTENSION_ID } from '@modelcontextprotocol/client/ext/skills';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DIST, RUNTIME } from './lib.mjs';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

const PKG = path.resolve(path.dirname(DIST), '..');
const SKILLS = path.join(PKG, 'skills');
const NAMES = ['fastqa-adaptive-investigation', 'fastqa-business-understanding', 'fastqa-execution', 'fastqa-interactive', 'fastqa-parallelism', 'fastqa-qa-intelligence', 'fastqa-reproducibility', 'fastqa-verification'];
const TOOLS = ['act', 'audit', 'close', 'evidence', 'flow', 'open', 'screenshot', 'snapshot'];
const filesOf = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]));
const sha = (b) => 'sha256:' + createHash('sha256').update(b).digest('hex');

async function start({ dist = DIST, era } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-skills-'));
  const t = new StdioClientTransport({ command: RUNTIME.exe, args: RUNTIME.args(dist), cwd: tmpdir(), env: { ...process.env, FASTQA_DIR: dir }, stderr: 'pipe' });
  const stderr = []; t.stderr?.on('data', (d) => stderr.push(String(d)));
  const c = new Client({ name: 'skills-test', version: '0' }, era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
  await c.connect(t);
  return { c, stderr, dir, close: () => c.close() };
}

for (const era of ['modern', 'legacy']) {
  console.log(`\n# a host that uses skills (${era} protocol)`);
  const s = await start({ era });
  const caps = s.c.getServerCapabilities();
  ok(!!caps?.extensions?.[SKILLS_EXTENSION_ID], 'the server declares the Skills extension', JSON.stringify(caps?.extensions));
  const v = s.c.getNegotiatedProtocolVersion();
  ok(era === 'modern' ? v === '2026-07-28' : /^2025-/.test(v ?? ''), `negotiated ${v}`);
  const sk = new SkillsClient(s.c);
  ok(sk.supported, 'the SDK client sees the extension');
  const { skills, invalid } = await sk.list();
  ok(invalid.length === 0, 'no invalid entries');
  const raw = await s.c.request({ method: 'skills/list', params: {} }, z.object({ skills: z.array(z.unknown()) }).passthrough());
  ok(raw.skills.length === 8, 'a raw skills/list request is answered with the eight entries');
  ok(JSON.stringify(skills.map((x) => x.frontmatter.name).sort()) === JSON.stringify(NAMES), 'exactly the eight skills are listed', skills.map((x) => x.frontmatter.name).join(','));
  for (const entry of skills) {
    const name = entry.frontmatter.name;
    ok(entry.uri === `skill://${name}/SKILL.md`, `${name}: its SKILL.md URI`, entry.uri);
    const onDisk = filesOf(path.join(SKILLS, name)).sort();
    ok(JSON.stringify(entry.resources.map((r) => r.uri.replace(`skill://${name}/`, '')).sort()) === JSON.stringify(onDisk), `${name}: the entry lists exactly its files`);
    for (const r of entry.resources) {
      const rel = r.uri.replace(`skill://${name}/`, '');
      const bytes = readFileSync(path.join(SKILLS, name, rel));
      ok(r.digest === sha(bytes) && r.size === bytes.length, `${name}/${rel}: digest and size match the package bytes`);
      const file = await sk.read(entry, rel);
      ok(file.verified && Buffer.from(file.bytes).equals(bytes), `${name}/${rel}: read and verified by the SDK client`);
    }
    const got = await sk.get(entry.uri);
    ok(got.skill.uri === entry.uri, `${name}: skills/get returns it`);
  }
  // resources: the run view stays; the skills' SKILL.md files are listed by the SDK (for hosts that browse resources)
  const res = await s.c.listResources();
  const uris = res.resources.map((r) => r.uri);
  ok(uris.some((u) => u.startsWith('ui://')), 'resources/list still has the run view');
  ok(uris.filter((u) => u.startsWith('skill://')).length === 8 && uris.filter((u) => u.startsWith('skill://')).every((u) => u.endsWith('/SKILL.md')), 'resources/list adds only the eight SKILL.md files', uris.join(' '));
  // what cannot be read
  const refused = async (uri) => { try { await s.c.readResource({ uri }); return false; } catch { return true; } };
  for (const uri of [
    'skill://fastqa-execution/../../package.json', 'skill://fastqa-execution/%2e%2e/%2e%2e/package.json', 'skill://fastqa-execution/..%2f..%2fpackage.json',
    'skill://../dist/index.js', 'skill://fastqa-unknown/SKILL.md', 'skill://fastqa-execution/references', 'skill://fastqa-execution/missing.md',
    'skill:///C:/Windows/win.ini', 'skill://%2Fetc%2Fpasswd', 'file:///etc/passwd', 'skill://fastqa-execution/SKILL.md/../../../package.json',
  ]) ok(await refused(uri), `refused: ${uri}`);
  // the tools are the same eight, and a tool still works after skills were read
  const tools = (await s.c.listTools()).tools.map((t) => t.name).sort();
  ok(JSON.stringify(tools) === JSON.stringify(TOOLS), 'the same eight tools', tools.join(','));
  const ev = await s.c.callTool({ name: 'evidence', arguments: { view: 'config' } });
  ok(!ev.isError, 'a tool call works after the skills were read');
  ok(!s.stderr.join('').includes('Agent Skills are not available'), 'no catalog diagnostic on stderr');
  await s.close();
}

console.log('\n# a client that does not use skills');
{
  const s = await start({ era: 'legacy' });
  const tools = (await s.c.listTools()).tools.map((t) => t.name).sort();
  ok(JSON.stringify(tools) === JSON.stringify(TOOLS), 'lists the eight tools and nothing else');
  const r = await s.c.callTool({ name: 'evidence', arguments: { view: 'config' } });
  ok(!r.isError, 'calls tools as before');
  ok((s.c.getInstructions() ?? '').startsWith('Work like an evidence-driven QA engineer with fastqa.'), 'receives the same server instructions');
  await s.close();
}

console.log('\n# a missing or broken catalog: the tools, without the extension');
const cases = {
  'missing folder': (root) => rmSync(path.join(root, 'skills'), { recursive: true, force: true }),
  'invalid frontmatter': (root) => { const f = path.join(root, 'skills', 'fastqa-execution', 'SKILL.md'); writeFileSync(f, readFileSync(f, 'utf8').replace(/^name: .*$/m, 'name: Not Valid')); },
  'a ninth skill': (root) => { cpSync(path.join(root, 'skills', 'fastqa-execution'), path.join(root, 'skills', 'fastqa-extra'), { recursive: true }); const f = path.join(root, 'skills', 'fastqa-extra', 'SKILL.md'); writeFileSync(f, readFileSync(f, 'utf8').replace(/^name: .*$/m, 'name: fastqa-extra')); },
  'one skill missing': (root) => rmSync(path.join(root, 'skills', 'fastqa-verification'), { recursive: true, force: true }),
};
for (const [label, mutate] of Object.entries(cases)) {
  // the copy sits inside the package folder so that its bare imports resolve to the same node_modules
  const root = mkdtempSync(path.join(PKG, '.skills-case-'));
  try {
    cpSync(path.join(PKG, 'dist'), path.join(root, 'dist'), { recursive: true });
    cpSync(SKILLS, path.join(root, 'skills'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), readFileSync(path.join(PKG, 'package.json')));
    mutate(root);
    const s = await start({ dist: path.join(root, 'dist', 'index.js') });
    const caps = s.c.getServerCapabilities();
    ok(!caps?.extensions?.[SKILLS_EXTENSION_ID], `${label}: no Skills extension is declared`);
    let code; try { await s.c.request({ method: 'skills/list', params: {} }, z.object({ skills: z.array(z.unknown()) }).passthrough()); } catch (e) { code = e?.code; }
    ok(code === -32601, `${label}: skills/list is not served (method not found)`, String(code));
    const uris = (await s.c.listResources()).resources.map((r) => r.uri);
    ok(!uris.some((u) => u.startsWith('skill://')), `${label}: no skill resources are listed`);
    const tools = (await s.c.listTools()).tools.map((t) => t.name).sort();
    ok(JSON.stringify(tools) === JSON.stringify(TOOLS), `${label}: the eight tools are served`);
    const r = await s.c.callTool({ name: 'evidence', arguments: { view: 'config' } });
    ok(!r.isError, `${label}: a tool call works`);
    const err = s.stderr.join('');
    ok(/Agent Skills are not available in this server/.test(err), `${label}: one diagnostic line on stderr`, JSON.stringify(err.slice(0, 300)));
    ok(!err.includes(root) && !err.includes(tmpdir()), `${label}: the diagnostic names no path`, JSON.stringify(err.slice(0, 300)));
    await s.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
