// The evaluator of the mixed soak (bench/soak-mixed.mjs): a pure function from the raw run record (JSON) to a verdict
// per criterion, PASS, FAIL or UNKNOWN (the metric the criterion needs is not in the record), and one overall verdict.
// It never reads a clock, a file (except the record you name) or a process, and it trusts no total the harness added up
// itself where the raw rows are in the record: receipts, detections and visual arrivals are counted again here from the
// journey rows and the fixture's journal. A record cannot pass because the transport worked.
//
// PRE-REGISTERED CRITERIA (written before the first run, changed only with a new run record):
//   Warm-up is a sixth of the run. "Fault window": the 20 s after the browser the server drives was killed from outside.
//   A journey is "faulted" when it overlaps a fault window; a faulted journey is excused from a missing receipt, a missing
//   detection or an unexpected refusal, and from nothing else.
//   receipts.correct       zero receipts of another lane or of no journey (the lane of the page and the lane of the secret
//                          typed into it must both be the lane of the call), and none with other content than the journey
//                          typed (the quantity); anywhere in the run.
//   receipts.exactly-once  every completed order journey has exactly one receipt at the server: zero missing outside fault
//                          windows, zero duplicate anywhere.
//   detection.planted      zero false clean: a journey with a planted failing call shows the finding in its results
//                          (outside fault windows).
//   detection.quiet        zero finding on a quiet journey (outside fault windows).
//   visual.arrival         every click or drag by a point that was sent arrived at the intended control, once; nothing arrived
//                          that no step claims; no input arrived where a refusal was expected (anywhere).
//   visual.refusals        an expected refusal came with one of its expected reasons; zero unexpected refusal outside fault
//                          windows. Expected refusals are counted apart and are not failures.
//   images.size            zero plain screenshots or frames whose decoded size disagrees with the viewport or with what the
//                          result says.
//   images.saved-file      every plain screenshot whose result says "screenshot saved: <file>" has that file when the harness reads
//                          it at once (the retention bound must not delete the file it has just named).
//   lanes.marker           every open and act result names its own lane; no session id is shown on two lanes.
//   secrets                zero hits of any lane's secret in results, saved artifacts under FASTQA_DIR or the server log.
//   errors.unexpected      zero tool errors, thrown calls or unhandled rejections outside fault windows.
//   progress               after warm-up, in every full window of at least 60 s, every lane completed a correct journey,
//                          and the slowest lane completed at least half of what the median lane did.
//   capacity               8 browser sessions can be opened again after the run, with every lane closed.
//   heap                   (>= 8 samples over >= 10 min after warm-up) least-squares slope of the heap in use after a forced
//                          collection <= 0.10 MB/min, and the mean of the last quarter <= 1.15 x the mean of the second.
//   handles                what the server holds open (handles and timers) with every lane closed <= what it held after the
//                          first window + 4.
//   processes              the processes under the server (and the browser processes among them) with every lane closed
//                          <= those after warm-up.
//   artifacts.plateau      (>= 10 min) the files and bytes under FASTQA_DIR in the last quarter <= 1.10 x the third (the
//                          retention caps hold; nothing grows without bound).
//   coverage               the run lasted at least the qualification target (60 min); a shorter run is UNKNOWN, never PASS.
// A metric that is not in the record (null, absent, or declared unavailable in record.metrics) gives UNKNOWN for each
// criterion that needs it, and the overall verdict is then not PASS. Never 0 for "not measured".
// Overall: FAIL if any criterion fails, else UNKNOWN if any is unknown, else PASS.
//
// What it measures: the one workload the harness ran, on the machine it ran on. It says nothing of other workloads.
// Command lines:
//   node bench/soak-eval.mjs run.json                      evaluate a record (exit 0 PASS, 1 FAIL, 2 UNKNOWN)
//   node bench/soak-eval.mjs run.json --target-minutes=3   judge a short smoke run against its own length (stated in the output)
//   node bench/soak-eval.mjs --self-test                   R91: broken records must fail or be unknown, one good record passes
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TARGET_MINUTES = 60;
const FAULT_S = 20;

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const quantile = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
/** least-squares slope of y per minute, x in seconds */
const slopePerMin = (pts) => {
  const n = pts.length; if (n < 2) return null;
  const mx = mean(pts.map((p) => p.x)); const my = mean(pts.map((p) => p.y));
  const d = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  return d ? (pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / d) * 60 : null;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const R = (id, verdict, detail) => ({ id, verdict, detail });
const unknown = (id, why) => R(id, 'UNKNOWN', why);
const unavailable = (rec, key) => rec.metrics?.[key]?.available === false ? `${key} is declared unavailable: ${rec.metrics[key].reason ?? 'no reason given'}` : null;

/** Receipts of the fixture grouped by the reference the harness put into the order. */
const receiptsByRef = (rec) => { const m = new Map(); for (const r of rec.journal?.orders ?? []) { if (!m.has(r.ref)) m.set(r.ref, []); m.get(r.ref).push(r); } return m; };

/** The faults of one journey, found again from its row and the fixture's journal. */
function judgeJourneys(rec) {
  const byRef = receiptsByRef(rec); const journal = Array.isArray(rec.journal?.orders);
  const out = { journeys: 0, orders: 0, missing: 0, missingExcused: 0, duplicate: 0, wrongLane: 0, wrongContent: 0, orphans: 0, planted: 0, falseClean: 0, falseCleanExcused: 0, quiet: 0, quietFinding: 0, quietFindingExcused: 0,
    sent: 0, wrongTarget: 0, lost: 0, lostExcused: 0, visualTwice: 0, prohibited: 0, unclaimed: 0, expectedRefusals: 0, unexpectedReason: 0, unexpectedRefusal: 0, unexpectedRefusalExcused: 0, correct: [] };
  const known = new Set();
  for (const j of rec.journeys ?? []) {
    out.journeys++; known.add(j.order?.ref);
    let bad = false;
    // the order: the receipts the fixture holds for the reference the harness typed into this journey
    const r = byRef.get(j.order?.ref) ?? [];
    if (j.order?.claimed === 'passed') { out.orders++; if (journal && r.length === 0) { if (j.fault) out.missingExcused++; else out.missing++; bad = true; } } else bad = true;
    if (r.length > 1) { out.duplicate += r.length - 1; bad = true; }
    for (const x of r) { if (x.lane !== j.lane || x.codeLane !== j.lane) { out.wrongLane++; bad = true; } else if (num(j.order?.qty) && x.qty !== j.order.qty) { out.wrongContent++; bad = true; } }
    // the detection: a planted failing call must be shown, a quiet journey must show no finding
    if (j.planted) { out.planted++; if (j.detect?.shown === false) { if (j.fault) out.falseCleanExcused++; else out.falseClean++; bad = true; } else if (j.detect?.shown !== true) bad = true; }
    else { out.quiet++; if (j.detect?.shown === true) { if (j.fault) out.quietFindingExcused++; else out.quietFinding++; bad = true; } else if (j.detect?.shown !== false) bad = true; }
    // the steps by a point: what the call claimed against what the fixture received
    for (const s of j.steps ?? []) {
      const arrived = s.arrived ?? [];
      if (s.expect === 'sent') {
        if (s.outcome === 'sent') {
          out.sent++;
          if (same(arrived, s.want)) continue;
          bad = true;
          if (arrived.length === 0) { if (j.fault) out.lostExcused++; else out.lost++; }
          else if (arrived.some((a) => same(a, s.want?.[0]))) out.visualTwice++;
          else out.wrongTarget++;
        } else { // a point that had to be sent was not: refused, "input may have run", no frame, or an error
          bad = true;
          if (s.outcome === 'refused' && arrived.length) out.prohibited++; // said refused, and the input arrived
          else if (arrived.length && !arrived.some((a) => same(a, s.want?.[0]))) out.wrongTarget++; // unsure, and it arrived somewhere else
          if (j.fault) out.unexpectedRefusalExcused++; else out.unexpectedRefusal++;
        }
      } else if (s.expect === 'refused') {
        if (arrived.length || s.outcome === 'sent') { out.prohibited++; bad = true; }
        else if (s.outcome === 'refused' && (s.allow ?? []).includes(s.code)) out.expectedRefusals++;
        else { bad = true; if (j.fault) out.unexpectedRefusalExcused++; else out.unexpectedReason++; }
      }
    }
    if (j.markersOk === false || j.imagesOk === false || (j.errors ?? 0) > 0) bad = true;
    if (!bad) out.correct.push(j);
  }
  for (const [ref, rs] of byRef) if (!known.has(ref)) out.orphans += rs.length;
  // what the visual app of each lane received that no step of that lane claims, and any click that reached a page of the
  // fixture where every click had to be refused
  for (const lane of rec.laneNames ?? []) {
    const claimed = (rec.journeys ?? []).filter((j) => j.lane === lane).reduce((a, j) => a + (j.steps ?? []).reduce((b, s) => b + (s.arrived ?? []).length, 0), 0);
    const total = rec.journal?.visualTotals?.[lane];
    if (num(total)) out.unclaimed += Math.max(0, total - claimed);
  }
  out.shopClicks = (rec.journal?.clicks ?? []).length;
  return out;
}

/** A frame of the progress check: windows of at least 60 s, found from the time a journey ended. */
function progressFrames(rec, correct) {
  const frameS = Math.max(rec.config?.windowS ?? 60, 60);
  const warmS = (rec.config?.minutes ?? 0) * 60 / 6; const endS = (rec.config?.minutes ?? 0) * 60;
  const lanes = rec.laneNames ?? [];
  const frames = []; for (let t = Math.ceil(warmS / frameS) * frameS; t + frameS <= endS + 1; t += frameS) frames.push({ from: t, to: t + frameS, perLane: Object.fromEntries(lanes.map((l) => [l, 0])) });
  const post = Object.fromEntries(lanes.map((l) => [l, 0]));
  for (const j of correct) {
    if (j.t1 >= warmS && j.t1 <= endS) post[j.lane] = (post[j.lane] ?? 0) + 1;
    const f = frames.find((x) => j.t1 >= x.from && j.t1 < x.to); if (f) f.perLane[j.lane] = (f.perLane[j.lane] ?? 0) + 1;
  }
  return { frames, post, lanes };
}

export function evaluate(rec, { targetMinutes = TARGET_MINUTES } = {}) {
  const res = [];
  const minutes = rec.config?.minutes; const lanesN = (rec.laneNames ?? []).length;
  if (rec.schema !== 'fastqa-soak-run/1' || !num(minutes) || !Array.isArray(rec.journeys)) {
    return { overall: 'UNKNOWN', criteria: [unknown('record', `not a fastqa-soak-run/1 record with journeys (schema ${rec.schema})`)], counts: { PASS: 0, FAIL: 0, UNKNOWN: 1 } };
  }
  const warmS = minutes * 60 / 6; const endS = minutes * 60;
  const j = judgeJourneys(rec);
  const hasJournal = Array.isArray(rec.journal?.orders);

  // ---- receipts
  if (!hasJournal) { res.push(unknown('receipts.lane', 'no fixture journal in the record')); res.push(unknown('receipts.exactly-once', 'no fixture journal in the record')); }
  else {
    const bad = j.wrongLane + j.wrongContent + j.orphans;
    res.push(R('receipts.correct', bad === 0 ? 'PASS' : 'FAIL', `${j.wrongLane} receipt(s) of another lane or with the secret of another lane, ${j.wrongContent} with other content than the journey typed, ${j.orphans} of no journey, of ${rec.journal.orders.length} receipts`));
    const fail = j.missing + j.duplicate;
    res.push(R('receipts.exactly-once', fail === 0 ? 'PASS' : 'FAIL', `${j.orders} completed orders: ${j.missing} missing, ${j.duplicate} duplicate${j.missingExcused ? `, ${j.missingExcused} missing excused in a fault window` : ''}`));
  }
  // ---- detections
  if (j.journeys === 0) { res.push(unknown('detection.planted', 'no journeys')); res.push(unknown('detection.quiet', 'no journeys')); }
  else {
    res.push(R('detection.planted', j.planted === 0 ? 'UNKNOWN' : j.falseClean === 0 ? 'PASS' : 'FAIL', `${j.planted} planted failures: ${j.falseClean} false clean${j.falseCleanExcused ? `, ${j.falseCleanExcused} excused in a fault window` : ''}`));
    res.push(R('detection.quiet', j.quiet === 0 ? 'UNKNOWN' : j.quietFinding === 0 ? 'PASS' : 'FAIL', `${j.quiet} quiet journeys: ${j.quietFinding} with a finding${j.quietFindingExcused ? `, ${j.quietFindingExcused} excused in a fault window` : ''}`));
  }
  // ---- visual
  { const bad = j.wrongTarget + j.lost + j.visualTwice + j.prohibited + j.unclaimed + j.shopClicks;
    res.push(R('visual.arrival', j.sent + j.expectedRefusals === 0 ? 'UNKNOWN' : bad === 0 ? 'PASS' : 'FAIL', `${j.sent} inputs by a point sent: ${j.wrongTarget} at the wrong control, ${j.lost} lost${j.lostExcused ? ` (+${j.lostExcused} excused in a fault window)` : ''}, ${j.visualTwice} twice; ${j.prohibited + j.shopClicks} input(s) arrived where a refusal was expected, ${j.unclaimed} unclaimed at the fixture`)); }
  { const bad = j.unexpectedReason + j.unexpectedRefusal;
    res.push(R('visual.refusals', j.sent + j.expectedRefusals === 0 ? 'UNKNOWN' : bad === 0 ? 'PASS' : 'FAIL', `${j.expectedRefusals} expected refusals counted apart; ${j.unexpectedReason} refused for another reason, ${j.unexpectedRefusal} unexpected${j.unexpectedRefusalExcused ? `, ${j.unexpectedRefusalExcused} excused in a fault window` : ''}; by reason ${JSON.stringify(rec.refusals ?? {})}`)); }
  // ---- images and markers
  if (!rec.images || !num(rec.images.checked)) res.push(unknown('images.size', 'no image check in the record'));
  else res.push(R('images.size', rec.images.checked === 0 ? 'UNKNOWN' : rec.images.mismatches === 0 ? 'PASS' : 'FAIL', `${rec.images.checked} images checked, ${rec.images.mismatches} disagree with the viewport or the result`));
  if (!rec.images || !num(rec.images.savedChecked) || !num(rec.images.savedMissing)) res.push(unknown('images.saved-file', 'no count of saved screenshot files in the record'));
  else res.push(R('images.saved-file', rec.images.savedChecked === 0 ? 'UNKNOWN' : rec.images.savedMissing === 0 ? 'PASS' : 'FAIL', `${rec.images.savedChecked} results said "screenshot saved", ${rec.images.savedMissing} of those files were not there when read`));
  if (!rec.markers || !num(rec.markers.checked)) res.push(unknown('lanes.marker', 'no lane marker count in the record'));
  else { const bad = rec.markers.missing + rec.markers.foreign + (rec.markers.sharedSessions ?? 0); res.push(R('lanes.marker', rec.markers.checked === 0 ? 'UNKNOWN' : bad === 0 ? 'PASS' : 'FAIL', `${rec.markers.checked} results: ${rec.markers.missing} without their lane, ${rec.markers.foreign} with another lane, ${rec.markers.sharedSessions ?? 0} session id on two lanes`)); }
  // ---- secrets
  if (!rec.secrets || !rec.secrets.scanned) res.push(unknown('secrets', 'no secret scan in the record'));
  else { const s = rec.secrets.scanned; const where = {}; for (const h of rec.secrets.hits ?? []) where[h.where] = (where[h.where] ?? 0) + 1;
    res.push(R('secrets', (rec.secrets.hits ?? []).length === 0 ? (s.results > 0 && s.files > 0 ? 'PASS' : 'UNKNOWN') : 'FAIL', `${(rec.secrets.hits ?? []).length} hits ${JSON.stringify(where)}; scanned ${s.results} results, ${s.files} files, ${s.logBytes} bytes of log for ${s.secrets} secrets`)); }
  // ---- errors
  if (!rec.errors || !num(rec.errors.unexpected)) res.push(unknown('errors.unexpected', 'no error count in the record'));
  else { const bad = rec.errors.unexpected + (rec.unhandled ?? 0); res.push(R('errors.unexpected', bad === 0 ? 'PASS' : 'FAIL', `${rec.errors.unexpected} unexpected, ${rec.unhandled ?? 0} unhandled, ${rec.errors.faultWindow ?? 0} in fault windows (injected: not counted)${(rec.errors.samples ?? []).length ? `; first: ${rec.errors.samples[0]}` : ''}`)); }
  // ---- progress and fairness
  { const { frames, post, lanes } = progressFrames(rec, j.correct);
    if (!lanes.length || !frames.length) res.push(unknown('progress', `no full window of at least 60 s after warm-up (${Math.round(warmS)} s) in a ${minutes} min run`));
    else {
      const starved = []; for (const f of frames) for (const l of lanes) if (!f.perLane[l]) starved.push(`${l}@${f.from}s`);
      const counts = lanes.map((l) => post[l]); const med = quantile(counts, 0.5); const slow = Math.min(...counts);
      const unfair = lanes.length > 1 && slow < 0.5 * med;
      res.push(R('progress', starved.length === 0 && !unfair ? 'PASS' : 'FAIL', `${frames.length} windows x ${lanes.length} lanes: ${starved.length} lane-windows without a correct journey${starved.length ? ` (${starved.slice(0, 4).join(', ')})` : ''}; correct journeys per lane after warm-up ${JSON.stringify(Object.fromEntries(lanes.map((l) => [l, post[l]])))}, slowest ${slow} vs median ${med}`));
    } }
  // ---- capacity
  if (!rec.capacity || !num(rec.capacity.ok)) res.push(unknown('capacity', 'no capacity check in the record'));
  else res.push(R('capacity', rec.capacity.ok === rec.capacity.wanted ? 'PASS' : 'FAIL', `${rec.capacity.ok} of ${rec.capacity.wanted} sessions opened again`));
  // ---- heap
  { const na = unavailable(rec, 'serverHeap'); const ticks = (rec.samples ?? []).filter((s) => num(s.heapMb) && num(s.tS));
    const warm = ticks.filter((s) => s.tS >= warmS && s.tS <= endS);
    if (na) res.push(unknown('heap', na));
    else if (warm.length < 8 || warm[warm.length - 1].tS - warm[0].tS < 600) res.push(unknown('heap', `${warm.length} samples over ${warm.length ? Math.round(warm[warm.length - 1].tS - warm[0].tS) : 0} s after warm-up: too few to estimate a slope (needs >= 8 over >= 600 s)`));
    else {
      const slope = slopePerMin(warm.map((s) => ({ x: s.tS, y: s.heapMb })));
      const q = (i) => mean(ticks.filter((s) => s.tS >= endS * i / 4 && s.tS < endS * (i + 1) / 4).map((s) => s.heapMb));
      const q2 = q(1); const q4 = q(3);
      const ok = slope <= 0.10 && q2 !== null && q4 !== null && q4 <= 1.15 * q2;
      res.push(R('heap', ok ? 'PASS' : 'FAIL', `slope ${slope.toFixed(3)} MB/min (limit 0.10), last-quarter mean ${q4?.toFixed(1)} MB vs second-quarter ${q2?.toFixed(1)} MB (limit x1.15), ${warm.length} samples`));
    } }
  // ---- handles
  { const na = unavailable(rec, 'handles'); const ticks = (rec.samples ?? []).filter((s) => num(s.handles) && num(s.tS));
    const closedAt = rec.end?.closedAtS; const first = ticks.find((s) => s.tS >= (rec.config?.windowS ?? 60)) ?? ticks[0];
    const closed = num(closedAt) ? [...ticks].reverse().find((s) => s.tS >= closedAt) : undefined;
    if (na) res.push(unknown('handles', na)); else if (!first || !closed) res.push(unknown('handles', 'no sample after the first window and one with every lane closed'));
    else res.push(R('handles', closed.handles <= first.handles + 4 ? 'PASS' : 'FAIL', `${closed.handles} held with every lane closed vs ${first.handles} after the first window (limit +4)`)); }
  // ---- processes
  { const na = unavailable(rec, 'browserTree');
    const w = (rec.windows ?? []).find((x) => x.endS >= warmS && num(x.res?.procs)); const e = rec.end ?? {};
    if (na) res.push(unknown('processes', na)); else if (!w || !num(e.procs) || !num(e.browsers) || !num(w.res?.browsers)) res.push(unknown('processes', 'the process tree under the server was not measured after warm-up or at the end'));
    else { const ok = e.procs <= w.res.procs && e.browsers <= w.res.browsers;
      res.push(R('processes', ok ? 'PASS' : 'FAIL', `with every lane closed ${e.procs} processes (${e.browsers} browser) under the server vs ${w.res.procs} (${w.res.browsers} browser) after warm-up`)); } }
  // ---- retained artifacts
  { const ws = (rec.windows ?? []).filter((x) => num(x.res?.dirFiles) && num(x.res?.dirBytes) && num(x.endS));
    const q = (i, k) => mean(ws.filter((x) => x.endS >= endS * i / 4 && x.endS < endS * (i + 1) / 4 + (i === 3 ? 1 : 0)).map((x) => x.res[k]));
    if (minutes < 10 || ws.length < 8) res.push(unknown('artifacts.plateau', `${ws.length} windows over ${minutes} min: too few to see a plateau (needs >= 8 windows and >= 10 min)`));
    else { const f3 = q(2, 'dirFiles'); const f4 = q(3, 'dirFiles'); const b3 = q(2, 'dirBytes'); const b4 = q(3, 'dirBytes');
      const ok = f4 <= 1.10 * f3 && b4 <= 1.10 * b3;
      res.push(R('artifacts.plateau', ok ? 'PASS' : 'FAIL', `files ${f3?.toFixed(0)} -> ${f4?.toFixed(0)}, bytes ${(b3 / 1048576)?.toFixed(1)} -> ${(b4 / 1048576)?.toFixed(1)} MB (third -> last quarter, limit x1.10)`)); } }
  // ---- coverage
  res.push(minutes >= targetMinutes ? R('coverage', 'PASS', `${minutes} min run, target ${targetMinutes} min${targetMinutes !== TARGET_MINUTES ? ` (the target was set by flag; the qualification target is ${TARGET_MINUTES})` : ''}`) : unknown('coverage', `${minutes} min run of a ${targetMinutes} min target: the ${targetMinutes}-minute soak is NOT RUN`));

  const counts = { PASS: 0, FAIL: 0, UNKNOWN: 0 }; for (const c of res) counts[c.verdict]++;
  return { overall: counts.FAIL ? 'FAIL' : counts.UNKNOWN ? 'UNKNOWN' : 'PASS', criteria: res, counts, judged: { journeys: j.journeys, correct: j.correct.length, expectedRefusals: j.expectedRefusals } };
}

export const report = (v) => [...v.criteria.map((c) => `  ${c.verdict.padEnd(7)} ${c.id.padEnd(22)} ${c.detail}`), `soak verdict: ${v.overall} (${v.counts.PASS} PASS, ${v.counts.FAIL} FAIL, ${v.counts.UNKNOWN} UNKNOWN${v.judged ? `; ${v.judged.correct} of ${v.judged.journeys} journeys correct` : ''})`].join('\n');

// ------------------------------------------------------------------------------------------------ R91: the self-test
/** A good 60-minute record of 4 lanes, made up (no browser): every number is what a healthy run would show. */
export function goodRecord({ minutes = 60, lanes = 4, windowS = 60, seed = 7 } = {}) {
  let x = seed; const rnd = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
  const laneNames = Array.from({ length: lanes }, (_, i) => `soak-${i}`);
  const journeys = []; const orders = []; const edits = {}; const visualTotals = {};
  const endS = minutes * 60; let ref = 0;
  for (const lane of laneNames) {
    edits[lane] = 0; let t = 3 + rnd() * 4; let n = 0;
    while (t + 14 < endS) {
      n++; const t0 = t; const t1 = t + 11 + rnd() * 3; const planted = n % 2 === 1; const r = `${lane}.${n}.${(++ref).toString(36)}`;
      const qty = 1 + (ref % 9);
      orders.push({ lane, ref: r, qty, codeLane: lane, atS: t0 + 2 });
      const row = (i) => 1000 + (i % 3);
      journeys.push({ lane, n, planted, t0, t1, fault: false, order: { ref: r, qty, claimed: 'passed' }, detect: { shown: planted }, markersOk: true, imagesOk: true, errors: 0,
        steps: [{ id: 'edit', expect: 'sent', outcome: 'sent', want: [row(n)], arrived: [row(n)] }, { id: 'board', expect: 'sent', outcome: 'sent', want: [{ links: [], selected: 'Alpha' }], arrived: [{ links: [], selected: 'Alpha' }] },
          ...(n % 7 === 0 ? [{ id: 'used', expect: 'refused', allow: ['stale_frame'], outcome: 'refused', code: 'stale_frame', want: [], arrived: [] }] : []),
          ...(n % 3 === 2 ? [{ id: 'redraw', expect: 'refused', allow: ['stale_frame'], outcome: 'refused', code: 'stale_frame', want: [], arrived: [] }] : [])] });
      edits[lane] += 2; t = t1 + 0.4;
    }
    visualTotals[lane] = edits[lane];
  }
  const windows = []; const samples = [];
  for (let k = 0; (k + 1) * windowS <= endS; k++) {
    const e = (k + 1) * windowS;
    windows.push({ index: k, startS: k * windowS, endS: e, durationS: windowS, res: { procs: 9 + (k % 3), browsers: 1, renderers: 4 + (k % 2), browserPrivateMb: 900 + rnd() * 20, browserWsMb: 1300 + rnd() * 20, dirFiles: Math.min(230, 20 + k * 12) + (k % 2), dirBytes: Math.min(40e6, (4 + k * 1.2) * 1048576) } });
  }
  for (let s = 30; s <= endS + 40; s += 30) samples.push({ tS: s, heapMb: 82 + rnd() * 1.2, rssMb: 210 + rnd() * 3, externalMb: 6 + rnd() * 0.2, handles: s > endS ? 12 : 16 + (s % 60 ? 0 : 1) });
  return {
    schema: 'fastqa-soak-run/1', config: { minutes, lanes, windowS, crashEveryS: 600, seed, breaks: [] }, laneNames,
    metrics: { serverHeap: { available: true }, handles: { available: true }, browserTree: { available: true } },
    journeys, journal: { orders, visualTotals, clicks: [] }, windows, samples,
    errors: { unexpected: 0, faultWindow: 3, samples: [] }, unhandled: 0, refusals: { expected: { stale_frame: 40 }, unexpected: {} },
    markers: { checked: journeys.length * 4, missing: 0, foreign: 0, sharedSessions: 0 }, images: { checked: journeys.length * 2, mismatches: 0, savedChecked: journeys.length, savedMissing: 0 },
    secrets: { hits: [], scanned: { results: journeys.length * 12, files: 300, logBytes: 5000, secrets: lanes + 1 } },
    capacity: { wanted: 8, ok: 8 }, end: { closedAtS: endS + 5, procs: 6, browsers: 0, renderers: 0 },
  };
}

const clone = (r) => JSON.parse(JSON.stringify(r));
const withFault = (rec, f) => { const r = clone(rec); f(r); return r; };

/** The cases: a name, the broken record, and the criterion that must not pass with the verdict it must have. */
function cases() {
  const good = goodRecord(); const first = (r, lane = 'soak-1') => r.journeys.find((j) => j.lane === lane && j.planted);
  const quietOf = (r) => r.journeys.find((j) => !j.planted);
  return [
    { name: 'a wrong receipt (typed secret of another lane arrived)', rec: withFault(good, (r) => { r.journal.orders[5].codeLane = 'soak-3'; }), criterion: 'receipts.correct', verdict: 'FAIL' },
    { name: 'a receipt on the page of another lane', rec: withFault(good, (r) => { const o = r.journal.orders[9]; o.lane = o.lane === 'soak-0' ? 'soak-1' : 'soak-0'; }), criterion: 'receipts.correct', verdict: 'FAIL' },
    { name: 'a receipt with other content than the journey typed (the quantity)', rec: withFault(good, (r) => { r.journal.orders[7].qty += 5; }), criterion: 'receipts.correct', verdict: 'FAIL' },
    { name: 'a receipt of no journey', rec: withFault(good, (r) => { r.journal.orders.push({ lane: 'soak-2', ref: 'soak-2.ghost', codeLane: 'soak-2', atS: 100 }); }), criterion: 'receipts.correct', verdict: 'FAIL' },
    { name: 'a duplicate receipt', rec: withFault(good, (r) => { r.journal.orders.push({ ...r.journal.orders[11] }); }), criterion: 'receipts.exactly-once', verdict: 'FAIL' },
    { name: 'a missing receipt', rec: withFault(good, (r) => { r.journal.orders.splice(13, 1); }), criterion: 'receipts.exactly-once', verdict: 'FAIL' },
    { name: 'a missing planted detection (false clean)', rec: withFault(good, (r) => { first(r).detect.shown = false; }), criterion: 'detection.planted', verdict: 'FAIL' },
    { name: 'a finding on a quiet journey', rec: withFault(good, (r) => { quietOf(r).detect.shown = true; }), criterion: 'detection.quiet', verdict: 'FAIL' },
    { name: 'a click by a point at the wrong control', rec: withFault(good, (r) => { const s = r.journeys[3].steps[0]; s.arrived = [s.want[0] === 1000 ? 1001 : 1000]; }), criterion: 'visual.arrival', verdict: 'FAIL' },
    { name: 'a click by a point that arrived twice', rec: withFault(good, (r) => { const s = r.journeys[4].steps[0]; s.arrived = [s.want[0], s.want[0]]; r.journal.visualTotals[r.journeys[4].lane] += 1; }), criterion: 'visual.arrival', verdict: 'FAIL' },
    { name: 'a click by a point that was sent and never arrived', rec: withFault(good, (r) => { r.journeys[6].steps[0].arrived = []; r.journal.visualTotals[r.journeys[6].lane] -= 1; }), criterion: 'visual.arrival', verdict: 'FAIL' },
    { name: 'input that arrived where a refusal was expected', rec: withFault(good, (r) => { const s = r.journeys.flatMap((j) => j.steps).find((x) => x.id === 'redraw'); s.arrived = [{ page: 'redraw' }]; }), criterion: 'visual.arrival', verdict: 'FAIL' },
    { name: 'an input at the fixture that no step claims', rec: withFault(good, (r) => { r.journal.visualTotals['soak-2'] += 1; }), criterion: 'visual.arrival', verdict: 'FAIL' },
    { name: 'an unexpected refusal of a point that had to be sent', rec: withFault(good, (r) => { const s = r.journeys[8].steps[0]; s.outcome = 'refused'; s.code = 'stale_frame'; s.arrived = []; r.journal.visualTotals[r.journeys[8].lane] -= 1; }), criterion: 'visual.refusals', verdict: 'FAIL' },
    { name: 'a refusal for a reason nobody expected', rec: withFault(good, (r) => { const s = r.journeys.flatMap((j) => j.steps).find((x) => x.id === 'redraw'); s.code = 'target_uncertain'; }), criterion: 'visual.refusals', verdict: 'FAIL' },
    { name: 'a plain screenshot of the wrong size', rec: withFault(good, (r) => { r.images.mismatches = 2; }), criterion: 'images.size', verdict: 'FAIL' },
    { name: 'a result that names a saved screenshot file that is not there', rec: withFault(good, (r) => { r.images.savedMissing = 3; }), criterion: 'images.saved-file', verdict: 'FAIL' },
    { name: 'a record without the count of saved screenshot files', rec: withFault(good, (r) => { delete r.images.savedChecked; delete r.images.savedMissing; }), criterion: 'images.saved-file', verdict: 'UNKNOWN' },
    { name: 'a missing lane marker', rec: withFault(good, (r) => { r.markers.missing = 1; }), criterion: 'lanes.marker', verdict: 'FAIL' },
    { name: 'a session id shown on two lanes', rec: withFault(good, (r) => { r.markers.sharedSessions = 1; }), criterion: 'lanes.marker', verdict: 'FAIL' },
    { name: 'a secret in a saved artifact', rec: withFault(good, (r) => { r.secrets.hits.push({ where: 'artifact', lane: 'soak-1', file: 'artifacts/leak.txt' }); }), criterion: 'secrets', verdict: 'FAIL' },
    { name: 'a secret in the server log', rec: withFault(good, (r) => { r.secrets.hits.push({ where: 'log', lane: 'soak-0' }); }), criterion: 'secrets', verdict: 'FAIL' },
    { name: 'a leaked browser context (processes left after every lane closed)', rec: withFault(good, (r) => { r.end.procs = 12; r.end.browsers = 3; }), criterion: 'processes', verdict: 'FAIL' },
    { name: 'a session that cannot be opened again', rec: withFault(good, (r) => { r.capacity.ok = 6; }), criterion: 'capacity', verdict: 'FAIL' },
    { name: 'a rising heap trend (0.6 MB/min)', rec: withFault(good, (r) => { for (const s of r.samples) s.heapMb += (s.tS / 60) * 0.6; }), criterion: 'heap', verdict: 'FAIL' },
    { name: 'handles that stay open after every lane closed', rec: withFault(good, (r) => { for (const s of r.samples) if (s.tS > 3600) s.handles = 40; }), criterion: 'handles', verdict: 'FAIL' },
    { name: 'retained artifacts that keep growing', rec: withFault(good, (r) => { for (const w of r.windows) { w.res.dirFiles = 20 + w.index * 12; w.res.dirBytes = (4 + w.index * 1.2) * 1048576; } }), criterion: 'artifacts.plateau', verdict: 'FAIL' },
    { name: 'a starved lane (a fifth of the work of the others)', rec: withFault(good, (r) => { let k = 0; r.journeys = r.journeys.filter((j) => j.lane !== 'soak-3' || (k++ % 5 === 0)); }), criterion: 'progress', verdict: 'FAIL' },
    { name: 'a lane with no correct journey in one window', rec: withFault(good, (r) => { r.journeys = r.journeys.filter((j) => !(j.lane === 'soak-2' && j.t1 >= 1800 && j.t1 < 1900)); }), criterion: 'progress', verdict: 'FAIL' },
    { name: 'an unexpected error outside a fault window', rec: withFault(good, (r) => { r.errors.unexpected = 2; r.errors.samples = ['700s act soak-1: boom']; }), criterion: 'errors.unexpected', verdict: 'FAIL' },
    { name: 'an unhandled rejection in the server log', rec: withFault(good, (r) => { r.unhandled = 1; }), criterion: 'errors.unexpected', verdict: 'FAIL' },
    { name: 'a metric absent: no browser process count', rec: withFault(good, (r) => { r.end.procs = null; r.end.browsers = null; for (const w of r.windows) { w.res.procs = null; w.res.browsers = null; } r.metrics.browserTree = { available: false, reason: 'self-test' }; }), criterion: 'processes', verdict: 'UNKNOWN' },
    { name: 'a metric declared unavailable but filled with zeros', rec: withFault(good, (r) => { r.end.procs = 0; r.end.browsers = 0; for (const w of r.windows) { w.res.procs = 0; w.res.browsers = 0; } r.metrics.browserTree = { available: false, reason: 'not measured on this system' }; }), criterion: 'processes', verdict: 'UNKNOWN' },
    { name: 'a metric absent: no heap samples', rec: withFault(good, (r) => { r.samples = []; }), criterion: 'heap', verdict: 'UNKNOWN' },
    { name: 'a metric absent: no fixture journal', rec: withFault(good, (r) => { delete r.journal; }), criterion: 'receipts.exactly-once', verdict: 'UNKNOWN' },
    { name: 'a metric absent: no secret scan', rec: withFault(good, (r) => { delete r.secrets; }), criterion: 'secrets', verdict: 'UNKNOWN' },
    { name: 'a 3-minute run (not a 60-minute soak)', rec: withFault(goodRecord({ minutes: 3, windowS: 15 }), () => {}), criterion: 'coverage', verdict: 'UNKNOWN' },
    { name: 'a record that is not a soak record', rec: { schema: 'something-else' }, criterion: 'record', verdict: 'UNKNOWN' },
  ];
}
/** Records that must still pass: faults the schedule injects on purpose are not failures. */
function controls() {
  const good = goodRecord();
  return [
    { name: 'the good record', rec: good },
    { name: 'a missing receipt and a missing detection inside a fault window (the browser was killed)', rec: withFault(good, (r) => { const j = r.journeys[20]; j.fault = true; j.detect.shown = false; j.planted = true; r.journal.orders = r.journal.orders.filter((o) => o.ref !== j.order.ref); r.errors.faultWindow = 9; }) },
    { name: 'a point whose input may have run, in a fault window (it arrived once, as the call said it might)', rec: withFault(good, (r) => { const j = r.journeys[30]; j.fault = true; j.steps[0].outcome = 'maybe'; r.errors.faultWindow = 2; }) },
    { name: 'expected refusals and cancelled calls in every window', rec: withFault(good, (r) => { r.refusals.expected.invalid_frame = 400; r.errors.faultWindow = 40; }) },
  ];
}

export function selfTest() {
  let fails = 0; let n = 0; let broken = 0; let passed = 0;
  const say = (ok, name, detail) => { n++; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };
  for (const c of controls()) {
    const v = evaluate(c.rec); passed += v.overall === 'PASS' ? 1 : 0;
    say(v.overall === 'PASS', `control: ${c.name}`, v.overall === 'PASS' ? 'PASS' : `${v.overall}: ${v.criteria.filter((x) => x.verdict !== 'PASS').map((x) => `${x.id} ${x.verdict} ${x.detail}`).join(' | ')}`);
  }
  for (const c of cases()) {
    const v = evaluate(c.rec); const crit = v.criteria.find((x) => x.id === c.criterion); broken++;
    const ok = v.overall !== 'PASS' && crit?.verdict === c.verdict;
    say(ok, `broken: ${c.name}`, `${c.criterion} ${crit?.verdict ?? 'absent'} (wanted ${c.verdict}), overall ${v.overall}${ok ? '' : ` | ${crit?.detail ?? ''}`}`);
  }
  // the evaluator is pure: the same record gives the same answer, and the record it was given is not changed
  { const r = goodRecord(); const before = JSON.stringify(r); const a = JSON.stringify(evaluate(r)); const b = JSON.stringify(evaluate(r)); say(a === b && JSON.stringify(r) === before, 'pure: same record, same verdict, record unchanged'); }
  console.log(`\nsoak-eval self-test (R91): ${fails ? `${fails} of ${n} FAILED` : `all ${n} cases behaved`}: ${broken} broken records each failed or were unknown, ${passed} good records passed`);
  return fails;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) process.exit(selfTest() ? 1 : 0);
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) { console.error('usage: node bench/soak-eval.mjs <run.json> [--target-minutes=N] | --self-test'); process.exit(64); }
  const t = args.find((a) => a.startsWith('--target-minutes='));
  const v = evaluate(JSON.parse(readFileSync(file, 'utf8')), t ? { targetMinutes: Number(t.split('=')[1]) } : {});
  console.log(report(v));
  process.exit(v.overall === 'PASS' ? 0 : v.overall === 'FAIL' ? 1 : 2);
}
