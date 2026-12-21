import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Session, DEFAULT_TIMEOUT, type RecordedStep } from './session.js';
import { runBatch, finalize } from './exec.js';
import { FLOW_DIR, safe, safeBefore145, rel, writeAtomic, writeNew, pruneScreenshots, FileExistsError } from './dirs.js';
import { redactor, Redactor, STRING } from './privacy/redact.js';
import { envLiteral, waitOf } from './runner.js';
import { exportBundle } from './services.js';
import { COOKIE_WAIT_MS } from './cookies.js';
import { UPLOAD_MAX_BYTES } from './upload.js';
import { helperSource } from './helper-src.js';
import { pwFirstLine } from './pw-message.js';
import type { Mode } from './config.js';
import type { Observer } from './observation/observer.js';
import type { Finding } from './observation/types.js';
import type { QualityBlock } from './quality/summary.js';
import type { PolicyOutcome } from './quality/engine.js';
import type { PermissionCheck } from './permissions.js';
import { signatureOf, scopeKey, scopeOf, compareBehaviour, readBehaviour, type Signature, type BehaviourFile } from './quality/baseline.js';

export { FLOW_DIR };
const flowFile = (base: string) => path.join(FLOW_DIR(), 'flows', `${base}.json`);
const flowPath = (name: string) => flowFile(safe(name));
const exactName = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC');
const sameName = (a: string, b: string) => exactName(a.toLowerCase(), b.toLowerCase());
/**
 * The flow a file belongs to, when that is another one than the flow asked for: two names can give one file ("Pay now"
 * and "Pay: now"). A file whose own name would give another file was renamed or copied by a person: its file name counts.
 */
const otherOwner = (flow: Flow | undefined, name: string, same = sameName): string | undefined =>
  (typeof flow?.name === 'string' && !same(flow.name, name) && sameName(safe(flow.name), safe(name)) ? flow.name : undefined);
/** A flow that is not saved because its file holds another flow. */
export class FlowFileTaken extends Error {
  constructor(readonly owner: string, readonly file: string) { super(`${file} holds the flow ${JSON.stringify(owner)}`); }
}

export interface Flow {
  name: string;
  created: string;
  /** 2 = written by 1.0 and later. Files without it (0.3) replay unchanged. */
  schema?: number;
  /** optional role label for permission checks and baselines (e.g. "viewer"); written by hand, never inferred */
  role?: string;
  steps: RecordedStep[];
}

export async function saveFlow(name: string, steps: RecordedStep[], r: Redactor = redactor, o: { exclusive?: boolean } = {}): Promise<string> {
  const p = flowPath(name);
  // A secret the user supplied through a {{placeholder}} goes back to that placeholder: the file stays replayable and
  // holds no secret. Each string is cleaned before serialization; values learned from the page never rewrite a flow.
  // Nested values (the recorded identity of an element, say) are cleaned the same way, at any depth.
  // A selector and generated code keep their own words, also when a secret is one of them ("password").
  const clean = (v: unknown, depth = 0, key = ''): unknown => (typeof v === 'string' ? (key === 'code' ? r.knownInCode(v) : /^(target|within|frame)$/.test(key) ? r.knownInTarget(v) : r.knownOnly(v))
    : Array.isArray(v) ? v.map((x) => clean(x, depth + 1, key))
    : v && typeof v === 'object' && depth < 8 ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, clean(x, depth + 1, k)]))
    : v);
  const flow: Flow = { name, created: new Date().toISOString(), schema: 2, steps: steps.map((s) => clean(s) as RecordedStep) };
  // two names that give one file: the second never replaces the first without a word
  // ("Login" and "login" are one file on Windows and macOS)
  const read = (file: string) => fs.readFile(file, 'utf8').then((x) => JSON.parse(x) as Flow).catch(() => undefined);
  const owner = otherOwner(await read(p), name, exactName);
  if (owner !== undefined) throw new FlowFileTaken(owner, path.basename(p));
  // the same flow saved by 1.4.4 or earlier under a file name of dashes: it is this one, which takes its new file name
  const before = safeBefore145(name) !== safe(name) ? flowFile(safeBefore145(name)) : undefined;
  const old = before ? await read(before) : undefined;
  if (before && typeof old?.name === 'string' && exactName(old.name, name)) {
    if (o.exclusive) throw new FileExistsError(`${path.basename(before)} exists`);
    await fs.rename(before, p);
  }
  // exclusive (FQA-21): never replaces a flow file that exists, also not one another process creates at the same moment
  if (o.exclusive) await writeNew(p, JSON.stringify(flow, null, 2)); else await writeAtomic(p, JSON.stringify(flow, null, 2));
  return p;
}

