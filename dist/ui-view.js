/**
 * The words of the run view (ui-app.ts): what a person reads in the MCP App, made from the result text the agent reads.
 * The agent's text is written for a model: refs (e5), tool syntax (expect_text "…"), hints addressed to it ("go on: act
 * {run: …}"). A person gets the same facts as sentences: the steps ("Clicked "Save" (button)"), what changed on the page
 * ("Button "Go" is now "Done""), the QA line in parts, the leads. A ref becomes the name the agent was shown for it
 * (learnNames, per lane), or "an element shown earlier"; a ref never reaches the person. Text only: the page sets every
 * string with textContent.
 */
const STR = /"((?:[^"\\]|\\.)*)"/g;
const unq = (s) => { try {
    return JSON.parse(`"${s}"`);
}
catch {
    return s;
} };
const strings = (s) => [...s.matchAll(STR)].map((m) => unq(m[1]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Remembers the names of refs from a result the agent was given ("e5 button "Save"", "+ e7 link "Checkout""). */
export function learnNames(text, names) {
    for (const line of text.split('\n')) {
        const m = /^(?:[-+] )?(e\d+) ([a-z][\w-]*) "((?:[^"\\]|\\.)*)"/.exec(line);
        if (!m)
            continue;
        names.delete(m[1]);
        names.set(m[1], `${m[2]} ${JSON.stringify(unq(m[3]))}`);
        if (names.size > 2000)
            names.delete(names.keys().next().value);
    }
}
/** A target as a person reads it: a ref by its name and role, anything else quoted. */
function target(t, names) {
    if (t === undefined)
        return '';
    if (/^e\d+$/.test(t)) {
        const n = names.get(t);
        const m = n ? /^([\w-]+) (".*")$/.exec(n) : null;
        return m ? `${m[2]} (${m[1]})` : 'an element shown earlier';
    }
    return JSON.stringify(t);
}
/** A target, and a step from the step itself, as a person reads them: for the bug reports (marks.ts). */
export const targetWords = (t, names) => target(t, names);
export const stepWords = (kind, t, v, names) => stepSentence(kind, [t, v].filter((x) => x !== undefined), names);
/** Refs inside a free text (a note under a step) become names, or go. */
const noRefs = (s, names) => s.replace(/\b(e\d+)\b(?: )?/g, (all, r) => { const n = names.get(r); return n ? `${n} ` : ''; }).trim();
/** Steps whose one quoted part is the value (the others: the target). */
const VALUE_FIRST = new Set(['goto', 'press', 'wait', 'expect_text', 'expect_no_text', 'expect_url', 'expect_title', 'dialog', 'cookies', 'expect_no_errors', 'expect_accessible']);
/** What a step aimed by a point did, as a person reads it. */
const VISUAL_VERB = { click: 'Clicked', dblclick: 'Double-clicked', rightclick: 'Right-clicked', hover: 'Moved the pointer', scroll: 'Turned the wheel', drag: 'Dragged' };
function stepSentence(kind, args, names) {
    const [t0, v0] = args.length >= 2 ? args : VALUE_FIRST.has(kind) ? [undefined, args[0]] : [args[0], undefined];
    const T = target(t0, names);
    const v = v0 ?? '';
    const V = JSON.stringify(v);
    switch (kind) {
        case 'goto': return `Opened ${v}`;
        case 'click': return `Clicked ${T}`;
        case 'dblclick': return `Double-clicked ${T}`;
        case 'rightclick': return `Right-clicked ${T}`;
        case 'hover': return `Hovered over ${T}`;
        case 'fill': return `Filled ${T} with ${V}`;
        case 'type': return `Typed ${V} into ${T}`;
        case 'press': return t0 ? `Pressed ${v} in ${T}` : `Pressed ${v}`;
        case 'select': return `Chose ${V} in ${T}`;
        case 'check': return `Ticked ${T}`;
        case 'uncheck': return `Unticked ${T}`;
        case 'wait': return t0 ? `Waited for ${T}` : `Waited ${v || 500} ms`;
        case 'read': return t0 ? `Read ${T}` : 'Read the page';
        case 'pause': return 'Paused';
        case 'back': return 'Went back';
        case 'window': return v === 'close' ? `Closed window ${t0 ?? ''}`.trim() : `Went on in window ${t0 ?? ''}`.trim();
        case 'scroll': return t0 ? `Scrolled ${T}` : 'Scrolled the page';
        case 'swipe': return `Swiped ${T}${v ? ` ${v}` : ''}`;
        case 'upload': return `Uploaded ${V} to ${T}`;
        case 'dialog': return `Answered a dialog: ${v}`;
        case 'cookies': return `Cookie banner: ${v}`;
        case 'ask': return `Asked: ${V}`;
        case 'expect_text': return t0 ? `Checked that ${T} shows ${V}` : `Checked that the page shows ${V}`;
        case 'expect_no_text': return t0 ? `Checked that ${T} does not show ${V}` : `Checked that the page does not show ${V}`;
        case 'expect_url': return `Checked that the address is ${V}`;
        case 'expect_title': return `Checked that the title is ${V}`;
        case 'expect_value': return `Checked that ${T} holds ${V}`;
        case 'expect_visible': return `Checked that ${T} is visible`;
        case 'expect_hidden': return `Checked that ${T} is hidden`;
        case 'expect_enabled': return `Checked that ${T} is enabled`;
        case 'expect_disabled': return `Checked that ${T} is disabled`;
        case 'expect_count': return `Checked that there are ${v} ${T}`;
        case 'expect_request': return `Checked that ${t0 ?? ''} answered ${v}`.replace('  ', ' ');
        case 'expect_no_errors': return 'Checked that there were no errors';
        case 'expect_accessible': return `Checked accessibility${v ? ` (${v})` : ''}`;
        case 'expect_permission': return `Checked the permission ${t0 ?? v}`;
        default: return `${cap(kind.replace(/_/g, ' '))} ${args.map((a) => JSON.stringify(a)).join(' ')}`.trim();
    }
}
/** A locator as code ("page.getByRole("button", { "name": "Go" })") as a person reads it ("button "Go""). */
function locatorWords(code) {
    const parts = [...code.matchAll(/\.(getByRole|getByText|getByLabel|getByPlaceholder|getByTestId|getByTitle|getByAltText|locator|first|last|nth|filter)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)];
    if (!parts.length)
        return code;
    let out = '';
    for (const [, fn, raw] of parts) {
        const s = strings(raw);
        if (fn === 'getByRole') {
            const name = /"name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
            out = `${s[0] ?? 'element'}${name ? ` ${JSON.stringify(unq(name[1]))}` : ''}`;
        }
        else if (fn === 'getByTestId')
            out = `test id ${JSON.stringify(s[0] ?? '')}`;
        else if (['getByText', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByAltText', 'locator'].includes(fn))
            out = JSON.stringify(s[0] ?? raw);
        else if (fn === 'first')
            out += ' (first)';
        else if (fn === 'last')
            out += ' (last)';
        else if (fn === 'nth')
            out += ` (number ${Number(raw) + 1})`;
        else if (fn === 'filter')
            out += ' (filtered)';
    }
    return out || code;
}
const valueWords = (raw) => {
    const re = /new RegExp\("((?:[^"\\]|\\.)*)"/.exec(raw) ?? /^\/(.*)\/[a-z]*$/.exec(raw.trim());
    if (re)
        return `matching /${unq(re[1])}/`;
    const s = strings(raw);
    return s.length ? JSON.stringify(s[0]) : raw.trim();
};
/** A script's check as code ("expect(page.getByRole("button")).toHaveText("Done")") in words. */
function checkWords(code) {
    const m = /^expect\((.*)\)\.(not\.)?(\w+)\((.*)\)$/.exec(code.trim());
    if (!m)
        return undefined;
    const [, subject, not, matcher, raw] = m;
    const who = subject.trim() === 'page' ? 'the page' : locatorWords(subject);
    const v = valueWords(raw);
    const neg = !!not;
    switch (matcher) {
        case 'toHaveText': return `Checked that ${who} ${neg ? 'does not show' : 'shows'} ${v}`;
        case 'toContainText': return `Checked that ${who} ${neg ? 'does not contain' : 'contains'} ${v}`;
        case 'toHaveValue': return `Checked that ${who} ${neg ? 'does not hold' : 'holds'} ${v}`;
        case 'toBeVisible': return `Checked that ${who} is ${neg ? 'not ' : ''}visible`;
        case 'toBeHidden': return `Checked that ${who} is ${neg ? 'not ' : ''}hidden`;
        case 'toBeChecked': return `Checked that ${who} is ${neg ? 'not ' : ''}ticked`;
        case 'toBeEnabled': return `Checked that ${who} is ${neg ? 'not ' : ''}enabled`;
        case 'toBeDisabled': return `Checked that ${who} is ${neg ? 'not ' : ''}disabled`;
        case 'toHaveCount': return `Checked that there are ${raw.trim()} ${who}`;
        case 'toHaveURL': return `Checked that the address is ${neg ? 'not ' : ''}${v}`;
        case 'toHaveTitle': return `Checked that the title is ${neg ? 'not ' : ''}${v}`;
        default: return `Checked ${who}: ${matcher}${neg ? ' (not)' : ''} ${v}`.trim();
    }
}
const ACTION_VERBS = { click: 'Clicked', dblclick: 'Double-clicked', hover: 'Hovered over', fill: 'Filled', type: 'Typed into', pressSequentially: 'Typed into', press: 'Pressed a key in', selectOption: 'Chose an option in', check: 'Ticked', uncheck: 'Unticked', setChecked: 'Set', goto: 'Opened', reload: 'Reloaded the page', goBack: 'Went back' };
/** A script's action as code ("click page.getByRole(…)", "fill page.getByLabel("Email") "…"") in words. */
function actionWords(code) {
    const m = /^(\w+)(?: (page\..*?))?(?: ("(?:[^"\\]|\\.)*"))?$/.exec(code.trim());
    if (!m)
        return code;
    const [, op, loc, val] = m;
    const verb = ACTION_VERBS[op] ?? cap(op);
    if (op === 'goto')
        return `Opened ${val ? unq(val.slice(1, -1)) : loc ?? ''}`.trim();
    const who = loc ? ` ${locatorWords(loc)}` : '';
    const what = val ? (op === 'fill' ? ` with ${val}` : ` ${val}`) : '';
    return `${verb}${who}${what}`;
}
/** The result of a call (act, a run control) as the view model. */
export function humanResult(text, names) {
    const lines = text.split('\n');
    const first = lines[0] ?? '';
    const v = { status: 'done', headline: noRefs(first, names), steps: [], changes: [], diff: [], page: {}, leads: [], notes: [] };
    let m;
    if ((m = /^PASSED (\d+)\/(\d+) steps/.exec(first))) {
        v.status = 'passed';
        v.headline = m[2] === '1' ? '1 step passed' : `${m[2]} steps passed`;
    }
    else if ((m = /^FAILED at step (\d+)\/(\d+)/.exec(first))) {
        v.status = 'failed';
        v.headline = `Failed at step ${m[1]} of ${m[2]}`;
    }
    else if ((m = /^FAILED (\d+) of (\d+) checks/.exec(first))) {
        v.status = 'failed';
        v.headline = `${m[1]} of ${m[2]} checks failed`;
    }
    else if ((m = /^PAUSED after (\d+)\/(\d+) steps/.exec(first))) {
        v.status = 'paused';
        v.headline = `Paused after step ${m[1]} of ${m[2]}`;
    }
    else if ((m = /^PAUSED script R-\d+ at (C-\d+)(?: "((?:[^"\\]|\\.)*)")?/.exec(first))) {
        v.status = 'paused';
        v.checkpoint = { ...(m[2] ? { label: unq(m[2]) } : {}) };
        v.headline = m[2] ? `Script paused at ${JSON.stringify(unq(m[2]))}` : 'Script paused at a checkpoint';
    }
    else if ((m = /^(PASSED|FAILED) script(?: R-\d+)? (?:in|after) \d+ms: ([^|]*)/.exec(first))) {
        v.status = m[1] === 'PASSED' ? 'passed' : 'failed';
        const counts = m[2].replace(/\(.*$/, '').split(',').map((s) => s.trim()).filter((s) => s && !/^0 /.test(s));
        v.headline = `Script ${m[1] === 'PASSED' ? 'finished' : 'failed'}${counts.length ? `: ${counts.join(', ')}` : ''}`;
    }
    else if (/^CANCELLED script/.test(first) || /^Run R-\d+ (cancelled|expired)/.test(first)) {
        v.status = 'cancelled';
        v.headline = 'Script cancelled';
    }
    let mode = 'steps';
    const changed = new Map();
    const order = [];
    for (const raw of lines.slice(1)) {
        const line = raw.replace(/\s+$/, '');
        if (!line)
            continue;
        if (line === '--- changes ---') {
            mode = 'changes';
            continue;
        }
        if (line === '--- page now ---') {
            mode = 'page';
            continue;
        }
        if (/^QA: /.test(line)) {
            const p = line.slice(4).split(' · ');
            v.qa = { verdict: p[0], parts: p.slice(1) };
            continue;
        }
        if (/^url: /.test(line)) {
            v.page.url = line.slice(5);
            continue;
        }
        if (/^title: /.test(line)) {
            v.page.title = line.slice(7);
            continue;
        }
        if (/^(screenshot saved:|… |- … )/.test(line))
            continue;
        if (/^returned: /.test(line)) {
            v.returned = line.slice(10);
            continue;
        }
        if (/^checkpoint data: /.test(line)) {
            v.checkpoint = { ...v.checkpoint, data: line.slice(17) };
            continue;
        }
        if (line === '(no visible changes)')
            continue;
        const note = /^(\s*)↳ (.*)$/.exec(line);
        if (note) {
            const body = note[2];
            if (/^(go on: |the script asks the person: )/.test(body))
                continue; // hints for the agent: the view has the buttons and the question
            if (/^C-\d+ /.test(body))
                continue; // a failed check's id and counts: the view has them with its buttons (actView)
            if (/^lead: /.test(body)) {
                v.leads.push(noRefs(body.slice(6), names));
                continue;
            }
            const last = v.steps[v.steps.length - 1];
            // what a read step brought back ("read /: "…"", "read /cart (dialog): "…"")
            const said = /^read [^:]*: (.*)$/.exec(body);
            const words = said ? `The page says: ${said[1]}` : noRefs(body, names);
            if (note[1] && last)
                last.notes.push(words);
            else
                v.notes.push(words);
            continue;
        }
        const step = /^([✓✗]) (.*)$/.exec(line);
        if (step && mode === 'steps') {
            const ok = step[1] === '✓';
            let rest = step[2];
            const ms = /\((\d+)ms\)\s*$/.exec(rest);
            if (ms)
                rest = rest.slice(0, ms.index).trim();
            let reason;
            const dash = rest.indexOf(' — ');
            if (dash >= 0) {
                reason = rest.slice(dash + 3);
                rest = rest.slice(0, dash);
            }
            // a script's own check or action, as code
            const code = /^(expect\(.*\)\.(?:not\.)?\w+\(.*?\)) failed: (.*)$/.exec(rest);
            const visual = /^([a-z]+) \[visual\](?: "((?:[^"\\]|\\.)*)")?/.exec(rest);
            let text;
            if (code) {
                text = checkWords(code[1]) ?? code[1];
                reason = code[2];
            }
            else if (/^expect\(/.test(rest))
                text = checkWords(rest) ?? rest;
            // aimed by a point of a screenshot: the quoted part is what the agent said it aimed at, not a name on the page
            else if (visual)
                text = `${VISUAL_VERB[visual[1]] ?? cap(visual[1])} at a point of a screenshot${visual[2] ? `, aiming at ${JSON.stringify(unq(visual[2]))}` : ''}`;
            else {
                const k = /^([a-z_]+)(.*)$/.exec(rest);
                const kind = k?.[1] ?? '';
                const args = strings((k?.[2] ?? '').split(' → ')[0].replace(/ within "(?:[^"\\]|\\.)*"/, ''));
                text = k ? stepSentence(kind, args, names) : rest;
            }
            v.steps.push({ ok, text, ...(ms ? { ms: Number(ms[1]) } : {}), ...(reason ? { reason: noRefs(reason, names) } : {}), notes: [] });
            continue;
        }
        if (mode === 'changes') {
            const c = /^([-+]) (e\d+) ([\w-]+) "((?:[^"\\]|\\.)*)"/.exec(line);
            if (c) {
                const e = changed.get(c[2]) ?? { role: c[3] };
                if (c[1] === '-')
                    e.from = unq(c[4]);
                else
                    e.to = unq(c[4]);
                if (!changed.has(c[2]))
                    order.push(c[2]);
                changed.set(c[2], e);
            }
            continue;
        }
        if (mode === 'page')
            continue;
        if (/^log: /.test(line)) {
            v.notes.push(line);
            continue;
        }
    }
    for (const ref of order) {
        const e = changed.get(ref);
        if (e.from !== undefined && e.to !== undefined) {
            v.changes.push(`${cap(e.role)} ${JSON.stringify(e.from)} is now ${JSON.stringify(e.to)}`);
            v.diff.push({ kind: 'changed', role: e.role, from: e.from, to: e.to });
        }
        else if (e.to !== undefined) {
            v.changes.push(`New ${e.role} ${JSON.stringify(e.to)}`);
            v.diff.push({ kind: 'added', role: e.role, to: e.to });
        }
        else {
            v.changes.push(`Gone: ${e.role} ${JSON.stringify(e.from)}`);
            v.diff.push({ kind: 'removed', role: e.role, from: e.from });
        }
    }
    return v;
}
/** A run's journal (evidence {view: "run"}) as events in words, with its state and where to read on. */
export function humanJournal(text) {
    const lines = text.split('\n');
    const head = /^run (R-\d+) \((.+?)\)/.exec(lines[0] ?? '');
    const out = { state: head?.[2] ?? '', cursor: 0, events: [] };
    for (const line of lines.slice(1)) {
        const next = /after: (\d+)\}/.exec(line);
        if (next) {
            out.cursor = Number(next[1]);
            continue;
        }
        const e = /^(\d+) \+([\d.]+s) (\w+)(?: ([✓✗]))? (.*)$/.exec(line);
        if (!e)
            continue;
        const [, seq, at, kind, mark, body] = e;
        const ok = mark ? mark === '✓' : null;
        let text = body;
        if (kind === 'run') {
            text = /^started/.test(body) ? 'Script started' : body === 'completed' ? 'Script finished' : /^cancelled/.test(body) ? 'Script cancelled' : /^failed/.test(body) ? `Script failed${body.slice(6) ? `: ${body.slice(6).replace(/^:\s*/, '')}` : ''}` : cap(body);
        }
        else if (kind === 'checkpoint') {
            const p = /^paused at C-\d+(?: "((?:[^"\\]|\\.)*)")?/.exec(body);
            text = p ? (p[1] ? `Paused at ${JSON.stringify(unq(p[1]))}` : 'Paused at a checkpoint') : /^resumed/.test(body) ? (/intervention/.test(body) ? 'Resumed after changes on the page' : 'Resumed') : cap(body);
        }
        else if (kind === 'action')
            text = actionWords(body);
        else if (kind === 'check')
            text = checkWords(body.replace(/ failed: .*$/, '')) ?? body;
        else if (kind === 'read')
            text = `Read ${locatorWords(body.replace(/^\w+ /, ''))}`;
        else if (kind === 'intervention')
            text = `Changed meanwhile: ${body}`;
        out.events.push({ seq: Number(seq), at, ok, text });
        out.cursor = Math.max(out.cursor, Number(seq));
    }
    return out;
}
