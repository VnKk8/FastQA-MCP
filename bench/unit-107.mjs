// Contract engine review findings FQA-25 to FQA-29 (1.0.7): limits, Swagger media types, the shared cache, indexed lookup.
// No browser. Run: npm run build && node --test bench/unit-107.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'yaml';
import { loadContracts } from '../dist/contract/openapi.js';
import { genContract, requestPath, validBody } from './contract-gen.mjs';

const ORIGIN = 'http://shop.example.test';
const CANARY = 'CANARY-KEY-5521';
const info = { title: 't', version: '1' };
const rec = (method, p, status, o = {}) => ({ method, origin: ORIGIN, path: p, status, contentType: 'application/json', firstParty: true, ...o });
const okResponses = { 200: { description: 'ok' } };
const json = (schema) => ({ 'application/json': { schema } });
const paths = (n, prefix = '/r') => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, { get: { responses: okResponses } }]));

function project(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'fq-107-'));
  const base = path.join(root, '.fastqa');
  mkdirSync(base, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(base, name), typeof content === 'string' ? content : JSON.stringify(content));
  return { root, base };
}
const one = (document, contract = {}, name = 'api.json') => {
  const { base } = project({ [name]: document });
  return loadContracts([{ spec: name, ...contract }], base);
};
const lstatOk = (p) => { try { lstatSync(p); return true; } catch { return false; } };
/** Counts RegExp tests while fn runs: the work a lookup does. */
function regexTests(fn) {
  const orig = RegExp.prototype.test; let n = 0;
  RegExp.prototype.test = function (s) { n++; return orig.call(this, s); };
  try { fn(); } finally { RegExp.prototype.test = orig; }
  return n;
}

// ---------------------------------------------------------------- FQA-27: explicit limits, never a contract used in part

