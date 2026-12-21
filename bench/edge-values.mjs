// Names and values at the edges, each found by the review of 1.4.4 as a case that went wrong without a word: a flow
// named in another alphabet, two names that give one file, a secret that is an ordinary word, short, or written in an
// address, a wait of 0 (which the driver reads as "no limit"), an address without its host, and a password field that
// only its type tells.
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, suite } from './lib.mjs';
// the build under test (lib.mjs starts the same one)
const { Redactor } = await import(new URL('privacy/redact.js', pathToFileURL(path.resolve(process.env.FASTQA_TEST_DIST ?? 'dist/index.js'))).href);

const doc = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const esc = (v) => String(v).replace(/[&<>"{}]/g, (c) => `&#${c.charCodeAt(0)};`);
let posted = []; const asked = [];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const html = (b, code = 200) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); res.end(b); };
  if (u.pathname === '/in') {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => { const p = new URLSearchParams(body).get('p'); posted.push(p); html(p === 'password' ? doc('Home', '<h1>Welcome</h1>') : doc('Login', `<h1>Wrong password</h1><p>got ${esc(p)}</p>`)); });
    return;
  }
  if (u.pathname === '/login') return html(doc('Login', '<h1>Sign in</h1><form method="post" action="/in"><label>User <input name="u"></label><label>Password <input type="password" name="p"></label><button>Log in</button></form>'));
  if (u.pathname === '/get') return html(doc('Search', '<h1>Search</h1><form action="/res" method="get"><label>Key <input type="password" name="pp"></label><button>Go</button></form>'));
  if (u.pathname === '/res') asked.push(req.url);
  if (u.pathname === '/res') return html(doc('Result', '<h1>Result</h1>'));
  if (u.pathname === '/echo') return html(doc('Echo', '<h1>Card</h1><label>PIN <input id="p" type="password"></label><label>Access code <input id="a" type="password"></label><button onclick="document.getElementById(\'o\').textContent=\'You typed \'+document.getElementById(\'p\').value+\', order 48210, room 4821b, access \'+document.getElementById(\'a\').value">Check</button><p id="o"></p>'));
  if (u.pathname === '/off') return html(doc('Off', '<h1>Off</h1><button disabled>Save</button><button onclick="this.textContent=\'done\'">Go</button>'));
  html(doc(u.pathname.slice(1) || 'Home', `<h1>${u.pathname.slice(1) || 'Home'}</h1><p>page ${u.pathname}</p>`));
});
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const all = suite('edge-values');
// the parts share nothing but this page server: they run side by side, and each prints its checks together, in order
const parts = [];
const part = (run) => {
  const kept = [];
  const check = (...a) => { kept.push(['check', a]); };
  const has = (...a) => { kept.push(['has', a]); };
  const lacks = (...a) => { kept.push(['lacks', a]); };
  parts.push({ kept, ended: run({ check, has, lacks }).catch((e) => { check('this part ran to its end', false, String(e?.stack ?? e).slice(0, 600)); }) });
};
const flowsOf = (s) => { const d = path.join(s.dir, 'flows'); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).sort() : []; };
/** the answer of a call, or "no answer" after ms: a call that never ends must fail the check, not the suite */
const inTime = (p, ms) => Promise.race([p.then(String), new Promise((r) => setTimeout(() => r(`no answer in ${ms} ms`), ms).unref?.())]);

