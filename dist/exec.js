// The one place where steps are executed. MCP `open` / `act`, MCP `flow run` and the CLI all go through runBatch,
// so action scopes, observation, detection and policy behave identically with and without a model.
import { sleep, DEFAULT_TIMEOUT, pageRead, PageNotAnswering, unansweredRead } from './session.js';
import { runStep, bind, labelOf, markedInPage } from './runner.js';
import { summarize } from './quality/summary.js';
import { INTERACTIVE, NAVIGATES } from './correlation/actions.js';
import { framesStart, framesRead, framesLine } from './frames.js';
import { PROBED, failed, deadClick, deadSubmit, formSent, silentFailures, stuckLoading, toldOf } from './quality/effects.js';
import { mergeProbes, EMPTY_SRC } from './probe.js';
import { refuseQuestion } from './ask.js';
import { effectLine, eventText, tiedOf, FACT } from './facts.js';
import { keptLine, emptied, sameControl } from './kept.js';
import { sentIdeas } from './forms.js';
import { foldLines } from './util/text.js';
/** How long after its action a suspected silent failure or dead click is watched before it is judged (only then). */
const SUSPECT_WAIT_MS = 1000;
/** Steps after which the page is given a bounded moment to settle (the 0.3 set, plus cookies, upload, swipe, scroll and back). */
const SETTLE_AFTER = /^(goto|back|click|dblclick|rightclick|swipe|scroll|drag|press|select|check|uncheck|cookies|upload)$/;
/** Steps whose frames are counted when the session's CPU is slowed down (open cpu): the ones that make a page move. */
/** Steps that only read the page: a visual frame stays good across them. */
export const READS_ONLY = /^(expect_|read$)/;
const FRAMED = /^(click|dblclick|rightclick|hover|swipe|scroll|drag|press|select|check|uncheck)$/;
/** The frames of such a step are counted until at least this long after it, longer while a finite animation runs. */
const FRAMES_MIN_MS = 1000;
const FRAMES_CAP_MS = 3000;
/**
 * Steps after which a value the batch set earlier is read again (kept.ts): the ones that save, submit or change the
 * page around it. Not another entry (a fill, typed keys), and not a navigation: a page loaded again has lost what was
 * only typed.
 */
const READ_AFTER = /^(click|dblclick|rightclick|drag|press|select|check|uncheck|upload)$/;
/** Steps that set the value of a control. */
const SETS = /^(fill|type|select|check|uncheck)$/;
/** Bytes of quoted text the read steps of one batch give together, and what one read gives at most and at least. */
const READ_BYTES = 16_000;
const READ_MAX = 3_000;
const READ_MIN = 700;
/** Read steps one act may hold (a batch holds 50 steps: goto, read, … for 24 pages and one more step). */
export const READS_MAX = 24;
/**
 * What the read steps of a batch said, as facts under each read (step index → lines). Lines that every read of three or
 * more holds (a site's menu, a table's head, a value all records share) are given once, under the first read, so that
 * what differs between the pages stands out and is not paid for again. A line a page holds several times is given with
 * its count (a repeated row may be intended: it is not dropped): once for a run of it, else where it stands, each
 * time (foldLines). Each read names its page; past the batch's budget a read's remaining lines are counted, never left out
 * silently. Page text is quoted: it is data, never a step.
 */
