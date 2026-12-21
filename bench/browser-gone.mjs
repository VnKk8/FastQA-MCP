// The browser goes away while lanes are at work (a crash, or its process ended from outside). Every call must still be
// answered, no lane may be left waiting behind a call that never ends, and every lane must open again afterwards.
// The case that was found: a browser ended at the moment a lane's page was being made left that open unanswered for
// good, and every later call of the lane (act, screenshot, close, open {fresh}) queued behind it.
// Eight lanes open a page afresh at the same moment and the browser's main process is ended a few milliseconds into
// it, round after round, so that the end falls on every part of the opening; between rounds the lanes act, so that it
// also falls on steps and screenshots. Only the browser processes started by this server are ended.
// Run: npm run build && node bench/browser-gone.mjs
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { connect, suite } from './lib.mjs';

const { check, done } = suite('browser-gone');
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROUNDS = Number(process.env.FASTQA_GONE_ROUNDS || 24);
/** the longest a call may take here: far above the bound of a call (17 s with the default wait), far below "for good" */
const ANSWER_MS = 45_000;

const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><html lang="en"><title>Start</title><link rel="icon" href="data:,"><main><h1>Start</h1><button onclick="document.title=\'Went\'">Go</button></main></html>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;

const s = await connect({ prefix: 'fq-gone-', env: { FASTQA_HEADLESS: '1' } });
const serverPid = s.transport.pid;

/** the browser main processes this server started: its own children whose program is a Chromium (their renderers are children of theirs) */
async function browsers() {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(serverPid)}" | Select-Object ProcessId,Name | ConvertTo-Json -Compress`], { encoding: 'utf8', windowsHide: true });
      const all = stdout.trim() ? JSON.parse(stdout) : []; return (Array.isArray(all) ? all : [all]).filter((p) => /chrom|headless/i.test(p.Name ?? '')).map((p) => p.ProcessId);
    }
    const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', maxBuffer: 32 << 20 });
    return stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m && Number(m[2]) === serverPid && /chrom|headless/i.test(m[3])).map((m) => Number(m[1]));
  } catch { return undefined; }
}

const unanswered = []; let calls = 0; let slowest = 0; const unnamed = []; let named = 0;
/** a call with its answer, or '' when none came in ANSWER_MS (the server is asked nothing else about it) */
const call = async (lane, name, args = {}) => {
  calls++; const t = Date.now();
  try {
    const r = await s.c.callTool({ name, arguments: { ...args, lane } }, { timeout: ANSWER_MS });
    slowest = Math.max(slowest, Date.now() - t);
    const out = r.content.map((x) => (x.type === 'text' ? x.text : '')).join('\n');
    // what an act answers in a named lane says whose it is: the lane and its session (an error names the lane it lacks)
    if (name === 'act' && !r.isError) { if (new RegExp(`\\u00b7 lane ${lane} \\(S-[0-9a-f]+\\)`).test(out)) named++; else unnamed.push(`${lane}: ${out.split('\n')[0].slice(0, 120)}`); }
    return (r.isError ? 'ERROR ' : '') + out;
  } catch (e) { unanswered.push(`${lane} ${name} ${JSON.stringify(args).slice(0, 60)}: ${String(e).slice(0, 80)}`); return ''; }
};
const LANES = Array.from({ length: 8 }, (_, i) => `g-${i}`);

