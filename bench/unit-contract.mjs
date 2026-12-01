// Unit tests of the OpenAPI contract checker (src/contract/openapi.ts). No browser: pure functions over request records.
// Run: npm run build && node --test bench/unit-contract.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'yaml';
import { loadContracts } from '../dist/contract/openapi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');
const ORIGIN = 'http://shop.example.test';
const CANARY = 'CANARY-VALUE-7731';

/** A request record with the fields the checker reads. */
const rec = (method, p, status, o = {}) => ({ method, origin: ORIGIN, path: p, status, contentType: 'application/json', firstParty: true, ...o });
const shop = () => loadContracts([{ spec: 'openapi-shop.json' }], FIXTURES);

/** Writes documents into a fresh project: <tmp>/.fastqa is the fastqa dir, <tmp> is the project root. */
function project(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'fq-contract-'));
  const base = path.join(root, '.fastqa');
  mkdirSync(base, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const f = path.join(base, name);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return { root, base };
}
/** A minimal OpenAPI document with one GET operation whose 200 response has `schema`. */
const doc = (schema, extra = {}) => ({
  openapi: '3.0.3', info: { title: 't', version: '1' },
  paths: { '/thing': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema } } } } } } },
  ...extra,
});
const one = (document, contract = {}) => {
  const { base } = project({ 'api.json': document });
  return loadContracts([{ spec: 'api.json', ...contract }], base);
};

test('the shop fixture loads without warnings', () => {
  const { checker, warnings } = shop();
  assert.deepEqual(warnings, []);
  assert.ok(checker);
});

test('a documented status with a matching body passes', () => {
  const { checker } = shop();
  const r = rec('POST', '/api/orders', 201);
  const res = checker.checkResponse(r);
  assert.equal(res.matched, true);
  assert.deepEqual(res.issues, []);
  assert.equal(res.needsBody, true);
  assert.equal(checker.wantsBody(r), true);
  assert.deepEqual(checker.checkBody(r, { success: true, orderId: 'ORD-1001', total: 19.99 }), { matched: true, issues: [] });
  // the documented error response of a negative test passes too
  const e = rec('POST', '/api/orders', 422);
  assert.deepEqual(checker.checkResponse(e).issues, []);
  assert.deepEqual(checker.checkBody(e, { error: 'Quantity must be at least 1' }).issues, []);
});

test('an undocumented status is a status issue', () => {
  const { checker } = shop();
  const res = checker.checkResponse(rec('POST', '/api/orders', 202));
  assert.equal(res.matched, true);
  assert.equal(res.issues.length, 1);
  const i = res.issues[0];
  assert.equal(i.kind, 'status');
  assert.equal(i.signature, 'status 202');
  assert.match(i.message, /status 202 is not documented/);
  assert.match(i.expected, /200, 201, 422/);
  assert.equal(i.actual, 'HTTP 202');
  // a 500 is not documented either: the contract reports it, NET-5XX reports the failure itself
  assert.equal(checker.checkResponse(rec('POST', '/api/orders', 500)).issues[0].kind, 'status');
  // the body of an undocumented status is not judged a second time
  assert.deepEqual(checker.checkBody(rec('POST', '/api/orders', 202), { anything: 1 }), { matched: true, issues: [] });
  assert.equal(checker.wantsBody(rec('POST', '/api/orders', 202)), false);
});

test('a media type that is not documented is a media issue', () => {
  const { checker } = shop();
  const res = checker.checkResponse(rec('POST', '/api/orders', 201, { contentType: 'text/html; charset=utf-8' }));
  assert.equal(res.issues.length, 1);
  assert.equal(res.issues[0].kind, 'media');
  assert.match(res.issues[0].message, /media type text\/html is not documented for status 201/);
  assert.equal(res.issues[0].expected, 'one of application/json');
  assert.equal(res.needsBody, false);
  // parameters and case are ignored
  assert.deepEqual(checker.checkResponse(rec('POST', '/api/orders', 201, { contentType: 'Application/JSON; charset=utf-8' })).issues, []);
  // no content-type header: nothing to compare
  assert.deepEqual(checker.checkResponse(rec('POST', '/api/orders', 201, { contentType: undefined })).issues, []);
  // wildcards in the contract
  const wild = one({ openapi: '3.0.3', info: { title: 't', version: '1' }, paths: {
    '/a': { get: { responses: { 200: { description: 'ok', content: { 'application/*': { schema: { type: 'object' } } } } } } },
    '/b': { get: { responses: { 200: { description: 'ok', content: { '*/*': {} } } } } },
  } }).checker;
  assert.deepEqual(wild.checkResponse(rec('GET', '/a', 200)).issues, []);
  assert.equal(wild.checkResponse(rec('GET', '/a', 200, { contentType: 'text/plain' })).issues[0].kind, 'media');
  assert.deepEqual(wild.checkResponse(rec('GET', '/b', 200, { contentType: 'image/png' })).issues, []);
});

