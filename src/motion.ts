// prefers-reduced-motion under open motion "reduce": does the page read the setting, and what still moves under it.
// Only sessions with motion "reduce" pay anything: an init script that notes matchMedia queries about the setting, and
// one bounded evaluation for a page the agent sees for the first time. "Still moving" is an observation: a site may keep
// a movement on purpose, so it is a question for the owner, not a defect.
import type { BrowserContext } from 'playwright';
import type { Session } from './session.js';

/** In every document of a context with motion "reduce", before the page's scripts: notes matchMedia queries that mention prefers-reduced-motion. */
export function motionInit() {
  const w = window as any;
  if (w.__fqMotion) return;
  // early: installed before the page's own scripts ran, so every call is seen
  const st = { early: document.readyState === 'loading', calls: 0, queries: [] as string[] };
  try { Object.defineProperty(w, '__fqMotion', { value: st }); } catch { return; }
  const mm = w.matchMedia;
  if (typeof mm !== 'function') return;
  w.matchMedia = function matchMedia(...args: unknown[]) {
    try {
      const q = String(args[0]);
      if (/prefers-reduced-motion/i.test(q)) { st.calls++; if (st.queries.length < 10 && !st.queries.includes(q)) st.queries.push(q.slice(0, 80)); }
    } catch { /* the call itself goes on */ }
    return mm.apply(w, args);
  };
}

/** contexts that have the init script */
const watched = new WeakSet<BrowserContext>();
/** Adds the init script to a context once. Pages already loaded do not get it: their calls are reported as not seen. */
export async function watchMotion(ctx: BrowserContext): Promise<void> {
  if (watched.has(ctx)) return;
  watched.add(ctx);
  await ctx.addInitScript(motionInit).catch(() => {});
}

export interface MotionAudit {
  /** media rules (and media lists of sheets and imports) that mention prefers-reduced-motion */
  rules: number;
  /** where those rules are: file names, "inline style", "a constructed sheet" (at most 3) */
  sources: string[];
  moreSources: number;
  /** stylesheets read; ones that could not be read (cross-origin) */
  sheets: number;
  unreadable: number;
  /** the scan stopped at a bound: rules or elements past it were not read */
  capped: boolean;
  /** picture sources whose media mentions it */
  pictures: number;
  /** matchMedia queries seen by the init script; absent when it was not installed in this document */
  mm?: { early: boolean; calls: number; queries: number };
  moving: Array<{ kind: 'css' | 'web' | 'long' | 'svg' | 'video'; n: number; names: string[] }>;
  canvases: number;
  images: number;
  ms: number;
}

/**
 * In the page: one pass, no waiting. Reads same-origin stylesheets (imports, nested group rules, constructed and adopted
 * sheets, open shadow roots) for rules about prefers-reduced-motion, and lists what moves without end: CSS and Web
 * Animations, SVG (SMIL) animations, playing videos. Elements are described by tag, id and first class only.
 */
