// =============================================================
// cli/inspection.mjs: the inspection queue and the guard registry.
//
//   ravenseat inspection [--json]                 scans the time log for failures that repeat (lib/failureSignature.js,
//                                                 lib/inspection.js), proposes a guard for each one over the threshold
//                                                 (a `proposed` task INSP-<n>; the owner approves, cancels or snoozes it)
//                                                 and lists the entries. The state is <dataFolder>/inspection.json.
//   ravenseat inspection snooze <id> [--days 14]  holds an entry (by its proposal task or its signature) until a date,
//                                                 and cancels its proposal; what the owner granted it (its extra
//                                                 files, its -FILES question) is kept and owned by the next one (FR-85)
//   ravenseat guards [--json]                     the guard registry (lib/guardRegistry.js) with the measures from the
//                                                 gate rows
//                                                 and an INFO line for a gate guard with 0 runs after
//                                                 learning.idleGuardDays (0 is off; lib/quickGate.js)
//   ravenseat guards add [--from-task <id>] --kind gate|instruction|review|none --title "..." --explain "..."
//        [--command "<gate command>"] [--runner "<suite command>"] [--against "<lesson>"] [--signature <id>] [--task <id>]
//        [--class <failure class> [--area <path|*>]]
//                                                 adds an entry to the registry file in THIS tree (a track's worktree:
//                                                 the entry is merged with the change). --from-task fills the task, the
//                                                 title and what it guards against from an inspection proposal, or the
//                                                 class and area from a gate task proposed from the finding log.
//                                                 --class is checked against this tree's failure classes (the core ones
//                                                 and docs/queue/failure-classes.json); pass --area '*' for the whole
//                                                 project (omitting --area does not wildcard every area).
//   ravenseat guards retire <id>                  marks an entry retired (it stays in the file)
//   ravenseat guards fixture <id> <path>          names the red fixture of a gate entry (GF-4): a test file, relative
//                                                 to the repo root, that is red without the guard. Doctor checks only
//                                                 that it exists (learning.fixtureCheck); nothing runs it. Also
//                                                 --fixture <path> on guards add.
//
// The pulse (cli/orchestrator.mjs) runs the same scan at most once an hour (inspectionPulseLines). Nothing here builds,
// approves or runs anything: a proposal waits for the owner like any other. Tested in __tests__/inspectionFlow.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, CLI, CONFIG, die, FILE, FOLDER, HERE, LM, MAIN_TREE, read, require, ROOT, TIME_LOG, val } from './context.mjs';
import { addTask, ensureProject } from './kickstart.mjs';

const I = () => require('./lib/inspection.js');
/** The cap of the queue.mjs cancel child (LH-T6). */
const CHILD_TIMEOUT_MS = 120_000;
const GR = () => require('./lib/guardRegistry.js');
const FS = () => require('./lib/failureSignature.js');
const QA = () => require('./lib/queueArchive.js');
const FR = () => require('./lib/findingRepeats.js');
const KBG = () => require('./lib/knownBugGate.js');
const QG = () => require('./lib/quickGate.js');

const STATE_FILE = path.join(FOLDER, 'inspection.json');
const QUEUE_PATH = path.join(HERE, 'queue.mjs');
const DAY_MS = 86_400_000;
/** The pulse scans at most this often. */
const PULSE_EVERY_MS = 60 * 60_000;

const setup = () => I().setupOf(CONFIG);
// The register resolves the setting (lib/store/families.js treeFileOf, family 'guards'); its default is GR.DEFAULT_FILE.
const registryRel = () => String(require('./lib/store/families.js').treeFileOf('guards', CONFIG) || GR().DEFAULT_FILE);
/**
 * How a gate task ends with `guards add` (lib/knownBugGate.js gateTask record): the command and the registry file the
 * track writes in its worktree, so every gate task is recorded in the registry (0i section 3.7 point 5).
 */
export const guardRecord = () => ({ cli: CLI, registryFile: registryRel() });
const registryIn = (tree) => path.join(tree, registryRel());