test('a schema mismatch names pointer paths and types, never response values', () => {
  const { checker } = shop();
  const r = rec('POST', '/api/orders', 201);
  const body = { success: true, orderId: 1001, total: CANARY };
  const res = checker.checkBody(r, body);
  assert.equal(res.issues.length, 1);
  const i = res.issues[0];
  assert.equal(i.kind, 'schema');
  assert.match(i.message, /^response body does not match the schema: /);
  assert.match(i.message, /\/orderId must be string \(is integer\)/);
  assert.match(i.message, /\/total must be number \(is string\)/);
  assert.equal(i.signature, 'schema 201 /orderId type,/total type');
  assert.match(i.expected, /POST \/api\/orders 201/);
  assert.match(i.actual, /^2 schema violation\(s\)/);
  for (const field of [i.message, i.expected, i.actual, i.signature]) {
    assert.ok(!field.includes(CANARY), `value leaked into: ${field}`);
    assert.ok(!field.includes('1001'), `value leaked into: ${field}`);
  }
  // the signature is stable: the same violations in another order and with other values dedupe to one finding
  assert.equal(checker.checkBody(r, { total: 'x', orderId: 7, success: false }).issues[0].signature, i.signature);
  // a missing required field is reported at the root
  const missing = checker.checkBody(r, { success: true }).issues[0];
  assert.match(missing.message, /\(root\) must have required property 'orderId'/);
  assert.match(missing.signature, /^schema 201 \/ required/);
});

test('undeclared response keys and enum, const and pattern values are not echoed', () => {
  const { checker } = one(doc({
    type: 'object', additionalProperties: false,
    properties: {
      state: { type: 'string', enum: ['open', 'closed'] }, kind: { const: 'order' }, ref: { type: 'string', pattern: '^ORD-' },
      sessions: { type: 'object', additionalProperties: { type: 'object', properties: { ttl: { type: 'integer' } } } },
      items: { type: 'array', items: { type: 'object', properties: { price: { type: 'number' } } } },
    },
  }));
  const body = {
    state: CANARY, kind: CANARY, ref: CANARY, [CANARY]: 1,
    sessions: { [`${CANARY}-key`]: { ttl: 'soon' } },
    items: [{ price: 1 }, { price: CANARY }],
  };
  const i = checker.checkBody(rec('GET', '/thing', 200), body).issues[0];
  const all = [i.message, i.expected, i.actual, i.signature].join('\n');
  assert.ok(!all.includes('CANARY'), all);
  assert.match(i.signature, /\/sessions\/\{key\}\/ttl type/); // a dynamic key becomes {key}
  assert.match(i.signature, /\/items\/\*\/price type/);        // an array index becomes *
  assert.match(i.signature, /\/ additionalProperties/);
  assert.match(i.signature, /\/state enum/);
  assert.match(i.message, /\+\d+ more/);                       // at most three violations are spelled out
});

test('OpenAPI 3.0 nullable is honoured', () => {
  const { checker } = one(doc({
    type: 'object',
    properties: {
      note: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['a', 'b'], nullable: true },
      owner: { allOf: [{ $ref: '#/components/schemas/Owner' }], nullable: true },
      strict: { type: 'string' },
      price: { type: 'number', minimum: 0, exclusiveMinimum: true },
    },
  }, { components: { schemas: { Owner: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } } } }));
  const r = rec('GET', '/thing', 200);
  assert.deepEqual(checker.checkBody(r, { note: null, owner: null, strict: 'x', price: 0.5 }).issues, []);
  // 1.0.7 (FQA-41): OAS 3.0.3 — nullable adds null to the type, but an enum that does not list null still rejects it.
  // 1.0.6 added null to the enum, which let `status: null` pass although the contract allows only "a" or "b".
  assert.match(checker.checkBody(r, { status: null }).issues[0].message, /\/status must be equal to one of the allowed values/);
  assert.deepEqual(checker.checkBody(r, { note: 'hi', status: 'a', owner: { id: 3 } }).issues, []);
  assert.match(checker.checkBody(r, { strict: null }).issues[0].message, /\/strict must be string \(is null\)/);
  assert.match(checker.checkBody(r, { note: 5 }).issues[0].message, /\/note must be string,null \(is integer\)/);
  assert.match(checker.checkBody(r, { owner: { id: 'x' } }).issues[0].signature, /\/owner/);
  assert.match(checker.checkBody(r, { price: 0 }).issues[0].message, /\/price must be > 0/); // boolean exclusiveMinimum converted
});

