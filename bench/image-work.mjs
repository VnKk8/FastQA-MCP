// N143-02: the lifetime of a caller of image work and the lifetime of the work itself (R67, R68, R69).
// Run: node --test bench/image-work.mjs (uses the built dist/).
// Faults are injected on the real helper browser; barriers are promises the test controls, not guessed sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withImagePage, stopCompute, jpegSize } from '../dist/compute.js';
import { samePixels } from '../dist/visual-watch.js';
import { launch } from '../dist/session.js';
import { chromium } from 'playwright';

const unhandled = [];
process.on('unhandledRejection', (e) => { unhandled.push(e); });

// an unknown browser: image work never runs in it, it goes to the helper browser
const unknownApp = () => ({ newContext() { throw Error('visible context'); } });
const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
const until = async (cond, ms, step = 20) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await new Promise((r) => setTimeout(r, step)); } return !!(await cond()); };
/** physical jobs: an evaluation counts from its start until the page settles it, whatever happened to its caller */
function physical() {
  const c = { live: 0, max: 0, started: 0 };
  c.track = (p) => { c.live++; c.started++; c.max = Math.max(c.max, c.live); return p.finally(() => { c.live--; }); };
  return c;
}
/** a piece of work that never ends and holds an image-sized buffer for as long as it runs */
const stalled = (p) => p.evaluate(() => { const held = new Uint8Array(256 * 1024).fill(7); (globalThis.__held ??= []).push(held); return new Promise(() => {}); });

// ---------------------------------------------------------------- R67
test('R67: a storm of cancelled calls whose work never ends, while a peer keeps the page busy, leaves bounded work behind', { timeout: 60_000 }, async () => {
  const app = unknownApp(); const jobs = physical();
  try {
    await withImagePage(app, undefined, async (p) => p);
    let stop = false; const wrong = []; let peerRuns = 0;
    const peer = (async () => {
      for (let i = 1; !stop; i++) {
        const v = await withImagePage(app, undefined, (p) => p.evaluate((x) => x * 2, i));
        if (v !== i * 2) wrong.push([i, v]);
        peerRuns++;
      }
    })();
    const STORM = 40; let leases = 0;
    for (let i = 0; i < STORM; i++) {
      // the peer completes a piece of work between any two cancellations: the page is never idle
      const runs = peerRuns; await until(() => peerRuns > runs, 2000, 1);
      const ctl = new AbortController(); let started;
      const begun = new Promise((r) => { started = r; });
      leases++;
      const call = withImagePage(app, ctl.signal, (p) => { started(); return jobs.track(stalled(p)); });
      await begun; ctl.abort();
      const got = await settles(call, 2000); leases--;
      assert.ok(got instanceof Error, `cancelled call ${i} is let go: ${got}`);
    }
    // the peer has used the page all along: no idle time ever ran out
    stop = true; await peer;
    const bounded = await until(() => jobs.live <= 4, 3000); // LEFT_MAX: at most four left on the page that is kept
    console.log(`R67 storm: started=${jobs.started} still running=${jobs.live} max running=${jobs.max} caller leases=${leases} peer runs=${peerRuns} wrong=${wrong.length}`);
    assert.equal(leases, 0, 'every caller lease ended');
    assert.deepEqual(wrong, [], 'the peer always got its own answer');
    assert.ok(peerRuns > STORM, 'the peer ran throughout');
    assert.ok(jobs.max <= 5, `at most five such pieces of work ever ran at once: ${jobs.max}`);
    assert.ok(bounded, `work left running after its caller was cancelled is bounded: ${jobs.live} of ${STORM} still running`);
    // and the next caller is served correctly
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
  } finally { await stopCompute(4000); }
});