/** Detected project stacks from the last Checks report (if any), for BYO-safe gate test paths (K2). */
export function detectedStacks() {
  const report = readJson(path.join(FOLDER, 'checks-report.json'));
  return Array.isArray(report?.stacks) && report.stacks.length ? report.stacks : null;
}

/** Optional custom guard test folder from queue.config.json (`gates.guardDir`), or null. */
export const guardDirOf = () => (typeof CONFIG.gates?.guardDir === 'string' && CONFIG.gates.guardDir.trim() ? CONFIG.gates.guardDir.trim() : null);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // missing or broken: the scan rebuilds it from the time log
  }
}

/** Writes a file atomically (lib/store/fileBackend.js: a unique tmp file and a rename, the tmp removed on a failure). */
function writeAtomic(file, text) {
  require('./lib/store/fileBackend.js').writeText(file, text);
}

// The store (lib/store/, LAGRING-1a): guards add takes its G-id from store.nextId('G'), reserved in the data folder every
// worktree shares, so a track's branch and the main tree never hand out the same id; and add and retire run under the
// store lock, so two at once in one tree keep both entries.
const store = () => require('./lib/store/index.js').openStore({ folder: FOLDER, tree: MAIN_TREE });

const readState = () => readJson(STATE_FILE);
const saveState = (state) => writeAtomic(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);

/** The registry in a tree. A broken file stops a write, never a read: a read shows it as empty with the problem. */
function readRegistry(tree) {
  const file = registryIn(tree);
  let raw = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    raw = null;
  }
  return { file, ...GR().parse(raw) };
}

/** The gate and ciWatch rows of the time log from `fromMs` (null = the whole history). */
function timeRows(fromMs) {
  try {
    // GP-1: the proof rows (measures.proof, lib/guardProve.js) beside the gate rows, from the same text
    const raw = require('./lib/timeLogArchive.js').readText(TIME_LOG, { from: fromMs });
    return [...FS().rowsFromText(raw), ...require('./lib/guardProve.js').rowsFromText(raw)];
  } catch {
    return []; // no log yet
  }
}

/** The tasks in the queue and in the archive. given: the caller's already-read queue (no second read of queue.json). */
function allTasks(given = null) {
  const queue = given ?? (fs.existsSync(FILE) ? read() : { tasks: [] });
  const archived = {};
  for (const o of QA().load(FOLDER).tasks) archived[o.id] = o;
  return { tasks: queue.tasks ?? [], archived };
}

/**
 * One scan: the entries from the time log, and a proposal for each due one. Returns the new state and the proposals
 * added ({ id, entry }), plus the add errors.
 */
function scanAndPropose({ now = Date.now() } = {}) {
  const s = setup();
  const { tasks, archived } = allTasks();
  const occurrences = FS().occurrences(timeRows(now - s.windowDays * DAY_MS));
  const { state, due } = I().scan(readState(), { occurrences, tasks, archived, now, setup: s });
  const added = [];
  const errors = [];
  if (due.length && fs.existsSync(FILE)) {
    const lite = LM.isLite(CONFIG);
    if (!lite) ensureProject();
    const known = [...tasks, ...Object.values(archived)];
    // FR-85: a snoozed entry's held grant: the answers (also archived ones) decide which held files the new task owns.
    const resolutions = due.some((e) => e.held) ? (QA().withArchive(read(), FOLDER).resolutions ?? {}) : {};
    const stacks = detectedStacks();
    const guardDir = guardDirOf();
    for (const entry of due) {
      const id = I().nextId(known);
      const granted = entry.held ? I().grantedFiles(entry, resolutions) : null;
      const task = { ...I().proposalTask({ id, entry, cli: CLI, lite, registryFile: registryRel(), granted, stacks, guardDir }), ...(lite ? {} : { project: 'cicd' }) };
      const r = addTask(task);
      if (!r.ok) {
        errors.push(`${entry.id}: ${r.output}`);
        continue;
      }
      known.push({ id });
      I().recordProposal(state, entry.id, id, new Date(now).toISOString());
      added.push({ id, entry });
    }
  }
  saveState(state);
  // The finding log's proposals after the inspection's own, so both see the same cap: INSP first, as before.
  const ledger = ledgerPropose({ now });
  return { state, added, errors: [...errors, ...ledger.errors], ledger: ledger.added };
}

