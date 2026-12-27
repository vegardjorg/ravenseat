// =============================================================
// startChecks.js: the checks before a task starts (roadmap 3c, PS-1..4, plans/drift-vurdering-2026-11-21.md).
//
// WHY: a task that is unclear about its files or its size costs a track, and the queue found out only at the merge (a
// drift WARNING) or never. These checks say it at `add` and again at `start` / `fill`, when it is still cheap to fix.
// Each one is a WARNING or a NOTE only: nothing here ever stops a task.
//
//   PS-1 missionPaths       the repo paths the title or mission names that are not in owned_files, shared_patch,
//                           hotspot_patch or reads. Only real paths: one with a folder and an extension, a folder or file
//                           that exists in the tree, or a bare file name that exists. Never a URL, an absolute path, a
//                           glob, "and/or" or other prose. One line per task, at most MAX_NAMED paths plus "and N more".
//                           OWN-1 (P3, plans/task-format-research-2026-12-06.md 2b: 2 real gaps in 27 flagged paths): a
//                           short path owned by suffix (lib/x.js for plugin/.../lib/x.js) is covered, a gitignored path
//                           (the caller's `ignored`) is skipped, and so are a "Source" paragraph, an inline "Do NOT
//                           touch" / "Read also" sentence and the ownership statement (PS-5 reads that one).
//   PS-5 ownershipProse     OWN-1 (P2): the mission's own ownership statement ("Owned files:", "Owns:", "Ownership:",
//                           a line or a heading) must agree with the fields. One line naming each path in it that
//                           owned_files / shared_patch / hotspot_patch does not cover and each phrase that is no path
//                           ("their tests", "the board UI files"). warn (default) at add and start; refuse stops add
//                           with the same text (ownershipProseErrors, a track's proposal excepted); off. Friction: a few
//                           seconds for the author to list paths they had to find anyway; both owner questions of
//                           06.12 were exactly this gap.
//   PS-2 emptyOwnership     a K, D or D+ task with no owned_files: nothing is promised, so the merge guard reports no
//                           drift and parallel tracks are not kept off its files.
//   PS-3 sizeNotSet         a D or D+ task without content_min. `add` stores null instead of 30 (the estimate still
//                           counts 30 for planning, queueLogic.estimate), and where the size is shown it says it is a guess.
//   PS-6 maxTaskMin         a task whose content_min is over the limit (default 180): one line suggesting a split. A
//                           big task is a long track that is hard to review and costly to redo; split, the parts can
//                           run in parallel and a failure costs one part. Full mode only (lite runs small tasks).
//   PS-7 criteriaClasses    a task of a listed class (default D and D+) with both acceptance and done_when empty and
//                           no no_criteria_reason (ravenseat add --no-criteria-reason "<why>"): nothing testable says
//                           when it is done, so "DONE" is the track's own word. [] turns it off. AC-1 (P4) widens it
//                           to a K task labelled visual, touching security (lib/criteriaLint.js AC5's words) or over
//                           60 content minutes: where 4 of 8 fix-round tasks in a user project had no criteria asked.
//   PS-4 ownerQuestionCount at `receive`: ownerQuestions=<n> on the RESULT line against the items under the report's
//                           owner question heading. A mismatch is a NOTE, so a question the count left out is still read.
//   PLAN-1 addChecks        at `add` and in `task-checks` (addCheckLines; AUDIT-1 and OWNED-PREFLIGHT-1 folded in), from
//                           the base branch's file list, no model: (a) every owned file exists on the base branch or is
//                           marked new (the task's new_files field, or "path (new)" in its text). A missing one with a
//                           likely meant file (the same specific name elsewhere, the same name in another case, the same
//                           stem with another extension) REFUSES the add with "did you mean"; a missing one without is a
//                           WARNING only, since it may be a new file. A new_files entry that exists is a WARNING, one not
//                           in owned_files refuses. (b) a NOTE naming the test file of an owned source file the task
//                           does not own. (c) owned files shared with a running, review or higher-ranked waiting task
//                           and no depends_on path between them: the ids and the ready depends_on fix. (d) a mission
//                           naming a temporary path (%TEMP%, AppData\Local\Temp, a scratchpad folder, /tmp/). (e) an
//                           efficiency task (title or label) without a before number, a script and a threshold (owner
//                           rule 10.12). (f) AC-1: the acceptance-criteria lint AC1-AC6 (lib/criteriaLint.js), one
//                           WARNING line per task, fixed (no setting). (g) TASKQ-ADD-1: for an orchestrator-written
//                           task (added_by) in full mode, strictAddErrors refuses no acceptance, a criterion naming no
//                           check, an unowned test file the mission names and a new file not in new_files; a guard
//                           task without a "never / must not / fails closed" criterion only warns (guardWordLine,
//                           TASKQ-HINTS-1, with splitLine and the mirror hint of lib/ownershipHints.js); callerHintLine (cli/add.mjs
//                           callerHints) names the unowned importers of an owned export the mission names. Friction: FR-67, two tasks with non-existent paths cost a track; 32 of 52 track
//                           question stops on 13.12 were a missing or wrong owned path.
//
// Settings: planChecks.addChecks (on by default) and .ownershipProse ("warn", "refuse" or "off"). PS-1..4, PS-6 (180
// minutes) and PS-7 (D and D+) are always on since SETTINGS-CUT-B2. Friction: one line per task at add and start,
// only when the check finds something.
//
// Pure logic: the caller passes `exists` (does a repo-relative path exist in the tree) and may pass `ignored` (is it
// gitignored). Used by cli/tasks.mjs (add),
// cli/run.mjs (start, fill) and cli/merge.mjs (receive). Tested in lib/__tests__/startChecks.test.ts.
// =============================================================
'use strict';

const G = require('./mergeGuard.js');
const { escapeRe } = require('./escapeRe.js');

/** At most this many paths are named on the PS-1 line (OWN-1: 3, so the real gap is not lost in a list). */
const MAX_NAMED = 3;
/** PS-5: the values of planChecks.ownershipProse; anything else is the first (warn). */
const OWNERSHIP_PROSE_MODES = Object.freeze(['warn', 'refuse', 'off']);
/** PS-5: at most this many unowned items are named on the line. */
const MAX_PROSE_NAMED = 8;
/** The classes whose empty owned_files is worth a warning (U is an investigation without code). */
const OWNERSHIP_CLASSES = new Set(['K', 'D', 'D+']);
/** The classes whose missing content_min is worth a warning (K defaults to 30 by design, U is fixed work). */
const SIZE_CLASSES = new Set(['D', 'D+']);
/** The word the size views use (lib/queueProposals.js SIZE_NOT_SET says the same). */
const SIZE_NOT_SET = 'size not set';
/** PS-6: the content minutes a task may have before the split line (three hours of work is already a long track). */
const MAX_TASK_MIN = 180;
/** PS-7: the classes whose missing success criteria are worth a line (K is often a small fix whose diff says enough). */
const CRITERIA_CLASSES = Object.freeze(['D', 'D+']);

/**
 * The checks' setup. PS-1, PS-2, PS-3, PS-4, PS-6 and PS-7 are fixed since SETTINGS-CUT-B2 (planChecks.missionPaths,
 * .emptyOwnership, .sizeNotSet, .ownerQuestionCount, .maxTaskMin and .criteriaClasses in lib/queueConfig.js
 * RETIRED_SETTINGS): a leftover value changes nothing. The callers keep the same shape.
 */
function setup(config) {
  const own = config?.planChecks && typeof config.planChecks === 'object' ? config.planChecks : {};
  return {
    missionPaths: true,
    emptyOwnership: true,
    sizeNotSet: true,
    ownerQuestionCount: true,
    // PLAN-1: the checks at add and in `task-checks` (addCheckLines). Off: no refusal and no line from them.
    addChecks: own.addChecks !== false,
    maxTaskMin: MAX_TASK_MIN,
    criteriaClasses: [...CRITERIA_CLASSES],
    // PS-5: warn, refuse or off; anything else is warn.
    ownershipProse: OWNERSHIP_PROSE_MODES.includes(own.ownershipProse) ? own.ownershipProse : OWNERSHIP_PROSE_MODES[0],
  };
}

const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');

/**
 * One token from the text as a repo path, or null. `exists` is asked for the path without a trailing slash.
 * A path must have a folder and an extension, or exist in the tree (a bare name only when it exists).
 */
