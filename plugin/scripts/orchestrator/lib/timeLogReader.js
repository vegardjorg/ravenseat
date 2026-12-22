// =============================================================
// lib/timeLogReader.js: unified incremental tail reader & archive-chunk cache for times.jsonl.
//
// TIMELOG-READER-1: consolidates the incremental tail cache (originally in queue-board/data/tracks.mjs) into a single
// reusable reader with optional line/row filters and an immutable cache for rotated month archive files
// (`times-YYYY-MM.jsonl`), so repeated full rebuilds never re-parse immutable archive chunks.
//
// Used by: queue-board/data/tracks.mjs (createAgentTailCache).
// Tested in: lib/__tests__/tracksTailCache.test.ts, lib/__tests__/timeLogReaderSsd.test.ts,
// lib/__tests__/timeLogRows.test.ts (a very long log).
// =============================================================
'use strict';

const fs = require('node:fs');
const TA = require('./timeLogArchive.js');

const DEFAULT_AGENT_LINE = (line) => {
  if (!line || (!line.includes('"agent_id"') && !line.includes('"start"') && !line.includes('"done"'))) return false;
  if (/"event"\s*:\s*"guard-/.test(line)) return false;
  return true;
};

const DEFAULT_AGENT_ROW = (r) => Boolean(r && !String(r.event ?? '').startsWith('guard-') && (r.event === 'start' || r.event === 'done' || r.agent_id));

/** Appends `rows` to `out` in place. Never push(...rows): a spread of about 130,000 rows is a stack error in Node. */
const appendAll = (out, rows) => {
  for (const r of rows) out.push(r);
};

/**
 * Creates a reusable incremental JSONL tail reader with archive-chunk caching.
 * @param {{ readText?: Function, fsMod?: typeof fs, filterLine?: (line: string) => boolean, filterRow?: (row: any) => boolean }} [opts]
 */
function createTailReader({ readText = null, fsMod = fs, filterLine = null, filterRow = null } = {}) {
  let state = { file: null, from: null, size: -1, mtimeMs: -1, ino: null, offset: 0, rev: 0, rows: [] };
  /** Immutable cache for rotated monthly archive files keyed by `${file}\0${size}\0${mtimeMs}`. */
  const archiveChunkCache = new Map();
  const MAX_ARCHIVE_CHUNKS = 24;

  const parseLines = (text, out) => {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      if (!line) continue;
      if (filterLine && !filterLine(line)) continue;
      try {
        const r = JSON.parse(line);
        if (!filterRow || filterRow(r)) out.push(r);
      } catch {
        // error-ignored: broken JSONL line skipped
      }
    }
  };

  const trimIncompleteTail = (raw) => {
    const stripped = String(raw ?? '').replace(/\r?\n$/, '');
    const idx = stripped.lastIndexOf('\n');
    return idx >= 0 ? stripped.slice(0, idx + 1) : '';
  };

  const safeStat = (file) => {
    try {
      const s = fsMod.statSync(file);
      return { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino ?? null };
    } catch {
      return null;
    }
  };

  const readExact = (fd, buf, pos, len) => {
    let got = 0;
    while (got < len) {
      const n = fsMod.readSync(fd, buf, got, len - got, pos + got);
      if (n <= 0) break;
      got += n;
    }
    return got;
  };

  /** Exact byte offset of the end of the last complete newline-terminated line in `file` within `maxSize` bytes, or null on I/O error. */
  const lastCompleteOffset = (file, maxSize) => {
    if (!maxSize || maxSize <= 0) return 0;
    let fd = null;
    try {
      fd = fsMod.openSync(file, 'r');
      let end = maxSize;
      while (end > 0) {
        const chunk = Math.min(end, 65_536);
        const startPos = end - chunk;
        const buf = Buffer.allocUnsafe(chunk);
        const got = readExact(fd, buf, startPos, chunk);
        if (got < chunk) return null;
        const idx = buf.subarray(0, got).lastIndexOf(0x0a);
        if (idx >= 0) return startPos + idx + 1;
        end = startPos;
      }
      return 0;
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fsMod.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  };

  /** Normalizes a `from` bound (null, epoch ms, or ISO string) to epoch ms or null. */
  const toFromMs = (raw) => {
    if (raw == null) return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const ms = Date.parse(String(raw));
    return Number.isFinite(ms) ? ms : null;
  };

  /** Reads rows from rotated monthly archive chunks overlapping `fromMs` (with TA.MARGIN_MS), reusing cached immutable chunks. */
  const readArchiveRows = (file, fromMs) => {
    const out = [];
    const list = TA.archives(file);
    for (const a of list) {
      if (fromMs != null && a.endMs + TA.MARGIN_MS < fromMs) continue;
      const st = safeStat(a.file);
      if (!st) continue;
      const key = `${a.file}\0${st.size}\0${st.mtimeMs}`;
      let cached = archiveChunkCache.get(key);
      if (!cached) {
        cached = [];
        try {
          parseLines(fsMod.readFileSync(a.file, 'utf8'), cached);
        } catch {
          // unreadable archive chunk skipped
        }
        if (archiveChunkCache.size >= MAX_ARCHIVE_CHUNKS) {
          const oldest = archiveChunkCache.keys().next().value;
          if (oldest !== undefined) archiveChunkCache.delete(oldest);
        }
        archiveChunkCache.set(key, cached);
      }
      appendAll(out, cached);
    }
    return out;
  };

  function read(file, { from = null } = {}) {
    if (!file) return { rows: [], rev: state.rev, mode: 'empty' };
    const fromMs = toFromMs(from);
    const st = safeStat(file);
    const sameFile = state.file === file;
    const fromCovered = state.from != null && (fromMs == null ? state.from === -Infinity : fromMs >= state.from);
    if (sameFile && fromCovered && st && st.size === state.size && st.mtimeMs === state.mtimeMs && st.ino === state.ino) {
      return { rows: state.rows, rev: state.rev, mode: 'hit' };
    }
    if (sameFile && fromCovered && st && state.size >= 0 && st.size >= state.size && (state.ino == null || st.ino == null || st.ino === state.ino)) {
      const delta = st.size - state.offset;
      if (delta === 0) {
        state.size = st.size;
        state.mtimeMs = st.mtimeMs;
        return { rows: state.rows, rev: state.rev, mode: 'hit' };
      }
      let fd = null;
      try {
        const buf = Buffer.allocUnsafe(delta);
        fd = fsMod.openSync(file, 'r');
        const n = readExact(fd, buf, state.offset, delta);
        if (n < delta) throw new Error('short-read');
        const slice = buf.subarray(0, n);
        const lastNl = slice.lastIndexOf(0x0a);
        if (lastNl >= 0) {
          const added = [];
          parseLines(slice.subarray(0, lastNl + 1).toString('utf8'), added);
          if (added.length) {
            appendAll(state.rows, added);
            state.rev++;
          }
          state.offset += lastNl + 1;
        }
        state.size = st.size;
        state.mtimeMs = st.mtimeMs;
        return { rows: state.rows, rev: state.rev, mode: 'append' };
      } catch {
        // Fall through to full rebuild on transient read error or concurrent shrink/short-read
      } finally {
        if (fd !== null) {
          try {
            fsMod.closeSync(fd);
          } catch {
            // ignore close error
          }
        }
      }
    }
    let rows = [];
    let finalSt = st;
    let offset = 0;
    let stable = false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const pre = attempt === 0 ? st : safeStat(file);
        const parsed = [];
        if (readText) {
          const text = readText(file, fromMs != null ? { from: fromMs } : {});
          const post = safeStat(file);
          let off = null;
          const unchanged =
            (!pre && !post) ||
            (pre && post && pre.size === post.size && pre.mtimeMs === post.mtimeMs && pre.ino === post.ino);
          if (unchanged) {
            off = post ? lastCompleteOffset(file, post.size) : 0;
          }
          const safeText = post && off !== null && off < post.size ? trimIncompleteTail(text) : text;
          parseLines(safeText, parsed);
          rows = parsed;
          finalSt = post;
          if (off !== null) {
            offset = off;
            stable = true;
            break;
          }
        } else {
          // Default archive-aware reader: cache immutable rotated archive chunks, read only current active file.
          appendAll(parsed, readArchiveRows(file, fromMs));
          let curText = '';
          try {
            curText = fsMod.readFileSync(file, 'utf8');
          } catch (e) {
            if (e?.code !== 'ENOENT') throw e;
          }
          const post = safeStat(file);
          let off = null;
          const unchanged =
            (!pre && !post) ||
            (pre && post && pre.size === post.size && pre.mtimeMs === post.mtimeMs && pre.ino === post.ino);
          if (unchanged) {
            off = post ? lastCompleteOffset(file, post.size) : 0;
          }
          const safeText = post && off !== null && off < post.size ? trimIncompleteTail(curText) : curText;
          parseLines(safeText, parsed);
          rows = parsed;
          finalSt = post;
          if (off !== null) {
            offset = off;
            stable = true;
            break;
          }
        }
      }
    } catch {
      // missing or unreadable time log
    }
    state = {
      file,
      from: fromMs ?? -Infinity,
      size: stable && finalSt ? finalSt.size : -1,
      mtimeMs: stable && finalSt ? finalSt.mtimeMs : -1,
      ino: stable && finalSt ? finalSt.ino : null,
      offset: stable ? offset : 0,
      rev: state.rev + 1,
      rows,
    };
    return { rows: state.rows, rev: state.rev, mode: 'full' };
  }

  function reset() {
    archiveChunkCache.clear();
    state = { file: null, from: null, size: -1, mtimeMs: -1, ino: null, offset: 0, rev: state.rev + 1, rows: [] };
  }

  return { read, reset };
}

/** Pre-configured incremental agent tail cache for queue-board/data/tracks.mjs. */
function createAgentTailCache({ readText = null, fsMod = fs } = {}) {
  return createTailReader({
    readText,
    fsMod,
    filterLine: DEFAULT_AGENT_LINE,
    filterRow: DEFAULT_AGENT_ROW,
  });
}

module.exports = { createTailReader, createAgentTailCache };
