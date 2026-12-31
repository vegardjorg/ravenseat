// =============================================================
// storeRegisterScan.mjs: the scan and the trust checks of the data folder register (lib/store/families.js), as plain
// Node (PRECHECK-REGISTER-1). One code for both users, so they cannot disagree:
//   - scripts/precheck-guards.mjs (every precheck that changed the orchestrator, and `npm run test:guards`): it took about
//     60 s as a vitest run of storeRegister.test.ts, most of it vitest's start;
//   - tests/orchestrator/lib/__tests__/storeRegister.test.ts, which also tests these functions on fixtures.
// It reads the repo it lies in. It loads the register and the guards when imported, so precheck-guards.mjs imports it
// only when the check runs.
// =============================================================
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);
const FAM = require('../../plugin/scripts/orchestrator/lib/store/families.js');
const QS = require('../../plugin/scripts/orchestrator/lib/queueShare.js');
const WG = require('../../plugin/scripts/orchestrator/lib/writeGuard.js');
const AW = require('../../plugin/scripts/orchestrator/lib/awayMode.js');
const AA = require('../../plugin/scripts/orchestrator/lib/approval/spend.js');
const GT = require('../../plugin/scripts/orchestrator/lib/gateTemp.js');
export const ORCH = path.resolve(path.dirname(SELF), '..', '..', 'plugin', 'scripts', 'orchestrator');