test('FQA-27: exactly 5,000 operations load; one more rejects the contract instead of cutting it', () => {
  const at = one({ openapi: '3.0.3', info, paths: paths(5000) });
  assert.deepEqual(at.warnings, []);
  assert.equal(at.checker.specs[0].ops.length, 5000);
  assert.equal(at.checker.checkResponse(rec('GET', '/r4999', 200)).matched, true);
  // a path item with eight methods that crosses the limit: no overshoot, no partial index
  const multi = Object.fromEntries(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'].map((m) => [m, { responses: okResponses }]));
  const over = one({ openapi: '3.0.3', info, paths: { ...paths(4999), '/multi': multi } });
  assert.ok(!over.checker, 'no checker');
  assert.deepEqual(over.warnings, ['contract "api.json": more than 5000 operations']);
  assert.deepEqual(over.unavailable, [{ spec: 'api.json', reason: 'more than 5000 operations' }]);
  // OpenAPI 3.2 additional operations count too
  const extra = one({ openapi: '3.2.0', info, paths: { ...paths(4999), '/x': { get: { responses: okResponses }, additionalOperations: { PURGE: { responses: okResponses } } } } });
  assert.ok(!extra.checker, 'no checker');
  assert.match(extra.warnings[0], /more than 5000 operations/);
});

test('FQA-27: a request is never checked against the wrong operation because a cut dropped the right one', () => {
  // 1.0.6 kept /orders/{id} and silently dropped /orders/summary (past the limit): the summary was checked against {id}
  const byId = { get: { responses: { 200: { description: 'one', content: json({ type: 'object', required: ['id'] }) } } } };
  const summary = { get: { responses: { 200: { description: 'sum', content: json({ type: 'object', required: ['total'] }) } } } };
  const r = one({ openapi: '3.0.3', info, paths: { '/orders/{id}': byId, ...paths(5000), '/orders/summary': summary } });
  assert.ok(!r.checker, 'no checker');
  assert.match(r.warnings[0], /more than 5000 operations/);
});

test('FQA-27: a path item behind a remote $ref blocks its path: not evaluated, never matched to a sibling template', () => {
  const byId = { get: { responses: { 200: { description: 'one', content: json({ type: 'object', required: ['id'] }) } } } };
  const { checker, warnings } = one({ openapi: '3.0.3', info, paths: { '/orders/{id}': byId, '/orders/summary': { $ref: 'https://specs.example.test/other.yaml#/paths/summary' } } });
  assert.deepEqual(warnings, []);
  const blocked = { matched: true, issues: [], notEvaluated: 'remote $ref is not resolved' };
  assert.deepEqual(checker.checkResponse(rec('GET', '/orders/summary', 200)), blocked);
  assert.deepEqual(checker.checkResponse(rec('POST', '/orders/summary', 201)), blocked);
  assert.equal(checker.wantsBody(rec('GET', '/orders/summary', 200)), false);
  assert.deepEqual(checker.checkBody(rec('GET', '/orders/summary', 200), { total: 1 }), blocked);
  // the template still applies to its own paths
  assert.equal(checker.checkBody(rec('GET', '/orders/7', 200), {}).issues[0].kind, 'schema');
});

test('FQA-27: a document over the node or depth limit is rejected before any conversion, with the reason', () => {
  // 1.0.6 stopped converting after 200,000 nodes: a late x-nullable stayed and null was reported as a schema violation
  const late = { swagger: '2.0', info, produces: ['application/json'], 'x-filler': null,
    paths: { '/thing': { get: { responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Z' } } } } } },
    definitions: { Z: { type: 'object', properties: { name: { type: 'string', 'x-nullable': true } } } } };
  // a realistic large document (300,000 nodes, the old limit was 200,000) is converted completely
  const big = JSON.stringify(late).replace('"x-filler":null', `"x-filler":[${'{},'.repeat(299_999)}{}]`);
  const ok = one(big);
  assert.deepEqual(ok.warnings, []);
  assert.deepEqual(ok.checker.checkBody(rec('GET', '/thing', 200), { name: null }).issues, []);
  assert.match(ok.checker.checkBody(rec('GET', '/thing', 200), { name: 5 }).issues[0].message, /\/name must be string/); // the vocabulary is complete too
  // over the limit: rejected, not half converted
  const huge = JSON.stringify(late).replace('"x-filler":null', `"x-filler":[${'[],'.repeat(1_000_000)}[]]`);
  const over = one(huge);
  assert.ok(!over.checker, 'no checker');
  assert.deepEqual(over.warnings, ['contract "api.json": more than 1000000 nodes']);
  // nesting: a realistic depth loads, a pathological one is refused with a reason (1.0.6: a stack overflow message)
  const nest = (depth) => { let s = '{}'; for (let i = 0; i < depth; i++) s = `{"type":"array","items":${s}}`; return `{"openapi":"3.0.3","info":{"title":"t","version":"1"},"paths":{"/x":{"get":{"responses":{"200":{"description":"d","content":{"application/json":{"schema":${s}}}}}}}}}`; };
  assert.deepEqual(one(nest(40)).warnings, []);
  assert.deepEqual(one(nest(20_000)).warnings, ['contract "api.json": nested more than 200 levels']);
  // YAML nested beyond what the parser accepts: a bounded warning with a line number, no content
  const deepYaml = `openapi: 3.0.3\ninfo: {title: t, version: "1"}\npaths: {/x: {get: {responses: {"200": {description: d, content: {application/json: {schema: ${'['.repeat(2000)}${']'.repeat(2000)}}}}}}}}\n`;
  assert.match(one(deepYaml, {}, 'api.yaml').warnings[0], /^contract "api\.yaml": YAML is nested too deeply \(line 3\)$/);
});

test('FQA-27: one unusable contract next to a valid one: the valid one works, the other is listed as unavailable', () => {
  const { base } = project({ 'good.json': { openapi: '3.0.3', info, paths: { '/ok': { get: { responses: okResponses } } } }, 'bad.yaml': 'openapi: [' });
  const { checker, warnings, unavailable } = loadContracts([{ spec: 'bad.yaml' }, { spec: 'good.json' }, { spec: 'gone.json' }], base);
  assert.equal(checker.checkResponse(rec('GET', '/ok', 200)).matched, true);
  assert.equal(warnings.length, 2);
  assert.deepEqual(unavailable.map((u) => u.spec), ['bad.yaml', 'gone.json']);
  assert.match(unavailable[0].reason, /^not valid YAML/);
  assert.equal(unavailable[1].reason, 'file not found in the fastqa or project directory');
  // nothing configured: nothing unavailable, no checker
  assert.deepEqual(loadContracts([], base), { warnings: [], unavailable: [] });
});

// ---------------------------------------------------------------- FQA-29: Swagger media types without a schema

test('FQA-27: a remote path item blocks only its own contract; a later contract that defines the path still checks it', () => {
  const byId = (required) => ({ get: { responses: { 200: { description: 'one', content: json({ type: 'object', required: [required] }) } } } });
  const { base } = project({
    'gateway.json': { openapi: '3.0.3', info, paths: { '/users/{id}': { $ref: 'https://specs.example.test/users.yaml#/paths/~1users~1{id}' }, '/health': { $ref: 'https://specs.example.test/ops.yaml#/health' } } },
    'users.json': { openapi: '3.0.3', info, paths: { '/users/{id}': byId('name') } },
  });
  const { checker, warnings } = loadContracts([{ spec: 'gateway.json' }, { spec: 'users.json' }], base);
  assert.deepEqual(warnings, ['contract "gateway.json": no operations found (2 path items behind a remote $ref, which is not resolved)']);
  // 1.0.6 skipped the remote item, so users.json checked the path; it still does
  assert.match(checker.checkBody(rec('GET', '/users/7', 200), {}).issues[0].message, /required property 'name'/);
  // a path that only the remote item knows stays "not evaluated"
  assert.deepEqual(checker.checkResponse(rec('GET', '/health', 200)), { matched: true, issues: [], notEvaluated: 'remote $ref is not resolved' });
});

test('FQA-27: a contract whose path items are all remote says so when it is loaded', () => {
  const r = one({ openapi: '3.0.3', info, paths: { '/users': { $ref: 'https://specs.example.test/paths/users.yaml' }, '/orders': { $ref: 'https://specs.example.test/paths/orders.yaml' } } });
  assert.deepEqual(r.warnings, ['contract "api.json": no operations found (2 path items behind a remote $ref, which is not resolved)']);
  assert.ok(r.checker);
});

test('FQA-29: Swagger redirects without a schema declare no media type', () => {
  const { checker } = one({ swagger: '2.0', info, produces: ['application/json'],
    paths: { '/old': { get: { responses: { 301: { description: 'moved' }, 302: { description: 'found' }, 200: { description: 'ok' } } } } } });
  const media = (status, contentType) => checker.checkResponse(rec('GET', '/old', status, { contentType })).issues.filter((i) => i.kind === 'media').length;
  assert.equal(media(302, 'text/plain; charset=utf-8'), 0);
  assert.equal(media(301, 'text/html'), 0);
  assert.equal(media(200, 'text/html'), 1); // a 200 without a schema still keeps its declared media type
});

test('FQA-29: Swagger responses without a JSON schema keep their declared media types; the body is never read for them', () => {
  const sharedGone = { $ref: '#/responses/Gone' };
  const { checker, warnings } = one({
    swagger: '2.0', info, produces: ['application/json'],
    paths: {
      '/report': { get: { produces: ['application/pdf'], responses: { 200: { description: 'a pdf', schema: { type: 'file' } }, 410: sharedGone } } },
      '/xml': { get: { produces: ['application/xml'], responses: { 200: { description: 'no schema' } } } },
      '/inherit': { get: { responses: { 200: { description: 'global produces' }, 410: sharedGone } } },
      '/none': { get: { produces: [], responses: { 200: { description: 'explicitly nothing declared' } } } },
      '/items/{id}': { delete: { responses: { 204: { description: 'gone' } } }, head: { responses: { 200: { description: 'exists' } } } },
    },
    responses: { Gone: { description: 'gone, no schema' } },
  });
  assert.deepEqual(warnings, []);
  const media = (r) => checker.checkResponse(r).issues.filter((i) => i.kind === 'media').map((i) => i.expected);
  // a file response: the declared PDF is checked, an HTML error page is a media candidate; no body read either way
  assert.deepEqual(media(rec('GET', '/report', 200, { contentType: 'text/html; charset=utf-8' })), ['one of application/pdf']);
  assert.deepEqual(media(rec('GET', '/report', 200, { contentType: 'application/pdf' })), []);
  assert.equal(checker.wantsBody(rec('GET', '/report', 200, { contentType: 'text/html' })), false);
  assert.equal(checker.wantsBody(rec('GET', '/report', 200, { contentType: 'application/pdf' })), false);
  // a response without a schema: operation produces, then the global one; the explicit empty list declares nothing
  assert.deepEqual(media(rec('GET', '/xml', 200, { contentType: 'text/html' })), ['one of application/xml']);
  assert.deepEqual(media(rec('GET', '/xml', 200, { contentType: 'application/xml; charset=utf-8' })), []);
  assert.deepEqual(media(rec('GET', '/inherit', 200, { contentType: 'text/html' })), ['one of application/json']);
  assert.deepEqual(media(rec('GET', '/none', 200, { contentType: 'text/html' })), []);
  assert.equal(checker.wantsBody(rec('GET', '/inherit', 200)), false); // JSON declared, but no schema to check
  // a shared response gets the media types of the operation that uses it
  assert.deepEqual(media(rec('GET', '/report', 410, { contentType: 'application/pdf' })), []);
  assert.deepEqual(media(rec('GET', '/report', 410, { contentType: 'application/json' })), ['one of application/pdf']);
  assert.deepEqual(media(rec('GET', '/inherit', 410, { contentType: 'application/pdf' })), ['one of application/json']);
  // responses without a body (204, HEAD) and an absent Content-Type are never a media candidate
  assert.deepEqual(media(rec('DELETE', '/items/7', 204, { contentType: undefined })), []);
  assert.deepEqual(media(rec('DELETE', '/items/7', 204, { contentType: 'text/html' })), []);
  assert.deepEqual(media(rec('HEAD', '/items/7', 200, { contentType: 'text/html' })), []);
  assert.deepEqual(media(rec('GET', '/report', 200, { contentType: undefined })), []);
});

// ---------------------------------------------------------------- FQA-26 / FQA-28: a bounded, correct shared cache

const small = (type) => ({ openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content: json({ type }) } } } } } });
const kind = (checker) => (checker.checkBody(rec('GET', '/x', 200), { k: 1 }).issues.length ? 'not object' : 'object');