test('an OpenAPI 3.1 document is validated as JSON Schema 2020-12', () => {
  const { checker, warnings } = one({
    openapi: '3.1.0', info: { title: 't', version: '1' },
    paths: { '/thing': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } } } } } },
    components: { schemas: { Thing: {
      type: 'object', required: ['name', 'pair'],
      properties: { name: { type: ['string', 'null'] }, pair: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false }, kind: { const: 'thing' } },
    } } },
  });
  assert.deepEqual(warnings, []);
  const r = rec('GET', '/thing', 200);
  assert.deepEqual(checker.checkBody(r, { name: null, pair: ['a', 1], kind: 'thing' }).issues, []);
  const i = checker.checkBody(r, { name: 3, pair: [1, 'a', 'extra'] }).issues[0];
  assert.match(i.signature, /\/name type/);
  assert.match(i.signature, /\/pair\/\* type/);
});

test('templated paths, literal preference, servers prefix and basePath', () => {
  const api = {
    openapi: '3.0.3', info: { title: 't', version: '1' }, servers: [{ url: 'https://api.example.test/v1/' }],
    paths: {
      '/orders/{id}': { get: { responses: { 200: { description: 'one', content: { 'application/json': { schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } } } } } } },
      '/orders/latest': { get: { responses: { 204: { description: 'none' } } } },
      '/users/{userId}/orders/{orderId}': { delete: { responses: { default: { description: 'any' } } } },
    },
  };
  const { checker } = one(api);
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/orders/42', 200)).issues, []);
  assert.equal(checker.checkBody(rec('GET', '/v1/orders/42', 200), { id: 'x' }).issues[0].kind, 'schema'); // schema found behind a templated path
  assert.match(checker.checkBody(rec('GET', '/v1/orders/42', 200), { id: 'x' }).issues[0].expected, /GET \/v1\/orders\/\{id\} 200/);
  // the literal path wins over the template: 200 is documented for {id}, not for "latest"
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/orders/latest', 204)).issues, []);
  assert.equal(checker.checkResponse(rec('GET', '/v1/orders/latest', 200)).issues[0].kind, 'status');
  // `default` documents every status; the method must match
  assert.deepEqual(checker.checkResponse(rec('DELETE', '/v1/users/7/orders/9', 503)).issues, []);
  assert.equal(checker.checkResponse(rec('GET', '/v1/users/7/orders/9', 200)).matched, false);
  // without the server prefix nothing matches
  assert.equal(checker.checkResponse(rec('GET', '/orders/42', 200)).matched, false);
  // an explicit basePath overrides servers[0].url
  const based = one(api, { basePath: '/shop/api' }).checker;
  assert.equal(based.checkResponse(rec('GET', '/shop/api/orders/42', 200)).matched, true);
  assert.equal(based.checkResponse(rec('GET', '/v1/orders/42', 200)).matched, false);
  const rooted = one(api, { basePath: '' }).checker;
  assert.equal(rooted.checkResponse(rec('GET', '/orders/42', 200)).matched, true);
});

test('status ranges are honoured after exact codes', () => {
  const { checker } = one({
    openapi: '3.0.3', info: { title: 't', version: '1' },
    paths: { '/thing': { get: { responses: { '2XX': { description: 'ok' }, 404: { description: 'gone' } } } } },
  });
  assert.deepEqual(checker.checkResponse(rec('GET', '/thing', 204)).issues, []);
  assert.deepEqual(checker.checkResponse(rec('GET', '/thing', 404)).issues, []);
  assert.equal(checker.checkResponse(rec('GET', '/thing', 400)).issues[0].kind, 'status');
});

test('no matching operation is "not evaluated", never a mismatch', () => {
  const { checker } = shop();
  for (const r of [rec('GET', '/api/unknown', 200), rec('DELETE', '/api/orders', 200)]) {
    assert.deepEqual(checker.checkResponse(r), { matched: false, issues: [], notEvaluated: 'no matching operation in the contract' });
    assert.deepEqual(checker.checkBody(r, { a: 1 }), { matched: false, issues: [], notEvaluated: 'no matching operation in the contract' });
    assert.equal(checker.wantsBody(r), false);
  }
});

