// =============================================================
// auditLedger.js: the format contract of the periodic audit (AU-1). Pure: no disk, no git, no clock unless one is
// passed in. The CLI (`ravenseat audit ...`, AU-2) owns the files and calls this module for every rule.
//
// Why: a review remembers what it found, never what it checked, and two runs could not be compared. The audit keeps a
// coverage map (units), an answer per checklist item, findings with a stable identity, and a diff between runs. Every
// rule that keeps those honest lives here, so a half answer is refused as a whole and the CLI stays thin. The design
// is in plans/ext-review-security-audit-skill-2026-12-06.md sections 3.2 to 3.5; the coverage ledger, state table,
// fingerprint and verdict ideas are adapted from cloudflare/security-audit-skill (MIT), credited in NOTICE (AU-3).
//
// UNITS. A unit is one part (a folder of files) x one checklist section. Id: `<lens>:<part>:<section>`, for example
// `sec:plugin/scripts/orchestrator/queue-board:AUTHZ`. The part is the folder path the caller chose ('.' for the repo
// root; partOf gives the common folder as a help), never derived from the files, and every file lies under it: two
// file sets with the same common folder would otherwise share an id. A run's unit list (validateUnits) never repeats
// an id and holds a file in at most one unit per lens and section. No line, run, agent or verdict is ever in an
// id. `tree` is a hash of the git blob ids of the unit's files (`git ls-tree`, parseLsTree):
// one sorted `<path>\t<blob>` line per file, sha256, the first TREE_LEN hex. Any changed, added, removed or renamed
// file changes it; that is the evidence of "unchanged" a re-run needs (a commit id alone is not).
//
// STATES (STATES, TRANSITIONS): planned, in_progress, covered, finding, blocked, not_applicable, out_of_scope,
// deferred. A covered unit names the reviewed paths, the tree, and a verdict for every item of its section, none of
// them a finding; a finding unit the same with at least one finding item and its fingerprints; blocked,
// not_applicable, out_of_scope and deferred need a reason. Going back to planned clears the answer. `carried: true`
// (covered or finding only) marks a unit taken over from the prior run unchanged (carryUnit); it is listed, never hidden.
//
// ITEM VERDICTS: `ok@<file>:<line>` (where the control is enforced), `finding`, `n/a:<reason>`, `blocked:<what>`.
//
// FINDINGS (makeFinding): one record per fingerprint `<CWE-n or class>:<path>:<symbol>`: the kind is the record's cwe
// or class, the path one of the files the trace reaches and under the part of the finding's unit. Verdict confirmed | needs_validation | rejected; severity H/M/L only on confirmed (with its reason
// and the exploit as evidence); needs_validation carries blockers and a validation plan; rejected a rejection reason.
// Every record needs a CWE, a checklist item, a unit and a trace of file:line steps. Status (lifecycle, apart from
// the verdict): open, fixed, accepted-risk, false-positive; a rejected claim is never open. Unknown fields are
// refused. Text is agent output and so data: one line, control characters out, a length cap.
//
// DIFF (diffRuns) by fingerprint over the open records (confirmed or needs_validation, status open): new, still_open,
// fixed (gone or marked fixed, AND its unit was reviewed again in the new run: covered or finding, not carried or
// shallow, AND the fingerprint path is a file of that unit: under its part, listed by no other unit of the section, AND
// that file was read, lookedAtAgain),
// not_rechecked (gone, but its unit or its file was not read again; also a file that is deleted or moved), and dismissed
// (accepted-risk, false-positive or rejected in the new run). The not_rechecked bucket is what keeps "fixed" honest.
// One that stays unread over several runs is kept in `unchecked` of run.json (openUnchecked, priorFindings).
//
// SARIF 2.1.0 (toSarif) is an export, never the store: ruleId = checklist item, rules[].properties.tags = CWE ids,
// level H/M/L = error/warning/note, needs_validation = kind review with level none, locations = the last trace step,
// codeFlows = the whole trace, partialFingerprints['ravenseat/v1'] = the fingerprint, baselineState from a diff
// (a fixed finding is exported as absent, a not_rechecked one as its prior record, unchanged), uri segments
// percent-encoded, accepted-risk and false-positive as external suppressions, rejected claims
// left out. validateSarif checks the fields SARIF 2.1.0 requires and the ones this export relies on.
// =============================================================
'use strict';

const crypto = require('node:crypto');

const STATES = Object.freeze([
  'planned',
  'in_progress',
  'covered',
  'finding',
  'blocked',
  'not_applicable',
  'out_of_scope',
  'deferred',
]);

/** Allowed moves. Back to planned is resume (in_progress) or a re-run (any end state). */
const TRANSITIONS = Object.freeze({
  planned: Object.freeze(['in_progress', 'not_applicable', 'out_of_scope', 'deferred']),
  in_progress: Object.freeze(['planned', 'covered', 'finding', 'blocked', 'not_applicable', 'deferred']),
  covered: Object.freeze(['planned']),
  finding: Object.freeze(['planned']),
  blocked: Object.freeze(['planned', 'in_progress', 'deferred']),
  not_applicable: Object.freeze(['planned']),
  out_of_scope: Object.freeze(['planned']),
  deferred: Object.freeze(['planned']),
});

const REASON_STATES = Object.freeze(['blocked', 'not_applicable', 'out_of_scope', 'deferred']);
const ANSWER_STATES = Object.freeze(['covered', 'finding']);
/** The states that answer a unit, for the coverage (coverageOf). */
const DONE_STATES = Object.freeze(['covered', 'finding', 'not_applicable', 'out_of_scope']);
const ITEM_VERDICTS = Object.freeze(['ok', 'finding', 'n/a', 'blocked']);
const VERDICTS = Object.freeze(['confirmed', 'needs_validation', 'rejected']);
const STATUSES = Object.freeze(['open', 'fixed', 'accepted-risk', 'false-positive']);
const SEVERITIES = Object.freeze(['H', 'M', 'L']);
const BASELINE_STATES = Object.freeze(['new', 'unchanged', 'updated', 'absent']);
const TRACE_KINDS = Object.freeze(['entrypoint', 'step', 'control', 'sink']);
const DIFF_BUCKETS = Object.freeze(['new', 'still_open', 'fixed', 'not_rechecked', 'dismissed']);

const TREE_LEN = 16;
const TITLE_MAX = 200;
const TEXT_MAX = 2000;
const SARIF_VERSION = '2.1.0';
const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const SARIF_FP_KEY = 'ravenseat/v1';
const SRCROOT = '%SRCROOT%';

