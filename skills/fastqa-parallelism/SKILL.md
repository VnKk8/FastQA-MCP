---
name: fastqa-parallelism
description: Decide whether independent QA work benefits from FastQA lanes or available authorized subagents, and coordinate it without shared-state conflicts or duplicate investigations. Use when multiple separable objectives or substantial independent work exist, not for small or dependent tasks.
---

# Independent parallel investigations

Parallelism is valuable when independent work can produce useful evidence sooner. Browser isolation, application-state isolation and agent concurrency are different properties. Select concurrency according to the host, application, available resources and user constraints; no minimum lane or subagent count is implied.

## Establish independence

FastQA lanes keep browser investigation state separate when supported by the configured browser. Use the same explicit lane for all calls belonging to that investigation. A browser attached over CDP has one shared context, so lanes are refused there; separate server processes are the alternative. Sessions per server are limited, and a host that sends one call at a time gives isolation without overlap. Call shapes and limits are in `references/lanes.md` when needed.

Separate browser contexts do not isolate accounts, database records, shared business units, application settings, queues or rate limits. Independent mutations need distinct authorized records or another established non-interference mechanism. Read-only work may still compete for resources or observe changing shared state. Preserve sequential dependencies when an outcome requires the state created by an earlier operation.

## Coordinate only as much as needed

If delegation is available and appropriate, assign distinct objectives, relevant prerequisites and evidence requirements. Reuse shared knowledge rather than asking every agent to rediscover it. Retain an overall view of coverage, data ownership and duplicate findings; reconcile genuinely independent evidence without merging incompatible states. A blocked lane does not require restarting others. Close completed lanes after preserving necessary evidence and perform only authorized cleanup of owned data.

## Examples of choices

- Independent read-only reports and account settings can run concurrently if permissions and shared-state risks permit it.
- Creating, cancelling and verifying a refund for one order is a dependent journey; preserve the same record and state.
- Two tests altering the same campaign can interfere despite isolated browser contexts; coordinate ownership or execute sequentially.

Choose concurrency for net value, not as a measure of how thoroughly the agent tested.
