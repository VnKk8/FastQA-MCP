import { auditA11y } from './a11y.js';
import { Session, DEFAULT_TIMEOUT, sleep, AmbiguousTargetError, TargetResolutionError, invalidSelector, seqOf, warnLegacyTls } from './session.js';
import { redactor as sharedRedactor } from './privacy/redact.js';
import { dismissCookies, describeOutcome, COOKIE_CHOICES, COOKIE_WAIT_MS, COOKIE_RECHECK_MS } from './cookies.js';
import { prepareUpload, accepts, sendAsBytes, asBytes } from './upload.js';
import { judgeBackend, judgeUi, permissionText, operationOf } from './permissions.js';
import { looksLikeSelector } from './util/selector.js';
import { swipeGesture, swipeLine, movedBefore, movedAfter, movedLine, wheelAsked, wheelLine } from './gesture.js';
import { pointerAct } from './moving.js';
import { navigate } from './navigation.js';
/** How long an upload step waits for the file picker once its click on an element that is not a file input has landed. */
const CHOOSER_WAIT_MS = 2000;
/** The longest a plain wait (no target) lasts. */
const WAIT_CAP_MS = 10000;
/** What a step of the click family did, for the fact that it was done on a moving control. */
const ACTED = { click: 'clicked', dblclick: 'double-clicked', rightclick: 'right-clicked', hover: 'hovered', check: 'checked', uncheck: 'unchecked' };
/** Steps that read no value: one given to them is refused, never silently ignored. */
const NO_VALUE = /^(click|dblclick|rightclick|hover|check|uncheck)$/;
/** How long, once a right-click has landed, its contextmenu event is still awaited: only when it was not seen at once. */
const MENU_LATE_MS = 250;
export const STEP_KINDS = [
    'goto', 'click', 'dblclick', 'rightclick', 'hover', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'wait', 'cookies', 'upload', 'dialog', 'swipe', 'scroll', 'back',
    'expect_text', 'expect_no_text', 'expect_url', 'expect_title', 'expect_value',
    'expect_visible', 'expect_hidden', 'expect_enabled', 'expect_disabled', 'expect_count',
    'expect_request', 'expect_no_errors', 'expect_accessible', 'expect_permission',
];
/** How long a swipe's effect (a snap, a transition) is waited for once the step settled, before it is read anyway. */
const MOVED_CAP_MS = 1000;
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
        // a target that can never be looked up (an invalid selector) is final: waiting would only end in a false answer
        try {
            if (await check())
                return true;
        }
        catch (e) {
            if (e instanceof AmbiguousTargetError || (e instanceof TargetResolutionError && !e.retry))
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
export function labelOf(L) {
    const value = L.value === undefined ? '' : ' ' + q(L.do === 'fill' || L.do === 'type' ? maskish(L) : L.do === 'dialog' ? dialogLabel(L.value) : L.value);
    return `${L.do}${L.target ? ' ' + q(L.target) : ''}${L.within ? ` within ${q(L.within)}` : ''}${value}`;
}
/** " → button "Open chat" (not an exact match)": the element a loose match took, after the step's label; '' for an exact one. */
const tookPart = (took) => (took ? ` → ${took} (not an exact match)` : '');
/** The placeholder a recording gets instead of a literal prompt answer, which fastqa never stores. */
export const PROMPT_VAR = 'dialog_answer';
/** `replay`: the step comes from a saved flow (flow run, CLI), which runs as it was recorded. */
export async function runStep(session, s, tmpl, o = {}) {
    // V(): how a value appears in exported code. Templated values ({{x}}) become env lookups, never literals.
    const V = (bound) => (tmpl?.value && /\{\{\w+\}\}/.test(tmpl.value) ? envLiteral(tmpl.value) : q(bound));
    const page = session.page;
    const t0 = Date.now();
    const timeout = s.timeout ?? DEFAULT_TIMEOUT;
    const label = labelOf(tmpl ?? s);
    let recorded = { ...s };
    let note = '';
    const facts = [];
    let after;
    let target; // the element the step acted on, to explain a failure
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
    const resolve = async (...a) => { const r = await session.resolve(...a); if (r.loose)
        took = r.loose; if (r.taken)
        taken = ` (${r.taken})`; return r; };
    try {
        // `within` is a hard limit: a step that cannot honour it refuses it instead of ignoring it
        if (s.within && (!WITHIN_STEPS.test(s.do) || (/^(press|wait|scroll)$/.test(s.do) && !s.target)))
            throw new Error(`"within" is not supported by "${s.do}"${s.target ? '' : ' without a target'}`);
        // a value these steps do not read was silently ignored, and a click meant as a right-click was a left click that
        // passed. Refused before anything is done; a saved flow still replays as it was recorded
        const given = (tmpl ?? s).value;
        if (NO_VALUE.test(s.do) && given && !o.replay) {
            const meant = s.do === 'click' ? (/right/i.test(given) ? 'a right-click is the step "rightclick"' : /double|dbl/i.test(given) ? 'a double-click is the step "dblclick"' : '') : '';
            throw new Error(`"${s.do}" takes no value${meant ? `: ${meant}` : ''}; nothing was done`);
        }
        switch (s.do) {
            case 'goto': {
                const url = need(s, 'value');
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
                const here = page.url();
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
                        throw new Error(`${String(e.message).split('\n')[0]} — to accept invalid certificates set browser.ignoreHTTPSErrors: true in .fastqa/config.json`);
                    throw e;
                }
                if (moved)
                    note = 'only the part after # changed: a move within the page, not loaded again';
                if (posted)
                    note = 'the page came from a form submission: not loaded again, which would send the form again';
                session.obs?.noteFirstParty(page.url()); // and where that navigation ended up (e.g. http -> https)
                // an exported spec decides as the step does, when it runs: the open address is loaded again
                recorded.code = hash ? `await (page.url() === ${q(abs)} ? page.reload() : page.goto(${q(url)}));` : `await page.goto(${q(url)});`;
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
                const { moving, over } = await pointerAct(r.loc, s.do, timeout);
                // its own control, label or an element around it lay over it: the act went to that element, as a person's does
                if (over) {
                    facts.push(over.how === 'control' ? `${ACTED[s.do]} the ${over.what} that lies over its label`
                        : over.how === 'label' ? `${ACTED[s.do]} the label that lies over its ${over.what}`
                            // an element around it took the act: said as where the act went, not as an act on the target
                            : `the ${{ dblclick: 'double click', rightclick: 'right-click' }[s.do] ?? s.do} went to the element around it (${over.what}), which lies over it`);
                }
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
                const act = s.do === 'rightclick' ? "click({ button: 'right' })" : `${s.do}()`;
                recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: moving || over ? `await fq.act(${r.code}, ${q(s.do)}${s.timeout !== undefined ? `, ${timeout}` : ''});` : `await ${r.code}.${act};` };
                break;
            }
            case 'swipe': {
                const r = await resolve(need(s, 'target'), 'click', timeout, s.frame, opt);
                target = r.loc;
                // what the swipe may move is read in the page just before the finger goes down, and again once the step settled
                let st;
                const ready = async () => { st = await r.loc.evaluateHandle(movedBefore).catch(() => undefined); };
                const g = await swipeGesture(page, r.loc, s.value ?? '', ready).catch((e) => { st?.dispose().catch(() => { }); throw e; });
                facts.push(swipeLine(g));
                after = async (want) => {
                    if (!st)
                        return want ? 'what the swipe moved was not checked: the page could not be read before it' : undefined;
                    try {
                        return want ? movedLine(await st.evaluate(movedAfter, MOVED_CAP_MS), MOVED_CAP_MS) : undefined;
                    }
                    catch (e) {
                        return `what the swipe moved was not checked: ${String(e?.message || e).split('\n')[0]}`;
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
                const delta = w.end ? sign * 1e6 : seen.zoom === 1 ? sign * px : Math.round(sign * px * seen.zoom * 1000) / 1000;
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
                try {
                    await page.mouse.move(x, y);
                    await page.mouse.wheel(dx, dy);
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
                        return `what the wheel moved was not checked: ${String(e?.message || e).split('\n')[0]}`;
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
                const r = await resolve(need(s, 'target'), 'fill', timeout, s.frame, opt);
                // A placeholder value typed into a password-like field is a secret: hide it wherever it shows up later.
                const used = boundVars.get(s);
                if (used?.length && s.do !== 'select' && (/pass|pwd|secret|token/i.test(s.target || '') || await r.loc.evaluate((el) => el.type === 'password').catch(() => false))) {
                    for (const [k, v] of used)
                        session.redactor.addSecret(v, k);
                }
                if (s.do === 'fill') {
                    try {
                        await r.loc.fill(value, { timeout });
                    }
                    catch (e) {
                        if (!/Input of type "file" cannot be filled/.test(String(e?.message)))
                            throw e;
                        throw new Error(`${q(s.target)} is a file input: use the upload step, e.g. {"do":"upload","target":${q(s.target)},"value":"photo.png"}`);
                    }
                    // a field that keeps something else than was typed (maxlength, an input mask, a number field) is a fact
                    // the agent would otherwise only find by reading the value back. Never for passwords or secret values.
                    if (!used?.length && !/pass|pwd|secret|token/i.test(s.target || '')) {
                        const held = await r.loc.evaluate((el) => (el.type === 'password' || el.value === undefined ? null : { v: String(el.value), ml: el.maxLength })).catch(() => null);
                        if (held && held.v !== value) {
                            const cut = held.ml > 0 && value.length > held.ml && held.v === value.slice(0, held.ml);
                            facts.push(`field holds ${q(held.v.length > 60 ? held.v.slice(0, 59) + '…' : held.v)}${cut ? ` (maxlength ${held.ml})` : ''}`);
                        }
                    }
                }
                if (s.do === 'type') {
                    await r.loc.click({ timeout });
                    await r.loc.pressSequentially(value, { delay: 10 });
                }
                if (s.do === 'select') {
                    try {
                        await r.loc.selectOption({ label: value }, { timeout: Math.min(timeout, 1500) });
                    }
                    catch {
                        await r.loc.selectOption(value, { timeout });
                    }
                }
                const method = s.do === 'select' ? 'selectOption' : s.do === 'type' ? 'pressSequentially' : 'fill';
                recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await ${r.code}.${method}(${V(value)});` };
                break;
            }
            case 'press': {
                const key = need(s, 'value');
                if (s.target) {
                    const r = await resolve(s.target, 'fill', timeout, s.frame, opt);
                    await r.loc.press(key, { timeout });
                    recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code: `await ${r.code}.press(${q(key)});` };
                }
                else {
                    await page.keyboard.press(key);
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
                recorded = { do: 'cookies', value: choice, code: `await fq.cookies(${q(choice)});` };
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
                let noBox = false;
                // a pattern with ^ or $: the text is read as lines, so the two are the ends of a line of the page
                const byLine = anchored(text);
                const ok = await poll(session.signal, async () => {
                    if (s.target) {
                        const r = await resolve(s.target, 'any', 500, s.frame, opt);
                        sample = await r.loc.innerText({ timeout: 500 });
                        hitChain = r.frame;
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
                        return !!hit === want;
                    }
                    // whole page: main document + open shadow roots + every visible iframe
                    const texts = await session.deepTexts(byLine);
                    const frameFilter = s.frame ? new Set((await session.scopesFor(s.frame)).map((c) => c.join(' >> '))) : null;
                    const pool = frameFilter ? texts.filter((x) => frameFilter.has(x.chain.join(' >> '))) : texts;
                    sample = pool.map((x) => x.text).join(' | ');
                    const hit = pool.find((x) => textMatches(x.text, text));
                    hitChain = hit?.chain.length ? hit.chain : undefined;
                    return !!hit === want;
                }, timeout);
                if (!ok && noBox)
                    throw new Error(`no container shows ${q(s.within)}, so ${q(text)} could not be checked within it`);
                const read = asText ? ` (${asText})` : '';
                if (!ok)
                    throw new Error(want ? `text ${q(text)} not found${s.within ? ` within ${q(s.within)}` : ''}${read}. Visible text starts: ${q(oneSpace(sample).slice(0, 300))}` : `text ${q(text)} is still present${s.within ? ` within ${q(s.within)}` : ''}${read}`);
                note = asText;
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
                recorded.code = `await expect(page).toHaveURL(${isRe(v) ? v : 'new RegExp(' + q(escapeRe(v)) + ')'});`;
                break;
            }
            case 'expect_title': {
                const v = need(s, 'value');
                if (!(await poll(session.signal, async () => matches(await page.title(), v), timeout)))
                    throw new Error(`title is ${q(await page.title())}`);
                recorded.code = `await expect(page).toHaveTitle(${isRe(v) ? v : 'new RegExp(' + q(escapeRe(v)) + ')'});`;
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
                const k = await r.loc.evaluate(valueKindInPage, undefined, { timeout }).catch(() => ({ kind: 'field', what: '', prop: false }));
                const who = q(s.target);
                if (k.kind === 'none')
                    throw new Error(`${who} is not a field and has no value: expect_text checks its text`);
                const state = k.kind === 'state';
                const num = k.kind === 'number';
                const want = v.trim().toLowerCase();
                if (state && want !== 'checked' && want !== 'unchecked')
                    throw new Error(`${who} is a ${k.what}: its value is "checked" or "unchecked"`);
                if (num && !isRe(v) && (!v.trim() || !Number.isFinite(Number(v.trim()))))
                    throw new Error(`${who} is a ${k.what}: its value is a number, expected ${q(v)}`);
                let actual = '';
                const same = (a) => (state ? a === want
                    : num ? (isRe(v) ? matches(a, v) : a !== '' && Number(a) === Number(v.trim()))
                        : k.kind === 'text' ? (v === '' ? !a.trim() : textMatches(a, v))
                            : v === '' ? a === '' : matches(a, v));
                const read = () => (k.kind === 'field' ? r.loc.inputValue({ timeout: 300 }) : r.loc.evaluate(valueInPage, undefined, { timeout: 300 }));
                const ok = await poll(session.signal, async () => same(actual = await read()), timeout);
                if (!ok)
                    throw new Error(`value is ${q(actual)}, expected ${v === '' ? 'an empty field' : q(state ? want : v)}`);
                // the export asserts the same thing: the checked state, the number (the property a <progress> or <meter> draws,
                // or the aria-valuenow a progress bar says), or the field's value
                const code = state ? `await expect(${r.code}).${want === 'checked' ? '' : 'not.'}toBeChecked();`
                    : num && k.prop ? (isRe(v) ? `await expect.poll(() => ${r.code}.evaluate((el: any) => String(el.value))).toMatch(${v});` : `await expect(${r.code}).toHaveJSProperty('value', ${Number(v.trim())});`)
                        : num ? `await expect(${r.code}).toHaveAttribute('aria-valuenow', ${isRe(v) ? v : q(actual)});`
                            : k.kind === 'text' && v !== '' && !isRe(v) && /\s/.test(v.trim()) ? `await expect(${r.code}).toHaveText(new RegExp(${q(escapeRe(oneSpace(v).trim()).replace(/ /g, '\\s*'))}));`
                                : `await expect(${r.code}).${k.kind === 'text' ? 'toHaveText' : 'toHaveValue'}(${v === '' ? q('') : isRe(v) ? v : `new RegExp(${q(escapeRe(v))})`});`;
                recorded = { ...s, target: r.record, frame: r.frame, ...keep(r), code };
                break;
            }
            case 'expect_visible':
            case 'expect_enabled':
            case 'expect_disabled': {
                const r = await resolve(need(s, 'target'), 'any', timeout, s.frame, opt);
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
                for (;;) {
                    try {
                        visible = await session.visibleCount(target, s.frame, s.within);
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
                        unsure = String(e?.message ?? e).split('\n')[0];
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
                // Only a raw selector can be exported faithfully: a semantic target is resolved by several strategies at run time.
                // The export says exactly what replay checks: no visible match.
                recorded.code = /^(css=|#|\[|\.|testid=)/.test(target) && !s.frame && !s.within
                    ? `await expect(${/^testid=/.test(target) ? `page.getByTestId(${q(target.slice(7))})` : `page.locator(${q(target.replace(/^css=/, ''))})`}.filter({ visible: true })).toHaveCount(0);`
                    : `// fastqa:unsupported expect_hidden ${q(target)} (semantic target; enforced by fastqa replay only)`;
                break;
            }
            case 'expect_count': {
                // The target is a CSS selector. Plain words ("Add to cart") are valid CSS too: the tags <add> <to> <cart>, which
                // nothing matches, so the count was 0 whatever the page showed, "expect 0" passed and "expect 10" failed for the
                // wrong reason. Words that cannot be meant as a selector are counted by their visible name, and the line says so.
                const sel = need(s, 'target');
                const n = Number(need(s, 'value'));
                const byName = !looksLikeSelector(sel);
                const loc = page.locator(sel.replace(/^css=/, ''));
                let c = -1;
                const count = () => (byName ? session.visibleCount(sel, s.frame) : loc.count().catch((e) => { throw invalidSelector(e, sel) ?? e; }));
                if (!(await poll(session.signal, async () => (c = await count()) === n, timeout)))
                    throw new Error(`count is ${c}, expected ${n}${byName ? ` (visible elements named ${q(sel)})` : ''}`);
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
                const ok = await poll(session.signal, async () => {
                    const all = session.since(session.mark).filter((e) => e.kind === 'http' && (!method || e.method === method) && matches(e.url, urlPart));
                    let hits = all;
                    waiting = undefined;
                    if (!batchScope) {
                        const ids = mine();
                        const attributed = all.filter((h) => h.rid && ids.has(h.rid)).sort((a, b) => seqOf(a.rid) - seqOf(b.rid));
                        const open = session.openRequests().filter((r) => ids.has(r.rid) && (!method || r.method.toUpperCase() === method) && matches(r.url, urlPart));
                        const lastOpen = open.reduce((x, r) => (!x || r.seq > x.seq ? r : x), undefined);
                        const lastDone = attributed[attributed.length - 1];
                        if (lastOpen && (!lastDone || lastOpen.seq > seqOf(lastDone.rid))) {
                            waiting = lastOpen.shown;
                            seen = attributed.map((h) => h.text);
                            return false;
                        }
                        hits = attributed.length ? attributed : all.filter((h) => !h.rid && h.t >= la.t);
                    }
                    seen = (hits.length ? hits : all).map((h) => h.text);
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
                    throw new Error(seen.length ? `request seen but status not ${want}: ${seen.slice(-3).join(' ; ')}${batchScope ? '' : ' (judged: the latest matching request of the latest action)'}${partial}` : `no ${method ?? ''} request matching ${q(urlPart)} ${batchScope ? 'since this run started' : 'from the latest action'}${partial}`);
                }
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
                        hits = session.since(session.mark).filter((e) => e.kind === 'http' && (!method || e.method === method) && matches(e.url, urlPart));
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
                const issues = (await auditA11y(page, () => 'iframe')).filter((i) => levels.indexOf(i.impact) <= (lim < 0 ? 1 : lim));
                if (issues.length)
                    throw new Error(`${issues.length} accessibility rule(s) violated: ` + issues.slice(0, 4).map((i) => `[${i.impact}] ${i.id} ×${i.count}`).join(', ') + ' — call audit for details');
                recorded.code = `await fq.expectAccessible(${q((s.value || 'serious').toLowerCase())});`;
                break;
            }
            default:
                throw new Error(`Unknown step "${s.do}". Valid: ${STEP_KINDS.join(', ')}`);
        }
        // a value read from the target (expect_text with no value) is kept as recorded above
        if (recorded && tmpl?.value !== undefined && tmpl.value !== '' && s.do !== 'dialog')
            recorded.value = tmpl.value;
        return { ok: true, ms: Date.now() - t0, line: `✓ ${label}${tookPart(took)}${taken}${note ? ' — ' + note : ''} (${Date.now() - t0}ms)`, recorded, facts, after };
    }
    catch (e) {
        const full = String(e?.message || e);
        const msg = full.split('\n')[0].replace(/^locator\.\w+: /, '');
        return { ok: false, ms: Date.now() - t0, line: `✗ ${label}${tookPart(took)}${taken} — ${msg}`, facts: [...facts, ...await explain(full, s, target)] };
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
    if (cover)
        return [`${who} is covered by ${cover[1].replace(/<\/[a-z]+>$/i, '')}`];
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
function envLiteral(t) {
    return '`' + t.replace(/`/g, '\\`').replace(/\{\{(\w+)\}\}/g, (_, k) => '${process.env.FASTQA_VAR_' + k + ' ?? ""}') + '`';
}
const isRe = (v) => { const m = /^\/(.+)\/([dgimsuy]*)$/.exec(v); if (!m)
    return false; try {
    new RegExp(m[1], m[2]);
    return true;
}
catch {
    return false;
} };
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function regexOrString(v) { return isRe(v) ? v : q(v); }
/** placeholder name/value pairs that were substituted into a bound step (never serialized) */
export const boundVars = new WeakMap();
/** Replace {{var}} placeholders. Values of secret-looking variables are registered with the session's redactor. */
export function bind(step, vars, redactor = sharedRedactor) {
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
    const bound = { ...step, target: sub(step.target), value: sub(step.value), ...(step.within !== undefined ? { within: sub(step.within) } : {}) };
    if (used.length)
        boundVars.set(bound, used);
    return bound;
}
