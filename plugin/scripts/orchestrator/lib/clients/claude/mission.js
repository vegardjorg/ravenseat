// =============================================================
// clients/claude/mission.js: the Claude Code addendum to the mission text (plans: client adapters, phase 0).
//
// Why: the mission a track gets is mostly client-neutral (task, ownership, gates, git rules, the RESULT line,
// track-result.md and handover.md). The parts that name Claude Code tools or depend on how Claude Code runs (the Write and
// Read tools with offset/limit, SendMessage, the prompt cache, CLAUDE.md, the hooks behind the push guard) live here,
// so another client adapter can supply its own addendum and the core never asks which client it is.
//
// Source: the Claude Code tool names (Write, Read with offset/limit, Bash, SendMessage) and the queue's own Claude
// hooks (push guard, write guard). Verified 2026-11-03. The text is what the mission had before the split, except the
// allowed queue commands, which DRAFT-RESULT-FIX-1 builds from pushGuard.js AGENT_QUEUE_COMMANDS (allowedQueueCommands).
//
//   missionAddendum(ctx) the pieces, as plain strings:
//     template   values for the <CLIENT_*> placeholders in docs/mission-template.md (filled by missionText.js
//                makeQueueCommon; a line holding only a placeholder whose value is '' is dropped)
//     readExcerpts, newWorkWrite   inline pieces of the <READ_ALSO> and <OWNERSHIP> text (missionText.js)
//     reportOutside                the end of the ownership line in the track block (logic/external.js trackBlock);
//                                  ctx.cloud: the cloud session has no SendMessage, so it says "stop" instead
// Line breaks in the pieces are '\n'; makeQueueCommon turns them into the template's own line ending.
// Pure, no I/O; test: lib/__tests__/clientMissionClaude.test.ts.
// =============================================================

// DRAFT-RESULT-FIX-1: the allowed queue commands come from the push guard's own allow-list, so the mission can never
// leave out a command the guard allows (draft-result was missing) or name one it denies.
const { AGENT_QUEUE_COMMANDS } = require('../../pushGuard.js');

/**
 * The queue commands a queue agent may run, as mission text, built from pushGuard.js AGENT_QUEUE_COMMANDS: a command
 * with sub-words lists them (`plan show|get|cleanup|inbox`), the ones with an argument rule are grouped as `read-only a/b`.
 * `add` and `edit --add-files` have their own rules in the guard (agentAddReason, the --add-files check).
 * @param {Record<string, unknown>} [commands] the allow-list (default the push guard's)
 * @returns {string[]}
 */
function allowedQueueCommands(commands = AGENT_QUEUE_COMMANDS) {
  const out = [];
  const readOnly = [];
  for (const [name, rule] of Object.entries(commands)) {
    if (!name || !rule) continue; // '' is the bare command (help)
    if (Array.isArray(rule)) out.push(`${name} ${rule.join('|')}`);
    else if (typeof rule === 'function') readOnly.push(name);
    else out.push(name);
  }
  // Short: the list is in every track's prompt (lib/__tests__/ownInstructionBudget.test.ts).
  // The names have no space to wrap at, so a long list becomes more than one group. The words "read-only" stand once: a
  // builder's text must not read as if its own work were read-only (clientCodex.test.ts).
  const groups = [];
  for (const name of readOnly) {
    if (groups.length && groups.at(-1).length + 1 + name.length <= 90) groups.push(`${groups.pop()}/${name}`);
    else groups.push(name);
  }
  out.push(...groups.map((g, i) => (i ? `${g} (views only)` : `read-only ${g}`)));
  out.push('add', 'edit --add-files');
  return out;
}

