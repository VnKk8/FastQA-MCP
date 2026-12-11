// A list whose options are replaced between the read and the choice (FQA-118): the option is chosen by what it is
// (its value and its label), in the page, in one step. An option that moved is still the one chosen; one that is gone
// is not replaced by whatever stands in its place: nothing is chosen and the page gets no change event.
// The page swaps its options in a microtask right after the first read of select.options that follows "Arm" (after
// the read returned, before a call from outside can arrive); the server counts what a change event sent.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const sent = [];
const page = (mode) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plan</title></head><body><h1>Plan</h1>
<label for="plan">Plan</label> <select id="plan">${(mode.startsWith('twins') ? [['', 'Choose…'], ['s1', 'Standard'], ['s2', 'Standard'], ['p', 'Premium']] : [['', 'Choose…'], ['b', 'Basic'], ['s', 'Standard'], ['p', 'Premium']]).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
<button id="arm">Arm</button><p id="msg" role="status"></p><script>
const sel = document.getElementById('plan'); let armed = false;
const lists = { reorder: [['p', 'Premium'], ['', 'Choose…'], ['b', 'Basic'], ['s', 'Standard']], replace: [['', 'Choose…'], ['g', 'Gold'], ['x', 'Silver'], ['z', 'Bronze']], relabel: [['', 'Choose…'], ['b', 'Basic (old)'], ['b2', 'Basic'], ['p', 'Premium']], revalue: [['', 'Choose…'], ['s', 'Basic'], ['b', 'Standard'], ['p', 'Premium']], twinsmove: [['', 'Choose…'], ['s2', 'Standard'], ['s1', 'Standard'], ['p', 'Premium']] };
const next = lists[${JSON.stringify(mode)}];
const get = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'options').get;
Object.defineProperty(sel, 'options', { get() { const o = get.call(this); if (armed && next) { armed = false; const list = Array.from(o); queueMicrotask(() => { sel.innerHTML = next.map(([v, l]) => '<option value="' + v + '">' + l + '</option>').join(''); }); return list; } return o; } });
arm.onclick = () => { armed = true; };
sel.onchange = () => { fetch('/api/plan?v=' + encodeURIComponent(sel.value) + '&l=' + encodeURIComponent(sel.selectedOptions[0]?.label ?? ''), { method: 'POST' }); msg.textContent = 'Plan saved: ' + (sel.selectedOptions[0]?.label ?? ''); };
</script></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/plan') { sent.push(`${u.searchParams.get('v')}=${u.searchParams.get('l')}`); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(u.pathname.slice(1)));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('select-replaced');
const s = await connect({ prefix: 'fq-selrep-' });
const choose = async (mode, value, extra = {}, arm = true) => {
  sent.length = 0;
  await s.call('open', { url: `${base}/${mode}`, fresh: true });
  const t0 = Date.now();
  const out = await s.call('act', { steps: [...(arm ? [{ do: 'click', target: 'Arm' }] : []), { do: 'select', target: 'Plan', value, timeout: 1500 }], ...extra });
  await new Promise((r) => setTimeout(r, 150));
  return { out, ms: Date.now() - t0, got: sent.join(', ') };
};

let r = await choose('none', 'Basic');
has('control: a list that stays as it is', r.out, /^PASSED 2\/2/);
check('control: one change event, for the option asked for', r.got === 'b=Basic', r.got);

r = await choose('reorder', 'Basic');
has('the options change places before the choice: the option asked for is chosen', r.out, /^PASSED 2\/2/, '✓ select "Plan" "Basic"');
check('…and it is the only thing the page sent', r.got === 'b=Basic', r.got);
r = await choose('reorder', 'b');
check('the same when the option is named by its value', /^PASSED 2\/2/.test(r.out) && r.got === 'b=Basic', `${r.got}\n${r.out}`);

for (const [mode, what] of [['replace', 'other options stand in the list'], ['relabel', 'its place keeps the value under another label'], ['revalue', 'its place keeps the label under another value']]) {
  r = await choose(mode, 'Basic');
  has(`${what}: the step fails and says that nothing was chosen`, r.out, /^FAILED at step 2\/2/, 'the list was drawn again before the choice', 'nothing was chosen');
  check(`${what}: the page got no change event`, r.got === '', r.got);
  check(`${what}: it fails within the step's time`, r.ms < 6000, `${r.ms}ms`);
}
r = await choose('replace', 'Basic', { strict: true });
has('a strict batch: the same refusal', r.out, /^FAILED at step 2\/2/, 'nothing was chosen');
check('a strict batch: the page got no change event', r.got === '', r.got);

// two options with one label: the one asked for by its value is chosen, also after they changed places
r = await choose('twins', 's2', {}, false);
check('two options of one label, named by value: that one is chosen', /^PASSED 1\/1/.test(r.out) && r.got === 's2=Standard', `${r.got}\n${r.out}`);
r = await choose('twinsmove', 's2');
has('two options of one label change places before the choice: the step does not pass on the other one', r.out, /^(PASSED 2\/2|FAILED at step 2\/2)/);
check('…the page is sent the option asked for, or nothing', r.got === 's2=Standard' || r.got === '', r.got);
lacks('…never the twin', r.got, 's1=');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
