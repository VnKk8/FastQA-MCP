// The compact quality block that rides along with open / act / flow results.
// Clean interactions cost one short line. Details stay local until the agent asks for them through `evidence`.
import type { Observer } from '../observation/observer.js';
import type { Association, Finding, Severity } from '../observation/types.js';
import { sevRank } from '../observation/types.js';
import { byImportance, retainedOf, topTwo, type PolicyOutcome } from './engine.js';
import { explain, type Explanation } from './explain.js';
import { partialSuccess } from './effects.js';
import { shortPath } from '../util/paths.js';

/**
 * A finding's text as a result shows it: the path of its call with long ids cut ("/orders/550e…0000"), see shortPath.
 * The finding itself, and evidence {view:"findings"} and the bug draft, keep the full path.
 */
export function shortIn(f: Finding, text: string): string {
  const ep = f.endpoint;
  if (!ep?.path) return text;
  const short = shortPath(ep.path, ep.route);
  return short === ep.path ? text : text.split(ep.path).join(short);
}

export interface QualityBlock {
  /** clean = nothing found within the observed scope; it is not a statement about the whole system */
  status: 'clean' | 'findings' | 'partial' | 'not_evaluated';
  policyOutcome: PolicyOutcome['outcome'];
  coverage: 'complete' | 'partial' | 'disabled';
  observedRequests: number;
  pendingRequests: number;
  droppedEvents: number;
  /** Earlier findings still open on a quiet result, with up to two representative ids. */
  earlierOpen?: { count: number; ids: string[] };
  /** findings shown for the first time */
  newCount: number;
  /** known findings that happened again since they were last shown */
  recurringCount: number;
  /** failures an explicit assertion or an expected-response policy declared expected, first reported now (negative tests) */
  expectedCount?: number;
  highestSeverity?: Severity;
  moreAvailable: boolean;
  infoCount: number;
  rulesNotEvaluated: number;
  findings: Array<{
    id: string; ruleId: string; severity: Severity; confidence: Finding['confidence']; summary: string;
    association: Association; evidenceIds: string[]; occurrences: number; late?: boolean; again?: boolean;
    /** the same plain-language explanation the text shows: relation to the action, possible impact, safe next check */
    explanation?: Explanation;
    requestIds?: string[];
  }>;
  /** explicit assertions of this result (act only): passed / failed; absent when the result has none to report */
  assertions?: { passed: number; failed: number; notRun?: number };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * FQA-45: the other shown findings tied to the same action as the top lead, directly or by timing (never an ambiguous or
 * unattributed one): one check may explain them together. "same request" marks the ones that share a request with the
 * top lead; "by timing" says when a link is inferred. A hint for the order of investigation, never a claim of a common
 * cause; every finding stays.
 */
export function relatedNote(inline: Finding[]): string {
  const [top, ...rest] = inline;
  const tied = (f: Finding) => f.association.confidence === 'direct' || f.association.confidence === 'inferred';
  const action = top?.association.actionId;
  if (!action || !tied(top)) return '';
  const same = rest.filter((f) => f.association.actionId === action && tied(f));
  if (!same.length) return '';
  const names = same.map((f) => `${f.id}${f.requestIds.some((r) => top.requestIds.includes(r)) ? ' (same request)' : ''}`);
  const timing = [top, ...same].some((f) => f.association.confidence === 'inferred') ? ', by timing' : '';
  return `. ${names.join(', ')} ${same.length === 1 ? 'is' : 'are'} tied to the same action (${action}${timing}): possibly one failure, cause not proven`;
}

/**
 * The order a result shows its findings in (FQA-35): severity first, so a severe lead is never behind a lesser one; then
 * a lead not shown before ahead of a known one of the same severity, because the first one gets the "Next:" check and
 * the known one was explained already; then byImportance (confidence, first seen). Presentation only: storage, policy
 * and evidence keep byImportance. A new array; the input is not changed.
 */
export function presentationOrder(findings: Finding[], again: Set<string>): Finding[] {
  return [...findings].sort((a, b) => sevRank(b.severity) - sevRank(a.severity) || Number(again.has(a.id)) - Number(again.has(b.id)) || byImportance(a, b));
}

/** The same call sent again after a failed one, for its finding: undefined when the page did not send it again. */
function retried(obs: Observer, f: Finding): { n: number; afterMs: number; status?: number; unsure?: number } | undefined {
  return /^NET-(5XX|4XX|FAIL)$/.test(f.ruleId) && f.requestIds.length ? obs.sameCallAfter(f.requestIds[0]) : undefined;
}
const afterText = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`);

/**
 * The action a result line names for a finding: its first association, or, for a line marked "(again)", the action of
 * its latest occurrence (the one this result reports), when that is another action.
 */
export function shownAction(f: Finding, again = false): Association {
  const last = again ? f.actions?.[f.actions.length - 1] : undefined;
  if (!last || (last.actionId ?? '') === (f.association.actionId ?? '')) return f.association;
  return { ...last, reason: f.association.reason };
}

/** True when the finding has an occurrence after this action (any of its occurrences, not only the first one). */
export function cameAfter(f: Finding, action: string): boolean {
  return [f.association, ...(f.actions ?? [])].some((a) => a.actionId === action || !!a.candidateActionIds?.includes(action));
}

/**
 * ", also after A-3 click "Archive"": the other actions the finding's occurrences came after than the one shown (at
 * most 3 named, then how many more). '' when every occurrence came after that one action, the common case. When the
 * bounded list dropped some, the count is a lower bound and says so ("and at least 5 more").
 */
export function alsoAfter(obs: Observer, f: Finding, shown: Association): string {
  const ids = [...new Set([f.association, ...(f.actions ?? [])].map((a) => a.actionId).filter((id): id is string => !!id && id !== shown.actionId))];
  const cut = retainedOf(f).actionsCut;
  if (!ids.length) return '';
  const one = (id: string) => { const a = obs.actions.get(id); return a ? `${id} ${a.label}` : id; };
  return `, also after ${ids.slice(0, 3).map(one).join(', ')}${ids.length > 3 ? ` and ${cut ? 'at least ' : ''}${ids.length - 3} more` : cut ? ' and earlier actions not kept' : ''}`;
}

export function findingLine(obs: Observer, f: Finding, again = false): string {
  const at = shownAction(f, again);
  // late is said of the first occurrence: only next to its action, never next to the action of a later one
  const where = `${f.late && at === f.association ? 'late · ' : ''}${obs.actions.describe(at)}${alsoAfter(obs, f, at)}`;
  const t = shortIn(f, f.title);
  const base = t.length > 160 ? t.slice(0, 159) + '…' : t;
  // a failed call the page sent again: said with what came back, since a page that got its data on a second try is
  // another lead than one that gave up
  const r = retried(obs, f);
  // a call while a later step ran may be that step's or the page's: said as such, never as a try
  const unsure = r?.unsure ? ` · the same call came ${r.unsure === 1 ? 'once' : `${r.unsure} times`} while a later step of the test ran: sent by that step or by the page, not known` : '';
  const title = (r?.n ? `${base} · sent again ${afterText(r.afterMs)} later and ${r.status === undefined ? 'not answered yet' : `answered ${r.status}`}${r.n > 1 ? ` (${r.n} more tries, the last answer)` : ''}` : base) + unsure;
  return `${f.id} ${f.severity.toUpperCase()} ${f.ruleId} ${title} — ${where} — ${f.evidenceIds.slice(-2).join(',') || 'no event retained'}${f.occurrences > 1 ? ` ×${f.occurrences}` : ''}${again ? ' (again)' : ''}`;
}

/**
 * Builds the block for what was not shown yet. `final` = run finalization (CLI / flow run), where `pending` is the
 * number of requests the bounded drain was still waiting for (later traffic such as polling does not count).
 */
/**
 * The explanation of a finding in its session. Related symptoms are folded in instead of adding lines: when the failed
 * call was one of several submissions of its action and others were answered without an error, that is said as a
 * possible partial success: a status alone does not prove that any part of it took effect.
 */
export function explainFinding(obs: Observer, f: Finding): Explanation {
  const e = explain(f, (a) => obs.actions.describe(a));
  const mixed = f.association.actionId && f.requestIds.length ? partialSuccess({ requests: obs.requestsOf(f.association.actionId) }) : undefined;
  if (mixed && mixed.bad.some((r) => f.requestIds.includes(r.id))) {
    e.impact += `; other calls of the same action were answered without an error (${mixed.ok.slice(0, 3).map((r) => `${r.method} ${r.path} ${r.status}`).join(', ')}): possibly a partial success (not verified)`;
  }
  // a parse error the page catches leaves no trace: said when nothing was logged after it, so that a clean console is
  // not read as "it worked". An error that was logged (an uncaught one is a JS-EXCEPTION) is a finding of its own.
  // a read that failed and was answered when the page sent it again: the page most likely has its data after all
  const r = retried(obs, f);
  // the same call while a later step ran: the page may have tried again, or the step sent it; not known, and said
  if (r?.unsure && !r.n) e.impact += `; the same call came again while a later step of the test ran (sent by that step or by the page, not known${r.unsure > 1 ? `, ${r.unsure} times` : ''})`;
  if (r?.n && r.status !== undefined && r.status >= 200 && r.status < 300 && f.endpoint && /^(GET|HEAD)$/.test(f.endpoint.method)) {
    e.impact = `the server failed ${f.endpoint.method} ${f.endpoint.path ?? f.endpoint.route} once and answered ${r.status} when the page sent it again: the page most likely has its data (not verified)`;
  }
  if (f.ruleId === 'NET-UNPARSED' && !errorAfter(obs, f.firstSequence)) e.impact = `no error was logged after it (a caught parse error leaves the console clean); ${e.impact}`;
  return e;
}

/** True when the page logged an error or threw one after this point of the session (from the retained events, latest first). */
function errorAfter(obs: Observer, sequence: number): boolean {
  const all = obs.store.all();
  for (let i = all.length - 1; i >= 0 && all[i].sequence > sequence; i--) if (all[i].kind === 'console_error' || all[i].kind === 'page_error') return true;
  return false;
}

/**
 * " · 2/2 assertions passed", " · 1 of 3 assertions failed", " · 1/1 assertion passed, 2 not run" or " · no assertions":
 * steps that ran are not a verified result, and assertions after a failed step are neither passed nor failed.
 */
export function assertionNote(a?: { passed: number; failed: number; notRun?: number }): string {
  if (!a) return '';
  const n = a.passed + a.failed;
  const skipped = a.notRun ? `${n ? ', ' : ' · '}${a.notRun} not run` : '';
  if (!n) return a.notRun ? ` · no assertion ran (${a.notRun} not run)` : ' · no assertions';
  return (a.failed ? ` · ${a.failed} of ${n} assertion${n === 1 ? '' : 's'} failed` : ` · ${a.passed}/${n} assertion${n === 1 ? '' : 's'} passed`) + skipped;
}

/**
 * `stepFailed`: a step of this result failed that is not an assertion (an open that did not load, a click that found
 * nothing). What was asked for did not happen, so the result is not "clean", whatever the network and the console say.
 */
export function summarize(obs: Observer, o: { requestsBefore?: number; final?: boolean; pending?: number; assertions?: { passed: number; failed: number; notRun?: number }; clock?: string; stepFailed?: boolean } = {}): { block: QualityBlock; text: string; policy: PolicyOutcome; fresh: Finding[] } {
  const live = obs.coverage();
  const pending = o.pending ?? live.pending;
  const state = live.state === 'disabled' ? 'disabled' : pending || live.dropped ? 'partial' : 'complete';
  const q = obs.quality;
  obs.actions.markReported();
  if (!q.enabled) {
    const policy: PolicyOutcome = { outcome: 'not_enforced', failing: [], reasons: [] };
    return { policy, fresh: [], text: '', block: { status: 'not_evaluated', policyOutcome: 'not_enforced', coverage: 'disabled', observedRequests: 0, pendingRequests: 0, droppedEvents: 0, newCount: 0, recurringCount: 0, moreAvailable: false, infoCount: 0, rulesNotEvaluated: 0, findings: [] } };
  }
  const { fresh, recurring, expected, earlier: open } = q.takeNew();
  const again = new Set(recurring.map((f) => f.id));
  const visible = (f: Finding) => sevRank(f.severity) >= sevRank('low');
  const shown = presentationOrder([...fresh, ...recurring].filter(visible), again);
  const info = fresh.length + recurring.length - shown.length;
  const inline = shown.slice(0, obs.cfg.inlineFindings);
  // every request the rules watched for a failure (images, scripts and beacons too), not only calls and pages: a map
  // whose tiles loaded said "0 requests observed"
  const observed = obs.stats.requests - (o.requestsBefore ?? 0);
  // interactive: what this result shows (new and recurring); final: every candidate of the session
  const policy = q.policy({ findings: o.final ? undefined : [...fresh, ...recurring], pending, dropped: live.dropped, final: !!o.final, lost: q.takeSevereDropped() });
  const nNew = shown.filter((f) => !again.has(f.id)).length;
  const nAgain = shown.length - nNew;
  const describe = (a: Association) => obs.actions.describe(a);
  const why = new Map(inline.map((f) => { const e = explainFinding(obs, f); return [f.id, { relation: shortIn(f, e.relation), impact: shortIn(f, e.impact), next: shortIn(f, e.next) }] as const; }));
  const block: QualityBlock = {
    status: shown.length ? 'findings' : state === 'partial' ? 'partial' : 'clean',
    policyOutcome: policy.outcome, coverage: state,
    observedRequests: observed, pendingRequests: pending, droppedEvents: live.dropped,
    newCount: nNew, recurringCount: nAgain, ...(expected.length ? { expectedCount: expected.length } : {}), highestSeverity: shown[0]?.severity, moreAvailable: shown.length > inline.length,
    infoCount: info, rulesNotEvaluated: q.notEvaluated.size,
    findings: inline.map((f) => ({ id: f.id, ruleId: f.ruleId, severity: f.severity, confidence: f.confidence, summary: shortIn(f, f.title), association: f.association, evidenceIds: f.evidenceIds.slice(-4), occurrences: f.occurrences, late: f.late, again: again.has(f.id) || undefined, explanation: why.get(f.id), requestIds: f.requestIds.slice(-4) })),
    ...(o.assertions ? { assertions: o.assertions } : {}),
  };

  const tail: string[] = [`${plural(observed, 'request')} observed`];
  if (state === 'partial') tail.push(`coverage partial (${[pending ? `${pending} pending` : '', live.dropped ? `${live.dropped} events dropped` : ''].filter(Boolean).join(', ')})`);
  // a negative test that failed as asserted is a passed check, not a lead: said as such, with what failed
  if (expected.length) {
    const ep = expected[0].endpoint;
    tail.push(`${plural(expected.length, 'expected failure')} (${ep ? `${ep.status ?? ''} ${ep.method} ${ep.path ? shortPath(ep.path, ep.route) : ep.route}`.trim() : expected[0].ruleId}${expected.length > 1 ? `, +${expected.length - 1} more` : ''}; asserted, not a lead)`);
  }
  if (info) tail.push(`${info} info`);
  // checks that could not run (a body not captured in this result, a contract not loaded for the whole session): never
  // counted as passed. A route that no contract describes is not a gap. Earlier ones stay in evidence {view:"summary"}.
  const { items: skipped, dropped: skipsLost } = q.takeSkipped();
  const nSkipped = skipped.length + skipsLost;
  if (nSkipped) {
    const first = skipped[0];
    const what = first ? (first.repeat ? `${first.id}, this session` : `${first.id}: ${first.reason}`) : 'over the limit of recorded checks';
    tail.push(`${plural(nSkipped, 'check')} not evaluated (${what}${nSkipped > 1 ? `; +${nSkipped - 1} more` : ''})`);
  }
  const lost = q.takeDropped();
  if (q.findingsDropped) tail.push(`${q.findingsDropped} findings over the limit not kept${lost ? ` (${lost} in this result)` : ''}`);
  // failures no rule judges (third-party responses of 400 or more, blocked third-party requests): said when new
  const tp = obs.stats.thirdPartyFailed - q.thirdPartyShown; q.thirdPartyShown = obs.stats.thirdPartyFailed;
  if (tp > 0) tail.push(`${plural(tp, 'third-party request')} failed (not judged)`);
  // a call whose Accept asked for JSON only and that was answered 2xx text/html, where no failed parse was seen: a fact
  // no rule judges (a server may send JSON under a text/html label), said when new
  const odd = (obs.stats.jsonGotHtml ?? 0) - q.jsonGotHtmlShown; q.jsonGotHtmlShown = obs.stats.jsonGotHtml ?? 0;
  if (odd > 0) tail.push(`${plural(odd, 'call')} asked for JSON and got text/html (not judged; evidence {view:"network"})`);
  // a quiet result is clean only in its own scope: leads shown earlier that are still open are said, never dropped
  const earlier = shown.length ? { count: 0, top: [] as Finding[] } : { count: open.length, top: topTwo(open) };
  if (earlier.count) {
    block.earlierOpen = {count: earlier.count, ids: earlier.top.map(f => f.id)};
    // which ones: said when it is not what the previous quiet result of the session said; the count is said every time
    const which = `${earlier.top.map((f) => `${f.id} ${f.severity.toUpperCase()}`).join(', ')}${earlier.count > 2 ? `, +${earlier.count - 2}` : ''}`;
    const known = !o.final && q.earlierSaid === which;
    if (!o.final) q.earlierSaid = which;
    tail.unshift(`${plural(earlier.count, 'earlier candidate')} still open${known ? '' : ` (${which})`}`);
  }
  const lines: string[] = [];
  // the session clock ends the QA line of an act result (" · session time 4m36s"): the agent cannot read a clock of its own
  const asserted = assertionNote(o.assertions) + (o.clock ?? '');
  if (shown.length) {
    const what = [nNew ? plural(nNew, 'new candidate finding') : '', nAgain ? `${plural(nAgain, 'known finding')} seen again` : ''].filter(Boolean).join(', ');
    lines.push(`QA: ${what} (highest ${shown[0].severity.toUpperCase()}) · ${tail.join(' · ')}${asserted}`);
    for (const f of inline) lines.push('  ' + findingLine(obs, f, again.has(f.id)));
    if (block.moreAvailable) lines.push(`  +${shown.length - inline.length} more`);
    // one specific, safe next check for the most important lead, instead of a generic instruction
    const top = inline[0] ? why.get(inline[0].id) : undefined;
    // every lead shown here was explained when it was new: "(again)" says so, and the explanation is not repeated
    if (nNew) lines.push(top
      ? `  → leads, not confirmed defects. ${inline[0].id}: ${top.impact}. Next: ${top.next}${relatedNote(inline)}`
      : '  → leads, not confirmed defects: check them with evidence {view:"findings"} before reporting success');
  } else {
    // "clean" only when nothing qualifies it: complete coverage, no open lead, every applicable check ran, every finding
    // kept, no failed step or assertion
    const head = state === 'partial' ? 'no findings so far' : earlier.count ? 'no new findings' : nSkipped ? 'no findings in the checks that ran'
      : lost ? 'no findings kept' : o.assertions?.failed || o.assertions?.notRun || o.stepFailed ? 'no findings' : 'clean';
    // The first clean line of a session says what the default rules check, so that the agent does not open evidence
    // only to learn that no request failed. Only on a line that says nothing else (no info finding such as a 401, no
    // expected failure): there it is exactly true. A first-party 4xx or 5xx, a request that failed (not aborted), a
    // response the page could not parse, an uncaught exception and a console.error are findings that make it unclean.
    // Not in a replay's final line (flow run, CLI, reports): each replay is a session of its own, and it would repeat.
    // It also says what clean is not: a page that answers 200 and logs nothing can still show the wrong price, and an
    // agent that reads "clean" as "the page is right" stops looking.
    let covers = '';
    if (head === 'clean' && tail.length === 1 && !o.final && !q.cleanExplained) { q.cleanExplained = true; covers = ' (no failed request to the site, no JS or console error; whether the content is right is not checked)'; }
    lines.push(`QA: ${head}${covers} · ${tail.join(' · ')}${asserted}`);
  }
  if (policy.outcome === 'failed') lines.push(`QA policy (strict): FAILED — ${policy.reasons.join('; ')}`);
  else if (policy.outcome === 'provisional') lines.push(`QA policy (strict): provisional — ${policy.reasons.join('; ')}`);
  else if (policy.outcome === 'passed') lines.push('QA policy (strict): passed');
  return { block, text: lines.join('\n'), policy, fresh: shown };
}
