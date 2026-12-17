// =============================================================
// mergeWaitingOn.test.ts: holding a merge on named owner questions (SEAM-2: merge_waiting_on + waiting_on).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js');
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');
const V = require('../../../../plugin/scripts/orchestrator/lib/logic/validate.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js');
const OL = require('../../../../plugin/scripts/orchestrator/lib/ownerLog.js');
const MH = require('../../../../plugin/scripts/orchestrator/lib/mergeHooks.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const SUP = require('../../../../plugin/scripts/orchestrator/lib/supervisor.js');
const D = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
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

describe('merge_waiting_on pure rules (SEAM-2)', () => {
  it('holds on merge_waiting_on only (owner decision 08.12: plain waiting_on keeps its start-only meaning)', () => {
    const task = { id: 'T1', waiting_on: ['Q1', 'Q2'], merge_waiting_on: ['Q2', 'Q3'] };
    expect(C.mergeWaitingOn(task, [])).toEqual(['Q2', 'Q3']);
    expect(C.mergeWaitingOn(task, ['Q2'])).toEqual(['Q3']);
    expect(C.mergeWaitingOn(task, new Set(['Q1', 'Q2', 'Q3']))).toEqual([]);
    expect(C.mergeWaitingOn({ id: 'T2' }, [])).toEqual([]);
  });

  it('recognizes merge_waiting_on in taskFields, validate, ownerLog, questionOverview and board Decisions', () => {
    const task = {
      id: 'T1',
      title: 'Sensitive merge',
      domain: 'sec',
      class: 'K',
      status: 'review',
      mission: 'Work.',
      waiting_on: [],
      merge_waiting_on: ['Q-SEC'],
    };
    expect(TF.unknownFields(task)).toEqual([]);
    expect(V.validate(task, [])).toEqual([]);
    expect(V.validate({ ...task, merge_waiting_on: 'Q-SEC' }, [])).toContain('merge_waiting_on must be a list');

    const queue = {
      tasks: [task],
      question: { 'Q-SEC': { type: 'question', text: 'Approve sensitive path merge?' } },
      resolved: [],
      resolutions: {},
    };
    expect(Q.waitingOnError({ merge_waiting_on: ['Q-SEC'] }, queue)).toEqual([]);
    expect(Q.waitingOnError({ merge_waiting_on: ['UNREGISTERED'] }, queue).length).toBe(1);
    expect(Q.waitingOnError({ merge_waiting_on: ['free text with spaces'] }, queue).length).toBe(1);
    expect(Q.questionOverview(queue).find((x: { sp: string }) => x.sp === 'Q-SEC')?.tasks).toEqual(['T1']);

    // Board Decisions inbox surfaces merge_waiting_on holds on review tasks (and force-started waiting_on holds).
    const b = B.board(queue);
    expect(b.inbox.question.find((x: { sp: string }) => x.sp === 'Q-SEC')?.direct).toEqual(['T1']);
    expect(b.columns.review.find((x: { id: string }) => x.id === 'T1')?.merge_waiting_on).toEqual([{ sp: 'Q-SEC', resolved: false }]);

    // ownerLog associates resolved merge_waiting_on questions with the task.
    const queueResolved = {
      ...queue,
      resolved: ['Q-SEC'],
      resolutions: { 'Q-SEC': { time: '2026-12-08T10:00:00Z', by: 'owner', answer: 'Yes' } },
    };
    expect(OL.rowsOf(queueResolved, 'T1').some((r: { kind: string; label: string }) => r.kind === 'resolution' && r.label.includes('Q-SEC'))).toBe(true);

    const added = Q.ownerAnswerBonus(queue, ['Q-SEC'], 'Approved for release', '2026-12-08T10:00:00Z');
    expect(added).toEqual([{ id: 'T1', sp: 'Q-SEC' }]);
    expect((queue.tasks[0] as { bonus?: { text: string }[] }).bonus?.[0]?.text).toContain('OWNER_ANSWER Q-SEC');
  });

  // Salvaged from seamFixes.test.ts (TC-1c): merge-hook holds block a push, unattended merges wait, the field is locked.
  it('an open merge-hook hold blocks the push batch; an unattended merge waits on any open question; merge_waiting_on is locked', () => {
    expect(MH.holdQuestionId('MW1', 'preGate')).toBe('MW1.merge-hold-pre');
    expect(MH.holdQuestionId('MW1', 'postGate')).toBe('MW1.merge-hold-post');
    expect(MH.holdQuestionText('\u001b[31mNeeds review\u001b[0m\u0007 now', {})).toBe('Needs review now');
    const held = {
      tasks: [
        { id: 'A', status: 'review', merge_waiting_on: ['A.merge-hold-post', 'Q-OTHER'] },
        { id: 'B', status: 'review', merge_waiting_on: ['B.merge-hold-pre'] },
        { id: 'C', status: 'done', merge_waiting_on: ['C.merge-hold-post'] },
      ],
      resolved: ['B.merge-hold-pre'],
    };
    expect(PB.openMergeHolds(held)).toEqual(['A.merge-hold-post']);
    const blocked = PB.blockedTexts({ mergeHolds: PB.openMergeHolds(held) });
    const verdict = PB.batchVerdict({ batch: { firstParent: 1, tasks: 1, oldest: Date.now() }, setup: PB.pushSetup({}), fullGate: 'green', blocked });
    expect(verdict.verdict).toBe('BLOCKED');
    const waits = {
      tasks: [
        { id: 'A', status: 'review', waiting_on: ['Q1'] },
        { id: 'B', status: 'review', waiting_on: ['Q2'] },
        { id: 'C', status: 'review' },
      ],
      resolved: ['Q2'],
    };
    expect(SUP.findReadyToMerge(waits)).toEqual(['B', 'C']);
    expect(D.LOCKED_FIELDS).toContain('merge_waiting_on');
  });
});

describe('ravenseat merge honours merge_waiting_on and waiting_on end-to-end (SEAM-2)', () => {
  it('stops merge while merge_waiting_on is open, shows it in decide, ignores plain waiting_on, and merges once resolved', () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-merge-wait-')));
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
    fs.writeFileSync(path.join(repo, 'sensitive.txt'), 'change\n');
    g(['add', 'sensitive.txt']);
    g(['commit', '-q', '-m', 'MW1: change sensitive file']);
    g(['checkout', '-q', 'main']);

    const queue = {
      tasks: [
        {
          id: 'MW1',
          title: 'Sensitive change',
          domain: 'sec',
          class: 'K',
          status: 'review',
          branch: 'queue/MW1',
          mission: 'Touch sensitive file.',
          value: 6,
          owned_files: ['sensitive.txt'],
          waiting_on: ['Q-FORCE-MW1'],
          merge_waiting_on: ['Q-APPROVE-MW1'],
        },
      ],
      question: {
        'Q-FORCE-MW1': { type: 'question', text: 'Was this force-started question answered?' },
        'Q-APPROVE-MW1': {
          type: 'question',
          text: 'Approve merging sensitive.txt?',
          category: 'security',
          context: 'Touches auth boundary.',
          if_yes: 'Merges to main.',
          if_no: 'Stays in review.',
          recommendation: 'Approve',
          choices: ['Approve', 'Hold'],
        },
      },
      resolved: [],
      resolutions: {},
      limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
      next_migr: 100,
    };
    seedQueue(folder, { limits: queue.limits, extra: { question: queue.question, resolved: [], resolutions: {}, next_migr: 100 }, tasks: queue.tasks });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        gateEvidence: { mode: 'off' },
        review: { requireFindings: false },
        baseGate: { enabled: false },
        gitSurface: 'off',
      }),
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
        timeout: 30_000,
      });
      return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
    };

    // 1. decide surfaces both open questions for MW1
    const dec = JSON.parse(run(['decide', '--json']).out);
    expect(dec.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['Q-FORCE-MW1', 'Q-APPROVE-MW1']));

    // 2. Merge stops cleanly while the merge_waiting_on question is open; plain waiting_on is not named as a hold
    const held = run(['merge', 'MW1', '--without-fill']);
    expect(held.code).not.toBe(0);
    expect(`${held.out}\n${held.err}`).toContain('held from merging');
    expect(`${held.out}\n${held.err}`).toContain('Q-APPROVE-MW1');
    expect(`${held.out}\n${held.err}`).not.toContain('Q-FORCE-MW1');
    expect(fs.existsSync(path.join(repo, 'sensitive.txt'))).toBe(false);

    // 3. Resolve Q-APPROVE-MW1 -> merge succeeds, though Q-FORCE-MW1 (plain waiting_on) is still open
    expect(run(['resolve', 'Q-APPROVE-MW1', '--answer', 'Approved', '--by', 'owner']).code).toBe(0);
    const merged = run(['merge', 'MW1', '--without-fill']);
    expect(merged.code, `${merged.out}\n${merged.err}`).toBe(0);
    expect(fs.existsSync(path.join(repo, 'sensitive.txt'))).toBe(true);
    const updated = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    expect(updated.tasks.find((t: { id: string }) => t.id === 'MW1').status).toBe('done');
  }, 60_000);
});

