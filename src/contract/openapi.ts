// Optional OpenAPI contract checks: response status, media type and body schema of observed first-party calls.
//
// Supported
//   - OpenAPI 3.0.x: schemas are compiled as JSON Schema draft-07 after converting `nullable: true` to a type union
//     and the boolean `exclusiveMinimum` / `exclusiveMaximum` to their numeric form.
//   - OpenAPI 3.1.x and 3.2.x: schemas are compiled as JSON Schema 2020-12 (ajv/dist/2020). 3.2 adds the `query`
//     method and `additionalOperations`.
//   - Swagger 2.0: converted to the 3.0 shape (see fromSwagger2), so the same checks apply.
//   - JSON or YAML documents (`.yaml` / `.yml`, or any other name whose content does not start with `{`), at most
//     5 MiB, read from the fastqa dir or the project root. YAML is parsed with the core schema only (no custom tags),
//     aliases are bounded and the parser is loaded only when a YAML contract is configured. Local `#/…` refs,
//     including recursive ones. Path templates (`/orders/{id}`), `servers[0].url` (Swagger: `basePath`) path prefix
//     or an explicit basePath.
//   - Response keys: exact status, `2XX`-style ranges and `default`.
// Not supported (reported as a warning or as "not evaluated", never as a mismatch)
//   - Swagger 1.x, remote or file `$ref`s (nothing is ever fetched), request validation. A path item behind such a ref
//     still owns its path: its requests are "not evaluated", never checked against a neighbouring template.
//   - `format` is not validated; `discriminator`, `xml`, `example(s)` are ignored; `readOnly` / `writeOnly` are not enforced.
// Limits: a document is used whole or not at all. More than 5,000 operations, more than 1,000,000 JSON nodes or more
// than 200 levels of nesting reject the contract with that reason (a warning, and "not evaluated" in the session);
// nothing is cut or half converted.
// Privacy: issue texts are built from the contract only (pointer paths made of names the contract declares, keywords,
// expected types). Response values and undeclared response keys are never echoed, and a shared validator keeps no
// errors of a response once it was checked.
// Bounds: a document is loaded once per file version, validators are compiled lazily and cached per operation + status
// + media type. Validation is synchronous; its input is already bounded by the payload capture limit. `pattern` regexes
// come from the local contract, which is trusted configuration.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync, type Stats } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Ajv, ErrorObject, ValidateFunction } from 'ajv';
import type { Ajv2020 } from 'ajv/dist/2020.js';
import type { Config } from '../config.js';
import { inside } from '../dirs.js';
import type { RequestRecord } from '../observation/types.js';
import type { ContractChecker, ContractIssue, ContractOutcome } from '../quality/engine.js';
import { jsonPointer, patternToRegex } from '../util/paths.js';

const MAX_SPEC_BYTES = 5 * 1024 * 1024;
const MAX_OPERATIONS = 5000;
/** operations times the path prefixes their servers give them (a gateway with /v1 and /v2 doubles its entries) */
const MAX_ROUTES = 20_000;
/** path prefixes one servers list may give: servers, and the finite values of their variables */
const MAX_SERVER_PREFIXES = 16;
/** JSON objects and arrays in one document. A real 5 MiB contract has about a fifth of this. */
const MAX_NODES = 1_000_000;
/** Nesting levels of the document. Real contracts stay under 100; deeper input would only exhaust the stack. */
const MAX_DEPTH = 200;
/** Parsed contracts kept for reuse: entries and the size of their source files (a parsed contract is about 5× its file). */
const CACHE_ENTRIES = 8;
const CACHE_BYTES = 16 * 1024 * 1024;
/** files a contract may reference besides itself (FQA-44); together they share the 5 MiB of one document */
const MAX_REF_FILES = 200;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query'];
const NO_OPERATION = 'no matching operation in the contract';
const REMOTE_REF = 'remote $ref is not resolved';
const DOC_KEY = 'fastqa-contract';
const UNSUPPORTED = 'not an OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0 document';

/** A $ref left unresolved by the bundler names its reason after this prefix (see bundleRefs). */
const UNRESOLVED = `fastqa-unresolved-${Math.random().toString(36).slice(2, 10)}:`; // the random part cannot be written in a contract
/** A $ref that is not resolved: a remote one (never fetched), or a local file that could not be used, with the reason. */
class RemoteRefError extends Error {
  readonly reason: string;
  constructor(ref: string) { super(ref); this.reason = ref.startsWith(UNRESOLVED) ? ref.slice(UNRESOLVED.length, UNRESOLVED.length + 200) : REMOTE_REF; }
}
/** A document that cannot be parsed; the message is safe to show (a line number, never the file's content). */
class SpecFormatError extends Error {}
/** A document over a limit; it is rejected whole. */
class LimitError extends Error {}

const requireCjs = createRequire(import.meta.url);
let yamlLib: typeof import('yaml') | undefined;
/** Ajv and its 2020-12 dialect, loaded at the first schema compile (FQA-50): a server without contracts never loads them. */
let ajvLib: { Ajv: typeof Ajv; Ajv2020: typeof Ajv2020 } | undefined;
const ajvClasses = () => (ajvLib ??= { Ajv: (requireCjs('ajv') as typeof import('ajv')).Ajv, Ajv2020: (requireCjs('ajv/dist/2020.js') as typeof import('ajv/dist/2020.js')).Ajv2020 });

/**
 * YAML 1.2 with the core schema (no custom tags, no timestamps) into plain JSON data. Aliases are bounded, a circular
 * alias is refused, and the round trip through JSON leaves no shared or cyclic objects for the converters below.
 */
function parseYaml(text: string): { value: unknown; size: number } {
  yamlLib ??= requireCjs('yaml') as typeof import('yaml');
  const d = yamlLib.parseDocument(text, { schema: 'core', merge: true, uniqueKeys: true, prettyErrors: false });
  if (d.errors.length) {
    const at = d.errors[0].pos?.[0];
    const line = typeof at === 'number' ? ` (line ${text.slice(0, at).split('\n').length})` : '';
    // the parser reports nesting deeper than it can follow as resource exhaustion
    throw new SpecFormatError(d.errors[0].code === 'RESOURCE_EXHAUSTION' ? `YAML is nested too deeply${line}` : `not valid YAML${line}`);
  }
  let json: string;
  try { json = JSON.stringify(d.toJS({ maxAliasCount: 100 })) ?? 'null'; }
  catch { throw new SpecFormatError('YAML aliases are circular or expand too much'); }
  if (json.length > 2 * MAX_SPEC_BYTES) throw new SpecFormatError('YAML aliases expand too much');
  return { value: JSON.parse(json), size: json.length };
}

/** `openapi: 3.0` and `swagger: 2.0` without quotes are numbers in YAML. */
const versionOf = (v: unknown) => (typeof v === 'number' ? v.toFixed(1) : typeof v === 'string' ? v.trim() : '');

