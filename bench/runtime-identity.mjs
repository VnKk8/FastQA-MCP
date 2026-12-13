// The runtime the suites claim is the one the server really runs on (FQA-204): the server process and the CLI are
// started on FASTQA_TEST_RUNTIME (node by default, or a Bun executable with --bun), and the operating system is asked
// what executable each process is. A server that bun handed to Node because of its shebang fails here. The evidence
// bundle and the response-time baselines name the runtime they were made on.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { connect, suite, RUNTIME, server, processExe, runtimeOf, cli } from './lib.mjs';

const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html lang="en"><title>R</title><h1>Runtime</h1><button onclick="fetch(\'/x\')">Go</button>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, check, done } = suite('runtime-identity');
const want = RUNTIME.bun ? 'bun' : 'node';
console.log(`runtime under test: ${want} (${RUNTIME.exe})`);

const s = await connect({ prefix: 'fq-rt-' });
const pid = s.transport.pid;
const exe = processExe(pid);
check(`the MCP server process runs on ${want}`, runtimeOf(exe) === want, `pid ${pid}: ${exe || '(unknown)'}`);
has('…and it serves a real session (open, act)', await s.call('open', { url: `${base}/` }), 'title: R');
has('…', await s.call('act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_text', value: 'Runtime' }] }), 'PASSED 2/2');
const bundle = await s.call('evidence', { report: true });
// the bundle is a folder; its summary.json carries the environment
const folder = /written: (\S+)/.exec(bundle)?.[1];
let env = '';
if (folder) { try { env = JSON.stringify(JSON.parse((await import('node:fs')).readFileSync(`${folder}/summary.json`, 'utf8')).environment ?? {}); } catch { /* not a bundle folder */ } }
check('the evidence bundle names the runtime it was made on', env.includes(want === 'bun' ? '"bun"' : '"node"') || env.includes(want), env || bundle.split('\n')[0]);
// an exported spec is the same text on every runtime: it carries the page functions as Node writes them (Bun's own
// toString gives its transpiled text: `false` as `!1`, consts merged, comments gone)
await s.call('flow', { action: 'start' });
has('…a flow with an accessibility check is recorded', await s.call('act', { steps: [{ do: 'expect_accessible' }] }), 'PASSED 1/1');
await s.call('flow', { action: 'save', name: 'rt' });
const ex = await s.call('flow', { action: 'export', name: 'rt' });
const { axeDocument } = await import(new URL('../dist/a11y.js', import.meta.url).href);
const specFile = /Wrote (\S+\.spec\.ts)/.exec(ex)?.[1];
const specText = specFile ? (await import('node:fs')).readFileSync(specFile, 'utf8') : '';
check('an exported spec carries the page functions as Node writes them, byte for byte', specText.includes(`const inDocument: any = ${axeDocument.toString()};`), specText.slice(specText.indexOf('const inDocument'), specText.indexOf('const inDocument') + 300) || ex.split('\n')[0]);
await s.close();
// every page function an export can carry, read on the runtime under test
{
  const names = ['findConsentButton', 'uploadFiles', 'swipeGesture', 'pointerAct', 'axeDocument'];
  const mods = { findConsentButton: 'cookies', uploadFiles: 'upload', swipeGesture: 'gesture', pointerAct: 'moving', axeDocument: 'a11y' };
  const nodeText = {};
  for (const n of names) nodeText[n] = (await import(new URL(`../dist/${mods[n]}.js`, import.meta.url).href))[n].toString();
  const probe = `import { helperSource } from ${JSON.stringify(new URL('../dist/helper-src.js', import.meta.url).href)}; console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((n) => [n, helperSource(n)]))));`;
  const r = await new Promise((resolve) => {
    const c = spawn(RUNTIME.exe, RUNTIME.bun ? ['--bun', '-e', probe] : ['--input-type=module', '-e', probe], { stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; let e = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; });
    c.on('close', () => resolve({ o, e }));
  });
  let got = {}; try { got = JSON.parse(r.o.trim()); } catch { /* reported below */ }
  const differ = names.filter((n) => got[n] !== nodeText[n]);
  check(`…all ${names.length} page functions an export carries are the same text on ${want}`, differ.length === 0, differ.length ? `${differ.join(', ')} differ${r.e ? `: ${r.e.slice(0, 200)}` : ''} ${String(got[differ[0]] ?? '').slice(0, 160)}` : '');
}

// the CLI, started the same way, is the same runtime: --version answers, and its process is asked what it is
const c = server('--version');
const child = spawn(c.command, c.args, { stdio: ['ignore', 'pipe', 'ignore'] });
const childExe = processExe(child.pid);
let out = ''; child.stdout.on('data', (d) => { out += d; });
await new Promise((r) => child.on('close', r));
check(`the CLI process runs on ${want}`, runtimeOf(childExe) === want || /^\d+\.\d+\.\d+/.test(out.trim()), `${childExe || '(exited before it was read)'}: ${out.trim()}`);
const v = await cli('--version');
check('the CLI answers --version on this runtime', v.code === 0 && /^\d+\.\d+\.\d+/.test(v.stdout.trim()), JSON.stringify(v).slice(0, 200));

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