test('R67: a few cancelled calls whose work never ends are given up after the work bound even while a peer keeps the page busy', { timeout: 60_000 }, async () => {
  const app = unknownApp(); const jobs = physical();
  try {
    const first = await withImagePage(app, undefined, async (p) => p);
    let stop = false; let peerRuns = 0;
    const peer = (async () => { while (!stop) { await withImagePage(app, undefined, (p) => p.evaluate(() => 1), 800); peerRuns++; } })();
    for (let i = 0; i < 3; i++) {
      const ctl = new AbortController(); let started; const begun = new Promise((r) => { started = r; });
      const call = withImagePage(app, ctl.signal, (p) => { started(); return jobs.track(stalled(p)); }, 800);
      await begun; ctl.abort();
      assert.ok((await settles(call, 2000)) instanceof Error);
    }
    const drained = await until(() => jobs.live === 0, 5000);
    stop = true; await peer;
    console.log(`R67 bound: still running=${jobs.live} of ${jobs.started}, peer runs=${peerRuns}, contexts=${first.context().browser().contexts().length}`);
    assert.ok(drained, `work that outlived its cancelled caller ends within its bound: ${jobs.live} still running after 5 s (bound 0.8 s)`);
    assert.ok(await until(() => first.context().browser().contexts().length === 1, 2000), 'one helper context stays');
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
  } finally { await stopCompute(4000); }
});

test('R67: a cancelled call whose work fails later leaves no unhandled rejection, and a quick one does not retire the page', { timeout: 30_000 }, async () => {
  const app = unknownApp();
  try {
    const page = await withImagePage(app, undefined, async (p) => p);
    for (let i = 0; i < 10; i++) {
      const ctl = new AbortController(); let fail; const gate = new Promise((_, no) => { fail = no; });
      const call = withImagePage(app, ctl.signal, () => gate);
      await new Promise((r) => setImmediate(r)); ctl.abort();
      assert.ok((await settles(call, 1000)) instanceof Error);
      fail(new Error('late failure'));
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await withImagePage(app, undefined, async (p) => p), page, 'cancellations whose work ended do not cost a new page');
  } finally { await stopCompute(4000); }
});

// ---------------------------------------------------------------- R68
async function helperOf(app) {
  const page = await withImagePage(app, undefined, async (p) => p);
  return { page, helper: page.context().browser() };
}

test('R68: a context that is never made does not hold an un-cancelled caller, and does not block later work', { timeout: 30_000 }, async () => {
  const app = unknownApp(); let release;
  try {
    const { page, helper } = await helperOf(app);
    const real = helper.newContext;
    helper.newContext = (...a) => new Promise((ok) => { release = () => ok(real.apply(helper, a)); });
    await page.context().close(); // the next use must make a new page
    const t = Date.now();
    const got = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 1), 500), 4000);
    console.log(`R68 newContext hang: caller ${got instanceof Error ? 'rejected: ' + got.message : got} after ${Date.now() - t} ms`);
    assert.ok(got instanceof Error, `the caller is let go: ${got}`);
    delete helper.newContext;
    // a newer page is made and serves
    const newer = await withImagePage(app, undefined, async (p) => p);
    assert.equal(await newer.evaluate(() => 6 * 7), 42);
    // the late context appears now: it is closed, and it does not replace or close the newer page
    release(); release = undefined;
    assert.ok(await until(() => helper.contexts().length === 1, 3000), `the late context is closed: ${helper.contexts().length} contexts`);
    assert.equal(await withImagePage(app, undefined, async (p) => p), newer, 'the newer page is still the one kept');
    assert.equal(newer.isClosed(), false);
  } finally { release?.(); await stopCompute(4000); }
});

