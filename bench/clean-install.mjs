// A release check, not part of npm test (it downloads Chromium): FastQA on a computer with no browser cache, and with no
// Node on the PATH when the runtime under test is Bun (FQA-203). The server downloads the browser it runs by itself
// (browsers.ts, Playwright's installer run by the runtime FastQA runs on) and then serves a page.
//   FASTQA_TEST_RUNTIME=<bun.exe> node bench/clean-install.mjs
// FASTQA_CLEAN_BROWSERS=<folder> starts from a cache an earlier run filled (the case "Bun alone, browser already there").
import http from 'node:http';
import { mkdtempSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { suite, server, RUNTIME, processExe, runtimeOf } from './lib.mjs';

const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<!doctype html><title>Clean</title><h1>Clean install</h1>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const { check, has, done } = suite('clean-install');
const given = process.env.FASTQA_CLEAN_BROWSERS;
const browsers = given || mkdtempSync(path.join(tmpdir(), 'fq-browsers-'));
// the PATH holds the runtime's own folder and the system's, never a Node
const sys = (process.env.PATH ?? '').split(path.delimiter).filter((p) => /windows|system32|\/usr\/bin|\/bin$/i.test(p) && !/node/i.test(p));
// FASTQA_CLEAN_WITH_NODE=1 adds the Node that runs the tests (the Bun case where a Node is on the PATH)
const PATH = [path.dirname(RUNTIME.exe), ...(process.env.FASTQA_CLEAN_WITH_NODE ? [path.dirname(process.execPath)] : []), ...sys].join(path.delimiter);
const s = server();
const t = new StdioClientTransport({ ...s, env: { ...process.env, PATH, Path: PATH, PLAYWRIGHT_BROWSERS_PATH: browsers, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-clean-')) }, stderr: 'pipe' });
let err = ''; t.stderr?.on('data', (d) => { err += d; });
const c = new Client({ name: 'clean', version: '0' });
const t0 = Date.now();
await c.connect(t);
check(`the server runs on ${RUNTIME.bun ? 'bun' : 'node'}`, runtimeOf(processExe(t.pid)) === (RUNTIME.bun ? 'bun' : 'node'), processExe(t.pid));
const open = () => c.callTool({ name: 'open', arguments: { url: `http://127.0.0.1:${srv.address().port}/` } }, { timeout: 600_000 });
let r = await open();
// A slow network can outlast the first open. Exercise the documented retry
// on the same connection only when requested, preserving the first result.
for (let retry = 1; process.env.FASTQA_CLEAN_RETRY === '1' && retry <= 3 && /still being downloaded/.test(r.content?.[0]?.text ?? ''); retry++) {
  console.log('The browser is still downloading after', Math.round((Date.now() - t0) / 1000), 's. Retrying open', retry);
  r = await open();
}
const text = r.content.map((x) => x.text ?? '').join('\n');
const said = text.split('\n').filter((l) => /browser/.test(l)).join(' | ') || err.slice(0, 300);
if (given) {
  has('open works with the browser already in the cache', text, 'title: Clean');
  check('…it runs that Chromium, with nothing downloaded', !/installed Chrome|downloaded first|was not on this computer/.test(text) && !/download/i.test(err), said || '(no browser line)');
} else {
  has('open works after the browser was downloaded into the empty cache', text, 'title: Clean');
  const got = readdirSync(browsers);
  check('…the Chromium it runs is now in the cache', got.some((d) => /^chromium/.test(d)), got.join(', '));
  check('…and it says it downloaded it', /downloaded first|was not on this computer/.test(text) || /download/i.test(err), said);
}
console.log(`browser: ${said}\nstderr: ${err.replace(/\s+/g, ' ').slice(0, 600)}\ncache: ${browsers}`);
const nodeOnPath = PATH.split(path.delimiter).some((d) => d && (existsSync(path.join(d, 'node.exe')) || existsSync(path.join(d, 'node'))));
console.log(`(${Math.round((Date.now() - t0) / 1000)} s; a Node on the PATH: ${nodeOnPath})`);
await c.callTool({ name: 'close', arguments: {} }).catch(() => {}); await c.close();
srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
