// =============================================================
// lib/knownBugGate.js: a known bug that can happen again becomes a gate task. Pure logic.
//
// A track writes one line `GATE <failure class>` in track-result.md (or the new form `GATE <class id> @ <place> | <sentence>`,
// lib/findingLine.js), `ravenseat receive` reads it, and `ravenseat gate` does the same by hand.
// gates.fromKnownBugs in queue.config.json decides what happens:
//   propose (default)  a proposed task; it starts only when the owner approves it
//   auto               an approved task; it runs when the queue gets to it, and it uses tokens without asking
//   off                nothing
// At most MAX_OPEN gate tasks are open at a time, so a project is not buried in proposals. A class the owner cancelled
// stays declined, and the same class again extends the open task instead of adding a second one.
// The cap is also shared (0i section 3.9, owner decision 3): at most SHARED_MAX proposals wait for the owner at a time,
// from the inspection queue (INSP-<n>), the GATE lines and the finding log (lib/findingRepeats.js) together, so three
// kinds of proposal never add up to nine. Only proposals count there: an approved task no longer asks anything.
//
// The criteria in the mission are the ones in skills/review/SKILL.md ("The gate criteria"). With `record` the mission
// ends with `guards add`, so every gate task (GATE lines, the finding log, "Build as gate") is recorded in the guard
// registry, also when the answer is no gate (0i section 3.7 point 5).
// Used by: cli/gate.mjs, cli/inspection.mjs, cli/checks.mjs. Tested in: lib/__tests__/knownBugGate.test.ts and __tests__/gateFlow.test.ts.
// =============================================================

const MODES = ['propose', 'auto', 'off'];
const MAX_OPEN = 3;
const MAX_TITLE = 100;
const RED_FIRST = 'The new check fails on the original bug or a minimal reproduction, and passes on the fixed code (both runs shown in the report).';

const isGate = (o) => Array.isArray(o?.labels) && o.labels.includes('gate');
const isClosed = (o) => o.status === 'done' || o.status === 'cancelled';

/** The shared cap: proposals of all three kinds that wait for the owner (see the header). */
const SHARED_MAX = 3;
const INSP_ID = /^INSP-\d+$/;

/** A task proposed from the finding log (gate tasks and, XR-3, mission line proposals both carry this label). */
const fromLog = (o) => Array.isArray(o?.labels) && o.labels.includes('finding-log');

/**
 * The proposals that wait for the owner: inspection proposals, gate tasks (from GATE lines or the finding log) and the
 * finding log's mission line proposals (XR-3).
 */
const sharedProposals = (tasks = []) =>
  (Array.isArray(tasks) ? tasks : []).filter((o) => o?.status === 'proposed' && (INSP_ID.test(String(o.id ?? '')) || isGate(o) || fromLog(o))).length;

/** The setting; anything else counts as the default. */
const modeOf = (config) => (MODES.includes(config?.gates?.fromKnownBugs) ? config.gates.fromKnownBugs : 'propose');

