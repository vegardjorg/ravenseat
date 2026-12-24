// =============================================================
// briefs.js: category briefs, short owner-editable checklists in the mission (BR-1,
// plans/track-context-research-2026-12-06.md section 4).
//
// WHY: proven practice (checklists, Definition of Ready, standard work) works when the list is short, done at a set
// moment and specific to the situation. A brief is one Markdown file in docs/queue/briefs/ (in the opt-in one-folder
// layout .ravenseat/queue/briefs/): a short frontmatter and a body of at most MAX_BODY_LINES lines. The folder is a
// protected path (lib/queueConfig.js protectedPaths), so a track never edits the rules it is judged by.
//
// Selection comes from task fields only, never from the mission text and never from a model: frontmatter `applies`
// with the same dimensions and the same matching as the catalog (lib/catalog.js appliesMatch: class, domain, project,
// feature, label), or `paths`, a list of globs of which one matches a file in the task's owned_files, shared_patch or
// reads (BRIEF-PATHS-1: a task that changes guard code often has another domain), or `always: true`. Over the cap (MAX_BLOCKS blocks, MAX_TOKENS tokens) the most specific match wins
// (label, feature, project, domain and paths, class, then always), and the heading names what was cut.
//
// Fixed defaults, no setting (owner 18.12, scope freeze 14.12): always on. Without a briefs folder, or with nothing
// that matches, nothing is added and the mission is byte-identical to before. Friction: a few short lines in the
// mission; a brief never adds a question or a stop. Fails open: an unreadable folder or file gives no brief, never a
// lost mission. A path that matches no tracked file is one WARN in doctor (stalePaths), nothing else. The review package lists the ids the track got (packageText). Tested in lib/__tests__/briefs.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** At most this many blocks per mission. */
const MAX_BLOCKS = 3;
/** At most this many tokens for the blocks together (a token is counted as 4 characters, as lib/catalogExcerpt.js does). */
const MAX_TOKENS = 600;
/** At most this many body lines per brief; the rest is cut (owner 18.12: keep each brief short). */
const MAX_BODY_LINES = 12;
/** How specific a match is: lower wins over the cap. */
const RANK = Object.freeze({ label: 0, feature: 1, project: 2, domain: 3, paths: 3, class: 4, always: 5 });
const ID_RE = /^[A-Z][A-Za-z0-9]{0,15}$/;
const TITLE_MAX = 80;
const HEADING = '**Briefs for this task**';

/** The characters per token are the catalog excerpt's (required on use, as catalog.js is below), so the two counts agree. */
const tokensOf = (s) => Math.round(String(s).length / require('./catalogExcerpt.js').CHARS_PER_TOKEN);

/**
 * The briefs folder of a tree (docs/queue/briefs, or .ravenseat/queue/briefs in the one-folder layout). Named as in
 * lib/catalog.js, but another folder: what the two share is projectRoot.js configHome.
 */
function dirIn(tree, fsLike = fs) {
  return path.join(require('./projectRoot.js').configHome(tree, { fs: fsLike }).docsDir, 'briefs');
}

/**
 * One brief from its file: the file name, the id (frontmatter `id`, else the file name up to the first "-", e.g. R-ready.md = R),
 * title, applies, paths ([] when it is not a list of strings), always and the body lines (blank lines dropped, at most
 * MAX_BODY_LINES). null when it has no frontmatter, no usable id or no body.
 * @returns {{ file: string, id: string, title: string, applies: object|null, paths: string[], always: boolean, body: string[], cutLines: number }|null}
 */
