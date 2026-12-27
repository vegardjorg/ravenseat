// =============================================================
// hostTakeoverLines.test.ts: when the pulse says what the host's adapter says at a takeover (cli/orchestrator.mjs
// hostTakeoverLines): a new session, a new host or an expired marker, never each round. No process; the pulse itself is in
// __tests__/agentPushBlock.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';

type Marker = { session: string; host: string; updated?: string };
type Lines = (previous: Marker | null, m: Marker, o: { projectRoot: string; env: object; home: string }) => string[];
const { hostTakeoverLines } = (await import('../../../../plugin/scripts/orchestrator/cli/orchestrator.mjs')) as unknown as { hostTakeoverLines: Lines };

// Folders that do not exist: no hooks are set up, and nothing of this machine is read.
const NOWHERE = path.join(os.tmpdir(), 'ravenseat-no-such-folder');
const say = (previous: Marker | null, m: Marker) => hostTakeoverLines(previous, m, { projectRoot: path.join(NOWHERE, 'project'), env: {}, home: path.join(NOWHERE, 'home') });
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const AGY = { session: 'one', host: 'antigravity' };
const SAYS = [expect.stringMatching(/hooks are not set up for Antigravity here/)];

describe('hostTakeoverLines', () => {
  it('says it with no marker before, for another session and for another host in the same session', () => {
    expect(say(null, AGY)).toEqual(SAYS);
    expect(say({ ...AGY, session: 'two', updated: ago(0) }, AGY)).toEqual(SAYS);
    expect(say({ ...AGY, host: 'claude', updated: ago(0) }, AGY)).toEqual(SAYS);
  });

  it('is silent for the same session and host while the marker is active, and says it again when it had expired', () => {
    expect(say({ ...AGY, updated: ago(1) }, AGY)).toEqual([]);
    expect(say({ ...AGY, updated: ago(3) }, AGY)).toEqual(SAYS);
    expect(say({ ...AGY, updated: 'broken' }, AGY)).toEqual(SAYS);
  });

  it('is silent for a host whose adapter has nothing to say', () => {
    expect(say(null, { session: 'one', host: 'claude' })).toEqual([]);
  });
});
