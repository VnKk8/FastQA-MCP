// Deterministic detection: pure rules over normalized observations plus policy. No model, no page-supplied code.
// Rules emit candidates. A candidate is a lead worth investigating, never a confirmed product defect.
import type { Association, Finding, Misread, Observation, RequestRecord, Severity } from '../observation/types.js';
import { sevRank } from '../observation/types.js';
import type { Config } from '../config.js';
import { endpointMatches, jsonPointer } from '../util/paths.js';
import { PAGE_ANSWER } from './explain.js';
import { deadClick, deadClickSent, deadSubmit, deadSubmitSeen, duplicates, keyedRetries, silentFailures, falseSuccess, falseFailure, stuckLoading, type ActionEffects, type Judging } from './effects.js';
import { oneLine } from '../util/text.js';
import { NO_SOURCE } from './explain.js';

export const RULES = [
  { id: 'NET-5XX', version: 1, description: 'First-party HTTP 5xx response' },
  { id: 'NET-FAIL', version: 1, description: 'First-party request failed at transport level (not an abort)' },
  { id: 'NET-4XX', version: 1, description: 'First-party HTTP 4xx response that no policy or assertion declared as expected' },
  { id: 'NET-UNPARSED', version: 1, description: 'A 2xx answer (first or third party) that the page read as JSON and could not parse: Response.json() failed, or an XMLHttpRequest with responseType "json" gave null for a body that was there' },
  { id: 'JS-EXCEPTION', version: 1, description: 'Uncaught exception in the page' },
  { id: 'CONSOLE-ERROR', version: 1, description: 'console.error from the page' },
  { id: 'BUSINESS-ERROR', version: 1, description: 'Configured response invariant violated (needs payload capture)' },
  { id: 'ENVELOPE-ERROR', version: 1, description: 'A 2xx JSON response whose common result envelope says it failed (success/ok/isSuccess false, error, errors, errorCode); needs payload capture' },
  { id: 'CONTRACT-STATUS', version: 1, description: 'Response status not documented in the configured OpenAPI contract' },
  { id: 'CONTRACT-MEDIA', version: 1, description: 'Response media type not documented in the configured OpenAPI contract' },
  { id: 'CONTRACT-SCHEMA', version: 1, description: 'Response body does not match the configured OpenAPI schema (needs payload capture)' },
  { id: 'PERF-SLOW', version: 1, description: 'Response slower than a configured threshold' },
  { id: 'PERF-BASELINE', version: 1, description: 'Response slower than the recorded baseline for this environment' },
  { id: 'PERF-CALLS', version: 1, description: 'Endpoint called more often than the configured limit' },
  { id: 'STATE-INVARIANT', version: 1, description: 'Configured UI state expectation not met after a matching response' },
  // version 2: a retry is recognised by the same submission identity (method, URL, body), no longer by the route alone
  { id: 'SILENT-FAILURE', version: 2, description: 'A first-party submission of an action failed and, until the batch ended, the page showed no message, dialog, new text, field change or new page' },
  // version 2: bodies are compared by a hash of all their bytes (never by length); idempotency keys mark safe retries
  { id: 'DUPLICATE-SUBMIT', version: 2, description: 'One action sent the same submission (method, URL and body) more than once' },
  // an idempotency key marks the client's intent, not the backend's behaviour: reported as a lead to verify (info)
  { id: 'KEYED-RETRY', version: 1, description: 'One action sent the same idempotency key more than once: possibly a safe retry, not verified that only one operation took effect' },
  { id: 'RAW-DOCUMENT', version: 1, description: 'An action on a page left the application for a raw data answer (JSON, XML, CSV, plain text) that the browser shows as text; or an address that was a page earlier in the session now shows such an answer' },
  { id: 'DEAD-CLICK', version: 1, description: 'A click on a button or link changed nothing while it was watched: no call to the site, navigation, DOM or form change, dialog, download or picker' },
  { id: 'DEAD-SUBMIT', version: 1, description: 'A click submitted a form that held values and nothing came of it: no request, no navigation, the text of the page unchanged, no field marked invalid, the form still there with its values' },
  { id: 'BROKEN-IMAGE', version: 1, description: 'A first-party image arrived but could not be shown (its request did not fail)' },
  { id: 'FALSE-SUCCESS', version: 1, description: 'A submission of the action failed, yet right after it the page showed a success message and no error' },
  { id: 'FALSE-FAILURE', version: 1, description: 'Every call of the action succeeded at HTTP level, yet right after it the page showed an error message (2xx is not proof of business success)' },
  { id: 'STUCK-LOADING', version: 1, description: 'A progress indicator that appeared with the action was still shown after all its calls had an outcome and a bounded extra wait' },
] as const;
export type RuleId = typeof RULES[number]['id'];
const ruleVersion = (id: string) => RULES.find((r) => r.id === id)?.version ?? 1;

/**
 * The failure a common result envelope declares at its top level, or undefined. Keys are matched without case, so the
 * .NET shape (IsSuccess, Errors, ErrorCode) counts as much as the JSON one. Only keys and literal flags are reported,
 * never an error text from the body.
 */
export function envelopeFailure(raw: unknown): { key: string; text: string } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) o[k.toLowerCase()] = v;
  for (const k of ['success', 'issuccess', 'succeeded', 'ok']) if (o[k] === false) return { key: k, text: `${k} = false` };
  const st = o['status'] ?? o['result'];
  if (typeof st === 'string' && /^(error|fail|failed|failure)$/i.test(st.trim())) return { key: 'status', text: `status "${st.trim().toLowerCase()}"` };
  const err = o['error'];
  if ((typeof err === 'string' && err.trim()) || (err && typeof err === 'object' && Object.keys(err as object).length)) return { key: 'error', text: 'an error' };
  const errs = o['errors'];
  if (Array.isArray(errs) && errs.length) return { key: 'errors', text: `${errs.length} error${errs.length > 1 ? 's' : ''}` };
  for (const k of ['errorcode', 'error_code']) {
    const c = o[k];
    if ((typeof c === 'number' && c !== 0) || (typeof c === 'string' && c.trim() && !/^(0|none|ok|success)$/i.test(c.trim()))) return { key: k, text: `${k} ${typeof c === 'number' ? c : JSON.stringify(c.trim().slice(0, 30))}` };
  }
  return undefined;
}