/** "Gate: A missing check" and "a missing check." are the same class. */
const classKey = (title) => String(title ?? '').replace(/^gate:\s*/i, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The failure class as one plain line, whole. */
const plainLine = (title) => String(title ?? '').replace(/\s+/g, ' ').trim();

/** One plain line of at most MAX_TITLE characters. Only for titles: the mission keeps the whole class. */
const cleanTitle = (title) => plainLine(title).slice(0, MAX_TITLE).trim();

/** The failure class from a `GATE <failure class>` line in a report, or null. Upper case only, so a heading "Gate: ..." is not one. */
function parseGateLine(text) {
  const found = parseGate(text);
  return found ? cleanTitle(found.title) : null;
}

/**
 * The same line with its place, read by lib/findingLine.js parseGateLine (one parser for FINDING and GATE).
 * The old form `GATE <failure class> @ <file:line>` gives { title, where } as before; where is null without one.
 * The new form `GATE <class id> @ <place> | <sentence>` also gives `class` (the taxonomy id, lib/failureClasses.js)
 * and `text` (the sentence, masked); the title is then the class title, so the same class extends the open gate task.
 */
function parseGate(text, { classes } = {}) {
  const g = require('./findingLine.js').parseGateLine(text, classes ? { classes } : {});
  if (!g) return null;
  const title = plainLine(g.title);
  if (!title) return null;
  return g.form === 'old' ? { title, where: g.where } : { title, where: g.where, class: g.class, text: g.text };
}

/** A gate task whose mission names no file and line: approving it means agent work on a guess (ravenseat decide says so). */
function gateWithoutPlace(o) {
  return isGate(o) && !/seen in: .*?[\w./\\-]+:\d+/i.test(String(o.mission ?? ''));
}

/**
 * What to do with a failure class.
 * `kind` picks the tasks of the same kind (gate tasks by default; the finding log's mission lines pass their own, XR-3),
 * so a cancelled one is remembered per kind and title; the shared cap is the same for every kind.
 * @returns {{ action: 'off'|'add'|'extend'|'exists'|'declined'|'full', task?: object }}
 */
/** CHECKS-ENGINE-STATE-1 (K1) + SEC-LOGIC-ROUND3-1: resolves the host task via shared indexed packedHost helper. */
const { buildPackedIndex, packedHost: resolvePackedHost } = require('./logic/packedHost.js');

function decide({ title, tasks = [], mode = 'propose', kind = isGate }) {
  if (mode === 'off') return { action: 'off' };
  const gates = tasks.filter(kind);
  const same = gates.filter((o) => classKey(o.title) === classKey(title));
  const open = same.find((o) => !isClosed(o));
  if (open) return { action: 'extend', task: open };
  const done = same.find((o) => o.status === 'done');
  if (done) return { action: 'exists', task: done };
  // A cancelled gate task that was batch-packed into another task follows the host's status (precedence: open > done > cancelled).
  const cancelledSame = same.filter((o) => o.status === 'cancelled');
  const packedIdx = cancelledSame.length ? buildPackedIndex(tasks) : null;
  const hosts = cancelledSame.map((o) => resolvePackedHost(o, tasks, null, packedIdx)).filter(Boolean);
  const openHost = hosts.find((h) => !isClosed(h));
  if (openHost) return { action: 'extend', task: openHost };
  const doneHost = hosts.find((h) => h.status === 'done');
  if (doneHost) return { action: 'exists', task: doneHost };
  const cancelledHost = hosts.find((h) => h.status === 'cancelled');
  if (cancelledHost) return { action: 'declined', task: cancelledHost };
  const cancelled = cancelledSame[0];
  if (cancelled) return { action: 'declined', task: cancelled };
  const full = gates.filter((o) => !isClosed(o)).length >= MAX_OPEN || sharedProposals(tasks) >= SHARED_MAX;
  return { action: full ? 'full' : 'add' };
}

/** The next free GATE-<n>. */
function nextId(tasks = []) {
  const numbers = tasks.map((o) => /^GATE-(\d+)$/.exec(o.id ?? '')?.[1]).filter(Boolean).map(Number);
  return `GATE-${Math.max(0, ...numbers) + 1}`;
}

/** Where a bug was seen, as one line for the mission. */
const seenLine = ({ from, where, detail }) =>
  [from && `task ${from}`, where, detail].map((x) => (x ? String(x).replace(/\s+/g, ' ').trim() : '')).filter(Boolean).join(': ');

/**
 * The lines that end a gate mission with `guards add` (0i section 3.7 point 5): the guard is recorded in the registry,
 * also when the answer is no gate (kind none with the reason). Empty without `record`, so a caller that does not pass
 * it gets the mission as before. With `class` (a failure class id, lib/failureClasses.js) the entry names it with
 * `--class <id>` and `area` with `--area "<area>"` (ROADMAP 0t), so the repeat count can tell when the guard did not hold;
 * the class is never written into --against as text then. A project-wide area (`*`) is emitted explicitly as `--area "*"`
 * (K4), while an omitted or non-plain area is left out so --from-task reads it from the task's source (lib/guardRegistry.js
 * fromTask). Without a class, `against` (or the title) is the lesson.
 * @param {{ cli: string, registryFile: string, against?: string, class?: string|null, area?: string|null }|null|undefined} record
 */
function recordLines(id, title, record) {
  if (!record?.cli || !record?.registryFile) return [];
  // `other` is never a class to guard against (guards add refuses it): the lesson then names the failure as before.
  const cls = typeof record.class === 'string' && CLASS_ID.test(record.class) && record.class !== 'other' ? record.class : null;
  const area = cls && typeof record.area === 'string' && (record.area === '*' || PLAIN_AREA.test(record.area)) ? record.area : null;
  const what = cls
    ? `--class ${cls}${area ? ` --area "${area}"` : ''}`
    : `--against "${plainLine(record.against ?? title).replace(/"/g, "'").slice(0, MAX_TITLE)}"`;
  return [
    '',
    'Then have it recorded in the guard registry at merge: do not run guards add yourself, write this one line in ' +
      `track-result.md: WIRE ${record.registryFile} | ${record.cli} guards add --from-task ${id} --kind gate --title "<short name>" ` +
      `--explain "<one plain sentence>" ${what} --command "<the gate command>". The orchestrator runs it after the merge.`,
    'No red reproduction means no gate: say "no gate" in track-result.md with the reason, and the WIRE line then records ' +
      `that decision: WIRE ${record.registryFile} | ${record.cli} guards add --from-task ${id} --kind none --title "<short name>" --explain "<the reason>" ${what}.`,
  ];
}

/** A failure class id (lib/failureClasses.js KEBAB): safe on a command line as it is. */
const CLASS_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** An area safe inside double quotes on a command line: a path of plain characters, not starting with a dash. */
const PLAIN_AREA = /^(?!-)[\w./@+-]{1,200}$/;

/**
 * The folder a gate task's test goes in (FB-1 #74). Since GATE-OWN-1 no task owns the folder itself: each gate task
 * owns one new file in it (gateTestFile), so two gate tasks, or a gate task and a track that adds one guard test, no
 * longer wait for each other on the whole folder. A shared guard file (a `*.baseline.json` next to an existing guard)
 * comes through `ravenseat edit <id> --add-files`.
 */
const GATE_TEST_PATH = 'tests/guards/';

/** A Node stack by its name in lib/kickstart.js: 'Node' or 'Node/TypeScript' (WEEKEND-REVIEW-1 H2). */
const isNodeStack = (s) => /^Node\b/.test(String(s));
/** The test file ending the stack's own runner finds (gates.guardDir in a repo without Node). */
const TEST_EXT = Object.freeze({ Python: '_test.py', Go: '_test.go', Rust: '.rs', '.NET': 'Tests.cs' });
/** The ending for these stacks: .test.mjs with Node or an unknown stack, else that of the first known one. */
const extFor = (stacks) =>
  (Array.isArray(stacks) && !stacks.some(isNodeStack) && stacks.map((s) => TEST_EXT[s]).find(Boolean)) || '.test.mjs';

/**
 * The one new test file a gate task owns: tests/guards/<id in lower case>.test.mjs by default (Node repos).
 * CHECKS-ENGINE-STATE-1 (K2): supports custom `guardDir`/`ext` and returns null on non-Node BYO repos when `stacks`
 * is provided without a Node stack and no `guardDir` is configured, so Python/Go/Rust/SQL repos are never locked to
 * `.mjs`. Without `ext` the ending follows the stacks (extFor).
 */
const gateTestFile = (id, opts = {}) => {
  const slug = String(id ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'gate';
  const dir = typeof opts?.guardDir === 'string' && opts.guardDir.trim() ? opts.guardDir.trim().replace(/\/?$/, '/') : null;
  if (!dir && Array.isArray(opts?.stacks) && opts.stacks.length > 0 && !opts.stacks.some(isNodeStack)) return null;
  const ext = typeof opts?.ext === 'string' && opts.ext.trim() ? opts.ext.trim() : extFor(opts?.stacks);
  return `${dir ?? GATE_TEST_PATH}${slug}${ext}`;
};

/**
 * The gate task, ready for `ravenseat add`. added_by makes it proposed unless it is added with --approved.
 * With `record` ({ cli, registryFile, against? }) the mission ends with a WIRE line for `guards add`. The task owns its
 * test path (`testPath`, or GATE_TEST_PATH), never the registry file (FB-1 #70): with the registry in owned_files every
 * gate task waited for the one before it, and a track cannot run guards add anyway, so the entry is registered at merge
 * from the WIRE line (lib/wiringItems.js: an open item `done` waits for). Friction: none (no stop, no tokens); it removes
 * a drift warning per gate and lets gates with different files run in parallel. No setting: the ownership of a proposal.
 * Without `testPath` the task owns its own new file (gateTestFile) and lists it in new_files (GATE-OWN-1).
 */
function gateTask({ id, title, whole = title, from, where, detail, record = null, testPath, stacks = null, guardDir = null }) {
  const fresh = !testPath;
  if (fresh) testPath = gateTestFile(id, { stacks, guardDir });
  const seen = seenLine({ from, where, detail });
  const recorded = recordLines(id, title, record);
  return {
    id,
    title: `Gate: ${title}`,
    class: 'K',
    domain: 'ci',
    feature: 'Known bugs',
    value: 7,
    content_min: 45,
    labels: ['gate'],
    added_by: 'gate agent',
    own_track: 'a gate for a known bug',
    acceptance: [RED_FIRST],
    mission: [
      `A known bug can happen again, so add a check that stops this failure class: ${whole}.`,
      seen ? `Seen in: ${seen}.` : 'Find a place in the code that shows it, or write a minimal reproduction.',
      '',
      'The gate criteria:',
      '1. Clear purpose: one sentence naming the failure class it stops and why that matters here.',
      '2. Reproducible failing example: the original finding (file:line) or a minimal reproduction kept as a fixture or test case next to the check.',
      '3. Low maintenance cost: fast enough for the quick gate, no network, few false alarms, and exceptions only in an explicit list with a reason per entry.',
      '4. Red first: show the new check failing on the original bug or the reproduction, and passing on the fixed code. Put both runs (command and result line) in track-result.md.',
      "5. In the project's own gates: a test, lint rule or script that the project's existing check commands already run. If they would not run it, say in track-result.md which command to add to gates.quick; do not edit queue.config.json.",
      testPath
        ? fresh
          ? `6. Where: put the test in ${testPath} (this task owns it); somewhere else is drift at the merge, so say why in track-result.md. A shared guard file (a baseline next to an existing guard) comes through ravenseat edit ${id} --add-files.`
          : `6. Where: put the test under ${testPath} (this task owns it); somewhere else is drift at the merge, so say why in track-result.md.`
        : `6. Where: add the test in the project's own test folder and claim the file with ravenseat edit ${id} --add-files.`,
      '',
      'If a good check would cost more than it saves, stop and say so in track-result.md. Never push, deploy or change settings on the git host.',
      ...recorded,
    ].join('\n'),
    owned_files: testPath ? [testPath] : [],
    ...(fresh && testPath ? { new_files: [testPath] } : {}),
  };
}

/** The mission with one more place, or null when that place is already in it or there is no place. */
function extendedMission(task, seen) {
  const line = seenLine(seen);
  if (!line || String(task.mission ?? '').includes(line)) return null;
  return `${task.mission}\n\nAlso seen in: ${line}.`;
}

/** The numbers for the overview. */
function summary(tasks = [], mode = 'propose') {
  const gates = tasks.filter(isGate);
  return {
    mode,
    proposed: gates.filter((o) => o.status === 'proposed').length,
    open: gates.filter((o) => !isClosed(o)).length,
    done: gates.filter((o) => o.status === 'done').length,
  };
}

/** The test check is always on since SETTINGS-CUT-B (gates.testCovers retired); the argument is kept for the callers. */
const testCoversOn = () => true;

/**
 * IN-10b #54: the test file in the delivery that covers the GATE line's place, or null. "The same place", kept simple:
 * a test file (isTest, lib/testWeakening.js isTestFile) the delivery's diff changes whose name holds the GATE file's
 * name stem (errors.ts -> errors.test.ts), or whose added lines name that stem as a word (an import of ./errors). A stem
 * shorter than 3 characters, a place without a file or no test file is never covered. `diff` is the whole delivery
 * (BASE...branch), so a red-first test from an earlier commit of the same track counts too.
 * Why: a GATE line for a bug the track already pinned with a regression test made a gate task wait on the owner at
 * once, for a check that is hard to make precise. Friction: fewer proposals (no stop, no tokens).
 * @param {string|null} where the GATE line's place (file:line or file)
 * @param {string} diff the unified diff of the delivery
 * @param {(p: string) => boolean} isTest
 */
function coveringTest(where, diff, isTest) {
  const file = String(where ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/:\d+(?::\d+)?$/, '');
  if (!file || file === '-') return null;
  const stem = file.split('/').pop().replace(/\..*$/, '');
  if (stem.length < 3) return null;
  const word = new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  for (const part of String(diff ?? '').split(/^diff --git /m).slice(1)) {
    const head = /^a\/(\S+) b\/(\S+)/.exec(part);
    const p = head?.[2];
    if (!p || p === file || typeof isTest !== 'function' || !isTest(p)) continue;
    // The hunks only, so the "+++ b/<file>" header is left out and an added line that starts with "++" is not.
    const hunks = part.search(/^@@ /m);
    const added = (hunks < 0 ? '' : part.slice(hunks))
      .split('\n')
      .filter((l) => l.startsWith('+'))
      .join('\n');
    if (p.split('/').pop().toLowerCase().includes(stem.toLowerCase()) || word.test(added)) return p;
  }
  return null;
}

module.exports = { MODES, MAX_OPEN, SHARED_MAX, sharedProposals, isGate, modeOf, classKey, cleanTitle, plainLine, parseGateLine, parseGate, gateWithoutPlace, decide, nextId, gateTask, GATE_TEST_PATH, gateTestFile, extendedMission, summary, testCoversOn, coveringTest };