/** How far back the finding log is read: the window, but at least half a year, so an older guard or fix is seen. */
const LEDGER_HISTORY_DAYS = 180;

/**
 * The repeat count on class and area from the finding log (lib/findingRepeats.js), read-only: the rows, the guards from
 * the registry and the done gate tasks, and the result. With learning.repeats off nothing is read. `tasks` are the
 * queue's tasks with the archived ones, so the Checks tab can say what became of each due class as a proposal.
 * @returns {{ setup: object, rows: object[], result: { entries: object[], due: object[], guardFailed: object[] }, classes: object[], tasks: object[] }}
 */
export function ledgerScan({ now = Date.now() } = {}) {
  const s = FR().setupOf(CONFIG);
  const classes = require('./lib/failureClasses.js').classesFor(MAIN_TREE).classes;
  const empty = { entries: [], due: [], guardFailed: [] };
  if (!s.repeats) return { setup: s, rows: [], result: empty, classes, tasks: [] };
  const since = now - Math.max(s.windowDays, LEDGER_HISTORY_DAYS) * DAY_MS;
  const { rows } = require('./lib/findingLog.js').read(undefined, { since, includeArchive: true });
  const { tasks, archived } = allTasks();
  const known = [...tasks, ...Object.values(archived)];
  const guards = FR().guardsFrom({ registry: readRegistry(MAIN_TREE).registry, tasks: known });
  return { setup: s, rows, result: FR().scan(rows, { now, setup: s, guards }), classes, tasks: known };
}

/**
 * The guard proposals from the finding log (learning.proposals, off by default): one gate task per due class and area,
 * through the same rules as a GATE line (lib/knownBugGate.js decide: the same one again extends it, a cancelled one stays
 * declined, and the cap is shared). Always proposed, never approved here, whatever gates.fromKnownBugs says: the owner
 * opted in to proposals, not to agent work starting by itself. Never throws.
 * @returns {{ added: { id: string, entry: object }[], errors: string[] }}
 */
function ledgerPropose({ now = Date.now() } = {}) {
  const out = { added: [], errors: [] };
  try {
    if (!FR().setupOf(CONFIG).proposals || !fs.existsSync(FILE)) return out;
    const { result, classes, rows, setup } = ledgerScan({ now });
    // XR-3: the H/M findings a review judged catchable (gate, probe, test, instruction) ride on the same switch and the
    // same cap, after the repeats. The gate kind has the same title per class and area, so a repeat proposed above
    // is extended, not doubled, and one decline holds for both.
    const entries = [...result.due, ...FR().catchableEntries(rows, { now, setup })];
    if (!entries.length) return out;
    if (!LM.isLite(CONFIG)) ensureProject();
    const stacks = detectedStacks();
    const guardDir = guardDirOf();
    for (const entry of entries) {
      const queue = read();
      const known = [...(queue.tasks ?? []), ...Object.values(allTasks().archived)];
      const line = entry.kind === 'instruction';
      const title = line ? FR().instructionTitle(entry, classes) : FR().gateTitle(entry, classes);
      const d = KBG().decide({ title, tasks: known, mode: 'propose', ...(line ? { kind: FR().isInstruction } : {}) });
      // full: wait for a free slot (the next scan tries again); extend, exists, declined: nothing new to add.
      if (d.action !== 'add') continue;
      const id = KBG().nextId(known);
      const recipe = line ? null : lastRecipeFor(entry.key);
      const made = line
        ? FR().instructionTask(entry, { id, classes })
        : FR().proposalTask(entry, { id, classes, record: guardRecord(), recipe, stacks, guardDir });
      const task = { ...made, ...(queue.projects?.cicd ? { project: 'cicd' } : {}) };
      const r = addTask(task);
      if (!r.ok) {
        out.errors.push(`${entry.key}: ${r.output}`);
        continue;
      }
      out.added.push({ id, entry });
    }
  } catch (e) {
    out.errors.push(`finding log: ${e?.message ?? e}`);
  }
  return out;
}

