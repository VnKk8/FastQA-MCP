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
import { randomBytes } from 'node:crypto';
import { inputRequired } from '@modelcontextprotocol/server';
export const QUESTION_MAX = 500;
const CHOICES_MAX = 10;
const CHOICE_MAX = 100;
const ANSWER_MAX = 2000;
const SECRET = /\b(pass ?word|passcode|passphrase|pin\b|api[ -]?key|secret|token|private key|credit card|card number|cvv|cvc|iban|social security)/i;
/** Why a question cannot be asked, or undefined. */
export function refuseQuestion(q) {
    if (!q.message.trim())
        return 'a question needs words';
    if (q.message.length > QUESTION_MAX)
        return `a question over ${QUESTION_MAX} characters`;
    if (q.choices && (q.choices.length > CHOICES_MAX || q.choices.some((c) => !c || c.length > CHOICE_MAX)))
        return `at most ${CHOICES_MAX} choices of at most ${CHOICE_MAX} characters each`;
    if (SECRET.test(q.message))
        return 'a question that asks for a password, key, token or card number is not asked (the protocol forbids it): put the value in a FASTQA_VAR_ variable and use {{name}}';
    return undefined;
}
/** The form the client shows: one field, a choice when there are choices. */
export function formOf(q) {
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
/** The person's answer from an elicitation result (untrusted: shape checked, length bounded). */
export function answerOf(r, q) {
    const o = (r ?? {});
    if (o.action !== 'accept')
        return { action: o.action === 'decline' ? 'decline' : 'cancel' };
    const a = typeof o.content?.answer === 'string' ? o.content.answer.slice(0, ANSWER_MAX) : typeof o.content?.answer === 'number' || typeof o.content?.answer === 'boolean' ? String(o.content.answer) : '';
    if (q.choices?.length && !q.choices.includes(a))
        return { action: 'cancel' };
    return { action: 'accept', answer: a };
}
/** One-time codes of the questions that wait for a resent call: what waits → its code. */
const waiting = new Map();
const STATE = /^fq1:(run|batch|review):([\w-]{1,64}):([\w-]{1,64}):([a-f0-9]{24})$/;
/** The input_required answer of a call that asks, and the request state that brings the answer back to `what`. */
export function askLater(kind, lane, what, q) {
    return askFormLater(kind, lane, what, formOf(q));
}
/** The same with a form of its own (the review asks one choice per failure). */
export function askFormLater(kind, lane, what, form) {
    const code = randomBytes(12).toString('hex');
    const key = `${kind}:${lane || '-'}:${what}`;
    waiting.set(key, code);
    if (waiting.size > 64)
        waiting.delete(waiting.keys().next().value);
    return inputRequired({ inputRequests: { ask: inputRequired.elicit(form) }, requestState: `fq1:${kind}:${lane || '-'}:${what}:${code}` });
}
/**
 * A resent call's answer: what it is for, if its state names something that waits with this code (taken once). Only
 * the kinds the calling tool asks for are taken: a review's answer is never taken by act, nor a run's by evidence.
 */
export function takeAnswer(ctx, lane, kinds = ['run', 'batch']) {
    if (!ctx?.state)
        return undefined;
    const m = STATE.exec(ctx.state);
    if (!m || !kinds.includes(m[1]))
        return undefined; // not a state of this tool's questions
    const [, kind, l, what, code] = m;
    const key = `${kind}:${l}:${what}`;
    if (l !== (lane || '-') || waiting.get(key) !== code)
        return { refused: `The answer came for ${what}, which does not wait for one in this lane (it was answered, ended or expired). Nothing ran.` };
    waiting.delete(key);
    return { kind: kind, what, reply: ctx.responses?.ask };
}
/** Whether `what` waits for a resent call. */
export const waitsForAnswer = (kind, lane, what) => waiting.has(`${kind}:${lane || '-'}:${what}`);
