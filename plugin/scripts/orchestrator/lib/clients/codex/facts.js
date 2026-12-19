// =============================================================
// clients/codex/facts.js: the Codex CLI facts the adapter builds its command from, each with source and date.
//
// CHECKED (CXW-1, 2026-12-19): every value in FLAGS matches `codex --help` and `codex exec --help` of codex-cli 0.179.0
// (exec subcommand, -s/--sandbox with possible value read-only, -C/--cd <DIR>, -o/--output-last-message <FILE>).
// TO BE CHECKED: only the flag names and values above are confirmed. The behaviour claims in the FLAGS comment below
// are not in the help text: that exec's sandbox default is read-only; that read-only mode runs only read-only
// commands, writes nothing and has no network; and that the codex process, not the sandboxed agent, writes the
// --output-last-message file (so it works in read-only mode). None of them changes the command it builds.
// Recheck after a codex upgrade and update SOURCE.checkedAgainstHelp. A wrong flag makes codex stop with a usage
// error before it reads anything, so a mistake here costs a rerun, never a write.
//
// Source: plans/client-adapter-plan.md (checked against the Codex docs 2026-11-03) and
// plans/runner-support-research-2026-12-06.md, section 3 ("Codex CLI"), owner 06.12 (read-only Codex first).
// Pure data, no I/O. Used by ./index.js. Tested in lib/__tests__/clientCodex.test.ts.
// =============================================================
'use strict';

/** Where the facts come from and when they were last checked against an installed codex (null: not yet). */
const SOURCE = Object.freeze({
  docs: 'plans/client-adapter-plan.md (Codex docs, 2026-11-03)',
  checkedAgainstHelp: 'codex-cli 0.179.0, 2026-12-19',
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