const LENS_RE = /^[a-z][a-z0-9]{1,11}$/;
const SECTION_RE = /^[A-Z][A-Z0-9_]{1,31}$/;
const ITEM_RE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const CWE_RE = /^CWE-[1-9][0-9]{0,5}$/;
const CLASS_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SYMBOL_RE = /^[A-Za-z_$][A-Za-z0-9_$.#-]{0,127}$/;
const BLOB_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TREE_RE = new RegExp(`^[0-9a-f]{${TREE_LEN}}$`);
const RUN_RE = /^AU-[A-Z][A-Z0-9]{1,11}-[0-9]{8}(?:-[1-9][0-9]{0,2})?$/;
const FINDING_LOG_RE = /^F-[1-9][0-9]*$/;

const SEVERITY_LEVEL = Object.freeze({ H: 'error', M: 'warning', L: 'note' });

function fail(kind, field, why) {
  const e = new Error(`audit ${kind}: ${field} ${why}`);
  e.field = field;
  return e;
}

// Control characters and the two Unicode line separators (built from char codes so the source stays plain ASCII).
const UNPRINTABLE_RE = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${String.fromCharCode(0x2028, 0x2029)}]`, 'g');

/** One line of printable text: control and line-separator characters out, white space collapsed. */
function oneLine(text) {
  return String(text ?? '')
    .replace(UNPRINTABLE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A repo-relative path in one form: forward slashes, no `./`, no doubled or trailing slash. Null for a path that is
 * empty, absolute, holds a drive or a colon (the id separator), a `.` or `..` segment, a tab or a control character.
 */
function normalizePath(p) {
  if (typeof p !== 'string') return null;
  let s = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+$/, '');
  if (!s || s.startsWith('/') || s.includes(':')) return null;
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;
  if (s.split('/').some((seg) => seg === '.' || seg === '..' || seg === '')) return null;
  return s;
}

function pathOrThrow(kind, field, p) {
  const s = normalizePath(p);
  if (!s) throw fail(kind, field, 'must be a repo-relative path (no absolute path, drive, colon, "." or "..")');
  return s;
}

/** The files as a sorted list without duplicates; throws on an empty list or a bad path. */
function fileSet(files, kind = 'unit') {
  if (!Array.isArray(files) || files.length === 0) throw fail(kind, 'files', 'must be a non-empty list of paths');
  return [...new Set(files.map((f, i) => pathOrThrow(kind, `files[${i}]`, f)))].sort();
}

/** The common folder of the files, '.' when they share none. */
function partOf(files) {
  const list = fileSet(files);
  const dirs = list.map((f) => f.split('/').slice(0, -1));
  let common = dirs[0];
  for (const d of dirs.slice(1)) {
    let n = 0;
    while (n < common.length && n < d.length && common[n] === d[n]) n += 1;
    common = common.slice(0, n);
  }
  return common.length ? common.join('/') : '.';
}

function partOrThrow(part) {
  if (part === '.') return '.';
  return pathOrThrow('unit', 'part', part);
}

function unitId(lens, part, section) {
  if (!LENS_RE.test(String(lens))) throw fail('unit', 'lens', 'must be 2 to 12 lowercase letters or digits');
  if (!SECTION_RE.test(String(section))) throw fail('unit', 'section', 'must be an uppercase section id such as AUTHZ');
  return `${lens}:${partOrThrow(part)}:${section}`;
}

/** { lens, part, section } or null. */
function parseUnitId(id) {
  if (typeof id !== 'string') return null;
  const m = /^([^:]+):([^:]+):([^:]+)$/.exec(id);
  if (!m || !LENS_RE.test(m[1]) || !SECTION_RE.test(m[3])) return null;
  const part = m[2] === '.' ? '.' : normalizePath(m[2]);
  if (!part || part !== m[2]) return null;
  return { lens: m[1], part, section: m[3] };
}

/** True when the repo-relative path lies under the part folder ('.' holds every path). */
function underPart(part, p) {
  return part === '.' || (typeof p === 'string' && p.startsWith(`${part}/`));
}

/** Throws unless every file lies under the part. */
function filesUnderPart(part, files) {
  const out = files.find((f) => !underPart(part, f));
  if (out !== undefined) throw fail('unit', 'files', `${out} is not under the part ${part}`);
}

/**
 * A new planned unit for a part, a section and the part's files. The part is the caller's path (a folder, '.' for
 * the repo root), never derived from the files: two path sets with the same common folder would get one id.
 */
function makeUnit({ lens, section, part, files }) {
  if (part === undefined || part === null || part === '') {
    throw fail('unit', 'part', 'is required: the folder path of the part ("." for the repo root)');
  }
  const p = partOrThrow(part);
  const id = unitId(lens, p, section);
  const list = fileSet(files);
  filesUnderPart(p, list);
  return { id, lens, part: p, section, state: 'planned', files: list };
}

/** The canonical hash input: one `<path>\t<blob>\n` line per file, sorted by path. */
function treeInput(entries) {
  if (!Array.isArray(entries)) throw fail('unit', 'tree', 'entries must be a list of { path, blob }');
  const byPath = new Map();
  entries.forEach((e, i) => {
    const p = pathOrThrow('unit', `tree[${i}].path`, e && e.path);
    const blob = String((e && e.blob) || '').toLowerCase();
    if (!BLOB_RE.test(blob)) throw fail('unit', `tree[${i}].blob`, 'must be a git object id (40 or 64 hex)');
    if (byPath.has(p) && byPath.get(p) !== blob) throw fail('unit', `tree[${i}]`, `names ${p} twice with two blobs`);
    byPath.set(p, blob);
  });
  return [...byPath.keys()]
    .sort()
    .map((p) => `${p}\t${byPath.get(p)}\n`)
    .join('');
}

function treeHash(entries) {
  return crypto.createHash('sha256').update(treeInput(entries), 'utf8').digest('hex').slice(0, TREE_LEN);
}

/**
 * `git ls-tree -r [-z] <rev> -- <paths>` output as tree entries, blobs only (a submodule commit is no file of ours).
 * Use -z: a quoted path (git's core.quotePath form) is refused rather than guessed.
 */
function parseLsTree(text) {
  const s = String(text ?? '');
  const lines = s.includes('\0') ? s.split('\0') : s.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (!line) continue;
    const m = /^([0-7]{6}) (\S+) ([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(line);
    if (!m) throw fail('unit', 'ls-tree', 'line is not "<mode> <type> <object>\\t<path>"');
    if (m[2] !== 'blob') continue;
    if (m[4].startsWith('"')) throw fail('unit', 'ls-tree', 'has a quoted path; run git ls-tree with -z');
    out.push({ path: pathOrThrow('unit', 'ls-tree path', m[4]), blob: m[3] });
  }
  return out;
}

/** { verdict, file?, line?, reason? } or null for a malformed item verdict. */
function parseItemVerdict(v) {
  if (typeof v !== 'string') return null;
  if (v === 'finding') return { verdict: 'finding' };
  let m = /^ok@(.+):([1-9][0-9]*)$/.exec(v);
  if (m) {
    const file = normalizePath(m[1]);
    return file ? { verdict: 'ok', file, line: Number(m[2]) } : null;
  }
  m = /^(n\/a|blocked):(.*)$/s.exec(v);
  if (m) {
    const reason = oneLine(m[2]);
    return reason ? { verdict: m[1], reason } : null;
  }
  return null;
}

/** How the items of a unit answer the section: missing, unknown and malformed ids, and which are findings or blocked. */
function checkItems(items, itemIds) {
  const given = items && typeof items === 'object' && !Array.isArray(items) ? items : {};
  const ids = Array.isArray(itemIds) ? itemIds : Object.keys(given);
  const known = new Set(ids);
  const missing = ids.filter((id) => !(id in given)).sort();
  const unknown = Object.keys(given)
    .filter((id) => !known.has(id))
    .sort();
  const invalid = [];
  const findings = [];
  const blocked = [];
  for (const id of Object.keys(given).sort()) {
    const p = ITEM_RE.test(id) ? parseItemVerdict(given[id]) : null;
    if (!p) invalid.push(id);
    else if (p.verdict === 'finding') findings.push(id);
    else if (p.verdict === 'blocked') blocked.push(id);
  }
  return {
    complete: missing.length === 0 && unknown.length === 0 && invalid.length === 0 && ids.length > 0,
    missing,
    unknown,
    invalid,
    findings,
    blocked,
  };
}

function canTransition(from, to) {
  return Boolean(TRANSITIONS[from] && TRANSITIONS[from].includes(to));
}

/** The fields a unit keeps whatever its state; every answer field is dropped when it goes back to planned. */
function bareUnit(unit) {
  const out = {};
  for (const k of ['id', 'lens', 'part', 'section', 'state', 'files']) if (unit[k] !== undefined) out[k] = unit[k];
  return out;
}

function transition(unit, to) {
  const from = unit && unit.state;
  if (!canTransition(from, to)) throw fail('unit', 'state', `cannot move ${from} -> ${to}`);
  if (to === 'planned') return { ...bareUnit(unit), state: 'planned' };
  return { ...unit, state: to };
}

function isFingerprint(fp) {
  return parseFingerprint(fp) !== null;
}

/**
 * Check one unit against the state table. Returns the unit, or throws on the first broken rule. `itemIds` is the
 * section's item list from the checklist; without it a covered or finding unit needs at least one item.
 */
function validateUnit(unit, { itemIds } = {}) {
  if (!unit || typeof unit !== 'object') throw fail('unit', 'unit', 'must be an object');
  const parsed = parseUnitId(unit.id);
  if (!parsed) throw fail('unit', 'id', 'must be <lens>:<part>:<SECTION>');
  for (const k of ['lens', 'part', 'section']) {
    if (unit[k] !== undefined && unit[k] !== parsed[k]) throw fail('unit', k, `does not match the id`);
  }
  if (!STATES.includes(unit.state)) throw fail('unit', 'state', `must be one of ${STATES.join(', ')}`);
  const files = unit.files === undefined ? null : fileSet(unit.files);
  if (files) filesUnderPart(parsed.part, files);
  if (unit.carried !== undefined && unit.carried !== false) {
    if (unit.carried !== true || !ANSWER_STATES.includes(unit.state)) {
      throw fail('unit', 'carried', 'is only true on a covered or finding unit');
    }
  }
  if (REASON_STATES.includes(unit.state) && !oneLine(unit.reason)) {
    throw fail('unit', 'reason', `is required for a ${unit.state} unit`);
  }
  if (!ANSWER_STATES.includes(unit.state)) {
    if (unit.state === 'blocked' && unit.fingerprints !== undefined) checkFingerprintList(unit.fingerprints, false);
    return unit;
  }
  // covered and finding: the answer must be whole.
  if (!TREE_RE.test(String(unit.tree ?? ''))) throw fail('unit', 'tree', `must be the ${TREE_LEN}-hex tree hash`);
  if (!Array.isArray(unit.reviewed) || unit.reviewed.length === 0) {
    throw fail('unit', 'reviewed', `must list the paths read for a ${unit.state} unit`);
  }
  unit.reviewed.forEach((r, i) => {
    const p = pathOrThrow('unit', `reviewed[${i}]`, r);
    const inside = files ? files.includes(p) : underPart(parsed.part, p);
    if (!inside) throw fail('unit', `reviewed[${i}]`, 'is not a file of this unit');
  });
  const c = checkItems(unit.items, itemIds);
  if (Object.keys(unit.items || {}).length === 0) throw fail('unit', 'items', 'must hold a verdict per checklist item');
  if (c.invalid.length) throw fail('unit', 'items', `malformed verdict for ${c.invalid.join(', ')}`);
  if (c.unknown.length) throw fail('unit', 'items', `unknown item ${c.unknown.join(', ')}`);
  if (c.missing.length) throw fail('unit', 'items', `missing ${c.missing.join(', ')}`);
  if (c.blocked.length) throw fail('unit', 'items', `${c.blocked.join(', ')} blocked: the unit is blocked, not ${unit.state}`);
  if (unit.state === 'covered') {
    if (c.findings.length) throw fail('unit', 'items', `${c.findings.join(', ')} is a finding in a covered unit`);
    if (unit.fingerprints !== undefined && unit.fingerprints.length) {
      throw fail('unit', 'fingerprints', 'must be empty on a covered unit');
    }
  } else {
    if (!c.findings.length) throw fail('unit', 'items', 'a finding unit needs at least one finding item');
    checkFingerprintList(unit.fingerprints, true);
  }
  return unit;
}

/**
 * Check a run's unit list: every unit (validateUnit; `itemIds` is { <SECTION>: [item ids] }), no id twice, and no
 * file in two units of the same lens and section (a file has one answer per section). Returns the list.
 */
function validateUnits(units, { itemIds } = {}) {
  if (!Array.isArray(units)) throw fail('unit', 'units', 'must be a list of units');
  const ids = new Map();
  const fileOwner = new Map();
  units.forEach((u, i) => {
    const parsed = parseUnitId(u && u.id);
    const sectionItems = parsed && itemIds && Array.isArray(itemIds[parsed.section]) ? itemIds[parsed.section] : undefined;
    try {
      validateUnit(u, { itemIds: sectionItems });
    } catch (e) {
      e.message = `${e.message} (units[${i}])`;
      throw e;
    }
    if (ids.has(u.id)) {
      throw fail('unit', `units[${i}].id`, `${u.id} is already the id of units[${ids.get(u.id)}]: two units never share an id`);
    }
    ids.set(u.id, i);
    for (const f of u.files === undefined ? [] : fileSet(u.files)) {
      const key = `${parsed.lens}:${parsed.section}\t${f}`;
      if (fileOwner.has(key)) {
        throw fail('unit', `units[${i}].files`, `${f} is already in units[${fileOwner.get(key)}] for section ${parsed.section}`);
      }
      fileOwner.set(key, i);
    }
  });
  return units;
}

function checkFingerprintList(list, required) {
  if (!Array.isArray(list) || (required && list.length === 0)) {
    throw fail('unit', 'fingerprints', 'must list the fingerprint of every finding');
  }
  list.forEach((fp, i) => {
    if (!isFingerprint(fp)) throw fail('unit', `fingerprints[${i}]`, 'is not a valid fingerprint');
  });
}

/**
 * A re-run's start state for a prior unit: carried (covered or finding, the same tree, and the prior answer holds a
 * verdict for every current item) or planned again. Returns { unit, why }.
 */
function carryUnit(prev, { tree, itemIds } = {}) {
  const planned = (why) => ({ unit: { ...bareUnit(prev), state: 'planned' }, why });
  if (!ANSWER_STATES.includes(prev && prev.state)) return planned('not-covered');
  if (!TREE_RE.test(String(tree ?? '')) || prev.tree !== tree) return planned('tree-changed');
  const ids = Array.isArray(itemIds) ? itemIds : [];
  const items = prev.items || {};
  if (!ids.length || ids.some((id) => !(id in items))) return planned('checklist-changed');
  return { unit: { ...prev, carried: true }, why: 'unchanged' };
}

/** `<CWE-n or class>:<path>:<symbol>`; throws on a part that breaks the rule (a line number, white space, ...). */
function fingerprint({ cwe, class: cls, path, symbol }) {
  const kind = cwe !== undefined && cwe !== null && cwe !== '' ? cwe : cls;
  if (!(CWE_RE.test(String(kind)) || CLASS_RE.test(String(kind)))) {
    throw fail('finding', 'fingerprint', 'needs a CWE id or a class id');
  }
  const p = pathOrThrow('finding', 'fingerprint path', path);
  if (!SYMBOL_RE.test(String(symbol ?? ''))) {
    throw fail('finding', 'fingerprint symbol', 'must be a symbol or sink name (no line number, no white space)');
  }
  return `${kind}:${p}:${symbol}`;
}

/** { kind, path, symbol } or null. */
function parseFingerprint(fp) {
  if (typeof fp !== 'string') return null;
  const m = /^([^:]+):([^:]+):([^:]+)$/.exec(fp);
  if (!m) return null;
  if (!(CWE_RE.test(m[1]) || CLASS_RE.test(m[1]))) return null;
  if (normalizePath(m[2]) !== m[2]) return null;
  if (!SYMBOL_RE.test(m[3])) return null;
  return { kind: m[1], path: m[2], symbol: m[3] };
}

const FINDING_FIELDS = Object.freeze([
  'fingerprint',
  'verdict',
  'status',
  'title',
  'severity',
  'severity_reason',
  'checklist_item',
  'cwe',
  'class',
  'unit',
  'trace',
  'exploit',
  'counter_evidence_checked',
  'fix',
  'blockers',
  'validation_plan',
  'rejection_reason',
  'first_seen',
  'last_seen',
  'baseline',
  'trace_tree',
  'tasks',
  'finding_log',
]);

function text(field, v, { required = false, max = TEXT_MAX } = {}) {
  if (v === undefined || v === null) {
    if (required) throw fail('finding', field, 'is required');
    return undefined;
  }
  if (typeof v !== 'string') throw fail('finding', field, 'must be text');
  const s = oneLine(v);
  if (!s) {
    if (required) throw fail('finding', field, 'is required');
    return undefined;
  }
  if (s.length > max) throw fail('finding', field, `is longer than ${max} characters`);
  return s;
}

/**
 * A collector of validation errors: `check(fn)` runs one rule and keeps its error (an error made by `fail`) instead of
 * stopping, so one pass names every broken rule. `done(kind)` throws them as one error (the first error alone when
 * there is one, so its message stays as before); `errors` on the thrown error lists every message.
 */
function collector() {
  const errors = [];
  return {
    errors,
    check(fn) {
      try {
        return fn();
      } catch (e) {
        if (!e || e.field === undefined) throw e;
        if (Array.isArray(e.errors)) errors.push(...e.errors);
        else errors.push(e);
        return undefined;
      }
    },
    done(kind) {
      if (errors.length === 0) return;
      if (errors.length === 1) throw errors[0];
      const prefix = `audit ${kind}: `;
      const e = new Error(`${prefix}${errors.map((x) => String(x.message).replace(prefix, '')).join('; ')}`);
      e.field = errors[0].field;
      e.errors = errors.slice();
      throw e;
    },
  };
}

function traceOf(trace) {
  if (!Array.isArray(trace) || trace.length === 0) {
    throw fail('finding', 'trace', 'must hold at least one { file, line } step (the path of the finding)');
  }
  const c = collector();
  const steps = trace.map((step, i) =>
    c.check(() => {
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        throw fail('finding', `trace[${i}]`, 'must be an object { kind, file, line, note }, not a "file:line" string');
      }
      const s = collector();
      const file = s.check(() => {
        if (step.file === undefined || step.file === null || step.file === '') {
          throw fail('finding', `trace[${i}].file`, 'is required');
        }
        return pathOrThrow('finding', `trace[${i}].file`, step.file);
      });
      s.check(() => {
        if (!Number.isInteger(step.line) || step.line < 1) throw fail('finding', `trace[${i}].line`, 'must be a line number from 1');
      });
      const kind = step.kind === undefined ? 'step' : step.kind;
      s.check(() => {
        if (!TRACE_KINDS.includes(kind)) throw fail('finding', `trace[${i}].kind`, `must be one of ${TRACE_KINDS.join(', ')}`);
      });
      const note = s.check(() => text(`trace[${i}].note`, step.note, { max: TITLE_MAX }));
      s.done('finding');
      const out = { kind, file, line: step.line };
      if (note) out.note = note;
      return out;
    }),
  );
  c.done('finding');
  return steps;
}

function stringList(field, v, { required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw fail('finding', field, 'must be a non-empty list');
    return undefined;
  }
  if (!Array.isArray(v)) throw fail('finding', field, 'must be a list');
  const out = v.map((x, i) => text(`${field}[${i}]`, x, { required: true }));
  if (required && out.length === 0) throw fail('finding', field, 'must be a non-empty list');
  return out;
}

/**
 * One finding record, validated and normalized (see the header). Every broken rule is found in one pass and thrown as
 * one error (`errors` lists each; a single broken rule keeps its own message); a half record is never returned.
 * Fields set to undefined count as absent.
 */
function makeFinding(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('finding', 'record', 'must be an object');
  const r = {};
  for (const [k, v] of Object.entries(input)) if (v !== undefined) r[k] = v;
  const c = collector();
  const rule = (ok, field, why) => c.check(() => {
    if (!ok) throw fail('finding', field, why);
  });
  for (const k of Object.keys(r).filter((x) => !FINDING_FIELDS.includes(x))) rule(false, k, 'is not a field of the finding record');

  const verdictOk = VERDICTS.includes(r.verdict);
  rule(verdictOk, 'verdict', `must be one of ${VERDICTS.join(', ')}`);
  const out = { fingerprint: undefined, verdict: r.verdict };
  out.title = c.check(() => text('title', r.title, { required: true, max: TITLE_MAX }));
  rule(CWE_RE.test(String(r.cwe ?? '')), 'cwe', 'is required, as CWE-<n>');
  out.cwe = r.cwe;
  if (r.class !== undefined) {
    rule(CLASS_RE.test(String(r.class)), 'class', 'must be a kebab-case class id');
    out.class = r.class;
  }
  rule(ITEM_RE.test(String(r.checklist_item ?? '')), 'checklist_item', 'is required, as a checklist item id such as SEC-AUTHZ-01');
  out.checklist_item = r.checklist_item;
  const unit = parseUnitId(r.unit);
  rule(unit, 'unit', 'is required, as <lens>:<part>:<SECTION>');
  out.unit = r.unit;
  out.trace = c.check(() => traceOf(r.trace));

  const fp = parseFingerprint(r.fingerprint);
  rule(fp, 'fingerprint', 'must be <CWE or class>:<path>:<symbol>, with no line number (e.g. CWE-862:src/server.js:handleApprove)');
  if (fp) {
    rule(fp.kind === out.cwe || fp.kind === out.class, 'fingerprint', `kind ${fp.kind} must be the record's cwe or class`);
    if (out.trace) rule(out.trace.some((s) => s.file === fp.path), 'fingerprint', 'names a path the trace never reaches');
    // A path outside the unit would be called fixed when the unit is reviewed again, though nobody read that file.
    if (unit) rule(underPart(unit.part, fp.path), 'fingerprint', `names ${fp.path}, which is outside its unit part ${unit.part}`);
  }
  out.fingerprint = r.fingerprint;

  // Severity only on confirmed; each verdict brings its own evidence.
  if (r.verdict === 'confirmed') {
    rule(SEVERITIES.includes(r.severity), 'severity', 'is required on a confirmed finding: H, M or L');
    out.severity = r.severity;
    out.severity_reason = c.check(() => text('severity_reason', r.severity_reason, { required: true }));
    out.exploit = c.check(() => text('exploit', r.exploit, { required: true }));
  } else if (verdictOk) {
    rule(r.severity === undefined, 'severity', `only on a confirmed finding, not ${r.verdict}`);
    rule(r.severity_reason === undefined, 'severity_reason', `only on a confirmed finding (severity), not ${r.verdict}`);
    const exploit = c.check(() => text('exploit', r.exploit));
    if (exploit) out.exploit = exploit;
  }
  if (r.verdict === 'needs_validation') {
    out.blockers = c.check(() => stringList('blockers', r.blockers, { required: true }));
    out.validation_plan = c.check(() => text('validation_plan', r.validation_plan, { required: true }));
  } else if (verdictOk) {
    for (const k of ['blockers', 'validation_plan']) rule(r[k] === undefined, k, 'only on a needs_validation finding');
  }
  if (r.verdict === 'rejected') {
    out.rejection_reason = c.check(() => text('rejection_reason', r.rejection_reason, { required: true }));
  } else if (verdictOk) {
    rule(r.rejection_reason === undefined, 'rejection_reason', 'only on a rejected finding');
  }

  const status = r.status === undefined ? (r.verdict === 'rejected' ? 'false-positive' : 'open') : r.status;
  rule(STATUSES.includes(status), 'status', `must be one of ${STATUSES.join(', ')}`);
  rule(!(r.verdict === 'rejected' && status === 'open'), 'status', 'a rejected claim is never open');
  out.status = status;

  for (const k of ['counter_evidence_checked', 'fix']) {
    const v = c.check(() => text(k, r[k]));
    if (v) out[k] = v;
  }
  for (const k of ['first_seen', 'last_seen']) {
    if (r[k] === undefined) continue;
    rule(RUN_RE.test(String(r[k])), k, 'must be a run id such as AU-SEC-20261206');
    out[k] = r[k];
  }
  if (r.baseline !== undefined) {
    rule(BASELINE_STATES.includes(r.baseline), 'baseline', `must be one of ${BASELINE_STATES.join(', ')}`);
    out.baseline = r.baseline;
  }
  if (r.trace_tree !== undefined) {
    rule(TREE_RE.test(String(r.trace_tree)), 'trace_tree', `must be the ${TREE_LEN}-hex tree hash`);
    out.trace_tree = r.trace_tree;
  }
  const tasks = c.check(() => stringList('tasks', r.tasks));
  if (tasks) out.tasks = tasks;
  if (r.finding_log !== undefined) {
    rule(FINDING_LOG_RE.test(String(r.finding_log)), 'finding_log', 'must be a finding log id F-<n>');
    out.finding_log = r.finding_log;
  }
  c.done('finding');
  return out;
}

