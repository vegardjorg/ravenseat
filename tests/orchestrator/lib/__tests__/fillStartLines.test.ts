// =============================================================
// fillStartLines.test.ts: fill's agent start lines (cli/run.mjs fillStartLines) when a triage helper was sent to another
// client. Locks: the helpers that come back to a Claude Code host count towards STAGGER_SIZE together with the tracks, so
// one fill never asks for more starts in a turn; the ones that run elsewhere do not count. The start is a fake, no process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
const run = () => import('../../../../plugin/scripts/orchestrator/cli/run.mjs') as Promise<any>;

const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fill-lines-')));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.RAVENSEAT_HOST;
  process.env.RAVENSEAT_HOST = 'claude';
});
afterEach(() => {
  if (saved === undefined) delete process.env.RAVENSEAT_HOST;
  else process.env.RAVENSEAT_HOST = saved;
});

const helper = (id: string, routes?: object) => {
  const prompt = path.join(folder, `triage-${id}.md`);
  fs.writeFileSync(prompt, 'the triage task\n');
  return { id, role: 'triage', prompt, message: `You are the triage helper for ${id}.`, ...(routes ? { routes } : {}) };
};
const away = (id: string) => helper(id, { triage: 'codex' });
const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ track_id: `T-${i}`, task_id: `T-${i}`, prompt_file: `/s/prompt-T-${i}.md`, title: `Task ${i}`, class: 'K' }));
/** Says at once that the run has started, as the real process does. */
const spawnRunner = (file: string) => {
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(r.state_file, JSON.stringify({ run: r.run }));
  return { pid: 0 };
};
const deps = (installed: boolean) => ({ clients: CL, spawnRunner, readyMs: 200, findProgram: () => (installed ? { command: 'fake', pre: [] } : null) });
/** The number of starts asked for in each same-turn block. */
const blocks = (lines: string[]) => lines.join('\n').split('Start these in the SAME turn:').slice(1).map((b) => b.split('subagent_type=').length - 1);

describe('fillStartLines: helpers that fall back to the host', () => {
  it('count with the tracks: more than STAGGER_SIZE starts come in groups', async () => {
    const { fillStartLines, STAGGER_SIZE } = await run();
    const lines = fillStartLines(tracks(3), [away('A'), away('B')], { deps: deps(false) }) as string[];
    expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^ROUTE A: .*so it runs on claude instead\.$/), expect.stringMatching(/^ROUTE B: /)]);
    expect(lines[2]).toMatch(/^STAGGER: 5 agent starts in 2 groups/);
    expect(blocks(lines)).toEqual([STAGGER_SIZE, 1]);
    for (const id of ['A', 'B']) expect(lines.filter((l) => l.includes(`helper for ${id}.`))).toHaveLength(1);
  });

  it('share one same-turn block with the tracks when they fit in one turn', async () => {
    const { fillStartLines } = await run();
    const lines = fillStartLines(tracks(2), [away('A'), helper('B')], { deps: deps(false) }) as string[];
    expect(lines.join('\n')).not.toContain('STAGGER');
    expect(blocks(lines)).toEqual([4]);
  });

  it('one that runs on the other client does not count', async () => {
    const { fillStartLines } = await run();
    const lines = fillStartLines(tracks(3), [away('A'), helper('B')], { deps: deps(true) }) as string[];
    expect(lines[0]).toMatch(/^TRIAGE STARTED by Ravenseat \(codex, read only\)/);
    expect(lines.join('\n')).not.toContain('STAGGER');
    expect(blocks(lines)).toEqual([4]);
  });
});
