// Asking the person (MCP elicitation, ask.ts): a script's qa.ask and the `ask` step put a question in the client's form
// and the answer goes back into the call. A 2026-07-28 client gets input_required and sends the same call again with
// the answer; a 2025 client is asked during the call; a client that cannot ask pauses and the agent is told the
// question. Nothing runs twice: the page counts the clicks. A state that matches nothing is refused; a question for a
// secret is never asked.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { suite, server as serverCmd, RUNTIME, DIST } from './lib.mjs';

const { check, has, done } = suite('ask');
let clicks = 0;
const srv = http.createServer((q, s) => {
  if (q.url === '/hit') { clicks++; s.writeHead(204); s.end(); return; }
  s.writeHead(200, { 'content-type': 'text/html' });
  s.end('<!doctype html><html lang="en"><title>Ask</title><h1>Ask</h1><button onclick="fetch(\'/hit\');this.textContent=\'Done\'">Go</button></html>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;
const textOf = (r) => (r.content ?? []).map((x) => x.text ?? '').join('\n');

async function client({ modern, elicit, answer = 'yes', action = 'accept' }) {
  const asked = [];
  const c = new Client({ name: 'ask-test', version: '0' }, { ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}), capabilities: elicit ? { elicitation: { form: {} } } : {} });
  if (elicit) c.setRequestHandler('elicitation/create', async (r) => { asked.push(r.params); if (action === 'transport') throw new Error('test transport unavailable'); return action === 'accept' ? { action, content: { answer } } : { action }; });
  const s = serverCmd();
  await c.connect(new StdioClientTransport({ ...s, env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-ask-')) }, stderr: 'ignore' }));
  await c.callTool({ name: 'open', arguments: { url: base } });
  return { c, asked };
}
const SCRIPT = "await page.getByRole('button', { name: 'Go' }).click(); const a = await qa.ask('Is \"Done\" the label the owner wants?', { choices: ['yes', 'no'] }); await expect(page.getByRole('button')).toHaveText('Done'); return a;";
const STEPS = [{ do: 'click', target: 'Go' }, { do: 'ask', value: 'Is "Done" the label the owner wants?', target: 'yes|no' }, { do: 'expect_text', value: 'Done' }];

for (const [era, modern] of [['2026-07-28', true], ['2025', false]]) {
  // a script asks; the client shows the form; the run goes on with the answer, and the click before it ran once
  let { c, asked } = await client({ modern, elicit: true });
  clicks = 0;
  let r = await c.callTool({ name: 'act', arguments: { script: SCRIPT } });
  has(`${era}: a script's question is answered in the client's form and the run goes on`, textOf(r), /PASSED script R-\d+/, 'returned: "yes"');
  check(`${era}: …asked once, with the question and its choices`, asked.length === 1 && /owner wants/.test(asked[0].message) && JSON.stringify(asked[0].requestedSchema?.properties?.answer?.enum) === '["yes","no"]', JSON.stringify(asked));
  check(`${era}: …and the click before the question ran once`, clicks === 1, `clicks ${clicks}`);
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
  // an ask step: the batch goes on with the answer, the earlier steps are not run again and are in the result
  ({ c, asked } = await client({ modern, elicit: true, answer: 'no' }));
  clicks = 0;
  r = await c.callTool({ name: 'act', arguments: { steps: STEPS } });
  has(`${era}: an ask step is answered and the batch goes on`, textOf(r), 'PASSED 3/3 steps', '✓ click "Go"', '✓ ask "Is \\"Done\\" the label the owner wants?" — answered: "no"', '✓ expect_text "Done"');
  check(`${era}: …the click before it ran once`, clicks === 1, `clicks ${clicks}`);
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// a 2025 client whose calls carry per-request metadata naming another protocol and fewer capabilities (Claude Desktop
// sends {extensions: {tasks}} on each call): what it declared at initialize holds, and it is asked the 2025 way. (Here
// without tasks: a client that takes tasks gets a script as a task, which this test client does not poll.)
{
  const { c, asked } = await client({ modern: false, elicit: true });
  const env = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  const r = await c.callTool({ name: 'act', arguments: { script: "return await qa.ask('Is the label right?', { choices: ['yes', 'no'] });" }, _meta: env });
  has('a 2025 client with per-request metadata that leaves elicitation out is still asked in its form', textOf(r), /PASSED script R-\d+/, 'returned: "yes"');
  check('…once, during the call', asked.length === 1, `asked ${asked.length}`);
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// declined: the script gets null; the step says so
{
  const { c } = await client({ modern: true, elicit: true, action: 'decline' });
  const r = await c.callTool({ name: 'act', arguments: { script: "return await qa.ask('Should the list be sorted by date?');" } });
  has('a declined question gives the script null', textOf(r), /PASSED script/, 'returned: null');
  const s = await c.callTool({ name: 'act', arguments: { steps: [{ do: 'ask', value: 'Should the list be sorted by date?' }] } });
  has('…and the step says the person declined', textOf(s), '— the person declined to answer');
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// A broken legacy form must not silently resolve to a decline.
{
  const { c } = await client({ modern: false, elicit: true, action: 'transport' });
  const result = await c.callTool({ name: 'act', arguments: { script: "return await qa.ask('Which label?')" } });
  has('a transport failure pauses for a portable answer', textOf(result), 'PAUSED', 'Form transport failed');
  const batch = await c.callTool({ name: 'act', arguments: { steps: [STEPS[1], STEPS[0]] } });
  has('batch fallback also gives the reason', textOf(batch), 'Form transport failed', 'ask them');
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// a client that cannot ask: the run pauses with the question for the agent, who resumes with the answer
{
  const { c } = await client({ modern: true, elicit: false });
  clicks = 0;
  const r = await c.callTool({ name: 'act', arguments: { script: SCRIPT } });
  has('a client that cannot ask: the run pauses and the agent gets the question', textOf(r), /PAUSED script R-\d+ at C-1/, '↳ the script asks the person: "Is \\"Done\\" the label the owner wants?" ("yes" / "no")');
  const id = /R-\d+/.exec(textOf(r))[0];
  const g = await c.callTool({ name: 'act', arguments: { run: { op: 'resume', id, value: 'yes' } } });
  has('…and resumes it with the person\'s answer', textOf(g), /PASSED script/, 'returned: "yes"');
  check('…the click ran once', clicks === 1, `clicks ${clicks}`);
  await c.callTool({ name: 'open', arguments: { url: base } });
  const st = await c.callTool({ name: 'act', arguments: { steps: STEPS } });
  has('…an ask step pauses the batch with the question', textOf(st), /PAUSED after 2\/3 steps/, 'asks the person before step 3/3: "Is \\"Done\\" the label the owner wants?" (yes / no): this client cannot show them the question');
  const b = /act \{resume: "(B-\d+)"\}/.exec(textOf(st))?.[1];
  has('…and act {resume} runs the steps after it', textOf(await c.callTool({ name: 'act', arguments: { resume: b } })), 'PASSED 1/1 steps');
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// a question for a secret is never asked
{
  const { c, asked } = await client({ modern: true, elicit: true });
  const r = await c.callTool({ name: 'act', arguments: { script: "return await qa.ask('What is your password?');" } });
  has('a script\'s question for a password is refused, not asked', textOf(r), /FAILED script/, 'is not asked');
  const s = await c.callTool({ name: 'act', arguments: { steps: [{ do: 'ask', value: 'Enter the API key please' }] } });
  has('…and so is an ask step for a key', textOf(s), /FAILED at step 1\/1/, 'is not asked');
  check('…nothing was put to the person', asked.length === 0, JSON.stringify(asked));
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

// a forged or stale request state (raw 2026-07-28 wire): refused, nothing runs
{
  const child = spawn(RUNTIME.exe, RUNTIME.args(DIST), { env: { ...process.env, FASTQA_DIR: mkdtempSync(path.join(tmpdir(), 'fq-ask-raw-')) }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiters = new Map(); let buf = '';
  child.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; const m = JSON.parse(line); if (m.id !== undefined && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } } });
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } };
  const req = (id, method, params = {}) => new Promise((resolve) => { waiters.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } })}\n`); });
  await req('d', 'server/discover');
  await req('o', 'tools/call', { name: 'open', arguments: { url: base } });
  clicks = 0;
  const forged = await req('f', 'tools/call', { name: 'act', arguments: { steps: [{ do: 'click', target: 'Go' }] }, requestState: 'fq1:batch:-:B-99:000000000000000000000000', inputResponses: { ask: { action: 'accept', content: { answer: 'yes' } } } });
  const t = JSON.stringify(forged);
  check('a request state that matches nothing waiting is refused, and nothing runs', /does not wait for one/.test(t) && clicks === 0, `${t.slice(0, 300)} clicks ${clicks}`);
  child.stdin.end(); child.kill();
}

// an ask step is not part of a recorded flow (a replay has no one to ask)
{
  const { c } = await client({ modern: true, elicit: true });
  await c.callTool({ name: 'flow', arguments: { action: 'start' } });
  await c.callTool({ name: 'act', arguments: { steps: STEPS } });
  await c.callTool({ name: 'flow', arguments: { action: 'save', name: 'asked' } });
  const shown = textOf(await c.callTool({ name: 'flow', arguments: { action: 'show', name: 'asked' } }));
  check('a recorded flow keeps the steps and leaves the question out', /click/.test(shown) && /expect_text/.test(shown) && !/\bask\b/.test(shown), shown.slice(0, 400));
  await c.callTool({ name: 'close', arguments: {} }); await c.close();
}

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
