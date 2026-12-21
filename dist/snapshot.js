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
    // One record of a list of records: what it says belongs to it, also when another record says the same.
    const RECORD = 'tr,[role=row],li,[role=listitem],article,[role=article],dd';
    const TEXT = 'p,li,td,th,dt,dd,span,div,strong,em,small,b,i,code,pre,blockquote,figcaption,caption';
    let wholeLeft = opts.whole ?? 0;
    let wholeCut = false; // bytes of whole text left for a full listing asked for (shared with its frames)
    // a line the cut shortened, given whole (up to 2000 characters) while the budget lasts; its cost is the quoted line
    const wholeOf = (cut, el, own = '') => {
        if (opts.whole === undefined || opts.mode !== 'full' || !cut.endsWith('…'))
            return cut;
        const whole = clip(el.innerText || own || el.textContent || '', 2000);
        const cost = new TextEncoder().encode(JSON.stringify(whole)).length;
        if (cost <= wholeLeft) {
            wholeLeft -= cost;
            return whole;
        }
        wholeCut = true;
        return cut;
    };
    const clip = (s, n = 60) => {
        s = (s || '').replace(/\s+/g, ' ').trim();
        return s.length > n ? s.slice(0, n - 1) + '…' : s;
    };
    const q = (s) => JSON.stringify(s);
    // A native control made transparent itself (not by a parent) that still takes the pointer is what the person uses: a
    // list, a checkbox or a slider laid over a label drawn in the page's own style. At least 8 px each way: one of a
    // single pixel is only kept out of sight, and its label is what is clicked. A transparent text field is not listed.
    const SEE_THROUGH = 'select,input[type=checkbox],input[type=radio],input[type=range]';
    const visible = (el) => {
        const anyEl = el;
        let through = false;
        if (typeof anyEl.checkVisibility === 'function' && !anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
            if (!el.matches(SEE_THROUGH) || !anyEl.checkVisibility({ checkVisibilityCSS: true }))
                return false;
            const up = el.parentElement;
            if (up && !up.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
                return false;
            if (getComputedStyle(el).pointerEvents === 'none')
                return false;
            through = true;
        }
        const r = el.getBoundingClientRect();
        if (through ? r.width < 8 || r.height < 8 : !(r.width > 0 && r.height > 0))
            return false;
        return !offPage(el, r);
    };
    // Wholly above the top of the page or left of its left edge, where no scrolling by a person brings it onto the screen
    // (a closed menu or drawer moved away, a skip link): not listed. The page begins where its root boxes begin: a page
    // that locks its scrolling while a drawer is open fixes its body, moved up by the scroll position, and what lies
    // above that position is still the page. A box fixed to the screen (position fixed, or inside such a box) is listed:
    // a page may bring it back when it is scrolled (a header it hides while it is scrolled down), and a listing that
    // dropped it would say its lines are gone. expect_visible and expect_hidden judge it by the screen's edges
    // (offPageInPage in session.ts, kept the same otherwise: a native field, a scroller around it that could bring it
    // back, and a page not read left to right and top to bottom leave the element as it was). Almost every element fails
    // the first comparison, and nothing more is read.
    let flow;
    let bodyScrolls = false;
    let origin;
    const fixedUp = new Map();
    /** whether the element is fixed to the screen: along its offset parents, one whose own is none (no style read for the others) */
    const pinned = (el) => {
        let e = el;
        while (e && !(e instanceof HTMLElement))
            e = e.parentElement ?? (e.getRootNode().host ?? null);
        const path = [];
        let got = false;
        while (e && e !== document.body && e !== document.documentElement) {
            const known = fixedUp.get(e);
            if (known !== undefined) {
                got = known;
                break;
            }
            path.push(e);
            const op = e.offsetParent;
            if (!op) {
                got = getComputedStyle(e).position === 'fixed';
                break;
            }
            e = op;
        }
        for (const p of path)
            fixedUp.set(p, got);
        return got;
    };
    const offPage = (el, r) => {
        if (r.bottom > 0 && r.right > 0)
            return false;
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
            return false;
        const root = document.documentElement;
        const body = document.body;
        if (!origin) {
            const a = root.getBoundingClientRect();
            const b = body ? body.getBoundingClientRect() : a;
            origin = { top: Math.min(a.top, b.top), left: Math.min(a.left, b.left) };
        }
        if (r.bottom - origin.top > 0 && r.right - origin.left > 0)
            return false;
        if (pinned(el))
            return false;
        if (flow === undefined) {
            const plain = (e) => { if (!e)
                return true; const c = getComputedStyle(e); return c.direction === 'ltr' && /^horizontal/.test(c.writingMode || 'horizontal-tb'); };
            flow = plain(root) && plain(body);
            const rc = getComputedStyle(root);
            bodyScrolls = rc.overflowX !== 'visible' || rc.overflowY !== 'visible';
        }
        if (!flow)
            return false;
        const up = (e) => e.parentElement ?? (e.getRootNode().host ?? null);
        for (let p = up(el); p && p !== root; p = up(p)) {
            if (p === body && !bodyScrolls)
                continue;
            const c = getComputedStyle(p);
            if (c.overflowX === 'visible' && c.overflowY === 'visible')
                continue;
            const b = p.getBoundingClientRect();
            if (b.bottom - origin.top <= 0 || b.right - origin.left <= 0)
                continue;
            if (p.scrollTop || p.scrollLeft || p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)
                return false;
        }
        return true;
    };
    /**
     * Text as a person reads it: the reader of deepTextInPage (kept the same: each function runs serialized on its own),
     * with a limit. max: stop once that many characters are read. own: only the element's own text nodes (its child
     * elements are boundaries, not read), without the visibility check, which the caller makes for the element.
     */
    const readText = (start, max = Infinity, own = false) => {
        let out = '';
        const pend = [];
        let lastEl = null;
        let lastShown = false;
        const shown = (el) => {
            if (el !== lastEl) {
                const e = el;
                lastEl = el;
                lastShown = !e?.checkVisibility || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
            }
            return lastShown;
        };
        const block = (el) => {
            if (el.tagName === 'BR')
                return true;
            const d = getComputedStyle(el).display;
            return !(d.startsWith('inline') || d.startsWith('ruby') || d === 'contents' || d === 'none');
        };
        const add = (t) => {
            // white space collapsed as it is read, so that `max` counts what the reader gets
            t = t.replace(/\s+/g, ' ');
            if (t[0] === ' ' && (!out || out.endsWith(' ')))
                t = t.slice(1);
            if (!t)
                return;
            if (out && pend.length && !out.endsWith(' ') && t[0] !== ' ' && (pend.length > 32 || pend.some(block)))
                out += ' ';
            pend.length = 0;
            out += t;
        };
        const walk = (node) => {
            const el = node.nodeType === 1 ? node : null;
            const sr = own ? null : el?.shadowRoot;
            const assigned = !sr && el?.tagName === 'SLOT' ? el.assignedNodes() : undefined;
            const kids = sr ? sr.childNodes : assigned?.length ? assigned : node.childNodes;
            for (let i = 0; i < kids.length && out.length <= max; i++) {
                const child = kids[i];
                if (child.nodeType === 3) {
                    const t = child.textContent || '';
                    if (t && (own || shown(child.parentElement ?? (child.parentNode?.host ?? null))))
                        add(t);
                }
                else if (child.nodeType === 1) {
                    const c = child;
                    const tag = c.tagName;
                    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE')
                        continue;
                    if (pend.length <= 32)
                        pend.push(c);
                    if (own || tag === 'INPUT' || tag === 'TEXTAREA')
                        continue;
                    walk(c);
                    if (pend.length <= 32)
                        pend.push(c);
                }
            }
        };
        walk(start);
        return out.replace(/\s+/g, ' ').trim();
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
        // a list without a label has no name: its options are what it offers, and its line lists them
        if (tag === 'select')
            return '';
        const img = el.querySelector('img[alt]');
        const txt = el.innerText || el.textContent || '';
        if (txt.trim())
            return clip(txt);
        // a label that comes through a slot (<button><slot></slot></button> in a web component): innerText and textContent
        // of the button are empty, the text a person reads is the slot's
        const slotted = readText(el, 80);
        if (slotted)
            return clip(slotted);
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
            else if (!t || t === 'text') {
                // What a plain text field says it is for, in words that are the same in every language: its autofill token
                // ("shipping postal-code" ends in it), else its keyboard. Only what tells a phone, an e-mail or a postal code:
                // a field labelled "Телефон" or "Teléfono" is a phone field all the same (forms.ts). Not where the type says it.
                const field = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).filter((w) => w && w !== 'webauthn').pop() || '';
                const mode = (el.getAttribute('inputmode') || '').toLowerCase();
                if (/^(tel|tel-national|tel-local|email|postal-code)$/.test(field))
                    parts.push('autocomplete:' + field);
                else if (mode === 'tel' || mode === 'email')
                    parts.push('inputmode:' + mode);
            }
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
    // An element's place among the siblings of its tag, for a positional hint. Counted once per parent: a list of a
    // thousand rows whose controls have positional hints would otherwise count the siblings again for every row.
    const places = new Map();
    const counted = new Set();
    const placeOf = (p, c) => {
        if (!counted.has(p)) {
            counted.add(p);
            const byTag = new Map();
            for (const k of Array.from(p.children)) {
                const g = byTag.get(k.tagName);
                if (g)
                    g.push(k);
                else
                    byTag.set(k.tagName, [k]);
            }
            for (const g of byTag.values())
                g.forEach((k, i) => places.set(k, { i, n: g.length }));
        }
        return places.get(c) ?? { i: 0, n: 1 };
    };
    const hintOf = (el, role, name, plain = false) => {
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
        // "file" is fastqa's word, not an ARIA role a locator knows; a control without a role of its own has none either
        if (nm && !name.endsWith('…') && role !== 'file' && !plain) {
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
            const at = p ? placeOf(p, cur) : { i: 0, n: 1 };
            path.unshift(at.n > 1 ? `${tag}:nth-of-type(${at.i + 1})` : tag);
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
    // A root selector lists every element it matches, in document order, each with what is inside it; one that lies in an
    // earlier match is in that one's listing already. Each root is listed itself as well: a heading or a status line has
    // nothing inside it, and a root such as "h1" would otherwise list nothing.
    let roots = [document.body];
    let rootProblem;
    if (opts.root) {
        try {
            roots = [];
            for (const m of Array.from(document.querySelectorAll(opts.root)))
                if (!roots.length || !roots[roots.length - 1].contains(m))
                    roots.push(m);
            if (!roots.length)
                rootProblem = 'missing';
        }
        catch {
            roots = [];
            rootProblem = 'invalid';
        }
    }
    if (!roots.length)
        return { items: [], truncated: false, url: location.href, title: document.title, maxRef: w.__fq.n, page: { forms: 0, fields: 0, required: 0, captcha: false }, texts: [], rootProblem };
    const items = [];
    let truncated = false;
    const MAX_HIDDEN_FILES = 5;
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
    for (const root of roots) {
        if (opts.root)
            all.push(root);
        walk(root);
        if (root.shadowRoot)
            walk(root.shadowRoot);
    }
    // A control without a native tag or a role of its own: an <a> without href (the page numbers of a pagination), an
    // element with an onclick attribute, one that takes focus. A cheap selector finds the candidates; the computed style
    // is read for these few only, never for every element.
    const CLICKABLE = 'a:not([href]),[onclick],[tabindex]:not([tabindex^="-"])';
    const interactive = new Set();
    const info = new Set();
    const maybe = [];
    for (const e of all) {
        if (e.matches(INTERACTIVE))
            interactive.add(e);
        else if (e.matches(CLICKABLE))
            maybe.push(e);
        if (e.matches(INFO))
            info.add(e);
    }
    // Listed when a person can click it: visible, with an onclick attribute or a pointer cursor that starts on it (a part
    // of a clickable box inherits the box's cursor, so it is not a control of its own). Not when a listed control is
    // inside it (a clickable card is clicked by its link, listed as before) or around it; of two nested ones, the inner.
    const parentOf = (e) => e.parentElement ?? (e.getRootNode().host || null);
    const pointer = (e) => !!e && getComputedStyle(e).cursor === 'pointer';
    // A container with a control's role around a field (a search dialog whose whole box is a "button" that a click beside
    // the form closes; a combobox role on the wrapper of its input) is no control that ends the listing: a real button
    // holds no field. What is inside it is listed as on any page, after its own line. The same for one around two or
    // more links or buttons that are shown (a navigation panel whose box has a button's role): a control that holds
    // several controls is a region, and a person chooses among what is in it. One link or button inside stays part of
    // its line, as a card with its own button does.
    const ENTRY = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select,[contenteditable=""],[contenteditable=true]';
    const PRESSED = 'a[href],button';
    const shells = new Set();
    for (const e of interactive) {
        if (!e.firstElementChild || e.matches('input,textarea,select,[contenteditable=""],[contenteditable=true]'))
            continue;
        const inner = e.querySelectorAll(`${ENTRY},${PRESSED}`);
        let pressed = 0;
        for (let i = 0; i < inner.length; i++) {
            const field = !inner[i].matches(PRESSED);
            if (!visible(inner[i]))
                continue;
            if (field || ++pressed > 1) {
                shells.add(e);
                break;
            }
        }
    }
    /** the control an element lies in: the nearest one around it that is not such a container */
    const ctlAround = (el) => {
        let a = el.parentElement?.closest(INTERACTIVE) ?? null;
        while (a && shells.has(a))
            a = a.parentElement?.closest(INTERACTIVE) ?? null;
        return a;
    };
    const plain = new Set();
    for (const e of maybe)
        if ((e.hasAttribute('onclick') || (pointer(e) && !pointer(parentOf(e)))) && visible(e))
            plain.add(e);
    const holds = new Set();
    for (const e of plain)
        for (let up = parentOf(e); up; up = parentOf(up))
            if (plain.has(up))
                holds.add(up);
    for (const e of plain) {
        const around = ctlAround(e);
        if (holds.has(e) || (around && visible(around)) || Array.from(e.querySelectorAll(INTERACTIVE)).some((x) => visible(x)))
            plain.delete(e);
    }
    // What lies on top of the page: an open dialog. It is usually appended at the end of the document, after the lines a
    // long page fills the listing with, so once `max` cuts the listing its lines are still listed, up to `extra` more.
    const TOP = '[role=dialog],[role=alertdialog],dialog[open],[aria-modal=true]';
    let tops;
    /** a control's role, name and state, as its line shows them */
    const control = (c, hay) => {
        const role = roleOf(c.el);
        const name = nameOf(c.el);
        const st = stateOf(c.el, role);
        c.role = role;
        c.name = name;
        c.plain = plain.has(c.el);
        c.body = `${role}${name ? ' ' + q(name) : ''}${st ? ' ' + st : ''}`;
        // a seek reads the name and the value the line shows (a secret field's value is never shown, so never matched)
        if (hay) {
            const v = /^=("(?:[^"\\]|\\.)*")/.exec(st);
            let val = '';
            try {
                val = v ? JSON.parse(v[1]) : '';
            }
            catch { /* not a value */ }
            c.hay = `${name} ${val}`;
        }
    };
    const lineOf = (el, p) => {
        const isI = interactive.has(el) || plain.has(el);
        const isInfo = info.has(el);
        const isText = !isI && !isInfo && p.mode === 'full' && el.matches(TEXT);
        if (!isI && !isInfo && !isText)
            return null;
        // A file input is listed even when hidden: styled upload buttons and drop zones hide the real input, which an
        // upload step can still use. Its line says [hidden]. Only the first few: a table with an "Attach" button per row
        // would otherwise spend the line budget on inputs whose buttons are listed anyway.
        const fileInput = isI && el.matches('input[type=file]');
        if (!fileInput && !visible(el))
            return null;
        if (fileInput && !visible(el) && ++p.files > MAX_HIDDEN_FILES)
            return null;
        if (isI) {
            // skip interactive elements nested in another interactive element (e.g. span[role=button] inside <a>)
            const parentI = ctlAround(el);
            if (!fileInput && parentI && interactive.has(parentI) && visible(parentI))
                return null;
            const c = { el, ctl: true, body: '' };
            if (p.build)
                control(c, p.hay);
            return c;
        }
        if (isInfo) {
            const role = roleOf(el);
            const txt = wholeOf(clip(el.innerText || el.textContent || '', 100), el);
            if (!txt)
                return null;
            const tag = el.tagName.toLowerCase();
            const label = /^h[1-3]$/.test(tag) ? tag : role === 'dialog' ? 'dialog' : role === 'alert' ? 'alert' : 'status';
            const key = label + txt;
            // A heading says what stands under it: two cards, two rows or two parts of a page under one title are two
            // headings, and the second read as part of the first when its heading was left out. A status line or an alert
            // is listed once in each record that holds it (a badge in every row), and once on the page outside of records
            // (a toast and the live region that repeats it).
            if (!/^h[1-3]$/.test(label)) {
                const rec = el.closest(RECORD);
                let seen = p.seen;
                if (rec) {
                    seen = p.rec.get(rec) ?? new Set();
                    p.rec.set(rec, seen);
                }
                if (seen.has(key))
                    return null;
                seen.add(key);
            }
            p.seen.add(txt);
            return { el, ctl: false, body: `${label} ${q(txt)}`, label, txt, ...(p.hay ? { hay: readText(el, 1000) } : {}) };
        }
        // full mode: leaf-ish text blocks only (own text, no block children with text)
        const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').trim();
        // One digit or one letter in a cell of a table, or as the value of a definition, is a value (a count of 7, a
        // grade "B"): the row that lost it read as a row with an empty cell, and a column could not be added up. Elsewhere
        // one character says little (a letter of an index, the number of a line) and is no line, as a dash or a bar alone.
        if (own.length < 2 && !(/^[\p{L}\p{N}]$/u.test(own) && el.matches('td,th,dd')))
            return null;
        if (ctlAround(el) || el.closest(INFO))
            return null;
        let txt = clip(el.innerText || own, 100);
        // asked for in full: a line the cut would shorten is given whole while the budget of such text lasts
        txt = wholeOf(txt, el, own);
        // a short value is listed every time it occurs: three products at one price are three prices, and a sort by price
        // is read from them. A longer text that repeats (a legal line in the header and the footer) is listed once.
        // Inside a record (a row of a table or a grid, a list item, an article, a definition) it is listed once in each
        // record that holds it: the same service in two rows is a value of each row, and the row that lost it read as a
        // row with an empty cell.
        if (txt.length > 40) {
            const rec = el.closest(RECORD);
            let seen = p.seen;
            if (rec) {
                seen = p.rec.get(rec) ?? new Set();
                p.rec.set(rec, seen);
            }
            if (seen.has(txt))
                return null;
            seen.add(txt);
        }
        return { el, ctl: false, body: `· ${q(txt)}`, label: '·', txt, ...(p.hay ? { hay: readText(el, 1000) } : {}) };
    };
    // Text the page shows struck through (an old price beside the new one, a task that is done) reads like any other
    // text once it is a line of a listing, and a sort by price read from such lines looks wrong. The line says so, from
    // what the browser draws: the line of the element or of one around it, which is not drawn through a box of its own
    // (inline-block, floated, positioned) inside struck text.
    const struckMemo = new WeakMap();
    const struckAt = (el) => {
        let v = struckMemo.get(el);
        if (v !== undefined)
            return v;
        const cs = getComputedStyle(el);
        if (cs.textDecorationLine.includes('line-through'))
            v = true;
        else {
            const up = parentOf(el);
            const ownBox = /^inline-(block|flex|grid|table)$/.test(cs.display) || cs.float !== 'none' || cs.position === 'absolute' || cs.position === 'fixed';
            v = !ownBox && !!up && struckAt(up);
        }
        struckMemo.set(el, v);
        return v;
    };
    /** what follows a text line: ' [struck through]', ' [struck through: "the part"]' when only a part of it is, or '' */
    const struckOf = (el, shown) => {
        if (struckAt(el))
            return ' [struck through]';
        if (!el.firstElementChild)
            return '';
        const parts = [];
        for (const d of Array.from(el.querySelectorAll('*')).slice(0, 40)) {
            const up = parentOf(d);
            if (!struckAt(d) || (up && struckAt(up)) || !visible(d))
                continue; // the outermost struck element only
            const t = clip(d.innerText || d.textContent || '', 40);
            if (t && !parts.includes(t))
                parts.push(t);
        }
        if (!parts.length)
            return '';
        if (parts.length === 1 && parts[0] === shown)
            return ' [struck through]';
        return ` [struck through: ${parts.slice(0, 2).map(q).join(', ')}${parts.length > 2 ? ', …' : ''}]`;
    };
    /** the line as it is given: a control with its ref, stamped now if it has none */
    const give = (c) => {
        if (!c.ctl)
            return { line: c.label === '·' ? c.body + struckOf(c.at ?? c.el, c.txt ?? '') : c.body };
        let ref = c.el.getAttribute('data-fq');
        if (!ref) {
            ref = 'e' + (++w.__fq.n);
            c.el.setAttribute('data-fq', ref);
        }
        const { hint, code } = hintOf(c.el, c.role, c.name, c.plain);
        // a field that an error message was told about since the page loaded: the id it was told by (probe.ts)
        let tie;
        try {
            tie = w.__fqProbe?.fieldId?.(c.el);
        }
        catch { /* a page that put its own object there */ }
        return { ref, line: `${ref} ${c.body}`, hint, code, ...(c.plain ? { plain: true } : {}), ...(typeof tie === 'string' && tie.length < 40 ? { tie } : {}) };
    };
    // seek: every line the page would list in full mode, only those that match; refs only for the lines given.
    // A line matches by its text (a control: its name and shown value) or as the listing shows it (role, heading level).
    // A line of the page that its markup holds in pieces is searched as the line a person reads: a short element with no
    // text of its own (a price in three elements) when nothing inside it and no line around it matches, and a short table
    // row for a match in its cells, so a label comes with its value.
    if (opts.seek) {
        const sk = opts.seek;
        const re = sk.re !== undefined ? new RegExp(sk.re, sk.flags) : undefined;
        const find = (hay) => {
            if (re) {
                const m = re.exec(hay);
                return m ? [m.index, m[0].length] : undefined;
            }
            const at = hay.toLowerCase().indexOf(sk.text ?? '');
            return at < 0 ? undefined : [at, (sk.text ?? '').length];
        };
        const norm = (s) => s.replace(/\s+/g, ' ').trim();
        const p = { seen: new Set(), rec: new WeakMap(), files: 0, mode: 'full', build: true, hay: true };
        const hits = [];
        const lines = new Set();
        let searched = 0;
        for (const el of all) {
            const c = lineOf(el, p);
            if (c) {
                searched++;
                const hay = norm(c.hay ?? '');
                const m = find(hay) ?? (find(c.body) ? [0, 0] : undefined);
                if (m) {
                    hits.push({ c, hay, at: m[0], len: m[1] });
                    lines.add(el);
                }
                continue;
            }
            // not a line of the listing: a short element that holds its text in smaller elements, or a table row
            if (!el.firstElementChild || !(el.tagName === 'TR' || el.matches(TEXT)) || interactive.has(el) || plain.has(el) || info.has(el))
                continue;
            let own = 0;
            for (let n = el.firstChild; n && own < 2; n = n.nextSibling)
                if (n.nodeType === 3)
                    own += (n.textContent || '').trim().length;
            if (own >= 2)
                continue;
            const hay = norm(readText(el, 201));
            if (hay.length < 2 || hay.length > 200)
                continue;
            const m = find(hay);
            if (!m || ctlAround(el) || el.closest(INFO) || !visible(el))
                continue;
            let inCtl = false;
            for (let up = parentOf(el); up && !inCtl; up = parentOf(up))
                inCtl = plain.has(up) || (interactive.has(up) && !shells.has(up));
            if (inCtl)
                continue;
            hits.push({ c: { el, ctl: false, body: '', label: '·', txt: clip(hay, 100) }, hay, at: m[0], len: m[1], pieces: true });
        }
        // of the elements in pieces, the smallest that holds the match, and none inside a line that matches itself
        const around = new Set();
        for (const h of hits)
            for (let up = parentOf(h.c.el); up && !around.has(up); up = parentOf(up))
                around.add(up);
        const inLine = (el) => { for (let up = parentOf(el); up; up = parentOf(up))
            if (lines.has(up))
                return true; return false; };
        const rows = new Map();
        const rowSaid = new Set();
        let matched = 0;
        for (const h of hits) {
            const c = h.c;
            if (h.pieces && (around.has(c.el) || inLine(c.el)))
                continue;
            if (!c.ctl && c.label === '·') {
                // a match in a short table row is the row, once: the label with its value
                const row = c.el.tagName === 'TR' ? c.el : c.el.closest('tr');
                if (row) {
                    let t = rows.get(row);
                    if (t === undefined) {
                        t = visible(row) ? norm(readText(row, 121)) : '';
                        rows.set(row, t);
                    }
                    if (t.length >= 2 && t.length <= 120) {
                        if (rowSaid.has(row))
                            continue;
                        rowSaid.add(row);
                        c.body = `· ${q(t)}`;
                        c.at = row;
                        c.txt = t;
                        h.hay = ''; // the whole row is shown
                    }
                }
                // a repeated longer text in pieces is listed once, as a line of the listing is
                if (h.pieces && h.hay.length > 40) {
                    if (p.seen.has(h.hay))
                        continue;
                    p.seen.add(h.hay);
                }
            }
            matched++;
            if (items.length >= opts.max)
                continue;
            // a text line shows what matched: the listing's line when it holds it, else the text around the match
            if (!c.ctl && h.hay) {
                const from = (c.txt ?? '').includes(h.hay.slice(h.at, h.at + h.len)) ? -1 : h.at + h.len > 98 ? Math.max(0, h.at - 30) : 0;
                if (from >= 0)
                    c.body = `${c.label} ${q(`${from ? '…' : ''}${h.hay.slice(from, from + 98)}${from + 98 < h.hay.length ? '…' : ''}`)}`;
                else if (h.pieces)
                    c.body = `· ${q(c.txt ?? '')}`;
            }
            items.push(give(c));
        }
        return { items, truncated: false, url: location.href, title: document.title, maxRef: w.__fq.n, page: { forms: 0, fields: 0, required: 0, captcha: false }, texts: [], seek: { searched, matched } };
    }
    // A listing cut at its line limit says nothing of what lies past the cut. Its next listing (`mark`) is compared with it
    // by element: a line whose element lay past that cut may only have come within it (a menu above it closed), and a
    // line whose element is still shown past this cut only moved; anything else is new or gone. What lies on top (a
    // dialog) is listed after the cut, and is new or gone as itself.
    const prev = opts.mark ? w.__fq.prev : undefined;
    const before = prev ? new Set(prev.els) : undefined;
    const seenOf = (el) => (!prev ? undefined : before.has(el) ? 2 : prev.past?.has(el) && !el.closest(TOP) ? 1 : 0);
    const mark = (it, el, top) => { if (top)
        it.top = true; const s = seenOf(el); if (s !== undefined)
        it.seen = s; return it; };
    const els = []; // the element of each line of `items`
    let cutAt = -1; // where in `all` the cut fell
    const main = { seen: new Set(), rec: new WeakMap(), files: 0, mode: opts.mode, build: true, hay: false };
    for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (items.length >= opts.max) {
            if (cutAt < 0)
                cutAt = i;
            truncated = true;
            tops ??= opts.extra ? all.filter((e) => e.matches(TOP) && visible(e)) : [];
            if (!tops.length || items.length >= opts.max + (opts.extra ?? 0))
                break;
            if (!tops.some((t) => t.contains(el)))
                continue;
        }
        const c = lineOf(el, main);
        if (c) {
            items.push(mark(give(c), c.el, cutAt >= 0));
            els.push(c.el);
        }
    }
    const onTop = truncated && items.length > opts.max ? items.length - opts.max : 0;
    if (main.files > MAX_HIDDEN_FILES) {
        items.push({ line: `… ${main.files - MAX_HIDDEN_FILES} more hidden file inputs` });
        els.push(null);
    }
    let fate;
    if (opts.mark) {
        // past the cut: only what a listing could have shown there (a control the page hides until a filter shows it was
        // not there for a person, and is new when it comes), and a hidden file input, which is listed
        const fileIn = (e) => e.tagName === 'INPUT' && e.type === 'file';
        const shown = (e) => fileIn(e) || e.checkVisibility?.({ checkVisibilityCSS: true }) !== false;
        const pastNow = cutAt >= 0 ? new WeakSet(all.slice(cutAt).filter(shown)) : null;
        if (prev) {
            const listed = new Set(els);
            fate = prev.els.map((el) => (!el ? 0 : listed.has(el) ? 2 : el.isConnected && pastNow?.has(el) && (visible(el) || fileIn(el)) ? 1 : 0));
        }
        w.__fq.prev = { els, past: pastNow };
        // the frames of the page: a frame listed after a cut listing is new when its element was not in the page then
        w.__fq.framesBefore = w.__fq.frames;
        w.__fq.frames = new WeakSet(all.filter((e) => e.tagName === 'IFRAME' || e.tagName === 'FRAME'));
    }
    // The automatic listing of a page that was cut: the lines on the screen now, in document order, and how many lie
    // outside it, under which headings (those of the highest levels first, at most six, in document order). When the
    // screen alone holds more lines than the listing gives (a dense page), its first lines are listed and the rest of it
    // is counted (`cut`); what lies on top (an open dialog, usually at the end of the document) is still listed then, in
    // at most `extra` lines. A line's box is read only for elements that have a line; a control's name and state only for
    // those that are listed.
    let screen;
    const cap = opts.screenOver ?? opts.max;
    if (opts.screen && (truncated || items.length > cap)) {
        const W = innerWidth;
        const H = innerHeight;
        const p = { seen: new Set(), rec: new WeakMap(), files: 0, mode: opts.mode, build: false, hay: false };
        const shown = [];
        let outside = 0;
        let cut = 0;
        let topLines = 0;
        let over; // what lies on top, looked up once the screen's listing is full
        const cur = ['', '', '']; // the latest h1, h2 and h3 above the element
        const heads = [];
        const known = new Set();
        for (const el of all) {
            const c = lineOf(el, p);
            if (!c)
                continue;
            const level = c.label && /^h[1-3]$/.test(c.label) ? Number(c.label[1]) : 0;
            if (level) {
                cur[level - 1] = c.txt ?? '';
                for (let k = level; k < 3; k++)
                    cur[k] = '';
            }
            const r = el.getBoundingClientRect();
            if (r.bottom > 0 && r.right > 0 && r.top < H && r.left < W) {
                let take = shown.length < cap;
                let topped = false;
                if (!take && topLines < (opts.extra ?? 0)) {
                    over ??= tops ?? all.filter((e) => e.matches(TOP) && visible(e));
                    if (over.some((t) => t.contains(el))) {
                        take = true;
                        topped = true;
                        topLines++;
                    }
                }
                if (take) {
                    if (c.ctl)
                        control(c, false);
                    shown.push(mark(give(c), c.el, topped));
                    continue;
                }
                cut++;
            }
            else
                outside++;
            cur.forEach((t, k) => { if (t && !known.has(`${k}${t}`)) {
                known.add(`${k}${t}`);
                heads.push({ t, level: k + 1, i: heads.length });
            } });
        }
        const under = [...heads].sort((a, b) => a.level - b.level || a.i - b.i).slice(0, 6).sort((a, b) => a.i - b.i).map((h) => clip(h.t, 30));
        screen = { items: shown, outside, under, more: heads.length - under.length, cut, top: topLines };
    }
    // What the page says apart from its controls: one line per visible block of text, a short table row as one line so a
    // label stays with its value ("Grand total 120.49 EUR"). Collected in every mode and never part of `items`: the
    // caller compares it with what the page said before (Session.textFacts). Text content only, no layout work per
    // element beyond the visibility check. Bounded: 400 lines from at most 4000 elements that hold text of their own.
    const texts = [];
    let textsCut = false;
    // A text that stands more than once is one line of `texts`: how often it stands is kept beside it, so that two rows
    // that say the same are not read as one, and a step that adds one more of them is not read as doing nothing.
    const again = new Map();
    // The order in which the texts stand, repeats included, as places in `texts`: "A, B, A" and "A, A, B" are the same
    // texts with the same counts, and only this tells them apart (rows that change places among equal rows). Kept while
    // it is short (1000 places); a page with more is given without it, and nothing is said of its order.
    const order = [];
    let orderCut = false;
    if (!opts.root) {
        const said = new Map(); // a text -> its place in `texts` (-1: said, and taken out again)
        const place = (i) => { if (i < 0)
            return; if (order.length < 1000)
            order.push(i);
        else
            orderCut = true; };
        const covered = new Set(); // elements whose whole text is in a line already: their descendants add nothing
        // One character is a value when it is a letter or a digit (a count of "0", a size "M", a grade "A"): it is said. A
        // symbol alone (×, ›, •, |, an arrow, an icon font's glyph) is decoration and is not.
        const ONE = /^[\p{L}\p{N}]$/u;
        const worth = (s) => s.length >= 2 || ONE.test(s);
        const say = (s) => {
            if (!worth(s))
                return;
            const at = said.get(s);
            if (at !== undefined) {
                if (again.has(s) || again.size < 100)
                    again.set(s, (again.get(s) ?? 1) + 1);
                place(at);
                return;
            }
            if (texts.length < 400) {
                said.set(s, texts.length);
                place(texts.length);
                texts.push(s);
            }
            else
                textsCut = true;
        };
        // A value of one character says little alone ("0"): said with its label when one stands right before it, as a table
        // row is: the term of a definition, the label of an output or a field, its accessible name, or a short text just
        // before it. Only for one character, so the lines of an ordinary page do not change.
        const labelOf = (el) => {
            const short = (t) => { const s = (t ?? '').replace(/\s+/g, ' ').trim(); return s.length <= 40 && /\p{L}/u.test(s) ? s : ''; };
            if (el.tagName === 'DD') {
                let p = el.previousElementSibling;
                while (p && p.tagName !== 'DT')
                    p = p.previousElementSibling;
                if (p)
                    return short(readText(p, 41));
            }
            const lab = el.labels?.[0];
            if (lab)
                return short(readText(lab, 41));
            const named = short(el.getAttribute('aria-label'));
            if (named)
                return named;
            const by = el.getAttribute('aria-labelledby')?.split(/\s+/)[0];
            const byEl = by ? document.getElementById(by) : null;
            if (byEl)
                return short(readText(byEl, 41));
            const prev = el.previousElementSibling;
            return prev && !prev.matches(INTERACTIVE) && visible(prev) ? short(readText(prev, 41)) : '';
        };
        const BLOCKS = TEXT + ',output,h1,h2,h3,h4,h5,h6,[role=alert],[role=status]';
        let scanned = 0;
        for (const el of all) {
            if (!el.matches(BLOCKS))
                continue;
            if (textsCut || scanned >= 4000) {
                textsCut = true;
                break;
            }
            // read as a person reads the line (readText): "Total: <b>$</b>46" is one piece, two blocks are never one word
            const own = readText(el, 200, true);
            // A heading with no words of its own may be the title of a card or a row: all of its words are one control's (a
            // link). Its listing line carries them, but another view of the list folds that line and a result without a
            // listing has none, and the card's own lines then stand with no word on which card they belong to. So the title
            // is text too, in its place before them; the caller leaves out what the listing it gives does carry.
            const title = !worth(own.trim()) && /^H[1-6]$/.test(el.tagName);
            if (!worth(own.trim()) && !title)
                continue;
            scanned++;
            let up = el.parentElement;
            let inside = false;
            for (; up && !inside; up = up.parentElement)
                inside = covered.has(up);
            if (title) {
                if (inside || ctlAround(el) || el.closest('tr') || !visible(el))
                    continue;
                const first = el.firstElementChild;
                const ctl = first && interactive.has(first) ? first : Array.from(el.querySelectorAll('*')).find((d) => interactive.has(d));
                // all of the heading's words are that one control's: only then do its line and the control's carry the same name
                if (!ctl || (el.textContent ?? '').trim() !== (ctl.textContent ?? '').trim())
                    continue;
                // in the words of its listing line (lineOf), so that the caller finds there what it must not say twice
                const whole = clip(el.innerText || el.textContent || '', 100);
                if (worth(whole)) {
                    covered.add(el);
                    say(whole);
                }
                continue;
            }
            // a control's own text is its name, which its line already carries
            if (inside || (interactive.has(el) && !shells.has(el)) || ctlAround(el) || !visible(el))
                continue;
            const row = el.closest('tr');
            if (row) {
                if (covered.has(row))
                    continue;
                covered.add(row);
                const cells = Array.from(row.children).filter((c) => visible(c)).map((c) => clip(readText(c, 61), 60)).filter(Boolean);
                const line = cells.join(' ');
                if (line.length <= 120)
                    say(line);
                else
                    for (const c of cells)
                        say(c);
                continue;
            }
            const whole = readText(el, 201);
            // a value of one character, with its label when one stands before it
            const one = whole.trim();
            // the label's own line, just said, is in this one: not said twice ("Persons" · "Persons 5")
            if (ONE.test(one)) {
                covered.add(el);
                const label = labelOf(el);
                if (label && texts[texts.length - 1] === label) {
                    texts.pop();
                    said.set(label, -1);
                    // the line that takes its place gets the same number: the places of the one taken out go with it
                    for (let k = order.length - 1; k >= 0; k--)
                        if (order[k] === texts.length)
                            order.splice(k, 1);
                }
                say(label ? `${label} ${one}` : one);
                continue;
            }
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
    // A document that is no page: the answer of a data address (JSON, XML, text, a CSV file) or a file the browser shows
    // by itself (a PDF, an image). The browser says what it is; an SVG document can be an application and is left out.
    // Its first words go with it: a listing has no line for them, and they say which answer it is.
    const docType = String(document.contentType || '').toLowerCase();
    const raw = !docType || /^(text\/html|application\/xhtml\+xml|image\/svg\+xml)$/.test(docType) ? undefined
        : { type: docType.slice(0, 60), ...(/^text\/|json|xml|javascript|yaml/.test(docType) ? (() => { const t = (document.body?.innerText ?? document.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim(); return { text: t.slice(0, 300), chars: t.length }; })() : {}) };
    const page = { forms, fields, required, botCheck, captcha, tables: document.querySelectorAll('table').length, ...(raw ? { raw } : {}) };
    // The large pictures on the screen (<img>, also inside <picture>): at least 150 by 150 CSS pixels, at least half of
    // each side on the screen and inside every parent that cuts its content off (a carousel's frame), for at most 20.
    // Their place is in document coordinates, so a page that scrolled shows the same picture at the same place. What one
    // shows: its alt text and the file name of its source. Read in this evaluation, from the elements walked anyway.
    let pics;
    if (!opts.root) {
        pics = [];
        const W = innerWidth;
        const H = innerHeight;
        for (const el of all) {
            if (el.tagName !== 'IMG' || pics.length >= 20)
                continue;
            const r = el.getBoundingClientRect();
            if (r.width < 150 || r.height < 150 || r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H || !visible(el))
                continue;
            let l = Math.max(0, r.left);
            let t = Math.max(0, r.top);
            let rt = Math.min(W, r.right);
            let b = Math.min(H, r.bottom);
            for (let n = parentOf(el); n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
                const cs = getComputedStyle(n);
                if (cs.overflowX === 'visible' && cs.overflowY === 'visible')
                    continue;
                const o = n.getBoundingClientRect();
                l = Math.max(l, o.left);
                t = Math.max(t, o.top);
                rt = Math.min(rt, o.right);
                b = Math.min(b, o.bottom);
            }
            if (rt - l < r.width / 2 || b - t < r.height / 2)
                continue;
            const img = el;
            const src = String(img.currentSrc || img.src || '');
            let file = '';
            if (!/^(data|blob):/i.test(src)) {
                try {
                    file = decodeURIComponent(src.split(/[?#]/)[0].split('/').pop() || '');
                }
                catch {
                    file = src.split(/[?#]/)[0].split('/').pop() || '';
                }
            }
            pics.push({ alt: clip(img.alt || '', 60), file: clip(file, 60), src: src.slice(0, 300), x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) });
        }
    }
    return { items, truncated, url: location.href, title: document.title, maxRef: w.__fq.n, page, texts, ...(textsCut ? { textsCut } : {}), ...(wholeCut ? { wholeCut } : {}), ...(opts.whole !== undefined ? { wholeLeft } : {}), ...(again.size ? { repeats: [...again] } : {}), ...(again.size && !orderCut ? { order } : {}), ...(onTop ? { onTop } : {}), ...(screen ? { screen } : {}), ...(pics ? { pics } : {}), ...(fate ? { fate } : {}) };
}
// Resolves when the DOM has been quiet for `quietMs`, or after `maxMs`.
/**
 * Resolves when the DOM has not changed for quietMs, or at maxMs. When it never paused, says what is known about who kept
 * changing: how many elements changed and how often, and the steady ones, which changed in every quarter of the wait (a
 * script animation changes the same element on every frame, or a few times a second on a slow CPU). When none was
 * steady, the commonest kind of element among those that changed. Counted while waiting (one map entry per changed
 * node) and described only then. Descriptions come from the page: tag, id and class only.
 *
 * A page with a steady mover never pauses, so the wait would always run to maxMs and prove nothing. So an attribute that
 * changed steadily through a wait that never paused is remembered in the document (see BusyState), and a watcher stays
 * to see what else the page changes by itself. Once a second has passed after that wait with no action, the mover's
 * changes no longer hold up a wait; every other change does, as before. Then the wait ends early only after a change
 * that can be the action's effect: one since the action started (`ago` ms before this call) that is neither a mover's
 * nor something the page was seen to change with no action. Without such a change it runs to maxMs, as before. A mover
 * that stops for a second is forgotten, and a wait in which no known mover changed is the plain one.
 */
export function domSettleInPage(args) {
    return new Promise((resolve) => {
        const w = window;
        let timer;
        let finished = false;
        let changes = 0;
        const t0 = performance.now();
        const seen = new Map();
        const word = (s) => (s || '').replace(/[^\w-]/g, '').slice(0, 24);
        const kindOf = (r) => (r.type === 'attributes' ? word(r.attributeName) : r.type === 'characterData' ? 'text' : 'content');
        const describe = (node) => {
            const el = (node.nodeType === 1 ? node : node.parentElement);
            if (!el)
                return '';
            const cls = word((el.getAttribute('class') || '').trim().split(/\s+/)[0]);
            return el.tagName.toLowerCase() + (el.id ? '#' + word(el.id) : cls ? '.' + cls : '');
        };
        const ownOf = (s, node) => { let o = s.own.get(node); if (!o)
            s.own.set(node, o = new Set()); return o; };
        let st = w.__fqBusy;
        // more changed by itself than is kept track of: nothing is known for sure, so start again as a plain wait
        if (st?.flood)
            st = w.__fqBusy = undefined;
        /** a change that can be the action's effect was seen */
        let proof = false;
        /** a known mover changed during this wait and did not hold it up */
        let apart = false;
        /** movers known by then are left out of this wait (none while it is -1) */
        let okFrom = -1;
        if (st) {
            // the action started then, or a little earlier (the time this call took to arrive is not counted)
            const start = t0 - Math.max(0, args.ago ?? 0);
            // A second with no action was watched since the last wait: the movers known by then went on by themselves, and
            // what the page changes every second by itself is known as well
            if (start - st.end >= 1000)
                st.sure = st.end;
            for (const [node, kinds] of st.idle) {
                for (const [kind, first] of kinds) {
                    if (first < start)
                        ownOf(st, node).add(kind); // changed with no action: never proof of an effect
                    else if (!st.own.get(node)?.has(kind))
                        proof = true;
                }
            }
            st.idle.clear();
            if (proof)
                st.proved = t0;
            else if (st.proved >= start)
                proof = true; // seen in an earlier wait of the same action
            okFrom = st.sure;
        }
        const done = (quiet) => {
            if (finished)
                return;
            finished = true;
            obs.disconnect();
            clearTimeout(timer);
            const end = performance.now();
            const ms = Math.round(end - t0);
            const byCount = (a, b) => b[1].n - a[1].n;
            let res;
            /** the steady elements of this wait and since when they were watched, for args.keep */
            let kept = [];
            let keptSince = t0;
            if (quiet) {
                // it paused apart from the known movers: they are named, so that quiet is not read as still
                const still = [...seen.entries()].filter(([, v]) => v.apart).sort(byCount);
                // how long all of them are known to have gone on: since the wait that first saw the latest of them began
                let since = 0;
                for (const [, v] of still)
                    since = Math.max(since, v.since ?? 0);
                kept = still.map(([node]) => node);
                keptSince = since;
                res = { quiet, ms, ...(still.length ? { movers: still.length, went: Math.round(end - since), top: still.slice(0, 3).map(([node, v]) => ({ el: describe(node), what: [...v.what.keys()].slice(0, 3), n: v.n })) } : {}) };
            }
            else {
                const steady = (v) => [...v.what].filter(([, k]) => k.q === 15);
                const movers = [...seen.entries()].filter(([, v]) => steady(v).length).sort(byCount);
                // nobody steady (many elements that each change now and then): which kind of element most of them are
                let most;
                if (!movers.length) {
                    const groups = new Map();
                    let i = 0;
                    for (const [node, v] of seen) {
                        if (i++ >= 1000)
                            break;
                        const g = { el: describe(node), what: [...v.what.keys()].slice(0, 3), els: 0 };
                        const key = `${g.what.join(' ')} ${g.el}`;
                        const had = groups.get(key) ?? g;
                        had.els++;
                        groups.set(key, had);
                        if (had.els > (most?.els ?? 0))
                            most = had;
                    }
                    if (most && (!most.el || most.els * 2 < Math.min(seen.size, 1000)))
                        most = undefined;
                }
                // a steady attribute is remembered; a second later, with no action meanwhile, waits leave it out
                let canLeave = 0;
                for (const [node, v] of movers) {
                    const kinds = steady(v);
                    if (!kinds.every(([, k]) => k.attr))
                        continue;
                    canLeave++;
                    if (ms < 1000)
                        continue; // a short wait proves nothing
                    if (!st) {
                        st = w.__fqBusy = { movers: new WeakMap(), own: new WeakMap(), idle: new Map(), end, proved: -1, sure: -1, flood: false, obs: new MutationObserver(watch) };
                        st.obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
                    }
                    const known = st.movers.get(node) ?? new Map();
                    for (const [kind] of kinds)
                        if (!known.has(kind))
                            known.set(kind, { from: end, at: end, seen: t0 });
                    st.movers.set(node, known);
                }
                res = { quiet, ms, els: seen.size, changes, movers: movers.length, top: movers.slice(0, 3).map(([node, v]) => ({ el: describe(node), what: steady(v).map(([kind]) => kind).slice(0, 3), n: v.n })), ...(most ? { most } : {}), ...(canLeave ? { apart: canLeave } : {}) };
                if (ms >= 1000)
                    kept = movers.map(([node]) => node); // a short wait proves nothing
            }
            // keep (reduced motion is asked for): the steady elements of the latest wait are remembered, weakly, so that one
            // later look can say what became of them (followStartInPage in motion.ts). A wait with none clears it.
            if (args.keep && typeof w.WeakRef === 'function') {
                w.__fqSteady = kept.length ? { seen: keptSince, end, refs: kept.slice(0, 1000).map((node) => new w.WeakRef(node)) } : undefined;
            }
            if (st) {
                st.end = end;
                st.idle.clear();
            }
            seen.clear(); // the watcher keeps this scope alive: no node is held through it
            resolve(res);
        };
        // Stays in the document between waits, once a steady mover is known: when each mover last changed (one that stopped
        // for a second is a mover no more), and what else changed, which the next wait sorts into before and after its action.
        const watch = (list) => {
            const s = w.__fqBusy;
            if (!s)
                return;
            const now = performance.now();
            for (const r of list) {
                if (r.attributeName === 'data-fq')
                    continue; // the ref a snapshot stamps on an element is not a change of the page
                const kind = kindOf(r);
                const known = r.type === 'attributes' ? s.movers.get(r.target) : undefined;
                const m = known?.get(kind);
                if (m) {
                    if (now - m.at <= 1000) {
                        m.at = now;
                        continue;
                    }
                    known.delete(kind);
                    ownOf(s, r.target).add(kind); // it starts again by itself: a change like any other, and no effect
                }
                let k = s.idle.get(r.target);
                if (!k) {
                    if (s.idle.size >= 300) {
                        s.flood = true;
                        s.obs.disconnect();
                        return;
                    }
                    s.idle.set(r.target, k = new Map());
                }
                if (!k.has(kind))
                    k.set(kind, now);
            }
        };
        // ends the wait quietMs after the last change that holds it up; while known movers go on, only after proof
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (proof || !apart)
            done(true); }, args.quietMs); };
        const obs = new MutationObserver((list) => {
            // which quarter of the wait this is: a steady element changes in all four
            const q = 1 << Math.min(3, Math.floor(((performance.now() - t0) * 4) / args.maxMs));
            let hold = false;
            for (const r of list) {
                const attr = r.type === 'attributes';
                const kind = kindOf(r);
                const e = seen.get(r.target) ?? { n: 0, what: new Map() };
                const k = e.what.get(kind) ?? { q: 0, attr };
                e.n++;
                k.q |= q;
                if (!attr)
                    k.attr = false;
                e.what.set(kind, k);
                seen.set(r.target, e);
                const m = attr && st ? st.movers.get(r.target)?.get(kind) : undefined;
                if (m && m.from <= okFrom) {
                    e.apart = apart = true;
                    e.since = Math.max(e.since ?? 0, m.seen);
                    continue;
                }
                hold = true;
                if (st && !proof && !m && !st.own.get(r.target)?.has(kind)) {
                    proof = true;
                    st.proved = performance.now();
                }
            }
            changes += list.length;
            if (hold)
                arm();
        });
        obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        arm();
        setTimeout(() => done(false), args.maxMs);
    });
}
/**
 * Visible text as a person reads it, including open shadow roots in the order they are drawn (the flat tree: a host's
 * shadow root, and what its slots show), which innerText does not give. Pieces of one line (inline elements, text nodes
 * side by side, as frameworks render "$" and "12.50") join with exactly the white space the page has between them;
 * a boundary between blocks, a <br>, table cells, list items, flex and grid items is a space. Visible text only (the
 * element's checkVisibility with opacity); no script, style or template, no value of an input or textarea. Any run of
 * white space is one space.
 * Cheap: an element's display is read only where two pieces of text meet with no white space between them (most
 * boundaries have some), and visibility once per element that holds text.
 * Without an argument: the whole page. With elements (evaluateAll): the text of each.
 * `lines` (for a pattern with ^ or $): every boundary between blocks is a line break instead, so the text comes as the
 * lines a person reads; then an element's display is read at every boundary, which costs more.
 */
export function deepTextInPage(first, second) {
    const els = Array.isArray(first) ? first : undefined;
    const lines = !!(els ? second : first)?.lines;
    const read = (start) => {
        let out = '';
        /** elements entered or left since the last text: a boundary between two pieces if one of them is not inline */
        const pend = [];
        let lastEl = null;
        let lastShown = false;
        const shown = (el) => {
            if (el !== lastEl) {
                const e = el;
                lastEl = el;
                lastShown = !e?.checkVisibility || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
            }
            return lastShown;
        };
        const block = (el) => {
            if (el.tagName === 'BR')
                return true;
            const d = getComputedStyle(el).display;
            return !(d.startsWith('inline') || d.startsWith('ruby') || d === 'contents' || d === 'none');
        };
        const add = (t) => {
            if (lines) {
                // a text node of white space only is no line of its own and ends none: the boundary waits for the next text.
                // The cells of a table row are one line (a space between them); any other block starts a new line (\u0001).
                if (/\S/.test(t)) {
                    let k = pend.length > 32 ? 2 : 0;
                    for (let i = 0; i < pend.length && k < 2; i++) {
                        const el = pend[i];
                        const d = el.tagName === 'BR' ? 'block' : getComputedStyle(el).display;
                        if (d.startsWith('inline') || d.startsWith('ruby') || d === 'contents' || d === 'none')
                            continue;
                        k = Math.max(k, d === 'table-cell' ? 1 : 2);
                    }
                    if (out && k === 2)
                        out += '\u0001';
                    else if (out && k === 1 && !/\s$/.test(out) && !/^\s/.test(t))
                        out += ' ';
                    pend.length = 0;
                }
                out += t;
                return;
            }
            if (out && pend.length && !/\s$/.test(out) && !/^\s/.test(t) && (pend.length > 32 || pend.some(block)))
                out += ' ';
            pend.length = 0;
            out += t;
        };
        const walk = (node) => {
            const el = node.nodeType === 1 ? node : null;
            // the flat tree: a host's shadow root in place of its children; a slot's assigned nodes, or its own content
            const sr = el?.shadowRoot;
            const assigned = !sr && el?.tagName === 'SLOT' ? el.assignedNodes() : undefined;
            const kids = sr ? sr.childNodes : assigned?.length ? assigned : node.childNodes;
            for (let i = 0; i < kids.length; i++) {
                const child = kids[i];
                if (child.nodeType === 3) {
                    const t = child.textContent || '';
                    if (t && shown(child.parentElement ?? (child.parentNode?.host ?? null)))
                        add(t);
                }
                else if (child.nodeType === 1) {
                    const c = child;
                    const tag = c.tagName;
                    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE')
                        continue;
                    if (pend.length <= 32)
                        pend.push(c);
                    if (tag === 'INPUT' || tag === 'TEXTAREA')
                        continue;
                    walk(c);
                    if (pend.length <= 32)
                        pend.push(c);
                }
            }
        };
        walk(start);
        out = out.replace(/\s+/g, ' ');
        return (lines ? out.replace(/ ?(?:\u0001 ?)+/g, '\n') : out).trim();
    };
    if (els)
        return els.map((e) => read(e));
    return read(document.body || document.documentElement);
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
