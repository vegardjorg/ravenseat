// =============================================================
// clients/codex/facts.js: the Codex CLI facts the adapter builds its command from, each with source and date.
//
// TO BE CHECKED: none of these was run against an installed codex in this change (the track did not run codex). Check
// each one against `codex --help` and `codex exec --help` of the installed version before the owner relies on the
// printed command, and update VERIFIED with the version and the date when done. A wrong flag makes codex stop with a
// usage error before it reads anything, so a mistake here costs a rerun, never a write: the sandbox flag is the one
// that matters, and the command always names it.
//
// Source: plans/client-adapter-plan.md (checked against the Codex docs 2026-11-03) and
// plans/runner-support-research-2026-12-06.md, section 3 ("Codex CLI"), owner 06.12 (read-only Codex first).
// Pure data, no I/O. Used by ./index.js. Tested in lib/__tests__/clientCodex.test.ts.
// =============================================================
'use strict';

/** Where the facts come from and when they were last checked against an installed codex (null: not yet). */
const SOURCE = Object.freeze({
  docs: 'plans/client-adapter-plan.md (Codex docs, 2026-11-03)',
  checkedAgainstHelp: null,
});

/**
 * The command and the flags (codex exec, the non-interactive mode).
 *   bin           the program name on PATH
 *   exec          the non-interactive subcommand: `codex exec [flags] [PROMPT]`
 *   sandbox       `-s/--sandbox <mode>`; exec's default is read-only, named anyway so the command says it
 *   readOnly      the read-only sandbox mode: the agent reads, runs read-only commands, writes nothing, no network
 *   cd            `-C/--cd <dir>`: the working directory the agent starts in (the track's worktree)
 *   lastMessage   `-o/--output-last-message <file>`: codex writes the agent's final message to this file. The codex
 *                 process writes it, not the sandboxed agent, so it works in read-only mode: the track-result.md
 */
const FLAGS = Object.freeze({
  bin: 'codex',
  exec: 'exec',
  sandbox: '--sandbox',
  readOnly: 'read-only',
  cd: '--cd',
  lastMessage: '--output-last-message',
});

module.exports = { SOURCE, FLAGS };
