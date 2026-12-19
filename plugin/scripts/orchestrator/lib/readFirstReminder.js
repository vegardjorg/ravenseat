// =============================================================
// readFirstReminder.js: one soft reminder per track before its first Write or Edit on source, when the track has not
// Read any file of its mission's read-first list (missionText.js READ_FIRST_HEADING) or its context-pack.md (U5).
//
// Why: a track that edits before it reads its must-read files builds on a guess, and the miss shows only at review as a
// fix round. One line at the right moment is cheaper: "Read <file> before you change source." It is a context line,
// never a deny, and it comes at most once per track (agent id): the first write on source decides, read or not, and
// later writes cost one stat of the state file.
//
//   readFirstEntries(text)        the paths of the read-first list in a mission text (and any context-pack.md it names)
//   readPaths(transcript)         the file_path of every Read call in a transcript (JSON lines)
//   hasReadAny(paths, entries)    did any Read reach an entry (suffix match, slashes and case folded)
//   isSource(rel)                 a repo file that is not documentation (.md, .txt)
//   reminderText(entries)         the line
//   forWrite(input, abs, o)       the hook's call (hook-write-guard.mjs, track path): [] or [line]. Never throws.
//
// State: one empty marker file `<agent>.done` per agent in <tmp>/queue-read-first (READ_FIRST_STATE overrides), made
// with an exclusive create and swept like the write-warn state (lib/stateSweep.js sweeps .json and .done). Tested in tests/orchestrator/lib/__tests__/readFirstReminder.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The bytes of the track's transcript read for its Read calls (from the start; the first write comes early). */
const SCAN_BYTES = 8 * 1024 * 1024;
/** The heading make-mission.mjs writes above the list (one source: missionText.js). */
const HEADING = require('../missionText.js').READ_FIRST_HEADING;

