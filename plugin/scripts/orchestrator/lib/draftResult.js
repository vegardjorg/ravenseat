// =============================================================
// draftResult.js: the skeleton of a track's track-result.md, built from what git and Ravenseat's own gate runs already
// hold (`ravenseat draft-result <id>`, cli/draftResult.mjs). DRAFT-RESULT-1.
//
// Why: a track spent output tokens (about five times the price of input) retyping its branch, commit count, commit list,
// changed files and gate results into the report, and a typo in the RESULT line's fixed format cost a receive turn.
// Those facts are already in git and in the time log's gate rows, so this fills them in and leaves the parts only the
// track knows (status, summary, owner questions, assumptions, how each acceptance criterion is met) as TODO.
//
// What counts as proven:
//   - branch, commits, the commit list, the changed files: git, `<base>..<branch>`.
//   - gates: a `gate` row in the time log (lib/timeLogRows.js) for this track (or its branch), on EXACTLY the branch tip,
//     with a clean tree (`clean: true`), and not an orchestrator evidence run (`evidence: true`: that is receive's own
//     run, which never stands behind the track's claim). The newest such row of the kind the class needs decides:
//     Every class the precheck (TARGETED; DRAFT-RESULT-FIX-1: D and D+ too, as the mission template says, since the
//     full gate runs at merge, not in a track). A red or timed-out run is RED.
//     None: TODO, never a guess. The time log is measurement (any agent can append to it), so this is a draft aid,
//     never evidence: `ravenseat receive` still runs the quick gate on the tip itself.
//   - test counts: the last vitest or jest summary in a log Ravenseat's run wrote (the precheck's --log file runs the
//     related tests), with the file named next to the numbers.
//   - migr: first-last of the numbered files the branch ADDS under the configured migrations folder, `-` otherwise.
// status is ALWAYS `TODO` (acceptance criterion 2: it never writes status=DONE): a draft is not a delivery, and
// lib/logic/resume.js deliverySignal ignores a report whose status is not DONE or PARTIAL, so the draft never looks
// delivered. probe, ownerQuestions and edge are TODO too: only the track knows them.
// buildReport (DRAFT-WRITE-1, `--judgement <file>`) merges the same facts with the track's judgement JSON into the
// final report in one call; its rules are at parseJudgement below.
//
// Pure functions only; cli/draftResult.mjs does the git calls and the file I/O.
// Used by: cli/draftResult.mjs. Tested in: lib/__tests__/draftResult.test.ts.
// =============================================================
'use strict';

const RC = require('./receiveClaims.js');

const TODO = 'TODO';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** The `gate` rows of a time log text (JSON lines); broken lines and other events are skipped. */
function gateRuns(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.includes('"gate"')) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue; // error-ignored: a half-written or foreign line is not a gate run
    }
    if (r && r.event === 'gate' && typeof r.kind === 'string') out.push(r);
  }
  return out;
}

/**
 * The newest gate run of `kind` for the track (or, when the row has no track, the branch) on exactly `sha` with a clean
 * tree, leaving out the orchestrator's evidence runs. null when there is none.
 */
function gateFor(rows, { track, branch, sha, kind }) {
  if (!sha) return null;
  let best = null;
  for (const r of rows ?? []) {
    if (r.kind !== kind || r.sha !== sha || r.clean !== true || r.evidence === true) continue;
    const mine = r.track ? r.track === track : !!branch && r.branch === branch;
    if (!mine) continue;
    if (!best || String(r.time ?? '') >= String(best.time ?? '')) best = r;
  }
  return best;
}

/**
 * The kind of gate run the class needs from the track: the precheck for every class (DRAFT-RESULT-FIX-1). The mission
 * template asks D and D+ for the precheck plus targeted tests too; the full gate runs at merge and before push, never
 * in a track, so asking a D track for it only produced a warning and a repeat round.
 */
function neededKind(_cls) {
  return 'precheck';
}

/**
 * The queue id for the id a track passed (DRAFT-RESULT-FIX-1): a fix round's folder and mission name the track
 * `<id>-r<N>`, but the queue task is `<id>`. { id, note } with the task's id, or { id: null } when neither is a task.
 * @param {string} given the id from the command line
 * @param {(id: string) => boolean} isTask whether the queue has a task with that id
 */
