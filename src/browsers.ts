/**
 * The bundled browser, fetched by fastqa itself. Every Playwright version runs one revision of Chromium, kept in a
 * folder of the user's computer that all Playwright installs share. After "npx fastqa-mcp@latest" brought a newer
 * Playwright, that revision is not there: the launch failed, and the session ran in the installed Chrome or Edge with
 * no word about it, or not at all. So the server looks once, when a client has connected, and runs Playwright's own
 * installer when the browser is missing or the one on disk is older. Sessions wait a bounded time for it (see launch
 * in session.ts) and a session that runs in another browser says so.
 *
 * Nothing is fetched when the user chose a browser (FASTQA_CHROME, FASTQA_CDP_URL) or turned it off
 * (FASTQA_BROWSER_INSTALL=off, or Playwright's own PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD). PRIVACY.md says what is fetched.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const HEADLESS = !/^(1|true|yes)$/i.test(process.env.FASTQA_HEADED || '');
/** How long a session that needs a browser waits for a download that is running, before it takes another browser. */
export const INSTALL_WAIT_MS = 45_000;

export type Need = 'ok' | 'missing' | 'update';
export interface InstallState { state: 'idle' | 'ok' | 'off' | 'running' | 'done' | 'failed'; need?: Need; why?: string; startedMs?: number; endedMs?: number }
export interface InstallDeps {
  env: Record<string, string | undefined>;
  need(exe: string): Need;
  run(): Promise<{ code: number; tail: string }>;
  /** the major version of the Chromium this Playwright runs ("159"), or '' when it cannot be read */
  version(): string;
  now(): number;
}
interface Fs { exists(p: string): boolean; list(dir: string): string[] }

/**
 * Whether the browser a session starts is on disk. `exe` is Playwright's path of its Chromium
 * (…/ms-playwright/chromium-1255/chrome-win64/chrome.exe): the folder before "chromium-<revision>" holds every browser,
 * a headless session runs "chromium_headless_shell-<revision>" and a headed one "chromium-<revision>", and a folder
 * is complete when it holds INSTALLATION_COMPLETE. 'update': not there, and a lower revision is. A path of another
 * shape says nothing ('ok'): no download is started on a guess, and a launch that then fails for a missing file starts it.
 */
export function needOf(exe: string, headless: boolean, fsx: Fs): Need {
  const m = /^(.*)[\\/]chromium-(\d+)[\\/]/.exec(exe);
  if (!m) return 'ok';
  const [, reg, rev] = m;
  if (fsx.exists(`${reg}/${headless ? 'chromium_headless_shell' : 'chromium'}-${rev}/INSTALLATION_COMPLETE`)) return 'ok';
  const older = fsx.list(reg).some((n) => { const o = /^chromium(?:_headless_shell)?-(\d+)$/.exec(n); return !!o && Number(o[1]) < Number(rev); });
  return older ? 'update' : 'missing';
}

/** Playwright's path of its Chromium; '' on a computer for which it has none (it throws there), where another browser runs. */
export const exePath = (chromium: { executablePath(): string }): string => { try { return chromium.executablePath(); } catch { return ''; } };

const offReason = (env: Record<string, string | undefined>): string | undefined =>
  env.FASTQA_CDP_URL ? 'FASTQA_CDP_URL names the browser'
    : env.FASTQA_CHROME ? 'FASTQA_CHROME names the browser'
      : /^(off|0|false|no)$/i.test((env.FASTQA_BROWSER_INSTALL ?? '').trim()) ? 'FASTQA_BROWSER_INSTALL=off'
        : env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD ? 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD is set'
          : undefined;

/**
 * The line of an installer's output that says why it failed. Its last error is often one that only says that a step
 * failed ("Download failure, code=1", "Failed to download … caused by"), and the cause is the error before it
 * ("connect ECONNREFUSED"). So: the last error that is a cause, or else the last line that names a failure, or else
 * the last line.
 */
