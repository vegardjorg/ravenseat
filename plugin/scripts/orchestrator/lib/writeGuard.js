// =============================================================
// writeGuard.js: the write guard for the queue's trusted state files (hook-write-guard.mjs, PreToolUse on
// Write|Edit|NotebookEdit). See docs/orchestration.md.
//
// Why: the gate evidence store (lib/gateEvidence.js) is what `ravenseat push-check` and `ravenseat receive` trust for "the gates were
// green on this sha", and queue.json / base-health.json are what ravenseat merge trusts for status and a red base. A queue
// agent writes them only through the CLI (gates.mjs, queue.mjs), never with the file tools. The hook makes a direct
// Write, Edit or NotebookEdit by a track or a review agent fail with a reason instead of relying on the mission text.
//
// Protected (PROTECTED):
//   - gate-evidence.json and its temporary files (gate-evidence.json.<n>.tmp), and every file under a gate-evidence.d
//     folder (the run files and their sealed list, EVIDENCE-LOCK-1), ANYWHERE: no track needs such a file.
//   - prepush-evidence.json and its temporary files, ANYWHERE (PREPUSH-1: only `ravenseat prepush` writes the record).
//   - queue.json, base-health.json, ci-health.json, git-surface.json, owner-log.json, catalog-accepted.json, direction-approved.json,
//     catalog-index.json, claim-cache.json, permissions-managed.json, permissions-deny-managed.json, owner-mark.key,
//     board.key, plugin-inbox.json, type-triggers.json, gate-budget-runs.jsonl, quarantine.json and secret-scan-ignore.json in the data folder only (a project may have its
//     own queue.json elsewhere); catalog-accepted.json also its .prev copy.
//   - every file under the issues folder directly under the data folder (ISSUES-POLL-GUARD-1: poll.json and the issue
//     bodies); a folder entry with anywhere: false denies only that folder under the data folder, never a project's own.
//   - The register (lib/store/families.js) marks each of them `trust: 'track-denied'`; storeRegister.test.ts fails when a
//     track-denied file is missing here (DATA-GUARD-1), so a new trusted state file cannot ship unguarded.
// Guarded agents: every subagent (owner decision B3, lib/agentGuard.js): track and track-d and the given types
// (trackGuard.queueAgentTypes(): the reviewers and helpers) always, any other agent type unless agentGuard.except names it
// or agentGuard.enabled is false. The orchestrator (no agent_type) is never stopped.
//
// Limits, on purpose: Bash can still write the files (the push guard and the tamper checks in gateEvidence.js cover the
// likely paths); this is a guard against mistakes and casual forgery, not a security boundary.
// Pure apart from the real path lookup (lib/pathKey.js). Tested in lib/__tests__/writeGuard.test.ts and pathKey.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
// Paths compared in one form (lib/pathKey.js, ARK-1 T4): the real path, case folded on win32 AND darwin.
const PK = require('./pathKey.js');

/**
 * The file names the guard protects: where, and what the denial says. `next` (GUARD-MSG-1) is the last line of the
 * denial: the one step a queue agent takes instead, as a command it may run or the place it writes the change, so the
 * next call is the right one instead of a guess (47 state-file denials in agents, 02.12-11.12).
 */
