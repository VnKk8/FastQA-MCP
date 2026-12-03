// Runs inside the page. Must be fully self-contained (it is serialized by page.evaluate).
// Produces a compact, one-line-per-element view of the page and stamps stable refs (data-fq="eN").
export function snapshotInPage(opts) {
    const w = window;
    w.__fq = w.__fq || { n: 0 };
    w.__fq.n = Math.max(w.__fq.n, opts.base || 0); // refs stay unique across navigations
    const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,' +
        '[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],' +
        '[role=option],[role=switch],[role=combobox],[role=textbox],[role=slider],' +
        '[contenteditable=""],[contenteditable=true]';
    const INFO = 'h1,h2,h3,[role=alert],[role=status],[aria-live=assertive],[aria-live=polite],[role=dialog],dialog[open]';
    const TEXT = 'p,li,td,th,dt,dd,span,div,strong,em,small,b,i,code,pre,blockquote,figcaption,caption';
    const clip = (s, n = 60) => {
        s = (s || '').replace(/\s+/g, ' ').trim();
        return s.length > n ? s.slice(0, n - 1) + '…' : s;
    };
    const q = (s) => JSON.stringify(s);
    const visible = (el) => {
        const anyEl = el;
        if (typeof anyEl.checkVisibility === 'function') {
            if (!anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
                return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    };
    const roleOf = (el) => {
        const explicit = el.getAttribute('role');
        if (explicit)
            return explicit;
        const tag = el.tagName.toLowerCase();
        if (tag === 'a')
            return 'link';
        if (tag === 'button' || tag === 'summary')
            return 'button';
        if (tag === 'select')
            return el.multiple ? 'listbox' : 'combobox';
        if (tag === 'textarea')
            return 'textbox';
        if (tag === 'input') {
            const t = (el.type || 'text').toLowerCase();
            if (['button', 'submit', 'reset', 'image'].includes(t))
                return 'button';
            if (t === 'checkbox')
                return 'checkbox';
            if (t === 'radio')
                return 'radio';
            if (t === 'range')
                return 'slider';
            if (t === 'search')
                return 'searchbox';
            if (t === 'file')
                return 'file'; // not a textbox: it takes files (the upload step), not text
            return 'textbox';
        }
        if (/^h[1-6]$/.test(tag))
            return 'heading';
        if (tag === 'dialog')
            return 'dialog';
        if (el.getAttribute('contenteditable') !== null)
            return 'textbox';
        return tag;
    };
    const nameOf = (el) => {
        const aria = el.getAttribute('aria-label');
        if (aria)
            return clip(aria);
        const lb = el.getAttribute('aria-labelledby');
        if (lb) {
            const rn = el.getRootNode();
            const t = lb.split(/\s+/).map((id) => (rn.getElementById?.(id) ?? document.getElementById(id))?.textContent || '').join(' ');
            if (t.trim())
                return clip(t);
        }
        const id = el.getAttribute('id');
        if (id) {
            const lab = el.getRootNode().querySelector?.(`label[for="${CSS.escape(id)}"]`);
            if (lab?.textContent?.trim())
                return clip(lab.textContent);
        }
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
            const wrap = el.closest('label');
            if (wrap) {
                const clone = wrap.cloneNode(true);
                clone.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
                if (clone.textContent?.trim())
                    return clip(clone.textContent);
            }
            const ph = el.getAttribute('placeholder');
            if (ph)
                return clip(ph);
            const t = el.type;
            if (['submit', 'button', 'reset'].includes(t))
                return clip(el.value);
        }
        const title = el.getAttribute('title') || el.getAttribute('alt');
        if (title)
            return clip(title);
        const img = el.querySelector('img[alt]');
        const txt = el.innerText || el.textContent || '';
        if (txt.trim())
            return clip(txt);
        if (img)
            return clip(img.getAttribute('alt') || '');
        return '';
    };
    const stateOf = (el, role) => {
        const parts = [];
        const h = el;
        if (role === 'textbox' || role === 'searchbox') {
            const v = el.getAttribute('contenteditable') !== null ? (el.textContent || '') : h.value;
            // a field that declares itself secret (password, one-time code, card data) or is named like one shows no value
            const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
            const ident = `${el.getAttribute('name') || ''} ${el.id || ''}`;
            const secret = h.type === 'password' || /one-time-code|current-password|new-password|\bcc-/.test(ac)
                || /\b(otp|pin|cvv|cvc|card.?number|iban|ssn|secret|token|passcode)\b/i.test(ident.replace(/[_-]/g, ' '));
            if (v)
                parts.push(secret ? '=•••' : '=' + q(clip(v, 40)));
        }
        if (role === 'combobox' && el.tagName === 'SELECT') {
            const s = el;
            const opt = s.options[s.selectedIndex];
            if (opt)
                parts.push('=' + q(clip(opt.text, 40)));
            parts.push('options:' + Array.from(s.options).slice(0, 8).map((o) => clip(o.text, 20)).join('|') + (s.options.length > 8 ? '|…' : ''));
        }
        if (role === 'file') {
            const names = Array.from(h.files ?? []).map((f) => f.name);
            if (names.length)
                parts.push('=' + q(clip(names.join(', '), 40)));
            if (h.accept)
                parts.push('accept:' + clip(h.accept, 40));
            if (h.multiple)
                parts.push('[multiple]');
            if (!visible(el))
                parts.push('[hidden]');
        }
        if (role === 'checkbox' || role === 'radio' || role === 'switch') {
            const checked = h.checked ?? el.getAttribute('aria-checked') === 'true';
            if (checked || el.getAttribute('aria-checked') === 'true')
                parts.push('[checked]');
        }
        if (h.disabled || el.getAttribute('aria-disabled') === 'true')
            parts.push('[disabled]');
        if (el.getAttribute('aria-expanded') === 'true')
            parts.push('[expanded]');
        if (el.getAttribute('aria-selected') === 'true')
            parts.push('[selected]');
        if (h.required)
            parts.push('[required]');
        const inv = el.getAttribute('aria-invalid');
        if (inv === 'true')
            parts.push('[invalid]'); // the page's aria-invalid, exactly as in 0.3
        // Additions since 0.3, always after its states: the rules the browser enforces, so boundaries can be tested without
        // trying, and the browser's own validation message once it applies to the person (after typing or a submit
        // attempt), so an untouched required field is not called invalid.
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const t = (h.type || '').toLowerCase();
            if (['email', 'tel', 'url', 'number', 'date', 'time', 'datetime-local', 'month', 'week'].includes(t))
                parts.push('type:' + t);
            for (const a of ['maxlength', 'minlength', 'min', 'max', 'step']) {
                const v = el.getAttribute(a);
                if (v)
                    parts.push(`${a}:${clip(v, 20)}`);
            }
            const p = el.getAttribute('pattern');
            if (p)
                parts.push('pattern:' + (/\s|"/.test(p) ? q(clip(p, 30)) : clip(p, 30)));
        }
        let userInvalid = false;
        try {
            userInvalid = el.matches(':user-invalid');
        }
        catch { /* older browser */ }
        const vmsg = h.validationMessage || '';
        if (userInvalid && vmsg)
            parts.push(`invalid:${q(clip(vmsg, 60))}`);
        return parts.join(' ');
    };
    const hintOf = (el, role, name) => {
        for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy']) {
            const v = el.getAttribute(a);
            if (v) {
                const sel = `[${a}=${q(v)}]`;
                return { hint: sel, code: a === 'data-testid' ? `page.getByTestId(${q(v)})` : `page.locator(${q(sel)})` };
            }
        }
        const id = el.getAttribute('id');
        if (id && !/\d{3,}|^[a-f0-9-]{16,}$|:r/.test(id) && !(el.getRootNode() instanceof ShadowRoot) && document.querySelectorAll('#' + CSS.escape(id)).length === 1) {
            const sel = '#' + CSS.escape(id);
            return { hint: sel, code: `page.locator(${q(sel)})` };
        }
        const nm = (el.getAttribute('aria-label') || name).replace(/…$/, '');
        if (nm && !name.endsWith('…') && role !== 'file') { // "file" is fastqa's word, not an ARIA role a locator knows
            return {
                hint: `role=${role}[name=${q(nm)}]`,
                code: `page.getByRole(${q(role)}, { name: ${q(nm)}, exact: true })`,
            };
        }
        // last resort: positional css
        const path = [];
        let cur = el;
        while (cur && cur !== document.body && path.length < 5) {
            const p = cur.parentElement;
            const tag = cur.tagName.toLowerCase();
            const sib = p ? Array.from(p.children).filter((c) => c.tagName === cur.tagName) : [];
            path.unshift(sib.length > 1 ? `${tag}:nth-of-type(${sib.indexOf(cur) + 1})` : tag);
            cur = p;
        }
        const sel = path.join(' > ');
        return { hint: sel, code: `page.locator(${q(sel)})` };
    };
    // A document that has just been navigated to can have a head and no body yet. The caller waits and tries again
    // (it retries errors that mention navigating), instead of failing on a page that is merely still arriving.
    if (!document.body)
        throw new Error('the document has no body yet: the page is still navigating');
    // A root that matches nothing (or is not a selector) is said to the caller: listing the whole page in its place
    // would pass for the part that was asked for.
    let found = document.body;
    let rootProblem;
    if (opts.root) {
        try {
            found = document.querySelector(opts.root);
            if (!found)
                rootProblem = 'missing';
        }
        catch {
            found = null;
            rootProblem = 'invalid';
        }
    }
    if (!found)
        return { items: [], truncated: false, url: location.href, title: document.title, maxRef: w.__fq.n, page: { forms: 0, fields: 0, required: 0, captcha: false }, texts: [], rootProblem };
    const root = found;
    const items = [];
    const seenText = new Set();
    let truncated = false;
    const MAX_HIDDEN_FILES = 5;
    let hiddenFiles = 0;
    // Deep walk: light DOM in document order, descending into OPEN shadow roots right after their host.
    // (Closed shadow roots are unreachable from page JS by design.)
    const all = [];
    const walk = (node) => {
        for (const child of Array.from(node.children)) {
            all.push(child);
            if (child.shadowRoot)
                walk(child.shadowRoot);
            walk(child);
        }
    };
    walk(root);
    if (root.shadowRoot)
        walk(root.shadowRoot);
    const interactive = new Set(all.filter((e) => e.matches(INTERACTIVE)));
    const info = new Set(all.filter((e) => e.matches(INFO)));
    for (const el of all) {
        if (items.length >= opts.max) {
            truncated = true;
            break;
        }
        const isI = interactive.has(el);
        const isInfo = info.has(el);
        const isText = !isI && !isInfo && opts.mode === 'full' && el.matches(TEXT);
        if (!isI && !isInfo && !isText)
            continue;
        // A file input is listed even when hidden: styled upload buttons and drop zones hide the real input, which an
        // upload step can still use. Its line says [hidden]. Only the first few: a table with an "Attach" button per row
        // would otherwise spend the line budget on inputs whose buttons are listed anyway.
        const fileInput = isI && el.matches('input[type=file]');
        if (!fileInput && !visible(el))
            continue;
        if (fileInput && !visible(el) && ++hiddenFiles > MAX_HIDDEN_FILES)
            continue;
        if (isI) {
            // skip interactive elements nested in another interactive element (e.g. span[role=button] inside <a>)
            const parentI = el.parentElement?.closest(INTERACTIVE);
            if (!fileInput && parentI && interactive.has(parentI) && visible(parentI))
                continue;
            const role = roleOf(el);
            const name = nameOf(el);
            let ref = el.getAttribute('data-fq');
            if (!ref) {
                ref = 'e' + (++w.__fq.n);
                el.setAttribute('data-fq', ref);
            }
            const st = stateOf(el, role);
            const { hint, code } = hintOf(el, role, name);
            items.push({ ref, line: `${ref} ${role}${name ? ' ' + q(name) : ''}${st ? ' ' + st : ''}`, hint, code });
            continue;
        }
        if (isInfo) {
            const role = roleOf(el);
            const txt = clip(el.innerText || el.textContent || '', 100);
            if (!txt)
                continue;
            const tag = el.tagName.toLowerCase();
            const label = /^h[1-3]$/.test(tag) ? tag : role === 'dialog' ? 'dialog' : role === 'alert' ? 'alert' : 'status';
            const key = label + txt;
            if (seenText.has(key))
                continue;
            seenText.add(key);
            seenText.add(txt);
            items.push({ line: `${label} ${q(txt)}` });
            continue;
        }
        // full mode: leaf-ish text blocks only (own text, no block children with text)
        const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').trim();
        if (own.length < 2)
            continue;
        if (el.closest(INTERACTIVE) || el.closest(INFO))
            continue;
        const txt = clip(el.innerText || own, 100);
        if (seenText.has(txt))
            continue;
        seenText.add(txt);
        items.push({ line: `· ${q(txt)}` });
    }
    if (hiddenFiles > MAX_HIDDEN_FILES)
        items.push({ line: `… ${hiddenFiles - MAX_HIDDEN_FILES} more hidden file inputs` });
    // What the page says apart from its controls: one line per visible block of text, a short table row as one line so a
    // label stays with its value ("Grand total 120.49 EUR"). Collected in every mode and never part of `items`: the
    // caller compares it with what the page said before (Session.textFacts). Text content only, no layout work per
    // element beyond the visibility check. Bounded: 400 lines from at most 4000 elements that hold text of their own.
    const texts = [];
    if (!opts.root) {
        const said = new Set();
        const covered = new Set(); // elements whose whole text is in a line already: their descendants add nothing
        const say = (s) => { if (s.length >= 2 && !said.has(s) && texts.length < 400) {
            said.add(s);
            texts.push(s);
        } };
        const BLOCKS = TEXT + ',h1,h2,h3,h4,h5,h6,[role=alert],[role=status]';
        let scanned = 0;
        for (const el of all) {
            if (texts.length >= 400 || scanned >= 4000)
                break;
            if (!el.matches(BLOCKS))
                continue;
            let own = '';
            for (const n of Array.from(el.childNodes))
                if (n.nodeType === 3)
                    own += ' ' + (n.textContent || '');
            own = own.replace(/\s+/g, ' ').trim();
            if (own.length < 2)
                continue;
            scanned++;
            let up = el.parentElement;
            let inside = false;
            for (; up && !inside; up = up.parentElement)
                inside = covered.has(up);
            // a control's own text is its name, which its line already carries
            if (inside || el.closest(INTERACTIVE) || !visible(el))
                continue;
            const row = el.closest('tr');
            if (row) {
                if (covered.has(row))
                    continue;
                covered.add(row);
                const cells = Array.from(row.children).filter((c) => visible(c)).map((c) => clip(c.textContent || '', 60)).filter(Boolean);
                const line = cells.join(' ');
                if (line.length <= 120)
                    say(line);
                else
                    for (const c of cells)
                        say(c);
                continue;
            }
            const whole = (el.textContent || '').replace(/\s+/g, ' ').trim();
            // a container with a stray word of its own does not speak for everything below it
            if (whole.length <= 200) {
                covered.add(el);
                say(clip(whole, 100));
            }
            else
                say(clip(own, 100));
        }
    }
    // FQA-14: a hint several listed elements share (the same "Delete" button or test id in every row) does not say which
    // one a ref was; a recording of such a ref needs its row as well (see Session.resolveRef). Counted here, no extra call.
    const byHint = new Map();
    for (const it of items)
        if (it.hint)
            byHint.set(it.hint, (byHint.get(it.hint) ?? 0) + 1);
    for (const it of items) {
        const n = it.hint ? byHint.get(it.hint) : 0;
        if (n > 1)
            it.dup = n;
    }
    // page facts for open: forms and fields at a glance, and whether a bot check stands in for the site
    const FIELD = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),select,textarea';
    let forms = 0;
    let fields = 0;
    let required = 0;
    for (const f of Array.from(document.forms)) {
        const shownFields = Array.from(f.querySelectorAll(FIELD)).filter((x) => visible(x));
        if (!shownFields.length)
            continue;
        forms++;
        fields += shownFields.length;
        required += shownFields.filter((x) => x.required).length;
    }
    // A bot check is the interstitial page of a protection service, said in its own fixed words; "Access denied" or a
    // "Security Checkup" page belong to the site itself. A captcha counts when its challenge is shown, not its invisible badge.
    const BOT = /^(just a moment\b|attention required!?\s*\|\s*cloudflare|verify(ing)? (that )?you are (a )?human|are you a robot\b|checking your browser\b|checking if the site connection is secure|ddos protection by|please verify you are a human)/i;
    const heading = clip(document.querySelector('h1')?.textContent || '', 60);
    const botCheck = forms === 0 ? (BOT.test(document.title.trim()) ? clip(document.title, 60) : BOT.test(heading) ? heading : undefined) : undefined;
    const captcha = Array.from(document.querySelectorAll('iframe')).some((f) => /recaptcha\/api2\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|turnstile/i.test(f.src) && !/size=invisible/i.test(f.src) && visible(f));
    const page = { forms, fields, required, botCheck, captcha };
    return { items, truncated, url: location.href, title: document.title, maxRef: w.__fq.n, page, texts };
}
// Resolves when the DOM has been quiet for `quietMs`, or after `maxMs`.
/**
 * Resolves when the DOM has not changed for quietMs, or at maxMs. When it never paused, says what kept changing: the
 * elements that changed most often (a script animation changes the same element on every frame), counted while waiting
 * (one map entry per changed node) and described only then. Descriptions come from the page: tag, id and class only.
 */
