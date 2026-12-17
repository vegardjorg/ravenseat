// =============================================================
// wiringApply.js: `ravenseat wiring <task> --apply` makes a track's exact-text WIRE lines on the base branch (WIRE-MAIN-1).
//
// Why: a WIRE line said in prose what to add where, and the orchestrator made the change by hand. Once (OWN-1, 11.12) it
// was made on the track branch; the merge guard then stopped the merge (protected paths the task does not own) and the
// commit had to be reverted and made again on main. Now an exact-text line is applied on the base branch after the merge:
//   - `after \`<anchor>\` ...: \`<line>\`` adds the line under the line that holds the anchor (same indentation);
//   - `before \`<anchor>\` ...: \`<line>\`` adds it above that line;
//   - `replace \`<old>\` with \`<new>\`` replaces the text.
// Code spans may be longer runs of backticks (``a `b` c``) for text with a backtick in it. Prose before the anchor and
// between the anchor and the line is allowed ("after `x` in the add loop: `y`"). The anchor must be in the file exactly
// once: missing or twice refuses the whole apply, and nothing is written. The full text is read from track-result.md
// (the item on the task is cut to 200 characters); the report is the track's DATA, so nothing in it is ever run, only
// inserted as text into the item's checked target file.
//
// Also guardLines: the merge guard's extra lines when a protected-path stop comes from orchestrator commits (the trailer
// "Queue: orchestrator") on a track branch: apply WIRE on the base branch after the merge instead.
//
// Also auto-wire (GATE-AUTO-WIRE, PL-AUTONOMY-1 step 5, transition #6): with autonomy.transitions full, the done step of
// `ravenseat merge` applies the open items lib/autonomy.js decideWire allows (outside the protected paths) by itself:
//   autoWire(x)      the executor, every I/O injected: plan (planApply, the same rules), secret check, write and commit
//                    in the staging copy on the base head (pre_sha), the quick gate there (lint and the targeted tests of
//                    the change), then only on green and an unchanged base (CAS on pre_sha) the fast-forward of the base.
//                    Red, not run, a moved base or any refusal: the staging result is thrown away (reset in the COPY,
//                    never `git checkout --` in the shared tree), the base is untouched and the items stay open.
//   autoWireStep(c)  the I/O around it: the switch, the one attempt per (task, tip, 'wire') in auto-transitions.json, the
//                    staging copy the caller makes (cli/merge/mergeSteps.mjs stagingCopy), git and the gate as children
//                    with a time limit, and on green the items closed with the wiring commit's sha.
//
// Also the batch (WIRE-BATCH-1): receive stores the whole WIRE text on the item (`full`, lib/wiringItems.js), so no cut
// text is applied. batchWiring says whether `merge --batch` may take a task with open items (all exact text, none a guard
// change, none on a protected path); applyToTree makes them on the batch's merge tree before the gate (lib/batchMerge.js
// packFrom), and the done step closes them with the task's merge commit. receiveLines warns at receive, per item that is
// not exact text, so a fix round can rewrite it. A `ravenseat guards ...` item is never applied by the batch.
//
// Pure logic apart from autoWireStep (the caller reads files and asks git). Used by: cli/wiring.mjs,
// cli/merge/afterMerge.mjs, cli/merge/mergeSteps.mjs (autoWireStep). Tested in: lib/__tests__/wiringApply.test.ts,
// __tests__/wiringApplyFlow.test.ts and lib/__tests__/autonomyWire.test.ts.
// =============================================================
'use strict';

const WI = require('./wiringItems.js');
const { hasOrchestratorTrailer } = require('./logic/commits.js');

/** The forms an exact-text line takes, for the refusal. */
const FORMS = 'after `<anchor>`: `<line>`, before `<anchor>`: `<line>` or replace `<old>` with `<new>`';

/**
 * The code spans in a text, CommonMark style: a run of n backticks up to the next run of exactly n. One space at each
 * end is taken off when both ends have one (so ``` `` `x` `` ``` is `x`). An unmatched run is plain text.
 * @returns {{ start: number, end: number, text: string }[]}
 */
