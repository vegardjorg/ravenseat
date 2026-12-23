// OWNER-NUMBERS-READY-1: an owner line that picks numbers in a few words ("1,3 som anbefalt") gets the same ready
// --reading to copy as a plain short yes. Only the text of the refusal changes: no call passes that was refused before,
// and a line that says no gets no ready step. Unit level: the guard's own decision function, no process is started.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const AA = require(`${LIB}/approvalAsk.js`);
const OC = require(`${LIB}/approval/ownerCall.js`);
const PG = require(`${LIB}/pushGuard.js`);

const R = 'raven' + 'seat';
const MERGE = `${R} merge T-1 ${'--allow' + '-guard'}`;
type F = { decision?: string; reason: string; rule?: string } | null;

/** The default setup (approvals.ask off, the prompts groups on) with the owner's newest chat line. */
const opts = (line: string, extra: Record<string, unknown> = {}) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ownerLine: () => line,
  ownerSpend: () => true,
  ...extra,
});
const merge = (line: string, more = '', extra: Record<string, unknown> = {}) =>
  AA.overrideFinding(`${MERGE} --owner-said "${line}"${more}`, opts(line, extra)) as F;
const ready = (text: string) => OC.readyReading({ name: 'merge', args: ['T-1', '--allow' + '-guard'] }, { text });

const PICKS = ['1,3 som anbefalt', 'Som anbefalt på 1,2', '1 og 3 som anbefalt', '1, 2 og 4: ja takk', '1-3 comme conseillé', 'Ja 2.', '1,3 はい', '1,3 👍'];
const NOS = ['nei til 1,3', 'Nei 1', '1,3 nei', '1 ja, 2 nei', 'ikke 2', 'vent med 1,3', 'avslå 1 og 3', 'no to 1,3', "don't do 2", 'nein zu 1', 'pas le 2', '1,3 いいえ', '不要 1', '1,3 👎'];

describe('OWNER-NUMBERS-READY-1: a numbered owner answer gets a ready next step', () => {
  it.each(PICKS)('merge with a guard override on "%s" is refused with one ready --reading, which works as printed', (line) => {
    const f = merge(line);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toContain(`--reading "T-1: yes to this call because '${line}'"`);
    expect(f!.reason).toContain('if it is a no or about something else, do not run it');
    const flag = /--reading "[^"]*"/.exec(f!.reason)![0];
    expect(merge(line, ` ${flag}`)?.decision).toBe('allow');
  });

  it('with no --owner-said the refusal gives both flags and spends nothing', () => {
    const line = '1,3 som anbefalt';
    const now = Date.now();
    const f = AA.overrideFinding(MERGE, opts(line, {
      now,
      ownerLine: () => ({ text: line, key: 'k', at: now - 60_000 }),
      ownerSpend: () => expect.unreachable('spent the line'),
    })) as F;
    expect(f?.decision).toBe('deny');
    expect(f!.reason).toContain(`--owner-said "${line}" --reading "T-1: yes to this call because '${line}'"`);
  });

  it.each(NOS)('a no with numbers ("%s") gets no ready step', (line) => {
    const f = merge(line);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).not.toContain('--reading');
    expect(f!.reason).toContain('Ask the owner in chat for a line that names T-1');
    expect(ready(line)).toBeNull();
  });

  it.each(['Nei', 'Nein, danke', 'Vent', '👎'])('a no without numbers ("%s") gets none either', (line) => {
    expect(ready(line)).toBeNull();
  });

  it.each([
    ['a long line', '1,3 som anbefalt, og så tar vi resten i morgen'],
    ['over 40 characters', '1,3 gjennomføringsbestemmelsesansvarlighet'],
    ['numbers alone', '1,3'],
    ['numbers and a joining word alone', '1 og 4'],
    ['a task id', 'T-2 først'],
    ['a time', 'Møte 14:30'],
    ['a version', 'Versjon 2.1 ute'],
    ['a large number', 'Budsjett 500 kroner'],
    ['a question', '1,3 som anbefalt?'],
  ])('%s ("%s") keeps the general text', (_name, line) => {
    const f = merge(line);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).not.toContain('--reading');
  });

  it('a queue agent is refused as an agent, with no ready step, also with the ready --reading on its call', () => {
    // Two of the queue's own types (a user's own subagent is not guarded by default, queueAgentGuard.test.ts).
    for (const agentType of ['track', 'reviewer-security']) {
      const ctx = { baseBranch: 'main', branchPrefix: 'queue/', mainSession: false, agentType, tool: 'Bash', branch: 'queue/T-9' };
      const line = '1,3 som anbefalt';
      const plain = PG.assess(`${MERGE} --owner-said "${line}"`, ctx);
      const withReading = PG.assess(`${MERGE} --owner-said "${line}" ${ready(line)!.flag}`, ctx);
      for (const f of [plain, withReading]) {
        expect(f?.decision, agentType).toBe('deny');
        expect(f.reason, agentType).toContain('a queue agent never passes it');
      }
      expect(plain.reason, agentType).not.toContain('--reading');
    }
  });

  it('a trust-setting call never gets the ready step, and never passes on it', () => {
    const line = '1,3 som anbefalt';
    const trust = `${R} surface accept --by owner --owner-said "${line}"`;
    for (const command of [trust, `${trust} --reading "surface accept: yes because '${line}'"`]) {
      const f = AA.overrideFinding(command, opts(line)) as F;
      expect(f?.decision).toBe('ask');
      expect(f!.reason).toContain('never on --reading');
      expect(f!.reason).not.toContain('yes to this call');
    }
  });
});