export function domSettleInPage(args) {
    return new Promise((resolve) => {
        let timer;
        let finished = false;
        const t0 = performance.now();
        const seen = new Map();
        const word = (s) => (s || '').replace(/[^\w-]/g, '').slice(0, 24);
        const describe = (node) => {
            const el = (node.nodeType === 1 ? node : node.parentElement);
            if (!el)
                return '';
            const cls = word((el.getAttribute('class') || '').trim().split(/\s+/)[0]);
            return el.tagName.toLowerCase() + (el.id ? '#' + word(el.id) : cls ? '.' + cls : '');
        };
        const done = (quiet) => {
            if (finished)
                return;
            finished = true;
            obs.disconnect();
            clearTimeout(timer);
            const ms = Math.round(performance.now() - t0);
            if (quiet) {
                resolve({ quiet, ms });
                return;
            }
            const movers = [...seen.entries()].filter(([, v]) => v.n >= 20).sort((a, b) => b[1].n - a[1].n);
            resolve({ quiet, ms, movers: movers.length, top: movers.slice(0, 3).map(([node, v]) => ({ el: describe(node), what: [...v.what].slice(0, 3), n: v.n })) });
        };
        const obs = new MutationObserver((list) => {
            for (const r of list) {
                const e = seen.get(r.target) ?? { n: 0, what: new Set() };
                e.n++;
                e.what.add(r.type === 'attributes' ? word(r.attributeName) : r.type === 'characterData' ? 'text' : 'content');
                seen.set(r.target, e);
            }
            clearTimeout(timer);
            timer = setTimeout(() => done(true), args.quietMs);
        });
        obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        timer = setTimeout(() => done(true), args.quietMs);
        setTimeout(() => done(false), args.maxMs);
    });
}
// Visible text of the page including open shadow roots (innerText does not cross shadow boundaries).
export function deepTextInPage() {
    const out = [];
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
    const walk = (node) => {
        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === 3) {
                const p = child.parentElement;
                const t = (child.textContent || '').trim();
                if (t && (!p?.checkVisibility || p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })))
                    out.push(t);
            }
            else if (child.nodeType === 1) {
                const el = child;
                if (skip.has(el.tagName))
                    continue;
                if (el.shadowRoot)
                    walk(el.shadowRoot);
                if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
                    continue;
                walk(el);
            }
        }
    };
    walk(document.body || document.documentElement);
    return out.join(' ').replace(/\s+/g, ' ');
}
// Runs on an <iframe> element in its parent document: a stable selector + human label for it.
export function iframeInfoInPage(el) {
    const f = el;
    const q = (v) => JSON.stringify(v);
    const label = f.title || f.name || f.getAttribute('aria-label') || f.id || (f.src ? new URL(f.src, location.href).pathname : 'iframe');
    if (f.id)
        return { sel: `iframe#${CSS.escape(f.id)}`, label };
    if (f.name)
        return { sel: `iframe[name=${q(f.name)}]`, label };
    if (f.title)
        return { sel: `iframe[title=${q(f.title)}]`, label };
    const src = f.getAttribute('src');
    if (src && !src.startsWith('data:') && !src.startsWith('about:'))
        return { sel: `iframe[src=${q(src)}]`, label };
    const all = Array.from(el.getRootNode().querySelectorAll('iframe'));
    return { sel: `iframe >> nth=${all.indexOf(el)}`, label };
}
