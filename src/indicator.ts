// The headed indicator: what a person who watches the browser window is shown of visual targeting. While the agent
// aims by sight, a soft teal glow around the page and a small "FastQA · Visual" label; where an action aimed by a
// point landed, a cursor with a halo, which stays there and glides to the place of the next one. A session that asks for no frame, a headless browser and an attached one do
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
    .halo { position: absolute; left: -19px; top: -19px; width: 38px; height: 38px; border-radius: 50%;
      background: radial-gradient(circle, rgba(25,168,143,.30) 0, rgba(25,168,143,.20) 34%, rgba(25,168,143,.07) 58%, rgba(25,168,143,0) 72%) }
    .ring { position: absolute; left: -11px; top: -11px; width: 22px; height: 22px; border-radius: 50%;
      border: 1px solid rgba(25,168,143,.55); box-shadow: 0 0 0 .75px rgba(255,255,255,.55), inset 0 0 0 .75px rgba(255,255,255,.35) }
    .arrow { position: absolute; left: -2.2px; top: -1.8px; overflow: visible; filter: drop-shadow(0 1.5px 2.5px rgba(0,50,44,.35)) }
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
    box('halo', at); const ring = box('ring', at);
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
    // drawn on 22×26 and shown at 16×19: a pointer the size of the system's, not larger
    const a = svg(22, 26); a.setAttribute('class', 'arrow'); a.setAttribute('width', '16'); a.setAttribute('height', '18.9');
    const lg = part(part(a, 'defs', {}), 'linearGradient', { id: 'f', x1: '0', y1: '0', x2: '0.9', y2: '1' });
    part(lg, 'stop', { offset: '0', 'stop-color': '#22BFA3' }); part(lg, 'stop', { offset: '1', 'stop-color': '#00796D' });
    // the tip of the arrow (3,2.5 of the drawing, 2.2,1.8 as shown) is the point the input went to
    part(a, 'path', { d: 'M3 2.5 L3 19.2 Q3 20.3 3.9 19.6 L7.6 16.4 L10.3 22.6 Q10.7 23.5 11.6 23.1 L13.2 22.4 Q14.1 22 13.7 21.1 L11 15 L15.9 14.7 Q17.1 14.6 16.2 13.8 L4.3 2 Q3 0.9 3 2.5 Z',
      fill: 'url(#f)', stroke: '#fff', 'stroke-width': '1.6', 'stroke-linejoin': 'round', 'paint-order': 'stroke' });
    part(a, 'path', { d: 'M4.3 4.6 L4.3 16.4', stroke: 'rgba(255,255,255,.38)', 'stroke-width': '1', 'stroke-linecap': 'round', fill: 'none' });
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
