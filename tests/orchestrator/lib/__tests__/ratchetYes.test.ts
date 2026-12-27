// =============================================================
// ratchetYes.test.ts: RATCHET-YES-1. Two causes of a repeated owner question (FR-261, FR-262):
//   1. a new E2E test file that the approved task names raises max in e2eFiles.baseline.json by itself (ratchetMerge.js);
//   2. the --reading form a refused merge override prints passes for the same owner line, however bash quotes it
//      (approval/findings.js). A no, and a line over the time limit, stay refused.
// Pure: a fake git, a task passed in, no process.
// =============================================================
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const AA = require(`${LIB}/approvalAsk.js`);
const RM = require(`${LIB}/ratchetMerge.js`);

const BL = 'tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json';
const OLD = 'tests/orchestrator/__tests__/old.test.ts';
const NEW = 'tests/orchestrator/__tests__/fresh.test.ts';
const NEW2 = 'tests/orchestrator/__tests__/fresh2.test.ts';
const why = (file: string, reason: unknown = 'it needs a real process') => ({ file, reason });
const baseline = (max: number, reasons: object[], extra: object = {}) => `${JSON.stringify({ about: 'x', max, reasons, ...extra }, null, 2)}\n`;
const FORK = baseline(363, [why(OLD)]);

type Case = { tip?: string; main?: string | null; diff?: string[]; task?: object | null; path?: string; fork?: string };
const TASK = { id: 'T-1', status: 'review', new_files: [NEW] };

/** The merge step's answer: the exit codes, the text it printed and the baselines that stopped. */
function merge({ tip = baseline(364, [why(OLD), why(NEW)]), main = FORK, diff = ['A', NEW], task = TASK, path = BL, fork = FORK }: Case = {}) {
  const git = (...a: string[]) => {
    if (a[0] === 'diff') return { status: 0, stdout: `${['M', path, ...diff].join('\0')}\0` };
    if (a[0] === 'merge-base') return { status: 0, stdout: 'fork\n' };
    const text = ({ [`fork:${path}`]: fork, [`HEAD:${path}`]: main, [`tip:${path}`]: tip } as Record<string, string | null>)[a[1]];
    return text == null ? { status: 128, stdout: '' } : { status: 0, stdout: text };
  };
  const exits: number[] = [];
  const printed: string[] = [];
  const err = console.error;
  console.error = (s: string) => printed.push(s);
  try {
    const stops = RM.checkBaselinesAtMerge({ branch: 'queue/T-1', tip: 'tip', git, taskOf: () => task, exit: (c: number) => exits.push(c) });
    return { stops, exits, text: printed.join('\n') };
  } finally {
    console.error = err;
  }
}

