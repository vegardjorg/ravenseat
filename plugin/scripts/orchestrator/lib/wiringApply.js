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
// Pure logic (the caller reads files and asks git). Used by: cli/wiring.mjs, cli/merge/afterMerge.mjs.
// Tested in: lib/__tests__/wiringApply.test.ts and __tests__/wiringApplyFlow.test.ts.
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
    const description = full.get(keyOf(x.file, x.text));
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

module.exports = { GUARD_LOG_FORMAT, parseGuardLog, guardStopLines, FORMS, codeSpans, parseEdit, applyEdit, fullDescriptions, planApply, secretFiles, commitMessage, guardLines };
