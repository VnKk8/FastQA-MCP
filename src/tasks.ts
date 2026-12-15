/**
 * The MCP Tasks extension (io.modelcontextprotocol/tasks, protocol revision 2026-07-28) around FastQA's own runtime: a
 * long act (or a flow run) that a client that declared the extension sends is answered at once with a task, and runs
 * on as the same call would have run (the same tool handler, runner, observer and lane). The client asks for its state
 * and result with tasks/get, and stops it with tasks/cancel. No second engine: the task is the tool call, carried on.
 *
 * What the SDK gives (MCP SDK v2, experimental extension API): middleware around tools/call and handlers for the
 * extension's methods. What it does not give, so this file does: the task records, their lifetime, cancellation.
 * Clients that did not declare the extension, and every 2025 connection, get the ordinary answer to the call: they never
 * see a task (the specification forbids it).
 *
 * Bounded: at most MAX_TASKS records at a time; a finished one is kept TTL_MS for its result, then dropped. A task runs
 * in its lane alone: another call of that lane is refused while it runs (taskOfLane), never run between its steps.
 * Input (FQA-220): a call that needs the person's answer (qa.ask, an ask step, the review's form) or the client's roots
 * returns an input-required result. As a task, that is the task's state, as the extension specifies: input_required,
 * with the requests in tasks/get under keys never used twice in the task's life; tasks/update answers them, and the
 * same call goes on with the answers (the tool handler is called again with them, as the multi-round-trip resend would
 * call it). A task waits for its answer TTL_MS at most: then it ends (completed, with an error result) and what waited
 * (a run at its question) is given up, as tasks/cancel gives it up.
 * Not done here: task status notifications on subscriptions (tasks/get is the specified way to follow a task; the SDK
 * cannot send an extension's notifications yet, and no host this was tested with listens for them).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { acceptsUpdate } from './ask.js';
import { z } from 'zod';
import type { ServerExtension } from '@modelcontextprotocol/server';

export const TASKS_ID = 'io.modelcontextprotocol/tasks';
const CLIENT_CAPS = 'io.modelcontextprotocol/clientCapabilities';
/** How long a finished task keeps its result for tasks/get. */
const TTL_MS = 10 * 60_000;
/** How often a client is asked to look again. */
const POLL_MS = 500;
/** Tasks held at once (running and finished); a new one past it is not made a task: the call is answered as usual. */
const MAX_TASKS = 32;

type Status = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
interface Waiting {
  /** the requests as tasks/get gives them (key → request), and each key's name in the call's own input-required result */
  requests: Record<string, unknown>; names: Record<string, string>; state?: string; since: number;
  /** the call to go on with: called again with the answers */
  again: (inputResponses: Record<string, unknown>, state: string | undefined) => void;
}
interface TaskRecord {
  taskId: string; status: Status; createdAt: string; lastUpdatedAt: string; endsMs?: number;
  lane: string; abort: AbortController;
  result?: Record<string, unknown>; error?: { code: number; message: string };
  waiting?: Waiting; rounds: number;
}

const tasks = new Map<string, TaskRecord>();
// A client can reuse a JSON-RPC id as soon as the task receipt is sent.
// Bind the signal to the executing continuation instead of indexing by wire id.
const current = new AsyncLocalStorage<TaskRecord>();
let n = 0;
export const taskSignal = () => current.getStore()?.abort.signal;
export function taskOfLane(lane: string): string | undefined {
  for (const t of tasks.values()) if (t.status === 'working' && t.lane === lane && t !== current.getStore()) return t.taskId;
}

