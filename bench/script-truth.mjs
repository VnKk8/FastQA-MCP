// What a script's checks, reads and lifecycle promise, and the ways 1.1.0 broke it (FQA-196–199): a check passes only
// on what it observed of exactly one element (no substring for exact matchers, no pass on a missing or an ambiguous
// target, negation only after a real observation); a password or hidden field is never compared or shown; the bridge
// takes only bounded, well-formed operations; no operation of a stopped script runs after its call has ended (a
// cancelled one, an unawaited one); a script's passing checks are recorded, so that its replay fails when the page no
// longer holds what they checked.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

let saves = []; let lateShown = 0; let value = 'Graz-North';
const page = (title, main) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${main}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/save') { saves.push(u.searchParams.get('n')); res.writeHead(200); return res.end('ok'); }
  if (u.pathname === '/slow') { setTimeout(() => { saves.push('slow:' + u.searchParams.get('n')); res.writeHead(200); res.end('ok'); }, 1500); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/form') return res.end(page('Form R-2', `<label>Secret <input type="password" value="hunter2-secret"></label> <input type="hidden" name="tok" value="tok-777-secret">
    <label>City <input id="c" value="${value}"></label> <label>Empty <input id="e" value=""></label>
    <label><input type="checkbox" id="k"> Keep</label> <button disabled id="d">Off</button>
    <p class="dup">One</p><p class="dup">Two</p> <p id="t">Total 20,00 €</p>`));
  if (u.pathname === '/late') {
    lateShown++;
    return res.end(page('Late', `<p id="s">waiting</p><script>setTimeout(() => { const b = document.createElement('button'); b.id = 'late'; b.textContent = 'Late'; b.onclick = () => fetch('/save?n=late'); document.querySelector('main').append(b); }, 2000);</script>`));
  }
  if (u.pathname === '/buttons') return res.end(page('Buttons', `<button id="a" onclick="fetch('/slow?n=a')">A</button> <button id="b" onclick="fetch('/save?n=b')">B</button> <button id="u" onclick="fetch('/save?n=unawaited')">U</button>`));
  res.end(page('Home', '<h1>Home</h1>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('script-truth');
const s = await connect({ prefix: 'fq-truth-', config: { browser: { allowedOrigins: [base] } } });
await s.call('open', { url: `${base}/form`, fresh: true });
const run = (code, extra = {}) => s.call('act', { script: code, ...extra });
const passes = (r) => /^PASSED script/.test(r);
const fails = (r) => /^FAILED script/.test(r);

// FQA-197: exact matchers are exact, missing and ambiguous targets never pass, negation needs an observation
check('toHaveValue is exact: "Graz" does not match "Graz-North"', fails(await run(`await expect(page.locator('#c')).toHaveValue('Graz', { timeout: 300 });`)));
check('toHaveValue("") does not match a field that holds text', fails(await run(`await expect(page.locator('#c')).toHaveValue('', { timeout: 300 });`)));
check('toHaveValue("") matches an empty field', passes(await run(`await expect(page.locator('#e')).toHaveValue('');`)));
check('toHaveValue on a missing element fails (it is not an empty value)', fails(await run(`await expect(page.locator('#nope')).toHaveValue('', { timeout: 300 });`)));
check('toBeDisabled on a missing element fails (missing is not disabled)', fails(await run(`await expect(page.locator('#nope')).toBeDisabled({ timeout: 300 });`)));
check('toBeDisabled on a disabled button passes', passes(await run(`await expect(page.locator('#d')).toBeDisabled();`)));
check('not.toBeChecked on a missing element fails (missing is not unchecked)', fails(await run(`await expect(page.locator('#nope')).not.toBeChecked({ timeout: 300 });`)));
check('not.toBeChecked on an unchecked box passes', passes(await run(`await expect(page.locator('#k')).not.toBeChecked();`)));
check('not.toHaveText on a missing element fails (nothing was observed)', fails(await run(`await expect(page.locator('#nope')).not.toHaveText('x', { timeout: 300 });`)));
check('not.toHaveText passes on an element with other text', passes(await run(`await expect(page.locator('#t')).not.toHaveText('x');`)));
const amb = await run(`await expect(page.locator('p.dup')).toHaveText('One', { timeout: 300 });`);
check('toHaveText on a locator that matches 2 elements fails in strict mode (it does not pick the first)', fails(amb) && /strict mode/.test(amb), amb);
check('toHaveCount works on several elements', passes(await run(`await expect(page.locator('p.dup')).toHaveCount(2);`)));
check('toBeHidden passes on a missing element (absence is what it asks)', passes(await run(`await expect(page.locator('#nope')).toBeHidden();`)));
check('toHaveCount(0) passes on a missing element', passes(await run(`await expect(page.locator('#nope')).toHaveCount(0);`)));
check('toHaveURL with a string is exact: a part of the address does not match', fails(await run(`await expect(page).toHaveURL('/for', { timeout: 300 });`)));
check('…a relative address resolves against the page, as page.goto does', passes(await run(`await expect(page).toHaveURL('/form');`)));
check('toHaveURL with a /regex/ matches a part', passes(await run(`await expect(page).toHaveURL(/\\/form$/);`)));
check('toHaveTitle with a string is exact', fails(await run(`await expect(page).toHaveTitle('Form', { timeout: 300 });`)));
check('toHaveTitle exact passes', passes(await run(`await expect(page).toHaveTitle('Form R-2');`)));
const wl = await run(`await page.waitForLoadState('bogus'); return 'went on';`);
check('waitForLoadState with an unknown state is refused, not a silent no-op', fails(wl), wl);
check('waitForLoadState("load") waits truthfully and goes on', passes(await run(`await page.waitForLoadState('load'); return 1;`)));
const caught = await run(`try { await expect(page.locator('#t')).toHaveText('nope', { timeout: 300 }); } catch {} return 'went on';`);
check('a failed check the script caught is not reported as a clean pass', !passes(caught) || /1 failed/.test(caught), caught.split('\n')[0]);

// FQA-199: a password or hidden field is never compared (no oracle) and never shown
const o1 = await run(`await expect(page.getByLabel('Secret')).toHaveValue('hunter2-secret');`);
check('toHaveValue on a password field is refused before any comparison (a pass would tell the password)', fails(o1) && /never compared|compared only for equality/.test(o1), o1);
const o2 = await run(`await expect(page.getByLabel('Secret')).toHaveValue('wrong', { timeout: 300 });`);
check('…and a failing one does not show the password', !o2.includes('hunter2'), o2);
const o3 = await run(`await expect(page.locator('input[type=hidden]')).toHaveValue('tok-777-secret');`);
check('toHaveValue on a hidden field is refused before any comparison', fails(o3) && /never compared|compared only for equality/.test(o3), o3);
const o4 = await run(`await expect(page.locator('input[type=hidden]')).toHaveAttribute ? 1 : 0; return await page.locator('input[type=hidden]').getAttribute('value');`);
check('a hidden field\'s value attribute is never read', !o4.includes('tok-777'), o4);
const big = await run(`await page.locator('#c').fill('x'.repeat(300000)); return 'filled';`);
check('a value over the bridge\'s size bound is refused before it is typed', fails(big) && !/returned: "filled"/.test(big), big.split('\n').slice(0, 2).join(' | '));
const flood = await run(`for (let i = 0; i < 5000; i++) page.locator('h1').count(); return 'queued';`);
check('a flood of unawaited operations is bounded, not queued without end', /operations|not awaited|pending/i.test(flood), flood.split('\n').slice(0, 3).join(' | '));
const net = await run(`
  const r = [];
  r.push(typeof RTCPeerConnection, typeof Worker, typeof SharedWorker, typeof EventSource, typeof navigator.sendBeacon);
  try { const f = document.createElement('iframe'); document.body.append(f); r.push(typeof f.contentWindow.RTCPeerConnection, typeof f.contentWindow.fetch); } catch (e) { r.push('iframe refused'); }
  return r;`);
check('the sandbox page has no WebRTC, workers, event streams or beacons (also not in a frame it makes)', !/"function"/.test(net.split('returned:')[1] ?? ''), net);

// FQA-196: nothing of a stopped script runs after its call has ended
await s.call('act', { steps: [{ do: 'goto', value: `${base}/buttons` }] });
saves = [];
const un = await run(`page.locator('#u').click(); return 'returned early';`);
const atReturn = saves.length;
await new Promise((r) => setTimeout(r, 2500));
check('an unawaited click does not run after the call has answered', saves.length === atReturn, `at return ${atReturn}, later ${saves.length}: ${saves}`);
check('…and the result says what became of it', /not awaited|did not wait/i.test(un), un.split('\n').slice(0, 3).join(' | '));

await s.call('act', { steps: [{ do: 'goto', value: `${base}/late` }] });
saves = [];
const ac = new AbortController();
const p = s.c.callTool({ name: 'act', arguments: { script: `await page.locator('#late').click(); return 'clicked';` } }, { signal: ac.signal }).catch((e) => String(e));
await new Promise((r) => setTimeout(r, 400));
ac.abort();
await p;
// the next call of the lane starts at once and runs past the moment the button appears (2 s after the page loaded)
await s.call('act', { steps: [{ do: 'wait', value: '3000' }] });
check('a cancelled script\'s waiting click never runs during the next call of its lane', !saves.includes('late'), String(saves));

// FQA-198: a script's passing checks are recorded: its replay fails when the page no longer holds what they checked
await s.call('open', { url: `${base}/form`, fresh: true });
await run(`await expect(page.locator('#c')).toHaveValue('Graz-North');`);
const saved = await s.call('flow', { action: 'save', name: 'script-check' });
check('the flow with a script check is saved', /saved|Saved/.test(saved), saved);
value = 'Linz';
const rep = await s.call('flow', { action: 'run', name: 'script-check' });
check('…and its replay fails once the field holds another value', /FAIL|failed/.test(rep) && !/^PASS\b/m.test(rep), rep.split('\n').slice(0, 4).join(' | '));
value = 'Graz-North';

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
