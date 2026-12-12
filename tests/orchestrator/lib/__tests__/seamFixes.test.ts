// =============================================================
// seamFixes.test.ts: the seam review fixes (08.12): merge-hook holds end to end, push-check on an open hold,
// run --once (deliveries list, lock released, auto-merge refused with tracks.launch), and the small rules.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const MH = require('../../../../plugin/scripts/orchestrator/lib/mergeHooks.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const SUP = require('../../../../plugin/scripts/orchestrator/lib/supervisor.js');
const D = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
const DISP = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/dispatch.js');
const BATCH = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* left for the OS */
    }
  }
});

describe('seam fixes: pure rules', () => {
  it('holdQuestionId names one question per task and hook step, within the question id pattern', () => {
    expect(MH.holdQuestionId('MW1', 'preGate')).toBe('MW1.merge-hold-pre');
    expect(MH.holdQuestionId('MW1', 'postGate')).toBe('MW1.merge-hold-post');
    expect(MH.holdQuestionId('MW1', 'preGate')).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
  });

  it('holdQuestionText strips ANSI escapes and control characters', () => {
    const text = MH.holdQuestionText('\u001b[31mNeeds review\u001b[0m\u0007 now', {});
    expect(text).toBe('Needs review now');
  });

  it('openMergeHolds lists unresolved holds on unfinished tasks, and blockedTexts turns them into a BLOCKED reason', () => {
    const queue = {
      tasks: [
        { id: 'A', status: 'review', merge_waiting_on: ['A.merge-hold-post', 'Q-OTHER'] },
        { id: 'B', status: 'review', merge_waiting_on: ['B.merge-hold-pre'] },
        { id: 'C', status: 'done', merge_waiting_on: ['C.merge-hold-post'] },
      ],
      resolved: ['B.merge-hold-pre'],
    };
    expect(PB.openMergeHolds(queue)).toEqual(['A.merge-hold-post']);
    expect(PB.openMergeHolds(null)).toEqual([]);
    const blocked = PB.blockedTexts({ mergeHolds: PB.openMergeHolds(queue) });
    expect(blocked.join(' ')).toContain('A.merge-hold-post');
    const verdict = PB.batchVerdict({
      batch: { firstParent: 1, tasks: 1, oldest: Date.now() },
      setup: PB.pushSetup({}),
      fullGate: 'green',
      blocked,
    });
    expect(verdict.verdict).toBe('BLOCKED');
  });

  it('an unattended merge waits on any open owner question; a manual one only on merge_waiting_on', () => {
    const queue = {
      tasks: [
        { id: 'A', status: 'review', waiting_on: ['Q1'] },
        { id: 'B', status: 'review', waiting_on: ['Q2'] },
        { id: 'C', status: 'review' },
      ],
      resolved: ['Q2'],
    };
    expect(SUP.findReadyToMerge(queue)).toEqual(['B', 'C']);
  });

  it('merge_waiting_on is locked after the start, max effort runs on track-d', () => {
    expect(D.LOCKED_FIELDS).toContain('merge_waiting_on');
    expect(DISP.agentForEffort('max')).toBe('track-d');
    expect(DISP.agentForEffort('high')).toBe('track-d');
    expect(DISP.agentForEffort('medium')).toBe('track');
  });

  it('batch pack keeps the parts merge_waiting_on', () => {
    const part = (id: string, extra: object) => ({
      id,
      title: `Part ${id}`,
      domain: 'docs',
      class: 'K',
      status: 'waiting',
      batched: true,
      mission: 'Small fix.',
      value: 3,
      content_min: 10,
      owned_files: [`docs/${id}.md`],
      ...extra,
    });
    const queue = {
      tasks: [part('P1', { merge_waiting_on: ['Q-A'] }), part('P2', { merge_waiting_on: ['Q-B'] })],
      question: { 'Q-A': { type: 'question', text: 'A?' }, 'Q-B': { type: 'question', text: 'B?' } },
      resolved: [],
    };
    const res = BATCH.batchPack(queue, ['P1', 'P2'], { newId: 'BP1', title: 'Pack', mission: 'Both small fixes.', by: 'orchestrator' });
    expect(res.error).toEqual([]);
    const packed = res.new as { merge_waiting_on?: string[] };
    expect(packed?.merge_waiting_on).toEqual(['Q-A', 'Q-B']);
  });
});

