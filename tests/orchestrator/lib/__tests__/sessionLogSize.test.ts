// =============================================================
// sessionLogSize.test.ts: the restart advice when the orchestrator's session log passes sessionLog.warnMb
// (SESSION-SIZE-WARN-1, lib/sessionLogSize.js).
//
// Locks: under, at and over the threshold; a missing file (no line, no throw); warnMb 0 (off); once per day (a second
// call the same day is quiet, the next day shows again); only the current session's file (payload path, or the
// cursor's session id joined into the transcripts folder, never another name); the brief gets the line at the end.
// BASE-CONTEXT-1: the measured start after a compaction (startLine), one line a day for both warnings, and ownerLine.
// A fake fs in memory and no process; one test reads the tail of a 40 MB file in the temp folder.
// =============================================================
import { describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const S = require('../../../../plugin/scripts/orchestrator/lib/sessionLogSize.js') as any;

const MB = 1024 * 1024;
const DIR = path.join('fake-root', 'projects', 'fake-slug');
const FOLDER = path.join('fake-root', 'data');
const SESSION = '0f2a6c1e-1111-4222-8333-944455556666';
const FILE = path.join(DIR, `${SESSION}.jsonl`);
const DAY1 = new Date(2026, 11, 18, 9, 0).getTime();
const DAY1_LATER = new Date(2026, 11, 18, 22, 0).getTime();
const DAY2 = new Date(2026, 11, 19, 8, 0).getTime();

/** A fake fs: sizes per path (statSync), text files (readFileSync / writeFileSync); reads of the transcript fail. */
function fakeFs(sizes: Record<string, number>, files: Record<string, string> = {}) {
  const stats: string[] = [];
  return {
    files,
    stats,
    statSync(p: string) {
      stats.push(p);
      if (!(p in sizes)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size: sizes[p] };
    },
    readFileSync(p: string) {
      if (p in sizes) throw new Error('the transcript content must never be read');
      if (!(p in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files[p];
    },
    writeFileSync(p: string, text: string) {
      files[p] = text;
    },
  };
}

describe('thresholdBytes', () => {
  it('defaults to 200 MB, takes sessionLog.warnMb, and 0 turns it off', () => {
    expect(S.thresholdBytes({})).toBe(200 * MB);
    expect(S.thresholdBytes(undefined)).toBe(200 * MB);
    expect(S.thresholdBytes({ sessionLog: { warnMb: 50 } })).toBe(50 * MB);
    expect(S.thresholdBytes({ sessionLog: { warnMb: 0 } })).toBe(0);
    expect(S.thresholdBytes({ sessionLog: { warnMb: 'lots' } })).toBe(200 * MB);
    expect(S.thresholdBytes({ sessionLog: { warnMb: -5 } })).toBe(200 * MB);
  });
});

describe('measure', () => {
  it('under the threshold: not over', () => {
    const m = S.measure({ file: FILE, config: {}, fs: fakeFs({ [FILE]: 199 * MB }) });
    expect(m).toEqual({ bytes: 199 * MB, over: false, limit: 200 * MB });
  });

  it('exactly at the threshold: not over (it must pass it)', () => {
    expect(S.measure({ file: FILE, config: {}, fs: fakeFs({ [FILE]: 200 * MB }) }).over).toBe(false);
  });

  it('over the threshold: over', () => {
    expect(S.measure({ file: FILE, config: {}, fs: fakeFs({ [FILE]: 200 * MB + 1 }) }).over).toBe(true);
  });

  it('a missing file: bytes null, not over, no throw', () => {
    expect(S.measure({ file: FILE, config: {}, fs: fakeFs({}) })).toEqual({ bytes: null, over: false, limit: 200 * MB });
  });

  it('warnMb 0: never over, however large', () => {
    const m = S.measure({ file: FILE, config: { sessionLog: { warnMb: 0 } }, fs: fakeFs({ [FILE]: 900 * MB }) });
    expect(m.over).toBe(false);
  });
});

describe('warnOnce', () => {
  it('over: the plain line with the size in MB, never the transcript content', () => {
    const fs = fakeFs({ [FILE]: 230 * MB });
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs })).toBe(S.warningLine(230 * MB));
    expect(fs.stats).toEqual([FILE]);
  });

  it('the line says what the size costs and what a new session clears, never that the file fills the context', () => {
    const line = S.warningLine(230 * MB);
    expect(line).toBe(
      'The session log is 230 MB. That costs disk space and reading time, not tokens: only the last summary, what was kept with it and what came after is in the context. ' +
        'A new session (/clear when no task runs) clears those and the loaded skills; a restart with continue keeps them.',
    );
    expect(line).not.toMatch(/compactions cheap|restart Claude Code/);
  });

  it('under, at, missing and off: no line and no record', () => {
    for (const [sizes, config] of [
      [{ [FILE]: 100 * MB }, {}],
      [{ [FILE]: 200 * MB }, {}],
      [{}, {}],
      [{ [FILE]: 900 * MB }, { sessionLog: { warnMb: 0 } }],
    ] as const) {
      const fs = fakeFs(sizes as Record<string, number>);
      expect(S.warnOnce({ file: FILE, config, folder: FOLDER, now: DAY1, fs })).toBeNull();
      expect(Object.keys(fs.files)).toEqual([]);
    }
  });

  it('once per day: quiet later the same day, shown again the next day', () => {
    const fs = fakeFs({ [FILE]: 650 * MB });
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs })).toMatch(/650 MB/);
    expect(JSON.parse(fs.files[path.join(FOLDER, S.STATE_FILE)]).day).toBe('2026-12-18');
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1_LATER, fs })).toBeNull();
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY2, fs })).toMatch(/650 MB/);
  });

  it('a broken record counts as not shown; a write error still gives the line', () => {
    const fs = fakeFs({ [FILE]: 300 * MB }, { [path.join(FOLDER, S.STATE_FILE)]: '{not json' });
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs })).toMatch(/300 MB/);
    const failing = { ...fakeFs({ [FILE]: 300 * MB }), writeFileSync() { throw new Error('EPERM'); } };
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs: failing })).toMatch(/300 MB/);
  });
});