function reasonOf(tail: string, code: number): string {
  const lines = tail.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^at /.test(l)).reverse();
  const line = lines.find((l) => /^\w*Error: /.test(l) && !/^\w*Error: (Download failure|Failed to (download|install))/i.test(l))
    ?? lines.find((l) => /\b(error|failed)\b/i.test(l)) ?? lines[0];
  return (line ?? `the installer ended with code ${code}`).slice(0, 200);
}
const secs = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;
const chromiumOf = (version: string) => `Playwright's Chromium${version ? ` ${version}` : ''}`;

export class BrowserInstall {
  state: InstallState = { state: 'idle' };
  private running?: Promise<void>;
  private told = false;
  constructor(private readonly deps: InstallDeps) {}
  get version(): string { return this.deps.version(); }

  /**
   * Looks once whether the browser is there and starts its download when it is not; every later call answers with
   * the state. `missing`: a launch has just failed because the file is not there, although it looked there.
   */
  ensure(exe: string, missing = false): InstallState {
    const s = this.state.state;
    if (s !== 'idle' && !(missing && s === 'ok')) return this.state;
    if (!exe) return (this.state = { state: 'ok' }); // Playwright has no Chromium for this computer: nothing to fetch
    const need = missing ? 'missing' : this.deps.need(exe);
    const why = offReason(this.deps.env);
    if (why) return (this.state = { state: 'off', need, why });
    if (need === 'ok') return (this.state = { state: 'ok', need });
    const startedMs = this.deps.now();
    this.state = { state: 'running', need, startedMs };
    const end = (st: Pick<InstallState, 'state' | 'why'>) => { this.state = { ...st, need, startedMs, endedMs: this.deps.now() }; };
    let ran: Promise<{ code: number; tail: string }>;
    try { ran = this.deps.run(); } catch (e) { ran = Promise.reject(e); }
    this.running = ran.then(
      ({ code, tail }) => end(code !== 0 ? { state: 'failed', why: reasonOf(tail, code) } : !missing && this.deps.need(exe) !== 'ok' ? { state: 'failed', why: 'the installer ended without the browser' } : { state: 'done' }),
      (e) => end({ state: 'failed', why: String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200) }),
    );
    return this.state;
  }

  /** Ends when the download does, or after `ms`, whichever is first; at once when none is running. */
  async wait(ms: number): Promise<InstallState> {
    if (this.state.state !== 'running' || !this.running) return this.state;
    let timer: NodeJS.Timeout | undefined;
    // the timer holds the process: a launch that waits is work, and without it Node leaves when nothing else is pending
    await Promise.race([this.running, new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
    clearTimeout(timer);
    return this.state;
  }

  /** Said once, by the first session that runs in the browser this server downloaded. */
  news(): string {
    const st = this.state;
    if (this.told || st.state !== 'done') return '';
    this.told = true;
    const took = `(${secs((st.endedMs ?? 0) - (st.startedMs ?? 0))}, once for this version)`;
    const v = this.version;
    return st.need === 'update'
      ? `\n↳ browser: the Playwright Chromium on this computer was older; Chromium${v ? ` ${v}` : ''} was downloaded first ${took}`
      : `\n↳ browser: ${chromiumOf(v)} was not on this computer and was downloaded first ${took}`;
  }
}

/**
 * The line of a session that runs in the installed Chrome or Edge because Playwright's Chromium did not start.
 * `reason`: 'missing' (its file is not there) or the first line of its error; undefined when the browser is the one
 * that was asked for, and then nothing is said.
 */
export function fallbackLine(kind: string, reason: string | undefined, st: InstallState, o: { version: string; now: number }): string {
  if (!reason) return '';
  const name = kind === 'msedge' ? 'the installed Edge' : 'the installed Chrome';
  const head = `\n↳ browser: ${name}, not ${chromiumOf(o.version)}: `;
  const differ = 'a result can differ between the two';
  if (reason !== 'missing') return `${head}that did not start (${reason}). A ${differ.slice(2)}`;
  // the server closes its browser with the last session (closeHostIfIdle in index.ts), and the next open starts one anew
  if (st.state === 'running') return `${head}that is still being downloaded (${secs(o.now - (st.startedMs ?? o.now))} so far). An open after every session is closed runs in it once it is there; ${differ}`;
  if (st.state === 'failed') return `${head}its download failed (${st.why}). "npx playwright install chromium" gets it; ${differ}`;
  if (st.state === 'off') return `${head}that is not on this computer and its download is turned off (${st.why}). A ${differ.slice(2)}`;
  if (st.state === 'done') return `${head}that is on this computer now, downloaded after this browser was started. close every session and open again to run in it; ${differ}`;
  return `${head}that is not on this computer. "npx playwright install chromium" gets it; ${differ}`;
}

/** What to do, for the error of a launch in which no browser started. */
export function launchHint(st: InstallState, now: number): string {
  if (st.state === 'running') return `Playwright's Chromium is still being downloaded (${secs(now - (st.startedMs ?? now))} so far): open again in a moment, or set FASTQA_CHROME.`;
  if (st.state === 'failed') return `The download of Playwright's Chromium failed (${st.why}). Run "npx playwright install chromium" or set FASTQA_CHROME.`;
  if (st.state === 'off' && st.need !== 'ok' && /^(FASTQA_BROWSER_INSTALL|PLAYWRIGHT_SKIP)/.test(st.why ?? '')) return `Playwright's Chromium is not on this computer and its download is turned off (${st.why}). Run "npx playwright install chromium" or set FASTQA_CHROME.`;
  return 'Run "npx playwright install chromium" or set FASTQA_CHROME.';
}

const require = createRequire(import.meta.url);
/**
 * Playwright's own installer, run by the runtime that runs this server: no shell, no npx. One exception (FQA-203): on
 * Bun, Playwright's download fails (seen with Bun 1.4.5 on Windows: the download stream is reset), so a Node found on the
 * PATH runs the installer, and stderr says so once. Without a Node, Bun runs it; when that fails, the installed Chrome
 * or Edge is used, as when any download fails.
 */
export function installCommand(env: NodeJS.ProcessEnv = process.env, exists: (f: string) => boolean = existsSync): { file: string; args: string[]; via?: string } {
  const args = [path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js'), 'install', 'chromium'];
  if ((process.versions as Record<string, string | undefined>).bun) {
    const exe = process.platform === 'win32' ? 'node.exe' : 'node';
    for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
      if (!dir) continue;
      const file = path.join(dir, exe);
      if (exists(file)) return { file, args, via: 'node' };
    }
  }
  return { file: process.execPath, args };
}
let saidVia = false;

/**
 * Runs the installer as a child that lives as long as this server. Its output goes into a pipe and never to the
 * server's stdout, which is the MCP channel. A download that the end of the server cuts off starts again with the
 * next server, and several servers that start at once are safe: the installer locks the browsers' folder.
 *
 * Not built: a download that outlives the server. On Windows a child outlives its parent only as a detached process,
 * a detached process has no console, and the installer's own child then opens a console window on the desktop for
 * the whole download (seen). With pipes and windowsHide the child has a console without a window.
 */
function runInstaller(): Promise<{ code: number; tail: string }> {
  const { file, args, via } = installCommand();
  if (via && !saidVia) { saidVia = true; console.error(`fastqa: on Bun, Playwright's browser download runs with Node (${file}): Playwright's installer does not run on Bun here. The server stays on Bun.`); }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const keep = (d: Buffer) => { tail = (tail + d.toString('utf8')).slice(-4000); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const stop = () => { try { child.kill(); } catch { /* it has ended */ } };
    process.once('exit', stop);
    child.once('error', (e) => { process.off('exit', stop); reject(e); });
    child.once('close', (code) => { process.off('exit', stop); resolve({ code: code ?? 1, tail }); });
  });
}

function chromiumMajor(): string {
  try {
    const file = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'browsers.json');
    const all = (JSON.parse(readFileSync(file, 'utf8')) as { browsers: Array<{ name: string; browserVersion?: string }> }).browsers;
    return /^\d+/.exec(all.find((b) => b.name === 'chromium')?.browserVersion ?? '')?.[0] ?? '';
  } catch { return ''; }
}
let major: string | undefined;

/** The one install of this server process. */
export const install = new BrowserInstall({
  env: process.env,
  need: (exe) => needOf(exe, HEADLESS, { exists: existsSync, list: (d) => { try { return readdirSync(d); } catch { return []; } } }),
  run: runInstaller,
  version: () => (major ??= chromiumMajor()),
  now: () => Date.now(),
});