async function readFlow(name: string): Promise<Flow> {
  let flow: Flow;
  try { flow = JSON.parse(await fs.readFile(flowPath(name), 'utf8')); }
  catch (e: any) {
    // saved by 1.4.4 or earlier, which wrote other letters as "-": taken only when the file says it is this flow
    const before = e?.code === 'ENOENT' && safeBefore145(name) !== safe(name)
      ? await fs.readFile(flowFile(safeBefore145(name)), 'utf8').then((x) => JSON.parse(x) as Flow).catch(() => undefined) : undefined;
    if (typeof before?.name === 'string' && sameName(before.name, name)) return before;
    throw e;
  }
  // the name of the file itself is what "list" shows: it is always this file
  const owner = sameName(name, safe(name)) ? undefined : otherOwner(flow, name);
  if (owner !== undefined) throw new Error(`There is no flow ${JSON.stringify(name)}: its file ${path.basename(flowPath(name))} holds the flow ${JSON.stringify(owner)}. Nothing ran.`);
  return flow;
}

export async function loadFlow(name: string): Promise<Flow> {
  const flow = await readFlow(name);
  if (!Array.isArray(flow?.steps) || !flow.steps.length) throw new Error('Empty flow. Record at least one step.');
  if (flow.steps.some(s => !s || !s.do || s.do === 'ask' || s.do === 'pause')) throw new Error('Replay requires non-interactive steps.');
  // a step aimed by a point of an image is never in a flow fastqa saved: a file that holds one was written by hand, and
  // a click at a pixel without the image it was read from is not replayed, shown as code or exported
  if (flow.steps.some((s) => s.do === 'drag' || s.point !== undefined || s.to !== undefined)) throw new Error('This flow holds a step aimed by a point of an image (a visual step): such a step is not replayed or exported. Nothing ran.');
  return flow;
}

export async function listFlows(): Promise<string[]> {
  try {
    return (await fs.readdir(path.join(FLOW_DIR(), 'flows'))).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  } catch { return []; }
}

export interface FlowRun {
  name: string; ok: boolean; ms: number; lines: string[]; failedAt?: number; evidence: string[];
  screenshot?: string; shotFile?: string; url?: string; started: string;
  /** steps and explicit assertions only; `ok` also includes the strict policy outcome */
  stepsOk: boolean;
  flow: string;
  sessionId?: string; runId?: string;
  quality?: QualityBlock;
  policy?: PolicyOutcome;
  qualityText?: string;
  findings: Finding[];
  findingLines: string[];
  bundle?: string;
  /** expect_permission results of the run */
  permissions: PermissionCheck[];
  role?: string;
  /** behaviour signature and its scope, when a baseline is recorded or checked */
  signature?: Signature;
  scope?: string;
  /** the comparison with the behaviour reference (--baseline=check) */
  baselineLines?: string[];
}
export interface RunOptions {
  mode?: Mode; bundle?: boolean; baseline?: 'record' | 'check'; onSession?: (s: Session) => void; onDone?: (obs: Observer, run: FlowRun) => Promise<void> | void;
  /** flows (and dataset rows) run at the same time, each in its own context; default 1 (one after the other) */
  workers?: number;
  /** role and environment labels for this run (permission matrix, baseline scope); never inferred */
  role?: string; env?: string;
  /** the behaviour references, read once per suite (internal) */
  behaviour?: BehaviourFile | null;
  /** cancellation of the tool call that started the runs: no new flow starts, a running one stops at its next step */
  signal?: AbortSignal;
}
/** Upper bound of --workers: contexts share one browser process and one machine. */
export const MAX_WORKERS = 8;

/** Observers of the latest flow runs, so `evidence {session}` can drill into a finished replay. */
export const recentRuns: Observer[] = [];