export function motionAuditInPage(a: { maxSheets: number; maxRules: number; maxEls: number }): MotionAudit {
  const t0 = performance.now();
  const RM = /prefers-reduced-motion/i;
  const word = (s: string | null) => (s || '').replace(/[^\w-]/g, '').slice(0, 24);
  const describe = (el: Element | null | undefined, pseudo?: string | null) => {
    if (!el) return '';
    const cls = word((el.getAttribute('class') || '').trim().split(/\s+/)[0]);
    return el.tagName.toLowerCase() + (el.id ? '#' + word(el.id) : cls ? '.' + cls : '') + (pseudo ? '::' + word(pseudo) : '');
  };
  const shown = (el: Element | null | undefined) => {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    const e = el as any;
    return typeof e.checkVisibility !== 'function' || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };

  // ---- the sheets: the document's, adopted ones, and those of open shadow roots
  const sheets = new Set<CSSStyleSheet>();
  const add = (list: ArrayLike<CSSStyleSheet> | undefined) => { for (let i = 0; list && i < list.length; i++) sheets.add(list[i]); };
  add(document.styleSheets as any); add((document as any).adoptedStyleSheets);
  let capped = false;
  let els = 0;
  const roots: ParentNode[] = [document];
  for (let r = 0; r < roots.length && !capped; r++) {
    const all = roots[r].querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      if (++els > a.maxEls) { capped = true; break; }
      const sr = (all[i] as Element).shadowRoot;
      if (sr) { roots.push(sr); add(sr.styleSheets as any); add((sr as any).adoptedStyleSheets); }
    }
  }
  let rules = 0; let scanned = 0; let read = 0; let unreadable = 0;
  const from = new Map<string, number>();
  const nameOf = (s: CSSStyleSheet) => {
    if (!s.href) return s.ownerNode ? 'inline style' : 'a constructed sheet';
    try { const u = new URL(s.href); return (u.pathname.split('/').filter(Boolean).pop() || u.host).replace(/[^\w.-]/g, '').slice(0, 30) || 'a stylesheet'; } catch { return 'a stylesheet'; }
  };
  const visit = (s: CSSStyleSheet) => {
    if (read + unreadable >= a.maxSheets) { capped = true; return; }
    const note = () => { rules++; const k = nameOf(s); from.set(k, (from.get(k) ?? 0) + 1); };
    // the media list of a sheet (<link media>, @import … media) can be read even when its rules cannot
    try { if (s.media && RM.test(s.media.mediaText)) note(); } catch { /* no media list */ }
    let list: CSSRuleList;
    try { list = s.cssRules; } catch { unreadable++; return; }
    read++;
    const walk = (l: CSSRuleList) => {
      for (let i = 0; i < l.length; i++) {
        if (++scanned > a.maxRules) { capped = true; return; }
        const r = l[i] as any;
        if (r instanceof CSSImportRule) { if (r.styleSheet) visit(r.styleSheet); continue; }
        if (r.media && typeof r.media.mediaText === 'string' && RM.test(r.media.mediaText)) note();
        // group rules (@supports, @layer, @container, @media) and nested style rules hold more rules
        const inner = r.cssRules as CSSRuleList | undefined;
        if (inner && inner.length) walk(inner);
      }
    };
    walk(list);
  };
  for (const s of sheets) visit(s);
  const sources = [...from.keys()];
  const pictures = document.querySelectorAll('picture source[media*="reduced-motion" i]').length;

  // ---- what still moves
  const kinds: Record<string, { n: number; names: string[] }> = {};
  const moved = (k: string, name: string) => { const e = (kinds[k] ??= { n: 0, names: [] }); e.n++; if (name && !e.names.includes(name) && e.names.length < 3) e.names.push(name); };
  // the document's animations leave out those inside shadow roots: each open root is asked too
  const animations = new Set(roots.flatMap((r) => { try { return (r as Document | ShadowRoot).getAnimations(); } catch { return []; } }));
  for (const an of animations) {
    if (an.playState !== 'running' || an.playbackRate === 0) continue;
    const eff = an.effect as KeyframeEffect | null;
    const t = eff?.getComputedTiming();
    if (!eff || !t) continue;
    const dur = typeof t.duration === 'number' ? t.duration : 0;
    const end = typeof t.endTime === 'number' ? t.endTime : 0;
    const endless = t.iterations === Infinity || end === Infinity;
    // an iteration shorter than a few frames is no visible loop (a reset to 0.01ms that keeps "infinite")
    if (endless ? dur < 100 : end - (Number(t.localTime) || 0) <= 5000) continue;
    if (!shown(eff.target)) continue;
    const css = (an as any).animationName !== undefined || (an as any).transitionProperty !== undefined;
    moved(endless ? (css ? 'css' : 'web') : 'long', describe(eff.target, eff.pseudoElement));
  }
  for (const el of Array.from(document.querySelectorAll('animate,animateTransform,animateMotion,set'))) {
    const sa = el as any;
    if (sa.getAttribute('repeatCount') !== 'indefinite' && sa.getAttribute('repeatDur') !== 'indefinite') continue;
    const svg = sa.ownerSVGElement as SVGSVGElement | null;
    if (!svg || svg.animationsPaused()) continue;
    try { if (sa.getStartTime() > svg.getCurrentTime()) continue; } catch { continue; } // not begun (begin="click")
    const target = sa.targetElement as Element | null;
    if (shown(target)) moved('svg', describe(target));
  }
  for (const v of Array.from(document.querySelectorAll('video'))) {
    if (v.paused || v.ended || !shown(v)) continue;
    if (v.loop || !Number.isFinite(v.duration) || v.duration - v.currentTime > 5) moved('video', describe(v));
  }
  const order = ['css', 'web', 'svg', 'video', 'long'] as const;
  const moving = order.filter((k) => kinds[k]).map((k) => ({ kind: k, ...kinds[k] }));
  // what cannot be seen from here: drawing on a canvas, frames of an animated image
  const canvases = Array.from(document.querySelectorAll('canvas')).filter((c) => { const r = c.getBoundingClientRect(); return r.width >= 50 && r.height >= 50 && shown(c); }).length;
  const images = Array.from(document.querySelectorAll('img')).filter((i) => /\.(gif|webp|apng)(\?|#|$)|^data:image\/(gif|webp|apng)/i.test(i.currentSrc || i.src) && shown(i)).length;
  const st = (window as any).__fqMotion;
  return {
    rules, sources: sources.slice(0, 3), moreSources: Math.max(0, sources.length - 3), sheets: read, unreadable, capped, pictures,
    ...(st ? { mm: { early: !!st.early, calls: Number(st.calls) || 0, queries: Array.isArray(st.queries) ? st.queries.length : 0 } } : {}),
    moving, canvases, images, ms: Math.round(performance.now() - t0),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** " (a, b ×2 and 4 more)": the names given, equal ones as one with their count, then how many of the n have no name here */
const named = (names: string[], n: number) => {
  if (!names.length) return '';
  const count = new Map<string, number>();
  for (const x of names) count.set(x, (count.get(x) ?? 0) + 1);
  const shown = [...count].map(([x, k]) => (k > 1 ? `${x} ×${k}` : x)).join(', ');
  return ` (${shown}${n > names.length ? ` and ${n - names.length} more` : ''})`;
};
const KIND: Record<string, [string, string]> = {
  css: ['endless CSS animation', 'endless CSS animations'], web: ['endless Web Animation', 'endless Web Animations'],
  svg: ['endless SVG animation', 'endless SVG animations'], video: ['playing video', 'playing videos'], long: ['animation with over 5 s left', 'animations with over 5 s left'],
};

/**
 * What the latest wait saw a script keep changing: how many elements, up to three by name, and for how long that was
 * watched. n 0: the page never paused and nobody is steady. The time is all that is known: a spinner that turns while the
 * page loads and an animation that never ends read the same in a wait of two seconds, so the line never says "keeps".
 */
export interface ScriptMotion { n: number; names: string[]; ms?: number }

/** The fact line, without its "↳ ". `script`: what the latest wait saw a script keep changing, if anything. */
export function motionLine(a: MotionAudit, script?: ScriptMotion): string {
  // the report comes from the page: numbers and the known kinds only; names were reduced to tag, id and class in the page
  const num = (x: unknown) => Math.max(0, Math.floor(Number(x) || 0));
  const clean = (s: unknown) => String(s).replace(/[^\w#.:\- ]/g, '').slice(0, 40);
  const reads: string[] = [];
  const rules = num(a.rules);
  if (rules) {
    const src = (a.sources ?? []).slice(0, 3).map(clean).filter(Boolean);
    const more = num(a.moreSources);
    reads.push(`${plural(rules, 'CSS rule')}${src.length ? ` in ${src.join(', ')}${more ? ` and ${more} more` : ''}` : ''}`);
  }
  if (a.mm && num(a.mm.queries)) reads.push(plural(num(a.mm.queries), 'matchMedia query', 'matchMedia queries'));
  if (num(a.pictures)) reads.push(plural(num(a.pictures), 'picture source'));
  let head: string;
  if (reads.length) head = `the page reads the setting (${reads.join('; ')})`;
  else {
    const notes: string[] = [];
    if (!a.mm) notes.push('matchMedia calls were not watched: the page loaded before the setting was on');
    else if (!a.mm.early) notes.push('matchMedia calls before the setting was on were not seen');
    if (num(a.unreadable)) notes.push(`${plural(num(a.unreadable), 'cross-origin stylesheet')} could not be read`);
    if (a.capped) notes.push('the scan stopped at its bound, the rest was not read');
    head = `nothing here reads prefers-reduced-motion (checked ${plural(num(a.sheets), 'stylesheet')}${a.mm?.early ? ' and matchMedia calls' : ''}${notes.length ? `; ${notes.join('; ')}` : ''})`;
  }
  const moving = (a.moving ?? []).filter((m) => KIND[m.kind] && num(m.n)).map((m) => {
    const n = num(m.n);
    return `${n} ${KIND[m.kind][n === 1 ? 0 : 1]}${named((m.names ?? []).slice(0, 3).map(clean).filter(Boolean), n)}`;
  });
  if (script) {
    const n = num(script.n);
    const watched = num(script.ms) ? ` for the ${num(script.ms)}ms watched` : '';
    moving.push(n ? `${plural(n, 'element')} a script kept changing${watched}${named((script.names ?? []).slice(0, 3).map(clean).filter(Boolean), n)}` : `a script that kept changing the page${watched}`);
  }
  const unseen = [num(a.canvases) ? plural(num(a.canvases), 'canvas', 'canvases') : '', num(a.images) ? plural(num(a.images), 'GIF or WebP image') : ''].filter(Boolean);
  const tail = (moving.length ? `still moving (seen; may be on purpose): ${moving.join(', ')}` : 'nothing endless seen moving') +
    (unseen.length ? `; not checked: ${unseen.join(', ')}` : '');
  return `reduced motion: ${head}; ${tail}`;
}

/** contexts -> pages (URL without hash) whose line was given */
const said = new WeakMap<BrowserContext, Set<string>>();
/**
 * "\n↳ reduced motion: …" for a page seen for the first time in a context with motion "reduce"; '' otherwise, without
 * touching the page. A script that moves things leaves no animation to list: the latest wait of the session saw who kept
 * changing (Session.lastSettle), whether or not the busy page line is in this result.
 */
export async function reducedMotionLine(session: Session): Promise<string> {
  const page = session.page;
  if (session.motion !== 'reduce' || !session.obs?.quality.enabled || !page || page.isClosed()) return '';
  const ctx = page.context();
  const key = page.url().split('#')[0];
  let seen = said.get(ctx);
  if (!seen) said.set(ctx, (seen = new Set()));
  if (seen.has(key)) return '';
  const r = await page.evaluate(motionAuditInPage, { maxSheets: 200, maxRules: 20000, maxEls: 20000 }).catch(() => undefined);
  if (!r) return '';
  if (seen.size >= 500) seen.clear();
  seen.add(key);
  const s = session.lastSettle;
  const d = s && s.url.split('#')[0] === key ? s.dom : undefined;
  // steady elements, named: it never paused for a second or more, or paused only apart from them. A shorter wait proves
  // nothing. With them, the time they were watched: this wait, or, for movers known from before, all the time since
  const script = d && (d.quiet || d.ms >= 1000) && d.top?.length ? { n: d.movers ?? d.top.length, names: d.top.map((t) => t.el), ms: d.quiet ? d.went : d.ms }
    : d && !d.quiet && d.ms >= 1000 ? { n: 0, names: [], ms: d.ms } : undefined;
  return `\n↳ ${motionLine(r, script)}`;
}