const now = () => new Date().toISOString();
/** What gives up a task's waiting call (a run at its question): set by the extension's options. */
let giveUp: ((state?: string) => void | Promise<void>) | undefined;
/** The record keeps the outcome of this Task, independent of any wire id. */
function settle(r: TaskRecord, how: { result?: Record<string, unknown>; error?: { code: number; message: string }; status?: Status }): void {
  r.waiting = undefined;
  r.status = how.status ?? (r.abort.signal.aborted ? 'cancelled' : how.error ? 'failed' : 'completed');
  if (how.result) r.result = how.result;
  if (how.error) r.error = how.error;
  r.lastUpdatedAt = now(); r.endsMs = Date.now();
}
function sweep(): void {
  const t = Date.now();
  for (const [id, r] of tasks) {
    // an answer that never came: the task ends, and what waited for it is given up (a run at its question)
    if (r.status === 'input_required' && r.waiting && t - r.waiting.since > TTL_MS) {
      void Promise.resolve(giveUp?.(r.waiting?.state)).catch(() => undefined);
      settle(r, { status: 'completed', result: { content: [{ type: 'text', text: `No answer came within ${TTL_MS / 60_000} minutes: what asked was given up. Nothing more ran.` }], isError: true } });
    }
    if (r.status !== 'working' && r.status !== 'input_required' && r.endsMs !== undefined && t - r.endsMs > TTL_MS) { tasks.delete(id); }
  }
}
const view = (r: TaskRecord) => ({
  taskId: r.taskId, status: r.status, createdAt: r.createdAt, lastUpdatedAt: r.lastUpdatedAt, ttlMs: TTL_MS, pollIntervalMs: POLL_MS,
  ...(r.status === 'input_required' && r.waiting ? { inputRequests: r.waiting.requests } : {}),
  ...(r.status === 'completed' && r.result ? { result: r.result } : {}), ...(r.status === 'failed' && r.error ? { error: r.error } : {}),
});
const isInputRequired = (x: unknown): x is { resultType: 'input_required'; inputRequests?: Record<string, unknown>; requestState?: string } =>
  !!x && typeof x === 'object' && (x as { resultType?: unknown }).resultType === 'input_required';
const unknownTask = (taskId: string) => Object.assign(new Error(`Unknown task ${JSON.stringify(taskId)} (finished tasks are kept ${TTL_MS / 60_000} minutes)`), { code: -32602 });

/**
 * The extension. `asTask` decides which calls become tasks (the server is the sole decider): long ones only, since a
 * task costs the client at least one more request. `laneOf` names a call's lane, as the call order does.
 */
