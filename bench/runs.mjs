// A script run over several calls (FQA-200): qa.checkpoint pauses it at an operation boundary and the call answers
// PAUSED with what it has; act {run: resume} goes on from there, exactly once, with a value for the script; a repeated
// resume command is harmless; cancel ends a paused or a running run and nothing of it runs after; pause lands at the next
// operation; a long script pauses at its segment time instead of being killed, one that never reaches an operation is
// stopped; the lane can be read and acted on while a run waits (an intervention, in its journal); another lane is not
// held up; evidence {view: "run"} gives the events after a cursor; a client of the Tasks extension gets the same.
import http from 'node:http';
import { connect, suite } from './lib.mjs';
import { Journal } from '../dist/runs.js';

let saves = [];
const page = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/save') { saves.push(u.searchParams.get('n')); res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const m = /^\/rec\/(\d+)$/.exec(u.pathname);
  if (m) return res.end(page(`R-${m[1]}`, `<h1>Record R-${m[1]}</h1><p id="t">${m[1]}0,00 €</p><button onclick="fetch('/save?n=${m[1]}')">Save</button>`));
  res.end(page('Home', '<h1>Home</h1><button onclick="fetch(\'/save?n=home\')">Save</button>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('runs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the journal on its own: cursors, a bound, a gap said
const j = new Journal((s) => s);
for (let i = 0; i < 450; i++) j.add('action', `step ${i}`);
const r1 = j.after(0);
check('a journal keeps its newest events and says which are gone', r1.gap?.[0] === 1 && r1.gap?.[1] === 50 && r1.events[0].seq === 51 && r1.more, JSON.stringify({ gap: r1.gap, first: r1.events[0]?.seq, more: r1.more }));
check('…a read after a cursor gives only what came after it', j.after(440).events.map((e) => e.seq).join() === '441,442,443,444,445,446,447,448,449,450');

const s = await connect({ prefix: 'fq-runs-', env: { FASTQA_SCRIPT_SEGMENT_MS: '1500' } });
await s.call('open', { url: `${base}/`, fresh: true });
const loop = `const seen = []; for (const n of [1, 2, 3]) { await page.goto('/rec/' + n); await page.getByRole('button', { name: 'Save' }).click(); seen.push(await page.locator('#t').innerText()); if (n === 2) seen.push(await qa.checkpoint('after record 2', { seen })); } return seen;`;

// checkpoint: paused with its data, nothing repeated on resume, the value reaches the script
saves = [];
const p1 = await s.call('act', { script: loop });
check('a checkpoint pauses the run: PAUSED R-1 at C-1 with its label and data', /^PAUSED script R-1 at C-1 "after record 2"/.test(p1) && p1.includes('checkpoint data: {"seen":["10,00 €","20,00 €"]}'), p1.split('\n').slice(0, 3).join(' | '));
has('…and says how to go on', p1, 'act {run: {op: "resume", id: "R-1"}}', 'evidence {view: "run", run: "R-1"}');
check('…the first two records were saved once each', saves.join() === '1,2', String(saves));
const j1 = await s.call('evidence', { view: 'run', run: 'R-1' });
has('the journal of the paused run lists what it did', j1, 'run R-1 (paused at C-1', 'action ✓ click', 'checkpoint paused at C-1');
const cursor = Number(/after: (\d+)/.exec(j1)?.[1]);
const busy = await s.call('act', { script: 'return 1' });
has('a new script waits until the paused run is resumed or cancelled', busy, 'Run R-1 is paused at C-1', 'Nothing ran');
has('an open does not drop the paused run', await s.call('open', { url: `${base}/` }), 'Run R-1 is paused', 'Nothing ran');
// an intervention while it waits
const iv = await s.call('act', { steps: [{ do: 'expect_text', value: 'Record R-2' }] });
has('the lane can be acted on while the run waits', iv, 'PASSED 1/1');
const r = await s.call('act', { run: { op: 'resume', id: 'R-1', checkpoint: 'C-1', value: 'checked by hand', command: 'go-1' } });
check('resume goes on from the checkpoint and the run completes', /^PASSED script R-1 in/.test(r) && r.includes('returned: ["10,00 €","20,00 €","checked by hand","30,00 €"]'), r.split('\n').slice(0, 3).join(' | '));
check('…no mutation before the checkpoint ran again: each record saved once', saves.join() === '1,2,3', String(saves));
const again = await s.call('act', { run: { op: 'resume', id: 'R-1', command: 'go-1' } });
check('a repeated resume command gives the same answer and runs nothing', again === r && saves.join() === '1,2,3', again.split('\n')[0]);
has('a resume of an ended run is refused', await s.call('act', { run: { op: 'resume', id: 'R-1' } }), 'R-1 is completed', 'Nothing ran');
const j2 = await s.call('evidence', { view: 'run', run: 'R-1', after: cursor });
check('the journal after a cursor gives the later events only (the intervention, the resume, the rest)', /intervention act B-\d+/.test(j2) && /resumed at C-1 after an intervention/.test(j2) && !new RegExp(`^${cursor} `, 'm').test(j2), j2);

// cancel while paused: the sandbox ends, a later resume is refused, the lane is free
await s.call('act', { script: `await page.goto('/rec/5'); await qa.checkpoint('wait'); await page.getByRole('button', { name: 'Save' }).click();` });
saves = [];
has('cancel ends a paused run', await s.call('act', { run: { op: 'cancel', id: 'R-2' } }), 'Run R-2 cancelled');
await sleep(300);
check('…and what came after its checkpoint never runs', saves.length === 0, String(saves));
has('…the lane takes a new script', await s.call('act', { script: 'return 2' }), 'PASSED script');

// pause asked for while it runs: it lands between two operations; then resume
saves = [];
const bg = s.call('act', { script: `for (let i = 0; i < 6; i++) { await page.waitForTimeout(300); } await page.getByRole('button', { name: 'Save' }).click(); return 'done';` });
await sleep(500);
has('a pause is asked for while the script runs (a control call that does not wait for the lane)', await s.call('act', { run: { op: 'pause', id: 'R-4' } }), 'pauses at its next operation');
const paused = await bg;
check('…the running call answers PAUSED (pause asked for), between two operations', /^PAUSED script R-4 at C-1/.test(paused) && paused.includes('pause asked for'), paused.split('\n').slice(0, 2).join(' | '));
const fin = await s.call('act', { run: { op: 'resume', id: 'R-4' } });
check('…resumed, it completes and its click ran once', /^PASSED script R-4/.test(fin) && saves.length === 1, `${fin.split('\n')[0]} saves=${saves}`);

// cancel while it runs: the running call answers CANCELLED, nothing of it runs after
saves = [];
const bg2 = s.call('act', { script: `for (let i = 0; i < 10; i++) { await page.waitForTimeout(200); await page.getByRole('button', { name: 'Save' }).click(); } return 'all';` });
await sleep(700);
const c2 = await s.call('act', { run: { op: 'cancel', id: 'R-5' } });
const at = saves.length;
const out2 = await bg2;
await sleep(800);
check('cancel of a running run: the running call answers CANCELLED', /^CANCELLED script R-5/.test(out2), out2.split('\n')[0]);
check('…no click of it after the cancel answered', saves.length === at && at < 10, `${at} then ${saves.length}`);
has('…the cancel says what ran may have changed data', c2, 'cancelling does not undo it');

// segment time: a long script pauses at its next operation instead of being killed, and goes on when resumed
saves = [];
const long = await s.call('act', { script: `for (let i = 0; i < 8; i++) { await page.waitForTimeout(400); } await page.getByRole('button', { name: 'Save' }).click(); return 'long done';` });
check('a script past its segment time pauses at its next operation (not killed)', /^PAUSED script R-6 at C-1/.test(long) && long.includes('segment time'), long.split('\n').slice(0, 2).join(' | '));
let rest = await s.call('act', { run: { op: 'resume', id: 'R-6' } });
for (let i = 0; i < 3 && rest.startsWith('PAUSED'); i++) rest = await s.call('act', { run: { op: 'resume', id: 'R-6' } });
check('…resumed, it ends with everything run once', /^PASSED script R-6/.test(rest) && rest.includes('"long done"') && saves.length === 1, `${rest.split('\n')[0]} saves=${saves}`);
// a script that never reaches an operation is stopped
const t0 = Date.now();
const spin = await s.call('act', { script: `const t = Date.now(); while (Date.now() - t < 30000) {} return 'spun';` });
check('a loop without page operations is stopped after its segment time and a short grace', /^FAILED script/.test(spin) && /no page operation/.test(spin) && Date.now() - t0 < 12_000, `${spin.split('\n').slice(0, 2).join(' | ')} (${Date.now() - t0}ms)`);
has('…and the lane works after it', await s.call('act', { steps: [{ do: 'goto', value: `${base}/rec/9` }, { do: 'expect_text', value: 'R-9' }] }), 'PASSED 2/2');

// another lane is not held up by a paused run
await s.call('act', { script: `await qa.checkpoint('hold');` });
await s.call('open', { url: `${base}/rec/7`, lane: 'b' });
has('another lane works while a run of this lane waits', await s.call('act', { lane: 'b', steps: [{ do: 'expect_text', value: 'R-7' }] }), 'PASSED 1/1');
const lb = await s.call('evidence', { view: 'run', lane: 'b' });
has('…and its journal is its own (no run of the other lane)', lb, 'No run');
has('close ends the waiting run of its lane', await s.call('close'), 'closed');

await s.close().catch(() => {}); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
