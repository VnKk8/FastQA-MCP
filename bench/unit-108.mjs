// 1.0.7 third review (FQA-41 … FQA-56): contract dialects, media specificity, servers and gateways, local multi-file
// refs, lazy loading. No browser. Run: npm run build && node --test bench/unit-108.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'yaml';
import { loadContracts } from '../dist/contract/openapi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.join(here, '..', 'dist', p)).href;
const info = { title: 't', version: '1' };
const rec = (method, p, status, o = {}) => ({ method, origin: 'http://shop.example.test', path: p, status, contentType: 'application/json', firstParty: true, ...o });
function project(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'fq-108-'));
  const base = path.join(root, '.fastqa');
  for (const [name, content] of Object.entries({ '.keep': '', ...files })) {
    const f = path.join(base, name);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return { root, base };
}
/** Runs a module script in a fresh Node process and returns its JSON output: what is loaded at start is per process. */
const fresh = (script) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
const LOADED = `
  import { createRequire } from 'node:module';
  const cache = createRequire(import.meta.url).cache;
  const loaded = (name) => Object.keys(cache).some((k) => k.split(/[\\\\/]/).includes(name) && /[\\\\/]node_modules[\\\\/]/.test(k) && k.split(/[\\\\/]node_modules[\\\\/]/).pop().split(/[\\\\/]/)[0] === name);`;

// ---------------------------------------------------------------- FQA-50: what a server loads before it is needed

test('FQA-50: the browser library and Ajv are not loaded by the modules a server starts with', () => {
  const out = fresh(`${LOADED}
    await import(${JSON.stringify(dist('session.js'))});
    await import(${JSON.stringify(dist('services.js'))});
    await import(${JSON.stringify(dist('exec.js'))});
    console.log(JSON.stringify({ playwright: loaded('playwright') || loaded('playwright-core'), ajv: loaded('ajv') }));`);
  assert.deepEqual(out, { playwright: false, ajv: false });
});

test('FQA-50: Ajv is loaded at the first schema compile, not by loading or matching a contract', () => {
  const { base } = project({ 'api.json': { openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } } } } } } } });
  const out = fresh(`${LOADED}
    const { loadContracts } = await import(${JSON.stringify(dist('contract/openapi.js'))});
    const { checker } = loadContracts([{ spec: 'api.json' }], ${JSON.stringify(base)});
    const r = { method: 'GET', origin: 'o', path: '/x', status: 200, contentType: 'application/json', firstParty: true };
    checker.checkResponse(r); checker.wantsBody(r);
    const before = loaded('ajv');
    const issues = checker.checkBody(r, []).issues.length;
    console.log(JSON.stringify({ before, after: loaded('ajv'), issues }));`);
  assert.deepEqual(out, { before: false, after: true, issues: 1 });
});

// ---------------------------------------------------------------- FQA-41: nullable, enum and composition, by dialect

const body = (schema, components = {}) => ({ openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema } } } } } } }, components });
const verdicts = (document, cases, name = 'api.json') => {
  const { base } = project({ [name]: name.endsWith('.yaml') ? yaml.stringify(document) : document });
  const { checker, warnings } = loadContracts([{ spec: name }], base);
  assert.deepEqual(warnings, [], name);
  return cases.map((v) => (checker.checkBody(rec('GET', '/x', 200), v).issues.length ? 'fail' : 'pass'));
};

test('FQA-41: OpenAPI 3.0 nullable follows the specification; generator wrappers keep their meaning; JSON and YAML alike', () => {
  const schema = {
    type: 'object',
    properties: {
      typed: { type: 'string', nullable: true },
      enumNoNull: { type: 'string', enum: ['a', 'b'], nullable: true }, // 3.0.3: the enum still decides
      enumWithNull: { type: 'string', enum: ['a', null], nullable: true },
      untypedEnum: { enum: ['a', 'b'], nullable: true },
      off: { type: 'string', nullable: false },
      wrapped: { nullable: true, allOf: [{ $ref: '#/components/schemas/Owner' }] }, // Swashbuckle / NSwag
      oneOfWrapped: { nullable: true, oneOf: [{ type: 'string' }, { type: 'integer' }] },
      refSibling: { $ref: '#/components/schemas/Owner' }, // no nullable: null is not an Owner
      list: { type: 'array', items: { type: 'integer', nullable: true } },
      range: { type: 'number', minimum: 0, exclusiveMinimum: true, nullable: true },
      tree: { $ref: '#/components/schemas/Node' },
    },
  };
  const components = { schemas: { Owner: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } }, Node: { type: 'object', properties: { next: { allOf: [{ $ref: '#/components/schemas/Node' }], nullable: true }, v: { type: 'integer', nullable: true } } } } };
  const cases = [
    { typed: null }, { enumNoNull: null }, { enumWithNull: null }, { untypedEnum: null }, { off: null }, { wrapped: null }, { oneOfWrapped: null },
    { refSibling: null }, { list: [1, null] }, { range: null }, { range: 0 }, { tree: { next: { next: null, v: null } } }, { tree: { next: { v: 'x' } } },
    { enumNoNull: 'c' }, { wrapped: { id: 'x' } },
  ];
  const want = ['pass', 'fail', 'pass', 'fail', 'fail', 'pass', 'pass', 'fail', 'pass', 'pass', 'fail', 'pass', 'fail', 'fail', 'fail'];
  assert.deepEqual(verdicts(body(schema, components), cases), want);
  assert.deepEqual(verdicts(body(schema, components), cases, 'api.yaml'), want);
});

test('FQA-41: data and vendor extensions are never rewritten, a property named like a keyword is a property', () => {
  const schema = {
    type: 'object',
    properties: {
      nullable: { type: 'boolean' }, // a property named "nullable"
      exclusiveMinimum: { type: 'integer' },
      kind: { enum: [{ nullable: true, type: 'string' }, 'plain'] }, // an enum of objects is data
      flag: { type: 'string', default: 'x', example: { nullable: true }, 'x-meta': { nullable: true, type: 'string' } },
    },
  };
  assert.deepEqual(verdicts(body(schema), [
    { nullable: true, exclusiveMinimum: 3 }, { nullable: null }, { kind: { nullable: true, type: 'string' } }, { kind: { type: ['string', 'null'] } }, { flag: null },
  ]), ['pass', 'fail', 'pass', 'fail', 'fail']);
});

test('FQA-41: Swagger x-nullable means "may be null" as its generators use it; 3.1 null unions are left to JSON Schema', () => {
  const swagger = { swagger: '2.0', info, produces: ['application/json'], paths: { '/x': { get: { responses: { 200: { description: 'ok', schema: {
    type: 'object', properties: { s: { type: 'string', enum: ['a', 'b'], 'x-nullable': true }, n: { type: 'integer', 'x-nullable': true }, plain: { type: 'string' } } } } } } } } };
  assert.deepEqual(verdicts(swagger, [{ s: null }, { n: null }, { plain: null }, { s: 'c' }]), ['pass', 'pass', 'fail', 'fail']);
  const v31 = { openapi: '3.1.0', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: {
    type: 'object', properties: { u: { type: ['string', 'null'] }, e: { enum: ['a', 'b'] }, legacy: { type: 'string', nullable: true } } } } } } } } } } };
  // 3.1 has no nullable keyword and fastqa does not convert it; a leftover `nullable: true` next to a type is honoured by
  // Ajv itself (it accepts null, as its author meant): documented, not a 3.0 conversion. An enum without null decides.
  assert.deepEqual(verdicts(v31, [{ u: null }, { e: null }, { legacy: null }]), ['pass', 'fail', 'pass']);
});

// ---------------------------------------------------------------- FQA-42: the most specific media entry wins

