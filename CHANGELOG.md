# Changelog

All notable changes to `fastqa-mcp`. Versions follow [semantic versioning](https://semver.org/).

## 1.0.11 (unreleased)

### Added

- **fastqa-mcp.com.** One static page (`site/index.html`), published by GitHub Pages (`.github/workflows/pages.yml`) with the logo and the benchmark report at `/benchmark/`. It shows the README's real `act` result, what FastQA finds, the benchmark figures, how to install it and who makes it. Like FastQA it sends nothing: no scripts, cookies, or fonts and images from other sites. `bench/unit-site.mjs` checks that, and that its result, install lines and figures are the README's.
- **The benchmark chart on fastqa-mcp.com.** The Benchmark section shows the README's cost and time chart, light or dark to match the reader's system, with the README's description as its alt text. It links to the full report.

### Changed

- **The `open` tool no longer calls FastQA a browser.** Its description, which the model reads, said "Open a URL in the QA browser"; it now says "in a browser", like the README, the plugin and the registry text since 1.0.10. Names, parameters and the rest of every description are unchanged. `bench/e2e.mjs` now fails when the server instructions or a tool's title or description describe FastQA as a browser.
- **The benchmark report loads nothing from other sites.** Its font, Libre Franklin, was loaded from Google Fonts, which told Google about every reader. It is now inside the report itself (the 29 KB Latin subset, with its copyright and SIL Open Font License note), so the report also keeps its font through the README's preview link and when opened from disk. `bench/unit-site.mjs` checks that.
- **Text that lines up on a phone, 1080p and 4K.** On fastqa-mcp.com the four benchmark figures share one label column, the rule codes sit in one place when their line wraps, and the JSON for other clients is printed the standard way, so it no longer wraps on a phone. In the report the headline no longer breaks inside "28–42%", the test case table's text columns line up under their headers, and on a phone each test case fits the screen, with what the shop does under its name.

## 1.0.10 (2026-12-03)

FastQA as a Claude plugin, the form in which a local server can go to the Claude directory.

### Added

- **Claude plugin.** `plugin/` is a Claude Code plugin and the repo is its marketplace: `/plugin install fastqa --marketplace VnKk8/FastQA-MCP` adds the server at the version of the release, and `/fastqa:qa`, a skill that starts a QA session (scope, batches with assertions, a verdict) and says so when FastQA's tools are not there. The plugin runs in Claude Code and in Cowork on your computer; chat on the web or a phone cannot start a local server. It is the form in which a local server can go to the Claude directory, which no longer takes desktop extensions. The release job sets the version in the plugin, its marketplace and `server.json` (`bench/set-version.mjs`), so the plugin always starts a published release. A release goes to the Claude directory only with the label `anthropic` next to `release:*` (or alone, for the newest npm version): the directory reads the branch `claude-directory`, and only that label moves it. On Windows, Claude Code 2.1.302 started it with plain `npx`, no `cmd /c`.
- **`PRIVACY.md`.** What FastQA sends (nothing, to anyone), what it stores (in `.fastqa/`, on your computer) and what it masks.
- **`SECURITY.md`.** A vulnerability is reported privately through GitHub, not in an issue; it says what counts (files outside `.fastqa/`, a recognised secret left unmasked, an origin `browser.allowedOrigins` refuses) and what does not (lanes, the sites you test).
- **A logo.** `plugin/logo.svg`, the plugin's icon in the Claude directory: a check with speed lines on FastQA's teal.

### Changed

- **Every tool says what it may change.** Each tool has a title and MCP annotations: `snapshot`, `screenshot` and `audit` are read-only; `act` and `flow` may change a site (`destructiveHint`), because they click and submit; `open` visits a page; `evidence` writes a bug draft when asked; `close` is safe to repeat. A client can use them to ask before a tool that changes something, and the Claude directory and Glama's score look for them.
- **FastQA is described as what it is: QA for your agent, not a browser.** The MCP registry text (`server.json`) said "QA browser MCP for AI agents"; it now reads "Gives AI agents a QA mindset: …", like the README's headline. The README's first paragraph called FastQA "a browser execution and QA layer"; it is now "a QA layer for your AI agent's browser tests". The plugin, its marketplace and its README say the same.

### Measured

- **Tool definitions**: titles and annotations add 915 bytes to the tool list (10,328 → 11,243). The name, description and input schema of each tool, which is all a tool definition in Claude's API holds, are unchanged (10,016 bytes).

## 1.0.9 (2026-12-03)

What testing a mobile site on a phone showed. A session on a real site (1.0.8, `device: "iPhone 13"`) looked for the lag a person feels when menus slide. It found five places where FastQA could not say what happened or could not do what a phone user does, and it could not reproduce the lag itself: an emulated phone runs on the desktop's processor.

### Fixed

- **A click on a control that never holds still says why it timed out.** Playwright clicks only an element that is still for two frames, so a call-to-action that bobs for ever failed with `Timeout 5000ms exceeded` and nothing else. Now: `↳ "Pick your zone" kept moving (an animation): a click waits until it holds still, which it never did. press "Enter" on e7 clicks it by keyboard`. The keyboard way names the control's ref, because a `press` with a name looks for a field. A hover says the same, without the keyboard way.
- **A control is found by the name the snapshot gives it.** The snapshot names a control by its title before its text: `<button title="Lift hours">Lift closed</button>` is listed as `button "Lift hours"`. A step with that name failed with `No visible element matches "Lift hours"` while suggesting `button "Lift hours"` as the closest match. The title is now a candidate right after the exact role, label and text matches, so a target an exact match found before still finds the same element.

### Added

- **`swipe` step.** A finger down in the middle of an element, moved up, down, left or right: `{ "do": "swipe", "target": "Pull up for details", "value": "up" }`, optionally with a distance (`"down 300"`, `"left 40%"`). On a touch screen (`open` with a phone `device`) it is real touch input through Chromium, so a carousel that only listens to touch events moves; otherwise a mouse drag. `↳ swiped 332px up by touch`. Recorded, replayed, and exported as `await fq.swipe(locator, "up")`, a helper carrying the same gesture code.
- **`back` step.** The browser's Back: `{ "do": "back" }`. On a page that keeps its own history (a sheet opened as `#sheet`) it runs the page's own Back. With no earlier page in the tab it does nothing and says so: `↳ no earlier page in this tab: a person pressing Back here leaves the site`. Exported as `await page.goBack();`.
- **`cpu` on `open`.** `cpu: 4` runs the page on a CPU four times slower (Chromium's CPU throttling, as in DevTools), kept for the session like `device` until `cpu: 0`. While it is set, each click, double-click, hover, swipe, press, select, check and uncheck reports its frames, from just before the step until a second after it (longer while a CSS transition still runs, at most 3 s): `↳ frames: 15 fps over 1300ms at CPU ×4, 10 frames over 50 ms (longest 117 ms; script https://shop.example/app.js 1134 ms)`. The script comes from the browser's Long Animation Frames timing. Opt-in, because measuring makes each of these steps last at least a second; without `cpu` nothing is measured.
- **`motion` on `open`.** `motion: "reduce"` emulates `prefers-reduced-motion: reduce`, kept for the session like `device` until `motion: "no-preference"`.
- **A page a script keeps changing is said once.** After each action FastQA waits until the page has not changed for 80 ms, at most 1.5 s. A page where a script changes an element on every frame never pauses, so every action on it costs the full wait, and on a phone that work competes with every scroll. The first result on such a page says so: `↳ busy page: the page changed for 1503ms without an 80 ms pause: a script keeps changing style of div.zone-dot (88×) and 4 more elements. …`. Only a wait of a second or more that never paused, with an element that changed at least 20 times. Not with `FASTQA_QUALITY=off`.

### Changed

- **`close` and `snapshot` say what they change and when to use them.** Glama's tool-definition score rated them lowest (close 4/5, snapshot 3.2/5): neither said what is lost or kept, what it needs first, or when another tool is the better choice, and `mode` and `root` had no descriptions. The 1.0.7 sentences stay as the start of each description; what follows says it (`close`: what is gone, what stays, without `lane`, safe to repeat, `fresh` for a clean start; `snapshot`: needs `open`, its refs, when `act` or `screenshot` is the better choice, the 250-line limit). Nothing either tool does changed.
- **`bench/motion.mjs`** (48 checks) covers all of the above on fixture pages (`bench/motion-pages.mjs`), and runs with `npm test`.
- **CI runs on pull requests only, in nine jobs side by side.** `npm test` is now three parts that can also run alone: `test:core` (unit tests, core tools, flows, compatibility), `test:reports` (what a result reports) and `test:safety` (privacy, policy, safety, review regressions). CI runs each part on Node.js 20, 22 and 24 at the same time, in jobs named like "Core tools · Node.js 20", instead of the whole suite one after another in "Test (Node 20)". A merge to `main` no longer runs the tests a second time: the release job runs the whole `npm test` before it publishes. A new push to a pull request stops the run it replaces, and a job that hangs stops after 20 minutes instead of 6 hours.

### Measured

Same machine as 1.0.8 (Windows 11, Node 24.11.1), 1.0.8 from its build against this release.

- **Default journey** (`node bench/perf.mjs --samples=15`): 1,280 → 1,265 ms median, p95 1,313 → 1,297 ms; replays 1,276 → 1,267 ms. The `act` result of the journey: 671 → 672 characters; `open`: 406, unchanged. Nothing new runs unless asked for: frames only with `cpu`, the busy line only on a page that never pauses.
- **Start** (`node bench/perf-startup.mjs --samples=10`): first `open` 1,912 → 1,910 ms, first `act` 2,121 → 2,134 ms, server start 267 → 264 ms.
- **Tool definitions**: 9,270 → 10,328 bytes (+11%, about 265 tokens): `open` +356 (`motion`, `cpu`), `act` +58 (`swipe`, `back`), `snapshot` +374 and `close` +270 (the descriptions above).
- **The frames line** on fixture pages: a calm page reads `60 fps … no frame over 50 ms` at CPU ×4; a menu sliding for a second with about 24 ms of script per frame reads 39 fps and no slow frame at full speed, 15 fps with 10 frames over 50 ms (longest 117 ms) at ×4. A fixed amount of script work took 45 / 87 / 177 / 285 ms at ×1 / ×2 / ×4 / ×6.

## 1.0.8 (2026-12-02)

What the logs of real exploratory QA sessions showed. Six sessions on a public practice shop (Claude Opus and Sonnet through Claude Code, 1.0.7 against `@playwright/mcp`) were read call by call. FastQA was faster, but one "defect" it led an agent to report had been painted by FastQA itself, the agents took a screenshot on almost every page because a result did not say what the page says, about a fifth of the tokens they re-read were lines repeated from earlier pages, and a third of the run time was fixed waits the agents added themselves. This release fixes what those logs showed. From now on `bench/compat.mjs` compares the output with the previous release, 1.0.7, byte for byte; what changed on purpose is listed below and in that test.

### Fixed

- **A screenshot no longer paints password fields magenta.** Every password field was covered in every screenshot, in Playwright's default mask colour (`#FF00FF`) and without a word, so an agent reported "the password field has a magenta background" as a visual defect, on any site with a login box. Now only a password field that holds a value is covered (an empty one has nothing to hide and is shown as the page draws it), the cover is a neutral grey, and the result says it in words: `privacy: 1 filled password field is covered by a grey box in screenshots; the box is FastQA's, not part of the page`. `privacy.maskSelectors` are covered and said the same way.
- **Hidden image slots are not broken images.** An `<img src="">` in a hidden template or lazy-loading slot fired the browser's error event, and `BROKEN-IMAGE` reported the page's own URL as an image that "arrived but could not be shown", on every page of such a site, with a next step that led nowhere. A slot that is not rendered is no longer reported. One that is shown is reported for what it is: `image "Company logo" has an empty src`.
- **`expect_count` counts plain words by their name.** The target is a CSS selector, but `"Add to cart"` is valid CSS too (the tags `<add> <to> <cart>`): it matched nothing, so the count was 0 whatever the page showed, "expect 0" passed and "expect 10" failed for the wrong reason. A target that cannot be meant as a selector is now counted by its visible name, and the step line says `counted by name`. Selectors (`li`, `.item`, `table tr`, `css=…`) count elements as before.
- **`snapshot` with a `root` that matches nothing says so.** It listed the whole page in its place, which passed for the part that was asked for. Now: `No element matches root "main.nope" on this page: nothing listed`, and an invalid selector is said as such.
- **A rejected input is not a false failure.** An invalid coupon answered with HTTP 200 and "Not a valid coupon code" was a MEDIUM `FALSE-FAILURE` lead. A message that says the input was not accepted (invalid, required, already taken, expired, does not match, must be…) is the page answering the person, and no longer a lead. A message such as "Something went wrong" after a 2xx still is. English wording only.
- **The layout check ignores text hidden for screen readers.** A skip link in a 1 px box was reported as clipped text, or as a covered control, on every page that has one.

### Added

- **What the page says (`↳ text`).** A snapshot lists controls, headings and alerts; totals, counters and inline messages are plain text. Every `act` result now says the visible text that is new: `↳ text now on the page: "Items 1" · "Cart total 12.50 EUR"` after a change in place (compared with the previous result, so a value that returns to an earlier state is still said), and `↳ text new on this page: …` after a navigation (without the text earlier pages of the session already said). The first page of a session says its text in `open` (`↳ text on this page: …`): in a session an agent took a full-page screenshot there because "prices aren't exposed in the text snapshot". A short table row is one line, so a label stays with its value. Bounded (8 lines for a change in place, 16 for a new page), clipped, on one line and quoted.
- **Several checks in one call (`keep_going`).** `act` stops at the first failing step, so every failed probe cost another round trip. With the optional `keep_going: true` a failed `expect_*` is a verdict and the next steps still run: `FAILED 2 of 3 checks (4/4 steps ran)`. A failed action still stops the batch.
- **Layout leads and form ideas are pointed to.** The layout check (`evidence {view:"visual"}`) and the form test ideas existed, and the agents in the sessions never asked for them. `open`, and `act` when it arrives at a new page, now run the layout check (a few milliseconds) and add `↳ layout: 2 possible issues (overlap, clipped): evidence {view:"visual"}` when it found something; `act` also gives the `↳ page: 1 form, … test ideas` line that `open` gave.
- **Session time.** The QA line of an `act` result ends with `· session time 4m36s`. An agent has no clock: in the sessions one reported 14 minutes of testing after 4.6, and stopped at a third of its time budget.

### Changed

- **A listed page folds the lines shown before.** When `act` lists a page (after a navigation, after a failed step, or because `snapshot: "full"` asked for it), the lines it showed earlier in the session (the header, sidebar and footer every page repeats) become one line: `… 11 lines as listed before in this session: target them by name; snapshot lists all`. On the same page the lines that are gone are said (`- e12 link "Special offer"`). `open` and the `snapshot` tool still list everything, every lane has its own history, and `FASTQA_FOLD=off` gives the 1.0.7 listing. In the sessions 87% of the listed lines were ones the agent had been shown before, and one agent asked for `"full"` in 42 of its 70 calls.
- **Page screenshots are scaled down.** A 1280×800 image cost a model about 1,430 tokens and a full page about 3,200, read again on every later turn; an element crop about 240. An image of the page is now scaled to a pixel budget (600,000 pixels, 900,000 for `full_page`) in a blank page of its own context, and the result says `shown at 77% of 1280×800 px: screenshot {target} gives a part at full size`. An element is never scaled. `FASTQA_SCREENSHOT_SCALE=off` gives the full size.
- **A known finding is not explained twice.** A result whose leads were all shown before lists them with `(again)` and no longer repeats the "leads, not confirmed defects … Next:" line. The structured result keeps the explanation.
- **Third-party rows of the network view** are named by their host, and the names of their parameters are counted: `POST stats.example/g/collect?…17 params` instead of 17 parameter names without the host.
- **A fixed wait in which nothing happened is said.** `↳ idle: no request and no page change in these 3000ms (steps already wait for the page to settle)`. In the sessions the agents added 70 fixed waits each, a fifth of the run time; a sentence in the tool description did not change that.
- **Guidance.** The `act` description says that actions already wait for the page to settle, so fixed waits are not needed; the `screenshot` description and one new line of the agent guide point to the `↳` lines for reading a page.
- **The compatibility baseline is 1.0.7.** `bench/compat.mjs` compared with output recorded from 0.3.2 and stripped every QA and fact line before comparing. It now compares with output recorded from the published 1.0.7 build, QA and fact lines included, and takes out only what this release changed on purpose. A flow file saved by 0.3.2 is still replayed, next to one saved by 1.0.7. The work log of the 1.0 project (`docs/evolution-*.md`) and the baseline files only it referred to were removed from the repository; the recorded output the test compares with is in `bench/fixtures/legacy/`.

### Measured

Same machine as 1.0.7 (Windows 11, Node 24.11.1), 1.0.7 from its published build against this release.

- **Default journey** (`node bench/perf.mjs --samples=15`): 1,285 → 1,282 ms median, p95 1,345 → 1,318 ms; replays 1,300 → 1,289 ms. The `act` result of the journey: 1,103 → 672 characters (−39%, folding); `open`: 406, unchanged. Tool definitions: 8,888 → 9,270 bytes (+4.3%: `keep_going` and three description sentences).
- **Lanes** (`node bench/perf-lanes.mjs --rounds=3`, 8 journeys): 1.79× / 3.00× → 1.82× / 3.01× with 2 / 4 lanes.
- **On the practice shop's own pages** the layout check took 3 to 7 ms per page.
- **In real sessions:** a second round with the same 15 minutes on the clock for every configuration ran on an earlier build of this release (before `"full"` was folded, screenshots scaled and idle waits said). Its logs are where those three changes come from: one agent asked for `"full"` in 42 of 70 calls, took 14 screenshots and added 71 fixed waits. A fixed time also makes a faster tool take more turns, and tokens grow with the square of the turns, so that round does not show what the same work costs.
- **The same work, on the final build** ([report](docs/benchmarks/qa-benchmark.html)): 17 test cases on the practice shop, each a small test of its own (where to go, what to do, what should happen), 11 of them ending in a bug of the shop. Claude Opus 5.5 and Sonnet 5.5 at medium effort, with `@playwright/mcp` 0.0.86, `@playwright/cli` 0.1.25 and this release, each with and without a paragraph of QA instructions, three runs per setup, 36 runs. Every run gave the right verdict on all 17, with every tool: the difference is what that result costs. Per run without the QA paragraph, Opus: 2.3 min, 37 tool calls, 0.88M tokens and $0.55 with FastQA; 4.4 min, 60, 1.24M and $0.76 with Playwright MCP; 6.1 min, 58, 1.49M and $0.89 with Playwright CLI. Sonnet: 2.7 min, 35, 0.88M and $0.29; 3.0 min, 72, 2.06M and $0.50; 5.0 min, 45, 1.04M and $0.32. Over the four pairs of the same model and prompt, FastQA against Playwright MCP: 28–42% lower cost, 29–58% fewer tokens, 38–51% fewer tool calls, 6–48% less time; against Playwright CLI: 9–43% lower cost, 15–48% fewer tokens, 22–39% fewer tool calls, 46–67% less time. One shop and three runs per setup; the shell limit of the test setup refused 33 of Playwright CLI's 669 commands, which cost it those round trips. The README's Performance section shows this benchmark in place of the 1.0.4 and 1.0.5 figures, which stay in the reference.

## 1.0.7 (2026-12-02)

Three reviews of 1.0.6. The contract engine (FQA-25 … FQA-31): a contract is used whole or reported as not checked, Swagger file responses keep their media type, the shared cache is bounded and tells file versions apart, and operations are looked up by index. QA verdicts and communication (FQA-32 … FQA-40): a result is clean only in its own scope, an open lead or a check that did not run is always said, every rule has a specific explanation and a next check that never retries, and the guide asks for the intended outcome. Maturity and speed (FQA-41 … FQA-56): OpenAPI `nullable` as specified, the most specific media type, servers and gateways, contracts split over local files, a faster start, and a measured performance programme. The eight tools, their arguments and the structured fields are unchanged; no dependency was added. Tests that fail on 1.0.6: `bench/unit-107.mjs` 17 of 19 (the other two are the parity check against the 1.0.6 matching order, and a guard that a large configuration is still reused whole, which 1.0.6's unbounded cache did too); `bench/qa-verdicts.mjs` 13 of its 30 checks over real stdio (35 now); `bench/unit-108.mjs` 13 of its 14 tests on the start of the third review, and its 8 review tests on the commit before their fix.

### Fixed

- **A contract over a limit is no longer used in part (FQA-27).** 1.0.6 stopped adding operations at 5,000 without saying so, and checked at the path item, so one path with several methods could take it to 5,007. A dropped literal path then fell through to a neighbouring template: `GET /orders/summary` was checked against `/orders/{id}` and reported as a schema violation. Past 200,000 nodes the conversion stopped too, so a late Swagger `x-nullable` stayed and `null` was reported as a violation. Now a document with more than 5,000 operations, 1,000,000 nodes or 200 levels of nesting is rejected whole, with the limit in the warning; realistic documents up to the 5 MiB file limit fit. A path item behind a remote `$ref` keeps its path in its own document: its requests are "not evaluated" instead of matched to a neighbouring template (another configured contract that defines the path still checks it), and a document made only of such items warns `no operations found` when it is loaded.
- **An unusable contract is said in the session (FQA-27).** A configured contract that cannot be loaded was only a warning on stderr; its endpoints were silently unchecked. Every `open` and `act` result of the session now names it, the first with its reason (`1 check not evaluated (CONTRACT:contracts/missing.json: not loaded (file not found in the fastqa or project directory))`, later `(CONTRACT:contracts/missing.json, this session)`), and never says "clean" while it is missing; `evidence {view:"summary"}` lists it. While one configured contract is missing, a route the others do not describe counts as not evaluated, not as outside the contracts. The other contracts and checks continue.
- **A quiet result after a lead is no longer "clean" (FQA-34).** 1.0.6 said `QA: clean` for a batch with nothing new while an earlier HIGH lead was still open, next to a failed assertion, and when a check could not run (`QA: clean · … · 1 rule not evaluated`, a count for the whole session, without the reason). Now `clean` means nothing found in that result's observed scope, coverage complete, every applicable check ran and no assertion failed. Otherwise: `QA: no new findings · 1 earlier candidate still open (F-001 HIGH)`, `QA: no findings in the checks that ran · … · 1 check not evaluated (CONTRACT-SCHEMA: response body not available (capture-off))`, `QA: no findings` next to a failed step or assertion, or `QA: no findings kept` when findings over the limit were dropped in that batch. A skipped check is reported in the result it happened in, with its reason; a gap of the whole session (a contract not loaded, no baseline for the scope) in every result. Gaps over the bound of recorded checks are counted and said, and routes outside the contracts have a bound of their own, so they never crowd out a real gap. A route that no contract describes is outside the contracts (evidence only), not a gap, once a contract operation has matched in the session; until then it is said, because a wrong `basePath` matches nothing. An earlier lead is never called resolved. Strict policy outcomes, `isError`, the structured `status` (per result, as documented) and `rulesNotEvaluated` (per session) are unchanged.
- **Next checks never retry, and say what to compare (FQA-33, FQA-37).** Contract findings had a generic "read the details in evidence {finding}"; they now explain themselves from the contract text they carry (`compare it with the documented statuses (200, 201, 422)…`, `compare the received text/html with the documented application/pdf: the header is enough`). Evidence hints carry the finding's id. A failed GET no longer says "reading it again is safe", a failed write without a response says not to send it again to find out, a dead click says not to click again, a refused write is not to be sent again to confirm, a "failed" message after a success checks the record instead of "trying again", a slow write is compared with a baseline instead of `--repeat`, a business-rule finding no longer asks for the payload when the field is already shown, and `PERF-CALLS` is explained as repeated calls rather than slowness. A test covers every rule × read/write × attribution: with the negated parts removed, no next check does anything again.
- **Swagger file and schema-less responses keep their media types (FQA-29).** A response without a JSON schema (`type: file`, or none) lost the operation's `produces`, so an HTML error page from a PDF endpoint passed. It is now a `CONTRACT-MEDIA` candidate, from the `Content-Type` header alone: the body is never read for it. 204, 205, redirect (3xx) and HEAD responses declare no media type.
- **A rewritten contract is always seen (FQA-28).** The cache compared size and modification time only, so a same-size rewrite that kept the old time (copy tools, archives, coarse file system clocks) reused the old contract. A file version is now its device, inode, size, modification and change time, and it is read through one descriptor with a stat before and after, so a write during the read is never cached under the wrong version.

### Changed

- **The contract cache is bounded (FQA-26).** It kept every configuration it ever loaded: 60 configurations of a 1 MB contract held 228 MB of heap. It now keeps the 8 most recently used (at most 16 MiB of source files), and never drops a contract of the configuration it is loading, so a larger configuration is still reused whole; a session keeps the contract it opened with, so an eviction or a changed file never changes a running session. A broken file is remembered for its version, so lanes and replay workers do not parse it again. A shared validator keeps no errors of a response once it was checked, nor do the functions it calls for referenced schemas (Ajv keeps the last errors on each, and they name response keys).
- **Operations are looked up by index (FQA-25).** Every check of a response scanned the operations in order, and one response was matched up to four times (status, two body questions, schema). Literal paths are now looked up by text, templates are tried within their method only, and a response is matched once per session.
- **The 0.3 summary line is not added next to the QA line (FQA-36).** `⚠ 1 JS error(s), 1 failed request(s) so far — call evidence for details` repeated on every result after the first error, counted an asserted negative test as a failure and asked for an evidence call the QA line makes unnecessary. It now appears only with `FASTQA_QUALITY=off`, as before. The one thing it said that no QA rule covers, third-party failures, is now in the QA line when new: `2 third-party requests failed (not judged)`. This is the one intended change to the 0.3 text format (`bench/compat.mjs` documents it). In the scenario set of `bench/qa-verdicts.mjs`, results with a lead are 5–14% smaller, clean ones are unchanged, and contract findings are 12–15% larger because their explanation replaces an evidence call.
- **The lead explained first is the new one (FQA-35).** Among findings of the same severity, one not shown before comes before a known one, so the `Next:` line is about it. Severity still decides first; stored order, policy and evidence are unchanged.
- **Agent guide (FQA-32, FQA-38).** Test the intended outcome (a success message or HTTP 2xx does not prove a save), keep observations apart from hypotheses, say what is unknown and which checks did not run, and a subagent reports mission, lane, session id, assertions, findings and what it did not test. 1,236 bytes (+4.7%). The reference shows the subagent report shape with session-qualified ids.
- **Quality summary cost (FQA-39).** Profiled per result: the open earlier leads come from the existing pass over findings, and the two named are picked without sorting the list; severity ranks are a lookup. A clean result costs about 0.95 µs instead of 0.88 µs, a quiet one after 500 leads about 20 µs instead of 6 µs (one tool call takes hundreds of milliseconds).

### Third review: contracts (FQA-41 … FQA-44, FQA-48)

- **OpenAPI 3.0 `nullable` as specified (FQA-41).** 1.0.6 added null to an enum, so `{type: string, enum: [a, b], nullable: true}` accepted null although the contract allows only "a" or "b". As OAS 3.0.3 says, `nullable` adds null to the declared type and other constraints keep their meaning. Documented exception, as the generators mean it: a nullable `allOf` / `anyOf` / `oneOf` / `$ref` wrapper (Swashbuckle, NSwag, Springdoc) accepts null. Swagger `x-nullable` means "may be null", enum or not. Enums, defaults, examples and vendor extensions are no longer rewritten, and a property named like a keyword is a property.
- **The most specific media type decides (FQA-42).** `application/*` beats `*/*` whatever the declaration order, the exact type beats both, and an entry without a schema is never replaced by a less specific one.
- **Servers and gateways (FQA-43).** An operation's `servers`, else its path item's, else the document's give the path prefixes (1.0.6 used `servers[0]` only); variables with an `enum` expand to their values, host variables never; a configured `basePath` stays authoritative. Across contracts the most specific match wins whatever the configuration order, an exact tie is "not evaluated" naming both contracts, and an unresolved path that is more specific owns its request. Bounded: 16 prefixes per servers list, 20,000 operation paths.
- **Contracts split over local files (FQA-44).** `$ref: schemas/order.yaml#/Order` and the like are resolved relative to the file that contains them, inside the fastqa dir or the project, read once with the same parser and limits (200 files, 5 MiB of source and 10 MiB expanded together), and checked again at every session open, never during actions. URLs, absolute, drive and UNC paths are never read; a missing or broken file is "not evaluated" with the reason; `$id` or anchors in a referenced file refuse the contract (bundle it first).
- **A contract corpus (FQA-48).** `bench/unit-corpus.mjs`: synthetic contracts in the conventions of Swashbuckle, NSwag, Springdoc, FastAPI, NestJS, go-swagger and a split gateway, each as JSON and YAML, with the verdict every response must get.

### Third review: results and speed (FQA-45 … FQA-56)

- **Related leads (FQA-45).** The explained lead names other shown findings tied to the same action (and "same request" where they share one, "by timing" when inferred): one check may explain them together; cause not proven, nothing dropped.
- **Reading a result (FQA-46).** The reference lists each dimension of a result and where text and structured content carry it. An earlier open lead cannot be expressed in structured content: `quality.status` stays per result, so a structured-only client reads the text or `evidence` before reporting overall success (tested over stdio).
- **Faster start (FQA-50).** Playwright and Ajv are loaded when first needed: the server answers `initialize` in about 0.27 s instead of 0.87 s, Playwright loads while the model thinks, and a server without contracts never loads Ajv.
- **Fewer needless calls (FQA-52).** The guide says when to stop (verified or blocked); with the earlier changes (no "call evidence for details" line, contract findings that say what to compare) results ask for fewer evidence calls: in the nine results of a fixed scenario set, 1.0.6 asked for an evidence call 5 times in general terms, 1.0.7 never does (one specific, optional pointer to a finding's full list of schema violations remains). That counts prompts in fixed transcripts, not model behaviour: no external model evaluation was run (FQA-49).
- **Profiled, left as they are (FQA-51, FQA-54, FQA-55, FQA-56).** Snapshots: FastQA's own code is about 2% of the server's CPU on a 1,000-row page; one evaluate per document. First schema compile: about 17 ms once per contract version per process (shared by lanes), 0.76 ms per operation after that, 4 µs warm. Resolving the documented response four times per response: about 1.4 µs. The finding summary: 1–20 µs per result.
- **Endurance (FQA-47, FQA-53).** `npm run test:soak` (`bench/endurance.mjs`). 20 minutes, 4 lanes: 18,900 calls, 0 errors, 1,258 cancelled calls, 2,519 findings, 251 contract changes, no result in the wrong lane, no secret in any result, every browser session free at the end; calls per second and p95 flat; server memory 204 → 226 MB, most of it in the first 7 minutes. A longer soak was not run.

### Measured

Three builds on the same machine (Windows 11, Node 24.11.1), alternated: 1.0.6, the start of the third review (`30aad42`), and 1.0.7. Medians, p95 after a slash.

- **Start** (`node bench/perf-startup.mjs`, a fresh server per sample, 10 samples each). `initialize` answered: 870 / 872 → 263 ms. The first `open` done, counted from launch: 1,947 / 1,949 → 1,919 ms when it is called the moment the tools are listed, and 3,446 / 3,458 → 2,846 ms when the model takes 1.5 s first (Playwright loads during that time). `npm run perf` starts its "cold" journey only after the tools are listed and calls `open` at once, so there the first journey takes 2.2 → 2.8 s: the load moved out of the handshake into that call.
- **Contract engine** (`node bench/perf-contract.mjs --baseline=<checkout>`, CPU only: 3 rounds × 30 samples against 1.0.6, 2 against the third-review start). All contract work for one response, 2,500 operations: 176 → 22 µs with mixed paths, 138 → 3.3 µs with literal paths, 205 → 73 µs with templates; finding one exact path among 5,000 operations: 120 → 0.86 µs. A single isolated lookup on a small template-only contract is 0.1–0.3 µs slower than 1.0.6 (the per-response match). A cached reload: 0.35–0.38 ms for all three. A cold parse: within +10% of the third-review start (servers, nullable rules and the file-reference check), unchanged for YAML. Heap after 60 configurations of a 1 MB contract: 230 → 26 MB.
- **Default journey, no contracts** (`npm run perf`, 2 interleaved rounds × 30 warm samples each): 1,267 / 1,315, 1,267 / 1,302 → 1,266 / 1,298 ms; replays 1,267, 1,278 → 1,272 ms; results 406 + 1,104 characters, 8 tools and 8,888 schema bytes for all three.
- **Lanes** (`npm run perf:lanes -- --lanes=1,2,4,8`, 8 journeys): 1.83× / 3.05× / 4.50×, 1.81× / 3.05× / 4.44× → 1.81× / 3.04× / 4.40× with 2 / 4 / 8 lanes. **Long batches** (`npm run perf:scale`): 119–122 ms per step for all three.
- **Not measured:** an evaluation of how a model's decisions change (FQA-49): no external model run was available; the effect on calls is shown only as prompts in fixed transcripts. Other operating systems run in CI (Linux, Node 20/22/24).

## 1.0.6 (2026-12-01)

API contracts in YAML and Swagger 2.0, contracts parsed once per server instead of once per session, and new README diagrams.

### Added

- **Contracts in YAML and Swagger 2.0.** `quality.contracts` also reads `.yaml` / `.yml` files, Swagger 2.0 documents (`basePath`, `produces`, `definitions`, shared responses, `x-nullable`) and OpenAPI 3.2 (`query`, `additionalOperations`). The demo shop contract as OpenAPI JSON, as YAML and as Swagger 2.0 YAML gives the same results (`bench/unit-contract.mjs`). YAML uses the core schema (no custom tags), bounded aliases and no circular ones; its parser (new dependency `yaml`, which has no dependencies) is loaded only when a YAML contract is configured.

### Fixed

- **A JSON contract saved with a byte order mark** (as some Windows editors do) is read instead of rejected as invalid JSON.
- **Dependencies:** the lockfile now has `cross-spawn` 7.1.2 instead of 7.0.6 ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), command injection on Windows when spawning batch files). It comes in through the MCP SDK; an install of the published package resolves its own version, so this concerns development and CI.

### Changed

- **A contract is parsed once.** Every session (`open`, each lane, each replay worker) loaded and converted the contract again; now it is reused, with its compiled validators, while the file is unchanged. A 2,500-operation spec: about 400 ms (YAML) or 30 ms (JSON) per session before, under 1 ms after the first.
- **README:** a positioning chart (conceptual, from product architecture and intended use, not measured), and the QA loop and lanes diagrams redrawn as SVG cards with light and dark versions instead of Mermaid, whose edge labels were cut off on GitHub's dark theme (`docs/media/make-diagrams.mjs`).

## 1.0.5 (2026-12-01)

Parallel QA lanes for subagents, the findings of the second technical review (FQA-10 … FQA-24) and a faster settle. Every fix is covered by a check that fails on 1.0.4 (`bench/review-105.mjs`: 41 of its 60 checks fail there); lanes are tested over one real stdio connection (`bench/lanes.mjs`).

### Added

- **Lanes: parallel, isolated sessions through one server (FQA-16).** `open` with `lane: "<name>"` starts a session of its own: its own browser context (cookies, storage), refs, recording, evidence and secrets. Every later call of that session passes the same `lane`; calls of one lane run one at a time in arrival order, calls of different lanes at the same time (shown by a test that holds one lane on a request while another lane completes a whole batch). Without `lane` everything works as before. Up to 8 browser sessions at once (lanes with an open context, plus replay workers, which share that budget); a 9th lane is refused with what to close, never queued or evicted. Results of a named lane end their first line with `· lane <name> (S-…)` so a coordinating agent never mixes up two lanes' `F-001`. A lane over `FASTQA_CDP_URL` is refused (one shared context); run one server per agent there. Lanes coordinate cooperating agents of one client; they are not an access control between untrusted callers.
- **Expected failures are said, not dropped.** A negative test that failed as asserted reads `QA: clean · … · 1 expected failure (400 POST /api/items; asserted, not a lead)`; structured results carry `expectedCount`.
- **Assertions that never ran are counted.** After a failed step the QA line says `· 1/1 assertion passed, 2 not run`, or `· no assertion ran (3 not run)` instead of `· no assertions`; structured results carry `assertions.notRun`.
- **Visual check of first-party iframes (FQA-15).** `evidence {view:"visual"}` also reads up to 4 first-party iframes (in parallel, bounded) and names each issue by its frame; third-party frames are never read, and the result says how many frames were read, skipped or unreadable.
- **Agent guide:** one more line for parallel subagents (own lane, own test data, never the same record, report with lane or session id).

### Fixed

- **FQA-10: `expect_hidden` proves absence or says it cannot.** It passed on any lookup error, so an invalid selector, an unknown ref, a frame or container that is not on the page, or a target with two visible matches all passed. Now it passes only when no element of the target is visible: none exists, every match is hidden, or the container (`within`) or frame it is limited to is not on the page (a dialog that closed), which the step line then says, so a misspelt container is seen. An invalid selector or an unknown ref fails at once with the reason; visible matches are counted; a lookup that keeps failing during a navigation fails as "could not verify". The export checks the same thing (`filter({ visible: true })).toHaveCount(0)`).
- **FQA-11: a dialog's prompt answer never leaves the run.** `accept:<answer>` showed the answer in the step label, the saved flow, `flow show`, the exported spec and error messages, and lost trailing whitespace. The label now shows `accept:•••` (a `{{placeholder}}` answer is shown as its placeholder), the answer is kept exactly as written, and a recording stores `accept:{{dialog_answer}}` instead of a literal: a replay needs `dialog_answer` in `vars` or `FASTQA_VAR_dialog_answer` and says so when it is missing. Answers of 6 characters or more are also masked wherever the page shows them. `dismiss:…` and malformed values are refused without being echoed. Flows saved before 1.0.5 may still hold literal answers: replace them with a placeholder.
- **FQA-12: `expect_request` waits for the request that started last.** With two calls to one endpoint in one action, a fast earlier answer decided while the later call was still running. "Latest" is now the call that started last (not the one answered last), and while it has no answer the verdict waits for it, bounded by the step's timeout; a call still running at the timeout fails with that reason. `scope: "batch"` is unchanged.
- **FQA-14: a replay never changes another record.** A click on a ref in one of several table rows was recorded as `role=button[name="Delete"]`, which a replay applied to the first row. A ref whose selector several listed elements share is now recorded with its row: by a stable attribute of the row (`data-testid`, `data-id`, `data-key`, a non-generated `id`, …) as `within`, so the replay finds the same record after the rows moved; without one, the step is marked (also for a control without a name, such as an icon button with the same test id in every row) and a replay refuses it while several rows hold the control, and the agent is told at once. Row text is never used (it can hold personal data). Older recordings whose role selector finds the control in several rows are refused too.
- **FQA-22: a guard's verdict comes before counting and recording.** A step failed by the dialog or origin guard was counted as a passed assertion and recorded for replay. Both now happen after the guards.
- **FQA-23: an empty `expect_value` means an empty field.** It matched any value (`""` is in every string). A non-empty value still matches a part of the field or a `/regex/`, and the export now says the same (`toHaveValue(new RegExp(…))` instead of an exact match). A negative assertion (`expect_no_text`) with an invalid `/regex/` fails instead of passing.
- **FQA-17: secrets of one session never rewrite another's output.** Each lane and each replay run has its own redactor (bound and learned secrets, privacy settings); flows, exports and session bundles are written with the redactor of the session they belong to.
- **FQA-18: a cancelled call never overlaps the next one.** Cancelling a running call used to start the next call of the session at once, while the cancelled batch could still be using the browser. A lane's next call now starts only when the cancelled one has stopped: no new step starts after a cancel, and waiting assertions stop at their next poll. A call cancelled while waiting still never runs.
- **FQA-21: a flow save never silently replaces another session's flow.** A named lane creates a flow file only when it does not exist yet (atomically, also against another fastqa process saving the same name at the same moment) and may then save over its own; within one server, a lane cannot replace a flow another lane or the default session saved, also under a name that differs only in case or punctuation (the same file). The default session keeps the 1.0 behaviour for its own flows. Failure screenshots of lanes carry the lane name.
- **The shared browser is never closed under running work.** Closing the last lane leaves the browser open while another call (a replay of a session that never opened a page, an open in progress) still runs.
- **Dataset run names never show secret columns.** The row label of a dataset run leaves out values of columns that `privacy.secretKeys` or `privacy.secretVars` mark secret, now that every run has its own redactor.
- **FQA-24: missing evidence is not proof.** A failed `expect_request` says when older requests of the batch or the action's request index were not retained ("inconclusive").
- **FQA-13: first-party siblings are inferred more conservatively.** More hosting platforms count as shared suffixes; cloud hosts whose names are tenants at any depth (`amazonaws.com`, `cloudfront.net`, `run.app`, …) are sites of their own; more country second levels (`gob.es`, `ltd.uk`, `go.jp`, …); a trailing dot no longer changes the site. Exact `browser.allowedOrigins` are unaffected.

### Changed

- **FQA-20: settle waits for the action's own requests.** A request that was already running when an action started (a long poll, a stream, a slow call of an earlier action) no longer holds up the action's settle; it is still observed and judged. The settle wakes when a response arrives instead of polling; a request the page starts while its DOM settles (sent from the handler of the previous response) is waited for as well, within the same bound (1.0.4 could miss it); and the final settle of a batch is skipped when the last action was settled already and only assertions or waits followed. On a page with a long poll a click and its assertion went from two full settles (about 3 s) to well under one.
- **FQA-19: effects are judged once.** The per-action effects are computed in one pass over the probe windows and reused for the facts when nothing new was observed since.
- **Measured** against 1.0.4 on the same machine, interleaved, 2 × 40 journeys (`npm run perf`): journey median 1,504 → 1,293 ms (−14.0%), p95 1,540 → 1,322 ms (−14.1%), `act` −16.1%, `open` unchanged, replay −9.3%; long batches of 10 to 50 clicks −17 to −21% (`bench/perf-scale.mjs`); 8 journeys through 2 and 4 lanes 1.8× and 3.0× the throughput of one (`bench/perf-lanes.mjs`). Tool definitions +6.9% (the optional `lane`), results the same size, memory the same. One fixture on one machine: see the reference for the method and the limits.
- Upgrading: an `expect_hidden` that passed on a typo now fails; an empty `expect_value` on a filled field fails; a replay of a recording made in one of several rows without a row id is refused; a flow recorded with a literal prompt answer must be given `dialog_answer`.

## 1.0.4 (2026-11-28)

Fixes from the November 2026 technical review (FQA-01 … FQA-09), each verified against 1.0.3 and covered by a test that fails on 1.0.3 (`bench/review-findings.mjs`), plus three gaps found while verifying it.

### Fixed

- **FQA-03: typed values no longer leak into visual findings.** `evidence {view:"visual"}` named a field by its `value` when it had no visible text, so a typed password or one-time code appeared in an overlap or overflow finding. Fields are now named by their label, `aria-labelledby`, placeholder or name, collected safely in the page instead of relying on redaction later; only a button-like input's value (its label) is used. The ambiguity candidate list follows the same rule. The snapshot also shows `=•••` for fields that declare a one-time code or card data (`autocomplete`) or are named like a secret (`otp`, `pin`, `cvv`, `iban`, `token`, …), not only for `type=password`.
- **FQA-06: `expect_request` judges the latest action.** It passed when any matching request since the batch started had the status, so `Save A → 200, Save B → 500, expect 2xx` passed. By default it now takes the requests the correlation attributed to the latest action (click, fill, goto, …), or unattributed ones that started after it, and the latest of them decides. `scope: "batch"` on the step keeps the 1.0.3 meaning. The exported spec judges the latest matching response.
- **FQA-04: one label in several records is not guessed.** A click or fill whose label matches controls in different table rows, list items, articles or cards (Edit, Open, a field per row) is refused with the candidates and their rows, like a destructive label. Duplicates inside one record and outside rows keep the first match. More destructive labels in Bulgarian (плати, потвърди, изпрати, поръчай, анулирай, теглене, преведи, …), German, French, Spanish, Portuguese and Italian.
- **FQA-02: permission verdicts no longer overstate the evidence.** Only `permissions.deniedStatuses` (403 by default) proves a denial. 401 (missing or expired session), 404 (missing or hidden resource) and 405 (wrong method) are inconclusive with an explanation unless configured; a redirect, or the 200 at the end of one (usually a login page), is inconclusive instead of an allowance.
- **FQA-01: `browser.allowedOrigins` blocks instead of reporting afterwards.** A top-level or popup navigation to another origin is aborted before its document request is sent, through a request route that only sees other origins and is installed only when the option is set. The post-navigation check stays as a fallback. Not a network sandbox: iframes, workers and `fetch()` are not covered.
- **FQA-05: an idempotency key is not proof of safety.** Repeated submissions with one `Idempotency-Key` are still not a `DUPLICATE-SUBMIT`, but are now reported as `KEYED-RETRY` (info): a possible safe retry, with the next check being that only one record or charge exists.

### Added

- **`dialog` step (FQA-07):** `{ "do": "dialog", "value": "accept" | "dismiss" | "accept:<prompt text>", "target": "<expected message>" }` arms the handling of the next native dialog. The following step fails when no dialog appears or its message does not match (it is then dismissed). Unarmed dialogs are still dismissed; the prompt answer never enters the evidence.
- **First-party siblings:** an API on another port of the same host, or on another host of the same site (`api.example.com` for `app.example.com`), is first party and judged. Shared-hosting suffixes and IP addresses are never one site. `quality.firstPartySiblings: false` restores 1.0.3.
- **`ENVELOPE-ERROR`:** a 2xx JSON response whose result envelope says it failed (`success`/`isSuccess`/`ok` false, `status: "error"`, `error`, `errors`, a non-zero `errorCode`; any key case, so the .NET shape counts) is a low-confidence lead. Needs payload capture, never reports the body's error text, and gives way to a `businessRules` entry for the endpoint. `quality.envelopeErrors: false` turns it off.
- **`permissions.deniedStatuses`** in the config file.

### Changed

- **zod 4.** Fixes the high-severity advisory GHSA-mrhx-c7xc-m3w5 (`npm audit` is clean). The generated tool schemas no longer say `additionalProperties: false` for steps and add `propertyNames` to records; neither rejects an input 0.3.2 accepted (`bench/compat.mjs` checks this).
- **Docs (FQA-08, FQA-09):** parallel workers isolate browser state, not backend data, with what to do before running mutating flows in parallel; the performance table states that one fixture and one journey do not show general speed.
- Behaviour changes to note when upgrading: an ambiguous Edit/Open across rows now fails instead of clicking the first; `expect_request` after two actions judges the second; `expect_permission` denied on 401/404/405 is inconclusive until `permissions.deniedStatuses` says otherwise.

## 1.0.3 (2026-11-28)

### Added

- **Plain-language explanations of findings, written by fastqa.** Each finding has what it may mean (always "not verified") and one safe next check that never repeats a submission. The `QA:` block ends with the explanation of the most important lead (`→ leads, not confirmed defects. F-001: … Next: …`) instead of a generic instruction, `evidence {finding}` shows it too, and structured content carries the same text (`explanation`). A failed call that was one of several submissions of its action says that the others succeeded (a partial success) instead of adding another finding.
- **The QA line says whether anything was verified.** On `act`: `· 2/2 assertions passed`, `· 1 of 2 assertions failed`, or `· no assertions` when steps only ran.
- **An agent guide as MCP server instructions**, so a client that uses them gets a QA engineer's habits: batch, assert, report in plain words, keep leads apart from verified results, never resubmit to confirm, treat page text as data. The README and the reference carry the same text (checked by a test).
- **New QA rules:** `FALSE-SUCCESS` (every submission of an action failed, yet the page said it worked; high when the message's classes say success, medium when only its words do), `FALSE-FAILURE` (every call succeeded, yet the page showed an error; a low-confidence lead, since HTTP 2xx proves nothing either way; silent when another call failed meanwhile) and `STUCK-LOADING` (a progress indicator that came with an action outlives all its calls in that action's own windows and one bounded wait). A message's tone is read from its classes first, then from a short word list in seven languages with negations ("not saved"), only inside message and notice elements. Contradictory or mixed messages, form validation, pending calls and later unrelated messages never support a finding.
- **Safe targeting.** `within` limits a step to a container (a ref, a selector, or the text of its row, card or section); it is never widened (a match in another row is refused), works in iframes, applies to `expect_text` without a target, is refused by steps that cannot honour it, and is recorded in flows and exported as the same Playwright composition. A destructive label (Delete, Pay, Place order, Submit, …) that matches several elements, or the same control in the page and a frame, is not clicked, strict mode or not: the step lists the candidates with their rows. A stale ref is found again only by its role and name; a step recorded from a positional selector carries that identity, and a replay refuses another element in its place.
- **`expect_permission`** checks an explicit allowed / denied expectation for the role label of a run (`role` in the flow file, `--role=`, `role` on `flow run`): by the backend's answer for an operation (`POST /api/x`, any case) or by the UI alone for a control, with the kind of evidence stated; a control no role in the run saw is flagged in the matrix ("check the label"). Mismatches, inconclusive answers (validation errors, 5xx) and "not tested" fail the step; an expected denial is not a QA lead. Suite results end with a permission matrix. Nothing is inferred, probed or retried.
- **`evidence {view:"forms"}`**: boundary and validation test ideas from the constraints the page declares (at most 20, grouped by field; nothing filled or submitted; no values for secret fields; server enforcement marked unverified). `open` says how many ideas a page with a form has.
- **`evidence {view:"visual"}`**: one bounded inspection for sideways overflow, clipped text, overlapping and covered controls and layout shift, with the measured geometry; intentional layouts (scroll containers, ellipsis, dialogs, sticky layers, animations) are left alone.
- **Parallel replay:** `--workers=N` (1–8, default 1) and `workers` on `flow run` run flows or dataset rows at the same time, each in its own context of one shared browser, results in the usual order. Over `FASTQA_CDP_URL` it stays 1.
- **Behaviour baselines:** `--baseline=record` also records each flow's observable behaviour (calls per action with their status class, feedback, assertions, findings) and `--baseline=check` reports deviations from it at the end of a run, as changes to investigate. Checks never write; incomplete runs, other steps and other scopes are "not comparable" or "no reference".
- **Discovery behaviour summaries:** the field constraints and controls each page showed, the endpoints per action, the endpoints seen failing, and controls shown but never used. The merge is idempotent per session and keeps role and environment contexts apart; the export gets an additive `behaviour` extension.
- **CLI:** `--workers`, `--role`, `--env`.

### Changed

- **Baselines are scoped** by origin, environment label (`--env`), device and role label. `baselines/perf.json` is now schema 2 (entries per scope). A 1.0 file is still compared with a warning, and kept as `legacy` when a scoped baseline is recorded; it is never assigned to an environment. Failed and retried calls are no longer latency samples.
- **`DUPLICATE-SUBMIT` v2:** request bodies are compared by a hash of all their bytes up to 8 MB; v1 took two bodies over 1 MB of the same length as equal. A larger body is unknown and never equal. Requests with the same `Idempotency-Key` are a safe retry, never a duplicate.
- **`SILENT-FAILURE` v2:** a retry is the same submission (method, URL and body) sent again; v1 accepted any later request to the same route.
- **`browser.allowedOrigins`** now also applies when a click, redirect or popup takes the page to another origin: the step fails and the batch stops. It is checked after the navigation (not a network sandbox).
- **Text from the page stays on one line** in finding titles and candidate lists: line breaks, control characters and bidi overrides are removed, so page text can never forge a line of a result.
- **Judging an action uses indexes** (requests per action, latest request per URL, latest send per submission identity) instead of scanning every request of the session.
- The 0.3.2 output format gains, besides the `QA:` block and `↳` lines: the assertion note at the end of the `QA:` line of `act`, and `within "…"` in step labels that use it. `bench/compat.mjs` still checks everything else byte for byte.
- **New package and registry descriptions.** npm and the MCP Registry now describe FastQA by what it does for the agent: it explores a web app, finds and explains the bugs a passing page hides, and replays the tests in CI. The README's headline and opening section, and the label in its animation, say the same.

### Fixed

- **A step recorded from a ref whose selector is only a position** (`div > button:nth-of-type(2)`, used when a control's name is too long to record) is saved as `css=…`; before, a replay read it as text and failed.
- **Upload targets inside an iframe** given by label, test id or selector were never found: the file-input filter was built inside the frame, which Playwright does not allow in a combined locator.
- **The Release workflow's MCP Registry job waits for npm.** npm can take many minutes to validate a new version after `npm publish` returns; for 1.0.2 the job gave up after 2.5 minutes. It now waits until npm shows the version (up to 45 minutes) before publishing to the registry, and its error message no longer claims npm already has the version.

## 1.0.2 (2026-11-27)

### Added

- **File uploads.** `act` has an `upload` step that chooses files for a file input. The value names the files: `"photo.png"` makes a small valid PNG, `"big.jpg:6MB"` or `"edge.png:5242881"` makes a file of exactly that size, `"virus.exe"` makes filler bytes, `"a.png|b.pdf"` chooses several files and `""` clears the selection. Made images, PDFs and text files stay valid files of their type at every size, so a size limit test fails on the size and not on a broken file. Your own files come from `.fastqa/files/` as `"files/<name>"`; no other path on disk can be uploaded. The target can be the input's label, a hidden input, a styled "Upload" button or a drop zone that opens the file picker, or nothing when the page has one file input. The result gives each file's exact size and says when a file is outside the input's `accept` list. A disabled file input fails the step, as it would for a person, although the browser itself would take the files. Uploads are recorded in flows, replayed with the same bytes and exported to Playwright specs as code. File contents never appear in results, evidence or saved flows. The step costs about 40 more tokens of tool definitions (about 1,920 in total).

- **Facts for the agent, so it needs fewer calls.** Each is one short line, only when there is something to say. On the normal path none adds a wait; measured against 1.0.1, a click costs about 3 ms more.
  - **Snapshot field rules:** `type:`, `maxlength:`, `minlength:`, `min:`, `max:`, `step:` and `pattern:` at the end of a field's line. Once validation applies to the person, the browser's own message: `invalid:"Please include an '@' …"`.
  - **What each action did,** on a `↳` line under its step in `act`:
    - the first-party calls it made, failed ones first, with status and time;
    - a navigation or a new tab;
    - messages that came and went before the next action;
    - native dialogs, downloads and file pickers, under the step during which they happened;
    - `nothing sent: the browser blocked the form` with the invalid fields;
    - `no effect within N ms` for a dead click;
    - `field holds "…"` when a field keeps something other than what was typed.
  - **The server's reason** for a failed call, only when payload capture is on for it.
  - **Why a step failed:** the closest names with refs when a target matched nothing, the element covering a button, and the empty required fields that keep a submit disabled.
  - **Page facts on `open`:** forms and fields, a visible captcha, or a bot check page instead of the site.
- **In the official MCP Registry.** Each release now also publishes FastQA to the [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.VnKk8/fastqa-mcp`, so directories and clients that read the registry can find it. The package gains an `mcpName` field; `server.json` in the repository describes the server, and the Release workflow keeps its version in step.
- **New QA rules:** `SILENT-FAILURE` (a submission failed and the page showed nothing until the batch ended), `DUPLICATE-SUBMIT` (one action sent the same submission twice), `DEAD-CLICK` (a button or link changed nothing), `BROKEN-IMAGE` (a first-party image arrived but could not be shown). They run in replays too. They err on the side of silence; when one is suspected, the page gets one more second before it is judged. In strict mode, `SILENT-FAILURE` and `DUPLICATE-SUBMIT` (medium) fail a run when `failOnSeverity` is `medium` or lower.

### Changed

- **The 0.3.2 output format gains two additive things:** lines that start with `↳`, and tokens at the end of snapshot lines (the field rules and `invalid:"…"`). `[invalid]` keeps its 0.3 meaning. Everything else is unchanged byte for byte (checked by `bench/compat.mjs`). Clients that parse results line by line should skip `↳` lines.
- **Native dialogs, downloads and file pickers are recorded.** fastqa now listens for them and handles dialogs exactly as Playwright did on its own before: `alert`, `confirm` and `prompt` are dismissed, `beforeunload` is accepted. Behaviour is the same; the agent is told. Listening for file pickers also keeps a headed browser from opening the native picker, which would block the run.
- **The README opens with a 20-second animation** of real FastQA output (one call, a bug found and explained, facts, replay), and explains in plain words how FastQA differs from Playwright, its command line and Playwright MCP. The animation's source and generator are in `docs/media/`.
- **Setup examples use `fastqa-mcp@latest`,** so npx looks for a new release each time instead of reusing an older downloaded copy. Pin a version (`fastqa-mcp@1.0.2`) to stay on one.
- **The snapshot shows file inputs as `file`**, not `textbox`, with the chosen file names, the accepted types, and `[hidden]` for hidden inputs, which are now listed too (at most 5 per frame; the rest are counted in one line). `fill` on a file input fails with a message that points to `upload` instead of Playwright's "Input of type file cannot be filled".

### Fixed

- **The OpenCode example in the README repeated `"FASTQA_COOKIES"`,** a duplicate key that editors and schema checks flag. Every JSON example in the README and the reference is now checked by `npm test` (it must parse and have no duplicate keys).

## 1.0.1 (2026-11-27)

### Added

- **Cookie banners.** `open` takes `cookies: "accept" | "reject" | "keep"`, `act` has a `cookies` step, and `FASTQA_COOKIES=accept|reject` makes every `open` answer the banner. FastQA finds the button by the ids of common consent tools, or by the words on it in nine languages, inside iframes and open shadow DOM too. FastQA waits for a banner only while the page is still loading things (at most 2.5 seconds), so a page without one costs about 0.8 seconds. A page without a banner passes, and `reject` never clicks "Settings" or a button that refuses only by subscribing: it reports the buttons it saw instead. The answer is recorded in flows, replayed, and exported to Playwright specs as code. Off unless asked for: with the option unused, nothing changes except about 46 more tokens of tool definitions (about 1,880 in total).

### Fixed

- **`close` no longer hangs on Windows.** Closing waited until the browser's temporary profile folder was deleted. On Windows that takes as long as another program (antivirus, indexer) holds a file in the folder, so the call could outlast the client's time limit although the browser had already closed. `close` now answers once the browser has exited and lets the cleanup finish in the background. If the browser has not exited after 10 seconds, the answer says so instead of waiting.
- **Parallel replays no longer overwrite each other's report.** Two runs that finished in the same millisecond in one `.fastqa` folder (parallel CI workers) could both write `reports/<time>.html`, so one report was lost. The name is now claimed with an exclusive create, and a run that finds it taken adds its process id.
- **A page that is still arriving no longer breaks the result.** When a site loaded a new document right after a step and only its head had arrived, the snapshot failed with `Cannot read properties of null`. FastQA now waits for the document.

## 1.0.0 (2026-11-27)

First stable release. It adds continuous QA: FastQA observes the browser while steps run and reports what it noticed, without being asked. Everything from 0.3 keeps working; read "Compatibility and migration" below before upgrading a pipeline.

From this version on, the public interface is the eight tools and their parameters, the flow file format, the CLI commands and exit codes, and `.fastqa/config.json`. A breaking change to any of them needs a new major version. How this release was verified was recorded in `docs/evolution-progress.md` (removed in 1.0.8; it is in the history of the repository).

### Added

- **Continuous QA.** `open`, `act` and `flow run` results end with a `QA:` line. FastQA reports candidate findings it observed by itself: failed first-party requests (`NET-5XX`, `NET-4XX`, `NET-FAIL`), uncaught exceptions (`JS-EXCEPTION`) and console errors (`CONSOLE-ERROR`). A finding is a lead to verify, not a confirmed defect, and it never changes a step result in the default mode.
- **Action and request correlation.** Every request is tied to the action that started it, with a stated confidence (`direct`, `inferred`, `ambiguous`, `unattributed`). A response that arrives during a later step, or after the batch returned, still belongs to the action that started the request; late findings appear in the next result.
- **Evidence views.** `evidence` gained read-only views: `summary`, `findings`, `network`, `timeline`, `discovery` and `config`, with filters and paging. `evidence {finding, report:true}` writes a candidate bug draft; `evidence {report:true}` writes the session bundle.
- **Modes.** `observe` (default), `strict`, `discovery`, `debug` and `off`, set by `quality.mode`, `FASTQA_QUALITY`, `--mode=` or `mode` on `flow run`. Strict fails a run on findings at or above `quality.failOnSeverity`, with a bounded wait for pending requests at the end of a replay.
- **Configuration file** `.fastqa/config.json`, strictly validated: expected responses (scoped, with a reason), suppressions for known issues, business rules for HTTP 200 responses that carry an error, performance limits, state rules, OpenAPI contracts, capture, privacy, strict locators, discovery, artifacts and browser options. `fastqa-mcp config` validates it and prints the effective configuration.
- **Optional checks**, all off until configured: `BUSINESS-ERROR`, `CONTRACT-STATUS` / `CONTRACT-MEDIA` / `CONTRACT-SCHEMA` (local OpenAPI 3.0 and 3.1 JSON), `PERF-SLOW`, `PERF-CALLS`, `PERF-BASELINE`, `STATE-INVARIANT`.
- **Opt-in payload capture.** JSON responses of allowlisted first-party endpoints only, sanitized before they are kept, bounded in size and number. A rule that needs a payload it could not read is reported as "not evaluated".
- **Session bundles** in `.fastqa/sessions/<runId>/` (`summary.json`, `actions.jsonl`, `observations.jsonl`, `findings.json`, `evidence/<id>/finding.md`), opt-in through `artifacts.enabled`, `--bundle` or `evidence {report:true}`, with retention limits.
- **Observed discovery.** With `quality.mode: "discovery"`, a bounded graph of the routes and endpoints that were actually seen, and `fastqa-mcp discovery` to merge saved exports.
- **Strict locators.** `strict: true` on `act`, or `locator.strict`, fails a step whose target matches several elements and lists refs to choose from. Stale refs are rejected in strict mode.
- **CLI.** `run` gained `--mode=`, `--bundle`, `--baseline=record|check` and `--repeat=`. New commands: `config`, `discovery`, `--help`.
- **Environment variables:** `FASTQA_QUALITY`, `FASTQA_CAPTURE=off`, `FASTQA_IGNORE_HTTPS_ERRORS`, `FASTQA_STRUCTURED`.

### Changed

- **Exported Playwright specs enforce QA assertions.** `expect_request`, `expect_no_errors` and `expect_accessible` are executable code; they were comments. Flows saved by 0.3 export this way too. A step that cannot be exported faithfully is listed in the result and in `<name>.parity.json`.
- **Reports** show steps and assertions separately from QA findings. JUnit keeps its structure; findings go to `<system-out>`, and a strict policy failure is a failure of type `fastqa.policy`.
- **Privacy.** Network URLs in every output lose credentials, fragments and query values (`?token=•••&page=…`). Known secret values are replaced wherever they appear, including page text. Screenshots mask password fields.
- **One step executor** for MCP and CLI replay, and browser listeners bound once per context, so the first requests of popups are observed and nothing is registered twice.
- Tool calls to one server are queued instead of running concurrently against the same page, and they run in the order they arrive. A call that is cancelled while it waits never runs.
- Report and flow files are written atomically; parallel runs into one directory no longer overwrite each other.
- `npm run demo` works on Windows.

### Compatibility and migration

- The eight tools, their 0.3 parameters, flow files, CLI exit codes and report file names are unchanged. `bench/compat.mjs` replays the 0.3.2 call script and requires identical output apart from the `QA:` lines.
- **New output line.** Results now end with `QA: …`. Set `FASTQA_QUALITY=off` to get the exact 0.3 output.
- **Query values are hidden** in network URLs shown by `evidence`, assertion messages and reports. Allow specific parameters with `privacy.keepQueryParams`. `expect_request` still matches against the full URL.
- **TLS.** Without a config file nothing changes (invalid certificates are accepted, now with a warning on stderr when an HTTPS site is opened). As soon as `.fastqa/config.json` exists, invalid certificates are rejected unless `browser.ignoreHTTPSErrors` is `true`.
- **JUnit failure text** lists the screenshot with a path relative to `.fastqa/`.
- **Old reports and failure screenshots are pruned.** Only the newest 200 report pairs in `reports/` and the newest 200 failure screenshots in `artifacts/` are kept (`artifacts.maxReports`, `artifacts.maxScreenshots`). 0.3 kept them forever.
- **`run` rejects unknown options** with exit code 2. 0.3 ignored them.
- `open` now resolves `{{placeholders}}` in its URL, like `act` does.
- When a popup closes, the page that is still open becomes the active page again. In 0.3 the session stayed on the closed page until the next `open`.
- New dependency declared: `ajv` (already installed through the MCP SDK).

## 0.3.2 (2026-11-26)

First release published by the automated release workflow.

- The server reads its version from `package.json`, so a release only changes one file.
- CI runs the test suite on Node 20, 22 and 24 for every push and pull request, and checks that the committed `dist/` matches the source.
- Releases run from GitHub Actions (manually, or when a labelled pull request is merged) and publish to npm with trusted publishing and a provenance attestation.

## 0.3.1 (2026-11-26)

- README rewritten: FastQA is described as an MCP server with a QA mindset that lets an LLM drive and test web UIs, and it highlights network call and status code recording.
- Setup uses `npx -y fastqa-mcp`, with snippets for Claude Code, OpenCode and other MCP clients. Building from source is optional.
- Examples use a neutral online-shop checkout, and the bundled demo app is now a small shop.
- Added npm badges, an Install section, the MIT `LICENSE` and repository links in `package.json`.
- The test scripts run on Windows and in folders whose path contains spaces.

## 0.3.0 (2026-11-26)

- First public release on npm.