/** A repo with main and a review task MW1 on queue/MW1, a data folder, and a runner for the CLI. */
function setup(config: object, queueExtra: object = {}) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-seam-fix-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  copyRepo(repo, {
    branch: 'main',
    files: { 'README.md': 'init\n' },
    message: 'init',
    gitConfig: { 'user.name': 'queue-test', 'user.email': 'queue-test@queue-test.test' },
  });
  const gitEnv = cleanGitEnv();
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  g(['checkout', '-q', '-b', 'queue/MW1']);
  fs.writeFileSync(path.join(repo, 'feature.txt'), 'change\n');
  g(['add', 'feature.txt']);
  g(['commit', '-q', '-m', 'MW1: change']);
  g(['checkout', '-q', 'main']);
  const queue = {
    tasks: [
      {
        id: 'MW1',
        title: 'Change',
        domain: 'core',
        class: 'K',
        status: 'review',
        branch: 'queue/MW1',
        mission: 'Change a file.',
        value: 6,
        owned_files: ['feature.txt'],
        waiting_on: [],
      },
    ],
    question: {},
    resolved: [],
    resolutions: {},
    limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
    next_migr: 100,
    ...queueExtra,
  };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(queue, null, 2));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ gateEvidence: { mode: 'off' }, review: { requireFindings: false }, baseGate: { enabled: false }, gitSurface: 'off', ...config }),
  );
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    TZ: 'UTC',
  });
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: repo,
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
  };
  const readQueue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
  return { folder, repo, run, readQueue, g };
}

describe('seam fixes: a preGate hold end to end', () => {
  it('holds before the merge commit, opens one owner question, and passes after the answer without asking again', () => {
    const hookDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-seam-hook-')));
    temporary.push(hookDir);
    const counter = path.join(hookDir, 'runs.txt');
    const hook = path.join(hookDir, 'hold.cjs');
    fs.writeFileSync(
      hook,
      `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x');\nprocess.stdout.write('\\u001b[33mNeeds a security look\\u001b[0m');\nprocess.exit(2);\n`,
    );
    const { repo, run, readQueue } = setup({ merge: { hooks: { preGate: [process.execPath, hook] } } });

    const held = run(['merge', 'MW1', '--without-fill']);
    expect(held.code, held.out).toBe(2);
    expect(held.out).toContain('MW1.merge-hold-pre');
    expect(held.out).toContain('Nothing was merged');
    // preGate runs on the track tip: the base has no merge commit and no file from the track.
    expect(fs.existsSync(path.join(repo, 'feature.txt'))).toBe(false);
    const q1 = readQueue();
    expect(q1.question['MW1.merge-hold-pre'].text).toBe('Needs a security look');
    expect(q1.tasks[0].merge_waiting_on).toEqual(['MW1.merge-hold-pre']);
    expect(q1.tasks[0].status).toBe('review');

    // A second merge before the answer stops on the open question, without running the hook again.
    const again = run(['merge', 'MW1', '--without-fill']);
    expect(again.code).not.toBe(0);
    expect(again.out).toContain('MW1.merge-hold-pre');
    expect(fs.readFileSync(counter, 'utf8')).toBe('x');

    // After the owner's answer the held step passes (the hook is not asked again), and the merge completes.
    expect(run(['resolve', 'MW1.merge-hold-pre', '--answer', 'Looked, fine', '--by', 'owner']).code).toBe(0);
    const merged = run(['merge', 'MW1', '--without-fill']);
    expect(merged.code, merged.out).toBe(0);
    expect(fs.existsSync(path.join(repo, 'feature.txt'))).toBe(true);
    expect(fs.readFileSync(counter, 'utf8')).toBe('x');
    const q2 = readQueue();
    expect(q2.tasks[0].status).toBe('done');
    expect(q2.resolved).toContain('MW1.merge-hold-pre');
  }, 120_000);
});

describe('seam fixes: run --once', () => {
  it('refuses --auto-merge while tracks.launch is on', () => {
    const { run, folder } = setup({ tracks: { launch: [process.execPath, '-e', '0'] } });
    const r = run(['run', '--once', '--auto-merge', '--scratchpad', path.join(folder, 'scratch')]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('tracks.launch');
    expect(fs.existsSync(path.join(folder, SUP.LOCK_FILE))).toBe(false);
  }, 60_000);

  it('a tick reads the deliveries list, ends with its exit code, and always releases the lock', () => {
    const { run, folder } = setup({}, { tasks: [] });
    const r = run(['run', '--once', '--dry-run', '--json', '--scratchpad', path.join(folder, 'scratch')]);
    expect([0, 3, 14], r.out).toContain(r.code);
    expect(r.out).not.toContain('error:');
    expect(fs.existsSync(path.join(folder, SUP.LOCK_FILE))).toBe(false);
  }, 60_000);
});
