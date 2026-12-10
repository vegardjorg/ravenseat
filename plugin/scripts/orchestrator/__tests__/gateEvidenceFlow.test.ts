// =============================================================
// gateEvidenceFlow.test.ts: owner decision B2 through the real CLI. receive and merge run the gates themselves and
// confirm the owner rows a task relies on against the owner log; gateEvidence.mode external and off change that.
//
// Locks: (1) own: merge does not believe a green gate_check written into queue.json; the trusted evidence on the tip
// decides, and a red one stops the merge before any step; (2) own: merge runs the quick gates itself when there is no
// evidence for the tip, and runs nothing when receive already did on the same tip and setup (no double run); (3) off:
// a track that says gates=OK is taken at its word at receive and merge; without that claim receive still runs them;
// (4) own: an owner row in queue.json that no ravenseat write recorded (a forged answer or edit) stops receive and merge,
// nothing changed; `ravenseat owner-log accept <id> --by owner` lets it go on; off does not check; the first use takes
// the rows there are as the baseline; (5) external: `gates.mjs --full` in the main checkout counts a green CI run of the
// listed checks on exactly the same commit as the full gate and runs nothing, runs locally otherwise, and says so when
// the list is empty; own never asks GitHub.
// Runs queue.mjs and gates.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT), an injected merge runner
// (QUEUE_MERGE_RUNNING) and a fake gh (QUEUE_CI_GH). Never the main repo, the real queue or GitHub.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { copyRepo } from './fixtures/gitTemplate';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = Record<string, unknown> & { tasks: Task[]; changelog?: Record<string, unknown>[] };

const ROOT = path.resolve(__dirname, '..', '..', '..');
const ORCH = path.join(ROOT, 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const RES_NO_GATES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=0 edge=-';
// Green only where lib/OK.ts exists (the track adds it); red otherwise.
const GATE = `node -e "process.exit(require('fs').existsSync('lib/OK.ts')?0:1)"`;

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function project(config: Record<string, unknown>) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-b2-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // SPD-4: a copy of a per-worker template (develop with README.md, queue/A with lib/A.ts) instead of init + 5 git calls.
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts', 'lib/OK.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  // The base gate is off: its check of the base branch (no lib/OK.ts there) is red by design here, and is not what is tested.
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, baseGate: { enabled: false }, ...config }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  // The merge runner: the merge step merges for real (merge checks the tip is in base), every step is logged.
  const steps = path.join(folder, 'steps.log');
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      'export default (x) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, x.step + '\\n');`,
      "  if (x.step === 'merge') spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
      "  return { code: 0, out: '' };",
      '};',
      '',
    ].join('\n'),
  );
  // TSP-1: a clean env (no QUEUE_* or RAVENSEAT_* of a gate run this test may run inside) and a time limit on every spawn.
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: runner,
  });
  const run = (...args: string[]) => {
    const r = runNode(path.join(ORCH, 'queue.mjs'), args, { env, cwd: folder });
    return { code: r.code, out: r.timedOut ? r.out : r.stdout, error: r.stderr };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
  const setQueue = (q: Queue) => fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(q));
  const find = () => queue().tasks[0];
  let n = 0;
  const report = (dir: string, text: string) => {
    fs.mkdirSync(path.join(scratch, dir), { recursive: true });
    const f = path.join(scratch, dir, 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60 * ++n;
    fs.utimesSync(f, later, later);
  };
  const stepsRun = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').split('\n').filter(Boolean) : []);
  const tip = () => g(['rev-parse', 'queue/A']);
  const commitOk = () => {
    fs.writeFileSync(path.join(worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    g(['add', '--', 'lib/OK.ts'], worktree);
    g(['commit', '-q', '-m', 'feat: ok'], worktree);
  };
  return { folder, repo, worktree, scratch, g, run, queue, setQueue, find, report, stepsRun, tip, commitOk };
}

describe('gateEvidence.mode own (the default)', () => {
  it('merge does not believe a green gate_check written into queue.json', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(1); // red: a fix round
    // The forgery: the record receive wrote, turned green by hand, and the blocker closed.
    const q = p.queue();
    q.tasks[0].gate_check = { ok: true, kind: 'quick', tip: p.tip(), at: new Date().toISOString(), ran: true };
    q.tasks[0].blocks = [];
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(1);
    expect(r.error).toContain('The quick gates were red on this exact commit');
    expect(p.stepsRun()).toEqual([]);
  });

  it('merge runs the quick gates itself when there is no evidence for the tip', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(0);
    // The evidence store is gone (or never had this tip): the record in queue.json is not enough.
    fs.rmSync(path.join(p.folder, 'gate-evidence.json'));
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.error).toBe('');
    expect(r.out).toContain('GATES (merge) for A');
    expect(r.code).toBe(0);
    expect(p.stepsRun()).toContain('merge');
  });

  it('no double run: merge reuses the evidence receive recorded on the same tip and setup', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').out).toContain('GATES (receive) for A');
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run at [^)]*\); not run again\./);
    expect(r.out).not.toContain('GATES (');
    expect(p.stepsRun()).toContain('merge');
  });

  it('a red quick gate found at merge stops it before any step, with the record in the queue', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(1);
    fs.rmSync(path.join(p.folder, 'gate-evidence.json'));
    const q = p.queue();
    delete q.tasks[0].gate_check;
    q.tasks[0].blocks = [];
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toContain('GATES (merge) for A');
    expect(r.code).toBe(1);
    expect(r.error).toContain('STOP: A is not merged');
    expect(p.stepsRun()).toEqual([]);
    expect(p.find().gate_check).toMatchObject({ ok: false, tip: p.tip() });
  });
});

