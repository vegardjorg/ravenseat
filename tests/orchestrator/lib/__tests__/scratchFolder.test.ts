// =============================================================
// scratchFolder.test.ts: where prompts and results go when no scratchpad is named (SCRATCH-OUT-TEMP, cli/tracks.mjs
// scratchpadFor, workRootFor, withWorkRoot; cli/draftResult.mjs keepInDataFolder). No process: the start that writes the
// prompt file, and git status after it, are in tests/orchestrator/__tests__/startChecksFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = '../../../../plugin/scripts/orchestrator';
const WG = require(`${ORCH}/lib/writeGuard.js`) as any;
const SR = require(`${ORCH}/lib/orchShellRule.js`) as any;
const PS = require(`${ORCH}/lib/promptShape.js`) as any;
const SF = require(`${ORCH}/lib/store/families.js`) as any;

let T: any;
let DR: any;
let args: string[];
let FOLDER: string;
beforeAll(async () => {
  T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
  DR = await import('../../../../plugin/scripts/orchestrator/cli/draftResult.mjs');
  ({ a: args, FOLDER } = (await import('../../../../plugin/scripts/orchestrator/cli/context.mjs')) as any);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-scratch-folder-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

// The unit pool shares one process: the variable and the command's own arguments are put back after each test.
let savedEnv: string | undefined;
let savedArgs: string[];
beforeEach(() => {
  savedEnv = process.env.QUEUE_SCRATCHPAD;
  delete process.env.QUEUE_SCRATCHPAD;
  savedArgs = [...args];
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env.QUEUE_SCRATCHPAD;
  else process.env.QUEUE_SCRATCHPAD = savedEnv;
  args.splice(0, args.length, ...savedArgs);
});

const TEMP_SCRATCH = path.join(tmp, 'saved');

describe('the scratchpad of a command', () => {
  it('with none named and none saved it is a folder under the queue data folder', () => {
    const got = T.scratchpadFor(null);
    expect(got).toBe(path.join(path.resolve(FOLDER), 'mission', 'tracks'));
    expect(T.isDefaultScratch(got)).toBe(true);
  });

  it('a named one and a saved one in the temp folder are still used, and the named one wins', () => {
    expect(T.scratchpadFor(TEMP_SCRATCH)).toBe(TEMP_SCRATCH);
    process.env.QUEUE_SCRATCHPAD = path.join(tmp, 'env');
    expect(T.scratchpadFor(TEMP_SCRATCH)).toBe(path.join(tmp, 'env'));
    args.push('--scratchpad', path.join(tmp, 'flag'));
    expect(T.scratchpadFor(TEMP_SCRATCH)).toBe(path.join(tmp, 'flag'));
    expect(T.trackRoots({ id: 'A', scratchpad: TEMP_SCRATCH })).toEqual([path.join(tmp, 'flag'), TEMP_SCRATCH]);
  });

  it('an empty name is no folder, so the command refuses it instead of writing somewhere else', () => {
    args.push('--scratchpad', '');
    expect(T.scratchpadFor(TEMP_SCRATCH)).toBeNull();
  });
});

describe('the work folders of the tracks', () => {
  const o = { tmpdir: tmp, uid: null };

  it('are in the temp folder for the default scratchpad, and in the scratchpad itself for any other', () => {
    const root = T.workRootFor(T.DEFAULT_SCRATCH, o);
    expect(path.dirname(root)).toBe(path.join(tmp, 'queue-track'));
    expect(path.basename(root)).toMatch(/-[0-9a-f]{8}$/);
    expect(T.workRootFor(TEMP_SCRATCH, o)).toBe(TEMP_SCRATCH);
  });

  it('a report is looked for in the work root too, only when the default scratchpad is one of the roots', () => {
    const root = T.workRootFor(T.DEFAULT_SCRATCH, o);
    expect(T.withWorkRoot([T.DEFAULT_SCRATCH, null], o)).toEqual([root, T.DEFAULT_SCRATCH]);
    expect(T.withWorkRoot([TEMP_SCRATCH, null], o)).toEqual([TEMP_SCRATCH]);
  });

  it('a lookup makes no folder, and skips one that is not this user\'s own', () => {
    const calls: string[] = [];
    const fsImpl = {
      mkdirSync: () => calls.push('mkdir'),
      mkdtempSync: () => calls.push('mkdtemp'),
      lstatSync: () => ({ uid: 8, mode: 0o700, isDirectory: () => true }),
    };
    expect(T.withWorkRoot([T.DEFAULT_SCRATCH], { tmpdir: '/t', uid: 7, fsImpl })).toEqual([T.DEFAULT_SCRATCH]);
    expect(calls).toEqual([]);
  });
});

describe('the copy of a result in the data folder', () => {
  const kept = path.join(tmp, 'kept');
  const work = (name: string) => {
    const dir = path.join(tmp, 'work', name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  it('holds the result and the handover, for the task and for its fix round', () => {
    fs.writeFileSync(path.join(work('A'), 'handover.md'), 'the handover\n');
    DR.keepInDataFolder('A', work('A'), 'RESULT 1\n', kept);
    DR.keepInDataFolder('A', work('A-r2'), 'RESULT 2\n', kept);
    expect(fs.readFileSync(path.join(kept, 'A', 'track-result.md'), 'utf8')).toBe('RESULT 1\n');
    expect(fs.readFileSync(path.join(kept, 'A', 'handover.md'), 'utf8')).toBe('the handover\n');
    expect(fs.readFileSync(path.join(kept, 'A-r2', 'track-result.md'), 'utf8')).toBe('RESULT 2\n');
  });

  it('is not made for a folder with another name', () => {
    DR.keepInDataFolder('A', work('B'), 'RESULT\n', kept);
    DR.keepInDataFolder('A', work('A-rx'), 'RESULT\n', kept);
    expect(fs.readdirSync(kept).sort()).toEqual(['A', 'A-r2']);
  });
});

describe('the guards treat the new folder as the data folder', () => {
  const slash = (p: string) => p.replace(/\\/g, '/');

  it('it lies in a store family the register knows, and has no scratchpad folder in its name', () => {
    const rel = slash(path.relative(FOLDER, T.DEFAULT_SCRATCH));
    expect(rel).toBe('mission/tracks');
    expect(SF.family('missions')).toMatchObject({ dir: 'mission', share: 'never' });
    expect(rel).not.toMatch(/scratchpad/i);
  });

  it('a shell write to it is judged as one to the data folder, not as one to a scratchpad', () => {
    const data = '/r/scripts/.queue';
    const heredoc = (dir: string) => `cat > ${dir}/x.md <<'EOF'\nline\nEOF`;
    const inData = SR.finding(heredoc(data))?.rule ?? null;
    expect(inData).not.toBeNull();
    expect(SR.finding(heredoc(`${data}/mission/tracks`))?.rule).toBe(inData);
    const shape = (dir: string) => PS.shapeOf(`echo x > ${dir}/x.md`)?.kind ?? null;
    expect(shape('/t/claude/s/scratchpad')).toBeNull();
    expect(shape(data)).toBe('file write by redirect');
    expect(shape(`${data}/mission/tracks`)).toBe(shape(data));
  });

  it('the write guard gives an agent the same answer there as in mission/, and still protects the queue file', () => {
    const judge = (rel: string) => WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, ...rel.split('/')), folder: FOLDER }) ?? null;
    expect(judge('mission/tracks/prompt-A.md')).toEqual(judge('mission/A.md'));
    expect(judge('queue.json')).not.toBeNull();
    expect(judge('mission/tracks/owner-mark.key') === null).toBe(judge('mission/owner-mark.key') === null);
  });
});
