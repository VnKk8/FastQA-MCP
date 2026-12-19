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
    const h = { starting: launch(true, true), users: 0 };
    h.starting.then(b => b.once('disconnected', () => {
        if (helper === h)
            helper = undefined;
        clearTimeout(h.idle);
    }), () => { if (helper === h)
        helper = undefined; });
    return h;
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
    const options = { serviceWorkers: 'block', acceptDownloads: false };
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
async function keep(app) {
    const ctx = await computeContext(app);
    try {
        const k = { ctx, page: await ctx.newPage(), users: 0 };
        ctx.once('close', () => { k.dead = true; clearTimeout(k.idle); });
        // a page whose process died is still "open" to the driver: it is not used again
        k.page.once('crash', () => { k.dead = true; });
        return k;
    }
    catch (e) {
        await within(ctx.close().catch(() => { }), 3000);
        releaseCompute(ctx);
        throw e;
    }
}
async function letGo(app, k, mine) {
    k.dead = true;
    clearTimeout(k.idle);
    if (kept.get(app) === mine)
        kept.delete(app);
    await within(k.ctx.close().catch(() => { }), 3000);
    releaseCompute(k.ctx);
}
export async function withImagePage(app, signal, work) {
    for (let tries = 0;; tries++) {
        signal?.throwIfAborted();
        let p = kept.get(app);
        if (!p) {
            p = keep(app);
            kept.set(app, p);
            const made = p;
            made.catch(() => { if (kept.get(app) === made)
                kept.delete(app); });
        }
        const mine = p;
        const k = await mine;
        // one that closed meanwhile (its idle time ran out, or its browser went) is not used: another is made, once
        if (k.dead || k.page.isClosed()) {
            if (kept.get(app) === mine)
                kept.delete(app);
            if (tries)
                throw new Error('no page for image work');
            continue;
        }
        clearTimeout(k.idle);
        k.users++;
        try {
            signal?.throwIfAborted();
            return await work(k.page);
        }
        finally {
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
