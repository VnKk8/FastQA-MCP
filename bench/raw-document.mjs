// A window that shows a raw document in place of a page (JSON, XML, plain text, a picture): the result says what it is,
// that nothing on it can be acted on and how to leave it; a step on it fails fast; and it is a lead only when an action
// on a page brought it there (a link to a data address, a form the browser sent itself) or when the address was a page
// earlier in the session (the browser kept the data answer of an address that serves both). The forms that must stay
// silent are here too: an address the agent went to itself, a link to a file by its name, a feed, a picture, a
// download, a page that only shows JSON-looking text. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('raw-document');

const html = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;
const items = { items: Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Invoice ${1000 + i}`, total: (i + 1) * 10, paid: i % 2 === 0 })) };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (type, body, headers = {}, status = 200) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
  switch (u.pathname) {
    case '/app': return send('text/html', html('Invoices', `<h1>Invoices</h1>
<a href="/api/items">Export data</a>
<a href="/api/report">Report</a>
<a href="/api/log">View log</a>
<a href="/feed.xml">Feed file</a>
<a href="/robots.txt">Robots</a>
<a href="/news">News feed</a>
<a href="/logo.png">Logo</a>
<a href="/api/download">Download data</a>
<a href="/shown">Shown as text</a>
<a href="/gone/">Old page</a>
<a href="/broken">Broken page</a>
<form method="post" action="/api/reject"><button>Send rejected</button></form>
<form method="post" action="/api/save"><label>Name <input name="name"></label><button>Save</button></form>
<form method="post" action="/api/echo"><label>Secret <input name="secret" type="password"></label><button>Send secret</button></form>`));
    case '/api/items': return send('application/json', JSON.stringify(items));
    case '/api/save': return send('application/json', JSON.stringify({ ok: true, id: 7 }));
    case '/api/echo': return send('application/json', JSON.stringify({ token: 'secret123', note: 'kept' }));
    case '/api/report': return send('application/xml', '<?xml version="1.0"?><report><row id="1">Alpha</row></report>');
    case '/api/log': return send('text/plain', 'line one\nline two');
    case '/gone/': return send('text/plain', 'Not Found', {}, 404);
    case '/broken': return send('text/plain', 'Internal Server Error', {}, 500);
    case '/api/reject': return send('application/json', JSON.stringify({ errors: ['name'] }), {}, 422);
    case '/api/empty': return send('application/json', '');
    case '/feed.xml': return send('application/xml', '<?xml version="1.0"?><rss><channel><title>News</title></channel></rss>');
    case '/robots.txt': return send('text/plain', 'User-agent: *\nDisallow:');
    case '/news': return send('application/rss+xml', '<?xml version="1.0"?><rss><channel><title>News</title></channel></rss>');
    case '/logo.png': return send('image/png', PNG);
    case '/api/download': return send('application/json', JSON.stringify(items), { 'content-disposition': 'attachment; filename="items.json"' });
    case '/shown': return send('text/html', html('Shown', '<h1>Answer</h1><pre>{"ok":true,"id":7}</pre>'));
    // one address, a page or data by the Accept header, and no Vary: the browser keeps the data answer for the address
    case '/dual':
      if (/json/.test(req.headers.accept || '') && !/html/.test(req.headers.accept || '')) return send('application/json', JSON.stringify({ component: 'Projects', props: { projects: [{ id: 1, name: 'Alpha' }] } }), { 'cache-control': 'max-age=600' });
      return send('text/html', html('Projects', `<h1>Projects</h1><a href="/other">Other</a><button type="button" onclick="fetch('/dual', {headers: {accept: 'application/json'}}).then(r => r.json()).then(d => say('loaded ' + d.props.projects.length))">Refresh</button>`));
    case '/other': return send('text/html', html('Other', '<h1>Other</h1><p>Another page</p>'));
    default: res.writeHead(404); res.end('no');
  }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const s = await connect();
const ms = (out) => Number(/(?:after|in) (\d+)ms/.exec(out)?.[1] ?? 1e9);
const DOC = 'document: raw JSON (application/json), shown by the browser as text: not a page of the application, nothing on it to act on (a back step returns to the page before it).';

// ---------------------------------------------------------------- an ordinary page says nothing of this
let out = await s.call('open', { url: `${base}/app` });
lacks('an ordinary page has no document line and no windows line', out, 'document:', 'windows:', 'RAW-DOCUMENT');

// ---------------------------------------------------------------- a link to a data address
out = await s.call('act', { steps: [{ do: 'click', target: 'Export data' }] });
has('a link that leaves for JSON: the result says what the window shows', out, '→ /api/items', DOC, 'It reads: {"items":[{"id":1,"name":"Invoice 1000"', '(2264 characters; a read step gives more)'.replace('2264', String(JSON.stringify(items).length)));
has('…and it is a lead of low severity, tied to the click', out, /F-\d+ LOW RAW-DOCUMENT click "Export data" left the application: the browser shows raw JSON at \/api\/items \(GET \/api\/items answered 200 application\/json\)/, 'Next: go back with a back step');
lacks('…what the document reads is not said twice in one result', out, '↳ text new on this page');
out = await s.call('snapshot');
has('a snapshot of it names the document', out, DOC);
lacks('…and does not read it out again', out, 'It reads:');
out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Invoice 1001' }, { do: 'click', target: 'Save' }] });
has('a check of its text passes, a control is not found', out, '✓ expect_text "Invoice 1001"', '✗ click "Save" — No visible element matches "Save"', DOC);
check('…and the step on a raw document does not wait five seconds', ms(out) < 3000, out.split('\n')[0]);
lacks('…a second result on it brings no second lead', out, 'new candidate finding');
out = await s.call('act', { steps: [{ do: 'click', target: 'Save', timeout: 2500 }] });
check('a timeout the step gives itself is kept on a raw document', ms(out) >= 2400 && ms(out) < 4500, out.split('\n')[0]);
out = await s.call('act', { steps: [{ do: 'back' }, { do: 'expect_visible', target: 'Export data' }] });
has('a back step returns to the page', out, 'PASSED 2/2', 'title: Invoices');
lacks('…which is a page again', out, 'document:', 'new candidate finding');

// ---------------------------------------------------------------- a form the browser sent itself
out = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ann' }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Invoices' }] });
const finding = /(F-\d+) MEDIUM RAW-DOCUMENT/.exec(out)?.[1];
has('a form whose answer is JSON: said, with what it reads', out, '→ /api/save', DOC + ' It reads: {"ok":true,"id":7}');
has('…a lead of medium severity that names the submission', out, /F-\d+ MEDIUM RAW-DOCUMENT click "Save" left the application: the browser shows raw JSON at \/api\/save \(POST \/api\/save answered 200 application\/json\)/, 'whether the submission took effect is not shown', 'without submitting it again');
out = await s.call('act', { steps: [{ do: 'click', target: 'Export data' }] });
has('the next act on it fails fast and says where it stands', out, 'FAILED at step 1/1', DOC);
check('…within the short wait', ms(out) < 3000, out.split('\n')[0]);
out = finding ? await s.call('evidence', { finding }) : 'no finding id';
has('evidence of the lead: what was seen and what was expected', out, 'RAW-DOCUMENT', 'a page of the application', 'raw JSON shown as text in place of a page');

// ---------------------------------------------------------------- a secret in the document
await s.call('open', { url: `${base}/app` });
out = await s.call('act', { steps: [{ do: 'fill', target: 'Secret', value: '{{password}}' }, { do: 'click', target: 'Send secret' }] });
has('a document that echoes a secret is still named', out, 'document: raw JSON', 'note');
lacks('…and the secret is not in the result', out, 'secret123');

// ---------------------------------------------------------------- other kinds
await s.call('open', { url: `${base}/app` });
out = await s.call('act', { steps: [{ do: 'click', target: 'Report' }] });
has('XML at a data address: named, a lead', out, 'document: raw XML (application/xml), shown by the browser as text', /LOW RAW-DOCUMENT click "Report" left the application: the browser shows raw XML at \/api\/report/);
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'View log' }] });
has('plain text at a data address: named, a lead', out, 'document: raw plain text (text/plain), shown by the browser as text', 'It reads: line one line two', /LOW RAW-DOCUMENT click "View log"/);
await s.call('act', { steps: [{ do: 'back' }] });

// ---------------------------------------------------------------- what must stay silent
out = await s.call('act', { steps: [{ do: 'click', target: 'Feed file' }] });
has('a link to a file by its name: the document is named', out, 'document: raw XML');
lacks('…and it is no lead: the link says what it gives', out, 'RAW-DOCUMENT');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Robots' }] });
has('a link to a text file: named', out, 'document: raw plain text');
lacks('…no lead', out, 'RAW-DOCUMENT');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'News feed' }] });
has('a link to a feed: named as the browser shows it', out, 'document: raw plain text (text/plain)', '<rss>');
lacks('…no lead', out, 'RAW-DOCUMENT');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Logo' }] });
has('a link to a picture: said to be one, with nothing read out', out, 'document: an image (image/png), shown by the browser itself: not a page of the application');
lacks('…no lead, no text', out, 'RAW-DOCUMENT', 'It reads', 'It is empty');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Download data' }] });
has('a download leaves the page where it is', out, 'download');
lacks('…no document line, no lead', out, 'document:', 'RAW-DOCUMENT');
// an address that failed: the failure is the lead (the status rules), not the plain text the server said it with
out = await s.call('act', { steps: [{ do: 'click', target: 'Old page' }] });
has('a link to a page that does not exist, answered in plain text: the lead is the missing page', out, 'NET-4XX GET /gone/ returned 404', 'the site has no page at /gone/');
lacks('…and not a second one for the text the server said it with', out, 'RAW-DOCUMENT');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Broken page' }] });
has('a page the server failed on, answered in plain text: the lead is the failure', out, 'NET-5XX GET /broken returned 500');
lacks('…and not a second one', out, 'RAW-DOCUMENT');
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Send rejected' }] });
has('a form the server refused with JSON, shown raw: that is a lead of its own', out, /MEDIUM RAW-DOCUMENT click "Send rejected" left the application: the browser shows raw JSON at \/api\/reject \(POST \/api\/reject answered 422 application\/json\)/);
await s.call('act', { steps: [{ do: 'back' }] });
out = await s.call('act', { steps: [{ do: 'click', target: 'Shown as text' }] });
has('a page that shows JSON-looking text is a page', out, 'title: Shown', 'h1 "Answer"');
lacks('…no document line, no lead', out, 'document:', 'RAW-DOCUMENT');
out = await s.call('open', { url: `${base}/api/items` });
has('an address the agent goes to itself: the document is named', out, 'document: raw JSON');
lacks('…and it is what was asked for: no lead', out, 'RAW-DOCUMENT');
out = await s.call('act', { steps: [{ do: 'goto', value: `${base}/api/log` }] });
has('a goto step to a data address: named', out, 'document: raw plain text');
lacks('…no lead', out, 'RAW-DOCUMENT');
out = await s.call('open', { url: `${base}/api/empty` });
has('an empty answer says so', out, 'document: raw JSON', 'It is empty.');

// ---------------------------------------------------------------- an address that was a page before
await s.call('open', { url: `${base}/dual`, fresh: true });
out = await s.call('act', { steps: [{ do: 'click', target: 'Refresh' }, { do: 'expect_text', value: 'loaded 1' }, { do: 'click', target: 'Other' }, { do: 'back' }, { do: 'expect_visible', target: 'Refresh' }] });
has('back to an address whose data answer the browser kept: named', out, '✓ back', 'document: raw JSON', '{"component":"Projects"');
has('…a lead that says the address was a page before, and what to compare', out, /MEDIUM RAW-DOCUMENT back: \/dual is shown as raw JSON \(GET \/dual answered 200 application\/json\); the same address was a page earlier in this session/, 'Vary');
out = await s.call('act', { steps: [{ do: 'goto', value: `${base}/other` }, { do: 'expect_text', value: 'Another page' }] });
has('the session goes on from it', out, 'PASSED 2/2');

// ---------------------------------------------------------------- a script
await s.call('open', { url: `${base}/app`, fresh: true });
out = await s.call('act', { script: "await page.getByRole('link', {name: 'Export data'}).click(); await page.getByRole('button', {name: 'Save'}).click();" });
has('a script that fails on a raw document says where it stands', out, 'FAILED script', 'document: raw JSON (application/json)');
out = await s.call('act', { script: "await page.goBack(); return await page.title();" });
has('…and a script goes back from it', out, 'PASSED script', 'returned: "Invoices"');
lacks('a script that passes on a page says nothing of documents', out, 'document:');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