/**
 * The recipe the last Checks read offered for a class and area (checks-report.json in the data folder, written by
 * `ravenseat checks`), so the log's own proposal is counted for that recipe too (lib/recipePrecision.js). Only its id and
 * db mark are kept. A damped recipe is never offered there, so it is never attached. No report or no recipe: null, and
 * the proposal counts for its class only.
 */
function lastRecipeFor(key) {
  try {
    const report = JSON.parse(fs.readFileSync(path.join(FOLDER, 'checks-report.json'), 'utf8'));
    const ledger = report?.suggestions?.find((s) => s?.key === 'ledger-recipes')?.ledger;
    const item = ledger?.items?.find((i) => i?.key === key);
    const cls = String(key ?? '').split('@')[0];
    const recipe = item?.recipe ?? (cls ? ledger?.recipesByClass?.[cls] : null);
    return require('./lib/recipePrecision.js').recipeRef(recipe);
  } catch {
    return null; // error-ignored: no Checks read yet; the proposal counts for its class only
  }
}

const ledgerLine = ({ id, entry }) =>
  `INSPECTION: proposed ${id}: ${entry.class} came back ${entry.incidents} times ` +
  `${entry.scope === 'project' ? 'across the project' : `in ${entry.area}`} (finding log). ` +
  `${CLI} approve ${id} lets it be built, ${CLI} cancel ${id} declines it for that class and place.`;

const proposedLine = ({ id, entry }) =>
  `INSPECTION: proposed ${id}: ${entry.name} went red the same way in ${entry.incidents} separate tasks or commits. ` +
  `${CLI} approve ${id} lets it be built, ${CLI} cancel ${id} rejects it, ${CLI} inspection snooze ${id} holds it.`;

/** The pulse's part: a scan at most once an hour, and a line per new proposal. Never stops the pulse. */
export function inspectionPulseLines() {
  try {
    if (!setup().enabled) return [];
    const last = Date.parse(readState()?.scannedAt ?? '');
    if (Number.isFinite(last) && Date.now() - last < PULSE_EVERY_MS) return [];
    const r = scanAndPropose();
    return [...r.added.map(proposedLine), ...r.ledger.map(ledgerLine), ...r.errors.map((e) => `INSPECTION: a proposal could not be added (${e}).`)];
  } catch (e) {
    return [`(The inspection scan failed: ${e?.message ?? e}. Run ${CLI} inspection.)`];
  }
}

/**
 * For pulse-check (cli/pulseCheck.mjs): the entries the pulse's next scan would propose, read-only (the pure scan, no
 * state saved, no task added), and only when the pulse's hourly gate has passed, so the two never disagree.
 * queue: the pulse's already-read queue (BM-AUDIT-2: one read of queue.json per pulse); without it, one read().
 */
export function inspectionDue({ queue = null } = {}) {
  try {
    const s = setup();
    if (!s.enabled || !fs.existsSync(FILE)) return [];
    const state = readState();
    const last = Date.parse(state?.scannedAt ?? '');
    const now = Date.now();
    if (Number.isFinite(last) && now - last < PULSE_EVERY_MS) return [];
    const { tasks, archived } = allTasks(queue);
    const occurrences = FS().occurrences(timeRows(now - s.windowDays * DAY_MS));
    return I().scan(state, { occurrences, tasks, archived, now, setup: s }).due;
  } catch {
    return [];
  }
}

/**
 * The board's part (the Checks tab, cli/checks.mjs): the guard registry with its measures and the inspection entries
 * from the last scan. Read-only: no scan, no proposal. The time log is read only when a gate entry needs its measures.
 */
export function guardsBoard() {
  const s = setup();
  const { file, registry, error } = readRegistry(MAIN_TREE);
  const needsRows = registry.guards.some((g) => g?.kind === 'gate' && g?.command);
  return {
    guards: { file: path.relative(MAIN_TREE, file).replace(/\\/g, '/'), error, ...GR().boardData(registry, needsRows ? timeRows(null) : []) },
    inspection: { mode: s.mode, minRepeats: s.minRepeats, windowDays: s.windowDays, ...I().boardData(readState(), { registry }) },
  };
}

// ---- CI parity for a built gate guard (0i step 9b, lib/quickGate.js) ----