/** The script files under the orchestrator folder (tests and node_modules left out). */
function scripts(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__tests__' || e.name === 'node_modules' || e.name === 'demo-data') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scripts(p, out);
    else if (/\.(?:m?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Every orchestrator script with its text: [{ file, text }]. A folder or file that cannot be read throws. */
export const readScripts = () => scripts(ORCH).map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));

// A data folder path with a literal name: the cli's FOLDER (also QUEUE_FOLDER and the board's REAL.FOLDER), a dataDir or
// dataFolder variable, or a dataFolder() call of any module.
// Any name, with or without an extension, in single or double quotes.
export const DATA_JOIN = /path\.join\(\s*(?:QUEUE_FOLDER|REAL\.FOLDER|FOLDER|dataDir|dataFolder|(?:[A-Za-z_]+\.)?dataFolder\(\))\s*,\s*['"]([^'"/]+)['"]/g;

// ---- DATA-GUARD-1: every data folder file the queue writes carries a trust mark ----------------------------------------
// Four times a task added a trusted state file to the data folder without the write guard (claim-cache.json,
// prepush-evidence.json, permissions-deny-managed.json, push-chat-word.json), and a reviewer found it. Now the register says
// for each family who may write it with the file tools (lib/store/families.js `trust`), and this test fails closed:
//   - a file the code names in the data folder that the register does not know, or whose family has no mark;
//   - a family marked track-denied whose files (or folder) lib/writeGuard.js PROTECTED does not deny;
//   - a PROTECTED entry that denies no track-denied family (the two lists drift).
//   - an owner-record family whose owner module does not close the file by a real guard call (no text mention counts).
// Seen writes: path.join(<data folder>, '<name>') with any name, extensionless too (DATA_JOIN); path.join(<data folder>,
// <CONST> | <alias>.<CONST>) with the constant read from its `const <CONST> = '<name>'` or family('<f>').file (DATA_JOIN_CONST);
// every quoted file name ('<name>.json', .jsonl, .key, .spent, .md, .log) in the scripts; a .mjs or .cjs name held in an
// upper-case constant (STATE_SCRIPT_CONST, GUARD-SCAN-FIX-1); and every `const <X>_DIR = '<name>'`.
// A name that lives elsewhere is in ELSEWHERE with where; a generic name is excused only in the files listed with it, so
// the same name written at the top of the data folder by another script still fails.
// Known gaps (forms the scan cannot see; a reviewer checks them by hand): a template-literal name (merge-state-${id}.json,
// covered by the RegExp matchers of public families); a name held in a lowercase variable (path.join(dataFolder, name) in
// lib/tidy.js, queue-board.mjs, queue-takeover.mjs: they walk names the register already lists); a name of another
// extension (.txt, .html) quoted outside a data folder join.
/** A quoted state or text file name anywhere in a script (r1: .md and .log too). */
const STATE_NAME = /['"]([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:json|jsonl|key|spent|md|log))['"]/g;
/**
 * GUARD-SCAN-FIX-1: a code file the queue writes into the data folder (statusline-run.mjs, B7-UPGRADE-SIMPLIFY) is a
 * .mjs or .cjs name held in a constant (`const TRAMPOLINE = 'statusline-run.mjs'`). Only that form: a quoted module
 * name in a require, an import or a spawn path is the plugin's own code, not a state file, so it is not scanned.
 */
const STATE_SCRIPT_CONST = /\bconst\s+[A-Z][A-Z0-9_]*\s*=\s*['"]([A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:mjs|cjs))['"]/g;

/** The quoted state file names of one script text: STATE_NAME, and a .mjs/.cjs name held in a constant. Pure. */
export function quotedStateNames(text) {
  return [...[...text.matchAll(STATE_NAME)].map((m) => m[1]), ...[...text.matchAll(STATE_SCRIPT_CONST)].map((m) => m[1])];
}
/** A folder name constant (`const SPENT_DIR = 'owner-said-spent'`). */
const DIR_CONST = /\bconst\s+[A-Z0-9_]*(?:DIR|FOLDER)[A-Z0-9_]*\s*=\s*['"]([A-Za-z0-9_.-]+)['"]/g;
/** A data folder join whose name is a constant: path.join(FOLDER, PLAN_FILE) or path.join(FOLDER, GC.FOLDER). */
const DATA_JOIN_CONST = /path\.join\(\s*(?:QUEUE_FOLDER|REAL\.FOLDER|FOLDER|dataDir|dataFolder|(?:[A-Za-z_]+\.)?dataFolder\(\))\s*,\s*(?:([A-Za-z_$][\w$]*)\.)?([A-Z][A-Z0-9_]*)\s*[,)]/g;

/** A script's path relative to the orchestrator folder, with forward slashes. */
const relOf = (file) => path.relative(ORCH, file).split(path.sep).join('/');

/**
 * The value of a constant a data folder join names: a literal (`const X = '<name>'`) or a register name
 * (`const X = family('<f>').file`), read in the script itself, or in the module `alias` (or a destructured require) loads.
 * Null when it cannot be read: the join then fails the check (fail closed).
 */
export function resolveConst(text, file, alias, name) {
  const defIn = (src) => {
    const lit = new RegExp(`\\bconst\\s+${name}\\s*=\\s*['"]([^'"]+)['"]`).exec(src);
    if (lit) return lit[1];
    const fam = new RegExp(`\\bconst\\s+${name}\\s*=\\s*[\\w.]*family\\(\\s*['"]([^'"]+)['"]\\s*\\)\\.(file|dir)\\b`).exec(src);
    if (fam) return FAM.family(fam[1])[fam[2]] ?? null;
    return null;
  };
  // A relative spec from the script's folder, or from the orchestrator folder (the cli's require is made there).
  const load = (spec) => {
    if (!spec.startsWith('.')) return null;
    for (const p of [path.resolve(path.dirname(file), spec), path.resolve(ORCH, spec)]) if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
    return null;
  };
  // Every module the specs load, in order; the first that defines the constant wins (an alias may be reused per function).
  const fromSpecs = (re) => {
    for (const m of text.matchAll(re)) {
      const src = load(m[1]);
      const v = src ? defIn(src) : null;
      if (v) return v;
    }
    return null;
  };
  if (!alias) return defIn(text) ?? fromSpecs(new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)`, 'g'));
  const a = alias.replace(/\$/g, '\\$');
  return (
    fromSpecs(new RegExp(`\\b(?:const|let|var)\\s+${a}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)`, 'g')) ??
    fromSpecs(new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?${a}\\s+from\\s+['"]([^'"]+)['"]`, 'g'))
  );
}

/**
 * Quoted file names that are not in the data folder, and where they are. A new one is a decision: add it here or a family.
 * A plain text: a name that can never be a data folder state file (a project, plugin or Claude Code file). [where, files]:
 * a generic name, excused only in those scripts (relative to plugin/scripts/orchestrator), so the same name written at
 * the top of the data folder by another script still fails.
 */
export const ELSEWHERE = {
  'package.json': 'project file', 'package-lock.json': 'project file', 'npm-shrinkwrap.json': 'project file', 'tsconfig.json': 'project file',
  'biome.json': 'project file (checks scan)', 'dprint.json': 'project file (checks scan)', 'knip.json': 'project file (checks scan)', 'renovate.json': 'project file (checks scan)',
  'captainhook.json': ['a project hook-tool file the merge stops on (lib/mergeGuard.js MERGE_STOP_EXTRA)', ['lib/mergeGuard.js']],
  'composer.json': 'project file (lockfiles)', 'lerna.json': 'project file (workspaces)', 'nx.json': 'project file (workspaces)', 'project.json': 'project file (workspaces)', 'turbo.json': 'project file (workspaces)',
  'queue.config.json': 'the project config in the tree', 'failure-classes.json': 'docs/queue in the tree', 'failure-rules.json': 'docs/queue in the tree',
  'plugin.json': 'the plugin', 'marketplace.json': 'the plugin', 'hooks.json': 'the plugin', 'packs.json': ['the plugin (review-packs)', ['lib/reviewPacks.js']], 'pebble.json': ['the plugin (demo-data)', ['lib/demoMode.js']],
  'settings.queue.json': 'the plugin', 'queue.config.example.json': 'the plugin', 'pin-local.json': ['the plugin install folder', ['cli/pinLocal.mjs', 'lib/pluginInstall.js']],
  'installed_plugins.json': 'the Claude Code user folder', 'known_marketplaces.json': 'the Claude Code user folder', 'keybindings.json': 'the Claude Code user folder',
  'settings.json': 'Claude Code settings', 'settings.local.json': 'Claude Code settings', 'managed-settings.json': 'Claude Code managed settings', 'mcp_config.json': ['a client config (antigravity)', ['lib/clients/antigravity/facts.js']],
  'run.json': ['inside an audit run folder (family audit), or <prompt>.run.json in a review package folder (lib/reviewerStart.js)', ['cli/audit.mjs', 'queue-board/data/securityAudit.mjs', 'lib/reviewerStart.js']], 'units.json': ['inside an audit run folder (family audit)', ['cli/audit.mjs', 'queue-board/data/securityAudit.mjs']],
  'findings.json': ['inside an audit run folder (family audit)', ['cli/audit.mjs', 'queue-board/data/securityAudit.mjs']], 'log.jsonl': ['inside an audit run folder (family audit)', ['cli/audit.mjs']],
  'report.md': ['inside an audit run folder (cli/audit.mjs) or a track scratchpad (lib/logic/resume.js), or its copy inside mission/tracks/<id>/ (family missions, lib/scratchRoots.js)', ['cli/audit.mjs', 'lib/logic/resume.js', 'lib/scratchRoots.js']],
  'sealed.json': ['inside gate-evidence.d (family gate-evidence-runs)', ['lib/gateEvidence.js']], 'notes.json': ['inside gate-evidence.d (family gate-evidence-runs)', ['lib/gateEvidence.js']],
  'findings-check.md': ['inside adv-review/<id>/ (family adv-review)', ['lib/advVerify.js']],
  'costs.jsonl': ['inside xreview/ (family xreview)', ['cli/xreview.mjs']], 'tasks.json': ['a folder of cli/issues.mjs', ['cli/issues.mjs']], 'poll.json': ['inside issues/ (family issues, ISSUES-POLL-1)', ['lib/githubIssues.js']], 'issue-store.json': ['inside issues/ (family issues)', ['lib/issueStore.js']], 'issue-checks.json': ['inside issues/ (family issues)', ['lib/issueCheck.js']], 'index.json': ["the demo board's own data folder (lib/demoMode.js)", ['lib/demoMode.js']],
  'progress.json': ['a gate queue slot in the temp folder (lib/gateQueue.js)', ['lib/gateQueue.js']], 'question.json': ['a temp folder (lib/awayMode.js registerQuestion)', ['lib/awayMode.js']],
  'task.json': ['a temp folder (cli/kickstart.mjs, cli/reviewItem.mjs)', ['cli/kickstart.mjs', 'cli/reviewItem.mjs']], 'results.json': ["vitest's cache under node_modules/.vite (lib/deltaClass.js)", ['lib/deltaClass.js']],
  'ravenseat-plugin.json': "a user's plugin folder, .ravenseat/hooks/<name>/ in the project",
  'index.mjs': ["a user's plugin folder, .ravenseat/hooks/<name>/ in the project (plugins new)", ['lib/pluginCreate.js']],
  'linear-sync.json': ['the older sample linear-sync\'s link file, .ravenseat/hooks/ in the project (lib/controlFiles.js SYNC_FILES)', ['lib/controlFiles.js']],
  'jira-sync.json': ['the older sample jira-sync\'s link file, .ravenseat/hooks/ in the project (lib/controlFiles.js SYNC_FILES)', ['lib/controlFiles.js']],
  'plugins.md': ['docs/queue of the plugin (named in the text for Claude)', ['lib/pluginCreate.js']], 'user-hooks.md': ['docs/queue of the plugin (named in the text for Claude)', ['lib/pluginCreate.js']],
  // r1: .md and .log names. The project's instruction and doc files can never be a data folder state file.
  'README.md': 'a project doc', 'readme.md': 'a project doc (lib/deltaClass.js docs list)', 'CHANGELOG.md': 'a project doc', 'changelog.md': 'a project doc (lib/deltaClass.js docs list)',
  'install.md': 'a project doc (lib/deltaClass.js docs list)', 'architecture.md': 'a project doc (lib/deltaClass.js docs list)', 'contributing.md': 'a project doc (lib/deltaClass.js docs list)',
  'CLAUDE.md': 'an instruction file', 'CLAUDE.local.md': 'an instruction file', 'CLAUDE.queue.md': 'an instruction file', 'claude.queue.md': 'an instruction file',
  'AGENTS.md': 'an instruction file', 'agents.md': 'an instruction file', 'AGENTS.override.md': 'an instruction file (Codex)', 'agents.override.md': 'an instruction file (Codex)', 'GEMINI.md': 'an instruction file', 'gemini.md': 'an instruction file', 'ORCHESTRATOR.md': 'an instruction file (antigravity setup)',
  'MEMORY.md': "Claude Code's auto-memory index", 'SKILL.md': 'a skill folder of the plugin', 'mission-template.md': 'docs/queue in the tree',
  'stack.md': 'docs/queue/catalog in the tree', 'reuse.md': 'docs/queue/catalog in the tree',
  // A track's scratchpad and a review package folder: generic names, so each is excused only in the scripts that use it.
  'track-result.md': ['a track scratchpad, or its copy inside mission/tracks/<id>/ (family missions, lib/scratchRoots.js)', ['cli/ask.mjs', 'cli/draftResult.mjs', 'lib/clients/antigravity/index.js', 'lib/clients/shared.js','lib/logic/attempt.js', 'lib/logic/resume.js', 'lib/scratchRoots.js', 'lib/tidy.js', 'lib/trackLauncher.js']],
  'manifest.json': ["in the owner's backup repo and its clone, backup-repo/ (family backup-repo, lib/backup.js)", ['lib/backup.js']],
  'gates.log': ['a track scratchpad (cli/draftResult.mjs --log default)', ['cli/draftResult.mjs']],
  'judgement.json': ["a track scratchpad, read beside the track's report (cli/merge/receive.mjs)", ['cli/merge/receive.mjs']],
  'bundle.md': ['an ask bundle in the scratchpad (cli/ask.mjs)', ['cli/ask.mjs']],
  'context-pack.md': ['a track scratchpad (lib/contextPack.js)', ['lib/contextPack.js']],
  'queue-track-fill.md': ['the scratchpad (cli/run.mjs)', ['cli/run.mjs']], 'queue-common.md': ['the scratchpad (cli/run.mjs)', ['cli/run.mjs']],
  '00-package.md': ['a review package folder', ['cli/merge/receive.mjs', 'cli/run.mjs', 'lib/deltaReview.js']], 'mission.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'diff-index.md': ['a review package folder', ['lib/deltaReview.js', 'lib/reviewIndex.js']], 'trackReply.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'trackReport.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']], 'previous-findings.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'previous-gate.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'callers.md': ['a review package folder', ['cli/merge/receive.mjs', 'lib/deltaReview.js']],
  'pulse-checklist.md': ['docs/ of the plugin (lib/rescuePulse.js CHECKLIST)', ['lib/rescuePulse.js']],
  'reviewer-web-checkpoints.md': ['docs/ of the plugin (lib/logic/results.js WEB_CHECKPOINTS)', ['lib/logic/results.js']],
  'testRuns.log': ['a retired settings key, no file (lib/queueConfig.js)', ['lib/queueConfig.js']],
  'x.md': ['a probe mission name, no file (cli/batch.mjs)', ['cli/batch.mjs']], 'x.log': ['a probe path for git check-ignore, no file (cli/gates/gateLogs.mjs)', ['cli/gates/gateLogs.mjs']],
  'a.md': ['an example in a comment (lib/taskDescription.js)', ['lib/taskDescription.js']], '2026-11.md': ['an example in a comment (lib/store/index.js)', ['lib/store/index.js']],
  'prompt-A-4.md': ['an example in a comment (lib/logic/select.js)', ['lib/logic/select.js']], 'prompt-A-4-r2.md': ['an example in a comment (lib/logic/select.js)', ['lib/logic/select.js']],
  // GUARD-SCAN-FIX-1: .mjs/.cjs names in a constant that are the plugin's own scripts, not data folder files.
  'queue.mjs': ['a plugin script the cloud setup runs (cli/cloud.mjs)', ['cli/cloud.mjs']], 'gates.mjs': ['the plugin gate script (lib/gateBudget.js OWN_SOURCE)', ['lib/gateBudget.js']],
  // AG-HOST-SETUP-1 r3: inside the antigravity/ folder (family antigravity-package, dir only, so a project install.json stays free).
  'PORT-NOTES.md': ['inside antigravity/build/ (family antigravity-package)', ['lib/clients/antigravity/packageBuild.js']],
  'install.json': ['inside antigravity/backups/<id>/ (family antigravity-package), or ~/.ravenseat, the record of install.mjs --user (scripts/userInstall.mjs)', ['lib/clients/antigravity/packageBuild.js', 'lib/pluginInstall.js']],
  // CODEX-HOST-SETUP-1 r1: inside the codex/ folder (family codex-setup, dir only, so a project apply.json stays free).
  'apply.json': ['inside codex/backups/<id>/ (family codex-setup)', ['lib/clients/codex/setupApply.js']],
  'sandbox.json': ['inside codex/ (family codex-setup): does the Codex sandbox start here', ['lib/clients/codex/index.js']],
  'opencode.json': ["OpenCode's settings file in the project, only named (a protected path)", ['lib/clients/opencode/index.js', 'lib/clients/table.js']],
  // AGY-OWNER-APP-1: read only, Antigravity's own conversation files under .gemini in the user's home folder.
  'transcript_full.jsonl': ["Antigravity's conversation folder in the user's home", ['lib/clients/antigravity/session.js']], 'transcript.jsonl': ["Antigravity's conversation folder in the user's home", ['lib/clients/antigravity/session.js']],
  'limit.json': ["read only: a machine's folder in the user's home, ~/.ravenseat/machines/<name>/ (the plugin machines writes it)", ['lib/machineShare.js']],
  // RECEIVE-REGRESS-FAST-1: read only, from the project's scripts/ folder.
  'slow-e2e.json': ["the project's list of slow test files, scripts/slow-e2e.json (lib/testRegression.js)", ['lib/testRegression.js']],
  // HOST-REV-1: the ends of <prompt>.state.json, .stop.json and .answer.md, beside a helper's prompt in the scratchpad.
  'state.json': ['a review package folder or the scratchpad', ['lib/reviewerStart.js']], 'stop.json': ['a review package folder or the scratchpad', ['lib/reviewerStart.js']], 'answer.md': ['the scratchpad (the triage answer)', ['lib/reviewerStart.js']],
};
/** Folder name constants that are not a folder at the top of the data folder, and the scripts that hold them. */
export const ELSEWHERE_DIRS = {
  RAVENSEAT_PLUGIN_DIR: ['the name of an environment variable, no folder (lib/userHooks.js DIR_ENV)', ['lib/userHooks.js']],
  '.ravenseat': 'the project tree', 'changelog.d': 'the project tree', diffs: ['a review package folder (lib/reviewIndex.js)', ['lib/reviewIndex.js']],
  failed: ['inside .journal (family journal)', ['lib/store/index.js']], fast: ['the gate queue in the temp folder', ['lib/gateQueue.js']],
  receive: ['the gate queue in the temp folder', ['lib/gateQueue.js']], waiting: ['the gate queue in the temp folder', ['lib/gateQueue.js']],
  memory: ['the session transcript folder', ['lib/approval/spend.js']],
  projects: ['the gate queue in the temp folder, one summary per project (PROJECTS-GLANCE-1)', ['lib/projectsGlance.js']],
};

