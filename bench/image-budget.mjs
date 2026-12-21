// N144-03: image work under several lanes at once, retired pages that still drain, and a helper browser whose start
// never settles (R83, R84). bench/image-work.mjs (R67-R69) stays as it is; this file goes beyond its schedules.
// Run: node --test bench/image-budget.mjs (uses the built dist/; FASTQA_TEST_DIST=<folder>/dist/index.js runs another build).
//
// The budget, written down before the measurement, for one application browser and L lanes (8 is the most that is
// supported), counting the generations of the kept page that are retired and still draining:
//   caller leases      <= L               a lane makes one image call at a time
//   physical jobs      <= L * (LEFT_MAX + 2) = 48 at L = 8
//                                          each lane: its own job, and in a retired page it keeps open with its own
//                                          waiting call, at most LEFT_MAX + 1 jobs left behind by cancelled calls
//   open contexts      <= L + 2           the kept page, one retired page per lane that keeps it open, one being made
//   retired, still open<= L
//   compute timers     <= jobs + contexts + 2   one bound per job, one idle time per page, the helper's and a making
//   helper processes   <= 1 at rest, and while starts hang at most the given-up starts the code allows
//   cancelled callers  return within 250 ms of the cancellation; everything drains within the work bound + 3 s
// LEFT_MAX (4) is a bound per generation; it is not used here as the global number.
//
// Barriers are promises the test controls. The watchdog (node:timers/promises and node:test) does not use the timers the
// code under test uses, which the test counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const dist = process.env.FASTQA_TEST_DIST ? pathToFileURL(dirname(resolve(process.env.FASTQA_TEST_DIST)) + '/').href : new URL('../dist/', import.meta.url).href;
const { withImagePage, stopCompute, jpegSize } = await import(dist + 'compute.js');
const { samePixels } = await import(dist + 'visual-watch.js');
const { launch } = await import(dist + 'session.js');

const LEFT_MAX = 4;
const budget = (L) => ({ leases: L, jobs: L * (LEFT_MAX + 2), contexts: L + 2, retired: L });

const unhandled = [];
process.on('unhandledRejection', (e) => { unhandled.push(e); });

