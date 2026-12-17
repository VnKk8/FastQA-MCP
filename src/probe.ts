// A small listener installed in every document of the browser context (addInitScript). It records what happened in the
// page between two drain() calls: DOM changes, text that appeared or was revealed, messages (alerts, status lines,
// dialogs, toasts) that appeared or went, forms the browser refused to submit, form state and open popovers, the
// element a click landed on, images that could not be shown. fastqa drains it when an action starts and when it has
// settled: one evaluate each, about 1 ms. Must be fully self-contained: it is serialized into the page.

/**
 * What a message says about the outcome. From its classes and ARIA role first; its text only when the classes say nothing
 * (English always, plus a few common languages when the page declares one). 'mixed' = the text points both ways, which
 * never supports a finding. Absent = no tone could be told.
 */
export type Tone = 'success' | 'error' | 'warning' | 'mixed';
export interface ProbeMessage {
  id: string; kind: string; text: string; tone?: Tone;
  /** class: from classes or data attributes (strong); words: from its text only (weak) */
  by?: 'class' | 'words';
  /** an error message about one field, told by where it stands (see fieldOf in probeInit): that field's ref, or '' */
  field?: string;
  /**
   * With `field`, when the message is about one field and not a group of them: an id of that field. The next listing
   * of the page gives it back on the field's line (SnapItem.tie), so the field can be named when it had no ref yet (a
   * page just loaded) or is a new element (a form drawn again). Nothing more is read from the page for it.
   */
  fieldId?: string;
  /**
   * With `fieldId`, when the field had no ref as the message was read (a page just loaded, a form drawn again): the
   * field's label, from the sources the listing names a field by (labelOf), cut at 60; never sent empty. It names the
   * field when no listing gives it: a page the batch leaves before it is listed, a form drawn again and then changed.
   * Read in the same pass as the message, nothing more.
   */
  label?: string;
}
export interface ProbeData {
  /** DOM mutations in the window */
  mutations: number;
  /** text that appeared or was revealed in the window, clipped (a sign that the person was shown something) */
  texts: string[];
  /** alerts, status lines, dialogs and toasts that appeared or changed their text in the window */
  messages: ProbeMessage[];
  /** messages (by id) that disappeared in the window; one re-rendered with the same text did not disappear */
  gone: string[];
  /** fields the browser reported invalid in the window (a submission was blocked, or reportValidity) */
  invalid: Array<{ name: string; message: string }>;
  /** fields the page itself marked aria-invalid in the window */
  marked: number;
  /** form values, checked states, open popovers or open dialogs differ from the previous drain */
  changed: boolean;
  /** the element the last trusted click of the window landed on; submit: it submits a form that holds values (see `form`) */
  click?: { tag: string; role: string; type: string; href: string; download: boolean; submit?: boolean };
  /**
   * The form a trusted click submitted while it held values, as it is at this drain (for the three drains after the
   * click): how many of its text fields held a value at the click, whether it is still shown, whether the text of the
   * page is what it was at the click, and how many of its elements changed their class or style since.
   */
  form?: { filled: number; shown: boolean; same: boolean; styled: number };
  scrolled: boolean;
  /** images that failed to load or decode in the window (absolute URLs); a shown image without a source is EMPTY_SRC + its alt text */
  images: string[];
  /** notices that became visible in the window (error / alert / flash areas) with a tone, from class or text; at most 6 */
  toned?: Array<{ tone: Tone; text: string; by?: 'class' | 'words'; field?: string; fieldId?: string; label?: string }>;
  /**
   * What a field the page marks invalid (aria-invalid="true") points to, when that text is shown and no recognized
   * message of the field said it: `errormessage` is the element aria-errormessage names (the field's error message by
   * the page's own word), `describedby` one aria-describedby names (it may be help text: a description, not an error).
   * One field only: not a group, not a text several fields share. Said once, as it appears. At most 12. No rule reads it.
   */
  described?: Array<{ text: string; by: 'errormessage' | 'describedby'; field: string; fieldId: string; label?: string }>;
  /**
   * What a field the page does not mark invalid is described by (aria-describedby), when that came since the last
   * drain of this document: the text was written, shown or changed, or the field was tied to it. A description, not an
   * error: the page says no more than that the text belongs to the field. One field only (not a group), a text only it
   * points to, shown, with the field's label. Help text that stood at the last drain is not among them.
   * `first`: read at the first drain of a document, where what came is not known: every such pair the document has, for
   * the caller to compare with the document before (Session.probeDrain keeps only those that are new against it, as
   * `back`). At most 12, at a first drain 24. No rule reads it.
   */
  hinted?: Array<{ text: string; field: string; fieldId: string; label?: string; first?: true; back?: true }>;
  /** a first drain found more such pairs than are kept, or the page has more pointing elements than are read: what it has is not known */
  hintedCut?: true;
  /** ids of the progress indicators (spinner, progressbar, aria-busy) shown on the screen at the drain; at most 10 */
  busy?: string[];
  /** what each of them is, by its id: its tag with id, class and role, and its text when it has some */
  busyWhat?: Record<string, string>;
  /**
   * ids of the progress indicators shown at the drain, on the screen or outside it; at most 20. What was on the page
   * before an action, though outside the screen (the action may scroll it into view), is not the action's.
   */
  busyShown?: string[];
  /**
   * The document that was read: a random id its probe drew when it was installed, the same for every drain of that
   * document. Set by Session.probeDrain from the main frame only: a message read on one document is gone from the page
   * once the window at the end of a batch names another.
   */
  doc?: string;
}

/** Marks an entry of ProbeData.images as a shown image with an empty src; the rest of the entry is its alt text. */
export const EMPTY_SRC = 'empty-src:';

