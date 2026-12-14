/**
 * The journal of a run (FQA-200, FQA-210): what a script did, in order, kept apart from the call that started it, so
 * that an agent can read what happened since a cursor while the run is paused or after it ended, without the browser
 * being asked anything (no evaluation, nothing in flight). Each event has a sequence number; a read gives the events
 * after a cursor and the cursor to ask next. Bounded: the oldest events go first, and a reader whose cursor fell behind
 * them is told which ones are gone (a gap is said, never shown as nothing having happened). Texts are redacted before
 * they are kept and are one line each: page text in them stays data.
 */
import { oneLine } from './util/text.js';

export type RunState = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'expired';
export const TERMINAL: ReadonlySet<RunState> = new Set(['completed', 'failed', 'cancelled', 'expired']);
export type JournalKind = 'run' | 'action' | 'check' | 'finding' | 'lead' | 'log' | 'checkpoint' | 'intervention' | 'note';
export interface JournalEvent { seq: number; ms: number; kind: JournalKind; text: string }

/** Events one run keeps, and their size in UTF-16 code units (each event counted 32 more): a run holds at most
 *  about 128 KB of journal in memory and gives at most about 192 KB of UTF-8 in reads, whatever the script (FQA-228);
 *  one event's text. */
const MAX_EVENTS = 400; const MAX_BYTES = 64_000; const TEXT_MAX = 300;
/** Events one read gives at most. */
export const READ_MAX = 80;

export class Journal {
  private ev: JournalEvent[] = [];
  private bytes = 0;
  private next = 1;
  readonly t0 = Date.now();
  constructor(private readonly redact: (s: string) => string) {}
  add(kind: JournalKind, text: string): number {
    const t = oneLine(this.redact(text)).slice(0, TEXT_MAX);
    this.ev.push({ seq: this.next, ms: Date.now() - this.t0, kind, text: t });
    this.bytes += t.length + 32;
    while (this.ev.length > MAX_EVENTS || this.bytes > MAX_BYTES) { const x = this.ev.shift()!; this.bytes -= x.text.length + 32; }
    return this.next++;
  }
  /** The last sequence number given (0 before the first event). */
  get latest(): number { return this.next - 1; }
  /** The oldest sequence number still kept. */
  get oldest(): number { return this.ev[0]?.seq ?? this.next; }
  /** Events after `cursor`, at most READ_MAX; `gap`: events after the cursor that are no longer kept. */
  after(cursor: number): { events: JournalEvent[]; gap?: [number, number]; more: boolean } {
    const from = Math.max(0, Math.floor(cursor));
    const gap: [number, number] | undefined = from + 1 < this.oldest && this.latest > from ? [from + 1, Math.min(this.oldest - 1, this.latest)] : undefined;
    const all = this.ev.filter((e) => e.seq > from);
    return { events: all.slice(0, READ_MAX), ...(gap ? { gap } : {}), more: all.length > READ_MAX };
  }
}