// BASE-CONTEXT-1: the measured start of the context after a compaction.
const AT = new Date(2026, 11, 18, 8, 5).toISOString();
const user = (uuid: string, content: unknown) => ({ type: 'user', uuid, message: { content } });
const boundary = (uuids: string[] = []) => ({ type: 'system', subtype: 'compact_boundary', timestamp: AT, compactMetadata: { preservedMessages: { uuids } } });
const summary = (n: number) => ({ type: 'user', isCompactSummary: true, message: { content: 'x'.repeat(n) } });
const skills = (list: Record<string, number>) => ({
  type: 'attachment',
  attachment: { type: 'invoked_skills', skills: Object.entries(list).map(([name, n]) => ({ name, path: `bundled:${name}`, content: 'x'.repeat(n) })) },
});
const call = (tokens: number, more: object = {}) => ({
  type: 'assistant',
  message: { model: 'claude-opus', content: [], usage: { input_tokens: 2, cache_creation_input_tokens: tokens - 1_002, cache_read_input_tokens: 1_000 } },
  ...more,
});
const jsonl = (...rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const HIGH = jsonl(
  user('k1', 'y'.repeat(25_000)),
  { type: 'attachment', uuid: 'k3', attachment: { type: 'queued_command', prompt: 'q'.repeat(5_000) } },
  { type: 'assistant', uuid: 'k2', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'z'.repeat(9_986) } }] } },
  boundary(['k1', 'k2', 'k3']),
  summary(51_000),
  skills({ 'claude-api': 60_000, 'ravenseat:queue': 5_000 }),
  call(136_400),
  call(150_000),
);
const LINE =
  'After the compaction at 08:05 the context started at about 136k tokens (over 110k), and every turn pays for that. ' +
  'Largest parts: skill claude-api (60k characters), summary (51k characters), kept messages (40k characters). ' +
  'A new session (/clear when no task runs) starts without them.';