function parseBrief(name, source) {
  const C = require('./catalog.js');
  const fm = C.parseFrontmatter(source);
  if (!fm.data) return null;
  const d = fm.data;
  const fromName = String(name).replace(/\.md$/i, '').split('-')[0];
  const id = typeof d.id === 'string' && ID_RE.test(d.id.trim()) ? d.id.trim() : ID_RE.test(fromName) ? fromName : null;
  if (!id) return null;
  const title = (typeof d.title === 'string' ? d.title : '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, TITLE_MAX) || id;
  const applies = C.appliesProblems(d.applies ?? null);
  const all = fm.body.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  if (!all.length) return null;
  return {
    file: String(name),
    id,
    title,
    applies,
    paths: Array.isArray(d.paths) && d.paths.every((p) => typeof p === 'string' && p.trim()) ? d.paths : [],
    always: d.always === true,
    body: all.slice(0, MAX_BODY_LINES),
    cutLines: Math.max(0, all.length - MAX_BODY_LINES),
  };
}

/** A brief file over this size is left out (a brief is a dozen short lines; M2 review 18.12). */
const MAX_FILE_BYTES = 64 * 1024;

/** Is `child` (a real path) inside `parent` (a real path)? Case-folded on Windows. */
function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * The text of one brief file, or null when it may not be read (M2 review 18.12): a link (symlink or junction), a path
 * whose real place is outside the briefs folder, not a regular file, or over MAX_FILE_BYTES. Fails closed (null) on
 * anything it cannot check. `realDir` is the folder's own real path.
 */
function briefText(dir, realDir, name, fsLike = fs) {
  const p = path.join(dir, name);
  const st = fsLike.lstatSync(p);
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
  const real = fsLike.realpathSync(p);
  if (!within(realDir, real)) return null;
  const text = fsLike.readFileSync(real, 'utf8');
  return Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES ? null : text;
}

/**
 * Every brief in a folder, by file name (README.md and files that do not parse are left out); [] when it is missing.
 * Only regular files inside the folder are read (briefText): a link out of it is left out (M2).
 */
function readBriefs(dir, fsLike = fs) {
  let names = [];
  let realDir = null;
  try {
    realDir = fsLike.realpathSync(dir);
    names = fsLike.readdirSync(dir).filter((n) => /\.md$/i.test(n) && n.toLowerCase() !== 'readme.md').sort();
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const n of names) {
    let b = null;
    try {
      const text = briefText(dir, realDir, n, fsLike);
      if (text != null) b = parseBrief(n, text);
    } catch {
      // error-ignored: an unreadable brief is left out, the others still come
    }
    if (b && !seen.has(b.id)) {
      seen.add(b.id);
      out.push(b);
    }
  }
  return out;
}

/**
 * Does a brief reach a task, from the task's fields only? With `applies`: lib/catalog.js appliesMatch, ranked by the
 * most specific dimension it names. With `paths`: a glob matches a file the task names (lib/catalog.js covers). When both
 * match, the more specific counts. `always: true` counts when the brief has no `applies`, also when its `paths` match no
 * file; beside `applies` it does not count. Returns { rank, why } or null.
 */
function matchOf(brief, task, { register = null } = {}) {
  const C = require('./catalog.js');
  const why = brief.applies ? C.appliesMatch(brief.applies, task, { register }) : null;
  const byApplies = why ? { rank: Math.min(...Object.keys(brief.applies).map((k) => RANK[k] ?? RANK.always)), why } : null;
  if (byApplies && byApplies.rank <= RANK.paths) return byApplies;
  if (brief.paths?.length && require('./catalogExcerpt.js').scopeOf(task).some((f) => C.covers(brief, f))) return { rank: RANK.paths, why: 'files' };
  if (byApplies) return byApplies;
  return brief.always && !brief.applies ? { rank: RANK.always, why: 'always' } : null;
}

/**
 * One line per brief path that matches no tracked file (BRIEF-STALE-1): the file was moved or split, and the brief is then
 * silently not chosen. The match is the one that chooses a brief (lib/catalog.js covers). Only cli/doctor.mjs asks. Pure.
 * @param {{ file: string, paths: string[] }[]} briefs readBriefs' result
 * @param {string[]|null} files the tracked files; null (git cannot list them) gives no line
 * @returns {string[]}
 */
function stalePaths(briefs, files) {
  if (!Array.isArray(files)) return [];
  const { covers } = require('./catalog.js');
  return briefs.flatMap((b) => b.paths.filter((p) => !files.some((f) => covers({ paths: [p] }, f))).map((p) => `${b.file}: the path "${p}" matches no tracked file`));
}

/** The lines of one block in the mission. */
function blockLines(b, why) {
  return [
    `Brief ${b.id}: ${b.title} (${why})`,
    ...b.body,
    ...(b.cutLines ? [`(${b.cutLines} more line(s) cut: a brief has at most ${MAX_BODY_LINES})`] : []),
  ];
}

/**
 * The briefs for a task under the cap: the matches by rank (then id), each taken while the blocks and the tokens fit.
 * @returns {{ picked: { brief: object, why: string, lines: string[] }[], cut: { id: string, reason: string }[], tokens: number }}
 */
function choose(briefs, task, { register = null, maxBlocks = MAX_BLOCKS, maxTokens = MAX_TOKENS } = {}) {
  const hits = [];
  for (const b of briefs ?? []) {
    const m = matchOf(b, task, { register });
    if (m) hits.push({ brief: b, ...m });
  }
  hits.sort((a, b) => a.rank - b.rank || (a.brief.id < b.brief.id ? -1 : a.brief.id > b.brief.id ? 1 : 0));
  const picked = [];
  const cut = [];
  let tokens = 0;
  for (const h of hits) {
    const lines = blockLines(h.brief, h.why);
    const t = tokensOf(lines.join('\n'));
    if (picked.length >= maxBlocks) cut.push({ id: h.brief.id, reason: `over ${maxBlocks} blocks` });
    else if (tokens + t > maxTokens) cut.push({ id: h.brief.id, reason: `over ${maxTokens} tokens` });
    else {
      picked.push({ brief: h.brief, why: h.why, lines });
      tokens += t;
    }
  }
  return { picked, cut, tokens };
}

/**
 * The mission section: the heading (which blocks, their tokens, the cap, what was cut) and the blocks. [] when
 * nothing matched and nothing was cut (the mission stays byte for byte).
 * @returns {{ lines: string[], ids: string[], picked: { id: string, title: string, why: string }[], tokens: number,
 *   cut: { id: string, reason: string }[] }}
 */
function section(briefs, task, o = {}) {
  const { picked, cut, tokens } = choose(briefs, task, o);
  const ids = picked.map((p) => p.brief.id);
  const brief = picked.map((p) => ({ id: p.brief.id, title: p.brief.title, why: p.why }));
  if (!picked.length && !cut.length) return { lines: [], ids, picked: brief, tokens: 0, cut };
  const cutText = cut.length ? `; cut: ${cut.map((c) => `${c.id} (${c.reason})`).join(', ')}` : '';
  const lines = [
    `${HEADING} (${ids.join(', ') || 'none'}; about ${tokens} of at most ${MAX_TOKENS} tokens${cutText}): short checklists the owner keeps in docs/queue/briefs/, chosen from the task's fields. Work through them; they add no question and no stop.`,
  ];
  for (const p of picked) lines.push('', ...p.lines);
  return { lines, ids, picked: brief, tokens, cut };
}

/**
 * The section for a task from the briefs on disk (default the main tree), or null when there is none or anything
 * fails (the briefs are guidance; a mission is never lost over them).
 * @param {object} task
 * @param {{ root?: string, register?: object|null, fsLike?: typeof fs }} [o]
 */
function forTask(task, { root, register = null, fsLike = fs } = {}) {
  try {
    const tree = root ?? require('./queueConfig.js').config().root;
    if (!tree) return null;
    const s = section(readBriefs(dirIn(tree, fsLike), fsLike), task, { register });
    return s.lines.length ? s : null;
  } catch {
    // error-ignored: the mission is made without briefs
    return null;
  }
}

/**
 * BR-3: the briefs a task's mission gets, as `<id>@<version>` (version: the first 6 hex characters of a sha1 over the
 * brief's title and body, not the match reason), so statistics can count fix rounds per brief set and a rewritten brief counts as a new one. Stamped
 * on the task at start (cli/tracks.mjs markStarted, field `briefs`). [] when none matches or a brief cannot be read;
 * undefined when anything else fails (the field is then left out, never a lost start).
 * @returns {string[]|undefined}
 */
function stamp(task, { root, register = null, fsLike = fs } = {}) {
  try {
    const tree = root ?? require('./queueConfig.js').config().root;
    if (!tree) return [];
    const { picked } = choose(readBriefs(dirIn(tree, fsLike), fsLike), task, { register });
    const hash = (lines) => require('node:crypto').createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 6);
    return picked.map((p) => `${p.brief.id}@${hash([p.brief.title, ...p.brief.body])}`);
  } catch {
    // error-ignored: the start goes on without the stamp
    return undefined;
  }
}

