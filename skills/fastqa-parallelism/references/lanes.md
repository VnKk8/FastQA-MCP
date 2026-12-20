# Lanes

Call shapes for FastQA 1.4. The live tool schema wins if it differs.

```json open
{"url": "http://localhost:3000/orders", "lane": "orders-readonly", "fresh": true}
```

```json act
{"lane": "orders-readonly", "steps": [{"do": "expect_visible", "target": "#orders"}]}
```

```json close
{"lane": "orders-readonly"}
```

- Only `open` creates a lane; every later call of that investigation passes the same `lane`. Names: 1–40 letters, digits, `-` or `_`, starting with a letter or digit. Calls without `lane` use the default session.
- A lane owns its browser context, refs, findings, recording and redaction state. It shares the browser process, configuration and workspace, and it never isolates the backend: give each lane its own account and records.
- One server holds 8 browser sessions; a ninth `open` is refused, never queued. A replay counts in that budget but is never refused: with all 8 in use it runs in one more and says so.
- Calls of one lane run in arrival order; different lanes overlap only if the host sends calls concurrently. Otherwise one server process per agent gives real parallelism.
- Lanes are refused over `FASTQA_CDP_URL`: an attached browser has one shared context.
- Lanes keep cooperating agents apart; they are not a security boundary.
- A result names its lane and session (`· lane orders-readonly (S-…)`). Finding ids such as `F-001` repeat across lanes, so qualify them with the session id when merging.

A subagent's report can be short: mission, lane, session id, verified assertions, candidate findings, expected failures, what it did not test. Leave out what is unknown.