test('a remote $ref is not resolved and not fetched', () => {
  const remote = one(doc({ type: 'object', properties: { a: { $ref: 'https://schemas.example.test/a.json' } } })).checker;
  assert.deepEqual(remote.checkBody(rec('GET', '/thing', 200), { a: 1 }), { matched: true, issues: [], notEvaluated: 'remote $ref is not resolved' });
  // 1.0.7 (FQA-44): a relative file is a local reference: resolved when it exists, otherwise not evaluated with the reason
  const file = one(doc({ $ref: 'other.json#/Thing' })).checker;
  assert.equal(file.checkBody(rec('GET', '/thing', 200), {}).notEvaluated, '$ref file other.json not found');
  // a remote ref hidden behind a local one, and a response object behind a remote ref
  const nested = one(doc({ $ref: '#/components/schemas/A' }, { components: { schemas: { A: { type: 'object', properties: { b: { $ref: 'http://x.test/b.json' } } } } } })).checker;
  assert.equal(nested.checkBody(rec('GET', '/thing', 200), {}).notEvaluated, 'remote $ref is not resolved');
  const response = one({ openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/thing': { get: { responses: { 200: { $ref: 'https://x.test/responses.json#/Ok' } } } } } }).checker;
  assert.equal(response.checkResponse(rec('GET', '/thing', 200)).notEvaluated, 'remote $ref is not resolved');
  assert.equal(response.wantsBody(rec('GET', '/thing', 200)), false);
});

test('an invalid or unresolvable schema is "unsupported", not a mismatch', () => {
  for (const schema of [
    { type: 'strng' },
    { type: 'object', properties: { a: { type: 'object', required: 'yes' } } },
    { $ref: '#/components/schemas/Missing' },
    { $ref: '#/components/schemas/Broken' },
  ]) {
    const { checker } = one(doc(schema, { components: { schemas: { Broken: { type: 'array', items: { type: 'nope' } } } } }));
    const res = checker.checkBody(rec('GET', '/thing', 200), { a: 1 });
    assert.deepEqual(res.issues, [], JSON.stringify(schema));
    assert.match(res.notEvaluated ?? '', /^unsupported schema: /, JSON.stringify(schema));
  }
});

test('local and recursive refs are resolved; a response can be a $ref', () => {
  const { checker } = one({
    openapi: '3.0.3', info: { title: 't', version: '1' },
    paths: { '/thing': { get: { responses: { 200: { $ref: '#/components/responses/Tree' } } } } },
    components: {
      responses: { Tree: { description: 'tree', content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } },
      schemas: { Node: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } } },
    },
  });
  const r = rec('GET', '/thing', 200);
  assert.equal(checker.wantsBody(r), true);
  assert.deepEqual(checker.checkBody(r, { name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }] }).issues, []);
  assert.match(checker.checkBody(r, { name: 'a', children: [{ name: 'b', children: [{ name: 7 }] }] }).issues[0].signature, /\/children\/\*\/children\/\*\/name type/);
});

test('unusable documents give a warning and no crash', () => {
  const { base } = project({
    'bad.yaml': `openapi: 3.0.3\npaths:\n  /thing: [\n${CANARY}: {\n`, 'broken.json': '{ "openapi": ', 'swagger1.json': { swagger: '1.2', paths: {} },
    'other.json': { hello: 'world' }, 'array.json': [1, 2], 'ok.json': doc({ type: 'object' }), 'empty.yml': 'openapi: 3.0.3\n',
  });
  const { checker, warnings } = loadContracts([
    { spec: 'bad.yaml' }, { spec: 'broken.json' }, { spec: 'swagger1.json' }, { spec: 'other.json' }, { spec: 'array.json' }, { spec: 'missing.json' }, { spec: 'ok.json' },
  ], base);
  assert.equal(warnings.length, 6);
  assert.match(warnings[0], /^contract "bad\.yaml": not valid YAML \(line \d+\)$/); // a line number, never the content
  assert.match(warnings[1], /^contract "broken\.json": not valid JSON/);
  assert.match(warnings[2], /not an OpenAPI 3\.0, 3\.1, 3\.2 or Swagger 2\.0 document/);
  assert.match(warnings[3], /not an OpenAPI 3\.0, 3\.1, 3\.2 or Swagger 2\.0 document/);
  assert.match(warnings[4], /not an OpenAPI document/);
  assert.match(warnings[5], /file not found/);
  assert.equal(checker.checkResponse(rec('GET', '/thing', 200)).matched, true); // the one good document still works
  assert.match(loadContracts([{ spec: 'empty.yml' }], base).warnings[0], /^contract "empty\.yml": no operations found/);
  // nothing usable at all: no checker, no throw
  assert.deepEqual(loadContracts([{ spec: 'bad.yaml' }], base).checker, undefined);
  assert.deepEqual(loadContracts([], base), { warnings: [], unavailable: [] });
  assert.deepEqual(loadContracts(undefined, base), { warnings: [], unavailable: [] });
});

