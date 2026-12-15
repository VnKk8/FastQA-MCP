/** The part of an MCP transport this module needs (the SDK's stdio transport fits). */
export interface OrderableTransport {
  onmessage?: (message: any, extra?: any) => void;
  send(message: any, options?: any): Promise<void>;
}

/** Tool calls that may wait for their turn, over all lanes. A client that sends more than this without reading answers gets an error. */
export const MAX_WAITING_CALLS = 1000;
/** Lane names: short plain ASCII. Anything else is refused, never normalized into another (possibly existing) lane. */
export const LANE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
/** The lane of calls that name none: the one session every client had before lanes existed. */
export const DEFAULT_LANE = '';
/** Calls whose lane is not a valid name queue here, apart from every real lane, and are refused by their handler. */
export const INVALID_LANE = '\u0000invalid';
/** How long a cancelled call that never reached its handler (the SDK still validating it) may keep its lane. */
const ABANDON_MS = 1000;

/**
 * A control call of a script run: act {run: {op: "cancel" | "pause"}} and evidence {view: "run"}. It signals the run or
 * reads its journal, never the browser, so it is handed over at once: queued behind the very run it controls, a cancel
 * would wait for that run to end by itself (FQA-200). Its handler takes no turn of the lane and never its signal.
 */
export function isControlCall(message: any): boolean {
  const p = message?.params; const a = p?.arguments;
  if (!a || typeof a !== 'object') return false;
  return (p.name === 'act' && (a.run?.op === 'cancel' || a.run?.op === 'pause')) || (p.name === 'evidence' && a.view === 'run');
}

/** The queue a tools/call belongs to, decided from its raw arguments before any validation. */
export function laneKey(message: any): string {
  const lane = message?.params?.arguments?.lane;
  if (lane === undefined) return DEFAULT_LANE;
  return typeof lane === 'string' && LANE_NAME.test(lane) ? lane : INVALID_LANE;
}

/** What a tool handler tells the order about its call. */
export interface Gate {
  /**
   * The handler of request `id` starts. false: the call was cancelled before it got here (or given up on), so it must do
   * nothing at all. Unknown ids (a call that did not come through the transport) are let through.
   */
  enter(id: string | number): boolean;
  /** The handler of request `id` has finished completely: everything it started has settled or been given up. */
  exit(id: string | number): void;
  /** Shutdown: waiting calls are dropped and new ones refused. */
  stop(): void;
  inUse(key: string): boolean;
  /** Calls running or waiting per lane (diagnostics and tests). */
  readonly load: () => Record<string, number>;
}

interface Turn { id: string | number; entered: boolean; finished: boolean; responded: boolean; cancelled: boolean; abandoned: boolean }
interface Lane { busy?: Turn; waiting: Array<{ message: any; extra: any }> }

const idKey = (id: unknown) => `${typeof id}:${String(id)}`;

/**
 * Hands `tools/call` requests to the server in the order they arrived, one at a time per lane.
 *
 * The SDK validates the arguments of a call asynchronously before it runs the tool. When several calls arrive in one
 * read, a call with a small schema (snapshot) finishes validating first and would run ahead of calls that arrived before
 * it (act). So the lane of a call is read from its raw arguments here, before validation, and the next call of a lane is
 * handed over only when the previous one is over. Calls of different lanes (parallel sessions) run at the same time.
 * Everything else (initialize, tools/list, pings, notifications) passes straight through. Call it after
 * `server.connect(transport)`.
 *
 * A call is over when its answer has been sent and its handler has finished. A cancelled call gets no answer (the SDK
 * suppresses it), so its turn ends when its handler has finished: a cancelled batch that is still waiting for the
 * browser never overlaps the next call of its lane (FQA-18). Handlers report through the returned Gate; a call whose
 * handler never reports (an argument error answered by the SDK) ends with its answer.
 */
