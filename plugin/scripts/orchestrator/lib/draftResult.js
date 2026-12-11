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
//     K and U (and an unknown class) the precheck (TARGETED), D and D+ the full gate (OK). A red or timed-out run is RED.
//     None: TODO, never a guess. The time log is measurement (any agent can append to it), so this is a draft aid,
//     never evidence: `ravenseat receive` still runs the quick gate on the tip itself.
//   - test counts: the last vitest or jest summary in a log Ravenseat's run wrote (the precheck's --log file runs the
//     related tests), with the file named next to the numbers.
//   - migr: first-last of the numbered files the branch ADDS under the configured migrations folder, `-` otherwise.
// status is ALWAYS `TODO` (acceptance criterion 2: it never writes status=DONE): a draft is not a delivery, and
// lib/logic/resume.js deliverySignal ignores a report whose status is not DONE or PARTIAL, so the draft never looks
// delivered. probe, ownerQuestions and edge are TODO too: only the track knows them.
//
// Pure functions only; cli/draftResult.mjs does the git calls and the file I/O.
// Used by: cli/draftResult.mjs. Tested in: lib/__tests__/draftResult.test.ts.
// =============================================================
'use strict';

const TODO = 'TODO';

// eslint-disable-next-line no-control-regex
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

/** The kind of gate run the class needs from the track: the full gate for D and D+, otherwise the precheck. */
function neededKind(cls) {
  return /^D\+?$/i.test(String(cls ?? '').trim()) ? 'full' : 'precheck';
}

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

/**
 * The track-result.md skeleton. The first line is the RESULT line with status=TODO; the facts follow, and every part
 * only the track knows is marked TODO.
 * @param {{ id: string, branch: string, base: string, tip?: string|null, commits: {sha: string, subject: string}[],
 *   changed: {status: string, path: string}[], gate: { value: string, kind?: string, run: object|null },
 *   tests: null | { source: string, counts: object|null }, migr?: string, acceptance?: string[]|null, cls?: string }} d
 */
function buildDraft(d) {
  const commits = Array.isArray(d.commits) ? d.commits : [];
  const changed = Array.isArray(d.changed) ? d.changed : [];
  const gate = d.gate ?? { value: TODO, run: null };
  const id = word(d.id);
  const result =
    `RESULT status=${TODO} branch=${word(d.branch)} commits=${commits.length} migr=${word(d.migr ?? '-')} ` +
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

  out.push('## Owner questions', '', `${TODO}: the question ids, or none.`, '');
  out.push('## Assumptions', '', `${TODO}: one line each (what, why, how to change it), or none.`, '');
  out.push('## Wiring', '', `${TODO}: one WIRE line per hotspot change (at the start of the line), or none.`, '');
  out.push(`Door: ${TODO} one-way|two-way`, `Blast radius: ${TODO} local|module|users|data`, '');
  return out.join('\n');
}

module.exports = { TODO, gateRuns, gateFor, neededKind, gatesValue, testCounts, migrRange, buildDraft };
