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
import { withImagePage } from './compute.js';
import { within, ROWS } from './session.js';

const WORLD = 'fastqa-watch';
/** Elements looked at when a frame is captured (about a microsecond each). Past it, an element not reached is not acted on by a point. */
const WALK_MAX = 60_000;
/** Elements of the row or control at a point that are looked through for a change. Past it the point is refused. */
const SCOPE_MAX = 4_000;
/**
 * Style rules whose text is kept when a frame is captured, and the length of all of it. A script can change a rule with
 * no node and no attribute of the document changing, and two things at one place can then lie the other way round.
 * Past either, what the rules say is not known, and a point where two things lie is refused.
 */
const RULES_MAX = 20_000;
const RULES_TEXT_MAX = 3_000_000;
/** Around a point on a canvas: half the side, in CSS pixels, of the square that must still show what the frame shows. */
export const PIXEL_BOX = 24;
/**
 * Animations and transitions that are there when a frame is captured and are followed to their end. One that ends
 * changes what it held with no record of the document, no rule and no new animation. Past it, whether one ended is
 * not known, and a point where two things lie is refused.
 */
const ANIMS_MAX = 2_000;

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

type Place = [number, number, number, number, boolean];
interface InPage {
  id: number; places: Map<Element, Place>; states: Map<Element, string>; content: WeakSet<Node>; attrs: WeakSet<Node>; moved: WeakSet<Node>;
  state: { style: boolean; frames: boolean; any: boolean }; partial: boolean;
  /** what the style rules of the page said when the frame was captured; undefined: more of them than are kept */
  rules: string | undefined;
  /** the element that had the focus, and the animations there were, when the frame was captured */
  focus: Element | null; anims: WeakSet<Animation>;
  /** the animations there were when the frame was captured, each with the state it was in; undefined: more than are followed */
  ran: Array<[Animation, string]> | undefined;
  /** what lay at each point when it was last asked about (askInPage): what the pointer is moved onto */
  at: Array<Element | null>;
  /** where what an element holds was changed after the point was last asked about (what the pointer itself brought about) */
  late: WeakSet<Node>; lateAny: boolean;
  shown(el: Element): boolean; sig(el: Element): string; rulesNow(): string | undefined; focused(): Element | null; flush(): void; stop(id?: number): void;
}