test('FQA-26: the cache is bounded; an evicted contract stays whole for the sessions that opened it', () => {
  const { base } = project({ 'c.json': small('object') });
  const first = loadContracts([{ spec: 'c.json', basePath: '/b0' }], base).checker;
  const opened = [first];
  for (let i = 1; i < 40; i++) opened.push(loadContracts([{ spec: 'c.json', basePath: `/b${i}` }], base).checker);
  // the oldest configuration was evicted: reopening parses again; the latest is still a hit
  assert.notEqual(loadContracts([{ spec: 'c.json', basePath: '/b0' }], base).checker.specs[0], first.specs[0]);
  assert.equal(loadContracts([{ spec: 'c.json', basePath: '/b39' }], base).checker.specs[0], opened[39].specs[0]);
  // a checker opened before the eviction still checks with its own contract
  assert.equal(first.checkResponse(rec('GET', '/b0/x', 200)).matched, true);
  assert.equal(first.checkBody(rec('GET', '/b0/x', 200), []).issues[0].kind, 'schema');
  // a configuration in constant use is never evicted by the others
  const hot = loadContracts([{ spec: 'c.json' }], base).checker.specs[0];
  for (let i = 0; i < 40; i++) { loadContracts([{ spec: 'c.json', basePath: `/n${i}` }], base); assert.equal(loadContracts([{ spec: 'c.json' }], base).checker.specs[0], hot); }
});

