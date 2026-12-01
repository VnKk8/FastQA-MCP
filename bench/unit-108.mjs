// 1.0.7 third review (FQA-41 … FQA-56): contract dialects, media specificity, servers and gateways, local multi-file
// refs, lazy loading. No browser. Run: npm run build && node --test bench/unit-108.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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

test('FQA-43: server prefixes are bounded: aliases count against a route limit, too many variable values stay open', () => {
  const paths = Object.fromEntries(Array.from({ length: 2600 }, (_, i) => [`/r${i}`, { get: { responses: { 200: { description: 'ok' } } } }]));
  const servers = (n) => Array.from({ length: n }, (_, i) => ({ url: `/v${i}` }));
  // 2,600 operations under 7 prefixes: 18,200 routes, accepted; under 8 prefixes: 20,800, refused whole
  const ok = (() => { const { base } = project({ 'a.json': { openapi: '3.0.3', info, servers: servers(7), paths } }); return loadContracts([{ spec: 'a.json' }], base); })();
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.checker.specs[0].ops.length, 18200);
  const over = (() => { const { base } = project({ 'a.json': { openapi: '3.0.3', info, servers: servers(8), paths } }); return loadContracts([{ spec: 'a.json' }], base); })();
  assert.ok(!over.checker);
  assert.deepEqual(over.warnings, ['contract "a.json": more than 20000 operation paths with their server prefixes']);
  // a variable with more values than the prefix bound is left open instead of expanded
  const many = Array.from({ length: 40 }, (_, i) => `t${i}`);
  const { base } = project({ 'v.json': { openapi: '3.0.3', info, servers: [{ url: '/{tenant}/api', variables: { tenant: { default: 't0', enum: many } } }], paths: { '/x': { get: op('open') } } } });
  const v = loadContracts([{ spec: 'v.json' }], base).checker;
  assert.equal(v.specs[0].ops.length, 1);
  assert.equal(who(v, 'GET', '/t39/api/x'), 'open');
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
