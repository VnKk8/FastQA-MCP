// What a visual frame cannot see by itself: that the page went on after the image was taken. A frame ends with every
// action and navigation of the session (visual-frame.ts), but a page also changes on its own: rows are sorted again, a
// dialog opens over the place, a canvas is redrawn by a timer. The point would then land on something the image never
// showed there.
//
// Two looks answer it, both asked only at the moment a point is acted on, and only on the visual path:
//   · the watch: when a frame is captured, where every element on the screen lies is noted, and what changes in the
//     document from then on is followed, in a world of the browser's own that the page's scripts share nothing with.
//     At the point: the element there must have been on the screen then, at the same place, shown as it is now, and
//     nothing in it or in its row may have changed.
//   · the pixels: what is drawn on a canvas is in no document. For a point on one, the screen is captured once more
//     as the frame was, and the place around the point must still show what the frame shows there.
// Either says "changed" when it cannot tell: a point is refused then, never moved. What changes elsewhere on the page
// (a clock, a list that grows further down) refuses nothing.
import type { Browser, CDPSession, Page } from 'playwright';
import { computeContext, releaseCompute } from './compute.js';
import { within, ROWS } from './session.js';

const WORLD = 'fastqa-watch';
/** Elements looked at when a frame is captured (about a microsecond each). Past it, an element not reached is not acted on by a point. */
const WALK_MAX = 60_000;
/** Places of the document that changed since, kept apart. Past it the page counts as changed everywhere. */
const CHANGED_MAX = 400;
/** Around a point on a canvas: half the side, in CSS pixels, of the square that must still show what the frame shows. */
export const PIXEL_BOX = 24;

// (a change inside the record container of the thing at the point counts as a change of it: ROWS, the rows, list
// items, articles and cards that a name is told apart by elsewhere)
const CONTROLS = 'button,a[href],input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=slider]';

interface Link { s: CDPSession; ctx?: number }
const links = new WeakMap<Page, Promise<Link | undefined>>();
const link = (page: Page): Promise<Link | undefined> => {
  let p = links.get(page);
  if (!p) { p = page.context().newCDPSession(page).then((s) => ({ s }), () => undefined); links.set(page, p); }
  return p;
};

