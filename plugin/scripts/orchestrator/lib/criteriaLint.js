// =============================================================
// criteriaLint.js: the acceptance-criteria lint at add, rules AC1-AC6 (AC-1, P4 in
// plans/task-format-research-2026-12-06.md).
//
// WHY: of 48 hand-written criteria in two queues only 14 said how they are checked, and 4 of 8 fix-round tasks in a
// user project (GM-2, GM-3, MVP-2, MVP-4; 7 HIGH or MEDIUM findings) never said what must be refused. A criterion that
// names its check turns the gap reviewer's UNCLEAR into MET or NOT MET. Long-proven practice, done by code: an inspection
// checklist aimed at the defects we see (Fagan), INVEST "Testable", SMART "Specific/Measurable" and the EARS
// unwanted-behaviour case. Pure regex, no model call, no process, no file.
//
//   AC1 Observable     a vague word ("works", "properly", "covers", "fungerer" ...) with no digit and no named check.
//   AC2 Names its check the criterion ends with its evidence in brackets: (test), (test: <file>), (cmd: <command>),
//                       (screenshot: <route>), (manual: <what>), (review: <what is read>); the types are
//                       qa.evidenceTypes plus cmd, command and review (TASKQ-ADD-1).
//   AC3 One thing      3 or more joins (a comma, a semicolon, "and" / "og"; ", and" is one) outside brackets: 4 or
//                       more things in one line, split it. "or" lists alternatives of one condition and is no join.
//   AC4 Failing case   a bug fix (fixes, label bug, or a title starting "Fix") has a red-first criterion and an edge
//                       or negative one.
//   AC5 Denial         security-touching work (token, auth, permission, access, secret, session or tenant in the
//                       title, mission or criteria; or class D+) has a criterion that says who or what is refused.
//                       Token counts and costs ("0 tokens", "token cost") are no security word.
//   AC6 States         a task labelled visual has a criterion on its empty, loading and error states, or
//                       "states: n/a (<why>)".
//
// The lint only reads tasks that have criteria (none is PS-7's line, lib/startChecks.js). One WARNING line per task in
// warn mode, the default and the only mode add uses (owner scope freeze 14.12: no setting). refuse mode, for a caller
// that wants it, gives the same findings as errors that list every failing rule id, so the caller adds nothing.
// Used by lib/startChecks.js (addCheckLines, PS-7). Tested in tests/orchestrator/lib/__tests__/criteriaLint.test.ts.
// =============================================================
'use strict';

const RULES = Object.freeze({
  AC1: 'Observable',
  AC2: 'Names its check',
  AC3: 'One thing',
  AC4: 'Bug fix has a failing case',
  AC5: 'Denial for security-touching work',
  AC6: 'States for visual work',
});
const MODES = Object.freeze(['warn', 'refuse']);
const DEFAULT_TYPES = Object.freeze(['screenshot', 'test', 'manual']);

const VAGUE =
  /\b(?:works?|working|properly|correct(?:ly)?|good|clean|robust|handles?|supports?|as expected|better|improved|covers?|fungerer|riktig|bra)\b/i;
const JOINS = /,\s*(?:and|og)\b|(?<!\d),(?!\d)|;|\b(?:and|og)\b/gi;
const AC3_MAX_JOINS = 2;
const RED_FIRST = /red[ -]first|rød først|reproduc\w*|reprodus\w*|regression|fails (?:before|on the (?:old|original))/i;
const NEGATIVE =
  /\b(?:not|never|no|none|cannot|refus\w*|reject\w*|denied|edge|empty|invalid|missing|ikke|aldri|ingen|ugyldig\w*|tom|tomt)\b|n't\b/i;
const SECURITY =
  /\b(?:token\w*|o?auth\w*|permission\w*|access|secrets?|session\w*|tenant\w*|tilgang\w*|hemmelig\w*|credential\w*|passwords?|passord)\b/i;
