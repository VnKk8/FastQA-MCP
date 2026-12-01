// FQA-48: a small corpus of contracts in the conventions of common generators, with the verdicts each must give.
// Every fixture is SYNTHETIC, written for these tests (MIT, like the repository) after the documented output conventions
// of the named generator and version; none is copied from a real or production contract, and no generator runs here.
// Each fixture is loaded in JSON and in YAML. Run: npm run build && node --test bench/unit-corpus.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'yaml';
import { loadContracts } from '../dist/contract/openapi.js';

const info = (title) => ({ title, version: '1.0' });
const json = (schema) => ({ 'application/json': { schema } });

/** Loads a fixture (plus extra files) as JSON and as YAML; `check(checker)` runs against both. */
function both(document, check, extra = {}) {
  for (const format of ['json', 'yaml']) {
    const base = path.join(mkdtempSync(path.join(tmpdir(), 'fq-corpus-')), '.fastqa');
    for (const [name, content] of Object.entries({ [`api.${format}`]: document, ...extra })) {
      const f = path.join(base, name); mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, typeof content === 'string' ? content : format === 'yaml' && name.startsWith('api.') ? yaml.stringify(content) : JSON.stringify(content));
    }
    const { checker, warnings } = loadContracts([{ spec: `api.${format}` }], base);
    assert.deepEqual(warnings, [], format);
    check(checker, format);
  }
}
/** pass / fail / media / status / not evaluated: <reason> / no body — what fastqa concludes for one response. */
function verdict(checker, method, p, status, contentType, value) {
  const r = { method, origin: 'http://app.example.test', path: p, status, contentType, firstParty: true };
  const res = checker.checkResponse(r);
  if (!res.matched) return 'no operation';
  if (res.notEvaluated) return `not evaluated: ${res.notEvaluated}`;
  if (res.issues.length) return res.issues[0].kind;
  if (!checker.wantsBody(r)) return 'no body';
  const b = checker.checkBody(r, value);
  return b.notEvaluated ? `not evaluated: ${b.notEvaluated}` : b.issues.length ? 'fail' : 'pass';
}

test('Swashbuckle (ASP.NET Core, OAS 3.0.1): three media types per response, ProblemDetails, nullable reference wrappers, integer enums', () => {
  const todo = { type: 'object', additionalProperties: false, properties: {
    id: { type: 'integer', format: 'int32' }, title: { type: 'string', nullable: true }, done: { type: 'boolean' },
    priority: { $ref: '#/components/schemas/Priority' }, owner: { allOf: [{ $ref: '#/components/schemas/User' }], nullable: true },
    due: { type: 'string', format: 'date-time', nullable: true } } };
  const three = (schema) => ({ 'text/plain': { schema }, 'application/json': { schema }, 'text/json': { schema } });
  const problem = { 'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } } };
  const doc = { openapi: '3.0.1', info: info('TodoApi'), paths: { '/api/Todo/{id}': { get: { responses: {
    200: { description: 'Success', content: three({ $ref: '#/components/schemas/TodoItem' }) }, 404: { description: 'Not Found', content: problem } } } } },
    components: { schemas: { TodoItem: todo, Priority: { enum: [0, 1, 2], type: 'integer', format: 'int32' },
      User: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', nullable: true } } },
      ProblemDetails: { type: 'object', properties: { type: { type: 'string', nullable: true }, title: { type: 'string', nullable: true }, status: { type: 'integer', nullable: true } }, additionalProperties: {} } } } };
  both(doc, (c) => {
    const good = { id: 1, title: null, done: false, priority: 2, owner: null, due: '2026-12-01T10:00:00Z' };
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 200, 'application/json; charset=utf-8', good), 'pass');
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 200, 'application/json', { ...good, priority: 5 }), 'fail'); // not one of the enum
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 200, 'application/json', { ...good, owner: { name: 'a', extra: 1 } }), 'fail'); // additionalProperties: false
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 200, 'application/json', { ...good, due: 'not a date' }), 'pass'); // format is not validated (documented)
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 200, 'text/plain', 'x'), 'no body'); // text/plain is declared, not JSON: not read
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 404, 'application/problem+json', { title: 'Not Found', status: 404, traceId: 'x' }), 'pass');
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 404, 'text/html', ''), 'media');
    assert.equal(verdict(c, 'GET', '/api/Todo/1', 500, 'application/problem+json', {}), 'status');
  });
});

