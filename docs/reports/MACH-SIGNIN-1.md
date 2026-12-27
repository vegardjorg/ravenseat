# How each client signs in on a machine you reach over SSH

Date: 2026-12-27. Goal as I read it: say, with sources, what a beginner must do when a client is signed in at the screen
but not over SSH.

**Short answer.** All three clients have a documented sign-in for a machine without a browser: `claude auth login`,
`codex login --device-auth` and `agy login --no-browser`. Run it over SSH on that machine. No page read says that a login
made at the screen of a Mac works over SSH, or that a login keeps working after the SSH session ends. The test task decides that.

**For MACH-SETUP-1: Claude Code with full access must not run as root on the worker.** Its page says "run it as a non-root
user" on Linux and macOS [C3], and it stops with an error as root. See "Full access as root" below.

**How the pages were read.** Web helpers of the orchestrator read them on 2026-12-27 and wrote notes. The author of this
report had no web tool and worked from those notes, so no page was opened a second time. "Documented" below therefore
means "on the official page according to the notes", not first-hand reading. Open the address before you rely on exact wording.

## How to read the marks

A key such as [C1] is a page in the source list at the end, with its address and date.

- **documented**: on the official page. The helper reports reading the text word for word.
- **documented, summary**: on the official page, but read through a summary, so the wording is not checked. All Codex sign-in facts are of this kind.
- **reported, reading not stated**: the notes place it on the official page, but do not say if it was read word for word
  or through a summary. The Antigravity key settings and its headless page are of this kind. Weaker than documented.
- **measured**: printed on 2026-12-27 by the help text of the installed program on Windows 11 (Claude Code 2.1.358,
  codex-cli 0.179.0). It shows that a command exists, not how it behaves on macOS, on Linux or over SSH.
- **measured, program text**: a string found in the installed Claude Code 2.1.358 program file on Windows 11 on
  2026-12-27. It shows that the text is there, not when it is used.
- **repo**: written in this repo, with the file.
- **guess**: a conclusion no page states.
- **not verified**: no source was read, and nothing is claimed.

## The table

| Client, system | Where the login is kept | Use over SSH | Sign-in without a browser on that machine | Status command |
|---|---|---|---|---|
| Claude Code, macOS | The encrypted macOS Keychain (documented [C1]). `~/.claude/.credentials.json` when the Keychain rejects the write (documented [C1]) | A login made over SSH with a locked keychain goes to the file (documented [C1]), but maybe not in every case (guess, see "The macOS keychain"). A login already in a locked keychain cannot be read (guess) | `claude auth login`: open the address on your own machine, paste the code; it is read from standard input (documented [C2]) | `claude auth status` (measured) |
| Claude Code, Linux | `~/.claude/.credentials.json`, file mode 0600 (documented [C1]) | Works for the same user, as it is a plain file (guess) | As for macOS (documented [C2]) | `claude auth status` (measured) |
| Codex, macOS | `~/.codex/auth.json` or the system's credential store, set by `cli_auth_credentials_store` (documented, summary [O1]) | Works with the file (guess). With the system store and a locked keychain: not verified | `codex login --device-auth`, in beta. It must be turned on in the ChatGPT security settings or workspace permissions (documented, summary [O1]) | `codex login status` (measured) |
| Codex, Linux | As for macOS (documented, summary [O1]) | Works with the file (guess). With the system store: not verified | As for macOS (documented, summary [O1]) | `codex login status` (measured) |
| Antigravity, macOS | Apple Keychain (documented [A1]) | Not verified: the page says nothing about a locked keychain | `agy login --no-browser`: prints the address and takes the pasted code (documented [A1]) | `agy login --status`: exits 0 if signed in, 1 otherwise (documented [A1]) |
| Antigravity, Linux | Secret Service over dbus (documented [A1]) | Not verified. An SSH session may have no such service running (guess) | As for macOS (documented [A1]) | As for macOS (documented [A1]) |

Details that change what the setup does:

- With `CLAUDE_CONFIG_DIR` set, the Claude Code file is under that folder (documented [C1]).
- Codex store values: `file`, `keyring`, `auto`, `ephemeral`. `keyring` fails when the store is not available, `auto` then
  uses `auth.json` (documented, summary [O1]). Which one is the default is not in the notes.
- `agy login --status` and `--no-browser` cannot be combined (documented [A1]). Neither was run here.
- Codex can also sign in through a tunnel, `ssh -L 1455:localhost:1455 user@remote`, with the browser on your own machine
  (documented, summary [O1]).
- The Codex page also names copying a login file. This report does not advise it: the plan says no login is copied.

## A variable or key instead of a saved login

