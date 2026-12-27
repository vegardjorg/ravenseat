// =============================================================
// planReview.js: the narrow review before a risky task starts (DR-1, plans/drift-vurdering-2026-11-21.md section 5).
//
// WHY: a wrong boundary or data model is cheapest to find before a 40 to 120 minute track and its review rounds are
// spent on it. The intake triage (lib/queueTriage.js) already runs a short read-only agent before `fill` starts a task;
// the plan review is a second fixed checklist on that same step, not a new pipeline: one agent, one pass, one prompt
// with both answers (TRIAGE and PLANREVIEW), and only for risky tasks.
//
// Risky: the task's class is in planReview.classes (default D+: rare, and where a wrong plan costs most) OR it meets an
// accepted sensitive zone (lib/catalogZones.js zonesFor; the set is empty by default, so this adds nothing until the
// owner accepts a zone). A fix task or a continuation is never reviewed (the same rule as the triage).
//
// The checklist (one pass, about 20 turns, file:line or no note): (1) data model and migrations, (2) public interfaces
// and file formats, (3) irreversible steps (data deletion, renames others depend on), (4) file boundaries (a file the
// change needs missing from owned_files), (5) assumptions in the mission that the code contradicts. For a zone task also
// the reversibility questions (plans/plan-gate-vurdering-2026-11-21.md section 6).
//
// The answer: PLANREVIEW ok | notes | ask.
//   ok      nothing to add; the task can start.
//   notes   the note goes into the mission as an addition (the bonus, "PLAN REVIEW notes"), then the task can start.
//   ask     advisory (the default): the same as notes. block (planReview.mode, off by default since it stops work): an
//           owner question planreview-<id> with choices (Keep and start anyway, Rewrite); the task waits on it.
// A notes answer that names no file (RETRIAGE-1: a file:line or a path, the line number optional) is dropped (recorded
// as ok with a remark): a vague note costs the track more than it gives. An ASK that names no file is never ok
// (TOKEN-18, plans/tokenoptimalisering-arkitektur-2026-12-13.md L12): a shortened answer can lose the file and still
// carry a real owner point, so it goes back for clarification. It is recorded (plan_review.clarify, the note kept) but
// does not count as a review: the task stays a triage candidate, does not start, and the next prompt asks the helper to
// name the file (clarifyLines) or answer ok or notes. At most CLARIFY_MAX (2) such rounds: the next ask without a file
// goes to the owner as one question (planreview-<id>, in every mode) instead of a new triage run, so a vague ask never
// loops and its point is not lost.
// Which files an answer names (review round 2): the structured field first, a `FILES: <path[:line]>, ...` line in the
// note or the --plan-files flag (fileRefs); the NAMES_FILE regex on the free note only when neither is there. The
// answer is measured (NOTE_MAX, the file test) after its echo is cut: the PLANREVIEW and TRIAGE words, the task title and
// the prompt's intro quoted back (stripEcho), so a repeated task text that names a file never makes a vague ask count.
//
// Pure logic (no file I/O). Used by lib/queueTriage.js and cli/triage.mjs. Tested in lib/__tests__/planReview.test.ts.
// =============================================================
'use strict';

const MODES = Object.freeze(['off', 'advisory', 'block']);
const RESULTS = Object.freeze(['ok', 'notes', 'ask']);
/** The defaults (lib/queueConfig.js STANDARD.planReview holds the same values). */
const DEFAULTS = Object.freeze({ mode: 'advisory', classes: Object.freeze(['D+']) });
/** A file:line reference: a path with an extension, a colon and a line number. */
const FILE_LINE = /[\w./\\-]+\.[A-Za-z0-9]+:\d+/;
/**
 * RETRIAGE-1 (13.12): a note that names a file is kept, with or without a line number: a file:line, a path with a
 * folder and an extension (cli/orchestrator.mjs), or a file name with a code or text extension (guards.js). Words like
 * "e.g.", "3.5" or "and/or" name no file.
 */
