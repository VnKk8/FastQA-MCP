# Flows, replay and reports

Call shapes for FastQA 1.4. The live tool schema wins if it differs.

## Record and replay a journey

```json flow
{"action": "start"}
```

Run the journey with its assertions, then:

```json flow
{"action": "save", "name": "order-total-recalculation"}
```

```json flow
{"action": "run", "name": "order-total-recalculation", "vars": {"customer": "test-customer-7"}}
```

```json flow
{"action": "export", "name": "order-total-recalculation"}
```

- A recording keeps the passed steps since `open` or `start`. It leaves out failed checks, questions and script branches; the save result says how many. Review what remains before relying on it. `save` refuses a recording that holds an action aimed by a point of a screenshot (a replay has no image to aim by): `{"action": "start"}` after such an action records the steps by name that follow.
- `{{placeholders}}` stay placeholders; values come from `vars`, a `dataset` CSV or `FASTQA_VAR_` variables. A saved mutation carries no authorization: check the target environment before replay.
- Without a model: `npx fastqa-mcp run <name>` writes an HTML report and JUnit XML. `export` writes a Playwright Test spec and lists any step it could not export faithfully.

## Evidence for a handoff

```json evidence
{"finding": "F-001"}
```

```json evidence
{"view": "review", "report": true}
```

- A finding or check id (`F-001`, `C-1`) carries its own evidence; open it only for leads that matter.
- Reports are written for failures the person marked a bug, with steps recorded since `open`, expected and actual result, environment and how often it reproduced. Severity and cause are left unset: FastQA does not judge them.
- `{"report": true, "finding": "C-1"}` writes one check's report whatever its mark.
