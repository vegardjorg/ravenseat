// =============================================================
// queueDecisionsAddFiles.test.ts: the board's "Needs files it does not own" card (OF-2).
//
// Why: after OF-1, receive prints one OWNER line with a ready `ravenseat edit <id> --add-files a,b --by owner` for the
// protected paths a delivery changes without owning them. The board shows the same list as one Decisions card with
// one Approve button, and that button must ADD exactly those files (never --files, which replaces the list). The chain
// is tested here end to end without git: ownedFilesAdd.missingProtected (what the server measures) -> queueBoard's
// inbox.missing_files -> queueDecisions' card and its write -> the server's /api/action handler.
// =============================================================
import { describe, it, expect } from 'vitest';
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions') as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard') as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd') as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard') as any;

const PROTECTED = 'plugin/scripts/orchestrator/lib/queueBoard.js';
const queue = {
  tasks: [
    { id: 'R-1', title: 'A delivery', status: 'review', class: 'K', owned_files: ['src/own.js'], delivered: '2026-12-10T10:00:00Z' },
    { id: 'R-2', title: 'Owns all it changes', status: 'review', class: 'K', owned_files: ['src/two.js'], delivered: '2026-12-10T10:00:00Z' },
    { id: 'W-1', title: 'Waiting', status: 'waiting', class: 'K', owned_files: ['src/w.js'] },
  ],
};

describe('OF-2: the missing owned files reach the Decisions view', () => {
  it('missingProtected finds the protected path the branch changes without owning it (what the server measures)', () => {
    const files = OFA.missingProtected(queue.tasks[0], ['src/own.js', PROTECTED], {
      tasks: queue.tasks,
      protectedPaths: MG.withPaths(['plugin/scripts/orchestrator/']),
    });
    expect(files).toEqual([PROTECTED]);
  });

  it('a task in review with missing files gets one inbox entry; a task not in review and an empty list get none', () => {
    const data = T.board(queue, {
      missingFiles: [
        { id: 'R-1', files: [PROTECTED] },
        { id: 'R-2', files: [] },
        { id: 'W-1', files: ['package.json'] },
        { id: 'R-1', files: ['other.js'] },
      ],
    });
    expect(data.inbox.missing_files).toEqual([
      expect.objectContaining({ id: 'R-1', title: 'A delivery', files: [PROTECTED] }),
    ]);
    const without = T.board(queue, {});
    expect(without.inbox.missing_files).toEqual([]);
    expect(data.inbox.count).toBe(without.inbox.count + 1);
  });

  it('the card shows the exact file list and has one Approve that adds exactly those files', () => {
    const data = T.board(queue, { missingFiles: [{ id: 'R-1', files: [PROTECTED, 'package.json'] }] });
    const item = D.fromInbox(data.inbox).find((x: any) => x.key === 'files:R-1');
    expect(item).toBeTruthy();
    expect(item.files).toEqual([PROTECTED, 'package.json']);
    expect(item.context.join(' ')).toContain(`ravenseat edit R-1 --add-files ${PROTECTED},package.json --by owner`);
    expect(item.options).toHaveLength(1);
    const approve = item.options[0];
    expect(approve.label).toBe('Approve');
    expect(approve.action).toEqual({ type: 'add-files', id: 'R-1', files: [PROTECTED, 'package.json'] });
    expect(D.cliArgs(approve.action)).toEqual(['edit', 'R-1', '--add-files', `${PROTECTED},package.json`, '--by', 'owner']);
    expect(D.boardCall(approve.action)).toEqual({
      path: '/api/action',
      body: { type: 'add-files', id: 'R-1', files: [PROTECTED, 'package.json'] },
    });
  });

  it('the track-question next step adds files (--add-files), never replaces the list (--files)', () => {
    const text = D.STOP_TEXT['track-question'].next('X-1');
    expect(text).toContain('ravenseat edit X-1 --add-files <files> --by owner');
    expect(text).not.toMatch(/--files /);
  });
});

describe('OF-2: POST /api/action add-files on the server', () => {
  const call = (body: any) => {
    const runs: string[][] = [];
    const c = {
      no: (message: string) => ({ refused: message }),
      queueNow: () => queue,
      run: (args: string[]) => {
        runs.push(args);
        return { ran: true };
      },
    };
    const { action } = actionRoutes({} as any);
    const result = action(body, c);
    return { result, runs };
  };

  it('Approve runs edit <id> --add-files <exactly the files> --by theBoard', () => {
    const { runs } = call({ type: 'add-files', id: 'R-1', files: [PROTECTED, 'package.json'] });
    expect(runs).toEqual([['edit', 'R-1', '--add-files', `${PROTECTED},package.json`, '--by', 'theBoard']]);
  });

  it('refuses an unknown task, an empty or broken list, and paths that are not repo-relative', () => {
    for (const body of [
      { type: 'add-files', id: 'NOPE-1', files: [PROTECTED] },
      { type: 'add-files', id: 'R-1', files: [] },
      { type: 'add-files', id: 'R-1' },
      { type: 'add-files', id: 'R-1', files: [42] },
      { type: 'add-files', id: 'R-1', files: ['../outside.js'] },
      { type: 'add-files', id: 'R-1', files: ['C:/abs.js'] },
      { type: 'add-files', id: 'R-1', files: ['src/*.js'] },
      { type: 'add-files', id: 'R-1', files: ['a.js,b.js'] },
    ]) {
      const { result, runs } = call(body);
      expect(runs).toEqual([]);
      expect(result).toHaveProperty('refused');
    }
  });
});
