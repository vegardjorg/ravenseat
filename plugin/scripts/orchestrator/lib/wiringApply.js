// =============================================================
// wiringApply.js: `ravenseat wiring <task> --apply` makes a track's exact-text WIRE lines on the base branch (WIRE-MAIN-1).
//
// Why: a WIRE line said in prose what to add where, and the orchestrator made the change by hand. Once (OWN-1, 11.12) it
// was made on the track branch; the merge guard then stopped the merge (protected paths the task does not own) and the
// commit had to be reverted and made again on main. Now an exact-text line is applied on the base branch after the merge:
//   - `after \`<anchor>\` ...: \`<line>\`` adds the line under the line that holds the anchor (same indentation);
//   - `before \`<anchor>\` ...: \`<line>\`` adds it above that line;
//   - `replace \`<old>\` with \`<new>\`` replaces the text.
// Code spans may be longer runs of backticks (``a `b` c``) for text with a backtick in it. Between single backticks the new
// text runs to the last backtick on the line; a line that can be read in two ways is refused (WIRE-CUT-1). Prose before the anchor and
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
// not exact text or that --apply would refuse on the merged files (WIRE-EXACT-FORM-1), so a fix round can rewrite it;
// one the branch already holds is closed by receive with one WIRE IN BRANCH line instead (ANSWER-WIRE-FIT-1). A `ravenseat guards ...` item is never
// applied by the batch.
//
// Also path fixes (GUARD-PATH-AUTO-1, owner 18.12): an item on .ravenseat/guards.json that only swaps or drops a path the
// same merge deleted or renamed is made by autoWireStep in every autonomy mode, through the same staging copy and gate. The
// new file of a swap must be one the same merge added or changed (GUARD-SWAP-1): no other file shows it took over the check.
// pathFixItems proves it on the registry before and after; what it cannot prove waits for the owner as before.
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

