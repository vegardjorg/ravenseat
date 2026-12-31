// =============================================================
// missionText.js: pure text logic for make-queue-common.mjs and make-mission.mjs. See docs/orchestration.md.
//
// Why: the shared protocol is pasted into EVERY track prompt and stays in the context for all turns. The parts that
// only apply to D and D+ (DB, self-review, full gate) therefore sit in class sections that are only included for the
// classes that need them, and pointers such as "file.md § 3" get their line range appended, so the track reads only that section.
//
//   makeQueueCommon(template, scratch, k, addendum) the shared part of the mission template (docs/queue/mission-template.md), filled for queue and
//                                project (k = config(): projectName, baseBranch, gates, architectureRules) and for the
//                                client (addendum = its missionAddendum function; Claude's when it is left out)
//   commitStyleSections(text, on)  keeps or drops the <!-- when: conventional --> sections (git.commitStyle, GITFLOW-2C)
//   toolCatalog({ pkg, bin, cli })  the "Tools here" block (tc1, mission.toolCatalog), from package.json and .bin names
//   fillClient(text, pieces, eol) fills the <CLIENT_*> placeholders from addendum.template
//   filterClass(text, k, flags)  keeps only the <!-- class: … --> … <!-- /class --> sections that apply to class k, and
//                                the <!-- when: … --> sections that hold for the task flags (TOKEN-15)
//   splitProtocol(text, k, flags)  the same filter as { prefix, rest }: the paragraphs that are byte-identical for
//                                every track of class k first (prompt cache), the per-track ones after (TOKEN-15B)
//   readFirstSizes(block, linesOf)  the read-first list in tiers: must read, relevant range, other reference
//   missionFlags({ task, body, cls })  those flags: fix round, gate task, QA evidence, security (unknown task = all on;
//                                security also for an owned raise-path file, guardFileHit, PROC-GUARD-1)
//   mustNeverWarning(task, cfg)  add's warning for a guard task without a "must never" criterion (warn only)
//   queueRunWarning(id, text)   the warning for a mission that asks the track to run a queue itself (add, edit, prompt)
//   failurePathsCheck(task, text)  add's check that a K, D or D+ mission has a "Failure paths" section with a test per
//                                line (warn, or errors in refuse mode; TASKQ-MISSION-1); failurePaths(text) reads it
//   classFromBlock(body)        the class in a track block ("class D+" in the ## TRACK line, or a CLASS: line)
//   sectionPointers(text, read)   appends "(line A–B)" after "file.md § N" and "file.md#heading"
//   readFirstPaths(text, exists)  the existing repo paths a mission names, for the block at its top (readFirstBlock)
//   readFirstList(text, exists, o)  the same list with the task's links first, placed paths and private lines
//                                (roadmap 0p2 B3), under the one cap; privateBlock(list) writes the private lines
//   missionChecklist(task, o)    the 8-line checklist at the very end of every mission (U5): owned files, do-not list,
//                                acceptance and the verify command; the task's client can replace lines (CX-SEC-1);
//                                K, D and D+ also get the recurring failure-path checklist (TASKQ-MISSION-1)
// No I/O here (the read and exists functions and the config are injected; repoFileExists and repoFileRoot make the
// real ones); tests: __tests__/missionReadFirst.test.ts and
// lib/__tests__/missionLinks.test.ts.
// =============================================================

const HC = require('./lib/heavyCommand.js');

const CLASSES = ['K', 'D', 'D+', 'U'];

// The addendum when no client is passed: the first adapter's (Claude), whatever the host is (HOST-AUDIT-FIX-1). A mission is
// read by its worker, not by the host: lib/clients/index.js commonArgs passes no client only for a Claude task, and the
// host's text here gave Claude tracks Codex instructions under RAVENSEAT_HOST=codex. A caller for another client, also a
// task that belongs to such a host because it names none, passes that adapter's missionAddendum.
const defaultAddendum = (ctx) => require('./lib/clients/index.js').adapters[0].missionAddendum(ctx);

// Split/join, never String.replace (a replacement containing "$'" duplicates text).
const swap = (s, from, to) => s.split(from).join(to);

const CODE = '`';

/** The gate list as text: the commands in order, or "none set up". */
function gateText(list) {
  const l = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()) : [];
  return l.length ? l.map((x) => CODE + x + CODE).join(', ') : 'none set up in queue.config.json';
}

/**
 * Fills the client placeholders (<CLIENT_NAME>) from pieces (NAME -> text). A line that holds only a placeholder whose
 * value is '' is dropped, so a client without that piece leaves no empty bullet. A line break in a piece becomes eol,
 * the template's own line ending (the Claude text was part of the template before the split, so it keeps its bytes).
 * A placeholder without a piece is left as it is (make-queue-common.mjs warns about unfilled placeholders).
 * @param {string} text
 * @param {Record<string, string>} [pieces]
 * @param {string} [eol] '\n' or '\r\n'
 */
function fillClient(text, pieces = {}, eol = '\n') {
  let s = String(text);
  for (const [name, value] of Object.entries(pieces ?? {})) {
    const mark = `<CLIENT_${name}>`;
    if (value === '') s = swap(swap(s, `\n${mark}\r\n`, '\n'), `\n${mark}\n`, '\n');
    s = swap(s, mark, swap(String(value), '\n', eol));
  }
  return s;
}

/**
 * Shared protocol for the queue tracks, with the placeholders __BRANCH__ __HEAD__ __TRACK__ __BLOCK__ left in (they are
 * filled per track by make-mission.mjs). The class markers are kept; make-mission filters per track.
 * @param {string} template the whole mission template (docs/queue/mission-template.md)
 * @param {string} scratch the scratchpad root
 * @param {{ projectName?: string, baseBranch?: string, gates?: { quick?: string[], full?: string[] },
 *   architectureRules?: string[] }} [k] the project config (config()); missing fields give neutral defaults
 * @param {(ctx: object) => { template?: Record<string, string>, readExcerpts?: string, newWorkWrite?: string }} [missionAddendum]
 *   the client's mission addendum (lib/clients/<client>/mission.js); default Claude Code
 * @param {{ tools?: string }} [o] tools: the "Tools here" block (toolCatalog), put under the gate line; '' = none
 */
