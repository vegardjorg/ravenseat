// =============================================================
// compactRestore.js: the extra blocks hook-after-compact.mjs adds back after a compaction (U5). Small, deterministic and
// bounded, so a compacted session keeps what the summary tends to lose:
//
//   SHELL_GIT_BLOCK              the shell shape and git rules of CLAUDE.queue.md in six bullets (about 120 tokens), for
//                                the bound orchestrator and for a queue track
//   ownerMessages(text, o)       excerpts of the owner's last real messages from a transcript tail: a long one keeps its
//                                start and end with the cut marked, total bounded, secrets redacted (lib/askBundle.js redact);
//                                tool results, system and hook text skipped
//   ownerBlock(list)             those messages as one block (at most about 250 tokens)
//   trackTaskFor(queue, o)       the queue task a session in a worktree works on: RAVENSEAT_TASK_ID, else its branch
//   trackBlock(task, git)        id, owned files, acceptance, done command, `git status --short` (bounded) and the last
//                                three commits, for a track session after its compaction (about 200 tokens)
//   snapshotLines(facts)         the deterministic 10-15 line snapshot PreCompact writes: branch, git status --short,
//                                active wait runs (<dataFolder>/runs/) and the last three commits
//   writeSnapshot / readSnapshot the snapshot per session in <dataFolder>/compact-snapshot.json (family compact-snapshot),
//                                newest SNAPSHOT_KEEP sessions kept; independent of the handover note
//   gitFacts(cwd)                the git reads above, each with a short timeout; never throws
//
// Why: the summary drifts with every compaction, and a track got nothing back at all (`if (!bound) return;`). Reading
// these facts again from git, queue.json and the transcript costs no model tokens until they are injected, and each
// block has a hard cap. Never throws: every reader fails open to "nothing".
// Tested in tests/orchestrator/lib/__tests__/compactRestore.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/** Six bullets from CLAUDE.queue.md ("Shell shape" and "Git"), fixed text so the cost is known (about 120 tokens). */
const SHELL_GIT_BLOCK = [
  'Shell shape and git (CLAUDE.queue.md):',
  '- One command per call: no `&&` or `;`, no `cd` into the project or a worktree; absolute paths.',
  '- Write or Edit for files, never a heredoc, `cat >`, `>>`, `tee` or `node -e`; Read for files, not `cat`.',
  '- `ravenseat`, never `node …/queue.mjs`; queue data via `ravenseat info <id> --json`.',
  '- Commit with a pathspec: `git commit -m "..." -- <paths>` (new files: `git add` first).',
  '- Never push without the owner\'s word ("push"), never force push; `ravenseat merge`, never a hand `git merge`.',
].join('\n');

/** Limits of the owner block. */
const OWNER_MAX = 5;
const OWNER_EACH = 150;
const OWNER_TOTAL = 1_000; // characters, about 250 tokens
/** Marks what was cut out of the middle of an owner message. */
const OWNER_CUT = ' […] ';
/** Bytes read from the end of the transcript for the owner messages. */
const OWNER_TAIL_BYTES = 2 * 1024 * 1024;

/** Limits of the track block and the snapshot. */
const STATUS_LINES = 8;
const TRACK_MAX = 900; // characters, about 225 tokens
const SNAPSHOT_MAX_LINES = 15;
const SNAPSHOT_KEEP = 10;
const RUNS_MAX = 3;

/** The snapshot's storage family (lib/store/families.js); read and written through the Store, never a path of its own. */
const SNAPSHOT_FAMILY = 'compact-snapshot';
const storeOf = (folder) => require('./store/index.js').openStore({ folder });