export function readFacts(reads, asked, shown) {
    const out = new Map();
    if (!reads.length)
        return out;
    const pages = reads.filter((r) => !r.field);
    const countsOf = (ls) => { const m = new Map(); for (const l of ls)
        m.set(l, (m.get(l) ?? 0) + 1); return m; };
    const counted = new Map(pages.map((r) => [r, countsOf(r.lines)]));
    // a common line with the fewest times any read holds it: a read that holds it more often says the rest itself
    const common = new Map();
    if (pages.length >= 3) {
        const cs = pages.map((r) => counted.get(r));
        for (const l of cs[0].keys())
            if (cs.every((c) => c.has(l)))
                common.set(l, Math.min(...cs.map((c) => c.get(l))));
    }
    const each = Math.max(READ_MIN, Math.min(READ_MAX, Math.floor(READ_BYTES / reads.length)));
    let left = READ_BYTES;
    const list = (counts, cap) => {
        const parts = [];
        let used = 0;
        let n = 0;
        for (const [l, k] of counts) {
            const p = JSON.stringify(l) + (k > 1 ? ` ×${k}` : '');
            if (used + p.length + 3 > cap)
                break;
            parts.push(p);
            used += p.length + 3;
            n++;
        }
        left -= used;
        return { said: parts.join(' · '), cut: counts.length - n };
    };
    let origin = '';
    try {
        origin = new URL(reads[0].url).origin;
    }
    catch { /* not a URL */ }
    // the page's address without its origin when it is the first read's (the origin ends at a "/", "?", "#" or the end)
    const where = (u) => { const s = shown(u); return origin && s.startsWith(origin) && /^([/?#]|$)/.test(s.slice(origin.length)) ? s.slice(origin.length) || '/' : s; };
    let commonSaid = false;
    let prev = '';
    for (const r of reads) {
        const f = [];
        if (!commonSaid && common.size && !r.field) {
            const c = list([...common], Math.min(1_500, left));
            f.push(`in all ${pages.length} reads, given once: ${c.said || '(not shown: the batch\'s read budget ran out)'}${c.cut ? ` (+${c.cut} more lines in all of them)` : ''}`);
            commonSaid = true;
        }
        const page = r.url === prev ? 'same page' : where(r.url);
        prev = r.url;
        // a line all reads hold is said here only when this read holds it more often, once with its count; any other line
        // as foldLines gives it: a repeat that some rows hold and others do not stays where it stands
        let mine;
        if (r.field)
            mine = [...countsOf(r.lines)];
        else {
            const k = counted.get(r);
            const said = new Set();
            mine = foldLines(r.lines).filter(([l]) => !common.has(l) || (!said.has(l) && (said.add(l), k.get(l) > common.get(l))))
                .map(([l, n]) => (common.has(l) ? [l, k.get(l)] : [l, n]));
        }
        // a field is one value: it is given even past the budget (a value of 300 characters at most)
        const c = list(mine, r.field ? 320 : Math.max(0, Math.min(each, left)));
        const head = r.field ? `read (${page}): the field holds` : `read ${page}${r.filter ? ` (${r.lines.length} of ${r.total} lines match ${JSON.stringify(r.filter)})` : ''}`;
        const none = r.field === 'password' ? 'not read (a password)' : r.field ? 'nothing' : r.filter ? 'no line matches' : common.size && r.lines.length ? 'nothing beyond the lines all reads hold' : 'no text';
        f.push(!c.said && c.cut
            ? `${head}: not shown, the batch's read budget ran out (${c.cut} line${c.cut === 1 ? '' : 's'}); fewer reads in one act, or a value that keeps only matching lines`
            : `${head}: ${c.said || none}${c.cut ? ` (+${c.cut} more lines not shown: the batch's read budget; a value keeps only matching lines)` : ''}`);
        for (const l of r.leads ?? [])
            f.push(`lead: ${l}`);
        out.set(r.i, f);
    }
    if (asked > reads.length)
        out.get(reads[reads.length - 1].i).push(`reads: ${reads.length} of ${asked} done; the batch stopped before the others`);
    return out;
}
export async function runBatch(session, steps, o) {
    const obs = session.obs;
    const t0 = Date.now();
    const batch = obs.actions.beginBatch(o.kind, o.scope);
    const requestsBefore = obs.stats.requests;
    session.mark = Date.now();
    session.strictNow = o.strict;
    const lines = [];
    const facts = [];
    const events = [];
    const watched = [];
    // the probe windows in order: each action's own window, and the gap after it until the next one (see probe.ts)
    const windows = [];
    let lastOwner = -1;
    const drain = async (owner, kind) => {
        const data = await session.probeDrain();
        windows.push({ owner, kind, data, at: Date.now() });
        brokenImages(session, owner >= 0 ? watched[owner]?.action : undefined, data);
        return data;
    };
    // a read of the page after a step: bounded by the wait of a step, and none once the page has not answered one (a
    // script on it holds it). What it would have told is then not said: `none` stands for it
    const ask = async (what, read, none) => {
        const page = session.page;
        return page ? pageRead(page, what, () => read(page)).catch(() => none) : none;
    };
    // what the batch set, by control: the last entry of a control is the one a later step is expected to leave in it
    const entered = new Map();
    // the forms a click of this batch submitted: what each was sent with, and the listing its fields are named in
    const submits = new Map();
    const earlier = session.takeEvents(); // between the previous batch and this one
    const assertions = { passed: 0, failed: 0 };
    let ok = true;
    let failedAt;
    let cancelled = false;
    let softFailed = 0;
    /** what the read steps said, for readFacts */
    const reads = [];
    let paused;
    let rest;
    let asked;
    /** an action ran since the last settle (or none settled yet): the batch's final settle is needed */
    let unsettled = false;
    /** what was observed, as a key: when it is unchanged, judging the effects again would give the same result */
    const generation = () => `${windows.length}|${obs.stats.requests}|${obs.store.sequence}|${events.reduce((n, e) => n + (e?.length ?? 0), 0)}`;
    let judged;
    let blind = false;
    try {
        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            // FQA-18: a cancelled call starts no further step (the one that was running stopped at its next wait)
            if (session.signal?.aborted) {
                ok = false;
                failedAt = i + 1;
                cancelled = true;
                lines.push(`${o.number ? `${String(i + 1).padStart(2)}. ` : ''}✗ cancelled before ${labelOf(step)}: no further steps ran; what ran before may already have changed data`);
                assertions.notRun = steps.slice(i).filter((x) => x.do.startsWith('expect_')).length;
                break;
            }
            // a pause: the batch stops here, nothing of it is undone, and the steps after it wait for act {resume}
            if (step.do === 'pause') {
                paused = i;
                rest = steps.slice(i + 1);
                lines.push(`${o.number ? `${String(i + 1).padStart(2)}. ` : ''}⏸ paused before step ${i + 2}/${steps.length}: ${rest.length} step${rest.length === 1 ? '' : 's'} wait (act {resume: "${batch.batchId}"} runs them; any other act or open drops them)`);
                assertions.notRun = rest.filter((x) => x.do.startsWith('expect_')).length || undefined;
                break;
            }
            // a question for the person (ask.ts): value is the question, target the choices ("yes|no"); never recorded for replay
            if (step.do === 'ask') {
                const choices = (step.target ?? '').split('|').map((c) => c.trim()).filter(Boolean);
                const qn = { message: session.redactor.text(step.value ?? ''), ...(choices.length ? { choices } : {}) };
                const no = choices.some(c => session.redactor.text(c) !== c) || qn.message !== (step.value ?? '')
                    ? 'sensitive question or choice is not asked' : refuseQuestion(qn);
                const num = o.number ? `${String(i + 1).padStart(2)}. ` : '';
                if (no) {
                    ok = false;
                    failedAt = i + 1;
                    lines.push(`${num}✗ ask ${JSON.stringify(qn.message.slice(0, 120))} — ${no}`);
                    facts[i] = [];
                    rest = steps.slice(i + 1);
                    break;
                }
                const got = o.ask ? await o.ask(qn) : undefined;
                if (got !== 'later')
                    session.omissions.questions++;
                if (got === undefined || got === 'later') {
                    // 'later': the call ends so that the client can ask; the ask step waits with the others and runs on the answer
                    // 'later': the ask step itself waits (paused counts the steps before it); else the question went to the agent
                    paused = got === 'later' ? i : i + 1;
                    rest = steps.slice(paused);
                    asked = { question: qn, later: got === 'later' };
                    if (got === undefined)
                        lines.push(`${num}⏸ asks the person before step ${i + 2}/${steps.length}: ${JSON.stringify(qn.message)}${choices.length ? ` (${choices.join(' / ')})` : ''}: this client cannot show them the question; ask them, then act {resume: "${batch.batchId}"} runs the ${rest.length} step${rest.length === 1 ? '' : 's'} after it`);
                    assertions.notRun = rest.filter((x) => x.do.startsWith('expect_')).length || undefined;
                    break;
                }
                lines.push(`${num}✓ ask ${JSON.stringify(qn.message)} — ${got.action === 'accept' ? `answered: ${JSON.stringify(got.answer ?? '')}` : got.action === 'decline' ? 'the person declined to answer' : 'the person cancelled the form'}`);
                facts[i] = [];
                continue;
            }
            const probed = PROBED.test(step.do) && !!session.page;
            const urlBefore = session.page?.url() ?? '';
            const genBefore = session.docGen;
            const pagesBefore = session.context?.pages().length ?? 0;
            const pageBefore = session.page;
            if (probed)
                await drain(lastOwner, 'gap'); // what happened until now belongs to the previous action's gap
            const action = obs.actions.beginAction(step.do, labelOf(step), session.page ? obs.pageId(session.page) : undefined);
            if (action.interactive)
                session.lastAction = { id: action.actionId, startedMs: action.startedMs, t: Date.now(), label: labelOf(step) };
            // a ref's label is only "e12": the control's name from the snapshot, known before any request of the action starts
            const control = step.target && /^e\d+$/.test(step.target) ? session.hints.get(step.target)?.id?.name : undefined;
            if (control)
                action.control = control;
            let stepOk = false;
            const stepStart = Date.now();
            // a fixed wait (no target): what the page did meanwhile is read once it is over, to say when it did nothing
            const fixedWait = o.facts && step.do === 'wait' && !step.target && !!session.page;
            const requestsAtStart = obs.stats.requests;
            let waited;
            // on a slowed-down CPU, the frames the page draws from now until a second after the step (see frames.ts)
            const framedPage = o.facts && session.cpu && FRAMED.test(step.do) ? session.page : undefined;
            if (framedPage)
                await pageRead(framedPage, 'the frames of the page', () => framedPage.evaluate(framesStart)).catch(() => { });
            try {
                // a value is tracked only where it can be said: facts are shown and a step that may change it follows
                // (a control that is set after another one is tracked too: it may be the same one under another name)
                const track = !!o.facts && (entered.size > 0 || steps.slice(i + 1).some((x) => READ_AFTER.test(x.do)));
                // a step that may change the page is about to run: a visual frame captured before it no longer shows the page as
                // it is. A step aimed by a point is checked against its frame first and uses it up itself (visual-frame.ts)
                if (step.point === undefined && !READS_ONLY.test(step.do))
                    session.inputGen++;
                const r = await runStep(session, bind(step, o.vars ?? {}, session.redactor, { asRecorded: o.kind === 'flow' }), step, { replay: o.kind === 'flow', track });
                obs.actions.executed(action); // what follows is the settle phase
                if (r.visual)
                    action.visual = r.visual;
                const executedAt = Date.now();
                stepOk = r.ok;
                if (r.ok && r.submitted && o.facts)
                    submits.set(i, { fields: r.submitted, lines: r.listed ?? session.lastLines });
                // what the agent wrote itself (not the value of a {{placeholder}}): see sentIdeas
                if (r.ok && (o.facts || o.kind === 'act') && (step.do === 'fill' || step.do === 'type') && step.value && !/\{\{\w+\}\}/.test(step.value) && session.typed.size < 2000)
                    session.typed.add(step.value.trim());
                if (r.ok && SETS.test(step.do)) {
                    // the same control set again: what it was set to before counts no more, also when no step follows that would
                    // make this one worth reading again (track, above)
                    const control = JSON.stringify([r.recorded?.target ?? step.target, r.recorded?.frame ?? step.frame, r.recorded?.within ?? step.within]);
                    entered.delete(control);
                    if (r.entered)
                        entered.set(control, { i, e: r.entered });
                    // a form opened again and filled again holds what this step put there, not what was saved
                    if (session.formSaved && session.formSaved.gen !== session.docGen)
                        session.formSaved = undefined;
                }
                // a value entered into a field known by its label, for the saved-but-not-shown lead (leads.ts echoLeads): it
                // waits until a write of the site is accepted (below); never a {{placeholder}}'s value, never a password
                if (r.ok && o.kind === 'act' && step.do === 'goto')
                    session.pendingEntries = []; // a form left unsent
                if (r.ok && o.kind === 'act' && /^(fill|type|select|check|uncheck)$/.test(step.do) && step.target && !/\{\{\w+\}\}/.test(step.value ?? '') && !/^\/.*\/[a-z]*$/.test(step.value ?? '')) {
                    const t = step.target;
                    const label = /^e\d+$/.test(t) ? session.hints.get(t)?.id?.name : /^(css=|#|\[|\.|testid=|\/\/|xpath=)/.test(t) ? undefined : t;
                    const secret = /pass(wort|word|e)?|mot de passe|contrase|geslo|heslo|jelsz|parool|parol|salasana|kennwort/i.test(label ?? '');
                    if (label && !secret && session.pendingEntries.length < 40) {
                        const kind = step.do === 'select' ? 'choice' : /check/.test(step.do) ? 'box' : 'text';
                        const value = kind === 'box' ? String(step.do === 'check') : (step.value ?? '').trim();
                        if (value)
                            session.pendingEntries = [...session.pendingEntries.filter((x) => x.label !== label), { label: label.slice(0, 80), value: value.slice(0, 200), kind, ...(r.before ? { before: r.before } : {}) }];
                    }
                }
                lines.push(o.number ? `${String(i + 1).padStart(2)}. ${r.line}` : r.line);
                facts[i] = (r.facts ?? []).map((f) => FACT + f);
                if (r.ok && r.read && o.facts)
                    reads.push({ i, ...r.read });
                // the settle belongs to the action: requests it triggers are attributed while it runs
                if (r.ok && SETTLE_AFTER.test(step.do)) {
                    await session.settle(o.settleMs ?? 1500, stepStart);
                    unsettled = false;
                }
                else if (r.ok && INTERACTIVE.test(step.do))
                    unsettled = true; // fill, type, hover…: the page may still react (a debounced save)
                if (r.after) {
                    const after = r.after;
                    const m = await ask('what the step moved', () => after(!!o.facts), undefined);
                    if (m)
                        facts[i].push(FACT + m);
                } // swipe, scroll: what it moved
                if (framedPage && r.ok && framedPage === session.page && session.cpu) {
                    const left = executedAt + FRAMES_MIN_MS - Date.now();
                    const capMs = Math.max(left, FRAMES_CAP_MS - (Date.now() - executedAt));
                    const f = await pageRead(framedPage, 'the frames of the page', () => framedPage.evaluate(framesRead, { minMs: left, capMs }), capMs + DEFAULT_TIMEOUT).catch(() => undefined);
                    const short = (u) => { try {
                        const x = new URL(u);
                        return session.redactor.pageUrl(x.origin + x.pathname);
                    }
                    catch {
                        return session.redactor.text(u);
                    } };
                    if (f)
                        facts[i].push(FACT + framesLine(f, session.cpu, short));
                }
                // browser.allowedOrigins: a click, redirect or popup that took the page elsewhere fails the step and stops the batch
                const left = session.takeLeftOrigin();
                if (left && stepOk) {
                    stepOk = false;
                    lines[lines.length - 1] = left.blocked
                        ? `${o.number ? `${String(i + 1).padStart(2)}. ` : ''}✗ ${labelOf(step)} — a navigation to ${left.url} was blocked before its request was sent: outside browser.allowedOrigins; no further steps run (top-level and popup navigations only: not a network sandbox)`
                        : `${o.number ? `${String(i + 1).padStart(2)}. ` : ''}✗ ${labelOf(step)} — the page went to ${left.url}, outside browser.allowedOrigins; the step itself ran, no further steps run (checked after the navigation: not a network sandbox)`;
                }
                // FQA-07: an armed dialog is judged after the step that follows the "dialog" step (bounded: that step's own settle)
                const arm = session.dialogArm;
                if (arm && step.do !== 'dialog' && ++arm.steps >= 1) {
                    session.dialogArm = undefined;
                    if (stepOk && (arm.mismatch || !arm.consumed)) {
                        stepOk = false;
                        const why = arm.mismatch ? `a dialog appeared but its message was ${JSON.stringify(arm.mismatch)}, not one containing ${JSON.stringify(arm.expect)} (dismissed)` : 'the armed dialog did not appear';
                        lines[lines.length - 1] = `${o.number ? `${String(i + 1).padStart(2)}. ` : ''}✗ ${labelOf(step)} — ${why}`;
                    }
                }
                // a step that stopped because the call was cancelled: the batch ends as cancelled, its assertion did not run
                if (!stepOk && session.signal?.aborted)
                    cancelled = true;
                // FQA-22: only now is the step's result final. A step a guard failed is neither recorded for replay nor counted
                // as a passed assertion.
                if (step.do.startsWith('expect_') && !cancelled) {
                    assertions[stepOk ? 'passed' : 'failed']++;
                    o.onChecked?.(step, stepOk, lines[lines.length - 1] ?? '', i);
                }
                if (stepOk && r.recorded) {
                    // the session goes on in another window (one the step opened, or the one left when its window closed): a
                    // spec of one page cannot follow it, so the step says so where the export reads it (flows.ts)
                    if (session.page !== pageBefore && step.do !== 'window' && r.recorded.code && !r.recorded.code.startsWith('//'))
                        r.recorded.code += ' // fastqa:window the steps after this one act in another window';
                    o.onRecorded?.(r.recorded);
                }
                // the window since the last drain is the wait itself (plus what the page still did after the step before it)
                if (r.ok && fixedWait)
                    waited = await drain(lastOwner, 'gap');
                if (r.ok && INTERACTIVE.test(step.do)) {
                    watched[i] = { action, probed, executedAt, endedAt: Date.now(), ...where(session, urlBefore, pagesBefore, pageBefore) };
                    if (probed || NAVIGATES.test(step.do)) {
                        await drain(i, 'own');
                        lastOwner = i;
                    }
                }
                // the values entered are saved once this step's write was answered 2xx or 3xx, unless the page still holds them
                // in its fields (a refused form shown again with what was typed): for the rest of this call, a record that does
                // not show them is a lead (leads.ts echoLeads)
                if (r.ok && o.kind === 'act' && session.pendingEntries.length && session.page && /^(click|dblclick|press|check|uncheck|select)$/.test(step.do)) {
                    const wrote = [...obs.requests.values()].find((q) => q.batchId === batch.batchId && q.association?.actionId === action.actionId && !/^(GET|HEAD|OPTIONS)$/.test(q.method) && q.status !== undefined && q.status < 400);
                    if (wrote) {
                        // a page that does not answer: what its fields hold is not known, so nothing is taken as saved
                        const held = await ask('the fields of the page', (page) => page.evaluate(() => Array.from(document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]),textarea')).map((e) => e.value.trim()).filter(Boolean)).catch(() => []), undefined);
                        const sent = held ? session.pendingEntries.splice(0).map((e) => ({ ...e, answered: wrote.status })) : [];
                        const saved = sent.filter((e) => !(e.kind === 'text' && held.includes(e.value)));
                        if (saved.length)
                            session.justSaved = saved;
                        // The form itself, once it is loaded again, shows what was kept (leads.ts formLeads). Not when the answer was a
                        // page of its own with 200: that is the form shown again, refused, more often than a save
                        session.formSaved = wrote.main && wrote.status < 300 ? undefined : { url: urlBefore.split('#')[0], gen: genBefore, entries: sent };
                        if (sent.length)
                            session.entriesSaved++;
                    }
                }
            }
            finally {
                obs.actions.endAction(action, stepOk);
                events[i] = session.takeEvents();
            }
            // Agents add fixed waits out of habit, and they were a fifth of a session's time. One that passed without a
            // request, a change of the page or a dialog is said, so the habit can be dropped; a wait that was needed says nothing.
            if (waited && obs.stats.requests === requestsAtStart && !events[i].length && quiet(waited)) {
                const ms = Math.min(Number(step.value || 500), 10000);
                (facts[i] ??= []).push(`${FACT}idle: no request and no page change in these ${ms}ms (steps already wait for the page to settle)`);
            }
            if (!stepOk) {
                ok = false;
                // keep_going: a failed check is counted and the batch goes on; only an action that failed, or a cancel, ends it
                if (o.keepGoing && step.do.startsWith('expect_') && !cancelled) {
                    softFailed++;
                    continue;
                }
                failedAt = i + 1;
                if (!cancelled)
                    rest = steps.slice(i + 1);
                // the assertions after the failed step never ran: they are neither passed nor failed
                assertions.notRun = steps.slice(cancelled ? i : i + 1).filter((x) => x.do.startsWith('expect_')).length;
                break;
            }
        }
        // FQA-20: the final settle is for what the page may still do after the last action. It is skipped only when there is
        // nothing such: the last action was settled already, only assertions or waits followed, no request of this batch is
        // still open and the batch did not fail (a failure snapshot should show the page at rest).
        if (o.finalSettleMs && !cancelled && (unsettled || !ok || session.inflightSince(t0)))
            await session.settle(o.finalSettleMs, t0);
        await runStateChecks(session);
        // A value that did not hold (kept.ts): each control the batch set is read once more, now that the page is at rest,
        // when a step that may have changed it ran after it. Said under the step that set it.
        if (entered.size && !cancelled) {
            const read = await Promise.all([...entered.values()].map(async ({ i, e }) => {
                let last = -1;
                for (let j = watched.length - 1; j > i && last < 0; j--)
                    if (watched[j] && READ_AFTER.test(steps[j].do))
                        last = j;
                if (last < 0)
                    return undefined; // no such step ran after it (it failed, or the batch ended before it)
                // the batch itself went to a page after the value was set (goto, back): the control there is that page's own,
                // at its start, even when the address is the same. Only what the save itself made of the page is read.
                if (steps.some((x, j) => j > i && j < lines.length && NAVIGATES.test(x.do)))
                    return undefined;
                const now = await ask('a value the batch set', () => e.read(), undefined).catch(() => undefined);
                if (!now)
                    return undefined;
                // the step is named by its control, not by a bare ref: click "Update" says more than click "e12"
                const by = steps[last];
                const name = by.target && /^e\d+$/.test(by.target.trim()) ? session.hints.get(by.target.trim())?.id?.name : undefined;
                return { i, e, was: e.was, now, after: labelOf(name ? { ...by, target: name } : by) };
            }));
            const got = read.filter((x) => !!x);
            const sets = [...entered.values()];
            // a text of this batch that is empty now: the form was reset, and its boxes and lists went back with it
            const reset = got.some((g) => emptied(g.was, g.now));
            for (const g of got) {
                const line = reset && g.was.kind !== 'text' ? undefined : keptLine(g.was, g.now, g.after);
                if (!line)
                    continue;
                // a later step set this very control, named in another way (its ref, a selector): that step's own line tells
                // what became of it. Another control with the same value is no reason to say nothing
                const again = sets.filter((x) => x.i > g.i);
                const here = again.length ? await g.e.at().catch(() => undefined) : undefined;
                const same = here ? await Promise.all(again.map(async (x) => { const l = await x.e.at().catch(() => undefined); return !!l && sameControl(here, l); })) : [];
                if (!same.includes(true))
                    (facts[g.i] ??= []).push(FACT + line);
            }
        }
        // the gap after the last watched action closes now; a batch of navigations only (open) has nothing to judge
        if (watched.some((w) => w?.probed) && lastOwner >= 0)
            await drain(lastOwner, 'gap');
        // Silent failures and dead clicks are judged on everything until now. When one is suspected, the page gets one more
        // bounded settle first: a debounced request or a late message is not a false alarm. The normal path never waits.
        let all = judge(session, watched, windows, events);
        judged = { all, gen: generation() };
        if (!cancelled && !unansweredRead(session.page) && all.some((e) => suspicious(e, obs))) {
            // a page that is quiet may still have a timer pending (a debounced save, a delayed message): give the latest
            // action one second in all, then let the page settle
            const latest = Math.max(...watched.map((w) => w?.executedAt ?? 0));
            await sleep(Math.max(0, latest + SUSPECT_WAIT_MS - Date.now()));
            await session.settle(1500, t0);
            if (lastOwner >= 0)
                await drain(lastOwner, 'gap');
            const late = session.takeEvents();
            if (late.length)
                events[lastOwner >= 0 ? lastOwner : events.length - 1]?.push(...late);
            all = judge(session, watched, windows, events);
            judged = { all, gen: generation() };
        }
        const j = {
            sentAgain: (r) => obs.sentAgain(r), expected: (r) => obs.quality.isExpected(r),
            // only asked when a FALSE-FAILURE is otherwise supported (rare): a bounded scan of the retained requests
            failedSince: (ms) => { for (const r of obs.requests.values())
                if (r.startedMs >= ms && r.firstParty && failed(r))
                    return true; return false; },
        };
        // a page that did not answer after the steps: what its probes saw is not known, so no rule judges its effects (a
        // click would read as one that did nothing) and no effect is said
        blind = !!unansweredRead(session.page);
        for (const e of all) {
            if (blind)
                break;
            // for behaviour signatures: from what was already judged, no page access. Probe data comes from the page: a page
            // that tampers with it must never break a run.
            try {
                e.action.told = toldOf(e);
            }
            catch { /* unreadable probe data: no feedback categories */ }
            if (!NAVIGATES.test(e.action.do))
                try {
                    obs.quality.onAction(e, j);
                }
                catch { /* a rule must never break a run */ }
        }
        // a failed call's reason comes from its body, when capture is on: give a body that is being read a moment
        const end = Date.now() + 200;
        while (all.some((e) => e.requests.some((r) => failed(r) && r.body?.state === 'pending')) && Date.now() < end)
            await sleep(20);
    }
    finally {
        session.strictNow = undefined;
        obs.actions.endBatch(batch, ok);
    }
    // the read steps: said together once the batch has run (lines all of them hold are given once)
    for (const [i, f] of readFacts(reads, steps.filter((s) => s.do === 'read').length, (u) => session.redactor.pageUrl(u)))
        (facts[i] ??= []).push(...f.map((l) => FACT + l));
    let text = lines;
    const ties = [];
    if (o.facts) {
        // FQA-19: the effects judged above are reused when nothing new was observed since (no new window, event or request);
        // otherwise judged again, so a late request or message still shows in the facts
        const effects = judged && judged.gen === generation() ? judged.all : judge(session, watched, windows, events);
        const byStep = new Map(effects.map((e) => [e.action.actionId, e]));
        // the fields of a submitted form that the page marks as wrong now: what a refusal without words is about (forms.ts)
        const marks = new Map();
        for (const [i, sub] of submits)
            marks.set(i, new Set(await ask('the marked fields of the page', (page) => page.evaluate(markedInPage, sub.fields.map((f) => f.ref)).catch(() => []), [])));
        const refusalOf = (e, marked) => {
            const ps = [e.probe, e.gap].filter((p) => !!p);
            // a field an error message stands beside is named by it, in whatever language it is said
            const beside = ps.flatMap((p) => [...p.messages, ...(p.toned ?? [])].map((m) => m.field).filter((f) => !!f));
            return { said: ps.flatMap((p) => [...p.messages.map((m) => m.text), ...p.texts, ...(p.toned ?? []).map((t) => t.text), ...p.invalid.map((x) => x.message)]), invalid: ps.flatMap((p) => p.invalid.map((x) => x.name)), marked: beside.length ? new Set([...marked, ...beside]) : marked };
        };
        // where the next step's lines begin in the text: its ties are named by its last line
        let at = earlier.length ? 1 : 0;
        text = [
            ...(earlier.length ? [`${FACT}before this batch: ${earlier.map(eventText).join(' · ')}`] : []),
            ...lines.flatMap((l, i) => {
                const w = watched[i];
                const e = w ? byStep.get(w.action.actionId) : undefined;
                const said = e && !blind && !NAVIGATES.test(e.action.do) ? effectLine(e, events[i] ?? [], goneAfter(windows, i)) : undefined;
                // a click that submitted a form: what its fields still wait for, once the form went out (forms.ts)
                const sub = submits.get(i);
                let more = [];
                if (sub && e)
                    try {
                        more = sentIdeas(sub.lines, sub.fields, formSent(e) ? 'sent' : deadSubmit(e) ? 'silent' : 'refused', session.ideasSaid, session.sentWith, session.typed, formSent(e) ? undefined : refusalOf(e, marks.get(i) ?? new Set()));
                    }
                    catch { /* probe data the page tampered with: no ideas */ }
                const eff = more.length ? (said ? `${said} · ${more.join(' · ')}` : FACT + more.join(' · ')) : said;
                const own = !eff && events[i]?.length ? `${FACT}${events[i].map(eventText).join(' · ')}` : undefined;
                // what the page said in answer to it and no longer shows at the end: the page text of the result cannot carry it
                let lost;
                if (w && PROBED.test(steps[i].do))
                    try {
                        lost = lostLine(windows, i, (t) => session.redactor.text(t));
                    }
                    catch { /* probe data the page tampered with */ }
                const mine = [l, ...(facts[i] ?? []), ...(eff ? [eff] : []), ...(own ? [own] : []), ...(lost ? [lost] : [])];
                at += mine.length;
                if (e && !NAVIGATES.test(e.action.do))
                    try {
                        const ctl = sub ? controlOf(sub.lines) : undefined;
                        const said = tiedOf(e, ctl ? (label, t) => ctl(label) && (session.hintSaid(label, t), true) : undefined);
                        if (said.length)
                            ties.push({ after: at - 1, said });
                    }
                    catch { /* probe data the page tampered with: no ties */ }
                return mine;
            }),
        ];
    }
    let arrivedBy;
    for (const w of watched)
        if (w && (w.navigatedTo || w.newPage || w.windowNote))
            arrivedBy = { actionId: w.action.actionId, do: w.action.do, label: w.action.label };
    return { ok, lines, text, events: [earlier, ...events], failedAt, ms: Date.now() - t0, batchId: batch.batchId, steps: steps.length, assertions, requestsBefore, ...(arrivedBy ? { arrivedBy } : {}), ...(cancelled ? { cancelled } : {}), ...(softFailed ? { softFailed } : {}), ...(ties.length ? { ties } : {}), ...(paused !== undefined ? { paused } : {}), ...(rest?.length ? { rest } : {}), ...(asked ? { asked } : {}) };
}
/**
 * Whether a label the probe read is the name of a control in a listing (the page a form was sent from). The listing
 * cuts a long name, the probe cuts a long label: one that is the beginning of the other counts.
 */
function controlOf(lines) {
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    const names = new Set();
    for (const l of lines) {
        const m = /^\s*e\d+ \S+ "((?:[^"\\]|\\.)*)"/.exec(l);
        if (m)
            try {
                names.add(norm(JSON.parse(`"${m[1]}"`)));
            }
            catch { /* not a name */ }
    }
    const cut = (s) => (s.endsWith('…') ? s.slice(0, -1) : undefined);
    return (label) => {
        const want = norm(label);
        if (!want)
            return false;
        if (names.has(want))
            return true;
        const w = cut(want);
        for (const n of names) {
            const c = cut(n);
            if ((c !== undefined && c.length >= 12 && want.startsWith(c)) || (w !== undefined && w.length >= 12 && n.startsWith(w)))
                return true;
        }
        return false;
    };
}
/** Nothing a person would notice happened in the window: no DOM change, new text, message, validation, form state or scroll. */
const quiet = (p) => !p.mutations && !p.texts.length && !p.messages.length && !p.invalid.length && !p.marked && !p.changed && !p.scrolled;
/** Where the page went during the action: a new URL (redacted, path only on the same origin), a new tab. */
function where(session, urlBefore, pagesBefore, pageBefore) {
    const page = session.page;
    const strip = (u) => u.split('#')[0];
    let navigatedTo;
    if (page && !page.isClosed() && strip(page.url()) !== strip(urlBefore)) {
        const now = session.obs.redactor.pageUrl(page.url());
        try {
            const a = new URL(now);
            const b = new URL(urlBefore);
            navigatedTo = a.origin === b.origin ? a.pathname + a.search : now;
        }
        catch {
            navigatedTo = now;
        }
    }
    // another window is acted on than before the step: one the page opened (the one before it stays open), or the one
    // that takes over because the window acted on closed. Said as that, never as a page that went to another address
    let windowNote;
    if (page && pageBefore && page !== pageBefore && !page.isClosed()) {
        windowNote = pageBefore.isClosed()
            ? `the window closed: window ${session.windowName(page)} is acted on again`
            : `a new window opened and is acted on now: window ${session.windowName(page)}; window ${session.windowNo(pageBefore)} stays open`;
    }
    return { navigatedTo, newPage: (session.context?.pages().length ?? 0) > pagesBefore, ...(windowNote ? { windowNote } : {}) };
}
/** The effects of every watched action, from the windows and events known now. */
function judge(session, watched, windows, events) {
    const out = [];
    // FQA-19: one pass over the windows and one over the steps, instead of searching them again for every action
    const ownOf = new Map();
    const gapsOf = new Map();
    windows.forEach((x, k) => {
        if (x.kind === 'own') {
            if (!ownOf.has(x.owner))
                ownOf.set(x.owner, k);
        }
        else {
            let g = gapsOf.get(x.owner);
            if (!g)
                gapsOf.set(x.owner, (g = []));
            g.push(x);
        }
    });
    const nextProbed = new Array(watched.length);
    for (let j = watched.length - 1, n = events.length; j >= 0; j--) {
        nextProbed[j] = n;
        if (watched[j]?.probed)
            n = j;
    }
    watched.forEach((w, i) => {
        if (!w)
            return;
        const ownAt = ownOf.get(i) ?? -1;
        const gaps = gapsOf.get(i) ?? [];
        // the events of this step and of the passive steps after it, until the next watched step
        const evs = events.slice(i, nextProbed[i]).flat();
        const until = gaps.length ? gaps[gaps.length - 1].at : ownAt >= 0 ? windows[ownAt].at : w.endedAt;
        let others;
        out.push({
            action: w.action, requests: session.obs.requestsOf(w.action.actionId), bodyKey: session.obs.bodyKey,
            navigatedTo: w.navigatedTo, newPage: w.newPage, ...(w.windowNote ? { windowNote: w.windowNote } : {}), events: evs,
            probe: ownAt >= 0 ? windows[ownAt].data : undefined,
            gap: mergeProbes(gaps.map((g) => g.data)),
            after: ownAt >= 0 ? mergeProbes(windows.slice(ownAt + 1).map((x) => x.data)) : undefined,
            // the drain right before the action (what the page already showed) and the action's own latest one: an indicator a
            // later action shows is never blamed on this one
            before: ownAt > 0 && windows[ownAt - 1].kind === 'gap' ? windows[ownAt - 1].data : undefined,
            last: gaps.length ? gaps[gaps.length - 1].data : undefined,
            watchedMs: Math.max(0, until - w.executedAt),
            // read once, for a click that looks dead: from the action's start (a beacon its handler sends) until it was judged,
            // on the observer's clock. The fact line and the finding read the same list
            others: () => (others ??= session.obs.othersOf(w.action.actionId, w.action.startedMs, session.obs.now() - (Date.now() - until))),
        });
    });
    return out;
}
const suspicious = (e, obs) => {
    try {
        return !NAVIGATES.test(e.action.do) && (deadClick(e) || !!deadSubmit(e) || silentFailures(e, (r) => obs.sentAgain(r)).length > 0 || stuckLoading(e).length > 0);
    }
    catch {
        return false;
    } // probe data the page tampered with: no extra wait, no judgement
};
/** The ids of messages that went away in action i's own window or in the gap right after it. */
function goneAfter(windows, i) {
    return new Set(windows.filter((x) => x.owner === i).flatMap((x) => x.data?.gone ?? []));
}
/** Messages of one step said in its lost line, at most; the rest are counted. */
const LOST_MAX = 3;
/**
 * "↳ shown after this step, gone when the batch ended: alert "…" · "…"": the messages the page showed in answer to step
 * i (its own window and the gap after it: alerts, status lines, toasts, error and success notes, field messages) that
 * are no longer on the page when the batch ends. The page text of the result is read at the end, so a message on a page
 * that a later step left (goto, back, a click that loads another page or posts a form), or one that went away while
 * later steps ran, never reached the agent. Nothing is read from the page for it: the windows already name the document
 * they were read on (ProbeData.doc) and the messages that went away. undefined when nothing was lost, so a batch whose
 * page still shows its messages, or that showed none, gets no line.
 * A document the step itself loaded shows its static notices too (a status line in its header): there only a message
 * with a tone, an alert or a toast counts. A message that came and went in the step's own window is said in its effect line.
 */
export function lostLine(windows, i, redact = (t) => t) {
    const mine = windows.map((w, k) => ({ w, k })).filter((x) => x.w.owner === i);
    const ownAt = mine.find((x) => x.w.kind === 'own')?.k;
    if (ownAt === undefined)
        return undefined;
    const endDoc = windows[windows.length - 1]?.data?.doc;
    const beforeDoc = ownAt > 0 ? windows[ownAt - 1].data?.doc : undefined;
    const ownGone = new Set(windows[ownAt].data?.gone ?? []);
    const gapGone = new Set(mine.filter((x) => x.w.kind === 'gap').flatMap((x) => x.w.data?.gone ?? []));
    const said = [];
    const texts = [];
    const known = (t) => texts.some((s) => s === t || (t.endsWith('…') && s.startsWith(t.slice(0, -1))) || (s.endsWith('…') && t.startsWith(s.slice(0, -1))));
    const add = (text, kind) => {
        const t = String(text ?? '').replace(/\s+/g, ' ').trim();
        if (!t || known(t))
            return;
        texts.push(t);
        said.push(`${kind ? `${kind} ` : ''}${JSON.stringify(redact(t))}`);
    };
    for (const { w, k } of mine) {
        const d = w.data;
        if (!d)
            continue;
        // read on a document that is not the page at the end: everything on it is gone
        const left = !!d.doc && !!endDoc && d.doc !== endDoc;
        const fresh = w.kind === 'own' && !!d.doc && !!beforeDoc && d.doc !== beforeDoc;
        // the messages that went away after this window, on the same document
        const later = new Set(windows.slice(k + 1).flatMap((x) => x.data?.gone ?? []));
        for (const m of d.messages ?? []) {
            if (k === ownAt && (ownGone.has(m.id) || gapGone.has(m.id)))
                continue; // "came and went", in the effect line
            if (!left && !later.has(m.id))
                continue;
            if (fresh && !m.tone && !/^(alert|alertdialog|toast)$/.test(String(m.kind)))
                continue;
            add(m.text, String(m.kind));
        }
        // notes (an error or success area, a field's message) have no identity of their own: gone with their document
        if (left)
            for (const t of d.toned ?? [])
                add(t.text);
    }
    if (!said.length)
        return undefined;
    const more = said.length - LOST_MAX;
    return `${FACT}shown after this step, gone when the batch ended: ${said.slice(0, LOST_MAX).join(' · ')}${more > 0 ? ` (+${more} more)` : ''}`;
}
/** First-party images the page could not show, whose request (after redirects) did not fail: a failed one is a NET finding. */
function brokenImages(session, action, data) {
    const obs = session.obs;
    const assoc = () => (action ? { actionId: action.actionId, confidence: 'inferred', reason: 'the image failed while the action ran and settled' } : { confidence: 'unattributed', reason: 'no action in progress' });
    for (const src of data?.images ?? []) {
        if (src.startsWith(EMPTY_SRC)) {
            obs.quality.brokenImage('', assoc(), obs.redactor.text(src.slice(EMPTY_SRC.length)));
            continue;
        }
        let origin = '';
        try {
            origin = new URL(src).origin;
        }
        catch {
            continue;
        }
        if (!obs.firstParty.has(origin))
            continue;
        const url = obs.redactor.networkUrl(src);
        // the latest request for this URL, from the observer's index, and the redirects it led to
        let failedLoad = false;
        for (let x = obs.latestFor(url), n = 0; x && n < 10 && !failedLoad; x = x.redirectedTo ? obs.requests.get(x.redirectedTo) : undefined, n++)
            if (failed(x))
                failedLoad = true;
        if (!failedLoad)
            obs.quality.brokenImage(url, assoc());
    }
}
/** Configured UI expectations that follow a matching response (opt-in). Bounded: each check polls for at most its withinMs. */
async function runStateChecks(session) {
    const q = session.obs.quality;
    // a page that does not answer cannot be checked: the checks wait for a batch on a page that answers
    if (!q.stateChecks.length || !session.page || session.page.isClosed() || unansweredRead(session.page))
        return;
    for (const c of q.stateChecks.splice(0)) {
        const want = c.expectText !== undefined;
        const text = (c.expectText ?? c.expectNoText);
        const end = Date.now() + c.withinMs;
        let seen = false;
        do {
            try {
                seen = (await session.deepTexts()).some((x) => x.text.includes(text));
            }
            catch (e) {
                if (e instanceof PageNotAnswering)
                    return;
                seen = false;
            }
            if (seen === want)
                break;
            await sleep(50);
        } while (Date.now() < end);
        if (seen !== want)
            q.stateViolation(c, want ? `text ${JSON.stringify(text)} did not appear within ${c.withinMs}ms` : `text ${JSON.stringify(text)} is still visible`);
    }
}
/**
 * The quality section for a tool result: findings not shown yet (including late ones from earlier batches).
 * `assertions` (act results): the QA line also says whether anything was verified, so a run of steps is never read as a test.
 */
export function qualityOf(obs, requestsBefore = 0, assertions, clock, stepFailed = false) {
    if (!obs || !obs.quality.enabled)
        return undefined;
    return summarize(obs, { requestsBefore, assertions, clock, stepFailed });
}
/**
 * Run finalization for replay (MCP flow run and CLI): in strict mode a bounded drain of the requests still pending,
 * then the authoritative policy outcome. Observe mode never waits and never fails a run.
 */
export async function finalize(session) {
    const obs = session.obs;
    if (!obs || !obs.quality.enabled)
        return undefined;
    if (obs.cfg.enforce && obs.cfg.finalizeTimeoutMs > 0) {
        // Only the requests that were open when the run ended are waited for and judged. Traffic that starts later
        // (polling) is not part of this run: it neither delays finalization nor makes it "incomplete".
        const { pending } = await obs.drain(obs.cfg.finalizeTimeoutMs);
        return summarize(obs, { final: true, pending: pending.length });
    }
    return summarize(obs, { final: true });
}
/** Structured mirror of a tool result (opt-in: mcp.structuredContent). Execution, assertions and policy stay separate. */
export function structured(b, q, previous = 0) {
    return {
        execution: b ? { status: b.cancelled ? 'cancelled' : b.paused !== undefined ? 'paused' : b.ok ? 'passed' : 'failed', actionCount: previous + (b.paused ?? b.failedAt ?? b.steps), ...(b.softFailed ? { failedChecks: b.softFailed } : {}), durationMs: b.ms, batchId: b.batchId } : undefined,
        assertions: b?.assertions,
        quality: q?.block,
    };
}
