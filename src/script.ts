/**
 * act {script}: the agent writes JavaScript against a Playwright-like `page`, the API models already know, and one call
 * can go through a whole journey, every record of a list or every variant of a form, with loops, conditions and
 * arithmetic, returning only what it wants to see.
 *
 * Where the code runs: in a page of a browser context of its own (about:blank, every request of it refused, and the
 * browser's network interfaces taken out of it and of every frame it makes), never in Node and never in the page under
 * test. Its only way out is one binding to this file (bridge), which takes bounded, well-formed operations only.
 *
 * What the code can do, through the bridge, and how:
 * - actions (goto, click, fill, select, check, press, …) run as one-step batches of the ordinary runner (exec.ts): the
 *   same resolution, allowed-origins checks, settle, observer actions and correlation, QA findings and recording for
 *   replay as an act step. A Playwright locator is resolved here, on the page under test, to exactly one element
 *   (strict, as Playwright is), stamped with a ref as a snapshot stamps one; the runner then acts on that ref.
 * - reads (innerText, allInnerTexts, inputValue, count, …) read the page under test, never a password or a hidden
 *   field, and every text goes through the lane's redactor before the code sees it.
 * - checks (expect(locator).toHaveText …) are ordinary assertion steps of the runner on the script's own locator (a pw=
 *   target, chain.ts): one engine, the same polling, counted as assertions, recorded, so that a replay checks what the
 *   script checked and fails when the page no longer holds it. Exact matchers are exact; a missing or an ambiguous
 *   target never passes a check that needs one element; negation comes after a real observation.
 *
 * The life of a script (FQA-196, FQA-200) is a run: R-1, R-2, … of its lane. `await qa.checkpoint(label, data)` pauses it
 * at that operation boundary and the call answers PAUSED; act {run: {op: "resume"}} goes on from there in a later call
 * (nothing before the checkpoint runs again), {op: "cancel"} ends it, {op: "pause"} asks it to pause at its next
 * operation. A segment of a run lasts SEGMENT_MS at most: then the run pauses at its next operation, as at a checkpoint,
 * so a long script goes on over several calls instead of being killed, and a script that never reaches an operation (a
 * loop without page work) is stopped. A run that stops (cancelled, failed, done) first lets the operation in flight
 * settle (or the lane waits for it before its next call) and refuses every later one: nothing of it runs after its call
 * has answered. Paused, it keeps its sandbox and its lane for LEASE_MS, and the lane can still be read and acted on in
 * between (an intervention, said in its journal); then it expires. The paused state lives in this process: it does not
 * outlive the server.
 *
 * A run's verdict is the run's, not its last segment's (FQA-216): every check of every segment counts, a check that
 * failed or could not be evaluated is never a pass (also when the script caught it), and a paused run has no verdict
 * yet. A failed check of a script gets its id (C-1) and counts like a batch's (FQA-217). Run ids are unique in this
 * process (a lane opened again starts no second R-1), and a control may name the session the run was started in: a
 * run of another session (another process, a closed lane) is refused, never guessed (FQA-222, FQA-227).
 */
import type { BrowserContext } from 'playwright';
import { computeContext, releaseCompute } from './compute.js';
import { pageRead, type Session } from './session.js';
/**
 * A read of the page that has no wait of its own (a count, a title, all texts of a locator), bounded by the wait of a
 * step: a page that holds its main thread answers none, and the script then gets PageNotAnswering (session.ts).
 */
const pageAsk = <T>(page: NonNullable<Session['page']>, read: () => Promise<T>): Promise<T> => pageRead(page, 'the page', read);
import { runBatch, type BatchResult } from './exec.js';
import { pageLeads } from './leads.js';
import { buildChain, chainTarget, ChainError, type Part } from './chain.js';
import { pwFirstLine } from './pw-message.js';
import { refuseQuestion, type Question } from './ask.js';
import { Journal, TERMINAL, type RunState } from './runs.js';
import { findingLine } from './quality/summary.js';

/** One segment of a run, from its start or resume to its answer: under the 60 s a client waits by default, with room for the operation in flight. */
export const SEGMENT_MS = Number(process.env.FASTQA_SCRIPT_SEGMENT_MS) > 0 ? Number(process.env.FASTQA_SCRIPT_SEGMENT_MS) : 40_000;
/** After its segment time a script that is between operations has this long to reach one, or it is stopped. */
const BOUNDARY_GRACE_MS = 3_000;
/** How long a stopping run waits for the operation in flight; how long its sandbox may take to close. */
const DRAIN_MS = 15_000; const CLOSE_MS = 5_000;
/** How long a paused run keeps its sandbox and lane. */
const LEASE_MS = 10 * 60_000;
/** Bridge operations one segment may make; waiting at once; one operation's size; a value typed; checkpoint data. */
const SEGMENT_OPS = 600; const PENDING_MAX = 64; const PAYLOAD_MAX = 64_000; const VALUE_MAX = 100_000; const DATA_MAX = 4_000;
/** What a script returns, as JSON; what it logs. */
const RETURN_BYTES = 16_000; const LOG_BYTES = 4_000;
/** One waitForTimeout, one innerText, elements one allInnerTexts gives. */
const WAIT_MAX_MS = 5_000; const TEXT_CHARS = 20_000; const ITEMS_MAX = 500;
/** How long a check polls (Playwright's default) and how long it may be asked to (a segment must still answer in time). */
const CHECK_MS = 5_000; const CHECK_MAX_MS = 15_000;
/** Runs a lane keeps (their journals), the live one included. */
const RUNS_KEPT = 8;

export class ScriptError extends Error {}
const OPS = new Set(['goto', 'reload', 'back', 'window', 'url', 'title', 'wait', 'load', 'key', 'act', 'read', 'expect', 'checkpoint', 'ask']);

