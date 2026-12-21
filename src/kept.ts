/**
 * A value that did not hold. A batch sets a field, a list or a box, a later step of the batch saves, and the control
 * then holds something else: the quantity typed as 4 reads 2. No call failed and nothing was logged, so no rule
 * speaks, and the snapshot shows the new value as one line among many. A tester sees it at once.
 *
 * It is said as a fact under the step that set the value ("holds "2" after click "Update", not the "4" entered"),
 * and only when the value is another one: a value that was kept, one the page only wrote differently ("4.00",
 * "(555) 555-0123", "Dec 6, 2026"), a field that was emptied (a form after its submit) and a page that went elsewhere
 * say nothing. Whether it is a defect is the tester's call: a "+" button pressed after the fill changes the value as
 * well, and a quantity that is 1 again after "Add to cart" is right when the cart holds what was entered.
 */
import type { Locator } from 'playwright';

/** lang: the language the page says the control is in (its own lang or its page's), for month names in dates. */
export interface Held { kind: 'text' | 'list' | 'box'; v: string; lang?: string; /** a listing masks what this field holds (a code, card data): the value is compared, never said */ masked?: boolean }

/** In the page: what a control holds. null for what is never read (a password, a file, a hidden field) and for what is no control. */
export function heldInPage(el: Element): Held | null {
  let e: any = el;
  if ((e.tagName || '').toLowerCase() === 'label' && e.control) e = e.control;
  const tag = (e.tagName || '').toLowerCase();
  const by = e.closest ? e.closest('[lang]') : null;
  const lang = String((by && by.getAttribute('lang')) || '').trim().slice(0, 20);
  const at = lang ? { lang } : {};
  if (tag === 'input') {
    const type = String(e.type || '').toLowerCase();
    if (type === 'password' || type === 'file' || type === 'hidden') return null;
    if (type === 'checkbox' || type === 'radio') return { kind: 'box', v: e.checked ? 'checked' : 'unchecked' };
    // the same fields as in snapshot.ts (stateOf)
    const masked = /one-time-code|current-password|new-password|\bcc-/i.test(e.autocomplete || '') || /\b(otp|pin|cvv|cvc|card.?number|iban|ssn|secret|token|passcode)\b/i.test(`${e.name || ''} ${e.id || ''}`.replace(/[_-]/g, ' '));
    return { kind: 'text', v: String(e.value), ...at, ...(masked ? { masked } : {}) };
  }
  if (tag === 'textarea') return { kind: 'text', v: String(e.value), ...at };
  if (tag === 'select') return { kind: 'list', v: Array.from(e.selectedOptions as ArrayLike<any>).map((o) => String(o.label || o.textContent || '').trim()).join(', '), ...at };
  const checked = e.getAttribute ? e.getAttribute('aria-checked') : null;
  if (checked === 'true' || checked === 'false') return { kind: 'box', v: checked === 'true' ? 'checked' : 'unchecked' };
  return null;
}

/** Whether two locators find the same control now (a label counts as the control it names). Not waited for. */
export async function sameControl(a: Locator, b: Locator): Promise<boolean> {
  const other = await b.elementHandle({ timeout: 300 }).catch(() => null);
  if (!other) return false;
  const same = await a.evaluate((x, y) => { const c = (e: any) => (e.tagName === 'LABEL' && e.control) || e; return c(x) === c(y); }, other, { timeout: 300 }).catch(() => false);
  await other.dispose().catch(() => {});
  return same;
}

/**
 * The numbers a text can stand for, when it is a number and nothing else: "1,000.00" is 1000, "12,50" is 12.5, and
 * "1.000" is 1 or 1000 (both are kept: what cannot be told apart is not called different). A currency sign, a percent
 * sign and spaces do not count. Empty for anything else: "12.06.2026" is a date, not a number.
 */
function readings(s: string): number[] {
  const m = /^(-?)(\d+(?:[.,]\d+)*)$/.exec(s.replace(/[\s$€£¥%]/g, ''));
  if (!m) return [];
  const sign = m[1] ? -1 : 1;
  const groups = m[2].split(/[.,]/);
  const seps = m[2].replace(/\d/g, '');
  if (!seps) return [sign * Number(groups[0])];
  const one = (x: string) => [...x].every((c) => c === x[0]);
  const thousands = (g: string[]) => g[0].length <= 3 && g.slice(1).every((x) => x.length === 3);
  const out: number[] = [];
  const before = seps.slice(0, -1);
  // the last sign as the decimal point: the ones before it are all the other sign, and part the digits in threes
  if (!before || (one(before) && before[0] !== seps[seps.length - 1] && thousands(groups.slice(0, -1)))) out.push(sign * Number(`${groups.slice(0, -1).join('')}.${groups[groups.length - 1]}`));
  // every sign as one that parts the digits in threes
  if (one(seps) && thousands(groups)) out.push(sign * Number(groups.join('')));
  return out;
}