const PROTECTED = Object.freeze([
  // `dir`: also every file under a folder of that name (EVIDENCE-LOCK-1: the run folder gate-evidence.d holds the run
  // files, their sealed list, the open windows and the tamper notes; a forged run file is forged evidence).
  {
    re: /^gate-evidence\.json(?:\..*)?$/i, dir: /^gate-evidence\.d$/i, anywhere: true, what: 'the gate evidence store', how: 'only gates.mjs writes it (ravenseat gates)',
    next: 'ravenseat gates --precheck (it records the run; ravenseat receive reruns the quick gate on your delivered tip)',
  },
  { re: /^prepush-evidence\.json(?:\..*\.tmp)?$/i, anywhere: true, what: 'the pre-push record', how: 'only ravenseat prepush writes it', next: 'put a missing or red pre-push run in track-result.md; the orchestrator runs ravenseat prepush' },
  { re: /^git-surface-watched\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the watched git names', how: 'only gate and merge runs write it (lib/gitSurfaceBaseline.js watch)', next: 'put the git change in track-result.md' },
  {
    re: /^queue\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the queue', how: 'change it with the ravenseat commands (ravenseat report, ravenseat status ...)',
    next: 'read a task with ravenseat show <id>; put what should change in track-result.md, or ask with ravenseat question',
  },
  {
    re: /^base-health\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the base health', how: 'only ravenseat merge and the base gate write it',
    next: 'put a red base in track-result.md; the orchestrator\'s ravenseat merge records it',
  },
  {
    re: /^ci-health\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the CI verdict', how: 'only the CI watch writes it (ravenseat push-check --watch-ci and --ci-recheck)',
    next: 'put a red CI in track-result.md; the orchestrator runs ravenseat push-check --watch-ci',
  },
  {
    re: /^git-surface\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the accepted git baseline', how: 'only the owner changes it (ravenseat surface accept --by owner)',
    next: 'put the git change in track-result.md; the owner runs ravenseat surface accept',
  },
  {
    re: /^owner-log\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the owner log', how: 'only the queue commands record in it (ravenseat owner-log accept --by owner)',
    next: 'ask the owner with ravenseat question (every card field), or put it in track-result.md',
  },
  {
    re: /^catalog-accepted\.json(?:\.prev|\..*\.tmp)?$/i, anywhere: false, what: "the owner's record of the accepted design choices", how: 'only the owner accepts one (ravenseat catalog accept <id> --by owner)',
    next: 'propose the choice in track-result.md, or ask with ravenseat question',
  },
  // The approved project direction (lib/projectDirection.js): a written one would be the text wishes are assessed against.
  {
    re: /^direction-approved\.json(?:\.prev|\..*\.tmp)?$/i, anywhere: false, what: "the owner's record of the approved project direction", how: 'only the owner approves one (on the Issues page, or ravenseat direction approve --by owner)',
    next: 'propose the text in track-result.md, or ask with ravenseat question',
  },
  // The code index cache (lib/catalogIndex.js): a forged entry would put rows in other missions and review packages.
  {
    re: /^catalog-index\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the code index of the catalog', how: 'the queue builds it (ravenseat catalog find or index)',
    next: 'ravenseat catalog find <word> (it builds the index itself)',
  },
  // The claim readers' disk cache (lib/logic/conflicts.js, CLAIM-SSOT-1): a forged entry would make a task hold no files.
  {
    re: /^claim-cache\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the claim cache', how: 'only the queue\'s claim readers write it (lib/logic/conflicts.js)',
    next: 'nothing to write: the queue reads the claims itself; put a wrong claim in track-result.md',
  },
  // PUSH-CHAT-1: the read hint of the owner's chat push word (lib/pushBatch.js CHAT_WORD_FILE).
  { re: /^push-chat-word\.json(?:\..*\.tmp)?$/i, anywhere: false, what: "the owner's chat push word hint", how: 'only the push guard writes it (lib/pushBatch.js chatWordCheck)', next: 'nothing to write: the push guard reads the chat itself; put a push question in track-result.md' },
  // The record of the permission rules Ravenseat wrote (lib/permissionSync.js RECORD_NAME, PERM-5; PLF-28): setup --settings
  // removes only recorded rules, so an edited record would make it remove the owner's own allow rules.
  {
    re: /^permissions-managed\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the record of the permission rules Ravenseat wrote', how: 'only ravenseat setup --settings writes it',
    next: 'put the permission rule you need in track-result.md; the owner runs ravenseat setup --settings',
  },
  // The record of the deny rules setup added (setup.mjs denyRecordFile, HOOK-FAILCLOSED-1): setup --settings removes every
  // recorded deny rule it no longer ships, so an edited record would make it remove the owner's own deny rules.
  {
    re: /^permissions-deny-managed\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the record of the deny rules Ravenseat wrote', how: 'only ravenseat setup --settings writes it',
    next: 'put the deny rule you need in track-result.md; the owner runs ravenseat setup --settings',
  },
  // The status line trampoline (lib/upgradeFlow.js, B7-UPGRADE-SIMPLIFY): the statusLine setting runs it as code in the
  // owner's session, so a track that wrote it would run its own code there.
  {
    re: /^statusline-run\.mjs(?:\..*\.tmp)?$/i, anywhere: false, what: "the status line trampoline (it runs in the owner's status line)", how: 'only ravenseat setup writes it',
    next: 'put the change in track-result.md; the owner runs ravenseat setup --upgrade',
  },
  // DATA-GUARD-1: the register (lib/store/families.js) marks these track-denied, and storeRegister.test.ts fails on a
  // track-denied file this list does not deny. The key of the owner mark (lib/ownerMark.js): a written key would make the
  // next missions' marks ones the writer knows.
  {
    re: /^owner-mark\.key(?:\..*\.tmp)?$/i, anywhere: false, what: 'the key of the owner mark', how: 'the queue makes it once (lib/ownerMark.js)',
    next: 'nothing to write: put what you need from the owner in track-result.md, or ask with ravenseat question',
  },
  // The board's access key (lib/boardKey.js, BOARD-KEY-1): a written key is one the writer knows after the next restart.
  {
    re: /^board\.key(?:\..*\.tmp)?$/i, anywhere: false, what: "the board's key (board.key persistent)", how: 'only the board writes it (lib/boardKey.js)',
    next: 'nothing to write: put what you need from the owner in track-result.md, or ask with ravenseat question',
  },
  // The chat user who counts as the owner, per plugin (lib/pluginInbox.js, PLUGIN-INBOX-1). Reading it is not stopped, so it has only a hash of the pair code.
  {
    re: /^plugin-inbox\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the paired chat users (plugin-inbox.json)', how: 'only ravenseat plugins pair and the plugin reader write it (lib/pluginInbox.js)',
    next: 'nothing to write: ask the owner with ravenseat question',
  },
  // The owner's yes to a type that starts its own tasks (lib/typeTriggers.js): a written one would start a task nobody approved.
  {
    re: /^type-triggers\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the memory of the task types that make tasks', how: 'only the pulse and the board write it (lib/typeTriggers.js)',
    next: 'nothing to write: ask the owner with ravenseat question',
  },
  // QUEUE-BACKUP-1: where the queue's data is copied to. A changed address would send it somewhere else; a changed state would
  // stop the backup in silence; the clone is what the next one is built in.
  {
    re: /^backup(?:-state)?\.json(?:\..*\.tmp)?$/i, dir: /^backup-repo$/i, anywhere: false, what: 'part of the backup (the choice, the state or the clone)', how: 'only ravenseat backup and the backup itself write it (lib/backup.js)',
    next: 'nothing to write: ask the owner with ravenseat question',
  },
  // The gate budget history (lib/gateBudget.js BUDGET_LOG): forged rows would raise a gate's time budget.
  {
    re: /^gate-budget-runs\.jsonl(?:\..*\.tmp)?$/i, anywhere: false, what: 'the gate budget history', how: 'only gates.mjs writes it (ravenseat gates)',
    next: 'ravenseat gates --precheck (it records its own rows); put a slow gate in track-result.md',
  },
  // The test quarantine list (lib/quarantine.js): an entry changes what a gate proves, so only the owner adds one.
  {
    re: /^quarantine\.json(?:\..*\.tmp)?$/i, anywhere: false, what: "the owner's test quarantine list", how: 'only the owner adds an entry',
    next: 'put the flaky test in track-result.md; the owner decides on a quarantine',
  },
  // The owner's ignores for the secret scan (lib/repoSecretScan.js): an entry hides a finding from the scan.
  {
    re: /^secret-scan-ignore\.json(?:\..*\.tmp)?$/i, anywhere: false, what: "the owner's ignores for the secret scan", how: 'only the owner adds an ignore',
    next: 'put the secret scan finding in track-result.md; the owner decides on an ignore',
  },
  // cicd-RV55 (DATA-GUARD-1 review security L1): the GitHub post preview (lib/ghOutbound.js PREVIEW_FILE). The push guard
  // reads its visibility and targets for the owner's --post question, so a forged one would word that question.
  {
    re: /^outbound-preview\.json(?:\..*\.tmp)?$/i, anywhere: false, what: 'the preview of a GitHub post', how: 'only ravenseat gh writes it, in the main session (lib/ghOutbound.js)',
    next: 'put the GitHub post you propose in track-result.md; the orchestrator previews and the owner posts it',
  },
  // ISSUES-POLL-GUARD-1 (FIX-ISSUES-POLL-1 review H3): the issues folder directly under the data folder (the timer poll
  // file poll.json and the imported issue bodies, cli/issues.mjs; main session only). `re` matches no name (a folder
  // entry only); anywhere: false keeps a project's own issues/ folder free.
  {
    re: /(?!)/, dir: /^issues$/i, anywhere: false, what: 'part of the GitHub issues store (the poll file and the issue bodies)', how: 'only ravenseat issues writes it, in the main session (cli/issues.mjs)',
    next: 'put the issue finding in track-result.md; the orchestrator runs ravenseat issues',
  },
  // ADV-REVIEW-1: the state of the adversarial review and its folder (packages, answers, joint lists) directly under the
  // data folder: a changed one would move the reviewed commit, or put words in the list the orchestrator judges.
  {
    re: /^adv-review\.json(?:\..*\.tmp)?$/i, dir: /^adv-review$/i, anywhere: false, what: 'part of the external review (its state, a package or an answer)', how: 'only ravenseat xreview and the pulse write it, in the main session (lib/advReview.js)',
    next: 'put the review finding in track-result.md; the orchestrator runs ravenseat xreview',
  },
  // AG-HOST-SETUP-1 r2: the Antigravity package folder directly under the data folder (the build and the install backups
  // that undo copies back into the Antigravity folder, lib/clients/antigravity/packageBuild.js). `re` matches no name (a
  // folder entry only), so a project's own install.json or PORT-NOTES.md stays free.
  {
    re: /(?!)/, dir: /^antigravity$/i, anywhere: false, what: 'part of the Antigravity package (its build or an install backup)', how: 'only ravenseat setup --client antigravity writes it: an install only in the main session, while an agent with --dry builds the build folder again (lib/clients/antigravity/packageBuild.js)',
    next: 'put the change you propose to the Antigravity package in track-result.md; the orchestrator runs ravenseat setup --client antigravity',
  },
  // CODEX-HOST-SETUP-1 r1: the Codex setup folder directly under the data folder (backups/<id>/previous, the user's old
  // Codex hook file, and backups/<id>/apply.json, which undo restores from, lib/clients/codex/setupApply.js). A folder
  // entry only, so a project's own apply.json stays free.
  {
    re: /(?!)/, dir: /^codex$/i, anywhere: false, what: 'part of the Codex setup (a backup of the Codex hook file or its apply record)', how: 'only ravenseat setup --client codex --apply writes it, in the main session (lib/clients/codex/setupApply.js)',
    next: 'put the change you propose to the Codex hook setup in track-result.md; the orchestrator runs ravenseat setup --client codex',
  },
  // PLAN-COPY-1: the record of copied plans directly under the data folder: a forged one would make receive replace a plan
  // the task never copied. A folder entry only.
  {
    re: /(?!)/, dir: /^plans-copied$/i, anywhere: false, what: 'part of the record of copied plans', how: 'only ravenseat receive writes it (lib/planCopy.js)',
    next: 'nothing to write: put your plan files in <folder>/plans/ in your scratchpad; ravenseat receive copies them',
  },
]);

/** Always guarded, whatever the config says. */
const ALWAYS = ['track', 'track-d'];

const bare = (t) => (typeof t === 'string' && t ? t.replace(/^ravenseat:/, '') : null);

/** The file a Write, Edit or NotebookEdit call targets, or null. */
function targetPath(toolInput) {
  const ti = toolInput && typeof toolInput === 'object' ? toolInput : {};
  for (const k of ['file_path', 'notebook_path']) if (typeof ti[k] === 'string' && ti[k]) return ti[k];
  return null;
}

/**
 * The denial for one write, or null (let through).
 * @param {{ agentType: string|null, filePath: string, folder: string, guardedTypes?: Set<string>,
 *   agentGuard?: { enabled?: boolean, except?: string[], subagent?: boolean } }} x
 *   agentGuard: the setting (lib/agentGuard.js policyOf) and whether the payload came from a subagent; default: every
 *   subagent is guarded; platform: the case rule (lib/pathKey.js), default this process's; enabled: guards.stateFiles
 *   (default true). Friction: the deny stops a direct write the agent should make through the CLI; false lets it through
 *   and is a weakened guard (doctor reports it). It never opens queue.config.json: that is controlFiles.guard.
 * @returns {{ reason: string } | null}
 */
function assessWrite({ agentType, filePath, folder, guardedTypes = new Set(), agentGuard, platform = process.platform, enabled = true }) {
  const type = bare(agentType);
  if (!type || !filePath || enabled === false) return null;
  const AG = require('./agentGuard.js');
  const queueTypes = new Set([...ALWAYS, ...guardedTypes]);
  if (!AG.isGuarded(agentType, { queueTypes, policy: agentGuard ?? AG.DEFAULTS, subagent: agentGuard?.subagent })) return null;
  // Each form of the path (lib/pathKey.js readings and keys): as written and as Windows opens it, each with its own name
  // and as the file a link points at.
  const forms = PK.readings(filePath, [folder], { platform }).flatMap(([file, data]) => {
    const dataKey = data ? PK.key(data, { platform }) : null;
    return PK.keys(file, { platform }).map((k) => ({ k, dataKey }));
  });
  let hit = null;
  for (const { k, dataKey } of forms) {
    const name = path.posix.basename(k);
    const inFolder = dataKey != null && path.posix.dirname(k) === dataKey;
    const folders = path.posix.dirname(k).split('/');
    // ISSUES-POLL-GUARD-1: the first folder below the data folder, when the file sits under one (any depth), else null.
    const base = dataKey == null ? null : dataKey.endsWith('/') ? dataKey : `${dataKey}/`;
    const rel = base != null && k.startsWith(base) ? k.slice(base.length) : null;
    const top = rel != null && rel.includes('/') ? rel.split('/')[0] : null;
    hit = PROTECTED.find((p) => {
      if (p.re.test(name) && (p.anywhere || inFolder)) return true;
      if (p.dir == null) return false;
      // anywhere: a folder of that name at any depth; else only the folder directly under the data folder, so a project
      // folder of the same name elsewhere stays free.
      return p.anywhere ? folders.some((s) => p.dir.test(s)) : top != null && p.dir.test(top);
    });
    if (hit) break;
  }
  if (!hit) return null;
  return {
    reason:
      `Write guard: ${path.basename(filePath)} is ${hit.what}, which a queue agent never writes with the file tools; ${hit.how}. ` +
      'Report what you found in your report instead (a track\'s own gate runs are informational; ravenseat receive reruns them).' +
      `\nNext: ${hit.next}`,
  };
}

// windowsNames: lib/approval/spend.js and the tests read it from here.
module.exports = { PROTECTED, targetPath, windowsNames: PK.windowsNames, assessWrite };
