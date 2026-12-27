// =============================================================
// clients/codex/facts.js: the Codex CLI facts the adapter builds its command from, each with source and date.
//
// CHECKED (SELF-CODEX-1, 2026-12-27): every value in FLAGS matches `codex exec --help` of codex-cli 0.179.0, except the
// config keys behind -c, which the help does not list. approval_policy and model_reasoning_effort were set in real runs
// (plans/status-codex-orchestrator-2026-12-27.md, 10.1 and 14.1).
// MEASURED there: with danger-full-access a builder edits, runs its tests and commits in its own worktree. With
// workspace-write it cannot write .git, so it cannot commit. Reviewers ran with read-only. The mission went on stdin.
// READ, not seen in a run: FAILURES are texts in the installed 0.179.0 program; no failed run is recorded yet. When the
// agent leaves no final message, codex writes an empty --output-last-message file (also a text in the program).
// Recheck after a codex upgrade and update SOURCE.checkedAgainstHelp. A wrong flag makes codex stop with a usage
// error before it reads anything, so a mistake here costs a rerun, never a write.
// NOT VERIFIED: HOOKS (the hook file and its shape) is not in the help text and has not met a real codex.
//
// Pure data, no I/O. Used by ./index.js, ./wake.js and ./events.js. Tested in lib/__tests__/clientCodex.test.ts.
// =============================================================
'use strict';

/** Where the facts come from and when they were last checked against an installed codex (null: not yet). */
const SOURCE = Object.freeze({
  docs: 'plans/client-adapter-plan.md (Codex docs, 2026-11-03)',
  checkedAgainstHelp: 'codex-cli 0.179.0, 2026-12-27',
});

/**
 * The command and the flags (codex exec, the non-interactive mode).
 *   bin           the program name on PATH
 *   exec          the non-interactive subcommand: `codex exec [flags] [PROMPT]`
 *   json          `--json`: the events on stdout, one JSON object per line (./events.js)
 *   sandbox       `-s/--sandbox <mode>`
 *   readOnly      the mode for a reviewer: it reads and runs commands that only read
 *   fullAccess    the mode for a builder: no sandbox, the same access as a Claude Code builder has
 *   config        `-c key=value`: one setting for this run
 *   noApprovals   the setting that never asks: nobody can answer during a run
 *   effort        the setting for how much the model thinks, followed by `=<level>`
 *   model         `-m/--model <name>`
 *   cd            `-C/--cd <dir>`: the working directory the agent starts in
 *   lastMessage   `-o/--output-last-message <file>`: codex writes the agent's final message to this file
 *   outputSchema  `--output-schema <file>`: a JSON Schema the final message must follow (not for `codex exec review`); no
 *                 real run with it is recorded yet
 *   stdin         `-` as the prompt: the instructions are read from stdin
 */
const FLAGS = Object.freeze({
  bin: 'codex',
  exec: 'exec',
  json: '--json',
  sandbox: '--sandbox',
  readOnly: 'read-only',
  fullAccess: 'danger-full-access',
  config: '-c',
  noApprovals: 'approval_policy=never',
  effort: 'model_reasoning_effort',
  model: '--model',
  cd: '--cd',
  lastMessage: '--output-last-message',
  outputSchema: '--output-schema',
  stdin: '-',
});

/**
 * The local Codex server and the message to a session on it, for ./wake.js (CDX-WAKE-1).
 * MEASURED on Windows with 0.179.0 (plans/codex-tre-proever-2026-12-27.md): a terminal with `remote` and `remoteAuth`, and
 * `codex queue` with the same two, `thread` and `message`, gave one new turn in the idle session, 2 of 2.
 * READ in the installed program, not seen in a run of ours: `auth` (the SHA-256 follows it; the token itself is never an
 * argument) and `ready`, the path that answers 200 when the server is up. `codex --help` marks app-server as experimental.
 */
const SERVER = Object.freeze({
  command: 'app-server',
  listen: '--listen',
  auth: Object.freeze(['--ws-auth', 'capability-token', '--ws-token-sha256']),
  ready: '/readyz',
  remote: '--remote',
  remoteAuth: '--remote-auth-token-env',
  queue: 'queue',
  thread: '--thread',
  message: '--message',
});

/** The queue's effort words as Codex levels. A word that is not here is left out, and Codex uses its own default. */
const EFFORTS = Object.freeze({ low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' });

/** What a failed run's own words say, in the order they are tried: the reason, and the texts that mean it. */
const FAILURES = Object.freeze([
  ['not-signed-in', /\b401\b|unauthorized|not logged in|sign in again|access token could not be refreshed/i],
  ['quota', /usage limit|usage_limit_reached|quota exceeded|insufficient_quota|out of credits|\b429\b/i],
]);

/**
 * Where Codex reads its hooks, for ./setupApply.js (CODEX-HOST-SETUP-1). NOT VERIFIED (build plan A4, B6): the folder,
 * the file and the shape come from ./setupPlan.js, the prototype's reading of the Codex hook docs (7 Dec 2026), not from
 * the help text or a real run. `verified` stays false until a real codex has run a hook from a file setup wrote; setup
 * prints that on every run. Whether the hooks fire inside Codex subagents is a separate open probe.
 *   homeEnv   the environment variable that moves Codex's folder; when unset or empty, homeDir under the user's home
 *   file      the hook file in that folder, JSON: { "hooks": { "<Event>": [ { "hooks": [ { "type": "command", ... } ] } ] } }
 */
const HOOKS = Object.freeze({
  homeEnv: 'CODEX_HOME',
  homeDir: '.codex',
  file: 'hooks.json',
  verified: false,
});

module.exports = { SOURCE, FLAGS, SERVER, EFFORTS, FAILURES, HOOKS };
