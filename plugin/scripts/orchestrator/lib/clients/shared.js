// =============================================================
// clients/shared.js: what the adapters of clients that run as a command have in common: the role's text for a client with no
// agents of its own, where a run works and reports, its attempt, and the client's part of the mission.
//
// Used by ./codex/, ./antigravity/ and ./acp/adapter.js, so no adapter borrows another client's text.
// Tested in lib/__tests__/clientCodex.test.ts, clientAttemptRule.test.ts and acpClient.test.ts.
// =============================================================
'use strict';

/** The agent file of a role, the project's own first: its effort, and its text without the frontmatter. Throws for none. */
function roleText(role, { root = '', bare = false } = {}) {
  const path = require('node:path');
  const own = path.join(root, require('../queueHelpers.js').agentFile(role));
  const shipped = path.resolve(__dirname, '..', '..', '..', '..', 'agents', `${role}.md`);
  for (const file of bare ? [own] : [own, shipped]) {
    let lines;
    try {
      lines = require('node:fs').readFileSync(file, 'utf8').split(/\r?\n/);
    } catch {
      continue; // error-ignored: the next place; none at all throws below
    }
    const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
    return { effort: require('../helperScan.js').readFrontmatter(lines).keys.effort?.value ?? null, text: lines.slice(end + 1).join('\n').trim() };
  }
  throw new Error(`no instructions for the helper ${role} (${require('../queueHelpers.js').agentFile(role)})`);
}

/**
 * The worktree and the report file for a descriptor. The worktree is the descriptor's, else the one `pick` names
 * (.claude/worktrees/queue-<id>); the report is the attempt's own (d.report_file, CLW-1: <scratch>/<id>/a<N>/
 * track-result.md, where receive reads only that attempt's report), else <scratch>/<track>/track-result.md, next to the
 * mission file, with the mission file's own separator.
 */
function places(d) {
  const worktree = d.worktree ?? `.claude/worktrees/queue-${d.task_id}`;
  const prompt = d.prompt_file ?? null;
  const sep = prompt && prompt.includes('\\') && !prompt.includes('/') ? '\\' : '/';
  const cut = prompt ? Math.max(prompt.lastIndexOf('/'), prompt.lastIndexOf('\\')) : -1;
  const scratch = cut > 0 ? prompt.slice(0, cut) : '<scratch>';
  const own = typeof d.report_file === 'string' && d.report_file.trim() ? d.report_file : null;
  return { worktree, report: own ?? [scratch, d.track_id, 'track-result.md'].join(sep) };
}

/**
 * An attempt id and a base commit as the queue writes them (a<N>, hex). CLW-1 review L3: one rule with the Antigravity
 * adapter (antigravity/index.js attemptLines): an attempt id that is not a plain word throws, so a run never starts
 * without the attempt= its RESULT line needs; a base that is not plain is left out of the prompt.
 */
const PLAIN_ATTEMPT = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PLAIN_SHA = /^[0-9a-f]{4,64}$/i;

/** The descriptor's attempt and base (CLW-1). No attempt is null; one that is not a plain word throws. */
function attemptOf(d) {
  if (d.attempt_id != null && (typeof d.attempt_id !== 'string' || !PLAIN_ATTEMPT.test(d.attempt_id))) throw new Error('Invalid attempt_id');
  const id = d.attempt_id ?? null;
  const base = typeof d.base_sha === 'string' && PLAIN_SHA.test(d.base_sha) ? d.base_sha : null;
  return { id, base };
}

/**
 * CLW-1: the prompt's attempt sentence. The run names its attempt and base, and the RESULT line carries
 * `attempt=<id>`, so receive can refuse a report from another attempt (lib/logic/attempt.js foreignReports). No quote,
 * dollar or backtick, as for the rest of the prompt. Empty without an attempt.
 */
function attemptSentence(d) {
  const { id, base } = attemptOf(d);
  if (!id) return '';
  const result = new Set(d.expects ?? []).has('result') ? ` Add attempt=${id} to the RESULT line.` : '';
  return `This run is attempt ${id}${base ? ` from base ${base}` : ''}.${result}`;
}

/**
 * The addendum to the mission text for such a client: the <CLIENT_*> placeholder values, the same keys as for Claude
 * (./claude/mission.js). The rules under GUARDS are the ones a Claude Code track has. It takes no context: such a track
 * never runs as a cloud session here.
 * @param {{ scripts: string, saver: string }} o scripts: how it writes files, a sentence; saver: who saves its final message
 */
function missionAddendum({ scripts, saver }) {
  // The one list of what a track may run (lib/pushGuard.js AGENT_QUEUE_COMMANDS), as words.
  const commands = require('./claude/mission.js').allowedQueueCommands().join(', ');
  return {
    template: {
      SCRIPTS: ` ${scripts}`,
      AUTOLOAD: '',
      READING: [
        '- Read in excerpts: search first (`rg -n`), then only the lines you need. Never whole large files twice.',
        '- Keep command output short. At most one slow command (`heavy`, `gates`, `test`) at a time; no sleep or poll loops.',
        '- Run `ravenseat gates` and `heavy` to their end. On a `RUNNING` line, run its `Next:` command; never end the run',
        '  while a test of yours still runs.',
      ].join('\n'),
      CONTEXT_CAP: '**When your context is nearly full**',
      GUARDS: [
        '- Never `git push`, and never download or install (`curl`, `wget`, `npm install`, `npx` of a package that is not',
        '  here): use "Tools here" or name it in the report.',
        `- The queue commands you may run: \`${commands}\`.`,
        '  Never `merge`, `set`, other `edit`, `approve`, `resolve`, `undo`, `--allow-guard`, `--force` or `--by owner`.',
        '- Never write `queue.json`, `gate-evidence.json` or another file of the queue, and never read a private path.',
        '- A `ravenseat` call stands alone with literal arguments: no `$VAR`, `cd`, `#`, `&&` or `>`.',
      ].join('\n'),
      ASK_BLOCKING: '; a question that blocks the whole track goes in the report too,\n  then stop with status=PARTIAL',
      EVIDENCE_GUARD: '',
      REPORT_WITH: `, which your final message repeats in full: ${saver} saves that message as the report`,
      INSTRUCTIONS_FILE: '',
    },
    readExcerpts: '',
    newWorkWrite: '',
    // Not the words of the Claude addendum: hostDispatch.test.ts tells the clients apart by this line.
    reportOutside: 'if you need to, take the steps in "A file you need but do not own" in the protocol.',
    // The other lines of the end checklist (missionText.js missionChecklist) are the ones every track gets.
    checklist: {
      result:
        `- [ ] Your final message is the whole track-result.md, the RESULT line first (${saver} saves it as the report); owner questions registered with \`ravenseat question\`.`,
    },
  };
}

module.exports = { roleText, places, attemptOf, attemptSentence, missionAddendum };
