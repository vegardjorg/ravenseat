// =============================================================
// transcriptWindow.js: where the rows of a time window begin in a large transcript (COST-BIGFILE-1).
//
// Why: `ravenseat cost` skipped every transcript over its size cap (cli/cost.mjs TURN_MAX_FILE), and the orchestrator's
// main session (about 438 MB on 17.12) is the most expensive one, so its turns, tools and waste were missing. Now such a
// file is read from the byte where the window starts: the file is probed from the end in steps of `stepBytes` (a small
// read at each step, never the whole file) until a row older than the window start, and the read starts at the first
// whole line of that step. A row cut by the step edge is dropped, so the reader always starts on a line boundary. The
// rows between that line and the window start are older than the window; the analyzers filter by time anyway.
// `maxBytes` caps what the caller will read (the read budget): when the window reaches further back than that, the read
// starts at the first whole line of the last `maxBytes` and `complete` is false.
// Reads only; an open or read error throws (the caller counts the file as unreadable). Tested in
// tests/orchestrator/lib/__tests__/transcriptWindow.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');

/** The distance between two probes, from the end of the file back. */
const STEP_BYTES = 8 * 1024 * 1024;
/** The first read at a probe; doubled up to PROBE_MAX while no whole row with a time fits. */
const PROBE_BYTES = 256 * 1024;
const PROBE_MAX = 8 * 1024 * 1024;

/** The epoch ms of one transcript row's `timestamp`, or null (not JSON, or no time). */
function rowTime(line) {
  try {
    const t = Date.parse(JSON.parse(line)?.timestamp);
    return Number.isFinite(t) ? t : null;
  } catch {
    return null; // error-ignored: a row that is not JSON has no time
  }
}

/**
 * The first whole line that starts at or after byte `pos`, and the time of the first row from there that has one.
 * `lineStart` is null when no line starts there before the end of the file (or within PROBE_MAX).
 * @returns {{ lineStart: number | null, time: number | null }}
 */
function probe(fd, pos, size, { probeBytes = PROBE_BYTES, probeMax = PROBE_MAX } = {}) {
  // One byte before `pos`: a "\n" there means the row at `pos` is whole and is kept.
  const base = pos > 0 ? pos - 1 : 0;
  for (let len = Math.max(1, probeBytes); ; len *= 2) {
    const want = Math.min(len, size - base);
    if (want <= 0) return { lineStart: null, time: null };
    const buf = Buffer.alloc(want);
    const n = fs.readSync(fd, buf, 0, want, base);
    const atEnd = base + n >= size;
    const last = atEnd || len >= probeMax;
    const nl0 = pos === 0 ? -1 : buf.subarray(0, n).indexOf(10);
    if (pos > 0 && nl0 === -1) {
      if (last) return { lineStart: null, time: null };
      continue; // a row longer than the probe: read more
    }
    let at = nl0 + 1;
    if (base + at >= size) return { lineStart: null, time: null };
    const lineStart = base + at;
    while (at < n) {
      const nl = buf.subarray(0, n).indexOf(10, at);
      if (nl === -1 && !atEnd) break; // the row runs past the probe
      const end = nl === -1 ? n : nl;
      const t = rowTime(buf.subarray(at, end).toString('utf8'));
      if (t != null) return { lineStart, time: t };
      at = end + 1;
    }
    if (last) return { lineStart, time: null };
  }
}

/**
 * The byte to start reading `filePath` from, so the rows from `from` (epoch ms) on are read, within `maxBytes`.
 * @param {string} filePath
 * @param {number} from the window start (epoch ms)
 * @param {{ size?: number, maxBytes?: number, stepBytes?: number, probeBytes?: number, probeMax?: number }} [o]
 * @returns {{ start: number, bytes: number, size: number, complete: boolean }}
 *   bytes = size - start (what the caller reads); complete = the read reaches the window start or the file start.
 */
