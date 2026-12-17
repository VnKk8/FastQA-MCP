// The headed indicator: what a person who watches the browser window is shown of visual targeting. While the agent
// holds a visual frame, a soft teal glow around the page and a small "FastQA · Visual" label; where an action aimed by
// a point landed, a cursor with a halo. A session that asks for no frame, a headless browser and an attached one do
// none of this work.
//
// It is one element in the page, and that has a price: a script of the application that watches the children of <html>
// can see it come and go. So it is kept away from everything fastqa does:
//   · it is drawn only between calls: after a call has read and written all it will, never during one;
//   · it is taken away, and that is confirmed, at the start of every call of the lane and before every capture, so no
//     listing, probe, check, screenshot, frame or finding is made of a page that holds it;
//   · it is built in a world of its own (an isolated world of the browser): the page's scripts share no object with it,
//     cannot reach into its closed shadow root, and what they changed of the built-in objects does not change it;
//   · it is made with DOM and CSSOM calls only, which no Content-Security-Policy or Trusted Types setting refuses;
//   · it takes no pointer event, no focus and no place in the layout, and is hidden from assistive technology.
// When taking it away cannot be confirmed, nothing more is drawn in that session.
import type { CDPSession, Page } from 'playwright';

/** How long the glow stays while a frame is held and no call comes, and the cursor after an action landed. */
export const HOLD_MS = 60_000;
export const LANDED_MS = 4_000;
/**
 * The longest a call waits for the layer to be taken away. A page that does not answer for that long (a script that
 * never ends) answers no step of the call either; the call goes on, what was asked of the page still stands and is
 * done when it answers, and the session draws no more.
 */
export const OFF_MAX_MS = 3_000;
/** The fade at the end, and the margin after which the element itself is removed. */
const FADE_MS = 260;
const WORLD = 'fastqa-visual';

/**
 * Builds the layer. Runs in the page, in the indicator's own world. `at`: where the input went, in CSS pixels of the
 * view; `ttl`: when it fades by itself (the element is removed from outside, see Indicator).
 */