test('a document larger than 5 MiB is skipped', () => {
  const { base } = project({ 'big.json': JSON.stringify({ openapi: '3.0.3', info: { title: 'x'.repeat(5 * 1024 * 1024), version: '1' }, paths: {} }) });
  const { checker, warnings } = loadContracts([{ spec: 'big.json' }], base);
  assert.equal(checker, undefined);
  assert.match(warnings[0], /larger than 5 MiB/);
});

test('paths outside the fastqa and project directories are rejected', () => {
  const { base, root } = project({});
  // a real document two levels up must not be reachable
  const outside = path.join(path.dirname(root), `fq-outside-${path.basename(root)}.json`);
  writeFileSync(outside, JSON.stringify(doc({ type: 'object' })));
  for (const spec of ['../../etc/passwd', `../../${path.basename(outside)}`, outside, '/etc/passwd', 'C:\\Windows\\win.ini']) {
    const { checker, warnings } = loadContracts([{ spec }], base);
    assert.equal(checker, undefined, spec);
    assert.equal(warnings.length, 1, spec);
    assert.match(warnings[0], /outside the fastqa and project directories|file not found/, spec);
    assert.ok(!/root:|\[fonts\]/.test(warnings[0]));
  }
  assert.match(loadContracts([{ spec: '../../etc/passwd' }], base).warnings[0], /outside the fastqa and project directories/);
});

test('a document in the project root is found when it is not in the fastqa dir', () => {
  const { base, root } = project({});
  writeFileSync(path.join(root, 'openapi.json'), JSON.stringify(doc({ type: 'object' })));
  mkdirSync(path.join(root, 'api'), { recursive: true });
  writeFileSync(path.join(root, 'api', 'spec.json'), JSON.stringify(doc({ type: 'object' })));
  for (const spec of ['openapi.json', 'api/spec.json']) {
    const { checker, warnings } = loadContracts([{ spec }], base);
    assert.deepEqual(warnings, [], spec);
    assert.equal(checker.checkResponse(rec('GET', '/thing', 200)).matched, true, spec);
  }
});

test('a contract bound to an origin applies only to that origin', () => {
  const { base } = project({
    'a.json': { openapi: '3.0.3', info: { title: 'a', version: '1' }, paths: { '/thing': { get: { responses: { 200: { description: 'ok' } } } } } },
    'b.json': { openapi: '3.0.3', info: { title: 'b', version: '1' }, paths: { '/thing': { get: { responses: { 204: { description: 'ok' } } } } } },
  });
  const bound = loadContracts([{ origin: 'https://a.example.test', spec: 'a.json' }], base).checker;
  assert.equal(bound.checkResponse(rec('GET', '/thing', 200, { origin: 'https://a.example.test' })).matched, true);
  assert.equal(bound.checkResponse(rec('GET', '/thing', 200, { origin: 'https://b.example.test' })).matched, false);
  // an unbound contract covers first-party requests of any origin, never third-party ones
  const unbound = loadContracts([{ spec: 'a.json' }], base).checker;
  assert.equal(unbound.checkResponse(rec('GET', '/thing', 200, { origin: 'https://b.example.test' })).matched, true);
  assert.equal(unbound.checkResponse(rec('GET', '/thing', 200, { origin: 'https://cdn.example.net', firstParty: false })).matched, false);
  // a bound contract wins over an unbound one for its origin, whatever the order in the config
  const both = loadContracts([{ spec: 'a.json' }, { origin: 'https://b.example.test', spec: 'b.json' }], base).checker;
  assert.deepEqual(both.checkResponse(rec('GET', '/thing', 204, { origin: 'https://b.example.test' })).issues, []);
  assert.equal(both.checkResponse(rec('GET', '/thing', 204, { origin: 'https://a.example.test' })).issues[0].kind, 'status');
});

test('responses without a JSON schema ask for no body and report nothing', () => {
  const { checker } = one({
    openapi: '3.0.3', info: { title: 't', version: '1' },
    paths: {
      '/empty': { get: { responses: { 204: { description: 'no content' } } } },
      '/text': { get: { responses: { 200: { description: 'text', content: { 'text/plain': { schema: { type: 'string' } } } } } } },
      '/any': { get: { responses: { 200: { description: 'anything', content: { 'application/json': {} } } } } },
    },
  });
  assert.equal(checker.wantsBody(rec('GET', '/empty', 204, { contentType: undefined })), false);
  assert.equal(checker.wantsBody(rec('GET', '/text', 200, { contentType: 'text/plain' })), false);
  assert.equal(checker.wantsBody(rec('GET', '/any', 200)), false);
  assert.deepEqual(checker.checkBody(rec('GET', '/any', 200), { a: 1 }), { matched: true, issues: [] });
  // a request whose status is not known yet is never judged
  assert.deepEqual(checker.checkResponse(rec('GET', '/empty', undefined)), { matched: true, issues: [] });
});

