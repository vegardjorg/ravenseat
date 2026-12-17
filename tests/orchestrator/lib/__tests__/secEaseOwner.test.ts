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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QL = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

// eslint-disable-next-line @typescript-eslint/no-require-imports
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const R = 'raven' + 'seat';
const WORK = { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true };
/** The options hook-push-guard.mjs passes from the shipped configuration (k.approvals). */
const SHIPPED = {
  ownerLineMode: QC.STANDARD.approvals.ownerLine,
  protectedGrantDialog: QC.STANDARD.approvals.protectedGrantDialog,
  ownerAssent: QC.STANDARD.approvals.assent,
};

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

  it('the shipped defaults: approvals.protectedGrantDialog off and approvals.ownerLine log', () => {
    expect(QC.STANDARD.approvals.protectedGrantDialog).toBe('off');
    expect(QC.STANDARD.approvals.ownerLine).toBe('log');
    expect(AA.overrideFinding(grant, { ...o, ...SHIPPED })).toBeNull();
  });

  it('approvals.protectedGrantDialog off raises no dialog', () => {
    expect(AA.overrideFinding(grant, { ...o, protectedGrantDialog: 'off' })).toBeNull();
  });

  it('on brings the dialog back, with the line that names the setting', () => {
    const f = AA.overrideFinding(grant, { ...o, protectedGrantDialog: 'on' });
    expect(f?.decision).toBe('ask');
    expect(f?.reason).toContain(AA.GRANT_DIALOG_NOTE);
  });

  // Owner 17.12 (phone): this exact shape raised a dialog although the owner had answered in chat.
  describe('resolve <ID>-FILES --choice 1 --by owner --owner-said ... --reading ... (a file-grant question)', () => {
    const PROTECTED = ['queue.config.json', 'plugin/hooks/hooks.json'];
    const questionOf = (id: string) =>
      id.toUpperCase() === 'SEC-EASE-1-FILES' ? { text: 'Grant the files?', actions: { 1: { addFiles: ['queue.config.json'] } } } : null;
    const call = `${R} resolve SEC-EASE-1-FILES --choice 1 --by owner --owner-said "As recommend" --reading "SEC-EASE-1-FILES: choice 1 because 'As recommend'"`;
    const opts = { ...WORK, ownerLine: () => 'As recommend', protectedPaths: PROTECTED, questionOf };

    // permissions.queueWork on (as on the owner's machine): the allow rule covers resolve, so no finding from the guard
    // means the hook lets it run (allow); the 17.12 dialog was the guard's own ask (rule override-by-owner).
    it('with the shipped defaults the hook does not ask (no finding: the allow rule runs it), with at most one note line', () => {
      const { f, notes } = run(call, { ...opts, ...SHIPPED });
      expect(f).toBeNull();
      expect(notes.length).toBeLessThanOrEqual(1);
    });

    it('approvals.protectedGrantDialog on brings the dialog back (the 17.12 ask)', () => {
      expect(AA.overrideFinding(call, { ...opts, ...SHIPPED, protectedGrantDialog: 'on' })).toMatchObject({ decision: 'ask', rule: 'override-by-owner' });
    });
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

  it('approvals.ownerLine ask brings the add dialog back', () => {
    const command = `${R} add --json '{"id":"Q-9","title":"x"}' --by owner`;
    expect(AA.overrideFinding(command, { ...WORK, ownerLine: () => null, ownerLineMode: 'ask' })?.decision).toBe('ask');
  });
});

describe('acceptance 4: settings set turning a guard down (lib/settingsView.js)', () => {
  const row = REG.rowFor('secretScan.enabled');

  it('needs --i-understand only with approvals.ask on (the owner chose to click every override)', () => {
    expect(SV.weakenNeedsFlag({})).toBe(false);
    expect(SV.weakenNeedsFlag(undefined)).toBe(false);
    expect(SV.weakenNeedsFlag({ approvals: { ask: false } })).toBe(false);
    expect(SV.weakenNeedsFlag({ approvals: { ask: true } })).toBe(true);
  });

  it('the warning is one line that names the key, the value and what it protects against', () => {
    const line = SV.weakenWarningLine(row, 'off');
    expect(line).not.toContain('\n');
    expect(line).toMatch(/^WARNING: this weakens a guard \(secretScan\.enabled off\)/);
    expect(line).toContain(String(row.protects).replace(/\s+/g, ' ').trim());
    expect(line).not.toContain('--i-understand');
  });
});

describe('FR-140: resolve --choice on a question with and without choices', () => {
  const queue = () => ({
    tasks: [],
    question: {
      'Q-N': { text: 'Go on?', choices: ['Yes', 'No'], recommendation: 'Yes' },
      'Q-F': { text: 'Use plan B?', recommendation: 'Use plan B, it is smaller' },
      'Q-X': { text: 'Free text only' },
    },
  });

  it('a numbered question: --choice 2 records that choice, no note', () => {
    const q = queue();
    const r = QL.resolve(q, ['Q-N'], { choice: '2', by: 'owner' });
    expect(r.error).toEqual([]);
    expect(r.answer).toBe('No');
    expect(r.note).toBeUndefined();
  });

  it.each(['1', 'yes', 'Yes', 'ja'])('a no-choice question: --choice %s records the recommendation with one note line', (pick) => {
    const q = queue();
    const r = QL.resolve(q, ['Q-F'], { choice: pick, by: 'owner' });
    expect(r.error).toEqual([]);
    expect(r.answer).toMatch(/^Use plan B, it is smaller \(note: the question has no choices: --choice /);
    expect(r.note).toMatch(/^Q-F: the question has no choices/);
    expect(String(r.note)).not.toContain('\n');
    expect(q.resolutions['Q-F'].answer).toBe(r.answer);
  });

  it('a no-choice question: an --answer given with --choice 1 is the note; other picks and no recommendation still fail', () => {
    expect(QL.resolve(queue(), ['Q-F'], { choice: '1', answer: 'go' }).answer).toBe('Use plan B, it is smaller (note: go)');
    expect(QL.resolve(queue(), ['Q-F'], { choice: '2' }).error.join('\n')).toContain('answer with --answer');
    expect(QL.resolve(queue(), ['Q-X'], { choice: '1' }).error.join('\n')).toContain('answer with --answer');
  });
});
