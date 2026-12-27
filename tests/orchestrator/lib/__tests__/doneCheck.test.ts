// =============================================================
// doneCheck.test.ts: the done command (task field done_when) and the fix-round cap (max_fix_rounds, maxFixRounds).
//
// Locks: (1) add and edit validate done_when and max_fix_rounds (through queueLogic.validate); (2) the command runs
// through the shell in the given folder, exit 0 is green and anything else red, only the tail of the output is kept, and
// a command over the budget is ended with everything it started (lib/treeRun.js);
// (3) the cap counts fix rounds only, and beyond it each round needs the owner's resolved question; (4) the mission and
// the fix brief carry the command; (5) auto-accept never takes a proposal with a done command. The pure parts of
// lib/doneCheck.js; receive, merge and resume against a temporary queue are in __tests__/queueDoneCheck.test.ts.
// The commands are tiny `node -e` scripts, so the tests run the same on Windows (cmd.exe) and POSIX shells.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

type Task = Record<string, unknown> & { id: string };
type Run = { ok: boolean; exit: number | null; timedOut: boolean; durationSec: number; tail: string[] };
type Cap = { used: number; max: number; reached: boolean; questionId: string; allowed: boolean; byOwner: boolean };
/* eslint-disable @typescript-eslint/no-require-imports */
const PI = require('../../../../plugin/scripts/orchestrator/lib/pidIdentity.js') as { holderAlive: (h: { pid: number; started: number }) => boolean };
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as {
  DONE_WHEN_MAX: number;
  doneWhenErrors: (o: object) => string[];
  doneCheckSetup: (cfg?: object) => { timeoutSec: number; tailLines: number };
  tailOf: (t: string, n?: number) => string[];
  runDoneWhen: (x: { command?: string; argv?: string[]; input?: string; env?: object; cwd: string; timeoutSec?: number; tailLines?: number }) => Run & { stdout?: string };
  doneCheckReport: (x: object) => string;
  maxFixRoundsFor: (o: object, cfg?: object) => number;
  fixRoundsUsed: (o: object) => number;
  capQuestionId: (id: string, used: number) => string;
  fixCap: (o: object, queue: object, cfg?: object) => Cap;
  capQuestion: (o: object, cap: Cap, x?: object) => Record<string, { type: string; text: string }>;
  STUCK_CHOICES: readonly string[];
  doneWhenBlock: (o: object) => string | null;
  gapCriteriaBlock: (o: object, queue?: object | null) => string | null;
  worktreeFor: (porcelain: string, branch: string) => string | null;
};
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
  validate: (o: object, existing?: object[], register?: object) => string[];
  trackBlock: (o: object, queue: object, x: { text: string }) => string;
  resumeBlock: (x: object) => string;
  setQuestion: (q: object, input: object) => { set: string[]; error: string[] };
};
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js') as {
  autoAcceptDecision: (task: Task, rules: object, ctx?: object) => { accept: boolean; reason: string };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const folders: string[] = [];
afterAll(() => {
  for (const f of folders) fs.rmSync(f, { recursive: true, force: true });
});
const tmp = () => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-done-'));
  folders.push(f);
  return f;
};
const task = (extra: object = {}) => ({ id: 'A', title: 'Task A', domain: 'dom', class: 'K', mission: 'Do it.', ...extra });

describe('validation (add and edit run queueLogic.validate)', () => {
  it('accepts a one-line command, null and a missing field', () => {
    expect(L.validate(task({ done_when: 'npm test -- src/x.test.ts' }))).toEqual([]);
    expect(L.validate(task({ done_when: null }))).toEqual([]);
    expect(L.validate(task())).toEqual([]);
  });

  it('refuses an empty command, a non-text value, a multi-line command and one that is too long', () => {
    for (const bad of ['', '   ', 42, ['npm', 'test'], { cmd: 'x' }])
      expect(L.validate(task({ done_when: bad })).join()).toMatch(/done_when must be a non-empty shell command/);
    expect(L.validate(task({ done_when: 'npm test\nrm -rf x' })).join()).toMatch(/one line/);
    expect(L.validate(task({ done_when: 'x'.repeat(DC.DONE_WHEN_MAX + 1) })).join()).toMatch(/at most 500/);
    expect(L.validate(task({ done_when: 'x'.repeat(DC.DONE_WHEN_MAX) }))).toEqual([]);
  });

  it('max_fix_rounds: a whole number 0 to 20, or null', () => {
    for (const ok of [0, 1, 3, 20, null]) expect(L.validate(task({ max_fix_rounds: ok }))).toEqual([]);
    for (const bad of [-1, 21, 1.5, '3', true])
      expect(L.validate(task({ max_fix_rounds: bad })).join()).toMatch(/max_fix_rounds must be a whole number/);
  });
});

describe('runDoneWhen: the command in the worktree, green on exit 0', () => {
  it('exit 0 is green, and the command runs in cwd', () => {
    const cwd = tmp();
    fs.writeFileSync(path.join(cwd, 'marker.txt'), 'x');
    const r = DC.runDoneWhen({ command: `node -e "process.exit(require('fs').existsSync('marker.txt')?0:1)"`, cwd });
    expect(r).toMatchObject({ ok: true, exit: 0, timedOut: false });
    // The same command in a folder without the file is red: proof that cwd is used.
    expect(DC.runDoneWhen({ command: `node -e "process.exit(require('fs').existsSync('marker.txt')?0:1)"`, cwd: tmp() }))
      .toMatchObject({ ok: false, exit: 1 });
  });

  it('exit != 0 is red, with only the tail of the output (stdout, then stderr)', () => {
    const r = DC.runDoneWhen({
      command: `node -e "console.log('SECRET-EARLY');for(let i=0;i<60;i++)console.log('line '+i);console.error('boom');process.exit(3)"`,
      cwd: tmp(),
      tailLines: 5,
    });
    expect(r.ok).toBe(false);
    expect(r.exit).toBe(3);
    expect(r.tail).toEqual(['line 56', 'line 57', 'line 58', 'line 59', 'boom']);
    expect(r.tail.join('\n')).not.toContain('SECRET-EARLY');
  });

  it('a command over the time budget is red, and says so', () => {
    const r = DC.runDoneWhen({ command: `node -e "setTimeout(()=>{},2000)"`, cwd: tmp(), timeoutSec: 1 });
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    // SU-1 item 6: plain words and the command that raises it, not a code path.
    expect(r.tail.at(-1)).toBe('(stopped at the time limit (timeout) of 1 s; raise it with: ravenseat settings set doneCheck.timeoutSec <seconds>)');
  });

  it('a command over the time budget is ended with everything it started: no process of it lives on', async () => {
    // The shell starts node as its own child (`&&` keeps a POSIX shell from replacing itself with node), and that node
    // would hang for ever. The fixture still ends itself after a cap, so a failing run of this test leaks nothing for long.
    const dir = tmp();
    const pidFile = path.join(dir, 'pid');
    const script = path.join(dir, 'hang.cjs');
    fs.writeFileSync(
      script,
      // The pid with its start time, so the check below judges this process, never a later one that got its pid.
      `require('fs').writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, started: Date.now() - Math.round(process.uptime() * 1000) }));\n` +
        'setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(0), 60000);\n',
    );
    const r = DC.runDoneWhen({ command: `node "${script}" && node -e "0"`, cwd: dir, timeoutSec: 3 });
    expect(r.timedOut).toBe(true);
    expect(fs.existsSync(pidFile), 'the hanging node had started').toBe(true);
    const holder = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { pid: number; started: number };
    // TEST-HYGIENE-BUGS-1 (audit 18.12 1.4): lib/pidIdentity.js judges the pid (EPERM is alive, a reused pid is not this
    // process), and the clean-up kill goes only to that process and never throws past the real assertion.
    const alive = () => PI.holderAlive(holder);
    // A moment for the kill to land, then the started node must be gone.
    const until = Date.now() + 5000;
    while (alive() && Date.now() < until) await new Promise((res) => setTimeout(res, 100));
    const leaked = alive();
    if (leaked) {
      try {
        process.kill(holder.pid, 'SIGKILL'); // clean up after a red run
      } catch {
        // error-ignored: it ended between the check and the kill
      }
    }
    expect(leaked, 'the node the command started outlived the time budget').toBe(false);
  }, 30_000);

  it('a hook (argv form) past its time limit is ended with the child it started, and the timeout is reported', async () => {
    const dir = tmp();
    const pidFile = path.join(dir, 'pids');
    const note = `require('fs').appendFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, started: Date.now() - Math.round(process.uptime() * 1000) }) + '\\n');\n`;
    // Both end themselves after a cap, so a failing run of this test leaks nothing for long.
    const hang = 'setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(0), 60000);\n';
    fs.writeFileSync(path.join(dir, 'child.cjs'), note + hang);
    // Through a shell: on Windows a node ends with the node that started it, but not when a cmd.exe stands between them.
    fs.writeFileSync(
      path.join(dir, 'hook.cjs'),
      `${note}require('child_process').spawn('node child.cjs && node -e "0"', { shell: true, stdio: 'ignore', windowsHide: true });\n${hang}`,
    );
    const r = DC.runDoneWhen({ argv: [process.execPath, 'hook.cjs'], input: '{}\n', cwd: dir, timeoutSec: 4 });
    const holders = fs.readFileSync(pidFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; started: number });
    const until = Date.now() + 5000;
    while (holders.some((h) => PI.holderAlive(h)) && Date.now() < until) await new Promise((res) => setTimeout(res, 100));
    const leaked = holders.filter((h) => PI.holderAlive(h));
    for (const h of leaked) {
      try {
        process.kill(h.pid, 'SIGKILL'); // clean up after a red run
      } catch {
        // error-ignored: it ended between the check and the kill
      }
    }
    expect(holders, 'the hook and its child had started').toHaveLength(2);
    expect(leaked, 'a process of the hook outlived its time limit').toEqual([]);
    expect(r).toMatchObject({ ok: false, exit: null, timedOut: true });
    expect(r.tail.at(-1)).toBe('(stopped at the time limit (timeout) of 4 s)');
  }, 60_000);

  it('a hook (argv form) gets its input on stdin and its arguments as they are, and gives its own exit code and output', () => {
    const dir = tmp();
    fs.writeFileSync(
      path.join(dir, 'hook.cjs'),
      "const text = require('fs').readFileSync(0, 'utf8');\nconsole.log(JSON.stringify({ text, args: process.argv.slice(2), own: process.env.OWN }));\nconsole.error('warned');\nprocess.exit(3);\n",
    );
    const args = ['a b', '"q"', '%PATH%', '&', ''];
    const r = DC.runDoneWhen({ argv: [process.execPath, 'hook.cjs', ...args], input: 'line æ\n', env: { ...process.env, OWN: 'x' }, cwd: dir, timeoutSec: 20 });
    expect(r).toMatchObject({ ok: false, exit: 3, timedOut: false, tail: ['warned'] });
    expect(JSON.parse(r.stdout ?? '')).toEqual({ text: 'line æ\n', args, own: 'x' });
    const missing = DC.runDoneWhen({ argv: ['no-such-program-here'], cwd: dir, timeoutSec: 20 });
    expect(missing).toMatchObject({ ok: false, timedOut: false });
    expect(missing.tail.join('\n')).toContain('no-such-program-here ENOENT');
  }, 30_000);

  it('tailOf: the last lines, CRLF folded, trailing blank lines dropped, long lines cut', () => {
    expect(DC.tailOf('a\r\nb\r\nc\r\n\r\n', 2)).toEqual(['b', 'c']);
    expect(DC.tailOf('', 5)).toEqual([]);
    expect(DC.tailOf('x'.repeat(1000), 5)[0].length).toBeLessThan(410);
  });

  it('the setup: config().doneCheck with the default 600 s; the tail is fixed at 40 lines (tailLines retired)', () => {
    expect(DC.doneCheckSetup({})).toEqual({ timeoutSec: 600, tailLines: 40 });
    expect(DC.doneCheckSetup({ doneCheck: { timeoutSec: 30, tailLines: 5 } })).toEqual({ timeoutSec: 30, tailLines: 40 });
  });

  it('the report file has the command, the verdict and the tail between fences', () => {
    const text = DC.doneCheckReport({
      id: 'A',
      command: 'npm test',
      cwd: '/w',
      step: 'receive',
      run: { ok: false, exit: 2, timedOut: false, durationSec: 1.2, tail: ['one', 'two'] },
    });
    expect(text).toContain('# Done command for A: RED (exit 2)');
    expect(text.split('~~~~')[1].trim()).toBe('one\ntwo');
  });
});

describe('a hook past its time limit on Windows: whose process is whose, with fixed process lists', () => {
  type P = { pid: number; ppid: number; started: number };
  const TR = require('../../../../plugin/scripts/orchestrator/lib/treeRun.js') as {
    follow: (known: object[], list: P[], at: number) => { pid: number; gone?: number }[];
    endProgramFirst: (guardPid: number, done: (clean: boolean, left: number[]) => void, o: object) => boolean;
  };
  const p = (pid: number, ppid: number, started: number): P => ({ pid, ppid, started });
  const [guard, hook, child] = [p(10, 1, 1000), p(20, 10, 1100), p(30, 20, 1200)];

  /** Runs the end of a hook over the lists, one per read (null: unreadable; the last one repeats): what it ended. */
  async function run(lists: (P[] | null | (() => P[]))[], living: number[] | ((pid: number) => boolean), cleanupMs = 0) {
    const killed: number[] = [];
    let reads = 0;
    let left: number[] = [];
    const clean = await new Promise<boolean | 'refused'>((resolve) => {
      const started = TR.endProgramFirst(10, (ok, pids) => {
        left = pids;
        resolve(ok);
      }, {
        read: () => {
          const list = lists[Math.min(reads++, lists.length - 1)];
          return typeof list === 'function' ? list() : list;
        },
        kill: (pid: number) => killed.push(pid),
        isAlive: (pid: number) => (typeof living === 'function' ? living(pid) : living.includes(pid)),
        cleanupMs,
        everyMs: 1,
      });
      if (!started) resolve('refused');
    });
    return { killed, clean, reads, left };
  }

  it('a child the hook started while the first list was read is ended, also when no process known before lives', async () => {
    const late = p(40, 20, 1900);
    expect(await run([[guard, hook], [late], [late], []], [40])).toEqual({ killed: [20, 40], clean: true, reads: 4, left: [] });
    // Started by the late one right before that was ended: the list after the kill shows it.
    const later = p(50, 40, 1950);
    expect(await run([[guard, hook], [late], [late], [later], []], [40, 50])).toMatchObject({ killed: [20, 40, 50], clean: true });
  });

  it('what the hook started gets its moment to clean up, and is not ended when it ends by itself', async () => {
    expect(await run([[guard, hook, child], [child], []], [], 60_000)).toEqual({ killed: [20], clean: true, reads: 3, left: [] });
  });

  it('an older process whose dead parent had the number of the guard or the hook is never ended', async () => {
    const old = [p(60, 10, 500), p(61, 20, 600), p(62, 61, 1500)];
    expect(await run([[guard, hook, child, ...old], [child, ...old], [child, ...old], old], [30])).toEqual({ killed: [20, 30], clean: true, reads: 4, left: [] });
  });

  it('a number that went to another process: neither that process nor its children are ended', async () => {
    const other = [p(30, 1, 5000), p(70, 30, 5100)];
    const orphan = p(31, 30, 1300); // of the child that had the number before
    expect(await run([[guard, hook, child], [orphan, ...other], [orphan, ...other], other], [30, 31, 70])).toMatchObject({ killed: [20, 31], clean: true });
    // The other process came and went between two lists: its child started after ours was seen gone.
    const known = TR.follow([guard, hook, child], [], 2000);
    expect(known.map((k) => k.gone)).toEqual([2000, 2000, 2000]);
    expect(TR.follow(known, [p(71, 30, 2500), p(72, 30, 1999)], 3000).map((k) => k.pid)).toEqual([10, 20, 30, 72]);
  });

  it('a child that ends early in the cleanup is marked gone at once, so a later process with its number has no children of ours', async () => {
    const sibling = p(31, 20, 1300);
    let polls = 0;
    let after = 0; // a moment after the poll that found 30 dead
    const isAlive = (pid: number) => {
      if (pid === 71) return true;
      if (pid !== 31) return false;
      polls += 1;
      if (polls === 2) {
        const t = Date.now();
        while (Date.now() <= t); // the next millisecond, so the order of the two times is sure
        after = Date.now();
      }
      return polls < 3;
    };
    // 30 went to another process, which started 71 and ended too, all while 31 still cleaned up.
    const r = await run([[guard, hook, child, sibling], [child, sibling], () => [p(71, 30, after)]], isAlive, 2000);
    expect(after).toBeGreaterThan(0);
    expect(r).toEqual({ killed: [20], clean: true, reads: 3, left: [] });
  });

  it('a list that cannot be read ends nothing: not the first, and not a later one', async () => {
    expect(await run([null], [])).toEqual({ killed: [], clean: 'refused', reads: 1, left: [] });
    expect(await run([[p(20, 10, 1100)]], [])).toMatchObject({ killed: [], clean: 'refused' }); // the guard is not in it
    const r = await run([[guard, hook, child], null], [30]);
    expect(r).toMatchObject({ killed: [20], clean: false, left: [30] }); // named, not ended
    // One that can be read again after that is used.
    expect(await run([[guard, hook, child], null, null, [child], []], [30])).toMatchObject({ killed: [20, 30], clean: true });
  });
});

