// DECIDE-ZERO-REFUND-2: a decide that the guard passed (its owner line spent in the hook process) but that applies
// nothing (the list changed, or every picked item refused without --partial) gives the line back through the call's
// one-use receipt (spend.js refundReceipt, called by cli/decide.mjs). Once, and only the keys that call spent; a decide
// that applied something deletes the receipt (dropReceipt), so its line stays spent.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');

const R = 'raven' + 'seat';
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const QUESTIONS: Record<string, unknown> = {
  'Q-8': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } },
  'Q-9': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-2', addFiles: ['plugin/hooks/hooks.json'] } } },
};
const J = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** The push guard's own options over a transcript (Q-8 and Q-9 asked, the owner says "As recommend"), and the data folder. */
function wired() {
  const dir = mkdtempSync(join(tmpdir(), 'decide-zero-refund-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const rows = [
    J({ type: 'assistant', timestamp: ago(2), message: { role: 'assistant', content: [{ type: 'text', text: 'Q-8 and Q-9: add plugin/hooks/hooks.json? Recommend: yes for both.' }] } }),
    J({ type: 'user', uuid: 'u-90', timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: 'As recommend' } }),
  ];
  writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  const o: Record<string, unknown> = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data) };
  o.questionOf = (id: string) => Object.entries(QUESTIONS).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] ?? null;
  return { o, data };
}

const reading = (ids: string) => `${ids.replace(',', ' and ')}: recommended, adds plugin/hooks/hooks.json, because 'As recommend'`;
const decide = (ids: string) => `${R} decide --apply-recommended --ids "${ids}" --by owner --owner-said "As recommend" --reading "${reading(ids)}"`;
/** The receipt text cli/decide.mjs builds from its own argv (callKey drops --owner-said and --reading). */
const receiptOf = (ids: string) =>
  OC.callKey({ name: 'decide', args: ['--apply-recommended', '--ids', ids, '--by', 'owner', '--owner-said', 'As recommend', '--reading', reading(ids)] });

/** One guarded run as the hook does it: the decision, then the hook's allow settles this process's spends. */
function guard(cmd: string, o: Record<string, unknown>) {
  const f = AA.overrideFinding(cmd, o);
  SP.settleOwnerSpends(f?.decision === 'deny' ? 'deny' : 'allow');
  return f?.decision ?? 'pass';
}

const receipts = (data: string) => {
  const d = join(data, SP.SPENT_DIR, 'receipts');
  return existsSync(d) ? readdirSync(d) : [];
};

