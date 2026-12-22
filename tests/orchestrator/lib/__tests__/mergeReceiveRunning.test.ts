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

  // RECEIVE-CLAIM-ONE-READ-1: the liveness test of a second claim of E runs after p--E.json was read, and ends its write.
  it('a claim half written when it is read, and whole right after, still holds the merge', () => {
    claim('E', '{ half');
    fs.writeFileSync(path.join(folder, 'receive-claims', 'q--E.json'), JSON.stringify({ pid: 202, id: 'E' }));
    const alive = (h: Claim) => {
      if (h.pid === 202) claim('E', JSON.stringify({ pid: 201, id: 'E' }));
      return h.pid === 201;
    };
    // Which message depends on the folder's order: read before the write ended, or after it.
    expect(M.receiveRunningStop('E', { folder, alive })).toMatch(/may just have started|still running \(pid 201/);
    // Whole now: judged by its pid alone, so a dead one holds nothing although the file is fresh.
    expect(M.receiveRunningStop('E', { folder, alive: () => false })).toBeNull();
  });

  it('a claim, or the claims folder, the disk refuses to read holds the merge at any age, and is named', () => {
    // A folder in the claim's place: reading it fails with a code of its own (EISDIR), as a locked file does (EBUSY).
    const file = path.join(folder, 'receive-claims', 'p--F.json');
    fs.mkdirSync(file);
    const old = Date.now() / 1000 - 600;
    fs.utimesSync(file, old, old);
    const stop = M.receiveRunningStop('F', { folder, alive: () => false });
    expect(stop).toMatch(/is not known: .*p--F\.json could not be read \(E[A-Z]+\)/);
    expect(stop).toContain('delete that file');
    expect(M.receiveRunningStop('G', { folder, alive: () => false })).toBeNull();
    const other = path.join(folder, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'receive-claims'), 'a file, not a folder');
    const whole = M.receiveRunningStop('F', { folder: other, alive: () => false });
    expect(whole).toMatch(/receive-claims could not be read \(ENOTDIR\)/);
    // The folder holds the claim of every receive that runs: never told to delete it.
    expect(whole).not.toContain('delete that file');
    expect(whole).toContain('do not delete it');
  });

  it('an old claim that cannot be read, or no claims folder, does not hold the merge', () => {
    claim('C', '{ half');
    const old = Date.now() / 1000 - 31;
    fs.utimesSync(path.join(folder, 'receive-claims', 'p--C.json'), old, old);
    expect(M.receiveRunningStop('C', { folder, alive: () => true })).toBeNull();
    expect(M.receiveRunningStop('A', { folder: path.join(folder, 'none'), alive: () => true })).toBeNull();
  });
});