/** Replays a flow in its own isolated browser context. No model involved. Same executor, rules and policy as interactive use. */
export async function runFlow(name: string, vars: Record<string, string> = {}, shared?: Session, opts: RunOptions = {}): Promise<FlowRun> {
  const flow = await loadFlow(name);
  const s = new Session();
  // every run has its own privacy state: the secrets bound or learned in one run never rewrite another's output (FQA-17)
  s.redactor = new Redactor();
  s.signal = opts.signal;
  s.mode = opts.mode ?? shared?.mode;
  if (shared?.browser) s.browser = shared.browser; // reuse the running browser process, new context
  s.options = { bundle: opts.bundle, baseline: opts.baseline, env: opts.env };
  s.role = opts.role ?? (typeof flow.role === 'string' ? flow.role : undefined);
  opts.onSession?.(s);
  const t0 = Date.now();
  const started = new Date().toISOString();
  let lines: string[] = [];
  let stepsOk = true; let failedAt: number | undefined;
  let screenshot: string | undefined; let shotFile: string | undefined; let url: string | undefined;
  let q: Awaited<ReturnType<typeof finalize>>;
  let sig: Signature | undefined; let scope: string | undefined; let baselineLines: string[] | undefined;
  try {
    await s.ensure();
    const b = await runBatch(s, flow.steps, { kind: 'flow', scope: flow.name, vars, number: true });
    lines = b.lines; stepsOk = b.ok; failedAt = b.failedAt;
    q = await finalize(s);
    // behaviour: compared at the end of the run only (CPU only, from what was observed), never per action
    if (opts.baseline && s.obs) {
      sig = signatureOf(s.obs, { batchId: b.batchId, assertions: b.assertions });
      scope = scopeKey(scopeOf(s.obs));
      if (opts.baseline === 'check') baselineLines = compareBehaviour(opts.behaviour ?? undefined, flow.name, scope, sig).lines;
    }
  } catch (e: any) {
    stepsOk = false; lines.push(`✗ ${pwFirstLine(e)}`);
  }
  const policyFailed = q?.policy.outcome === 'failed';
  if (policyFailed) lines.push(`✗ QA policy (strict) — ${q!.policy.reasons.join('; ')}`);
  const ok = stepsOk && !policyFailed;
  if (!ok && s.page && !s.page.isClosed()) {
    try {
      url = s.redactor.pageUrl(s.page.url());
      if (s.cfg?.artifacts.screenshots !== false) {
        const { mask, maskColor } = await s.screenshotMask();
        const buf = await s.page.screenshot({ type: 'jpeg', quality: 60, mask, maskColor });
        screenshot = buf.toString('base64');
        shotFile = path.join(FLOW_DIR(), 'artifacts', `${safe(name)}-${s.obs.runId}.jpg`);
        await fs.mkdir(path.dirname(shotFile), { recursive: true });
        await fs.writeFile(shotFile, buf);
        await pruneScreenshots(s.cfg.artifacts.maxScreenshots).catch(() => {});
      }
    } catch { /* page gone */ }
  }
  const ev = s.takeEvidence();
  const evidence = [...ev.pageErrors.map((x) => 'pageerror: ' + x), ...ev.console.filter((x) => x.startsWith('[error]')), ...ev.failedRequests];
  const obs: Observer | undefined = s.obs;
  const findings = obs ? [...obs.quality.findings] : [];
  // everything of the run that is text leaves it sanitized by the run's own redactor
  const R = (x: string) => s.redactor.text(x);
  const run: FlowRun = {
    name, flow: flow.name, ok, stepsOk, ms: Date.now() - t0, lines: lines.map(R), failedAt, evidence: evidence.map(R), screenshot, shotFile, url, started,
    sessionId: obs?.sessionId, runId: obs?.runId, quality: q?.block, policy: q?.policy, qualityText: q?.text,
    findings, findingLines: [], permissions: [...s.permissions], role: s.role, signature: sig, scope, baselineLines,
  };
  if (obs) {
    const { findingLine } = await import('./quality/summary.js');
    run.findingLines = findings.filter((f) => f.status === 'candidate').map((f) => R(findingLine(obs, f)));
    if (run.qualityText) run.qualityText = R(run.qualityText);
    recentRuns.push(obs); if (recentRuns.length > 5) recentRuns.shift();
    if (opts.bundle || s.cfg?.artifacts.enabled) {
      try {
        const dir = await exportBundle(obs, { final: true, flow: safe(name), execution: { status: stepsOk ? 'passed' : 'failed', steps: flow.steps.length, failedAt }, policy: q ? { outcome: q.policy.outcome, reasons: q.policy.reasons } : undefined, screenshot: shotFile ? rel(shotFile) : undefined });
        run.bundle = rel(dir);
      } catch (e) { console.error(`fastqa: could not write the session bundle: ${String(e).split('\n')[0]}`); }
    }
    try { await opts.onDone?.(obs, run); } catch (e) { console.error(`fastqa: could not write session artifacts: ${String(e).split('\n')[0]}`); }
  }
  if (shared?.browser) await s.closeContext(); else await s.close();
  return run;
}