describe('DECIDE-ZERO-REFUND-2: a decide that applies nothing gives its owner line back, once', () => {
  it('acceptance 1: all picked items refused (or a stale list): the receipt refund lets the same line answer once more', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8,Q-9'), o)).toBe('pass');
    expect(receipts(data)).toHaveLength(1);
    // Without a refund the line is spent: the same decide is denied.
    expect(guard(decide('Q-8,Q-9'), o)).toBe('deny');
    // decide.mjs applied nothing: it settles its receipt as a refund (both question keys come back).
    expect(SP.refundReceipt(data, receiptOf('Q-8,Q-9'))).toBe(2);
    expect(receipts(data)).toHaveLength(0);
    // The same line answers once afterwards, then it is spent again.
    expect(guard(decide('Q-8,Q-9'), o)).toBe('pass');
    expect(guard(decide('Q-8,Q-9'), o)).toBe('deny');
  });

  it('a one-id decide spends through the receipt path too', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8'), o)).toBe('pass');
    expect(SP.refundReceipt(data, receiptOf('Q-8'))).toBe(1);
    expect(guard(decide('Q-8'), o)).toBe('pass');
  });

  it('acceptance 2: a decide that applied at least one answer keeps the line spent (dropReceipt, no refund after it)', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8,Q-9'), o)).toBe('pass');
    expect(SP.dropReceipt(data, receiptOf('Q-8,Q-9'))).toBe(0);
    expect(receipts(data)).toHaveLength(0);
    expect(SP.refundReceipt(data, receiptOf('Q-8,Q-9'))).toBe(0);
    expect(guard(decide('Q-8,Q-9'), o)).toBe('deny');
  });

  it('acceptance 3: a second refund for one call gives nothing back', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8,Q-9'), o)).toBe('pass');
    expect(SP.refundReceipt(data, receiptOf('Q-8,Q-9'))).toBe(2);
    expect(SP.refundReceipt(data, receiptOf('Q-8,Q-9'))).toBe(0);
    expect(guard(decide('Q-8,Q-9'), o)).toBe('pass');
    // The second pass wrote a new receipt; a refund from the first call is used up, so only that one may settle it.
    expect(guard(decide('Q-8,Q-9'), o)).toBe('deny');
  });

  it('acceptance 3: a refund never gives back keys another call spent', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8'), o)).toBe('pass');
    expect(guard(decide('Q-9'), o)).toBe('pass');
    // The Q-8 call refunds: only its own key comes back; the Q-9 call's spend stays.
    expect(SP.refundReceipt(data, receiptOf('Q-8'))).toBe(1);
    expect(guard(decide('Q-9'), o)).toBe('deny');
    expect(guard(decide('Q-8'), o)).toBe('pass');
    // A call that spent nothing (no receipt of its own) gives nothing back.
    expect(SP.refundReceipt(data, receiptOf('Q-8,Q-9'))).toBe(0);
    expect(guard(decide('Q-9'), o)).toBe('deny');
  });

  it('a receipt naming keys the log does not hold as spent, or an old one, gives nothing back', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8'), o)).toBe('pass');
    const file = join(data, SP.SPENT_DIR, 'receipts', receipts(data)[0]);
    writeFileSync(file, J({ ks: ['f'.repeat(40), '../ledger'], at: Date.now() }));
    expect(SP.refundReceipt(data, receiptOf('Q-8'))).toBe(0);
    expect(guard(decide('Q-8'), o)).toBe('deny');
    const { o: o2, data: data2 } = wired();
    expect(guard(decide('Q-8'), o2)).toBe('pass');
    expect(SP.refundReceipt(data2, receiptOf('Q-8'), { now: Date.now() + SP.RECEIPT_MAX_AGE_MS + 1000 })).toBe(0);
    expect(guard(decide('Q-8'), o2)).toBe('deny');
  });

  // FIX-REVIEW-1812B-1: the hook reads the raw `/c/x`; Git Bash hands the CLI `C:/x`.
  it('a /c/ path and a C:/ path give the same callKey on Windows, in both flag forms; elsewhere they stay two paths', () => {
    const key = (file: string, platform: string, form = '=') =>
      OC.callKey({ name: 'decide', args: [...(form === '=' ? [`--apply=${file}`] : ['--apply', file]), '--by', 'owner'] }, { platform });
    for (const form of ['=', ' ']) {
      expect(key('/c/Temp/answers.json', 'win32', form)).toBe(key('C:/Temp/answers.json', 'win32', form));
      expect(key('/c/Temp/answers.json', 'win32', form)).not.toBe(key('/d/Temp/answers.json', 'win32', form));
      expect(key('/c/Temp/answers.json', 'linux', form)).not.toBe(key('C:/Temp/answers.json', 'linux', form));
    }
    // Only a leading one-letter folder is a drive.
    expect(key('/cc/x.json', 'win32')).toContain('/cc/x.json');
    expect(key('a/c/x.json', 'win32')).toContain('a/c/x.json');
  });

  it.runIf(process.platform === 'win32')('the receipt of a line with a /c/ path is the one the CLI settles with its C:/ path', () => {
    const [hook] = SP.lineCallKeys(`${R} decide --apply /c/Temp/answers.json --by owner`);
    expect(hook).toBe(OC.callKey({ name: 'decide', args: ['--apply', 'C:/Temp/answers.json', '--by', 'owner'] }));
  });

  // skip-ok: root writes to a read-only file, so the refusal this test needs cannot be made there
  it.skipIf(process.getuid?.() === 0)('a refund the log could not record is not counted as given back, and the line stays spent', () => {
    const { o, data } = wired();
    expect(guard(decide('Q-8'), o)).toBe('pass');
    const log = join(data, SP.SPENT_DIR, SP.LEDGER_FILE);
    chmodSync(log, 0o444);
    try {
      expect(SP.refundReceipt(data, receiptOf('Q-8'))).toBe(0);
    } finally {
      chmodSync(log, 0o644);
    }
    expect(guard(decide('Q-8'), o)).toBe('deny');
  });

  it('mayHaveApplied: a child stopped at its time cap or by a signal, never one that ended with an exit code', () => {
    expect(SP.mayHaveApplied({ code: 'ETIMEDOUT', signal: 'SIGKILL' })).toBe(true);
    expect(SP.mayHaveApplied({ signal: 'SIGTERM', status: null })).toBe(true);
    expect(SP.mayHaveApplied({ signal: null, status: 1 })).toBe(false);
    expect(SP.mayHaveApplied({ code: 'ENOENT' })).toBe(false);
  });

  it('runChild: a killed or timed-out child leaves the call unsure (the line stays spent), one that failed does not', async () => {
    const { runChild } = await import('../../../../plugin/scripts/orchestrator/cli/decide.mjs');
    const p = { id: 'Q-8', args: ['resolve', 'Q-8', '--by', 'owner'] };
    const ended = (e: object) => {
      const applied = { n: 0, unsure: false };
      const exec = () => {
        throw Object.assign(new Error('stopped'), e);
      };
      expect(runChild(p, { exec, applied })).toBe(false);
      return applied;
    };
    expect(ended({ signal: 'SIGTERM', status: null })).toEqual({ n: 0, unsure: true });
    expect(ended({ code: 'ETIMEDOUT', signal: 'SIGKILL' })).toEqual({ n: 0, unsure: true });
    expect(ended({ signal: null, status: 1, stderr: 'refused' })).toEqual({ n: 0, unsure: false });
    const applied = { n: 0, unsure: false };
    expect(runChild(p, { exec: () => '', applied })).toBe(true);
    expect(applied).toEqual({ n: 1, unsure: false });
  });

  it('a guard deny after the spend (the call never ran) takes the receipt back with the spend', () => {
    const { o, data } = wired();
    expect(AA.overrideFinding(decide('Q-8'), o)).toBeNull();
    expect(receipts(data)).toHaveLength(1);
    expect(SP.settleOwnerSpends('deny')).toBe(1);
    expect(receipts(data)).toHaveLength(0);
    expect(guard(decide('Q-8'), o)).toBe('pass');
  });
});
