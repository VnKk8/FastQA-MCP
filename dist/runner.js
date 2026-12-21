import { auditA11y } from './a11y.js';
import { Session, DEFAULT_TIMEOUT, sleep, noteNotAnswering, unansweredRead, pageRead, PageNotAnswering, AmbiguousTargetError, TargetResolutionError, invalidSelector, seqOf, warnLegacyTls, offPageInPage, browserKind } from './session.js';
import { redactor as sharedRedactor } from './privacy/redact.js';
import { dismissCookies, describeOutcome, COOKIE_CHOICES, COOKIE_WAIT_MS, COOKIE_RECHECK_MS } from './cookies.js';
import { prepareUpload, accepts, sendAsBytes, asBytes } from './upload.js';
import { judgeBackend, judgeUi, permissionText, operationOf } from './permissions.js';
import { looksLikeSelector } from './util/selector.js';
import { swipeGesture, swipeLine, movedBefore, movedAfter, movedLine, coastLine, wheelAsked, wheelLine } from './gesture.js';
import { pointerAct } from './moving.js';
import { navigate } from './navigation.js';
import { reachInPage, reachLine } from './reach.js';
import { heldInPage } from './kept.js';
import { pageLeads, fieldsInPage } from './leads.js';
import { buildChain, chainCode, parseChainTarget, openFieldsOnly, openFieldsNote } from './chain.js';
import { pwFirstLine } from './pw-message.js';
import { aim, confirm, sendInput, doneNote, hitWords, releaseHeld, VisualRefusal } from './visual-frame.js';
/** How long an upload step waits for the file picker once its click on an element that is not a file input has landed. */
const CHOOSER_WAIT_MS = 2000;
/** The longest a plain wait (no target) lasts. */
const WAIT_CAP_MS = 10000;
/** What a step of the click family did, for the fact that it was done on a moving control. */
const ACTED = { click: 'clicked', dblclick: 'double-clicked', rightclick: 'right-clicked', hover: 'hovered', check: 'checked', uncheck: 'unchecked' };
/** Steps that read no value: one given to them is refused, never silently ignored. */
const NO_VALUE = /^(click|dblclick|rightclick|hover|check|uncheck)$/;
/** How long a step waits for its target on a raw document (see Session.rawNow), unless it has a timeout of its own. */
const RAW_DOC_WAIT_MS = 1000;
/** How long, once a right-click has landed, its contextmenu event is still awaited: only when it was not seen at once. */
const MENU_LATE_MS = 250;
export const STEP_KINDS = [
    'goto', 'click', 'dblclick', 'rightclick', 'hover', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'wait', 'cookies', 'upload', 'dialog', 'swipe', 'scroll', 'drag', 'back', 'window', 'read', 'pause', 'ask',
    'expect_text', 'expect_no_text', 'expect_url', 'expect_title', 'expect_value',
    'expect_visible', 'expect_hidden', 'expect_enabled', 'expect_disabled', 'expect_count',
    'expect_request', 'expect_no_errors', 'expect_accessible', 'expect_permission',
];
/** How long a control that was set is read for again at the end of its batch: it is there or it is not. */
const HELD_READ_MS = 300;
/** A page, for the question whether a control is still on the one it was set on: its address without the fragment. */
const pageKey = (u) => { try {
    const x = new URL(u);
    return x.origin + x.pathname + x.search;
}
catch {
    return u;
} };
/** How long a swipe's effect (a snap, a transition) is waited for once the step settled, before it is read anyway. */
const MOVED_CAP_MS = 1000;
/** Sessions that were told how to drag without coasting (see coastLine): guidance is given once. */
const coastTold = new WeakSet();
const q = JSON.stringify;
/** Steps that search their target (or, for expect_text, the text) inside a `within` container. */
const WITHIN_STEPS = /^(click|dblclick|rightclick|hover|swipe|scroll|check|uncheck|fill|type|select|press|wait|expect_text|expect_no_text|expect_value|expect_visible|expect_hidden|expect_enabled|expect_disabled)$/;
/** Thrown when the tool call was cancelled while a step waited: the step stops, and no later step starts. */
export class CancelledError extends Error {
    constructor() { super('cancelled: no further steps run; what ran before may already have changed data'); }
}
async function poll(signal, check, timeout, interval = 50) {
    const end = Date.now() + timeout;
    do {
        if (signal?.aborted)
            throw new CancelledError();
        // a target that can never be looked up (an invalid selector) is final: waiting would only end in a false answer.
        // So is a page that did not answer: no answer is not the answer that was checked for
        try {
            if (await check())
                return true;
        }
        catch (e) {
            if (e instanceof AmbiguousTargetError || (e instanceof TargetResolutionError && !e.retry) || e instanceof PageNotAnswering)
                throw e; /* otherwise retry */
        }
        await sleep(interval);
    } while (Date.now() < end);
    return false;
}
function matches(actual, expected) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected); // "/api/login" is a path, "/api.*login/i" is a regex
    if (m) {
        try {
            return new RegExp(m[1], m[2]).test(actual);
        }
        catch { /* not a valid regex: substring */ }
    }
    return actual.includes(expected);
}
/**
 * The URL of a request against an expect_request or expect_permission target: as matches() reads it, and a path written
 * with placeholders, as a result names a group of calls ("POST /items/{id}"), matches every path it stands for: each
 * {name} is one segment of the path. A target without braces is matched as before.
 */
function urlMatches(actual, expected) {
    if (matches(actual, expected))
        return true;
    if (!/\{[^/{}?#]+\}/.test(expected))
        return false;
    const src = expected.split(/\{[^/{}?#]+\}/).map((p) => p.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('[^/?#]+');
    try {
        return new RegExp(src).test(actual);
    }
    catch {
        return false;
    }
}
/** Any run of white space (line breaks, tabs, non-breaking spaces) as one space. */
const oneSpace = (s) => s.replace(/\s+/g, ' ');
/**
 * Page text as a person reads it: a line break, a tab or a run of (non-breaking) spaces is one space. Plain text: both
 * sides, trimmed. A regex: the page's text collapsed, or as it is, so that a line
 * anchor (/^Total$/m) still sees the page's own lines. Both rules only ever find more, never less, than a plain search
 * of the raw text: expect_no_text can turn from a pass into a failure here, never the other way.
 */
function textMatches(actual, expected) {
    if (isRe(expected))
        return matches(actual, expected) || matches(oneSpace(actual), expected) || (anchored(expected) && matchesLine(actual, expected));
    const want = oneSpace(expected).trim();
    return oneSpace(actual).includes(want || oneSpace(expected));
}
/**
 * A value written as a regex with ^ or $ (outside a character class, not escaped): the text is then read as lines, and
 * the two stand for the start and the end of a line of the page as well, as an agent that reads listings line by line
 * means them. Without this /^Error/ never matched a line in the middle of a page, and expect_no_text of it passed.
 */
function anchored(expected) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    if (!m)
        return false;
    let cls = false;
    for (let i = 0; i < m[1].length; i++) {
        const ch = m[1][i];
        if (ch === '\\') {
            i++;
            continue;
        }
        if (cls) {
            if (ch === ']')
                cls = false;
            continue;
        }
        if (ch === '[')
            cls = true;
        else if (ch === '^' || ch === '$')
            return true;
    }
    return false;
}
/** The pattern with ^ and $ as the ends of a line (the m flag added), against the text as it is read, line breaks kept. */
function matchesLine(actual, expected) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    try {
        return new RegExp(m[1], m[2].includes('m') ? m[2] : `${m[2]}m`).test(actual);
    }
    catch {
        return false;
    }
}
/**
 * What a pattern matched, with the line it stands in, for the line of an expect_text that passed: a count the agent
 * asked for with /\d+ Results/ is then read from the same result, and a pattern that passed on other words than were
 * meant shows them. At most MATCH_CHARS characters, the match in them; one line. `text`: the text as lines when it has
 * them. Undefined when the pattern is not found in it as it is (it matched across two lines).
 */
const MATCH_CHARS = 80;
function matchedLine(text, expected) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    if (!m)
        return undefined;
    let hit = null;
    try {
        hit = new RegExp(m[1], (anchored(expected) && !m[2].includes('m') ? `${m[2]}m` : m[2]).replace(/[gy]/g, '')).exec(text);
    }
    catch {
        return undefined;
    }
    if (!hit)
        return undefined;
    const from = text.lastIndexOf('\n', hit.index - 1) + 1;
    const end = text.indexOf('\n', hit.index + hit[0].length);
    const line = text.slice(from, end < 0 ? text.length : end);
    const at = hit.index - from;
    // the line in one piece when it fits; else a window around the match, cut at both ends as needed
    const lead = line.length - line.trimStart().length;
    const whole = oneSpace(line).trim();
    if (whole.length <= MATCH_CHARS)
        return whole;
    const start = Math.max(lead, Math.min(at - 20, line.length - MATCH_CHARS));
    const part = oneSpace(line.slice(start, start + MATCH_CHARS)).trim();
    return `${start > lead ? '…' : ''}${part}${start + MATCH_CHARS < line.trimEnd().length ? '…' : ''}`;
}
/** How many lines a failed text check names as the nearest. */
const NEAR_LINES = 3;
/**
 * The lines of the page nearest to a text that was not found, for the failure's line: those that hold the most of its
 * words (three letters or more, any letter case; of a pattern, its literal words), at least half of them, the ones
 * nearest in length first. Each at most MATCH_CHARS characters, around the first of those words.
 * `pool`: the page's text as lines. Empty when the value has no such word or no line holds enough of them.
 */
/**
 * The other lines a pattern matches besides the one a passing step names: how many, and the first two as the step would
 * name them. A check that passes on one of several lines may have passed on the wrong one (a year that also stands in
 * the list under the work), and the agent sees that only when the others are said. The pattern is compiled once.
 */
function otherMatches(blobs, expected, first) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    if (!m)
        return { n: 0, shown: [] };
    let re;
    try {
        re = new RegExp(m[1], m[2].replace(/[gy]/g, ''));
    }
    catch {
        return { n: 0, shown: [] };
    }
    const seen = new Set([first]);
    const shown = [];
    let lines = 0;
    for (const blob of blobs) {
        for (const raw of blob.split('\n')) {
            if (++lines > 20_000)
                break; // a bound, far above any page
            if (!re.test(raw) && !re.test(oneSpace(raw)))
                continue;
            const line = matchedLine(raw, expected) ?? matchedLine(oneSpace(raw), expected);
            if (!line || seen.has(line))
                continue;
            seen.add(line);
            if (shown.length < 2)
                shown.push(line);
        }
    }
    return { n: seen.size - 1, shown };
}
/** How often a plain text is shown in a text, read as the step reads it (white space as one space). */
function timesShown(actual, expected) {
    const want = oneSpace(expected).trim();
    if (!want)
        return 0;
    const hay = oneSpace(actual);
    let n = 0;
    for (let i = hay.indexOf(want); i >= 0 && n < 1000; i = hay.indexOf(want, i + want.length))
        n++;
    return n;
}
function nearLines(pool, expected) {
    const re = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    const src = re ? re[1].replace(/\\[dDsSwWbBnrtpP](\{[^}]*\})?/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\\(.)/g, '$1') : expected;
    // words of letters only: a number is most often the part that differs (a count, a price, an order number)
    const words = [...new Set(src.toLowerCase().match(/\p{L}{3,}/gu) ?? [])].slice(0, 12);
    if (!words.length)
        return [];
    const want = oneSpace(src).trim().length;
    const scored = [];
    for (const text of pool) {
        for (const raw of text.split('\n')) {
            const line = oneSpace(raw).trim();
            if (!line)
                continue;
            const low = line.toLowerCase();
            let n = 0;
            let at = -1;
            for (const w of words) {
                const i = low.indexOf(w);
                if (i >= 0) {
                    n++;
                    if (at < 0 || i < at)
                        at = i;
                }
            }
            if (n * 2 >= words.length)
                scored.push({ line, n, d: Math.abs(line.length - want), at });
        }
    }
    scored.sort((a, b) => b.n - a.n || a.d - b.d);
    const out = [];
    for (const s of scored) {
        const start = s.line.length <= MATCH_CHARS ? 0 : Math.max(0, Math.min(s.at - 20, s.line.length - MATCH_CHARS));
        const part = `${start ? '…' : ''}${s.line.slice(start, start + MATCH_CHARS).trim()}${start + MATCH_CHARS < s.line.length ? '…' : ''}`;
        if (!out.includes(part))
            out.push(part);
        if (out.length >= NEAR_LINES)
            break;
    }
    return out;
}
/**
 * For a text that was not found and is a value more than words: an amount, a date, a share. The lines of the page that
 * hold a value of the same form, which is the text with other digits in it: "$138.00" is "$" and a number, and the
 * page's "$92.00", "$7.99" and "$199.99" are what the check was about. A value that stands on a line of its own gets
 * the line before it as its label ("Grand Total $199.99"). Nothing for a pattern, for a bare number (every number of
 * the page has its form) and for a text without a digit.
 */
function shapeLines(pool, expected, max = 8, chars = 320) {
    if (/^\/.+\/[dgimsuy]*$/.test(expected))
        return [];
    const want = oneSpace(expected).trim();
    const pieces = want.split(/(\d[\d.,]*\d|\d)/);
    if (pieces.length < 2 || !pieces.filter((_, i) => i % 2 === 0).join('').replace(/\s/g, ''))
        return [];
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    let shape;
    try {
        shape = new RegExp(`${pieces[0] ? '' : '(?<![\\d.,])'}${pieces.map((p, i) => (i % 2 ? '(?:\\d[\\d.,]*\\d|\\d)' : esc(p))).join('')}${pieces[pieces.length - 1] ? '' : '(?!\\d)'}`, 'u');
    }
    catch {
        return [];
    }
    const lines = pool.flatMap((t) => t.split('\n')).map((l) => oneSpace(l).trim()).filter(Boolean);
    const out = [];
    let used = 0;
    for (let k = 0; k < lines.length && out.length < max; k++) {
        const line = lines[k];
        const m = shape.exec(line);
        if (!m)
            continue;
        // alone on its line: the line before it is its label, when that line has words
        const alone = !/[\p{L}\d]/u.test(line.replace(m[0], ''));
        const label = alone && k > 0 && /\p{L}/u.test(lines[k - 1]) && !shape.test(lines[k - 1]) ? lines[k - 1] : '';
        const start = line.length <= MATCH_CHARS ? 0 : Math.max(0, Math.min(m.index - 20, line.length - MATCH_CHARS));
        const own = `${start ? '…' : ''}${line.slice(start, start + MATCH_CHARS).trim()}${start + MATCH_CHARS < line.length ? '…' : ''}`;
        const part = label ? `${label.length > 40 ? '…' + label.slice(-39) : label} ${own}` : own;
        if (out.includes(part))
            continue;
        if (used + part.length > chars)
            break;
        out.push(part);
        used += part.length;
    }
    return out;
}
/**
 * FQA-23: for an assertion that passes when something is NOT found, a value written as a regex must be one: a syntax
 * error would otherwise turn into a substring search for the pattern's own text, which is never found, and pass.
 */
function validPattern(expected) {
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(expected);
    if (!m)
        return;
    try {
        new RegExp(m[1], m[2]);
    }
    catch (e) {
        throw new Error(`${q(expected)} is not a valid regular expression (${String(e.message).replace(/^Invalid regular expression: /, '')}). Fix it, or write plain text without the surrounding slashes`);
    }
}
function need(s, field) {
    if (s[field] === undefined || s[field] === '')
        throw new Error(`"${s.do}" needs "${field}"`);
    return s[field];
}
/**
 * FQA-11: a dialog value as it may be shown: the command, and a prompt answer only as placeholders ("accept:{{name}}").
 * A literal answer is anything the person types, short or long, so it is never shown, whatever it looks like.
 */
function dialogLabel(v) {
    const m = /^\s*(accept|dismiss)\s*:([\s\S]*)$/i.exec(v);
    if (!m)
        return /^\s*(accept|dismiss)\s*$/i.test(v) ? v.trim() : '•••';
    return /^(\{\{\w+\}\})+$/.test(m[2]) ? `${m[1]}:${m[2]}` : `${m[1]}:•••`;
}
/** How a step is shown to the model and in reports. Built from the template, so values bound from env never echo back. */
/** A target as a line shows it: a script's locator (pw=) as its Playwright code, anything else quoted. */
export function shownTarget(t) {
    try {
        const c = parseChainTarget(t);
        if (c)
            return chainCode(c);
    }
    catch { /* malformed: shown as written */ }
    return q(t);
}
export function labelOf(L) {
    // aimed by a point: the agent's own words for what it aims at, marked as that; the place is on the step's line
    if (L.point !== undefined || L.do === 'drag')
        return `${L.do} [visual]${L.intent ? ' ' + q(L.intent.replace(/\s+/g, ' ').trim().slice(0, 80)) : ''}${L.do === 'scroll' && L.value ? ' ' + q(L.value) : ''}`;
    const value = L.value === undefined ? '' : ' ' + q(L.do === 'fill' || L.do === 'type' ? maskish(L) : L.do === 'dialog' ? dialogLabel(L.value) : L.value);
    return `${L.do}${L.target ? ' ' + shownTarget(L.target) : ''}${L.within ? ` within ${q(L.within)}` : ''}${value}`;
}
/** " → button "Open chat" (not an exact match)": the element a loose match took, after the step's label; '' for an exact one. */
const tookPart = (took) => (took ? ` → ${took} (not an exact match)` : '');
/**
 * The first of several matches was taken (two fields of one name, a link at the top and at the foot of the page): said on
 * the step's line, with what tells the first from another when one of them is disabled, since a check that passes on
 * the first says nothing about the other. One evaluation, only when there are several matches.
 */
async function severalNote(many) {
    const got = await many.evaluateAll((els) => {
        const off = (el) => el.matches(':disabled') || !!el.closest('[aria-disabled="true"]');
        const first = off(els[0]);
        // A ref that reaches this element alone: a row the page copied (cloneNode) keeps the ref written on the original,
        // and a step on it would reach the first one. Not given then.
        const mine = els[0].getAttribute('data-fq') || '';
        const ref = (el) => {
            const r = el.getAttribute('data-fq') || '';
            if (!r || r === mine)
                return '';
            try {
                return el.getRootNode().querySelectorAll(`[data-fq="${CSS.escape(r)}"]`).length === 1 ? r : '';
            }
            catch {
                return '';
            }
        };
        const other = els.slice(1, 20).find((el) => off(el) !== first);
        return { n: els.length, first, other: other ? { ref: ref(other), off: off(other) } : null, refs: els.slice(1, 4).map(ref) };
    }).catch(() => undefined);
    if (!got || got.n < 2)
        return '';
    const state = (x) => (x ? 'disabled' : 'enabled');
    // how to reach another than the first: its ref when every other has one (a listing gave it), else what a step can
    // name in place of the name (a ref a snapshot gives it, or `within` its row). Not said again when the note names the
    // one other already.
    const named = got.other?.ref && got.n === 2;
    const pick = named ? '' : got.refs.every(Boolean)
        ? `; the other${got.n > 2 ? 's' : ''}: ${got.refs.join(', ')}${got.n > 4 ? ', …' : ''}`
        : '; another is picked by within, or by the ref a snapshot gives it';
    return ` (the first of ${got.n} matches${got.other ? `, ${state(got.first)}; ${got.other.ref || 'another'} is ${state(got.other.off)}` : ''}${pick})`;
}
/** In the page: true for a choice that shows it is chosen now: a checked radio button (or the label of one), a selected option, tab or row. */
/** In the page: the control at a point of the viewport (through open shadow roots), or the element there. */
function controlAtInPage([x, y]) {
    let el = document.elementFromPoint(x, y);
    for (let d = 0; el && el.shadowRoot && d < 12; d++) {
        const inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el)
            break;
        el = inner;
    }
    return el?.closest('button,a[href],input,select,textarea,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=radio]') ?? el;
}
function clickedInPage(x) {
    const el = x.tagName === 'LABEL' && x.control ? x.control : x;
    const role = el.getAttribute('role') || '';
    const selected = el.tagName === 'INPUT' && el.type === 'radio' ? !!el.checked
        : /^(radio|menuitemradio)$/.test(role) ? el.getAttribute('aria-checked') === 'true'
            : /^(option|tab|treeitem|row|gridcell)$/.test(role) ? el.getAttribute('aria-selected') === 'true' : false;
    // The click submits a form: the text fields of that form which a snapshot has listed, by their ref, with what they
    // hold now. That is what the form is sent with (forms.ts). Never a password, a hidden field or a card field.
    const by = x.closest('button,input');
    if (!by || !by.form || !(by.tagName === 'BUTTON' ? by.type === 'submit' : by.type === 'submit' || by.type === 'image'))
        return { selected };
    const form = [];
    const all = by.form.elements;
    let unlisted = 0; // such fields that no listing has given a ref: the page was reached, or the form put into it, since
    for (let i = 0; i < all.length && i < 300 && form.length < 40; i++) {
        const f = all[i];
        const ref = f.getAttribute('data-fq');
        const text = f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && !/^(hidden|password|submit|button|image|reset|checkbox|radio|file|range|color)$/.test(f.type));
        if (!text || /^cc-|password/.test(f.getAttribute('autocomplete') || ''))
            continue;
        if (ref)
            form.push({ ref, v: String(f.value ?? '').slice(0, 80) });
        else if (f.value)
            unlisted++;
    }
    return { selected, ...(form.length ? { form } : {}), ...(unlisted ? { unlisted } : {}) };
}
/**
 * In the page: which of these fields (by ref) the page marks as wrong now: aria-invalid, the browser's :invalid, or a
 * class that says so on the field or on one of the two elements around it. What a refusal is about, when it has no
 * words for it (forms.ts).
 */
