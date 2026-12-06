// The plan of a session: the checks the user asked for, as the agent passed them on once (open {plan}), and the batches
// that name one of them (open or act {plan_item}). A result says what of the plan has not been run yet, when that changed.
// Coverage is measured against this list only: fastqa cannot know which pages of a site matter, the person's request
// does. With no plan nothing is said, and nothing is ever guessed from the site.
//
// The line is kept to what only the plan can say. Whether a batch asserted anything and whether a check failed are in
// the result already (its head and its QA line); in test runs a line that repeated them was printed on nearly every
// call and said "run without a check" for 15 of 17 items, because agents read the results instead of asserting.

const q = JSON.stringify;
const clip = (s: string, n: number) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** 2, 3, 4, 7 → "2–4, 7" */
function ranges(ns: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i + 1 ? `${ns[i]}–${ns[j]}` : j > i ? `${ns[i]}, ${ns[j]}` : String(ns[i]));
    i = j;
  }
  return out.join(', ');
}

export class Plan {
  private items: Array<{ text: string; run: boolean }>;
  private untaggedSaid = false;
  constructor(texts: string[]) { this.items = texts.map((t) => ({ text: clip(t, 200), run: false })); }

  /** The line of the open that gave the plan. */
  noted(): string {
    const n = this.items.length;
    return `plan: ${n} item${n === 1 ? '' : 's'} · pass plan_item (${n === 1 ? '1' : `1–${n}`}) with each open or act that tests one`;
  }

  /** The items no batch has run: by number (the agent holds the list), the last two in words. */
  private left(): string {
    const open = this.items.flatMap((x, i) => (x.run ? [] : [i + 1]));
    if (!open.length) return '';
    return `not yet ${open.length <= 2 ? open.map((n) => `${n} ${q(clip(this.items[n - 1].text, 60))}`).join(', ') : ranges(open)}`;
  }

  /**
   * A batch ended. `item`: the plan item it named (1-based), if any; `ran`: its actions ran (a failed check is a
   * verdict, a failed action is not a run). Returns the line to add to the result, or '' when the plan stands as it stood.
   */
  note(item: number | undefined, ran: boolean): string {
    if (item === undefined) {
      const left = this.left();
      if (!left || this.untaggedSaid) return '';
      this.untaggedSaid = true;
      return `plan: no plan_item on this batch · ${left}`;
    }
    const it = this.items[item - 1];
    if (!it) return `plan: no item ${item}, the plan has ${this.items.length}`;
    if (it.run || !ran) return '';
    it.run = true;
    return `plan: ${this.left() || `all ${this.items.length} items run`}`;
  }
}

/** For a session that has no plan: an item named anyway is said, a batch without one says nothing. */
export const noPlan = (item: number | undefined) => (item === undefined ? '' : `plan: plan_item ${item} was given, but this session has no plan (open {plan})`);