/** Is `name`, seen in script `where`, excused by an ELSEWHERE table? */
export function excused(table, name, where) {
  if (!Object.hasOwn(table, name)) return false;
  const e = table[name];
  return typeof e === 'string' || e[1].includes(where);
}

/** The names of a data folder family that can be listed: its file (and .prev when it keeps one), its exact names, its folder. */
export function listed(f) {
  const files = [f.file, f.file && f.backup === 'prev' ? `${f.file}.prev` : null, ...f.match.filter((m) => typeof m === 'string')].filter(Boolean);
  return { files, dirs: f.dir ? [f.dir] : [] };
}

/** What is wrong with the trust marks; [] when nothing is. Fails closed: a name it cannot classify is a problem. */
export function trustProblems(list, guards, seen, classify) {
  const out = [];
  const marks = new Set(FAM.TRUST);
  for (const f of list) {
    if (f.root !== 'data') continue;
    if (!marks.has(String(f.trust))) {
      out.push(`${f.name}: no trust mark (${FAM.TRUST.join(' | ')})`);
      continue;
    }
    if (f.trust !== 'track-denied') continue;
    if (f.match.some((m) => m instanceof RegExp)) out.push(`${f.name}: track-denied with a pattern; name its files exactly so the guard can be checked`);
    const { files, dirs } = listed(f);
    for (const n of files) if (!guards.some((g) => g.re.test(n))) out.push(`${n} (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`);
    for (const d of dirs) if (!guards.some((g) => g.dir?.test(d))) out.push(`${d}/ (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`);
  }
  for (const s of seen) {
    const f = s.isDir == null ? (classify(s.name, false) ?? classify(s.name, true)) : classify(s.name, s.isDir);
    if (!f) out.push(`${s.name} (${s.where}): written in the data folder but not in the register; add a family with a trust mark`);
    else if (!marks.has(String(f.trust))) out.push(`${s.name} (${s.where}): its family ${f.name} has no trust mark`);
  }
  return [...new Set(out)];
}