test('R68: a page that is never made does not hold an un-cancelled caller, and its context is closed', { timeout: 30_000 }, async () => {
  const app = unknownApp(); let hung;
  try {
    const { page, helper } = await helperOf(app);
    const real = helper.newContext;
    helper.newContext = async (...a) => { const c = await real.apply(helper, a); hung = c; c.newPage = () => new Promise(() => {}); return c; };
    await page.context().close();
    const got = await settles(withImagePage(app, undefined, (p) => p.evaluate(() => 1), 500), 4000);
    console.log(`R68 newPage hang: caller ${got instanceof Error ? 'rejected: ' + got.message : got}`);
    assert.ok(got instanceof Error, `the caller is let go: ${got}`);
    delete helper.newContext;
    assert.ok(await until(() => !helper.contexts().includes(hung), 4000), 'the context whose page was never made is closed');
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 6 * 7)), 42);
    assert.ok(await until(() => helper.contexts().length === 1, 2000));
  } finally { await stopCompute(4000); }
});

test('R68: a page made late after its caller was cancelled serves the next call and is not duplicated', { timeout: 30_000 }, async () => {
  const app = unknownApp(); let release;
  try {
    const { page, helper } = await helperOf(app);
    const real = helper.newContext;
    helper.newContext = (...a) => new Promise((ok) => { release = () => ok(real.apply(helper, a)); });
    await page.context().close();
    const ctl = new AbortController();
    const call = withImagePage(app, ctl.signal, async () => 'ran');
    await until(() => !!release, 2000); ctl.abort();
    assert.ok((await settles(call, 500)) instanceof Error, 'the cancelled caller is let go at once');
    delete helper.newContext; release();
    const next = await withImagePage(app, undefined, async (p) => p);
    assert.equal(await next.evaluate(() => 2 + 2), 4);
    assert.ok(await until(() => helper.contexts().length === 1, 2000), `one context: ${helper.contexts().length}`);
  } finally { await stopCompute(4000); }
});

test('R68: a page that crashes under four peers gives each an explicit error, and the next work gets a new page', { timeout: 30_000 }, async () => {
  const app = unknownApp();
  try {
    const { page } = await helperOf(app);
    let started = 0; let all; const ready = new Promise((r) => { all = r; });
    const peers = Array.from({ length: 4 }, () => withImagePage(app, undefined, (p) => { if (++started === 4) all(); return p.evaluate(() => new Promise(() => {})); }));
    await ready;
    (await page.context().newCDPSession(page)).send('Page.crash').catch(() => {});
    const got = await Promise.all(peers.map((p) => settles(p, 5000)));
    assert.ok(got.every((g) => g instanceof Error), `every peer gets an error: ${got.map(String)}`);
    const next = await withImagePage(app, undefined, async (p) => [p, await p.evaluate(() => 1 + 1)]);
    assert.notEqual(next[0], page); assert.equal(next[1], 2);
    assert.ok(await until(() => next[0].context().browser().contexts().length === 1, 2000));
  } finally { await stopCompute(4000); }
});

test('R68: the helper browser crashes under peers: each gets an explicit error, the next work starts another, the app browser stays', { timeout: 40_000 }, async () => {
  const app = await chromium.launch(); // a real application browser the session did not launch: never used, never closed
  try {
    const { helper } = await helperOf(app);
    assert.notEqual(helper, app);
    let started = 0; let all; const ready = new Promise((r) => { all = r; });
    const peers = Array.from({ length: 4 }, () => withImagePage(app, undefined, (p) => { if (++started === 4) all(); return p.evaluate(() => new Promise(() => {})); }));
    await ready;
    (await helper.newBrowserCDPSession()).send('Browser.crash').catch(() => {});
    const got = await Promise.all(peers.map((p) => settles(p, 5000)));
    assert.ok(got.every((g) => g instanceof Error), `every peer gets an error: ${got.map(String)}`);
    const next = await withImagePage(app, undefined, async (p) => [p.context().browser(), await p.evaluate(() => 3)]);
    assert.notEqual(next[0], helper); assert.equal(next[1], 3);
    assert.equal(app.isConnected(), true, 'the application browser is never closed');
    assert.equal(app.contexts().length, 0, 'and nothing was made in it');
  } finally { await stopCompute(4000); await app.close(); }
});

