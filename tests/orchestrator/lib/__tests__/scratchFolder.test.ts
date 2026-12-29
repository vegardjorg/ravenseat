// =============================================================
// scratchFolder.test.ts: where prompts and results go when no scratchpad is named (SCRATCH-OUT-TEMP, cli/tracks.mjs
// scratchpadFor, workRootFor, withWorkRoot; lib/scratchRoots.js keepCopies). No process: the start that writes the
// prompt file, and git status after it, are in tests/orchestrator/__tests__/startChecksFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = '../../../../plugin/scripts/orchestrator';
const WG = require(`${ORCH}/lib/writeGuard.js`) as any;
const PS = require(`${ORCH}/lib/promptShape.js`) as any;
const SF = require(`${ORCH}/lib/store/families.js`) as any;

const SCR = require(`${ORCH}/lib/scratchRoots.js`) as any;
const RS = require(`${ORCH}/lib/logic/resume.js`) as any;

let T: any;
let args: string[];
let FOLDER: string;
beforeAll(async () => {
  T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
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

  // Only Windows has drive letters: elsewhere "c:\x" is a relative name.
  it.runIf(process.platform === 'win32')('TEMP-ROOT-1: a small and a capital drive letter give the same folder', () => {
    const at = (gitRoot: string) => SCR.tempRunFolder({ ...o, gitRoot });
    expect(at('c:\\work\\repo')).toBe(at('C:\\work\\repo'));
    expect(at('d:\\work\\repo')).not.toBe(at('C:\\work\\repo'));
  });

  it('a report is looked for in the work root too, only when the default scratchpad is one of the roots', () => {
    const root = T.workRootFor(T.DEFAULT_SCRATCH, o);
    expect(T.withWorkRoot([T.DEFAULT_SCRATCH, null], o)).toEqual([root, T.DEFAULT_SCRATCH]);
    expect(T.withWorkRoot([TEMP_SCRATCH, null], o)).toEqual([TEMP_SCRATCH]);
  });

  // REVIEW-2612-REST-1: draft-result reads it, since `resume --scratchpad X` does not save X on the task.
  it('the attempt keeps the work root its mission names, also when a live reservation is used again with another one', () => {
    const task: any = { id: 'A', scratchpad: TEMP_SCRATCH };
    const other = path.join(tmp, 'other');
    expect(T.reserveAttempt(task, { scratch: TEMP_SCRATCH }).work_root).toBe(TEMP_SCRATCH);
    T.reserveAttempt(task, { scratch: other });
    expect(task.attempts.map((x: any) => [x.id, x.work_root])).toEqual([['a1', other]]);
    expect(T.reserveAttempt({ id: 'B' }, { scratch: T.DEFAULT_SCRATCH }).work_root).toBe(path.resolve(T.workRootFor(T.DEFAULT_SCRATCH)));
    expect(T.reserveAttempt({ id: 'C' })).not.toHaveProperty('work_root');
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

describe('where the prompt of a round is read', () => {
  const data = path.join(tmp, 'data');
  const at = { folder: data, gitRoot: path.join(tmp, 'repo'), tmpdir: tmp, uid: null };
  const main = path.join(data, 'mission', 'tracks');

  it('only the data folder when the root is the temp work root, where every track can write', () => {
    expect(SCR.promptRoots(SCR.tempRunFolder(at), null, at)).toEqual([main]);
  });

  it('only the data folder when the task has the default scratchpad saved, also for a work root with a random name', () => {
    expect(SCR.promptRoots(path.join(tmp, 'queue-track-Ab12'), main, at)).toEqual([main]);
  });

  it('TEMP-ROOT-1: a task saved with the default scratchpad and resumed with another one: that one first, so its finding references are found', () => {
    expect(SCR.promptRoots(TEMP_SCRATCH, main, at)).toEqual([TEMP_SCRATCH, main]);
    expect(SCR.promptRoots(main, main, at)).toEqual([main]);
  });

  it('TEMP-ROOT-1: never a folder other tracks write in, also one in the shared parent or with a random name and nothing saved', () => {
    const family = path.join(tmp, 'queue-track');
    for (const root of [path.join(family, 'repo-0a1b2c3d'), path.join(tmp, 'queue-track-Ab12Cd')]) expect(SCR.promptRoots(root, null, at), root).toEqual([main]);
    expect(SCR.promptRoots(family, main, at)).toEqual([main]);
    expect(SCR.promptRoots(family, null, at)).toEqual([family, main]); // prepare-track with no --scratchpad, as before
  });

  it('a named scratchpad first, as before', () => {
    expect(SCR.promptRoots(TEMP_SCRATCH, TEMP_SCRATCH, at)).toEqual([TEMP_SCRATCH, main]);
    expect(SCR.promptRoots(TEMP_SCRATCH, undefined, at)).toEqual([TEMP_SCRATCH, main]);
  });
});

describe('the copy of a result in the data folder', () => {
  const kept = path.join(tmp, 'kept');
  const from = path.join(tmp, 'work');
  const written = (rel: string, text: string) => {
    const file = path.join(from, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const read = (rel: string) => fs.readFileSync(path.join(kept, ...rel.split('/')), 'utf8');

  it('holds the result and the handover in the same place, for a task, a fix round and an attempt of a hand run', () => {
    const files = [written('A/track-result.md', 'RESULT 1\n'), written('A/handover.md', 'left\n'), written('A-r2/track-result.md', 'RESULT 2\n'), written('A/a1/track-result.md', 'RESULT 3\n')];
    expect(SCR.keepCopies([...files, null, path.join(from, 'A-r2', 'handover.md')], { id: 'A', from, to: kept })).toEqual([]);
    expect(read('A/track-result.md')).toBe('RESULT 1\n');
    expect(read('A/handover.md')).toBe('left\n');
    expect(read('A-r2/track-result.md')).toBe('RESULT 2\n');
    expect(read('A/a1/track-result.md')).toBe('RESULT 3\n');
    expect(fs.existsSync(path.join(kept, 'A-r2', 'handover.md'))).toBe(false);
  });

  it('is never newer than the original, so the track\'s own folder still wins', () => {
    const file = written('T/track-result.md', 'RESULT\n');
    SCR.keepCopies([file], { id: 'T', from, to: kept });
    expect(fs.statSync(path.join(kept, 'T', 'track-result.md')).mtimeMs).toBeLessThanOrEqual(fs.statSync(file).mtimeMs);
    expect(RS.findTrackReport('T', [from, kept]).report.path).toBe(file);
    fs.rmSync(path.join(from, 'T'), { recursive: true });
    expect(RS.findTrackReport('T', [from, kept]).report.path).toBe(path.join(kept, 'T', 'track-result.md'));
  });

  it('is not made of a file outside the work root or with no work root, and a failed copy is one line', () => {
    const outside = path.join(tmp, 'track-result.md');
    fs.writeFileSync(outside, 'RESULT\n');
    expect(SCR.keepCopies([outside], { id: 'B', from, to: path.join(tmp, 'none') })).toEqual([]);
    expect(SCR.keepCopies([written('B/track-result.md', 'x')], { id: 'B', from: null, to: path.join(tmp, 'none') })).toEqual([]);
    expect(fs.existsSync(path.join(tmp, 'none'))).toBe(false);
    const fsImpl = { ...fs, mkdirSync: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } };
    expect(SCR.keepCopies([written('B/track-result.md', 'x')], { id: 'B', from, to: kept, fsImpl })).toEqual([expect.stringMatching(/^Warning: no copy of .*track-result\.md in .*: EACCES$/)]);
    // A folder (or a link) in the file's place is not followed.
    fs.mkdirSync(path.join(from, 'C', 'track-result.md'), { recursive: true });
    expect(SCR.keepCopies([path.join(from, 'C', 'track-result.md')], { id: 'C', from, to: kept })[0]).toContain('not a plain file');
  });

  describe('keptCopyOf: where the copy of a result is, also after the temp folder was cleared', () => {
    const data = path.join(tmp, 'data');
    const keptRoot = path.join(data, 'mission', 'tracks');
    const gitRoot = path.join(tmp, 'repo');
    const gone = { lstatSync: () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); } };
    // Linux and macOS: uid set, and the temp work root is gone, so the owner check finds none.
    const shared = { folder: data, gitRoot, tmpdir: tmp, uid: 7, fsImpl: gone };
    const named = SCR.tempRunFolder({ ...shared, uid: null });
    const report = (root: string) => path.join(root, 'AG1', 'a1', 'track-result.md');

    it('the shared work root by its name, with uid set and the folder gone', () => {
      expect(SCR.tempRunFolder({ ...shared, make: false })).toBeNull();
      expect(SCR.keptCopyOf(report(named), shared)).toBe(path.join(keptRoot, 'AG1', 'a1', 'track-result.md'));
    });

    it('the random work root the owner check fell back to (queue-track-<random>)', () => {
      expect(SCR.keptCopyOf(report(path.join(tmp, 'queue-track-Ab12Cd')), shared)).toBe(path.join(keptRoot, 'AG1', 'a1', 'track-result.md'));
    });

    it('Windows (no uid): the work root as tempRunFolder names it', () => {
      expect(SCR.keptCopyOf(report(named), { folder: data, gitRoot, tmpdir: tmp, uid: null })).toBe(path.join(keptRoot, 'AG1', 'a1', 'track-result.md'));
    });

    it('none for a file outside a temp work root, in queue-track itself, or no file', () => {
      expect(SCR.keptCopyOf(report(path.join(tmp, 'elsewhere')), shared)).toBeNull();
      expect(SCR.keptCopyOf(path.join(tmp, 'queue-track', 'track-result.md'), shared)).toBeNull();
      expect(SCR.keptCopyOf(null, shared)).toBeNull();
    });
  });

  // PL-FINDING-453: where users share the temp folder and the usual work root is not this user's own, the work root is a
  // new folder with a random name, which a look for the usual one never finds.
  it('keepResult copies from a work root with a random name too (Linux, macOS), and only for a task with the default scratchpad', () => {
    const data = path.join(tmp, 'random-data');
    const gone = { lstatSync: () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); } };
    const at = { folder: data, gitRoot: path.join(tmp, 'repo'), tmpdir: tmp, uid: 7, fsImpl: gone };
    const keptRoot = SCR.defaultScratch(data);
    const inWork = (...parts: string[]) => {
      const file = path.join(tmp, 'queue-track-Ab12Cd', ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'RESULT random\n');
      return file;
    };
    const files = [inWork('R', 'track-result.md'), inWork('R', 'a1', 'handover.md'), inWork('Q', 'track-result.md'), null, undefined];
    T.keepResult({ id: 'R', scratchpad: TEMP_SCRATCH }, files, at);
    expect(fs.existsSync(data)).toBe(false);
    T.keepResult({ id: 'R', scratchpad: keptRoot }, files, at);
    expect(fs.readFileSync(path.join(keptRoot, 'R', 'track-result.md'), 'utf8')).toBe('RESULT random\n');
    expect(fs.existsSync(path.join(keptRoot, 'R', 'a1', 'handover.md'))).toBe(true);
    expect(fs.existsSync(path.join(keptRoot, 'Q'))).toBe(false); // another task's folder
  });

  it('is made of a report under its old name too, which the readers still accept', () => {
    const file = written('O/report.md', 'RESULT old\n');
    expect(SCR.keepCopies([file], { id: 'O', from, to: kept })).toEqual([]);
    expect(read('O/report.md')).toBe('RESULT old\n');
    expect(RS.findTrackReport('O', [kept]).report.text).toBe('RESULT old\n');
  });

  it('is made only of the result files in the task\'s own folder: a path a track names is never copied over another file there', () => {
    const others = ['prompt-V.md', 'track-result.md', 'V/track-result.md', 'V/handover.md', 'rev-V/track-result.md', 'W/prompt-V.md', 'W/judgement.json', 'W2/track-result.md', 'W-r/track-result.md', 'W-r1x/track-result.md', 'W-rest/handover.md', 'V/report.md'];
    for (const rel of others) {
      fs.mkdirSync(path.dirname(path.join(kept, ...rel.split('/'))), { recursive: true });
      fs.writeFileSync(path.join(kept, ...rel.split('/')), 'theirs\n');
    }
    const files = others.map((rel) => written(rel, 'mine\n'));
    expect(SCR.keepCopies([...files, `${from}/W/../V/track-result.md`], { id: 'W', from, to: kept })).toEqual([]);
    expect(others.filter((rel) => read(rel) !== 'theirs\n')).toEqual([]);
    expect(SCR.keepCopies([written('W/track-result.md', 'mine\n'), written('W-r12/handover.md', 'mine\n')], { id: 'W', from, to: kept })).toEqual([]);
    expect([read('W/track-result.md'), read('W-r12/handover.md')]).toEqual(['mine\n', 'mine\n']);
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
    const cmdlet = (dir: string) => PS.shapeOf(`Set-Content ${dir}/x.md line`, { shell: 'powershell', main: true })?.kind ?? null;
    expect(cmdlet('/t/claude/s/scratchpad')).toBeNull();
    expect(cmdlet(data)).toBe('file write by a cmdlet');
    expect(cmdlet(`${data}/mission/tracks`)).toBe(cmdlet(data));
    const shape = (dir: string) => PS.shapeOf(`echo x > ${dir}/x.md`)?.kind ?? null;
    expect(shape('/t/claude/s/scratchpad')).toBeNull();
    expect(shape(data)).toBe('file write by redirect');
    expect(shape(`${data}/mission/tracks`)).toBe(shape(data));
  });

  it('the write guard gives an agent the same verdict there as directly under the data folder: a gate evidence file denied, a plain file not its business', () => {
    const judge = (rel: string) => WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, ...rel.split('/')), folder: FOLDER });
    for (const rel of ['gate-evidence.json', 'prepush-evidence.json', 'gate-evidence.d/run.json']) {
      const direct = judge(rel);
      expect(direct?.reason, rel).toContain(rel.startsWith('prepush') ? 'the pre-push record' : 'the gate evidence store');
      expect(judge(`mission/tracks/${rel}`)?.reason, rel).toContain(rel.startsWith('prepush') ? 'the pre-push record' : 'the gate evidence store');
    }
    // It guards the state files, not the folder: Claude Code itself keeps an isolated agent out of the main checkout.
    expect(judge('prompt-A.md')).toBeNull();
    expect(judge('mission/tracks/prompt-A.md')).toBeNull();
    expect(judge('queue.json')?.reason).toContain('the queue');
  });
});