/** A text that is not the owner's own words: hook output, system reminders, notifications, slash command echoes. */
const NOT_OWNER = /^\s*(?:<[a-z][\w-]*[\s>]|\[hook-|\[Request interrupted|Caveat:|This session is being continued)/i;
/** How an agent's plain hand-back opens (the same text as HANDBACK_TEXT in approval/transcript.js, which does not export it). */
const HANDBACK_TEXT = /^\s*(?:\[Subagent hand-back\]|Another Claude session sent a message)/i;

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** At most `n` characters: the start and the end, the end a little longer (a condition often stands last), the cut marked. */
function cutMiddle(s, n) {
  if (s.length <= n) return s;
  const room = Math.max(0, n - OWNER_CUT.length);
  const tail = Math.ceil(room * 0.6);
  return `${s.slice(0, room - tail)}${OWNER_CUT}${s.slice(s.length - tail)}`;
}
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** About four characters per token: the estimate the hooks use elsewhere for the cost of an injected block. */
const tokensOf = (s) => Math.ceil(String(s ?? '').length / 4);

/** The last `bytes` of a file as text, or '' (and whether the read began at the start). Never throws. */
function readTail(file, bytes = OWNER_TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return { text: buf.toString('utf8'), fromStart: len === size };
  } catch {
    return { text: '', fromStart: true };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // error-ignored: the read is done
      }
    }
  }
}

/** The redacted text (lib/askBundle.js redact: the secretScan patterns, JWTs, Bearer values, the .env literals). */
function redacted(s) {
  try {
    return require('./askBundle.js').redact(s).text;
  } catch {
    return '[REDACTED:unavailable]'; // fail closed: no redaction, no text
  }
}

/**
 * The owner's last real messages in a transcript (JSON lines), oldest first: user rows with plain text, not meta, not a
 * notification, no scheduled or loop prompt, no agent hand-back, no tool result, not the compaction summary and not hook or
 * system text. The text beside an image counts.
 * Each message is one line, redacted, and cut in the middle to `each` characters; the newest come first under `total`.
 * @param {string} text the transcript or its tail
 * @param {{ fromStart?: boolean, max?: number, each?: number, total?: number }} [o]
 * @returns {string[]}
 */
function ownerMessages(text, { fromStart = false, max = OWNER_MAX, each = OWNER_EACH, total = OWNER_TOTAL, host, client = null } = {}) {
  const lines = String(text ?? '').split('\n');
  if (!fromStart) lines.shift(); // a partial line at the cut
  // The host session's adapter (lib/hostSession.js, HN-3b; `host` is currentHost's { env, cursor }); a host without
  // entries gives no owner messages. A hook gives its own adapter (`client`): the transcript in its payload is that
  // client's, whatever host is recorded (HOST-AUDIT-FIX-1).
  const E = client ? client.entries : require('./hostSession.js').hostPart('entries', host);
  if (!E) return [];
  const found = [];
  for (let i = lines.length - 1; i >= 0 && found.length < max; i--) {
    const l = lines[i];
    if (!l.includes('"user"')) continue;
    const r = E.parse(l);
    if (r === undefined) continue;
    const e = E.entry(r);
    if (e.kind !== 'user' || e.meta || e.notification) continue;
    if (e.compactSummary || e.sidechain) continue;
    if (e.raw?.turnOrigin === 'scheduled') continue; // a loop or cron prompt, also when the row is marked human
    // A tool result or any other block is not the owner's words; an image is skipped, the text beside it is kept.
    if (e.parts && e.parts.some((p) => p.kind !== 'text' && !(p.kind === 'other' && p.type === 'image'))) continue;
    // Block by block: a hook text after the owner's own (behind an image, say) is dropped, not taken as the message's end.
    let own = e.parts ? e.parts.filter((p) => p.kind === 'text').map((p) => String(p.text ?? '')) : [String(e.text ?? '')];
    // The row's origin says who wrote it (as in approval/transcript.js, pushBatch.js and skillGuard.js): only "human" is
    // the owner, whatever tag another row starts with (a peer session's message). In the owner's row, text after a
    // reminder in the same block is kept too.
    const origin = e.raw?.origin;
    if (origin != null) {
      if (origin.kind !== 'human') continue;
      own = own.map((x) => (NOT_OWNER.test(x) ? (require('./approvalAsk.js').ownerTextOutsideFrames(x) ?? '') : x));
    } else if (/^\s*<system-reminder[\s>]/i.test(own[0] ?? '')) continue; // no origin: the tag tells, the untagged blocks go too
    // Any other tag drops only its own block: the owner's text comes after an IDE tag (ide_opened_file).
    const words = own.filter((x) => !NOT_OWNER.test(x)).join(' ');
    if (require('./approval/transcript.js').isLoopRow(words)) continue; // a loop prompt known by its text, with no turnOrigin
    const t = oneLine(words);
    if (!t || HANDBACK_TEXT.test(t)) continue;
    found.push(cutMiddle(redacted(t), each));
  }
  const out = [];
  let used = 0;
  for (const m of found) {
    if (used + m.length > total) break;
    out.push(m);
    used += m.length;
  }
  return out.reverse();
}

