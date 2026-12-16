---
name: fastqa-business-understanding
description: Understand business intent, rules, entity relationships, eligibility, lifecycle, calculations or downstream effects when domain knowledge materially affects QA risk, data selection or expected behaviour. Use for consequential business ambiguity or unfamiliar domain logic, not exhaustive product discovery or already well-specified tests.
---

# Business understanding

Understand enough of the business behaviour to make a better testing decision. The useful question is not how much of the product can be mapped, but which domain knowledge could change the current choice of scenario, prerequisite, assertion or defect interpretation.

## Reason about relevant business behaviour

Possible lenses include entity relationships and ownership, eligibility and exclusions, permissions, lifecycle transitions, calculations and invariants, time windows and ordering, limits, dependencies and downstream consequences. Select the lenses that matter to the objective. Distinguish rules that determine whether an action is allowed from rules that determine its result. Consider materially different business states rather than near-duplicate data variations. If the requested scope permits exploration, prioritize meaningful risks exposed by the known rules; do not expand a narrowly specified test automatically.

## Establish an expectation without circular reasoning

Distinguish intended behaviour, implemented behaviour, observed behaviour and inferred hypotheses. Current applicable requirements, authorized domain-owner decisions and explicit acceptance criteria can establish intent; repository code, existing tests, contracts, schemas and data may explain implementation or corroborate rules. Assess each source by its authority for the particular claim, version, environment and business context. No source is infallible. Implementation alone does not establish that its behaviour is correct.

Use targeted relevant sources when a missing rule matters. If evidence conflicts, retain the distinction instead of silently choosing whichever source makes the test pass. Ask for clarification only when the unresolved business decision materially affects the outcome. A hypothesis can guide authorized exploration but cannot alone justify a confirmed defect or an invented expected value.

## Examples of choices

- Discount eligibility may depend on membership, lifecycle and time window: select a meaningful eligible or excluded state relevant to the requested objective.
- Cancellation may affect refunds differently by payment state: understand the applicable rule if refund behaviour is under test; a label-only check may need none of that research.
- A documented fee or rounding rule can explain an apparent total mismatch.

Use the resulting understanding in the current work. No separate discovery phase, domain map, research quota or obligatory artifact is needed.