function codeSpans(text) {
  const s = String(text ?? '');
  const spans = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '`') {
      i += 1;
      continue;
    }
    let n = 0;
    while (s[i + n] === '`') n += 1;
    const fence = '`'.repeat(n);
    let close = -1;
    for (let j = i + n; j < s.length; ) {
      const k = s.indexOf(fence, j);
      if (k < 0) break;
      let m = 0;
      while (s[k + m] === '`') m += 1;
      if (m === n) {
        close = k;
        break;
      }
      j = k + m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    let body = s.slice(i + n, close);
    if (body.length > 2 && body.startsWith(' ') && body.endsWith(' ') && body.trim()) body = body.slice(1, -1);
    spans.push({ start: i, end: close + n, text: body });
    i = close + n;
  }
  return spans;
}

/**
 * The edit an exact-text description asks for, or why it is not one. Exactly one form must match.
 * @returns {{ kind: 'after'|'before'|'replace', anchor: string, line: string } | { error: string }}
 */
function parseEdit(description) {
  const d = String(description ?? '');
  const spans = codeSpans(d);
  const found = [];
  for (let k = 0; k + 1 < spans.length; k += 1) {
    const lead = d.slice(k ? spans[k - 1].end : 0, spans[k].start);
    const kw = /\b(after|before|replace)\s*$/i.exec(lead)?.[1]?.toLowerCase();
    if (!kw) continue;
    const between = d.slice(spans[k].end, spans[k + 1].start);
    if (kw === 'replace') {
      if (/^\s*with\s*$/i.test(between)) found.push({ kind: 'replace', anchor: spans[k].text, line: spans[k + 1].text });
    } else if (k + 1 === spans.length - 1) found.push({ kind: kw, anchor: spans[k].text, line: spans[k + 1].text });
  }
  if (!found.length) return { error: `not an exact-text WIRE line (the forms: ${FORMS})` };
  if (found.length > 1) return { error: `more than one edit in one WIRE line (one of: ${FORMS})` };
  const e = found[0];
  if (!e.anchor.trim()) return { error: 'the anchor is empty' };
  if (e.kind !== 'replace' && !e.line.trim()) return { error: 'the line to add is empty' };
  return e;
}

/** How often `needle` is in `hay` (not overlapping). */
function count(hay, needle) {
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n += 1;
  return n;
}

/** A text cut for a message. */
const short = (t, max = 60) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

/**
 * The file's text with one edit made, or why it cannot be. The anchor must be there exactly once. An added line takes
 * the anchor line's indentation (unless it has its own) and the file's line ending; a line already in the file is
 * refused (a second apply would add it twice).
 * @returns {{ text: string } | { error: string }}
 */
function applyEdit(content, edit, file = 'the file') {
  const c = String(content ?? '');
  const n = count(c, edit.anchor);
  if (n === 0) return { error: `the anchor \`${short(edit.anchor)}\` is not in ${file}` };
  if (n > 1) return { error: `the anchor \`${short(edit.anchor)}\` is in ${file} ${n} times (it must be there once)` };
  const at = c.indexOf(edit.anchor);
  if (edit.kind === 'replace') return { text: c.slice(0, at) + edit.line + c.slice(at + edit.anchor.length) };
  if (c.split(/\r?\n/).some((l) => l.trim() === edit.line.trim()))
    return { error: `the line \`${short(edit.line.trim())}\` is already in ${file}` };
  const eol = c.includes('\r\n') ? '\r\n' : '\n';
  const lineStart = c.lastIndexOf('\n', at - 1) + 1;
  const nl = c.indexOf('\n', at + edit.anchor.length);
  const lineEnd = nl < 0 ? c.length : nl;
  const indent = /^[ \t]*/.exec(c.slice(lineStart, lineEnd))[0];
  const added = /^[ \t]/.test(edit.line) ? edit.line : `${indent}${edit.line}`;
  if (edit.kind === 'before') return { text: `${c.slice(0, lineStart)}${added}${eol}${c.slice(lineStart)}` };
  if (nl < 0) return { text: `${c}${eol}${added}` };
  return { text: `${c.slice(0, nl + 1)}${added}${eol}${c.slice(nl + 1)}` };
}

/** The key receive gives an item (lib/wiringItems.js keyOf): file and text, no case. */
const keyOf = (file, text) => `${String(file ?? '').toLowerCase()}\u0000${String(text ?? '').toLowerCase()}`;