function windowStart(filePath, from, { size, maxBytes = Infinity, stepBytes = STEP_BYTES, probeBytes = PROBE_BYTES, probeMax = PROBE_MAX } = {}) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const total = Number.isFinite(size) && size >= 0 ? size : fs.fstatSync(fd).size;
    const cap = Math.max(0, Number(maxBytes));
    const step = Math.max(1, Number(stepBytes) || STEP_BYTES);
    const done = (start, complete) => ({ start, bytes: total - start, size: total, complete });
    const floor = Number.isFinite(cap) ? Math.max(0, total - cap) : 0; // never start before this byte
    let pos = Math.max(floor, total - step);
    for (;;) {
      if (pos === 0) return done(0, true);
      const p = probe(fd, pos, total, { probeBytes, probeMax });
      if (p.lineStart != null && p.time != null && p.time < from) return done(p.lineStart, true);
      if (pos <= floor) return p.lineStart == null ? done(total, false) : done(p.lineStart, false);
      pos = Math.max(floor, pos - step);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * What to read of transcript `f` ({ file, size }) for the window from `from` with `left` budget bytes left:
 * `{ start, bytes, partial }`, or null to skip it. A file up to `maxFile` is read whole (start 0, its size); a larger one
 * from where the window starts (windowStart, capped by `maxFile` and `left`). A read error, no budget left, or nothing to
 * read gives null (the caller counts the file as skipped).
 * @param {{ file: string, size: number }} f
 * @param {number} from
 * @param {number} left
 * @param {{ maxFile: number, find?: typeof windowStart }} o  find: the window finder (tests)
 */
function readPart(f, from, left, { maxFile, find = windowStart }) {
  if (f.size <= maxFile) return { start: 0, bytes: f.size, partial: false };
  if (!(left > 0)) return null;
  try {
    const w = find(f.file, from, { size: f.size, maxBytes: Math.min(left, maxFile) });
    return w.bytes > 0 ? { start: w.start, bytes: w.bytes, partial: true } : null;
  } catch {
    return null; // error-ignored: an unreadable transcript is counted as skipped by the caller
  }
}

/**
 * The transcripts `files` read one at a time within `budget` (a generator): each through `analyze(f, start)`, which reads
 * from byte `start` and throws on a read error. `scan` ({ files, bytes, skipped }) counts what was read and skipped;
 * `used()` is the budget already spent (more than one scan can share one budget, as cost --polls does); a file read in
 * part is added to `partial` ({ file, bytes, size }). Yields `{ f, out }` per file read.
 * @param {object[]} files
 * @param {{ from: number, maxFile: number, budget: number, scan: object, partial?: object[], used?: () => number,
 *   analyze: (f: object, start: number) => any, find?: typeof windowStart }} o
 */
function* readEach(files, { from, maxFile, budget, scan, partial = [], used = () => scan.bytes, analyze, find = windowStart }) {
  for (const f of files ?? []) {
    const part = readPart(f, from, budget - used(), { maxFile, find });
    if (!part || used() + part.bytes > budget) {
      scan.skipped++;
      continue;
    }
    let out;
    try {
      out = analyze(f, part.start);
    } catch {
      scan.skipped++;
      continue; // error-ignored: an unreadable transcript is counted as skipped
    }
    scan.files++;
    scan.bytes += part.bytes;
    if (part.partial) partial.push({ file: f.file, bytes: part.bytes, size: f.size });
    yield { f, out };
  }
}

/** The files over `maxFile` that were not read in part (the "skipped for size" list): `files` minus those in `partial`. */
function unreadOversized(files, partial) {
  const read = new Set((partial ?? []).map((x) => x.file));
  return (files ?? []).filter((f) => !read.has(f.file));
}

/**
 * The Waste section's files: a main transcript over `maxFile` gets the part it reads (`size` = the bytes read, `start`),
 * so a size and budget check on `size` sees what is read; one that cannot be cut keeps its size (and stays skipped).
 * Other files are passed as they are.
 */
function wasteFiles(files, from, { maxFile, budget, find = windowStart }) {
  return (files ?? []).map((f) => {
    if (!f.main || f.size <= maxFile) return f;
    const part = readPart(f, from, budget, { maxFile, find });
    return part ? { ...f, size: part.bytes, start: part.start } : f;
  });
}

/** One line per transcript read in part: its name and the bytes read; none when no file was cut. */
function partialReadLines(list, maxFile) {
  if (!list?.length) return [];
  const mib = (n) => `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return [
    `Read in part (over ${Math.round(maxFile / 1024 ** 2)} MiB, from the window start on): ${list.length} transcript(s)`,
    ...list.map((x) => `  ${require('node:path').basename(x.file)}: ${mib(x.bytes)} of ${mib(x.size)} read`),
  ];
}

module.exports = { STEP_BYTES, rowTime, windowStart, readPart, readEach, unreadOversized, wasteFiles, partialReadLines };