test('R68: shutdown while work runs ends every caller and closes the helper within its bound', { timeout: 30_000 }, async () => {
  const app = unknownApp(); const jobs = physical();
  try {
    const { helper } = await helperOf(app);
    let started = 0; let all; const ready = new Promise((r) => { all = r; });
    const calls = Array.from({ length: 4 }, () => withImagePage(app, undefined, (p) => { if (++started === 4) all(); return jobs.track(stalled(p)); }));
    const ctl = new AbortController();
    const cancelled = withImagePage(app, ctl.signal, (p) => jobs.track(stalled(p)));
    await ready; ctl.abort(); await settles(cancelled, 1000);
    const watched = calls.map((p) => settles(p, 7000)); // handlers before the shutdown rejects them
    const t = Date.now();
    const res = await stopCompute(4000);
    const got = await Promise.all(watched);
    console.log(`R68 shutdown: ${res} in ${Date.now() - t} ms; callers ${got.map((g) => g instanceof Error ? 'error' : g)}; still running=${jobs.live}`);
    assert.equal(res, 'closed'); assert.equal(helper.isConnected(), false);
    assert.ok(got.every((g) => g instanceof Error), 'every caller gets an error');
    assert.ok(await until(() => jobs.live === 0, 2000), 'no work is left running');
    assert.equal(await withImagePage(app, undefined, (p) => p.evaluate(() => 5)), 5, 'the next use starts again');
  } finally { await stopCompute(4000); }
});

// The idle timer of the kept page is caught (every timer of IMAGE_IDLE_MS) and fired by the test at the moment it
// chooses: before a new call has taken the page, after it has, and while the page is being closed.
test('R68: new work at the moment the idle time runs out either uses the kept page or a new one, never a closed one', { timeout: 30_000 }, async () => {
  const app = unknownApp();
  const realSet = globalThis.setTimeout; const idle = [];
  globalThis.setTimeout = function (fn, ms, ...rest) {
    if (ms !== 15_000) return realSet(fn, ms, ...rest);
    const t = realSet(() => {}, 1e9); t.unref?.(); idle.push(fn); return t; // never fires by itself: the test fires it
  };
  const use = () => withImagePage(app, undefined, async (p) => [p, p.isClosed(), await p.evaluate(() => 7)]);
  try {
    const [page] = await use();
    const helper = page.context().browser();
    // 1. the idle time runs out while nothing holds the page and a new call has started but not yet taken it
    let fire = idle.at(-1); const a = use(); fire();
    const [pa, closedA, va] = await a;
    assert.equal(closedA, false); assert.equal(va, 7);
    assert.notEqual(pa, page, 'the page that was being retired is not used: another is made');
    // 2. the idle time runs out after a call has taken the page: the page is kept for it
    fire = idle.at(-1); const b = use(); await Promise.resolve(); await Promise.resolve();
    // (the call has taken the page once its work began: wait for that)
    fire();
    const [pb, closedB, vb] = await b;
    assert.equal(vb, 7); assert.equal(closedB, false);
    assert.equal(pb, pa, 'a page a call has taken is not retired under it');
    // 3. calls made while the retired page is still closing get a new one
    fire = idle.at(-1); fire();
    const many = await Promise.all(Array.from({ length: 8 }, use));
    assert.ok(many.every(([p, closed, v]) => !closed && v === 7 && p === many[0][0]), 'one new page serves them all');
    assert.ok(await until(() => helper.contexts().length === 1, 4000), `one context is left: ${helper.contexts().length}`);
    console.log(`R68 idle boundary: pages used ${new Set([page, pa, pb, many[0][0]]).size}, helper contexts=${helper.contexts().length}`);
  } finally { globalThis.setTimeout = realSet; await stopCompute(4000); }
});