// 1. the names of flows
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-names-' });
  const record = async (where, name) => {
    await s.call('open', { url: `${base}/${where}` });
    await s.call('act', { steps: [{ do: 'expect_text', value: `page /${where}` }] });
    return s.call('flow', { action: 'save', name });
  };
  await record('entry', 'Вход'); await record('payment', 'Оплата');
  check('two flows named in Cyrillic are two files', flowsOf(s).length === 2, flowsOf(s).join(', '));
  has('…and each name shows its own steps', await s.call('flow', { action: 'show', name: 'Вход' }), '/entry"');
  const ran = await s.call('flow', { action: 'run', name: 'Вход' });
  check('…and runs its own', /1\/1 flows passed/.test(ran) && /\/entry"/.test(await s.call('flow', { action: 'show', name: 'Вход' })), ran);
  has('…and the list tells them apart', await s.call('flow', { action: 'list' }), 'Вход', 'Оплата');
  await record('cafe', 'Café 東京 €5');
  has('a name with accents, other scripts and signs is found again', await s.call('flow', { action: 'show', name: 'Café 東京 €5' }), '/cafe"');
  has('…also when its accent is written as a sign of its own', await s.call('flow', { action: 'show', name: 'Café 東京 €5'.normalize('NFD') }), '/cafe"');

  // names that give one file: never one over the other
  await record('one', 'Pay now');
  const second = await record('two', 'Pay: now');
  has('a second flow whose name gives the same file is not saved, and says of which flow the file is', second, 'Not saved', '"Pay now"');
  has('…the first one is still there', await s.call('flow', { action: 'show', name: 'Pay now' }), '/one"');
  const other = await inTime(s.call('flow', { action: 'run', name: 'Pay: now' }), 30_000);
  check('…and the other name does not run it', !/1\/1 flows passed/.test(other) && other.includes('"Pay now"'), other);
  has('…while the name of the file still does', await s.call('flow', { action: 'run', name: 'Pay-now' }), '1/1 flows passed');
  const long = 'x'.repeat(90);
  await record('one', `${long} a`);
  has('names alike in their first 80 characters are told apart too', await record('two', `${long} b`), 'Not saved');
  await record('three', 'Pay now');
  has('a flow saved again under its own name is replaced, as before', await s.call('flow', { action: 'show', name: 'Pay now' }), '/three"');
  has('…under the same letters in another case it is not, where one file is both', await record('four', 'pay NOW'), process.platform === 'linux' ? 'Saved' : 'Not saved');
  has('…and stays as it was', await s.call('flow', { action: 'show', name: 'Pay now' }), '/three"');
  await s.close();
});
// a flow that 1.4.4 saved under a name of dashes, saved again
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-again-' });
  const dir = path.join(s.dir, 'flows'); mkdirSync(dir, { recursive: true });
  const old = (name, where) => JSON.stringify({ name, schema: 2, created: '2026-12-01T00:00:00.000Z', steps: [{ do: 'goto', value: `${base}/${where}` }, { do: 'expect_text', value: 'page /elsewhere' }] });
  writeFileSync(path.join(dir, 'Caf-.json'), old('Café', 'old')); writeFileSync(path.join(dir, '-.json'), old('Вход', 'old'));
  await s.call('open', { url: `${base}/new` }); await s.call('act', { steps: [{ do: 'expect_text', value: 'page /new' }] });
  await s.call('flow', { action: 'save', name: 'Café' });
  check('a flow of 1.4.4 saved again is one flow, not two', flowsOf(s).join() === '-.json,Café.json', flowsOf(s).join());
  has('…and it is the new one', await s.call('flow', { action: 'run', name: 'Café' }), '1/1 flows passed');
  await s.call('open', { url: `${base}/new`, lane: 'b' }); await s.call('act', { lane: 'b', steps: [{ do: 'expect_text', value: 'page /new' }] });
  has('a named lane does not replace one of 1.4.4 either', await s.call('flow', { action: 'save', name: 'Вход', lane: 'b' }), 'Not saved');
  check('…which stays', readFileSync(path.join(dir, '-.json'), 'utf8').includes('/old'));

  // files of 1.4.4 and earlier, and files a person renamed
  const put = (file, name, where) => writeFileSync(path.join(s.dir, 'flows', file), JSON.stringify({ name, created: '2026-12-01T00:00:00.000Z', schema: 2, steps: [{ do: 'goto', value: `${base}/${where}` }, { do: 'expect_text', value: `page /${where}` }] }));
  mkdirSync(path.join(s.dir, 'flows'), { recursive: true });
  put('-.json', 'Заказ', 'old');
  has('a flow an earlier version saved as "-.json" is found by its name', await s.call('flow', { action: 'show', name: 'Заказ' }), '/old"');
  const gone = await inTime(s.call('flow', { action: 'show', name: 'Возврат' }), 30_000);
  check('…and by no other name', !gone.includes('/old"'), gone);
  put('nightly.json', 'Pay now', 'copy');
  has('a file a person copied to a new name runs by that name', await s.call('flow', { action: 'run', name: 'nightly' }), '1/1 flows passed');
  await s.close();
});