/**
 * The review package section (00-package.md): the brief ids the track's mission had, so the reviewer can cite
 * "brief R item 2". '' when there were none (the package stays byte for byte). `queue` (the queue.json object) gives
 * the projects register when no `register` is passed, so a brief chosen by a project the task gets through its prefix
 * is listed here as it was in the mission (M1 review 18.12; the mission passes queue.projects the same way).
 * A started task has the ids in its stamp (`briefs`), and those are listed: its files can have grown since, so the briefs
 * that fit it now but are not in the stamp are named apart, and one the cap leaves out keeps its reason (it can have been cut
 * at the start too). Without a stamp the task's fields as they are now decide.
 * @param {object} task
 * @param {{ root?: string, register?: object|null, queue?: object|null, fsLike?: typeof fs }} [o]
 */
function packageText(task, { queue = null, register, ...o } = {}) {
  const s = forTask(task, { ...o, register: register !== undefined ? register : (queue?.projects ?? null) });
  const stamped = Array.isArray(task.briefs) ? task.briefs.map((b) => String(b).split('@')[0]) : null;
  if (stamped ? !stamped.length : !s) return '';
  const out = ['', '## Briefs the track got', ''];
  if (stamped) {
    for (const id of stamped) {
      const p = s?.picked.find((x) => x.id === id);
      out.push(p ? `- ${id}: ${p.title} (${p.why})` : `- ${id} (chosen at the start)`);
    }
    const later = (s?.picked ?? []).filter((x) => !stamped.includes(x.id)).map((x) => x.id);
    if (later.length) out.push(`- Fits the task now, but was not in the mission it started with: ${later.join(', ')}`);
  } else for (const p of s.picked) out.push(`- ${p.id}: ${p.title} (${p.why})`);
  const cut = (s?.cut ?? []).filter((c) => !stamped?.includes(c.id));
  if (cut.length) out.push(`- Cut over the cap: ${cut.map((c) => `${c.id} (${c.reason})`).join(', ')}`);
  out.push('', 'Cite a missed item as "brief <id> item <n>" in a finding.');
  return `${out.join('\n')}\n`;
}

module.exports = {
  MAX_BLOCKS,
  MAX_TOKENS,
  MAX_BODY_LINES,
  HEADING,
  dirIn,
  parseBrief,
  readBriefs,
  matchOf,
  stalePaths,
  choose,
  section,
  forTask,
  stamp,
  packageText,
};