interface Operation {
  /** lower case; '*' for a path item that could not be resolved (it blocks its path for every method) */
  method: string;
  /** full path template including the base path, e.g. /v1/orders/{id} */
  template: string;
  regex: RegExp;
  params: number;
  /** the template has no parameter or wildcard: its regex matches exactly the template, with or without one trailing slash */
  literal: boolean;
  /** position in the document's match order (literal paths first, see loadSpec) */
  index: number;
  /** JSON pointer (without '#') of the operation's `responses` object in the document */
  pointer: string;
  responses: Record<string, unknown>;
  /** why requests to this path are not evaluated (a path item behind a remote or broken ref) */
  unresolved?: string;
}
/** Operations of one method: literal templates by their text, the others in match order. */
interface Group { literal: Map<string, Operation>; patterns: Operation[] }
/** `subs`: the functions Ajv compiled for schemas the validator references; each keeps the `.errors` of its last call. */
interface Compiled { validate?: ValidateFunction; subs?: ValidateFunction[]; notEvaluated?: string }
interface Spec {
  /** the configured file name, as the user wrote it */
  label: string;
  origin?: string;
  doc: any;
  v31: boolean;
  /** every operation in match order */
  ops: Operation[];
  /** method -> its operations; `any` serves a method no operation has (only unresolved path items can match it) */
  groups: Map<string, Group>;
  any: Group;
  /** every property name the contract declares: the only response keys that may be echoed in a message */
  vocabulary: Set<string>;
  ajv?: InstanceType<typeof Ajv> | InstanceType<typeof Ajv2020>;
  validators: Map<string, Compiled>;
}
/** `notEvaluated`: the match cannot be used (an unresolved path item, two contracts matching equally) */
interface Hit { spec: Spec; op: Operation; notEvaluated?: string }
interface ResolvedResponse { key: string; node: any; pointer: string }

const esc = (seg: string) => seg.replace(/~/g, '~0').replace(/\//g, '~1');
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const mediaOf = (ct?: string) => (ct ?? '').split(';')[0].trim().toLowerCase();
const isJsonMedia = (m: string) => m === 'application/json' || m.endsWith('+json') || m === '*/*' || m === 'application/*';
/** Mirrors patternToRegex: a segment that is a parameter or has a wildcard makes the template a pattern. */
const isLiteral = (template: string) => !template.includes('*') && !template.split('/').some((s) => /^\{[^}]+\}$/.test(s) || /^:[\w-]+$/.test(s));

/** Path part of a server URL (`https://api.example.test/v1` -> `/v1`, `/v1/` -> `/v1`). Server variables stay as `{name}` segments. */
function serverPath(url: unknown): string {
  if (typeof url !== 'string') return '';
  const p = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').split(/[?#]/)[0];
  return p.replace(/\/+$/, '');
}
function joinPath(base: string, p: string): string {
  const b = base ? '/' + base.replace(/^\/+|\/+$/g, '') : '';
  return (b + '/' + p.replace(/^\/+/, '')).replace(/\/{2,}/g, '/');
}

/**
 * The path prefixes of a servers list (FQA-43): each server's path, with a variable that has an `enum` expanded to its
 * values. A variable without an enum is open: it stays a `{name}` segment that matches any value. Bounded: past
 * MAX_SERVER_PREFIXES a variable is left open rather than expanded. Hosts are never used: the origin a contract applies
 * to is its configured `origin` (or first party), never a server URL.
 */
function serverPrefixes(servers: unknown): string[] | undefined {
  if (!Array.isArray(servers) || !servers.length) return undefined;
  const out = new Set<string>();
  const tooMany = () => new LimitError(`a servers list with more than ${MAX_SERVER_PREFIXES} path prefixes`);
  for (const s of servers) {
    if (!isObj(s) || typeof s.url !== 'string') continue;
    const pathPart = s.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, ''); // the host is never used: its variables are not expanded
    let urls = [pathPart];
    for (const [name, v] of Object.entries(isObj(s.variables) ? s.variables : {})) {
      const token = `{${name}}`;
      if (!pathPart.includes(token)) continue;
      let values = isObj(v) && Array.isArray(v.enum) ? [...new Set(v.enum.filter((x): x is string => typeof x === 'string'))] : [];
      // an open variable that shares its path segment with other text cannot be a whole-segment wildcard: its default
      if (!values.length && isObj(v) && typeof v.default === 'string' && !pathPart.split('/').includes(token)) values = [v.default];
      if (!values.length) continue; // open, a whole segment: it matches any segment
      if (urls.length * values.length > MAX_SERVER_PREFIXES) throw tooMany();
      urls = urls.flatMap((u) => values.map((val) => u.split(token).join(val)));
    }
    for (const u of urls) out.add(serverPath(u));
    if (out.size > MAX_SERVER_PREFIXES) throw tooMany();
  }
  return out.size ? [...out] : undefined;
}

/** Follows local `$ref`s of a non-schema node (path item, response). Returns the node and where it lives in the document. */
function deref(doc: any, node: any, pointer: string): { node: any; pointer: string } {
  for (let i = 0; i < 20 && isObj(node) && typeof node.$ref === 'string'; i++) {
    const ref: string = node.$ref;
    if (!ref.startsWith('#')) throw new RemoteRefError(ref);
    pointer = decodeURIComponent(ref.slice(1));
    const got = jsonPointer(doc, pointer);
    if (!got.found) throw new Error(`unresolved $ref ${ref}`);
    node = got.value;
  }
  if (isObj(node) && typeof node.$ref === 'string') throw new Error('$ref chain is too long');
  return { node, pointer };
}

/**
 * Walks a schema and everything it references, without recursion. Throws on a remote ref, a dangling ref or an
 * oversized schema. `targets` collects every referenced schema, so each one can be checked against the meta-schema
 * before compiling.
 */
function scanRefs(doc: any, root: unknown, targets: unknown[]) {
  const seen = new Set<object>(); const listed = new Set<unknown>(targets); const stack: unknown[] = [root]; let budget = 50_000;
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (budget-- <= 0) throw new Error('schema is too large');
    if (Array.isArray(node)) { for (const x of node) stack.push(x); continue; }
    const o = node as Record<string, unknown>;
    if (typeof o.$ref === 'string') {
      if (!o.$ref.startsWith('#')) throw new RemoteRefError(o.$ref);
      const got = jsonPointer(doc, decodeURIComponent(o.$ref.slice(1)));
      if (!got.found) throw new Error(`unresolved $ref ${o.$ref}`);
      // a string or a number is no schema: Ajv would accept every body against it
      if (typeof got.value !== 'boolean' && (!got.value || typeof got.value !== 'object' || Array.isArray(got.value))) throw new Error(`$ref ${o.$ref.slice(0, 80)} does not point to a schema`);
      if (typeof got.value === 'object' && !listed.has(got.value)) { listed.add(got.value); targets.push(got.value); }
      stack.push(got.value);
    }
    for (const v of Object.values(o)) stack.push(v);
  }
}

/** Every walk over the whole document counts the nodes it visits and its depth: over a limit, the document is rejected. */
interface Walk { n: number }
const newWalk = (): Walk => ({ n: MAX_NODES });
function enter(walk: Walk, depth: number) {
  if (--walk.n < 0) throw new LimitError(`more than ${MAX_NODES} nodes`);
  if (depth > MAX_DEPTH) throw new LimitError(`nested more than ${MAX_DEPTH} levels`);
}

