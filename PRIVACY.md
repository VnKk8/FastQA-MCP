# Privacy

FastQA (the `fastqa-mcp` npm package, its MCP server, its command line and the Claude plugin in `plugin/`) is open-source software that runs on your own computer. It has no server of its own, no account and no telemetry.

## What it sends

Nothing, to the author or to any other service. The FastQA server makes no network requests of its own. The browser it starts visits only the pages your agent or your flows open, and those sites see an ordinary browser visit.

Two downloads happen outside FastQA, when you choose them: `npx` fetches the package from the npm registry, and `npx playwright install chromium` fetches Playwright's Chromium if you have no Chrome or Edge.

## What it stores

Everything stays on your computer, in the `.fastqa` folder of your project (or the folder in `FASTQA_DIR`):

- saved flows, datasets and the files you put there for upload steps;
- run reports, a screenshot when a replay fails, and exported Playwright specs;
- session bundles and bug drafts, only when you ask for them or turn them on.

Network requests are recorded as metadata (method, sanitized URL, status, timing), not bodies or headers. Reading JSON response bodies is off unless you turn it on for listed origins. Secrets FastQA recognises (values of secret `FASTQA_VAR_*` variables, passwords typed through a placeholder, tokens, secret-looking fields and parameters) are masked in its results, reports, flow files and specs. It cannot hide a secret it has no way to recognise in ordinary page text, and a screenshot shows the page as it was. The [reference](docs/REFERENCE.md#privacy-and-capture) has the details.

Keep `.fastqa/` out of version control, or at least its `sessions/`, `reports/` and `artifacts/` folders. You can delete it at any time.

## Your agent

The results FastQA returns go to the AI client you use (for example Claude Code), and that client's own terms and privacy policy cover what happens to them there.

## Contact

Questions: [GitHub issues](https://github.com/VnKk8/FastQA-MCP/issues). A secret that was not masked, or any other security problem: report it privately, as [SECURITY.md](SECURITY.md) says, not in an issue.
