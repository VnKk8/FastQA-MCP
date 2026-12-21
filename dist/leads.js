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
import { sameValue } from './kept.js';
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
        // a cell that spans columns stands in each of them (an amount in a footer row lines up with the amounts above it); a
        // row of one cell stays one cell (a group's heading)
        const cellsOf = (r) => {
            const cs = Array.from(r.children);
            if (cs.length < 2)
                return cs.map((c) => txt(c));
            const row = [];
            for (const c of cs) {
                row.push(txt(c));
                for (let k = 1; k < Math.min(Number(c.getAttribute('colspan')) || 1, 14); k++)
                    row.push('');
            }
            return row.slice(0, 14);
        };
        const headers = headRow ? cellsOf(headRow) : [];
        const body = trs.filter((r) => r !== headRow && r.parentElement?.tagName !== 'THEAD');
        const rows = body.slice(0, 80).map(cellsOf);
        // what of the table was read (FQA-202): rows past the 80 read, rows the page hides, a pager beside it, a sorted header
        const cut = Math.max(0, body.length - 80);
        const hidden = Array.from(t.querySelectorAll('tr')).filter((r) => r.closest('table') === t && !vis(r)).length;
        let paged = false;
        // the page's range ("1–25 of 124", "Page 2 of 5") beside the table, above or below it: what stands before and after
        // it in its box and the two around that, up to another table; in its caption or its foot too
        const near = (at) => {
            let s = '';
            for (const dir of ['previousSibling', 'nextSibling']) {
                let read = 0;
                for (let n = at[dir]; n && read < 2000; n = n[dir]) {
                    // another list ends the search; a table of a line or two is a pager or a foot
                    if (n.nodeType === 1 && [n, ...Array.from(n.querySelectorAll('table'))].some((x) => x.tagName === 'TABLE' && x.rows.length > 2))
                        break;
                    const x = (n.nodeType === 1 ? (/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName) ? '' : n.innerText) : n.nodeType === 3 ? n.textContent : '') ?? '';
                    s += ' ' + (dir === 'nextSibling' ? x.slice(0, 2000) : x.slice(-2000));
                    read += x.length;
                }
                s += ' · ';
            }
            return s.replace(/\s+/g, ' ');
        };
        const range = /\b\d+\s*[-–]\s*\d+\s+(of|von|de|sur|из|od|z|di|van|av|af)\s+\d+\b|\b(page|seite|página|pagina|strana|strona)\s+\d+\s+(of|von|de|sur|z|di|van|od)\s+\d+\b/i;
        // its own parts that hold no row of the list: caption, head, foot, and a row of one cell
        const parts = [t.caption, t.tHead, headRow, t.tFoot, ...trs.filter((r) => r.children.length === 1).slice(0, 10)];
        if (parts.some((x) => x && range.test(x.innerText.slice(0, 2000).replace(/\s+/g, ' '))))
            paged = true;
        let inBox = t;
        for (let box = t.parentElement, up = 0; box && up < 3 && !paged; inBox = box, box = box.parentElement, up++) {
            if (box.querySelector('nav[aria-label*="agin" i], [class*="paginat" i], [class*="pager" i], a[rel="next"], [aria-label*="next page" i]'))
                paged = true;
            else if (range.test(near(inBox)))
                paged = true;
        }
        const sortedBy = headRow ? Array.from(headRow.children).find((c) => /^(ascending|descending)$/.test(c.getAttribute('aria-sort') || ''))?.textContent?.replace(/\s+/g, ' ').trim() : undefined;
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
        out.push({ title, headers, rows, ...(counter ? { counter } : {}), ...(cut ? { cut } : {}), ...(hidden ? { hidden } : {}), ...(paged ? { paged } : {}), ...(sortedBy ? { sortedBy } : {}) });
    }
    const lang = (document.documentElement.lang || '').toLowerCase();
    // what the page says it is sorted by: a sort parameter in its address, or the option chosen in a sort list
    const sortWords = /sort|order|tri|orden|sortierung|reihenfolge|razvrst|seřa|zorad|sortuj|rendez/i;
    const sorts = [];
    if (Array.from(new URLSearchParams(location.search).keys()).some((k) => sortWords.test(k)))
        sorts.push(location.search.slice(0, 200));
    for (const sel of Array.from(document.querySelectorAll('select')).slice(0, 20)) {
        const named = `${sel.name} ${sel.id} ${sel.labels?.[0]?.innerText ?? ''} ${sel.getAttribute('aria-label') ?? ''}`;
        const opt = sel.selectedOptions?.[0];
        if (sortWords.test(named) && opt && sel.selectedIndex > 0)
            sorts.push(opt.text.slice(0, 80));
    }
    const sortHint = sorts.length ? sorts.join(' · ') : undefined;
    if (!o?.text)
        return { lang, tables: out, ...(sortHint ? { sortHint } : {}) };
    const root = document.querySelector('main') ?? document.body;
    const lines = (root?.innerText ?? '').split('\n').map((l) => l.replace(/\t+/g, ' | ').trim()).filter(Boolean).slice(0, 600);
    return { lang, tables: out, lines, ...(sortHint ? { sortHint } : {}) };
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
/** Pages whose language names its region as month/day; "en" alone, or no language, says neither (FQA-202). */
const usOrder = (lang) => /^en-(us|ph)$/.test(lang);
const regionless = (lang) => !lang || /^en$/.test(lang);
/** A date a cell holds and nothing else, as a sortable number (yyyymmdd); `impossible` when it cannot be a date in the
 * page's order (a month past 12). `order` overrides the order the language gives (a page that says only "en"). */
