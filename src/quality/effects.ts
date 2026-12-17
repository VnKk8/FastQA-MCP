// What one action did, gathered when its batch ends. The QA rules (engine.ts) and the fact lines the agent reads
// (facts.ts) both judge from this, so a finding and the line next to its step never disagree.
import type { ActionRecord, RequestRecord } from '../observation/types.js';
import type { ProbeData } from '../probe.js';
import type { SessionEvent } from '../session.js';

export interface ActionEffects {
  action: ActionRecord;
  /** first-party fetch / XHR / document requests attributed to this action (not ambiguous ones), as known at judgement */
  requests: RequestRecord[];
  /** a key per request (method, URL and body hash), for repeated identical submissions; never the body itself */
  bodyKey: (r: RequestRecord) => string;
  /** the page's URL changed (redacted path), or undefined */
  navigatedTo?: string;
  newPage: boolean;
  /** another window is acted on since the action (one the page opened, or the one left when a window closed): said in place of an address */
  windowNote?: string;
  /** dialogs, downloads and file pickers during the action and until the next action that is watched */
  events: SessionEvent[];
  /** the action's own window, from its start until it settled; undefined when no probe could be read */
  probe?: ProbeData;
  /** from the end of its own window until the next watched action started (or the batch ended) */
  gap?: ProbeData;
  /** everything after its own window until the judgement (the gap and later windows) */
  after?: ProbeData;
  /** the window that ended when this action started: what was already on the page */
  before?: ProbeData;
  /** the latest window of this action (its own, or the gap until the next action): never a later action's window */
  last?: ProbeData;
  /** how long the action was watched for "no effect", in ms */
  watchedMs: number;
  /**
   * The other requests that started from the action's start until it was judged (images, scripts, beacons, calls to
   * other sites, calls to the site not tied to it alone), read only for a click that looks dead: never "no request"
   * when one was sent, and never dead when it may have sent a call to the site
   */
  others?: () => RequestRecord[];
}

/** What the rules may ask the observer while judging, answered from its indexes (never by scanning the history). */
export interface Judging {
  /** the page sent a request with the same identity (method, URL, body) again after this one: a retry */
  sentAgain(r: RequestRecord): boolean;
  /** an explicit assertion or an expected-response policy declared this failure expected (a negative test) */
  expected(r: RequestRecord): boolean;
  /** some first-party call that started at or after this time failed, whatever action it belongs to (also background) */
  failedSince?(ms: number): boolean;
}

/** Steps whose page-side effects are read with the probe. */
export const PROBED = /^(click|dblclick|rightclick|drag|press|select|check|uncheck|upload)$/;
const READ = /^(GET|HEAD|OPTIONS)$/;
/** a submission: a first-party call that is not a read and not a page navigation */
const submission = (r: RequestRecord) => !READ.test(r.method) && !r.navigation;
/**
 * What the person sent with the action: its submissions up to the moment the action began to load another page. The
 * calls a page makes while it loads (statistics, a heartbeat) are that page's own: a click on a link that loads a page
 * which then posts twenty times submitted nothing, and a notice on that page answers nothing the person did.
 */
const sent = (e: Pick<ActionEffects, 'requests'>, left = leftAt(e)): RequestRecord[] => e.requests.filter((r) => submission(r) && r.startedMs < left);
/** When the action began to load another page: the first request of that page's own document. Infinity: it loaded none. */
const leftAt = (e: Pick<ActionEffects, 'requests'>): number => {
  let left = Infinity;
  for (const r of e.requests) if (r.main && r.startedMs < left) left = r.startedMs;
  return left;
};

export const failed = (r: RequestRecord) => (r.status !== undefined && r.status >= 400) || (!!r.failure && !r.aborted);
/** the call has an outcome: a status, or a transport failure / abort */
const settled = (r: RequestRecord) => r.status !== undefined || !!r.failure;

/** The failed first-party calls of the action, documents included (an error page is still a failure). Failures first. */
export function failures(e: ActionEffects): RequestRecord[] {
  return e.requests.filter((r) => failed(r) && !/favicon/.test(r.path));
}

const told = (p?: ProbeData) => !!p && (p.messages.length > 0 || p.texts.length > 0 || p.invalid.length > 0 || p.marked > 0 || p.changed);