// ---- owner-record: closed by a real guard call, never by a text mention (r1, security M1) ------------------------------
/** A data folder for the guard calls (no file is written). */
export const DG_FOLDER = path.resolve(path.sep, 'tmp', 'ravenseat-dg', 'q');

/**
 * The only modules that close an owner record, each with the call that proves it for one name. Any other owner fails.
 *   lib/awayMode.js     guardsFile(<data folder>/<name>) names the file (hook-write-guard.mjs denies it: rule away-file)
 *   lib/approval/spend.js  the folder is its SPENT_DIR and ownerRecordWriteFinding asks for a file in it (rule
 *                          owner-record-write; the hook denies it to every agent)
 */
export const OWNER_CHECKS = {
  'lib/awayMode.js': (n, isDir) => !isDir && Boolean(AW.guardsFile(path.join(DG_FOLDER, n), DG_FOLDER)),
  'lib/approval/spend.js': (n, isDir) =>
    isDir && n === AA.SPENT_DIR && AA.ownerRecordWriteFinding({ filePath: path.join(DG_FOLDER, n, 'k'), folderOf: () => DG_FOLDER })?.rule === 'owner-record-write',
};
/** Owner-record names the owner module does not close yet, each with its finding. A closed one must leave this list. */
export const KNOWN_OWNER_GAPS = {
  'queued-asks.json.prev': 'lib/awayMode.js GUARDED_NAME misses the .prev copy (PL-FINDING-188, DATA-GUARD-2)',
};

