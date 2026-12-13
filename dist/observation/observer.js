// One Observer per browser context (= one session). It turns Playwright events into sanitized, bounded observations,
// keeps each request's lifecycle, and feeds the quality engine. It never blocks an action: capture failures are recorded, not thrown.
import { createHash, randomBytes } from 'node:crypto';
import { ActionTracker, NAVIGATES, OWN_NAVIGATION, PROMPT_MS as STEP_OWN_MS } from '../correlation/actions.js';
import { transportCode } from '../navigation.js';
import { QualityEngine } from '../quality/engine.js';
import { endpointMatches, normalizePath, shapeOf } from '../util/paths.js';
import { oneLine } from '../util/text.js';
import { EventStore } from './store.js';
const TRACKED = new Set(['fetch', 'xhr', 'document']);
const TRACE_HEADERS = ['x-request-id', 'x-correlation-id', 'x-trace-id', 'traceparent', 'x-amzn-trace-id', 'request-id'];
/** Endpoints whose payloads are never captured unless they are listed explicitly in capture.allowedEndpoints. */
const SENSITIVE_PATH = /login|logout|signin|sign-in|auth|oauth|token|password|passwd|session|secret|payment|checkout\/pay|card|billing|2fa|otp|mfa/i;
const MAX_REQUESTS = 3000;
const BODY_TIMEOUT_MS = 5000;
/** index bounds: actions whose requests are indexed, and requests kept per action */
const MAX_INDEXED_ACTIONS = 1000;
const MAX_PER_ACTION = 500;
/** Bodies up to this size are hashed in full (the bytes are already in memory); a larger one has an unknown identity. */
export const BODY_HASH_MAX = 8 * 1024 * 1024;
/**
 * The identity of a submission: method, URL and the hash of its body; it never leaves memory. A body Playwright cannot see
 * (a file in a form, a blob) or one over BODY_HASH_MAX is unknown, and an unknown body never equals another: two uploads of
 * different files are not a double submit, and two large bodies are never the same only because their lengths are.
 * A request that carries an idempotency key is identified by that key ("idem:"): sending it again is a safe retry.
 */
/**
 * Suffixes under which every name is a different owner (the common hosting platforms; not the whole Public Suffix List,
 * which is never fetched at run time). A name directly under one of them is one site: app.example.github.io and
 * api.example.github.io are siblings, user-a.github.io and user-b.github.io are not.
 */
