// =============================================================
// cli/tasks.mjs: the commands that create the queue and add tasks: init, mode, add and classify.
//
// init writes the data folder and an empty queue (never touches an existing one), mode reads or writes the lite/full
// mode, add takes one task, a list or a lite title (with the small-task guard, the batch queue and the plan links),
// and classify proposes (or with --execute sets) the project of tasks. task-checks (PLAN-1 / AUDIT-1) runs add's
// zero-token checks (lib/startChecks.js addCheckLines) over the open tasks without writing.
//
// new_files (PLAN-1, a task field): the owned files the task creates. add refuses an owned file that is not on the base
// branch and looks like a typo of one that is ("did you mean"), unless new_files (or "path (new)" in the text) marks it
// new; each new_files entry must also be in owned_files.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/liteMode.test.ts, queueSmall.test.ts, queueProposals.test.ts, queueBulk.test.ts (classify), fixLinks.test.ts
//   and the many tests that set up a queue with init and add.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  a, autoAcceptContext, autoAcceptIn, byName, checkExpect, CONFIG, CLI, die, edit, editLogged, FILE, FOLDER, FX, KK, L, lastEntry, LM, MIGR, P,
  missionMovedJson, missionMovedLine, moveLongMission, namedIds, positional, PR, queueBranchId, read, readPlans, restoreArchived, undoHint, val, values, withLock, write,
  require, startCheckLines, readMission, pathProbes, BASE, GIT_ROOT, MAIN_TREE, PLUGIN_BY, PLUGIN_STEP, SF,
} from './context.mjs';
import { highestMigr, logTime } from './tracks.mjs';
import { configSavedLine, guardWeakening, logWeakened } from './settings.mjs';
import { linkProblems, linkProblemsJson, linkWarningLine, printLinkWarning } from './taskLinksCheck.mjs';
import { missionFileRefused, rememberAdd, warningsAtAdd } from './taskEdit.mjs';
import { notBuildingLines } from './notBuilding.mjs';
import { issueArg } from './issues.mjs';
import { ignoreQueueFiles } from '../setup.mjs';
import { callerHints, expandOwnedGlobs, newPathsThatExist, ownTestFiles, takenIdHints } from './add.mjs';

// Loaded on first use (SPD-6): only `add` needs these, so init, mode and classify skip them. The paths stay static
// strings, so scripts/test-changed.mjs still follows them; require caches, so a second call costs a lookup.
const fsrc = () => require('./lib/findingSources.js');
// The task's short human summary (`description`): its stored form and the soft-limit WARNING (lib/taskDescription.js).
const desc = () => require('./lib/taskDescription.js');
// The checks before a task starts (PS-1..3): the size a D or D+ task lacks is stored as null (lib/startChecks.js).
const sc = () => require('./lib/startChecks.js');
// GRANT-FILTER-1: the time log event of an automatic grant (lib/autoAgreed.js), the same as edit --add-files writes.
const AA_FILES_GRANTED_EVENT = require('./lib/autoAgreed.js').FILES_GRANTED_EVENT;
// depends_on on another repo's task, `<repo>:<id>` (XREPO-DEP-1, lib/crossRepo.js).
const xr = () => require('./lib/crossRepo.js');
// PARK-DEP-CHECK-1: the parked-dependency check (lib/logic/validate.js), lazy like the others.
const PDC = () => require('./lib/logic/validate.js');

/**
 * Writes the .gitignore lines setup writes (setup.mjs ignoreQueueFiles), on every init: a data folder moved by hand after
 * the first one is ignored too. Does nothing outside a git repo. Never fails init: a .gitignore that cannot be written
 * only gives a line. Returns true when it changed the file.
 */
function ignoreDataFolder() {
  const r = ignoreQueueFiles(CONFIG.root, CONFIG, FOLDER);
  if (r?.failed) console.log(`Note: ${r.note}`);
  if (r?.added.length) console.log(`Added ${r.added.join(' ')} to .gitignore (local state, not for git).`);
  if (r?.removed.length) console.log(`Removed ${r.removed.join(' ')} from .gitignore (the share setting).`);
  return Boolean(r?.added.length || r?.removed.length);
}

/**
 * A fresh init on a repo without the default base branch (a repo on master): writes the current branch as baseBranch, or
 * every track would fail to start. A base branch the config names, or a default branch that exists, is left alone, so an
 * init on a feature branch does not make that branch the base. Never fails init: without an answer the default stays, and
 * ravenseat doctor names the missing branch.
 */
function pickBaseBranch() {
  const git = (...args) => spawnSync('git', args, { cwd: FOLDER, encoding: 'utf8' });
  try {
    const own = SF.parseJson(fs.readFileSync(KK.configFile(), 'utf8'));
    if (Object.hasOwn(own, 'baseBranch')) return;
    const head = git('symbolic-ref', '--short', '-q', 'HEAD');
    if (head.status !== 0) return; // not git, or a detached HEAD
    if (git('rev-parse', '--verify', '-q', `refs/heads/${CONFIG.baseBranch}`).status === 0) return;
    const branch = head.stdout.trim();
    if (!branch || branch === CONFIG.baseBranch) return;
    fs.writeFileSync(KK.configFile(), `${JSON.stringify({ ...own, baseBranch: branch }, null, 2)}\n`);
    console.log(`Base branch: ${branch} (there is no ${CONFIG.baseBranch} here; written to ${KK.configFile()}).`);
  } catch (e) {
    console.log(`Note: could not set the base branch (${e.message}); ravenseat doctor checks it.`);
  }
}

/** `ravenseat init` (the usage is at the top of queue.mjs). */
export function cmdInit() {
  // Creates the data folder and an empty queue with defaultLimits and the example project "example" (prefix EX-). An existing
  // queue is never touched, so init is safe to run several times.
  // The mode (lib/liteMode.js): --lite / --full write `mode` into queue.config.json, also for an existing queue. A FRESH
  // init (no queue yet) without a flag writes "lite" when the config has no `mode` of its own; an existing install is
  // never switched without a flag. Lite gets the project "tasks" (prefix T-) instead of "example".
  if (require('./lib/projectRoot.js').noProjectFolder())
    die('This folder is not under git yet, so there is no project to set up. The queue needs git: run "git init" and make a first commit, then run init again.');
  fs.mkdirSync(FOLDER, { recursive: true });
  const fresh = !fs.existsSync(FILE);
  const flagMode = a.includes('--lite') ? 'lite' : a.includes('--full') ? 'full' : null;
  if (a.includes('--lite') && a.includes('--full')) die('init takes --lite or --full, not both');
  const ownMode = LM.readOwnMode(KK.configFile());
  // A new project: no queue yet and no mode of its own. Its first mode (lite by default, or the flag) is a choice, not a
  // switch, so it never asks. Anything else is an existing project: init --lite on one that runs in full (its own
  // "full", or no mode key, which means full) is the same switch as `mode lite`, a confirmed weakening (owner decision
  // 2026-11-12, cli/settings.mjs guardWeakening).
  const newProject = fresh && ownMode == null;
  const initMode = flagMode ?? (newProject ? 'lite' : LM.mode(CONFIG));
  if (!newProject && flagMode === 'lite') {
    const g = guardWeakening('mode', 'lite', { now: LM.mode(CONFIG), raw: 'lite', confirmWith: `${CLI} init --lite` });
    if (g.weak) logWeakened(g.row, g.now, 'lite', g.by);
  }
  if (flagMode || newProject) {
    try {
      const w = LM.writeMode(KK.configFile(), initMode);
      if (w.changed) console.log(`Mode: ${initMode} (written to ${KK.configFile()}; switch with ${CLI} mode lite|full).`);
    } catch (e) {
      die(`init: could not write the mode to ${KK.configFile()} (${e.message}). Nothing changed.`);
    }
  }
  if (!fresh) {
    const ignored = ignoreDataFolder();
    console.log(`The queue already exists: ${FILE} (${ignored ? 'the queue is not changed' : 'nothing changed'}).`);
    process.exit(0);
  }
  const queue = {
    created: new Date().toISOString(),
    limits: {
      maxConcurrent: Number(val('--max-concurrent') ?? require('./lib/logic/base.js').NEW_QUEUE_LIMITS.maxConcurrent),
      maxDPlus: Number(val('--max-dplus') ?? L.DEFAULT_LIMITS.maxDPlus),
      maxPerDomain: Number(val('--max-per-domain') ?? L.DEFAULT_LIMITS.maxPerDomain),
    },
    resolved: [],
    projects:
      initMode === 'lite'
        ? { [LM.LITE_PROJECT.id]: { title: LM.LITE_PROJECT.title, prefixes: [LM.LITE_PROJECT.prefix] } }
        : {
            example: {
              title: 'Example',
              prefixes: ['EX-'],
            },
          },
    tasks: [],
  };
  // Migration blocks only when the migration flow is enabled (config().migrations.folder).
  if (MIGR.folder) queue.next_migr = Number(val('--next-migr') ?? highestMigr() + 1);
  else if (val('--next-migr') != null)
    console.log('Note: --next-migr is ignored; the migration flow is off (migrations.folder in queue.config.json).');
  withLock(() => write(queue));
  ignoreDataFolder();
  pickBaseBranch();
  const next = require('./lib/clientPresence.js').initNext({ cli: CLI, lite: initMode === 'lite', projectRoot: MAIN_TREE });
  if (initMode === 'lite') {
    console.log(`The queue is created: ${FILE} (lite mode).`);
    console.log(next);
    console.log(LM.switchLine(CLI));
  } else {
    console.log(
      `The queue is created: ${FILE}` +
        (queue.next_migr != null ? ` (next migration block from ${queue.next_migr})` : '') +
        '. The example project "example" (prefix EX-) can be renamed with ravenseat project.',
    );
    if (next) console.log(next);
  }
  console.log(`A backup of this queue from another computer? ${CLI} backup restore <repo or path> brings it back (it shows what first).`);
}

