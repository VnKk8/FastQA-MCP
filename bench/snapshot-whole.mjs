// A full snapshot asked for gives text lines whole (FQA-176): a rule whose condition or number stands past the 100th
// character was cut ("…") also in `snapshot {mode:"full"}`, so the agent read the page again as a picture. Within
// 8,000 bytes of such text a line is given whole; past that, lines are cut as before and the result says so. Other
// results (open, act, an interactive or a rooted snapshot) are unchanged.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const RULE = 'A booking can be cancelled free of charge until seven days before the arrival; later than that, 50 % of the booked nights is charged, without discounts.';
const NEG = 'A reserved place is never given to another animal, unless the customer has not confirmed within 48 hours and was reminded twice, in which case it lapses.';
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const big = Array.from({ length: 80 }, (_, i) => `<p>Rule ${i + 1}: ${NEG} Paragraph ${i + 1} of eighty, long enough to pass the cut on its own.</p>`).join('');
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/rules') return res.end(page('Rules', `<p>${RULE}</p><ul><li>${NEG}</li></ul><p hidden>HIDDEN ${RULE}</p><p>Grüße – Ünïcödé 🐕‍🦺 ${RULE}</p><label for="t">Token</label> <input id="t">`));
  if (u.pathname === '/big') return res.end(page('Handbook', big));
  if (u.pathname === '/info') return res.end(page('Notices', `<div role="alert">${RULE}</div><p role="status">${NEG}</p><dialog open>${RULE} (in a dialog)</dialog>`));
  if (u.pathname === '/framed') return res.end(page('Framed', `<p>${NEG}</p><iframe title="Inner" src="/rules"></iframe>`));
  if (u.pathname === '/framedbig') return res.end(page('Framed big', `${big}<iframe title="Inner" src="/rules"></iframe>`));
  if (u.pathname === '/multi') return res.end(page('Multibyte', Array.from({ length: 30 }, (_, i) => `<p>${i}: ${'Ünïcödé Grüße Ελληνικά 漢字 '.repeat(8)}</p>`).join('')));
  res.end(page('Home', '<p>Start.</p><a href="/rules">Rules</a>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('snapshot-whole');
const s = await connect({ prefix: 'fq-whole-' });

await s.call('open', { url: `${base}/rules`, fresh: true });
const full = await s.call('snapshot', { mode: 'full' });
has('a full snapshot gives a long rule whole, with the number past the cut', full, JSON.stringify(RULE));
has('…and a list item whole', full, JSON.stringify(NEG));
has('…and a line with umlauts, a dash and an emoji sequence whole', full, '🐕‍🦺');
lacks('…hidden text is not listed', full, 'HIDDEN');
lacks('…no cut line on this page', full, /…"/);
const rooted = await s.call('snapshot', { mode: 'full', root: 'main' });
has('a full snapshot of a part gives it whole too', rooted, JSON.stringify(RULE));
const inter = await s.call('snapshot', {});
lacks('an interactive snapshot is unchanged: no text lines', inter, JSON.stringify(RULE));
const act = await s.call('act', { steps: [{ do: 'goto', value: `${base}/` }, { do: 'click', target: 'Rules' }] });
lacks('an act that arrives on the page is unchanged: its text line keeps the cut', act, JSON.stringify(RULE));
const actFull = await s.call('act', { steps: [{ do: 'goto', value: `${base}/rules` }], snapshot: 'full' });
lacks('an act with snapshot full is unchanged (the change is for the snapshot tool only)', actFull, JSON.stringify(RULE));

await s.call('open', { url: `${base}/big`, fresh: true });
const huge = await s.call('snapshot', { mode: 'full' });
const whole = (huge.match(/"Rule \d+: [^"]*Paragraph \d+ of eighty, long enough to pass the cut on its own\."/g) ?? []).length;
const bytes = (huge.match(/"Rule \d+: [^"]*Paragraph \d+ of eighty, long enough to pass the cut on its own\."/g) ?? []).join('').length;
check(`a long page: lines are whole until about 8,000 bytes (${whole} whole, ${bytes} characters)`, whole > 20 && bytes <= 8100, `${whole} ${bytes}`);
has('…the rest is cut as before, and the result says so', huge, /…"/, 'text lines past 8,000 bytes of whole text are cut at 100 characters');

await s.call('open', { url: `${base}/info`, fresh: true });
const info = await s.call('snapshot', { mode: 'full' });
has('an alert, a status line and a dialog are given whole too', info, `alert ${JSON.stringify(RULE)}`, `status ${JSON.stringify(NEG)}`, `${RULE} (in a dialog)`);
await s.call('open', { url: `${base}/framed`, fresh: true });
const fr = await s.call('snapshot', { mode: 'full' });
has('text inside a frame is given whole, as the page\'s', fr, JSON.stringify(RULE), JSON.stringify(NEG));
await s.call('open', { url: `${base}/framedbig`, fresh: true });
const fb = await s.call('snapshot', { mode: 'full' });
const wholeBytes = Buffer.byteLength((fb.match(/"(?:[^"\\]|\\.){101,}"/g) ?? []).join(''));
check(`one budget for the page and its frames (${wholeBytes} bytes of lines longer than the cut)`, wholeBytes <= 8100, String(wholeBytes));
has('…a frame past the budget is cut as before, and the result says so', fb, 'text lines past 8,000 bytes of whole text are cut at 100 characters');
await s.call('open', { url: `${base}/multi`, fresh: true });
const mb = await s.call('snapshot', { mode: 'full' });
const mbBytes = Buffer.byteLength((mb.match(/"\d+: [^"]{101,}"/g) ?? []).join(''));
check(`multi-byte text: the budget counts bytes (${mbBytes} bytes whole) and the rest is cut and said`, mbBytes <= 8100 && mbBytes > 6000 && /past 8,000 bytes/.test(mb), String(mbBytes));
check('no broken character in the result', !mb.includes('�'), '');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
