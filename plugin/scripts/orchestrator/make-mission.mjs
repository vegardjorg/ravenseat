#!/usr/bin/env node
// =============================================================
// make-mission.mjs: makes one mission per track (queue or a parallel wave). See docs/orchestration.md.
//
// Input:
//   --common <file>  the shared protocol (made by make-queue-common.mjs from docs/queue/mission-template.md).
//                   Placeholders: __BRANCH__ __HEAD__ __TRACK__ __BLOCK__
//   --track <file>    the track blocks, each in the form:
//                     =====A-1=====
//                     TITLE: TRACK A-1 (short name)
//                     BRANCH: queue/A-1   (optional; otherwise <branchPrefix><id> from queue.config.json)
//                     BLOCK: 0040–0049 (optional migrationBlock; free text after it is allowed)
//                     CLASS: D+   (optional; otherwise "class X" in the ## TRACK line)
//                     <empty line or anything>
//                     ## TRACK A-1 ... (track content)
//   --head <sha>    the commit tracks start from (or newer)
//   --out <folder>    where prompt-<TRACK>.md is written (default: the same folder as --track)
//
// The text is made in missionText.js:
//   - The class sections in the shared protocol (<!-- class: D D+ --> … <!-- /class -->) are only included when the
//     track class is in the list. An unknown class gives the whole protocol.
//   - Section pointers in the track content ("docs/x.md § 3", "docs/x.md#heading") get "(line A–B)" appended, computed
//     now. Relative paths are looked up from this tree and then mainTree (gitignored documents exist only there).
//   - TOKEN-15B: the prompt starts with the static part of the shared protocol (missionText.js splitProtocol), the same
//     bytes for every track of the class, so the prompt cache can reuse it. Then "# <title>", the read-first list, the
//     migration block, the protocol's per-track paragraphs under "## SHARED PROTOCOL, THE PART FOR THIS TRACK", the
//     track block and the checklist.
//   - The read-first list: "Read these in your first turn, all in the same turn:" and the existing repo paths the
//     track content names (a "Read also" section first, at most 12; missionText.js readFirstPaths), in three tiers
//     (must read, relevant range, other reference: missionText.js readFirstSizes). No paths, no block. A file only the
//     briefs or the catalog excerpt name is not in it (READ-FIRST-1).
//   - The task's documents come first in that list (roadmap 0p2 B3): optional header lines before the "## " heading,
//       READ: <entry>     a link to read ("docs/plan.md:6-7"), written by the queue from the plan entry and `sources`
//       PRIVATE: <label>  a private document (privatePaths read: false): a line that says to ask for an excerpt
//     and the mission's own paths fill what is left under the same cap of 12 (missionText.js readFirstList).
//   - A prompt with invisible or control characters (bidi overrides and the like) gets one WARNING line on stdout per
//     track, naming the code points only (FEEDBACK #77, lib/helperScan.js hiddenCharWarning).
//   - A track block that asks the track to run a queue itself gets one WARNING line too (missionText.js queueRunWarning).
//   - Every relative path in the list is placed for the agent's worktree, which is made from --head: a file that is
//     not in git at --head (gitignored, or not committed) gets its absolute path in the tree that has it, and a file
//     under privatePaths with read: false becomes a private line. Without git (or an unknown --head) paths stay as
//     written. A track block without header lines and with only committed paths gives the same text as before.
//   - CTX-SYMBOL-MAP-1: after the read-first list, "Where things are in your files": the lib/readOutline.js outline of
//     the queue task's owned files over 150 lines, at most 50 lines in all (outlineSection; mission.outline false = off).
//   - U5: every prompt ends with an 8-line checklist (missionText.js missionChecklist): owned files, the do-not list,
//     the acceptance criteria and the verify command, from the queue task with the same id when queue.json has one.
//
// Example:
//   node scripts/orchestrator/make-mission.mjs --common scratch/queue-common.md --track scratch/queue-track.md --head 849a5773
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Run as a script (fill and resume start it as a child), or imported by a unit test for the pure helpers below.
const IS_MAIN = require('./lib/projectRoot.js').startedAs(import.meta.url);
const O = require('./missionText.js');
const PP = require('./lib/privatePaths.js');
const { config } = require('./lib/queueConfig.js');

const K = config();
// This tree (may be a worktree) and mainTree (config().root is always mainTree).
const ROOT = require('./lib/projectRoot.js').roots().tree;
const MAIN_TREE = K.root;

