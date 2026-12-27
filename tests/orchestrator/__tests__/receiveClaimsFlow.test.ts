// =============================================================
// receiveClaimsFlow.test.ts: the wiring of RA-1 (claimLines) and LN-2 (fixRoundLines) in `ravenseat receive`, end to
// end against a temporary queue and git repo (as queueGateEvidence.test.ts; never the main repo or the real queue).
//
// Locks: (1) the claims read only the track's own commits (BASE..branch): a test file another track merged to the base
//   after the fork gives no "adds or changes tests" line; (2) receive's own gate run (gates.mjs --evidence) writes its
//   time log row with evidence: true, so a second receive still warns on gates=OK; (3) a fix round after the base was
//   merged into the branch is checked without the base's changes: no drift line for the base's files, and the gate part
//   stays (green here, so no gate line); (4) a fix round with a clean delta gives the finding-files line only
//   when neither a finding's file nor its key in a commit message shows the fix; (5) draft-result passes the bonus lines;
//   (6) draft-result in a track's worktree writes only that track's own result (DRAFT-OWN-1).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { cleanEnvNoGit, runNode } from './helpers/runNode';
import { reviewersReported } from './helpers/reviewerReport';
import { seedQueue } from './helpers/seedQueue';

type Task = Record<string, unknown> & { id: string; status: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const GATE = 'node -e "process.exit(0)"';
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

/** One turn of the event loop between the blocking runs of a long test (__tests__/yieldBetweenTests.setup.mjs has the why). */
const step = () => new Promise((resolve) => setImmediate(resolve));
const loopTurn = () => step().then(step);

/** A temporary queue with the running task A (its branch has one commit) and a base commit made after the fork. */
function setup(extra: Record<string, unknown> = {}) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-claims-flow-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  const wt = path.join(folder, 'wt-A');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  g(['branch', 'queue/A']);
  g(['worktree', 'add', '-q', wt, 'queue/A']);
  fs.mkdirSync(path.join(wt, 'src'));
  fs.writeFileSync(path.join(wt, 'src', 'a.ts'), 'export const a = 1;\n');
  g(['add', '--', 'src/a.ts'], wt);
  g(['commit', '-q', '-m', 'feat: A'], wt);
  // Another track's test file, merged to the base after A forked.
  fs.mkdirSync(path.join(repo, 'other', '__tests__'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'other', '__tests__', 'x.test.ts'), 'export {};\n');
  g(['add', '--', 'other/__tests__/x.test.ts']);
  g(['commit', '-q', '-m', 'other track: tests']);

  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: ['src/a.ts', 'src/b.ts'],
    acceptance: ['a is exported', 'z is exported'],
    bonus: [{ time: new Date(Date.now() - 3_500_000).toISOString(), text: 'Also export b.' }],
    started: new Date(Date.now() - 3_600_000).toISOString(),
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
    ...extra,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', reviewers: { K: ['reviewer'] }, gates: { quick: [GATE] } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const timeLog = path.join(folder, 'times.jsonl');
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  let n = 0;
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60 * ++n;
    fs.utimesSync(f, later, later);
  };
  return { scratch, wt, timeLog, g, run, report };
}