/**
 * The Checks tab's facts for CI parity: the card "add to gates.quick" (facts.quickGate, with learning.quickGateCard on)
 * and the kinds the active gate guards' commands are (facts.guardKinds, with learning.ciParityLift on). Read from the
 * main tree's registry; nothing runs. Off, or a broken registry: no facts, so no card and no lift.
 * @param {{ scripts?: Record<string, string> }} [opts] the project's package.json scripts (`npm run check` -> what it runs)
 */
export function ciParityFacts({ scripts = {} } = {}) {
  const s = FR().setupOf(CONFIG);
  const { registry, error } = readRegistry(MAIN_TREE);
  if (error) return {};
  return {
    ...(s.quickGateCard ? { quickGate: { items: QG().items({ registry, gates: CONFIG.gates ?? {}, deployCommands: CONFIG.deployCommands ?? [] }) } } : {}),
    ...(s.ciParityLift ? { guardKinds: QG().guardKinds(registry, { scripts }) } : {}),
  };
}

/** One guard of the main tree's registry by id, or the reason there is none (a broken file is a reason). */
export function guardById(id) {
  const { file, registry, error } = readRegistry(MAIN_TREE);
  if (error) return { guard: null, error: `${path.relative(MAIN_TREE, file).replace(/\\/g, '/')}: ${error}` };
  const guard = registry.guards.find((g) => g?.id === id) ?? null;
  return { guard, error: guard ? null : `no guard ${id} in ${path.relative(MAIN_TREE, file).replace(/\\/g, '/')}` };
}

/**
 * The INFO lines for gate guards with 0 runs after learning.idleGuardDays (0 is off, as is the old idleGuardInfo false): ravenseat guards
 * and ravenseat doctor. INFO only, never a stop. `rows` can be passed when they are already read.
 * @param {{ tree?: string, rows?: object[], now?: number }} [opts]
 */
export function idleGuardLines({ tree = ROOT, rows = null, now = Date.now() } = {}) {
  const s = FR().setupOf(CONFIG);
  if (!s.idleGuardInfo) return [];
  const { registry, error } = readRegistry(tree);
  if (error || !registry.guards.some((g) => g?.kind === 'gate' && g?.command)) return [];
  const list = QG().idle(registry, rows ?? timeRows(null), { now, days: s.idleGuardDays });
  return QG().idleLines(list, { cli: CLI, quick: CONFIG.gates?.quick ?? [] });
}

