// The findings of the independent review of the 1.2.0 candidate (FQA-199, FQA-196, FQA-198), each as a case that must
// hold: a secret field is compared only for equality with one {{variable}} (no pattern, no oracle), detected fail-closed;
// no message that crosses into a script carries a secret; an exported spec never runs code hidden in a /regex/; a lane
// with an operation that never settles can still be closed and opened fresh; a script reads no secret through a value
// attribute selector; a script goes to web addresses only and its sandbox downloads nothing; negated and checkbox
// checks do not pass by accident; a malformed operation does not block a run; a repeated older resume command runs
// nothing; a ref attribute the page wrote itself is never trusted.
import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

let hits = 0; let lastHit = '';
const page = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/hit') { hits++; lastHit = u.searchParams.get('n') ?? ''; res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/form') return res.end(page('Form', `<label>Secret <input type="password" value="hunter2-secret"></label> <input type="hidden" name="tok" value="tok-777-secret">
    <label>Note <textarea id="note">foo\nbar</textarea></label> <textarea id="lines2">foo\nbar</textarea> <label>Word <input id="w" value="unchecked please"></label>
    <button data-fq="e900" onclick="fetch('/hit?n=decoy')">Decoy</button> <button id="real" data-fq="e900" onclick="fetch('/hit?n=real')">Real</button>`));
  if (u.pathname === '/frozen') return res.end(page('Frozen', `<button id="f" onclick="const t=Date.now(); while (Date.now() - t < 60000) {}">Freeze</button>`));
  res.end(page('Home', '<h1>Home</h1>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('script-safety');
const s = await connect({ prefix: 'fq-safety-', env: { FASTQA_VAR_note: 'pa55-word-9' }, config: { browser: { allowedOrigins: [base] } } });
await s.call('open', { url: `${base}/form`, fresh: true });
const run = (code) => s.call('act', { script: code });
const fails = (r) => /^FAILED script/.test(r);

// 1. a secret field: one {{variable}}, equality only; a pattern with a {{name}} in it is no way around the guard
const p1 = await run(`const out = []; for (const c of 'hu') { try { await expect(page.getByLabel('Secret')).toHaveValue(new RegExp('^' + c + '|{{NOPE}}'), { timeout: 50 }); out.push(c + ' pass'); } catch { out.push(c + ' fail'); } } return out;`);
check('a /regex/ with a {{name}} in it tells nothing of a password field (every guess fails alike)', /"h fail","u fail"/.test(p1), p1.split('\n').slice(0, 4).join(' | '));
const p1r = await run(`await expect(page.getByLabel('Secret')).toHaveValue(/^h|{{NOPE}}/, { timeout: 50 });`);
check('…it is refused, and says why', fails(p1r) && /compared only for equality/.test(p1r), p1r.split('\n').slice(0, 2).join(' | '));
const p1b = await run(`await expect(page.getByLabel('Secret')).toHaveValue('{{NOPE}}x', { timeout: 50 });`);
check('…and so is a {{name}} with text around it', fails(p1b) && /equality|one \{\{variable\}\}/.test(p1b), p1b.split('\n').slice(0, 2).join(' | '));
// 3. fail-closed: a tiny timeout does not turn a password field into an ordinary one
const p3 = await run(`try { await expect(page.getByLabel('Secret')).toHaveValue('x', { timeout: 0.001 }); } catch (e) { return String(e.message).split('').reverse().join(''); } return 'passed';`);
check('a check with a tiny timeout on a password field never shows its value (not even reversed)', !p3.includes('terces-2retnuh') && !p3.includes('hunter2'), p3.split('\n').slice(0, 3).join(' | '));
// 2. a failed check's message is redacted before the script sees it ({{variable}} values included)
const p2 = await run(`await page.locator('#w').fill('{{password}}'); try { await expect(page.locator('#w')).toHaveValue('x', { timeout: 50 }); } catch (e) { return String(e.message).split('').reverse().join(''); } return 'passed';`);
check('a failed check\'s message reaches the script without a secret {{variable}} value', !p2.includes('321terces') && !p2.includes('secret123'), p2.split('\n').slice(0, 3).join(' | '));
const p2b = await run(`try { await expect(page.locator('#w')).toHaveValue(/^s/, { timeout: 50 }); return 'passed'; } catch (e) { return String(e.message); }`);
check('…and a field that holds a secret {{variable}} is compared for equality only (no pattern oracle)', /compared only for equality/.test(p2b), p2b.split('\n').slice(0, 3).join(' | '));
// 7. a value attribute selector is no way to read a hidden or password value
const p7 = await run(`return [await page.locator('input[type=hidden][value^="tok"]').count(), await page.locator('input[value^="hunter"]').count()];`);
check('a value attribute selector is refused in a script (it would tell a hidden or password value)', fails(p7) && /value attribute/.test(p7), p7.split('\n').slice(0, 2).join(' | '));
// 8. a script goes to web addresses only, and its sandbox downloads nothing
// (a session without allowed origins, the default: the scheme rule must hold on its own)
const free = await connect({ prefix: 'fq-safety2-' });
await free.call('open', { url: `${base}/` });
const p8 = await free.call('act', { script: `await page.goto('file:///C:/Windows/win.ini'); return await page.locator('body').innerText();` });
check('a script cannot go to a file: address', fails(p8) && /http/.test(p8), p8.split('\n').slice(0, 2).join(' | '));
hits = 0;
const p8b = await free.call('act', { script: `await page.goto('data:text/html,<script>fetch("${base}/hit")</script>'); return 1;` });
check('…nor a data: address', fails(p8b) && hits === 0, `${p8b.split('\n')[0]} hits=${hits}`);
await free.close();
// 9. a negation with the m flag and a checkbox check on a text field do not pass by accident
check('not.toHaveValue(/foo/m) fails on a field whose first line is foo', fails(await run(`await expect(page.locator('#lines2')).not.toHaveValue(/foo/m, { timeout: 100 });`)));
check('toBeChecked on a text field fails (it is not a checkbox), whatever the field says', fails(await run(`await expect(page.locator('#w')).not.toBeChecked({ timeout: 100 });`)));
check('toHaveText(/^Main$/) is the whole text, not one line of it', fails(await run(`await expect(page.locator('main')).toHaveText(/^Real$/, { timeout: 100 });`)));
// 10. a malformed operation does not block the run
const p10 = await run(`const bad = []; for (let i = 0; i < 80; i++) { try { await window.__fqCall?.('read', { what: 'count', chain: [null] }); } catch { bad.push(i); } } return await page.locator('h1, main').count();`);
check('malformed operations do not block the run (later operations still run)', /^PASSED script/.test(p10), p10.split('\n').slice(0, 2).join(' | '));
// 13. a ref the page wrote itself is not trusted
hits = 0;
await run(`await page.locator('#real').click();`);
await new Promise((r) => setTimeout(r, 300));
check('a data-fq attribute the page wrote itself does not redirect a script\'s click', hits === 1 && lastHit === 'real', `hits ${hits} last ${lastHit}`);

// 11. a delayed duplicate of an earlier resume command does not resume a later checkpoint
await run(`await qa.checkpoint('one'); await qa.checkpoint('two'); const v = await qa.checkpoint('three'); return v;`);
const live = /R-\d+/.exec(await s.call('evidence', { view: 'run' }))?.[0];
await s.call('act', { run: { op: 'resume', id: live, command: 'c-1', value: 'first' } });
await s.call('act', { run: { op: 'resume', id: live, command: 'c-2', value: 'second' } });
const dup = await s.call('act', { run: { op: 'resume', id: live, command: 'c-1', value: 'first' } });
check('a delayed duplicate of an earlier resume command runs nothing', !/returned: "first"/.test(dup), dup.split('\n')[0]);

// 4. an exported spec never runs code hidden in a /regex/ (steps and scripts)
await s.call('open', { url: `${base}/form`, fresh: true });
const inj = await s.call('act', { steps: [{ do: 'expect_url', value: '/form|x/,(globalThis.__pwned = 1),/x/' }] });
check('…(the step that carries code in its /regex/ passed, so it is recorded)', /^PASSED/.test(inj), inj.split('\n')[0]);
await run(`await expect(page.getByText(/Real/)).toBeVisible();`);
await s.call('flow', { action: 'save', name: 'inject' });
const ex = await s.call('flow', { action: 'export', name: 'inject' });
const spec = /(\S+\.spec\.ts)/.exec(ex)?.[1];
let code = '';
try { code = readFileSync(spec, 'utf8'); } catch { code = ''; }
// the regex reaches the spec only as a string (new RegExp("…", "")), never as a literal the source could close early
const literal = code.split('\n').filter((l) => l.includes('globalThis.__pwned') && !/new RegExp\("[^"]*globalThis\.__pwned[^"]*"/.test(l));
check('an exported spec writes a /regex/ as data, never as code that runs', code !== '' && code.includes('globalThis.__pwned') && literal.length === 0, literal.join(' | ') || spec || ex.split('\n')[0]);

// 5. a lane with an operation that never settles can still be closed and opened fresh (the paused run of the test above
// is cancelled first: an open never drops a paused run)
await s.call('act', { run: { op: 'cancel', id: live } });
await s.call('open', { url: `${base}/frozen`, fresh: true });
const ac = new AbortController();
const stuck = s.c.callTool({ name: 'act', arguments: { script: `await page.locator('#f').click(); return 1;` } }, { signal: ac.signal }).catch(() => 'cancelled');
await new Promise((r) => setTimeout(r, 1500));
ac.abort(); await stuck;
const t0 = Date.now();
const reopen = await s.call('open', { url: `${base}/`, fresh: true });
check('open {fresh} after a stuck operation answers without waiting for it', /title: Home/.test(reopen) && Date.now() - t0 < 15_000, `${reopen.split('\n')[0]} (${Date.now() - t0}ms)`);

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
