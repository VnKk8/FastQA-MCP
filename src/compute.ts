import type { Browser, BrowserContext } from 'playwright';
import { closeBrowser, knownHeadless, launch, within } from './session.js';

// A lease covers context creation through its close event, including paused scripts.
// Only a process launched here is eligible for idle retirement. Never close an app.
interface Helper {
  starting: Promise<Browser>;
  users: number;
  idle?: NodeJS.Timeout;
}
let helper: Helper | undefined;
const leases = new WeakMap<BrowserContext, () => void>();
// A bounded close may finish before Playwright emits close. Release once in
// either case so a dead context cannot pin a headless helper forever.
export function releaseCompute(ctx: BrowserContext) {
  const end = leases.get(ctx);
  if (end) { leases.delete(ctx); end(); }
}
const IDLE_MS = 15_000;

function start(): Helper {
  const h: Helper = { starting: launch(true, true), users: 0 };
  h.starting.then(b => b.once('disconnected', () => {
    if (helper === h) helper = undefined;
    clearTimeout(h.idle);
  }), () => { if (helper === h) helper = undefined; });
  return h;
}

export async function stopCompute(maxMs: number) {
  const h = helper;
  if (!h) return 'closed';
  helper = undefined;
  clearTimeout(h.idle);
  const closed = h.starting.then(b => closeBrowser(b, { maxMs }), () => 'closed' as const);
  return await within(closed, maxMs) ? closed : 'pending';
}

export async function computeContext(app: Browser, signal?: AbortSignal): Promise<BrowserContext> {
  const options = { serviceWorkers: 'block' as const, acceptDownloads: false };
  signal?.throwIfAborted();
  if (knownHeadless(app)) return app.newContext(options);
  const h = helper ??= start();
  clearTimeout(h.idle);
  h.users++;
  const release = () => {
    if (--h.users || helper !== h) return;
    h.idle = setTimeout(() => { if (helper === h && !h.users) void stopCompute(3000); }, IDLE_MS);
    h.idle.unref?.();
  };
  try {
    const browser = await h.starting;
    signal?.throwIfAborted();
    if (helper !== h) throw new Error('Internal browser closed');
    const ctx = await browser.newContext(options);
    leases.set(ctx, release);
    ctx.once('close', () => releaseCompute(ctx));
    return ctx;
  } catch (e) { release(); throw e; }
}

// The only input here is Playwright's JPEG. SOF dimensions suffice for the
// pixel budget even if the image is rotated. Unknown encodings use the decoder.
export function jpegPixels(b: Buffer): number | undefined {
  const s = jpegSize(b);
  return s ? s.width * s.height : undefined;
}

/**
 * The width and height a JPEG declares in its frame header (SOF0-2), read from the bytes that are returned: the truth
 * of an image whose pixels are coordinates (visual-frame.ts). Bounded to the first 256 KiB of headers; a file that is
 * cut, a size of 0 and an encoding it does not know give undefined, never a guess.
 */
export function jpegSize(b: Buffer): { width: number; height: number } | undefined {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9) return;
  const end = Math.min(256 * 1024, b.length - 2);
  for (let i = 2; i + 4 <= end;) {
    if (b[i++] !== 0xff) return;
    while (i < end && b[i] === 0xff) i++;
    if (i + 3 > end) return;
    const tag = b[i++];
    if (tag === 0 || tag === 1 || (tag >= 0xd0 && tag <= 0xda)) return;
    const size = b.readUInt16BE(i);
    if (size < 2 || i + size > end) return;
    if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
      if (size < 11 || b[i+2] !== 8 || size !== 8 + 3 * b[i+7]) return;
      const height = b.readUInt16BE(i+3); const width = b.readUInt16BE(i+5);
      return width && height ? { width, height } : undefined;
    }
    i += size;
  }
}
