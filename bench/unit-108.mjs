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
