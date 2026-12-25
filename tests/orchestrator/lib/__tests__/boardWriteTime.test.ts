// =============================================================
// boardWriteTime.test.ts: how long the board waits for a write, and what it says when it gives up
// (queue-board/api/writeTools.mjs queueMjs, BOARD-WRITE-TIME-1).
//
// The CLI is a small stand-in script. Nobody waits minutes here: the time is scaled down (SCALE), the limit and the
// stand-in's running time by the same factor, so a CLI of "31 s" still fails against a limit of 30 s.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WRITE_LIMIT_MS, writeTools } from '../../../../plugin/scripts/orchestrator/queue-board/api/writeTools.mjs';
import { taskRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';

const SCALE = 20;
const HOST_PROCESS = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/lib/hostProcess.js');
const GAVE_UP = /^The board stopped waiting after 0\.5 seconds\. The change may or may not be saved: look at the task before you try again\.$/;

let dir = '';
const script = (name: string, text: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
};
/** The board's write tools with a stand-in CLI and, when given, a limit of its own. */
const tools = (cli: string, writeLimitMs?: number) => writeTools({ demoOn: false, ROOT: dir, QUEUE_MJS: cli, writeLimitMs } as any) as any;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-write-time-'));
});
afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('the time limit of a board write', () => {
  it('a write whose CLI takes longer than 30 s but less than the limit succeeds', async () => {
    const cli = script('slow.mjs', 'setTimeout(() => console.log("saved"), Number(process.argv[2]));\n');
    const r = await tools(cli, WRITE_LIMIT_MS / SCALE).queueMjs([String(31_000 / SCALE)]);
    expect(r).toMatchObject({ ok: true, code: 0, out: 'saved' });
  }, 30_000);

  it('the limit is longer than the process list read inside the CLI may take', () => {
    const reads = [...fs.readFileSync(HOST_PROCESS, 'utf8').matchAll(/timeout: ([\d_]+)/g)].map((m) => Number(m[1].replaceAll('_', '')));
    expect(reads.length).toBeGreaterThan(0);
    expect(WRITE_LIMIT_MS).toBeGreaterThan(Math.max(...reads));
  });

  it('a write whose CLI never ends is stopped at the limit, and the answer says the change may or may not be saved', async () => {
    // It has already printed something on both streams: neither may stand in for the sentence.
    const cli = script('hangs.mjs', 'console.log(JSON.stringify({ ok: true, error: ["half"] })); console.error("a warning"); setInterval(() => {}, 1000);\n');
    const t = tools(cli, 500);
    expect(await t.queueMjs([])).toMatchObject({ ok: false, code: -1, error: expect.stringMatching(GAVE_UP) });

    // Through a route the board's page calls ("Undo"), which reads the CLI's JSON answer.
    const { undo } = taskRoutes({ queueJson: t.queueJson, clearQuick: () => {} } as any) as any;
    const a = await undo({});
    expect(a.status).toBe(409);
    expect(a.answer.message).toMatch(GAVE_UP);
  }, 30_000);

  it('a write that fails on its own, or prints too much, is not called a time-out', async () => {
    const refused = script('refused.mjs', 'console.error("no such task"); process.exitCode = 3;\n');
    expect(await tools(refused).queueMjs([])).toMatchObject({ ok: false, code: 3, error: 'no such task' });
    const floods = script('floods.mjs', 'process.stdout.write("x".repeat(5 << 20)); setInterval(() => {}, 1000);\n');
    const r = await tools(floods).queueMjs([]);
    expect(r.ok).toBe(false);
    expect(r.error).not.toMatch(/stopped waiting/);
  }, 30_000);
});