/** Reads a referenced document: absolute path, otherwise relative to this tree and then mainTree. Null when missing. */
function readDocument(file) {
  const candidates = path.isAbsolute(file) ? [file] : [path.join(ROOT, file), path.join(MAIN_TREE, file)];
  for (const k of candidates) {
    try {
      return fs.readFileSync(k, 'utf8');
    } catch {
      // try the next candidate
    }
  }
  return null;
}

const lineCounts = new Map();
/**
 * The line count of a read-first file (readDocument's lookup), or null when it cannot be read. Cached per run. The
 * counting itself is lib/instructionSize.js lineCount (the one editor-style rule); this only adds the lookup and cache.
 */
function lineCount(file) {
  if (!lineCounts.has(file)) {
    const t = readDocument(file);
    lineCounts.set(file, t == null ? null : require('./lib/instructionSize.js').lineCount(t));
  }
  return lineCounts.get(file);
}

// Is a repo-relative path an existing file in this tree or mainTree (missionText.js repoFileExists: no escapes).
const existsInRepo = O.repoFileExists([ROOT, MAIN_TREE]);
// Which of the two trees holds it (the first one), for the absolute path of a file the agent's worktree will not have.
const rootOfFile = O.repoFileRoot([ROOT, MAIN_TREE]);

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const commonFile = arg('--common');
const trackFile = arg('--track');
const head = arg('--head');
if (IS_MAIN && (!commonFile || !trackFile || !head)) {
  console.error('use: make-mission.mjs --common <file> --track <file> --head <sha> [--out <folder>]');
  process.exit(2);
}
const out = IS_MAIN ? (arg('--out') ?? path.dirname(trackFile)) : '';
const common = IS_MAIN ? fs.readFileSync(commonFile, 'utf8') : '';
const track = IS_MAIN ? fs.readFileSync(trackFile, 'utf8') : '';

// ---- Placing a read-first path for the agent's worktree (roadmap 0p2 B3) -------------------------------------------
//
// The agent gets a new worktree made from --head. A file that exists here but is not in git at --head (gitignored, or
// not committed yet) is missing there, so a relative path would lead nowhere: it gets the absolute path in the tree
// that has it. The answer comes from one `git ls-tree` at --head, read the first time it is needed (only missions with
// a read-first list pay for it).

let headFiles; // undefined = not read yet; null = unknown (no git, unknown --head); otherwise the Set of paths at --head
/** Is the repo-relative path in git at --head? true/false, or null when that cannot be told. */
function inTree(rel) {
  if (headFiles === undefined) {
    try {
      const out = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', head], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 256 * 1024 * 1024,
      });
      headFiles = new Set(out.split('\0').filter(Boolean));
    } catch {
      headFiles = null; // error-ignored: no git or an unknown head: every path stays as written (the old behaviour)
    }
  }
  return headFiles ? headFiles.has(rel) : null;
}

/**
 * The path to write for a repo-relative file: null when it is private (privatePaths read: false; the agent gets a
 * line to ask for an excerpt instead), the absolute path when the worktree at --head will not have it, otherwise the
 * same relative path.
 */
function place(rel) {
  const closed = PP.matching(rel, K);
  if (closed && closed.read === false) return null;
  if (inTree(rel) !== false) return rel;
  const root = rootOfFile(rel);
  return root ? path.join(root, rel).replace(/\\/g, '/') : rel;
}

/**
 * A READ header entry ("docs/a.md", "docs/a.md:6-7" or an absolute path) placed like a mission path. Null when the
 * file is private (the queue already sends those as PRIVATE lines; this is the belt to that).
 */
function placeEntry(entry) {
  const m = entry.match(/^(.+?)(:\d+(?:-\d+)?)?$/);
  const file = m ? m[1] : entry;
  if (path.isAbsolute(file) || /^[A-Za-z]:/.test(file)) return entry;
  const at = place(file);
  return at === null ? null : `${at}${m?.[2] ?? ''}`;
}

/**
 * IN-5 item 1 (IN-3 owner question 2): the project's CLAUDE.queue.md when the agent's worktree will not have it
 * (gitignored, or never committed): its absolute main-tree path, first in every read-first list, the same way an
 * ignored plan file is placed. CLAUDE.md's "@CLAUDE.queue.md" import has nothing to load in such a worktree, so this
 * line is the only way the track sees the queue's rules. Null for a tracked file (no change: the worktree has it and
 * CLAUDE.md imports it), a missing file, or no git (inTree unknown). Friction: none; one list line, only for projects
 * that keep the file local.
 */