// LLM token counts and costs say nothing about security ("0 tokens", "zero-token", "token cost", "tokens per"). A token
// named by its security kind ("refresh token use", "API token budget", "access tokens per user") is never stripped
// (AC-1 review): the lookbehind keeps it for SECURITY, so AC5 and PS-7 still see it.
const SECURITY_TOKEN_KIND = '(?:refresh|access|api|auth|bearer|session|jwt|csrf|xsrf|id|oauth|github|gh|personal|secret|service|signing|reset|invite)';
const TOKEN_COST = new RegExp(
  String.raw`\b\d[\d,.]*\s*k?\s*tokens?\b|\bzero-tokens?\b|\b(?<!\b${SECURITY_TOKEN_KIND}[\s_-]+)tokens?\s+(?:cost|costs|budget|count|counts|usage|use|spend|per|saved|savings)\b|\b(?:input|output|cache|context)\s+tokens?\b|\bper\s+token\b`,
  'gi',
);
const DENIAL =
  /\b(?:refus\w*|reject\w*|den(?:y|ies|ied)|block\w*|forbidden|cannot|can ?not|not allowed|unauthori[sz]ed|40[13]|avvis\w*|nekt\w*|kan ikke|får ikke|stopp\w*|stops?)\b|can't\b/i;
const STATES_WORD = /\bstates?\b|\btilstand(?:er|ene)?\b/i;
const STATE_KINDS = [/\bempty\b|\btom(?:t|me)?\b/i, /\bloading\b|\blast(?:er|ing)\b/i, /\berror\b|\bfeil\w*/i];