/** In the page under test: the element gets a ref as a snapshot gives one, with a selector path and its role and name. */
function stampInPage(el: Element, base: number): { ref: string; hint: string; role: string; name: string } {
  const w = window as any; w.__fq = w.__fq || { n: 0 }; w.__fq.n = Math.max(w.__fq.n, base);
  // a ref the element already has is kept only when fastqa could have given it: the form of a ref, on this element
  // alone. One the page wrote itself (on this and another element) would point the runner at the other one.
  let ref = el.getAttribute('data-fq');
  if (ref && (!/^e\d+$/.test(ref) || document.querySelectorAll(`[data-fq="${CSS.escape(ref)}"]`).length !== 1)) ref = null;
  if (!ref) { ref = 'e' + (++w.__fq.n); el.setAttribute('data-fq', ref); }
  const path: string[] = []; let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && path.length < 8) {
    if (cur.id) { path.unshift('#' + CSS.escape(cur.id)); break; }
    const tag = cur.tagName.toLowerCase(); const p: Element | null = cur.parentElement; const self: Element = cur;
    const sib = p ? Array.from(p.children).filter((c) => c.tagName === self.tagName) : [self];
    path.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(self) + 1})` : tag);
    cur = p;
  }
  const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || (tag === 'a' && el.hasAttribute('href') ? 'link' : tag === 'button' || /^(button|submit|reset)$/.test(type) ? 'button'
    : tag === 'select' ? 'combobox' : tag === 'textarea' || (tag === 'input' && !/^(checkbox|radio|range|file|hidden)$/.test(type)) ? 'textbox' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : tag);
  const labelled = (el as HTMLInputElement).labels?.[0]?.innerText;
  const name = (el.getAttribute('aria-label') || labelled || (el as HTMLElement).innerText || el.getAttribute('placeholder') || (type === 'password' || type === 'hidden' ? '' : (el as HTMLInputElement).value) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { ref, hint: path.join(' > '), role, name };
}

/** In the sandbox, before any code of it runs, in every frame: the browser's ways to the network are taken away. */
function hardenInPage(): void {
  const w = window as any;
  for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'Worker', 'SharedWorker', 'BroadcastChannel', 'open']) {
    try { Object.defineProperty(w, k, { value: undefined, writable: false, configurable: false }); } catch { /* already gone */ }
  }
  try { Object.defineProperty(Navigator.prototype, 'sendBeacon', { value: undefined, writable: false, configurable: false }); } catch { /* already gone */ }
  try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined, configurable: false }); } catch { /* already gone */ }
}

/** checks.notEvaluated: an expect that could not be carried out (an ambiguous or missing locator, a matcher it does not take) */
interface Checks { passed: number; failed: number; notEvaluated: number }
interface Tally { actions: number; reads: number; checks: Checks; batches: BatchResult[]; failedLine?: string; leads: string[]; caught: number }
const newTally = (): Tally => ({ actions: 0, reads: 0, checks: { passed: 0, failed: 0, notEvaluated: 0 }, batches: [], leads: [], caught: 0 });
/** What a run did over all its segments so far. */
export interface RunTotal { actions: number; reads: number; checks: Checks; caught: number; segments: number }
/** What a run's calls give its operations: a resumed call's own check hooks (the scope and recording stay the start's). */
export interface RunHooks { scope?: string; onRecorded: (r: any) => void; onChecked?: (step: any, ok: boolean, line: string, i: number) => void; afterCheck?: () => Promise<void> }

/** `ask`: a checkpoint of qa.ask, which waits for the person's answer (ask.ts) as its value. */
interface Checkpoint { id: string; label: string; data?: string; ask?: Question; resolve: (v: unknown) => void; reject: (e: Error) => void }
interface SandboxResult { ok: boolean; value?: string; error?: string; logs: string[]; pending?: number }

/** What one segment of a run gives its call. */
export interface ScriptResult {
  run: string; state: RunState; ok: boolean; cancelled?: boolean; checkpoint?: { id: string; label: string; data?: string; reason?: string; ask?: Question };
  returned?: string; error?: string; logs: string[]; ms: number; actions: number; reads: number; checks: Checks;
  /** the run's counts over all its segments, this one included; planItem: the plan item it tests (given at its start or a resume) */
  total: RunTotal; planItem?: number; duplicate?: boolean;
  batches: BatchResult[]; failedLine?: string; leads?: string[]; requestsBefore: number; notes: string[]; journal: { from: number; to: number };
  /** a stopped run's operation did not settle in time: the lane waits for it before its next call */
  unsettled?: boolean;
}

/** One script's life over its calls. */
class Run {
  state: RunState = 'running';
  readonly journal: Journal;
  ctx?: BrowserContext;
  evalDone?: SandboxResult;
  tally = newTally();
  queue: Promise<unknown> = Promise.resolve();
  pending = 0; segOps = 0; cpSeq = 0;
  inflight?: Promise<unknown>; inflightWhat = '';
  sealed = false;
  readonly ctl = new AbortController();
  pauseWanted?: string;
  cp?: Checkpoint;
  wake?: () => void;
  lease?: NodeJS.Timeout;
  intervened = false;
  findingsSeen = 0;
  /** the recent resume commands by their id: what they resumed with, and their answer (without its batches). A repeat
   *  with the same intent runs nothing and gives that answer; the same id with another intent is refused (FQA-222). */
  commands = new Map<string, { cp: string; value: string; result: ScriptResult }>();
  total: RunTotal = { actions: 0, reads: 0, checks: { passed: 0, failed: 0, notEvaluated: 0 }, caught: 0, segments: 0 };
  planItem?: number;
  /** the observer session the run was started in: a control naming another session is not this run's */
  gen?: string;
  hooks!: RunHooks;
  page?: import('playwright').Page;
  stopping?: Promise<void>;
  unawaited = { ran: 0, refused: 0, what: [] as string[] };
  constructor(readonly id: string, readonly session: Session) { this.journal = new Journal((s) => session.redactor.text(s)); }
}

/** The runs of a lane: the live one (running or paused) holds the lane's script slot. */
interface Registry { runs: Map<string, Run>; live?: Run }
const registries = new WeakMap<Session, Registry>();
const registry = (s: Session): Registry => { let r = registries.get(s); if (!r) { r = { runs: new Map() }; registries.set(s, r); } return r; };
/** Run ids of this process: never given twice, so a lane opened again (or another lane) has no second R-1. */
let runSeq = 0;
/**
 * A control (resume, pause, cancel, a journal read) that names the session it means: refused when the run is not of it.
 * A host may send the run view's calls to another server process, or the lane may have been opened again since.
 */
function notHere(session: Session, id: string, gen: string | undefined, run: Run | undefined): string | undefined {
  if (gen === undefined) return undefined;
  const here = session.obs?.sessionId;
  if (run && run.gen === gen) return undefined;
  return `Run ${id} of session ${gen} is not here${here ? ` (this lane's session is ${here})` : ' (this lane has no session)'}: it ran in another FastQA process, or the lane was opened again since. Nothing ran.`;
}

/** The run that holds the lane (running or paused), if any. */
/** The question a run waits at (qa.ask), with its checkpoint: undefined when the run waits for nothing of the kind. */
export function askOf(session: Session, id: string): { checkpoint: string; question: Question } | undefined {
  const r = registry(session).runs.get(id);
  return r && r.state === 'paused' && r.cp?.ask ? { checkpoint: r.cp.id, question: r.cp.ask } : undefined;
}

export function liveRun(session: Session): { id: string; state: RunState; checkpoint?: string; label?: string } | undefined {
  const r = registry(session).live;
  return r ? { id: r.id, state: r.state, ...(r.cp ? { checkpoint: r.cp.id, label: r.cp.label } : {}) } : undefined;
}

const anySignal = (...s: Array<AbortSignal | undefined>): AbortSignal => {
  const list = s.filter((x): x is AbortSignal => !!x);
  if ((AbortSignal as any).any) return (AbortSignal as any).any(list);
  const c = new AbortController();
  for (const x of list) { if (x.aborted) { c.abort(); break; } x.addEventListener('abort', () => c.abort(), { once: true }); }
  return c.signal;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const bounded = <T>(p: Promise<T>, ms: number) => Promise.race([p.then(() => true, () => true), sleep(ms).then(() => false)]);
const jsonOf = (v: unknown) => { try { return JSON.stringify(v); } catch { return undefined; } };
const q = (v: unknown) => JSON.stringify(v);

/** An exact value as a pattern of the whole text (lookarounds, not ^ and $: those make a text check read lines). */
const whole = (s: string) => `/(?<![\\s\\S])${s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\s\\S])/`;
/** Text as Playwright's toHaveText reads it: white space runs as one, the whole text. */
const wholeText = (s: string) => {
  const words = s.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return words.length ? `/(?<![\\s\\S])\\s*${words.join('\\s+')}\\s*(?![\\s\\S])/` : '/(?<![\\s\\S])\\s*(?![\\s\\S])/';
};
/** A check is not made to time out before it can read anything; a pattern a script gives is bounded like a locator's. */
const CHECK_MIN_MS = 100; const RE_MAX = 500;
/**
 * A pattern as Playwright matches a text: against the whole of it. Without the m flag its ^ and $ (outside a character
 * class, not escaped) become the ends of the text, so that the runner does not read them as the ends of any line.
 */
const wholeAnchors = (v: { __re: string; flags?: string }) => {
  const flags = (v.flags ?? '').replace(/g/g, '');
  if (flags.includes('m')) return reSource(v);
  let out = ''; let cls = false;
  for (let i = 0; i < v.__re.length; i++) {
    const ch = v.__re[i];
    if (ch === '\\') { out += ch + (v.__re[i + 1] ?? ''); i++; continue; }
    if (cls) { if (ch === ']') cls = false; out += ch; continue; }
    if (ch === '[') { cls = true; out += ch; continue; }
    out += ch === '^' ? '(?<![\\s\\S])' : ch === '$' ? '(?![\\s\\S])' : ch;
  }
  return `/${out}/${flags}`;
};
const reSource = (v: { __re: string; flags?: string }) => `/${v.__re}/${(v.flags ?? '').replace(/g/g, '')}`;
const isReArg = (v: unknown): v is { __re: string; flags?: string } => !!v && typeof v === 'object' && typeof (v as { __re?: unknown }).__re === 'string';

/** The bridge: one operation of the script, carried out on the lane's page. */
async function operate(session: Session, run: Run, op: string, a: Record<string, any>, o: RunHooks): Promise<unknown> {
  const page = session.page;
  const t = run.tally;
  if (!page) throw new ScriptError('no page open');
  const built = (chain: unknown) => { try { return buildChain(page, chain); } catch (e) { throw new ScriptError(e instanceof ChainError ? e.message : String(e)); } };
  const findingsSince = () => {
    const f = session.obs?.quality.findings ?? [];
    for (let i = run.findingsSeen; i < f.length; i++) run.journal.add('finding', findingLine(session.obs!, f[i]));
    run.findingsSeen = f.length;
  };
  const step = async (s: { do: string; target?: string; value?: string; timeout?: number }, what: string, check = false) => {
    // a check goes through the same register as a batch's (its id C-1, its counts): one place records what failed
    const b = await runBatch(session, [s], { kind: 'act', scope: o.scope, facts: false, onRecorded: o.onRecorded, ...(check && o.onChecked ? { onChecked: o.onChecked } : {}) });
    t.batches.push(b);
    if (check) { t.checks.passed += b.assertions.passed; t.checks.failed += b.assertions.failed; } else t.actions++;
    // the failure's evidence at the failure (a screenshot, once a segment), before the script acts on
    if (check && b.assertions.failed && o.afterCheck) await o.afterCheck().catch(() => undefined);
    findingsSince();
    if (b.cancelled) throw new ScriptError('cancelled');
    // what crosses into the script is redacted first: the lane's secrets and {{variable}} values never reach its code
    const line = session.redactor.text(b.lines[b.lines.length - 1] ?? '');
    if (!b.ok) {
      run.journal.add(check ? 'check' : 'action', `✗ ${what}: ${line.replace(/^✗\s*/, '')}`);
      t.failedLine = line;
      const reason = line.includes(' — ') ? line.slice(line.indexOf(' — ') + 3) : line.replace(/^✗\s*/, '');
      throw new ScriptError(check ? `${what} failed: ${reason}` : line || 'the step failed');
    }
    run.journal.add(check ? 'check' : 'action', `✓ ${what}`);
    if (!check) {
      // bounded as every read of the page after a step is: a page that does not answer gives no leads
      const page = session.page;
      const leads = page ? await pageRead(page, 'the leads of the page', () => pageLeads(page, session.leadsSaid, undefined, { typed: session.typed, entries: session.justSaved })).catch(() => [] as string[]) : [];
      for (const l of leads) run.journal.add('lead', l);
      t.leads.push(...leads);
    }
    return null;
  };
  /** exactly one element of a chain, waited for up to CHECK_MS, stamped with a ref; never one of several */
  const resolveOne = async (chain: unknown): Promise<{ ref: string; code: string }> => {
    const { loc, code } = built(chain);
    const end = Date.now() + CHECK_MS;
    for (;;) {
      if (session.signal?.aborted) throw new ScriptError('cancelled');
      const n = await pageAsk(page, () => loc.count());
      if (n > 1) throw new ScriptError(`strict mode: ${code} matches ${n} elements; use .first(), .nth(i) or a narrower locator`);
      if (n === 1) break;
      if (Date.now() >= end) throw new ScriptError(`${code} matches no element`);
      await sleep(50);
    }
    const s = await pageAsk(page, () => loc.evaluate(stampInPage, session.refBase));
    session.refBase = Math.max(session.refBase, Number(s.ref.slice(1)) || 0);
    session.hints.set(s.ref, { hint: s.hint, code, gen: session.docGen, id: s.name ? { role: s.role, name: s.name } : undefined });
    return { ref: s.ref, code };
  };
  const text = (v: string | null) => (v === null ? null : session.redactor.text(v.length > TEXT_CHARS ? v.slice(0, TEXT_CHARS) + '…' : v));
  switch (op) {
    case 'goto': {
      const url = String(a.url ?? ''); let abs: string;
      try { abs = new URL(url, page.url()).href; } catch { throw new ScriptError(`not an address: ${q(url)}`); }
      // web addresses only: a file:, data: or javascript: address would read local files or run the script's own code
      // with the page's network (FQA-199); the allowed origins, when set, still apply on top
      if (!/^https?:$/.test(new URL(abs).protocol)) throw new ScriptError(`a script goes to http(s) addresses only, not ${q(new URL(abs).protocol)}`);
      return step({ do: 'goto', value: abs }, `goto ${session.redactor.pageUrl(abs)}`);
    }
    case 'reload': return step({ do: 'goto', value: page.url() }, 'reload');
    case 'back': return step({ do: 'back' }, 'back');
    // another open window is acted on from here (its number, or part of its address or title); close: it is closed
    case 'window': return step({ do: 'window', target: String(a.target ?? ''), ...(a.close ? { value: 'close' } : {}) }, `window ${q(String(a.target ?? ''))}${a.close ? ' close' : ''}`);
    case 'url': return session.redactor.pageUrl(page.url());
    case 'title': return text(await pageAsk(page, () => page.title()));
    case 'wait': { const ms = Math.max(0, Math.min(Number(a.ms) || 0, WAIT_MAX_MS)); await sleep(ms); return null; }
    case 'load': {
      // a load state the page has, waited for truthfully and bounded (never a silent no-op)
      const state = a.state === undefined ? 'load' : String(a.state);
      if (!['load', 'domcontentloaded', 'networkidle'].includes(state)) throw new ScriptError(`waitForLoadState(${q(state)}): the states are "load", "domcontentloaded" and "networkidle"`);
      const ms = Math.min(Number(a.timeout) > 0 ? Number(a.timeout) : CHECK_MS, CHECK_MAX_MS);
      await page.waitForLoadState(state as 'load', { timeout: ms }).catch(() => { throw new ScriptError(`the page did not reach "${state}" within ${ms}ms`); });
      return null;
    }
    case 'key': return step({ do: 'press', value: String(a.key ?? '') }, `press ${q(String(a.key ?? ''))}`);
    case 'act': {
      const kind = String(a.kind);
      const map: Record<string, string> = { click: 'click', dblclick: 'dblclick', hover: 'hover', check: 'check', uncheck: 'uncheck', fill: 'fill', type: 'type', press: 'press', select: 'select' };
      if (!map[kind]) throw new ScriptError(`${kind} is not available`);
      const { ref, code } = await resolveOne(a.chain);
      let value: string | undefined;
      if (kind === 'select') { const v = a.value; value = typeof v === 'string' ? v : v && typeof v === 'object' ? String(v.label ?? v.value ?? '') : ''; }
      else if (kind === 'fill' || kind === 'type' || kind === 'press') value = String(a.value ?? '');
      return step({ do: map[kind], target: ref, ...(value !== undefined ? { value } : {}) }, `${kind} ${code}`);
    }
    case 'read': {
      t.reads++;
      const { loc, code } = built(a.chain);
      const what = String(a.what);
      if (what === 'count') return pageAsk(page, () => loc.count());
      if (what === 'allInnerTexts' || what === 'allTextContents') {
        const all: string[] = await pageAsk(page, () => (what === 'allInnerTexts' ? loc.allInnerTexts() : loc.allTextContents()));
        return all.slice(0, ITEMS_MAX).map((x) => text(x));
      }
      // one element, as Playwright's strict mode asks of a single read
      const n: number = await pageAsk(page, () => loc.count());
      if (n > 1) throw new ScriptError(`strict mode: ${code} matches ${n} elements; use .first(), .nth(i), allInnerTexts() or a narrower locator`);
      if (what === 'isVisible') return n === 1 ? loc.isVisible() : false;
      if (n === 0) {
        const end = Date.now() + CHECK_MS;
        while ((await pageAsk(page, () => loc.count())) === 0) { if (Date.now() >= end) throw new ScriptError(`${code} matches no element`); if (session.signal?.aborted) throw new ScriptError('cancelled'); await sleep(50); }
        if ((await pageAsk(page, () => loc.count())) > 1) throw new ScriptError(`strict mode: ${code} matches several elements; use .first(), .nth(i) or a narrower locator`);
      }
      // fail closed: a field whose kind cannot be told is treated as a password (the attribute, not a property the page
      // can redefine, is what is read)
      const type = await loc.getAttribute('type', { timeout: CHECK_MS }).then((v: string | null) => (v ?? '').trim().toLowerCase(), () => undefined);
      const secret = type === undefined || type === 'password' || type === 'hidden';
      if (what === 'innerText') return text(await loc.innerText({ timeout: CHECK_MS }));
      if (what === 'textContent') return text(await loc.textContent({ timeout: CHECK_MS }));
      if (what === 'inputValue') { if (secret) throw new ScriptError('a password or hidden field is never read'); return text(await loc.inputValue({ timeout: CHECK_MS })); }
      if (what === 'getAttribute') { const nm = String(a.name ?? ''); if (secret && nm.toLowerCase() === 'value') throw new ScriptError('a password or hidden field is never read'); return text(await loc.getAttribute(nm, { timeout: CHECK_MS })); }
      if (what === 'isEnabled') return loc.isEnabled({ timeout: CHECK_MS });
      if (what === 'isChecked') return loc.isChecked({ timeout: CHECK_MS });
      throw new ScriptError(`${what} is not available`);
    }
    case 'expect': {
      // an expect that never reached the runner (an ambiguous or missing locator, a matcher it does not take) is a check
      // not evaluated: never a pass, also when the script catches it
      const before = t.checks.passed + t.checks.failed;
      try { return await expectStep(session, run, a, step, built); } catch (e) {
        if (t.checks.passed + t.checks.failed === before && !run.ctl.signal.aborted && !session.signal?.aborted) {
          t.checks.notEvaluated++;
          run.journal.add('check', `✗ not evaluated: ${session.redactor.text(String((e as Error)?.message ?? e)).slice(0, 300)}`);
        }
        throw e;
      }
    }
    default: throw new ScriptError(`${op} is not available`);
  }
}

/**
 * A script's check as an ordinary assertion step of the runner, on the script's own locator (a pw= target): exact
 * matchers as whole-text patterns, partial ones as given, negation as the opposite step (which observes the element
 * first), absence only where it is what the matcher asks (toBeHidden, not.toBeVisible, toHaveCount(0)).
 */
async function expectStep(session: Session, run: Run, a: Record<string, any>, step: (s: { do: string; target?: string; value?: string; timeout?: number; exact?: boolean }, what: string, check?: boolean) => Promise<null>, built: (c: unknown) => { loc: any; code: string }): Promise<null> {
  const page = session.page!;
  const kind = String(a.kind); const not = !!a.not; const want = a.value;
  // a floor as well as a ceiling: a check is not made to time out before it can read anything
  const timeout = Math.min(Math.max(Number(a.timeout) > 0 ? Number(a.timeout) : CHECK_MS, CHECK_MIN_MS), CHECK_MAX_MS);
  const chain = a.chain as Part[] | undefined;
  const code = chain ? built(chain).code : 'page';
  const what = `expect(${code})${not ? '.not' : ''}.${kind}(${want === undefined ? '' : isReArg(want) ? reSource(want) : q(want)})`;
  const str = (v: unknown, name: string) => {
    if (typeof v !== 'string' && !isReArg(v)) throw new ScriptError(`${what}: ${name} takes a string or a /regex/`);
    // a pattern is bounded like a locator's (its cost runs on the server)
    if (isReArg(v) && v.__re.length > RE_MAX) throw new ScriptError(`${what}: a /regex/ longer than ${RE_MAX} characters`);
    return v;
  };
  const target = chain ? chainTarget(chain) : undefined;
  const needEl = () => { if (!target) throw new ScriptError(`${what}: needs a locator`); return target; };
  /** the opposite of a pattern, as one pattern for the whole value: no position after the start where R matches */
  const negate = (pattern: string) => { const m = /^\/(.+)\/([a-z]*)$/s.exec(pattern)!; return `/(?<![\\s\\S])(?![\\s\\S]*?(?:${m[1]}))[\\s\\S]*/${m[2]}`; };
  switch (kind) {
    case 'toHaveURL': case 'toHaveTitle': {
      if (chain) throw new ScriptError(`${what}: takes the page (expect(page))`);
      const v = str(want, kind);
      let pattern = isReArg(v) ? reSource(v) : kind === 'toHaveURL' ? whole(new URL(v, page.url()).href) : whole(v);
      if (not) pattern = negate(pattern);
      return step({ do: kind === 'toHaveURL' ? 'expect_url' : 'expect_title', value: pattern, timeout }, what, true);
    }
    case 'toHaveText': case 'toContainText': {
      const v = str(want, kind);
      // a pattern without the m flag is matched against the whole text, as Playwright does: its ^ and $ become the ends of
      // the text (left as they are, the runner would read them as the ends of any line)
      const value = isReArg(v) ? wholeAnchors(v) : kind === 'toHaveText' ? wholeText(v) : v;
      if (!isReArg(v) && kind === 'toContainText' && !v.trim()) throw new ScriptError(`${what}: an empty text is in every element; check toHaveText("") or count()`);
      return step({ do: not ? 'expect_no_text' : 'expect_text', target: needEl(), value, timeout }, what, true);
    }
    case 'toHaveValue': {
      const v = str(want, kind);
      const templated = typeof v === 'string' && /\{\{\w+\}\}/.test(v);
      // a {{variable}} is compared whole and for equality only: alone, never inside a text or a pattern
      if (templated && !/^\{\{\w+\}\}$/.test(v as string)) throw new ScriptError(`${what}: a {{variable}} is compared for equality only, on its own (not inside a text or a pattern)`);
      if (templated && not) throw new ScriptError(`${what}: a {{variable}} is compared for equality only`);
      if (templated) return step({ do: 'expect_value', target: needEl(), value: v as string, timeout, exact: true }, what, true);
      let value = isReArg(v) ? reSource(v) : v === '' ? '' : whole(v);
      if (not) value = negate(value === '' ? '/(?<![\\s\\S])(?![\\s\\S])/' : value);
      return step({ do: 'expect_value', target: needEl(), value, timeout, ...(!isReArg(v) && !not ? { exact: true } : {}) }, what, true);
    }
    case 'toBeChecked': {
      // only a checkbox, a radio button or a switch is checked or not: anything else fails, whatever it says
      const t = needEl();
      const { loc } = built(chain);
      const n: number = await pageAsk(page, () => loc.count());
      if (n > 1) throw new ScriptError(`strict mode: ${code} matches ${n} elements; use .first(), .nth(i) or a narrower locator`);
      if (n === 1 && !(await pageAsk(page, () => loc.evaluate((e: Element) => (e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio')) || /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(e.getAttribute('role') || '')).catch(() => false)))) {
        throw new ScriptError(`${what}: ${code} is not a checkbox, a radio button or a switch`);
      }
      return step({ do: 'expect_value', target: t, value: not ? 'unchecked' : 'checked', timeout }, what, true);
    }
    case 'toBeEnabled': case 'toBeDisabled': {
      const enabled = (kind === 'toBeEnabled') !== not;
      return step({ do: enabled ? 'expect_enabled' : 'expect_disabled', target: needEl(), timeout }, what, true);
    }
    case 'toBeVisible': case 'toBeHidden': {
      const visible = (kind === 'toBeVisible') !== not;
      const t = needEl();
      // strict as Playwright: several matches are no answer for one element
      const n: number = await pageAsk(page, () => built(chain).loc.count());
      if (n > 1) throw new ScriptError(`strict mode: ${code} matches ${n} elements; use .first(), .nth(i), toHaveCount() or a narrower locator`);
      return step({ do: visible ? 'expect_visible' : 'expect_hidden', target: t, timeout }, what, true);
    }
    case 'toHaveCount': {
      if (not) throw new ScriptError(`${what}: not.toHaveCount is not available; check toHaveCount(n) or compare count()`);
      const n = Number(want);
      if (!Number.isInteger(n) || n < 0) throw new ScriptError(`${what}: takes a whole number`);
      return step({ do: 'expect_count', target: needEl(), value: String(n), timeout }, what, true);
    }
    default: throw new ScriptError(`expect(…).${kind} is not available`);
  }
}

/**
 * The sandbox side (runs in the isolated page): a Playwright-like page, locators that only describe what to find, an
 * expect, log and qa.checkpoint. Every call goes to the bridge (window.__fqCall).
 */
function sandboxMain(code: string): Promise<{ ok: boolean; value?: string; error?: string; logs: string[]; pending?: number }> {
  const raw = (window as any).__fqCall as (op: string, a: unknown) => Promise<any>;
  try { delete (window as any).__fqCall; } catch { /* kept */ }
  try { Object.defineProperty(window, '__fqCall', { value: undefined, writable: false, configurable: false }); } catch { /* already gone */ }
  // the calls the script has not seen settle: at its end, those are the operations it did not wait for
  let outstanding = 0;
  const call = (op: string, a: unknown) => {
    let size = 0; try { size = JSON.stringify(a ?? {}).length; } catch { return Promise.reject(new Error('an operation that is not plain data')); }
    if (size > 64_000) return Promise.reject(new Error('an operation over 64,000 bytes is not taken'));
    outstanding++; return raw(op, a).finally(() => { outstanding--; });
  };
  const enc = (x: unknown): unknown => (x instanceof RegExp ? { __re: x.source, flags: x.flags } : x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, enc(v)])) : x);
  class Loc {
    constructor(readonly chain: Array<{ m: string; a: unknown[] }>) {}
    private more(m: string, a: unknown[]) { return new Loc([...this.chain, { m, a: a.map(enc) }]); }
    locator(s: string) { return this.more('locator', [s]); }
    getByRole(r: string, o?: object) { return this.more('getByRole', o ? [r, o] : [r]); }
    getByText(s: unknown, o?: object) { return this.more('getByText', o ? [s, o] : [s]); }
    getByLabel(s: unknown, o?: object) { return this.more('getByLabel', o ? [s, o] : [s]); }
    getByPlaceholder(s: unknown, o?: object) { return this.more('getByPlaceholder', o ? [s, o] : [s]); }
    getByTestId(s: unknown) { return this.more('getByTestId', [s]); }
    getByTitle(s: unknown, o?: object) { return this.more('getByTitle', o ? [s, o] : [s]); }
    getByAltText(s: unknown, o?: object) { return this.more('getByAltText', o ? [s, o] : [s]); }
    nth(i: number) { return this.more('nth', [i]); }
    first() { return this.more('first', []); }
    last() { return this.more('last', []); }
    filter(o: object) { return this.more('filter', [o]); }
    private doIt(kind: string, value?: unknown) { return call('act', { kind, chain: this.chain, value: enc(value) }); }
    click() { return this.doIt('click'); } dblclick() { return this.doIt('dblclick'); } hover() { return this.doIt('hover'); }
    check() { return this.doIt('check'); } uncheck() { return this.doIt('uncheck'); }
    fill(v: string) { return this.doIt('fill', v); } pressSequentially(v: string) { return this.doIt('type', v); } type(v: string) { return this.doIt('type', v); }
    press(k: string) { return this.doIt('press', k); } selectOption(v: unknown) { return this.doIt('select', v); }
    setChecked(v: boolean) { return this.doIt(v ? 'check' : 'uncheck'); }
    private read(what: string, extra: object = {}) { return call('read', { what, chain: this.chain, ...extra }); }
    innerText() { return this.read('innerText'); } textContent() { return this.read('textContent'); } inputValue() { return this.read('inputValue'); }
    getAttribute(name: string) { return this.read('getAttribute', { name }); } count() { return this.read('count'); }
    allInnerTexts() { return this.read('allInnerTexts'); } allTextContents() { return this.read('allTextContents'); }
    isVisible() { return this.read('isVisible'); } isEnabled() { return this.read('isEnabled'); } isChecked() { return this.read('isChecked'); }
    async all() { const n = await this.count(); return Array.from({ length: n }, (_, i) => this.nth(i)); }
    evaluate() { return Promise.reject(new Error('evaluate is not available: read with innerText, allInnerTexts, inputValue, getAttribute or count')); }
  }
  const root = new Loc([]);
  const page = {
    goto: (url: string) => call('goto', { url }), reload: () => call('reload', {}), goBack: () => call('back', {}),
    url: () => call('url', {}), title: () => call('title', {}),
    waitForTimeout: (ms: number) => call('wait', { ms }), waitForLoadState: (state?: string, o?: { timeout?: number }) => call('load', { state, timeout: o?.timeout }),
    keyboard: { press: (key: string) => call('key', { key }) },
    locator: (s: string) => root.locator(s), getByRole: (r: string, o?: object) => root.getByRole(r, o), getByText: (s: unknown, o?: object) => root.getByText(s, o),
    getByLabel: (s: unknown, o?: object) => root.getByLabel(s, o), getByPlaceholder: (s: unknown, o?: object) => root.getByPlaceholder(s, o),
    getByTestId: (s: unknown) => root.getByTestId(s), getByTitle: (s: unknown, o?: object) => root.getByTitle(s, o), getByAltText: (s: unknown, o?: object) => root.getByAltText(s, o),
    evaluate: () => Promise.reject(new Error('page.evaluate is not available: the script reads the page through locators (innerText, allInnerTexts, inputValue, getAttribute, count)')),
    request: { get: () => Promise.reject(new Error('page.request is not available: go to the page (page.goto) and read it')) },
  };
  const expect = (target: unknown, o?: { timeout?: number }) => {
    const chain = target instanceof Loc ? target.chain : undefined;
    if (target !== page && !chain) throw new Error('expect takes a locator or the page');
    const make = (not: boolean) => {
      // the timeout as Playwright takes it: expect(x, {timeout}) or toHaveText(v, {timeout}); toBeVisible({timeout})
      const m = (kind: string) => (value?: unknown, mo?: { timeout?: number }) => {
        const opts = (value && typeof value === 'object' && !(value instanceof RegExp) && !Array.isArray(value) && 'timeout' in (value as object) && mo === undefined) ? value as { timeout?: number } : mo;
        const v = opts === value ? undefined : value;
        if (Array.isArray(v)) return Promise.reject(new Error(`expect(…).${kind} with a list is not available: check each element (nth(i)) or allInnerTexts()`));
        return call('expect', { kind, chain, value: enc(v), not, timeout: opts?.timeout ?? o?.timeout });
      };
      return { toHaveText: m('toHaveText'), toContainText: m('toContainText'), toHaveValue: m('toHaveValue'), toHaveCount: m('toHaveCount'), toBeVisible: m('toBeVisible'),
        toBeHidden: m('toBeHidden'), toBeChecked: m('toBeChecked'), toBeEnabled: m('toBeEnabled'), toBeDisabled: m('toBeDisabled'), toHaveURL: m('toHaveURL'), toHaveTitle: m('toHaveTitle') };
    };
    return Object.assign(make(false), { not: make(true) });
  };
  const qa = {
    checkpoint: (label?: unknown, data?: unknown) => call('checkpoint', { label: label === undefined ? '' : String(label), data: enc(data) }),
    // with several windows open: the page is the named window from here on (its number, or part of its address or title)
    window: (target?: unknown, opts?: { close?: unknown }) => call('window', { target: target === undefined ? '' : String(target), ...(opts?.close ? { close: true } : {}) }),
    // the person's answer (a string), or null when they declined; a client that cannot ask pauses the run instead
    ask: (question?: unknown, opts?: { choices?: unknown }) => call('ask', { question: question === undefined ? '' : String(question), ...(Array.isArray(opts?.choices) ? { choices: opts!.choices.map((c) => String(c)) } : {}) }),
  };
  const logs: string[] = [];
  const log = (...x: unknown[]) => { if (logs.length < 200) logs.push(x.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ')); };
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...a: string[]) => (...x: unknown[]) => Promise<unknown>;
  let fn: (...x: unknown[]) => Promise<unknown>;
  try { fn = new AsyncFunction('page', 'expect', 'log', 'console', 'qa', code); } catch (e) { return Promise.resolve({ ok: false, error: `the script does not parse: ${(e as Error).message}`, logs }); }
  return fn(page, expect, log, { log, info: log, warn: log, error: log }, qa).then(
    (v) => { let s: string | undefined; try { s = v === undefined ? undefined : JSON.stringify(v); } catch { s = JSON.stringify(String(v)); } return { ok: true, value: s, logs, pending: outstanding }; },
    (e) => ({ ok: false, error: String((e as Error)?.message ?? e), logs, pending: outstanding }),
  );
}

/** A short name of an operation, for the journal and for what a script did not wait for. */
const describe = (op: string, a: Record<string, any>) => {
  const chain = Array.isArray(a.chain) ? a.chain.map((p: Part) => `.${p.m}(${(p.a ?? []).map((x) => (isReArg(x) ? reSource(x) : q(x))).join(', ')})`).join('') : '';
  return op === 'act' ? `${a.kind} page${chain}` : op === 'read' ? `${a.what} page${chain}` : op === 'expect' ? `expect(${chain ? 'page' + chain : 'page'}).${a.not ? 'not.' : ''}${a.kind}` : op;
};

/** The bridge's gate: a well-formed, bounded operation, or a refusal before anything is queued. */
function admit(run: Run, op: unknown, a: unknown): { op: string; a: Record<string, any> } {
  if (run.sealed) throw new ScriptError(run.evalDone ? 'the script had already ended: an operation it did not wait for is not run' : 'the script was stopped');
  if (typeof op !== 'string' || !OPS.has(op)) throw new ScriptError(`${String(op)} is not available`);
  if (a !== undefined && (a === null || typeof a !== 'object' || Array.isArray(a))) throw new ScriptError('an operation that is not an object');
  const s = jsonOf(a ?? {});
  if (s === undefined || s.length > PAYLOAD_MAX) throw new ScriptError(`an operation over ${PAYLOAD_MAX.toLocaleString('en')} bytes is not taken`);
  const o = (a ?? {}) as Record<string, any>;
  if (typeof o.value === 'string' && o.value.length > VALUE_MAX) throw new ScriptError(`a value over ${VALUE_MAX.toLocaleString('en')} characters is not typed`);
  if (op === 'checkpoint' && (jsonOf(o.data)?.length ?? 0) > DATA_MAX) throw new ScriptError(`checkpoint data over ${DATA_MAX.toLocaleString('en')} bytes`);
  if (op === 'ask') {
    if (typeof o.question !== 'string' || (o.choices !== undefined && (!Array.isArray(o.choices) || o.choices.some((c: unknown) => typeof c !== 'string')))) throw new ScriptError('qa.ask(question, {choices}) takes a text and a list of texts');
    const why = refuseQuestion({ message: o.question, ...(o.choices ? { choices: o.choices } : {}) });
    if (why) throw new ScriptError(`qa.ask: ${why}`);
  }
  if (run.pending >= PENDING_MAX) throw new ScriptError(`more than ${PENDING_MAX} operations waiting at once: await them (or Promise.all fewer)`);
  return { op, a: o };
}

/** The operations of a run, one at a time: a Promise.all is carried out in order, a pause lands between two operations. */
function bridge(session: Session, run: Run) {
  return (src: { frame?: unknown } | undefined, rawOp: unknown, rawA: unknown) => {
    // only the sandbox page's own frame speaks to the bridge: a frame the script makes has the binding too, and would
    // otherwise pass by the checks the page side makes before a call (FQA-199)
    if (run.page && src?.frame && src.frame !== run.page.mainFrame()) return Promise.reject(new Error('the bridge answers the script\'s own page only'));
    let job: { op: string; a: Record<string, any> }; let what: string;
    try { job = admit(run, rawOp, rawA); what = describe(job.op, job.a); } catch (e) { return Promise.reject(new Error(session.redactor.text(String((e as Error)?.message ?? e)))); }
    run.pending++;
    const p = run.queue.then(async () => {
      run.pending--;
      if (run.sealed || run.ctl.signal.aborted) {
        if (run.evalDone) { run.unawaited.refused++; run.unawaited.what.push(what); }
        throw new ScriptError(run.evalDone ? 'the script had already ended: an operation it did not wait for is not run' : 'the script was stopped');
      }
      // a pause asked for (or the segment's time) lands here, before the operation, never inside one
      if (run.pauseWanted && job.op !== 'checkpoint' && job.op !== 'ask') await reachCheckpoint(run, run.pauseWanted, undefined, run.pauseWanted);
      if (job.op === 'checkpoint') return reachCheckpoint(run, String(job.a.label ?? '').slice(0, 200), job.a.data);
      if (job.op === 'ask' && [job.a.question, ...job.a.choices ?? []].some(c => session.redactor.text(c) !== c)) throw new ScriptError('A sensitive question or choice is not asked');
      if (job.op === 'ask') session.omissions.questions++;
      if (job.op === 'ask') return reachCheckpoint(run, '', undefined, undefined, { message: session.redactor.text(job.a.question), ...(job.a.choices ? { choices: job.a.choices.map((c: string) => session.redactor.text(c)) } : {}) });
      if (++run.segOps > SEGMENT_OPS) throw new ScriptError(`more than ${SEGMENT_OPS} operations in one segment: pause with qa.checkpoint() or split the script`);
      run.inflightWhat = what;
      const done = operate(session, run, job.op, job.a, run.hooks);
      run.inflight = done;
      try { return await done; }
      finally { run.inflight = undefined; if (run.evalDone) { run.unawaited.ran++; run.unawaited.what.push(what); } }
    });
    run.queue = p.catch(() => undefined);
    return p.catch((e) => {
      if (!run.evalDone) run.tally.caught++; // a failed operation; if the script still ends well, it caught it
      // redacted before it crosses: an error message is something the script can return
      throw new Error(session.redactor.text(e instanceof ScriptError ? e.message : `fastqa: ${pwFirstLine(e)}`));
    });
  };
}

/** The run stops between two operations; the queue waits here until it is resumed (the value goes back to the script) or ended. */
function reachCheckpoint(run: Run, label: string, data: unknown, reason?: string, ask?: Question): Promise<unknown> {
  run.pauseWanted = undefined;
  const id = `C-${++run.cpSeq}`;
  const d = data === undefined ? undefined : run.session.redactor.text(jsonOf(data) ?? 'null');
  run.journal.add('checkpoint', `paused at ${id}${label ? ` ${q(label)}` : ''}${ask ? ` asking ${q(ask.message.slice(0, 200))}` : ''}${reason ? ` (${reason})` : ''}${d ? `: ${d.slice(0, 200)}` : ''}`);
  return new Promise((resolve, reject) => {
    run.cp = { id, label, ...(d ? { data: d } : {}), ...(ask ? { ask } : {}), resolve, reject };
    if (reason) (run.cp as Checkpoint & { reason?: string }).reason = reason;
    run.state = 'paused';
    run.wake?.();
  });
}

/** Ends a run's sandbox: no operation is taken any more, the one in flight settles (bounded), the context closes (bounded). */
async function stop(session: Session, run: Run): Promise<boolean> {
  run.sealed = true;
  let settled = true;
  if (run.inflight) {
    settled = await bounded(run.inflight, DRAIN_MS);
    // the lane waits for it before its next call (index.ts): it never runs into a later call
    if (!settled) session.unsettled = run.inflight.then(() => undefined, () => undefined);
  }
  await bounded(run.queue, settled ? 1_000 : 0);
  if (run.ctx) {
    await bounded(run.ctx.close(), CLOSE_MS);
    releaseCompute(run.ctx);
  }
  run.page = undefined;
  run.ctx = undefined;
  return settled;
}

function release(session: Session, run: Run, state: RunState) {
  run.state = state;
  if (run.lease) { clearTimeout(run.lease); run.lease = undefined; }
  const reg = registry(session);
  if (reg.live === run) reg.live = undefined;
  // keep the newest runs' journals
  while (reg.runs.size > RUNS_KEPT) { const oldest = [...reg.runs.values()].find((r) => TERMINAL.has(r.state)); if (!oldest) break; reg.runs.delete(oldest.id); }
}

/** One segment: from start or resume until the script pauses, ends, is stopped or runs out of its segment time. */
async function segment(session: Session, run: Run, from: number): Promise<ScriptResult> {
  const t0 = Date.now(); const requestsBefore = session.obs?.stats.requests ?? 0;
  run.tally = newTally(); run.segOps = 0; run.state = 'running';
  const callSignal = session.signal;
  session.signal = anySignal(callSignal, run.ctl.signal);
  const onCallAbort = () => run.ctl.abort();
  callSignal?.addEventListener('abort', onCallAbort, { once: true });
  const notes: string[] = [];
  let runaway = false; let grace: NodeJS.Timeout | undefined;
  const woken = new Promise<void>((r) => { run.wake = r; });
  if (run.evalDone || run.ctl.signal.aborted) run.wake?.();
  const onAbort = () => run.wake?.();
  run.ctl.signal.addEventListener('abort', onAbort, { once: true });
  // the segment's time: then a pause at the next operation; a script that does not reach one in time is stopped
  const deadline = setTimeout(() => {
    run.pauseWanted ??= `${Math.round(SEGMENT_MS / 1000)} s segment time: resume to go on`;
    const arm = () => { grace = setTimeout(() => { if (run.state === 'running' && !run.evalDone) { if (run.inflight) { void run.inflight.finally(arm); return; } runaway = true; run.ctl.abort(); } }, BOUNDARY_GRACE_MS); };
    arm();
  }, SEGMENT_MS);
  try {
    await woken;
  } finally {
    clearTimeout(deadline); if (grace) clearTimeout(grace);
    run.ctl.signal.removeEventListener('abort', onAbort);
    callSignal?.removeEventListener('abort', onCallAbort);
    run.wake = undefined;
  }
  const t = run.tally;
  const T = run.total;
  T.actions += t.actions; T.reads += t.reads; T.caught += t.caught; T.segments++;
  T.checks.passed += t.checks.passed; T.checks.failed += t.checks.failed; T.checks.notEvaluated += t.checks.notEvaluated;
  const total: RunTotal = { ...T, checks: { ...T.checks } };
  const base = { run: run.id, ms: Date.now() - t0, actions: t.actions, reads: t.reads, checks: t.checks, total, ...(run.planItem !== undefined ? { planItem: run.planItem } : {}), batches: t.batches, requestsBefore, ...(t.failedLine ? { failedLine: t.failedLine } : {}), ...(t.leads.length ? { leads: t.leads.slice(0, 10) } : {}) };
  // a failed operation the script caught, in any segment of the run: said when it ends well
  if (T.caught && run.evalDone?.ok) notes.push(`${T.caught} failed operation${T.caught === 1 ? '' : 's'} the script caught and went on from${T.segments > 1 ? ' (over the whole run)' : ''}`);
  // paused: the call answers, the run keeps its sandbox and lane for its lease
  // (the state is changed by the bridge while this call waited)
  if ((run.state as RunState) === 'paused' && !run.ctl.signal.aborted && run.cp) {
    session.signal = callSignal;
    run.lease = setTimeout(() => { void cancel(session, run, 'expired'); }, LEASE_MS);
    run.lease.unref?.();
    const cp = run.cp as Checkpoint & { reason?: string };
    return { ...base, state: 'paused', ok: true, checkpoint: { id: cp.id, label: cp.label, ...(cp.data ? { data: cp.data } : {}), ...(cp.reason ? { reason: cp.reason } : {}), ...(cp.ask ? { ask: cp.ask } : {}) }, logs: [], notes, journal: { from, to: run.journal.latest } };
  }
  // ended or stopped: no operation runs after this answer
  const cancelled = run.ctl.signal.aborted && !runaway && !run.evalDone;
  const pendingAtEnd = run.pending + (run.inflight ? 1 : 0);
  const settled = await stop(session, run);
  session.signal = callSignal;
  // the operations the script did not wait for: the sandbox counts its calls that had not settled when it ended
  const notAwaited = Math.max(run.evalDone?.pending ?? 0, pendingAtEnd);
  if (notAwaited || run.unawaited.ran) {
    const ran = run.unawaited.ran; const refused = Math.max(0, notAwaited - ran);
    if (ran) notes.push(`${ran} operation${ran === 1 ? '' : 's'} the script did not wait for ran to its end before this answer: ${run.unawaited.what.slice(0, 3).join(', ')}`);
    if (refused) notes.push(`${refused} operation${refused === 1 ? '' : 's'} the script did not wait for did not run (the script had ended)`);
  }
  if (!settled) notes.push(`an operation (${run.inflightWhat}) was still running when the script stopped: the lane finishes it before its next call`);
  const r = run.evalDone;
  const logs = r?.logs.join('\n') ?? '';
  const logPart = logs ? [logs.length > LOG_BYTES ? logs.slice(0, LOG_BYTES) + '…' : logs] : [];
  for (const l of r?.logs.slice(0, 20) ?? []) run.journal.add('log', l);
  if (runaway) {
    release(session, run, 'failed');
    run.journal.add('run', `stopped: no operation within ${BOUNDARY_GRACE_MS / 1000} s after the segment time (a loop without page operations?)`);
    return { ...base, state: 'failed', ok: false, error: `the script ran ${Math.round(SEGMENT_MS / 1000)} s and then did no page operation for ${BOUNDARY_GRACE_MS / 1000} s, so it was stopped (a loop without page operations?)`, logs: logPart, notes, journal: { from, to: run.journal.latest }, ...(settled ? {} : { unsettled: true }) };
  }
  if (cancelled || !r) {
    release(session, run, 'cancelled');
    run.journal.add('run', 'cancelled');
    return { ...base, state: 'cancelled', ok: false, cancelled: true, error: 'cancelled', logs: logPart, notes, journal: { from, to: run.journal.latest }, ...(settled ? {} : { unsettled: true }) };
  }
  const state: RunState = r.ok ? 'completed' : 'failed';
  release(session, run, state);
  run.journal.add('run', r.ok ? 'completed' : `failed: ${r.error ?? ''}`);
  const out: ScriptResult = { ...base, state, ok: r.ok, ...(r.value !== undefined ? { returned: r.value } : {}), ...(r.error ? { error: r.error } : {}), logs: logPart, notes, journal: { from, to: run.journal.latest }, ...(settled ? {} : { unsettled: true }) };
  if (out.returned && out.returned.length > RETURN_BYTES) out.returned = out.returned.slice(0, RETURN_BYTES) + `… (cut: the script returned ${out.returned.length} characters, ${RETURN_BYTES} are shown)`;
  return out;
}

/** Starts a script as a new run of the lane and gives its first segment. */
export async function runScript(session: Session, code: string, o: RunHooks & { planItem?: number }): Promise<ScriptResult> {
  session.inputGen++; // a script acts on the page: a visual frame captured before it is not acted on after it
  if (!session.browser) throw new ScriptError('no browser');
  const reg = registry(session);
  if (reg.live) throw new ScriptError(`run ${reg.live.id} is ${reg.live.state}: resume or cancel it first`);
  const run = new Run(`R-${++runSeq}`, session);
  run.hooks = { scope: o.scope, onRecorded: o.onRecorded, onChecked: o.onChecked, afterCheck: o.afterCheck };
  run.planItem = o.planItem; run.gen = session.obs?.sessionId;
  reg.runs.set(run.id, run); reg.live = run;
  run.findingsSeen = session.obs?.quality.findings.length ?? 0;
  run.journal.add('run', `started (${code.length} characters of script)`);
  // the page's leads before the script, bounded: a page that does not answer does not hold the script up
  run.tally.leads.push(...await Promise.race([pageLeads(session.page, session.leadsSaid, undefined, { entries: session.justSaved }), sleep(3_000).then(() => [] as string[])]));
  try {
    // no service workers, and no downloads: a blob the script makes is never written to disk
    const ctx = await computeContext(session.browser, session.signal);
    run.ctx = ctx;
    if (run.ctl.signal.aborted || session.signal?.aborted || run.sealed) throw new ScriptError('cancelled');
    await ctx.addInitScript(hardenInPage);
    await ctx.route('**/*', (r) => r.abort());
    await ctx.exposeBinding('__fqCall', bridge(session, run));
    const page = await ctx.newPage();
    run.page = page;
    void page.evaluate(sandboxMain, code).then(
      (r) => { run.evalDone = r; run.wake?.(); },
      (e) => { run.evalDone = { ok: false, error: run.ctl.signal.aborted ? 'cancelled' : `the script stopped: ${pwFirstLine(e)}`, logs: [] }; run.wake?.(); },
    );
  } catch (e) {
    await stop(session, run);
    release(session, run, 'failed');
    throw new ScriptError(`the script's sandbox did not start: ${pwFirstLine(e)}`);
  }
  return segment(session, run, 1);
}

