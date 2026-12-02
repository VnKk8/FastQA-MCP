// Tells a CSS selector from plain words. expect_count takes a CSS selector, but a target such as "Add to cart" is also
// valid CSS (the tags <add> <to> <cart>): it never matches, so the count was 0 whatever the page showed. Pure text
// analysis: no page access.
const RAW = /^(testid=|css=|xpath=|role=|text=|#|\[|\.|\/\/)/;
const TAGS = new Set(('a abbr address article aside audio b blockquote body button canvas caption code col colgroup dd del details dialog div dl dt em fieldset ' +
    'figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins label legend li main mark menu nav ol optgroup option ' +
    'output p picture pre progress section select small span strong sub summary sup svg table tbody td textarea tfoot th thead time tr u ul video').split(' '));
/** one compound selector: an optional tag, then ids, classes, attributes and pseudo-classes */
const COMPOUND = /^(\*|[a-z][a-z0-9]*(?:-[a-z0-9]+)*)?((?:[#.][\w-]+|\[[^\]]*\]|::?[a-z-]+(?:\((?:[^()]|\([^()]*\))*\))?)*)$/;
/** The parts of a selector list between whitespace and commas, leaving the inside of [..] and (..) alone. */
function tokens(s) {
    const out = [];
    let cur = '';
    let depth = 0;
    for (const ch of s) {
        if (ch === '[' || ch === '(')
            depth++;
        else if (ch === ']' || ch === ')')
            depth = Math.max(0, depth - 1);
        if (depth === 0 && (/\s/.test(ch) || ch === ',')) {
            if (cur)
                out.push(cur);
            cur = '';
        }
        else
            cur += ch;
    }
    if (cur)
        out.push(cur);
    return out;
}
/**
 * True when the text reads as a selector: a selector prefix (css=, #id, .class, [attr], role=, text=…), Playwright's
 * `>>` chaining, or a list of compound selectors whose tags are HTML tags written in lower case (or custom elements).
 * "Summary" is a name; "summary" is the tag.
 */
export function looksLikeSelector(text) {
    const t = text.trim();
    if (!t)
        return false;
    if (RAW.test(t) || / >> /.test(t))
        return true;
    const parts = tokens(t);
    return parts.length > 0 && parts.every((p) => {
        if (p === '>' || p === '+' || p === '~')
            return true;
        const m = COMPOUND.exec(p);
        if (!m || (!m[1] && !m[2]))
            return false;
        return !m[1] || m[1] === '*' || m[1].includes('-') || TAGS.has(m[1]);
    }) && parts.some((p) => !/^[>+~]$/.test(p));
}
