// The frames of an action on a slowed-down CPU (open with cpu): every frame the page drew from just before the step until
// at least a second after it, counted in the page by requestAnimationFrame. A frame over 50 ms is one a person sees as a
// stutter. The script that ran longest in the slow frames comes from Long Animation Frames, when Chromium reports them.
/** In the page, before the step: counts frames and collects long animation frames until framesRead. */
export function framesStart() {
    const w = window;
    if (w.__fqFrames)
        w.__fqFrames.on = false;
    const st = { t: [], loaf: [], on: true };
    const tick = (ts) => { if (!st.on)
        return; st.t.push(ts); if (st.t.length < 20000)
        requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    try {
        st.obs = new PerformanceObserver((l) => { for (const e of l.getEntries())
            if (st.loaf.length < 500)
                st.loaf.push(e); });
        st.obs.observe({ type: 'long-animation-frame' });
    }
    catch { /* no Long Animation Frames in this browser: frames only */ }
    w.__fqFrames = st;
}
/**
 * In the page, after the step: waits `minMs`, then while a finite animation (a CSS transition, an animation that ends)
 * still runs, at most `capMs` in all, and reads. Undefined when the page was replaced (a navigation) or drew no frame.
 */
export async function framesRead(a) {
    const w = window;
    const st = w.__fqFrames;
    if (!st)
        return undefined;
    const t0 = performance.now();
    const running = () => document.getAnimations().some((x) => {
        const end = x.effect?.getComputedTiming().endTime;
        return x.playState === 'running' && typeof end === 'number' && Number.isFinite(end);
    });
    await new Promise((r) => setTimeout(r, Math.max(0, a.minMs)));
    while (running() && performance.now() - t0 < a.capMs)
        await new Promise((r) => setTimeout(r, 50));
    st.on = false;
    delete w.__fqFrames;
    try {
        for (const e of st.obs?.takeRecords() ?? [])
            st.loaf.push(e);
        st.obs?.disconnect();
    }
    catch { /* frames only */ }
    const t = st.t;
    if (t.length < 2)
        return undefined;
    let slow = 0;
    let longest = 0;
    for (let i = 1; i < t.length; i++) {
        const g = t[i] - t[i - 1];
        if (g > 50)
            slow++;
        if (g > longest)
            longest = g;
    }
    const by = new Map();
    for (const f of st.loaf)
        for (const s of f.scripts ?? []) {
            const k = s.sourceURL || '';
            if (k)
                by.set(k, (by.get(k) ?? 0) + (s.duration || 0));
        }
    let script;
    let scriptMs = 0;
    for (const [k, v] of by)
        if (v > scriptMs) {
            script = k;
            scriptMs = v;
        }
    return { n: t.length - 1, ms: Math.round(t[t.length - 1] - t[0]), slow, longest: Math.round(longest), ...(script && slow ? { script, scriptMs: Math.round(scriptMs) } : {}) };
}
/** The fact line. `url` makes a script address safe to show (the session's redactor). */
export function framesLine(f, cpu, url) {
    const fps = f.ms > 0 ? Math.round((f.n * 1000) / f.ms) : 0;
    const head = `frames: ${fps} fps over ${f.ms}ms at CPU ×${cpu}`;
    if (!f.slow)
        return `${head}, no frame over 50 ms`;
    const who = f.script ? `; script ${url(f.script)} ${f.scriptMs} ms` : '';
    return `${head}, ${f.slow} frame${f.slow === 1 ? '' : 's'} over 50 ms (longest ${f.longest} ms${who})`;
}