export function layerInPage(o: { ttl: number; at?: { x: number; y: number } }): string {
  const NS = 'http://www.w3.org/2000/svg';
  const g = globalThis as unknown as { __fqv?: Element };
  if (g.__fqv) { g.__fqv.remove(); g.__fqv = undefined; }
  const host = document.createElement('fastqa-visual');
  host.setAttribute('aria-hidden', 'true');
  // its own inline style, each line important: a rule of the page cannot move, show or hide it
  for (const [k, v] of [['all', 'initial'], ['position', 'fixed'], ['left', '0'], ['top', '0'], ['width', '0'], ['height', '0'], ['margin', '0'], ['pointer-events', 'none'], ['z-index', '2147483647'], ['display', 'block']]) host.style.setProperty(k, v, 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  const life = (inMs: number) => `animation: in ${inMs}ms ease-out both, out 260ms ease-in ${o.ttl}ms forwards`;
  sheet.replaceSync(`
    :host { color-scheme: only light }
    * { box-sizing: border-box; pointer-events: none }
    .glow { position: fixed; inset: 0; box-shadow: inset 0 0 70px 12px rgba(25,168,143,.27), inset 0 0 30px 3px rgba(25,168,143,.24), inset 0 0 9px 0 rgba(25,168,143,.24); ${life(160)} }
    .tag { position: fixed; white-space: nowrap; width: max-content; display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 11px 0 8px;
      font: 600 12px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; letter-spacing: .01em; color: #17302c;
      background: rgba(255,255,255,.94); border-radius: 13px; box-shadow: 0 0 0 1px rgba(25,168,143,.28), 0 2px 10px rgba(0,60,52,.16); ${life(160)} }
    .tag svg { flex: none }
    .at { position: fixed; left: 0; top: 0; width: 0; height: 0; ${life(140)} }
    .halo { position: absolute; left: -26px; top: -26px; width: 52px; height: 52px; border-radius: 50%;
      background: radial-gradient(circle, rgba(25,168,143,.30) 0, rgba(25,168,143,.20) 34%, rgba(25,168,143,.07) 58%, rgba(25,168,143,0) 72%) }
    .ring { position: absolute; left: -15px; top: -15px; width: 30px; height: 30px; border-radius: 50%;
      border: 1.25px solid rgba(25,168,143,.55); box-shadow: 0 0 0 .75px rgba(255,255,255,.55), inset 0 0 0 .75px rgba(255,255,255,.35) }
    .arrow { position: absolute; left: -3px; top: -2.5px; overflow: visible; filter: drop-shadow(0 1.5px 2.5px rgba(0,50,44,.35)) }
    @keyframes in { from { opacity: 0 } to { opacity: 1 } }
    @keyframes out { to { opacity: 0 } }
    @media (prefers-reduced-motion: reduce) { .glow, .tag, .at { animation: none } }
  `);
  root.adoptedStyleSheets = [sheet];
  const box = (cls: string, parent: Node = root) => { const d = document.createElement('div'); d.className = cls; parent.appendChild(d); return d; };
  const svg = (w: number, h: number) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('width', String(w)); s.setAttribute('height', String(h)); s.setAttribute('viewBox', `0 0 ${w} ${h}`); return s; };
  const part = (parent: Element, tag: string, attrs: Record<string, string>) => { const p = document.createElementNS(NS, tag); for (const k in attrs) p.setAttribute(k, attrs[k]); parent.appendChild(p); return p; };
  box('glow');
  // the label goes to the first corner where it lies over no control of the page; without a free corner there is none
  const W = innerWidth, H = innerHeight, TW = 124, TH = 26, M = 14;
  const CONTROL = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[contenteditable=""],[contenteditable=true],[onclick]';
  const busy = (x: number, y: number) => [[x + 4, y + 4], [x + TW - 4, y + 4], [x + TW / 2, y + TH / 2], [x + 4, y + TH - 4], [x + TW - 4, y + TH - 4]]
    .some(([px, py]) => !!document.elementFromPoint(px, py)?.closest(CONTROL));
  const corners: Array<[number, number, string, string]> = [[W - TW - M, M, 'right', 'top'], [W - TW - M, H - TH - M, 'right', 'bottom'], [M, H - TH - M, 'left', 'bottom'], [M, M, 'left', 'top']];
  const free = W >= 360 && H >= 200 ? corners.find(([x, y]) => !busy(x, y)) : undefined;
  if (free) {
    const tag = box('tag'); tag.style.setProperty(free[2], `${M}px`); tag.style.setProperty(free[3], `${M}px`);
    const bolt = svg(11, 14); part(bolt, 'path', { d: 'M6.6 0.4 L0.8 8 H4.6 L3.6 13.6 L10.2 5.4 H6 Z', fill: '#19A88F' });
    tag.appendChild(bolt); tag.appendChild(document.createTextNode('FastQA · Visual'));
  }
  if (o.at) {
    const at = box('at'); at.style.transform = `translate(${o.at.x}px, ${o.at.y}px)`;
    box('halo', at); box('ring', at);
    const a = svg(22, 26); a.setAttribute('class', 'arrow');
    const lg = part(part(a, 'defs', {}), 'linearGradient', { id: 'f', x1: '0', y1: '0', x2: '0.9', y2: '1' });
    part(lg, 'stop', { offset: '0', 'stop-color': '#22BFA3' }); part(lg, 'stop', { offset: '1', 'stop-color': '#00796D' });
    // the tip of the arrow (3,2.5 of the drawing) is the point the input went to
    part(a, 'path', { d: 'M3 2.5 L3 19.2 Q3 20.3 3.9 19.6 L7.6 16.4 L10.3 22.6 Q10.7 23.5 11.6 23.1 L13.2 22.4 Q14.1 22 13.7 21.1 L11 15 L15.9 14.7 Q17.1 14.6 16.2 13.8 L4.3 2 Q3 0.9 3 2.5 Z',
      fill: 'url(#f)', stroke: '#fff', 'stroke-width': '1.6', 'stroke-linejoin': 'round', 'paint-order': 'stroke' });
    part(a, 'path', { d: 'M4.3 4.6 L4.3 16.4', stroke: 'rgba(255,255,255,.38)', 'stroke-width': '1', 'stroke-linecap': 'round', fill: 'none' });
    at.appendChild(a);
  }
  document.documentElement.appendChild(host);
  g.__fqv = host;
  return free ? 'label' : 'no label';
}