/** The WIRE lines in a report, as wiringItems.js reads them. */
const LINE = /^[ \t]*(?:[-*][ \t]+)?(`?)WIRE[ \t]+([^\n]*?)\1[ \t]*$/gm;

/**
 * The full description of each WIRE line in a report (after " | ", not cut or collapsed), by the item key receive
 * recorded. The first line wins for a key seen twice.
 * @returns {Map<string, string>}
 */
function fullDescriptions(reportText) {
  const map = new Map();
  for (const m of String(reportText ?? '').matchAll(LINE)) {
    const item = WI.parseWiring(m[0]).items[0];
    if (!item?.file) continue;
    const body = m[2].trim();
    const key = keyOf(item.file, item.text);
    if (!map.has(key)) map.set(key, body.slice(body.indexOf('|') + 1).trim());
  }
  return map;
}

/**
 * An item's whole description (WIRE-BATCH-1): the `full` text receive stores on the item (lib/wiringItems.js), else the
 * line in the report by the item's key (an item recorded before `full` existed). Null when neither has it.
 * @param {object} x the item
 * @param {Map<string, string>} full fullDescriptions of the report
 */
function descriptionOf(x, full) {
  if (typeof x?.full === 'string' && x.full.trim()) return x.full;
  return full?.get(keyOf(x?.file, x?.text)) ?? null;
}

/** A guard change in a WIRE line: a `ravenseat guards ...` command, or the guard registry as the target file. */
const GUARD_COMMAND = /\bguards[ \t]+(?:add|remove|rm|set|allow|deny|edit)\b/i;
const GUARD_FILE = /(?:^|\/)\.ravenseat\/guards\.json$/i;

/**
 * Whether an item is a guard change (WIRE-BATCH-1 point 4): never applied by `merge --batch`; it stays open for the
 * orchestrator, who makes it with the owner's yes. Pure.
 */
function isGuardChange(x, description = null) {
  const text = `${description ?? ''}\n${x?.full ?? ''}\n${x?.text ?? ''}`;
  return GUARD_COMMAND.test(text) || GUARD_FILE.test(String(x?.file ?? '').replace(/\\/g, '/'));
}

/**
 * Whether `merge --batch` may apply a task's open items itself (WIRE-BATCH-1): every one has a valid target file outside
 * the protected paths, is no guard change, and is exact text (parseEdit). The anchors are checked later, on the batch's
 * own tree (lib/batchMerge.js packFrom); here nothing is read. Pure.
 * @param {{ items: object[], reportText?: string|null, isProtected?: (file: string) => boolean }} x
 * @returns {{ ok: true, items: { id: string, file: string, full: string }[] } | { ok: false, reason: string }}
 */
function batchWiring({ items, reportText = null, isProtected = () => false }) {
  const open = (items ?? []).filter((x) => x?.status === 'open' || x?.status == null);
  if (!open.length) return { ok: false, reason: 'no open item' };
  const full = fullDescriptions(reportText);
  const out = [];
  for (const x of open) {
    const id = x?.id ?? '?';
    if (!x?.file) return { ok: false, reason: `${id} has no valid target file` };
    const description = descriptionOf(x, full);
    if (isGuardChange(x, description)) return { ok: false, reason: `${id} is a guard change (the orchestrator makes it with the owner's yes)` };
    if (isProtected(x.file)) return { ok: false, reason: `${id} targets a protected path (${x.file})` };
    if (description == null) return { ok: false, reason: `${id}: its whole WIRE text is neither on the item nor in the track report` };
    const edit = parseEdit(description);
    if ('error' in edit) return { ok: false, reason: `${id} is free text, not exact text` };
    out.push({ id, file: x.file, full: description });
  }
  return { ok: true, items: out };
}

/**
 * Receive's lines for the open items `merge --batch` cannot apply (WIRE-BATCH-1 point 1): one per item that is a guard
 * change, has no valid file, or is not exact text, naming the forms, so a fix round can rewrite it before the merge.
 * Empty when every item is exact text. Pure.
 * @returns {string[]}
 */
function receiveLines(items, { reportText = null } = {}) {
  const full = fullDescriptions(reportText);
  const lines = [];
  for (const x of (items ?? []).filter((y) => y?.status === 'open')) {
    const description = descriptionOf(x, full);
    if (isGuardChange(x, description)) {
      lines.push(`WIRE GUARD ${x.id}: a guard change. merge --batch never applies it; the orchestrator makes it with the owner's yes, and the task merges solo.`);
      continue;
    }
    if (!x.file) continue; // refusalLines names it already (no valid file: --reject only)
    const edit = description == null ? { error: 'its whole text is not stored' } : parseEdit(description);
    if ('error' in edit)
      lines.push(
        `WIRE NOT EXACT ${x.id} (${x.file}): ${edit.error.replace(/ \(.*$/, '')}. Write it as one of: ${FORMS}. ` +
          'A fix round can rewrite it; until then merge --batch leaves the task out (it merges solo).',
      );
  }
  return lines;
}