describe('startLine: the context right after a compaction (BASE-CONTEXT-1)', () => {
  it('over the limit: one plain line with the measured start and the largest parts, largest first', () => {
    expect(S.startLine(HIGH)).toBe(LINE);
    expect(LINE).not.toContain('\n');
  });

  it('at or under the limit: no line; the limit is an argument with 110k as default', () => {
    expect(S.START_LIMIT).toBe(110_000);
    expect(S.startLine(jsonl(boundary(), summary(10), call(110_000)))).toBeNull();
    expect(S.startLine(jsonl(boundary(), summary(10), call(110_001)))).toContain('about 110k tokens');
    expect(S.startLine(jsonl(boundary(), call(90_000)), { limit: 80_000 })).toContain('about 90k tokens (over 80k)');
  });

  it('only the newest compaction counts, and only its first real call', () => {
    expect(S.startLine(HIGH + jsonl(boundary(), summary(10), call(85_000), call(200_000)))).toBeNull();
    // Compacted, but no call yet: the start is not measured.
    expect(S.startLine(HIGH + jsonl(boundary(), summary(10)))).toBeNull();
    // An API error row and a subagent's row are not the first call.
    const error = { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [], usage: { input_tokens: 0 } } };
    expect(S.startLine(jsonl(boundary(), error, call(200_000, { isSidechain: true }), call(85_000)))).toBeNull();
  });

  it('no compaction, a row cut in the middle, or the name only quoted in a message: no line', () => {
    expect(S.startLine('')).toBeNull();
    expect(S.startLine(jsonl(call(200_000)))).toBeNull();
    expect(S.startLine(HIGH.slice(HIGH.indexOf('"compact_boundary"')))).toBeNull();
    expect(S.startLine(HIGH.slice(0, HIGH.indexOf('"cache_read_input_tokens"')))).toBeNull();
    expect(S.startLine(jsonl(user('q', JSON.stringify(boundary())), call(200_000)))).toBeNull();
  });

  it('kept messages are named only when all of them are in the part that was read', () => {
    const line = S.startLine(HIGH.slice(HIGH.indexOf('\n') + 1));
    expect(line).toContain('skill claude-api (60k characters), summary (51k characters). ');
    expect(line).not.toContain('kept messages');
  });
});

describe('the start line and the log line share one line a day (BASE-CONTEXT-1)', () => {
  const REC = path.join(FOLDER, S.STATE_FILE);
  const once = (fs: object, now: number, more: object = {}) =>
    S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now, fs, tail: () => HIGH, ...more });

  it('both due: the start line wins, the log line waits for the next day', () => {
    const fs = fakeFs({ [FILE]: 300 * MB });
    expect(once(fs, DAY1)).toBe(LINE);
    expect(once(fs, DAY1_LATER)).toBeNull();
    expect(once(fs, DAY2)).toBe(S.warningLine(300 * MB));
    expect(once(fs, DAY2 + 24 * 3_600_000)).toBe(LINE);
  });

  it('the start line needs no large log, and warnMb 0 turns off the log line only', () => {
    expect(once(fakeFs({ [FILE]: MB }), DAY1)).toBe(LINE);
    expect(once(fakeFs({ [FILE]: 900 * MB }), DAY1, { config: { sessionLog: { warnMb: 0 } } })).toBe(LINE);
  });

  it('a transcript that cannot be read: no line, no throw, no record', () => {
    const fs = fakeFs({});
    const tail = () => { throw new Error('EBUSY'); };
    expect(once(fs, DAY1, { tail })).toBeNull();
    expect(once(fs, DAY1, { tail: undefined })).toBeNull();
    expect(fs.files).toEqual({});
  });

  it('a huge transcript: only its tail is read', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'start-tail-'));
    try {
      const file = path.join(dir, 't.jsonl');
      writeFileSync(file, '');
      truncateSync(file, 40 * MB);
      appendFileSync(file, `\n${HIGH}`);
      const text = S.readStartTail(file);
      expect(Buffer.byteLength(text)).toBe(S.START_TAIL_BYTES);
      expect(S.startLine(text)).toBe(LINE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ownerLine: a line the pulse printed is given to the owner once, for the same session and day', () => {
    const fs = fakeFs({ [FILE]: 250 * MB });
    const owner = (session: string | null, now = DAY1) => S.ownerLine({ folder: FOLDER, session, now, fs });
    expect(owner(SESSION)).toBeNull();
    const [line] = S.pulseLines({ config: {}, folder: FOLDER, session: SESSION, dir: DIR, now: DAY1, fs });
    expect(owner('other')).toBeNull();
    expect(owner(null)).toBeNull();
    expect(owner(SESSION, DAY2)).toBeNull();
    expect(owner(SESSION)).toBe(line);
    expect(owner(SESSION)).toBeNull();
    // The brief gives its line to the owner itself, so there is nothing left to pass on.
    const brief = fakeFs({ [FILE]: 250 * MB });
    S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs: brief });
    expect(S.ownerLine({ folder: FOLDER, session: SESSION, now: DAY1, fs: brief })).toBeNull();
  });

  it('ownerLine: a broken record or a failed write gives no line and no throw', () => {
    expect(S.ownerLine({ folder: FOLDER, session: SESSION, now: DAY1, fs: fakeFs({}, { [REC]: '{not json' }) })).toBeNull();
    const fs = fakeFs({ [FILE]: 250 * MB });
    S.pulseLines({ config: {}, folder: FOLDER, session: SESSION, dir: DIR, now: DAY1, fs });
    const failing = { ...fs, writeFileSync() { throw new Error('EPERM'); } };
    expect(S.ownerLine({ folder: FOLDER, session: SESSION, now: DAY1, fs: failing })).toBeNull();
  });
});

