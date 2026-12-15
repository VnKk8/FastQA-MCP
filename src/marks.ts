/**
 * What the person decides about what failed (1.2.0). A failed check (an expect_ step) gets an id, C-1, the first time it
 * fails, and a count of how often it ran and failed in the session: the same check is the same kind, target and value on
 * the same page path. A QA finding keeps its own id (F-001). The person marks either as a bug, as expected (kept apart
 * from bugs) or as a question for the owner, with what should happen. A mark comes from the run view's buttons, from the
 * client's form (evidence {view: "review", ask: true}) or from the agent passing the person's words (evidence {mark}).
 * Where a mark came from is kept with it and said wherever it is shown (FQA-221): an answer in the client's form is the
 * person's own (the host asked them); a mark passed in a call (the agent, or the run view through its host) is said to
 * be passed as the person's, since FastQA cannot see who decided it.
 *
 * Bug reports are drawn from what the session recorded, in the usual shape: a title, the environment, the precondition,
 * steps to reproduce, the expected and the actual result, the evidence. Nothing in them is written by a model, nothing
 * is guessed: FastQA does not judge business impact, so the severity is left to the person, and a cause is never stated.
 */
import os from 'node:os';
import type { Step } from './session.js';
import { stepWords, targetWords } from './ui-view.js';

export type MarkAs = 'bug' | 'expected' | 'question';
export const MARK_KINDS: readonly MarkAs[] = ['bug', 'expected', 'question'];
/** by: "form" when the person answered the client's form (host-mediated), "call" when it was passed in a call (evidence {mark}). */
export interface Mark { as: MarkAs; note?: string; at: string; by?: 'form' | 'call' }
export interface FailedCheck {
  id: string;
  key: string;
  /** the check as it was given: run again with act {recheck} */
  step: Step;
  /** "Checked that the page shows "Total 44.50 €"" */
  sentence: string;
  /** "the page does not show "Total 44.50 €"" */
  failed: string;
  /** "The page shows "Total 44.50 €"" */
  expected: string;
  /** what the step said when it failed, the last time */
  actual: string;
  url: string;
  title: string;
  runs: number;
  fails: number;
  firstAt: string;
  lastAt: string;
  /** the screenshot taken at the last failure */
  shot?: string;
  /** the steps that led to it, in words (the recorded steps of the session up to it) */
  steps: string[];
}
/** What a check that ran said about the register: its id and counts, when it is one of the failed checks. */
export interface CheckRun { id: string; ok: boolean; runs: number; fails: number; first: boolean }

export const NOTE_MAX = 500;
const CHECKS_MAX = 200;
const KEYS_MAX = 2000;
export const STEPS_MAX = 15;