/** In the watch's own world: notes where everything on the screen lies and follows what changes from now on. */
function startInPage(a: { max: number; rules: number; text: number; anims: number }): { kept: number; partial: boolean; id: number } {
  const g = globalThis as unknown as { __fqw?: InPage; __fqn?: number };
  g.__fqw?.stop();
  // each watch has a number of its own: an end that arrives late ends only the watch it was meant for
  const id = (g.__fqn = (g.__fqn ?? 0) + 1);
  const W = innerWidth; const H = innerHeight;
  const shown = (el: Element): boolean => {
    try { return (el as Element & { checkVisibility(o: object): boolean }).checkVisibility({ visibilityProperty: true, opacityProperty: true, checkVisibilityCSS: true, checkOpacity: true }); } catch { return true; }
  };
  // What a field holds and whether a box is ticked are no attribute and no node: a script changes them and the
  // document stays as it was. Kept as a fingerprint that never leaves this world; of a password field, nothing.
  const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return `${s.length}:${h >>> 0}`; };
  const sig = (el: Element): string => {
    if (el instanceof HTMLInputElement) return el.type === 'password' ? '' : `${el.type}|${el.checked}|${el.indeterminate}|${el.type === 'checkbox' || el.type === 'radio' ? '' : hash(el.value)}`;
    if (el instanceof HTMLSelectElement) return hash(Array.from(el.selectedOptions, (o) => o.index).join());
    if (el instanceof HTMLTextAreaElement) return hash(el.value);
    return '';
  };
  const places = new Map<Element, Place>(); const states = new Map<Element, string>();
  const roots: Array<Document | ShadowRoot> = [document];
  let seen = 0; let partial = false;
  for (let i = 0; i < roots.length && !partial; i++) {
    const all = roots[i].querySelectorAll('*');
    for (let j = 0; j < all.length; j++) {
      if (++seen > a.max) { partial = true; break; }
      const el = all[j];
      if (el.shadowRoot) roots.push(el.shadowRoot);
      // a field that is drawn by other elements (a box the page styles itself) has no size of its own: kept all the same
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) states.set(el, sig(el));
      const r = el.getBoundingClientRect();
      if ((!r.width && !r.height) || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
      places.set(el, [r.left, r.top, r.width, r.height, shown(el)]);
    }
  }
  // What the style rules say, of the document and of every part that can be looked into: the rules of each sheet as
  // they are now (a rule put in, taken out or written anew by a script shows here and nowhere in the document),
  // whether a sheet is switched off and for which media it holds. A sheet of another origin cannot be read, and
  // cannot be changed by a script of the page either: of it, only that it is there.
  const rulesNow = (): string | undefined => {
    const parts: string[] = []; let n = 0; let size = 0;
    const one = (sh: CSSStyleSheet): boolean => {
      let list: CSSRuleList;
      try { parts.push(`\u0002${sh.disabled ? 0 : 1}${sh.media.mediaText}`); list = sh.cssRules; } catch { parts.push('\u0003'); return true; }
      for (let i = 0; i < list.length; i++) {
        if (++n > a.rules) return false;
        const r = list[i]; const t = r.cssText;
        if ((size += t.length) > a.text) return false;
        parts.push(t);
        const inner = (r as CSSImportRule).styleSheet;
        if (inner && !one(inner)) return false;
      }
      return true;
    };
    try {
      for (const root of roots) {
        for (const sh of Array.from(root.styleSheets)) if (!one(sh)) return undefined;
        for (const sh of root.adoptedStyleSheets ?? []) if (!one(sh)) return undefined;
      }
    } catch { return undefined; }
    return parts.join('\u0001');
  };
  const rules = rulesNow();
  // Which of two things at one place is on top can also follow from what no record of the document tells: where the
  // focus is (a rule of :focus-within) and what an animation does. Both are kept as they are now, without a copy.
  const focused = (): Element | null => { let f = document.activeElement; for (let d = 0; f && f.shadowRoot?.activeElement && d < 12; d++) f = f.shadowRoot.activeElement; return f; };
  const focus = focused();
  const anims = new WeakSet<Animation>();
  // …and each with the state it is in: one that has ended since, or was stopped, no longer holds what it held
  let ran: Array<[Animation, string]> | undefined = [];
  try { for (const x of document.getAnimations()) { anims.add(x); if (ran && ran.length < a.anims) ran.push([x, x.playState]); else ran = undefined; } } catch { ran = undefined; /* none kept: any animation counts as new */ }
  // what FastQA and the browser driver put under <html> for a moment (the headed indicator, the covers of a
  // screenshot) and the refs a listing writes are no change of the page
  const ours = (n: Node) => n.nodeName === 'FASTQA-VISUAL' || n.nodeName === 'X-PW-GLASS';
  // What changed is marked on the node itself, without holding it: a page that is busy for minutes fills no list here,
  // and nothing is ever "too much to tell apart". Looked up from the point when one is asked about.
  const content = new WeakSet<Node>(); const attrs = new WeakSet<Node>();
  // An element that was put somewhere in the document or taken out of it: where it lay among the others before is
  // not known, and with it which of two things at one place was drawn on top.
  const moved = new WeakSet<Node>();
  // style: something that can change how things lie over each other without touching them (a class of the page, a
  // style sheet). frames: an embedded document came, went or was changed. any: anything at all of the document changed
  // (a class of an element nothing lies at can still turn two others around, by a rule of siblings).
  const state = { style: false, frames: false, any: false };
  const EMBEDDED = 'iframe,frame,object,embed,fencedframe';
  const isSheet = (n: Node) => n.nodeName === 'STYLE' || n.nodeName === 'LINK' || n.nodeName === 'style' || n.nodeName === 'link';
  const has = (n: Node, sel: string) => { try { return n.nodeType === 1 && ((n as Element).matches(sel) || !!(n as Element).querySelector(sel)); } catch { return true; } };
  const note = (list: MutationRecord[]) => {
    for (const m of list) {
      const t = m.target;
      if (ours(t)) continue;
      if (m.type === 'attributes') {
        if (m.attributeName === 'data-fq') continue;
        state.any = true;
        if (t === document.documentElement || t === document.body || isSheet(t)) state.style = true;
        // (a size or a style written anew is no other document: which of them are on the screen is looked at apart)
        if ((m.attributeName === 'src' || m.attributeName === 'srcdoc' || m.attributeName === 'data') && has(t, EMBEDDED) && (t as Element).matches(EMBEDDED)) state.frames = true;
        attrs.add(t);
        continue;
      }
      if (m.type === 'childList') {
        let own = t === document.documentElement;
        const each = (n: Node) => {
          if (ours(n)) return;
          own = false;
          if (n.nodeType === 1) moved.add(n);
          if (has(n, EMBEDDED)) state.frames = true;
          if (has(n, 'style,link[rel~=stylesheet i]')) state.style = true;
        };
        m.addedNodes.forEach(each); m.removedNodes.forEach(each);
        if (own) continue;
      }
      state.any = true;
      // a text is marked on the element it is the text of, a change right under a shadow root on its host
      let c: Node | null = t.nodeType === 1 ? t : t instanceof ShadowRoot ? t.host : t.parentNode;
      if (c instanceof ShadowRoot) c = c.host;
      if (!c) continue;
      if (isSheet(c)) state.style = true;
      content.add(c);
      if (w.lateAny !== undefined) { w.late.add(c); w.lateAny = true; }
    }
  };
  const mo = new MutationObserver(note);
  for (const r of roots) mo.observe(r, { subtree: true, childList: true, attributes: true, characterData: true });
  const w: InPage = {
    id, places, states, content, attrs, moved, state, partial, rules, focus, anims, ran, at: [], late: new WeakSet<Node>(), lateAny: false, shown, sig, rulesNow, focused,
    flush: () => note(mo.takeRecords()),
    stop: (of?: number) => { if (of !== undefined && of !== id) return; mo.disconnect(); places.clear(); states.clear(); if (w.ran) w.ran.length = 0; w.at = []; w.lateAny = false; if (g.__fqw === w) delete g.__fqw; },
  };
  g.__fqw = w;
  return { kept: places.size, partial, id };
}