// ---------------------------------------------------------------------------------------------------- export

/** What an exported spec enforces compared with fastqa replay. Machine-readable, also written into the spec header. */
export interface ExportParity {
  /** steps exported as executable Playwright code */
  executable: number;
  /** steps that could not be exported faithfully; fastqa replay still enforces them */
  unsupported: Array<{ step: number; do: string; reason: string }>;
  /** behaviour of fastqa replay that an exported spec does not have */
  notExported: string[];
}

const HELPER_STEPS = new Set(['expect_request', 'expect_no_errors', 'expect_accessible', 'cookies', 'upload', 'swipe']);
const q = JSON.stringify;

/** Code for one step. QA assertions are regenerated from the step itself, so flows saved by 0.3 (comment-only code) export correctly too. */
function stepCode(s: RecordedStep): string | undefined {
  const wait = waitOf(s);
  const t = wait !== undefined ? `, ${wait}` : '';
  switch (s.do) {
    case 'expect_request': return `await fq.expectRequest(${q((s.target ?? '').trim())}, ${q((s.value || '<400').trim())}${t});`;
    case 'expect_no_errors': return `await fq.expectNoErrors(${q(/strict/i.test(s.value || '') ? 'strict' : '')}${s.target ? ', ' + q(s.target) : ''});`;
    case 'expect_accessible': return `await fq.expectAccessible(${q((s.value || 'serious').toLowerCase())});`;
    case 'cookies': return `await fq.cookies(${q(s.value === 'reject' ? 'reject' : 'accept')}${t});`;
    default: return s.code;
  }
}

/**
 * The cookies step for exported specs: the detection is the source of findConsentButton, verbatim, so a spec finds the
 * same button as fastqa replay. Only added to specs of flows that use the step.
 */
const cookiesHelper = () => `    /** cookie banner: click its accept / reject button when one shows up; a page without a banner passes */
    async cookies(choice: 'accept' | 'reject', timeout = ${COOKIE_WAIT_MS}) {
      const find: any = ${helperSource('findConsentButton')};
      const end = Date.now() + timeout;
      for (;;) {
        for (const f of page.frames()) {
          if (f.isDetached()) continue;
          try {
            const el = (await (await f.evaluateHandle(find, choice)).getProperty('el')).asElement();
            if (!el) continue;
            await el.click({ timeout: 2000 }).catch(() => el.evaluate((e: any) => e.click()));
            await el.waitForElementState('hidden', { timeout: 1500 }).catch(() => {});
            return;
          } catch { /* the frame navigated away */ }
        }
        if (Date.now() >= end) return;
        await page.waitForTimeout(200);
      }
    },
`;

/**
 * The upload step for exported specs: the files come from uploadFiles, verbatim, so a spec uploads the same bytes as
 * fastqa replay. Made files are written to the test's output folder; files/<name> is read from the fastqa files folder
 * next to the tests folder. Only added to specs of flows that use the step.
 */
