# Security

## Report a vulnerability

Report it privately on GitHub: [Report a vulnerability](https://github.com/VnKk8/FastQA-MCP/security/advisories/new) (the repository's Security tab). Please do not report it in a public issue: an issue is visible to everyone before a fix is released.

Include the FastQA version, the client you ran it in (Claude Code, Cursor, …), the steps, flow or page that shows the problem, and what you expected instead. A minimal HTML page that shows it is the fastest way to a fix.

The report stays private until a fixed version is on npm. Then the advisory is published, with credit to you if you want it.

## Supported versions

Fixes go into a new release of `fastqa-mcp` on npm; older versions do not get them. The Claude plugin starts one exact published version, so it gets the fix when the plugin is updated to that release.

## Defaults to know

- **Invalid HTTPS certificates are accepted when there is no config file.** This is the behaviour of 0.3, kept so that a setup with a self-signed test server keeps working; FastQA says so on stderr the first time it opens an `https:` page that way. With a `.fastqa/config.json` they are refused, unless it sets `browser.ignoreHTTPSErrors` to `true`. `FASTQA_IGNORE_HTTPS_ERRORS` (`true` or `false`) decides in both cases. For anything but your own test server, add a config file or set `FASTQA_IGNORE_HTTPS_ERRORS=false`.
- **The run view (MCP Apps, 1.2.0) is one page with no network.** Hosts that show MCP Apps render it next to an `act` call. Its resource declares an empty CSP (no requests, no nested frames) and no permissions; it sets page text as text; its only way out is the host, which proxies the calls it makes to this server: `evidence {view: "run"}`, `act {run: {op: "resume" | "cancel"}}`, `act {recheck}` (a check that only reads the page, on its own page), `evidence {mark}` and `evidence {view: "review", report: true}`, the same calls the agent can make. A person who clicks in it acts as the agent would; FastQA keeps the marks and the agent reads them in its next result. The failure screenshot it shows comes in the result's `_meta`, which the model does not read; the reports it drafts are written into `.fastqa/reports/` through the session's redactor.
- **A question for the person never asks for a secret (1.2.0).** `qa.ask` and the `ask` step refuse a question that asks for a password, a key, a token or a card number. A call sent again with an answer carries a request state FastQA issued with a one-time code; a state that matches nothing waiting is refused and nothing runs.
- **Roots only move `.fastqa/` (1.2.0).** A server started outside any project asks the client for its roots once and keeps its files in the first one that is a local folder. Nothing else is read from or written to the roots; `FASTQA_DIR` or `FASTQA_ROOTS=off` keep the files where you put them.
- **On Bun, a project's `.env` files do not configure FastQA.** Bun loads them by itself; FastQA removes every variable the process was not started with, as the operating system holds them (1.2.1), and says which on stderr, by name, so the settings are those the MCP client gives, as on Node. `BUN_OPTIONS=--no-env-file` in the client's `env` stops Bun from reading them at all.
- **A field whose kind cannot be read is treated as a secret (1.2.1).** When FastQA cannot tell in time whether a field read or typed into is a password or hidden field, it handles it as one: the value is not shown and a typed placeholder value is redacted.
- **A point of a screenshot is checked before any input, and never gets around a refusal (1.4.0).** An `act` step aimed by a point of `screenshot {visual: true}` is sent with the browser's own mouse in the same page, lane and session, through the same observed pipeline as a click by name; there is no second browser, no desktop-wide input and no way to run code in the page. It is refused before input when its frame is another lane's, another page's, used, older than five minutes or older than any action, scroll or navigation; when the point lies outside the image, on a covered field (a password field, `privacy.maskSelectors`), inside an iframe or on a disabled control. `browser.allowedOrigins` and the QA policy (strict mode) apply to what the action causes as to any click. The guards of a name (a label that matches several controls, a destructive label in several rows) have nothing to decide for a point: the agent chose the place by sight, and the result names the control that lay there, which is not proof that it was the intended record. What the agent says it aims at (`intent`) is text: redacted like any result, never executed, never written into a flow or a spec. An action aimed by a point is not recorded for replay, and a flow file that holds one is not run or exported.
- **A headed window gets one element between calls (1.4.0).** With `FASTQA_HEADED` and visual targeting in use, FastQA shows a glow, a label and a cursor to the person who watches. They are one element under `<html>` (`<fastqa-visual>`), added when a call has ended and removed before the next one begins: FastQA never reads, acts on or captures a page that holds it. It runs no code of the page and gives the page no object, global or event; it takes no pointer event and no focus. A script of the application that watches the children of `<html>` can see the element come and go. A headless browser (the default) and a browser FastQA attached to never get it.
- **The image of a frame is a screenshot (1.4.0).** It is covered where a screenshot is, in the page's iframes too, and kept under `artifacts.screenshots` like one. It shows the page as it was: do not ask for frames of pages whose content must not reach the model's provider.
- **A run control acts only on its own run (1.2.1).** The run view names the session of its run with every control; one that reaches another FastQA process, or a lane opened again, runs nothing.
- **`browser.allowedOrigins` limits where the page may go, not what it may load.** `open`, `goto` and a navigation of the page or a popup to another origin are refused. The requests a page makes itself (scripts, images, calls to other origins) are not blocked: it is not a network sandbox.
- **A script (`act {script}`, 1.1.0) is the agent's code, and it runs in the browser, never in Node or Bun.** It runs in a page of a browser context of its own, at about:blank, where every request and every download is refused and WebRTC, workers, EventSource and `sendBeacon` are removed, so it has no network, no files and no process. Its `page.goto` takes http and https addresses only. Its only way to the page under test is a set of operations FastQA carries out for it (go to a page, act on a locator, read a text, check a state), each as an ordinary step with the same limits: allowed origins, strict targets for actions, redaction, and no value of a password or hidden field read back: such a field is compared only for equality with one `{{variable}}`, a selector on the value attribute is refused, and every message that reaches the script is redacted. `evaluate` and `page.request` are not offered. Operations come only from the sandbox's own page, and their number, size and the operations waiting at once are bounded; a segment of a run lasts 40 seconds, and a paused run expires after 10 minutes. A `/regex/` of a script is at most 500 characters: a pattern that backtracks badly can still hold the lane for the time of its check, as in a step. Its actions can still change data on the site under test, like any `act`.

## What counts

- A page FastQA opens that makes it read or write files outside `.fastqa/` and the paths you gave it.
- A secret FastQA recognises (a filled password field, a `token=` value, an `Authorization` header, a placeholder marked secret) that appears unmasked in a result, a flow, a report or a bug draft. What is masked, and what is not, is listed in [PRIVACY.md](PRIVACY.md).
- A page reached on an origin that `browser.allowedOrigins` refuses.
- A script (`act {script}`) that reads or writes a file, reaches the network, starts a process, runs code in the page under test, or reads back the value of a password or hidden field.
- FastQA itself sending data anywhere. It sends nothing ([PRIVACY.md](PRIVACY.md)).
- The npm package or the plugin starting anything other than the published `fastqa-mcp` server.

## What does not

- Bugs in the sites you test: report them to the site's owner.
- Lanes reaching each other's sessions: lanes keep cooperating agents of one client apart and are [not a security boundary](docs/REFERENCE.md). Run separate servers for agents that must not reach each other.
- What a screenshot or a visual frame shows: it shows the page as it was, except filled password fields and the elements in `privacy.maskSelectors`.
- Bugs in Playwright, Chromium or Node.js: report them to those projects.

## Questions and decisions

An `ask` step collects information. After a negative reply or a declined form, the rest of that batch can run. Branch explicitly on an exact positive `qa.ask` answer in a script before any dependent action. Cancellation stops future work and cannot undo completed operations. A client can relay an answer in chat. Treat the host and agent as part of the trust boundary and enforce sensitive authorization in the application. Review recorded actions before replay or export because human branches are omitted.

Form continuations belong to one process and the pending question. Keep the same server connection while a question is open. Do not copy opaque request state or private answers into diagnostics. Internal script contexts are fresh and headless, including during CDP attachment. Use a trusted local browser executable.