/** The shape of one finding record, for an error that lists what was wrong. */
const FINDING_SHAPE =
  '{ "fingerprint": "<CWE-n or class>:<path>:<symbol>", "verdict": "confirmed|needs_validation|rejected", "title": "...", ' +
  '"cwe": "CWE-<n>", "class": "<kebab-case>" (optional), "checklist_item": "SEC-AUTHZ-01", ' +
  '"trace": [{ "kind": "entrypoint|step|control|sink", "file": "<repo path>", "line": <n>, "note": "..." }], ' +
  'confirmed: "severity": "H|M|L", "severity_reason", "exploit"; needs_validation: "blockers": ["..."], "validation_plan"; ' +
  'rejected: "rejection_reason"; optional "fix", "counter_evidence_checked" }';

function isOpen(f) {
  return Boolean(f) && f.status === 'open' && (f.verdict === 'confirmed' || f.verdict === 'needs_validation');
}

/** The unit was reviewed again in this run: a fresh covered or finding answer, not a shallow one or one carried from before. */
function recheckedIn(unitsById, id) {
  const u = unitsById.get(id);
  return Boolean(u) && ANSWER_STATES.includes(u.state) && !u.carried && !u.shallow;
}

/**
 * The new run read the finding's file: its unit was reviewed again, with the file among those read. A unit id is only a
 * folder and a section, so a run over other files can answer the same id. A file that is not listed may be deleted, but
 * also moved, renamed in case, untracked or left out, so it never counts as looked at.
 */