function asPath(raw, exists) {
  // Quotes, brackets and the punctuation that ends a sentence are not part of the path.
  let s = String(raw).replace(/^[`'"([{<]+/, '').replace(/[`'")\]}>,;:!?.]+$/, '');
  if (!s || s.length > 200) return null;
  if (/:\/\/|^www\./i.test(s) || /^[a-z]:/i.test(s) || /^[/~]/.test(s) || s.startsWith('..')) return null;
  if (/[*?<>|"'`$%&=@#]/.test(s)) return null;
  s = norm(s);
  if (!/^[\w.\-/]+$/.test(s) || !/[A-Za-z]/.test(s)) return null;
  const parts = s.replace(/\/$/, '').split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) return null;
  // A domain as the first folder (example.com/a.js) is a link without its scheme.
  if (parts.length > 1 && /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(parts[0]) && !parts[0].startsWith('.')) return null;
  const last = parts[parts.length - 1];
  const hasExt = /^[^.].*\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(last) || /^\.[A-Za-z]/.test(last);
  const bare = s.replace(/\/$/, '');
  if (parts.length > 1 && hasExt) return s;
  return exists(bare) ? s : null;
}

/** Is the path covered by the task's own lists (owned, shared, hotspot patch, reads)? */
function covered(p, lists) {
  if (!lists.length) return false;
  if (G.inList(p, lists)) return true;
  const bare = p.replace(/\/$/, '').toLowerCase();
  return lists.some((x) => {
    const e = norm(x).replace(/\/$/, '').toLowerCase();
    // The same folder with or without its slash, a path under an owned folder written without one ("lib/x"), and a
    // named folder that holds an owned path ("work in docs/" while owning docs/queue.md).
    return e === bare || bare.startsWith(`${e}/`) || e.startsWith(`${bare}/`);
  });
}

/**
 * OWN-1 (P3): is the path the short form of a listed one? `lib/x.js` or `x.js` for `plugin/scripts/lib/x.js`, and a
 * path under the tail of a listed folder (`lib/y.js` for `plugin/scripts/lib/`). A glob is compared as text.
 */
function suffixCovered(p, lists) {
  const bare = norm(p).replace(/\/$/, '').toLowerCase();
  if (!bare) return false;
  return lists.some((x) => {
    const raw = norm(x).toLowerCase();
    const e = raw.replace(/\/$/, '');
    if (!e) return false;
    if (e === bare || e.endsWith(`/${bare}`)) return true;
    if (!raw.endsWith('/')) return false;
    const segs = e.split('/');
    return segs.some((_, i) => bare.startsWith(`${segs.slice(i).join('/')}/`));
  });
}

/**
 * The index just past the sentence that starts at `from`: a "." (or "!" / "?") outside brackets followed by white
 * space or the end, or a blank line, or a markdown heading line. A dot inside a path (lib/x.js) never ends it.
 */
function sentenceEnd(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    else if (c === '\n') {
      const rest = text.slice(i + 1);
      if (/^[ \t]*(\r?\n|$)/.test(rest) || MD_HEADING.test(rest)) return i;
    } else if (depth === 0 && /[.!?]/.test(c) && (i + 1 >= text.length || /\s/.test(text[i + 1]))) return i + 1;
  }
  return text.length;
}

/**
 * OWN-1 (P3): an inline "Do NOT touch ..." / "Read also ..." sentence (not only the heading or label line
 * LISTED_HEADING finds) names paths on purpose, so its sentence is dropped. The lookahead stands in for \b after "rør".
 */
const INLINE_LISTED = /(^|[^\p{L}])(do not touch|read also|les også|ikke rør)(?=[\s:*_.,`]|$)/giu;

function withoutInlineListed(text) {
  let s = String(text ?? '');
  for (let guard = 0; guard < 100; guard++) {
    INLINE_LISTED.lastIndex = 0;
    const m = INLINE_LISTED.exec(s);
    if (!m) break;
    const start = m.index + m[1].length;
    s = s.slice(0, start) + s.slice(sentenceEnd(s, start));
  }
  return s;
}

/** OWN-1 (P3): a paragraph that starts with "Source" / "Sources" (the gitignored notes a mission points to) is dropped. */
const SOURCE_PARAGRAPH = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?\s*sources?\b/i;

function withoutSourceParagraphs(text) {
  const out = [];
  let skip = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim() || MD_HEADING.test(line)) skip = false;
    if (!skip && SOURCE_PARAGRAPH.test(line)) skip = true;
    if (!skip) out.push(line);
  }
  return out.join('\n');
}

/**
 * PS-5: the label of an ownership statement, at the start of a line or a sentence: "Owned files:", "Owns:",
 * "Ownership:", "Owned:" (bold, a list mark or a heading around it is fine). As a markdown heading without a colon
 * ("## Ownership") its section runs to the next heading.
 */
const OWNERSHIP_LABEL = /(^|[.!?][ \t]+|\n)[ \t]*(?:[-*+][ \t]+)?(?:\*\*|__)?(owned files|owns|ownership|owned)(?:\*\*|__)?[ \t]*:(?:\*\*|__)?/gi;
const OWNERSHIP_HEADING = /^[ \t]*#{1,6}[ \t]+(?:owned files|ownership|owns)[ \t]*:?[ \t]*$/i;

/**
 * PS-5: the ownership statements of a mission as { start, end, body } (start/end in `text`), in order. A label line's
 * statement runs to the end of its sentence (sentenceEnd), a heading's section to the next markdown heading.
 */
function ownershipStatements(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  const out = [];
  // The heading form.
  const lines = s.split('\n');
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    if (OWNERSHIP_HEADING.test(lines[i])) {
      const bodyStart = at + lines[i].length + 1;
      let end = bodyStart;
      for (let j = i + 1; j < lines.length && !MD_HEADING.test(lines[j]); j++) end += lines[j].length + 1;
      end = Math.min(end, s.length);
      out.push({ start: at, end, body: s.slice(bodyStart, end) });
    }
    at += lines[i].length + 1;
  }
  // The label form.
  OWNERSHIP_LABEL.lastIndex = 0;
  for (let m = OWNERSHIP_LABEL.exec(s); m; m = OWNERSHIP_LABEL.exec(s)) {
    const start = m.index + m[1].length;
    const bodyStart = m.index + m[0].length;
    if (out.some((o) => start >= o.start && start < o.end)) continue;
    const end = sentenceEnd(s, bodyStart);
    out.push({ start, end, body: s.slice(bodyStart, end) });
    OWNERSHIP_LABEL.lastIndex = Math.max(end, bodyStart);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The text without its ownership statements (PS-1 leaves those to PS-5). */
function withoutOwnershipStatements(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  let out = '';
  let from = 0;
  for (const o of ownershipStatements(s)) {
    if (o.start < from) continue;
    out += `${s.slice(from, o.start)}\n`;
    from = o.end;
  }
  return out + s.slice(from);
}

/** The text with every bracketed remark removed: "(only the unlinked-reason part)" qualifies, it names no file. */
function withoutBrackets(text) {
  let depth = 0;
  let out = '';
  for (const c of String(text ?? '')) {
    if (c === '(') depth++;
    else if (c === ')' && depth > 0) depth--;
    else if (!depth) out += c;
  }
  return out;
}

/** One token of an ownership statement as a path or glob (`hook-time*.mjs`), or null. Prose and URLs are not paths. */
function ownedToken(raw) {
  const s = norm(String(raw).replace(/^[`'"([{<]+/, '').replace(/[`'")\]}>,;:!.]+$/, ''));
  if (!s || s.length > 200 || /:\/\/|^www\./i.test(s)) return null;
  if (!/^[\w.\-/*?]+$/.test(s) || !/[A-Za-z]/.test(s)) return null;
  const parts = s.replace(/\/$/, '').split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) return null;
  const last = parts[parts.length - 1];
  const hasExt = /\.[A-Za-z*][A-Za-z0-9*]{0,7}$/.test(last) && !/^\.+$/.test(last);
  if (hasExt || (parts.length > 1 && s.includes('/')) || s.endsWith('/')) return s;
  return null;
}

/**
 * PS-5: what the mission's ownership statements name that the task's fields do not cover: { paths, phrases }, each in
 * the order it appears. An item (split on commas, semicolons and "and") with a path is judged by its paths; an item
 * without one is a phrase ("their tests"), since only a path can be owned. Bracketed remarks are qualifiers.
 */
function ownershipProse(task) {
  const lists = [...(task?.owned_files ?? []), ...(task?.shared_patch ?? []), ...(task?.hotspot_patch ?? [])]
    .map(norm)
    .filter(Boolean);
  const paths = [];
  const phrases = [];
  const seen = new Set();
  const add = (list, x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    list.push(x);
  };
  for (const st of ownershipStatements(task?.mission ?? '')) {
    // Bold marks go ("__" stays, it is part of names like __tests__); a list item is an item of its own.
    const body = withoutBrackets(st.body)
      .replace(/\*\*/g, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ', ')
      .replace(/\s+/g, ' ');
    for (let item of body.split(/[,;]|\s+and\s+|\s\.\.\.(?=\s|$)/i)) {
      item = item.replace(/\.\.\.$/, '').replace(/^\s*(?:and|or)\s+/i, '').replace(/[\s.:]+$/, '').trim();
      if (!item || !/[A-Za-z]/.test(item)) continue;
      const found = item.split(/\s+/).map(ownedToken).filter(Boolean);
      if (found.length) {
        for (const p of found) if (!covered(p, lists) && !suffixCovered(p, lists)) add(paths, p);
      } else add(phrases, item.replace(/`/g, ''));
    }
  }
  return { paths, phrases };
}

/** The PS-5 text without the WARNING prefix (add's refusal uses it as is), or null when the statement agrees. */
function ownershipProseText(task, { ravenseat = 'ravenseat' } = {}) {
  const { paths, phrases } = ownershipProse(task);
  const items = [...paths, ...phrases.map((x) => `"${x}"`)];
  if (!items.length) return null;
  const named = items.slice(0, MAX_PROSE_NAMED).join(', ');
  const more = items.length > MAX_PROSE_NAMED ? ` and ${items.length - MAX_PROSE_NAMED} more` : '';
  return (
    `the mission's ownership text names what owned_files does not hold: ${named}${more}. Name the exact paths in ` +
    `owned_files (${ravenseat} edit ${task.id} --files <files>) or take them out of the text: the track gets its files ` +
    'from the field, never from the prose.'
  );
}

/** The PS-5 WARNING line, or null. */
function ownershipProseLine(task, o = {}) {
  const body = ownershipProseText(task, o);
  return body ? `WARNING: ${task.id}: ${body}` : null;
}

/**
 * PS-5 at add: with planChecks.ownershipProse "refuse", the text as one error (add says "Nothing added"); [] in warn
 * or off mode, in lite mode (no ownership) and when the statement agrees. The caller leaves a track's proposal out.
 * @param {object} task the mission as text
 */
function ownershipProseErrors(task, { config = {}, lite = false, ravenseat = 'ravenseat' } = {}) {
  if (lite || setup(config).ownershipProse !== 'refuse') return [];
  const body = ownershipProseText(task, { ravenseat });
  return body ? [`${body} (planChecks.ownershipProse is refuse)`] : [];
}

/**
 * A heading whose paths are named on purpose (IN-10 #33/#49): "Read also" / "Les også" (to read) and "Do NOT touch" /
 * "Ikke rør" (to keep off). As a markdown heading, or a line that starts with the label (bold or plain). A lookahead
 * instead of \b, since \b does not see the end of "også" or "rør".
 */
const LISTED_HEADING = /^\s*(#{1,6}\s+)?(?:\*\*|__)?\s*(?:read also|les også|do not touch|ikke rør)(?=[\s:*_.]|$)/i;
const MD_HEADING = /^\s*#{1,6}\s/;

/**
 * The mission without the sections under a LISTED_HEADING, so PS-1 does not warn about the paths the mission template
 * asks to be named there. Friction: none, it only drops warnings that said "Only mentioned: nothing to do". A markdown
 * heading's section runs to the next markdown heading; a label line's paragraph runs to the next blank line.
 */
function withoutListedSections(text) {
  const out = [];
  let skip = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(LISTED_HEADING);
    if (m) {
      skip = m[1] ? 'section' : 'paragraph';
      continue;
    }
    if (skip === 'section' && MD_HEADING.test(line)) skip = null;
    else if (skip === 'paragraph' && (!line.trim() || MD_HEADING.test(line))) skip = null;
    if (!skip) out.push(line);
  }
  return out.join('\n');
}

/**
 * PS-1: the repo paths the title or mission names that the task does not own, share or read, in the order they appear.
 * Paths under a "Read also" or "Do NOT touch" heading are left out (withoutListedSections), and (OWN-1) those in such
 * an inline sentence, in a "Source" paragraph, in a gitignored place (`ignored`), owned by suffix, and with
 * `withoutOwnership` those in the ownership statement (PS-5 names them).
 * @param {object} task `mission` is the text (the caller reads a mission file first)
 * @param {{ exists: (p: string) => boolean, ignored?: (p: string) => boolean, skip?: string[], withoutOwnership?: boolean }} o
 * @returns {string[]}
 */
function missionPaths(task, { exists = () => false, ignored = () => false, skip = [], withoutOwnership = false } = {}) {
  let mission = withoutSourceParagraphs(withoutListedSections(task?.mission ?? ''));
  if (withoutOwnership) mission = withoutOwnershipStatements(mission);
  const text = `${task?.title ?? ''}\n${withoutInlineListed(mission)}`;
  const lists = [
    ...(task?.owned_files ?? []),
    ...(task?.shared_patch ?? []),
    ...(task?.hotspot_patch ?? []),
    ...(task?.reads ?? []),
  ]
    .map(norm)
    .filter(Boolean);
  const skipped = new Set(skip.map((x) => norm(x).toLowerCase()));
  const out = [];
  const seen = new Set();
  for (const raw of text.split(/[\s,]+/)) {
    const p = asPath(raw, exists);
    if (!p) continue;
    const key = p.toLowerCase();
    if (seen.has(key) || skipped.has(key)) continue;
    seen.add(key);
    if (covered(p, lists) || suffixCovered(p, lists)) continue;
    let gone = false;
    try {
      gone = ignored(p.replace(/\/$/, '')) === true;
    } catch {
      gone = false; // error-ignored: an unanswered question keeps the path, the line is a warning only
    }
    if (!gone) out.push(p);
  }
  return out;
}

/** The PS-1 line for a task, or null when nothing is named. */
function missionPathLine(task, paths, { ravenseat = 'ravenseat' } = {}) {
  if (!paths?.length) return null;
  const named = paths.slice(0, MAX_NAMED).join(', ');
  const more = paths.length > MAX_NAMED ? ` and ${paths.length - MAX_NAMED} more` : '';
  return (
    `WARNING: ${task.id}: the mission names ${paths.length === 1 ? 'a path' : 'paths'} the task does not own, share or read: ` +
    `${named}${more}. If the track is to change ${paths.length === 1 ? 'it' : 'them'}, add ${paths.length === 1 ? 'it' : 'them'} ` +
    `(${ravenseat} edit ${task.id} --files <files>, or reads / shared_patch); a change there is otherwise drift at the merge. ` +
    'Only mentioned: nothing to do.'
  );
}

/**
 * Is `s` (no trailing "/") a folder the protected lists name: an entry is `s/` itself or lies below it? Floor
 * (lib/mergeGuard.js CORE_PROTECTED) and list, compared without case; a glob entry never counts.
 */
function isFolderEntry(s, list) {
  const G = require('./mergeGuard.js');
  const dir = `${norm(s).toLowerCase()}/`;
  return [...G.CORE_PROTECTED, ...(list ?? [])].some((e) => {
    const n = norm(e).toLowerCase();
    return !/[*?]/.test(n) && n.startsWith(dir);
  });
}

/** OWN-ADDQ: the id of a task's ownership question (the same id receive's OWNER line and lib/questionActions.js use). */
const filesQuestionId = (id) => `Q-${id}-FILES`;
/** OWN-ADDQ: the two options; the first carries the action that adds the files. */
const FILES_CHOICES = Object.freeze(['Add the files', 'Leave them out']);

/**
 * OWN-ADDQ: the protected paths the title, mission or done_when names that the task does not own, share, patch or read,
 * in canonical repo-relative form (at most questionActions.ACTION_MAX_FILES). The same reading as PS-1 (missionPaths:
 * "Read also" / "Do NOT touch" / "Source" text left out), except that a bare protected name (package.json, CLAUDE.md)
 * counts as a path. Pure: `exists` / `ignored` as for missionPaths.
 * @returns {string[]}
 */
function protectedNamedPaths(task, protectedPaths, { exists = () => false, ignored = () => false, skip = [] } = {}) {
  const OFA = require('./ownedFilesAdd.js');
  const { ACTION_MAX_FILES } = require('./questionActions.js');
  const list = Array.isArray(protectedPaths) ? protectedPaths : [];
  // A folder named without its "/" (".claude", "scripts/orchestrator") is also tried as the folder entry "x/" in the
  // list; asPath strips the slash, so a folder entry never matched (audit 11.12).
  const prot = (p) => {
    const n = norm(p);
    return OFA.isProtected(n, list) || (!n.endsWith('/') && OFA.isProtected(`${n}/`, list));
  };
  const doneWhen = typeof task?.done_when === 'string' ? task.done_when : '';
  // done_when first: a "Do NOT touch" section at the end of the mission would otherwise swallow it.
  const mission = [doneWhen, task?.mission ?? ''].filter(Boolean).join('\n\n');
  const paths = missionPaths({ ...task, mission }, { exists: (p) => prot(p) || exists(p), ignored, skip });
  const out = [];
  for (const p of paths) {
    const s = OFA.splitFiles(p)[0];
    // GRANT-FILTER-1 (5): files only. A folder word ("Plugin", "plugin/", "tests", "docs", "migrations",
    // "scripts/orchestrator") is protected only in its folder form, and never becomes an owned-files question for a
    // whole folder; the track adds the files it needs (lib/grantDecision.js decides each one).
    if (!s || s.endsWith('/') || OFA.pathError(s) || !OFA.isProtected(s, list)) continue;
    // A name without an extension that is itself a protected folder entry, or the folder above one
    // ("scripts/orchestrator" for "scripts/orchestrator/"), is a folder too. An extensionless FILE inside a protected
    // folder (.husky/pre-commit, .github/CODEOWNERS) is no folder entry and stays a question (GRANT-FILTER-1 review L2).
    if (!s.split('/').pop().includes('.') && isFolderEntry(s, list)) continue;
    if (!out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, ACTION_MAX_FILES);
}

/**
 * GRANT-TIER-1: is a named path a word, not a file? Not there (`exists` false) and no plausible new file: its last part
 * has no file extension and is no dotfile ("Gemfile" in a repo without one, "scripts/foo" that is not a folder, a
 * capitalised word). Such a word gets a NOTE at add, never a question.
 */
function notAFile(p, exists = () => false) {
  const s = norm(p).replace(/\/$/, '');
  if (!s) return true;
  let there = false;
  try {
    there = exists(s) === true;
  } catch {
    there = false; // error-ignored: an unanswered probe reads as "not there"; the path still needs a file extension
  }
  if (there) return false;
  const last = s.split('/').pop();
  return !(/^[^.].*\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(last) || /^\.[A-Za-z]/.test(last));
}

/**
 * GRANT-TIER-1: protectedNamedPaths split into the files and the words that are no file (notAFile). Pure.
 * @returns {{ files: string[], words: string[] }}
 */
function splitNotFiles(paths, exists = () => false) {
  const out = { files: [], words: [] };
  for (const p of paths ?? []) (notAFile(p, exists) ? out.words : out.files).push(p);
  return out;
}

/**
 * GRANT-FILTER-1: the named protected files that still need the owner (lib/grantDecision.js decides `ask`), for the
 * start and fill question. A file the decision grants is the track's to add (edit --add-files grants it, logged); a
 * refused one (a hotspot, another active task's file) never becomes a question. Pure.
 * @param {object} task
 * @param {string[]} files protectedNamedPaths
 * @param {{ config?: object, tasks?: object[], isHotspot?: (p: string) => boolean }} o
 * @returns {string[]}
 */
function filesNeedingOwner(task, files, { config = {}, tasks = [], isHotspot } = {}) {
  const GD = require('./grantDecision.js');
  return GD.splitNamed(task, files, { config, tasks, isHotspot, protectedPaths: config?.protectedPaths }).ask;
}

/**
 * OWN-ADDQ fix round 1 (M1): a sentence that forbids a change ("do not edit X", "never touch X", "X must not change",
 * "leave X alone", "without touching X"). Such a sentence names the path to keep it OUT of the track, so the question
 * must not recommend adding it. Wide on purpose: a false hit only flips the recommendation, the owner still decides.
 */
const FORBIDS =
  /(^|[^\p{L}])(do not|don't|dont|does not|doesn't|never|must not|mustn't|should not|shouldn't|may not|cannot|can't|not allowed|not to|without (?:changing|editing|touching|modifying)|leave\b.*\b(?:alone|untouched|as is)|ikke)(?=[^\p{L}]|$)/iu;

/** A path or file name, with its `:line`, for DESCRIBES. A folder ends in "/", so "refusal/zap" is no path. */
const PATH_TOKEN = '[`\'"]?(?:[\\w@.-]+/)*(?:[\\w@-]*(?:\\.[\\w-]+)+|[\\w@.-]+/)[`\'"]?(?::\\d+(?:-\\d+)?)?';
const PLAIN_WORD = "[\\p{L}\\p{N}][\\p{L}\\p{N}'_-]*";
/** What a plain sentence is about: a path, or "the new refusal". */
const THING = `(?:(?:(?:the|a|an|any|this|its) )?${PATH_TOKEN}|(?:the|a|an|any|this|its) (?:${PLAIN_WORD} )?${PLAIN_WORD})`;
/**
 * ASK-LESS-1 (owner 24.12): "do not name|mention|show|print" is about what a text says, not about changing a file. The whole
 * sentence must have this form: such a word, the thing, at most two places ("in the log") and the end. Before it only a
 * path, or one plain order to change something ("Fix the refusal text: X:24, do not name the new refusal."). Everything
 * else keeps the ban, so no list of joining words (/, |, so, while) or of words that freeze a file ("keep X unchanged, do
 * not name it") has to be complete. The end is one group, `tail`, where CHANGES is looked for too.
 */
const DESCRIBES = new RegExp(
  `^(?:(?:[-*+]|\\d+[.)]) )?(?:(?:fix|change|edit|update) ${THING}(?: (?:in|on|of) ${THING}){0,2}(?:[:,;]|,? and)? )?(?:${PATH_TOKEN}[:,;]? )?` +
    `(?:do not|don't|dont) (?:name|mention|show|print) (?<tail>(?:${THING}|${PLAIN_WORD})(?: (?:in|on|of) (?:${THING}|${PLAIN_WORD})){0,2}[.!?]?)$`,
  'iu',
);
/**
 * The words for changing a file, by their start (own: owned, ownership). One of them after DESCRIBES in the same sentence
 * keeps it a ban. Wide on purpose: a word too many costs one question. "to" and "into" are for "do not print to X".
 */
const CHANGES =
  /(?<!\p{L})(?:(?:re|over|un)-?)?(?:chang|edit|touch|modif|own|add|delet|remov|renam|mov|writ|wrot|replac|format|updat|alter|patch|fix|creat|refactor|revert|mutat|work|adjust|tweak|expand|extend|shorten|trim|cut|drop|insert|append|prepend|swap|stor|set|commit|merg|sav|stag|mak|put|clean|clear|correct|improv|convert|migrat|generat|cop[iy]|truncat|sort|tid[iy]|simplif|split|extract|bump|link|loosen|weaken|strip|eras|wip|empt|disabl|(?:in|on)?to(?!\p{L})|endr|rør|skriv|slett|flytt|fjern|legg|rediger|oppdater)\p{L}*/iu;

/** Words that say a file stays as it is, without a "not". */
const FROZEN = /(?<!\p{L})(?:frozen|freeze|hands off|off[- ]limits|unchanged|untouched|read[- ]only|as (?:it is|they are|is))(?!\p{L})/iu;
/**
 * What such a sentence says about the list under it: "these files", "the following", or nothing more ("Do not touch").
 * "below the root" is a place, and in "These commands do not write files" the word goes with something else.
 */
const POINTS_DOWN =
  /(?<!\p{L})(?:these|those|following|below(?! (?:the|a|an|its|this|that)(?!\p{L}))|disse|følgende|nedenfor)(?!\p{L})|^(?:hands off|(?:do not|don't|dont|never|ikke) \p{L}+)[.!]?$/iu;
/** Only a program is such a something else, and only when it does it to files or output ("The following tests cannot change before the release" is a rule). */
const OTHER_SUBJECT =
  /^(?:these|those|(?:the )?following) (?:scripts|commands|tools|tests) (?:do not|don't|dont|never|cannot|can't) (?!be )\p{L}+ (?:(?:any|the) )?(?:files?|folders?|output)(?!\p{L})/iu;
/**
 * A bare word for files does not point at the list ("The command does not write files"), unless the sentence starts as an
 * order ("Do not touch the files") or is about them ("Frozen files", "The files must not be changed").
 */
const FILE_WORDS = /(?<!\p{L})(?:them|files?|paths?|folders?|anything (?:here|below)|dem|fil(?:en|er|ene)?|mapp(?:e|en|er|ene)|sti(?:en|er|ene)?)(?!\p{L})/iu;
const ORDERS =
  /^(?:(?:so|and|but|also|then|please|vennligst),? )*(?:do not|don't|dont|never|ikke|leave|hands off|you (?:must not|mustn't|should not|shouldn't|may not|cannot|can't)|(?:take care|be careful|be sure|make sure|remember) not to|(?:make sure|be sure) (?:that )?you (?:do not|don't)|du (?:må|skal|kan) ikke)(?!\p{L})/iu;
const KEEPS = /^(?:please )?(?:keep|freeze)(?!\p{L})/iu;
const ABOUT_FILES = /^(?:(?:the|all|any|our) )?(?:[\p{L}\p{N}-]+ )?(?:files?|paths?|folders?)(?!\p{L})/iu;
/** What happens to files that have not changed ("Unchanged files are skipped"): the word describes them, it is no order. */
const SKIPS_UNCHANGED = /^(?:(?:the|all|any) )?(?:unchanged|untouched) (?:files?|paths?|folders?) (?:are|is) (?:skipped|ignored|omitted|left out|not (?:listed|shown|printed|counted|read))[.!]?$/iu;
/**
 * What a program does with the files it reads ("The script reads these files and does not edit them"). The verb stands right
 * after the program and is one of three: who owns or keeps the files ("The test team owns these files and ...") is a rule.
 */
const READS_THEM =
  /^(?:the|this|that|its|our|an?) (?:script|command|tool|test) (?:reads|uses|scans) [^,;:]*(?<= )(?:and|but) (?:does not|doesn't) \p{L}+ them[.!]?$/iu;
/** An order later in the sentence, after its reason: "The files are shared, so do not touch them", "...; please never edit them". */
const LATER_ORDER = /(?:[;:]|(?<!\p{L})(?:so|therefore|thus|hence)(?!\p{L}),?) (?:please )?(?:do not|don't|dont|never|you (?:must not|mustn't|should not|shouldn't|may not|cannot|can't))(?!\p{L})(?<rest>.*)$/iu;
/** The files are what may not be changed: "The files must not be changed", "Files not to touch", "The files cannot be changed". */
const FILES_ARE_FIXED = /(?<!\p{L})(?:(?:must|should|may) not|mustn't|shouldn't|not allowed|not to|(?:cannot|can't|can not) be)(?!\p{L})/iu;
/**
 * Does a sentence without a colon freeze the files listed under it ("Do not touch these files", "Leave these alone",
 * "Frozen files")? Not one that only describes ("Do not name these in the log"): a ban word must go with a word for
 * changing a file, and the sentence must point at the list. `sentence` is the whole one, with single spaces. Pure.
 */
function freezesList(sentence) {
  const points = POINTS_DOWN.test(sentence);
  const files = FILE_WORDS.test(sentence);
  const order = ORDERS.test(sentence);
  const about = ABOUT_FILES.test(sentence);
  if (SKIPS_UNCHANGED.test(sentence) || READS_THEM.test(sentence)) return false;
  if (FROZEN.test(sentence) || /(?<!\p{L})leave\b.*\balone(?!\p{L})/iu.test(sentence)) {
    if (points || (files && (order || about || KEEPS.test(sentence)))) return true;
  }
  if (!FORBIDS.test(sentence) || !CHANGES.test(sentence) || DESCRIBES.test(sentence)) return false;
  if (points) return !OTHER_SUBJECT.test(sentence);
  const later = LATER_ORDER.exec(sentence);
  return files && (order || (about && (FILES_ARE_FIXED.test(sentence) || !!later)) || /(?<!\p{L})them(?!\p{L})/iu.test(later?.groups.rest ?? ''));
}

/**
 * The sentences of a mission text, each with whether it forbids a change (FORBIDS). Split at a line break or at ". " /
 * "! " / "? " (a dot inside a path has no white space after it). A sentence wrapped over several lines is one per line,
 * as before, but DESCRIBES must fit all of it: from the end mark, empty line or list item before it to the next one, and
 * no line that ends in ":", heading or bold line may stand above it, nor, above its list, a sentence that freezes the list.
 * `strict`: every FORBIDS word is a ban, also "do not name X". `describes`: the sentence has such a word and is no ban, so
 * it is no plain sentence about the file either. Pure.
 * @returns {{ line: string, ban: boolean, describes?: boolean }[]}
 */
function banSentences(text, { strict = false } = {}) {
  // The dot of a list number ("2. Change X", "## 2. Frozen files") ends no sentence.
  const lines = String(text ?? '').split(/\r?\n|(?<=[.!?])(?<!^[ \t]*(?:#{1,6}[ \t]+)?\d+\.)\s+/m);
  const isItem = (l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l);
  // Does the sentence go on from line n to the next one?
  const goesOn = (n) => !/[.!?]\s*$/.test(lines[n]) && !!lines[n].trim() && !!lines[n + 1]?.trim() && !isItem(lines[n + 1]);
  // Can the line freeze what stands under it ("Keep these unchanged:", "## Frozen files", also underlined, "**Hands off**")?
  // Every heading counts, whatever its words: a list of the words that freeze a file is never complete.
  // A line of = or - underlines a heading only with text right above it; else it is a rule between two parts.
  const isUnderline = (n) => /^\s*(?:=+|-{2,})\s*$/.test(lines[n]) && !!lines[n - 1]?.trim();
  const isLead = (n) => /:\s*$/.test(lines[n]) || MD_HEADING.test(lines[n]) || isUnderline(n) || /^\s*(\*\*|__)\S.*\1[.!?]?\s*$/.test(lines[n]);
  // A rule between two parts (---, ===, ***, ___) is no text: what stands above it still reaches what stands below it.
  const isRule = (l) => /^\s*([-=*_])(?:\s*\1){2,}\s*$/.test(l);
  // Is line n in a list, as an item or as the text that goes on under one?
  const inList = (n) => {
    for (let k = n; k >= 0 && lines[k].trim() && !isRule(lines[k]); k -= 1) if (isItem(lines[k])) return true;
    return false;
  };
  // Does line n stand under such a line? For a list item, the one above its list, and there a plain sentence that freezes
  // the files under it counts too ("Do not touch these files"), read whole when it stands on several lines.
  const isText = (k) => lines[k].trim() !== '' && !isRule(lines[k]);
  const joins = (k) => goesOn(k) && isText(k) && isText(k + 1) && !isLead(k);
  const freezes = new Map();
  const freezesAt = (k) => {
    if (freezes.has(k)) return freezes.get(k);
    let [start, end] = [k, k];
    while (start > 0 && joins(start - 1)) start -= 1;
    while (joins(end)) end += 1;
    const answer = freezesList(lines.slice(start, end + 1).join(' ').replace(/\s+/g, ' ').trim());
    for (let i = start; i <= end; i += 1) freezes.set(i, answer);
    return answer;
  };
  // For a list item, an empty line with other text after it, also after a rule, ends the reach of what stands above. A rule
  // alone does not: "## Frozen files", a rule and a line of text right above the list still freeze it.
  const endsReach = (k, n) => {
    if (lines[k].trim()) return false;
    let next = k + 1;
    while (next < n && isRule(lines[next])) next += 1;
    return next < n && isText(next) && !isItem(lines[next]);
  };
  const introduced = (n) => {
    const item = isItem(lines[n]);
    for (let k = n - 1; k >= 0; k -= 1) {
      if (isLead(k) || (item && isText(k) && freezesAt(k) && !inList(k))) return true;
      if (item ? endsReach(k, n) : isText(k)) return false;
    }
    return false;
  };
  return lines.map((line, i) => {
    if (strict || !FORBIDS.test(line)) return { line, ban: FORBIDS.test(line) };
    let [start, end] = [i, i];
    while (start > 0 && goesOn(start - 1)) start -= 1;
    while (goesOn(end)) end += 1;
    const tail = DESCRIBES.exec(lines.slice(start, end + 1).join(' ').replace(/\s+/g, ' ').trim())?.groups.tail;
    const describes = tail !== undefined && !CHANGES.test(tail) && !introduced(start);
    return { line, ban: !describes, describes };
  });
}

/**
 * OWN-ADDQ (M1): the files of `files` that the title, mission or done_when names ONLY in a sentence that forbids a
 * change (banSentences). A path also named in a plain sentence is not forbidden. Pure.
 * @param {{ strict?: boolean }} o strict: for a caller to whom being named is a reason to grant or recommend the file. A
 *   sentence that only describes it is no ban, but no such reason either ("do not print .env").
 * @returns {string[]}
 */
function forbiddenPaths(task, files, { strict = false } = {}) {
  const doneWhen = typeof task?.done_when === 'string' ? task.done_when : '';
  // An empty line between them: a title without an end mark is no start of the mission's first sentence.
  const text = [task?.title ?? '', doneWhen, task?.mission ?? ''].join('\n\n').replace(/\\/g, '/');
  const sentences = banSentences(text, { strict });
  const out = [];
  for (const f of files ?? []) {
    const folder = String(f).endsWith('/');
    const key = String(f).replace(/\/$/, '').toLowerCase();
    // Whole path tokens, as lib/autoAgreed.js missionNames reads them (GRANT-FILTER-1 review L2, a parser
    // differential): apps/x.js is not named by apps/x.json. A longer form (plugin/lib/x.js for lib/x.js) still names
    // it, a sentence's closing dot is no part of the path, and a folder key also matches a path below it.
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![\\w.-])${esc}(?![\\w${folder ? '' : '/'}-]|\\.[\\w])`, 'i');
    const hits = sentences.filter((x) => re.test(x.line));
    // A sentence that only describes the file lifts no ban another sentence gives.
    if (hits.some((x) => x.ban) && hits.every((x) => x.ban || x.describes)) out.push(f);
  }
  return out;
}

/**
 * OWN-ADDQ: the owner question for the protected paths a task names without owning them, ready for setQuestion
 * (the card: text, category, context, if_yes, if_no, recommendation, choices) plus the `actions` cli/owner.mjs writes
 * (option 1 adds the files, so resolve --choice 1 --by owner applies it). Null when `files` is empty. Pure.
 * M1: when the task text names any of the files only in a sentence that forbids a change (forbiddenPaths), the
 * recommendation is "Leave them out" and the context says which; option 1 still carries the add action.
 * @param {object} task `mission` is the text (the caller reads a mission file first)
 * @returns {{ id: string, question: object, actions: object, forbidden: string[] } | null}
 */
function filesQuestion(task, files) {
  if (!task?.id || !files?.length) return null;
  const id = task.id;
  const list = files.join(', ');
  const forbidden = forbiddenPaths(task, files, { strict: true });
  const adds = `${id} owns them and can start; the answer adds them, no second command.`;
  const leaves = `They stay unowned and ${id} starts without them; the merge stops on any change there.`;
  const why = forbidden.length
    ? ` The mission names ${forbidden.join(', ')} only in a sentence that forbids changing ${forbidden.length === 1 ? 'it' : 'them'}, so the recommendation is to leave them out.`
    : '';
  return {
    id: filesQuestionId(id),
    question: {
      type: 'question',
      text: `Add ${files.length} protected path(s) to ${id}'s owned_files: ${list}?`,
      category: 'technical',
      context: `${id}'s title or mission names them and it does not own them, so the track would refuse them or the merge would stop on them. ${id} waits for this answer.${why}`,
      if_yes: forbidden.length ? leaves : adds,
      if_no: forbidden.length ? adds : leaves,
      recommendation: forbidden.length ? FILES_CHOICES[1] : FILES_CHOICES[0],
      choices: [...FILES_CHOICES],
    },
    actions: { [FILES_CHOICES[0]]: { task: id, addFiles: [...files] } },
    forbidden,
  };
}

/** OWN-ADDQ: the ready `question` command for a filesQuestion result (the card, and --action on option 1). */
function filesQuestionCommandFor(fq, { ravenseat = 'ravenseat' } = {}) {
  const q = fq.question;
  const quote = (v) => `"${String(v).replace(/"/g, "'")}"`;
  const act = fq.actions[FILES_CHOICES[0]];
  return (
    `${ravenseat} question ${fq.id} --text ${quote(q.text)} --category ${q.category} --context ${quote(q.context)} ` +
    `--if-yes ${quote(q.if_yes)} --if-no ${quote(q.if_no)} --recommendation ${quote(q.recommendation)} ` +
    `${q.choices.map((c) => `--choice ${quote(c)}`).join(' ')} --action "1=${act.task}:${act.addFiles.join(',')}"`
  );
}

/**
 * OWN-ADDQ: the line for a task about to start that names protected paths it does not own and has no ownership
 * question yet (none on waiting_on): the ready `question` command with the action, or null.
 */
function filesQuestionLine(task, files, { ravenseat = 'ravenseat' } = {}) {
  if (!task?.id || !files?.length) return null;
  if ((task.waiting_on ?? []).includes(filesQuestionId(task.id))) return null;
  const cmd = filesQuestionCommandFor(filesQuestion(task, files), { ravenseat });
  return `OWNER QUESTION (one answer applies it): ${task.id} names protected path(s) it does not own: ${files.join(', ')}. ${cmd}`;
}

/** PS-2: the line for a K, D or D+ task with no owned_files, or null. */
function emptyOwnershipLine(task, { ravenseat = 'ravenseat' } = {}) {
  if (!OWNERSHIP_CLASSES.has(task?.class) || (task?.owned_files ?? []).length) return null;
  return (
    `WARNING: ${task.id}: class ${task.class} with no owned_files: nothing is promised, so the merge reports no drift and ` +
    `parallel tracks are not kept off its files. Add them: ${ravenseat} edit ${task.id} --files <files>.`
  );
}

/** PS-3: a D or D+ task without its own size (content_min missing or null). */
const sizeNotSet = (task) => SIZE_CLASSES.has(task?.class) && task?.content_min == null;

/** The PS-3 line, or null. */
function sizeNotSetLine(task, { ravenseat = 'ravenseat' } = {}) {
  if (!sizeNotSet(task)) return null;
  return (
    `WARNING: ${task.id}: class ${task.class} without content_min (${SIZE_NOT_SET}): the estimate counts 30 content ` +
    `minutes, a guess. Set it: ${ravenseat} edit ${task.id} --json '{"content_min":${task.class === 'D' ? 40 : 30}}'.`
  );
}

/** PS-6: the line for a task whose content_min is over `max` minutes (0 = off), or null. */
function tooBigLine(task, { ravenseat = 'ravenseat', max = MAX_TASK_MIN } = {}) {
  const min = task?.content_min;
  if (!max || typeof min !== 'number' || min <= max) return null;
  return (
    `WARNING: ${task.id}: content_min ${min} is over the ${max}-minute task size: consider ` +
    `splitting it into smaller tasks (${ravenseat} add one per part, with depends_on), so each part is reviewed and ` +
    'redone on its own.'
  );
}

const filled = (v) => (Array.isArray(v) ? v.some((x) => String(x ?? '').trim()) : String(v ?? '').trim() !== '');

/** AC-1 (P4): a K task over this many content minutes is asked for criteria too (PS-7 widened). */
const WIDE_CRITERIA_MIN = 60;

/**
 * AC-1 (P4): why a K task outside the listed classes still needs criteria (PS-7 widened), or null: label visual, work
 * that touches security (lib/criteriaLint.js AC5's words) or more than WIDE_CRITERIA_MIN content minutes.
 */
function wideCriteriaReason(task) {
  if (task?.class !== 'K') return null;
  const labels = Array.isArray(task?.labels) ? task.labels.map((l) => String(l).toLowerCase()) : [];
  if (labels.includes('visual')) return 'class K labelled visual';
  const word = require('./criteriaLint.js').securityWord(task);
  if (word) return `class K touching security ("${word}")`;
  if (typeof task?.content_min === 'number' && task.content_min > WIDE_CRITERIA_MIN)
    return `class K over ${WIDE_CRITERIA_MIN} min`;
  return null;
}

/**
 * PS-7: the line for a task of a listed class with neither acceptance nor done_when and no no_criteria_reason, or null.
 * wide (AC-1, default on, off in lite mode): a K task with a wideCriteriaReason gets the line too, while PS-7 is on.
 */
function noCriteriaLine(task, { ravenseat = 'ravenseat', classes = CRITERIA_CLASSES, wide = true } = {}) {
  if (!Array.isArray(classes) || !classes.length) return null;
  const what = classes.includes(task?.class) ? `class ${task.class}` : wide ? wideCriteriaReason(task) : null;
  if (!what) return null;
  if (filled(task?.acceptance) || filled(task?.done_when) || filled(task?.no_criteria_reason)) return null;
  return (
    `WARNING: ${task.id}: ${what} with no acceptance and no done_when: nothing testable says when it is ` +
    `done. Add criteria (${ravenseat} edit ${task.id} --accept "<criterion>", or a done_when command), or say why ` +
    `there are none (${ravenseat} edit ${task.id} --no-criteria-reason "<why>").`
  );
}

/** "60 min", or "60 min (size not set, a guess)" for a D or D+ without its own size. */
function estimateText(task, minutes) {
  return `${minutes} min${sizeNotSet(task) ? ` (${SIZE_NOT_SET}, a guess)` : ''}`;
}

/**
 * The usual names of files without an extension (Makefile, Dockerfile, LICENSE), in their own case, so "license" or
 * "Profile" in a sentence is still a word. missionPaths has checked that the name exists.
 */
const BARE_FILE = /^(?:(?!Profile$)[A-Z]\w*file|makefile|justfile|LICEN[CS]E|COPYING|NOTICE|AUTHORS|CODEOWNERS|README|CHANGELOG|VERSION|gradlew|mvnw)$/;

/**
 * The checks for one task at add or start, as lines (nothing when every check is quiet or off).
 * @param {object} task the mission as text
 * @param {{ config?: object, exists?: (p: string) => boolean, ignored?: (p: string) => boolean, skip?: string[], ravenseat?: string, lite?: boolean }} o
 *   lite: lite mode has no ownership, so PS-1, PS-2 and PS-5 say nothing there. PS-5 is a WARNING in refuse mode too:
 *   at start and fill the task is already in the queue (add refuses through ownershipProseErrors).
 *   tasks / isHotspot (GRANT-FILTER-1) were read for the owned-files question at start and fill, which GRANT-TIER-1
 *   removed (receive asks from the diff); callers may still pass them.
 */
function warningLines(task, { config = {}, exists = () => false, ignored = () => false, skip = [], ravenseat = 'ravenseat', lite = false } = {}) {
  const on = setup(config);
  const prose = on.ownershipProse !== 'off' && !lite;
  const lines = [];
  if (prose) lines.push(ownershipProseLine(task, { ravenseat }));
  if (!lite)
    lines.push(
      // A bare word ("Docs", "tests") is a word, also when a folder has that name: a path has a slash, an extension or
      // the name of a file that has none (BARE_FILE).
      missionPathLine(task, missionPaths(task, { exists, ignored, skip, withoutOwnership: prose }).filter((p) => /[/.]/.test(p) || BARE_FILE.test(p)), { ravenseat }),
    );
  // OWN-ADDQ printed the ready ownership question here at start and fill. GRANT-TIER-1 (owner 14.12): a protected file
  // the mission only names is no question any more; receive asks only for one the branch changes (after the text-edit
  // rule). The callers' `tasks` and `isHotspot` are no longer read here.
  if (!lite) lines.push(emptyOwnershipLine(task, { ravenseat }));
  lines.push(sizeNotSetLine(task, { ravenseat }));
  if (!lite) lines.push(tooBigLine(task, { ravenseat }));
  // AC-1: the widened PS-7 (K tasks) only in full mode; lite runs small tasks and has no lint at add either.
  lines.push(noCriteriaLine(task, { ravenseat, wide: !lite }));
  return lines.filter(Boolean);
}

/** The items in an owner question section: the top-level list items, else the paragraphs. */
function questionItems(section) {
  const lines = String(section ?? '').split(/\r?\n/);
  const marks = lines.map((l) => l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+\S/)).filter(Boolean);
  if (marks.length) {
    const top = Math.min(...marks.map((m) => m[1].length));
    return marks.filter((m) => m[1].length === top).length;
  }
  return String(section ?? '')
    .split(/\r?\n\s*\r?\n/)
    .filter((p) => p.trim()).length;
}

/**
 * PS-4: a NOTE when ownerQuestions=<n> on the RESULT line and the report's owner question section disagree, or null.
 * No count on the line, or no section at all, is no mismatch (receive already says when the section is missing).
 */
function ownerQuestionNote({ result, reportText = null, reply = null }) {
  const count = result?.ownerQuestions;
  if (count == null) return null;
  const R = require('./logic/results.js');
  const section = R.ownerQuestionSection(reportText) ?? R.ownerQuestionSection(reply);
  if (!section) return null;
  const items = questionItems(section);
  if (items === count) return null;
  return (
    `NOTE: the RESULT line says ownerQuestions=${count}, but the report's owner question section has ${items} ` +
    `item(s). Read the section before you answer or merge; a question the count left out is still a question.`
  );
}

// ---- PLAN-1: the checks at add (owned files exist, new files marked, shared files, temp paths, efficiency) ----------

/** File stems too common to say which file was meant (index.js in a new folder is a new file, not a typo). */
const GENERIC_STEMS = new Set([
  'index', 'main', 'mod', 'app', 'lib', 'util', 'utils', 'helpers', 'types', 'type', 'config', 'constants', 'setup',
  'test', 'tests', 'readme', 'package', 'license', 'changelog', 'init', '__init__', 'default', 'styles', 'style',
]);
/** "path (new)" / "path (ny)" in owned_files, the title or the text: the older new-file mark (cli/add.mjs NEW-EXISTS-1). */
const NEW_MARK = /([\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]+)\s*\((?:new|ny)\)/gi;
const IS_GLOB = /[*?[\]{}]/;
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const stemOf = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
};

/**
 * The base file closest to a path that is not there, as { path, strong }, or null. strong (refuse at add): the same path
 * in another case, the same specific file name in another folder (not index.js and the like), or the same stem with
 * another extension in the same folder (eslint.config.mjs for eslint.config.js). A name two edits away in the same
 * folder, or a common name elsewhere, is a hint only (strong false): it may well be a new file.
 * @param {string} p
 * @param {string[]} files the base branch's files
 */
function nearestPath(p, files) {
  const want = norm(p).replace(/\/$/, '');
  if (!want || !Array.isArray(files) || !files.length) return null;
  const { editDistance } = require('./cliHelp.js');
  const low = want.toLowerCase();
  const cut = (l) => (l.includes('/') ? l.slice(0, l.lastIndexOf('/')) : '');
  const name = low.split('/').pop();
  const dir = cut(low);
  const stem = stemOf(name);
  const specific = stem.length >= 4 && !GENERIC_STEMS.has(stem);
  const all = files
    .map((f) => norm(f))
    .filter(Boolean)
    .map((f) => {
      const l = f.toLowerCase();
      return { f, l, n: l.split('/').pop(), d: cut(l) };
    });
  const pick = (c) => c.map((x) => [editDistance(low, x.l), x]).sort((x, y) => x[0] - y[0] || x[1].l.localeCompare(y[1].l))[0][1].f;
  const same = all.find((x) => x.l === low);
  if (same) return { path: same.f, strong: true };
  const byName = all.filter((x) => x.n === name);
  if (byName.length) return { path: pick(byName), strong: specific };
  const sameStem = stem.length >= 3 ? all.filter((x) => x.d === dir && stemOf(x.n) === stem) : [];
  if (sameStem.length) return { path: pick(sameStem), strong: true };
  const near = name.length >= 5 ? all.filter((x) => x.d === dir && editDistance(name, x.n) <= 2) : [];
  if (near.length) return { path: pick(near), strong: false };
  return null;
}

/** PLAN-1: the paths a task marks as new (new_files, and "path (new)" in owned_files, title, mission, done_when), lower case. */
function newMarked(task) {
  const out = new Set();
  for (const f of strings(task?.new_files)) if (norm(f)) out.add(norm(f).toLowerCase());
  const text = [...strings(task?.owned_files), task?.title, task?.mission, task?.done_when]
    .filter((x) => typeof x === 'string')
    .join('\n')
    .replace(/\\/g, '/');
  for (const m of text.matchAll(NEW_MARK)) out.add(norm(m[1]).toLowerCase());
  return out;
}

/**
 * PLAN-1: the new_files field's shape (a list of repo-relative file paths; no folder, no glob). [] when it is absent.
 * The field (owner choice 14.12, over a "+" prefix in owned_files): the stored owned_files stay plain paths, so the
 * guards, overlaps and every reader of owned_files are unchanged; new_files only says which of them do not exist yet.
 */
function newFilesErrors(task) {
  if (task?.new_files == null) return [];
  if (!Array.isArray(task.new_files)) return ['new_files must be a list of repo-relative file paths'];
  const OFA = require('./ownedFilesAdd.js');
  const out = [];
  for (const f of task.new_files) {
    const p = typeof f === 'string' ? OFA.norm(f) : '';
    if (!p) out.push(`new_files entry ${JSON.stringify(f)} is not a path`);
    else if (p.endsWith('/')) out.push(`new_files "${p}" is a folder; list the new files in it`);
    else if (IS_GLOB.test(p)) out.push(`new_files "${p}" is a glob; list the new files by exact path`);
    else if (OFA.pathError(p)) out.push(`new_files "${p}": ${OFA.pathError(p)}`);
  }
  return out;
}

/**
 * PLAN-1 (a): the owned files that are not on the base branch and not marked new ({ path, near, strong } each), the
 * new_files entries that exist there, and the new_files entries the task does not own (owned_files, shared_patch or
 * hotspot_patch). Folder entries and globs are not checked. `baseFiles` null or not a list (git could not list the base
 * branch): no missing and no existing finding, never a refusal on a guess. Pure.
 * @param {object} task the mission as text
 * @param {string[] | null} baseFiles
 */
function ownedPathFindings(task, baseFiles) {
  const OFA = require('./ownedFilesAdd.js');
  const out = { missing: [], newExists: [], newNotOwned: [] };
  const owned = strings(task?.owned_files);
  const lists = [...owned, ...strings(task?.shared_patch), ...strings(task?.hotspot_patch)].map((x) => OFA.norm(x.replace(/\s*\((?:new|ny)\)\s*$/i, '')));
  const newList = strings(task?.new_files)
    .map((x) => OFA.norm(x))
    .filter((x) => x && !x.endsWith('/') && !IS_GLOB.test(x));
  for (const f of newList) if (!OFA.covered(f, lists)) out.newNotOwned.push(f);
  if (!Array.isArray(baseFiles)) return out;
  const exact = new Set(baseFiles.map((f) => norm(f)));
  // The folders on the base branch: an owned folder written without its "/" ("docs") exists too.
  const folders = new Set();
  for (const f of exact) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) folders.add(f.slice(0, i));
  const marked = newMarked(task);
  const seen = new Set();
  // A changelog fragment (changelog.d/<id>.md, CHANGELOG-FRAG-1) is new by design: the track writes it.
  const fragment = (p) => /^changelog\.d\/[^/]+\.md$/i.test(p);
  for (const raw of owned) {
    const p = OFA.norm(raw.replace(/\s*\((?:new|ny)\)\s*$/i, ''));
    if (!p || p.endsWith('/') || IS_GLOB.test(p) || exact.has(p) || folders.has(p) || fragment(p) || seen.has(p)) continue;
    seen.add(p);
    if (marked.has(p.toLowerCase())) continue;
    const n = nearestPath(p, baseFiles);
    out.missing.push({ path: p, near: n?.path ?? null, strong: !!n?.strong });
  }
  for (const f of newList) if (exact.has(f)) out.newExists.push(f);
  return out;
}

/** PLAN-1 (a): the refusals at add (without the task id; the caller adds it), from ownedPathFindings. */
function ownedPathErrors(task, findings) {
  const out = [];
  for (const m of findings?.missing ?? [])
    if (m.strong)
      out.push(
        `owned_files "${m.path}" is not on the base branch; did you mean ${m.near}? Fix the path, or list it in new_files if it is a new file`,
      );
  for (const p of findings?.newNotOwned ?? [])
    out.push(`new_files "${p}" is not in owned_files; a new file is owned like any other, so list it in owned_files too`);
  return out;
}

/** PLAN-1 (a): the WARNING lines after the add: missing files without a likely meant one, new_files that exist. */
function ownedPathLines(task, findings, { ravenseat = 'ravenseat' } = {}) {
  const out = [];
  const weak = (findings?.missing ?? []).filter((m) => !m.strong);
  if (weak.length) {
    const named = weak
      .slice(0, MAX_PROSE_NAMED)
      .map((m) => (m.near ? `${m.path} (did you mean ${m.near}?)` : m.path))
      .join(', ');
    const more = weak.length > MAX_PROSE_NAMED ? ` and ${weak.length - MAX_PROSE_NAMED} more` : '';
    out.push(
      `WARNING: ${task.id}: owned path(s) not on the base branch and not in new_files: ${named}${more}. A new file: ` +
        `list it in the task's new_files (${ravenseat} edit ${task.id} --json '{"new_files":[...]}'); a typo: fix it in owned_files.`,
    );
  }
  for (const p of findings?.newExists ?? [])
    out.push(
      `WARNING: ${task.id}: new_files names ${p}, which already exists on the base branch: the track would overwrite or ` +
        'duplicate it. Drop it from new_files, or name a new path.',
    );
  return out;
}

const SOURCE_EXT = /\.[cm]?[jt]sx?$/i;
const TEST_FILE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
/** At most this many source/test pairs on the test file NOTE. */
const MAX_TEST_PAIRS = 3;

/**
 * PLAN-1 (b, OWNED-PREFLIGHT-1): the NOTE for owned source files whose test file (<stem>.test.* / <stem>.spec.* on the
 * base branch, one or two of them) the task does not own, or null. A common stem (index) is skipped. Pure.
 */
function testFileLine(task, baseFiles, { ravenseat = 'ravenseat' } = {}) {
  if (!Array.isArray(baseFiles) || !task?.id) return null;
  const OFA = require('./ownedFilesAdd.js');
  const owned = strings(task?.owned_files).map((x) => OFA.norm(x));
  const lists = [...owned, ...strings(task?.shared_patch), ...strings(task?.hotspot_patch)];
  const tests = new Map();
  for (const f of baseFiles) {
    const p = norm(f);
    const m = p.toLowerCase().split('/').pop().match(/^(.+)\.(?:test|spec)\.[cm]?[jt]sx?$/);
    if (m) tests.set(m[1], [...(tests.get(m[1]) ?? []), p]);
  }
  const pairs = [];
  for (const p of owned) {
    if (!SOURCE_EXT.test(p) || TEST_FILE.test(p)) continue;
    const stem = stemOf(p.split('/').pop()).toLowerCase();
    if (stem.length < 3 || GENERIC_STEMS.has(stem)) continue;
    const hits = tests.get(stem) ?? [];
    if (!hits.length || hits.length > 2 || hits.some((h) => OFA.covered(h, lists))) continue;
    for (const h of hits) if (!pairs.some((x) => x[1] === h)) pairs.push([p, h]);
  }
  if (!pairs.length) return null;
  const shown = pairs.slice(0, MAX_TEST_PAIRS);
  return (
    `NOTE: ${task.id}: owns source file(s) whose test file on the base branch it does not own: ` +
    `${shown.map(([s, t]) => `${s} -> ${t}`).join(', ')}${pairs.length > shown.length ? ` and ${pairs.length - shown.length} more` : ''}. ` +
    `If the track is to change the test, add it now: ${ravenseat} edit ${task.id} --add-files ${shown.map((x) => x[1]).join(',')}.`
  );
}

/** Is `to` reachable from `from` through depends_on (ids only; another repo's task is skipped)? */
function dependsReach(from, to, byId) {
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of strings(byId.get(id)?.depends_on)) {
      if (d === to) return true;
      if (!seen.has(d)) stack.push(d);
    }
  }
  return false;
}

/**
 * PLAN-1 (c): the WARNING for owned files shared with a running, review or picked task, or a waiting task that ranks at
 * least as high (`rank`, default the value; add passes the queue's score), when no depends_on path joins the two either
 * way: the ids with the shared files, and the ready depends_on fix. PARALLEL-FREE-1: only files with a hard lock
 * (conflicts.js overlapLock); two tracks may change a soft-locked file at once, and the merge handles it. Null when none. Pure but for the claim read (CLAIM-SSOT-1: effectiveClaims may read a branch diff).
 * @param {object} task
 * @param {object[]} tasks the queue's tasks (the task itself may be in it)
 * @param {{ rank?: (t: object) => number, ravenseat?: string }} o
 */
function sharedOwnerLine(task, tasks, { rank, ravenseat = 'ravenseat' } = {}) {
  const OFA = require('./ownedFilesAdd.js');
  const C = require('./logic/conflicts.js');
  const mine = strings(task?.owned_files);
  if (!task?.id || !mine.length) return null;
  const all = (Array.isArray(tasks) ? tasks : []).filter((x) => x && typeof x === 'object');
  const byId = new Map(all.map((x) => [x.id, x]));
  byId.set(task.id, task);
  const score = (t) => {
    try {
      const v = typeof rank === 'function' ? rank(t) : Number(t?.value ?? 5);
      return Number.isFinite(v) ? v : 0;
    } catch {
      return 0; // error-ignored: a task without a rank counts as the lowest, so the line is advice only
    }
  };
  const own = score(task);
  const hits = [];
  for (const o of all) {
    if (o.id === task.id) continue;
    const live = G.ACTIVE_OWNER_STATUSES.includes(o.status);
    if (!live && !(o.status === 'waiting' && score(o) >= own)) continue;
    // CLAIM-SSOT-1 review L1: an active task holds its claim now (conflicts.js effectiveClaims, the same as fill): none
    // when parked or an idle merged partial, its branch diff when shrunk. A waiting task keeps its listed files.
    const theirs = live ? strings(C.effectiveClaims(o)) : strings(o.owned_files);
    const shared = mine.filter((m) => theirs.some((t) => OFA.overlap(m, t) && C.overlapLock(m, t) === 'hard'));
    if (!shared.length) continue;
    if (dependsReach(task.id, o.id, byId) || dependsReach(o.id, task.id, byId)) continue;
    hits.push({ id: o.id, status: o.status, shared });
  }
  if (!hits.length) return null;
  const deps = [...new Set([...strings(task.depends_on), ...hits.map((h) => h.id)])];
  return (
    `WARNING: ${task.id} shares owned files with ${hits.map((h) => `${h.id} (${h.status}: ${h.shared.join(', ')})`).join(', ')} ` +
    `and no depends_on path joins them: two tracks would change the same files, and one waits or conflicts at the merge. ` +
    `If ${task.id} is to come after: ${ravenseat} edit ${task.id} --json '${JSON.stringify({ depends_on: deps })}'.`
  );
}

/** PLAN-1 (d): a temporary path in a task's text: %TEMP%, $env:TEMP, $TMPDIR, AppData\Local\Temp, a scratchpad folder, /tmp/. */
const TEMP_PATH = /%TE?MP%|\$env:TE?MP\b|\$TMPDIR\b|AppData[\\/]+Local[\\/]+Temp\b|[\\/]scratchpad[\\/]|(?:^|[\s"'`(=])\/tmp\//i;

/** PLAN-1 (d): the WARNING for a title, mission or done_when that names a temporary path, or null. Pure. */
function tempPathLine(task) {
  const text = [task?.title, task?.mission, task?.done_when].filter((x) => typeof x === 'string').join('\n');
  const m = text.match(TEMP_PATH);
  if (!m || !task?.id) return null;
  return (
    `WARNING: ${task.id}: the mission names a temporary path (${m[0].trim()}): it is gone after a reboot or a cleanup, ` +
    'and a track in another session cannot read it. Copy the file into the repo (plans/ or docs/) and point the mission there.'
  );
}

const EFFICIENCY_TITLE = /\b(?:efficien\w*|faster|speed[\s-]?up|slow(?:er|ness|down)?|latency|perf(?:ormance)?|quicker|cheaper|token[\s-]?sav\w*)\b/i;
const EFFICIENCY_LABEL = /^(?:efficiency|perf(?:ormance)?|speed)$/i;
const BEFORE_NUMBER = /\d+(?:[.,]\d+)?\s*(?:ms|s|secs?|seconds?|min|mins|minutes?|h|hours?|%|tokens?|k|calls?|mb|kb|gb|files?|runs?)(?![\w])/i;
const MEASURE_SCRIPT = /\b(?:node|npm run|npx|bash|pwsh|ravenseat|hyperfine|vitest)\s+\S+|(?:^|[\s`'"(])(?:[\w.-]+\/)*scripts?\/\S+|\bscript\b/i;
const THRESHOLD = /\b(?:threshold|below|under|at least|at most|less than|more than|fewer than|or less|or more|terskel|minst|maks)\b|[<>≤≥]=?\s*\d/i;

/**
 * PLAN-1 (e, owner 10.12): the WARNING for an efficiency task (a title word or an efficiency label) whose title, mission,
 * done_when and acceptance lack a before number, the script that measures it or a threshold below which nothing is
 * built, or null. The after number comes from the track (track-result.md). Pure.
 */
function efficiencyLine(task) {
  if (!task?.id) return null;
  const labelled = strings(task.labels).some((l) => EFFICIENCY_LABEL.test(l.trim()));
  if (!labelled && !EFFICIENCY_TITLE.test(String(task.title ?? ''))) return null;
  const text = [task.title, task.mission, task.done_when, ...strings(task.acceptance)].filter((x) => typeof x === 'string').join('\n');
  const missing = [];
  if (!BEFORE_NUMBER.test(text)) missing.push('a before number');
  if (!MEASURE_SCRIPT.test(text)) missing.push('the script that measures it');
  if (!THRESHOLD.test(text)) missing.push('a threshold below which nothing is built');
  if (!missing.length) return null;
  return (
    `WARNING: ${task.id}: an efficiency task without its measurement (missing: ${missing.join(', ')}). Owner rule 10.12: ` +
    'an efficiency task carries a before number, the script that measures it, a threshold below which nothing is built, ' +
    'and the after number in track-result.md. Add them to the mission or the acceptance.'
  );
}

// ---- TASKQ-ADD-1: strict add for orchestrator-written tasks, and the caller-file hint -------------------------------
//
// plans/reports/task-failure-patterns-2026-12-18.md (TASKQ-REVIEW-1) ranks the causes of fix rounds; owner answer
// Q-TASKQ-GO: build the add checks in that order. Change 1 (complete ownership: tests and callers) and the report's
// section 4 (criteria required for orchestrator-written tasks, refuse on AC2) are what a machine can check at add.
// A task the orchestrator writes (added_by names an orchestrator session, "orchestrator-1512") turns these warnings
// into refusals: (a) no acceptance, (b) a criterion naming no check, (c) a test file the mission names and the task
// does not own, (d) a new file not in new_files. (e) a guard task without a "never / must not / fails closed"
// criterion is a warning since TASKQ-HINTS-1 (guardWordLine; the report's C6). An owner-written add, a track's proposal and every lite-mode add keep the warnings: an owner's own words
// are never refused by the queue's style rules, and lite has no ownership. Each refusal names its fix in one line.

/**
 * added_by of a task the orchestrator writes ("orchestrator", "orchestrator-1512", "orchestrator_1512", "the
 * orchestrator"). Without an added_by nobody is known to have written it, so the add is not strict.
 */
const STRICT_BY = /orchestrator/i;
/** (e) A guard task: class D+, a guard or security label, or a guard word in the title. */
const GUARD_LABEL = /^(?:guard|guards|guardrails?|security|sikkerhet)$/i;
const GUARD_TITLE = /\bguard(?:s|ed|rails?)?\b|\bbypass\w*|\bsikkerhet\w*/i;
/** (e) The words that say what must never happen, in English and Norwegian (as missionText.js MUST_NEVER). */
const MUST_NOT = /\bnever\b|\bmust not\b|\bfails?[\s-]+closed\b|\bfail-closed\b|\baldri\b|\b(?:må|skal) ikke\b/i;
/** (b) The fix text for a criterion that names no check. */
const CHECK_FORMS = '(test), (test: <file>), (cmd: <command>) or (review: <what is read>)';

/**
 * Is the add strict for this task (orchestrator-written, full mode)? Pure. Never for a track's proposal. A mechanical
 * add (lib/ownershipHints.js MECHANICAL_BY: base gate, ci watch, review-item ...) is not strict because none of those
 * names holds the word "orchestrator" (startChecks.test.ts locks that for every MECHANICAL_BY name).
 */
function strictAdd(task, { lite = false, proposal = false } = {}) {
  if (lite || proposal) return false;
  return STRICT_BY.test(String(task?.added_by ?? ''));
}

/** (e) Why the task counts as a guard task, or null. */
function guardReason(task) {
  if (task?.class === 'D+') return 'class D+';
  const label = strings(task?.labels).find((l) => GUARD_LABEL.test(l.trim()));
  if (label) return `label ${label.trim()}`;
  const m = String(task?.title ?? '').match(GUARD_TITLE);
  return m ? `"${m[0]}" in the title` : null;
}

/** (d) The paths the task marks new in its text ("x.js (new)") or owns without them being on the base branch. */
function newWithoutField(task, baseFiles, findings) {
  const OFA = require('./ownedFilesAdd.js');
  const listed = new Set(strings(task?.new_files).map((x) => OFA.norm(x).toLowerCase()));
  const strong = new Set((findings?.missing ?? []).filter((m) => m.strong).map((m) => m.path.toLowerCase()));
  const out = [];
  const add = (p) => {
    const k = p.toLowerCase();
    if (!p || listed.has(k) || strong.has(k) || out.some((x) => x.toLowerCase() === k)) return;
    out.push(p);
  };
  const text = [...strings(task?.owned_files), task?.title, task?.mission, task?.done_when]
    .filter((x) => typeof x === 'string')
    .join('\n')
    .replace(/\\/g, '/');
  for (const m of text.matchAll(NEW_MARK)) add(norm(m[1]));
  if (Array.isArray(baseFiles)) {
    const exact = new Set(baseFiles.map((f) => norm(f)));
    const folders = new Set();
    for (const f of exact) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) folders.add(f.slice(0, i));
    for (const raw of strings(task?.owned_files)) {
      const p = OFA.norm(raw.replace(/\s*\((?:new|ny)\)\s*$/i, ''));
      if (!p || p.endsWith('/') || IS_GLOB.test(p) || exact.has(p) || folders.has(p)) continue;
      if (/^changelog\.d\/[^/]+\.md$/i.test(p)) continue;
      add(p);
    }
  }
  return out;
}

/**
 * TASKQ-ADD-1: the strict refusals (a)-(e) for one task, without the task id (the caller adds it). [] when the add is
 * not strict. Each line ends with its fix. `baseFiles` null: (c) and the owned half of (d) refuse nothing (no guess).
 * @param {object} task the mission as text
 * @param {{ baseFiles?: string[] | null, evidenceTypes?: string[], findings?: object, lite?: boolean }} o
 */
function strictAddErrors(task, { baseFiles = null, evidenceTypes, findings, lite = false, proposal = false } = {}) {
  if (!strictAdd(task, { lite, proposal })) return [];
  const CL = require('./criteriaLint.js');
  const out = [];
  const crit = strings(task?.acceptance).map((x) => x.trim()).filter(Boolean);
  const who = `strict add (added_by ${String(task.added_by).trim()})`;
  if (!crit.length && !filled(task?.no_criteria_reason))
    out.push(
      `${who}: no acceptance. Fix: add "acceptance": ["<what is true when done> (test)"] to the task, one per mission ` +
        'point, or "no_criteria_reason": "<why>"',
    );
  if (crit.length) {
    const types = Array.isArray(evidenceTypes) && evidenceTypes.length ? evidenceTypes : undefined;
    const bad = crit.map((c, i) => (CL.namedCheck(c, types) ? 0 : i + 1)).filter(Boolean);
    if (bad.length)
      out.push(
        `${who}: ${bad.map((i) => `A${i}`).join(', ')} ${bad.length === 1 ? 'names' : 'name'} no check method. Fix: end ` +
          `${bad.length === 1 ? 'it' : 'each'} with ${CHECK_FORMS}`,
      );
  }
  if (Array.isArray(baseFiles)) {
    const exact = new Set(baseFiles.map((f) => norm(f)));
    const exists = (p) => exact.has(p) || baseFiles.some((f) => norm(f).startsWith(`${p}/`));
    const tests = missionPaths(task, { exists }).filter((p) => TEST_FILE.test(p));
    if (tests.length)
      out.push(
        `${who}: the mission names test file(s) the task does not own: ${tests.join(', ')}. Fix: add them to ` +
          '"owned_files" (and to "new_files" if new), or to "reads" if the track only reads them',
      );
  }
  const fresh = newWithoutField(task, baseFiles, findings);
  if (fresh.length)
    out.push(
      `${who}: new file(s) not in new_files: ${fresh.join(', ')}. Fix: add "new_files": ${JSON.stringify(fresh)} ` +
        '(and keep them in "owned_files"), or fix the path',
    );
  // (e) is a warning since TASKQ-HINTS-1 (guardWordLine below): the report's C6 measured no effect of the words alone.
  return out;
}

/**
 * TASKQ-HINTS-1 (4): rule (e) as a warning, never a refusal. An orchestrator-written guard task (guardReason: class D+, a
 * guard or security label, a guard word in the title) with no "never / must not / fails closed" criterion and no
 * `invariant` gets the same WARNING text as missionText.js mustNeverWarning, so add prints one of the two, not both.
 * @returns {string|null}
 */
function guardWordLine(task, { lite = false, proposal = false } = {}) {
  if (!task?.id || !strictAdd(task, { lite, proposal })) return null;
  const guard = guardReason(task);
  if (!guard) return null;
  const inv = typeof task.invariant === 'string' ? task.invariant.trim() : strings(task.invariant).join(' ').trim();
  if (inv || strings(task.acceptance).some((c) => MUST_NOT.test(c))) return null;
  return (
    `WARNING: ${task.id}: a guard task (${guard}) has no acceptance criterion that says what must never happen. ` +
    'Add one with never, must not or fails closed (for example "a command it cannot read fails closed"), or an "invariant" field. Added anyway.'
  );
}

/** TASKQ-HINTS-1 (3): a K mission over this gets the split WARNING. The limit for owned files is lib/taskSize.js SPLIT_AT. */
const SPLIT_MAX_POINTS = 5;
const CONTENT_HEADING = /^\s*#{1,6}\s+content\b/i;
/** Sections whose numbered lines are checks or background, not content points. */
const OTHER_HEADING =
  /^\s*#{1,6}\s+(?:tests?|failure paths?|acceptance|done|gates?|rules?|background|context|why|reads?|sources?|must not|out of scope|not in)\b/i;

/** `lines` without the OTHER_HEADING sections (each ends at the next heading of the same or a higher level). */
function withoutOtherSections(lines) {
  let skip = 0;
  return lines.filter((l) => {
    const level = l.match(/^\s*(#{1,6})\s/)?.[1].length ?? 0;
    if (level && (!skip || level <= skip)) skip = OTHER_HEADING.test(l) ? level : 0;
    return !skip;
  });
}

/**
 * The numbered points of the mission's "## Content" section, top level only. Without that section: of the whole mission
 * except its test, failure path, acceptance and background sections. Pure.
 */
function contentPoints(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => CONTENT_HEADING.test(l));
  let part = at >= 0 ? lines : withoutOtherSections(lines);
  if (at >= 0) {
    const level = lines[at].trim().match(/^#+/)[0].length;
    const end = lines.findIndex((l, i) => i > at && /^\s*#{1,6}\s/.test(l) && l.trim().match(/^#+/)[0].length <= level);
    part = lines.slice(at + 1, end < 0 ? lines.length : end);
  }
  return part.filter((l) => /^ ?\d{1,2}[.)]\s+\S/.test(l)).length;
}

/**
 * TASKQ-HINTS-1 (3): one WARNING when a K task has more than 5 numbered content points or 7 owned files or more
 * (lib/taskSize.js SPLIT_AT, the one file limit), or null. A warning only, never a refusal; not for a mechanical add. Pure.
 */
function splitLine(task) {
  if (!task?.id || task.class !== 'K' || require('./ownershipHints.js').mechanicalAdd(task)) return null;
  const points = contentPoints(typeof task.mission === 'string' ? task.mission : '');
  const files = strings(task.owned_files).length;
  const over = [];
  if (points > SPLIT_MAX_POINTS) over.push(`${points} numbered content points (over ${SPLIT_MAX_POINTS})`);
  const { SPLIT_AT } = require('./taskSize.js');
  if (files >= SPLIT_AT) over.push(`${files} owned files (${SPLIT_AT} or more)`);
  if (!over.length) return null;
  return (
    `WARNING: ${task.id}: a K task with ${over.join(' and ')}: large tasks take more fix rounds. ` +
    'Consider splitting it into two tasks with a depends_on. Added anyway.'
  );
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;
const NAME_RE = /^[A-Za-z_$][\w$]*$/;
/** Shorter exported names ("add", "run") are too common to say the mission means them. */
const MIN_HINT_NAME = 4;
/** At most this many importers on the caller-hint line. */
const MAX_CALLERS = 8;

/** The names a JS or TS source file exports (export function/const/class, exports.x =, module.exports = { ... }). */
function exportedNames(text) {
  const out = new Set();
  const s = String(text ?? '');
  for (const m of s.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
  for (const m of s.matchAll(/\bexport\s*\{([^}]*)\}/g))
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (n && NAME_RE.test(n)) out.add(n);
    }
  for (const m of s.matchAll(/\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g)) out.add(m[1]);
  for (const m of s.matchAll(/\bmodule\.exports\s*=\s*\{([^}]*)\}/g))
    for (const part of m[1].split(',')) {
      const n = part.split(':')[0].trim();
      if (NAME_RE.test(n)) out.add(n);
    }
  return [...out];
}

/** Does `text` import or require a module whose path ends with `stem` (with or without an extension)? */
function importsStem(text, stem) {
  const re = new RegExp(`['"\`](?:[^'"\`\\n]*/)?${escapeRe(stem)}(?:\\.[cm]?[jt]sx?)?['"\`]`);
  return re.test(String(text ?? ''));
}

/**
 * TASKQ-ADD-1 (2): the caller-file hint, a NOTE or null. For each owned source file that exports a name the mission
 * names, the files that import it and mention the name, and that the task does not own, read or share, as a ready
 * `edit --add-files` line. A hint only, never a refusal. The readers are passed in (cli/add.mjs callerHints reads the
 * tree with git grep), so this stays pure.
 * @param {object} task the mission as text
 * @param {{ readText: (p: string) => string | null, filesWith: (word: string) => string[], ravenseat?: string }} o
 *   readText: a repo file's text (null when unreadable); filesWith: the repo files that contain the word
 */
function callerHintLine(task, { readText, filesWith, ravenseat = 'ravenseat' } = {}) {
  const { callers, names } = callerHintFiles(task, { readText, filesWith });
  if (!callers.length) return null;
  const shown = callers.slice(0, MAX_CALLERS);
  const more = callers.length > shown.length ? ` and ${callers.length - shown.length} more` : '';
  return (
    `NOTE: ${task.id}: files that import ${names.join(', ')} (named in the mission) and the task does not own, read or ` +
    `share: ${shown.join(', ')}${more}. If the track must change a caller: ${ravenseat} edit ${task.id} --add-files ${shown.join(',')}`
  );
}

/**
 * TASKQ-HINTS-1: the files callerHintLine prints for a task (at most MAX_CALLERS), so the direct test importer NOTE
 * (lib/ownershipHints.js testImporterLine) leaves them out: one line per file. Pure, same readers.
 * @returns {string[]}
 */
function callerHintPrinted(task, readers = {}) {
  return callerHintFiles(task, readers).callers.slice(0, MAX_CALLERS);
}

/** The callers and the mission-named exports behind callerHintLine (all of them, in the order found). Pure. */
function callerHintFiles(task, { readText, filesWith } = {}) {
  if (!task?.id || typeof readText !== 'function' || typeof filesWith !== 'function') return { callers: [], names: [] };
  const OFA = require('./ownedFilesAdd.js');
  const mission = `${task?.title ?? ''}\n${typeof task?.mission === 'string' ? task.mission : ''}`;
  const owned = strings(task?.owned_files).map((x) => OFA.norm(x)).filter((p) => SOURCE_FILE.test(p) && !IS_GLOB.test(p));
  const lists = [...strings(task?.owned_files), ...strings(task?.reads), ...strings(task?.shared_patch), ...strings(task?.hotspot_patch)]
    .map(norm)
    .filter(Boolean);
  const callers = [];
  const names = [];
  for (const file of owned) {
    const text = readText(file);
    if (typeof text !== 'string') continue;
    const named = exportedNames(text).filter((n) => n.length >= MIN_HINT_NAME && new RegExp(`(?<![\\w$])${escapeRe(n)}(?![\\w$])`).test(mission));
    if (!named.length) continue;
    const stem = stemOf(file.split('/').pop());
    for (const n of named) {
      let found = false;
      for (const raw of filesWith(n) ?? []) {
        const p = norm(raw);
        if (!p || p === file || !SOURCE_FILE.test(p) || covered(p, lists)) continue;
        if (!importsStem(readText(p), stem)) continue;
        found = true;
        if (!callers.includes(p)) callers.push(p);
      }
      if (found && !names.includes(n)) names.push(n);
    }
  }
  return { callers, names };
}

/**
 * TASKQ-HINTS-1: does add run the "Failure paths" check (missionText.js failurePathsCheck) for this task? Not in lite
 * mode (no ownership, the core loop only) and not for a mechanical add (lib/ownershipHints.js mechanicalAdd: base gate,
 * ci watch, review-item and the other machine writers): their missions are generated, so the WARNING was noise. Pure.
 */
function failurePathsWanted(task, { lite = false } = {}) {
  return !lite && !require('./ownershipHints.js').mechanicalAdd(task);
}

/**
 * PLAN-1: every check at add for one task, as { errors, lines }: errors refuse the add (the caller prefixes the id),
 * lines are said after it. Nothing in lite mode (no ownership) or with planChecks.addChecks false. `task-checks` runs the
 * same over the open tasks (AUDIT-1), where an error is a line too.
 * @param {object} task the mission as text
 * @param {{ config?: object, baseFiles?: string[] | null, tasks?: object[], rank?: (t: object) => number, ravenseat?: string, lite?: boolean, size?: boolean, criteriaMode?: 'warn' | 'refuse' }} o
 *   size false: without splitLine (add says the size in one advice, lib/taskSize.js addWarnings).
 *   criteriaMode (AC-1): the acceptance-criteria lint (lib/criteriaLint.js, AC1-AC6) warns, fixed for add and
 *   task-checks (owner scope freeze 14.12: no setting); refuse turns its findings into errors naming every rule id.
 */
function addCheckLines(
  task,
  { config = {}, baseFiles = null, tasks = [], rank, ravenseat = 'ravenseat', lite = false, criteriaMode = 'warn', proposal = false, size = true } = {},
) {
  if (lite || !setup(config).addChecks) return { errors: [], lines: [] };
  const f = ownedPathFindings(task, baseFiles);
  const crit = require('./criteriaLint.js').criteriaLint(task, {
    mode: criteriaMode,
    evidenceTypes: config?.qa?.evidenceTypes,
    ravenseat,
  });
  // TASKQ-ADD-1: an orchestrator-written task is refused on (a)-(e); every other add only gets the warnings below.
  const strict = strictAddErrors(task, { baseFiles, evidenceTypes: config?.qa?.evidenceTypes, findings: f, lite, proposal });
  const errors = [...newFilesErrors(task), ...ownedPathErrors(task, f), ...crit.errors, ...strict];
  const lines = [
    ...ownedPathLines(task, f, { ravenseat }),
    testFileLine(task, baseFiles, { ravenseat }),
    sharedOwnerLine(task, tasks, { rank, ravenseat }),
    tempPathLine(task),
    efficiencyLine(task),
    ...crit.lines,
    // TASKQ-HINTS-1: rule (e) as a warning, the split warning and the mirror-file hint (none for a mechanical add).
    guardWordLine(task, { lite, proposal }),
    size ? splitLine(task) : null,
    require('./ownershipHints.js').mirrorHintLine(task, {
      ravenseat,
      isPluginSource: [...(Array.isArray(baseFiles) ? baseFiles : []), ...(Array.isArray(task?.owned_files) ? task.owned_files : [])].some(
        (p) => p === 'plugin/hooks/hooks.json' || String(p).startsWith('plugin/scripts/orchestrator/'),
      ),
      mirrorPairs: config?.mirrorPairs ?? config?.tasks?.mirrorPairs ?? null,
    }),
  ].filter(Boolean);
  return { errors, lines };
}

/**
 * TASKQ-HINTS-1 (5): the add checks for `edit --json '{"mission": ...}'` and `edit --bonus`, warnings only: addCheckLines'
 * lines, and its errors said as WARNING lines (an edit is never refused by them). Pure.
 * @param {object} task the task after the edit, with the mission as text (a bonus appended)
 * @param {Parameters<typeof addCheckLines>[1]} o
 * @returns {string[]}
 */
function editCheckLines(task, o = {}) {
  const r = addCheckLines(task, o);
  return [...r.errors.map((e) => `WARNING: ${task?.id ?? '?'}: ${e} (an edit is not refused on it)`), ...r.lines];
}

/**
 * TOKEN-8: the QUEUE RULES block of `add`: mode, projects, required fields, the size limits and the batch queue
 * rule, from the live config, the project register and the same constants the validation uses (lib/logic/batch.js,
 * lib/logic/validate.js). Printed by `add --rules` and under the first add error.
 * @param {{ config?: object, projects?: object, ravenseat?: string }} o
 */
function addRulesText({ config = {}, projects = {}, ravenseat = 'ravenseat' } = {}) {
  const B = require('./logic/batch.js');
  const lite = require('./liteMode.js').isLite(config);
  const ids = Object.keys(projects ?? {});
  const lines = ['QUEUE RULES (add)', `  mode: ${lite ? 'lite' : 'full'}`];
  if (lite) {
    lines.push(`  format: ${ravenseat} add "<title>" [--mission ...] [--priority 1-10] [--files a,b]; no small-task guard, no batch queue`);
    lines.push(`  projects: ${ids.length ? ids.join(', ') : '(none; tasks go to "tasks")'}`);
    return lines.join('\n');
  }
  lines.push(`  format: ${ravenseat} add --file <task.json> (one task, a list, or { "tasks": [...] }) or --json '{...}'; a title alone works only in lite mode`);
  lines.push('  required: id, title, domain, class (K, D, D+, U), mission (text or path)');
  lines.push('  also needed: project (one of the list below) and feature (short text)');
  lines.push(`  projects: ${ids.length ? ids.join(', ') : '(none registered)'}`);
  const sizes = Object.keys(B.BATCH_MEASURE).map((c) => `${c} ${B.BATCH_MEASURE[c].min} min`).join(', ');
  lines.push(`  size: content_min up to ${B.SMALL_FIX_MIN} is too small to queue: fix it now or set "batched": true`);
  lines.push(`  size: content_min below the class minimum (${sizes}; D+ exempt), at any value: set "batched": true`);
  lines.push('  own track on purpose: "own_track": "<reason>"');
  lines.push('  batch: add a list in one file; every task is checked, all errors come in one answer, and nothing is written unless all pass');
  return lines.join('\n');
}

/** The head of a line about one task: "WARNING: A-1: ...", "NOTE: A-1 names ...", "INFO not-building: A-1 looks ...". */
const FOLD_HEAD = /^(WARNING|NOTE|INFO(?: not-building)?|(?:OWNERSHIP|MIRROR) HINT):?\s+/i;
/** The most characters of prose one warning takes on the folded line; what it names (foldFact) is never cut away. */
const FOLD_MAX = 110;
/** Does the word name something: a path or file, a task or plan id (PL-12), or a code point (U+202E)? */
const foldFact = (word) => /[\\/]|\.\w+[),;:]*$|^[("]*[A-Za-z][\w-]*-\w*\d|U\+[0-9A-F]{4}/.test(word);

/** The index of the first `chars` mark that ends a clause (a space follows, outside parentheses), or the text's length. */
function clauseEnd(text, chars, from = 0) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth = Math.max(0, depth - 1);
    else if (i >= from && !depth && chars.includes(text[i]) && (text[i + 1] ?? ' ') === ' ') return i;
  }
  return text.length;
}

/** The text without what stands in parentheses, also nested ones. */
function withoutParens(text) {
  let depth = 0;
  let out = '';
  for (const c of text) {
    if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (!depth) out += c;
  }
  return out.replace(/ +(?=[;,]|$)/g, '');
}

/** The added task a warning, note or hint line is about (its id right after the head), or null. */
function lineTask(line, ids) {
  const head = FOLD_HEAD.exec(line);
  if (!head) return null;
  const rest = line.slice(head[0].length);
  return ids.find((id) => rest.startsWith(id) && /^(?::?\s|$)/.test(rest.slice(id.length))) ?? null;
}

/**
 * What a warning line says, without the head, the task's own id, the explanation and the fix: its first clause, and the
 * rest of its first sentence when that names a path, another task, a code point, or is a list of single names.
 */
function shortWarning(line, id) {
  const text = line.replace(FOLD_HEAD, '').replace(/\s+/g, ' ');
  const label = /^INFO not-building/i.test(line) ? 'not-building: ' : ''; // the head is all that says what the hint is
  const own = text.startsWith(id) ? text.slice(id.length).replace(/^:?\s*/, '') : text;
  const said = own.replaceAll(` ${id}: `, ' ').replaceAll(`: ${id}; `, ', ').trim();
  const first = said.slice(0, clauseEnd(said, '.'));
  const sentence = first.endsWith(`: ${id}`) ? first.slice(0, -id.length - 2) : first;
  // The criteria lint (lib/criteriaLint.js): each criterion and the rule it fails; what the rule asks is in the full text.
  if (sentence.startsWith('acceptance criteria: ')) return withoutParens(sentence);
  // From 12 characters on, so a short label such as "task links: ..." keeps what follows it.
  const end = clauseEnd(sentence, ':;', 12);
  const rest = sentence.slice(end + 1).trim();
  const names = rest !== '' && rest.replace(/ \([^()]*\)| and \d+ more$/g, '').split(', ').every((x) => !x.includes(' '));
  if (names || rest.split(' ').some(foldFact)) return label + sentence;
  const clause = sentence.slice(0, end);
  let keep = FOLD_MAX - 3;
  for (const m of clause.matchAll(/\S+/g)) if (foldFact(m[0]) || m[0].includes(')')) keep = Math.max(keep, m.index + m[0].length);
  return label + (clause.length > Math.max(keep, FOLD_MAX) ? `${clause.slice(0, keep)}...` : clause);
}

/**
 * The files a task's lines offer with a ready `edit <id> --files|--add-files <list>`, for one command on the folded line.
 * only: the lines that say nothing else (NOTE and HINT), so the command stands for them. none: the task has no files yet.
 * guarded: the protected ones, which are named but never in the command: owning one is what opens the merge guard for it.
 */
function filesToAdd(lines, id, owned, isProtected) {
  const has = new Set(owned.map(norm));
  const all = [];
  const only = [];
  for (const line of lines) {
    const at = line.lastIndexOf(` edit ${id} --`);
    const list = at < 0 ? null : /^--(?:add-)?files ([^\s<]+)/.exec(line.slice(at + ` edit ${id} `.length))?.[1];
    if (!list) continue;
    for (const f of list.replace(/[.;:]+$/, '').split(',')) if (f && !has.has(norm(f)) && !all.includes(f)) all.push(f);
    if (!/^WARNING/i.test(line)) only.push(line);
  }
  return { files: all.filter((f) => !isProtected(f)), guarded: all.filter((f) => isProtected(f)), only, none: !owned.length };
}

/** The WARNING at add for a task that owns a protected path. */
const ownsProtectedLine = (id, file) =>
  `WARNING: ${id} owns the protected path ${file}, so the merge guard will not stop its changes there. Remove it from the task's files unless that is what you want.`;
/** The WARNING at add for a protected path the mission names and the task does not own. */
const namesProtectedLine = (id, file, { ravenseat = 'ravenseat' } = {}) =>
  `WARNING: ${id} names the protected path ${file} without owning it. If the task is to change it, add it with --files (${ravenseat} edit ${id} --files <files>): the agent will otherwise refuse, or the merge guard stops the change.`;
/** The NOTE at add for the protected files recorded as named_protected (GRANT-TIER-1). */
const namedProtectedNote = (id, files) =>
  `NOTE: ${id} names protected file(s) it does not own: ${files.join(', ')} (recorded as named_protected). ` +
  'No question now: receive asks the owner only if the branch changes one (a small text edit to an instruction file the mission names is granted by rule).';

/**
 * ADD-ONE-LINE-1: the lines after an add with at most one warning line per task. A task with one warning keeps it whole;
 * with several it gets one line with what each says, and `full` holds the whole text of each (add --warnings <id> prints
 * it). A line that is not a warning, note or hint about an added task is passed on as it is, first. Pure.
 * @param {string[]} ids the added tasks
 * @param {(string | null | undefined)[]} lines
 * @param {{ shared?: { ids: string[], line: (ids: string[]) => string }[], ownedOf?: (id: string) => string[],
 *   isProtected?: (path: string) => boolean, ravenseat?: string }} o
 *   ownedOf: a task's owned files, which are left out of the files to add.
 *   isProtected: a protected path (lib/ownedFilesAdd.js), named as one on the line and left out of its edit command.
 *   shared: a warning several tasks can have in common. It joins the line of each task that has one; the tasks without
 *   a warning of their own share one line, so the lines are never more than the tasks.
 * @returns {{ lines: string[], full: Record<string, string[]> }}
 */
function foldWarnings(ids, lines, { shared = [], ownedOf = () => [], isProtected = () => false, ravenseat = 'ravenseat' } = {}) {
  const own = new Map(ids.map((id) => [id, []]));
  const out = [];
  for (const line of lines.filter(Boolean)) {
    const id = lineTask(line, ids);
    if (id == null) out.push(line);
    else if (!own.get(id).includes(line)) own.get(id).push(line);
  }
  for (const s of shared) {
    const alone = s.ids.filter((id) => !own.get(id)?.length);
    for (const id of s.ids) if (!alone.includes(id) || alone.length === 1) own.get(id)?.push(s.line([id]));
    if (alone.length > 1) out.push(s.line(alone));
  }
  const full = {};
  for (const [id, all] of own) {
    if (all.length === 1) out.push(all[0]);
    if (all.length < 2) continue;
    full[id] = all;
    const kind = all.some((l) => /^WARNING/i.test(l)) ? 'WARNING' : 'NOTE';
    const add = filesToAdd(all, id, ownedOf(id) ?? [], isProtected);
    const said = all.filter((l) => !add.only.includes(l)).map((l) => shortWarning(l, id));
    if (add.guarded.length) said.unshift(`protected, in no ready command: ${add.guarded.join(', ')}`);
    // --files sets the list of a task that has none; --add-files never takes a file away.
    if (add.files.length)
      said.unshift(`files to add if the track changes them: ${ravenseat} edit ${id} --${add.none ? 'files' : 'add-files'} ${add.files.join(',')}`);
    out.push(`${kind}: ${id}: ${all.length} ${kind === 'NOTE' ? 'notes' : 'warnings'}: ${said.join('; ')}. In full: ${ravenseat} add --warnings ${id}`);
  }
  return { lines: out, full };
}

/**
 * A fingerprint of what the start checks read (warningLines): the task's fields and its mission's text. `add` keeps it,
 * so fill says all their warnings again when one of them changed.
 */
function startKey(t, missionText) {
  const parts = [t.title, t.class, t.content_min, t.owned_files, t.reads, t.shared_patch, t.hotspot_patch, t.labels, t.acceptance, t.done_when, t.no_criteria_reason, missionText];
  return require('node:crypto').createHash('sha256').update(JSON.stringify(parts.map((x) => x ?? null))).digest('hex').slice(0, 16);
}

module.exports = {
  addRulesText,
  foldWarnings,
  ownsProtectedLine,
  namesProtectedLine,
  namedProtectedNote,
  startKey,
  MAX_NAMED,
  SIZE_NOT_SET,
  MAX_TASK_MIN,
  OWNERSHIP_PROSE_MODES,
  setup,
  missionPaths,
  withoutListedSections,
  ownershipProse,
  ownershipProseLine,
  ownershipProseErrors,
  missionPathLine,
  filesQuestionId,
  FILES_CHOICES,
  protectedNamedPaths,
  notAFile,
  splitNotFiles,
  filesNeedingOwner,
  forbiddenPaths,
  banSentences,
  filesQuestion,
  filesQuestionCommandFor,
  filesQuestionLine,
  emptyOwnershipLine,
  sizeNotSet,
  sizeNotSetLine,
  tooBigLine,
  noCriteriaLine,
  wideCriteriaReason,
  estimateText,
  warningLines,
  questionItems,
  ownerQuestionNote,
  nearestPath,
  newMarked,
  newFilesErrors,
  ownedPathFindings,
  ownedPathErrors,
  ownedPathLines,
  testFileLine,
  sharedOwnerLine,
  tempPathLine,
  efficiencyLine,
  addCheckLines,
  strictAdd,
  guardReason,
  strictAddErrors,
  guardWordLine,
  SPLIT_MAX_POINTS,
  contentPoints,
  splitLine,
  editCheckLines,
  exportedNames,
  importsStem,
  callerHintLine,
  callerHintPrinted,
  failurePathsWanted,
};