const list = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []);
const labelsOf = (task) => list(task?.labels).map((l) => l.toLowerCase());
const withoutBrackets = (s) => String(s).replace(/\([^()]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');

// A bracket that says there is no check yet: "(no review)", "(command not decided)", "(ingen test)". Only the part before
// the first colon is read, so "(test: a bad line is not saved)" still names its check.
const NO_CHECK = /\b(?:no|not|none|without|undecided|tbd|todo|missing|ikke|ingen|uten|mangler)\b/i;

/** The evidence type a criterion ends with in brackets, or null: "(test)", "(fixture test)", "(cmd: npm test)". */
function namedCheck(criterion, types = DEFAULT_TYPES) {
  const m = String(criterion).match(/\(([^()]*)\)\s*\.?\s*$/);
  if (!m || NO_CHECK.test(m[1].split(':')[0])) return null;
  const words = m[1].toLowerCase().split(/[^a-z]+/).filter(Boolean);
  // TASKQ-ADD-1: "(command: ...)" is the long form of cmd, and "(review: <what is read>)" names a review read.
  const known = new Set([...types.map((t) => String(t).toLowerCase()), 'cmd', 'command', 'review']);
  return words.find((w) => known.has(w)) ?? null;
}

/** AC3: the joins outside brackets (", and" counts once). */
function joins(criterion) {
  return (withoutBrackets(criterion).match(JOINS) ?? []).length;
}

/** AC5: the security word the task's title, mission or criteria name (token counts left out), or null. */
function securityWord(task) {
  const text = [task?.title, task?.mission, ...list(task?.acceptance)]
    .map((x) => String(x ?? ''))
    .join('\n')
    .replace(TOKEN_COST, ' ');
  return text.match(SECURITY)?.[0]?.toLowerCase() ?? null;
}

/** AC5: does the task touch security (a security word, or class D+)? */
function securityTouching(task) {
  return task?.class === 'D+' || securityWord(task) !== null;
}

function isBugFix(task) {
  return list(task?.fixes).length > 0 || labelsOf(task).includes('bug') || /^\s*fix\b/i.test(String(task?.title ?? ''));
}

function namesStates(criterion) {
  if (/\bstates?\s*:\s*n\/a\b/i.test(criterion)) return true;
  return STATES_WORD.test(criterion) || STATE_KINDS.filter((re) => re.test(criterion)).length >= 2;
}

/**
 * Every rule a task's criteria fail, as findings { rule, items, detail } (items: the 1-based criterion numbers, [] for
 * a rule on the whole task). A task with no criteria gives none.
 * @param {object} task
 * @param {{ evidenceTypes?: string[] }} o evidenceTypes: qa.evidenceTypes (default screenshot, test, manual)
 */
function lint(task, { evidenceTypes = DEFAULT_TYPES } = {}) {
  const crit = list(task?.acceptance);
  if (!crit.length) return [];
  const types = Array.isArray(evidenceTypes) && evidenceTypes.length ? evidenceTypes : DEFAULT_TYPES;
  const out = [];
  const each = (rule, test, detail) => {
    const items = crit.map((c, i) => (test(c) ? i + 1 : 0)).filter(Boolean);
    if (items.length) out.push({ rule, items, detail: typeof detail === 'function' ? detail(items) : detail });
  };
  each('AC1', (c) => VAGUE.test(c) && !/\d/.test(c) && !namedCheck(c, types), 'a vague word: say what someone sees or a test asserts');
  each('AC2', (c) => !namedCheck(c, types), 'say how it is checked: end with (test), (cmd: <command>), (screenshot: <route>) or (manual: <what>)');
  each('AC3', (c) => joins(c) > AC3_MAX_JOINS, (items) => `${items.map((i) => joins(crit[i - 1]) + 1).join(', ')} parts, split it`);
  if (isBugFix(task)) {
    const missing = [];
    if (!crit.some((c) => RED_FIRST.test(c))) missing.push('one that reproduces the bug (red first)');
    if (!crit.some((c) => NEGATIVE.test(c))) missing.push('an edge or negative case');
    if (missing.length) out.push({ rule: 'AC4', items: [], detail: `a bug fix needs ${missing.join(' and ')}` });
  }
  if (securityTouching(task) && !crit.some((c) => DENIAL.test(c))) {
    const why = task?.class === 'D+' ? 'class D+' : `"${securityWord(task)}"`;
    out.push({ rule: 'AC5', items: [], detail: `security-touching (${why}): add one that says who or what is refused` });
  }
  if (labelsOf(task).includes('visual') && !crit.some(namesStates)) {
    out.push({ rule: 'AC6', items: [], detail: 'visual: add one on the empty, loading and error states, or "states: n/a (<why>)"' });
  }
  return out;
}

const where = (f) => (f.items.length ? `${f.items.map((i) => `A${i}`).join(', ')} ${f.items.length === 1 ? 'fails' : 'fail'}` : 'fails');

/** The findings as one text: "A1 fails AC3 (10 parts, split it); A1, A3 fail AC2 (...)". */
function findingsText(findings) {
  return findings.map((f) => `${where(f)} ${f.rule} (${f.detail})`).join('; ');
}

/** Warn mode: one WARNING line for the task, or null. */
function lintLine(task, findings, { ravenseat = 'ravenseat' } = {}) {
  if (!findings?.length) return null;
  return (
    `WARNING: ${task.id}: acceptance criteria: ${findingsText(findings)}. Write new ones before the start: ` +
    `${ravenseat} edit ${task.id} --accept "<criterion>" (repeat it; it replaces the list).`
  );
}

/** Refuse mode: one error naming every failing rule id (the caller prefixes the task id), or []. */
function lintErrors(findings) {
  if (!findings?.length) return [];
  const ids = [...new Set(findings.map((f) => f.rule))];
  return [`acceptance criteria fail ${ids.join(', ')}: ${findingsText(findings)}`];
}

/**
 * The lint for one task in a mode: { errors, lines }. warn (anything but refuse): a line, no error; refuse: errors,
 * no line.
 */
function criteriaLint(task, { mode = 'warn', evidenceTypes, ravenseat = 'ravenseat' } = {}) {
  const findings = lint(task, { evidenceTypes });
  if (mode === 'refuse') return { errors: lintErrors(findings), lines: [] };
  const line = lintLine(task, findings, { ravenseat });
  return { errors: [], lines: line ? [line] : [] };
}

module.exports = {
  RULES,
  MODES,
  namedCheck,
  joins,
  securityWord,
  securityTouching,
  isBugFix,
  namesStates,
  lint,
  findingsText,
  lintLine,
  lintErrors,
  criteriaLint,
};