export function probeInit() {
  const w = window as any;
  if (w.__fqProbe) return;
  // What the page did with an answer it read as JSON. A status of 200 says nothing when the body is an error page: the
  // parse fails, the page catches the error, and nothing is logged. Two readers are watched, and fastqa is told only
  // when one fails (the __fqNet binding; at most 20 times per document): Response.json() that rejects with a
  // SyntaxError, and an XMLHttpRequest with responseType "json" that loads with null. Nothing is done per healthy call
  // beyond one handler on the promise, and nothing from the body leaves the page.
  // Transparent: the page gets the promise of the original json(), so the same value, the same rejection, at the same
  // time; send() and clone() get the same arguments and return the same (clone() only notes which copies belong together).
  // Nothing here can throw into the page. Two things a page can tell: the functions are no longer native code
  // (toString), and a json() promise that nobody handles at all no longer raises "unhandledrejection" (a chain that
  // awaits it and does not catch still does).
  // Not seen: JSON.parse of a text the page read itself (res.text(), xhr.responseText). A page may try that on any
  // answer and keep the text when it fails, so a failed JSON.parse would not show that JSON was needed.
  try {
    let told = 0;
    const then = Promise.prototype.then;
    // url, status and content type only say which answer it was: fastqa looks it up in what it recorded itself
    const tell = (via: string, kind: string, url: unknown, status: unknown, type: unknown, spare = false) => {
      try {
        if (told >= 20 || typeof w.__fqNet !== 'function' || typeof url !== 'string' || !url) return;
        told++;
        const sent = w.__fqNet({ via, kind, url: url.slice(0, 4096), status, type: typeof type === 'string' ? type.slice(0, 200) : null, ...(spare ? { spare } : {}) });
        // the call's own promise must never become an unhandled rejection of the page (a context that closes meanwhile)
        try { then.call(sent, undefined, () => {}); } catch { if (sent && typeof sent.then === 'function') sent.then(undefined, () => {}); }
      } catch { /* never the page's problem */ }
    };
    const R = w.Response?.prototype;
    // A Response and its clones (weakly held). A page that tries JSON first and reads the text when that fails
    // (`try { await res.clone().json() } catch { await res.text() }`) keeps a copy of the body for it: a failed parse
    // while another copy is still unread is told as "spare" and not judged, because the page may well get its data.
    const kin = new WeakMap<object, any[]>();
    const clone = R && Object.getOwnPropertyDescriptor(R, 'clone');
    if (clone && typeof clone.value === 'function' && typeof w.WeakRef === 'function') {
      const original = clone.value;
      Object.defineProperty(R, 'clone', { ...clone, value: {
        clone(this: any) {
          const c = original.apply(this, arguments as any);
          try {
            const k = kin.get(this) ?? [new w.WeakRef(this)];
            if (k.length < 8) { k.push(new w.WeakRef(c)); kin.set(this, k); kin.set(c, k); }
          } catch { /* not a Response */ }
          return c;
        },
      }.clone });
    }
    const spareOf = (res: any): boolean => {
      try { return !!kin.get(res)?.some((r) => { const o = r.deref(); return !!o && o !== res && o.bodyUsed === false; }); } catch { return false; }
    };
    const json = R && Object.getOwnPropertyDescriptor(R, 'json');
    if (json && typeof json.value === 'function') {
      const original = json.value;
      const header = w.Headers.prototype.get;
      Object.defineProperty(R, 'json', { ...json, value: {
        json(this: any) {
          const p = original.apply(this, arguments as any);
          try {
            then.call(p, undefined, (e: any) => {
              try {
                // an abort, a network error or a body that was read before is not a parse
                if (!e || e.name !== 'SyntaxError') return;
                const status = this.status;
                // "token": the message names a position or quotes the text, so the parser read some of the body. Anything
                // else ("Unexpected end of JSON input", or a wording this does not know) may be an empty body: "early"
                if (status >= 200 && status < 300) tell('fetch', / at position \d+| is not valid JSON/.test(String(e.message)) ? 'token' : 'early', this.url, status, header.call(this.headers, 'content-type'), spareOf(this));
              } catch { /* a Response the page made itself, or one it changed */ }
            });
          } catch { /* not a promise: the page replaced json() before this ran */ }
          return p;
        },
      }.json });
    }
    const X = w.XMLHttpRequest?.prototype;
    const send = X && Object.getOwnPropertyDescriptor(X, 'send');
    if (send && typeof send.value === 'function') {
      const original = send.value;
      const listen = EventTarget.prototype.addEventListener;
      const header = X.getResponseHeader;
      const loaded = function (this: any) {
        try {
          if (this.responseType !== 'json' || this.status < 200 || this.status > 299 || this.response !== null) return;
          tell('xhr', 'null', this.responseURL, this.status, header.call(this, 'content-type'));
        } catch { /* a request the page changed */ }
      };
      Object.defineProperty(X, 'send', { ...send, value: {
        send(this: any) {
          try { if (this.responseType === 'json') listen.call(this, 'load', loaded, { once: true }); } catch { /* not a request */ }
          return original.apply(this, arguments as any);
        },
      }.send });
    }
  } catch { /* a page without fetch or XMLHttpRequest */ }
  // messages that are reported ("came and went"); NOTE adds elements that only count as "the person was told"
  const MSG = '[role=alert],[role=status],[role=alertdialog],[role=dialog],dialog,[aria-live=assertive],[aria-live=polite],[class*=toast],[class*=snackbar],[class*=Toast],[class*=Snackbar]';
  const NOTE = `${MSG},[class*=error],[class*=Error],[class*=invalid-feedback],[class*=alert],[class*=notice],[class*=notification],[class*=flash],.help-block`;
  /** text coloured as danger: a note only where it stands by one field (see drain) */
  const DANGER = '[class*=danger],[class*=Danger]';
  const CONTROL = 'a,button,input,select,textarea,option,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option]';
  const SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/;
  const frame = Math.random().toString(36).slice(2, 7);
  const clip = (s: string, n: number) => { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const shown = (el?: Element | null) => { if (!el || !el.isConnected) return false; const e = el as any; return typeof e.checkVisibility !== 'function' || e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
  const textOf = (el: Element) => clip((el as HTMLElement).innerText || el.textContent || '', 80);
  const kindOf = (el: Element) => el.getAttribute('role') || (el.tagName === 'DIALOG' ? 'dialog' : /toast|snackbar/i.test(String((el as any).className)) ? 'toast' : 'status');
  const nameOf = (el: any) => clip(el.labels?.[0]?.textContent || el.getAttribute?.('aria-label') || el.getAttribute?.('placeholder') || el.name || el.id || '', 40);
  // Tone of a message: its classes and data attributes first (alert-success, toast--error, MuiAlert-standardError), then
  // its words. Text patterns are a weak signal and are only read inside message and notice elements, never arbitrary text.
  // candidates; then: aria-busy, an indeterminate progress bar (no value: a step meter is not loading), or a class token
  // that is a spinner / loader / loading word ("file-uploader" and "downloader" are not)
  const BUSY = '[role=progressbar],[aria-busy=true],progress,[class*=pin],[class*=oad]';
  const BUSY_TOKEN = /^(spinner|loader|loading)([-_].*)?$|[-_](spinner|loader|loading)$/i;
  const isBusy = (el: Element) => {
    if (el.getAttribute('aria-busy') === 'true') return true;
    if (el.getAttribute('role') === 'progressbar' || el.tagName === 'PROGRESS') return !el.hasAttribute('aria-valuenow') && !el.hasAttribute('value');
    const cls = typeof (el as any).className === 'string' ? (el as any).className : '';
    return cls.split(/\s+/).some((t: string) => BUSY_TOKEN.test(t));
  };
  const lang = String(document.documentElement?.lang || '').slice(0, 2).toLowerCase();
  const OK_EN = /\b(success(ful(ly)?)?|saved|created|updated|added|deleted|removed|sent|submitted|thank you|thanks|completed?|confirmed)\b/i;
  const BAD_EN = /\b(errors?|failed|failure|could ?n[o']t|cannot|can't|unable|try again|invalid|denied|not allowed|forbidden|went wrong|problem|declined|rejected|expired)\b/i;
  // a negation turns a success word into a failure: "Changes not saved", "Message wasn't sent", "nicht gespeichert"
  const NEG_EN = /\b(not|never|no longer|cannot|can't|couldn't|wasn't|weren't|isn't|aren't|didn't|hasn't|haven't|failed to|unable to|unsaved)\b/i;
  const LOCAL: Record<string, [RegExp, RegExp, RegExp]> = {
    de: [/erfolgreich|gespeichert|erstellt|aktualisiert|gesendet|vielen dank/i, /fehler|fehlgeschlagen|nicht möglich|ungültig|verweigert|erneut versuchen/i, /\bnicht\b|\bkein/i],
    fr: [/succès|réussi|enregistré|créé|mis à jour|envoyé|merci/i, /erreur|échec|échoué|impossible|invalide|refusé|réessayer/i, /\bpas\b|\bn'a\b|\bne\b/i],
    es: [/éxito|guardado|creado|actualizado|enviado|gracias/i, /error|falló|fallido|no se pudo|inválido|denegado|inténtelo de nuevo/i, /\bno\b/i],
    pt: [/sucesso|salvo|criado|atualizado|enviado|obrigado/i, /erro|falhou|falha|não foi possível|inválido|negado|tente novamente/i, /\bnão\b/i],
    it: [/successo|salvato|creato|aggiornato|inviato|grazie/i, /errore|fallito|impossibile|non valido|negato|riprova/i, /\bnon\b/i],
    bg: [/успешно|запазен|създаден|обновен|изпратен|благодарим/i, /грешка|неуспешн|невалид|отказан|опитайте отново/i, /(^|\s)(не|няма)(\s|$)/i],
  };
  /** the tone and where it came from: "class" (classes, data attributes) is strong evidence, "words" is weak */
  const toneOf = (el: Element, text: string): { tone: string; by: string } => {
    const cls = `${typeof (el as any).className === 'string' ? (el as any).className : ''} ${el.getAttribute('data-type') || ''} ${el.getAttribute('data-variant') || ''} ${el.getAttribute('data-severity') || ''} ${el.getAttribute('data-status') || ''}`;
    if (/error|danger|fail|negative|critical|invalid/i.test(cls)) return { tone: 'error', by: 'class' };
    if (/success|positive/i.test(cls)) return { tone: 'success', by: 'class' };
    if (/warn/i.test(cls)) return { tone: 'warning', by: 'class' };
    const loc = LOCAL[lang];
    let ok = OK_EN.test(text) || (!!loc && loc[0].test(text));
    let bad = BAD_EN.test(text) || (!!loc && loc[1].test(text));
    if (ok && (NEG_EN.test(text) || (!!loc && loc[2].test(text)))) { ok = false; bad = true; }
    return { tone: ok && bad ? 'mixed' : ok ? 'success' : bad ? 'error' : '', by: 'words' };
  };
  // Which field an error message is about, told by where it stands and not by its words, so in any language: a field
  // names it (aria-errormessage, aria-describedby), or a group of fields does (a fieldset: then its first field); it is
  // the box of one field and its class says error (has-error); or it stands beside one field (the nearest box up to
  // three levels, never the form, that holds fields holds one: component libraries wrap a message twice). In a form of
  // one field where a message stands says nothing, as a failure is shown there too: that field must be marked.
  const FIELD = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]),select,textarea';
  const MARK = /(^|[\s_-])(error|invalid|danger|wrong)([\s_-]|$)/i; // as markedInPage (runner.ts)
  const classOf = (el: Element) => String(el.getAttribute('class') ?? '');
  /**
   * the shown fields in a box, a radio or checkbox group as one; at most two (one, or more than one, is what counts).
   * A styled control hides the field itself (opacity 0) and draws its label instead: a shown label counts for it.
   */
  const fieldsIn = (box: Element) => {
    const known = boxes.get(box);
    if (known) return known;
    const out: Element[] = []; const names = new Map<string, Element>();
    const list = box.querySelectorAll(FIELD);
    for (let i = 0; i < list.length && i < 50 && out.length < 2; i++) {
      const c = list[i] as any;
      if ((c.type === 'radio' || c.type === 'checkbox') && c.name) { if (names.has(c.name)) { several.add(names.get(c.name)!); continue; } names.set(c.name, c); }
      if (shown(c) || Array.from((c.labels ?? []) as ArrayLike<Element>).some((l) => shown(l))) out.push(c);
    }
    boxes.set(box, out);
    return out;
  };
  /** the fields of each box looked at, for one drain: many messages of one form share their boxes (the page does not change while it runs) */
  let boxes = new Map<Element, Element[]>();
  /** a radio or checkbox that stood for the others of its name: a message by it is about the group, not about it */
  const several = new WeakSet<Element>();
  const fieldOf = (el: Element, why?: { group?: boolean }): Element | undefined => {
    for (let x: Element | null = el, i = 0; x && i < 3; x = x.parentElement, i++) {
      if (!x.id) continue;
      try {
        const id = CSS.escape(x.id);
        // an id two elements share names neither of them: what points to it says nothing, and where the message stands decides
        if (document.querySelectorAll(`#${id}`).length > 1) continue;
        const by = document.querySelectorAll(`[aria-errormessage~="${id}"],[aria-describedby~="${id}"]`);
        // Whose message it is by the page's own pointers: one field, or one group (a fieldset, the radios or checkboxes
        // of one name). When more than one points to it (the two dates of a range), the page says it is theirs
        // together: it is said with none of them, and where it stands does not make it one field's either. A field
        // that is not shown (a second layout the page keeps hidden) is none of them while another one is shown.
        let owner: Element | undefined; let group = false; let owners = 0; const names = new Map<string, Element>();
        let unseen: Element | undefined;
        for (let j = 0; j < by.length && j < 5; j++) {
          const b = by[j] as any;
          if (b.matches(FIELD)) {
            if (!shown(b) && !Array.from((b.labels ?? []) as ArrayLike<Element>).some((l) => shown(l))) { unseen ??= b; continue; }
            if ((b.type === 'radio' || b.type === 'checkbox') && b.name) {
              const k = `${b.type}|${b.name}`; const first = names.get(k);
              if (first) { several.add(first); continue; } // the others of its name: one group, as in fieldsIn
              names.set(k, b);
            }
            owners++; owner ??= b;
          } else if (b.matches('fieldset,[role=group],[role=radiogroup]')) {
            // a group that points to it (a date of three fields, a choice of radios): the message is about its fields
            const f = fieldsIn(b);
            if (f.length) { owners++; if (!owner) { owner = f[0]; group = true; } }
          }
        }
        if (owners > 1) return undefined;
        if (owner) { if (group && why) why.group = true; return owner; }
        if (unseen) return unseen; // only fields that are not shown point to it: the first of them, as before
      } catch { /* an id no selector can name */ }
    }
    const own = fieldsIn(el);
    if (own.length) return own.length === 1 && MARK.test(classOf(el)) ? own[0] : undefined;
    let box = el.parentElement;
    for (let i = 0; i < 3 && box && box.tagName !== 'FORM' && box !== document.body; i++, box = box.parentElement) {
      const f = fieldsIn(box);
      if (!f.length) continue;
      if (f.length > 1) return undefined;
      const c = f[0] as any;
      // the form of the field (without a form element: a few boxes further up) holds more than one field
      let scope: Element | null = c.form ?? c.closest('form,[role=form]');
      if (!scope) { scope = box; for (let j = 0; j < 4 && scope.parentElement && scope.parentElement !== document.body; j++) scope = scope.parentElement; }
      if (fieldsIn(scope).length > 1 || c.getAttribute('aria-invalid') === 'true') return c;
      for (let x: Element | null = c; x && x !== box.parentElement; x = x.parentElement) if (MARK.test(classOf(x))) return c;
      return undefined;
    }
    return undefined;
  };
  let seq = 0;
  /** the fields an error message was told about, by the id given for each (see ProbeMessage.fieldId) */
  const fieldIds = new WeakMap<Element, string>();
  /**
   * The text of an element on one line, without the text of lists and text areas inside it, cut at 60. The walk stops
   * once that much is read: a label a page made huge costs no more than a short one.
   */
  const wordsOf = (el: Element | null | undefined): string => {
    if (!el) return '';
    let s = '';
    const w = document.createTreeWalker(el, 4);
    for (let n = w.nextNode(), k = 0; n && k < 200 && s.length < 600; n = w.nextNode(), k++) {
      const p = (n as any).parentElement as Element | null;
      if (p && p !== el && p.closest('select,textarea,script,style')) continue;
      s += n.nodeValue ?? '';
    }
    return clip(s, 60);
  };
  /**
   * The label of a field, from the sources the listing names a field by and in its order: aria-label, what
   * aria-labelledby names, its label (for=, then one around it), a placeholder, a title. '' when it has none: a name or
   * an id is not a label. Read only for a field a message is tied to that has no ref yet.
   */
  const labelOf = (c: Element): string => {
    try {
      const aria = c.getAttribute('aria-label');
      if (aria?.trim()) return clip(aria, 60);
      const rn = c.getRootNode() as any;
      const by = c.getAttribute('aria-labelledby');
      if (by) { const t = clip(by.split(/\s+/).slice(0, 4).map((id) => wordsOf(rn.getElementById?.(id) ?? document.getElementById(id))).join(' '), 60); if (t) return t; }
      const id = c.getAttribute('id');
      if (id) { const t = wordsOf(rn.querySelector?.(`label[for="${CSS.escape(id)}"]`)); if (t) return t; }
      const t = wordsOf(c.closest('label'));
      if (t) return t;
      const ph = c.getAttribute('placeholder');
      if (ph?.trim()) return clip(ph, 60);
      const title = c.getAttribute('title');
      if (title?.trim()) return clip(title, 60);
    } catch { /* a page that broke what this reads: no label */ }
    return '';
  };
  /**
   * The field an error message is about, or undefined when it is about none: its ref ('' when it has none), and an id
   * for it when it is one field. Not for a group (a fieldset that names the message, radios or checkboxes of one name):
   * the message is then about all of them, and the first one's name would say otherwise.
   */
  const fieldAt = (el: Element, got?: { el?: Element }): { field: string; fieldId?: string; label?: string } | undefined => {
    const why: { group?: boolean } = {};
    const c = fieldOf(el, why);
    if (!c) return undefined;
    if (got) got.el = c;
    const field = c.getAttribute('data-fq') ?? '';
    if (why.group || several.has(c) || (c as any).type === 'radio') return { field };
    let id = fieldIds.get(c);
    if (!id) { id = `${frame}:f${++seq}`; fieldIds.set(c, id); }
    const label = field ? '' : labelOf(c);
    return label ? { field, fieldId: id, label } : { field, fieldId: id };
  };

  /**
   * What an action brought since the last drain: `came` the elements that were added, revealed or got new text, `held`
   * the parent of each (a message whose inner element changed). An element is fresh when it or a box around it came,
   * or when it holds what came: not when a neighbour in the same box did.
   */
  let came = new WeakSet<Element>(); let held = new WeakSet<Element>();
  const freshen = (el: Element | null) => { if (!el) return; came.add(el); if (el.parentElement) held.add(el.parentElement); };
  const isFresh = (el: Element) => { if (held.has(el)) return true; for (let x: Element | null = el, i = 0; x && i < 3; x = x.parentElement, i++) if (came.has(x)) return true; return false; };
  /**
   * the descriptions said for fields marked invalid, as they stood at the last drain, each with its field: each is said
   * once, and again when the same element with the same words is tied to another field (a message that moved)
   */
  let describedBefore = new Map<Element, { text: string; field: Element }>();
  /**
   * See ProbeData.described. `tied`: the elements a recognized error message was told with a field for in this drain,
   * `tiedFields` those fields: what they said is not said again, and a field with its message does not get its hint too.
   * Where some of a field's descriptions came with this window and others stood before it, only the new ones are said.
   */
  const describedNow = (tied: Element[], tiedFields: Set<Element>): NonNullable<ProbeData['described']> => {
    const out: NonNullable<ProbeData['described']> = []; const now = new Map<Element, { text: string; field: Element }>();
    const inv = document.querySelectorAll('[aria-invalid="true"]');
    // how many elements point to each id, counted once a drain and only when a field marked invalid points somewhere;
    // null on a page with more pointing elements than are counted: nothing is said there, as sharing cannot be ruled out
    let refs: Map<string, number> | null | undefined;
    const pointers = () => {
      if (refs !== undefined) return refs;
      const all = document.querySelectorAll('[aria-describedby],[aria-errormessage]');
      if (all.length > 600) return (refs = null);
      const m = new Map<string, number>();
      for (let i = 0; i < all.length; i++) {
        const own = new Set(`${all[i].getAttribute('aria-describedby') ?? ''} ${all[i].getAttribute('aria-errormessage') ?? ''}`.split(/\s+/));
        for (const id of own) if (id) m.set(id, (m.get(id) ?? 0) + 1);
      }
      return (refs = m);
    };
    for (let i = 0; i < inv.length && i < 30; i++) {
      const c = inv[i] as any;
      if (!c.matches(FIELD) || c.type === 'radio' || (c.type === 'checkbox' && c.name && document.getElementsByName(c.name).length > 1)) continue;
      if (!shown(c) && !Array.from((c.labels ?? []) as ArrayLike<Element>).some((l) => shown(l))) continue;
      const mine: Array<{ el: Element; text: string; by: 'errormessage' | 'describedby' }> = [];
      for (const by of ['errormessage', 'describedby'] as const) {
        const idrefs = String(c.getAttribute(`aria-${by}`) ?? '').split(/\s+/).filter(Boolean).slice(0, 4);
        for (const id of idrefs) {
          let d: Element | undefined;
          const p = pointers();
          if (!p) { describedBefore = new Map(); return []; }
          // a text more than one element points to, no such element, or an id two elements share: whose it is, is not known
          if (p.get(id) !== 1) continue;
          try {
            const same = document.querySelectorAll(`#${CSS.escape(id)}`);
            if (same.length !== 1) continue;
            d = same[0];
          } catch { continue; /* an id no selector can name */ }
          if (d === c || d.contains(c) || d.querySelector(FIELD) || !shown(d) || mine.some((m) => m.el === d)) continue;
          const text = textOf(d);
          if (!/\p{L}{2}/u.test(text)) continue;
          now.set(d, { text, field: c });
          const was = describedBefore.get(d);
          if ((was && was.text === text && was.field === c) || tied.some((x) => x === d || x.contains(d) || d.contains(x))) continue;
          mine.push({ el: d, text, by });
        }
      }
      if (!mine.length || tiedFields.has(c)) continue;
      const arrived = mine.filter((m) => isFresh(m.el));
      const say = (arrived.length && arrived.length < mine.length ? arrived : mine).slice(0, 2);
      let id = fieldIds.get(c);
      if (!id) { id = `${frame}:f${++seq}`; fieldIds.set(c, id); }
      const ref = c.getAttribute('data-fq') ?? ''; const label = ref ? '' : labelOf(c);
      for (const m of say) if (out.length < 12) out.push({ text: m.text, by: m.by, field: ref, fieldId: id, ...(label ? { label } : {}) });
    }
    describedBefore = now;
    return out;
  };

  /** the descriptions of fields not marked invalid that were shown at the last look, each as field|id|text; undefined: not looked yet, or not known */
  let hintBefore: Set<string> | undefined;
  /**
   * See ProbeData.hinted. What is shown now is compared with what was shown at the last look, by the field (its id or
   * name), the id it points to and the text: a page that draws its form again with the same help text brings nothing,
   * a message hidden and shown again does. Looked at when the window had mutations, and at the first drain: a drain of
   * a page that did nothing reads nothing for it. `tied`, `tiedFields`: as for describedNow.
   */
  const hintedNow = (tied: Element[], tiedFields: Set<Element>, mutated: boolean): { list: NonNullable<ProbeData['hinted']>; cut?: true } => {
    const first = hintBefore === undefined;
    if (!first && !mutated) return { list: [] };
    const all = document.querySelectorAll('[aria-describedby],[aria-errormessage]');
    if (!all.length) { hintBefore = new Set(); return { list: [] }; }
    if (all.length > 300) { hintBefore = undefined; return { list: [], cut: true }; }
    const refs = new Map<string, number>();
    for (let i = 0; i < all.length; i++) {
      const own = new Set(`${all[i].getAttribute('aria-describedby') ?? ''} ${all[i].getAttribute('aria-errormessage') ?? ''}`.split(/\s+/));
      for (const id of own) if (id) refs.set(id, (refs.get(id) ?? 0) + 1);
    }
    const now = new Set<string>(); const list: NonNullable<ProbeData['hinted']> = []; let over = false;
    for (let i = 0; i < all.length; i++) {
      const c = all[i] as any;
      const idrefs = String(c.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean).slice(0, 4);
      // a field the page marks invalid is describedNow's; a group is not one field
      if (!idrefs.length || !c.matches(FIELD) || c.type === 'radio' || c.getAttribute('aria-invalid') === 'true') continue;
      if (c.type === 'checkbox' && c.name && document.getElementsByName(c.name).length > 1) continue;
      let fieldShown: boolean | undefined;
      const who = c.getAttribute('id') || c.getAttribute('name') || '';
      for (const id of idrefs) {
        // a text more than one element points to, no such element, or an id two elements share: whose it is, is not known
        if (refs.get(id) !== 1) continue;
        let d: Element;
        try { const same = document.querySelectorAll(`#${CSS.escape(id)}`); if (same.length !== 1) continue; d = same[0]; } catch { continue; /* an id no selector can name */ }
        if (d === c || d.contains(c) || d.querySelector(FIELD) || !shown(d)) continue;
        const text = textOf(d);
        if (!/\p{L}{2}/u.test(text)) continue;
        fieldShown ??= shown(c) || Array.from((c.labels ?? []) as ArrayLike<Element>).some((l) => shown(l));
        if (!fieldShown) break;
        const key = `${who}|${id}|${text}`;
        now.add(key);
        if (!first && hintBefore!.has(key)) continue;
        // a recognized error message of the field says it already, and a field with its message does not get its hint too
        if (tiedFields.has(c) || tied.some((x) => x === d || x.contains(d) || d.contains(x))) continue;
        if (list.length >= (first ? 24 : 12)) { over = true; continue; }
        let fid = fieldIds.get(c);
        if (!fid) { fid = `${frame}:f${++seq}`; fieldIds.set(c, fid); }
        const label = labelOf(c);
        list.push({ text, field: c.getAttribute('data-fq') ?? '', fieldId: fid, ...(label ? { label } : {}), ...(first ? { first: true as const } : {}) });
      }
    }
    hintBefore = now;
    // a first look that could not keep every pair: what the document has is not known, and nothing can be compared with it
    return first && over ? { list: [], cut: true } : { list };
  };

  const ids = new WeakMap<Element, string>();
  const idOf = (el: Element) => { let id = ids.get(el); if (!id) { id = `${frame}:${++seq}`; ids.set(el, id); } return id; };
  /** a laxer test for a message just inserted: rendered at all (a toast fading in from opacity 0 counts) */
  const rendered = (el: Element) => { const e = el as any; return el.isConnected && (typeof e.checkVisibility !== 'function' || e.checkVisibility({ checkVisibilityCSS: true })); };
  /** messages believed visible: since the last drain or appeared in this window. Bounded: the oldest is forgotten. */
  const tracked = new Map<string, { el: Element; text: string; seen: boolean }>();
  const track = (id: string, el: Element, text: string, seen: boolean) => {
    const was = tracked.get(id);
    if (!was && tracked.size >= 300) tracked.delete(tracked.keys().next().value as string);
    tracked.set(id, { el, text, seen: seen || !!was?.seen });
  };
  let notes = new Set<Element>(); // NOTE elements visible at the last drain
  const lone = new WeakMap<Element, boolean>(); // DANGER elements: true when no note, in no note and in no control
  let lastState: string | undefined;

  const win = {
    mutations: 0, texts: [] as string[], messages: new Map<string, { el: Element; kind: string; text: string; tone: string; by: string }>(),
    invalid: [] as Array<{ name: string; message: string }>, marked: 0, click: undefined as ProbeData['click'], scrolled: false, images: [] as string[],
    toned: [] as Array<{ tone: string; text: string; by: string; field?: string }>,
  };
  const groups = new Set<string>();
  // A form that held values when a trusted click submitted it: what the page shows is compared with what it showed at
  // the click, so a submission the page cancels without a word can be told from one it answers (see ProbeData.form).
  let sent: { form: Element; text: string; styled: Set<Element>; filled: number; reads: number } | undefined;
  const pageText = () => (document.body as HTMLElement | null)?.innerText ?? '';
  const addText =(t: string) => { if (t && win.texts.length < 10 && !win.texts.includes(t)) win.texts.push(t); };
  const noteMessage = (el: Element) => {
    const text = textOf(el);
    if (!text) return;
    const id = idOf(el);
    if (win.messages.size < 20 || win.messages.has(id)) win.messages.set(id, { el, kind: kindOf(el), text, ...toneOf(el, text) });
    track(id, el, text, rendered(el));
  };

  // fastqa's own headed indicator (indicator.ts) is put under <html> after a call and taken away before the next one:
  // not a change of the page, as the ref a listing stamps on an element is none
  const ownLayer = (r: MutationRecord) => r.type === 'childList' && [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)].every((n) => (n as Element).localName === 'fastqa-visual');
  new MutationObserver((records) => {
    win.mutations += records.length;
    let budget = 40;
    for (const r of records) {
      if (r.target === document.documentElement && ownLayer(r)) { win.mutations--; continue; }
      if (budget <= 0) break;
      if (r.type === 'attributes') {
        const el = r.target as Element;
        if (r.attributeName === 'aria-invalid' && el.getAttribute('aria-invalid') === 'true') win.marked++;
        if (sent && (r.attributeName === 'class' || r.attributeName === 'style') && sent.form.contains(el)) sent.styled.add(el);
        // a pre-rendered message revealed by a class, style or hidden change is something the person sees
        if (/^(class|style|hidden|open|aria-hidden)$/.test(r.attributeName || '') && el.textContent?.trim()) {
          budget--;
          if (shown(el)) { freshen(el); addText(clip(el.textContent, 60)); if (el.matches?.(MSG)) noteMessage(el); }
        }
        continue;
      }
      budget--;
      const nodes: Node[] = r.type === 'childList' ? Array.from(r.addedNodes) : [r.target];
      for (const n of nodes) {
        const el = (n.nodeType === 1 ? n : n.parentElement) as Element | null;
        if (!el || SKIP.test(el.tagName)) continue;
        freshen(el);
        // inserted text counts even before it is visible: a toast that fades in from opacity 0 is still shown
        addText(clip(n.textContent || '', 60));
        const msg = el.closest?.(MSG);
        if (msg) noteMessage(msg);
        else if (n.nodeType === 1) el.querySelectorAll?.(MSG).forEach((m) => noteMessage(m));
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });

  // A change inside an open shadow root is a reaction of the page like any other: it is counted, so that a click whose
  // only effect is inside a web component is not called a click without effect. The observer above does not see into
  // shadow roots, and nothing tells when one is attached: the roots are looked for when a trusted pointer or click
  // event starts (the capture phase, before the page's own handlers), by a bounded walk of the page and of the roots
  // found. Only the count is taken: what stands in a shadow root is read by the listing, and a message in one is not
  // a message here, as before. A closed root cannot be reached and stays unwatched.
  const inShadow = new MutationObserver((records) => { win.mutations += records.length; });
  const watched = new WeakSet<Node>();
  let walked = -1000;
  const watchShadows = () => {
    walked = performance.now();
    const roots: Array<Document | ShadowRoot> = [document];
    for (let i = 0, seen = 0; i < roots.length && i < 200 && seen < 20000; i++) {
      const all = roots[i].querySelectorAll('*');
      for (let j = 0; j < all.length && seen < 20000; j++, seen++) {
        const sr = all[j].shadowRoot;
        if (!sr) continue;
        roots.push(sr);
        if (!watched.has(sr)) { watched.add(sr); inShadow.observe(sr, { subtree: true, childList: true, characterData: true, attributes: true }); }
      }
    }
  };
  addEventListener('pointerdown', (e) => { if (e.isTrusted) watchShadows(); }, true);
  // a click without a pointer before it (a key on a button): the same look, once
  addEventListener('click', (e) => { if (e.isTrusted && performance.now() - walked > 300) watchShadows(); }, true);

  // The browser fires "invalid" for every option of a required radio group: report the group once, by its legend or name.
  addEventListener('invalid', (e) => {
    const el = e.target as any;
    let name = nameOf(el);
    if (el.type === 'radio' && el.name) {
      const key = `${el.form?.id ?? ''}|${el.name}`;
      if (groups.has(key)) return;
      groups.add(key);
      name = clip(el.closest('fieldset')?.querySelector('legend')?.textContent || el.name, 40);
    }
    if (win.invalid.length < 8) win.invalid.push({ name, message: clip(el.validationMessage || '', 70) });
  }, true);
  addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const t = e.target as Element | null;
    const el = t?.closest?.('a,button,input,select,textarea,label,summary,[role]') ?? t;
    if (!el?.tagName) return;
    win.click = { tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '', type: String((el as any).type || '').toLowerCase(), href: el.getAttribute('href') || '', download: el.hasAttribute('download') };
    // the submit control of a form that holds values (a form that opens the mail program sends nothing to watch)
    sent = undefined;
    const by = t?.closest?.('button,input') as any;
    const form = by?.form as HTMLFormElement | null | undefined;
    const submits = !!by && (by.tagName === 'BUTTON' ? by.type === 'submit' : by.type === 'submit' || by.type === 'image');
    if (!form || !submits || /^\s*(mailto|tel|sms|javascript):/i.test(form.getAttribute('action') || '')) return;
    let filled = 0;
    for (let i = 0; i < form.elements.length && i < 300; i++) {
      const f = form.elements[i] as any;
      const text = f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && !/^(hidden|submit|button|image|reset|checkbox|radio|file|range|color)$/.test(f.type));
      if (text && String(f.value || '').trim() && shown(f)) filled++;
    }
    if (!filled) return;
    sent = { form, text: pageText(), styled: new Set(), filled, reads: 0 };
    win.click.submit = true;
  }, true);
  addEventListener('scroll', () => { win.scrolled = true; }, { capture: true, passive: true });
  addEventListener('error', (e) => {
    const el = e.target as any;
    if (el?.tagName !== 'IMG' || win.images.length >= 20) return;
    let src = el.currentSrc || el.src;
    if (!el.currentSrc && !el.getAttribute('src')) {
      // an empty src: el.src is then the page's own URL, and nothing was requested. A slot that is not rendered
      // (a template, a lazy placeholder) is not a defect; one that is shown is reported as what it is. Whether it is
      // shown is judged when the window is read (emptyNow): a slot outside the screen is often filled by a script when
      // it comes into view, and no person has seen it empty. Bounded: when full, the oldest is forgotten, so hundreds of
      // hidden ones (a second picture per card) never keep out one that is shown later.
      if (!empties.includes(el)) { if (empties.length >= 200) empties.shift(); empties.push(el); }
      return;
    }
    if (src && !win.images.includes(src)) win.images.push(src);
  }, true);
  /** images that reported an empty src and have not been judged yet (see emptyNow) */
  let empties: any[] = [];
  /**
   * The images with an empty src that a person sees now: still without a source, rendered and on the screen. One that
   * got a source or left the page is forgotten; one that is still outside the screen is kept for the next look.
   */
  const emptyNow = () => {
    const keep: any[] = [];
    for (const el of empties) {
      if (!el.isConnected || el.currentSrc || el.getAttribute('src')) continue;
      const r = el.getClientRects()[0];
      if (!r) { keep.push(el); continue; }
      if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) { keep.push(el); continue; }
      const src = 'empty-src:' + String(el.alt || '').slice(0, 60); // EMPTY_SRC: this function runs in the page and cannot see the module
      if (win.images.length < 20 && !win.images.includes(src)) win.images.push(src);
    }
    empties = keep;
  };

  /** a short fingerprint of what a click can change without touching the DOM tree: values, checks, popovers, dialogs */
  const state = () => {
    let h = 0; const add = (s: string) => { for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; };
    const fields = document.querySelectorAll('input,select,textarea');
    for (let i = 0; i < fields.length && i < 500; i++) {
      const f = fields[i] as any;
      add(f.type === 'checkbox' || f.type === 'radio' ? (f.checked ? '1' : '0') : String(f.value ?? ''));
    }
    let pop = 0; try { pop = document.querySelectorAll(':popover-open').length; } catch { /* no popover API */ }
    return `${h}|${pop}|${document.querySelectorAll('dialog[open]').length}`;
  };

  w.__fqProbe = {
    /** the id a field was told by, for the listing that names it (ProbeMessage.fieldId); undefined for any other element */
    fieldId: (el: Element): string | undefined => fieldIds.get(el),
    drain(): ProbeData {
      boxes = new Map();
      // messages and notes visible now, compared with the last drain: catches what became visible without new nodes
      const now = new Map<string, { el: Element; text: string }>();
      const all = document.querySelectorAll(MSG);
      for (let i = 0; i < all.length && now.size < 100; i++) { const el = all[i]; const text = textOf(el); if (text && shown(el)) now.set(idOf(el), { el, text }); }
      for (const [id, m] of now) {
        const before = tracked.get(id);
        if (!before || before.text !== m.text) { if (win.messages.size < 20) win.messages.set(id, { el: m.el, kind: kindOf(m.el), text: m.text, ...toneOf(m.el, m.text) }); }
        track(id, m.el, m.text, true);
      }
      const visibleTexts = new Set(Array.from(now.values(), (m) => m.text));
      const gone: string[] = [];
      for (const [id, m] of [...tracked]) {
        if (now.has(id) || shown(m.el)) continue;
        tracked.delete(id);
        // never shown: not "gone". Re-rendered with the same text: still there for the person.
        if (m.seen && !visibleTexts.has(m.text)) gone.push(id);
      }
      const noteEls = new Set<Element>();
      const tied: Element[] = []; const tiedFields = new Set<Element>();
      const tie = (el: Element) => { const got: { el?: Element } = {}; const at = fieldAt(el, got); if (at?.fieldId) { tied.push(el); if (got.el) tiedFields.add(got.el); } return at; };
      const n = document.querySelectorAll(NOTE);
      for (let i = 0; i < n.length && noteEls.size < 100; i++) { const el = n[i]; if (el.textContent?.trim() && shown(el)) noteEls.add(el); }
      // Text the page colours as danger beside one field ("help is-danger", "text-danger" under an input) is a refusal of
      // that field, in any language. Only there, with words, and no control: a red badge with a count, a red price or a
      // "Delete" button has the same class and is no message.
      const dn = document.querySelectorAll(DANGER);
      for (let i = 0; i < dn.length && i < 100 && noteEls.size < 100; i++) {
        const el = dn[i];
        let alone = lone.get(el); // not a note already, in none, in no control: where it stands, judged once
        if (alone === undefined) { alone = !el.matches(NOTE) && !el.parentElement?.closest(NOTE) && !el.closest(CONTROL); lone.set(el, alone); }
        if (!alone || !/\p{L}{2}/u.test(el.textContent || '') || !shown(el) || !fieldOf(el)) continue;
        noteEls.add(el);
      }
      for (const el of noteEls) {
        if (notes.has(el)) continue;
        const text = clip(el.textContent || '', 60);
        addText(text);
        const { tone, by } = toneOf(el, text);
        if (!tone || win.toned.length >= 6) continue;
        const at = tone === 'error' ? tie(el) : undefined;
        win.toned.push(at ? { tone, text, by, ...at } : { tone, text, by });
      }
      notes = noteEls;
      // progress indicators visible now (a spinner that never goes away is a finding only when it outlives its requests)
      // Only one on the screen: the placeholder of a part that loads when it comes near the screen says "loading" far
      // below it, and no person is waiting on it. Each is named, so that a lead about it can be looked at.
      const busy: string[] = []; const busyWhat: Record<string, string> = {}; const busyShown: string[] = [];
      const b = document.querySelectorAll(BUSY);
      // shown: every one on the page, on the screen or not, so that one that was there before an action that scrolls
      // to it is known as such (a widget per row named like a spinner)
      for (let i = 0; i < b.length && i < 300; i++) {
        const el = b[i];
        if (el.tagName === 'IMG' || el === document.body || el === document.documentElement || !isBusy(el) || !shown(el)) continue;
        busyShown.push(idOf(el));
        if (busy.length >= 10) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
        const id = idOf(el); const cls = typeof (el as any).className === 'string' ? clip((el as any).className, 40) : ''; const role = el.getAttribute('role'); const said = clip((el as HTMLElement).innerText || '', 40);
        busy.push(id);
        busyWhat[id] = `<${el.tagName.toLowerCase()}${el.id ? ` id="${clip(el.id, 30)}"` : ''}${cls ? ` class="${cls}"` : ''}${role ? ` role="${role}"` : ''}>${said ? ` "${said}"` : ''}`;
      }
      const s = state();
      const changed = lastState !== undefined && s !== lastState;
      lastState = s;
      emptyNow();
      let form: ProbeData['form'];
      if (sent) {
        form = { filled: sent.filled, shown: shown(sent.form), same: pageText() === sent.text, styled: sent.styled.size };
        if (++sent.reads >= 3) sent = undefined; // its own window, the gap after it and one late look: then it is history
      }
      const messages: ProbeData['messages'] = Array.from(win.messages, ([id, m]) => {
        if (!m.tone) return { id, kind: m.kind, text: m.text };
        const at = m.tone === 'error' ? tie(m.el) : undefined;
        return { id, kind: m.kind, text: m.text, tone: m.tone as Tone, by: m.by as 'class' | 'words', ...(at ?? {}) };
      });
      let described: ProbeData['described'];
      try { described = describedNow(tied, tiedFields); } catch { /* a page that broke what this reads: nothing is said */ }
      let hinted: ReturnType<typeof hintedNow> | undefined;
      try { hinted = hintedNow(tied, tiedFields, win.mutations > 0); } catch { hintBefore = undefined; /* a page that broke what this reads: nothing is said, nothing is known */ }
      came = new WeakSet(); held = new WeakSet();
      const out: ProbeData = {
        mutations: win.mutations, texts: win.texts, invalid: win.invalid, marked: win.marked, click: win.click, scrolled: win.scrolled, images: win.images,
        messages, gone, changed,
        ...(win.toned.length ? { toned: win.toned as ProbeData['toned'] } : {}),
        ...(described?.length ? { described } : {}),
        ...(hinted?.list.length ? { hinted: hinted.list } : {}),
        ...(hinted?.cut ? { hintedCut: true as const } : {}),
        ...(busy.length ? { busy, busyWhat } : {}),
        ...(busyShown.length ? { busyShown } : {}),
        ...(form ? { form } : {}),
        doc: frame,
      };
      win.mutations = 0; win.texts = []; win.messages = new Map(); win.invalid = []; win.marked = 0; win.click = undefined; win.scrolled = false; win.images = []; win.toned = [];
      groups.clear(); boxes = new Map();
      return out;
    },
  };
}