export function cellDate(s, lang, order) {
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
    const md = m[2] === '/' && (order ? order === 'md' : usOrder(lang));
    const [d, mo] = md ? [b, a] : [a, b];
    if (mo < 1 || mo > 12 || d < 1 || d > 31)
        return { v: 0, impossible: true };
    return { v: y * 10000 + mo * 100 + d };
}
/**
 * The order of day and month of a page that does not say it (lang "en" alone, or none), from its own dates with "/": a
 * first number over 12 is a day (day/month), a second one over 12 is a day (month/day). Both on one page: 'mixed'.
 */
function dateOrderOf(p) {
    let dm = '';
    let md = '';
    for (const t of p.tables)
        for (const r of t.rows)
            for (const x of r) {
                const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(x.trim());
                if (!m)
                    continue;
                if (+m[1] > 12 && +m[2] <= 12)
                    dm ||= x.trim();
                if (+m[2] > 12 && +m[1] <= 12)
                    md ||= x.trim();
            }
    return { order: dm && md ? 'mixed' : dm ? 'dm' : md ? 'md' : undefined, dm, md };
}
// "total" in the languages of the pages fastqa reads (a word that starts the row's first cell)
const TOTAL = /^(total|totals|totaux|total général|gesamt|insgesamt|summe|gesamtsumme|somme|totale|totaal|suma|sum|summa|celkem|celkom|spolu|ukupno|skupaj|összesen|razem|итого|всего|общо|toplam|kokku|yhteensä|i alt|totalt|kopā|kopsumma|iš viso|jumlah|tổng|합계|合計|总计|合计)(?![\p{L}])/iu;
/** a subtotal: the total of the rows above it, and the first part of the total below it (an invoice: subtotal, tax, total) */
const SUBTOTAL = /^(sub-?total|subtotals|zwischensumme|sous-total|subtotale|subtotaal|mezisoučet|medzisúčet|međuzbroj|vmesna vsota|részösszeg|suma częściowa|промежуточный итог|междинна сума|ara toplam)(?![\p{L}])/iu;
/** a row that sums nothing: an average or a median (never a part of a total, never a data row) */
const AGGREGATE = /^(average|avg|mean|median|ø|durchschnitt|mittelwert|moyenne|media|promedio|média|gemiddelde|průměr|priemer|prosjek|povprečje|átlag|średnia|среднее|средно|ortalama|keskiarvo|genomsnitt|gennemsnit|vidējais|vidurkis|rata-rata)(?![\p{L}])/iu;
const special = (r) => TOTAL.test(r[0] ?? '') || SUBTOTAL.test(r[0] ?? '') || AGGREGATE.test(r[0] ?? '');
/** the currency a cell names, if any */
const currencyOf = (s) => /(€|\$|£|¥|EUR|USD|GBP|CHF|JPY|Kč|zł|lei|лв|kr)/.exec(s)?.[1];
const decimalsOf = (s) => /[.,](\d+)\s*(%|[^\d]*)$/.exec(s.trim())?.[1].length ?? 0;
const q = JSON.stringify;
const monotone = (xs, cmp) => xs.every((x, i) => i === 0 || cmp(xs[i - 1], x) <= 0) || xs.every((x, i) => i === 0 || cmp(xs[i - 1], x) >= 0);
const textCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * The leads a page's tables show. Each is keyed by its table and column, and by the values that show it where those can
 * change (a counter, a total): the same evidence on many pages is one lead, different evidence is said again. What the
 * page's layout explains is no lead (FQA-202): a counter of all rows above one page of them, a table longer than what is
 * read or with hidden rows, a subtotal, an average, rounded parts, amounts in two currencies, a page that does not say
 * its order of day and month, a short list in text order where nothing says it was sorted.
 */