const NAMES_FILE = new RegExp(
  [
    FILE_LINE.source,
    String.raw`[\w.-]+(?:[\\/][\w.-]+)+\.[A-Za-z][A-Za-z0-9]*`,
    String.raw`\b[\w-]+\.(?:m?[jt]sx?|c[jt]s|json|md|ya?ml|sql|py|sh|ps1|toml|css|html?)\b`,
  ].join('|'),
);
const NOTE_MAX = 1500;
/** TOKEN-18: the clarification rounds for an ask that names no file; the next such ask goes to the owner. */
const CLARIFY_MAX = 2;
/** One whole file reference (a FILES entry): the NAMES_FILE forms, anchored. */
const ONE_FILE = new RegExp(`^(?:${NAMES_FILE.source})$`);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ms = (s) => (s ? Date.parse(s) : NaN);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The entries of a FILES field ("a.js:12, docs/b.md" or "-"): the ones that name one file, without quotes or marks. */
function fileList(s) {
  return oneLine(s)
    .split(/[\s,;]+/)
    .map((x) => x.replace(/^[`'"([]+|[`'")\].]+$/g, ''))
    .filter((x) => ONE_FILE.test(x));
}

/**
 * Review round 2: the answer's echo cut before it is measured. The PLANREVIEW and TRIAGE words at the start (the
 * record command already carries them), the task's title and the prompt's intro quoted back. What is left is the
 * helper's own point.
 */
function stripEcho(text, o = null) {
  let t = oneLine(text);
  t = t.replace(/^(?:[`*]*(?:TRIAGE\s+(?:ready|done|stale|adjust)|PLANREVIEW\s+(?:ok|notes|ask))\b[`*]*[\s:.,;-]*)+/i, '');
  const title = oneLine(o?.title);
  if (title.length >= 12) t = t.split(title).join(' ');
  t = t.replace(/You are the `?triage`? helper for (?:task|track) \S+[^.]*\.\s*/gi, ' ');
  return t.replace(/\s+/g, ' ').replace(/^[\s:;,.-]+/, '').trim();
}

/**
 * Which files the answer names (review round 2): the structured field first, then the regex as the fallback.
 * `files` (--plan-files) and a `FILES: ...` tail in the note are the structured field; with one of them, only its
 * entries count (`FILES: -` = none). Without either, the NAMES_FILE regex on the note (after stripEcho) decides.
 * @returns {{ text: string, files: string[]|null, names: boolean }} text: the note without the FILES tail and the echo;
 *   files: the structured entries (null = no structured field); names: does the answer name a file
 */
function fileRefs(note, { files = null, task = null } = {}) {
  const raw = oneLine(note);
  // Case-sensitive on purpose: prose such as "two files: a.js and b.js" is no structured field.
  const m = raw.match(/(?:^|\s)`?FILES:`?\s*(.*)$/);
  const text = stripEcho(m ? raw.slice(0, m.index) : raw, task);
  const given = Array.isArray(files) ? files.join(', ') : files;
  const structured = m != null || (given != null && oneLine(given) !== '');
  if (!structured) return { text, files: null, names: NAMES_FILE.test(text) };
  const list = [...new Set([...fileList(given), ...(m ? fileList(m[1]) : [])])];
  return { text, files: list, names: list.length > 0 };
}

/**
 * The setup: planReview in queue.config.json over DEFAULTS. A broken value reads as its default.
 * @returns {{ mode: 'off'|'advisory'|'block', classes: string[], on: boolean }}
 */
function setupOf(config) {
  const own = isObject(config?.planReview) ? config.planReview : {};
  const mode = MODES.includes(own.mode) ? own.mode : DEFAULTS.mode;
  const classes = Array.isArray(own.classes) && own.classes.every((c) => typeof c === 'string') ? [...own.classes] : [...DEFAULTS.classes];
  return { mode, classes, on: mode !== 'off' };
}

/** Why a task is risky, as reason parts ("class D+", "zone D-0001 Sign-in (files: src/a.ts)"); [] = not risky. */
function riskReasons(o, setup, zones = []) {
  const out = [];
  if (setup.classes.includes(String(o?.class))) out.push(`class ${o.class}`);
  const Z = require('./catalogZones.js');
  for (const z of Array.isArray(zones) ? zones : []) out.push(`zone ${Z.hitWords(z)}`);
  return out;
}

/** Is the latest plan review an ask that went back for clarification (it named no file)? */
function needsClarification(o) {
  const r = o?.plan_review;
  return isObject(r) && r.clarify === true;
}

/**
 * When the latest plan review counts from (ms): the review, or the owner's keep after it. NaN without one, and NaN for
 * an ask that went back for clarification (TOKEN-18): it is no review yet.
 */
function reviewTime(o) {
  const r = o?.plan_review;
  if (!isObject(r) || r.clarify === true) return NaN;
  return Math.max(...[ms(r.at), ms(r.kept_at)].filter(Number.isFinite), -Infinity);
}

/** The ownership fields a grant changes (as lib/queueTriage.js FILE_FIELDS); owner_db is one, but never a plain grant. */
const GRANT_FIELDS = Object.freeze(['owned_files', 'shared_patch']);
const FILE_FIELDS = new Set([...GRANT_FIELDS, 'owner_db']);

/**
 * PLANREVIEW-GRANT-1 (17.12): do the edits since the review only grant files that add no risk, so the review holds?
 * FILL-MSG-1B kept the triage verdict over a grant (`edit --files/--add-files`); the plan review still counted it, so a
 * grant after the review made fill ask again. Kept only when all of these hold (fail safe: any doubt asks again):
 *   - no content edit since the review (lastEdit with files false is not newer than the review);
 *   - the changelog holds every ownership change since the review, with its `before` (the files the review saw), and
 *     none of them changes owner_db (a database grant is the data model, point 1 of the checklist);
 *   - no newly granted file (owned_files or shared_patch, not in the review's set) is protected (lib/mergeGuard.js
 *     isProtected) or is the file a zone hit names (a zone the review had not seen through that file). A file the review
 *     named itself (plan_review.files, PLANREV-FILES-1) is in its set, so adding what it asked for keeps it.
 * Reads (`reads`) are no ownership field, so a reads grant never voided the review.
 */
function grantKeepsReview(o, queue, reviewed, { missionMtimeMs = null, zones = [], protectedPaths = undefined } = {}) {
  const T = require('./queueTriage.js');
  const content = T.lastEdit(o, queue, { missionMtimeMs, files: false });
  if (!Number.isFinite(content) || content > reviewed) return false;
  const seen = {};
  let grants = 0;
  for (const e of Array.isArray(queue?.changelog) ? queue.changelog : []) {
    if (e?.undone || !(ms(e?.at) > reviewed)) continue;
    for (const c of e?.changes ?? []) {
      if (c?.id !== o?.id || !FILE_FIELDS.has(c.field)) continue;
      if (c.field === 'owner_db') return false;
      grants += 1;
      if (c.before != null && !Array.isArray(c.before)) return false;
      // The earliest change of a field after the review carries what the review saw.
      if (!Object.hasOwn(seen, c.field) || ms(e.at) < seen[c.field].at) seen[c.field] = { at: ms(e.at), files: c.before ?? [] };
    }
  }
  // An ownership edit the changelog no longer holds (or holds without a time): the review's set is unknown.
  if (!grants) return false;
  const X = require('./catalogExcerpt.js');
  const norm = (p) => String(X.normPath(p) ?? '').toLowerCase();
  const before = new Set();
  const now = [];
  for (const f of GRANT_FIELDS) {
    const cur = Array.isArray(o?.[f]) ? o[f] : [];
    for (const p of Object.hasOwn(seen, f) ? seen[f].files : cur) if (typeof p === 'string') before.add(norm(p));
    for (const p of cur) if (typeof p === 'string') now.push(p);
  }
  // PLANREV-FILES-1: a file the review itself named (`path`, `path:12` or `path:12-20`) is one it has seen.
  const named = o?.plan_review?.files;
  for (const p of Array.isArray(named) ? named : []) if (typeof p === 'string') before.add(norm(p.replace(/:\d+(?:-\d+)?$/, '')));
  const added = now.filter((p) => norm(p) && !before.has(norm(p)));
  if (!added.length) return true;
  const MG = require('./mergeGuard.js');
  if (added.some((p) => MG.isProtected(p, protectedPaths))) return false;
  const addedSet = new Set(added.map(norm));
  return !(Array.isArray(zones) ? zones : []).some((z) => z?.why === 'files' && addedSet.has(norm(z.detail)));
}

/**
 * THE rule: does this task need a plan review before it starts? A waiting, risky task that is no fix task or
 * continuation, with no review newer than its last edit (lib/queueTriage.js lastEdit).
 * @param {object} o the task
 * @param {object} queue
 * PLANREVIEW-GRANT-1: an edit after the review that only grants files keeps the review (grantKeepsReview).
 * @param {{ setup: object, zones?: object[], missionMtimeMs?: number|null, protectedPaths?: string[] }} c setup =
 *   setupOf(config); zones = the accepted zones the task meets (lib/catalogZones.js zonesFor); protectedPaths = the
 *   project's resolved list (lib/mergeGuard.js resolveProtectedPaths; default STANDARD, the floor always counts)
 * @returns {{ need: boolean, reason: string|null }}
 */
function needsPlanReview(o, queue, { setup, zones = [], missionMtimeMs = null, protectedPaths = undefined } = {}) {
  const no = { need: false, reason: null };
  if (!setup?.on || o?.status !== 'waiting') return no;
  const T = require('./queueTriage.js');
  if (T.continuation(o)) return no;
  const why = riskReasons(o, setup, zones);
  if (!why.length) return no;
  const reviewed = reviewTime(o);
  if (Number.isFinite(reviewed)) {
    const edited = T.lastEdit(o, queue, { missionMtimeMs });
    if (!(Number.isFinite(edited) && edited > reviewed)) return no;
    // PLANREVIEW-GRANT-1: a pure file grant after the review keeps it, unless a granted file adds a risk.
    if (grantKeepsReview(o, queue, reviewed, { missionMtimeMs, zones, protectedPaths })) return no;
  }
  const again = needsClarification(o) ? ' (the last ask named no file: clarify)' : '';
  return { need: true, reason: `plan review: ${why.join(', ')}${again}` };
}

/**
 * The clarification part of the next triage prompt (TOKEN-18): the ask that named no file, quoted, and what to answer
 * now. [] when the last review is no clarification.
 */
function clarifyLines(o) {
  if (!needsClarification(o)) return [];
  const note = String(o.plan_review.note ?? '').slice(0, 600);
  const round = Number(o.plan_review.clarify_n) || 1;
  return [
    '',
    `### Clarify the last ask (round ${round} of ${CLARIFY_MAX})`,
    '',
    'The last plan review answered `PLANREVIEW ask` but named no file, so it did not count and the task did not start.',
    `Its note: "${note}"`,
    'Answer the point again with the `file:line` (or the path) it is about, in the `FILES:` line. If you cannot point at',
    'a file, answer `PLANREVIEW notes` with what you can show, or `PLANREVIEW ok`.',
    round >= CLARIFY_MAX
      ? 'This is the last round: another ask without a file goes to the owner as a question, and the task waits on it.'
      : 'Another ask without a file comes back once more, then it goes to the owner as a question.',
  ];
}

/** The plan review part of the triage prompt: the fixed checklist and the answer line. zones: the zone hits. */
function promptLines({ zones = [] } = {}) {
  const Z = require('./catalogZones.js');
  const zoneList = Array.isArray(zones) ? zones : [];
  return [
    '## Plan review (one pass, fixed checklist)',
    '',
    'This task is risky, so check the PLAN against the code before it starts. One pass, at most about 20 turns. Only',
    'these five points, and only what you can show with `file:line`; a point you cannot point at is no note.',
    '',
    '1. Data model and migrations: does the mission change a table, column, schema or stored format, and does the task own',
    '   the migration or schema files that change needs?',
    '2. Public interfaces and file formats: an exported function, an API, a CLI flag or a file other code or users read.',
    '3. Irreversible steps: deleting data, renaming something others depend on, a one-way format change.',
    '4. File boundaries: a file the change needs that is missing from the owned files.',
    '5. Assumptions in the mission that the code contradicts.',
    ...(zoneList.length
      ? [
          '',
          `The task is in a sensitive zone: ${zoneList.map((z) => `${Z.hitWords(z)}${z.reason ? `: ${z.reason}` : ''}`).join('; ')}.`,
          'Also answer briefly: what will be built on this choice, can it be reversed (behind an interface, a flag, a',
          'versioned contract, expand and contract), and what is the cheapest experiment that shows it.',
        ]
      : []),
    '',
    'Second line exactly one of:',
    '',
    '- `PLANREVIEW ok`: nothing on the five points.',
    '- `PLANREVIEW notes`: then the notes, each with `file:line`. They go into the mission for the track.',
    '- `PLANREVIEW ask`: a point the owner should decide before the start (a data model or boundary choice). Then why,',
    '  with `file:line`. An ask that names no file does not count: it comes back to you for clarification.',
    '',
    'Last line of the PLANREVIEW part, exactly: `FILES: <path or path:line>, ...` with the files the notes or the ask are',
    'about (`FILES: -` when none). That line decides whether the answer names a file.',
  ];
}

/** The record line for the orchestrator: the flags of `ravenseat triage` for the plan review. */
function recordHint(cli, id) {
  return `\`${cli} triage ${id} --verdict <...> --plan <ok|notes|ask> --plan-note "<its notes>" --plan-files "<its FILES line>"\``;
}

/**
 * PLANREVIEW-GRANT-1: do the steps ask only for the plan review (every one has `plan` and no `triage`, as
 * lib/queueTriage.js triageCandidates marks them with a plan setup)? Then fill names the step plan review, not triage.
 */
function planOnly(steps) {
  const list = Array.isArray(steps) ? steps : [];
  return list.length > 0 && list.every((s) => s?.plan === true && s?.triage === false);
}

/**
 * PLANREVIEW-GRANT-1: fill's lines for steps that ask only for the plan review (cli/triage.mjs writeTriageSteps uses
 * them when planOnly): the head names the plan review, the task lines as given, and the record line without --verdict
 * (cli/triage.mjs records --plan alone).
 * @param {number} count the steps
 * @param {string[]} lines the task lines ("  <id>: <reason>. Prompt <file>")
 * @param {{ cli: string, helper: string }} c the CLI name and the helper's agent reference
 */
function planOnlyLines(count, lines, { cli, helper }) {
  return [
    `PLAN REVIEW ${count} task(s) first (they do not start until they have a plan review; read-only helper ${helper}, small budget):`,
    ...(Array.isArray(lines) ? lines : []),
    `  When each answers: ${cli} triage <id> --plan <${RESULTS.join('|')}> --plan-note "<its notes>" --plan-files "<its FILES line>" ` +
      '(the PLANREVIEW line; no --verdict: only the plan review is asked).',
  ];
}

/** The owner question id for an ask in block mode: planreview-<id>, then planreview-<id>-2 ... */
function questionIdFor(queue, id) {
  const taken = (q) => Object.hasOwn(queue?.question ?? {}, q) || (queue?.resolved ?? []).includes(q);
  const base = `planreview-${id}`.slice(0, 37);
  if (!taken(base)) return base;
  for (let n = 2; n < 100; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
  return null;
}

/** The choices of the owner question (the first is the recommendation); the triage's ownerChoice answers them. */
const CHOICES = Object.freeze(['Keep and start anyway', 'Rewrite']);

/**
 * Records a plan review (`ravenseat triage <id> --plan ok|notes|ask --plan-note "..." [--plan-files "..."]`). Mutates
 * the queue (the caller writes it under the lock). `files`: the structured file field (--plan-files; fileRefs).
 * @returns {{ error: string|null, question?: string|null, dropped?: boolean, clarify?: boolean, vague?: boolean, task?: object }}
 *   clarify: an ask that names no file went back for clarification (TOKEN-18); the task does not start on it.
 *   vague: the same after CLARIFY_MAX rounds: an owner question instead (question); the task waits on it.
 */
function recordPlanReview(queue, id, { result, note = null, files = null, setup, by = null, now = new Date().toISOString() } = {}) {
  const L = require('./queueLogic.js');
  const o = (queue?.tasks ?? []).find((x) => x.id === id);
  if (!o) return { error: `unknown task ${id}` };
  if (!RESULTS.includes(result)) return { error: `--plan must be ${RESULTS.join(', ')}` };
  if (o.status !== 'waiting') return { error: `${id} has status ${o.status}; a plan review is for a waiting task` };
  // Review round 2: measured after the echo is cut, and the file reference read from the structured field first.
  const ref = fileRefs(note, { files, task: o });
  if (result !== 'ok' && !ref.text) return { error: `--plan ${result} needs --plan-note "..." (each point with file:line)` };
  if (ref.text.length > NOTE_MAX) return { error: `the plan note is longer than ${NOTE_MAX.toLocaleString('en-US')} characters; keep it short` };
  const text = require('./pluginActions.js').signedText(by, ref.text);
  const day = String(now).slice(0, 10);
  const byPart = by ? { by: String(by) } : {};
  const filesPart = ref.files?.length ? ` (files: ${ref.files.join(', ')})` : '';
  // The review is in: the ask marker goes, as recordTriage clears it (audit 11.12).
  delete o.triage_asked;
  // TOKEN-18: an ask that names no file goes back for clarification, never to ok. The note is kept (plan_review.note
  // and a remark) and the review does not count (reviewTime), so the task waits on a new answer.
  if (result === 'ask' && !ref.names) {
    const rounds = needsClarification(o) ? Number(o.plan_review.clarify_n) || 1 : 0;
    // Review round 2 (M1): at most CLARIFY_MAX rounds, so a vague ask cannot start a new triage agent on every fill.
    // The next one goes to the owner as one question (in every mode); the ask is in the mission, so it is not lost.
    if (rounds >= CLARIFY_MAX) {
      const q = openQuestion(queue, o, text, now, { vague: rounds });
      if (q.error) return { error: q.error };
      const f = L.addToBonus(
        o,
        `PLAN REVIEW ask (${day}): ${text} (it named no file after ${rounds} clarification round(s); the owner decides in ${q.question}. A read-only review before the start: check the point against the code)`,
        now,
      );
      if (f) return { error: f };
      o.plan_review = { result: 'ask', at: now, note: text, vague: true, clarify_n: rounds, question: q.question, ...byPart };
      o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} plan review: ask names no file again, to the owner (${q.question}): ${text.slice(0, 200)}`];
      return { error: null, question: q.question, dropped: false, clarify: false, vague: true, task: o };
    }
    o.plan_review = { result: 'ask', at: now, clarify: true, clarify_n: rounds + 1, note: text, ...byPart };
    o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} plan review: ask names no file, sent back for clarification: ${text.slice(0, 200)}`];
    return { error: null, question: null, dropped: false, clarify: true, task: o };
  }
  // A file named (RETRIAGE-1: file:line or a path) or no note: a vague note is dropped, the review counts as ok.
  if (result !== 'ok' && !ref.names) {
    o.plan_review = { result: 'ok', at: now, dropped: result, ...byPart };
    o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} plan review: ${result} dropped: the note names no file`];
    return { error: null, question: null, dropped: true, task: o };
  }
  let question = null;
  if (result === 'ask' && setup?.mode === 'block') {
    const q = openQuestion(queue, o, text, now);
    if (q.error) return { error: q.error };
    question = q.question;
  }
  if (result !== 'ok') {
    const f = L.addToBonus(o, `PLAN REVIEW ${result} (${day}): ${text}${filesPart} (a read-only review before the start: check each point against the code)`, now);
    if (f) return { error: f };
  }
  o.plan_review = { result, at: now, ...(text ? { note: text } : {}), ...(ref.files?.length ? { files: ref.files } : {}), ...byPart, ...(question ? { question } : {}) };
  o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} plan review: ${result}${text ? `: ${text.slice(0, 200)}` : ''}`];
  return { error: null, question, dropped: false, task: o };
}

/**
 * The owner question for an ask: in block mode, or (TOKEN-18 review round 2) an ask that still named no file after
 * CLARIFY_MAX clarification rounds (`vague` = those rounds), in every mode. Registered with its card; the task waits on
 * it (waiting_on and an owner-question block). The triage's ownerChoice answers it (keep and start, or rewrite).
 * @returns {{ error: string|null, question?: string }}
 */
function openQuestion(queue, o, text, now, { vague = 0 } = {}) {
  const L = require('./queueLogic.js');
  const id = o.id;
  const question = questionIdFor(queue, id);
  if (!question) return { error: `no free question id for ${id}` };
  const point = text.slice(0, 1200);
  const s = L.setQuestion(
    queue,
    {
      [question]: {
        type: 'question',
        text:
          `The plan review of ${id} ("${String(o.title ?? id).slice(0, 120)}") asks before the start` +
          `${vague ? `, but named no file after ${vague} clarification round(s)` : ''}: ${point}` +
          `${/[.!?]$/.test(point) ? '' : '.'} Start it as planned (with the note in the mission), or rewrite the mission?`,
        recommendation: CHOICES[0],
        source: 'plan review (triage helper)',
        choices: [...CHOICES],
        // The card (audit gap 3): the board's "Why" block and the two consequence lines.
        category: 'technical',
        context: vague
          ? `A read-only plan review of ${id} answered ask ${vague + 1} times without naming a file, so the point comes ` +
            `to you instead of another triage run. ${id} waits on this answer; the note is already in its mission.`
          : `A read-only plan review of ${id} before the start (planReview.mode block) found a point it wants you to ` +
            `see first. ${id} waits on this answer; the note is already in its mission.`,
        if_yes: `${id} starts as planned, with the review note in its mission for the agent to check against the code.`,
        if_no: `${id} is parked until its mission is rewritten (ravenseat edit, then ravenseat continue ${id}).`,
      },
    },
    now,
  );
  if (s.error.length) return { error: s.error.join('; ') };
  o.waiting_on = [...new Set([...(o.waiting_on ?? []), question])];
  const ob = L.openBlock(o, 'owner-question', { now: Date.parse(now), note: `plan review ask (${question})` });
  // registered: closeAnsweredBlocks closes the block when this question is answered, also in free text (audit 11.12).
  if (ob?.block) ob.block.registered = [...new Set([...(ob.block.registered ?? []), question])];
  return { error: null, question };
}

/** The plan review in a few words for the board and `info` ("notes (2026-11-21)", "ask, waiting on planreview-X"). */
function summary(o) {
  const r = o?.plan_review;
  if (!isObject(r) || !RESULTS.includes(r.result)) return null;
  const day = typeof r.at === 'string' ? r.at.slice(0, 10) : '?';
  const extra = r.clarify
    ? ', sent back for clarification (it names no file)'
    : r.vague
      ? `, no file after ${r.clarify_n ?? CLARIFY_MAX} clarification round(s): owner question ${r.question ?? '?'}`
      : r.dropped
      ? `, a ${r.dropped} note dropped (it names no file)`
      : r.question
        ? `, owner question ${r.question}`
        : '';
  return `${r.result} (${day}${extra})${r.note ? `: ${r.note}` : ''}`;
}

module.exports = {
  MODES,
  RESULTS,
  DEFAULTS,
  CHOICES,
  CLARIFY_MAX,
  FILE_LINE,
  fileRefs,
  stripEcho,
  setupOf,
  riskReasons,
  needsPlanReview,
  grantKeepsReview,
  planOnly,
  planOnlyLines,
  needsClarification,
  clarifyLines,
  promptLines,
  recordHint,
  questionIdFor,
  recordPlanReview,
  summary,
};