/** `ravenseat mode` (the usage is at the top of queue.mjs). */
export function cmdMode() {
  // `mode` shows the mode; `mode lite|full` writes it into queue.config.json (only that key; lib/liteMode.js).
  const want = a[1];
  if (want == null) {
    console.log(`Mode: ${LM.mode(CONFIG)} (${KK.configFile()}).`);
    console.log(LM.isLite(CONFIG) ? LM.switchLine(CLI) : `Lite mode (the core loop only): ${CLI} mode lite.`);
    process.exit(0);
  }
  if (!LM.MODES.includes(want)) die(`mode takes ${LM.MODES.join(' or ')} (or nothing, to show it)`);
  // Full to lite softens gitSurface and dependencyFiles: the weakening rule of `settings set` (owner decision
  // 2026-11-12). Without --i-understand --by owner it prints the warning and exits 1; refused from a track worktree.
  const g = guardWeakening('mode', want, { now: LM.mode(CONFIG), raw: want, confirmWith: `${CLI} mode ${want}` });
  if (g.weak) logWeakened(g.row, g.now, want, g.by);
  let w;
  try {
    w = LM.writeMode(KK.configFile(), want);
  } catch (e) {
    die(`mode: could not write ${KK.configFile()} (${e.message}). Nothing changed.`);
  }
  // "remember to commit" only when git tracks or would track the file (finding #20, cli/settings.mjs configSavedLine).
  console.log(w.changed ? `Mode: ${want} (written to ${KK.configFile()}. ${configSavedLine(KK.configFile())}).` : `Mode: ${want} already (nothing changed).`);
  if (want === 'lite') console.log(LM.switchLine(CLI));
}

/** The most a lite add takes from stdin (DX-1): a mission, not a file dump. */
export const STDIN_MAX_BYTES = 20 * 1024;
/**
 * Lite add's stdin text (DX-1): the trailing newlines cut, refused when empty or over STDIN_MAX_BYTES.
 * @returns {{ text: string, firstLine: string, error?: undefined } | { error: string }}
 */
export function stdinText(raw, max = STDIN_MAX_BYTES) {
  const s0 = String(raw ?? '');
  const s = s0.charCodeAt(0) === 0xfeff ? s0.slice(1) : s0; // a BOM from PowerShell's pipe is not part of the text
  if (Buffer.byteLength(s, 'utf8') > max) return { error: `stdin is over ${Math.round(max / 1024)} kB; put the mission in a file (--mission <path>)` };
  const text = s.replace(/(\r?\n)+$/, '');
  if (!text.trim()) return { error: 'stdin is empty (--mission - reads the mission from stdin)' };
  const firstLine = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';
  return { text, firstLine };
}

