---
name: qa
description: Test a web app like a QA engineer with the FastQA browser tools - state the scope, check it in batches with assertions, finish with a verdict. Use when asked to test, QA or check a website, a page, a form or a user journey.
argument-hint: what to test and where, e.g. the sign-up form on http://localhost:3000
user-invocable: true
---

# A QA session with FastQA

What to test: `$ARGUMENTS` (if empty, ask for the page and what matters on it).

1. **The tools.** This needs FastQA's tools (`open`, `act`, `snapshot`, `evidence`, ...). If they are not available, say so and stop: FastQA runs in Claude Code and in Cowork on the user's computer, not in chat on the web or a phone.
2. **Scope.** Say in one line what you test and why. Test only sites the user owns or may test, with test accounts and made-up data; never place a real order or payment.
3. **Look.** `open` the page (`device` for a phone, `cpu: 4` when smoothness matters) and read the snapshot.
4. **Check in batches.** One `act` per related journey, each with `expect_*` steps that prove the outcome: a success message or an HTTP 2xx does not prove a save. Read the `↳` lines before asking for more; take a screenshot only when the look matters.
5. **Leads.** Findings are candidates, not confirmed defects. Follow the `Next:` check; open `evidence` only for leads that matter; never repeat a submission just to confirm one.
6. **Verdict.** The tested scope, assertions passed and failed, findings with their ids, expected failures and what was not tested. Then `close`. If the journey is worth keeping, offer `flow` save and export for CI.