function resolveTaskId(given, isTask) {
  const g = String(given ?? '').trim();
  if (!g) return { id: null, note: null };
  if (isTask(g)) return { id: g, note: null };
  const m = /^(.+)-r(\d+)$/.exec(g);
  if (m && isTask(m[1])) return { id: m[1], note: `Task ${m[1]}: the -r<N> ending names a fix round's folder, not the queue task.` };
  return { id: null, note: null };
}

/** A judgement file that parses (shown in the advice, so a track copies a valid shape). */
const JUDGEMENT_EXAMPLE =
  '{"status":"DONE","summary":"What changed and why.","ownerQuestions":[],"assumptions":[],"deviations":[],' +
  '"evidence":["test=tests/x.test.ts"],"wire":[],"gate":[],"door":"two-way","blast":"local","probe":"-","edge":"-",' +
  '"acceptance":["MET: tests/x.test.ts"],"bonus":[],"notRun":[]}';

/**
 * The CLI's advice texts (cli/draftResult.mjs), here so a unit test can read them: each names an allowed next step,
 * never --force (the push guard denies it to queue agents) and never a -r<N> id.
 */
const ADVICE = {
  usage: (cli) => `Use: ${cli} draft-result <id> [--scratchpad <root>] [--judgement <json file>] [--out <file>] [--log <file>] [--print]`,
  noTask: (given) => `No task ${String(given)} in the queue. Pass the queue id from the track block's heading (the id your branch queue/<id> names).`,
  badJudgement: (errors) => `${errors.join('; ')}. Nothing written. A valid judgement file: ${JUDGEMENT_EXAMPLE}`,
  draftExists: (file, id) =>
    `${file} exists; kept as it is. Next: write judgement.json and run draft-result ${id} --judgement <json file> (it builds the final report), or add --print to see a fresh draft only.`,
  handKept: (kept) => `The earlier hand-written report was kept as ${kept}.`,
};

/** The RESULT line's gates value and the run behind it: { value: TARGETED|OK|RED|TODO, kind, run|null }. */
function gatesValue({ cls, runs, track, branch, sha }) {
  const kind = neededKind(cls);
  const run = gateFor(runs, { track, branch, sha, kind });
  if (!run) return { value: TODO, kind, run: null };
  const green = run.ok === true && run.exit === 0 && !run.timed_out;
  return { value: green ? (kind === 'full' ? 'OK' : 'TARGETED') : 'RED', kind, run };
}

/** Counts in one summary line's rest ("2 failed | 40 passed (43)" or "1 failed, 9 passed, 10 total"). */
function countsOf(rest) {
  const c = { passed: 0, failed: 0, skipped: 0, total: 0 };
  for (const m of rest.matchAll(/(\d+)\s+(passed|failed|skipped|todo|pending)\b/gi)) {
    const word = m[2].toLowerCase();
    const key = word === 'todo' || word === 'pending' ? 'skipped' : word;
    c[key] += Number(m[1]);
  }
  const total = /\((\d+)\)\s*$/.exec(rest) ?? /(\d+)\s+total\b/i.exec(rest);
  c.total = total ? Number(total[1]) : c.passed + c.failed + c.skipped;
  return c;
}

/**
 * The last vitest or jest summary in a log: { files, tests } (each { passed, failed, skipped, total }, files null when
 * that line is missing), or null when there is no "Tests" summary line.
 */
function testCounts(text) {
  if (typeof text !== 'string' || !text) return null;
  let files = null;
  let tests = null;
  for (const raw of text.replace(ANSI, '').split(/\r?\n/)) {
    const f = /^\s*Test (?:Files|Suites):?\s+(.*\d.*)$/.exec(raw);
    if (f) {
      files = countsOf(f[1].trim());
      continue;
    }
    const t = /^\s*Tests:?\s+(.*\d.*)$/.exec(raw);
    if (t) tests = countsOf(t[1].trim());
  }
  return tests ? { files, tests } : null;
}

/** first-last of the numbered migration files the branch adds under `folder` (`0011-0012`), or `-`. */
function migrRange(changed, folder) {
  if (!folder) return '-';
  const dir = String(folder).replace(/\\/g, '/').replace(/\/+$/, '');
  const numbers = [];
  for (const c of changed ?? []) {
    if (!/^A/.test(c.status ?? '')) continue;
    const p = String(c.path ?? '').replace(/\\/g, '/');
    if (!p.startsWith(`${dir}/`)) continue;
    const m = /^(\d+)/.exec(p.slice(dir.length + 1));
    if (m) numbers.push(m[1]);
  }
  if (!numbers.length) return '-';
  numbers.sort((x, y) => Number(x) - Number(y) || x.localeCompare(y));
  return numbers.length === 1 ? numbers[0] : `${numbers[0]}-${numbers[numbers.length - 1]}`;
}

