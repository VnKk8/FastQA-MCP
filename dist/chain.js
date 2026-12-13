export const CHAIN_PREFIX = 'pw=';
/** The finder calls a chain may hold, and the ones that narrow it. */
const FIND = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']);
const PICK = new Set(['nth', 'first', 'last', 'filter']);
/** Options a finder may take (getByRole's name, exact, …): plain values only. */
const OPTION_KEYS = new Set(['name', 'exact', 'hasText', 'hasNotText', 'checked', 'disabled', 'expanded', 'level', 'pressed', 'selected', 'includeHidden']);
const MAX_PARTS = 12;
const MAX_ARG = 2_000;
const MAX_RE = 500;
export class ChainError extends Error {
}
/** A value from a chain: a string, number or boolean, a /regex/ ({__re, flags}), or finder options of those. */
function revive(v, depth = 0) {
    if (typeof v === 'string') {
        if (v.length > MAX_ARG)
            throw new ChainError(`a locator argument longer than ${MAX_ARG.toLocaleString('en')} characters`);
        return v;
    }
    if (typeof v === 'number') {
        if (!Number.isFinite(v))
            throw new ChainError('a locator argument that is not a finite number');
        return v;
    }
    if (typeof v === 'boolean' || v === undefined || v === null)
        return v;
    if (typeof v === 'object' && !Array.isArray(v) && depth <= 1) {
        const o = v;
        if (typeof o.__re === 'string') {
            const flags = typeof o.flags === 'string' ? o.flags.replace(/g/g, '') : '';
            if (o.__re.length > MAX_RE || !/^[imsuy]*$/.test(flags))
                throw new ChainError(`a regular expression longer than ${MAX_RE} characters or with unknown flags`);
            try {
                return new RegExp(o.__re, flags);
            }
            catch {
                throw new ChainError(`not a regular expression: /${o.__re}/`);
            }
        }
        if (depth === 1)
            throw new ChainError('locator options hold plain values or a /regex/ only');
        const out = {};
        for (const [k, x] of Object.entries(o)) {
            if (!OPTION_KEYS.has(k))
                throw new ChainError(`locator option ${JSON.stringify(k)} is not available`);
            out[k] = revive(x, 1);
        }
        return out;
    }
    throw new ChainError('a locator argument that is not a string, a number, a boolean or a /regex/');
}
/** One argument as code (a regex as a literal, anything else as JSON). */
// a /regex/ as data (new RegExp("source", "flags")): a literal could be closed early by its own source and carry code (FQA-199)
const argCode = (x) => (x && typeof x === 'object' && '__re' in x ? `new RegExp(${JSON.stringify(x.__re)}, ${JSON.stringify(String(x.flags ?? '').replace(/g/g, ''))})`
    : x && typeof x === 'object' && !Array.isArray(x) ? `{ ${Object.entries(x).map(([k, v]) => `${JSON.stringify(k)}: ${argCode(v)}`).join(', ')} }` : JSON.stringify(x));
/** The Playwright code a chain stands for, from `root` ("page"). */
export const chainCode = (chain, root = 'page') => root + chain.map((p) => `.${p.m}(${(Array.isArray(p.a) ? p.a : []).map(argCode).join(', ')})`).join('');
/** The locator a chain stands for, from a page or frame, with its code. Refuses anything but finder calls. */
export function buildChain(page, chain) {
    if (!Array.isArray(chain) || !chain.length || chain.length > MAX_PARTS)
        throw new ChainError(`a locator of 1 to ${MAX_PARTS} parts`);
    let cur = page;
    for (const p of chain) {
        if (!p || typeof p !== 'object' || typeof p.m !== 'string')
            throw new ChainError('a locator part that is not {m, a}');
        const a = (Array.isArray(p.a) ? p.a : []).slice(0, 3).map((x) => revive(x));
        // a selector on the value attribute (CSS [value…], XPath @value, Playwright's internal engines) would tell a hidden or
        // password field's value by matching or not, character by character (FQA-199): an element is found by its role,
        // label, text or test id instead
        if (p.m === 'locator' && typeof a[0] === 'string' && /\[\s*value\b|@value\b|internal:/i.test(a[0]))
            throw new ChainError('a selector on the value attribute is not available in a script (it would tell a hidden or password value): find the element by its role, label, text or test id');
        if (FIND.has(p.m)) {
            cur = cur[p.m](...a);
        }
        else if (PICK.has(p.m) && cur !== page) {
            const l = cur;
            if (p.m === 'nth') {
                const i = Number(a[0]);
                if (!Number.isInteger(i))
                    throw new ChainError('nth needs a whole number');
                cur = l.nth(i);
            }
            else if (p.m === 'first')
                cur = l.first();
            else if (p.m === 'last')
                cur = l.last();
            else
                cur = l.filter((a[0] ?? {}));
        }
        else
            throw new ChainError(`${String(p.m)} is not available on a locator here`);
    }
    return { loc: cur, code: chainCode(chain) };
}
/** A step target for a chain: what a script's check is recorded with, and what replay resolves again. */
export const chainTarget = (chain) => CHAIN_PREFIX + JSON.stringify(chain);
/** The chain of a `pw=` target, or undefined for any other target. A malformed one is an error, never another target. */
export function parseChainTarget(t) {
    if (!t.startsWith(CHAIN_PREFIX))
        return undefined;
    let v;
    try {
        v = JSON.parse(t.slice(CHAIN_PREFIX.length));
    }
    catch {
        throw new ChainError('a pw= target that is not a JSON locator chain');
    }
    if (!Array.isArray(v))
        throw new ChainError('a pw= target that is not a JSON locator chain');
    return v;
}
