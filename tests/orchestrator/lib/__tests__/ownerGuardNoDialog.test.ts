// OWNER-GUARD-NODIALOG-1 (FR-91, owner 17.12 NO-DIALOG-1): a merge override flag the owner may pass in chat
// (--allow-guard, --allow-unreviewed) whose --owner-said is the owner's fresh line passes without a dialog and spends
// the line; a missing, mismatched or spent line is a deny with a pointer, never an ask. Pure: the guard's own decision
// function over a temporary transcript and spend folder; no process is started.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
function wired(line: string, uuid = 'u-91') {
  const dir = mkdtempSync(join(tmpdir(), 'owner-guard-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const rows = [
    J({ type: 'assistant', timestamp: ago(2), message: { role: 'assistant', content: [{ type: 'text', text: 'DX-1 stops on the merge guard (e2e cap). Merge past it?' }] } }),
    J({ type: 'user', uuid, timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: line } }),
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
    expect(f.reason).toMatch(/ask the owner in chat for a new line that names DX-1/);
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    // A deny stays a deny with approvals.dialog on too.
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('a new owner line passes again', () => {
    expect(AA.overrideFinding(DX1, wired(LINE, 'u-1'))?.decision).toBe('allow');
    const next = 'DX-1 again, merge it';
    expect(AA.overrideFinding(`${R} merge DX-1 ${G} --owner-said "${next}"`, wired(next, 'u-2'))?.decision).toBe('allow');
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
