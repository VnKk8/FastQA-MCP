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
- `retry` (releaseHeld) is modelled as one atomic attempt that succeeds or fails. It is enabled only when no release of
  the page is still on its way (T11): while one is, the next call waits (the `late` event) or is refused.

## Exclusions
- Wall-clock time (the 5-minute frame age is the `expire` event; the 2 s bounds are `timeout`).
- Wheel turns and hover (no button, no cleanup).
- What a page does with the input; the watch and pixel comparison (they only end frames, i.e. `expire`).

## Bounds and runs
- `one-lane`: lane 0 without an event budget (every state within the value bounds), lane 1 idle. 26 073 states,
  127 996 transitions, depth 31, about 1 s (46 329 states before T11 of 1.4.4, which takes away every state reached by
  a second release; T12 adds the look under the pointer and its two outcomes).
- `two-lanes`: both lanes act, interleaved; lane 0 at most 6 events, lane 1 at most 3. 110 376 states, 605 156
  transitions, depth 9, about 4 s.
Breadth-first: the first violation found has the shortest trace within the bounds.

## Self-test
`node verification/models/lifecycle.mjs --self-test` injects one deliberate defect per invariant and shows that the
explorer finds it and with which trace. All thirteen are found by the invariant written for them; the F03 test asserts it and prints each trace (2 to 11 events).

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

## 1.4.4: the call has returned, and the release is still on its way

T10 speaks of the action that sent the release. The same holds once that action has ended and the call has returned
to the host with "input may have run, the button may still be held": the release is still on its way, and the call
that follows must not send another one. A browser delivers the events of one page in the order they were sent, so a
release that is unanswered is one that will arrive; a second one arrives after it, and the page sees the button let go
twice for one press (measured in Chromium: two `pointerup` and two `mouseup` events for one `mousedown`).

- **T11** — after an action ended with a release unanswered, no release is sent for that page while that one is
  still on its way. The next call waits for it, bounded: answered, the page is in order and the call goes on;
  unanswered, the call is refused and nothing is sent. A release that *failed* is not on its way: one more is sent,
  of the same button, and that one is then the release on its way.

A consequence, stated so that it is not read as a promise: a page whose release is never answered stays kept from
input until it is opened again. That is the state of a page whose browser no longer answers.

The self-test injects `release-resent-at-reentry` (what 1.4.3 did) and finds it by T11 in the one-lane run. The
production counterparts are `bench/unit-verified-core.mjs` (R65, R66: four of the five fail on 1.4.3) and, with a real
browser, `bench/visual-residual.mjs` (R65). In a real browser the case could not be produced on 1.4.3 either: a call
on a page that holds its answer waits for that same page before it returns, a cancelled call keeps its lane until
then, and a point inside an embedded document of another process is refused. The rule is kept for what the model
shows, not for a failure that was observed in a browser.

## 1.4.4: the pointer rests at the point, and the page answers it

Every check of a point is made before the first event. The first event is the move, and a page can answer a pointer
that comes to rest on it before any button goes down: a row shows its actions under it, the one of two things that lay
beneath comes on top. The press would then go to what the image never showed at the point, with no check between.
Found with a real browser on 1.4.3: the result said `input sent to a <span>`, and a `Delete` button that the row
shows under a pointer took the click.

- **T12** — no button goes down at a point before the page was looked at once more, with the pointer resting there,
  and showed the same thing under it as when the point was checked: the very same element, named as it was and
  holding what it held (the review of 1.4.4 found that "the same control" is not enough: a link can show a mark
  with a handler of its own inside itself, and a script can rename a button as the pointer comes). Another thing
  there: nothing is pressed, and the action ends as input that may have run (the pointer did move, and the page
  saw it).

