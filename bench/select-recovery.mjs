// An option asked for by a name the list does not have exactly: chosen only when the whole list of that select has one
// enabled option it can mean, by one of two rules. (1) The name as a listing shortened it ("TR 4518 – Meadow Ha…": the
// first 19, 39 or 79 characters and an ellipsis, as the listing and the messages of a failed select write a long name).
// (2) The name in other upper and lower case. An exact label or value always wins; a prefix, a part of a name or a near
// spelling is never enough; two options that fit are never chosen between; a disabled or hidden option is not chosen;
// strict batches, replays and a value from a {{variable}} stay exact. What was chosen is said under the step, and the
// recorded step carries the exact label. End to end over MCP.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('select-recovery');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const opts = (list) => list.map(([v, l, extra = '']) => `<option value="${esc(v)}"${extra}>${esc(l)}</option>`).join('');
const sel = (id, label, list, raw = '') => `<div class="row"><label for="${id}">${label}</label> <select id="${id}" name="${id}">${opts(list)}${raw}</select></div>`;
const LONG80 = 'TR 1200 – Long-distance coach with forty-nine seats, a galley, two doors and room for skis';
const VEH = [['', '— choose a vehicle —'], ['v1', 'TR 4518 – Meadow Hauler'], ['v2', 'TR 7702 – Ridge Carrier'], ['v3', 'TR 3351 – Valley Runner (in service)'], ['v4', 'TR 9040 – Harbour Shuttle with a tail lift and a ramp'], ['v5', LONG80]];
const CRS = [['', 'Choose a course'], ['c1', 'Chess'], ['c2', 'Creative ceramics (full)'], ['c3', 'Creative Ceramics (evening)'], ['c4', 'RED'], ['c5', 'Red'], ['c6', 'École du soir'], ['c7', 'Straße (Nord)'], ['c8', 'İstanbul walk'], ['c9', 'تسليم إلى مكتب البريد الرئيسي في المدينة']];
const PLN = [['a', 'pro'], ['pro', 'Professional'], ['PRO2', 'Premium'], ['x9', 'pro2']];
const REG = ['Any region', 'North', 'South', 'East', 'West', 'Central', 'Islands', 'Greater Metropolitan Area North', 'Highlands', 'Lowlands', 'Greater Metropolitan Area South', 'Coast'].map((l, i) => [`g${i}`, l]);
const RMD = [['r0', 'Never'], ['r1', 'Ask me again later …'], ['r2', 'Ask me again later on'], ['r3', 'More options…']];
const lists = `<form onsubmit="return false">
${sel('veh', 'Vehicle', VEH)}
${sel('crs', 'Course', CRS)}
${sel('pln', 'Plan', PLN)}
${sel('shp', 'Shipping', [['s1', 'Standard'], ['s2', 'Standard'], ['e1', 'Express (sold out)', ' disabled'], ['h1', 'Hidden courier service', ' hidden']], `<optgroup label="Courier" disabled>${opts([['o1', 'Overnight delivery by courier']])}</optgroup>${opts([['p1', 'Pick-up point']])}`)}
${sel('reg', 'Region', REG)}
${sel('rmd', 'Reminder', RMD)}
</form><p id="out">nothing chosen</p>`;
// what every list holds, written out after each choice
const note = `for (const s of document.querySelectorAll('select')) s.addEventListener('change', () => { document.getElementById('out').textContent = Array.from(document.querySelectorAll('select')).map((x) => x.id + ' ' + x.value).join(' · '); });`;
const doc = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}<script>${script}</script></body></html>`;

const srv = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const send = (html) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); };
  if (p === '/lists') return send(doc('Lists', lists, note));
  if (p === '/framed') return send(doc('Framed', '<iframe src="/inner" title="Outer frame" style="width:720px;height:520px"></iframe>'));
  if (p === '/inner') return send(doc('Inner', '<iframe src="/lists" title="Booking form" style="width:680px;height:440px"></iframe>'));
  // two lists of one name, each with its own options
  if (p === '/two') return send(doc('Two', `<form onsubmit="return false" aria-label="Home delivery"><div class="row"><label for="z1">Size</label> <select id="z1">${opts([['h1', 'Small parcel (up to 2 kg)'], ['h2', 'Large parcel (up to 20 kg)']])}</select></div></form>
<form onsubmit="return false" aria-label="Office delivery"><div class="row"><label for="z2">Size</label> <select id="z2">${opts([['f1', 'Small pallet (up to 200 kg)'], ['f2', 'Large pallet (up to 900 kg)']])}</select></div></form><p id="out">nothing chosen</p>`, note));
  // a list of 3,000 options with long names, and one option whose name is cut inside a character of two code units
  if (p === '/many') return send(doc('Many', `<form onsubmit="return false">${sel('big', 'Part', Array.from({ length: 3000 }, (_, i) => [`p${i}`, `Part ${String(i).padStart(4, '0')} – ${'bracket with a reinforced flange '.repeat(14)}`]))}
