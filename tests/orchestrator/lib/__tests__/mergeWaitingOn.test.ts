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
const RH = require('../../../../plugin/scripts/orchestrator/lib/logic/reviewHold.js');
const GU = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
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
    const question = { Q2: { text: 'Ship it?' }, Q3: { text: 'Which week?' } };
    expect(C.mergeWaitingOn(task, { question, resolved: [] })).toEqual(['Q2', 'Q3']);
    expect(C.mergeWaitingOn(task, { question, resolved: ['Q2'] })).toEqual(['Q3']);
    expect(C.mergeWaitingOn(task, { question, resolved: ['Q1', 'Q2', 'Q3'] })).toEqual([]);
    expect(C.mergeWaitingOn({ id: 'T2' }, {})).toEqual([]);
  });

  describe('the answer decides (HOLD-ANSWER-1)', () => {
    const T1 = 'a'.repeat(40);
    const T2 = 'b'.repeat(40);
    const CARD = ['Merge it', 'Change it'];
    type Row = { answer: string | null; time?: string; tips?: Record<string, string> };
    type Queue = { tasks: Record<string, unknown>[]; question: Record<string, object>; resolved: string[]; resolutions: Record<string, Row> };
    /** A task in review at T1 whose merge waits on Q, not answered. */
    const waiting = (choices: string[] | null = CARD): Queue => ({
      tasks: [{ id: 'T', status: 'review', class: 'K', branch: 'queue/T', merge_waiting_on: ['Q'], attempts: [{ id: 'a1', state: 'ended', started: '2026-12-29T08:00:00.000Z', delivered_sha: T1 }] }],
      question: { Q: { type: 'question', text: 'Merge T?', ...(choices ? { choices } : {}) } },
      resolved: [],
      resolutions: {},
    });
    /** Answered at 10:00 through the real resolve. */
    const answered = (how: object, choices?: string[] | null) => {
      const q = waiting(choices);
      expect(Q.resolve(q, ['Q'], { ...how, by: 'owner', now: '2026-12-29T10:00:00.000Z' }).error).toEqual([]);
      return q;
    };
    /** The same task after a round that began at `time` and delivered `sha`. */
    const round = (q: Queue, sha: string, time = '2026-12-29T11:00:00.000Z', reason = 'fix') => {
      Object.assign(q.tasks[0], { resumed: [{ round: 2, reason, time }], attempts: [{ id: 'a1', state: 'ended', started: '2026-12-29T08:00:00.000Z', delivered_sha: sha }] });
      return q;
    };
    const merges = (q: Queue) => SUP.findReadyToMerge(q).length === 1;

    it('red first: "Change it" holds the tip that was answered; "Merge it" lets it through', () => {
      expect(merges(answered({ choice: '2' }))).toBe(false);
      expect(merges(answered({ choice: '2', answer: 'a blue button (not green)' }))).toBe(false);
      expect(merges(answered({ choice: '1' }))).toBe(true);
    });

    it('a note on the picked merge is read like typed words: only a short plain yes lets it through', () => {
      for (const answer of ['ja', 'Yes.', 'som anbefalt']) expect(merges(answered({ choice: '1', answer })), answer).toBe(true);
      for (const answer of ['but change the label first', 'yes, but change the label first', 'ja\nnot yet', 'thanks', 'ja) (note: not yet']) {
        const q = answered({ choice: '1', answer });
        expect(C.mergeWaits(q.tasks[0], q), answer).toEqual([{ id: 'Q', why: 'read', choice: `Merge it (note: ${answer.replace('\n', ' ')})` }]);
        expect(merges(round(q, T2)), answer).toBe(true);
      }
      // The same beside a change when the other choice is no merge, and when the question is gone.
      expect(merges(answered({ choice: '1', answer: 'but in blue' }, ['Approve', 'Change it']))).toBe(false);
      const gone = answered({ choice: '1', answer: 'but in blue' });
      gone.question = {};
      expect(merges(gone)).toBe(false);
    });

    // The owner's words typed as the answer instead of picked: why it holds, or null when it merges.
    it.each([
      ['1', null],
      ['merge it', null],
      ['Merge it.', null],
      ['2', 'change'],
      ['change it', 'change'],
      ['2. Change it', 'read'],
      ['yes, change it', 'read'],
      ['please change the button', 'read'],
      ['I would go for 2', 'read'],
      ['3', 'read'],
      ['Merge it, but change the label first', 'read'],
      ['1, but make the button blue first', 'read'],
      ['Merge it when Kari has seen it', 'read'],
      ['Merge it\nnot yet', 'read'],
      ['fine by me', 'read'],
      ['yes', 'read'],
      ['som anbefalt', 'read'],
    ])('typed %j: %s', (answer, why) => {
      const q = answered({ answer });
      expect(C.mergeWaits(q.tasks[0], q).map((w: { why: string }) => w.why)).toEqual(why ? [why] : []);
      // A fix round after the answer that has delivered another commit ends each of them.
      expect(merges(round(q, T2))).toBe(true);
    });

    it('a short plain yes merges only when the merge is what was recommended', () => {
      const yes = (answer: string, recommendation: string) => {
        const q = answered({ answer });
        Object.assign(q.question.Q, { recommendation });
        return merges(q);
      };
      for (const a of ['yes', 'Ja', 'som anbefalt', 'as recommended', 'ja, som anbefalt']) {
        expect(yes(a, 'Merge it'), a).toBe(true);
        expect(yes(a, 'Change it'), a).toBe(false);
      }
      for (const a of ['yes, change it', 'ja, men gjør den blå', 'yes (note: change it)']) expect(yes(a, 'Merge it'), a).toBe(false);
    });

    it('a picked choice that says more than merge waits; one that only leaves a fix for later does not', () => {
      expect(merges(answered({ choice: '1' }, ['Merge now, fix later', 'Change it']))).toBe(true);
      expect(merges(answered({ choice: '1' }, ['Merge it, fix the rest later', 'Change it']))).toBe(true);
      for (const c of ['Merge, but change the label first', 'Merge after the fix', 'Merge later', 'Do not merge until Friday'])
        expect(merges(answered({ choice: '1' }, [c, 'Merge it'])), c).toBe(false);
    });

    it('a question that offers no merge and no change takes any answer; one with a change takes a pick of another choice', () => {
      expect(merges(answered({ choice: '2' }, ['Approve', 'Hold']))).toBe(true);
      expect(merges(answered({ answer: 'fine by me' }, ['Approve', 'Hold']))).toBe(true);
      expect(merges(answered({ answer: 'yes' }, null))).toBe(true);
      expect(merges(answered({ choice: '1' }, ['Approve', 'Change it']))).toBe(true);
      expect(merges(answered({ answer: 'Merge it' }, ['Approve', 'Change it']))).toBe(true); // what the hold line says to type
      for (const answer of ['2', '2. Change it', 'blue']) expect(merges(answered({ answer }, ['Approve', 'Change it'])), answer).toBe(false);
    });

    it('a new tip from a round for a fresh context does not end the hold; the fix round after it does, once it has delivered', () => {
      const q = round(answered({ choice: '2' }), T2, undefined, 'context');
      expect(merges(q)).toBe(false);
      (q.tasks[0].resumed as object[]).push({ round: 3, reason: 'fix', time: '2026-12-29T12:00:00.000Z', tip: T2 });
      expect(merges(q)).toBe(false);
      (q.tasks[0].attempts as { delivered_sha: string }[])[0].delivered_sha = 'c'.repeat(40);
      expect(merges(q)).toBe(true);
    });

    it('a new tip from a fix round after the answer ends the hold; the same tip, or a tip with no such round, does not', () => {
      expect(merges(round(answered({ choice: '2' }), T2))).toBe(true);
      expect(merges(round(answered({ choice: '2' }), T1))).toBe(false);
      expect(merges(round(answered({ choice: '2' }), T2, '2026-12-29T09:00:00.000Z'))).toBe(false);
      // A new agent's round has its own attempt, and holds until that one has delivered. Its agent started after the
      // answer, though the round was reserved before it.
      const q = answered({ choice: '2' });
      const first = q.tasks[0].attempts as object[];
      q.tasks[0].resumed = [{ round: 2, reason: 'fix', mode: 'new', time: '2026-12-29T09:00:00.000Z' }];
      q.tasks[0].attempts = [...first, { id: 'a2', round: 2, state: 'running', started: '2026-12-29T11:00:00.000Z' }];
      expect(merges(q)).toBe(false);
      q.tasks[0].attempts = [...first, { id: 'a2', round: 2, state: 'ended', started: '2026-12-29T11:00:00.000Z', delivered_sha: T2 }];
      expect(merges(q)).toBe(true);
      // The branch is back on the answered commit after all.
      expect(C.mergeWaitingOn(q.tasks[0], q, { tip: T1 })).toEqual(['Q']);
    });

    it('a refusal beside a merge choice holds until the owner says merge, also on a new tip', () => {
      const q = round(answered({ choice: '2' }, ['Merge it', 'Do not merge']), T2);
      expect(merges(q)).toBe(false);
      Q.resolve(q, ['Q'], { choice: '1', by: 'owner', now: '2026-12-29T12:00:00.000Z' });
      expect(merges(q)).toBe(true);
    });

    it('fails closed: an answer, a question or a tip that cannot be read holds the task', () => {
      const broken = (change: (q: Queue) => void, how: object = { choice: '1' }) => {
        const q = answered(how);
        change(q);
        return merges(q);
      };
      expect(broken((q) => { q.resolutions = {}; })).toBe(false);
      expect(broken((q) => { q.resolutions.Q = { answer: null }; })).toBe(false);
      expect(broken((q) => { q.question = {}; }, { answer: 'ok' })).toBe(false);
      // The way out of it: the owner says merge.
      expect(broken((q) => { q.question = {}; })).toBe(true);
      // "Change it" with no record of the commit it was given for: a new tip proves nothing.
      expect(broken((q) => { delete round(q, T2).resolutions.Q.tips; }, { choice: '2' })).toBe(false);
      expect(broken((q) => { round(q, T2).resolutions.Q.time = 'x'; }, { choice: '2' })).toBe(false);
      // Only the ids of the answered questions, as callers passed before.
      expect(C.mergeWaitingOn(waiting().tasks[0], ['Q'])).toEqual(['Q']);
    });

    it('work from another machine keeps its own stop: any answer ends this one', () => {
      const q = answered({ choice: '2' }, ['Merge', 'Do not merge']);
      const id = 'T.machine-merge';
      const moved = { ...q, question: { [id]: q.question.Q }, resolved: [id], resolutions: { [id]: q.resolutions.Q } };
      expect(C.mergeWaitingOn({ ...q.tasks[0], merge_waiting_on: [id] }, moved)).toEqual([]);
    });

    it('a batch leaves it out, and the texts name the fix round and the answer that says merge', async () => {
      const M = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
      const stops = (q: Queue) => M.landingStops([{ id: 'T', tip: T1 }], { tasks: q.tasks, resolved: q.resolved, queue: q, tipOf: () => T1 } as never);
      expect(stops(answered({ choice: '2' }))).toEqual([{ id: 'T', reason: 'held by owner question(s) Q (answered "Change it": a fix round first)' }]);
      expect(stops(answered({ choice: '1' }))).toEqual([]);
      const { taskHolds } = await import('../../../../plugin/scripts/orchestrator/cli/runOnce.mjs');
      const [held] = taskHolds(answered({ choice: '2' }), ['T']);
      expect(held.reason).toMatch(/"Change it".* resume T --reason fix .* resolve Q --choice 1 .*skipped by auto-merge/);
      const words = answered({ answer: 'yes, change it' });
      expect(stops(words)).toEqual([{ id: 'T', reason: 'held by owner question(s) Q (answered "yes, change it": read the answer)' }]);
      expect(taskHolds(words, ['T'])[0].reason).toMatch(/read the answer to Q: "yes, change it".* resume T --reason fix .* resolve Q --choice 1 .*skipped by auto-merge/);
    });

    it('the board and the review hold show the hold, not an answered question', () => {
      const q = answered({ choice: '2' });
      const b = B.board({ ...q, tasks: [{ title: 'T', domain: 'x', mission: 'w', ...q.tasks[0] }] });
      expect(b.columns.review[0].merge_waiting_on).toEqual([{ sp: 'Q', resolved: false, held: expect.stringContaining('fix round') }]);
      const now = Date.parse('2026-12-29T12:00:00.000Z');
      expect(RH.reviewWaitReason(q.tasks[0], { now, resolved: q.resolved, queue: q })).toMatch(/^waits on an owner card \(Q \(answered "Change it"/);
      const { setAside } = GU.spaceUse({ ...q, limits: { maxConcurrent: 1 } }, { now, busy: null });
      expect(setAside).toEqual([{ id: 'T', why: expect.stringContaining('Q (answered "Change it"') }]);
      const yes = answered({ choice: '1' });
      expect(RH.reviewWaitReason(yes.tasks[0], { now, resolved: yes.resolved, queue: yes })).toBe('ready, waits for merge');
    });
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
    const tip = g(['rev-parse', 'HEAD']).trim();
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
          if_no: 'A fix round starts.',
          recommendation: 'Merge it',
          choices: ['Merge it', 'Change it'],
        },
      },
      resolved: [],
      resolutions: {},
      limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
      next_migr: 100,
    };
    seedQueue(folder, {
      limits: queue.limits,
      extra: { question: queue.question, resolved: [], resolutions: {}, next_migr: 100 },
      tasks: queue.tasks,
      after: (q) => {
        q.tasks[0].attempts = [{ id: 'a1', state: 'ended', delivered_sha: tip }];
        q.tasks[0].gate_check = { tip, ok: true }; // so only the question keeps it out of a batch plan
      },
    });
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

    // 3. "Change it": still held, and the stop names the fix round (HOLD-ANSWER-1)
    expect(run(['resolve', 'Q-APPROVE-MW1', '--choice', '2', '--by', 'owner']).code).toBe(0);
    const change = run(['merge', 'MW1', '--without-fill']);
    expect(change.code).not.toBe(0);
    expect(`${change.out}\n${change.err}`).toMatch(/held from merging: .*"Change it".* resume MW1 --reason fix/);
    expect(run(['merge', '--batch', '--plan', 'MW1']).out).toContain('held by owner question(s) Q-APPROVE-MW1 (answered "Change it": a fix round first)');
    expect(fs.existsSync(path.join(repo, 'sensitive.txt'))).toBe(false);

    // 4. "Merge it" -> merge succeeds, though Q-FORCE-MW1 (plain waiting_on) is still open
    expect(run(['resolve', 'Q-APPROVE-MW1', '--choice', '1', '--by', 'owner']).code).toBe(0);
    expect(run(['merge', '--batch', '--plan', 'MW1']).out).toMatch(/^No batch: 1 task\(s\) may go in one.* Merge MW1 with /m); // the batch plan takes the yes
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
