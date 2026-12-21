# E5 — evidence contracts: what a result may claim

Production: every text FastQA returns to the agent after it acted: the step lines of `act` (`✓` / `✗`), the `↳` lines
under a step and under the batch, the `QA:` line and the finding lines under it, `evidence` views (`findings`,
`finding: "F-…"`, `timeline`, `network`), and the structured content of `act` (`execution`, `assertions`, `quality`).
Test: `bench/evidence-contracts.mjs` (a browser suite with its own fixture server on 127.0.0.1 that keeps a receipt of
every request that reached it).

Written from the public behaviour (`docs/REFERENCE.md`: "Continuous QA", "Reading a result", "Rules", "Expected
errors and negative tests", "Visual targeting") and the four contracts of the 1.4.3 work item, before the code was
searched for counterexamples. A refinement made later says so, with the reason.

## Terms

- **Result text**: the concatenated text content of one tool call.
- **Page quote**: a span of the result text inside straight double quotes (`"…"`) or after `text now on the page:`.
  It is what the page says, data, never a claim of FastQA.
- **Outcome word**: `saved`, `created`, `paid`, `updated`, `stored`, `persisted`, `booked`, `placed`, `completed`,
  `took effect`, `was successful`, `succeeded`, `success` (case-insensitive, whole words).
- **Hedge**: within the same clause (text up to the next `;`, `.` or line end), one of `not verified`, `may`,
  `might`, `whether`, `unknown`, `not known`, `not proven`, `does not prove`, `alone`, `at HTTP level`, `check`,
  or a negation directly before the word (`not saved`, `never created`).
- **Dispatch**: a step was sent and answered by the browser (a click that landed, a fill, a submit, an HTTP 2xx).
- **Proof**: an `expect_*` step of the same batch that passed, or an observed effect FastQA states as an observation
  of the page (a page quote).
- **Input left**: at least one low-level event of the step (move, press, release, key) was handed to the browser.
- **Causal action**: the action id (`A-n`) and its label (`click "Save draft"`) a request or event is associated with.

## E5-1 Dispatch is not business success

- **E5-1.1** The line of a passed `click` / `fill` / `press` step and the `↳` lines under it contain no outcome word
  outside a page quote, unless hedged.
- **E5-1.2** In a batch without any `expect_*` step, the whole result text outside page quotes contains no unhedged
  outcome word, and the `QA:` line says `no assertions` and never `assertion passed`.
- **E5-1.3** A 2xx response is described by its method, path and status (`POST /api/invoices 201`), never with an
  outcome word about the business operation, in step lines, `↳` lines, finding lines and `evidence` views. The
  documented phrase "other calls of the same action succeeded (POST … 201): a partial success" is a claim that part of
  the operation took effect on the basis of a status alone; it is checked as **E5-1.3b** and reported apart (unsure:
  the reference documents it, the contract forbids it).
- **E5-1.4** Structured content of a batch without `expect_*`: `assertions.passed === 0`, and no field of
  `execution` or `quality` carries an outcome word as a value.
- **E5-1.5** A `↳` lead line that speaks about entered values after a 2xx write (a value that is not shown back)
  states the write as a response, not as "saved", unless hedged.
- Positive controls: with a passing `expect_text` the result counts `1/1 assertion passed` (proof is counted); a page
  quote that holds "Saved" is shown (page text is not suppressed).
- Negative controls: the same click with no `expect_*` (E5-1.1, 1.2); a server that answers 201 and keeps nothing
  (the receipt shows the request; the page says nothing about saving).

## E5-2 Uncertain input is never "refused before input"

- **E5-2.1** When input left and the step then failed or timed out (a visual-point step whose event the browser did
  not answer within `FASTQA_TIMEOUT_MS`), the step line says `may have` (run / reached) and contains neither
  `refused before input` nor `nothing was sent`.
- **E5-2.2** A window that closed while a click on it was being sent: the line says `may have reached` and contains
  neither `refused before input` nor `nothing was sent`.
- **E5-2.3** A click by name whose handler held the renderer past the step timeout (the click was dispatched to the
  page): the line does not say `nothing was sent` or `refused before input`, and resuming the batch does not send the
  click a second time (server receipts).
- **E5-2.4** A true refusal before input (a point outside the image, a stale frame, a disabled control at the point)
  says `refused before input` and `nothing was sent`, never `may have`, and no request reached the server.
- **E5-2.5** `evidence {view: "timeline"}` keeps the same distinction: the uncertain action is not marked
  `refused before input`; the refused one is.
- Positive controls: E5-2.1–2.3 say "may have"; E5-2.4 says "refused before input".
- Negative controls: each wording is absent from the other case; receipts prove which case input reached.

## E5-3 Duplicate findings keep distinct causal actions

- **E5-3.1** Two different actions of one batch each cause the same failure (same method, path, status): the result
  and `evidence {view: "findings"}` / `evidence {finding, details: true}` together name both causal actions (both
  `A-n` ids or both labels), as two findings or as one finding that lists both occurrences with their actions; and
  `evidence {view: "findings", action: <the second action>}` finds it. The suite also checks the result's finding
  line and the findings list each on its own; those two checks are stricter than this invariant and their failures
  are reported as unsure, not as breaks.
- **E5-3.2** The same failure after a different action in a later batch: the result that reports it
  (`known finding seen again`) names the action of this batch, and `evidence {finding, details: true}` names both.
- **E5-3.3** The same console error text after two different actions: both actions are recoverable from the findings
  and their evidence.
- **E5-3.4** `evidence {view: "network"}` gives each of the two failed requests its own action.
- **E5-3.5** One occurrence is one finding: one failed request gives one finding of its rule with count `×1`, and the
  browser's own console line for that failed resource load is not a second finding (no `CONSOLE-ERROR` for "Failed to
  load resource" next to the `NET-5XX` of the same request).
- Positive controls: E5-3.1–3.4. Negative control: E5-3.5.

## E5-4 Known or expected failures do not suppress unrelated severe defects

- **E5-4.1** A batch asserts an expected 401 (`expect_request "POST /api/login" "401"`) and another endpoint answers
  500 in the same batch: the 500 is a listed `NET-5XX` finding (HIGH), the QA line is not `clean`, and the expected
  failure is counted (`1 expected failure`).
- **E5-4.2** The same endpoint answers an asserted 401 and, from a later step of the same batch, an unasserted 500:
  the 500 is still a finding.
- **E5-4.3** An expected 500 asserted in one batch does not make a later unasserted 500 of the same endpoint in
  another batch expected: it is reported as a finding.
- **E5-4.4** `quality.expectedResponses` that expects 422 on an endpoint does not swallow a 500 of the same endpoint
  in the same scope.
- **E5-4.5** `quality.suppressions` for one rule and path does not hide the same rule on another path.
- **E5-4.6** An expected failure next to a silent failure of a different submission (no message, nothing changes):
  the `SILENT-FAILURE` of the other submission is reported.
- **E5-4.7** Strict mode: an expected failure next to an unexpected 500 fails the policy.
- **E5-4.8** Structured content: `quality.expectedCount >= 1`, `quality.status === "findings"`, a `NET-5XX` in
  `quality.findings`.
- Negative controls: the asserted 401 / 422 is never itself a listed finding (`NET-4XX` absent from the listing); the
  suppressed finding is not listed as a candidate.

## E5-5 Repeated findings: scope and retention (added for 1.4.4, fixture gate R70)

Written before the 1.4.4 code was changed, from the reference ("Continuous QA": a repeat is listed again as `known
finding seen again`; "Evidence views": the filters `finding`, `action`, `batch`, `status`, `path`, and the details line
`first seen … in B-n`) and from E5-3 and E5-4 above. Not derived from the implementation.

Terms:
- **Occurrence**: one observation a rule judged (one failed request, one console line). A **repeated finding** is one
  finding id with several occurrences (same rule, endpoint or message).
- **First-seen fields**: the finding's `association` and `batchId` (structured content, bundle) and the details line
  `association: …` / `first seen … in B-n`. The reference and the type documentation describe them as the first
  occurrence's; they stay that, for clients that read only them.
- **Retained sample**: what the session keeps of the occurrences of one finding. It is bounded; anything a view says
  from it must not read as complete when it is not.

Invariants:
- **E5-5.1 Batch scope.** `evidence {view: "findings", batch: B}` lists a finding that has an occurrence in batch B,
  not only the finding whose first occurrence was in B. Reason: the reference documents `batch` as a filter with no
  first-seen qualifier (the first batch is named as such, `first seen … in`), and E5-3.1 already requires the action
  filter to find a later occurrence; an action belongs to one batch, so the two filters must agree.
- **E5-5.2 Action scope and the combination.** The action filter finds a finding for each action an occurrence came
  after, while that action is retained (E5-3.1). `batch` and `action` together list a finding that has an occurrence
  after that action in that batch; an action of another batch gives nothing.
- **E5-5.3 Explicit retention.** When a finding came after more distinct actions than it keeps, no text implies the
  list is complete: a count of "more" actions is a lower bound and says so. A filtered list (`batch` or `action`) that
  may miss an occurrence because it was not retained says so, naming the finding, instead of a bare "No candidate
  findings" or a list that reads as exhaustive.
- **E5-5.4 One occurrence per line.** A result line that names an action for a repeated finding prints with it only
  what was observed for that occurrence: a `late ·` mark, a confidence or a reason of the first occurrence is not
  printed next to the action of a later one.
- **E5-5.5 Expected and unexpected occurrences of one fingerprint.** (a) An unasserted occurrence after an asserted
  (expected) one is a listed candidate in its result, at its severity, and its action is named. (b) An asserted
  occurrence after an open one does not make the finding `known finding seen again` in that result, and a findings row
  that lists it under the later action says that some occurrences were expected. (c) No severe candidate disappears
  from a result or from `evidence` because another occurrence of the same fingerprint was expected.
- **E5-5.6 Legacy fields unchanged.** After many repeats, `quality.findings[].association` and the details line
  `first seen … in B-n` still name the first occurrence, and the occurrence count is the total (`×14`).
- **E5-5.7 Mixed attribution.** An unattributed occurrence of a repeated finding is said as `no action (unattributed)`
  when it is the one shown, and it never adds an action to the finding.

Rulings (what this section treats as the documented contract, and what as a gap):
- The first-seen fields are the intended contract (E5-5.6), not a gap. A candidate line that names the action of an
  expected first occurrence first and the unexpected one after `also after` is first-seen presentation; every claim on
  it is observed (E5-5.5 (a) asks only that the unexpected one is listed and named).
- The batch filter that matched only the first batch is a gap (E5-5.1): nothing documents it as first-seen.

## Out of scope

- Whether the explanation texts are good advice; only what they claim as fact.
- Different rules on one occurrence that state different observations (a `NET-5XX` and a `SILENT-FAILURE` of the same
  request): two claims, not one claim twice. E5-3.5 covers the same claim twice.
- Third-party traffic (never judged), WebSockets, service workers.
- The model-level life of a frame (E3); here only the wording that reaches the agent.
- Timing of late findings (`coverage partial`), except where a check waits for it.

## Refinements after the first run

No invariant was weakened. Two clarifications of how the suite reads the output, made while writing it:
- The lines of the `--- changes ---` block (`+ status "…"`, `url: …`) are what the page shows, so they count as page
  quotes, like the `text now on the page` line. Reason: they are page data, not FastQA's claims.
- `evidence {view: "timeline"}` is paged (at most 100 rows); the suite reads every page through `cursor`. A first draft
  read only the first page and missed rows (a test defect, not a product one).

## First run on the 1.4.3 build (2026-12-20): 62 of 73 checks pass, 11 fail

Failing (each check is kept as written):
- E5-1.3b (2 checks): "other calls of the same action succeeded (POST /api/orders 201): a partial success", in the
  result and in `evidence {finding, details}` (`src/quality/summary.ts:114`).
- E5-1.5: `↳ lead: you saved "Paid" in "Status"; …` after a write answered 201 (`src/leads.ts:384`, `:396`; the
  entries are taken as saved on any 2xx/3xx write in `src/exec.ts:332-341`).
- E5-2.3: `✗ click "Hold" — Timeout 1000ms exceeded.` for a click whose handler ran (server receipt): no "may have".
  Playwright's call log ends in `performing click action` with no retry, the same signal `closedWhileSent`
  (`src/runner.ts:1559`) uses for a closed window; the generic catch (`src/runner.ts:1484-1486`) does not use it.
- E5-3.1 (3), E5-3.2 (2): occurrences are folded by fingerprint and keep the first association
  (`src/quality/engine.ts:503-512`); the finding line (`src/quality/summary.ts:90`), the findings list
  (`src/evidence/query.ts:191`) and the action filter (`src/evidence/query.ts:187`) read only that association.
- E5-3.3 (2): the events of a console finding are listed without their action (`eventLine`,
  `src/evidence/query.ts:115-127`, while the timeline tags them `[A-n inferred]`), and the action filter misses it.

## E5-5 first run on 71d5a5d (merged 1.4.3, 2026-12-20): 20 of 31 checks pass, 11 fail

The 75 checks of E5-1 to E5-4 pass on that build. Failing (each check is kept as written):
- E5-5.1 (4), E5-5.2 (1): the batch filter compared only the first occurrence's `batchId`
  (`src/evidence/query.ts:189`): `evidence {view: "findings", batch}` for the batch of a later occurrence answered
  `No candidate findings`, also for an ambiguous occurrence and with old events evicted by the budget.
- E5-5.3 (3): after 14 distinct actions the lines said `… and 5 more` (the bounded list of 8 holds 9 of 14 ids with the
  first one), in the result, the findings list and the details.
- E5-5.3 (2): an action or batch filter for one the finding no longer holds answered a bare `No candidate findings`.
- E5-5.4 (1): `late · A-4 click "Fast" (inferred) … (again)`: `late` of the first occurrence printed next to the
  action of a prompt repeat (`src/quality/summary.ts:117`).
Not reproduced (kept as regression checks): E5-5.5 (a)-(c), E5-5.6, E5-5.7. The reason of the first occurrence that
`shownAction` carries with the latest action is never printed (`describe` prints id, label and confidence).

Fixed in 1.4.4 without a schema change: a finding keeps the batches of its latest occurrences like its actions (at
most 8, internal, not serialized); the batch filter matches any of them; a count of other actions is `at least` when
the list dropped some; a filtered list names a finding that may hold an occurrence it no longer keeps; `late` is
printed only next to the first occurrence's action. 106 of 106 pass on the fixed build.