export function leadsOf(p) {
    const out = [];
    const money = [];
    const dates = regionless(p.lang) ? dateOrderOf(p) : {};
    if (dates.order === 'mixed')
        out.push({ key: 'dateorder|mixed', text: `this page writes dates in two orders: ${q(dates.dm)} (day/month) and ${q(dates.md)} (month/day)${p.lang ? ` (lang ${p.lang})` : ''}` });
    const pageOrder = dates.order === 'dm' || dates.order === 'md' ? dates.order : undefined;
    for (const t of p.tables) {
        const name = (i) => t.headers[i] || `column ${i + 1}`;
        const width = Math.max(0, ...t.rows.map((r) => r.length));
        const dataRows = t.rows.filter((r) => r.length >= 2 && !special(r));
        const scope = t.cut ? `the first ${t.rows.length} of ${t.rows.length + t.cut} rows` : '';
        // the list says it is sorted (its address, a chosen sort option, a header marked sorted): only then does a short
        // list in text order count, since a short one can be in text order by chance
        const intent = !!(t.sortedBy || p.sortHint);
        for (let c = 0; c < width; c++) {
            const cells = dataRows.map((r) => r[c] ?? '').filter((x) => x !== '');
            // 1. a column in text order that is not in number or date order: sorted as text
            if (cells.length >= (intent ? 5 : 8) && cells.length === dataRows.length) {
                const nums = cells.map(cellNumber);
                const ds = cells.map((x) => cellDate(x, p.lang, pageOrder));
                const vals = nums.every((x) => x !== undefined) ? nums : ds.every((x) => x && !x.impossible) ? ds.map((x) => x.v) : undefined;
                if (vals && new Set(cells).size >= (intent ? 4 : 6) && monotone(cells, textCmp) && !monotone(vals, (a, b) => a - b)) {
                    const up = cells.every((x, i) => i === 0 || textCmp(cells[i - 1], x) <= 0);
                    let k = 1;
                    while (k < vals.length && (up ? vals[k - 1] <= vals[k] : vals[k - 1] >= vals[k]))
                        k++;
                    out.push({ key: `order|${t.title}|${name(c)}`, text: `${t.title ? `${q(t.title)}, ` : ''}column ${q(name(c))} is in text order, not in ${nums.every((x) => x !== undefined) ? 'number' : 'date'} order: ${q(cells[k - 1])} stands before ${q(cells[k])} (${cells.length} rows${scope ? `, ${scope}` : ''})` });
                }
            }
            // 3. a date that can only be read in the other order than the page's own (a page that does not say its order and
            // writes one order only has nothing impossible; two orders are said once for the page, above)
            if (!regionless(p.lang))
                for (const x of cells) {
                    const d = cellDate(x, p.lang);
                    if (d?.impossible) {
                        out.push({ key: `dateorder|${t.title}|${name(c)}`, text: `${t.title ? `${q(t.title)}, ` : ''}column ${q(name(c))}: ${q(x)} is not a date in this page's ${usOrder(p.lang) && /\//.test(x) ? 'month/day' : 'day/month'} order${p.lang ? ` (lang ${p.lang})` : ''}: day and month swapped?` });
                        break;
                    }
                }
            // amounts of named columns only: a label/value table mixes kinds of values (an income beside a balance)
            if (t.headers[c])
                for (const x of cells) {
                    const cur = currencyOf(x);
                    if (cur && cellNumber(x) !== undefined)
                        money.push({ cell: x, cents: /\d[.,]\d{2}(?!\d)/.test(x), where: `${t.title ? `${q(t.title)} ` : ''}column ${q(name(c))}`, cur });
                }
        }
        // 2. a total row that is not the sum of the rows above it; a subtotal is checked against the rows above it and is
        // the first part of what follows it (an invoice: lines, subtotal, tax, total). Not where rows are on other pages, past
        // those read, or hidden: the total may count them
        let from = 0;
        if (!t.paged && !t.cut && !t.hidden)
            t.rows.forEach((r, i) => {
                if (r.length === 1) {
                    from = i + 1;
                    return;
                } // a group's heading row starts a new group
                const sub = SUBTOTAL.test(r[0] ?? '');
                if (!sub && !TOTAL.test(r[0] ?? ''))
                    return;
                const above = t.rows.slice(from, i).filter((x) => x.length >= 2 && !TOTAL.test(x[0] ?? '') && !AGGREGATE.test(x[0] ?? ''));
                from = sub ? i : i + 1;
                if (above.length < 2)
                    return;
                for (let c = 1; c < r.length; c++) {
                    const total = cellNumber(r[c] ?? '');
                    const parts = above.map((x) => cellNumber(x[c] ?? ''));
                    if (total === undefined || parts.some((x) => x === undefined))
                        continue;
                    const here = [r[c] ?? '', ...above.map((x) => x[c] ?? '')];
                    // one currency in the column, or none: two currencies are not added up
                    if (new Set(here.map((x) => currencyOf(x) ?? '')).size > 1)
                        continue;
                    // rounded parts (a percentage, or one decimal): each may be off by half its last digit
                    const rounded = here.some((x) => /%/.test(x)) || here.some((x) => decimalsOf(x) === 1);
                    const step = 10 ** -Math.max(0, ...here.map(decimalsOf));
                    const tol = rounded ? (parts.length * step) / 2 + 1e-9 : 0.005 + 1e-9 * Math.abs(total);
                    // the sum as the rows build it: a summary row (empty where the data rows have cells) that equals what the two or
                    // more rows before it add up to is an intermediate total (a subtotal less a discount, a net amount), so what
                    // follows adds to it, not to its parts. A data row that happens to equal a sum is a part like any other.
                    const filled = (x) => x.filter((v) => v !== '').length;
                    const full = Math.max(0, ...dataRows.map(filled));
                    let sum = 0;
                    let n = 0;
                    parts.forEach((v, k) => { if (n >= 2 && filled(above[k]) < full && Math.abs(v - sum) <= tol) {
                        sum = v;
                        n = 1;
                        return;
                    } sum += v; n++; });
                    if (Math.abs(sum - total) > tol) {
                        out.push({ key: `total|${t.title}|${r[0]}|${name(c)}|${r[c]}|${Math.round(sum * 100) / 100}`, text: `${t.title ? `${q(t.title)}, ` : ''}row ${q(r[0])}, column ${q(name(c))}: ${q(r[c])}, but the ${above.length} rows above it add up to ${Math.round(sum * 100) / 100}${scope ? ` (${scope})` : ''}` });
                        break;
                    }
                }
            });
        // 5. a figure labelled like the list's title that is not the number of its rows: only where all its rows were read
        // and none is hidden or on another page
        if (t.counter && !t.cut && !t.hidden && !t.paged && dataRows.length !== t.counter.value && t.rows.every((r) => r.length >= 2)) {
            out.push({ key: `counter|${t.title}|${t.counter.value}|${dataRows.length}`, text: `the figure ${q(`${t.counter.label} ${t.counter.value}`)} does not match its list ${q(t.title)}, which has ${dataRows.length} row${dataRows.length === 1 ? '' : 's'}` });
        }
    }
    // 4. amounts that drop the cents where the page's other amounts of the same currency have them
    for (const cur of new Set(money.map((x) => x.cur))) {
        const of = money.filter((x) => x.cur === cur);
        const cents = of.filter((x) => x.cents);
        const plain = of.filter((x) => !x.cents);
        if (cents.length >= 3 && plain.length >= 1 && plain.length <= cents.length / 2) {
            out.push({ key: `cents|${plain[0].where}`, text: `${plain[0].where}: ${q(plain[0].cell)} has no cents, while ${cents.length} other amounts on this page have them (${q(cents[0].cell)})` });
        }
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
/** "you sent "Paid" in "Status" (answered 201)": what was sent and how the server answered, never that it was saved */
const sent = (e) => `you sent ${q(e.value)} in ${q(e.label)}${e.answered ? ` (answered ${e.answered})` : ''}`;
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
                out.push(`${sent(e)}; ${t.title ? `${q(t.title)} ` : 'this record '}shows ${q(`${row[0]} ${row[1] || '(nothing)'}`)}`);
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
            out.push(`${sent(e)}; ${t.title ? `${q(t.title)}: ` : ''}the row of ${q(anchor.value)} shows ${q(`${t.headers[c]} ${r[c] || '(nothing)'}`)}${rows.length > 1 ? ` (${rows.length} rows of it, none with the value)` : ''}`);
        }
    }
    return out;
}
/**
 * In the page: the fields and lists shown, each with its label and what it holds; of one element, only that one. Never a
 * field whose value a listing does not show either (snapshot.ts stateOf: a password, a code, card data), a file or a
 * hidden field.
 */