/** Resumes a paused run at its checkpoint: `value` is what qa.checkpoint returns. A repeated command id gives the same answer, nothing runs again. */
export async function resumeRun(session: Session, id: string, o: RunHooks & { checkpoint?: string; value?: unknown; command?: string; session?: string; planItem?: number }): Promise<ScriptResult | string> {
  session.inputGen++; // the script goes on: a visual frame captured while it was paused no longer shows the page as it is
  const reg = registry(session);
  const run = reg.runs.get(id);
  const away = notHere(session, id, o.session, run);
  if (away) return away;
  if (!run) return `There is no run ${q(id)} in this lane${reg.live ? ` (the live one is ${reg.live.id})` : ''}. Nothing ran.`;
  const v = jsonOf(o.value ?? null);
  // a command id names one resume: sent again with the same intent it gives that answer and runs nothing; with another
  // checkpoint or value it is refused, never answered with what an earlier, different request did
  const seen = o.command ? run.commands.get(o.command) : undefined;
  if (seen) {
    // what a repeat leaves out is what the command said; only a checkpoint or value it gives can differ
    if ((o.checkpoint && o.checkpoint !== seen.cp) || (o.value !== undefined && v !== seen.value)) return `Command ${q(o.command)} already resumed run ${run.id} at ${seen.cp} with another ${o.checkpoint && o.checkpoint !== seen.cp ? 'checkpoint' : 'value'}: one command id is one resume. Nothing ran.`;
    return { ...seen.result, duplicate: true };
  }
  if (run.state !== 'paused' || !run.cp) return `Run ${run.id} is ${run.state}: only a paused run resumes. Nothing ran.`;
  if (o.checkpoint && o.checkpoint !== run.cp.id) return `Run ${run.id} waits at ${run.cp.id}, not ${o.checkpoint}. Nothing ran.`;
  if (run.cp.ask && o.value !== null && (typeof o.value !== 'string' || o.value.length > 2000 || (run.cp.ask.choices?.length && !run.cp.ask.choices.includes(o.value)))) return 'Invalid answer to the current question. Nothing ran.';
  if (run.cp.ask && run.cpSeq > 1 && !o.checkpoint) return 'Name the checkpoint for this question. Nothing ran.';
  if (v === undefined || v.length > DATA_MAX) return `The value to resume with is not JSON of at most ${DATA_MAX.toLocaleString('en')} bytes. Nothing ran.`;
  run.hooks = { ...run.hooks, onChecked: o.onChecked, afterCheck: o.afterCheck };
  if (o.planItem !== undefined) run.planItem = o.planItem;
  if (run.lease) { clearTimeout(run.lease); run.lease = undefined; }
  const cp = run.cp; run.cp = undefined;
  run.journal.add('checkpoint', `resumed at ${cp.id}${run.intervened ? ' after an intervention: locators are looked up again' : ''}`);
  run.intervened = false;
  const from = run.journal.latest;
  run.state = 'running';
  cp.resolve(o.value === undefined ? undefined : JSON.parse(v));
  const out = await segment(session, run, from);
  // a receipt, not the segment's batches: what a repeat of the command needs
  if (o.command) { run.commands.set(o.command, { cp: cp.id, value: v, result: { ...out, batches: [] } }); while (run.commands.size > 32) run.commands.delete(run.commands.keys().next().value!); }
  return out;
}