describe('gateEvidence.mode own and the base gate', () => {
  it('a red base stops the merge first (exit 9); the track\'s own gate run waits until the base is settled', () => {
    // GATE is red on the base branch (no lib/OK.ts there), so the base gate's check before the merge is red.
    const p = project({ gates: { quick: [GATE] }, baseGate: { enabled: true } });
    p.commitOk();
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(9);
    expect(r.out).toContain('BASE RED');
    expect(r.out).not.toContain('GATES (merge)');
    expect(p.stepsRun()).toEqual([]);
  });
});

describe('gateEvidence.mode off', () => {
  it('the track\'s gates=OK is taken at its word at receive and merge; without the claim receive runs them', () => {
    const p = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('GATES (receive)');
    expect(r.out).toContain('gateEvidence.mode off');
    expect(p.find()).toMatchObject({ status: 'review', gate_check: { ok: true, ran: false, source: 'track', tip: p.tip() } });
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(0);
    expect(m.out).not.toContain('GATES (');
    expect(p.stepsRun()).toContain('merge');

    const p2 = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p2.report('A', `${RES_NO_GATES}\n\n# Report A\n`);
    const r2 = p2.run('receive', 'A');
    expect(r2.out).toContain('GATES (receive) for A');
    expect(r2.code).toBe(1);
  });
});

