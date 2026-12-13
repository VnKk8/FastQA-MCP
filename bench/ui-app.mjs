// The run view (MCP Apps, io.modelcontextprotocol/ui): act names a UI resource; a host that shows MCP Apps (Claude
// Desktop, claude.ai, OpenCode 2) renders it with the act's result. The resource is one self-contained page with no
// network. Only a client that declares the extension gets the view's data in the result's _meta. The page itself runs
// here in a sandboxed iframe of a host page that speaks the MCP Apps protocol (ui/initialize, tool-input, tool-result,
// tools/call through the host, size-changed, update-model-context), against a real FastQA server.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { chromium } from 'playwright';
import { suite, server as serverCmd } from './lib.mjs';

const UI = 'io.modelcontextprotocol/ui';
const MIME = 'text/html;profile=mcp-app';
const VIEW = 'ui://fastqa/run.html';
const KEY = 'io.github.vnkk8.fastqa/run';
const { check, has, done } = suite('ui-app');

const srv = http.createServer((q, s) => {
  s.writeHead(200, { 'content-type': 'text/html' });
  s.end('<!doctype html><html lang="en"><title>Rows</title><h1>Rows</h1><p id="evil">&lt;img src=x onerror="parent.pwned=1"&gt; shown as text</p><table><tr><td>a</td></tr><tr><td>b</td></tr></table><button onclick="this.textContent=\'Done\'">Go</button></html>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;

async function client({ ui, modern }) {
  const c = new Client({ name: 'ui-test', version: '0' }, {
    ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}),
    capabilities: ui ? { extensions: { [UI]: { mimeTypes: [MIME] } } } : {},
  });
  const s = serverCmd();
  await c.connect(new StdioClientTransport({ ...s, env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-ui-')) }, stderr: 'ignore' }));
  return c;
}
const textOf = (r) => (r.content ?? []).map((x) => x.text ?? '').join('\n');

// 1. the tool names its view; the resource is the page, with the MCP Apps type and no network
const c = await client({ ui: true, modern: true });
const tools = (await c.listTools()).tools;
const act = tools.find((t) => t.name === 'act');
check('act names the run view (_meta.ui.resourceUri)', act?._meta?.ui?.resourceUri === VIEW, JSON.stringify(act?._meta));
check('…and no other tool does', tools.filter((t) => t.name !== 'act').every((t) => !t._meta?.ui), tools.filter((t) => t._meta?.ui).map((t) => t.name).join(', '));
check('still eight tools', tools.length === 8, String(tools.length));
const listed = (await c.listResources()).resources.find((r) => r.uri === VIEW);
check('the view is listed as a resource of the MCP Apps type', listed?.mimeType === MIME, JSON.stringify(listed));
const read = (await c.readResource({ uri: VIEW })).contents[0];
check('…and reads as one page of that type', read?.mimeType === MIME && /<html/i.test(read.text ?? '') && /ui\/initialize/.test(read.text ?? ''), JSON.stringify({ mimeType: read?.mimeType, len: read?.text?.length }));
check('…that asks for no network, nested frames or permissions (empty CSP)', JSON.stringify(read?._meta?.ui?.csp ?? null) === '{}' && !read?._meta?.ui?.permissions, JSON.stringify(read?._meta));
check('…and loads nothing from outside (no src= or href= to a network address)', !/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(read?.text ?? ''), '');

// 2. the view's data goes only to a client that declares the extension, on either protocol era
await c.callTool({ name: 'open', arguments: { url: base } });
const paused = await c.callTool({ name: 'act', arguments: { script: "const n = await page.locator('tr').count(); await qa.checkpoint('rows counted', { n }); await page.getByRole('button', { name: 'Go' }).click(); await expect(page.getByRole('button')).toHaveText('Done'); return n;" } });
const meta = paused._meta?.[KEY];
has('a script pauses at its checkpoint', textOf(paused), /PAUSED script R-\d+ at C-1/);
check('…and a client that shows MCP Apps gets the run in the result\'s _meta (id, state)', /^R-\d+$/.test(meta?.run ?? '') && meta?.state === 'paused', JSON.stringify(paused._meta));
for (const [label, o] of [['a 2026-07-28 client without the extension', { ui: false, modern: true }], ['a 2025 client without the extension', { ui: false, modern: false }]]) {
  const x = await client(o);
  await x.callTool({ name: 'open', arguments: { url: base } });
  const r = await x.callTool({ name: 'act', arguments: { steps: [{ do: 'click', target: 'Go' }] } });
  check(`${label} gets no view data`, !r._meta?.[KEY], JSON.stringify(r._meta ?? null));
  await x.callTool({ name: 'close', arguments: {} }); await x.close();
}
{
  const x = await client({ ui: true, modern: false });
  await x.callTool({ name: 'open', arguments: { url: base } });
  const r = await x.callTool({ name: 'act', arguments: { steps: [{ do: 'click', target: 'Go' }] } });
  check('a 2025 client that declares the extension gets it too', !!r._meta?.[KEY], JSON.stringify(r._meta ?? null));
  await x.callTool({ name: 'close', arguments: {} }); await x.close();
}

// 3. the page in a host: a sandboxed iframe (opaque origin, scripts only), the MCP Apps messages over postMessage
const browser = await chromium.launch();
const page = await browser.newPage();
const calls = [];
await page.exposeFunction('callTool', async (name, args) => { calls.push({ name, args }); return c.callTool({ name, arguments: args }); });
await page.setContent(`<!doctype html><html><body><iframe id="app" sandbox="allow-scripts" style="width:600px;height:400px"></iframe><script>
  window.hostLog = []; window.contextUpdates = []; window.sizes = [];
  const frame = document.getElementById('app');
  const post = (m) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...m }, '*');
  window.addEventListener('message', async (ev) => {
    if (ev.source !== frame.contentWindow) return;
    const m = ev.data; window.hostLog.push(m.method || 'response');
    if (m.method === 'ui/initialize') post({ id: m.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '0' }, hostCapabilities: { serverTools: {}, updateModelContext: { text: {} } }, hostContext: { theme: 'dark' } } });
    else if (m.method === 'ui/notifications/initialized') { post({ method: 'ui/notifications/tool-input', params: { arguments: window.toolArgs } }); post({ method: 'ui/notifications/tool-result', params: window.toolResult }); }
    else if (m.method === 'tools/call') { const r = await window.callTool(m.params.name, m.params.arguments); post({ id: m.id, result: r }); }
    else if (m.method === 'ui/update-model-context') { window.contextUpdates.push(m.params); post({ id: m.id, result: {} }); }
    else if (m.method === 'ui/notifications/size-changed') window.sizes.push(m.params);
    else if (m.id !== undefined) post({ id: m.id, result: {} });
  });
</script></body></html>`);
await page.evaluate(([args, result, html]) => { window.toolArgs = args; window.toolResult = result; document.getElementById('app').srcdoc = html; }, [{ script: '…' }, paused, read.text]);
const app = page.frameLocator('#app');
// the first line of the result is the view's title: its word as a badge, the rest beside it
const titled = (word, rest, ms) => app.locator('.status').filter({ has: app.locator('#word', { hasText: word }) }).filter({ hasText: rest }).waitFor({ timeout: ms }).then(() => true, () => false);
let ok = await titled('PAUSED', 'Script paused at', 10000);
check('the host page shows the result: the paused run', ok, (await page.evaluate(() => window.hostLog)).join(' '));
check('…after the handshake (ui/initialize, then initialized)', await page.evaluate(() => window.hostLog.indexOf('ui/initialize') >= 0 && window.hostLog.indexOf('ui/notifications/initialized') > window.hostLog.indexOf('ui/initialize')), '');
check('…and the view asks the host for its size', (await page.evaluate(() => window.sizes.length)) > 0, '');
// the journal comes through the host (tools/call evidence) while the run is paused
ok = await app.locator('#journal li', { hasText: 'Paused at' }).filter({ hasText: 'rows counted' }).waitFor({ timeout: 10000 }).then(() => true, () => false);
check('the view follows the run\'s journal through the host (evidence {view: "run"})', ok && calls.some((x) => x.name === 'evidence' && x.args.view === 'run'), JSON.stringify(calls.slice(0, 3)));
// a button is painted with FastQA's brush stroke on hover, never at rest
const brushed = async (loc) => {
  const clip = () => loc.evaluate((b) => { const s = b.querySelector('svg.paint'); return s ? getComputedStyle(s).clipPath : 'no brush'; });
  const rest = await clip();
  await loc.hover(); await new Promise((r) => setTimeout(r, 600));
  const hover = await clip();
  await page.mouse.move(0, 0);
  return { ok: rest !== 'no brush' && rest !== 'inset(0px)' && hover === 'inset(0px)', rest, hover };
};
let paint = await brushed(app.getByRole('button', { name: 'Resume' }));
check('a button paints FastQA\'s brush stroke on hover, not at rest (Resume)', paint.ok, JSON.stringify(paint));
// the person resumes it from the view
await app.getByRole('button', { name: 'Resume' }).click();
ok = await titled('PASSED', 'Script finished', 15000);
check('Resume in the view resumes the run (act {run: resume} through the host) and shows how it ended', ok && calls.some((x) => x.name === 'act' && x.args.run?.op === 'resume'), JSON.stringify(calls.filter((x) => x.name === 'act')));
const ctx = await page.evaluate(() => window.contextUpdates);
check('…and tells the model what the person did (ui/update-model-context)', ctx.some((u) => JSON.stringify(u).includes('resumed') && JSON.stringify(u).includes('PASSED')), JSON.stringify(ctx).slice(0, 300));
check('a finished run has no Resume or Cancel button', (await app.getByRole('button', { name: /Resume|Cancel/ }).count()) === 0, '');
await app.locator('#journal').getByText('Script finished').waitFor({ timeout: 10000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 1500));
const seqs = await page.frames()[1].evaluate(() => [...document.querySelectorAll('#journal li')].map((li) => Number(li.getAttribute('data-seq'))));
check('the journal shows each event once, in order (reads that overlap after Resume add nothing twice)', seqs.length >= 4 && seqs.every((n, i) => i === 0 || n > seqs[i - 1]), seqs.join(','));
// the next act's result in the same view: a read of page text that holds markup
const readRes = await c.callTool({ name: 'act', arguments: { steps: [{ do: 'read', target: '#evil' }] } });
has('(the read gives the page text with its markup characters)', textOf(readRes), '<img src=x onerror=');
await page.evaluate((r) => document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r }, '*'), readRes);
// a clean result (passed, no lead, QA clean) is one line, and opens on Details
await app.locator('main.compact').waitFor({ timeout: 5000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 300));
const tall = await page.frames()[1].evaluate(() => ({ compact: document.querySelector('main').classList.contains('compact'), h: Math.ceil(document.querySelector('main').getBoundingClientRect().height) }));
const told = await page.evaluate(() => window.sizes[window.sizes.length - 1]?.height);
check('a clean result is one line (compact), with the stamp, the headline and the QA line in short', tall.compact && tall.h < 60 && /QA clean/.test(await app.locator('#sum').innerText()), JSON.stringify(tall));
check('…and the host is told that small height, so the panel shrinks to it', told === tall.h, `told ${told}, shown ${tall.h}`);
paint = await brushed(app.getByRole('button', { name: 'Details' }));
check('…its Details gets the painted rule under the word on hover', paint.ok, JSON.stringify(paint));
await app.getByRole('button', { name: 'Details' }).click();
const shown = await app.locator('#steps').getByText('shown as text').first().waitFor({ timeout: 5000 }).then(() => true, () => false);
const elements = await page.frames()[1].evaluate(() => document.querySelectorAll('img, script[src], iframe, object, embed').length);
check('page text with markup in it is shown as text, never as HTML', shown && elements === 0 && (await page.evaluate(() => window.pwned)) === undefined, `shown ${shown}, elements ${elements}`);
// what a person reads is all the view holds: sentences, the change as before → after; no ref, no page outline and no
// step syntax anywhere in it, even folded away (the agent's own text stays in the host's view of the tool call)
const visible = await page.frames()[1].evaluate(() => document.querySelector('main').innerText);
const heldText = () => page.frames()[1].evaluate(() => document.querySelector('main').textContent);
const AGENT_TEXT = /\be\d+\b|--- [a-z ]+ ---|expect_|"do"|^\s*h\d "|screenshot saved/m;
const agentLine = (t) => (t.match(/.*(\be\d+\b|--- [a-z ]+ ---|expect_|"do"|screenshot saved).*/) ?? [''])[0].slice(0, 160);
check('the view reads as sentences: the step, and the change as before → after', /Read\s*#evil/.test(visible) && /button\s*Go\s*→\s*Done/.test(visible), visible.slice(0, 300));
let held = await heldText();
check('…with no ref (e1), no page outline and no step syntax anywhere in the view, even folded away', !AGENT_TEXT.test(held), agentLine(held));
// a script that asks the person, in a client that shows the view but cannot ask (no elicitation): the view asks
const asking = await c.callTool({ name: 'act', arguments: { script: "return await qa.ask('Is the label right?', { choices: ['yes', 'no'] });" } });
has('(the client cannot ask: the run pauses at the question)', textOf(asking), /PAUSED script R-\d+/, 'the script asks the person');
await page.evaluate((r) => document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r }, '*'), asking);
const q = await app.locator('#askbox').getByText('Is the label right?').waitFor({ timeout: 5000 }).then(() => true, () => false);
check('the view shows the script\'s question with its answers as buttons', q && (await app.locator('#choices').getByRole('button').count()) === 2, '');
paint = await brushed(app.locator('#choices').getByRole('button', { name: 'no' }));
check('…an answer button made for the question paints the brush on hover too', paint.ok, JSON.stringify(paint));
await app.locator('#choices').getByRole('button', { name: 'no' }).click();
const answered = await titled('PASSED', 'Script finished', 15000);
check('…an answer there resumes the run with it, and the model is told', answered && (await page.evaluate(() => window.contextUpdates.some((u) => JSON.stringify(u).includes('answered \\"no\\"')))), JSON.stringify(await page.evaluate(() => window.contextUpdates)).slice(-300));
check('…and a view the person acted in stays open (it does not fold away by itself)', await page.frames()[1].evaluate(() => !document.querySelector('main').classList.contains('compact')), '');
// a failure is never folded: it opens with its reason
await c.callTool({ name: 'open', arguments: { url: base } });
const failing = await c.callTool({ name: 'act', arguments: { steps: [{ do: 'expect_text', value: 'Nothing like this', timeout: 300 }] } });
await page.evaluate((r) => document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r }, '*'), failing);
const why = await app.locator('.why').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
check('a failed result opens in full, with the reason under the failed step', why && await page.frames()[1].evaluate(() => !document.querySelector('main').classList.contains('compact')), '');
has('(the agent\'s text of the failure holds refs and the page outline)', textOf(failing), /--- page now ---[\s\S]*\be\d+ /);
held = await heldText();
check('…and the view of the failure holds none of the agent\'s text (no ref, no outline, no screenshot path)', !AGENT_TEXT.test(held), agentLine(held));
// a host that shows the view but drops the view data from the result: a plain sentence, never the agent's text
const bare = { ...failing }; delete bare._meta;
await page.evaluate((r) => document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r }, '*'), bare);
const fell = await titled('FAILED', 'Failed at step 1 of 1', 5000);
held = await heldText();
check('a result without the view data shows the stamp and a plain headline', fell, held.slice(0, 200));
check('…says the agent\'s reply has the details, keeps nothing of the result before, and holds no agent text', /agent's reply/.test(held) && !/Nothing like this/.test(held) && !AGENT_TEXT.test(held), agentLine(held) || held.slice(0, 200));
// a lead with quoted values reads as one sentence on its row: its values sit in the text, not in the "?" column
const leadView = { status: 'passed', headline: 'All 1 steps passed', steps: [{ ok: true, text: 'Checked that the page shows "Total"', notes: [] }], changes: [], diff: [], leads: ['The items add up to "44.50 €", the total says "42.50 €"'], notes: [] };
await page.evaluate(([r]) => document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r }, '*'), [{ content: [{ type: 'text', text: 'PASSED 1/1' }], _meta: { [KEY]: { view: leadView } } }]);
await app.locator('#leads li').first().waitFor({ timeout: 5000 }).catch(() => {});
const row = await page.frames()[1].evaluate(() => { const li = document.querySelector('#leads li'); if (!li) return null; const r = li.getBoundingClientRect(); return { h: Math.round(r.height), lefts: [...li.querySelectorAll('.v')].map((x) => Math.round(x.getBoundingClientRect().left - r.left)) }; });
check('a lead with quoted values reads as one sentence on its row, the values beside the text', !!row && row.lefts.length === 2 && row.lefts.every((x) => x > 20) && row.h < 40, JSON.stringify(row));
await browser.close();

await c.callTool({ name: 'close', arguments: {} }); await c.close();
srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