export function markedInPage(refs) {
    const BAD = /(^|[\s_-])(error|invalid|danger|wrong)([\s_-]|$)/i;
    return refs.filter((ref) => {
        const el = document.querySelector(`[data-fq="${ref}"]`);
        if (!el)
            return false;
        if (el.getAttribute('aria-invalid') === 'true' || el.matches(':invalid'))
            return true;
        let x = el;
        for (let i = 0; i < 3 && x && x.tagName !== 'FORM'; i++, x = x.parentElement)
            if (BAD.test(String(x.getAttribute('class') ?? '')))
                return true;
        return false;
    });
}
/**
 * In the page: where a visible element is, for the line of a check that passed. On the screen when a click at its centre
 * would go to it (or to something in or around it); within the screen under something else, named; or how far outside.
 */
function whereInPage(el) {
    if (!el.isConnected)
        return ''; // it left the page since the check: nothing is said of where it was
    const q = el.getBoundingClientRect();
    const w = innerWidth;
    const h = innerHeight;
    const away = (n, side) => `${Math.max(1, Math.round(n))}px ${side} the screen: a person scrolls to see it`;
    if (q.top >= h)
        return away(q.top - h, 'below');
    if (q.bottom <= 0)
        return away(-q.bottom, 'above');
    if (q.left >= w)
        return away(q.left - w, 'right of');
    if (q.right <= 0)
        return away(-q.right, 'left of');
    const x = Math.min(w - 1, Math.max(0, q.left + q.width / 2));
    const y = Math.min(h - 1, Math.max(0, q.top + q.height / 2));
    let top = document.elementFromPoint(x, y);
    while (top && top.shadowRoot) {
        const inner = top.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === top)
            break;
        top = inner;
    }
    if (!top || top === el || el.contains(top) || top.contains(el))
        return 'on the screen';
    const attr = (k) => { const v = top.getAttribute(k); return v && v.trim() ? ` ${k}="${v.trim().slice(0, 40)}"` : ''; };
    return `within the screen, with <${top.tagName.toLowerCase()}${attr('id')}${attr('class')}> over its centre`;
}
/** The first Chromium version measured to take a wheel turn in the page's pixels on a zoomed page (143 did not; 158 and 159 do). */
const WHEEL_IN_PAGE_PX_FROM = 158;
/** How long a goto waits for a bot check page to let the browser on by itself (Playwright MCP's agent waited 5 s). */
const BOT_WAIT = 8000;
/** The fixed titles of the bot check pages of protection services (the words snapshot.ts judges a page's title by). */
const BOT_TITLE = /^(just a moment\b|attention required!?\s*\|\s*cloudflare|verify(ing)? (that )?you are (a )?human|are you a robot\b|checking your browser\b|checking if the site connection is secure|ddos protection by|please verify you are a human)/i;
/**
 * After a goto: when the page is a bot check page, waits up to `max` ms for it to give way to the site, reading the title
 * four times a second and touching nothing on the page. '' when it was no bot check; else what happened, for the line.
 */