test('FQA-26: the cache is bounded by source size too', () => {
  // five documents of 4 MB each: fewer entries than the entry limit, more bytes than the size budget
  const big = JSON.stringify({ ...genContract({ ops: 50 }), info: { title: 't', version: '1', description: 'x'.repeat(4_000_000) } });
  const names = Array.from({ length: 5 }, (_, i) => `big${i}.json`);
  const { base } = project(Object.fromEntries(names.map((n) => [n, big])));
  const first = loadContracts([{ spec: names[0] }], base).checker.specs[0];
  for (const n of names.slice(1)) loadContracts([{ spec: n }], base);
  assert.notEqual(loadContracts([{ spec: names[0] }], base).checker.specs[0], first); // 5 × 4 MB is over the budget
  assert.equal(loadContracts([{ spec: names[4] }], base).checker.specs[0], loadContracts([{ spec: names[4] }], base).checker.specs[0]);
});

test('FQA-28: a same-size rewrite with the old modification time is still seen; an old session keeps its version', () => {
  const { base } = project({ 'c.json': small('object') });
  const f = path.join(base, 'c.json');
  const t = new Date('2026-06-01T10:00:00.000Z');
  utimesSync(f, t, t);
  const before = loadContracts([{ spec: 'c.json' }], base).checker;
  assert.equal(kind(before), 'object');
  writeFileSync(f, JSON.stringify(small('string'))); // "object" and "string": the same size
  utimesSync(f, t, t);
  assert.equal(statSync(f).size, JSON.stringify(small('object')).length);
  const after = loadContracts([{ spec: 'c.json' }], base).checker;
  assert.equal(kind(after), 'not object');
  assert.equal(kind(before), 'object'); // snapshot at open: the earlier session is unchanged
});

