/**
 * The click family (click, dblclick, rightclick, hover, check, uncheck) on a control that may never hold still.
 *
 * Playwright acts on an element once it holds still for two frames. A control that an endless animation keeps moving (a
 * call-to-action that bobs, pulses, turns or shakes) never does, yet a person clicks it without trouble. That is a limit
 * of the automation, not a defect of the page. Such a control is acted on while it moves when all of this was measured:
 *  - the movement never ends. Either an animation that repeats for ever moves it or one of its parents (read from the
 *    animation itself, before the act), or it did not hold still for the whole wait of the step and was watched for at
 *    least a second of it (a script moves it: nothing on the page says when that ends, so the wait is the same as
 *    before). Movement that ends (a menu sliding in, a dialog entering) is waited for, as a person waits for it, and a
 *    running animation that ends is waited out before anything is measured;
 *  - it stays over one spot. The boxes of all watched frames (one whole turn of the animation, there and back; or the
 *    wait) share an area of at least SPOT px in each direction, so its travel is under its own size less SPOT px. A
 *    slider, a marquee tape or a carousel on the move shares none, however slow, and a small icon runs out of shared
 *    area long before a wide button does: 14 px of travel is too far for a 16 px icon and nothing for a 200 px button;
 *  - from one frame to the next its centre stays inside its own box (a step under half its size in each direction), so
 *    an act aimed at where it is lands on it.
 * Everything else is left to Playwright as before: it waits, and fails with "element is not stable".
 *
 * The act is Playwright's own with `force`, at the current centre. `force` skips Playwright's checks (the wait for
 * stillness, but also visible, enabled and the hit test), so they are made here: visible and enabled are read first, and
 * a listener on the window (capture) watches the pointer events of the act, as Playwright's own hit test does. When the
 * first of them does not go through the control, all of them are stopped before the page sees them, so nothing over or
 * beside the control is ever activated; the act counts only when that first event went through the control. Until then
 * it is tried again, to the end of the wait; then it fails in Playwright's words (covered, not enabled, not visible).
 * For a control inside an iframe the pages around the frame are guarded the same way.
 *
 * A control that stands still costs one evaluation more than before (the running animations of the element and its
 * parents: none, on most pages), and no wait.
 *
 * Self-contained on purpose: exported specs carry this function's source verbatim (fq.act), so a spec acts on a moving
 * control exactly as fastqa replay does. No imports, no outside helpers.
 */