/**
 * The number in a text that holds exactly one ("5 kg", "Qty: 4", "1 234,56 лв."), for a comparison with a plain
 * number. Digits parted by a space count as one number only in threes, so a phone number "+1 555 555 0123" is none.
 */
function inner(s: string): number[] {
  const g = s.match(/\d{1,3}(?:[\s\u00a0\u202f]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,]\d+)*/g);
  return g && g.length === 1 ? readings(g[0]) : [];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ENGLISH = MONTHS.map((m) => [m]);
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.replace(/^0+(?=\d)/, ''));
const nums = (ws: string[]) => ws.filter((w) => /^\d/.test(w));

/**
 * The month names of a language, from the runtime's own locale data (Intl): "декември", "Dezember", "déc", and the
 * form a month takes beside a day where the language has one. English always counts as well. No list is shipped,
 * and a language the runtime does not know gives English only.
 */
const monthCache = new Map<string, string[][]>();
function monthNames(lang?: string): string[][] {
  const key = (lang || '').toLowerCase();
  let names = monthCache.get(key);
  if (names) return names;
  names = MONTHS.map((m) => [m]);
  try {
    if (key && Intl.DateTimeFormat.supportedLocalesOf([key]).length) {
      for (const month of ['long', 'short'] as const) for (const day of [undefined, 'numeric'] as const) {
        const fmt = new Intl.DateTimeFormat(key, { month, day, timeZone: 'UTC' });
        for (let i = 0; i < 12; i++) {
          const p = fmt.formatToParts(new Date(Date.UTC(2026, i, 15))).find((x) => x.type === 'month');
          for (const t of p?.value.toLowerCase().match(/\p{L}+/gu) ?? []) if (t.length >= 3 && !names[i].includes(t)) names[i].push(t);
        }
      }
    }
  } catch { /* a lang the runtime refuses: English only */ }
  if (monthCache.size > 50) monthCache.clear();
  monthCache.set(key, names);
  return names;
}

/**
 * Whether the language of a page writes a day before its month ("dm": 06/12/2026 is the 6th of December) or after it
 * ("md"), from the runtime's locale data, for a date written with its year last. None for a page in "en" or "en-US",
 * which many pages say whatever they write (a template's default), and for a language that puts the year first.
 */
