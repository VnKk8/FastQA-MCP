// Form test ideas from the constraints a page declares (required, type, min/max/step, minlength/maxlength, pattern,
// options, accept). Read from snapshot lines fastqa already has: no extra page traversal, nothing is filled or submitted.
// These are suggestions for checks, with their provenance: what the HTML declares is a client constraint; whether the
// server enforces it is not known until a check shows it.
import { redactor } from './privacy/redact.js';

export interface Field {
  ref: string; role: string; name: string;
  required: boolean; disabled: boolean;
  type?: string; min?: string; max?: string; step?: string; minlength?: number; maxlength?: number; pattern?: string;
  options?: string[]; accept?: string; multiple?: boolean;
  /** the browser's validation message, when the snapshot showed one */
  invalid?: string;
  /** what a plain text field declares it is for (its autofill token, else its keyboard), when that is a phone, an e-mail or a postal code */
  autocomplete?: string; inputmode?: string;
}
/** lead: drawn from what the field is for (its name or type) where the page declares nothing that guards it. */
export interface Idea { field: string; ref: string; what: string; values: string[]; lead?: boolean; kind?: Kind }
/** What a lead idea is about: decides which value, once sent, has made its check (see KINDS). */
type Kind = 'phone' | 'email' | 'postal' | 'code' | 'amount' | 'floor';
export interface FormIdeas { fields: number; ideas: Idea[]; omitted: number; notEditable: string[] }

/** Ideas shown at most; the rest are counted. */
export const MAX_IDEAS = 20;
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'file']);
const SENSITIVE = /pass|pwd|secret|token|otp|pin\b|cvv|cvc|card ?number|iban|ssn/i;