describe('transcriptFor: only the current session', () => {
  it('the payload path wins', () => {
    expect(S.transcriptFor({ transcript: FILE, session: 'other' })).toBe(FILE);
  });

  it('a session id joins into the transcripts folder', () => {
    expect(S.transcriptFor({ session: SESSION, dir: DIR })).toBe(FILE);
  });

  it('no session, or a session id that is not a plain id: null (no guessing)', () => {
    expect(S.transcriptFor({ dir: DIR })).toBeNull();
    expect(S.transcriptFor({ session: '../other', dir: DIR })).toBeNull();
    expect(S.transcriptFor({ session: 'a/b', dir: DIR })).toBeNull();
    expect(S.transcriptFor({ session: SESSION })).toBeNull();
  });
});

describe('pulseLines and withWarning', () => {
  it('pulseLines: [] under, [line] over, once per day, [] without a session', () => {
    const fs = fakeFs({ [FILE]: 250 * MB });
    expect(S.pulseLines({ config: {}, folder: FOLDER, session: SESSION, dir: DIR, now: DAY1, fs })).toEqual([
      S.warningLine(250 * MB),
    ]);
    expect(S.pulseLines({ config: {}, folder: FOLDER, session: SESSION, dir: DIR, now: DAY1_LATER, fs })).toEqual([]);
    expect(S.pulseLines({ config: {}, folder: FOLDER, session: null, dir: DIR, now: DAY2, fs })).toEqual([]);
    expect(S.pulseLines({ config: {}, folder: FOLDER, session: SESSION, dir: DIR, now: DAY1, fs: fakeFs({ [FILE]: MB }) })).toEqual([]);
  });

  it('withWarning: the line at the end of the brief when due, the text unchanged otherwise', () => {
    const fs = fakeFs({ [FILE]: 250 * MB });
    const brief = 'Queue state.';
    expect(S.withWarning(brief, { transcript: FILE, config: {}, folder: FOLDER, now: DAY1, fs })).toBe(
      `${brief}\n\n${S.warningLine(250 * MB)}`,
    );
    expect(S.withWarning(brief, { transcript: FILE, config: {}, folder: FOLDER, now: DAY1_LATER, fs })).toBe(brief);
    expect(S.withWarning(brief, { transcript: null, config: {}, folder: FOLDER, now: DAY2, fs })).toBe(brief);
  });
});