test('FQA-28: an atomic replacement, a delete and recreate, and an invalid then valid file are all seen', () => {
  const { base } = project({ 'c.json': small('object') });
  const f = path.join(base, 'c.json');
  const t = new Date('2026-06-01T10:00:00.000Z');
  utimesSync(f, t, t);
  assert.equal(kind(loadContracts([{ spec: 'c.json' }], base).checker), 'object');
  // write elsewhere, rename over (what editors and generators do), same size and time
  writeFileSync(path.join(base, 'tmp.json'), JSON.stringify(small('string')));
  utimesSync(path.join(base, 'tmp.json'), t, t);
  renameSync(path.join(base, 'tmp.json'), f);
  assert.equal(kind(loadContracts([{ spec: 'c.json' }], base).checker), 'not object');
  // deleted: a warning, no stale checker
  rmSync(f);
  const gone = loadContracts([{ spec: 'c.json' }], base);
  assert.ok(!gone.checker, 'no checker');
  assert.match(gone.warnings[0], /file not found/);
  // recreated invalid: a warning, no stale success; then valid again: recovered
  writeFileSync(f, '{"openapi": "3.0.3", ');
  const broken = loadContracts([{ spec: 'c.json' }], base);
  assert.ok(!broken.checker, 'no checker');
  assert.match(broken.warnings[0], /not valid JSON/);
  assert.match(loadContracts([{ spec: 'c.json' }], base).warnings[0], /not valid JSON/); // the same file, the same answer
  writeFileSync(f, JSON.stringify(small('object')));
  assert.equal(kind(loadContracts([{ spec: 'c.json' }], base).checker), 'object');
});