/** In the watch's own world: is this still the watch that was started for the frame? (Its world goes with its document.) */
function aliveInPage(a: { id: number }): boolean {
  const w = (globalThis as unknown as { __fqw?: InPage }).__fqw;
  return !!w && w.id === a.id;
}

/** In the watch's own world, right after the image was taken: did an embedded document come, go or change meanwhile? */
function tookInPage(a: { id: number }): { frames: boolean } | 'gone' {
  const w = (globalThis as unknown as { __fqw?: InPage }).__fqw;
  if (!w || w.id !== a.id) return 'gone';
  w.flush();
  return { frames: w.state.frames };
}

/**
 * In the watch's own world: why a point no longer means what the frame showed there, or '' when it does. 'gone': the
 * watch is not there (the document was replaced).
 */
function askInPage(a: { id: number; pts: Array<[number, number]>; rows: string; controls: string; scopeMax: number }): string {
  const w = (globalThis as unknown as { __fqw?: InPage }).__fqw;
  if (!w || w.id !== a.id) return 'gone';
  w.flush();
  const html = document.documentElement; const body = document.body;
  const up = (n: Node): Node | null => n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
  /** the same as things are shown: what the page put into a part lies in the slot it is shown in */
  const shownIn = (n: Node): Node | null => (n as Element).assignedSlot ?? up(n);
  /** `inner` is `outer` or lies in it, through shadow roots and slots as well */
  const holds = (outer: Node, inner: Node | null): boolean => { for (let n = inner; n; n = up(n)) if (n === outer) return true; for (let n = inner; n; n = shownIn(n)) if (n === outer) return true; return false; };
  const closest = (el: Element, sel: string): Element | null => {
    for (let n: Element | null = el; n;) { const c = n.closest(sel); if (c) return c; const root = n.getRootNode(); n = root instanceof ShadowRoot ? root.host : null; }
    return null;
  };
  // (the name of an element is the page's to choose: kept short, as every text of the page in a result is)
  const words = (el: Element) => `<${el.tagName.toLowerCase().slice(0, 40)}>`;
  const big = (innerWidth * innerHeight) / 4;
  const area = (el: Element) => { const b = el.getBoundingClientRect(); return b.width * b.height; };
  /** something in `root` (its shadow roots as well) changed; undefined: more elements than are looked through */
  const changedIn = (root: Element): boolean | undefined => {
    let seen = 0; const todo: Array<Element | ShadowRoot> = [root];
    if (root.shadowRoot) todo.push(root.shadowRoot);
    while (todo.length) {
      const all = todo.pop()!.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (++seen > a.scopeMax) return undefined;
        if (w.content.has(all[i]) || w.attrs.has(all[i])) return true;
        if (all[i].shadowRoot) todo.push(all[i].shadowRoot!);
      }
    }
    return false;
  };
  // What the style rules say is read again once, and only for a point where two things lie.
  let rules: boolean | undefined;
  const rulesChanged = () => (rules ??= w.rules === undefined || w.rulesNow() !== w.rules);
  // Whether the page changed at all since the capture, in any way that can turn two things at one place around without
  // touching either: '' when it did not, else what changed. Asked only for a point where two things lie, or where
  // something that takes no clicks lies over the point; on a page where nothing changed it costs a few looks.
  let since: string | undefined;
  const changedSince = (): string => {
    if (since !== undefined) return since;
    const states = () => { for (const [e, s] of w.states) if (w.sig(e) !== s) return true; return false; };
    const newAnim = () => { try { return document.getAnimations().some((x) => !w.anims.has(x)); } catch { return true; } };
    // an animation or a transition that was there has ended or was stopped: what it held (which of two is on top,
    // whether a layer takes clicks) is as the rules say again, and nothing of the document recorded it
    const ended = () => { try { return !w.ran || w.ran.some(([x, s]) => x.playState !== s); } catch { return true; } };
    return (since = w.state.any ? 'something in the document changed'
      : w.focused() !== w.focus ? 'the focus moved'
        : states() ? 'what a field holds, or whether a box is ticked, changed'
          : newAnim() ? 'an animation started'
            : ended() ? (w.ran ? 'an animation ended or was stopped' : 'more animations ran than are followed to their end')
              : rulesChanged() ? 'a style sheet changed' : '');
  };
  /** an animation runs now on `n` or on what holds it: where it is drawn, and over what, is the animation's to say */
  let running: Element[] | undefined;
  const animated = (n: Element): boolean => {
    try { running ??= document.getAnimations().filter((x) => x.playState === 'running').map((x) => (x.effect as KeyframeEffect | null)?.target).filter((t): t is Element => !!t); } catch { return true; }
    return running.some((t) => holds(t, n));
  };
  /** one of the two was put somewhere else in the document since: looked for from each up to where they meet */
  const reordered = (p: Element, q: Element): boolean => {
    const above = new Set<Node>();
    for (let n: Node | null = q; n; n = shownIn(n)) above.add(n);
    let meet: Node | null = p;
    for (; meet && !above.has(meet); meet = shownIn(meet)) if (w.moved.has(meet)) return true;
    for (let n: Node | null = q; n && n !== meet; n = shownIn(n)) if (w.moved.has(n)) return true;
    return false;
  };
  w.at = a.pts.map(() => null);
  // from here on, what the page rewrites is counted apart: it happened after the point was looked at (see underInPage)
  w.late = new WeakSet<Node>(); w.lateAny = false;
  for (let i = 0; i < a.pts.length; i++) {
    const [x, y] = a.pts[i];
    let el = document.elementFromPoint(x, y);
    for (let depth = 0; el && el.shadowRoot && depth < 12; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (!el) continue; // a point on nothing is refused by the hit check
    w.at[i] = el;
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
    // Which of several things is on top. Where another thing that can take a click lay at the point as well, neither
    // of them has to change for the other to be on top now: a class of the page or a style sheet does it, or a change
    // of the other one. Which was on top when the image was taken is not known from here, so such a point is refused.
    // (whether another thing that takes clicks lies there, and the first thing that takes none and was shown over it)
    let layered = false; let cover: Element | undefined;
    for (const [o, p] of w.places) {
      if (o === el || x < p[0] || x > p[0] + p[2] || y < p[1] || y > p[1] + p[3]) continue;
      if (holds(o, el) || holds(el, o)) continue;
      // Something that was shown at the point when the image was taken and is no longer: taken out of the document,
      // hidden, or moved away. It may have been what the image showed there (a panel over a button), and nothing of
      // what lies there now had to change for that.
      if (p[4]) {
        const b = o.isConnected ? o.getBoundingClientRect() : undefined;
        if (!b || !w.shown(o) || x < b.left || x > b.right || y < b.top || y > b.bottom) {
          return `a ${words(o)} that lay at the point when the frame was captured is no longer there (taken out, hidden or moved away): what the image showed at the point may have been it, and not the ${words(el)} that lies there now`;
        }
      }
      if (!(p[4] || w.shown(o))) continue;
      let takes = true;
      try { takes = getComputedStyle(o).pointerEvents !== 'none'; } catch { /* counted */ }
      if (!takes) { if (p[4]) cover ??= o; continue; }
      layered = true;
      if (w.state.style) return `the styling of the page changed since the frame was captured (a class of the page or a style sheet), and a ${words(o)} lies at the point as well as the ${words(el)}: which of them is on top may have changed`;
      for (let n: Node | null = o; n; n = up(n)) if (n !== html && n !== body && w.attrs.has(n)) return `a ${words(o)} that lies at the point as well as the ${words(el)} changed since the frame was captured: which of them is on top may have changed`;
      if (reordered(o, el)) return `a ${words(o)} lies at the point as well as the ${words(el)}, and one of them was put somewhere else in the document since the frame was captured: which of them is on top may have changed`;
      if (rulesChanged()) return w.rules === undefined
        ? `a ${words(o)} lies at the point as well as the ${words(el)}, and the page holds more style rules than are compared for a frame: whether a script changed which of them is on top is not known`
        : `a style sheet of the page was changed by a script since the frame was captured, and a ${words(o)} lies at the point as well as the ${words(el)}: which of them is on top may have changed`;
      // Neither of the two changed, and yet a rule of siblings, a box ticked elsewhere (:has), the focus (:focus-within)
      // or an animation can put the other on top: any change of the page since the capture refuses such a point.
      const why = changedSince() || (animated(o) || animated(el) ? 'an animation runs on one of them' : '');
      if (why) return `a ${words(o)} lies at the point as well as the ${words(el)}, and the page changed since the frame was captured (${why}): which of them is on top may have changed`;
    }
    // Something that takes no clicks lay over the point when the image was taken: a click goes through it to what lies
    // beneath. When the page changed since, it may be what took the click then and takes none now (a rule turned its
    // clicks off), and what takes the click is not what the image shows there. An icon inside a button, or a layer
    // around it, is neither. Looked at only when the page changed: an unchanged page is never refused by it.
    if (!layered && (cover || w.partial)) {
      const why = changedSince() || (cover && (animated(cover) || animated(el)) ? 'an animation runs on one of them' : '');
      if (why) return cover
        ? `a ${words(cover)} that takes no clicks lies over the point, and the page changed since the frame was captured (${why}): what takes the click may not be what the image shows there`
        : `the page holds more elements than are followed for a frame and changed since the frame was captured (${why}): whether something that takes no clicks lies over the point is not known`;
    }
    // the page itself (a point on its empty ground): where it lies is all there is to compare
    if (el === html || el === body) continue;
    const control = closest(el, a.controls) ?? el;
    // what a field holds, or whether a box is ticked, when the point is on it or on its label
    const field = control instanceof HTMLLabelElement ? control.control : control;
    if (field && w.states.has(field) && w.states.get(field) !== w.sig(field)) return `the ${words(field)} at the point holds something else than when the frame was captured, or is ticked where it was not: a script of the page changed it`;
    const row = closest(control, a.rows);
    const inRow = !!row && area(row) <= big;
    const scope = inRow ? row! : control;
    const narrow = area(scope) <= big;
    const said = `${inRow ? `the ${words(scope)} the point lies in` : `the ${words(el)} at the point`} changed since the frame was captured`;
    if (w.content.has(el) || w.attrs.has(el) || w.content.has(scope) || w.attrs.has(scope)) return said;
    if (narrow) {
      const inside = changedIn(scope);
      if (inside === undefined) return `${inRow ? `the ${words(scope)} the point lies in` : `the ${words(el)} at the point`} holds more elements than are looked through for a change`;
      if (inside) return said;
    }
    for (let n = up(el); n; n = up(n)) {
      if (n !== html && n !== body && n !== scope && w.attrs.has(n)) return `a ${words(n as Element)} the point lies in changed since the frame was captured, which may have changed what is shown at the point`;
    }
  }
  return '';
}

