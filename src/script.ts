/**
 * act {script}: the agent writes JavaScript against a Playwright-like `page`, the API models already know, and one call
 * can go through a whole journey, every record of a list or every variant of a form, with loops, conditions and
 * arithmetic, returning only what it wants to see.
 *
 * Where the code runs: in a page of a browser context of its own (about:blank, every request of it refused), never in
 * Node and never in the page under test. Its only way out is one binding to this file (bridge). The browser's sandbox
 * is the boundary: the code has no file, no process, no network and no access to the application's page.
 *
 * What the code can do, through the bridge, and how:
 * - actions (goto, click, fill, select, check, press, …) run as one-step batches of the ordinary runner (exec.ts): the
 *   same resolution, allowed-origins checks, settle, observer actions and correlation, QA findings and recording for
 *   replay as an act step. A Playwright locator is resolved here, on the page under test, to exactly one element
 *   (strict, as Playwright is), stamped with a ref as a snapshot stamps one, with its identity and the agent's own
 *   Playwright expression as the recorded code; the runner then acts on that ref.
 * - reads (innerText, allInnerTexts, inputValue, count, …) read the page under test, never a password, and every text
 *   goes through the lane's redactor before the code sees it.
 * - checks (expect(locator).toHaveText …) poll as Playwright's do, up to the step timeout, and count as assertions.
 * Bounded: SCRIPT_MS a script, SCRIPT_OPS bridge operations, RETURN_BYTES of what it returns. Bridge operations run one
 * at a time (a Promise.all of clicks is carried out in order, never at once on one page).
 */
import type { Locator, Page } from 'playwright';
import type { Session } from './session.js';
import { runBatch, type BatchResult } from './exec.js';
import { pageLeads } from './leads.js';

/** One script's time, from start to its answer: under the 60 s a client waits for an answer by default (MCP SDK). */
export const SCRIPT_MS = 55_000;
/** Bridge operations (actions, reads, checks) one script may make. */
const SCRIPT_OPS = 600;
/** What a script returns, as JSON; what it logs. */
const RETURN_BYTES = 16_000; const LOG_BYTES = 4_000;
/** One waitForTimeout, and one innerText. */
const WAIT_MAX_MS = 5_000; const TEXT_CHARS = 20_000;
/** Elements one allInnerTexts gives. */
const ITEMS_MAX = 500;
/** How long a check polls (Playwright's default) and a locator waits for its element. */
const CHECK_MS = 5_000;

export class ScriptError extends Error {}

type Part = { m: string; a: unknown[] };
/** The locator methods a script may chain: the ways to find an element, never one that runs code. */
const FIND = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']);
const PICK = new Set(['nth', 'first', 'last', 'filter']);
/** Options a script may give a finder (getByRole's name, exact, …): plain values only. */
const OPTION_KEYS = new Set(['name', 'exact', 'hasText', 'hasNotText', 'checked', 'disabled', 'expanded', 'level', 'pressed', 'selected', 'includeHidden']);

/** A value from the sandbox: a string, number or boolean, a /regex/ ({__re, flags}), or options of those. */
function revive(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') { if (v.length > 2_000) throw new ScriptError('a locator argument longer than 2,000 characters'); return v; }
  if (typeof v === 'number' || typeof v === 'boolean' || v === undefined || v === null) return v;
  if (typeof v === 'object' && depth === 0) {
    const o = v as Record<string, unknown>;
    if (typeof o.__re === 'string') {
      const flags = typeof o.flags === 'string' ? o.flags.replace(/g/g, '') : '';
      if (o.__re.length > 500 || !/^[imsuy]*$/.test(flags)) throw new ScriptError('a regular expression longer than 500 characters or with unknown flags');
      return new RegExp(o.__re, flags);
    }
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) {
      if (!OPTION_KEYS.has(k)) throw new ScriptError(`locator option ${JSON.stringify(k)} is not available`);
      out[k] = revive(x, 1);
    }
    return out;
  }
  if (typeof v === 'object' && depth === 1 && v && typeof (v as { __re?: unknown }).__re === 'string') return revive(v, 0);
  throw new ScriptError('a locator argument that is not a string, a number, a boolean or a /regex/');
}

