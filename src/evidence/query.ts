// Drill-down views over one session's observations. Progressive disclosure: nothing here is sent unless the agent asks,
// every list is paged, and payload details need an explicit `details: true`.
import type { Observer } from '../observation/observer.js';
import type { Finding, Observation, RequestRecord } from '../observation/types.js';
import { SEVERITIES } from '../observation/types.js';
import { byImportance, retainedOf } from '../quality/engine.js';
import { describeConfig } from '../config.js';
import { alsoAfter, cameAfter, explainFinding } from '../quality/summary.js';
import { pathMatches } from '../util/paths.js';

export interface EvidenceQuery {
  view: 'summary' | 'findings' | 'network' | 'timeline' | 'config';
  finding?: string; action?: string; batch?: string;
  status?: 'candidate' | 'expected' | 'suppressed' | 'all';
  path?: string; cursor?: string; limit?: number; details?: boolean;
}

const enc = (view: string, offset: number) => Buffer.from(JSON.stringify({ v: view, o: offset })).toString('base64url');
function offsetOf(view: string, cursor?: string): number {
  if (!cursor) return 0;
  try { const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); return c.v === view && Number.isInteger(c.o) && c.o >= 0 ? c.o : 0; } catch { return 0; }
}
/** Independent, read-only paging: reading a page never consumes or hides evidence. */
function page<T>(view: string, items: T[], q: EvidenceQuery): { items: T[]; footer: string; next?: string } {
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
  const start = offsetOf(view, q.cursor);
  const slice = items.slice(start, start + limit);
  const more = start + slice.length < items.length;
  const next = more ? enc(view, start + slice.length) : undefined;
  return { items: slice, next, footer: `${slice.length ? `${start + 1}–${start + slice.length}` : '0'} of ${items.length}${next ? ` · next: cursor=${next}` : ''}` };
}

const ms = (n?: number) => (n === undefined ? '…' : `${Math.round(n)}ms`);
/**
 * A third-party request in a list is named by its host, which says whose it is. The names of its parameters say nothing
 * a tester needs, and analytics calls carry dozens: they are counted instead.
 */
function thirdParty(rec: RequestRecord): string {
  try {
    const u = new URL(rec.url);
    const n = u.search.length > 1 ? u.search.slice(1).split('&').length : 0;
    return `${u.host}${u.pathname}${n ? `?…${n} param${n === 1 ? '' : 's'}` : ''}`;
  } catch { return rec.url; }
}
const short = (rec: RequestRecord) => `${rec.method} ${rec.firstParty ? rec.url.replace(rec.origin, '') : thirdParty(rec)}`;

/**
 * What a row says after its status when the answer is not what the page asked for: the page read it as JSON and failed
 * (a fact from the page probe), or its Accept header asked for JSON and it got text/html (headers only: not judged).
 * Other rows stay as short as they were.
 */
function answerMark(r: RequestRecord): string {
  const type = (r.contentType ?? 'no content type').slice(0, 60);
  if (r.misread) {
    const how = r.misreadSpare ? 'not parsed, with an unread copy kept (not judged: the page may read that as text)' : r.misread === 'failed' ? 'not parsed' : r.misread === 'early' ? `ended early${r.misreadSure ? '' : ' (empty or cut short)'}` : `null${r.misreadSure ? '' : ' (empty or not JSON)'}`;
    return ` ${type}, read as JSON: ${how}`;
  }
  if (r.asksJson && r.contentType === 'text/html' && r.status !== undefined && r.status >= 200 && r.status < 300) return ` text/html, Accept ${r.asksJson === 'only' ? 'asks for' : 'names'} JSON`;
  return '';
}
/** The body line of a request in a detail view. An answer the page could not parse says why its body is not shown and what would show an excerpt. */
function bodyLine(r: RequestRecord, withPayload: boolean): string {
  const b = r.body!;
  if (r.misread && b.state === 'skipped') return `    body: not captured (${b.reason})${b.reason === 'capture-off' || b.reason === 'origin-not-allowed' ? `; capture.payloads "json" with ${r.origin} in capture.allowedOrigins adds a short excerpt` : ''}`;
  return `    body: ${b.state}${b.reason ? ` (${b.reason})` : ''}${b.bytes !== undefined ? ` ${b.bytes} bytes` : ''}${withPayload && b.json !== undefined ? ` ${JSON.stringify(b.json).slice(0, 1500)}` : ''}${withPayload && b.excerpt !== undefined ? ` excerpt ${JSON.stringify(b.excerpt)}` : ''}`;
}