/** What is wrong with the owner-record families; [] when nothing is. Fails closed: an owner without a check is a problem. */
export function ownerProblems(list, checks, gaps = KNOWN_OWNER_GAPS) {
  const out = [];
  for (const f of list) {
    if (f.root !== 'data' || f.trust !== 'owner-record') continue;
    if (f.share !== 'never') out.push(`${f.name}: an owner record is never shared (share "never")`);
    const check = typeof f.owner === 'string' && Object.hasOwn(checks, f.owner) ? checks[f.owner] : null;
    if (!check) {
      out.push(`${f.name}: owner ${String(f.owner)} closes no owner record by a guard call (only ${Object.keys(checks).join(', ')})`);
      continue;
    }
    const { files, dirs } = listed(f);
    for (const n of files) if (!check(n, false) && !Object.hasOwn(gaps, n)) out.push(`${n} (${f.name}): ${f.owner} does not close it`);
    for (const d of dirs) if (!check(d, true)) out.push(`${d}/ (${f.name}): ${f.owner} does not close it`);
  }
  return out;
}

/** PROTECTED entries that deny no track-denied family (the register and the write guard drifted apart). */
export function protectedProblems(list, guards) {
  const denied = list.filter((f) => f.root === 'data' && f.trust === 'track-denied').map(listed);
  return guards
    .filter((g) => !denied.some(({ files, dirs }) => files.some((n) => g.re.test(n)) || (g.dir != null && dirs.some((d) => g.dir.test(d)))))
    .map((g) => `PROTECTED ${g.re} denies no track-denied family`);
}