describe('the done command at merge (B2 follow-up): done_check in queue.json is no evidence under own', () => {
  // Green only where lib/OK.ts exists (the track adds it), red otherwise, like GATE.
  const DONE = `node -e "process.exit(require('fs').existsSync('lib/OK.ts')?0:3)"`;
  /** The task waits for its merge with a done command, and a green done_check for its exact tip written into queue.json. */
  const forged = (p: ReturnType<typeof project>) => {
    const q = p.queue();
    Object.assign(q.tasks[0], {
      status: 'review',
      done_when: DONE,
      done_check: { ok: true, exit: 0, command: DONE, tip: p.tip(), step: 'receive', at: new Date().toISOString() },
    });
    p.setQueue(q);
  };

  it('own: a green done_check written into queue.json does not skip the done command; it runs and stops the merge', () => {
    const p = project({});
    forged(p);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toContain('DONE COMMAND (merge) for A');
    expect(r.out).not.toContain('not run again');
    expect(r.code).not.toBe(0);
    expect(p.stepsRun()).toEqual([]);
    expect(p.find().done_check).toMatchObject({ ok: false, step: 'merge' });
  });

  it("own: no double run: merge reuses the green run receive recorded in ravenseat's own evidence, and only that", () => {
    const p = project({});
    p.commitOk();
    const q = p.queue();
    q.tasks[0].done_when = DONE;
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const rc = p.run('receive', 'A');
    expect(rc.code, rc.error).toBe(0);
    expect(rc.out).toContain('Done command GREEN');
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Done command green at [0-9a-f]{12} \(receive, ravenseat's own run at [^)]*\); not run again\./);
    expect(r.out).not.toContain('DONE COMMAND (merge)');

    // The same receive, then the own evidence is gone: the record in queue.json alone is not enough.
    const p2 = project({});
    p2.commitOk();
    const q2 = p2.queue();
    q2.tasks[0].done_when = DONE;
    p2.setQueue(q2);
    p2.report('A', `${RES}\n\n# Report A\n`);
    expect(p2.run('receive', 'A').code).toBe(0);
    fs.rmSync(path.join(p2.folder, 'gate-evidence.json'));
    const r2 = p2.run('merge', 'A', '--without-fill');
    expect(r2.out).toContain('DONE COMMAND (merge) for A');
    expect(r2.code, r2.error).toBe(0);
  });

  it('doneCheck.enabled false: a red done command runs neither at receive nor at merge (off switch)', () => {
    const p = project({ doneCheck: { enabled: false } });
    // No lib/OK.ts on the branch: the command would be red. Receive and merge must not run it.
    const q = p.queue();
    q.tasks[0].done_when = DONE;
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const rc = p.run('receive', 'A');
    expect(rc.out).not.toContain('DONE COMMAND');
    expect(rc.out).toContain('doneCheck.enabled is off');
    const m = p.run('merge', 'A', '--without-fill', '--force-red-gate');
    expect(m.out).not.toContain('DONE COMMAND');
    expect(p.find().done_check).toBeUndefined();
  });

  it('off: the old rule, a green done_check on the same tip and command skips the run', () => {
    const p = project({ gateEvidence: { mode: 'off' } });
    forged(p);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.out).toMatch(/Done command green at [0-9a-f]{12} \(receive, [^)]*\); not run again\./);
    expect(r.out).not.toContain('DONE COMMAND (merge)');
    expect(r.code, r.error).toBe(0);
  });
});

describe('owner rows against the owner log', () => {
  /** A changelog entry by the owner that widens A's files, written straight into queue.json. */
  const forge = (q: Queue) => {
    const nr = (q.changelog ?? []).reduce((m, e) => Math.max(m, Number(e.nr) || 0), 0) + 1;
    q.changelog = [
      ...(q.changelog ?? []),
      { nr, at: new Date().toISOString(), by: 'owner', action: 'edit', changes: [{ id: 'A', field: 'owned_files', before: ['lib/A.ts'], after: ['lib/A.ts', '.claude/'] }] },
    ];
    return nr;
  };

  it('own: a forged owner row stops receive and merge; accept lets it go on; an owner row made with the CLI never stops', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    // A real owner edit through the CLI: recorded, never a stop.
    expect(p.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q = p.queue();
    const nr = forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toContain(`changelog #${nr} (edit by owner)`);
    expect(r.error).toContain('owner-log accept A --by owner');
    expect(r.error).toContain('Nothing changed');
    expect(r.error).not.toContain(`changelog #${nr - 1} `);
    expect(p.find().status).toBe('running');
    expect(r.out).not.toContain('GATES (receive)');

    // merge too (a task already in review whose row was forged after receive).
    const m = p.run('merge', 'A', '--without-fill', '--force');
    expect(m.code).toBe(1);
    expect(m.error).toContain(`changelog #${nr} (edit by owner)`);
    expect(p.stepsRun()).toEqual([]);

    // The owner says it was theirs.
    const acc = p.run('owner-log', 'accept', 'A', '--by', 'owner');
    expect(acc.error).toBe('');
    expect(acc.code).toBe(0);
    expect(p.run('receive', 'A').code).toBe(0);
  });

  it('accept needs --by owner; the list command shows the rows and changes nothing', () => {
    const p = project({});
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    // The first use is the baseline: what is there now is accepted.
    expect(p.run('owner-log', 'A').out).toMatch(/no owner row of A is missing|every owner row of A/i);
    const q2 = p.queue();
    const nr = forge(q2);
    p.setQueue(q2);
    const show = p.run('owner-log', 'A');
    expect(show.code).toBe(0);
    expect(show.out).toContain(`changelog #${nr} (edit by owner)`);
    const no = p.run('owner-log', 'accept', 'A');
    expect(no.code).toBe(1);
    expect(no.error).toContain('--by owner');
  });

  it('the first use takes the rows there are as the baseline; off does not check', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(fs.existsSync(path.join(p.folder, 'owner-log.json'))).toBe(true);

    const off = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    off.commitOk();
    expect(off.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q2 = off.queue();
    forge(q2);
    off.setQueue(q2);
    off.report('A', `${RES}\n\n# Report A\n`);
    expect(off.run('receive', 'A').code).toBe(0);
  });

  it('ownerLog.check false: a forged owner row stops neither receive nor merge, and the gates still run (off switch)', () => {
    const p = project({ gates: { quick: [GATE] }, ownerLog: { check: false } });
    p.commitOk();
    expect(p.run('edit', 'A', '--json', JSON.stringify({ value: 6 }), '--by', 'owner').code).toBe(0);
    const q = p.queue();
    forge(q);
    p.setQueue(q);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    // Unlike gateEvidence.mode off, receive still runs the quick gates itself.
    expect(r.out).toContain('GATES (receive)');
    const m = p.run('merge', 'A', '--without-fill', '--force');
    expect(m.error).not.toContain('edit by owner');
  });
});

