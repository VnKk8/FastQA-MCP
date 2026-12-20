// The headed indicator: what a person who watches the browser window is shown of visual targeting. While the agent
// aims by sight, a soft teal glow around the page and a small "FastQA · Visual" label; where an action aimed by a
// point landed, a painted cursor in an open brush ring, which stays there and glides to the place of the next one. A session that asks for no frame, a headless browser and an attached one do
// none of this work.
//
// The glow is steady for the whole stretch of visual work: from the first frame until a call ends that neither holds
// a frame nor aimed by a point (or a minute passes without one). A glow that went off for every call and came back
// after it flickered, which is what a person watching may not be shown.
//
// It is one element in the page, and that has a price: during such a stretch a script of the application that looks
// at the children of <html> can see it, and so can a selector that matches every child of <html>. What limits that:
//   · it is drawn or changed only when a call has ended, never in the middle of one;
//   · it is taken away, and that is confirmed, before every capture, so no screenshot, frame or failure image holds
//     it, and it is back when that call has ended;
//   · fastqa's own watch of the page does not count it (probe.ts), and it has no text, no size and no role;
//   · it is built in a world of its own (an isolated world of the browser): the page's scripts share no object with it,
//     cannot reach into its closed shadow root, and what they changed of the built-in objects does not change it;
//   · it is made with DOM and CSSOM calls only, which no Content-Security-Policy or Trusted Types setting refuses;
//   · it takes no pointer event, no focus and no place in the layout, and is hidden from assistive technology.
// When taking it away cannot be confirmed, nothing more is drawn in that session, and until it is confirmed no
// capture is called free of it: a frame is not given, and a screenshot says that the layer may be in it (clear()).
// Only what this session put there is ever taken away: the layer carries a mark that is made anew for every session,
// and an element of the application with the same name is not touched.
import { randomBytes } from 'node:crypto';
import type { CDPSession, Page } from 'playwright';

/** How long the glow and the cursor stay when nothing more is asked of the session. */
export const HOLD_MS = 60_000;
/** How long the cursor takes to the place of the next action, and through a drag (from its start to its end). */
export const GLIDE_MS = 300;
export const DRAG_GLIDE_MS = 520;
/** The ring's pulse when the cursor has arrived. */
const PULSE_MS = 360;
/**
 * The longest a call waits for the layer to be taken away. A page that does not answer for that long (a script that
 * never ends) answers no step of the call either; the call goes on, what was asked of the page still stands and is
 * done when it answers, and the session draws no more.
 */
export const OFF_MAX_MS = 3_000;
/** How long a capture waits for a page to say that a layer whose removal was not confirmed earlier is gone. */
const CLEAR_ASK_MS = 1_500;
/** The fade at the end, and the margin after which the element itself is removed. */
const FADE_MS = 260;
const WORLD = 'fastqa-visual';

/**
 * Builds the layer. Runs in the page, in the indicator's own world. `at`: where the input went, in CSS pixels of the
 * view; `ttl`: when it fades by itself (the element is removed from outside, see Indicator).
 */
/**
 * `prev`: where the cursor was, to glide from (`via`: through the start of a drag), over `dur` ms of which `elapsed`
 * have passed (a layer drawn again in the middle of a glide goes on with it); `pop`: the cursor is new and fades in.
 */