describe('receive: claims and fix round limits, wired', () => {
  it('ignores a foreign base commit, ignores evidence rows, and checks a fix round after a base merge without the base changes', async () => {
    const { scratch, wt, timeLog, g, run, report } = setup();

    // 1. The base's test commit is not the track's: no tests line. gates=OK with no run of the track's own: one line.
    report(`${RES}\n\n# Report A\n`);
    const r1 = run('receive', 'A');
    expect(r1.error).toBe('');
    expect(r1.code).toBe(0);
    expect(r1.out).toMatch(/WARN claim \(A\): the RESULT line says gates=OK/);
    expect(r1.out).not.toMatch(/adds or changes tests/);
    expect(r1.out).toContain('Gates GREEN');
    // COVERAGE-LEDGER-1: the report has no judgement.json beside it: one NOTE, and receive goes on.
    expect(r1.out).toMatch(/NOTE coverage \(A\): no judgement\.json/);

    // 2. Receive's own green run on the tip is in the time log, marked as evidence, so it never stands behind the claim.
    const rows = fs
      .readFileSync(timeLog, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows.filter((r) => r.event === 'gate')).toEqual([expect.objectContaining({ evidence: true, ok: true, track: 'A' })]);
    report(`${RES}\n\n# Report A again\n`);
    fs.writeFileSync(path.join(scratch, 'A', 'judgement.json'), JSON.stringify({ acceptance: ['MET: src/a.ts:1', 'MET: src/z.ts:1'] }));
    const r2 = run('receive', 'A');
    expect(r2.code).toBe(0);
    // COVERAGE-LEDGER-1: MET on an unchanged file and an unanswered bonus line are lines, in the package too, no stop.
    const coverage = [/WARN coverage \(A\): acceptance criterion 2 says MET but cites src\/z\.ts/, /WARN coverage \(A\): bonus line 1 has no answer/];
    const pack = fs.readFileSync(path.join(scratch, 'rev-A', '00-package.md'), 'utf8');
    for (const re of coverage) {
      expect(r2.out).toMatch(re);
      expect(pack).toMatch(re);
    }
    expect(r2.out).not.toMatch(/acceptance criterion 1 /);
    expect(r2.out).toMatch(/WARN claim \(A\): the RESULT line says gates=OK/);
    // The same gaps from draft-result itself: the command passes the task's bonus lines on.
    const draft = run('draft-result', 'A', '--judgement', path.join(scratch, 'A', 'judgement.json'), '--print');
    expect(draft.code).toBe(0);
    expect(draft.out).toContain('## Bonus lines\n\n1. Also export b.: TODO');
    expect(draft.error).toMatch(/Warning: bonus line 1 has no answer/);

    await loopTurn();
    reviewersReported(path.dirname(scratch));
    // 3. A fix round, the base merged into the branch (the documented conflict path), then the fix itself.
    fs.writeFileSync(path.join(scratch, 'findings.md'), 'FINDINGS H=1 M=0 L=0\n- H1 src/a.ts:1 the value');
    const res = run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings.md'), '--new-agent');
    expect(res.code).toBe(0);
    // WT-FREE-B: receive read the DONE report, so resume detached the old worktree; the new agent's prepare-track
    // --continue checks the branch out again.
    expect(res.out).toContain('freed for the new agent');
    g(['switch', '-q', 'queue/A'], wt);
    g(['merge', '-q', '--no-edit', 'develop'], wt);
    fs.writeFileSync(path.join(wt, 'src', 'b.ts'), 'export const b = 2;\n');
    g(['add', '--', 'src/b.ts'], wt);
    g(['commit', '-q', '-m', 'fix: A finding H1'], wt);
    report(`${RES.replace('commits=1', 'commits=3')}\n\n# Report A, fix round 1\n`);
    const r3 = run('receive', 'A');
    expect(r3.error).toBe('');
    expect(r3.code).toBe(0);
    // BASE-SYNC-DELTA-1: the base's changes are left out of the round's own diff, so its limits are checked and none is broken.
    expect(r3.out).toMatch(/Delta review after fix round 1/);
    expect(r3.out).not.toMatch(/(?:NOTE|WARN) fix round \(A\)/);
    expect(r3.out).not.toMatch(/adds or changes tests/);
  }, 120_000);

  // e2e-ok: the way from the task in the queue to the reviewer's start line runs through all of receive (ROUTE-HELPERS-1 M2)
  it('starts the reviewer with the client and model the task\'s client_routes names', () => {
    const { run, report } = setup({ client_routes: { reviewer: { client: 'claude', model: 'haiku' } } });
    report(`${RES}\n\n# Report A\n`);
    const r = run('receive', 'A');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/reviewer.*model=haiku/);
  }, 120_000);

  it('a clean-delta fix round: a line when no finding file changed, none for the file or the key in the commit message', async () => {
    const key = 'reviewer#1:M1';
    const { scratch, wt, g, run, report } = setup({
      review_items: [{ key, code: 'M1', severity: 'M', class: 'correctness', file: 'src/a.ts', line: 1, text: 'a wrong value', status: 'open' }],
    });
    report(`${RES}\n\n# Report A\n`);
    expect(run('receive', 'A').code).toBe(0);
    const findings = path.join(scratch, 'findings.md');
    fs.writeFileSync(findings, 'FINDINGS H=0 M=1 L=0\n- M1 src/a.ts:1 a wrong value');
    const round = async (n: number, file: string, message: string) => {
      await loopTurn();
      const res = run('resume', 'A', '--reason', 'fix', '--findings-file', findings, '--new-agent');
      expect(res.code, res.out + res.error).toBe(0);
      g(['switch', '-q', 'queue/A'], wt);
      fs.writeFileSync(path.join(wt, file), `export const v = ${n};\n`);
      g(['add', '--', file], wt);
      g(['commit', '-q', '-m', message], wt);
      report(`${RES.replace('commits=1', `commits=${n + 1}`)}\n\n# Report A, fix round ${n}\n`);
      const r = run('receive', 'A');
      expect(r.error).toBe('');
      expect(r.code).toBe(0);
      // No NOTE: the delta was clean, so the finding files were really checked.
      expect(r.out).not.toMatch(/NOTE fix round/);
      return r.out;
    };
    // The control: without it the two silent rounds below would also pass with the check gone.
    expect(await round(1, 'src/b.ts', 'fix: something else')).toContain(`the round changed none of the files its findings name: ${key} (src/a.ts)`);
    expect(await round(2, 'src/b.ts', `fix: ${key} in the caller`)).not.toMatch(/WARN fix round/);
    expect(await round(3, 'src/a.ts', 'fix: the value')).not.toMatch(/WARN fix round/);
  }, 180_000);
});