export function fieldsInPage(only) {
    const words = (e) => {
        if (!e)
            return '';
        const c = e.cloneNode(true);
        c.querySelectorAll('input,select,textarea,button').forEach((x) => x.remove());
        return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
    };
    const out = [];
    const one = only && (only.control ?? only);
    for (const e of one ? [one].filter((x) => /^(INPUT|SELECT|TEXTAREA)$/.test(x.tagName)) : Array.from(document.querySelectorAll('input,select,textarea')).slice(0, 200)) {
        if (/^(password|hidden|file|submit|button|reset|image|radio|checkbox)$/.test(e.type) || !(one || (e.checkVisibility?.() ?? e.offsetParent !== null)))
            continue;
        if (/one-time-code|current-password|new-password|\bcc-/i.test(e.getAttribute('autocomplete') ?? '') || /\b(otp|pin|cvv|cvc|card.?number|iban|ssn|secret|token|passcode)\b/i.test(`${e.getAttribute('name') ?? ''} ${e.id}`.replace(/[_-]/g, ' ')))
            continue;
        const by = e.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => words(document.getElementById(id))).join(' ').trim();
        const label = by || e.getAttribute('aria-label') || words(e.labels?.[0]) || e.placeholder || e.title || '';
        if (!label && !one)
            continue;
        const o = e.tagName === 'SELECT' ? e.selectedOptions[0] : undefined;
        out.push({ label: label.slice(0, 80), ...(e.tagName === 'SELECT' ? { kind: 'choice', v: o?.value ? o.text.trim() : '', alt: e.value, ...(o?.index === 0 && !o.hasAttribute('selected') ? { unset: true } : {}) }
                : { kind: 'text', v: e.value.trim() }) });
    }
    return out;
}
/**
 * Saved but not kept: the form the values were sent from, loaded again after the site accepted them, holds in a field
 * exactly what stood there before. Only on a form that shows the saved record: another value that was changed with it is
 * in its field, and no field that was filled from empty is empty again (a form for the next comment or entry). A short
 * number or a date (a default of its own), a masked value and a list nobody chose in are left out.
 */