/** Asks a running run to pause at its next operation (never inside one). */
export function pauseRun(session: Session, id: string, gen?: string): string {
  const run = registry(session).runs.get(id);
  const away = notHere(session, id, gen, run);
  if (away) return away;
  if (!run) return `There is no run ${q(id)} in this lane.`;
  if (run.state !== 'running') return `Run ${run.id} is ${run.state}: nothing to pause.`;
  run.pauseWanted ??= 'pause asked for';
  return `Run ${run.id} pauses at its next operation (never inside one); the call that runs it answers PAUSED.`;
}

/** Ends a run: a paused one at once, a running one after the operation in flight has settled. Cancelling is not undoing. */
export async function cancel(session: Session, run: Run, why: 'cancelled' | 'expired' = 'cancelled'): Promise<string> {
  if (TERMINAL.has(run.state)) return `Run ${run.id} has ended (${run.state}): nothing to cancel.`;
  run.stopping ??= (async () => {
    if (run.state === 'paused' && run.cp) {
      const cp = run.cp; run.cp = undefined;
      run.ctl.abort();
      cp.reject(new Error(why === 'expired' ? 'the paused run expired' : 'the run was cancelled'));
      await stop(session, run);
      release(session, run, why);
      run.journal.add('run', why === 'expired' ? `expired: paused longer than ${LEASE_MS / 60_000} minutes` : 'cancelled while paused');
      return;
    }
    run.ctl.abort();
    // the call that runs the segment stops it and answers; this one waits for that
    for (let i = 0; i < (DRAIN_MS + CLOSE_MS) / 50 && !TERMINAL.has(run.state); i++) await sleep(50);
  })();
  await run.stopping;
  run.stopping = undefined;
  if (!TERMINAL.has(run.state)) return `Run ${run.id} was asked to stop, but its operation (${run.inflightWhat || 'the one in flight'}) has not ended yet: no further operation of it runs; the lane waits for this one before its next call.`;
  return `Run ${run.id} ${why === 'expired' ? 'expired' : 'cancelled'}: ${run.tally.actions} action${run.tally.actions === 1 ? '' : 's'} of its last segment ran; what ran may have changed data (cancelling does not undo it).`;
}

