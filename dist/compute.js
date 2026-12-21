import { closeBrowser, knownHeadless, launch, within } from './session.js';
let helper;
const leases = new WeakMap();
// A bounded close may finish before Playwright emits close. Release once in
// either case so a dead context cannot pin a headless helper forever.
export function releaseCompute(ctx) {
    const end = leases.get(ctx);
    if (end) {
        leases.delete(ctx);
        end();
    }
}
const IDLE_MS = 15_000;
function start() {
    const h = { starting: launch(true, true), users: 0, since: Date.now() };
    h.starting.then(b => {
        h.settled = true;
        b.once('disconnected', () => {
            if (helper === h)
                helper = undefined;
            clearTimeout(h.idle);
        });
    }, () => { h.settled = true; if (helper === h)
        helper = undefined; });
    return h;
}
/**
 * How many starts of the helper browser that were given up may still be pending at once. A start that never settles
 * would otherwise be inherited by every later call, each refused after its bound, for as long as the start is pending
 * (Playwright's own launch timeout ends it, after minutes). One that has not settled after the time the kept page may
 * take to be made is given up: the next call starts another, and the one given up is closed if it arrives after all.
 * Past this many pending, the start in use is kept and each call fails within its bound until one of them settles, so
 * starts are never repeated without a cap.
 */
const GIVEN_UP_MAX = 2;
let givenUp = 0;
/**
 * ms: the time the caller gave the page to be made. The start in use is given up when it is about that old: a start
 * another caller began since (after the one this caller waited for was given up) is younger and is kept. "About": a
 * timer may fire a millisecond or two before its time, and the start this caller waited for all of its time would then
 * read as too young, be kept, and refuse the next call for the length of its own bound.
 */
function giveUpStart(ms) {
    const h = helper;
    if (!h || h.settled || Date.now() - h.since < ms * 0.9 || givenUp >= GIVEN_UP_MAX)
        return;
    helper = undefined;
    clearTimeout(h.idle);
    givenUp++;
    void h.starting.then(b => closeBrowser(b, { maxMs: 3000 }), () => { }).finally(() => { givenUp--; });
}
export async function stopCompute(maxMs) {
    const h = helper;
    if (!h)
        return 'closed';
    helper = undefined;
    clearTimeout(h.idle);
    // (a page kept for image work goes with its browser: its context's close event marks it)
    const closed = h.starting.then(b => closeBrowser(b, { maxMs }), () => 'closed');
    return await within(closed, maxMs) ? closed : 'pending';
}
export async function computeContext(app, signal) {
    // No address is reached from here: every connection goes to a proxy on a port that nothing listens on (discard). A page
    // can ask for one without any request a route sees: a link's ping, a prefetch, a speculation rule
    const options = { serviceWorkers: 'block', acceptDownloads: false, proxy: { server: 'http://127.0.0.1:9' } };
    signal?.throwIfAborted();
    if (knownHeadless(app))
        return app.newContext(options);
    const h = helper ??= start();
    clearTimeout(h.idle);
    h.users++;
    const release = () => {
        if (--h.users || helper !== h)
            return;
        h.idle = setTimeout(() => { if (helper === h && !h.users)
            void stopCompute(3000); }, IDLE_MS);
        h.idle.unref?.();
    };
    try {
        const browser = await h.starting;
        signal?.throwIfAborted();
        if (helper !== h)
            throw new Error('Internal browser closed');
        const ctx = await browser.newContext(options);
        leases.set(ctx, release);
        ctx.once('close', () => releaseCompute(ctx));
        return ctx;
    }
    catch (e) {
        release();
        throw e;
    }
}
const kept = new WeakMap();
const IMAGE_IDLE_MS = 15_000;
/**
 * How long one piece of image work may take. Work on a capture takes tens of milliseconds; one that has not ended
 * after this never will (its page hangs), and neither its caller nor the work that comes after it waits for it.
 */
const IMAGE_WORK_MS = 15_000;
/**
 * How many pieces of work whose caller was let go (its call was cancelled) may still be under way on the kept page.
 * Such work usually ends a moment later; work that does not would otherwise stay in the page, with its image, for as
 * long as other work keeps the page in use. One more and the page takes no new work: the work under way on it ends
 * as it would, and the page is closed when nothing uses it, which ends what was left in it.
 */