/** One bullet as lines of at most `width` characters, the following lines indented by two spaces. */
function wrap(text, width = 118) {
  const lines = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line && line.length + 1 + w.length > width) {
      lines.push(line);
      line = `  ${w}`;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The Claude Code addendum to the mission text.
 * @param {{ cloud?: boolean }} [ctx] cloud: the track runs as a cloud session (cloud-package), not as a subagent
 * @returns {{ template: Record<string, string>, readExcerpts: string, newWorkWrite: string, reportOutside: string }}
 */
function missionAddendum(ctx = {}) {
  return {
    template: {
      // Setup, after "File lock errors: try again."
      SCRIPTS: ' Write files and scripts with Write, never a heredoc, `cat >`\n  or `node -e "…"` containing backticks.',
      // Reading and context: what the client loads by itself.
      AUTOLOAD: '- `CLAUDE.md` and memory files are loaded automatically: never read them.',
      // Reading and context: how to read in excerpts with the client's tools, and the prompt cache.
      READING: [
        // B8-5: the Grep tool, not Bash grep (a Bash grep naming a guarded word or a backtick is refused, ~35 a night).
        "- Documents the mission points to: the Grep tool on `^#` first, then only the pointed sections with",
        '  `offset`/`limit`. If `(line A–B)` follows the pointer, read exactly that range.',
        '- Files over about 300 lines: Grep first, then Read with `offset`/`limit`. Never read whole neighbouring files',
        '  "for context", and never the same file in full twice.',
        '- Search with Grep and Glob, not Bash `grep`/`find`; keep Bash output short (`| head`). Read gate logs in excerpts.',
        '- Make independent calls in the same turn, but at most one slow command (`heavy`, `gates`, `test`, vitest), as the',
        '  last call. No sleep, poll or wait loops (the prompt cache expires after 5 minutes); if a call answers',
        '  `IN_PROGRESS`, continue with the command it prints.',
        '- `ravenseat gates` and `heavy` in the foreground with Bash timeout 600000, never `run_in_background`. On a `RUNNING`',
        '  line, run its `Next:` command with the Bash timeout it names; never end the turn on a background test run.',
      ].join('\n'),
      // The trigger for the handover (the core says what to do when it is reached).
      CONTEXT_CAP: '**Context cap about 300k** (about 120 tool calls)',
      // The hook-based guards (pushGuard.js runs as a Claude PreToolUse hook).
      GUARDS: [
        '- Network calls (`curl`, `wget`, `Invoke-WebRequest`, `| sh` …) are blocked for queue agents by the push guard, and',
        '  `npm install` and `npx` of a package not in `package.json` or `node_modules/.bin` are denied: use "Tools here"',
        '  or name it in the report.',
        ...wrap(
          `- It also denies every \`git push\` and every queue command except \`${allowedQueueCommands().join(', ')}\`` +
            ' (no `merge`, `set`, other `edit`, `approve`, `resolve`, `undo`, `--allow-guard`, `--force` or `--by owner`).' +
            ' Need a file: `--add-files` first, ask only for the refused (`--category technical --action`).',
        ),
        // B8-5: the two most common track refusals (push:state-file, push:queue-command).
        '- A Bash line naming `gate-evidence`, `owner-log` or `claim-cache` is refused (state file): Read or Grep it, and',
        '  `git commit -F <file>` for a message that names one.',
        '- A `ravenseat` call stands alone with literal arguments: no `$VAR`, `cd`, `#`, `&&` or `>`',
        '  (`edit <id> --add-files` too).',
      ].join('\n'),
      // Decide or ask: how a question that blocks the whole track reaches the orchestrator.
      ASK_BLOCKING: '; SendMessage to the orchestrator only when\n  the question blocks the whole track',
      // Gates: what stops a track from writing the gate evidence or the queue files.
      EVIDENCE_GUARD: ' (a hook denies it)',
      // Report: the tool that writes track-result.md.
      REPORT_WITH: ' with Write',
      // Client code: the project instructions file the client loads (Claude Code: CLAUDE.md).
      INSTRUCTIONS_FILE: '`CLAUDE.md` and ',
    },
    readExcerpts: ' with `offset`/`limit`',
    newWorkWrite: ' with Write',
    reportOutside: ctx.cloud
      ? 'if you need to, stop with CLOUD-STOP and say what is needed.'
      : 'if you need to, report it (SendMessage) instead of editing it.',
  };
}

module.exports = { missionAddendum, allowedQueueCommands };