export interface ContractIssue { kind: 'status' | 'media' | 'schema'; message: string; expected: string; actual: string; signature: string }
export interface ContractOutcome { matched: boolean; issues: ContractIssue[]; notEvaluated?: string; needsBody?: boolean }
export interface ContractChecker {
  checkResponse(rec: RequestRecord): ContractOutcome;
  checkBody(rec: RequestRecord, json: unknown): ContractOutcome;
  wantsBody(rec: RequestRecord): boolean;
}
export interface PerfBaseline { limitFor(method: string, route: string): { limitMs: number; medianMs: number; samples: number } | undefined }

interface Draft {
  ruleId: RuleId; severity: Severity; title: string; actual: string; expected?: string;
  association: Association; signature: string; rec?: RequestRecord; ev?: Observation;
  confidence?: Finding['confidence'];
}
export interface EngineContext {
  scopeOf(batchId?: string): string | undefined;
  currentBatchId(): string | undefined;
  describeAction(a: Association): string;
  /** true once the result of that batch has been returned to the caller */
  isReported(batchId?: string): boolean;
}
export interface StateCheck { ruleId: string; rec: RequestRecord; expectText?: string; expectNoText?: string; withinMs: number; severity: Severity }
export interface PolicyOutcome { outcome: 'not_enforced' | 'passed' | 'failed' | 'provisional'; failing: Finding[]; reasons: string[] }

const confidenceOf = (a: Association): Finding['confidence'] => (a.confidence === 'direct' ? 'high' : a.confidence === 'inferred' ? 'medium' : 'low');
const normText = (s: string) => s.replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 140);

export class QualityEngine {
  findings: Finding[] = [];
  private byFp = new Map<string, Finding>();
  private n = 0;
  /**
   * rule or check id -> why it could not be evaluated (e.g. payload not captured). `notApplicable`: the check had nothing
   * to apply to (a route that no configured contract describes): kept for evidence, not a gap in coverage while the
   * contracts are whole and match something. `session`: a gap of the whole session (a contract that could not be
   * loaded, no baseline for the scope), said in every result, not only the one it was recorded in.
   */
  notEvaluated = new Map<string, { reason: string; count: number; notApplicable?: true; session?: true }>();
  /** not-evaluated id -> its count when a result last reported it (what a result says is about its own scope) */
  private skipShown = new Map<string, number>();
  /** applicable and not-applicable entries are bounded apart, so routes outside the contracts never crowd out real gaps */
  private applicableSkips = 0; private notApplicableSkips = 0;
  /** third-party failures (observer stats) a result already said */
  thirdPartyShown = 0;
  /** a clean QA line of this session has said what clean covers (said once, see summarize) */
  cleanExplained = false;
  /** which earlier candidates the previous quiet QA line of this session named as still open (see summarize) */
  earlierSaid?: string;
  /** calls that asked for JSON and got text/html (observer stats) a result already said */
  jsonGotHtmlShown = 0;
  /** applicable gaps not recorded because the bound was reached: counted and said, never silent */
  skipsDropped = 0; private skipsDroppedShown = 0;
  private findingsDroppedShown = 0;
  /** a configured contract could not be loaded: a route the others do not describe may be one it describes */
  contractsIncomplete = false;
  /** responses a contract operation matched: while none did, routes outside the contracts are said (a wrong basePath) */
  private contractMatched = 0;
  /** finding id -> open (unexplained) occurrences that were already shown inline */
  private surfaced = new Map<string, number>();
  /** findings already reported as expected (a negative test that failed as asserted): said once, never as a lead */
  private expectedShown = new Set<string>();
  private expectedMarks = new Set<string>();
  /** findings beyond the cap are counted, not stored: one finding per distinct endpoint or message must stay bounded */
  findingsDropped = 0;
  /**
   * Of those, the ones that would have been candidates at or above `failOnSeverity`: they cannot be listed, and a
   * strict policy still fails on them (see policy). Counted as they happen; a suppressed or expected one is not one.
   */
  severeDropped = 0; private severeDroppedShown = 0;
  private severeLost = new Set<string>();
  private calls = new Map<string, number>();
  stateChecks: StateCheck[] = [];
  contract?: ContractChecker;
  baseline?: PerfBaseline;
  enabled: boolean;

  constructor(private cfg: Config, private ctx: EngineContext) { this.enabled = cfg.mode !== 'off'; }

  // ---------------------------------------------------------------- detectors

  onRequestStart(rec: RequestRecord) {
    const limits = this.cfg.performance?.maxCalls;
    if (!this.enabled || !limits || !rec.firstParty || !rec.tracked) return;
    limits.forEach((l, i) => {
      if (!endpointMatches(l, rec.method, rec.path)) return;
      const per = l.per ?? 'action';
      // an ambiguous request still counts, under its first candidate action
      const scope = per === 'action' ? rec.association.actionId ?? rec.association.candidateActionIds?.[0] : rec.batchId;
      if (!scope) return;
      const key = `${i}|${scope}`;
      if (this.calls.size > 5000) this.calls.clear();
      const count = (this.calls.get(key) ?? 0) + 1; this.calls.set(key, count);
      if (count === l.max + 1) this.report({
        ruleId: 'PERF-CALLS', severity: 'low', rec, association: rec.association, signature: `${per}`,
        title: `${rec.method} ${l.path} called more than ${l.max}× in one ${per}`, actual: `${count} calls in ${scope}`, expected: `at most ${l.max} per ${per} (configured)`,
      });
    });
  }