/** The fields of snapshot lines (`e15 textbox "Email" [required] type:email`). Lines that are not fields are skipped. */
export function parseFields(lines: string[]): Field[] {
  const out: Field[] = [];
  for (const l of lines) {
    const m = /^\s*(e\d+) (\S+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/.exec(l);
    if (!m || !FIELD_ROLES.has(m[2])) continue;
    let name = ''; try { name = m[3] ? JSON.parse(`"${m[3]}"`) : ''; } catch { name = m[3] ?? ''; }
    const rest = m[4] ?? '';
    const tok = (k: string) => { const t = new RegExp(`(?:^| )${k}:("(?:[^"\\\\]|\\\\.)*"|\\S+)`).exec(rest); if (!t) return undefined; try { return t[1].startsWith('"') ? JSON.parse(t[1]) : t[1]; } catch { return t[1]; } };
    const num = (k: string) => { const v = tok(k); return v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined; };
    // options can contain spaces ("United States"): they run until the next [state] or the end of the line
    const opts = /(?:^| )options:(.*?)(?= \[|$)/.exec(rest)?.[1];
    out.push({
      ref: m[1], role: m[2], name,
      required: /\[required\]/.test(rest), disabled: /\[disabled\]/.test(rest),
      type: tok('type'), min: tok('min'), max: tok('max'), step: tok('step'), minlength: num('minlength'), maxlength: num('maxlength'), pattern: tok('pattern'),
      options: opts ? opts.split('|').filter((o) => o && o !== '…') : undefined,
      accept: tok('accept'), multiple: /\[multiple\]/.test(rest), invalid: tok('invalid'), autocomplete: tok('autocomplete'), inputmode: tok('inputmode'),
    });
  }
  return out;
}

const q = JSON.stringify;
const isNum = (s?: string) => s !== undefined && /^-?\d+(\.\d+)?$/.test(s);
const decimals = (s: string) => (s.split('.')[1] ?? '').length;
const fmt = (n: number, d: number) => String(Number(n.toFixed(d)));
function addDays(iso: string, days: number): string | undefined {
  if (!/^\d{4}-\d\d-\d\d$/.test(iso)) return undefined;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) ? undefined : new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/**
 * What a field is for, by the words of its name: English, and the languages whose message tones the probe knows
 * (German, French, Spanish, Portuguese, Italian, Bulgarian). Real pages rarely declare a purpose with an autofill token
 * (none of 42 checked did), so a field named "Телефон" or "Postleitzahl" is reached by its words or not at all. Words
 * that name nothing else in a field's label; whole words only, so "Captcha" is no CAP and "Telephoto" no phone.
 */
const W = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])(${s})(?![\\p{L}\\p{N}])`, 'iu');
const PHONE = W('phone|telephone|mobile?|cell ?phone|telefon\\p{L}*|t[ée]l[ée]phone|tel[ée]fono|handy|handynummer|mobilnummer|mobiltelefon|m[óo]vil|celular|cellulare|телефон\\p{L}*|мобилен|gsm');
const EMAIL = W('e-?mail|courriel|correo|adresse [ée]lectronique|имейл|е-поща|електронна поща');
const POSTAL = W('zip|postal|post ?code|plz|postleitzahl|code postal|c[óo]digo postal|cep|cap|codice postale|пощенски код');

/** Ideas for one field, most useful first. Sensitive fields get length ideas only, never values. */
function ideasFor(f: Field): Idea[] {
  const label = f.name || f.ref;
  const out: Idea[] = [];
  const add = (what: string, values: string[] = []) => out.push({ field: label, ref: f.ref, what, values });
  const secret = SENSITIVE.test(f.name) || redactor.isSecretKey(f.name);
  if (f.role === 'checkbox' || f.role === 'switch' || f.role === 'radio') {
    if (f.required) add('required: leave it unchecked and submit; the form should refuse');
    return out;
  }
  if (f.role === 'file') {
    const acc = (f.accept ?? '').toLowerCase();
    const inside = /image|\.png|\.jpe?g|\.gif|\.webp/.test(acc) ? 'photo.png' : /pdf/.test(acc) ? 'doc.pdf' : /text|\.txt|\.csv/.test(acc) ? 'data.csv' : undefined;
    const outside = /text|\.txt/.test(acc) ? 'virus.exe' : 'notes.txt';
    if (acc) add(`accept ${acc}: one accepted file, one that is not (the browser does not stop the second; the page or server should)`, [inside ?? 'a file of an accepted type', outside]);
    if (f.multiple) add('several files at once', [inside ? `${inside.replace('.', '-1.')}|${inside.replace('.', '-2.')}` : 'a.png|b.png']);
    add('size: the page declares no size limit; try one large file only if a limit is known (e.g. "big.jpg:6MB")');
    if (f.required) add('required: submit with no file chosen');
    return out;
  }
  if (f.role === 'combobox' || f.role === 'listbox') {
    if (f.options?.length) add(`options seen: ${f.options.slice(0, 5).map((o) => q(o)).join(', ')}${f.options.length > 5 ? ', …' : ''}; try the first and the last`, [f.options[0], f.options[f.options.length - 1]].filter((v, i, a) => a.indexOf(v) === i));
    if (f.required) add('required: keep the empty choice, if there is one, and submit');
    return out;
  }
  // text-like inputs
  if (f.required) add('required: empty, and only spaces', ['', '   ']);
  const t = (f.type ?? '').toLowerCase();
  // What the field is for, where the page declares nothing that guards it: a phone number typed as plain text takes
  // letters unless the form checks it itself, and that check is what a tester tries first. Read from the field's name
  // and type; a field with a pattern of its own, a secret one and one that only sounds alike ("Photo title") get none.
  // What the page declares comes first, being the same in every language: the type, the autofill token and the
  // keyboard (snapshot.ts); the English words of the name come last.
  const lead = (what: string, values: string[], kind?: Kind) => out.push({ field: label, ref: f.ref, what, values, lead: true, ...(kind ? { kind } : {}) });
  const named = (re: RegExp) => re.test(f.name);
  const ac = (f.autocomplete ?? '').toLowerCase(); const mode = (f.inputmode ?? '').toLowerCase();
  if (!secret && t !== 'password' && !f.pattern) {
    if (t === 'tel' || /^tel(-national|-local)?$/.test(ac) || mode === 'tel' || named(PHONE)) lead('not a phone number: letters, which a form that checks its fields refuses', ['abc'], 'phone');
    else if (t !== 'email' && (ac === 'email' || mode === 'email' || named(EMAIL))) lead('not an e-mail address: the field is plain text, so only the form itself can refuse it', ['user@'], 'email');
    else if (ac === 'postal-code' || named(POSTAL)) lead('not a postal code: letters only', ['abc'], 'postal');
    else if (named(/\b(coupon|promo(tion)?|voucher|discount|gift ?card) ?(code)?\b/i)) lead('a code that does not exist: it should be refused with a message', ['FAKE123'], 'code');
    else if (f.role === 'searchbox' || t === 'search' || named(/^search\b/i)) lead('a term nothing matches: the page should say so', ['zzqqx']);
    else if (t !== 'number' && f.role !== 'slider' && !['date', 'time', 'datetime-local', 'month', 'week'].includes(t) && named(/\b(qty|quantity|amount|how many|number of)\b/i)) lead('not a number, zero, a negative number', ['abc', '0', '-1'], 'amount');
  }
  if (t === 'number' || f.role === 'slider') {
    if (t === 'number' && !isNum(f.min)) lead('no lower limit is declared: zero, a negative number', ['0', '-1'], 'floor');
    const step = isNum(f.step) ? Number(f.step) : undefined;
    const d = Math.max(decimals(f.min ?? '0'), decimals(f.max ?? '0'), decimals(f.step ?? '1'));
    const delta = step && step > 0 ? step : d ? 10 ** -d : 1;
    if (isNum(f.min)) add(`min ${f.min}: just below, at`, [fmt(Number(f.min) - delta, d), f.min!]);
    if (isNum(f.max)) add(`max ${f.max}: at, just above`, [f.max!, fmt(Number(f.max) + delta, d)]);
    if (step && step > 0 && (isNum(f.min) || isNum(f.max))) add(`step ${f.step}: a value between two steps`, [fmt((isNum(f.min) ? Number(f.min) : 0) + step / 2, d + 1)]);
    return out;
  }
  if (t === 'date') {
    if (f.min) { const b = addDays(f.min, -1); add(`min ${f.min}: the day before, the day itself`, b ? [b, f.min] : [f.min]); }
    if (f.max) { const a = addDays(f.max, 1); add(`max ${f.max}: the day itself, the day after`, a ? [f.max, a] : [f.max]); }
    return out;
  }
  if (['time', 'datetime-local', 'month', 'week'].includes(t)) {
    if (f.min || f.max) add(`${t} limits ${f.min ?? '-'} … ${f.max ?? '-'}: at each limit; values outside need a manual check of the format`, [f.min, f.max].filter((v): v is string => !!v));
    return out;
  }
  if (!secret && t === 'email') add('type email: a valid address, one the browser rejects', ['user@example.test', 'user@']);
  if (!secret && t === 'url') add('type url: a valid URL, one the browser rejects', ['https://example.test', 'example']);
  if (f.maxlength !== undefined) add(`maxlength ${f.maxlength}: exactly ${f.maxlength} characters, then ${f.maxlength + 1} (the field keeps ${f.maxlength}; an emoji counts as 2)`, secret ? [] : ['x'.repeat(Math.min(f.maxlength, 40)) + (f.maxlength > 40 ? `… (${f.maxlength} in all)` : '')]);
  if (f.minlength !== undefined && f.minlength > 0) add(`minlength ${f.minlength}: ${f.minlength - 1} character${f.minlength - 1 === 1 ? '' : 's'}, then ${f.minlength}`);
  if (f.pattern) add(`pattern ${f.pattern}: one value that matches and one that does not (fastqa does not generate values for patterns)`);
  return out;
}

/** Test ideas for the fields of a page, bounded. Disabled fields are listed, not tested. */
export function formIdeas(lines: string[], max = MAX_IDEAS): FormIdeas {
  const fields = parseFields(lines);
  const notEditable = fields.filter((f) => f.disabled).map((f) => f.name || f.ref);
  const all = fields.filter((f) => !f.disabled).flatMap(ideasFor);
  const required = fields.filter((f) => f.required && !f.disabled).length;
  if (required >= 2) all.push({ field: '(form)', ref: '', what: `all ${required} required fields empty, then submit: each should be flagged`, values: [] });
  return { fields: fields.length, ideas: all.slice(0, max), omitted: Math.max(0, all.length - max), notEditable };
}

/**
 * What makes an idea the same idea, for naming it once in a session: its field's name and what it is about, without the
 * numbers. The quantity field of a shop has another maximum on every product page ("max 15", "max 12"), and one
 * without a name is listed by a ref that is another one each time: named by ref and number, its ideas were repeated on
 * every product page of a test run.
 */
const ideaKey = (i: Idea) => `${i.field === i.ref ? '' : i.field}|${i.what.replace(/\d+(?:\.\d+)?/g, 'N')}`;

/**
 * A few ideas as examples for the page line, each with its values: the ones drawn from what a field is for first. An
 * idea is named once in a session (`said`), so a search box that every page carries costs its words once.
 */
export function ideaExamples(r: FormIdeas, said: Set<string>, max = 3): string {
  const key = ideaKey;
  // not the ideas every tester has without being told: a required field left empty (the line counts those), an option of a list
  const fresh = r.ideas.filter((i) => i.values.length && !/^(options seen|required)/.test(i.what) && !said.has(key(i)));
  const picked = [...fresh.filter((i) => i.lead), ...fresh.filter((i) => !i.lead)].slice(0, max);
  for (const i of picked) said.add(key(i));
  // How to make those checks at no call of their own. In test runs agents read the ideas at a checkout and sent good
  // values only: a wrong value in a send of its own costs a call each. In the first send it costs none when the form
  // takes it, and one when the form refuses it. Said in full with the first such ideas of a session and in a few words
  // with each later ones: said once, on a product page, it was forgotten at the checkout nine calls later.
  const wrong = picked.some((i) => i.kind);
  const first = wrong && !said.has(FIRST_SEND);
  if (first) said.add(FIRST_SEND);
  return picked.map((i) => `${q(i.field)} ← ${i.values.map((v) => q(v)).join(', ')} (${i.what.split(':')[0]})`).join('; ') + (first ? ` — ${FIRST_SEND}` : wrong ? ` — put them into the form's first send` : '');
}
const FIRST_SEND = `put wrong values into a form's first send, all at once: a form that takes them is a finding in that call, one that refuses them shows which fields it checks`;