/** Anything the person would notice, from the action until the judgement. undefined: no probe, no judgement. */
export function feedback(e: ActionEffects): boolean | undefined {
  if (e.navigatedTo || e.newPage || e.events.length) return true;
  if (!e.probe) return undefined;
  return told(e.probe) || told(e.after);
}

/**
 * Failed submissions the person was not told about. Reads (GET) are left out: pages retry them, often seconds later.
 * So is a submission the page sent again with the same identity (a retry in progress); an unknown body is never a retry.
 * `sentAgain` comes from the observer's index; a list of requests is still accepted (tests, older callers).
 */
export function silentFailures(e: ActionEffects, sentAgain: Judging['sentAgain'] | Iterable<RequestRecord>): RequestRecord[] {
  if (!PROBED.test(e.action.do) || feedback(e) !== false) return [];
  const again = typeof sentAgain === 'function' ? sentAgain : retriedIn([...sentAgain], e.bodyKey);
  return failures(e).filter((r) => submission(r) && r.association.confidence !== 'ambiguous' && !again(r));
}
function retriedIn(all: RequestRecord[], key: (r: RequestRecord) => string) {
  return (r: RequestRecord) => {
    const k = key(r);
    return !!k && !k.startsWith('unknown:') && all.some((x) => x !== r && x.method === r.method && key(x) === k && x.startedMs > r.startedMs);
  };
}

const changedIn = (p?: ProbeData) => !!p && (p.mutations > 0 || p.scrolled || p.changed || p.invalid.length > 0 || p.messages.length > 0 || p.texts.length > 0 || p.marked > 0);

/**
 * A click on a button or link that did nothing at all while it was watched: no call to the site, no navigation, no DOM change,
 * no change to form values or popovers, no dialog, download, file picker or scroll. Links that leave the page by other
 * means (download, mailto:, tel:, blob:) and same-page links are never judged.
 */
