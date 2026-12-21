// The findings of the independent review of the 1.2.0 candidate (FQA-199, FQA-196, FQA-198), each as a case that must
// hold: a secret field is compared only for equality with one {{variable}} (no pattern, no oracle), detected fail-closed;
// no message that crosses into a script carries a secret; an exported spec never runs code hidden in a /regex/; a lane
// with an operation that never settles can still be closed and opened fresh; a script reads no secret through a value
// attribute selector; a script goes to web addresses only and its sandbox downloads nothing; negated and checkbox
// checks do not pass by accident; a malformed operation does not block a run; a repeated older resume command runs
// nothing; a ref attribute the page wrote itself is never trusted.
import http from 'node:http';
import net from 'node:net';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

let hits = 0; let lastHit = ''; const out = [];
const page = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/out') { out.push(u.search.slice(1)); res.writeHead(200); return res.end('ok'); }
  if (u.pathname === '/hit') { hits++; lastHit = u.searchParams.get('n') ?? ''; res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/form') return res.end(page('Form', `<label>Secret <input type="password" value="hunter2-secret"></label> <input type="hidden" name="tok" value="tok-777-secret"> <a href="#mail">mail user@value</a>
    <label>Note <textarea id="note">foo\nbar</textarea></label> <textarea id="lines2">foo\nbar</textarea> <label>Word <input id="w" value="unchecked please"></label>
    <input type="submit" value="Save order"> <button data-fq="e900" onclick="fetch('/hit?n=decoy')">Decoy</button> <button id="real" data-fq="e900" onclick="fetch('/hit?n=real')">Real</button>`));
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
// …however the attribute is written: a comment or an escape in its name, XPath's long form, every attribute at once
const guesses = {
  'a comment': (g) => `input[/**/value^="${g}"]`, 'a comment that opens in a string': (g) => `input:not([title="/*"])[/**/value^="${g}"]`,
  'an escape': (g) => `input[\\76 alue^="${g}"]`, 'an escape of another letter': (g) => `input[va\\6c ue^="${g}"]`, 'capitals': (g) => `input[VALUE^="${g}"]`,
  'a namespace': (g) => `input[*|value^="${g}"]`, 'a field inside another match': (g) => `main:has(input[/**/value^="${g}"])`,
  'XPath': (g) => `xpath=//input[starts-with(@value,"${g}")]`, 'XPath, spaced': (g) => `xpath=//input[starts-with(@ value,"${g}")]`,
  'XPath, long form': (g) => `xpath=//input[starts-with(attribute::value,"${g}")]`, 'XPath, any attribute': (g) => `xpath=//input[@*[starts-with(.,"${g}")]]`,
  'XPath, any attribute, long form': (g) => `xpath=//input[attribute::node()[starts-with(.,"${g}")]]`, 'a quote before it': (g) => `text=it's >> xpath=//input[starts-with(attribute::value,"${g}")]`,
};
// the driver's own words for an attribute and for a field's text, which hold a pattern too
guesses['by its test id'] = (g) => `internal:testid=[value=/^${g}/]`;
guesses['a template of the tree'] = (g) => `aria-template=${JSON.stringify({ kind: 'role', role: 'textbox', name: 'Secret', children: [{ kind: 'text', text: { raw: `/^${g}/`, normalized: 'x' } }] })}`;
const told = [];
for (const [how, sel] of Object.entries(guesses)) {
  const r = await run(`return await page.locator(${JSON.stringify(sel('tok'))}).count();`);
  if (!fails(r) || !/value attribute/.test(r)) told.push(`${how}: ${r.split('\n').slice(0, 2).join(' | ')}`);
}
check('…however the attribute is written', told.length === 0, told.join('\n     '));
// a step's own selector: a guess at a part of the value reads the same whether it is right or wrong
const count = async (sel, n = 1) => (await s.call('act', { steps: [{ do: 'expect_count', target: sel, value: String(n), timeout: 0 }] })).split('\n').filter((l) => /expect_count/.test(l)).map((l) => l.replace(/^\s*[✓✗]?\s*expect_count .*? — /, '').replace(/\(\d+ms\)/, '')).join(' ');
const differ = [];
// (the last three are the driver's own words for a selector, which a step takes too)
const inSteps = { ...guesses, 'not': (g) => `input:not([value^="${g}"])`, 'a list of selectors': (g) => `:is(h6, input[value*='${g}' i])`, 'no quotes': (g) => `input[ value ^= ${g} ]`,
  'by attribute': (g) => `internal:attr=[value="${g}"i]`, 'inside has': (g) => `main >> internal:has=${JSON.stringify(`internal:attr=[value="${g}"i]`)}`, 'XPath after css=': (g) => `css=//input[starts-with(@value,"${g}")]`, 'XPath by its name after css=': (g) => `css=xpath=//input[starts-with(@value,"${g}")]`, 'XPath, the light one': (g) => `css=xpath:light=//input[starts-with(@value,"${g}")]`,
  'XPath, captured': (g) => `css=*xpath=//input[starts-with(@value,"${g}")] >> css=:scope`, 'XPath in capitals': (g) => `xpath=//input[starts-with(@VALUE,"${g}")]`, 
  'XPath inside has': (g) => `css=main >> internal:has=${JSON.stringify(`//input[starts-with(@value,'${g}')]`)}`, 'letters by their code inside has': (g) => `css=main >> internal:has="css=input[\\u0076alue^='${g}']"`,
  'by attribute, a pattern': (g) => `css=main >> internal:attr=[value=/^${g}/]`, 'by attribute, chained': (g) => `css=main >> internal:attr=[value="${g}"i]`, 'has, chained': (g) => `css=main >> internal:has=${JSON.stringify(`internal:attr=[value="${g}"i]`)}`, 'a string that looks like a test': (g) => `input:not([title="[value^='"]):not([title="/*"])[value^="${g}"]:not([title="']"])`, 'comments around a test': (g) => `[/**/lang], input[value^="${g}"], [/**/value^="qq"]`,
  'css inside has': (g) => `main >> internal:has=${JSON.stringify(`css=input[value^="${g}"]`)}` };
