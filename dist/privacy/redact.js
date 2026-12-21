// Central redaction. Everything that leaves the process (MCP results, reports, flows, evidence, artifacts)
// goes through here; observations are also sanitized before they are retained.
// This reduces exposure of recognizable secrets. It cannot recognize an unknown secret shown in arbitrary page text.
//
// Two kinds of known secret values, kept apart on purpose:
//  - bound:   values the user supplied through a {{placeholder}}. Shown as "{{name}}" (the name is always a plain word),
//             also inside flow files and exported specs, where the placeholder keeps the file replayable.
//  - learned: values seen in a secret position of the app under test (a token= parameter, an Authorization header,
//             a password field in JSON). They come from the page, so they are only ever replaced by a fixed mask and
//             are never used to rewrite a flow or a spec: nothing the page controls ends up as a label or as code.
const SECRET_TOKENS = new Set([
    'pass', 'password', 'passwd', 'passphrase', 'pwd', 'secret', 'secrets', 'token', 'tokens', 'auth', 'authorization', 'authentication',
    'session', 'sessionid', 'sid', 'signature', 'sig', 'credential', 'credentials', 'jwt', 'otp', 'pin', 'ssn', 'cvv', 'cvc',
    'cookie', 'cookies', 'apikey', 'accesskey', 'bearer', 'card', 'csrf', 'xsrf', 'iban',
]);
const SECRET_PAIRS = [['api', 'key'], ['access', 'key'], ['secret', 'key'], ['private', 'key'], ['client', 'secret']];
const SECRET_HEADERS = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token)$/i;
export const MASK = '•••';
/** Shorter values are not treated as secrets: replacing e.g. "wrong" everywhere would shred ordinary text. */
export const MIN_SECRET_LENGTH = 6;
/**
 * A {{placeholder}} secret shorter than that is masked too when it is 4 characters or more with a digit or a sign in it
 * (a PIN), and only where it stands alone: never inside a longer number or word, and never a plain short word.
 */
const SHORT_SECRET = /^(?=.*[^\p{L}\s]).{4,5}$/u;
const MAX_LEARNED = 500;
/** Host names remembered so that none of them is learned as a secret. */
const MAX_HOSTS = 300;
/**
 * The host name a value is, when it is one: with an optional scheme, leading dot (a cookie domain), port and one
 * trailing slash around it, and nothing else. A value with a path, a query or more text after the name is not a host
 * name ("" then): an address on the site, or "shop:7f3a9c2e8b1d", can be a secret.
 */