/** Keywords whose values are data, not schemas: never rewritten (an enum of objects, an example payload, a default). */
const DATA_KEYWORDS = new Set(['enum', 'const', 'default', 'example', 'examples']);
/** Keywords whose value maps names to schemas or other objects: its keys are names, never keywords. */
const NAME_MAPS = new Set(['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas', 'schemas', 'responses', 'paths',
  'parameters', 'headers', 'content', 'callbacks', 'links', 'requestBodies', 'securitySchemes', 'encoding', 'variables', 'pathItems', 'webhooks', 'dependencies']);
/** A bundled file's top level is a schema when it has schema keywords; otherwise its keys are names (a file of schemas). */
const SCHEMA_KEYS = ['type', 'properties', 'items', 'allOf', 'anyOf', 'oneOf', '$ref', 'enum', 'required', 'additionalProperties', 'not'];
const fileIsSchema = (f: object) => SCHEMA_KEYS.some((k) => k in f);
/**
 * The child objects of a document node that can hold schemas: in a name map every value; otherwise every value except
 * data keywords and, unless `vendor`, vendor extensions (`x-…`). The files a multi-file contract was bundled under
 * (`x-fastqa-files`) are always visited, each from its top level.
 */
function eachChild(o: Record<string, unknown>, nameMap: boolean, fn: (v: unknown, nameMap: boolean) => void, vendor = false) {
  for (const [k, v] of Object.entries(o)) {
    if (!v || typeof v !== 'object') continue;
    if (nameMap) { fn(v, false); continue; }
    if (k === 'x-fastqa-files') { for (const f of Object.values(v)) if (f && typeof f === 'object') fn(f, !fileIsSchema(f)); continue; }
    if (DATA_KEYWORDS.has(k) || (k.startsWith('x-') && !vendor)) continue;
    fn(v, NAME_MAPS.has(k));
  }
}

/**
 * OpenAPI 3.0 schema objects -> JSON Schema draft-07, in place on a private copy of the document (FQA-41).
 * `nullable: true` (OAS 3.0.3 and later say how): it adds null to the type declared in the same schema; the other
 * constraints keep their meaning, so an `enum` that does not list null still rejects it. Without a type, nullable adds
 * nothing, except on an `allOf` / `anyOf` / `oneOf` / `$ref` wrapper, typed or not: generators (Swashbuckle, NSwag,
 * Springdoc) write `{nullable: true, allOf: [{$ref}]}` for a nullable reference, so a wrapper accepts null as they mean
 * it (documented). An enum without null still decides first.
 * Boolean exclusive bounds become numeric. Data (enum, const, default, examples) and vendor extensions are not touched.
 */
function convert30(node: unknown, walk: Walk, depth = 1, nameMap = false) {
  if (!node || typeof node !== 'object') return;
  enter(walk, depth);
  if (Array.isArray(node)) { for (const x of node) convert30(x, walk, depth + 1); return; }
  const o = node as Record<string, any>;
  eachChild(o, nameMap, (v, map) => convert30(v, walk, depth + 1, map));
  if (nameMap) return;
  for (const [excl, bound] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']] as const) {
    if (typeof o[excl] !== 'boolean') continue;
    if (o[excl] && typeof o[bound] === 'number') { o[excl] = o[bound]; delete o[bound]; } else delete o[excl];
  }
  if (o.nullable === true) {
    delete o.nullable;
    const enumWithoutNull = Array.isArray(o.enum) && !o.enum.includes(null);
    const wrapper = !!(o.allOf || o.anyOf || o.oneOf || o.$ref);
    if (enumWithoutNull) { /* the enum decides: null is not one of its values */ }
    else if (wrapper) {
      const rest = { ...o };
      for (const k of Object.keys(o)) delete o[k];
      o.anyOf = [rest, { type: 'null' }];
    } else if (typeof o.type === 'string') o.type = [o.type, 'null'];
    else if (Array.isArray(o.type)) { if (!o.type.includes('null')) o.type = [...o.type, 'null']; }
  } else if (o.nullable === false) delete o.nullable;
}

/**
 * Swagger 2.0 `x-nullable: true` (go-swagger, NSwag and others) -> `nullable: true`, which convert30 then handles. The
 * extension means "the value may be null" in those generators, enum or not, so null is added to an enum here; plain
 * OpenAPI 3.0 `nullable` follows the specification instead (see convert30).
 */
function swaggerNullable(node: unknown, walk: Walk, depth = 1, nameMap = false) {
  if (!node || typeof node !== 'object') return;
  enter(walk, depth);
  if (Array.isArray(node)) { for (const x of node) swaggerNullable(x, walk, depth + 1); return; }
  const o = node as Record<string, any>;
  if (!nameMap && typeof o['x-nullable'] === 'boolean') { // a boolean only: a property that is literally named x-nullable stays
    if (o['x-nullable'] && o.nullable === undefined) {
      o.nullable = true;
      if (Array.isArray(o.enum) && !o.enum.includes(null)) o.enum = [...o.enum, null];
    }
    delete o['x-nullable'];
  }
  eachChild(o, nameMap, (v, map) => swaggerNullable(v, walk, depth + 1, map));
}

/** Responses whose Content-Type describes no documented body: no content (204, 205), redirects and 304, HEAD. */
const bodyless = (method: string, key: string) => method === 'head' || key === '204' || key === '205' || key.startsWith('3');

/**
 * Swagger 2.0 responses -> the OpenAPI 3.0 shape the checker reads, in place on the private copy. A response `schema`
 * moves under `content`, once per media type the operation `produces` (its own list, else the global one). With none
 * declared it goes under `*\/*`: a JSON body is still checked, and no media type is reported. A response without a
 * JSON schema (none, or `type: file`) keeps the declared media types without a schema: the Content-Type is checked,
 * the body is never read. A response without a body or a redirect (204, 205, 3xx, HEAD) declares none. A `#/responses/…`
 * ref of an operation is inlined, so it gets that operation's media types; a remote or dangling one stays and is "not
 * evaluated" when used. `definitions` stay where they are, so `#/definitions/…` refs resolve unchanged.
 */
function fromSwagger2(doc: Record<string, any>) {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string' && m.trim() !== '') : undefined);
  const globalMedia = list(doc.produces) ?? [];
  const toContent = (raw: unknown, media: string[], bodyless: boolean) => {
    let node: any;
    try { node = deref(doc, raw, '').node; } catch { return raw; }
    if (!isObj(node) || node.content !== undefined) return node;
    const { schema, ...rest } = node;
    if (schema === undefined || schema === null || (isObj(schema) && schema.type === 'file')) {
      return media.length && !bodyless ? { ...rest, content: Object.fromEntries(media.map((m) => [m, {}])) } : rest;
    }
    return { ...rest, content: Object.fromEntries((media.length ? media : ['*/*']).map((m) => [m, { schema }])) };
  };
  for (const [p, raw] of Object.entries(isObj(doc.paths) ? doc.paths : {})) {
    let item: any;
    try { item = deref(doc, raw, `/paths/${esc(p)}`).node; } catch { continue; }
    if (!isObj(item)) continue;
    for (const m of METHODS) {
      const op = item[m];
      if (!isObj(op) || !isObj(op.responses)) continue;
      const media = list(op.produces) ?? globalMedia;
      op.responses = Object.fromEntries(Object.entries(op.responses).map(([k, r]) => [k, toContent(r, media, bodyless(m, k))]));
    }
  }
}

