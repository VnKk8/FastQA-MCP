---
name: fastqa-interactive
description: Use FastQA checkpoints, resumable execution, Tasks, journals and human input when work genuinely depends on a decision, intervention or external result. Use to preserve progress and resume the intended execution safely, not to pause or seek approval for ordinary authorized operations.
---

# Interactive QA

Interactive execution is useful when continuing automatically would require an assumption the agent cannot safely make, or when preserving state across a meaningful interruption saves work. A deterministic journey may need no checkpoints or questions.

## Preserve execution identity

A script checkpoint can preserve in-process execution state. Use the current supported run, session and checkpoint identity to inspect or continue the intended execution. Read incremental journal evidence when useful rather than repeating observations. Preserve command identity where supported; a stale answer or command is not a reason to start the script again. If a run expires, a process restarts or an intervention changes the application, establish the current state before repeating any operation. Cancellation does not undo changes that already occurred. Exact run, resume, journal and question calls are in `references/runs-and-questions.md`.

## Ask for the missing decision

Use relevant authorized evidence before asking the person for information that is reasonably available elsewhere. When their business judgment, permission or genuinely unavailable knowledge is needed, ask a focused question with enough context to decide. Native MCP Tasks and elicitation depend on host capability and permissions; use the supported native form, panel or conversation fallback. Do not solicit credentials or secrets through questions; use approved credential configuration.

An informational answer is not inherently permission. For a dependent mutation requiring explicit approval, use a verified approval mechanism or a safe explicit branch on the required affirmative response. Decline, invalid or missing input, cancellation, timeout and transport failure are not authorization. Do not resume a different question with an earlier answer. Preserve the actual provenance of decisions and classifications.

## Examples of choices

- An unresolved business rule affects the next assertion: ask a focused question if authoritative sources cannot settle it.
- A paused run needs another authorized observation: preserve its identity and resume only if the prerequisite is still valid.
- A routine read-only task needs no human confirmation or polling loop.