const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} kB` : `${(n / 1e6).toFixed(1)} MB`);
/**
 * What the answers of the session weigh, for "what makes this page slow to load": totals by resource type and the three
 * largest answers. From the content-length each answer declared, which is read with the other headers and costs nothing
 * per request; the browser is never asked for sizes. It is the size of the body on the wire (the compressed size of an
 * encoded answer). An answer that declared none (chunked) is counted as unknown and its type's total says "≥": never a
 * guess. Computed when the summary is asked, over the requests still retained. Redirects, answers without a body and
 * failed requests are left out; an answer the browser took from its cache counts with the size it declared.
 */
function weightLines(obs: Observer): string[] {
  const by = new Map<string, { n: number; bytes: number; unknown: number }>();
  const top: RequestRecord[] = [];
  let n = 0; let bytes = 0; let unknown = 0;
  for (const r of obs.requests.values()) {
    if (r.status === undefined || r.failure || (r.status >= 300 && r.status < 400) || r.status === 204 || r.method === 'HEAD') continue;
    let t = by.get(r.resourceType);
    if (!t) by.set(r.resourceType, (t = { n: 0, bytes: 0, unknown: 0 }));
    t.n++; n++;
    if (r.bytes === undefined) { t.unknown++; unknown++; continue; }
    t.bytes += r.bytes; bytes += r.bytes;
    let i = top.length;
    while (i > 0 && top[i - 1].bytes! < r.bytes) i--;
    if (i < 3) { top.splice(i, 0, r); if (top.length > 3) top.pop(); }
  }
  if (!n) return [];
  // "≥" and "unknown": a size nobody declared is never guessed
  const some = (x: { n: number; bytes: number; unknown: number }) => (x.unknown === x.n ? 'unknown' : `${x.unknown ? '≥' : ''}${size(x.bytes)}${x.unknown ? ` (${x.unknown} unknown)` : ''}`);
  const types = [...by].sort((a, b) => b[1].bytes - a[1].bytes || b[1].n - a[1].n);
  const shown = types.slice(0, 6).map(([type, x]) => `${type} ${x.n} ${some(x)}`);
  if (types.length > 6) shown.push(`+${types.length - 6} more types`);
  const where = (r: RequestRecord) => { const u = r.firstParty ? r.url.replace(r.origin, '') : thirdParty(r); return u.length > 80 ? u.slice(0, 79) + '…' : u; };
  return [
    `weight: ${some({ n, bytes, unknown })} in ${n} answers (content-length as declared: the size on the wire) · ${shown.join(' · ')}`,
    top.length ? `largest: ${top.map((r) => `${size(r.bytes!)} ${r.resourceType} ${where(r)}`).join(' · ')}` : '',
  ];
}

/** The body line of the network view (details): as before, and as in a finding for an answer the page could not parse. */
const networkBody = (r: RequestRecord) => (r.misread
  ? bodyLine(r, true)
  : `    body: ${r.body!.state}${r.body!.reason ? ` (${r.body!.reason})` : ''}${r.body!.json !== undefined ? ` ${JSON.stringify(r.body!.json).slice(0, 1500)}` : ''}`);

export function requestRow(obs: Observer, r: RequestRecord): string {
  const status = r.failure ? (r.aborted ? 'aborted' : `FAILED ${r.failure.replace(/^net::/, '')}`) : `${r.status ?? 'pending'}${answerMark(r)}`;
  const dur = r.endedMs !== undefined ? ms(r.endedMs - r.startedMs) : r.responseMs !== undefined ? `ttfb ${ms(r.responseMs - r.startedMs)}` : 'in flight';
  return `${r.id} ${short(r)} → ${status} · ${r.resourceType}${r.firstParty ? '' : ' · third-party'} · ${dur} · ${r.pageId ?? '-'} · ${obs.actions.describe(r.association)} — ${r.association.reason}${r.traceId ? ` · trace ${r.traceId}` : ''}`;
}

/** " [A-3 inferred]": the action an event is associated with, as the timeline and a finding's events show it */
const actionTag = (e: Observation) => (e.action.actionId ? ` [${e.action.actionId} ${e.action.confidence}]` : e.action.confidence === 'ambiguous' ? ` [ambiguous ${e.action.candidateActionIds?.join('/')}]` : '');

function eventLine(e: Observation): string {
  const d = e.data as Record<string, any>;
  switch (e.kind) {
    case 'request': return `${e.eventId} request ${d.method} ${d.url}${d.redirectedFrom ? ` (redirect of ${d.redirectedFrom})` : ''}`;
    case 'response': return `${e.eventId} response ${d.requestId} status ${d.status} · ttfb ${d.ttfbMs}ms${d.contentType ? ` · ${d.contentType}` : ''}`;
    case 'response_unparsed': return `${e.eventId} unparsed ${d.requestId} status ${d.status}${d.contentType ? ` · ${String(d.contentType).slice(0, 60)}` : ''} · the page read it as JSON (${d.via}): ${d.how === 'failed' ? 'not parsed' : d.how === 'early' ? 'ended early' : 'null'}`;
    case 'request_finished': return `${e.eventId} finished ${d.requestId} status ${d.status ?? '-'} · ${d.durationMs}ms`;
    case 'request_failed': return `${e.eventId} failed ${d.requestId} ${d.method} ${d.url} — ${d.errorText}${d.aborted ? ` (abort${d.navigationEvidence ? ', page navigated' : ''})` : ''}`;
    case 'console_error': return `${e.eventId} console.error ${JSON.stringify(d.text)}${d.source ? ` @ ${d.source}` : ''}`;
    case 'page_error': return `${e.eventId} exception ${JSON.stringify(d.message)}${d.stack ? ` @ ${d.stack[0]}` : ''}`;
    default: return `${e.eventId} ${d.type}${d.url ? ` ${d.url}` : ''}`;
  }
}

export function findingDetail(obs: Observer, f: Finding, withPayload: boolean): string[] {
  const out = [
    `${f.id} ${f.severity.toUpperCase()} ${f.ruleId} · ${f.status}${f.statusReason ? ` (${f.statusReason})` : ''} · confidence ${f.confidence} · ×${f.occurrences}${f.late ? ' · late' : ''}`,
    `  ${f.title}`,
    `  expected: ${f.expected ?? 'unknown'} · actual: ${f.actual}`,
    `  association: ${obs.actions.describe(f.association)} — ${f.association.reason}${alsoAfter(obs, f, f.association).replace(/^,/, ';')}`,
    `  first seen ${f.firstAt}${f.batchId ? ` in ${f.batchId}` : ''}${f.scope ? ` (scope ${f.scope})` : ''}`,
  ];
  const why = explainFinding(obs, f);
  out.push(`  what it may mean: ${why.impact}`, `  safe next check: ${why.next}`);
  if (f.evidenceIds.length) {
    out.push('  events:');
    for (const id of f.evidenceIds.slice(0, 8)) {
      const e = obs.store.get(id);
      out.push('    ' + (e ? eventLine(e) + actionTag(e) : `${id} (${obs.store.availability(id) === 'evicted' ? 'evicted: over the retention budget' : 'unavailable'})`));
    }
  }
  for (const rid of f.requestIds.slice(0, 3)) {
    const r = obs.requests.get(rid);
    if (!r) { out.push(`  request ${rid}: no longer retained`); continue; }
    out.push(`  request ${requestRow(obs, r)}`);
    if (r.body) out.push(bodyLine(r, withPayload));
    if (withPayload && r.requestShape !== undefined) out.push(`    request fields: ${JSON.stringify(r.requestShape).slice(0, 600)}`);
  }
  return out;
}

export function queryEvidence(obs: Observer, q: EvidenceQuery): string {
  const eng = obs.quality;
  switch (q.view) {
    case 'summary': {
      const cov = obs.coverage();
      const by = (st: Finding['status']) => eng.findings.filter((f) => f.status === st);
      const cand = by('candidate');
      const sev = SEVERITIES.slice().reverse().map((s) => [s, cand.filter((f) => f.severity === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ');
      const rules = new Map<string, number>();
      for (const f of eng.findings) rules.set(f.ruleId, (rules.get(f.ruleId) ?? 0) + f.occurrences);
      const pol = eng.policy({ pending: cov.pending, dropped: cov.dropped, final: obs.disposed });
      const lines = [
        `session ${obs.sessionId} · run ${obs.runId} · mode ${obs.cfg.mode} · started ${obs.startedAt.toISOString()}${obs.endedAt ? ` · ended ${obs.endedAt.toISOString()}` : ''}`,
        `requests: ${obs.stats.tracked} observed (document/fetch/xhr; ${obs.stats.firstParty} first-party and ${obs.stats.thirdParty} third-party requests of any type) · pending ${cov.pending}`,
        ...weightLines(obs),
        `events: ${obs.store.size} retained, ${cov.dropped} dropped · coverage ${cov.state} (of what the browser showed; backend-only traffic, service workers and WebSockets are not covered)`,
        `findings: ${cand.length} candidate${sev ? ` (${sev})` : ''} · ${by('expected').length} expected · ${by('suppressed').length} suppressed`,
        rules.size ? `by rule: ${[...rules].map(([k, n]) => `${k} ${n}`).join(', ')}` : '',
        `policy: ${pol.outcome === 'not_enforced' ? `not enforced (${obs.cfg.mode})` : `${pol.outcome}${pol.reasons.length ? ' — ' + pol.reasons.join('; ') : ''}`}`,
        eng.notEvaluated.size ? `not evaluated: ${[...eng.notEvaluated].map(([id, v]) => `${id} — ${v.reason} ×${v.count}`).join('; ')}` : '',
        `payloads: capture ${obs.cfg.capture.payloads}${obs.cfg.capture.payloads === 'json' ? ` · ${obs.stats.bodiesCaptured} captured, ${obs.stats.bodiesSkipped} skipped` : ''}`,
        `first-party origins: ${[...obs.firstParty].join(', ') || 'none yet'}`,
      ];
      return lines.filter(Boolean).join('\n');
    }
    case 'findings': {
      const status = q.status ?? (q.finding ? 'all' : 'candidate');
      // batch and action match any occurrence the finding keeps (not only its first one). Asked together they are one
      // occurrence's: the finding keeps which action met which batch, so the answer does not depend on the session still
      // holding the action (it keeps its last thousand)
      const both = !!q.batch && !!q.action;
      const after = (a: Pick<Finding['association'], 'actionId' | 'candidateActionIds'>) => a.actionId === q.action || !!a.candidateActionIds?.includes(q.action!);
      const together = (f: Finding) => (f.batchId === q.batch && after(f.association)) || retainedOf(f).pairs.some((p) => p.batch === q.batch && p.ids.includes(q.action!));
      const inBatch = (f: Finding) => !q.batch || f.batchId === q.batch || retainedOf(f).batches.includes(q.batch);
      const afterAction = (f: Finding) => !q.action || cameAfter(f, q.action);
      const base = eng.findings.filter((f) =>
        (status === 'all' || f.status === status) && (!q.finding || f.id === q.finding) &&
        (!q.path || !!f.endpoint?.route.includes(q.path) || !!f.endpoint?.path?.includes(q.path) || (!!f.endpoint && pathMatches(f.endpoint.route, q.path))));
      const list = base.filter((f) => (both ? together(f) : inBatch(f) && afterAction(f))).sort(byImportance);
      // only a sample of a finding's actions and batches is kept: one it no longer holds may be the one asked for
      // (asked together: only when a pair was dropped; a finding that holds all its occurrences whole has none to miss)
      const unsure = base.filter((f) => !list.includes(f) && (!both || retainedOf(f).pairsCut) && (afterAction(f) || retainedOf(f).actionsCut) && (inBatch(f) || retainedOf(f).batchesCut));
      const sampled = unsure.length
        ? `${unsure.slice(0, 3).map((f) => `${f.id} (×${f.occurrences})`).join(', ')}${unsure.length > 3 ? ` and ${unsure.length - 3} more` : ''} ${unsure.length === 1 ? 'keeps' : 'keep'} only the actions and batches of ${unsure.length === 1 ? 'its' : 'their'} latest occurrences: an occurrence ${[q.action ? `after ${q.action}` : '', q.batch ? `in ${q.batch}` : ''].filter(Boolean).join(' ')} may be missing from this list`
        : '';
      if (!list.length) return (q.finding ? `No finding ${q.finding} in session ${obs.sessionId}.` : `No ${status === 'all' ? '' : status + ' '}findings in session ${obs.sessionId}.`) + (sampled ? `\n${sampled}` : '');
      const p = page('findings', list, q);
      const body = p.items.flatMap((f) => (q.details || q.finding ? findingDetail(obs, f, !!q.details) : [`${f.id} ${f.severity.toUpperCase()} ${f.ruleId} ${f.status}${f.statusReason ? ` (${f.statusReason})` : ''} ×${f.occurrences} — ${f.title} — ${obs.actions.describe(f.association)}${alsoAfter(obs, f, f.association)} — ${f.evidenceIds.slice(0, 3).join(',')}`]));
      return `findings ${p.footer} (candidates are leads to verify, not confirmed defects)\n${body.join('\n')}${sampled ? `\n${sampled}` : ''}`;
    }
    case 'network': {
      const list = [...obs.requests.values()].filter((r) =>
        (r.tracked || (r.status ?? 0) >= 400 || !!r.failure) && (!q.path || r.path.includes(q.path) || r.url.includes(q.path)) &&
        (!q.batch || r.batchId === q.batch) && (!q.action || r.association.actionId === q.action || !!r.association.candidateActionIds?.includes(q.action)) &&
        (!q.finding || !!eng.findings.find((f) => f.id === q.finding)?.requestIds.includes(r.id)));
      const p = page('network', list, q);
      return `network ${p.footer}\n${p.items.map((r) => requestRow(obs, r) + (q.details && r.body ? `\n${networkBody(r)}` : '')).join('\n')}`;
    }
    case 'timeline': {
      type Row = { t: number; line: string; action?: string; batch?: string };
      const rows: Row[] = [];
      for (const b of obs.actions.batches) rows.push({ t: b.startedMs, batch: b.batchId, line: `${b.batchId} ${b.kind}${b.scope ? ` scope=${b.scope}` : ''}${b.ok === false ? ' ✗' : ''}` });
      for (const a of obs.actions.actions) rows.push({ t: a.startedMs, action: a.actionId, batch: a.batchId, line: `${a.actionId} ${a.label} ${a.ok === false ? '✗' : '✓'}${a.visual ? ` [aimed by point ${a.visual.x},${a.visual.y}${a.visual.to ? ` to ${a.visual.to.x},${a.visual.to.y}` : ''} of ${a.visual.frame}${a.visual.hit ? `: ${a.visual.hit}` : ''}; ${a.visual.refused ? `${a.visual.sent === 'uncertain' ? 'input may have run' : 'refused before input'} (${a.visual.refused})` : 'input sent'}]` : ''}${a.endedMs !== undefined ? ` (${ms(a.endedMs - a.startedMs)}, ${a.requests} requests)` : ''}` });
      for (const e of obs.store.all()) rows.push({ t: e.elapsedMs, action: e.action.actionId, batch: e.batchId, line: `  ${eventLine(e)}${actionTag(e)}` });
      const list = rows.filter((r) => (!q.batch || r.batch === q.batch) && (!q.action || r.action === q.action)).sort((a, b) => a.t - b.t);
      const p = page('timeline', list, q);
      return `timeline ${p.footer}${obs.store.dropped ? ` · ${obs.store.dropped} older events dropped` : ''}\n${p.items.map((r) => `+${String(Math.round(r.t)).padStart(6)}ms ${r.line}`).join('\n')}`;
    }
    case 'config':
      return `effective configuration\n${JSON.stringify(describeConfig(obs.cfg), null, 1)}`;
  }
}