  onResponse(rec: RequestRecord, ev?: Observation) {
    if (!this.enabled || !rec.firstParty || rec.status === undefined) return;
    const st = rec.status;
    if (/favicon/.test(rec.path)) return;
    if (st >= 500) {
      this.report({
        ruleId: 'NET-5XX', severity: rec.tracked ? 'high' : 'medium', rec, ev, association: rec.association, signature: String(st),
        title: `${rec.method} ${rec.path} returned ${st}`, actual: `HTTP ${st}`, expected: 'no server error',
      });
    } else if (st >= 400) {
      // 401/403 are routinely probed by apps (session checks), so they stay informational.
      const sev: Severity = st === 401 || st === 403 ? 'info' : 'low';
      // a page the browser went to is not a call with inputs: its lead speaks of the page and the link (see explain)
      const page = rec.navigation && rec.resourceType === 'document';
      this.report({
        ruleId: 'NET-4XX', severity: sev, rec, ev, association: rec.association, signature: String(st),
        title: `${rec.method} ${rec.path} returned ${st}`, actual: page ? `HTTP ${st}${PAGE_ANSWER}` : `HTTP ${st}`,
        expected: page ? 'the page exists, unless its address was a guess or this is a negative test' : 'no client error, unless this is a negative test',
      });
    }
    // a server error is already NET-5XX; reporting "500 is not documented" on top would only be noise
    if (this.contract && rec.tracked && rec.resourceType !== 'document' && st < 500) this.contractIssues(this.contract.checkResponse(rec), rec, ev);
    for (const r of this.cfg.stateRules) {
      if (!endpointMatches(r.after, rec.method, rec.path) || (r.after.status !== undefined ? r.after.status !== st : st >= 400)) continue;
      if (this.stateChecks.length < 20) this.stateChecks.push({ ruleId: r.id, rec, expectText: r.expectText, expectNoText: r.expectNoText, withinMs: r.withinMs ?? 2000, severity: r.severity ?? 'medium' });
    }
  }

  onFinished(rec: RequestRecord, ev?: Observation) {
    if (!this.enabled || !rec.firstParty || !rec.tracked || rec.endedMs === undefined) return;
    const ms = Math.round(rec.endedMs - rec.startedMs);
    const p = this.cfg.performance;
    const limit = p?.endpoints?.find((e) => endpointMatches(e, rec.method, rec.path))?.maxMs ?? p?.slowMs;
    if (limit !== undefined && ms > limit) {
      this.report({
        ruleId: 'PERF-SLOW', severity: 'low', rec, ev, association: rec.association, signature: 'slow',
        title: `${rec.method} ${rec.path} took ${ms}ms (limit ${limit}ms)`, actual: `${ms}ms`, expected: `at most ${limit}ms (configured)`,
      });
    }
    const base = this.baseline?.limitFor(rec.method, rec.route);
    if (base && ms > base.limitMs) {
      this.report({
        ruleId: 'PERF-BASELINE', severity: 'low', rec, ev, association: rec.association, signature: 'baseline',
        title: `${rec.method} ${rec.path} took ${ms}ms, baseline median ${Math.round(base.medianMs)}ms`,
        actual: `${ms}ms`, expected: `at most ${Math.round(base.limitMs)}ms (baseline of ${base.samples} samples)`,
      });
    }
  }

  onFailed(rec: RequestRecord, ev?: Observation) {
    // the agent's own goto that did not reach the site says so on its step: nothing was learned about the site
    if (!this.enabled || !rec.firstParty || rec.aborted || rec.unreached) return;
    const err = (rec.failure ?? 'failed').replace(/^net::/, '');
    this.report({
      ruleId: 'NET-FAIL', severity: rec.tracked ? 'medium' : 'low', rec, ev, association: rec.association, signature: err,
      title: `${rec.method} ${rec.path} failed: ${err}`, actual: `no response (${err})`, expected: 'a response',
    });
  }

  /**
   * A 2xx answer the page read as JSON and could not parse (see Observer.onUnparsed): the status said success, the page
   * got no data. The one rule that also judges a third-party call, at the lowest severity that is shown: the page asked
   * for that data itself, and a status of 200 hides the failure from every other rule. `first`: the call that was
   * redirected to this answer.
   */
  unparsed(rec: RequestRecord, how: Misread, ev: Observation, first?: RequestRecord) {
    if (!this.enabled || rec.status === undefined) return;
    const name = (r: RequestRecord) => `${r.firstParty ? '' : r.origin.replace(/^https?:\/\//, '')}${r.path}`;
    const type = (rec.contentType ?? 'no content type').slice(0, 60);
    const call = first ? `${first.method} ${name(first)} was redirected to ${name(rec)}, which answered` : `${rec.method} ${name(rec)} answered`;
    const what = how === 'failed' ? 'the page read it as JSON and could not parse it'
      : how === 'early' ? `the page read it as JSON and it ended before the JSON was complete (${rec.bytes} bytes)`
      : 'the page asked for JSON (XMLHttpRequest responseType "json") and got null';
    this.report({
      ruleId: 'NET-UNPARSED', severity: rec.firstParty ? 'medium' : 'low', rec, ev, association: rec.association, signature: how,
      title: `${call} ${rec.status} ${type}; ${what}`, actual: `HTTP ${rec.status} ${type}; ${what}`, expected: 'JSON the page can read, or a status that says the call failed',
    });
  }

  onPageError(ev: Observation) {
    if (!this.enabled) return;
    const msg = String(ev.data.message ?? '');
    const foreign = ev.data.foreign ? ` (in a script of another site: ${String(ev.data.foreign)})` : '';
    this.report({
      // one thrown in a script of another site (an ad, a tracker) is not the site's own code: a lead of low priority
      ruleId: 'JS-EXCEPTION', severity: ev.data.foreign ? 'low' : 'medium', ev, association: ev.action, signature: normText(msg),
      title: `Uncaught exception: ${msg.slice(0, 120)}${foreign}`, actual: msg.slice(0, 300), expected: 'no uncaught exception',
      confidence: ev.action.confidence === 'unattributed' ? 'medium' : 'high',
    });
  }

  onConsoleError(ev: Observation) {
    if (!this.enabled) return;
    const text = String(ev.data.text ?? '');
    if (/Failed to load resource/.test(text)) return; // the request itself is covered by NET-*
    this.report({
      ruleId: 'CONSOLE-ERROR', severity: 'low', ev, association: ev.action, signature: normText(text), confidence: 'low',
      title: `console.error: ${text.slice(0, 120)}`, actual: text.slice(0, 300), expected: 'no console errors',
    });
  }