// 2. a secret that is an ordinary word: the flow file keeps its placeholders, its selectors and its code
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-word-', env: { FASTQA_VAR_password: 'password' } });
  posted = [];
  await s.call('open', { url: `${base}/login` });
  has('control: the login passes live', await s.call('act', { steps: [{ do: 'fill', target: 'User', value: 'jo' }, { do: 'fill', target: 'css=input[type=password]', value: '{{password}}' }, { do: 'click', target: 'Log in' }, { do: 'expect_text', value: 'Welcome' }] }), 'PASSED 4/4');
  await s.call('flow', { action: 'save', name: 'login' });
  const file = readFileSync(path.join(s.dir, 'flows', 'login.json'), 'utf8');
  check('the saved flow holds the placeholder once, not inside itself', file.includes('"{{password}}"') && !file.includes('{{{{'), file.slice(0, 900));
  check('…and its selector as it was given', file.includes('input[type=password]'), file.slice(0, 900));
  has('…and the replay logs in', await s.call('flow', { action: 'run', name: 'login' }), '1/1 flows passed');
  check('…with the password itself', posted.length === 2 && posted.every((p) => p === 'password'), JSON.stringify(posted));
  await s.call('flow', { action: 'export', name: 'login' });
  const out = readFileSync(path.join(s.dir, 'tests', 'login.spec.ts'), 'utf8');
  check('the exported spec reads the variable by its name', /process\.env\.FASTQA_VAR_password\b/.test(out) && !/FASTQA_VAR_\{/.test(out) && !out.includes('{{'), out.split('\n').filter((l) => /VAR_|\{\{/.test(l)).join('\n'));
  await s.close();
});
part(async ({ check, has, lacks }) => {
  // a secret that is a part of its own variable's name, and one that is a word of the exported helper's code
  const s = await connect({ prefix: 'fq-edge-part-', env: { FASTQA_VAR_password: 'timeout', FASTQA_VAR_secret_hunter2: 'hunter2' } });
  await s.call('open', { url: `${base}/login` });
  await s.call('act', { steps: [{ do: 'fill', target: 'User', value: '{{secret_hunter2}}' }, { do: 'fill', target: 'Password', value: '{{password}}' }, { do: 'swipe', target: 'Sign in', value: 'up 20' }] });
  await s.call('flow', { action: 'save', name: 'part' });
  await s.call('flow', { action: 'export', name: 'part' });
  const out = readFileSync(path.join(s.dir, 'tests', 'part.spec.ts'), 'utf8');
  check('a value that is part of its variable\'s name leaves the name whole', /process\.env\.FASTQA_VAR_secret_hunter2\b/.test(out), out.split('\n').filter((l) => /VAR_/.test(l)).join('\n'));
  check('…and one that is a word of the helper\'s code leaves the code whole', /process\.env\.FASTQA_VAR_password\b/.test(out) && !/\{\{password\}\}/.test(out), out.split('\n').filter((l) => /\{\{/.test(l)).slice(0, 4).join('\n'));
  await s.close();
});

// 3. a secret in an address, and a short one
part(async ({ check, has, lacks }) => {
  const secret = 'S3cr!t #9 zz&ü';
  const s = await connect({ prefix: 'fq-edge-url-', env: { FASTQA_VAR_password: secret } });
  await s.call('open', { url: `${base}/get` });
  const out = await s.call('act', { steps: [{ do: 'fill', target: 'Key', value: '{{password}}' }, { do: 'click', target: 'Go' }] });
  const forms = [secret, encodeURIComponent(secret), new URLSearchParams({ a: secret }).toString().slice(2)];
  const shows = (t) => [...forms, ...forms.map((f) => f.toLowerCase())].filter((f) => t.includes(f) || t.toLowerCase().includes(f.toLowerCase()));
  check('control: the form put the secret into the address', /\/res\?pp=/.test(out), out);
  check('a secret written into an address by a form is masked in the result', shows(out).length === 0, shows(out).join(' | '));
  await s.call('flow', { action: 'start' });
  await s.call('flow', { action: 'save', name: 'at' });
  const file = readFileSync(path.join(s.dir, 'flows', 'at.json'), 'utf8');
  check('…and in a flow recorded from there', shows(file).length === 0, file);
  await s.close();
});
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-short-', env: { FASTQA_VAR_pin: '4821', FASTQA_VAR_code: 'blue-harbour-77', FASTQA_VAR_password: 'admin' } });
  await s.call('open', { url: `${base}/echo` });
  const out = await s.call('act', { steps: [{ do: 'fill', target: 'PIN', value: '{{pin}}' }, { do: 'fill', target: 'Access code', value: '{{code}}' }, { do: 'click', target: 'Check' }, { do: 'expect_text', value: 'You typed' }] });
  check('a secret of 4 characters is masked where it stands alone', !/\b4821\b/.test(out), out);
  has('…and nowhere inside a longer number or word', out, 'order 48210', 'room 4821b');
  check('control: the page shows what was typed into the second field', /room 4821b, access \S/.test(out), out);
  // the field's label and the variable's name say nothing of a password: its type does (a value of it is never shown)
  lacks('a password field with a neutral label and variable is masked by its type', out, 'blue-harbour-77');
  await s.close();
});

// a secret of letters and digits with a sign at its end: its first part alone reads like a clipped copy of it
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-sign-', env: { FASTQA_VAR_password: 'Summer2026!', FASTQA_VAR_pin: '4#82' } });
  for (const [key, value, form] of [['password', 'Summer2026!', '%21'], ['pin', '4#82', '4%2382']]) {
    await s.call('flow', { action: 'start' }); await s.call('open', { url: `${base}/get`, fresh: true });
    const out = await s.call('act', { steps: [{ do: 'fill', target: 'Key', value: `{{${key}}}` }, { do: 'click', target: 'Go' }] });
    check(`the ${key} in an address is masked whole`, out.includes(`/res?pp={{${key}}}`) && !out.includes(form), out);
    await s.call('open', { url: `${base}/get`, fresh: true });
    await s.call('act', { steps: [{ do: 'fill', target: 'Key', value: `{{${key}}}` }, { do: 'click', target: 'Go' }] });
    const at = (await s.call('snapshot')) && asked.at(-1); // what the form itself asked for
    await s.call('flow', { action: 'start' }); await s.call('flow', { action: 'save', name: `at-${key}` });
    const file = readFileSync(path.join(s.dir, 'flows', `at-${key}.json`), 'utf8');
    check('…and in a flow that starts there', file.includes(`/res?pp={{${key}}}"`), file);
    if (key === 'password') { await s.call('flow', { action: 'run', name: 'at-password' }); check('…whose replay asks for the same address', decodeURIComponent(asked.at(-1)) === decodeURIComponent(at), `${asked.at(-1)} for ${at}`); }
  }
  await s.close();
  const r = new Redactor(); r.addSecret('P+ss w0rd!', 'password');
  for (const t of ['/find/P+ss%20w0rd!', '/find/P%2Bss%20w0rd%21', 'q=P%2Bss+w0rd%21', 'P+ss w0rd!']) check(`a plus in a secret: ${t}`, r.text(t).endsWith('{{password}}'), r.text(t));
  const w = new Redactor(); w.addSecret('password', 'password');
  for (const t of ['xpath=//input[@type="password"]', 'css=input.password', '.password', 'css=form .password > input', '#password']) check(`a selector keeps its words: ${t}`, w.knownInTarget(t) === t, w.knownInTarget(t));
  check('…and a text that is the secret does not', w.knownInTarget('password') === '{{password}}' && w.knownInTarget('text=password') === 'text={{password}}', w.knownInTarget('text=password'));
});