/** A value for the RESULT line: no spaces, nothing that could read as another key. */
function word(v) {
  const s = String(v ?? '').replace(/[^A-Za-z0-9._/+-]/g, '_');
  return s || TODO;
}

/**
 * The RESULT line's head= (GATE-AUTO-RECV): the first 12 characters of the branch tip the report was built on, or `-`
 * when it is not a commit sha. lib/autonomy.js receives a DONE delivery by itself only when it still equals the branch.
 */
function headWord(tip) {
  const s = String(tip ?? '').trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(s) || /^[0-9a-f]{64}$/.test(s) ? s.slice(0, 12) : '-';
}

/** Text from git (subjects, paths): a `status=DONE` inside it must not read as a delivered status. */
function defuse(v) {
  return String(v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/status\s*=\s*/gi, 'status: ');
}

const counts = (c) => `${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped (${c.total} total)`;

/** One gate run as a line (no leading claim word: the line starts with "- "). */
function gateLine(run) {
  const state = run.timed_out || run.exit === 3 ? 'TIMEOUT' : run.ok ? 'GREEN' : 'RED';
  const where = `${String(run.sha ?? '').slice(0, 12)}${run.clean ? ' (clean)' : ''}`;
  const list = (run.gates ?? []).map(defuse).join(', ') || 'no checks';
  const failed = (run.failed ?? []).length ? `; red: ${run.failed.map(defuse).join(', ')}` : '';
  return `- ${run.kind} ${state} on ${where}, attempt ${run.attempt ?? 1}, ${run.duration_s ?? 0} s: ${list}${failed} (${run.time ?? 'time unknown'})`;
}

/** One bonus line of the task in the report: its number in the track block and the start of its text. */
const bonusLine = (b) => `${b.n}. ${defuse(b.text).replace(/\s+/g, ' ').slice(0, 200)}`;
const ANSWER_FORM = 'MET|PARTIAL|MISSING, and how or why (file:line or test)';

/**
 * The track-result.md skeleton. The first line is the RESULT line with status=TODO; the facts follow, and every part
 * only the track knows is marked TODO.
 * @param {{ id: string, branch: string, base: string, tip?: string|null, commits: {sha: string, subject: string}[],
 *   changed: {status: string, path: string}[], gate: { value: string, kind?: string, run: object|null },
 *   tests: null | { source: string, counts: object|null }, migr?: string, acceptance?: string[]|null, cls?: string,
 *   bonus?: object[] }} d  bonus: the bonus lines to answer (lib/receiveClaims.js bonusAsks)
 */
