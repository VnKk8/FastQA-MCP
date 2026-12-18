// Visual targeting: an image of the screen whose pixels are coordinates, and the checks a point goes through before
// any input is sent. The agent asks for a frame (screenshot {visual: true}) only when a name cannot say what it means:
// a node drawn on a canvas, one of several controls that look the same. The frame belongs to the lane's session and to
// the page it shows, is good for one action, and ends with anything that may have changed what the image shows.
// Nothing here runs on the ordinary path: a session that never asks for a frame pays for none of it.
import { randomBytes } from 'node:crypto';
import type { Frame, Locator, Page } from 'playwright';
import type { Session, Step } from './session.js';
import { jpegSize } from './compute.js';
import { askWatch, endWatch, samePixels, startWatch, PIXEL_BOX, type Watch } from './visual-watch.js';

/** A frame older than this is not acted on: a hint that the screen may have moved on, never proof that it has not. */
export const FRAME_TTL_MS = 5 * 60_000;
/** JPEG quality of a frame: text and small marks stay readable, about a third of the bytes of quality 90. */
const FRAME_QUALITY = 70;
/**
 * The largest image a frame is returned as: each edge, and the pixels in all. A view that fits is returned pixel for
 * pixel. A larger one (a maximized window on a large screen) is returned smaller, and a point of the image is mapped to
 * its place on the page: the agent aims in the pixels of the image it was given, as with any frame.
 */
export const FRAME_MAX_EDGE = 2000;
export const FRAME_MAX_PIXELS = 2_600_000;
/** How much smaller than the view a frame's image is: 1 for a view that fits. */
export function frameScale(w: number, h: number): number {
  return Math.min(1, FRAME_MAX_EDGE / Math.max(w, h), Math.sqrt(FRAME_MAX_PIXELS / (w * h)));
}
/** Makes a JPEG smaller, to a width and a height; undefined when it cannot be done here. */
export type Shrink = (image: Buffer, width: number, height: number) => Promise<Buffer | undefined>;
/**
 * How much a frame's covers are worked out for. Past any of these no frame is given: an image whose covers were cut off
 * at a count is not returned, and a point is not checked against a part of them.
 */
const MASK_FRAMES_MAX = 200;
const MASK_SELECTORS_MAX = 200;
const MASK_RECTS_MAX = 2000;
/** How long the embedded documents of a page are asked where they lie and whether they answer. */
const MASK_ASK_MS = 1500;
/** Moves between the two ends of a drag: what a drop target needs to notice the pointer crossing it, no more. */
const DRAG_MOVES = 8;

/** Why a point was not acted on. Each is decided before any input is sent, except `input_may_have_run`. */
export type RefusalCode = 'invalid_frame' | 'stale_frame' | 'out_of_bounds' | 'masked_target' | 'unsupported_geometry'
  | 'scope_mismatch' | 'target_uncertain' | 'disabled_target' | 'cancelled_before_input' | 'input_may_have_run';

/** A point that was not acted on, or an input that may have run. `sent`: whether any input left for the page. */
export class VisualRefusal extends Error {
  constructor(readonly code: RefusalCode, message: string, readonly sent = false) { super(message); }
}

/** The view of a page: the window (w, h), what of it is shown (vw, vh: on a phone a page wider than the screen has a wider window than is shown), the scroll, the pixel ratio and the zoom. */
export interface Geometry { w: number; h: number; vw: number; vh: number; sx: number; sy: number; dpr: number; zoom: number; vx: number; vy: number }
interface Rect { x: number; y: number; w: number; h: number }
/** What lies under a point, as far as the document can say. Never a value a person typed. */
export interface Hit {
  /** a canvas, an embedded document, a drawing (svg), a control of the page, or any other element */
  kind: 'canvas' | 'embedded' | 'svg' | 'control' | 'element';
  tag: string; role: string; name: string; type: string;
  disabled: boolean; masked: boolean;
  /** the ref a listing gave the control, when it has one */
  ref?: string;
}

export interface VisualFrame {
  id: string;
  /** the page the image shows: the frame is this page's, in this session */
  page: Page;
  docGen: number;
  inputGen: number;
  /** the returned image, in its own pixels */
  width: number; height: number;
  /** pixels of the image per CSS pixel of the view, across and down: 1 unless the view is larger than a frame is returned as */
  kx: number; ky: number;
  geom: Geometry;
  /** what the image covers with a grey box, in CSS pixels of the viewport */
  masks: Rect[];
  /** monotonic: when the capture was done */
  at: number;
  /** how long the capture took, the reads before and after it included */
  captureMs: number;
  bytes: number;
  /** what follows the page from the capture on, so a point is not acted on where the page went on since (visual-watch.ts) */
  watch?: Watch;
  /** the capture as it was taken, pixel for CSS pixel, kept in memory until the frame ends: what a canvas is compared with */
  raw?: Buffer;
}