// MERGE-DRY-1 (17.12: `ravenseat merge AUD-B3-2 --without-fill --dry` merged for real, since merge ignored the flag).
// The CLI smoke test; the rules are unit tested in lib/__tests__/mergeFlags.test.ts.
describe('merge --dry and unknown flags (MERGE-DRY-1)', () => {
  it('an unknown flag stops; --dry prints the plan and merges nothing; the task is still in review', () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-merge-dry-')));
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
    g(['checkout', '-q', '-b', 'queue/MD1']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'change\n');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'drift\n');
    g(['add', 'a.txt', 'other.txt']);
    g(['commit', '-q', '-m', 'MD1: change']);
    g(['checkout', '-q', 'main']);
    const mainBefore = g(['rev-parse', 'main']).trim();
    const tasks = [
      { id: 'MD1', title: 'Dry merge', domain: 'x', class: 'K', status: 'review', branch: 'queue/MD1', mission: 'Work.', value: 6, owned_files: ['a.txt'] },
    ];
    seedQueue(folder, { limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 }, extra: { next_migr: 100 }, tasks });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gateEvidence: { mode: 'off' }, review: { requireFindings: false }, baseGate: { enabled: false }, gitSurface: 'off' }));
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
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: repo, timeout: 30_000 });
      return { code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
    };
    const status = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks.find((t: { id: string }) => t.id === 'MD1').status;

    const typo = run(['merge', 'MD1', '--without-fill', '--dyr']);
    expect(typo.code, typo.out).not.toBe(0);
    expect(typo.out).toContain('does not know --dyr; nothing was done');
    expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    // Fix round 1 (security M1, M2): --dry=1 and a solo --plan are refused too; nothing merges.
    for (const bad of ['--dry=1', '--plan']) {
      const r = run(['merge', 'MD1', '--without-fill', bad]);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain(`does not know ${bad}; nothing was done`);
      expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    }
    // KS-S38 (cicd-RV65): cli/merge.mjs routes on the parsed flags (merge/mergeFlags.mjs parseMergeArgs). A batch merge
    // reads no --dry, so `merge --batch ... --dry` is refused (it merged for real when the route was a.includes('--batch')).
    const batchDry = run(['merge', '--batch', 'MD1', '--dry']);
    expect(batchDry.code, batchDry.out).not.toBe(0);
    expect(batchDry.out).toContain('merge --batch does not know --dry; nothing was done');
    expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(status()).toBe('review');
    // Under a merge hold, --plan hidden as --by's value passes nothing (with a.includes('--plan') the batch skipped the
    // hold and ran its plan, exit 0).
    expect(run(['pause', '--merges', '--reason', 'proof run']).code).toBe(0);
    for (const args of [['merge', 'MD1', '--without-fill', '--by', '--plan'], ['merge', '--batch', 'MD1', '--by', '--plan']]) {
      const r = run(args);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain('does not know --by --plan');
      expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    }
    expect(run(['pause', '--merges', '--off']).code).toBe(0);
    expect(status()).toBe('review');

    const dry = run(['merge', 'MD1', '--without-fill', '--dry']);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain('DRY RUN:');
    expect(dry.out).toMatch(/ownership drift \(a warning\): 1 file\(s\) outside owned_files: other\.txt/);
    expect(dry.out).toContain('steps: merge-track -> gates -> base gate -> done');
    expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(fs.existsSync(path.join(repo, 'a.txt'))).toBe(false);
    expect(status()).toBe('review');
  }, 60_000);
});
