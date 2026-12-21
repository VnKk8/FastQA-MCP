/**
 * The swipe step: a finger (or the mouse) put down on an element and moved in one direction, as a person pulls up a
 * bottom sheet or flicks a carousel. On a page with a touch screen (a device such as "iPhone 13") it is real touch input
 * through the browser (Chromium: touch events and the pointer events they make); otherwise a mouse drag.
 *
 * value: `<direction> [distance] [from <place>] [in <time>]`
 * - direction: "up", "down", "left" or "right".
 * - distance: pixels ("up 300") or a share of the screen ("left 40%"). Default: half the screen. The end point stays
 *   inside the screen; when that cuts the move short, the result says so. Pixels are the page's, as its own events count
 *   them: on a phone that shows the page smaller than it is laid out, more of them than the screen's (the result says so).
 * - from: where on the element the finger goes down, along the swipe: "left", "right", "top" or "bottom" (10% in from
 *   that edge), "middle" or a share of the element ("from 80%" or "from 80% of it", 0% being its left or top edge).
 *   Measured on the part of the element that is on the screen. Without it: the middle, or, when the distance does not fit from the middle, as
 *   near the middle as lets it fit, out to the element's edge (the result says so), so that a swipe is cut short only
 *   when its element has no room for it.
 * - in: how long the move takes ("in 80ms" is a flick, "in 600ms" a slow drag; 20ms to 5s). Default: 160 ms. A touch
 *   swipe takes that time however busy the page is: its moves go out at the finger's pace, at an even speed until it
 *   lifts, and do not wait for the page.
 *
 * Self-contained on purpose: exported specs carry this function's source verbatim (fq.swipe), so a spec swipes exactly
 * as fastqa replay does. No imports, no outside helpers. `ready` runs once the element is on the screen, just before the
 * finger goes down, with the point it goes down on (fastqa asks what lies there and reads what may move; specs pass nothing).
 * `raw` is a wait for each input of the swipe (fastqa's ends when the step's wait is over, and every input given to it
 * after that is sent without being waited for); specs pass none, and each input is awaited as it is.
 */