export function layerInPage(o: { ttl: number; mark: string; at?: { x: number; y: number }; prev?: { x: number; y: number }; via?: { x: number; y: number }; dur?: number; pulse?: number; elapsed?: number; pop?: boolean; instant?: boolean }): string {
  const NS = 'http://www.w3.org/2000/svg';
  const g = globalThis as unknown as { __fqv?: Element; __fqvOut?: () => void };
  // the layer that is there (built by this world or by an earlier one) is replaced in the same task: the window is
  // never painted without it, and the glow of the new one does not fade in again
  const old = Array.from(document.documentElement.children).filter((e) => e.localName === 'fastqa-visual' && e.getAttribute('data-fqv') === o.mark);
  for (const e of old) e.remove();
  g.__fqv = undefined;
  const quick = !!o.instant || old.length > 0;
  const host = document.createElement('fastqa-visual');
  host.setAttribute('aria-hidden', 'true');
  host.setAttribute('data-fqv', o.mark); // whose it is: only a layer with this session's mark is ever replaced or taken away
  // its own inline style, each line important: a rule of the page cannot move, show or hide it
  for (const [k, v] of [['all', 'initial'], ['position', 'fixed'], ['left', '0'], ['top', '0'], ['width', '0'], ['height', '0'], ['margin', '0'], ['pointer-events', 'none'], ['z-index', '2147483647'], ['display', 'block']]) host.style.setProperty(k, v, 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  // (a part that is there at once has no animation in: it is painted whole in its first frame)
  const life = (inMs: number, ttl = o.ttl) => `animation: ${inMs ? `in ${inMs}ms ease-out both, ` : ''}out 260ms ease-in ${ttl}ms forwards`;
  sheet.replaceSync(`
    :host { color-scheme: only light }
    * { box-sizing: border-box; pointer-events: none }
    .glow { position: fixed; inset: 0; box-shadow: inset 0 0 92px 16px rgba(25,168,143,.27), inset 0 0 40px 4px rgba(25,168,143,.24), inset 0 0 12px 0 rgba(25,168,143,.24); ${life(quick ? 0 : 160)} }
    .tag { position: fixed; white-space: nowrap; width: max-content; display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 11px 0 8px;
      font: 600 12px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; letter-spacing: .01em; color: #17302c;
      background: rgba(255,255,255,.94); border-radius: 13px; box-shadow: 0 0 0 1px rgba(25,168,143,.28), 0 2px 10px rgba(0,60,52,.16); ${life(quick ? 0 : 160)} }
    .tag svg { flex: none }
    .at { position: fixed; left: 0; top: 0; width: 0; height: 0; ${life(o.pop ? 140 : 0)} }
    .ring { position: absolute; left: -16px; top: -16px; overflow: visible; transform-origin: 16px 16px }
    .arrow { position: absolute; left: -2px; top: -2px; overflow: visible }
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
    const T = (p: { x: number; y: number }) => `translate(${p.x}px, ${p.y}px)`;
    const at = box('at'); at.style.transform = T(o.at);
    // painted, as a brush would: an open ring around the point and an arrow whose tip is the point. Each lies on a
    // white copy of itself that is a little wider, so that it reads on a light page, a dark one and a teal one
    const RING = 'M-9.6 -3.6L-9.2 -4.5L-9 -5.5L-8.4 -6.3L-8.1 -7.1L-7.4 -7.8L-6.7 -8.5L-5.9 -8.9L-5 -9.5L-4.1 -9.5L-3.1 -10L-2.2 -9.9L-1.2 -10.1L-0.2 -9.8L0.8 -9.9L1.7 -9.7L2.6 -9.6L3.6 -9.5L4.6 -9.2L5.4 -8.7L6.3 -8.3L7.3 -7.8L8 -7.3L8.6 -6.6L9.3 -5.8L10 -5L10.5 -4L10.7 -3.1L10.5 -2.1L10.9 -1.1L10.9 -0.1L10.7 0.9L10.2 1.8L9.8 2.8L9.5 3.7L9.1 4.5L8.5 5.4L8 6.2L7.5 7.2L6.8 8L6.4 8.7L5.7 9.4L4.7 9.8L3.8 10.4L2.9 10.9L2 11.3L0.9 11.1L-0.1 11.1L-1.1 11.4L-2.1 10.9L-3 10.5L-4 10.3L-4.8 9.6L-5.7 9.1L-6.6 8.4L-7.1 7.8L-7.8 7L-8.6 6.1L-9.1 5.3L-9.7 4.5L-10.4 3.7L-12.6 0.4L-10.5 4.3L-11.8 2.5L-10.9 4.5L-11.3 4.2L-10.6 5.1L-10 6L-9.5 6.9L-8.6 7.7L-7.8 8.3L-7.1 9.2L-6.5 10L-5.5 10.4L-4.5 11.2L-3.6 11.8L-2.4 12L-1.3 12.4L-0.2 12.6L1 12.6L2.2 12.4L3.3 12.1L4.5 11.6L5.6 11.1L6.4 10.4L7.2 9.7L8.2 9L8.8 7.9L9.5 7L10.1 6.3L10.7 5.3L11.1 4.4L11.3 3.4L12 2.4L12.1 1.2L12.5 0.1L12.6 -1.1L12.6 -2.3L12.4 -3.5L12 -4.6L11.4 -5.8L11 -6.8L10.1 -7.7L9.4 -8.6L8.4 -9.4L7.3 -10L6.2 -10.6L5.2 -11.1L4.2 -11.3L3.2 -11.8L2.1 -11.7L1.1 -12L0 -12.4L-1.2 -12.3L-2.3 -12.4L-3.5 -12.1L-4.7 -11.9L-5.8 -11.6L-7.1 -11L-8 -10.3L-9.2 -9.7L-10.1 -8.7L-10.7 -7.7L-11.4 -6.5L-11.7 -5.3L-12.1 -4.3Z';
    const ARROW = 'M0 0L0 1.4L0.1 2.2L0.2 3.5L-0.3 4.6L-0.2 5.2L0.3 6.2L-0.1 7.3L-0.3 8.7L0.3 9.9L0.1 10.5L0.1 11.8L-0.2 13.2L-0.3 14.2L-0.2 14.8L0.1 16.3L1.1 15.6L1.9 14.8L2.3 13.8L3.3 13.2L4.3 12.2L5 13.3L5.5 14.5L5.6 15.5L6.3 16.5L6.6 17.8L7.3 18.5L8.6 18.1L9.6 17.5L9.1 16.2L8.8 15.5L8.3 14.3L7.8 13.2L7.6 12.2L6.7 11.6L8.1 11.5L9.4 11.2L10.2 11.3L11.3 11.5L12.2 11.2L11.6 10.3L10.6 10L10 9.1L9 8.4L8.1 7.5L7.6 6.7L6.6 5.8L6 5.4L4.9 4.4L4.3 3.7L3.1 3L2.6 2.2L1.3 1.5L0.6 1.1Z';
    const painted = (s: Element, d: string, edge: string) => {
      part(s, 'path', { d, fill: '#fff', stroke: '#fff', 'stroke-width': edge, 'stroke-linejoin': 'round', opacity: '.92' });
      part(s, 'path', { d, fill: '#19A88F' });
    };
    const ring = svg(32, 32); ring.setAttribute('class', 'ring'); ring.setAttribute('viewBox', '-16 -16 32 32'); painted(ring, RING, '1.2'); at.appendChild(ring);
    // the cursor comes from where it was (through the start of a drag), and the ring pulses once when it has arrived
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dur = o.prev ? o.dur ?? 300 : 0, past = o.elapsed ?? 0, pulse = o.pulse ?? 0;
    if (o.prev && !still && past < dur) {
      const move = at.animate(o.via ? [{ transform: T(o.prev) }, { transform: T(o.via), offset: 0.4 }, { transform: T(o.at) }] : [{ transform: T(o.prev) }, { transform: T(o.at) }],
        { duration: dur, easing: 'cubic-bezier(.3,.6,.25,1)', fill: 'both' });
      if (past) move.currentTime = past;
    }
    if (pulse && !still && past < dur + pulse) {
      const beat = ring.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.75)', opacity: 0.3 }, { transform: 'scale(1)', opacity: 1 }], { duration: pulse, delay: dur, easing: 'ease-out' });
      if (past) beat.currentTime = past;
    }
    // 12 by 19: a pointer the size of the system's, not larger. Its tip (0,0 of the drawing) is the point the input went to
    const a = svg(18, 23); a.setAttribute('class', 'arrow'); a.setAttribute('viewBox', '-2 -2 18 23'); painted(a, ARROW, '1.6');
    at.appendChild(a);
  }
  document.documentElement.appendChild(host);
  g.__fqv = host;
  // the end of a stretch: what is shown fades, and the element is removed from outside when it has (Indicator.end)
  g.__fqvOut = () => { for (const e of Array.from(root.children)) (e as HTMLElement).style.animation = 'out 260ms ease-in forwards'; };
  return free ? 'label' : 'no label';
}

/**
 * Takes the layer away: the one this world built, and any other with this session's mark. Answers how many of the
 * session's are left in the document: 0 confirms it. An element of the page's own with the same name stays.
 */
export function clearInPage(mark: string): number {
  const g = globalThis as unknown as { __fqv?: Element; __fqvOut?: () => void };
  if (g.__fqv && g.__fqv.getAttribute('data-fqv') === mark) g.__fqv.remove();
  g.__fqv = undefined; g.__fqvOut = undefined;
  const mine = () => Array.from(document.documentElement.children).filter((e) => e.localName === 'fastqa-visual' && e.getAttribute('data-fqv') === mark);
  for (const e of mine()) e.remove();
  return mine().length;
}

export class Indicator {
  /** true while a layer is, or is about to be, in a page: the one check the ordinary path makes (with `busy`) */
  on = false;
  /** true while a layer is being taken away by the timer: a call that starts then waits for it */
  busy = false;
  /** where an action of the running call was sent by a point: shown when the call has ended (index.ts) */
  landed?: { page: Page; at: { x: number; y: number }; via?: { x: number; y: number } };
  /** a step of the running call aimed by a point, sent or refused: the agent is still aiming by sight */
  aimed = false;
  /** the layer was taken away for a capture of the running call: when it comes back, it does not fade in */
  resume = false;
  /** the stretch has ended and what is shown fades: a layer asked for now is drawn anew */
  private fading = false;
  /** where the cursor stands in this stretch: drawn again with every layer, and where the next one glides from */
  private last?: { page: Page; at: { x: number; y: number } };
  /** the glide that brought it there, so that a layer drawn again before it has ended goes on with it */
  private move?: { prev?: { x: number; y: number }; via?: { x: number; y: number }; t0: number; dur: number };
  /** taking a layer away could not be confirmed: nothing more is drawn in this session */
  broken = false;
  private page?: Page;
  private ctx?: number;
  private drawn = false;
  private work: Promise<unknown> = Promise.resolve();
  private gone: Promise<boolean> = Promise.resolve(true);
  /** this session's mark on its layer */
  private readonly mark = randomBytes(6).toString('hex');
  /** counts every taking away: a draw that was asked before one is not made after it */
  private gen = 0;
  /** a page whose layer was asked away without that being confirmed: until it is, no capture of it is called free of it */
  private unsure?: Page;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly links = new WeakMap<Page, Promise<CDPSession | undefined>>();

  /** `hold`: how long the layer stays when nothing more is asked (a test gives a short one). */
  constructor(private readonly hold = HOLD_MS) {}

  /** One connection of its own to the page, made once. A browser without one (not Chromium): no indicator. */
  private link(page: Page): Promise<CDPSession | undefined> {
    let p = this.links.get(page);
    if (!p) { p = page.context().newCDPSession(page).catch(() => undefined); this.links.set(page, p); }
    return p;
  }

  /** A layer is in this page and stays: asking for the glow again would change nothing. */
  shows(page: Page): boolean { return this.on && this.page === page && !this.fading; }

  /**
   * Draws the layer: the glow and the label, and the cursor. With `at`, an action landed there: the cursor glides to
   * it from where it stood (`via`: through the start of a drag) and its ring pulses once; without, the cursor stands
   * where the last action of the stretch landed. A layer that is there is replaced without a gap. Never awaited by
   * the call that asks for it and never an error of that call. Call it only when the call has ended.
   */
  show(page: Page, at?: { x: number; y: number }, via?: { x: number; y: number }): void {
    if (this.broken || page.isClosed()) return;
    if (this.on && this.page !== page) void this.off(); // another window: the layer of the one before goes
    clearTimeout(this.timer);
    const instant = this.resume;
    this.on = true; this.page = page; this.fading = false; this.resume = false;
    const ttl = this.hold;
    const stood = this.last?.page === page ? this.last.at : undefined;
    if (at) {
      const prev = stood ?? via;
      this.move = { prev, via: stood ? via : undefined, t0: Date.now(), dur: !prev ? 0 : stood && via ? DRAG_GLIDE_MS : GLIDE_MS };
      this.last = { page, at };
    }
    const cursor = at ?? stood;
    const gone = this.gone; const gen = this.gen;
    this.work = Promise.all([this.work, gone]).then(async () => {
      if (!this.on || this.page !== page || gen !== this.gen) return; // taken away before the browser was asked: not drawn afterwards
      const s = await this.link(page);
      if (!s) return;
      const { frameTree } = await s.send('Page.getFrameTree');
      const { executionContextId } = await s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD });
      if (gen !== this.gen) return; // taken away while its world was made: never drawn late
      this.ctx = executionContextId; this.drawn = true; // from here on a layer may be in the page: off() asks
      await s.send('Runtime.evaluate', { expression: `(${layerInPage})(${JSON.stringify({ ttl, mark: this.mark, ...this.cursorPart(cursor, !!at), ...(instant ? { instant } : {}) })})`, contextId: executionContextId, returnByValue: true });
    }).catch(() => {});
    // cleanup only: after it has faded nothing of it stays in the document, also when no call comes
    this.timer = setTimeout(() => { this.last = undefined; this.move = undefined; this.busy = true; void this.off().finally(() => { this.busy = false; }); }, ttl + FADE_MS + 140);
    this.timer.unref?.();
  }

  /** What the page is told of the cursor: its place, and of a glide that has not ended where it came from and how far it is. */
  private cursorPart(cursor: { x: number; y: number } | undefined, landedNow: boolean): object {
    if (!cursor) return {};
    const m = this.move;
    const elapsed = m ? Date.now() - m.t0 : 0;
    if (!m || elapsed >= m.dur + PULSE_MS) return { at: cursor };
    return { at: cursor, ...(m.prev ? { prev: m.prev, dur: m.dur } : {}), ...(m.via ? { via: m.via } : {}), pulse: PULSE_MS, ...(landedNow ? {} : { elapsed }), ...(landedNow && !m.prev ? { pop: true } : {}) };
  }

  /**
   * The stretch of visual work has ended: what is shown fades and is then removed. Not awaited; a capture or a new
   * frame that comes while it fades takes it away or replaces it as usual.
   */
  end(): void {
    this.resume = false;
    this.last = undefined; this.move = undefined;
    if (!this.on || this.fading) return;
    this.fading = true;
    const page = this.page;
    clearTimeout(this.timer);
    this.work = this.work.then(async () => {
      if (!this.on || this.page !== page || !page || this.ctx === undefined) return;
      const s = await this.links.get(page);
      await s?.send('Runtime.evaluate', { expression: 'globalThis.__fqvOut && globalThis.__fqvOut()', contextId: this.ctx });
    }).catch(() => {});
    this.timer = setTimeout(() => { this.busy = true; void this.off().finally(() => { this.busy = false; }); }, FADE_MS + 140);
    this.timer.unref?.();
  }

  /** Takes the layer away for a capture, confirmed like off(); when the call has ended it is back without fading in. */
  hide(): Promise<boolean> {
    if (this.on && !this.fading) this.resume = true;
    return this.off();
  }

  /**
   * Before a capture: is the page free of this session's layer? true only when that is confirmed. A layer that is shown
   * is taken away first. One whose removal was not confirmed earlier is asked about once more, for a bounded time; the
   * answer stays false until the page says that none is left (or the page is gone).
   */
  async clear(of?: Page): Promise<boolean> {
    if (this.on || this.busy) await this.hide(); else await this.gone;
    // (a removal that was late and has been confirmed since, or one of a page that is gone, leaves nothing open)
    const page = this.unsure;
    if (!page || (of && page !== of)) return true;
    if (page.isClosed()) { this.unsure = undefined; return true; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const left = await Promise.race([
      this.sweep(page),
      new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), CLEAR_ASK_MS); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
    if (left !== 0) return false;
    if (this.unsure === page) this.unsure = undefined;
    return true;
  }

  /** Asks the page itself to take this session's layers away; how many are left (0 also for a page that is gone). */
  private sweep(page: Page): Promise<number | undefined> {
    return page.evaluate((mark) => {
      const mine = () => Array.from(document.documentElement.children).filter((e) => e.localName === 'fastqa-visual' && e.getAttribute('data-fqv') === mark);
      for (const e of mine()) e.remove();
      return mine().length;
    }, this.mark).catch(() => (page.isClosed() ? 0 : undefined));
  }

  /**
   * Takes the layer away and waits until that is confirmed: before every capture, when the stretch has faded out and
   * when no call came for HOLD_MS. A document that was replaced took the layer with it.
   */
  off(): Promise<boolean> {
    if (!this.on) return this.gone;
    this.on = false; this.fading = false; this.gen++;
    clearTimeout(this.timer);
    const page = this.page; this.page = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const removal = this.remove(page);
    // not confirmed in time: the removal still stands and is done when the page answers; until then the page is not
    // known to be free of the layer (clear() asks again), and when it does answer in order, it is
    const late = () => { this.broken = true; if (page && !page.isClosed()) { this.unsure = page; void removal.then((ok) => { if (ok && this.unsure === page) this.unsure = undefined; }); } return false; };
    return this.gone = Promise.race([
      removal,
      new Promise<'late'>((done) => { timer = setTimeout(() => done('late'), OFF_MAX_MS); timer.unref?.(); }),
    ]).then((r) => (r === 'late' ? late() : r)).finally(() => clearTimeout(timer));
  }

  /** true: no layer of this session is left in the page, as the page itself said (or there was none, or the page is gone). */
  private async remove(page?: Page): Promise<boolean> {
    await this.work;
    const ctx = this.ctx, drawn = this.drawn;
    this.ctx = undefined; this.drawn = false;
    if (!drawn || !page || page.isClosed()) return true;
    const s = await this.links.get(page);
    let left: number | undefined;
    if (s && ctx !== undefined) {
      left = await s.send('Runtime.evaluate', { expression: `(${clearInPage})(${JSON.stringify(this.mark)})`, contextId: ctx, returnByValue: true })
        .then((r) => (r.exceptionDetails ? undefined : r.result.value as number), () => undefined);
    }
    if (left === 0) return true;
    // its world is gone (the document was replaced, and the layer with it) or the connection broke: the page is asked
    left = await this.sweep(page);
    if (left === 0) return true;
    this.broken = true; this.unsure = page; this.links.delete(page); await s?.detach().catch(() => {});
    return false;
  }
}