/** `ravenseat add` (the usage is at the top of queue.mjs). */
export function cmdAdd() {
  const LITE = LM.isLite(CONFIG);
  // TOKEN-8: the queue rules from the live config and the project register, printed on request and under an add error.
  const rulesText = (projects) => sc().addRulesText({ config: CONFIG, projects, ravenseat: CLI });
  if (a.includes('--rules')) {
    console.log(rulesText(read().projects ?? {}));
    return;
  }
  // ADD-ONE-LINE-1: the full text of the warnings an add said on one line for a task. Reads only.
  if (a.includes('--warnings')) {
    const id = val('--warnings');
    if (!id || id.startsWith('--')) die('add --warnings requires a task id');
    const kept = warningsAtAdd(id);
    console.log(kept.length ? kept.join('\n') : `${id}: no warnings kept from an add (one warning alone is said in full there).`);
    return;
  }
  // A refusal that carries the rules once; a batch says plainly that none of its tasks was written.
  const refuse = (message, projects) => die(`${message}\n${rulesText(projects ?? {})}`);
  // Lite: `add "<title>" [--mission ...] [--priority N] [--files a,b] [--depends a,b] [--id X] [--by ...]` builds the task from the flags.
  const quickTitle = val('--title') ?? positional(1, [
    '--file', '--json', '--title', '--mission', '--priority', '--files', '--depends', '--id', '--by', '--plan', '--accept',
    '--description', '--issue', '--risk-first', '--no-criteria-reason', '--model', '--effort', '--type', '--expect-changed', '--reason', '--warnings',
  ])[0];
  let source = val('--json');
  if (val('--file'))
    try {
      source = fs.readFileSync(val('--file'), 'utf8');
    } catch (e) {
      die(`add: could not read ${val('--file')}: ${e.message}`);
    }
  // DX-1: lite `--mission -` (and a title `-`) reads the text from stdin; with no title, the first line is the title.
  // Stdin is read only when `-` is given, so a plain add never waits on an open pipe.
  const missionDash = val('--mission') === '-';
  let title = quickTitle;
  let mission = val('--mission');
  if (!source && LITE && (missionDash || quickTitle === '-')) {
    const s = stdinText(fs.readFileSync(0, 'utf8'));
    if (s.error) refuse(`Nothing added: ${s.error}`, read().projects);
    if (missionDash) mission = s.text;
    if (quickTitle == null || quickTitle === '-') {
      title = s.firstLine;
      if (!missionDash && s.text !== s.firstLine) mission = s.text;
    }
  }
  if (!source && title != null) {
    if (!LITE)
      die(
        `add requires --file <task.json> or --json '{...}' in full mode (a title alone works in lite mode: ${CLI} mode lite)`,
      );
    const q = LM.quickTask({
      title,
      mission,
      priority: val('--priority'),
      files: val('--files'),
      depends: val('--depends'),
      id: val('--id'),
      by: val('--by'),
    });
    // cicd-RV16 (TOKEN-8 review M1): every add refusal carries the rules once, not only the validation ones.
    if (q.error.length) refuse(`Nothing added: ${q.error.join('; ')}`, read().projects);
    // A mistyped dependency would hold the task back for good, without a word.
    // An archived task (lib/queueArchive.js) is known too: it comes back to the queue in the write.
    const now = read();
    const known = new Set([...now.tasks.map((x) => x.id), ...Object.keys(now.archived ?? {})]);
    // A `<repo>:<id>` entry is another repo's task (lib/crossRepo.js): its repo name is checked here, the task itself
    // only when this one could start (it waits until that task is done there, which may not exist yet).
    const repoErrors = xr().errorsFromConfig(q.task, CONFIG);
    if (repoErrors.length) refuse(`Nothing added: ${repoErrors.join('; ')}`, now.projects);
    const unknown = (q.task.depends_on ?? []).filter((d) => !known.has(d) && !xr().isRepoDep(d));
    if (unknown.length) refuse(`Nothing added: --depends names unknown task(s): ${unknown.join(', ')}`, now.projects);
    source = JSON.stringify(q.task);
  }
  if (!source)
    refuse(LITE ? 'add requires a title: ravenseat add "Fix the login bug" (or --file/--json)' : "add requires --file <task.json> or --json '{...}'", read().projects);
  let content;
  try {
    content = SF.parseJson(source); // PowerShell saves a file with a byte order mark
  } catch (e) {
    refuse(`add: the task is not valid JSON (${e.message}). On Windows, write it to a file and use --file.`, read().projects);
  }
  // { "tasks": [...], "question": {...} } adds tasks and the text of the questions they wait on in
  // the same write. An object without an id with one of these fields is that form; otherwise it is one task (as before).
  const combined =
    content &&
    typeof content === 'object' &&
    !Array.isArray(content) &&
    content.id === undefined &&
    ('tasks' in content || 'question' in content);
  const newOnes = combined ? [].concat(content.tasks ?? []) : [].concat(content);
  const newQuestion = combined ? (content.question ?? {}) : {};
  // ADD-QUEUE-FIELDS-1: a new task never brings the fields only the queue sets (lib/taskFields.js QUEUE_OWNED): a start,
  // a triage verdict, an approval, or a block or round that points at an owner answer to another question.
  const TF = require('./lib/taskFields.js');
  // By place, since the lite defaults and the plan link below replace the task objects in the same order.
  const droppedAt = newOnes.map((n) => TF.dropQueueOwned(n));
  // PLUGIN-ACT-1: a task a plugin adds is from the plugin, whatever its JSON says. In a step of a command the plugin started
  // the queue's own label stays, such as "kickstart agent", which makes the task a proposal. Not "base gate" or "ci watch",
  // which put a task before others: those tasks never come through add, and PLUGIN_STEP is a variable the plugin can set.
  if (PLUGIN_BY)
    for (const n of newOnes)
      if (n && typeof n === 'object' && !(PLUGIN_STEP && n.added_by && !/^\s*(owner|theBoard|base gate|ci watch)\b/i.test(String(n.added_by)))) n.added_by = PLUGIN_BY;
  if (combined && !newOnes.length && !Object.keys(newQuestion ?? {}).length)
    refuse('Nothing to add (both tasks and question are empty).', read().projects);
  // --accept "<criterion>" (repeatable): the acceptance criteria of the ONE task added (lib/doneCheck.js; locked once
  // it starts). Several tasks, or a task with its own `acceptance`, take them in the file instead.
  const accepts = values('--accept');
  if (accepts.length) {
    if (newOnes.length !== 1) die('--accept sets the criteria of one task; with several, put "acceptance" in each task');
    if (newOnes[0]?.acceptance != null) die('--accept and "acceptance" in the task both set the criteria; use one');
    newOnes[0].acceptance = accepts;
  }
  // --description "<text>": the short human summary of the ONE task added (lib/taskDescription.js), the same rule as
  // --accept. Several tasks, or a task with its own `description`, set it in the file instead.
  if (a.includes('--description')) {
    if (newOnes.length !== 1)
      die('--description sets the description of one task; with several, put "description" in each task');
    if (newOnes[0]?.description != null) die('--description and "description" in the task both set it; use one');
    newOnes[0].description = val('--description') ?? '';
  }
  // --risk-first "<assumption>": the riskiest assumption of the ONE task added (lib/riskFirst.js, DR-2; locked once it
  // starts), the same rule as --accept. The track tests it first and stops with PARTIAL when it fails.
  if (a.includes('--risk-first')) {
    if (newOnes.length !== 1) die('--risk-first sets the assumption of one task; with several, put "risk_first" in each task');
    if (newOnes[0]?.risk_first != null) die('--risk-first and "risk_first" in the task both set it; use one');
    const r = String(val('--risk-first') ?? '').trim();
    if (r) newOnes[0].risk_first = r;
  }
  // --no-criteria-reason "<why>": the ONE task has no acceptance and no done_when on purpose (PS-7, lib/startChecks.js),
  // stored on the task as no_criteria_reason so the missing-criteria warning is quiet and the reason stays readable.
  if (a.includes('--no-criteria-reason')) {
    if (newOnes.length !== 1)
      die('--no-criteria-reason explains one task; with several, put "no_criteria_reason" in each task');
    if (newOnes[0]?.no_criteria_reason != null) die('--no-criteria-reason and "no_criteria_reason" in the task both set it; use one');
    const r = String(val('--no-criteria-reason') ?? '').trim();
    if (r) newOnes[0].no_criteria_reason = r;
  }
  // --model <name>, --effort <level> and --type <name>: what the ONE task runs with (lib/modelRouting.js, lib/taskTypes.js),
  // the same rule as --accept. Model and effort are checked by validate and stored trimmed below; an empty one is no choice.
  for (const k of ['model', 'effort', 'type']) {
    if (!a.includes(`--${k}`)) continue;
    if (newOnes.length !== 1) die(`--${k} sets the ${k} of one task; with several, put "${k}" in each task`);
    if (newOnes[0]?.[k] != null) die(`--${k} and "${k}" in the task both set it; use one`);
    newOnes[0][k] = require('./lib/queueTaskEdit.js').flagText(val(`--${k}`));
  }
  // The class comes from the type here, before every check that reads it. The notes go by place, as droppedAt does.
  const TT = require('./lib/taskTypes.js');
  const byHand = newOnes.map((n) => TT.typeName(n) !== null);
  let types = newOnes.some((n) => n?.type !== undefined) ? { cfg: CONFIG, queue: read() } : null;
  const typeNotes = types ? newOnes.map((n) => TT.settleType(n, { ...types, fallback: !LITE })) : [];
  // --issue 12 | owner/name#12 (GH-2, lib/issueLink.js): the ONE task's link to a GitHub issue, the same rule as
  // --description. A bare number takes the repo from the origin remote.
  if (a.includes('--issue')) {
    if (newOnes.length !== 1) die('--issue links one task; with several, put "issue": { "repo", "number" } in each task');
    if (newOnes[0]?.issue != null) die('--issue and "issue" in the task both set it; use one');
    const issue = issueArg();
    if (issue) newOnes[0].issue = issue;
  }
  // The stored form: trimmed, and an empty one is not stored at all. Text only: anything else is left for validate
  // below, which refuses it with "description must be text".
  for (const n of newOnes) {
    if (!n || typeof n !== 'object' || !Object.hasOwn(n, 'description')) continue;
    const d = desc().descriptionValue(n.description);
    if (d.error) continue;
    if (d.value == null) delete n.description;
    else n.description = d.value;
  }
  const approved = a.includes('--approved');
  // From a track's own branch it is always a proposal from that track (the agents' rule is in lib/pushGuard.js agentAddReason).
  const track = queueBranchId();
  if (track && approved) die(`Nothing added: a track's task is a proposal, so --approved does not apply on ${track}'s branch.`);
  // --proposed (PC-3): the tasks are added as proposals from the main tree too, so they wait for an approve like a
  // track's proposal. The board's "Add to queue" on a plan entry sends it (POST /api/plan-to-task, api/planEdits.mjs).
  const asProposal = a.includes('--proposed');
  if (asProposal && approved) die('Nothing added: --proposed and --approved say opposite things; use one.');
  // --dry (PC-3): every check runs under the lock as in a real add, and nothing is written (no task, no mission file, no
  // finding log). With --answer-json the answer is the preview the board shows before the owner confirms.
  const dry = a.includes('--dry');
  // --plan <id> links tasks (that do not have their own `plan`) to a plan entry. Set in the file or with --plan:
  // the plan entry must exist in the plan register (an unknown or merged entry is refused), and the entry becomes in-queue automatically.
  const planArg = a.includes('--plan') ? val('--plan') : null;
  if (a.includes('--plan') && (!planArg || planArg.startsWith('--')))
    die('--plan requires a plan entry id (ravenseat plan show)');
  // A mission that is a file the queue may not read stops the add: the path would be all the agent gets.
  const refusedFiles = newOnes.flatMap((n) => {
    const why = missionFileRefused(n?.mission);
    return why ? [`${n.id ?? n.title ?? '(without id)'}: ${why}`] : [];
  });
  if (refusedFiles.length) refuse(`Nothing added:\n  ${refusedFiles.join('\n  ')}`, read().projects);
  // OWN-3: a glob in owned_files becomes the exact tracked paths; a glob that matches nothing refuses the whole add.
  const ownedGlobs = expandOwnedGlobs(newOnes);
  if (ownedGlobs.errors.length) refuse(`Nothing added:\n  ${ownedGlobs.errors.join('\n  ')}`, read().projects);
  const newExists = newPathsThatExist(newOnes);
  if (newExists.length) refuse(`Nothing added:\n  ${newExists.join('\n  ')}`, read().projects);
  // A task nobody chose a type for gets the first that fits: on the files as they are now, and before the checks below
  // read its class.
  const typeMatch = [];
  if (Object.keys(CONFIG.taskTypes ?? {}).length) {
    types ??= { cfg: CONFIG, queue: read() };
    typeMatch.push(...TT.matchNew(newOnes, { ...types, byHand, cli: CLI }));
  }
  // PLAN-1 (lib/startChecks.js addCheckLines): an owned file that is not on the base branch, is not marked new (the
  // new_files field or "(new)") and looks like a typo of a file that is there refuses the add with "did you mean"; a
  // malformed new_files, or one the task does not own, too. The base file list is read once (null: no refusal).
  const baseFiles = !LITE && sc().setup(CONFIG).addChecks ? baseFileList() : null;
  const addErrors = [];
  for (const n of newOnes) {
    if (!n || typeof n !== 'object') continue;
    // TASKQ-HINTS-1: a track's proposal is never strict (the owner decides the rest on approval).
    const { errors } = sc().addCheckLines(withMissionText(n), { config: CONFIG, baseFiles, lite: LITE, ravenseat: CLI, proposal: Boolean(track) });
    for (const e of errors) addErrors.push(`${n.id ?? '(without id)'}: ${e}`);
  }
  if (addErrors.length) refuse(`Nothing added${newOnes.length > 1 ? ` (${newOnes.length} tasks checked together, none written)` : ''}:\n  ${addErrors.join('\n  ')}`, read().projects);
  // CHANGELOG-FRAG-1: no task owns CHANGELOG.md; the track writes changelog.d/<id>.md and merge folds it in.
  const CF = require('./lib/changelogFrag.js');
  // Review 13.12 P2: these lines are said after the add has passed validation and been saved, never before a
  // "Nothing added" (the migration's changes are then not written either).
  const fragLines = [];
  for (const t of newOnes) if (t && typeof t === 'object' && CF.dropOwned(t)) fragLines.push(CF.addWarning(t.id ?? '(new task)'));
  const fragMarker = path.join(FOLDER, 'changelog-frag-migrated');
  // Set inside the edit when the migration ran; the marker is written only after the edit has been saved.
  let fragMigrated = null;
  const liteNotes = [];
  // The missions moved out of queue.json in this add (moveLongMission), for the NOTE lines and --answer-json.
  const missionMoved = [];
  // The named protected paths of this add (registerFilesQuestions: granted, refused, named_protected, words; no
  // question since GRANT-TIER-1; the --answer-json key keeps its name).
  let filesQuestions = [];
  // OWNED-FILES-AUTO-1: the test files this add put in owned_files (cli/add.mjs ownTestFiles).
  let ownedTests = [];
  // The tasks as they would be stored, for the dry answer.
  const storedOnes = [];
  // FRICTION-SMALL-1: one WARNING line per new dependency on a parked task (the task is added either way).
  const parkWarnings = [];
  // --dry reads under the same lock and never writes; otherwise edit (read, change, write).
  const change = dry ? (fn) => withLock(() => fn(read())) : edit;
  const added = change((queue) => {
    // --expect-changed <iso> (the queue's `changed` from a dry preview): exit 6 when the queue has changed since.
    checkExpect(queue);
    const changedBefore = queue.changed ?? null;
    // CHANGELOG-FRAG-1: the one-time migration of the tasks already in the queue (a marker file says it ran).
    if (!dry && !fs.existsSync(fragMarker)) {
      const now = new Date().toISOString();
      const m = CF.migrateQueue(queue, (t, text) => L.addToBonus(t, text, now));
      if (m.dropped.length) fragLines.push(`CHANGELOG-FRAG-1: CHANGELOG.md dropped from the owned_files of ${m.dropped.join(', ')}.`);
      if (m.told.length) fragLines.push(`CHANGELOG-FRAG-1: ${m.told.join(', ')} told by bonus to write ${CF.FOLDER}/<id>.md instead.`);
      fragMigrated = now;
    }
    const error = [];
    let planWarnings = [];
    // Lite: fill id, class, domain, mission, project, feature, value and content_min when missing (under the lock, so
    // the generated ids are free). The given fields always win.
    // Archived tasks (lib/queueArchive.js, history.archiveDoneAfterDays): an id there is taken, and an archived task the
    // new ones depend on, fix or are a QA fix of comes back to the queue first, so every check below sees it as it was.
    restoreArchived(queue, namedIds(newOnes.map((n) => ({ status: 'waiting', ...n }))));
    if (LITE) {
      const d = LM.liteDefaults(newOnes, queue);
      newOnes.splice(0, newOnes.length, ...d.tasks);
      liteNotes.splice(0, liteNotes.length, ...d.notes);
    }
    if (track) {
      for (const n of newOnes) L.asTrackProposal(n, track, queue.tasks);
      // A proposal is already a question to the owner, who decides its size on approval. In the batch queue it would
      // not be named as a decision and would not start when approved (test round 0.8.25).
      for (const n of newOnes) {
        if (n?.batched !== true) continue;
        delete n.batched;
        liteNotes.push(`${n.id}: a proposal does not go in the batch queue; the owner decides that when approving it.`);
      }
      const limit = L.trackLimitError(track, queue.tasks, newOnes.length);
      if (limit) die(`Nothing added: ${limit}`);
    }
    if (planArg || newOnes.some((n) => n?.plan != null)) {
      // Under the same lock as the queue, so the register does not change between the check and the write.
      const k = P.linkPlan(readPlans(), newOnes, planArg);
      error.push(...k.error);
      planWarnings = k.warnings;
      newOnes.splice(0, newOnes.length, ...k.tasks);
      // `--issue none` is a choice: the task stays without a link.
      if (!k.error.length && !a.includes('--issue')) liteNotes.push(...linkPlanIssues(queue, newOnes));
    }
    // The questions are validated together with the tasks: all or nothing.
    // strict: a new plain question needs the card fields (owner question 7); the branch says which track asked.
    const sp = L.setQuestion(queue, newQuestion, undefined, { strict: true, track });
    error.push(...sp.error.map((f) => `question ${f}`));
    for (const n of newOnes) {
      // validate also checks that the id does not already exist in the queue, and (when the register has projects) that an
      // explicit project exists.
      const f = L.validate(n, queue.tasks, queue.projects);
      // No task owns a hotspot (shared config, lib/hotspots.js): an agreed change goes in hotspot_patch.
      const H = require('./lib/hotspots.js');
      f.push(...H.ownershipErrors(n, H.hotspotsOf(CONFIG)));
      if (!track) f.push(...sc().ownershipProseErrors({ ...n, mission: n?.mission == null ? '' : (readMission(n).text ?? '') }, { config: CONFIG, lite: LM.isLite(CONFIG), ravenseat: CLI }));
      if (f.length) error.push(`${n.id ?? '(without id)'}: ${f.join('; ')}`);
    }
    if (new Set(newOnes.map((n) => n.id)).size !== newOnes.length)
      error.push('the same id twice in what is being added');
    for (const n of newOnes)
      if (n?.id != null && queue.archived?.[n.id] !== undefined)
        error.push(`${n.id}: the id belongs to an archived task (${queue.archived[n.id]}; ${CLI} info ${n.id}); choose another id`);
    error.push(...takenIdHints(newOnes, queue));
    // Every waiting_on id must be a registered question (text and type), from before or in the same file
    // (setQuestion above has added them to queue.question; nothing is written when error is not empty). Free text is rejected.
    if (!sp.error.length)
      for (const n of newOnes) {
        const f = L.waitingOnError(n, queue);
        if (f.length) error.push(`${n.id ?? '(without id)'}: ${f.join('; ')}`);
      }
    // `fixes` must name tasks in the queue or in the same add (lib/fixLinks.js; validate above has checked the shape).
    const knownIds = [...queue.tasks.map((x) => x.id), ...newOnes.map((n) => n?.id)];
    for (const n of newOnes) {
      if (FX.fixesShapeError(n).length) continue;
      const f = FX.fixesError(n, knownIds);
      if (f.length) error.push(`${n.id ?? '(without id)'}: ${f.join('; ')}`);
    }
    // The batch queue rules against the queue as it will be (the new ones can depend on each other).
    // Lite mode has no batch queue and no small-task guard (lib/liteMode.js): nothing is refused for its size.
    const after = [...queue.tasks, ...newOnes.map((n) => ({ status: 'waiting', ...n }))];
    // A dependency cycle (X1 waits on X2, X2 on X1) would leave every task in it waiting forever, without a word.
    // Checked in lite mode too: a cycle stalls the queue whatever the mode.
    const cycles = L.dependencyCycles(after);
    for (const n of newOnes) {
      const f = L.cycleError({ status: 'waiting', ...n }, after, { cycles });
      if (f.length) error.push(`${n.id ?? '(without id)'}: ${f.join('; ')}`);
    }
    // PARK-DEP-CHECK-1, FRICTION-SMALL-1: a depends_on on a parked task (or a chain to one) cannot start until it is
    // continued. A warning, never a refusal (an auto park made an ordinary follow-up add fail); --reason "<why>" marks
    // the wait as deliberate: no warning, and the reason goes into the task's remarks below.
    const parkReason = String(val('--reason') ?? '').trim() || null;
    const parkedDeps = new Map();
    parkWarnings.length = 0;
    for (const n of newOnes) {
      const w = PDC().parkedDependencyWarnings({ status: 'waiting', ...n }, after, { cli: CLI });
      if (!w.length) continue;
      if (parkReason) parkedDeps.set(n.id, w);
      else parkWarnings.push(...w);
    }
    for (const n of LITE ? [] : newOnes) {
      const f = L.batchedError({ status: 'waiting', ...n }, after, queue.resolved);
      if (f.length) error.push(`${n.id ?? '(without id)'}: ${f.join('; ')}`);
      // The small-task guard (fix now, batch queue, or ask the owner about the priority).
      // Not for a track's proposal: the guard asks a question only the owner can answer, and the owner gets the proposal.
      const s = L.smallTaskError({ status: 'waiting', ...n, content_min: track ? undefined : n.content_min }, after, queue.resolved);
      if (s.length) error.push(`${n.id ?? '(without id)'}: ${s.join('; ')}`);
    }
    if (error.length)
      refuse(
        `Nothing added${newOnes.length > 1 ? ` (${newOnes.length} tasks checked together, none written)` : ''}:\n  ${error.join('\n  ')}`,
        queue.projects,
      );
    const result = [];
    for (const n of newOnes) {
      // An agent (track, reviewer, fold/investigation agent) adds proposals, not work that starts by itself.
      // The status is computed against the queue BEFORE the new ones are added (a new task cannot make another one an agent source).
      const status = track || asProposal ? 'proposed' : L.statusAtAdd(n, queue.tasks, { approved });
      result.push({ id: n.id, status });
      // `fixes` is stored as a list (one id is accepted); an empty one is left out.
      const fixes = FX.fixesList(n.fixes);
      if (fixes !== undefined) {
        if (fixes.length) n.fixes = fixes;
        else delete n.fixes;
      }
      const stored = {
        value: 5,
        // A D or D+ without its own size is stored as null, not 30 (PS-3, lib/startChecks.js): the estimate still counts
        // 30 for planning, but the views can then say the size is a guess.
        content_min: sc().sizeNotSet(n) ? null : 30,
        migr_tens: 0,
        depends_on: [],
        waiting_on: [],
        owned_files: [],
        owner_db: [],
        shared_patch: [],
        ...n,
        status,
        added_at: new Date().toISOString(),
      };
      // CX-0a: the alias `runner` is stored as `client` (lib/taskFields.js; validate above refused an unknown one).
      require('./lib/taskFields.js').normalizeClient(stored);
      // SEAM-1: normalize provider-agnostic per-task model and effort (lib/modelRouting.js).
      require('./lib/modelRouting.js').normalizeModelAndEffort(stored);
      // PARK-DEP-CHECK-1: a wait on a parked task let through with --reason is recorded, with the reason.
      if (parkedDeps.has(n.id))
        stored.remarks = [
          ...(Array.isArray(stored.remarks) ? stored.remarks : []),
          `${new Date().toISOString()} waits on a parked task on purpose (--reason): ${require('./lib/pluginActions.js').signedText(PLUGIN_BY, parkReason)}`,
        ];
      // A mission longer than queue.missionInlineMax goes to <dataFolder>/mission/<id>.md now that every check has
      // passed (cli/context.mjs moveLongMission), so queue.json stays small; the agent reads the file as before. Only
      // the stored copy gets the path: `n` keeps the text, so the warnings after the write (a protected path the
      // mission names, the project proposal) read the mission as they always did.
      const moved = dry ? null : moveLongMission(stored);
      if (moved) missionMoved.push(moved);
      queue.tasks.push(stored);
      storedOnes.push(stored);
    }
    // TOL-1 (lib/planTolerance.js): a task added to a plan past its tolerance registers or waits on TOL-<plan>.
    if (newOnes.some((n) => n?.plan)) for (const l of require('./lib/planTolerance.js').applyForTasks(queue, newOnes.map((n) => n.id), { cfg: CONFIG, entries: readPlans().entries ?? [], history: require('./lib/queueArchive.js').withArchive(queue, FOLDER) }).lines) liteNotes.push(l);
    // The protected paths a new task names without owning them: granted, refused, or (GRANT-TIER-1) recorded as
    // named_protected for receive to decide from the diff; never a question at add.
    if (!track) filesQuestions = registerFilesQuestions(queue, newOnes);
    ownedTests = ownTestsAtAdd(queue, storedOnes, newOnes, baseFiles);
    // New tasks must have a project and a feature. If they lack them, that is reported now, not when a later fill stops
    // on them.
    const ids = new Set(newOnes.map((n) => n.id));
    const missing = L.missingProject(
      queue.tasks.filter((o) => ids.has(o.id)),
      queue.projects,
    );
    // A question without text cannot be shown in "Waiting on you" with something the owner can answer.
    const withoutText = L.questionWithoutText(newOnes, queue);
    // Project proposals (longest prefix, plan, fileRoot) and disagreement with an explicit project.
    const projectWarnings = L.addProjectWarnings(newOnes, queue.projects);
    // A project in phase plan has no queue tasks; if it gets tasks now, the phase is removed in the same write.
    const phaseEnded = P.phasePlanEnds(queue.projects, newOnes);
    for (const pid of phaseEnded) {
      const rest = { ...queue.projects[pid] };
      delete rest.phase;
      queue.projects[pid] = rest;
    }
    // Auto-accept (default off): the new proposals that fit the owner's rules are approved in the same write.
    const autoAccepted = autoAcceptIn(
      queue,
      result.filter((r) => r.status === 'proposed').map((r) => r.id),
    );
    for (const x of autoAccepted) {
      const r = result.find((y) => y.id === x.id);
      if (r) r.status = 'waiting';
    }
    if (!dry) for (const l of require('./lib/logic/foldWire.js').foldAtAdd(queue, newOnes.map((n) => n.id), CONFIG, { noFold: a.includes('--no-fold'), by: track ? `ravenseat add (${track})` : 'ravenseat add', scoreOf: (t) => L.score(t, queue.tasks, Date.now(), queue.projects ?? {}) }).lines) liteNotes.push(l);
    return {
      result,
      autoAccepted,
      missing,
      question: sp.set,
      withoutText,
      projectWarnings,
      planWarnings,
      phaseEnded,
      changedBefore,
    };
  });
  // The size in one advice per task: too large (split it), no size set, or below the floor (lib/taskSize.js).
  const sizeLines = require('./lib/taskSize.js').addWarnings(newOnes, { lite: LITE, proposal: Boolean(track), addChecks: sc().setup(CONFIG).addChecks, missionOf: (n) => withMissionText(n).mission, ravenseat: CLI });
  if (fragMigrated)
    try {
      fs.writeFileSync(fragMarker, `${fragMigrated}\n`);
    } catch {
      /* error-ignored: no marker, so the next add runs the migration again, which finds nothing new to change */
    }
  const dropped = newOnes.map((n, i) => ({ id: n.id, fields: droppedAt[i] })).filter((d) => d.fields.length);
  if (dry) {
    // A dry run is asked for its warnings, so they are said one by one and in full.
    if (!a.includes('--answer-json')) for (const l of [...fragLines, ...sizeLines]) console.log(l);
    dryAddAnswer(added, storedOnes, newOnes, { track, json: a.includes('--answer-json'), dropped, sizeLines, typeMatch });
    return;
  }
  // GRANT-FILTER-1: each automatic grant at add gets its time log row with the reasons (the remark is on the task).
  for (const fq of filesQuestions)
    if (fq.granted?.length) logTime(fq.id, AA_FILES_GRANTED_EVENT, `auto-grant at add: ${fq.granted.map((g) => `${g.path} (${g.reason})`).join(', ')}`);
  for (const x of ownedTests) {
    logTime(x.id, AA_FILES_GRANTED_EVENT, `auto-grant at add: ${x.granted.map((g) => `${g.path} (${g.reason})`).join(', ')}`);
    // The hint lines below read newOnes: a test the task owns now is not named there again.
    const n = newOnes.find((y) => y.id === x.id);
    if (n) n.owned_files = [...(n.owned_files ?? []), ...x.granted.map((g) => g.path)];
  }
  // The finding log (lib/findingSources.js), after the write: a new task that fixes another is a defect after merge,
  // one row per fixed task (the ids only). At most a warning.
  fsrc().record(() => newOnes.flatMap((n) => fsrc().fixLinks({ id: n.id, fixes: FX.fixesList(n.fixes) ?? [] })));
  // The task links (V1, cli/taskLinksCheck.mjs): a dead link, an anchor without a heading or a gitignored source, after
  // the write and outside the lock (it reads files and asks git). The tasks are added either way.
  const links = linkProblems(newOnes);
  // A description over the soft limit (lib/taskDescription.js): one WARNING line per task; it is stored anyway.
  const descriptionWarning = newOnes.map((n) => desc().descriptionWarning(n.id, n.description)).filter(Boolean);
  // "Not building" (roadmap 0f, always on since SETTINGS-CUT-B2): a new task that reads like an entry the owner chose not to build
  // gets one INFO line. Advice only: the task is added either way.
  const notBuilding = notBuildingLines(newOnes.map((n) => ({ id: n.id, text: [n.title, n.description].filter(Boolean).join(' ') })));
  // A large batch with no plan entry (PG-8, lib/planGate.js): one WARNING line that backs up the
  // shape-first question when /add-to-queue was not used. Never for a track's proposals; never stops the add.
  const largeBatch = track ? null : largeBatchWarning(newOnes);
  // A task in an accepted sensitive zone (PG-5, lib/catalogZones.js noteLine): one NOTE line each. Advice
  // only; nothing is read while no zone is accepted.
  const zoneNotes = zoneNoteLines(newOnes);
  // PLAN-1: the add checks' lines (lib/startChecks.js addCheckLines): a missing owned file that may be new, a new_files
  // entry that exists, the test file of an owned source file, files shared with another task without a depends_on path,
  // a temporary path, an efficiency task without its measurement. Not for a track's proposal (as the start checks).
  // TASKQ-HINTS-1: and the test files that import an owned source file directly (lib/ownershipHints.js testImporterHints).
  const addLines = track
    ? ownedTests.map((x) => x.line)
    : [
        ...ownedTests.map((x) => x.line),
        ...addCheckAfter(newOnes, baseFiles),
        ...callerHints(newOnes.map(withMissionText), { ravenseat: CLI }),
        ...(LITE ? [] : require('./lib/ownershipHints.js').testImporterHints(newOnes.map(withMissionText), { root: GIT_ROOT, ravenseat: CLI })),
      ];
  for (const l of require('./lib/lifecycle.js').taskAdded(newOnes.filter((n) => added.result.some((r) => r.id === n.id)), { edit })) (a.includes('--answer-json') ? console.error : console.log)(l);
  // --answer-json (the board and scripts): one JSON line instead of the text, with the link problems in it.
  if (a.includes('--answer-json')) {
    console.log(
      JSON.stringify({
        ok: true,
        added: added.result,
        autoAccepted: added.autoAccepted.map((x) => x.id),
        linkProblems: linkProblemsJson(links),
        // Only when a mission moved, so the answer is as before otherwise.
        ...(missionMoved.length ? { missionMoved: missionMovedJson(missionMoved) } : {}),
        // Only when a description is over the soft limit, for the same reason.
        ...(descriptionWarning.length ? { descriptionWarning } : {}),
        ...(dropped.length ? { droppedFields: dropped } : {}),
        ...(notBuilding.length ? { notBuilding } : {}),
        ...(largeBatch ? { largeBatch } : {}),
        ...(zoneNotes.length ? { zones: zoneNotes } : {}),
        ...(addLines.length || sizeLines.length ? { addChecks: [...sizeLines, ...addLines] } : {}),
        ...(fragLines.length ? { changelog: fragLines } : {}),
        ...(parkWarnings.length ? { parkedDependency: parkWarnings } : {}),
        ...(ownedGlobs.notes.length ? { ownedGlobs: ownedGlobs.notes } : {}),
        ...(typeMatch.length ? { typeMatch } : {}),
        ...(filesQuestions.length
          ? {
              filesQuestions: filesQuestions.map((x) => ({
                task: x.id,
                question: x.question ?? null,
                files: x.files,
                ...(x.error ? { error: x.error } : {}),
                ...(x.granted?.length ? { granted: x.granted } : {}),
                ...(x.refused?.length ? { refused: x.refused } : {}),
                ...(x.namedProtected?.length ? { namedProtected: x.namedProtected } : {}),
                ...(x.words?.length ? { notFiles: x.words } : {}),
              })),
            }
          : {}),
      }),
    );
    return;
  }
  const waiting = added.result.filter((r) => r.status === 'waiting').map((r) => r.id);
  const proposed = added.result.filter((r) => r.status === 'proposed').map((r) => r.id);
  // A large batch without a plan entry is about the add as a whole, not a task: it goes on the line that names the tasks.
  const batch = largeBatch ? `. ${largeBatch.replace(/^WARNING: l/, 'L')}` : '';
  if (waiting.length) console.log(`Added: ${waiting.join(', ')}${batch}`);
  for (const m of missionMoved) console.log(missionMovedLine(m));
  // ADD-ONE-LINE-1: every warning, note and hint about a task is collected here and said on one line per task below
  // (lib/startChecks.js foldWarnings); what the add did (granted, moved, linked) is still said as it is.
  const warned = [...fragLines, ...sizeLines, ...parkWarnings];
  for (const x of liteNotes) console.log(`Note: ${x}`);
  for (const x of [...ownedGlobs.notes, ...typeMatch]) console.log(`Note: ${x}`);
  for (const x of added.autoAccepted)
    console.log(`Auto-accepted ${x.id} by the owner's rules (${x.reason}); undo: ${CLI} proposals undo ${x.id}`);
  if (proposed.length)
    console.log(
      `Added as proposed (not started until the orchestrator or the owner approves: ravenseat approve <id...>): ${proposed.join(', ')}${waiting.length ? '' : batch}`,
    );
  const { withoutProject, withoutFeature } = added.missing;
  // A track may not run edit-many, so it is not told to. Neither field is required to run.
  const missingLine = (ids) => {
    const [noProject, noFeature] = [withoutProject, withoutFeature].map((list) => list.filter((id) => ids.includes(id)));
    return `${track ? 'Note' : 'WARNING'}: ${[
      noProject.length ? `without project (ends up in ${L.WITHOUT_PROJECT}): ${noProject.join(', ')}` : null,
      noFeature.length ? `without feature: ${noFeature.join(', ')}` : null,
    ]
      .filter(Boolean)
      .join(
        '; ',
      )}. ${track ? 'It runs without them, and the owner can add them later; nothing for you to do.' : 'Fix with ravenseat edit-many --file <json> ([{ "id": "...", "project": "...", "feature": "..." }]).'}`;
  };
  // A field the queue does not read is kept without a word, so the task looks right and is not (test round 4: minutes).
  const WRONG_NAMES = { minutes: 'content_min', estimate: 'content_min', duration: 'content_min', priority: 'value', files: 'owned_files', depends: 'depends_on' };
  for (const n of newOnes)
    for (const [wrong, right] of Object.entries(WRONG_NAMES))
      if (Object.hasOwn(n, wrong)) warned.push(`WARNING: ${n.id}: the queue does not read "${wrong}"; the field is ${right}.`);
  // Any other field no task has (lib/taskFields.js), with the nearest known one: `owns` for owned_files (live test).
  // PLAN-1: new_files is read here (lib/startChecks.js addCheckLines), so it is no unknown field whatever the list says.
  for (const d of dropped) warned.push(TF.droppedWarning(d.id, d.fields));
  for (const n of newOnes)
    for (const u of TF.unknownFields(n, [...Object.keys(WRONG_NAMES), 'new_files'])) warned.push(TF.unknownFieldWarning(n.id, u));
  for (const [i, note] of typeNotes.entries()) if (note) warned.push(`WARNING: ${newOnes[i].id}: ${note}.`);
  if (types) for (const n of newOnes) warned.push(...TT.taskLines(n, types));
  // CX-0a fix round 1 (L4): a client that only runs read-only here, given writing work (class K, D or D+).
  for (const n of newOnes) warned.push(TF.clientWarning(n));
  for (const n of newOnes) warned.push(require('./lib/doneCheck.js').doneWhenWarning(n.id, n.done_when, { root: GIT_ROOT }));
  warned.push(...descriptionWarning, ...notBuilding, ...zoneNotes, ...addLines);
  // Owning a protected path is what lets a change there past the merge guard, so it should not happen unnoticed.
  const protectedPaths = autoAcceptContext(read()).protectedPaths;
  // The start checks' lines as fill will read them (nothing skipped), for rememberAdd below.
  const startLines = new Map();
  for (const n of newOnes) {
    const owned = PR.ownsProtected(n, protectedPaths);
    if (owned) warned.push(sc().ownsProtectedLine(n.id, owned));
    // The grant, refusal and NOTE lines for the named protected paths replace the protected-path WARNING (and PS-1
    // skips the named_protected files and the words that are no file).
    const fq = filesQuestions.find((x) => x.id === n.id);
    if (fq) warned.push(...filesGrantLines(fq));
    const named = fq ? null : PR.missionNamesProtected(n, protectedPaths);
    if (named) warned.push(sc().namesProtectedLine(n.id, named));
    // The checks before a task starts (PS-1..3, lib/startChecks.js): named paths it does not own, empty ownership on
    // K/D/D+, a D/D+ without a size. Warnings only; start says them again. The protected path has its own line.
    // Not for a track's proposal: a track needs only id, title and mission, and the owner decides the rest on approval;
    // the lines come at the start, where the orchestrator reads them.
    // OF-1 (FR-40): a task with no owned_files gets ONE line with what happens later and the fix; it replaces the
    // shorter PS-2 line (lib/startChecks.js emptyOwnershipLine). Not for a track's proposal: the track cannot run the
    // `edit <id> --files` fix it names, and the orchestrator gets the PS-2 line at start and fill, like the lines above.
    const noFiles = track ? null : noOwnedFilesLine(n, protectedPaths);
    warned.push(noFiles);
    // The size advice above stands for these two (sizeLines).
    const sizeSaid = [sc().sizeNotSetLine(n, { ravenseat: CLI }), sc().tooBigLine(n, { ravenseat: CLI })];
    const skip = [...(named ? [named] : []), ...(fq?.namedProtected ?? []), ...(fq?.words ?? [])];
    const checked = track ? [] : startCheckLines(n, { skip });
    if (!track && !skip.length) startLines.set(n.id, checked);
    if (!track)
      for (const l of checked)
        if (!sizeSaid.includes(l) && !(noFiles && l.startsWith(`WARNING: ${n.id}: class `) && l.includes('with no owned_files'))) warned.push(l);
    // FEEDBACK #77: invisible or control characters in the mission (a bidi override the author meant as escape text),
    // one line naming the code points (lib/helperScan.js hiddenCharWarning). The mission file is read when it is one.
    // TASKQ-HINTS-1: an orchestrator-written guard task already got the same WARNING from addCheckLines (guardWordLine).
    {
      const mn = require('./missionText.js').mustNeverWarning(n, { gates: CONFIG.gates, protectedPaths });
      if (mn && !addLines.some((l) => l.startsWith(`WARNING: ${n.id}: a guard task (`))) warned.push(mn);
    }
    // TASKQ-HINTS-1: not in lite mode, and not for a mechanical add (lib/startChecks.js failurePathsWanted).
    if (!track && sc().failurePathsWanted(n, { lite: LITE }))
      warned.push(...require('./missionText.js').failurePathsCheck(n, readMission(n).text).lines);
    warned.push(require('./lib/helperScan.js').hiddenCharWarning(n.id, readMission(n).text, 'mission'));
    // TRIAL-IN-TRACK-1: also for a track's proposal, which is where MIX-LIVE-1 style missions come from.
    warned.push(require('./missionText.js').queueRunWarning(n.id, readMission(n).text));
  }
  // Better ownership from the start: files earlier tasks changed together with the new task's files (lib/ownershipHints.js).
  const all = read().tasks ?? [];
  for (const n of newOnes) warned.push(...require('./lib/ownershipHints.js').hintLines(n, all, { ravenseat: CLI }));
  // A track was just told it has nothing to do about the project; these are for whoever approves.
  if (!track) warned.push(...added.projectWarnings.map((x) => `WARNING: ${x}`));
  warned.push(...added.planWarnings.map((x) => `WARNING: ${x}`));
  // Two warnings tasks can have in common: no project or feature, and a link problem.
  const missingIds = newOnes.map((n) => n.id).filter((id) => withoutProject.includes(id) || withoutFeature.includes(id));
  const folded = sc().foldWarnings(newOnes.map((n) => n.id), warned, {
    shared: [
      { ids: missingIds, line: missingLine },
      { ids: links.filter((r) => r.problems.length).map((r) => r.id), line: (ids) => linkWarningLine(links.filter((r) => ids.includes(r.id)), 'added') },
    ],
    ownedOf: (id) => all.find((t) => t.id === id)?.owned_files ?? [],
    isProtected: (f) => require('./lib/ownedFilesAdd.js').isProtected(f, protectedPaths),
    ravenseat: CLI,
  });
  for (const l of folded.lines) console.log(l);
  // Said to the orchestrator only when it is the one that reads this: not a proposal (a plugin, an agent or a track reads
  // it, also when the owner's rules accepted it), and not a task the queue writes itself (that caller drops the output).
  const { mechanicalAdd } = require('./lib/ownershipHints.js');
  const readHere = new Set(waiting.filter((id) => !added.autoAccepted.some((x) => x.id === id)));
  rememberAdd(all.filter((t) => newOnes.some((n) => n.id === t.id)), folded.full, {
    startLines: (t) => (readHere.has(t.id) && !mechanicalAdd(t) ? (startLines.get(t.id) ?? startCheckLines(t)) : null),
  });
  const linked = [...new Set(newOnes.map((n) => n?.plan).filter(Boolean))];
  if (linked.length) console.log(`Linked to plan entry: ${linked.join(', ')} (in-queue automatically)`);
  if (added.phaseEnded.length)
    console.log(`Phase plan removed (has queue tasks now): ${added.phaseEnded.join(', ')}`);
  if (added.question.length) console.log(`Question text set: ${added.question.join(', ')}`);
  if (added.withoutText.length)
    console.log(
      `WARNING: question without text (shown without text in "Waiting on you"): ${added.withoutText.join(', ')}. ` +
        'Add them in "question" in the add file, or: ravenseat question <id> --text "..." --type <type>.',
    );
}

