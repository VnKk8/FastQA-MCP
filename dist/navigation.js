/** The longest a second try waits for the browser's error page of the first (it comes some 30 ms after the failure). */
const ERROR_PAGE_MS = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** What a transport error of the agent's own navigation says, by the browser's code, of the address it went to. */
const TRANSPORT = {
    ERR_NAME_NOT_RESOLVED: (u) => `the name ${u.hostname} did not resolve`,
    ERR_NAME_RESOLUTION_FAILED: (u) => `the name ${u.hostname} did not resolve`,
    ERR_CONNECTION_REFUSED: (u) => `the connection to ${u.host} was refused`,
    ERR_CONNECTION_RESET: (u) => `the connection to ${u.host} was reset`,
    // the same drop, as the browser names it when it had reused a connection that the server had already closed
    ERR_SOCKET_NOT_CONNECTED: (u) => `the connection to ${u.host} was closed before an answer came`,
    ERR_CONNECTION_CLOSED: (u) => `the connection to ${u.host} was closed before an answer came`,
    ERR_CONNECTION_ABORTED: (u) => `the connection to ${u.host} was closed before an answer came`,
    ERR_CONNECTION_FAILED: (u) => `the connection to ${u.host} failed`,
    ERR_CONNECTION_TIMED_OUT: (u) => `the connection to ${u.host} timed out`,
    ERR_TIMED_OUT: (u) => `the connection to ${u.host} timed out`,
    ERR_ADDRESS_UNREACHABLE: (u) => `the address of ${u.host} could not be reached`,
    ERR_NETWORK_CHANGED: (u) => `the network of this computer changed while ${u.host} was being reached`,
    ERR_INTERNET_DISCONNECTED: () => 'this computer has no network connection',
};
/** The errors a second try at once may cure: a name lookup that failed in passing, a network that changed. */
const RETRY = /^ERR_(NAME_NOT_RESOLVED|NETWORK_CHANGED)$/;
/** The browser's code ("ERR_NAME_NOT_RESOLVED") when a failure is one of transport that says nothing about the site. */
export function transportCode(failure) {
    const code = /\b(ERR_[A-Z_]+)\b/.exec(failure ?? '')?.[1];
    return code && TRANSPORT[code] ? code : undefined;
}
/** Stops the tab's navigation (the browser's Stop). True when the browser did it. */
async function stopLoading(page) {
    const cdp = await page.context().newCDPSession(page).catch(() => undefined);
    if (!cdp)
        return false;
    try {
        await cdp.send('Page.stopLoading');
        return true;
    }
    catch {
        return false;
    }
    finally {
        await cdp.detach().catch(() => { });
    }
}
/**
 * For tests only: FASTQA_TEST_GOTO_FAIL_ONCE=<a Playwright abort code, e.g. "namenotresolved"> ends the first try of
 * every goto with that error, so that "fails once, then works" can be tested without a real name lookup failing.
 */
const FAIL_ONCE = (process.env.FASTQA_TEST_GOTO_FAIL_ONCE || '').trim();
/**
 * Runs a navigation (`go`: page.goto or page.reload) and watches its document request. Resolves with a note for the
 * step when it took a second try (`beforeRetry` is called before it); throws an error with a plain message when it
 * did not reach the site or timed out.
 */
export async function navigate(page, abs, go, timeoutMs, o) {
    let doc;
    let answered = false;
    const pending = new Set();
    const before = page.url();
    const onRequest = (r) => {
        let main = false;
        try {
            main = r.isNavigationRequest() && r.frame() === page.mainFrame();
        }
        catch { /* detached */ }
        if (main) {
            doc = r;
            answered = false;
        }
        else
            pending.add(r);
    };
    const onResponse = (res) => { if (res.request() === doc)
        answered = true; };
    const onEnd = (r) => { pending.delete(r); };
    // a navigation that failed is followed by the browser's error page; a second try sent before that page is in the tab is
    // cut off by it ("interrupted by another navigation"), so the second try goes when the error page is there
    let errorPage = () => { };
    const shownError = new Promise((r) => { errorPage = r; });
    const onNavigated = (f) => { if (f === page.mainFrame() && f.url().startsWith('chrome-error:'))
        errorPage(); };
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfinished', onEnd);
    page.on('requestfailed', onEnd);
    page.on('framenavigated', onNavigated);
    const attempt = async (n) => {
        doc = undefined;
        answered = false;
        pending.clear();
        if (!FAIL_ONCE || n > 1)
            return go();
        const only = (u) => u.href === abs;
        await page.route(only, (r) => r.abort(FAIL_ONCE), { times: 1 });
        try {
            return await go();
        }
        finally {
            await page.unroute(only).catch(() => { });
        }
    };
    try {
        let first;
        for (let n = 1;; n++) {
            try {
                await attempt(n);
                return first ? `reached on the second try: the first ended in ${first}` : '';
            }
            catch (e) {
                const msg = String(e?.message ?? e);
                // the agent's own request, not a redirect the site sent it on: only then is nothing learned about the site
                const own = !!doc && !doc.redirectedFrom();
                const code = transportCode(doc?.failure()?.errorText ?? msg);
                if (code && own && n === 1 && RETRY.test(code)) {
                    first = code;
                    await Promise.race([shownError, sleep(ERROR_PAGE_MS)]);
                    o.beforeRetry?.();
                    continue;
                }
                if (code && doc) {
                    let u;
                    try {
                        u = new URL(doc.url());
                    }
                    catch {
                        throw e;
                    }
                    const what = TRANSPORT[code](u);
                    const tries = first ? ', tried twice' : '';
                    const lookup = /NAME_/.test(code) ? ': a wrong address, or a name lookup that failed on this computer' : '';
                    throw new Error(own ? `${what} (${code}${tries})${lookup}. Nothing was learned about the page.` : `it was redirected to ${u.host}: ${what} (${code}${tries})`);
                }
                if (e?.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(msg)) {
                    if (!answered) {
                        // while the request waits, every read of the page waits for the new document without end: the navigation is
                        // stopped (as a person stops a page that does not come), so the tab keeps the page it had and can be read
                        const stopped = await stopLoading(page);
                        const still = !before || before === 'about:blank' || before.startsWith('chrome-error:') ? 'no page is shown' : `the page before it is still shown (${o.shown(before)})`;
                        throw new Error(`no answer in ${timeoutMs}ms: the request for the page ${stopped ? 'was still waiting and was stopped' : 'is still waiting'}, ${still}`);
                    }
                    const open = [...pending];
                    const list = open.slice(0, 2).map((r) => { let p = r.url(); try {
                        p = new URL(r.url()).pathname;
                    }
                    catch { /* as is */ } return `${r.resourceType()} ${p.slice(0, 60)}`; });
                    throw new Error(`the page is there but was not ready in ${timeoutMs}ms: ${open.length} request${open.length === 1 ? '' : 's'} still pending${list.length ? ` (${list.join(', ')}${open.length > 2 ? ', …' : ''})` : ''}`);
                }
                throw e;
            }
        }
    }
    finally {
        page.off('request', onRequest);
        page.off('response', onResponse);
        page.off('requestfinished', onEnd);
        page.off('requestfailed', onEnd);
        page.off('framenavigated', onNavigated);
    }
}