test('FQA-42: exact media, then type/*, then */*, in any declaration order; no fallback to a less specific schema', () => {
  const doc = (content) => ({ openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'ok', content } } } } } });
  const str = { schema: { type: 'string' } }; const obj = { schema: { type: 'object' } };
  const judge = (content, ct, value) => {
    const { base } = project({ 'api.json': doc(content) });
    const { checker } = loadContracts([{ spec: 'api.json' }], base);
    const r = rec('GET', '/x', 200, { contentType: ct });
    return checker.wantsBody(r) ? (checker.checkBody(r, value).issues.length ? 'fail' : 'pass') : 'no body';
  };
  // application/* is more specific than */*, whichever comes first
  assert.equal(judge({ '*/*': str, 'application/*': obj }, 'application/json', {}), 'pass');
  assert.equal(judge({ 'application/*': obj, '*/*': str }, 'application/json', {}), 'pass');
  // the exact entry wins over both wildcards; parameters and case do not matter
  assert.equal(judge({ '*/*': str, 'application/*': str, 'Application/JSON; charset=utf-8': obj }, 'application/json; charset=UTF-8', {}), 'pass');
  // a vendor +json type matches its exact entry, else the wildcards
  assert.equal(judge({ 'application/vnd.shop+json': obj, '*/*': str }, 'application/vnd.shop+json', {}), 'pass');
  assert.equal(judge({ '*/*': obj }, 'application/problem+json', {}), 'pass');
  // the most specific entry has no schema: nothing to check, the */* schema is not used instead
  assert.equal(judge({ 'application/json': {}, '*/*': str }, 'application/json', {}), 'no body');
  // not JSON: never read; no Content-Type: the most JSON-specific entry
  assert.equal(judge({ '*/*': obj }, 'text/html', {}), 'no body');
  assert.equal(judge({ '*/*': str, 'application/json': obj }, undefined, {}), 'pass');
});

// ---------------------------------------------------------------- FQA-43: servers, gateways and precedence

const op = (required) => ({ responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', required: [required] } } } } } });
/** which contract checked the request: the required property its schema asked for, or why it was not checked */
const who = (checker, method, p, o = {}) => {
  const r = rec(method, p, 200, o);
  const res = checker.checkResponse(r);
  if (!res.matched) return 'none';
  if (res.notEvaluated) return `not evaluated: ${res.notEvaluated}`;
  return checker.checkBody(r, {}).issues[0]?.message.match(/property '(\w+)'/)?.[1] ?? 'no body check';
};

test('FQA-43: document, path and operation servers; finite variables expand, open ones match any segment', () => {
  const { base } = project({ 'gw.json': {
    openapi: '3.0.3', info,
    servers: [{ url: 'https://gw.example.test/orders-api' }, { url: '/{region}/orders-api', variables: { region: { default: 'eu', enum: ['eu', 'us'] } } }],
    paths: {
      '/orders': { get: op('doc') },
      '/reports': { servers: [{ url: '/reporting' }], get: op('item'), post: { ...op('operation'), servers: [{ url: '/reporting/v{n}', variables: { n: { default: '2' } } }] } },
    },
  } });
  const { checker, warnings } = loadContracts([{ spec: 'gw.json' }], base);
  assert.deepEqual(warnings, []);
  assert.equal(who(checker, 'GET', '/orders-api/orders'), 'doc');
  assert.equal(who(checker, 'GET', '/eu/orders-api/orders'), 'doc');
  assert.equal(who(checker, 'GET', '/us/orders-api/orders'), 'doc');
  assert.equal(who(checker, 'GET', '/asia/orders-api/orders'), 'none'); // not one of the declared values
  assert.equal(who(checker, 'GET', '/orders'), 'none'); // the document's servers apply: no bare path
  assert.equal(who(checker, 'GET', '/reporting/reports'), 'item'); // a path item's servers replace the document's
  assert.equal(who(checker, 'GET', '/orders-api/reports'), 'none');
  // an operation's servers; an open variable inside a segment (v{n}) takes its default, a whole-segment one matches any
  assert.equal(who(checker, 'POST', '/reporting/v2/reports'), 'operation');
  assert.equal(who(checker, 'POST', '/reporting/v7/reports'), 'none');
  assert.equal(who(checker, 'POST', '/reporting/reports'), 'none');
  // an explicit basePath is authoritative over every servers list
  const fixed = loadContracts([{ spec: 'gw.json', basePath: '/x' }], base).checker;
  assert.equal(who(fixed, 'GET', '/x/orders'), 'doc');
  assert.equal(who(fixed, 'POST', '/x/reports'), 'operation');
  assert.equal(who(fixed, 'GET', '/eu/orders-api/orders'), 'none');
});

test('FQA-43: across contracts, origin binding first, then the most specific match; an exact tie is not guessed', () => {
  const { base } = project({
    'orders.json': { openapi: '3.0.3', info, servers: [{ url: '/api' }], paths: { '/orders/{id}': { get: op('ordersTemplate') }, '/items': { get: op('ordersItems') } } },
    'gateway.json': { openapi: '3.0.3', info, servers: [{ url: '/api' }], paths: { '/orders/summary': { get: op('gatewayLiteral') }, '/items': { get: op('gatewayItems') } } },
    'partner.json': { openapi: '3.0.3', info, servers: [{ url: '/api' }], paths: { '/items': { get: op('partnerItems') } } },
  });
  const contracts = [{ spec: 'orders.json' }, { spec: 'gateway.json' }, { spec: 'partner.json', origin: 'http://partner.example.test' }];
  const { checker } = loadContracts(contracts, base);
  // a literal path in a later contract beats a template in an earlier one (1.0.6: the first contract won)
  assert.equal(who(checker, 'GET', '/api/orders/summary'), 'gatewayLiteral');
  assert.equal(who(checker, 'GET', '/api/orders/7'), 'ordersTemplate');
  // two unbound contracts describe the same path equally: not evaluated, both named, never a guess
  assert.equal(who(checker, 'GET', '/api/items'), 'not evaluated: matched equally by contracts "orders.json" and "gateway.json"; bind each to its origin or basePath');
  // a contract bound to the request's origin wins over unbound ones; it applies there even to a third-party request
  assert.equal(who(checker, 'GET', '/api/items', { origin: 'http://partner.example.test', firstParty: false }), 'partnerItems');
  assert.equal(who(checker, 'GET', '/api/items', { origin: 'http://partner.example.test' }), 'partnerItems');
  // the same order in any configuration order
  const reversed = loadContracts([...contracts].reverse(), base).checker;
  assert.equal(who(reversed, 'GET', '/api/orders/summary'), 'gatewayLiteral');
  assert.match(who(reversed, 'GET', '/api/items'), /^not evaluated: matched equally/);
});

test('FQA-43: server prefixes are bounded: aliases count against a route limit, an oversized servers list is refused', () => {
  const paths = Object.fromEntries(Array.from({ length: 2600 }, (_, i) => [`/r${i}`, { get: { responses: { 200: { description: 'ok' } } } }]));
  const servers = (n) => Array.from({ length: n }, (_, i) => ({ url: `/v${i}` }));
  // 2,600 operations under 7 prefixes: 18,200 routes, accepted; under 8 prefixes: 20,800, refused whole
  const ok = (() => { const { base } = project({ 'a.json': { openapi: '3.0.3', info, servers: servers(7), paths } }); return loadContracts([{ spec: 'a.json' }], base); })();
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.checker.specs[0].ops.length, 18200);
  const over = (() => { const { base } = project({ 'a.json': { openapi: '3.0.3', info, servers: servers(8), paths } }); return loadContracts([{ spec: 'a.json' }], base); })();
  assert.ok(!over.checker);
  assert.deepEqual(over.warnings, ['contract "a.json": more than 20000 operation paths with their server prefixes']);
  // a servers list that would give more than 16 path prefixes is refused clearly, not cut
  const many = Array.from({ length: 40 }, (_, i) => `t${i}`);
  const { base } = project({ 'v.json': { openapi: '3.0.3', info, servers: [{ url: '/{tenant}/api', variables: { tenant: { default: 't0', enum: many } } }], paths: { '/x': { get: op('open') } } } });
  assert.deepEqual(loadContracts([{ spec: 'v.json' }], base).warnings, ['contract "v.json": a servers list with more than 16 path prefixes']);
  // host variables are never expanded (the host is not used): they never use up the bound
  const host = project({ 'h.json': { openapi: '3.0.3', info, servers: [{ url: 'https://{region}.example.test/{v}/api', variables: { region: { default: 'eu', enum: many }, v: { default: 'v1', enum: ['v1', 'v2'] } } }], paths: { '/x': { get: op('host') } } } });
  const h = loadContracts([{ spec: 'h.json' }], host.base);
  assert.deepEqual(h.warnings, []);
  assert.equal(who(h.checker, 'GET', '/v2/api/x'), 'host');
  assert.equal(who(h.checker, 'GET', '/v3/api/x'), 'none');
});

// ---------------------------------------------------------------- FQA-44: local multi-file references

const CANARY = 'CANARY-SECRET-7720';
const writeTree = (base, files) => { for (const [name, content] of Object.entries(files)) { const f = path.join(base, name); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content)); } };
const split = {
  'openapi.yaml': [
    'openapi: 3.0.3', 'info: {title: split, version: "1"}', 'paths:',
    '  /orders/{id}: {$ref: "paths/orders.yaml#/one"}',
    '  /orders: {$ref: "./paths/orders.yaml#/list"}',
    '  /health: {$ref: "paths/missing.yaml"}', ''].join('\n'),
  'paths/orders.yaml': [
    'one:', '  get:', '    responses:', '      "200": {description: one, content: {application/json: {schema: {$ref: "../schemas/order.yaml#/Order"}}}}',
    '      "404": {$ref: "../common.json#/responses/NotFound"}',
    'list:', '  get:', '    responses:', '      "200": {description: list, content: {application/json: {schema: {type: array, items: {$ref: "../schemas/order.yaml#/Order"}}}}}', ''].join('\n'),
  'schemas/order.yaml': [
    'Order:', '  type: object', '  required: [id, lines]', '  properties:', '    id: {type: integer}', '    note: {type: string, nullable: true}',
    '    lines: {type: array, items: {$ref: "line.yaml#/Line"}}', ''].join('\n'),
  'schemas/line.yaml': ['Line:', '  type: object', '  required: [sku]', '  properties:', '    sku: {type: string}', '    parent: {$ref: "order.yaml#/Order"}', ''].join('\n'),
  'common.json': { responses: { NotFound: { description: 'missing', content: { 'application/json': { schema: { $ref: '#/Error' } } } } }, Error: { type: 'object', required: ['error'] } },
};