/** Where the register's share "never" and the never-share list (lib/queueShare.js includeProblem) disagree on a file name. */
export function shareProblems(list, includeProblem) {
  const out = [];
  for (const f of list) {
    if (f.root !== 'data') continue;
    for (const n of [f.file, ...f.match.filter((m) => typeof m === 'string')].filter(Boolean)) {
      const refusal = includeProblem(n);
      if (f.share === 'never' && !/can never be shared/.test(String(refusal ?? ''))) out.push(`${n} (${f.name}): share "never" but lib/queueShare.js does not refuse it`);
      if (refusal && f.share !== 'never') out.push(`${n} (${f.name}): lib/queueShare.js refuses it but the register does not say share "never"`);
    }
  }
  return out;
}

/** ELSEWHERE entries that no longer hold: the name left the code (or a script listed with it), or is a family now. */
export function elsewhereProblems({ quoted, dirConsts }) {
  const out = [];
  for (const [label, table, found, isDir] of [
    ['ELSEWHERE', ELSEWHERE, quoted, false],
    ['ELSEWHERE_DIRS', ELSEWHERE_DIRS, dirConsts, true],
  ])
    for (const [n, e] of Object.entries(table)) {
      if (!found.has(n)) out.push(`${n} is no longer in the code; drop it from ${label}`);
      if (FAM.classify(n, isDir)) out.push(`${n} is a data folder family; drop it from ${label}`);
      if (typeof e !== 'string') for (const w of e[1]) if (!found.get(n)?.has(w)) out.push(`${w} no longer names ${n}; drop it from ${label}`);
    }
  return out;
}

