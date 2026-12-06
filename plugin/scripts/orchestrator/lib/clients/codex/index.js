// =============================================================
// clients/codex/index.js: the Codex CLI adapter (CX-0b, owner 06.12). Pure functions only: it builds the command, it
// never starts a process.
//
// What it does: turns a mission descriptor (lib/logic/missionDescriptor.js) into the exact `codex exec` command for the
// owner to run by hand, read-only first: `codex exec --sandbox read-only --cd <worktree> --output-last-message
// <scratch>/<track>/track-result.md "<prompt>"`. The prompt (./mission.js missionPrompt) points at the mission file and
// asks for the report as the final message, with the RESULT line first; codex writes that message to track-result.md,
// where receive finds it. Delivery is the existing pick, deliver and receive path, and receive reruns the gates as for
// any track. The orchestrator (a Claude Code session) never starts a Codex task as one of its agents
// (lib/logic/select.js clientWait); `ravenseat pick <id>` prints this command.
//
// The flags come from ./facts.js and are to be checked against the installed `codex --help` (none was run here).
// Every adapter exports the contract in lib/clients/index.js; lib/__tests__/clientContract.test.ts checks this one too.
// Tested in lib/__tests__/clientCodex.test.ts.
// =============================================================
'use strict';

const { FLAGS, SOURCE } = require('./facts.js');
const M = require('./mission.js');

/**
 * What Codex gives the queue in this adapter, as data:
 *   sandbox           true: the OS sandbox (read-only here) holds the agent, not the queue's hooks
 *   resume            false: a fix round is a new run; `codex exec resume` is not used until it is checked
 *   usage             false: token use is not read (no price source chosen); cost shows as not measured
 *   hooks             false: the plugin's hooks do not run inside Codex
 *   cloud             false: ravenseat cloud starts Claude Code sessions only
 *   structuredOutput  false: the report is the final message as text, with a RESULT line
 */
const capabilities = Object.freeze({
  sandbox: true,
  resume: false,
  usage: false,
  hooks: false,
  cloud: false,
  structuredOutput: false,
});

/**
 * One argument quoted the same way for bash and PowerShell: plain when it has only safe characters, in single quotes
 * otherwise (both shells take a single-quoted text literally). A backslash is never plain (fix round 1, M1): bash drops
 * an unquoted one, so C:\x\y.md is quoted. null when it holds a single quote, one of the curly single quotes PowerShell
 * also ends a quote at (U+2018 to U+201B), or a line break, which no one form quotes for both; the caller then prints the
 * argument list instead. cmd is not a target: it takes single quotes as text and `<` as a redirect, so the printed line
 * says "bash or PowerShell, not cmd".
 */
function quoteArg(s) {
  const t = String(s);
  if (/^[A-Za-z0-9_\-.,/:=@+]+$/.test(t)) return t;
  if (/['\u2018-\u201B\r\n]/.test(t)) return null;
  return `'${t}'`;
}

/** The shells the printed line is quoted for. */
const SHELLS = '(bash or PowerShell, not cmd)';

/** The command as one line, or null when an argument cannot be quoted for both shells. */
function commandLine(bin, args) {
  const q = args.map(quoteArg);
  return q.includes(null) ? null : [bin, ...q].join(' ');
}

/**
 * The worktree and the report file for a descriptor. The worktree is the descriptor's, else the one `pick` names
 * (.claude/worktrees/queue-<id>); the report goes to <scratch>/<track>/track-result.md, next to the mission file, with
 * the mission file's own separator.
 */
function places(d) {
  const worktree = d.worktree ?? `.claude/worktrees/queue-${d.task_id}`;
  const prompt = d.prompt_file ?? null;
  const sep = prompt && prompt.includes('\\') && !prompt.includes('/') ? '\\' : '/';
  const cut = prompt ? Math.max(prompt.lastIndexOf('/'), prompt.lastIndexOf('\\')) : -1;
  const scratch = cut > 0 ? prompt.slice(0, cut) : '<scratch>';
  return { worktree, report: [scratch, d.track_id, 'track-result.md'].join(sep) };
}

/**
 * The run for a track: the program, its argument list (for a runner later), the working directory, the report file,
 * the sandbox mode, and the line to print (null when it cannot be printed safely; print `args` then).
 * @param {ReturnType<typeof import('../../logic/missionDescriptor.js').missionDescriptor>} d
 */
function dispatch(d) {
  const { worktree, report } = places(d);
  const args = [
    FLAGS.exec,
    FLAGS.sandbox,
    FLAGS.readOnly,
    FLAGS.cd,
    worktree,
    FLAGS.lastMessage,
    report,
    M.missionPrompt(d, { worktree, report }),
  ];
  return { command: FLAGS.bin, args, cwd: worktree, report, sandbox: FLAGS.readOnly, line: commandLine(FLAGS.bin, args) };
}

/** The printed command, or the argument list when one argument cannot be quoted for both shells. */
function printable(x) {
  return x.line ?? `${x.command} with the arguments ${JSON.stringify(x.args)}`;
}

/** The queue-fill.json entry: the neutral fields and the command. (fill never writes one: a Codex task is not filled.) */
function fillEntry(d) {
  const r = require('../../logic/missionDescriptor.js').fillRecord(d);
  return { ...r, client: 'codex', command: printable(dispatch(d)) };
}

/** The agent part of a track line. */
function agentLabel() {
  return 'client=codex (run by hand, read-only sandbox)';
}

/** The line `pick` prints for a Codex task: the command to run by hand. */
function startLine(d) {
  return `Codex, run by hand (read-only sandbox; not an agent of this session) ${SHELLS}: ${printable(dispatch(d))}`;
}

/** A fix round: a new read-only run with the round's mission (no resume here). */
function resumeLine(d) {
  return `Codex has no resume here; run ${d.track_id} again by hand ${SHELLS}: ${printable(dispatch(d))}`;
}

/** The commands for one turn: one block that says they are run by hand, not started as agents. */
function sameTurnBlock(list) {
  if (!list.length) return [];
  return ['Run these by hand (Codex, read-only sandbox; not agents of this session):', ...list.map((x) => `  ${printable(x)}`)];
}

module.exports = {
  id: 'codex',
  // Only the read-only form exists so far (CX-0b): add/edit warn on writing work (lib/taskFields.js clientWarning).
  readOnlyOnly: true,
  capabilities,
  facts: SOURCE,
  dispatch,
  fillEntry,
  agentLabel,
  startLine,
  resumeLine,
  sameTurnBlock,
  missionAddendum: M.missionAddendum,
  missionPrompt: M.missionPrompt,
  quoteArg,
};