/**
 * In the watch's own world, with the pointer now resting at the point and no button down: why what lies under it is
 * no longer what lay there when the point was asked about ('' when it is). A page answers a pointer (a row shows its
 * actions under it, the one beneath comes on top) before the button goes down, and the press would go to what the image
 * never showed there. Only the very element that lay there is the same: a part that a control shows inside itself
 * under a pointer can have a handler of its own (a mark to delete in a link, an icon in a row). And with `inside`,
 * that element, and the control it is part of, must hold what they held: a page can rename a button or swap its
 * drawing as the pointer comes (asked before the first press; after a click the page has answered that click).
 */
function underInPage(a: { id: number; x: number; y: number; controls: string; inside: boolean; max: number }): string {
  const w = (globalThis as unknown as { __fqw?: InPage }).__fqw;
  if (!w || w.id !== a.id) return 'gone';
  const was = w.at[0];
  if (!was) return 'gone';
  w.flush();
  let el = document.elementFromPoint(a.x, a.y);
  for (let depth = 0; el && el.shadowRoot && depth < 12; depth++) {
    const inner = el.shadowRoot.elementFromPoint(a.x, a.y);
    if (!inner || inner === el) break;
    el = inner;
  }
  const words = (e: Element) => `<${e.tagName.toLowerCase().slice(0, 40)}>`;
  if (!el) return `nothing of the page lies under the pointer now, where a ${words(was)} lay`;
  if (el === was) {
    if (!a.inside || !w.lateAny) return '';
    const up = (n: Node): Node | null => n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
    const closest = (e: Element): Element | null => {
      for (let n: Element | null = e; n;) { const c = n.closest(a.controls); if (c) return c; const root = n.getRootNode(); n = root instanceof ShadowRoot ? root.host : null; }
      return null;
    };
    const control = closest(was) ?? was;
    const said = `the ${words(control)} under the pointer was rewritten by the page as the pointer came to it: it no longer holds what the frame showed there`;
    for (let n: Node | null = was; n; n = up(n)) { if (w.late.has(n)) return said; if (n === control) break; }
    // (what lies inside it: of a control always, of another element only when it is no large part of the page)
    const b = control.getBoundingClientRect();
    if (control === was && !closest(was) && b.width * b.height > (innerWidth * innerHeight) / 4) return '';
    let seen = 0; const todo: Array<Element | ShadowRoot> = [control];
    if (control.shadowRoot) todo.push(control.shadowRoot);
    while (todo.length) {
      const all = todo.pop()!.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        if (++seen > a.max) return `the ${words(control)} under the pointer holds more elements than are looked through, and the page rewrote something as the pointer came to it`;
        if (w.late.has(all[i])) return said;
        if (all[i].shadowRoot) todo.push(all[i].shadowRoot!);
      }
    }
    return '';
  }
  return el.tagName === was.tagName ? `under the pointer the page shows another ${words(el)} than the one that lay at the point when the frame was captured`
    : `under the pointer the page shows a ${words(el)}, where a ${words(was)} lay when the frame was captured`;
}