const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/**
 * For a lead idea, by what it is about. made: a value that was sent has made the check, so it is not asked for again.
 * none: that value is none of its kind, which is worth a word when the form went out with it. Deliberately narrow: a
 * phone number or a postal code without a single digit, an address without its "@" part. A code that was entered has
 * made its check whatever it was: whether it exists is not known here.
 */
const KINDS: Record<Kind, { made: (v: string) => boolean; none?: (v: string) => boolean; is?: string; word?: RegExp }> = {
  phone: { made: (v) => !/\d/.test(v), none: (v) => !/\d/.test(v), word: /phone|mobil|\bt[eé]l|handy|m[oó]vil|celular|телефон/ },
  email: { made: (v) => !ADDRESS.test(v), none: (v) => !ADDRESS.test(v), word: /e-?mail|courriel|correo|имейл|поща/ },
  postal: { made: (v) => !/\d/.test(v), none: (v) => !/\d/.test(v), word: /\bzip|post|\bplz\b|c[oó]digo postal|\bcep\b|\bcap\b|пощенски/ },
  code: { made: () => true },
  amount: { made: (v) => !(Number(v) > 0), none: (v) => !/\d/.test(v), is: 'not a number' },
  floor: { made: (v) => Number(v) <= 0 },
};

/** What a form was sent with: its text fields by the ref a snapshot gave them (runner.ts, read before the click). */
export interface SentField { ref: string; v: string }
/**
 * What a form that did not go out was answered with. said: the words of the answer (messages, text that appeared, the
 * browser's own messages), invalid: the fields the browser reported, by name; marked: the refs of the form's fields
 * that the page marks as wrong now (aria-invalid, :invalid, a class that says so on the field or around it).
 */
