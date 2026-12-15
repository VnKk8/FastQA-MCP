/**
 * Asking the person (MCP elicitation): a script's qa.ask(question, {choices}) and the `ask` step put a question to the
 * person in the client's own form, and the answer goes back into the call. How depends on the client:
 * - a 2026-07-28 client that declares elicitation: the call answers input_required with the form, the client asks the
 *   person and sends the same call again with the answer (multi-round-trip). The request state names what waits for it
 *   (a run at a checkpoint, a batch at a step) with a one-time code kept here, so a resent call resumes that, once, and
 *   never runs anything twice; a state that matches nothing is refused.
 * - a 2025 client that declares elicitation: the question is asked during the call (elicitation/create).
 * - a client that cannot ask: the run or batch pauses and the result gives the question to the agent.
 * A question that asks for a password, a key or a token is refused: the protocol forbids form elicitation of secrets
 * ({{variables}} hold them).
 */
import { createHash, randomBytes } from 'node:crypto';
import { inputRequired, type InputRequiredResult } from '@modelcontextprotocol/server';

export interface Question { message: string; choices?: string[] }
export interface Answer { action: 'accept' | 'decline' | 'cancel'; answer?: string }
/** What the call that is running knows about asking: from the client's capabilities and, on a resent call, its answer. */
export interface AskContext {
  call?: object;
  form: boolean;
  modern: boolean;
  responses?: Record<string, unknown>;
  state?: string;
  elicit?: (params: Record<string, unknown>) => Promise<unknown>;
}

export const QUESTION_MAX = 500; const CHOICES_MAX = 10; const CHOICE_MAX = 100; const ANSWER_MAX = 2000;
const SECRET = /\b(pass ?word|passcode|passphrase|pin\b|api[ -]?key|secret|token|private key|credit card|card number|cvv|cvc|iban|social security)/i;

/** Why a question cannot be asked, or undefined. */
export function refuseQuestion(q: Question): string | undefined {
  if (!q.message.trim()) return 'a question needs words';
  if (q.message.length > QUESTION_MAX) return `a question over ${QUESTION_MAX} characters`;
  if (q.choices && (q.choices.length > CHOICES_MAX || q.choices.some((c) => !c || c.length > CHOICE_MAX))) return `at most ${CHOICES_MAX} choices of at most ${CHOICE_MAX} characters each`;
  if (q.choices && (q.choices.some(c => !c.trim()) || new Set(q.choices).size !== q.choices.length)) return 'choices must be distinct and nonempty';
  if ([q.message, ...q.choices ?? []].some(c => SECRET.test(c))) return 'a question that asks for a password, key, token or card number is not asked (the protocol forbids it): put the value in a FASTQA_VAR_ variable and use {{name}}';
  return undefined;
}

/** The form the client shows: one field, a choice when there are choices. */
export function formOf(q: Question): Record<string, unknown> {
  return {
    mode: 'form',
    message: q.message,
    requestedSchema: {
      type: 'object',
      properties: { answer: q.choices?.length ? { type: 'string', title: 'Answer', enum: q.choices } : { type: 'string', title: 'Answer', maxLength: ANSWER_MAX } },
      required: ['answer'],
    },
  };
}

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

export function acceptsForms(x: unknown): boolean {
  return record(x) && (Object.keys(x).length === 0 || record(x.form));
}

// A failed transport, a malformed form and an explicit cancellation are distinct.
// Validate the actual requested fields before consuming the one-shot continuation.
export function validForm(x: unknown, form: Record<string, unknown>): boolean {
  if (!record(x)) return false;
  if (x.action === 'cancel' || x.action === 'decline') return x.content == null;
  const data = x.content;
  if (x.action !== 'accept' || !record(data)) return false;
  const schema = form.requestedSchema as { properties: Record<string, { enum?: string[]; maxLength?: number }>; required?: string[] };
  if (schema.required?.some(k => !Object.hasOwn(data, k))) return false;
  return Object.entries(data).every(([k,v]) => {
    if (!Object.hasOwn(schema.properties, k) || typeof v !== 'string') return false;
    const field = schema.properties[k];
    return v.length <= (field.maxLength ?? ANSWER_MAX) && (!field.enum || field.enum.includes(v));
  });
}

