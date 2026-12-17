---
name: fastqa-qa-intelligence
description: Interpret FastQA QA findings, action effects, network associations, data leads, late observations and coverage when a result contains a potentially meaningful anomaly or conflicting evidence. Use to decide what a signal establishes and whether it deserves attention, not to investigate every candidate.
---

# Interpreting QA intelligence

FastQA reports observations and candidate findings while the agent works. An observation can establish that something happened without establishing that it is wrong, why it happened, or its business impact. Candidate findings are leads, not confirmed defects.

## Interpret the signal in context

Distinguish action execution, assertions, the QA policy outcome and observation coverage. A successful click, UI message or HTTP response alone may not establish the intended outcome. A rejected request may be the expected result of a negative test. An automation failure may instead reflect targeting, access or environment limitations. An incomplete observation is not proof of absence; a quiet result does not resolve an earlier open finding.

Graphical controls may change without DOM or network changes. Distinguish input execution, observed semantic/network effects, visual appearance and the intended business outcome. Missing semantic evidence is not proof that a graphical action failed, and a visual difference alone is not proof that it succeeded.

Use the action association and evidence identity rather than assuming the latest action caused every signal. Direct, inferred, ambiguous and unattributed associations have different evidentiary strength. Late responses may belong to earlier actions. Correlation is not proof of root cause.

For data leads, consider the applicable rule and the actual dataset scope. Filters, pagination, units, currency, rounding, time and aggregation can change the interpretation. A partial set of displayed rows cannot establish a global total. Do not assume a lead is correct merely because its label sounds serious.

## Decide whether more evidence matters

Consider relevance to the user's objective and the consequence of being wrong. FastQA's safe-next-check suggestions and existing detailed evidence are useful options, not obligations. Prefer an informative read over repeating a mutation. If evidence already establishes the symptom, further root-cause research is optional and scope-dependent. Report uncertainty, checks not evaluated and untested impact rather than inflating severity or claiming causation.

## Examples of choices

- A save claims success while a related request fails: a relevant state check can distinguish partial success from an incorrect success message.
- A list count differs from visible rows: pagination may explain it; investigate only when material.
- A validation rejection matches a specified negative case: it is not a new defect merely because a request failed.