const LEFT_MAX = 4;
/**
 * How many pieces of work left behind by cancelled calls may still be under way on all pages made for image work
 * together: LEFT_MAX bounds one page, and a page retired while another caller still waits on it stays open, with what
 * was left in it, until that caller is let go. Several such pages, one for each waiting caller, could together hold
 * many times LEFT_MAX. One more than this and the oldest page that holds such work is closed at once, even while a
 * caller still uses it: that caller gets an error, never another's result, and the work in the page ends with it. A page
 * that is being closed no longer counts: its close ends what was left in it.
 */
const LEFT_ALL_MAX = 2 * LEFT_MAX;
let leftAll = 0;
/** the open pages that hold work left behind (counted in held), in the order such work was first left in them */
const holding = new Set();
/**
 * The kept page, made within makeMs or given up: a browser, a context or a page that is never made does not hold the
 * callers waiting for it, nor the work after them. One made after it was given up is closed, never kept.
 */
function keep(app, makeMs) {
    let ctx;
    let late = false;
    const drop = (c) => { void within(c.close().catch(() => { }), 3000).then(() => releaseCompute(c)); };
    const making = (async () => {
        const c = ctx = await computeContext(app);
        if (late) {
            drop(c);
            throw new Error('no page for image work');
        }
        try {
            const k = { ctx: c, page: await c.newPage(), users: 0, left: 0 };
            if (late)
                throw new Error('no page for image work');
            c.once('close', () => { k.dead = true; clearTimeout(k.idle); });
            // a page whose process died is still "open" to the driver: it is not used again
            k.page.once('crash', () => { k.dead = true; });
            return k;
        }
        catch (e) {
            await within(c.close().catch(() => { }), 3000);
            releaseCompute(c);
            throw e;
        }
    })();
    return new Promise((ok, no) => {
        // (no context yet: the helper browser may be what never came, and its start is given up as above)
        const timer = setTimeout(() => { late = true; if (ctx)
            drop(ctx);
        else if (!knownHeadless(app))
            giveUpStart(makeMs); no(new Error(`no page for image work: it was not made in ${makeMs} ms`)); }, makeMs);
        timer.unref?.();
        making.then((k) => { clearTimeout(timer); ok(k); }, (e) => { clearTimeout(timer); no(e); });
    });
}
async function letGo(app, k, mine) {
    k.dead = true;
    clearTimeout(k.idle);
    if (kept.get(app) === mine)
        kept.delete(app);
    if (k.gone)
        return;
    k.gone = true;
    // what was left in it ends with its close, and no longer counts against LEFT_ALL_MAX
    leftAll -= k.held ?? 0;
    k.held = 0;
    holding.delete(k);
    await within(k.ctx.close().catch(() => { }), 3000);
    releaseCompute(k.ctx);
}
/**
 * The kept page once it is made, or the cancellation of the call while it is still being made (its browser may take a
 * while to start): the caller is let go then, and the page, once made, serves the next piece of work or is closed when
 * nothing used it for IMAGE_IDLE_MS.
 */