function collectVocabulary(node: unknown, out: Set<string>, walk: Walk, seen = new WeakSet<object>(), depth = 1) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  enter(walk, depth);
  if (Array.isArray(node)) { for (const x of node) collectVocabulary(x, out, walk, seen, depth + 1); return; }
  const o = node as Record<string, unknown>;
  if (isObj(o.properties)) for (const k of Object.keys(o.properties)) out.add(k);
  if (Array.isArray(o.required)) for (const k of o.required) if (typeof k === 'string') out.add(k);
  for (const v of Object.values(o)) collectVocabulary(v, out, walk, seen, depth + 1);
}

/** Method -> literal templates and patterns, built once per document. The first operation in match order wins a template. */
function indexOps(ops: Operation[]): { groups: Map<string, Group>; any: Group } {
  const group = (): Group => ({ literal: new Map(), patterns: [] });
  const groups = new Map<string, Group>();
  for (const o of ops) if (o.method !== '*' && !groups.has(o.method)) groups.set(o.method, group());
  const any = group();
  for (const o of ops) {
    for (const g of o.method === '*' ? [...groups.values(), any] : [groups.get(o.method)!]) {
      if (!o.literal) g.patterns.push(o);
      else if (!g.literal.has(o.template)) g.literal.set(o.template, o);
    }
  }
  return { groups, any };
}

/**
 * The first operation in match order whose template matches the path, as the ordered scan of 1.0.6 found it: a literal
 * template is looked up (the path itself, or the path without one trailing slash), and only the patterns that come
 * before it in match order are tried.
 */
function matchOp(spec: Spec, method: string, p: string): Operation | undefined {
  const g = spec.groups.get(method) ?? spec.any;
  let lit: Operation | undefined;
  if (g.literal.size) {
    lit = g.literal.get(p);
    if (p.length > 1 && p.endsWith('/')) {
      const alt = g.literal.get(p.slice(0, -1));
      if (alt && (!lit || alt.index < lit.index)) lit = alt;
    }
  }
  for (const o of g.patterns) {
    if (lit && o.index > lit.index) break;
    if (o.regex.test(p)) return o;
  }
  return lit;
}

/** JSON or YAML by name, then by content (a file that does not start with { or [ is YAML). */
function parseText(name: string, text: string): { value: unknown; size: number } {
  const yaml = /\.ya?ml$/i.test(name) || (!/\.json$/i.test(name) && !/^\s*[{[]/.test(text));
  return yaml ? parseYaml(text) : { value: JSON.parse(text), size: text.length };
}

/** One file a contract was read from besides its own: where the reference pointed, what it resolved to, which version. */
interface Dep { path: string; real: string; stamp?: Stamp; outside?: true }

/** A $ref whose value does not start with "#" appears in the text (cheap: a contract without one is never walked). */
const EXTERNAL_REF = /\$ref["']?\s*:\s*["']?(?!#)[^\s"',}]/;
/** JSON Schema keywords that change how references resolve: a referenced file that uses them is not bundled. */
const BASE_KEYWORDS = ['$id', '$anchor', '$dynamicAnchor', '$dynamicRef', '$recursiveAnchor', '$recursiveRef'];

/**
 * Local multi-file contracts (FQA-44): every `$ref` to another local file (`schemas/order.yaml#/Order`, relative to the
 * file that contains it) is resolved inside the allowed directories (the project root, which holds the fastqa dir),
 * read once through the same reader and parser (JSON or YAML, the same safety rules), and put into the document under
 * `x-fastqa-files`; the reference becomes an internal pointer. Nothing is inlined, so cycles between files stay
 * references. URLs (any scheme), absolute, drive and UNC paths are never read: they stay unresolved ("not evaluated"
 * where used). A local file that is missing, outside the allowed directories, unreadable, not valid, not an object, or
 * not addressable by a JSON pointer fragment is unresolved with that reason, read once; one that uses $id or anchors
 * makes the whole contract unusable (it would resolve against the wrong file). Bounded: MAX_REF_FILES files, 5 MiB of
 * source and 10 MiB once YAML aliases are expanded for all files together, and the node budget over all of them.
 * `transient` is set when a file could not be read for a reason that may pass (a lock, a write during the read): the
 * contract is then not remembered, so the next session reads it again.
 */
function bundleRefs(doc: Record<string, any>, ctx: { real: string; allowed: string; expanded: number; transient?: boolean }, deps: Dep[], walk: Walk) {
  const canon = (p: string) => realpathSync.native(p); // one spelling per file, case included
  const files = new Map<string, string>([[canon(ctx.real), '']]); // real path -> pointer of the file in the bundle ('' = root)
  const failed = new Map<string, string>(); // real path -> why it cannot be used: read once
  const listed = new Set<string>();
  const dep = (d: Dep) => { if (!listed.has(d.path)) { listed.add(d.path); deps.push(d); } };
  const container: Record<string, unknown> = {};
  let bytes = 0; let expanded = ctx.expanded;
  const pending: Array<{ node: unknown; dir: string; prefix: string }> = [{ node: doc, dir: path.dirname(ctx.real), prefix: '' }];
  const unresolved = (why: string) => `${UNRESOLVED}${why}`;
  const resolve = (ref: string, dir: string, prefix: string): string => {
    if (ref.startsWith('#')) return prefix ? `#${prefix}${ref.slice(1)}` : ref;
    if (/^[a-z]:[\\/]/i.test(ref)) return unresolved(`$ref ${ref.split('#')[0].slice(0, 80)} is not a relative path`); // a drive, not a scheme
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || /^[\\/]{2}/.test(ref)) return ref; // remote: never fetched
    const hash = ref.indexOf('#');
    const rel = hash < 0 ? ref : ref.slice(0, hash);
    const frag = hash < 0 ? '' : ref.slice(hash + 1);
    const shown = rel.slice(0, 80);
    let local: string;
    try { local = decodeURIComponent(rel); } catch { return unresolved(`$ref ${shown} is not a valid file name`); }
    if (!local || local.includes('\0') || path.isAbsolute(local) || /^[a-z]:/i.test(local)) return unresolved(`$ref ${shown} is not a relative path`);
    if (frag && !frag.startsWith('/')) return unresolved(`$ref ${shown}#${frag.slice(0, 40)}: only JSON pointer fragments are supported`);
    const target = path.resolve(dir, local);
    let real: string;
    try { real = canon(target); } catch { dep({ path: target, real: '' }); return unresolved(`$ref file ${shown} not found`); }
    try { inside(ctx.allowed, real); } catch { dep({ path: target, real, outside: true }); return unresolved(`$ref file ${shown} is outside the fastqa and project directories`); }
    let at = files.get(real);
    if (at === undefined) {
      const known = failed.get(real);
      if (known) return unresolved(`$ref file ${shown}: ${known}`);
      if (files.size + failed.size > MAX_REF_FILES) throw new LimitError(`more than ${MAX_REF_FILES} referenced files`);
      const fail = (why: string, d: Dep, transient = false) => { failed.set(real, why); dep(d); if (transient) ctx.transient = true; return unresolved(`$ref file ${shown}: ${why}`); };
      let st: Stats;
      try { st = statSync(real); } catch (e: any) { return fail(`cannot be read (${String(e?.code ?? 'error')})`, { path: target, real }, true); }
      if (!st.isFile()) return fail('not a file', { path: target, real, stamp: stampOf(st) });
      if (st.size > MAX_SPEC_BYTES) return fail(`larger than ${MAX_SPEC_BYTES / 1024 / 1024} MiB`, { path: target, real, stamp: stampOf(st) });
      let read: { text: string; stamp: Stamp } | string;
      try { read = readStable(real); } catch (e: any) { read = `cannot be read (${String(e?.code ?? 'error')})`; }
      if (typeof read === 'string') return fail(read, { path: target, real }, true);
      const d = { path: target, real, stamp: read.stamp };
      dep(d);
      bytes += read.stamp.size;
      if (bytes > MAX_SPEC_BYTES) throw new LimitError(`referenced files larger than ${MAX_SPEC_BYTES / 1024 / 1024} MiB together`);
      let sub: { value: unknown; size: number };
      try { sub = parseText(local, read.text); }
      catch (e) { return fail(e instanceof SpecFormatError ? e.message : e instanceof SyntaxError ? 'not valid JSON' : 'cannot be parsed', d); }
      expanded += sub.size;
      if (expanded > 2 * MAX_SPEC_BYTES) throw new LimitError(`the contract and its referenced files expand to more than ${2 * MAX_SPEC_BYTES / 1024 / 1024} MiB together`);
      if (!isObj(sub.value)) return fail('not a JSON or YAML object', d);
      at = `/x-fastqa-files/f${files.size}`;
      files.set(real, at);
      container[`f${files.size - 1}`] = sub.value;
      pending.push({ node: sub.value, dir: path.dirname(real), prefix: at });
    }
    return `#${at}${frag}`;
  };
  // every $ref of every file, iteratively, vendor extensions included; data keywords (examples, enums) are not
  // references. A bundled file's top level is walked as names unless it is itself a schema.
  while (pending.length) {
    const { node: top, dir, prefix } = pending.pop()!;
    const stack: Array<[unknown, number, boolean]> = [[top, 1, !!prefix && !fileIsSchema(top as object)]];
    while (stack.length) {
      const [node, depth, nameMap] = stack.pop()!;
      if (!node || typeof node !== 'object') continue;
      enter(walk, depth);
      if (Array.isArray(node)) { for (const x of node) stack.push([x, depth + 1, false]); continue; }
      const o = node as Record<string, any>;
      if (!nameMap) {
        if (prefix && BASE_KEYWORDS.some((k) => typeof o[k] === 'string')) throw new SpecFormatError(`a referenced file uses $id or anchors, which local file references do not support; bundle the contract into one file`);
        if (typeof o.$ref === 'string') o.$ref = resolve(o.$ref, dir, prefix);
      }
      eachChild(o, nameMap, (v, map) => stack.push([v, depth + 1, map]), true);
    }
  }
  if (files.size > 1) doc['x-fastqa-files'] = container;
}

