# E3 — the life of a frame and of the input its point sends

Production: `frameOf`, `aim`, `confirm`, `sendInput`, `releaseHeld`, `mayBeHeld`, `endFrame`, `expired` in
`src/visual-frame.ts`, and the call of `releaseHeld` before every non-read step in `src/runner.ts`. Reference: the
model `verification/models/lifecycle.mjs` (a pure transition function and a breadth-first explorer).

## Input domain (the model)
- Two lanes; each owns two pages; each page has a document generation 0..1; each lane captures at most two frames.
- Per lane: current page; current frame (number, page, generation, valid, used); frames used by an action; the action
  in progress (kind, the frame it names, confirmed or not, cancellation acknowledged, whether any input left, the step
  reached, the dispatch waiting for an answer, cleanup state).
- Per page: the button the server keeps as possibly held (`held`), the button that may physically be down (`truth`,
  read only by the checker), quarantine, and an up whose answer is still due (`late`).
- Visual actions: click, rightclick, dblclick (two presses of ONE action), drag (move, press, move, release).
- Events: capture/replace, expire, navigate, switch page, validate (aim), confirm, abort, request (the next low-level
  event), ack, fail, timeout (up only), cleanup (the one bounded release inside the action), retry-ok / retry-fail
  (`releaseHeld` at the next call), late answer, close, semantic/script act.

## Invalid inputs
An event that is not enabled in a state (`step` returns null): an ack with nothing waiting, a capture past the bound,
a second abort, and so on.

## Observable effects
Each transition returns the low-level input it sends, each tagged `intent` (the action itself) or `cleanup` (a
release), and, when an action ends, how it is reported: `ok`, `refused`, `cancelled_before_input` (nothing sent) or
`input_may_have_run`.

## Invariants (checked on every reachable state and transition)
- **T1** A visual action is authorized only by its own lane's current frame, valid and unused, of the page the lane is
  on and of that page's current generation, on a page that is not quarantined.
- **T2** At most one visual action per consumed frame.
- **T3** No new intentional event (move, press, release) after cancellation is acknowledged; a release of a button that
  may be held is allowed and is a `cleanup`. A double click cancelled between its presses sends no second press.
- **T4** Nothing but the cleanup release of the held button reaches a quarantined page (visual, semantic or script).
- **T5** An action that sent any input is never reported as `refused` or `cancelled_before_input`.
- **T6** No low-level step is sent twice: uncertain input is never repeated automatically.
- **T7** An event of one lane (close and replace included) never changes the other lane's state.
- **T8** A late answer never changes the lane's current frame.
- **T9** A cleanup release is of the button that may be down: a right-button hold is never "cleaned up" by a left one.
- **S1** While a button may be down on a page, the server keeps that button's identity.
- **S2** While a button may be down and no action owns the page, the page is quarantined.

## Assumptions
- The browser's input channel is in order: once a later event has been sent on a page, an old late answer carries no
  news (the model clears `late` on every send).
- `fail` means "may or may not have reached the page"; an acknowledged up releases only its own button.
- The runner serializes the calls of one lane; lanes share no page.
- `retry` (releaseHeld) is modelled as one atomic attempt that succeeds or fails.

## Exclusions
- Wall-clock time (the 5-minute frame age is the `expire` event; the 2 s bounds are `timeout`).
- Wheel turns and hover (no button, no cleanup).
- What a page does with the input; the watch and pixel comparison (they only end frames, i.e. `expire`).

## Bounds and runs
- `one-lane`: lane 0 without an event budget (every state within the value bounds), lane 1 idle. 46 329 states,
  235 788 transitions, depth 33, about 1 s.
- `two-lanes`: both lanes act, interleaved; lane 0 at most 6 events, lane 1 at most 3. 110 376 states, 602 132
  transitions, depth 9, about 3 s.
Breadth-first: the first violation found has the shortest trace within the bounds.

## Self-test
`node verification/models/lifecycle.mjs --self-test` injects one deliberate defect per invariant and shows that the
explorer finds it and with which trace. All eleven are found by the invariant written for them; the F03 test asserts it and prints each trace (2 to 11 events).

## Counterexamples found in v1.4.1, fixed in 1.4.2 (from bench/unit-verified-core.mjs)
Each test below failed on the 1.4.1 build and passes on 1.4.2: the held mark keeps the button (C07a), every event of
the input is waited for no longer than an action by name is (FASTQA_TIMEOUT_MS; C07b), a cancel is looked for between
the two presses (C08), and `sendInput` itself releases or refuses a page whose button may be held (C09c). A release
answered late is a confirmed release, as the model has it: its own mark is taken away and no second release is sent.
What 1.4.1 did:
- **C07a (T9/S1)** `releaseHeld` releases with `page.mouse.up()` and no button (the browser default, left): after a
  right click whose release and retry both failed, the next call "cleans up" with a left release, marks the page in
  order, and sends new input while the right button may still be down. `heldOn` is a `WeakSet` and keeps no identity.
- **C07b** A click or right click whose release (`up` inside `press`) never answers: the release is not bounded (only
  the cleanup release is), so `sendInput` never returns. The page is not marked; the call hangs.
- **C08 (T3/T5)** A double click cancelled after its first press and release: `press(2)` is sent anyway (no cancel
  check between the presses) and the call resolves as a success.
- **C09c (T4, defence in depth)** `sendInput` itself does not refuse a page `mayBeHeld`; only its caller
  (`runner.ts`, `releaseHeld` before each non-read step) keeps such a page from input. Not reachable through the runner
  as it stands.

## 1.4.3: a wait that ends is not an event taken back

The wait for an answer can end for any event of an action (a move, a press, a release), not only for a release. The
event itself may still reach the page, in the order it was sent, so:

- T6 holds for every event: one that may have run is never sent again.
- **T10** — while the release of a press is still on its way (its wait ended without an answer), no second release is
  sent for it. The same release is waited for once more, bounded; unanswered, the page is quarantined with the button
  it is, and the late answer confirms the release (T8, S1, S2 as before). A release that *failed* (was refused by the
  browser) is different: it did not happen, and one more is sent, as before.

The model's `timeout` event is enabled for every pending event; the self-test injects
`second-release-while-first-on-its-way` and finds it by T10. The production counterpart is
`bench/unit-verified-core.mjs` (C07, a release that never answers) and, with a real browser and a page that holds
its answer, `bench/visual-residual.mjs` (R60).
