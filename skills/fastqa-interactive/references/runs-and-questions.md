# Runs, checkpoints and questions

Call shapes for FastQA 1.3.0. The live tool schema wins if it differs.

## A checkpoint inside a script

```js script
const rows = await page.locator('#orders tbody tr').count();
const go = await qa.checkpoint('rows counted', { rows });
if (go !== true) return 'stopped before acting';
await page.getByRole('button', { name: 'Recalculate' }).click();
await expect(page.getByRole('status')).toHaveText('Recalculated');
return rows;
```

The result says `PAUSED script R-1 at C-1` with the checkpoint data. Then:

```json act
{"run": {"op": "resume", "id": "R-1", "checkpoint": "C-1", "value": true, "command": "resume-r1-c1"}}
```

- Nothing before the checkpoint runs again. `value` is what `qa.checkpoint` returns. One `command` id is one resume: the same id sent again gives the same answer; with another value it is refused. `checkpoint` refuses a resume meant for an older pause.
- `{"run": {"op": "pause"}}` pauses at the next operation; `{"run": {"op": "cancel"}}` stops the run. Cancelling does not undo what already ran.
- A paused run keeps its lane for 10 minutes and does not survive the server process. After an expiry or restart, read the page before repeating anything.

## The journal instead of repeating observations

```json evidence
{"view": "run", "run": "R-1", "after": 6}
```

Numbered, redacted events after event 6; `next:` says where to continue.

## A question whose answer gates a mutation

```js script
const answer = await qa.ask('Recalculate totals for all orders?', { choices: ['yes', 'no'] });
if (answer !== 'yes') return 'not confirmed';
await page.getByRole('button', { name: 'Recalculate' }).click();
return 'recalculated';
```

- Acceptance gives a string; decline or cancellation gives `null`; a transport failure leaves the run paused. Only the exact expected answer continues.
- An `ask` step in a batch only collects information: the next step runs after "no" too.
- The host shows a native form only if it supports MCP elicitation; otherwise the result carries the question and how to resume in chat.
- Never ask for secrets: use `FASTQA_VAR_` variables and `{{placeholders}}`.

## The person's marks on what failed

```json evidence
{"view": "review", "ask": true}
```

The person marks each failure bug, expected or question; FastQA never marks for them. `{"view": "review", "report": true}` writes reports for what they marked a bug.