const uploadHelper = () => `    /** file upload: a file input gets the files; any other element is clicked and the file picker gets them */
    async upload(target: import('@playwright/test').Locator, value: string) {
      const make: any = ${helperSource('uploadFiles')};
      const fs = await import('node:fs'); const path = await import('node:path');
      const dir = test.info().outputPath(\`fastqa-upload-\${Date.now()}\`);
      const paths: string[] = make(value, ${UPLOAD_MAX_BYTES}).map((f: any, i: number) => {
        if (f.folder) return path.join(path.dirname(test.info().file), '..', 'files', ...f.folder.split('/'));
        fs.mkdirSync(path.join(dir, String(i)), { recursive: true });
        fs.writeFileSync(path.join(dir, String(i), f.name), f.buffer);
        return path.join(dir, String(i), f.name);
      });
      // Chromium on Windows cannot open a path of 260 characters or more: send such files as bytes
      const files: any = process.platform === 'win32' && paths.some((p) => p.length >= 260)
        ? paths.map((p) => ({ name: path.basename(p), mimeType: '', buffer: fs.readFileSync(p) }))
        : paths;
      const input = await target.evaluate((el: any) => (el.tagName === 'INPUT' && el.type === 'file') || el.control?.type === 'file').catch(() => false);
      if (input) {
        await expect.poll(() => target.evaluate((el: any) => !!(el.control ?? el).disabled), { message: 'the file input is disabled' }).toBe(false);
        return target.setInputFiles(files);
      }
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), target.click()]);
      await chooser.setFiles(files);
    },
`;

/**
 * The swipe step for exported specs: the gesture is the source of swipeGesture, verbatim, so a spec swipes exactly as
 * fastqa replay does (touch input on a touch screen in Chromium, the mouse otherwise). Only added to specs of flows that
 * use the step.
 */
const swipeHelper = () => `    /** swipe on an element: "up", "down 300", "left 40%", "left 300 from right", "up 200 in 600ms" */
    async swipe(target: import('@playwright/test').Locator, value: string) {
      const gesture: any = ${helperSource('swipeGesture')};
      await gesture(page, target, value);
    },
`;

/**
 * The click family for exported specs, for a step recorded on a control that never holds still: the source of
 * pointerAct, verbatim, so a spec acts on it exactly as fastqa replay does (a plain Playwright click would wait until it
 * holds still, and time out). Only added to specs of flows that have such a step.
 */