export function answerOf(x: unknown, q: Question): Answer | undefined {
  if (!validForm(x, formOf(q)) || !record(x)) return;
  if (x.action === 'decline' || x.action === 'cancel') return { action: x.action };
  return { action: 'accept', answer: (x.content as { answer: string }).answer };
}
export async function nativeForm(ctx: AskContext, form: Record<string, unknown>) {
  try {
    const reply = await ctx.elicit!(form);
    return validForm(reply, form) ? { reply } : { error: 'Invalid form response' };
  } catch (e) {
    const code = (e as {code?:number})?.code;
    return { error: code === -32601 ? 'Form unsupported' : code === -32001 ? 'Form timed out' : 'Form transport failed' };
  }
}

type Waits = 'run' | 'batch' | 'review';
type Wait = {
  kind: Waits; lane: string; what: string; form: Record<string, unknown>;
  fingerprint: string; owner: object | string; abandon?: () => Promise<void> | void;
  until: number;
};
const waiting = new Map<string, Wait>();
function retire(state: string) {
  const wait = waiting.get(state);
  waiting.delete(state);
  return wait;
}
export async function giveUpWaiting(state?: string) {
  if (state) await retire(state)?.abandon?.();
}
export function acceptsUpdate(state: string | undefined, reply: unknown) {
  const w = state && waiting.get(state);
  return !w || validForm(reply, w.form);
}

// Hash parsed arguments only at a form boundary. Do not retain the script or
// user input in a second store. Tool schemas give known fields stable order.
const fingerprint = (call: object) => createHash('sha256').update(JSON.stringify(call)).digest('hex');
export function matchesCall(ctx: AskContext, call: object) {
  if (!ctx.state && !(ctx.responses && Object.hasOwn(ctx.responses, 'ask'))) return true;
  const w = ctx.state && waiting.get(ctx.state);
  return !!w && w.fingerprint === fingerprint(call);
}
export function clearQuestions(lane: string) {
  for (const [k,v] of waiting) if (v.lane === lane && v.kind !== 'review') waiting.delete(k);
}
export function askLater(ctx: AskContext, kind: Waits, lane: string, what: string, form: Record<string, unknown>,
  owner: Wait['owner'], abandon?: Wait['abandon']): InputRequiredResult {
  const now = Date.now();
  for (const [k,v] of waiting) {
    if (v.until <= now || (kind === v.kind && lane === v.lane && (kind !== 'review' || what === v.what))) waiting.delete(k);
  }
  if (waiting.size >= 64) throw new Error('Too many unanswered forms. Finish or cancel an earlier question.');
  const state = ['fq1',kind,lane || '-',what,randomBytes(16).toString('hex')].join(':');
  waiting.set(state,{fingerprint:fingerprint(ctx.call!),kind,lane,what,form,owner,abandon,until: now + 600_000});
  return inputRequired({ inputRequests: { ask: inputRequired.elicit(form as Parameters<typeof inputRequired.elicit>[0]) }, requestState: state });
}

export function takeAnswer(ctx: AskContext | undefined, lane: string, review?: string): (Wait & { reply: unknown }) | { refused: string } | undefined {
  const state = ctx?.state;
  if (!state && !(ctx?.responses && Object.hasOwn(ctx.responses, 'ask'))) return;
  const wait = state && waiting.get(state);
  if (!wait || wait.lane !== lane || (review !== undefined) !== (wait.kind === 'review') ||
      (review !== undefined && review !== wait.owner) || wait.until <= Date.now()) {
    return { refused: 'This session does not wait for one like this (wrong, expired or already answered form). Nothing ran.' };
  }
  const reply = ctx?.responses?.ask;
  if (!validForm(reply,wait.form)) return { refused: 'Invalid form response. Answer the original form. Nothing ran.' };
  waiting.delete(state);
  return { ...wait, reply };
}