export interface Refusal { said: string[]; invalid: string[]; marked: Set<string> }

const SMALL = new Set(['the', 'and', 'for', 'you', 'your', 'our', 'new', 'one', 'please', 'enter']);
/** The words of a field's name that an answer would use for it: "Zip Code*" → zip, code. */
const words = (name: string) => name.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3 && !SMALL.has(w));

/**
 * For a form a click has just submitted. The values are noted as tried, by field name, whatever came of the submission
 * (`tried`, kept for the session). Then, for the line under that click:
 * - `came: 'sent'` (the form went out): a value it was sent with that is none of its kind, and the checks its fields
 *   still wait for: ideas that no line of this session has named (`said`, shared with the page line: in test runs a
 *   second naming under the click was acted on in none of three) and that no value sent in this session has made.
 * - `came: 'silent'` (no answer of any kind, see deadSubmit): a value it held that is none of its kind. The silence
 *   proves nothing about that value: in test runs an address without its "@" part went into a form that never sends,
 *   and two of three agents reported the silence as the bad address being refused.
 * - `came: 'refused'` with an answer that is about some field of the form (`refusal`): a value the form held that is
 *   none of its kind and that the answer passes over. It is not named in the words of the answer, not reported by the
 *   browser and not marked by the page. Left in while the rest is corrected, it is in the form when the form goes out,
 *   and that send is its check at no call of its own. An answer that is about no field ("please correct the form") may
 *   be about any of them: nothing is said. A form that gave no words but marks one of its fields was refused, not silent.
 * - otherwise nothing.
 * Each clause is said once. `typed`: the values the agent wrote into its own steps; no other value of a field is ever
 * put into a result.
 */