function lookedAtAgain(f, unitsById) {
  if (!recheckedIn(unitsById, f.unit) || !pathOfUnit(f, unitsById)) return false;
  const file = parseFingerprint(f.fingerprint).path;
  const { reviewed } = unitsById.get(f.unit);
  return Array.isArray(reviewed) && reviewed.some((p) => normalizePath(p) === file);
}

/**
 * The finding's fingerprint path is a file of its unit in this run: under the unit's part, and listed by no other
 * unit of the same lens and section (a deeper part owns it then). A record from disk is checked again here, since
 * makeFinding may not have made it.
 */
function pathOfUnit(f, unitsById) {
  const fp = parseFingerprint(f.fingerprint);
  const own = parseUnitId(f.unit);
  if (!fp || !own || !underPart(own.part, fp.path)) return false;
  for (const u of unitsById.values()) {
    if (u.id === f.unit || !Array.isArray(u.files)) continue;
    const other = parseUnitId(u.id);
    if (!other || other.lens !== own.lens || other.section !== own.section) continue;
    if (u.files.some((p) => normalizePath(p) === fp.path)) return false;
  }
  return true;
}

function byFingerprint(findings) {
  const m = new Map();
  for (const f of Array.isArray(findings) ? findings : []) if (f && f.fingerprint) m.set(f.fingerprint, f);
  return m;
}

