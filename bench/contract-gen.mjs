// Generated OpenAPI / Swagger contracts for the contract benchmark and the scale tests (nothing large is committed).
// genContract({ ops, style, swagger }) -> a document with `ops` operations over ops/2 paths (GET + POST, or GET + DELETE
// on templated paths). style: 'literal' (/api/res7/items), 'template' (/api/res7/{id}) or 'mixed' (every other path).
// Each operation has a 200 schema behind a component ref (nested object, array, nullable and enum fields) and a shared
// error response, so a 2,500-operation document is about 1.3 MB of JSON, like a mid-sized real API.

const isTemplate = (style, i) => style === 'template' || (style === 'mixed' && i % 2 === 1);
export const pathOf = (style, i) => (isTemplate(style, i) ? `/api/res${i}/{id}` : `/api/res${i}/items`);
/** A concrete request path for path number i (a template gets an id). */
export const requestPath = (style, i, prefix = '') => prefix + pathOf(style, i).replace('{id}', String(1000 + i));

export function genContract({ ops = 2500, style = 'mixed', swagger = false } = {}) {
  const paths = {}; const schemas = {};
  const nPaths = Math.ceil(ops / 2);
  for (let i = 0; i < nPaths; i++) {
    const ref = swagger ? `#/definitions/R${i}` : `#/components/schemas/R${i}`;
    const ok = swagger ? { description: 'ok', schema: { $ref: ref } } : { description: 'ok', content: { 'application/json': { schema: { $ref: ref } } } };
    const err = swagger ? { $ref: '#/responses/Error' } : { $ref: '#/components/responses/Error' };
    const second = isTemplate(style, i) ? 'delete' : 'post';
    paths[pathOf(style, i)] = {
      get: { operationId: `get${i}`, responses: { 200: ok, 400: err, 404: err } },
      ...(i * 2 + 1 < ops ? { [second]: { operationId: `${second}${i}`, responses: { [second === 'post' ? 201 : 204]: second === 'post' ? ok : { description: 'gone' }, 400: err } } } : {}),
    };
    schemas[`R${i}`] = {
      type: 'object', required: ['id', 'name', 'status'],
      properties: {
        id: { type: 'integer', minimum: 1 },
        name: { type: 'string', maxLength: 200 },
        status: { type: 'string', enum: ['new', 'active', 'closed'] },
        note: swagger ? { type: 'string', 'x-nullable': true } : { type: 'string', nullable: true },
        owner: { type: 'object', properties: { id: { type: 'integer' }, email: { type: 'string' } } },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        total: { type: 'number', minimum: 0 },
      },
    };
  }
  const error = { type: 'object', required: ['error'], properties: { error: { type: 'string' }, code: { type: 'integer' } } };
  if (swagger) {
    return { swagger: '2.0', info: { title: 'generated', version: '1' }, basePath: '/v1', produces: ['application/json'], paths,
      responses: { Error: { description: 'error', schema: { $ref: '#/definitions/Error' } } }, definitions: { ...schemas, Error: error } };
  }
  return { openapi: '3.0.3', info: { title: 'generated', version: '1' }, servers: [{ url: 'https://api.example.test/v1' }], paths,
    components: { schemas: { ...schemas, Error: error }, responses: { Error: { description: 'error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } } } };
}

/** A body that matches R<i>, and one that does not (wrong types, a missing field, an undeclared key). */
export const validBody = (i) => ({ id: 1000 + i, name: `item ${i}`, status: 'active', note: null, owner: { id: 3, email: 'a@example.test' }, tags: ['a', 'b'], total: 12.5 });
export const invalidBody = (i) => ({ id: 'x', name: 5, note: 3, owner: { id: 'y' }, tags: [1], total: -1, undeclaredKey: i });
