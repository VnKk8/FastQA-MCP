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
 * Not done here: task status notifications on subscriptions (tasks/get is the specified way to follow a task, and no
 * host this was tested with listens for them), and input requests (FastQA never asks the client for input).
 */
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

type Status = 'working' | 'completed' | 'failed' | 'cancelled';
interface TaskRecord {
  taskId: string; status: Status; createdAt: string; lastUpdatedAt: string; endsMs?: number;
  lane: string; requestId: string | number; abort: AbortController;
  result?: Record<string, unknown>; error?: { code: number; message: string };
}

const tasks = new Map<string, TaskRecord>();
/**
 * The request a task carries on, by its JSON-RPC id, while it runs: the tool wrapper takes the task's cancellation
 * signal from here. A request id is not a task's identity: once the task has ended its id may be used again, and the
 * entry is removed then (FQA-201), so a later call with the same id is its own call and never inherits the task's
 * cancellation.
 */
const byRequest = new Map<string | number, TaskRecord>();
let n = 0;

/** The cancellation signal of the task this request runs as, if it does (tasks/cancel aborts it). */
export const taskSignal = (requestId: unknown): AbortSignal | undefined => (requestId === undefined ? undefined : byRequest.get(requestId as string | number)?.abort.signal);
/** The task running in a lane, if one is: another call of the lane is refused while it runs. */
export function taskOfLane(lane: string, requestId: unknown): string | undefined {
  for (const t of tasks.values()) if (t.status === 'working' && t.lane === lane && t.requestId !== requestId) return t.taskId;
  return undefined;
}

const now = () => new Date().toISOString();
function sweep(): void {
  const t = Date.now();
  for (const [id, r] of tasks) if (r.status !== 'working' && r.endsMs !== undefined && t - r.endsMs > TTL_MS) { tasks.delete(id); if (byRequest.get(r.requestId) === r) byRequest.delete(r.requestId); }
}
const view = (r: TaskRecord) => ({
  taskId: r.taskId, status: r.status, createdAt: r.createdAt, lastUpdatedAt: r.lastUpdatedAt, ttlMs: TTL_MS, pollIntervalMs: POLL_MS,
  ...(r.status === 'completed' && r.result ? { result: r.result } : {}), ...(r.status === 'failed' && r.error ? { error: r.error } : {}),
});
const unknownTask = (taskId: string) => Object.assign(new Error(`Unknown task ${JSON.stringify(taskId)} (finished tasks are kept ${TTL_MS / 60_000} minutes)`), { code: -32602 });

/**
 * The extension. `asTask` decides which calls become tasks (the server is the sole decider): long ones only, since a
 * task costs the client at least one more request. `laneOf` names a call's lane, as the call order does.
 */
export function tasksExtension(o: { asTask: (tool: string, args: Record<string, unknown>) => boolean; laneOf: (args: Record<string, unknown>) => string }): ServerExtension {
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
        const at = now();
        const r: TaskRecord = { taskId: `T-${++n}-${Math.random().toString(36).slice(2, 10)}`, status: 'working', createdAt: at, lastUpdatedAt: at, lane: o.laneOf(args), requestId: rctx.mcpReq.id, abort: new AbortController() };
        tasks.set(r.taskId, r); byRequest.set(r.requestId, r);
        // the call runs on as it would have: its answer becomes the task's result
        void Promise.resolve().then(() => next(request, rctx)).then(
          (res) => { r.status = r.abort.signal.aborted ? 'cancelled' : 'completed'; r.result = res as Record<string, unknown>; },
          (e) => { r.status = r.abort.signal.aborted ? 'cancelled' : 'failed'; r.error = { code: Number((e as { code?: number })?.code) || -32603, message: String((e as Error)?.message ?? e).split('\n')[0].slice(0, 300) }; },
        ).finally(() => { r.lastUpdatedAt = now(); r.endsMs = Date.now(); if (byRequest.get(r.requestId) === r) byRequest.delete(r.requestId); });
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
        if (r.status !== 'working') throw Object.assign(new Error(`Task ${taskId} has ended (${r.status}): nothing to cancel`), { code: -32602 });
        // cooperative: no new step starts, the step that runs stops at its next wait; what ran may have changed data
        r.abort.abort();
        r.lastUpdatedAt = now();
        return { resultType: 'complete' } as never;
      });
      ctx.setRequestHandler('tasks/update', { params: z.object({ taskId: z.string() }).passthrough() }, async ({ taskId }) => {
        if (!tasks.has(taskId)) throw unknownTask(taskId);
        throw Object.assign(new Error('FastQA tasks never ask for input: nothing to update'), { code: -32602 });
      });
    },
  };
}