/** Cancels a run of the lane by id (act {run: {op: "cancel"}}). */
export async function cancelRun(session: Session, id: string, gen?: string, checkpoint?: string) {
  const run = registry(session).runs.get(id);
  const away = notHere(session, id, gen, run);
  if (away || !run || TERMINAL.has(run.state) || (checkpoint && run.cp?.id !== checkpoint)) {
    return { status: 'refused', message: away ?? (!run ? `There is no run ${q(id)} in this lane.` :
      TERMINAL.has(run.state) ? `Run ${id} has ended (${run.state}): nothing to cancel.` : 'Checkpoint changed. Nothing was cancelled.') };
  }
  const message = await cancel(session, run);
  return { status: run.state === 'cancelled' ? 'committed' : 'pending', message };
}

/** Ends the lane's live run when it waits for the person's answer (a task given up while it asked): nothing else is touched. */
export async function endAskingRun(session: Session): Promise<string | undefined> {
  const run = registry(session).live;
  return run && run.state === 'paused' && run.cp?.ask ? cancel(session, run) : undefined;
}

/** Ends the lane's live run, if any (open with fresh, close). */
export async function endLiveRun(session: Session): Promise<string | undefined> {
  const run = registry(session).live;
  return run ? cancel(session, run) : undefined;
}