The model has the look as one event with two outcomes (`under-same`, `under-other`) between the answered move and the
first press. What makes two things "the same" is not modelled: that rule is tested with a real browser
(`bench/visual-residual.mjs`, R72), as is the look before the second press of a double click, and the model has no
program for a wheel turn. So T12 proves that a look happens before the first press, not that the look is right; the self-test injects `press-without-look` and finds it by T12. The production counterpart is
`bench/visual-residual.mjs` (R72: the four checks of the two pointer cases fail on 1.4.3). Not in the rule: what a
page shows under a pointer only after a while (a timer), and what a canvas draws under it.

## 1.4.4: the page kept for image work (`models/image-page.mjs`)

A second, separate model: the one page FastQA keeps for work on its own images (`withImagePage` in `compute.ts`),
the callers that wait for it and the work a cancelled caller leaves behind. A caller and the work it started stop at
different times: the caller is let go when its call is cancelled, the work goes on in the page.

State: the pages ever made (at most 3), each being made, ready, dead (takes no new work) or closed; whether it is the
one new work goes to; whether its browser context exists; the callers waiting for it to be made; the work whose
caller waits; the work whose caller was let go. The helper browser: none, starting or up, with the number of its start,
and the starts given up that are still pending. Events: a call (which starts the helper when there is none), the start
settling, a given-up start settling, the context made (only once the helper is up), the page made, the making given up
(a clock, which also gives up a helper start that has not settled), a waiting caller cancelled, work ended, a caller
cancelled while its work runs, work left behind ended, the bound of work with a caller and of work left behind
(clocks), the idle time (a clock), a crash of the page, a crash of the helper browser, shutdown.

- **L1** — with nothing else happening, the clocks alone bring everything to rest: no caller waits, no work is left
  running, no context is left open. (A page, a context or a browser that is never made holds nobody; work a cancelled
  call left does not stay for as long as others keep the page in use.)
- **I2** — a page that still takes work holds at most `leftMax` pieces of work left behind (2 in the model, 4 in
  `compute.ts`); one more and it takes no new work and is closed when nothing uses it.
- **I3** — no new work is given to a page that is dead, closed or whose making was given up.
- **I4** — at most one page is kept, and never one whose making was given up (made late, it is closed).
- **I5** — a closed page holds no work and no context.
- **I6** — all open pages together hold at most `leftAllMax` pieces of work left behind (3 in the model, 8 in
  `compute.ts`): a page retired while a caller still waits on it stays open with what was left in it, and several
  such pages, one per waiting caller, would otherwise hold many times `leftMax`. One more and the oldest page that
  holds such work is closed at once; its callers get an error. (A page being closed no longer counts in `compute.ts`:
  the model closes in one step.)
- **I7** — at most `givenUpMax` given-up helper starts are pending (1 in the model, 2 in `compute.ts`): starts are
  never repeated without a cap.
- **L2** — a helper start that never settles, while fewer than `givenUpMax` given-up starts are pending, is given up
  by the clocks alone once a page waits for it: the calls after it start another and do not inherit it.

Bounds: 5 calls, 3 pages, 3 helper starts. 6 907 states, 45 313 transitions, depth 19, about 0.2 s. The self-test
injects eight defects (`no-make-timeout` and `left-unbounded` are what 1.4.3 did, `left-unbounded-global` and
`start-inherited` what the 1.4.4 candidate did before the review N144-03) and each is found by the invariant written
for it. The production counterparts are `bench/image-work.mjs` (R67–R69, with faults injected into the real helper
browser: 4 of its 13 tests fail on 1.4.3) and `bench/image-budget.mjs` (R83, R84: 1, 4 and 8 lanes at a barrier,
retired pages kept open by waiting callers, a context close that takes 5 s, creation, cancellation and shutdown, a
helper start that never settles; 3 of its 13 tests fail on the candidate before the review, 6 on 1.4.3). Not in the model: how
much memory work left behind holds, a close that takes longer than its bound (closing is one step here), Playwright's
own launch timeout, which is what ends a given-up start that never settles, and the order among several application
browsers.