/** The owner block, or '' with no messages. */
function ownerBlock(list) {
  const l = (list ?? []).filter(Boolean);
  if (!l.length) return '';
  return [`The owner's last ${l.length} message(s), as excerpts (oldest first; […] marks a cut; answer any that has no answer yet):`, ...l.map((m) => `- "${m}"`)].join('\n');
}

/** The owner messages of a transcript file, as the block (`client`: a hook's own adapter). '' on any error. */
function ownerBlockFromFile(file, { client = null } = {}) {
  if (!file) return '';
  const t = readTail(file);
  return ownerBlock(ownerMessages(t.text, { fromStart: t.fromStart, client }));
}

/** A git call in `cwd`: trimmed stdout, or null. */
function git(cwd, args, timeout = 3_000) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trimEnd();
  } catch {
    return null;
  }
}

/** Branch, `git status --short` lines and the last three commits of `cwd`. Every field null when git does not answer. */
function gitFacts(cwd) {
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = git(cwd, ['status', '--short', '--untracked-files=normal']);
  const log = git(cwd, ['log', '-3', '--format=%h %s']);
  return {
    branch: branch || null,
    status: status == null ? null : status.split(/\r?\n/).filter(Boolean),
    commits: log == null ? null : log.split(/\r?\n/).filter(Boolean),
  };
}

/** The status lines cut to `n`, with a count of the rest. */
function statusLines(list, n = STATUS_LINES) {
  if (list == null) return ['  (git status unavailable)'];
  if (!list.length) return ['  (clean)'];
  const shown = list.slice(0, n).map((l) => `  ${cut(l, 100)}`);
  return list.length > n ? [...shown, `  … ${list.length - n} more`] : shown;
}

/** The task a session works on: RAVENSEAT_TASK_ID (a launched track), else the task whose branch is checked out. */
function trackTaskFor(queue, { branch = null, env = process.env } = {}) {
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const id = typeof env?.RAVENSEAT_TASK_ID === 'string' ? env.RAVENSEAT_TASK_ID.trim() : '';
  if (id) {
    const t = tasks.find((o) => o?.id === id);
    if (t) return t;
  }
  if (!branch || branch === 'HEAD') return null;
  const hits = tasks.filter((o) => o?.branch === branch && o.status !== 'done' && o.status !== 'cancelled');
  return hits.find((o) => o.status === 'running' || o.status === 'picked') ?? hits[0] ?? null;
}

/** A list as one short line, or "none". */
const listLine = (x, n = 8) => {
  const l = Array.isArray(x) ? x.filter((v) => typeof v === 'string' && v.trim()) : [];
  if (!l.length) return 'none';
  return l.length > n ? `${l.slice(0, n).join(', ')} +${l.length - n} more` : l.join(', ');
};