test('NSwag (OAS 3.0): oneOf reference wrappers, x-enumNames, binary file responses', () => {
  const doc = { openapi: '3.0.0', info: info('NSwag'), paths: {
    '/api/orders/{id}': { get: { responses: { 200: { description: '', content: json({ $ref: '#/components/schemas/Order' }) } } } },
    '/api/orders/{id}/pdf': { get: { responses: { 200: { description: '', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } } } } },
    components: { schemas: { Order: { type: 'object', required: ['id', 'state'], properties: {
      id: { type: 'integer' }, state: { $ref: '#/components/schemas/State' }, customer: { nullable: true, oneOf: [{ $ref: '#/components/schemas/Customer' }] } } },
      State: { type: 'integer', enum: [0, 1], 'x-enumNames': ['Open', 'Closed'] }, Customer: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } } };
  both(doc, (c) => {
    assert.equal(verdict(c, 'GET', '/api/orders/1', 200, 'application/json', { id: 1, state: 0, customer: null }), 'pass');
    assert.equal(verdict(c, 'GET', '/api/orders/1', 200, 'application/json', { id: 1, state: 'Open' }), 'fail');
    assert.equal(verdict(c, 'GET', '/api/orders/1', 200, 'application/json', { id: 1, state: 1, customer: {} }), 'fail');
    assert.equal(verdict(c, 'GET', '/api/orders/1/pdf', 200, 'application/octet-stream', null), 'no body'); // binary: never read
    assert.equal(verdict(c, 'GET', '/api/orders/1/pdf', 200, 'text/html', null), 'media');
  });
});

test('Springdoc (Spring Boot, OAS 3.0.1): a generated server URL with a context path, and */* response media', () => {
  const doc = { openapi: '3.0.1', info: info('OpenAPI definition'), servers: [{ url: 'http://localhost:8080/shop', description: 'Generated server url' }],
    paths: { '/products/{id}': { get: { operationId: 'getProduct', responses: {
      200: { description: 'OK', content: { '*/*': { schema: { $ref: '#/components/schemas/Product' } } } },
      404: { description: 'Not Found', content: { '*/*': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } } } } } },
    components: { schemas: { Product: { required: ['name'], type: 'object', properties: { id: { type: 'integer', format: 'int64' }, name: { type: 'string' }, price: { minimum: 0, exclusiveMinimum: true, type: 'number' } } },
      ErrorResponse: { type: 'object', properties: { message: { type: 'string' } } } } } };
  both(doc, (c) => {
    assert.equal(verdict(c, 'GET', '/shop/products/3', 200, 'application/json', { id: 3, name: 'Mug', price: 9.5 }), 'pass');
    assert.equal(verdict(c, 'GET', '/shop/products/3', 200, 'application/json', { id: 3, name: 'Mug', price: 0 }), 'fail'); // exclusiveMinimum
    assert.equal(verdict(c, 'GET', '/products/3', 200, 'application/json', {}), 'no operation'); // the server's context path applies
    assert.equal(verdict(c, 'GET', '/shop/products/3', 404, 'application/json', { message: 'gone' }), 'pass');
  });
});

test('FastAPI (OAS 3.1.0): anyOf null unions, 422 HTTPValidationError, titles', () => {
  const doc = { openapi: '3.1.0', info: info('FastAPI'), paths: { '/items/{item_id}': { get: { responses: {
    200: { description: 'Successful Response', content: json({ $ref: '#/components/schemas/Item' }) },
    422: { description: 'Validation Error', content: json({ $ref: '#/components/schemas/HTTPValidationError' }) } } } } },
    components: { schemas: {
      Item: { properties: { name: { type: 'string', title: 'Name' }, description: { anyOf: [{ type: 'string' }, { type: 'null' }], title: 'Description' }, price: { type: 'number', title: 'Price' } }, type: 'object', required: ['name', 'price'], title: 'Item' },
      HTTPValidationError: { properties: { detail: { items: { $ref: '#/components/schemas/ValidationError' }, type: 'array', title: 'Detail' } }, type: 'object', title: 'HTTPValidationError' },
      ValidationError: { properties: { loc: { items: { anyOf: [{ type: 'string' }, { type: 'integer' }] }, type: 'array' }, msg: { type: 'string' }, type: { type: 'string' } }, type: 'object', required: ['loc', 'msg', 'type'] } } } };
  both(doc, (c) => {
    assert.equal(verdict(c, 'GET', '/items/1', 200, 'application/json', { name: 'a', description: null, price: 1 }), 'pass');
    assert.equal(verdict(c, 'GET', '/items/1', 200, 'application/json', { name: 'a', description: 3, price: 1 }), 'fail');
    assert.equal(verdict(c, 'GET', '/items/1', 422, 'application/json', { detail: [{ loc: ['path', 'item_id'], msg: 'bad', type: 'int_parsing' }] }), 'pass');
    assert.equal(verdict(c, 'GET', '/items/1', 422, 'application/json', { detail: [{ msg: 'bad' }] }), 'fail');
  });
});

