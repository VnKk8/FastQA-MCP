---
name: fastqa-reproducibility
description: Preserve trustworthy defect evidence, reproduction details, recorded flows or model-free regression artifacts when findings need handoff, repetition or CI use. Use when the requested deliverable or consequential finding needs durable evidence, not to export every investigation.
---

# Reproducible QA evidence

Preserve the smallest evidence and artifact that another engineer needs to understand, verify or reproduce the result. A concise verified answer may be sufficient; recording, report generation and replay are available capabilities, not required finishing steps.

## Evidence that survives handoff

Connect the claim to its environment, relevant record and preconditions, meaningful steps, observed result, expected result and the basis for that expectation. Use existing FastQA finding/check identities and supporting observations where available. Keep actions performed to establish prerequisites distinct from the reproduction itself. Capture visual evidence only when it establishes something useful. Comparable runs on the intended state can support reproduction frequency; one observation remains one observation.

Separate verified defects from candidate findings, intended negative results, automation limitations and unresolved business questions. Preserve actual human classification provenance and do not invent decisions, severity, impact or root cause. Avoid secret-bearing URLs, credentials, unnecessary private records and raw logs in reports or artifacts.

## Replay the intended test, not just its clicks

When recording or exporting a journey, preserve the assertions that establish its purpose, supported setup and reusable variables. Human decisions, interactive branches or one-off state may need an authorized deterministic substitute; otherwise mark the affected replay scope incomplete. Check the target environment and mutation safety before running a recorded flow. A successful model-free replay establishes only the assertions and paths actually executed, not untested alternatives. Recording, replay, export and report calls, and what a recording leaves out, are in `references/flows-and-reports.md`.

## Examples of choices

- A verified wrong total can be handed off with its rule, relevant values and check identity; a screenshot is optional if it adds no proof.
- A requested regression artifact should preserve the outcome assertion and safe prerequisites, not merely successful navigation.
- A one-off investigation with sufficient evidence needs no automatic export or repeated replay.
