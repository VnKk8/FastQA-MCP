# Security

## Report a vulnerability

Report it privately on GitHub: [Report a vulnerability](https://github.com/VnKk8/FastQA-MCP/security/advisories/new) (the repository's Security tab). Please do not report it in a public issue: an issue is visible to everyone before a fix is released.

Include the FastQA version, the client you ran it in (Claude Code, Cursor, …), the steps, flow or page that shows the problem, and what you expected instead. A minimal HTML page that shows it is the fastest way to a fix.

The report stays private until a fixed version is on npm. Then the advisory is published, with credit to you if you want it.

## Supported versions

Fixes go into a new release of `fastqa-mcp` on npm; older versions do not get them. The Claude plugin starts one exact published version, so it gets the fix when the plugin is updated to that release.

## Defaults to know

- **Invalid HTTPS certificates are accepted when there is no config file.** This is the behaviour of 0.3, kept so that a setup with a self-signed test server keeps working; FastQA says so on stderr the first time it opens an `https:` page that way. With a `.fastqa/config.json` they are refused, unless it sets `browser.ignoreHTTPSErrors` to `true`. `FASTQA_IGNORE_HTTPS_ERRORS` (`true` or `false`) decides in both cases. For anything but your own test server, add a config file or set `FASTQA_IGNORE_HTTPS_ERRORS=false`.
- **`browser.allowedOrigins` limits where the page may go, not what it may load.** `open`, `goto` and a navigation of the page or a popup to another origin are refused. The requests a page makes itself (scripts, images, calls to other origins) are not blocked: it is not a network sandbox.
- **A script (`act {script}`, 1.1.0) is the agent's code, and it runs in the browser, never in Node.** It runs in a page of a browser context of its own, at about:blank, where every request is refused, so it has no network, no files and no process. Its only way to the page under test is a set of operations FastQA carries out for it (go to a page, act on a locator, read a text, check a state), each as an ordinary step with the same limits: allowed origins, strict targets for actions, redaction, and no value of a password or hidden field read back. `evaluate` and `page.request` are not offered. A script is bounded to 55 seconds and 600 operations. Its actions can still change data on the site under test, like any `act`.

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
- What a screenshot shows: it shows the page as it was, except filled password fields and the elements in `privacy.maskSelectors`.
- Bugs in Playwright, Chromium or Node.js: report them to those projects.