async function botCheckWait(page, max, signal) {
    const t0 = Date.now();
    let first = '';
    for (;;) {
        // undefined: the page is being replaced, or does not answer (bounded by the wait of a step: pageRead)
        const title = await pageRead(page, 'the title of the page', () => page.title()).then((t) => t.trim(), () => undefined);
        if (title === undefined && unansweredRead(page))
            return '';
        if (title !== undefined && !BOT_TITLE.test(title)) {
            if (!first)
                return '';
            await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { });
            return `a bot check page (${q(first)}) was shown and finished by itself after ${((Date.now() - t0) / 1000).toFixed(1).replace(/\.0$/, '')}s: nothing on it was touched`;
        }
        if (title)
            first ||= title.slice(0, 60);
        if (Date.now() - t0 >= max || signal?.aborted)
            return first ? `the bot check page (${q(first)}) is still shown after ${Math.round(max / 1000)}s of waiting` : '';
        await sleep(250);
    }
}
/** The placeholder a recording gets instead of a literal prompt answer, which fastqa never stores. */
export const PROMPT_VAR = 'dialog_answer';
/** `replay`: the step comes from a saved flow (flow run, CLI), which runs as it was recorded. */
export async function runStep(session, s, tmpl, o = {}) {
    // V(): how a value appears in exported code. Templated values ({{x}}) become env lookups, never literals.
    const V = (bound) => (tmpl?.value && /\{\{\w+\}\}/.test(tmpl.value) ? envLiteral(tmpl.value) : q(bound));
    const page = session.page;
    const t0 = Date.now();
    // a raw document (JSON or text the browser shows) runs no script: what it does not hold now, it never will
    const timeout = s.timeout ?? (session.rawNow() ? Math.min(DEFAULT_TIMEOUT, RAW_DOC_WAIT_MS) : DEFAULT_TIMEOUT);
    const label = labelOf(tmpl ?? s);
    let recorded = { ...s };
    let note = '';
    const facts = [];
    let after;
    let entered;
    let before;
    /** select: the exact label of an option found by a name it is not written as; the recorded step carries it */
    let exact;
    let submitted;
    let listed;
    let read;
    let target; // the element the step acted on, to explain a failure
    // the input step whose input has started to leave for the page (set just before the call that sends it): a timeout or
    // a closed window after that says the input may have reached the page (sentLine), unless the driver's log shows it was
    // refused before anything left. Unset: nothing was sent yet, by FastQA's own reading
    let sending;
    let visual;
    // the container limit and the recorded identity go with every target lookup, and back into the recording
    const opt = { within: s.within, identity: s.id };
    // a recording that a replay may refuse (FQA-14) is said in the step's facts, while the agent can still add within
    const keep = (r) => {
        if (r.warn)
            facts.push(r.warn);
        return { within: r.within ?? s.within, id: r.identity ?? s.id };
    };
    // what a target found only by a loose match turned out to be: said on the step's line (see Session.resolve)
    let took = '';
    // what a target was taken as when it is read as something other than a name (an element name): said on the line too
    let taken = '';
    // the first of several matches was taken: said on the line too. Read when the target is found, before the step acts
    // (an act may take the page away), and once for a step that looks its target up again while it waits
    let nth;
    const resolve = async (...a) => {
        const r = await session.resolve(...a);
        if (r.loose)
            took = r.loose;
        if (r.taken)
            taken = ` (${r.taken})`;
        if (r.many && nth === undefined)
            nth = await severalNote(r.many);
        return r;
    };
    // A control this step set, for the batch to read again after its later steps (kept.ts). Read without waiting: it is
    // there or it is not. A name finds the control the page drew in its place by itself; a ref is looked up once more
    // (its element carried the ref, the one in its place does not). Nothing is read on another page.
    const tracked = (loc, was) => {
        const at = pageKey(page.url());
        const held = async (l) => ((await l.count().catch(() => 0)) ? (await l.evaluate(heldInPage, undefined, { timeout: HELD_READ_MS }).catch(() => null)) ?? undefined : undefined);
        const find = async () => {
            if (session.page !== page || page.isClosed() || pageKey(page.url()) !== at)
                return undefined;
            const now = await held(loc);
            if (now || !s.target || !/^e\d+$/.test(s.target.trim()))
                return { now, loc };
            const again = await session.resolve(s.target, 'fill', HELD_READ_MS, s.frame, opt).catch(() => undefined);
            return again && { now: await held(again.loc), loc: again.loc };
        };
        return { was, read: async () => (await find())?.now, at: async () => { const f = await find(); return f?.now && f.loc; } };
    };
    /** A value that is never read back: one from a placeholder, and one for a field named like a secret. */
    const secret = () => !!boundVars.get(s)?.length || /pass|pwd|secret|token/i.test(s.target || '');
    // a within read as an element (see Session.withinElement): said on the line
    let whole = '';
    try {
        // `within` is a hard limit: a step that cannot honour it refuses it instead of ignoring it
        if (s.within && (!WITHIN_STEPS.test(s.do) || (/^(press|wait|scroll)$/.test(s.do) && !s.target)))
            throw new Error(`"within" is not supported by "${s.do}"${s.target ? '' : ' without a target'}`);
        // "header" that no part of the page shows is the <header> element: the step, its lookups and its recording use it
        const el = s.within ? await session.withinElement(s.within, s.frame) : undefined;
        if (el) {
            whole = ` (within ${q(s.within)}: taken as the <${s.within}> element, nothing shows that text)`;
            s = { ...s, within: el };
            opt.within = el;
            if (recorded)
                recorded.within = el;
        }
        // a value these steps do not read was silently ignored, and a click meant as a right-click was a left click that
        // passed. Refused before anything is done; a saved flow still replays as it was recorded
        const given = (tmpl ?? s).value;
        if (NO_VALUE.test(s.do) && given && !o.replay) {
            const meant = s.do === 'click' ? (/right/i.test(given) ? 'a right-click is the step "rightclick"' : /double|dbl/i.test(given) ? 'a double-click is the step "dblclick"' : '') : '';
            throw new Error(`"${s.do}" takes no value${meant ? `: ${meant}` : ''}; nothing was done`);
        }
        // a page whose mouse button may still be held (an input by a point that could not be ended) gets no input before
        // the button is released: costs nothing where that never happened
        if (!/^(expect_|read$)/.test(s.do))
            await releaseHeld(page);
        // nor any before the page answered the raw input of an earlier step that it has not answered yet (unanswered)
        if (INPUT_STEPS.test(s.do))
            await unansweredBefore(page, timeout, session.signal);
        // and no read of a page that has not answered an earlier read or input: it would wait as long, and its answer could
        // not be told from the earlier one's
        else if (PAGE_READ_STEPS.test(s.do) || (s.do === 'wait' && s.target))
            await unansweredBefore(page, timeout, session.signal, true);
        if (s.point !== undefined || s.to !== undefined || s.do === 'drag') {
            // Aimed by a point of a visual frame (visual-frame.ts). Never recorded: a replay has no image and no one to look
            // at it. Every check runs here, at the moment of the input and inside the action the batch began, so what the
            // page does with it is observed like any click's.
            recorded = undefined;
            if (o.replay)
                throw new Error('a step aimed by a point is not replayed: it was aimed by an image a model looked at; nothing was done');
            session.indicator.aimed = true;
            const tAim = performance.now();
            let a = await aim(session, s);
            const tSend = performance.now();
            visual = { frame: a.frame.id, x: s.point.x, y: s.point.y, ...(s.to ? { to: { x: s.to.x, y: s.to.y } } : {}), hit: hitWords(a.hit), sent: 'no',
                ms: { capture: a.frame.captureMs, held: Math.round(tAim - a.frame.at), validate: Math.round(tSend - tAim) } };
            // a click on a control of the document: what a form is sent with and whether a choice was already made are read
            // from that control, as for a click by name. On a canvas there is nothing of the kind to read.
            if (s.do === 'click' && a.hit.kind === 'control') {
                const tRead = performance.now();
                const h = await page.evaluateHandle(controlAtInPage, [a.at.x, a.at.y]).catch(() => undefined);
                const before = await h?.asElement()?.evaluate(clickedInPage).catch(() => undefined);
                await h?.dispose().catch(() => { });
                submitted = before?.form;
                if (before?.selected)
                    facts.push('it was already selected before the click');
                // the page was read after the point was checked: the checks once more, at the moment of the input
                a = await confirm(session, s, a);
                // (the read of the form and the second look are time of the step as well: told apart from the checks before them)
                visual.ms.confirm = Math.round(performance.now() - tRead);
            }
            visual.sent = 'uncertain';
            session.omissions.visual++;
            const tDispatch = performance.now();
            await sendInput(session, s, a);
            visual.sent = 'yes';
            visual.ms.dispatch = Math.round(performance.now() - tDispatch);
            // shown to a person who watches the window, once this call has ended (index.ts)
            if (session.watched)
                session.indicator.landed = { page, at: a.to ?? a.at, ...(a.to ? { via: a.at } : {}) };
            note = doneNote(s, a);
        }
        else
            switch (s.do) {
                case 'goto': {
                    const given = need(s, 'value');
                    const here = page.url();
                    // "/orders", "?tab=2", "#top", "../x": an address of the site that is open. Anything else without its scheme is
                    // refused: "shop.example" would become a path of this site and open its error page
                    const part = /^([/?#]|\.\.?\/)/.test(given);
                    // this computer's own address is understood without its scheme, as a browser's address bar does
                    const own = /^(localhost|127\.0\.0\.1)([:/?#]|$)/i.test(given);
                    let url = given;
                    if (part && !/^(https?|file):/i.test(here))
                        throw new Error(`${q(given)} is a part of an address and no page of a site is open: give the full address (https://…)`);
                    try {
                        url = part ? new URL(given, here).href : own ? new URL(`http://${given}`).href : (new URL(given), given);
                    }
                    catch {
                        throw new Error(`${q(given)} is not a full address: start it with https:// (or with / for a path of the open site)`);
                    }
                    // a recording holds the full address: a replay starts with no page open
                    const asked = tmpl?.value ?? '';
                    if ((part || own) && !/\{\{\w+\}\}/.test(asked))
                        recorded.value = exact = url;
                    // with a placeholder in it: what the browser puts before it, then the text as it was written
                    else if (part || own) {
                        const start = own ? 'http://' : /^\/\//.test(given) ? new URL(here).protocol : given[0] === '/' ? new URL('/', here).href.slice(0, -1) : given[0] === '?' ? here.replace(/[?#].*$/, '') : given[0] === '#' ? here.replace(/#.*$/, '') : new URL('.', here).href;
                        recorded.value = exact = start + asked.replace(/^(\.\/)+/, '');
                    }
                    const allowed = session.cfg?.browser.allowedOrigins ?? [];
                    if (allowed.length) {
                        let o = '';
                        try {
                            o = new URL(url).origin;
                        }
                        catch { /* reported by goto */ }
                        if (o && !allowed.includes(o))
                            throw new Error(`origin ${o} is not in browser.allowedOrigins (${allowed.join(', ')})`);
                    }
                    if (session.cfg?.browser.legacyTls && /^https:/i.test(url))
                        warnLegacyTls();
                    session.obs?.noteFirstParty(url); // what the agent explicitly opens is first party
                    // Chromium takes a goto to an address with a # as a move within the document when only the part after the #
                    // differs, and also when it is the address already open: then nothing is loaded and the page keeps its state (a
                    // filter, a later page of a list). Without a # the open address is loaded again. A goto to the open address loads
                    // it again in both cases; one that changes only the part after the # stays a move, and the step says so.
                    let abs = url;
                    try {
                        abs = new URL(url, here).href;
                    }
                    catch { /* reported by goto */ }
                    const hash = abs.includes('#');
                    const again = hash && abs === here;
                    // a document that came from a form submission is not reloaded: a reload would send the form again
                    const posted = again && session.docMethod(page) === 'POST';
                    const moved = hash && !again && abs.split('#')[0] === here.split('#')[0];
                    const wait = Math.max(timeout, 15000);
                    try {
                        // a name lookup that failed once is tried again at once; a navigation that did not reach the site says so
                        note = await navigate(page, abs, () => (again && !posted ? page.reload({ waitUntil: 'domcontentloaded', timeout: wait }) : page.goto(url, { waitUntil: 'domcontentloaded', timeout: wait })), wait, { shown: (u) => session.redactor.pageUrl(u), beforeRetry: () => session.obs?.actions.ownNavigationAgain() });
                    }
                    catch (e) {
                        if (/ERR_CERT|SSL/i.test(String(e?.message)))
                            throw new Error(`${pwFirstLine(e)} — to accept invalid certificates set browser.ignoreHTTPSErrors: true in .fastqa/config.json`);
                        throw e;
                    }
                    if (moved)
                        note = 'only the part after # changed: a move within the page, not loaded again';
                    if (posted)
                        note = 'the page came from a form submission: not loaded again, which would send the form again';
                    session.obs?.noteFirstParty(page.url()); // and where that navigation ended up (e.g. http -> https)
                    // the bot check page of a protection service in place of the site: one often lets the browser on by itself in a
                    // few seconds, as it does for a person. Waited for, with nothing on it touched; a page that is no bot check costs
                    // one read of its title
                    let bot = await botCheckWait(page, BOT_WAIT, session.signal);
                    // a site may let one browser on and not another: the one this session runs in, and the switch to the installed one
                    if (/still shown/.test(bot) && browserKind(session.browser) === 'bundled')
                        bot += '. This session runs in the bundled Chromium; FASTQA_CHROME=chrome runs it in the installed Chrome, which a site may treat differently';
                    if (bot)
                        note = note ? `${note}; ${bot}` : bot;
                    // an exported spec decides as the step does, when it runs: the open address is loaded again
                    recorded.code = hash ? `await (page.url() === ${q(abs)} ? page.reload() : page.goto(${q(url)}));` : `await page.goto(${q(url)});`;
                    break;
                }
                case 'read': {
                    // What the page says at this point of the batch, so that one batch can go to several pages, records or states
                    // and bring back what each says: a result otherwise gives the page as it is when the batch ends. Reads only: no
                    // click, no value set, no script of the caller, nothing outside the page as it is shown. No target: the main
                    // content (and an open dialog), as rendered (innerText: hidden text is not in it). A field: the value it holds
                    // (never a password, a file or a hidden field). value keeps the lines with that text or /pattern/. A table row
                    // is one line, its cells apart (" | "). The lines go to the batch, which says them together (exec.ts readFacts).
                    const filter = s.value?.trim() ? s.value.trim() : undefined;
                    if (filter)
                        validPattern(filter);
                    let loc;
                    if (s.target?.trim()) {
                        const r = await resolve(s.target, 'any', timeout, s.frame, opt);
                        loc = r.loc;
                        target = r.loc;
                        const held = await r.loc.evaluate(heldInPage, undefined, { timeout: HELD_READ_MS }).catch(() => null);
                        if (held)
                            read = { url: page.url(), lines: [held.v.length > 300 ? held.v.slice(0, 299) + '…' : held.v], total: 1, field: held.kind };
                        else if (await r.loc.evaluate((e) => e.type === 'password' || !!e.control?.matches?.('[type=password]')).catch(() => false)) {
                            read = { url: page.url(), lines: [], total: 0, field: 'password' };
                        }
                    }
                    else {
                        // the main content that is shown: a hidden <main> (a view the page keeps for later) gives its text to innerText
                        const main = page.locator('main:visible, [role=main]:visible').first();
                        loc = (await main.count()) ? main : page.locator('body');
                    }
                    if (!read) {
                        let raw = await loc.innerText({ timeout });
                        // a modal dialog stands outside the main content on most pages (a dialog element, or a fixed box moved to the
                        // body): what it says is read with it, once (a dialog inside what was read is in its text already)
                        if (!s.target?.trim()) {
                            raw += '\n' + await loc.evaluate((root) => Array.from(document.querySelectorAll('dialog[open], [role=dialog][aria-modal=true], [role=alertdialog]'))
                                .filter((d) => !root.contains(d) && !d.parentElement?.closest('dialog[open], [role=dialog], [role=alertdialog]') && (d.checkVisibility?.() ?? d.getClientRects().length > 0))
                                .map((d) => d.innerText).join('\n')).catch(() => '');
                        }
                        const all = raw.split('\n').map((l) => session.redactor.text(l.replace(/\t+/g, ' | ').replace(/\s+/g, ' ').trim())).filter(Boolean)
                            .map((l) => (l.length > 300 ? l.slice(0, 299) + '…' : l));
                        // text in any case, as snapshot seek finds it; a /pattern/ as expect_text reads one
                        const low = filter && !isRe(filter) ? oneSpace(filter).trim().toLowerCase() : undefined;
                        const kept = filter ? all.filter((l) => (low !== undefined ? oneSpace(l).toLowerCase().includes(low) : textMatches(l, filter))) : all;
                        const leads = await pageLeads(page, session.leadsSaid, undefined, { typed: session.typed, ...session.saves });
                        read = { url: page.url(), lines: kept, total: all.length, ...(filter ? { filter } : {}), ...(leads.length ? { leads } : {}) };
                    }
                    recorded.code = `// read ${q(s.target ?? 'main')}`;
                    break;
                }
                case 'back': {
                    // the browser's Back. With no earlier page in the tab (or only the blank page a new tab starts on) a desktop
                    // browser does nothing and a phone leaves the site: said, and nothing is done
                    if ((await earlierEntry(page)) === null)
                        facts.push('no earlier page in this tab: a person pressing Back here leaves the site');
                    else
                        await page.goBack({ waitUntil: 'domcontentloaded', timeout: Math.max(timeout, 15000) });
                    recorded.code = 'await page.goBack();';
                    break;
                }
                case 'window': {
                    // Another window of the session (a tab a link opened, a popup window the page opened) is acted on from now, or
                    // closed. Chosen by its number or by a part of its address or title that only one open window has: never guessed.
                    const v = (s.value ?? '').trim().toLowerCase();
                    if (v && v !== 'close')
                        throw new Error(`window takes the value "close" or none, not ${q(s.value)}; nothing was done`);
                    const all = session.windows();
                    if (!v) {
                        const w = await session.findWindow(need(s, 'target'));
                        const same = w.page === session.page;
                        await session.useWindow(w.page);
                        note = same ? `window ${session.windowName(w.page)} is the one acted on already` : `window ${session.windowName(w.page)} is acted on now (${all.length} open)`;
                    }
                    else {
                        const w = s.target?.trim() ? await session.findWindow(s.target) : all.find((x) => x.here);
                        if (!w)
                            throw new Error('no window is acted on');
                        if (all.length < 2)
                            throw new Error('the only open window is not closed by a step (the close tool ends the session); nothing was done');
                        const name = session.windowName(w.page);
                        await w.page.close();
                        session.leaveClosed();
                        note = `closed window ${name}; window ${session.page ? session.windowName(session.page) : '?'} is acted on`;
                    }
                    // which window a spec acts on is not written into it: the step is enforced by fastqa replay only
                    recorded.code = `// fastqa:unsupported window ${q(s.target ?? '')} (which window is acted on; enforced by fastqa replay only)`;
                    break;
                }
                case 'click':
                case 'dblclick':
                case 'rightclick':
                case 'hover':
                case 'check':
                case 'uncheck': {
                    const r = await resolve(need(s, 'target'), 'click', timeout, s.frame, opt);
                    target = r.loc;
                    // A headless browser shows no menu, so what the page did with a right-click is read from its contextmenu event:
                    // a listener armed by this one evaluation, not awaited here, answers once the event has gone through the page.
                    const menu = s.do === 'rightclick' ? r.loc.evaluate(menuInPage, timeout + 1000).catch(() => undefined) : undefined;
                    // Playwright's own act, unless the control never holds still and stays over one spot: then it is acted on while it
                    // moves, and the step says so (see moving.ts). A recording of that keeps the same code, for replay and export alike.
                    // check and uncheck: a page that draws its list again when a box changes takes the box out of the document. They
                    // act on the box itself (checkHeld): its click is not looked up and sent again to the box drawn in its place.
                    // A choice that shows it is chosen (an option, a tab, a radio button): read before the click, so a click that
                    // changes nothing is not taken for a page that does not answer. One evaluation.
                    // The same evaluation reads what a form is sent with, when the click submits one.
                    let before = s.do === 'click' ? await r.loc.evaluate(clickedInPage, undefined, { timeout: 300 }).catch(() => undefined) : undefined;
                    // A form that holds values in fields no listing has shown: the page was reached, or the form put into it, in
                    // this batch (open, fill and send in one call is how agents work). One listing gives its fields their refs.
                    if (before?.unlisted && !o.replay) {
                        const snap = await session.snapshot('interactive').catch(() => undefined);
                        if (snap) {
                            listed = snap.items.map((i) => i.line);
                            before = await r.loc.evaluate(clickedInPage, undefined, { timeout: 300 }).catch(() => before);
                        }
                    }
                    const was = !!before?.selected;
                    submitted = before?.form;
                    sending = s.do;
                    const held = s.do === 'check' || s.do === 'uncheck' ? await checkHeld(r.loc, s.do, timeout, session.signal) : undefined;
                    const replaced = !!held && 'replaced' in held;
                    if (replaced)
                        facts.push('the page took the control out after the click (drawn again or removed): its state was not read back');
                    const { moving, over } = held ? held : await pointerAct(r.loc, s.do, timeout);
                    // its own control, label or an element around it lay over it: the act went to that element, as a person's does
                    if (over) {
                        facts.push(over.how === 'control' ? `${ACTED[s.do]} the ${over.what} that lies over its label`
                            : over.how === 'label' ? `${ACTED[s.do]} the label that lies over its ${over.what}`
                                // drawn by its label and lying under something else: the act went to its label, where a person's goes
                                : over.how === 'beside' ? `${ACTED[s.do]} its label ${q(over.label ?? '')}: the ${over.what} itself lies under ${over.by}`
                                    // an element around it took the act: said as where the act went, not as an act on the target
                                    : `the ${{ dblclick: 'double click', rightclick: 'right-click' }[s.do] ?? s.do} went to the element around it (${over.what}), which lies over it`);
                    }
                    if (was)
                        facts.push('it was already selected before the click');
                    if (moving) {
                        facts.push(`${ACTED[s.do]} while it was moving (${moving.endless ? `an animation that never ends moves it about ${moving.px}px`
                            : `it moves about ${moving.px}px and did not hold still in the ${timeout} ms the ${s.do} waited`})`);
                    }
                    if (menu) {
                        // the event has normally been answered by now; only one that was not seen is given a moment more
                        const got = await Promise.race([menu, sleep(MENU_LATE_MS).then(() => undefined)]);
                        note = got === 'page' ? 'the page handled it itself: its own menu or action, no browser menu'
                            : got === 'browser' ? "the page did not handle it: a person gets the browser's own menu, not the page's"
                                : 'not seen whether the page handled it';
                    }
                    // a box the page takes out when it changes is clicked in the spec: check() would wait for it there as well; one
                    // under its label is clicked as a person's click is, through the label (fq.act)
                    // a box that was ticked or cleared: its state now, for a batch that goes on (one the page took out was not read)
                    if (o.track && held && !replaced) {
                        const was = await r.loc.evaluate(heldInPage, undefined, { timeout: HELD_READ_MS }).catch(() => null);
                        if (was?.kind === 'box' && was.v === (s.do === 'check' ? 'checked' : 'unchecked'))
                            entered = tracked(r.loc, was);
                    }
                    const act = s.do === 'rightclick' ? "click({ button: 'right' })" : replaced ? 'click()' : `${s.do}()`;
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: moving || over ? `await fq.act(${r.code}, ${q(replaced ? 'click' : s.do)}${s.timeout !== undefined ? `, ${timeout}` : ''});` : `await ${r.code}.${act};` };
                    break;
                }
                case 'swipe': {
                    const r = await resolve(need(s, 'target'), 'click', timeout, s.frame, opt);
                    target = r.loc;
                    // what the swipe may move is read in the page just before the finger goes down, and again once the step settled
                    let st;
                    // just before the finger goes down: what lies at that point. Another element on top there would get the whole
                    // swipe (as a covered click does), so the step fails before any input, as a covered click is refused
                    const ready = async (p) => {
                        const cover = await r.loc.evaluate(coverAtInPage, p, { timeout: 500 }).catch(() => undefined);
                        if (cover)
                            throw new Error(`${q(s.target ?? '')} is covered by ${cover} where the swipe starts (${p.x}, ${p.y}): nothing was sent`);
                        st = await r.loc.evaluateHandle(movedBefore).catch(() => undefined);
                        sending = 'swipe';
                    };
                    // the mouse and touch have no wait of their own: each input of the swipe is bounded by the step's wait (rawInTime)
                    const g = await swipeGesture(page, r.loc, s.value ?? '', ready, rawInTime(page, 'swipe', timeout, session.signal)).catch((e) => { st?.dispose().catch(() => { }); throw e; });
                    facts.push(swipeLine(g));
                    after = async (want) => {
                        if (!st)
                            return want ? 'what the swipe moved was not checked: the page could not be read before it' : undefined;
                        try {
                            if (!want)
                                return undefined;
                            const moved = await st.evaluate(movedAfter, MOVED_CAP_MS);
                            // a page that went on after the finger lifted: said with the numbers, and the slow drag once a session
                            const coast = coastLine(g, moved.moves, !coastTold.has(session));
                            if (coast?.includes(' in 600ms"'))
                                coastTold.add(session);
                            return movedLine(moved, MOVED_CAP_MS) + (coast ? `; ${coast}` : '');
                        }
                        catch (e) {
                            return `what the swipe moved was not checked: ${pwFirstLine(e)}`;
                        }
                        finally {
                            st.dispose().catch(() => { });
                        }
                    };
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await fq.swipe(${r.code}, ${V(s.value ?? '')});` };
                    break;
                }
                case 'scroll': {
                    // The mouse wheel, turned over the target (a list or a panel inside the page) or over the middle of the screen,
                    // so the page's own wheel and scroll listeners run as they do for a person. Distances are the page's pixels: on a
                    // page the screen shows smaller (a phone), the wheel turns as many of the screen's pixels as that takes.
                    const w = wheelAsked(need(s, 'value'));
                    const r = s.target ? await resolve(s.target, 'click', timeout, s.frame, opt) : undefined;
                    if (r) {
                        target = r.loc;
                        await r.loc.scrollIntoViewIfNeeded({ timeout }).catch(() => { });
                    }
                    const seen = await page.evaluate(() => ({ zoom: window.visualViewport?.scale || 1, w: innerWidth, h: innerHeight }));
                    const size = page.viewportSize();
                    const vp = size ? { width: size.width / seen.zoom, height: size.height / seen.zoom } : { width: seen.w, height: seen.h };
                    let x = vp.width / 2;
                    let y = vp.height / 2;
                    if (r) {
                        const b = await r.loc.boundingBox({ timeout });
                        if (!b)
                            throw new Error('the element has no box on the page to turn the wheel over');
                        const l = Math.max(0, b.x);
                        const t = Math.max(0, b.y);
                        const rt = Math.min(vp.width, b.x + b.width);
                        const bt = Math.min(vp.height, b.y + b.height);
                        if (rt <= l || bt <= t)
                            throw new Error('the element is not on the screen, so the wheel cannot be turned over it');
                        x = (l + rt) / 2;
                        y = (t + bt) / 2;
                    }
                    const across = w.dir === 'left' || w.dir === 'right';
                    const sign = w.dir === 'up' || w.dir === 'left' ? -1 : 1;
                    const span = across ? vp.width : vp.height;
                    const px = w.end ? 0 : Math.round(w.n === undefined ? span / 2 : w.unit === '%' ? (span * w.n) / 100 : w.n);
                    // the top or the bottom: as far as the wheel goes in one turn; on a zoomed page the screen's pixels are not rounded,
                    // so the page moves the whole distance
                    // Chromium up to 143 took the wheel's distance in the screen's pixels: on a page shown smaller (zoom 0.4) a turn
                    // of 100 moved the page 251px. Chrome 158 and Chromium 159 take it in the page's pixels: 100 moves it 100px
                    // (measured with both; a browser the person names with FASTQA_CHROME or FASTQA_CDP_URL may be either).
                    const pagePx = Number(/^(\d+)\./.exec(page.context().browser()?.version() ?? session.browser?.version() ?? '')?.[1] ?? 0) >= WHEEL_IN_PAGE_PX_FROM;
                    const delta = w.end ? sign * 1e6 : seen.zoom === 1 || pagePx ? sign * px : Math.round(sign * px * seen.zoom * 1000) / 1000;
                    const [dx, dy] = across ? [delta, 0] : [0, delta];
                    // what the wheel may move is read just before it turns, and again once the step settled (as for a swipe)
                    let st;
                    if (r)
                        st = await r.loc.evaluateHandle(movedBefore).catch(() => undefined);
                    else {
                        const h = await page.evaluateHandle(([px, py]) => document.elementFromPoint(px, py) ?? document.scrollingElement ?? document.body, [x, y]).catch(() => undefined);
                        st = await h?.evaluateHandle(movedBefore).catch(() => undefined);
                        h?.dispose().catch(() => { });
                    }
                    sending = 'scroll';
                    try {
                        // the mouse has no wait of its own: a page that holds its main thread is waited for within the step's wait,
                        // and a wheel is never turned after a move that page did not answer (rawInTime)
                        const raw = rawInTime(page, 'scroll', timeout, session.signal);
                        await raw(page.mouse.move(x, y));
                        // a target: what lies at that point now that the pointer is there (also an element the hover just showed).
                        // Another element on top would take the wheel and scroll itself, and the step would pass on the target's
                        // behalf, so it fails before the wheel turns. One evaluation; a page shown zoomed or a frame is not asked
                        // (coverAtInPage), and a child of the target or an element around it is the target
                        const cover = r ? await r.loc.evaluate(coverAtInPage, { x, y }, { timeout: 500 }).catch(() => undefined) : undefined;
                        if (cover)
                            throw new Error(`${q(s.target ?? '')} is covered by ${cover} where the wheel turns (${Math.round(x)}, ${Math.round(y)}): the pointer was moved there and the wheel was not turned`);
                        await raw(page.mouse.wheel(dx, dy));
                    }
                    catch (e) {
                        st?.dispose().catch(() => { });
                        throw e;
                    }
                    after = async (want) => {
                        if (!st)
                            return want ? 'what the wheel moved was not checked: the page could not be read before it' : undefined;
                        try {
                            return want ? wheelLine({ dir: w.dir, end: w.end, px }, await st.evaluate(movedAfter, MOVED_CAP_MS), MOVED_CAP_MS) : undefined;
                        }
                        catch (e) {
                            return `what the wheel moved was not checked: ${pwFirstLine(e)}`;
                        }
                        finally {
                            st.dispose().catch(() => { });
                        }
                    };
                    // the spec turns the wheel where the step did: over the part of the element on the screen, or the middle of it
                    const move = r
                        ? `await ${r.code}.scrollIntoViewIfNeeded(); { const b = (await ${r.code}.boundingBox())!; const v = page.viewportSize()!; await page.mouse.move((Math.max(0, b.x) + Math.min(v.width, b.x + b.width)) / 2, (Math.max(0, b.y) + Math.min(v.height, b.y + b.height)) / 2); }`
                        : '{ const v = page.viewportSize()!; await page.mouse.move(v.width / 2, v.height / 2); }';
                    recorded = { ...s, ...(r ? { target: r.record, frame: r.frame, ...keep(r) } : {}), code: `${move} await page.mouse.wheel(${dx}, ${dy});` };
                    break;
                }
                case 'fill':
                case 'type':
                case 'select': {
                    const value = s.value ?? '';
                    // type without a target: the keys go to the element that has focus (a search dialog that opened with its field
                    // in focus), as a person's do. The line names that element; with nothing in focus nothing is typed.
                    if (s.do === 'type' && !s.target && !s.within) {
                        // a dialog that has just opened moves the focus to its field a moment later: that moment is waited for, only
                        // while no field has the focus (keys typed at a button are lost)
                        let at = await focused(page);
                        for (const end = Date.now() + Math.min(timeout, FOCUS_WAIT_MS); !at?.field && Date.now() < end;) {
                            if (session.signal?.aborted)
                                throw new CancelledError();
                            await sleep(50);
                            at = await focused(page);
                        }
                        if (!at?.field)
                            throw new Error(`"type" without a target types into the field that has focus, and ${at ? `none has it now (the focus is on ${at.what})` : 'no element has focus now'}: click the field first, or name it as the target`);
                        const used = boundVars.get(s);
                        if (used?.length && at.password)
                            for (const [k, v] of used)
                                session.redactor.addSecret(v, k);
                        sending = 'type';
                        // the keyboard has no wait of its own: the keys are sent one by one, each bounded by the step's wait (rawInTime),
                        // so a page whose handler takes a while for each key still gets them all. A cancel of the call is looked at
                        // before each key, and no key is sent after one that the page did not answer in time
                        const keys = [...value];
                        const inTime = rawInTime(page, 'type', timeout, session.signal);
                        for (let i = 0; i < keys.length; i++) {
                            if (session.signal?.aborted) {
                                if (!i)
                                    throw new CancelledError();
                                throw new SentError(typedWords(i, keys.length, false, 'the call was cancelled while the typing was being sent'));
                            }
                            try {
                                await inTime(page.keyboard.type(keys[i], { delay: 10 }));
                            }
                            catch (e) {
                                const t = e instanceof SentError ? 'the call was cancelled while the typing was being sent' : /^Timeout \d+ms exceeded/.exec(String(e?.message))?.[0];
                                if (t)
                                    throw new SentError(typedWords(i, keys.length, true, e instanceof SentError ? t : `${t} while the typing was being sent`));
                                throw e;
                            }
                        }
                        note = `into ${at.what}, which has focus`;
                        recorded.code = `await page.keyboard.type(${V(value)});`;
                        break;
                    }
                    const r = await resolve(need(s, 'target'), 'fill', timeout, s.frame, opt);
                    // A placeholder value typed into a password-like field is a secret: hide it wherever it shows up later.
                    const used = boundVars.get(s);
                    if (used?.length && s.do !== 'select' && (/pass|pwd|secret|token/i.test(s.target || '') || await r.loc.evaluate((el) => el.type === 'password').catch(() => true))) { // fail closed: a field that cannot be told is a password
                        for (const [k, v] of used)
                            session.redactor.addSecret(v, k);
                    }
                    // fill and select act through the page, not with the pointer: whether a pointer could have got to the field is
                    // read first (one evaluation; the act may change the page), and said when it could not (reach.ts)
                    // (and, beside it, what the field held until now: a form that is opened again may hold it again)
                    const [reach, had] = await Promise.all([
                        s.do === 'type' ? undefined : r.loc.evaluate(reachInPage, undefined, { timeout: 300 }).catch(() => undefined),
                        o.replay ? undefined : r.loc.evaluate(fieldsInPage, undefined, { timeout: 300 }).catch(() => undefined),
                    ]);
                    before = had?.[0]?.v;
                    // the element a fill went to instead of the target: the one field inside a wrapper (see below)
                    let inner;
                    if (s.do === 'fill') {
                        sending = 'fill';
                        try {
                            await r.loc.fill(value, { timeout });
                        }
                        catch (e) {
                            const msg = String(e?.message);
                            // A wrapper that carries the role of its field (a combobox role on the box around the input) or holds it (a
                            // search box with its icon): the one field shown inside it is filled, and the step says so. Several fields
                            // are never guessed between.
                            if (/Element is not an <input>, <textarea>/.test(msg)) {
                                const found = await r.loc.evaluate(fieldsInsideInPage).catch(() => undefined);
                                if (found && found.shown.length > 1)
                                    throw new Error(`${q(s.target)} is not a field, and it holds ${found.shown.length} fields: name the one to fill`);
                                if (found && found.shown.length === 1) {
                                    const loc = r.loc.locator(FIELDS_INSIDE).nth(found.shown[0]);
                                    await loc.fill(value, { timeout });
                                    inner = { loc, code: `${r.code}.locator(${q(FIELDS_INSIDE)})${found.all > 1 ? `.nth(${found.shown[0]})` : ''}` };
                                    facts.push('filled the field inside it: the target itself is not a field');
                                }
                                else
                                    throw e;
                            }
                            else {
                                if (!/Input of type "file" cannot be filled/.test(msg))
                                    throw e;
                                throw new Error(`${q(s.target)} is a file input: use the upload step, e.g. {"do":"upload","target":${q(s.target)},"value":"photo.png"}`);
                            }
                        }
                        // a field that keeps something else than was typed (maxlength, an input mask, a number field) is a fact
                        // the agent would otherwise only find by reading the value back. Never for passwords or secret values.
                        if (!used?.length && !/pass|pwd|secret|token/i.test(s.target || '')) {
                            const held = await (inner?.loc ?? r.loc).evaluate((el) => (el.type === 'password' || el.value === undefined ? null : { v: String(el.value), ml: el.maxLength })).catch(() => null);
                            if (held && held.v !== value) {
                                const cut = held.ml > 0 && value.length > held.ml && held.v === value.slice(0, held.ml);
                                facts.push(`field holds ${q(held.v.length > 60 ? held.v.slice(0, 59) + '…' : held.v)}${cut ? ` (maxlength ${held.ml})` : ''}`);
                            }
                            // what the field holds now is what a later step of the batch is expected to leave in it
                            if (o.track && held)
                                entered = tracked(inner?.loc ?? r.loc, { kind: 'text', v: held.v });
                        }
                    }
                    if (s.do === 'type') {
                        sending = 'type';
                        await r.loc.click({ timeout });
                        await r.loc.pressSequentially(value, { delay: 10 });
                    }
                    let picked; // the option chosen, as the export names it (see below)
                    if (s.do === 'select') {
                        // The option is looked up in the list first: by label, by value, or by a /pattern/ that one label matches. A
                        // name the list does not have fails with the options it has, in about a second (a list that is still empty or
                        // disabled is waited for the whole time, as before); two labels for one pattern are never guessed between.
                        // A disabled list is read once it is enabled: a page that draws a list again (another country's cities)
                        // disables it meanwhile, and the option at an index read before may be another one then.
                        const until = Date.now() + (s.timeout ?? OPTION_WAIT_MS);
                        const cut = (l) => (l.length > 80 ? l.slice(0, 79) + '…' : l);
                        let opts;
                        let pick;
                        let near; // the option was found by a name it is not written as (chooseOption)
                        for (;;) {
                            if (session.signal?.aborted)
                                throw new CancelledError();
                            opts = await optionsOf(r.loc);
                            if (!opts)
                                break; // not a <select>: Playwright says what it is
                            const by = chooseOption(opts.list, value);
                            if (by.several && !opts.disabled)
                                throw new Error(`${q(value)} matches ${by.several.length} options: ${by.several.slice(0, 8).map((o) => q(cut(o.label))).join(' | ')}. Use the whole name of one; nothing was chosen`);
                            pick = opts.disabled ? undefined : by.one;
                            const loading = opts.disabled || opts.list.length < 2;
                            if (pick || Date.now() >= (loading ? Math.max(until, t0 + timeout) : until))
                                break;
                            await sleep(100);
                        }
                        // No option is written so, and the wait for one is over: the name as fastqa shortened it, or in other case, is
                        // the one enabled option it can mean. Not in a strict batch, a replay or for a value from a variable: those
                        // stay exact. The recorded step then carries the option's exact label, so a replay needs none of this.
                        if (opts && !pick && !opts.disabled && !isRe(value) && !o.replay && !(session.strictNow ?? session.cfg?.strictLocators ?? false) && !(tmpl?.value && /\{\{\w+\}\}/.test(tmpl.value))) {
                            const by = chooseOption(opts.list, value, true);
                            if (by.several)
                                throw new Error(`${q(value)} matches ${by.several.length} options: ${by.several.slice(0, 8).map((x) => q(cut(x.label))).join(' | ')}. Use the whole name of one; nothing was chosen`);
                            pick = by.one;
                            near = by.near;
                        }
                        if (opts && !pick) {
                            if (opts.disabled)
                                throw new Error(`the list stayed disabled for ${timeout}ms: nothing was chosen`);
                            const names = opts.list.slice(0, 12).map((o) => q(cut(o.label))).join(' | ');
                            throw new Error(`no option ${q(value)} in this list${opts.list.length ? `. It has: ${names}${opts.list.length > 12 ? ` (+${opts.list.length - 12} more)` : ''}` : ': it has no options'}`);
                        }
                        if (pick) {
                            // The option is chosen by what it is: its value and its label as they were read, and its place as well
                            // when another option has both. The browser selects, in one step in the page, only an option that matches
                            // all of them. So a list the page drew again between the read and the choice cannot give another option:
                            // one that moved is still the one chosen, and one that is gone is waited for until the step's time is
                            // over, and then nothing is chosen and the page gets no change event.
                            const twin = opts.list.some((o) => o !== pick && o.value === pick.value && o.raw === pick.raw);
                            let got;
                            sending = 'select';
                            try {
                                got = await r.loc.selectOption({ value: pick.value, label: pick.raw, ...(twin ? { index: pick.i } : {}) }, { timeout });
                            }
                            catch (e) {
                                if (!/did not find some options/.test(String(e?.message)))
                                    throw e;
                                const now = await optionsOf(r.loc);
                                const names = now?.list.length ? `. It has now: ${now.list.slice(0, 12).map((o) => q(cut(o.label))).join(' | ')}${now.list.length > 12 ? ` (+${now.list.length - 12} more)` : ''}` : '';
                                throw new Error(`the list was drawn again before the choice and no longer has the option ${q(cut(pick.label))} as it was read${pick.value ? ` (value ${q(cut(pick.value))})` : ''}: nothing was chosen${names}`);
                            }
                            if (got.length !== 1 || got[0] !== pick.value)
                                throw new Error(`the list was drawn again before the choice: the option at the place of ${q(cut(pick.label))} is now ${got.length ? q(cut(got[0])) : 'none'} (its value), which was chosen`);
                            // the export names the option as Playwright reads it: the step's own value when it is the option's label or
                            // value as the browser gives them, else the browser's label (a label with no-break spaces, or a pattern), else
                            // its place when two options carry that label
                            const list = opts.list;
                            if (isRe(value) || (value !== pick.raw && value !== pick.value))
                                picked = list.filter((o) => o.raw === pick.raw).length === 1 ? `{ label: ${q(pick.raw)} }` : `{ index: ${pick.i} }`;
                            if (near) {
                                facts.push(`chose ${q(cut(pick.label))} (${near === 'cut' ? 'the one option shortened to that name' : 'the one option that differs only by upper and lower case'})`);
                                exact = pick.label;
                            }
                        }
                        else {
                            sending = 'select';
                            await r.loc.selectOption(value, { timeout });
                        }
                    }
                    if (reach)
                        facts.push(reachLine(reach, s.do === 'select' ? 'The option was chosen' : 'The value was set'));
                    // typed keys and a chosen option: what the control holds now, read once and only for a batch that goes on
                    if (o.track && s.do !== 'fill' && !secret()) {
                        const was = await r.loc.evaluate(heldInPage, undefined, { timeout: HELD_READ_MS }).catch(() => null);
                        if (was)
                            entered = tracked(r.loc, was);
                    }
                    const method = s.do === 'select' ? 'selectOption' : s.do === 'type' ? 'pressSequentially' : 'fill';
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await ${inner?.code ?? r.code}.${method}(${picked ?? V(value)});`, ...(exact !== undefined ? { value: exact } : {}) };
                    break;
                }
                case 'press': {
                    const key = need(s, 'value');
                    if (s.target) {
                        const r = await resolve(s.target, 'fill', timeout, s.frame, opt);
                        // a disabled form control (itself, by its fieldset, or in an inert part of the page) cannot take the focus: the
                        // key would go to the page instead, and the step would pass. Any other target is pressed on as before
                        const off = await r.loc.evaluate(offControlInPage, undefined, { timeout: 300 }).catch(() => '');
                        if (off)
                            throw new Error(`${q(s.target)} is ${off === 'inert' ? 'inside an inert part of the page' : 'a disabled control'}, which takes no keys: the key was not sent`);
                        sending = 'press';
                        await r.loc.press(key, { timeout });
                        recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await ${r.code}.press(${q(key)});` };
                    }
                    else {
                        sending = 'press';
                        // the keyboard has no wait of its own: bounded by the step's wait (rawInTime). A call cancelled by now sends no key
                        if (session.signal?.aborted)
                            throw new CancelledError();
                        await rawInTime(page, 'press', timeout, session.signal)(page.keyboard.press(key));
                        recorded.code = `await page.keyboard.press(${q(key)});`;
                    }
                    break;
                }
                case 'dialog': {
                    // FQA-07: arm the handling of the next native dialog (alert / confirm / prompt) before the step that opens it.
                    // value: "accept", "dismiss" or "accept:<prompt text>"; target: optional text the message must contain. Unarmed
                    // dialogs are still dismissed and reported, so a destructive confirm is never accepted implicitly.
                    // FQA-11: the command is validated before anything is armed; the prompt answer is kept exactly as written
                    // (whitespace included) and lives only in memory: never in a label, an error, a recording or an export.
                    const v = s.value ?? '';
                    const m = /^\s*(accept|dismiss)\s*$/i.exec(v) ?? /^\s*(accept)\s*:([\s\S]*)$/i.exec(v);
                    // the value may be the answer itself, mistyped: never echoed, not even in part
                    if (!m)
                        throw new Error('"dialog" needs value "accept", "dismiss" or "accept:<prompt text>"');
                    const action = m[1].toLowerCase();
                    const promptText = action === 'accept' ? m[2] : undefined;
                    const tAnswer = promptText !== undefined ? /^\s*accept\s*:([\s\S]*)$/i.exec(tmpl?.value ?? '')?.[1] : undefined;
                    if (promptText !== undefined) {
                        const unbound = /\{\{(\w+)\}\}/.exec(promptText);
                        if (unbound)
                            throw new Error(`"dialog": {{${unbound[1]}}} has no value. Pass it in vars or set FASTQA_VAR_${unbound[1]} (fastqa never stores a literal prompt answer)`);
                        // hidden in every later output of this session, whatever it looks like (very short values excepted: see privacy)
                        const used = boundVars.get(s);
                        if (used?.length)
                            for (const [k, val] of used)
                                session.redactor.addSecret(val, k);
                        else
                            session.redactor.addSecret(promptText, PROMPT_VAR);
                    }
                    session.armDialog({ action, promptText, expect: s.target?.trim() || undefined });
                    const templated = tAnswer !== undefined && /\{\{\w+\}\}/.test(tAnswer);
                    note = `the next dialog will be ${action === 'accept' ? 'accepted' : 'dismissed'}${s.target ? ` if its message contains ${q(s.target)}` : ''}` +
                        (promptText !== undefined && !templated ? ` (the answer is not saved: a replay reads it from {{${PROMPT_VAR}}})` : '');
                    // a recording keeps the placeholder, never the answer: a templated answer as written, a literal one as {{dialog_answer}}
                    const keptAnswer = promptText === undefined ? undefined : templated ? tAnswer : `{{${PROMPT_VAR}}}`;
                    recorded = { do: 'dialog', ...(s.target ? { target: s.target } : {}), value: keptAnswer === undefined ? action : `accept:${keptAnswer}` };
                    recorded.code = `page.once('dialog', async (d) => { ${s.target ? `expect(d.message()).toContain(${q(s.target)}); ` : ''}await d.${action}(${keptAnswer !== undefined ? envLiteral(keptAnswer) : ''}); });`;
                    break;
                }
                case 'wait': {
                    if (s.target) {
                        const r = await resolve(s.target, 'any', timeout, s.frame, opt);
                        await r.loc.waitFor({ state: 'visible', timeout });
                        recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await ${r.code}.waitFor();` };
                    }
                    else {
                        const asked = Number(s.value || 500);
                        const ms = Math.min(asked, WAIT_CAP_MS);
                        await sleep(ms);
                        // a longer wait is cut short: said, so that the time that was not waited is not taken for waited
                        if (asked > WAIT_CAP_MS)
                            facts.push(`waited ${ms} ms: a wait is capped at ${WAIT_CAP_MS / 1000} s (asked ${asked})`);
                        recorded.code = `await page.waitForTimeout(${ms});`;
                    }
                    break;
                }
                case 'cookies': {
                    // Cookie banner: click its accept / reject button. A page without a banner passes: the line says what happened.
                    const choice = need(s, 'value').toLowerCase();
                    if (!COOKIE_CHOICES.includes(choice))
                        throw new Error(`"cookies" needs value "accept" or "reject", got ${q(s.value)}`);
                    recorded = { do: 'cookies', value: choice, code: `await fq.cookies(${q(choice)});` };
                    // a bot check page is not the site: it has no banner of the site's, and "none found" would read as the site's answer
                    if (BOT_TITLE.test((await pageRead(page, 'the title of the page', () => page.title()).catch(() => '')).trim())) {
                        note = 'not looked for: the page is a bot check page, not the site';
                        break;
                    }
                    let origin = '';
                    try {
                        origin = new URL(page.url()).origin;
                    }
                    catch { /* about:blank */ }
                    // A site gets the full wait for its banner once per browser context. Later pages of it get a short one: the answer is
                    // usually remembered, but a page can still show its banner a moment after loading.
                    const out = await dismissCookies(page, choice, s.timeout ?? (session.consentAsked.has(origin) ? COOKIE_RECHECK_MS : COOKIE_WAIT_MS), () => session.quietFor());
                    session.consentAsked.add(origin);
                    note = describeOutcome(out, choice);
                    break;
                }
                case 'upload': {
                    // The files are ready (or the value refused) before any waiting for the target.
                    const files = await prepareUpload(s.value ?? '', () => session.uploadDir());
                    const paths = files.map((f) => f.path);
                    // paths when the browser can open them (fast, no size limit); otherwise the bytes themselves
                    const payload = sendAsBytes(paths, { platform: process.platform, cdpUrl: process.env.FASTQA_CDP_URL }) ? await asBytes(files) : paths;
                    const r = await session.resolveUpload(s.target, timeout, s.frame);
                    if (r.loose)
                        took = r.loose;
                    let accept = '';
                    if (r.input) {
                        // setInputFiles ignores `disabled`; a person cannot choose a file there, so neither can the step
                        const disabled = () => r.loc.evaluate((el) => !!(el.control ?? el).disabled);
                        if (!(await poll(session.signal, async () => !(await disabled()), timeout)))
                            throw new Error('the file input is disabled');
                        accept = await r.loc.evaluate((el) => (el.control ?? el).accept || '').catch(() => '');
                        sending = 'upload';
                        await r.loc.setInputFiles(payload, { timeout });
                    }
                    else {
                        // a styled button or drop zone: its click opens the file picker, which gets the files. The wait for the picker
                        // starts when the click has landed, so a button that takes a while to become clickable is not misjudged.
                        let fc;
                        let wake = () => { };
                        const onChooser = (c) => { fc = c; wake(); };
                        page.on('filechooser', onChooser);
                        session.uploading = true; // this picker is the step's own, not news for the facts
                        try {
                            sending = 'upload';
                            await r.loc.click({ timeout });
                            if (!fc)
                                await new Promise((res) => { wake = res; setTimeout(res, CHOOSER_WAIT_MS); });
                        }
                        finally {
                            page.off('filechooser', onChooser);
                            session.uploading = false;
                        }
                        const chooser = fc;
                        if (!chooser)
                            throw new Error(`clicking ${q(s.target)} opened no file picker. Target the file input itself: the snapshot lists it as "file", hidden ones too`);
                        accept = await chooser.element().evaluate((el) => el.accept || '').catch(() => '');
                        await chooser.setFiles(payload, { timeout });
                    }
                    note = files.length ? files.map((f) => `${f.name} (${f.detail}${accepts(accept, f.name) ? '' : `; not in accept=${q(accept)}`})`).join(', ') : 'selection cleared';
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await fq.upload(${r.code}, ${V(s.value ?? '')});` };
                    break;
                }
                case 'expect_text':
                case 'expect_no_text': {
                    // A target and no value: plain text as the target is the text to look for on the whole page (agents write it so),
                    // and the line says it was read so. A ref or a selector names an element: then the value is what is missing.
                    let asText = '';
                    if ((s.value === undefined || s.value === '') && s.target?.trim()) {
                        const t = s.target.trim();
                        if (/^e\d+$/.test(t) || looksLikeSelector(t))
                            throw new Error(`"${s.do}" needs "value": the text to look for in ${q(t)}`);
                        s = { ...s, target: undefined, value: t };
                        asText = 'no value given: read as the text to look for';
                    }
                    const text = need(s, 'value');
                    const want = s.do === 'expect_text';
                    if (!want)
                        validPattern(text);
                    let hitChain;
                    let sample = '';
                    let hitText = ''; // the text the value was found in (an element's, a container's, a frame's)
                    let noBox = false;
                    // a pattern with ^ or $: the text is read as lines, so the two are the ends of a line of the page
                    const byLine = anchored(text);
                    const ok = await poll(session.signal, async () => {
                        if (s.target) {
                            const r = await resolve(s.target, 'any', 500, s.frame, opt);
                            sample = await r.loc.innerText({ timeout: 500 });
                            hitChain = r.frame;
                            hitText = sample;
                            return textMatches(sample, text) === want;
                        }
                        // within a container: only its text counts (another row saying the same is not this row); a container that is
                        // not there proves nothing either way
                        if (s.within) {
                            const pool = await session.withinTexts(s.within, s.frame, byLine);
                            noBox = !pool.length;
                            if (noBox)
                                return false;
                            sample = pool.map((x) => x.text).join(' | ');
                            const hit = pool.find((x) => textMatches(x.text, text));
                            hitChain = hit?.chain.length ? hit.chain : undefined;
                            hitText = hit?.text ?? '';
                            return !!hit === want;
                        }
                        // whole page: main document + open shadow roots + every visible iframe
                        const texts = await session.deepTexts(byLine);
                        const frameFilter = s.frame ? new Set((await session.scopesFor(s.frame)).map((c) => c.join(' >> '))) : null;
                        const pool = frameFilter ? texts.filter((x) => frameFilter.has(x.chain.join(' >> '))) : texts;
                        sample = pool.map((x) => x.text).join(' | ');
                        const hit = pool.find((x) => textMatches(x.text, text));
                        hitChain = hit?.chain.length ? hit.chain : undefined;
                        hitText = hit?.text ?? '';
                        return !!hit === want;
                    }, timeout);
                    if (!ok && noBox)
                        throw new Error(`no container shows ${q(s.within)}, so ${q(text)} could not be checked within it`);
                    const read = asText ? ` (${asText})` : '';
                    if (!ok && want) {
                        // on the whole page: the lines nearest to what was asked for (a count that differs by a few, another
                        // wording), which is what the next call would have been made to read. One more look, only on this failure.
                        const lines = s.target || s.within ? [] : (await session.deepTexts(true).catch(() => [])).map((x) => x.text);
                        // …or, for a value (an amount, a date), the page's values of the same form with their labels
                        const byWords = nearLines(lines, text);
                        const near = byWords.length ? byWords : shapeLines(lines, text);
                        // the text is the name of an element (a picture link's alt text, a button's label) and not shown as text: said,
                        // with the element, since a check of the name is what was meant. One more look, only on this failure
                        const named = s.target || s.within || isRe(text) ? [] : await session.namedOnly(text).catch(() => []);
                        const name = named.length ? ` It is not shown as text, but it is the name of ${named.join(' and ')}, from a label, an alt text or a title: expect_visible checks an element by its name.` : '';
                        throw new Error(`text ${q(text)} not found${s.within ? ` within ${q(s.within)}` : ''}${read}.${name} ${near.length ? `Nearest on the page: ${near.map((l) => q(l)).join(' | ')}` : `Visible text starts: ${q(oneSpace(sample).slice(0, 300))}`}`);
                    }
                    if (!ok)
                        throw new Error(`text ${q(text)} is still present${s.within ? ` within ${q(s.within)}` : ''}${read}`);
                    note = asText;
                    // a pattern that passed: what it matched, with its line. The page's text is read as lines for that (one more
                    // look, only here); a match that only the text in one piece has (across two lines) is shown from that text.
                    if (want && isRe(text)) {
                        let lines = hitText;
                        let blobs = [hitText]; // every text the step read, as lines: where else the pattern matches
                        if (!s.target && !byLine) {
                            const pool = s.within ? await session.withinTexts(s.within, s.frame, true).catch(() => []) : await session.deepTexts(true).catch(() => []);
                            const key = (hitChain ?? []).join(' >> ');
                            lines = (pool.find((x) => x.chain.join(' >> ') === key && matchedLine(x.text, text) !== undefined) ?? pool.find((x) => matchedLine(x.text, text) !== undefined))?.text ?? '';
                            blobs = pool.map((x) => x.text);
                        }
                        const got = matchedLine(lines, text) ?? matchedLine(oneSpace(hitText), text);
                        if (got) {
                            // one of several lines that match: said with the next ones, since the step may have passed on another line
                            // than the one that was meant
                            const more = otherMatches(blobs, text, got);
                            const also = more.n ? ` (the first of ${more.n + 1} lines that match; also ${more.shown.map((l) => q(l)).join(', ')}${more.n > more.shown.length ? ', …' : ''})` : '';
                            note = `${note ? `${note}; ` : ''}matched ${q(got)}${also}`;
                        }
                    }
                    else if (want && !s.target && !s.within) {
                        // a plain text that the page shows several times: a check on it says little about any one place
                        const n = timesShown(hitText, text);
                        if (n > 1)
                            note = `${note ? `${note}; ` : ''}shown ${n} times on the page`;
                    }
                    const sc = Session.codePrefix(hitChain);
                    // Playwright's getByText reads an element's text without the space a line break makes ("Shopping cart<br>(1)" is
                    // "Shopping cart(1)"), where the step sees one: in the spec, white space in a plain value matches any white space
                    // or none, so the spec finds what the step found
                    const tx = isRe(text) || !/\s/.test(text.trim()) ? regexOrString(text) : `new RegExp(${q(escapeRe(oneSpace(text).trim()).replace(/ /g, '\\s*'))})`;
                    recorded = { ...s, ...(asText && tmpl?.target ? { value: tmpl.target } : {}), frame: hitChain ?? (Array.isArray(s.frame) ? s.frame : undefined) };
                    if (asText)
                        delete recorded.target;
                    recorded.code = s.within && !s.target
                        ? `// fastqa:unsupported ${s.do} ${q(text)} within ${q(s.within)} (container text check; enforced by fastqa replay only)`
                        : want
                            ? `await expect(${sc}.getByText(${tx}).first()).toBeVisible();`
                            : `await expect(${sc}.getByText(${tx})).toHaveCount(0);`;
                    break;
                }
                case 'expect_url': {
                    const v = need(s, 'value');
                    if (!(await poll(session.signal, async () => matches(page.url(), v), timeout)))
                        throw new Error(`url is ${q(page.url())}, expected ${q(v)}`);
                    recorded.code = `await expect(page).toHaveURL(${isRe(v) ? reCode(v) : 'new RegExp(' + q(escapeRe(v)) + ')'});`;
                    break;
                }
                case 'expect_title': {
                    const v = need(s, 'value');
                    if (!(await poll(session.signal, async () => matches(await page.title(), v), timeout)))
                        throw new Error(`title is ${q(await page.title())}`);
                    recorded.code = `await expect(page).toHaveTitle(${isRe(v) ? reCode(v) : 'new RegExp(' + q(escapeRe(v)) + ')'});`;
                    break;
                }
                case 'expect_value': {
                    // FQA-23: an empty expected value means an empty field (it used to match any value: "" is in every string).
                    // Otherwise the value is contained in the field, or a /regex/ matches it; the export says exactly the same.
                    // The value a person sees: a field's text; a checkbox, radio button or switch is "checked" or "unchecked"; a
                    // progress bar, <progress> or <meter> is its number. Anything else has no value: said at once, not after the wait.
                    const v = s.value ?? '';
                    const r = await resolve(need(s, 'target'), 'value', timeout, s.frame, opt);
                    target = r.loc;
                    // what kind of field it is, read with time of its own (a tiny step timeout must not make it unknown); unknown is
                    // treated as a password field (fail closed, FQA-199)
                    const k = await r.loc.evaluate(valueKindInPage, undefined, { timeout: Math.max(timeout, 2_000) }).catch(() => ({ kind: 'field', what: 'field of unknown kind', prop: false }));
                    const who = shownTarget(s.target);
                    if (k.kind === 'none')
                        throw new Error(`${who} is not a field and has no value: expect_text checks its text`);
                    // a password or hidden field (or one that holds a secret the server knows) is compared only for equality with one
                    // {{variable}} the operator set: a value written in clear, a pattern or a part would tell its value by passing or
                    // failing, and a failure never shows what the field holds (FQA-199)
                    const oneVar = !!(tmpl?.value && /^\{\{\w+\}\}$/.test(tmpl.value) && s.value !== tmpl.value);
                    let secretField = k.kind === 'field' && /^(password|hidden) field$|unknown kind/.test(k.what);
                    // a final refusal (TargetResolutionError without retry): poll() hands it on instead of trying again
                    const refuseSecret = () => new TargetResolutionError(`${who} is ${secretField && k.what !== 'field' ? `a ${k.what}` : 'a field that holds a secret'}: its value is compared only for equality with one {{variable}} you set (a value written in clear, a pattern or a part would tell it by passing or failing)`);
                    if (secretField && !oneVar)
                        throw refuseSecret();
                    const state = k.kind === 'state';
                    const num = k.kind === 'number';
                    const want = v.trim().toLowerCase();
                    if (state && want !== 'checked' && want !== 'unchecked')
                        throw new Error(`${who} is a ${k.what}: its value is "checked" or "unchecked"`);
                    if (num && !isRe(v) && (!v.trim() || !Number.isFinite(Number(v.trim()))))
                        throw new Error(`${who} is a ${k.what}: its value is a number, expected ${q(v)}`);
                    let actual = '';
                    // exact (a script's toHaveValue): the whole value, as Playwright compares it; a secret field: equality always
                    const exact = !!s.exact || secretField;
                    const same = (a) => (state ? a === want
                        : num ? (isRe(v) ? matches(a, v) : a !== '' && Number(a) === Number(v.trim()))
                            : exact && !isRe(v) ? a === v
                                : k.kind === 'text' ? (v === '' ? !a.trim() : textMatches(a, v))
                                    : v === '' ? a === '' : matches(a, v));
                    const read = () => (k.kind === 'field' ? r.loc.inputValue({ timeout: 300 }) : r.loc.evaluate(valueInPage, undefined, { timeout: 300 }));
                    // a field whose value holds a secret the server knows (a {{variable}} typed into it) is a secret field too
                    const ok = await poll(session.signal, async () => {
                        actual = await read();
                        if (!secretField && actual && session.redactor.text(actual) !== actual) {
                            secretField = true;
                            if (!oneVar)
                                throw refuseSecret();
                        }
                        return secretField ? actual === v : same(actual);
                    }, timeout);
                    if (!ok)
                        throw new Error(secretField ? `${who} does not hold the value of ${tmpl?.value} (neither value is shown)` : `value is ${q(actual)}, expected ${v === '' ? 'an empty field' : q(state ? want : v)}`);
                    // the export asserts the same thing: the checked state, the number (the property a <progress> or <meter> draws,
                    // or the aria-valuenow a progress bar says), or the field's value
                    // a {{variable}}: the export reads it from the environment, as replay does; the value itself never enters the code
                    const templated = !!(tmpl?.value && /\{\{\w+\}\}/.test(tmpl.value));
                    const code = state ? `await expect(${r.code}).${want === 'checked' ? '' : 'not.'}toBeChecked();`
                        : templated && !isRe(v) ? `await expect(${r.code}).${k.kind === 'text' ? 'toContainText' : 'toHaveValue'}(${V(v)});`
                            : num && k.prop ? (isRe(v) ? `await expect.poll(() => ${r.code}.evaluate((el: any) => String(el.value))).toMatch(${reCode(v)});` : `await expect(${r.code}).toHaveJSProperty('value', ${Number(v.trim())});`)
                                : num ? `await expect(${r.code}).toHaveAttribute('aria-valuenow', ${isRe(v) ? reCode(v) : q(actual)});`
                                    : k.kind === 'text' && v !== '' && !isRe(v) && /\s/.test(v.trim()) ? `await expect(${r.code}).toHaveText(new RegExp(${q(escapeRe(oneSpace(v).trim()).replace(/ /g, '\\s*'))}));`
                                        : `await expect(${r.code}).${k.kind === 'text' ? 'toHaveText' : 'toHaveValue'}(${v === '' ? q('') : isRe(v) ? reCode(v) : `new RegExp(${q(escapeRe(v))})`});`;
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code };
                    break;
                }
                case 'expect_visible':
                case 'expect_enabled':
                case 'expect_disabled': {
                    const r = await resolve(need(s, 'target'), 'any', timeout, s.frame, opt);
                    if (s.do === 'expect_visible') {
                        // Playwright calls visible what has a box. One that lies outside the page's own edges (a closed menu moved
                        // above the top, a drawer left of the left edge) is seen by nobody: waited for like any other check, then
                        // a failure that says where it is. One evaluation on a pass.
                        // Unread (it left the page meanwhile): not visible, and waited for as well, within the step's time. Of several
                        // matches of a selector, when the first lies outside and another does not, a person sees that one.
                        // Found and read in one evaluation: an element found in one and read in the next may have left the page in
                        // between, and one that is in no document has no box, which reads as "not outside".
                        const where = async () => { const all = await r.loc.evaluateAll(offPageInPage).catch(() => []); return all.length ? all[0] : undefined; };
                        const another = async () => !!r.many && (await r.many.evaluateAll(offPageInPage).catch(() => [])).some((x) => x === null);
                        let off = await where();
                        for (;;) {
                            if (off && (await another())) {
                                off = null;
                                note = 'the first match lies outside the page\'s edges; another is on the page';
                            }
                            if (off === null || Date.now() + 100 >= t0 + timeout)
                                break;
                            if (session.signal?.aborted)
                                throw new CancelledError();
                            await sleep(100);
                            const now = await where();
                            // unread while it is still there (a slow page): what was read before stands
                            off = now === undefined && off && (await r.loc.count().catch(() => 0)) > 0 ? off : now;
                        }
                        if (off === undefined)
                            throw new Error('element is not visible: it left the page while the step waited');
                        if (off)
                            throw new Error(off.fixed
                                ? `it is in the page but fixed ${off.side === 'above' ? 'above the top of the screen' : "left of the screen's left edge"} (by ${off.by}px), so nobody sees it now: a closed menu is kept so, and so is a bar the page hides while it is scrolled`
                                : `it is in the page but lies ${off.side === 'above' ? 'above the top of the page' : "left of the page's left edge"} (by ${off.by}px), where no scrolling brings it onto the screen: a closed menu or drawer is kept so`);
                    }
                    // Visible says nothing of where: on the screen now, or further down the page. Said, so no screenshot is needed
                    // to know it. One evaluation on a pass; not for an element of a frame, whose window is not the screen.
                    if (s.do === 'expect_visible' && !r.frame) {
                        const at = await r.loc.evaluate(whereInPage, undefined, { timeout: 300 }).catch(() => undefined);
                        if (at)
                            note = note ? `${note}; ${at}` : at;
                    }
                    if (s.do === 'expect_enabled' && !(await poll(session.signal, () => r.loc.isEnabled(), timeout)))
                        throw new Error('element is disabled');
                    if (s.do === 'expect_disabled' && !(await poll(session.signal, () => r.loc.isDisabled(), timeout)))
                        throw new Error('element is enabled');
                    const m = s.do === 'expect_visible' ? 'toBeVisible' : s.do === 'expect_enabled' ? 'toBeEnabled' : 'toBeDisabled';
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await expect(${r.code}).${m}();` };
                    break;
                }
                case 'expect_hidden': {
                    // FQA-10: passes when no element of the target is visible: none exists in a valid scope, or every match is hidden.
                    // An invalid selector, an unknown ref, a frame or container that is not there is never read as "hidden".
                    const target = need(s, 'target');
                    const end = Date.now() + timeout;
                    let visible = 0;
                    let unsure = '';
                    const seen = { off: 0 }; // matches that have a box but lie outside the page's edges, where nobody sees them
                    for (;;) {
                        try {
                            visible = await session.visibleCount(target, s.frame, s.within, seen);
                            unsure = '';
                            if (!visible)
                                break;
                        }
                        catch (e) {
                            if (e instanceof TargetResolutionError && !e.retry)
                                throw e;
                            // the container (within) or frame is not on the page: nothing inside it can be visible. Passes, and says so,
                            // so a misspelt container name is seen in the result instead of passing silently
                            if (e instanceof TargetResolutionError && e.absentScope) {
                                note = `${e.message.replace(/, so .*$/, '')}: nothing inside it is visible`;
                                visible = 0;
                                unsure = '';
                                break;
                            }
                            unsure = pwFirstLine(e);
                        }
                        if (Date.now() >= end)
                            break;
                        if (session.signal?.aborted)
                            throw new CancelledError();
                        await sleep(50);
                    }
                    if (unsure)
                        throw new Error(`could not verify that ${q(target)} is hidden: ${unsure}`);
                    if (visible)
                        throw new Error(`element is still visible${visible > 1 ? ` (${visible} visible matches)` : ''}`);
                    // it has a box, so Playwright calls it visible: the line says why the step does not, and the spec asks what
                    // Playwright can answer for it (it is not in the viewport)
                    if (seen.off && !note)
                        note = `in the page, but outside its edges where no scrolling shows it`;
                    // Only a raw selector can be exported faithfully: a semantic target is resolved by several strategies at run time.
                    // The export says exactly what replay checks: no visible match.
                    const raw = /^testid=/.test(target) ? `page.getByTestId(${q(target.slice(7))})` : `page.locator(${q(target.replace(/^css=/, ''))})`;
                    const hiddenChain = parseChainTarget(target);
                    recorded.code = hiddenChain ? (seen.off ? `await expect(${chainCode(hiddenChain)}.first()).not.toBeInViewport(); // outside the page's edges, though it has a box` : `await expect(${chainCode(hiddenChain)}.filter({ visible: true })).toHaveCount(0);`)
                        : /^(css=|#|\[|\.|testid=)/.test(target) && !s.frame && !s.within
                            ? seen.off ? `await expect(${raw}.first()).not.toBeInViewport(); // outside the page's edges, though it has a box`
                                : `await expect(${raw}.filter({ visible: true })).toHaveCount(0);`
                            : `// fastqa:unsupported expect_hidden ${q(target)} (semantic target; enforced by fastqa replay only)`;
                    break;
                }
                case 'expect_count': {
                    // The target is a CSS selector. Plain words ("Add to cart") are valid CSS too: the tags <add> <to> <cart>, which
                    // nothing matches, so the count was 0 whatever the page showed, "expect 0" passed and "expect 10" failed for the
                    // wrong reason. Words that cannot be meant as a selector are counted by their visible name, and the line says so.
                    const sel = need(s, 'target');
                    const n = Number(need(s, 'value'));
                    // a script's locator (pw=): every match counts, hidden or not, as Playwright's toHaveCount counts them
                    const chain = parseChainTarget(sel);
                    if (chain) {
                        const built = buildChain(page, chain);
                        let c = -1;
                        if (!(await poll(session.signal, async () => (c = await built.loc.count()) === n, timeout)))
                            throw new Error(`count is ${c}, expected ${n}`);
                        recorded.code = `await expect(${built.code}).toHaveCount(${n});`;
                        break;
                    }
                    const byName = !looksLikeSelector(sel);
                    const loc = page.locator(sel.replace(/^css=/, ''));
                    let c = -1;
                    const count = () => (byName ? session.visibleCount(sel, s.frame) : loc.count().catch((e) => { throw invalidSelector(e, sel) ?? e; }));
                    if (!(await poll(session.signal, async () => (c = await count()) === n, timeout)))
                        throw new Error(`count is ${c}, expected ${n}${byName ? ` (visible elements named ${q(sel)})` : openFieldsNote(sel)}`);
                    if (byName)
                        note = `counted by name: ${n} visible element${n === 1 ? '' : 's'} named ${q(sel)}`;
                    recorded.code = byName
                        ? `// fastqa:unsupported expect_count ${q(sel)} ${n} (counted by visible name; enforced by fastqa replay only)`
                        : `await expect(page.locator(${q(sel.replace(/^css=/, ''))})).toHaveCount(${n});`;
                    break;
                }
                case 'expect_request': {
                    // target: "POST /api/orders" | "/api/orders" | "/regex/"; value: "200" | "2xx" | "<400" (default: < 400)
                    const spec = need(s, 'target').trim();
                    const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i.exec(spec);
                    const method = m?.[1].toUpperCase();
                    const urlPart = m ? m[2] : spec;
                    const want = (s.value || '<400').trim();
                    const okStatus = (st) => /^\dxx$/i.test(want) ? Math.floor(st / 100) === Number(want[0]) :
                        /^<\d+$/.test(want) ? st > 0 && st < Number(want.slice(1)) :
                            st === Number(want);
                    let seen = [];
                    // FQA-06: by default only the requests of the latest action count, and the latest of them decides, so a success
                    // of an earlier action can never pass an assertion about a later one. Requests attributed to that action come
                    // first; a request the correlation could not attribute (third party, ambiguous) counts only when it started
                    // after the action did. scope "batch" keeps the 1.0.3 meaning: any matching request since the batch started.
                    // FQA-12: "latest" is the request that STARTED last (not the one answered last), and one that started but has no
                    // answer yet decides too: the verdict waits for it, bounded by the step's timeout, instead of judging an earlier
                    // answer. Requests that start after the verdict are late evidence; they never change it.
                    const batchScope = s.scope === 'batch' || !session.lastAction;
                    const la = session.lastAction;
                    const mine = () => new Set((la && session.obs ? session.obs.requestsOf(la.id) : []).map((r) => r.id));
                    let waiting;
                    // the clock of the observer at the start of what is judged: the batch, or the latest action
                    const obsFrom = !session.obs ? 0 : batchScope ? session.obs.now() - (Date.now() - session.mark) : la.startedMs;
                    let others = 0;
                    let otherKinds = '';
                    let early = false; // requests match, and none of them is the latest action's
                    const ok = await poll(session.signal, async () => {
                        const all = session.since(session.mark).filter((e) => e.kind === 'http' && (!method || e.method === method) && urlMatches(e.url, urlPart));
                        let hits = all;
                        waiting = undefined;
                        others = 0;
                        early = false;
                        if (!batchScope) {
                            const ids = mine();
                            const attributed = all.filter((h) => h.rid && ids.has(h.rid)).sort((a, b) => seqOf(a.rid) - seqOf(b.rid));
                            const open = session.openRequests().filter((r) => ids.has(r.rid) && (!method || r.method.toUpperCase() === method) && urlMatches(r.url, urlPart));
                            const lastOpen = open.reduce((x, r) => (!x || r.seq > x.seq ? r : x), undefined);
                            const lastDone = attributed[attributed.length - 1];
                            if (lastOpen && (!lastDone || lastOpen.seq > seqOf(lastDone.rid))) {
                                waiting = lastOpen.shown;
                                seen = attributed.map((h) => h.text);
                                return false;
                            }
                            // No call to the site is tied to the action: the calls tied to it that go to another site (a map's tiles, a
                            // payment service) are judged, and those tied to no action alone, when they started after it did. One tied
                            // to another action never counts. In the order they started, so the latest of them decides.
                            const counts = (h) => {
                                const tie = h.rid ? session.obs?.tieOf(h.rid, la.id) : undefined;
                                return !tie ? h.t >= la.t : tie.tie === 'own' || (tie.tie === 'loose' && tie.startedMs >= la.startedMs);
                            };
                            hits = attributed.length ? attributed : all.filter(counts).sort((a, b) => (a.rid && b.rid ? seqOf(a.rid) - seqOf(b.rid) : 0));
                        }
                        if (!hits.length && !session.openRequests().some((r) => (!method || r.method.toUpperCase() === method) && urlMatches(r.url, urlPart))) {
                            // no call (fetch, XHR) and no page matches: the other requests that do are judged, as the person who asked
                            // means them (a map's tiles, a script, an event sent as a beacon). One the page cancelled is no answer.
                            const rest = (session.obs?.untrackedSince(obsFrom) ?? []).filter((r) => !r.aborted && (!method || r.method.toUpperCase() === method) && urlMatches(r.url, urlPart));
                            if (rest.length) {
                                const answered = rest.filter((r) => r.status !== undefined || r.failure);
                                const statusOf = (r) => (r.failure ? 0 : r.status);
                                const textOf = (r) => `${r.failure ? 'FAILED' : r.status} ${r.method} ${r.url} (${r.resourceType})`;
                                others = answered.length;
                                otherKinds = [...new Set(answered.map((r) => r.resourceType))].join(', ');
                                seen = answered.map(textOf);
                                const last = rest[rest.length - 1];
                                if (!batchScope && last.status === undefined && !last.failure) {
                                    waiting = `${last.method} ${last.url} (${last.resourceType})`;
                                    return false;
                                }
                                return batchScope ? answered.some((r) => okStatus(statusOf(r))) : answered.length > 0 && okStatus(statusOf(answered[answered.length - 1]));
                            }
                        }
                        seen = (hits.length ? hits : all).map((h) => h.text);
                        early = !hits.length && all.length > 0;
                        const ok = batchScope ? hits.filter((h) => okStatus(h.status)) : hits.slice(-1).filter((h) => okStatus(h.status));
                        // An assertion that passes on 4xx/5xx responses declares them expected (a negative test): every response of this
                        // batch that satisfies it, so two negative submits followed by two assertions are both covered.
                        for (const h of ok)
                            if (h.status >= 400 && h.rid)
                                session.obs?.quality.markExpected(h.rid, `explicit expect_request ${spec} ${want}`);
                        return ok.length > 0;
                    }, timeout);
                    if (!ok) {
                        // what could not be seen is said, so a missing request is never read as proven absence
                        const partial = session.logStart > session.mark || (!batchScope && la && session.obs?.truncatedFor(la.id))
                            ? ' (older requests of this batch were not retained: inconclusive)' : '';
                        if (waiting)
                            throw new Error(`the latest matching request of the latest action (${waiting}) had no response after ${timeout}ms; an earlier answer does not decide it${seen.length ? `. Answered before it: ${seen.slice(-2).join(' ; ')}` : ''}`);
                        // matching requests of an earlier step: said as that, never as a wrong status (they may all be 200)
                        if (early && !batchScope)
                            throw new Error(`${seen.length} matching request${seen.length === 1 ? '' : 's'} seen, but before the latest action${la?.label ? ` (${la.label})` : ''}, which made none: ${seen.slice(-2).join(' ; ')}. Only the latest action's requests are judged; scope "batch" judges every request of this call${partial}`);
                        throw new Error(seen.length ? `request seen but status not ${want}: ${seen.slice(-3).join(' ; ')}${batchScope ? '' : ' (judged: the latest matching request of the latest action)'}${partial}` : `no ${method ? `${method} ` : ''}request matching ${q(urlPart)} ${batchScope ? 'since this run started' : 'from the latest action'}${partial}`);
                    }
                    if (others)
                        note = `judged on ${others} ${otherKinds} request${others === 1 ? '' : 's'}: no call (fetch, XHR) or page matched`;
                    recorded.code = `await fq.expectRequest(${q(spec)}, ${q(want)});`;
                    break;
                }
                case 'expect_permission': {
                    // target: an operation ("POST /api/projects", "/api/x") judged by the backend's answer, or a control ("Delete",
                    // a ref) judged by the UI alone. value: allowed | denied. The operation is never sent by this step: the caller
                    // performs it (as this role) earlier in the batch, and a denied operation is never retried.
                    const op = need(s, 'target').trim();
                    const expected = (s.value || '').trim().toLowerCase();
                    if (expected !== 'allowed' && expected !== 'denied')
                        throw new Error(`"expect_permission" needs value "allowed" or "denied", got ${q(s.value)}`);
                    // an operation is a method (any case) and a path ("delete /api/users/7"), or a path; anything else is a control
                    // ("Delete user" is a button, not a DELETE request)
                    const operation = operationOf(op);
                    let r;
                    if (operation) {
                        const method = operation.method;
                        const urlPart = operation.path;
                        let hits = [];
                        await poll(session.signal, async () => {
                            hits = session.since(session.mark).filter((e) => e.kind === 'http' && (!method || e.method === method) && urlMatches(e.url, urlPart));
                            return hits.length > 0;
                        }, timeout);
                        const rec = (id) => (id ? session.obs?.requests.get(id) : undefined);
                        r = judgeBackend(expected, hits.map((h) => ({ status: h.status, redirected: !!rec(h.rid)?.redirectedFrom })), session.cfg?.permissions?.deniedStatuses ?? [403]);
                        // a denial that was the expectation is not a QA lead of its own (as an asserted negative test)
                        if (r.verdict === 'pass' && expected === 'denied')
                            for (const h of hits)
                                if (h.status >= 400 && h.rid)
                                    session.obs?.quality.markExpected(h.rid, `explicit expect_permission ${op} denied`);
                    }
                    else {
                        let state = 'hidden';
                        try {
                            const t = await resolve(op, 'any', Math.min(timeout, 1500), s.frame, opt);
                            state = (await t.loc.isEnabled().catch(() => true)) ? 'available' : 'disabled';
                        }
                        catch (e) {
                            if (e instanceof AmbiguousTargetError || e instanceof TargetResolutionError)
                                throw e;
                        } // an invalid selector is not a hidden control
                        r = judgeUi(expected, state);
                    }
                    const check = { role: session.role ?? '', operation: op, expected, ...r };
                    session.notePermission(check);
                    if (check.verdict !== 'pass')
                        throw new Error(permissionText(check));
                    note = permissionText(check);
                    recorded.code = `// fastqa:unsupported expect_permission ${q(op)} ${q(expected)} (role checks run in fastqa replay only)`;
                    break;
                }
                case 'expect_no_errors': {
                    // JS exceptions, console.error, network failures and HTTP 5xx since this run started. value "strict" also counts 4xx.
                    const strict = /strict/i.test(s.value || '');
                    const ignore = s.target ? s.target : undefined;
                    const bad = session.since(session.mark).filter((e) => (e.kind !== 'http' || e.status === 0 || e.status >= (strict ? 400 : 500)) && !(ignore && (matches(e.text, ignore) || (!!e.url && matches(e.url, ignore)))));
                    if (bad.length)
                        throw new Error(`${bad.length} error(s): ` + bad.slice(0, 4).map((e) => `${e.kind}: ${e.text.slice(0, 120)}`).join(' ; '));
                    recorded.code = `await fq.expectNoErrors(${q(strict ? 'strict' : '')}${ignore ? ', ' + q(ignore) : ''});`;
                    break;
                }
                case 'expect_accessible': {
                    // value: lowest impact that fails the step: critical | serious (default) | moderate | minor
                    const levels = ['critical', 'serious', 'moderate', 'minor'];
                    const lim = levels.indexOf((s.value || 'serious').toLowerCase());
                    const issues = (await boundedAudit(session, page, () => 'iframe')).filter((i) => levels.indexOf(i.impact) <= (lim < 0 ? 1 : lim));
                    if (issues.length)
                        throw new Error(`${issues.length} accessibility rule(s) violated: ` + issues.slice(0, 4).map((i) => `[${i.impact}] ${i.id} ×${i.count}`).join(', ') + ' — call audit for details');
                    recorded.code = `await fq.expectAccessible(${q((s.value || 'serious').toLowerCase())});`;
                    break;
                }
                default:
                    throw new Error(`Unknown step "${s.do}". Valid: ${STEP_KINDS.join(', ')}`);
            }
        // a value read from the target (expect_text with no value) is kept as recorded above
        if (recorded && exact === undefined && tmpl?.value !== undefined && tmpl.value !== '' && s.do !== 'dialog')
            recorded.value = tmpl.value;
        return { ok: true, ms: Date.now() - t0, line: `✓ ${label}${tookPart(took)}${taken}${nth ?? ''}${whole}${note ? ' — ' + note : ''} (${Date.now() - t0}ms)`, recorded, facts, after, ...(visual ? { visual } : {}), ...(entered ? { entered } : {}), ...(before ? { before } : {}), ...(submitted ? { submitted } : {}), ...(read ? { read } : {}), ...(listed ? { listed } : {}) };
    }
    catch (e) {
        // a point that was not acted on is a refusal, said as that and with its reason: not a failure of the application
        if (e instanceof VisualRefusal) {
            const v = { ...(visual ?? { frame: String(s.point?.frame ?? '').slice(0, 20), x: Number(s.point?.x), y: Number(s.point?.y) }), sent: e.sent ? 'uncertain' : 'no', refused: e.code };
            if (!e.sent && visual?.sent === 'uncertain')
                session.omissions.visual--; // counted before the input, which never left
            return { ok: false, ms: Date.now() - t0, line: `✗ ${label} — ${e.sent ? 'input may have run' : 'refused before input'} (${e.code}): ${e.message}${e.sent || e.message.includes('nothing was sent') ? '' : '; nothing was sent'}`, facts, visual: v };
        }
        const full = String(e?.message || e);
        // an input that may have left before the step failed: said so, once, and never sent again (sentLine)
        const sent = e instanceof SentError ? e.message : sending ? sentLine(full, sending, page.isClosed()) : undefined;
        const msg = sent ?? pwFirstLine(full);
        // a step whose wait ran out: whether the page still answers at all is asked once (a script that holds its main thread
        // answers nothing), for a second. One that does not answer by then is kept as unanswered (session.ts pageRead): a
        // later read waits for it, and goes on once the page answered, until the page has not answered for the step's wait
        // since it was asked; only then it counts as not answering, and no later step or read waits on it again. Only on this
        // failure: a round trip of a millisecond to a page that answers
        if (/^Timeout \d+ms exceeded/.test(pwFirstLine(full)) && !page.isClosed())
            await pageRead(page, 'the page', () => page.evaluate(() => 1), 1000, timeout).catch(() => { });
        return { ok: false, ms: Date.now() - t0, line: `✗ ${label}${tookPart(took)}${taken}${whole} — ${msg}`, facts: [...facts, ...await explain(sent ?? full, s, target)] };
    }
}
/**
 * Why an action on a found element did not happen, from Playwright's own log of its attempts: an element on top that
 * takes the click, or a control that stayed disabled (with the form fields that keep it so). Read only on failure.
 */
/** The page before this one in the tab's history (Chromium's own list, which other origins are in too); null when there
 *  is none, or only about:blank; undefined when the browser cannot say. */
async function earlierEntry(page) {
    const cdp = await page.context().newCDPSession(page).catch(() => undefined);
    if (!cdp)
        return undefined;
    try {
        const h = await cdp.send('Page.getNavigationHistory');
        const prev = h.entries[h.currentIndex - 1];
        return prev && prev.url !== 'about:blank' ? prev.url : null;
    }
    catch {
        return undefined;
    }
    finally {
        await cdp.detach().catch(() => { });
    }
}
async function explain(full, s, target) {
    const who = q(s.target ?? '');
    const cover = /(<[a-z][^>]{0,200}>)[^\n]*?intercepts pointer events/i.exec(full);
    if (cover) {
        const what = cover[1].replace(/<\/[a-z]+>$/i, '');
        // a list over the target (its label, on a page that draws the list in its own style): the step that chooses from it
        return [`${who} is covered by ${what}${/^<select\b/i.test(what) ? ': a list, which a select step chooses from and a click cannot' : ''}`];
    }
    // a control that keeps moving and does not stay over one spot (a slider, a marquee tape): Playwright waits for two
    // still frames, which never come. One that stays over one spot is acted on while it moves (moving.ts).
    if (/element is not stable/.test(full)) {
        // a press finds a control by its ref (by name it looks for fields): the ref the snapshot gave it, when it has one
        const ref = /^e\d+$/.test(s.target ?? '') ? s.target : await target?.getAttribute('data-fq', { timeout: 300 }).catch(() => null);
        const keys = s.do !== 'click' ? '' : ref ? `. press "Enter" on ${ref} clicks it by keyboard` : '. press "Enter" on its ref (from a snapshot) clicks it by keyboard';
        return [`${who} kept moving (an animation): a ${s.do} waits until it holds still, which it never did${keys}`];
    }
    // the element stays outside the screen (Playwright's log repeats it until the wait ends): where it is, and the fixed or
    // sticky element it lies in, which scrolling to it does not move (a header a script moved off the screen)
    if (target && /outside of the viewport/.test(full)) {
        const at = await target.evaluate(outsideInPage, undefined, { timeout: 500 }).catch(() => undefined);
        const where = at?.side ? `, ${at.px}px ${at.side} it` : '';
        const inside = !at?.fixed ? '' : at.fixed.own ? ` It has position: ${at.fixed.pos}.` : ` It is inside ${at.fixed.tag}, which has position: ${at.fixed.pos}.`;
        return [`${who} stays outside the screen${where}; scrolling to it did not bring it in.${inside} A scroll step moves the page as a wheel does`];
    }
    if (target && /element is not enabled/.test(full)) {
        const why = await target.evaluate((el) => {
            const form = el.form || el.closest('form');
            const name = (f) => (f.labels?.[0]?.textContent || f.getAttribute('aria-label') || f.placeholder || f.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
            const bad = form ? Array.from(form.querySelectorAll(':invalid')).filter((f) => f !== form && f !== el) : [];
            return { empty: bad.filter((f) => f.validity?.valueMissing).map(name), invalid: bad.filter((f) => !f.validity?.valueMissing).map(name) };
        }, undefined, { timeout: 500 }).catch(() => undefined);
        const parts = [`${who} stayed disabled`];
        if (why?.empty.length)
            parts.push(`Empty required fields: ${why.empty.slice(0, 5).map((n) => q(n)).join(', ')}`);
        if (why?.invalid.length)
            parts.push(`Invalid fields: ${why.invalid.slice(0, 5).map((n) => q(n)).join(', ')}`);
        return [parts.join('. ')];
    }
    return [];
}
/** The words of an input kind in the sentence that says it may have reached the page. */
const SENT_WORD = {
    click: 'click', dblclick: 'double click', rightclick: 'right-click', hover: 'hover', check: 'tick', uncheck: 'untick',
    fill: 'fill', type: 'typing', press: 'key press', select: 'selection', upload: 'upload', swipe: 'swipe', scroll: 'scroll',
};
const CLOSED_RE = /Target page, context or browser has been closed|Target closed|Browser has been closed/;
/** An input step's failure already said as one that may have reached the page (not read again by the step's catch). */
class SentError extends Error {
}
/**
 * Positive evidence in the driver's log that the input never left: the last attempt it started was refused before any
 * event (not visible, not enabled, not stable, not editable, covered, outside the screen, not attached), or that attempt
 * is a retry still in its pause after a refusal, or the element was never found. A pointer act (click, double click,
 * hover, tick) logs "performing <act> action" just before its events leave, after every check: its last attempt without
 * that line sent nothing. Other missing log lines are never read as evidence: a fill that was delivered ends its log in
 * "waiting for element to be visible, enabled and editable", a key press in "elementHandle.press(...)", an upload in
 * "locator resolved to ...".
 */
function refusedBeforeInput(full) {
    // eslint-disable-next-line no-control-regex
    const lines = full.split('\n').map((l) => l.replace(/\u001b\[[0-9;]*m/g, '').trim()).filter(Boolean);
    const REFUSED = /element is not (visible|enabled|stable|editable|attached)|intercepts pointer events|outside of the viewport|element was detached|not attached to the DOM/;
    let i = -1;
    for (let k = lines.length - 1; k >= 0 && i < 0; k--)
        if (/^- (attempting|retrying) .*action$/.test(lines[k]))
            i = k;
    if (i >= 0) {
        const rest = lines.slice(i + 1);
        if (rest.some((l) => REFUSED.test(l)))
            return true;
        if (/ (click|dblclick|hover|tap) action$/.test(lines[i]))
            return !rest.some((l) => /^- performing /.test(l));
        return /^- retrying /.test(lines[i]) && rest.every((l) => /^- waiting \d+ms$/.test(l));
    }
    // a log without attempts is FastQA's own, of a control that keeps moving (moving.ts): its last line is why the act
    // was not counted (covered, disabled, hidden, never still), found by the control's own guard before a handler ran
    const log = lines.filter((l) => l.startsWith('- '));
    if (log.length && REFUSED.test(log[log.length - 1]))
        return true;
    // the element was never found: the log says only that it was waited for. A log with any other line (an element found,
    // an act started, in words this reading does not know) is no evidence that nothing left, whatever line it lacks
    return log.length > 0 && log.every((l) => /^- waiting for /.test(l)) && !lines.some((l) => /locator resolved to|elementHandle\./.test(l));
}
/**
 * The accessibility audit (a11y.ts) of a page, each of its reads bounded as every read of the page is (session.ts
 * pageRead), and ended by a cancel of the call: a page that does not answer ends it with PageNotAnswering, and a
 * cancelled call with CancelledError. Its reads that were given up are not taken back (the page still runs them).
 */
export function boundedAudit(session, page, frameLabel) {
    const signal = session.signal;
    const cancellable = (p) => {
        if (!signal)
            return p;
        let onAbort;
        return Promise.race([p, new Promise((_, no) => {
                onAbort = () => no(new CancelledError());
                if (signal.aborted)
                    onAbort();
                else
                    signal.addEventListener('abort', onAbort, { once: true });
            })]).finally(() => signal.removeEventListener('abort', onAbort));
    };
    return auditA11y(page, frameLabel, {
        read: (what, run, ms) => (signal?.aborted ? Promise.reject(new CancelledError()) : pageRead(page, what, () => cancellable(run()), ms)),
        held: (e) => e instanceof PageNotAnswering || e instanceof CancelledError,
    });
}
/**
 * A typing step without a target that ended part way: `done` keys of `n` were answered by the page. `during`: the next
 * key had left and was not answered (it may have reached the page); otherwise the call was cancelled between two keys.
 */
function typedWords(done, n, during, head) {
    const rest = n - done - (during ? 1 : 0);
    const left = rest ? `, and the ${rest === 1 ? 'one key' : `${rest} keys`} after it ${rest === 1 ? 'was' : 'were'} never typed` : '';
    return during
        ? `${head}: ${done} of ${n} keys were typed, key ${done + 1} may have reached the page and is not sent again${left}; check what it did before anything is repeated`
        : `${head}: ${done} of ${n} keys were typed and may have reached the page, the other ${n - done} were never typed; check what it did before anything is repeated`;
}
/** The line of a step whose input may have reached the page: how it failed (its time ran out, the call was cancelled, or the window closed). */
function sentWords(kind, how) {
    const w = SENT_WORD[kind] ?? kind;
    const click = kind === 'click' || kind === 'dblclick' || kind === 'rightclick';
    const head = how.timeout ? `${how.timeout} while the ${w} was being sent` : how.cancelled ? `the call was cancelled while the ${w} was being sent` : `the window closed while the ${w} was being sent`;
    const where = how.timeout || how.cancelled ? 'the page' : 'it';
    const why = !click ? '' : how.timeout ? ' (a handler that holds the page does this)' : ' (a window that answers and closes does this)';
    const may = kind === 'hover' ? 'the pointer may have moved onto it; the hover is not sent again' : `the ${w} may have reached ${where}${why} and is not sent again`;
    return `${head}: ${may}; check what it did before anything is repeated`;
}
/**
 * Raw input of an earlier step that its page has not answered yet: a key press, typing, a wheel turn or a swipe whose
 * step ended (its time ran out, or the call was cancelled) while the page held its main thread. Such input is not taken
 * back: the page gets it once it answers again. Until then no further input goes to that page, as the two would reach it
 * together and what the later step observed would be the earlier one's work. Once the page has answered it, the page
 * is acted on as before. It is kept with the reads of the page that it did not answer (session.ts noteNotAnswering), so
 * that nothing else waits on that page meanwhile either.
 */
function leftUnanswered(page, kind, p, ms) {
    noteNotAnswering(page, `the ${SENT_WORD[kind] ?? kind} of an earlier step`, ms, p, true);
}
/** The steps that send input to the page by name: the ones an unanswered earlier input keeps from the page. */
const INPUT_STEPS = /^(click|dblclick|rightclick|hover|check|uncheck|fill|type|select|press|swipe|scroll|drag|upload)$/;
/** The steps that read the page itself (a check of its address, its requests or its errors needs no answer of it). */
const PAGE_READ_STEPS = /^(expect_(?!url$|request$|no_errors$|permission$)|read$)/;
/**
 * Before an input step on a page that has not answered an earlier step's input, or a read of it: that is waited for,
 * within this step's wait (a page that was held only for a moment answers it meanwhile). Answered, the step goes on;
 * still unanswered, the step fails before it sends anything. `check`: a step that reads the page, which then fails as
 * not checked. Waited for once: a later step while the same thing is unanswered fails at once, so that a batch of many
 * steps on a page that does not answer ends within one wait. Costs one lookup where nothing of the kind happened.
 */
async function unansweredBefore(page, timeout, signal, check = false) {
    const rec = unansweredRead(page, true);
    if (!rec)
        return;
    const not = check ? 'it was not checked' : 'nothing was sent';
    const why = () => rec.input
        ? `the page has not yet answered ${rec.what}: ${not}${check ? '' : ', as the two would reach it together'}. The page gets that input once it answers; a wait step gives it time, and open {fresh: true} starts over`
        : `the page or a frame in it has not answered for ${Date.now() - rec.since}ms (a script holds it, or it is busy): ${not}. A wait step gives it time, and open {fresh: true} starts over`;
    if (rec.waited)
        throw new Error(why());
    let timer;
    let onAbort;
    const end = await Promise.race([
        rec.p.then(() => 'answered', () => 'answered'),
        new Promise((r) => { timer = setTimeout(() => r('held'), timeout); }),
        new Promise((r) => { onAbort = () => r('cancelled'); signal?.addEventListener('abort', onAbort, { once: true }); }),
    ]).finally(() => { clearTimeout(timer); if (onAbort)
        signal?.removeEventListener('abort', onAbort); });
    if (end === 'cancelled')
        throw new CancelledError();
    if (end === 'held' && unansweredRead(page, true) === rec) {
        rec.waited = true;
        throw new Error(why());
    }
}
/**
 * A wait for raw input that has no wait of its own (the keyboard, the mouse and touch with no element to wait for),
 * bounded by the step's wait and by a cancel of the call. A page that holds its main thread answers such input only
 * when it is free again, and the input cannot be taken back once it left: when the wait is over, the step fails and
 * says the input may have reached the page (Timeout ... exceeded, read by sentLine), and the input is kept as unanswered
 * so that no further input goes to that page before it answered (unansweredBefore). Every input given to the same
 * bound after that is sent as it is (a release of a mouse button that went down) and not waited for. A late answer or a
 * late failure is caught here: it never becomes an unhandled rejection. The work on the normal path is one timer.
 */
function rawInTime(page, kind, ms, signal) {
    let over;
    return async (p) => {
        p.catch(() => { });
        if (over) {
            leftUnanswered(page, kind, p, ms);
            throw over;
        }
        let timer;
        let onAbort;
        const cut = new Promise((_, no) => {
            timer = setTimeout(() => no(over = new Error(`Timeout ${ms}ms exceeded.`)), ms);
            onAbort = () => no(over = new SentError(sentWords(kind, { cancelled: true })));
            if (signal?.aborted)
                onAbort();
            else
                signal?.addEventListener('abort', onAbort, { once: true });
        });
        try {
            return await Promise.race([p, cut]);
        }
        catch (e) {
            if (e === over)
                leftUnanswered(page, kind, p, ms);
            throw e;
        }
        finally {
            clearTimeout(timer);
            if (onAbort)
                signal?.removeEventListener('abort', onAbort);
        }
    };
}
/**
 * An input step that failed after its input had started to leave for the page (`sending`): its time ran out (a handler
 * that holds the page past the step's wait) or its window, page or browser closed (a window that answers and closes).
 * Then the input may have reached the page: the step still fails, is not sent again, and its line says so. undefined:
 * any other failure, or positive evidence that the input never left (refusedBeforeInput). pageGone: the page the step
 * acted on is closed now.
 */
function sentLine(full, kind, pageGone = false) {
    const t = /Timeout \d+ms exceeded/.exec(full.split('\n')[0]);
    // a frame detached because its whole window closed is that window closing
    const closed = !t && (CLOSED_RE.test(full) || (pageGone && /Frame has been detached|frame was detached/i.test(full)));
    if (!t && !closed)
        return undefined;
    if (refusedBeforeInput(full))
        return undefined;
    return sentWords(kind, t ? { timeout: t[0] } : { closed: true });
}
/**
 * The element on top at a point (the page's pixels) where an input is about to go, when it is not the element itself,
 * inside it or around it: its tag as a person reads it. null: the element is there (or the point cannot be asked here:
 * a frame, a page shown zoomed).
 */
function coverAtInPage(el, p) {
    if (window !== window.top || (window.visualViewport?.scale ?? 1) !== 1)
        return null;
    let hit = document.elementFromPoint(p.x, p.y);
    while (hit && hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(p.x, p.y);
        if (!inner || inner === hit)
            break;
        hit = inner;
    }
    if (!hit)
        return null;
    const up = (n) => n.parentElement ?? (n.getRootNode().host ?? null);
    const within = (outer, n) => { for (; n; n = up(n))
        if (n === outer)
            return true; return false; };
    if (within(el, hit) || within(hit, el))
        return null;
    const cls = typeof hit.className === 'string' && hit.className.trim() ? ` class="${hit.className.trim().slice(0, 60)}"` : '';
    return `<${hit.tagName.toLowerCase()}${hit.id ? ` id="${hit.id.slice(0, 40)}"` : ''}${cls}>`;
}
/** A form control that takes no keys: 'disabled' (itself or by its fieldset), 'inert' (inside an inert part), or ''. */
function offControlInPage(el) {
    if (!/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))
        return '';
    if (el.matches(':disabled'))
        return 'disabled';
    return el.closest('[inert]') ? 'inert' : '';
}
/**
 * A check or uncheck on the box itself, held for the step. Playwright's act on a locator reads the state back after its
 * click; on a box the page took out of the document (a filter list drawn again when a box changes) it looks the locator
 * up again and acts on the box drawn in its place, behind the later steps, until its time is up. On the held box the
 * act ends at the click: the box got the click and left the document ({ replaced }, with the label that lay over it
 * when the act went through it). A box that left before its click is looked up again, as a locator would be.
 */
async function checkHeld(loc, kind, timeout, signal) {
    const until = Date.now() + timeout;
    for (;;) {
        if (signal?.aborted)
            throw new CancelledError();
        const h = await loc.elementHandle({ timeout: Math.max(1, until - Date.now()) });
        if (!h)
            throw new Error('the element is no longer in the page');
        try {
            await h.evaluate((el) => { el.__fqClicked = false; el.addEventListener('click', () => { el.__fqClicked = true; }, { capture: true, once: true }); }).catch(() => { });
            try {
                return await pointerAct(h, kind, Math.max(1, until - Date.now()));
            }
            catch (e) {
                // the box's own receipt, read within a moment: a page that holds its main thread answers no read either
                const read = h.evaluate((el) => ({ clicked: el.__fqClicked === true, gone: !el.isConnected })).catch(() => undefined);
                const st = await Promise.race([read, sleep(HELD_READ_MS).then(() => 'unanswered')]);
                // unread because the page does not answer, after an act whose time ran out: the tick may be in that page
                if (st === 'unanswered') {
                    const t = /Timeout \d+ms exceeded/.exec(String(e?.message ?? '').split('\n')[0]);
                    if (t && !refusedBeforeInput(String(e?.message ?? '')))
                        throw new SentError(sentWords(kind, { timeout: t[0] }));
                    throw e;
                }
                if (!st) {
                    // unread, and the window, page or browser is gone: the step's line says the tick may have reached it (sentLine)
                    if (loc.page().isClosed()) {
                        const m = String(e?.message ?? '');
                        throw refusedBeforeInput(m) ? e : new SentError(sentWords(kind, { closed: true }));
                    }
                    if (CLOSED_RE.test(String(e?.message)))
                        throw e;
                    // unread: the page went on to another document (a filter that loads the page again). Whether the click was
                    // sent is not known, so it is never sent again: the box on the new page decides
                    const now = await loc.isChecked({ timeout: Math.max(1, until - Date.now()) }).catch(() => undefined);
                    if (now === (kind === 'check'))
                        return {};
                    throw new Error(now === undefined ? 'the page loaded another document, where the box was not found: it was not clicked again'
                        : `the page loaded another document, where the box is ${now ? 'checked' : 'not checked'}: it was not clicked again`);
                }
                if (st.clicked && st.gone)
                    return { replaced: true, ...(e?.fqOver ? { over: e.fqOver } : {}) };
                if (st.gone && !st.clicked && Date.now() < until - 100)
                    continue;
                // the box got the click (its own receipt in the page) and the act failed after it: the tick may have reached the
                // page, whatever the driver's log says, and is not sent again
                if (st.clicked) {
                    const m = String(e?.message ?? '');
                    const t = /Timeout \d+ms exceeded/.exec(m.split('\n')[0]);
                    if (t || CLOSED_RE.test(m))
                        throw new SentError(sentWords(kind, t ? { timeout: t[0] } : { closed: true }));
                }
                throw e;
            }
        }
        finally {
            await h.dispose().catch(() => { });
        }
    }
}
/** How long a select step waits for an option that a list with options does not have, unless the step has a timeout of its own. */
const OPTION_WAIT_MS = 1000;
/** The options of a <select> (or of the select a label is for), as the person reads them; undefined for anything else. */
async function optionsOf(loc) {
    return await loc.evaluate((el) => {
        const sel = el.tagName === 'SELECT' ? el : el.tagName === 'LABEL' && el.control?.tagName === 'SELECT' ? el.control : null;
        if (!sel)
            return undefined;
        const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
        // disabled as Playwright waits for it: the list's own attribute, a disabled fieldset around it, aria-disabled
        const disabled = sel.matches(':disabled') || !!sel.closest('[aria-disabled="true"]');
        return { disabled, list: Array.from(sel.options).map((o, i) => { const g = o.parentElement?.tagName === 'OPTGROUP' ? o.parentElement : null; return { i, label: clean(o.label || o.text), value: String(o.value ?? ''), raw: String(o.label ?? ''), ...(o.disabled || o.hidden || g?.disabled || g?.hidden ? { off: true } : {}) }; }) };
    }, undefined, { timeout: 1000 }).catch(() => undefined);
}
/**
 * The option a select step means: the one with that label, else with that value, else (a /pattern/) the one whose label
 * matches. `several`: the labels a pattern matches when they are more than one, which is never chosen between.
 *
 * `loose` (asked only once no option is written so): the name may also be one fastqa itself shortened, or the label
 * in other upper and lower case. Shortened: the first 19, 39 or 79 characters and an ellipsis, as a listing writes a
 * long option, the option a list holds, and a failed select its options; no other beginning counts, nor a part of a
 * name or a near spelling. Case: as toLowerCase folds it, so ß is not ss and a dotted İ is not i. Only options that are
 * enabled and shown, only when the whole list has exactly one (`several` otherwise), and only when that option's label
 * is the first of its kind in the list, so that the exact label names the same option afterwards. `near` says by which.
 */
const OPTION_CUTS = [20, 40, 80];
function chooseOption(list, value, loose = false) {
    const want = oneSpace(value).trim();
    const one = list.find((o) => o.label === want) ?? list.find((o) => o.value === value);
    if (one)
        return { one };
    if (loose && want && !isRe(value)) {
        const low = want.toLowerCase();
        const n = want.endsWith('…') && OPTION_CUTS.includes(want.length) ? want.length : 0;
        const hits = list.filter((o) => !o.off && (o.label.toLowerCase() === low || (n > 0 && o.label.length > n && o.label.slice(0, n - 1) + '…' === want)));
        if (hits.length > 1)
            return { several: hits };
        if (hits.length === 1 && list.find((o) => o.label === hits[0].label) === hits[0])
            return { one: hits[0], near: hits[0].label.toLowerCase() === low ? 'case' : 'cut' };
        return {};
    }
    if (!isRe(value))
        return {};
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(value);
    const re = new RegExp(m[1], m[2].replace(/[gy]/g, ''));
    const hits = list.filter((o) => re.test(o.label));
    // the same label twice is one choice
    return hits.length > 1 && new Set(hits.map((o) => o.label)).size > 1 ? { several: hits } : { one: hits[0] };
}
/** How long a type step without a target waits for a field to get the focus, while none has it. */
const FOCUS_WAIT_MS = 1000;
/** The fields a fill can go to inside an element that is no field itself. */
const FIELDS_INSIDE = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=""], [contenteditable=true]';
/** Runs in the page (serialized): of those fields inside the element, the indexes of the ones that are shown, and how many there are. */
function fieldsInsideInPage(el) {
    const all = Array.from(el.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=""], [contenteditable=true]'));
    const shown = [];
    all.forEach((f, i) => { const e = f; const r = f.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && (!e.checkVisibility || e.checkVisibility({ checkVisibilityCSS: true })))
        shown.push(i); });
    return { all: all.length, shown };
}
/**
 * The element that has focus, as a type step without a target names it ('searchbox "Search docs"'): in the page, inside
 * open shadow roots, or in the frame that has focus. Undefined when nothing has it (the body does).
 */