/**
 * The track block (about 200 tokens): what the track owns and must meet, read from queue.json and git just now.
 * @param {object} task the queue task
 * @param {{ branch?: string|null, status?: string[]|null, commits?: string[]|null }} facts gitFacts
 */
function trackBlock(task, facts = {}) {
  if (!task?.id) return '';
  const accept = (Array.isArray(task.acceptance) ? task.acceptance : []).filter((c) => typeof c === 'string' && c.trim());
  const done = typeof task.done_when === 'string' && task.done_when.trim() ? task.done_when.trim() : null;
  const lines = [
    `Your queue track after the compaction (read from queue.json and git just now; trust it over the summary):`,
    `- Task ${task.id}: ${cut(oneLine(task.title ?? ''), 90)} (branch ${facts.branch ?? task.branch ?? 'unknown'})`,
    `- Owned files: ${listLine(task.owned_files)}`,
    ...(accept.length ? [`- Acceptance: ${accept.map((c, i) => `${i + 1}. ${cut(oneLine(c), 110)}`).join(' ')}`] : []),
    ...(done ? [`- Done command: \`${cut(done, 140)}\``] : []),
    '- git status --short:',
    ...statusLines(facts.status),
    `- Last commits: ${facts.commits == null ? 'unknown' : facts.commits.length ? facts.commits.map((c) => cut(c, 70)).join(' | ') : 'none'}`,
    '- Re-read your mission file before the next change.',
  ];
  const text = lines.join('\n');
  return text.length <= TRACK_MAX ? text : `${text.slice(0, TRACK_MAX - 1)}…`;
}

/** M3 (review 18.12): the whole track restore stays under Claude Code's 10,000-character additionalContext limit. */
const TRACK_RESTORE_MAX = 9_500;
/** The owned line trackBlock writes for a task built without its owned files. */
const OWNED_NONE = '- Owned files: none';

/**
 * COMPACT-INJECT-1 + M3: the track's restore text. The block's "none" owned line is swapped for the full file lines
 * (by position, never String.replace, so a path with `$&`, `$'` or `$$` stays as written), and only the file lines are
 * cut when the total would pass `max`: the block's tail (acceptance, done command, git status, last commits) and the
 * shell block always stay whole. Pure.
 * @param {{ block: string, files: string, shell?: string, max?: number }} o
 */
function trackRestoreText({ block, files, shell = SHELL_GIT_BLOCK, max = TRACK_RESTORE_MAX }) {
  const b = String(block ?? '');
  const at = b.indexOf(OWNED_NONE);
  const head = at >= 0 ? b.slice(0, at) : `${b}\n`;
  const tail = at >= 0 ? b.slice(at + OWNED_NONE.length) : '';
  const prefix = '[hook-after-compact] ';
  const end = `${tail}\n\n${shell}`;
  let list = String(files ?? '');
  const room = max - prefix.length - head.length - end.length;
  if (list.length > room) {
    const note = '… (the file lines are cut here to stay under the context limit; the full list is in your mission)';
    list = `${list.slice(0, Math.max(0, room - note.length))}${note}`;
  }
  return `${prefix}${head}${list}${end}`;
}

/** The active wait runs in <dataFolder>/runs/: a run file without its .done.json. Newest first, at most RUNS_MAX. */
function activeRuns(folder) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(folder, 'runs'));
  } catch {
    return [];
  }
  const set = new Set(names);
  const out = [];
  for (const n of names) {
    const m = /^([a-z]+-[a-z0-9]+)\.json$/.exec(n);
    if (!m || set.has(`${m[1]}.done.json`)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(folder, 'runs', n), 'utf8'));
      out.push({ id: m[1], what: oneLine(meta?.what ?? meta?.command ?? '?'), at: String(meta?.startedAt ?? '') });
    } catch {
      // error-ignored: a run file being written
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, RUNS_MAX);
}

/**
 * The snapshot (at most SNAPSHOT_MAX_LINES lines): branch, git status --short (bounded), the active runs and the last
 * three commits. Deterministic for the same facts.
 */