/** Turns the text of a contract into a Spec, or the reason it cannot be used. Never returns a partly converted document. */
function build(c: { origin?: string; spec: string; basePath?: string }, text: string, root: { real: string; allowed: string; transient?: boolean }, deps: Dep[]): Spec | string {
  let doc: any; let size = 0;
  try {
    ({ value: doc, size } = parseText(c.spec, text));
  } catch (e: any) {
    if (e instanceof SpecFormatError) return e.message;
    return e instanceof SyntaxError ? 'not valid JSON' : `cannot be parsed (${short(e).slice(0, 60)})`;
  }
  if (!isObj(doc)) return 'not an OpenAPI document';
  const swagger = doc.swagger !== undefined;
  const version = versionOf(swagger ? doc.swagger : doc.openapi);
  if (swagger ? version !== '2.0' : !/^3\.[012](\.|$)/.test(version)) return UNSUPPORTED;
  const v31 = !swagger && /^3\.[12]/.test(version);
  try {
    if (EXTERNAL_REF.test(text)) { const ctx = { ...root, expanded: size }; bundleRefs(doc, ctx, deps, newWalk()); root.transient = ctx.transient; }
    if (swagger) swaggerNullable(doc, newWalk());
    if (!v31) convert30(doc, newWalk());
    if (swagger) fromSwagger2(doc);
    // path prefixes (FQA-43): a configured basePath is authoritative; Swagger has one basePath; OpenAPI servers may be
    // given per document, path item or operation, the most specific list applying
    const fixed = c.basePath !== undefined ? [c.basePath] : swagger ? [serverPath(doc.basePath)] : undefined;
    const docPrefixes = fixed ?? serverPrefixes(doc.servers) ?? [''];
    const ops: Operation[] = []; let operations = 0;
    const add = (o: Omit<Operation, 'regex' | 'params' | 'literal' | 'index' | 'template'>, p: string, prefixes: string[]) => {
      if (++operations > MAX_OPERATIONS) throw new LimitError(`more than ${MAX_OPERATIONS} operations`);
      for (const prefix of prefixes) {
        if (ops.length >= MAX_ROUTES) throw new LimitError(`more than ${MAX_ROUTES} operation paths with their server prefixes`);
        const template = joinPath(prefix, p);
        ops.push({ ...o, template, regex: patternToRegex(template), params: (template.match(/\{[^}]+\}/g) ?? []).length, literal: isLiteral(template), index: 0 });
      }
    };
    for (const [p, rawItem] of Object.entries(isObj(doc.paths) ? doc.paths : {})) {
      if (!p.startsWith('/')) continue;
      let item: { node: any; pointer: string };
      try { item = deref(doc, rawItem, `/paths/${esc(p)}`); }
      catch (e) {
        // the path exists but its operations are unknown: it blocks its path, so no other template claims its requests
        add({ method: '*', pointer: '', responses: {}, unresolved: e instanceof RemoteRefError ? e.reason : `unsupported contract: ${short(e)}` }, p, docPrefixes);
        continue;
      }
      if (!isObj(item.node)) continue;
      const itemPrefixes = fixed ?? serverPrefixes(item.node.servers) ?? docPrefixes;
      const found: [string, unknown, string][] = METHODS.map((m) => [m, item.node[m], `${item.pointer}/${m}`]);
      // OpenAPI 3.2: other HTTP methods, keyed by their name
      const extra = /^3\.2/.test(version) && isObj(item.node.additionalOperations) ? item.node.additionalOperations : {};
      for (const [m, op] of Object.entries(extra)) {
        if (!METHODS.includes(m.toLowerCase())) found.push([m.toLowerCase(), op, `${item.pointer}/additionalOperations/${esc(m)}`]);
      }
      for (const [m, op, pointer] of found) {
        if (isObj(op)) add({ method: m, pointer: `${pointer}/responses`, responses: isObj(op.responses) ? op.responses : {} }, p, fixed ?? serverPrefixes(op.servers) ?? itemPrefixes);
      }
    }
    ops.sort((a, b) => a.params - b.params || b.template.length - a.template.length); // literal paths win over templates
    ops.forEach((o, i) => { o.index = i; });
    const vocabulary = new Set<string>();
    collectVocabulary(doc, vocabulary, newWalk());
    return { label: c.spec, origin: c.origin, doc, v31, ops, ...indexOps(ops), vocabulary, validators: new Map() };
  } catch (e) {
    if (e instanceof LimitError || e instanceof SpecFormatError) return e.message;
    throw e;
  }
}