function queueRulesLink() {
  // The root or the opt-in .ravenseat/ folder (IN-5): projectRoot.configHome decides.
  const rel = path.relative(MAIN_TREE, require('./lib/projectRoot.js').configHome(MAIN_TREE).rulesFile).split(path.sep).join('/');
  if (inTree(rel) !== false) return null;
  const root = rootOfFile(rel);
  return root ? path.join(root, rel).replace(/\\/g, '/') : null;
}

/** The values of one header key ("READ", "PRIVATE") in the lines above the track's "## " heading. */
const headerValues = (header, key) =>
  header
    .filter((l) => l.startsWith(`${key}:`))
    .map((l) => l.slice(key.length + 1).trim())
    .filter(Boolean);

let queueTasks; // undefined = not read yet
/**
 * The queue task of this track id (owned files, reads, acceptance, done command for the checklist), or null. A fix
 * round's id (K1-r1) resolves to its base task (missionText.js checklistTask).
 */
function queueTask(id) {
  if (queueTasks === undefined) {
    try {
      const q = JSON.parse(fs.readFileSync(path.join(require('./lib/queueConfig.js').dataFolder(), 'queue.json'), 'utf8'));
      queueTasks = Array.isArray(q?.tasks) ? q.tasks : [];
    } catch {
      queueTasks = []; // error-ignored: a wave without a queue; the checklist then points to the mission
    }
  }
  return O.checklistTask(queueTasks, id);
}

/** qa.evidenceLabels as receive reads it (lib/logic/evidence.js qaConfig); the default list when that cannot be read. */
function evidenceLabels() {
  try {
    return require('./lib/logic/evidence.js').qaConfig(K.qa).evidenceLabels;
  } catch {
    return ['visual']; // error-ignored: the default of qa.evidenceLabels
  }
}

// ---- Where things are in the owned files (CTX-SYMBOL-MAP-1) ---------------------------------------------------------
//
// Tracks needed a median of about 23 tool calls before their first edit, many of them finding things in files they
// already own. The mission gets the lib/readOutline.js outline (top-level declarations and headings with line numbers)
// of each owned file over OUTLINE_MIN_LINES lines, at most OUTLINE_CAP lines in all, in the per-track part after the
// shared cache prefix. The small first step of plan entry PL-CODE-INDEX-WITH-SYMBOL-1 (no reference graph, no ranking).
// Off: mission.outline false in queue.config.json. Fails open: any error gives no section.

/** Owned files with more lines than this get an outline. */
export const OUTLINE_MIN_LINES = 150;
/** The section's cap in lines (file lines, entries and "+N more" lines together; the two heading lines not counted). */
export const OUTLINE_CAP = 50;
/** The fewest lines a file gets in the section (its own line, at least one entry, a "+N more" line). */
const OUTLINE_FILE_MIN = 3;

/** Is the mission outline on (mission.outline, default on). */
export const outlineEnabled = (cfg) => cfg?.mission?.outline !== false;

/**
 * The "Where things are in your files" section for the owned files, or '' (off, no file over the line limit, no
 * entries, or any error).
 * @param {string[]} files  repo-relative owned files
 * @param {{ read: (rel: string) => string|null, enabled?: boolean, cap?: number, minLines?: number }} o
 *   read = the file's text, or null when it is missing, outside the repo or private
 * @returns {string}
 */
export function outlineSection(files, o) {
  try {
    if (!o || o.enabled === false || !Array.isArray(files)) return '';
    const R = require('./lib/readOutline.js');
    const countLines = require('./lib/instructionSize.js').lineCount;
    const cap = o.cap ?? OUTLINE_CAP;
    const minLines = o.minLines ?? OUTLINE_MIN_LINES;
    const found = [];
    for (const rel of [...new Set(files.filter((f) => typeof f === 'string' && f))]) {
      const kind = R.outlineKind(rel);
      if (!kind) continue;
      const text = o.read(rel);
      if (typeof text !== 'string') continue;
      const lines = countLines(text);
      if (lines <= minLines) continue;
      const got = R.outlineEntries(text, kind.id, { max: cap });
      if (got && got.entries.length) found.push({ rel, lines, ...got });
    }
    if (!found.length) return '';
    const rows = [];
    let left = cap;
    let shown = 0;
    for (const f of found) {
      if (left < OUTLINE_FILE_MIN) break;
      // An even share of what is left, so a later file still gets its lines.
      const share = Math.max(OUTLINE_FILE_MIN, Math.floor(left / (found.length - shown)));
      const room = Math.min(share, left) - 1;
      const keep = f.total > room ? room - 1 : f.total;
      const part = [`- ${f.rel} (${f.lines} lines)`, ...f.entries.slice(0, keep).map((e) => `  ${e.line}: ${e.text}`)];
      if (f.total > keep) part.push(`  +${f.total - keep} more (Grep -n)`);
      rows.push(...part);
      left -= part.length;
      shown++;
    }
    if (shown < found.length) rows.push(`- +${found.length - shown} more files over ${minLines} lines (Grep -n)`);
    return [
      '## Where things are in your files',
      'Top-level declarations and headings (line: text) of your owned files over ' +
        `${minLines} lines: Read around these with offset and limit instead of searching.`,
      ...rows,
    ].join('\n');
  } catch {
    return ''; // error-ignored: the outline only adds text; a mission without it is the old mission
  }
}

