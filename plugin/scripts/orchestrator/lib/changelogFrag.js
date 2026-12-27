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
// CHANGELOG-CURATE-1: the release step lists the flagged fragments and folds or drops each one (`ravenseat changelog`).
//
// A project with a changelog of its own (CHANGES.rst, .changeset, ...) and no changelog.d: the mission names that one
// (ownChangelog, missionRule), and there is no fragment to fold.
//
// Used by: make-queue-common.mjs (the mission's changelog rule), merge-track.mjs (foldChangelog), lib/batchMerge.js (foldFragment), cli/tasks.mjs (add: dropOwned, migrateQueue),
// cli/changelog.mjs (the release step's curate).
// Tested in: tests/orchestrator/lib/__tests__/changelogFrag.test.ts, changelogFragCurate.test.ts.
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
/** Is a token of the ID shape a task id (not a word such as UTF-8)? Not the other files' isId (an id's syntax). */
const isTaskIdToken = (t) => !NOT_IDS.test(t);
const ID_LIST = String.raw`[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?(?:\s*[,/&]\s*[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?)*`;

/**
 * `text` without its task ids: a bracketed list of ids (`(X-1)`, `[X-1, Y-2]`) anywhere, and a leading `X-1:` or `X-1 -`.
 * An id inside the sentence is left (taking it out would break the sentence); looksInternal names it instead.
 */
function stripIds(text) {
  let s = String(text ?? '');
  s = s.replace(new RegExp(String.raw`\s*[([](${ID_LIST})[)\]]`, 'g'), (all, ids) =>
    ids.split(/\s*[,/&]\s*/).every(isTaskIdToken) ? '' : all,
  );
  const lead = new RegExp(String.raw`^\s*(${ID_LIST})\s*(?::|-|–)\s+`).exec(s);
  if (lead && lead[1].split(/\s*[,/&]\s*/).every(isTaskIdToken)) s = s.slice(lead[0].length);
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
  const left = (s.match(ID) ?? []).filter(isTaskIdToken);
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
    'for the release step to curate before tagging (ravenseat changelog flagged).'
  );
}

// CHANGELOG-CURATE-1 (review L2 of CHANGELOG-FRAG-2): the release step's curate, `ravenseat changelog` (cli/changelog.mjs).
// Flagged fragments piled up in changelog.d/ with no command to clear them, and the keyword test fails closed, so a real
// user line can be held back. Before tagging, the owner lists them with the reason, then folds each one (as it is, or
// as their own rewritten line) or drops it. Folding a flagged fragment is the owner's call, so the flag does not stop it;
// a line in the wrong form does.

/** A fragment name the command takes: letters, digits, `.`, `_` and `-` (never a path). */
const FRAG_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The repo-relative fragment path for an argument (`X-1`, `X-1.md`, `changelog.d/X-1.md`), or null when it is not a
 * plain fragment name (a path into another folder, `..`, a README).
 */
