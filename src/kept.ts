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
export interface Held { kind: 'text' | 'list' | 'box'; v: string }

/** In the page: what a control holds. null for what is never read (a password, a file, a hidden field) and for what is no control. */
export function heldInPage(el: Element): Held | null {
  let e: any = el;
  if ((e.tagName || '').toLowerCase() === 'label' && e.control) e = e.control;
  const tag = (e.tagName || '').toLowerCase();
  if (tag === 'input') {
    const type = String(e.type || '').toLowerCase();
    if (type === 'password' || type === 'file' || type === 'hidden') return null;
    if (type === 'checkbox' || type === 'radio') return { kind: 'box', v: e.checked ? 'checked' : 'unchecked' };
    return { kind: 'text', v: String(e.value) };
  }
  if (tag === 'textarea') return { kind: 'text', v: String(e.value) };
  if (tag === 'select') return { kind: 'list', v: Array.from(e.selectedOptions as ArrayLike<any>).map((o) => String(o.label || o.textContent || '').trim()).join(', ') };
  const checked = e.getAttribute ? e.getAttribute('aria-checked') : null;
  if (checked === 'true' || checked === 'false') return { kind: 'box', v: checked === 'true' ? 'checked' : 'unchecked' };
  return null;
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

/** The number in a text that holds exactly one ("5 kg", "Qty: 4"), for a comparison with a plain number. */
function inner(s: string): number[] {
  const g = s.match(/\d+(?:[.,]\d+)*/g);
  return g && g.length === 1 ? readings(g[0]) : [];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.replace(/^0+(?=\d)/, ''));

/** The three numbers of a date, in the order written: "Dec 6, 2026" is 12, 6, 2026. undefined for what is no date (English month names only). */
function dateParts(s: string): number[] | undefined {
  const out: number[] = [];
  for (const w of words(s)) {
    const n = /^(\d+)(st|nd|rd|th)?$/.exec(w);
    if (n) { out.push(Number(n[1])); continue; }
    if (w.length < 3) return undefined;
    if (DAYS.some((d) => d.startsWith(w))) continue;
    const m = w === 'sept' ? 8 : MONTHS.findIndex((x) => x.startsWith(w));
    if (m < 0) return undefined;
    out.push(m + 1);
  }
  return out.length === 3 ? out : undefined;
}

/** The same day, whatever the order of its parts; a year of two digits is the year of four it ends. */
function sameDate(a: number[], b: number[]): boolean {
  const long = (p: number[]) => p.some((n) => n > 999);
  const key = (p: number[], short: boolean) => p.map((n) => (short && n > 999 ? n % 100 : n)).sort((x, y) => x - y).join(' ');
  const short = !long(a) || !long(b);
  return key(a, short) === key(b, short);
}

/**
 * True when `now` is `was` as a page may write it: with other spacing, capitals or punctuation, as the same number
 * (4 and 4.00, 1000 and 1,000.00, 5 and "5 kg"), as the same date (its parts in another order, the month as a word),
 * or as a longer or shorter form of it (a suggestion that was chosen, a value cut at a maximum length, a country code
 * put before a phone number). Two numbers are compared as numbers only: 4 is not 14.
 */
export function sameValue(was: string, now: string): boolean {
  if (was === now) return true;
  const a = readings(was); const b = readings(now);
  const na = a.length ? a : b.length ? inner(was) : [];
  const nb = b.length ? b : a.length ? inner(now) : [];
  if (na.length && nb.length) return na.some((x) => nb.includes(x));
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const x = squash(was); const y = squash(now);
  if (x === y) return true;
  const wa = words(was); const wb = words(now);
  if ([...wa].sort().join(' ') === [...wb].sort().join(' ')) return true;
  const da = dateParts(was); const db = dateParts(now);
  if (da && db && sameDate(da, db)) return true;
  const [short, long, ws, wl] = x.length <= y.length ? [x, y, wa, wb] : [y, x, wb, wa];
  if (short.length >= 2 && (long.startsWith(short) || long.endsWith(short))) return true;
  // every word of the shorter one starts a word of the longer one, and every number of it is a number of the longer
  // one: "york" and "New York, NY", "9:00" and "09:00 AM", but not the 2nd and the 26th of a month
  return ws.length > 0 && ws.every((w) => wl.some((l) => (/^\d/.test(w) ? l === w : l.startsWith(w))));
}

const cut = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);

/** The fact line, without its arrow; undefined when there is nothing to say. `after`: the step it was read after (click "Update"). */
export function keptLine(was: Held, now: Held, after: string): string | undefined {
  if (was.kind !== now.kind) return undefined;
  if (was.kind === 'box') return was.v === now.v ? undefined : `${now.v} again after ${after}`;
  if (was.kind === 'list') return sameValue(was.v, now.v) ? undefined : `shows ${JSON.stringify(cut(now.v))} after ${after}, not the ${JSON.stringify(cut(was.v))} chosen`;
  if (now.v === '' || sameValue(was.v, now.v)) return undefined;
  return `holds ${JSON.stringify(cut(now.v))} after ${after}, not the ${JSON.stringify(cut(was.v))} entered`;
}

/** A text of the batch that was set and is empty now: the form was reset or drawn empty, as after a submit. */
export const emptied = (was: Held, now: Held) => was.kind === 'text' && now.kind === 'text' && was.v !== '' && now.v === '';