/**
 * The batch's wiring for one task, made on a tree with git plumbing and no working tree (lib/batchMerge.js packFrom):
 * each item's edit on the file as it is in `tree`, the same rules as --apply (planApply: the anchor once, a line not
 * added twice) and the same secret check (`hits`). `git(args, { input?, env? })` gives { code, out, err }.
 * @returns {{ tree: string, applied: string[], files: string[] } | { error: string }}
 */
function applyToTree(git, { tree, items, hits = () => 0, withTempIndex }) {
  const blobOf = (file) => {
    const r = git(['ls-tree', '-z', tree, '--', file]);
    const row = r.code === 0 ? String(r.out ?? '').split('\0').find((l) => l.endsWith(`\t${file}`)) : null;
    if (!row) return null;
    const [mode, type, oid] = row.slice(0, row.indexOf('\t')).split(' ');
    return type === 'blob' && (mode === '100644' || mode === '100755') ? { mode, oid } : null;
  };
  const entries = new Map();
  const plan = planApply({
    items: items.map((x) => ({ ...x, status: 'open' })),
    reportText: '',
    readFile: (file) => {
      const e = blobOf(file);
      if (!e) return null;
      const shown = git(['cat-file', 'blob', e.oid]);
      if (shown.code !== 0) return null;
      entries.set(file, e);
      return shown.out;
    },
  });
  if (plan.failures.length) return { error: plan.failures.map((f) => `${f.id}: ${f.error}`).join('; ') };
  const secret = secretFiles(plan, hits);
  if (secret.length) return { error: `the WIRE text for ${secret.join(', ')} looks like it holds a secret` };
  const blobs = [];
  for (const [file, f] of plan.files) {
    const blob = git(['hash-object', '-w', '--stdin'], { input: f.after }).out.trim();
    if (!/^[0-9a-f]{40,64}$/.test(blob)) return { error: `${file}: the new text could not be written` };
    blobs.push({ file, mode: entries.get(file).mode, blob });
  }
  const out = withTempIndex((index) => {
    const env = { GIT_INDEX_FILE: index };
    if (git(['read-tree', tree], { env }).code !== 0) return null;
    for (const b of blobs) if (git(['update-index', '--add', '--cacheinfo', `${b.mode},${b.blob},${b.file}`], { env }).code !== 0) return null;
    const w = git(['write-tree'], { env });
    return w.code === 0 ? w.out.trim() : null;
  });
  if (!out) return { error: 'the wired tree could not be written' };
  return { tree: out, applied: plan.applied, files: [...plan.files.keys()] };
}

/**
 * The plan for applying items: each item's edit made on its file in item order (a later item sees the earlier ones).
 * Any failure means nothing should be written. `readFile(file)` gives the text or null when the file is missing.
 * @param {{ items: object[], reportText: string, readFile: (file: string) => string|null }} x
 * @returns {{ files: Map<string, { before: string, after: string }>, applied: string[], failures: { id: string, error: string }[] }}
 */
function planApply({ items, reportText, readFile }) {
  const full = fullDescriptions(reportText);
  const files = new Map();
  const applied = [];
  const failures = [];
  for (const x of items ?? []) {
    if (!x?.file) {
      failures.push({ id: x?.id ?? '?', error: `no valid target file (${x?.invalid ?? 'unknown'})` });
      continue;
    }
    const description = descriptionOf(x, full);
    if (description == null) {
      failures.push({ id: x.id, error: 'its WIRE line is not in the track report (read the report and apply it by hand)' });
      continue;
    }
    const edit = parseEdit(description);
    if ('error' in edit) {
      failures.push({ id: x.id, error: edit.error });
      continue;
    }
    if (!files.has(x.file)) {
      const text = readFile(x.file);
      if (text == null) {
        failures.push({ id: x.id, error: `${x.file} does not exist` });
        continue;
      }
      files.set(x.file, { before: text, after: text });
    }
    const f = files.get(x.file);
    const r = applyEdit(f.after, edit, x.file);
    if ('error' in r) {
      failures.push({ id: x.id, error: r.error });
      continue;
    }
    f.after = r.text;
    applied.push(x.id);
  }
  return { files, applied, failures };
}