// 4. a wait of 0: the driver's word for "no limit"
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-wait-' });
  await s.call('open', { url: `${base}/off` });
  const t0 = Date.now();
  const out = await inTime(s.call('act', { steps: [{ do: 'click', target: 'Save', timeout: 0 }] }), 20_000);
  check('a click that waits "0" on a disabled button ends', /✗ click "Save"/.test(out), `${Date.now() - t0} ms: ${out}`);
  if (/no answer/.test(out)) s.transport.close().catch(() => {});
  else {
    has('…and its lane goes on', await inTime(s.call('snapshot'), 10_000), 'button "Save"');
    has('…a negative wait ends too', await inTime(s.call('act', { steps: [{ do: 'click', target: 'Save', timeout: -5 }] }), 20_000), '✗ click "Save"');
    has('…a click that can be made is made', await s.call('act', { steps: [{ do: 'click', target: 'Go', timeout: 0 }] }), 'PASSED 1/1');
    const t1 = Date.now();
    has('…and a check with a wait of 0 still looks once, at once', await s.call('act', { steps: [{ do: 'expect_url', value: '/nowhere/', timeout: 0 }] }), '✗ expect_url');
    check('…without waiting the default time', Date.now() - t1 < 3000, `${Date.now() - t1} ms`);
    await s.close();
  }
});
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-wait2-', env: { FASTQA_TIMEOUT_MS: '0' } });
  await s.call('open', { url: `${base}/off` });
  const out = await inTime(s.call('act', { steps: [{ do: 'click', target: 'Save' }] }), 20_000);
  check('FASTQA_TIMEOUT_MS=0 is no endless wait either', /✗ click "Save"/.test(out), out);
  if (/no answer/.test(out)) s.transport.close().catch(() => {}); else await s.close();
});