/** Every data folder name the scripts name: the joins (literal and constant), the quoted file names and the folder constants. */
export function seenInCode(texts = readScripts()) {
  const seen = [];
  const quoted = new Map();
  const dirConsts = new Map();
  const unresolved = [];
  const note = (m, k, where) => m.set(k, (m.get(k) ?? new Set()).add(where));
  let joins = 0;
  let constJoins = 0;
  for (const { file, text } of texts) {
    const where = relOf(file);
    for (const m of text.matchAll(DATA_JOIN)) {
      joins++;
      seen.push({ name: m[1], isDir: null, where });
    }
    for (const m of text.matchAll(DATA_JOIN_CONST)) {
      constJoins++;
      const name = resolveConst(text, file, m[1], m[2]);
      if (name) seen.push({ name, isDir: null, where });
      else unresolved.push(`${m[1] ? `${m[1]}.` : ''}${m[2]} (${where})`);
    }
    for (const name of quotedStateNames(text)) {
      note(quoted, name, where);
      if (!excused(ELSEWHERE, name, where)) seen.push({ name, isDir: false, where });
    }
    for (const m of text.matchAll(DIR_CONST)) {
      note(dirConsts, m[1], where);
      if (!excused(ELSEWHERE_DIRS, m[1], where)) seen.push({ name: m[1], isDir: true, where });
    }
  }
  return { seen, quoted, dirConsts, joins, constJoins, unresolved };
}