async function focused(page) {
    const look = () => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement)
            a = a.shadowRoot.activeElement;
        if (!a || a === document.body || a === document.documentElement)
            return null;
        if (a.tagName === 'IFRAME' || a.tagName === 'FRAME')
            return 'frame';
        const tag = a.tagName.toLowerCase();
        const type = String(a.type || '').toLowerCase();
        const role = a.getAttribute('role') || (tag === 'textarea' ? 'textbox' : tag === 'select' ? 'combobox' : tag === 'a' ? 'link'
            : tag === 'input' ? (type === 'search' ? 'searchbox' : type === 'checkbox' || type === 'radio' ? type : /^(button|submit|reset)$/.test(type) ? 'button' : 'textbox')
                : a.isContentEditable ? 'textbox' : tag);
        const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
        const name = clean(a.getAttribute('aria-label') || a.labels?.[0]?.textContent || a.getAttribute('placeholder') || a.getAttribute('name') || (/^(input|textarea|select)$/.test(tag) || a.isContentEditable ? '' : a.textContent)).slice(0, 40);
        // a field: what takes typed text (a list takes it as a search for an option)
        const field = tag === 'textarea' || tag === 'select' || !!a.isContentEditable || /^(textbox|searchbox|combobox|spinbutton)$/.test(role)
            || (tag === 'input' && !/^(button|submit|reset|image|checkbox|radio|file|range|color)$/.test(type));
        return { what: `${role}${name ? ` ${JSON.stringify(name)}` : ''}`, password: type === 'password', field, has: document.hasFocus() };
    };
    const main = await page.evaluate(look).catch(() => null);
    if (main && main !== 'frame')
        return main;
    if (main !== 'frame')
        return undefined;
    for (const fr of page.frames()) {
        if (fr === page.mainFrame())
            continue;
        const got = await fr.evaluate(look).catch(() => null);
        if (got && got !== 'frame' && got.has)
            return got;
    }
    return undefined;
}
/**
 * Runs in the page (serialized): what kind of value an element has for expect_value. state: a checkbox, radio button or
 * switch (native or by role); field: an input, textarea or select; number: a <progress> or <meter> (prop: its value
 * property) or an element with aria-valuenow (a progress bar, a slider); text: an editable element that is no input (its
 * text); none: anything else, which has no value.
 */
