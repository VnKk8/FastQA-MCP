import { snapshotInPage, domSettleInPage, deepTextInPage, iframeInfoInPage } from './snapshot.js';
import { loadConfig } from './config.js';
import { Observer } from './observation/observer.js';
import { redactor as sharedRedactor } from './privacy/redact.js';
import { FLOW_DIR } from './dirs.js';
import { madeDir, removeMadeDirs } from './upload.js';
import { probeInit, mergeProbes } from './probe.js';
import { watchMotion } from './motion.js';
import { oneLine, quoted, foldLines } from './util/text.js';
import { looksLikeSelector } from './util/selector.js';
import { install, launchHint, exePath, HEADLESS, INSTALL_WAIT_MS } from './browsers.js';
import { buildChain, parseChainTarget, ChainError } from './chain.js';
import { pwFirstLine } from './pw-message.js';
import { Indicator } from './indicator.js';
/** Containers that hold one record each: a table row, a list item, an article, a card. */
export const ROWS = 'tr,[role=row],li,[role=listitem],article,[role=article],[class*=card],[class*=Card]';
/** Containers a text-based `within` can mean: a table row, a list item, a card, a section, a form, a dialog. */
export const CONTAINERS = 'tr,[role=row],li,[role=listitem],article,[role=article],section,fieldset,form,[role=region],[role=group],dialog,[role=dialog],[class*=card],[class*=Card]';
/**
 * Labels of actions that change or remove something: when one of these matches several elements, fastqa does not pick
 * one (even without strict mode). The list is a guard, not a guarantee: a destructive button with another label is
 * protected only by strict mode, a ref or `within`.
 */
export const DESTRUCTIVE = /\b(delete|remove|destroy|discard|erase|purge|wipe|revoke|terminate|deactivate|unsubscribe|ban|archive|reset|pay|pay now|purchase|buy now|place order|checkout|confirm|submit|send|transfer|withdraw|refund|approve|reject|publish|cancel (?:order|subscription|booking|account|plan))\b|löschen|entfernen|bezahlen|bestätigen|supprimer|payer|confirmer|eliminar|pagar|confirmar|excluir|elimina|paga|conferma|изтрий|изтриване|премахни|премахване|плати|плащане|потвърди|потвърждение|изпрати|поръчай|откажи|анулирай|теглене|преведи/i;
/** Role and name from a snapshot line: `e12 button "Delete"`. */
export function identityOf(line) {
    const m = /^\s*e\d+ (\S+)(?: "((?:[^"\\]|\\.)*)")?/.exec(line);
    if (!m || !m[2])
        return undefined;
    try {
        return { role: m[1], name: JSON.parse(`"${m[2]}"`) };
    }
    catch {
        return undefined;
    }
}
/** Thrown in strict locator mode when a target matches more than one element. */
export class AmbiguousTargetError extends Error {
}
/** The line a step gets when its target matched several elements and the one in view was taken, not the first. */
export function inViewLine(target, n, s) {
    if (s.off)
        return `${JSON.stringify(target)} matches ${n} elements: took the first that scrolling brings into view (the first in the page lies outside ${s.offFixed ? "the screen's edges now, fixed to it" : 'its edges, where no scrolling shows it'})`;
    const q = (x) => JSON.stringify(oneLine(x, 40));
    const named = !!s.name && !!s.first && s.name !== s.first;
    return `${JSON.stringify(target)} matches ${n} elements: took ${named ? `${q(s.name)}, ` : ''}the ${s.inView === 1 ? 'only one' : `first of the ${s.inView}`} in view ` +
        `(the first${named ? `, ${q(s.first)},` : ' in the page'} is out of view)`;
}
/**
 * FQA-10: a target that cannot be looked up, as opposed to one that is not there. An invalid selector, an unknown ref, a
 * frame or a container that is not on the page proves nothing about absence. `retry`: it may still appear (a container
 * that is rendered late); otherwise it is final (a syntax error, an unknown ref, a closed page).
 */
export class TargetResolutionError extends Error {
    retry;
    absentScope;
    /** absentScope: the container or frame the lookup is limited to is not on the page (nothing in it can be visible) */
    constructor(message, retry = false, absentScope = false) {
        super(message);
        this.retry = retry;
        this.absentScope = absentScope;
    }
}
/** Playwright's message for a selector it cannot parse (CSS, XPath, an unknown engine). */
const INVALID_SELECTOR = /Unexpected token|while parsing|is not a valid|Unknown engine|Invalid selector|SyntaxError|Unsupported token|not a valid XPath/i;
/**
 * A selector Playwright cannot parse, as a final TargetResolutionError with the parser's reason in a few words; undefined
 * for any other error. Such a selector never matches anything, so waiting for it and then saying "no element matches"
 * (or, for expect_hidden, "hidden") would be a false answer. `where`: " in within", " in frame".
 */
export function invalidSelector(e, sel, where = '') {
    const msg = pwFirstLine(e);
    if (!INVALID_SELECTOR.test(msg))
        return undefined;
    const css = /Unexpected token "(.*?)" while parsing css selector/.exec(msg);
    const engine = /Unknown engine "([^"]+)"/.exec(msg);
    const own = /(?:InvalidSelectorError|SyntaxError): (.+?)(?: while parsing.*)?$/.exec(msg);
    // a second css= inside a list ("css=.a, css=.b") is the usual slip: one prefix serves the whole list
    const reason = css ? (css[1] ? `the CSS cannot be read at ${JSON.stringify(css[1])}${css[1] === '=' && /,\s*css=/.test(sel) ? ' (write css= once: css=.a, .b)' : ''}` : 'the CSS ends too early')
        : /not a valid XPath/.test(msg) ? 'not a valid XPath expression'
            : engine ? `unknown selector engine ${JSON.stringify(engine[1])}`
                : own ? oneLine(own[1], 80).replace(/^./, (c) => c.toLowerCase()) : oneLine(msg, 80);
    return new TargetResolutionError(`invalid selector${where} ${JSON.stringify(sel)}: ${reason}`);
}
/** The document went away while a lookup ran: a navigation, not an answer. */
const TRANSIENT = /context was destroyed|navigat|Execution context|frame was detached|Frame was detached/i;
const env = process.env;
let warnedTls = false;
/** Told once per process, and only when an HTTPS site is actually opened with the 0.3 default still in effect. */
export function warnLegacyTls() {
    if (warnedTls)
        return;
    warnedTls = true;
    console.error('fastqa: invalid HTTPS certificates are accepted (0.3 default). Add .fastqa/config.json to be secure by default, or set FASTQA_IGNORE_HTTPS_ERRORS.');
}
/** How long a step waits by default. 0 is no wait of its own here either: the driver reads it as "no limit". */
export const DEFAULT_TIMEOUT = Number(env.FASTQA_TIMEOUT_MS) > 0 ? Math.min(Number(env.FASTQA_TIMEOUT_MS), 600_000) : 5000;
const notAnswering = new WeakMap();
/**
 * Thrown by pageRead: the page did not answer, said in plain words. The browser asks the page and the frames in it
 * together (a frame of another site has its own main thread), so a frame that holds is said as well.
 */
export class PageNotAnswering extends Error {
    what;
    ms;
    constructor(what, ms) {
        super(`the page or a frame in it did not answer for ${ms}ms (a script holds it, it is busy, or it is still loading): ${what} could not be read`);
        this.what = what;
        this.ms = ms;
    }
}
/**
 * The read or input of `page` that it has not answered, once the page counts as not answering: it has not answered for
 * the whole wait it was given since it was first asked (see noteNotAnswering). `young`: also one still within that wait.
 */
export const unansweredRead = (page, young = false) => {
    const rec = page ? notAnswering.get(page) : undefined;
    return rec && (young || Date.now() >= rec.until) ? rec : undefined;
};
/**
 * One read of a page, bounded: given up `ms` after it started. While an earlier read of that page is unanswered, it
 * is not started: within that read's wait (a page busy for a moment) the earlier read is waited for, and once the page
 * answered it, this read goes on as usual; past that wait, it throws PageNotAnswering at once. A read that is given up
 * throws PageNotAnswering; its late answer or failure is caught here. `full`: the wait the page has, from the start of
 * this read, before it counts as not answering (default `ms`). On a page that answers this costs one timer, and no
 * round trip to the browser.
 */
export async function pageRead(page, what, read, ms = DEFAULT_TIMEOUT, full = ms) {
    const was = notAnswering.get(page);
    if (was) {
        const left = was.until - Date.now();
        if (left > 0) {
            let timer;
            await Promise.race([was.p.then(() => { }, () => { }), new Promise((r) => { timer = setTimeout(r, left); })]).finally(() => clearTimeout(timer));
        }
        const now = notAnswering.get(page);
        if (now)
            throw new PageNotAnswering(what, Date.now() - now.since);
    }
    const p = read();
    p.catch(() => { });
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r('late'), ms); });
    try {
        const got = await Promise.race([p, late]);
        if (got !== 'late')
            return got;
    }
    finally {
        clearTimeout(timer);
    }
    // not answered: kept until it settles (a page closed meanwhile rejects it, which ends it too)
    noteNotAnswering(page, what, ms, p, false, full);
    throw new PageNotAnswering(what, ms);
}
/**
 * Keeps `p` as what `page` has not answered (a read, or with `input` an input of a step whose wait ran out: runner.ts),
 * until it settles. `ms`: how long it has been waited for. `full`: the wait the page has from then on before it counts
 * as not answering (unansweredRead): by default none is left.
 */
export function noteNotAnswering(page, what, ms, p, input, full = ms) {
    // since: when the page was first asked and gave no answer; until: from when it counts as not answering
    const since = Date.now() - ms;
    const rec = { what, ms, p, since, until: since + Math.max(ms, full), ...(input ? { input } : {}) };
    notAnswering.set(page, rec);
    const gone = () => { if (notAnswering.get(page) === rec)
        notAnswering.delete(page); };
    void p.then(gone, gone);
}
/** The page size of a session that asks for none, and of one that asks for a maximized window where there is no window. */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
/**
 * FASTQA_VIEWPORT: a size ("1280x800") or "maximized". A size is the size of the page, whatever the window. "maximized"
 * is for a person who watches: a headed window that fastqa started is maximized and the page takes the size of the
 * window, as in a browser a person opens. Where there is no such window (a headless browser, an attached one, a device
 * profile) the session keeps the size it always had.
 */
export function viewportOf(raw) {
    const v = (raw ?? '').trim();
    if (!v)
        return { ...DEFAULT_VIEWPORT };
    if (/^(max|maximi[sz]ed?)$/i.test(v))
        return { maximized: true };
    const m = /^(\d{1,5})\s*[x×]\s*(\d{1,5})$/i.exec(v);
    const size = m ? { width: Number(m[1]), height: Number(m[2]) } : undefined;
    if (!size || !size.width || !size.height)
        throw new Error(`FASTQA_VIEWPORT is ${JSON.stringify(v)}: give a size as WIDTHxHEIGHT (1280x800 is the default) or "maximized" for a headed window that fills the screen`);
    return size;
}
let saidNoWindow = false;
/** Maximizes the window of a page through the browser's own protocol. A window that cannot be (no window manager) keeps its size. */
async function maximizeWindow(page) {
    let s;
    try {
        s = await page.context().newCDPSession(page);
        const { windowId } = await s.send('Browser.getWindowForTarget');
        await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
        return true;
    }
    catch {
        return false;
    }
    finally {
        await s?.detach().catch(() => { });
    }
}
/** Bytes of whole text a full snapshot asked for gives, over the page and its frames together (see snapshotInPage). */
const WHOLE_BYTES = 8000;
/** A page listing folds the lines shown before only when there are at least this many: a smaller saving is not worth a fold line. */
const FOLD_MIN = 5;
/** Lines that an open dialog or a frame on top of the page may still take once a listing is cut at its limit. */
const ON_TOP_LINES = 40;
/** Lines of a list in a new order that a result gives; the rest is counted. */
const ORDER_LINES = 20;
/** Lines snapshot {seek} gives; the rest is counted. */
const SEEK_LINES = 20;
/** A seek that cannot be used (a pattern that is not valid): said to the caller, nothing is listed. */
export class SeekError extends Error {
}
/**
 * snapshot {seek}: /…/flags is a regular expression as written (g and y, which make a test depend on the one before,
 * are left out); anything else is plain text, matched in any letter case, a run of white space as one space.
 */
function seekPattern(seek) {
    const m = /^\/(?!\/)([\s\S]+)\/([dgimsuyv]*)$/.exec(seek.trim());
    if (m) {
        const flags = m[2].replace(/[gy]/g, '');
        try {
            new RegExp(m[1], flags);
        }
        catch (e) {
            throw new SeekError(`seek ${JSON.stringify(seek)} is not a valid regular expression (${String(e.message).replace(/^Invalid regular expression: /, '')}). Fix it, or write plain text without the surrounding slashes`);
        }
        return { re: m[1], flags };
    }
    const text = seek.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!text)
        throw new SeekError('seek needs the text to look for, or a /regular expression/');
    return { text };
}
/**
 * Runs in the page (serialized), for one element or a list of them: for each, whether it lies where no scrolling by a
 * person brings it onto the screen: wholly above the top of the page or wholly left of its left edge (a closed menu or
 * drawer moved away by a transform or an offset, a bar kept above the page, a skip link), and how far its outer edge is
 * from the page's (`by`, px). Playwright calls such an element visible, because it has a box.
 * Not: a native field, which a page parks there and works through its label; an element in a scroller that is scrolled
 * or can scroll and whose own box is on the page (a slide that was scrolled away comes back); a page that is not read
 * left to right and top to bottom, where the page itself may scroll that way. A box fixed to the screen (position
 * fixed, or inside such a box) does not move when the page scrolls: for it the screen's edges decide (`fixed`). The
 * listing has the same test (snapshotInPage, `offPage`): each function runs serialized on its own.
 */