function madeFor(app, mine, signal) {
    if (!signal)
        return mine;
    return new Promise((ok, no) => {
        const onAbort = () => {
            no(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
            void mine.then((k) => {
                if (k.users || k.dead)
                    return;
                clearTimeout(k.idle);
                k.idle = setTimeout(() => { if (!k.users)
                    void letGo(app, k, mine); }, IMAGE_IDLE_MS);
                k.idle.unref?.();
            }, () => { });
        };
        if (signal.aborted)
            return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        mine.then((k) => { signal.removeEventListener('abort', onAbort); ok(k); }, (e) => { signal.removeEventListener('abort', onAbort); no(e); });
    });
}
export async function withImagePage(app, signal, work, bound = IMAGE_WORK_MS) {
    for (let tries = 0;; tries++) {
        signal?.throwIfAborted();
        let p = kept.get(app);
        if (!p) {
            p = keep(app, 2 * bound);
            kept.set(app, p);
            const made = p;
            made.catch(() => { if (kept.get(app) === made)
                kept.delete(app); });
        }
        const mine = p;
        const k = await madeFor(app, mine, signal);
        // one that closed meanwhile (its idle time ran out, or its browser went) is not used: another is made, once
        if (k.dead || k.page.isClosed()) {
            if (kept.get(app) === mine)
                kept.delete(app);
            // (one that died while nothing used it, its process crashed, is closed now and not when its idle time runs out)
            if (!k.users)
                void letGo(app, k, mine);
            if (tries)
                throw new Error('no page for image work');
            continue;
        }
        clearTimeout(k.idle);
        k.users++;
        k.stop ??= () => { k.dead = true; if (kept.get(app) === mine)
            kept.delete(app); void letGo(app, k, mine); };
        let onAbort;
        try {
            signal?.throwIfAborted();
            // The caller is let go when its call is cancelled, and when the work does not end: a page that hangs would
            // otherwise hold this call, and every call after it, for ever. Work that did not end leaves a page that is not
            // trusted with the next piece; a cancelled call leaves the page to the others that use it. The work itself is
            // bounded apart from its caller: work a cancelled call left that has not ended by its bound, or more such work
            // than LEFT_MAX, retires the page as above, even while other work keeps it in use.
            return await new Promise((ok, no) => {
                let ended = false;
                let left = false;
                let counted = false;
                const retire = () => {
                    k.dead = true;
                    if (kept.get(app) === mine)
                        kept.delete(app);
                    if (!k.users)
                        void letGo(app, k, mine);
                };
                const timer = setTimeout(() => {
                    k.dead = true;
                    no(new Error(`image work did not end in ${bound} ms`));
                    if (left)
                        retire();
                }, bound);
                timer.unref?.();
                const end = () => {
                    ended = true;
                    clearTimeout(timer);
                    if (left)
                        k.left--;
                    // (a page being closed has already counted what was left in it as ended)
                    if (counted && k.held) {
                        k.held--;
                        leftAll--;
                        if (!k.held)
                            holding.delete(k);
                    }
                };
                if (signal) {
                    onAbort = () => {
                        if (ended)
                            return;
                        left = true;
                        no(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
                        if (++k.left > LEFT_MAX)
                            k.dead = true;
                        if (!k.gone) {
                            counted = true;
                            k.held = (k.held ?? 0) + 1;
                            leftAll++;
                            holding.add(k);
                        }
                        if (leftAll > LEFT_ALL_MAX)
                            for (const o of holding)
                                if (!o.gone) {
                                    o.stop?.();
                                    break;
                                }
                    };
                    signal.addEventListener('abort', onAbort, { once: true });
                }
                let job;
                try {
                    job = work(k.page);
                }
                catch (e) {
                    end();
                    return no(e);
                }
                job.then((v) => { end(); ok(v); }, (e) => { end(); no(e); });
            });
        }
        finally {
            if (onAbort)
                signal.removeEventListener('abort', onAbort);
            // one that died while it worked (its process crashed) is let go of at once: the next piece of work makes another
            if (k.dead && kept.get(app) === mine)
                kept.delete(app);
            if (!--k.users && k.dead)
                void letGo(app, k, mine);
            else if (!k.users) {
                if (k.page.isClosed())
                    void letGo(app, k, mine);
                else {
                    k.idle = setTimeout(() => { if (!k.users)
                        void letGo(app, k, mine); }, IMAGE_IDLE_MS);
                    k.idle.unref?.();
                }
            }
        }
    }
}
// The only input here is Playwright's JPEG. SOF dimensions suffice for the
// pixel budget even if the image is rotated. Unknown encodings use the decoder.
export function jpegPixels(b) {
    const s = jpegSize(b);
    return s ? s.width * s.height : undefined;
}
/**
 * The width and height a JPEG declares in its frame header (SOF0-2), read from the bytes that are returned: the truth
 * of an image whose pixels are coordinates (visual-frame.ts). Bounded to the first 256 KiB of headers; a file that is
 * cut, a size of 0 and an encoding it does not know give undefined, never a guess.
 */
export function jpegSize(b) {
    if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9)
        return;
    const end = Math.min(256 * 1024, b.length - 2);
    for (let i = 2; i + 4 <= end;) {
        if (b[i++] !== 0xff)
            return;
        while (i < end && b[i] === 0xff)
            i++;
        if (i + 3 > end)
            return;
        const tag = b[i++];
        if (tag === 0 || tag === 1 || (tag >= 0xd0 && tag <= 0xda))
            return;
        const size = b.readUInt16BE(i);
        if (size < 2 || i + size > end)
            return;
        if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
            if (size < 11 || b[i + 2] !== 8 || size !== 8 + 3 * b[i + 7])
                return;
            const height = b.readUInt16BE(i + 3);
            const width = b.readUInt16BE(i + 5);
            return width && height ? { width, height } : undefined;
        }
        i += size;
    }
}