test('FQA-44: a contract split over local files is checked like one file: nested relative refs, fragments, recursion', () => {
  const { base } = project(); writeTree(base, split);
  const { checker, warnings } = loadContracts([{ spec: 'openapi.yaml' }], base);
  assert.deepEqual(warnings, []);
  const body = (p, s, v) => checker.checkBody(rec('GET', p, s), v);
  assert.deepEqual(body('/orders/7', 200, { id: 7, note: null, lines: [{ sku: 'a', parent: { id: 1, lines: [] } }] }).issues, []);
  assert.match(body('/orders/7', 200, { id: 7, lines: [{ parent: { id: 'x', lines: [] } }] }).issues[0].message, /\/lines\/\*\/parent\/id must be integer|required property 'sku'/);
  assert.match(body('/orders', 200, [{ id: 1 }]).issues[0].message, /required property 'lines'/);
  // a shared response from another file, whose own refs are relative to that file
  assert.match(body('/orders/7', 404, {}).issues[0].message, /required property 'error'/);
  // a missing file: its path is not evaluated, with the reason; never matched to a neighbouring template
  assert.deepEqual(checker.checkResponse(rec('GET', '/health', 200)), { matched: true, issues: [], notEvaluated: '$ref file paths/missing.yaml not found' });
});

test('FQA-44: a changed, removed or newly created referenced file is seen at the next session', async () => {
  const { utimesSync } = await import('node:fs');
  const { base } = project(); writeTree(base, split);
  const first = loadContracts([{ spec: 'openapi.yaml' }], base).checker;
  assert.equal(loadContracts([{ spec: 'openapi.yaml' }], base).checker.specs[0], first.specs[0]); // unchanged: reused
  // same size, same modification time: still seen (change time, inode)
  const line = path.join(base, 'schemas/line.yaml');
  const t = new Date('2026-06-01T10:00:00Z'); utimesSync(line, t, t);
  const again = loadContracts([{ spec: 'openapi.yaml' }], base).checker;
  writeFileSync(line, split['schemas/line.yaml'].replace('required: [sku]', 'required: [qty]')); utimesSync(line, t, t);
  const changed = loadContracts([{ spec: 'openapi.yaml' }], base).checker;
  assert.notEqual(changed.specs[0], again.specs[0]);
  assert.match(changed.checkBody(rec('GET', '/orders/7', 200), { id: 1, lines: [{ sku: 'a' }] }).issues[0].message, /required property 'qty'/);
  assert.deepEqual(again.checkBody(rec('GET', '/orders/7', 200), { id: 1, lines: [{ sku: 'a' }] }).issues, []); // the earlier session keeps its version
  // the missing file appears: the next session resolves it
  writeTree(base, { 'paths/missing.yaml': 'get: {responses: {"200": {description: ok}}}\n' });
  const healed = loadContracts([{ spec: 'openapi.yaml' }], base).checker.checkResponse(rec('GET', '/health', 200));
  assert.equal(healed.notEvaluated, undefined);
  assert.deepEqual(healed.issues, []);
});

test('FQA-44: only local files inside the allowed directories are read; URLs are never fetched', async () => {
  const http = await import('node:http');
  let hits = 0;
  const srv = http.createServer((q, s) => { hits++; s.end('{}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
  const { root, base } = project();
  writeTree(path.dirname(root), { [`fq-108-outside-${path.basename(root)}.yaml`]: 'X: {type: object}\n' });
  const refs = {
    '/url': `http://127.0.0.1:${port}/x.yaml#/X`, '/file-url': 'file:///etc/passwd', '/unc': '//server/share/x.yaml#/X',
    '/absolute': '/etc/passwd#/X', '/drive': 'C:/Windows/win.ini#/X', '/escape': `../../fq-108-outside-${path.basename(root)}.yaml#/X`,
    '/encoded': `%2e%2e/%2e%2e/fq-108-outside-${path.basename(root)}.yaml#/X`, '/anchor': 'schemas.yaml#Order',
  };
  writeTree(base, {
    'api.json': { openapi: '3.0.3', info, paths: Object.fromEntries(Object.entries(refs).map(([p, ref]) => [p, { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: ref } } } } } } }])) },
    'schemas.yaml': 'Order: {type: object}\n',
  });
  const { checker, warnings } = loadContracts([{ spec: 'api.json' }], base);
  assert.deepEqual(warnings, []);
  const why = (p) => checker.checkBody(rec('GET', p, 200), {}).notEvaluated;
  assert.equal(why('/url'), 'remote $ref is not resolved');
  assert.equal(why('/file-url'), 'remote $ref is not resolved');
  assert.equal(why('/unc'), 'remote $ref is not resolved');
  assert.equal(why('/absolute'), '$ref /etc/passwd is not a relative path');
  assert.equal(why('/drive'), '$ref C:/Windows/win.ini is not a relative path');
  assert.match(why('/escape'), /^\$ref file \.\.\/\.\.\/fq-108-outside-.* is outside the fastqa and project directories$/);
  assert.match(why('/encoded'), /is outside the fastqa and project directories$/);
  assert.equal(why('/anchor'), '$ref schemas.yaml#Order: only JSON pointer fragments are supported');
  assert.ok(!JSON.stringify(warnings).includes(root) && !why('/escape').includes(root), 'no absolute path in a message');
  assert.equal(hits, 0, 'nothing was fetched');
  } finally { srv.close(); }
});