function makeQueueCommon(template, scratch, k = {}, missionAddendum = defaultAddendum, { tools = '' } = {}) {
  const addendum = missionAddendum({});
  const start = template.search(/^## Common protocol/m);
  if (start < 0) throw new Error('could not find "## Common protocol" in the mission template');
  const base = k.baseBranch || 'main';
  const rules = Array.isArray(k.architectureRules)
    ? k.architectureRules.filter((r) => typeof r === 'string' && r.trim())
    : [];
  // The template's line endings depend on the checkout (autocrlf on Windows). Work on LF so a mission has the same
  // text on every platform: a CRLF template used to keep one blank line more after filterClass.
  let s = template.slice(start).replace(/\r\n/g, '\n');
  // Client pieces first: they sit in the template text.
  s = fillClient(s, addendum.template, '\n');
  // GITFLOW-2C: the commit-subject line only under git.commitStyle conventional (resolved here: a project setting).
  s = commitStyleSections(s, k?.git?.commitStyle === 'conventional');
  // Always: the track reads only its own part of the source, in excerpts, to save tokens.
  s = swap(
    s,
    '<READ_ALSO>',
    [
      'The source the track block names: read only the part that applies to this track (search it for the id',
      `  or heading, then excerpts${addendum.readExcerpts ?? ''}).`,
      ...(rules.length
        ? ['- The project architecture rules (binding, from `queue.config.json`):', ...rules.map((r) => `  - ${r}`)]
        : []),
    ].join('\n'),
  );
  s = swap(
    s,
    '<OWNERSHIP>',
    [
      'Your ownership is listed in the track block. Other tasks run at the same time and own their files',
      `(\`${require('./lib/projectRoot.js').cliCommand()} show\`, works from the worktree). Never touch what they own.`,
      '',
      // Here and not in the template: a project keeps its own copy of the template, and this reaches it with the plugin update.
      // TOKEN-15: a fix round gets the one-line form (filterClass, flag fix); the full syntax stays for first rounds.
      '<!-- when: fix -->',
      `**New work:** never build it; note it with \`${require('./lib/projectRoot.js').cliCommand()} finding "<title>"\` and name the id in the report. Never ask whether to split: propose the task with \`${require('./lib/projectRoot.js').cliCommand()} add\` (\`help add\`), deliver the rest; the owner approves the proposal as usual.`,
      '<!-- /when -->',
      '<!-- when: !fix -->',
      '**New work you discover** (outside the mission, or a follow-up bug): do not build it, propose it:',
      `\`${require('./lib/projectRoot.js').cliCommand()} add --json '{"id":"<new id>","title":"<short title>","mission":"<what, why, where, how to check it>"}'\`.`,
      'It waits for approval; the owner decides size and priority. A track may have 3 open proposals.',
      // ASK-TEXT-1: all 6 "should this be its own task?" questions got the recommended split (audit 24.12).
      `Never ask whether to split: propose the task with \`${require('./lib/projectRoot.js').cliCommand()} add\`, deliver the rest; the owner approves the proposal as usual.`,
      'Domain, project and feature follow your track and the class is K, unless you set them (`"class":"D"` for database work). Add',
      '`"owned_files":[...]` if you know the files. Run it on its own from your worktree: no `cd`, no `QUEUE_` variable, no `--approved`,',
      `and nothing else in the same command. On Windows, or with quotes in the text, write the JSON to a file in \`<folder>\`${addendum.newWorkWrite ?? ''} and use \`--file\`.`,
      'Mention the id in the report, and a HIGH security finding in its own section.',
      `Noticed something outside your scope? Run \`${require('./lib/projectRoot.js').cliCommand()} finding "<title>" [--detail "..."] [--files a,b]\` instead of fixing it.`,
      '<!-- /when -->',
    ].join('\n'),
  );
  s = swap(s, '<BRANCH>', '__BRANCH__');
  s = swap(s, '<HEAD>', '__HEAD__');
  s = swap(s, '<BLOCK>', '__BLOCK__');
  s = swap(s, '<TRACK>', '__TRACK__');
  s = swap(s, '<base>', base);
  s = swap(s, '<scratchpad-root>', scratch);
  s = swap(s, '<scratchpad>', scratch);
  // mergeDanger.show off (lib/doorShow.js): the door and blast radius sentence is left out, and one header line says so,
  // since the track agent files ask for the two lines by default. On (the default): the text is unchanged.
  const DS = require('./lib/doorShow.js');
  const doorOn = DS.on(k);
  // The sentence is in the full report section and in its fix-round short form (TOKEN-15): trim until none is left.
  for (let i = 0; !doorOn && i < 4; i++) {
    const t = DS.trimTemplate(s);
    if (t === s) break;
    s = t;
  }
  const header = [
    '## SHARED PROTOCOL FOR TRACKS FROM THE WORK QUEUE (binding)',
    '',
    `Made from \`${templateName(k.root)}\`` +
      (k.projectName ? ` for ${k.projectName}` : '') +
      '. Other tracks start and finish while you work. The class (K, D, D+, U) is in the track block; the parts ' +
      'below are selected for it.',
    `Base branch: ${CODE}${base}${CODE}. Quick gate: ${gateText(k.gates?.quick)}. ` +
      `Full gate: ${gateText(k.gates?.full)}.`,
    // tc1 (mission.toolCatalog): the "Tools here" block (toolCatalog), when the caller read one. TOKEN-15: a fix round
    // keeps its gate, test and always lines; the package lists stay for first rounds.
    // TOKEN-15B: a blank line before it, so the lines above stay in the static prefix (splitProtocol).
    ...(tools ? ['', ...toolSections(tools.replace(/\n$/, ''))] : []),
    ...(doorOn ? [] : [DS.OFF_TRACK]),
    '',
    '',
  ].join('\n');
  return header + s.replace(/^## Common protocol[^\n]*\n/, '');
}

// GITFLOW-2C: a `<!-- when: conventional -->` … `<!-- /when -->` section (no nesting inside). It is a project setting,
// not a task flag, so makeQueueCommon resolves it before the per-track filter: whenHolds counts an unknown name as on,
// and a left-in marker would give every default project the line.
const CONVENTIONAL_SECTION = /^[ \t]*<!--\s*when:\s*conventional\s*-->[ \t]*\n([\s\S]*?)^[ \t]*<!--\s*\/when\s*-->[ \t]*(?:\n|$)/gm;

/**
 * Keeps the inner lines of every conventional section (markers removed) when `on`, else drops the whole section. Pure.
 * @param {string} text LF text
 * @param {boolean} on config().git.commitStyle === 'conventional'
 */
function commitStyleSections(text, on) {
  return String(text).replace(CONVENTIONAL_SECTION, (_all, inner) => (on ? inner : ''));
}

// The "Tools here" lines that only list package names (toolCatalog): a fix round leaves them out.
const TOOL_LIST_LINE = /^- (?:npm run|devDependencies|node_modules\/\.bin): /;

// The "Tools here" lines that name a gate or the targeted test command: test level lint leaves them out (HOTFIX-LEVEL-1).
const TOOL_TEST_LINE = /^- (?:gates|targeted tests): /;

/**
 * The tools block as when sections: whole for a first round, without the name lists for a fix round. Inside each form
 * the gate and targeted-test lines sit in a nested `tests` section, so test level lint drops them; with the flag on
 * (every default mission) the filtered text is the same as before. A block with no name lists stays one static piece.
 */
function toolSections(tools) {
  const lines = String(tools).split('\n');
  const short = lines.filter((l) => !TOOL_LIST_LINE.test(l));
  if (short.length === lines.length) return [tools];
  const gated = (list) => list.flatMap((l) => (TOOL_TEST_LINE.test(l) ? ['<!-- when: tests -->', l, '<!-- /when -->'] : [l]));
  return ['<!-- when: fix -->', ...gated(short), '<!-- /when -->', '<!-- when: !fix -->', ...gated(lines), '<!-- /when -->'];
}

/**
 * The mission template's name in the header, in the docs folder of the layout in use (review L4): docs/queue/ at the
 * root, .ravenseat/queue/ in the folder layout (lib/projectRoot.js configHome). Without a root (a test), the root layout.
 * @param {string} [root] the project root
 */
function templateName(root) {
  if (!root) return 'docs/queue/mission-template.md';
  const path = require('node:path');
  const docs = require('./lib/projectRoot.js').configHome(root).docsDir;
  return `${path.relative(root, docs).split(path.sep).join('/')}/mission-template.md`;
}

const START = /^\s*<!--\s*(class|when):\s*([^>]*?)\s*-->\s*$/;
const END = /^\s*<!--\s*\/(class|when)\s*-->\s*$/;

/**
 * TOKEN-15: the task facts the `<!-- when: … -->` sections of the shared protocol are chosen by. The defaults are the
 * full first-round text (no fix-round short forms, every rare section in), so a caller that knows nothing (a wave
 * without a queue task, a project's own older template) gets what it always got.
 *   fix       a fix round (the track block has "## Fix round N for"): the short forms replace the long ones
 *   gate      a gate task (label `gate`, or a title "Gate: …"): the red-first rules
 *   evidence  the task has a label in qa.evidenceLabels (the same test as receive: lib/logic/evidence.js)
 *   security  class D+ or a `security` label: the three-line threat model
 */
const DEFAULT_FLAGS = Object.freeze({ fix: false, gate: true, evidence: true, security: true });
// HOTFIX-LEVEL-1: one more flag, `tests`, is on unless the mission's test level is lint. It is never in DEFAULT_FLAGS
// and missionFlags only sets it (false) at test level lint, so every default mission keeps its flags and its text: an
// absent name counts as on in whenHolds, so `<!-- when: tests -->` holds and `<!-- when: !tests -->` drops.

/** The test levels a mission can have: `default` (the gates and targeted tests) and `lint` (the hotfix rules). */
const TEST_LEVELS = Object.freeze(['default', 'lint']);
// The header line a track block carries above its "## " heading (resume.js resumeBlock writes it at level lint).
const TEST_LEVEL_LINE = /^TEST-LEVEL:\s*(\S+)\s*$/;

/**
 * The test level a track block's header asks for ('lint'), or 'default' when the header has none or an unknown one.
 * Only header lines count (above the "## " heading): the mission text below cannot lower the test level. Pure.
 * @param {string[]|string} header the lines above the "## " heading
 */
function testLevelOf(header) {
  const lines = Array.isArray(header) ? header : String(header ?? '').split(/\r?\n/);
  for (const l of lines) {
    const m = TEST_LEVEL_LINE.exec(String(l ?? ''));
    if (m && TEST_LEVELS.includes(m[1])) return m[1];
  }
  return 'default';
}

/**
 * PROC-GUARD-1 (process review 17.12, proposal 1): the first owned file of the task on a raise path, or null. The raise
 * list is the one the gate class reads (lib/gateClass.js raiseList, SEC-EASE-2): gates.raisePaths when a list,
 * protectedPaths (undefined: the defaults) when gates.raisePaths is true, else none; the floor always. 6 of 6 multi-round guard tasks were class K while they
 * owned such files, so their missions had no threat model. Pure apart from loading the path rules.
 * @param {{ owned_files?: string[] }|null} task
 * @param {{ gates?: object|null, protectedPaths?: string[] }} [cfg]
 */
function guardFileHit(task, { gates = null, protectedPaths } = {}) {
  const owned = Array.isArray(task?.owned_files) ? task.owned_files.filter((f) => typeof f === 'string' && f.trim()) : [];
  if (!owned.length) return null;
  const raise = require('./lib/gateClass.js').raiseList(gates, protectedPaths).raise;
  return require('./lib/gateClass.js').protectedHit(owned, raise)?.path ?? null;
}

/**
 * The flags for one mission from its task and track block. Pure. With no task the metadata is unknown, so gate,
 * evidence and security stay on (the whole text); fix follows the block alone (resume.js writes the heading).
 * `testLevel` 'lint' adds `tests: false` (the gate and targeted-test sections drop, the lint rules come in).
 * PROC-GUARD-1: security is also on when an owned file is on a raise path (guardFileHit with `gates` and
 * `protectedPaths` from the config).
 * @param {{ task?: object|null, body?: string, cls?: string|null, evidenceLabels?: string[], testLevel?: string,
 *   gates?: object|null, protectedPaths?: string[] }} o
 */
function missionFlags({ task = null, body = '', cls = null, evidenceLabels = ['visual'], testLevel = 'default', gates = null, protectedPaths } = {}) {
  const fix = FIX_ROUND_HEADING.test(String(body ?? ''));
  const level = testLevel === 'lint' ? { tests: false } : {};
  if (!task || typeof task !== 'object') return { ...DEFAULT_FLAGS, fix, ...level };
  const labels = Array.isArray(task.labels) ? task.labels.filter((x) => typeof x === 'string') : [];
  const wanted = Array.isArray(evidenceLabels) ? evidenceLabels : ['visual'];
  return {
    fix,
    gate: labels.includes('gate') || /^\s*Gate:/i.test(String(task.title ?? '')),
    evidence: wanted.some((l) => labels.includes(l)),
    security: cls === 'D+' || !CLASSES.includes(cls) || labels.includes('security') || guardFileHit(task, { gates, protectedPaths }) !== null,
    ...level,
  };
}

// PROC-GUARD-1 (proposal 2): a criterion that says what must never happen. A guard task's criteria used to name the
// feature but never the safety property, so reviewers found the bypasses one per round.
const MUST_NEVER = /\bnever\b|\bmust\s+not\b|\bmustn't\b|\bfails?\s+closed\b|\bfail-closed\b|\baldri\b|\b(?:må|skal)\s+ikke\b/i;
// The lock, claim and park modules (by file name): their failure is a stuck or doubled queue, not a wrong text.
const LOCK_MODULE = /(?:^|\/)[^/]*(?:lock|claim|park)[^/]*\.(?:[cm]?js|ts)$/i;

/**
 * The warning `add` prints for a guard task without a "must never" criterion, or null. A guard task: class D+, the
 * label security, an owned file on a raise path (guardFileHit), or an owned lock, claim or park module. Such a task
 * needs an acceptance criterion with never, must not or fails closed, or a non-empty `invariant` field. A warning only:
 * add never refuses on it. Pure apart from loading the path rules.
 * @param {{ id?: string, class?: string, labels?: string[], owned_files?: string[], acceptance?: string[], invariant?: unknown }|null} task
 * @param {{ gates?: object|null, protectedPaths?: string[] }} [cfg]
 * @returns {string|null}
 */
function mustNeverWarning(task, cfg = {}) {
  if (!task || typeof task !== 'object') return null;
  const labels = Array.isArray(task.labels) ? task.labels : [];
  const owned = Array.isArray(task.owned_files) ? task.owned_files.filter((f) => typeof f === 'string') : [];
  const lock = owned.find((f) => LOCK_MODULE.test(f.replace(/\\/g, '/')));
  const guard = guardFileHit(task, cfg);
  const why = task.class === 'D+' ? 'class D+' : labels.includes('security') ? 'label security' : guard ? `owns ${guard}` : lock ? `owns ${lock}` : null;
  if (!why) return null;
  const invariant = typeof task.invariant === 'string' ? task.invariant.trim() : Array.isArray(task.invariant) ? task.invariant.join(' ').trim() : '';
  if (invariant) return null;
  const accept = Array.isArray(task.acceptance) ? task.acceptance.filter((c) => typeof c === 'string') : [];
  if (accept.some((c) => MUST_NEVER.test(c))) return null;
  return (
    `WARNING: ${task.id ?? '?'}: a guard task (${why}) has no acceptance criterion that says what must never happen. ` +
    'Add one with never, must not or fails closed (for example "a command it cannot read fails closed"), or an "invariant" field. Added anyway.'
  );
}

// TRIAL-IN-TRACK-1: a mission that asks the track to run a queue itself. The push guard refuses a track those commands,
// also in a throwaway project (lib/pushGuard.js agentQueueReason), so such a round spent a track slot and never started.
const ADD_TO_MERGE =
  /\bfrom\s+[`'"]?(?:ravenseat\s+)?(?:add|init)\b[`'"]?\s+(?:all\s+the\s+way\s+)?(?:to|through|until)\s+[`'"]?(?:ravenseat\s+)?merge\b(?![-\w]|\.\w)/i;
const THROWAWAY = /\b(?:throwaway|scratch|temporary|test)\s+(?:test\s+)?project\b/i;
const QUEUE_CALL = /\bravenseat\s+([a-z][a-z-]*)/gi;
// A sentence that gives the round to the orchestrator, or forbids it, asks the track for nothing.
const NOT_FOR_TRACK = /\borchestrator\b|\bdo(?:\s+not|n't)\b|\bnever\b|\bmust\s+not\b/i;

/**
 * The one WARNING line for a mission that asks its track to run a queue round, or null. It asks for one when it says
 * "from add to merge" (or init), or names a throwaway project and two or more queue commands a track is refused. The
 * refused ones are every queue command missing from the guard's own allow-list. Advice only: nothing is stopped on it.
 * @param {string} id
 * @param {string|null|undefined} text the mission text
 * @returns {string|null}
 */
function queueRunWarning(id, text) {
  if (typeof text !== 'string') return null;
  // By sentence, blank line and list item or heading; a sentence wrapped over two lines stays whole.
  const asked = text
    .split(/(?<=[.!?])\s+|\r?\n\s*(?=\r?\n|[-*+#]|\d+[.)])/)
    .filter((s) => !NOT_FOR_TRACK.test(s))
    .join('\n');
  let why = ADD_TO_MERGE.test(asked) ? '"from add to merge"' : null;
  if (!why && THROWAWAY.test(asked)) {
    const { AGENT_QUEUE_COMMANDS } = require('./lib/pushGuard.js');
    const { QUEUE_COMMANDS } = require('./lib/cliHelp.js');
    // add and edit have their own rules in the guard: a track may run a form of both.
    const open = new Set([...Object.keys(AGENT_QUEUE_COMMANDS), 'add', 'edit']);
    const named = new Set([...asked.matchAll(QUEUE_CALL)].map((m) => m[1].toLowerCase()));
    const refused = [...named].filter((c) => QUEUE_COMMANDS.includes(c) && !open.has(c));
    if (refused.length > 1) why = `a throwaway project with ravenseat ${refused.join(', ')}`;
  }
  if (!why) return null;
  return (
    `WARNING: ${id}: the orchestrator must run the queue round this mission asks for (${why}). ` +
    'The push guard refuses those queue commands to a track, also in a throwaway project. ' +
    'Take the round out of the mission, or say in it that the orchestrator runs it.'
  );
}

// ---- TASKQ-MISSION-1: the "Failure paths" section of a K, D or D+ mission ----
// Why: missing failure-path tests were the most common reason review sent a track back (TASKQ-REVIEW-1, report
// plans/reports/task-failure-patterns-2026-12-18.md, change 2: 64 task-rounds). The section lists each way the change can
// fail as `<trigger> -> <refusal or result> (test: <file or kind>)`; add only sees that it is there and that each line
// names a test. Whether the test is at the right level stays mission text and review.
const FAILURE_PATHS_CLASSES = ['K', 'D', 'D+'];
const FP_HEADING = /^\s*#{1,6}\s+failure[ -]paths\b.*$/i;
const FP_LABEL = /^\s*(?:\*\*)?failure[ -]paths\b[^:*\n]*(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i;
const FP_END = /^\s*(?:#{1,6}\s|\*\*[^*]+\*\*)/;
const FP_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const FP_TEST = /\(\s*[^()]*\btests?\b[^()]*\)|[\w./\\-]+\.(?:test|spec)\.[cm]?[jt]sx?\b|__tests__[/\\]/i;
const FP_NONE = /^(?:none|n\/a)\b\s*(?:\(\s*\S[^)]*\)|[:-]\s*\S)/i;

/**
 * The "Failure paths" section of a mission: { found, lines: [{ text, test }], none }. A heading (`## Failure paths`)
 * or a label line (`**Failure paths:** ...`, its own text the first line) starts it; the next heading or bold label
 * ends it. A list item is one line, an indented line after it continues it. `none` = the only line is
 * `none (<why>)` or `n/a: <why>`. Pure.
 * @param {string|null|undefined} text
 */
function failurePaths(text) {
  const all = typeof text === 'string' ? text.replace(/\r\n/g, '\n').split('\n') : [];
  const at = all.findIndex((l) => FP_HEADING.test(l) || FP_LABEL.test(l));
  if (at < 0) return { found: false, lines: [], none: false };
  const items = [];
  const label = FP_HEADING.test(all[at]) ? null : all[at].match(FP_LABEL);
  if (label && label[1].trim()) items.push(label[1].trim());
  for (const line of all.slice(at + 1)) {
    if (FP_END.test(line)) break;
    if (!line.trim()) continue;
    const item = line.match(FP_ITEM);
    if (item) items.push(item[1].trim());
    else if (/^\s/.test(line) && items.length) items[items.length - 1] += ` ${line.trim()}`;
    else items.push(line.trim());
  }
  const none = items.length === 1 && FP_NONE.test(items[0]);
  return { found: true, lines: items.map((t) => ({ text: t, test: FP_TEST.test(t) || none })), none };
}

/**
 * BONUS-FP-1: the mission without the text `edit --bonus` has just added. The edit joins it to the end after an empty line,
 * where it would be read as part of the last section. It is the newest entry in `task.bonus`; a plugin's is saved on one
 * line with its name in front (lib/pluginActions.js signedText). A text that does not end with it comes back whole. Pure.
 */
function withoutAddition(task, body) {
  const line = (s) => String(s ?? '').replace(/[\s\u0085]+/g, ' ').trim();
  const added = line(Array.isArray(task.bonus) ? task.bonus.at(-1)?.text : '').replace(/^\(from hook:[^)]*\) /, '');
  if (!added) return body;
  for (let at = body.lastIndexOf('\n\n'); at > 0; at = body.lastIndexOf('\n\n', at - 1)) {
    const tail = line(body.slice(at));
    if (tail === added) return body.slice(0, at);
    if (tail.length > added.length) break;
  }
  return body;
}

/**
 * The findings for add: [] for a U task (or any class outside K, D, D+; no class counts as K), a task with no mission
 * text, or a section with a test per line. `text` is the mission as add read it (a mission file); null falls back to
 * an inline `task.mission`. Pure.
 * @returns {{ rule: 'FP1'|'FP2', detail: string }[]}
 */
function failurePathsFindings(task, text) {
  if (!task || typeof task !== 'object') return [];
  const cls = typeof task.class === 'string' && task.class.trim() ? task.class.trim().toUpperCase() : 'K';
  if (!FAILURE_PATHS_CLASSES.includes(cls)) return [];
  const body = typeof text === 'string' ? text : typeof task.mission === 'string' ? task.mission : null;
  if (body === null || !body.trim()) return [];
  const own = failurePaths(withoutAddition(task, body));
  const fp = own.lines.length ? own : failurePaths(body); // the added text may be what brings the section or its lines
  if (!fp.found) return [{ rule: 'FP1', detail: `class ${cls} mission has no "Failure paths" section` }];
  if (!fp.lines.length) return [{ rule: 'FP2', detail: 'the "Failure paths" section names no failure path' }];
  const bad = fp.lines.map((l, i) => (l.test ? 0 : i + 1)).filter(Boolean);
  if (!bad.length) return [];
  return [{ rule: 'FP2', detail: `"Failure paths" line ${bad.join(', ')} names no test` }];
}

/**
 * add's check, in the shape of lib/criteriaLint.js criteriaLint: { errors, lines }. warn (the default): one WARNING
 * line; refuse (strict add, TASKQ-ADD-1): the same text as one error (the caller prefixes the task id).
 * @param {object|null} task
 * @param {string|null} text the mission text (null: the inline mission)
 * @param {{ mode?: 'warn'|'refuse' }} [o]
 */
function failurePathsCheck(task, text, { mode = 'warn' } = {}) {
  const findings = failurePathsFindings(task, text);
  if (!findings.length) return { errors: [], lines: [] };
  const what = findings.map((f) => `${f.rule} ${f.detail}`).join('; ');
  const fix = 'add one line per way the change can fail: `<trigger> -> <refusal or result> (test: <file or kind>)`, or `none (<why>)`';
  if (mode === 'refuse') return { errors: [`failure paths: ${what}; ${fix}`], lines: [] };
  return { errors: [], lines: [`WARNING: ${task.id ?? '?'}: ${what}. Before the start, ${fix}. Added anyway.`] };
}

/** The flags as one short text for make-mission's line ("fix round; no gate, evidence"). */
function flagText(flags) {
  const f = { ...DEFAULT_FLAGS, ...(flags ?? {}) };
  const off = ['gate', 'evidence', 'security'].filter((k) => !f[k]);
  return [f.fix ? 'fix round' : 'first round', off.length ? `no ${off.join(', ')}` : '', f.tests === false ? 'test level lint' : '']
    .filter(Boolean)
    .join('; ');
}

/**
 * HOTFIX-LEVEL-1: the hotfix rules a mission at test level lint gets in place of its test steps (make-mission.mjs puts
 * them in the per-track part, so a project's own template without the `tests` sections still gets them). Pure.
 * @param {{ lint?: string[] }} [o] lint: the project's lint commands (from gates.quick); none named = "the project's lint"
 * @returns {string}
 */
function lintLevelBlock({ lint = [] } = {}) {
  const cmds = (Array.isArray(lint) ? lint : []).filter((x) => typeof x === 'string' && x.trim());
  const run = cmds.length ? cmds.map((x) => CODE + x + CODE).join(', ') : "the project's lint command";
  return [
    '**Test level lint (hotfix rules, binding; they replace every test and gate step in this mission):**',
    `- Run lint (${run}) and only the test files you add or change yourself, once, at the end, before the report.`,
    '- No other tests, no full suite, no gates (no precheck, `--quick` or `--full`) and no repeated runs: the tests run',
    '  once before push. A red lint or a red test file of your own: fix it, then run that one check again.',
    '- On the RESULT line `gates=TARGETED` means: lint and your own test files green. A step elsewhere that asks for a',
    '  green precheck or the targeted tests means the same at this level. Name what you ran in `track-result.md`; a check',
    '  you could not run is `Not run: <check> (<reason>)`, never passed.',
    '- Commit everything before you report; a check run of your own is never gate evidence. Never write the gate evidence',
    '  or the queue files yourself.',
  ].join('\n');
}

/** Does a `when:` condition list hold? Every word must: `x` is flags.x, `!x` its opposite; an unknown name counts as on. */
function whenHolds(words, flags) {
  return words.every((w) => {
    const not = w.startsWith('!');
    const name = not ? w.slice(1) : w;
    const on = Object.prototype.hasOwnProperty.call(flags, name) ? Boolean(flags[name]) : true;
    return not ? !on : on;
  });
}

/**
 * Keeps only the class sections that apply to the class. An unknown or missing class gives EVERYTHING (safe: nothing
 * binding is dropped). The marker lines are always removed, and three or more line breaks are collapsed to two.
 * TOKEN-15: `<!-- when: fix -->`, `<!-- when: !fix -->`, `<!-- when: gate -->` … `<!-- /when -->` sections follow the
 * task flags (missionFlags; left out = DEFAULT_FLAGS, the full first-round text). An unknown class also uses the
 * defaults, so it keeps the full text on a fix round too.
 * @param {string} text
 * @param {string|null} class K, D, D+ or U
 * @param {Partial<typeof DEFAULT_FLAGS>|null} [flags]
 */
function filterClass(text, cls, flags = null) {
  const known = CLASSES.includes(cls);
  const f = known && flags && typeof flags === 'object' ? { ...DEFAULT_FLAGS, ...flags } : DEFAULT_FLAGS;
  const stack = [];
  const out = [];
  for (const l of String(text).split('\n')) {
    const m = l.match(START);
    if (m) {
      const words = m[2].split(/[\s,]+/).filter(Boolean);
      stack.push(m[1] === 'class' ? known ? words.includes(cls) : true : whenHolds(words, f));
      continue;
    }
    const e = l.match(END);
    if (e) {
      if (!stack.length) throw new Error(`<!-- /${e[1]} --> without a start`);
      stack.pop();
      continue;
    }
    if (stack.every(Boolean)) out.push(l);
  }
  if (stack.length) throw new Error('<!-- class: … --> or <!-- when: … --> without its end marker');
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ---- TOKEN-15B (gap review M1): the shared protocol split into a static prefix and a per-track part ----
// The prompt cache reuses a prompt's leading bytes. A protocol with the track id, branch and head in its first lines
// and the fix-round cuts spread through it differs from the first line on, per track. splitProtocol keeps the class
// filter and the task flags of filterClass, but sorts by paragraph: a paragraph with no per-track placeholder and no
// <!-- when: … --> section is the same for every track of the class (the static prefix, written first); every other
// paragraph (placeholders, flag sections, kept or not) goes to the per-track part, in its template order.

/** The per-track placeholders make-mission.mjs swaps (one source for the split and its test). */
const TRACK_PLACEHOLDER = /__(?:TRACK|BRANCH|HEAD|BLOCK)__/;

/**
 * The shared protocol as { prefix, rest }: prefix byte-identical for every track of one class (whatever its id,
 * branch, head or flags), rest the per-track paragraphs (placeholders still in; the caller swaps them). Paragraphs
 * are split on blank lines outside a when section; a paragraph that ends with ":" (a heading such as "**Ownership:**")
 * stays with the next one. Joining prefix and rest gives filterClass's paragraphs, reordered. Throws like filterClass on
 * unbalanced markers.
 * @param {string} text the shared protocol with its class and when markers (make-queue-common.mjs output)
 * @param {string|null} cls K, D, D+ or U (unknown: everything, as filterClass)
 * @param {Partial<typeof DEFAULT_FLAGS>|null} [flags]
 * @returns {{ prefix: string, rest: string }}
 */
function splitProtocol(text, cls, flags = null) {
  const known = CLASSES.includes(cls);
  const f = known && flags && typeof flags === 'object' ? { ...DEFAULT_FLAGS, ...flags } : DEFAULT_FLAGS;
  const stack = []; // { kind, holds }
  const paragraphs = []; // { lines, dynamic }
  let cur = { lines: [], dynamic: false };
  const flush = () => {
    if (cur.lines.length || cur.dynamic) paragraphs.push(cur);
    cur = { lines: [], dynamic: false };
  };
  const classOk = () => stack.every((s) => s.kind !== 'class' || s.holds);
  for (const l of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const m = l.match(START);
    if (m) {
      const words = m[2].split(/[\s,]+/).filter(Boolean);
      if (m[1] === 'when' && classOk()) cur.dynamic = true;
      stack.push({ kind: m[1], holds: m[1] === 'class' ? (known ? words.includes(cls) : true) : whenHolds(words, f) });
      continue;
    }
    const e = l.match(END);
    if (e) {
      if (!stack.length) throw new Error(`<!-- /${e[1]} --> without a start`);
      stack.pop();
      continue;
    }
    if (!classOk()) continue;
    const inWhen = stack.some((s) => s.kind === 'when');
    if (!inWhen && !l.trim()) {
      // A heading line ending in ":" belongs to the paragraph after it.
      const last = cur.lines[cur.lines.length - 1];
      if (last && /:(?:\*\*)?\s*$/.test(last) && !/^#/.test(last)) cur.lines.push('');
      else flush();
      continue;
    }
    if (inWhen) cur.dynamic = true;
    if (TRACK_PLACEHOLDER.test(l)) cur.dynamic = true;
    if (stack.every((s) => s.holds)) cur.lines.push(l);
  }
  if (stack.length) throw new Error('<!-- class: … --> or <!-- when: … --> without its end marker');
  flush();
  const join = (ps) =>
    ps
      .map((p) => p.lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, ''))
      .filter((s) => s.trim())
      .join('\n\n');
  return { prefix: join(paragraphs.filter((p) => !p.dynamic)), rest: join(paragraphs.filter((p) => p.dynamic)) };
}

/**
 * The class in a track block: a separate "CLASS: X" line wins, otherwise "class X" in the ## TRACK heading (queue.mjs writes
 * "## TRACK id (title; source: …; class D+, estimate 40 min)"). Null when there is none.
 * @param {string} body
 */
function classFromBlock(body) {
  const lines = String(body).split(/\r?\n/);
  // Only the header (the lines above the first "## " heading): a "CLASS: K" line in the mission text below, such as a
  // quoted example, must never strip a D/D+ task's rules (audit P0-3, 11.12).
  const first = lines.findIndex((l) => l.startsWith('## '));
  const own = (first >= 0 ? lines.slice(0, first) : lines).find((l) => /^CLASS:/.test(l));
  const candidate = own
    ? own.slice('CLASS:'.length).trim()
    : (lines.find((l) => /^## TRACK\b/.test(l))?.match(/\bclass\s+(D\+|[KDU])(?![\w+])/)?.[1] ??
      null);
  return CLASSES.includes(candidate) ? candidate : null;
}

/** GitHub-style slug of a heading: lowercase, punctuation removed, whitespace to hyphens. */
function slug(t) {
  return String(t)
    .toLowerCase()
    .replace(/[`*_]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * The line range (1-based, inclusive) of the section the pointer refers to, or null.
 * § N: a heading that starts with N (also "§ N", "N.", "N)" or "N:"), but not N.M when only N is referenced.
 * #anchor: a heading with the same slug, otherwise one that contains the anchor (hyphens as whitespace).
 * @param {string} text the whole document
 * @param {{ section?: string, anchor?: string }} p
 */
function sectionArea(text, { section, anchor }) {
  const lines = String(text).split(/\r?\n/);
  const headings = [];
  let inCode = false;
  lines.forEach((l, i) => {
    if (/^```/.test(l)) inCode = !inCode;
    const m = !inCode && l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (m) headings.push({ i, level: m[1].length, text: m[2] });
  });
  let match = null;
  if (section) {
    const esc = section.replace(/\./g, '\\.');
    const re = new RegExp(`^(?:§\\s*)?${esc}(?:$|[\\s):]|\\.(?!\\d))`);
    match = headings.find((o) => re.test(o.text.trim()));
  } else if (anchor) {
    const a = anchor.toLowerCase();
    match =
      headings.find((o) => slug(o.text) === a) ??
      headings.find((o) => o.text.toLowerCase().includes(a.replace(/-/g, ' ')));
  }
  if (!match) return null;
  const next = headings.find((o) => o.i > match.i && o.level <= match.level);
  let end = next ? next.i : lines.length;
  while (end > match.i + 1 && !lines[end - 1].trim()) end--; // empty lines at the end do not count
  return { from: match.i + 1, to: end };
}

// "docs/x.md § 6", "`docs/x.md` § 6.2", "`docs/x.md#heading`", also with an absolute Windows path. A closing
// backtick is included in the match, so "(line A–B)" ends up outside the code span.
const POINTER =
  /`?((?:[A-Za-z]:[\\/])?[\w.~\\/-]*[\w-]\.md)`?(?:\s*§\s*(\d+(?:\.\d+)*)(?![\d.]\d)|#([\p{L}\p{N}_-]+)(?![\p{L}\p{N}_-]))`?(?!`?\s*\(line)/gu;

/**
 * Appends "(line A–B)" after every section pointer that can be looked up. Pointers without a section, and pointers to
 * files or sections that do not exist, are left untouched (backward compatible).
 * @param {string} text the mission
 * @param {(file: string) => string|null} read reads a document (path relative to the repo root, or absolute)
 */
function sectionPointers(text, read) {
  const cache = new Map();
  const get = (file) => {
    if (!cache.has(file)) {
      let t = null;
      try {
        t = read(file);
      } catch {
        t = null;
      }
      cache.set(file, t);
    }
    return cache.get(file);
  };
  return String(text).replace(POINTER, (whole, file, section, anchor) => {
    const doc = get(file);
    if (doc == null) return whole;
    const o = sectionArea(doc, { section, anchor });
    return o ? `${whole} (line ${o.from}–${o.to})` : whole;
  });
}

// ---- The read-first list ---------------------------------------------------------------------------------------------
//
// Why: a track mostly makes one tool call per turn, and every turn rereads the whole context. The files a mission names
// can be read in one turn with parallel calls, so the mission starts with them as a list. The mission text is untrusted
// data: only a bare repo-relative path that exists comes through (checked by the injected exists function), never a
// URL, a glob, an absolute path, a ".." escape or other text.

/** The most paths in the list: enough for a normal mission, short enough to stay one quick block. */
const READ_FIRST_MAX = 12;
const READ_FIRST_HEADING = 'Read these in your first turn, all in the same turn:';

// A word is cut at whitespace, quotes, backticks, parentheses, angle brackets, commas, semicolons, pipes, "=" and "§".
const WORD = /[^\s`'"()<>,;|=§]+/g;
// A bare repo-relative path (no leading "/", no backslash, no drive letter, no "~" or "%VAR%"), optionally followed
// by ":" and the rest of the word.
const BARE = /^([\w@+.-]+(?:\/[\w@+.-]+)*)(?::(.*))?$/;
const GLOB = /[*?[\]{}]/;
const LINES = /^(\d+)(?:[-\u2013](\d+))?$/;
const SECTION_AFTER = /^\s*§\s*(\d+(?:\.\d+)*)/;
const READ_ALSO = /^\s*(?:#{1,6}\s*|[-*]\s*)?(?:\*\*)?read also\b/i;

/**
 * One word as a list entry ("path", "path:12", "path:3-9" or "path § 2.1"), or null when it is not a safe candidate.
 * @param {string} raw the word
 * @param {string} after the text right after the word (for a "§ N" suffix)
 */
function entryFromWord(raw, after) {
  if (raw.includes('://')) return null; // a URL
  let w = raw.replace(/[.,;:!?]+$/, '');
  // Markdown emphasis around a path: **docs/x.md** or *docs/x.md*.
  const em = w.match(/^(\*\*?)([^*]+)\1$/);
  if (em) w = em[2];
  if (GLOB.test(w)) return null;
  const m = w.match(BARE);
  if (!m) return null;
  const file = m[1].replace(/^(?:\.\/)+/, '');
  const parts = file.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.toLowerCase() === '.git')) return null;
  // It must look like a file: a folder part or an extension. Existence is checked by the caller.
  if (parts.length < 2 && !/\.[\w-]+$/.test(file)) return null;
  const lines = m[2] != null ? m[2].match(LINES) : null;
  if (lines) return { file, entry: `${file}:${lines[1]}${lines[2] ? `-${lines[2]}` : ''}` };
  const section = m[2] == null ? String(after).match(SECTION_AFTER) : null;
  return { file, entry: section ? `${file} § ${section[1]}` : file };
}

/** The candidate entries in a text, in order. */
function entriesIn(text) {
  const s = String(text);
  const out = [];
  for (const m of s.matchAll(WORD)) {
    const e = entryFromWord(m[0], s.slice(m.index + m[0].length, m.index + m[0].length + 40));
    if (e) out.push(e);
  }
  return out;
}

/** The text of a "Read also" section: its own line and the lines under it, up to a blank line after content or a heading. */
function readAlsoSection(text) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((l) => READ_ALSO.test(l));
  if (start < 0) return '';
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^#{1,6}\s/.test(l)) break;
    if (!l.trim()) {
      if (out.length > 1) break;
      continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

// The lines the queue writes into a track block itself (logic/external.js trackBlock, doneCheck.js): the ## TRACK
// heading, ownership, reads and the done command. Their paths only fill what is left under the cap after the
// mission text, so twelve owned files never push out the files the mission asks the track to read.
const QUEUE_LINE = /^(?:## TRACK\b|\*\*(?:Ownership in the queue|Reads \(not owned\)|Done command \(binding\)):\*\*)/;

// READ-FIRST-1: the two sections the queue puts in a track block from general text (logic/external.js trackBlock): the
// catalog excerpt (lib/catalogExcerpt.js, one paragraph) and the briefs (lib/briefs.js, a heading and one paragraph per
// brief). The files they name are examples and rules, not this task's work: they took the place of owned files.
const CATALOG_START = /^\*\*From the project catalog\*\* \(/;
const BRIEF_START = /^Brief [A-Z][A-Za-z0-9]{0,15}: .*\)$/;
/** A brief line that tells the track to read what it names. */
const BRIEF_READ = /(?<!\b(?:never|not)\s)\bread\b/i;

/** The text without the catalog excerpt and the briefs; a brief line that says to read a file stays. */
function withoutGeneralText(text) {
  const briefs = `${require('./lib/briefs.js').HEADING} (`;
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let section = null;
  lines.forEach((l, i) => {
    if (section && !l.trim() && !(section === 'briefs' && BRIEF_START.test(lines[i + 1] ?? ''))) section = null;
    else if (!section && CATALOG_START.test(l)) section = 'catalog';
    else if (!section && l.startsWith(briefs)) section = 'briefs';
    if (!section || (section === 'briefs' && !l.startsWith(briefs) && BRIEF_READ.test(l))) out.push(l);
  });
  return out.join('\n');
}

/** The text split into the mission's own lines and the queue's lines. */
function splitQueueLines(text) {
  const own = [];
  const queue = [];
  for (const l of String(text).split(/\r?\n/)) (QUEUE_LINE.test(l) ? queue : own).push(l);
  return { own: own.join('\n'), queue: queue.join('\n') };
}

/**
 * The paths named in a mission, for the read-first list: a "Read also" section first, then the rest of the mission
 * text in order, then (only if there is room) the queue's own lines (ownership, reads, done command, heading).
 * Deduplicated on the whole entry (path and suffix), capped at max, and only paths for which exists(path) is
 * true. The briefs and the catalog excerpt name no files to read (withoutGeneralText). Never throws for odd input.
 * @param {string} text the mission (the track block)
 * @param {(relPath: string) => boolean} exists is this repo-relative path an existing file in the repo
 * @param {number} [max]
 * @returns {string[]}
 */
function readFirstPaths(text, exists, max = READ_FIRST_MAX) {
  return readFirstItems(text, exists, max).map((x) => x.entry);
}

// A fix round's text (lib/logic/resume.js resumeBlock heading). Only a fix round gets the gate noise removed below.
const FIX_ROUND_HEADING = /^## Fix round \d+ for /m;
// The lines of a fix round that name the gate commands to rerun (lib/fixRound.js gateLines, resume.js fixWorkLines).
const GATE_NOISE_LINE = /^(?:The quick gates are RED\b|The done command is RED\b|Rerun before you report\b|Run before you report\b)/;

/**
 * A fix round's text without the gate noise: the ~~~~ blocks (the gate or done-command log tail, whose test file names
 * are only what happened to run) and the lines that list the gate commands (their script paths are no work to read).
 * Another text comes back as it is.
 */
function withoutGateNoise(text) {
  const s = String(text);
  return FIX_ROUND_HEADING.test(s) ? dropGateLog(s) : s;
}

// The findings of a gate-red round are the gate log itself: a "Commands:" line, ~~~~ blocks and the digest lines.
const GATE_FINDING_LINE = /^(?:- Commands:|Red test files of\b|No file rerun\b|=====\s*red gate digest\b)/;

/** A text without its ~~~~ blocks and the lines that name gate commands or the red files of a gate log. */
function dropGateLog(s) {
  const out = [];
  let fenced = false;
  for (const l of s.split(/\r?\n/)) {
    if (/^~{4,}\s*$/.test(l)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || GATE_NOISE_LINE.test(l) || GATE_FINDING_LINE.test(l)) continue;
    out.push(l);
  }
  return out.join('\n');
}

/**
 * The files a review findings text names, for a fix round's "Read also" line: a repo path as written, or a bare file name
 * ("evidenceWitness.js:270") resolved against the candidate paths (the task's owned files, the paths of its mission).
 * In order of first mention, one entry per file, only files in `candidates` or with a folder part; never throws.
 * @param {string} findings the findings text
 * @param {string[]} candidates repo-relative paths a bare name may stand for
 * @returns {string[]}
 */
function findingFiles(findings, candidates = []) {
  const byName = new Map();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (typeof c !== 'string' || !c) continue;
    const name = c.slice(c.lastIndexOf('/') + 1);
    if (!byName.has(name)) byName.set(name, c);
  }
  const out = [];
  for (const m of dropGateLog(String(findings ?? '')).matchAll(WORD)) {
    const w = m[0].replace(/[.,;:!?]+$/, '').replace(/^\*+|\*+$/g, '');
    const bare = w.match(/^([\w@+.-]+)(?::\d+(?:-\d+)?)?$/);
    const e = entryFromWord(w, '');
    let file = null;
    if (e && e.file.includes('/')) file = e.file;
    else if (bare && byName.has(bare[1])) file = byName.get(bare[1]);
    if (file && !out.includes(file)) out.push(file);
  }
  return out;
}

/** readFirstPaths with the file of each entry kept ({ file, entry }), for readFirstList's placing. */
function readFirstItems(text, exists, max = READ_FIRST_MAX) {
  const seen = new Set();
  const known = new Map();
  const out = [];
  // A fix round: the gate log tail and the gate commands name no files to read (acceptance 1).
  const { own, queue } = splitQueueLines(withoutGeneralText(withoutGateNoise(text)));
  for (const { file, entry } of [...entriesIn(readAlsoSection(own)), ...entriesIn(own), ...entriesIn(queue)]) {
    if (out.length >= max) break;
    if (seen.has(entry)) continue;
    if (!known.has(file)) {
      let ok = false;
      try {
        ok = exists(file) === true;
      } catch {
        ok = false;
      }
      known.set(file, ok);
    }
    if (!known.get(file)) continue;
    seen.add(entry);
    out.push({ file, entry });
  }
  return out;
}

// A read-first entry with a line range at its end ("docs/a.md:3-9" or "docs/a.md:12"). Without one, the entry reads the
// whole file. Matched at the end only, so the colon of a Windows drive ("C:/x/a.md") is no range.
const LINE_RANGE_END = /:\d+(?:-\d+)?$/;

/**
 * The read-first list of a mission with the task's links (roadmap 0p2 step B3), split into what the agent opens and
 * what is private.
 *
 * Order, under ONE cap (max, READ_FIRST_MAX): first the task's links (`links`, already in read-first form, made by
 * the orchestrator from the plan entry and the task's `sources`: lib/taskLinks.js missionLines), then the private
 * links (`privateLinks`, one label each, never a path to open), then the mission's own paths in readFirstPaths order.
 *
 * Each mission path is placed with `place(file)`: it returns the path to write (the same repo-relative path, or the
 * absolute path when the agent's worktree will not have the file), or null for a private file, which then becomes a
 * private line instead. A mission path already read whole by a link is left out, as is an exact duplicate.
 *
 * With no links and the default placing this is exactly readFirstPaths (a task without links keeps its mission
 * byte for byte). Pure: the caller does the I/O (exists, place). Never throws for odd input; a place that throws
 * keeps the path as it is.
 * @param {string} text the mission (the track block)
 * @param {(relPath: string) => boolean} exists is this repo-relative path an existing file in the repo
 * @param {{ links?: string[], privateLinks?: string[], place?: (file: string) => string|null, max?: number }} [o]
 * @returns {{ read: string[], private: string[] }}
 */
function readFirstList(text, exists, { links = [], privateLinks = [], place = (f) => f, max = READ_FIRST_MAX } = {}) {
  // A link is one line of text: anything with a line break is dropped (it could not be one list entry).
  const clean = (l) =>
    Array.isArray(l) ? l.filter((x) => typeof x === 'string' && x.trim() && !/[\r\n]/.test(x)).map((x) => x.trim()) : [];
  const read = [];
  const priv = [];
  const full = () => read.length + priv.length >= max;
  for (const e of clean(links)) if (!full() && !read.includes(e)) read.push(e);
  for (const e of clean(privateLinks)) if (!full() && !priv.includes(e)) priv.push(e);
  // The files a link already reads whole: the mission's own pointer into the same file adds nothing.
  const whole = new Set(read.filter((e) => !LINE_RANGE_END.test(e)));
  const privWhole = new Set(priv);
  for (const { file, entry } of readFirstItems(text, exists, Infinity)) {
    if (full()) break;
    let at = file;
    try {
      at = place(file);
    } catch {
      at = file; // a broken helper never stops the mission: the path stays as the mission wrote it
    }
    const rest = entry.slice(file.length); // "", ":3-9" or " § 2"
    if (at === null) {
      // Private: a label from the repo-relative path, never a path to open.
      const label = `${file}${rest}`;
      if (!privWhole.has(file) && !priv.includes(label)) priv.push(label);
      continue;
    }
    const placed = typeof at === 'string' && at ? at : file;
    const e = `${placed}${rest}`;
    if (whole.has(placed) || read.includes(e)) continue;
    read.push(e);
  }
  return { read, private: priv };
}

/** The block at the top of the mission, or '' for an empty list (no block at all). */
function readFirstBlock(list) {
  const l = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : [];
  return l.length ? [READ_FIRST_HEADING, ...l.map((p) => `- ${p}`)].join('\n') : '';
}

// ---- TOKEN-15 (review L11): sizes in the read-first list ----
// A first turn that opens every listed file whole made small tasks dear in all later turns (29 whole reads of over
// 10,000 chars). The list keeps its one heading and its entries (lib/readFirstReminder.js reads them), but a big file is
// named with its size: one with a range or section is read as that range, widened when needed, one without moves to the
// end as a reference to grep first. TOKEN-15B names every entry of known size with its tier (below).
const BIG_FILE_LINES = 300;

/** The file of one read-first entry ("a.md:3-9", "a.md § 2 (line 3–9)", "`a b.md`"), without its range. */
function entryFile(entry) {
  let s = String(entry ?? '').trim();
  const quoted = /^`([^`]+)`/.exec(s);
  if (quoted) return quoted[1].trim();
  s = s.replace(/\s*\(line[^)]*\)\s*$/i, '').replace(/\s*§.*$/, '').replace(/#.*$/, '');
  return s.replace(/:\d+(?:[-–]\d+)?$/, '').trim();
}

// TOKEN-15B (gap review M2): the list is split into three tiers, in this order, each entry named with its tier in the
// "(lines: …)" note (the note starts with "(line", so lib/readFirstReminder.js entryPath still cuts it off, and the list
// stays one run of "- " lines under the one heading, as the reminder reads it):
//   must read        a file with no range, small enough to read whole (or of unknown size, left as written), and the
//                    task's own links (plan entry, sources) with their range
//   relevant range   an entry with a line range or a section: read that range, widen it when needed
//   other reference  a big file with no range: grep first, then read a range
// A plain ":N" or ":N-M" range into a file that is already a must read is folded into that entry ("see lines 57, 71").
const TIER_MUST = 'must read';
const TIER_RANGE = 'relevant range';
const TIER_REF = 'other reference';
const RANGED = /:\d+(?:[-–]\d+)?$|\(line [^)]*\)$|§/;

/**
 * The read-first block in tiers with sizes (TOKEN-15, tiers TOKEN-15B). `linesOf(file)` gives the line count of an
 * entry's file, or null when unknown (the entry then stays as written, in the tier its form gives). Pure; a linesOf that
 * throws counts as unknown.
 * The task's own links (`must`: the entries readFirstList took from `links`, the plan entry and the task's sources) are
 * must reads with their range too; only a big one without a range becomes a reference.
 * @param {string} block the readFirstBlock text (after sectionPointers)
 * @param {(file: string) => number|null} linesOf
 * @param {number} [big] the line count above which a file counts as big
 * @param {{ must?: string[] }} [o]
 */
function readFirstSizes(block, linesOf, big = BIG_FILE_LINES, { must = [] } = {}) {
  const links = Array.isArray(must) ? must.filter((x) => typeof x === 'string' && x) : [];
  const isLink = (e) => links.some((k) => e === k || e.startsWith(`${k} (line`));
  const lines = String(block ?? '').split('\n');
  if (lines[0] !== READ_FIRST_HEADING || typeof linesOf !== 'function') return String(block ?? '');
  const items = [];
  const other = [];
  for (const l of lines.slice(1)) {
    const m = /^- (.+)$/.exec(l);
    if (!m) {
      other.push(l);
      continue;
    }
    const file = entryFile(m[1]);
    let n = null;
    try {
      n = linesOf(file);
    } catch {
      n = null; // an unreadable file keeps its plain entry
    }
    const size = Number.isInteger(n) ? n : null;
    const ranged = RANGED.test(m[1]);
    const isBig = size !== null && size > big;
    const tier = ranged ? (isLink(m[1]) ? TIER_MUST : TIER_RANGE) : isBig ? TIER_REF : TIER_MUST;
    items.push({ line: l, entry: m[1], file, size, tier, ranged, see: [] });
  }
  // Fold a plain range into the must-read entry of the same file (it is read whole anyway).
  const whole = new Map(items.filter((x) => x.tier === TIER_MUST && !x.ranged && x.size !== null).map((x) => [x.file, x]));
  const kept = items.filter((x) => {
    const r = x.tier === TIER_RANGE && whole.has(x.file) ? /^:(\d+(?:[-–]\d+)?)$/.exec(x.entry.slice(x.file.length)) : null;
    if (r) whole.get(x.file).see.push(r[1]);
    return !r;
  });
  const note = (x) => {
    if (x.size === null) return x.line;
    if (x.tier === TIER_MUST && x.ranged) return `${x.line} (lines: ${x.size} in all; ${TIER_MUST}: this range)`;
    if (x.tier === TIER_MUST) return `${x.line} (lines: ${x.size}; ${TIER_MUST}${x.see.length ? `, see lines ${x.see.join(', ')}` : ''})`;
    if (x.tier === TIER_RANGE) return `${x.line} (lines: ${x.size} in all; ${TIER_RANGE}, widen it when callers or side effects need it)`;
    return `${x.line} (lines: ${x.size}; ${TIER_REF}: search it first, then Read a range)`;
  };
  const tiers = [TIER_MUST, TIER_RANGE, TIER_REF].flatMap((t) => kept.filter((x) => x.tier === t).map(note));
  return [lines[0], ...tiers, ...other].join('\n');
}

/** The start of the line for a private document: the agent asks for an excerpt instead of opening the file. */
const PRIVATE_LINE = 'Private, ask the orchestrator for an excerpt (do not open it):';

/**
 * The private lines right under the read-first block, one per private document (privatePaths with read: false), or
 * '' when there are none. Never a path to open: the label is the repo-relative path and its anchor, so the agent can
 * name what it needs, and the orchestrator decides what to hand over.
 * @param {string[]} list labels such as "docs/internal/x.md § 2"
 */
function privateBlock(list) {
  const l = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : [];
  return l.map((p) => `${PRIVATE_LINE} ${p}`).join('\n');
}

/**
 * An exists function for readFirstPaths: true only for a file that, after resolving symlinks, lies inside one of the
 * roots (this tree first, then the main tree). An absolute path or a ".." escape is false. The only I/O in this file,
 * and only when the caller uses it (fs can be replaced in tests).
 * @param {string[]} roots
 * @param {typeof import('node:fs')} [f]
 */
function repoFileExists(roots, f = require('node:fs')) {
  const rootOf = repoFileRoot(roots, f);
  return (rel) => rootOf(rel) !== null;
}

/**
 * The same test as repoFileExists, answering WHICH root holds the file (the first one, as given), or null. The
 * mission uses it to write the absolute path of a file the agent's worktree will not have (make-mission.mjs place).
 * @param {string[]} roots
 * @param {typeof import('node:fs')} [f]
 * @returns {(rel: string) => string|null}
 */
function repoFileRoot(roots, f = require('node:fs')) {
  const path = require('node:path');
  return (rel) => {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return null;
    for (const root of roots.filter(Boolean)) {
      try {
        const base = f.realpathSync(root);
        const full = f.realpathSync(path.resolve(base, rel));
        const r = path.relative(base, full);
        if (!r || path.isAbsolute(r) || r.split(path.sep)[0] === '..') continue;
        if (f.statSync(full).isFile()) return root;
      } catch {
        // not in this root; try the next one
      }
    }
    return null;
  };
}

// ---- tc1: the tools a track can run here, so it does not reach for `npx <tool>` the repo does not have ----
// Friction: a few short lines in every mission (names only, each list capped). Default on (mission.toolCatalog): a
// queue agent's npx of an unknown package is denied (lib/pushGuard.js npx-unknown), and without the list the agent finds
// out by trying, which costs a denied call and a turn each time.
const TOOL_CAP = 12;
/** A name from package.json or node_modules/.bin that is safe to print: npm name characters and ':' (script names). */
const TOOL_NAME = /^[A-Za-z0-9@][A-Za-z0-9@/._:-]{0,59}$/;
const capped = (names, cap = TOOL_CAP) =>
  names.length > cap ? `${names.slice(0, cap).join(', ')} +${names.length - cap} more` : names.join(', ');

/**
 * The "Tools here" block for the shared protocol (mission.toolCatalog): package.json scripts and devDependencies, the
 * names in node_modules/.bin (an installed tool runs without a download), the gates, the targeted test command when
 * vitest is a dependency, `node --check` and read-only git. Pure: the caller reads package.json and the .bin folder.
 * Fix round 1 item 3: never a command the mission forbids. The whole-suite scripts (`test`, `test:*`, `gates*`) are left
 * out, since a track runs the gates instead; with heavy (processGuard.heavyQueue not off and the machine queue set up)
 * a run the heavy guard counts as heavy is wrapped in `<cli> heavy --` (TSP-4: up to 10 vitest files run at once).
 * @param {{ pkg?: object|null, bin?: string[], cli?: string, heavy?: boolean, runFiles?: string|null }} [o] runFiles: tests.runFiles
 * @returns {string} the block, ending in '\n'
 */
function toolCatalog({ pkg = null, bin = [], cli = 'ravenseat', heavy = false, runFiles = null } = {}) {
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).filter((n) => TOOL_NAME.test(n)).sort() : []);
  const scripts = keys(pkg?.scripts).filter((n) => !/^(test|gates?)(:|$)/i.test(n));
  const dev = keys(pkg?.devDependencies);
  const deps = new Set(['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((f) => keys(pkg?.[f])));
  // The project's own command for named files (tests.runFiles) wins; without {files} the files are appended.
  const own = typeof runFiles === 'string' ? runFiles.trim() : '';
  const line = own.includes('{files}') ? own.replaceAll('{files}', '<files>') : own && `${own} <files>`;
  const plain = line || (deps.has('vitest') ? 'npx vitest run <files>' : null);
  // SETTINGS-STATS-WAIT-1: the heavy guard itself says what is heavy (lib/heavyCommand.js), asked with real file names in
  // the line. Heavy with one file (npm test, jest): the line is the wrapped command. Heavy only with more than
  // TARGETED_MAX files (TSP-4, a vitest run): the plain line, and the two wrapped forms beside it.
  const isHeavy = (n) => heavy && plain && HC.heavyMatch(plain.replaceAll('<files>', Array(n).fill('a.test.ts').join(' '))) !== null;
  const always = isHeavy(1);
  const wrap = !always && isHeavy(HC.TARGETED_MAX + 1);
  const shown = always ? `${cli} heavy -- ${plain}` : plain;
  // .bin holds a shim per platform (x, x.cmd, x.ps1): one name each, and none that devDependencies already names.
  const bins = [...new Set((Array.isArray(bin) ? bin : []).map((n) => String(n).replace(/\.(cmd|ps1|exe)$/i, '')))]
    .filter((n) => TOOL_NAME.test(n) && !dev.includes(n))
    .sort();
  const code = (x) => CODE + x + CODE;
  return [
    '**Tools here** (they run locally, without a download; `npx` of any other package is denied for queue agents):',
    ...(scripts.length ? [`- npm run: ${capped(scripts)}`] : []),
    ...(dev.length ? [`- devDependencies: ${capped(dev)}`] : []),
    ...(bins.length ? [`- node_modules/.bin: ${capped(bins)}`] : []),
    `- gates: ${code(`${cli} gates --precheck`)} (every class; receive runs the quick gate, its commands in the line above)`,
    ...(shown ? [`- targeted tests: ${code(shown)}${wrap ?` (short output, no slot: ${code(`${cli} heavy --now -- ${plain}`)}; at most 10 files; more: ${code(`${cli} heavy -- ${plain}`)})` : ''}`] : []),
    `- always: ${code('node --check <file>')}, read-only git (${code('status')}, ${code('diff')}, ${code('log')}, ${code('show')}, ${code('grep')}, ${code('blame')})`,
    '- a tool that is missing: name it in the report; the owner can install it or add it to `guards.agentPackages`.',
    '',
  ].join('\n');
}

// ---- U5: the checklist at the very end of every mission (recency) ----
// Friction: none; 8-10 short lines (about 150 tokens) in each prompt. The rules they repeat are already in the mission;
// the end of a long prompt is what a model weighs most, so the binding parts are said once more there.
const CHECKLIST_HEADING = '## Before you deliver (checklist)';

/**
 * PL-FINDING-280: the project's test command run through `<cli> heavy`, so a track's tests take a shared slot. A command
 * that calls heavy itself stays as it is. A line the shell would split (&&, |, ;) goes in quotes, whole. Pure.
 */
function inHeavySlot(command, cli) {
  const SC = require('./lib/shellCommands.js');
  const own = SC.segments(command).some((seg) => {
    const t = SC.stripRedirects(SC.tokens(seg.text));
    const i0 = SC.firstWordIndex(t);
    return i0 < t.length && SC.queueCall(t, i0)?.name === 'heavy';
  });
  if (own) return command;
  const q = command.includes('"') ? "'" : '"';
  return `${cli} heavy -- ${/[&|;<>]/.test(command) ? q + command + q : command}`;
}

/** At most this many held files by name in the mission; the rest is a count. */
const HELD_MAX = 10;
/** Folders every task has files in: being in the same one says nothing about the same area. */
const SHARED_FOLDER = /(?:^|\/)(?:__tests__|tests?|changelog\.d)\//i;

/**
 * FRICTION-CUT-2: the files other active tasks hold in this task's area, so the track writes a WIRE line at once instead
 * of asking for the file first. The area is the files the mission names (first in the list), then the folders of the
 * task's owned files, shared patch and reads. Its own files are never in it. Who holds what is conflicts.js effectiveClaims.
 * @param {object|null} task  @param {object[]|null|undefined} tasks queue.json tasks
 * @returns {string[]}
 */
function heldFiles(task, tasks) {
  if (!task || !Array.isArray(tasks)) return [];
  const C = require('./lib/logic/conflicts.js');
  const paths = (x) => (Array.isArray(x) ? x.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '')) : []);
  const folder = (p) => p.slice(0, p.lastIndexOf('/') + 1).toLowerCase();
  const mine = [...paths(task.owned_files), ...paths(task.shared_patch)];
  const area = new Set([...mine, ...paths(task.reads)].filter((p) => !SHARED_FOLDER.test(p)).map(folder));
  const text = String(task.mission ?? '').replace(/\\/g, '/').toLowerCase();
  const named = new Set();
  const near = new Set();
  for (const other of tasks) {
    if (!other || other.id === task.id) continue;
    for (const f of paths(C.effectiveClaims(other))) {
      if (mine.some((m) => C.fileOverlap(m, f))) continue;
      if (text.includes(f.toLowerCase())) named.add(f);
      else if (area.has(folder(f)) && !SHARED_FOLDER.test(f)) near.add(f);
    }
  }
  return [...named, ...near];
}

/**
 * The closing checklist: owned files, the do-not list, the acceptance criteria and the verify command. 8 to 10 lines.
 * Pure. `task` may be null (a wave mission without a queue task): the lines then point to the mission.
 * @param {{ owned_files?: string[], reads?: string[], acceptance?: string[], done_when?: string }|null} task
 * @param {{ cli?: string, tests?: string|null, cls?: string|null, lines?: Record<string, string|null>|null }} [o] `tests` = the targeted test command
 *   (tests.runFiles), {files} allowed; null = not set, so no runner is named (never a guessed one: a project that is not
 *   Node has no vitest). `cls` = the track's class; U (investigation, no production code) gets no test clause (V3, P1-11).
 *   `lines` = the client's own lines (owned, verify, commit, result; null drops the line), by default the `checklist` of
 *   the task's client addendum (CX-SEC-1: a read-only Codex track is not told to commit or run the gates).
 *   `held` = heldFiles' result: one more line with at most HELD_MAX names; none when it is empty.
 *   `testSize` = lib/testRoom.js missionLine: how many new test lines fit; null (the setting is off) gives no line.
 * @returns {string}
 */
function missionChecklist(task, { cli = 'ravenseat', tests = null, cls = null, lines = clientChecklist(task), testLevel = 'default', held = [], testSize = null } = {}) {
  const list = (x, n) => {
    const l = Array.isArray(x) ? x.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()) : [];
    if (!l.length) return null;
    return l.length > n ? `${l.slice(0, n).join(', ')} +${l.length - n} more` : l.join(', ');
  };
  const cutTo = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const owned = list(task?.owned_files, 8);
  const reads = list(task?.reads, 5);
  const accept = (Array.isArray(task?.acceptance) ? task.acceptance : []).filter((c) => typeof c === 'string' && c.trim());
  const done = typeof task?.done_when === 'string' && task.done_when.trim() ? task.done_when.trim() : null;
  const testCmd = typeof tests === 'string' && tests.trim() ? inHeavySlot(tests.trim(), cli).split('{files}').join('<files>') : null;
  // DELIVERY-KIND-1: a task with a delivery field says what to hand in; a report-only one gets no commit and test lines.
  const handIn = require('./lib/logic/missionDescriptor.js').handInLine(task);
  const reportOnly = require('./lib/taskFields.js').deliveryOf({ class: cls, delivery: task?.delivery }) === 'report';
  const testPart =
    reportOnly
      ? ''
      : testCmd
        ? `, and targeted tests (${CODE}${testCmd}${CODE}) green`
        : ', and the targeted tests for what you changed green (the project\'s own test runner)';
  const acceptLine = accept.length
    ? `- [ ] Acceptance met, each with file:line or test in track-result.md: ${accept.slice(0, 3).map((c, i) => `${i + 1}. ${cutTo(c.trim().replace(/\s+/g, ' '), 90)}`).join(' ')}${accept.length > 3 ? ` (+${accept.length - 3} more above)` : ''}`
    : '- [ ] The mission\'s goal is met, and track-result.md says how (file:line or test).';
  const own = (key, fallback) => (lines && Object.hasOwn(lines, key) ? lines[key] : fallback);
  return [
    CHECKLIST_HEADING,
    own('owned', `- [ ] Changed only your owned files: ${owned ?? 'what the mission names (list them in the report)'}.`),
    `- [ ] Do not change${reads ? ` the reads (${reads}),` : ''} files other tasks own, hooks, settings, CLAUDE*.md, queue.json or gate evidence.`,
    held.length ? `- [ ] Other tasks hold these now, so go straight to a WIRE line: ${list(held, HELD_MAX)}.` : null,
    '- [ ] Do not push, merge, force anything or run the whole suite (`--quick`/`--full`): receive and merge do that.',
    acceptLine,
    testLevel === 'lint'
      ? '- [ ] Verify (test level lint): lint green and only the test files you added or changed green, run once at the end; no gates, no other tests.'
      : own('verify', `- [ ] Verify: ${CODE}${cli} gates --precheck${CODE} green${done ? `, the done command ${CODE}${cutTo(done, 120)}${CODE} exits 0` : ''}${testPart}.`),
    reportOnly || cls === 'U' ? null : testSize,
    handIn && `- [ ] ${handIn}`,
    handIn && reportOnly ? null : own('commit', '- [ ] Committed with a pathspec (`git commit -m "..." -- <paths>`), nothing left uncommitted.'),
    own('result', '- [ ] The RESULT line first in the answer and in track-result.md; owner questions registered with `ravenseat question`.'),
    ...(FAILURE_PATHS_CLASSES.includes(cls) && testLevel !== 'lint' ? ['', FAILURE_CHECK_HEADING, ...FAILURE_CHECK] : []),
  ]
    .filter((line) => typeof line === 'string')
    .join('\n');
}

// TASKQ-MISSION-1: the recurring review findings (TASKQ-REVIEW-1 report, classes C1-C11), in the report's rank order,
// for K, D and D+ tracks at the end of the prompt. At most 15 lines with the heading, and short: every prompt carries it,
// fix rounds too (missionFlags.test.ts keeps a fix-round mission 40 % shorter than the full one).
const FAILURE_CHECK_HEADING = '**Recurring review findings (rank order):**';
const FAILURE_CHECK = Object.freeze([
  '- [ ] Tests importing your files pass; the caller calls the new code.',
  '- [ ] Lists, help and docs name the change.',
  '- [ ] Each "Failure paths" line and refusal has a test, one via the real entry.',
  '- [ ] A failing git, fs or spawn fails closed, never reads as empty.',
  '- [ ] Every site of a changed rule changed; new tests red without it.',
]);

/**
 * The checklist lines of the task's client, the host's when it names none (its missionAddendum().checklist), or null for a
 * client without such lines or an unknown client (that task then gets the default lines, and fill refuses the client).
 * CX-SEC-1 (audit 12.12, P2): the Codex addendum replaces the commit and gates lines, which its read-only sandbox refuses.
 */
function clientChecklist(task) {
  const id = require('./lib/taskFields.js').clientOf(task);
  try {
    const lines = require('./lib/clients/index.js').worker(id).missionAddendum?.({})?.checklist;
    return lines && typeof lines === 'object' ? lines : null;
  } catch {
    return null;
  }
}

/**
 * The queue task a mission's track id belongs to: the task with that id, else, for a fix round (`K1-r1`, the track id
 * run.mjs and resume give it), the base task, so the round's checklist keeps the owned files, acceptance and done
 * command (V3, P1-11). Null when neither exists. Pure.
 * @param {object[]|null|undefined} tasks queue.json tasks
 * @param {string} id the track id
 */
function checklistTask(tasks, id) {
  const list = Array.isArray(tasks) ? tasks : [];
  const exact = list.find((o) => o?.id === id);
  if (exact) return exact;
  const base = String(id ?? '').replace(/-r\d+$/i, '');
  return base !== id ? (list.find((o) => o?.id === base) ?? null) : null;
}

module.exports = {
  CLASSES,
  CHECKLIST_HEADING,
  missionChecklist,
  heldFiles,
  checklistTask,
  toolCatalog,
  READ_FIRST_MAX,
  READ_FIRST_HEADING,
  readFirstPaths,
  findingFiles,
  withoutGateNoise,
  readFirstList,
  readFirstBlock,
  readFirstSizes,
  BIG_FILE_LINES,
  privateBlock,
  repoFileExists,
  repoFileRoot,
  gateText,
  makeQueueCommon,
  commitStyleSections,
  fillClient,
  filterClass,
  splitProtocol,
  TRACK_PLACEHOLDER,
  DEFAULT_FLAGS,
  TEST_LEVELS,
  testLevelOf,
  lintLevelBlock,
  missionFlags,
  guardFileHit,
  mustNeverWarning,
  queueRunWarning,
  FAILURE_PATHS_CLASSES,
  FAILURE_CHECK_HEADING,
  failurePaths,
  failurePathsFindings,
  failurePathsCheck,
  flagText,
  classFromBlock,
  sectionArea,
  sectionPointers,
};