const orderCache = new Map<string, 'dm' | 'md' | undefined>();
function dayOrder(lang?: string): 'dm' | 'md' | undefined {
  const key = (lang || '').toLowerCase();
  if (!key || key === 'en' || key === 'en-us') return undefined;
  if (orderCache.has(key)) return orderCache.get(key);
  let order: 'dm' | 'md' | undefined;
  try {
    if (Intl.DateTimeFormat.supportedLocalesOf([key]).length) {
      const fmt = new Intl.DateTimeFormat(key, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' });
      const parts = fmt.formatToParts(new Date(Date.UTC(2026, 11, 6))).map((p) => p.type).filter((t) => t === 'year' || t === 'month' || t === 'day');
      if (parts[2] === 'year') order = parts[0] === 'day' ? 'dm' : 'md';
    }
  } catch { /* a lang the runtime refuses: no order */ }
  if (orderCache.size > 50) orderCache.clear();
  orderCache.set(key, order);
  return order;
}

/**
 * Whether the language of a page writes numbers the way a program does: a point before the decimals and a comma that
 * parts the digits in threes (en-GB, en-AU, ja, zh, ko, es-MX…), from the runtime's locale data. Only there does the
 * language settle "1,000" and "1.000": a page that shows a number as its program holds it writes a point too, so the
 * two ways a page may write agree. Not where the language writes a decimal comma (de, fr, bg): a page there may take
 * "1.234" as it was typed and show "1,234", the same number in its own way. Not for "en" and "en-US", as in dayOrder.
 */
const pointCache = new Map<string, boolean>();
function decimalPoint(lang?: string): boolean {
  const key = (lang || '').toLowerCase();
  if (!key || key === 'en' || key === 'en-us') return false;
  const known = pointCache.get(key);
  if (known !== undefined) return known;
  let point = false;
  try {
    if (Intl.NumberFormat.supportedLocalesOf([key]).length) {
      const parts = new Intl.NumberFormat(key).formatToParts(1234567.5);
      point = parts.find((p) => p.type === 'decimal')?.value === '.' && parts.find((p) => p.type === 'group')?.value === ',';
    }
  } catch { /* a lang the runtime refuses: nothing is settled */ }
  if (pointCache.size > 50) pointCache.clear();
  pointCache.set(key, point);
  return point;
}
/**
 * The one reading of a number that reads two ways ("1,000": 1 or 1000; readings gives the decimal one first), on a
 * page whose language writes a decimal point: a comma parts the digits, a point starts the decimals.
 */
const settled = (text: string, r: number[]) => (r.length < 2 ? r : [/\d,\d/.test(text) ? r[1] : r[0]]);

/** The numbers of a date written in numbers only, and the marks between them ("06/12/2026": 6, 12, 2026 and "/|/"). */
function numericDate(s: string): { v: number[]; marks: string } | undefined {
  const t = s.trim();
  if (!/^\d{1,4}\D{1,3}\d{1,2}\D{1,3}\d{1,4}$/.test(t)) return undefined;
  return { v: (t.match(/\d+/g) ?? []).map(Number), marks: (t.match(/\D+/g) ?? []).map((m) => m.trim() || ' ').join('|') };
}

/**
 * Every day a text can be, as [year, month, day], in the order it is written: "2026-12-06" is the 6th of December,
 * "6.12.2026" too, "12/06/2026" is either the 6th of December or the 12th of June (both are kept: what cannot be told
 * apart is not called different) unless the page's language settles it (dayOrder), and a day above 12 settles which.
 * undefined for what is no date. Words of one or two letters ("of", "г.", 年) and the day of the week do not count.
 */
function dateDays(s: string, lang?: string): number[][] | undefined {
  // a date has two numbers at least; the page's own month names (Intl's locale data, a few MB once loaded) are read
  // only for a word that is no English month, on a page that is not in English
  if (!/\d.*\D.*\d/s.test(s)) return undefined;
  let local: string[][] | undefined;
  const month = (raw: string) => {
    const at = (names: string[][]) => names.findIndex((xs) => xs.some((x) => x.startsWith(raw)));
    const m = raw === 'sept' ? 8 : at(ENGLISH);
    return m >= 0 || !lang || /^en(-|$)/i.test(lang) ? m : at(local ??= monthNames(lang));
  };
  const parts: Array<{ v: number; len: number; month?: boolean }> = [];
  for (const raw of s.toLowerCase().match(/\p{N}+|\p{L}+/gu) ?? []) {
    if (/^\p{N}+$/u.test(raw)) { if (!/^\d+$/.test(raw)) return undefined; parts.push({ v: Number(raw), len: raw.replace(/^0+(?=\d)/, '').length }); continue; }
    if (/^(st|nd|rd|th)$/.test(raw) || raw.length <= 2) continue;
    if (DAYS.some((d) => d.startsWith(raw))) continue;
    const m = month(raw);
    if (m < 0) return undefined;
    parts.push({ v: m + 1, len: 0, month: true });
    if (parts.length > 3) return undefined;
  }
  if (parts.length !== 3 || parts.filter((p) => p.month).length > 1) return undefined;
  const out: number[][] = [];
  const mi = parts.findIndex((p) => p.month);
  if (mi >= 0) {
    const ns = parts.filter((p) => !p.month);
    const yi = ns.findIndex((p) => p.len === 4 || p.v > 31);
    if (yi >= 0) out.push([ns[yi].v, parts[mi].v, ns[1 - yi].v]);
    else out.push([ns[1].v, parts[mi].v, ns[0].v], [ns[0].v, parts[mi].v, ns[1].v]);
  } else {
    const [a, b, c] = parts.map((p) => p.v);
    if (parts[0].len === 4 || a > 31) out.push([a, b, c]); // year first: y-m-d
    else {
      out.push([c, a, b], [c, b, a]); // m/d/y and d/m/y
      if (parts[2].len !== 4) out.push([a, b, c]); // a short year first: yy/mm/dd
    }
  }
  const valid = out.filter(([, m, d]) => m >= 1 && m <= 12 && d >= 1 && d <= 31);
  // both readings of a year-last date hold: the order of the page's language picks one
  const order = mi < 0 && valid.length > 1 && parts[2].len === 4 ? dayOrder(lang) : undefined;
  if (order) return [order === 'dm' ? [parts[2].v, parts[1].v, parts[0].v] : [parts[2].v, parts[0].v, parts[1].v]];
  return valid.length ? valid : undefined;
}

/** The same day: month and day equal, the year too, or a year of two digits the year of four it ends. */
const sameDay = (a: number[][], b: number[][]) => a.some(([y1, m1, d1]) => b.some(([y2, m2, d2]) => m1 === m2 && d1 === d2 && (y1 === y2 || y1 % 100 === y2 % 100)));

/**
 * The currencies a text names, by sign, ISO code or local abbreviation, each as one mark: "$10" and "€10" are two
 * amounts, "1500 лв." and "1 500,00 €" too, "10" and "$10.00" one, "15 EUR" and "€15.00" one.
 */
const CURRENCIES: Array<[RegExp, string]> = [
  [/\$|\bUSD\b/, '$'], [/€|\bEUR\b/, '€'], [/£|\bGBP\b/, '£'], [/[¥円元]|\b(JPY|CNY)\b/, '¥'], [/₹|\bINR\b/, '₹'],
  [/₽|\bRUB\b|(?<!\p{L})руб/iu, '₽'], [/₩|\bKRW\b/, '₩'], [/₺|\bTRY\b/, '₺'], [/₴|\bUAH\b|(?<!\p{L})грн/iu, '₴'], [/₪|\bILS\b/, '₪'],
  [/\bBGN\b|(?<!\p{L})лв(?!\p{L})/iu, 'BGN'], [/\bPLN\b|zł/iu, 'PLN'], [/\bCZK\b|Kč/u, 'CZK'], [/\bCHF\b/, 'CHF'],
  [/\bRON\b|(?<!\p{L})lei(?!\p{L})/iu, 'RON'], [/\bHUF\b/, 'HUF'], [/\bSEK\b/, 'SEK'], [/\bNOK\b/, 'NOK'], [/\bDKK\b/, 'DKK'],
];
const signs = (s: string) => CURRENCIES.filter(([re]) => re.test(s)).map(([, m]) => m).sort().join('');

/**
 * A time of day in minutes, written with a colon, a dot or "h", with or without am/pm and "Uhr": "14:30", "2:30 PM",
 * "14.30 Uhr", "14h30". `half`: it says am or pm. `either`: it does not, and its hour is 1 to 12, so it may be a time
 * of the afternoon shown without it.
 */
type Clock = { m: number; sec?: number; half: boolean; either: boolean };
function clock(s: string): Clock | undefined {
  const t = /^(\d{1,2})[:.h](\d{2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?\s*(uhr|h)?$/i.exec(s.trim());
  if (!t) return undefined;
  let h = Number(t[1]); const min = Number(t[2]);
  if (h > 23 || min > 59) return undefined;
  const half = t[4]?.[0].toLowerCase();
  if (half) { if (h < 1 || h > 12) return undefined; h = (h % 12) + (half === 'p' ? 12 : 0); }
  return { m: h * 60 + min, ...(t[3] ? { sec: Number(t[3]) } : {}), half: !!half, either: !half && h >= 1 && h <= 12 };
}
/**
 * The same time of day: the same minute (and second, where both have one). Only where one says am or pm and the other
 * does not may they be 12 hours apart ("2:30 PM" and "2:30"); two without it are not ("1.30" and "13.30" may be prices).
 */
function sameTime(a: Clock, b: Clock): boolean {
  if (a.sec !== undefined && b.sec !== undefined && a.sec !== b.sec) return false;
  if (a.m === b.m) return true;
  return a.half && b.either && (b.m + 720) % 1440 === a.m || b.half && a.either && (a.m + 720) % 1440 === b.m;
}

/** What a page may put before a value and take away again: a country code, a URL's scheme and "www". */
const PREFIX = /^(\d{1,3}|https?|https?www|www)$/;

/**
 * True when `now` is `was` as a page may write it: with other spacing, capitals or punctuation, as the same number
 * (4 and 4.00, 1000 and 1,000.00, 5 and "5 kg"; not $10 and €10), as the same day (12/06/2026, "6 Dec 2026",
 * "6 декември 2026" on a page in Bulgarian), with its words in another order but its numbers in theirs ("Smith,
 * John"; not 10:05 and 05:10), or longer (a suggestion that was chosen, a country code put before a phone number).
 *
 * Not shorter: `was` is read back from the field once it was filled, so a cut at its maximum length is in it already,
 * and a value the page shortens later (Joanna to "Jo", a phone number without its last digit) lost something. Only
 * what a page puts before a value may go again: a country code, "https://"; a phone number may be written in its
 * national form ("088 123 4567" for "+359 88 123 4567"). An e-mail address is compared whole, and
 * a list's choice by its label: "XXL" is another size than "XL". Two numbers are compared as numbers: 4 is not 14.
 * `lang`: the page's language, for month names, the order of a day and its month, and a number that reads two ways
 * ("1,000" on a page in en-GB is one thousand); `kind`: "list" for a list's label.
 */
export function sameValue(was: string, now: string, o: { lang?: string; kind?: Held['kind'] } = {}): boolean {
  if (was === now) return true;
  if (was.includes('@') || now.includes('@')) return was.trim().toLowerCase() === now.trim().toLowerCase();
  const a = readings(was); const b = readings(now);
  const sa = signs(was); const sb = signs(now);
  // two amounts that both name their currency are read for their number too: "1500 лв." and "1 500,00 BGN"
  const money = !!sa && !!sb;
  const na = a.length ? a : b.length || money ? inner(was) : [];
  const nb = b.length ? b : a.length || money ? inner(now) : [];
  if (na.length && nb.length) {
    // a number that reads two ways is settled where the language of the page writes a decimal point; its locale data
    // is looked up only then
    const [ra, rb] = (na.length > 1 || nb.length > 1) && decimalPoint(o.lang) ? [settled(was, na), settled(now, nb)] : [na, nb];
    return (!sa || !sb || sa === sb) && ra.some((x) => rb.includes(x));
  }
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const x = squash(was); const y = squash(now);
  if (x === y) return true;
  // two times of day: the minute decides ("14:30" and "2:30 PM"; not "10:05" and "05:10")
  const ca = clock(was); const cb = clock(now);
  if (ca && cb) return sameTime(ca, cb);
  // two dates: the day decides, before the words are reordered (6 December and 12 June hold the same numbers)
  const da = dateDays(was, o.lang); const db = dateDays(now, o.lang);
  if (da && db) {
    // written the same way (numbers only, the same marks between them): each number is compared with its own, so a day
    // and a month that changed places ("06/12/2026" and "12/06/2026") are another day, whatever order the page uses
    const ga = numericDate(was); const gb = numericDate(now);
    if (ga && gb && ga.marks === gb.marks) return ga.v.every((n, i) => n === gb.v[i] || (Math.max(n, gb.v[i]) >= 100 && n % 100 === gb.v[i] % 100));
    return sameDay(da, db);
  }
  // two phone numbers: the same digits, with or without a country code, or with the leading 0 of the national form
  // ("+359 88 123 4567" and "088 123 4567"); a digit lost at the end is another number
  const phone = (s: string) => (/^[+\d\s().\-/]+$/.test(s.trim()) ? s.replace(/\D/g, '').replace(/^0+/, '') : '');
  const pa = phone(was); const pb = phone(now);
  if (pa.length >= 7 && pb.length >= 7) {
    const [short, long] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
    return long.endsWith(short) && long.length - short.length <= 3;
  }
  const wa = words(was); const wb = words(now);
  if ([...wa].sort().join(' ') === [...wb].sort().join(' ') && nums(wa).join(' ') === nums(wb).join(' ')) return true;
  if (o.kind === 'list') return false;
  if (y.length < x.length) return x.endsWith(y) && PREFIX.test(x.slice(0, x.length - y.length));
  if (x.length >= 2 && (y.startsWith(x) || y.endsWith(x))) return true;
  // every word of the shorter one starts a word of the longer one, and its numbers are numbers of the longer one, in
  // their order: "york" and "New York, NY", "9:00" and "09:00 AM", but not the 2nd and the 26th of a month
  const inOrder = (p: string[], q: string[]) => { let j = 0; for (const n of q) if (n === p[j]) j++; return j === p.length; };
  return wa.length > 0 && wa.every((w) => wb.some((l) => (/^\d/.test(w) ? l === w : l.startsWith(w)))) && inOrder(nums(wa), nums(wb));
}

const cut = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);

/** The fact line, without its arrow; undefined when there is nothing to say. `after`: the step it was read after (click "Update"). */
export function keptLine(was: Held, now: Held, after: string): string | undefined {
  if (was.kind !== now.kind) return undefined;
  if (was.kind === 'box') return was.v === now.v ? undefined : `${now.v} again after ${after}`;
  const lang = now.lang ?? was.lang;
  if (was.kind === 'list') return sameValue(was.v, now.v, { lang, kind: 'list' }) ? undefined : `shows ${JSON.stringify(cut(now.v))} after ${after}, not the ${JSON.stringify(cut(was.v))} chosen`;
  if (now.v === '' || sameValue(was.v, now.v, { lang })) return undefined;
  return `holds ${now.masked ? 'another value' : JSON.stringify(cut(now.v))} after ${after}, not the ${JSON.stringify(cut(was.v))} entered`;
}

/** A text of the batch that was set and is empty now: the form was reset or drawn empty, as after a submit. */
export const emptied = (was: Held, now: Held) => was.kind === 'text' && now.kind === 'text' && was.v !== '' && now.v === '';
