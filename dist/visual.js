// Deterministic visual inspection, only on request (evidence {view:"visual"}): one bounded evaluate in the page and in each
// of up to 4 first-party iframes (read in parallel; third-party frames are never read).
// No screenshots, no vision model, no pixel baseline. Everything it reports is a possible visual issue (a lead), with the
// element and the measured geometry as evidence. Intentional layouts are left alone: scroll containers, ellipsis,
// dialogs, tooltips, sticky headers, animations and hidden elements.
import { oneLine } from './util/text.js';
/** Runs in the page; must be self-contained. `max` bounds the elements inspected per check. */
export async function visualAuditInPage(opts) {
    const W = document.documentElement.clientWidth;
    const H = window.innerHeight;
    const issues = [];
    let truncated = false;
    const clip = (s, n) => { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
    // A field is named by its label, placeholder or name, never by what was typed into it: a typed value can be a
    // password, an OTP or personal data that no downstream pattern recognises. Only a button-like input's value is its
    // label. Collected safely here rather than redacted later.
    const safeName = (el) => {
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
            const f = el;
            const type = (f.getAttribute('type') || '').toLowerCase();
            if (tag === 'INPUT' && /^(button|submit|reset)$/.test(type))
                return f.value || '';
            const by = el.getAttribute('aria-labelledby');
            const labelled = by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ') : '';
            const label = labelled || (f.labels && f.labels[0] ? f.labels[0].textContent || '' : '');
            return label || f.getAttribute('placeholder') || f.getAttribute('name') || (type ? `${type} field` : 'field');
        }
        return el.innerText || '';
    };
    const describe = (el) => {
        const ref = el.getAttribute('data-fq');
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role');
        const name = clip(el.getAttribute('aria-label') || safeName(el) || '', 30);
        const id = el.id ? `#${el.id}` : typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : '';
        return `${role || tag}${name ? ` ${JSON.stringify(name)}` : id ? ` ${clip(id, 40)}` : ''}${ref ? ` ${ref}` : ''}`;
    };
    const visible = (el) => {
        const e = el;
        if (typeof e.checkVisibility === 'function' && !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
            return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    };
    const style = (el) => getComputedStyle(el);
    // intentional layouts: a scroll container, a fixed or sticky layer, a dialog or tooltip, something that is animating
    const inScroller = (el) => {
        for (let p = el.parentElement, n = 0; p && p !== document.body && n < 25; p = p.parentElement, n++) {
            const s = style(p);
            if (/(auto|scroll)/.test(s.overflowX) || /(auto|scroll)/.test(s.overflowY))
                return true;
        }
        return false;
    };
    const onLayer = (el) => {
        for (let p = el, n = 0; p && p !== document.body && n < 25; p = p.parentElement, n++) {
            const s = style(p);
            if (s.position === 'fixed' || s.position === 'sticky')
                return true;
        }
        return false;
    };
    const transient = (el) => !!el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[role=tooltip],[popover]') || (el.getAnimations?.({ subtree: false })?.length ?? 0) > 0;
    // What a cover is, measured (only for the few covers that are reported): its box, how much of the viewport it takes,
    // whether it is fixed or sticky, whether it shows anything, whether it was animating then and, for a cover that shows
    // nothing and takes clicks its parent lets through, which rule gives it that.
    const clear = (c) => c === 'transparent' || /^rgba\(.*,\s*0\)$/.test(c);
    const paintsNothing = (el) => {
        let op = 1;
        for (let p = el, n = 0; p && n < 25; p = p.parentElement, n++)
            op *= parseFloat(style(p).opacity);
        if (op === 0)
            return true;
        // only an empty element with nothing drawn is said to paint nothing: content, a child or generated content may paint
        if (/^(img|svg|video|canvas|iframe|object|embed|picture|input|textarea|select|button)$/i.test(el.tagName) || el.children.length || (el.textContent || '').trim())
            return false;
        for (const pseudo of ['::before', '::after']) {
            const c = getComputedStyle(el, pseudo).content;
            if (c && c !== 'none' && c !== 'normal')
                return false;
        }
        const s = style(el);
        if (!clear(s.backgroundColor) || s.backgroundImage !== 'none' || s.boxShadow !== 'none')
            return false;
        if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0)
            return false;
        return !['top', 'right', 'bottom', 'left'].some((k) => parseFloat(s.getPropertyValue(`border-${k}-width`)) > 0 && s.getPropertyValue(`border-${k}-style`) !== 'none' && !clear(s.getPropertyValue(`border-${k}-color`)));
    };
    // a finite animation or transition on the cover or a parent (an endless one, a spinner, says nothing about leaving)
    const moving = (el) => {
        for (let p = el, n = 0; p && n < 25; p = p.parentElement, n++) {
            for (const a of (p.getAnimations?.({ subtree: false }) ?? [])) {
                const end = a.effect?.getComputedTiming?.().endTime;
                if ((a.playState === 'running' || a.pending) && typeof end === 'number' && Number.isFinite(end))
                    return true;
            }
        }
        return false;
    };
    // the same-origin rule that gives the cover its pointer-events: bounded (20 sheets, 3000 rules); nothing is said when
    // a sheet cannot be read (another origin) or the bound is reached, since the rule could be there
    const pointerRule = (el) => {
        const pe = style(el).pointerEvents;
        if (!el.parentElement || style(el.parentElement).pointerEvents === pe)
            return '';
        if (el.style?.pointerEvents)
            return `pointer-events:${pe} from its style attribute`;
        const found = [];
        let budget = 3000;
        let blind = document.styleSheets.length > 20;
        const walk = (rules) => {
            for (const rule of Array.from(rules)) {
                if (--budget < 0) {
                    blind = true;
                    return;
                }
                const r = rule;
                if (r.selectorText !== undefined) {
                    if (r.style?.pointerEvents === pe) {
                        try {
                            if (el.matches(r.selectorText))
                                found.push(r.selectorText);
                        }
                        catch { /* a selector this engine cannot match */ }
                    }
                }
                else if (r.styleSheet) {
                    try {
                        walk(r.styleSheet.cssRules);
                    }
                    catch {
                        blind = true;
                    }
                } // @import
                else if (r.cssRules) {
                    const is = (name) => typeof window[name] === 'function' && r instanceof window[name];
                    if (is('CSSMediaRule')) {
                        if (matchMedia(r.media.mediaText).matches)
                            walk(r.cssRules);
                    }
                    else if (is('CSSSupportsRule')) {
                        if (CSS.supports(r.conditionText))
                            walk(r.cssRules);
                    }
                    else if (is('CSSLayerBlockRule'))
                        walk(r.cssRules);
                    // a block whose condition is not read here (a container query, a scope): its rules may or may not apply.
                    // Keyframes and other blocks hold no selector rules.
                    else if (r.conditionText !== undefined || is('CSSScopeRule'))
                        blind = true;
                }
            }
        };
        for (const sh of Array.from(document.styleSheets).slice(0, 20)) {
            try {
                walk(sh.cssRules);
            }
            catch {
                blind = true;
            }
        }
        if (blind || !found.length)
            return '';
        return `pointer-events:${pe} from rule ${JSON.stringify(clip(found[found.length - 1], 40))}${found.length > 1 ? ` (and ${found.length - 1} more)` : ''}`;
    };
    const coverFacts = (el) => {
        const b = el.getBoundingClientRect();
        const seen = Math.max(0, Math.min(b.right, W) - Math.max(b.left, 0)) * Math.max(0, Math.min(b.bottom, H) - Math.max(b.top, 0)) / (W * H);
        const size = seen >= 0.95 ? 'the whole viewport' : seen >= 0.1 ? `${Math.round(seen * 100)}% of the viewport` : '';
        let pos = '';
        for (let p = el, n = 0; p && p !== document.body && n < 25 && !pos; p = p.parentElement, n++) {
            const v = style(p).position;
            if (v === 'fixed' || v === 'sticky')
                pos = v;
        }
        const nothing = paintsNothing(el);
        const rule = nothing ? pointerRule(el) : '';
        const isMoving = moving(el);
        const long = [`${Math.round(b.width)}×${Math.round(b.height)}px at ${Math.round(b.left)},${Math.round(b.top)}`, size, pos, nothing ? 'paints nothing' : '', rule, isMoving ? 'animating then' : ''].filter(Boolean).join(', ');
        return { long, short: [size, isMoving ? 'animating then' : ''].filter(Boolean).join(', '), moving: isMoving };
    };
    const all = Array.from(document.body?.querySelectorAll('*') ?? []);
    if (all.length > opts.scan)
        truncated = true;
    const pool = all.slice(0, opts.scan);
    let inspected = 0;
    // 1. the page is wider than the viewport: the elements that stick out (not those inside a scroll container)
    const sw = document.documentElement.scrollWidth;
    if (sw > W + 1) {
        const out = [];
        for (const el of pool) {
            const r = el.getBoundingClientRect();
            if (r.right > W + 1 && r.width > 0 && r.height > 0 && !inScroller(el) && !onLayer(el))
                out.push({ el, right: r.right });
        }
        // outermost offenders only: a child of an offender is the same problem
        const top = out.filter((o) => !out.some((x) => x !== o && x.el.contains(o.el))).sort((a, b) => b.right - a.right).slice(0, 3);
        for (const o of top)
            issues.push({ kind: 'overflow', where: describe(o.el), detail: `reaches ${Math.round(o.right)}px in a ${W}px wide viewport: the page scrolls sideways (${sw}px)` });
    }
    // 2. text cut off without an ellipsis (overflow hidden on an element whose text does not fit)
    let n = 0;
    for (const el of pool) {
        if (n >= opts.max) {
            truncated = true;
            break;
        }
        const own = Array.from(el.childNodes).some((c) => c.nodeType === 3 && (c.textContent || '').trim().length > 1);
        if (!own)
            continue;
        const wide = el.scrollWidth > el.clientWidth + 1;
        const tall = el.scrollHeight > el.clientHeight + 4; // a few pixels of descenders are not clipped text
        // a box of a pixel or two is text hidden on purpose (the screen-reader-only pattern of skip links): nobody sees it cut off
        if ((!wide && !tall) || el.clientWidth <= 2 || el.clientHeight <= 2)
            continue;
        n++;
        const s = style(el);
        const hidden = (wide && /(hidden|clip)/.test(s.overflowX)) || (tall && /(hidden|clip)/.test(s.overflowY));
        if (!hidden || s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none'))
            continue;
        if (!visible(el) || inScroller(el) || transient(el))
            continue;
        issues.push({ kind: 'clipped', where: describe(el), detail: `text is cut off without an ellipsis (${el.scrollWidth}×${el.scrollHeight}px of content in ${el.clientWidth}×${el.clientHeight}px)` });
        if (issues.filter((i) => i.kind === 'clipped').length >= 5)
            break;
    }
    inspected += n;
    // 3 and 4. controls: overlapping each other, or covered at their center (hit test); viewport only. A control in a
    // box of a pixel or two is hidden on purpose (a skip link for screen readers): nobody clicks it where it is
    const controls = pool.filter((el) => el.matches('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem]'))
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.right > 0 && r.top < H && r.left < W && visible(el); });
    if (controls.length > opts.max)
        truncated = true;
    const ctl = controls.slice(0, opts.max);
    inspected += ctl.length;
    // the line boxes of a control: an inline control that wraps has one box per line, and the one box around all its
    // lines also holds the text and controls next to it on those lines (a link wrapped over two lines was "overlapping"
    // the next link on its second line). At most 8 lines; a control that does not wrap has its one box.
    const lineBoxes = (el, r) => {
        const l = Array.from(el.getClientRects()).filter((b) => b.width > 0 && b.height > 0).slice(0, 8);
        return l.length > 1 ? l : [r];
    };
    const area = (l) => l.reduce((n, b) => n + b.width * b.height, 0);
    const rects = ctl.map((el) => { const r = el.getBoundingClientRect(); return { el, r, lines: lineBoxes(el, r), layer: onLayer(el) || transient(el) }; });
    // spatial buckets of 100px: only controls that share a bucket are compared (no all-pairs scan)
    const buckets = new Map();
    rects.forEach((x, i) => {
        for (let bx = Math.floor(x.r.left / 100); bx <= Math.floor(x.r.right / 100); bx++)
            for (let by = Math.floor(x.r.top / 100); by <= Math.floor(x.r.bottom / 100); by++) {
                const k = `${bx},${by}`;
                const list = buckets.get(k) ?? [];
                if (list.length < 50)
                    list.push(i);
                buckets.set(k, list);
            }
    });
    const seen = new Set();
    for (const list of buckets.values())
        for (let a = 0; a < list.length; a++)
            for (let b = a + 1; b < list.length; b++) {
                const i = list[a];
                const j = list[b];
                const key = i < j ? `${i}:${j}` : `${j}:${i}`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                const A = rects[i];
                const B = rects[j];
                if (A.layer || B.layer || A.el.contains(B.el) || B.el.contains(A.el))
                    continue;
                // the area the line boxes of the two share (one box each for controls that do not wrap)
                let shared = 0;
                for (const a of A.lines)
                    for (const b of B.lines) {
                        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                        if (w > 0 && h > 0)
                            shared += w * h;
                    }
                if (shared <= 0)
                    continue;
                const share = shared / Math.min(area(A.lines), area(B.lines));
                if (share >= 0.25 && issues.filter((x) => x.kind === 'overlap').length < 5)
                    issues.push({ kind: 'overlap', where: `${describe(A.el)} and ${describe(B.el)}`, detail: `overlap by ${Math.round(share * 100)}% of the smaller one` });
            }
    // covered controls, grouped by what covers them: one element over five controls is one lead, not five. A hit inside
    // an element that already covers others (the text of an overlay) belongs to that element's group.
    const covers = [];
    for (const x of rects) {
        if (x.layer)
            continue;
        const c = x.lines.reduce((m, b) => (b.width * b.height > m.width * m.height ? b : m)); // the center of its largest line box
        const cx = c.left + c.width / 2;
        const cy = c.top + c.height / 2;
        if (cx < 0 || cy < 0 || cx >= W || cy >= H)
            continue;
        let hit = document.elementFromPoint(cx, cy);
        if (!hit || hit === x.el || x.el.contains(hit) || hit.contains(x.el))
            continue;
        // the cover is the outermost element with the same box (a wrapper and the child that fills it are one cover)
        for (let n = 0, b = hit.getBoundingClientRect(); n < 25; n++) {
            const p = hit.parentElement;
            if (!p || p === document.body || p.contains(x.el))
                break;
            const q = p.getBoundingClientRect();
            if (Math.abs(q.left - b.left) > 1 || Math.abs(q.top - b.top) > 1 || Math.abs(q.right - b.right) > 1 || Math.abs(q.bottom - b.bottom) > 1)
                break;
            hit = p;
        }
        if (hit.control === x.el || hit.closest('label') === x.el.labels?.[0])
            continue; // its own label
        if (hit.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[role=tooltip]'))
            continue; // a modal covers on purpose
        let g = covers.find((k) => k.hit === hit || k.hit.contains(hit));
        if (!g) {
            g = { hit, els: [] };
            for (let i = covers.length - 1; i >= 0; i--)
                if (hit.contains(covers[i].hit)) {
                    g.els.push(...covers[i].els);
                    covers.splice(i, 1);
                }
            covers.push(g);
        }
        g.els.push(x.el);
    }
    for (const g of covers.sort((a, b) => b.els.length - a.els.length).slice(0, 5)) {
        const f = coverFacts(g.hit);
        const by = describe(g.hit);
        const n = g.els.length;
        const where = n === 1 ? describe(g.els[0]) : `${g.els.slice(0, 3).map(describe).join(', ')}${n > 3 ? ` and ${n - 3} more` : ''}`;
        issues.push({
            kind: 'obstructed', where, cover: { by, n, facts: f.short, moving: f.moving },
            detail: `${n === 1 ? 'covered at its center' : `${n} controls covered at their center`} by ${by} (${f.long}): a click there lands on the cover`,
        });
    }
    // 5. layout shift so far (buffered entries; reported only with a few shifts and a score that matters)
    try {
        const entries = [];
        const po = new PerformanceObserver((l) => { entries.push(...l.getEntries()); });
        po.observe({ type: 'layout-shift', buffered: true });
        await new Promise((r) => setTimeout(r, 0));
        entries.push(...po.takeRecords());
        po.disconnect();
        const shifts = entries.filter((e) => !e.hadRecentInput);
        const cls = shifts.reduce((a, e) => a + (e.value || 0), 0);
        if (shifts.length >= 3 && cls >= 0.1) {
            // what moved: each shift's score shared among its sources by the area they moved over, summed per element. An
            // element removed since has no node: its steps are chained by position (where one step ended, the next began).
            const box = (r) => ({ x: Math.round(r?.x ?? 0), y: Math.round(r?.y ?? 0), w: Math.round(r?.width ?? 0), h: Math.round(r?.height ?? 0) });
            const moved = [];
            for (const e of shifts.slice(0, 200)) {
                const src = (e.sources ?? []).slice(0, 5);
                const weight = src.map((s) => box(s.previousRect).w * box(s.previousRect).h + box(s.currentRect).w * box(s.currentRect).h);
                const total = weight.reduce((a, b) => a + b, 0) || 1;
                src.forEach((s, i) => {
                    const node = s.node;
                    const el = node && node.isConnected ? (node.nodeType === 1 ? node : node.parentElement) : null;
                    const from = box(s.previousRect);
                    const to = box(s.currentRect);
                    const m = el ? moved.find((x) => x.el === el) : moved.find((x) => !x.el && x.to.x === from.x && x.to.y === from.y && x.to.w === from.w);
                    if (m) {
                        m.score += (e.value || 0) * weight[i] / total;
                        m.to = to;
                    }
                    else if (moved.length < 50)
                        moved.push({ el, score: (e.value || 0) * weight[i] / total, from, to });
                });
            }
            const top = moved.sort((a, b) => b.score - a.score).filter((m, i, all) => i < 2 && m.score >= all[0].score / 4);
            let detail = `cumulative layout shift ${cls.toFixed(2)} from ${shifts.length} shifts without user input (${cls >= 0.25 ? 'poor' : 'needs improvement'}; good is < 0.1)`;
            let named = 0;
            for (const m of top) {
                const part = `${named ? ' and ' : '; most from '}${m.el ? clip(describe(m.el), 40) : 'an element since removed'} (${m.from.x},${m.from.y} ${m.from.w}×${m.from.h} → ${m.to.x},${m.to.y} ${m.to.w}×${m.to.h})`;
                if (detail.length + part.length <= 200) {
                    detail += part;
                    named++;
                }
            }
            issues.push({ kind: 'layout-shift', where: 'page', detail });
        }
    }
    catch { /* no layout-shift support */ }
    return { url: location.href, viewport: { w: W, h: H }, inspected, issues, truncated };
}
/**
 * The report with every page-derived string on one line and bounded: roles, names and refs come from the page, and a
 * page must never be able to forge a line of the result. Use it for both the text and the structured copy.
 */