${sel('odd', 'Sticker', [['k0', 'None'], ['k1', 'Round sticker 18mm 😀 yellow'], ['k2', '\ud83d']])}</form><p id="out">nothing chosen</p>`, note));
  // a list the page draws again with other options after a button
  if (p === '/again') return send(doc('Again', `<form onsubmit="return false">${sel('twn', 'Town', [['t1', 'Ashford under the hill'], ['t2', 'Barton by the river']])}<button type="button" id="sw">Other county</button></form><p id="out">nothing chosen</p>`,
    `${note} document.getElementById('sw').onclick = () => { document.getElementById('twn').innerHTML = '<option value="u1">Calder on the moor by the old mill</option><option value="u2">Denby at the crossing</option>'; };`));
  res.writeHead(404); res.end('not found');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;

const CANARY = 'creative ceramics (FULL)';
const SECRET = 'istanbul WALK tomorrow'; // near no option's name: a secret value is masked in every result, also where a part of it stands
const s = await connect({ prefix: 'fq-selrec-', env: { FASTQA_VAR_choice: CANARY, FASTQA_VAR_token: SECRET } });
const open = (p) => s.call('open', { url: `${base}${p}`, fresh: true });
const act = (steps, extra = {}) => s.call('act', { steps, snapshot: 'none', ...extra });
const pick = (target, value, more = {}) => ({ do: 'select', target, value, ...more });
const shows = (v) => ({ do: 'expect_text', value: v });
const CHOSE = '↳ chose "';
/** the lines of one step: its own line and the fact lines under it */
const under = (out, label) => { const L = out.split('\n'); const i = L.findIndex((l) => l.includes(label)); if (i < 0) return ''; let j = i + 1; while (j < L.length && L[j].startsWith('  ↳ ')) j++; return L.slice(i, j).join('\n'); };
const cut = (l, n) => l.slice(0, n - 1) + '…';

// ---------------------------------------------------------------- 1. exact names and values: as before, nothing is said
let out = await open('/lists');
has('the listing shortens a long option name to 20 characters, as before', out, 'TR 4518 – Meadow Ha…');
out = await act([pick('Vehicle', 'TR 4518 – Meadow Hauler'), shows('veh v1'), pick('Vehicle', 'v2'), shows('veh v2')]);
has('an exact label and an exact value choose as before', out, /^PASSED 4\/4/);
lacks('…and nothing is said of a choice', out, CHOSE);
out = await act([pick('Plan', 'pro'), shows('pln a')]);
has('a name that is one option\'s label and another\'s value is the label, as before', out, /^PASSED 2\/2/);
out = await act([pick('Plan', 'PRO2'), shows('pln PRO2')]);
has('an exact value wins over a label that differs from it by case', out, /^PASSED 2\/2/);
lacks('…with nothing said', out, CHOSE);
out = await act([pick('Shipping', 'Pick-up point'), pick('Shipping', 'Standard'), shows('shp s1')]);
has('two options of one label: the exact name takes the first, as before', out, /^PASSED 3\/3/);
out = await act([pick('Reminder', 'Ask me again later …'), shows('rmd r1')]);
has('a name that really ends in an ellipsis is that option, not the longer one a listing would shorten to it', out, /^PASSED 2\/2/);
lacks('…with nothing said', out, CHOSE);
out = await act([pick('Reminder', 'More options…'), shows('rmd r3')]);
has('…and so is a short one', out, /^PASSED 2\/2/);

// ---------------------------------------------------------------- 2. the name as a listing shortened it
out = await act([pick('Vehicle', 'TR 4518 – Meadow Ha…'), shows('veh v1')]);
has('a name as the listing shortened it chooses the one option it stands for', out, /^PASSED 2\/2/);
has('…and the step says which option that is', under(out, '✓ select "Vehicle"'), '↳ chose "TR 4518 – Meadow Hauler"');
out = await act([pick('Vehicle', cut('TR 9040 – Harbour Shuttle with a tail lift and a ramp', 40)), shows('veh v4')]);
has('…a name shortened to 40 characters, as a listing writes the option a list holds', out, /^PASSED 2\/2/, '↳ chose "TR 9040 – Harbour Shuttle with a tail lift and a ramp"');
out = await act([pick('Vehicle', cut(LONG80, 80)), shows('veh v5')]);
has('…a name shortened to 80 characters, as a failed select writes the options', out, /^PASSED 2\/2/, CHOSE);
out = await act([pick('Course', cut('تسليم إلى مكتب البريد الرئيسي في المدينة', 20)), shows('crs c9')]);
has('…a shortened name in a script written from right to left', out, /^PASSED 2\/2/, CHOSE);
let r = await act([pick('Region', 'Greater Metropolita…')]);
has('a shortened name two options begin with is refused with both, also the one the listing did not show', r, /^FAILED at step 1\/1/, 'matches 2 options', '"Greater Metropolitan Area North" | "Greater Metropolitan Area South"');
has('…and nothing was chosen', await act([shows('reg g0')]), /^PASSED 1\/1/);
r = await act([pick('Vehicle', 'TR 3351')]);
has('the beginning of a name without the listing\'s ellipsis is not enough', r, /^FAILED at step 1\/1/, 'no option "TR 3351"', '"TR 3351 – Valley Runner (in service)"');
r = await act([pick('Vehicle', 'TR 3351…')]);
has('…nor a beginning of another length with an ellipsis', r, /^FAILED at step 1\/1/, 'no option "TR 3351…"');
r = await act([pick('Vehicle', 'Valley Runner')]);
has('…nor a part of a name', r, /^FAILED at step 1\/1/, 'no option "Valley Runner"');
r = await act([pick('Vehicle', 'TR 4518 - Meadow Hauler')]);
has('…nor a near spelling', r, /^FAILED at step 1\/1/, 'no option "TR 4518 - Meadow Hauler"');

// ---------------------------------------------------------------- 3. the name in other upper and lower case
out = await act([pick('Course', 'Creative ceramics (Full)'), shows('crs c2')]);
has('a name that differs from one option only by case chooses it', out, /^PASSED 2\/2/);
has('…and the step says which option that is', under(out, '✓ select "Course"'), '↳ chose "Creative ceramics (full)"');
out = await act([pick('Course', 'ÉCOLE DU SOIR'), shows('crs c6')]);
has('…with letters outside ASCII', out, /^PASSED 2\/2/, '↳ chose "École du soir"');
out = await act([pick('Reminder', 'more options…'), shows('rmd r3')]);
has('…with an ellipsis of its own', out, /^PASSED 2\/2/, '↳ chose "More options…"');
out = await act([pick('Plan', 'Pro2'), shows('pln x9')]);
has('…where no label or value is written exactly so', out, /^PASSED 2\/2/, '↳ chose "pro2"');
r = await act([pick('Course', 'red')]);
has('a name two options differ from only by case is refused with both', r, /^FAILED at step 1\/1/, 'matches 2 options', '"RED" | "Red"');
out = await act([pick('Course', 'Red'), shows('crs c5')]);
has('…and the exact one of them is chosen as before', out, /^PASSED 2\/2/);
lacks('…with nothing said', out, CHOSE);
r = await act([pick('Shipping', 'standard')]);
has('two options of one label are not chosen between by case', r, /^FAILED at step 1\/1/, 'matches 2 options');
r = await act([pick('Course', 'STRASSE (NORD)')]);
has('letters that are not the same letter in another case are not folded (ß is not SS)', r, /^FAILED at step 1\/1/, 'no option "STRASSE (NORD)"');
r = await act([pick('Course', 'istanbul walk')]);
has('…nor a dotted capital I and a plain i', r, /^FAILED at step 1\/1/, 'no option "istanbul walk"');

// ---------------------------------------------------------------- 4. options that cannot be chosen
r = await act([pick('Shipping', 'express (sold out)')]);
has('a disabled option is not chosen by a name in other case', r, /^FAILED at step 1\/1/, 'no option "express (sold out)"');
r = await act([pick('Shipping', 'Overnight delivery …')]);
has('an option of a disabled group is not chosen by its shortened name', r, /^FAILED at step 1\/1/, 'no option "Overnight delivery …"');
r = await act([pick('Shipping', 'hidden courier service')]);
has('a hidden option is not chosen by a name in other case', r, /^FAILED at step 1\/1/, 'no option "hidden courier service"');
has('…and none of them was chosen', await act([shows('shp s1')]), /^PASSED 1\/1/);

// ---------------------------------------------------------------- 5. strict batches, a value from a variable
r = await act([pick('Course', 'creative ceramics (FULL)')], { strict: true });
has('a strict batch stays exact', r, /^FAILED at step 1\/1/, 'no option "creative ceramics (FULL)"', '"Creative ceramics (full)"');
r = await act([pick('Vehicle', 'TR 4518 – Meadow Ha…')], { strict: true });
has('…for a shortened name as well', r, /^FAILED at step 1\/1/, 'no option');
r = await act([pick('Course', '{{choice}}')]);
has('a value that comes from a variable stays exact', r, /^FAILED at step 1\/1/, 'no option');
r = await act([pick('Course', '{{token}}')]);
has('…also from a secret one', r, /^FAILED at step 1\/1/, 'no option "{{token}}"');
lacks('…whose value is not shown', r, SECRET);

// ---------------------------------------------------------------- 6. the recorded step, its replay and its export
await open('/lists');
await s.call('flow', { action: 'start' });
out = await act([pick('Course', 'creative ceramics (FULL)'), shows('crs c2'), pick('Vehicle', 'TR 4518 – Meadow Ha…'), shows('veh v1')]);
has('a flow is recorded with both kinds of choice', out, /^PASSED 4\/4/);
await s.call('flow', { action: 'save', name: 'choices' });
const saved = fs.readFileSync(path.join(s.dir, 'flows', 'choices.json'), 'utf8');
has('the recorded steps carry the exact labels', saved, '"Creative ceramics (full)"', '"TR 4518 – Meadow Hauler"');
lacks('…not the names as they were given', saved, 'creative ceramics (FULL)', 'Meadow Ha…');
out = await s.call('flow', { action: 'run', name: 'choices' });
has('the replay passes with them', out, '1/1 flows passed');
lacks('…and has nothing to say of a choice', out, CHOSE);
out = await s.call('flow', { action: 'export', name: 'choices' });
has('the export names the options exactly', out, /selectOption\((?:"Creative ceramics \(full\)"|\{ label: "Creative ceramics \(full\)" \})\)/, /selectOption\((?:"TR 4518 – Meadow Hauler"|\{ label: "TR 4518 – Meadow Hauler" \})\)/);
// a replay stays exact: the same flow with a name in other case does not pass
fs.writeFileSync(path.join(s.dir, 'flows', 'loose.json'), saved.split('"Creative ceramics (full)"').join('"creative ceramics (FULL)"'));
out = await s.call('flow', { action: 'run', name: 'loose' });
has('a recorded step with a name in other case fails on replay, as before', out, '0/1 flows passed', 'no option "creative ceramics (FULL)"');

// ---------------------------------------------------------------- 7. frames, two lists of one name, a selector
await open('/framed');
out = await act([pick('Course', 'creative ceramics (FULL)'), shows('crs c2'), pick('Vehicle', 'TR 4518 – Meadow Ha…'), shows('veh v1')]);
has('a list in a frame inside a frame: the same', out, /^PASSED 4\/4/, '↳ chose "Creative ceramics (full)"', '↳ chose "TR 4518 – Meadow Hauler"');
await open('/two');
out = await act([pick('css=#z2', 'large pallet (UP TO 900 KG)'), shows('z2 f2'), pick('css=#z1', 'Small parcel (up to…'), shows('z1 h1')]);
has('two lists of one name, each asked by a selector: the options of that list only', out, /^PASSED 4\/4/, '↳ chose "Large pallet (up to 900 kg)"', '↳ chose "Small parcel (up to 2 kg)"');
r = await act([pick('css=#z1', 'large pallet (UP TO 900 KG)')]);
has('…an option of the other list is not chosen in this one', r, /^FAILED at step 1\/1/, 'no option');

// ---------------------------------------------------------------- 8. a list drawn again, a very long list, a broken name
await open('/again');
out = await act([{ do: 'click', target: 'Other county' }, pick('Town', 'ashford UNDER the hill')]);
has('a list drawn again with other options: a name of the old list is not chosen', out, /^FAILED at step 2\/2/, 'no option', '"Calder on the moor by the old mill"');
out = await act([pick('Town', cut('Calder on the moor by the old mill', 20)), shows('twn u1')]);
has('…the name of a new option, shortened, is', out, /^PASSED 2\/2/);
await open('/many');
const part = `Part 2999 – ${'bracket with a reinforced flange '.repeat(14)}`.replace(/\s+/g, ' ').trim();
const t0 = Date.now();
out = await act([pick('Part', cut(part, 20)), shows('big p2999')]);
has('a list of 3,000 long names: the one a shortened name stands for is chosen', out, /^PASSED 2\/2/);
check('…in good time', Date.now() - t0 < 4000, `${Date.now() - t0}ms`);
has('…and what is said of it is cut', under(out, '✓ select "Part"'), /↳ chose "Part 2999 – [^"]{20,70}…"/);
r = await act([pick('Part', 'Part 29…')]);
has('…a short beginning that many options share is not enough', r, /^FAILED at step 1\/1/, 'no option "Part 29…"');
out = await act([pick('Sticker', 'round sticker 18MM 😀 yellow'), shows('odd k1')]);
has('a name with a character of two code units is matched by case', out, /^PASSED 2\/2/, CHOSE);
r = await act([pick('Sticker', 'nothing like it')]);
has('a list with a broken name still answers with its options', r, /^FAILED at step 1\/1/, 'no option "nothing like it"', '"None"');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