| Client | What can be used | How long it lasts |
|---|---|---|
| Claude Code | `claude setup-token` opens the same browser flow as `/login`, prints a token and "does not save the token anywhere". Set it as `CLAUDE_CODE_OAUTH_TOKEN` (documented [C1]) | "a one-year OAuth token" (documented [C1]). The saved login: not verified |
| Codex | `codex login --with-api-key`, or `--with-access-token` for Enterprise workspaces; both read from standard input (documented, summary [O1]) | Not in the notes |
| Antigravity | `GEMINI_API_KEY` with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`; the variable alone "has no effect". Or `AGY_ADC_AUTH=true` after `gcloud auth application-default login` (reported, reading not stated [A1]) | Not in the notes |

Claude Code picks the first it finds: cloud provider, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`,
`CLAUDE_CODE_OAUTH_TOKEN`, profile or federation, then the subscription login (documented [C1]). So a forgotten API key in
the worker's shell profile is used before the token and the saved login.

## Full access as root, and running without a terminal

| Client | Refuses full access for root | Runs without a terminal |
|---|---|---|
| Claude Code | Yes. The page's requirement for `bypassPermissions`: "on Linux and macOS, run it as a non-root user" (documented [C3]). The error: "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons" (documented, summary [C3]) | Yes: `claude -p` (measured) |
| Codex | Not verified. It is not on [O1] | Yes: `codex exec`, "Run Codex non-interactively" (measured) |
| Antigravity | Not verified. It is not on any page read | Yes, with the cached login. Not signed in: it ends with an "authentication required" error (reported, reading not stated [A2]) |

For Codex and Antigravity, silence about root does not mean that root is allowed.

What this means for MACH-SETUP-1:

- **Claude Code with full access must not run as root on the worker.** Setup should stop when the SSH user is root and
  Claude Code is to run there. The fix the page gives is to start again as a non-root user (documented, summary [C3]).
  The notes report no exception for containers, so the Linux container test needs a non-root user too.
- The owner decided on 2026-12-27 that Claude Code runs with full access on the worker, and that a separate account is
  advised, not required (owner mark om-722cf48c7759). A normal user account meets the root rule.
- The same page asks for more than a non-root user. Its requirement for this mode starts with "Required: a container, VM, or the
  sandbox runtime", and it says: "Only use this mode in isolated environments like containers, VMs, or dev containers"
  (documented [C3]). A separate account on an ordinary computer is none of these. The notes report an error only for root.

## The macOS keychain

**A locked keychain in an SSH session.** Two Claude Code pages speak of it, and they give different ways out:

- [C1], 2026-12-27: "When the Keychain rejects the write, such as when it's locked in an SSH session, Claude Code stores
  your login in ~/.claude/.credentials.json..." Console logins that make an API key are the exception: they "fail until
  the Keychain is writable." (documented) So a new sign-in over SSH may work without unlocking (guess).
- [C2], 2026-12-27: run `security unlock-keychain ~/Library/Keychains/login.keychain-db`, then `/logout` and `/login` (documented).

The installed client speaks against relying on the file. It contains "Couldn't save your login. If your Mac's keychain is
locked, unlock it and log in again." and the reason code `keychain_locked_skip_fallback` (measured, program text). So the
file seems to be skipped in some cases (guess); which ones is not known.

The help line below starts with a new sign-in, keeps the unlock as the second step and ends with `claude setup-token`,
which needs no saved login (documented [C1]). That order is a choice made here.

For Codex the notes have nothing about a locked keychain. The Antigravity page says only that "the CLI attempts to access
your operating system's native secure keyring" (documented [A1]). It says nothing about a locked keyring or one that fails over SSH.

**A process that outlives the SSH session.** No page read says if it keeps its access to the keychain. Nor do they say how
long an unlock lasts, or if it reaches a later SSH session.

## Pages about terms

No conclusion is drawn about what any plan allows.

| Address | Title | Checked 2026-12-27 |
|---|---|---|
| https://www.anthropic.com/legal/consumer-terms | "Consumer Terms of Service" | Exists, title read |
| https://www.anthropic.com/legal/commercial-terms | "Commercial Terms of Service" | Exists, title read |
| https://www.anthropic.com/legal/aup | "Usage Policy" | Exists, title read |
| https://code.claude.com/docs/en/legal-and-compliance | "Legal and compliance" | Exists (HTTP 200), title read |
| https://code.claude.com/docs/en/authentication | "Authentication" | Exists, read |
| https://developers.openai.com/codex/auth | "Authentication \| ChatGPT Learn" | Redirects to https://learn.chatgpt.com/docs/auth |
| https://openai.com/policies/ | "Terms & policies \| OpenAI" | Exists: a list of links, nothing about Codex sign-in |
| https://antigravity.google/terms | "Google Antigravity - Terms of Service" | Exists (HTTP 200), title read |

## A gap in Ravenseat for MACH-SETUP-1

`SIGN_IN` in `plugin/scripts/orchestrator/lib/routeTable.js:98-101` has no row for Antigravity, although
`agy login --status` is documented. A new row alone is not enough: `askSignedIn` (line 106) reads the text the command
prints, and an exit code of 1 without a known text becomes "cannot tell". For `agy` the exit code is the documented answer.
`GEMINI_API_KEY` alone should not count as signed in, since it "has no effect" without the setting [A1].

## Source list

All read on 2026-12-27.