export function sanitizeVisual(r) {
    return {
        ...r, url: oneLine(r.url, 300),
        issues: r.issues.slice(0, 30).map((i) => ({
            kind: i.kind, where: oneLine(i.where, 160), detail: oneLine(i.detail, 200),
            ...(i.cover ? { cover: sanitizeCover(i.cover) } : {}),
        })),
    };
}
/** A cover's fields on one line and bounded: they come from the page, and `open` quotes them in its layout line. */
export function sanitizeCover(c) {
    return { by: oneLine(String(c.by ?? ''), 80), n: Math.max(0, Math.floor(Number(c.n) || 0)), facts: oneLine(String(c.facts ?? ''), 80), moving: c.moving === true };
}
/** Text view: possible visual issues with their evidence, and what was not inspected. Expects a sanitized report. */
export function renderVisual(r) {
    const head = r.issues.length
        ? `visual: ${r.issues.length} possible visual issue${r.issues.length === 1 ? '' : 's'} (leads, not confirmed defects) · ${r.inspected} elements inspected · viewport ${r.viewport.w}×${r.viewport.h}${r.truncated ? ' · bounded: not every element was inspected' : ''}`
        : `visual: no visual issue found by these checks · ${r.inspected} elements inspected · viewport ${r.viewport.w}×${r.viewport.h}${r.truncated ? ' · bounded: not every element was inspected' : ''}`;
    const f = r.frames;
    // what the frames contributed, and what was left out: never a silent "no issues" for a page with frames
    const frames = !f || (!f.checked && !f.thirdParty && !f.unreadable && !f.over)
        ? 'iframes'
        : [f.thirdParty ? `${f.thirdParty} third-party iframe${f.thirdParty === 1 ? '' : 's'}` : '', f.over ? `${f.over} more first-party iframe${f.over === 1 ? '' : 's'} (bound)` : '', f.unreadable ? `${f.unreadable} iframe${f.unreadable === 1 ? '' : 's'} that could not be read` : ''].filter(Boolean).join(', ');
    return [
        head,
        ...r.issues.map((i) => `  ${i.kind}: ${i.where} — ${i.detail}`),
        // what open saw and is not there now: the two answers describe two moments, and this says so
        ...(r.earlier ?? []).map((c) => `  earlier: when the page opened, ${c.by} covered ${c.n} control${c.n === 1 ? '' : 's'}; it covers none now (it left, faded or moved since)`),
        `Checked: sideways overflow, clipped text, overlapping and covered controls, layout shift${f?.checked ? `, in the page and ${f.checked} first-party iframe${f.checked === 1 ? '' : 's'} (frame positions are within the frame)` : ''}. Not inspected: ${frames ? frames + ', ' : ''}closed shadow roots, content outside the viewport for the hit test. Other devices: open with device and ask again.`,
    ].join('\n');
}
/**
 * FQA-15: the reports of the page and of the first-party iframes as one: frame issues are named by their frame, the
 * bounds are shared (30 issues in all) and the coverage says which frames were read and which were not.
 */
export function mergeVisual(page, frames, left) {
    const read = frames.filter((x) => x.report);
    const issues = [...page.issues, ...read.flatMap((x) => x.report.issues.map((i) => ({ ...i, where: `frame ${JSON.stringify(x.label)} › ${i.where}` })))];
    return {
        ...page,
        inspected: page.inspected + read.reduce((n, x) => n + x.report.inspected, 0),
        issues: issues.slice(0, 30),
        truncated: page.truncated || read.some((x) => x.report.truncated) || issues.length > 30,
        frames: { checked: read.length, unreadable: frames.length - read.length, thirdParty: left.thirdParty, over: left.over },
    };
}