/** An ordinary act ran while the run was paused: said in its journal, and on resume. */
export function noteIntervention(session: Session, text: string): void {
  const run = registry(session).live;
  if (!run || run.state !== 'paused') return;
  run.intervened = true;
  run.journal.add('intervention', text);
}

/** The journal of a run after a cursor, as text (evidence {view: "run"}). Reads no page. */
export function journalText(session: Session, id: string | undefined, after = 0, gen?: string): string {
  const reg = registry(session);
  const run = id ? reg.runs.get(id) : reg.live ?? [...reg.runs.values()].pop();
  const away = notHere(session, id ?? 'the latest', gen, run);
  if (away) return away;
  if (!run) return `No run ${id ? q(id) : ''} in this lane${reg.runs.size ? ` (runs: ${[...reg.runs.keys()].join(', ')})` : ''}.`.replace('  ', ' ');
  const j = run.journal.after(after);
  const st = run.state === 'paused' && run.cp ? `paused at ${run.cp.id}${run.cp.label ? ` ${q(run.cp.label)}` : ''}` : run.state;
  const last = j.events.length ? j.events[j.events.length - 1].seq : Math.max(after, run.journal.latest);
  const head = `run ${run.id} (${st}) · ${j.events.length ? `events ${j.events[0].seq}–${last}` : 'no new events'} of ${run.journal.latest}`;
  const gap = j.gap ? [`… events ${j.gap[0]}–${j.gap[1]} are no longer kept (a run keeps its last events)`] : [];
  const lines = j.events.map((e) => `${e.seq} +${(e.ms / 1000).toFixed(1)}s ${e.kind} ${e.text}`);
  const next = `next: evidence {view: "run", run: "${run.id}", after: ${last}}${j.more ? ' (more events follow)' : ''}`;
  return [head, ...gap, ...lines, next].join('\n');
}
