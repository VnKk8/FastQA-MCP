// The short fact lines that follow a step in an act result ("  ↳ …") and the page line of open. Each one replaces a
// call the agent would otherwise make (evidence, snapshot, a retry) and appears only when there is something to say.
import type { RequestRecord } from './observation/types.js';
import { shortPath } from './util/paths.js';
import type { SessionEvent } from './session.js';
import { deadClick, deadClickSent, deadSubmit, deadSubmitSeen, failed, type ActionEffects } from './quality/effects.js';

const q = JSON.stringify;
const clip = (s: string, n: number) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
export const FACT = '  ↳ ';

/** A short reason from a failed call's body, only when payload capture made the (sanitized) body available. */
export function reasonOf(r: RequestRecord): string | undefined {
  const j = r.body?.state === 'captured' ? r.body.json : undefined;
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  for (const k of ['error', 'message', 'title', 'code', 'reason']) {
    const v = o[k];
    if (typeof v === 'string' && v.trim()) return clip(v, 60);
    if (v && typeof v === 'object' && typeof (v as any).message === 'string') return clip((v as any).message, 60);
  }
  return undefined;
}

/**
 * Calls of one route as a result names them: "POST /items/7", the path they were all sent to, or "POST /items/{id}" when
 * their paths differ (the caller then says how many paths). A path is never shown with numbers the page did not send.
 */
export function callName(g: RequestRecord[]): string {
  const r = g[0];
  return g.every((x) => x.path === r.path) ? `${r.method} ${shortPath(r.path, r.route)}` : `${r.method} ${r.route}`;
}

/** A dialog, download or file picker, as the agent reads it. */
export function eventText(ev: SessionEvent): string {
  if (ev.kind === 'download') return `download ${q(ev.text)} started`;
  if (ev.kind === 'picker') return 'a file picker opened (use the upload step)';
  if (ev.type === 'beforeunload') return 'the page asked before leaving (beforeunload); accepted';
  // the page's message in quotes, then what happened to the dialog, once
  const fate = ev.handled === 'accepted' ? 'was accepted as armed' : ev.handled === 'dismissed' ? 'was dismissed as armed'
    : ev.handled === 'unexpected' ? 'was dismissed: not the expected dialog' : 'was dismissed';
  return `${ev.type} ${q(ev.text)} ${fate}`;
}

/**
 * What one action did, in one line; undefined when there is nothing worth a line. `own`: the dialogs, downloads and
 * pickers of this step itself. `gone`: messages that went away in its window or right after it.
 */