/** The locator a chain stands for, on the page under test, and its Playwright code (recorded for replay and export). */
function build(page: Page, chain: Part[]): { loc: Locator; code: string } {
  if (!Array.isArray(chain) || !chain.length || chain.length > 12) throw new ScriptError('a locator of 1 to 12 parts');
  let cur: Page | Locator = page; let code = 'page';
  for (const p of chain) {
    const a = (Array.isArray(p?.a) ? p.a : []).slice(0, 3).map((x) => revive(x));
    if (FIND.has(p.m)) {
      cur = (cur as unknown as Record<string, (...x: unknown[]) => Locator>)[p.m](...a);
    } else if (PICK.has(p.m) && cur !== page) {
      const l = cur as Locator;
      if (p.m === 'nth') { const i = Number(a[0]); if (!Number.isInteger(i)) throw new ScriptError('nth needs a whole number'); cur = l.nth(i); }
      else if (p.m === 'first') cur = l.first();
      else if (p.m === 'last') cur = l.last();
      else cur = l.filter((a[0] ?? {}) as Parameters<Locator['filter']>[0]);
    } else throw new ScriptError(`${String(p?.m)} is not available on a locator here`);
    code += `.${p.m}(${(Array.isArray(p.a) ? p.a : []).map((x) => (x && typeof x === 'object' && '__re' in (x as object) ? `/${(x as { __re: string }).__re}/${(x as { flags?: string }).flags ?? ''}` : JSON.stringify(x))).join(', ')})`;
  }
  return { loc: cur as Locator, code };
}