export async function swipeGesture(page, target, value, ready, raw = (p) => p) {
    const m = /^\s*(up|down|left|right)(?:\s+(\d+(?:\.\d+)?)\s*(px|%)?)?(?:\s+from\s+(left|right|top|bottom|middle|\d+(?:\.\d+)?\s*%(?:\s+of\s+it)?))?(?:\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?\s*$/i.exec(value || '');
    if (!m)
        throw new Error(`swipe needs a direction: "up", "down", "left" or "right", optionally with a distance ("up 300", "left 50%"), where the finger goes down ("from right", "from 80%") and how long the move takes ("in 600ms"), in that order; got ${JSON.stringify(value ?? '')}`);
    const dir = m[1].toLowerCase();
    const across = dir === 'left' || dir === 'right';
    // "from 80% of it" is "from 80%": the share is always of the element
    const place = m[4] === undefined ? undefined : m[4].toLowerCase().replace(/\s+of\s+it$/, '').replace(/\s+/g, '');
    if (place && !place.endsWith('%') && place !== 'middle' && !(across ? /^(left|right)$/ : /^(top|bottom)$/).test(place)) {
        throw new Error(`"from ${place}" does not fit a swipe ${dir}: use ${across ? 'left, right' : 'top, bottom'}, middle or a share of the element such as 80%`);
    }
    const named = { left: 0.1, top: 0.1, middle: 0.5, right: 0.9, bottom: 0.9 };
    const share = place === undefined ? 0.5 : place.endsWith('%') ? Number(place.slice(0, -1)) / 100 : named[place];
    if (share > 1)
        throw new Error(`"from ${place}": a share of the element goes from 0% to 100%`);
    const wantMs = m[5] === undefined ? undefined : Math.round(Number(m[5]) * (m[6] && m[6].toLowerCase() === 's' ? 1000 : 1));
    if (wantMs !== undefined && (wantMs < 20 || wantMs > 5000))
        throw new Error(`"in ${m[5]}${m[6] ?? ''}": a swipe takes from 20ms to 5000ms`);
    await target.scrollIntoViewIfNeeded().catch(() => { });
    const box = await target.boundingBox();
    if (!box)
        throw new Error('the element has no box on the page to swipe on');
    // One question to the page: has it a touch screen, how is it zoomed, and what time is it there. The time is this
    // computer's when the browser runs here; not in a browser on another computer whose clock differs, nor on a page that
    // keeps its own clock.
    const asked = Date.now();
    const seen = await page.evaluate(() => ({
        touch: navigator.maxTouchPoints > 0, now: Date.now(), zoom: window.visualViewport?.scale || 1, w: innerWidth, h: innerHeight,
    })).catch(() => undefined);
    const oneClock = !!seen && seen.now >= asked - 2 && seen.now <= Date.now() + 2;
    // The screen in the page's own pixels, the pixels of the element's box and of the touch and mouse points. A phone
    // draws a page laid out wider than its screen (a viewport tag with initial-scale=0.5, or none: 980 pixels) smaller, so
    // the screen holds more of them than its own size: 390 / 0.5 = 780.
    const zoom = seen?.zoom || 1;
    const size = page.viewportSize();
    const vp = size ? { width: size.width / zoom, height: size.height / zoom } : seen ? { width: seen.w, height: seen.h } : undefined;
    if (!vp)
        throw new Error('the page did not answer: the size of its screen is not known');
    // the part of the element that is on the screen
    const left = Math.max(0, box.x);
    const right = Math.min(vp.width, box.x + box.width);
    const top = Math.max(0, box.y);
    const bottom = Math.min(vp.height, box.y + box.height);
    if (right <= left || bottom <= top)
        throw new Error('the element is not on the screen, so there is nothing to put a finger on');
    const lo = across ? left : top;
    const hi = across ? right : bottom;
    const partly = hi - lo < (across ? box.width : box.height) - 1;
    const cross = across ? (top + bottom) / 2 : (left + right) / 2;
    const span = across ? vp.width : vp.height;
    const want = m[2] === undefined ? span / 2 : m[3] === '%' ? (span * Number(m[2])) / 100 : Number(m[2]);
    const sign = dir === 'up' || dir === 'left' ? -1 : 1;
    // Where the finger goes down along the swipe. With "from": where it was told. Without: the middle of the element, or,
    // when the distance does not fit from there, as near the middle as lets it fit, as a person who pulls something 300 px
    // down puts the finger high enough on it; at most at the element's edge that the swipe moves away from (`far`).
    const mid = (lo + hi) / 2;
    const far = sign < 0 ? Math.max(mid, hi - 1) : Math.min(mid, lo + 1);
    const fits = sign < 0 ? 1 + want : span - 1 - want;
    const from = place !== undefined ? Math.max(lo + 1, Math.min(hi - 1, lo + (hi - lo) * share))
        : sign < 0 ? Math.min(far, Math.max(mid, fits)) : Math.max(far, Math.min(mid, fits));
    const to = Math.min(span - 1, Math.max(1, from + sign * want));
    const distance = Math.round(Math.abs(to - from));
    if (distance < 10)
        throw new Error(`no room to swipe ${dir} from this element: it sits at the edge of the screen`);
    const at = (f) => (across ? { x: Math.round(from + (to - from) * f), y: Math.round(cross) } : { x: Math.round(cross), y: Math.round(from + (to - from) * f) });
    // The mouse (a touch swipe has its own pace, below). The default: 10 moves 16 ms apart. With "in": at most one move a
    // frame, each to where the pointer is at that moment of the swipe, the last one at the asked time (a browser that takes
    // each move more slowly gets fewer moves). The time said is from pressing until the browser has taken the last move.
    let t0 = 0;
    let ms = 0;
    const sleep = (n) => new Promise((r) => setTimeout(r, Math.max(0, n)));
    const glide = async (send) => {
        for (let k = 1;; k++) {
            let f;
            if (wantMs === undefined) {
                await sleep(16);
                f = k / 10;
            }
            else {
                await sleep(Math.min(t0 + k * 16, t0 + wantMs) - Date.now());
                f = Math.min(1, (Date.now() - t0) / wantMs);
            }
            await send(at(f));
            if (f >= 1) {
                ms = Date.now() - t0;
                break;
            }
        }
    };
    // room: how far the same swipe goes from `far`, the most this element has room for. shift: how far from the middle
    // the finger went down so that the distance fits. span: the length of the screen along the swipe.
    const room = Math.round(sign < 0 ? far - 1 : span - 1 - far);
    const result = (touch) => ({
        dir, distance, asked: Math.round(want), room, half: m[2] === undefined, touch, ms, wantMs,
        axis: across ? 'x' : 'y', from: Math.round(from), to: Math.round(to), clamped: distance < Math.round(want), partly, place,
        shift: place === undefined ? Math.round(Math.abs(from - mid)) : 0, span: Math.round(span), zoom,
    });
    if (ready)
        await ready(at(0));
    if (seen?.touch) {
        // Chromium only: other browsers have no touch input to drive, and are swiped with the mouse below
        const cdp = await page.context().newCDPSession(page).catch(() => undefined);
        if (cdp) {
            let answered = false;
            const answers = [];
            try {
                // A finger does not wait for the page. The moves go out at the finger's own pace, one per 16 ms of its time as a
                // touch screen reports them, and none waits for the page's answer to the one before: a busy page answers late,
                // and moves that reach the browser 40 ms apart or more read as a finger that stopped before it lifted, so the
                // swipe ends with no fling and a snap carousel springs back. Each event also carries the finger's time, so a
                // late timer on this computer changes nothing; not when the clocks differ, as a time ahead of the browser's
                // makes the fling start that much later. The time said is the finger's, or without one clock the time measured.
                const total = wantMs ?? 160;
                const n = Math.max(1, Math.round(total / 16));
                t0 = Date.now();
                const send = (type, touchPoints, t) => {
                    const a = cdp.send('Input.dispatchTouchEvent', { type, touchPoints, ...(oneClock ? { timestamp: (t0 + t) / 1000 } : {}) });
                    a.catch(() => { });
                    answers.push(a);
                };
                send('touchStart', [at(0)], 0);
                for (let k = 1; k <= n; k++) {
                    await sleep(t0 + (k * total) / n - Date.now());
                    send('touchMove', [at(k / n)], (k * total) / n);
                }
                ms = oneClock ? total : Date.now() - t0;
                send('touchEnd', [], total + 1);
                // every touch has left by now, the lift included: a page that does not answer them is waited for within `raw`
                await raw(Promise.all(answers));
                answered = true;
                return result(true);
            }
            finally {
                // The session is let go once its touches were answered, and waited for only then. Not before: a page that holds
                // the touches answers no detach either, and touches it has not got yet can be lost with the session that sent
                // them, the lift among them (seen on Linux: the page had a finger down and never a lift).
                const off = () => cdp.detach().catch(() => { });
                if (answered)
                    await off();
                else
                    void Promise.allSettled(answers).then(off);
            }
        }
    }
    const start = at(0);
    await raw(page.mouse.move(start.x, start.y));
    t0 = Date.now();
    // the button was asked to go down: whatever happens after that, it is let go once (a page that did not answer gets
    // the release after the moves it already has), and no further move is sent
    const down = page.mouse.down();
    try {
        await raw(down);
        await glide((p) => raw(page.mouse.move(p.x, p.y)));
    }
    catch (e) {
        await raw(page.mouse.up()).catch(() => { });
        throw e;
    }
    await raw(page.mouse.up());
    return result(false);
}
/** The fact line of a swipe: how far, how, how long, from where to where, and what was asked when it could not be done. */
export function swipeLine(g) {
    let s = `swiped ${g.distance}px ${g.dir} by ${g.touch ? 'touch' : 'mouse'} in ${g.ms}ms, ${g.axis} ${g.from} → ${g.to}`;
    // on a page the screen shows smaller or larger, a pixel of the page is not a pixel of the screen: said, as the numbers are the page's
    if (Math.round(g.zoom * 100) !== 100)
        s += ` (in page pixels: the screen shows this page at ${Math.round(g.zoom * 100)}%)`;
    if (g.wantMs !== undefined && g.ms > g.wantMs * 1.5 + 20)
        s += ` (asked ${g.wantMs}ms: the moves took longer)`;
    if (g.partly && g.place)
        s += ' (the element is partly off the screen: "from" is measured on the part on it)';
    // [the side of the middle the finger went down on, the edge it starts from at most, where a longer swipe must start]
    const [side, edge, where] = {
        left: ['right of', 'right', 'further right on'], right: ['left of', 'left', 'further left on'],
        up: ['below', 'bottom', 'lower on'], down: ['above', 'top', 'higher on'],
    }[g.dir];
    if (g.clamped) {
        // Cut short at the edge of the screen. The start is the reason, not the distance: a shorter swipe from this start
        // is cut at the same point. Without "from" the start was already the best this element has.
        const line = g.dir === 'up' || g.dir === 'left' ? 1 + g.asked : g.span - 1 - g.asked;
        const longer = g.asked > g.span - 2 ? `No swipe ${g.dir} is longer than ${g.span - 2}px on this screen`
            : `For ${g.asked}px the finger must go down ${side} ${g.axis} ${line}: swipe an element ${where} the screen`;
        s += `: asked ${g.half ? 'half the screen, ' : ''}${g.asked}px, but only ${g.distance}px fit `;
        s += !g.place ? `on this element, from its ${edge} edge to the edge of the screen. ${longer}`
            : `from this start to the edge of the screen. ${g.room > g.distance ? `Without "from", the finger goes down where the most fits (${Math.min(g.room, g.asked)}px on this element)` : longer}`;
    }
    else if (g.shift >= 10)
        s += ` (the finger went down ${side} the element's middle so that the ${g.distance}px fit)`;
    return s;
}
/**
 * Read in the page just before a swipe, on its element: the scroll positions that the swipe could change (the element
 * and its scrollable ancestors, each document's own scroller, through same-origin frames), the place and size of the
 * element, its ancestors and the elements just inside it (two levels, as a map's moving layer), and its value (an
 * input, or aria-valuenow). Kept in the page as a handle for movedAfter.
 */
export function movedBefore(el) {
    const scrollers = [];
    const boxes = [];
    const over = (v) => /auto|scroll|overlay/.test(v);
    let n = el;
    let doc = el.ownerDocument;
    let cut = false;
    for (;;) {
        while (n && n !== doc.documentElement) {
            const cs = getComputedStyle(n);
            if ((over(cs.overflowX) && n.scrollWidth > n.clientWidth) || (over(cs.overflowY) && n.scrollHeight > n.clientHeight))
                scrollers.push(n);
            if (doc === el.ownerDocument && n !== doc.body && boxes.length < 12)
                boxes.push(n);
            n = n.parentElement ?? (n.getRootNode().host || null); // out of a shadow root to its host
        }
        if (doc.scrollingElement && !scrollers.includes(doc.scrollingElement))
            scrollers.push(doc.scrollingElement);
        const win = doc.defaultView;
        if (!win || win === win.top)
            break;
        let fe = null;
        try {
            fe = win.frameElement;
        }
        catch { /* a frame of another origin */ }
        if (!fe) {
            cut = true;
            break;
        }
        n = fe;
        doc = fe.ownerDocument;
    }
    const kids = [];
    for (const c of Array.from(el.children))
        for (const k of [c, ...Array.from(c.children)])
            if (kids.length < 30)
                kids.push(k);
    const valued = el.tagName === 'INPUT' ? el : el.closest('[aria-valuenow]');
    const read = () => ({
        s: scrollers.map((e) => [Math.round(e.scrollLeft), Math.round(e.scrollTop)]),
        b: [...boxes, ...kids].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }),
        v: !valued ? null : valued.tagName === 'INPUT' ? valued.value : valued.getAttribute('aria-valuenow'),
    });
    return { el, scrollers, boxes, kids, valued, cut, read, before: read() };
}
/**
 * Read again after the step settled, once nothing of it has changed for three frames (a snap or a transition may still
 * run after the page's DOM went quiet), at most capMs: which scroller moved and by how much, or, when none did, the
 * outermost of the element and its ancestors whose place or size changed (else the first such element inside it), and
 * the value.
 */