function buildDraft(d) {
  const commits = Array.isArray(d.commits) ? d.commits : [];
  const changed = Array.isArray(d.changed) ? d.changed : [];
  const gate = d.gate ?? { value: TODO, run: null };
  const id = word(d.id);
  const result =
    `RESULT status=${TODO} branch=${word(d.branch)} head=${headWord(d.tip)} commits=${commits.length} migr=${word(d.migr ?? '-')} ` +
    `gates=${word(gate.value)} probe=${TODO} ownerQuestions=${TODO} edge=${TODO}`;
  const out = [result, ''];
  out.push(`# ${id}: track result (draft from git and the gate runs; fill every TODO, then set the RESULT line's status to DONE or PARTIAL yourself)`, '');
  out.push(`Branch ${word(d.branch)} against ${word(d.base)}, tip ${d.tip ? String(d.tip).slice(0, 12) : 'unknown'}.`, '');
  out.push('## Summary', '', `${TODO}: what changed and why, in a few lines.`, '');

  out.push('## Gates', '');
  if (gate.run) out.push(gateLine(gate.run));
  else out.push(`- No gate run on the tip with a clean tree in the time log (${gate.kind ?? 'precheck'}): run it, then draft again.`);
  out.push('');

  out.push('## Tests', '');
  if (d.tests?.counts) {
    const c = d.tests.counts;
    const files = c.files ? `; files: ${c.files.passed} passed, ${c.files.failed} failed (${c.files.total} total)` : '';
    out.push(`Tests: ${counts(c.tests)}${files}. From ${defuse(d.tests.source)}`);
  } else out.push(`No test summary found${d.tests?.source ? ` in ${defuse(d.tests.source)}` : ''}. ${TODO}: the targeted test files and their result.`);
  out.push('');

  out.push(`## Commits (${commits.length})`, '');
  if (commits.length) for (const c of commits) out.push(`- ${String(c.sha ?? '').slice(0, 12)} ${defuse(c.subject)}`);
  else out.push('- none');
  out.push('');

  out.push(`## Changed files (${changed.length})`, '');
  if (changed.length) for (const c of changed) out.push(`- ${defuse(c.status)} ${defuse(c.path)}`);
  else out.push('- none');
  out.push('');

  out.push('## Acceptance criteria', '');
  const acc = Array.isArray(d.acceptance) ? d.acceptance : [];
  if (acc.length) acc.forEach((a, i) => out.push(`${i + 1}. ${defuse(a)}: ${TODO} MET|NOT MET|UNCLEAR, and how (file:line or test)`));
  else out.push('None set on the task.');
  out.push('');
  const bonus = Array.isArray(d.bonus) ? d.bonus : [];
  if (bonus.length) out.push('## Bonus lines', '', ...bonus.map((b) => `${bonusLine(b)}: ${TODO} ${ANSWER_FORM}`), '');

  out.push('## Owner questions', '', `${TODO}: the question ids, or none.`, '');
  out.push('## Assumptions', '', `${TODO}: one line each (what, why, how to change it), or none.`, '');
  out.push('## Wiring', '', `${TODO}: one WIRE line per hotspot change (at the start of the line), or none.`, '');
  out.push(`Door: ${TODO} one-way|two-way`, `Blast radius: ${TODO} local|module|users|data`, '');
  return out.join('\n');
}

// ---- the judgement file (DRAFT-WRITE-1) ------------------------------------------------------------------------
//
// `ravenseat draft-result <id> --judgement <json file>`: the track Writes one small JSON with what only it knows, and
// the command builds the whole track-result.md in one step (no Read and Edit round trip on the draft). The facts above
// stay facts: the judgement never sets branch, commits, migr or gates. Rules:
//   - status: DONE or PARTIAL as the track says; anything else stays TODO. DONE with a RED gate run on the tip becomes
//     PARTIAL (a red run is never delivered as done). A missing gate run stays gates=TODO, never a pass.
//   - ownerQuestions on the RESULT line is the number of question ids given.
//   - WIRE, GATE and EVIDENCE lines are kept only in their own form (one line each); a line in another form is left
//     out with a warning, so a free-text field can never become a claim receive reads. So is the status line itself.
//   - free text (summary, assumptions, ...) is defused: no line starts with a claim word (RESULT, GATE, WIRE, EVIDENCE,
//     FINDING), no `status=` and no heading, so the sections and the RESULT line stay as the facts built them.

/** The marker in the heading of a report built from a judgement file: the CLI may rebuild such a file without --force. */
const JUDGED_MARK = 'built by draft-result --judgement';

const JUDGEMENT_KEYS = [
  'status', 'summary', 'ownerQuestions', 'assumptions', 'deviations', 'evidence', 'wire', 'gate', 'door', 'blast',
  'probe', 'edge', 'acceptance', 'bonus', 'notRun', 'suspicious', 'append',
  // AUD-B1-1: the sections docs/mission-template.md asks for (threat model atop the report, self-review, red first).
  'threatModel', 'selfReview', 'redFirst',
];
/** The threat model's three lines (docs/mission-template.md): the key in an object value and its label. */
const THREAT_LINES = [['attacker', 'Attacker'], ['mustStop', 'Must stop'], ['documentedLimits', 'Documented limits']];

