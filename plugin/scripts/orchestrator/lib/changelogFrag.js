// =============================================================
// lib/changelogFrag.js: changelog fragments (CHANGELOG-FRAG-1, owner 13.12). Pure.
//
// WHY: CHANGELOG.md was the queue's most shared file. On 13.12 one task held it for 38 h and 8 tracks had a predicted
// conflict on it. Now a track writes its entry as changelog.d/<task id>.md, a file no other track touches, and
// `ravenseat merge` (merge-track.mjs) folds every fragment in the merged tree into CHANGELOG.md under the open release
// (`## Unreleased`) in the merge commit itself, then deletes the fragments. So no task owns CHANGELOG.md: add warns and
// drops it from owned_files (dropOwned), and a one-time migration (migrateQueue) drops it from tasks that have not
// started and tells running ones by a bonus.
//
// Fragment format: one entry per line, `<Kind>: <text>`, Kind one of Added, Changed, Fixed, Hardened (the CHANGELOG's
// groups). Blank lines and lines starting with `#` are skipped. A line in any other form is an error: the fold then
// leaves every fragment in place (fail closed) and says so.
// Folding at merge, not at release: the merge commit already exists for every task and runs in the staging copy
// (MERGE-ONCE-1), so main never sees a half-folded state; a release step would need its own commit and a new command.
//
// CHANGELOG-FRAG-2: the fold strips task ids (stripIds) and leaves a fragment that looks internal for the release step
// (curate, flaggedLine), see below.
//
// Used by: merge-track.mjs (foldChangelog), lib/batchMerge.js (foldFragment), cli/tasks.mjs (add: dropOwned, migrateQueue).
// Tested in: tests/orchestrator/lib/__tests__/changelogFrag.test.ts.
// =============================================================
'use strict';

const FOLDER = 'changelog.d';
const KINDS = Object.freeze(['Added', 'Changed', 'Fixed', 'Hardened']);
const OPEN = '## Unreleased';
/** The file the fold writes and the owned_files entry add drops. */
const FILE = 'CHANGELOG.md';

/** Is `p` (a repo-relative path) a fragment: changelog.d/<name>.md, one level deep, not a README? */
function isFragment(p) {
  const s = String(p ?? '').replace(/\\/g, '/');
  const m = /^changelog\.d\/([^/]+)\.md$/i.exec(s);
  return !!m && m[1].toLowerCase() !== 'readme';
}

/**
 * The entries of one fragment's text.
 * @returns {{ entries: { kind: string, text: string }[], errors: string[] }}
 */
function parseFragment(text) {
  const entries = [];
  const errors = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const m = /^(Added|Changed|Fixed|Hardened):\s*(.+)$/.exec(l);
    if (!m) {
      errors.push(`"${l.slice(0, 60)}" is not "<Added|Changed|Fixed|Hardened>: <text>"`);
      continue;
    }
    entries.push({ kind: m[1], text: m[2].trim() });
  }
  return { entries, errors };
}

/**
 * CHANGELOG.md's text with `entries` folded in under `## Unreleased`: each entry as `- <text>` at the end of its
 * `### <Kind>` group there (the group is added after the section's last line when it is missing). No `## Unreleased`
 * yet: one is added before the first `## ` heading (else at the end). An entry already in that group is not added twice.
 * Line endings follow the file (CRLF when it has any). Built with slice, never String.replace (a `$` in an entry).
 */
