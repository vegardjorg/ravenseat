// =============================================================
// mergeReceiveRunning.test.ts: MERGE-RECEIVE-RUNNING-1 (FR-165). merge reads the claim a running receive holds
// (<folder>/receive-claims, cli/merge/receiveChecks.mjs claimReceive) and stops while that receive's process lives.
// Unit level: a temporary claims folder and a handed-in liveness test; no process is started.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Claim = { pid: number; id: string; at?: string };
type Checks = { receiveRunningStop: (id: string, o: { folder: string; alive: (h: Claim) => boolean }) => string | null };

let M: Checks;
let folder: string;

beforeAll(async () => {
  M = (await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs')) as unknown as Checks;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-receive-running-'));
  fs.mkdirSync(path.join(folder, 'receive-claims'));
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

const claim = (name: string, text: string) => fs.writeFileSync(path.join(folder, 'receive-claims', `p--${name}.json`), text);

describe('receiveRunningStop', () => {
  it('names the pid and the start of a live receive of the same task', () => {
    claim('A', JSON.stringify({ pid: 101, id: 'A', at: '2026-12-22T08:00:00.000Z' }));
    const stop = M.receiveRunningStop('A', { folder, alive: () => true });
    expect(stop).toContain('its receive is still running (pid 101, since 2026-12-22T08:00:00.000Z)');
  });

  it('a receive whose process is gone never holds the merge', () => {
    expect(M.receiveRunningStop('A', { folder, alive: () => false })).toBeNull();
  });

  it('a live receive of another task does not count, and its process is not even asked about', () => {
    const asked: string[] = [];
    const alive = (h: Claim) => {
      asked.push(h.id);
      return true;
    };
    expect(M.receiveRunningStop('B', { folder, alive })).toBeNull();
    expect(asked).toEqual([]);
  });

  it('a claim that cannot be read holds the merge while it is fresh, for its own task only', () => {
    claim('C', '{ half');
    expect(M.receiveRunningStop('C', { folder, alive: () => true })).toContain('a receive of it may just have started');
    expect(M.receiveRunningStop('D', { folder, alive: () => true })).toBeNull();
  });

  it('an old claim that cannot be read, or no claims folder, does not hold the merge', () => {
    claim('C', '{ half');
    const old = Date.now() / 1000 - 31;
    fs.utimesSync(path.join(folder, 'receive-claims', 'p--C.json'), old, old);
    expect(M.receiveRunningStop('C', { folder, alive: () => true })).toBeNull();
    expect(M.receiveRunningStop('A', { folder: path.join(folder, 'none'), alive: () => true })).toBeNull();
  });
});
