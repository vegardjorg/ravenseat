// OWNER-GUARD-NODIALOG-1 (FR-91, owner 17.12 NO-DIALOG-1): a merge override flag the owner may pass in chat
// (--allow-guard, --allow-unreviewed) whose --owner-said is the owner's fresh line passes without a dialog and spends
// the line; a missing, mismatched or spent line is a deny with a pointer, never an ask. Pure: the guard's own decision
// function over a temporary transcript and spend folder; no process is started.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
const OS = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerSaid.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const R = 'raven' + 'seat';
const G = '--allow' + '-guard';
const LINE = 'DX-1, memory 10, snooze INSP-61';
const DX1 = `${R} merge DX-1 ${G} --without-fill --owner-said "${LINE}"`;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const J = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** The push guard's own options over a transcript whose newest owner message is `line` (nothing spent yet). */
function wired(line: string, uuid = 'u-91', { age = 1, asked = 'DX-1 stops on the merge guard (e2e cap). Merge past it?' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-guard-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const rows = [
    J({ type: 'assistant', timestamp: ago(age + 1), message: { role: 'assistant', content: [{ type: 'text', text: asked }] } }),
    J({ type: 'user', uuid, timestamp: ago(age), origin: { kind: 'human' }, message: { role: 'user', content: line } }),
  ];
  writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  return { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data) };
}

/** The decision the hook writes (NO-DIALOG-1 held, approvals.dialog off). */
const written = (f: { decision: string; reason: string; rule?: string } | null) =>
  f ? ND.held(f.decision, f.reason, { cfg: {}, rule: f.rule, env: {} }).decision : 'none';