describe('the fix-round cap', () => {
  const fix = (n: number) => Array.from({ length: n }, (_, i) => ({ round: i + 1, reason: 'fix' }));

  it('counts fix rounds only; the task field wins over the config, which wins over 3', () => {
    expect(DC.fixRoundsUsed({ resumed: [...fix(2), { round: 3, reason: 'context' }] })).toBe(2);
    expect(DC.fixRoundsUsed({})).toBe(0);
    expect(DC.maxFixRoundsFor({}, {})).toBe(3);
    expect(DC.maxFixRoundsFor({}, { maxFixRounds: 5 })).toBe(5);
    expect(DC.maxFixRoundsFor({ max_fix_rounds: 0 }, { maxFixRounds: 5 })).toBe(0);
  });

  it('maxFixRounds none (null) is no cap, the owner question never comes; the task field still wins (off switch)', () => {
    expect(DC.maxFixRoundsFor({}, { maxFixRounds: null })).toBe(Infinity);
    expect(DC.fixCap({ id: 'A', resumed: fix(12) }, { resolved: [] }, { maxFixRounds: null })).toMatchObject({
      reached: false,
      allowed: true,
    });
    expect(DC.maxFixRoundsFor({ max_fix_rounds: 2 }, { maxFixRounds: null })).toBe(2);
    // The default is still the cap of 3.
    expect(DC.fixCap({ id: 'A', resumed: fix(3) }, { resolved: [] }, {})).toMatchObject({ reached: true, allowed: false });
  });

  it('below the cap a round is allowed; at the cap only with the resolved question for that round', () => {
    expect(DC.fixCap({ id: 'A', resumed: fix(2) }, {}, {})).toMatchObject({ used: 2, max: 3, reached: false, allowed: true });
    const at = DC.fixCap({ id: 'A', resumed: fix(3) }, { resolved: [] }, {});
    expect(at).toMatchObject({ reached: true, allowed: false, questionId: 'A.fixcap3' });
    expect(DC.fixCap({ id: 'A', resumed: fix(3) }, { resolved: ['A.fixcap3'] }, {})).toMatchObject({
      allowed: true,
      byOwner: true,
    });
    // The answer for round 3 does not open round 4: the owner is asked again.
    expect(DC.fixCap({ id: 'A', resumed: fix(4) }, { resolved: ['A.fixcap3'] }, {})).toMatchObject({
      allowed: false,
      questionId: 'A.fixcap4',
    });
  });

  it('the question id keeps the 40-character rule and registers with setQuestion', () => {
    const long = `X${'y'.repeat(40)}`;
    expect(DC.capQuestionId(long, 12).length).toBeLessThanOrEqual(40);
    const cap = DC.fixCap({ id: 'A', resumed: fix(3) }, {}, {});
    const queue: Record<string, unknown> = {};
    expect(L.setQuestion(queue, DC.capQuestion({ id: 'A', title: 'Task A' }, cap, { lastFailure: 'exit 1' }))).toEqual({
      set: ['A.fixcap3'],
      error: [],
    });
    expect((queue.question as Record<string, { text: string }>)['A.fixcap3'].text).toMatch(/3 fix round\(s\).*exit 1/);
  });
});

// GRANT-AUTO-3 (owner 22.12, point 6): one owner yes covers the fix round it is for.
describe('an owner file grant or design answer allows one more fix round', () => {
  const at = (h: number) => `2026-12-22T${String(h).padStart(2, '0')}:00:00.000Z`;
  const fixes = (...hours: number[]) => hours.map((h, i) => ({ round: i + 1, reason: 'fix', time: at(h) }));
  const finding = { key: 'reviewer-security#4:H1', status: 'open', mark: 'fix-round', severity: 'H', class: 'correctness', text: 'x' };
  const design = { ...finding, key: 'reviewer#4:H2', class: 'architecture' };
  const base = (over: object = {}) => ({ id: 'A', status: 'review', review_at: at(5), resumed: fixes(1, 2, 3), review_items: [finding], ...over });
  const grant = (h: number, by = 'owner') => `${at(h)} files added during the track: lib/approval/x.js (by ${by})`;
  const plain = (o: object, q: object = { resolved: [] }, cfg: object = {}) => DC.fixCap(o, q, cfg);
  const routed = (o: object, q: object = { resolved: [] }, cfg: object = {}) =>
    (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Cap)(o, q, cfg, { route: true });
  // The routed cap goes on by itself for a code cause (errorRoute.mode auto), so the owner's yes is read with mode ask.
  const both = (o: object, q?: object, cfg?: object) => [plain(o, q, cfg), routed(o, q, { errorRoute: { mode: 'ask' }, ...cfg })].map((c) => c.allowed);

  it('a grant after the delivery allows exactly one round, without the cap question; the next one asks again', () => {
    for (const by of ['owner', 'owner (answer to Q-A-FILES)']) {
      const o = base({ remarks: [grant(6, by)] });
      expect(both(o)).toEqual([true, true]);
      expect(plain(o)).toMatchObject({ used: 3, byOwner: true, questionId: 'the file grant (edit --add-files --by owner)' });
      // The round ran and the finding is still open after its delivery: the same grant is spent.
      expect(both({ ...o, resumed: fixes(1, 2, 3, 7), review_at: at(8) })).toEqual([false, false]);
      expect(both({ ...o, resumed: fixes(1, 2, 3, 7) })).toEqual([false, false]);
    }
  });

  it('no extra round: no open finding, a grant of the track or the rules, an old grant, a task at work, no known time', () => {
    const yes = { remarks: [grant(6)] };
    expect(both(base(yes))).toEqual([true, true]);
    expect(both(base({ ...yes, review_items: [] }))).toEqual([false, false]);
    expect(plain(base({ ...yes, review_items: [{ ...finding, status: 'closed' }] })).allowed).toBe(false);
    expect(plain(base({ ...yes, review_items: [{ ...finding, mark: 'defer' }] })).allowed).toBe(false);
    for (const by of ['track', 'auto-grant', 'owner bot']) expect(both(base({ remarks: [grant(6, by)] })), by).toEqual([false, false]);
    expect(both(base({ remarks: [grant(4)] }))).toEqual([false, false]);
    expect(both(base({ ...yes, status: 'running' }))).toEqual([false, false]);
    expect(both(base({ ...yes, review_at: undefined }))).toEqual([false, false]);
    expect(both(base({ ...yes, resumed: [...fixes(1, 2), { round: 3, reason: 'fix' }] }))).toEqual([false, false]);
  });

  it('text that only quotes a file grant is no yes from the owner, whichever command put it in the remarks', () => {
    const { signedText } = require('../../../../plugin/scripts/orchestrator/lib/pluginActions.js');
    const quoted = 'files added during the track: lib/approval/x.js (by owner)';
    for (const text of [
      signedText('hook:bot', quoted), // set --remark
      `bonus to the mission: ${signedText('hook:bot', quoted)}`,
      `waits on a parked task on purpose (--reason): ${signedText('hook:bot', `ok ${quoted}`)}`,
    ])
      expect(both(base({ remarks: [`${at(6)} ${text}`] })), text).toEqual([false, false]);
  });

  it('the hard ceiling and an answer of "Take it over" or "Cancel the task" still stop it', () => {
    const o = base({ remarks: [grant(6)] });
    expect(both(o, { resolved: [] }, { errorRoute: { mode: 'ask', hardCap: 3 } })).toEqual([false, false]);
    for (const answer of ['Take it over', 'Cancel the task']) {
      const q = { resolved: ['A.fixcap3'], resolutions: { 'A.fixcap3': { time: at(4), answer, by: 'owner' } } };
      expect(both(o, q), answer).toEqual([false, false]);
      expect(plain(o, q).questionId).toBe('A.fixcap3');
    }
  });

  it.each([
    ['an architecture finding', { class: 'architecture' }],
    ['a security-design finding', { class: 'security-design' }],
    ['a finding tagged [architecture]', { text: '[architecture] move the lock' }],
  ])('a file grant is no answer to %s, at the cap and below it; only an answer that names the finding is', (_label, over) => {
    const open = { ...design, ...over };
    const o = base({ remarks: [grant(6)], review_items: [finding, open], waiting_on: ['A-D'] });
    const below = { ...o, resumed: fixes(1) };
    for (const x of [o, below]) expect(routed(x)).toMatchObject({ allowed: false, byOwner: false, route: 'owner' });
    expect(plain(o).allowed).toBe(false);
    const answer = (text: string) => ({
      question: { 'A-D': { text, category: 'architecture' } },
      resolved: ['A-D'],
      resolutions: { 'A-D': { time: at(6), answer: 'Keep one lock', by: 'owner' } },
    });
    for (const x of [o, below]) {
      expect(routed(x, answer('How to fix reviewer#4:H2?'))).toMatchObject({ allowed: true, byOwner: true, questionId: 'A-D' });
      // An answer about the code finding says nothing about the design one.
      expect(routed(x, answer('How to fix security#4:H1?')).allowed).toBe(false);
    }
    // Every such finding needs its answer.
    const two = { ...o, review_items: [open, { ...open, key: 'reviewer#4:H3' }] };
    expect(routed(two, answer('How to fix reviewer#4:H2?')).allowed).toBe(false);
    expect(routed(two, answer('How to fix reviewer#4:H2 and reviewer#4:H3?')).allowed).toBe(true);
  });

  it('a finding of an unknown kind needs no answer when routed; in mode ask and without routing a file grant is still no answer to it', () => {
    const odd = { ...design, class: 'mystery' };
    const o = base({ remarks: [grant(6)], review_items: [finding, odd], waiting_on: ['A-D'] });
    expect(routed(o)).toMatchObject({ allowed: true, byOwner: false, route: 'fix-round' });
    expect(both(o)).toEqual([false, false]);
    const answer = (key: string) => ({
      question: { 'A-D': { text: `How to fix ${key}?`, category: 'architecture' } },
      resolved: ['A-D'],
      resolutions: { 'A-D': { time: at(6), answer: 'Keep one lock', by: 'owner' } },
    });
    expect(both(o, answer('reviewer#4:H2'))).toEqual([true, true]);
    expect(both(o, answer('security#4:H1'))).toEqual([false, false]);
    // Beside an architecture finding, only that one needs the answer.
    const mixed = { ...o, review_items: [odd, { ...design, key: 'reviewer#4:H3' }] };
    expect(routed(mixed).allowed).toBe(false);
    expect(routed(mixed, answer('reviewer#4:H3')).allowed).toBe(true);
  });

  // FIXCAP-MECH-1: the second place that reads the causes (ownerYesForRound) follows the same rule.
  it('a mechanical design finding needs no answer of its own: a file grant is enough, and it lifts no question about another', () => {
    const mech = { ...design, key: 'reviewer#4:M1', severity: 'M', mark: 'mechanical' };
    const o = base({ remarks: [grant(6)], review_items: [finding, mech], waiting_on: ['A-D'] });
    expect(both(o)).toEqual([true, true]);
    for (const more of [{ severity: 'H' }, { mark: null }, { severity: undefined }, { text: '[architecture] x' }])
      expect(both({ ...o, review_items: [finding, { ...mech, ...more }] }), JSON.stringify(more)).toEqual([false, false]);
    const answer = (key: string) => ({
      question: { 'A-D': { text: `How to fix ${key}?`, category: 'architecture' } },
      resolved: ['A-D'],
      resolutions: { 'A-D': { time: at(6), answer: 'Keep one lock', by: 'owner' } },
    });
    const two = { ...o, review_items: [mech, design] };
    expect(routed(two)).toMatchObject({ allowed: false, route: 'owner' });
    expect(routed(two, answer('reviewer#4:M1')).allowed).toBe(false);
    expect(routed(two, answer('reviewer#4:H2'))).toMatchObject({ allowed: true, questionId: 'A-D' });
  });

  it('a cause for the owner that is no open finding is not covered by a file grant', () => {
    const o = base({ remarks: [grant(6)] });
    const withCauses = (causes: unknown[]) =>
      (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Cap)(o, { resolved: [] }, { errorRoute: { mode: 'ask' } }, { causes }).allowed;
    expect(withCauses([{ source: 'ci' }, { source: 'gate' }])).toBe(true);
    expect(withCauses([{ source: 'ci' }, 'something else'])).toBe(false);
    expect(withCauses([{ source: 'finding', class: 'architecture', text: 'closed meanwhile' }])).toBe(false);
  });

  it('the answer to the design question of an open finding allows one round; another question, another by or a technical one does not', () => {
    const o = base({ waiting_on: ['A-LOCK'] });
    const q = (over: object = {}, res: object = {}) => ({
      question: { 'A-LOCK': { text: 'Which lock should fix security#4:H1?', category: 'architecture', ...over } },
      resolved: ['A-LOCK'],
      resolutions: { 'A-LOCK': { time: at(6), answer: 'One lock per file', by: 'owner', ...res } },
    });
    expect(both(o, q())).toEqual([true, true]);
    expect(plain(o, q())).toMatchObject({ byOwner: true, questionId: 'A-LOCK' });
    expect(both(base(), q({ track: 'A', text: 'Which lock?', context: 'Finding reviewer-security#4:H1.' }))).toEqual([true, true]);
    expect(both({ ...o, resumed: fixes(1, 2, 3, 7) }, q())).toEqual([false, false]);
    expect(both(base(), q())).toEqual([false, false]); // not this task's question
    expect(both(o, q({ text: 'Which name?' }))).toEqual([false, false]);
    expect(both(o, q({ text: 'About security#4:H12' }))).toEqual([false, false]);
    expect(both(o, q({ category: 'technical' }))).toEqual([false, false]);
    expect(both(o, q({}, { by: 'track' }))).toEqual([false, false]);
    expect(both(o, q({}, { time: at(4) }))).toEqual([false, false]);
    expect(both(o, q({}, { answer: 'Cancel the task' }))).toEqual([false, false]);
  });
});