/**
 * The diff of two runs ({ units, findings } each) by fingerprint. Returns one sorted list per DIFF_BUCKETS entry, of
 * { fingerprint, unit, before, after } (before or after null where the record is missing), and `counts`.
 */
function diffRuns(oldRun, newRun) {
  const before = byFingerprint(oldRun && oldRun.findings);
  const after = byFingerprint(newRun && newRun.findings);
  const units = new Map();
  (newRun && Array.isArray(newRun.units) ? newRun.units : []).forEach((u, i) => {
    if (!u || !u.id) return;
    if (units.has(u.id)) throw fail('run', `units[${i}].id`, `${u.id} is already the id of another unit: two units never share an id`);
    units.set(u.id, u);
  });
  const out = Object.fromEntries(DIFF_BUCKETS.map((b) => [b, []]));
  const entry = (fp, b, a) => ({ fingerprint: fp, unit: (a || b).unit, before: b || null, after: a || null });

  for (const [fp, b] of before) {
    if (!isOpen(b)) continue;
    const a = after.get(fp);
    if (isOpen(a)) out.still_open.push(entry(fp, b, a));
    else if (a && (a.verdict === 'rejected' || a.status === 'accepted-risk' || a.status === 'false-positive')) {
      out.dismissed.push(entry(fp, b, a));
    } else if (lookedAtAgain(b, units)) out.fixed.push(entry(fp, b, a));
    else out.not_rechecked.push(entry(fp, b, a));
  }
  for (const [fp, a] of after) {
    if (isOpen(a) && !isOpen(before.get(fp))) out.new.push(entry(fp, before.get(fp), a));
  }
  for (const b of DIFF_BUCKETS) out[b].sort((x, y) => (x.fingerprint < y.fingerprint ? -1 : x.fingerprint > y.fingerprint ? 1 : 0));
  out.counts = Object.fromEntries(DIFF_BUCKETS.map((b) => [b, out[b].length]));
  return out;
}

