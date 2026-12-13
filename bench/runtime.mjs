// Checkpoints of act (FQA-191): a pause step (or a failed step) leaves the steps after it for act {resume}. Checked
// here: nothing after a pause runs; resume runs the steps that waited, once (a second resume, an act or an open in
// between run nothing); the failed step itself is never run again; an act with neither steps nor resume nor a script
// is refused; a flow recorded around a pause replays.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

let balance = 10; let adds = 0;
const page = (title, main) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${main}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/add' && req.method === 'POST') { adds++; balance += 20; res.writeHead(303, { location: '/account' }); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/account') return res.end(page('Account', `<h1>Account</h1><p id="b">Balance: ${balance.toFixed(2).replace('.', ',')} €</p><form method="post" action="/add"><button>Add 20</button></form>`));
  res.end(page('Home', '<p>Start</p>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, check, done } = suite('runtime');
const s = await connect({ prefix: 'fq-rt-' });
await s.call('open', { url: `${base}/account`, fresh: true });

// a pause: the rest waits, runs once on resume, and nothing runs twice
const before = adds;
const p1 = await s.call('act', { steps: [{ do: 'read', value: 'Balance' }, { do: 'pause' }, { do: 'click', target: 'Add 20' }, { do: 'read', value: 'Balance' }] });
check('a pause stops the batch and says how to go on', /^PAUSED after 1\/4 steps/.test(p1) && /act \{resume: "B-\d+"\}/.test(p1), p1);
check('…nothing after the pause ran', adds === before, String(adds - before));
const id = /resume: "(B-\d+)"/.exec(p1)[1];
const snap = await s.call('snapshot', {});
check('fixture: a read-only snapshot in between is allowed', /Add 20/.test(snap), snap.slice(0, 80));
const r1 = await s.call('act', { resume: id });
check('resume runs the steps that waited', /^PASSED 2\/2 steps/.test(r1) && /Balance: 30,00 €/.test(r1), r1);
const r2 = await s.call('act', { resume: id });
has('a second resume of the same id runs nothing', r2, 'Nothing to resume', 'Nothing ran');
check('…the click ran once', adds === before + 1, String(adds - before));

// a failed step leaves the steps after it; any other act drops them; so does open
const f1 = await s.call('act', { steps: [{ do: 'click', target: 'No such button', timeout: 500 }, { do: 'click', target: 'Add 20' }] });
has('a failed step leaves the steps after it for resume', f1, /1 step after it did not run: act \{resume: "B-\d+"\}/, 'the failed step is not run again');
await s.call('act', { steps: [{ do: 'read', value: 'Balance' }] });
has('…another act in between drops them: the resume runs nothing', await s.call('act', { resume: /resume: "(B-\d+)"/.exec(f1)[1] }), 'Nothing to resume');
const p2 = await s.call('act', { steps: [{ do: 'pause' }, { do: 'click', target: 'Add 20' }] });
await s.call('open', { url: `${base}/account` });
has('…and an open drops them too', await s.call('act', { resume: /resume: "(B-\d+)"/.exec(p2)[1] }), 'Nothing to resume');
check('…no click of the dropped steps ran', adds === before + 1, String(adds - before));

// refusals before anything runs
has('an act with neither steps nor resume is refused', await s.call('act', {}), 'No steps');
has('a script with resume is refused', await s.call('act', { script: 'return 1', resume: 'B-1' }), 'A script goes alone');

// a flow recorded around a pause replays its steps
await s.call('open', { url: `${base}/account`, fresh: true });
const p3 = await s.call('act', { steps: [{ do: 'expect_text', value: 'Balance' }, { do: 'pause' }, { do: 'expect_text', value: 'Add 20' }] });
await s.call('act', { resume: /resume: "(B-\d+)"/.exec(p3)[1] });
has('a flow with a paused and resumed batch is saved', await s.call('flow', { action: 'save', name: 'rt' }), /Saved \d+ steps/);
has('…and replays', await s.call('flow', { action: 'run', name: 'rt' }), /^1\/1 flows passed/);

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