export function deadClick(e: ActionEffects): boolean {
  const p = e.probe;
  if (!p || !/^(click|dblclick)$/.test(e.action.do) || !p.click) return false;
  const c = p.click;
  if (c.download || /^(#|mailto:|tel:|sms:|blob:|data:)/i.test(c.href) || c.type === 'reset') return false;
  const control = c.tag === 'button' || ['button', 'link', 'menuitem'].includes(c.role)
    || (c.tag === 'input' && ['submit', 'button', 'image'].includes(c.type))
    || (c.tag === 'a' && !!c.href);
  if (!control) return false;
  // a canvas draws what it does: a click that changed its picture changes nothing the document or the network shows,
  // so a canvas that carries a role is not judged by them (a click that did nothing there cannot be told from one that did)
  if (c.tag === 'canvas') return false;
  // a filled form that was not sent is said as that (deadSubmit), not as a click without effect
  if (deadSubmit(e)) return false;
  return !e.requests.length && !e.navigatedTo && !e.newPage && !e.events.length && !changedIn(p) && !changedIn(e.gap)
    && !(e.others?.() ?? []).some((r) => mayBeOwn(r, e.action.actionId));
}

/**
 * A form that held values was submitted by a click, and nothing came of it that a person or a server could notice: no
 * request that could carry it, no navigation, no dialog; the form is still there with its values, the text of the page
 * is what it was, and no field is marked invalid. Fields that only changed their look are counted (`styled`): a
 * highlight without words. Returned as the form was last seen; undefined when the page answered in any way, when it
 * shows other text for any reason (a page that keeps changing is never judged), and for a form the page took away.
 */
/**
 * A form went out and nothing refused it: a request of the site that did not fail, or the page went on; no field was
 * marked, the browser blocked nothing, and no message of the page reads as an error or a warning. Not "accepted": what
 * the server made of it is not known. Only then is a form asked for further checks (forms.ts).
 */
export function formSent(e: ActionEffects): boolean {
  for (const p of [e.probe, e.gap]) {
    if (!p) continue;
    if (p.invalid.length || p.marked) return false;
    if (p.messages.some((m) => m.tone && m.tone !== 'success') || p.toned?.some((t) => t.tone !== 'success')) return false;
  }
  if (e.requests.some(failed)) return false;
  return !!e.navigatedTo || e.requests.some((r) => r.firstParty && (r.navigation || (r.method !== 'GET' && /^(fetch|xhr|document)$/.test(r.resourceType ?? ''))));
}

export function deadSubmit(e: ActionEffects): NonNullable<ProbeData['form']> | undefined {
  const p = e.probe;
  if (!p?.click?.submit || !/^(click|dblclick)$/.test(e.action.do)) return undefined;
  const f = e.gap?.form ?? p.form;
  if (!f || !f.shown || !f.same) return undefined;
  const answered = (x?: ProbeData) => !!x && (x.changed || x.invalid.length > 0 || x.messages.length > 0 || x.marked > 0);
  if (answered(p) || answered(e.gap)) return undefined;
  if (e.requests.length || e.navigatedTo || e.newPage || e.events.length) return undefined;
  // whoever sent it: a call, a document, a beacon or anything that is not a plain GET may have carried the form away
  if ((e.others?.() ?? []).some((r) => r.method !== 'GET' || /^(fetch|xhr|document|ping|websocket|eventsource|other)$/.test(r.resourceType))) return undefined;
  return f;
}

/** What was seen of a form that was not sent (deadSubmit), said the same in its fact line and its finding. */
export function deadSubmitSeen(f: { filled: number; styled: number }): string {
  const look = f.styled ? `; ${f.styled} element${f.styled === 1 ? '' : 's'} of the form changed style only (a highlight without words?)` : '';
  return `no request, the text of the page is unchanged, no field is marked invalid${look}; its ${f.filled} filled field${f.filled === 1 ? ' is as it was' : 's are as they were'}`;
}

/**
 * A call to the site this action may have sent: it started while another action still had calls in flight, so the
 * observer tied it to neither alone. A click that may have sent a call is not called dead.
 */
const mayBeOwn = (r: RequestRecord, id: string) => r.tracked && r.firstParty && (r.association.candidateActionIds?.length ?? 0) > 1
  && r.association.candidateActionIds!.includes(id);

/**
 * What a dead click sent, said the same in its fact line and its finding: "no request" only when nothing at all was
 * requested in its time. Else no call to the site, and the other requests named by kind: a beacon or a pixel is no
 * visible effect, so the click is still judged, but the line never says that nothing was sent.
 */
export function deadClickSent(e: ActionEffects): { none: string; meanwhile: string } {
  const o = e.others?.() ?? [];
  if (!o.length) return { none: 'no request', meanwhile: '' };
  const id = e.action.actionId;
  const call = (r: RequestRecord) => r.tracked && r.firstParty;
  // a call to the site among them is not the click's (that one makes it no dead click): named as the observer judged it,
  // another action's, or background traffic (a poll the observer recognised, with this click its only candidate)
  const kind = (r: RequestRecord) => {
    if (!r.firstParty) return `third-party ${r.resourceType}`;
    if (!call(r)) return r.resourceType;
    const a = r.association;
    const theirs = a.actionId ? a.actionId !== id : !!a.candidateActionIds && !a.candidateActionIds.includes(id);
    return `${r.resourceType} ${theirs ? 'of another action' : 'that looks like background traffic'}`;
  };
  const kinds = [...new Set(o.map(kind))];
  return {
    none: `no call to the site (fetch, XHR)${o.some(call) ? ' tied to it' : ''}`,
    meanwhile: `; ${o.length} other request${o.length === 1 ? '' : 's'} meanwhile (${kinds.join(', ')})`,
  };
}

/**
 * Groups of identical submissions (same method, URL and body) sent by the one action, none of which failed. Requests that
 * carry the same idempotency key are a safe retry by design and never a duplicate; unknown bodies never match.
 */
export function duplicates(e: ActionEffects): RequestRecord[][] {
  const groups = new Map<string, RequestRecord[]>();
  for (const r of e.requests) {
    if (!submission(r)) continue;
    const key = e.bodyKey(r);
    if (key.startsWith('idem:') || key.startsWith('unknown:')) continue;
    const k = `${r.method} ${key}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].filter((g) => g.length > 1 && !g.some(failed));
}

/**
 * Groups of submissions of one action that carried the same idempotency key. The key says the client meant a retry;
 * it does not show that the backend honours it, so this is a possible safe retry to verify, never proof of safety.
 */
export function keyedRetries(e: ActionEffects): RequestRecord[][] {
  const groups = new Map<string, RequestRecord[]>();
  for (const r of e.requests) {
    if (!submission(r)) continue;
    const key = e.bodyKey(r);
    if (!key.startsWith('idem:')) continue;
    groups.set(`${r.method} ${key}`, [...(groups.get(`${r.method} ${key}`) ?? []), r]);
  }
  return [...groups.values()].filter((g) => g.length > 1 && !g.some(failed));
}

// ---------------------------------------------------------------------------------------------------- feedback tone

export interface Told {
  /** success / error messages shown in the action's own window or right after it (until the next action), clipped */
  success: string[];
  error: string[];
  /** the page said both, or a message points both ways: never enough for a finding */
  mixed: boolean;
  /** some of it came from roles or classes, not only from words */
  strong: boolean;
  /** the browser or the page flagged fields (form validation): an error the person does see, not an outcome */
  validation: boolean;
  /** the error messages that stand by one field (told by where they stand, in any language): answers about an input */
  byField: string[];
}

/** What the person was told right after the action: its own window and the gap until the next action. Not later. */
export function outcomeTold(e: ActionEffects): Told {
  const out: Told = { success: [], error: [], mixed: false, strong: false, validation: false, byField: [] };
  for (const p of [e.probe, e.gap]) {
    if (!p) continue;
    if (p.invalid.length || p.marked) out.validation = true;
    for (const m of [...p.messages, ...(p.toned ?? [])]) {
      if (!m.tone) continue;
      if (m.tone === 'mixed') { out.mixed = true; continue; }
      // strong only when classes or data attributes said it; a role (alert, status) says nothing about success or error
      if (m.tone === 'success' || m.tone === 'error') { out[m.tone].push(m.text); out.strong ||= m.by === 'class'; }
      if (m.tone === 'error' && m.field !== undefined) out.byField.push(m.text);
    }
  }
  out.success = [...new Set(out.success)]; out.error = [...new Set(out.error)]; out.byField = [...new Set(out.byField)];
  return out;
}

/** Feedback categories of an action, for behaviour signatures: success, error, validation, navigation, new tab, dialog, download. */
export function toldOf(e: ActionEffects): string[] {
  const t = outcomeTold(e);
  const out = new Set<string>();
  if (t.success.length && !t.mixed) out.add('success');
  if (t.error.length && !t.mixed) out.add('error');
  if (t.validation) out.add('validation');
  if (e.navigatedTo) out.add('navigation');
  if (e.newPage) out.add('new tab');
  for (const ev of e.events) out.add(ev.kind === 'picker' ? 'file picker' : ev.kind);
  return [...out];
}

/**
 * FALSE-SUCCESS: the submissions of the action failed (none succeeded; none declared expected), and right after the
 * action the page showed a success message and no error message. An unrelated later toast does not count: only the action's own window
 * and the gap until the next action. Contradictory or mixed messages: no finding.
 */
export function falseSuccess(e: ActionEffects, j: Pick<Judging, 'expected'> & Partial<Pick<Judging, 'sentAgain'>>): { rec: RequestRecord; said: string; strong: boolean } | undefined {
  if (!PROBED.test(e.action.do)) return undefined;
  const subs = sent(e).filter((r) => r.association.confidence !== 'ambiguous');
  // a failed submission the page sent again (an optimistic UI that retries) may have succeeded later: not this rule
  const bad = subs.filter((r) => failed(r) && !/favicon/.test(r.path) && !j.expected(r) && !j.sentAgain?.(r));
  // a success message after a mixed outcome may well be about the part that worked: that is a partial success, not this
  if (!bad.length || subs.some((r) => r.status !== undefined && r.status < 400 && !r.failure)) return undefined;
  const t = outcomeTold(e);
  if (!t.success.length || t.error.length || t.mixed || t.validation) return undefined;
  return { rec: bad[0], said: t.success[0], strong: t.strong };
}

/**
 * An error message that says the input was not accepted (invalid, required, already taken, expired, does not match…).
 * That is the page answering the person, and HTTP 200 is how many applications deliver such an answer: no contradiction
 * between what was sent and what was shown. English wording only: in any language, a message that stands by one field
 * (Told.byField) is such an answer too.
 */
const REJECTED = /\b(not (a )?valid|invalid|incorrect|(is|are) required|required field|must (be|contain|have|match|include)|do(es)? not match|doesn'?t match|don'?t match|already (exists?|taken|in use|registered|been used|used)|too (short|long|many|few|large|small|weak)|(has|is|have) expired|expired (code|coupon|card|link|token|voucher)|please (enter|select|choose|provide|fill|check|correct)|at (least|most) \d|minimum|maximum)\b/i;
/** True when every error message of the action reads as a rejected input. */
export const rejectedInput = (messages: string[]) => messages.length > 0 && messages.every((m) => REJECTED.test(m));

/**
 * FALSE-FAILURE: every call of the action has an outcome, none failed, at least one was a submission, and right after the
 * action the page showed an error message (not form validation) and no success message. HTTP 2xx is not proof that the
 * business operation succeeded, so this stays a low-confidence lead.
 */
export function falseFailure(e: ActionEffects, j?: Pick<Judging, 'failedSince'>): { rec: RequestRecord; said: string; strong: boolean } | undefined {
  if (!PROBED.test(e.action.do)) return undefined;
  // An error notice on a page that loaded can only be about a call whose answer the page had when it left. A link that
  // reports its click and goes on did not wait for that answer: the notice is the next page's own. (A page that says
  // it worked without waiting is another matter, and stays a FALSE-SUCCESS.)
  const left = leftAt(e);
  const subs = sent(e, left).filter((r) => left === Infinity || (r.responseMs ?? r.endedMs ?? Infinity) < left);
  if (!subs.length || e.requests.some((r) => failed(r) || !settled(r))) return undefined;
  const t = outcomeTold(e);
  if (!t.error.length || t.success.length || t.mixed || t.validation) return undefined;
  // the page said the input was not accepted, in words or by where it said it (beside a field): an answer to the
  // person, not an operation that failed behind a 2xx. One message that is neither keeps the lead.
  if (t.error.every((m) => rejectedInput([m]) || t.byField.includes(m))) return undefined;
  // another call that failed meanwhile (background or ambiguous, so not in this action's list) may be what the message
  // is about: then it is no lead. Asked only now, when everything else points to a false failure.
  if (j?.failedSince?.(e.action.startedMs)) return undefined;
  return { rec: subs[0], said: t.error[0], strong: t.strong };
}

/**
 * A partial success: one action sent submissions to different endpoints with mixed outcomes: at least one succeeded and
 * at least one failed. A failed call sent again successfully to the same endpoint is a retry, not a partial success.
 * Not a finding of its own: it is said in the explanation of the failed call's finding (see summary.ts).
 */
export function partialSuccess(e: Pick<ActionEffects, 'requests'>): { ok: RequestRecord[]; bad: RequestRecord[] } | undefined {
  const subs = e.requests.filter((r) => submission(r) && r.association.confidence !== 'ambiguous');
  const bad = subs.filter(failed);
  const ok = subs.filter((r) => r.status !== undefined && r.status < 400 && !r.failure);
  const same = (a: RequestRecord, b: RequestRecord) => a.method === b.method && a.route === b.route;
  const okElsewhere = ok.filter((o) => !bad.some((b) => same(o, b)));
  const badElsewhere = bad.filter((b) => !ok.some((o) => same(o, b)));
  return okElsewhere.length && badElsewhere.length ? { ok: okElsewhere, bad: badElsewhere } : undefined;
}

/**
 * STUCK-LOADING: progress indicators that appeared with the action (not there when it started), were still shown when
 * it had settled, and are still shown at judgement although every call of the action has an outcome. An action without
 * calls, or with a call still pending, is never judged: its loading state is unknown, not stuck.
 */
export function stuckLoading(e: ActionEffects): string[] {
  const own = e.probe?.busy ?? [];
  // without the window before the action (it could not be read) an indicator may have been there already: no judgement
  if (!own.length || !e.before || !e.requests.length || !e.requests.every(settled)) return [];
  // what was shown before, on the screen or outside it: an action that scrolls an old indicator into view did not start it
  const before = new Set([...(e.before?.busy ?? []), ...(e.before?.busyShown ?? [])]);
  const last = new Set(e.last?.busy ?? []);
  return own.filter((id) => !before.has(id) && last.has(id));
}
