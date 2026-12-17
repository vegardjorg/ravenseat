// OWNER-SPENT-DENY-1 (FR-90, owner 17.12 NO-DIALOG-1): an owner call whose owner line already gave its one pass, and
// that would otherwise keep a dialog (a protected grant, a FILE GRANT resolve), is denied with one line that names a
// single batched `decide --apply-recommended` call. The spend guard stays: a spent line never passes that call.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');

const R = 'raven' + 'seat';
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const GRANT = (id: string, line: string) =>
  `${R} edit ${id} --add-files plugin/hooks/hooks.json --by owner --owner-said "${line}" --reading "${id}: grant because '${line}'"`;

/** The default setup with a real spend record folder (spendOwnerLine), as the push guard wires it. */
function withFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'owner-spent-deny-'));
  dirs.push(dir);
  return (line: { text: string; key: string }, extra: Record<string, unknown> = {}) => ({
    ask: false,
    queueWork: true,
    boardPort: 2000,
    ownerLine: () => line,
    ownerSpend: (key: string) => AA.spendOwnerLine(dir, key),
    ...extra,
  });
}

describe('OWNER-SPENT-DENY-1: a spent owner line on an owner call is a deny with the batched decide, never a dialog', () => {
  it('the first call passes; a second call on the same spent line is denied (not asked) and names one decide --apply-recommended', () => {
    const opts = withFolder();
    const line = { text: 'Q-1 Q-2 ja', key: 'uuid:u-1' };
    expect(AA.overrideFinding(GRANT('Q-1', line.text), opts(line))).toBeNull();
    const f = AA.overrideFinding(GRANT('Q-1', line.text), opts(line));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/decide --apply-recommended --ids "Q-1"/);
    expect(f.reason).toContain('--by owner --owner-said "Q-1 Q-2 ja"');
    expect(f.reason).toMatch(/ONE call/);
    // NO-DIALOG-1 passes a deny on unchanged, also with approvals.dialog on: no dialog either way.
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('a spent line never passes a second owner call (a stub spend that always reports spent)', () => {
    const line = { text: 'Q-1 ja', key: 'uuid:u-9' };
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend: () => false };
    const f = AA.overrideFinding(GRANT('Q-1', line.text), o);
    expect(f).not.toBeNull();
    expect(f.decision).not.toBe('allow');
    expect(f.decision).toBe('deny');
  });

  it('a new owner message passes again', () => {
    const opts = withFolder();
    const first = { text: 'Q-1 ja', key: 'uuid:u-1' };
    expect(AA.overrideFinding(GRANT('Q-1', first.text), opts(first))).toBeNull();
    expect(AA.overrideFinding(GRANT('Q-1', first.text), opts(first))?.decision).toBe('deny');
    const next = { text: 'Q-1 ja igjen', key: 'uuid:u-2' };
    expect(AA.overrideFinding(GRANT('Q-1', next.text), opts(next))).toBeNull();
  });

  it('the loser of two parallel calls (the spent record exists: EEXIST) gets the same deny', () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-spent-race-'));
    dirs.push(dir);
    const line = { text: 'Q-1 ja', key: 'uuid:u-7' };
    // Both calls judge the line; the winner's exclusive create is first, the loser's create meets EEXIST.
    let winner = true;
    const ownerSpend = (key: string) => {
      if (winner) {
        winner = false;
        expect(AA.spendOwnerLine(dir, key)).toBe(true);
      }
      return AA.spendOwnerLine(dir, key);
    };
    const f = AA.overrideFinding(GRANT('Q-1', line.text), { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend });
    expect(f?.decision).toBe('deny');
    expect(f.reason).toMatch(/decide --apply-recommended/);
  });

  it('approvals.ownerLine ask keeps the dialog the owner chose', () => {
    const line = { text: 'Q-1 ja', key: 'uuid:u-3' };
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend: () => false, ownerLineMode: 'ask' };
    expect(AA.overrideFinding(GRANT('Q-1', line.text), o)?.decision).toBe('ask');
  });

  it('the batched decide reason: ids of every denied call, the line without double quotes, never a run-time word', () => {
    const r = OC.ownerLineSpentDeny(
      [
        { name: 'resolve', args: ['Q-2', '--choice', '1'] },
        { name: 'resolve', args: ['Q-3', '--choice', '1'] },
      ],
      { text: 'As "recommend"' },
    );
    expect(r.decision).toBe('deny');
    expect(r.reason).toContain(`${R} decide --apply-recommended --ids "Q-2,Q-3" --by owner --owner-said "As recommend"`);
    expect(r.reason).toMatch(/or wait for a new owner line/);
    const none = OC.ownerLineSpentDeny([{ name: 'edit', args: ['$X'] }], { text: 'ok' });
    expect(none.reason).toContain('--ids "<nr list or ids>"');
  });
});
