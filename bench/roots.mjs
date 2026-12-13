// Roots (where .fastqa lives, dirs.ts): a server that a client starts outside any project (its home folder, a drive's
// root, an app's or a package cache's folder: Claude Desktop starts servers so) asks the client once for its roots and
// keeps flows, reports and config in the project it names. Only then: FASTQA_DIR, a .fastqa in the working folder,
// FASTQA_ROOTS=off or a working folder that is a project keep things where they were; a root that is not a folder is
// not taken. Both protocol eras: 2025 (roots/list during the call) and 2026-07-28 (input_required, the call sent again).
import http from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { suite, server as serverCmd } from './lib.mjs';

const { check, has, done } = suite('roots');
const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<!doctype html><html lang="en"><title>Roots</title><button>Go</button></html>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;
const textOf = (r) => (r.content ?? []).map((x) => x.text ?? '').join('\n');

/** A fresh layout: a working folder that is no project (a package cache's), and a project folder. */
function layout(cwdKind = 'cache') {
  const top = mkdtempSync(path.join(tmpdir(), 'fq-roots-'));
  const cwd = cwdKind === 'cache' ? path.join(top, 'node_modules', 'fastqa-mcp') : path.join(top, 'work');
  const project = path.join(top, 'project');
  mkdirSync(cwd, { recursive: true }); mkdirSync(project, { recursive: true });
  return { top, cwd, project };
}
/** meta: per-request metadata sent with every call (as Claude Desktop sends it). */
async function run({ modern, roots, cwd, env = {}, rootUri, meta }) {
  const c = new Client({ name: 'roots-test', version: '0' }, { ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}), capabilities: roots ? { roots: {} } : {} });
  let asked = 0;
  if (roots) c.setRequestHandler('roots/list', async () => { asked++; return { roots: [{ uri: rootUri, name: 'project' }] }; });
  const s = serverCmd();
  const base0 = { ...process.env }; delete base0.FASTQA_DIR; delete base0.FASTQA_ROOTS;
  await c.connect(new StdioClientTransport({ ...s, cwd, env: { ...base0, ...env }, stderr: 'ignore' }));
  const call = (name, args) => c.callTool({ name, arguments: args, ...(meta ? { _meta: meta } : {}) });
  const open = textOf(await call('open', { url: base }));
  await call('flow', { action: 'start' });
  await call('act', { steps: [{ do: 'click', target: 'Go' }] });
  await call('flow', { action: 'save', name: 'r' });
  await call('open', { url: base });
  await call('close', {}); await c.close();
  return { open, asked: () => asked };
}
const saved = (dir) => existsSync(path.join(dir, '.fastqa', 'flows', 'r.json'));

for (const [era, modern] of [['2026-07-28', true], ['2025', false]]) {
  const L = layout();
  const r = await run({ modern, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href });
  check(`${era}: started outside a project, the server keeps its files in the root the client names`, saved(L.project) && !saved(L.cwd), `project ${saved(L.project)}, cwd ${saved(L.cwd)}`);
  check(`${era}: …asked once for the whole session`, r.asked() === 1, `asked ${r.asked()}`);
  has(`${era}: …and the first open says where the files go`, r.open, `files: ${path.join(L.project, '.fastqa')}`);
}
{
  // Claude Desktop: roots declared at initialize (2025-11-25), each call sent with metadata naming 2026-07-28 and only
  // the tasks extension. What it declared holds, and it is asked the 2025 way, during the call.
  const L = layout();
  const r = await run({ modern: false, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href, meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } } });
  check('a 2025 client whose calls carry per-request capabilities without roots is still asked, once, and its root is used', saved(L.project) && !saved(L.cwd) && r.asked() === 1, `project ${saved(L.project)}, asked ${r.asked()}`);
}
{
  // a working folder outside any project where FastQA cannot write (Claude Desktop starts servers in C:\Windows\System32),
  // and a client that names no project: the files go to .fastqa in the home folder, and the first open says so. Here the
  // folder cannot be used because .fastqa in it is a file; the home folder is a temporary one.
  const L = layout();
  writeFileSync(path.join(L.cwd, '.fastqa'), 'not a folder');
  const home = path.join(L.top, 'home'); mkdirSync(home, { recursive: true });
  const r = await run({ modern: false, roots: false, cwd: L.cwd, env: { HOME: home, USERPROFILE: home } });
  check('a working folder FastQA cannot use, outside any project: the files go to .fastqa in the home folder', saved(home), `home ${saved(home)}`);
  has('…and the first open says where they go, and why', r.open, `files: ${path.join(home, '.fastqa')} (this server started in ${L.cwd}, where it cannot write, and the client named no project folder)`);
}
if (process.platform !== 'win32' && process.getuid?.() !== 0) {
  // the same with a folder that cannot be written (on Windows that takes an ACL; Claude Desktop's case was checked live)
  const L = layout();
  const home = path.join(L.top, 'home'); mkdirSync(home, { recursive: true });
  chmodSync(L.cwd, 0o555);
  const r = await run({ modern: false, roots: false, cwd: L.cwd, env: { HOME: home, USERPROFILE: home } });
  chmodSync(L.cwd, 0o755);
  check('…also when the working folder is read-only', saved(home), `home ${saved(home)}`);
}
{
  const L = layout();
  await run({ modern: true, roots: false, cwd: L.cwd });
  check('a client without roots: the files stay in the working folder, as before', saved(L.cwd) && !saved(L.project), '');
}
{
  const L = layout(); const own = path.join(L.top, 'own');
  const r = await run({ modern: true, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href, env: { FASTQA_DIR: own } });
  check('FASTQA_DIR wins: the client is not asked', r.asked() === 0 && existsSync(path.join(own, 'flows', 'r.json')), `asked ${r.asked()}`);
}
{
  const L = layout(); mkdirSync(path.join(L.cwd, '.fastqa'));
  const r = await run({ modern: true, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href });
  check('a .fastqa in the working folder is kept: the client is not asked', r.asked() === 0 && saved(L.cwd), `asked ${r.asked()}`);
}
{
  const L = layout('project');
  const r = await run({ modern: true, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href });
  check('a working folder that is a project: the client is not asked', r.asked() === 0 && saved(L.cwd), `asked ${r.asked()}`);
}
{
  const L = layout();
  const r = await run({ modern: true, roots: true, cwd: L.cwd, rootUri: pathToFileURL(L.project).href, env: { FASTQA_ROOTS: 'off' } });
  check('FASTQA_ROOTS=off: the client is not asked', r.asked() === 0 && saved(L.cwd), `asked ${r.asked()}`);
}
{
  const L = layout(); const notDir = path.join(L.top, 'file.txt'); writeFileSync(notDir, 'x');
  const r = await run({ modern: true, roots: true, cwd: L.cwd, rootUri: pathToFileURL(notDir).href });
  check('a root that is not a folder is not taken: the working folder, as before', r.asked() === 1 && saved(L.cwd) && !saved(L.project), `asked ${r.asked()}`);
  const L2 = layout();
  const r2 = await run({ modern: true, roots: true, cwd: L2.cwd, rootUri: 'https://example.com/project' });
  check('…nor one that is not a file: address', r2.asked() === 1 && saved(L2.cwd), `asked ${r2.asked()}`);
}

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