// 5. an address without its host
part(async ({ check, has, lacks }) => {
  const s = await connect({ prefix: 'fq-edge-goto-', env: { FASTQA_VAR_city: 'Oslo', FASTQA_VAR_where: '/north/1' } });
  await s.call('open', { url: `${base}/orders/7?tab=2` });
  has('goto "/path" goes to that path of the site', await s.call('act', { steps: [{ do: 'goto', value: '/account' }, { do: 'expect_text', value: 'page /account' }] }), 'PASSED 2/2');
  await s.call('act', { steps: [{ do: 'goto', value: '/orders/7' }] });
  has('goto "?query" stays on the page\'s path', await s.call('act', { steps: [{ do: 'goto', value: '?tab=3' }, { do: 'expect_url', value: '/orders/7?tab=3' }] }), 'PASSED 2/2');
  has('open "/path" does the same', await s.call('open', { url: '/account' }), `url: ${base}/account`);
  await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'goto', value: '/account' }, { do: 'expect_text', value: 'page /account' }] });
  await s.call('flow', { action: 'save', name: 'rel' });
  has('…and a flow that recorded one replays it', await s.call('flow', { action: 'run', name: 'rel' }), '1/1 flows passed');
  await s.call('open', { url: '/orders/7' });
  await s.call('act', { steps: [{ do: 'expect_text', value: 'page /orders/7' }] });
  await s.call('flow', { action: 'save', name: 'opened' });
  has('…also one that starts with an open of "/path"', await s.call('flow', { action: 'run', name: 'opened' }), '1/1 flows passed');
  const bare = await s.call('act', { steps: [{ do: 'goto', value: 'orders.example/7' }] });
  check('an address without its scheme is no path of this site: refused, and says how to write it', /start it with https/.test(bare), bare);
  const port = srv.address().port;
  has('…but this computer\'s own is opened, as before', await s.call('open', { url: `127.0.0.1:${port}/local` }), `url: ${base}/local`);
  mkdirSync(path.join(s.dir, 'flows'), { recursive: true });
  writeFileSync(path.join(s.dir, 'flows', 'before.json'), JSON.stringify({ name: 'before', schema: 2, created: '2026-12-01T00:00:00.000Z', steps: [{ do: 'goto', value: `127.0.0.1:${port}/local` }, { do: 'expect_text', value: 'page /local' }] }));
  has('…also by a flow saved before', await s.call('flow', { action: 'run', name: 'before' }), '1/1 flows passed');
  await s.call('open', { url: `${base}/shop/list` }); await s.call('flow', { action: 'start' });
  await s.call('act', { steps: [{ do: 'goto', value: '?x={{city}}' }, { do: 'goto', value: `//127.0.0.1:${port}/{{city}}` }, { do: 'goto', value: './{{city}}/map' }, { do: 'goto', value: '{{where}}' }] });
  await s.call('flow', { action: 'save', name: 'named' });
  const to = JSON.parse(readFileSync(path.join(s.dir, 'flows', 'named.json'), 'utf8')).steps.filter((x) => x.do === 'goto').map((x) => x.value);
  check('a recorded address with a placeholder is a full one with its placeholder', to.slice(-4).join() === [`${base}/shop/list?x={{city}}`, `${base}/{{city}}`, `${base}/{{city}}/map`, `${base}{{where}}`].join(), to.join(' | '));
  await s.close();
  const fresh = await connect({ prefix: 'fq-edge-goto2-' });
  const none = await fresh.call('open', { url: '/account' });
  check('with no page open, "/path" is refused in plain words', /full address/.test(none) && !/Protocol error/.test(none), none);
  await fresh.close();
});

for (const p of parts) { await p.ended; for (const [how, a] of p.kept) all[how](...a); }
srv.close();
process.exit(all.done() ? 1 : 0);