function snapshotLines({ branch = null, status = null, commits = null, runs = [], at = null } = {}) {
  const lines = [
    `Snapshot before the compaction${at ? ` (${String(at).slice(0, 16).replace('T', ' ')})` : ''}, branch ${branch ?? 'unknown'}:`,
    '- git status --short:',
    ...statusLines(status, 6),
    `- Active runs: ${runs.length ? runs.map((r) => `${r.id} ${cut(r.what, 60)}`).join('; ') : 'none'}`,
    '- Last commits:',
    ...(commits == null ? ['  unknown'] : commits.length ? commits.map((c) => `  ${cut(c, 90)}`) : ['  none']),
  ];
  return lines.slice(0, SNAPSHOT_MAX_LINES);
}

/**
 * Writes the snapshot of one session (newest SNAPSHOT_KEEP sessions kept) through the Store (lib/store: atomic tmp +
 * rename, a broken file read as empty). The snapshot holds git facts and run ids only, never transcript text. Never throws.
 */
function writeSnapshot(folder, sessionId, lines, { now = Date.now(), agentId = null } = {}) {
  if (!folder || !sessionId) return false;
  try {
    // V3 (P1-12): read, change and write under the store lock, so two PreCompact runs at once never lose a snapshot.
    storeOf(folder).update(SNAPSHOT_FAMILY, (doc) => {
      const sessions = doc && typeof doc.sessions === 'object' && doc.sessions ? { ...doc.sessions } : {};
      sessions[snapshotKey(sessionId, agentId)] = { at: new Date(now).toISOString(), lines };
      const kept = Object.entries(sessions)
        .sort((a, b) => String(b[1]?.at ?? '').localeCompare(String(a[1]?.at ?? '')))
        .slice(0, SNAPSHOT_KEEP);
      return { version: 1, sessions: Object.fromEntries(kept) };
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The snapshot key: the session id, and inside a subagent (agent_id set; it shares the parent's session_id) the agent id
 * too, so a track's PreCompact never overwrites the orchestrator's snapshot (V3, P0-6).
 */
function snapshotKey(sessionId, agentId = null) {
  return agentId ? `${String(sessionId)}#agent:${String(agentId)}` : String(sessionId);
}

/** The snapshot text of a session (of one of its subagents with agentId), or '' when there is none. Never throws. */
function readSnapshot(folder, sessionId, { agentId = null } = {}) {
  if (!folder || !sessionId) return '';
  try {
    const doc = storeOf(folder).readJson(SNAPSHOT_FAMILY);
    const s = doc?.sessions?.[snapshotKey(sessionId, agentId)];
    return Array.isArray(s?.lines) ? s.lines.slice(0, SNAPSHOT_MAX_LINES).map(String).join('\n') : '';
  } catch {
    return '';
  }
}

/** PreCompact: take and write the snapshot of `cwd` for the session. Never throws. */
function takeSnapshot({ folder, sessionId, agentId = null, cwd, now = Date.now() }) {
  try {
    const f = gitFacts(cwd);
    return writeSnapshot(folder, sessionId, snapshotLines({ ...f, runs: activeRuns(folder), at: new Date(now).toISOString() }), { now, agentId });
  } catch {
    return false;
  }
}

module.exports = {
  SHELL_GIT_BLOCK,
  OWNER_MAX,
  OWNER_EACH,
  OWNER_TOTAL,
  SNAPSHOT_MAX_LINES,
  SNAPSHOT_KEEP,
  ownerMessages,
  ownerBlock,
  ownerBlockFromFile,
  gitFacts,
  trackTaskFor,
  trackBlock,
  TRACK_RESTORE_MAX,
  OWNED_NONE,
  trackRestoreText,
  activeRuns,
  snapshotLines,
  writeSnapshot,
  snapshotKey,
  readSnapshot,
  takeSnapshot,
  tokensOf,
};