const stateDir = (env = process.env) => env.READ_FIRST_STATE || path.join(os.tmpdir(), 'queue-read-first');
const norm = (p) => {
  const s = String(p ?? '').replace(/\\/g, '/').replace(/\/+/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

/**
 * One list entry ("docs/a.md:6-7", "docs/a.md (line 3–9)", "docs/a.md § 2", "`docs/a.md` § 6.2") as its path. A path in
 * backticks is taken whole (it may hold spaces), and the suffixes are cut before any backtick is (V3, P1-10).
 */
function entryPath(entry) {
  let s = String(entry ?? '').trim();
  const quoted = /^`([^`]+)`/.exec(s);
  if (quoted) s = quoted[1];
  s = s.replace(/\s*\(line[^)]*\)\s*$/i, '').replace(/\s*§.*$/, '').replace(/#.*$/, '');
  s = s.replace(/:\d+(?:[-–]\d+)?$/, '');
  return s.replace(/^`|`$/g, '').trim();
}

/**
 * The context-pack.md paths a text names. A path in backticks or quotes is taken whole (a scratchpad path may hold
 * spaces); a template placeholder (`<folder>/context-pack.md`, in every mission) or a bare file name is not a path.
 */
function contextPackPaths(text) {
  const out = [];
  const s = String(text ?? '');
  for (const m of s.matchAll(/[`'"]([^`'"\n]*context-pack\.md)[`'"]/g)) out.push(m[1].trim());
  for (const m of s.matchAll(/[^\s`'"(),;|]*context-pack\.md/g)) {
    // Skip the tail of a quoted path with spaces (already taken whole above).
    if (out.some((p) => p !== m[0] && p.endsWith(m[0]))) continue;
    out.push(m[0]);
  }
  return out.filter((p) => !/[<>]/.test(p) && /[\\/]/.test(p.replace(/^[\\/]+/, '')));
}

/** The read-first paths of a mission text, then every context-pack.md it names. Unique, in order. */
function readFirstEntries(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const add = (p) => {
    if (p && !out.includes(p)) out.push(p);
  };
  const at = lines.findIndex((l) => l.trim() === HEADING);
  if (at >= 0) {
    for (let i = at + 1; i < lines.length; i++) {
      const m = /^\s*-\s+(.+)$/.exec(lines[i]);
      if (!m) break;
      add(entryPath(m[1]));
    }
  }
  for (const p of contextPackPaths(text)) add(p);
  return out;
}

/**
 * The adapter's rows (HN-3b, form P): the one passed in (a Codex or Antigravity bridge), else the hook surface
 * client's (lib/clients/hookSurface.js hookClient, HN-10). null when there is none.
 */
function entriesOf(client) {
  try {
    return (client ?? require('./clients/hookSurface.js').hookClient())?.entries ?? null;
  } catch {
    return null;
  }
}

/** The file_path of every Read call in transcript text (JSON lines). `client`: the adapter (default: the default client). */
function readPaths(text, { client } = {}) {
  const out = [];
  const E = entriesOf(client);
  if (!E) return out; // no adapter: nothing read, so the reminder may show (a soft line, never a deny)
  for (const l of String(text ?? '').split('\n')) {
    if (!l.includes('"Read"') || !l.includes(E.MARK.toolUse)) continue;
    const r = E.parse(l);
    if (r === undefined) continue; // a half line
    for (const t of E.entry(r).tools)
      if (t.name === 'Read' && typeof t.input?.file_path === 'string') out.push(t.input.file_path);
  }
  return out;
}

/**
 * Did any Read reach an entry? They match when equal or when one ends in "/<the other>", both ways: a relative entry
 * against an absolute read path, and an absolute entry against a relative read path (V3, P1-10).
 */
function hasReadAny(paths, entries) {
  const want = (entries ?? []).map(norm).filter(Boolean);
  const tail = (a, b) => a.endsWith(`/${b.replace(/^\.?\//, '')}`);
  return (paths ?? []).map(norm).filter(Boolean).some((p) => want.some((e) => p === e || tail(p, e) || tail(e, p)));
}

/** A repo file that counts as source: anything but documentation. */
const isSource = (rel) => typeof rel === 'string' && rel !== '' && !/\.(md|mdx|txt)$/i.test(rel);

/** The reminder line. */
function reminderText(entries) {
  const first = entries[0];
  const more = entries.length > 1 ? ` (and the rest of your mission's read-first list: ${entries.length - 1} more)` : '';
  return `Read ${first} before you change source${more}. None of your must-read files has been read in this track yet.`;
}

/** The first `bytes` of a file, or ''. */
function head(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const len = Math.min(fs.fstatSync(fd).size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // error-ignored
      }
    }
  }
}

/**
 * The mission text: the transcript's first user message, plus the prompt-<id>.md file it points to when it exists.
 * `client`: the adapter (default: the default client).
 */
function missionOf(transcriptHead, { client } = {}) {
  let first = '';
  const E = entriesOf(client); // the transcript through the adapter (V3, P1-10)
  if (!E) return '';
  for (const l of String(transcriptHead ?? '').split('\n')) {
    if (!l.trim()) continue;
    const r = E.parse(l);
    if (r === undefined) continue; // a half line
    const e = E.entry(r);
    if (e.kind !== 'user') continue;
    first = typeof e.text === 'string' ? e.text : '';
    if (first) break;
  }
  // A quoted path first (it may hold spaces), else the bare one.
  const file =
    /[`'"]([^`'"\n]*prompt-[A-Za-z0-9][A-Za-z0-9._-]*\.md)[`'"]/.exec(first)?.[1] ??
    /((?:[A-Za-z]:)?[^\s`'"()<>|]*prompt-[A-Za-z0-9][A-Za-z0-9._-]*\.md)\b/.exec(first)?.[1];
  let prompt = '';
  if (file) {
    try {
      prompt = fs.readFileSync(file, 'utf8');
    } catch {
      prompt = '';
    }
  }
  return `${first}\n${prompt}`;
}

/**
 * The hook's call before a track's Write or Edit: [line] once, when the target is source and no read-first file was
 * Read; [] otherwise. The first write on source marks the track as decided, whatever the answer.
 * @param {{ agent?: { id?: string }, transcript?: string, session?: string }} input the hook input (hooks.read)
 * @param {string} abs the absolute target path
 * @param {{ env?: object, transcriptPath?: string|null, client?: object }} [o] transcriptPath overrides the subagent
 *   transcript lookup; client is the adapter (HN-3b, form P; default: the default client)
 */
function forWrite(input, abs, { env = process.env, transcriptPath, client } = {}) {
  try {
    const id = input?.agent?.id;
    if (typeof id !== 'string' || !id) return [];
    const dir = stateDir(env);
    const marker = path.join(dir, `${id.replace(/[^\w.-]/g, '_')}.done`);
    if (fs.existsSync(marker)) return [];
    const rel = require('./writeWarn.js').repoRelative(abs);
    if (!isSource(rel)) return [];
    try {
      require('./stateSweep.js').sweepState(dir);
      fs.mkdirSync(dir, { recursive: true });
      // Exclusive create (V3, P1-10): of two parallel writes only the one that made the marker may remind.
      fs.writeFileSync(marker, '', { flag: 'wx' });
    } catch {
      return []; // error-ignored: the marker exists (a parallel write won) or cannot be made; either way say nothing
    }
    const tp = transcriptPath !== undefined ? transcriptPath : require('./trackGuard.js').subagentTranscript(input, undefined, { client });
    if (!tp) return [];
    const entries = readFirstEntries(missionOf(head(tp, 256 * 1024), { client }));
    if (!entries.length) return [];
    if (hasReadAny(readPaths(head(tp, SCAN_BYTES), { client }), entries)) return [];
    return [reminderText(entries)];
  } catch {
    return [];
  }
}

module.exports = { HEADING, entryPath, contextPackPaths, readFirstEntries, readPaths, hasReadAny, isSource, reminderText, missionOf, forWrite };