test('NestJS (@nestjs/swagger, OAS 3.0.0): string enums, typed nullable, a server variable with allowed values', () => {
  const doc = { openapi: '3.0.0', info: info('Cats'), servers: [{ url: '/{version}', variables: { version: { default: 'v1', enum: ['v1', 'v2'] } } }],
    paths: { '/cats': { get: { responses: { 200: { description: '', content: json({ type: 'array', items: { $ref: '#/components/schemas/Cat' } }) } } } } },
    components: { schemas: { Cat: { type: 'object', required: ['name', 'breed'], properties: { name: { type: 'string' }, breed: { type: 'string', enum: ['persian', 'siamese'] }, age: { type: 'number', nullable: true } } } } } };
  both(doc, (c) => {
    assert.equal(verdict(c, 'GET', '/v2/cats', 200, 'application/json', [{ name: 'Tom', breed: 'persian', age: null }]), 'pass');
    assert.equal(verdict(c, 'GET', '/v1/cats', 200, 'application/json', [{ name: 'Tom', breed: 'tabby' }]), 'fail');
    assert.equal(verdict(c, 'GET', '/v1/cats', 200, 'application/json', [{ name: 'Tom', breed: null }]), 'fail'); // the enum lists no null
    assert.equal(verdict(c, 'GET', '/v3/cats', 200, 'application/json', []), 'no operation');
  });
});

test('go-swagger (Swagger 2.0): x-nullable, x-go-name, produces, file responses', () => {
  const doc = { swagger: '2.0', info: info('go-swagger'), basePath: '/api', consumes: ['application/json'], produces: ['application/json'],
    paths: { '/users/{id}': { get: { responses: { 200: { description: 'a user', schema: { $ref: '#/definitions/User' } }, default: { description: 'error', schema: { $ref: '#/definitions/Error' } } } } },
      '/users/{id}/avatar': { get: { produces: ['image/png'], responses: { 200: { description: 'avatar', schema: { type: 'file' } } } } } },
    definitions: { User: { type: 'object', required: ['id'], properties: { id: { type: 'integer', format: 'int64', 'x-go-name': 'ID' }, email: { type: 'string', 'x-nullable': true }, role: { type: 'string', enum: ['admin', 'user'], 'x-nullable': true } } },
      Error: { type: 'object', required: ['code'], properties: { code: { type: 'integer' }, message: { type: 'string' } } } } };
  both(doc, (c) => {
    assert.equal(verdict(c, 'GET', '/api/users/7', 200, 'application/json', { id: 7, email: null, role: null }), 'pass'); // x-nullable: may be null
    assert.equal(verdict(c, 'GET', '/api/users/7', 200, 'application/json', { email: 'a' }), 'fail');
    assert.equal(verdict(c, 'GET', '/api/users/7', 503, 'application/json', { code: 503 }), 'pass'); // default response
    assert.equal(verdict(c, 'GET', '/api/users/7/avatar', 200, 'image/png', null), 'no body');
    assert.equal(verdict(c, 'GET', '/api/users/7/avatar', 200, 'application/json', null), 'media');
  });
});

test('A gateway (OAS 3.0.3): services under their own path servers, split over local files, one route behind a URL', () => {
  const doc = { openapi: '3.0.3', info: info('Gateway'), servers: [{ url: 'https://gateway.example.test' }], paths: {
    '/orders/{id}': { servers: [{ url: '/order-service/v1' }], $ref: 'services/orders.yaml#/paths/~1orders~1{id}' },
    '/payments/{id}': { servers: [{ url: '/payment-service' }], get: { responses: { 200: { description: 'ok', content: json({ $ref: 'services/payments.json#/Payment' }) } } } },
    '/ledger': { $ref: 'https://ledger.example.test/openapi.yaml#/paths/~1ledger' } } };
  const extra = {
    'services/orders.yaml': 'paths:\n  /orders/{id}:\n    get:\n      responses:\n        "200": {description: ok, content: {application/json: {schema: {$ref: "#/components/schemas/Order"}}}}\ncomponents:\n  schemas:\n    Order: {type: object, required: [id], properties: {id: {type: string}}}\n',
    'services/payments.json': { Payment: { type: 'object', required: ['amount'], properties: { amount: { type: 'number', minimum: 0 } } } },
  };
  both(doc, (c) => {
    // a path item that is a $ref takes the servers of the path item it points to: the gateway's own here
    assert.equal(verdict(c, 'GET', '/orders/9', 200, 'application/json', { id: '9' }), 'pass');
    assert.equal(verdict(c, 'GET', '/orders/9', 200, 'application/json', { id: 9 }), 'fail');
    assert.equal(verdict(c, 'GET', '/payment-service/payments/9', 200, 'application/json', { amount: -1 }), 'fail');
    assert.equal(verdict(c, 'GET', '/payments/9', 200, 'application/json', {}), 'no operation');
    assert.equal(verdict(c, 'GET', '/ledger', 200, 'application/json', {}), 'not evaluated: remote $ref is not resolved');
  }, extra);
});
