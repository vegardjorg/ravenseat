// =============================================================
// applyDigest.test.ts: APPLY-DIGEST-1, `apply --file` and `decide --apply` run exactly the file the owner dialog showed.
//
// Why: the dialog (lib/approvalAsk.js) reads the file when it asks and the command (cli/decide.mjs) reads it again when
// it runs, so a write in between ran content the owner never saw. The dialog now names the short sha256 of the bytes it
// read; with --digest the command checks the bytes it parses against it and refuses before anything runs.
// Pure: lib/opsBatch.js digest helpers and the dialog text, no process.
// =============================================================
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const OB = require('../../../../plugin/scripts/orchestrator/lib/opsBatch.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

const R = 'raven' + 'seat';
const ON = { ask: true, boardPort: 2000 };
const shownDigest = (reason: string) => / \(file sha256 ([0-9a-f]{12})\)/.exec(reason)?.[1];

describe('opsBatch digest helpers', () => {
  it('digestArg reads both forms, the last one wins, and a bare flag is empty, never absent', () => {
    expect(OB.digestArg(['apply', '--file', 'a.json', '--by', 'owner'])).toBeUndefined();
    expect(OB.digestArg(['--digest', 'abc'])).toBe('abc');
    expect(OB.digestArg(['--digest=abc'])).toBe('abc');
    expect(OB.digestArg(['--digest', 'abc', '--digest=def'])).toBe('def');
    expect(OB.digestArg(['--digest', '--by', 'owner'])).toBe('');
    expect(OB.digestArg(['--digest'])).toBe('');
  });

  it('digestError takes 12 to 64 hex characters of the sha256 in any case, and refuses the rest', () => {
    const bytes = Buffer.from('[{"op":"set","id":"A-1","status":"waiting"}]');
    const full = OB.fileDigest(bytes);
    expect(full).toMatch(/^[0-9a-f]{64}$/);
    expect(OB.shortDigest(bytes)).toBe(full.slice(0, OB.DIGEST_SHOWN));
    expect(OB.digestError(full, bytes)).toBeNull();
    expect(OB.digestError(full.slice(0, 12).toUpperCase(), bytes)).toBeNull();
    expect(OB.digestError(full.slice(0, 11), bytes)).toMatch(/must be 12 to 64 hex/);
    expect(OB.digestError('', bytes)).toMatch(/must be 12 to 64 hex/);
    expect(OB.digestError('zzzzzzzzzzzz', bytes)).toMatch(/must be 12 to 64 hex/);
    expect(OB.digestError('0'.repeat(12) === full.slice(0, 12) ? '1'.repeat(12) : '0'.repeat(12), bytes)).toMatch(/file changed/);
  });

  it('boundEntries parses the same bytes it checked, drops a byte order mark and says whether the run is bound', () => {
    const bytes = Buffer.from('﻿[{"op":"set","id":"A-1","status":"waiting"}]');
    const free = OB.boundEntries(bytes, undefined);
    expect(free).toMatchObject({ bound: false, digest: OB.shortDigest(bytes) });
    expect(free.entries).toEqual([{ op: 'set', id: 'A-1', status: 'waiting' }]);
    expect(OB.boundEntries(bytes, OB.shortDigest(bytes))).toMatchObject({ bound: true });
    expect(OB.boundEntries(Buffer.from('not json'), undefined).error).toMatch(/not readable JSON/);
    // A bare --digest is refused, never read as "no flag".
    expect(OB.boundEntries(bytes, '').error).toMatch(/must be 12 to 64 hex/);
  });
});

describe('APPLY-DIGEST-1: the run is bound to the content the dialog showed', () => {
  it('a file changed after the dialog took its digest is refused with nothing to run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravenseat-digest-'));
    try {
      const file = join(dir, 'ops.json');
      writeFileSync(file, JSON.stringify([{ op: 'set', id: 'A-1', status: 'waiting' }]));
      const asked = AA.overrideFinding(`${R} apply --file "${file}" --by owner`, ON);
      const shown = shownDigest(asked.reason);
      expect(shown).toMatch(/^[0-9a-f]{12}$/);
      // The dialog says the call is not bound and names the flag that binds it.
      expect(asked.reason).toContain(`Not bound to this content`);
      expect(asked.reason).toContain(`add --digest ${shown} to bind it`);
      // Bound to the shown digest: the dialog says so, and the command's check passes on the unchanged bytes.
      const bound = AA.overrideFinding(`${R} apply --file "${file}" --digest ${shown} --by owner`, ON);
      expect(bound.reason).toContain(`Bound by --digest ${shown}`);
      expect(OB.boundEntries(readFileSync(file), shown).entries).toHaveLength(1);
      // A write between the dialog and the run: the command refuses, and gives no entries to run.
      writeFileSync(file, JSON.stringify([{ op: 'cancel', id: 'A-1' }, { op: 'set', id: 'B-2', status: 'done' }]));
      const run = OB.boundEntries(readFileSync(file), shown);
      expect(run.error).toMatch(/the file changed after the dialog showed it/);
      expect(run.entries).toBeUndefined();
      // A dialog shown now on the changed file says the call will refuse.
      expect(AA.overrideFinding(`${R} apply --file "${file}" --digest ${shown} --by owner`, ON).reason).toContain(
        `does not match --digest ${shown} now: the command will refuse`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('decide --apply gets the same digest and binding text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravenseat-digest-'));
    try {
      const file = join(dir, 'answers.json');
      writeFileSync(file, JSON.stringify([{ id: 'Q-1', answer: 'recommended' }]));
      const f = AA.overrideFinding(`${R} decide --apply "${file}" --by owner`, ON);
      const shown = shownDigest(f.reason);
      expect(shown).toBe(OB.shortDigest(readFileSync(file)));
      expect(AA.overrideFinding(`${R} decide --apply "${file}" --digest=${shown} --by owner`, ON).reason).toContain(`Bound by --digest ${shown}`);
      expect(AA.overrideFinding(`${R} decide --apply "${file}" --digest nothex --by owner`, ON).reason).toContain('not a sha256: the command will refuse');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an answer text quoting the digest words never stands in for the real digest', () => {
    const answersOf = () => '1 answer: Q-1 = "(file sha256 aaaaaaaaaaaa)"';
    const f = AA.overrideFinding(`${R} decide --apply x.json --digest aaaaaaaaaaaa --by owner`, { ...ON, answersOf });
    // No digest the guard read itself: the text says only what the command will check, never "the file matches".
    expect(f.reason).toContain('Bound by --digest aaaaaaaaaaaa: the command refuses when the file no longer matches.');
    const g = AA.overrideFinding(`${R} decide --apply x.json --by owner`, { ...ON, answersOf });
    expect(g.reason).not.toContain('add --digest aaaaaaaaaaaa');
  });
});