/** A watch on a page's document, started when a frame was captured. */
export interface Watch { page: Page; partial: boolean; id: number }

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
  const r = await send(page, startInPage as (a: never) => unknown, { max: WALK_MAX, rules: RULES_MAX, text: RULES_TEXT_MAX, anims: ANIMS_MAX }, true);
  const v = r.value as { kept: number; partial: boolean; id: number } | undefined;
  return v && typeof v.kept === 'number' && typeof v.id === 'number' ? { page, partial: !!v.partial, id: v.id } : undefined;
}

/**
 * Why the points of a frame no longer mean what its image showed there ('' when they do). 'gone': the document the
 * frame was captured in is no longer there, or the page could not be asked.
 */
export async function askWatch(w: Watch, pts: Array<{ x: number; y: number }>): Promise<string> {
  const r = await send(w.page, askInPage as (a: never) => unknown, { id: w.id, pts: pts.map((p) => [p.x, p.y]), rows: ROWS, controls: CONTROLS, scopeMax: SCOPE_MAX }, false);
  return r.lost || typeof r.value !== 'string' ? 'gone' : r.value;
}

/**
 * Right after a frame's image was taken: did an embedded document come, go or change while it was? undefined: the
 * page could not be asked (which is then no answer of "no").
 */
export async function framesTouched(w: Watch): Promise<boolean | undefined> {
  const r = await send(w.page, tookInPage as (a: never) => unknown, { id: w.id }, false);
  const v = r.value as { frames?: boolean } | undefined;
  return r.lost || !v || typeof v.frames !== 'boolean' ? undefined : v.frames;
}