export async function movedAfter(st, capMs) {
    const key = () => JSON.stringify(st.read());
    let last = key();
    let same = 0;
    const t0 = performance.now();
    while (same < 3 && performance.now() - t0 < capMs) {
        await new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 50); });
        const k = key();
        same = k === last ? same + 1 : 0;
        last = k;
    }
    const now = st.read();
    const name = (e) => {
        if (e === e.ownerDocument.scrollingElement)
            return e.ownerDocument.defaultView === e.ownerDocument.defaultView?.top ? 'the page' : 'the page in the frame';
        const label = e.getAttribute('aria-label');
        if (label)
            return JSON.stringify(label.slice(0, 40));
        if (e.id)
            return '#' + e.id.slice(0, 40);
        return e.tagName.toLowerCase() + (e.classList[0] ? '.' + e.classList[0].slice(0, 40) : '');
    };
    const scrolled = [];
    /** the same, as numbers: what scrolled, and from where to where on each axis */
    const moves = [];
    st.scrollers.forEach((e, i) => {
        const [l0, y0] = st.before.s[i];
        const [l1, y1] = now.s[i];
        const parts = [];
        const cs = getComputedStyle(e);
        const rtl = cs.direction === 'rtl';
        // a scroller that snaps goes on to its next stop after the finger lifts by design (see coastLine)
        const snap = !!cs.scrollSnapType && cs.scrollSnapType !== 'none';
        if (l0 !== l1)
            parts.push(`scrollLeft ${l0} → ${l1}${rtl ? ' (right to left: scrollLeft is 0 at the start and goes negative)' : ''}`);
        if (y0 !== y1)
            parts.push(`scrollTop ${y0} → ${y1}`);
        if (parts.length) {
            scrolled.push(`${name(e)} ${parts.join(', ')}`);
            moves.push({ name: name(e), ...(l0 !== l1 ? { x: [l0, l1] } : {}), ...(y0 !== y1 ? { y: [y0, y1] } : {}), ...(rtl ? { rtl } : {}), ...(snap ? { snap } : {}) });
        }
    });
    let box;
    for (let i = st.boxes.length - 1; i >= 0 && !scrolled.length; i--) {
        const a = st.before.b[i];
        const b = now.b[i];
        const parts = ['x', 'y', 'width', 'height'].map((k, j) => (a[j] !== b[j] ? `${k} ${a[j]} → ${b[j]}` : '')).filter(Boolean);
        if (parts.length) {
            box = `${name(st.boxes[i])} ${i === 0 ? '(the element) ' : ''}changed its box: ${parts.join(', ')}`;
            break;
        }
    }
    for (let i = st.boxes.length; i < now.b.length && !scrolled.length && !box; i++) {
        const a = st.before.b[i];
        const b = now.b[i];
        const parts = ['x', 'y', 'width', 'height'].map((k, j) => (a[j] !== b[j] ? `${k} ${a[j]} → ${b[j]}` : '')).filter(Boolean);
        if (parts.length)
            box = `${name(st.kids[i - st.boxes.length])} (inside the element) changed its box: ${parts.join(', ')}`;
    }
    return {
        scrolled, moves, checked: st.scrollers.map(name), box, parents: st.boxes.length - 1, kids: st.kids.length, hasValue: !!st.valued,
        value: st.before.v !== now.v ? [st.before.v, now.v] : undefined, gone: !st.el.isConnected, moving: same < 3, cut: st.cut,
    };
}
/**
 * What movedAfter found, as one fact line: what changed first (a scroller, a value, a box), and when nothing scrolled but
 * something else changed, that no scroll position did, after it, so a swipe that worked does not read as a failure.
 * Says what was checked when it found nothing.
 */