  /** Rules over what one action did (see effects.ts). Called once per action, when its batch ends. */
  onAction(e: ActionEffects, j: Judging) {
    if (!this.enabled) return;
    const assoc: Association = { actionId: e.action.actionId, confidence: 'inferred', reason: 'observed while the action ran and settled' };
    const q = (s: string) => JSON.stringify(s.length > 60 ? s.slice(0, 59) + '…' : s);
    const fs = falseSuccess(e, j);
    if (fs) {
      const r = fs.rec;
      this.report({
        // high only when the message's classes said success; words alone are a weaker lead (medium, low confidence)
        ruleId: 'FALSE-SUCCESS', severity: fs.strong ? 'high' : 'medium', rec: r, association: r.association, signature: 'false-success', confidence: fs.strong ? 'medium' : 'low',
        title: `${e.action.label}: the page said ${q(fs.said)} but ${r.method} ${r.path} ${outcome(r)}`,
        actual: `success message ${q(fs.said)} after a failed submission`, expected: 'an error message when the submission fails',
      });
    }
    const ff = falseFailure(e, j);
    if (ff) {
      const r = ff.rec;
      this.report({
        ruleId: 'FALSE-FAILURE', severity: 'medium', rec: r, association: r.association, signature: 'false-failure', confidence: ff.strong ? 'medium' : 'low',
        title: `${e.action.label}: the page said ${q(ff.said)} although ${r.method} ${r.path} returned ${r.status}`,
        actual: `error message ${q(ff.said)}; every call of the action returned < 400`, expected: 'no error message when the operation succeeded (HTTP 2xx alone does not prove it did)',
      });
    }
    // A mixed outcome (some submissions of the action succeeded, some failed) is not stored as a finding of its own: each
    // failed part already is one (NET-*), with its own suppression and policy. It is said in that finding's explanation.
    const stuck = stuckLoading(e);
    if (stuck.length) {
      this.report({
        ruleId: 'STUCK-LOADING', severity: 'low', association: assoc, signature: e.action.label, confidence: 'medium',
        title: `${e.action.label}: a loading indicator was still shown after all its calls finished${(() => { const what = stuck.map((id) => e.last?.busyWhat?.[id] ?? e.probe?.busyWhat?.[id]).filter(Boolean).slice(0, 2).join(', '); return what ? `: ${what}` : ''; })()}`,
        actual: `${stuck.length} progress indicator(s) still visible ${e.watchedMs}ms after the action, after its calls had an outcome`, expected: 'the indicator goes away when the operation ends',
      });
    }
    for (const rec of silentFailures(e, j.sentAgain)) {
      const what = rec.status !== undefined && rec.status >= 400 ? `returned ${rec.status}` : `failed (${(rec.failure ?? 'failed').replace(/^net::/, '')})`;
      this.report({
        ruleId: 'SILENT-FAILURE', severity: 'medium', rec, association: rec.association, signature: 'silent',
        title: `${rec.method} ${rec.path} ${what} and the page showed nothing`,
        actual: `after ${e.action.label}: no message, dialog, new text, field change or new page until the batch ended`, expected: 'the person is told that it did not work',
      });
    }
    for (const g of duplicates(e)) {
      const rec = g[1];
      this.report({
        ruleId: 'DUPLICATE-SUBMIT', severity: 'medium', rec, association: rec.association, signature: `${g.length}`,
        title: `${rec.method} ${rec.path} sent ${g.length}× by one ${e.action.do}`,
        actual: `${g.length} identical requests (${g.map((r) => r.id).join(', ')})`, expected: 'one submission per action',
      });
    }
    for (const g of keyedRetries(e)) {
      const rec = g[1];
      this.report({
        ruleId: 'KEYED-RETRY', severity: 'info', rec, association: rec.association, signature: `${g.length}`, confidence: 'low',
        title: `${rec.method} ${rec.path} sent ${g.length}× with the same idempotency key by one ${e.action.do}`,
        actual: `${g.length} requests with one idempotency key (${g.map((r) => r.id).join(', ')})`, expected: 'the backend applies the operation once (not verified)',
      });
    }
    const unsent = deadSubmit(e);
    if (unsent) {
      this.report({
        ruleId: 'DEAD-SUBMIT', severity: 'medium', association: assoc, signature: e.action.label, confidence: 'medium',
        title: `${e.action.label}: a filled form was not sent and nothing says why`, actual: deadSubmitSeen(unsent), expected: 'the form is sent, or a message says what is wrong',
      });
    }
    if (deadClick(e)) {
      const s = deadClickSent(e);
      this.report({
        ruleId: 'DEAD-CLICK', severity: 'low', association: assoc, signature: e.action.label, confidence: 'medium',
        title: `${e.action.label} had no visible effect`, actual: `${s.none}, no navigation, no DOM change, no dialog, no scroll${s.meanwhile}`, expected: 'a visible reaction to the click',
      });
    }
  }

  /**
   * The window shows a raw data answer in place of a page (snapshot.ts `raw`), and an action of the batch brought it
   * there. A lead in two cases only: a click, a key or a choice on a page left the application for it (a form the
   * browser sent itself, a link to a data address), or an address that was a page earlier in the session shows data now
   * (`wasPage`: the browser kept the data answer of an address that serves both). An address the agent went to itself
   * and that never was a page is what was asked for: no lead. Nor is a link to a file by its name (/feed.xml,
   * /robots.txt, /data.json) or to a feed: the link says what it gives. A link to any other data address is a lead of
   * low severity (it may be meant: "View as JSON"); a form the browser sent itself is the stronger one.
   */
  rawDocument(a: { actionId: string; do: string; label: string }, doc: { kind: string; type: string; path: string; wasPage: boolean }, rec?: RequestRecord) {
    if (!this.enabled) return;
    const moved = /^(goto|back)$/.test(a.do);
    if (moved && !doc.wasPage) return;
    const sent = !!rec && rec.method !== 'GET';
    // an address that failed (404, 500) and says so in plain text or JSON: the failure is the lead, and the status rules
    // report it with what it means. A form the server refused that way stays a lead here: its answer replaced the page
    if (!sent && rec?.status !== undefined && rec.status >= 400) return;
    if (!sent && !doc.wasPage && (/\.(json|xml|csv|tsv|txt|log|md|ya?ml|rss|atom|map)$/i.test(doc.path) || /rss|atom/.test(`${doc.type} ${rec?.contentType ?? ''}`))) return; // a feed is told by the type the server gave: the browser shows it as plain text
    const association: Association = rec?.association ?? { actionId: a.actionId, confidence: 'inferred', reason: 'the window showed it when the batch of the action ended' };
    const answer = rec && rec.status !== undefined ? ` (${rec.method} ${rec.path} answered ${rec.status} ${doc.type})` : ` (${doc.type})`;
    this.report({
      ruleId: 'RAW-DOCUMENT', severity: sent || doc.wasPage ? 'medium' : 'low', confidence: 'medium', rec, association, signature: `${doc.wasPage ? 'was-page' : 'left'}|${doc.path}`,
      title: doc.wasPage
        ? `${a.label}: ${doc.path} is shown as raw ${doc.kind}${answer}; the same address was a page earlier in this session`
        : `${a.label} left the application: the browser shows raw ${doc.kind} at ${doc.path}${answer}`,
      actual: doc.wasPage ? `raw ${doc.kind} at an address that was a page before` : `raw ${doc.kind} shown as text in place of a page`, expected: 'a page of the application',
    });
  }