export function offPageInPage(x) {
    const root = document.documentElement;
    const body = document.body;
    const plain = (e) => { if (!e)
        return true; const c = getComputedStyle(e); return c.direction === 'ltr' && /^horizontal/.test(c.writingMode || 'horizontal-tb'); };
    const flow = plain(root) && plain(body);
    // the body's overflow is the viewport's while the root element has none of its own: the body is no scroller then
    const rc = getComputedStyle(root);
    const bodyScrolls = rc.overflowX !== 'visible' || rc.overflowY !== 'visible';
    const up = (e) => e.parentElement ?? (e.getRootNode().host ?? null);
    // fixed to the screen: along its offset parents, one whose own is none (no style read for the others)
    const pinned = (el) => {
        let e = el;
        while (e && !(e instanceof HTMLElement))
            e = up(e);
        while (e && e !== body && e !== root) {
            const op = e.offsetParent;
            if (!op)
                return getComputedStyle(e).position === 'fixed';
            e = op;
        }
        return false;
    };
    // where the document begins: the top and left of its root boxes (a page that locks its scrolling while a drawer is
    // open fixes its body, moved up by the scroll position: what lies above that position is still the page)
    let origin;
    const one = (el) => {
        // Taken out of the page since it was found (Playwright finds the elements in one evaluation and reads them in the
        // next): it has no box, which would read as "not outside". Undefined: nothing is known of it, it is not on the page.
        if (!el.isConnected)
            return undefined;
        const r = el.getBoundingClientRect();
        if (r.bottom > 0 && r.right > 0)
            return null;
        const fixed = pinned(el);
        if (!origin) {
            const a = root.getBoundingClientRect();
            const b = body ? body.getBoundingClientRect() : a;
            origin = { top: Math.min(a.top, b.top), left: Math.min(a.left, b.left) };
        }
        const dy = fixed ? 0 : -origin.top;
        const dx = fixed ? 0 : -origin.left;
        const above = r.bottom + dy <= 0;
        const left = r.right + dx <= 0;
        if ((!above && !left) || !flow || (!r.width && !r.height) || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
            return null;
        for (let p = up(el); p && p !== root; p = up(p)) {
            if (p === body && !bodyScrolls)
                continue;
            const c = getComputedStyle(p);
            if (c.overflowX === 'visible' && c.overflowY === 'visible')
                continue;
            const b = p.getBoundingClientRect();
            if (b.bottom - origin.top <= 0 || b.right - origin.left <= 0)
                continue; // the box that would show it lies outside as well
            if (p.scrollTop || p.scrollLeft || p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)
                return null;
        }
        const f = fixed ? { fixed: true } : {};
        return above ? { side: 'above', by: Math.round(-(r.top + dy)), ...f } : { side: 'left', by: Math.round(-(r.left + dx)), ...f };
    };
    return (Array.isArray(x) ? x : [x]).map(one);
}
/** A snapshot line without its ref and indentation: what stays the same when a page repeats an element. */
const lineKey = (l) => l.replace(/^\s*(e\d+ )?/, '');
/** The colour of the boxes that cover masked elements in screenshots. Neutral on purpose: Playwright's default (#FF00FF) reads as a styling bug of the page. */
export const MASK_COLOR = '#6b7280';
/** Services that attach to every new session (artifacts, discovery, contracts) register here; keeps this module free of them. */
export const sessionHooks = { created: [] };
export class Session {
    /**
     * The privacy state of this session: its configuration, the secrets bound through {{placeholders}} and the ones learned
     * from the page. One per session (lane or replay run), so two sessions never see or rewrite each other's secrets.
     */
    redactor = sharedRedactor;
    /** the cancellation signal of the tool call running on this session, if any: no new step starts once it is aborted */
    signal;
    /** an operation of a stopped script that had not settled when its call answered: the next call of the lane waits for it (script.ts) */
    unsettled;
    browser;
    context;
    page;
    /** last snapshot lines (for diffs) and ref -> selector hints (for stale refs + recording) */
    lastLines = [];
    /** form test ideas already named with their values in a page line of this session (forms.ts): each is named once */
    ideasSaid = new Set();
    /** the values forms were sent with, by field name (forms.ts sentIdeas) */
    sentWith = new Map();
    /** the values the agent itself wrote into fill and type steps: the only ones a result ever echoes from a form */
    typed = new Set();
    /** data leads said in this session (leads.ts), each once */
    leadsSaid = new Set();
    /** values of the form whose write the site just accepted (leads.ts echoLeads): for the rest of the call only */
    justSaved = [];
    /** values entered and not yet sent and accepted (exec.ts moves them to justSaved) */
    pendingEntries = [];
    /** the same save, everything sent with it, with the address of its form and the document it was sent from (docGen) */
    formSaved;
    /** What was saved in this call, for the leads of the page open now; `form` once the form it was sent from is loaded again. */
    get saves() {
        const f = this.formSaved;
        return { entries: this.justSaved, ...(f && f.gen !== this.docGen && this.page?.url().split('#')[0] === f.url ? { form: f.entries } : {}) };
    }
    forgetSaves() { this.pendingEntries = []; this.justSaved = []; this.formSaved = undefined; }
    /** counts entries saved, so that a result knows a save happened in its batch */
    entriesSaved = 0;
    /** the checks the user asked for, when the agent passed them on (plan.ts) */
    plan;
    /** steps a pause or a failed step left, for act {resume: id} (one batch's, once; any other act or open drops them) */
    /** `before`: the lines and the number of the steps that ran before an ask step that waits for the client to ask (ask.ts) */
    /** `visual`: actions aimed by a point that ran, or may have run: a flow cannot replay them (index.ts flow save) */
    omissions = { questions: 0, failures: 0, visual: 0 };
    /** The lane's one visual frame (visual-frame.ts): the latest screenshot {visual: true}, until anything ends it. */
    visual;
    /** the way to aim at what a canvas draws was said (index.ts): once a session */
    visualTold = false;
    /** the frame that ended last and why, so a step that still names it is told */
    visualGone;
    /** counts the actions of the session (exec.ts): a frame captured before one of them no longer shows the page as it is */
    inputGen = 0;
    /** what a person who watches a headed window is shown of visual targeting (indicator.ts); never drawn otherwise */
    indicator = new Indicator();
    /** A window a person can watch: a headed browser fastqa started itself (not a headless one, not one it attached to). */
    /** The context has no size of its own: its window was maximized and the page follows the window (FASTQA_VIEWPORT=maximized). */
    maximized = false;
    /** The size of the page: the one the context was given, or the window's when the page follows it. */
    async viewSize() {
        const page = this.page;
        if (!page || page.isClosed())
            return undefined;
        return page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => undefined);
    }
    get watched() { return !HEADLESS && !!this.browser && browserKind(this.browser) !== 'cdp' && !knownHeadless(this.browser); }
    held;
    /** whether lastLines was cut at the line limit: what stood past it is not known */
    lastCut = false;
    /** per line of lastLines: listed after the cut, as part of what lies on top (a dialog, a frame over the screen) */
    lastTop = [];
    /** how many of lastLines are the page's own (not its frames'): the lines a later listing's `fate` speaks of */
    lastMain = 0;
    /** The listing the next one is compared with (open, act, snapshot of the page). */
    remember(snap) {
        this.lastLines = snap.items.map((i) => i.line);
        this.lastCut = snap.truncated;
        this.lastTop = snap.items.map((i) => !!i.top);
        this.lastMain = snap.main ?? 0;
    }
    /** When this session opened its first page. Act results say the time since, so a time-boxed test can keep to its budget: the agent has no clock of its own. */
    firstOpenAt;
    hints = new Map();
    /** strict locators for the running batch (act strict:true); falls back to locator.strict from the config */
    strictNow;
    tape = [];
    evidence = { console: [], pageErrors: [], failedRequests: [] };
    inflight = 0;
    pending = new Set();
    refBase = 0;
    log = [];
    /** start of the current act batch / flow run; expect_request and expect_no_errors look from here */
    mark = 0;
    /** the latest interactive action (click, fill, goto, …) that ran: what an action-scoped expect_request judges */
    lastAction;
    device;
    /** prefers-reduced-motion asked for in this session (open motion); kept like device. Unset: the browser default */
    motion;
    /** open cpu: the page's main thread runs this many times slower (Chromium CPU throttling); kept like device. Unset: full speed */
    cpu;
    cpuSessions = new WeakMap();
    /** tells a page the session's CPU rate; the DevTools session stays open, because closing it would end the throttling */
    async throttle(page) {
        let s = this.cpuSessions.get(page);
        if (!s) {
            if (!this.cpu)
                return; // never throttled: nothing to undo
            s = page.context().newCDPSession(page).catch(() => undefined);
            this.cpuSessions.set(page, s);
        }
        await (await s)?.send('Emulation.setCPUThrottlingRate', { rate: this.cpu ?? 1 }).catch(() => { });
    }
    /** the browser context fastqa made has a touch screen (a device such as "iPhone 13") */
    touch = false;
    touchSessions = new WeakMap();
    /**
     * Gives a touch session its touch screen back after a screenshot of more than the screen (the whole page, or an element
     * larger than the screen). For such a capture Chromium lays the page out at the size of the image, and when it puts the
     * screen back it leaves touch emulation off: the page reads no touch points and a fine pointer that hovers, swipes go
     * by mouse, and loading the page again does not bring it back. Chromium has no capture of more than the screen that
     * keeps it, so the page is told again at once, as Playwright told it when the context was made (one touch point); the
     * screen size and scale are not changed. The DevTools session stays open: closing it turns touch emulation off again.
     */
    async keepTouch(page) {
        if (!this.touch)
            return;
        let s = this.touchSessions.get(page);
        if (!s) {
            s = page.context().newCDPSession(page).catch(() => undefined);
            this.touchSessions.set(page, s);
        }
        await (await s)?.send('Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => { });
    }
    /** observation scope of the current browser context; kept after close so evidence stays readable */
    obs;
    cfg;
    /** explicit run option (CLI --mode, flow run mode); overrides the config file */
    mode;
    /** per-run options that services read (CLI --bundle, --baseline) */
    options = {};
    /** the role label the caller gave this run (flow "role", CLI --role); never inferred from credentials */
    role;
    /** expect_permission results of this session, for the permission matrix (bounded) */
    permissions = [];
    notePermission(c) { if (this.permissions.length < 200)
        this.permissions.push(c); }
    /** called when a session ends (context closed), before the observer is replaced */
    onEnd;
    /** origins whose cookie banner was already looked for in this context (see the cookies step) */
    consentAsked = new Set();
    /** folders of files that upload steps made: the page reads a chosen file only when it uses it, so they live as long as the context */
    madeDirs = [];
    async uploadDir() { const d = await madeDir(); this.madeDirs.push(d); return d; }
    /** requests whose response is still arriving (unlike `pending`, which ends at the response headers) */
    loading = new Set();
    lastLoadAt = Date.now();
    /** How long the page has fetched nothing, in ms: 0 while a response is still arriving. */
    quietFor() { return this.loading.size ? 0 : Date.now() - this.lastLoadAt; }
    /** counts main-frame navigations: a ref issued on an older document is stale */
    docGen = 0;
    detachers = [];
    addLog(e) {
        this.log.push({ t: Date.now(), ...e });
        if (this.log.length > 2000) {
            this.log.splice(0, 500);
            this.logDropped += 500;
            this.logStart = this.log[0].t;
        }
    }
    since(t) { return this.log.filter((e) => e.t >= t); }
    /** Starts the browser process only (no context): parallel flow workers share it, each with a context of its own. */
    async startBrowser() { if (!this.browser)
        this.browser = await launch(); }
    /** device: a Playwright device name such as "iPhone 13" or "Pixel 7"; switching device opens a new context. */
    async ensure(fresh = false, device, motion, cpu) {
        if (device !== undefined && device !== (this.device ?? '')) {
            fresh = true;
            this.device = device || undefined;
        }
        const motionChanged = motion !== undefined && motion !== (this.motion ?? 'no-preference');
        if (motion !== undefined)
            this.motion = motion;
        // 0 and 1 are full speed
        const rate = cpu === undefined ? this.cpu : cpu > 1 ? cpu : undefined;
        const cpuChanged = rate !== this.cpu;
        this.cpu = rate;
        if (fresh)
            await this.closeContext();
        if (!this.context) {
            // Validate configuration before any browser work: an invalid policy is an error, never a silent fallback.
            this.cfg = loadConfig(FLOW_DIR(), this.mode);
            this.redactor.configure(this.cfg.privacy);
            for (const [k, v] of Object.entries(env))
                if (k.startsWith('FASTQA_VAR_') && v && this.redactor.isSecretVar(k.slice(11)))
                    this.redactor.addSecret(v, k.slice(11));
            for (const w of this.cfg.warnings)
                console.error(`fastqa: config: ${w}`);
        }
        if (!this.browser)
            this.browser = await launch(await wantsFull(this.device));
        const run = ++this.setUps;
        try {
            return await whileBrowser(this.browser, this.setUp(this.browser, run, motionChanged, cpuChanged));
        }
        catch (e) {
            // given up, or no page came of it: what was made is dropped, so the next open starts anew and the lane is not left half open
            if (e instanceof SetUpEnded || !this.page || this.page.isClosed()) {
                this.setUps++;
                await this.closeContext(SETUP_CLOSE_MS).catch(() => { });
            }
            throw e;
        }
    }
    /** counts the makings of this session's context and page: one that was given up (see whileBrowser) keeps nothing it gets later */
    setUps = 0;
    /** The context and the page of the session, made where there are none (the body of ensure). */
    async setUp(browser, run, motionChanged, cpuChanged) {
        const givenUp = () => new SetUpEnded('the page was no longer being opened when the browser answered');
        if (!this.context) {
            const view = viewportOf(env.FASTQA_VIEWPORT);
            const tls = { ignoreHTTPSErrors: this.cfg.browser.ignoreHTTPSErrors };
            const reuse = !!browser.contexts()[0] && !!env.FASTQA_CDP_URL;
            const profile = !reuse && this.device ? deviceProfile((await playwright()).devices, this.device) : undefined;
            // a window a person watches, with no device to show: the window is maximized and the page takes its size
            const maximized = 'maximized' in view && !reuse && !profile && this.watched;
            if ('maximized' in view && !maximized && !profile && !reuse && !saidNoWindow) {
                saidNoWindow = true;
                console.error(`fastqa: FASTQA_VIEWPORT=maximized is for a headed window (FASTQA_HEADED=true): this session has none and its page is ${DEFAULT_VIEWPORT.width}×${DEFAULT_VIEWPORT.height}`);
            }
            const made = reuse
                ? browser.contexts()[0]
                : await browser.newContext({ ...(profile ?? { viewport: maximized ? null : 'maximized' in view ? DEFAULT_VIEWPORT : view }), ...tls, ...(this.motion ? { reducedMotion: this.motion } : {}) });
            if (run !== this.setUps) {
                if (!reuse)
                    void made.close().catch(() => { });
                throw givenUp();
            }
            this.context = made;
            this.maximized = maximized;
            this.touch = !reuse && !!profile?.hasTouch;
            this.context.setDefaultTimeout(DEFAULT_TIMEOUT);
            // what a clean QA line covers is said once per session: a fresh context or another device does not say it again
            const cleanSaid = !!this.obs?.quality.cleanExplained;
            this.obs = new Observer(this.cfg, this.redactor);
            this.obs.quality.cleanExplained = cleanSaid;
            this.obs.environment.browser = `chromium ${browser.version()}${shellReason(browser) ? ' (headless shell)' : ''}`;
            if (this.device)
                this.obs.environment.device = this.device;
            for (const h of sessionHooks.created)
                h(this);
            this.attachContext(this.context);
            await this.guardOrigins(this.context);
            // how the page probe says that the page read an answer as JSON and failed (see probe.ts): called only then, never
            // per request. Registered before the probe, so the probe finds it in every document.
            await this.context.exposeBinding('__fqNet', (src, d) => {
                try {
                    if (!env.FASTQA_CDP_URL || this.attachedPages.has(src.page))
                        this.obs.onUnparsed(src.page, src.frame, d);
                }
                catch { /* observation never breaks a page call */ }
            }).catch(() => { });
            // the page probe: what an action did that the final snapshot cannot show (see probe.ts)
            await this.context.addInitScript(probeInit).catch(() => { });
        }
        if (!this.page || this.page.isClosed()) {
            const open = this.context.pages()[0];
            const page = open ?? (await this.context.newPage());
            if (run !== this.setUps) {
                if (!open)
                    void page.close().catch(() => { });
                throw givenUp();
            }
            this.page = page;
            // before the page loads anything, so it is laid out once, at the size it keeps
            if (!open && this.maximized)
                await maximizeWindow(this.page);
            this.attachPage(this.page);
            await this.page.evaluate(probeInit).catch(() => { }); // a page that was open before (attached over CDP)
        }
        // a context made before the change keeps its own setting: its open pages are told the new one
        if (motionChanged)
            for (const p of this.context.pages())
                await p.emulateMedia({ reducedMotion: this.motion }).catch(() => { });
        // with "reduce" only: notes matchMedia queries about the setting from the next page load on (see motion.ts)
        if (this.motion === 'reduce')
            await watchMotion(this.context);
        // before the page loads anything, so its own start-up runs at that speed too (new pages and popups: attachPage)
        if (cpuChanged || this.cpu)
            for (const p of this.context.pages())
                await this.throttle(p);
        return this.page;
    }
    /**
     * What the browser did outside the page since the last takeEvents(): native dialogs (handled exactly as Playwright does
     * when nobody listens: beforeunload accepted, the others dismissed), downloads, and file pickers the page opened.
     */
    events = [];
    takeEvents() { return this.events.splice(0); }
    /** set while an upload step answers its own file picker, which is not news */
    uploading = false;
    note(e) { if (this.events.length < 20)
        this.events.push(e); }
    /** The frames whose probe is read: the page and its first-party frames (third-party frames are ads and widgets). */
    probeFrames() {
        const page = this.page;
        if (!page || page.isClosed())
            return [];
        const first = (f) => { try {
            return this.obs?.firstParty.has(new URL(f.url()).origin) ?? false;
        }
        catch {
            return false;
        } };
        return [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame() && !f.isDetached() && first(f)).slice(0, 4)];
    }
    /**
     * FQA-15: the child frames an on-demand page inspection may read: first-party ones (opened or configured origins and
     * their siblings) that are attached, at most `max`. The others are counted, never read: third-party frames are ads,
     * payment and chat widgets, which are not the application under test.
     */
    inspectableFrames(max = 4) {
        const page = this.page;
        if (!page || page.isClosed())
            return { frames: [], thirdParty: 0, over: 0 };
        const children = page.frames().filter((f) => f !== page.mainFrame() && !f.isDetached() && /^https?:/.test(f.url()));
        const first = children.filter((f) => { try {
            return this.obs?.isFirstParty(new URL(f.url()).origin) ?? false;
        }
        catch {
            return false;
        } });
        const label = (f) => f.name() || (() => { try {
            const u = new URL(f.url());
            return u.pathname.length > 1 ? u.pathname : u.host;
        }
        catch {
            return 'frame';
        } })();
        return { frames: first.slice(0, max).map((frame) => ({ frame, label: oneLine(label(frame), 60) })), thirdParty: children.length - first.length, over: Math.max(0, first.length - max) };
    }
    /** What the page probes saw since their previous drain (and starts a new window); undefined when none could be read. */
    async probeDrain() {
        // a page that does not answer (it holds its main thread) gives none: what its probes saw meanwhile is not known
        const page = this.page;
        const all = () => Promise.all(this.probeFrames().map((f) => f.evaluate(() => window.__fqProbe?.drain()).catch(() => undefined)));
        const parts = page ? await pageRead(page, 'what the page reported', all).catch(() => undefined) : await all();
        if (!parts)
            return undefined;
        const data = mergeProbes(parts);
        // the document of the page itself (the main frame comes first): which page a window was read on
        const doc = parts[0]?.doc;
        if (data && typeof doc === 'string')
            data.doc = doc.slice(0, 20);
        if (data)
            try {
                this.noteHinted(data);
            }
            catch {
                delete data.hinted; /* probe data the page tampered with: nothing is said */
            }
        return data;
    }
    /** The document the last drain was read on, and what it described its fields with then (label|text); undefined: not known. */
    hintDoc;
    hintKeys;
    /** pairs that were seen to come (not there at one look, there at the next): one of them on a page that comes back is said again */
    hintCame = new Set();
    /**
     * ProbeData.hinted, as the callers get it: what came on the document that was read, and, at the first drain of a new
     * document of the page itself, the pairs it has that the document before it did not have (`back`). The rest of a first
     * drain is what the document is like, help text included, and is only kept to compare the next document with. Nothing
     * is known, and nothing is said, when the document before was not read or had more pairs than are kept. Frames are
     * not compared: only what comes in them while they stand is said.
     */
    noteHinted(data) {
        const list = Array.isArray(data.hinted) ? data.hinted.filter((h) => h && typeof h.text === 'string' && typeof h.fieldId === 'string') : [];
        const key = (h) => `${typeof h.label === 'string' ? h.label : ''}|${h.text}`;
        const doc = data.doc;
        const keep = list.filter((h) => !h.first);
        if (doc && doc !== this.hintDoc) {
            const before = this.hintKeys;
            const firsts = list.filter((h) => h.first && h.fieldId.startsWith(`${doc}:`));
            if (before && !data.hintedCut)
                for (const h of firsts) {
                    const k = key(h);
                    if (h.label && (!before.has(k) || this.hintCame.has(k)))
                        keep.push({ ...h, back: true });
                }
            this.hintDoc = doc;
            this.hintKeys = data.hintedCut ? undefined : new Set(firsts.map(key));
        }
        else if (data.hintedCut)
            this.hintKeys = undefined;
        if (this.hintCame.size > 300)
            this.hintCame.clear();
        for (const h of keep) {
            const k = key(h);
            this.hintKeys?.add(k);
            if (!h.back)
                this.hintCame.add(k);
        }
        if (keep.length)
            data.hinted = keep;
        else
            delete data.hinted;
    }
    /** A pair of a page that came back was said (facts.ts, tiedOf): it is one that comes and goes, not help text. */
    hintSaid(label, text) { this.hintCame.add(`${label}|${text}`); }
    /**
     * Listeners are bound once per context, at context level, so the first request of a new page or popup is never missed
     * and nothing is registered twice. Each handler feeds the 0.3 buffers (explicit assertions, legacy evidence) and the observer.
     */
    attachContext(ctx) {
        const on = (ev, fn) => { ctx.on(ev, fn); this.detachers.push(() => ctx.off(ev, fn)); };
        const cdp = !!env.FASTQA_CDP_URL;
        const pageOf = (r) => { try {
            return r.frame().page();
        }
        catch {
            return this.page;
        } };
        // Context-level events also carry traffic that page-level listeners (0.3) never saw: requests made by a service
        // worker, and pages fastqa does not drive (other tabs of a browser attached over CDP). Both are ignored.
        const foreign = (r) => {
            try {
                if (r.serviceWorker())
                    return true;
            }
            catch { /* not a worker request */ }
            // In a context fastqa created, every page is one it drives (popups included, even before their 'page' event).
            // Only an attached browser (CDP) has tabs that belong to someone else.
            if (!cdp)
                return false;
            const p = pageOf(r);
            return !!p && !this.attachedPages.has(p);
        };
        const stranger = (p) => cdp && !!p && !this.attachedPages.has(p);
        // a window the page opens (a link with a target, window.open) is the one acted on from then: it is what a person
        // looks at. The window before it stays open, and a window step goes back to it (see windows)
        on('page', (p) => { if (this.page && this.page !== p)
            this.cameFrom.set(p, this.page); this.page = p; this.rawAt = undefined; this.attachPage(p); this.obs.onPage(p, 'page_opened'); });
        on('console', (m) => {
            if (/favicon/.test(m.location()?.url || ''))
                return;
            if (stranger(m.page()))
                return;
            const text = this.redactor.text(m.text().slice(0, 2000));
            if (m.type() === 'error' || m.type() === 'warning')
                push(this.evidence.console, `[${m.type()}] ${text}`);
            if (m.type() === 'error' && !/Failed to load resource/.test(text))
                this.addLog({ kind: 'console', text });
            const p = m.page() ?? this.page;
            if (p)
                this.obs.onConsole(p, m);
        });
        on('weberror', (w) => {
            if (stranger(w.page()))
                return;
            const e = w.error();
            const msg = this.redactor.text(String(e?.message || e).slice(0, 2000));
            push(this.evidence.pageErrors, msg);
            this.addLog({ kind: 'pageerror', text: msg });
            const p = w.page() ?? this.page;
            if (p)
                this.obs.onPageError(p, e);
        });
        // A request counts as in flight until its response headers arrive (bodies the app never reads must not block settle).
        on('request', (r) => {
            if (foreign(r))
                return;
            this.pending.add(r);
            this.inflight = this.pending.size;
            this.startedAt.set(r, Date.now());
            this.starts++;
            try {
                if (r.isNavigationRequest() && !r.frame().parentFrame())
                    this.docMethods.set(r.frame(), r.method());
            }
            catch { /* no frame */ }
            this.loading.add(r);
            this.lastLoadAt = Date.now();
            const p = pageOf(r);
            if (p)
                this.obs.onRequest(p, r);
        });
        on('response', (res) => {
            const r = res.request();
            if (foreign(r))
                return;
            this.pending.delete(r);
            this.inflight = this.pending.size;
            this.wake();
            const p = pageOf(r);
            const rec = p ? this.obs.onResponse(p, res) : undefined;
            const url = rec?.url ?? this.redactor.networkUrl(r.url());
            if (['fetch', 'xhr', 'document'].includes(r.resourceType()))
                this.addLog({ kind: 'http', method: r.method(), url: r.url(), status: res.status(), text: `${res.status()} ${r.method()} ${url}`, rid: rec?.id });
            if (res.status() >= 400 && !/favicon/.test(r.url()))
                push(this.evidence.failedRequests, `${res.status()} ${r.method()} ${url}`);
        });
        on('requestfinished', (r) => { if (foreign(r))
            return; this.pending.delete(r); this.inflight = this.pending.size; this.wake(); this.loading.delete(r); this.lastLoadAt = Date.now(); this.obs.onFinished(r); });
        on('requestfailed', (r) => {
            if (foreign(r))
                return;
            this.pending.delete(r);
            this.inflight = this.pending.size;
            this.wake();
            this.loading.delete(r);
            this.lastLoadAt = Date.now();
            const p = pageOf(r);
            const rec = p ? this.obs.onFailed(p, r) : undefined;
            if (/ERR_ABORTED/.test(r.failure()?.errorText ?? ''))
                return; // aborts are recorded by the observer, not reported as failures
            const url = rec?.url ?? this.redactor.networkUrl(r.url());
            this.addLog({ kind: 'http', method: r.method(), url: r.url(), status: 0, text: `FAILED ${r.method()} ${url}`, rid: rec?.id });
            push(this.evidence.failedRequests, `FAILED ${r.method()} ${url} ${r.failure()?.errorText ?? ''}`);
        });
    }
    /**
     * browser.allowedOrigins is documented as "open / goto only to these origins". The same limit applies to where a click,
     * a redirect or a popup takes a page: the first main-frame navigation to another origin is remembered here and the
     * running step fails (see runBatch). It is checked after the navigation happened: a restriction, not a network sandbox.
     */
    /** FQA-07: how the next native dialog is handled, armed by a "dialog" step; checked after the step that follows it */
    dialogArm;
    armDialog(a) { this.dialogArm = { ...a, consumed: false, steps: 0 }; }
    leftTo;
    /** the navigation to another origin was stopped before its document request was sent (see guardOrigins) */
    leftBlocked = false;
    takeLeftOrigin() {
        const u = this.leftTo;
        const blocked = this.leftBlocked;
        this.leftTo = undefined;
        this.leftBlocked = false;
        return u ? { url: u, blocked } : undefined;
    }
    /**
     * FQA-01: with browser.allowedOrigins set, a document navigation (top level or a popup) to another origin is aborted
     * before its request leaves the browser, and remembered so the step fails as before. Only requests to origins outside
     * the list reach the handler (the route's URL predicate), and only document navigations are stopped: images, scripts
     * and API calls of third parties still load. Without allowedOrigins no route is installed (routing turns off the HTTP
     * cache, so it is never paid for when unused). Frames, workers and fetch() are not covered: still not a network sandbox.
     */
    async guardOrigins(ctx) {
        const allowed = this.cfg?.browser.allowedOrigins ?? [];
        if (!allowed.length)
            return;
        await ctx.route((u) => /^https?:$/.test(u.protocol) && !allowed.includes(u.origin), async (route) => {
            const r = route.request();
            let top = false;
            try {
                top = r.isNavigationRequest() && r.resourceType() === 'document' && r.frame() === r.frame().page()?.mainFrame();
            }
            catch {
                top = r.isNavigationRequest();
            }
            if (!top)
                return route.fallback();
            if (!this.leftTo) {
                this.leftTo = this.redactor.pageUrl(r.url());
                this.leftBlocked = true;
            }
            return route.abort('blockedbyclient');
        }).catch(() => { });
    }
    checkOrigin(url) {
        const allowed = this.cfg?.browser.allowedOrigins ?? [];
        if (!allowed.length || this.leftTo || !/^https?:/i.test(url))
            return; // about:blank, data:, chrome-error: are not origins
        let o = '';
        try {
            o = new URL(url).origin;
        }
        catch {
            return;
        }
        if (!allowed.includes(o))
            this.leftTo = this.redactor.pageUrl(url);
    }
    // ---- windows: a session can hold several (a link that opens a tab, a popup window the page opens). One is acted on.
    winNo = new WeakMap();
    winSeq = 0;
    /** how to change window was said in this session (said once, and again with a target that was not found) */
    windowsTold = false;
    /** The open windows of the session (tabs and popup windows alike), in the order they opened. A window keeps its number. */
    windows() {
        const open = (this.context?.pages() ?? []).filter((p) => !p.isClosed() && this.winNo.has(p));
        return open.map((p) => ({ n: this.winNo.get(p), page: p, here: p === this.page })).sort((a, b) => a.n - b.n);
    }
    /** The number of a window, for a line that names it; 0 for a page that is none of the session's. */
    windowNo(page) { return (page && this.winNo.get(page)) || 0; }
    /** A window's address as a line names it: its path on the site of the window acted on, its full address elsewhere. */
    windowUrl(page) {
        const u = this.redactor.pageUrl(page.url());
        try {
            const x = new URL(u);
            const here = this.page && !this.page.isClosed() ? new URL(this.page.url()).origin : '';
            return x.origin === here ? (x.pathname + x.search) || '/' : u;
        }
        catch {
            return u || 'about:blank';
        }
    }
    windowName(page) { return `${this.windowNo(page)} ${this.windowUrl(page)}`; }
    /**
     * "windows: 1 /orders · 2 /help (acted on)" while more than one window is open, '' otherwise: which window a result
     * speaks of, and that the others are still there. How to change window is said once per session (`how` asks again).
     */
    windowsLine(how = false) {
        const w = this.windows();
        if (w.length < 2)
            return '';
        const tell = how || !this.windowsTold;
        this.windowsTold = true;
        const shown = w.slice(0, 8).map((x) => `${this.windowName(x.page)}${x.here ? ' (acted on)' : ''}`).join(' · ');
        return `windows: ${shown}${w.length > 8 ? ` · +${w.length - 8} more` : ''}${tell ? ' — {do: "window", target: "<number, or part of its address or title>"} acts in another; value "close" closes it' : ''}`;
    }
    /**
     * The other open windows that show a text a step did not find in this one (as a text, a label, a placeholder, a title
     * or the name of a button or link): for the hint under a failed step, so the next call names the window instead of
     * looking for it. Read only, no waiting, four windows at most; a window that cannot be read is left out.
     */
    async windowsShowing(text) {
        const out = [];
        for (const w of this.windows().filter((x) => !x.here).slice(0, 4)) {
            const p = w.page;
            const loc = p.getByText(text).or(p.getByLabel(text)).or(p.getByPlaceholder(text)).or(p.getByTitle(text)).or(p.getByRole('button', { name: text })).or(p.getByRole('link', { name: text })).first();
            if (await loc.isVisible().catch(() => false))
                out.push(this.windowName(p));
        }
        return out;
    }
    /**
     * The window a `window` step means: its number, or the only open one whose address or title holds the text (any case).
     * Never a guess: no match and several matches are refused with the open windows.
     */
    async findWindow(target) {
        const all = this.windows();
        const t = target.trim();
        const open = () => all.map((x) => this.windowName(x.page)).join(' · ');
        if (/^\d+$/.test(t)) {
            const hit = all.find((x) => x.n === Number(t));
            if (!hit)
                throw new Error(`no window ${t} is open. Open: ${open()}`);
            return hit;
        }
        const low = t.toLowerCase();
        // a window that does not answer (a script holds it) is matched by its address only, after the wait of a step
        const titles = await Promise.all(all.map((x) => pageRead(x.page, 'the title of a window', () => x.page.title()).catch(() => '')));
        const hits = all.filter((x, i) => x.page.url().toLowerCase().includes(low) || titles[i].toLowerCase().includes(low));
        if (hits.length === 1)
            return hits[0];
        throw new Error(hits.length ? `${hits.length} open windows match ${JSON.stringify(t)} (${hits.map((x) => this.windowName(x.page)).join(' · ')}): give the number` : `no open window matches ${JSON.stringify(t)} by address or title. Open: ${open()}`);
    }
    /**
     * Acts on another window from now on. Refs belong to the window they were listed in: those given before are stale
     * (docGen), and the next result lists this window. A headed browser shows it in front, as a person switching does.
     */
    async useWindow(page) {
        if (page === this.page)
            return;
        if (this.page)
            this.cameFrom.set(page, this.page);
        this.page = page;
        this.docGen++;
        this.rawAt = undefined;
        await page.bringToFront().catch(() => { });
    }
    /** per window: the one that was acted on when it took over (it opened, or a window step chose it) */
    cameFrom = new WeakMap();
    /** The window acted on is closed: the one acted on before it takes over, else the window opened last. */
    leaveClosed() {
        const was = this.page;
        if (!was || !was.isClosed())
            return;
        const open = this.windows();
        if (!open.length)
            return;
        const back = this.cameFrom.get(was);
        this.page = back && !back.isClosed() && this.winNo.has(back) ? back : open[open.length - 1].page;
        this.docGen++;
        this.rawAt = undefined;
    }
    /** The last listing of the page found a raw document (snapshot.ts `raw`): it stays one until the window goes elsewhere. */
    rawAt;
    /** the raw document whose first words a listing has given (index.ts placeLines): they are said once */
    rawTold;
    /** The type of the raw document the window shows ("application/json"), when the last listing found one; else undefined. */
    rawNow() {
        const r = this.rawAt;
        return r && r.page === this.page && r.gen === this.docGen ? r.type : undefined;
    }
    attachedPages = new WeakSet();
    attachPage(page) {
        if (this.attachedPages.has(page))
            return;
        this.attachedPages.add(page);
        this.winNo.set(page, ++this.winSeq);
        if (this.cpu)
            void this.throttle(page); // a popup runs on the same slow CPU
        const nav = (f) => { if (f === page.mainFrame()) {
            this.docGen++;
            this.checkOrigin(f.url());
        } this.obs.onNavigated(page, f); };
        const closed = () => {
            this.obs.onPage(page, 'page_closed');
            // its open requests will never finish: stop waiting for them
            for (const r of [...this.pending]) {
                try {
                    if (r.frame().page() === page)
                        this.pending.delete(r);
                }
                catch { /* no frame: leave it */ }
            }
            for (const r of [...this.loading]) {
                try {
                    if (r.frame().page() === page)
                        this.loading.delete(r);
                }
                catch { /* no frame: leave it */ }
            }
            this.inflight = this.pending.size;
            // a window that closes hands control back to the one that was acted on before it, when that is still open
            this.leaveClosed();
        };
        // Native dialogs: recorded for the step's facts and handled exactly as Playwright does when nobody listens:
        // beforeunload is accepted (leaving goes ahead), alert / confirm / prompt are dismissed. Behaviour is unchanged.
        const dialog = (d) => {
            const beforeunload = d.type() === 'beforeunload';
            const text = this.redactor.text(d.message().replace(/\s+/g, ' ').trim().slice(0, 80));
            const arm = this.dialogArm;
            if (arm && !arm.consumed && !beforeunload) {
                arm.consumed = true;
                if (arm.expect && !d.message().includes(arm.expect)) {
                    arm.mismatch = text;
                    this.note({ kind: 'dialog', type: d.type(), text, handled: 'unexpected' });
                    d.dismiss().catch(() => { });
                    return;
                }
                // the prompt text is never written to the evidence
                this.note({ kind: 'dialog', type: d.type(), text, handled: arm.action === 'accept' ? 'accepted' : 'dismissed' });
                (arm.action === 'accept' ? d.accept(arm.promptText) : d.dismiss()).catch(() => { });
                return;
            }
            this.note({ kind: 'dialog', type: d.type(), text });
            (beforeunload ? d.accept() : d.dismiss()).catch(() => { });
        };
        const download = (d) => this.note({ kind: 'download', text: this.redactor.text(d.suggestedFilename().slice(0, 80)) });
        // Listening also keeps a headed browser from opening the native picker, which would block the run.
        const picker = () => { if (!this.uploading)
            this.note({ kind: 'picker', text: '' }); };
        page.on('framenavigated', nav);
        page.on('close', closed);
        page.on('dialog', dialog);
        page.on('download', download);
        page.on('filechooser', picker);
        this.detachers.push(() => { page.off('framenavigated', nav); page.off('close', closed); page.off('dialog', dialog); page.off('download', download); page.off('filechooser', picker); });
    }
    /** maxMs: longest to wait for the context to close (only `close` sets it: the browser is closed right after anyway). */
    async closeContext(maxMs) {
        for (const d of this.detachers.splice(0))
            try {
                d();
            }
            catch { /* context already gone */ }
        this.attachedPages = new WeakSet(); // a context that stays open (CDP) must get its page listeners again next time
        this.winNo = new WeakMap();
        this.winSeq = 0;
        this.windowsTold = false;
        this.rawAt = undefined;
        // a frame goes with its session: its image, the timer that would have ended it and what follows the page for it
        // are not kept past the close (the page of an attached browser stays open: the watch is ended in it)
        this.visual?.release?.();
        this.visual = undefined;
        this.visualGone = undefined;
        this.visualTold = false;
        if (this.obs && !this.obs.disposed) {
            this.obs.dispose();
            try {
                await this.onEnd?.(this.obs);
            }
            catch (e) {
                console.error(`fastqa: could not finalize session ${this.obs.sessionId}: ${String(e).split('\n')[0]}`);
            }
        }
        if (this.context && !env.FASTQA_CDP_URL) {
            const closing = this.context.close().catch(() => { });
            await (maxMs === undefined ? closing : within(closing, maxMs));
        }
        this.context = undefined;
        this.page = undefined;
        this.inflight = 0;
        this.pending.clear();
        this.loading.clear();
        this.held = undefined;
        this.lastLines = [];
        this.lastCut = false;
        this.lastTop = [];
        this.lastMain = 0;
        this.hints.clear();
        this.consentAsked.clear();
        this.events = [];
        this.leftTo = undefined;
        this.dialogArm = undefined; // an armed prompt answer lives no longer than its context
        await removeMadeDirs(this.madeDirs.splice(0));
    }
    /**
     * Closes the browser and answers when it is gone: 'closed', or 'pending' if it had not exited when the time was up.
     *
     * Playwright's browser.close() resolves only after it has also deleted the browser's temporary profile folder. On Windows
     * that takes as long as another program (antivirus, indexer) holds a file in the folder, long after the browser itself has
     * exited, so waiting for it made the close call hang until clients gave up on it. Here the whole close is awaited as before,
     * but once the browser process has exited the cleanup gets only `graceMs` more, and nothing is waited for longer than
     * `maxMs` in total. Whatever is left keeps running in the background; the next open starts a new browser.
     */
    async close(o = {}) {
        const maxMs = o.maxMs ?? CLOSE_MAX_MS;
        const end = Date.now() + maxMs;
        this.firstOpenAt = undefined;
        this.forgetShown();
        await this.closeContext(Math.min(maxMs, CLOSE_MAX_MS) / 2);
        const b = this.browser;
        this.browser = undefined;
        return closeBrowser(b, { maxMs: end - Date.now(), graceMs: o.graceMs });
    }
    /** the method of the request that loaded each page's document (a goto does not reload a page a form submission made) */
    docMethods = new WeakMap();
    docMethod(page) { return this.docMethods.get(page.mainFrame()); }
    /** when each request started: whether it can be the effect of the action being settled */
    startedAt = new WeakMap();
    /** settle() waits on this: woken as soon as a response arrives, instead of polling */
    waker;
    wake() { const w = this.waker; this.waker = undefined; w?.(); }
    /** a request that started at or after `since` and has no response headers yet */
    inflightSince(since) {
        for (const r of this.pending)
            if ((this.startedAt.get(r) ?? 0) >= since)
                return true;
        return false;
    }
    /**
     * Wait until the requests of the action have their responses and the DOM is quiet. Bounded so it never costs more than
     * ~maxMs. FQA-20: with `since` (when the action started), only requests that started since then hold it up: one that was
     * already running (a long poll, a stream, a slow call of an earlier action) cannot be this action's effect. It is still
     * observed and judged; it only no longer spends every action's settle budget.
     */
    async settle(maxMs = 2000, since) {
        const page = this.page;
        // a page that has not answered an earlier read or input is not waited for again: it would only use up the wait
        if (unansweredRead(page))
            return;
        const start = Date.now();
        await page.waitForLoadState('domcontentloaded', { timeout: maxMs }).catch(() => { });
        const busy = () => (since === undefined ? this.inflight > 0 : this.inflightSince(since));
        for (;;) {
            while (busy() && Date.now() - start < maxMs) {
                await new Promise((r) => { this.waker = r; setTimeout(r, Math.min(25, Math.max(1, maxMs - (Date.now() - start)))); });
            }
            // a request the page starts while its DOM settles (one sent from the handler of the previous response) belongs
            // to the action too: wait for it as well, within the same bound
            const before = this.starts;
            const left = Math.max(50, maxMs - (Date.now() - start));
            // ago: how long since the action started. On a page with known steady movers the wait leaves their changes out
            // and ends early only after another change since then (see domSettleInPage)
            // keep: with reduced motion asked for, the page remembers the steady elements of this wait for one later look (motion.ts)
            // a page that holds its main thread answers this only when it is free again: given up the step's wait after its
            // own bound, and then the settle ends (the caller sees the page as not answering: unansweredRead)
            let held = false;
            const dom = await pageRead(page, 'the page after the step', () => page.evaluate(domSettleInPage, { quietMs: 80, maxMs: left, ago: since === undefined ? 0 : Date.now() - since, keep: this.motion === 'reduce' }), left + DEFAULT_TIMEOUT)
                .catch((e) => { held = e instanceof PageNotAnswering; return undefined; });
            this.settled = dom && { url: page.url(), dom, page, gen: this.docGen };
            if (dom)
                this.noteBusy(page.url(), dom);
            if (held || this.starts === before || !busy() || Date.now() - start >= maxMs)
                break;
        }
    }
    /** requests started in this context so far (settle: did a new one start while the DOM settled?) */
    starts = 0;
    settled;
    /** The latest DOM settle of the page as it is now: quiet or not, and who kept changing. Unset once the page navigated or closed. */
    get lastSettle() {
        const s = this.settled;
        return s && s.page === this.page && s.gen === this.docGen ? { url: s.url, dom: s.dom } : undefined;
    }
    /** a settle that never paused, for the result being built (see takeBusy) */
    busyNow;
    /** what was said busy in this browser session: the page (URL without hash) with each element named, kept apart by a space */
    busySaid = new Set();
    busySaidIn;
    /** which of the two cost sentences of the busy line this session has given in full: true = left out of waits, false = holds every wait */
    busyExplained = new Set();
    /**
     * A page a script keeps changing (an animation that sets a style on every frame) never pauses, so a wait on it runs
     * to its cap until the mover is known and left out (see domSettleInPage); on a slow phone that work also runs during
     * every scroll and transition. Only a wait of a second or more that never paused: a page that is still rendering
     * pauses, and a short window proves nothing.
     */
    noteBusy(url, d) {
        if (!d.quiet && d.ms >= 1000)
            this.busyNow = { url, d };
    }
    /**
     * "\n↳ busy page: …" after a settle that never paused; '' otherwise. Always clears it. Said once per situation in a
     * browser session: the page and who keeps changing. An app that shows every view under one URL has a different
     * situation in each view, so the URL alone is not the key; the same elements in a later wait are not news.
     */
    takeBusy() {
        const b = this.busyNow;
        this.busyNow = undefined;
        if (this.busySaidIn !== this.context) {
            this.busySaid.clear();
            this.busySaidIn = this.context;
        }
        const at = b?.url.split('#')[0];
        if (!b || !at || !this.page || this.page.isClosed() || this.page.url().split('#')[0] !== at)
            return '';
        const d = b.d;
        const name = (m) => `${m.what.join(', ')} of ${m.el}`;
        // who: the steady elements, or the kind most of the changed ones are, or nobody that can be named
        const who = d.top?.length ? d.top.map(name) : [d.most ? name(d.most) : ''];
        const lead = who.findIndex((w) => !this.busySaid.has(`${at} ${w}`));
        if (lead < 0)
            return '';
        if (this.busySaid.size >= 500)
            this.busySaid.clear();
        for (const w of who)
            this.busySaid.add(`${at} ${w}`);
        const top = d.top?.[lead];
        const more = (d.movers ?? 1) - 1;
        const n = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
        const what = top
            ? `a script keeps changing ${who[lead]} (${top.n}×)${more > 0 ? ` and ${n(more, 'more element')}` : ''}`
            : `${n(d.els ?? 0, 'element')} changed ${n(d.changes ?? 0, 'time')} in all${d.most ? ` (${d.most.els < (d.els ?? 0) ? 'mostly ' : ''}${who[0]})` : ''}`;
        // steady attributes only (an animation): later waits leave them out. Text or content that keeps changing still holds every wait
        const left = !!d.apart && d.apart === d.movers;
        // what it costs is explained once for each of the two cases; an app with a mover in every view gets the line many
        // times, and from the second time on it only says which case this is
        const first = !this.busyExplained.has(left);
        this.busyExplained.add(left);
        const cost = left
            ? (first ? 'Once they have gone on for a second with no action, waits here leave these changes out and last the full settle only when nothing else changes;' : 'Waits leave these changes out, as before')
            : (first ? 'Every action here waits the full settle, and' : 'Every action here waits the full settle');
        return `\n↳ busy page: the page changed for ${d.ms}ms without an 80 ms pause: ${what}. ${cost}${first ? ' on a slow device this work competes with scrolling and transitions' : ''}`;
    }
    /**
     * The page as a listing. `o.screen` (the automatic listing of open and act): on a page that the cut shortens, also the
     * lines on the screen now (`screen`), with the frames on the screen; a page that fits is listed as without it.
     * `o.over`: the screen part is read for a page of more lines than this, and holds at most this many (`items` is still
     * the page up to `max`, which a diff is made from).
     */
    snapshot(mode = 'interactive', root, max = Number(env.FASTQA_MAX_LINES || 250), o = {}) {
        // bounded by the wait of a step: a page that holds its main thread answers no part of the listing until it is
        // free, and the listing is then given up (PageNotAnswering). Its late answer changes nothing of this session
        const page = this.page;
        const live = { on: true };
        return pageRead(page, 'the page', () => this.snapshotRead(page, live, mode, root, max, o)).catch((e) => { live.on = false; throw e; });
    }
    async snapshotRead(page, live, mode, root, max, o) {
        // what lies on top of a long page (an open dialog, a frame over the middle of the screen) is listed after the cut too
        let extra = root ? 0 : ON_TOP_LINES;
        let res;
        for (let i = 0; i < 3 && !res; i++) {
            try {
                res = await page.evaluate(snapshotInPage, { mode, root, max, base: this.refBase, extra, ...(o.whole ? { whole: WHOLE_BYTES } : {}), ...(o.mark && !root ? { mark: true } : {}), ...(o.screen && !root ? { screen: true, ...(o.over && o.over < max ? { screenOver: o.over } : {}) } : {}) });
            }
            catch (e) {
                if (!/context was destroyed|navigat/i.test(String(e)))
                    throw e;
                await page.waitForLoadState('domcontentloaded').catch(() => { });
            }
        }
        if (!res)
            throw new Error('Page kept navigating; could not take a snapshot');
        if (res.rootProblem)
            return { items: [], truncated: false, url: res.url, title: res.title, page: res.page, texts: [], rootProblem: res.rootProblem };
        // a raw document (the answer of a data address shown as text): remembered, so that steps on it do not wait for
        // controls that a document without scripts will never get
        const rawType = res.page.raw?.type;
        if (!live.on)
            throw new Error('given up');
        if (!root)
            this.rawAt = rawType ? { page, gen: this.docGen, type: rawType } : undefined;
        this.refBase = Math.max(this.refBase, res.maxRef);
        const items = [...res.items];
        const texts = [...res.texts];
        // How often a text stands is counted over the page and its frames together: a row that stands twice in a frame,
        // or once in the page and once in a frame, is not one. `framesCut`: the text of a frame could not be read (the
        // listing was cut before it, or it went away meanwhile), so the counts are not those of everything that is shown.
        // whole text (a full snapshot asked for): one budget for the page and its frames, each frame given what is left
        let wholeLeft = res.wholeLeft ?? 0;
        let wholeCut = !!res.wholeCut;
        // also with nothing left: a frame line the cut shortens then says so through wholeCut
        const whole = () => o.whole === true;
        const takeWhole = (r) => { if (r.wholeLeft !== undefined)
            wholeLeft = r.wholeLeft; if (r.wholeCut)
            wholeCut = true; };
        const counts = new Map(res.repeats ?? []);
        let framesCut = false;
        let textsCut = !!res.textsCut;
        const sayFrame = (r) => {
            const own = r.repeats?.length ? new Map(r.repeats) : undefined;
            for (const t of r.texts) {
                const n = own?.get(t) ?? 1;
                if (texts.includes(t)) {
                    if (counts.has(t) || counts.size < 100)
                        counts.set(t, (counts.get(t) ?? 1) + n);
                }
                else if (texts.length < 400) {
                    texts.push(t);
                    if (n > 1 && counts.size < 100)
                        counts.set(t, n);
                }
                else
                    textsCut = true;
            }
        };
        let truncated = res.truncated;
        const top = res.onTop ? ['dialog'] : [];
        extra -= res.onTop ?? 0;
        const screen = res.screen ? { ...res.screen, items: [...res.screen.items], frames: 0, cutFrames: 0, top: res.screen.top ? ['dialog'] : [] } : undefined;
        // the lines a frame on top may still take in a screen's listing that has no room left (a dialog on top took some)
        let screenExtra = ON_TOP_LINES - (res.screen?.top ?? 0);
        const cap = o.over && o.over < max ? o.over : max;
        // iframes (same- and cross-origin): each visible frame gets its own indented block
        if (!root) {
            /** the frame over the middle of the screen, looked up once the listing is cut (undefined: none) */
            let onTop = null;
            // top: a frame listed after the cut, as what lies on top: compared with the previous listing as itself (Session.diff)
            const block = (into, fr, r, top = false, seen) => {
                const indent = '  '.repeat(fr.chain.length);
                const t = top ? { top: true } : seen !== undefined ? { seen } : {};
                into.push({ line: `${'  '.repeat(fr.chain.length - 1)}frame ${JSON.stringify(fr.label)} [${fr.chain[fr.chain.length - 1]}]`, ...t });
                for (const it of r.items)
                    into.push({ ...it, line: indent + it.line, frame: fr.chain, ...t });
            };
            const view = screen ? await this.viewSize() : undefined;
            for (const fr of await this.listFrames({ box: !!screen })) {
                // the screen's listing: a frame on the screen, while there is room; one outside it is counted
                let mine = -1;
                let onScreen = false;
                if (screen) {
                    onScreen = this.boxOnScreen(fr.box, view);
                    if (onScreen)
                        mine = cap - screen.items.length - 1;
                    else
                        screen.frames++;
                }
                let budget = max - items.length;
                const over = budget <= 0;
                let listed = true;
                if (over) {
                    truncated = true;
                    if (extra < 2) {
                        framesCut = true;
                        if (!screen)
                            break;
                        listed = false;
                    }
                    else {
                        if (onTop === null)
                            onTop = await this.frameOnTop();
                        if (!onTop || fr.chain[0] !== onTop) {
                            framesCut = true;
                            if (!screen)
                                continue;
                            listed = false;
                        }
                        budget = extra - 1; // its own frame line is one of them
                    }
                }
                try {
                    let got;
                    if (listed) {
                        const r = await fr.frame.evaluate(snapshotInPage, { mode, max: budget, base: this.refBase, ...(whole() ? { whole: wholeLeft } : {}) });
                        takeWhole(r);
                        got = r;
                        this.refBase = Math.max(this.refBase, r.maxRef);
                        // after a cut listing a frame's lines are new when its element was not in the page then (a payment form that
                        // came in), and came back within the cut when it was. One evaluation, only then.
                        block(items, fr, r, over, o.mark && this.lastCut && !over && fr.chain.length === 1 ? await this.frameWas(fr.frame) : undefined);
                        sayFrame(r);
                        truncated ||= r.truncated;
                        if (over) {
                            extra -= 1 + r.items.length;
                            if (!top.includes('frame'))
                                top.push('frame');
                        }
                        if (screen && mine >= 0 && mine === budget) {
                            block(screen.items, fr, r, over);
                            onScreen = false;
                        }
                    }
                    if (screen && onScreen && mine > 0) {
                        const r = await fr.frame.evaluate(snapshotInPage, { mode, max: mine, base: this.refBase });
                        this.refBase = Math.max(this.refBase, r.maxRef);
                        block(screen.items, fr, r);
                    }
                    else if (screen && onScreen) {
                        // no room left in the screen's listing (a screen that alone holds more lines): the frame that lies over its
                        // middle (a consent form) is still listed after the cut, as a dialog on top is; another frame is counted
                        if (onTop === null)
                            onTop = await this.frameOnTop();
                        if (screenExtra >= 2 && onTop && fr.chain[0] === onTop) {
                            const r = got && over ? got : await fr.frame.evaluate(snapshotInPage, { mode, max: screenExtra - 1, base: this.refBase });
                            this.refBase = Math.max(this.refBase, r.maxRef);
                            block(screen.items, fr, r, true);
                            screenExtra -= 1 + r.items.length;
                            if (!screen.top.includes('frame'))
                                screen.top.push('frame');
                        }
                        else
                            screen.cutFrames++;
                    }
                }
                catch {
                    framesCut = true; /* frame navigated or detached mid-snapshot */
                }
            }
        }
        else if (await page.evaluate((r) => { try {
            const el = document.querySelector(r);
            return !!el && (el.tagName === 'IFRAME' || !!el.querySelector('iframe'));
        }
        catch {
            return false;
        } }, root).catch(() => false)) {
            // a root that is a frame or holds one (a consent form in a frame, in a box of the page): the frame's lines, as the
            // listing of the whole page gives them. One look, and the frames only when the root holds one
            const inRoot = new Map();
            for (const fr of await this.listFrames()) {
                let yes = inRoot.get(fr.chain[0]);
                if (yes === undefined) {
                    yes = await page.evaluate(({ r, sel }) => { try {
                        const box = document.querySelector(r);
                        const f = document.querySelector(sel);
                        return !!box && !!f && (box === f || box.contains(f));
                    }
                    catch {
                        return false;
                    } }, { r: root, sel: fr.chain[0] }).catch(() => false);
                    inRoot.set(fr.chain[0], yes);
                }
                if (!yes)
                    continue;
                const budget = max - items.length - 1;
                if (budget <= 0) {
                    truncated = true;
                    break;
                }
                try {
                    const r = await fr.frame.evaluate(snapshotInPage, { mode, max: budget, base: this.refBase, ...(whole() ? { whole: wholeLeft } : {}) });
                    takeWhole(r);
                    this.refBase = Math.max(this.refBase, r.maxRef);
                    const indent = '  '.repeat(fr.chain.length);
                    items.push({ line: `${'  '.repeat(fr.chain.length - 1)}frame ${JSON.stringify(fr.label)} [${fr.chain[fr.chain.length - 1]}]` });
                    for (const it of r.items)
                        items.push({ ...it, line: indent + it.line, frame: fr.chain });
                    sayFrame(r);
                    truncated ||= r.truncated;
                }
                catch {
                    framesCut = true; /* frame navigated or detached mid-snapshot */
                }
            }
        }
        // a control without a role of its own has no role a replay could check it by: its identity is not recorded
        if (!live.on)
            throw new Error('given up');
        for (const it of [...items, ...(screen?.items ?? [])])
            if (it.ref && it.hint)
                this.hints.set(it.ref, { hint: it.hint, code: it.code, frame: it.frame, gen: this.docGen, id: it.plain ? undefined : identityOf(it.line), ...(it.dup ? { dup: it.dup } : {}) });
        return { items, truncated, url: res.url, title: res.title, page: res.page, texts, repeats: counts.size ? [...counts] : undefined, order: res.order, framesCut, textsCut, top, screen, pics: res.pics, fate: res.fate, main: res.items.length, rootProblem: undefined, wholeCut: wholeCut || undefined };
    }
    /** Whether a frame's element was in the page at the previous marked listing (1) or not (0); undefined: not known. */
    async frameWas(frame) {
        const el = await frame.frameElement().catch(() => undefined);
        if (!el)
            return undefined;
        try {
            const had = await el.evaluate((e) => { const s = window.__fq?.framesBefore; return s ? s.has(e) : undefined; });
            return had === undefined ? undefined : had ? 1 : 0;
        }
        catch {
            return undefined;
        }
        finally {
            await el.dispose().catch(() => { });
        }
    }
    /** Whether a frame's element lies on the screen, at least in part (its box as listFrames read it). */
    boxOnScreen(b, v) {
        return !!b && !!v && b.x + b.width > 0 && b.y + b.height > 0 && b.x < v.width && b.y < v.height;
    }
    /**
     * snapshot {seek}: only the lines whose text matches, over the whole page and its frames (or within root), as full
     * mode would list them: at most `max` lines, every line counted. Lines are given refs and hints as a listing gives them.
     */
    seek(seek, root, max = SEEK_LINES) {
        // bounded as a listing is (see snapshot)
        const pattern = seekPattern(seek);
        const page = this.page;
        const live = { on: true };
        return pageRead(page, 'the page', () => this.seekRead(page, live, pattern, root, max)).catch((e) => { live.on = false; throw e; });
    }
    async seekRead(page, live, pattern, root, max) {
        let res;
        for (let i = 0; i < 3 && !res; i++) {
            try {
                res = await page.evaluate(snapshotInPage, { mode: 'full', root, max, base: this.refBase, seek: pattern });
            }
            catch (e) {
                if (!/context was destroyed|navigat/i.test(String(e)))
                    throw e;
                await page.waitForLoadState('domcontentloaded').catch(() => { });
            }
        }
        if (!res)
            throw new Error('Page kept navigating; could not take a snapshot');
        if (res.rootProblem)
            return { items: [], searched: 0, matched: 0, given: 0, rootProblem: res.rootProblem };
        this.refBase = Math.max(this.refBase, res.maxRef);
        const items = [...res.items];
        let searched = res.seek?.searched ?? 0;
        let matched = res.seek?.matched ?? 0;
        let given = items.length;
        if (!root) {
            for (const fr of await this.listFrames()) {
                try {
                    const r = await fr.frame.evaluate(snapshotInPage, { mode: 'full', max: Math.max(0, max - given), base: this.refBase, seek: pattern });
                    this.refBase = Math.max(this.refBase, r.maxRef);
                    searched += r.seek?.searched ?? 0;
                    matched += r.seek?.matched ?? 0;
                    given += r.items.length;
                    if (!r.items.length)
                        continue;
                    items.push({ line: `${'  '.repeat(fr.chain.length - 1)}frame ${JSON.stringify(fr.label)} [${fr.chain[fr.chain.length - 1]}]` });
                    for (const it of r.items)
                        items.push({ ...it, line: '  '.repeat(fr.chain.length) + it.line, frame: fr.chain });
                }
                catch { /* frame navigated or detached mid-snapshot */ }
            }
        }
        if (!live.on)
            throw new Error('given up');
        for (const it of items)
            if (it.ref && it.hint)
                this.hints.set(it.ref, { hint: it.hint, code: it.code, frame: it.frame, gen: this.docGen, id: it.plain ? undefined : identityOf(it.line) });
        return { items, searched, matched, given, rootProblem: undefined };
    }
    /** The large pictures on the screen at the latest listing of a page, to tell after an action that one shows something else. */
    lastPics;
    /**
     * "\n↳ picture now: "B" (was "A")" when, on the same page (same document), a large picture on the screen shows
     * something else than at the previous listing: the picture now at the place of one before, by alt text, or by file
     * name when the alt texts say nothing apart. At most two, on one line. `say`: false for a page's first listing (open,
     * snapshot), which only remembers what is there. Always remembers the pictures given.
     */
    pictureLine(url, pics, say) {
        if (!pics)
            return '';
        const page = url.split('#')[0];
        const before = this.lastPics;
        this.lastPics = { url: page, gen: this.docGen, pics };
        if (!say || !before || before.url !== page || before.gen !== this.docGen)
            return '';
        const area = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        const said = [];
        for (const now of pics) {
            if (said.length >= 2)
                break;
            let was;
            let best = 0;
            for (const b of before.pics) {
                const a = area(now, b);
                const share = a / (now.w * now.h + b.w * b.h - a);
                if (share > best) {
                    best = share;
                    was = b;
                }
            }
            if (!was || best < 0.5 || (was.src === now.src && was.alt === now.alt))
                continue;
            // the alt texts when they tell the two apart, else the file names
            const [n, w] = now.alt && now.alt !== was.alt ? [now.alt, was.alt || was.file] : [now.file, was.file];
            if (!n || !w || n === w)
                continue;
            said.push(`${JSON.stringify(n)} (was ${JSON.stringify(w)})`);
        }
        return said.length ? `\n↳ picture now: ${said.join(' · ')}` : '';
    }
    /**
     * The frame element over the middle of the screen, as listFrames names it: a consent dialog in a frame lies on top of
     * the page. One look in the page, only once a listing is cut.
     */
    async frameOnTop() {
        const h = await this.page.evaluateHandle(() => {
            const x = innerWidth / 2;
            const y = innerHeight / 2;
            let el = document.elementFromPoint(x, y);
            while (el?.shadowRoot) {
                const inner = el.shadowRoot.elementFromPoint(x, y);
                if (!inner || inner === el)
                    break;
                el = inner;
            }
            return el?.tagName === 'IFRAME' ? el : null;
        }).catch(() => undefined);
        const el = h?.asElement();
        const info = el ? await el.evaluate(iframeInfoInPage).catch(() => undefined) : undefined;
        await h?.dispose().catch(() => { });
        return info?.sel;
    }
    // ---- what the agent was shown and what the page said: per session, so every lane has its own history ----
    /** Lines given to the agent in this session, without their refs. A new page folds them (renderFolded). */
    shownLines = new Set();
    /** the same lines with their refs: what a listing of the same page leaves out must have been given as it is (renderFolded) */
    shownExact = new Set();
    /** What the page said at the end of the previous result. */
    lastTexts;
    /**
     * Every text line a page of this session has said, with the page that said it (its address without query and hash;
     * '*' once two pages did): what a new page repeats (header, sidebar, footer) is not news.
     */
    textSeen = new Map();
    /** The address each page (without query and hash) was last given at: the same page with another query is another view of it. */
    viewOf = new Map();
    /** Per path: the name of every link and button its last listing gave, with that role (textFacts). */
    ctlOf = new Map();
    /** the fold line has said once in this session what it means (renderFolded) */
    foldExplained = false;
    /** What was said once in this session and is not news the second time (the form count of a page gone back to). */
    saidOnce = new Set();
    /** True when this was said before in this session; remembers it otherwise. */
    repeats(key) {
        if (this.saidOnce.has(key))
            return true;
        if (this.saidOnce.size > 2_000)
            this.saidOnce.clear();
        this.saidOnce.add(key);
        return false;
    }
    /** Remembers lines the agent was given. Bounded: a very long session starts over instead of growing without end. */
    noteShown(lines) {
        // (a page that draws its rows anew gives them new refs each time: the lines with refs grow where those without do not)
        if (this.shownLines.size > 20_000 || this.shownExact.size > 40_000) {
            this.shownLines.clear();
            this.shownExact.clear();
        }
        for (const l of lines) {
            this.shownLines.add(lineKey(l));
            this.shownExact.add(l.trim());
        }
    }
    /**
     * The listing of a page with the lines the agent was shown before folded into one line. A new page has new refs but
     * the same names, and a target is found by its name; `snapshot` still lists everything. Fewer than FOLD_MIN repeated
     * lines are not worth a fold. `gone`: lines of the previous listing of this page that are no longer there; a folded
     * listing would otherwise hide that something disappeared.
     */
    renderFolded(res, r = sharedRedactor, gone = [], same) {
        const lines = res.items.map((i) => i.line);
        // On the same page (`same`: the diff against its previous listing) a line counts as listed before only when it was
        // in that listing too: after a sort or a filter, items shown some calls ago come back, and the agent cannot know
        // they are on the page now. A new page folds every line shown before in the session (its header and footer).
        // On the same page refs stay with their elements, so a line under a ref the agent was not given is listed before only
        // when its name finds it alone: a field the page added beside one of the same name and value (a second "Part" of an
        // order) has a new ref and must be shown. A page loaded again (all refs new) still folds the names that are unique.
        const named = new Map();
        if (same)
            for (const l of lines) {
                const id = identityOf(l);
                if (id)
                    named.set(`${id.role} ${id.name}`, (named.get(`${id.role} ${id.name}`) ?? 0) + 1);
            }
        const asGiven = (l) => { if (this.shownExact.has(l.trim()))
            return true; const id = identityOf(l); return !!id && named.get(`${id.role} ${id.name}`) === 1; };
        const known = lines.map((l, i) => this.shownLines.has(lineKey(l)) && (!same || (same.stood[i] && asGiven(l))));
        const order = same ? Session.orderLines(lines, same) : [];
        const moved = (i) => !!same?.order && i >= same.order.from && i <= same.order.to;
        const n = known.filter((k, i) => k && !moved(i)).length;
        this.noteShown(lines);
        if (n < FOLD_MIN)
            return Session.render(res, r) + (order.length ? '\norder changed since the previous listing of this page' : '');
        const fresh = [...lines.filter((_, i) => !known[i] && !moved(i)), ...gone.slice(0, 20).map((l) => '- ' + l), ...(gone.length > 20 ? [`- … ${gone.length - 20} more lines are gone`] : []), ...order];
        // what a fold means and how to work with it is said with the first fold of a session, not with every one
        const how = this.foldExplained ? '' : ' in this session: target them by name; snapshot lists all';
        this.foldExplained = true;
        return `url: ${r.pageUrl(res.url)}\ntitle: ${res.title}\n${fresh.length ? fresh.join('\n') + '\n' : ''}… ${n} lines as listed before${how}`
            + Session.cutLine(res);
    }
    /**
     * The places of `t` in `now` that it did not hold in `before`, each by the texts on either side of it ("between "4. …"
     * and "5. …""): a place is its two neighbours, and a pair of neighbours `before` gave `t` as often is not new.
     * Undefined when a new place stands beside `t` itself (a run of equal rows grew: no place to tell).
     */
    static newPlaces(before, now, t) {
        const pairs = (ls) => { const m = new Map(); ls.forEach((l, i) => { if (l !== t)
            return; const p = [ls[i - 1], ls[i + 1]]; const k = JSON.stringify(p); const g = m.get(k); if (g)
            g.push(p);
        else
            m.set(k, [p]); }); return m; };
        const was = pairs(before);
        const out = [];
        for (const [k, g] of pairs(now)) {
            for (const [a, b] of g.slice(was.get(k)?.length ?? 0)) {
                if (a === t || b === t)
                    return undefined;
                const c = (s) => quoted(s, 50);
                out.push(a !== undefined && b !== undefined ? `between ${c(a)} and ${c(b)}` : a !== undefined ? `after ${c(a)}` : b !== undefined ? `before ${c(b)}` : 'alone');
            }
        }
        return out;
    }
    /**
     * A list whose lines stand in another order (a sort, a drag that reorders, a list that rotates): the span of the new
     * listing from the first line that moved to the last, in its new order. "~": the line was there before; "+": it is new.
     */
    static orderLines(lines, d) {
        if (!d.order)
            return [];
        const { from, to } = d.order;
        const span = lines.slice(from, to + 1);
        return ['order changed, now:', ...span.slice(0, ORDER_LINES).map((l, i) => (d.stood[from + i] ? '~ ' : '+ ') + l),
            ...(span.length > ORDER_LINES ? [`… ${span.length - ORDER_LINES} more in the new order: snapshot lists all`] : [])];
    }
    /**
     * The line under a cut listing; it says when what lies on top of the page was listed after the cut. A listing of what is
     * on the screen (`outside`) says instead how many lines lie outside it, under which headings, and how to reach them.
     */
    static cutLine(res) {
        const o = res.outside;
        if (o) {
            const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
            const fr = o.frames ? n(o.frames, 'frame') : '';
            // a screen that alone holds more lines than the listing gives: the rest of it, then what lies outside it
            const rest = [o.outside ? (fr ? n(o.outside, 'line') : String(o.outside)) : '', fr].filter(Boolean).join(' and ');
            const here = [o.cut ? n(o.cut, 'more line') : '', o.cutFrames ? n(o.cutFrames, o.cut ? 'frame' : 'more frame') : ''].filter(Boolean).join(' and ');
            const what = here ? `${here} on the screen${rest ? ` and ${rest} outside it` : ''}`
                : `${n(o.outside, 'more line')}${fr ? ` and ${fr}` : ''} outside the screen`;
            const under = o.under.length ? `, under ${o.under.map((h) => JSON.stringify(h)).join(', ')}${o.more ? ` (+${o.more} more)` : ''}` : '';
            const top = o.top?.length ? `the ${o.top.join(' and ')} on top ${o.top.length > 1 ? 'are' : 'is'} listed; ` : '';
            return `\n… ${what}${under}: ${top}snapshot {seek:"text"} finds one line; snapshot lists the page`;
        }
        if (!res.truncated)
            return '';
        const top = res.top?.length ? `the ${res.top.join(' and ')} on top ${res.top.length > 1 ? 'are' : 'is'} listed; ` : '';
        return `\n… (truncated; ${top}snapshot {seek:"text"} finds one line; root=<css> lists a part)`;
    }
    /**
     * What the page says now that it did not say before: compared with the previous result while the page is the same
     * (so a value that returns to an earlier state is still news), and with every page of the session after a navigation
     * (so the header, sidebar and footer text is not). The first page of a session has nothing to be compared with: all
     * of its text is new to the agent (`first`), and an agent that cannot read a price there takes a screenshot for it.
     * Another view of a page given before (`view`: the same address with another query, as a sort, a filter, a search
     * or the next page of a list makes it) is asked for to read what it lists now: its rows were mostly said before, in
     * another order or on another page of the list, so there only what other pages of the site say as well is left out.
     */
    textFacts(url, texts, listed) {
        const page = url.split('#')[0];
        const path = page.split('?')[0];
        const prev = this.lastTexts;
        const same = !!prev && prev.url === page;
        const was = this.viewOf.get(path);
        const view = !same && was !== undefined && was !== page;
        const fresh = !prev ? texts : texts.filter((t) => {
            if (same)
                return !prev.lines.has(t);
            const at = this.textSeen.get(t);
            return at === undefined || (view && at === path);
        });
        // How often a text stands (snapshot.ts, repeats), and in which order the texts stand. A text is one line however
        // often the page says it, so two rows that say the same read as one: a line that stands more than once says how
        // often ("…" (×2)). While the page is the same, a text that stood before and stands more or less often now is said
        // with both counts, and when nothing else changed but the order of the texts, the part that moved is given in its
        // new order (`order`). Counted facts of two listings: whether equal rows are a duplicate, or the order is the
        // right one, is for the reader. Only with a listing to count from (`listed`).
        // The counts are of the page and its frames together (Session.snapshot). Where the text of a frame could not be
        // read, in this listing or the one before (`framesCut`), a count may be short of a frame: it is then not compared
        // with the count before, so that a frame left out of one listing is never said as rows that went or came.
        const counts = listed ? new Map((listed.repeats ?? []).filter((r) => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1]))) : undefined;
        // the places of the page's own texts in the order they stand, repeats included (snapshot.ts): only with repeats
        const seq = listed && Array.isArray(listed.order) && listed.order.every((k) => Number.isInteger(k) && k >= 0 && k < texts.length) ? listed.order : undefined;
        let lines = fresh;
        let times;
        let moved = false;
        let where;
        let runs;
        if (counts) {
            for (const t of fresh) {
                const n = counts.get(t);
                if (n)
                    (times ??= new Map()).set(t, `×${n}`);
            }
            // The text of a page given as a whole (not a change in place): in the order it stands, with a repeat that some
            // rows hold and others do not given where it stands, each time (util/text.ts, foldLines), so that a state reads
            // next to its own row and an entry listed again under another heading stands under it. Only a run of one line next to
            // itself is said once with how often (a line at equal steps is not known to stand in every row). The texts of
            // frames, which have no places, follow in their order.
            if (!same && seq) {
                const placed = new Set(seq);
                const plan = foldLines([...seq.map((k) => texts[k]), ...texts.filter((_, k) => !placed.has(k))]);
                const many = new Set();
                const one = new Set();
                for (const [t] of plan)
                    (one.has(t) ? many : one).add(t);
                if (many.size) {
                    const isNew = new Set(fresh);
                    runs = plan.filter(([t]) => isNew.has(t)).map(([t, n]) => (many.has(t) ? { t, ...(n > 1 ? { times: `×${n}` } : {}) } : { t, ...(times?.get(t) ? { times: times.get(t) } : {}) }));
                }
            }
            if (same && prev?.counts) {
                const changed = listed?.framesCut || prev.framesCut ? [] : texts.filter((t) => prev.lines.has(t) && (counts.get(t) ?? 1) !== (prev.counts.get(t) ?? 1));
                for (const t of changed)
                    (times ??= new Map()).set(t, `×${counts.get(t) ?? 1}, was ×${prev.counts.get(t) ?? 1}`);
                // a text that stands more often now, as a state one more row holds ("Done"): where the new one stands, by the
                // texts on either side of it, when that is plain (as many new places as the count rose by, at most two)
                const before = prev.seq ? prev.seq.map((k) => prev.order[k]) : prev.counts.size === 0 ? prev.order : undefined;
                const now = seq ? seq.map((k) => texts[k]) : undefined;
                if (before && now)
                    for (const t of changed) {
                        const rose = (counts.get(t) ?? 1) - (prev.counts.get(t) ?? 1);
                        const at = Session.newPlaces(before, now, t);
                        if (rose > 0 && rose <= 2 && at?.length === rose)
                            (where ??= new Map()).set(t, `${rose === 1 ? 'the new one' : 'the new ones'} ${at.join(', ')}`);
                    }
                if (changed.length)
                    lines = [...fresh, ...changed];
                else if (!fresh.length && texts.length === prev.order.length) {
                    let i = 0;
                    while (i < texts.length && texts[i] === prev.order[i])
                        i++;
                    let j = texts.length - 1;
                    while (j > i && texts[j] === prev.order[j])
                        j--;
                    if (i < texts.length) {
                        lines = texts.slice(i, j + 1);
                        moved = true;
                    }
                    // The same texts, each first standing where it stood, as often as before: rows may still have changed
                    // places among equal rows ("A, B, A" is "A, A, B" now). Told by the places with repeats, of the page's own
                    // texts; the part that moved is given in its new order, as above.
                    else if (seq && prev.seq && seq.length === prev.seq.length) {
                        let x = 0;
                        while (x < seq.length && seq[x] === prev.seq[x])
                            x++;
                        let y = seq.length - 1;
                        while (y > x && seq[y] === prev.seq[y])
                            y--;
                        if (x < seq.length) {
                            lines = seq.slice(x, y + 1).map((k) => texts[k]);
                            moved = true;
                        }
                    }
                }
            }
        }
        this.lastTexts = { url: page, lines: new Set(texts), order: texts, ...(counts ? { counts } : {}), ...(seq ? { seq } : {}), ...(listed?.framesCut ? { framesCut: true } : {}) };
        if (this.textSeen.size > 20_000)
            this.textSeen.clear();
        for (const t of texts) {
            const at = this.textSeen.get(t);
            if (at !== path)
                this.textSeen.set(t, at === undefined ? path : '*');
        }
        if (this.viewOf.size > 2_000)
            this.viewOf.clear();
        this.viewOf.set(path, page);
        // `was` of the answer: a text that is exactly the name the last listing of this path gave a link or a button, while this
        // listing gives no control of that name: the "next page" of a list on its last page, written as a plain word.
        // Two facts fastqa holds, and no verdict on the page. Only when this listing is whole: past a cut, what is a
        // control now is not known. Nothing is read from the word itself, its language or a class name.
        let once;
        if (listed) {
            const before = this.ctlOf.get(path);
            const all = new Set();
            const now = new Map();
            for (const it of listed.items) {
                const id = identityOf(it.line);
                if (!id?.name)
                    continue;
                all.add(id.name);
                if ((id.role === 'link' || id.role === 'button') && now.size < 400 && !now.has(id.name))
                    now.set(id.name, id.role);
            }
            if (before && !listed.truncated)
                for (const t of fresh) {
                    const role = before.get(t);
                    if (role && !all.has(t))
                        (once ??= new Map()).set(t, role);
                }
            if (this.ctlOf.size > 2_000)
                this.ctlOf.clear();
            if (listed.truncated)
                this.ctlOf.delete(path);
            else
                this.ctlOf.set(path, now);
        }
        return lines.length ? { same, ...(listed?.textsCut ? { cut: true } : {}), ...(prev ? {} : { first: true }), ...(view ? { view } : {}), lines, ...(once ? { was: once } : {}), ...(times ? { times } : {}), ...(moved ? { order: true } : {}), ...(where ? { where } : {}), ...(runs ? { runs } : {}) } : undefined;
    }
    /** A closed session forgets what it showed: the next open starts a new history. */
    forgetShown() {
        this.shownLines.clear();
        this.shownExact.clear();
        this.textSeen.clear();
        this.viewOf.clear();
        this.ctlOf.clear();
        this.lastTexts = undefined;
        this.hintDoc = undefined;
        this.hintKeys = undefined;
        this.hintCame.clear();
        this.foldExplained = false;
        this.saidOnce.clear();
        if (this.obs) {
            this.obs.quality.cleanExplained = false;
            this.obs.quality.earlierSaid = undefined;
        }
    }
    /**
     * Visible child frames with their selector chain from the top page (nested frames supported). Each frame's own element
     * is looked at once per listing, and all of them at the same time: a nested frame reads what its ancestors answered
     * instead of asking again, and a page with many frames does not wait for them one after the other. `box`: where each
     * frame's element lies as well (the screen's listing asks for it), read in the same look.
     */
    async listFrames(o = {}) {
        const page = this.page;
        const main = page.mainFrame();
        const looked = new Map();
        const look = (f) => {
            let p = looked.get(f);
            if (!p) {
                p = (async () => {
                    const el = await f.frameElement().catch(() => null);
                    if (!el)
                        return null;
                    try {
                        const [visible, info, box] = await Promise.all([
                            el.isVisible().catch(() => false), el.evaluate(iframeInfoInPage).catch(() => null),
                            o.box ? el.boundingBox().catch(() => null) : undefined,
                        ]);
                        return visible && info ? { sel: info.sel, label: info.label, ...(o.box ? { box } : {}) } : null;
                    }
                    finally {
                        await el.dispose().catch(() => { });
                    }
                })();
                looked.set(f, p);
            }
            return p;
        };
        const got = await Promise.all(page.frames().filter((f) => f !== main && !f.isDetached()).map(async (f) => {
            const chain = [];
            let label = '';
            let box;
            for (let cur = f; cur && cur.parentFrame(); cur = cur.parentFrame()) {
                const info = await look(cur);
                if (!info)
                    return undefined;
                chain.unshift(info.sel);
                if (!label)
                    label = info.label;
                if (cur === f)
                    box = info.box;
            }
            return chain.length ? { frame: f, chain, label, ...(o.box ? { box } : {}) } : undefined;
        }));
        return got.filter((x) => !!x).sort((x, y) => x.chain.length - y.chain.length);
    }
    /** Page or nested FrameLocator for a selector chain. */
    scope(chain) {
        let sc = this.page;
        for (const sel of chain ?? [])
            sc = sc.frameLocator(sel);
        return sc;
    }
    static codePrefix(chain) {
        return 'page' + (chain ?? []).map((sel) => `.frameLocator(${JSON.stringify(sel)})`).join('');
    }
    /** Frames to search for a step: an explicit chain, a fuzzy frame name, or main + every visible frame. */
    async scopesFor(frame) {
        if (Array.isArray(frame))
            return [frame];
        const frames = await this.listFrames();
        if (frame) {
            const f = frame.toLowerCase();
            const hit = frames.filter((x) => x.label.toLowerCase().includes(f) || x.chain.some((c) => c.toLowerCase().includes(f)));
            return hit.length ? hit.map((x) => x.chain) : [[frame]]; // fall back to treating it as an iframe selector
        }
        return [[], ...frames.map((x) => x.chain)];
    }
    /**
     * FQA-10: how many elements of a target are visible now, for expect_hidden. 0 is a proof of "not visible" only in a valid
     * scope: the page, a frame that exists and a container that is on the page. Anything that cannot be looked up throws a
     * TargetResolutionError instead of counting as hidden. A ref whose element was re-rendered counts the same control (its
     * recorded selector and role and name) in its place.
     */
    async visibleCount(target, frame, within, seen) {
        const page = this.page;
        if (!page || page.isClosed())
            throw new TargetResolutionError('the page is closed');
        const t = target.trim();
        if (seen)
            seen.off = 0;
        const count = async (loc) => {
            // what has a box but lies outside the page's own edges, where no scrolling shows it, is not visible to a person
            // (offPageInPage): counted apart, in `seen.off`. One evaluation, as the count was.
            try {
                const off = await loc.filter({ visible: true }).evaluateAll(offPageInPage);
                const out = off.filter(Boolean).length;
                if (seen && out)
                    seen.off = out;
                return off.filter((x) => x === null).length; // on the page; one that left since it was found is neither
            }
            catch (e) {
                const msg = pwFirstLine(e);
                const bad = invalidSelector(e, t);
                if (bad)
                    throw bad;
                if (/closed/i.test(msg) && page.isClosed())
                    throw new TargetResolutionError('the page is closed');
                throw e; // a navigation in progress: the caller tries again
            }
        };
        const chain = parseChainTarget(t);
        if (chain) {
            try {
                return await count(buildChain(page, chain).loc);
            }
            catch (e) {
                throw e instanceof ChainError ? new TargetResolutionError(e.message) : e;
            }
        }
        if (/^e\d+$/.test(t)) {
            const h = this.hints.get(t);
            if (!h)
                throw new TargetResolutionError(`Unknown ref ${t}. Take a snapshot first; a ref fastqa never issued proves nothing.`);
            const sc = this.scope(h.frame);
            const own = await count(sc.locator(`[data-fq="${t}"]`));
            if (own)
                return own;
            if (await sc.locator(`[data-fq="${t}"]`).count().catch(() => 0))
                return 0; // still there, but hidden
            // the element is gone: the same control re-rendered in its place is still visible
            const idRel = h.id ? identityLocator(page, h.id, page) : undefined;
            const again = positional(h.hint) ? (idRel ? sc.locator(h.hint).and(idRel) : undefined) : sc.locator(h.hint);
            return again ? count(again) : 0;
        }
        const scopes = await this.existingScopes(frame);
        const w = within?.trim() || undefined;
        if (w && /^e\d+$/.test(w) && !this.hints.has(w))
            throw new TargetResolutionError(`Unknown ref ${w} in within. Take a snapshot first.`);
        let boxes = 0;
        for (const chain of scopes) {
            const sc = this.scope(chain);
            if (w) {
                const n = await this.box(sc, w).loc.count().catch((e) => { const bad = invalidSelector(e, w, ' in within'); if (bad)
                    throw bad; return 0; });
                if (!n)
                    continue;
                boxes += n;
            }
            const base = this.candidates(sc, t, 'any');
            for (let k = 0; k < base.length; k++) {
                // a nearer form of a later loose strategy finds nothing that one does not: no lookup is spent on it here
                if (base[k][2]?.narrower)
                    continue;
                const loc = w ? this.inside(sc, Session.codePrefix(chain), w, t, 'any', k).loc : base[k][0];
                const n = await count(loc);
                if (n)
                    return n;
            }
        }
        if (w && !boxes)
            throw new TargetResolutionError(`no container shows ${JSON.stringify(w)}, so ${JSON.stringify(t)} could not be checked within it`, true, true);
        return 0;
    }
    /** The scopes to search, where every named frame exists: a frame name that matches nothing is an error, not an empty page. */
    async existingScopes(frame) {
        if (frame === undefined || (Array.isArray(frame) && !frame.length))
            return this.scopesFor(undefined);
        if (Array.isArray(frame)) {
            // a recorded chain: each iframe element of it must be on the page
            let sc = this.page;
            for (const sel of frame) {
                if (!(await sc.locator(sel).count().catch(() => 0)))
                    throw new TargetResolutionError(`frame ${JSON.stringify(frame.join(' >> '))} is not on the page`, true, true);
                sc = sc.frameLocator(sel);
            }
            return [frame];
        }
        const frames = await this.listFrames();
        const f = frame.toLowerCase();
        const hit = frames.filter((x) => x.label.toLowerCase().includes(f) || x.chain.some((c) => c.toLowerCase().includes(f)));
        if (hit.length)
            return hit.map((x) => x.chain);
        if (await this.page.locator(frame).count().catch(() => 0))
            return [[frame]];
        throw new TargetResolutionError(`no frame matches ${JSON.stringify(frame)}`, true, true);
    }
    /**
     * FQA-12: the requests that started and have no response yet (raw URL for matching, observer id for ordering).
     * Request ids are given in start order, so the largest id is the request that started last.
     */
    openRequests() {
        const out = [];
        for (const r of this.pending) {
            const rec = this.obs?.recordOf(r);
            if (rec)
                out.push({ rid: rec.id, seq: seqOf(rec.id), method: r.method(), url: r.url(), shown: `${rec.method} ${rec.url}` });
        }
        return out;
    }
    /** How many events the assertion log has forgotten since the batch started (oldest first, bounded at 2000). */
    logDropped = 0;
    /** first log time still retained: an assertion that looks back further than this sees a partial log */
    logStart = 0;
    /** Visible text across the page, its open shadow roots and all visible iframes, tagged by frame chain. */
    async deepTexts(lines = false) {
        const page = this.page;
        // lines (a pattern with ^ or $): the text as the lines a person reads, a line break between blocks
        const arg = lines ? { lines: true } : undefined;
        // bounded by the wait of a step: a page that does not answer throws PageNotAnswering, never an empty text
        return pageRead(page, 'the text of the page', async () => {
            const out = [{ chain: [], text: String(await page.evaluate(deepTextInPage, arg).catch(() => '')) }];
            for (const fr of await this.listFrames())
                out.push({ chain: fr.chain, text: String(await fr.frame.evaluate(deepTextInPage, arg).catch(() => '')) });
            return out;
        });
    }
    /** Compact text: header + lines */
    static render(res, r = sharedRedactor) {
        const lines = res.items.map((i) => i.line);
        return `url: ${r.pageUrl(res.url)}\ntitle: ${res.title}\n` + lines.join('\n') + Session.cutLine(res);
    }
    /**
     * Diff vs previous snapshot keyed by line content: the k-th line with a text is the k-th line with that text before.
     * stood: per new line, whether it was there before. order: when the lines that are there before and after stand in
     * another order, the span of the new listing from the first of them that moved to the last.
     */
    diff(now, cut = {}) {
        const newLines = now.map((i) => i.line);
        const strip = (l) => l.replace(/^e\d+ /, '');
        const keys = (ls) => { const seen = new Map(); return ls.map((l) => { const k = strip(l); const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); return `${n}\u0000${k}`; }); };
        const kb = keys(this.lastLines);
        const ka = keys(newLines);
        const inB = new Set(kb);
        const inA = new Set(ka);
        const stood = ka.map((k) => inB.has(k));
        // A listing cut at its line limit says nothing of what lies past the cut. A menu that opens above the rows of a long
        // page pushes its last rows past the cut, and they were said to be gone; when it closes they come back and were said
        // to be new. So a line of the page whose element lay past the previous cut is not said to be new (`seen` 1), and one
        // whose element is still shown past this cut is not said to be gone (`fate` 1): both are counted. What lies on top
        // (a dialog, listed after the cut) is new or gone as itself. A frame's lines have no element known here: of a cut
        // listing, those after the last line both listings hold are counted.
        const fate = cut.fate && cut.fate.length === this.lastMain ? cut.fate : undefined;
        let lastKept = -1;
        kb.forEach((k, i) => { if (inA.has(k) && !this.lastTop[i])
            lastKept = i; });
        let lastOld = -1;
        ka.forEach((k, i) => { if (inB.has(k) && !now[i].top)
            lastOld = i; });
        const unknownNew = (i) => !!cut.before && !stood[i] && !now[i].top && (now[i].seen !== undefined ? now[i].seen === 1 : i > lastOld);
        const gone = (i) => !inA.has(kb[i]);
        const known = (i) => (fate && i < fate.length ? fate[i] : undefined);
        const stillPast = (i) => gone(i) && known(i) === 1;
        const unknownGone = (i) => !!cut.now && gone(i) && !this.lastTop[i] && known(i) === undefined && i > lastKept;
        const added = newLines.filter((_, i) => !stood[i] && !unknownNew(i));
        const removed = this.lastLines.filter((_, i) => gone(i) && !unknownGone(i) && !stillPast(i));
        const past = this.lastLines.filter((_, i) => unknownGone(i)).length;
        const pastOn = this.lastLines.filter((_, i) => stillPast(i)).length;
        const back = newLines.filter((_, i) => unknownNew(i)).length;
        // the lines on the page before and after: in their old order, and where each stands now
        const was = kb.filter((k) => inA.has(k));
        const at = [];
        stood.forEach((s, i) => { if (s)
            at.push(i); });
        let first = -1;
        let last = -1;
        at.forEach((i, j) => { if (ka[i] !== was[j]) {
            if (first < 0)
                first = j;
            last = j;
        } });
        return { added, removed, stood: stood.map((s, i) => s || unknownNew(i)), ...(first >= 0 ? { order: { from: at[first], to: at[last] } } : {}), ...(past ? { past } : {}), ...(pastOn ? { pastOn } : {}), ...(back ? { back } : {}) };
    }
    /**
     * Resolve a target string to a locator. Works across open shadow DOM (Playwright locators pierce it)
     * and across iframes (searched main frame first, then each visible frame).
     *  - "e12"                 -> ref from the last snapshot (falls back to its recorded selector if the node was re-rendered)
     *  - "css=..", "#id", "[..]", "role=..", "text=..", "xpath=.."  -> raw Playwright selector
     *  - "testid=x"            -> getByTestId
     *  - anything else         -> semantic: label / placeholder / role+name / text, chosen by intent
     */
    async resolve(target, intent, timeout = DEFAULT_TIMEOUT, frame, o = {}) {
        // some of its reads have no wait of their own (a count, a list of frames): on a page that holds its main thread the
        // whole lookup is given up after its wait and the wait of a step (pageRead), and the page counts as not answering
        const page = this.page;
        return page ? pageRead(page, 'the target', () => this.resolveNow(target, intent, timeout, frame, o), timeout + DEFAULT_TIMEOUT) : this.resolveNow(target, intent, timeout, frame, o);
    }
    async resolveNow(target, intent, timeout, frame, o) {
        const t = target.trim();
        const strict = this.strictNow ?? this.cfg?.strictLocators ?? false;
        const fr = (c) => (c && c.length ? c : undefined);
        const within = o.within?.trim() || undefined;
        const chain = parseChainTarget(t);
        // a script's locator is complete in itself: a within or frame next to it is refused, never ignored
        if (chain && (within || frame))
            throw new TargetResolutionError('a pw= target takes no within or frame: narrow the locator itself');
        if (chain)
            return this.resolveChain(t, chain, timeout);
        if (/^e\d+$/.test(t)) {
            const r = await this.resolveRef(t, strict);
            if (within) {
                // a ref is exact, but `within` is still a hard limit: a ref outside the container is refused, never widened
                const box = this.box(this.scope(r.frame), within, undefined);
                const miss = (e) => this.lookupError(e, t, within);
                if (!(await box.loc.locator(`[data-fq="${t}"]`).count().catch(miss)) && !(await box.loc.and(this.page.locator(`[data-fq="${t}"]`)).count().catch(miss))) {
                    throw new Error(`Not executed: ref ${t} is not inside ${JSON.stringify(within)}. Take a snapshot and use a ref from that container`);
                }
                return { ...r, within: box.record };
            }
            return r;
        }
        const deadline = Date.now() + timeout;
        let scopes = await this.scopesFor(frame);
        // a container given as a ref lives in one frame: only that frame is searched
        const wHint = within && /^e\d+$/.test(within) ? this.hints.get(within) : undefined;
        if (within && /^e\d+$/.test(within)) {
            if (!wHint)
                throw new Error(`Unknown ref ${within} in within. Take a snapshot first.`);
            scopes = [wHint.frame ?? []];
        }
        const raw = RAW_SELECTOR.test(t);
        // a destructive label that matches several elements is never guessed (strict mode or not)
        const guard = !raw && intent === 'click' && DESTRUCTIVE.test(t);
        let polls = 0;
        do {
            let kinds;
            // pass 1: exact matches in every scope; pass 2: fuzzy. So an exact button in an iframe beats loose text in the page.
            for (const exactPass of [true, false])
                for (const chain of scopes) {
                    const sc = this.scope(chain);
                    const pre = Session.codePrefix(chain);
                    const base = this.candidates(sc, t, intent);
                    for (let k = 0; k < base.length; k++) {
                        if (exactCand(base[k]) !== exactPass)
                            continue;
                        // what the strategy that found it says of itself (an element name taken as the element)
                        const taken = base[k][2]?.note ? { taken: base[k][2].note } : {};
                        const found = within ? this.inside(sc, pre, within, t, intent, k) : { loc: base[k][0], code: pre + base[k][1].slice(4), record: undefined };
                        const v = found.loc.filter({ visible: true });
                        const n = await v.count().catch((e) => this.lookupError(e, t, within, frame));
                        if (!n)
                            continue;
                        // A kind of control ("combobox") stands for the only one shown. Several are no match: another strategy may still
                        // find the target, and when none does the step is refused with them, at once (waiting would not name one).
                        if (n > 1 && base[k][2]?.only) {
                            kinds ??= { v, n, chain };
                            continue;
                        }
                        // Strict mode never picks one of several matches: it reports the candidates and lets the caller choose a ref.
                        if (n > 1 && strict)
                            throw new AmbiguousTargetError(await this.describeAmbiguous(v, n, t, chain));
                        if (n > 1 && guard)
                            throw new AmbiguousTargetError(await this.describeAmbiguous(v, n, t, chain, within ? 'within' : 'guard'));
                        // Not destructive by its label, but the same control in different rows or cards (Edit, Open, Select, a field per
                        // row) is a different business entity each time: picking the first one can change the wrong record. Only then
                        // is it refused; duplicates within one container (a responsive copy, a repeated link) keep the first match.
                        // Costs one evaluation, and only when there are several matches.
                        if (n > 1 && !within && !raw && intent !== 'any' && (await this.distinctContainers(v)) > 1) {
                            throw new AmbiguousTargetError(await this.describeAmbiguous(v, n, t, chain, 'rows'));
                        }
                        if ((strict || guard) && !within && scopes.length > 1) {
                            // the same control in another frame is a second candidate, found by the same strategy (counted in parallel)
                            const others = scopes.filter((other) => other !== chain);
                            const counts = await Promise.all(others.map((other) => {
                                const alt = this.candidates(this.scope(other), t, intent)[k];
                                return alt ? alt[0].filter({ visible: true }).count().catch(() => 0) : Promise.resolve(0);
                            }));
                            const elsewhere = others.filter((_, i) => counts[i] > 0).map((other) => (other.length ? `frame ${other.join(' >> ')}` : 'the page'));
                            if (elsewhere.length) {
                                throw new AmbiguousTargetError(`Not executed: "${t}" matches in ${elsewhere.length + 1} places (${chain.length ? `frame ${chain.join(' >> ')}` : 'the page'}, ${elsewhere.slice(0, 3).join(', ')}). Give frame, within or a ref`);
                            }
                        }
                        // a step recorded from a ref carries the identity of its element: a positional selector that now finds another
                        // control (a different button in that place) is refused instead of acted on. One count, only for such steps.
                        // FQA-14: a step recorded in one of several rows (no stable row id), or a recorded role selector, that now finds
                        // the control in different rows: which record it was is unknown, so nothing is clicked or filled.
                        if (n > 1 && !within && (o.identity?.row || /^role=/.test(t)) && intent !== 'any' && (await this.distinctContainers(v)) > 1) {
                            // a role selector the agent wrote itself was never recorded: the candidates, with refs, as for any target
                            if (!o.identity?.row)
                                throw new AmbiguousTargetError(await this.describeAmbiguous(v, n, t, chain, 'rows'));
                            throw new AmbiguousTargetError(`Not executed: ${JSON.stringify(t)} matches ${n} elements in different rows or cards, and this step does not say which record it was recorded on. Re-record it with within (the row's text or selector) or a stable test id`);
                        }
                        if (o.identity) {
                            const idl = identityLocator(this.page, o.identity, this.page); // inside .and(): built from the page
                            if (idl && !(await v.first().and(idl).count().catch(() => 0))) {
                                throw new Error(`Not executed: ${JSON.stringify(t)} now finds an element that is not ${o.identity.role} ${JSON.stringify(o.identity.name)} (the page changed since this step was recorded)`);
                            }
                        }
                        // Several matches that nothing above refused: a person acts on the one they see. When the first is out of view
                        // (another slide of a carousel, an item far up a list, a field in a closed drawer) and another is in view, that
                        // one is the target, and the step says so. A selector, or a step that carries a recorded identity, keeps the
                        // first match. One evaluation, only when there are several matches.
                        let seen = n > 1 && !raw && !o.identity ? await this.firstInView(v) : undefined;
                        // none in view, and the first lies outside the page's edges (the copy of a link in a closed drawer): the first a
                        // person reaches by scrolling is the target. One more evaluation, only then.
                        if (seen && seen.i < 0) {
                            const offs = await v.evaluateAll(offPageInPage).catch(() => []);
                            const j = offs[0] ? offs.findIndex((x) => x === null) : -1;
                            seen = j > 0 ? { ...seen, i: j, off: true, ...(offs[0]?.fixed ? { offFixed: true } : {}) } : undefined;
                        }
                        // found only by a loose strategy (a name or text that merely contains the target, in any letter case): what was
                        // taken is said, since it may not be what was meant ("EN" finds "Open chat"). One evaluation, only then.
                        const loose = exactPass ? undefined : (l) => l.evaluate(nameInPage).catch(() => 'an element');
                        if (seen) {
                            const loc = v.nth(seen.i);
                            // the exported code counts all matches of the strategy, hidden ones too
                            const at = (await found.loc.count().catch(() => n)) === n ? seen.i
                                : await loc.evaluate((el, all) => all.indexOf(el), await found.loc.elementHandles()).catch(() => seen.i);
                            return { loc, record: t, code: `${found.code}.nth(${at})`, frame: fr(chain), ...(found.record ? { within: found.record } : {}), warn: inViewLine(t, n, seen), ...(loose ? { loose: await loose(loc) } : {}), ...taken };
                        }
                        const code = !raw ? `${found.code}.first()` : found.code;
                        // many: all matches, when there are several (expect_visible looks at the others when the first lies outside the page)
                        return { loc: v.first(), record: t, code, frame: fr(chain), ...(found.record ? { within: found.record } : {}), ...(o.identity ? { identity: o.identity } : {}), ...(loose ? { loose: await loose(v.first()) } : {}), ...taken, ...(n > 1 ? { many: v } : {}) };
                    }
                }
            if (kinds)
                throw new AmbiguousTargetError(await this.describeAmbiguous(kinds.v, kinds.n, t, kinds.chain, 'kind'));
            await sleep(100);
            if (++polls % 5 === 0 && !Array.isArray(frame) && !wHint)
                scopes = await this.scopesFor(frame); // frames may appear late
        } while (Date.now() < deadline);
        if (within)
            throw new Error(`No visible element matches "${t}" within ${JSON.stringify(within)}${frame ? ` in frame "${frame}"` : ''} (${await this.withinRead(within, t, intent, frame)}; the container limits the search, it is never widened)`);
        throw new Error(`No visible element matches "${t}"${frame ? ` in frame "${frame}"` : ''} (tried ${intent === 'fill' ? 'label, placeholder, textbox' : intent === 'value' ? 'label, placeholder, role+name' : 'role+name, label, text'} in page, shadow DOM and iframes)`);
    }
    /**
     * A lookup that threw. A selector that cannot be parsed fails the step at once, named as the target, the within or the
     * frame it is; anything else counts as no match yet (a navigation in progress), as before. Only on this error path is
     * each part tried on its own, once.
     */
    async lookupError(e, t, within, frame) {
        const first = invalidSelector(e, t);
        if (!first)
            return 0;
        const parts = [];
        if (RAW_SELECTOR.test(t))
            parts.push([t, '']);
        if (within && RAW_SELECTOR.test(within))
            parts.push([within, ' in within']);
        if (typeof frame === 'string')
            parts.push([frame, ' in frame']);
        for (const [sel, where] of parts) {
            const bad = await this.page.locator(sel.replace(/^css=/, '')).count().then(() => undefined, (x) => invalidSelector(x, sel, where));
            if (bad)
                throw bad;
        }
        throw first;
    }
    /**
     * A ref from a snapshot. When its element is gone (re-rendered, or the page navigated), the recorded selector is used only
     * if it still finds exactly one element and that element is still the same control (role and name); otherwise the one
     * visible element with that role and name. Anything else is refused: a stale ref never acts on a guess.
     */
    /**
     * A pw= target (a script's Playwright locator, chain.ts): exactly one element, as Playwright's strict mode asks. None
     * is waited for until the timeout; several are refused at once, for an action as for a check (no first match is taken).
     */
    async resolveChain(t, chain, timeout) {
        const page = this.page;
        if (!page || page.isClosed())
            throw new TargetResolutionError('the page is closed');
        let built;
        try {
            built = buildChain(page, chain);
        }
        catch (e) {
            throw new TargetResolutionError(e instanceof ChainError ? e.message : String(e));
        }
        const end = Date.now() + timeout;
        for (;;) {
            const n = await built.loc.count().catch((e) => { const bad = invalidSelector(e, built.code); if (bad)
                throw bad; return 0; });
            if (n > 1)
                throw new AmbiguousTargetError(`strict mode: ${built.code} matches ${n} elements; use .first(), .nth(i) or a narrower locator`);
            if (n === 1)
                return { loc: built.loc, record: t, code: built.code };
            if (Date.now() >= end)
                throw new TargetResolutionError(`${built.code} matches no element`, true);
            if (this.signal?.aborted)
                throw new TargetResolutionError('cancelled');
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    async resolveRef(t, strict) {
        const fr = (c) => (c && c.length ? c : undefined);
        const h = this.hints.get(t);
        const sc = this.scope(h?.frame);
        const byRef = sc.locator(`[data-fq="${t}"]`);
        const pre = Session.codePrefix(h?.frame);
        // the identity travels with a positional selector, so a replay can tell when another element took its place
        const identity = h && positional(h.hint) ? h.id : undefined;
        if (await byRef.count()) {
            // FQA-14: a hint other listed elements share (the same button in every row) is recorded with its row: by a stable
            // attribute of the row when it has one, otherwise marked so that a replay refuses when the control is in several
            // rows. One evaluation, only for such refs.
            if (h?.dup) {
                const a = await byRef.first().evaluate(rowAnchorInPage, ROWS).catch(() => undefined);
                const hintCode = h.code ?? `page.locator(${JSON.stringify(h.hint)})`;
                if (a?.anchor) {
                    const target = positional(h.hint) && h.id ? await identitySelectorIn(sc, h.id, this.page) : { record: recordOf(h.hint), code: hintCode };
                    return { loc: byRef.first(), record: target.record, code: `${pre}.locator(${JSON.stringify(a.anchor)})${target.code.slice(4)}`, frame: fr(h.frame), within: a.anchor };
                }
                if (a?.row) {
                    // a control without an accessible name (an icon button) is marked as well: its identity has no name to check
                    return {
                        loc: byRef.first(), record: recordOf(h.hint), code: hintCode.replace(/^page/, pre), frame: fr(h.frame), identity: { ...(h.id ?? { role: '', name: '' }), row: true },
                        warn: `recorded as ${recordOf(h.hint)}, which ${h.dup} rows share, and its row has no stable id: a replay refuses it while several rows hold it. To make it replayable, add within (the row's text or selector)`,
                    };
                }
            }
            return { loc: byRef.first(), record: h?.hint ? recordOf(h.hint) : `[data-fq="${t}"]`, code: (h?.code ?? `page.locator('[data-fq="${t}"]')`).replace(/^page/, pre), frame: fr(h?.frame), ...(identity ? { identity } : {}) };
        }
        if (!h)
            throw new Error(`Unknown ref ${t}. Take a snapshot first.`);
        if (strict && h.gen !== undefined && h.gen !== this.docGen)
            throw new Error(`Stale ref ${t}: the page navigated after it was issued. Take a snapshot and use a current ref.`);
        const byHint = sc.locator(h.hint);
        const n = await byHint.count().catch(() => 0);
        // inside .and() the identity is built from the page (no frame chain allowed there); on its own, in the ref's frame
        const idRel = h.id ? identityLocator(this.page, h.id, this.page) : undefined;
        const idLoc = h.id ? identityLocator(sc, h.id, this.page) : undefined;
        const code = (h.code ?? `page.locator(${JSON.stringify(h.hint)})`).replace(/^page/, pre);
        if (n === 1 && (!idRel || (await byHint.and(idRel).count().catch(() => 0)) === 1))
            return { loc: byHint.first(), record: recordOf(h.hint), code, frame: fr(h.frame), ...(identity ? { identity } : {}) };
        if (idLoc && !strict) {
            const v = idLoc.filter({ visible: true });
            if ((await v.count().catch(() => 0)) === 1) {
                const sel = await identitySelectorIn(sc, h.id, this.page);
                return { loc: v.first(), record: sel.record, code: pre + sel.code.slice(4), frame: fr(h.frame) };
            }
        }
        const what = n === 1 && h.id ? `the element in its place is no longer ${h.id.role} ${JSON.stringify(h.id.name)}` : `the recorded selector now matches ${n} elements`;
        throw new Error(`Stale ref ${t}: its element is gone and ${what}. Take a snapshot and use a current ref.`);
    }
    /**
     * The container a `within` names: a ref, a selector, or the innermost row / card / section that shows the text. With a
     * target (`inner`), the container must also hold a match, and it is refused when that match sits in another item (a
     * row, list item, card or article that does not show the text): then the match belongs to another row, and the search
     * fails instead of widening. Locators inside has / hasNot are built from the page: Playwright allows no frame chain
     * there, and they are evaluated relative to the container anyway.
     */
    box(sc, within, inner) {
        if (/^e\d+$/.test(within)) {
            // recorded as a selector a replay reads as one (a positional hint would otherwise be taken as row text)
            const h = this.hints.get(within);
            return { loc: sc.locator(`[data-fq="${within}"]`), record: h?.hint ? recordOf(h.hint) : within };
        }
        if (/^testid=/.test(within))
            return { loc: sc.getByTestId(within.slice(7)), record: within };
        if (RAW_SELECTOR.test(within))
            return { loc: sc.locator(within.replace(/^css=/, '')), record: within };
        const P = this.page;
        const boxes = sc.locator(CONTAINERS).filter({ hasText: within });
        const nested = P.locator(CONTAINERS).filter({ hasText: within });
        if (!inner)
            return { loc: boxes.filter({ hasNot: nested }), record: within };
        return {
            loc: boxes.filter({ has: inner }).filter({ hasNot: nested.filter({ has: inner }) }).filter({ hasNot: P.locator(ITEMS).filter({ hasNotText: within }).filter({ has: inner }) }),
            record: within,
        };
    }
    /**
     * Shown elements of the page whose name holds `text` only in a label, an alt text or a title, not in shown text: a
     * picture link named by its image's alt text, a button named by aria-label. At most two, with their refs, as
     * `link "The Milkmaid" (e222)`. Only for an expect_text that failed.
     */
    async namedOnly(text) {
        return this.page.evaluate((t) => {
            const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
            const want = norm(t);
            const kind = (el) => {
                const role = el.getAttribute('role');
                if (role)
                    return role;
                const tag = el.tagName.toLowerCase();
                return tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'img' ? 'img' : tag;
            };
            const out = [];
            const hosts = new Set();
            for (const el of Array.from(document.querySelectorAll('[aria-label],img[alt],[title]'))) {
                const name = norm(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title'));
                if (!name.includes(want))
                    continue;
                const host = el.closest('a[href],button,[role=button],[role=link],[role=tab],[role=menuitem]') || el;
                const r = host.getBoundingClientRect();
                if (hosts.has(host) || !r.width || !r.height || getComputedStyle(host).visibility === 'hidden')
                    continue;
                if (norm(host.innerText).includes(want))
                    continue; // shown as text after all
                hosts.add(host);
                const ref = host.getAttribute('data-fq');
                out.push(`${kind(host)} ${JSON.stringify(name.slice(0, 60))}${ref ? ` (${ref})` : ''}`);
                if (out.length === 2)
                    break;
            }
            return out;
        }, text);
    }
    /**
     * A `within` that is the name of an element that marks a part of the page ("header", "nav", "footer", a custom element
     * name), when no row, card or section shows that word: `css=<name>`, the element. Read as the text, it named no
     * container, and the step failed with "no visible element matches" inside the page's own header. Undefined when it is
     * read as text, as before. A count or two, only for such a word.
     */
    async withinElement(within, frame) {
        if (!ELEMENT_NAME.test(within) || !(within.includes('-') || STRUCTURAL.has(within)))
            return undefined;
        let found = 0;
        for (const chain of await this.scopesFor(frame).catch(() => [])) {
            const sc = this.scope(chain);
            if (await this.box(sc, within).loc.filter({ visible: true }).count().catch(() => 0))
                return undefined;
            found += await sc.locator(within).filter({ visible: true }).count().catch(() => 0);
        }
        return found ? `css=${within}` : undefined;
    }
    /**
     * How a `within` was read, for a target that was not found in it: the containers it named, and how many visible
     * matches of the target lie outside them. Only on that failure path.
     */
    async withinRead(within, t, intent, frame) {
        const scopes = await this.scopesFor(frame).catch(() => [[]]);
        let boxes = 0;
        let outside = 0;
        for (const chain of scopes) {
            const sc = this.scope(chain);
            boxes += await this.box(sc, within).loc.filter({ visible: true }).count().catch(() => 0);
            if (!outside) {
                for (const [loc] of this.candidates(sc, t, intent)) {
                    outside = await loc.filter({ visible: true }).count().catch(() => 0);
                    if (outside)
                        break;
                }
            }
        }
        const read = /^e\d+$/.test(within) ? `read as the element ${within}${boxes ? '' : ', which is not shown now'}`
            : /^testid=/.test(within) || RAW_SELECTOR.test(within) ? `read as a selector: ${boxes ? `${boxes} shown` : 'nothing shown matches it'}`
                : `read as the row, card or section that shows that text: ${boxes ? `${boxes} shown` : 'nothing shows that text'}`;
        return `${read}${outside ? `; ${outside} visible match${outside === 1 ? '' : 'es'} outside it` : ''}`;
    }
    /** The texts of the containers a `within` names, per frame (expect_text without a target). Empty: no such container. */
    async withinTexts(within, frame, lines = false) {
        const out = [];
        for (const chain of await this.scopesFor(frame)) {
            // read as the whole page is read (deepTextInPage): a line in pieces is one text, two blocks never one word
            const texts = await this.box(this.scope(chain), within).loc.evaluateAll(deepTextInPage, lines ? { lines: true } : undefined).then((x) => x).catch((e) => { const bad = invalidSelector(e, within, ' in within'); if (bad)
                throw bad; return []; });
            for (const text of texts)
                out.push({ chain, text });
        }
        return out;
    }
    /**
     * Target strategy k searched inside the container. For a text container that is the innermost row / card / section that
     * shows the text and holds a match: "Delete" within "Invoice 1001" is the Delete of that row, not of the table.
     * The code is the same composition, so replay and an exported spec search the same container.
     */
    inside(sc, pre, within, t, intent, k) {
        const q = JSON.stringify;
        // the strategy inside has / hasNot comes from the page (relative to the container; no frame chain allowed there),
        // in the code too: `page.getByRole(…)` inside a filter is valid for a frame's container
        const [innerLoc, innerCode] = this.candidates(this.page, t, intent)[k];
        let boxCode;
        const { loc: boxLoc, record } = this.box(sc, within, innerLoc);
        if (/^e\d+$/.test(within))
            boxCode = `${pre}.locator(${q(record.replace(/^css=/, ''))})`;
        else if (/^testid=/.test(within))
            boxCode = `${pre}.getByTestId(${q(within.slice(7))})`;
        else if (RAW_SELECTOR.test(within))
            boxCode = `${pre}.locator(${q(within.replace(/^css=/, ''))})`;
        else {
            const nested = `page.locator(${q(CONTAINERS)}).filter({ hasText: ${q(within)} })`;
            boxCode = `${pre}.locator(${q(CONTAINERS)}).filter({ hasText: ${q(within)} }).filter({ has: ${innerCode} })` +
                `.filter({ hasNot: ${nested}.filter({ has: ${innerCode} }) })` +
                `.filter({ hasNot: page.locator(${q(ITEMS)}).filter({ hasNotText: ${q(within)} }).filter({ has: ${innerCode} }) })`;
        }
        const target = this.candidates(boxLoc, t, intent)[k];
        return { loc: target[0], code: boxCode + target[1].slice(4), record };
    }
    /**
     * Target of an upload step. `input` true: a file input (or its label) that takes the files directly. false: a visible
     * element, such as a styled button or a drop zone, whose click opens the file picker.
     *  - no target           -> the page's only file input (waits for one to appear; several are listed)
     *  - ref "e12"           -> that element (the snapshot also lists hidden file inputs)
     *  - selector or label   -> a file input it names, also a hidden one: styled upload widgets hide the real input
     *  - anything else       -> the visible element, resolved like a click target
     */
    async resolveUpload(target, timeout = DEFAULT_TIMEOUT, frame) {
        const isInput = (loc) => loc.evaluate((el) => (el.tagName === 'INPUT' && el.type === 'file') || el.control?.type === 'file').catch(() => false);
        const t = target?.trim();
        const fr = (c) => (c.length ? c : undefined);
        if (t && /^e\d+$/.test(t)) {
            const r = await this.resolve(t, 'click', timeout, frame);
            return { ...r, input: await isInput(r.loc) };
        }
        const FILE = 'input[type=file]';
        const strict = this.strictNow ?? this.cfg?.strictLocators ?? false;
        const deadline = Date.now() + timeout;
        const q = JSON.stringify;
        // File inputs the target names, visible or not; without a target, every file input. Exact label matches in every
        // frame come before loose ones, as in resolve(). The recorded code keeps the file-input filter, so an exported spec
        // picks the same element.
        const direct = async () => {
            const scopes = await this.scopesFor(frame);
            const passes = t && !/^(testid=|css=|xpath=|#|\[|\.|\/\/)/.test(t) ? [true, false] : [true];
            for (const exact of passes) {
                const hits = [];
                for (const chain of scopes) {
                    const sc = this.scope(chain);
                    const pre = Session.codePrefix(chain);
                    const file = sc.locator(FILE);
                    const fileCode = `${pre}.locator(${q(FILE)})`;
                    // inside .and() the file-input filter is built from the page: Playwright allows no frame chain there
                    const rel = this.page.locator(FILE);
                    const relCode = `page.locator(${q(FILE)})`;
                    const [loc, code] = !t ? [file, fileCode]
                        : /^testid=/.test(t) ? [sc.getByTestId(t.slice(7)).and(rel), `${pre}.getByTestId(${q(t.slice(7))}).and(${relCode})`]
                            : /^(css=|xpath=|#|\[|\.|\/\/)/.test(t) ? [sc.locator(t.replace(/^css=/, '')).and(rel), `${pre}.locator(${q(t.replace(/^css=/, ''))}).and(${relCode})`]
                                : exact ? [sc.getByLabel(t, { exact: true }).and(rel), `${pre}.getByLabel(${q(t)}, { exact: true }).and(${relCode})`]
                                    : [sc.getByLabel(t).and(rel), `${pre}.getByLabel(${q(t)}).and(${relCode})`];
                    const n = await loc.count().catch(() => 0);
                    if (n)
                        hits.push({ loc, code, chain, n });
                }
                if (hits.length)
                    return hits;
            }
            return [];
        };
        if (!t) {
            for (;;) {
                const hits = await direct();
                const total = hits.reduce((a, h) => a + h.n, 0);
                if (total === 1)
                    return { loc: hits[0].loc.first(), code: hits[0].code, frame: fr(hits[0].chain), input: true };
                if (total > 1) {
                    const names = [];
                    for (const h of hits)
                        names.push(...await h.loc.evaluateAll((els) => els.map((el) => {
                            const lab = (el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.name || el.id || '').replace(/\s+/g, ' ').trim();
                            return lab ? JSON.stringify(lab.slice(0, 40)) : '(unnamed)';
                        })).catch(() => []));
                    throw new Error(`${total} file inputs on the page: ${names.slice(0, 6).join(', ')}${total > 6 ? ', …' : ''}. Choose one with target`);
                }
                if (Date.now() >= deadline)
                    throw new Error('no file input on the page. Give the element that opens the file picker as target');
                await sleep(100);
            }
        }
        // Until the deadline: a file input the target names (it may be added late, and hidden), else a visible element.
        for (;;) {
            const hits = await direct();
            if (hits.length) {
                const h = hits[0];
                if (h.n > 1 && strict)
                    throw new AmbiguousTargetError(`"${t}" matches ${h.n} file inputs and strict mode will not pick one. Use a ref from the snapshot`);
                return { loc: h.loc.first(), record: t, code: h.n > 1 ? `${h.code}.first()` : h.code, frame: fr(h.chain), input: true };
            }
            try {
                const r = await this.resolve(t, 'click', Math.min(300, Math.max(1, deadline - Date.now())), frame);
                return { ...r, input: await isInput(r.loc) };
            }
            catch (e) {
                if (e instanceof AmbiguousTargetError || (e instanceof TargetResolutionError && !e.retry) || Date.now() >= deadline)
                    throw e;
            }
        }
    }
    /**
     * Stamps refs on the first matches and describes them compactly, so the caller can retry with an exact ref.
     * mode: strict (strict mode), guard (a destructive label without strict mode), within (still several inside the container).
     */
    /**
     * Among several visible matches, the first one a person has in view, when the first match is out of view. Undefined
     * when the first match is in view; `i` -1 when none is (the caller then looks whether the first lies outside the page).
     * In view: the centre of the element is inside the viewport and inside every parent that cuts its content off (a
     * scroller, a clipping box), or the element is what is painted at its centre. The second test keeps an element that a
     * clipping parent does not cut off at all (an absolutely placed menu) from being taken for hidden.
     */
    async firstInView(v) {
        return v.evaluateAll((els) => {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const inView = (el) => {
                const r = el.getBoundingClientRect();
                const x = r.left + r.width / 2;
                const y = r.top + r.height / 2;
                if (!r.width || !r.height || x < 0 || y < 0 || x >= vw || y >= vh)
                    return false;
                let cut = false;
                // parents across shadow roots too: a carousel may hold its slides in one
                const up = (e) => e.parentElement ?? (e.getRootNode().host ?? null);
                for (let p = up(el); p && !cut; p = up(p)) {
                    const cs = getComputedStyle(p);
                    const cx = cs.overflowX !== 'visible';
                    const cy = cs.overflowY !== 'visible';
                    if (!cx && !cy)
                        continue;
                    const b = p.getBoundingClientRect();
                    cut = (cx && (x < b.left || x >= b.right)) || (cy && (y < b.top || y >= b.bottom));
                }
                if (!cut)
                    return true;
                const root = el.getRootNode();
                const hit = (typeof root.elementFromPoint === 'function' ? root : document).elementFromPoint(x, y);
                return !!hit && (hit === el || el.contains(hit));
            };
            // never a field's value: its label or placeholder
            const name = (el) => String(el.getAttribute('aria-label')
                || (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ? el.labels?.[0]?.textContent || el.getAttribute('placeholder') : el.innerText)
                || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
            const some = els.slice(0, 200);
            if (!some.length || inView(some[0]))
                return undefined;
            const seen = some.map((el, i) => (inView(el) ? i : -1)).filter((i) => i > 0);
            return seen.length ? { i: seen[0], inView: seen.length, name: name(some[seen[0]]), first: name(some[0]) } : { i: -1, inView: 0, name: '', first: name(some[0]) };
        }).catch(() => undefined);
    }
    /** How many different record containers (rows, list items, articles, cards) hold the visible matches; 0 or 1 = one place. */
    async distinctContainers(v) {
        return v.evaluateAll((els, sel) => {
            const boxes = new Set();
            for (const el of els.slice(0, 50)) {
                const b = el.closest(sel);
                if (b)
                    boxes.add(b);
            }
            return boxes.size;
        }, ROWS).catch(() => 0);
    }
    async describeAmbiguous(v, n, t, chain, mode = 'strict') {
        let items = [];
        try {
            items = await v.evaluateAll((els, base) => {
                const w = window;
                w.__fq = w.__fq || { n: 0 };
                w.__fq.n = Math.max(w.__fq.n, base);
                const clean = (s, max) => (s || '').replace(/\s+/g, ' ').trim().slice(0, max);
                const cssPath = (el) => {
                    const path = [];
                    let cur = el;
                    while (cur && cur.nodeType === 1 && path.length < 8) {
                        if (cur.id) {
                            path.unshift('#' + CSS.escape(cur.id));
                            break;
                        }
                        const tag = cur.tagName.toLowerCase();
                        const p = cur.parentElement;
                        const self = cur;
                        const sib = p ? Array.from(p.children).filter((c) => c.tagName === self.tagName) : [self];
                        path.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(self) + 1})` : tag);
                        cur = p;
                    }
                    return path.join(' > ');
                };
                return els.slice(0, 5).map((el) => {
                    let ref = el.getAttribute('data-fq');
                    if (!ref) {
                        ref = 'e' + (++w.__fq.n);
                        el.setAttribute('data-fq', ref);
                    }
                    const box = el.closest('li,tr,section,article,form,fieldset,[role=row],[role=listitem],.card');
                    return { ref, role: el.getAttribute('role') || el.tagName.toLowerCase(), text: clean(el.innerText || el.getAttribute('aria-label') || (el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.getAttribute('type') || '') ? el.value : el.getAttribute('placeholder')), 40), near: clean(box?.innerText, 60), hint: cssPath(el) };
                });
            }, this.refBase);
        }
        catch { /* the page changed while describing: report the count only */ }
        for (const it of items) {
            this.refBase = Math.max(this.refBase, Number(it.ref.slice(1)) || 0);
            this.hints.set(it.ref, { hint: it.hint, code: `page.locator(${JSON.stringify(it.hint)})`, frame: chain.length ? chain : undefined, gen: this.docGen });
        }
        const list = items.map((i) => `${i.ref} ${i.role} ${JSON.stringify(oneLine(i.text, 40))}${i.near && i.near !== i.text ? ` in ${JSON.stringify(oneLine(i.near, 60))}` : ''}`).join(' | ');
        const more = n > items.length ? ` | … ${n - items.length} more` : '';
        if (mode === 'guard')
            return `Not executed: "${t}" matches ${n} elements and fastqa does not guess the target of a destructive action. Use within or a ref: ${list}${more}`;
        if (mode === 'rows')
            return `Not executed: "${t}" matches ${n} elements in different rows or cards, and fastqa does not guess which record to change. Use within or a ref: ${list}${more}`;
        if (mode === 'kind')
            return `Not executed: "${t}" is a kind of control, and ${n} are shown: fastqa does not guess which one. Use its name or a ref: ${list}${more}`;
        if (mode === 'within')
            return `Not executed: "${t}" still matches ${n} elements inside the container. Use a narrower within or a ref: ${list}${more}`;
        return `"${t}" matches ${n} elements and strict mode will not pick one. Use a ref: ${list}${more}`;
    }
    /**
     * The strategies a target is looked up by, in order: [locator, its code, exact (counts in the first pass; by default
     * read from the code), note (said on the step's line when this strategy found it)]. Three forms besides a name are
     * understood, each told from the target's text alone, so an ordinary target gets the same strategies as before and no
     * extra lookup: a regular expression (/…/flags), a line copied from the listing (button "Products"), and one lowercase
     * word that is an element name (main, some-widget) or a kind of control (combobox), taken as that element, or as the
     * only control of that kind shown, only when nothing has it as its exact name.
     */
    candidates(sc, t, intent) {
        if (/^testid=/.test(t)) {
            const id = t.slice(7);
            return [[sc.getByTestId(id), `page.getByTestId(${JSON.stringify(id)})`]];
        }
        if (/^(css=|xpath=|role=|text=|#|\[|\.|\/\/)/.test(t)) {
            const sel = t.replace(/^css=/, '');
            return [[sc.locator(sel), `page.locator(${JSON.stringify(sel)})`]];
        }
        const re = regexTarget(t);
        if (re)
            return regexCandidates(sc, re, intent);
        const s = JSON.stringify(t);
        const c = [];
        const line = listingLine(t);
        const VALUE_ROLES = ['checkbox', 'radio', 'switch', 'progressbar', 'meter', 'slider', 'spinbutton'];
        if (intent === 'fill' || intent === 'value') {
            c.push([sc.getByLabel(t, { exact: true }), `page.getByLabel(${s}, { exact: true })`], [sc.getByPlaceholder(t, { exact: true }), `page.getByPlaceholder(${s}, { exact: true })`], [sc.getByRole('textbox', { name: t, exact: true }), `page.getByRole('textbox', { name: ${s}, exact: true })`], [sc.getByRole('combobox', { name: t, exact: true }), `page.getByRole('combobox', { name: ${s}, exact: true })`]);
            // a control whose value is a state or a number, named by its text or label (a switch "Night mode", a progress bar)
            if (intent === 'value')
                for (const r of VALUE_ROLES)
                    c.push([sc.getByRole(r, { name: t, exact: true }), `page.getByRole('${r}', { name: ${s}, exact: true })`]);
            if (line)
                c.push(this.lineCandidate(sc, line));
            if (KIND_WORDS.has(t))
                c.push(kindCandidate(sc, t));
            // loose, the nearest first: the whole label in another letter case ("email" is "Email", not "Confirm email")
            const { whole, W } = nearPatterns(t);
            c.push([sc.getByLabel(whole), `page.getByLabel(${W})`, NEARER], [sc.getByPlaceholder(whole), `page.getByPlaceholder(${W})`, NEARER], [sc.getByLabel(t), `page.getByLabel(${s})`], [sc.getByPlaceholder(t), `page.getByPlaceholder(${s})`]);
        }
        else {
            const roles = ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'switch', 'option', 'combobox'];
            for (const r of roles)
                c.push([sc.getByRole(r, { name: t, exact: true }), `page.getByRole('${r}', { name: ${s}, exact: true })`]);
            c.push([sc.getByLabel(t, { exact: true }), `page.getByLabel(${s}, { exact: true })`]);
            c.push([sc.getByText(t, { exact: true }), `page.getByText(${s}, { exact: true })`]);
            // the snapshot names a control by its title before its text (<button title="Lift hours">Lift closed</button>), and
            // the accessible name is the text: the name the snapshot shows must find it too
            c.push([sc.getByTitle(t, { exact: true }), `page.getByTitle(${s}, { exact: true })`]);
            // a line copied from the listing, then an element name: after every exact match of the whole target, before any loose one
            if (line)
                c.push(this.lineCandidate(sc, line));
            if (ELEMENT_NAME.test(t) && (t.includes('-') || STRUCTURAL.has(t))) {
                c.push([sc.locator(t), `page.locator(${s})`, { exact: true, note: `taken as the <${t}> element: nothing has that name` }]);
            }
            if (KIND_WORDS.has(t))
                c.push(kindCandidate(sc, t));
            // Loose matches, the nearest first, so that a name which only contains the target is the last resort: the whole
            // name or text in another letter case ("White" is the option the page shows as "White" and holds as "white", not
            // the button "Add Whiteboard to basket"), then a name that has the target as a word, then one that has it anywhere.
            const { whole, W, word, D } = nearPatterns(t);
            for (const [re, code] of [[whole, W], [word, D]]) {
                for (const r of ['button', 'link'])
                    c.push([sc.getByRole(r, { name: re }), `page.getByRole('${r}', { name: ${code} })`, NEARER]);
                c.push([sc.getByText(re), `page.getByText(${code})`, NEARER]);
            }
            for (const r of ['button', 'link'])
                c.push([sc.getByRole(r, { name: t }), `page.getByRole('${r}', { name: ${s} })`]);
            c.push([sc.getByText(t), `page.getByText(${s})`]);
        }
        return c;
    }
    /** A listing line's control: by role and exact name (a name the listing cut with "…" by its start), or by its text. */
    lineCandidate(sc, l) {
        const q = JSON.stringify;
        const clipped = l.name.endsWith('…');
        const name = clipped ? l.name.slice(0, -1) : l.name;
        const ex = clipped ? '' : ', exact: true';
        const h = /^h([1-6])$/.exec(l.role);
        if (h)
            return [sc.getByRole('heading', { name, level: Number(h[1]), exact: !clipped }), `page.getByRole('heading', { name: ${q(name)}, level: ${h[1]}${ex} })`];
        if (l.role === 'file')
            return [sc.getByLabel(name, { exact: !clipped }).and(this.page.locator('input[type=file]')), `page.getByLabel(${q(name)}${clipped ? '' : ', { exact: true }'}).and(page.locator("input[type=file]"))`];
        if (LINE_ROLES.has(l.role))
            return [sc.getByRole(l.role, { name, exact: !clipped }), `page.getByRole('${l.role}', { name: ${q(name)}${ex} })`];
        // a status, an alert, a dialog or a control without a role of its own is listed with its text
        return [sc.getByText(name, { exact: !clipped }), `page.getByText(${q(name)}${clipped ? '' : ', { exact: true }'})`];
    }
    /**
     * What every screenshot hides: password fields that hold a value, plus privacy.maskSelectors. An empty password field
     * has nothing to hide and stays as the page draws it. `note` says whose the boxes are, so a reader never takes one for
     * the page's own rendering (empty when nothing is covered). A screenshot can still show other secrets.
     */
    async screenshotMask(o = {}) {
        const page = this.page;
        if (!page)
            return { mask: [], maskColor: MASK_COLOR, note: '', layer: 'absent' };
        // every capture asks here first: what the headed indicator shows is gone before any image is taken, and is back
        // when the call has ended (index.ts indicate)
        // (a session that never drew one answers at once). Not confirmed: the image is not called free of it
        // a page that holds its main thread can be neither asked nor captured: the capture is given up (PageNotAnswering)
        // after the wait of a step, and never taken without its covers
        const layer = (await pageRead(page, 'the page for a screenshot', () => this.indicator.clear(page))) ? 'absent' : 'unknown';
        const own = layer === 'unknown' ? "FastQA's own indicator of visual targeting (a teal glow at the edges, a cursor, a small label) could not be confirmed gone before this capture and may be in the image: it is not part of the page" : '';
        const shown = (l) => l.evaluateAll((els) => els.filter((e) => e.getClientRects().length).length).catch(() => 0);
        const pw = page.locator('input[type=password]');
        // only the positions leave the page, never a value; when the page cannot be asked, every password field is covered
        // `every` (a visual frame): every password field, found at the moment of the capture and not by a place in a list
        // that was read before it, so one that appears or is filled in between is covered as well
        const custom = (this.cfg?.privacy.maskSelectors ?? []).map((s) => page.locator(s));
        const { filled, customShown, pwCount } = await pageRead(page, 'the page for a screenshot', async () => {
            const filled = o.every ? undefined : await pw.evaluateAll((els) => els.flatMap((e, i) => (e.value && e.getClientRects().length ? [i] : []))).catch(() => undefined);
            const customShown = (await Promise.all(custom.map(shown))).reduce((a, b) => a + b, 0);
            return { filled, customShown, pwCount: filled ? filled.length : await shown(pw) };
        });
        const parts = [
            pwCount ? `${pwCount} ${filled ? 'filled ' : ''}password field${pwCount === 1 ? '' : 's'}` : '',
            customShown ? `${customShown} element${customShown === 1 ? '' : 's'} from privacy.maskSelectors` : '',
        ].filter(Boolean);
        const n = pwCount + customShown;
        return {
            mask: [...(filled ? filled.map((i) => pw.nth(i)) : [pw]), ...custom], maskColor: MASK_COLOR,
            note: [n ? `privacy: ${parts.join(' and ')} ${n === 1 ? 'is covered by a grey box' : 'are covered by grey boxes'} in screenshots; ${n === 1 ? 'the box is' : 'the boxes are'} FastQA's, not part of the page` : '', own].filter(Boolean).join('\n'),
            layer,
        };
    }
    takeEvidence() {
        const e = this.evidence;
        this.evidence = { console: [], pageErrors: [], failedRequests: [] };
        return e;
    }
}
function push(arr, s) { if (arr.length < 50)
    arr.push(s.slice(0, 300)); }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Targets written as Playwright selectors (raw), as opposed to the text of a control (semantic). */
const RAW_SELECTOR = /^(testid=|css=|xpath=|role=|text=|#|\[|\.|\/\/)/;
/** A loose strategy that is a nearer form of a later one (the whole name, the target as a word): what it finds, the later one finds too. */
const NEARER = { exact: false, narrower: true };
/** Whether a strategy counts as an exact match (the first pass of Session.resolve). */
const exactCand = (c) => c[2]?.exact ?? /exact: true|getByTestId|page\.locator/.test(c[1]);
/**
 * A plain target as two patterns in any letter case, for the loose strategies: the whole name or text (`whole`), and the
 * target as a word, not as a part of a longer one (`word`); `W` and `D` are the two as written in exported code. White
 * space in the target stands for any white space.
 */
function nearPatterns(t) {
    const body = t.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const whole = new RegExp(`^\\s*${body}\\s*$`, 'i');
    // \b where the target begins and ends with an ASCII letter or digit: it means the same there and reads well in an
    // exported spec; otherwise "no letter or digit of any script beside it" (\b knows only ASCII letters)
    const s = t.trim();
    const word = /^[A-Za-z0-9]/.test(s) && /[A-Za-z0-9]$/.test(s) ? new RegExp(`\\b${body}\\b`, 'i') : new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
    return { whole, W: String(whole), word, D: String(word) };
}
/**
 * A target written as a regular expression, /…/flags (// starts XPath). Undefined for any other target. A pattern that
 * is not valid is a final error: it can never match, and waiting for it would end in a false "not found".
 */
function regexTarget(t) {
    const m = /^\/(?!\/)([\s\S]+)\/([dgimsuyv]*)$/.exec(t);
    if (!m)
        return undefined;
    try {
        return new RegExp(m[1], m[2].replace(/[gy]/g, ''));
    }
    catch (e) {
        throw new TargetResolutionError(`target ${JSON.stringify(t)} is not a valid regular expression (${String(e.message).replace(/^Invalid regular expression: /, '')}). Fix it, or write the text without the surrounding slashes`);
    }
}
/** A regular expression matched against the same names and texts a plain target is matched against; every one counts as asked for. */
function regexCandidates(sc, re, intent) {
    const r = String(re);
    const c = [];
    const ex = { exact: true };
    const role = (x) => c.push([sc.getByRole(x, { name: re }), `page.getByRole('${x}', { name: ${r} })`, ex]);
    if (intent === 'fill' || intent === 'value') {
        c.push([sc.getByLabel(re), `page.getByLabel(${r})`, ex], [sc.getByPlaceholder(re), `page.getByPlaceholder(${r})`, ex]);
        for (const x of ['textbox', 'combobox', ...(intent === 'value' ? ['checkbox', 'radio', 'switch', 'progressbar', 'meter', 'slider', 'spinbutton'] : [])])
            role(x);
    }
    else {
        for (const x of ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'switch', 'option', 'combobox'])
            role(x);
        c.push([sc.getByLabel(re), `page.getByLabel(${r})`, ex], [sc.getByText(re), `page.getByText(${r})`, ex], [sc.getByTitle(re), `page.getByTitle(${r})`, ex]);
    }
    return c;
}
/** Roles a listing line can name that a role locator finds by name. */
const LINE_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'option', 'slider', 'spinbutton', 'tab', 'menuitem', 'heading']);
/**
 * A role the listing names, written alone as the target ("combobox", for a control that has no name to give): the only
 * control of that kind shown, taken when nothing has the word as its exact name. Several of the kind are never guessed.
 */
const KIND_WORDS = new Set([...LINE_ROLES].filter((r) => r !== 'heading'));
const kindCandidate = (sc, role) => [sc.getByRole(role), `page.getByRole('${role}')`, { exact: true, only: true, note: `taken as the only ${role} shown: nothing has that name` }];
/** Words the listing begins a line with besides those roles: a heading level, a message, a file input. */
const LINE_WORDS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'status', 'alert', 'dialog', 'file']);
/**
 * A line copied from the listing: `button "Products"`, also with its ref in front (`e12 button "Products"`) and what
 * the listing prints after the name (`[expanded]`, `="value"`). The first word must be one the listing uses: a role, or
 * the tag a control without a role of its own is listed by. Undefined for any other target.
 */
function listingLine(t) {
    const m = /^(?:e\d+\s+)?([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\s+"((?:[^"\\]|\\.)+)"(?:\s[\s\S]*)?$/.exec(t);
    if (!m || !(LINE_ROLES.has(m[1]) || LINE_WORDS.has(m[1]) || looksLikeSelector(m[1])))
        return undefined;
    try {
        return { role: m[1], name: JSON.parse(`"${m[2]}"`) };
    }
    catch {
        return undefined;
    }
}
/** One lowercase word that can be an element name. */
const ELEMENT_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Element names that mark a part of the page, taken as the element when nothing has the word as its name. Custom element names (with a hyphen) are too. */
const STRUCTURAL = new Set(['main', 'nav', 'header', 'footer', 'aside', 'section', 'article', 'form', 'table', 'dialog', 'body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
/** Roles a role locator understands (the snapshot's own "file" is not one). */
const ARIA_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'option', 'slider', 'spinbutton', 'tab', 'menuitem', 'heading', 'dialog']);
/** A recorded selector that only says where an element was (nth-of-type path), not what it is. */
const positional = (hint) => !/^(\[data-|#|role=)/.test(hint);
/**
 * Runs in the page (serialized): the row, list item or card an element sits in, and a selector for that row from a stable
 * attribute (a test id, a data id or key, or an id that is not generated) that names one element only. No row text is
 * used: it can hold personal data, and it changes when the record does.
 */
function rowAnchorInPage(el, rows) {
    const box = el.closest(rows);
    if (!box)
        return { row: false };
    const root = el.getRootNode();
    const one = (sel) => { try {
        return root.querySelectorAll(sel).length === 1;
    }
    catch {
        return false;
    } };
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'data-id', 'data-key', 'data-row-key', 'data-rowid', 'data-item-id', 'data-record-id']) {
        const v = box.getAttribute(a);
        if (v && v.length <= 80) {
            const sel = `[${a}=${JSON.stringify(v)}]`;
            if (one(sel))
                return { row: true, anchor: sel };
        }
    }
    const id = box.getAttribute('id');
    // generated ids (React useId, framework counters) change between renders
    if (id && id.length <= 80 && !/^[:«]|^(ember|mui-|react-|radix-|headlessui-)/i.test(id)) {
        const sel = `#${CSS.escape(id)}`;
        if (one(sel))
            return { row: true, anchor: sel };
    }
    return { row: true };
}
/**
 * Runs in the page (serialized): an element as the snapshot names it, its role and name, for the line that says what a
 * loose match took (button "Open chat"). Never a field's value: its label or placeholder.
 */
function nameInPage(el) {
    const e = el;
    const tag = el.tagName.toLowerCase();
    const type = String(e.type || '').toLowerCase();
    const pressable = tag === 'input' && /^(button|submit|reset|image)$/.test(type);
    const implicit = { a: el.hasAttribute('href') ? 'link' : '', button: 'button', summary: 'button', select: 'combobox', textarea: 'textbox', option: 'option', progress: 'progressbar', meter: 'meter', img: 'img', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading' };
    const role = el.getAttribute('role') || (tag === 'input' ? (/^(checkbox|radio)$/.test(type) ? type : pressable ? 'button' : type === 'range' ? 'slider' : type === 'number' ? 'spinbutton' : 'textbox') : implicit[tag]) || 'text';
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim();
    const field = /^(input|textarea|select)$/.test(tag) && !pressable;
    // text in the flat tree: a label that comes through a slot (<button><slot></slot></button>) is not in innerText
    const flat = (n) => {
        if (n.nodeType === 3)
            return n.textContent || '';
        if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName))
            return '';
        const x = n;
        const slot = x.tagName === 'SLOT' ? x.assignedNodes() : [];
        return Array.from(x.shadowRoot ? x.shadowRoot.childNodes : slot.length ? slot : x.childNodes, flat).join('');
    };
    const text = field || pressable ? '' : e.innerText || flat(el);
    const name = el.getAttribute('aria-label') || by || (field ? e.labels?.[0]?.textContent || el.getAttribute('placeholder') : pressable ? e.value : text) || el.getAttribute('title') || el.getAttribute('alt') || '';
    const n = String(name).replace(/\s+/g, ' ').trim();
    return `${role} ${JSON.stringify(n.length > 40 ? n.slice(0, 39) + '…' : n)}`;
}
/** The number in a request id ("R-12" -> 12): ids are given in the order requests start. */
export const seqOf = (rid) => Number(rid.slice(2)) || 0;
/** A hint as a recorded target: a positional path gets css= so a replay reads it as a selector, not as text. */
const recordOf = (hint) => (RAW_SELECTOR.test(hint) ? hint : `css=${hint}`);
/** Rows of a list or table: an item a text-based `within` must not reach into when it does not show the text. */
const ITEMS = 'tr,[role=row],li,[role=listitem],article,[role=article],[class*=card],[class*=Card]';
/**
 * Elements with this role and accessible name (the snapshot clips long names with "…": then a prefix match). `page`
 * builds the part that goes inside .and(), where Playwright allows no frame chain.
 */
function identityLocator(sc, id, page) {
    const clipped = id.name.endsWith('…');
    const name = clipped ? id.name.slice(0, -1) : id.name;
    if (!name)
        return undefined;
    if (id.role === 'file')
        return sc.getByLabel(name, { exact: !clipped }).and(page.locator('input[type=file]'));
    if (!ARIA_ROLES.has(id.role))
        return undefined;
    let loc = sc.getByRole(id.role, { name, exact: !clipped });
    for (const f of otherForms(id.role))
        loc = loc.or(formLocator(sc, f, name, clipped, page));
    return loc;
}
const OTHER_FORMS = {
    textbox: [{ role: 'spinbutton', tag: 'input' }, { role: 'combobox', tag: 'input' }],
    searchbox: [{ role: 'combobox', tag: 'input' }],
    combobox: [{ role: 'listbox', tag: 'select' }],
    button: [{ tag: 'summary' }],
};
const otherForms = (role) => OTHER_FORMS[role] ?? [];
const formLocator = (sc, f, name, clipped, page) => ('role' in f ? sc.getByRole(f.role, { name, exact: !clipped }) : sc.getByText(name, { exact: !clipped })).and(page.locator(f.tag));
/** The same identity as a replayable selector and as export code. */
function identitySelector(id) {
    const q = JSON.stringify;
    const clipped = id.name.endsWith('…');
    const name = clipped ? id.name.slice(0, -1) : id.name;
    // the same form as the snapshot's own role hints (role=…[name="…"])
    return { record: `role=${id.role}[name=${q(name)}]`, code: `page.getByRole(${q(id.role)}, { name: ${q(name)}${clipped ? '' : ', exact: true'} })` };
}
/**
 * The identity as a selector that finds the control in the page as it is now: under the role the browser gives it,
 * when that is another one than the snapshot's (see OTHER_FORMS). A recording of it is then one a replay can find.
 */
async function identitySelectorIn(sc, id, page) {
    const plain = identitySelector(id);
    const forms = otherForms(id.role);
    if (!forms.length)
        return plain;
    const q = JSON.stringify;
    const clipped = id.name.endsWith('…');
    const name = clipped ? id.name.slice(0, -1) : id.name;
    if (await sc.getByRole(id.role, { name, exact: !clipped }).count().catch(() => 1))
        return plain;
    for (const f of forms) {
        if (!(await formLocator(sc, f, name, clipped, page).count().catch(() => 0)))
            continue;
        if ('role' in f)
            return identitySelector({ ...id, role: f.role });
        const css = `${f.tag}:${clipped ? 'has-text' : 'text-is'}(${q(name)})`;
        return { record: `css=${css}`, code: `page.locator(${q(css)})` };
    }
    return plain;
}
/** Longest the making of a session's context and page waits for the driver, and for the context to close when it is given up. */
const SETUP_MAX_MS = 30_000;
const SETUP_CLOSE_MS = 2_000;
/** The making of a session's context and page was given up: the browser went away under it, or did not answer. */
class SetUpEnded extends Error {
}
/**
 * `p`, the making of a session's context and page, ended when the browser goes away under it or does not answer in
 * SETUP_MAX_MS. A browser that crashes, or whose process is ended, while a page is being made leaves that call of the
 * driver unanswered for good: without this the open waits for ever, and every later call of its lane behind it.
 */
function whileBrowser(b, p) {
    return new Promise((resolve, reject) => {
        const end = (settle) => { clearTimeout(timer); b.off('disconnected', gone); settle(); };
        const gone = () => end(() => reject(new SetUpEnded('the browser closed while the page was being opened (it crashed, or its process was ended): open again')));
        const timer = setTimeout(() => end(() => reject(new SetUpEnded(`the browser did not answer for ${SETUP_MAX_MS / 1000} s while the page was being opened: open again`))), SETUP_MAX_MS);
        b.once('disconnected', gone);
        p.then((v) => end(() => resolve(v)), (e) => end(() => reject(e)));
        if (!b.isConnected())
            gone();
    });
}
/** Longest `close` waits for the browser process to exit. */
export const CLOSE_MAX_MS = 10_000;
/** After the browser process has exited: how long `close` still waits for Playwright's own cleanup. */
export const CLOSE_GRACE_MS = 2_000;
/** Waits for `p`, but not longer than `ms`. Never rejects; true when `p` settled in time. */
export function within(p, ms) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), Math.max(0, ms));
        const done = () => { clearTimeout(timer); resolve(true); };
        p.then(done, done);
    });
}
function deviceProfile(devices, name) {
    const key = Object.keys(devices).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key)
        throw new Error(`Unknown device "${name}". Examples: "iPhone 13", "Pixel 7", "iPad Mini", "Galaxy S9+".`);
    const { defaultBrowserType, ...profile } = devices[key];
    return profile;
}
/**
 * Closes a browser process and answers when it is gone: 'closed', or 'pending' if it had not exited when the time was up
 * (see Session.close). Never rejects; nothing is waited for longer than maxMs.
 */