/**
 * The prompt from its parts: the shared prefix first (byte-identical for every track of the class, so the prompt cache
 * reuses it), then the track's own parts. The outline sits in the per-track part, right after the read-first list.
 */
export function composePrompt({ prefix, title, readLine = '', outline = '', blockLine = '', restBlock = '', body, checklist }) {
  const outlineLine = outline ? `${outline}\n\n` : '';
  return `${prefix ? `${prefix}\n\n` : ''}# ${title}\n\n${readLine}${outlineLine}${blockLine}${restBlock}${body}\n\n${checklist}\n`;
}

/** An owned file's text for the outline: only an existing repo path that is not private, from this tree or mainTree. */
function ownedText(rel) {
  if (!existsInRepo(rel)) return null;
  const closed = PP.matching(rel, K);
  if (closed && closed.read === false) return null;
  return readDocument(rel);
}

// Swaps placeholders with split/join, never String.replace (a replacement containing "$'" duplicates text).
const swap = (s, from, to) => s.split(from).join(to);

// The heading above the protocol's per-track paragraphs (TOKEN-15B). lib/sharedProtocol.js strips from the first
// "## SHARED PROTOCOL" heading to "## TRACK", so the review copy loses both protocol parts, as before.
const REST_HEADING = '## SHARED PROTOCOL, THE PART FOR THIS TRACK (binding)';