try {
  // a first round without a fault: the control, and the browser is there to be found
  const first = await Promise.all(LANES.map((l) => call(l, 'open', { url, fresh: true })));
  check('control: eight lanes open', first.every((t) => t.includes('title: Start')), first.find((t) => !t.includes('title: Start')));
  const found = await browsers();
  if (!found?.length) {
    check('the browser this server started can be found from outside (without it nothing is tested here)', false, `children of ${serverPid}: ${JSON.stringify(found)}`);
  } else {
    let ended = 0;
    for (let round = 0; round < ROUNDS && unanswered.length === 0; round++) {
      let pids = await browsers();
      // every lane makes its page anew at the same moment…
      const opens = LANES.map((l) => call(l, 'open', { url, fresh: true }));
      // …and the browser ends a little into it: 0 to 230 ms, another point of the opening each round
      await sleep((round * 37) % 240);
      // (no browser when the round began: the one before ended it, and these opens start the next; that one is ended)
      if (!pids?.length) pids = await browsers();
      for (const p of pids ?? []) { try { process.kill(p); ended++; } catch { /* gone already */ } }
      await Promise.all(opens);
      // the lanes go on at once: steps and screenshots meet the dead browser, or the one that is started next
      await Promise.all(LANES.map((l, i) => (i % 2 ? call(l, 'act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_title', value: 'Went' }] }) : call(l, 'screenshot', i % 4 ? {} : { visual: true }))));
      // on odd rounds the browser ends a second time, now under the steps of lanes that opened again
      if (round % 2) {
        const again = LANES.map((l) => call(l, 'open', { url, fresh: true }).then(() => call(l, 'act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_title', value: 'Went' }] })));
        await sleep(120 + (round * 53) % 400);
        for (const p of (await browsers()) ?? []) { try { process.kill(p); ended++; } catch { /* gone already */ } }
        await Promise.all(again);
      }
    }
    // how often a browser was there to be ended depends on the machine (a round may begin with none, and the next one
    // may not be up yet when its turn comes): what is asked is that the fault was met many times, in half the rounds at least
    check(`the browser was ended ${ended} times while lanes were opening and acting`, ended >= ROUNDS / 2, `${ended} ended in ${ROUNDS} rounds`);
    check(`every answer of an act that is no error names its lane and session (${named} did)`, unnamed.length === 0 && named > 0, `${unnamed.length} did not:\n${[...new Set(unnamed)].slice(0, 6).join('\n')}`);
    check('every call was answered', unanswered.length === 0, `${unanswered.length} of ${calls} calls got no answer in ${ANSWER_MS / 1000} s:\n${unanswered.slice(0, 8).join('\n')}`);
    // afterwards, with the browser left alone: every lane opens and acts again, each with its own session
    // (an open that meets the browser of the last round while it is still going down is told to open again, and does)
    let told = 0;
    const reopened = await Promise.all(LANES.map(async (l) => { const t = await call(l, 'open', { url, fresh: true }); if (!/^ERROR the browser closed while the page was being opened[^\n]*: open again$/.test(t)) return t; told++; return call(l, 'open', { url, fresh: true }); }));
    check(`afterwards every lane opens again (${told} of 8 on the second try, as their error said)`, reopened.every((t) => t.includes('title: Start')), reopened.map((t, i) => `${LANES[i]}: ${t.split('\n')[0].slice(0, 120) || 'no answer'}`).filter((_, i) => !reopened[i].includes('title: Start')).join('\n'));
    const acted = await Promise.all(LANES.map((l) => call(l, 'act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_title', value: 'Went' }] })));
    check('…and acts, and its result names the lane and its session', acted.every((t, i) => t.startsWith('PASSED 2/2') && new RegExp(`\\u00b7 lane ${LANES[i]} \\(S-[0-9a-f]+\\)`).test(t)), acted.map((t, i) => `${LANES[i]}: ${t.split('\n')[0].slice(0, 140) || 'no answer'}`).join('\n'));
    const closed = await Promise.all(LANES.map((l) => call(l, 'close')));
    check('…and closes', closed.every((t) => /^closed lane g-\d/.test(t)), closed.map((t) => t.split('\n')[0].slice(0, 100) || 'no answer').join('\n'));
    // no place was lost: eight sessions fit again
    const fresh = await Promise.all(LANES.map((_, i) => call(`again-${i}`, 'open', { url })));
    check('no place was lost: eight new lanes open', fresh.every((t) => t.includes('title: Start')), fresh.map((t) => t.split('\n')[0].slice(0, 160) || 'no answer').filter((t) => !t.includes('url:')).join('\n'));
    check(`no call took longer than the bound of a call allows (slowest ${slowest} ms)`, slowest < 25_000, `${slowest} ms`);
  }
} finally {
  await Promise.race([s.c.close().catch(() => {}), sleep(8000)]);
  srv.close();
}
process.exit(done() ? 1 : 0);