  /** A first-party image the page could not show. Only when its request did not fail: a failed one is already NET-*. */
  brokenImage(url: string, association: Association, emptySrcAlt?: string) {
    if (!this.enabled) return;
    // a shown <img> without a source: nothing was requested, so it is named by its alt text and never by a URL
    if (emptySrcAlt !== undefined) {
      this.report({
        ruleId: 'BROKEN-IMAGE', severity: 'low', association, signature: `empty-src|${emptySrcAlt}`, confidence: 'medium',
        title: emptySrcAlt ? `image "${emptySrcAlt}" has an empty src` : 'an image has an empty src', actual: NO_SOURCE, expected: 'an image URL in src',
      });
      return;
    }
    this.report({
      ruleId: 'BROKEN-IMAGE', severity: 'low', association, signature: url, confidence: 'medium',
      title: `image ${url} could not be shown`, actual: 'the browser could not decode it', expected: 'a valid image',
    });
  }

  /** True when a rule needs this response body. Lets the observer explain why a rule was not evaluated. */
  wantsBody(rec: RequestRecord): boolean {
    return this.cfg.businessRules.some((r) => endpointMatches(r, rec.method, rec.path)) || !!this.contract?.wantsBody(rec);
  }

  /** Called once per response when the body is final: captured (raw JSON passed, not retained here), skipped or failed. */
  onBody(rec: RequestRecord, raw?: unknown) {
    if (!this.enabled) return;
    const captured = rec.body?.state === 'captured';
    // A configured rule for this endpoint is the authority; only without one is the common envelope read.
    if (captured && this.cfg.envelopeErrors && rec.status !== undefined && rec.status >= 200 && rec.status < 300
      && !this.cfg.businessRules.some((r) => endpointMatches(r, rec.method, rec.path))) {
      const why = envelopeFailure(raw);
      if (why) this.report({
        ruleId: 'ENVELOPE-ERROR', severity: 'low', confidence: 'low', rec, association: rec.association, signature: why.key,
        title: `${rec.method} ${rec.path} → HTTP ${rec.status} but the response says ${why.text}`,
        actual: `HTTP ${rec.status} with ${why.text}`, expected: 'a successful result (HTTP 2xx alone does not prove it); confirm with a businessRules entry for this endpoint',
      });
    }
    for (const r of this.cfg.businessRules) {
      if (!endpointMatches(r, rec.method, rec.path)) continue;
      if (r.status !== undefined && r.status !== rec.status) continue;
      if (!captured) { this.skip(r.id, `response body not available (${rec.body?.reason ?? rec.body?.state ?? 'capture off'})`); continue; }
      try {
        const got = jsonPointer(raw, r.jsonPointer);
        let ok = true; let expected = '';
        if (r.exists !== undefined) { ok = got.found === r.exists; expected = `${r.jsonPointer} ${r.exists ? 'present' : 'absent'}`; }
        if (ok && 'equals' in r && r.equals !== undefined) { ok = got.found && same(got.value, r.equals); expected = `${r.jsonPointer} = ${show(r.equals)}`; }
        if (ok && 'notEquals' in r && r.notEquals !== undefined) { ok = !got.found || !same(got.value, r.notEquals); expected = `${r.jsonPointer} ≠ ${show(r.notEquals)}`; }
        if (ok) continue;
        // the comparison used the raw value; what is shown comes from the sanitized copy
        const shown = jsonPointer(rec.body?.json, r.jsonPointer);
        const actual = got.found ? `${r.jsonPointer} = ${shown.found ? show(shown.value) : '(not shown)'}` : `${r.jsonPointer} is missing`;
        this.report({
          ruleId: 'BUSINESS-ERROR', severity: r.severity ?? 'high', rec, association: rec.association, signature: r.id,
          title: `${r.id}: ${rec.method} ${rec.path} → HTTP ${rec.status} but ${actual}`, actual, expected: `${expected} (configured rule ${r.id})`,
        });
      } catch { this.skip(r.id, 'the rule could not be evaluated on this response (too deep or not serializable)'); }
    }
    if (this.contract?.wantsBody(rec)) {
      if (!captured) this.skip('CONTRACT-SCHEMA', `response body not available (${rec.body?.reason ?? rec.body?.state ?? 'capture off'})`);
      else try { this.contractIssues(this.contract.checkBody(rec, raw), rec); } catch { this.skip('CONTRACT-SCHEMA', 'the schema could not be evaluated on this response'); }
    }
  }

  private contractIssues(out: ContractOutcome, rec: RequestRecord, ev?: Observation) {
    // a route no contract describes is outside the contracts, not a check that failed to run
    if (out.matched) this.contractMatched++;
    if (out.notEvaluated) this.skip(`CONTRACT:${rec.method} ${rec.route}`, out.notEvaluated, !out.matched && !this.contractsIncomplete);
    for (const i of out.issues) {
      const ruleId = i.kind === 'status' ? 'CONTRACT-STATUS' : i.kind === 'media' ? 'CONTRACT-MEDIA' : 'CONTRACT-SCHEMA';
      this.report({
        ruleId, severity: i.kind === 'media' ? 'low' : 'medium', rec, ev, association: rec.association, signature: i.signature,
        title: `${rec.method} ${rec.path}: ${i.message}`, actual: i.actual, expected: i.expected,
      });
    }
  }

