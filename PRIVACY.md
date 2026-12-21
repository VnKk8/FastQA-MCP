# Privacy

FastQA (the `fastqa-mcp` npm package, its MCP server, its command line and the Claude plugin in `plugin/`) is open-source software that runs on your own computer. It has no server of its own, no account and no telemetry.

## What it sends

Nothing, to the author or to any other service. The one thing FastQA fetches by itself is Playwright's Chromium, when it is missing (below). The browser it starts visits only the pages your agent or your flows open, and those sites see an ordinary browser visit.

A browser can also make requests of its own, and which browser runs decides that:

- **Playwright's headless shell** runs every session without a touch device. It makes none.
- **Playwright's full Chromium** runs sessions with a touch device (`device: "iPhone 13"`) since 1.0.11, because touch swipes end properly only there. It has services that call Google when it starts (push messaging, the account list, a search check). FastQA points them at an address on your own computer where nothing listens, so they send nothing. Two things are left, and a test (`bench/engine.mjs`) reads the browser's own network log to check that there is nothing else: one request for the current time (`clients2.google.com/time`), which carries nothing about you or the pages, and, only when your computer's DNS server is a public one that offers DNS over HTTPS (such as 8.8.8.8 or 1.1.1.1), DNS lookups sent to that same server over HTTPS.
- **Your installed Chrome or Edge** runs when Playwright's Chromium could not be downloaded or did not start (the result of `open` then says so), or when you set `FASTQA_CHROME` or `FASTQA_CDP_URL`. It does what that browser does on its own; FastQA does not change it.

Two downloads happen besides your tests. `npx` (or `bunx`) fetches the package from the npm registry. And since 1.0.12 FastQA itself fetches Playwright's Chromium when it is missing on your computer or older than this version runs: it starts Playwright's own installer, which downloads the browser from Playwright's servers (`cdn.playwright.dev`, with `playwright.download.prss.microsoft.com` as the fallback) into the folder all Playwright installs share. It is a file download: it carries nothing about you, your project or the pages you test, and it honours your proxy settings as Playwright does. It happens once per browser version, not on every start. On Bun the installer is run by the Node on your PATH when there is one (Playwright's download does not run on Bun here); it is the same download. `FASTQA_BROWSER_INSTALL=off` turns it off, and it is not made when you set `FASTQA_CHROME` or `FASTQA_CDP_URL`.

## What it stores

Everything stays on your computer, in the `.fastqa` folder of your project (or the folder in `FASTQA_DIR`):

- saved flows, datasets and the files you put there for upload steps;
- run reports, a screenshot when a replay fails, and exported Playwright specs;
- session bundles and bug drafts, only when you ask for them or turn them on;
- bug reports (`.fastqa/reports/`, 1.2.0), only when you or the agent ask for them, written through the same masking as the results.

Network requests are recorded as metadata (method, sanitized URL, status, timing), not bodies or headers. Reading JSON response bodies is off unless you turn it on for listed origins. Secrets FastQA recognises (values of secret `FASTQA_VAR_*` variables, passwords typed through a placeholder, tokens, secret-looking fields and parameters) are masked in its results, reports, flow files and specs. A secret of 4 or 5 characters is masked only when it has a digit or a sign in it, and only where it stands alone; a shorter one, or a short plain word, is not. It cannot hide a secret it has no way to recognise in ordinary page text, and a screenshot shows the page as it was. A script run's journal (`evidence {view: "run"}`, 1.2.0) is kept in memory only, at most 400 events, redacted like the results; it ends with the server. The [reference](docs/REFERENCE.md#privacy-and-capture) has the details.

On Bun, the variables Bun loads by itself from your project's `.env` files are not used by FastQA (it says which on stderr, by name, never their values; since 1.2.1 it tells them apart by the variables the operating system started the process with): FastQA reads only what your MCP client gives it, on Bun as on Node.

An answer you give when the agent asks you something (1.2.0) goes back into the call, and the agent reads it like any result. So does how you mark what failed (bug, expected, a question with your note): it is kept with the session's evidence, in memory and in `.fastqa/review/<session>.json` (for a client that shows MCP Apps only) (redacted, so that a panel served by another server process can read and mark it). In a client that shows MCP Apps, the screenshot taken when a step fails is also sent to that client for its panel (it already is saved in `.fastqa/artifacts/`); it goes in the part of the result the model does not read, and FastQA sends it nowhere else. The project folder your client names as its root is used only to decide where `.fastqa/` goes.

A visual frame (`screenshot {visual: true}`, 1.4.0) is a screenshot: the image goes to your agent in the result, covered where screenshots are covered, and is kept in `.fastqa/artifacts/` under the same setting and limit. FastQA sends it nowhere else and runs no vision model of its own. Until the frame ends, the image is also held in memory, and FastQA notes where the elements of the page lie and which of them change (never a text), so that a point is not acted on where the page went on (1.4.1); since 1.4.2 also a fingerprint of the state of form controls (whether a box is ticked, which options are chosen, a hash of a field's value; nothing of a password field), kept inside the page's browser and never read out. All of it is dropped with the frame, which ends by itself after five minutes. Of an action aimed by a point it keeps the frame's id, the pixel, what kind of element lay there (a canvas, a button and its visible name; never a field's value) and its timings; the words the agent gave as its aim are redacted like any result. A window that shows raw data (JSON, plain text) is quoted in the result by its first 300 characters, through the same masking as page text.

Keep `.fastqa/` out of version control, or at least its `sessions/`, `reports/` and `artifacts/` folders. You can delete it at any time.

## Your agent

The results FastQA returns go to the AI client you use (for example Claude Code), and that client's own terms and privacy policy cover what happens to them there.

## Contact

Questions: [GitHub issues](https://github.com/VnKk8/FastQA-MCP/issues). A secret that was not masked, or any other security problem: report it privately, as [SECURITY.md](SECURITY.md) says, not in an issue.

## Human input and review storage

The host receives form prompts and choices. Accepted answers may appear in tool results, scripts, evidence or chat. Review notes may also enter the local review file, reports and the host's model context. Never include a secret in any of these fields. Bounds and pattern checks catch some mistakes and cannot identify every private value. Put secrets in `FASTQA_VAR_` variables and use placeholders.

One-time form state is held in the running process for up to ten minutes. The shared check snapshot omits the raw comparison key and strips query and fragment from the check address. Page text, paths, expected values, screenshots and application data can still identify people. Protect the whole project evidence folder. A mark described as session-only cannot be relied on by another process.
