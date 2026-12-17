---
name: fastqa-execution
description: Choose among FastQA actions, batches, reads, snapshots and programmable scripts when browser work is complex, repetitive or costly in model round trips. Use for capability selection and efficient execution, not for ordinary familiar actions that already suffice.
---

# Efficient FastQA execution

Optimize for useful evidence and task progress, not the number of actions bundled into a call. Choose the simplest supported execution method that preserves correctness and observability.

## Select an interaction shape

An ordinary action suits simple or uncertain interactions. Batch related steps when their targets, prerequisites and dependencies are understood. A programmable script can express repeated, conditional or data-dependent work locally, without a model round trip for every operation. Use FastQA's supported Playwright-like API and observed targets; it is not arbitrary Node execution or the full Playwright API. When a method, bound or failure behaviour is uncertain, the tool schema and `references/scripts-and-batches.md` say what is supported.

When semantic targeting cannot reliably express an intended interaction, a current actionable screenshot can support visual targeting in the same lane. Use it for relevant graphical or visually ambiguous controls, then return to semantic or programmable execution when suitable. An image is a view of one moment; use the matching frame and obtain a fresh observation if the target or view may have changed. Request another image only when it answers the next decision.

Keep uncertain or consequential transitions observable. A long speculative batch is less useful than a short action that establishes the next state. Use an assertion that answers the current question rather than adding checks for activity's sake. For many records, preserve relevant identity, counts, discrepancies and skipped or inaccessible items in compact results; do not confuse truncated output with complete coverage.

## Spend interactions where they add information

Use existing action observations, page diffs and text when sufficient. A fresh or scoped snapshot helps when the relevant state or target is missing or stale. A screenshot helps with visual questions, not text already available. When repeated work has a known structure, consider a supported script or batch instead of rediscovering the same controls. A script checkpoint is useful if the next decision cannot be determined locally.

Before repeating a possibly completed mutation, establish its state using relevant safe evidence. Do not trade safety or meaningful assertions for fewer calls.

## Examples of choices

- Known search and filter controls: one related batch can establish the intended result.
- Many observed records with a known comparison rule: a script can return discrepancies and coverage instead of a transcript of every read.
- An unfamiliar consequential form: inspect the relevant state first; avoid speculative bulk submission.