/** The same shop API as OpenAPI 3.0 JSON, the same document in YAML, and as Swagger 2.0 YAML (anchors, merge key, global response). */
function shopVariants() {
  const { base } = project({ 'shop.yaml': yaml.stringify(JSON.parse(readFileSync(path.join(FIXTURES, 'openapi-shop.json'), 'utf8'))) });
  copyFileSync(path.join(FIXTURES, 'swagger-shop.yaml'), path.join(base, 'swagger-shop.yaml'));
  return [['OpenAPI JSON', shop()], ...['shop.yaml', 'swagger-shop.yaml'].map((spec) => [spec, loadContracts([{ spec }], base)])];
}

test('the demo shop scenarios used by the integration tests, in every supported format', () => {
  for (const [name, { checker, warnings }] of shopVariants()) {
    assert.deepEqual(warnings, [], name);
    // ?mode=contract: orderId is a number and total a string
    const bad = checker.checkBody(rec('POST', '/api/orders', 201), { success: true, orderId: 1001, total: '19.99' }).issues[0];
    assert.equal(bad.kind, 'schema', name);
    assert.match(bad.message, /\/orderId must be string \(is integer\).*\/total must be number \(is string\)/, name);
    assert.deepEqual(checker.checkBody(rec('POST', '/api/orders', 201), { success: true, orderId: 'ORD-1', total: 19.99 }).issues, [], name);
    // the documented error response of a negative test, a shared response in Swagger
    assert.deepEqual(checker.checkResponse(rec('POST', '/api/orders', 422)).issues, [], name);
    assert.equal(checker.checkBody(rec('POST', '/api/orders', 422), { message: 'x' }).issues[0]?.kind, 'schema', name);
    // ?mode=undoc: 202 is not documented
    const undoc = checker.checkResponse(rec('POST', '/api/orders', 202)).issues[0];
    assert.equal(undoc.kind, 'status', name);
    assert.match(undoc.expected, /one of 200, 201, 422/, name);
    // a documented media type is checked
    assert.equal(checker.checkResponse(rec('POST', '/api/orders', 201, { contentType: 'text/html' })).issues[0]?.kind, 'media', name);
    // the other documented endpoints pass with the bodies the demo server sends
    assert.deepEqual(checker.checkBody(rec('POST', '/api/notifications', 200), { queued: true }).issues, [], name);
    assert.deepEqual(checker.checkBody(rec('GET', '/api/stock/v2', 200), { stock: 5 }).issues, [], name);
    assert.equal(checker.checkBody(rec('GET', '/api/stock/v2', 200), { stock: -1 }).issues[0]?.kind, 'schema', name);
    assert.deepEqual(checker.checkBody(rec('GET', '/api/prices', 200), { n: 1 }).issues, [], name);
    assert.deepEqual(checker.checkBody(rec('GET', '/api/poll', 200), { tick: 12 }).issues, [], name);
    // /api/stock (the 302 hop) and /api/slow are not in the contract
    assert.equal(checker.checkResponse(rec('GET', '/api/stock', 302)).matched, false, name);
    assert.equal(checker.checkResponse(rec('GET', '/api/slow', 200)).notEvaluated, 'no matching operation in the contract', name);
  }
});