export function movedLine(r, capMs) {
    const checked = `(checked ${r.checked.join(', ')})`;
    const parts = r.scrolled.length ? [`scrolled: ${r.scrolled.join('; ')}`] : [];
    if (r.value)
        parts.push(`value ${r.value[0]} → ${r.value[1]}`);
    if (r.box)
        parts.push(r.box);
    if (r.gone)
        parts.push('the element is no longer on the page');
    if (parts.length && !r.scrolled.length)
        parts.push(`no scroll position changed ${checked}`);
    if (!parts.length) {
        parts.push(`nothing scrolled: the scroll positions are as before the swipe ${checked}`);
        // only what was measured, and never a count below one: the body is not measured itself (parents is -1 then)
        const els = [r.parents >= 0 ? 'the element' : '', r.parents > 0 ? `its ${r.parents} parent element${r.parents > 1 ? 's' : ''}` : '', r.kids > 0 ? `${r.kids} element${r.kids > 1 ? 's' : ''} inside it` : ''].filter(Boolean);
        const list = els.length > 1 ? `${els.slice(0, -1).join(', ')} and ${els[els.length - 1]}` : els[0];
        const many = (r.parents >= 0 ? 1 : 0) + Math.max(0, r.parents) + Math.max(0, r.kids) > 1;
        if (list)
            parts.push(`${list} kept ${many ? 'their' : 'its'} place and size${r.hasValue ? ', its value did not change' : ''}; nothing else on the page was checked`);
        else
            parts.push('nothing else on the page was checked');
    }
    if (r.moving)
        parts.push(`still moving ${capMs}ms after the step settled`);
    if (r.cut)
        parts.push('the page around the frame was not checked (another origin)');
    return parts.join('; ');
}
/** How much farther than the finger a scroller must move before a swipe is said to have coasted: half as far again, and 50 px. */
const COAST_RATIO = 1.5;
const COAST_MIN_PX = 50;
/**
 * A touch swipe after which the first scroller that moved along it (the page, a list) went clearly farther than the
 * finger: it went on after the finger lifted, as a flick does on a phone. Said with the numbers, so that a check of how
 * far a swipe moves the page is not read against the finger's distance, and, while `tell` (once in a session), the
 * slow drag that moves about as far as the finger. Not for the mouse, which does not fling, nor for a scroller that
 * snaps (it goes on to its next stop by design), nor for a swipe that was already slow. undefined: nothing to say.
 */