  stateViolation(c: StateCheck, actual: string) {
    this.report({
      ruleId: 'STATE-INVARIANT', severity: c.severity, rec: c.rec, association: c.rec.association, signature: c.ruleId,
      title: `${c.ruleId}: after ${c.rec.method} ${c.rec.path} → ${c.rec.status}, ${actual}`,
      actual, expected: c.expectText !== undefined ? `text ${JSON.stringify(c.expectText)} visible within ${c.withinMs}ms (configured rule ${c.ruleId})` : `text ${JSON.stringify(c.expectNoText)} not visible (configured rule ${c.ruleId})`,
    });
  }

  /** A rule or check that could not be evaluated in this session, with the reason (counted, never a pass). */
  /** A gap of the whole session (said in every result until the session ends): a contract not loaded, no baseline. */
  markNotEvaluated(id: string, reason: string) { this.skip(id, reason, false, true); }

  private skip(id: string, reason: string, notApplicable = false, session = false) {
    const e = this.notEvaluated.get(id);
    if (e) { e.count++; return; }
    if (notApplicable ? this.notApplicableSkips >= 100 : this.applicableSkips >= 100) { if (!notApplicable) this.skipsDropped++; return; }
    if (notApplicable) this.notApplicableSkips++; else this.applicableSkips++;
    this.notEvaluated.set(id, { reason, count: 1, ...(notApplicable ? { notApplicable: true as const } : {}), ...(session ? { session: true as const } : {}) });
  }

  /**
   * What a result says about checks that did not run: those skipped since the last result (most frequent first), every
   * session-wide gap (`repeat`: said before, so the result names it without the reason), and gaps over the bound. Routes
   * outside the contracts count only while no response matched a contract operation (a wrong basePath matches nothing).
   */
  takeSkipped(): { items: Array<{ id: string; reason: string; count: number; repeat?: true }>; dropped: number } {
    const dropped = this.skipsDropped - this.skipsDroppedShown;
    this.skipsDroppedShown = this.skipsDropped;
    if (!this.notEvaluated.size) return { items: [], dropped };
    const now: Array<{ id: string; reason: string; count: number; repeat?: true }> = []; const session: typeof now = [];
    const outside = this.contract !== undefined && this.contractMatched === 0;
    for (const [id, e] of this.notEvaluated) {
      const before = this.skipShown.get(id) ?? 0;
      if (e.notApplicable && !outside) continue;
      if (e.count > before) { (e.session ? session : now).push({ id, reason: e.reason, count: e.count - before }); this.skipShown.set(id, e.count); }
      else if (e.session) session.push({ id, reason: e.reason, count: 0, repeat: true });
    }
    return { items: [...now.sort((a, b) => b.count - a.count), ...session], dropped };
  }

  /** Findings over the bound that were not kept since the last result. */
  takeDropped(): number { const n = this.findingsDropped - this.findingsDroppedShown; this.findingsDroppedShown = this.findingsDropped; return n; }
  /** Of them, the candidates at or above failOnSeverity since the last result: what the policy of one result fails on. */
  takeSevereDropped(): number { const n = this.severeDropped - this.severeDroppedShown; this.severeDroppedShown = this.severeDropped; return n; }


  // ---------------------------------------------------------------- lifecycle

  private report(d: Draft): Finding | undefined {
    // page-supplied text (messages, console output) stays on one line: it can never forge a line of the result
    d = { ...d, title: oneLine(d.title, 300), actual: oneLine(d.actual, 400), expected: d.expected === undefined ? undefined : oneLine(d.expected, 300) };
    const rec = d.rec;
    const fp = `${d.ruleId}|${rec ? `${rec.method} ${rec.origin}${rec.route}` : ''}|${d.signature}`;
    const policy = this.classify(d);
    const seq = d.ev?.sequence ?? 0;
    const at = d.ev?.at ?? new Date().toISOString();
    const evIds = d.ev ? [d.ev.eventId] : rec ? rec.eventIds.slice(-2) : [];
    let f = this.byFp.get(fp);
    if (f) {
      f.occurrences++; f.lastSequence = seq || f.lastSequence; f.lastAt = at;
      for (const id of evIds) if (!f.evidenceIds.includes(id)) f.evidenceIds.push(id);
      if (f.evidenceIds.length > 12) f.evidenceIds.splice(4, f.evidenceIds.length - 12); // keep the first and the latest samples
      if (rec && !f.requestIds.includes(rec.id)) { f.requestIds.push(rec.id); if (f.requestIds.length > 12) f.requestIds.splice(4, 1); }
      if (rec) this.foldPath(f, rec);
      // a later occurrence without a clear action lowers the confidence; the action first associated stays visible
      const conf = d.confidence ?? confidenceOf(d.association);
      if (confRank[conf] < confRank[f.confidence]) f.confidence = conf;
      noteAction(f, d.association, rec?.batchId ?? d.ev?.batchId ?? this.ctx.currentBatchId());
    } else {
      if (this.findings.length >= MAX_FINDINGS) {
        this.findingsDropped++;
        // one that happens again is the same finding: counted once (the first 200 of them are told apart)
        if (policy.status === 'candidate' && sevRank(d.severity) >= sevRank(this.cfg.failOnSeverity) && !this.severeLost.has(fp)) {
          if (this.severeLost.size < 200) this.severeLost.add(fp);
          this.severeDropped++;
        }
        return undefined;
      }
      const batchId = rec?.batchId ?? d.ev?.batchId;
      f = {
        schemaVersion: 1, id: `F-${String(++this.n).padStart(3, '0')}`, ruleId: d.ruleId, ruleVersion: ruleVersion(d.ruleId),
        severity: d.severity, confidence: d.confidence ?? confidenceOf(d.association),
        status: 'candidate', title: d.title, expected: d.expected, actual: d.actual, association: d.association,
        batchId, scope: this.ctx.scopeOf(batchId), evidenceIds: evIds, requestIds: rec ? [rec.id] : [],
        fingerprint: fp, occurrences: 1, expectedOccurrences: 0, suppressedOccurrences: 0,
        firstSequence: seq, lastSequence: seq, firstAt: at, lastAt: at,
        // late = the result of its batch had already been returned when this was observed
        late: batchId !== undefined && batchId !== this.ctx.currentBatchId() && this.ctx.isReported(batchId) ? true : undefined,
        endpoint: rec ? { method: rec.method, route: rec.route, origin: rec.origin, status: rec.status, path: rec.path } : undefined,
      };
      noteAction(f, d.association, batchId ?? this.ctx.currentBatchId());
      this.findings.push(f); this.byFp.set(fp, f);
      if (rec && rec.path !== rec.route) {
        // the same words with the route in place of the path, for when a later occurrence went to another path
        const routed = (t: string) => t.split(`${rec.method} ${rec.path}`).join(`${rec.method} ${rec.route}`);
        this.paths.set(f, { title: routed(f.title), actual: routed(f.actual), seen: new Set([rec.path]) });
      }
    }
    // policy applies to this occurrence only: one suppressed or expected occurrence never hides another one
    if (policy.status === 'expected') f.expectedOccurrences++;
    if (policy.status === 'suppressed') f.suppressedOccurrences++;
    this.restatus(f, policy.reason);
    return f;
  }