/** In the page under test: the element gets a ref as a snapshot gives one, with a selector path and its role and name. */
function stampInPage(el: Element, base: number): { ref: string; hint: string; role: string; name: string } {
  const w = window as any; w.__fq = w.__fq || { n: 0 }; w.__fq.n = Math.max(w.__fq.n, base);
  let ref = el.getAttribute('data-fq');
  if (!ref) { ref = 'e' + (++w.__fq.n); el.setAttribute('data-fq', ref); }
  const path: string[] = []; let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && path.length < 8) {
    if (cur.id) { path.unshift('#' + CSS.escape(cur.id)); break; }
    const tag = cur.tagName.toLowerCase(); const p: Element | null = cur.parentElement; const self: Element = cur;
    const sib = p ? Array.from(p.children).filter((c) => c.tagName === self.tagName) : [self];
    path.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(self) + 1})` : tag);
    cur = p;
  }
  const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || (tag === 'a' && el.hasAttribute('href') ? 'link' : tag === 'button' || /^(button|submit|reset)$/.test(type) ? 'button'
    : tag === 'select' ? 'combobox' : tag === 'textarea' || (tag === 'input' && !/^(checkbox|radio|range|file|hidden)$/.test(type)) ? 'textbox' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : tag);
  const labelled = (el as HTMLInputElement).labels?.[0]?.innerText;
  const name = (el.getAttribute('aria-label') || labelled || (el as HTMLElement).innerText || el.getAttribute('placeholder') || (el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { ref, hint: path.join(' > '), role, name };
}

interface Tally { actions: number; reads: number; checks: { passed: number; failed: number }; batches: BatchResult[]; failedLine?: string; leads: string[] }

/** The bridge: one operation of the script, carried out on the lane's page. */
async function operate(session: Session, t: Tally, op: string, a: Record<string, any>, o: { scope?: string; onRecorded: (r: any) => void }): Promise<unknown> {
  const page = session.page;
  if (!page) throw new ScriptError('no page open');
  const act = async (step: { do: string; target?: string; value?: string; timeout?: number }) => {
    const b = await runBatch(session, [step], { kind: 'act', scope: o.scope, facts: false, onRecorded: o.onRecorded });
    t.batches.push(b); t.actions++;
    if (b.cancelled) throw new ScriptError('cancelled');
    if (b.ok) t.leads.push(...await pageLeads(session.page, session.leadsSaid, undefined, { typed: session.typed, entries: session.justSaved }));
    if (!b.ok) { t.failedLine = b.lines[b.lines.length - 1]; throw new ScriptError(b.lines[b.lines.length - 1] ?? 'the step failed'); }
    return null;
  };
  const resolveOne = async (chain: Part[]): Promise<{ ref: string; code: string }> => {
    const { loc, code } = build(page, chain);
    await loc.first().waitFor({ state: 'attached', timeout: CHECK_MS }).catch(() => { throw new ScriptError(`${code} matches no element`); });
    const n = await loc.count();
    if (n > 1) throw new ScriptError(`strict mode: ${code} matches ${n} elements; use .first(), .nth(i) or a narrower locator`);
    const s = await loc.evaluate(stampInPage, session.refBase);
    session.refBase = Math.max(session.refBase, Number(s.ref.slice(1)) || 0);
    session.hints.set(s.ref, { hint: s.hint, code, gen: session.docGen, id: s.name ? { role: s.role, name: s.name } : undefined });
    return { ref: s.ref, code };
  };
  const text = (v: string | null) => (v === null ? null : session.redactor.text(v.length > TEXT_CHARS ? v.slice(0, TEXT_CHARS) + '…' : v));
  switch (op) {
    case 'goto': {
      const url = String(a.url ?? ''); let abs: string;
      try { abs = new URL(url, page.url()).href; } catch { throw new ScriptError(`not an address: ${JSON.stringify(url)}`); }
      return act({ do: 'goto', value: abs });
    }
    case 'reload': return act({ do: 'goto', value: page.url() });
    case 'back': return act({ do: 'back' });
    case 'url': return session.redactor.pageUrl(page.url());
    case 'title': return text(await page.title());
    case 'wait': { const ms = Math.max(0, Math.min(Number(a.ms) || 0, WAIT_MAX_MS)); await new Promise((r) => setTimeout(r, ms)); return null; }
    case 'key': return act({ do: 'press', value: String(a.key ?? '') });
    case 'act': {
      const kind = String(a.kind);
      const map: Record<string, string> = { click: 'click', dblclick: 'dblclick', hover: 'hover', check: 'check', uncheck: 'uncheck', fill: 'fill', type: 'type', press: 'press', select: 'select' };
      if (!map[kind]) throw new ScriptError(`${kind} is not available`);
      const { ref } = await resolveOne(a.chain);
      let value: string | undefined;
      if (kind === 'select') { const v = a.value; value = typeof v === 'string' ? v : v && typeof v === 'object' ? String(v.label ?? v.value ?? '') : ''; }
      else if (kind === 'fill' || kind === 'type' || kind === 'press') value = String(a.value ?? '');
      return act({ do: map[kind], target: ref, ...(value !== undefined ? { value } : {}) });
    }
    case 'read': {
      t.reads++;
      const { loc } = build(page, a.chain);
      const what = String(a.what);
      if (what === 'count') return loc.count();
      if (what === 'allInnerTexts' || what === 'allTextContents') {
        const all = await (what === 'allInnerTexts' ? loc.allInnerTexts() : loc.allTextContents());
        return all.slice(0, ITEMS_MAX).map((x) => text(x));
      }
      const one = loc.first();
      if (what === 'isVisible') return one.isVisible();
      await one.waitFor({ state: 'attached', timeout: CHECK_MS }).catch(() => { throw new ScriptError(`${build(page, a.chain).code} matches no element`); });
      if ((await loc.count()) > 1 && !['isEnabled', 'isChecked'].includes(what)) throw new ScriptError(`strict mode: ${build(page, a.chain).code} matches ${await loc.count()} elements; use .first(), .nth(i), allInnerTexts() or a narrower locator`);
      const secret = await one.evaluate((e) => (e as HTMLInputElement).type === 'password' || (e as HTMLInputElement).type === 'hidden').catch(() => false);
      if (what === 'innerText') return text(await one.innerText({ timeout: CHECK_MS }));
      if (what === 'textContent') return text(await one.textContent({ timeout: CHECK_MS }));
      if (what === 'inputValue') { if (secret) throw new ScriptError('a password or hidden field is never read'); return text(await one.inputValue({ timeout: CHECK_MS })); }
      if (what === 'getAttribute') { const n = String(a.name ?? ''); if (secret && n.toLowerCase() === 'value') throw new ScriptError('a password or hidden field is never read'); return text(await one.getAttribute(n, { timeout: CHECK_MS })); }
      if (what === 'isEnabled') return one.isEnabled({ timeout: CHECK_MS });
      if (what === 'isChecked') return one.isChecked({ timeout: CHECK_MS });
      throw new ScriptError(`${what} is not available`);
    }
    case 'expect': {
      // polls as Playwright's expect does, up to CHECK_MS; read-only; counted as an assertion
      const kind = String(a.kind); const not = !!a.not; const want = a.value;
      const matcher = (s: string) => (want && typeof want === 'object' && '__re' in want ? (revive(want) as RegExp).test(s) : kind === 'toHaveText' ? s.replace(/\s+/g, ' ').trim() === String(want).replace(/\s+/g, ' ').trim() : s.includes(String(want)));
      const probe = async (): Promise<{ ok: boolean; got: string }> => {
        if (kind === 'toHaveURL') { const u = page.url(); return { ok: matcher(u), got: session.redactor.pageUrl(u) }; }
        if (kind === 'toHaveTitle') { const s = await page.title(); return { ok: matcher(s), got: s }; }
        const { loc } = build(page, a.chain);
        if (kind === 'toHaveCount') { const n = await loc.count(); return { ok: n === Number(want), got: String(n) }; }
        if (kind === 'toBeVisible') { const v = await loc.first().isVisible(); return { ok: v, got: v ? 'visible' : 'not visible' }; }
        if (kind === 'toBeHidden') { const v = await loc.first().isVisible(); return { ok: !v, got: v ? 'visible' : 'hidden' }; }
        if (kind === 'toBeChecked') { const v = await loc.first().isChecked({ timeout: 500 }).catch(() => false); return { ok: v, got: v ? 'checked' : 'not checked' }; }
        if (kind === 'toBeEnabled' || kind === 'toBeDisabled') { const v = await loc.first().isEnabled({ timeout: 500 }).catch(() => false); return { ok: kind === 'toBeEnabled' ? v : !v, got: v ? 'enabled' : 'disabled' }; }
        if (kind === 'toHaveValue') { const s = await loc.first().inputValue({ timeout: 500 }).catch(() => ''); return { ok: matcher(s), got: s }; }
        if (kind === 'toHaveText' || kind === 'toContainText') { const s = await loc.first().innerText({ timeout: 500 }).catch(() => ''); return { ok: matcher(s), got: s }; }
        throw new ScriptError(`expect(…).${kind} is not available`);
      };
      const end = Date.now() + Math.min(Number(a.timeout) || CHECK_MS, 30_000);
      let last = { ok: false, got: '' };
      for (;;) {
        last = await probe().catch((e) => { if (e instanceof ScriptError) throw e; return { ok: false, got: '' }; });
        if (last.ok !== not || Date.now() > end || session.signal?.aborted) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (last.ok !== not) { t.checks.passed++; return null; }
      t.checks.failed++;
      const got = text(last.got.length > 200 ? last.got.slice(0, 199) + '…' : last.got);
      throw new ScriptError(`expect(${a.chain ? build(page, a.chain).code : 'page'})${not ? '.not' : ''}.${kind}(${want === undefined ? '' : JSON.stringify(want && typeof want === 'object' && '__re' in want ? `/${want.__re}/` : want)}) failed: got ${JSON.stringify(got)}`);
    }
    default: throw new ScriptError(`${op} is not available`);
  }
}

/**
 * The sandbox side (runs in the isolated page): a Playwright-like page, locators that only describe what to find, an
 * expect, and log. Every call goes to the bridge (window.__fqCall). Serialized by Playwright: nothing outside it.
 */
function sandboxMain(code: string): Promise<{ ok: boolean; value?: string; error?: string; logs: string[] }> {
  const call = (op: string, a: unknown) => (window as any).__fqCall(op, a);
  const enc = (x: unknown): unknown => (x instanceof RegExp ? { __re: x.source, flags: x.flags } : x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, enc(v)])) : x);
  class Loc {
    constructor(readonly chain: Array<{ m: string; a: unknown[] }>) {}
    private more(m: string, a: unknown[]) { return new Loc([...this.chain, { m, a: a.map(enc) }]); }
    locator(s: string) { return this.more('locator', [s]); }
    getByRole(r: string, o?: object) { return this.more('getByRole', o ? [r, o] : [r]); }
    getByText(s: unknown, o?: object) { return this.more('getByText', o ? [s, o] : [s]); }
    getByLabel(s: unknown, o?: object) { return this.more('getByLabel', o ? [s, o] : [s]); }
    getByPlaceholder(s: unknown, o?: object) { return this.more('getByPlaceholder', o ? [s, o] : [s]); }
    getByTestId(s: unknown) { return this.more('getByTestId', [s]); }
    getByTitle(s: unknown, o?: object) { return this.more('getByTitle', o ? [s, o] : [s]); }
    getByAltText(s: unknown, o?: object) { return this.more('getByAltText', o ? [s, o] : [s]); }
    nth(i: number) { return this.more('nth', [i]); }
    first() { return this.more('first', []); }
    last() { return this.more('last', []); }
    filter(o: object) { return this.more('filter', [o]); }
    private doIt(kind: string, value?: unknown) { return call('act', { kind, chain: this.chain, value: enc(value) }); }
    click() { return this.doIt('click'); } dblclick() { return this.doIt('dblclick'); } hover() { return this.doIt('hover'); }
    check() { return this.doIt('check'); } uncheck() { return this.doIt('uncheck'); }
    fill(v: string) { return this.doIt('fill', v); } pressSequentially(v: string) { return this.doIt('type', v); } type(v: string) { return this.doIt('type', v); }
    press(k: string) { return this.doIt('press', k); } selectOption(v: unknown) { return this.doIt('select', v); }
    setChecked(v: boolean) { return this.doIt(v ? 'check' : 'uncheck'); }
    private read(what: string, extra: object = {}) { return call('read', { what, chain: this.chain, ...extra }); }
    innerText() { return this.read('innerText'); } textContent() { return this.read('textContent'); } inputValue() { return this.read('inputValue'); }
    getAttribute(name: string) { return this.read('getAttribute', { name }); } count() { return this.read('count'); }
    allInnerTexts() { return this.read('allInnerTexts'); } allTextContents() { return this.read('allTextContents'); }
    isVisible() { return this.read('isVisible'); } isEnabled() { return this.read('isEnabled'); } isChecked() { return this.read('isChecked'); }
    async all() { const n = await this.count(); return Array.from({ length: n }, (_, i) => this.nth(i)); }
    evaluate() { return Promise.reject(new Error('evaluate is not available: read with innerText, allInnerTexts, inputValue, getAttribute or count')); }
  }
  const root = new Loc([]);
  const page = {
    goto: (url: string) => call('goto', { url }), reload: () => call('reload', {}), goBack: () => call('back', {}),
    url: () => call('url', {}), title: () => call('title', {}),
    waitForTimeout: (ms: number) => call('wait', { ms }), waitForLoadState: () => Promise.resolve(),
    keyboard: { press: (key: string) => call('key', { key }) },
    locator: (s: string) => root.locator(s), getByRole: (r: string, o?: object) => root.getByRole(r, o), getByText: (s: unknown, o?: object) => root.getByText(s, o),
    getByLabel: (s: unknown, o?: object) => root.getByLabel(s, o), getByPlaceholder: (s: unknown, o?: object) => root.getByPlaceholder(s, o),
    getByTestId: (s: unknown) => root.getByTestId(s), getByTitle: (s: unknown, o?: object) => root.getByTitle(s, o), getByAltText: (s: unknown, o?: object) => root.getByAltText(s, o),
    evaluate: () => Promise.reject(new Error('page.evaluate is not available: the script reads the page through locators (innerText, allInnerTexts, inputValue, getAttribute, count)')),
    request: { get: () => Promise.reject(new Error('page.request is not available: go to the page (page.goto) and read it')) },
  };
  const expect = (target: unknown, o?: { timeout?: number }) => {
    const chain = target instanceof Loc ? target.chain : undefined;
    const make = (not: boolean) => {
      // the timeout as Playwright takes it: expect(x, {timeout}) or toHaveText(v, {timeout}); toBeVisible({timeout})
      const m = (kind: string) => (value?: unknown, mo?: { timeout?: number }) => {
        const opts = (value && typeof value === 'object' && !(value instanceof RegExp) && 'timeout' in (value as object) && mo === undefined) ? value as { timeout?: number } : mo;
        const v = opts === value ? undefined : value;
        return call('expect', { kind, chain, value: enc(v), not, timeout: opts?.timeout ?? o?.timeout });
      };
      return { toHaveText: m('toHaveText'), toContainText: m('toContainText'), toHaveValue: m('toHaveValue'), toHaveCount: m('toHaveCount'), toBeVisible: m('toBeVisible'),
        toBeHidden: m('toBeHidden'), toBeChecked: m('toBeChecked'), toBeEnabled: m('toBeEnabled'), toBeDisabled: m('toBeDisabled'), toHaveURL: m('toHaveURL'), toHaveTitle: m('toHaveTitle') };
    };
    return Object.assign(make(false), { not: make(true) });
  };
  const logs: string[] = [];
  const log = (...x: unknown[]) => { logs.push(x.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ')); };
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...a: string[]) => (...x: unknown[]) => Promise<unknown>;
  let fn: (...x: unknown[]) => Promise<unknown>;
  try { fn = new AsyncFunction('page', 'expect', 'log', 'console', code); } catch (e) { return Promise.resolve({ ok: false, error: `the script does not parse: ${(e as Error).message}`, logs }); }
  return fn(page, expect, log, { log, info: log, warn: log, error: log }).then(
    (v) => { let s: string | undefined; try { s = v === undefined ? undefined : JSON.stringify(v); } catch { s = JSON.stringify(String(v)); } return { ok: true, value: s, logs }; },
    (e) => ({ ok: false, error: String((e as Error)?.message ?? e), logs }),
  );
}

export interface ScriptResult { leads?: string[]; ok: boolean; cancelled?: boolean; returned?: string; error?: string; logs: string[]; ms: number; actions: number; reads: number; checks: { passed: number; failed: number }; batches: BatchResult[]; failedLine?: string; requestsBefore: number }

/** Runs one script in its own sandbox, against the lane's page. */
export async function runScript(session: Session, code: string, o: { scope?: string; onRecorded: (r: any) => void }): Promise<ScriptResult> {
  const t0 = Date.now(); const requestsBefore = session.obs.stats.requests;
  const t: Tally = { actions: 0, reads: 0, checks: { passed: 0, failed: 0 }, batches: [], leads: await pageLeads(session.page, session.leadsSaid, undefined, { entries: session.justSaved }) };
  if (!session.browser) throw new ScriptError('no browser');
  const ctx = await session.browser.newContext({ serviceWorkers: 'block' });
  let ops = 0; let closed = false;
  const close = () => { if (!closed) { closed = true; void ctx.close().catch(() => undefined); } };
  const onAbort = () => close();
  session.signal?.addEventListener('abort', onAbort, { once: true });
  // one operation at a time: a Promise.all in the script is carried out in order
  let queue: Promise<unknown> = Promise.resolve();
  try {
    await ctx.route('**/*', (r) => r.abort());
    await ctx.exposeBinding('__fqCall', (_src, op: string, a: Record<string, unknown>) => {
      const run = queue.then(() => {
        if (closed || session.signal?.aborted) throw new ScriptError('the script was stopped');
        if (++ops > SCRIPT_OPS) throw new ScriptError(`more than ${SCRIPT_OPS} operations in one script: split it over several calls`);
        return operate(session, t, String(op), (a ?? {}) as Record<string, any>, o);
      });
      queue = run.catch(() => undefined);
      return run.catch((e) => { throw new Error(e instanceof ScriptError ? e.message : `fastqa: ${String((e as Error)?.message ?? e).split('\n')[0]}`); });
    });
    const page = await ctx.newPage();
    const timer = new Promise<never>((_, rej) => setTimeout(() => rej(new ScriptError(`the script ran longer than ${SCRIPT_MS / 1000} s and was stopped`)), SCRIPT_MS).unref?.());
    const r = await Promise.race([page.evaluate(sandboxMain, code), timer]);
    const logs = r.logs.join('\n');
    const out: ScriptResult = { ok: r.ok, ...(r.value !== undefined ? { returned: r.value } : {}), ...(r.error ? { error: r.error } : {}), logs: logs ? [logs.length > LOG_BYTES ? logs.slice(0, LOG_BYTES) + '…' : logs] : [], ms: Date.now() - t0, actions: t.actions, reads: t.reads, checks: t.checks, batches: t.batches, ...(t.failedLine ? { failedLine: t.failedLine } : {}), ...(t.leads.length ? { leads: t.leads.slice(0, 10) } : {}), requestsBefore };
    if (out.returned && out.returned.length > RETURN_BYTES) out.returned = out.returned.slice(0, RETURN_BYTES) + `… (cut: the script returned ${out.returned.length} characters, ${RETURN_BYTES} are shown)`;
    return out;
  } catch (e) {
    const cancelled = !!session.signal?.aborted;
    return { ok: false, cancelled, error: cancelled ? 'cancelled' : String((e as Error)?.message ?? e).split('\n')[0], logs: [], ms: Date.now() - t0, actions: t.actions, reads: t.reads, checks: t.checks, batches: t.batches, requestsBefore };
  } finally {
    session.signal?.removeEventListener('abort', onAbort);
    close();
  }
}