/**
 * ISSUE-LINK-KEEP-1: the plan's only task takes over the plan's issue link (`issues import` makes a plan by default), so
 * `issues report` finds it. With more tasks for the plan, in this add or from before (archive included, cancelled ones
 * not), nothing is copied, or the issue would get a comment (or be closed) per task. A link of its own always wins.
 * Changes the tasks in `newOnes`; returns one note per plan whose issue was not copied.
 */
function linkPlanIssues(queue, newOnes) {
  const IL = require('./lib/issueLink.js');
  const notes = [];
  for (const id of new Set(newOnes.map((n) => n?.plan).filter(Boolean))) {
    const issue = IL.issueView(P.findEntry(readPlans(), id)?.issue);
    const mine = newOnes.filter((n) => n?.plan === id);
    const without = mine.filter((n) => n.issue == null);
    if (!issue || !without.length) continue;
    const before = require('./lib/queueArchive.js').withArchive(queue, FOLDER).tasks.filter((t) => t?.plan === id && t.status !== 'cancelled');
    if (mine.length + before.length === 1) mine[0].issue = { repo: issue.repo, number: issue.number };
    else
      notes.push(
        `plan ${id} has the issue ${issue.repo}#${issue.number} and more than one task, so ${without.map((n) => n.id).join(', ')} got no link to it; set it on the task that closes it: ${CLI} edit <id> --issue ${issue.repo}#${issue.number}`,
      );
  }
  return notes;
}