/** The threat model lines: an object {attacker, mustStop, documentedLimits} as labelled lines, else a list of lines. */
function threatLines(v) {
  if (v != null && typeof v === 'object' && !Array.isArray(v))
    return THREAT_LINES.filter(([k]) => v[k] != null && String(v[k]).trim() !== '').map(([k, label]) => `${label}: ${proseLine(v[k])}`);
  return list(v).map(proseLine).filter(Boolean);
}
const LIST_MAX = 40;
const TEXT_MAX = 4000;
const CLAIM_WORD = /^([\s>*`_-]*)(RESULT|FINDINGS?|GATE|WIRE|EVIDENCE)\b/;

/** One line of free text from the track: no claim word at the start, no `status=`, no heading, no markup that hides it. */
function proseLine(v) {
  return defuse(v)
    .replace(/^[\s#]+/, '')
    .replace(CLAIM_WORD, (_, pre, w) => `${pre}${w[0]}${w.slice(1).toLowerCase()}`)
    .trim();
}

/** Free text that may have several lines: each line defused, at most TEXT_MAX characters in all. */
function prose(v) {
  return String(v ?? '')
    .slice(0, TEXT_MAX)
    .split(/\r?\n/)
    .map((l) => (/^\s*$/.test(l) ? '' : proseLine(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A list field: a string is one entry; entries are strings, at most LIST_MAX. */
function list(v) {
  if (v == null || v === '') return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.filter((x) => x != null && String(x).trim() !== '').slice(0, LIST_MAX).map((x) => String(x));
}

/** FR-93: an owner-question entry that says "no question": 0, none, n/a, no, "-" or empty (a list marker before it too). */
const NO_QUESTION = /^[-*\s]*(0|none|n\/a|no|-)?\.?\s*$/i;

/**
 * FIXUSER-2 (FR-93): the owner question ids in the judgement's ownerQuestions, one parse for the RESULT count and the
 * section, so the two always agree. An entry that says "no question" (NO_QUESTION; also the number 0 or a list "- 0") is
 * no id and no warning: `"ownerQuestions": 0` once became ownerQuestions=1 and receive stopped with "1 missing".
 * @returns {{ ids: string[], rejected: string[] }}  rejected = entries that are not an id (the caller warns)
 */
function ownerQuestionIds(v) {
  const ids = [];
  const rejected = [];
  for (const q of list(v)) {
    const s = q.trim();
    if (NO_QUESTION.test(s)) continue;
    if (/^[A-Za-z0-9][\w.-]{0,79}$/.test(s)) {
      if (!ids.includes(s)) ids.push(s);
    } else rejected.push(q);
  }
  return { ids, rejected };
}

/** One claim line (WIRE, GATE, EVIDENCE): the line as given if it has that form, else null. */
const CLAIM_FORMS = {
  WIRE: /^WIRE\s+\S+\s*\|\s*\S.*$/,
  GATE: /^GATE\s+\S.*\s@\s*\S+.*$/,
  EVIDENCE: /^EVIDENCE\s+(screenshot|test|manual)(=\S.*)?$/,
};
/** The form of each claim line, with a JSON value for judgement.json that parses (DRAFT-RESULT-FIX-1). */
const CLAIM_HINT = {
  WIRE: 'WIRE <file> | <line> (in judgement.json: "wire": ["docs/a.md | the line to add"])',
  GATE: 'GATE <class> @ <file:line> (in judgement.json: "gate": ["unchecked-error @ lib/x.js:12 | one sentence"])',
  EVIDENCE: 'EVIDENCE screenshot|test|manual[=<ref>] (in judgement.json: "evidence": ["test=tests/x.test.ts"])',
};

/**
 * The evidence entries: strings as given, and an object such as {"test":"tests/x.test.ts"} (a shape tracks write) read
 * as one `<kind>=<ref>` entry per key, so it is not lost as "[object Object]".
 */
function evidenceEntries(v) {
  const out = [];
  const arr = v == null || v === '' ? [] : Array.isArray(v) ? v : [v];
  for (const x of arr) {
    if (x != null && typeof x === 'object' && !Array.isArray(x)) {
      for (const [k, ref] of Object.entries(x)) out.push(ref == null || ref === '' || ref === true ? k : `${k}=${ref}`);
    } else if (x != null && String(x).trim() !== '') out.push(String(x));
  }
  return out.slice(0, LIST_MAX);
}

/**
 * A claim value that is the report's status line itself (`RESULT ... status=...` or a bare `status=...`, markup before it
 * too). A status inside a claim's code (`if (o.status === "done")`) is not one, so that line is kept (PL-FINDING-207).
 */
const STATUS_LINE = /^[\s>#*`_-]*(?:RESULT\b.*\bstatus|status)[\s*`]*=/i;

function claimLine(kind, v) {
  const s = String(v ?? '').trim();
  if (/[\r\n]/.test(s)) return null;
  const line = s.startsWith(kind) ? s : `${kind} ${s}`;
  return CLAIM_FORMS[kind].test(line) && !STATUS_LINE.test(line.slice(kind.length)) ? line : null;
}

/**
 * Reads the judgement JSON text. { judgement, errors, warnings }: errors (bad JSON, not an object) stop the command;
 * warnings (an unknown key, a bad status) are printed and the report is still built.
 */
function parseJudgement(text) {
  let j;
  try {
    j = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''));
  } catch (e) {
    return { judgement: null, errors: [`the judgement file is not JSON: ${e.message}`], warnings: [] };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { judgement: null, errors: ['the judgement file must be one JSON object'], warnings: [] };
  const warnings = Object.keys(j)
    .filter((k) => !JUDGEMENT_KEYS.includes(k))
    .map((k) => `unknown key "${k}" left out (known: ${JUDGEMENT_KEYS.join(', ')})`);
  return { judgement: j, errors: [], warnings };
}

/**
 * The whole track-result.md from the facts (the same input as buildDraft) and the track's judgement.
 * @returns {{ text: string, status: string, warnings: string[], result: string }}
 */
function buildReport(d, judgement) {
  const j = judgement && typeof judgement === 'object' ? judgement : {};
  const warnings = [];
  const commits = Array.isArray(d.commits) ? d.commits : [];
  const changed = Array.isArray(d.changed) ? d.changed : [];
  const gate = d.gate ?? { value: TODO, run: null };
  const gates = word(gate.value);

  let status = String(j.status ?? '').trim().toUpperCase();
  if (status !== 'DONE' && status !== 'PARTIAL') {
    warnings.push(`status "${String(j.status ?? '')}" is not DONE or PARTIAL: the RESULT line keeps status=TODO`);
    status = TODO;
  }
  if (status === 'DONE' && gates === 'RED') {
    warnings.push('the gate run on the tip is RED: status=DONE became PARTIAL');
    status = 'PARTIAL';
  }
  if (gates === TODO) warnings.push(`no ${gate.kind ?? 'precheck'} run on the tip with a clean tree: gates=TODO (run it, then build the report again)`);

  const { ids: questions, rejected } = ownerQuestionIds(j.ownerQuestions);
  for (const q of rejected) warnings.push(`owner question id "${q.slice(0, 40)}" left out: an id is letters, digits, ".", "_" or "-"`);
  // probe and edge keep their own characters (`red→green(12/12)`); only a space or `=` could break the fixed line.
  const opt = (v, dflt) => (v == null || String(v).trim() === '' ? dflt : String(v).trim().slice(0, 80).replace(/[\s=`*]/g, '_'));
  const result =
    `RESULT status=${status} branch=${word(d.branch)} head=${headWord(d.tip)} commits=${commits.length} migr=${word(d.migr ?? '-')} ` +
    `gates=${gates} probe=${opt(j.probe, '-')} ownerQuestions=${questions.length} edge=${opt(j.edge, '-')}`;

  const out = [result, ''];
  out.push(`# ${word(d.id)}: track result (${JUDGED_MARK}: facts from git and the gate runs, judgement from the track)`, '');
  out.push(`Branch ${word(d.branch)} against ${word(d.base)}, tip ${d.tip ? String(d.tip).slice(0, 12) : 'unknown'}.`, '');
  const threat = threatLines(j.threatModel);
  if (threat.length) out.push('## Threat model', '', ...threat, '');
  const summary = prose(j.summary);
  if (!summary) warnings.push('no summary given');
  out.push('## Summary', '', summary || `${TODO}: what changed and why.`, '');

  out.push('## Gates', '');
  if (gate.run) out.push(gateLine(gate.run));
  else out.push(`- No gate run on the tip with a clean tree in the time log (${gate.kind ?? 'precheck'}): gates unknown, not a pass.`);
  for (const n of list(j.notRun)) out.push(`- Not run: ${proseLine(n)}`);
  out.push('');

  out.push('## Tests', '');
  if (d.tests?.counts) {
    const c = d.tests.counts;
    const files = c.files ? `; files: ${c.files.passed} passed, ${c.files.failed} failed (${c.files.total} total)` : '';
    out.push(`Tests: ${counts(c.tests)}${files}. From ${defuse(d.tests.source)}`);
  } else out.push(`No test summary found${d.tests?.source ? ` in ${defuse(d.tests.source)}` : ''}: test counts unknown.`);
  out.push('');

  out.push(`## Commits (${commits.length})`, '');
  if (commits.length) for (const c of commits) out.push(`- ${String(c.sha ?? '').slice(0, 12)} ${defuse(c.subject)}`);
  else out.push('- none');
  out.push('');

  out.push(`## Changed files (${changed.length})`, '');
  if (changed.length) for (const c of changed) out.push(`- ${defuse(c.status)} ${defuse(c.path)}`);
  else out.push('- none');
  const append = list(j.append);
  if (append.length) out.push('', `Append-only files touched: ${append.map(proseLine).join(', ')}`);
  out.push('');

  const acc = Array.isArray(d.acceptance) ? d.acceptance : [];
  const how = Array.isArray(j.acceptance) ? j.acceptance : [];
  if (acc.length || how.length) {
    out.push('## Acceptance criteria', '');
    acc.forEach((a, i) => {
      const h = how[i] == null || String(how[i]).trim() === '' ? null : proseLine(how[i]);
      out.push(`${i + 1}. ${defuse(a)}: ${h ?? `${TODO} MET|NOT MET|UNCLEAR, and how`}`);
    });
    for (let i = acc.length; i < how.length; i++) out.push(`${i + 1}. ${proseLine(how[i])}`);
    out.push('');
  }
  const bonus = Array.isArray(d.bonus) ? d.bonus : [];
  if (bonus.length) {
    const answers = RC.bonusAnswers(bonus, j.bonus);
    out.push('## Bonus lines', '');
    bonus.forEach((b, i) => out.push(`${bonusLine(b)}: ${proseLine(answers[i]) || `${TODO} ${ANSWER_FORM}`}`));
    out.push('');
  }
  // COVERAGE-LEDGER-1: the same gaps receive names, said here while the track can still answer them.
  warnings.push(...RC.coverageGaps({ acceptance: acc, bonus, judgement: j, changed: changed.map((c) => c.path) }));

  const section = (title, items) => {
    out.push(`## ${title}`, '');
    if (items.length) for (const x of items) out.push(`- ${proseLine(x)}`);
    else out.push('none');
    out.push('');
  };
  out.push('## Owner questions', '', questions.length ? questions.map((q) => `- ${q}`).join('\n') : 'none', '');
  section('Assumptions', list(j.assumptions));
  section('Deviations', list(j.deviations));
  const suspicious = list(j.suspicious);
  if (suspicious.length) section('Suspicious content', suspicious);
  const selfReview = list(j.selfReview);
  if (selfReview.length) section('Self-review', selfReview);
  const redFirst = list(j.redFirst);
  if (redFirst.length) section('Red first', redFirst);

  const claims = [];
  for (const [key, kind] of [['wire', 'WIRE'], ['gate', 'GATE'], ['evidence', 'EVIDENCE']]) {
    for (const v of key === 'evidence' ? evidenceEntries(j[key]) : list(j[key])) {
      const line = claimLine(kind, v);
      if (line) claims.push(line);
      else warnings.push(`${key} line left out, it is not in the form ${CLAIM_HINT[kind]}: "${String(v).slice(0, 60)}"`);
    }
  }
  out.push('## Wiring, known bugs and evidence', '', ...(claims.length ? claims : ['none']), '');

  const door = String(j.door ?? '').trim().toLowerCase();
  if (door === 'one-way' || door === 'two-way') out.push(`Door: ${door}`);
  else if (j.door != null) warnings.push(`door "${String(j.door).slice(0, 20)}" left out: one-way or two-way`);
  const blast = String(j.blast ?? '').trim().toLowerCase();
  if (/^[a-z][a-z-]{0,19}$/.test(blast)) out.push(`Blast radius: ${blast}`);
  else if (j.blast != null) warnings.push(`blast "${String(j.blast).slice(0, 20)}" left out: one word (local, module, users, data)`);
  return { text: out.join('\n').replace(/\n+$/, ''), status, warnings, result };
}

module.exports = { TODO, JUDGED_MARK, JUDGEMENT_EXAMPLE, ADVICE, CLAIM_HINT, resolveTaskId, gateRuns, gateFor, neededKind, gatesValue, testCounts, migrRange, buildDraft, parseJudgement, buildReport, ownerQuestionIds };