/** A page address without its query and fragment. */
export function pagePath(url: string): string {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url.split(/[?#]/)[0]; }
}

/** Query parameters that only say where a visit came from: they never make another page. */
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl)$/i;
/**
 * Where a check ran, as its identity reads it (FQA-219): the page with its query (the record ?id=101 is not ?id=102),
 * its parameters in one order and without tracking ones, and its fragment (a client-side route #/orders/7).
 */
export function checkPlace(url: string): string {
  try {
    const u = new URL(url);
    const params = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = params.length ? '?' + new URLSearchParams(params).toString() : '';
    return u.origin + u.pathname + query + (u.hash.length > 1 ? u.hash : '');
  } catch { return url; }
}

/**
 * The key that makes two runs the same check: what it checked (kind, target, value, exact, the frame and the container
 * it looked in) and where (checkPlace). The same check on another record or route is another check, with its own id
 * and counts: one failure on ?id=101 and one on ?id=102 is not "failed 2 of 2".
 */
export function checkKey(step: Pick<Step, 'do' | 'target' | 'value'> & { exact?: boolean; frame?: string | string[]; within?: string }, target: string | undefined, url: string): string {
  return JSON.stringify([step.do, target ?? null, step.value ?? null, checkPlace(url), step.exact ? 1 : 0, step.frame ?? null, step.within ?? null]);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The check when it failed, in words: "the page does not show "Total 44.50 €"". */
export function failedWords(kind: string, target: string | undefined, value: string | undefined, names: Map<string, string>): string {
  const T = target !== undefined ? targetWords(target, names) : 'the page';
  const V = JSON.stringify(value ?? '');
  switch (kind) {
    case 'expect_text': return `${T} does not show ${V}`;
    case 'expect_no_text': return `${T} shows ${V}`;
    case 'expect_url': return `the address is not ${V}`;
    case 'expect_title': return `the title is not ${V}`;
    case 'expect_value': return `${T} does not hold ${V}`;
    case 'expect_visible': return `${T} is not visible`;
    case 'expect_hidden': return `${T} is not hidden`;
    case 'expect_enabled': return `${T} is not enabled`;
    case 'expect_disabled': return `${T} is not disabled`;
    case 'expect_count': return `there are not ${value ?? ''} ${T}`;
    case 'expect_request': return `${target ? JSON.stringify(target) : 'a request'} did not answer ${value ?? ''}`.trim();
    case 'expect_no_errors': return 'the page had errors';
    case 'expect_accessible': return 'the accessibility check found problems';
    default: return `${stepWords(kind, target, value, names).replace(/^Checked that /, '')}: not so`;
  }
}

/** What should hold, as a sentence: "The page shows "Total 44.50 €"". */
export const expectedWords = (sentence: string) => cap(sentence.replace(/^Checked that /, '').replace(/^Checked /, ''));

/** A step in the words of steps to reproduce: "Clicked "Save" (button)" → "Click "Save" (button)". */
const IMPERATIVE: Array<[RegExp, string]> = [
  [/^Opened /, 'Open '], [/^Clicked /, 'Click '], [/^Double-clicked /, 'Double-click '], [/^Right-clicked /, 'Right-click '],
  [/^Hovered over /, 'Hover over '], [/^Filled /, 'Fill '], [/^Typed /, 'Type '], [/^Pressed /, 'Press '], [/^Chose /, 'Choose '],
  [/^Ticked /, 'Tick '], [/^Unticked /, 'Untick '], [/^Waited /, 'Wait '], [/^Read /, 'Read '], [/^Went back/, 'Go back'],
  [/^Scrolled /, 'Scroll '], [/^Swiped /, 'Swipe '], [/^Uploaded /, 'Upload '], [/^Answered /, 'Answer '], [/^Cookie banner: /, 'Cookie banner: '],
  [/^Checked that /, 'Check that '], [/^Checked /, 'Check '],
];
export function imperative(sentence: string): string {
  for (const [re, to] of IMPERATIVE) if (re.test(sentence)) return sentence.replace(re, to);
  return sentence;
}

/** Where a mark came from, in words: the person in the client's form, or passed in a call as theirs (FQA-221). */
export const markOrigin = (m: Mark) => (m.by === 'form' ? "by the person in the client's form" : "as the call said (FastQA did not see who decided)");
/** The person's mark in words, for the review and the reports, with where it came from. */
export const markWords = (m: Mark | undefined) => !m ? 'not marked' : m.as === 'bug' ? `marked a bug ${markOrigin(m)}` : m.as === 'expected' ? `marked expected ${markOrigin(m)}` : `a question for the owner (not sure), ${markOrigin(m)}`;
const times = (fails: number, runs: number) => `failed ${fails} of ${runs} time${runs === 1 ? '' : 's'} in this session`;

export class Marks {
  readonly checks = new Map<string, FailedCheck>();
  readonly marks = new Map<string, Mark>();
  private counts = new Map<string, { runs: number; fails: number; id?: string }>();
  private n = 0;
  /** the line that says where the person marks what failed: once a session */
  hinted = false;
  /** the window size at the last failure, for the reports' environment (the browser may be closed when they are written) */
  viewport?: string;
  /**
   * Marks the agent has not read in a result yet: a mark from the run view goes to the panel, not to the model, and not
   * every host passes on what a panel tells it (ui/update-model-context). The next act says them, once.
   */
  private unsaid: string[] = [];
  /** ids this process marked or unmarked since it last wrote the review file: what a save puts over a newer file */
  readonly changed = new Set<string>();
  takeUnsaid(): string { const s = this.unsaid.splice(0); return s.length ? `↳ marked since the last result: ${s.join(', ')}` : ''; }
  forgetUnsaid(): void { this.unsaid = []; }

  /** What another server process can read and mark: a host may send the panel's calls to another process (Claude Desktop). */
  dump(): { n: number; viewport?: string; checks: FailedCheck[]; marks: Record<string, Mark> } {
    return { n: this.n, ...(this.viewport ? { viewport: this.viewport } : {}), checks: [...this.checks.values()].map(c => ({ ...c, key: '', url: pagePath(c.url),
      steps: c.steps.map(s => s.replace(/https?:\/\/[^\s"]+/g, pagePath)),
    })), marks: Object.fromEntries(this.marks) };
  }
  static from(f: { n?: number; viewport?: string; checks?: FailedCheck[]; marks?: Record<string, Mark> }): Marks {
    const m = new Marks();
    m.n = f.n ?? 0; m.viewport = f.viewport;
    for (const c of f.checks ?? []) m.checks.set(c.id, c);
    for (const [k, v] of Object.entries(f.marks ?? {})) if (MARK_KINDS.includes(v?.as)) m.marks.set(k, v);
    m.synced = { ...(f.marks ?? {}) };
    return m;
  }
  /** The marks as the file held them when this process last read or wrote it. */
  private synced: Record<string, Mark> = {};
  /** The file now holds these marks (this process just wrote them). */
  markSynced(): void { this.synced = Object.fromEntries(this.marks); this.changed.clear(); }
  /**
   * The marks another process kept: what changed in the file since this process last read or wrote it stands, and is
   * said in the next result. A mark this process made and has not written yet is never undone by an older file.
   */
  adoptMarks(kept: Record<string, Mark>): void {
    const before = this.synced; this.synced = { ...kept };
    for (const id of new Set([...Object.keys(before), ...Object.keys(kept)])) {
      if (this.changed.has(id)) continue;
      if (JSON.stringify(before[id]) === JSON.stringify(kept[id])) continue;
      const now = kept[id];
      this.unsaid = this.unsaid.filter((s) => !s.startsWith(`${id} `));
      if (now && MARK_KINDS.includes(now.as)) { this.marks.set(id, now); this.unsaid.push(`${id} ${now.as}${now.note ? ` (${JSON.stringify(now.note)})` : ''}`); }
      else { this.marks.delete(id); this.unsaid.push(`${id} not marked any more`); }
    }
  }

  /**
   * A check ran: counted under its key. A failure gets an id the first time; a check that has one is updated (its
   * counts, and on a failure what it said, its page and screenshot). Returns its run when it is one of the failed checks.
   */
  ran(key: string, ok: boolean, make: () => Omit<FailedCheck, 'id' | 'key' | 'runs' | 'fails' | 'firstAt' | 'lastAt'>): CheckRun | undefined {
    const c = this.counts.get(key) ?? { runs: 0, fails: 0 };
    c.runs++; if (!ok) c.fails++;
    this.counts.delete(key); this.counts.set(key, c);
    if (this.counts.size > KEYS_MAX) { const old = this.counts.keys().next().value as string; if (!this.counts.get(old)?.id) this.counts.delete(old); }
    const known = c.id ? this.checks.get(c.id) : undefined;
    if (known) {
      known.runs = c.runs; known.fails = c.fails;
      if (!ok) { const x = make(); known.actual = x.actual; known.url = x.url; known.title = x.title; known.shot = x.shot ?? known.shot; known.steps = x.steps; known.lastAt = new Date().toISOString(); }
      return { id: known.id, ok, runs: c.runs, fails: c.fails, first: false };
    }
    if (ok || this.checks.size >= CHECKS_MAX) return undefined;
    const id = `C-${++this.n}`; c.id = id;
    const now = new Date().toISOString();
    this.checks.set(id, { id, key, runs: c.runs, fails: c.fails, firstAt: now, lastAt: now, ...make() });
    return { id, ok, runs: c.runs, fails: c.fails, first: true };
  }

  /** The line a check's run adds to the result, under the steps. */
  runLine(r: CheckRun): string {
    if (r.ok) return `↳ ${r.id} passed this time · ${times(r.fails, r.runs)}`;
    if (!this.hinted) { this.hinted = true; return `↳ ${r.id} · ${times(r.fails, r.runs)} · evidence {view: "review"} lists what failed, for the person to mark (bug, expected, not sure)`; }
    return `↳ ${r.id} · ${times(r.fails, r.runs)}`;
  }

  /**
   * The person's mark: `none` takes it back. `known` says whether an id other than a failed check's (a QA finding) is
   * one of the session's. Returns the line of the result, and whether it was taken.
   */
  mark(id: string, as: MarkAs | 'none', note: string | undefined, known: (id: string) => boolean, by: 'form' | 'call' = 'call'): { ok: boolean; line: string } {
    if (!/^(C-\d{1,4}|F-\d{3,6})$/.test(id)) return { ok: false, line: `${JSON.stringify(id)} is not an id of a failed check (C-1) or a QA finding (F-001). Nothing was marked.` };
    if (!(this.checks.has(id) || (id.startsWith('F-') && known(id)))) return { ok: false, line: `No ${id} in this session. Nothing was marked.` };
    if (as === 'none') {
      const had = this.marks.delete(id);
      if (had) { this.unsaid.push(`${id} not marked any more`); this.changed.add(id); }
      return { ok: true, line: had ? `${id}: the mark is taken back, it is not marked.` : `${id} was not marked.` };
    }
    if (!MARK_KINDS.includes(as)) return { ok: false, line: `A mark is bug, expected, question or none, not ${JSON.stringify(as)}. Nothing was marked.` };
    const n = note?.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
    this.marks.set(id, { as, ...(n ? { note: n } : {}), at: new Date().toISOString(), by });
    this.changed.add(id);
    this.unsaid = this.unsaid.filter((s) => !s.startsWith(`${id} `));
    this.unsaid.push(`${id} ${as}${n ? ` (${JSON.stringify(n)})` : ''}`);
    return { ok: true, line: `${id} ${markWords(this.marks.get(id))}${n ? `: ${JSON.stringify(n)}` : ''}.` };
  }
}

/** A QA finding as the review and the reports read it. */
export interface FindingItem { id: string; title: string; expected?: string; actual: string; occurrences: number; severity: string; confidence: string }
/** One line of the review: a failed check or a QA finding, with the person's mark. */
export interface ReviewItem { id: string; kind: 'check' | 'finding'; title: string; count: string; mark?: Mark }
export interface ScopeItem { n: number; text: string; state: 'open' | 'run' | 'passed' | 'failed' }

export function reviewItems(m: Marks, findings: FindingItem[]): ReviewItem[] {
  const checks: ReviewItem[] = [...m.checks.values()].map((c) => ({ id: c.id, kind: 'check', title: `${c.title ? `${JSON.stringify(c.title)}: ` : ''}${c.failed}`, count: `failed ${c.fails} of ${c.runs}`, mark: m.marks.get(c.id) }));
  const qa: ReviewItem[] = findings.map((f) => ({ id: f.id, kind: 'finding', title: f.title, count: f.occurrences > 1 ? `seen ${f.occurrences} times` : 'seen once', mark: m.marks.get(f.id) }));
  return [...checks, ...qa];
}

/** The review as the agent reads it (evidence {view: "review"}). */
export function reviewText(items: ReviewItem[], scope: ScopeItem[] | undefined): string {
  if (!items.length && !scope?.length) return 'review: nothing failed in this session and no QA finding is a candidate. Nothing to mark.';
  const by = (as: MarkAs | undefined) => items.filter((i) => i.mark?.as === as);
  const open = items.filter((i) => !i.mark);
  const nChecks = items.filter((i) => i.kind === 'check').length; const nQa = items.length - nChecks;
  const head = `review: ${nChecks} failed check${nChecks === 1 ? '' : 's'}, ${nQa} QA finding${nQa === 1 ? '' : 's'} · marked ${by('bug').length} bug${by('bug').length === 1 ? '' : 's'}, ${by('expected').length} expected, ${by('question').length} question${by('question').length === 1 ? '' : 's'} · not marked ${open.length}`;
  const line = (i: ReviewItem, word: string) => `${word.padEnd(10)} ${i.id} ${i.title} · ${i.count}${i.mark ? ` · ${i.mark.by === 'form' ? 'the person, in the form' : 'passed in a call'}` : ''}${i.mark?.note ? ` · note: ${JSON.stringify(i.mark.note)}` : ''}`;
  const out = [head,
    ...by('bug').map((i) => line(i, 'bug')), ...by('question').map((i) => line(i, 'question')), ...by('expected').map((i) => line(i, 'expected')), ...open.map((i) => line(i, 'not marked'))];
  if (scope?.length) {
    const left = scope.filter((s) => s.state === 'open');
    const v = (s: ScopeItem['state']) => scope.filter((x) => x.state === s).length;
    const verdicts = [v('passed') ? `${v('passed')} passed` : '', v('failed') ? `${v('failed')} failed` : ''].filter(Boolean).join(', ');
    out.push(`scope: ${scope.length - left.length} of ${scope.length} run${verdicts ? ` (${verdicts})` : ''}${left.length ? ` · not run: ${left.map((s) => `${s.n} ${JSON.stringify(s.text.length > 60 ? s.text.slice(0, 59) + '…' : s.text)}`).join(', ')}` : ''}`);
  }
  if (open.length) out.push('↳ the person marks them: evidence {mark: {id, as: "bug" | "expected" | "question", note}}, or evidence {view: "review", ask: true} asks them in the client\'s form');
  if (by('bug').length) out.push(`↳ bug reports for what is marked a bug: evidence {view: "review", report: true}`);
  return out.join('\n');
}

/** Failures one form asks about at most: the rest are said to be left. */
export const FORM_MAX = 20;
const FORM_CHOICES = ['bug', 'expected', 'not sure', 'skip'];
/** The form a client that asks shows the person: one choice per failure not marked yet, and a note. */
export function reviewForm(items: ReviewItem[]): { form: Record<string, unknown>; ids: string[] } {
  const open = items.filter((i) => !i.mark).slice(0, FORM_MAX);
  const properties: Record<string, unknown> = {};
  for (const i of open) properties[i.id] = { type: 'string', title: `${i.id} ${i.title} · ${i.count}`.slice(0, 240), enum: FORM_CHOICES };
  properties.note = { type: 'string', title: 'Anything to tell the agent (it goes with what you are not sure of)', maxLength: NOTE_MAX };
  return { ids: open.map((i) => i.id), form: { mode: 'form', message: 'Mark what failed in this session: a bug, expected, or not sure (a question for the owner). Skip what you do not know.', requestedSchema: { type: 'object', properties } } };
}
/** The form's answer as marks (untrusted: only the ids asked about, only the choices given, the note bounded). */
export function marksFromForm(reply: unknown, ids: string[]): { declined: boolean; marks: Array<{ id: string; as: MarkAs; note?: string }> } {
  const o = (reply ?? {}) as { action?: unknown; content?: unknown };
  if (o.action !== 'accept' || !o.content || typeof o.content !== 'object') return { declined: true, marks: [] };
  const c = o.content as Record<string, unknown>;
  const note = typeof c.note === 'string' ? c.note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) : '';
  const out: Array<{ id: string; as: MarkAs; note?: string }> = [];
  for (const id of ids) {
    const as: MarkAs | undefined = c[id] === 'bug' ? 'bug' : c[id] === 'expected' ? 'expected' : c[id] === 'not sure' ? 'question' : undefined;
    if (as) out.push({ id, as });
  }
  // the note goes with what the person is not sure of; when nothing is, with the bugs
  const to: MarkAs = out.some((m) => m.as === 'question') ? 'question' : 'bug';
  return { declined: false, marks: note ? out.map((m) => (m.as === to ? { ...m, note } : m)) : out };
}

/** What a report says about where and how it was found. */
export interface ReportContext { browser: string; viewport: string; when: string; fastqa: string; session: string; failedRequests: number; consoleErrors: number }
export interface Report { id: string; title: string; fields: Array<[string, string]>; steps: string[]; markdown: string }

export const systemWords = () => `${({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[process.platform] ?? process.platform} ${os.release()}`;

function draw(id: string, title: string, fields: Array<[string, string]>, steps: string[], sections: Array<[string, string]>): Report {
  const top = fields.filter(([k]) => ['Severity', 'Status', 'Reproduced', 'Environment', 'Found with'].includes(k));
  const md = [`# ${title}`, '', `- **ID:** ${id}`, ...top.map(([k, v]) => `- **${k}:** ${v}`), '',
    ...sections.flatMap(([h, body]) => h === 'Steps to reproduce'
      ? [`## ${h}`, ...steps.map((s, i) => `${i + 1}. ${s}`), '']
      : [`## ${h}`, body, '']),
  ].join('\n');
  return { id, title, fields, steps, markdown: md };
}

/** A failed check's bug report. */
export function checkReport(c: FailedCheck, m: Mark | undefined, ctx: ReportContext): Report {
  const title = `${c.title || c.url}: ${c.failed}`;
  const steps = [...c.steps.slice(-STEPS_MAX).map(imperative), imperative(c.sentence)];
  const env = `${c.url} · ${ctx.browser} · window ${ctx.viewport} · ${systemWords()} · ${ctx.when}`;
  const evidence = [c.shot ? `Screenshot at the failure: ${c.shot}` : 'No screenshot (artifacts.screenshots is off)', `Failed requests in the session: ${ctx.failedRequests || 'none'}`, `Console errors in the session: ${ctx.consoleErrors || 'none'}`];
  const notes = [...(m?.note ? [`${m.by === 'form' ? 'From the person' : 'Note with the mark'}: ${m.note}`] : []), ...(c.steps.length > STEPS_MAX ? [`${c.steps.length - STEPS_MAX} earlier steps of the session are left out of the steps above.`] : []), 'The cause was not checked.'];
  const fields: Array<[string, string]> = [
    ['Severity', 'not set: FastQA does not judge business impact, set it in your tracker'],
    ['Status', markWords(m)],
    ['Reproduced', times(c.fails, c.runs)],
    ['Environment', env],
    ['Found with', `FastQA ${ctx.fastqa} · session ${ctx.session}`],
    ['Precondition', `Started at ${c.steps.length ? stripOpen(c.steps[0]) : c.url} in FastQA's browser`],
    ['Expected', c.expected],
    ['Actual', c.actual],
    ['Evidence', evidence.join(' · ')],
    ['Notes', notes.join(' ')],
  ];
  return draw(c.id, title, fields, steps, [
    ['Precondition', fields[5][1] + '.'], ['Steps to reproduce', ''], ['Expected result', c.expected], ['Actual result', c.actual],
    ['Evidence', evidence.map((e) => `- ${e}`).join('\n')], ['Notes', notes.map((n) => `- ${n}`).join('\n')],
  ]);
}

/** A QA finding's bug report: its steps are the actions that led to it (the observation layer's log). */
export function findingReport(f: FindingItem, m: Mark | undefined, ctx: ReportContext & { url: string; steps: string[] }): Report {
  const title = f.title;
  const steps = ctx.steps.slice(-STEPS_MAX);
  const env = `${ctx.url} · ${ctx.browser} · window ${ctx.viewport} · ${systemWords()} · ${ctx.when}`;
  const evidence = [`Seen ${f.occurrences} time${f.occurrences === 1 ? '' : 's'} in the session`, `FastQA's estimate: ${f.severity} impact, ${f.confidence} confidence (an estimate, not a severity)`];
  const notes = [...(m?.note ? [`${m.by === 'form' ? 'From the person' : 'Note with the mark'}: ${m.note}`] : []), 'The association with the steps is in time, not proof of cause; the cause was not checked.'];
  const fields: Array<[string, string]> = [
    ['Severity', 'not set: FastQA does not judge business impact, set it in your tracker'],
    ['Status', markWords(m)],
    ['Reproduced', `seen ${f.occurrences} time${f.occurrences === 1 ? '' : 's'}, not replayed`],
    ['Environment', env],
    ['Found with', `FastQA ${ctx.fastqa} · session ${ctx.session}`],
    ['Precondition', `Started at ${steps.length ? stripOpen(steps[0]) : ctx.url} in FastQA's browser`],
    ['Expected', f.expected ?? 'not stated by the check'],
    ['Actual', f.actual],
    ['Evidence', evidence.join(' · ')],
    ['Notes', notes.join(' ')],
  ];
  return draw(f.id, title, fields, steps, [
    ['Precondition', fields[5][1] + '.'], ['Steps to reproduce', ''], ['Expected result', fields[6][1]], ['Actual result', f.actual],
    ['Evidence', evidence.map((e) => `- ${e}`).join('\n')], ['Notes', notes.map((n) => `- ${n}`).join('\n')],
  ]);
}
const stripOpen = (s: string) => s.replace(/^(Open|Opened) /, '');

/** One file with every report, in the order given. */
export const allReports = (rs: Report[], head: string) => [`# ${head}`, '', ...rs.map((r) => `- ${r.id}: ${r.title}`), '', ...rs.map((r) => r.markdown.replace(/^# /, '## ').replace(/\n## /g, '\n### '))].join('\n');