test('FQA-28: a linked directory that is retargeted is seen; one that leaves the allowed directories is refused, cached or not', (t) => {
  // a directory link (a junction on Windows, which needs no privilege): the contract is reached through it
  const { base, root } = project({});
  for (const [d, type] of [['a', 'object'], ['b', 'string']]) { mkdirSync(path.join(base, d)); writeFileSync(path.join(base, d, 'c.json'), JSON.stringify(small(type))); }
  const link = path.join(base, 'current');
  // removes the link itself, never what it points to (a junction is removed with rmdir on Windows)
  const unlink = () => { if (!existsSync(link) && !lstatOk(link)) return; try { unlinkSync(link); } catch { rmdirSync(link); } };
  const point = (target) => { unlink(); symlinkSync(target, link, 'junction'); };
  try { point(path.join(base, 'a')); } catch (e) { t.skip(`links not available here (${e.code})`); return; }
  const t0 = new Date('2026-06-01T10:00:00.000Z');
  for (const d of ['a', 'b']) utimesSync(path.join(base, d, 'c.json'), t0, t0); // same size, same time: only the file differs
  assert.equal(kind(loadContracts([{ spec: 'current/c.json' }], base).checker), 'object');
  point(path.join(base, 'b'));
  assert.equal(kind(loadContracts([{ spec: 'current/c.json' }], base).checker), 'not object');
  const outside = mkdtempSync(path.join(tmpdir(), 'fq-107-outside-'));
  writeFileSync(path.join(outside, 'c.json'), JSON.stringify(small('object')));
  point(outside);
  const refused = loadContracts([{ spec: 'current/c.json' }], base);
  assert.ok(!refused.checker, 'no checker');
  assert.match(refused.warnings[0], /resolves outside the allowed directory/);
  unlink(); rmSync(outside, { recursive: true, force: true });
});

test('FQA-26: sessions sharing one compiled schema get independent results, and no response key is kept or shown', () => {
  const strict = { openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content: json({ $ref: '#/components/schemas/Node' }) } } } } },
    components: { schemas: { Node: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'integer' }, child: { $ref: '#/components/schemas/Node' } } } } } };
  const { base } = project({ 'c.json': strict });
  const lanes = Array.from({ length: 8 }, () => loadContracts([{ spec: 'c.json' }], base).checker);
  assert.ok(lanes.every((c) => c.specs[0] === lanes[0].specs[0])); // one shared contract
  const results = [];
  for (let round = 0; round < 3; round++) {
    lanes.forEach((c, i) => {
      const bad = i % 2 === 0;
      const body = bad ? { id: 1, [`${CANARY}-${i}`]: 'secret', child: { id: 'x', [`${CANARY}-n${i}`]: 1 } } : { id: i, child: { id: i + 1 } };
      const out = c.checkBody(rec('GET', '/x', 200), body);
      results.push([bad, out.issues.length]);
      assert.ok(!JSON.stringify(out).includes(CANARY), 'no response key in a result');
    });
  }
  assert.ok(results.every(([bad, n]) => (bad ? n === 1 : n === 0)), JSON.stringify(results));
  // the last check of all fails, so its errors would still be on the validator
  assert.equal(lanes[1].checkBody(rec('GET', '/x', 200), { id: 1, [CANARY]: 'last' }).issues.length, 1);
  // after the checks, no compiled function of the shared contract holds errors of the last response: the validator and
  // every function Ajv compiled for a referenced schema (each keeps its own `.errors`, which name response keys)
  const spec = lanes[0].specs[0];
  const fns = [...spec.validators.values()].map((v) => v.validate).filter(Boolean);
  const envs = [spec.ajv.schemas['fastqa-contract'], ...fns.map((f) => f.schemaEnv)].filter(Boolean);
  for (const env of envs) for (const r of Object.values(env.refs ?? {})) if (typeof r?.validate === 'function') fns.push(r.validate);
  assert.ok(fns.length >= 2, `the recursive schema is compiled into functions of its own (${fns.length})`);
  for (const f of fns) {
    assert.equal(f.errors ?? null, null);
    assert.ok(!JSON.stringify(f.errors ?? null).includes(CANARY));
  }
});

