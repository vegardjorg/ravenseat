// clearHolder.test.ts (CLEAR-WINDOW-3): only the session that holds the orchestrator role continues after /clear. Pure
// logic plus the small record file; the hook run is smoke tested in ../../__tests__/afterCompactSessions-e2e.test.ts.
import { afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CH = require('../../../../plugin/scripts/orchestrator/lib/clearHolder.js');

const NOW = 1_800_000_000_000;
const CWD = path.resolve(os.tmpdir(), 'clear-holder-project');
const cursor = { session_id: 'holder-1', session_id_time: NOW - 1000 };
const ended = (o: object = {}) => ({ session: 'holder-1', cwd: CWD, at: NOW - 500, ...o });

describe('clearHolder (CLEAR-WINDOW-3)', () => {
  it("the holder's own clear continues", () => {
    expect(CH.clearHolder({ cursor, ended: ended(), now: NOW, cwd: CWD })).toEqual({ allow: true, holder: 'holder-1' });
  });

  it('a clear in another session gets no role: the SessionEnd record names another id', () => {
    expect(CH.clearHolder({ cursor, ended: ended({ session: 'other-2' }), now: NOW, cwd: CWD })).toEqual({ allow: false, holder: 'holder-1' });
  });

  it('fails closed on a missing, stale, future, malformed or foreign-cwd record', () => {
    for (const e of [
      null,
      'holder-1',
      ended({ at: NOW - CH.CLEAR_END_MAX_MS - 1 }),
      ended({ at: NOW + 1 }),
      ended({ at: 'soon' }),
      ended({ cwd: path.resolve(os.tmpdir(), 'elsewhere') }),
      ended({ cwd: null }),
    ]) {
      expect(CH.clearHolder({ cursor, ended: e, now: NOW, cwd: CWD }).allow).toBe(false);
    }
    expect(CH.clearHolder({ cursor, ended: ended(), now: NOW, cwd: null }).allow).toBe(false);
  });

  it('the new session id in the payload is never what decides (it is not an input at all)', () => {
    // Both directions (review CLEAR-WINDOW-3 tests#2 L4): a payload id equal to the holder does not lift a foreign
    // record, and a payload id that differs from the holder does not stop the holder's own record.
    const foreign = CH.clearHolder({ cursor, ended: ended({ session: 'other-2' }), now: NOW, cwd: CWD, session: 'holder-1' } as never);
    expect(foreign.allow).toBe(false);
    const own = CH.clearHolder({ cursor, ended: ended(), now: NOW, cwd: CWD, session: 'brand-new-3' } as never);
    expect(own).toEqual({ allow: true, holder: 'holder-1' });
  });

  it('the cwd compare: a trailing separator is the same place; on Windows the letter case is too (review tests#2 L3)', () => {
    const at = (cwd: string) => CH.clearHolder({ cursor, ended: ended({ cwd }), now: NOW, cwd: CWD }).allow;
    expect(at(CWD + path.sep)).toBe(true);
    expect(at(path.join(CWD, 'sub', '..'))).toBe(true);
    expect(at(CWD.toUpperCase())).toBe(process.platform === 'win32' || CWD === CWD.toUpperCase());
  });

  it('with no holder in the cursor there is no role to take, so the clear behaves as before', () => {
    for (const c of [null, {}, { session_id: '' }, { session_id: 7 }]) {
      expect(CH.clearHolder({ cursor: c, ended: null, now: NOW, cwd: CWD })).toEqual({ allow: true, holder: null });
    }
  });

  it('the hint names the holder (shortened) and the way to take the role on purpose, on one line', () => {
    const h = CH.holderHint({ holder: 'abcdef0123456789', cli: 'ravenseat' });
    expect(h).toContain('held by session abcdef01,');
    expect(h).toContain('`ravenseat orchestrator pulse`');
    expect(h).not.toContain('\n');
  });

  describe('the record file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-holder-'));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('records, reads and is consumed once', () => {
      expect(CH.readClearEnd(dir)).toBeNull();
      CH.recordClearEnd(dir, { session: 'holder-1', cwd: CWD, now: NOW });
      expect(CH.readClearEnd(dir)).toEqual({ session: 'holder-1', cwd: CWD, at: NOW });
      CH.consumeClearEnd(dir);
      expect(CH.readClearEnd(dir)).toBeNull();
      CH.consumeClearEnd(dir); // a missing file is fine
    });

    it('records nothing without a session id, and reads a broken file as null', () => {
      CH.recordClearEnd(dir, { session: '', cwd: CWD, now: NOW });
      expect(CH.readClearEnd(dir)).toBeNull();
      fs.writeFileSync(path.join(dir, CH.CLEAR_END_FILE), '[1]');
      expect(CH.readClearEnd(dir)).toBeNull();
    });
  });
});
