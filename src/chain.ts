/**
 * A Playwright locator written as data: the chain of finder calls a script made (page.getByRole('row', {name: /R-1/})
 * .getByRole('cell').nth(2)). Scripts send it over the bridge; a step can name it as its target, `pw=<JSON chain>`, so
 * that what a script checked is recorded, replayed and exported as the very same locator (one resolution for both).
 * Only ways to find an element are allowed: never a call that runs code. Strict, as Playwright is: an action or a check
 * on one element needs exactly one match (session.resolve).
 */
import type { Locator, Page, Frame } from 'playwright';

export type Part = { m: string; a: unknown[] };
export const CHAIN_PREFIX = 'pw=';
/** The finder calls a chain may hold, and the ones that narrow it. */
const FIND = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']);
const PICK = new Set(['nth', 'first', 'last', 'filter']);
/** Options a finder may take (getByRole's name, exact, …): plain values only. */
const OPTION_KEYS = new Set(['name', 'exact', 'hasText', 'hasNotText', 'checked', 'disabled', 'expanded', 'level', 'pressed', 'selected', 'includeHidden']);
const MAX_PARTS = 12; const MAX_ARG = 2_000; const MAX_RE = 500;

export class ChainError extends Error {}

// A selector that tests the value attribute tells a hidden or password field's value by matching or not, a character at a
// time. The attribute can be written in many ways: with a comment or an escape in its name ([/**/value], [\76 alue]), with
// a namespace, in XPath as @value, attribute::value or any attribute at once (@*).
const GAP = String.raw`(?:\s|/\*[^]*?\*/)*`;
const letter = (c: string, hex: string) => String.raw`(?:${c}|\\0{0,4}(?:${hex})(?:\r\n|\s)?${/[a-f]/.test(c) ? '' : String.raw`|\\${c}`})`;
const VALUE = letter('v', '76|56') + letter('a', '61|41') + letter('l', '6c|4c') + letter('u', '75|55') + letter('e', '65|45');
const CSS_VALUE = String.raw`\[${GAP}(?:(?:\*|[\w-]*)\|${GAP})?${VALUE}`;
const XPATH_ATTR = String.raw`(?:@|\battribute\s*::)\s*`;
const ANY_VALUE = new RegExp(`${CSS_VALUE}(?![\\w-])|${XPATH_ATTR}(?:\\*|value(?![\\w.-])|node\\s*\\()|internal:|(?:^|>>|=)\\s*\\*?\\s*(?:_react|_vue|aria-template)\\s*=`, 'i');
/** Whether a selector tests the value attribute, in whatever way it is written. */
export const testsValue = (selector: string): boolean => ANY_VALUE.test(selector);

const OPEN_FIELDS = ':not([type=hidden],[type=password])';
const XPATH_TYPE = 'translate(../@type,"HIDENPASWOR","hidenpaswor")';
const CSS_STRING = String.raw`"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'`;
const CSS_NAME = String.raw`\[\s*(?:(?:\*|[\w-]*)\|\s*)?${VALUE}\s*`;
const CSS_LITERAL = String.raw`=\s*(?:${CSS_STRING}|(?:[^\]"'\\/]|\\[^])*)\s*(?:[is]\s*)?\]`;
// CSS, read from the left, so that what stands in a string is a string: a string or an escape; a test for a part of the
// value; one for the whole of it, or for there being one; and what names the value in another way, or could hide that (a
// comment, a quote that is not closed)
const CSS_READ = new RegExp(String.raw`(${CSS_STRING}|\\[^])|(${CSS_NAME}[~|^$*]${CSS_LITERAL})|(${CSS_NAME}(?:${CSS_LITERAL}|\]))|/\*|["']|${CSS_VALUE}(?![\w-])`, 'gi');
// XPath: a string; a test for the whole value, or for there being one ([@value], not(@value), @value != ""); any other
// use of the value, or of every attribute at once
const XPATH_READ = new RegExp(String.raw`("[^"]*"|'[^']*')|(${XPATH_ATTR}value\s*!?=\s*(?:"[^"]*"|'[^']*')(?!\s*(?:[-+*<>]|div\b|mod\b))|(?<=(?:\[|\bnot\s*\(|\bboolean\s*\(|\band\s|\bor\s)\s*)${XPATH_ATTR}value(?=\s*(?:[\])]|and\b|or\b)))|${XPATH_ATTR}(?:\*|value(?![\w.-])|node\s*\(\s*\))`, 'gi');
const VALUE_REFUSED = 'a selector that looks into a value in this way is not run (it would tell a hidden or password value): write it as css=input[value^="…"], or find the element by its text, label or name';

