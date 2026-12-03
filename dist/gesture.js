/**
 * The swipe step: a finger (or the mouse) put down in the middle of an element and moved in one direction, as a person
 * pulls up a bottom sheet or flicks a carousel. On a page with a touch screen (a device such as "iPhone 13") it is real
 * touch input through the browser (Chromium: touch events and the pointer events they make); otherwise a mouse drag.
 *
 * value: "up", "down", "left" or "right", optionally with a distance in pixels ("up 300") or as a share of the screen
 * ("left 40%"). Default: half the screen. The end point stays inside the screen.
 *
 * Self-contained on purpose: exported specs carry this function's source verbatim (fq.swipe), so a spec swipes exactly
 * as fastqa replay does. No imports, no outside helpers.
 */
export async function swipeGesture(page, target, value) {
    const m = /^\s*(up|down|left|right)(?:\s+(\d+(?:\.\d+)?)\s*(px|%)?)?\s*$/i.exec(value || '');
    if (!m)
        throw new Error(`swipe needs a direction: "up", "down", "left" or "right", optionally with a distance ("up 300", "left 50%"); got ${JSON.stringify(value ?? '')}`);
    const dir = m[1].toLowerCase();
    await target.scrollIntoViewIfNeeded().catch(() => { });
    const box = await target.boundingBox();
    const vp = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    if (!box)
        throw new Error('the element has no box on the page to swipe on');
    // the middle of the part of the element that is on the screen
    const left = Math.max(0, box.x);
    const right = Math.min(vp.width, box.x + box.width);
    const top = Math.max(0, box.y);
    const bottom = Math.min(vp.height, box.y + box.height);
    if (right <= left || bottom <= top)
        throw new Error('the element is not on the screen, so there is nothing to put a finger on');
    const x0 = (left + right) / 2;
    const y0 = (top + bottom) / 2;
    const across = dir === 'left' || dir === 'right';
    const span = across ? vp.width : vp.height;
    const want = m[2] === undefined ? span / 2 : m[3] === '%' ? (span * Number(m[2])) / 100 : Number(m[2]);
    const sign = dir === 'up' || dir === 'left' ? -1 : 1;
    const from = across ? x0 : y0;
    const to = Math.min(span - 1, Math.max(1, from + sign * want));
    const distance = Math.round(Math.abs(to - from));
    if (distance < 10)
        throw new Error(`no room to swipe ${dir} from this element: it sits at the edge of the screen`);
    const at = (f) => (across ? { x: Math.round(x0 + (to - x0) * f), y: Math.round(y0) } : { x: Math.round(x0), y: Math.round(y0 + (to - y0) * f) });
    const STEPS = 10;
    const pause = () => new Promise((r) => setTimeout(r, 16));
    const touch = await page.evaluate(() => navigator.maxTouchPoints > 0).catch(() => false);
    if (touch) {
        // Chromium only: other browsers have no touch input to drive, and are swiped with the mouse below
        const cdp = await page.context().newCDPSession(page).catch(() => undefined);
        if (cdp) {
            try {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0)] });
                for (let i = 1; i <= STEPS; i++) {
                    await pause();
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(i / STEPS)] });
                }
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            }
            finally {
                await cdp.detach().catch(() => { });
            }
            return { dir, distance, touch: true };
        }
    }
    const start = at(0);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= STEPS; i++) {
        await pause();
        const p = at(i / STEPS);
        await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
    return { dir, distance, touch: false };
}
