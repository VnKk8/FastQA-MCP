// The frames of an action on a slowed-down CPU (open with cpu): every frame the page drew from just before the step until
// at least a second after it, counted in the page by requestAnimationFrame. A frame over 50 ms is one a person sees as a
// stutter. The script that ran longest in the slow frames comes from Long Animation Frames, when Chromium reports them.
// Everything it says about a script is text from the page: it is clipped and kept on one line before it is shown.

import { oneLine } from './util/text.js';

/** Where a script came from: a file (url), the page itself (doc: an inline script), a blob or data address, or nowhere (none). */
export type ScriptKind = 'url' | 'doc' | 'blob' | 'data' | 'none';

export interface Frames { n: number; ms: number; slow: number; longest: number; script?: string; scriptKind?: ScriptKind; scriptFn?: string; scriptBy?: string; scriptMs?: number }

/** In the page, before the step: counts frames and collects long animation frames until framesRead. */
export function framesStart(): void {
  const w = window as any;
  if (w.__fqFrames) w.__fqFrames.on = false;
  const st: any = { t: [] as number[], loaf: [] as any[], on: true, href: location.href };
  const tick = (ts: number) => { if (!st.on) return; st.t.push(ts); if (st.t.length < 20000) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  try {
    st.obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (st.loaf.length < 500) st.loaf.push(e); });
    st.obs.observe({ type: 'long-animation-frame' });
  } catch { /* no Long Animation Frames in this browser: frames only */ }
  w.__fqFrames = st;
}

/**
 * In the page, after the step: waits `minMs`, then while a finite animation (a CSS transition, an animation that ends)
 * still runs, at most `capMs` in all, and reads. Undefined when the page was replaced (a navigation) or drew no frame.
 */
export async function framesRead(a: { minMs: number; capMs: number }): Promise<Frames | undefined> {
  const w = window as any;
  const st = w.__fqFrames;
  if (!st) return undefined;
  const t0 = performance.now();
  const running = () => document.getAnimations().some((x) => {
    const end = x.effect?.getComputedTiming().endTime;
    return x.playState === 'running' && typeof end === 'number' && Number.isFinite(end);
  });
  await new Promise((r) => setTimeout(r, Math.max(0, a.minMs)));
  while (running() && performance.now() - t0 < a.capMs) await new Promise((r) => setTimeout(r, 50));
  st.on = false;
  delete w.__fqFrames;
  try { for (const e of st.obs?.takeRecords() ?? []) st.loaf.push(e); st.obs?.disconnect(); } catch { /* frames only */ }
  const t: number[] = st.t;
  if (t.length < 2) return undefined;
  let slow = 0; let longest = 0;
  for (let i = 1; i < t.length; i++) { const g = t[i] - t[i - 1]; if (g > 50) slow++; if (g > longest) longest = g; }
  // a script is told apart by its source, its function and what called it; an inline script's source is the page's own address
  const here = new Set([String(st.href).split('#')[0], location.href.split('#')[0]]);
  type Who = { script: string; scriptKind: ScriptKind; scriptFn: string; scriptBy: string; ms: number };
  const by = new Map<string, Who>();
  for (const f of st.loaf) for (const s of f.scripts ?? []) {
    const u = String(s.sourceURL || '');
    const scriptKind: ScriptKind = !u ? 'none' : here.has(u.split('#')[0]) ? 'doc' : /^blob:/i.test(u) ? 'blob' : /^data:/i.test(u) ? 'data' : 'url';
    const script = scriptKind === 'url' ? u.slice(0, 2000) : '';
    const scriptFn = String(s.sourceFunctionName || '').slice(0, 100);
    const inv = String(s.invoker || '');
    // a script's own address is no help as its invoker (classic and module scripts, blobs)
    const scriptBy = /^(classic|module)-script$/.test(String(s.invokerType)) || /^(blob|data|https?|file):/i.test(inv) ? '' : inv.slice(0, 100);
    if (scriptKind === 'none' && !scriptFn && !scriptBy) continue;
    const k = [scriptKind, script, scriptFn, scriptBy].join('\n');
    const e = by.get(k) ?? { script, scriptKind, scriptFn, scriptBy, ms: 0 };
    e.ms += s.duration || 0; by.set(k, e);
  }
  let top: Who | undefined;
  for (const e of by.values()) if (!top || e.ms > top.ms) top = e;
  return { n: t.length - 1, ms: Math.round(t[t.length - 1] - t[0]), slow, longest: Math.round(longest), ...(top && slow ? { script: top.script, scriptKind: top.scriptKind, scriptFn: top.scriptFn, scriptBy: top.scriptBy, scriptMs: Math.round(top.ms) } : {}) };
}

/** The fact line. `url` makes a script address safe to show (the session's redactor). */
export function framesLine(f: Frames, cpu: number, url: (u: string) => string): string {
  const fps = f.ms > 0 ? Math.round((f.n * 1000) / f.ms) : 0;
  const head = `frames: ${fps} fps over ${f.ms}ms at CPU ×${cpu}`;
  if (!f.slow) return `${head}, no frame over 50 ms`;
  const who = f.scriptMs !== undefined ? `; ${scriptName(f, url)} ${f.scriptMs} ms` : '';
  return `${head}, ${f.slow} frame${f.slow === 1 ? '' : 's'} over 50 ms (longest ${f.longest} ms${who})`;
}

/** "inline script render() (FrameRequestCallback)": where the code is, the function when the browser names it, what called it. */
function scriptName(f: Frames, url: (u: string) => string): string {
  const kind = f.scriptKind ?? 'url';
  const src = kind === 'doc' ? 'inline script' : kind === 'blob' ? 'blob script' : kind === 'data' ? 'data script' : kind === 'none' ? 'script of unknown source' : `script ${oneLine(url(f.script ?? ''), 120)}`;
  const fn = oneLine(f.scriptFn, 40);
  const by = oneLine(f.scriptBy, 40);
  return src + (fn ? ` ${fn}()` : '') + (by ? ` (${by})` : '');
}