export function formLeads(fields, entries, lang, said, max = 4) {
    const pairs = entries.flatMap((e) => { const f = fields.filter((x) => x.kind === e.kind && words(x.label) === words(e.label)); return f.length === 1 ? [{ e, f: f[0] }] : []; })
        .map(({ e, f }) => ({ e, f, same: (v) => f.alt === v || sameValue(v, f.v, { lang }) }));
    if (pairs.some(({ e, f }) => !e.before && !f.v) || !pairs.some(({ e, same }) => e.before && same(e.value) && !same(e.before)))
        return [];
    const own = (v) => !/^[\d\s.,:/+-]{0,7}$/.test(v) && !/•|\*{2}/.test(v) && !cellDate(v, lang);
    const out = [];
    for (const { e, f, same } of pairs) {
        const key = `form|${e.label}|${e.value}`;
        if (out.length >= max || said.has(key) || f.unset || !f.v || f.v !== e.before || same(e.value) || !own(f.v))
            continue;
        said.add(key);
        out.push(`${sent(e)}; the form, opened again, holds ${q(f.v.length > 60 ? f.v.slice(0, 59) + '…' : f.v)} there, as before`);
    }
    return out;
}
/**
 * The new leads of the page open now: its tables' (only when it may hold one); the values the agent typed that it
 * shows changed (typedLeads); the values the agent saved that its record does not show (echoLeads), or that its form
 * does not hold when it is loaded again (formLeads). One evaluation (tablesInPage, with the page's text lines when
 * asked), one more for such a form, none when there is nothing to look for.
 */
export async function pageLeads(page, said, hasTable, o = {}) {
    const text = !!o.typed?.size;
    if (!page || (hasTable === false && !text && !o.form?.length))
        return [];
    const t = await page.evaluate(tablesInPage, { text }).catch(() => undefined);
    if (!t)
        return [];
    const fields = o.form?.length ? await page.evaluate(fieldsInPage, undefined).catch(() => []) : [];
    return [...(o.form?.length ? formLeads(fields, o.form, t.lang, said) : []), ...newLeads(t, said), ...(o.entries?.length ? echoLeads(t, o.entries, said) : []), ...(text && t.lines ? typedLeads(t.lines, o.typed, said) : [])];
}
