# Clients

Ravenseat is a Claude Code plugin, and the orchestrator is always a Claude Code session. Other coding clients only
run tracks or reviews, by hand, through the same pick, deliver and receive path as any task. Each client is an adapter
in `scripts/orchestrator/lib/clients/<client>/`, registered in `lib/clients/index.js`.

| Client | Id | How a task runs | Status |
|---|---|---|---|
| Claude Code | `claude` (the default) | as an agent of the orchestrator (`fill`, `start`) | in use |
| Codex CLI | `codex` | by hand: `ravenseat pick <id>` prints the `codex exec` command | read-only first (CX-0b) |
| Antigravity | | | waits (owner 06.12) |

A task names its client with `"client"` (or `"runner"`, the same field); see
[Tasks for another client](queue.md#tasks-for-another-client).

## Codex

The adapter (`lib/clients/codex/`) is pure: it builds text and an argument list and never starts a process.

- The command: `codex exec --sandbox read-only --cd <worktree> --output-last-message <scratch>/<id>/track-result.md '<prompt>'`.
  The prompt is built from the mission descriptor: it names the track and the mission file, says that the sandbox
  refuses writes, commits and network, and asks for the report as the final message with the RESULT line first.
- Why the mission file is named, not piped: PowerShell has no `<` redirect, and a mission is often longer than a
  command line. The command is one line that quotes the same way in bash and PowerShell (single quotes); a path with a
  single quote in it gets the argument list printed instead.
- Why the report is the final message: in a read-only sandbox the agent cannot write `track-result.md`, so the codex
  process writes the final message there (`--output-last-message`).
- Capabilities: `sandbox` yes (read-only), `resume` no (a fix round is a new run), `usage` no (cost is not measured),
  `hooks` no (the plugin's hooks do not run inside Codex), `cloud` no.

**To be checked:** the flags (`exec`, `--sandbox read-only`, `--cd`, `--output-last-message`) come from the Codex docs
as read on 2026-11-03 (`plans/client-adapter-plan.md`) and were not run here. Check them against `codex --help` and
`codex exec --help` of the installed version first; the facts live in `lib/clients/codex/facts.js`.

Not yet: a runner that starts Codex in the background, writing tracks (`workspace-write`), Codex as a reviewer, and
any handling of `AGENTS.md` (protected first, TTM-3).