export async function closeBrowser(b, o = {}) {
    if (!b)
        return 'closed';
    let exited = !b.isConnected();
    const gone = new Promise((r) => { if (exited)
        r();
    else
        b.once('disconnected', () => { exited = true; r(); }); });
    const whole = b.close().catch(() => { }).then(() => { exited = true; });
    await within(Promise.race([whole, gone.then(() => within(whole, o.graceMs ?? CLOSE_GRACE_MS))]), Math.max(0, o.maxMs ?? CLOSE_MAX_MS));
    return exited ? 'closed' : 'pending';
}
let pw;
/**
 * Playwright, loaded when first needed (FQA-50): it is most of the server's start time (about 0.6 s here), and the
 * handshake does not need it. The server starts loading it once the client has listed the tools (see index.ts), while
 * the model is still thinking, so the first open usually finds it loaded. One load per process, shared by every lane.
 */
export const playwright = () => (pw ??= import('playwright').catch((e) => { pw = undefined; throw e; })); // a failed load is tried again
/** Browsers launch() started as the headless shell for touch sessions because the full Chromium was not there, with the reason. */
const shells = new WeakMap();
/** Why a browser for touch sessions is the headless shell ("full Chromium is not installed"); undefined for every other browser. */
export const shellReason = (b) => (b ? shells.get(b) : undefined);
/** What launch() started: 'bundled' (Playwright's Chromium), 'chrome', 'msedge', 'custom' (a path) or 'cdp'. */
const kinds = new WeakMap();
export const browserKind = (b) => (b ? kinds.get(b) : undefined);
/**
 * FASTQA_CHROME as the name of an installed browser ("chrome", "msedge", "chrome-beta"…), which Playwright finds by
 * itself; undefined for anything else, which is taken as the path of a browser.
 */