test('FQA-44: broken, hostile, oversized or unsupported referenced files: bounded, explained, no content in messages', () => {
  const ref = (p, r) => [p, { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: r } } } } } } }];
  const { base } = project();
  const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]', ...Array.from({ length: 8 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)},*${String.fromCharCode(97 + i)}]`), 'X: {type: object}', ''].join('\n');
  writeTree(base, {
    'api.json': { openapi: '3.0.3', info, paths: Object.fromEntries([ref('/broken', 'broken.yaml#/X'), ref('/bomb', 'bomb.yaml#/X'), ref('/ok', 'ok.json#/X')]) },
    'broken.yaml': `X: {type: object\n  secret: ${CANARY}\n`, 'bomb.yaml': bomb, 'ok.json': { X: { type: 'object', required: ['a'] } },
  });
  const { checker } = loadContracts([{ spec: 'api.json' }], base);
  const why = (p) => checker.checkBody(rec('GET', p, 200), {}).notEvaluated ?? checker.checkBody(rec('GET', p, 200), {}).issues[0]?.message;
  assert.match(why('/broken'), /^\$ref file broken\.yaml: not valid YAML \(line \d+\)$/);
  assert.match(why('/bomb'), /^\$ref file bomb\.yaml: YAML aliases are circular or expand too much$/);
  assert.match(why('/ok'), /required property 'a'/); // one broken file does not stop the others
  assert.ok(!JSON.stringify(checker.checkBody(rec('GET', '/broken', 200), {})).includes(CANARY));
  // a referenced file that uses $id: the whole contract is refused (it would resolve against the wrong file)
  const id = project(); writeTree(id.base, { 'api.json': { openapi: '3.1.0', info, paths: Object.fromEntries([ref('/x', 's.json#/X')]) }, 's.json': { X: { $id: 'https://example.test/x', type: 'object' } } });
  assert.deepEqual(loadContracts([{ spec: 'api.json' }], id.base).warnings, ['contract "api.json": a referenced file uses $id or anchors, which local file references do not support; bundle the contract into one file']);
  // referenced files together over the size limit: refused whole
  const big = project(); const pad = 'x'.repeat(3_000_000);
  writeTree(big.base, { 'api.json': { openapi: '3.0.3', info, paths: Object.fromEntries([ref('/a', 'a.json#/X'), ref('/b', 'b.json#/X')]) }, 'a.json': { X: { type: 'object', description: pad } }, 'b.json': { X: { type: 'object', description: pad } } });
  assert.deepEqual(loadContracts([{ spec: 'api.json' }], big.base).warnings, ['contract "api.json": referenced files larger than 5 MiB together']);
  // more referenced files than the bound
  const many = project();
  writeTree(many.base, { 'api.json': { openapi: '3.0.3', info, paths: Object.fromEntries(Array.from({ length: 205 }, (_, i) => ref(`/p${i}`, `s/f${i}.json#/X`))) }, ...Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`s/f${i}.json`, { X: { type: 'object' } }])) });
  assert.deepEqual(loadContracts([{ spec: 'api.json' }], many.base).warnings, ['contract "api.json": more than 200 referenced files']);
});

test('FQA-44: a single-file contract is not walked for file references; Swagger 2.0 splits work too', () => {
  const { base } = project(); writeTree(base, {
    'swagger.yaml': ['swagger: "2.0"', 'info: {title: s, version: "1"}', 'produces: [application/json]', 'paths:', '  /items: {$ref: "items.yaml"}', ''].join('\n'),
    'items.yaml': ['get:', '  responses:', '    "200": {description: ok, schema: {$ref: "#/definitions/Item"}}', 'definitions:', '  Item: {type: object, required: [id], properties: {id: {type: integer}, note: {type: string, x-nullable: true}}}', ''].join('\n'),
  });
  const { checker, warnings } = loadContracts([{ spec: 'swagger.yaml' }], base);
  assert.deepEqual(warnings, []);
  assert.deepEqual(checker.checkBody(rec('GET', '/items', 200), { id: 1, note: null }).issues, []);
  assert.match(checker.checkBody(rec('GET', '/items', 200), { note: 'a' }).issues[0].message, /required property 'id'/);
});

// ---------------------------------------------------------------- third review: fixes to FQA-43/44

test('review: a $ref that lands on a string, a number or a prose file is not evaluated, never an always-valid schema', () => {
  const { base } = project(); writeTree(base, {
    'api.yaml': ['openapi: 3.0.3', 'info: {title: t, version: "1"}', 'paths:',
      '  /prose: {get: {responses: {"200": {description: d, content: {application/json: {schema: {$ref: "docs/order.md"}}}}}}}',
      '  /typo: {get: {responses: {"200": {description: d, content: {application/json: {schema: {$ref: "s.yaml#/Order/type"}}}}}}}',
      '  /ok: {get: {responses: {"200": {description: d, content: {application/json: {schema: {$ref: "s.yaml#/Order"}}}}}}}', ''].join('\n'),
    'docs/order.md': 'An order is what a customer buys.\n', 's.yaml': 'Order: {type: object, required: [id]}\n',
  });
  const { checker } = loadContracts([{ spec: 'api.yaml' }], base);
  const r = (p) => checker.checkBody(rec('GET', p, 200), {});
  assert.equal(r('/prose').notEvaluated, '$ref file docs/order.md: not a JSON or YAML object');
  assert.match(r('/typo').notEvaluated, /^unsupported schema: \$ref #\/x-fastqa-files\/f\d\/Order\/type does not point to a schema$/);
  assert.match(r('/ok').issues[0].message, /required property 'id'/);
});

test('review: an unresolved path more specific than another contract\'s template owns the request; a duplicate entry is one contract', () => {
  const { base } = project(); writeTree(base, {
    'gateway.json': { openapi: '3.0.3', info, paths: { '/orders/export': { $ref: 'paths/export.yaml' } } },
    'orders.json': { openapi: '3.0.3', info, paths: { '/orders/{id}': { get: op('id') } } },
  });
  const { checker } = loadContracts([{ spec: 'gateway.json' }, { spec: 'orders.json' }], base);
  assert.equal(who(checker, 'GET', '/orders/export'), 'not evaluated: $ref file paths/export.yaml not found');
  assert.equal(who(checker, 'GET', '/orders/7'), 'id');
  // the same contract twice in the configuration: checked once, never "matched equally" by itself
  const twice = loadContracts([{ spec: 'orders.json' }, { spec: 'orders.json' }], base).checker;
  assert.equal(who(twice, 'GET', '/orders/7'), 'id');
});

test('review: a bundled file is re-based everywhere: vendor extensions, and names that look like keywords', () => {
  const { base } = project(); writeTree(base, {
    'api.json': { openapi: '3.0.3', info, paths: {
      '/a': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'shared.yaml#/x-models/Order' } } } } } } },
      '/b': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'names.yaml#/default' } } } } } } } },
      components: { schemas: { Item: { type: 'object' } } } },
    'shared.yaml': 'x-models:\n  Order: {type: object, properties: {items: {type: array, items: {$ref: "#/components/schemas/Item"}}}}\ncomponents:\n  schemas:\n    Item: {type: object, required: [sku]}\n',
    'names.yaml': 'default: {type: object, properties: {n: {type: integer, minimum: 0, exclusiveMinimum: true}}}\n',
  });
  const { checker } = loadContracts([{ spec: 'api.json' }], base);
  // the file's own Item (sku required), never the root's loose one
  assert.match(checker.checkBody(rec('GET', '/a', 200), { items: [{}] }).issues[0].message, /required property 'sku'/);
  // a schema named "default" in a file of schemas is converted like any other (boolean exclusiveMinimum)
  assert.match(checker.checkBody(rec('GET', '/b', 200), { n: 0 }).issues[0].message, /\/n must be > 0/);
});