describe('gateEvidence.mode external: gates.mjs --full', () => {
  function main(config: Record<string, unknown>) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-b2-ext-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    copyRepo(repo, { branch: 'main', files: { 'README.md': 'start\n' }, message: 'start' });
    // The full gate leaves a marker, so the test sees whether it ran here.
    const FULL = `node -e "require('fs').writeFileSync('ran-full.txt','x')"`;
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [FULL] }, ...config }));
    const state = path.join(folder, 'gh-state.json');
    const calls = path.join(folder, 'gh-calls.log');
    const gh = path.join(folder, 'gh.mjs');
    fs.writeFileSync(
      gh,
      [
        "import fs from 'node:fs';",
        'export default (args) => {',
        `  fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');`,
        `  const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));`,
        "  if (args[0] === 'run' && args[1] === 'list') return { code: 0, out: JSON.stringify(s.runs) };",
        "  return { code: 1, out: 'unknown gh call' };",
        '};',
        '',
      ].join('\n'),
    );
    const env = cleanEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: repo,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_CI_GH: gh,
    });
    const sha = g(['rev-parse', 'HEAD']);
    const setRuns = (runs: unknown[]) => fs.writeFileSync(state, JSON.stringify({ runs }));
    setRuns([]);
    const full = () => {
      fs.rmSync(path.join(repo, 'ran-full.txt'), { force: true });
      const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full'], { env, cwd: repo });
      return { code: r.code, out: r.out, ranHere: fs.existsSync(path.join(repo, 'ran-full.txt')) };
    };
    const evidence = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
      } catch {
        return [];
      }
    };
    const ghCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : []);
    return { folder, sha, setRuns, full, evidence, ghCalls };
  }
  const green = (sha: string, name = 'ci') => ({ databaseId: 7, workflowName: name, name, status: 'completed', conclusion: 'success', headSha: sha });

  it('a green listed check on exactly this commit is the full gate: nothing runs here', () => {
    const p = main({ gateEvidence: { mode: 'external', external: ['ci'] } });
    p.setRuns([green(p.sha)]);
    const r = p.full();
    expect(r.code).toBe(0);
    expect(r.ranHere).toBe(false);
    expect(r.out).toContain('EXTERNAL CI GREEN');
    expect(p.evidence().at(-1)).toMatchObject({ sha: p.sha, kind: 'full', ok: true, runner: 'external-ci', external_checks: ['ci'] });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GE = require('../lib/gateEvidence.js');
    const cfg = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.config.json'), 'utf8'));
    expect(GE.fullGateVerdict({ folder: p.folder, sha: p.sha, cfg })).toBe('green');
    expect(GE.fullGateVerdict({ folder: p.folder, sha: p.sha, cfg: { ...cfg, gateEvidence: { mode: 'own', external: ['ci'] } } })).toBe('missing');
  });

  it('another commit, a red run or an unlisted name: the full gate runs here', () => {
    const p = main({ gateEvidence: { mode: 'external', external: ['ci'] } });
    p.setRuns([green('c'.repeat(40))]);
    const r = p.full();
    expect(r.ranHere).toBe(true);
    expect(r.out).toContain('EXTERNAL CI:');
    p.setRuns([{ ...green(p.sha), conclusion: 'failure' }]);
    expect(p.full().ranHere).toBe(true);
    p.setRuns([green(p.sha, 'lint')]);
    expect(p.full().ranHere).toBe(true);
  });

  it('an empty list counts nothing and says so; own never asks GitHub', () => {
    const p = main({ gateEvidence: { mode: 'external', external: [] } });
    p.setRuns([green(p.sha)]);
    const r = p.full();
    expect(r.ranHere).toBe(true);
    expect(r.out).toMatch(/gateEvidence\.external is empty/);
    expect(p.ghCalls()).toEqual([]);
    const own = main({});
    own.setRuns([green(own.sha)]);
    expect(own.full().ranHere).toBe(true);
    expect(own.ghCalls()).toEqual([]);
  });
});