/**
 * With the pointer resting at a point of the frame and nothing pressed: why what lies under it is not what lay there
 * when the point was checked ('' when it is). 'gone': the document is no longer there, or the page could not be asked.
 */
export async function askUnder(w: Watch, p: { x: number; y: number }, inside = true): Promise<string> {
  const r = await send(w.page, underInPage as (a: never) => unknown, { id: w.id, x: p.x, y: p.y, controls: CONTROLS, inside, max: SCOPE_MAX }, false);
  return r.lost || typeof r.value !== 'string' ? 'gone' : r.value;
}

/**
 * Is the document the watch was started in still the page's document? A navigation inside a document
 * (history.pushState, replaceState, a fragment) leaves it there; another document in its place does not. false also
 * when the page could not be asked.
 */
export async function watchAlive(w: Watch): Promise<boolean> {
  const r = await send(w.page, aliveInPage as (a: never) => unknown, { id: w.id }, false);
  return !r.lost && r.value === true;
}

/** Ends a watch: nothing of the page is followed or kept any longer. Never an error of the caller. */
export function endWatch(w: Watch | undefined): void {
  if (!w || w.page.isClosed()) return;
  void send(w.page, ((a: { id: number }) => { (globalThis as unknown as { __fqw?: { stop(id: number): void } }).__fqw?.stop(a.id); }) as (a: never) => unknown, { id: w.id }, false).catch(() => {});
}