function valueKindInPage(el) {
    const tag = el.tagName;
    const type = String(el.type || '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const named = (r) => (r === 'radio' || r === 'menuitemradio' ? 'radio button' : r === 'switch' ? 'switch' : 'checkbox');
    if (tag === 'INPUT' && (type === 'checkbox' || type === 'radio'))
        return { kind: 'state', what: named(role === 'switch' ? 'switch' : type), prop: false };
    if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role))
        return { kind: 'state', what: named(role), prop: false };
    // a password or hidden field: its value is never compared against a value given in clear, nor shown (FQA-199)
    if (tag === 'INPUT' && (type === 'password' || type === 'hidden'))
        return { kind: 'field', what: type === 'password' ? 'password field' : 'hidden field', prop: false };
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
        return { kind: 'field', what: '', prop: false };
    if (tag === 'PROGRESS' || tag === 'METER')
        return { kind: 'number', what: tag === 'METER' ? 'meter' : 'progress bar', prop: true };
    if (el.hasAttribute('aria-valuenow'))
        return { kind: 'number', what: role === 'progressbar' ? 'progress bar' : role === 'spinbutton' ? 'spin button' : role || 'control', prop: false };
    // an editable element that is not an input (a rich text editor, a textbox by role): its text is what it holds
    if (el.isContentEditable || /^(textbox|searchbox|combobox)$/.test(role))
        return { kind: 'text', what: '', prop: false };
    return { kind: 'none', what: '', prop: false };
}
/** Runs in the page (serialized): the value valueKindInPage found, as a person sees it. A <progress> without a value is indeterminate: no number. */
function valueInPage(el) {
    const e = el;
    if (el.tagName === 'INPUT' && (e.type === 'checkbox' || e.type === 'radio'))
        return e.indeterminate ? 'mixed' : e.checked ? 'checked' : 'unchecked';
    if (el.hasAttribute('aria-checked') || /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(el.getAttribute('role') || '')) {
        const a = el.getAttribute('aria-checked');
        return a === 'true' ? 'checked' : a === 'mixed' ? 'mixed' : 'unchecked';
    }
    if (el.tagName === 'PROGRESS')
        return el.hasAttribute('value') ? String(e.value) : '';
    if (el.tagName === 'METER')
        return String(e.value);
    if (el.hasAttribute('aria-valuenow'))
        return el.getAttribute('aria-valuenow') ?? '';
    return String(e.innerText ?? '');
}
/**
 * Runs in the page (serialized), for a control that stayed outside the screen: on which side of the screen it lies and
 * how far from it, and the nearest element (itself or around it) with position fixed or sticky, by tag and id or class.
 */
