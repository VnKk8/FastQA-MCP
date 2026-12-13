// npm run test:bun: the whole suite with the server under test on Bun (FQA-204). The test runner stays on Node; every
// suite starts FastQA through bench/lib.mjs, which runs it as `bun --bun dist/index.js` and the runtime-identity suite
// asks the operating system that the server process really is Bun. The Bun used: FASTQA_TEST_RUNTIME, else `bun` on the
// PATH.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const find = () => {
  if (process.env.FASTQA_TEST_RUNTIME) return process.env.FASTQA_TEST_RUNTIME;
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
  return undefined;
};
const bun = find();
if (!bun) { console.error('test:bun: no Bun found (set FASTQA_TEST_RUNTIME to its executable, or put bun on the PATH)'); process.exit(2); }
const version = spawnSync(bun, ['--version'], { encoding: 'utf8' }).stdout.trim();
console.log(`test:bun: the server runs on Bun ${version} (${bun})`);
const env = { ...process.env, FASTQA_TEST_RUNTIME: bun };
for (const part of ['build', 'test:core', 'test:reports', 'test:safety']) {
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', part], { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error(`test:bun: ${part} failed (exit ${r.status})`); process.exit(r.status ?? 1); }
}
console.log('test:bun: all parts passed on Bun');