export function effectLine(e: ActionEffects, own: SessionEvent[], gone: Set<string>): string | undefined {
  const parts: string[] = [];
  // requests: identical ones grouped, failed ones first; document navigations only when they failed (the navigation
  // itself is said below)
  const shown = e.requests.filter((r) => !r.navigation || failed(r));
  // grouped by route ("/items/{id}"), so that ten calls of one kind are one entry; each is said by the path it was sent
  // to, and a group of different paths by its route and how many paths it holds, never as a path the page sent
  const groups = new Map<string, RequestRecord[]>();
  const outcome = (r: RequestRecord) => String(r.status ?? (r.aborted ? 'aborted' : r.failure ? 'failed' : 'pending'));
  for (const r of shown) {
    const k = `${r.method} ${r.route} ${outcome(r)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const list = [...groups.values()].sort((a, b) => Number(b.some(failed)) - Number(a.some(failed)));
  for (const g of list.slice(0, 3)) {
    const r = g[0];
    const reason = reasonOf(r);
    const ms = r.endedMs !== undefined || r.responseMs !== undefined ? Math.round((r.responseMs ?? r.endedMs!) - r.startedMs) : undefined;
    const paths = new Set(g.map((x) => x.path)).size;
    parts.push(g.length > 1 ? `${callName(g)} ${outcome(r)} ×${g.length}${paths > 1 ? ` (${paths} different paths)` : ''}` : `${callName(g)} ${outcome(r)}${reason ? ` ${q(reason)}` : ''}${ms !== undefined ? ` ${ms}ms` : ''}`);
  }
  if (list.length > 3) parts.push(`+${list.length - 3} more calls`);
  // another window is acted on: said as that (exec.ts where), not as an address the page went to
  if (e.windowNote) parts.push(e.windowNote);
  else {
    if (e.navigatedTo) parts.push(`→ ${e.navigatedTo}`);
    if (e.newPage) parts.push('a new window opened');
  }
  for (const ev of own.slice(0, 3)) parts.push(eventText(ev));
  const p = e.probe;
  if (p) {
    const seen = new Set<string>();
    for (const m of p.messages.filter((m) => gone.has(m.id))) {
      if (seen.has(m.text) || seen.size >= 2) continue;
      seen.add(m.text); parts.push(`${m.kind} ${q(m.text)} came and went`);
    }
    if (p.invalid.length && !e.requests.length && !e.navigatedTo) {
      const fields = p.invalid.slice(0, 4).map((f) => `${q(f.name || 'unnamed field')} (${f.message})`).join(', ');
      parts.push(`nothing sent: the browser blocked the form. Invalid: ${fields}${p.invalid.length > 4 ? `, +${p.invalid.length - 4} more` : ''}`);
    }
  }
  const unsent = deadSubmit(e);
  if (unsent) parts.push(`the form was not sent and nothing says why: ${deadSubmitSeen(unsent)}`);
  if (deadClick(e)) { const s = deadClickSent(e); parts.push(`no effect within ${e.watchedMs}ms: ${s.none}, no page change${s.meanwhile}`); }
  return parts.length ? FACT + parts.join(' · ') : undefined;
}

/**
 * An error message that the page ties to one field: its words, the field's ref when it had one as the message was read
 * ('' on a page just loaded) and the id the next listing gives back on the field's line (SnapItem.tie).
 */
/** `described`: not a recognized error message but what aria-describedby names on a field the page marks invalid (it may be help text). */
/** `label`: the field's label as the probe read it with the message, when the field had no ref then (ProbeMessage.label). */
/** `now`: a description (aria-describedby) of a field the page does not mark invalid, that came with the step (ProbeData.hinted). */
export interface Tied { text: string; ref: string; id: string; described?: true; now?: true; label?: string }
/** a label the probe sent, as data from the page: text only, on one line, cut as the listing cuts a name */
const labelled = (l: unknown): { label?: string } => { const s = typeof l === 'string' ? clip(l, 60) : ''; return s ? { label: s } : {}; };

/**
 * The error messages an action brought that the page ties to one field: from its own window and the gap after it, each
 * pair once. Only what the probe already told (ProbeMessage.field, fieldId): a message about a group of fields, about
 * the whole form or with another tone is not among them.
 */
/**
 * `back`: for a step that sent a form and got a page back: whether a label is the name of a control of the page the
 * form was sent from. Only then is a description of the page that came back (ProbeData.hinted, `back`) the form's own
 * field described anew; without it (another kind of step) such a pair is the next page's help text and is not said.
 */
export function tiedOf(e: ActionEffects, back?: (label: string, text: string) => boolean): Tied[] {
  const out: Tied[] = []; const seen = new Set<string>();
  for (const p of [e.probe, e.gap]) {
    if (!p) continue;
    for (const m of [...p.messages, ...(p.toned ?? [])]) {
      if (m.tone !== 'error' || typeof m.fieldId !== 'string' || !m.fieldId || typeof m.field !== 'string') continue;
      const text = clip(String(m.text ?? ''), 80);
      const key = `${m.fieldId}|${text}`;
      if (!text || seen.has(key) || out.length >= 12) continue;
      seen.add(key); out.push({ text, ref: m.field, id: m.fieldId, ...labelled(m.label) });
    }
    // what a field marked invalid points to (ProbeData.described): aria-errormessage is its error message, aria-describedby a description
    for (const d of Array.isArray(p.described) ? p.described : []) {
      if (!d || typeof d.fieldId !== 'string' || !d.fieldId || typeof d.field !== 'string') continue;
      const text = clip(String(d.text ?? ''), 80);
      const key = `${d.fieldId}|${text}`;
      if (!text || seen.has(key) || out.length >= 12) continue;
      seen.add(key); out.push({ text, ref: d.field, id: d.fieldId, ...(d.by === 'errormessage' ? {} : { described: true as const }), ...labelled(d.label) });
    }
    // what a field that is not marked is described by since this step (ProbeData.hinted): a description that came
    for (const h of Array.isArray(p.hinted) ? p.hinted : []) {
      if (!h || typeof h.fieldId !== 'string' || !h.fieldId || typeof h.field !== 'string' || (h.first && !h.back)) continue;
      if (h.back && !(back && typeof h.label === 'string' && back(h.label, String(h.text ?? '')))) continue;
      const text = clip(String(h.text ?? ''), 80);
      const key = `${h.fieldId}|${text}`;
      if (!text || seen.has(key) || out.length >= 12) continue;
      seen.add(key); out.push({ text, ref: h.field, id: h.fieldId, described: true as const, now: true as const, ...labelled(h.label) });
    }
  }
  // a field that has its error message does not get its help text beside it
  const firm = new Set(out.filter((x) => !x.described).map((x) => x.id));
  return out.filter((x) => !x.described || !firm.has(x.id));
}

/**
 * One line for them: 'the page gives "Enter a valid e-mail address." for "Full name"'. What the page showed and where,
 * not a verdict: whether the field is the right one is for the reader. `name`: the field as the listing names it, in
 * quotes, or undefined when it cannot be named: nothing is then said of that pair, and the message stays what it was,
 * text of the page. The same words under several fields are said once, with each field.
 */
export function tieLine(said: Tied[], name: (t: Tied) => string | undefined, redact: (t: string) => string = (t) => t, max = 4): string | undefined {
  const by = new Map<string, string[]>();
  for (const t of said) {
    if (t.described) continue;
    const n = name(t);
    if (!n) continue;
    const fields = by.get(t.text) ?? [];
    if (!fields.includes(n)) fields.push(n);
    by.set(t.text, fields);
  }
  if (!by.size) return undefined;
  const parts = [...by].slice(0, max).map(([text, fields]) => `${q(redact(text))} for ${fields.join(', ')}`);
  return `${FACT}the page gives ${parts.join(' · ')}${by.size > max ? ` (+${by.size - max} more)` : ''}`;
}

/**
 * One line for what fields the page marks invalid point to with aria-describedby: 'the page marks "E-mail" invalid,
 * described by "Enter a valid address."'. The page's words for that field: the reason it was refused or the field's help
 * text, and the line does not say which. A field that cannot be named is left out, as in tieLine.
 */
export function describedLine(said: Tied[], name: (t: Tied) => string | undefined, redact: (t: string) => string = (t) => t, max = 4): string | undefined {
  const by = new Map<string, string[]>();
  for (const t of said) {
    if (!t.described || t.now) continue;
    const n = name(t);
    if (!n) continue;
    const texts = by.get(n) ?? []; const said1 = q(redact(t.text));
    if (!texts.includes(said1)) texts.push(said1);
    by.set(n, texts);
  }
  if (!by.size) return undefined;
  const parts = [...by].slice(0, max).map(([n, texts]) => `${n} invalid, described by ${texts.join(' and ')}`);
  return `${FACT}the page marks ${parts.join(' · ')}${by.size > max ? ` (+${by.size - max} more)` : ''}`;
}

/**
 * One line for the descriptions that came for fields the page does not mark: 'the page now describes "Member" with
 * "The number of days must be between 1 and 14."'. The page ties the text to that field (aria-describedby) and it was
 * not so at the last look: that is all the line says. Whether the text is a refusal, a hint or guidance, and whether
 * the field is the right one, is for the reader. A field that cannot be named is left out, as in tieLine.
 */
export function nowLine(said: Tied[], name: (t: Tied) => string | undefined, redact: (t: string) => string = (t) => t, max = 4): string | undefined {
  const by = new Map<string, string[]>();
  for (const t of said) {
    if (!t.now) continue;
    const n = name(t);
    if (!n) continue;
    const texts = by.get(n) ?? []; const said1 = q(redact(t.text));
    if (!texts.includes(said1)) texts.push(said1);
    by.set(n, texts);
  }
  if (!by.size) return undefined;
  const parts = [...by].slice(0, max).map(([n, texts]) => `${n} with ${texts.join(' and ')}`);
  return `${FACT}the page now describes ${parts.join(' · ')}${by.size > max ? ` (+${by.size - max} more)` : ''}`;
}

/** Snapshot elements whose name is close to a target that matched nothing: "button \"Login\" e12". */
export function closest(target: string, lines: string[], max = 3): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1));
  const t = norm(target); const tw = words(target);
  if (!t) return [];
  const scored: Array<{ s: number; text: string }> = [];
  for (const l of lines) {
    const m = /^\s*(e\d+) (\S+) "((?:[^"\\]|\\.)*)"/.exec(l);
    if (!m) continue;
    const name = m[3]; const n = norm(name);
    if (!n) continue;
    let s = 0;
    if (n === t) s = 1;
    else if (n.includes(t) || t.includes(n)) s = 0.6 + 0.35 * Math.min(n.length, t.length) / Math.max(n.length, t.length);
    else {
      const nw = words(name); const common = [...tw].filter((w) => nw.has(w)).length;
      s = Math.max(common / Math.max(tw.size, nw.size, 1), 1 - lev(n, t) / Math.max(n.length, t.length));
    }
    if (s >= 0.5) scored.push({ s, text: `${m[2]} ${q(name)} ${m[1]}` });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.text);
}

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 20) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** A document that is no page (snapshot.ts): its type as the browser names it, and its first words when it is text. */
export interface RawDoc { type: string; text?: string; chars?: number }
export interface PageFacts { forms: number; fields: number; required: number; botCheck?: string; captcha: boolean; raw?: RawDoc }

/** What a raw document is, in a word: "JSON" for application/json and application/problem+json, "a PDF", "an image". */
export function rawKind(type: string): string {
  return /json/.test(type) ? 'JSON' : /xml/.test(type) ? 'XML' : /csv/.test(type) ? 'CSV' : type === 'text/plain' ? 'plain text'
    : type === 'application/pdf' ? 'a PDF' : /^image\//.test(type) ? 'an image' : /^(audio|video)\//.test(type) ? 'a media file' : /^text\//.test(type) ? 'text' : 'a file';
}
/**
 * The line a listing gives a raw document, after its title: what it is, that nothing on it can be acted on, how to leave
 * it, and its first words (redacted by the caller's `red`). A person who lands on one sees an answer meant for a script.
 */
export function rawLine(raw: RawDoc, red: (t: string) => string): string {
  const kind = rawKind(raw.type);
  const texty = /^(JSON|XML|CSV|plain text|text)$/.test(kind);
  const what = texty ? `raw ${kind} (${raw.type}), shown by the browser as text` : `${kind} (${raw.type}), shown by the browser itself`;
  const reads = !texty || raw.text === undefined ? '' : raw.text ? ` It reads: ${red(raw.text)}${(raw.chars ?? 0) > raw.text.length ? `… (${raw.chars} characters; a read step gives more)` : ''}` : ' It is empty.';
  return `document: ${what}: not a page of the application, nothing on it to act on (a back step returns to the page before it).${reads}`;
}

/**
 * The one line about a page that open adds, or '' when there is nothing to say. `ideas`: form test ideas available;
 * `examples`: a few of them with their values, not yet named in this session (see forms.ts).
 */
export function pageLine(f?: PageFacts, ideas = 0, examples = ''): string {
  if (!f) return '';
  if (f.botCheck) return `\n↳ bot check: this is not the site's own page (${q(f.botCheck)}). fastqa does not try to get past it`;
  const parts: string[] = [];
  if (f.forms) parts.push(`${f.forms} form${f.forms === 1 ? '' : 's'}, ${f.fields} field${f.fields === 1 ? '' : 's'} (${f.required} required)${ideas ? `, ${ideas} test idea${ideas === 1 ? '' : 's'} in evidence view "forms"${examples ? `, e.g. ${examples}` : ''}` : ''}`);
  if (f.captcha) parts.push('a captcha is shown (fastqa does not solve it)');
  return parts.length ? `\n↳ page: ${parts.join(' · ')}` : '';
}
