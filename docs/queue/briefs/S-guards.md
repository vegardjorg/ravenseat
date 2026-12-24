---
id: S
title: code that reads commands to allow or deny them
applies: {"domain": ["guards", "hooks", "push"]}
paths:
  - plugin/scripts/orchestrator/lib/approval/shellWrites.js
  - plugin/scripts/orchestrator/lib/shellCommands.js
  - plugin/scripts/orchestrator/lib/turnTools.js
  - plugin/scripts/orchestrator/lib/gateEvidence.js
  - plugin/scripts/orchestrator/lib/gateQueue.js
  - plugin/scripts/orchestrator/lib/pushGuard.js
  - plugin/scripts/orchestrator/lib/clients/*/policy*.js
---
1. Fail closed: a form you cannot read is denied (agents) or asked (main session), never allowed.
2. Run your change against each form: bash and PowerShell; heredoc (quoted, unquoted, apostrophe in the body); here-string; alias and function; a word in a variable; combined short flags (-iX); long-option abbreviations; global flags before the subcommand (git -C, gh -R); an env prefix (X=1 git ...); a pipe into an interpreter.
3. Allow-lists, never deny-lists, for read-only exceptions.
4. Every git call whose output you parse: -c core.quotepath=off and no user diff config (as queueGit.js does).
5. Read files at the tip being checked, never from the main tree.
6. Rerun the red-team probe sets and report "0 weaker" with the count.