export function inArrivalOrder(transport: OrderableTransport, maxWaiting = MAX_WAITING_CALLS, o: { abandonMs?: number } = {}): Gate {
  const deliver = transport.onmessage;
  if (!deliver) throw new Error('inArrivalOrder: connect the server to the transport first');
  const send = transport.send.bind(transport);
  const lanes = new Map<string, Lane>();
  /** running call id -> its lane key */
  const active = new Map<string, string>();
  let waitingTotal = 0;
  let stopped = false;
  const abandonMs = o.abandonMs ?? ABANDON_MS;

  const refuse = (id: unknown, message: string) => void send({ jsonrpc: '2.0', id, error: { code: -32000, message } }).catch(() => undefined);
  const start = (key: string, lane: Lane, w: { message: any; extra: any }) => {
    lane.busy = { id: w.message.id, entered: false, finished: false, responded: false, cancelled: false, abandoned: false };
    active.set(idKey(w.message.id), key);
    try { deliver(w.message, w.extra); } catch (e) { next(key, lane.busy); throw e; }
  };
  function next(key: string, turn: Turn) {
    const lane = lanes.get(key);
    if (!lane || lane.busy !== turn) return; // that turn already ended
    active.delete(idKey(turn.id));
    lane.busy = undefined;
    const w = lane.waiting.shift();
    if (w) { waitingTotal--; start(key, lane, w); } else lanes.delete(key);
  }
  const turnOf = (id: unknown): [string, Turn] | undefined => {
    const key = active.get(idKey(id));
    const t = key === undefined ? undefined : lanes.get(key)?.busy;
    return t && idKey(t.id) === idKey(id) ? [key!, t] : undefined;
  };

  transport.onmessage = (message, extra) => {
    if (message?.method === 'tools/call' && message.id !== undefined && message.id !== null) {
      if (stopped) return refuse(message.id, 'The server is shutting down.');
      if (active.has(idKey(message.id)) || [...lanes.values()].some((l) => l.waiting.some((w) => idKey(w.message.id) === idKey(message.id)))) {
        return refuse(message.id, 'A call with this request id is still running or waiting. Use a new id for every request.');
      }
      if (isControlCall(message)) return deliver(message, extra);
      const key = laneKey(message);
      let lane = lanes.get(key);
      if (!lane) { lane = { waiting: [] }; lanes.set(key, lane); }
      if (!lane.busy) start(key, lane, { message, extra });
      else if (waitingTotal < maxWaiting) { lane.waiting.push({ message, extra }); waitingTotal++; }
      else refuse(message.id, `Too many tool calls are waiting (limit ${maxWaiting}). Wait for answers before sending more.`);
      return;
    }
    if (message?.method === 'notifications/cancelled') {
      const id = message.params?.requestId;
      for (const lane of lanes.values()) {
        const i = lane.waiting.findIndex((w) => idKey(w.message.id) === idKey(id));
        if (i >= 0) { lane.waiting.splice(i, 1); waitingTotal--; return; } // cancelled before its turn: it never runs and needs no answer
      }
      deliver(message, extra); // the SDK aborts the call's signal; the handler stops at its next step
      const hit = turnOf(id);
      if (hit) {
        const [key, t] = hit;
        t.cancelled = true;
        if (t.finished) next(key, t);
        else if (!t.entered) {
          // still being validated by the SDK. Its handler, if it comes, is told to do nothing (enter -> false). If the SDK
          // gives up on it without calling the handler, nothing would ever end this turn: give it up after a moment.
          setTimeout(() => { if (!t.entered) { t.abandoned = true; next(key, t); } }, abandonMs).unref?.();
        }
      }
      return;
    }
    deliver(message, extra);
  };

  transport.send = async (message, options) => {
    try { await send(message, options); }
    finally {
      if (message && message.id !== undefined && message.id !== null && ('result' in message || 'error' in message)) {
        const hit = turnOf(message.id);
        if (hit) {
          const [key, t] = hit;
          t.responded = true;
          // answered without a handler (argument error), or answered after the handler finished
          if (!t.entered || t.finished) next(key, t);
        }
      }
    }
  };

  return {
    enter(id) {
      const hit = turnOf(id);
      if (!hit) return true;
      const [, t] = hit;
      if (t.cancelled || t.abandoned) return false;
      t.entered = true;
      return true;
    },
    exit(id) {
      const hit = turnOf(id);
      if (!hit) return;
      const [key, t] = hit;
      t.finished = true;
      // a cancelled call is never answered; an answered one ends now. Otherwise the answer is on its way (sent right after
      // the handler returns): it ends the turn, with a bounded fallback in case it is never written.
      if (t.cancelled || t.responded) next(key, t);
      else setTimeout(() => next(key, t), 2000).unref?.();
    },
    stop() {
      stopped = true;
      for (const lane of lanes.values()) { waitingTotal -= lane.waiting.length; lane.waiting = []; }
    },
    inUse: key => lanes.has(key),
    load: () => Object.fromEntries([...lanes].map(([k, l]) => [k === DEFAULT_LANE ? '(default)' : k, (l.busy ? 1 : 0) + l.waiting.length])),
  };
}