export const channelOf = (v) => (/^(chrome|msedge)(-(beta|dev|canary))?$/i.test((v ?? '').trim()) ? v.trim().toLowerCase() : undefined);
/**
 * Why a browser launch() started is the installed Chrome or Edge and not Playwright's Chromium: 'missing' (its file is
 * not on this computer) or the first line of its error. Undefined for every browser that was asked for.
 */
const fallbacks = new WeakMap();
export const fallbackReason = (b) => (b ? fallbacks.get(b) : undefined);
/**
 * True when a session with this device gets the full Chromium (see launch): the device has a touch screen ("iPhone 13")
 * and fastqa starts a headless browser of its own choice. Every other session runs in the browser it always ran in.
 */
export async function wantsFull(device) {
    if (!device || !HEADLESS || env.FASTQA_CDP_URL || env.FASTQA_CHROME)
        return false;
    const { devices } = await playwright();
    const key = Object.keys(devices).find((k) => k.toLowerCase() === device.toLowerCase());
    return !!key && !!devices[key].hasTouch;
}
/**
 * Starts the browser. `full`: for sessions with a touch device (wantsFull), the full Chromium in its headless mode, the
 * browser code Chrome runs. Without a channel Playwright runs headless in the headless shell, another binary, where a
 * touch swipe that ends with a fling never ends its scroll: the page stays where the finger left it, with no momentum,
 * no scroll snap and no scrollend, and a carousel looks stuck between two cards (bench/engine.mjs). Mouse, wheel and
 * scripted scrolling are the same in both, and the full Chromium costs more (about 100 ms per launch and per close,
 * 100 MB, and requests of its own to Google when it starts), so the other sessions keep the shell.
 */