export function coastLine(g, moves, tell) {
    if (!g.touch)
        return undefined;
    const m = moves.find((x) => (g.axis === 'x' ? x.x : x.y));
    const along = m && (g.axis === 'x' ? m.x : m.y);
    if (!m || !along || m.snap)
        return undefined;
    const moved = Math.abs(along[1] - along[0]);
    if (moved < g.distance * COAST_RATIO || moved - g.distance < COAST_MIN_PX)
        return undefined;
    const slow = tell && (g.wantMs ?? 0) < 600 ? `; "${g.dir} ${g.distance} in 600ms" drags about as far as the finger` : '';
    return `${m.name} moved ${moved}px for the finger's ${g.distance}px: it went on after the finger lifted${slow}`;
}
/**
 * The scroll step's value: a direction and how far, in the page's pixels ("down 600") or as a share of the screen
 * ("up 50%"), half the screen when no distance is given; or "top" or "bottom", as far as the wheel goes.
 */
export function wheelAsked(value) {
    const m = /^\s*(?:(top|bottom)|(up|down|left|right)(?:\s+(\d+(?:\.\d+)?)\s*(px|%)?)?)\s*$/i.exec(value || '');
    if (!m)
        throw new Error(`scroll needs "up", "down", "left" or "right", optionally with a distance ("down 600", "up 50%" of the screen), or "top" or "bottom"; got ${JSON.stringify(value ?? '')}`);
    if (m[1]) {
        const end = m[1].toLowerCase();
        return { dir: end === 'top' ? 'up' : 'down', end, unit: 'px' };
    }
    return { dir: m[2].toLowerCase(), ...(m[3] !== undefined ? { n: Number(m[3]) } : {}), unit: m[4] === '%' ? '%' : 'px' };
}
/**
 * The fact line of a scroll: what the wheel moved, from where to where ("scrolled 600px down by wheel: page y 0 → 600"),
 * or, when no scroll position changed, the swipe's sentence for it, with a box that changed when one did.
 */
