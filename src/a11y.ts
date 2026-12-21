import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import type { Page, Frame } from 'playwright';

const require = createRequire(import.meta.url);
let AXE_SRC: string | undefined;
const axeSource = () => (AXE_SRC ??= readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));

export interface A11yIssue { impact: string; id: string; help: string; count: number; examples: string[]; frame?: string }

const ORDER: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };

/**
 * Runs in a document that has axe: the WCAG 2.1 A/AA violations of this document alone, counted as axe counts them
 * when it runs a page through its frames.
 * - top: the top document, without its frames. Each frame is run by its own call; left to itself axe waits half a
 *   second for a frame that has no axe yet, and counts a frame that has it a second time.
 * - a frame is run as a frame, by axe's own protocol for that (runPartial, finishRun). The rules axe keeps for the top
 *   document (a title, a language, a way past repeated blocks, the viewport) are not judged in it, and its rule for a
 *   frame taken out of the tab order is. A frame of another origin cannot read its own element, and is run as focusable.
 * Self-contained on purpose: exported specs carry this function's source verbatim (fq.expectAccessible).
 */
export async function axeDocument(top: boolean): Promise<Array<{ impact: string; id: string; help: string; count: number; examples: string[] }>> {
  const axe = (window as any).axe;
  const opts = { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] };
  let r: any;
  // an axe older than 4.3 has no protocol for one frame: its frames are run as before
  if (top || typeof axe.runPartial !== 'function') r = await axe.run(document, { ...opts, iframes: false });
  else {
    let el: Element | null = null;
    try { el = window.frameElement; } catch { /* another origin */ }
    const tab = el ? parseInt(el.getAttribute('tabindex') || '', 10) : NaN;
    const box = el ? el.getBoundingClientRect() : { width: innerWidth, height: innerHeight };
    const part = await axe.runPartial({ include: [], exclude: [], initiator: false, focusable: !(tab < 0), size: { width: box.width, height: box.height } }, opts);
    r = await axe.finishRun([part], opts);
  }
  return r.violations.map((v: any) => ({
    impact: v.impact || 'minor', id: v.id, help: v.help, count: v.nodes.length,
    examples: v.nodes.slice(0, 3).map((n: any) => String(n.target?.join(' ') ?? '').slice(0, 80)),
  }));
}

/**
 * How each read of an audit is bounded (session.ts pageRead): `read` gives a read up after `ms` (the step's wait when
 * none is given) and throws, and `held` tells that failure from a frame that refused axe, which is skipped.
 */
export type AuditBound = { read: <T>(what: string, run: () => Promise<T>, ms?: number) => Promise<T>; held: (e: unknown) => boolean };
/** The wait of axe's own run in one document: a healthy page with many thousands of controls takes seconds. */
export const AXE_RUN_MS = 30_000;

/**
 * Runs axe-core (WCAG 2.1 A/AA rules) in the page and every iframe. With `bound`, a page that does not answer ends the
 * audit: the first read of each document (is axe there) has the step's wait, so a page that already holds its main
 * thread is told within it, and axe's own run has AXE_RUN_MS.
 */
export async function auditA11y(page: Page, frameLabel: (f: Frame) => string, bound?: AuditBound): Promise<A11yIssue[]> {
  const issues: A11yIssue[] = [];
  const read = bound?.read ?? (<T>(_what: string, run: () => Promise<T>) => run());
  for (const f of page.frames()) {
    if (f.isDetached()) continue;
    try {
      const has = await read('whether the page has the accessibility checker', () => f.evaluate(() => typeof (window as any).axe !== 'undefined'));
      if (!has) await read('the accessibility checker', () => f.evaluate(axeSource()));
      const res = await read('the accessibility of the page', () => f.evaluate(axeDocument, f === page.mainFrame()), AXE_RUN_MS);
      const label = f === page.mainFrame() ? undefined : frameLabel(f);
      for (const v of res) issues.push({ ...v, frame: label });
    } catch (e) { if (bound?.held(e)) throw e; /* frame navigated away or blocked script injection (CSP) */ }
  }
  return issues.sort((a, b) => (ORDER[a.impact] ?? 9) - (ORDER[b.impact] ?? 9) || b.count - a.count);
}

export function renderA11y(issues: A11yIssue[]): string {
  if (!issues.length) return 'No WCAG 2.1 A/AA violations found by automated checks (manual checks still needed).';
  const by = (i: string) => issues.filter((x) => x.impact === i).length;
  return `${issues.length} rule(s) violated — critical ${by('critical')}, serious ${by('serious')}, moderate ${by('moderate')}, minor ${by('minor')}\n` +
    issues.map((i) => `[${i.impact}] ${i.id}: ${i.help} ×${i.count}${i.frame ? ` (frame "${i.frame}")` : ''}\n    e.g. ${i.examples.join(' | ')}`).join('\n');
}