/**
 * The planned files whose new text has more secret-pattern hits than the old (`hits(text)` counts them, the caller passes
 * lib/askBundle.js redact). The text is inserted as it is, so such an apply is refused instead of redacted.
 * @returns {string[]}
 */
function secretFiles(plan, hits) {
  return [...(plan?.files ?? new Map())].filter(([, f]) => hits(f.after) > hits(f.before)).map(([file]) => file);
}

/** The commit message for an apply: the subject, the items, and the orchestrator trailer. */
function commitMessage(id, applied) {
  return `chore(${id}): apply wiring ${applied.join(', ')}\n\nThe track's WIRE lines, applied by ravenseat wiring ${id} --apply.\n\nQueue: orchestrator`;
}

/**
 * The merge guard's extra lines for a protected-path stop: the branch's commits with the orchestrator trailer (they
 * are the orchestrator's, not the track's) and what to do instead. Empty when there are none.
 * @param {{ commits: { sha: string, message: string }[], branch: string, base: string, id: string, cli?: string }} x
 */
function guardLines({ commits, branch, base, id, cli = 'ravenseat' }) {
  const own = (commits ?? []).filter((c) => hasOrchestratorTrailer(c?.message));
  if (!own.length) return [];
  const shas = own.map((c) => String(c.sha).slice(0, 12));
  return [
    `WIRE: ${own.length} commit(s) on ${branch} carry the orchestrator trailer (${shas.join(', ')}): apply WIRE on ${base} ` +
      'after the merge, not on the track branch.',
    `Revert them on the branch (git revert ${shas.join(' ')}), merge ${id} again, then on ${base}: ${cli} wiring ${id} --apply.`,
  ];
}

/** The git log format guardStopLines reads: sha, unit separator, message, record separator. */
const GUARD_LOG_FORMAT = '%H%x1f%B%x1e';

/** The commits in a `git log --format=GUARD_LOG_FORMAT` output. */
function parseGuardLog(log) {
  return String(log ?? '')
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => ({ sha: r.split('\x1f')[0], message: r.split('\x1f')[1] ?? '' }));
}

/**
 * The guard's WIRE lines for one merge-guard stop: only a protected-path stop (not foreign files, not a hotspot), from
 * the branch's log (`readLog()` gives the GUARD_LOG_FORMAT output or null; it is not asked for another stop).
 */
function guardStopLines({ foreign, hotspot, readLog, branch, base, id, cli }) {
  if (foreign || hotspot) return [];
  return guardLines({ commits: parseGuardLog(readLog()), branch, base, id, cli });
}

// ---- Auto-wire (GATE-AUTO-WIRE): applied in the staging copy, tested there, landed only on green --------------------

/** The commit message of an automatic apply: the subject, the items, why it is safe, and the orchestrator trailer. */
function autoCommitMessage(id, applied) {
  return (
    `chore(${id}): auto-apply wiring ${applied.join(', ')}\n\n` +
    "The track's WIRE lines outside the protected paths, applied in a staging copy and landed after a green quick gate " +
    '(autonomy.transitions full).\n\nQueue: orchestrator'
  );
}

/**
 * The executor (see the header). Every effect goes through `io`, so the tests drive it without a process:
 *   readFile(file) -> text|null      the file in the staging copy (at preSha)
 *   writeFile(file, text)            into the staging copy
 *   commit(files, message) -> sha|null   in the staging copy
 *   gate(sha, files) -> { ok, notRun?, why? }   the quick gate on that commit in the staging copy
 *   headNow() -> sha|null            the base branch head now
 *   fastForward(sha) -> { ok, why? } the base to that commit
 *   reset()                          the staging copy back to preSha (its own files only)
 * `hits(text)` counts secret-pattern hits (the caller passes askBundle redact). Never throws for a refusal.
 * @returns {{ kind: 'applied', sha: string, applied: string[], files: string[] } |
 *   { kind: 'refused'|'red'|'notrun'|'moved', reason: string, sha?: string, failures?: object[] }}
 */