export function sentIdeas(lines: string[], sent: SentField[], came: 'sent' | 'silent' | 'refused', said: Set<string>, tried: Map<string, Set<string>>, typed: Set<string>, refusal?: Refusal, max = 2): string[] {
  const refs = new Set(sent.map((f) => f.ref));
  const mine = lines.filter((l) => refs.has(/^\s*(e\d+) /.exec(l)?.[1] ?? ''));
  const names = new Map(parseFields(mine).map((f) => [f.ref, f.name || f.ref]));
  for (const f of sent) {
    const name = names.get(f.ref); const v = f.v.trim();
    if (name && v) tried.set(name, (tried.get(name) ?? new Set()).add(v));
  }
  if (came === 'silent' && refusal && sent.some((f) => refusal.marked.has(f.ref))) came = 'refused';
  if (came === 'refused' && !refusal) return [];
  const ideas = formIdeas(mine, 200).ideas.filter((i) => i.values.length && !/^(options seen|required)/.test(i.what));
  const what = (i: Idea) => i.what.split(':')[0];
  const made = (i: Idea, v: string) => (i.kind ? KINDS[i.kind].made(v) : i.values.some((x) => x.trim().toLowerCase() === v.toLowerCase()));
  const out: string[] = [];
  // what the answer of a refusal is about: a field it reports, marks or names in its words
  const answer = (refusal?.said ?? []).join('\n').toLowerCase();
  const reported = (refusal?.invalid ?? []).map((n) => n.toLowerCase());
  const about = (ref: string, kind?: Kind) => {
    const name = (names.get(ref) ?? '').toLowerCase();
    return !!refusal && (refusal.marked.has(ref) || (!!name && reported.some((n) => n === name || n.includes(name) || name.includes(n)))
      || words(name).some((w) => answer.includes(w)) || !!(kind && KINDS[kind].word?.test(answer)));
  };
  if (came === 'refused' && !(refusal!.invalid.length || sent.some((f) => about(f.ref)))) return [];
  // a value the form went out with, or was refused with, that is none of its kind
  const wrong: string[] = [];
  for (const i of ideas) {
    const k = i.kind ? KINDS[i.kind] : undefined;
    // only a value the agent wrote itself is echoed: not what a {{placeholder}} held, not what the page had put there
    const v = k?.none ? sent.filter((f) => names.get(f.ref) === i.field).map((f) => f.v.trim()).find((x) => x && k.none!(x) && typed.has(x)) : undefined;
    const key = `${came}|${i.field}|${i.what}`;
    if (v === undefined || said.has(key) || wrong.length >= max) continue;
    if (came === 'refused' && about(i.ref, i.kind)) continue;
    said.add(key);
    wrong.push(`${q(i.field)} = ${q(v.length > 40 ? v.slice(0, 39) + '…' : v)} (${k!.is ?? what(i)})`);
  }
  if (came === 'refused') return wrong.length ? [`the refusal does not name ${wrong.join(', ')}: leave ${wrong.length > 1 ? 'them' : 'it'} in when you correct the rest, to see whether the form takes ${wrong.length > 1 ? 'them' : 'it'}`] : [];
  if (wrong.length && came === 'silent') return [`it held ${wrong.join(', ')}: send it with good values as well, to tell a refusal from a form that never sends`];
  if (came === 'silent') return [];
  // a wrong value that was taken is no defect yet: what the site stored (kept, changed or dropped) tells, after a reload
  if (wrong.length) { const [it, is] = wrong.length > 1 ? ['them', 'they are'] : ['it', 'it is']; out.push(`sent with ${wrong.join(', ')}: see whether the answer refuses ${it}; if ${is} taken, read ${it} back after a reload`); }
  // the checks not made yet, and not named yet
  const key = ideaKey;
  const open = ideas.filter((i) => !said.has(key(i)) && ![...(tried.get(i.field) ?? [])].some((v) => made(i, v)));
  const picked = [...open.filter((i) => i.lead), ...open.filter((i) => !i.lead)].slice(0, max);
  for (const i of picked) said.add(key(i));
  if (picked.length) out.push(`not tried in this form yet: ${picked.map((i) => `${q(i.field)} ← ${i.values.map((v) => q(v)).join(', ')} (${what(i)})`).join('; ')}`);
  return out;
}

