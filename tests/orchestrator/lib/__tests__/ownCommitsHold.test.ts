// =============================================================
// ownCommitsHold.test.ts: what push-check says about own commits in push mode per-merge (general-RV62).
//
// Locks: the block text is the one of the background push (never "ask the owner first": nobody is asked in that mode).
// The rule is lib/autoPush.js heldExternal; its other cases are in autoPush.test.ts, and the push-check run itself is in
// __tests__/settingsCli.test.ts.
// COUNT-FAIL-1: a commit count git could not give is null and said, never 0: the board's push verdict is BLOCKED on it,
// and diff and the branch list say it. The push-check run itself is in settingsCli.test.ts too.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { taskRange } from '../../../../plugin/scripts/orchestrator/cli/diff.mjs';
import { pushVerdict, tracksData } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const G = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');
const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');

describe('own commits in mode per-merge', () => {
  it('a newer merge without a green under it holds the own commit between them, and says no-green', () => {
    const commits = [
      { sha: 'm3', source: 'queue' },
      { sha: 'own2', source: 'external' },
      { sha: 'm2', source: 'queue' },
    ];
    const green = { tip: 'm2', status: 'green' };
    expect(AP.heldExternal(commits, { current: green, history: [green] })).toEqual({ held: 1, why: 'no-green' });
  });

  it('the block text is the one of the push; the other modes keep theirs', () => {
    const text = (mode: string, externalWhy: string | null = null) => PB.blockedTexts({ external: 1, externalWhy, mode });
    expect(text('per-merge', 'on-top')).toEqual([AP.externalText(1, 'on-top')]);
    expect(text('per-merge')).toEqual(['1 commit not from the queue waits for a push by hand']);
    expect(text('threshold')).toEqual(['1 commit not from the queue waits, ask the owner first']);
    expect(text('owner')).toEqual([]);
  });
});

describe('COUNT-FAIL-1: a count git could not give is never 0', () => {
  const tip = 'b'.repeat(40);
  const withFolder = (run: (folder: string) => void) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'count-fail-'));
    try {
      run(folder);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  };

  it.each(['owner', 'threshold', 'per-merge'])('mode %s: the board is READY with 0 behind and BLOCKED when the behind count failed', (mode) =>
    withFolder((folder) => {
      const batch = { taskCount: 1, firstParent: 1, commits: 1, tip, tasks: ['A'], oldestAt: null };
      const board = (x: object) => pushVerdict({ batch, cfg: { push: { mode, minTasks: 0 } }, folder, queue: null, ...x } as never) as { verdict: string; reason: string };
      expect(board({ behind: 0 }).verdict).toBe('READY');
      expect(board({ behind: null })).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringContaining('could not count the commits origin/main has that are not in main') });
      // The commits outside the queue stop nothing in mode owner, so a failed read of them does not either.
      expect(board({ external: null }).verdict).toBe(mode === 'owner' ? 'READY' : 'BLOCKED');
    }));

  it('the board data reads a failed rev-list as not counted', () =>
    withFolder((folder) => {
      const [US, RS] = [0x1f, 0x1e].map((n) => String.fromCharCode(n));
      const board = (count: string | null) =>
        tracksData({
          CONFIG: {}, MAIN_TREE: folder, BASE: 'main', REMOTE: 'origin', REAL: { GIT_ROOT: folder }, TIME_LOG: path.join(folder, 'times.jsonl'), FOLDER: folder, demoOn: false,
          gitReader: (args: string[]) => {
            if (args[0] === 'log') return `${RS}${[tip, 'p q', '1', "Merge branch 'queue/A-1' into main", ''].join(US)}`;
            return args[0] === 'rev-list' ? (args.includes('--count') ? count : tip) : null;
          },
        } as never).pushBatchNow() as { reason: string };
      expect(board('0').reason).not.toContain('could not count');
      expect(board(null)).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringContaining('could not count') });
    }));

  it('a branch outside the queue whose commits were not counted stays on the list with count null', () => {
    const list = (count: string | null) =>
      G.readOtherBranches((args: string[]) => (args[0] === 'for-each-ref' ? 'mine\n' : args[0] === 'rev-list' ? count : ''), { base: 'main', prefix: 'queue/', exclude: [] });
    expect(list('2')).toMatchObject([{ name: 'mine', count: 2 }]);
    expect(list('0')).toEqual([]);
    expect(list(null)).toMatchObject([{ name: 'mine', count: null }]);
  });

  it('diff: a branch whose commits were not counted is said, never read as a branch without work', () => {
    const range = (count: string | null) =>
      taskRange('queue/A', { base: 'main', git: (args: string[]) => (args[0] === 'rev-parse' ? tip : args[0] === 'rev-list' ? count : '') } as never);
    expect(range('0')).toBeNull();
    expect(range('2')).not.toHaveProperty('uncounted');
    expect(range(null)).toMatchObject({ kind: 'branch', uncounted: true, how: expect.stringContaining('could not count its commits') });
  });
});