const asHost = (v) => /^(?:[a-z][a-z0-9+.-]*:\/\/)?\.?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::\d{1,5})?\/?$/i.exec(v.trim())?.[1].toLowerCase() ?? '';
/** What follows the host of an address (its path, query and fragment), undefined for a value that is no address. */
const afterHost = (v) => /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]+([/?#]\S*)$/i.exec(v.trim())?.[1];
/** A clipped copy of a long secret (snapshots clip values) is recognised by this many leading characters. */
const PREFIX = 16;
/**
 * A secret the user supplied is recognised by its first half as well (6 characters at least): a page that cuts an API
 * key to 12 characters shows half of it, and masking by the exact value no longer finds it. A run of letters only
 * shorter than PREFIX is left alone: "Password" in a page is a word, even when the password is "Password123".
 */
const headOf = (v) => Math.max(MIN_SECRET_LENGTH, Math.min(PREFIX, Math.ceil(v.length / 2)));
// Every pattern below is bounded (no nested or unbounded quantifiers over the same characters), so hostile page text
// cannot make redaction slow. Patterns are narrow: ordinary UI text such as "Basic information" must survive.
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/@:"'<>]{1,100}(?::[^\s/@"'<>]{0,200})?@/gi;
const BEARER = /\b(Bearer|Basic)\s{1,4}(?=[A-Za-z0-9._~+/=-]{0,4000}?[0-9+/=_])[A-Za-z0-9._~+/=-]{12,4000}/g;
const KEY_EQUALS = /(?<![\w.-])([A-Za-z][\w.-]{0,60})=([^&\s"'<>\\]{1,2000})/g;
const JSON_PAIR = /(["'])([A-Za-z][\w.-]{0,60})\1(\s{0,3}:\s{0,3})(["'])([^"'\\]{1,500})\4/g;
const KEY_THEN_VALUE = /\b(password|passwd|secret|token|api[-_ ]?key)(\s{0,3}:\s{0,3}|\s{1,3})(["']?)(?=[^\s"',;]{0,200}\d)[^\s"',;]{8,200}\3/gi;
// characters that are not allowed in XML 1.0 (JUnit) and have no place in HTML or Markdown either
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g;
/** The string literals of generated code (JSON strings and template literals): what came from a page or the agent is in them. */
export const STRING = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
/** Names that are no secret themselves: a {{placeholder}}, the variable it is read from. */
const NAMED = /\$\{process\.env\.FASTQA_VAR_(\w+) \?\? ""\}|\{\{(\w+)\}\}|FASTQA_VAR_(\w+)/g;
/** The parts of a selector that name what an element is, not what it shows: [type=password], @name="password", #password, .password. */
const STRUCTURE = /\[(?:type|name|id|class|for|role|autocomplete|data-(?:test-?id|test|qa|cy))[~|^$*]?=\\?["']?[\w-]+\\?["']?(?:\s[is])?\]|@(?:type|name|id|class|for|role|autocomplete|data-(?:test-?id|test|qa|cy))\s?=\s?\\?["'][\w-]+\\?["']|(?<![^\s"'`=>+~,(])[#.][A-Za-z][\w-]*|(?<=(?:^|[\s"'`=>+~,(])(?:input|button|form|div|span|label|li|ul|td|tr|table|section|fieldset|select|textarea))[#.][A-Za-z][\w-]*/g;
const isWord = (v) => v.length < PREFIX && !/[^\p{L}]/u.test(v);
const reLit = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Text with its %XX (and + , as `plus`) read as the characters they stand for, and where each of those starts in the text. */
function percentDecoded(s, plus = ' ') {
    let text = '';
    const at = [];
    const byte = (i) => (s[i] === '%' && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3)) ? parseInt(s.slice(i + 1, i + 3), 16) : -1);
    for (let i = 0; i < s.length;) {
        const b = byte(i);
        const n = b < 0 ? 0 : b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0;
        const bytes = Array.from({ length: n }, (_, k) => byte(i + k * 3));
        const c = n && bytes.every((x) => x >= 0) ? Buffer.from(bytes).toString('utf8') : s[i] === '+' ? plus : s[i];
        for (let k = 0; k < c.length; k++)
            at.push(i);
        text += c;
        i += n && bytes.every((x) => x >= 0) ? n * 3 : 1;
    }
    at.push(s.length);
    return { text, at };
}
const keyTokens = (k) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
export class Redactor {
    bound = new Map();
    learned = new Set();
    keep = new Set();
    extraKeys = [];
    secretVars = new Set();
    /** hosts of the pages and requests seen, each as ".www.shop.example." so that a run of whole labels is found by includes() */
    hosts = new Set();
    configure(o) {
        this.keep = new Set((o.keepQueryParams ?? []).map((k) => k.toLowerCase()));
        this.extraKeys = (o.secretKeys ?? []).filter(Boolean).map((k) => k.toLowerCase());
        this.secretVars = new Set(o.secretVars ?? []);
    }
    /** By whole words of the key (password, access_token, apiKey, sessionId), so "author" or "passengers" are not secrets. */
    isSecretKey(k) {
        const t = keyTokens(k);
        if (t.some((x) => SECRET_TOKENS.has(x)))
            return true;
        for (let i = 0; i + 1 < t.length; i++)
            if (SECRET_PAIRS.some(([a, b]) => t[i] === a && t[i + 1] === b))
                return true;
        const low = k.toLowerCase();
        return this.extraKeys.some((x) => low.includes(x));
    }
    isSecretVar(name) { return this.secretVars.has(name) || this.isSecretKey(name); }
    /** The name of a secret: a variable that is one, or the label a value was bound under. */
    isSecretName(name) { return this.isSecretVar(name) || this.isBoundLabel(name); }
    /** A secret the user supplied through a {{placeholder}}: hidden everywhere, shown as its placeholder. Never dropped. */
    addSecret(value, label = 'secret') {
        if (typeof value !== 'string' || (value.length < MIN_SECRET_LENGTH && !SHORT_SECRET.test(value)))
            return;
        this.bound.set(value, label.replace(/\W+/g, '_').replace(/^_+|_+$/g, '') || 'secret');
        this.learned.delete(value);
    }
    /** A value seen in a secret position of the app under test. Bounded: the oldest are forgotten first. */
    learn(value) {
        if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH || value.length > 4096 || this.bound.has(value))
            return;
        if (this.isHostName(value))
            return;
        // An address: what follows its host is the secret (a reset link, a signed address). Its scheme and host are not, and
        // a clipped copy of the whole ("https://shop.exa…") would hide the start of every other address of that site.
        const rest = afterHost(value);
        const v = rest ?? value;
        if (v.length < MIN_SECRET_LENGTH || this.bound.has(v))
            return;
        this.learned.delete(v);
        this.learned.add(v);
        if (this.learned.size > MAX_LEARNED)
            this.learned.delete(this.learned.values().next().value);
    }
    get knownSecrets() { return this.bound.size + this.learned.size; }
    /**
     * The name of a site is not a secret. A statistics service is called with it as its public key (apikey=shop.example),
     * a consent script sends it as the cookie domain: learned as a secret, it was masked in every later result, the page's
     * own address included. A value that is a known host, or whole labels of one (shop.example, shop), is never learned.
     */
    isHostName(value) {
        const v = asHost(value);
        if (!v)
            return false;
        for (const h of this.hosts)
            if (h.includes(`.${v}.`))
                return true;
        return false;
    }
    /** A host seen in a page or request address. A value learned before that turns out to be its name is forgotten. */
    noteHost(host) {
        const h = `.${host.toLowerCase()}.`;
        if (h.length < 4 || this.hosts.has(h))
            return;
        if (this.hosts.size >= MAX_HOSTS)
            this.hosts.delete(this.hosts.values().next().value);
        this.hosts.add(h);
        for (const v of this.learned) {
            const s = asHost(v);
            if (s && h.includes(`.${s}.`))
                this.learned.delete(v);
        }
    }
    /** Where a value, or a clipped or cut copy of it (its first `len` characters and more), stands in a text. */
    copies(s, v, len) {
        const out = [];
        const head = v.length > len ? v.slice(0, len) : v;
        for (let from = 0;;) {
            const at = s.indexOf(head, from);
            if (at < 0)
                return out;
            let n = head.length;
            while (n < v.length && s[at + n] === v[n])
                n++;
            // a word: no digit or sign in what matched (headOf)
            if (n < v.length && isWord(v.slice(0, n))) {
                from = at + 1;
                continue;
            }
            let end = at + n;
            if (n < v.length && s[end] === '…')
                end++;
            out.push([at, end]);
            from = end;
        }
    }
    decoded;
    /** The readings of an address (and of a text that holds one): a + is a space in a query and itself in a path. */
    readings(s) {
        if (this.decoded?.of !== s)
            this.decoded = { of: s, forms: [percentDecoded(s), ...(s.includes('+') ? [percentDecoded(s, '+')] : [])] };
        return this.decoded.forms;
    }
    /** Replaces a value, its JSON-escaped form, its form in an address (%21, + for a space) and clipped or cut copies of it. */
    swap(s, v, to, len = PREFIX) {
        const put = (t, on) => {
            let out = '';
            let i = 0;
            for (const [a, b] of on) {
                out += t.slice(i, a) + to;
                i = b;
            }
            return on.length ? out + t.slice(i) : t;
        };
        const found = this.copies(s, v, len);
        // the start of a value written in an address reads like a clipped copy of it: of the copies that start at one place
        // the longest is taken, so no "%21" of it stays behind
        if (/[^A-Za-z0-9]/.test(v) && (/%[0-9a-f]{2}/i.test(s) || (v.includes(' ') && s.includes('+')))) {
            for (const d of this.readings(s))
                for (const [a, b] of this.copies(d.text, v, len))
                    found.push([d.at[a], d.at[b]]);
            found.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
        }
        let end = 0;
        s = put(s, found.filter(([a, b]) => a >= end && ((end = b), true)));
        const esc = JSON.stringify(v).slice(1, -1);
        return esc !== v && s.includes(esc) ? s.split(esc).join(to) : s;
    }
    /** The parts of a text that `apart` finds stay as they are; the others go through `f`. */
    around(s, apart, keeps, f) {
        let out = '';
        let i = 0;
        for (const m of s.matchAll(apart))
            if (keeps(m)) {
                out += f(s.slice(i, m.index)) + m[0];
                i = m.index + m[0].length;
            }
        return i ? out + f(s.slice(i)) : f(s);
    }
    /** `selector`: the structure of a selector keeps its words. `bare`: code outside its strings, where a word or a short number is code. */
    known(s, o = {}) {
        if (!s || !this.bound.size)
            return s;
        for (const [v, label] of [...this.bound].sort((a, b) => b[0].length - a[0].length)) {
            const short = v.length < MIN_SECRET_LENGTH;
            if (o.bare && (short || isWord(v)))
                continue;
            const to = `{{${label}}}`;
            const alone = short ? new RegExp(`(?<![\\p{L}\\p{N}]|\\d[.,])${reLit(v)}(?![\\p{L}\\p{N}]|[.,]\\d)`, 'gu') : undefined;
            const one = (t) => {
                if (!alone)
                    return this.swap(t, v, to, headOf(v));
                if (!/%[0-9a-f]{2}/i.test(t))
                    return t.includes(v) ? t.replace(alone, () => to) : t;
                // in an address ("4%2382", or "%3D4821", where the D before it is no letter of the text)
                let out = '';
                let i = 0;
                const d = this.readings(t)[0];
                for (const m of d.text.matchAll(alone)) {
                    out += t.slice(i, d.at[m.index]) + to;
                    i = d.at[m.index + v.length];
                }
                return i ? out + t.slice(i) : t;
            };
            const inPart = (t) => (o.selector && isWord(v) ? this.around(t, STRUCTURE, () => true, one) : one(t));
            // a name is kept only when it is one this process knows: "{{…}}" on a page may hold anything
            const named = (m) => { const k = m[1] ?? m[2] ?? m[3]; return this.isBoundLabel(k) || process.env[`FASTQA_VAR_${k}`] !== undefined; };
            s = (s.includes('{{') || s.includes('FASTQA_VAR_')) && !v.includes('{{') ? this.around(s, NAMED, named, inPart) : inPart(s);
        }
        return s;
    }
    isBoundLabel(name) { for (const l of this.bound.values())
        if (l === name)
            return true; return false; }
    /** Only user-supplied secrets, replaced by their {{placeholder}}. Used for files that must stay replayable (flows, exported specs). */
    knownOnly(s) { return this.known(s); }
    /** The same for the target of a step: [type=password] stays a selector when the password is "password". */
    knownInTarget(s) { return this.known(s, { selector: true }); }
    /** The same for generated code: replaced in its strings; outside them only what cannot be a word or a number of the code. */
    knownInCode(s) {
        if (!this.bound.size)
            return s;
        let out = '';
        let i = 0;
        for (const m of s.matchAll(STRING)) {
            out += this.known(s.slice(i, m.index), { bare: true }) + this.known(m[0], { selector: true });
            i = m.index + m[0].length;
        }
        return out + this.known(s.slice(i), { bare: true });
    }
    /** Free text: known secret values, then recognizable credential patterns. Linear in the length of the text. */
    text(s) {
        if (!s)
            return s;
        s = this.knownOnly(s);
        for (const v of this.learned)
            s = this.swap(s, v, MASK);
        return s
            .replace(URL_CREDENTIALS, '$1')
            .replace(BEARER, `$1 ${MASK}`)
            .replace(KEY_EQUALS, (m, k) => (this.isSecretKey(k) ? `${k}=${MASK}` : m))
            .replace(JSON_PAIR, (m, q1, k, sep, q2) => (this.isSecretKey(k) ? `${q1}${k}${q1}${sep}${q2}${MASK}${q2}` : m))
            .replace(KEY_THEN_VALUE, (_m, k, sep, qt) => `${k}${sep}${qt}${MASK}${qt}`);
    }
    /** A deep copy with every string sanitized. Use this BEFORE JSON.stringify: redacting serialized JSON can break it. */
    deep(v, depth = 0) {
        if (typeof v === 'string')
            return this.text(v);
        if (v === null || typeof v !== 'object' || depth > 40)
            return v;
        if (Array.isArray(v))
            return v.map((x) => this.deep(x, depth + 1));
        const out = {};
        for (const [k, x] of Object.entries(v))
            out[k] = this.deep(x, depth + 1);
        return out;
    }
    /** Network URL: no credentials, no fragment, query values removed unless the parameter is allowlisted. Bounded length. */
    networkUrl(u) {
        if (u.length > 8192)
            u = u.slice(0, 8192);
        let url;
        try {
            url = new URL(u);
        }
        catch {
            return this.text(u).slice(0, 300);
        }
        if (url.protocol === 'data:' || url.protocol === 'blob:')
            return `${url.protocol}…`;
        this.noteHost(url.hostname);
        const q = [];
        url.searchParams.forEach((v, k) => {
            if (q.length >= 20)
                return;
            const key = k.slice(0, 60);
            if (this.isSecretKey(k)) {
                this.learn(v);
                q.push(`${key}=${MASK}`);
            }
            else
                q.push(this.keep.has(k.toLowerCase()) ? `${key}=${this.text(v).slice(0, 200)}` : `${key}=…`);
        });
        return `${url.origin}${this.text(url.pathname).slice(0, 500)}${q.length ? '?' + q.join('&') : ''}`;
    }
    /** Page URL shown to the agent: keeps ordinary query values (they are navigation state), hides secret-looking ones. */
    pageUrl(u) {
        let url;
        try {
            url = new URL(u);
        }
        catch {
            return this.text(u);
        }
        this.noteHost(url.hostname);
        if (!url.username && !url.password && !url.search)
            return this.text(u);
        // Everything that is not a secret-looking parameter is kept exactly as written (no re-encoding).
        const dec = (s) => { try {
            return decodeURIComponent(s.replace(/\+/g, ' '));
        }
        catch {
            return s;
        } };
        const q = url.search.slice(1).split('&').map((part) => {
            const i = part.indexOf('=');
            if (i < 0 || !this.isSecretKey(dec(part.slice(0, i))))
                return part;
            this.learn(dec(part.slice(i + 1)));
            return `${part.slice(0, i)}=${MASK}`;
        });
        return this.text(`${url.origin}${url.pathname}${url.search ? '?' + q.join('&') : ''}${url.hash}`);
    }
    headers(h) {
        const out = {};
        for (const [k, v] of Object.entries(h)) {
            if (SECRET_HEADERS.test(k) || this.isSecretKey(k)) {
                this.learn(v.replace(/^(Bearer|Basic)\s+/i, ''));
                out[k] = MASK;
            }
            else
                out[k] = this.text(v).slice(0, 200);
        }
        return out;
    }
    /**
     * Deep copy of captured JSON: secret-named fields are masked, including everything below a secret-named object,
     * and every other string passes through text(). Bounded in depth and size.
     */
    json(v, budget = { nodes: 3000 }, depth = 0, key, masked = false) {
        if (budget.nodes-- <= 0 || depth > 12)
            return '…';
        const secret = masked || (key !== undefined && this.isSecretKey(key));
        if (typeof v === 'string' || typeof v === 'number') {
            if (secret) {
                this.learn(String(v));
                return MASK;
            }
            return typeof v === 'string' ? this.text(v).slice(0, 500) : v;
        }
        if (Array.isArray(v))
            return v.slice(0, 50).map((x) => this.json(x, budget, depth + 1, key, secret));
        if (v && typeof v === 'object') {
            const out = {};
            for (const [k, x] of Object.entries(v))
                out[k.slice(0, 80)] = this.json(x, budget, depth + 1, k, secret);
            return out;
        }
        return v;
    }
}
/** One redactor per process: secrets learned in one session stay hidden in every later output. */
export const redactor = new Redactor();
const escHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Untrusted text into HTML or XML: sanitized, control characters removed, escaped. */
export const html = (s) => escHtml(redactor.text(String(s ?? '')).replace(CONTROL, ''));
/** Untrusted text into Markdown: no raw HTML, no accidental formatting, single line. */
export const md = (s) => redactor.text(String(s ?? '')).replace(CONTROL, '').replace(/[\r\n]+/g, ' ').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/([\\`*_[\]|])/g, '\\$1');