function fold(changelog, entries) {
  const src = String(changelog ?? '');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.split(/\r?\n/);
  let start = lines.findIndex((l) => l.trim().toLowerCase() === OPEN.toLowerCase());
  if (start < 0) {
    const firstRelease = lines.findIndex((l) => /^## /.test(l));
    const at = firstRelease < 0 ? lines.length : firstRelease;
    lines.splice(at, 0, OPEN, '');
    start = at;
  }
  const endOf = (from) => {
    for (let i = from + 1; i < lines.length; i++) if (/^## /.test(lines[i])) return i;
    return lines.length;
  };
  for (const e of entries ?? []) {
    const bullet = `- ${e.text}`;
    const end = endOf(start);
    const head = lines.findIndex((l, i) => i > start && i < end && l.trim() === `### ${e.kind}`);
    if (head >= 0) {
      let last = head;
      for (let i = head + 1; i < end && !/^###? /.test(lines[i]); i++) if (lines[i].trim()) last = i;
      const group = lines.slice(head + 1, last + 1);
      if (group.some((l) => l.trim() === bullet)) continue;
      lines.splice(last + 1, 0, bullet);
      continue;
    }
    // A new group: after the section's last non-blank line, with one blank line before it and before the next release.
    let last = start;
    for (let i = start + 1; i < end; i++) if (lines[i].trim()) last = i;
    const add = ['', `### ${e.kind}`, bullet];
    if (last + 1 >= lines.length || lines[last + 1].trim() || last + 1 === end) add.push('');
    lines.splice(last + 1, 0, ...add);
  }
  return lines.join(eol);
}

// CHANGELOG-FRAG-2 (owner 14.12): the CHANGELOG is for users. A fragment is written only for a user-visible change, one
// line, user effect first, no task id; internal work (our own tests, CI, red team, refactors with no user effect) writes
// none. The fold strips task ids from what it folds and leaves a fragment that looks internal in changelog.d/ for the
// release step to curate before tagging (never folded blind, never deleted).
/** A task id token: CHANGELOG-FRAG-1, GATE-STATE-1, IN-10b, P1-4, H12 is too short to tell from words and is left. */
const ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?\b/g;
/** Tokens of that shape that are words, not task ids. */
const NOT_IDS = /^(UTF|SHA|ISO|ES|HTTP|TLS|RFC|CVE|IPV|ECMA|WCAG|AES|RSA|BASE)-/;
const isId = (t) => !NOT_IDS.test(t);
const ID_LIST = String.raw`[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?(?:\s*[,/&]\s*[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?)*`;

/**
 * `text` without its task ids: a bracketed list of ids (`(X-1)`, `[X-1, Y-2]`) anywhere, and a leading `X-1:` or `X-1 -`.
 * An id inside the sentence is left (taking it out would break the sentence); looksInternal names it instead.
 */
function stripIds(text) {
  let s = String(text ?? '');
  s = s.replace(new RegExp(String.raw`\s*[([](${ID_LIST})[)\]]`, 'g'), (all, ids) =>
    ids.split(/\s*[,/&]\s*/).every(isId) ? '' : all,
  );
  const lead = new RegExp(String.raw`^\s*(${ID_LIST})\s*(?::|-|–)\s+`).exec(s);
  if (lead && lead[1].split(/\s*[,/&]\s*/).every(isId)) s = s.slice(lead[0].length);
  s = s.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Words that mark work with no user effect (the owner's list 14.12: own test suite, CI, red team, refactors). */
const INTERNAL = [
  [/\b(?:test suite|our (?:own )?tests?|own tests?|unit tests?|flaky tests?|vitest|test helpers?|fixtures?)\b/i, 'own tests'],
  [/\b(?:CI|GitHub Actions)\b/, 'CI'],
  [/\bred ?team\b/i, 'red team'],
  [/\brefactor(?:s|ed|ing)?\b/i, 'refactor'],
  [/\b(?:internal(?:ly)?|no user effect|code clean-?up)\b/i, 'internal'],
];

/** Why one entry (after stripIds) looks internal, or null: the first matching word group, or a task id left in it. */
function looksInternal(text) {
  const s = String(text ?? '');
  for (const [re, why] of INTERNAL) if (re.test(s)) return why;
  const left = (s.match(ID) ?? []).filter(isId);
  return left.length ? `names task id ${left[0]}` : null;
}

/**
 * One fragment's entries made ready to fold: each text without its task ids, and the reasons the fragment looks
 * internal ("<entry start>: <why>"). Any reason: the caller folds nothing and leaves the fragment for the release step.
 * @returns {{ entries: { kind: string, text: string }[], internal: string[] }}
 */
function curate(entries) {
  const out = [];
  const internal = [];
  for (const e of entries ?? []) {
    const text = stripIds(e.text);
    const why = text ? looksInternal(text) : 'empty without its task id';
    if (why) internal.push(`"${text.slice(0, 40)}": ${why}`);
    out.push({ kind: e.kind, text });
  }
  return { entries: out, internal };
}

/** The line merge prints for a fragment it leaves for the release step. */
function flaggedLine(file, internal) {
  return (
    `CHANGELOG FLAGGED: ${file} looks internal (${internal.slice(0, 2).join('; ')}); not folded, left in ${FOLDER}/ ` +
    'for the release step to curate before tagging.'
  );
}

/** Is an owned_files entry CHANGELOG.md (any case, a `./` prefix, or a " (new)" note after it)? */
function isChangelogEntry(entry) {
  const s = String(entry ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\s+\(new\)$/i, '');
  return s.toLowerCase() === FILE.toLowerCase();
}

/** Drops CHANGELOG.md from one task's owned_files (mutates it). Returns true when it was there. */
function dropOwned(task) {
  if (!task || !Array.isArray(task.owned_files)) return false;
  const keep = task.owned_files.filter((f) => !isChangelogEntry(f));
  if (keep.length === task.owned_files.length) return false;
  task.owned_files = keep;
  return true;
}

/** The WARNING add prints for a task whose CHANGELOG.md entry it dropped. */
function addWarning(id) {
  return (
    `WARNING: ${id}: CHANGELOG.md dropped from owned_files: no task owns it (CHANGELOG-FRAG-1). The track writes its ` +
    `entry as ${FOLDER}/${id}.md ("Changed: <one line>", only for a user-visible change, no task id), and ravenseat ` +
    'merge folds it into CHANGELOG.md.'
  );
}

/** The bonus a running task gets from the migration. */
function bonusText(id) {
  return (
    `CHANGELOG-FRAG-1: write your changelog entry as ${FOLDER}/${id}.md (one line "<Added|Changed|Fixed|Hardened>: <text>"), ` +
    'not in CHANGELOG.md, and only for a user-visible change (no task id); ravenseat merge folds it into CHANGELOG.md ' +
    'under the open release.'
  );
}

/** Statuses of a task that has not started (the migration drops the entry) and of one at work (it gets a bonus). */
const NOT_STARTED = Object.freeze(['proposed', 'waiting', 'parked']);
const AT_WORK = Object.freeze(['picked', 'running']);

/**
 * The one-time migration over the queue (mutates it): CHANGELOG.md dropped from the owned_files of every task that has
 * not started; a task at work that owns it gets the bonus (addBonus(task, text): the queue's own writer, which also
 * writes the remark). Returns { dropped: ids, told: ids }.
 */
function migrateQueue(queue, addBonus) {
  const dropped = [];
  const told = [];
  for (const t of queue?.tasks ?? []) {
    if (!t || !Array.isArray(t.owned_files) || !t.owned_files.some(isChangelogEntry)) continue;
    if (NOT_STARTED.includes(t.status)) {
      dropOwned(t);
      dropped.push(t.id);
    } else if (AT_WORK.includes(t.status)) {
      if (typeof addBonus === 'function') addBonus(t, bonusText(t.id));
      told.push(t.id);
    }
  }
  return { dropped, told };
}

module.exports = {
  FOLDER, FILE, KINDS, OPEN, NOT_STARTED, AT_WORK,
  isFragment, parseFragment, fold, stripIds, looksInternal, curate, flaggedLine, isChangelogEntry, dropOwned, addWarning, bonusText, migrateQueue,
};