function outsideInPage(el) {
    const view = el.ownerDocument.defaultView;
    const r = el.getBoundingClientRect();
    const W = view.innerWidth;
    const H = view.innerHeight;
    const at = r.bottom <= 0 ? ['above', -r.bottom] : r.top >= H ? ['below', r.top - H] : r.right <= 0 ? ['left of', -r.right] : r.left >= W ? ['right of', r.left - W] : undefined;
    let fixed;
    for (let n = el; n && n !== el.ownerDocument.documentElement && !fixed; n = n.parentElement ?? (n.getRootNode().host || null)) {
        const pos = view.getComputedStyle(n).position;
        if (pos !== 'fixed' && pos !== 'sticky')
            continue;
        const cls = typeof n.className === 'string' ? n.className.trim().split(/\s+/)[0] : '';
        fixed = { tag: `<${n.tagName.toLowerCase()}${n.id ? ` id="${n.id.slice(0, 40)}"` : cls ? ` class="${cls.slice(0, 40)}"` : ''}>`, pos, own: n === el };
    }
    return { ...(at ? { side: at[0], px: Math.round(at[1]) } : {}), ...(fixed ? { fixed } : {}) };
}
/**
 * Runs in the page (serialized), before a right-click: answers, once its contextmenu event has gone through every
 * listener of the page, whether the page cancelled it (its own menu or action: 'page') or not (the browser's own menu:
 * 'browser'); 'none' when no such event came within `ms`.
 */