function autoWire({ id, items, reportText, protectedPaths, preSha, io, hits = () => 0, message = autoCommitMessage }) {
  const MG = require('./mergeGuard.js');
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { kind: 'refused', reason: 'no item to apply' };
  // Acceptance 1: a protected path is never applied here, whatever the caller passed (decideWire filters it already).
  const prot = list.filter((x) => !x?.file || MG.isProtected(x.file, Array.isArray(protectedPaths) ? protectedPaths : undefined));
  if (prot.length) return { kind: 'refused', reason: `${prot.map((x) => x?.id ?? '?').join(', ')}: a protected path or no valid file (by hand)` };
  if (!/^[0-9a-f]{40,64}$/.test(String(preSha ?? ''))) return { kind: 'refused', reason: 'the base head could not be read' };
  const plan = planApply({ items: list, reportText, readFile: io.readFile });
  if (plan.failures.length)
    return { kind: 'refused', reason: plan.failures.map((f) => `${f.id}: ${f.error}`).join('; '), failures: plan.failures };
  const secret = secretFiles(plan, hits);
  if (secret.length) return { kind: 'refused', reason: `the WIRE text for ${secret.join(', ')} looks like it holds a secret` };
  if (io.headNow() !== preSha) return { kind: 'moved', reason: 'the base moved before the apply' };
  const files = [...plan.files.keys()];
  let sha = null;
  try {
    for (const [file, f] of plan.files) io.writeFile(file, f.after);
    sha = io.commit(files, message(id, plan.applied));
  } catch (e) {
    io.reset();
    return { kind: 'refused', reason: `the wiring commit in the staging copy failed: ${e?.message ?? e}` };
  }
  if (!sha) {
    io.reset();
    return { kind: 'refused', reason: 'the wiring commit in the staging copy failed' };
  }
  const g = io.gate(sha, files) ?? {};
  if (g.ok !== true) {
    io.reset();
    return { kind: g.notRun ? 'notrun' : 'red', reason: g.why ?? (g.notRun ? 'the quick gate did not complete' : 'the quick gate was red'), sha };
  }
  if (io.headNow() !== preSha) {
    io.reset();
    return { kind: 'moved', reason: 'the base moved during the gate (the tested commit is not on it)', sha };
  }
  const ff = io.fastForward(sha) ?? {};
  if (ff.ok !== true) {
    io.reset();
    return { kind: 'refused', reason: `the fast-forward failed: ${ff.why ?? 'unknown'}`, sha };
  }
  return { kind: 'applied', sha, applied: plan.applied, files };
}

/** One git call: { code, out, err }, with a time limit (a hung git never holds the merge lock without end). */
function gitRun(args, { cwd, timeout = 120_000 } = {}) {
  const r = require('node:child_process').spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout });
  return { code: r.error ? 1 : r.status ?? 1, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? r.error?.message ?? '').trim() };
}

/** The quick gate on `sha` in the staging copy: gates.mjs --quick on the change since preSha. Exit 0 is green; 3 is not run. */
function gateRun({ id, folder, preSha, sha, log, timeoutMs }) {
  const path = require('node:path');
  const gates = path.join(__dirname, '..', 'gates.mjs');
  const args = [gates, '--quick', '--evidence', '--cwd', folder, '--track-base', preSha, '--track-tip', sha, '--track', id, ...(log ? ['--log', log] : [])];
  const r = require('node:child_process').spawnSync(process.execPath, args, { cwd: folder, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 1 << 28 });
  if (r.error) return { ok: false, notRun: true, why: `the quick gate did not complete: ${r.error.code === 'ETIMEDOUT' ? 'it reached its time limit' : r.error.message}` };
  if (r.status === 0) return { ok: true };
  if (r.status === 3) return { ok: false, notRun: true, why: 'the quick gate did not complete (exit 3)' };
  return { ok: false, why: `the quick gate was red (exit ${r.status ?? 'none'})${log ? `; log: ${log}` : ''}` };
}

/**
 * The step in `ravenseat merge`'s done check (cli/merge/mergeSteps.mjs beforeDone), under the merge lock, after the merge
 * has landed. Does nothing unless autonomy.transitions is full. Never throws: any error is a line, the items stay open.
 * @param {{ id: string, trackTip: string, root: string, base: string, config: object, folder: string,
 *   copy: () => { at: (sha: string) => string, remove: () => void }, read: () => object, edit: (fn: Function) => any,
 *   report: (task: object) => string|null, log?: (line: string) => void, git?: Function, gate?: Function,
 *   now?: () => number, gateTimeoutMs?: number }} c
 * @returns {object} what happened ({ kind: 'off'|'noop'|'skip'|'applied'|'red'|'notrun'|'moved'|'refused'|'error', ... })
 */