function fragmentPath(arg) {
  let s = String(arg ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (s.toLowerCase().startsWith(`${FOLDER}/`)) s = s.slice(FOLDER.length + 1);
  if (s.toLowerCase().endsWith('.md')) s = s.slice(0, -'.md'.length);
  if (!FRAG_NAME.test(s) || s.includes('..')) return null;
  const p = `${FOLDER}/${s}.md`;
  return isFragment(p) ? p : null;
}

/**
 * One fragment as the release step sees it: the entries as the fold would write them (task ids stripped), the lines in
 * the wrong form, why it looks internal, and `flagged` (any reason: merge left it here).
 * @returns {{ file: string, entries: { kind: string, text: string }[], errors: string[], internal: string[], flagged: boolean }}
 */
function reviewFragment(file, text) {
  const p = parseFragment(text);
  const c = curate(p.entries);
  const errors = p.entries.length || p.errors.length ? p.errors : ['no entries'];
  return { file, entries: c.entries, errors, internal: c.internal, flagged: errors.length > 0 || c.internal.length > 0 };
}

/** The lines `ravenseat changelog flagged` prints for the reviewed fragments (`all`: the unflagged ones too). */
function curateReport(reviews, { all = false } = {}) {
  const list = (reviews ?? []).filter((r) => all || r.flagged);
  const total = (reviews ?? []).length;
  const flagged = (reviews ?? []).filter((r) => r.flagged).length;
  if (!list.length) return [`CHANGELOG: no flagged fragment in ${FOLDER}/ (${total} fragment(s) there).`];
  const out = [`CHANGELOG FLAGGED: ${flagged} of ${total} fragment(s) in ${FOLDER}/ wait for the release step.`];
  for (const r of list) {
    out.push(`  ${r.file}${r.flagged ? '' : '  (not flagged)'}`);
    for (const e of r.entries) out.push(`    ${e.kind}: ${e.text}`);
    for (const e of r.errors) out.push(`    why: ${e}`);
    for (const w of r.internal) out.push(`    why: ${w}`);
  }
  out.push(
    'Next, per fragment: ravenseat changelog fold <name> [--as "<Added|Changed|Fixed|Hardened>: <text>"] (a user point), ' +
      'or ravenseat changelog drop <name> (internal, no line).',
  );
  return out;
}

/**
 * The release step's fold of one fragment: CHANGELOG.md's new text and the entries it took. `as` (optional) is the
 * owner's own text in the fragment format, in place of the fragment's lines. Task ids are stripped from either. The
 * internal flag does not stop it; a line in the wrong form, or nothing left to fold, does (nothing changes then).
 * @returns {{ text: string, entries: { kind: string, text: string }[] } | { error: string }}
 */
function foldReviewed(changelog, fragmentText, as) {
  const p = parseFragment(as == null ? fragmentText : as);
  if (p.errors.length) return { error: p.errors[0] };
  const entries = curate(p.entries).entries.filter((e) => e.text);
  if (!entries.length) return { error: as == null ? 'the fragment has no entry to fold' : '--as has no entry to fold' };
  return { text: fold(changelog, entries), entries };
}

/** A project's own changelog in its root, the first choice first: the folder of the changesets tool, then a plain file. */
const CHANGESETS = '.changeset';
const OWN_FILES = [/^changelog(?:\.(?:md|rst|txt))?$/i, /^changes(?:\.(?:md|rst|txt))?$/i];

/**
 * The changelog the mission names instead of a fragment, { name } (null: fragments, as the template says): the one git
 * changed last when there are several, else the first. A project with a changelog.d folder uses fragments; so does one whose
 * CHANGELOG.md had one before (merge folds into that file and git drops the empty folder). `failed`: git gave no answer, so
 * the text stays as it is. Pure.
 * @param {{ files: string[], folders: string[], git: (...args: string[]) => string|null }} o  the names in the project's
 *   root; git: stdout, or null when it failed
 */
function ownChangelog({ files, folders, git }) {
  if (folders.includes(FOLDER)) return { name: null };
  const own = [...(folders.includes(CHANGESETS) ? [CHANGESETS] : []), ...OWN_FILES.flatMap((re) => files.filter((f) => re.test(f)))];
  let name = own[0] ?? null;
  if (own.length > 1) {
    const last = git('log', '-1', '--format=', '--name-only', '--relative', '--', ...own);
    if (last === null) return { name: null, failed: true };
    const changed = last.split(/\r?\n/);
    name = own.find((n) => changed.some((f) => f === n || f.startsWith(`${n}/`))) ?? name;
  }
  if (name?.toLowerCase() !== FILE.toLowerCase()) return { name };
  const fragment = git('log', '-1', '--format=%H', '--', FOLDER);
  if (fragment === null) return { name: null, failed: true };
  return { name: fragment.trim() ? null : name };
}

/** The mission text with each changelog rule (the template's `- Changelog:` point) naming `name` (ownChangelog); null: as it is. */
function missionRule(text, name) {
  if (!name) return text;
  const where = name === CHANGESETS ? `add your entry as a new file in \`${CHANGESETS}/\`, in the form that tool uses` : `add your entry to \`${name}\`, in the form it already has`;
  const rule = [
    `- Changelog: ${where}. It is the project's own,`,
    '  so you may change it without owning it; when another running task owns it, put the line in your report instead.',
    '  Only for a user-visible change: user effect first, no task id; internal work (own tests, CI, refactors) writes none.',
  ].join('\n');
  return text.replace(/^- Changelog: [^\n]*(?:\n {2}[^\n]*)*/gm, () => rule);
}

/** Is an owned_files entry CHANGELOG.md(any case, a `./` prefix, or a " (new)" note after it)? */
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
    `WARNING: ${id}: CHANGELOG.md dropped from owned_files: no task owns it (CHANGELOG-FRAG-1), so it holds no other task ` +
    "back. The track's mission says where its entry goes (only for a user-visible change, no task id)."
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
  fragmentPath, reviewFragment, curateReport, foldReviewed, ownChangelog, missionRule,
};