test('FQA-26: a configuration with more contracts than the cache holds is still reused whole', () => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`c${i}.json`, small('object')]));
  const { base } = project(files);
  const config = Object.keys(files).map((spec) => ({ spec, basePath: `/${spec}` }));
  const first = loadContracts(config, base).checker.specs;
  const second = loadContracts(config, base).checker.specs;
  assert.equal(second.length, 12);
  second.forEach((s, i) => assert.equal(s, first[i], `contract ${i} parsed again`));
  // over the size budget within one configuration: five 4 MB documents
  const big = JSON.stringify({ ...genContract({ ops: 50 }), info: { title: 't', version: '1', description: 'x'.repeat(4_000_000) } });
  const b = project(Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`big${i}.json`, big])));
  const cfg = Array.from({ length: 5 }, (_, i) => ({ spec: `big${i}.json` }));
  const one = loadContracts(cfg, b.base).checker.specs;
  loadContracts(cfg, b.base).checker.specs.forEach((s, i) => assert.equal(s, one[i], `big contract ${i} parsed again`));
});

// ---------------------------------------------------------------- FQA-25: indexed lookup, same answers as the ordered scan

/**
 * The matcher as a test oracle only, by ordered scans (no index): within a spec, the first operation in sorted order (the
 * 1.0.6 rule). Across specs (1.0.7, FQA-43): specs bound to the request's origin first, then unbound ones for first-party
 * requests; in a tier the most specific match (fewer parameters, then longer template); two specs matching equally are
 * ambiguous. Blockers ('*', an unresolved path item) end the search in their own spec and answer only when nothing else
 * in the tier matches.
 */
function oracle(checker, r) {
  const cmp = (a, b) => a.params - b.params || b.template.length - a.template.length;
  for (const bound of [true, false]) {
    let best; let tie; let blocked;
    for (const spec of checker.specs) {
      if (bound ? !spec.origin || spec.origin !== r.origin : spec.origin || !r.firstParty) continue;
      const op = spec.ops.find((o) => (o.method === r.method.toLowerCase() || o.method === '*') && o.regex.test(r.path));
      if (!op) continue;
      if (op.unresolved) { if (!blocked || cmp(op, blocked.op) < 0) blocked = { spec, op }; continue; }
      if (best?.spec === spec) continue;
      const d = best ? cmp(op, best.op) : -1;
      if (d < 0) { best = { spec, op }; tie = undefined; } else if (d === 0) tie ??= spec;
    }
    if (blocked && (!best || cmp(blocked.op, best.op) < 0)) return blocked;
    if (best) return { ...best, ambiguous: !!tie };
  }
  return undefined;
}

test('FQA-25: indexed lookup returns the same operation as the ordered scan, for every kind of path', () => {
  const tpl = [
    '/orders', '/orders/', '/orders/{id}', '/orders/latest', '/orders/{id}/items', '/orders/{id}/items/{item}', '/orders/latest/items/{item}',
    '/files/*', '/files/{name}.json', '/files/report.json', '/a/:id', '/a/b', '/docs/**', '/docs/intro', '/Mixed/Case', '/x.y', '/x/{y}',
    '/sp ace', '/enc%20oded', '/q', '/q/{a}/{b}', '/q/{a}/fixed', '/q/fixed/{b}', '/deep/{a}/{b}/{c}', '/deep/x/y/z',
  ];
  const methods = ['get', 'post', 'delete', 'query'];
  const pathsDoc = {};
  tpl.forEach((p, i) => { pathsDoc[p] = Object.fromEntries(methods.filter((_, k) => (i + k) % 3 !== 0).map((m) => [m, { responses: okResponses }])); });
  pathsDoc['/blocked/x'] = { $ref: 'https://specs.example.test/remote.yaml#/x' };
  pathsDoc['/blocked/{id}'] = { get: { responses: okResponses } };
  pathsDoc['/cust'] = { get: { responses: okResponses }, additionalOperations: { PURGE: { responses: okResponses } } };
  const { base } = project({
    'a.json': { openapi: '3.2.0', info, servers: [{ url: '/v1' }], paths: pathsDoc },
    'b.json': { openapi: '3.0.3', info, paths: { '/v1/orders/{id}': { get: { responses: okResponses } }, '/v1/other': { get: { responses: okResponses } } } },
    'c.json': { openapi: '3.0.3', info, paths: { '/v1/orders/latest': { get: { responses: okResponses } } } },
  });
  const { checker } = loadContracts([{ spec: 'a.json' }, { spec: 'b.json', origin: 'http://bound.example.test' }, { spec: 'c.json' }], base);
  const requests = [];
  for (const p of tpl) for (const v of [p, p + '/', p.replace(/\{[^}]+\}/g, '42'), p.replace(/\{[^}]+\}/g, 'x/y'), p.replace('*', 'a.b'), p.toLowerCase(), p.toUpperCase()]) requests.push('/v1' + v);
  requests.push('/v1', '/v1/', '/v1//orders', '/v1/orders//', '/v1/docs/a/b/c', '/v1/files/a/b', '/v1/blocked/x', '/v1/blocked/y', '/v1/cust', '/nope', '/v1/q//b', '/v1/orders/latest');
  let compared = 0;
  for (const p of requests) for (const m of ['GET', 'POST', 'DELETE', 'QUERY', 'PURGE', 'PATCH']) {
    for (const o of [{}, { origin: 'http://bound.example.test' }, { firstParty: false }, { firstParty: false, origin: 'http://bound.example.test' }]) {
      const r = rec(m, p, 200, o);
      const want = oracle(checker, r); const got = checker.find(r);
      assert.equal(got?.op, want?.op, `${m} ${p} ${JSON.stringify(o)}`);
      assert.equal(got?.spec, want?.spec, `${m} ${p} ${JSON.stringify(o)}`);
      assert.equal(!!got?.notEvaluated?.startsWith('matched equally'), !!want?.ambiguous, `${m} ${p} ${JSON.stringify(o)}`);
      compared++;
    }
  }
  assert.ok(compared > 3000);
});