test('Swagger 2.0: basePath, produces, x-nullable, shared responses and file responses', () => {
  const { checker, warnings } = one({
    swagger: '2.0', info: { title: 't', version: '1' }, basePath: '/v1/', produces: ['application/json'],
    paths: {
      '/items/{id}': {
        get: {
          responses: {
            200: { description: 'ok', schema: { $ref: '#/definitions/Item' } },
            404: { $ref: '#/responses/NotFound' },
          },
        },
        delete: { responses: { 204: { description: 'gone' } } },
      },
      '/report': { get: { produces: ['application/pdf'], responses: { 200: { description: 'a pdf', schema: { type: 'file' } }, 404: { $ref: '#/responses/NotFound' } } } },
      '/legacy': { get: { produces: [], responses: { 200: { description: 'any type', schema: { type: 'object', required: ['ok'] } } } } },
      '/remote': { get: { responses: { 200: { $ref: 'https://specs.example.test/other.yaml#/responses/Ok' } } } },
    },
    responses: { NotFound: { description: 'missing', schema: { $ref: '#/definitions/Error' } } },
    definitions: {
      Item: {
        type: 'object', required: ['id', 'note'],
        properties: {
          id: { type: 'integer', minimum: 1, exclusiveMinimum: true },
          note: { type: 'string', 'x-nullable': true },
          'x-nullable': { type: 'string' }, // a property with that name is a property, not the extension
        },
      },
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    },
  });
  assert.deepEqual(warnings, []);
  // the base path prefixes every path
  assert.equal(checker.checkResponse(rec('GET', '/items/7', 200)).matched, false);
  assert.equal(checker.checkResponse(rec('GET', '/v1/items/7', 200)).matched, true);
  // x-nullable and the boolean exclusiveMinimum of Swagger's JSON Schema
  assert.deepEqual(checker.checkBody(rec('GET', '/v1/items/7', 200), { id: 2, note: null }).issues, []);
  assert.match(checker.checkBody(rec('GET', '/v1/items/7', 200), { id: 1, note: 'a' }).issues[0].message, /\/id must be > 1/);
  assert.match(checker.checkBody(rec('GET', '/v1/items/7', 200), { id: 2, note: 'a', 'x-nullable': 5 }).issues[0].message, /\/x-nullable must be string/);
  // a shared response: its schema applies, with the media types of the operation that uses it
  assert.match(checker.checkBody(rec('GET', '/v1/items/7', 404), { message: 'x' }).issues[0].message, /\(root\) must have required property 'error'/);
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/report', 404, { contentType: 'application/pdf' })).issues, []);
  assert.equal(checker.checkResponse(rec('GET', '/v1/report', 404)).issues[0]?.kind, 'media');
  // a response without a schema, and a file response: nothing to check in the body
  assert.equal(checker.wantsBody(rec('DELETE', '/v1/items/7', 204, { contentType: undefined })), false);
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/report', 200, { contentType: 'application/pdf' })).issues, []);
  assert.equal(checker.wantsBody(rec('GET', '/v1/report', 200, { contentType: 'application/pdf' })), false);
  // no media type declared: a JSON body is still checked and no media type is reported
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/legacy', 200, { contentType: 'text/plain' })).issues, []);
  assert.equal(checker.wantsBody(rec('GET', '/v1/legacy', 200)), true);
  assert.match(checker.checkBody(rec('GET', '/v1/legacy', 200), {}).issues[0].message, /must have required property 'ok'/);
  // a remote response ref is not evaluated, never a mismatch
  assert.deepEqual(checker.checkResponse(rec('GET', '/v1/remote', 200)), { matched: true, issues: [], notEvaluated: 'remote $ref is not resolved' });
});

test('YAML: anchors, merge keys, unquoted versions and comments', () => {
  const { base } = project({
    'api.yml': [
      '# an OpenAPI 3.0 document in YAML',
      'openapi: 3.0 # unquoted: a number in YAML',
      'info: { title: t, version: 1 }',
      'servers: [{ url: "https://api.example.test/v2" }]',
      'x-common: &common',
      '  type: object',
      '  required: [id]',
      'paths:',
      '  /things:',
      '    get:',
      '      responses:',
      '        200:',
      '          description: ok',
      '          content:',
      '            application/json:',
      '              schema:',
      '                <<: *common',
      '                properties:',
      '                  id: { type: string }',
      '                  label: { type: string, nullable: true }',
    ].join('\n'),
    'swagger.yml': 'swagger: 2.0\ninfo: {title: t, version: "1"}\npaths:\n  /a:\n    get:\n      responses:\n        200: {description: ok, schema: {type: integer}}\n',
  });
  const { checker, warnings } = loadContracts([{ spec: 'api.yml' }, { spec: 'swagger.yml' }], base);
  assert.deepEqual(warnings, []);
  assert.deepEqual(checker.checkBody(rec('GET', '/v2/things', 200), { id: 'a', label: null }).issues, []);
  assert.match(checker.checkBody(rec('GET', '/v2/things', 200), { label: 'x' }).issues[0].message, /must have required property 'id'/);
  assert.match(checker.checkBody(rec('GET', '/a', 200), 'x').issues[0].message, /\(root\) must be integer \(is string\)/);
});

