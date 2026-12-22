---
name: kickstart
description: Help the user get a small set of automatic checks for their project, one step at a time, in plain words. Shows what is there and what is missing, and proposes the next step as a task they approve. Use when the user asks about CI, tests, gates or "what checks do I have", or follows a hint about missing checks.
disable-model-invocation: true
---

# Kickstart: a small set of checks, one step at a time

The user may never have used git, CI or Docker. The goal is that they understand what is missing and why, and add it when
it suits them. Never make them finish a setup. Explain each word the first time you use it.

1. Run `ravenseat kickstart --json`. It works before `ravenseat init` and without git. It reads files and changes nothing.
2. Tell the user, in at most eight lines:
   - what you found (the stack and the check commands, in one line);
   - what is in place and what is missing, in plain words;
   - the one next step, with its `why`.
3. Ask ONE question about that step, with "not now" as a choice. "Not now" is a fine answer: stop there. Do not bring up
   the later steps unless they ask.
4. Do only what the user said yes to:
   - **git:** run `git init`, add a `.gitignore` that fits the project, and make a first commit, showing what goes in first.
   - **gates with checks found:** run `ravenseat kickstart gates` and show the lists. On yes, run `ravenseat kickstart gates --apply`,
     then `ravenseat gates --full` so they see whether the checks pass today. A red check is useful news, not a failure of theirs:
     offer to propose a fix task. Pass on its `Fast push proof:` line in plain words: when it says `ready`, a change of
     only tests and docs can be proven before a push with `ravenseat gates --delta` instead of a new full run; otherwise
     a push needs a full run, and that is fine. Never write a setting for it. When the quick list has a test gate with
     `--changed {base}`, say what it means: before each delivery only the tests related to the change run (the full gate
     before a push still runs them all), and the tradeoff is that a test that reads files directly can be missed until
     that full run. It is written only with their yes to `--apply`.
   - **a step with `task`:** run `ravenseat kickstart add <key>`. Say that it is only a proposal, about how long it takes, that it
     uses tokens, and that they approve it with `ravenseat approve <id>` or on the board.
5. If `facts.stacks` is empty, read the project yourself, and propose the check commands you find. Write them to
   `gates.quick` and `gates.full` in `queue.config.json` only after a yes.

For more than the next step, `ravenseat checks` lists what the project has and prioritized suggestions, and `ravenseat checks plan <key>`
adds an investigation that ends in a plan (the same as the button on the board's Checks tab).

Never push, never change settings on the git host, and never approve a task for the user unless they say so.