test('FQA-25: an exact path is found without scanning the contract; a template scans its own method only', () => {
  const { base } = project({ 'big.json': genContract({ ops: 5000, style: 'mixed' }) });
  const { checker } = loadContracts([{ spec: 'big.json' }], base);
  const literal = rec('GET', requestPath('mixed', 2498, '/v1'), 200);
  assert.match(literal.path, /\/items$/);
  assert.ok(regexTests(() => assert.equal(checker.checkResponse(literal).matched, true)) <= 2);
  // a templated path: at most the templated GET operations, never every operation of the document
  const templated = rec('GET', requestPath('mixed', 2499, '/v1'), 200);
  const n = regexTests(() => assert.equal(checker.checkResponse(templated).matched, true));
  assert.ok(n <= 1250, `${n} regex tests`);
});

test('FQA-25: one response is matched once across its status, body questions and schema check; never across sessions', () => {
  const { base } = project({ 'big.json': genContract({ ops: 2500, style: 'template' }) });
  const a = loadContracts([{ spec: 'big.json' }], base).checker;
  const r = rec('GET', requestPath('template', 1200, '/v1'), 200);
  a.checkBody(rec('GET', r.path, 200), validBody(1200)); // compiles the validator first: compiling is not matching
  const once = regexTests(() => a.checkResponse(r));
  const rest = regexTests(() => { a.wantsBody(r); a.wantsBody(r); a.checkBody(r, validBody(1200)); });
  assert.ok(once > 100, `${once}`);
  assert.equal(rest, 0);
  // the status is read when asked: a record without a status first, then with one, is judged on its final status
  const pending = rec('GET', requestPath('template', 7, '/v1'), undefined);
  assert.deepEqual(a.checkResponse(pending), { matched: true, issues: [] });
  pending.status = 418;
  assert.equal(a.checkResponse(pending).issues[0].kind, 'status');
  // two records for the same route are matched on their own fields; another session matches again
  const other = rec('GET', requestPath('template', 1201, '/v1'), 200);
  assert.ok(regexTests(() => a.checkResponse(other)) > 0);
  const b = loadContracts([{ spec: 'big.json' }], base).checker;
  assert.ok(regexTests(() => b.checkResponse(r)) > 0);
  // a record whose path changes is matched again, not answered from the memo
  r.path = requestPath('template', 3, '/v1');
  assert.match(a.checkBody(r, { id: 'x' }).issues[0].expected, /\/api\/res3\/\{id\}/);
});