test('YAML is parsed safely: no custom tags, bounded aliases, no content in warnings', () => {
  const laughs = ['a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]'];
  for (let i = 1; i < 9; i++) laughs.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(9).fill('*' + String.fromCharCode(96 + i)).join(',')}]`);
  const { base } = project({
    'laughs.yaml': laughs.join('\n'),
    'loop.yaml': 'openapi: 3.0.3\nx: &x\n  self: *x\n',
    'tags.yaml': `openapi: 3.0.3\ninfo: {title: t, version: "1"}\nx-run: !!js/function "function () { globalThis.FQ_PWNED = 1 }"\nx-obj: !!python/object:os.system ["echo ${CANARY}"]\npaths: {}\n`,
    'dupe.yaml': `openapi: 3.0.3\nopenapi: 3.1.0\nx: ${CANARY}\n`,
  });
  assert.match(loadContracts([{ spec: 'laughs.yaml' }], base).warnings[0], /YAML aliases .*expand too much/);
  assert.match(loadContracts([{ spec: 'loop.yaml' }], base).warnings[0], /YAML aliases are circular/);
  // unknown tags are plain values: nothing is constructed or run
  assert.match(loadContracts([{ spec: 'tags.yaml' }], base).warnings[0], /no operations found/);
  assert.equal(globalThis.FQ_PWNED, undefined);
  const dupe = loadContracts([{ spec: 'dupe.yaml' }], base).warnings[0];
  assert.match(dupe, /not valid YAML \(line 2\)/);
  assert.ok(!dupe.includes(CANARY));
});

test('format detection: extension first, then content; a byte order mark is fine', () => {
  const { base } = project({
    'contracts/api': 'openapi: 3.1.0\ninfo: {title: t, version: "1"}\npaths:\n  /thing:\n    get:\n      responses:\n        "200": {description: ok}\n',
    'bom.json': '\uFEFF' + JSON.stringify(doc({ type: 'object' })),
    'yaml-in.json': 'openapi: 3.0.3\n',
    'json-in.yaml': JSON.stringify(doc({ type: 'integer' })), // JSON is YAML too
  });
  for (const spec of ['contracts/api', 'bom.json', 'json-in.yaml']) {
    const { checker, warnings } = loadContracts([{ spec }], base);
    assert.deepEqual(warnings, [], spec);
    assert.equal(checker.checkResponse(rec('GET', '/thing', 200)).matched, true, spec);
  }
  assert.match(loadContracts([{ spec: 'yaml-in.json' }], base).warnings[0], /not valid JSON/);
});

test('OpenAPI 3.2: the query method, additional operations and JSON Schema 2020-12', () => {
  const { checker, warnings } = one({
    openapi: '3.2.0', info: { title: 't', version: '1' },
    paths: {
      '/search': {
        query: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', prefixItems: [{ type: 'string' }, { type: ['integer', 'null'] }] } } } } } },
        additionalOperations: { PURGE: { responses: { 204: { description: 'purged' } } } },
      },
    },
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(checker.checkBody(rec('QUERY', '/search', 200), ['a', null]).issues, []);
  assert.match(checker.checkBody(rec('QUERY', '/search', 200), ['a', 'b']).issues[0].message, /\/\* must be integer,null/);
  assert.deepEqual(checker.checkResponse(rec('PURGE', '/search', 204, { contentType: undefined })).issues, []);
  assert.equal(checker.checkResponse(rec('PURGE', '/search', 200)).issues[0].kind, 'status');
});

test('a document is parsed once while its file is unchanged, and again after it changes', () => {
  const { base } = project({ 'api.yaml': yaml.stringify(doc({ type: 'object', required: ['a'] })) });
  const first = loadContracts([{ spec: 'api.yaml' }], base).checker;
  const again = loadContracts([{ spec: 'api.yaml' }], base).checker;
  assert.equal(again.specs[0], first.specs[0]); // the same parsed document and compiled validators
  assert.notEqual(loadContracts([{ spec: 'api.yaml', basePath: '/v9' }], base).checker.specs[0], first.specs[0]); // another entry, another prefix
  assert.match(again.checkBody(rec('GET', '/thing', 200), {}).issues[0].message, /required property 'a'/);
  writeFileSync(path.join(base, 'api.yaml'), yaml.stringify(doc({ type: 'object', required: ['bb'] })));
  const changed = loadContracts([{ spec: 'api.yaml' }], base).checker;
  assert.notEqual(changed.specs[0], first.specs[0]);
  assert.match(changed.checkBody(rec('GET', '/thing', 200), {}).issues[0].message, /required property 'bb'/);
});

test('the YAML parser is loaded only when a YAML contract is configured', () => {
  const { base } = project({ 'a.json': doc({ type: 'object' }), 'a.yaml': 'openapi: 3.0.3\npaths: {}\n' });
  const script = `
    import { createRequire } from 'node:module';
    const { loadContracts } = await import(${JSON.stringify(pathToFileURL(path.join(here, '..', 'dist', 'contract', 'openapi.js')).href)});
    const loaded = () => Object.keys(createRequire(import.meta.url).cache).some((k) => /[\\\\/]node_modules[\\\\/]yaml[\\\\/]/.test(k));
    loadContracts([{ spec: 'a.json' }], ${JSON.stringify(base)});
    const before = loaded();
    loadContracts([{ spec: 'a.yaml' }], ${JSON.stringify(base)});
    console.log(JSON.stringify({ before, after: loaded() }));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), { before: false, after: true });
});