/**
 * The findings a run is compared with: those of its prior run, plus `run.unchecked` (openUnchecked). A record of the
 * prior run wins, but not one only marked fixed: nobody had looked at that file again.
 */
function priorFindings(run, findings) {
  const out = byFingerprint(findings);
  for (const f of run?.unchecked ?? []) if ((out.get(f.fingerprint)?.status ?? 'fixed') === 'fixed') out.set(f.fingerprint, f);
  return [...out.values()];
}

/**
 * The open findings that `run` ({ units, findings }) did not check again, as they stood before it. The next run keeps
 * them as `unchecked` in its run.json: they are in no findings.json any more, and a diff only looks one run back.
 */
function openUnchecked(before, run) {
  return diffRuns({ findings: before }, run).not_rechecked.map((e) => e.before);
}

/** The units by state. `done`: answered and not shallow; a shallow unit is counted as shallow only, never by its state. */
function coverageOf(units) {
  const out = { total: units.length, done: 0, carried: 0, shallow: 0, ...Object.fromEntries(STATES.map((s) => [s, 0])) };
  for (const u of units) {
    if (DONE_STATES.includes(u.state) && !u.shallow) out.done += 1;
    if (u.carried) out.carried += 1;
    if (u.shallow) out.shallow += 1;
    else out[u.state] += 1;
  }
  return out;
}

/** The --exclude globs of a run; null when the field is not in the form this version knows. A run from before it left nothing out. */
function leftOutOf(run) {
  if (run.excluded === undefined) return [];
  const globs = run.excluded?.globs;
  return Array.isArray(globs) && globs.every((g) => typeof g === 'string') ? globs : null;
}

/** Complete: the whole repo (not scoped, no file left out with --exclude) and every unit done. */
function isComplete(run, units) {
  const { done, total } = coverageOf(units);
  return run.partial_scope === false && leftOutOf(run)?.length === 0 && done === total;
}