/** Takes the layer away, in the world that built it. Answers how many are left in the document: 0 confirms it. */
export function clearInPage(): number {
  const g = globalThis as unknown as { __fqv?: Element };
  g.__fqv?.remove(); g.__fqv = undefined;
  return document.documentElement.querySelectorAll(':scope > fastqa-visual').length;
}

export class Indicator {
  /** true while a layer is, or is about to be, in a page: the one check the ordinary path makes (with `busy`) */
  on = false;
  /** true while a layer is being taken away by the timer: a call that starts then waits for it */
  busy = false;
  /** where an action of the running call was sent by a point: shown when the call has ended (index.ts) */
  landed?: { page: Page; at: { x: number; y: number } };
  /** taking a layer away could not be confirmed: nothing more is drawn in this session */
  broken = false;
  private page?: Page;
  private ctx?: number;
  private drawn = false;
  private work: Promise<unknown> = Promise.resolve();
  private gone: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private readonly links = new WeakMap<Page, Promise<CDPSession | undefined>>();

  /** One connection of its own to the page, made once. A browser without one (not Chromium): no indicator. */
  private link(page: Page): Promise<CDPSession | undefined> {
    let p = this.links.get(page);
    if (!p) { p = page.context().newCDPSession(page).catch(() => undefined); this.links.set(page, p); }
    return p;
  }

  /**
   * Draws the layer: the glow and the label, and with `at` the cursor where an action landed. Never awaited by the call
   * that asks for it and never an error of that call. Call it only when the call has nothing more to read of the page.
   */
  show(page: Page, at?: { x: number; y: number }): void {
    if (this.broken || page.isClosed()) return;
    clearTimeout(this.timer);
    this.on = true; this.page = page;
    const ttl = at ? LANDED_MS : HOLD_MS;
    this.work = this.work.then(async () => {
      if (!this.on || this.page !== page) return; // taken away before the browser was asked: not drawn afterwards
      const s = await this.link(page);
      if (!s) return;
      const { frameTree } = await s.send('Page.getFrameTree');
      const { executionContextId } = await s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD });
      this.ctx = executionContextId; this.drawn = true; // from here on a layer may be in the page: off() asks
      await s.send('Runtime.evaluate', { expression: `(${layerInPage})(${JSON.stringify({ ttl, ...(at ? { at } : {}) })})`, contextId: executionContextId, returnByValue: true });
    }).catch(() => {});
    // cleanup only: after it has faded nothing of it stays in the document, also when no call comes
    this.timer = setTimeout(() => { this.busy = true; void this.off().finally(() => { this.busy = false; }); }, ttl + FADE_MS + 140);
    this.timer.unref?.();
  }

  /**
   * Takes the layer away and waits until that is confirmed: called at the start of every tool call and before every
   * capture. A document that was replaced took the layer with it.
   */
  off(): Promise<void> {
    if (!this.on) return this.gone;
    this.on = false;
    clearTimeout(this.timer);
    const page = this.page; this.page = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return this.gone = Promise.race([
      this.remove(page),
      new Promise<void>((done) => { timer = setTimeout(() => { this.broken = true; done(); }, OFF_MAX_MS); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
  }

  private async remove(page?: Page): Promise<void> {
    await this.work;
    const ctx = this.ctx, drawn = this.drawn;
    this.ctx = undefined; this.drawn = false;
    if (!drawn || !page || page.isClosed()) return;
    const s = await this.links.get(page);
    let left: number | undefined;
    if (s && ctx !== undefined) {
      left = await s.send('Runtime.evaluate', { expression: `(${clearInPage})()`, contextId: ctx, returnByValue: true })
        .then((r) => (r.exceptionDetails ? undefined : r.result.value as number), () => undefined);
    }
    if (left === 0) return;
    // its world is gone (the document was replaced, and the layer with it) or the connection broke: the page is asked
    left = await page.evaluate(() => {
      for (const e of Array.from(document.documentElement.children)) if (e.localName === 'fastqa-visual') e.remove();
      return document.documentElement.querySelectorAll(':scope > fastqa-visual').length;
    }).catch(() => (page.isClosed() ? 0 : undefined));
    if (left !== 0) { this.broken = true; this.links.delete(page); await s?.detach().catch(() => {}); }
  }
}