const actHelper = () => `    /** click, dblclick, rightclick, hover, check or uncheck on a control that never holds still */
    async act(target: import('@playwright/test').Locator, kind: string, timeout = ${DEFAULT_TIMEOUT}) {
      const act: any = ${helperSource('pointerAct')};
      await act(target, kind, timeout);
    },
`;
/** A step recorded on a moving control: its code calls the helper above. */
const usesAct = (s: RecordedStep) => /^await fq\.act\(/.test(s.code ?? '');

const HELPER = `
// ---- fastqa helpers: the same checks fastqa replay runs, over everything since the test started -----------------
function fastqa(page: import('@playwright/test').Page) {
  type Ev = { kind: 'http' | 'console' | 'pageerror'; text: string; method?: string; url?: string; status?: number };
  const log: Ev[] = [];
  /** the other requests (images, scripts, beacons…): judged when no call or page matches */
  const other: Ev[] = [];
  const ctx = page.context();
  const open = new Set<unknown>();
  ctx.on('request', (r) => { if (!r.serviceWorker()) open.add(r); });
  ctx.on('requestfinished', (r) => { open.delete(r); });
  ctx.on('response', (res) => {
    const r = res.request();
    open.delete(r);
    if (r.serviceWorker()) return;
    const ev: Ev = { kind: 'http', method: r.method(), url: r.url(), status: res.status(), text: \`\${res.status()} \${r.method()} \${r.url()}\` };
    if (['fetch', 'xhr', 'document'].includes(r.resourceType())) log.push(ev); else if (other.push(ev) > 2000) other.shift();
  });
  ctx.on('requestfailed', (r) => {
    open.delete(r);
    if (r.serviceWorker() || /ERR_ABORTED/.test(r.failure()?.errorText ?? '')) return;
    const ev: Ev = { kind: 'http', method: r.method(), url: r.url(), status: 0, text: \`FAILED \${r.method()} \${r.url()}\` };
    if (['fetch', 'xhr', 'document'].includes(r.resourceType())) log.push(ev); else if (other.push(ev) > 2000) other.shift();
  });
  ctx.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text()) && !/favicon/.test(m.location()?.url || '')) log.push({ kind: 'console', text: m.text() });
  });
  ctx.on('weberror', (w) => { log.push({ kind: 'pageerror', text: String(w.error()?.message || w.error()) }); });
  const matches = (actual: string, expected: string) => {
    const m = /^\\/(.+)\\/([dgimsuy]*)$/.exec(expected);
    if (m) { try { return new RegExp(m[1], m[2]).test(actual); } catch { /* not a regex: substring */ } }
    return actual.includes(expected);
  };
  return {
    /** spec: "POST /api/orders" | "/api/orders" | "/regex/"; want: "200" | "2xx" | "<400" */
    async expectRequest(spec: string, want = '<400', timeout = 5000) {
      const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\\s+(.+)$/i.exec(spec);
      const method = m?.[1].toUpperCase(); const urlPart = m ? m[2] : spec;
      const okStatus = (st: number) => /^\\dxx$/i.test(want) ? Math.floor(st / 100) === Number(want[0]) : /^<\\d+$/.test(want) ? st > 0 && st < Number(want.slice(1)) : st === Number(want);
      // a path with placeholders ("/items/{id}", as fastqa names a group of calls) matches every path it stands for
      const urlMatches = (actual: string, expected: string) => {
        if (matches(actual, expected)) return true;
        if (!/\\{[^/{}?#]+\\}/.test(expected)) return false;
        const src = expected.split(/\\{[^/{}?#]+\\}/).map((p) => p.replace(/[.*+?^$(){}|[\\]\\\\]/g, '\\\\$&')).join('[^/?#]+');
        try { return new RegExp(src).test(actual); } catch { return false; }
      };
      const match = (e: Ev) => e.kind === 'http' && (!method || e.method === method) && urlMatches(e.url!, urlPart);
      // no call or page matches: the other requests that do are judged (fastqa replay does the same)
      const hits = () => { const h = log.filter(match); return h.length ? h : other.filter(match); };
      // the latest matching response decides (fastqa replay narrows further, to the latest action's requests)
      await expect.poll(() => { const h = hits(); return h.length > 0 && okStatus(h[h.length - 1].status!); }, { timeout, message: \`expect_request \${spec} \${want} — seen: \${hits().map((h) => h.text).slice(-3).join(' ; ') || 'no matching request'}\` }).toBe(true);
    },
    /** JS exceptions, console.error, network failures and HTTP 5xx since the test started; "strict" also counts 4xx */
    async expectNoErrors(mode = '', ignore?: string) {
      // fastqa replay lets the page settle after each action (bounded, 1.5 s) before the next step runs, so a response
      // that arrives a moment after a click is seen. Wait the same way here, or a slow failure would be missed.
      const end = Date.now() + 1500;
      while (open.size > 0 && Date.now() < end) await page.waitForTimeout(25);
      const min = /strict/i.test(mode) ? 400 : 500;
      const bad = log.filter((e) => (e.kind !== 'http' || e.status === 0 || e.status! >= min) && !(ignore && (matches(e.text, ignore) || (!!e.url && matches(e.url, ignore)))));
      expect(bad.map((e) => \`\${e.kind}: \${e.text.slice(0, 120)}\`), 'expect_no_errors').toEqual([]);
    },
    /** axe-core WCAG 2.1 A/AA; level = lowest impact that fails. Needs axe-core installed next to @playwright/test. */
    async expectAccessible(level = 'serious') {
      let source = '';
      try { const axe: any = await import('axe-core'); source = axe.source ?? axe.default?.source; } catch { /* reported below */ }
      if (!source) throw new Error('expect_accessible needs axe-core in this project: npm i -D axe-core');
      const order = ['critical', 'serious', 'moderate', 'minor'];
      const lim = order.indexOf(level) < 0 ? 1 : order.indexOf(level);
      const issues: string[] = [];
      // each document is run on its own, a frame as a frame: the source of fastqa's own run, verbatim
      const inDocument: any = ${helperSource('axeDocument')};
      for (const f of page.frames()) {
        if (f.isDetached()) continue;
        try {
          if (!(await f.evaluate(() => typeof (window as any).axe !== 'undefined'))) await f.evaluate(source);
          const res: any[] = await f.evaluate(inDocument, f === page.mainFrame());
          for (const v of res) if (order.indexOf(v.impact) <= lim) issues.push(\`[\${v.impact}] \${v.id} ×\${v.count}\`);
        } catch { /* frame navigated away or blocks script injection */ }
      }
      expect(issues, \`expect_accessible \${level}\`).toEqual([]);
    },
  };
}
`;

/**
 * Exports a flow as a Playwright Test spec. Network, error and accessibility assertions are executable (not comments).
 * A step that cannot be exported faithfully is listed in `parity.unsupported`; with strict=true the export is refused instead.
 */
export async function exportFlow(name: string, strict = false, r: Redactor = redactor): Promise<{ file: string; code: string; parity: ExportParity }> {
  const flow = await loadFlow(name);
  const parity: ExportParity = { executable: 0, unsupported: [], notExported: [
    'automatic QA findings and strict policy (fastqa replay only)',
    'the bounded settle after each action (replay waits up to 1.5 s for pending requests after every click; the spec does so only inside expectNoErrors)',
  ] };
  // a read step only brings back what a page says (act results): there is nothing in it to run or to check
  const reads = flow.steps.filter((s) => s.do === 'read').length;
  if (reads) parity.notExported.push(`${reads} read step${reads === 1 ? '' : 's'} (what a page said in the session; nothing to run or check)`);
  const lines = flow.steps.map((s, i) => {
    if (s.do === 'read') return `  // step ${i + 1}: read (what the page said; nothing to run or check)`;
    const code = stepCode(s);
    // a step after which the session went on in another window: its code runs, and the steps after it would act in
    // the first window. Counted as not exportable, so a strict export refuses instead of writing a spec that misleads
    if (code && !/^\/\//.test(code) && /\/\/ fastqa:window /.test(code)) {
      parity.unsupported.push({ step: i + 1, do: s.do, reason: 'the flow goes on in another window, which a spec of one page does not follow' });
      return '  ' + code;
    }
    if (!code || /^\/\//.test(code)) {
      const reason = /fastqa:unsupported window /.test(code ?? '') ? 'which window is acted on cannot be exported to a spec of one page'
        : /fastqa:unsupported/.test(code ?? '') ? 'semantic target cannot be exported faithfully' : code ? 'recorded without executable code' : 'no code recorded';
      parity.unsupported.push({ step: i + 1, do: s.do, reason });
      return `  // fastqa:unsupported step ${i + 1}: ${s.do} ${q(s.target ?? '')}${s.value !== undefined ? ' ' + q(s.value) : ''} — ${reason}; enforced by fastqa replay only`;
    }
    parity.executable++;
    // a secret that was in a name or an address of the page is read from its variable, as a replay does
    return '  ' + r.knownInCode(code).replace(STRING, (lit) => (lit.startsWith('"') && [...lit.matchAll(/\{\{(\w+)\}\}/g)].some((m) => r.isSecretName(m[1])) ? envLiteral(JSON.parse(lit)) : lit));
  });
  if (strict && parity.unsupported.length) {
    throw new Error(`Export refused (strict): ${parity.unsupported.length} step(s) cannot be exported faithfully — ` + parity.unsupported.map((u) => `step ${u.step} ${u.do} (${u.reason})`).join('; '));
  }
  const acts = flow.steps.some(usesAct);
  const needsHelper = acts || flow.steps.some((s) => HELPER_STEPS.has(s.do));
  // the cookies, upload and swipe methods go in as the last members of the helper object, only when the flow uses them
  const extra = (flow.steps.some((s) => s.do === 'cookies') ? cookiesHelper() : '') + (flow.steps.some((s) => s.do === 'upload') ? uploadHelper() : '')
    + (flow.steps.some((s) => s.do === 'swipe') ? swipeHelper() : '')
    + (acts ? actHelper() : '');
  const helper = extra ? HELPER.replace(/\n  \};\n\}\n$/, () => `\n${extra}  };\n}\n`) : HELPER;
  // the helper is fastqa's own code: no secret is in it, and a word of it can be one ("timeout")
  const head = `import { test, expect } from '@playwright/test';

// Generated by fastqa-mcp from flow ${JSON.stringify(String(flow.name).replace(/[\r\n\u2028\u2029]+/g, ' '))} (${String(flow.created).replace(/[^\w:.+-]/g, '')})
// Templated values read FASTQA_VAR_<name> environment variables.
// fastqa:parity ${JSON.stringify(parity)}`;
  const code = `${r.knownInCode(head)}
${needsHelper ? helper : ''}
test(${r.knownInCode(JSON.stringify(flow.name))}, async ({ page }) => {
${needsHelper ? '  const fq = fastqa(page);\n' : ''}${lines.map((l) => r.knownInCode(l)).join('\n')}
});
`;
  const file = path.join(FLOW_DIR(), 'tests', `${safe(name)}.spec.ts`);
  await writeAtomic(file, code);
  await writeAtomic(file.replace(/\.spec\.ts$/, '.parity.json'), JSON.stringify({ flow: flow.name, spec: rel(file), ...parity }, null, 2) + '\n');
  return { file, code, parity };
}