function runId(lens, date, n) {
  if (!LENS_RE.test(String(lens))) throw fail('run', 'lens', 'must be 2 to 12 lowercase letters or digits');
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw fail('run', 'date', 'must be a date');
  const day = d.toISOString().slice(0, 10).replace(/-/g, '');
  const base = `AU-${String(lens).toUpperCase()}-${day}`;
  if (n === undefined || n === null || n === 1) return base;
  if (!Number.isInteger(n) || n < 2 || n > 999) throw fail('run', 'n', 'must be a whole number from 2 to 999');
  return `${base}-${n}`;
}

function isRunId(id) {
  return RUN_RE.test(String(id ?? ''));
}

function sarifLocation(step) {
  const loc = {
    physicalLocation: {
      // Per segment: encodeURI would keep '#' and '?', which a reader takes as fragment and query.
      artifactLocation: { uri: step.file.split('/').map(encodeURIComponent).join('/'), uriBaseId: SRCROOT },
      region: { startLine: step.line },
    },
  };
  return loc;
}

function sarifResult(f, ruleIndex, baselineState) {
  const last = f.trace[f.trace.length - 1];
  const res = {
    ruleId: f.checklist_item,
    ruleIndex,
    kind: f.verdict === 'confirmed' ? 'fail' : 'review',
    level: f.verdict === 'confirmed' ? SEVERITY_LEVEL[f.severity] : 'none',
    message: { text: f.title },
    locations: [sarifLocation(last)],
    codeFlows: [
      {
        threadFlows: [
          {
            locations: f.trace.map((s) => {
              const l = { location: sarifLocation(s) };
              if (s.note) l.location.message = { text: s.note };
              l.kinds = [s.kind];
              return l;
            }),
          },
        ],
      },
    ],
    partialFingerprints: { [SARIF_FP_KEY]: f.fingerprint },
    properties: { verdict: f.verdict, status: f.status, cwe: f.cwe, unit: f.unit },
  };
  if (f.severity) res.properties.severity = f.severity;
  if (baselineState) res.baselineState = baselineState;
  if (f.status === 'accepted-risk' || f.status === 'false-positive') {
    res.suppressions = [{ kind: 'external', status: 'accepted', justification: f.status }];
  }
  return res;
}

function sameFinding(a, b) {
  return a.verdict === b.verdict && a.severity === b.severity && a.trace_tree === b.trace_tree && a.title === b.title;
}

/**
 * The SARIF 2.1.0 document for a run. `findings` are finding records (makeFinding); `rules` are checklist items
 * ({ id, text, cwe: [] }) for the rule texts; `diff` (diffRuns of the prior run and this one) adds baselineState
 * and exports each fixed finding as absent. Results and rules are sorted, so the same input gives the same document.
 */
function toSarif({ runId: id, lens, findings, rules = [], diff = null, toolVersion } = {}) {
  const recs = (Array.isArray(findings) ? findings : []).filter(
    (f) => f && f.verdict !== 'rejected' && f.status !== 'fixed',
  );
  const absent = diff ? diff.fixed.map((e) => e.before).filter(Boolean) : [];
  // An open finding whose unit was not reviewed again stays in the export (its prior record, unchanged): left out,
  // code scanning would close the alert though nobody checked the code.
  const exported = new Set(recs.map((f) => f.fingerprint));
  const stale = diff ? diff.not_rechecked.map((e) => e.before).filter((f) => f && !exported.has(f.fingerprint)) : [];
  const baseline = new Map();
  if (diff) {
    for (const e of diff.new) baseline.set(e.fingerprint, 'new');
    for (const e of diff.still_open) baseline.set(e.fingerprint, sameFinding(e.before, e.after) ? 'unchanged' : 'updated');
  }
  const ruleText = new Map((Array.isArray(rules) ? rules : []).map((r) => [r.id, r]));
  const all = [
    ...recs.map((f) => ({ f, state: baseline.get(f.fingerprint) || (diff ? 'unchanged' : null) })),
    ...stale.map((f) => ({ f, state: 'unchanged' })),
    ...absent.map((f) => ({ f, state: 'absent' })),
  ];
  all.sort((x, y) => (x.f.fingerprint < y.f.fingerprint ? -1 : x.f.fingerprint > y.f.fingerprint ? 1 : 0));

  const ruleIds = [...new Set(all.map((x) => x.f.checklist_item))].sort();
  const sarifRules = ruleIds.map((rid) => {
    const known = ruleText.get(rid);
    const tags = new Set(known && Array.isArray(known.cwe) ? known.cwe : []);
    for (const x of all) if (x.f.checklist_item === rid) tags.add(x.f.cwe);
    const rule = { id: rid, shortDescription: { text: oneLine((known && known.text) || rid) } };
    rule.properties = { tags: [...tags].sort() };
    return rule;
  });
  const index = new Map(ruleIds.map((rid, i) => [rid, i]));
  const driver = { name: 'Ravenseat audit', rules: sarifRules };
  if (toolVersion) driver.version = String(toolVersion);
  const run = {
    tool: { driver },
    results: all.map((x) => sarifResult(x.f, index.get(x.f.checklist_item), x.state)),
  };
  if (id) run.automationDetails = { id: `ravenseat-audit/${lens || 'audit'}/${id}` };
  return { $schema: SARIF_SCHEMA, version: SARIF_VERSION, runs: [run] };
}

const SARIF_LEVELS = Object.freeze(['none', 'note', 'warning', 'error']);
const SARIF_KINDS = Object.freeze(['notApplicable', 'pass', 'fail', 'review', 'open', 'informational']);
const SARIF_SUPPRESSION_KINDS = Object.freeze(['inSource', 'external']);
const SARIF_SUPPRESSION_STATUS = Object.freeze(['accepted', 'underReview', 'rejected']);

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function checkSarifLocation(loc, at, errors) {
  if (!isObj(loc)) return errors.push(`${at} must be an object`);
  const pl = loc.physicalLocation;
  if (!isObj(pl)) return errors.push(`${at}.physicalLocation is required`);
  if (!isObj(pl.artifactLocation) || typeof pl.artifactLocation.uri !== 'string' || !pl.artifactLocation.uri) {
    errors.push(`${at}.physicalLocation.artifactLocation.uri is required`);
  }
  if (pl.region !== undefined) {
    const line = isObj(pl.region) ? pl.region.startLine : undefined;
    if (!Number.isInteger(line) || line < 1) errors.push(`${at}.physicalLocation.region.startLine must be an integer from 1`);
  }
  return undefined;
}