  /**
   * A finding is said by the path its call was sent to ("POST /items/7 returned 500"). Occurrences are grouped by route,
   * so one of another path (/items/8) folds into it: from then on the finding names the route and how many paths it
   * holds ("POST /items/{id} returned 500 (2 different paths)"), and never shows a path that only one of them was sent to.
   */
  private readonly paths = new WeakMap<Finding, { title: string; actual: string; seen: Set<string> }>();
  private foldPath(f: Finding, rec: RequestRecord) {
    const p = this.paths.get(f);
    if (!p || p.seen.has(rec.path) || p.seen.size >= 1000) return;
    p.seen.add(rec.path);
    f.title = oneLine(`${p.title} (${p.seen.size} different paths)`, 300); f.actual = p.actual;
    if (f.endpoint) { delete f.endpoint.path; f.endpoint.paths = p.seen.size; }
  }

  private classify(d: Draft): { status: Finding['status']; reason?: string } {
    const rec = d.rec; const today = new Date().toISOString().slice(0, 10);
    for (const s of this.cfg.suppressions) {
      if (s.expires && s.expires.slice(0, 10) < today) continue;
      if (!s.ruleId && !s.path) continue; // a suppression must name what it suppresses
      if (s.ruleId && s.ruleId !== d.ruleId) continue;
      if (s.path && !(rec && endpointMatches({ method: s.method, path: s.path }, rec.method, rec.path))) continue;
      return { status: 'suppressed', reason: `known issue ${s.id}: ${s.reason}` };
    }
    if (rec && rec.status !== undefined && (d.ruleId === 'NET-4XX' || d.ruleId === 'NET-5XX')) {
      const scope = this.ctx.scopeOf(rec.batchId);
      for (const e of this.cfg.expectedResponses) {
        if (e.scope === scope && e.statuses.includes(rec.status) && endpointMatches(e, rec.method, rec.path)) return { status: 'expected', reason: `policy (${e.scope}): ${e.reason}` };
      }
    }
    return { status: 'candidate' };
  }

  /** open = occurrences that no policy and no assertion explained. Any open occurrence keeps the finding a candidate. */
  private open(f: Finding) { return f.occurrences - f.expectedOccurrences - f.suppressedOccurrences; }

  private restatus(f: Finding, reason?: string) {
    if (this.open(f) > 0) {
      f.status = 'candidate';
      const parts = [f.expectedOccurrences ? `${f.expectedOccurrences} expected` : '', f.suppressedOccurrences ? `${f.suppressedOccurrences} suppressed` : ''].filter(Boolean);
      f.statusReason = parts.length ? `${parts.join(', ')} of ${f.occurrences} occurrences` : undefined;
    } else {
      f.status = f.suppressedOccurrences > 0 ? 'suppressed' : 'expected';
      if (reason) f.statusReason = reason;
    }
  }

  /** request ids an explicit assertion declared expected (bounded) */
  private expectedReqs = new Set<string>();
  /** An explicit assertion or an expected-response policy declared this response expected (a negative test). */
  isExpected(rec: RequestRecord): boolean {
    if (this.expectedReqs.has(rec.id)) return true;
    if (rec.status === undefined) return false;
    const scope = this.ctx.scopeOf(rec.batchId);
    return this.cfg.expectedResponses.some((e) => e.scope === scope && e.statuses.includes(rec.status!) && endpointMatches(e, rec.method, rec.path));
  }

  /** An explicit expect_request assertion passed on this response: the agent declared it as expected (a negative test). */
  markExpected(requestId: string, reason: string) {
    if (this.expectedReqs.size > 5000) this.expectedReqs.clear();
    this.expectedReqs.add(requestId);
    for (const f of this.findings) {
      if ((f.ruleId !== 'NET-4XX' && f.ruleId !== 'NET-5XX') || !f.requestIds.includes(requestId)) continue;
      const key = `${f.id}|${requestId}`;
      if (this.expectedMarks.has(key) || this.open(f) <= 0) continue;
      if (this.expectedMarks.size > 5000) this.expectedMarks.clear();
      this.expectedMarks.add(key); f.expectedOccurrences++;
      this.restatus(f, reason);
    }
  }

  // ---------------------------------------------------------------- views

  candidates(min: Severity = 'info'): Finding[] { return this.findings.filter((f) => f.status === 'candidate' && sevRank(f.severity) >= sevRank(min)); }

  /**
   * What the next result must show, most important first: findings never shown before (fresh) and known findings
   * that happened again since they were last shown (recurring). A repeat of a failure is never reported as "clean".
   */
  /**
   * What a result shows: candidates not shown before (fresh), shown ones that happened again (recurring), expected
   * failures first reported now; and, in the same pass, the candidates (low and above) shown earlier that are still
   * open and did not happen again (FQA-34; collected only, see topTwo).
   */
  takeNew(): { fresh: Finding[]; recurring: Finding[]; expected: Finding[]; earlier: Finding[] } {
    const fresh: Finding[] = []; const recurring: Finding[] = []; const expected: Finding[] = []; const earlier: Finding[] = [];
    for (const f of this.findings) {
      if (f.status === 'expected' && !this.expectedShown.has(f.id)) { expected.push(f); this.expectedShown.add(f.id); }
      const open = this.open(f);
      const seen = this.surfaced.get(f.id);
      if (f.status !== 'candidate') { if (seen !== undefined) this.surfaced.set(f.id, Math.min(seen, open)); continue; }
      if (seen !== undefined && open <= seen) { if (f.severity !== 'info') earlier.push(f); continue; }
      (seen === undefined ? fresh : recurring).push(f);
      this.surfaced.set(f.id, open);
    }
    return { fresh: fresh.sort(byImportance), recurring: recurring.sort(byImportance), expected, earlier };
  }

