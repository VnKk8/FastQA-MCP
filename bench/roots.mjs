// Roots (where .fastqa lives, dirs.ts): a server that a client starts outside any project (its home folder, a drive's
// root, an app's or a package cache's folder: Claude Desktop starts servers so) asks the client once for its roots and
// keeps flows, reports and config in the project it names. Only then: FASTQA_DIR, a .fastqa in the working folder,
// FASTQA_ROOTS=off or a working folder that is a project keep things where they were; a root that is not a folder is
// not taken. Both protocol eras: 2025 (roots/list during the call) and 2026-07-28 (input_required, the call sent again).
import http from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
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
async function run({ modern, roots, cwd, env = {}, rootUri }) {
  const c = new Client({ name: 'roots-test', version: '0' }, { ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}), capabilities: roots ? { roots: {} } : {} });
  let asked = 0;
  if (roots) c.setRequestHandler('roots/list', async () => { asked++; return { roots: [{ uri: rootUri, name: 'project' }] }; });
  const s = serverCmd();
  const base0 = { ...process.env }; delete base0.FASTQA_DIR; delete base0.FASTQA_ROOTS;
  await c.connect(new StdioClientTransport({ ...s, cwd, env: { ...base0, ...env }, stderr: 'ignore' }));
  const open = textOf(await c.callTool({ name: 'open', arguments: { url: base } }));
  await c.callTool({ name: 'flow', arguments: { action: 'start' } });
  await c.callTool({ name: 'act', arguments: { steps: [{ do: 'click', target: 'Go' }] } });
  await c.callTool({ name: 'flow', arguments: { action: 'save', name: 'r' } });
  await c.callTool({ name: 'open', arguments: { url: base } });
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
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