/**
 * The SARIF 2.1.0 rules this export relies on, as a list of errors ([] = valid): version and runs, tool.driver.name,
 * rule ids, and per result message.text, ruleId and ruleIndex agreeing with the rules, the level and kind enums and
 * their pairing (a level other than none needs kind fail), baselineState, locations with a uri and a startLine from
 * 1, codeFlows with at least one location per thread flow, string partialFingerprints and suppressions.
 */
function validateSarif(doc) {
  const errors = [];
  if (!isObj(doc)) return ['document must be an object'];
  if (doc.version !== SARIF_VERSION) errors.push(`version must be "${SARIF_VERSION}"`);
  if (doc.$schema !== undefined && typeof doc.$schema !== 'string') errors.push('$schema must be a string');
  if (!Array.isArray(doc.runs)) return [...errors, 'runs must be a list'];
  doc.runs.forEach((run, ri) => {
    const at = `runs[${ri}]`;
    if (!isObj(run)) return errors.push(`${at} must be an object`);
    const driver = isObj(run.tool) ? run.tool.driver : undefined;
    if (!isObj(driver)) return errors.push(`${at}.tool.driver is required`);
    if (typeof driver.name !== 'string' || !driver.name) errors.push(`${at}.tool.driver.name is required`);
    const rules = driver.rules === undefined ? [] : driver.rules;
    if (!Array.isArray(rules)) errors.push(`${at}.tool.driver.rules must be a list`);
    else rules.forEach((r, i) => {
      if (!isObj(r) || typeof r.id !== 'string' || !r.id) errors.push(`${at}.tool.driver.rules[${i}].id is required`);
    });
    if (run.results === undefined) return undefined;
    if (!Array.isArray(run.results)) return errors.push(`${at}.results must be a list`);
    run.results.forEach((res, i) => {
      const rat = `${at}.results[${i}]`;
      if (!isObj(res)) return errors.push(`${rat} must be an object`);
      if (!isObj(res.message) || typeof res.message.text !== 'string' || !res.message.text) {
        errors.push(`${rat}.message.text is required`);
      }
      if (res.ruleId !== undefined && (typeof res.ruleId !== 'string' || !res.ruleId)) errors.push(`${rat}.ruleId must be text`);
      if (res.ruleIndex !== undefined) {
        const r = Array.isArray(rules) ? rules[res.ruleIndex] : undefined;
        if (!Number.isInteger(res.ruleIndex) || !r) errors.push(`${rat}.ruleIndex points past the rules`);
        else if (res.ruleId !== undefined && r.id !== res.ruleId) errors.push(`${rat}.ruleIndex names another rule than ruleId`);
      }
      if (res.ruleId === undefined && res.ruleIndex === undefined) errors.push(`${rat} needs a ruleId`);
      if (res.level !== undefined && !SARIF_LEVELS.includes(res.level)) errors.push(`${rat}.level is not a SARIF level`);
      if (res.kind !== undefined && !SARIF_KINDS.includes(res.kind)) errors.push(`${rat}.kind is not a SARIF kind`);
      if (res.kind !== undefined && res.kind !== 'fail' && res.level !== undefined && res.level !== 'none') {
        errors.push(`${rat}.kind must be fail when level is ${res.level}`);
      }
      if (res.baselineState !== undefined && !BASELINE_STATES.includes(res.baselineState)) {
        errors.push(`${rat}.baselineState is not a SARIF baseline state`);
      }
      if (res.locations !== undefined) {
        if (!Array.isArray(res.locations)) errors.push(`${rat}.locations must be a list`);
        else res.locations.forEach((l, li) => checkSarifLocation(l, `${rat}.locations[${li}]`, errors));
      }
      if (res.codeFlows !== undefined) {
        if (!Array.isArray(res.codeFlows)) errors.push(`${rat}.codeFlows must be a list`);
        else res.codeFlows.forEach((cf, ci) => {
          const tfs = isObj(cf) ? cf.threadFlows : undefined;
          if (!Array.isArray(tfs) || tfs.length === 0) return errors.push(`${rat}.codeFlows[${ci}].threadFlows is required`);
          return tfs.forEach((tf, ti) => {
            const locs = isObj(tf) ? tf.locations : undefined;
            const tat = `${rat}.codeFlows[${ci}].threadFlows[${ti}]`;
            if (!Array.isArray(locs) || locs.length === 0) return errors.push(`${tat}.locations needs at least one`);
            return locs.forEach((tl, li) => {
              if (isObj(tl) && tl.location !== undefined) checkSarifLocation(tl.location, `${tat}.locations[${li}].location`, errors);
            });
          });
        });
      }
      if (res.partialFingerprints !== undefined) {
        if (!isObj(res.partialFingerprints) || Object.values(res.partialFingerprints).some((v) => typeof v !== 'string')) {
          errors.push(`${rat}.partialFingerprints must map names to strings`);
        }
      }
      if (res.suppressions !== undefined) {
        if (!Array.isArray(res.suppressions)) errors.push(`${rat}.suppressions must be a list`);
        else res.suppressions.forEach((s, si) => {
          if (!isObj(s) || !SARIF_SUPPRESSION_KINDS.includes(s.kind)) errors.push(`${rat}.suppressions[${si}].kind is required`);
          else if (s.status !== undefined && !SARIF_SUPPRESSION_STATUS.includes(s.status)) {
            errors.push(`${rat}.suppressions[${si}].status is not a SARIF status`);
          }
        });
      }
      return undefined;
    });
    return undefined;
  });
  return errors;
}

module.exports = {
  STATES,
  TRANSITIONS,
  ITEM_VERDICTS,
  VERDICTS,
  STATUSES,
  SEVERITIES,
  BASELINE_STATES,
  TRACE_KINDS,
  DIFF_BUCKETS,
  FINDING_FIELDS,
  FINDING_SHAPE,
  TREE_LEN,
  SARIF_VERSION,
  SARIF_FP_KEY,
  normalizePath,
  partOf,
  unitId,
  parseUnitId,
  makeUnit,
  treeInput,
  treeHash,
  parseLsTree,
  parseItemVerdict,
  checkItems,
  canTransition,
  transition,
  validateUnit,
  validateUnits,
  carryUnit,
  fingerprint,
  parseFingerprint,
  makeFinding,
  diffRuns,
  priorFindings,
  openUnchecked,
  coverageOf,
  leftOutOf,
  isComplete,
  runId,
  isRunId,
  toSarif,
  validateSarif,
};