// Ids may contain hyphens and dots (for example A-1a), not just \w.
const parts = track.split(/^=====([A-Za-z0-9._-]+)=====\r?\n/m).slice(1);
if (IS_MAIN && parts.length === 0) {
  console.error('found no track blocks (=====ID=====)');
  process.exit(1);
}
for (let i = 0; i < parts.length; i += 2) {
  const id = parts[i];
  const lines = parts[i + 1].split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('## '));
  // TITLE, BLOCK and BRANCH come from the header only (above the "## " heading), never from the mission text, where a
  // quoted line could change the branch or the migration block (audit P0-3, 11.12).
  const head0 = start >= 0 ? lines.slice(0, start) : lines;
  const title = (head0.find((l) => l.startsWith('TITLE:')) ?? `TITLE: TRACK ${id}`)
    .slice('TITLE:'.length)
    .trim();
  const block = (head0.find((l) => l.startsWith('BLOCK:')) ?? 'BLOCK: (none)').slice('BLOCK:'.length).trim();
  // Optional BRANCH: line; otherwise <branchPrefix><id> (default queue/<id>).
  const branch = (head0.find((l) => l.startsWith('BRANCH:')) ?? `BRANCH: ${K.branchPrefix}${id}`).slice('BRANCH:'.length).trim();
  const raw = lines
    .slice(start >= 0 ? start : 0)
    .join('\n')
    .trim();
  const body = O.sectionPointers(raw, readDocument);
  // The task's documents from the header lines (only above the "## " heading: the mission text below cannot add any).
  const header = start >= 0 ? lines.slice(0, start) : [];
  const rules = queueRulesLink();
  const links = rules ? [rules] : [];
  const privateLinks = [];
  for (const e of headerValues(header, 'READ')) {
    const placed = placeEntry(e);
    if (placed === null) privateLinks.push(e);
    else links.push(placed);
  }
  privateLinks.push(...headerValues(header, 'PRIVATE'));
  // The files to read in one turn with parallel calls: the task's documents first, then the paths the track block
  // names (only existing paths inside the repo), placed for the agent's worktree, all under the one cap.
  const list = O.readFirstList(raw, existsInRepo, { links, privateLinks, place });
  // TOKEN-15: big files get their size, counted here (a range to widen, or a reference to grep first).
  // TOKEN-15B: in tiers; the task's own links are must reads, with their range.
  const readFirst = O.readFirstSizes(O.sectionPointers(O.readFirstBlock(list.read), readDocument), lineCount, undefined, {
    must: links,
  });
  // Private documents: a line each right under the list (never through sectionPointers: nothing is read from them here).
  const privateText = O.privateBlock(list.private);
  const cls = O.classFromBlock(parts[i + 1]);
  // TOKEN-15: the task sections (<!-- when: … -->) follow the queue task: a fix round gets the short forms, and the
  // gate, QA evidence and threat model rules only reach the tasks they apply to. No queue task: the full text.
  const task = queueTask(id);
  // HOTFIX-LEVEL-1: a `TEST-LEVEL: lint` header line (resume --test-level lint) swaps the test steps for the lint rules.
  const testLevel = O.testLevelOf(head0);
  const flags = O.missionFlags({ task, body: raw, cls, evidenceLabels: evidenceLabels(), testLevel, gates: K.gates, protectedPaths: K.protectedPaths });
  // TOKEN-15B: the static protocol first, byte-identical for every track of the class (the prompt cache reuses it),
  // then everything that is this track's own: title, read-first list, migration block, the protocol's per-track
  // paragraphs (placeholders, fix-round and other flag sections), the track block and the checklist.
  const { prefix, rest: restRaw } = O.splitProtocol(common, cls, flags);
  const fullLength = O.filterClass(common, cls).length;
  let rest = restRaw;
  rest = swap(rest, '__BRANCH__', branch);
  rest = swap(rest, '__HEAD__', head);
  rest = swap(rest, '__TRACK__', id);
  rest = swap(rest, '__BLOCK__', block);
  const text = [prefix, rest].filter(Boolean).join('\n\n');
  const file = path.join(out, `prompt-${id}.md`);
  const blockLine = block === '(none)' ? '' : `Migration block: ${block}\n\n`;
  const readBlock = [readFirst, privateText].filter(Boolean).join('\n');
  const readLine = readBlock ? `${readBlock}\n\n` : '';
  // U5: the checklist last (recency), from the queue task when there is one (missionText.js missionChecklist).
  // tests.runFiles null = no runner named (V3, P1-11); class U gets no test clause.
  const checklist = O.missionChecklist(task, { cli: require('./lib/projectRoot.js').cliCommand(), tests: K.tests?.runFiles ?? null, cls, testLevel, held: O.heldFiles(task, queueTasks), testSize: require('./lib/testRoom.js').missionLine(K.testWeakening) });
  // The lint rules at the end of the per-track part (after the protocol they override), from code, so a project's own
  // template without the `tests` sections gets them too. The lint commands are the quick gate's lint steps.
  const lintRules =
    testLevel === 'lint'
      ? O.lintLevelBlock({ lint: (Array.isArray(K.gates?.quick) ? K.gates.quick : []).filter((c) => /\blint\b/i.test(String(c))) })
      : '';
  const restText = [rest, lintRules].filter(Boolean).join('\n\n');
  const restBlock = restText ? `${REST_HEADING}\n\n${restText}\n\n` : '';
  // CTX-SYMBOL-MAP-1: the outline of the owned files over 150 lines, after the shared prefix (prompt cache untouched).
  const outline = outlineSection(task?.owned_files ?? [], { read: ownedText, enabled: outlineEnabled(K) });
  const prompt = composePrompt({ prefix, title, readLine, outline, blockLine, restBlock, body, checklist });
  fs.writeFileSync(file, prompt);
  // FEEDBACK #77: the prompt is copied byte for byte, so a hidden bidi or control character in the mission reaches the
  // agent unseen. One WARNING line naming the code points (lib/helperScan.js); fill and resume pass it on.
  const hidden = require('./lib/helperScan.js').hiddenCharWarning(id, prompt, 'prompt');
  if (hidden) console.log(hidden);
  // TRIAL-IN-TRACK-1: from the track block only; the shared protocol names queue commands of its own.
  const queueRun = O.queueRunWarning(id, raw);
  if (queueRun) console.log(queueRun);
  // The catalog excerpt's size from its own heading (lib/catalogExcerpt.js), so its cost shows per track.
  const excerpt = require('./lib/catalogExcerpt.js').tokensInMission(body);
  console.log(
    `wrote ${file} (class ${cls ?? 'unknown, whole protocol'}, shared ${text.length} chars` +
      (text.length !== fullLength ? ` of ${fullLength} (${O.flagText(flags)})` : '') +
      `${excerpt ? `, catalog excerpt about ${excerpt.tokens} of ${excerpt.cap} tokens` : ''})`,
  );
}