| Key | Address | Title | How it was read |
|---|---|---|---|
| C1 | https://code.claude.com/docs/en/authentication | "Authentication" | Word for word |
| C2 | https://code.claude.com/docs/en/troubleshoot-install | "Troubleshoot installation and login" | Word for word |
| C3 | https://code.claude.com/docs/en/permission-modes | "Choose a permission mode" | Word for word; the error text and its fix through a summary |
| O1 | https://learn.chatgpt.com/docs/auth | "Authentication \| ChatGPT Learn" | Through a summary |
| A1 | https://antigravity.google/docs/install?tab=cli | Section "Authenticate"; page title not in the notes | Word for word; the key settings not stated |
| A2 | https://antigravity.google/docs/cli/headless | "Headless mode" | Not stated |

Also named in the notes, with no fact here taken from them: https://code.claude.com/docs/en/env-vars ("Environment variables", partly read),
https://code.claude.com/docs/en/cli-reference ("CLI reference"), and two Antigravity pages titled "CLI commands" and "Agent permissions".

Measured and repo lines come from the help output of `claude` and `codex`, a text search in the Claude Code program file
and the named files. No status command
was run, no login was read and no machine was contacted.

## Open points, and what settles each

1. A Mac signed in at the screen, for each client: run its status command and one small task over SSH, with the keychain
   locked and then unlocked. For Claude Code, also sign in anew over SSH with a locked keychain that already holds a login:
   see if the file is written, and if an unlock reaches the next SSH session. Then test the token: a command sent over SSH
   may not read the same shell profile as a login window (guess).
2. A process that outlives the SSH session: start a task that makes a second model call after the connection is closed.
3. Codex: which login store is the default. Read [O1] word for word, then test each store on a Mac.
4. Antigravity on Linux without a desktop: sign in over SSH with `agy login --no-browser`, then run `agy login --status`
   from a new SSH session. This shows if the login can be kept there at all.
5. Root for Codex and Antigravity: start each with full access as root in a throwaway container.
6. How long a saved login lasts: not in the notes for any client. Only time on a real machine shows it.

## Help lines for MACH-SETUP-1

Show a line when the status command says that the client is not signed in, or when the test task ends with a sign-in
error. The commands are documented [C2, O1, A1]. That the login then works in the task's own session is not, so each line
leaves that to the test task. Two lines end with a way out that needs no saved login: `claude setup-token` (documented
[C1]) and the Gemini API key (reported, reading not stated [A1]). That Secret Service is missing over SSH is a guess, so
the line says "may". With only the key set, `agy login --status` may still say not signed in (not verified).
The line would then come back each time, so with a key or token variable set, `add` counts that answer as unknown and lets
the test task decide.

Before these, when the SSH user is root and Claude Code is to run there (macOS and Linux, documented [C3]), show:
`Claude Code with full access cannot run as root. Connect with a normal user account on that machine, sign in there, and run add again. A separate account for this is advised, not required.`

| Client, system | Line |
|---|---|
| Claude Code, macOS | `Claude Code is not signed in over SSH. Connect to that machine with SSH as that user and run: claude auth login. Open the address it shows on your own computer and paste the code back. Still not signed in? Run: security unlock-keychain ~/Library/Keychains/login.keychain-db, then start claude and use /logout and /login. Then run add again; the test task decides if it works over SSH. The unlock may not reach the new SSH session that add opens. If add still says not signed in, do not repeat these steps: run claude setup-token, set the token it prints as CLAUDE_CODE_OAUTH_TOKEN in that user's shell profile on that machine, and run add again.` |
| Claude Code, Linux | `Claude Code is not signed in over SSH. Connect to that machine with SSH as that user and run: claude auth login. Open the address it shows on your own computer and paste the code back. Then run add again; the test task decides if it works over SSH.` |
| Codex, macOS | `Codex is not signed in over SSH. Connect to that machine with SSH as that user and run: codex login --device-auth. If it is refused, turn on device code sign-in in your ChatGPT security settings, or ask your workspace admin. Then run add again; the test task decides if it works over SSH, also with a locked keychain.` |
| Codex, Linux | `Codex is not signed in over SSH. Connect to that machine with SSH as that user and run: codex login --device-auth. If it is refused, turn on device code sign-in in your ChatGPT security settings, or ask your workspace admin. Then run add again; the test task decides if it works over SSH.` |
| Antigravity, macOS | `Antigravity is not signed in over SSH. Connect to that machine with SSH as that user and run: agy login --no-browser. Open the address it shows on your own computer and paste the code back. Check with: agy login --status. Then run add again; the test task decides if it works over SSH, also with a locked keychain.` |
| Antigravity, Linux | `Antigravity is not signed in over SSH. Connect to that machine with SSH as that user and run: agy login --no-browser. Open the address it shows on your own computer and paste the code back. Check with: agy login --status. Then run add again; the test task decides if it works over SSH. Still not signed in? The SSH session may have no Secret Service, the place where Antigravity keeps its login. Then use a Gemini API key: put "modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json (a new file: {"modelProvider": "gemini"}), set GEMINI_API_KEY in that user's shell profile on that machine, and run add again.` |
