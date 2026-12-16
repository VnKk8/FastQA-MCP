---
name: fastqa-verification
description: Establish whether an intended QA outcome was actually achieved when action success, UI messages, persisted state or dependent values may differ. Use when existing evidence does not yet support the required conclusion, not to add checks after a sufficiently verified result.
---

# Outcome verification

A passing assertion proves the proposition it checked, not every consequence of an operation. Select evidence that can distinguish the intended outcome from plausible incorrect outcomes. The user's acceptance criteria and credible business requirements determine the claim to verify; do not derive the expected result solely from the behaviour under test.

## Choose discriminating evidence

A visible postcondition may be sufficient for a UI-specific requirement. Persistence, calculations, state transitions or downstream effects may require a relevant read-back, comparison of before and after values, reconciliation or an authorized secondary source. Use existing evidence if it establishes the required claim. Seek additional evidence only when it can materially change the verdict.

When comparing observations, match the relevant environment, tenant or business unit, record identity, state, units and time window. Account for legitimate asynchronous behaviour using documented or observed readiness and proportionate waiting. Do not repeatedly submit mutations or add arbitrary delays to obtain a pass. Where possible, choose evidence independent of the mechanism whose correctness is under test.

Use supported assertions that reflect the actual criterion and distinguish missing or ambiguous targets from valid negative results. Keep prerequisite setup separate from the tested operation. A setup mechanism that writes the expected outcome invalidates a test of whether the feature itself produces it.

## State what was established

Separate verified success, verified failure, blocked or unevaluated checks, and untested scope. If an outcome cannot be observed with available authorized capabilities, explain the evidence limit. Do not convert a plausible explanation into a passing assertion or a confirmed defect.

## Examples of choices

- Testing that a customer update persists: read the intended record after the change through a suitable authorized interface.
- Testing a confirmation label only: the correct visible text may be sufficient; a database lookup adds no necessary evidence.
- Testing a derived balance: use an established rule and relevant source values, not the displayed result as its own oracle.