/** What identifies one version of a file: replaced (inode), rewritten (ctime, which copy and archive tools do not set back), resized. */
interface Stamp { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }
const stampOf = (s: Stats): Stamp => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs });
const sameStamp = (a: Stamp, b: Stamp) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/** The file's text with the stamp of exactly that content: read through one descriptor, stat before and after, one retry. */
function readStable(file: string): { text: string; stamp: Stamp } | string {
  for (let attempt = 0; attempt < 2; attempt++) {
    const fd = openSync(file, 'r');
    try {
      const before = stampOf(fstatSync(fd));
      if (before.size > MAX_SPEC_BYTES) return `larger than ${MAX_SPEC_BYTES / 1024 / 1024} MiB`;
      const buf = readFileSync(fd);
      if (buf.length === before.size && sameStamp(before, stampOf(fstatSync(fd)))) {
        return { text: buf.toString('utf8').replace(/^\uFEFF/, ''), stamp: before }; // editors on Windows may save a byte order mark
      }
    } finally { closeSync(fd); }
  }
  return 'changed while it was read; it is read again at the next session';
}

/**
 * Parsed contracts, most recently used last. Every new session (open, lane, replay worker) loads the configured
 * contracts; a document is parsed once and reused, with its compiled validators, while its file is the same version
 * (see Stamp). The checks are pure functions of the contract, so sharing them between sessions changes no result.
 * A session keeps the contract it opened with (snapshot at open): a changed file, or an entry evicted here, never
 * changes a session that is already running. A contract that cannot be used is remembered for its file version too,
 * so a broken file is not parsed again by every session; any change to the file is read again.
 */
const loaded = new Map<string, { stamp: Stamp; result: Spec | string; bytes: number; deps: Dep[] }>();

/**
 * The files a cached contract was read from are the same versions: each still resolves to the same file, inside the
 * allowed directories, with the same stamp; a missing one is still missing; one outside still points outside.
 */
function depsUnchanged(deps: Dep[], allowed: string): boolean {
  try {
    for (const d of deps) {
      if (!d.real) { if (existsSync(d.path)) return false; continue; }
      if (realpathSync.native(d.path) !== d.real) return false;
      if (d.outside) continue;
      inside(allowed, d.real);
      if (d.stamp && !sameStamp(d.stamp, stampOf(statSync(d.real)))) return false;
    }
    return true;
  } catch { return false; }
}
let loadedBytes = 0;

/**
 * Adds an entry and drops the least recently used ones over the bounds, never one of `pinned`: the contracts of the
 * configuration being loaded. A configuration larger than the bounds is kept whole (it is the user's own list), so the
 * next session reuses all of it instead of evicting its own contracts one by one.
 */
function remember(key: string, entry: { stamp: Stamp; result: Spec | string; bytes: number; deps: Dep[] }, pinned: Set<string>) {
  const old = loaded.get(key);
  if (old) { loaded.delete(key); loadedBytes -= old.bytes; }
  loaded.set(key, entry); loadedBytes += entry.bytes;
  for (const [k, e] of loaded) {
    if (loaded.size <= CACHE_ENTRIES && loadedBytes <= CACHE_BYTES) break;
    if (pinned.has(k)) continue;
    loaded.delete(k); loadedBytes -= e.bytes;
  }
}

function loadSpec(c: { origin?: string; spec: string; basePath?: string }, baseDir: string, pinned: Set<string>): Spec | string {
  let file: string | undefined; let base = ''; let escaped = 0;
  const bases = [baseDir, path.dirname(baseDir)];
  for (const b of bases) {
    try { const f = inside(b, c.spec); if (existsSync(f)) { file = f; base = b; break; } }
    catch { escaped++; }
  }
  if (!file) return escaped === bases.length ? 'path is outside the fastqa and project directories' : 'file not found in the fastqa or project directory';
  // checked at every open, cached or not: a link may have been pointed elsewhere since
  let real: string; let realBase: string;
  try { realBase = realpathSync(base); real = realpathSync(file); inside(realBase, real); } catch { return 'path resolves outside the allowed directory'; }
  // where referenced files may live (the project root): resolved only for a contract that references files
  let allowedDir: string | undefined;
  const allowed = () => (allowedDir ??= realpathSync.native(path.dirname(baseDir)));
  const key = JSON.stringify([real, c.spec, c.origin ?? null, c.basePath ?? null]);
  pinned.add(key);
  let read: { text: string; stamp: Stamp } | string;
  try {
    const st = statSync(real);
    if (!st.isFile()) return 'not a file';
    if (st.size > MAX_SPEC_BYTES) return `larger than ${MAX_SPEC_BYTES / 1024 / 1024} MiB`;
    const hit = loaded.get(key);
    if (hit && sameStamp(hit.stamp, stampOf(st)) && (!hit.deps.length || depsUnchanged(hit.deps, allowed()))) { loaded.delete(key); loaded.set(key, hit); return hit.result; }
    read = readStable(real);
  } catch (e: any) {
    return `cannot be read (${String(e?.code ?? e?.message ?? e).slice(0, 60)})`;
  }
  if (typeof read === 'string') return read; // not remembered: the next session tries again
  const deps: Dep[] = [];
  let root: { real: string; allowed: string; transient?: boolean };
  try { root = { real, allowed: allowed() }; } catch { return 'path resolves outside the allowed directory'; }
  const result = build(c, read.text, root, deps);
  if (root.transient) return result; // a referenced file could not be read for now: not remembered, read again next session
  const bytes = read.stamp.size + deps.reduce((n, d) => n + (d.stamp?.size ?? 0), 0);
  remember(key, { stamp: read.stamp, result, bytes: typeof result === 'string' ? 0 : bytes, deps }, pinned);
  return result;
}

/** One request record's match, kept while its method, path, origin and party are the ones it was matched with. */
interface Memo { method: string; path: string; origin: string; firstParty: boolean; hit: Hit | undefined }

class Checker implements ContractChecker {
  /** per session: a response is matched once for its status check, the body questions and the schema check */
  private memo = new WeakMap<RequestRecord, Memo>();