function cmdSnooze() {
  const ref = a[2];
  if (!ref || ref.startsWith('--')) die(`inspection snooze <id> [--days ${I().SNOOZE_DAYS}]   (the proposal task or the signature id)`);
  const state = readState() ?? { version: 1, entries: {} };
  // FR-85: what the owner granted the proposal (files it owns, its -FILES question) is kept on the entry before the task
  // is cancelled, so a yes (given or still to come) reaches the next proposal instead of a cancelled task.
  const entries = Object.values(state.entries ?? {});
  const proposalId = (entries.find((x) => x.id === ref) ?? entries.find((x) => x.proposal === ref))?.proposal ?? null;
  const queue = proposalId && fs.existsSync(FILE) ? QA().withArchive(read(), FOLDER) : null;
  const proposal = queue ? (queue.tasks ?? []).find((o) => o.id === proposalId) : null;
  const held = proposal ? I().heldFrom(proposal, queue, { stacks: detectedStacks(), guardDir: guardDirOf() }) : null;
  const r = I().snooze(state, ref, { days: val('--days') ?? I().SNOOZE_DAYS, held });
  if (r.error) die(r.error);
  saveState(state);
  if (r.proposal && fs.existsSync(FILE)) {
    const task = (read().tasks ?? []).find((o) => o.id === r.proposal);
    if (task && ['proposed', 'waiting'].includes(task.status)) {
      const c = spawnSync(process.execPath, [QUEUE_PATH, 'cancel', r.proposal, '--remark', `snoozed by the inspection queue until ${r.until.slice(0, 10)}`], {
        encoding: 'utf8',
        timeout: CHILD_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      if (c.error?.code === 'ETIMEDOUT') die(`Snoozed, but cancelling ${r.proposal} was stopped after ${CHILD_TIMEOUT_MS / 1000} s (its time cap). Run: ${CLI} cancel ${r.proposal}`);
      if (c.status !== 0) die(`Snoozed, but ${r.proposal} could not be cancelled: ${`${c.stdout ?? ''}${c.stderr ?? ''}`.trim()}`);
    }
  }
  console.log(`${r.id}: snoozed until ${r.until.slice(0, 10)}${r.proposal ? ` (${r.proposal} cancelled)` : ''}. It is proposed again after that if it still repeats.`);
  if (held)
    console.log(
      `  Kept for the next proposal: ${[...held.files, ...held.questions.map((q) => `the answer to ${q.id}`)].join(', ')} ` +
        '(the owner\'s grant to the cancelled task is not lost).',
    );
}

export function cmdInspection() {
  if (a[1] === 'snooze') return cmdSnooze();
  if (a[1] && !a[1].startsWith('--')) die('inspection [--json] | inspection snooze <id> [--days n]');
  const s = setup();
  const json = a.includes('--json');
  if (!s.enabled) {
    if (json) console.log(JSON.stringify({ setup: s, entries: [] }, null, 2));
    else for (const l of I().lines(null, { setup: s, cli: CLI })) console.log(l);
    return;
  }
  const r = scanAndPropose();
  const registry = readRegistry(MAIN_TREE).registry;
  if (json) {
    console.log(JSON.stringify({ setup: s, proposed: [...r.added, ...r.ledger].map((x) => x.id), errors: r.errors, ...I().boardData(r.state, { registry }) }, null, 2));
    return;
  }
  for (const x of r.added) console.log(proposedLine(x));
  for (const x of r.ledger) console.log(ledgerLine(x));
  for (const e of r.errors) console.log(`A proposal could not be added: ${e}`);
  for (const l of I().lines(r.state, { setup: s, registry, cli: CLI })) console.log(l);
}

function cmdGuardsAdd() {
  // Checked once before the input is built, so a broken file stops at once; read again under the lock below.
  const first = readRegistry(ROOT);
  if (first.error) die(`${first.file}: ${first.error}. Fix the file first; nothing was written.`);
  let input = { against: {} };
  const fromTask = val('--from-task');
  if (fromTask) {
    const { tasks, archived } = allTasks();
    const task = tasks.find((o) => o.id === fromTask) ?? archived[fromTask];
    if (!task) die(`No task ${fromTask} in the queue or its archive.`);
    const entry = Object.values(readState()?.entries ?? {}).find((e) => e?.proposal === fromTask) ?? null;
    input = GR().fromTask({ task, entry });
  }
  const lesson = val('--against');
  const signature = val('--signature');
  // The failure class and area (ROADMAP 0t). A --class of its own replaces the task's; the task's area then stays only
  // when the class is the same one, so an area is never paired with a class it was not seen for.
  const cls = val('--class');
  const area = val('--area');
  const from = input.against ?? {};
  const classPart = {
    ...(cls != null ? { class: cls, area: from.class === cls ? from.area : null } : {}),
    ...(area != null ? { area } : {}),
  };
  input = {
    ...input,
    kind: val('--kind'),
    explain: val('--explain'),
    command: val('--command'),
    ...(val('--runner') != null ? { runner: val('--runner') } : {}),
    ...(val('--fixture') != null ? { fixture: val('--fixture') } : {}),
    ...(val('--title') != null ? { title: val('--title') } : {}),
    ...(val('--task') != null ? { task: val('--task') } : {}),
    against: { ...from, ...(lesson != null ? { lesson } : {}), ...(signature != null ? { signature } : {}), ...classPart },
  };
  // The main tree's classes (IN-5 item 3): a git-ignored docs/queue/failure-classes.json is not in a track's worktree,
  // and a track cannot change it anyway, so main is the truth.
  const { classes } = require('./lib/failureClasses.js').classesFor(MAIN_TREE);
  const st = store();
  st.withLock(() => {
    const { file, registry, error } = readRegistry(ROOT);
    if (error) die(`${file}: ${error}. Fix the file first; nothing was written.`);
    // The id: above this tree's highest G-<n> and above every G-id handed out from this data folder (any branch). Only
    // reserved when the entry is valid; an id the registry already has is refused by addGuard.
    const floor = Number(GR().nextId(registry).slice(2));
    const r = GR().addGuard(registry, input, { classes, id: () => st.nextId('G', { atLeast: floor }) });
    if (r.error.length) die(`Not added:\n${r.error.map((e) => `  - ${e}`).join('\n')}`);
    writeAtomic(file, GR().serialize(registry));
    console.log(`Added ${r.guard.id} [${r.guard.kind}] ${r.guard.title} to ${path.relative(ROOT, file).replace(/\\/g, '/')}. Commit the file with the change.`);
  });
}

function cmdGuardsRetire() {
  const id = a[2];
  if (!id || id.startsWith('--')) die('guards retire <id>');
  store().withLock(() => {
    const { file, registry, error } = readRegistry(ROOT);
    if (error) die(`${file}: ${error}. Fix the file first; nothing was written.`);
    const problem = GR().retire(registry, id);
    if (problem) die(problem);
    writeAtomic(file, GR().serialize(registry));
  });
  console.log(`${id}: retired (the entry stays in the registry). Commit the file.`);
}

function cmdGuardsFixture() {
  const id = a[2];
  const fixture = a[3];
  if (!id || id.startsWith('--') || !fixture || fixture.startsWith('--')) die('guards fixture <id> <path of a test file that is red without the guard>');
  store().withLock(() => {
    const { file, registry, error } = readRegistry(ROOT);
    if (error) die(`${file}: ${error}. Fix the file first; nothing was written.`);
    const problem = GR().setFixture(registry, id, fixture);
    if (problem) die(problem);
    writeAtomic(file, GR().serialize(registry));
  });
  const there = fs.existsSync(path.join(ROOT, fixture));
  console.log(`${id}: red fixture ${fixture}${there ? '' : ' (no such file in this tree yet)'}. Commit the file with the fixture.`);
}

/**
 * The doctor row for active gate guards with no red fixture on disk (GF-4, learning.fixtureCheck): null when off, when
 * there are none, or when the registry cannot be read (ravenseat guards shows that). Only checks that the file exists.
 * @param {{ tree?: string }} [opts]
 * @returns {{ message: string, fix: string }|null}
 */
export function fixtureDoctorLine({ tree = ROOT } = {}) {
  if (!FR().setupOf(CONFIG).fixtureCheck) return null;
  const { registry, error } = readRegistry(tree);
  if (error) return null;
  return GR().fixtureLine(GR().withoutFixture(registry, { exists: (p) => fs.existsSync(path.join(tree, p)) }), { cli: CLI });
}

/** WARN lines for ids that appear more than once (a merge or a hand edit before ids were reserved). */
function duplicateLines(registry, rel) {
  return GR().duplicateIds(registry).map(
    (d) => `WARN: ${d.id} appears ${d.count} times in ${rel}. Give all but one a new id by hand (the next free one is reserved by ${CLI} guards add), then commit.`,
  );
}

export function cmdGuards() {
  if (a[1] === 'add') return cmdGuardsAdd();
  if (a[1] === 'retire') return cmdGuardsRetire();
  if (a[1] === 'fixture') return cmdGuardsFixture();
  if (a[1] && !a[1].startsWith('--')) die('guards [--json] | guards add ... | guards retire <id> | guards fixture <id> <path>');
  const { file, registry, error } = readRegistry(ROOT);
  const rows = timeRows(null);
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (a.includes('--json')) {
    console.log(JSON.stringify({ file: rel, error, ...GR().boardData(registry, rows) }, null, 2));
    return;
  }
  if (error) console.log(`${rel}: ${error}`);
  for (const l of GR().lines(registry, rows, { cli: CLI, file: rel })) console.log(l);
  for (const l of duplicateLines(registry, rel)) console.log(l);
  // A gate guard that no gate has run since it was built (learning.idleGuardDays): INFO, never a stop.
  for (const l of idleGuardLines({ tree: ROOT, rows })) console.log(l);
}
