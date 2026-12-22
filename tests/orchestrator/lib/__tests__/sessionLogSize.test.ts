// =============================================================
// sessionLogSize.test.ts: the restart advice when the orchestrator's session log passes sessionLog.warnMb
// (SESSION-SIZE-WARN-1, lib/sessionLogSize.js).
//
// Locks: under, at and over the threshold; a missing file (no line, no throw); warnMb 0 (off); once per day (a second
// call the same day is quiet, the next day shows again); only the current session's file (payload path, or the
// cursor's session id joined into the transcripts folder, never another name); the brief gets the line at the end.
// Pure: a fake fs in memory, no real transcript and no process.
// =============================================================
import { describe, expect, it } from 'vitest';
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
    expect(S.warnOnce({ file: FILE, config: {}, folder: FOLDER, now: DAY1, fs })).toBe(
      'The session log is 230 MB: restart Claude Code with continue today to keep compactions cheap.',
    );
    expect(fs.stats).toEqual([FILE]);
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