describe('acceptance 1: new test files the approved task names raise the E2E count by themselves', () => {
  it.each<[string, Case]>([
    ['one new file with a reason', {}],
    ['two new files, max up by two', { tip: baseline(365, [why(OLD), why(NEW), why(NEW2)]), diff: ['A', NEW, 'A', NEW2], task: { ...TASK, new_files: [NEW, NEW2] } }],
    ['main raised by another task meanwhile', { main: baseline(364, [why(OLD), why('tests/orchestrator/__tests__/other.test.ts')]), tip: baseline(365, [why(OLD), why(NEW), why(NEW2)]), diff: ['A', NEW, 'A', NEW2], task: { ...TASK, new_files: [NEW, NEW2] } }],
    ['a new unit test beside it, with no entry', { diff: ['A', NEW, 'A', 'tests/orchestrator/lib/__tests__/unit.test.ts'] }],
    ['a listed path with backslashes', { task: { ...TASK, new_files: [NEW.replace(/\//g, '\\')] } }],
  ])('%s: merges with no question', (_name, c) => {
    expect(merge(c)).toEqual({ stops: [], exits: [], text: '' });
  });

  it('the task is found in queue.json by its branch, else by its id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ratchet-yes-'));
    const before = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = dir;
    try {
      expect(RM.queueTask({ branch: 'queue/T-1', id: 'T-1' })).toBeNull(); // no queue: no task, so a raise stops
      writeFileSync(join(dir, 'queue.json'), JSON.stringify({ tasks: [{ id: 'T-1' }, { id: 'T-2', branch: 'own/name' }] }));
      expect(RM.queueTask({ branch: 'queue/T-1', id: 'T-1' })).toMatchObject({ id: 'T-1' });
      expect(RM.queueTask({ branch: 'own/name', id: null })).toMatchObject({ id: 'T-2' });
      expect(RM.queueTask({ branch: 'queue/T-9', id: 'T-9' })).toBeNull();
    } finally {
      if (before === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('acceptance 2: any other raise stops as before', () => {
  const OTHER = 'tests/guards/other.baseline.json';
  it.each<[string, Case]>([
    ['no new file', { diff: ['M', NEW] }],
    ['no reasons entry', { tip: baseline(364, [why(OLD)]) }],
    ['an empty reason', { tip: baseline(364, [why(OLD), why(NEW, '  ')]) }],
    ['a reason that is no text', { tip: baseline(364, [why(OLD), why(NEW, null)]) }],
    ['a file the task does not list', { task: { ...TASK, new_files: [NEW2] } }],
    ['a task with no new_files', { task: { id: 'T-1', status: 'review' } }],
    ['a task nobody approved', { task: { ...TASK, status: 'proposed' } }],
    ['no task known', { task: null }],
    ['max up by more than the new files', { tip: baseline(365, [why(OLD), why(NEW)]) }],
    ['two entries, one of them not listed', { tip: baseline(365, [why(OLD), why(NEW), why(NEW2)]), diff: ['A', NEW, 'A', NEW2] }],
    ['the same file twice', { tip: baseline(365, [why(OLD), why(NEW), why(NEW, 'again')]) }],
    ['an entry for a file that was there', { tip: baseline(364, [why(OLD, 'new words')]), task: { ...TASK, new_files: [OLD] } }],
    ['a moved test file', { diff: ['A', NEW, 'D', OLD] }],
    ['another count beside max', { tip: baseline(364, [why(OLD), why(NEW)], { extra: 1 }) }],
    ['a base branch version git cannot read', { main: null }],
    ['a tip that is not canonical', { tip: baseline(364, [why(OLD), why(NEW)]).replace(/\n/g, '\r\n') }],
    ['another ratchet baseline', { path: OTHER }],
  ])('%s: exit 4', (_name, c) => {
    const r = merge(c);
    expect(r.exits).toEqual([4]);
    expect(r.stops.map((s: { path: string }) => s.path)).toEqual([c.path ?? BL]);
    expect(r.text).toContain('a raised one is the owner\'s call');
  });

  it('raises() with no branch and no id reports the raise and asks for no task', () => {
    const git = (...a: string[]) =>
      a[0] === 'diff' ? { status: 0, stdout: `M\0${BL}\0A\0${NEW}\0` } : { status: 0, stdout: a[0] === 'merge-base' ? 'fork\n' : a[1] === `tip:${BL}` ? baseline(364, [why(OLD), why(NEW)]) : FORK };
    const none = () => expect.unreachable('the queue was read');
    expect(RM.raises({ tip: 'tip', git, taskOf: none })).toEqual([{ path: BL, raises: ['max: 363 -> 364'] }]);
    expect(RM.raises({ tip: 'tip', git, id: 'T-1', taskOf: () => TASK })).toEqual([]);
  });
});

describe('the printed --reading form of a refused merge override (FR-262)', () => {
  const R = 'raven' + 'seat';
  const MERGE = `${R} merge T-1 --allow-guard`;
  /** A word in bash single quotes, as a script's shell helper writes it: ' becomes '\''. */
  const bashQuoted = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const run = (command: string, text: string, { minutes = 1, tool = 'Bash' } = {}) => {
    const now = Date.now();
    return AA.overrideFinding(command, {
      ask: false,
      queueWork: true,
      boardPort: 2000,
      ownerAssent: 'loose',
      ownerLine: () => ({ text, key: 'k', at: now - minutes * 60_000 }),
      ownerSpend: () => true,
      now,
      tool,
    }) as { decision: string; reason: string; rule: string } | null;
  };
  const passed = (f: { decision: string } | null) => f === null || f.decision === 'allow';

  it.each(['As recommend', 'Ja', '1-2 som anbefalt', "D'accord"])('acceptance 3: "%s" gives a form that passes as printed and in bash single quotes', (line) => {
    const said = `${MERGE} --owner-said "${line}"`;
    const refused = run(said, line);
    expect(refused).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    const reading = /--reading "([^"]*)"/.exec(refused!.reason)![1];
    for (const tool of ['Bash', 'PowerShell']) expect(passed(run(`${said} --reading "${reading}"`, line, { tool }))).toBe(true);
    const quoted = `${MERGE} --owner-said ${bashQuoted(line)} --reading`;
    expect(passed(run(`${quoted} ${bashQuoted(reading)}`, line))).toBe(true);
    // The call of 27.12: the form, with words of the orchestrator's own after it.
    expect(passed(run(`${quoted} ${bashQuoted(`${reading} answers question 2, raising e2eFiles.baseline.json`)}`, line))).toBe(true);
  });

  it('acceptance 4: a no gets no form, and a reading that quotes a yes the owner never wrote is refused', () => {
    const f = run(`${MERGE} --owner-said 'Nei'`, 'Nei');
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).not.toContain('--reading');
    expect(f!.reason).toContain("If the owner's line is a no to this call, do not run it.");
    for (const said of ['Nei', 'Ja']) expect(run(`${MERGE} --owner-said '${said}' --reading ${bashQuoted("T-1: yes to this call because 'Ja'")}`, 'Nei')?.decision).toBe('deny');
  });

  it('acceptance 4: a line over 30 minutes old is refused, also with the form', () => {
    const f = run(`${MERGE} --owner-said 'Ja' --reading ${bashQuoted("T-1: yes to this call because 'Ja'")}`, 'Ja', { minutes: 31 });
    expect(f?.decision).toBe('deny');
  });

  it('a reading for another task, and a second command on the line, are refused as before', () => {
    const other = `${MERGE} --owner-said 'Ja' --reading ${bashQuoted("T-2: yes to this call because 'Ja'")}`;
    expect(run(other, 'Ja')?.decision).toBe('deny');
    const good = `${MERGE} --owner-said 'Ja' --reading ${bashQuoted("T-1: yes to this call because 'Ja'")}`;
    expect(passed(run(`${good}; ${R} merge T-2 --allow-guard`, 'Ja'))).toBe(false);
  });
});