test('review: a file that could not be used is read once; the files of one contract share one expansion budget', () => {
  const { base } = project();
  const broken = 'X: {type: object\n' + '# padding\n'.repeat(100_000);
  writeTree(base, { 'api.json': { openapi: '3.0.3', info, paths: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/p${i}`, { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'broken.yaml#/X' } } } } } } }])) }, 'broken.yaml': broken });
  const { checker, warnings } = loadContracts([{ spec: 'api.json' }], base);
  assert.deepEqual(warnings, []); // 6 refs to a 1 MiB broken file: one read, never "larger than 5 MiB together"
  assert.match(checker.checkBody(rec('GET', '/p5', 200), {}).notEvaluated, /^\$ref file broken\.yaml: not valid YAML/);
  // two small YAML files whose aliases (99, under the per-file bound) expand to 6 MB each: over 10 MiB together
  const big = 'x'.repeat(60_000);
  const bomb = ['s: &s "' + big + '"', 'l: [' + Array.from({ length: 99 }, () => '*s').join(',') + ']', 'X: {type: object}', ''].join('\n');
  const e = project(); writeTree(e.base, { 'api.json': { openapi: '3.0.3', info, paths: { '/a': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'a.yaml#/X' } } } } } } }, '/b': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'b.yaml#/X' } } } } } } } } }, 'a.yaml': bomb, 'b.yaml': bomb });
  assert.deepEqual(loadContracts([{ spec: 'api.json' }], e.base).warnings, ['contract "api.json": the contract and its referenced files expand to more than 10 MiB together']);
});

test('review: a file that was too large or not a file is read again once it changes; a contract in .fastqa may use project files', () => {
  const { root, base } = project();
  writeTree(base, { 'api.json': { openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: '../schemas/x.json#/X' } } } } } } } } } });
  mkdirSync(path.join(root, 'schemas', 'x.json'), { recursive: true }); // a directory where the file should be
  assert.equal(loadContracts([{ spec: 'api.json' }], base).checker.checkBody(rec('GET', '/x', 200), {}).notEvaluated, '$ref file ../schemas/x.json: not a file');
  rmSync(path.join(root, 'schemas', 'x.json'), { recursive: true });
  writeFileSync(path.join(root, 'schemas', 'x.json'), JSON.stringify({ X: { type: 'object', description: 'x'.repeat(6_000_000) } }));
  assert.equal(loadContracts([{ spec: 'api.json' }], base).checker.checkBody(rec('GET', '/x', 200), {}).notEvaluated, '$ref file ../schemas/x.json: larger than 5 MiB');
  writeFileSync(path.join(root, 'schemas', 'x.json'), JSON.stringify({ X: { type: 'object', required: ['ok'] } }));
  assert.match(loadContracts([{ spec: 'api.json' }], base).checker.checkBody(rec('GET', '/x', 200), {}).issues[0].message, /required property 'ok'/);
});

test('review: a linked directory of referenced files: a retarget is seen, a link out of the project is refused', (t) => {
  const { root, base } = project();
  writeTree(base, { 'api.json': { openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'shared/x.json#/X' } } } } } } } } },
    'a/x.json': { X: { type: 'object', required: ['a'] } }, 'b/x.json': { X: { type: 'object', required: ['b'] } } });
  const link = path.join(base, 'shared');
  const point = (to) => { try { unlinkSync(link); } catch { try { rmdirSync(link); } catch { /* none yet */ } } symlinkSync(to, link, 'junction'); };
  try { point(path.join(base, 'a')); } catch (e) { t.skip(`links not available here (${e.code})`); return; }
  const need = () => loadContracts([{ spec: 'api.json' }], base).checker.checkBody(rec('GET', '/x', 200), {});
  assert.match(need().issues[0].message, /required property 'a'/);
  point(path.join(base, 'b'));
  assert.match(need().issues[0].message, /required property 'b'/);
  const outside = mkdtempSync(path.join(tmpdir(), 'fq-108-out-'));
  writeFileSync(path.join(outside, 'x.json'), JSON.stringify({ X: { type: 'object' } }));
  point(outside);
  assert.equal(need().notEvaluated, '$ref file shared/x.json is outside the fastqa and project directories');
  try { unlinkSync(link); } catch { rmdirSync(link); }
  assert.ok(!root.includes('fq-108-out-'));
});

test('review: a contract cannot write the marker of an unresolved reference', () => {
  const { base } = project(); writeTree(base, { 'api.json': { openapi: '3.0.3', info, paths: { '/x': { get: { responses: { 200: { description: 'd', content: { 'application/json': { schema: { $ref: 'fastqa-unresolved:any text the contract likes' } } } } } } } } } });
  assert.equal(loadContracts([{ spec: 'api.json' }], base).checker.checkBody(rec('GET', '/x', 200), {}).notEvaluated, 'remote $ref is not resolved');
});

test('FASTQA_CHROME is the name of an installed browser, or else a path', async () => {
  const { channelOf } = await import('../dist/session.js');
  assert.equal(channelOf('chrome'), 'chrome');
  assert.equal(channelOf(' MSEdge '), 'msedge');
  assert.equal(channelOf('chrome-beta'), 'chrome-beta');
  for (const p of ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', 'chromium', './chrome', '', undefined]) assert.equal(channelOf(p), undefined, String(p));
});

// ── the bundled browser is fetched by fastqa itself when it is missing or older than this Playwright wants ──
const fsOf = (paths) => ({
  exists: (p) => paths.includes(p.replace(/\\/g, '/')),
  list: (d) => [...new Set(paths.filter((p) => p.startsWith(d.replace(/\\/g, '/') + '/')).map((p) => p.slice(d.replace(/\\/g, '/').length + 1).split('/')[0]))],
});
const EXE = '/reg/chromium-1255/chrome-linux/chrome';
const SHELL_OK = '/reg/chromium_headless_shell-1255/INSTALLATION_COMPLETE';
const FULL_OK = '/reg/chromium-1255/INSTALLATION_COMPLETE';

test('browser need: there, missing, or an older one is there', async () => {
  const { needOf } = await import('../dist/browsers.js');
  assert.equal(needOf(EXE, true, fsOf([SHELL_OK])), 'ok');
  assert.equal(needOf(EXE, true, fsOf([])), 'missing');
  assert.equal(needOf(EXE, true, fsOf(['/reg/ffmpeg-1011/INSTALLATION_COMPLETE'])), 'missing', 'another tool of Playwright is not an older browser');
  assert.equal(needOf(EXE, true, fsOf(['/reg/chromium_headless_shell-1200/INSTALLATION_COMPLETE'])), 'update');
  assert.equal(needOf(EXE, true, fsOf(['/reg/chromium-1200/INSTALLATION_COMPLETE'])), 'update');
  // a folder that was begun and not finished is not an installed browser
  assert.equal(needOf(EXE, true, fsOf(['/reg/chromium_headless_shell-1255/chrome-headless-shell-linux/chrome'])), 'missing');
  // a headless session runs in the shell, a headed one in the full Chromium: each is judged on its own
  assert.equal(needOf(EXE, true, fsOf([FULL_OK])), 'missing');
  assert.equal(needOf(EXE, false, fsOf([FULL_OK])), 'ok');
  assert.equal(needOf(EXE, false, fsOf([SHELL_OK])), 'missing');
  // Windows separators
  assert.equal(needOf('C:\\Users\\a\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe', true, fsOf(['C:/Users/a/AppData/Local/ms-playwright/chromium_headless_shell-1255/INSTALLATION_COMPLETE'])), 'ok');
  assert.equal(needOf('C:\\Users\\a\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe', true, fsOf(['C:/Users/a/AppData/Local/ms-playwright/chromium_headless_shell-1200/INSTALLATION_COMPLETE'])), 'update');
  // a path fastqa cannot read a revision from says nothing: no download is started on a guess
  assert.equal(needOf('/opt/browsers/chrome', true, fsOf([])), 'ok');
});

const installOf = async (o = {}) => {
  const { BrowserInstall } = await import('../dist/browsers.js');
  const calls = []; let need = o.need ?? 'missing'; let finish;
  const run = o.run ?? (() => { calls.push(1); return new Promise((res) => { finish = (code = 0, tail = '', after = 'ok') => { need = after; res({ code, tail }); }; }); });
  const inst = new BrowserInstall({ env: o.env ?? {}, need: () => need, run, version: () => '159', now: o.now ?? (() => 0) });
  return { inst, calls, finish: (...a) => finish(...a), setNeed: (n) => { need = n; } };
};

test('browser install: a missing browser starts one download, and a second ask starts no second', async () => {
  const { inst, calls, finish } = await installOf();
  assert.equal(inst.ensure(EXE).state, 'running');
  assert.equal(inst.ensure(EXE).state, 'running');
  assert.equal(calls.length, 1);
  assert.equal(inst.state.need, 'missing');
  finish(0);
  assert.equal((await inst.wait(1000)).state, 'done');
  assert.equal(inst.ensure(EXE).state, 'done');
  assert.equal(calls.length, 1);
});

test('browser install: an older browser is updated, and one that is there is left alone', async () => {
  const old = await installOf({ need: 'update' });
  assert.equal(old.inst.ensure(EXE).state, 'running');
  assert.equal(old.inst.state.need, 'update');
  const there = await installOf({ need: 'ok' });
  assert.equal(there.inst.ensure(EXE).state, 'ok');
  assert.equal(there.calls.length, 0);
});

test('browser install: nothing is downloaded when it is turned off or another browser is chosen', async () => {
  for (const [env, why] of [
    [{ FASTQA_BROWSER_INSTALL: 'off' }, 'FASTQA_BROWSER_INSTALL=off'],
    [{ FASTQA_BROWSER_INSTALL: 'OFF' }, 'FASTQA_BROWSER_INSTALL=off'],
    [{ FASTQA_BROWSER_INSTALL: '0' }, 'FASTQA_BROWSER_INSTALL=off'],
    [{ PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }, 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD is set'],
    [{ FASTQA_CHROME: 'chrome' }, 'FASTQA_CHROME names the browser'],
    [{ FASTQA_CDP_URL: 'http://127.0.0.1:9222' }, 'FASTQA_CDP_URL names the browser'],
  ]) {
    const { inst, calls } = await installOf({ env });
    const st = inst.ensure(EXE);
    assert.equal(st.state, 'off', JSON.stringify(env));
    assert.equal(st.why, why);
    assert.equal(calls.length, 0, JSON.stringify(env));
  }
  // the opposite: an empty or other value leaves it on
  for (const env of [{ FASTQA_BROWSER_INSTALL: '' }, { FASTQA_BROWSER_INSTALL: 'on' }, { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '' }]) {
    const { inst, calls } = await installOf({ env });
    assert.equal(inst.ensure(EXE).state, 'running', JSON.stringify(env));
    assert.equal(calls.length, 1);
  }
});

test('browser install: a download that fails says why, and is not started again', async () => {
  const a = await installOf();
  a.inst.ensure(EXE); a.finish(1, 'Downloading Chromium 159\n\nError: getaddrinfo ENOTFOUND cdn.playwright.dev\n    at node:dns:1\n', 'missing');
  const st = await a.inst.wait(1000);
  assert.equal(st.state, 'failed');
  assert.equal(st.why, 'Error: getaddrinfo ENOTFOUND cdn.playwright.dev');
  assert.equal(a.inst.ensure(EXE).state, 'failed');
  assert.equal(a.calls.length, 1);
  // the installer's last error only says that a download failed: the cause is the error before it
  const w = await installOf();
  w.inst.ensure(EXE); w.finish(1, "Downloading Chrome for Testing 159.0.8154.6 (playwright chromium v1255)\u001b[2m from http://127.0.0.1:9/x.zip\u001b[22m\nError: connect ECONNREFUSED 127.0.0.1:9\n    at TCPConnectWrap.afterConnect (node:net:1637:16) {\n  errno: -4078,\n  code: 'ECONNREFUSED',\n}\nFailed to install browsers\nError: Failed to download Chrome for Testing 159.0.8154.6 (playwright chromium v1255), caused by\nError: Download failure, code=1\n    at ChildProcess.<anonymous> (coreBundle.js:34127:32)\n", 'missing');
  assert.equal((await w.inst.wait(1000)).why, 'Error: connect ECONNREFUSED 127.0.0.1:9');
  // no line names an error: the last line, without the colour codes of a terminal
  const n = await installOf();
  n.inst.ensure(EXE); n.finish(3, 'Downloading\n\u001b[31mno space left on device\u001b[39m\n', 'missing');
  assert.equal((await n.inst.wait(1000)).why, 'no space left on device');
  // no output at all
  const q = await installOf();
  q.inst.ensure(EXE); q.finish(7, '', 'missing');
  assert.equal((await q.inst.wait(1000)).why, 'the installer ended with code 7');
  // the installer could not be started at all
  const b = await installOf({ run: () => Promise.reject(new Error('spawn ENOENT')) });
  b.inst.ensure(EXE);
  assert.deepEqual([(await b.inst.wait(1000)).state, b.inst.state.why], ['failed', 'spawn ENOENT']);
  // it ended well and the browser is still not there: not "done"
  const c = await installOf();
  c.inst.ensure(EXE); c.finish(0, '', 'missing');
  assert.deepEqual([(await c.inst.wait(1000)).state, c.inst.state.why], ['failed', 'the installer ended without the browser']);
});

test('browser install: a wait ends with the download or with its time, whichever is first', async () => {
  const a = await installOf();
  a.inst.ensure(EXE);
  const t = Date.now();
  assert.equal((await a.inst.wait(60)).state, 'running');
  assert.ok(Date.now() - t >= 50 && Date.now() - t < 1000, `waited ${Date.now() - t} ms`);
  // nothing to wait for: at once
  const b = await installOf({ need: 'ok' });
  b.inst.ensure(EXE);
  const t2 = Date.now();
  assert.equal((await b.inst.wait(5000)).state, 'ok');
  assert.ok(Date.now() - t2 < 500);
});

test('browser install: a wait ends by itself when nothing else keeps the process alive', () => {
  // The timer of the wait once did not hold the process: with a download that had not ended and no other work, Node
  // left with the wait still pending (exit 13), and under the test runner of Node 20 and 22 every later test was cancelled.
  const code = `import { BrowserInstall } from ${JSON.stringify(dist('browsers.js'))};
    const inst = new BrowserInstall({ env: {}, need: () => 'missing', run: () => new Promise(() => {}), version: () => '159', now: () => 0 });
    inst.ensure(${JSON.stringify(EXE)});
    console.log('wait ended: ' + (await inst.wait(60)).state);`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim(), 'wait ended: running');
});

test('browser install: a browser that is missing at launch although it looked there is fetched too', async () => {
  const a = await installOf({ need: 'ok' });
  assert.equal(a.inst.ensure(EXE).state, 'ok');
  assert.equal(a.inst.ensure(EXE, true).state, 'running');
  assert.equal(a.calls.length, 1);
  // Playwright has no Chromium of its own for this computer: there is no path, and nothing to fetch
  const { exePath } = await import('../dist/browsers.js');
  assert.equal(exePath({ executablePath: () => { throw new Error('Browser is not supported on current platform'); } }), '');
  assert.equal(exePath({ executablePath: () => EXE }), EXE);
  const none = await installOf({ need: 'missing' });
  assert.equal(none.inst.ensure('').state, 'ok');
  assert.equal(none.inst.ensure('', true).state, 'ok');
  assert.equal(none.calls.length, 0);
  // and not when it is turned off
  const b = await installOf({ need: 'ok', env: { FASTQA_BROWSER_INSTALL: 'off' } });
  b.inst.ensure(EXE);
  assert.equal(b.inst.ensure(EXE, true).state, 'off');
  assert.equal(b.calls.length, 0);
});

test('browser install: the result says once that the browser was downloaded first', async () => {
  let now = 1000;
  const a = await installOf({ now: () => now });
  a.inst.ensure(EXE); now = 19400; a.finish(0);
  await a.inst.wait(1000);
  assert.equal(a.inst.news(), "\n↳ browser: Playwright's Chromium 159 was not on this computer and was downloaded first (18s, once for this version)");
  assert.equal(a.inst.news(), '');
  const b = await installOf({ need: 'update', now: () => now });
  b.inst.ensure(EXE); now += 3000; b.finish(0);
  await b.inst.wait(1000);
  assert.equal(b.inst.news(), "\n↳ browser: the Playwright Chromium on this computer was older; Chromium 159 was downloaded first (3s, once for this version)");
  // nothing was downloaded: nothing to say
  const c = await installOf({ need: 'ok' });
  c.inst.ensure(EXE);
  assert.equal(c.inst.news(), '');
});

test('browser line: a session in the installed browser says so, and why', async () => {
  const { fallbackLine } = await import('../dist/browsers.js');
  const base = { version: '159', now: 53000 };
  assert.equal(fallbackLine('chrome', 'missing', { state: 'running', need: 'missing', startedMs: 1000 }, base),
    "\n↳ browser: the installed Chrome, not Playwright's Chromium 159: that is still being downloaded (52s so far). An open after every session is closed runs in it once it is there; a result can differ between the two");
  assert.equal(fallbackLine('msedge', 'missing', { state: 'failed', need: 'update', why: 'Error: getaddrinfo ENOTFOUND cdn.playwright.dev' }, base),
    "\n↳ browser: the installed Edge, not Playwright's Chromium 159: its download failed (Error: getaddrinfo ENOTFOUND cdn.playwright.dev). \"npx playwright install chromium\" gets it; a result can differ between the two");
  assert.equal(fallbackLine('chrome', 'missing', { state: 'off', need: 'missing', why: 'FASTQA_BROWSER_INSTALL=off' }, base),
    "\n↳ browser: the installed Chrome, not Playwright's Chromium 159: that is not on this computer and its download is turned off (FASTQA_BROWSER_INSTALL=off). A result can differ between the two");
  assert.equal(fallbackLine('chrome', 'missing', { state: 'done', need: 'missing' }, base),
    "\n↳ browser: the installed Chrome, not Playwright's Chromium 159: that is on this computer now, downloaded after this browser was started. close every session and open again to run in it; a result can differ between the two");
  // the bundled one is there and did not start (a missing system library, for one)
  assert.equal(fallbackLine('chrome', 'error while loading shared libraries: libnss3.so', { state: 'ok' }, base),
    "\n↳ browser: the installed Chrome, not Playwright's Chromium 159: that did not start (error while loading shared libraries: libnss3.so). A result can differ between the two");
  // the opposite: no fallback, no line
  assert.equal(fallbackLine('bundled', undefined, { state: 'ok' }, base), '');
  assert.equal(fallbackLine('chrome', undefined, { state: 'off', why: 'FASTQA_CHROME names the browser' }, base), '');
});

test('browser launch: when no browser starts, the error says what the download is doing', async () => {
  const { launchHint } = await import('../dist/browsers.js');
  assert.equal(launchHint({ state: 'running', need: 'missing', startedMs: 1000 }, 46000), "Playwright's Chromium is still being downloaded (45s so far): open again in a moment, or set FASTQA_CHROME.");
  assert.equal(launchHint({ state: 'failed', need: 'missing', why: 'Error: ENOSPC' }, 0), 'The download of Playwright\'s Chromium failed (Error: ENOSPC). Run "npx playwright install chromium" or set FASTQA_CHROME.');
  assert.equal(launchHint({ state: 'off', need: 'missing', why: 'FASTQA_BROWSER_INSTALL=off' }, 0), 'Playwright\'s Chromium is not on this computer and its download is turned off (FASTQA_BROWSER_INSTALL=off). Run "npx playwright install chromium" or set FASTQA_CHROME.');
  // the browser the user named did not start: the download has nothing to do with it
  for (const st of [{ state: 'off', need: 'missing', why: 'FASTQA_CHROME names the browser' }, { state: 'ok', need: 'ok' }, { state: 'idle' }, { state: 'done', need: 'missing' }]) {
    assert.equal(launchHint(st, 0), 'Run "npx playwright install chromium" or set FASTQA_CHROME.', st.state);
  }
});

test('browser install: the command is Playwright\'s own installer, run by this Node', async () => {
  const { installCommand } = await import('../dist/browsers.js');
  const { existsSync } = await import('node:fs');
  const c = installCommand();
  assert.equal(c.file, process.execPath);
  assert.deepEqual(c.args.slice(1), ['install', 'chromium']);
  assert.match(c.args[0].replace(/\\/g, '/'), /node_modules\/playwright\/cli\.js$/);
  assert.ok(existsSync(c.args[0]));
});

// ── a value that did not hold: what counts as another value, and how it is said ──
test('kept: the same value written differently is the same value', async () => {
  const { sameValue } = await import('../dist/kept.js');
  for (const [a, b] of [
    ['4', '4'], ['4', '4.00'], ['4', ' 4 '], ['1000', '1,000.00'], ['1000', '1.000,00'], ['1000', '1 000'], ['12.5', '12,50'], ['46', '$46.00'], ['15', '15%'],
    ['5555550123', '(555) 555-0123'], ['+1 555 555 0123', '15555550123'], [' ann lee', 'Ann Lee'], ['EUR', 'eur'],
    ['2026-12-06', '06/12/2026'], ['12.06.2026', '2026-12-06'], ['New Y', 'New York'], ['', ''],
    // a unit or a word around the number, a date with its month as a word or a short year, a time, a country code
    ['5', '5 kg'], ['4', 'Qty: 4'], ['2026-12-06', 'Dec 6, 2026'], ['2026-12-06', 'Sunday, 6th December 2026'], ['06/12/26', '2026-12-06'],
    ['9:00', '09:00 AM'], ['5555550123', '+1 (555) 555-0123'], ['york', 'New York, NY'], ['Lee', 'Ann Lee'],
    // the same day in other words and orders, an amount with its currency or in the way of a language, a name reordered, an address's case
    ['2026-12-06', '6.12.2026'], ['2026-12-06', '6.12.2026 г.'], ['2026-12-06', '6th of December 2026'], ['2026-12-06', 'Sunday, December 6, 2026'],
    ['2026-12-06', '2026年12月6日'], ['10', '$10.00'], ['12,50 лв.', '12.50'], ['1 234,56 лв.', '1234.56'], ['1 234,56 €', '1 234,56 €'],
    ['John Smith', 'Smith, John'], ['Ann@Example.com', 'ann@example.com'],
    // what a page puts before a value may go again: a country code, a URL's scheme
    ['+1 555 555 0123', '555 555 0123'], ['https://example.com', 'example.com'],
    // a phone number in its national form, and back
    ['+359 88 123 4567', '088 123 4567'], ['088 123 4567', '+359 88 123 4567'], ['+44 20 7946 0958', '020 7946 0958'],
    // what cannot be told apart is not called different: 6 December or 12 June, 1 or 1000, a name or its suggestion
    ['06/12/2026', '2026-06-12'], ['06/12/2026', 'Dec 6, 2026'], ['1,000', '1.000'], ['Ann', 'Anna'],
    // the same marks, each number with its own: a short year, a leading zero
    ['06/12/26', '06/12/2026'], ['6.12.2026', '06.12.2026'],
    // a currency by its sign, its code or its local name; a time of day in 24 or 12 hours, with "Uhr", seconds dropped
    ['1500 лв.', '1 500,00 BGN'], ['15 EUR', '€15.00'], ['100 PLN', '100 zł'], ['50 lei', '50 RON'],
    ['14:30', '2:30 PM'], ['14.30 Uhr', '14:30'], ['14h30', '2:30 pm'], ['2:30 PM', '2:30'], ['12:30 AM', '12:30'], ['14:30:00', '14:30'],
  ]) assert.equal(sameValue(a, b), true, `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
  // …unless the language of the page tells the order: a day first in Bulgarian, German or British English, a month
  // first in the US. A page in "en" or "en-US" (what many pages say whatever they write) tells none.
  for (const [a, b, lang, same] of [
    ['06/12/2026', '6 декември 2026', 'bg', true], ['06/12/2026', '12 юни 2026', 'bg', false], ['06/12/2026', '2026-12-06', 'de', true],
    ['06/12/2026', '2026-06-12', 'de', false], ['06/12/2026', '2026-06-12', 'en-GB', false], ['06/12/2026', '2026-06-12', 'en-CA', true],
    ['06/12/2026', '2026-06-12', 'en', true], ['06/12/2026', '2026-12-06', 'en-US', true], ['25/12/2026', '2026-12-25', 'en-CA', true],
  ]) assert.equal(sameValue(a, b, { lang }), same, `${a} and ${b} (${lang})`);
  // a number that reads two ways ("1,000": 1 or 1000) is settled where the language writes a decimal point and a comma
  // for thousands, as a program does (not en, en-US). A page with a decimal comma may take a typed "1.234" and show
  // "1,234", the same number in its own way: nothing is settled there, nor for a lang the runtime does not know
  for (const [a, b, lang, same] of [
    ['1,000', '1.000', 'en-GB', false], ['1,000', '1.000', 'ja', false], ['1.000', '1000', 'en-GB', false], ['£1,000', '£1.000', 'en-GB', false],
    ['1,234 kg', '1.234', 'en-GB', false], ['1,000', '1000', 'en-GB', true], ['1.000', '1', 'en-GB', true], ['1,5', '1.5', 'en-GB', true],
    ['1,000', '1.000', 'en', true], ['1,000', '1.000', 'en-US', true], ['1.234', '1,234', 'de', true], ['1.234', '1,234', 'bg', true],
    ['1,000', '1.000', 'de-CH', true], ['1,000', '1.000', 'xx-yy', true],
  ]) assert.equal(sameValue(a, b, { lang }), same, `${a} and ${b} (${lang})`);
  // month names in the language of the page (Intl): the same day, and another day
  for (const [a, b, lang] of [['2026-12-06', '6 декември 2026', 'bg'], ['2026-12-06', '6. Dezember 2026', 'de'], ['2026-12-06', '6 déc. 2026', 'fr']]) {
    assert.equal(sameValue(a, b, { lang }), true, `${a} and ${b} (${lang})`);
  }
  assert.equal(sameValue('2026-12-06', '12 юни 2026', { lang: 'bg' }), false);
  // and the other way round: what was entered and what is held now are compared, not ordered
  for (const [a, b] of [['4.00', '4'], ['5 kg', '5'], ['Dec 6, 2026', '2026-12-06'], ['09:00', '9:00']]) assert.equal(sameValue(a, b), true, `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
});

test('kept: another value is another value', async () => {
  const { sameValue } = await import('../dist/kept.js');
  for (const [a, b] of [
    ['4', '2'], ['4', '42'], ['4', '14'], ['10.5', '105'], ['1000', '100'], ['3', '3.5'], ['EUR', 'USD'], ['ann', 'bob'],
    ['2026-12-06', '2026-12-07'], ['5555550123', '5555550124'], ['qa.one@example.com', 'someone.else@example.com'], ['x', 'y'], ['', 'back again'],
    // a name inside another name, another amount with the same unit, another day, another year, a number that only starts the same
    ['ann', 'joanna'], ['5', '6 kg'], ['10', '100 kg'], ['2026-12-06', 'Dec 7, 2026'], ['2026-12-06', '2025-12-06'], ['12.06.2026', '13.06.2026'], ['2026-12-02', '2026-12-26'],
    // the same numbers in another order: 6 December and 12 June, 4 March and 3 April, a time, a room, an id
    ['2026-12-06', '2026-06-12'], ['2026-03-04', '2026-04-03'], ['Dec 6, 2026', 'June 12, 2026'], ['2026-12-06', 'June 12, 2026'], ['2026-12-06', '13.06.2026'],
    ['10:05', '05:10'], ['Room 12 Floor 3', 'Room 3 Floor 12'], ['ORD-123-456', 'ORD-456-123'],
    // written the same way, a day and a month that changed places: whichever order the page uses, one of them moved
    ['06/12/2026', '12/06/2026'], ['06.12.2026', '12.06.2026'], ['06/12/26', '12/06/2026'],
    // another currency, sign, decimal point or unit; another currency by its code or local name
    ['$10', '€10'], ['1,5', '15'], ['-5', '5'], ['5 kg', '5 lb'], ['1500 лв.', '1 500,00 €'], ['100 PLN', '100 €'], ['£50', '$50.00'],
    // another time: 12 hours apart when neither says am or pm, midnight for noon, another second; two prices are not times
    ['14:30', '2:30'], ['12:30 PM', '00:30'], ['14:30:05', '14:30:10'], ['1.30', '13.30'],
    // an e-mail address that lost a character
    ['a.b@example.com', 'ab@example.com'], ['ann@example.com', 'ann@example.co'],
    // shorter than it was entered: was is read back once filled, so a cut at maxlength is in it already
    ['555-555-0123', '555-555-012'], ['Joanna', 'Jo'], ['abcdefghij', 'abcde'], ['New York', 'New Y'], ['Joanna Smith', 'Smith'],
    ['088 123 4567', '088 123 456'], ['+359 88 123 4567', '+359 88 123 4568'],
  ]) assert.equal(sameValue(a, b), false, `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
  // a list's choice is its label: a neighbouring option is another choice, its case is not
  for (const [a, b] of [['XL', 'XXL'], ['Mr', 'Mrs'], ['Blue', 'Light Blue']]) assert.equal(sameValue(a, b, { kind: 'list' }), false, `${a} and ${b} (list)`);
  assert.equal(sameValue('Express', 'express', { kind: 'list' }), true);
});

test('kept: the line for a field, a list and a box, and no line when there is nothing to say', async () => {
  const { keptLine } = await import('../dist/kept.js');
  const t = (v) => ({ kind: 'text', v }); const l = (v) => ({ kind: 'list', v }); const b = (v) => ({ kind: 'box', v });
  assert.equal(keptLine(t('4'), t('2'), 'click "Update"'), 'holds "2" after click "Update", not the "4" entered');
  assert.equal(keptLine(l('EUR'), l('USD'), 'click "Apply"'), 'shows "USD" after click "Apply", not the "EUR" chosen');
  assert.equal(keptLine(b('checked'), b('unchecked'), 'click "Save"'), 'unchecked again after click "Save"');
  assert.equal(keptLine(b('unchecked'), b('checked'), 'press "Enter"'), 'checked again after press "Enter"');
  assert.equal(keptLine(l('XL'), l('XXL'), 'click "Save"'), 'shows "XXL" after click "Save", not the "XL" chosen');
  // the language is the one the control was read in: a Bulgarian date is the same day there
  assert.equal(keptLine(t('2026-12-06'), { kind: 'text', v: '6 декември 2026', lang: 'bg' }, 'click "Save"'), undefined);
  assert.equal(keptLine(t('2026-12-06'), t('2026-06-12'), 'click "Save"'), 'holds "2026-06-12" after click "Save", not the "2026-12-06" entered');
  // a long value is cut, so a line stays a line
  const long = keptLine(t('a'.repeat(200)), t('b'.repeat(200)), 'click "Save"');
  assert.ok(long.length < 190 && long.includes('…'), long);
  // nothing to say: kept, written differently, emptied, and a control that became another kind of control
  for (const [was, now] of [[t('4'), t('4')], [t('4'), t('4.00')], [t('A comment'), t('')], [l('EUR'), l('eur')], [b('checked'), b('checked')], [t('4'), b('checked')]]) {
    assert.equal(keptLine(was, now, 'click "Save"'), undefined, JSON.stringify([was, now]));
  }
});