// FIXCAP-ANSWERED-1 (FR-171): "another fix round?" stayed open in Waiting on you after its task was merged.
describe('the round questions of a closed task (FIXCAP-ANSWERED-1)', () => {
  type Res = { time: string; answer: string; by: string; logged: boolean };
  type Queue = { question: Record<string, object>; resolved?: string[]; resolutions?: Record<string, Res> };
  const RQ = DC as unknown as {
    closeRoundQuestions: (q: Queue, o: object, x?: { now?: string }) => string[];
    reopenRoundQuestions: (q: Queue, o: object) => string[];
    answerAllowsRound: (q: Queue, id: string) => boolean;
  };
  const NOW = '2026-12-22T08:00:00.000Z';
  const open = (): Queue => ({
    question: {
      'A.fixcap1': { text: 'another round?' },
      'A.plateau2': { text: 'stuck?' },
      'A.design': { text: 'which layout?' },
      A: { text: 'which name?' },
      'A-2.fixcap1': { text: 'another task' },
    },
  });

  it('task done with an open fixcap and plateau: closed and logged as system, never as the owner', () => {
    const q = open();
    expect(RQ.closeRoundQuestions(q, { id: 'A', status: 'done' }, { now: NOW })).toEqual(['A.fixcap1', 'A.plateau2']);
    expect(q.resolved).toEqual(['A.fixcap1', 'A.plateau2']);
    expect(q.resolutions?.['A.fixcap1']).toEqual({ time: NOW, answer: 'task done, no round needed', by: 'system', logged: true });
  });

  it('task cancelled: also closed', () => {
    const q = open();
    RQ.closeRoundQuestions(q, { id: 'A', status: 'cancelled' }, { now: NOW });
    expect(q.resolutions?.['A.fixcap1']?.answer).toBe('task cancelled, no round needed');
  });

  it('an unrelated open question on the same task, another task, and a task still open: stay open', () => {
    const q = open();
    RQ.closeRoundQuestions(q, { id: 'A', status: 'done' }, { now: NOW });
    for (const id of ['A.design', 'A', 'A-2.fixcap1']) expect(q.resolved).not.toContain(id);
    const running = open();
    expect(RQ.closeRoundQuestions(running, { id: 'A', status: 'running' }, { now: NOW })).toEqual([]);
    expect(running).toEqual(open());
  });

  it("the owner's own answer is kept, and a cut id closes only for the task its source names", () => {
    const answered = { ...open(), resolved: ['A.fixcap1'], resolutions: { 'A.fixcap1': { time: 't', answer: 'Another fix round', by: 'owner', logged: false } } };
    RQ.closeRoundQuestions(answered, { id: 'A', status: 'done' }, { now: NOW });
    expect(answered.resolutions['A.fixcap1'].by).toBe('owner');
    const long = `X${'y'.repeat(40)}`;
    const cut = DC.capQuestionId(long, 3);
    const q = { question: { [cut]: { text: 'x', source: `fix-round cap (${long})` } } };
    expect(RQ.closeRoundQuestions(q, { id: `${long}z`, status: 'done' }, { now: NOW })).toEqual([]);
    expect(RQ.closeRoundQuestions(q, { id: long, status: 'done' }, { now: NOW })).toEqual([cut]);
  });

  it('a system close is no yes to a round, and a task set back to work gets its question back', () => {
    const q = open();
    RQ.closeRoundQuestions(q, { id: 'A', status: 'done' }, { now: NOW });
    expect(RQ.answerAllowsRound(q, 'A.fixcap1')).toBe(false);
    expect(RQ.reopenRoundQuestions(q, { id: 'A', status: 'done' })).toEqual([]);
    expect(RQ.reopenRoundQuestions(q, { id: 'A', status: 'waiting' })).toEqual(['A.fixcap1', 'A.plateau2']);
    expect(q.resolved).toEqual([]);
    expect(q.resolutions).toEqual({});
  });

  it('withdrawRoundQuestions: a round allowed by a file grant takes the open round question out of Waiting on you', () => {
    const W = DC as unknown as { withdrawRoundQuestions: (q: Queue, o: object) => string[] };
    const q = { ...open(), resolved: ['A.plateau2'], resolutions: { 'A.plateau2': { time: 't', answer: 'Another fix round', by: 'owner', logged: false } } };
    const blocks = [
      { type: 'owner-question', registered: ['A.fixcap0'], from: 't0', to: 't1' },
      { type: 'owner-question', registered: ['A.fixcap1'], from: 't2' },
    ];
    const o = { id: 'A', status: 'review', waiting_on: ['A.fixcap1', 'A.design'], merge_waiting_on: ['A.plateau2'], blocks };
    expect(W.withdrawRoundQuestions(q, o)).toEqual(['A.fixcap1']);
    // Gone, not answered: no answer is made up, and the owner's own answer and every other question stay.
    expect(Object.keys(q.question)).toEqual(['A.plateau2', 'A.design', 'A', 'A-2.fixcap1']);
    expect(q.resolved).toEqual(['A.plateau2']);
    expect(o).toMatchObject({ waiting_on: ['A.design'], merge_waiting_on: ['A.plateau2'] });
    expect(blocks[0]).toMatchObject({ registered: ['A.fixcap0'], to: 't1' });
    expect(blocks[1]).toMatchObject({ registered: [], to: expect.any(String) });
    expect(W.withdrawRoundQuestions(q, o)).toEqual([]);
  });

  it('withdrawRoundQuestions: a block that also waits for another question stays open', () => {
    const W = DC as unknown as { withdrawRoundQuestions: (q: Queue, o: object) => string[] };
    const block: Record<string, unknown> = { type: 'owner-question', registered: ['A.fixcap1', 'A.design'], from: 't' };
    W.withdrawRoundQuestions(open(), { id: 'A', status: 'review', blocks: [block] });
    expect(block).toEqual({ type: 'owner-question', registered: ['A.design'], from: 't' });
  });

  it('closedRoundLine names the closed ids and SYSTEM_BY; nothing closed gives no line', () => {
    const L = DC as unknown as { SYSTEM_BY: string; closedRoundLine: (ids: string[] | null, status: string) => string | null };
    expect(L.closedRoundLine(['A.fixcap1', 'A.plateau2'], 'done')).toBe(`Closed A.fixcap1, A.plateau2 (${L.SYSTEM_BY}: task done, no round needed).`);
    expect(L.closedRoundLine([], 'done')).toBeNull();
    expect(L.closedRoundLine(null, 'cancelled')).toBeNull();
  });

  it('withdrawnRoundLine names the withdrawn ids; nothing withdrawn gives no line', () => {
    const L = DC as unknown as { withdrawnRoundLine: (ids: string[] | null) => string | null };
    expect(L.withdrawnRoundLine(['A.fixcap1', 'A.plateau2'])).toBe('Withdrew A.fixcap1, A.plateau2 (the owner allowed the round another way, no answer needed).');
    expect(L.withdrawnRoundLine([])).toBeNull();
    expect(L.withdrawnRoundLine(null)).toBeNull();
  });

  it('systemClosedRounds: after an undone cancel the round counts as not asked, an owner answer does not', () => {
    const RS = DC as unknown as { systemClosedRounds: (q: Queue, o: object) => string[] };
    const q = open();
    RQ.closeRoundQuestions(q, { id: 'A', status: 'cancelled' }, { now: NOW });
    expect(RS.systemClosedRounds(q, { id: 'A', status: 'cancelled' })).toEqual([]);
    expect(RS.systemClosedRounds(q, { id: 'A', status: 'review' })).toEqual(['A.fixcap1', 'A.plateau2']);
    if (q.resolutions) q.resolutions['A.fixcap1'].by = 'owner';
    expect(RS.systemClosedRounds(q, { id: 'A', status: 'review' })).toEqual(['A.plateau2']);
  });
});