/**
 * The answer of `add --dry` (PC-3): what would be added, with the status each task would get, and the warnings; nothing
 * is written. With --answer-json one JSON line { ok, dry, changed, added, tasks, warnings, linkProblems }: the board's
 * "Add to queue" shows it as the preview and sends `changed` (the queue's version it was built on) back as
 * --expect-changed when the owner confirms.
 */
function dryAddAnswer(added, stored, newOnes, { track, json, dropped = [], sizeLines = [], typeMatch = [] }) {
  const links = linkProblems(newOnes);
  const warnings = [
    ...(json ? sizeLines : []), // as text they are said before this
    ...dropped.map((d) => require('./lib/taskFields.js').droppedWarning(d.id, d.fields)),
    ...typeMatch,
    ...(track ? [] : added.projectWarnings),
    ...added.planWarnings,
    ...newOnes.map((n) => desc().descriptionWarning(n.id, n.description)).filter(Boolean),
  ];
  const { withoutProject, withoutFeature } = added.missing;
  if (withoutProject.length && !track)
    warnings.push(`without project (ends up in ${L.WITHOUT_PROJECT}): ${withoutProject.join(', ')}`);
  for (const x of added.autoAccepted) warnings.push(`${x.id} would be auto-accepted by the owner's rules (${x.reason})`);
  const tasks = stored.map((o) => ({
    id: o.id,
    title: o.title,
    class: o.class,
    domain: o.domain,
    project: o.project ?? null,
    feature: o.feature ?? null,
    plan: o.plan ?? null,
    status: o.status,
    owned_files: o.owned_files ?? [],
  }));
  if (json) {
    console.log(
      JSON.stringify({
        ok: true,
        dry: true,
        changed: added.changedBefore,
        added: added.result,
        tasks,
        warnings,
        ...(withoutFeature.length ? { withoutFeature } : {}),
        linkProblems: linkProblemsJson(links),
      }),
    );
    return;
  }
  console.log(`Dry run, nothing added. Would add: ${added.result.map((r) => `${r.id} (${r.status})`).join(', ')}`);
  for (const w of warnings) console.log(w.startsWith('WARNING') ? w : `WARNING: ${w}`);
  printLinkWarning(links, 'checked');
}