export async function pointerAct(target, kind, timeout) {
    /** the smallest area (px, each direction) all watched boxes must share: under it, rounding the point to whole pixels
     *  and the frames between two samples leave no margin */
    const SPOT = 4;
    const t0 = Date.now();
    const left = () => Math.max(0, timeout - (Date.now() - t0));
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const act = (o) => (kind === 'dblclick' ? target.dblclick(o) : kind === 'rightclick' ? target.click({ ...o, button: 'right' }) : kind === 'hover' ? target.hover(o)
        : kind === 'check' ? target.check(o) : kind === 'uncheck' ? target.uncheck(o) : target.click(o));
    // In the page: the running animations of the element and its parents that can move it. cycle: the longest turn (ms) of
    // one that repeats for ever; finite: how long (ms) until the last one that ends is over.
    // `look` (the first scan only): also what lies on top of the element at its centre, when that is its own: the control
    // a label of it is for (a transparent checkbox laid over its label), a label for it, or an element around it. A
    // person's click there goes to that element, and so does the act (see below). Read in the same evaluation, no extra
    // call; a centre off the screen is brought into view first only when the control of its label covers it.
    const scan = (el, look) => {
        const up = (n) => n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
        let over;
        let list;
        if (look) {
            const doc = el.ownerDocument;
            const view = doc.defaultView;
            let control = null;
            for (let n = el; n && !control; n = up(n))
                if (n.tagName === 'LABEL' && n.control && n.control !== el)
                    control = n.control;
            const labels = el.labels ? Array.from(el.labels) : [];
            const box = () => Array.from(el.getClientRects()).find((q) => q.width > 0 && q.height > 0);
            let q = box();
            const off = () => !q || q.left + q.width / 2 < 0 || q.top + q.height / 2 < 0 || q.left + q.width / 2 >= view.innerWidth || q.top + q.height / 2 >= view.innerHeight;
            // off the screen, the point cannot be asked: brought into view only when the label's control covers it
            const covers = (c) => { const r = c.getBoundingClientRect(); const x = q.left + q.width / 2; const y = q.top + q.height / 2; return x >= r.left && x < r.right && y >= r.top && y < r.bottom; };
            if (q && off() && control && covers(control)) {
                el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                q = box();
            }
            if (q && !off()) {
                const x = q.left + q.width / 2;
                const y = q.top + q.height / 2;
                let top = doc.elementFromPoint(x, y);
                while (top && top.shadowRoot) {
                    const inner = top.shadowRoot.elementFromPoint(x, y);
                    if (!inner || inner === top)
                        break;
                    top = inner;
                }
                let mine = false;
                for (let n = top; n && !mine; n = up(n))
                    mine = n === el; // the element or something inside it: Playwright's own hit test passes
                const kindOf = (c) => (c.tagName === 'INPUT' ? (c.type === 'checkbox' ? 'checkbox' : c.type === 'radio' ? 'radio button' : 'field') : c.tagName === 'SELECT' ? 'list' : c.tagName.toLowerCase());
                // the label that takes a click on `top`: top itself or the nearest label around it, unless something in between
                // takes the click itself (a link or a button inside the label: a click there follows that, not the label)
                const ACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,details,summary,embed,iframe,object,audio[controls],video[controls],img[usemap],[contenteditable=""],[contenteditable="true"]';
                let lab = null;
                for (let n = top; n && !lab; n = up(n)) {
                    if (n.tagName === 'LABEL')
                        lab = n;
                    else if (n.matches && n.matches(ACTIVE))
                        break;
                }
                if (top && !mine && top !== doc.body && top !== doc.documentElement && !(top.matches && top.matches(':disabled'))) {
                    if (control && top === control)
                        over = { how: 'control', what: kindOf(top) };
                    // a label of it, or a part of one (a badge inside a label laid over a radio drawn as a card)
                    else if (lab && (labels.includes(lab) || lab.control === el))
                        over = { how: 'label', what: kindOf(el) };
                    else {
                        for (let n = up(el); n && !over; n = up(n)) {
                            if (n === top)
                                over = { how: 'around', what: `<${top.tagName.toLowerCase()}${top.id ? ` id="${top.id}"` : ''}${typeof top.className === 'string' && top.className.trim() ? ` class="${top.className.trim().slice(0, 60)}"` : ''}>` };
                        }
                        // a list that is not its own lies over it: the label of a list drawn in the page's own style, with the
                        // native <select> transparent on top. Its ref (when a listing gave it one) and its first options. A list a
                        // person sees (in a bar that stays on top while the page scrolls) is not that: Playwright scrolls the
                        // target out from under it, as it does for any element in the way.
                        if (!over && top.tagName === 'SELECT' && Number(view.getComputedStyle(top).opacity) < 0.05) {
                            const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
                            const all = Array.from(top.options);
                            list = { ref: top.getAttribute('data-fq') || '', options: all.slice(0, 8).map((o) => clean(o.label || o.text)), more: Math.max(0, all.length - 8) };
                        }
                    }
                    // A box or a radio button under something that is not its own: one drawn by its label, transparent, and laid
                    // with the others of its group under the first label. A person clicks its label, and so does the act, when a
                    // click at the label's centre goes to the label (not to a link or a button in it, not to something over it).
                    if (!over && !list && el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
                        for (let i = 0; i < labels.length && !over; i++) {
                            const lq = Array.from(labels[i].getClientRects()).find((b) => b.width > 0 && b.height > 0);
                            if (!lq)
                                continue;
                            const lx = lq.left + lq.width / 2;
                            const ly = lq.top + lq.height / 2;
                            if (lx < 0 || ly < 0 || lx >= view.innerWidth || ly >= view.innerHeight)
                                continue;
                            let at = doc.elementFromPoint(lx, ly);
                            while (at && at.shadowRoot) {
                                const inner = at.shadowRoot.elementFromPoint(lx, ly);
                                if (!inner || inner === at)
                                    break;
                                at = inner;
                            }
                            let takes = false;
                            for (let n = at; n && !takes; n = up(n)) {
                                if (n === labels[i])
                                    takes = true;
                                else if (n !== el && n.matches && n.matches(ACTIVE))
                                    break;
                            }
                            if (!takes)
                                continue;
                            const attr = (k) => { const v = top.getAttribute(k); return v && v.trim() ? ` ${k}="${v.trim().slice(0, 60)}"` : ''; };
                            over = { how: 'beside', what: kindOf(el), ix: i, label: String(labels[i].textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40), by: `<${top.tagName.toLowerCase()}${attr('id')}${attr('class')}${attr('for')}>` };
                        }
                    }
                }
            }
        }
        // properties that paint and never move a box: an animation of only these is not movement (a shimmer, a glow)
        const paint = /^(offset|computedOffset|easing|composite|opacity|visibility|zIndex|cursor|color|caretColor|accentColor|fill\w*|stroke\w*|filter|backdropFilter|clipPath|background\w*|boxShadow|textShadow|outline\w*|border\w*Color|borderImage\w*|textDecoration\w*|mask\w*|webkit(Mask|TextFill|TextStroke)\w*)$/;
        const clock = el.ownerDocument.timeline;
        let cycle = 0;
        let finite = 0;
        for (let n = el; n; n = up(n)) {
            for (const a of n.getAnimations ? n.getAnimations() : []) {
                const fx = a.effect;
                // one that is paused does not move it; one that follows the scroll position is not driven by time
                if (a.playState !== 'running' || !fx || (a.timeline && a.timeline !== clock))
                    continue;
                let moves = true;
                try {
                    moves = fx.getKeyframes().some((k) => Object.keys(k).some((p) => !paint.test(p)));
                }
                catch { /* unknown: it may move */ }
                if (!moves)
                    continue;
                const t = fx.getComputedTiming();
                // one that runs there and back shows its whole travel only in two runs
                if (t.iterations === Infinity || t.endTime === Infinity)
                    cycle = Math.max(cycle, (Number(t.duration) || 0) * (/alternate/.test(String(t.direction)) ? 2 : 1));
                else
                    finite = Math.max(finite, (Number(t.endTime) - Number(a.currentTime || 0)) / Math.abs(a.playbackRate || 1) || 0);
            }
        }
        return { cycle, finite: Math.max(0, finite), over, list };
    };
    // In the page: the element's box on every frame for o.ms. Document coordinates, so scrolling the page is not movement.
    // early: stop as soon as it stood still for three frames, or its boxes no longer share an area. Gives { done: what it
    // saw, when it is over; stop(): end it now, and what it saw so far }.
    const watch = (el, o) => {
        const view = el.ownerDocument.defaultView;
        const start = performance.now();
        let frames = 0;
        let changed = 0;
        let prev;
        let over = false;
        let l = -Infinity;
        let t = -Infinity;
        let r = Infinity;
        let b = Infinity; // the area every box so far shares
        let w = Infinity;
        let h = Infinity;
        let stepX = 0;
        let stepY = 0;
        const lo = [Infinity, Infinity, Infinity, Infinity];
        const hi = [-Infinity, -Infinity, -Infinity, -Infinity];
        let give = () => { };
        const done = new Promise((f) => { give = f; });
        const end = () => {
            // px: how far its farthest edge moved
            if (!over)
                give({ frames, ms: performance.now() - start, moved: changed > 0, spotW: r - l, spotH: b - t, w, h, stepX, stepY, px: Math.max(0, ...lo.map((v, i) => hi[i] - v)) });
            over = true;
            return done;
        };
        const tick = () => {
            if (over)
                return;
            if (!el.isConnected) {
                frames = 0;
                end();
                return;
            }
            const q = el.getBoundingClientRect();
            const box = [q.left + view.scrollX, q.top + view.scrollY, q.right + view.scrollX, q.bottom + view.scrollY];
            frames++;
            if (prev) {
                if (box.some((v, i) => v !== prev[i]))
                    changed++;
                stepX = Math.max(stepX, Math.abs(box[0] + box[2] - prev[0] - prev[2]) / 2);
                stepY = Math.max(stepY, Math.abs(box[1] + box[3] - prev[1] - prev[3]) / 2);
            }
            prev = box;
            box.forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); });
            l = Math.max(l, box[0]);
            t = Math.max(t, box[1]);
            r = Math.min(r, box[2]);
            b = Math.min(b, box[3]);
            w = Math.min(w, q.width);
            h = Math.min(h, q.height);
            if (performance.now() - start >= o.ms || (o.early && ((frames === 3 && !changed) || r - l < o.spot || b - t < o.spot))) {
                end();
                return;
            }
            view.requestAnimationFrame(tick);
        };
        view.setTimeout(end, o.ms + 250); // a page that draws no frames (a tab in the background) still gets an answer
        tick();
        return { done, stop: end };
    };
    /** Starts a watch. ask(): what it saw, when it is over; stop(): ends it now, and what it saw so far. Null when it could not be watched. */
    const watching = async (ms, early) => {
        const h = await target.evaluateHandle(watch, { ms, early, spot: SPOT }, { timeout: 500 }).catch(() => null);
        const read = (now) => (!h ? Promise.resolve(null)
            : Promise.race([h.evaluate((x, now) => (now ? x.stop() : x.done), now), pause(now ? 1000 : ms + 1000).then(() => null)])
                .catch(() => null).finally(() => { h.dispose().catch(() => { }); }));
        return { ask: () => read(false), stop: () => read(true) };
    };
    /** it moved, its boxes share one spot, and its centre stays in its box from one frame to the next */
    const steady = (m) => !!m && m.frames >= 4 && m.moved && m.spotW >= SPOT && m.spotH >= SPOT && m.stepX < m.w / 2 && m.stepY < m.h / 2;
    // In the page, before the act: is it visible and enabled, and is anything on top of it? Then the listener that lets the
    // pointer events of the act through only when they go through the element. told: 'landed' | 'none' | { blocked }.
    // guard: for the iframe element of a control inside a frame, in the page around it. Events inside a frame are not seen
    // out there, so a pointer event that is seen there went to something over the frame: every one of them is stopped.
    const arm = (el, o) => {
        const kind = o.kind;
        const view = el.ownerDocument.defaultView;
        const out = { state: 'armed', told: undefined, stop: () => { } };
        const name = (n) => (n && n.tagName ? `<${n.tagName.toLowerCase()}${n.id ? ` id="${n.id}"` : ''}${typeof n.className === 'string' && n.className.trim() ? ` class="${n.className.trim().slice(0, 60)}"` : ''}>` : '<another element>');
        const box = () => Array.from(el.getClientRects()).find((q) => q.width > 0 && q.height > 0);
        let q = box();
        if (!o.guard && (!q || view.getComputedStyle(el).visibility !== 'visible')) {
            out.state = 'hidden';
            return out;
        }
        if (!o.guard && kind !== 'hover' && (el.matches(':disabled') || el.closest('[aria-disabled="true"]'))) {
            out.state = 'disabled';
            return out;
        }
        // what is at its centre now. Only a point on the screen can be asked; one that is not is left to the listener.
        const outside = () => q.left + q.width / 2 < 0 || q.top + q.height / 2 < 0 || q.left + q.width / 2 > view.innerWidth || q.top + q.height / 2 > view.innerHeight;
        if (!o.guard && outside()) {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            q = box() || q;
        }
        if (!o.guard && !outside()) {
            const x = q.left + q.width / 2;
            const y = q.top + q.height / 2;
            let top = el.ownerDocument.elementFromPoint(x, y);
            while (top && top.shadowRoot) {
                const inner = top.shadowRoot.elementFromPoint(x, y);
                if (!inner || inner === top)
                    break;
                top = inner;
            }
            let inside = false;
            for (let n = top; n && !inside; n = n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null)
                inside = n === el;
            if (top && !inside) {
                out.state = { covered: name(top) };
                return out;
            }
        }
        const types = kind === 'hover' ? ['mousemove'] : ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu'];
        let tell = () => { };
        out.told = new Promise((f) => { tell = f; });
        let first;
        const on = (ev) => {
            if (!ev.isTrusted)
                return; // the page's own events are not the act
            // The first event decides where the act went, as in Playwright's own hit test: through the control, and the rest
            // follows it (a control that answers the press and goes away, a click the browser passes on from a label to its
            // field); anywhere else, and every event of the act is stopped before the page sees it.
            if (first === undefined) {
                const path = ev.composedPath();
                first = !o.guard && path.includes(el);
                tell(first ? 'landed' : { blocked: name(path[0]) });
            }
            if (!first) {
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation();
            }
        };
        for (const type of types)
            view.addEventListener(type, on, true);
        let timer = 0;
        out.stop = () => { for (const type of types)
            view.removeEventListener(type, on, true); view.clearTimeout(timer); tell('none'); };
        timer = view.setTimeout(out.stop, 10000); // never left behind: a listener that outlived the act would stop a person's clicks
        return out;
    };
    /** The step waited its whole timeout, whatever part of it one call inside it had: its failure says the step's. */
    const whole = (e) => { if (typeof e?.message === 'string')
        e.message = e.message.replace(/Timeout \d+ms exceeded/, `Timeout ${timeout}ms exceeded`); return e; };
    /** The act on a control that keeps moving: checked, aimed at where it is now, and counted only when it landed. */
    const actMoving = (m, endless, until) => tryMoving(m, endless, until).catch((e) => { throw whole(e); });
    const tryMoving = async (m, endless, until) => {
        // a box that is already as asked is left alone, as Playwright leaves it
        if ((kind === 'check' || kind === 'uncheck') && (await target.isChecked({ timeout: 500 }).catch(() => undefined)) === (kind === 'check'))
            return {};
        // the iframe elements around it, innermost first (none for a control of the page itself)
        const around = [];
        // the target is a locator, or the element itself (a check held for its step)
        const self = typeof target.elementHandle === 'function' ? await target.elementHandle({ timeout: 500 }) : target;
        for (let fr = await self.ownerFrame(); fr && fr.parentFrame(); fr = fr.parentFrame())
            around.push(await fr.frameElement());
        if (self !== target)
            await self.dispose().catch(() => { });
        let why = 'element is not stable';
        try {
            for (;;) {
                const aim = await target.evaluateHandle(arm, { kind, guard: false }, { timeout: 500 });
                const armed = [aim];
                let got;
                let failed;
                try {
                    const state = await aim.evaluate((x) => x.state);
                    if (state === 'armed') {
                        for (const fe of around)
                            armed.push(await fe.evaluateHandle(arm, { kind, guard: true }));
                        // the control's own answer, or a guard's when it stopped something
                        const told = armed.map((h, i) => h.evaluate((x) => x.told).catch(() => 'gone').then((v) => (i === 0 || (v && v.blocked) ? v : new Promise(() => { }))));
                        await act({ force: true, timeout: Math.max(1000, until - Date.now()) }).catch((e) => { failed = e; });
                        got = await Promise.race([...told, pause(300).then(() => 'none')]);
                        // a pointer that was already there makes no move event: over the control is over the control
                        if (got === 'none' && kind === 'hover' && !failed && await target.evaluate((el) => el.matches(':hover'), undefined, { timeout: 300 }).catch(() => false))
                            got = 'landed';
                    }
                    else
                        why = state === 'hidden' ? 'element is not visible' : state === 'disabled' ? 'element is not enabled' : `${state.covered} intercepts pointer events`;
                }
                finally {
                    for (const h of armed) {
                        await h.evaluate((x) => x.stop()).catch(() => { });
                        await h.dispose().catch(() => { });
                    }
                }
                if (got === 'landed') {
                    if (failed)
                        throw failed; // it landed, and what came after failed (a navigation that took too long)
                    return { moving: { px: Math.round(m.px), endless } };
                }
                if (got && got.blocked)
                    why = `${got.blocked} intercepts pointer events`;
                else if (failed)
                    throw failed;
                // The act was sent and its pointer events were not seen (the page went away first, or something on it swallowed
                // them): where it went is not known. That is said, not guessed, and it is not sent a second time.
                else if (got === 'gone')
                    throw new Error(`the ${kind} was sent to the moving control, but the page changed before it was seen to land: not known whether it landed, and not tried again`);
                else if (got === 'none')
                    throw new Error(`the ${kind} was sent to the moving control, but no pointer event of it was seen there: not known where it went, and not tried again`);
                if (Date.now() + 100 >= until)
                    break;
                await pause(100);
            }
        }
        finally {
            for (const fe of around)
                await fe.dispose().catch(() => { });
        }
        // in Playwright's words, so the failure reads and is explained as that of a control that stands still
        throw new Error(`Timeout ${timeout}ms exceeded.\nCall log:\n  - ${why}`);
    };
    const a = await target.evaluate(scan, true, { timeout: Math.min(timeout, 300) }).catch(() => null);
    // A list lies over it (the visible label of a list drawn in the page's own style): a click there opens the browser's
    // own list, which no later step can choose from, and Playwright would wait its whole timeout for the label to be
    // uncovered. Refused at once, with the step that chooses from that list.
    if (a && a.list && kind !== 'hover' && kind !== 'rightclick') {
        const names = `${a.list.options.map((o) => JSON.stringify(o)).join(' | ')}${a.list.more ? ` (+${a.list.more} more)` : ''}`;
        const how = a.list.ref ? `{"do":"select","target":${JSON.stringify(a.list.ref)},"value":"…"}` : 'a select step on that list (a snapshot gives its ref)';
        throw new Error(`a list (<select>) lies over it, as on pages that draw a list in their own style: a ${kind} cannot choose from it, and nothing was done. Use ${how}; it has: ${names}`);
    }
    // A box or radio button under something else, with a label of its own that takes a click: the act goes to that label,
    // with Playwright's own checks there (a check reads the box back). Any other act on it goes on as before.
    if (a && a.over && a.over.how === 'beside') {
        if (kind === 'click' || kind === 'check' || kind === 'uncheck') {
            const lab = (await target.evaluateHandle((el, i) => el.labels[i], a.over.ix)).asElement();
            if (lab) {
                try {
                    await (kind === 'check' ? lab.check({ timeout }) : kind === 'uncheck' ? lab.uncheck({ timeout }) : lab.click({ timeout }));
                }
                finally {
                    await lab.dispose().catch(() => { });
                }
                return { over: { how: a.over.how, what: a.over.what, label: a.over.label, by: a.over.by } };
            }
        }
        a.over = undefined;
    }
    // its own control, label or an element around it lies on top of it, and it stands still: the act goes to the point a
    // person's would, where that element takes it (Playwright's own act would wait its whole timeout for the element to be
    // uncovered). `force` skips the hit test that would refuse it; the element on top was checked above, and not disabled.
    if (a && a.over && !a.cycle) {
        // a failure after the act went through that element still says where it went (fqOver)
        try {
            await act({ force: true, timeout });
        }
        catch (e) {
            if (e && typeof e === 'object')
                e.fqOver = a.over;
            throw e;
        }
        return { over: a.over };
    }
    let spent = false; // part of the wait went into watching: Playwright gets the rest
    let far = false; // watched for a whole turn, and it does not stay over one spot
    if (a && a.cycle) {
        if (a.finite) {
            spent = true;
            await pause(Math.min(a.finite + 40, Math.max(0, left() - 300)));
        } // an entrance that is still running is waited out first
        // One whole turn of the animation at a time, while a turn still fits in the wait: until it is seen to stay over one
        // spot (acted on), to stand still (Playwright's turn) or the wait is nearly over. A watch that sees it travel ends
        // at once, so a control that comes to rest (a carousel between two slides) is found resting.
        while (a.cycle + 40 <= left() - 300) {
            spent = true;
            const m = await (await watching(a.cycle + 40, true)).ask();
            if (steady(m))
                return actMoving(m, true, t0 + timeout);
            far = !!m && m.moved;
            if (!far)
                break;
            await pause(100);
        }
    }
    // Playwright's own act, as before. When it is still waiting after 200 ms, the element is watched beside it until the
    // act is over (nothing is added to the wait), so that a control that never held still can be judged then.
    let beside;
    const timer = far ? undefined : setTimeout(() => { beside = watching(left() + 1000, false); }, 200);
    try {
        await act({ timeout: spent ? Math.max(1, left()) : timeout });
        if (beside)
            beside.then((w) => w.stop()).catch(() => { }); // not waited for
        return {};
    }
    catch (e) {
        const full = String(e?.message ?? e);
        if (spent)
            whole(e);
        // only when it never held still, and nothing was sent to the page
        if (!beside || !/element is not stable/.test(full) || /performing|action done/.test(full)) {
            if (beside)
                beside.then((w) => w.stop()).catch(() => { });
            throw e;
        }
        // nothing says how long a script moves it: under a second of watching is too little to call it endless
        const m = await (await beside).stop();
        if (!steady(m) || m.ms < 1000)
            throw e;
        const b = await target.evaluate(scan, undefined, { timeout: 300 }).catch(() => null);
        if (!b || b.finite)
            throw e; // movement that will end is not clicked through
        return actMoving(m, false, Date.now() + 500);
    }
    finally {
        clearTimeout(timer);
    }
}