describe('OWNER-GUARD-NODIALOG-1: merge --allow-guard on the owner fresh line', () => {
  it('the DX-1 command with a fresh matching line is an allow (no dialog)', () => {
    const f = AA.overrideFinding(DX1, wired(LINE));
    expect(f?.decision).toBe('allow');
    expect(f.rule).toBe('owner-line');
  });

  it('the same command a second time on the spent line is a deny with the pointer, never an ask', () => {
    const o = wired(LINE);
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('allow');
    const f = AA.overrideFinding(DX1, o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/already gave its one pass/);
    expect(f.reason).toMatch(/ask the owner in chat: "Merge DX-1 with --allow-guard\?"/);
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    // A deny stays a deny with approvals.dialog on too.
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('a new owner line passes again in the same spend store, after the first line was spent', () => {
    // One transcript and one spend folder (TEST-LEAKS-1: two fresh folders never proved the reuse).
    const o = wired(LINE, 'u-1');
    const dir = dirs.at(-1)!;
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('allow');
    expect(AA.overrideFinding(DX1, o)?.decision).toBe('deny');
    const next = 'DX-1 again, merge it';
    const rows = [
      J({ type: 'assistant', timestamp: ago(0.5), message: { role: 'assistant', content: [{ type: 'text', text: 'DX-1 is spent. Merge it again?' }] } }),
      J({ type: 'user', uuid: 'u-2', timestamp: ago(0.25), origin: { kind: 'human' }, message: { role: 'user', content: next } }),
    ];
    appendFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
    const again = `${R} merge DX-1 ${G} --owner-said "${next}"`;
    expect(AA.overrideFinding(again, o)?.decision).toBe('allow');
    // The new line gives its one pass too: the same call once more is a deny.
    expect(AA.overrideFinding(again, o)?.decision).toBe('deny');
  });

  it('no --owner-said is a deny with a pointer, not an ask', () => {
    const f = AA.overrideFinding(`${R} merge DX-1 ${G} --without-fill`, wired(LINE));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/--owner-said/);
    expect(f.reason).toMatch(/ask the owner in chat/i);
    expect(written(f)).toBe('deny');
  });

  it('an --owner-said that is not the owner line, or a line that does not name the task, is a deny (never a pass on a note)', () => {
    const wrong = AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "DX-1 merge it"`, wired(LINE));
    expect(wrong?.decision).toBe('deny');
    expect(wrong.rule).toBe('owner-flag-line');
    const other = 'INSP-61 snooze';
    const unnamed = AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "${other}"`, wired(other));
    expect(unnamed?.decision).toBe('deny');
    expect(unnamed.reason).toMatch(/names DX-1/);
  });

  it('--allow-unreviewed takes the same path; --force-red-gate and a mixed flag set keep the old ask', () => {
    const U = '--allow' + '-unreviewed';
    expect(AA.overrideFinding(`${R} merge DX-1 ${U} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('allow');
    const F = '--force' + '-red-gate';
    expect(AA.overrideFinding(`${R} merge DX-1 ${F} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('ask');
    expect(AA.overrideFinding(`${R} merge DX-1 ${G} ${F} --owner-said "${LINE}"`, wired(LINE))?.decision).toBe('ask');
  });

  it('r2 (tests M1): an owner line over 30 minutes old is the owner-line-old deny, in strict and in log mode', () => {
    const strict = AA.overrideFinding(DX1, wired(LINE, 'u-40', { age: 40 }));
    expect(strict?.decision).toBe('deny');
    expect(strict.rule).toBe('owner-line-old');
    // approvals.ownerLine log passes other owner calls on an old line with a note; a merge override is denied.
    const log = AA.overrideFinding(DX1, { ...wired(LINE, 'u-41', { age: 40 }), ownerLineMode: 'log' });
    expect(log?.decision).toBe('deny');
    expect(log.rule).toBe('owner-line-old');
  });

  it('r2 (tests M2a): a bare "yes" to a question naming the task and the flag passes; without the flag, or to an unrelated question, it is denied', () => {
    const yes = `${R} merge DX-1 ${G} --owner-said "yes"`;
    expect(AA.overrideFinding(yes, wired('yes', 'u-50', { asked: `DX-1 stops on the e2e cap. Merge it with ${G}?` }))?.decision).toBe('allow');
    expect(AA.overrideFinding(yes, wired('yes', 'u-52'))?.decision).toBe('deny');
    const f = AA.overrideFinding(yes, wired('yes', 'u-51', { asked: 'Shall I start INSP-61 next?' }));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/names DX-1/);
  });

  it('r2 (tests M2b): a merge override beside a queue call that is not same-line safe keeps the one ask', () => {
    const f = AA.overrideFinding(`${DX1}; ${R} park INSP-61`, wired(LINE));
    expect(f?.decision).toBe('ask');
    expect(f.rule).toBe('override-flag');
  });

  it('r2 (tests L2): no owner line known is the noline deny; --by bob is no owner call and keeps the ask', () => {
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => null, ownerSpend: () => true };
    const f = AA.overrideFinding(DX1, o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-flag-line');
    expect(f.reason).toMatch(/no owner chat line is known/);
    const bob = AA.overrideFinding(`${R} merge DX-1 ${G} --by bob --owner-said "${LINE}"`, wired(LINE));
    expect(bob?.decision).toBe('ask');
    expect(bob.rule).toBe('override-flag');
  });

  it('approvals.ownerLine ask keeps the dialog the owner chose', () => {
    const f = AA.overrideFinding(`${R} merge DX-1 ${G}`, { ...wired(LINE), ownerLineMode: 'ask' });
    expect(f?.decision).toBe('ask');
  });

  it('flagOwnerCall: only merge with owner flags, --by owner only', () => {
    const call = (args: string[]) => ({ name: 'merge', args });
    const o = { rule: 'override-flag', flags: [G] };
    expect(OS.flagOwnerCall(call(['DX-1', G]), o)).toBe(true);
    expect(OS.flagOwnerCall(call(['DX-1', G, '--by', 'owner']), o)).toBe(true);
    expect(OS.flagOwnerCall(call(['DX-1', G, '--by', 'bob']), o)).toBe(false);
    expect(OS.flagOwnerCall(call(['DX-1', '--force']), { rule: 'override-flag', flags: ['--force'] })).toBe(false);
    expect(OS.flagOwnerCall({ name: 'receive', args: ['DX-1', G] }, o)).toBe(false);
    expect(OS.flagOwnerCall(call(['DX-1', G]), { rule: 'override-by-owner', flags: [] })).toBe(false);
  });

  it('a queue agent never passes --allow-guard, with or without the owner line', () => {
    const STD = { baseBranch: 'main', branchPrefix: 'queue/', mainSession: false, agentType: 'track', tool: 'Bash', branch: 'queue/T-1' };
    expect(PG.assess(DX1, STD)?.decision).toBe('deny');
    expect(PG.assess(`${R} merge DX-1 ${G}`, STD)?.decision).toBe('deny');
  });
});

// autonomi-RV12 (OWNER-SPENT-DENY-1 tests L3): the spent-line deny paths no flow test reached.
describe('ownerLineSpentDeny: joined reasons, add grants and an unrecorded entry', () => {
  const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
  const line = { text: 'yes to Q-1, and grant T-2 the hook' };
  const resolve = { name: 'resolve', args: ['Q-1', '--answer', 'yes', '--by', 'owner'] };
  const grant = { name: 'edit', args: ['T-2', '--add-files', 'plugin/scripts/orchestrator/hook-push-guard.mjs', '--by', 'owner'] };
  const add = { name: 'add', args: ['--add-files', 'plugin/scripts/orchestrator/hook-x.mjs', '--by', 'owner'] };

  it('answers and a grant in one command: both pointers, the decide names the answer ids only', () => {
    const f = OC.ownerLineSpentDeny([{ call: resolve, why: OC.SPENT }, { call: grant, why: OC.SPENT }], line);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
    expect(f.reason).toMatch(/decide --apply-recommended --ids "Q-1"/);
    expect(f.reason).toMatch(/A file grant passes once per owner line and task: .*names T-2/);
  });

  it('an add --add-files grant gets the new-line pointer, not a decide', () => {
    const f = OC.ownerLineSpentDeny([{ call: add, why: OC.SPENT }], line);
    expect(f.reason).toMatch(/A file grant passes once per owner line/);
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
  });

  it('one unrecorded entry among spent ones words the whole deny as not recorded', () => {
    const f = OC.ownerLineSpentDeny([{ call: resolve, why: OC.SPENT }, { call: grant, why: 'the spend record could not be written (EACCES)' }], line);
    expect(f.decision).toBe('deny');
    expect(f.reason).toMatch(/could not be recorded \(the spend record could not be written \(EACCES\)\)/);
    expect(f.reason).not.toMatch(/already gave its one pass/);
  });
});

// autonomi-RV12 (OWNER-SPENT-DENY-1 tests L2): a held call (another check refused it) is only checked, never spent; its
// no-pass reason says spent only when the record is there.
describe('held owner spend: the reason it gives no pass', () => {
  it('unspent passes, a spent record is SPENT, no data folder is its own reason', () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-held-'));
    dirs.push(dir);
    const transcript = join(dir, 'session.jsonl');
    const data = join(dir, 'data');
    AA.holdOwnerSpend(transcript);
    try {
      const held = AA.ownerAnswerOptions(transcript, () => data);
      expect(held.ownerSpend('k-1')).toBe(true);
      const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');
      AA.releaseOwnerSpend(transcript);
      expect(SP.spendOwnerLineWhy(data, 'k-1')).toBe(true);
      AA.holdOwnerSpend(transcript);
      expect(held.ownerSpend('k-1')).toBe(SP.SPENT_ALREADY);
      expect(AA.ownerAnswerOptions(transcript, () => null).ownerSpend('k-1')).toBe('no data folder is known');
      expect(held.ownerSpend('')).toBe('the owner line has no key');
    } finally {
      AA.releaseOwnerSpend(transcript);
    }
  });
});