/** The parts of a selector, apart at each >> outside quotes, exactly as the driver reads them (its parseSelectorString). */
function partsOf(selector: string): string[] {
  const out: string[] = []; let from = 0; let quote = '';
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') i++;
    else if (c === quote) quote = '';
    else if (!quote && (c === '"' || c === "'" || c === '`') && !/^\s*text\s*=(.+)$/.test(selector.slice(from, i))) quote = c;
    else if (!quote && c === '>' && selector[i + 1] === '>') { out.push(selector.slice(from, i)); from = i + 2; i++; }
  }
  return [...out, selector.slice(from)];
}
/** What the driver takes a part for: the name before its first "=", or by its first signs. */
function engineOf(part: string): string {
  const p = part.trim(); const name = p.includes('=') ? p.slice(0, p.indexOf('=')).trim() : '';
  if (/^[\w\-+:*]+$/.test(name)) return name.replace(/^\*/, '');
  if (p.length > 1 && /^["']/.test(p) && p.endsWith(p[0])) return 'text';
  return /^\(*\/\//.test(p) || p.startsWith('..') ? 'xpath' : 'css';
}
function openPart(part: string): string {
  const engine = engineOf(part); const body = part.indexOf('=') + 1;
  if (/^css(:light)?$/.test(engine)) return part.replace(CSS_READ, (m, text, some, whole) => {
    if (!text && !some && !whole) throw new ChainError(VALUE_REFUSED);
    return some ? m + OPEN_FIELDS : m;
  });
  if (/^xpath(:light)?$/.test(engine)) return part.replace(XPATH_READ, (m, text, whole) => (text || whole ? m : `${m}[not(name()="value" and (${XPATH_TYPE}="hidden" or ${XPATH_TYPE}="password"))]`));
  if (/^internal:(has|has-not|and|or|chain)$/.test(engine)) {
    let inner: unknown;
    try { inner = JSON.parse(part.slice(body)); } catch { return part; } // the driver does not read it either
    return typeof inner === 'string' ? part.slice(0, body) + JSON.stringify(partsOf(inner).map(openPart).join('>>')) : part;
  }
  // an attribute named to the driver, a component's property, a field's text in a template of the page's tree
  if ((/^internal:(attr|testid)$/.test(engine) && /^[^=\]]*(?:value|[\\"'])/i.test(part.slice(body))) || (/^_(react|vue)$/.test(engine) && /value|\\/i.test(part)) || engine === 'aria-template') throw new ChainError(VALUE_REFUSED);
  return part;
}

/**
 * A step's own selector may look for a part of a value ([value^="Save"]): a button is found by it. Password and hidden
 * fields are left out of such a match, at the test itself and so wherever it stands in the selector, whether it would
 * match them or not: a guess at their value reads the same right or wrong. A test for a whole value, or for there being
 * one, stays as it is. A test written in a way that is not known here is refused (ChainError), whatever the guess.
 */
export function openFieldsOnly(selector: string): string {
  if (selector.startsWith(CHAIN_PREFIX) || !testsValue(selector)) return selector;
  // a leading css= is taken off before the driver reads the rest (session.ts, runner.ts)
  const lead = selector.startsWith('css=') ? 'css=' : '';
  return lead + partsOf(selector.slice(lead.length)).map(openPart).join('>>');
}
/** Said when such a selector finds something else than expected. */
export const openFieldsNote = (selector: string): string => (selector.includes(OPEN_FIELDS) || selector.includes('HIDENPASWOR') ? ' (a match on a part of a value leaves password and hidden fields out)' : '');

/** A value from a chain: a string, number or boolean, a /regex/ ({__re, flags}), or finder options of those. */
function revive(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') { if (v.length > MAX_ARG) throw new ChainError(`a locator argument longer than ${MAX_ARG.toLocaleString('en')} characters`); return v; }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new ChainError('a locator argument that is not a finite number'); return v; }
  if (typeof v === 'boolean' || v === undefined || v === null) return v;
  if (typeof v === 'object' && !Array.isArray(v) && depth <= 1) {
    const o = v as Record<string, unknown>;
    if (typeof o.__re === 'string') {
      const flags = typeof o.flags === 'string' ? o.flags.replace(/g/g, '') : '';
      if (o.__re.length > MAX_RE || !/^[imsuy]*$/.test(flags)) throw new ChainError(`a regular expression longer than ${MAX_RE} characters or with unknown flags`);
      try { return new RegExp(o.__re, flags); } catch { throw new ChainError(`not a regular expression: /${o.__re}/`); }
    }
    if (depth === 1) throw new ChainError('locator options hold plain values or a /regex/ only');
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) {
      if (!OPTION_KEYS.has(k)) throw new ChainError(`locator option ${JSON.stringify(k)} is not available`);
      out[k] = revive(x, 1);
    }
    return out;
  }
  throw new ChainError('a locator argument that is not a string, a number, a boolean or a /regex/');
}

/** One argument as code (a regex as a literal, anything else as JSON). */
// a /regex/ as data (new RegExp("source", "flags")): a literal could be closed early by its own source and carry code (FQA-199)
const argCode = (x: unknown): string => (x && typeof x === 'object' && '__re' in (x as object) ? `new RegExp(${JSON.stringify((x as { __re: string }).__re)}, ${JSON.stringify(String((x as { flags?: string }).flags ?? '').replace(/g/g, ''))})`
  : x && typeof x === 'object' && !Array.isArray(x) ? `{ ${Object.entries(x as object).map(([k, v]) => `${JSON.stringify(k)}: ${argCode(v)}`).join(', ')} }` : JSON.stringify(x));
/** The Playwright code a chain stands for, from `root` ("page"). */
export const chainCode = (chain: Part[], root = 'page') => root + chain.map((p) => `.${p.m}(${(Array.isArray(p.a) ? p.a : []).map(argCode).join(', ')})`).join('');

/** The locator a chain stands for, from a page or frame, with its code. Refuses anything but finder calls. */
export function buildChain(page: Page | Frame, chain: unknown): { loc: Locator; code: string } {
  if (!Array.isArray(chain) || !chain.length || chain.length > MAX_PARTS) throw new ChainError(`a locator of 1 to ${MAX_PARTS} parts`);
  let cur: Page | Frame | Locator = page;
  for (const p of chain as Part[]) {
    if (!p || typeof p !== 'object' || typeof p.m !== 'string') throw new ChainError('a locator part that is not {m, a}');
    const a = (Array.isArray(p.a) ? p.a : []).slice(0, 3).map((x) => revive(x));
    // a selector on the value attribute (CSS [value…], XPath @value, Playwright's internal engines) would tell a hidden or
    // password field's value by matching or not, character by character (FQA-199): an element is found by its role,
    // label, text or test id instead
    if (p.m === 'locator' && typeof a[0] === 'string' && testsValue(a[0])) throw new ChainError('a selector on the value attribute is not available in a script (it would tell a hidden or password value): find the element by its role, label, text or test id');
    if (FIND.has(p.m)) {
      cur = (cur as unknown as Record<string, (...x: unknown[]) => Locator>)[p.m](...a);
    } else if (PICK.has(p.m) && cur !== page) {
      const l = cur as Locator;
      if (p.m === 'nth') { const i = Number(a[0]); if (!Number.isInteger(i)) throw new ChainError('nth needs a whole number'); cur = l.nth(i); }
      else if (p.m === 'first') cur = l.first();
      else if (p.m === 'last') cur = l.last();
      else cur = l.filter((a[0] ?? {}) as Parameters<Locator['filter']>[0]);
    } else throw new ChainError(`${String(p.m)} is not available on a locator here`);
  }
  return { loc: cur as Locator, code: chainCode(chain as Part[]) };
}

/** A step target for a chain: what a script's check is recorded with, and what replay resolves again. */
export const chainTarget = (chain: Part[]) => CHAIN_PREFIX + JSON.stringify(chain);
/** The chain of a `pw=` target, or undefined for any other target. A malformed one is an error, never another target. */
export function parseChainTarget(t: string): Part[] | undefined {
  if (!t.startsWith(CHAIN_PREFIX)) return undefined;
  let v: unknown;
  try { v = JSON.parse(t.slice(CHAIN_PREFIX.length)); } catch { throw new ChainError('a pw= target that is not a JSON locator chain'); }
  if (!Array.isArray(v)) throw new ChainError('a pw= target that is not a JSON locator chain');
  return v as Part[];
}