/** Merges probe windows (several frames, or several windows in a row) into one. */
export function mergeProbes(parts: Array<ProbeData | undefined>): ProbeData | undefined {
  const got = parts.filter((p): p is ProbeData => !!p);
  if (!got.length) return undefined;
  return {
    mutations: got.reduce((a, p) => a + p.mutations, 0),
    texts: got.flatMap((p) => p.texts).slice(0, 10),
    messages: got.flatMap((p) => p.messages),
    gone: got.flatMap((p) => p.gone),
    invalid: got.flatMap((p) => p.invalid),
    marked: got.reduce((a, p) => a + p.marked, 0),
    changed: got.some((p) => p.changed),
    click: got.find((p) => p.click)?.click,
    scrolled: got.some((p) => p.scrolled),
    images: got.flatMap((p) => p.images),
    ...(got.some((p) => p.toned?.length) ? { toned: got.flatMap((p) => p.toned ?? []).slice(0, 6) } : {}),
    ...(got.some((p) => p.described?.length) ? { described: got.flatMap((p) => p.described ?? []).slice(0, 12) } : {}),
    ...(got.some((p) => p.hinted?.length) ? { hinted: got.flatMap((p) => p.hinted ?? []).slice(0, 36) } : {}),
    ...(got.some((p) => p.hintedCut) ? { hintedCut: true as const } : {}),
    ...(got.some((p) => p.busy?.length) ? { busy: [...new Set(got.flatMap((p) => p.busy ?? []))].slice(0, 20), busyWhat: Object.assign({}, ...got.map((p) => p.busyWhat ?? {})) } : {}),
    ...(got.some((p) => p.busyShown?.length) ? { busyShown: [...new Set(got.flatMap((p) => p.busyShown ?? []))].slice(0, 300) } : {}),
    // the latest look at a submitted form is the one that counts
    ...(got.some((p) => p.form) ? { form: [...got].reverse().find((p) => p.form)!.form } : {}),
  };
}
