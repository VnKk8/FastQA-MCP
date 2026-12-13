/**
 * Data leads: defects a page shows in its own data, found by reading it, without a test of their own. A person who
 * checks a list sees that "-2,30" stands before "-6,80" in a list sorted by amount, that a total row does not add up,
 * that "01/14/2027" can only be month/day on a French page, that one table drops the cents every other amount has, or
 * that a counter says 2 above a list of 3. fastqa reads the tables of the pages an agent goes through and says such
 * things once, with the values that show them. Leads, never verdicts: a total may be meant to leave rows out; the
 * agent checks the rule.
 *
 * tablesInPage runs in the page (one evaluation, only where fastqa reads a page anyway: a read step, a script's
 * actions, an act's final page that holds a table). The rest is plain functions over what it returned.
 */
const MAX_TABLES = 12;
const MAX_ROWS = 80;
const MAX_COLS = 14;
const CELL = 120;
/** In the page: the visible tables (header, rows of cell texts, title) and a counter labelled like a table's title;
 * with `text`, the main content's lines as well (for typedLeads). Self-contained: it runs in the page. */
export function tablesInPage(o) {
    const vis = (e) => (e.checkVisibility?.() ?? e.offsetParent !== null);
    const txt = (e) => (e?.innerText ?? e?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const out = [];
    for (const t of Array.from(document.querySelectorAll('table')).slice(0, 40)) {
        if (out.length >= 12 || !vis(t))
            continue;
        const trs = Array.from(t.querySelectorAll('tr')).filter((r) => r.closest('table') === t && vis(r));
        if (trs.length < 2)
            continue;
        const headRow = trs.find((r) => r.querySelector('th') && !r.querySelector('td')) ?? (t.tHead?.rows[0] ?? null);
        const headers = headRow ? Array.from(headRow.children).slice(0, 14).map((c) => txt(c)) : [];
        const rows = trs.filter((r) => r !== headRow && r.parentElement?.tagName !== 'THEAD').slice(0, 80).map((r) => Array.from(r.children).slice(0, 14).map((c) => txt(c)));
        // its caption, and the nearest heading before it in document order (a counter may repeat either)
        let heading = '';
        for (const h of Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')))
            if (h.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
                heading = txt(h);
        const title = txt(t.caption) || heading;
        let counter;
        for (const label of Array.from(new Set([txt(t.caption), heading]))) {
            if (counter || !label || label.length < 3 || label.length > 60)
                continue;
            // a short element whose own words are the label, not a heading, whose box holds the label and one number
            for (const el of Array.from(document.querySelectorAll('body *')).slice(0, 4000)) {
                if (/^H[1-6]$/.test(el.tagName) || el.closest('table') || el.children.length > 2 || !vis(el))
                    continue;
                if (txt(el).toLowerCase() !== label.toLowerCase())
                    continue;
                const box = el.parentElement;
                if (!box)
                    continue;
                const all = txt(box);
                const rest = all.slice(label.length).trim();
                if (all.toLowerCase().startsWith(label.toLowerCase()) && /^\d{1,5}$/.test(rest)) {
                    counter = { label, value: Number(rest) };
                    break;
                }
            }
        }
        out.push({ title, headers, rows, ...(counter ? { counter } : {}) });
    }
    const lang = (document.documentElement.lang || '').toLowerCase();
    if (!o?.text)
        return { lang, tables: out };
    const root = document.querySelector('main') ?? document.body;
    const lines = (root?.innerText ?? '').split('\n').map((l) => l.replace(/\t+/g, ' | ').trim()).filter(Boolean).slice(0, 600);
    return { lang, tables: out, lines };
}
/** The number a cell holds and nothing else: "-2,30 €", "1 234,56", "12.50 EUR", "40 %". Undefined for anything else
 * or for a number that reads two ways ("1.000"). */
export function cellNumber(s) {
    const t = s.replace(/[−‒–]/g, '-').replace(/[\s  ]/g, '').replace(/(€|\$|£|¥|%|EUR|USD|GBP|CHF|Kč|zł|lei|лв\.?|kr|Ft|din)$/i, '').replace(/^(€|\$|£)/, '');
    const m = /^([-+]?)(\d+(?:[.,']\d+)*)$/.exec(t);
    if (!m)
        return undefined;
    const sign = m[1] === '-' ? -1 : 1;
    const body = m[2].replace(/'/g, '');
    const groups = body.split(/[.,]/);
    const seps = body.replace(/\d/g, '');
    if (!seps)
        return sign * Number(body);
    const one = (x) => [...x].every((c) => c === x[0]);
    const threes = (g) => g[0].length <= 3 && g.slice(1).every((x) => x.length === 3);
    const ways = new Set();
    const before = seps.slice(0, -1);
    if (!before || (one(before) && before[0] !== seps[seps.length - 1] && threes(groups.slice(0, -1))))
        ways.add(sign * Number(`${groups.slice(0, -1).join('')}.${groups[groups.length - 1]}`));
    if (one(seps) && threes(groups))
        ways.add(sign * Number(groups.join('')));
    return ways.size === 1 ? [...ways][0] : undefined;
}
const usOrder = (lang) => /^en-(us|ph)$|^en$/.test(lang);
/** A date a cell holds and nothing else, as a sortable number (yyyymmdd); `impossible` when it cannot be a date in the
 * page's order (a month past 12). */
export function cellDate(s, lang) {
    const t = s.trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (m)
        return { v: +m[1] * 10000 + +m[2] * 100 + +m[3] };
    // 13.05.2026, 13/05/2026, 13-05-2026, and "13. 5. 2026" (a space after the dot, as Central European pages write it)
    m = /^(\d{1,2})([./-]) ?(\d{1,2})\2 ?(\d{4})\.?$/.exec(t);
    if (!m)
        return undefined;
    const a = +m[1];
    const b = +m[3];
    const y = +m[4];
    const [d, mo] = m[2] === '/' && usOrder(lang) ? [b, a] : [a, b];
    if (mo < 1 || mo > 12 || d < 1 || d > 31)
        return { v: 0, impossible: true };
    return { v: y * 10000 + mo * 100 + d };
}
// "total" in the languages of the pages fastqa reads (a word that starts the row's first cell)
const TOTAL = /^(total|totals|totaux|total général|gesamt|insgesamt|summe|gesamtsumme|somme|totale|totaal|suma|sum|summa|celkem|celkom|spolu|ukupno|skupaj|összesen|razem|итого|всего|общо|toplam|kokku|yhteensä|i alt|totalt|kopā|kopsumma|iš viso|jumlah|tổng|합계|合計|总计|合计)(?![\p{L}])/iu;
const q = JSON.stringify;
const monotone = (xs, cmp) => xs.every((x, i) => i === 0 || cmp(xs[i - 1], x) <= 0) || xs.every((x, i) => i === 0 || cmp(xs[i - 1], x) >= 0);
const textCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The leads a page's tables show; each keyed by its table and column, so that the same list on many pages is one lead. */
export function leadsOf(p) {
    const out = [];
    const money = [];
    for (const t of p.tables) {
        const name = (i) => t.headers[i] || `column ${i + 1}`;
        const width = Math.max(0, ...t.rows.map((r) => r.length));
        const dataRows = t.rows.filter((r) => r.length >= 2 && !TOTAL.test(r[0] ?? ''));
        for (let c = 0; c < width; c++) {
            const cells = dataRows.map((r) => r[c] ?? '').filter((x) => x !== '');
            // 1. a column in text order that is not in number or date order: sorted as text
            if (cells.length >= 5 && cells.length === dataRows.length) {
                const nums = cells.map(cellNumber);
                const dates = cells.map((x) => cellDate(x, p.lang));
                const vals = nums.every((x) => x !== undefined) ? nums : dates.every((x) => x && !x.impossible) ? dates.map((x) => x.v) : undefined;
                if (vals && new Set(cells).size >= 4 && monotone(cells, textCmp) && !monotone(vals, (a, b) => a - b)) {
                    const up = cells.every((x, i) => i === 0 || textCmp(cells[i - 1], x) <= 0);
                    let k = 1;
                    while (k < vals.length && (up ? vals[k - 1] <= vals[k] : vals[k - 1] >= vals[k]))
                        k++;
                    out.push({ key: `order|${t.title}|${name(c)}`, text: `${t.title ? `${q(t.title)}, ` : ''}column ${q(name(c))} is in text order, not in ${nums.every((x) => x !== undefined) ? 'number' : 'date'} order: ${q(cells[k - 1])} stands before ${q(cells[k])} (${cells.length} rows)` });
                }
            }
            // 3. a date that can only be read in the other order than the page's own
            for (const x of cells) {
                const d = cellDate(x, p.lang);
                if (d?.impossible) {
                    out.push({ key: `dateorder|${t.title}|${name(c)}`, text: `${t.title ? `${q(t.title)}, ` : ''}column ${q(name(c))}: ${q(x)} is not a date in this page's ${usOrder(p.lang) && /\//.test(x) ? 'month/day' : 'day/month'} order${p.lang ? ` (lang ${p.lang})` : ''}: day and month swapped?` });
                    break;
                }
            }
            // amounts of named columns only: a label/value table mixes kinds of values (an income beside a balance)
            if (t.headers[c])
                for (const x of cells)
                    if (/(€|\$|£|EUR|USD|GBP|CHF|Kč|zł|lei|лв|kr)/.test(x) && cellNumber(x) !== undefined)
                        money.push({ cell: x, cents: /\d[.,]\d{2}(?!\d)/.test(x), where: `${t.title ? `${q(t.title)} ` : ''}column ${q(name(c))}` });
        }
        // 2. a total row that is not the sum of the rows above it
        let from = 0;
        t.rows.forEach((r, i) => {
            if (r.length === 1) {
                from = i + 1;
                return;
            } // a group's heading row starts a new group
            if (!TOTAL.test(r[0] ?? ''))
                return;
            const above = t.rows.slice(from, i).filter((x) => x.length >= 2 && !TOTAL.test(x[0] ?? ''));
            from = i + 1;
            if (above.length < 2)
                return;
            for (let c = 1; c < r.length; c++) {
                const total = cellNumber(r[c] ?? '');
                const parts = above.map((x) => cellNumber(x[c] ?? ''));
                if (total === undefined || parts.some((x) => x === undefined))
                    continue;
                const sum = parts.reduce((a, b) => a + b, 0);
                if (Math.abs(sum - total) > 0.005 + 1e-9 * Math.abs(total)) {
                    out.push({ key: `total|${t.title}|${r[0]}|${name(c)}`, text: `${t.title ? `${q(t.title)}, ` : ''}row ${q(r[0])}, column ${q(name(c))}: ${q(r[c])}, but the ${above.length} rows above it add up to ${Math.round(sum * 100) / 100}` });
                    break;
                }
            }
        });
        // 5. a figure labelled like the list's title that is not the number of its rows
        if (t.counter && dataRows.length !== t.counter.value && t.rows.every((r) => r.length >= 2)) {
            out.push({ key: `counter|${t.title}`, text: `the figure ${q(`${t.counter.label} ${t.counter.value}`)} does not match its list ${q(t.title)}, which has ${dataRows.length} row${dataRows.length === 1 ? '' : 's'}` });
        }
    }
    // 4. amounts that drop the cents where the page's other amounts have them
    const cents = money.filter((x) => x.cents);
    const plain = money.filter((x) => !x.cents);
    if (cents.length >= 3 && plain.length >= 1 && plain.length <= cents.length / 2) {
        out.push({ key: `cents|${plain[0].where}`, text: `${plain[0].where}: ${q(plain[0].cell)} has no cents, while ${cents.length} other amounts on this page have them (${q(cents[0].cell)})` });
    }
    return out;
}
/** The leads of a page not said before in the session (each once), at most `max`. */
export function newLeads(p, said, max = 6) {
    if (!p?.tables.length)
        return [];
    const out = [];
    for (const l of leadsOf(p)) {
        if (said.has(l.key) || out.length >= max)
            continue;
        said.add(l.key);
        out.push(l.text);
    }
    return out;
}
/**
 * A value the agent typed that a page shows changed the way a careless save changes it: cut short, its letters
 * garbled (UTF-8 read as Latin-1), replaced by "?" or stripped of accents, its quotes and ampersands shown as HTML
 * entities, or a zero slipped into its decimals ("12,5" shown as "12,05"). Only when the value as typed is not on the
 * page as well. Text pieces are what fastqa already holds (an act's page text, a read's lines, a script's page).
 */
export function typedLeads(pieces, typed, said, max = 4) {
    const out = [];
    const page = pieces.join('\n');
    for (const v of typed) {
        if (out.length >= max || v.length < 4 || page.includes(v))
            continue;
        const say = (kind, shown, how) => {
            const key = `typed|${kind}|${v}`;
            if (said.has(key))
                return true;
            said.add(key);
            out.push(`you entered ${q(v.length > 80 ? v.slice(0, 79) + '…' : v)}; this page shows ${q(shown.length > 80 ? shown.slice(0, 79) + '…' : shown)} (${how})`);
            return true;
        };
        // a zero slipped into the decimals: "12,5" shown as "12,05"
        const dec = /^(\d+)([.,])(\d)$/.exec(v);
        if (dec && page.includes(`${dec[1]}${dec[2]}0${dec[3]}`) && !page.includes(`${dec[1]}${dec[2]}${dec[3]}0`)) {
            say('decimal', `${dec[1]}${dec[2]}0${dec[3]}`, 'a zero in the decimals');
            continue;
        }
        if (/^[\d\s.,:/-]+$/.test(v))
            continue; // other numbers and dates are written in many ways: no lead from them
        // HTML entities shown as text
        if (/['"&<>]/.test(v)) {
            // each special character escaped on its own, in its usual spellings, and all of them escaped together
            const ENT = { "'": ['&#39;', '&#039;', '&apos;', '&#x27;'], '"': ['&quot;', '&#34;', '&#034;'], '&': ['&amp;'], '<': ['&lt;'], '>': ['&gt;'] };
            const forms = [v.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')];
            for (const [c, es] of Object.entries(ENT))
                if (v.includes(c))
                    for (const e of es)
                        forms.push(v.split(c).join(e));
            const hit = forms.find((x) => x !== v && page.includes(x));
            if (hit) {
                say('entity', hit, 'its characters shown as HTML entities');
                continue;
            }
        }
        // letters changed on the way: UTF-8 read as Latin-1, replaced by "?" or "�", or stripped of their accents
        if (/[^\x00-\x7f]/.test(v)) {
            const forms = [
                [Buffer.from(v, 'utf8').toString('latin1'), 'its letters garbled (UTF-8 read as Latin-1)'],
                [v.replace(/[^\x00-\x7f]/g, '?'), 'its letters replaced by "?"'],
                [v.replace(/[^\x00-\x7f]/g, '�'), 'its letters replaced by "�"'],
                [v.normalize('NFD').replace(/\p{M}/gu, ''), 'its accents stripped'],
            ];
            const hit = forms.find(([x]) => x !== v && x.length >= 4 && page.includes(x));
            if (hit) {
                say('letters', hit[0], hit[1]);
                continue;
            }
        }
        // cut short: a long value of which only a beginning stands on the page, ending where the text ends
        if (v.length >= 16) {
            for (let n = v.length - 1; n >= Math.max(12, Math.ceil(v.length * 0.5)); n--) {
                const head = v.slice(0, n);
                const at = page.indexOf(head);
                if (at < 0)
                    continue;
                const next = page[at + n] ?? '\n';
                if (/[\n\t|]/.test(next) || (next === ' ' && /^ *(\n|\||$)/.test(page.slice(at + n, at + n + 3)))) {
                    say('cut', head, `cut after ${n} of its ${v.length} characters`);
                }
                break;
            }
        }
    }
    return out;
}
const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const words = (s) => norm(s).replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const YES = /^(oui|ja|yes|si|sí|sim|tak|da|ano|áno|igen|kyllä|jā|taip|jah|evet|ya|ja\.|✓|✔|x|true|1)$/i;
const NO = /^(non|nein|no|ne|nie|nem|ei|nē|не|ні|hayır|tidak|false|0|–|-|—)$/i;
const EMPTY = /^[\s–—-]*$/;
/** A column heading and a field label name the same thing: equal, or one starts the other at a word ("PAI" and "PAI avec panier repas"). */
export function sameLabel(a, b) {
    const x = words(a);
    const y = words(b);
    if (x.length < 2 || y.length < 2)
        return false;
    return x === y || (x.length >= 3 && y.startsWith(x + ' ')) || (y.length >= 3 && x.startsWith(y + ' '));
}
/** Whether a cell shows the value saved: true, false, or undefined when it cannot be told. */
function shows(cell, e, lang) {
    const c = norm(cell);
    if (e.kind === 'box')
        return YES.test(c) ? e.value === 'true' : NO.test(c) ? e.value === 'false' : undefined;
    const v = norm(e.value);
    if (!v)
        return undefined;
    if (EMPTY.test(c))
        return false;
    if (c.includes(v) || (e.kind === 'choice' && v.includes(c)))
        return true;
    // an option's text and how a record shows it often differ ("Mimi – Katze, Claudia Neumann (T-211)" shown "Mimi (Katze)"): only short ones are compared
    if (e.kind === 'choice' && (v.length > 25 || c.length > 25))
        return undefined;
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    const dv = iso ? +iso[1] * 10000 + +iso[2] * 100 + +iso[3] : cellDate(e.value, lang)?.v;
    const dc = cellDate(cell, lang)?.v;
    if (dv && dc)
        return dv === dc;
    const nv = cellNumber(e.value);
    const nc = cellNumber(cell);
    if (nv !== undefined && nc !== undefined)
        return Math.abs(nv - nc) < 0.005;
    if (dv || nv !== undefined)
        return undefined; // a date or a number against a text: not judged
    return e.kind === 'choice' || e.kind === 'text' ? false : undefined;
}
/**
 * Saved but not shown: a record's row (found by another value the agent entered with it: a name, a chosen kind) in a
 * table whose column is labelled like a field the agent filled, chose or ticked, and no row of that record shows the
 * value saved — the save said it worked and kept the old value, or dropped it. Only after the site accepted the write
 * (see exec.ts), and only when some row of the record can be compared at all.
 */
export function echoLeads(p, entries, said, max = 4) {
    const out = [];
    // the record is known by a value the agent typed for it (a name), never by a choice ("Dog" is a kind, not a record),
    // a number or a date: the lead says the record saved is shown and one of the values saved with it is not
    const anchors = entries.filter((e) => e.kind === 'text' && e.value.trim().length >= 3 && !/^[\d\s.,:/-]+$/.test(e.value));
    for (const t of p.tables) {
        const width = Math.max(0, ...t.rows.map((r) => r.length));
        const keyValue = t.rows.length >= 2 && t.rows.every((r) => r.length === 2) && !t.headers.filter(Boolean).length;
        for (const e of entries) {
            if (out.length >= max)
                break;
            const key = `echo|${e.label}|${e.value}`;
            if (said.has(key))
                continue;
            if (keyValue) {
                // a record shown as label/value rows: another entered value stands in it, and the field's row is there
                const row = t.rows.find((r) => sameLabel(r[0] ?? '', e.label));
                if (!row)
                    continue;
                const own = anchors.some((a) => a !== e && (norm(t.title).includes(norm(a.value)) || t.rows.some((r) => r !== row && norm(r[1] ?? '') === norm(a.value))));
                if (!own || shows(row[1] ?? '', e, p.lang) !== false)
                    continue;
                said.add(key);
                out.push(`you saved ${q(e.value)} in ${q(e.label)}; ${t.title ? `${q(t.title)} ` : 'this record '}shows ${q(`${row[0]} ${row[1] || '(nothing)'}`)}`);
                continue;
            }
            const c = t.headers.findIndex((h) => h && sameLabel(h, e.label));
            if (c < 0 || width < 2)
                continue;
            const rows = t.rows.filter((r) => anchors.some((a) => a !== e && r.some((cell, i) => i !== c && norm(cell).includes(norm(a.value)))));
            if (!rows.length)
                continue;
            const judged = rows.map((r) => shows(r[c] ?? '', e, p.lang));
            if (judged.some((x) => x === true) || !judged.some((x) => x === false))
                continue;
            const r = rows[judged.indexOf(false)];
            const anchor = anchors.find((a) => a !== e && r.some((cell, i) => i !== c && norm(cell).includes(norm(a.value))));
            said.add(key);
            out.push(`you saved ${q(e.value)} in ${q(e.label)}; ${t.title ? `${q(t.title)}: ` : ''}the row of ${q(anchor.value)} shows ${q(`${t.headers[c]} ${r[c] || '(nothing)'}`)}${rows.length > 1 ? ` (${rows.length} rows of it, none with the value)` : ''}`);
        }
    }
    return out;
}
/**
 * The new leads of the page open now: its tables' (only when it may hold one); the values the agent typed that it
 * shows changed (typedLeads); the values the agent saved that its record does not show (echoLeads). One evaluation
 * (tablesInPage, with the page's text lines when asked), none when there is nothing to look for.
 */
export async function pageLeads(page, said, hasTable, o = {}) {
    const text = !!o.typed?.size;
    if (!page || (hasTable === false && !text))
        return [];
    const t = await page.evaluate(tablesInPage, { text }).catch(() => undefined);
    if (!t)
        return [];
    return [...newLeads(t, said), ...(o.entries?.length ? echoLeads(t, o.entries, said) : []), ...(text && t.lines ? typedLeads(t.lines, o.typed, said) : [])];
}