  constructor(private specs: Spec[]) {}

  private find(rec: RequestRecord): Hit | undefined {
    const m = this.memo.get(rec);
    if (m && m.method === rec.method && m.path === rec.path && m.origin === rec.origin && m.firstParty === rec.firstParty) return m.hit;
    const method = rec.method.toLowerCase();
    let hit: Hit | undefined;
    // FQA-43: contracts bound to the request's origin first, then the unbound ones (first-party requests only). Within a
    // tier the most specific match wins (fewer parameters, then the longer template), whatever the configuration order;
    // two contracts matching equally are not guessed between: not evaluated, naming both.
    for (const bound of [true, false]) {
      let best: Hit | undefined; let tie: Spec | undefined; let blocked: Hit | undefined;
      const cmp = (a: Operation, b: Operation) => a.params - b.params || b.template.length - a.template.length;
      for (const spec of this.specs) {
        if (bound ? spec.origin === undefined || spec.origin !== rec.origin : spec.origin !== undefined || !rec.firstParty) continue;
        const op = matchOp(spec, method, rec.path);
        if (!op) continue;
        if (op.unresolved) { if (!blocked || cmp(op, blocked.op) < 0) blocked = { spec, op, notEvaluated: op.unresolved }; continue; }
        if (best?.spec === spec) continue; // the same contract configured twice is one contract
        const d = best ? cmp(op, best.op) : -1;
        if (d < 0) { best = { spec, op }; tie = undefined; } else if (d === 0) tie ??= spec;
      }
      // an unresolved path item (its operations are unknown) that is more specific than every operation owns the request:
      // not evaluated, never checked against a template of another contract; at equal specificity the operation is used
      if (blocked && (!best || cmp(blocked.op, best.op) < 0)) hit = blocked;
      else if (best && tie) hit = { ...best, notEvaluated: `matched equally by contracts "${best.spec.label}" and "${tie.label}"; bind each to its origin or basePath` };
      else hit = best;
      if (hit) break; // a tier that has a match (or an unresolved path item) decides: a contract bound to the origin first
    }
    this.memo.set(rec, { method: rec.method, path: rec.path, origin: rec.origin, firstParty: rec.firstParty, hit });
    return hit;
  }

  /** The documented response for a status: exact code, then the `2XX` range, then `default`. */
  private response(h: Hit, status: number): ResolvedResponse | undefined {
    const r = h.op.responses;
    const range = `${Math.floor(status / 100)}xx`;
    const key = String(status) in r ? String(status) : Object.keys(r).find((k) => k.toLowerCase() === range) ?? ('default' in r ? 'default' : undefined);
    if (key === undefined) return undefined;
    const d = deref(h.spec.doc, r[key], `${h.op.pointer}/${esc(key)}`);
    return { key, node: d.node, pointer: d.pointer };
  }

  /**
   * The JSON schema that applies to this response (FQA-42): the most specific declared media entry that matches its
   * Content-Type (exact, then `type/*`, then `*\/*`, whatever the declaration order; parameters and case ignored). If that
   * entry has no schema there is nothing to check: a less specific entry is never used instead. Without a Content-Type,
   * the most JSON-specific entry. A response that is not JSON is not read.
   */
  private schemaOf(res: ResolvedResponse, contentType?: string): { media: string; node: unknown; pointer: string } | undefined {
    const content = res.node?.content;
    if (!isObj(content)) return undefined;
    const ct = mediaOf(contentType);
    if (ct && !isJsonMedia(ct)) return undefined;
    let key: string | undefined; let best = 0;
    for (const k of Object.keys(content)) {
      const m = mediaOf(k);
      const rank = ct
        ? (m === ct ? 3 : m === '*/*' ? 1 : m.endsWith('/*') && ct.startsWith(m.slice(0, -1)) ? 2 : 0)
        : (m === 'application/json' ? 4 : m.endsWith('+json') ? 3 : m === 'application/*' ? 2 : m === '*/*' ? 1 : 0);
      if (rank > best) { best = rank; key = k; }
    }
    if (key === undefined) return undefined;
    const schema = content[key]?.schema;
    if (schema === undefined || (typeof schema !== 'object' && typeof schema !== 'boolean')) return undefined;
    return { media: key, node: schema, pointer: `${res.pointer}/content/${esc(key)}/schema` };
  }

  checkResponse(rec: RequestRecord): ContractOutcome {
    const h = this.find(rec);
    if (!h) return { matched: false, issues: [], notEvaluated: NO_OPERATION };
    if (h.notEvaluated) return { matched: true, issues: [], notEvaluated: h.notEvaluated };
    if (rec.status === undefined) return { matched: true, issues: [] };
    let res: ResolvedResponse | undefined;
    try { res = this.response(h, rec.status); }
    catch (e) { return { matched: true, issues: [], notEvaluated: e instanceof RemoteRefError ? e.reason : `unsupported contract: ${short(e)}` }; }
    const where = `${rec.method.toUpperCase()} ${h.op.template}`;
    if (!res) {
      const documented = Object.keys(h.op.responses).sort();
      return { matched: true, issues: [{
        kind: 'status', signature: `status ${rec.status}`,
        message: `status ${rec.status} is not documented in the contract`,
        expected: documented.length ? `one of ${documented.join(', ')} (documented for ${where})` : `a documented status for ${where}`,
        actual: `HTTP ${rec.status}`,
      }] };
    }
    const issues: ContractIssue[] = [];
    const declared = isObj(res.node?.content) ? Object.keys(res.node.content).map(mediaOf).filter(Boolean) : [];
    const ct = mediaOf(rec.contentType);
    if (declared.length && ct && !declared.some((d) => mediaMatches(d, ct))) {
      issues.push({
        kind: 'media', signature: `media ${res.key} ${ct}`,
        message: `media type ${ct} is not documented for status ${res.key}`,
        expected: `one of ${declared.join(', ')}`, actual: ct,
      });
    }
    return { matched: true, issues, needsBody: !!this.schemaOf(res, rec.contentType) };
  }

  wantsBody(rec: RequestRecord): boolean {
    const h = this.find(rec);
    if (!h || h.notEvaluated || rec.status === undefined) return false;
    try { const res = this.response(h, rec.status); return !!res && !!this.schemaOf(res, rec.contentType); }
    catch { return false; }
  }