function autoWireStep(c) {
  const AU = require('./autonomy.js');
  const log = typeof c.log === 'function' ? c.log : () => {};
  const mode = AU.modeOf(c.config);
  if (mode !== 'full') return { kind: 'off' };
  const id = String(c.id ?? '');
  const tag = `AUTO-WIRE ${id}`;
  const git = c.git ?? gitRun;
  const now = c.now ?? Date.now;
  let claimed = null;
  const record = (fields) => {
    if (!claimed || !AU.takeLock(c.folder)) return;
    try {
      const mem = AU.readState(c.folder);
      if (mem) AU.writeState(c.folder, AU.withEntry(mem, { ...claimed, ...fields, finished_at: new Date(now()).toISOString() }));
    } finally {
      AU.releaseLock(c.folder);
    }
  };
  try {
    const task = (c.read()?.tasks ?? []).find((x) => x.id === id);
    const memory = AU.readState(c.folder);
    if (memory == null) {
      log(`${tag}: skipped, the state file auto-transitions.json does not parse (fail closed); the items stay open.`);
      return { kind: 'skip', reason: 'the state file does not parse' };
    }
    const action = AU.decideWire(task, { mode, tip: c.trackTip, memory, protectedPaths: c.config?.protectedPaths });
    if (action) require('./autonomyLog.js').recordDecisions(c.folder, [{ step: 'wire', task: id, head: action.headSha ?? c.trackTip, kind: action.kind, reason: action.reason ?? (action.kind === 'wire' ? null : 'already tried on this tip'), outcome: action.kind === 'wire' ? `apply ${action.items.length} item(s)` : null }], { mode });
    if (!action) return { kind: 'noop', reason: 'no open item' };
    for (const m of action.manual ?? []) log(`${tag} ${m.id}: by hand (${m.reason}).`);
    if (action.kind !== 'wire') {
      if (action.kind === 'skip') log(`${tag}: skipped, ${action.reason}.`);
      return action;
    }
    // One attempt per key: claimed in the state file before anything is touched.
    const head = git(['rev-parse', '--verify', `refs/heads/${c.base}`], { cwd: c.root });
    const preSha = head.code === 0 ? head.out : null;
    if (!AU.takeLock(c.folder)) {
      log(`${tag}: skipped, another step holds auto-transitions.lock; the items stay open.`);
      return { kind: 'skip', reason: 'the state lock is held' };
    }
    try {
      const mem = AU.readState(c.folder);
      if (mem == null || mem.some((e) => e?.idempotency_key === action.key)) return { kind: 'noop', key: action.key };
      claimed = AU.entryFor(action, { now: now(), base: preSha });
      AU.writeState(c.folder, AU.withEntry(mem, claimed));
    } finally {
      AU.releaseLock(c.folder);
    }
    const stop = (kind, reason, extra = {}) => {
      log(`${tag}: not applied (${kind}): ${reason}. ${c.base} is untouched by it; the items stay open for the orchestrator.`);
      record({ status: kind, code: kind === 'red' ? 'WIRE_TEST_RED' : `WIRE_${kind.toUpperCase()}`, reason: String(reason).slice(0, 300), ...extra });
      return { kind, reason, ...extra };
    };
    if (!preSha) return stop('refused', `${c.base} has no commit`);
    const on = git(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: c.root });
    if (on.code !== 0 || on.out !== c.base) return stop('refused', `the main checkout is not on ${c.base}`);
    const files = [...new Set(action.items.map((x) => x.file))];
    const dirty = git(['status', '--porcelain', '--', ...files], { cwd: c.root });
    if (dirty.code !== 0 || dirty.out) return stop('refused', `uncommitted changes in the main checkout on ${files.join(', ')}`);
    // AUD-B6-6: the report is read only when an item lacks its full text (as merge --batch: cli/merge.mjs).
    const needsReport = action.items.some((x) => !(typeof x?.full === 'string' && x.full.trim()));
    const reportText = needsReport ? c.report(task) : '';
    if (reportText == null) return stop('refused', 'no track report to read the full WIRE text from');
    const fs = require('node:fs');
    const path = require('node:path');
    const copy = c.copy();
    let r;
    try {
      const dir = copy.at(preSha);
      const inCopy = (file) => path.join(dir, file);
      // AUD-B6-6: a target git does not track in the copy is skipped (cli/wiring.mjs apply refuses it too); its item
      // stays open for the normal wiring flow.
      const tracked = new Map();
      const isTracked = (file) => {
        if (!tracked.has(file)) {
          const t = git(['ls-files', '-z', '--', file], { cwd: dir });
          tracked.set(file, t.code === 0 && Boolean(t.out));
        }
        return tracked.get(file);
      };
      const items = action.items.filter((x) => {
        if (isTracked(x.file)) return true;
        log(`${tag} ${x.id}: by hand (${x.file} is not a tracked file on ${c.base}).`);
        return false;
      });
      if (!items.length) return stop('refused', `no target is a tracked file on ${c.base}`);
      const { redact } = require('./askBundle.js');
      const commitSign = require('./commitSign.js');
      r = autoWire({
        id,
        items,
        reportText,
        protectedPaths: c.config?.protectedPaths,
        preSha,
        hits: (text) => redact(text).count,
        io: {
          readFile: (file) => (fs.existsSync(inCopy(file)) ? fs.readFileSync(inCopy(file), 'utf8') : null),
          writeFile: (file, text) => fs.writeFileSync(inCopy(file), text),
          commit: (fl, message) => {
            const m = git(['commit', '-q', '-m', commitSign.withTrailers(message, c.config), '--', ...fl], { cwd: dir });
            if (m.code !== 0) return null;
            const s = git(['rev-parse', '--verify', 'HEAD'], { cwd: dir });
            return s.code === 0 && s.out !== preSha ? s.out : null;
          },
          gate: (sha, fl) =>
            (c.gate ?? gateRun)({ id, folder: dir, preSha, sha, files: fl, log: path.join(c.folder, `auto-wire-${id}.log`), timeoutMs: c.gateTimeoutMs ?? 30 * 60_000 }),
          headNow: () => {
            const h = git(['rev-parse', '--verify', `refs/heads/${c.base}`], { cwd: c.root });
            return h.code === 0 ? h.out : null;
          },
          fastForward: (sha) => {
            const f = git(['merge', '--ff-only', '-q', sha], { cwd: c.root });
            return f.code === 0 ? { ok: true } : { ok: false, why: (f.err || f.out).split('\n')[0] };
          },
          reset: () => git(['reset', '-q', '--hard', preSha], { cwd: dir }),
        },
      });
    } finally {
      copy.remove();
    }
    if (r.kind !== 'applied') return stop(r.kind, r.reason, r.sha ? { sha: r.sha } : {});
    // Green: the commit is on the base; the items it applied are closed with its sha.
    const at = new Date(now()).toISOString();
    const closed = c.edit((queue) => {
      const o = (queue.tasks ?? []).find((x) => x.id === id);
      if (!o) return [];
      return r.applied.filter((w) => !require('./wiringItems.js').closeItem(o, w, { commit: r.sha, now: at, by: 'auto-wire' }).error);
    });
    const done = Array.isArray(closed) ? closed : [];
    record({ status: 'applied', commit: r.sha, items: done });
    log(`${tag}: applied ${r.applied.join(', ')} in ${r.sha.slice(0, 12)} (${r.files.join(', ')}), tested in a staging copy; closed ${done.join(', ') || 'none'}.`);
    return { kind: 'applied', sha: r.sha, applied: r.applied, closed: done };
  } catch (e) {
    log(`${tag}: stopped (${e?.message ?? e}); the items stay open for the orchestrator.`);
    record({ status: 'error', reason: String(e?.message ?? e).slice(0, 300) });
    return { kind: 'error', reason: String(e?.message ?? e) };
  }
}

module.exports = {
  GUARD_LOG_FORMAT, parseGuardLog, guardStopLines, FORMS, codeSpans, parseEdit, applyEdit, fullDescriptions, planApply, secretFiles, commitMessage, guardLines,
  autoCommitMessage, autoWire, autoWireStep, gateRun,
  descriptionOf, isGuardChange, batchWiring, receiveLines, applyToTree,
};