export function wheelLine(w, r, capMs) {
    const what = w.end ? `to the ${w.end}` : `${w.px}px ${w.dir}`;
    const extra = [r.moving ? `still moving ${capMs}ms after the step settled` : '', r.cut ? 'the page around the frame was not checked (another origin)' : ''].filter(Boolean);
    if (r.moves.length) {
        const who = (n) => (n === 'the page' ? 'page' : n === 'the page in the frame' ? 'page in the frame' : n);
        const moved = r.moves.map((m) => `${who(m.name)} ${[m.x ? `x ${m.x[0]} → ${m.x[1]}${m.rtl ? ' (right to left)' : ''}` : '', m.y ? `y ${m.y[0]} → ${m.y[1]}` : ''].filter(Boolean).join(', ')}`);
        // what the first of them moved along the wheel, when it is not what the wheel was turned (an end was reached)
        const along = r.moves.map((m) => (w.dir === 'left' || w.dir === 'right' ? m.x : m.y)).find(Boolean);
        const got = along ? Math.abs(along[1] - along[0]) : w.px;
        const head = !w.end && Math.abs(got - w.px) > 1 ? `wheel turned ${w.px}px ${w.dir}, scrolled ${got}px` : `scrolled ${what} by wheel`;
        return [`${head}: ${moved.join('; ')}`, ...extra].join('; ');
    }
    const turned = w.end ? `${w.dir} to the ${w.end}` : what;
    return [`wheel turned ${turned}: nothing scrolled: the scroll positions are as before the scroll (checked ${r.checked.join(', ')})`, ...(r.box ? [r.box] : []), ...extra].join('; ');
}