/** The text view of the ideas, grouped by field. */
export function renderFormIdeas(r: FormIdeas): string {
  if (!r.fields) return 'forms: no form fields in the current snapshot (open the page with the form, or take a snapshot, then ask again)';
  const head = `forms: ${r.ideas.length + r.omitted} test idea${r.ideas.length + r.omitted === 1 ? '' : 's'} for ${r.fields} field${r.fields === 1 ? '' : 's'}${r.omitted ? ` (${r.ideas.length} shown, ${r.omitted} more)` : ''} — from the constraints the page declares and from what a field is for; nothing was filled or submitted`;
  const byField = new Map<string, Idea[]>();
  for (const i of r.ideas) byField.set(`${i.field}${i.ref ? ` (${i.ref})` : ''}`, [...(byField.get(`${i.field}${i.ref ? ` (${i.ref})` : ''}`) ?? []), i]);
  const lines = [...byField].map(([f, list]) => `${q(f).slice(1, -1)}: ${list.map((i) => `${i.what}${i.values.length ? ` → ${i.values.map((v) => q(v)).join(', ')}` : ''}`).join('; ')}`);
  return [
    head,
    ...lines,
    ...(r.notEditable.length ? [`not editable here (disabled): ${r.notEditable.slice(0, 8).map((n) => q(n)).join(', ')}`] : []),
    'Provenance: client constraints declared in the page, and what a field is for where nothing is declared (its name and type: a guess at what the form should refuse); server enforcement is not verified. Check the safe ones first (fill, then expect the field\'s invalid:"…" message); a submission that creates data is a separate, deliberate test.',
  ].join('\n');
}