/**
 * The full Chromium has services of its own that call Google when it starts: push messaging (a device check-in and a
 * registration), the list of signed-in accounts and a call to the search site. The headless shell has none of them.
 * Each has a switch for its address: pointed at a closed local port, they fail at once and nothing leaves the computer.
 * Pages are not affected (the switches name the browser's own endpoints, not what a page may load).
 * Measured with a net log (bench/engine.mjs): what is left is one request for the time
 * (clients2.google.com/time, which carries nothing about the session) and, on a computer whose DNS server is a public
 * one that offers DNS over HTTPS (8.8.8.8, 1.1.1.1), the lookups it would send to that server anyway, over HTTPS. Those
 * two can only be turned off with --disable-features, and a second --disable-features replaces Playwright's own list,
 * which changes how pages behave (third-party storage, for one). So they stay, and PRIVACY.md says so.
 */
export const FULL_QUIET = [
    '--gcm-checkin-url=http://127.0.0.1:9/', '--gcm-registration-url=http://127.0.0.1:9/', '--gcm-mcs-endpoint=127.0.0.1:9',
    '--gaia-url=http://127.0.0.1:9', '--google-base-url=http://127.0.0.1:9/',
];
const headlessBrowsers = new WeakSet();
export const knownHeadless = (browser) => headlessBrowsers.has(browser);
export async function launch(full = false, internal = false) {
    const { chromium } = await playwright();
    if (!internal && env.FASTQA_CDP_URL) {
        const b = await chromium.connectOverCDP(env.FASTQA_CDP_URL);
        kinds.set(b, 'cdp');
        return b;
    }
    const headless = internal || HEADLESS;
    const args = ['--disable-dev-shm-usage', '--no-first-run', '--disable-extensions'];
    const tries = [];
    const named = channelOf(env.FASTQA_CHROME);
    const custom = named ? { channel: named } : { executablePath: env.FASTQA_CHROME };
    if (env.FASTQA_CHROME)
        tries.push(custom);
    const fullChromium = { channel: 'chromium', args: [...args, ...FULL_QUIET] };
    if (full && headless)
        tries.push(fullChromium);
    const bundled = {}; // headless: the shell (all that "playwright install --only-shell" installs); headed: the full Chromium
    tries.push(bundled);
    tries.push({ channel: 'chrome' }); // installed Google Chrome
    tries.push({ channel: 'msedge' });
    // Playwright's Chromium that is missing, or older than this Playwright runs, is fetched by the server itself
    // (browsers.ts). A launch waits a bounded time for a download that is running, so the session runs in the browser
    // every other computer runs; after that time it takes the installed one, and the open result says so.
    const exe = exePath(chromium);
    install.ensure(exe);
    await install.wait(INSTALL_WAIT_MS);
    let last;
    let why = '';
    let lack = '';
    let asked = false;
    for (let i = 0; i < tries.length; i++) {
        const t = tries[i];
        try {
            const b = await chromium.launch({ headless, args, ...t });
            if (headless)
                headlessBrowsers.add(b);
            if (full && headless && t === bundled)
                shells.set(b, why);
            kinds.set(b, t === custom ? (named ? named.replace(/-.*/, '') : 'custom') : t === bundled || t === fullChromium ? 'bundled' : String(t?.channel));
            if (t !== custom && t !== bundled && t !== fullChromium && lack && !env.FASTQA_CHROME)
                fallbacks.set(b, lack);
            return b;
        }
        catch (e) {
            last = e;
            const gone = /Executable doesn't exist/.test(String(e));
            if (t === fullChromium)
                why = gone ? 'full Chromium is not installed' : 'full Chromium did not start';
            if (t === bundled) {
                lack = gone ? 'missing' : String(e).split('\n')[0].replace(/^(Error: )?browserType\.launch: /, '').slice(0, 160);
                // the file is not there although its folder looked complete: fetched now, once, and the bundled browser tried again
                if (gone && !asked && install.state.state !== 'running' && install.ensure(exe, true).state === 'running') {
                    asked = true;
                    if ((await install.wait(INSTALL_WAIT_MS)).state === 'done')
                        i--;
                }
            }
        }
    }
    throw new Error(`Could not launch a browser. ${launchHint(install.state, Date.now())} Last error: ${String(last).split('\n')[0]}`);
}