/** A place of the screen that two captures are compared at, in CSS pixels of the viewport. strict: no part of it may differ (else a share of it may, as a canvas's blinking mark does). */
export interface Area { x: number; y: number; w: number; h: number; strict?: boolean }

/**
 * Whether the element at each point keeps its inside in a closed shadow root, where no script of any world can look:
 * the browser itself is asked (a closed root can be on a custom element and on a plain <div> or <span> alike, so the
 * name of the element does not tell). For such a part its box on the screen, else null. undefined: it could not be asked.
 */
export async function closedParts(page: Page, pts: Array<{ x: number; y: number }>): Promise<Array<Area | null> | undefined> {
  const l = await link(page);
  if (!l || l.ctx === undefined) return undefined;
  const out: Array<Area | null> = [];
  for (const p of pts) {
    let objectId: string | undefined;
    try {
      const at = await l.s.send('Runtime.evaluate', { contextId: l.ctx, returnByValue: false, expression: `(() => { let el = document.elementFromPoint(${Number(p.x)}, ${Number(p.y)}); for (let d = 0; el && el.shadowRoot && d < 12; d++) { const inner = el.shadowRoot.elementFromPoint(${Number(p.x)}, ${Number(p.y)}); if (!inner || inner === el) break; el = inner; } return el; })()` });
      if (at.exceptionDetails) return undefined;
      objectId = at.result?.objectId;
      if (!objectId) { out.push(null); continue; }
      const { node } = await l.s.send('DOM.describeNode', { objectId, depth: 0 });
      if (!(node.shadowRoots ?? []).some((r) => r.shadowRootType === 'closed')) { out.push(null); continue; }
      const box = await l.s.send('Runtime.callFunctionOn', { objectId, returnByValue: true, functionDeclaration: 'function () { const r = this.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }' });
      const v = box.result?.value as number[] | undefined;
      if (box.exceptionDetails || !Array.isArray(v) || v.length !== 4 || !v.every((n) => Number.isFinite(n))) return undefined;
      out.push({ x: v[0], y: v[1], w: v[2], h: v[3] });
    } catch { return undefined; } finally {
      // (whatever happened: the page's world keeps no reference of ours to the element)
      if (objectId) void l.s.send('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }
  return out;
}

/**
 * Two captures of one view, taken the same way: do they show the same at each place? true when they do, false when
 * a place differs, undefined when it could not be told. Bytes that are equal are the same image and nothing is decoded;
 * else both are decoded in the helper the server keeps for such work (never in the tested page) and the squares compared.
 */
export async function samePixels(app: Browser | undefined, a: Buffer, b: Buffer, areas: Area[], signal?: AbortSignal): Promise<boolean | undefined> {
  if (a.equals(b)) return true;
  if (!app) return undefined;
  try {
    return await withImagePage(app, signal, (page) => page.evaluate(async ({ one, two, areas }) => {
      const bitmap = async (b64: string) => {
        const raw = atob(b64); const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      };
      const [p, q] = await Promise.all([bitmap(one), bitmap(two)]);
      try {
      if (p.width !== q.width || p.height !== q.height) return false;
      for (const [ax, ay, aw, ah, strict] of areas) {
        const x0 = Math.max(0, Math.floor(ax)); const y0 = Math.max(0, Math.floor(ay));
        const w = Math.min(p.width, Math.ceil(ax + aw)) - x0; const h = Math.min(p.height, Math.ceil(ay + ah)) - y0;
        if (w <= 0 || h <= 0) continue;
        const px = (bmp: ImageBitmap) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(bmp, x0, y0, w, h, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
        const d1 = px(p); const d2 = px(q);
        // two captures of one screen decode alike; a place counts as changed when more than a few of its pixels differ clearly
        let n = 0;
        for (let i = 0; i < d1.length; i += 4) if (Math.abs(d1[i] - d2[i]) > 32 || Math.abs(d1[i + 1] - d2[i + 1]) > 32 || Math.abs(d1[i + 2] - d2[i + 2]) > 32) n++;
        if (n > (strict ? 3 : Math.max(3, (w * h) / 200))) return false;
      }
      return true;
      } finally { p.close(); q.close(); } // the page is kept: nothing of an image stays in it
    }, { one: a.toString('base64'), two: b.toString('base64'), areas: areas.map((r) => [r.x, r.y, r.w, r.h, r.strict ? 1 : 0] as [number, number, number, number, number]) }));
  } catch { return undefined; }
}