/** Names the scan must find: without them it would pass on nothing. */
const MUST_SEE = ['claim-cache.json', 'prepush-evidence.json', 'permissions-managed.json', 'permissions-deny-managed.json', 'gate-budget-runs.jsonl', 'instructions-plan.md', 'clean-gate', 'wave-active', 'statusline-run.mjs'];

/** Everything wrong with the register against the code, the write guard, the owner modules and the never-share list; [] when nothing is. */
export function storeRegisterProblems(texts = readScripts()) {
  const register = FAM.all();
  const scan = seenInCode(texts);
  const out = [];
  if (!(scan.joins > 20 && scan.constJoins > 15 && scan.quoted.size > 120))
    out.push(`the scan finds too few names (${scan.joins} joins, ${scan.constJoins} constant joins, ${scan.quoted.size} quoted names)`);
  for (const n of MUST_SEE) if (!scan.seen.some((s) => s.name === n)) out.push(`the scan no longer sees ${n}`);
  // Fail closed: a constant join the scan cannot read could hide a new state file.
  for (const u of scan.unresolved) out.push(`${u}: name the file with a literal const or family(<name>).file, so the scan can read it`);
  return [
    ...out,
    ...trustProblems(register, WG.PROTECTED, scan.seen, FAM.classify),
    ...protectedProblems(register, WG.PROTECTED),
    ...ownerProblems(register, OWNER_CHECKS),
    ...shareProblems(register, QS.includeProblem),
    ...elsewhereProblems(scan),
  ];
}

/**
 * storeRegisterProblems, once per gate run. A precheck that changed a guard file starts precheck-guards.mjs twice (its
 * own entry, then through `npm run test:guards`). gates.mjs gives the commands of one run a temp folder of their own
 * (lib/gateTemp.js), so a green check leaves a mark there, named by the hash of all it read (the scripts and this file),
 * and the second start finds it. Outside such a folder, on any changed byte, and after a red check, it runs.
 * @param {{ texts?: { file: string, text: string }[], tmp?: string, check?: typeof storeRegisterProblems }} [io] for a test
 * @returns {{ problems: string[], reused: boolean }}
 */
export function storeRegisterOnce({ texts = readScripts(), tmp = os.tmpdir(), check = storeRegisterProblems } = {}) {
  let mark = null;
  if (path.basename(tmp).startsWith(GT.PREFIX)) {
    const h = createHash('sha256').update(fs.readFileSync(SELF));
    for (const { file, text } of texts) h.update(JSON.stringify([file, text]));
    mark = path.join(tmp, `store-register-green-${h.digest('hex')}`);
    if (fs.existsSync(mark)) return { problems: [], reused: true };
  }
  const problems = check(texts);
  if (mark && !problems.length) {
    try {
      fs.writeFileSync(mark, '');
    } catch {
      // error-ignored: no mark, the next start runs the check again
    }
  }
  return { problems, reused: false };
}
