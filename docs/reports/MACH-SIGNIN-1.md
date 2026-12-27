# How each client signs in on a machine you reach over SSH

Date: 2026-12-27. State: **partial. No official page was opened.** The agent that wrote this had no tool for reading
web pages, and the queue's guard blocks network commands. So no line below is marked documented. What is here was
measured from the help texts of the installed clients, or read in this repo. Do not build final help texts on it.

Goal as I read it: say, with sources, what a beginner must do when a client is signed in at the screen but not over SSH.

## How to read the marks

- **documented**: read on an official page, with address and date. There are none yet.
- **measured**: printed on 2026-12-27 by the installed program on Windows 11. It shows that a command or option exists
  in that version, not how it behaves on macOS, on Linux or over SSH. Versions: Claude Code 2.1.358, codex-cli 0.179.0.
- **repo**: written in this repo, with the file. Not checked against an official page.
- **guess**: from the plan's own table, which says it is from memory or a guess.
- **not verified**: no source was opened, and nothing is claimed.

`agy` (Antigravity) is not on the path in the shell used here, so nothing about it was measured.

## The table

| Client, system | Where the login is kept | Use over SSH | Sign-in without a browser on that machine | Status command |
|---|---|---|---|---|
| Claude Code, macOS | Keychain (guess). The help text of `--bare` says it skips "keychain reads", so some keychain is read (measured) | Can fail when the keychain is locked (guess) | `claude setup-token`: "Set up a long-lived authentication token (requires Claude subscription)" (measured). Whether it needs a browser on the same machine: not verified | `claude auth status` (measured) |
| Claude Code, Linux | A file under `~/.claude` (guess) | Not verified | As for macOS | `claude auth status` (measured) |
| Codex, macOS | `auth.json` (repo, `plugin/docs/clients.md:201`). The system keyring by a setting (guess) | Works with the file store (guess) | `codex login --device-auth` exists, with no description in the help text (measured). That it is a device-code login is a guess | `codex login status` (measured) |
| Codex, Linux | As for macOS | Works with the file store (guess) | As for macOS | `codex login status` (measured) |
| Antigravity, macOS | Not verified | Not verified | Not verified | None known in this repo: it is not in the list in `plugin/scripts/orchestrator/lib/routeTable.js` (repo) |
| Antigravity, Linux | Not verified | Not verified | Not verified | As for macOS |

## A variable or key instead of a saved login

| Client | What can be used | How long it lasts |
|---|---|---|
| Claude Code | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` (repo, `routeTable.js:99`). With `--bare` only `ANTHROPIC_API_KEY` or `apiKeyHelper` counts: "OAuth and keychain are never read" (measured) | "long-lived" is all the help text says (measured). The number of days: not verified |
| Codex | `codex login --with-api-key` and `codex login --with-access-token` read the value from stdin. The help text names `OPENAI_API_KEY` and `CODEX_ACCESS_TOKEN` in its examples (measured) | Not verified |
| Antigravity | Not verified | Not verified |

## Full access as root, and running without a terminal

| Client | Refuses full access for root | Runs without a terminal |
|---|---|---|
| Claude Code | Not verified. The help text of `--dangerously-skip-permissions` says nothing about root (measured) | Yes: `-p`, "Print response and exit" (measured) |
| Codex | Not verified. The help text of `--dangerously-bypass-approvals-and-sandbox` says nothing about root (measured) | Yes: `codex exec`, "Run Codex non-interactively" (measured) |
| Antigravity | Not verified | `agy -p` (repo, `plugin/scripts/orchestrator/lib/clients/antigravity/facts.js:102`, checked there with agy 1.6.1 on 2026-12-19) |

A help text that is silent about root does not mean that root is allowed.

## The macOS keychain

What the documentation says about a locked keychain in an SSH session, and whether a process that outlives the session
keeps its access: not verified. The plan's line that `security unlock-keychain` may help for one session is a guess.

## Pages about terms

Their existence and titles were **not checked**. The names in the first four lines are the link texts in
`plugin/docs/headless.md:93-96`, not titles read from the pages. No conclusion is drawn about what any plan allows.

| Address | Name in this repo | Title on the page |
|---|---|---|
| https://www.anthropic.com/legal/consumer-terms | Consumer Terms | not verified |
| https://www.anthropic.com/legal/commercial-terms | Commercial Terms | not verified |
| https://www.anthropic.com/legal/aup | Usage Policy | not verified |
| https://code.claude.com/docs/en/legal-and-compliance | Claude Code legal and compliance | not verified |
| https://code.claude.com/docs/en/authentication | none, the plan has it from memory | not verified |
| https://developers.openai.com/codex/auth | none, the plan has it from memory | not verified |
| https://openai.com/policies/ | none, the plan has it from memory | not verified |
| https://antigravity.google/terms | none, the plan has it from memory | not verified |

## Source list

Opened: none of the official pages.

Not opened, and needed to finish this report: the eight addresses above, and these, which the repo already names:

- https://code.claude.com/docs/en/env-vars and https://code.claude.com/docs/en/cli-reference
- https://antigravity.google/docs/cli/reference.md and https://antigravity.google/docs/permissions.md

Whether two official pages disagree could not be checked.

Read on 2026-12-27: the output of `claude --help`, `claude auth --help`, `claude auth login --help`,
`claude auth status --help`, `claude setup-token --help`, `codex login --help` and `codex exec --help`; the repo files named above;
and parts 4 and 5 of the plan `remote-machines-mvp-2026-12-27.md`. No status command was run and no login was read.

## Open points, and what settles each

1. Everything marked guess or not verified: first the official pages. An agent with a web reading tool can do that.
2. Claude Code on a Mac over SSH: sign in at the screen, then run `claude auth status` and one small `claude -p` task
   over SSH, once with the keychain locked and once unlocked.
3. A process that outlives the SSH session: start a task that makes a second model call after the connection is closed,
   and see if that call works.
4. Codex on a Mac: the same test as in 2, with each login store the documentation names.
5. Antigravity: the same test as in 2 with `agy -p`, on both systems. No status command is known here.
6. Root: start each client with full access as root in a throwaway container and read the answer.

## Help lines for MACH-SETUP-1 (provisional)

They name only commands seen in a help text or this repo, and say that the test task decides. The keychain is left out of the Claude Code line for
macOS until a source or a test confirms it.

| Client, system | Line |
|---|---|
| Claude Code, macOS | `Claude Code is not signed in over SSH. On that machine, as that user, run: claude auth login. Then run add again; the test task decides if it works over SSH.` |
| Claude Code, Linux | `Claude Code is not signed in over SSH. On that machine, as that user, run: claude auth login. Then run add again; the test task decides if it works over SSH.` |
| Codex, macOS | `Codex is not signed in over SSH. On that machine, as that user, run: codex login. Then run add again; the test task decides if it works over SSH.` |
| Codex, Linux | `Codex is not signed in over SSH. On that machine, as that user, run: codex login. Then run add again; the test task decides if it works over SSH.` |
| Antigravity, macOS | `Ravenseat cannot check the Antigravity sign-in. Sign in on that machine, as that user. Then run add again; the test task decides if it works over SSH.` |
| Antigravity, Linux | `Ravenseat cannot check the Antigravity sign-in. Sign in on that machine, as that user. Then run add again; the test task decides if it works over SSH.` |