  checkBody(rec: RequestRecord, json: unknown): ContractOutcome {
    const h = this.find(rec);
    if (!h) return { matched: false, issues: [], notEvaluated: NO_OPERATION };
    if (h.notEvaluated) return { matched: true, issues: [], notEvaluated: h.notEvaluated };
    if (rec.status === undefined) return { matched: true, issues: [] };
    let res: ResolvedResponse | undefined;
    try { res = this.response(h, rec.status); }
    catch (e) { return { matched: true, issues: [], notEvaluated: e instanceof RemoteRefError ? e.reason : `unsupported contract: ${short(e)}` }; }
    const schema = res && this.schemaOf(res, rec.contentType);
    if (!res || !schema) return { matched: true, issues: [] }; // an undocumented status is reported by checkResponse
    const key = `${h.op.method} ${h.op.template}|${res.key}|${schema.media}`;
    let c = h.spec.validators.get(key);
    if (!c) { c = compile(h.spec, schema.node, schema.pointer); h.spec.validators.set(key, c); }
    const validate = c.validate;
    if (!validate) return { matched: true, issues: [], notEvaluated: c.notEvaluated };
    let errors: ErrorObject[] = [];
    try { if (!validate(json)) errors = validate.errors ?? []; }
    catch (e) { return { matched: true, issues: [], notEvaluated: `unsupported schema: ${short(e)}` }; }
    // the validator is shared by every session: it keeps nothing of this response (its errors name response keys)
    finally { validate.errors = null; if (c.subs) for (const f of c.subs) f.errors = null; }
    if (!errors.length) return { matched: true, issues: [] };
    return { matched: true, issues: [schemaIssue(h, res.key, errors, json)] };
  }
}

function mediaMatches(declared: string, actual: string): boolean {
  return declared === actual || declared === '*/*' || (declared.endsWith('/*') && actual.startsWith(declared.slice(0, -1)));
}

const short = (e: unknown) => String((e as any)?.message ?? e).replace(/\s+/g, ' ').slice(0, 100);

function compile(spec: Spec, schema: unknown, pointer: string): Compiled {
  try {
    const targets: unknown[] = [schema];
    scanRefs(spec.doc, schema, targets);
    if (!spec.ajv) {
      const opts = { strict: false, allErrors: true, validateFormats: false, unicodeRegExp: false, logger: false as const };
      const { Ajv: Draft07, Ajv2020: Draft2020 } = ajvClasses();
      spec.ajv = spec.v31 ? new Draft2020(opts) : new Draft07(opts);
      // The whole document is registered once, so local and recursive refs resolve. It is not a schema itself: no meta validation.
      spec.ajv.addSchema(spec.doc, DOC_KEY, false, false);
    }
    const ajv = spec.ajv;
    for (const s of targets) {
      if (!ajv.validateSchema(s as any)) return { notEvaluated: `unsupported schema: ${short(ajv.errorsText(ajv.errors, { dataVar: 'schema' }))}` };
    }
    // pointer segments are URI-encoded for the fragment (path templates contain braces); "~0" / "~1" stay as they are
    const validate = ajv.compile({ $ref: `${DOC_KEY}#${pointer.split('/').map(encodeURIComponent).join('/')}` });
    // A referenced schema that is not inlined is compiled into a function of its own, which keeps the errors of its last
    // call. Its schema object is one of `targets`, so the functions this validator calls can be listed exactly.
    const reach = new Set(targets);
    const subs = new Set<ValidateFunction>();
    for (const env of [validate.schemaEnv, ajv.schemas[DOC_KEY]]) {
      for (const r of Object.values(env?.refs ?? {}) as any[]) {
        if (typeof r?.validate === 'function' && r.validate !== validate && reach.has(r.schema)) subs.add(r.validate);
      }
    }
    return { validate, subs: [...subs] };
  } catch (e) {
    if (e instanceof RemoteRefError) return { notEvaluated: e.reason };
    return { notEvaluated: `unsupported schema: ${short(e)}` };
  }
}

const typeName = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/** Instance path made only of names the contract declares: array indexes become `*`, any other key becomes `{key}`. */
function safePath(spec: Spec, instancePath: string): string {
  if (!instancePath) return '';
  return instancePath.split('/').slice(1).map((raw) => {
    const seg = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    return /^\d+$/.test(seg) ? '*' : spec.vocabulary.has(seg) ? seg : '{key}';
  }).map((s) => '/' + s).join('');
}

function schemaIssue(h: Hit, statusKey: string, errors: ErrorObject[], json: unknown): ContractIssue {
  // A failed anyOf / oneOf also reports every branch: keep the composite error, drop the branch noise.
  const composite = errors.some((e) => e.keyword === 'anyOf' || e.keyword === 'oneOf');
  const relevant = composite ? errors.filter((e) => !/\/(anyOf|oneOf)\/\d+\//.test(e.schemaPath)) : errors;
  const seen = new Map<string, string>();
  for (const e of relevant.length ? relevant : errors) {
    const p = safePath(h.spec, e.instancePath);
    const key = `${p || '/'} ${e.keyword}`;
    if (seen.has(key)) continue;
    // Ajv messages are built from the schema (types, limits, declared names), never from the instance.
    let msg = e.keyword === 'additionalProperties' ? 'must NOT have additional properties' : String(e.message ?? e.keyword).slice(0, 80);
    if (e.keyword === 'type') { const got = jsonPointer(json, e.instancePath); if (got.found) msg += ` (is ${typeName(got.value)})`; }
    seen.set(key, `${p || '(root)'} ${msg}`);
  }
  const parts = [...seen.values()];
  const keys = [...seen.keys()].sort();
  return {
    kind: 'schema',
    signature: `schema ${statusKey} ${keys.slice(0, 10).join(',')}`,
    message: `response body does not match the schema: ${parts.slice(0, 3).join('; ')}${parts.length > 3 ? ` (+${parts.length - 3} more)` : ''}`,
    expected: `a body matching the documented schema of ${h.op.method.toUpperCase()} ${h.op.template} ${statusKey}`,
    actual: `${parts.length} schema violation(s): ${keys.slice(0, 5).join(', ')}${keys.length > 5 ? ', …' : ''}`,
  };
}

/**
 * Loads the configured contracts. A document that cannot be used produces a warning, is listed in `unavailable` and is
 * skipped; it never throws, and it never makes the other contracts unusable. Returns no checker when no contract could
 * be loaded.
 */
export function loadContracts(contracts: Config['contracts'], baseDir: string): { checker?: ContractChecker; warnings: string[]; unavailable: { spec: string; reason: string }[] } {
  const warnings: string[] = [];
  const unavailable: { spec: string; reason: string }[] = [];
  const specs: Spec[] = [];
  const pinned = new Set<string>();
  for (const c of contracts ?? []) {
    let res: Spec | string;
    try { res = loadSpec(c, baseDir, pinned); } catch (e) { res = `cannot be loaded (${short(e)})`; }
    if (typeof res === 'string') { warnings.push(`contract "${c.spec}": ${res}`); unavailable.push({ spec: c.spec, reason: res }); continue; }
    const blocked = res.ops.filter((o) => o.unresolved);
    if (!res.ops.length) warnings.push(`contract "${c.spec}": no operations found`);
    else if (blocked.length === res.ops.length) {
      const n = `${blocked.length} path item${blocked.length === 1 ? '' : 's'}`;
      warnings.push(`contract "${c.spec}": no operations found (${blocked.every((o) => o.unresolved === REMOTE_REF) ? `${n} behind a remote $ref, which is not resolved` : `${n} whose $ref cannot be resolved`})`);
    }
    specs.push(res);
  }
  if (!specs.length) return { warnings, unavailable };
  specs.sort((a, b) => Number(!!b.origin) - Number(!!a.origin)); // a contract bound to an origin wins over an unbound one
  return { checker: new Checker(specs), warnings, unavailable };
}
