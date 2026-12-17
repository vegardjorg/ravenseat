// =============================================================
// secEaseOwner.test.ts: SEC-EASE-1 (owner 17.12, plans/security-friction-inventory-2026-12-17.md items 1 and 2 and the
// small extras): fewer stops on the owner's own calls, each with its setting so the old strict behaviour is one setting
// away.
//
// Why: the owner line guard and the protected-file grant dialog were the largest friction sources (8 FR rows on 17.12,
// a 48 min stall). They guard only against the model acting as the owner, and every step they cover is in git.
// Pure: every command is a string given to the guard's functions; nothing is run.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

const R = 'raven' + 'seat';
const WORK = { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true };

/** Runs the guard and returns its finding and the owner line notes it queued. */
function run(command: string, o: Record<string, unknown>) {
  AA.takeOwnerLineNotes();
  const f = AA.overrideFinding(command, o) as { decision?: string; rule?: string; reason?: string } | null;
  return { f, notes: AA.takeOwnerLineNotes() as string[] };
}

describe('acceptance 1: an --owner-said that is not the newest owner line runs, with one logged line', () => {
  const LINE = 'ja, ta Q-1';
  const call = `${R} resolve Q-1 --answer yes --by owner --owner-said "something the owner never wrote"`;

  it.each([undefined, 'log', 'strict'])('mode %s: no deny, no dialog, one note line', (mode) => {
    const records: object[] = [];
    const { f, notes } = run(call, { ...WORK, ownerLine: () => LINE, ownerLineMode: mode, ownerRecord: (e: object) => records.push(e) });
    expect(f).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^OWNER LINE \(note\)/);
    expect(notes[0]).not.toContain('\n');
    expect(records.length).toBeGreaterThan(0);
  });

  it('log: an owner line over 30 minutes old runs with one note instead of the owner-line-old deny', () => {
    const now = Date.now();
    const line = { text: 'approve T-1', key: 'uuid:u-1', at: now - 31 * 60_000 };
    const old = `${R} approve T-1 --by owner --owner-said "approve T-1"`;
    const { f, notes } = run(old, { ...WORK, now, ownerLine: line, ownerLineMode: 'log' });
    expect(f?.decision ?? null).not.toBe('deny');
    expect(f?.decision ?? null).not.toBe('ask');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('31 minutes old');
    // strict keeps the owner-approved freshness deny (LOCK-GUARD-1), one setting away.
    expect(AA.overrideFinding(old, { ...WORK, now, ownerLine: line, ownerLineMode: 'strict' })).toMatchObject({ decision: 'deny', rule: 'owner-line-old' });
  });

  it('ask keeps the dialog as before', () => {
    expect(AA.overrideFinding(call, { ...WORK, ownerLine: () => LINE, ownerLineMode: 'ask' })?.decision ?? null).not.toBe('deny');
  });
});

describe('acceptance 2: a protected-file grant on the owner line', () => {
  const LINE = 'ja, gi Q-1 filen';
  const grant = `${R} edit Q-1 --add-files plugin/hooks/hooks.json --by owner --owner-said "${LINE}"`;
  const o = { ...WORK, ownerLine: () => LINE };

  // The shipped default itself lives in lib/queueConfig.js (approvals.protectedGrantDialog), which this task does not own.
  it('approvals.protectedGrantDialog off raises no dialog', () => {
    expect(AA.overrideFinding(grant, { ...o, protectedGrantDialog: 'off' })).toBeNull();
  });

  it('on brings the dialog back, with the line that names the setting', () => {
    const f = AA.overrideFinding(grant, { ...o, protectedGrantDialog: 'on' });
    expect(f?.decision).toBe('ask');
    expect(f?.reason).toContain(AA.GRANT_DIALOG_NOTE);
  });
});

describe('acceptance 3: decide --apply-recommended with literal --ids and add --by owner', () => {
  const LINE = 'ok';

  it.each([
    `${R} decide --apply-recommended --ids Q-1,Q-2`,
    `${R} decide --apply-recommended --ids Q-1,Q-2 --by owner`,
    `${R} decide --apply-recommended --ids=Q-1 --by owner --owner-said "something else"`,
  ])('no dialog: %s', (command) => {
    const { f } = run(command, { ...WORK, ownerLine: () => LINE });
    expect(f?.decision ?? null).not.toBe('ask');
    expect(f?.decision ?? null).not.toBe('deny');
  });

  it('decide --apply <file> keeps its dialog', () => {
    expect(AA.overrideFinding(`${R} decide --apply answers.json --by owner`, { ...WORK, ownerLine: () => LINE })?.decision).toBe('ask');
  });

  it.each([
    [`${R} add --json '{"id":"Q-9","title":"x"}' --by owner`, () => LINE],
    [`${R} add --json '{"id":"Q-9","title":"x"}' --by owner --owner-said "not a line"`, () => LINE],
    [`${R} add --json '{"id":"Q-9","title":"x"}' --by owner`, () => null],
  ])('add --by owner raises no dialog: %s', (command, ownerLine) => {
    const { f } = run(command, { ...WORK, ownerLine });
    expect(f?.decision ?? null).not.toBe('ask');
    expect(f?.decision ?? null).not.toBe('deny');
  });

  it('add --by owner that grants a protected file keeps the grant rule (protectedGrantDialog on)', () => {
    const command = `${R} add --json '{"id":"Q-9","title":"x","owned_files":["queue.config.json"]}' --by owner`;
    expect(AA.overrideFinding(command, { ...WORK, ownerLine: () => LINE, protectedGrantDialog: 'on' })?.decision).toBe('ask');
  });
});
