// =============================================================
// networkTimeLimits.test.ts: the network and evidence calls that could hang a merge or a watch have a time limit
// (ARK-1 T3, architecture review A1b/A2).
//
// Behaviour: cli/ghRun.mjs ghSpawn ends a program that does not answer within its limit and says timedOut. The call
// sites (gh, git fetch/push, a shell evidence command) are kept bounded by the lint rule local/no-unbounded-spawn
// (eslint-rules/no-unbounded-spawn.js, LINT-RULES-2), which replaced this file's text scan.
// =============================================================
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

describe('ghSpawn', () => {
  it('ends a program that does not answer within the limit', async () => {
    const { ghSpawn } = await import(pathToFileURL(path.join(ORCH, 'cli', 'ghRun.mjs')).href);
    const started = Date.now();
    const r = ghSpawn(['-e', 'setInterval(() => {}, 1000)'], { cwd: ORCH, timeoutMs: 500, bin: process.execPath });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.timedOut).toBe(true);
    expect(r.missing).toBe(false);
  });

  it('says missing when the program is not there, and passes the output through', async () => {
    const { ghSpawn } = await import(pathToFileURL(path.join(ORCH, 'cli', 'ghRun.mjs')).href);
    expect(ghSpawn([], { cwd: ORCH, bin: 'no-such-gh-binary-ark' }).missing).toBe(true);
    const ok = ghSpawn(['-e', 'process.stdout.write("hi")'], { cwd: ORCH, bin: process.execPath });
    expect(ok).toMatchObject({ code: 0, out: 'hi', timedOut: false });
  });
});