export function tasksExtension(o: { asTask: (tool: string, args: Record<string, unknown>) => boolean; laneOf: (args: Record<string, unknown>) => string; inUse?: (lane: string) => boolean; giveUp?: (state?: string) => void | Promise<void> }): ServerExtension {
  giveUp = o.giveUp;
  return {
    id: TASKS_ID,
    setup(ctx) {
      ctx.use('tools/call', async (request, rctx, next) => {
        const env = (rctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
        const caps = env[CLIENT_CAPS] as { extensions?: Record<string, unknown> } | undefined;
        const params = (request.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const args = params.arguments ?? {};
        sweep();
        if (!caps?.extensions || !(TASKS_ID in caps.extensions) || !params.name || !o.asTask(params.name, args) || tasks.size >= MAX_TASKS) return next(request, rctx);
        // Reserve once before dispatch so a simultaneous second Task cannot
        // take this lane while the SDK is still validating the first handler.
        const lane = o.laneOf(args);
        if (taskOfLane(lane) || rctx.mcpReq.signal?.aborted) return next(request, rctx);
        const at = now();
        const r: TaskRecord = { taskId: `T-${++n}-${Math.random().toString(36).slice(2, 10)}`, status: 'working', createdAt: at, lastUpdatedAt: at, lane, abort: new AbortController(), rounds: 0 };
        tasks.set(r.taskId, r);
        // the call runs on as it would have: its answer becomes the task's result; an input-required answer becomes the
        // task's input_required state, and tasks/update's answers call it again
        const go = (c: typeof rctx) => {
          void Promise.resolve().then(() => current.run(r, () => next(request, c))).then(
            (res) => {
              if (isInputRequired(res) && r.abort.signal.aborted) void Promise.resolve(giveUp?.(res.requestState)).catch(() => undefined);
              if (isInputRequired(res) && !r.abort.signal.aborted && res.inputRequests && Object.keys(res.inputRequests).length) {
                r.rounds++;
                const requests: Record<string, unknown> = {}; const names: Record<string, string> = {};
                for (const [k, v] of Object.entries(res.inputRequests)) { const key = `${k}-${r.rounds}`; requests[key] = v; names[key] = k; }
                r.waiting = { requests, names, ...(res.requestState ? { state: res.requestState } : {}), since: Date.now(),
                  again: (inputResponses, state) => { r.status = 'working'; r.lastUpdatedAt = now(); go({ ...c, mcpReq: { ...c.mcpReq, inputResponses, requestState: () => state } } as typeof rctx); } };
                r.status = 'input_required'; r.lastUpdatedAt = now();
                return;
              }
              // an input-required answer with no requests to show (or one that came after a cancel) ends the task as it is
              settle(r, { result: res as Record<string, unknown> });
            },
            (e) => settle(r, { error: { code: Number((e as { code?: number })?.code) || -32603, message: String((e as Error)?.message ?? e).split('\n')[0].slice(0, 300) } }),
          );
        };
        go(rctx);
        return { resultType: 'task', ...view(r) } as never;
      });
      ctx.setRequestHandler('tasks/get', { params: z.object({ taskId: z.string() }).passthrough() }, async ({ taskId }) => {
        sweep(); // an expired task is gone on every lookup, not only when a new one starts
        const r = tasks.get(taskId);
        if (!r) throw unknownTask(taskId);
        return { resultType: 'complete', ...view(r) } as never;
      });
      ctx.setRequestHandler('tasks/cancel', { params: z.object({ taskId: z.string() }).passthrough() }, async ({ taskId }) => {
        sweep();
        const r = tasks.get(taskId);
        if (!r) throw unknownTask(taskId);
        if (r.status !== 'working' && r.status !== 'input_required') throw Object.assign(new Error(`Task ${taskId} has ended (${r.status}): nothing to cancel`), { code: -32602 });
        // cooperative: no new step starts, the step that runs stops at its next wait; what ran may have changed data
        r.abort.abort();
        r.lastUpdatedAt = now();
        // a task that waits for an answer runs nothing: it is cancelled now, and what waited is given up
        // (answered once what waited has ended: a call right after the cancel finds the lane free)
        if (r.status === 'input_required') { const state = r.waiting?.state; settle(r, { status: 'cancelled' }); await Promise.resolve(giveUp?.(state)).catch(() => undefined); }
        return { resultType: 'complete' } as never;
      });
      ctx.setRequestHandler('tasks/update', { params: z.object({ taskId: z.string() }).passthrough() }, async ({ taskId }, uctx) => {
        sweep();
        // the SDK lifts a request's inputResponses off its params onto the context (a reserved key of 2026-07-28)
        const inputResponses = (uctx as { mcpReq?: { inputResponses?: Record<string, unknown> } } | undefined)?.mcpReq?.inputResponses;
        const r = tasks.get(taskId);
        if (!r) throw unknownTask(taskId);
        // eventually consistent: an answer for a task that no longer waits, or for keys it does not wait on, is ignored
        const w = r.waiting;
        if (r.status !== 'input_required' || !w || !inputResponses) return { resultType: 'complete' } as never;
        const got: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(inputResponses)) if (Object.hasOwn(w.names, k)) got[w.names[k]] = v;
        if ('ask' in got && !acceptsUpdate(w.state, got.ask)) throw Object.assign(new Error('Invalid form response. Answer the pending question.'), {code:-32602});
        if (!Object.keys(got).length) return { resultType: 'complete' } as never;
        // every request of the round answered: the call goes on; until then the answers wait with the requests
        const want = Object.values(w.names);
        const have = { ...((w as Waiting & { got?: Record<string, unknown> }).got ?? {}), ...got };
        if (taskOfLane(r.lane) || o.inUse?.(r.lane)) throw Object.assign(new Error('Lane busy. Retry this update.'), {code:-32602});
        if (want.every((k) => k in have)) { r.waiting = undefined; w.again(have, w.state); }
        else (w as Waiting & { got?: Record<string, unknown> }).got = have;
        return { resultType: 'complete' } as never;
      });
    },
  };
}