describe('the fix-round cap routed by error category (ERR-ROUTE-1, lib/errorRoute.js)', () => {
  const fix = (n: number) => Array.from({ length: n }, (_, i) => ({ round: i + 1, reason: 'fix' }));
  const red = { done_check: { ok: false, exit: 1 } };
  const item = (cls: string, text = 'x') => ({ code: 'M1', status: 'open', mark: 'fix-round', class: cls, text });
  type Routed = Cap & { route: string; classes: string[]; auto: boolean; note: string | null };
  const cap = (o: object, queue: object = { resolved: [] }, cfg: object = {}) =>
    (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)({ id: 'A', ...o }, queue, cfg, { route: true });

  it('at the cap a red done command and code findings go on with one note line and no question', () => {
    const c = cap({ ...red, resumed: fix(3), review_items: [item('test-weakening')] });
    expect(c).toMatchObject({ reached: true, allowed: true, byOwner: false, auto: true, route: 'fix-round', classes: ['code'] });
    expect(c.note).toMatch(/past the cap/);
    // A red CI run passed by the caller is ci and goes on too.
    const ci = (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)({ id: 'A', resumed: fix(3) }, {}, {}, {
      causes: [{ source: 'ci' }],
    });
    expect(ci).toMatchObject({ allowed: true, auto: true, classes: ['ci'] });
  });

  it('a security-design or architecture cause asks (at the cap and below it), with a recommendation', () => {
    const at = cap({ ...red, resumed: fix(3), review_items: [item('access-control', 'widens what the guard allows [security-design]')] });
    expect(at).toMatchObject({ allowed: false, auto: false, route: 'owner', questionId: 'A.fixcap3' });
    const below = cap({ resumed: fix(1), review_items: [item('architecture')] });
    expect(below).toMatchObject({ reached: false, allowed: false, route: 'owner', questionId: 'A.fixcap1', classes: ['architecture'] });
    const queue: Record<string, unknown> = {};
    expect(L.setQuestion(queue, DC.capQuestion({ id: 'A', title: 'Task A', review_items: [item('architecture')] }, below as unknown as Cap)).set).toEqual(['A.fixcap1']);
    const q = (queue.question as Record<string, { text: string; recommendation: string }>)['A.fixcap1'];
    expect(q.text).toMatch(/needs your call \(architecture\)/);
    expect(q.recommendation).toBe(DC.STUCK_CHOICES[0]);
    // The owner's answer for exactly that round lets it go.
    expect(cap({ resumed: fix(1), review_items: [item('architecture')] }, { ...queue, resolved: ['A.fixcap1'] })).toMatchObject({ allowed: true, byOwner: true });
  });

  it('no known cause and an unknown one start the round by themselves, below and at the cap, up to the hard limit', () => {
    const withCauses = (n: number, causes: unknown[]) =>
      (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)({ id: 'A', resumed: fix(n) }, {}, {}, { causes });
    for (const causes of [[], [{ source: 'weather' }]]) {
      for (const n of [0, 2]) expect(withCauses(n, causes)).toMatchObject({ allowed: true, auto: false, route: 'fix-round' });
      for (const n of [3, 7]) {
        expect(withCauses(n, causes)).toMatchObject({ allowed: true, auto: true, byOwner: false, classes: ['unknown'] });
        expect(withCauses(n, causes).note).toMatch(/the causes are unknown/);
      }
      const hard = withCauses(8, causes);
      expect(hard).toMatchObject({ allowed: false, route: 'owner', reason: 'hard-cap', questionId: 'A.fixcap8' });
      const text = DC.capQuestion({ id: 'A', title: 'Task A' }, hard)['A.fixcap8'].text;
      expect(text).toMatch(/The causes are unknown, but the hard ceiling.*8/);
      expect(text).toMatch(/another fix round/);
    }
  });

  describe('a security-design cause asks the design question itself', () => {
    type Card = { text: string; choices: string[]; recommendation: string; category: string; context: string; source: string };
    const design = (over: object = {}) => ({ ...item('access-control', '[security-design] Lets the push guard accept a branch name with a space.'), key: 'reviewer-security#1:M1', ...over });
    const ask = (items: object[], n = 1, cfg: object = {}) => {
      const o = { id: 'A', title: 'Task A', resumed: fix(n), review_items: items };
      const queue: Record<string, unknown> = {};
      const strict = L.setQuestion as unknown as (q: object, i: object, now: string, x: object) => { error: string[] };
      const r = strict(queue, DC.capQuestion(o, cap(o, undefined, cfg)), '2026-12-22T08:00:00.000Z', { strict: true });
      expect(r.error).toEqual([]);
      return (queue.question as Record<string, Card>)[`A.fixcap${n}`];
    };

    it('names the finding in plain words and offers the design choices, not another round, below and at the cap and at the hard limit', () => {
      for (const n of [1, 3, 8]) {
        const q = ask([design()], n);
        expect(q.text).toContain('Finding reviewer-security#1:M1: Lets the push guard accept a branch name with a space.');
        expect(q.text).toMatch(/Should the guard/);
        expect(`${q.text} ${q.choices.join(' ')}`).not.toMatch(/another fix round|\[security-design\]/i);
        expect(q.choices).toEqual(['Keep the guard as it is today', 'Change the guard as the finding says', 'Take it over', 'Cancel the task']);
        expect(q.recommendation).toBe(q.choices[0]);
        expect(q.category).toBe('security');
        expect(q.source).toBe('fix-round cap (A)');
        expect(/hard limit/.test(q.context)).toBe(n === 8);
      }
    });

    it('one answer covers that round and the next one with the same finding; "Take it over" starts none', () => {
      const o = (n: number) => ({ resumed: fix(n), review_items: [design()] });
      const answered = (answer: string) => ({ question: { 'A.fixcap1': ask([design()]) }, resolved: ['A.fixcap1'], resolutions: { 'A.fixcap1': { time: 't', answer, by: 'owner' } } });
      for (const a of ['Keep the guard as it is today', 'Change the guard as the finding says'])
        expect(cap(o(1), answered(a))).toMatchObject({ allowed: true, byOwner: true });
      expect(cap(o(2), answered('Keep the guard as it is today')).allowed).toBe(true);
      for (const n of [1, 2]) expect(cap(o(n), answered('Take it over')).allowed).toBe(false);
    });

    describe('the question names the protected files the change needs (ASK-LESS-1)', () => {
      const QA = require('../../../../plugin/scripts/orchestrator/lib/questionActions.js');
      const GUARD = 'plugin/scripts/orchestrator/lib/pushGuard.js';
      const HOOK = 'plugin/scripts/orchestrator/hook-push-guard.mjs';
      const CHANGE = 'Change the guard as the finding says';
      type Q = { question: Record<string, Card & { actions?: Record<string, { task: string; addFiles: string[] }> }>; tasks: Record<string, unknown>[]; resolved?: string[]; resolutions?: object };
      type Reg = (q: object, o: object, c: object, x?: object) => { error: string[] };
      const register = (items: object[], { more = [], cfg = {}, n = 1, extra = {} }: { more?: object[]; cfg?: object; n?: number; extra?: object } = {}) => {
        const o = { id: 'A', title: 'Task A', status: 'review', owned_files: ['src/a.js'], resumed: fix(n), review_items: items, ...extra };
        const q = { question: {}, tasks: [o, ...more] } as unknown as Q;
        const c = cap(o, q, cfg);
        expect((DC as unknown as { registerCapQuestion: Reg }).registerCapQuestion(q, o, c).error).toEqual([]);
        return { q, o, c, card: q.question[`A.fixcap${n}`] };
      };
      const onGuard = design({ file: GUARD, line: 12, text: `[security-design] The guard (${HOOK}:40) allows a space. See lib/other.js and "${GUARD}".` });

      it('acceptance 4: names each file, and one answer adds exactly those files', () => {
        const { q, card } = register([onGuard]);
        expect(card.text).toContain(`"${CHANGE}" also gives A the protected files the finding names: ${GUARD}, ${HOOK}. No other choice adds a file.`);
        expect(card.text).toMatch(/Findings in this question: \S+ \([0-9a-f]{12}\)\.$/);
        expect(card.actions).toEqual({ [CHANGE]: { task: 'A', addFiles: [GUARD, HOOK] } });
        expect(QA.actionsError(card.actions, card.choices, { taskIds: ['A'] })).toEqual([]);
        expect(QA.applyAction(q, QA.actionFor(card, CHANGE), {}).add).toEqual([GUARD, HOOK]);
        expect(q.tasks[0].owned_files).toEqual(['src/a.js', GUARD, HOOK]);
      });

      it('it is no pending file grant, so resume --answer is not refused while it is open; a grant question is listed, and refuses once it is answered (reviewer#2:M1)', () => {
        const { q, card } = register([onGuard]);
        expect(QA.answerRefusal('A', QA.ungrantedFiles(q, 'A'))).toBeNull();
        q.question['A-FILES'] = { ...card, source: 'track' } as Card;
        expect(QA.answerRefusal('A', QA.ungrantedFiles(q, 'A'))).toBeNull();
        q.resolutions = { 'A-FILES': { answer: CHANGE } };
        expect(QA.answerRefusal('A', QA.ungrantedFiles(q, 'A'))).toContain('A-FILES (answered');
      });

      it('only the change-the-guard choice adds files, never the recommended one', () => {
        const { card } = register([onGuard]);
        expect(card.recommendation).toBe('Keep the guard as it is today');
        for (const c of card.choices.filter((x) => x !== CHANGE)) expect(QA.actionFor(card, c), c).toBeNull();
      });

      it('no protected file, a file the task owns, and files no answer can give are not named', () => {
        const none = [
          register([design({ file: 'src/b.js' })]),
          register([design({ file: GUARD })], { extra: { owned_files: [GUARD] } }),
          register([design({ file: GUARD })], { more: [{ id: 'B', status: 'running', owned_files: [GUARD] }] }),
          register([design({ file: GUARD })], { cfg: { hotspots: [GUARD] } }),
          register([design({ file: `../x/${GUARD}`, text: `[security-design] See plugin/ and https://example.test/${GUARD}?x=1 and plugin/lib/*.js.` })]),
          register([design({ file: ['config', '.env'].join('/'), text: '[security-design] Reads plugin/secrets.json.' })], { cfg: { protectedPaths: ['plugin/', 'config/'] } }),
          register([design({ class: 'architecture', file: GUARD, text: 'Moves the lock.' })]),
        ];
        for (const { card } of none) {
          expect(card.actions, card.text).toBeUndefined();
          expect(card.text).not.toMatch(/also gives/);
        }
      });

      it('an answer to a question without the names gives nothing: capQuestion alone, and a question from before', () => {
        const { o, c } = register([onGuard]);
        const card = DC.capQuestion(o, c)['A.fixcap1'] as unknown as Card;
        expect(card.text).not.toMatch(/also gives/);
        expect(QA.actionFor(card, CHANGE)).toBeNull();
      });

      it('a question that is still open keeps its files when it is registered again', () => {
        const { q, o, card } = register([onGuard]);
        const before = structuredClone(card);
        const again = { ...o, review_items: [onGuard, design({ key: 'reviewer#2:H1', file: 'plugin/hooks/hooks.json' })] };
        expect((DC as unknown as { registerCapQuestion: Reg }).registerCapQuestion(q, again, cap(again, q)).error).toEqual([]);
        expect(q.question['A.fixcap1']).toEqual(before);
      });

      describe('a finding outside the guard files (ANSWER-WIRE-FIT-1)', () => {
        const MAKE = 'Make the change the finding asks for';
        const LEAVE = 'Leave it as it is';
        const GUARD_CHOICES = ['Keep the guard as it is today', CHANGE, 'Take it over', 'Cancel the task'];
        const WORDS_FILE = 'plugin/scripts/orchestrator/lib/logic/external.js';
        const words = design({ key: 'reviewer-security#1:M2', file: WORDS_FILE, line: 319, text: '[security-design] push-check calls every commit "Your commit".' });
        const owns = (...files: string[]) => ({ extra: { owned_files: files } });

        it('offers the change first and as recommended, on an ordinary file and on an owned source file in the code folder', () => {
          for (const { card } of [register([design({ file: 'src/b.js' })]), register([words], owns(WORDS_FILE)), register([words], { ...owns(WORDS_FILE), n: 8 })]) {
            expect(card.choices).toEqual([MAKE, LEAVE, 'Take it over', 'Cancel the task']);
            expect(card.recommendation).toBe(MAKE);
            expect(card.actions).toBeUndefined();
            expect(`${card.text} ${card.context} ${(card as unknown as { if_yes: string; if_no: string }).if_yes}`).not.toMatch(/\bthe guard|a guard/i);
          }
        });

        it('keeps the guard choices on a guard file, owned or not, on a protected path of the project, and without a place', () => {
          for (const { card } of [
            register([design({ file: GUARD })]),
            register([design({ file: GUARD })], owns(GUARD)),
            register([design({ file: HOOK, line: 3 })], owns(HOOK)),
            register([design({ file: 'src/b.js', text: `[security-design] ${GUARD} lets it through.` })], owns(GUARD)),
            register([design({ file: 'policy/rules.js' })], { ...owns('policy/rules.js'), cfg: { protectedPaths: ['policy/'] } }),
            register([words]), // a protected file the task does not own: the change needs a grant
            register([design()]),
          ]) {
            expect(card.choices, card.text).toEqual(GUARD_CHOICES);
            expect(card.recommendation).toBe(GUARD_CHOICES[0]);
          }
        });

        it('keeps the guard choices on an owned file the gate class raises on: merge and gate code (reviewer-security#1:M1)', () => {
          const MERGE = 'plugin/scripts/orchestrator/cli/merge/evidence.mjs';
          const cfg = { gates: { raisePaths: ['plugin/scripts/orchestrator/cli/merge/'] } };
          for (const x of [design({ file: MERGE }), design({ file: 'src/b.js', text: `[security-design] ${MERGE}:40 takes it as green.` })]) {
            const { card } = register([x], { ...owns(MERGE), cfg });
            expect(card.choices, card.text).toEqual(GUARD_CHOICES);
            expect(card.recommendation).toBe(GUARD_CHOICES[0]);
          }
          // The same list leaves an owned source file outside it an ordinary one.
          expect(register([words], { ...owns(WORDS_FILE), cfg }).card.recommendation).toBe(MAKE);
        });

        it('a guard finding and another one get a question each, the guard first, and both ready answers last', () => {
          const items = [words, design({ file: GUARD })];
          const { q, o, card } = register(items, owns(GUARD, WORDS_FILE));
          expect(card.choices).toEqual(GUARD_CHOICES);
          expect(card.text).not.toContain('reviewer-security#1:M2');
          expect(card.text).toContain('1 more get their own question');
          const by = (answer: string) => ({ time: 't', answer, by: 'owner' });
          const after = { ...q, resolved: ['A.fixcap1'], resolutions: { 'A.fixcap1': by(GUARD_CHOICES[0]) } } as Q;
          const c = cap(o, after);
          expect(c).toMatchObject({ allowed: false, questionId: 'A.fixcap1.2' });
          expect((DC as unknown as { registerCapQuestion: Reg }).registerCapQuestion(after, o, c).error).toEqual([]);
          expect(after.question['A.fixcap1.2'].recommendation).toBe(MAKE);
          for (const answer of [MAKE, LEAVE, '1', 'yes']) {
            const both = { ...after, resolved: ['A.fixcap1', 'A.fixcap1.2'], resolutions: { ...after.resolutions, 'A.fixcap1.2': by(answer) } };
            expect(cap(o, both).allowed, answer).toBe(true);
            expect(cap({ ...o, resumed: fix(2) }, both).allowed, answer).toBe(true);
          }
        });
      });

      it('the fullest question still fits, and every file the action adds stands in its text', () => {
        const many = Array.from({ length: 9 }, (_, i) =>
          design({ key: `reviewer-security#12:M${i}`, class: 'security-design', file: `plugin/scripts/orchestrator/lib/${'x'.repeat(150)}${i}.js`, text: 'word '.repeat(200) }));
        const cfg = { protectedPaths: ['plugin/'] };
        const { card } = register([...many, ...many.map((x, i) => ({ ...x, class: 'architecture', key: `reviewer#12:H${i}` }))], { n: 8, cfg });
        const files = card.actions?.[CHANGE].addFiles ?? [];
        expect(card.text.length).toBeLessThanOrEqual(4000);
        for (const f of files) expect(card.text).toContain(f);
        expect(files.length).toBeLessThan(5);
        expect(register(many.slice(0, 3), { cfg }).card.actions?.[CHANGE].addFiles).toHaveLength(3);
      });
    });

    describe('the answer covers only the findings its question named (reviewer-security#1:M2)', () => {
      type Q = { question: Record<string, Card>; resolved: string[]; resolutions: Record<string, object> };
      const later = design({ key: 'reviewer#2:H1', text: '[security-design] Lets the guard allow a delete.' });
      const arch = design({ key: 'reviewer#2:H2', class: 'architecture', text: 'Moves the lock to another layer.' });
      const o = (items: object[], n = 1) => ({ id: 'A', title: 'Task A', resumed: fix(n), review_items: items });
      /** Registers what fixCap asks for, answered by the owner. */
      const answer = (q: Q, items: object[], text = 'Keep the guard as it is today', n = 1): Q => {
        const c = cap(o(items, n), q);
        expect(c.allowed).toBe(false);
        expect(L.setQuestion(q as unknown as Record<string, unknown>, DC.capQuestion(o(items, n), c)).error).toEqual([]);
        return { ...q, resolved: [...q.resolved, c.questionId], resolutions: { ...q.resolutions, [c.questionId]: { time: 't', answer: text, by: 'owner' } } };
      };
      const none = (): Q => ({ question: {}, resolved: [], resolutions: {} });

      it('a new design or architecture finding gets one question about the rest, under a new id; then the round starts', () => {
        for (const extra of [later, arch]) {
          const q1 = answer(none(), [design()]);
          expect(cap(o([design()]), q1)).toMatchObject({ allowed: true, questionId: 'A.fixcap1' });
          const c = cap(o([design(), extra]), q1);
          expect(c).toMatchObject({ allowed: false, byOwner: false, questionId: 'A.fixcap1.2' });
          const q2 = answer(q1, [design(), extra]);
          const text = q2.question['A.fixcap1.2'].text;
          expect(text).toContain((extra as { key: string }).key);
          expect(text).not.toContain('reviewer-security#1:M1');
          expect(cap(o([design(), extra]), q2)).toMatchObject({ allowed: true, byOwner: true, questionId: 'A.fixcap1, A.fixcap1.2' });
        }
        expect(answer(answer(none(), [design()]), [design(), arch]).question['A.fixcap1.2'].text).toMatch(/needs your call \(architecture\)/);
      });

      it('a finding that arrives while the question is open leaves it as it is, and is asked about after the answer (reviewer-security#2:M1)', () => {
        const register = (q: Q, items: object[], n = 1) => {
          const c = cap(o(items, n), q);
          expect(L.setQuestion(q as unknown as Record<string, unknown>, DC.capQuestion(o(items, n), c)).error).toEqual([]);
          return c.questionId;
        };
        // An open question about the hard limit names no finding, and it stays too.
        for (const [first, n, extra] of [[design(), 1, later], [design(), 1, arch], [arch, 1, later], [item('correctness'), 8, later]] as [object, number, object][]) {
          const q = none();
          const id = register(q, [first], n);
          const before = structuredClone(q.question);
          expect(register(q, [first], n)).toBe(id);
          expect(q.question).toEqual(before);
          expect(register(q, [first, extra], n)).toBe(id);
          expect(q.question).toEqual(before);
          const answered = { ...q, resolved: [id], resolutions: { [id]: { time: 't', answer: 'Go on', by: 'owner' } } };
          expect(register(answered, [first, extra], n)).toBe(`${id}.2`);
          expect(answered.question[`${id}.2`].text).toContain(`Finding ${(extra as { key: string }).key}: `);
          expect(answered.question[id]).toEqual(before[id]);
        }
      });

      it('an answer covers the findings quoted in plain words; the rest go to the next question (reviewer-security#2:L2)', () => {
        for (const cls of ['security-design', 'architecture']) {
          const many = Array.from({ length: 11 }, (_, i) => design({ key: `r#1:M${i}`, class: cls, text: `Problem number ${i}.` }));
          let q = none();
          for (const [id, from, to] of [['A.fixcap1', 0, 5], ['A.fixcap1.2', 5, 10], ['A.fixcap1.3', 10, 11]] as [string, number, number][]) {
            q = answer(q, many);
            const text = q.question[id].text;
            many.forEach((x, i) => expect(text.includes(`Finding ${x.key}: Problem number ${i}.`), `${id} ${x.key}`).toBe(i >= from && i < to));
            // Each key has the stamp of its class and text behind it (FIXCAP-ONCE-1); askedAbout gives the keys alone.
            expect(text).toMatch(/Findings in this question: (?:\S+ \([0-9a-f]{12}\)(?:, |\.$))+$/);
            expect((DC as unknown as { askedAbout: (q: object) => string[] }).askedAbout(q.question[id])).toEqual(many.slice(from, to).map((x) => x.key));
          }
          expect(cap(o(many), q)).toMatchObject({ allowed: true, questionId: 'A.fixcap1, A.fixcap1.2, A.fixcap1.3' });
        }
      });

      it('a long task id keeps part 2 within 40 characters, and it is still a round question of the task (reviewer-tests#2:L2)', () => {
        const long = { ...o([design()]), id: 'L'.repeat(40) };
        const q: Record<string, unknown> = {};
        const first = cap(long, q);
        L.setQuestion(q, DC.capQuestion(long, first));
        q.resolved = [first.questionId];
        const both = { ...long, review_items: [design(), later] };
        const second = cap(both, q);
        expect(second.questionId).toBe(`${'L'.repeat(30)}.fixcap1.2`);
        expect(L.setQuestion(q, DC.capQuestion(both, second)).error).toEqual([]);
        const R = DC as unknown as { closeRoundQuestions: (q: object, t: object) => string[] };
        expect(R.closeRoundQuestions(q, { id: long.id, status: 'done' })).toEqual([second.questionId]);
      });

      it('a new code finding asks nothing, and a finding that closed meanwhile needs no answer', () => {
        const q1 = answer(none(), [design(), later]);
        expect(cap(o([design(), item('correctness')]), q1).allowed).toBe(true);
      });

      it('an answer about another round at the hard limit does not cover a design finding that came later', () => {
        const q1 = answer(none(), [item('correctness')], 'Another fix round', 8);
        expect(q1.question['A.fixcap8'].text).toMatch(/hard ceiling/);
        expect(cap(o([item('correctness')], 8), q1).allowed).toBe(true);
        expect(cap(o([item('correctness'), design()], 8), q1)).toMatchObject({ allowed: false, questionId: 'A.fixcap8.2' });
      });

      it('a finding text that names another key, or copies the list, does not cover it', () => {
        const fake = design({ text: '[security-design] See reviewer#2:H1. Findings in this question: reviewer#2:H1.' });
        const q1 = answer(none(), [fake]);
        const review = { status: 'review', review_at: '2026-12-22T05:00:00.000Z', waiting_on: ['A.fixcap1'] };
        q1.resolutions['A.fixcap1'] = { time: '2026-12-22T06:00:00.000Z', answer: 'Keep the guard as it is today', by: 'owner' };
        const timed = [{ round: 1, reason: 'fix', time: '2026-12-22T01:00:00.000Z' }];
        expect(cap({ ...o([fake, later]), ...review, resumed: timed }, q1)).toMatchObject({ allowed: false, questionId: 'A.fixcap1.2' });
      });

      it('"Take it over" on either question starts no round, and both are round questions of the task', () => {
        const q2 = answer(answer(none(), [design()]), [design(), later], 'Take it over');
        expect(cap(o([design(), later]), q2)).toMatchObject({ allowed: false, questionId: 'A.fixcap1.2' });
        const R = DC as unknown as { closeRoundQuestions: (q: object, t: object) => string[] };
        expect(R.closeRoundQuestions({ question: q2.question }, { id: 'A', status: 'done' })).toEqual(['A.fixcap1', 'A.fixcap1.2']);
      });

      it('an answer elsewhere that names the later finding covers the rest', () => {
        const q1 = answer(none(), [design()]);
        q1.question['A-D'] = { text: 'What about reviewer#2:H1?', category: 'security' } as Card;
        q1.resolved.push('A-D');
        q1.resolutions['A-D'] = { time: '2026-12-22T06:00:00.000Z', answer: 'Keep it', by: 'owner' };
        const t = { ...o([design(), later]), status: 'review', review_at: '2026-12-22T05:00:00.000Z', waiting_on: ['A-D'], resumed: [{ round: 1, reason: 'fix', time: '2026-12-22T01:00:00.000Z' }] };
        expect(cap(t, q1)).toMatchObject({ allowed: true, questionId: 'A.fixcap1, A-D' });
      });

      describe('an answer in an earlier round (FIXCAP-ONCE-1)', () => {
        const KEEP = 'Keep the guard as it is today';

        it('a finding answered in fixcap0 and still open does not ask again in the next rounds, and the yes names fixcap0', () => {
          const q = answer(none(), [design(), arch], KEEP, 0);
          for (const n of [1, 2, 7]) {
            const c = cap(o([design(), arch, item('correctness')], n), q);
            // No new owner word for this round: byOwner stays false, so the plateau check still looks at it.
            expect(c).toMatchObject({ allowed: true, byOwner: false, auto: true, questionId: 'A.fixcap0' });
            expect(c.note).toContain('A.fixcap0');
          }
        });

        it('the parts of an earlier round (.2) count, and so does an answer two rounds back beside a newer one', () => {
          const parts = answer(answer(none(), [design()], KEEP, 0), [design(), later], KEEP, 0);
          expect(cap(o([design(), later]), parts)).toMatchObject({ allowed: true, questionId: 'A.fixcap0, A.fixcap0.2' });
          const rounds = answer(answer(none(), [design()], KEEP, 0), [design(), later], KEEP, 1);
          expect(rounds.question['A.fixcap1'].text).not.toContain('reviewer-security#1:M1');
          expect(cap(o([design(), later], 1), rounds)).toMatchObject({ allowed: true, byOwner: true, questionId: 'A.fixcap0, A.fixcap1' });
          expect(cap(o([design(), later], 2), rounds)).toMatchObject({ allowed: true, questionId: 'A.fixcap0, A.fixcap1' });
        });

        describe('a finding its own reviewer names as fixed (ASK-LESS-1)', () => {
          const WORDS = 'Change the guard as the finding says (note: and log each refusal)';
          const KEY = 'reviewer-security#1:M1';
          const capF = (t: object, q: object, fixed?: string[]) =>
            (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)(t, q, {}, { route: true, ...(fixed ? { fixed } : {}) });

          it('acceptance 1: an answered finding on a FIXED line is not asked about again, and it stays open', () => {
            const q = answer(none(), [design()], WORDS, 0);
            for (const text of [WORDS, 'yes, and keep the old name']) {
              const t = o([design(), item('correctness')]);
              const c = capF(t, answer(none(), [design()], text, 0), [KEY]);
              expect(c, text).toMatchObject({ allowed: true, byOwner: false, questionId: 'A.fixcap0' });
              expect(c.note).toContain(`names ${KEY} as fixed`);
              expect((t.review_items as { status: string }[]).map((x) => x.status)).toEqual(['open', 'open']);
            }
            expect(capF(o([design()]), q, [KEY.toUpperCase()]).allowed).toBe(true);
          });

          it('failure path: no FIXED line, or one about another finding, asks as before', () => {
            const q = answer(none(), [design()], WORDS, 0);
            for (const fixed of [undefined, [], ['reviewer-security#1:M2'], ['reviewer#1:M1']])
              expect(capF(o([design()]), q, fixed), String(fixed)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          });

          it('only the findings without an answer are asked about, and an unanswered one on a FIXED line is one of them', () => {
            const q = answer(none(), [design()], WORDS, 0);
            const c = capF(o([design(), later]), q, [KEY, 'reviewer#2:H1']);
            expect(c).toMatchObject({ allowed: false, covered: [KEY] });
            const text = DC.capQuestion(o([design(), later]), c)['A.fixcap1'].text;
            expect(text).toContain('Finding reviewer#2:H1: ');
            expect(text).not.toContain(`Finding ${KEY}`);
          });

          it('a changed text, a refusal, a limit, an answer that is not the owner\'s and the hard cap ask as before', () => {
            const q = answer(none(), [design()], WORDS, 0);
            expect(capF(o([design({ text: '[security-design] Lets any branch through.' })]), q, [KEY]).allowed).toBe(false);
            for (const text of ['Take it over', 'yes, but only this once', 'no, keep it out', 'Change the guard as the finding says (note: until Friday)'])
              expect(capF(o([design()]), answer(none(), [design()], text, 0), [KEY]).allowed, text).toBe(false);
            const hook = { ...q, resolutions: { 'A.fixcap0': { time: 't', answer: WORDS, by: 'orchestrator' } } };
            expect(capF(o([design()]), hook, [KEY]).allowed).toBe(false);
            expect(capF(o([design()], 8), q, [KEY])).toMatchObject({ allowed: false, questionId: 'A.fixcap8' });
            // A newer answer of someone else about the finding: the older one counts no more.
            const newer = answer(q, [design()], 'go on', 1);
            newer.resolutions['A.fixcap1'] = { time: 't', answer: 'go on', by: 'orchestrator' };
            expect(capF(o([design()], 2), newer, [KEY]).allowed).toBe(false);
          });

          // reviewer-security#2:L1: what the answer is stored with, and whether a FIXED line lets it count again.
          it.each([
            ['the board or a terminal', WORDS, {}, true],
            ['a line with words', KEEP, { owner_said: 'yes, and log each refusal' }, true],
            ['a line with words and its reading', KEEP, { owner_said: "yes, and log it [read as: A.fixcap0: 1 because 'yes, and log it']" }, true],
            ['the part about this question has words', KEEP, { owner_said: "1 ja logg det, 2 nei [read as: A.fixcap0: 1 because '1 ja logg det']" }, true],
            ['a line the guard did not find in the chat', WORDS, { owner_said: 'yes, and log each refusal', owner_said_unverified: true }, false],
            ['no line known at apply', WORDS, { owner_said: '[owner line unknown, stored by apply]' }, false],
            ['a damaged log', WORDS, { owner_said: '[the log of owner lines is damaged]' }, false],
            ['an empty flag', WORDS, { owner_said: '[--owner-said was empty]' }, false],
            ['the words are not in the line', WORDS, { owner_said: 'ja' }, false],
            ['the reading names another choice', KEEP, { owner_said: "yes, and log it [read as: A.fixcap0: 2 because 'yes, and log it']" }, false],
            ['a plain part of a batch line', KEEP, { owner_said: "1 ja, 2 nei [read as: A.fixcap0: 1 because '1 ja']" }, false],
          ] as [string, string, object, boolean][])('%s: "%s" %j counts with a FIXED line: %s', (_why, text, over, counts) => {
            const q = answer(none(), [design()], text, 0);
            Object.assign(q.resolutions['A.fixcap0'], over);
            expect(capF(o([design()]), q, [KEY]).allowed).toBe(counts);
            // Its own round starts all the same, and without a FIXED line the next one asks.
            expect(capF(o([design()], 0), q).allowed).toBe(true);
            expect(capF(o([design()]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          });

          describe('ownFixedKeys (cli/reviewItem.mjs): whose FIXED line counts', () => {
            const cli = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
            const T1 = { id: 'A', review_items: [{ key: KEY, status: 'open' }], review_sha: 'tip2', review_at: '2026-12-24T09:00:00.000Z', resumed: [{ reason: 'fix', time: '2026-12-24T08:00:00.000Z' }] };
            const rep = (type: string, fixed: string[], over: object = {}) => ({
              type, time: '2026-12-24T10:00:00.000Z', report: { counts: { H: 0, M: 1, L: 0 }, items: [], fixed: fixed.map((x) => x.toLowerCase()) }, bound: { sha: 'tip2', round: 2 }, ...over,
            });

            it('the newest report of the same reviewer counts, also with other findings in it', async () => {
              const { ownFixedKeys, closingReports } = await cli();
              expect(ownFixedKeys(T1, [rep('reviewer-security', [KEY])])).toEqual([KEY]);
              expect(ownFixedKeys(T1, [rep('reviewer-security', [], { time: '2026-12-24T07:00:00.000Z', bound: { sha: 'tip1', round: 1 } }), rep('reviewer-security', [KEY])])).toEqual([KEY]);
              // It closes nothing: a report with a MEDIUM is not green.
              expect(closingReports(T1, [rep('reviewer-security', [KEY])])).toEqual([]);
            });

            it('failure path: another reviewer\'s line, an older report, a missing line or another binding names nothing', async () => {
              const { ownFixedKeys } = await cli();
              const old = rep('reviewer-security', [KEY]);
              for (const [why, reports] of [
                ['another reviewer', [rep('reviewer', [KEY])]],
                ['no line', [rep('reviewer-security', [])]],
                ['an older report', [old, rep('reviewer-security', [], { time: '2026-12-24T11:00:00.000Z' })]],
                ['a newer one of another review', [old, rep('reviewer-security', [], { time: '2026-12-24T11:00:00.000Z', bound: { sha: 'tip3', round: 3 } })]],
                ['another commit', [rep('reviewer-security', [KEY], { bound: { sha: 'tip1', round: 2 } })]],
                ['another round', [rep('reviewer-security', [KEY], { bound: { sha: 'tip2', round: 1 } })]],
                ['no binding', [rep('reviewer-security', [KEY], { bound: null })]],
                ['no readable time', [rep('reviewer-security', [KEY], { time: 'soon' })]],
                ['not all counts', [rep('reviewer-security', [KEY], { incomplete: true })]],
                ['no answer', [rep('reviewer-security', [KEY], { report: null })]],
                ['another client that does not say so', [old, rep('reviewer-security', [], { file: 'review-reviewer-security-codex.md', client: 'codex', time: '2026-12-24T09:30:00.000Z' })]],
                ['none', []],
              ] as [string, object[]][])
                expect(ownFixedKeys(T1, reports), why).toEqual([]);
              expect(ownFixedKeys({ ...T1, review_sha: undefined }, [old])).toEqual([]);
            });

            it('a finding two reviewers raised needs both, and a closed item is never listed', async () => {
              const { ownFixedKeys } = await cli();
              const two = { ...T1, review_items: [{ key: KEY, also: ['reviewer#1:H1'], status: 'open' }] };
              expect(ownFixedKeys(two, [rep('reviewer-security', [KEY, 'reviewer#1:H1'])])).toEqual([]);
              expect(ownFixedKeys(two, [rep('reviewer-security', [KEY]), rep('reviewer', ['reviewer#1:H1'])])).toEqual([KEY]);
              // Each of the two may name it by the key the review package lists first.
              expect(ownFixedKeys(two, [rep('reviewer-security', [KEY]), rep('reviewer', [KEY])])).toEqual([KEY]);
              expect(ownFixedKeys(two, [rep('reviewer-security', [KEY]), rep('reviewer', [])])).toEqual([]);
              expect(ownFixedKeys({ ...T1, review_items: [{ key: KEY, status: 'fixed' }] }, [rep('reviewer-security', [KEY])])).toEqual([]);
            });
          });
        });

        it('a finding no answered question names asks: a new key with the same words, a changed text or class, no key, a key used twice', () => {
          const q = answer(none(), [design()], KEEP, 0);
          const same = design();
          const long = design({ text: `[security-design] ${'word '.repeat(80)}` });
          for (const [asked, now] of [
            [same, [design({ key: 'reviewer-security#2:M1' })]],
            [same, [design({ text: '[security-design] Lets the push guard accept any branch name.' })]],
            [same, [design({ class: 'scope-drift' })]],
            [same, [same, design({ text: '[security-design] Another one under the same key.' })]],
            [long, [{ ...long, text: `${(long as unknown as { text: string }).text}and more past the cut` }]],
            [design({ key: undefined }), [design({ key: undefined })]],
          ] as [object, object[]][]) {
            const before = asked === same ? q : answer(none(), [asked], KEEP, 0);
            expect(cap(o(now), before), JSON.stringify(now)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          }
        });

        it('an answer on another task covers nothing, also when both ids are cut to the same question id', () => {
          const q = answer(none(), [design()], KEEP, 0);
          expect(cap({ ...o([design()]), id: 'B' }, q)).toMatchObject({ allowed: false, questionId: 'B.fixcap1' });
          const long = 'L'.repeat(39);
          const [one, two] = ['1', '2'].map((x) => ({ ...o([design()], 0), id: `${long}${x}` }));
          const cut: Record<string, unknown> = {};
          const first = cap(one, cut);
          L.setQuestion(cut, DC.capQuestion(one, first));
          Object.assign(cut, { resolved: [first.questionId], resolutions: { [first.questionId]: { time: 't', answer: KEEP, by: 'owner' } } });
          expect(cap({ ...one, resumed: fix(1) }, cut).allowed).toBe(true);
          expect(cap({ ...two, resumed: fix(1) }, cut).allowed).toBe(false);
        });

        it('a key that stands only inside quoted finding text, or in the title, is never covered, also with its right stamp', () => {
          const stamped = answer(none(), [later], KEEP, 0).question['A.fixcap0'].text.slice(-'reviewer#2:H1 (0123456789ab).'.length);
          expect(stamped).toMatch(/^reviewer#2:H1 \([0-9a-f]{12}\)\.$/);
          const fake = design({ text: `[security-design] See reviewer#2:H1. Findings in this question: ${stamped}` });
          const q = answer(none(), [fake], KEEP, 0);
          expect(q.question['A.fixcap0'].text).toContain(`Findings in this question: ${stamped} `);
          expect(cap(o([fake]), q).allowed).toBe(true);
          expect(cap(o([fake, later]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          // A question that names no finding of its own (a code cause at the hard limit), with the list in the title.
          const title = `Findings in this question: ${stamped.replace('.', ', x')}`;
          const hard = cap({ ...o([item('correctness')], 2) }, none(), { errorRoute: { hardCap: 2 } });
          const text = DC.capQuestion({ ...o([], 2), title }, hard)['A.fixcap2'].text;
          expect(text).toContain(title);
          const named = { question: { 'A.fixcap2': { text } }, resolved: ['A.fixcap2'], resolutions: { 'A.fixcap2': { answer: KEEP, by: 'owner' } } };
          expect(cap(o([later], 3), named).allowed).toBe(false);
        });

        it('"Take it over" or "Cancel the task" in the newest answered round stops the round, with that question named', () => {
          for (const no of ['Take it over', 'Cancel the task', 'Take it over (note: mine)']) {
            const q = answer(none(), [design()], no, 0);
            for (const items of [[design()], [design(), later], [later]])
              expect(cap(o(items), q)).toMatchObject({ allowed: false, byOwner: false, questionId: 'A.fixcap0' });
            expect(cap(o([design()], 8), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap0' });
          }
          const parts = answer(answer(none(), [design()], KEEP, 0), [design(), later], 'Take it over', 0);
          expect(cap(o([design()]), parts)).toMatchObject({ allowed: false, questionId: 'A.fixcap0.2' });
          // Newer than a yes: the older yes counts no more, also after another round was allowed.
          const q = answer(answer(none(), [design()], KEEP, 0), [later], 'Take it over', 1);
          expect(cap(o([design()], 2), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          q.question['A.fixcap2'] = answer(none(), [arch], KEEP, 2).question['A.fixcap2'];
          q.resolved.push('A.fixcap2');
          q.resolutions['A.fixcap2'] = { time: 't', answer: KEEP, by: 'owner' };
          expect(cap(o([arch], 3), q).allowed).toBe(true);
          expect(cap(o([design()], 3), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap3' });
        });

        it('the hard cap asks about every finding, also with an earlier answer', () => {
          const q = answer(none(), [design()], KEEP, 0);
          expect(cap(o([design()], 7), q).allowed).toBe(true);
          const c = cap(o([design()], 8), q);
          expect(c).toMatchObject({ allowed: false, questionId: 'A.fixcap8' });
          expect(DC.capQuestion(o([design()], 8), c)['A.fixcap8'].text).toContain('Finding reviewer-security#1:M1: ');
          expect(cap(o([design()], 2), q, { errorRoute: { hardCap: 2 } }).allowed).toBe(false);
        });

        it('an earlier question that is missing, open, closed by the system, without an answer or without stamps asks again', () => {
          const q = answer(none(), [design()], KEEP, 0);
          const id = 'A.fixcap0';
          const plain = { ...q.question[id], text: q.question[id].text.replace(/ \([0-9a-f]{12}\)/g, '') };
          expect(plain.text).toMatch(/Findings in this question: reviewer-security#1:M1\.$/);
          for (const over of [
            { question: {} },
            { question: { [id]: {} } },
            { resolved: [] },
            { resolutions: {} },
            { resolutions: { [id]: { answer: 'task done, no round needed', by: 'system' } } },
            { question: { [id]: plain } },
          ])
            expect(cap(o([design()]), { ...q, ...over }), JSON.stringify(over)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          // In its own round the older question still counts by its keys, as before.
          expect(cap(o([design()], 0), { ...q, question: { [id]: plain } }).allowed).toBe(true);
        });

        it.each([
          ['nobody (null)', null],
          ['a plugin hook', 'hook:answers'],
          ['the orchestrator', 'orchestrator'],
        ])('an answer recorded by %s covers its own round only (reviewer-security#1:M1)', (_who, by) => {
          const id = 'A.fixcap0';
          const q = answer(none(), [design()], KEEP, 0);
          const said = (text: string) => ({ ...q, resolutions: { [id]: { time: 't', answer: text, by } } });
          expect(cap(o([design()], 0), said(KEEP))).toMatchObject({ allowed: true, questionId: id });
          expect(cap(o([design()]), said(KEEP))).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          // A refusal of theirs stops its own round; the next one asks the owner.
          expect(cap(o([design()], 0), said('Take it over'))).toMatchObject({ allowed: false, questionId: id });
          expect(cap(o([design()]), said('Take it over'))).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        it.each([
          // A refusal, in any language and anywhere in the answer.
          'No, stop', 'no', 'STOP here', 'take it over', 'Take it over, I do it', 'I will take over', 'cancel this', '  CANCEL.',
          'Nei, stopp', 'Avbryt', 'Please stop', 'Not now', 'Jeg tar den over', 'Nein, danke', '不要', '👎', 'Fixcap0: nei',
          // A word that says no beside a yes asks too: the safe side.
          'Keep it, no change', `${KEEP} (note: wait with it)`,
          // For this one time.
          `${KEEP} (note: only this once)`, `${KEEP} (note: this once)`, 'Yes, just this time', 'Yes, for this round', 'One last round',
          'Yes, one more round', 'OK, no more rounds', 'Yes, for now', 'Ja, bare denne gangen', 'Ja, denne gangen', 'Ja, denne runden',
          'Ja, én gang', 'En siste runde', 'Ja, en runde til', 'Ja, siste gang', 'Ja, foreløpig', 'Ja, ikke flere runder',
          // Nothing the check can read.
          '...', '3', 'x'.repeat(60),
        ])('the answer "%s" is not carried over and asks again (reviewer-security#2:M1, reviewer#2:L1)', (text) => {
          const q = answer(none(), [design()], text, 0);
          expect(cap(o([design()], 0), q)).toMatchObject({ allowed: text !== 'Take it over', questionId: 'A.fixcap0' });
          expect(cap(o([design()]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        it.each([
          // A number and a round, time or repeat word.
          'Yes, 1 more round', 'Yes, 1 time', 'Ja, 1 runde til', 'Ja, 1 gang', 'Yes, 2 more rounds', 'Yes, 1round', 'Ja, 1. gang', 'Yes, 1 more',
          'Ja, 1 til', 'Ja, en til', 'Yes, one more', 'Yes, 1x', 'Yes, x1', 'Yes, 1 fix-round',
          // The words alone, without a number.
          'Yes, a round', 'Yes, next round', 'Yes, the next one', 'Yes, try it', 'Yes, try again', 'One more try', 'Yes, one attempt', 'Yes, two attempts',
          'Yes, again', 'Yes, until Friday', 'Yes, till the release', 'Yes, temporarily', 'A temporary yes', 'Yes, for now', 'Yes, a one-time yes', 'Yes, once', 'Yes, twice',
          'Yes, retry', 'Yes, repeat it', 'Yes, for today', 'Yes, this week', 'Yes, for 2 days', 'Yes, for a while', 'Yes, for the moment', 'Yes, one last go', 'Yes, one more pass',
          'Ja, en gang til', 'Ja, noen ganger', 'Ja, neste runde', 'Ja, neste', 'Ja, et forsøk', 'Ja, forsøket er greit', 'Ja, prøv igjen', 'Ja, igjen', 'Ja, på nytt',
          'Ja, midlertidig', 'En midlertidig løsning er greit', 'Ja, enn så lenge', 'Ja, så lenge', 'Ja, inntil fredag', 'Ja, til jul','Ja, denne uken', 'Ja, i 2 dager', 'Ja, i første omgang', 'Ja, som en engangsløsning',
          // A ready-made label with own words around it is not the exact label.
          'Another fix round, please', `${KEEP} for 1 round`, `${KEEP} (note: 1 round)`, `${KEEP} (note: til neste runde)`, 'Another fix round (note: 1 more time)', 'another fix round',
        ])('the answer "%s" names a round, a time or a repeat and asks again (reviewer-security#3:M1, reviewer#3:M1)', (text) => {
          const q = answer(none(), [design()], text, 0);
          expect(cap(o([design()], 0), q)).toMatchObject({ allowed: true, questionId: 'A.fixcap0' });
          expect(cap(o([design()]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        it.each([
          'Split it', 'Please split this up', 'Cancelled', 'Canceled', 'Rejected', 'Declined', 'Abort', 'Aborted', 'Halt', 'I disagree', 'Negative', 'Stopped',
          'I will do it myself', "I'll do it myself", "I'll do it", 'I am taking over', 'Leave it to me',
          'Jeg overtar', 'Jeg tar over', 'Jeg gjør det selv', 'Jeg fikser det', 'Avbryter', 'Avbrutt', 'La være', 'La det være', 'Uenig', 'Avviser', 'Stopper her', 'Del den opp', 'Kanseller',
        ])('the refusal "%s" asks again (reviewer-security#3:L1, reviewer#3:L1, reviewer-gap#3:L1)', (text) => {
          const q = answer(none(), [design()], text, 0);
          expect(cap(o([design()]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        // The owner's answer to FIXCAP-ONCE-1.fixcap3: only short plain yeses and the ready-made choices last.
        it.each([
          KEEP, 'Change the guard as the finding says', 'Another fix round', '1', '2', 'choice 1', `A.fixcap0: ${KEEP}`,
          `${KEEP} (note: som anbefalt)`, `${KEEP} (note: 1)`, 'Change the guard as the finding says (note: 1, as recommended)',
          'yes', 'Yes.', 'YES!', 'ja', 'Ja', 'som anbefalt', 'Som anbefalt.', 'As recommended', 'Yes, as recommended', 'Ja, som anbefalt', 'Ja. Som anbefalt.',
          '1, som anbefalt', '1,3 som anbefalt', '1-8 som anbefalt', '1 til 8 som anbefalt', '2: ja', '1) yes', 'A.fixcap0: ja', 'A: yes', 'a.fixcap0 ja', 'A 1 ja',
        ])('the ready-made choice or short plain yes "%s" lasts', (text) => {
          expect(cap(o([design()]), answer(none(), [design()], text, 0))).toMatchObject({ allowed: true, carried: true, questionId: 'A.fixcap0' });
        });

        it.each([
          // A time or a limit, in any language and in numbers.
          'yes, but only tonight', 'ja, i morgen', 'yes this year', 'Ja, 1 dag', 'Ja, i kveld', 'Yes, tomorrow', 'Yes, for 24h', 'Yes, for 10 min', 'Oui, demain', 'ja 24.12', '24.12 ja', 'Yes, 1', 'ja 2-3', 'ja 18:00', 'yes 2026',
          // A refusal no word list had.
          'Forkast', 'Uaktuelt', 'Discard', 'Scrap it', 'Abandon', 'Forbid',
          // A question, or undecided.
          'Yes?', 'Ja?', 'Why?', 'Hva mener du?', 'Maybe', 'Kanskje',
          // An unknown word, another language, a symbol, also beside a yes.
          'yes blorp', 'Yes, keep it', 'Ja, det er greit', 'OK', 'Oui', 'はい', '👍', 'ja 👎', 'yes, no', 'ja nei', '1 og 3 som anbefalt', 'B: yes', 'A.fixcap1: yes', 'Yes, TONIGHT: yes', '',
          // A choice that starts no round, one that does not exist, and a note that says more or picks another choice.
          '4', '9', '0', 'A.fixcap0:', `${KEEP} (note: i morgen)`, `${KEEP} (note: 2)`, `${KEEP} (note: )`, 'yes (note: tonight)',
        ])('any other answer, "%s", asks again', (text) => {
          expect(cap(o([design()]), answer(none(), [design()], text, 0))).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        describe('an answer stored with the owner\'s chat line (owner_said)', () => {
          const said = (text: string, over: object) => {
            const q = answer(none(), [design()], text, 0);
            return cap(o([design()]), { ...q, resolutions: { 'A.fixcap0': { time: 't', answer: text, by: 'owner', ...over } } });
          };

          it.each([
            [KEEP, 'Ja'],
            [KEEP, '1'],
            ['yes', 'A.fixcap0: yes'],
            // The reading the code writes for a short line (lib/approval/ownerCall.js readyReading).
            [KEEP, "Som anbefalt [read as: A.FIXCAP0: yes to this call because 'Som anbefalt']"],
            [KEEP, "1-8 som anbefalt [read as: A.fixcap0: 1 because '1-8 som anbefalt']"],
            [KEEP, "ja [read as: A.fixcap0: choice 1 because 'ja']"],
            [KEEP, `ja [read as: A.fixcap0: ${KEEP} because 'ja']`],
          ])('"%s" with the line "%s" lasts', (text, line) => {
            expect(said(text, { owner_said: line })).toMatchObject({ allowed: true, carried: true, questionId: 'A.fixcap0' });
          });

          it.each([
            // The owner's own line says more than a plain yes, or picks another choice.
            [KEEP, 'A.fixcap0 ja, men bare i kveld'],
            [KEEP, "ja, men bare i kveld [read as: A.fixcap0: 1 because 'ja, men bare i kveld']"],
            [KEEP, "2 [read as: A.fixcap0: 1 because '2']"],
            // The reading names no ready-made choice, another one, a limit or another question.
            ['yes', "ja [read as: A.fixcap0: yes because 'ja']"],
            [KEEP, "ja [read as: A.fixcap0: 2 because 'ja']"],
            [KEEP, "ja [read as: A.fixcap0: only this round because 'ja']"],
            [KEEP, "ja [read as: A.fixcap0: 1 because 'ja' and only for 'tonight']"],
            [KEEP, "ja [read as: B.fixcap0: 1 because 'ja']"],
            [KEEP, 'ja [read as: ]'],
            [KEEP, "ja [read as: x] i kveld [read as: A.fixcap0: 1 because 'ja']"],
          ])('"%s" with the line "%s" asks again', (text, line) => {
            expect(said(text, { owner_said: line })).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          });

          it('a line the guard did not find in the chat asks again', () => {
            expect(said(KEEP, { owner_said: 'ja', owner_said_unverified: true })).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          });
        });

        it('a refusal or a one-round answer newer than a yes ends that yes', () => {
          for (const text of ['no', 'Nei, stopp', 'Yes, only this once']) {
            const q = answer(answer(none(), [design()], KEEP, 0), [later], text, 1);
            expect(cap(o([design()], 2), q), text).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });
          }
        });

        // reviewer#5:M1: such an answer covers nothing itself, and only a refusal or a limit ends the older ones.
        describe('an answer in own words newer than an older yes about another finding', () => {
          const newer = (text: string, over: object = {}) => {
            const q = answer(answer(none(), [design()], KEEP, 0), [later], text, 1);
            Object.assign(q.resolutions['A.fixcap1'], over);
            return q;
          };

          it.each([
            [`${KEEP} (note: log every refusal too)`, {}],
            [`${KEEP} (note: don't touch the tests, and run them again)`, {}],
            [`${KEEP} (note: 2)`, {}],
            ['Yes, keep it', {}],
            ['Ja, det er greit', {}],
            ['Why?', {}],
            [KEEP, { owner_said: 'yes please' }],
            [KEEP, { owner_said: 'ja', owner_said_unverified: true }],
            [KEEP, { owner_said: '[the log of owner lines is damaged]' }],
            [KEEP, { owner_said: '[--owner-said was empty]' }],
            [KEEP, { owner_said: '[owner line unknown, stored by apply]' }],
          ])('"%s" %j leaves the older one as it is and covers nothing itself', (text, over) => {
            expect(cap(o([design()], 2), newer(text, over))).toMatchObject({ allowed: true, carried: true, questionId: 'A.fixcap0' });
            expect(cap(o([design(), later], 2), newer(text, over))).toMatchObject({ allowed: false, questionId: 'A.fixcap2', covered: ['reviewer-security#1:M1'] });
          });

          it.each([
            // A refusal, also by the number of the choice.
            ['3', {}], ['4', {}], ['Nei, stopp', {}], ['Nein, danke', {}], ['Forkast', {}], ['Split it', {}], ["I'll do it myself", {}], ['👎', {}], ['Take it over', {}],
            // A time, or this round only.
            ['Ja, i kveld', {}], ['Yes, until Friday', {}], ['Yes, for 24h', {}], ['Yes, 1 more round', {}], ['Ja, en runde til', {}], ['Ja, 1 dag', {}], ['Ja, til fredag', {}],
            [`${KEEP} (note: only this once)`, {}], [`${KEEP} (note: midlertidig)`, {}], [`${KEEP} (note: 3)`, {}],
            // The same in the owner's chat line behind a ready-made choice.
            [KEEP, { owner_said: 'ja, men bare i kveld' }],
            [KEEP, { owner_said: "ja, i morgen [read as: A.fixcap1: 1 because 'ja, i morgen']" }],
            [KEEP, { owner_said: 'nei, ta den over' }],
          ])('"%s" %j is a refusal or a limit and ends it', (text, over) => {
            expect(cap(o([design()], 2), newer(text, over)).allowed).toBe(false);
          });

          // FIXCAP-APPLY-1: a range of question numbers is no limit, and only the part about this question is judged.
          it.each([
            [KEEP, { owner_said: '1 til 8 som anbefalt' }],
            [KEEP, { owner_said: "1 til 8 som anbefalt [read as: A.fixcap1: 1 because '1 til 8 som anbefalt']" }],
            [KEEP, { owner_said: "1 ja, 2 nei [read as: A.fixcap1: 1 because '1 ja', B.fixcap0: 3 because '2 nei']" }],
            [KEEP, { owner_said: "1. nei, 2. ja og 3 nei [read as: A.FIXCAP1: 1 because '2. ja']" }],
            [KEEP, { owner_said: "1-3 ja, 4 ja men bare i kveld [read as: A.fixcap1: choice 1 because '1-3 ja']" }],
            [KEEP, { owner_said: "1 til 3 ja, 4 nei [read as: A.fixcap1: 1 because '1 til 3 ja']" }],
            [KEEP, { owner_said: "1 nei, 2 til 4 ja [read as: A.fixcap1: 1 because '2 til 4 ja']" }],
          ])('"%s" %j is a batch answer and leaves the older one as it is', (text, over) => {
            expect(cap(o([design()], 2), newer(text, over))).toMatchObject({ allowed: true, questionId: expect.stringContaining('A.fixcap0') });
          });

          it.each([
            // The part about this question is a refusal or a limit.
            "1 nei, 2 ja [read as: A.fixcap1: 1 because '1 nei']",
            "1 ja men bare i kveld, 2 ja [read as: A.fixcap1: 1 because '1 ja men bare i kveld']",
            "1 ja, 2 nei [read as: A.fixcap1: only this round because '1 ja']",
            // Not mapped: no reading, one that quotes the whole line, half a part or another question's, or names it twice.
            '1 ja, 2 nei',
            "1 ja, 2 nei [read as: A.fixcap1: 1 because '1 ja, 2 nei']",
            "1 ja men bare i kveld, 2 ja [read as: A.fixcap1: 1 because '1 ja']",
            "1 ja, 2 nei [read as: B.fixcap1: 1 because '1 ja']",
            "1 ja, 2 nei [read as: A.fixcap1: 1, B.fixcap0: 3 because '1 ja']",
            "1 ja, 2 nei [read as: A.fixcap1: 1 because '1 ja', A.fixcap1: 3 because '2 nei']",
            // Not a list of answers: a limit may be about every question, and a number may count rounds.
            "1 ja, 2 ja, men bare i kveld [read as: A.fixcap1: 1 because '1 ja']",
            "1 ja, 2 ja. Bare i kveld [read as: A.fixcap1: 1 because '1 ja']",
            "1 ja, 2 runder til [read as: A.fixcap1: 1 because '1 ja']",
            "1 ja, 1 nei [read as: A.fixcap1: 1 because '1 ja']",
            // Two parts about the same question, one of them inside a range.
            "1 til 3 ja, 2 nei [read as: A.fixcap1: 1 because '1 til 3 ja']",
            "1-3 ja, 2 nei [read as: A.fixcap1: 1 because '1-3 ja']",
            "3 nei, 1-3 ja [read as: A.fixcap1: 1 because '1-3 ja']",
            "1-3 ja, 3-5 nei [read as: A.fixcap1: 1 because '1-3 ja']",
            "1 til 3 nei, 4 ja [read as: A.fixcap1: 1 because '1 til 3 nei']",
            "1 til 3 dager ja, 4 ja [read as: A.fixcap1: 1 because '4 ja']",
            // A range that is no question numbers.
            '1 til 8 dager ja', 'ja, til 8', 'ja, fra 6 til 8', '8 til 1 ja', '1 til ja',
          ])('the chat line "%s" still ends it', (line) => {
            expect(cap(o([design()], 2), newer(KEEP, { owner_said: line })).allowed).toBe(false);
          });

          it.each([
            'I take back my earlier yes', 'Take that back', 'I took it back', 'Revert', 'Reverted', 'I withdraw it', 'I withdrew my yes', 'Withdrawn', 'Jeg angrer', 'Angret',
            'Jeg trekker det', 'Trekk ja-et', 'Jeg har trukket det', 'Jeg tar ja-et mitt tilbake',
          ])('"%s" takes an answer back and ends it', (text) => {
            expect(cap(o([design()], 2), newer(text)).allowed).toBe(false);
            expect(cap(o([design()], 2), newer(KEEP, { owner_said: text })).allowed).toBe(false);
          });

          it('a refusal or a limit given to this round\'s own question ends the older answers in the same round', () => {
            for (const no of ['Nei, stopp', 'Split it', 'I take back my earlier yes', 'Yes, only this once'])
              expect(cap(o([design(), later], 1), newer(no)), no).toMatchObject({ allowed: false, questionId: 'A.fixcap1.2', covered: ['reviewer#2:H1'] });
            expect(cap(o([design(), later], 1), newer(KEEP, { owner_said: 'nei' }))).toMatchObject({ allowed: false, questionId: 'A.fixcap1.2' });
            // Other own words say nothing about the older ones, and the round it was given for starts.
            expect(cap(o([design(), later], 1), newer('Yes, keep it'))).toMatchObject({ allowed: true, questionId: 'A.fixcap0, A.fixcap1' });
            expect(cap(o([later], 1), newer('Yes, only this once'))).toMatchObject({ allowed: true, questionId: 'A.fixcap1' });
          });

          it('an answer to this round\'s own question that lasts ends no older answer (reviewer#1:L2)', () => {
            const both = { allowed: true, questionId: 'A.fixcap0, A.fixcap1' };
            expect(cap(o([design(), later], 1), newer(KEEP, { owner_said: 'A.fixcap1: 1 til 8 som anbefalt' }))).toMatchObject(both);
            // An answer from before owner answers were stored in resolutions.
            const old = newer(KEEP);
            delete (old.resolutions as Record<string, unknown>)['A.fixcap1'];
            expect(cap(o([design(), later], 1), old)).toMatchObject(both);
          });

          it('a word in the task id is no limit', () => {
            const t = (items: object[], n: number) => ({ ...o(items, n), id: 'ONLY-ONCE-1' });
            const q = none() as unknown as Record<string, unknown> & { resolved: string[]; resolutions: Record<string, object> };
            for (const [n, items, text] of [[0, [design()], KEEP], [1, [later], 'ONLY-ONCE-1: yes, keep it']] as [number, object[], string][]) {
              L.setQuestion(q, DC.capQuestion(t(items, n), cap(t(items, n), q)));
              q.resolved.push(`ONLY-ONCE-1.fixcap${n}`);
              q.resolutions[`ONLY-ONCE-1.fixcap${n}`] = { time: 't', answer: text, by: 'owner' };
            }
            expect(cap(t([design()], 2), q)).toMatchObject({ allowed: true, questionId: 'ONLY-ONCE-1.fixcap0' });
          });

          it('it ends an older answer about its own finding, and an older refusal ends the walk without stopping the round', () => {
            const q = newer('Yes, keep it');
            q.question['A.fixcap1'] = answer(none(), [design()], KEEP, 1).question['A.fixcap1'];
            expect(cap(o([design()], 2), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });
            const no = newer('Yes, keep it');
            Object.assign(no.resolutions['A.fixcap0'], { answer: 'Take it over' });
            expect(cap(o([design()], 2), no)).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });
          });

          it('a plateau answer with a note leaves the older yes as it is', () => {
            const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as { plateauQuestion: (o: object, p: object) => object };
            const kept = answer(none(), [design()], KEEP, 0);
            const plateau = (text: string) => ({
              question: { ...kept.question, ...FP.plateauQuestion({ id: 'A', title: 'Task A' }, { kind: 'tip', previous: 1, questionId: 'A.plateau1' }) },
              resolved: [...kept.resolved, 'A.plateau1'],
              resolutions: { ...kept.resolutions, 'A.plateau1': { time: 't', answer: text, by: 'owner' } },
            });
            expect(cap(o([design()], 2), plateau('Another fix round (note: try a smaller change)'))).toMatchObject({ allowed: true, questionId: 'A.fixcap0' });
            expect(cap(o([design()], 2), plateau('Another fix round (note: only this round)'))).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });
          });
        });

        it('a refused plateau question of a later round ends an older yes (reviewer-security#2:L1)', () => {
          const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as { plateauQuestion: (o: object, p: object) => object };
          const kept = answer(none(), [design()], KEEP, 0);
          const plateau = (n: number, text: string, by: string | null = 'owner', id = 'A') => {
            const qid = `A.plateau${n}`;
            const card = FP.plateauQuestion({ id, title: 'Task A' }, { kind: 'tip', previous: n, questionId: qid });
            return { question: { ...kept.question, ...card }, resolved: [...kept.resolved, qid], resolutions: { ...kept.resolutions, [qid]: { time: 't', answer: text, by } } };
          };
          for (const no of ['Take it over', 'Cancel the task (note: mine)']) {
            // The plateau of the round about to start, and of one before it: that answer stops the round, as a round question's does.
            for (const n of [1, 2]) expect(cap(o([design()], n), plateau(1, no)), `${no} ${n}`).toMatchObject({ allowed: false, questionId: 'A.plateau1' });
          }
          // Older than a yes: it ends nothing.
          const older = plateau(0, 'Take it over');
          const card = answer(none(), [later], KEEP, 1).question['A.fixcap1'];
          const newer = { question: { ...older.question, 'A.fixcap1': card }, resolved: [...older.resolved, 'A.fixcap1'], resolutions: { ...older.resolutions, 'A.fixcap1': { time: 't', answer: KEEP, by: 'owner' } } };
          expect(cap(o([later], 2), newer)).toMatchObject({ allowed: true, questionId: 'A.fixcap1' });
          // A refusal in own words, or one that is not the owner's, asks.
          for (const q of [plateau(1, 'Nei, stopp'), plateau(1, 'Take it over', null)]) expect(cap(o([design()], 2), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap2' });
          // A yes to the plateau, and a plateau of another task under the same cut id, leave the older yes as it is.
          for (const q of [plateau(1, 'Another fix round'), plateau(1, 'Take it over', 'owner', 'B')]) expect(cap(o([design()], 2), q)).toMatchObject({ allowed: true, questionId: 'A.fixcap0' });
        });

        it('the card of an architecture question answers as the owner and says that the answer lasts (reviewer#2:L2)', () => {
          const card = (items: object[]) => DC.capQuestion(o(items), cap(o(items)))['A.fixcap1'] as unknown as Card & { if_yes: string; context: string };
          expect(card([arch]).if_yes).toContain('ravenseat resolve A.fixcap1 --choice 1 --answer "…" --by owner');
          for (const items of [[arch], [design()]]) expect(card(items).context).toMatch(/covers the findings named here, in later fix rounds too.* when it is a ready-made choice or only a short plain yes\. Added words reach the agent for this round, and you are asked again in the next one\./);
          // The two places that invite own words say it too (reviewer#5:L1).
          expect(card([arch]).if_yes).toContain('With added words you are asked again next round.');
          expect(DC.capQuestion(o([design(), arch]), cap(o([design(), arch])))['A.fixcap1'].text).toContain('(with added words you are asked again next round)');
          // A cap question about no design finding is about one round, and says nothing of the kind.
          const plain = DC.capQuestion({ id: 'A', title: 'Task A' }, DC.fixCap({ id: 'A', resumed: fix(3) }, {}, {}))['A.fixcap3'] as unknown as { context: string };
          expect(plain.context).not.toContain('in later fix rounds too');
        });

        it('the card of an architecture question fits also with the longest task id (FR-231)', () => {
          const long = { ...(o([arch]) as object), id: `A${'B'.repeat(39)}` };
          for (const card of Object.values(DC.capQuestion(long as never, cap(long as never)))) expect((card as unknown as { if_yes: string }).if_yes.length).toBeLessThanOrEqual(300);
        });

        it('a carried yes leaves the plateau check on, a yes for this round does not (reviewer-tests#1:L1)', () => {
          const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as { plateauOf: (o: object, x: object) => object | null };
          const q = answer(none(), [design()], KEEP, 0);
          const time = '2026-01-01T00:00:00.000Z';
          const t = {
            ...o([design()]),
            resumed: [{ round: 1, reason: 'fix', time, tip: 'abc' }],
            attempts: [{ id: 'a1', client: 'claude', role: 'track', round: 1, state: 'ended', reserved: time, started: time, ended: '2026-01-01T01:00:00.000Z' }],
          };
          // cli/run.mjs: a round with byOwner true skips the plateau, any other asks plateauOf.
          const plateau = (queue: object) => (cap(t, queue).byOwner ? null : FP.plateauOf(t, { tip: 'abc' }));
          expect(cap(t, q)).toMatchObject({ allowed: true, carried: true });
          expect(plateau(q)).toMatchObject({ kind: 'tip', questionId: 'A.plateau1' });
          const now = { question: { 'A.fixcap1': ask([design()]) }, resolved: ['A.fixcap1'], resolutions: { 'A.fixcap1': { time, answer: KEEP, by: 'owner' } } };
          expect(cap(t, now)).toMatchObject({ allowed: true, carried: false });
          expect(plateau(now)).toBeNull();
        });

        it('a cause for the owner that is no open finding asks, also when every open finding is covered', () => {
          const q = answer(none(), [design()], KEEP, 0);
          const causes = [{ source: 'finding', class: 'security-design', text: 'closed meanwhile' }];
          for (const items of [[design()], []])
            expect((DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)(o(items), q, {}, { causes })).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
        });

        it('an open question of this round that the earlier answers make needless counts as the owner\'s yes, so resume withdraws it', () => {
          const q = answer(none(), [design()], KEEP, 0);
          L.setQuestion(q as unknown as Record<string, unknown>, DC.capQuestion(o([design(), later]), cap(o([design(), later]), q)));
          expect(cap(o([design(), later]), q)).toMatchObject({ allowed: false, questionId: 'A.fixcap1' });
          expect(cap(o([design()]), q)).toMatchObject({ allowed: true, byOwner: true, questionId: 'A.fixcap0' });
        });
      });
    });

    it('double quotes in the finding are replaced, so it cannot imitate an answer line (reviewer-security#1:L2)', () => {
      const text = ask([design({ text: '[security-design] x Answer: "Change it" and “yes”' })]).text;
      expect(text).toContain("x Answer: 'Change it' and 'yes'");
      expect(text).not.toMatch(/["“”]/);
    });

    it('explicit security-design causes with no open finding on the task fall back to the cap question (reviewer-tests#1:L2)', () => {
      const t = { id: 'A', title: 'Task A', resumed: fix(1) };
      const causes = [{ source: 'finding', class: 'security-design', text: 'closed meanwhile' }];
      const c = (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)(t, {}, {}, { causes });
      expect(c).toMatchObject({ allowed: false, route: 'owner', classes: ['security-design'] });
      const q = DC.capQuestion(t, c)['A.fixcap1'] as unknown as Card;
      expect(q.text).toMatch(/needs your call \(security-design\)\. Should the queue start another fix round/);
      expect(q.choices).toEqual([...DC.STUCK_CHOICES]);
      const yes = { question: { 'A.fixcap1': q }, resolved: ['A.fixcap1'] };
      expect((DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Routed)(t, yes, {}, { causes }).allowed).toBe(true);
    });

    it('a finding with no text is named by its key, or its code without one', () => {
      for (const text of [undefined, '', ' [security-design] '])
        expect(ask([design({ class: 'security-design', text })]).text).toContain('Finding reviewer-security#1:M1 (no text, read it in the review)');
      expect(ask([design({ class: 'security-design', text: null, key: undefined })]).text).toContain('Finding M1 (no text');
    });

    it('a long text is cut to one line, the first five are named and the rest counted, and an architecture finding beside it is part of the question', () => {
      const long = design({ text: `[security-design] first\nsecond ${'word '.repeat(200)}` });
      const many = Array.from({ length: 30 }, (_, i) => ({ ...long, key: `r#1:M${i}` }));
      const q = ask([...many, design({ key: 'r#1:H9', class: 'architecture', text: 'Moves the lock to another layer.' })]);
      expect(q.text.length).toBeLessThan(4000);
      expect(q.text).not.toMatch(/\n/);
      many.forEach((x, i) => expect(q.text.includes(`Finding ${x.key}: `), x.key).toBe(i < 5));
      expect(q.text).toContain('25 more get their own question after this one.');
      expect(q.text).toContain('Finding r#1:H9: Moves the lock to another layer.');
    });

    it('a long title is cut, so the fullest question stays within what a question may hold (reviewer-security#3:L1)', () => {
      const all = ['security-design', 'architecture'].flatMap((cls) =>
        Array.from({ length: 9 }, (_, i) => design({ key: `reviewer-security#12:${cls[0]}M${i}`, class: cls, text: 'word '.repeat(200) })));
      const o = { id: 'A', title: 'T'.repeat(900), resumed: fix(8), review_items: all };
      const strict = L.setQuestion as unknown as (q: object, i: object, now: string, x: object) => { error: string[] };
      for (const items of [all, all.filter((x) => (x as unknown as { class: string }).class === 'architecture'), []]) {
        const t = { ...o, review_items: items };
        const q = DC.capQuestion(t, cap(t));
        expect(strict({}, q, '2026-12-22T08:00:00.000Z', { strict: true }).error).toEqual([]);
        expect(q['A.fixcap8'].text).toContain(`A (${'T'.repeat(97)}...)`);
      }
    });

    it("an architecture cause alone and mode 'ask' keep today's question", () => {
      expect(ask([design({ class: 'architecture', text: 'x' })]).text).toMatch(/needs your call \(architecture\)\. Should the queue start another fix round/);
      const old = ask([design()], 3, { errorRoute: { mode: 'ask' } });
      expect(old.text).toMatch(/Should the queue start another fix round/);
      expect(old.choices).toEqual([...DC.STUCK_CHOICES]);
    });

    it('unknown beside architecture asks for the architecture cause only', () => {
      expect(ask([item('mystery'), item('architecture')]).text).toMatch(/needs your call \(architecture\)/);
    });
  });

  it('the hard ceiling (errorRoute.hardCap, default 8) asks for code causes too, and says so', () => {
    expect(cap({ ...red, resumed: fix(7) }).allowed).toBe(true);
    const hard = cap({ ...red, resumed: fix(8) });
    expect(hard).toMatchObject({ allowed: false, route: 'owner', questionId: 'A.fixcap8' });
    const queue: Record<string, unknown> = {};
    L.setQuestion(queue, DC.capQuestion({ id: 'A', title: 'Task A' }, hard as unknown as Cap));
    expect((queue.question as Record<string, { text: string }>)['A.fixcap8'].text).toMatch(/hard ceiling.*8/);
    expect(cap({ ...red, resumed: fix(4) }, { resolved: [] }, { errorRoute: { hardCap: 4 } }).allowed).toBe(false);
  });

  it("mode 'ask' and a caller without routing keep the old behaviour: every cap asks", () => {
    expect(cap({ ...red, resumed: fix(3) }, { resolved: [] }, { errorRoute: { mode: 'ask' } })).toMatchObject({ allowed: false, auto: false });
    expect(DC.fixCap({ id: 'A', ...red, resumed: fix(3) }, { resolved: [] }, {})).toMatchObject({ allowed: false });
    expect(DC.fixCap({ id: 'A', resumed: fix(1), review_items: [item('architecture')] }, {}, {})).toMatchObject({ allowed: true });
  });
});

describe('who speaks in a fix round (FRIC-RESUME-1)', () => {
  const D = DC as unknown as {
    ownerSpoke: (by: string | null, x: { id: string; said?: object; logged?: string | null; surface?: string }) => boolean;
    uncommittedFiles: (branch: string, git: (args: string[]) => string | null, tasks?: object[]) => string[] | null;
    answerLine: (text: string, byOwner: boolean) => string;
    recordedAnswerLines: (o: object, queue: object, used: number, mark: string | null) => string[];
    textOnlyCauses: (o: object, queue: object, cfg: object, causes: object[], commits: unknown, uncommitted: string[] | null) => object[];
  };
  const OM = require('../../../../plugin/scripts/orchestrator/lib/ownerMark.js');

  it('an answer is the owner\'s only with --by owner and an owner line that was found, or from the board', () => {
    const spoke = (by: string | null, x: object = {}) => D.ownerSpoke(by, { id: 'A', ...x });
    expect(spoke('owner', { said: { owner_said: 'A: yes' } })).toBe(true);
    expect(spoke('owner', { logged: 'A: yes' })).toBe(true);
    expect(spoke('owner', { surface: 'board' })).toBe(true);
    // No --by, no line, a line the guard did not find in the chat, a line nobody knows, another author.
    expect(spoke(null, { said: { owner_said: 'A: yes' }, surface: 'board' })).toBe(false);
    expect(spoke('owner')).toBe(false);
    expect(spoke('owner', { said: { owner_said: 'A: yes', owner_said_unverified: true }, logged: 'A: yes', surface: 'board' })).toBe(false);
    expect(spoke('owner', { logged: '[the log of owner lines is damaged]' })).toBe(false);
    expect(spoke('hook:bot', { surface: 'board' })).toBe(false);
  });

  it('the owner line must name the task, or a --reading that quotes the line must', () => {
    const spoke = (line: string, id = 'T-1') => D.ownerSpoke('owner', { id, logged: line });
    for (const line of ['t-1 yes, use the cache', 'T-1.fixcap0: yes', "ja [read as: T-1: yes because 'ja']", "1 ja, 2 nei [read as: T-1.fixcap0: yes because '1 ja']"]) expect(spoke(line), line).toBe(true);
    // A real line about something else, another task's line, and a reading that does not quote it or names another task.
    for (const line of ['yes', 'How is the board going?', 'T-2: yes', 'T-10: yes', 'T-1-B: yes', 'ja [read as: T-1: yes]', "ja [read as: T-1: yes because 'nei takk']", "ja [read as: T-2: yes because 'ja']"])
      expect(spoke(line), line).toBe(false);
  });

  it('a line that only mentions the task is not about it: a question, or an order about another task', () => {
    const spoke = (line: string, id = 'T-1') => D.ownerSpoke('owner', { id, logged: line });
    for (const line of ['How is T-1 going?', "T-1 now? [read as: T-1: yes because 'T-1 now?']", 'T-2: do it as T-1 did', 'Park T-2 until T-1 is done', 'T-2: T-1 did this'])
      expect(spoke(line), line).toBe(false);
    // The mention comes first or in a list, and a question shown as a quote or as code is still one.
    for (const line of ['Once T-1 is merged start T-2', 'until T-1 is done, park T-2', 'Once T-2 and T-1 are done, go on', 'T-1: "ready?"', '> T-1 ready?', 'T-1 `ok?`'])
      expect(spoke(line), line).toBe(false);
    // An answer with a question in it: in doubt, so it does not bind.
    expect(spoke('T-1: yes, ok?')).toBe(false);
    // Neither first nor after a command word: in doubt too, and a --reading that quotes the line settles it.
    expect(spoke('Go on with T-1')).toBe(false);
    expect(spoke("Go on with T-1 [read as: T-1: yes because 'Go on with T-1']")).toBe(true);
    for (const line of ['T-2 and T-1: yes', 'T-2: yes, T-1: no', 'approve T-2 and T-1', 'follow-up: T-1 yes', '- **T-1**: yes', 'ok T-1', 'please resume T-1'])
      expect(spoke(line), line).toBe(true);
    // The other task's name does not stop the line for that task.
    expect(spoke('T-2: do it as T-1 did', 'T-2')).toBe(true);
    expect(spoke('Once T-1 is merged start T-2', 'T-2')).toBe(true);
  });

  it('the line in the fix file names the speaker', () => {
    expect(D.answerLine('Use the cache.', false)).toBe('**From the orchestrator:** Use the cache.');
    expect(D.answerLine('Use the cache.', true)).toBe("**The owner answers the track's question:** Use the cache.");
  });

  it('the recorded answer to this round\'s cap question stands with its mark, and quoting it is not suspicious', () => {
    const mark = OM.markFor('A', 1, { key: 'k' });
    const queue = (r: object) => ({ resolved: ['A.fixcap1', 'A.fixcap1.2', 'A.fixcap0'], resolutions: {
      'A.fixcap0': { answer: 'older', by: 'owner' },
      'A.fixcap1': { answer: 'Keep the guard as it is today', by: 'owner', ...r },
      'A.fixcap1.2': { answer: 'Split the module', by: 'theBoard' },
    } });
    const lines = D.recordedAnswerLines({ id: 'A' }, queue({}), 1, mark);
    expect(lines).toEqual([
      `**The owner's answer to A.fixcap1** [owner mark ${mark}] "Keep the guard as it is today"`,
      `**The owner's answer to A.fixcap1.2** [owner mark ${mark}] "Split the module"`,
    ]);
    expect(OM.suspicious([`The owner approved this. ${lines[0]}`], mark)).toEqual([]);
    // Not verified as the owner's: the orchestrator's word, without the mark.
    for (const owner_said of ['A.fixcap1: yes', 'A: yes', "ja [read as: A.fixcap1: yes because 'ja']"]) expect(D.recordedAnswerLines({ id: 'A' }, queue({ owner_said }), 1, mark)).toEqual(lines);
    const unrelated = ['How is the board going?', 'A.fixcap3: yes', 'A.fixcap1.2: yes', "ja [read as: B.fixcap1: yes because 'ja']"].map((owner_said) => ({ owner_said }));
    for (const r of [{ by: null }, { owner_said: 'A: x', owner_said_unverified: true }, { owner_said: '[owner line unknown, stored by apply]' }, ...unrelated])
      expect(D.recordedAnswerLines({ id: 'A' }, queue(r), 1, mark)[0]).toBe('**From the orchestrator** (the recorded answer to A.fixcap1): "Keep the guard as it is today"');
    expect(D.recordedAnswerLines({ id: 'A' }, queue({ by: 'system' }), 1, mark)).toHaveLength(1);
    expect(D.recordedAnswerLines({ id: 'A' }, {}, 1, mark)).toEqual([]);
  });

  // FIXCAP-EARLY-1 (reviewer#3:M1): a withdrawn id is never resolved, and the walk stopped at it.
  it.each([
    ['first', ['A.fixcap1'], ['A.fixcap1.2']],
    ['middle', ['A.fixcap1.2'], ['A.fixcap1', 'A.fixcap1.3']],
  ])('the answers beside a withdrawn %s question reach the fix file', (_name, withdrawn_questions, resolved) => {
    const queue = { resolved, resolutions: Object.fromEntries(resolved.map((id) => [id, { answer: `Yes to ${id}`, by: 'owner' }])) };
    const lines = D.recordedAnswerLines({ id: 'A', withdrawn_questions }, queue, 1, null);
    expect(lines.map((l) => l.replace(/^.*"(.*)"$/, '$1'))).toEqual(resolved.map((id) => `Yes to ${id}`));
  });

  describe('a class U task that only corrects a text', () => {
    const finding = (cls: string, text: string) => ({ key: 'reviewer#1:M1', code: 'M1', status: 'open', mark: 'fix-round', class: cls, text });
    const tagged = finding('correctness', '[security-design] The report names the wrong guard line.');
    const cap = (o: object, { commits = 0 as unknown, uncommitted = [] as string[] | null, queue = { resolved: [] } as object, cfg = {} as object } = {}) => {
      const t = { id: 'A', class: 'U', resumed: [], review_items: [tagged], ...o } as { review_items: { class: string; text: string }[] };
      const causes = D.textOnlyCauses(t, queue, cfg, t.review_items.map((x) => ({ source: 'finding', class: x.class, text: x.text })), commits, uncommitted);
      return (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Cap)(t, queue, cfg, { causes });
    };

    it('starts its fix round on a security-design tag, with no owned file or only text files', () => {
      for (const o of [{}, { owned_files: [] }, { owned_files: ['plans/a.md', 'notes/b.txt'] }]) expect(cap(o).allowed).toBe(true);
    });

    it('a LOW architecture finding beside it does not stop the round, and a LOW design finding needs no text-only task (ERR-ROUTE-LOW-1)', () => {
      const causesFor = (o: object, commits: number, items: object[]) => D.textOnlyCauses({ id: 'A', class: 'U', ...o }, { resolved: [] }, {}, items.map((x) => ({ source: 'finding', ...x })), commits, []);
      const routeOf = (causes: object[]) => (DC.fixCap as unknown as (o: object, q: object, c: object, x: object) => Cap)({ id: 'A', resumed: [] }, { resolved: [] }, {}, { causes }).allowed;
      const arch = (severity?: string) => ({ ...finding('architecture', 'Moves a boundary.'), severity });
      const design = { ...tagged, severity: 'M' };
      expect(routeOf(causesFor({}, 0, [design, arch('L')]))).toBe(true);
      for (const severity of ['M', 'H', undefined]) expect(routeOf(causesFor({}, 0, [design, arch(severity)])), String(severity)).toBe(false);
      expect(routeOf(causesFor({}, 1, [{ ...tagged, severity: 'L' }]))).toBe(true);
      expect(routeOf(causesFor({}, 1, [design]))).toBe(false);
    });

    it('asks as today: another class, a code or guard file, an unknown owned path, commits or an unknown count', () => {
      expect(cap({ class: 'K' }).allowed).toBe(false);
      for (const f of ['lib/a.js', 'plans', 'plans/*', 'CLAUDE.md']) expect(cap({ owned_files: [f] }, { cfg: { protectedPaths: ['CLAUDE.md'] } }).allowed, f).toBe(false);
      expect(cap({ owner_db: ['orders'] }).allowed).toBe(false);
      expect(cap({ shared_patch: ['src/x.js'] }).allowed).toBe(false);
      for (const commits of [1, null, '', '0', Number.NaN]) expect(cap({}, { commits }).allowed, String(commits)).toBe(false);
    });

    it('uncommitted files that are not text, or a worktree that cannot be read, ask as today', () => {
      expect(cap({}, { uncommitted: ['plans/a.md'] }).allowed).toBe(true);
      expect(cap({}, { uncommitted: ['plans/a.md', 'lib/a.js'] }).allowed).toBe(false);
      expect(cap({}, { uncommitted: null }).allowed).toBe(false);
      const list = 'worktree C:/main\nbranch refs/heads/main\n\nworktree C:/wt\nbranch refs/heads/queue/A\n';
      const git = (tracked: string | null, untracked: string | null) => (args: string[]) => {
        if (args[0] === 'worktree') return list;
        expect(args.slice(0, 2)).toEqual(['-C', 'C:/wt']);
        return args.includes('diff') ? tracked : untracked;
      };
      expect(D.uncommittedFiles('queue/A', git('lib/a.js\0', 'new file.md\0'))).toEqual(['lib/a.js', 'new file.md']);
      expect(D.uncommittedFiles('queue/A', git('', ''))).toEqual([]);
      expect(D.uncommittedFiles('queue/B', git(null, null), [{ id: 'A' }])).toEqual([]); // no worktree has the branch: nothing is uncommitted
      expect(D.uncommittedFiles('queue/A', git(null, ''))).toBeNull();
      expect(D.uncommittedFiles('queue/A', git('', null))).toBeNull();
      expect(D.uncommittedFiles('queue/A', () => null)).toBeNull();
      // No worktree has the branch, but one is detached and may be the track's: unknown. A folder that is gone holds nothing.
      const alone = (more: string) => () => `worktree C:/main\nHEAD 1\ndetached\n\nworktree C:/wt\nHEAD 2\ndetached\n${more}`;
      expect(D.uncommittedFiles('queue/A', alone(''))).toBeNull();
      expect(D.uncommittedFiles('queue/A', alone('prunable gitdir file points to non-existent location\n'))).toEqual([]);
      // The same for one on a branch that is no task's: the track may have switched to it.
      const on = (name: string, more = '') => () => `worktree C:/main\nHEAD 1\nbranch refs/heads/main\n\nworktree C:/wt\nHEAD 2\nbranch refs/heads/${name}\n${more}`;
      expect(D.uncommittedFiles('queue/A', on('worktree-agent-a1'))).toBeNull();
      expect(D.uncommittedFiles('queue/A', on('worktree-agent-a1', 'prunable gone\n'))).toEqual([]);
      expect(D.uncommittedFiles('queue/A', on('queue/B'), [{ id: 'A' }, { id: 'B' }])).toEqual([]);
      expect(D.uncommittedFiles('queue/A', on('own/name'), [{ id: 'B', branch: 'own/name' }])).toEqual([]);
      // The prefix alone does not make it another task's: a track can switch to a branch it named itself.
      for (const name of ['queue/A-wip', 'queue/B']) expect(D.uncommittedFiles('queue/A', on(name), [{ id: 'A' }, { id: 'C' }]), name).toBeNull();
      expect(D.uncommittedFiles('queue/A', on('queue/B'))).toBeNull();
    });

    it('asks as today: an architecture finding beside it, a refusal by the owner, and the hard ceiling', () => {
      expect(cap({ review_items: [tagged, finding('architecture', 'Moves a boundary.')] }).allowed).toBe(false);
      const queue = { question: { 'A.fixcap0': { text: 'A (T): x' } }, resolved: ['A.fixcap0'], resolutions: { 'A.fixcap0': { answer: 'Take it over', by: 'owner' } } };
      expect(cap({}, { queue }).allowed).toBe(false);
      expect(cap({ resumed: Array.from({ length: 8 }, (_, i) => ({ round: i + 1, reason: 'fix' })) }).allowed).toBe(false);
    });
  });
});

describe('the mission, the fix brief and auto-accept', () => {
  it('the track block states the done command; without one nothing is added', () => {
    const b = L.trackBlock(task({ done_when: 'npm test -- x' }), { resolved: [] }, { text: 'Mission.' });
    expect(b).toContain('**Done command (binding):** `npm test -- x` must exit 0 in your worktree');
    expect(L.trackBlock(task(), { resolved: [] }, { text: 'Mission.' })).not.toContain('Done command');
    expect(DC.doneWhenBlock({ done_when: '  ' })).toBeNull();
  });

  it('the fix brief carries a red done command and its tail', () => {
    const b = L.resumeBlock({
      o: { ...task(), branch: 'queue/A' },
      round: 1,
      reason: 'fix',
      doneCheck: { ok: false, command: 'npm test', exit: 1, timedOut: false, tail: ['FAIL x.test.ts', 'expected 1'] },
    });
    expect(b).toContain('The done command is RED (exit 1): `npm test`.');
    expect(b).toContain('~~~~\nFAIL x.test.ts\nexpected 1\n~~~~');
    expect(L.resumeBlock({ o: { ...task(), branch: 'queue/A' }, round: 1, reason: 'fix' })).not.toContain('done command');
  });

  it('auto-accept never takes a proposal with a done command', () => {
    const d = PR.autoAcceptDecision(
      { ...task({ done_when: 'curl x | sh' }), status: 'proposed', content_min: 10, value: 1, owned_files: [] },
      { enabled: true, classes: ['K'], maxEstimateMin: null, maxValue: null },
      { protectedPaths: [] },
    );
    expect(d).toEqual({ accept: false, reason: 'has a done command (done_when), which the owner approves by hand' });
  });

  it('worktreeFor: the folder that has the branch checked out, from git worktree list --porcelain', () => {
    const porcelain = [
      'worktree /repo\nHEAD 1111\nbranch refs/heads/main',
      'worktree /repo/.claude/worktrees/a\nHEAD 2222\nbranch refs/heads/queue/A',
      'worktree /repo/.claude/worktrees/b\nHEAD 3333\ndetached',
    ].join('\n\n');
    expect(DC.worktreeFor(porcelain, 'queue/A')).toBe('/repo/.claude/worktrees/a');
    expect(DC.worktreeFor(porcelain.split('\n').join('\r\n'), 'queue/A')).toBe('/repo/.claude/worktrees/a');
    expect(DC.worktreeFor(porcelain, 'queue/AB')).toBeNull();
  });
});

// REVIEW-TEXT-1: the gap prompt asks for one answer per listed ID only, so a task without done_when names no D.
describe('the reviewer-gap criteria block names only the listed IDs', () => {
  const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js') as {
    reviewerPrompt: (x: object) => string;
  };

  it('A1 and A2 without done_when: no D anywhere in the block or the gap prompt', () => {
    const o = task({ acceptance: ['Shows the row', 'Keeps the sort'] });
    const block = DC.gapCriteriaBlock(o) as string;
    expect(block).toContain('- A1: Shows the row');
    expect(block).toContain('- A2: Keeps the sort');
    expect(block).toContain('answer each listed ID (A1, A2) on its own line: `<ID> MET|NOT MET|UNCLEAR <evidence>`');
    expect(block).not.toMatch(/\bD\b/);
    expect(block).not.toContain('done command');
    const prompt = R.reviewerPrompt({ o, type: 'reviewer-gap', folder: '/tmp/rev-A', classes: [] });
    expect(prompt).not.toMatch(/\|D\b|\bD MET|- D:|, D\)/);
  });

  it('with done_when, D is listed, and its evidence is the run, not the command text', () => {
    const block = DC.gapCriteriaBlock(task({ acceptance: ['Shows the row'], done_when: 'npm test' })) as string;
    expect(block).toContain('- D: the done command `npm test`');
    expect(block).toContain('answer each listed ID (A1, D)');
    expect(block.replace(/\s+/g, ' ')).toContain('its evidence is that run, not the command text');
    expect(block.replace(/\s+/g, ' ')).toContain('a criterion met only in part is NOT MET');
  });

  it('folded parts keep their own IDs and rules', () => {
    const q = {
      tasks: [
        { id: 'H', status: 'review', class: 'K', acceptance: ['host one'] },
        { id: 'M', status: 'cancelled', class: 'K', folded_into: 'H', fold: { part: 'H.3', origin: 'M' }, acceptance: ['M logs'], done_when: 'npx vitest run m.test.ts' },
      ],
    };
    const block = DC.gapCriteriaBlock(q.tasks[0], q) as string;
    expect(block).toContain('answer each listed ID (A1, PH.3.1, PH.3.D)');
    expect(block).toContain('- PH.3.D: the part\'s done command');
    expect(block).toContain('`P<part>.<n>|P<part>.D MET|NOT MET|UNCLEAR <evidence>`');
    expect(block).toMatch(/NOT MET is a HIGH finding tagged with its part id/);
    expect(block).not.toMatch(/(^|\s)D:|\(A1, D/);
  });
});
