# FastQA for Claude

FastQA gives Claude a QA mindset, not just browser control. Claude opens your web app, runs whole browser tests in one call and gets back what each step did and what the page says. FastQA also reports the failures a passing page hides: a save that the server answered with an error, a double submit, a click that does nothing, a message that says the opposite of what happened. Each comes as a finding with its evidence and a safe next check. A verified journey can be saved, replayed in CI without a model, or exported as a Playwright test.

## Where it works

- **Claude Code** (the terminal, the IDE extensions and the desktop app's Code tab): yes.
- **Cowork** in the desktop app: when the session runs on your computer.
- **Chat** on claude.ai, in the desktop app or on a phone: no. The browser runs on your computer, so FastQA's tools are not there.

## Install

In Claude Code:

```text
/plugin install fastqa --marketplace VnKk8/FastQA-MCP
```

You need Node.js 20 or newer. FastQA fetches Playwright's Chromium on the first start if it is missing; until then it uses your installed Chrome or Edge.

## Try it

```text
/fastqa:qa the sign-up form on http://localhost:3000: required fields, a duplicate email, the success message
```

Or ask Claude in your own words to test a page. Test only sites you own or are allowed to test, with test accounts and made-up data.

## What the plugin runs, fetches, stores and sends

- **Runs:** `npx -y fastqa-mcp@<version>`, the FastQA MCP server from npm at the exact version this plugin release names (see `.mcp.json`). It runs on your computer while Claude Code runs.
- **Fetches:** npx downloads that package from the npm registry the first time. FastQA then fetches Playwright's Chromium once per browser version when it is missing, from Playwright's servers; `FASTQA_BROWSER_INSTALL=off` turns that off. When it is not there, FastQA starts your installed Chrome or Edge.
- **Opens:** only the pages Claude asks it to open. Those sites see an ordinary browser visit.
- **Stores:** on your computer, in a `.fastqa` folder in your project: saved flows, run reports, bug drafts and a screenshot when a replay fails. Secrets it recognises (passwords typed through a placeholder, tokens, secret-looking fields) are masked in its results and files; a screenshot shows the page as it was. Keep `.fastqa/` out of version control.
- **Sends:** nothing to the author or to any other service. No telemetry, no account.

## More

The [README](https://github.com/VnKk8/FastQA-MCP#readme) has the full guide: settings (a visible browser, cookie banners, a mobile device), parallel lanes and replay in CI. Every step and result is in the [reference](https://github.com/VnKk8/FastQA-MCP/blob/main/docs/REFERENCE.md). Questions and bugs: [issues](https://github.com/VnKk8/FastQA-MCP/issues). MIT license.