// DRAFT-OWN-1: the caller is read from the real worktree the command runs in (the rules: lib/__tests__/draftResult.test.ts).
describe('draft-result writes only the result of the task whose worktree it runs in', { timeout: 180_000 }, () => {
  /** The tasks W and V (running) and P (picked by hand), each with a worktree; V has a prompt and a result. */
  function project() {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-own-')));
    temporary.push(base);
    const at = (...parts: string[]) => path.join(base, ...parts);
    const git = (...args: string[]) => execFileSync('git', ['-C', at('repo'), ...args], { env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    copyRepo(at('repo'));
    for (const id of ['W', 'V', 'P']) git('worktree', 'add', '-q', '-b', `queue/${id}`, at(`wt-${id}`));
    git('worktree', 'add', '-q', '-b', 'other', at('wt-other'));
    git('worktree', 'add', '-q', '--detach', at('wt-detached'));
    const task = (id: string, status: string) => ({ id, title: `Task ${id}`, mission: 'Change one line.', class: 'K', domain: id.toLowerCase(), project: 'example', status });
    seedQueue(at('data'), {
      tasks: [task('W', 'running'), task('V', 'running'), task('P', 'picked')],
      after: (queue) => {
        for (const t of queue.tasks) t.scratchpad = at('scratch');
        queue.tasks.find((t: { id: string }) => t.id === 'P').picked_by = 'someone';
      },
    });
    const config = at('data', 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main' }));
    fs.writeFileSync(at('judgement.json'), JSON.stringify({ status: 'PARTIAL', summary: 'the new text' }));
    const result = (folder: string) => at('scratch', folder, 'track-result.md');
    const prompt = at('scratch', 'prompt-V.md');
    /** V's files as they were, and no result of W. */
    const reset = () => {
      fs.rmSync(at('scratch'), { recursive: true, force: true });
      fs.mkdirSync(at('scratch', 'V'), { recursive: true });
      fs.writeFileSync(prompt, 'the prompt of V\n');
      fs.writeFileSync(result('V'), 'the result of V\n');
    };
    reset();
    const draft = (where: string, args: string[], set: Record<string, string> = {}) =>
      runNode(path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ['draft-result', ...args, '--judgement', at('judgement.json')], {
        cwd: at(where),
        env: cleanEnvNoGit({ QUEUE_ROOT: at('repo'), QUEUE_FOLDER: at('data'), QUEUE_CONFIG: config, QUEUE_GIT: at('repo'), QUEUE_TIME_LOG: at('data', 'times.jsonl'), TEMP: base, TMP: base, TMPDIR: base, ...set }),
      });
    return { at, result, prompt, reset, draft };
  }
  const read = (file: string) => fs.readFileSync(file, 'utf8');

  // e2e-ok: the refusal depends on the git worktree the process stands in, and must come before any write
  it('refuses another task, an --out outside the own folder, and a linked worktree with no known task', async () => {
    const { at, result, prompt, reset, draft } = project();
    const cases: [string, string[], RegExp, Record<string, string>?][] = [
      ['wt-W', ['V'], /belongs to W.*draft-result W/],
      ['wt-W', ['V'], /belongs to W/, { GIT_DIR: at('repo', '.git') }],
      ['wt-W', ['W', '--out', prompt], /outside the work folder of W/],
      ['wt-W', ['W', '--out', result('V')], /outside the work folder of W/],
      ['wt-W', ['W', '--scratchpad', at('elsewhere')], /outside the work folder of W.*--scratchpad ".*scratch"/],
      ['wt-W', ['W'], /outside the work folder of W/, { QUEUE_SCRATCHPAD: at('elsewhere') }],
      ['wt-other', ['V'], /on no queue task's branch.*git switch/],
      ['wt-detached', ['W'], /on no queue task's branch.*git switch/],
    ];
    for (const [where, args, says, set] of cases) {
      await loopTurn();
      const r = draft(where, args, set);
      const name = `${where} ${args.join(' ')}: ${r.out}`;
      expect.soft(r.code, name).toBe(1);
      expect.soft(r.stderr.trim(), name).toMatch(says);
      expect.soft(r.stderr.trim().split('\n'), name).toHaveLength(1);
      expect.soft(read(prompt), name).toBe('the prompt of V\n');
      expect.soft(read(result('V')), name).toBe('the result of V\n');
      expect.soft(fs.existsSync(result('W')), name).toBe(false);
      expect.soft(fs.existsSync(at('elsewhere')), name).toBe(false);
      fs.rmSync(at('elsewhere'), { recursive: true, force: true });
      reset();
    }
  });

  // e2e-ok: the other side of the same check, so a refusal that is too wide shows at the real command
  it('writes the own result in the default and the fix round folder; the main checkout and a hand run have no limit', async () => {
    const { at, result, draft } = project();
    const wrote = async (where: string, args: string[], file: string) => {
      await loopTurn();
      const r = draft(where, args);
      expect(r.code, r.out).toBe(0);
      expect(read(file)).toContain('the new text');
    };
    await wrote('wt-W', ['W'], result('W'));
    await wrote('wt-W', ['W', '--out', at('scratch', 'W', 'again.md')], at('scratch', 'W', 'again.md'));
    fs.mkdirSync(at('scratch', 'W-r1'));
    await wrote('wt-W', ['W-r1', '--scratchpad', at('scratch')], result('W-r1'));
    await wrote('repo', ['V'], result('V'));
    await wrote('repo', ['V', '--out', at('elsewhere', 'main.md')], at('elsewhere', 'main.md'));
    await wrote('wt-P', ['P', '--out', at('elsewhere', 'hand.md')], at('elsewhere', 'hand.md'));
  });
});