/** Reads a CSV data file (header row = variable names). Looks in .fastqa/data/<name>.csv when given a bare name. */
export async function loadDataset(nameOrPath: string): Promise<Record<string, string>[]> {
  const p = /[\\/]|\.csv$/i.test(nameOrPath) ? path.resolve(nameOrPath) : path.join(FLOW_DIR(), 'data', `${safe(nameOrPath)}.csv`);
  const rows = (await fs.readFile(p, 'utf8')).split(/\r?\n/).filter((l) => l.trim()).map(splitCsv);
  if (rows.length < 2) throw new Error('Dataset has no data rows. Nothing ran.');
  const [head, ...data] = rows;
  return data.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}
function splitCsv(line: string): string[] {
  const out: string[] = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') inQ = false; else cur += c; }
    else if (c === '"') inQ = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

/**
 * Runs flows, optionally once per dataset row, then writes an HTML report and a JUnit XML file.
 * workers > 1: that many flows (or rows) at a time, each in its own browser context of one shared browser process.
 * Results keep the order of the flows and rows; nothing is shared between contexts (cookies, storage, variables,
 * observations, findings). Parallel flows can still meet in the application's data: use independent test data.
 */
export async function runSuite(names: string[], vars: Record<string, string>, dataset?: string, shared?: Session, opts: RunOptions = {}) {
  const rows = dataset ? await loadDataset(dataset) : [{}];
  const jobs = names.flatMap((n) => rows.map((row, i) => ({ n, row, i })));
  // over CDP every flow would use the one context of the attached browser: no isolation, so one at a time
  const asked = Math.floor(opts.workers ?? 1);
  const workers = process.env.FASTQA_CDP_URL ? 1 : Math.max(1, Math.min(MAX_WORKERS, asked, jobs.length || 1));
  const o2: RunOptions = { ...opts, behaviour: opts.baseline === 'check' ? readBehaviour() ?? null : undefined };
  // the row label shows only values that are not secret by their column name or by privacy.secretKeys / secretVars
  const { loadConfig: readConfig } = await import('./config.js');
  const labels = new Redactor(); labels.configure(readConfig(FLOW_DIR(), opts.mode).privacy);
  const runs: FlowRun[] = new Array(jobs.length);
  let owner: Session | undefined;
  if (workers > 1 && !shared?.browser) { owner = new Session(); owner.mode = opts.mode; await owner.startBrowser(); }
  const host = shared ?? owner;
  let next = 0; let failure: unknown;
  const work = async () => {
    for (;;) {
      const k = next++;
      if (k >= jobs.length || failure || opts.signal?.aborted) return;
      const { n, row, i } = jobs[k];
      try {
        const r = await runFlow(n, { ...vars, ...row }, host, o2);
        if (dataset) r.name = `${n} [row ${i + 1}: ${Object.entries(row).filter(([key]) => !labels.isSecretVar(key) && !/key|cc/i.test(key)).map(([, v]) => v).join(', ').slice(0, 40)}]`;
        runs[k] = r;
      } catch (e) { failure ??= e; } // e.g. a flow file that does not exist: running jobs finish, no new one starts
    }
  };
  try { await Promise.all(Array.from({ length: workers }, work)); }
  finally { if (owner) await owner.close(); }
  if (failure) throw failure;
  // a cancelled suite reports the flows that ran; the others never started
  for (let k = 0; k < runs.length; k++) if (!runs[k]) runs[k] = { name: jobs[k].n, flow: jobs[k].n, ok: false, stepsOk: false, ms: 0, lines: ['✗ not run: the call was cancelled'], evidence: [], started: new Date().toISOString(), findings: [], findingLines: [], permissions: [] };
  const { writeReports } = await import('./report.js');
  const { loadConfig } = await import('./config.js');
  const files = await writeReports(runs, FLOW_DIR(), loadConfig(FLOW_DIR(), opts.mode).artifacts.maxReports);
  return { runs, ...files, workers };
}