// ---------------------------------------------------------------- test-only instrumentation
// Helper browsers: every internal launch goes through chromium.launch; the test tags its command line (Chromium ignores
// a switch it does not know) to count the processes by the parent process id of this test, and can make a start hang.
const TAG = '--fastqa-test-helper';
const ownLaunch = chromium.launch.bind(chromium);
const drv = { mode: 'real', hung: [], launches: 0, tag: true };
const helpers = new Set();
const track = (b) => { helpers.add(b); b.once('disconnected', () => helpers.delete(b)); return b; };
chromium.launch = function (o = {}) {
  const opts = drv.tag ? { ...o, args: [...(o.args ?? []), TAG] } : o;
  if (!drv.tag) return ownLaunch(opts);
  drv.launches++;
  if (drv.mode === 'hang') return new Promise((ok, no) => { drv.hung.push({ ok, no, opts }); });
  return ownLaunch(opts).then(track);
};
/** a hung start that arrives late after all (a real browser), or fails late (as Playwright's own launch timeout does) */
const settleHung = async (how) => { const all = drv.hung.splice(0); for (const h of all) { if (how === 'arrive') h.ok(track(await ownLaunch(h.opts))); else h.no(new Error('browserType.launch: Timeout exceeded')); } return all.length; };
function helperProcesses() {
  if (process.platform === 'win32') {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -like '*${TAG}*' }).Count`], { encoding: 'utf8', timeout: 30_000 });
    return Number(out.trim());
  }
  return execFileSync('ps', ['-o', 'comm=,args=', '--ppid', String(process.pid)], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(TAG) && !/^ps\s/.test(l)).length;
}
const untilProcesses = async (n, ms) => { const end = Date.now() + ms; let got; while ((got = helperProcesses()) !== n && Date.now() < end) await sleep(250); return got; };

// Timers of the code under test: those set for the work bound, its making (twice the bound) and the idle times.
const realSet = globalThis.setTimeout; const realClear = globalThis.clearTimeout;
const liveTimers = new Set(); let watched = new Set();
globalThis.setTimeout = function (fn, ms, ...rest) {
  if (!watched.has(ms)) return realSet(fn, ms, ...rest);
  const t = realSet((...a) => { liveTimers.delete(t); fn(...a); }, ms, ...rest);
  liveTimers.add(t); return t;
};
globalThis.clearTimeout = function (t) { liveTimers.delete(t); return realClear(t); };
const watch = (bound) => { watched = new Set([bound, 2 * bound, 15_000]); };

const settles = (p, ms) => Promise.race([p.then((v) => ({ v }), (e) => ({ e })), sleep(ms).then(() => 'still pending')]);
const until = async (cond, ms, step = 20) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(step); } return !!(await cond()); };
const deferred = () => { let ok; const p = new Promise((r) => { ok = r; }); return { p, ok }; };
const unknownApp = () => ({ newContext() { throw Error('visible context'); } });
const helperContexts = () => [...helpers].reduce((n, b) => n + b.contexts().length, 0);

/** what the code under test holds at once: leases, physical jobs per generation, contexts, timers, helper browsers */
function meter(contexts) {
  const m = { leases: 0, jobs: 0, started: 0, gens: new Map(), max: { leases: 0, jobs: 0, contexts: 0, retired: 0, timers: 0, helpers: 0, gens: 0 }, cancelMs: [], wrong: [], workErrors: [], work: new Map() };
  const bump = (k, v) => { if (v > m.max[k]) m.max[k] = v; };
  m.gen = (page) => { const c = page.context(); if (!m.gens.has(c)) m.gens.set(c, { id: m.gens.size + 1, live: 0 }); return m.gens.get(c); };
  m.track = (page, p) => { const g = m.gen(page); m.jobs++; m.started++; g.live++; bump('jobs', m.jobs); return p.finally(() => { m.jobs--; g.live--; }); };
  m.lease = async (p) => { m.leases++; bump('leases', m.leases); try { return await p; } finally { m.leases--; } };
  m.sample = () => {
    const c = contexts(); bump('contexts', c); bump('retired', Math.max(0, c - 1)); bump('timers', liveTimers.size); bump('helpers', helpers.size);
    bump('gens', [...m.gens.values()].filter((g) => g.live).length);
  };
  let on = true;
  m.done = (async () => { while (on) { m.sample(); await sleep(2); } })();
  m.stop = async () => { on = false; await m.done; m.sample(); };
  return m;
}
const report = (name, m, extra = '') => console.log(`${name}: leases<=${m.max.leases} jobs<=${m.max.jobs} (started ${m.started}) generations holding work<=${m.max.gens} contexts<=${m.max.contexts} retired<=${m.max.retired} timers<=${m.max.timers} helper browsers<=${m.max.helpers} cancel->return max ${Math.max(0, ...m.cancelMs)} ms wrong=${m.wrong.length} work errors=${m.workErrors.length}${extra}`);

/** a piece of work that never ends and holds an image-sized buffer for as long as it runs */
const stalled = (p) => p.evaluate(() => { const held = new Uint8Array(256 * 1024).fill(7); (globalThis.__held ??= []).push(held); return new Promise(() => {}); });
/** a piece of work that fails a moment after it began, whatever its caller did meanwhile */
const failsLater = (p) => p.evaluate(() => new Promise((_, no) => setTimeout(() => no(new Error('late failure')), 50)));

// ---------------------------------------------------------------- sentinel images, results computed by the test
async function sentinels() {
  const b = await ownLaunch(); const tab = await b.newPage();
  const jpeg = async (w, h, colour) => Buffer.from(await tab.evaluate(async ({ w, h, colour }) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, w, h); const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }, { w, h, colour }), 'base64');
  const centre = async (buf) => tab.evaluate(async (b64) => { const raw = atob(b64); const u = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i); const bmp = await createImageBitmap(new Blob([u], { type: 'image/jpeg' })); const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); const d = g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data; return [d[0], d[1], d[2]]; }, buf.toString('base64'));
  const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  const lanes = async (L) => Promise.all(Array.from({ length: L }, async (_, c) => {
    const rgb = [(37 * c + 60) % 256, (91 * c + 120) % 256, (53 * c + 200) % 256];
    const k = { c, rgb, w: 300 + c * 37, h: 200 + c * 23, tw: 80 + c * 11, th: 60 + c * 7 };
    k.img = await jpeg(k.w, k.h, hex(rgb));
    k.twin = await jpeg(k.w, k.h, hex(rgb.map((v, i) => (i === 0 ? v ^ 1 : v)))); // other bytes, the same picture
    k.diff = await jpeg(k.w, k.h, hex(rgb.map((v) => 255 - v)));
    k.otherSize = await jpeg(k.w + 1, k.h, hex(rgb));
    return k;
  }));
  return { b, centre, lanes, jpeg, hex };
}
// the resize work as the screenshot tool runs it (index.ts resizeTo)
const resize = (app, buf, w, h, signal) => withImagePage(app, signal, (page) => page.evaluate(async ({ b64, w, h }) => {
  const raw = atob(b64); const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const c = new OffscreenCanvas(w, h); const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h); bmp.close();
  const small = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer());
  let bin = ''; for (let i = 0; i < small.length; i += 0x8000) bin += String.fromCharCode(...small.subarray(i, i + 0x8000));
  return btoa(bin);
}, { b64: buf.toString('base64'), w, h })).then((s) => Buffer.from(s, 'base64'));
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 24);
const AREA = [{ x: 10, y: 10, w: 60, h: 40, strict: true }];

/** one healthy piece of work of a lane, checked against what the test knows the answer is */
async function checkedWork(app, s, k, m) {
  try {
    const [small, same, changed, otherSize] = await Promise.all([resize(app, k.img, k.tw, k.th), samePixels(app, k.img, k.twin, AREA), samePixels(app, k.img, k.diff, AREA), samePixels(app, k.img, k.otherSize, AREA)]);
    const size = jpegSize(small); const got = await s.centre(small);
    if (!size || size.width !== k.tw || size.height !== k.th) m.wrong.push(`lane ${k.c}: size ${JSON.stringify(size)} for ${k.tw}x${k.th}`);
    if (!near(got, k.rgb)) m.wrong.push(`lane ${k.c}: colour ${got} for ${k.rgb}`);
    if (same !== true) m.wrong.push(`lane ${k.c}: the same picture gave ${same}`);
    if (changed !== false) m.wrong.push(`lane ${k.c}: another colour gave ${changed}`);
    if (otherSize !== false) m.wrong.push(`lane ${k.c}: another size gave ${otherSize}`);
    m.work.set(k.c, (m.work.get(k.c) ?? 0) + 1);
  } catch (e) { m.workErrors.push(`lane ${k.c}: ${String(e).split('\n')[0]}`); }
}

// ---------------------------------------------------------------- R83: the storm at 1, 4 and 8 lanes
const ROLES = ['cancel', 'work', 'cancel-fails-later', 'keep-waiting'];
/**
 * Rounds of every lane at once: at a barrier each lane starts its call; once every call has begun its work (or failed
 * before it), the cancelling lanes are cancelled together. A lane that keeps waiting has work that never ends, so the
 * page it uses retires at its bound; a lane that works resizes and compares its own sentinel images.
 */
async function storm(app, s, L, contexts, { rounds = 24, B = 700 } = {}) {
  watch(B);
  const lanes = await s.lanes(L); const m = meter(contexts); const t0 = Date.now();
  // a lane that keeps waiting is not waited for by the round: it sits out the rounds until its call returns, so the
  // pages it keeps open overlap with the newer ones the other lanes retire meanwhile
  const busy = new Map(); const turn = lanes.map(() => 0);
  for (let r = 0; r < rounds; r++) {
    while (busy.size === L) await Promise.race(busy.values());
    const roles = lanes.map((_, i) => (busy.has(i) ? 'held' : ROLES[(i + turn[i]++) % 4]));
    const go = deferred(); const begun = deferred(); const need = roles.filter((x) => x !== 'work' && x !== 'held').length; let n = 0;
    const mark = () => { if (++n === need) begun.ok(); };
    if (!need) begun.ok();
    const ctls = [];
    const tasks = roles.map((role, i) => (async () => {
      await go.p;
      if (role === 'held') return;
      if (role === 'work') return checkedWork(app, s, lanes[i], m);
      const ctl = role.startsWith('cancel') ? new AbortController() : undefined; let seen = false;
      if (ctl) ctls.push(ctl);
      const call = m.lease(withImagePage(app, ctl?.signal, (page) => { seen = true; mark(); return m.track(page, role === 'cancel-fails-later' ? failsLater(page) : stalled(page)); }, B));
      call.catch(() => { if (!seen) { seen = true; mark(); } });
      const got = await settles(call, B + 6000);
      if (got === 'still pending') m.wrong.push(`round ${r} lane ${i} (${role}): the call never returned`);
      else if (!got.e) m.wrong.push(`round ${r} lane ${i} (${role}): work that never ends returned ${got.v}`);
      return got;
    })());
    go.ok();
    if ((await settles(begun.p, 8000)) === 'still pending') m.wrong.push(`round ${r}: not every call began within 8 s`);
    const at = Date.now();
    const cancelled = ctls.map((c) => c.signal);
    for (const c of ctls) c.abort();
    // a cancelled caller returns promptly: measured on the calls themselves
    await Promise.all(tasks.map(async (t, i) => { if (roles[i].startsWith('cancel')) { await t; m.cancelMs.push(Date.now() - at); } }));
    roles.forEach((role, i) => { if (role === 'keep-waiting') busy.set(i, tasks[i].finally(() => busy.delete(i))); });
    await Promise.all(tasks.filter((_, i) => roles[i] !== 'keep-waiting'));
    void cancelled;
  }
  await Promise.all(busy.values());
  const stormMs = Date.now() - t0;
  const d0 = Date.now();
  const drained = await until(() => m.jobs === 0 && contexts() <= 1, B + 3000 + 2000);
  const drainMs = Date.now() - d0;
  await m.stop();
  const rates = lanes.map((k) => ((m.work.get(k.c) ?? 0) / (stormMs / 1000)).toFixed(2));
  return { m, drained, drainMs, stormMs, rates };
}

for (const L of [1, 4, 8]) {
  test(`R83: a storm of start and cancel at a barrier at ${L} lane(s) stays within the budget, and every lane gets its own result`, { timeout: 120_000 }, async () => {
    const s = await sentinels(); const app = unknownApp(); const b = budget(L);
    try {
      const { m, drained, drainMs, stormMs, rates } = await storm(app, s, L, helperContexts);
      const procs = helperProcesses();
      report(`R83 storm L=${L}`, m, ` storm ${stormMs} ms drain ${drainMs} ms work/s per lane [${rates}] helper processes=${procs}`);
      assert.deepEqual(m.wrong, [], 'no lane got another\'s result, and no call was left hanging');
      assert.deepEqual(m.workErrors, [], 'healthy work succeeded');
      assert.ok(m.max.leases <= b.leases, `leases ${m.max.leases} <= ${b.leases}`);
      assert.ok(m.max.jobs <= b.jobs, `physical jobs ${m.max.jobs} <= ${b.jobs}`);
      assert.ok(m.max.contexts <= b.contexts, `contexts ${m.max.contexts} <= ${b.contexts}`);
      assert.ok(m.max.timers <= b.jobs + b.contexts + 2, `timers ${m.max.timers}`);
      assert.ok(m.max.helpers <= 1 && procs === 1, `one helper browser: ${m.max.helpers}, processes ${procs}`);
      assert.ok(Math.max(...m.cancelMs) <= 250, `cancelled callers return promptly: ${Math.max(...m.cancelMs)} ms`);
      assert.ok(drained, `everything drains: jobs ${m.jobs}, contexts ${helperContexts()}`);
    } finally { await stopCompute(4000); await s.b.close(); }
    assert.equal(await untilProcesses(0, 6000), 0, 'no helper process is left after shutdown');
  });
}

// ---------------------------------------------------------------- R83: every old caller keeps waiting
/**
 * The schedule that keeps the most retired pages open at once: one lane after another starts work that never ends and
 * keeps waiting for it (it is let go only at its bound), and the free lanes leave work behind on that page until it
 * retires: first four one by one, then all free lanes at once. Each retired page stays open for its waiting caller.
 */
test('R83: retired pages each kept open by a waiting caller, with work left behind in each, stay within the budget', { timeout: 120_000 }, async () => {
  const L = 8; const B = 8000; watch(B); const b = budget(L);
  const app = unknownApp(); const m = meter(helperContexts); const waiting = [];
  try {
    await withImagePage(app, undefined, async (p) => p);
    const free = Array.from({ length: L }, (_, i) => i);
    const cancelAt = async (n) => {
      // n calls begin their work at a barrier, then are cancelled together; answers the contexts they used
      const ctls = Array.from({ length: n }, () => new AbortController()); let k = 0; const all = deferred(); const used = [];
      const calls = ctls.map((c) => m.lease(withImagePage(app, c.signal, (page) => { used.push(page.context()); if (++k === n) all.ok(); return m.track(page, stalled(page)); }, B)));
      calls.forEach((c) => c.catch(() => { if (++k === n) all.ok(); }));
      await settles(all.p, 5000); const at = Date.now();
      for (const c of ctls) c.abort();
      for (const c of calls) { const got = await settles(c, 2000); m.cancelMs.push(Date.now() - at); if (got === 'still pending' || !got.e) m.wrong.push('a cancelled call was not let go'); }
      return used;
    };
    for (let g = 0; g < L - 1; g++) {
      free.shift();
      let ctx; const began = deferred();
      const call = m.lease(withImagePage(app, undefined, (page) => { ctx = page.context(); began.ok(); return m.track(page, stalled(page)); }, B));
      call.catch(() => {}); waiting.push(call);
      await settles(began.p, 5000);
      for (let i = 0; i < LEFT_MAX && free.length; i++) await cancelAt(1);
      await cancelAt(free.length);
      // more until it is retired: new work goes to another page
      for (let i = 0; i < 6; i++) { const next = await withImagePage(app, undefined, async (p) => p.context()); if (next !== ctx) break; await cancelAt(Math.max(1, free.length)); }
    }
    await sleep(100); m.sample();
    const peak = { ...m.max };
    const got = await Promise.all(waiting.map((c) => settles(c, B + 4000)));
    const d0 = Date.now(); const drained = await until(() => m.jobs === 0 && helperContexts() <= 1, B + 4000); const drainMs = Date.now() - d0;
    await m.stop();
    report('R83 waiting callers L=8', m, ` drain ${drainMs} ms`);
    assert.ok(got.every((x) => x !== 'still pending' && x.e), 'every waiting caller is let go at its bound with an error');
    assert.deepEqual(m.wrong, []);
    assert.ok(drained, 'everything drains after the waiting callers are let go');
    assert.ok(peak.jobs <= b.jobs, `physical jobs ${peak.jobs} <= ${b.jobs} (generations holding work ${peak.gens})`);
    assert.ok(peak.contexts <= b.contexts, `contexts ${peak.contexts} <= ${b.contexts}`);
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
  } finally { await stopCompute(4000); }
});

// ---------------------------------------------------------------- R83: retirement again and again while old pages drain
test('R83: pages retired again and again while older ones drain, with a context close that takes 5 s, leave the newest page alone and leak nothing', { timeout: 120_000 }, async () => {
  const B = 1500; watch(B); const app = unknownApp(); const m = meter(helperContexts);
  try {
    const first = await withImagePage(app, undefined, async (p) => p);
    const helper = first.context().browser();
    // every context made from now on closes 5 s late: longer than the 3 s the code waits for a close
    const realNew = helper.newContext;
    helper.newContext = async (...a) => { const c = await realNew.apply(helper, a); const close = c.close.bind(c); c.close = async (...x) => { await sleep(5000); return close(...x); }; return c; };
    await first.context().close();
    const seen = new Set();
    for (let g = 0; g < 6; g++) {
      for (let i = 0; i <= LEFT_MAX; i++) {
        const ctl = new AbortController(); const began = deferred();
        const call = m.lease(withImagePage(app, ctl.signal, (page) => { seen.add(page.context()); began.ok(); return m.track(page, stalled(page)); }, B));
        await settles(began.p, 4000); ctl.abort();
        const got = await settles(call, 1000); if (got === 'still pending' || !got.e) m.wrong.push('a cancelled call was not let go');
      }
    }
    const newest = await withImagePage(app, undefined, async (p) => p);
    assert.equal(await newest.evaluate(() => 2 + 3), 5);
    const peakContexts = m.max.contexts;
    // the late closes end: nothing stays but the newest page
    const drained = await until(() => helper.contexts().length === 1 && m.jobs === 0, 15_000);
    await m.stop();
    report('R83 repeated retirement, close 5 s late', m, ` generations made ${seen.size}`);
    assert.deepEqual(m.wrong, []);
    assert.ok(drained, `the retired contexts are closed in the end: ${helper.contexts().length} left, ${m.jobs} jobs`);
    assert.equal(await withImagePage(app, undefined, async (p) => p), newest, 'a late close of an older page never takes the newest one');
    assert.equal(newest.isClosed(), false);
    assert.ok(peakContexts <= budget(8).contexts, `contexts ${peakContexts}`);
    delete helper.newContext;
  } finally { await stopCompute(4000); }
});

// ---------------------------------------------------------------- R84: creation, cancellation and shutdown
test('R84: eight lanes cancelled while the page is still being made are let go at once; the page made late serves the next call', { timeout: 60_000 }, async () => {
  const B = 2000; watch(B); const app = unknownApp();
  try {
    const first = await withImagePage(app, undefined, async (p) => p);
    const helper = first.context().browser(); const realNew = helper.newContext; let release;
    helper.newContext = (...a) => new Promise((ok) => { release = () => ok(realNew.apply(helper, a)); });
    await first.context().close();
    const ctls = Array.from({ length: 8 }, () => new AbortController()); let ran = 0;
    const calls = ctls.map((c) => withImagePage(app, c.signal, async () => { ran++; }, B));
    await until(() => !!release, 2000);
    const at = Date.now(); for (const c of ctls) c.abort();
    const got = await Promise.all(calls.map((c) => settles(c, 1000)));
    const ms = Date.now() - at;
    delete helper.newContext; release();
    const next = await withImagePage(app, undefined, async (p) => p);
    assert.equal(await next.evaluate(() => 9), 9);
    console.log(`R84 cancelled while made: 8 callers let go in ${ms} ms, work ran ${ran} times, contexts ${helper.contexts().length}`);
    assert.ok(got.every((x) => x !== 'still pending' && x.e), 'every caller is let go');
    assert.ok(ms <= 250, `promptly: ${ms} ms`);
    assert.equal(ran, 0, 'no cancelled work ran');
    assert.ok(await until(() => helper.contexts().length === 1, 2000), `one context: ${helper.contexts().length}`);
  } finally { await stopCompute(4000); }
});

test('R84: shutdown while a context is being made, and while the helper browser is still starting, leaves no process and the next use starts again', { timeout: 90_000 }, async () => {
  const B = 2000; watch(B); const app = unknownApp();
  try {
    // 1. a context being made
    const first = await withImagePage(app, undefined, async (p) => p);
    const helper = first.context().browser(); const realNew = helper.newContext; let release;
    helper.newContext = (...a) => new Promise((ok, no) => { release = () => realNew.apply(helper, a).then(ok, no); });
    await first.context().close();
    const call = withImagePage(app, undefined, async () => 'ran', B);
    await until(() => !!release, 2000);
    const t = Date.now(); const res = await stopCompute(4000); release();
    const got = await settles(call, 2 * B + 1000);
    console.log(`R84 shutdown while a context is made: ${res} in ${Date.now() - t} ms, caller ${got === 'still pending' ? got : got.e ? 'error' : got.v}`);
    assert.equal(res, 'closed'); assert.ok(got !== 'still pending' && got.e, 'the caller gets an error');
    assert.equal(await untilProcesses(0, 6000), 0, 'no helper process is left');
    // 2. the helper browser still starting: the start arrives after the shutdown and is closed
    drv.mode = 'hang';
    const call2 = withImagePage(app, undefined, async () => 'ran', B);
    await until(() => drv.hung.length === 1, 3000);
    const res2 = await stopCompute(500);
    drv.mode = 'real'; await settleHung('arrive');
    const got2 = await settles(call2, 2 * B + 1000);
    console.log(`R84 shutdown while the helper starts: ${res2}, caller ${got2 === 'still pending' ? got2 : got2.e ? 'error' : got2.v}`);
    assert.ok(got2 !== 'still pending' && got2.e, 'the caller gets an error');
    assert.equal(await untilProcesses(0, 8000), 0, 'the browser whose start arrived after the shutdown is closed');
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 5)), 5, 'the next use starts again');
  } finally { drv.mode = 'real'; await settleHung('fail'); await stopCompute(4000); }
});

// ---------------------------------------------------------------- R84: a helper start that never settles
test('R84: a helper start that never settles does not refuse every later call: after the driver is restored the next call is served', { timeout: 90_000 }, async () => {
  const app = unknownApp(); watch(300);
  try {
    await stopCompute(4000);
    drv.mode = 'hang'; const before = drv.launches;
    const t = Date.now();
    const got = await settles(withImagePage(app, undefined, async () => 'ran', 300), 4000);
    console.log(`R84 hung start: caller ${got === 'still pending' ? got : got.e ? 'error: ' + String(got.e.message).slice(0, 60) : got.v} after ${Date.now() - t} ms`);
    assert.ok(got !== 'still pending' && got.e, 'the caller is let go within twice its bound');
    // the driver works again; the start that hung never settles
    drv.mode = 'real';
    const t2 = Date.now();
    const next = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7), 3000), 9000);
    console.log(`R84 after the driver is restored: ${next === 'still pending' ? next : next.e ? 'error: ' + String(next.e.message).slice(0, 80) : next.v} after ${Date.now() - t2} ms; launches ${drv.launches - before}`);
    assert.ok(next !== 'still pending' && next.v === 42, 'the next call is served: a start that never settled is not inherited for ever');
    assert.equal(await untilProcesses(1, 6000), 1, 'one helper process');
  } finally { drv.mode = 'real'; await settleHung('fail'); await stopCompute(4000); }
});

// A timer may fire a millisecond or two before its time (seen on a Linux runner: the caller was let go after 599 of its
// 600 ms). The start that hung is then a moment younger than the time it was given, and is given up all the same: the
// next call is served, not refused once more for the length of its own bound.
test('R84: a caller let go a few milliseconds early still gives the hung start up: the next call is served', { timeout: 90_000 }, async () => {
  const app = unknownApp(); watch(300);
  const realNow = Date.now;
  try {
    await stopCompute(4000);
    drv.mode = 'hang'; const before = drv.launches;
    const call = withImagePage(app, undefined, async () => 'ran', 300);
    // from here the clock reads 30 ms less: what the timer of that caller sees when it fires that much early (far more
    // than was seen, so that a timer that is late by a tick here still reads as early)
    Date.now = () => realNow() - 30;
    const got = await settles(call, 4000);
    Date.now = realNow;
    assert.ok(got !== 'still pending' && got.e, 'the caller is let go');
    drv.mode = 'real';
    const next = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7), 3000), 9000);
    console.log(`R84 early timer: next ${next === 'still pending' ? next : next.e ? 'error: ' + String(next.e.message).slice(0, 80) : next.v}; launches ${drv.launches - before}`);
    assert.ok(next !== 'still pending' && next.v === 42, 'the next call is served');
    assert.equal(drv.launches - before, 2, 'by a start of its own');
  } finally { Date.now = realNow; drv.mode = 'real'; await settleHung('fail'); await stopCompute(4000); }
});

test('R84: starts that hang again and again are given up a bounded number of times (no restart loop); once they settle the next call is served', { timeout: 120_000 }, async () => {
  const app = unknownApp(); watch(300);
  try {
    await stopCompute(4000);
    drv.mode = 'hang'; const before = drv.launches; const errors = [];
    for (let i = 0; i < 8; i++) {
      const got = await settles(withImagePage(app, undefined, async () => 'ran', 300), 4000);
      errors.push(got === 'still pending' ? 'still pending' : got.e ? 'error' : 'served');
    }
    const launches = drv.launches - before;
    console.log(`R84 repeated hung starts: 8 calls -> ${errors.join(',')}; starts tried ${launches}, pending ${drv.hung.length}`);
    assert.ok(errors.every((e) => e === 'error'), 'every call fails within its bound, none hangs');
    assert.ok(launches <= 3, `starts are not repeated without a cap: ${launches} for 8 calls`);
    // the hung starts end as Playwright's own launch timeout ends them; the driver works again
    drv.mode = 'real'; await settleHung('fail');
    const next = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7), 3000), 9000);
    assert.ok(next !== 'still pending' && next.v === 42, `the next call is served: ${next === 'still pending' ? next : next.e ?? next.v}`);
    // and a hung start that arrives late after all (a real browser) is closed, not kept beside the one in use
    await stopCompute(4000); drv.mode = 'hang';
    await settles(withImagePage(app, undefined, async () => 'ran', 300), 4000);
    drv.mode = 'real';
    assert.equal((await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 7), 3000), 9000)).v, 7);
    await settleHung('arrive');
    assert.equal(await untilProcesses(1, 8000), 1, 'one helper process: the late one is closed');
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 8)), 8);
  } finally { drv.mode = 'real'; await settleHung('fail'); await stopCompute(4000); }
});

// ---------------------------------------------------------------- ownership: known-headless and attached browsers
test('R83/R84: on a known-headless application browser the storm stays within the budget and only the contexts made for image work are closed', { timeout: 120_000 }, async () => {
  const s = await sentinels(); drv.tag = false; const app = await launch(false, true); drv.tag = true;
  const own = await app.newContext(); const ownPage = await own.newPage(); await ownPage.setContent('<p>the application page</p>');
  try {
    const { m, drained } = await storm(app, s, 8, () => app.contexts().length - 1);
    report('R83 storm L=8 known-headless app', m);
    assert.deepEqual(m.wrong, []); assert.deepEqual(m.workErrors, []);
    assert.ok(m.max.jobs <= budget(8).jobs && m.max.contexts <= budget(8).contexts, `jobs ${m.max.jobs}, contexts ${m.max.contexts}`);
    assert.ok(drained, 'drains');
    await stopCompute(4000);
    assert.equal(app.isConnected(), true, 'the application browser stays');
    assert.equal(await ownPage.textContent('p'), 'the application page', 'its own page is untouched');
    assert.equal(helpers.size, 0, 'no helper browser was started for it');
  } finally { await stopCompute(4000); await s.b.close(); await app.close(); }
});

test('R83/R84: an attached browser (over CDP) is never used for image work nor closed, through a storm, a helper crash and shutdown', { timeout: 120_000 }, async () => {
  const port = 20000 + (process.pid % 20000);
  const owned = await ownLaunch({ args: [`--remote-debugging-port=${port}`] });
  const s = await sentinels();
  let app;
  try {
    app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const before = app.contexts().length;
    const { m } = await storm(app, s, 4, helperContexts, { rounds: 8 });
    report('R83 storm L=4 attached app', m);
    assert.deepEqual(m.wrong, []); assert.deepEqual(m.workErrors, []);
    const [helper] = helpers;
    (await helper.newBrowserCDPSession()).send('Browser.crash').catch(() => {});
    await until(() => helpers.size === 0, 5000);
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 3)), 3, 'the next work starts another helper');
    await stopCompute(4000);
    assert.equal(app.isConnected(), true, 'the attached browser is never closed');
    assert.equal(owned.isConnected(), true);
    assert.equal(app.contexts().length, before, 'nothing was made in it');
  } finally { await stopCompute(4000); await s.b.close(); await app?.close().catch(() => {}); await owned.close(); }
});

// ---------------------------------------------------------------- the normal path keeps its speed
test('the normal path: a screenshot made smaller and a compare reuse one page, and their time is printed', { timeout: 60_000 }, async () => {
  const s = await sentinels(); const app = unknownApp(); watch(15_000);
  try {
    const k = { img: await s.jpeg(1920, 1080, '#3c78c8'), tw: 1280, th: 720 };
    k.diff = await s.jpeg(1920, 1080, '#c8783c');
    const first = await withImagePage(app, undefined, async (p) => p);
    const time = async (fn, n = 40) => { const ms = []; for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); ms.push(performance.now() - t); } ms.sort((a, b) => a - b); return { median: ms[n >> 1].toFixed(2), p95: ms[Math.floor(n * 0.95)].toFixed(2) }; };
    await time(() => resize(app, k.img, k.tw, k.th), 5); // warm
    const r = await time(() => resize(app, k.img, k.tw, k.th));
    const c = await time(() => samePixels(app, k.img, k.diff, AREA));
    console.log(`normal path: resize median ${r.median} ms p95 ${r.p95} ms; compare median ${c.median} ms p95 ${c.p95} ms`);
    assert.equal(await withImagePage(app, undefined, async (p) => p), first, 'the same page served every call');
    assert.equal(helperContexts(), 1);
  } finally { await stopCompute(4000); await s.b.close(); }
});

test('no unhandled rejection in any of it', async () => {
  await sleep(300);
  globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear;
  assert.deepEqual(unhandled.map(String), []);
});