/** What a visual step did, for the action's record and the result. */
export interface VisualDone {
  frame: string; x: number; y: number; to?: { x: number; y: number };
  hit: Hit;
  intent?: string;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** In the page: the geometry of the view, and what lies under a point. Reads no value of any field. */
function seenInPage(a: { x?: number; y?: number; sel: string[] }): { geom: Geometry; hit?: Hit | null } {
  const vv = window.visualViewport;
  const geom = { w: innerWidth, h: innerHeight, vw: vv ? vv.width : innerWidth, vh: vv ? vv.height : innerHeight, sx: scrollX, sy: scrollY, dpr: devicePixelRatio, zoom: vv ? vv.scale : 1, vx: vv ? vv.offsetLeft : 0, vy: vv ? vv.offsetTop : 0 };
  if (a.x === undefined || a.y === undefined) return { geom };
  let el = document.elementFromPoint(a.x, a.y);
  for (let depth = 0; el && el.shadowRoot && depth < 12; depth++) {
    const inner = el.shadowRoot.elementFromPoint(a.x, a.y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return { geom, hit: null };
  const CONTROL = 'button,a[href],input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=slider],[contenteditable=""],[contenteditable=true]';
  const control = el.closest(CONTROL);
  const c = control ?? el;
  const tag = c.tagName.toLowerCase();
  const type = tag === 'input' ? ((c as HTMLInputElement).type || 'text').toLowerCase() : '';
  // through the shadow roots it lies in: a cover named by a selector may be the host of the root, or stand around it
  const within = (s: string) => {
    try { for (let n: Element | null = el; n;) { if (n.closest(s)) return true; const root = n.getRootNode(); n = root instanceof ShadowRoot ? root.host : null; } } catch { /* not a selector closest() reads: its place is kept from the capture */ }
    return false;
  };
  const masked = within('input[type=password]') || a.sel.some(within);
  // a name the page gives the control itself; of a field only its label or placeholder, never what it holds
  const labelled = (c as HTMLInputElement).labels?.[0]?.textContent ?? '';
  const own = tag === 'input' ? (/^(submit|button|reset)$/.test(type) ? (c as HTMLInputElement).value : labelled || c.getAttribute('placeholder') || '')
    : tag === 'select' || tag === 'textarea' ? labelled
    // an editor drawn with other elements holds what a person typed, as a field does: named by its label only
    : c.matches('[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox]') ? '' : (c.textContent ?? '');
  const name = masked ? '' : (c.getAttribute('aria-label') || own || c.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const raw = el.tagName.toLowerCase();
  const kind = raw === 'canvas' ? 'canvas' : /^(iframe|frame|object|embed)$/.test(raw) ? 'embedded' : control ? 'control' : el instanceof SVGElement ? 'svg' : 'element';
  let disabled = false;
  try { disabled = c.matches(':disabled') || !!c.closest('[aria-disabled="true"],[inert]'); } catch { /* an element without matches */ }
  const ref = c.getAttribute('data-fq') ?? '';
  return { geom, hit: { kind, tag: kind === 'control' ? tag : raw, role: (c.getAttribute('role') || '').slice(0, 30), name, type, disabled, masked, ...(/^e\d+$/.test(ref) ? { ref } : {}) } };
}

/** The view as the page reports it, checked: a page may put anything into these numbers. */
function checked(g: Geometry | undefined): Geometry | undefined {
  if (!g || ![g.w, g.h, g.vw, g.vh, g.sx, g.sy, g.dpr, g.zoom, g.vx, g.vy].every(finite)) return undefined;
  if (g.w < 1 || g.h < 1 || g.vw < 1 || g.vh < 1 || g.w > 20_000 || g.h > 20_000 || g.dpr <= 0 || g.zoom <= 0) return undefined;
  return g;
}
const near = (a: number, b: number, by = 0.5) => Math.abs(a - b) <= by;
/** What differs between the view a frame was captured in and the view now; '' when a point of the frame still lies where it lay. */
export function viewChange(was: Geometry, now: Geometry): string {
  if (!near(was.sx, now.sx) || !near(was.sy, now.sy)) return 'the page scrolled';
  if (!near(was.w, now.w) || !near(was.h, now.h) || !near(was.vw, now.vw, 1) || !near(was.vh, now.vh, 1)) return 'the window changed size';
  if (!near(was.zoom, now.zoom, 0.001) || !near(was.vx, now.vx) || !near(was.vy, now.vy) || !near(was.dpr, now.dpr, 0.001)) return 'the zoom changed';
  return '';
}

const selectors = (session: Session): string[] => (session.cfg?.privacy.maskSelectors ?? []).filter((s) => typeof s === 'string');
const bounded = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => new Promise((done) => {
  const t = setTimeout(() => done(undefined), ms);
  p.then((v) => { clearTimeout(t); done(v); }, () => { clearTimeout(t); done(undefined); });
});

/**
 * Where the covers of the page itself lie now: every password field and every element of privacy.maskSelectors, found
 * as a screenshot finds them (the same selectors, read the same way). undefined when that cannot be established: a
 * selector that cannot be read, or more places than are worked out.
 */
async function coveredNow(page: Page, sel: string[]): Promise<Rect[] | undefined> {
  const rects = (l: Locator) => l.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  const got = await Promise.all([page.locator('input[type=password]'), ...sel.map((s) => page.locator(s))].map((l) => rects(l).catch(() => undefined)));
  if (got.some((g) => !g)) return undefined;
  const all = (got as Rect[][]).flat().filter((r) => [r.x, r.y, r.w, r.h].every(finite) && r.w > 0 && r.h > 0);
  return all.length > MASK_RECTS_MAX ? undefined : all;
}

/**
 * The embedded documents that can show in an image of the view: those whose element lies on the screen. Each must
 * answer, or what it shows cannot be covered: then there is no list (a reason instead). One not on the screen is not
 * in the image and is not asked.
 */
async function shownFrames(page: Page, g: Geometry): Promise<Frame[] | string> {
  const kids = page.frames().filter((f) => f !== page.mainFrame() && !f.isDetached());
  if (!kids.length) return [];
  if (kids.length > MASK_FRAMES_MAX) return `the page embeds ${kids.length} documents, more than are checked for what must be covered`;
  const asked = await bounded(Promise.all(kids.map(async (f) => {
    const el = await f.frameElement().catch(() => null);
    if (!el) return f.isDetached() ? 'gone' as const : 'unknown' as const;
    const box = await el.boundingBox().catch(() => null);
    await el.dispose().catch(() => {});
    if (!box || box.width <= 0 || box.height <= 0 || box.x >= g.w || box.y >= g.h || box.x + box.width <= 0 || box.y + box.height <= 0) return 'off' as const;
    return (await f.evaluate(() => true).catch(() => false)) ? 'on' as const : 'unknown' as const;
  })), MASK_ASK_MS);
  if (!asked || asked.includes('unknown')) return 'an embedded document on the screen did not answer (it may be loading), so what it shows could not be covered';
  return kids.filter((_, i) => asked[i] === 'on');
}

/** What one screenshot {visual: true} gave: the image and the frame it is, or why there is no frame. */
export type Capture = { frame: VisualFrame; image: Buffer; covered: string } | { refused: string };

/**
 * One image of the screen, in CSS pixels, with the frame its pixels are coordinates of. The view is read before and
 * after the capture: an image taken across a scroll or a navigation is given no frame. Password fields that hold a
 * value and privacy.maskSelectors are covered, in the page and in its frames; where they are is kept, so a point on a
 * covered place is refused. The page is followed from just before the capture (visual-watch.ts), and the image is
 * kept in memory, never on disk, until the frame ends: a point is not acted on where the page went on since.
 */
/** One capture of the view as a frame takes it: the same covers, the same encoding. A string: why there is none. */
async function shoot(page: Page, mask: { mask: Locator[]; maskColor: string }, inFrames: Locator[]): Promise<Buffer | string> {
  // caret 'initial': the screen as it is, and no style of the page's fields is touched for the capture. With nothing to
  // cover, the capture changes nothing in the document; a cover is drawn by the browser driver as an element of its own
  // for the moment of the capture (as in every screenshot since 1.0), which a page that watches its document can see
  try { return await page.screenshot({ type: 'jpeg', quality: FRAME_QUALITY, scale: 'css', caret: 'initial', mask: [...mask.mask, ...inFrames], maskColor: mask.maskColor }); }
  catch (e) { return String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160); }
}

export async function captureFrame(session: Session, mask: { mask: Locator[]; maskColor: string; note: string; layer?: 'absent' | 'unknown' }, shrink?: Shrink): Promise<Capture> {
  const page = session.page!;
  // an image that may hold FastQA's own cursor and glow is no image to aim by
  if (mask.layer === 'unknown') return { refused: "no frame: FastQA's own indicator of visual targeting could not be confirmed gone from the page (the page did not answer in time), so an image of it may show a cursor and a glow that are not the page's; call again when the page answers, or act by name" };
  const t0 = performance.now();
  const docGen = session.docGen;
  const sel = selectors(session);
  const read = () => page.evaluate(seenInPage, { sel }).then((r) => checked(r.geom), () => undefined);
  const before = await read();
  if (!before) return { refused: 'no frame: the page could not be read for its view (it may be loading); the plain screenshot still works' };
  if (!near(before.zoom, 1, 0.001) || !near(before.vx, 0) || !near(before.vy, 0)) return { refused: 'no frame (unsupported_geometry): the page is shown zoomed, so a pixel of its image is not a place on it; act by name, or open it at a size it is not zoomed at' };
  // the same covers as any screenshot, and the fields of the page's frames as well: their places are not kept, since
  // a point inside an embedded document is not acted on
  if (sel.length > MASK_SELECTORS_MAX) return { refused: `no frame: privacy.maskSelectors holds ${sel.length} selectors, more than a frame's covers are worked out for (${MASK_SELECTORS_MAX})` };
  const embedded = await shownFrames(page, before);
  if (typeof embedded === 'string') return { refused: `no frame: ${embedded}; call again, or act by name` };
  const inFrames = embedded.flatMap((f) => [f.locator('input[type=password]'), ...sel.map((s) => f.locator(s))]);
  const masks = await coveredNow(page, sel);
  if (!masks) return { refused: 'no frame: where the covered fields are could not be read (a selector of privacy.maskSelectors that cannot be read, or more places than are worked out), so a point could not be kept off them' };
  // followed from before the capture: what changes while the image is taken counts as a change since
  const watch = await startWatch(page);
  if (!watch) return { refused: 'no frame: the page could not be followed for changes after the capture (the browser gave no connection for it), so a point could not be kept off a place that changed; act by name' };
  const taken = await shoot(page, mask, inFrames);
  if (typeof taken === 'string') { endWatch(watch); return { refused: `no frame: the screen could not be captured (${taken})` }; }
  let image = taken;
  const no = (refused: string): Capture => { endWatch(watch); return { refused }; };
  const raw = taken;
  const size = jpegSize(image);
  const after = await read();
  if (!size || !after) return no('no frame: the captured image or the view after it could not be read; call again');
  if (session.page !== page || page.isClosed() || session.docGen !== docGen) return no('no frame: the page changed while it was captured; call again for the page as it is now');
  const moved = viewChange(before, after);
  if (moved) return no(`no frame: ${moved} while it was captured; call again`);
  // The image is what is shown of the page, pixel for CSS pixel: the window, or on a phone the part of a wider window
  // that is on the screen. Anything else (a capture the browser scaled) is not mapped by guess.
  const fits = (w: number, h: number) => near(size.width, w, 1) && near(size.height, h, 1);
  if (!fits(after.w, after.h) && !fits(after.vw, after.vh)) return no(`no frame (unsupported_geometry): the image is ${size.width}×${size.height} px and the view ${Math.round(after.vw)}×${Math.round(after.vh)}, so its pixels are not places on the page; act by name`);
  // A view larger than a frame is returned as: the same image, smaller. Its pixels are still places: each is mapped
  // back by the two sizes, which are both known exactly.
  let shown = size;
  if (frameScale(size.width, size.height) < 1) {
    const k = frameScale(size.width, size.height);
    const small = await shrink?.(image, Math.max(1, Math.round(size.width * k)), Math.max(1, Math.round(size.height * k))).catch(() => undefined);
    const got = small ? jpegSize(small) : undefined;
    if (!small || !got || got.width > size.width || got.height > size.height) return no(`no frame (unsupported_geometry): the window is ${size.width}×${size.height} px, more than a frame is returned as, and its image could not be made smaller here; a smaller window gives one (FASTQA_VIEWPORT, or open with a device)`);
    if (session.page !== page || page.isClosed() || session.docGen !== docGen) return no('no frame: the page changed while it was captured; call again for the page as it is now');
    image = small; shown = got;
  }
  const frame: VisualFrame = {
    id: `V-${randomBytes(4).toString('hex')}`, page, docGen, inputGen: session.inputGen, width: shown.width, height: shown.height,
    kx: shown.width / size.width, ky: shown.height / size.height,
    geom: after, masks, at: performance.now(), captureMs: Math.round(performance.now() - t0), bytes: image.length, watch, raw,
  };
  // whose the grey boxes inside embedded documents are, said as for the page's own (they are not counted: each would be asked again)
  const within = embedded.length ? `privacy: in the ${embedded.length === 1 ? 'embedded document' : `${embedded.length} embedded documents`} on the screen, password fields${sel.length ? ' and what privacy.maskSelectors names' : ''} are covered by grey boxes as well; the boxes are FastQA's, not part of the page` : '';
  return { frame, image, covered: [mask.note, within].filter(Boolean).join('\n') };
}

/** The text that goes with a frame's image: its id, its size and how it is used. Two lines. */
export function frameText(f: VisualFrame): string {
  const smaller = f.kx < 1 || f.ky < 1 ? ` (the window is ${Math.round(f.width / f.kx)}×${Math.round(f.height / f.ky)} px and is shown smaller here: a point is still a pixel of this image)` : '';
  return `Visual frame ${f.id} · ${f.width}×${f.height} px · x,y are pixels of this image, 0,0 at its top left${smaller}\n`
    + `Use it for one action: act {steps: [{do: "click", point: {frame: "${f.id}", x: …, y: …}, intent: "<what you aim at>"}, …checks by name]} (also dblclick, rightclick, hover, scroll, and drag with to: {x, y}). Any action, scroll or navigation ends the frame; a point is refused then, never moved.`;
}

const VISUAL_KINDS = /^(click|dblclick|rightclick|hover|scroll|drag)$/;

/**
 * A step with parts that do not go together, said before anything runs (the act tool refuses the whole call): a point
 * with a name, a point on a step that takes none, a drag without its two ends. '' for a step that is in order.
 */
export function pointProblem(s: Step): string {
  const has = s.point !== undefined; const to = s.to !== undefined;
  // (an intent on a step by name is words about it, nothing more: the step is in order)
  if (!has && !to && s.do !== 'drag') return '';
  if (s.do === 'drag' && (!has || !to)) return 'drag takes point: {frame, x, y} (where the button goes down) and to: {x, y} (where it is released), both in the pixels of one frame from screenshot {visual: true}';
  if (!has) return '"to" belongs to a step with a point (from screenshot {visual: true})';
  if (!VISUAL_KINDS.test(s.do)) return `"${s.do}" takes no point: a point goes with click, dblclick, rightclick, hover, scroll or drag`;
  if (to && s.do !== 'drag') return `"to" belongs to drag, not to "${s.do}"`;
  if (s.target !== undefined) return 'a step takes a point or a target, not both: the point says where, a target says what';
  if (s.within !== undefined || s.frame !== undefined) return 'a point is a place on the screen: "within" and "frame" do not limit it and are not accepted with it';
  if (s.value !== undefined && s.do !== 'scroll') return `"${s.do}" with a point takes no value`;
  if (s.do === 'scroll' && !s.value) return 'scroll with a point takes its value as without one: "down 300", "up", "left 40%"';
  const p = s.point as { frame?: unknown; x?: unknown; y?: unknown };
  if (!p || typeof p !== 'object' || typeof p.frame !== 'string' || !finite(p.x) || !finite(p.y)) return 'point is {frame: "V-…", x: number, y: number}';
  if (to && (typeof s.to !== 'object' || !finite(s.to!.x) || !finite(s.to!.y))) return 'to is {x: number, y: number}';
  return '';
}

const where = (x: number, y: number) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
const again = 'screenshot {visual: true} gives a frame of the screen as it is now';

/** A frame that is no longer acted on, with the reason said to the step that still names it. */
export function endFrame(session: Session, why: string): void {
  if (session.visual) { session.visualGone = { id: session.visual.id, why }; endWatch(session.visual.watch); }
  session.visual = undefined;
}

/** A frame too old to act on: the screen may have moved on in ways no counter saw (a timer, a push from the server). */
export const expired = (f: { at: number }, now = performance.now()): boolean => now - f.at > FRAME_TTL_MS;

/** The frame a point names, when it is this session's current one and still shows the page as it is; else the refusal. */
function frameOf(session: Session, id: string): VisualFrame {
  if (!/^V-[0-9a-f]{8}$/.test(id)) throw new VisualRefusal('invalid_frame', `${JSON.stringify(id.slice(0, 40))} is not a frame id (V- and eight characters, from screenshot {visual: true})`);
  const f = session.visual;
  if (!f || f.id !== id) {
    const gone = session.visualGone?.id === id ? session.visualGone.why : '';
    throw gone ? new VisualRefusal('stale_frame', `${id} ended: ${gone}; ${again}`)
      : new VisualRefusal('invalid_frame', `${id} is not a frame of this lane's session (a frame belongs to the lane, the browser session and the page it was captured in); ${again}`);
  }
  const stale = (why: string) => { endFrame(session, why); return new VisualRefusal('stale_frame', `${id} ended: ${why}; ${again}`); };
  if (f.page !== session.page || f.page.isClosed()) throw stale('another window or page is acted on now');
  if (f.docGen !== session.docGen) throw stale('the page navigated since it was captured');
  if (f.inputGen !== session.inputGen) throw stale('an action ran since it was captured');
  if (expired(f)) throw stale(`it is older than ${FRAME_TTL_MS / 60_000} minutes`);
  return f;
}

function inImage(f: VisualFrame, p: { x: number; y: number }, what: string): { x: number; y: number } {
  if (!finite(p.x) || !finite(p.y)) throw new VisualRefusal('out_of_bounds', `${what} is not a pair of numbers`);
  if (p.x < 0 || p.y < 0 || p.x >= f.width || p.y >= f.height) {
    throw new VisualRefusal('out_of_bounds', `${what} ${where(p.x, p.y)} lies outside the ${f.width}×${f.height} px image of ${f.id}: x is 0 to ${f.width - 1}, y is 0 to ${f.height - 1}, in the image's own pixels (never a share of it, never another image's)`);
  }
  // a pixel of the image is a CSS pixel of the viewport, or of a larger view a known part of one (captureFrame)
  return { x: p.x / f.kx, y: p.y / f.ky };
}
const inside = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
/**
 * A straight path from a to b touches the rectangle: anywhere along it, its edges and corners included, and a path of
 * no length as its one point. Worked out, not sampled: a cover one pixel wide between two samples is still touched.
 */
export function crosses(r: Rect, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  let t0 = 0; let t1 = 1;
  const dx = b.x - a.x; const dy = b.y - a.y;
  // the part of the path on the inner side of one edge: p is how fast the path leaves that side, q how far inside it starts
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, a.x - r.x) && clip(dx, r.x + r.w - a.x) && clip(-dy, a.y - r.y) && clip(dy, r.y + r.h - a.y);
}

const hitWords = (h: Hit): string => h.kind === 'canvas' ? 'a canvas' : h.kind === 'svg' ? 'a drawing (svg)' : h.kind === 'embedded' ? 'an embedded document'
  : h.kind === 'control' ? `${h.role || (h.tag === 'a' ? 'link' : h.tag === 'input' ? `${h.type} field` : h.tag)}${h.name ? ` ${JSON.stringify(h.name)}` : ''}` : `a <${h.tag}> element`;

/** A point checked and ready: the frame, the places in CSS pixels, and what lies under the first. Nothing was sent. */
export interface Aim { frame: VisualFrame; at: { x: number; y: number }; to?: { x: number; y: number }; hit: Hit }

/**
 * Every check a point goes through, at the moment its input would be sent and inside the lane's turn: the frame is this
 * session's, current and unused; the point lies in the image and on no covered place; the view is the one the frame
 * shows; what lies under it is not an embedded document, not covered and not a disabled control. A refusal is thrown
 * with its code; nothing is moved, rounded to a neighbour or tried again.
 */
export async function aim(session: Session, s: Step): Promise<Aim> {
  const problem = pointProblem(s);
  if (problem) throw new VisualRefusal('scope_mismatch', problem);
  const f = frameOf(session, s.point!.frame);
  const at = inImage(f, s.point!, 'the point');
  const to = s.to ? inImage(f, s.to, 'the end of the drag') : undefined;
  if (f.masks.some((r) => (to ? crosses(r, at, to) : inside(r, at)))) throw new VisualRefusal('masked_target', `${to ? 'the drag touches' : 'the point lies on'} a place the image covers with a grey box (a password field or privacy.maskSelectors): not acted on by a point; a field is filled by its name`);
  if (session.signal?.aborted) throw new VisualRefusal('cancelled_before_input', 'the call was cancelled before any input was sent');
  const page = f.page;
  const sel = selectors(session);
  // the looks at the page are asked together: what lies under the point, what is covered now, what changed since the
  // capture (visual-watch.ts). One moment, and no look waits for another
  const pts = to ? [at, to] : [at];
  const [seen, now, changed] = await Promise.all([
    page.evaluate(seenInPage, { x: at.x, y: at.y, sel }).catch(() => undefined),
    coveredNow(page, sel),
    f.watch ? askWatch(f.watch, pts) : '',
  ]);
  const geom = checked(seen?.geom);
  if (!seen || !geom) throw new VisualRefusal('target_uncertain', 'the page could not be read at the point (it may be loading or navigating): nothing was sent');
  const moved = viewChange(f.geom, geom);
  if (moved) { endFrame(session, `${moved} since it was captured`); throw new VisualRefusal('stale_frame', `${f.id} ended: ${moved} since it was captured; ${again}`); }
  // what is covered now, found as the capture found it: a field that appeared or moved under the point since then
  if (!now) throw new VisualRefusal('target_uncertain', 'what must stay covered on the page could not be read at this moment, so the point could not be kept off it');
  if (now.some((r) => (to ? crosses(r, at, to) : inside(r, at)))) throw new VisualRefusal('masked_target', `${to ? 'the drag touches' : 'the point lies on'} a password field or an element of privacy.maskSelectors (it came there after the frame was captured): not acted on by a point`);
  const hit = seen.hit;
  if (!hit) throw new VisualRefusal('target_uncertain', `nothing of the page lies at ${where(s.point!.x, s.point!.y)}: nothing was sent`);
  const ends: Hit[] = [hit];
  if (to) {
    const end = await page.evaluate(seenInPage, { x: to.x, y: to.y, sel }).catch(() => undefined);
    if (!end?.hit) throw new VisualRefusal('target_uncertain', `nothing of the page lies at the end of the drag (${where(s.to!.x, s.to!.y)}): nothing was sent`);
    ends.push(end.hit);
  }
  for (const h of ends) {
    if (h.masked) throw new VisualRefusal('masked_target', 'the point lies on a password field or an element of privacy.maskSelectors: not acted on by a point');
    if (h.kind === 'embedded') throw new VisualRefusal('unsupported_geometry', 'the point lies inside an embedded document (an iframe): what is covered there and what the point hits is not known from outside; act on it by name (targets are found inside iframes)');
    // a pointer over a disabled control (to read why it is disabled) and a wheel turn over it press nothing
    if (h.disabled && /^(click|dblclick|rightclick|drag)$/.test(s.do)) throw new VisualRefusal('disabled_target', `the point lies on ${hitWords(h)}, which is disabled: not clicked. That is the state of the application, not a limit of targeting`);
  }
  // the page went on by itself since the capture (rows sorted again, a dialog over the place, a canvas redrawn): the
  // point would land on what the image never showed there. Asked now, at the moment of the input (visual-watch.ts)
  {
    const why = changed;
    if (why) {
      const said = why === 'gone' ? 'the document it was captured in is no longer there, or could not be asked' : why;
      endFrame(session, said);
      throw new VisualRefusal('stale_frame', `${f.id} ended: ${said}; nothing was sent. ${again}, or act by name`);
    }
  }
  // what a canvas draws is in no document: the screen once more, as the frame was taken, compared around the point
  if (f.raw && ends.some((h) => h.kind === 'canvas')) {
    const embedded = await shownFrames(page, geom);
    const cover = typeof embedded === 'string' ? undefined : await session.screenshotMask({ every: true });
    const shot = typeof embedded === 'string' ? embedded : cover!.layer === 'unknown' ? "FastQA's own indicator could not be confirmed gone from the page"
      : await shoot(page, cover!, embedded.flatMap((e) => [e.locator('input[type=password]'), ...sel.map((x) => e.locator(x))]));
    const same = typeof shot === 'string' ? undefined : await samePixels(session.browser, f.raw, shot, pts, PIXEL_BOX, session.signal);
    if (session.signal?.aborted) throw new VisualRefusal('cancelled_before_input', 'the call was cancelled before any input was sent');
    if (same === undefined) throw new VisualRefusal('target_uncertain', `the screen could not be compared with the frame at the point${typeof shot === 'string' ? ` (${shot})` : ''}, so what the canvas shows there now is not known: nothing was sent`);
    if (!same) {
      const said = 'what is drawn at the point changed since it was captured (the canvas was redrawn there)';
      endFrame(session, said);
      throw new VisualRefusal('stale_frame', `${f.id} ended: ${said}; nothing was sent. ${again}`);
    }
  }
  if (session.signal?.aborted) throw new VisualRefusal('cancelled_before_input', 'the call was cancelled before any input was sent');
  return { frame: f, at, ...(to ? { to } : {}), hit };
}

/** The wheel distances of a scroll value ("down 300", "up", "left 40%"), in CSS pixels of the view. */
function wheel(value: string, g: Geometry): [number, number] {
  const m = /^\s*(up|down|left|right)(?:\s+(\d+(?:\.\d+)?)\s*(px|%)?)?\s*$/i.exec(value);
  if (!m) throw new VisualRefusal('scope_mismatch', `scroll with a point takes "up", "down", "left" or "right", with a distance in px or % ("down 300", "left 40%"), not ${JSON.stringify(value.slice(0, 40))}`);
  const dir = m[1].toLowerCase(); const across = dir === 'left' || dir === 'right';
  const span = across ? g.w : g.h;
  const px = m[2] === undefined ? span / 2 : m[3] === '%' ? (span * Number(m[2])) / 100 : Number(m[2]);
  const d = (dir === 'up' || dir === 'left' ? -1 : 1) * Math.min(px, 20_000);
  return across ? [d, 0] : [0, d];
}

/** The same thing lies under the point as when it was checked (what a second look must find before the input leaves). */
const sameHit = (a: Hit, b: Hit) => a.kind === b.kind && a.tag === b.tag && a.role === b.role && a.name === b.name && a.type === b.type && a.disabled === b.disabled && a.masked === b.masked && a.ref === b.ref;

/**
 * The last look before the input leaves, for a step that read something from the page after its point was checked
 * (what a form is sent with): every check of aim() once more, now, and the same thing under the point as then. A page
 * that changed in between, a cancelled call, another window: refused as aim() refuses, and nothing is sent.
 */
export async function confirm(session: Session, s: Step, a: Aim): Promise<Aim> {
  const again = await aim(session, s);
  if (again.frame !== a.frame || !sameHit(again.hit, a.hit)) {
    endFrame(session, 'what lies at the point changed while the step was prepared');
    throw new VisualRefusal('target_uncertain', `what lies at ${where(s.point!.x, s.point!.y)} changed while the step was prepared (${hitWords(a.hit)} then, ${hitWords(again.hit)} now); screenshot {visual: true} gives a frame of the screen as it is now`);
  }
  return again;
}

/** Where a page's mouse button may still be held after an input that could not be ended (see sendInput). */
const heldOn = new WeakSet<Page>();
/**
 * Before any further input on a page whose button may still be held: one more release, bounded. A page that takes it
 * is in order again. One that does not is not acted on: every input there would be read as part of a drag.
 */
export async function releaseHeld(page: Page): Promise<void> {
  if (!heldOn.has(page)) return;
  const ok = await bounded(page.mouse.up().then(() => true), 2000);
  if (!ok) throw new Error('the mouse button of this page may still be held from an input that could not be ended, and it could not be released now: open the page again (open {fresh: true}) before acting on it');
  heldOn.delete(page);
}
export const mayBeHeld = (page: Page): boolean => heldOn.has(page);

/**
 * Sends the input of a checked point with the browser's own mouse: a real click, wheel turn or drag at that place of
 * the viewport, as a person's. The frame is used up before the first event leaves, so nothing can aim by it twice.
 *
 * How far an input got is kept at every step, and what is said afterwards follows from it, never from hope:
 * - nothing left: a cancel or another page found at this last moment is `cancelled_before_input` / `stale_frame`.
 * - the pointer moved and nothing was pressed (a cancel in between): `input_may_have_run`, saying exactly that. A
 *   pointer over a page can change it (a hover), so this is not "nothing was sent".
 * - a button was asked to go down, whether or not the browser answered: it is released once, on the page it went down
 *   on, within a bounded time; the input is `input_may_have_run` and is never sent again.
 * - that release could not be confirmed: the page is kept from further input until one is (releaseHeld).
 * A drag moves in separate moves and looks for a cancel before each: a cancelled drag stops where it is.
 */
export async function sendInput(session: Session, s: Step, a: Aim): Promise<void> {
  const page = a.frame.page;
  const { x, y } = a.at;
  const delta = s.do === 'scroll' ? wheel(s.value ?? '', a.frame.geom) : undefined; // refused before the frame is used
  const aborted = () => !!session.signal?.aborted;
  // the boundary: after everything that was read, and before the first event
  if (aborted()) throw new VisualRefusal('cancelled_before_input', 'the call was cancelled before any input was sent');
  frameOf(session, a.frame.id);
  endFrame(session, 'it was used by an action (a frame is for one)');
  const at = where(s.point!.x, s.point!.y);
  const why = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0].slice(0, 120);
  const button = s.do === 'rightclick' ? 'right' as const : 'left' as const;
  /** nothing: no event left · moved: the pointer is at the point · pressing: a button was asked down · held: it is down · done */
  let stage: 'nothing' | 'moved' | 'pressing' | 'held' | 'done' = 'nothing';
  let failed: unknown; let cancelled = false;
  const press = async (clickCount: number) => {
    stage = 'pressing'; await page.mouse.down({ button, clickCount });
    stage = 'held'; await page.mouse.up({ button, clickCount });
    stage = 'done';
  };
  try {
    await page.mouse.move(x, y); stage = 'moved';
    if (s.do === 'hover') stage = 'done';
    else if (aborted()) cancelled = true;
    else if (s.do === 'scroll') { stage = 'pressing'; await page.mouse.wheel(delta![0], delta![1]); stage = 'done'; }
    else if (s.do === 'drag') {
      const end = a.to!;
      stage = 'pressing'; await page.mouse.down(); stage = 'held';
      for (let i = 1; i <= DRAG_MOVES; i++) {
        // a cancel while the button is held: no further move, the button is released where it is
        if (aborted()) { cancelled = true; break; }
        await page.mouse.move(x + ((end.x - x) * i) / DRAG_MOVES, y + ((end.y - y) * i) / DRAG_MOVES);
      }
    } else { await press(1); if (s.do === 'dblclick') await press(2); }
  } catch (e) { failed = e; }
  // a button that is down, or was asked down without an answer, is released: once, on this page, within a bounded time
  const wasHeld = stage === 'held' || (stage === 'pressing' && s.do !== 'scroll');
  let released = true;
  if (wasHeld) {
    released = (await bounded(page.mouse.up({ button }).then(() => true), 2000)) === true;
    if (!released) heldOn.add(page);
    else if (s.do === 'drag' && stage === 'held' && !failed && !cancelled) stage = 'done';
  }
  if (stage === 'done' && !failed) return;
  const tail = released ? 'not sent again; check the state of the page before anything is repeated'
    : 'the button could not be released and may still be held on this page: no further input is sent to it until it is; check the state of the page, or open it again (open {fresh: true})';
  if (stage === 'nothing') throw new VisualRefusal('input_may_have_run', `the pointer may have moved to ${at} before the ${s.do} failed (${why(failed)}); nothing was pressed; ${tail}`, true);
  if (stage === 'moved') {
    throw cancelled ? new VisualRefusal('input_may_have_run', `the call was cancelled after the pointer moved to ${at} and before anything was pressed: the page may show what it shows under a pointer, nothing else was sent`, true)
      : new VisualRefusal('input_may_have_run', `the pointer moved to ${at} and the ${s.do} failed before anything was pressed (${why(failed)}); ${tail}`, true);
  }
  if (cancelled) throw new VisualRefusal('input_may_have_run', `the call was cancelled while the button was held: the drag stopped where it was and the button was ${released ? 'released there' : 'not confirmed released'}, which the page may have taken as a click or a drop; ${tail}`, true);
  throw new VisualRefusal('input_may_have_run', `the ${s.do} at ${at} may have reached the page before it failed (${why(failed)}): ${tail}`, true);
}

/** How a visual step's line names what it did: the place, the frame and what lay there (the agent's words are its label). */
export function doneNote(s: Step, a: Aim): string {
  const p = s.point!;
  const place = s.to ? `from ${where(p.x, p.y)} to ${where(s.to.x, s.to.y)}` : `at ${where(p.x, p.y)}`;
  const h = a.hit;
  const sent = s.do === 'hover' ? 'pointer moved' : s.do === 'scroll' ? 'wheel turned' : s.do === 'drag' ? 'dragged' : 'input sent';
  if (h.kind === 'canvas' || h.kind === 'svg') return `${sent} to ${hitWords(h)} ${place} of ${p.frame} · what it drew is not observed: the outcome is not established by this step`;
  return `${sent} to ${hitWords(h)} ${place} of ${p.frame}${h.ref ? `, listed as ${h.ref}` : ''}`;
}

export { hitWords };