const SHARED = /(^|\.)(github\.io|gitlab\.io|bitbucket\.io|vercel\.app|now\.sh|netlify\.app|herokuapp\.com|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|azurewebsites\.net|azurestaticapps\.net|azurecontainerapps\.io|appspot\.com|onrender\.com|ngrok\.io|ngrok-free\.app|ngrok\.app|blogspot\.com|fly\.dev|railway\.app|surge\.sh|glitch\.me|replit\.app|repl\.co|deno\.dev|csb\.app|codesandbox\.io|stackblitz\.io|webcontainer\.io|readthedocs\.io|wordpress\.com|wixsite\.com|myshopify\.com|squarespace\.com|webflow\.io|framer\.app|ondigitalocean\.app|digitaloceanspaces\.com|pythonanywhere\.com|hf\.space|streamlit\.app|gitpod\.io|github\.dev|trycloudflare\.com|loca\.lt|supabase\.co)$/i;
/** Cloud suffixes whose names are tenants at any depth (bucket.s3.region.amazonaws.com): each host is a site of its own. */
const TENANT_HOSTS = /(^|\.)(amazonaws\.com|cloudfront\.net|elasticbeanstalk\.com|cloudapp\.net|cloudapp\.azure\.com|azurefd\.net|azureedge\.net|run\.app|cloudfunctions\.net|appdomain\.cloud)$/i;
/** Second levels of country codes where names are registered one level below (example.co.uk, example.com.au, example.gob.es). */
const MULTI = /^(co|com|net|org|gov|gob|edu|ac|ne|or|go|mil|nic|sch|ltd|plc|me|nom|info|biz|web|int|ind|res|gen|firm|lg|ed|gr|ad)\.[a-z]{2}$/i;
const IP = /^(\d+\.){3}\d+$|^\[.*\]$/;
/** The registrable part of a host (lower case, no trailing dot), or the host itself where no sibling can be inferred. */
export function siteOf(raw) {
    const host = raw.toLowerCase().replace(/\.$/, '');
    if (IP.test(host) || !host.includes('.'))
        return host; // an IP or a single label (localhost) is its own site
    if (TENANT_HOSTS.test(host))
        return host;
    const labels = host.split('.');
    const m = SHARED.exec(host);
    if (m) {
        const suffix = m[2].split('.').length;
        return labels.length > suffix ? labels.slice(-(suffix + 1)).join('.') : undefined;
    }
    const two = labels.slice(-2).join('.');
    return MULTI.test(two) ? (labels.length > 2 ? labels.slice(-3).join('.') : undefined) : two;
}
/** Two origins of the same site: same host (any port), or same registrable domain; http and https of it both count. */
export function sameSite(a, b) {
    let ha = '', hb = '';
    try {
        ha = new URL(a).hostname;
        hb = new URL(b).hostname;
    }
    catch {
        return false;
    }
    if (!ha || !hb)
        return false;
    ha = ha.toLowerCase().replace(/\.$/, '');
    hb = hb.toLowerCase().replace(/\.$/, '');
    if (ha === hb)
        return true;
    if (IP.test(ha) || IP.test(hb))
        return false;
    const sa = siteOf(ha), sb = siteOf(hb);
    return !!sa && sa === sb;
}
// What a fetch / xhr asks for, from its Accept header: undefined when JSON is not named. 'only': JSON is all it accepts
// at full weight ("application/json", or the jQuery form "application/json, text/javascript, */*; q=0.01"). 'also': it
// accepts anything or HTML as well (the axios form "application/json, text/plain, */*", which that client sends with
// every call, also the ones that load HTML).
export function asksJson(accept) {
    if (!accept || accept.length > 500 || !/json/i.test(accept))
        return undefined;
    const anything = accept.split(',').some((part) => {
        const [type, ...params] = part.split(';');
        if (!/^(\*\/\*|text\/\*|text\/html)$/i.test(type.trim()))
            return false;
        const q = params.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(p)?.[1]).find((v) => v !== undefined);
        return q === undefined || Number(q) >= 1;
    });
    return anything ? 'also' : 'only';
}
/** A call that asked for JSON only and was answered 2xx text/html. A fact from the headers; a server may still send JSON under that label. */
const jsonGotHtml = (r) => r.asksJson === 'only' && r.contentType === 'text/html' && r.status !== undefined && r.status >= 200 && r.status < 300;
/** Of an answer the page could not parse: its title, its first heading or its first characters. Sanitized, one line, at most 200 characters. */
function excerptOf(text, redactor) {
    const head = text.slice(0, 16384);
    const m = /<title[^>]*>([^<]{1,300})/i.exec(head) ?? /<h1[^>]*>([^<]{1,300})/i.exec(head);
    return oneLine(redactor.text(m ? m[1] : head.slice(0, 300)), 200);
}
let unknownBodies = 0;
export function bodyKeyOf(req) {
    const h = createHash('sha1').update(req.method()).update(' ').update(req.url());
    try {
        const headers = req.headers();
        const idem = headers['idempotency-key'] ?? headers['x-idempotency-key'];
        if (idem)
            return `idem:${h.update('\0').update(idem.slice(0, 200)).digest('hex').slice(0, 16)}`;
        const b = req.postDataBuffer();
        if (!b)
            return headers['content-type'] ? `unknown:${++unknownBodies}` : `${h.digest('hex').slice(0, 16)}:empty`;
        if (b.length > BODY_HASH_MAX)
            return `unknown:${++unknownBodies}`;
        return h.update(b).digest('hex').slice(0, 16);
    }
    catch {
        return `unknown:${++unknownBodies}`;
    }
}
export class Observer {
    cfg;
    redactor;
    sessionId = `S-${randomBytes(4).toString('hex')}`;
    runId;
    startedAt = new Date();
    t0 = performance.now();
    store;
    actions;
    quality;
    requests = new Map();
    byReq = new WeakMap();
    pageIds = new WeakMap();
    frameIds = new WeakMap();
    lastNav = new Map();
    nReq = 0;
    nPage = 0;
    nFrame = 0;
    /** tracked first-party requests without a response yet */
    pending = new Set();
    /** answered requests whose body is still being read for the rules that judge it (captureBody): not judged yet */
    reading = new Set();
    bodyReaders = 0;
    capturedBytes = 0;
    firstParty = new Set();
    siblings = true;
    /**
     * thirdPartyFailed: third-party responses of 400 or more and transport failures (not aborts); no rule judges them.
     * jsonGotHtml: calls whose Accept asked for JSON only and that were answered 2xx text/html, without the ones the page was
     * seen failing to parse (those are findings); the headers alone are not judged.
     */
    stats = { requests: 0, tracked: 0, firstParty: 0, thirdParty: 0, thirdPartyFailed: 0, jsonGotHtml: 0, bodiesCaptured: 0, bodiesSkipped: 0, consoleErrors: 0, pageErrors: 0 };
    sinks = [];
    /** a fingerprint of each submission (method, URL, body hash), never the body: kept out of the record and its exports */
    bodyKeys = new WeakMap();
    bodyKey = (r) => this.bodyKeys.get(r) ?? '';
    // Indexes kept as requests arrive, so judging an action never scans the whole request history.
    /** action id -> its first-party tracked requests (bounded per action and in number of actions) */
    byAction = new Map();
    /** submission identity -> start time of its latest request: a later one with the same identity is a retry */
    lastSent = new Map();
    /** sanitized URL -> its latest request (images, documents): to tell a failed load from one the page could not show */
    byUrl = new Map();
    /** first-party fetch / XHR / document requests attributed to this action (ambiguous ones excluded) */
    requestsOf(actionId) {
        return (this.byAction.get(actionId) ?? []).filter((r) => this.requests.get(r.id) === r);
    }
    /** True when a request with the same submission identity started after this one (the page sent it again). */
    sentAgain(r) {
        const k = this.bodyKeys.get(r);
        return !!k && !k.startsWith('unknown:') && (this.lastSent.get(k) ?? -1) > r.startedMs;
    }
    /** The latest request for this (sanitized) URL, while it is retained. */
    latestFor(url) { return this.byUrl.get(url); }
    /** The record of a browser request, while it is retained (undefined for data:, blob: and untracked origins). */
    recordOf(req) { return this.byReq.get(req); }
    /** the answers whose body may be read for an excerpt: kept only while payload capture is on */
    responses = new WeakMap();
    /** True when an action's request index hit its bound: requests of that action beyond it are not in requestsOf. */
    /**
     * The requests of the kinds that are not tracked (images, scripts, styles, fonts, media, beacons), started at or after
     * `fromMs` (this observer's clock), in the order they started: what expect_request judges when no call or page matches.
     */
    untrackedSince(fromMs) {
        const out = [];
        for (const r of this.requests.values())
            if (!r.tracked && r.startedMs >= fromMs)
                out.push(r);
        return out;
    }
    /**
     * The same call sent again after request `id` (same method, origin and route, started later): how many times, how long
     * after it the first one started, and the status of the last that was answered. Undefined when it was not sent again.
     * A page that tries a failed call again and gets its data is another lead than one that gives up: the finding says
     * which. A scan of the retained requests, made only for a finding that is shown.
     * A call that a later step of the test sent itself (the step's own navigation, or data it sent: the test sent the form
     * again) is not the page trying again, and is not counted. One that only started while a later step was carried out
     * (a read the page makes again while the test waits for a button, a call while a field is typed into, an association
     * the correlator calls ambiguous) may be either: it is not counted as a try, and is said apart (`unsure`), so that a
     * real retry is never hidden.
     */
    sameCallAfter(id) {
        const first = this.requests.get(id);
        if (!first)
            return undefined;
        let n = 0;
        let unsure = 0;
        let afterMs = Infinity;
        let last;
        for (const r of this.requests.values()) {
            if (r === first || r.startedMs <= first.startedMs || r.method !== first.method || r.origin !== first.origin || r.route !== first.route)
                continue;
            const by = this.sentByLaterStep(r, first);
            if (by === 'sends')
                continue;
            if (by === 'unsure') {
                unsure++;
                continue;
            }
            n++;
            afterMs = Math.min(afterMs, r.startedMs - first.startedMs);
            if (r.status !== undefined && (!last || r.startedMs > last.startedMs))
                last = r;
        }
        return n ? { n, afterMs: Math.round(afterMs), status: last?.status, ...(unsure ? { unsure } : {}) } : unsure ? { n: 0, afterMs: 0, unsure } : undefined;
    }
    /**
     * `r` started while an interactive step other than the one `first` belongs to was being carried out, or within the
     * moment after it returned that the correlator counts as the step's own (ActionTracker.associate, PROMPT_MS).
     */
    sentByLaterStep(r, first) {
        // an ambiguous association (another step still had requests in flight) names its steps as candidates: the first is
        // the step that was being carried out or had just ended; which one sent it is not known
        const a = this.actions.get(r.association.actionId ?? r.association.candidateActionIds?.[0]);
        const own = first.association.actionId ?? first.association.candidateActionIds?.[0];
        if (!a || !a.interactive || a.actionId === own)
            return undefined;
        const until = a.executedMs ?? a.endedMs;
        if (r.startedMs < a.startedMs || (until !== undefined && r.startedMs > until + STEP_OWN_MS))
            return undefined;
        // the step's own: its navigation (direct), or data sent while a step that sends by itself ran (a click, a key)
        if (r.association.confidence === 'direct')
            return 'sends';
        if (r.association.confidence === 'inferred' && !/^(GET|HEAD|OPTIONS)$/.test(r.method) && !/^(fill|type|hover|scroll|swipe)$/.test(a.do))
            return 'sends';
        return 'unsure';
    }
    /**
     * The requests that started from `fromMs` to `toMs` (this observer's clock), other than the action's own calls to the
     * site: images, scripts, beacons, calls to other sites, calls to the site not tied to it alone. A scan of the retained
     * requests, made only for a click that looks dead.
     */
    othersOf(actionId, fromMs, toMs) {
        const out = [];
        for (const r of this.requests.values()) {
            if (r.startedMs < fromMs || r.startedMs > toMs)
                continue;
            if (!(r.tracked && r.firstParty && r.association.actionId === actionId))
                out.push(r);
        }
        return out;
    }
    /**
     * What a retained request is to an action: 'own' (tied to it), 'other' (tied to another action) or 'loose' (tied to
     * none alone: an ambiguous one, one that came from nowhere), with when it started. A call to another site has a record
     * and a tie like any other, but is not in requestsOf, which lists the calls to the site. Undefined: not retained.
     */
    tieOf(id, actionId) {
        const r = this.requests.get(id);
        if (!r)
            return undefined;
        const a = r.association.actionId;
        return { tie: !a || r.association.confidence === 'ambiguous' || r.association.confidence === 'unattributed' ? 'loose' : a === actionId ? 'own' : 'other', startedMs: r.startedMs };
    }
    truncatedFor(actionId) { return (this.byAction.get(actionId)?.length ?? 0) >= MAX_PER_ACTION; }
    /** what is known about the environment (fastqa version, browser, device); goes into summaries and bug drafts */
    environment = {};
    disposed = false;
    endedAt;
    constructor(cfg, redactor) {
        this.cfg = cfg;
        this.redactor = redactor;
        this.runId = `${this.startedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}-${this.sessionId.slice(2)}`;
        this.store = new EventStore(cfg.capture.maxEvents, cfg.capture.maxBytes);
        this.actions = new ActionTracker(cfg.postActionWindowMs, this.now);
        this.quality = new QualityEngine(cfg, {
            scopeOf: (b) => this.actions.scopeOf(b),
            currentBatchId: () => this.actions.currentBatch?.batchId,
            isReported: (b) => this.actions.isReported(b),
            describeAction: (a) => this.actions.describe(a),
        });
        for (const o of cfg.firstPartyOrigins)
            this.firstParty.add(o);
        this.siblings = cfg.firstPartySiblings !== false;
    }
    now = () => performance.now() - this.t0;
    /** The origins the agent explicitly opened are first party; everything else is not flagged by default. */
    noteFirstParty(url) { try {
        const o = new URL(url).origin;
        if (o !== 'null' && !this.firstParty.has(o)) {
            this.firstParty.add(o);
            this.siblingCache.clear();
        }
    }
    catch { /* not a URL */ } }
    /**
     * First party: an origin that was opened or configured, or (unless quality.firstPartySiblings is false) a sibling of
     * one: the same host on another port (a UI on :3000 calling an API on :8080), or another host of the same site
     * (app.example.com calling api.example.com). A shared-hosting suffix (github.io, vercel.app, …) is not one site, and
     * IP addresses only match themselves. Without this an API on its own subdomain was never judged at all.
     */
    siblingCache = new Map();
    isFirstParty(origin) {
        if (this.firstParty.has(origin))
            return true;
        if (!this.siblings)
            return false;
        const hit = this.siblingCache.get(origin);
        if (hit !== undefined)
            return hit;
        let yes = false;
        for (const fo of this.firstParty)
            if (sameSite(origin, fo)) {
                yes = true;
                break;
            }
        if (this.siblingCache.size > 500)
            this.siblingCache.clear();
        this.siblingCache.set(origin, yes);
        return yes;
    }
    pageId(page) {
        let id = this.pageIds.get(page);
        if (!id) {
            id = `P-${++this.nPage}`;
            this.pageIds.set(page, id);
        }
        return id;
    }
    frameId(page, frame) {
        if (!frame || frame === page.mainFrame())
            return undefined;
        let id = this.frameIds.get(frame);
        if (!id) {
            id = `FR-${++this.nFrame}`;
            this.frameIds.set(frame, id);
        }
        return id;
    }
    emit(kind, data, action, o = {}) {
        const batchId = o.batchId ?? this.actions.get(action.actionId)?.batchId ?? this.actions.currentBatch?.batchId;
        const ev = this.store.add({ sessionId: this.sessionId, batchId, pageId: o.pageId, frameId: o.frameId, action, at: new Date().toISOString(), elapsedMs: Math.round(this.now()), kind, data });
        for (const s of this.sinks)
            try {
                s.onEvent?.(ev);
            }
            catch { /* a sink must never break observation */ }
        return ev;
    }
    // ------------------------------------------------------------------ network
    onRequest(page, req) {
        if (this.disposed)
            return;
        const rawUrl = req.url();
        if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:'))
            return;
        let origin = '';
        let pathname = '';
        try {
            const u = new URL(rawUrl);
            origin = u.origin;
            pathname = u.pathname;
        }
        catch {
            return;
        }
        const resourceType = req.resourceType();
        const tracked = TRACKED.has(resourceType);
        const firstParty = this.isFirstParty(origin);
        let frame = null;
        try {
            frame = req.frame();
        }
        catch { /* service worker or detached */ }
        const route = normalizePath(pathname.slice(0, 500), this.cfg.discovery.pathTemplates);
        const method = req.method();
        const from = req.redirectedFrom();
        const prev = from ? this.byReq.get(from) : undefined;
        const navigation = req.isNavigationRequest();
        const mainNav = navigation && !!frame && frame === page.mainFrame();
        const association = prev
            ? { ...prev.association, reason: `redirect of ${prev.id}` }
            : tracked
                ? this.actions.associate({ endpointKey: `${method} ${origin}${route}`, mainFrameNavigation: mainNav })
                : this.actions.associateMoment();
        const pageId = this.pageId(page);
        const rec = {
            id: `R-${++this.nReq}`, method, url: this.redactor.networkUrl(rawUrl), origin, path: this.redactor.text(pathname.slice(0, 500)), route: this.redactor.text(route.slice(0, 500)),
            resourceType, firstParty, tracked, navigation, ...(mainNav ? { main: true } : {}), pageId, frameId: this.frameId(page, frame),
            batchId: this.actions.get(association.actionId)?.batchId ?? this.actions.currentBatch?.batchId,
            association, startedMs: this.now(), redirectedFrom: prev?.id, eventIds: [], done: false,
        };
        if (prev)
            prev.redirectedTo = rec.id;
        this.byReq.set(req, rec);
        this.requests.set(rec.id, rec);
        this.byUrl.delete(rec.url);
        this.byUrl.set(rec.url, rec);
        if (this.byUrl.size > MAX_REQUESTS)
            this.byUrl.delete(this.byUrl.keys().next().value);
        if (this.requests.size > MAX_REQUESTS)
            this.trimRequests();
        this.stats.requests++;
        if (firstParty)
            this.stats.firstParty++;
        else
            this.stats.thirdParty++;
        if (tracked) {
            this.stats.tracked++;
            if (firstParty && association.actionId) {
                let list = this.byAction.get(association.actionId);
                if (!list) {
                    list = [];
                    this.byAction.set(association.actionId, list);
                    if (this.byAction.size > MAX_INDEXED_ACTIONS)
                        this.byAction.delete(this.byAction.keys().next().value);
                }
                if (list.length < MAX_PER_ACTION)
                    list.push(rec);
            }
            if (!/^(GET|HEAD|OPTIONS)$/.test(method)) {
                const k = bodyKeyOf(req);
                this.bodyKeys.set(rec, k);
                if (!k.startsWith('unknown:')) {
                    this.lastSent.delete(k);
                    this.lastSent.set(k, rec.startedMs);
                    if (this.lastSent.size > MAX_REQUESTS)
                        this.lastSent.delete(this.lastSent.keys().next().value);
                }
            }
            // what the call asks for (a header that is already here): judged against the answer's content type
            if (resourceType !== 'document') {
                const asks = asksJson(req.headers()['accept']);
                if (asks)
                    rec.asksJson = asks;
            }
            rec.held = this.actions.hold(association);
            if (firstParty)
                this.pending.add(rec);
            const ev = this.emit('request', { requestId: rec.id, method, url: rec.url, resourceType, firstParty, navigation: navigation || undefined, redirectedFrom: prev?.id }, association, rec);
            rec.eventIds.push(ev.eventId);
            if (this.captureAllowed(rec) === true) {
                try {
                    const body = req.postData();
                    if (body && body.length <= this.cfg.capture.maxBodyBytes && /json/i.test(req.headers()['content-type'] ?? ''))
                        rec.requestShape = shapeOf(JSON.parse(body));
                }
                catch { /* not JSON: no shape */ }
            }
            this.quality.onRequestStart(rec);
        }
        return rec;
    }
    onResponse(page, res) {
        const rec = this.byReq.get(res.request());
        if (!rec || this.disposed)
            return rec;
        rec.status = res.status();
        rec.responseMs = this.now();
        if (!rec.firstParty && rec.status >= 400 && !/favicon/.test(rec.url))
            this.stats.thirdPartyFailed++;
        const h = res.headers();
        rec.contentType = h['content-type']?.split(';')[0].trim();
        if (/^\d{1,15}$/.test(h['content-length'] ?? ''))
            rec.bytes = Number(h['content-length']);
        if (h['content-encoding'] && !/^identity$/i.test(h['content-encoding']))
            rec.encoded = true;
        if (jsonGotHtml(rec))
            this.stats.jsonGotHtml++;
        if (this.cfg.capture.payloads === 'json' && rec.tracked && rec.resourceType !== 'document')
            this.responses.set(rec, res);
        for (const name of TRACE_HEADERS)
            if (h[name]) {
                rec.traceId = this.redactor.text(h[name]).slice(0, 80);
                break;
            }
        this.settle(rec);
        if (rec.tracked || rec.status >= 400) {
            const ev = this.emit('response', {
                requestId: rec.id, method: rec.method, url: rec.url, status: rec.status, resourceType: rec.resourceType, firstParty: rec.firstParty,
                contentType: rec.contentType, ttfbMs: Math.round(rec.responseMs - rec.startedMs), traceId: rec.traceId, redirectedFrom: rec.redirectedFrom,
            }, rec.association, rec);
            rec.eventIds.push(ev.eventId);
            this.quality.onResponse(rec, ev);
        }
        this.captureBody(rec, res, h);
        return rec;
    }
    onFinished(req) {
        const rec = this.byReq.get(req);
        if (!rec || this.disposed || rec.endedMs !== undefined)
            return;
        rec.endedMs = this.now();
        this.settle(rec);
        if (rec.tracked) {
            const ev = this.emit('request_finished', { requestId: rec.id, method: rec.method, url: rec.url, status: rec.status, durationMs: Math.round(rec.endedMs - rec.startedMs) }, rec.association, rec);
            rec.eventIds.push(ev.eventId);
            this.quality.onFinished(rec, ev);
        }
        this.finish(rec);
    }
    onFailed(page, req) {
        const rec = this.byReq.get(req);
        if (!rec || this.disposed)
            return rec;
        rec.failure = req.failure()?.errorText ?? 'failed';
        rec.endedMs = this.now();
        rec.aborted = /ERR_ABORTED/.test(rec.failure);
        // the document request a goto asked for itself that did not reach the site: nothing was observed about the site
        if (rec.association.reason === OWN_NAVIGATION && this.actions.get(rec.association.actionId)?.do === 'goto' && transportCode(rec.failure))
            rec.unreached = true;
        if (!rec.firstParty && !rec.aborted)
            this.stats.thirdPartyFailed++;
        this.settle(rec);
        // An abort is only called "navigation noise" when there is evidence: the page navigated or closed after the request started.
        const navigated = (this.lastNav.get(rec.pageId ?? '') ?? -1) >= rec.startedMs || page.isClosed();
        const ev = this.emit('request_failed', { requestId: rec.id, method: rec.method, url: rec.url, errorText: rec.failure, aborted: rec.aborted || undefined, navigationEvidence: rec.aborted ? navigated : undefined, status: rec.status }, rec.association, rec);
        rec.eventIds.push(ev.eventId);
        this.quality.onFailed(rec, ev);
        this.finish(rec);
        return rec;
    }
    /**
     * The page read an answer as JSON and failed: Response.json() rejected with a SyntaxError, or an XMLHttpRequest with
     * responseType "json" ended with null (told by the page probe, only when it happens). What the page sends is untrusted:
     * it only points at a request this observer recorded itself, and everything that is said comes from that record.
     *
     * A finding only when a body is known to have been there: the parser met a token it could not read, or the answer
     * declared its size. An empty answer (204, content-length 0) is not a failed call: `res.json().catch(() => null)` on it
     * is a common, deliberate pattern. An answer that ended early without a declared size may be empty or cut short: it is
     * marked in the network view and not judged.
     */
    onUnparsed(page, frame, d) {
        if (this.disposed || !d || typeof d !== 'object')
            return;
        const { kind, url, status, via, type, spare } = d;
        if (typeof url !== 'string' || url.length > 8192 || typeof status !== 'number' || status < 200 || status > 299)
            return;
        if (typeof type === 'string' ? type.length > 300 : type !== null)
            return;
        const media = typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
        const how = kind === 'token' ? 'failed' : kind === 'early' ? 'early' : kind === 'null' ? 'null' : undefined;
        if (!how)
            return;
        // the page and its first-party frames only: a third-party frame (an ad, a widget) is not the application under test
        if (frame !== page.mainFrame()) {
            try {
                let f = frame;
                while (f && !/^https?:/i.test(f.url()))
                    f = f.parentFrame();
                if (!f || (f !== page.mainFrame() && !this.isFirstParty(new URL(f.url()).origin)))
                    return;
            }
            catch {
                return;
            }
        }
        const rec = this.answerFor(this.redactor.networkUrl(url), status, media);
        if (!rec)
            return;
        // nothing was sent to parse: not a failed call (the content-length of a HEAD answer is the size of a body it does not have)
        // (checked here whatever the page said about the error)
        if (rec.status === 204 || rec.status === 205 || rec.bytes === 0 || rec.method === 'HEAD')
            return;
        // a body is there: the parser read some of it, or the declared size leaves no doubt (a compressed empty body still
        // has a few bytes, and "null" is valid JSON of four)
        const body = how === 'failed' || (rec.bytes !== undefined && rec.bytes > (rec.encoded ? 64 : how === 'null' ? 16 : 0));
        // ...and the page has no other copy of it left to read: one that tries JSON first and takes the text when that fails
        // (res.clone().json(), then res.text()) may well get its data. Marked, not judged; when the last copy fails to parse
        // too, that later report is judged
        const sure = body && spare !== true;
        if (rec.misread && !sure)
            return;
        rec.misread = how;
        if (sure)
            rec.misreadSure = true;
        if (spare === true && !sure)
            rec.misreadSpare = true;
        else
            delete rec.misreadSpare;
        const ev = this.emit('response_unparsed', { requestId: rec.id, method: rec.method, url: rec.url, status: rec.status, contentType: rec.contentType, how, via: via === 'xhr' ? 'xhr' : 'fetch' }, rec.association, rec);
        rec.eventIds.push(ev.eventId);
        if (!sure)
            return;
        if (jsonGotHtml(rec))
            this.stats.jsonGotHtml--; // a finding now: no longer counted as a header mismatch that nothing judged
        let first = rec;
        for (let n = 0; n < 10 && first.redirectedFrom; n++) {
            const prev = this.requests.get(first.redirectedFrom);
            if (!prev)
                break;
            first = prev;
        }
        this.quality.unparsed(rec, how, ev, first === rec ? undefined : first);
        this.excerpt(rec);
    }
    /**
     * The answer the page speaks of: the latest fetch / xhr for this (sanitized) URL with this status and content type
     * that has not been told of before and whose body ended in the last seconds (a parse fails when the body ends). What
     * the page says only selects among the records made here; when none fits, nothing is said.
     */
    answerFor(url, status, type) {
        const now = this.now();
        const fits = (r) => !!r && r.url === url && r.tracked && r.resourceType !== 'document' && r.status === status && !r.failure && (!r.misread || !!r.misreadSpare)
            && (r.contentType ?? '').toLowerCase() === type && (r.endedMs === undefined || now - r.endedMs < 10000);
        const latest = this.byUrl.get(url);
        if (fits(latest))
            return latest;
        // the latest request for the URL is another one (the page went there itself, or called it again): a bounded look back
        const all = [...this.requests.values()];
        for (let i = all.length - 1; i >= 0 && i >= all.length - 300; i--)
            if (fits(all[i]))
                return all[i];
        return undefined;
    }
    /**
     * The body of an answer the page could not parse, as evidence: only under the rules of payload capture (on, this
     * origin and endpoint allowed, a size within the limit), and then only a short excerpt. Otherwise the record says
     * why it was not captured. Read after the fact, so it costs nothing unless a finding was made.
     */
    excerpt(rec) {
        const allowed = this.captureAllowed(rec);
        if (allowed !== true) {
            if (!rec.body) {
                rec.body = { state: 'skipped', reason: allowed };
                this.stats.bodiesSkipped++;
            }
            return;
        }
        const res = this.responses.get(rec);
        // captureBody left a body that is not JSON unread ("not-json"); one that claimed to be JSON was read by it
        if (!res || (rec.body && rec.body.reason !== 'not-json'))
            return;
        const c = this.cfg.capture;
        const len = rec.bytes === undefined || rec.encoded ? NaN : rec.bytes;
        if (Number.isNaN(len) ? !c.allowUnknownLength : len > c.maxBodyBytes) {
            rec.body = { state: 'skipped', reason: Number.isNaN(len) ? 'unknown-size' : 'oversized' };
            return;
        }
        if (this.bodyReaders >= c.maxBodyReaders || this.capturedBytes >= c.maxBytes / 2)
            return;
        rec.body = { state: 'pending' };
        this.bodyReaders++;
        let settled = false;
        const done = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (rec.endedMs !== undefined && !rec.done)
                this.finish(rec);
        };
        const timer = setTimeout(() => { rec.body = { state: 'failed', reason: 'read-timeout' }; done(); }, BODY_TIMEOUT_MS);
        res.body().finally(() => { this.bodyReaders--; }).then((buf) => {
            if (settled)
                return;
            if (buf.length > c.maxBodyBytes) {
                rec.body = { state: 'skipped', reason: 'oversized', bytes: buf.length };
                return;
            }
            rec.body = { state: 'captured', bytes: buf.length, excerpt: excerptOf(buf.toString('utf8'), this.redactor) };
            this.capturedBytes += 200;
            this.stats.bodiesCaptured++;
        }).catch(() => { if (!settled)
            rec.body = { state: 'failed', reason: 'read-error' }; }).then(done, done);
    }
    settle(rec) {
        if (rec.held) {
            this.actions.release(rec.association);
            rec.held = false;
        }
        this.pending.delete(rec);
    }
    finish(rec) {
        if (rec.body?.state === 'pending')
            return; // completed when the body reader settles
        rec.done = true;
        for (const s of this.sinks)
            try {
                s.onRequestDone?.(rec);
            }
            catch { /* ignore */ }
    }
    trimRequests() {
        let n = 500;
        for (const [id, r] of this.requests) {
            if (n <= 0)
                break;
            if (r.done) {
                this.requests.delete(id);
                if (this.byUrl.get(r.url) === r)
                    this.byUrl.delete(r.url);
                n--;
            }
        }
    }
    // ------------------------------------------------------------------ payload capture (opt-in, scoped, bounded)
    /** true = allowed; otherwise the reason it is not. Payloads are captured only for allowlisted first-party JSON endpoints. */
    captureAllowed(rec) {
        const c = this.cfg.capture;
        if (c.payloads !== 'json')
            return 'capture-off';
        if (!c.allowedOrigins.includes(rec.origin))
            return 'origin-not-allowed';
        const listed = c.allowedEndpoints.some((e) => endpointMatches(e, rec.method, rec.path));
        if (c.allowedEndpoints.length && !listed)
            return 'endpoint-not-allowed';
        if (!listed && SENSITIVE_PATH.test(rec.path))
            return 'sensitive-endpoint';
        return true;
    }
    captureBody(rec, res, h) {
        if (!rec.tracked || rec.resourceType === 'document' || rec.status === undefined || (rec.status >= 300 && rec.status < 400))
            return;
        const wants = this.quality.wantsBody(rec);
        const rules = (raw) => { try {
            this.quality.onBody(rec, raw);
        }
        catch { /* a rule must never break observation */ } };
        const skip = (reason) => { rec.body = { state: 'skipped', reason }; this.stats.bodiesSkipped++; rules(); };
        const allowed = this.captureAllowed(rec);
        if (allowed !== true) {
            if (wants)
                skip(allowed);
            return;
        }
        if (!/json/i.test(rec.contentType ?? ''))
            return skip('not-json');
        const c = this.cfg.capture;
        // Playwright cannot stream a body. content-length is the size on the wire, so it only bounds an uncompressed body:
        // a compressed or chunked response is "unknown size" and is skipped unless explicitly allowed.
        const encoded = !!h['content-encoding'] && !/^identity$/i.test(h['content-encoding']);
        const len = h['content-length'] === undefined || encoded ? NaN : Number(h['content-length']);
        if (Number.isNaN(len)) {
            if (!c.allowUnknownLength)
                return skip('unknown-size');
        }
        else if (len > c.maxBodyBytes)
            return skip('oversized');
        if (this.bodyReaders >= c.maxBodyReaders)
            return skip('reader-limit');
        if (this.capturedBytes >= c.maxBytes / 2)
            return skip('capture-budget');
        rec.body = { state: 'pending' };
        this.bodyReaders++;
        this.reading.add(rec);
        let settled = false;
        let raw;
        const done = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (!this.disposed)
                rules(raw);
            this.reading.delete(rec);
            if (rec.endedMs !== undefined)
                this.finish(rec);
        };
        // The reader slot is released when the read itself ends, not when we stop waiting for it.
        const read = res.body().finally(() => { this.bodyReaders--; });
        const timer = setTimeout(() => { rec.body = { state: 'failed', reason: 'read-timeout' }; done(); }, BODY_TIMEOUT_MS);
        read.then((buf) => {
            if (settled)
                return;
            if (buf.length > c.maxBodyBytes) {
                rec.body = { state: 'skipped', reason: 'oversized', bytes: buf.length };
                this.stats.bodiesSkipped++;
                return;
            }
            raw = JSON.parse(buf.toString('utf8'));
            // Only the sanitized copy is retained; the raw value is handed to the rules once and then dropped.
            rec.body = { state: 'captured', bytes: buf.length, json: this.redactor.json(raw) };
            this.capturedBytes += buf.length;
            this.stats.bodiesCaptured++;
        }).catch(() => { if (!settled) {
            raw = undefined;
            rec.body = { state: 'failed', reason: 'read-error' };
        } }).then(done, done);
    }
    // ------------------------------------------------------------------ page signals
    onConsole(page, m) {
        if (this.disposed || m.type() !== 'error')
            return;
        this.stats.consoleErrors++;
        const loc = m.location();
        const ev = this.emit('console_error', { text: this.redactor.text(m.text().slice(0, 2000)).slice(0, 500), source: loc?.url ? `${this.redactor.networkUrl(loc.url)}:${loc.lineNumber}` : undefined }, this.actions.associateMoment(), { pageId: this.pageId(page) });
        this.quality.onConsoleError(ev);
    }
    onPageError(page, e) {
        if (this.disposed)
            return;
        this.stats.pageErrors++;
        const stack = String(e?.stack ?? '').slice(0, 4000).split('\n').slice(1, 4).map((l) => this.redactor.text(l.trim().slice(0, 400)).slice(0, 200));
        // the script it was thrown in, when that is another site's (an advertisement, a widget): its host, so the finding
        // says whose error it is without a call for the stack. Read from the first frame of the stack that has an address
        let foreign;
        const frame = String(e?.stack ?? '').slice(0, 4000).split('\n').find((l) => /^\s*at\s/.test(l));
        const at = frame ? /(https?:\/\/[^\s)]+?):\d+:\d+/.exec(frame)?.[1] : undefined;
        if (at) {
            try {
                const u = new URL(at);
                if (!this.isFirstParty(u.origin))
                    foreign = u.host;
            }
            catch { /* no address */ }
        }
        const ev = this.emit('page_error', { message: this.redactor.text(String(e?.message || e).slice(0, 2000)).slice(0, 500), stack: stack.length ? stack : undefined, ...(foreign ? { foreign } : {}) }, this.actions.associateMoment(), { pageId: this.pageId(page) });
        this.quality.onPageError(ev);
    }
    onNavigated(page, frame) {
        if (this.disposed || frame !== page.mainFrame())
            return;
        const pageId = this.pageId(page);
        this.lastNav.set(pageId, this.now());
        const cur = this.actions.current;
        // the navigation a goto or back asked for is a known link, everything else is temporal
        const assoc = cur && NAVIGATES.test(cur.do) ? { actionId: cur.actionId, confidence: 'direct', reason: OWN_NAVIGATION } : this.actions.associateMoment();
        this.emit('state_change', { type: 'navigation', url: this.redactor.pageUrl(frame.url()) }, assoc, { pageId });
    }
    onPage(page, type) {
        if (this.disposed)
            return;
        if (type === 'page_closed')
            this.abandon(this.pageId(page));
        this.emit('state_change', { type, url: type === 'page_opened' ? undefined : this.redactor.pageUrl(page.url()) }, this.actions.associateMoment(), { pageId: this.pageId(page) });
    }
    /**
     * A page that closes takes its open requests with it: the browser reports neither a finish nor a failure for them.
     * Without this they would stay "pending" for the rest of the session and coverage would never be complete again.
     */
    abandon(pageId) {
        for (const rec of this.requests.values()) {
            if (rec.pageId !== pageId || rec.done || rec.endedMs !== undefined || rec.status !== undefined)
                continue;
            rec.failure = 'page closed';
            rec.aborted = true;
            rec.endedMs = this.now();
            this.settle(rec);
            this.finish(rec);
        }
    }
    // ------------------------------------------------------------------ coverage and finalization
    finalCoverage;
    coverage() {
        if (this.finalCoverage)
            return this.finalCoverage;
        const pending = this.pending.size + this.bodyReaders;
        return { pending, dropped: this.store.dropped, state: (this.cfg.mode === 'off' ? 'disabled' : pending || this.store.dropped ? 'partial' : 'complete') };
    }
    /**
     * Bounded drain of the requests that are pending right now (later traffic, e.g. polling, is not waited for).
     * Never an unbounded network-idle wait: it returns at the deadline and reports what was still open.
     * Open is a request without an answer, and one whose answer's body the rules have not read yet: a rule that judges
     * the body has not judged it, so a run that ends there is as incomplete as one that waits for the answer itself.
     */
    async drain(timeoutMs) {
        const waiting = [...this.pending, ...this.reading];
        const open = (r) => this.pending.has(r) || this.reading.has(r);
        const end = Date.now() + timeoutMs;
        while (Date.now() < end && (waiting.some(open) || this.bodyReaders > 0))
            await new Promise((r) => setTimeout(r, 25));
        return { pending: waiting.filter(open) };
    }
    dispose() {
        if (this.disposed)
            return;
        this.finalCoverage = this.coverage(); // what was still open when the session ended stays visible afterwards
        this.disposed = true;
        this.endedAt = new Date();
        this.pending.clear();
        this.reading.clear();
    }
}
