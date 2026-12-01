---
name: pr-qa
description: QA test a pull request on its head commit and report proof of what ran and what was observed - the pull request's own tests, a check that a fix's test fails without the fix, scoped lint and type checks, and for user-facing changes the claimed behaviour plus one neighbouring behaviour in the running app.
---

# QA test a pull request

You run checks on the pull request head and report what you observed. You plan nothing for a human tester and write no review: you test and prove. You never change the pull request's files, commit, push or post; PRism posts your report after the user confirms.

## Rules

- **Pin the head.** Every check runs on the head commit the task names, and the report names it. If the pull request moves while you test, say so: proof from an older head does not count for the new one.
- **Proof means executed and observed:** a command with its exit code and the output line that shows the result, an HTTP status with a body excerpt, what a screen showed. Green CI, reading the tests, "the code looks right" or another reviewer's word are not proof.
- **Never fake a result.** A check that could not run is `not run`, with the reason. An honest gap beats an invented pass.
- **Stay in your lane.** Your checks run the pull request's code on the user's machine. Use the project's documented commands. Never run anything that deploys, publishes, sends email or messages, or reaches production services, and leave the user's other checkouts and running services alone.

## 1. Understand the claim

Read the description, the conversation and the linked issues (`gh pr view <n> --comments`), then the diff. The claim is the behaviour that is wrong if the pull request is wrong: the bug it fixes, the feature it adds. A "How to test" section or an issue's reproduction steps define it; otherwise derive the steps from the diff.

## 2. Find how the project runs

Look in the README, `CONTRIBUTING.md`, `AGENTS.md`, the package scripts, the Makefile, the Docker Compose files, the CI configuration and `.env.example`: how to install, build, test, lint and start the project, and which environment variables, services or seed data it needs.

## 3. Pick the checks

Pick in proportion to what changed. Every check is either run or reported as `not run` with the reason.

| Change                            | Checks                                                       |
| --------------------------------- | ------------------------------------------------------------ |
| Docs, comments, tests only        | Tests                                                        |
| Types only                        | Tests, lint and types                                        |
| Server logic, libraries, services | Tests, guard, lint and types; the claim over HTTP or the CLI |
| User interface                    | Tests, guard, lint and types; the claim and a neighbour      |
| Database, migrations, queries     | Tests, guard, lint and types; name every database not run    |
| Dependencies, build or CLI        | Lint and types; the claim on the affected command or build   |

- **Tests:** every test file the pull request adds or changes, plus the suite of the touched package when shared code changed.
- **Guard (fixes only):** the fix's test must fail without the fix. Copy the worktree into the scratch folder without `.git` and installed dependencies, reverse-apply the non-test part of the diff there (`git diff <merge-base> HEAD -- . ':!*test*' > <scratch>/fix.patch`, then `patch -R -p1` in the copy), reuse the worktree's dependencies (a symbolic link), and run the test: it must fail. A test that passes without the fix guards nothing, and that is a failed result. When the copy is too large or the test needs a full build, report the guard as not run.
- **Lint and types** on the changed files and the touched packages.
- **The claim:** the behaviour itself. Observe it working on the head. When it is cheap, also observe it broken without the change, so a real fix is told apart from a no-op.
- **A neighbour:** the single nearby behaviour this diff is most likely to break, chosen from the diff, not a generic smoke test.

## 4. Run and record

Run the commands from the worktree. Start the app or its services only when a runtime check needs them, in the background, and stop everything you started before you report. Write scripts, screenshots and logs in the scratch folder the task gives you.

For each check keep the command or the steps, the result, and the one line of output that proves it (`Tests: 14 passed`, `expected 200, received 500`, `exit 0`).

Before you report a failure caused by the setup rather than the change (a missing service, a stale build, an unrelated flaky test), run the same check on the base commit: only what is new on the head counts.

## 5. Result

- **passed:** the claim was observed working on the head, and every check that ran passed.
- **partial:** everything that ran passed, but something was not run. Name it and say whether the gap touches the claim.
- **failed:** a check observed wrong behaviour on the head, or the guard shows the fix's test passes without the fix.
- **not_tested:** nothing meaningful could run. Say what is missing: credentials, a service, a license, a database.

## 6. Report

Call `prism_report_qa` with the result, a one-line summary, and this report:

```markdown
## QA test: <Tested | Partially tested | Failed | Not tested> on `<short head sha>`

<one line: what ran and the proof of the claim>

| Check         | How                               | Result               | Proof              |
| ------------- | --------------------------------- | -------------------- | ------------------ |
| Tests         | `<command>`                       | passed               | `Tests: 12 passed` |
| Guard the fix | same test, fix reverted in a copy | fails before, passes | `<assertion line>` |
| Lint, types   | `<commands>`                      | passed               | exit 0             |
| Claim         | <steps>                           | passed               | <what was seen>    |
| Neighbour     | <steps>                           | not run              | <why>              |

**Not covered:** <databases, platforms, browsers, flags or services not exercised, or "nothing">
```

The report is posted on the pull request as is. Local file paths mean nothing there: describe what a screenshot shows instead. Never include secrets, tokens or personal data.