function menuInPage(el, ms) {
    const view = el.ownerDocument.defaultView;
    return new Promise((done) => {
        const on = (ev) => {
            if (!ev.isTrusted)
                return;
            view.removeEventListener('contextmenu', on, true);
            view.setTimeout(() => done(ev.defaultPrevented ? 'page' : 'browser'), 0);
        };
        view.addEventListener('contextmenu', on, true);
        view.setTimeout(() => { view.removeEventListener('contextmenu', on, true); done('none'); }, ms);
    });
}
function maskish(s) {
    return /pass|pwd|secret|token/i.test(s.target || '') ? '•••' : s.value;
}
export function envLiteral(t) {
    return '`' + t.replace(/[\\`]|\$(?=\{)/g, '\\$&').replace(/\{\{(\w+)\}\}/g, (_, k) => '${process.env.FASTQA_VAR_' + k + ' ?? ""}') + '`';
}
/**
 * A value written as /regex/flags, as exported code writes it: new RegExp("source", "flags"). Never the literal itself,
 * which a source like `x/,(code),/y` would close early and turn into code that runs where the spec runs (FQA-199).
 */
function reCode(v) { const m = /^\/(.+)\/([dgimsuy]*)$/.exec(v); return m ? `new RegExp(${JSON.stringify(m[1])}, ${JSON.stringify(m[2])})` : JSON.stringify(v); }
const isRe = (v) => { const m = /^\/(.+)\/([dgimsuy]*)$/.exec(v); if (!m)
    return false; try {
    new RegExp(m[1], m[2]);
    return true;
}
catch {
    return false;
} };
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function regexOrString(v) { return isRe(v) ? reCode(v) : q(v); }
/** placeholder name/value pairs that were substituted into a bound step (never serialized) */
export const boundVars = new WeakMap();
/** The longest a step waits, whatever it asks for. */
export const MAX_STEP_WAIT_MS = 600_000;
/**
 * The wait a step asks for. The driver reads 0 as "no limit": a click on a control that stays disabled then never came
 * back, and its lane never answered again. 0 (or less) is a step's own word only for a check, which looks once; any
 * other step has the default wait.
 */
export function waitOf(step) {
    const n = step.timeout === undefined || step.timeout === null ? NaN : Number(step.timeout);
    if (Number.isNaN(n))
        return undefined;
    return n > 0 ? Math.min(n, MAX_STEP_WAIT_MS) : step.do.startsWith('expect_') ? 0 : undefined;
}
/**
 * Replace {{var}} placeholders. Values of secret-looking variables are registered with the session's redactor.
 * `asRecorded`: the step of a saved flow, whose selectors stay as they were recorded, but for one that a placeholder
 * makes (chain.ts openFieldsOnly).
 */
export function bind(step, vars, redactor = sharedRedactor, o = {}) {
    const used = [];
    const sub = (x) => x?.replace(/\{\{(\w+)\}\}/g, (_, k) => {
        const v = k in vars ? vars[k] : process.env[`FASTQA_VAR_${k}`];
        if (v === undefined)
            return `{{${k}}}`;
        used.push([k, v]);
        if (redactor.isSecretVar(k))
            redactor.addSecret(v, k);
        return v;
    });
    // a name stays a name; a selector of a saved flow stays as it was recorded, unless a placeholder is a part of it
    const sel = (x, always = false) => {
        const v = sub(x);
        return v === undefined || (o.asRecorded && v === x) || !(always || looksLikeSelector(v)) ? v : openFieldsOnly(v);
    };
    const frame = typeof step.frame === 'string' ? sel(step.frame, true) : step.frame;
    const bound = { ...step, target: sel(step.target), value: sub(step.value), ...(step.within !== undefined ? { within: sel(step.within) } : {}), ...(frame !== step.frame ? { frame } : {}), ...(step.timeout !== undefined ? { timeout: waitOf(step) } : {}) };
    if (used.length)
        boundVars.set(bound, used);
    return bound;
}