/**
 * The protected paths each new task's title, mission or done_when names without owning them (lib/startChecks.js
 * protectedNamedPaths). OWN-ADDQ registered Q-<id>-FILES for them; GRANT-TIER-1 (owner 14.12) moved the question to
 * receive, where the branch diff says what really changed: here a plausible file is granted (GRANT-FILTER-1, logged), a
 * hotspot or another task's file is refused (a line), a hard-list file is recorded as `named_protected` on the task (a
 * NOTE, no question, nothing to wait on), and a word that is no file gets a NOTE. Inside the add's edit (the caller
 * holds the lock; the tasks are already in queue.tasks). Off in lite mode. Since SETTINGS-CUT-B2 a leftover
 * planChecks.missionPaths false no longer turns the auto-grant off (the key is retired; doctor names it): the grant
 * still skips hotspots, other tasks' files and the hard list, and logs each grant (cicd-RV36). A
 * failure costs the lines (the error is returned), never the add.
 * @returns {{ id: string, files: string[], granted?: object[], refused?: object[], namedProtected?: string[], words?: string[], error?: string }[]}
 */
function registerFilesQuestions(queue, newOnes) {
  const out = [];
  try {
    const SC = sc();
    if (!SC.setup(CONFIG).missionPaths || LM.isLite(CONFIG)) return out;
    const GD = require('./lib/grantDecision.js');
    const OFA = require('./lib/ownedFilesAdd.js');
    const H = require('./lib/hotspots.js');
    const hotspots = H.hotspotsOf(CONFIG);
    const protectedPaths = autoAcceptContext(queue).protectedPaths;
    for (const n of newOnes) {
      const o = queue.tasks.find((x) => x?.id === n?.id);
      if (!o || require('./lib/taskFields.js').deliveryOf(o) === 'report') continue;
      const text = n?.mission == null ? '' : (readMission(n).text ?? '');
      // The same exists / ignored probes as the start check: without them a gitignored path made a false question.
      const probes = pathProbes();
      // GRANT-TIER-1: a named word that is no file (not there and no plausible new file: a bare word, a folder name
      // that is not a folder, a capitalised word) gets one NOTE line, never a question (lib/startChecks.js notFiles).
      const { files: named, words } = SC.splitNotFiles(SC.protectedNamedPaths({ ...o, mission: text }, protectedPaths, probes), probes.exists);
      // GRANT-FILTER-1: one decision per named file (lib/grantDecision.js). A plausible file is granted now (logged as
      // a remark by auto-grant and a "files-auto-granted" time row after the write, listed at receive); a refused one
      // (a hotspot, another active task's file) is a line. A plausible file the mission names only in a sentence that
      // forbids a change is neither granted nor asked.
      const split = GD.splitNamed({ ...o, mission: text }, named, {
        tasks: queue.tasks,
        protectedPaths,
        isHotspot: (p) => H.isHotspot(p, hotspots),
        config: CONFIG,
      });
      // ASK-LESS-1: strict, since the file is here only because the mission names it, so "do not print X" gives no file either.
      const forbidden = new Set(SC.forbiddenPaths({ ...o, mission: text }, split.grant.map((g) => g.path), { strict: true }));
      const granted = split.grant.filter((g) => !forbidden.has(g.path));
      if (granted.length) {
        o.owned_files = [...(o.owned_files ?? []), ...granted.map((g) => g.path)];
        o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${new Date().toISOString()} ${OFA.grantedRemark(granted, { when: 'at add', by: GD.GRANT_BY })}`];
      }
      // GRANT-TIER-1: no Q-<id>-FILES at add any more. A file the decision asks for is only recorded on the task as
      // named_protected; receive asks the owner only when the branch really changes it (lib/ownedFilesAdd.js
      // receiveLines, after the text-edit rule, cli/merge/receive.mjs grantByRule).
      const namedProtected = split.ask;
      if (namedProtected.length) o.named_protected = [...new Set([...(Array.isArray(o.named_protected) ? o.named_protected : []), ...namedProtected])];
      if (granted.length || split.refuse.length || namedProtected.length || words.length)
        out.push({ id: o.id, files: [], granted, refused: split.refuse, namedProtected, words });
    }
  } catch (e) {
    out.push({ id: '(add)', files: [], error: String(e?.message ?? e) }); // error-ignored: the lines only, never the add
  }
  return out;
}

/**
 * OWNED-FILES-AUTO-1: the test files of the owned source files go into owned_files at add (cli/add.mjs ownTestFiles),
 * inside the add's edit. baseFiles is null in lite mode and with planChecks.addChecks off: nothing is added then. A
 * failure costs the files (the NOTE stays), never the add.
 */
function ownTestsAtAdd(queue, stored, newOnes, baseFiles) {
  if (!baseFiles) return [];
  try {
    const H = require('./lib/hotspots.js');
    const hotspots = H.hotspotsOf(CONFIG);
    return ownTestFiles(stored, {
      baseFiles,
      tasks: queue.tasks,
      protectedPaths: autoAcceptContext(queue).protectedPaths,
      isHotspot: (p) => H.isHotspot(p, hotspots),
      config: CONFIG,
      root: GIT_ROOT,
      // The stored mission may be a file path by now (moveLongMission); newOnes keeps the text.
      missionOf: (t) => withMissionText(newOnes.find((n) => n?.id === t.id) ?? t).mission,
      ravenseat: CLI,
    });
  } catch (e) {
    console.error(`NOTE: the test files of the owned source files were not added (${e?.message ?? e}).`);
    return []; // error-ignored: said on stderr; the add goes on and the NOTE names the test files
  }
}

/**
 * GRANT-FILTER-1: the lines after the add for the named files the decision granted (lib/grantDecision.js; logged) or
 * refused (a hotspot or another active task's file: never a question).
 */
function filesGrantLines(fq) {
  const out = [];
  if (fq.granted?.length)
    out.push(
      `AUTO-GRANT: ${fq.id} owns ${fq.granted.map((g) => `${g.path} (${g.reason})`).join(', ')} without an owner question ` +
        `(by auto-grant, lib/grantDecision.js; logged as "${AA_FILES_GRANTED_EVENT}" and listed at receive). To take one back: ${CLI} edit ${fq.id} --files <the list without it>.`,
    );
  for (const r of fq.refused ?? []) out.push(`NOT GRANTED: ${fq.id} names ${r.path} (${r.reason}).`);
  // GRANT-TIER-1: no question at add. A word that is no file, and a protected file the mission only names.
  for (const w of fq.words ?? []) out.push(`NOTE: ${fq.id} mentions ${w}; not a file, no question.`);
  if (fq.namedProtected?.length) out.push(sc().namedProtectedNote(fq.id, fq.namedProtected));
  return out;
}

/**
 * The OF-1 WARNING for a new task with no owned_files (lib/ownedFilesAdd.js noOwnedFilesWarning), with the protected
 * paths its title or mission names as a ready --files suggestion; null when it has files. A failure costs the line only.
 */
function noOwnedFilesLine(n, protectedPaths) {
  try {
    if ((n?.owned_files ?? []).length) return null;
    const SC = require('./lib/startChecks.js');
    // Lite mode (no ownership there) turns this line off too.
    if (!SC.setup(CONFIG).emptyOwnership || LM.isLite(CONFIG)) return null;
    const text = n?.mission == null ? '' : (readMission(n).text ?? '');
    const named = SC.missionPaths({ ...n, mission: text });
    const PR2 = require('./lib/queueProposals.js');
    const literal = PR2.missionNamesProtected({ ...n, mission: text }, protectedPaths);
    return require('./lib/ownedFilesAdd.js').noOwnedFilesWarning(n, { protectedPaths, named: literal ? [...named, literal] : named, cli: CLI });
  } catch {
    return null; // error-ignored: a warning line, never a stop of the add
  }
}

/** The task with its mission as text (a mission file is read), for the pure checks in lib/startChecks.js. */
function withMissionText(n) {
  try {
    return { ...n, mission: n?.mission == null ? '' : (readMission(n).text ?? '') };
  } catch {
    return { ...n, mission: '' }; // error-ignored: an unreadable mission file costs the text checks, never the add
  }
}

/**
 * PLAN-1: the base branch's files (git ls-tree of refs/heads/<base> in the queue's repo), or null when git cannot list
 * them (no repo, no base branch): the checks then refuse nothing. GIT_* repo variables are dropped, as taskEdit's baseGit.
 */
function baseFileList() {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_REPLACE_REF_BASE', 'GIT_NAMESPACE'])
    delete env[k];
  if (!BASE || !GIT_ROOT) return null;
  const r = spawnSync('git', ['--no-replace-objects', '-c', 'core.quotepath=off', '-C', GIT_ROOT, 'ls-tree', '-r', '--name-only', `refs/heads/${BASE}`], {
    encoding: 'utf8',
    env,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

/**
 * PLAN-1: the add checks' lines for the tasks just added, against the queue as written (lib/startChecks.js
 * addCheckLines; the rank is the queue's score, so "a higher-ranked waiting task" is the one the queue starts first).
 * A failure costs the lines, never the add.
 */
function addCheckAfter(newOnes, baseFiles) {
  try {
    const queue = read();
    const tasks = queue.tasks ?? [];
    const rank = (t) => L.score(t, tasks, Date.now(), queue.projects ?? {});
    const out = [];
    for (const n of newOnes) {
      if (!n || typeof n !== 'object') continue;
      const stored = tasks.find((x) => x.id === n.id) ?? n;
      out.push(...sc().addCheckLines(withMissionText({ ...stored, mission: n.mission }), { config: CONFIG, baseFiles, tasks, rank, lite: LM.isLite(CONFIG), size: false, ravenseat: CLI }).lines);
    }
    return out;
  } catch {
    return []; // error-ignored: advice lines; the tasks are already added
  }
}

/** The statuses `task-checks` looks at: the tasks that have not started yet. */
const TASK_CHECK_STATUSES = ['proposed', 'waiting'];

/**
 * `ravenseat task-checks [<id>...] [--json]` (PLAN-1 / AUDIT-1): the add checks (lib/startChecks.js addCheckLines) over
 * the open tasks (proposed and waiting), or the named ones, without writing anything. What add would refuse now is an
 * ERROR line here, since the task is already in the queue. Exit 0 always: advice for the orchestrator and the owner,
 * which a by-hand audit did before (69 tasks with problems on 10.12).
 */
export function cmdTaskChecks() {
  const ids = positional(1, []).filter((x) => !String(x).startsWith('--'));
  const json = a.includes('--json');
  const LITE = LM.isLite(CONFIG);
  if (LITE || !sc().setup(CONFIG).addChecks) {
    const why = LITE ? 'lite mode has no ownership' : 'planChecks.addChecks is false';
    if (json) console.log(JSON.stringify({ ok: true, checked: 0, tasks: [], off: why }));
    else console.log(`task-checks: nothing checked (${why}).`);
    return;
  }
  const queue = read();
  const tasks = queue.tasks ?? [];
  const unknown = ids.filter((id) => !tasks.some((x) => x.id === id));
  if (unknown.length) die(`task-checks: unknown task(s): ${unknown.join(', ')}`);
  const pick = ids.length ? tasks.filter((x) => ids.includes(x.id)) : tasks.filter((x) => TASK_CHECK_STATUSES.includes(x.status));
  const baseFiles = baseFileList();
  const rank = (t) => L.score(t, tasks, Date.now(), queue.projects ?? {});
  const found = [];
  for (const t of pick) {
    const r = sc().addCheckLines(withMissionText(t), { config: CONFIG, baseFiles, tasks, rank, ravenseat: CLI });
    const lines = [...r.errors.map((e) => `ERROR: ${t.id}: ${e} (add would refuse this now)`), ...r.lines];
    if (lines.length) found.push({ id: t.id, errors: r.errors, lines });
  }
  if (json) {
    console.log(JSON.stringify({ ok: true, checked: pick.length, baseFiles: baseFiles != null, tasks: found }));
    return;
  }
  for (const f of found) for (const l of f.lines) console.log(l);
  console.log(
    `task-checks: ${pick.length} task(s) checked, ${found.length} with findings` +
      `${baseFiles == null ? ' (no base branch file list: the owned-path check was skipped)' : ''}.`,
  );
}

/**
 * The PG-5 NOTE lines for the tasks just added: one per task in an accepted sensitive zone (lib/catalogZones.js). The
 * catalog is read once; a mission file is read only when a zone exists. A failure costs the lines, never the add.
 */
function zoneNoteLines(added) {
  try {
    const Z = require('./lib/catalogZones.js');
    const zf = Z.zonesOnDisk();
    if (zf.empty) return [];
    const out = [];
    const tasks = read().tasks ?? [];
    for (const n of added) {
      const stored = tasks.find((x) => x.id === n.id) ?? n;
      const m = readMission(stored);
      const line = Z.noteLine(n.id, zf(stored, { missionText: m.error ? null : m.text }));
      if (line) out.push(line);
    }
    return out;
  } catch {
    // error-ignored: the note is advice; the tasks are already added
    return [];
  }
}

/**
 * The PG-8 line for the tasks just added, or null (lib/planGate.js largeBatchLine). The pace is the estimate done per
 * week in the last 28 days, when at least five tasks were done there. A failure costs the line, never the add.
 */
function largeBatchWarning(added) {
  try {
    const G = require('./lib/planGate.js');
    const pace = G.weekPace(read().tasks ?? [], { estimate: L.estimate });
    return G.largeBatchLine(added, { pace, estimate: L.estimate });
  } catch {
    // error-ignored: the warning is advice; the tasks are already added
    return null;
  }
}

/** `ravenseat classify` (the usage is at the top of queue.mjs). */
export function cmdClassify() {
  // ---- Project proposals ----
  // The same proposals add prints (queueLogic.suggestProject): longest prefix, the plan in source/mission, fileRoot. Without
  // --execute nothing is changed.
  const json = a.includes('--json');
  const rowText = (r) => `  ${r.id.padEnd(14)} ${r.now} → ${r.proposed ?? '?'}  (${r.reason})`;
  if (val('--file')) {
    let content;
    try {
      content = SF.parseJson(fs.readFileSync(val('--file'), 'utf8'));
    } catch (e) {
      die(`classify: could not read ${val('--file')}: ${e.message}`);
    }
    const newOnes =
      content && !Array.isArray(content) && content.id === undefined && 'tasks' in content
        ? [].concat(content.tasks ?? [])
        : [].concat(content);
    const register = read().projects ?? {};
    const rows = newOnes.map((n) => ({ id: n?.id ?? '(without id)', ...L.suggestProject(n, register) }));
    if (json) console.log(JSON.stringify({ ok: true, proposed: rows }));
    else
      for (const r of rows)
        console.log(
          `  ${String(r.id).padEnd(14)} ${r.pid ?? 'Sort'}${r.signal ? ` (${r.signal})` : ''}: ${r.reason}${r.safe ? '' : ' [uncertain]'}`,
        );
  } else {
    const filter = { withoutProject: a.includes('--without-project'), disagreeing: a.includes('--disagree') };
    if (a.includes('--execute')) {
      const r = editLogged('classify', (queue) => {
        const k = L.classifyQueue(queue, filter);
        if (!k.move.length) return { ...k, changed: [] };
        const s = L.editMany(
          queue,
          k.move.map((x) => ({ id: x.id, project: x.proposed })),
          { by: byName() },
        );
        if (s.error.length) die(`Nothing changed:\n  ${s.error.join('\n  ')}`);
        return { ...k, changed: s.changed };
      });
      if (json) console.log(JSON.stringify({ ok: true, ...r, log: lastEntry?.nr ?? null }));
      else {
        console.log(`Set project on ${r.changed.length} task(s).`);
        for (const x of r.move) console.log(rowText(x));
        if (r.sort.length)
          console.log(`Sort (${r.sort.length}; decided by the owner, not changed automatically):`);
        for (const x of r.sort) console.log(rowText(x));
        if (undoHint()) console.log(undoHint());
      }
    } else {
      const k = L.classifyQueue(read(), filter);
      if (json) console.log(JSON.stringify({ ok: true, ...k }));
      else {
        console.log(
          `Proposed (${k.move.length}; set with ravenseat classify --execute${filter.withoutProject ? ' --without-project' : ''}${filter.disagreeing ? ' --disagree' : ''}):`,
        );
        for (const x of k.move) console.log(rowText(x));
        console.log(
          `Sort (${k.sort.length}; uncertain or disagreeing, fix with ravenseat edit-many --file <json> [{ "id", "project" }]):`,
        );
        for (const x of k.sort) console.log(`${rowText(x)} [${x.type}]`);
        const pre = L.prefixWarnings(read().projects ?? {});
        for (const x of pre) console.log(`WARNING: ${x}`);
      }
    }
  }
}