for (const [how, sel] of Object.entries(inSteps)) {
  if (how === 'a quote before it') continue; // no part of this page has that text
  for (const right of ['tok-7', 'hunter']) { // (the hidden field's name is "tok": any attribute may match that)
    const css = (g) => (/^(css=|xpath=|internal:)/.test(sel(g)) ? sel(g) : `css=${sel(g)}`);
    const [yes, no] = [(await count(css(right), 7)).replaceAll(right, '…'), (await count(css('zzz'), 7)).replaceAll('zzz', '…')];
    if (yes !== no) differ.push(`${how} (${right}): "${yes}" or "${no}"`);
  }
}
check('a step that counts by a part of a value tells nothing of a hidden or password field', differ.length === 0, differ.join('\n     '));
const seen = await s.call('act', { keep_going: true, steps: [{ do: 'expect_visible', target: 'css=main:has(input[value^="tok"])', timeout: 0 }, { do: 'expect_visible', target: 'css=main:has(input[value^="zzz"])', timeout: 0 }] });
check('…nor one that looks for what holds it', (seen.match(/^\s*✓ expect_visible/gm) ?? []).length === 0, seen.split('\n').slice(0, 4).join(' | '));
const looks = async (g) => [/e\d+ textbox/.test(await s.call('snapshot', { root: `main:has(input[value^="${g}"])` })), /\[image\]/.test(await s.call('screenshot', { target: `css=main:has(input[value^="${g}"])` }).catch(() => ''))];
const [right, wrong] = [await looks('tok'), await looks('zzz')];
check('…nor a snapshot or a screenshot of it', String(right) === String(wrong), `${right} / ${wrong}`);
const fine = await s.call('act', { steps: [{ do: 'expect_count', target: 'css=input[value^="Save"]', value: '1' }, { do: 'expect_visible', target: 'css=main:has(input[value$="order"])' }, { do: 'expect_count', target: 'xpath=//input[contains(@value,"Save")]', value: '1' }, { do: 'expect_count', target: 'css=input[type=hidden][value="tok-777-secret"]', value: '1' }] });
const open = async (g) => (await s.call('snapshot', { root: `main:has(input[value^="${g}"` })).replaceAll(g, '…');
check('…nor one whose brackets the browser would close itself', (await open('tok-7')) === (await open('zzz')), await open('tok-7'));
const there = await s.call('act', { keep_going: true, steps: [['xpath=//input[@type="hidden"][@value]', 1], ['xpath=//input[@type="hidden"][@value!=""]', 1], ['xpath=//input[@type="hidden"][not(@value)]', 0], ['xpath=//input[@type="hidden"][@value="tok-777-secret"]', 1], ['xpath=//a[text()="mail user@value"]', 1], ['xpath=//a[contains(., "attribute::value")]', 0]].map(([target, n]) => ({ do: 'expect_count', target, value: String(n) })) });
check('…that a hidden field has a value is still told, and a text that only names one is a text', /^PASSED 6\/6/.test(there), there.split('\n').slice(0, 8).join(' | '));
const file = path.join(s.dir, 'flows', 'guess.json'); mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ name: 'guess', schema: 2, created: '2026-12-22T00:00:00.000Z', steps: [{ do: 'goto', value: `${base}/form` }, { do: 'expect_count', target: '{{sel}}', value: '1', timeout: 300 }] }));
const replay = async (g) => /1\/1 flows passed/.test(await s.call('flow', { action: 'run', name: 'guess', vars: { sel: `css=input[value^="${g}"]` } }));
check('…a replay that takes its selector from a variable tells nothing either', (await replay('tok-7')) === (await replay('zzz')));
check('…while a button is still found by a part of its value, and a hidden field by the whole of it', /^PASSED 4\/4/.test(fine), fine.split('\n').slice(0, 6).join(' | '));
// 14. the sandbox has no way out: also by what a page may ask for without a script's request (a link's ping, a prefetch, a rule)
const dials = []; const tcp = net.createServer((c) => { dials.push(1); c.on('error', () => {}); c.destroy(); });
await new Promise((r) => tcp.listen(0, '127.0.0.1', r));
const way = await run(`
  const to = (n) => '${base}/out?' + n; const add = (tag, o) => { const e = Object.assign(document.createElement(tag), o); document.body.append(e); return e; };
  add('a', { href: '#x', ping: to('ping'), textContent: 'x' }).click();
  add('link', { rel: 'prefetch', href: to('prefetch') }); add('link', { rel: 'preload', as: 'image', href: to('preload') }); add('link', { rel: 'modulepreload', href: to('modulepreload') });
  add('link', { rel: 'preconnect', href: 'http://127.0.0.1:${tcp.address().port}/' });
  add('script', { type: 'speculationrules', textContent: JSON.stringify({ prefetch: [{ source: 'list', urls: [to('spec')], eagerness: 'immediate' }], prerender: [{ source: 'list', urls: [to('prerender')], eagerness: 'immediate' }] }) });
  add('img', { src: to('img') }); add('iframe', { src: to('iframe') }); add('object', { data: to('object') }); add('video', { src: to('video'), poster: to('poster') });
  add('style', { textContent: '@import "' + to('import') + '"; body { background: url(' + to('css') + ') }' });
  add('form', { action: to('form'), method: 'post', target: '_blank' }).submit(); add('a', { href: to('blank'), target: '_blank' }).click();
  try { await import(to('dynamic')); } catch {}
  await new Promise((r) => setTimeout(r, 1500));
  return 'done';`);
await run(`const a = document.createElement('a'); a.href = '${base}/out?download'; a.download = 'x'; document.body.append(a); a.click(); await new Promise((r) => setTimeout(r, 500));`); // (this one ends its script)
check('the sandbox of a script reaches no address, in whatever way it asks', /done/.test(way) && out.length === 0 && dials.length === 0, `${out.join(', ')} · ${dials.length} connections · ${way.split('\n')[0]}`);
tcp.close();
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
