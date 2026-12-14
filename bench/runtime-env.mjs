// The same environment on Node and Bun (FQA-205): a project's .env in the working directory never reaches FastQA. Node
// never reads it; Bun does by itself, and FastQA removes what came from it (runtime-env.ts) and says so. A value the MCP
// client sets itself is kept. Run on the runtime under test (FASTQA_TEST_RUNTIME).
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { suite, server, RUNTIME } from './lib.mjs';

const { check, done } = suite('runtime-env');
const dir = mkdtempSync(path.join(tmpdir(), 'fq-dotenv-'));
writeFileSync(path.join(dir, '.env'), 'FASTQA_COOKIES=bogus-from-dotenv\nPLAYWRIGHT_DOWNLOAD_HOST=http://127.0.0.1:9\nFASTQA_VAR_password="dotenv-secret"\n');
writeFileSync(path.join(dir, '.env.local'), 'FASTQA_TIMEOUT_MS=1\n');
const run = (env = {}) => new Promise((resolve) => {
  const s = server('--version');
  const base = { ...process.env }; for (const k of ['FASTQA_COOKIES', 'PLAYWRIGHT_DOWNLOAD_HOST', 'FASTQA_VAR_password', 'FASTQA_TIMEOUT_MS']) delete base[k];
  const c = spawn(s.command, s.args, { cwd: dir, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => resolve({ code, out, err }));
});
const a = await run();
check('a .env in the working directory does not set FastQA\'s settings (no FASTQA_COOKIES from it is read)', !/FASTQA_COOKIES="bogus-from-dotenv" is ignored/.test(a.err), a.err);
if (RUNTIME.bun) check('…on Bun, FastQA says which variables it ignored', /on Bun, 4 variables that Bun loaded from \.env files/.test(a.err) && /PLAYWRIGHT_DOWNLOAD_HOST/.test(a.err), a.err);
else check('…on Node nothing is said: Node reads no .env', !/on Bun/.test(a.err), a.err);
const b = await run({ FASTQA_COOKIES: 'reject' });
check('a value the client sets itself is kept (the client\'s, not the file\'s)', !/FASTQA_COOKIES/.test(b.err.match(/\(([^)]*)\)/)?.[1] ?? ''), b.err);
check('--version still answers', /^\d+\.\d+\.\d+/.test(a.out.trim()), JSON.stringify(a));

// Which variables came from a .env file is read from the operating system, never guessed from values (FQA-223): a
// variable the client sets is kept even when a .env file gives the same value, and one a file builds from another
// (${VAR}) is removed like any other. BUN_OPTIONS=--no-env-file (as an MCP client's env can set) makes Bun read none.
const dir2 = mkdtempSync(path.join(tmpdir(), 'fq-dotenv2-'));
writeFileSync(path.join(dir2, '.env'), 'FASTQA_VAR_same=alpha-1\nFASTQA_VAR_exp=${FASTQA_VAR_same}-x\n');
const run2 = (env = {}) => new Promise((resolve) => {
  const s = server('--version');
  const base = { ...process.env }; for (const k of ['FASTQA_VAR_same', 'FASTQA_VAR_exp', 'BUN_OPTIONS']) delete base[k];
  const c = spawn(s.command, s.args, { cwd: dir2, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; c.stderr.on('data', (d) => { err += d; });
  c.on('close', () => resolve(err));
});
const same = await run2({ FASTQA_VAR_same: 'alpha-1' });
const listed = same.match(/ignored \(([^)]*)\)/)?.[1] ?? '';
if (RUNTIME.bun) {
  check('a variable the client sets is kept when a .env file gives the same value', !/FASTQA_VAR_same/.test(listed), same);
  check('…one a .env file builds from another is removed', /FASTQA_VAR_exp/.test(listed), same);
  check('with BUN_OPTIONS=--no-env-file Bun reads no .env and nothing is said', !/on Bun/.test(await run2({ FASTQA_VAR_same: 'alpha-1', BUN_OPTIONS: '--no-env-file' })));
} else check('…on Node nothing is said about either', !/on Bun/.test(same), same);

// Playwright removes the browser's profile folder with fs.promises.rm({ maxRetries: 10 }) (and a folder of its own with
// rmSync({ maxRetries: 5 })): on Windows a file another program holds (antivirus, indexer) makes the first try fail, and
// Node tries again. Bun 1.4.5 ignores maxRetries, so every such close left a profile folder behind. Here a file is held
// for a while, then released, and both removals must succeed on the runtime under test, with FastQA's environment loaded.
if (process.platform === 'win32') {
  const probe = (kind, holdMs) => {
    const d = mkdtempSync(path.join(tmpdir(), `fq-rm-${kind}-`));
    const f = path.join(d, 'held.tmp'); writeFileSync(f, 'x'); writeFileSync(path.join(d, 'other.txt'), 'y');
    const envUrl = new URL('../dist/runtime-env.js', import.meta.url).href;
    // the call as Playwright makes it: the default export of node:fs (as its bundle requires "fs"), .promises.rm
    const code = `await import(${JSON.stringify(envUrl)}); const fs = (await import('node:fs')).default; const r = await fs.promises.rm(${JSON.stringify(d)}, { recursive: true, force: true, maxRetries: 10 }).then(() => 'ok', (e) => e.code); console.log(r, fs.existsSync(${JSON.stringify(d)}));`;
    return new Promise((resolve) => {
      const lock = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${f}','Open','ReadWrite','None'); 'locked'; Start-Sleep -Milliseconds ${holdMs}; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'] });
      lock.stdout.once('data', () => {
        const c = spawn(RUNTIME.exe, RUNTIME.bun ? ['--bun', '--no-env-file', '-e', code] : ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
        let o = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; });
        c.on('close', () => { lock.kill(); resolve(o.trim()); });
      });
    });
  };
  const ra = await probe('async', 1500);
  check('a folder with a file another program holds for a moment is removed by rm({ maxRetries }) once it is let go', ra === 'ok false', ra);
  // (Playwright's rmSync({ maxRetries: 5 }) runs only when it force-kills a browser at exit; there Node 24 gives up on a
  // held file too (EPERM), so the runtimes already behave alike and it is not checked here)
}
process.exit(done() ? 1 : 0);
