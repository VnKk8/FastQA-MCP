# Batches, reads and scripts

Call shapes for FastQA 1.4. The live tool schema wins if it differs. Each block is an `act` call unless it names another tool.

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

## Another window (1.4.0)

A link or a button may open another window (a tab or a popup). FastQA acts in the new one from then on, and each result lists the open windows with their numbers, such as `windows: 1 /orders · 2 /orders/1001 (acted on)`. A `window` step acts in another, chosen by its number or by a part of its address or title that only one open window has:

```json act
{"steps": [
  {"do": "click", "target": "Open order 1001"},
  {"do": "expect_text", "value": "Order 1001"},
  {"do": "window", "target": "1"},
  {"do": "expect_text", "value": "Orders"}
]}
```

With the value `close` the step closes a window; the one acted on before it takes over:

```json act
{"steps": [{"do": "window", "target": "/orders/1001", "value": "close"}]}
```

- A name that the window acted on does not hold, and another window does, is said under the failed step (`"Save" is in window 1 …`): the `window` step goes before the step, the step is not repeated blindly.
- A target that matches no open window, or several, is refused with the open windows listed: give the number.
- Refs such as `e5` belong to the window they were listed in. After a `window` step, target by name or by the listing of that result.
- In a script: `await qa.window(2)` or `await qa.window("checkout")`.
- A flow that changes window replays in FastQA; a strict export to a spec refuses it, since a spec of one page does not follow the change.

## Visual targeting: a point of a screenshot (1.4.0)

For what a name cannot target: a node drawn on a canvas, one of several controls that look the same. First the screen as a frame:

```json screenshot visual
{"visual": true}
```

The result is the image and one line such as `Visual frame V-3f9c1e0a · 1280×800 px`. A point is a pixel of that image, `0,0` at its top left. One action aims by it, and checks by name prove the outcome in the same call:

```json act visual
{"steps": [
  {"do": "click", "point": {"frame": "V-3f9c1e0a", "x": 137, "y": 142}, "intent": "Alpha node"},
  {"do": "expect_text", "value": "Selected: Alpha"}
]}
```

A drag presses at `point` and releases at `to`, both in the pixels of one frame. Ordinary steps follow it:

```json act visual
{"steps": [
  {"do": "drag", "point": {"frame": "V-3f9c1e0a", "x": 137, "y": 142}, "to": {"x": 437, "y": 242}, "intent": "Alpha onto Beta"},
  {"do": "expect_text", "value": "Links: Alpha→Beta"},
  {"do": "click", "target": "Save board"},
  {"do": "expect_request", "target": "POST /api/board", "value": "2xx"}
]}
```

- `point` goes with `click`, `dblclick`, `rightclick`, `hover`, `scroll` (with its `value`, e.g. `"down 300"`) and `drag`; never together with `target`, `within` or `frame`. It is the first action of its call: only `expect_*` and `read` steps may come before it.
- A frame is for one action. Any action, scroll, navigation, another window or a newer frame ends it, and so do five minutes. A point of an ended frame is refused (`stale_frame`), never moved to where the target might be now: ask for a new frame only if the next decision needs one.
- A page that changed where the point lies also ends the frame: the element there appeared, moved or was hidden since the capture, its row changed, the canvas was redrawn at the point, or a script ticked the box or changed the field there. That is the page's behaviour, worth a note when it was not expected. Where a second thing that takes clicks lies at the point and the page's styling or order changed, the point is refused too; which of the two is on top is not worked out then, so that refusal says nothing about the page. A row or drawing that never stands still is refused every time: act by name where there is one.
- Refused before any input, each with its reason: `invalid_frame`, `stale_frame`, `out_of_bounds`, `masked_target` (a password field or `privacy.maskSelectors`), `disabled_target`, `unsupported_geometry` (a zoomed page, a point inside an iframe: act there by name), `target_uncertain`, `scope_mismatch`, `cancelled_before_input`. `input_may_have_run` is the one code for input that left or may have left (an event the browser did not answer, a call cancelled after the pointer moved, a button that may still be held): check the state of the page before anything is repeated, and never send the step again to find out. A page kept from input because a button may still be held is opened again with `open {fresh: true}`.
- The step's line says what was sent and what lay there: `input sent to a canvas at 137,142 … the outcome is not established by this step`, or `input sent to button "Edit" …, listed as e5 · the frame is used: screenshot {visual: true} for the next point` for a control of the page (a later step can name it). On a canvas only the checks after it establish an outcome; a request, a text of the page or a later frame can.
- A point on a disabled control, a covered field or a protected element is refused on purpose. A point is a way to aim, not a way around what the application or the policy refuses.
- An action aimed by a point is not recorded for replay: `flow save` refuses a recording that holds one, since a replay has no image and no one to look at it. `flow {action: "start"}` after it records the steps by name that follow.
- In a paused script (`qa.checkpoint`), a frame and an action by a point in the same lane are an intervention, written to the run's journal; resume the run afterwards as usual.