/** In the watch's own world: notes where everything on the screen lies and follows what changes from now on. */
function startInPage(a: { max: number; changedMax: number }): { kept: number; partial: boolean } {
  const g = globalThis as unknown as { __fqw?: { stop(): void } };
  g.__fqw?.stop();
  const W = innerWidth; const H = innerHeight;
  const shown = (el: Element): boolean => {
    try { return (el as Element & { checkVisibility(o: object): boolean }).checkVisibility({ visibilityProperty: true, opacityProperty: true, checkVisibilityCSS: true, checkOpacity: true }); } catch { return true; }
  };
  const places = new Map<Element, [number, number, number, number, boolean]>();
  const roots: Array<Document | ShadowRoot> = [document];
  let seen = 0; let partial = false;
  for (let i = 0; i < roots.length && !partial; i++) {
    const all = roots[i].querySelectorAll('*');
    for (let j = 0; j < all.length; j++) {
      if (++seen > a.max) { partial = true; break; }
      const el = all[j];
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const r = el.getBoundingClientRect();
      if ((!r.width && !r.height) || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
      places.set(el, [r.left, r.top, r.width, r.height, shown(el)]);
    }
  }
  // what FastQA and the browser driver put under <html> for a moment (the headed indicator, the covers of a
  // screenshot) and the refs a listing writes are no change of the page
  const ours = (n: Node) => n.nodeName === 'FASTQA-VISUAL' || n.nodeName === 'X-PW-GLASS';
  const content = new Set<Node>(); const attrs = new Set<Element>();
  const state = { over: false };
  const note = (list: MutationRecord[]) => {
    for (const m of list) {
      if (ours(m.target)) continue;
      if (m.type === 'attributes') {
        if (m.attributeName === 'data-fq') continue;
        if (attrs.size >= a.changedMax) state.over = true; else attrs.add(m.target as Element);
        continue;
      }
      if (m.type === 'childList' && m.target === document.documentElement) {
        let own = true;
        m.addedNodes.forEach((n) => { if (!ours(n)) own = false; });
        m.removedNodes.forEach((n) => { if (!ours(n)) own = false; });
        if (own) continue;
      }
      if (content.size >= a.changedMax) state.over = true; else content.add(m.target);
    }
  };
  const mo = new MutationObserver(note);
  for (const r of roots) mo.observe(r, { subtree: true, childList: true, attributes: true, characterData: true });
  (g as Record<string, unknown>).__fqw = {
    places, content, attrs, state, partial, shown,
    flush: () => note(mo.takeRecords()),
    stop: () => { mo.disconnect(); places.clear(); content.clear(); attrs.clear(); delete (g as Record<string, unknown>).__fqw; },
  };
  return { kept: places.size, partial };
}

/**
 * In the watch's own world: why a point no longer means what the frame showed there, or '' when it does. 'gone': the
 * watch is not there (the document was replaced).
 */
function askInPage(a: { pts: Array<[number, number]>; rows: string; controls: string }): string {
  const w = (globalThis as unknown as { __fqw?: {
    places: Map<Element, [number, number, number, number, boolean]>; content: Set<Node>; attrs: Set<Element>;
    state: { over: boolean }; partial: boolean; shown(el: Element): boolean; flush(): void;
  } }).__fqw;
  if (!w) return 'gone';
  w.flush();
  if (w.state.over) return 'the page changed in more places than are followed since the frame was captured';
  const up = (n: Node): Node | null => n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
  /** `inner` is `outer` or lies in it, through shadow roots as well */
  const holds = (outer: Node, inner: Node | null): boolean => { for (let n = inner; n; n = up(n)) if (n === outer) return true; return false; };
  const closest = (el: Element, sel: string): Element | null => {
    for (let n: Element | null = el; n;) { const c = n.closest(sel); if (c) return c; const root = n.getRootNode(); n = root instanceof ShadowRoot ? root.host : null; }
    return null;
  };
  // (the name of an element is the page's to choose: kept short, as every text of the page in a result is)
  const words = (el: Element) => `<${el.tagName.toLowerCase().slice(0, 40)}>`;
  const big = (innerWidth * innerHeight) / 4;
  const area = (el: Element) => { const b = el.getBoundingClientRect(); return b.width * b.height; };
  for (const [x, y] of a.pts) {
    let el = document.elementFromPoint(x, y);
    for (let depth = 0; el && el.shadowRoot && depth < 12; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (!el) continue; // a point on nothing is refused by the hit check
    const was = w.places.get(el);
    if (!was) {
      return w.partial ? `the page holds more elements than are followed for a frame, and the ${words(el)} at the point is not one of them`
        : `the ${words(el)} at the point was not on the screen when the frame was captured (it appeared or came there since)`;
    }
    const r = el.getBoundingClientRect();
    if (Math.abs(r.left - was[0]) > 1 || Math.abs(r.top - was[1]) > 1 || Math.abs(r.width - was[2]) > 1 || Math.abs(r.height - was[3]) > 1) {
      return `the ${words(el)} at the point moved or changed its size since the frame was captured`;
    }
    if (was[4] !== w.shown(el)) return `the ${words(el)} at the point was ${was[4] ? 'shown' : 'hidden'} when the frame was captured and is ${was[4] ? 'hidden' : 'shown'} now`;
    // the page itself (a point on its empty ground): where it lies is all there is to compare
    if (el === document.documentElement || el === document.body) continue;
    const control = closest(el, a.controls) ?? el;
    const row = closest(control, a.rows);
    const inRow = !!row && area(row) <= big;
    const scope = inRow ? row! : control;
    const narrow = area(scope) <= big;
    const mine = (c: Node | null): boolean => !!c && (c === el || c === scope || (narrow && holds(scope, c)));
    for (const n of w.content) {
      const c = n.nodeType === 1 ? n : n.parentNode;
      if (mine(c)) return `${inRow ? `the ${words(scope)} the point lies in` : `the ${words(el)} at the point`} changed since the frame was captured`;
    }
    for (const c of w.attrs) {
      if (mine(c)) return `${inRow ? `the ${words(scope)} the point lies in` : `the ${words(el)} at the point`} changed since the frame was captured`;
      if (c !== document.documentElement && c !== document.body && holds(c, el)) return `a ${words(c)} the point lies in changed since the frame was captured, which may have changed what is shown at the point`;
    }
  }
  return '';
}

/** A watch on a page's document, started when a frame was captured. */
export interface Watch { page: Page; partial: boolean }

const send = async (page: Page, fn: (a: never) => unknown, arg: unknown, fresh: boolean): Promise<{ value?: unknown; lost?: boolean }> => {
  const l = await link(page);
  if (!l) return { lost: true };
  const run = async () => {
    if (l.ctx === undefined) {
      if (!fresh) return { lost: true as const };
      const { frameTree } = await l.s.send('Page.getFrameTree');
      l.ctx = (await l.s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD })).executionContextId;
    }
    const r = await l.s.send('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(arg)})`, contextId: l.ctx, returnByValue: true });
    if (r.exceptionDetails) throw new Error('watch failed');
    return { value: r.result.value as unknown };
  };
  try { return await run(); } catch {
    // its world is gone with the document it was made in (a navigation): made again for a new watch, lost for an old one
    l.ctx = undefined;
    if (!fresh) return { lost: true };
    try { return await run(); } catch { l.ctx = undefined; return { lost: true }; }
  }
};

/** Starts the watch of a frame that is about to be captured. undefined: the page cannot be watched, and gets no frame. */
export async function startWatch(page: Page): Promise<Watch | undefined> {
  const r = await send(page, startInPage as (a: never) => unknown, { max: WALK_MAX, changedMax: CHANGED_MAX }, true);
  const v = r.value as { kept: number; partial: boolean } | undefined;
  return v && typeof v.kept === 'number' ? { page, partial: !!v.partial } : undefined;
}

/**
 * Why the points of a frame no longer mean what its image showed there ('' when they do). 'gone': the document the
 * frame was captured in is no longer there, or the page could not be asked.
 */
export async function askWatch(w: Watch, pts: Array<{ x: number; y: number }>): Promise<string> {
  const r = await send(w.page, askInPage as (a: never) => unknown, { pts: pts.map((p) => [p.x, p.y]), rows: ROWS, controls: CONTROLS }, false);
  return r.lost || typeof r.value !== 'string' ? 'gone' : r.value;
}

/** Ends a watch: nothing of the page is followed or kept any longer. Never an error of the caller. */
export function endWatch(w: Watch | undefined): void {
  if (!w || w.page.isClosed()) return;
  void send(w.page, (() => { (globalThis as unknown as { __fqw?: { stop(): void } }).__fqw?.stop(); }) as (a: never) => unknown, null, false).catch(() => {});
}

/**
 * Two captures of one view, taken the same way: do they show the same around each point? true when they do, false when
 * a place differs, undefined when it could not be told. Bytes that are equal are the same image and nothing is decoded;
 * else both are decoded in the helper the server keeps for such work (never in the tested page) and the squares compared.
 */
export async function samePixels(app: Browser | undefined, a: Buffer, b: Buffer, pts: Array<{ x: number; y: number }>, half: number, signal?: AbortSignal): Promise<boolean | undefined> {
  if (a.equals(b)) return true;
  if (!app) return undefined;
  let ctx: Awaited<ReturnType<Browser['newContext']>> | undefined;
  try {
    ctx = await computeContext(app, signal);
    const page = await ctx.newPage();
    return await page.evaluate(async ({ one, two, pts, half }) => {
      const bitmap = async (b64: string) => {
        const raw = atob(b64); const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      };
      const [p, q] = await Promise.all([bitmap(one), bitmap(two)]);
      if (p.width !== q.width || p.height !== q.height) return false;
      for (const [cx, cy] of pts) {
        const x0 = Math.max(0, Math.floor(cx - half)); const y0 = Math.max(0, Math.floor(cy - half));
        const w = Math.min(p.width, Math.ceil(cx + half)) - x0; const h = Math.min(p.height, Math.ceil(cy + half)) - y0;
        if (w <= 0 || h <= 0) continue;
        const px = (bmp: ImageBitmap) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(bmp, x0, y0, w, h, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
        const d1 = px(p); const d2 = px(q);
        // two captures of one screen decode alike; a place counts as changed when more than a few of its pixels differ clearly
        let n = 0;
        for (let i = 0; i < d1.length; i += 4) if (Math.abs(d1[i] - d2[i]) > 32 || Math.abs(d1[i + 1] - d2[i + 1]) > 32 || Math.abs(d1[i + 2] - d2[i + 2]) > 32) n++;
        if (n > Math.max(3, (w * h) / 200)) return false;
      }
      return true;
    }, { one: a.toString('base64'), two: b.toString('base64'), pts: pts.map((p) => [p.x, p.y] as [number, number]), half });
  } catch { return undefined; } finally {
    if (ctx) { await within(ctx.close().catch(() => {}), 3000); releaseCompute(ctx); }
  }
}
