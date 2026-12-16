# Batches, reads and scripts

Call shapes for FastQA 1.3.0. The live tool schema wins if it differs. Each block is an `act` call.

## A batch that proves its outcome

```json act
{"steps": [
  {"do": "fill", "target": "Search", "value": "blue mug"},
  {"do": "press", "target": "Search", "value": "Enter"},
  {"do": "expect_text", "target": "Results", "value": "blue mug"},
  {"do": "expect_request", "target": "GET /api/search", "value": "2xx"}
], "keep_going": true}
```

- A batch stops at its first failed step. With `keep_going`, a failed `expect_*` step is a verdict and the next steps still run; a failed action still stops the batch, because later steps would act on an unknown page.
- A `pause` step or a failed step leaves the rest waiting: `{"resume": "B-7"}` runs them once. The failed step itself never runs again.
- `{"recheck": "C-1"}` runs a failed check again on its own page, without the steps before it.
- In a negative test, an `expect_request` with a 4xx `value` marks that response as expected.

## Many pages or records in one call

```json act
{"steps": [
  {"do": "goto", "value": "http://localhost:3000/orders/1001"}, {"do": "read", "value": "Status"},
  {"do": "goto", "value": "http://localhost:3000/orders/1002"}, {"do": "read", "value": "Status"}
]}
```

A `read` reports what the page holds at that point of the batch (table rows as `cell | cell`, a field's value, never a password); `value` keeps the matching lines. One act holds 24 reads.

## A script for repeated or conditional work

```js script
const rows = await page.locator('#orders tbody tr').all();
const out = { rows: rows.length, checked: 0, mismatches: [], unreadable: [] };
for (const row of rows) {
  const [id, qty, price, total] = await row.locator('td').allInnerTexts();
  const expected = Number(qty) * Number(price);
  if (!Number.isFinite(expected) || !Number.isFinite(Number(total))) { out.unreadable.push(id); continue; }
  out.checked++;
  if (Math.abs(expected - Number(total)) > 0.005) out.mismatches.push({ id, expected: expected.toFixed(2), shown: total });
}
return out;
```

- A Playwright-like `page` with `locator`, `getByRole/Text/Label/Placeholder/TestId/Title/AltText`, actions, reads, `all()` and `expect(...)` matchers. No `evaluate`, `page.request`, Node, files or network of its own.
- Every action and check is an ordinary FastQA step: strict targets, QA findings, recorded for replay.
- A failed action or check stops the script. What ran before stays done, and running the script again repeats it: read the state before repeating a mutation.
- Bounds: 600 operations a segment (40 s), 16,000 characters of returned JSON. Return identity, counts, discrepancies and what was skipped, not a transcript.