  /**
   * `findings`: the findings of one result (interactive); without them the whole session is judged. `lost`: the
   * candidates at or above failOnSeverity that the limit of findings did not keep in that one result; for the session
   * it is the session's count. They cannot be listed, and they fail a strict policy like the ones that can.
   */
  policy(o: { findings?: Finding[]; pending: number; dropped: number; final: boolean; lost?: number }): PolicyOutcome {
    if (!this.cfg.enforce) return { outcome: 'not_enforced', failing: [], reasons: [] };
    const pool = (o.findings ?? this.findings).filter((f) => f.status === 'candidate');
    const failing = pool.filter((f) => sevRank(f.severity) >= sevRank(this.cfg.failOnSeverity)).sort(byImportance);
    const reasons = failing.length ? [`${failing.length} finding(s) at or above "${this.cfg.failOnSeverity}"`] : [];
    const lost = o.findings ? o.lost ?? 0 : this.severeDropped;
    if (lost) reasons.push(`${lost} finding(s) at or above "${this.cfg.failOnSeverity}" over the limit of ${MAX_FINDINGS} findings (not kept)`);
    if (o.final && o.pending > 0 && this.cfg.onIncomplete === 'fail') reasons.push(`observation incomplete: ${o.pending} request(s) still pending at finalization`);
    if (reasons.length) return { outcome: 'failed', failing, reasons };
    if (!o.final && o.pending > 0) return { outcome: 'provisional', failing, reasons: [`${o.pending} request(s) still pending`] };
    return { outcome: 'passed', failing, reasons };
  }
}

const confRank = { low: 0, medium: 1, high: 2 } as const;
/**
 * Keeps the action an occurrence came after in the finding's list of actions (Finding.actions): one entry per action,
 * moved to the end when it comes again, at most 8 (the oldest is dropped first; the first one stays in `association`).
 */
function noteAction(f: Finding, a: Association, batchId?: string): void {
  const key = (x: Pick<Association, 'actionId' | 'candidateActionIds'>) => x.actionId ?? x.candidateActionIds?.join('/') ?? '';
  const list = (f.actions ??= []);
  const i = list.findIndex((x) => key(x) === key(a));
  if (i >= 0) list.splice(i, 1);
  list.push({ ...(a.actionId ? { actionId: a.actionId } : {}), ...(a.candidateActionIds?.length ? { candidateActionIds: a.candidateActionIds } : {}), confidence: a.confidence });
  const r = retainedOf(f);
  if (list.length > 8) for (const x of list.splice(0, list.length - 8)) if (key(x) !== key(f.association)) r.actionsCut = true;
  // the batches of its occurrences, kept the same way: the first one stays in `batchId`
  if (batchId === undefined) return;
  const j = r.batches.indexOf(batchId);
  if (j >= 0) r.batches.splice(j, 1);
  r.batches.push(batchId);
  if (r.batches.length > 8) for (const b of r.batches.splice(0, r.batches.length - 8)) if (b !== f.batchId) r.batchesCut = true;
  // which action met which batch in one occurrence: the two lists above cannot say it, each keeps its own latest
  const ids = a.actionId ? [a.actionId] : a.candidateActionIds ?? [];
  if (!ids.length) return;
  const k = r.pairs.findIndex((p) => p.batch === batchId && p.ids.join('/') === ids.join('/'));
  if (k >= 0) r.pairs.splice(k, 1);
  r.pairs.push({ batch: batchId, ids });
  if (r.pairs.length > 8) { r.pairs.splice(0, r.pairs.length - 8); r.pairsCut = true; }
}
/**
 * What a finding keeps of its occurrences beyond its record (internal, never serialized): the batches of its latest
 * occurrences, and whether an action or a batch other than the first one was dropped from the bounded lists. A view that
 * matches occurrences by action or batch says so when they were (only a sample is kept). `pairs` holds, for the latest
 * occurrences, the batch one was in with the action (or the candidate actions) it came after: a view asked for a batch
 * and an action together matches one occurrence, not a batch of one and an action of another.
 */
export interface Retained { batches: string[]; actionsCut: boolean; batchesCut: boolean; pairs: Array<{ batch: string; ids: string[] }>; pairsCut: boolean }
const retainedMap = new WeakMap<Finding, Retained>();
export function retainedOf(f: Finding): Retained {
  let r = retainedMap.get(f);
  if (!r) retainedMap.set(f, (r = { batches: [], actionsCut: false, batchesCut: false, pairs: [], pairsCut: false }));
  return r;
}
const outcome = (r: RequestRecord) => (r.status !== undefined ? `returned ${r.status}` : `failed (${(r.failure ?? 'failed').replace(/^net::/, '')})`);
/** one finding per distinct endpoint or message: capped so a page that logs unique errors cannot grow the list forever */
const MAX_FINDINGS = 500;
/** The two most important findings (byImportance) in one pass, without sorting the list. */
export function topTwo(list: Finding[]): Finding[] {
  const top: Finding[] = [];
  for (const f of list) {
    let i = top.length;
    while (i > 0 && byImportance(f, top[i - 1]) < 0) i--;
    if (i < 2) { top.splice(i, 0, f); if (top.length > 2) top.pop(); }
  }
  return top;
}
export const byImportance = (a: Finding, b: Finding) =>
  sevRank(b.severity) - sevRank(a.severity) || confRank[b.confidence] - confRank[a.confidence] || a.firstSequence - b.firstSequence;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const show = (v: unknown) => { const s = JSON.stringify(v) ?? 'undefined'; return s.length > 60 ? s.slice(0, 57) + '…' : s; };