// GN-1 fix round (L1): a gate command that runs gates.mjs again on the SAME store must not wait for the evidence lock its
// parent holds (the lock has no deadline, so a wait lasts until the parent's time budget). The nested run finds the
// store as a user's would: the scrubbed gate env drops every QUEUE_* location, so the config and data folder sit in the repo.
// GQ-1 (incident 07.12): inside a real evidence gate this test's own gates.mjs (in a worktree of Ravenseat's repo) used the
// REAL project's store and lock (lib/projectRoot.js read the plugin checkout as a vendored install) and waited 47 min for
// the lock its own grandparent held. Now: the run mark (RAVENSEAT_GATE_PARENT) survives a script that drops every QUEUE_*
// variable, a nested run on a store an ancestor holds never waits and records nothing (it says so), and the outer run's
// store stays untouched, so the outer run is green and not tampered.
describe('the evidence lock and a nested run on the same store', () => {
  /** A temporary main checkout whose full gate is `full`; the store in data/ of the repo. */
  function nestedRepo(full: (orchGates: string, folder: string) => string) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gn1-nested-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gates: { quick: ['node -e "0"'], full: [full(path.join(ORCH, 'gates.mjs'), folder)], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    const sha = g(['rev-parse', 'HEAD']);
    // Hermetic: no queue variable and no run mark (RAVENSEAT_*) of a gate run this test itself may run inside.
    const env = cleanEnv();
    const outer = () => {
      // The outer run in the main checkout records evidence, so it holds the store's lock while its command runs.
      // TSP-1: the spawn has its own limit (90 s, under the test's 120 s): vitest's limit cannot fire while spawnSync blocks.
      const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--timeout-sec', '60'], { env, cwd: repo });
      return { ms: r.ms, code: r.code, out: r.out };
    };
    const entries = () => JSON.parse(fs.readFileSync(path.join(repo, 'data', 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    return { folder, repo, sha, outer, entries, nestedOut: () => fs.readFileSync(path.join(folder, 'nested.txt'), 'utf8') };
  }

  it('the nested gates.mjs skips its parent\'s lock, records nothing and says so; the outer run stays green', () => {
    const p = nestedRepo((gates, folder) => `node "${gates}" --quick > "${path.join(folder, 'nested.txt')}" 2>&1`);
    const r = p.outer();
    // Well under the 60 s budget: a nested run waiting for its parent's lock would sit there until the budget kills it.
    expect(r.ms, r.out).toBeLessThan(45_000);
    expect(r.out).not.toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(p.nestedOut()).toMatch(/NESTED: this run is inside gate run pid \d+.*records no evidence/);
    expect(r.code, r.out).toBe(0);
    expect(p.entries().find((e) => e.kind === 'quick')).toBeUndefined();
    expect(p.entries().at(-1), r.out).toMatchObject({ sha: p.sha, kind: 'full', ok: true });
  }, 120_000);

  it('also when the gate command drops every QUEUE_* variable before it runs gates.mjs again', () => {
    const p = nestedRepo((gates, folder) => {
      const script = path.join(folder, 'strip.js');
      fs.writeFileSync(
        script,
        [
          "const { spawnSync } = require('child_process');",
          'const env = {};',
          "for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('QUEUE_')) env[k] = v;",
          "const r = spawnSync(process.execPath, [process.argv[2], '--quick'], { env, encoding: 'utf8' });",
          "require('fs').writeFileSync(process.argv[3], (r.stdout || '') + (r.stderr || ''));",
          'process.exit(r.status == null ? 1 : r.status);',
        ].join('\n'),
      );
      return `node "${script}" "${gates}" "${path.join(folder, 'nested.txt')}"`;
    });
    const r = p.outer();
    expect(r.ms, r.out).toBeLessThan(45_000);
    expect(p.nestedOut()).toMatch(/NESTED: .*records no evidence/);
    expect(p.nestedOut()).not.toMatch(/EVIDENCE: another gate run/);
    expect(r.code, r.out).toBe(0);
    expect(p.entries().at(-1), r.out).toMatchObject({ sha: p.sha, kind: 'full', ok: true });
  }, 120_000);
});

// LH-T2 (lock and hang audit 07.12). LH-1: a heavy run waiting for its project's evidence lock must not hold a machine
// gate slot meanwhile (one slow project froze every gate on the machine): it takes its slot, tries the lock once, and
// gives the slot back while it waits.
// LH-2: the lock holder beats like a slot holder and declares no age ceiling, so a live run is never taken over.
describe('LH-T2: no gate slot is held while waiting for the evidence lock, and the lock has a heartbeat', () => {
  function lockRepo(full: string, gateQueue: Record<string, unknown> = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lht2-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gateQueue, gates: { quick: ['node -e "0"'], full: [full], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    // The last full run took 500 s, so this one is heavy and needs a gate slot.
    const timeLog = path.join(folder, 'times.jsonl');
    fs.writeFileSync(timeLog, `${JSON.stringify({ event: 'gate', kind: 'full', duration_s: 500 })}\n`);
    const queueRoot = path.join(folder, 'gq');
    const lock = path.join(repo, 'data', 'gate-evidence.json.lock');
    return { folder, repo, timeLog, queueRoot, lock };
  }

  it('LH-1: while it waits for the evidence lock a live run holds, the run holds no gate slot; it ends NOT COMPLETED', async () => {
    const p = lockRepo('node -e "0"', { maxWaitMin: 0.1 });
    // A live foreign holder of the lock (this test process), beating.
    const slotDir = path.join(p.lock, 'slot-0');
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, 'holder.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString(), kind: 'full', project: 'x', beatSec: 30, staleSec: 300 }));
    const env = cleanEnv({ QUEUE_TIME_LOG: p.timeLog, QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: p.queueRoot });
    const child = spawn(process.execPath, [path.join(ORCH, 'gates.mjs'), '--full', '--timeout-sec', '60'], { cwd: p.repo, env, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    let sawSlot = false;
    const watch = setInterval(() => {
      // From the moment the run says it waits for the lock, it must hold no slot.
      if (out.includes('EVIDENCE: another gate run')) try {
        const h = JSON.parse(fs.readFileSync(path.join(p.queueRoot, 'slot-0', 'holder.json'), 'utf8'));
        if (h.pid === child.pid) sawSlot = true;
      } catch {
        /* no slot held */
      }
      // Keep the fixture holder beating.
      const t = Date.now() / 1000;
      fs.utimesSync(path.join(slotDir, 'holder.json'), t, t);
    }, 50);
    const killer = setTimeout(() => child.kill(), 60_000);
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearInterval(watch);
    clearTimeout(killer);
    expect(out).toMatch(/gives its slot back while it waits for the lock/);
    expect(out).toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(out).toMatch(/NOT COMPLETED: waited \d+ min for the evidence lock of this project/);
    expect(code, out).toBe(3);
    expect(sawSlot, out).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(slotDir, 'holder.json'), 'utf8')).pid).toBe(process.pid);
  }, 120_000);

  it('LH-2: the run that holds the evidence lock declares a heartbeat and a ceiling from its budget, and beats', () => {
    const copy = path.join(os.tmpdir(), `lht2-holder-${process.pid}-${Date.now()}.json`);
    temporary.push(copy);
    const lockFile = (repo: string) => path.join(repo, 'data', 'gate-evidence.json.lock', 'slot-0', 'holder.json');
    const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lht2-h-'));
    temporary.push(holder);
    const script = path.join(holder, 'copy.js');
    fs.writeFileSync(script, "const fs = require('fs'); fs.copyFileSync(process.argv[2], process.argv[3]);\n");
    const p = lockRepo('x');
    const cfg = JSON.parse(fs.readFileSync(path.join(p.repo, 'queue.config.json'), 'utf8'));
    cfg.gates.full = [`node "${script}" "${lockFile(p.repo)}" "${copy}"`];
    fs.writeFileSync(path.join(p.repo, 'queue.config.json'), JSON.stringify(cfg));
    execFileSync('git', ['-C', p.repo, ...ID, 'commit', '-q', '-am', 'gate'], { stdio: 'ignore', env: cleanEnv() });
    const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--timeout-sec', '60'], { env: cleanEnv(), cwd: p.repo });
    expect(r.code, r.out).toBe(0);
    // LH-T2c: the ceiling comes from the budget, 3 x 60 s + 600 s (no longer ceilingSec 0 for a run with a budget).
    expect(JSON.parse(fs.readFileSync(copy, 'utf8'))).toMatchObject({ beatSec: 30, staleSec: 300, ceilingSec: 780 });
    expect(fs.existsSync(path.join(p.lock, 'slot-0')), r.out).toBe(false);
  }, 120_000);
});

// TSP-1 (incident 07.12): the spawn helper every gates.mjs/queue.mjs run above goes through. A child that never ends must not
// block the vitest worker past its own limit (vitest's limit cannot fire while spawnSync blocks), and a child must not see the
// calling gate run's QUEUE_* locations or RAVENSEAT_* run state.
describe('runNode: a time limit and a clean environment for a nested run', () => {
  it('a child that does not end is stopped at the limit and says so', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runnode-'));
    temporary.push(folder);
    const script = path.join(folder, 'hang.js');
    // Ends by itself after 20 s, so the test stays bounded even without a limit (then it is red: 20 s, not stopped).
    fs.writeFileSync(script, "process.stdout.write('started\\n'); setTimeout(() => {}, 20000);\n");
    const r = runNode(script, [], { timeoutMs: 1500 });
    expect(r.timedOut, r.out).toBe(true);
    expect(r.ms, r.out).toBeLessThan(10_000);
    expect(r.out).toContain('started');
    expect(r.out).toMatch(/TIMEOUT: hang\.js stopped after \d+ s \(limit 2 s\)/);
  }, 30_000);

  it('the child sees no QUEUE_* or RAVENSEAT_* of the calling run, QUEUE_GATE_QUEUE=off, and the values the test sets', () => {
    const from = {
      PATH: 'x',
      QUEUE_FOLDER: 'C:/real/queue',
      queue_root: 'C:/real',
      RAVENSEAT_GATE_PARENT: '4242',
      RAVENSEAT_TRACK: 'REAL-1',
      RAVENSEAT_HIDE_WINDOWS: 'off',
    } as NodeJS.ProcessEnv;
    expect(cleanEnv({ QUEUE_ROOT: 'C:/tmp/x', PATH: undefined }, from)).toEqual({
      QUEUE_GATE_QUEUE: 'off',
      QUEUE_ROOT: 'C:/tmp/x',
      RAVENSEAT_HIDE_WINDOWS: 'off',
    });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runnode-'));
    temporary.push(folder);
    const script = path.join(folder, 'env.js');
    fs.writeFileSync(
      script,
      "process.stdout.write(Object.keys(process.env).filter((k) => /^(QUEUE|RAVENSEAT)_/i.test(k) && k !== 'RAVENSEAT_HIDE_WINDOWS').sort().join(','));\n",
    );
    const env = cleanEnv({ QUEUE_ROOT: folder }, { ...process.env, RAVENSEAT_GATE_PARENT: '4242', QUEUE_SESSION: 's' });
    const r = runNode(script, [], { env, timeoutMs: 30_000 });
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toBe('QUEUE_GATE_QUEUE,QUEUE_ROOT');
  }, 60_000);
});