/** Whether the backtick at `index` can open a code span and whether it can close one, by the characters around it. */
function sidesOf(text, index) {
  const prev = text[index - 1] ?? '';
  const next = text[index + 1] ?? '';
  return {
    opens: /\S/.test(next) && (!prev || /[\s([{<>"'*_~=:,;|/+!-]/.test(prev)),
    closes: /\S/.test(prev) && (!next || /[\s.,;:!?)\]}<>"'*_~|/-]/.test(next)),
  };
}

/**
 * WIRE-CUT-1: do the backticks inside a new text stand in pairs around code, so none of them can be where the text ends?
 * Each first one must look like an opening only (`(`x`), each second one like a closing.
 */
function innerPairs(text) {
  let inside = false;
  for (const { index } of text.matchAll(/`/g)) {
    const { opens, closes } = sidesOf(text, index);
    if (inside ? !closes : !opens || closes) return false;
    inside = !inside;
  }
  return !inside;
}

/**
 * AGY-FIX-GUARDS-1: can the keyword before the span `anchor` stand inside the new text of an earlier span? So it is when the
 * place is told in prose (add `x = `say after` + `y`;`): the earlier span then ends at a backtick that only opens another.
 * Weaker signs count two together: that backtick does not look like a closing, the keyword touches the anchor's backtick,
 * and the anchor starts with a space. One alone is also seen in a clear line (the `x`s loop, after `  y`: `z`).
 */
function insideNewText(d, earlier, anchor) {
  const ends = earlier.filter((s) => d[s.start + 1] !== '`').map((s) => sidesOf(d, s.end - 1));
  if (!ends.length) return false;
  if (ends.some((x) => x.opens && !x.closes)) return true;
  const signs = [ends.some((x) => !x.closes), /\S/.test(d[anchor.start - 1]), /\s/.test(d[anchor.start + 1])];
  return signs.filter(Boolean).length > 1;
}

/**
 * WIRE-CUT-1 (FR-265): the new text that starts at `span`, or null when the line can be read in more than one way. A longer
 * run of backticks ends at a run of the same length. A single one ends at the last backtick on the line.
 */
function newTextOf(d, span) {
  if (d[span.start + 1] === '`') return span.text;
  const rest = d.slice(span.end);
  if (!rest.includes('`')) return !rest || /^[\s.,;:!?)\]}"'*_|-]/.test(rest) ? span.text : null;
  const whole = d.trimEnd();
  if (!whole.endsWith('`')) return null;
  const body = whole.slice(span.start + 1, -1);
  if (!innerPairs(body)) return null;
  return body.startsWith(' ') && body.endsWith(' ') ? body.slice(1, -1) : body;
}

/**
 * The edit an exact-text description asks for, or why it is not one. Exactly one form must match. An unclear new text
 * gives the kind and the anchor beside the error (lib/wiringItems.js mergeItems finds the item a rewritten line replaces).
 * @returns {{ kind: 'after'|'before'|'replace', anchor: string, line: string } | { error: string, kind?: string, anchor?: string }}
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
    const e = { kind: kw, anchor: spans[k].text, line: between.includes('`') ? null : newTextOf(d, spans[k + 1]) };
    // Every reading counts: a new text with backticks inside can hold a second one (`x after` + `y`), and which is meant is not known.
    if (kw !== 'replace' || /^\s*with\s*$/i.test(between)) found.push({ ...e, inside: insideNewText(d, spans.slice(0, k), spans[k]) });
  }
  if (!found.length) return { error: `not an exact-text WIRE line (the forms: ${FORMS})` };
  if (found.length > 1) return { error: `more than one edit in one WIRE line (one of: ${FORMS})` };
  const { inside, ...e } = found[0];
  const unclear = 'the new text can be read in more than one way, so put it between double backticks, with nothing in backticks after it';
  if (inside) return { error: unclear }; // no kind or anchor: the place may be a false one
  if (e.line === null) return { error: unclear, kind: e.kind, anchor: e.anchor };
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

// ---- Path fixes in the guard registry (GUARD-PATH-AUTO-1) ------------------------------------------------------------

/** The one file a path fix is made in, and the fields of a guard that hold a path. */
const REGISTRY = '.ravenseat/guards.json';
const PATH_FIELDS = ['command', 'fixture'];

/**
 * OWNER-YES-RUN-1: the ready owner question for a guard change in a task's wiring (which change, which task, why) and
 * the command to run after a yes: --apply for an exact-text line, else the change by hand and its commit. The item's
 * text is the track's: shown as data, never as the command.
 */
function guardAsk(id, x, why, { cli = 'ravenseat' } = {}) {
  const text = String(x.full ?? x.text ?? '').replace(/\s+/g, ' ').trim();
  const shown = text.length > 300 ? `${text.slice(0, 300)}...` : text;
  const exact = !('error' in parseEdit(String(x.full ?? x.text ?? '')));
  const run = `${cli} wiring ${id} ${x.id} ${exact ? '--apply' : '--commit <sha>'} --by owner ${require('./ownedFilesAdd.js').OWNER_SAID}`;
  return (
    `Read the change first, and ask only when the guard stays as strict (no code checks that). Ask the owner in chat: "May I make wiring guard change ${x.id} of ${id} in ${x.file} (${shown})? It changes a guard, and it is no plain path fix: ${why}. ` +
    `Recommend: yes, because I read the change and the guard stays as strict." After a yes, ${exact ? 'run' : 'make the change on the base branch, commit it, then run'}: ${run}`
  );
}

/** One plain repo-relative path: no quote, shell sign, leading dash or slash, or .. part. */
const isPlainPath = (t) => /^(?!-)(?:[\w@.-]+\/)*[\w@.-]+$/.test(t) && !t.split('/').includes('..');
const isTestFile = (t) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(t);

/**
 * The dead paths replaced or dropped between two values of a path field, or null when anything else changed. A dead path
 * was deleted (or renamed) by this merge and is not on the tip; a new path is on the tip, and a test stays a test.
 * At least one path on the tip must be left, so a command never ends up running without its file.
 */
function pathSwaps(from, to, { deleted, exists }) {
  const a = from.split(' ');
  const b = to.split(' ');
  const dead = (t) => isPlainPath(t) && deleted.has(t) && !exists(t);
  const live = (t) => isPlainPath(t) && exists(t);
  const walk = (i, j) => {
    if (i === a.length) return j === b.length ? [] : null;
    if (j < b.length && a[i] === b[j]) return walk(i + 1, j + 1);
    if (!dead(a[i])) return null;
    if (j < b.length && live(b[j]) && (!isTestFile(a[i]) || isTestFile(b[j]))) {
      const rest = walk(i + 1, j + 1);
      if (rest) return [{ from: a[i], to: b[j] }, ...rest];
    }
    const rest = walk(i + 1, j);
    return rest && [{ from: a[i], to: null }, ...rest];
  };
  return b.some(live) ? walk(0, 0) : null;
}

/**
 * Whether a change of the registry's text only fixes dead paths inside existing rules. Every path field is judged and then
 * put back; what is left must equal the old registry, so a rule added, removed or moved, or any other field, is caught.
 * A new file, test or not, must be in `changed`; without that set no swap is taken.
 * @returns {{ fixes: { guard: string, field: string, from: string, to: string|null }[] } | { reason: string }}
 */
function registryPathFix({ before, after, deleted, changed, exists }) {
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return { reason: `${REGISTRY} would not parse` };
  }
  if (!Array.isArray(a?.guards) || !Array.isArray(b?.guards) || a.guards.length !== b.guards.length) return { reason: 'it adds or removes a guard rule' };
  // JSON.parse keeps the last of two equal keys: text it does not show is no path fix.
  const squash = (s) => s.replace(/\s+/g, '');
  if (squash(after) !== squash(JSON.stringify(b))) return { reason: 'the new text holds more than its parsed value shows' };
  const fixes = [];
  for (const [i, g] of a.guards.entries()) {
    for (const field of PATH_FIELDS) {
      const from = g?.[field];
      const to = b.guards[i]?.[field];
      if (from === to || typeof from !== 'string' || typeof to !== 'string') continue;
      const swaps = pathSwaps(from, to, { deleted, exists });
      if (!swaps) return { reason: `${g.id} ${field}: not only a path this merge deleted or renamed, swapped for one on the tip` };
      const idle = swaps.find((s) => s.to && !changed?.has(s.to));
      if (idle) return { reason: `${g.id} ${field}: ${idle.to} is on the tip, but this merge did not add or change it` };
      fixes.push(...swaps.map((s) => ({ guard: String(g.id), field, ...s })));
      b.guards[i][field] = from;
    }
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) return { reason: 'it changes more than a path in a guard rule' };
  return fixes.length ? { fixes } : { reason: 'it changes no path' };
}

/**
 * The open registry items merge may apply without the owner: each judged on the text with the earlier path fixes made.
 * Everything not proven stays the owner's, with the reason. Pure: `readFile` as planApply's, `deleted` the paths the
 * track deleted or renamed away, `changed` those it added or changed, `exists(path)` whether the merged tip holds the file.
 * @returns {{ fixes: Map<string, object[]>, reasons: Map<string, string> }}
 */
function pathFixItems({ items, reportText, readFile, deleted, changed, exists }) {
  const fixes = new Map();
  const reasons = new Map();
  const full = fullDescriptions(reportText);
  let text = null;
  for (const x of (items ?? []).filter((y) => y?.file === REGISTRY && y.status === 'open')) {
    text ??= readFile(REGISTRY);
    if (GUARD_COMMAND.test(`${descriptionOf(x, full) ?? ''}\n${x.text ?? ''}`)) {
      reasons.set(x.id, 'it names a guards command');
      continue;
    }
    const plan = planApply({ items: [x], reportText, readFile: () => text });
    const after = plan.files.get(REGISTRY)?.after;
    const r = plan.failures.length ? { reason: plan.failures[0].error } : registryPathFix({ before: text, after, deleted, changed, exists });
    if (r.fixes) {
      fixes.set(x.id, r.fixes);
      text = after;
    } else reasons.set(x.id, r.reason);
  }
  return { fixes, reasons };
}

/**
 * The git facts a path fix is proven with, after the merge: the files the track deleted or renamed away and those it added
 * or changed (from its fork point to its tip), and what the base holds at `at`. The landing merge is the first one on the
 * base with the tip as a later parent; none (a squash) or a git error gives null, and the item stays the owner's.
 */
function pathFactsOf(git, { root, tip, at }) {
  const run = (args) => git(args, { cwd: root });
  const merges = run(['rev-list', '--merges', '--ancestry-path', '--topo-order', '--reverse', '--parents', `${tip}..${at}`]);
  if (merges.code !== 0) return null;
  const landing = merges.out.split(/\r?\n/).map((l) => l.trim().split(' ')).find((p) => p.indexOf(tip) > 1);
  if (!landing) return null;
  const fork = run(['merge-base', landing[1], tip]);
  if (fork.code !== 0 || !fork.out) return null;
  // --no-renames: a rename shows its old path as deleted and its new one as added.
  const names = (filter) => run(['diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, '-z', fork.out, tip]);
  const gone = names('D');
  const touched = names('AMT');
  // The whole tree once: a read that fails is no proof that a path is gone.
  const tree = run(['ls-tree', '-r', '-z', at]);
  if (gone.code !== 0 || touched.code !== 0 || tree.code !== 0 || !tree.out) return null;
  const all = new Set();
  const regular = new Set();
  for (const row of tree.out.split('\0').filter(Boolean)) {
    const file = row.slice(row.indexOf('\t') + 1);
    all.add(file);
    if (/^100(?:644|755) /.test(row)) regular.add(file);
  }
  // A symlink still counts as there for the old path, so it is no deleted one.
  return {
    deleted: new Set(gone.out.split('\0').filter((f) => f && !all.has(f))),
    changed: new Set(touched.out.split('\0').filter(Boolean)),
    exists: (f) => regular.has(f),
  };
}

/** One path fix for a line: `G-41 command: a -> b` (or `a dropped`). */
const fixText = (list) => list.map((f) => `${f.guard} ${f.field}: ${f.from} ${f.to ? `-> ${f.to}` : 'dropped'}`).join('; ');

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
    if (isGuardChange(x, description)) return { ok: false, reason: `${id} is a guard change (the solo merge applies a pure path fix itself; any other waits for the owner's yes)` };
    if (isProtected(x.file)) return { ok: false, reason: `${id} targets a protected path (${x.file})` };
    if (description == null) return { ok: false, reason: `${id}: its whole WIRE text is neither on the item nor in the track report` };
    const edit = parseEdit(description);
    if ('error' in edit) return { ok: false, reason: `${id} is free text, not exact text` };
    out.push({ id, file: x.file, full: description });
  }
  return { ok: true, items: out };
}

/**
 * Whether a text already holds an edit's result (FR-246: a fix round made the change on its own branch). A replacement:
 * the new text is there and the old one is nowhere outside it (an empty new text proves nothing). An added line: it is
 * next to a line with the anchor, with at most other items' added lines (`added`, trimmed) and lines `passes` takes between
 * them. Pure.
 */
function holdsEdit(content, edit, added = new Set(), passes = () => false) {
  const c = String(content ?? '');
  if (edit.kind === 'replace') return Boolean(edit.line.trim()) && c.includes(edit.line) && !c.split(edit.line).join('\u0000').includes(edit.anchor);
  const rows = c.split(/\r?\n/);
  const want = edit.line.trim();
  const step = edit.kind === 'before' ? -1 : 1;
  return rows.some((row, i) => {
    if (!row.includes(edit.anchor)) return false;
    let k = i + step;
    while (rows[k] !== undefined && rows[k].trim() !== want && (added.has(rows[k].trim()) || passes(rows[k].trim()))) k += step;
    return rows[k]?.trim() === want;
  });
}

const HASH_COMMENTS = /\.(?:py|rb|sh|ya?ml|toml)$/i;
/** Is a trimmed line of `file` blank or one whole comment? One that opens a block comment is not: the next line is in it. */
const isGap = (file) => (l) =>
  !l || /^\/\//.test(l) || /^\/\*(?:(?!\*\/).)*\*\/$/.test(l) || /^<!--(?:(?!-->).)*-->$/.test(l) || (HASH_COMMENTS.test(file) && /^#(?!!)/.test(l));

/**
 * The exact items (`{ x, edit }`) whose result `readFile` already shows: by holdsEdit, or (ANSWER-WIRE-FIT-1) an added
 * line the branch put elsewhere in the file. That is a line the file has more often than on the base (`base`, a reader
 * like `readFile`), once for each item that asks for it; a line of only signs ("});") proves nothing. `sure` is true
 * for such a line only when blank and comment lines alone (isGap) stand between it and the anchor: else it may stand at
 * another place than the item asks for (KS-S84: `requireAuth,` on route A for an item that asks for route B). Pure.
 * @returns {{ x: object, sure: boolean }[]}
 */
function itemsHeld(exact, readFile, base = null) {
  const rows = (text, line) => String(text ?? '').split(/\r?\n/).filter((l) => l.trim() === line).length;
  const out = [];
  for (const { x, edit } of exact) {
    const adds = exact.filter((o) => o.x.file === x.file && o.edit.kind !== 'replace').map((o) => o.edit.line.trim());
    const text = readFile(x.file);
    if (text == null) continue;
    if (holdsEdit(text, edit, new Set(adds))) {
      out.push({ x, sure: true });
      continue;
    }
    const line = edit.line.trim();
    if (!base || edit.kind === 'replace' || !/[\p{L}\p{N}]/u.test(line)) continue;
    if (rows(text, line) - rows(base(x.file), line) >= adds.filter((l) => l === line).length) out.push({ x, sure: holdsEdit(text, edit, new Set(adds), isGap(x.file)) });
  }
  return out;
}

/**
 * Receive's lines for the open items `merge --batch` cannot apply (WIRE-BATCH-1 point 1): one per item that is a guard
 * change, has no valid file, or is not exact text, naming the forms, so a fix round can rewrite it before the merge.
 * WIRE-EXACT-FORM-1: with `readers` (() => one planApply `readFile` per version of the files: the trial merge, or the base
 * and the tip), each exact item is judged by planApply too, and one that every version refuses is named: --apply refused
 * such a line only after the merge. A reader that throws means not checked, never fine. `fixCmd` (`<cli> resume <task> ...`)
 * adds the fix-round line. An item the last reader (the merge or the tip) already holds is on one WIRE IN BRANCH line with
 * the command that closes it, and in no fix round (FR-246). ANSWER-WIRE-FIT-1: `close(ids)` closes them and gives the ids it
 * closed, and then the line says so with no command; `base` (() => the base's reader) lets itemsHeld see a line the branch
 * put elsewhere in the file. Unless only blank and comment lines stand between it and the anchor, the item stays open with its close command.
 * Empty when every item can be applied. Pure apart from `close`.
 * @returns {string[]}
 */
function receiveLines(items, { reportText = null, readers = null, base = null, close = null, fixCmd = null } = {}) {
  const full = fullDescriptions(reportText);
  const lines = [];
  const exact = [];
  const fix = [];
  for (const x of (items ?? []).filter((y) => y?.status === 'open')) {
    const description = descriptionOf(x, full);
    if (isGuardChange(x, description)) {
      lines.push(`WIRE GUARD ${x.id}: a guard change. merge --batch never applies it, so the task merges solo. The solo merge applies it itself when it only drops a path in ${REGISTRY} this merge deleted or renamed, or swaps it for a file this merge added or changed; any other waits for the owner's yes, and the merge prints the question to ask in chat and the command to run after it.`);
      continue;
    }
    if (!x.file) continue; // refusalLines names it already (no valid file: --reject only)
    const edit = description == null ? { error: 'its whole text is not stored' } : parseEdit(description);
    if ('error' in edit) {
      lines.push(
        `WIRE NOT EXACT ${x.id} (${x.file}): ${edit.error.replace(/ \(.*$/, '')}. Write it as one of: ${FORMS}. ` +
          'A fix round can rewrite it; until then merge --batch leaves the task out (it merges solo).',
      );
      fix.push(x.id);
    } else exact.push({ x, edit });
  }
  if (readers && exact.length) {
    let refused = [];
    let held = [];
    try {
      const versions = readers();
      if (!versions.length) throw new Error('git gave no commit to read them from');
      const there = itemsHeld(exact, versions.at(-1), base?.() ?? null);
      const items = exact.map(({ x }) => x).filter((x) => !there.some((h) => h.x === x));
      const plans = versions.map((readFile) => planApply({ items, reportText, readFile }));
      refused = plans[0].failures.filter((f) => plans.every((p) => p.failures.some((g) => g.id === f.id)));
      held = there;
    } catch (e) {
      lines.push(`WIRE NOT CHECKED ${exact.map(({ x }) => x.id).join(', ')}: the target files could not be read (${e?.message ?? e}), so whether --apply takes them is not known.`);
    }
    const idsOf = (sure) => held.filter((h) => h.sure === sure).map((h) => h.x.id);
    const closed = idsOf(true).length && close ? close(idsOf(true)) : [];
    if (closed.length) lines.push(`WIRE IN BRANCH ${closed.join(', ')}: the new text is already in the target file, so receive closed ${closed.length === 1 ? 'the item' : 'the items'}. Nothing to apply and no fix round.`);
    // The caller gives the task only inside fixCmd, so the close command is made from it.
    const wiring = fixCmd ? fixCmd.replace(/ resume (\S+).*$/, ' wiring $1') : 'ravenseat wiring <task>';
    const closeCmd = (ids) => `${wiring} ${ids.join(',')} --done "already in the branch"`;
    const ids = idsOf(true).filter((x) => !closed.includes(x));
    if (ids.length) lines.push(`WIRE IN BRANCH ${ids.join(', ')}: the new text is already in the target file, so there is nothing to apply and no fix round. Close: ${closeCmd(ids)}`);
    const unsure = idsOf(false);
    if (unsure.length) lines.push(`WIRE IN BRANCH ${unsure.join(', ')}: the branch added the line, but away from its anchor. No fix round. Check that it stands where the item asks, then close: ${closeCmd(unsure)}`);
    for (const f of refused) {
      const { file } = exact.find(({ x }) => x.id === f.id).x;
      const hint = f.error === `${file} does not exist` ? ' on the base or the branch: the track writes a new file itself, on its own branch, with no WIRE line' : '';
      lines.push(`WIRE NOT APPLICABLE ${f.id} (${file}): ${f.error}${hint}. wiring --apply would refuse it after the merge.`);
      fix.push(f.id);
    }
  }
  if (fixCmd && fix.length)
    lines.push(`WIRE FIX ROUND: ${fix.join(', ')} cannot be applied as written; the track rewrites each before the merge: ${fixCmd}. A rewritten line with the same form and anchor replaces the open item; any other becomes a new item, so close the old one with --reject.`);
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

/**
 * The commit message of an automatic apply: the subject, the items, why it is safe, and the orchestrator trailer. `fixes`
 * are the applied items that are path fixes in the guard registry (pathFixItems).
 */
function autoCommitMessage(id, applied, fixes = new Map()) {
  const why = [];
  if (applied.some((w) => !fixes.has(w)))
    why.push(
      "The track's WIRE lines outside the protected paths, applied in a staging copy and landed after a green quick gate " +
        '(autonomy.transitions full).',
    );
  for (const [w, list] of fixes) why.push(`Auto-applied: path fix ${w} in ${REGISTRY} (${fixText(list)}), after a green quick gate.`);
  return `chore(${id}): auto-apply wiring ${applied.join(', ')}\n\n${why.join('\n')}\n\nQueue: orchestrator`;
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
 * `pathFacts` ({ deleted, changed, exists }, pathFactsOf): with them a guard registry item is let through when this executor proves
 * it a path fix on the staging copy's own text (GUARD-PATH-AUTO-1); without them every protected path is refused.
 * @returns {{ kind: 'applied', sha: string, applied: string[], files: string[] } |
 *   { kind: 'refused'|'red'|'notrun'|'moved', reason: string, sha?: string, failures?: object[] }}
 */
function autoWire({ id, items, reportText, protectedPaths, preSha, io, hits = () => 0, message = autoCommitMessage, pathFacts = null }) {
  const MG = require('./mergeGuard.js');
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { kind: 'refused', reason: 'no item to apply' };
  // Acceptance 1: a protected path is never applied here, whatever the caller passed (decideWire filters it already).
  // The one exception is a path fix proven here.
  const fixes = pathFacts ? pathFixItems({ items: list, reportText, readFile: io.readFile, ...pathFacts }).fixes : new Map();
  const prot = list.filter((x) => !fixes.has(x?.id)).filter((x) => !x?.file || x.file === REGISTRY || MG.isProtected(x.file, Array.isArray(protectedPaths) ? protectedPaths : undefined));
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
    sha = io.commit(files, message(id, plan.applied, fixes));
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
  const r = require('node:child_process').spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 1 << 28 });
  return { code: r.error ? 1 : r.status ?? 1, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? r.error?.message ?? '').trim() };
}

/**
 * The quick gate on `sha` in the staging copy: gates.mjs --quick on the change since preSha. Exit 0 is green, unless the
 * run changed tracked files (NOT CLEAN: not run); 3 is not run.
 */
function gateRun({ id, folder, preSha, sha, log, timeoutMs }) {
  const path = require('node:path');
  const gates = path.join(__dirname, '..', 'gates.mjs');
  const args = [gates, '--quick', '--evidence', '--cwd', folder, '--track-base', preSha, '--track-tip', sha, '--track', id, ...(log ? ['--log', log] : [])];
  const r = require('node:child_process').spawnSync(process.execPath, args, { cwd: folder, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 1 << 28 });
  if (r.error) return { ok: false, notRun: true, why: `the quick gate did not complete: ${r.error.code === 'ETIMEDOUT' ? 'it reached its time limit' : r.error.message}` };
  const unclean = require('./batchMerge.js').notCleanWhy(r.stdout);
  if (r.status === 0) return unclean ? { ok: false, notRun: true, why: unclean } : { ok: true };
  if (r.status === 3) return { ok: false, notRun: true, why: 'the quick gate did not complete (exit 3)' };
  return { ok: false, why: `the quick gate was red (exit ${r.status ?? 'none'})${log ? `; log: ${log}` : ''}` };
}

/**
 * autoWire's effects in a staging copy `dir` at `preSha`, for the step below and for the wiring of a pull request
 * (cli/merge/pullRequest.mjs); each brings its own gate, headNow and fastForward. `isTracked(file)`: a target git does
 * not track in the copy is no target (cli/wiring.mjs apply refuses it too), and nor is a link: the write would follow it.
 */
function copyIo({ git, dir, preSha, config, lstat = require('node:fs').lstatSync }) {
  const fs = require('node:fs');
  const inCopy = (file) => require('node:path').join(dir, file);
  const tracked = new Map();
  const isTracked = (file) => {
    if (!tracked.has(file)) {
      const t = git(['ls-files', '-z', '--', file], { cwd: dir });
      tracked.set(file, t.code === 0 && Boolean(t.out));
    }
    return tracked.get(file);
  };
  return {
    isTracked,
    readFile: (file) => (isTracked(file) && lstat(inCopy(file), { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(inCopy(file), 'utf8') : null),
    writeFile: (file, text) => fs.writeFileSync(inCopy(file), text),
    commit: (files, message) => {
      const m = git(['commit', '-q', '-m', require('./commitSign.js').withTrailers(message, config), '--', ...files], { cwd: dir });
      if (m.code !== 0) return null;
      const s = git(['rev-parse', '--verify', 'HEAD'], { cwd: dir });
      return s.code === 0 && s.out !== preSha ? s.out : null;
    },
    reset: () => git(['reset', '-q', '--hard', preSha], { cwd: dir }),
  };
}

/** The items whose full text is not on them, so the track's report must be read for it (AUD-B6-6). */
const needsReport = (items) => (items ?? []).some((x) => !(typeof x?.full === 'string' && x.full.trim()));

/**
 * The step in `ravenseat merge`'s done check (cli/merge/mergeSteps.mjs beforeDone), under the merge lock, after the merge
 * has landed. Unless autonomy.transitions is full it only makes proven path fixes in the guard registry (pathFixItems).
 * Never throws: any error is a line, the items stay open.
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
    const baseHead = () => {
      const h = git(['rev-parse', '--verify', `refs/heads/${c.base}`], { cwd: c.root });
      return h.code === 0 ? h.out : null;
    };
    // GUARD-PATH-AUTO-1: git is asked only when a guard registry item is open.
    const guardItems = WI.openItems(task).filter((x) => x.file === REGISTRY);
    let pathFacts = null;
    let fixes = new Map();
    if (guardItems.length) {
      const at = baseHead();
      pathFacts = at ? pathFactsOf(git, { root: c.root, tip: c.trackTip, at }) : null;
      const shown = pathFacts ? git(['show', `${at}:${REGISTRY}`], { cwd: c.root }) : null;
      const whole = guardItems.every((x) => typeof x.full === 'string' && x.full.trim());
      const judged = shown?.code === 0
        ? pathFixItems({ items: guardItems, reportText: whole ? '' : c.report(task) ?? '', readFile: () => shown.out, ...pathFacts })
        : { fixes, reasons: new Map() };
      fixes = judged.fixes;
      for (const x of guardItems.filter((y) => !fixes.has(y.id))) {
        const why = judged.reasons.get(x.id) ?? 'what this merge deleted could not be read from git';
        log(`${tag} ${x.id}: waits for the owner's yes, no path fix (${why}). ${guardAsk(id, x, why, { cli: c.cli })}`);
      }
    }
    if (mode !== 'full' && !fixes.size) return { kind: 'off' };
    const memory = AU.readState(c.folder);
    if (memory == null) {
      log(`${tag}: skipped, the state file auto-transitions.json does not parse (fail closed); the items stay open.`);
      return { kind: 'skip', reason: 'the state file does not parse' };
    }
    const action = AU.decideWire(task, { mode, tip: c.trackTip, memory, protectedPaths: c.config?.protectedPaths, pathFixes: new Set(fixes.keys()) });
    if (action) require('./autonomyLog.js').recordDecisions(c.folder, [{ step: 'wire', task: id, head: action.headSha ?? c.trackTip, kind: action.kind, reason: action.reason ?? (action.kind === 'wire' ? null : 'already tried on this tip'), outcome: action.kind === 'wire' ? `apply ${action.items.length} item(s)` : null }], { mode });
    if (!action) return { kind: 'noop', reason: 'no open item' };
    for (const m of action.manual ?? []) log(`${tag} ${m.id}: by hand (${m.reason}).`);
    if (action.kind !== 'wire') {
      if (action.kind === 'skip') log(`${tag}: skipped, ${action.reason}.`);
      return action;
    }
    // One attempt per key: claimed in the state file before anything is touched.
    const preSha = baseHead();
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
    const reportText = needsReport(action.items) ? c.report(task) : '';
    if (reportText == null) return stop('refused', 'no track report to read the full WIRE text from');
    const path = require('node:path');
    const copy = c.copy();
    let r;
    try {
      const dir = copy.at(preSha);
      const io = copyIo({ git, dir, preSha, config: c.config });
      // AUD-B6-6: an untracked target is skipped; its item stays open for the normal wiring flow.
      const items = action.items.filter((x) => {
        if (io.isTracked(x.file)) return true;
        log(`${tag} ${x.id}: by hand (${x.file} is not a tracked file on ${c.base}).`);
        return false;
      });
      if (!items.length) return stop('refused', `no target is a tracked file on ${c.base}`);
      const { redact } = require('./askBundle.js');
      r = autoWire({
        id,
        items,
        reportText,
        protectedPaths: c.config?.protectedPaths,
        preSha,
        pathFacts,
        hits: (text) => redact(text).count,
        io: {
          ...io,
          gate: (sha, fl) =>
            (c.gate ?? gateRun)({ id, folder: dir, preSha, sha, files: fl, log: path.join(c.folder, `auto-wire-${id}.log`), timeoutMs: c.gateTimeoutMs ?? 30 * 60_000 }),
          headNow: baseHead,
          fastForward: (sha) => {
            const f = git(['merge', '--ff-only', '-q', sha], { cwd: c.root });
            return f.code === 0 ? { ok: true } : { ok: false, why: (f.err || f.out).split('\n')[0] };
          },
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
    for (const [w, list] of fixes) if (r.applied.includes(w)) log(`auto-applied: path fix ${id} ${w} (${REGISTRY} ${fixText(list)}). For the owner to know; nothing to approve.`);
    return { kind: 'applied', sha: r.sha, applied: r.applied, closed: done };
  } catch (e) {
    log(`${tag}: stopped (${e?.message ?? e}); the items stay open for the orchestrator.`);
    record({ status: 'error', reason: String(e?.message ?? e).slice(0, 300) });
    return { kind: 'error', reason: String(e?.message ?? e) };
  }
}

module.exports = {
  GUARD_LOG_FORMAT, parseGuardLog, guardStopLines, FORMS, codeSpans, parseEdit, applyEdit, fullDescriptions, planApply, secretFiles, commitMessage, guardLines,
  autoCommitMessage, autoWire, autoWireStep, copyIo, gateRun, gitRun, needsReport,
  descriptionOf, isGuardChange, guardAsk, pathFixItems, batchWiring, receiveLines, applyToTree,
};