// ---------------------------------------------------------------- R69
async function sentinels() {
  const b = await chromium.launch(); const tab = await b.newPage();
  const jpeg = async (w, h, colour) => Buffer.from(await tab.evaluate(async ({ w, h, colour }) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, w, h); const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }, { w, h, colour }), 'base64');
  const centre = async (buf) => tab.evaluate(async (b64) => { const raw = atob(b64); const u = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i); const bmp = await createImageBitmap(new Blob([u], { type: 'image/jpeg' })); const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); const d = g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data; return [d[0], d[1], d[2]]; }, buf.toString('base64'));
  return { b, jpeg, centre };
}
// the resize work as the screenshot tool runs it (index.ts resizeTo)
const resize = (app, buf, w, h) => withImagePage(app, undefined, (page) => page.evaluate(async ({ b64, w, h }) => {
  const raw = atob(b64); const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const c = new OffscreenCanvas(w, h); const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h); bmp.close();
  const small = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer());
  let bin = ''; for (let i = 0; i < small.length; i += 0x8000) bin += String.fromCharCode(...small.subarray(i, i + 0x8000));
  return btoa(bin);
}, { b64: buf.toString('base64'), w, h })).then((s) => Buffer.from(s, 'base64'));
const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 24);

for (const kind of ['unknown', 'headless']) {
  test(`R69: resize and compare at once across 1, 4 and 8 callers each get exactly their own result (${kind} application browser)`, { timeout: 120_000 }, async () => {
    const s = await sentinels();
    const app = kind === 'unknown' ? await chromium.launch() : await launch(false, true);
    try {
      for (const lanes of [1, 4, 8]) {
        const callers = Array.from({ length: lanes }, (_, c) => {
          const rgb = [(37 * c + 60) % 256, (91 * c + 120) % 256, (53 * c + 200) % 256];
          const other = [255 - rgb[0], 255 - rgb[1], 255 - rgb[2]];
          return { c, rgb, other, w: 300 + c * 37, h: 200 + c * 23, tw: 80 + c * 11, th: 60 + c * 7 };
        });
        for (const k of callers) {
          k.img = await s.jpeg(k.w, k.h, hex(k.rgb));
          k.twin = await s.jpeg(k.w, k.h, hex(k.rgb.map((v, i) => i === 0 ? (v ^ 1) : v))); // other bytes, the same picture
          k.diff = await s.jpeg(k.w, k.h, hex(k.other));
        }
        const area = [{ x: 10, y: 10, w: 60, h: 40, strict: true }];
        const mistakes = [];
        await Promise.all(callers.map(async (k) => {
          for (let round = 0; round < 3; round++) {
            const [small, same, changed, otherSize] = await Promise.all([
              resize(app, k.img, k.tw, k.th),
              samePixels(app, k.img, k.twin, area),
              samePixels(app, k.img, k.diff, area),
              samePixels(app, k.img, callers[(k.c + 1) % lanes].img, area),
            ]);
            const size = jpegSize(small);
            if (!size || size.width !== k.tw || size.height !== k.th) mistakes.push(`caller ${k.c}: size ${JSON.stringify(size)} for ${k.tw}x${k.th}`);
            const got = await s.centre(small);
            if (!near(got, k.rgb)) mistakes.push(`caller ${k.c}: colour ${got} for ${k.rgb}`);
            if (same !== true) mistakes.push(`caller ${k.c}: same picture gave ${same}`);
            if (changed !== false) mistakes.push(`caller ${k.c}: other colour gave ${changed}`);
            if (lanes > 1 && otherSize !== false) mistakes.push(`caller ${k.c}: other size gave ${otherSize}`);
          }
        }));
        console.log(`R69 ${kind} lanes=${lanes}: ${callers.length * 3 * 4} jobs, ${mistakes.length} mistakes`);
        assert.deepEqual(mistakes, [], `lanes ${lanes}`);
      }
      assert.equal(app.isConnected(), true, 'the application browser is never closed');
    } finally { await stopCompute(4000); await s.b.close(); await app.close(); }
  });
}

test('no unhandled rejection in any of it', async () => {
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(unhandled.map(String), []);
});
