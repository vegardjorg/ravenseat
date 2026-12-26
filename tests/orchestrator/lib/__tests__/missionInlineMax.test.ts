// =============================================================
// missionInlineMax.test.ts: a long inline mission moves to <dataFolder>/mission/<id>.md (roadmap 2c3 MISSION-INLINE-MAX).
//
// Why: a task without documents keeps its whole text in queue.json, and queue.json is read and written by every CLI
// command and every board refresh. A mission longer than 16000 characters (fixed since SETTINGS-CUT-B1R; the
// queue.missionInlineMax setting is retired) is written to the mission folder by add and edit, in the same form the board and batch pack use, and the
// task stores the path. The agent's mission build reads the file as it always read a mission file.
//
// Proven where it is enforced: the pure rules in lib/missionInline.js, and queue.mjs (add, edit, trackFile)
// plus cli/context.mjs readMission against temporary folders, never the real queue.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MI = require('../../../../plugin/scripts/orchestrator/lib/missionInline.js') as {
  DEFAULT_MAX: number;
  inlineMax: (config: unknown) => number;
  needsMove: (mission: unknown, max: number) => boolean;
  sizeKb: (text: string) => number;
  chooseFile: (
    dir: string,
    id: string,
    text: string,
    o?: { fsLike?: unknown },
  ) => { file?: string; reused?: boolean; renamed?: boolean; error?: string };
  noteLine: (m: { id: string; path: string; kb: number; renamed?: boolean; reused?: boolean; taken?: string }) => string;
};

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(ORCH, 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

type Task = Record<string, unknown> & { id: string; mission?: string };

/** A text of `n` characters with line breaks, so it is never mistaken for a path. */
const longText = (n: number, seed = 'x') => {
  const line = `${seed} The mission says what to build and how to check it. `;
  let s = '## Mission\n\n';
  while (s.length < n) s += `${line}\n`;
  return s.slice(0, n);
};

// ---- Pure ----------------------------------------------------------------------------------------------------------

describe('missionInline (pure)', () => {
  it('the limit is fixed at 16000: a leftover queue.missionInlineMax (retired, SETTINGS-CUT-B1R) changes nothing', () => {
    expect(MI.DEFAULT_MAX).toBe(16000);
    expect(MI.inlineMax({})).toBe(16000);
    for (const left of [0, 500, -1, 1.5, '200', null, true])
      expect(MI.inlineMax({ queue: { missionInlineMax: left } })).toBe(16000);
  });

  it('only a string longer than the limit moves, and never with the limit at 0', () => {
    expect(MI.needsMove('a'.repeat(101), 100)).toBe(true);
    expect(MI.needsMove('a'.repeat(100), 100)).toBe(false);
    expect(MI.needsMove('a'.repeat(5000), 0)).toBe(false);
    expect(MI.needsMove(undefined, 100)).toBe(false);
    expect(MI.needsMove({ text: 'x' }, 1)).toBe(false);
  });

  it('the size in KB is rounded and never 0', () => {
    expect(MI.sizeKb('a')).toBe(1);
    expect(MI.sizeKb('a'.repeat(20 * 1024))).toBe(20);
  });

  it('chooseFile: a free <id>.md, the same text reused, other text never overwritten (<id>+2.md)', () => {
    const files: Record<string, string> = {};
    const fsLike = {
      statSync: (f: string) => {
        if (!(f in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return { isFile: () => true };
      },
      readFileSync: (f: string) => files[f],
    };
    const dir = path.join('d', 'mission');
    const at = (n: string) => path.join(dir, n);
    expect(MI.chooseFile(dir, 'A', 'text', { fsLike })).toEqual({ file: at('A.md'), reused: false, renamed: false });
    files[at('A.md')] = 'text';
    expect(MI.chooseFile(dir, 'A', 'text', { fsLike })).toEqual({ file: at('A.md'), reused: true, renamed: false });
    files[at('A.md')] = 'other';
    expect(MI.chooseFile(dir, 'A', 'text', { fsLike })).toEqual({ file: at('A+2.md'), reused: false, renamed: true });
    files[at('A+2.md')] = 'other too';
    expect(MI.chooseFile(dir, 'A', 'text', { fsLike })).toEqual({ file: at('A+3.md'), reused: false, renamed: true });
  });

  it('chooseFile refuses when no free name is left, and a folder in the way is skipped', () => {
    const fsLike = {
      statSync: (f: string) => ({ isFile: () => !f.endsWith('B.md') }),
      readFileSync: () => 'taken',
    };
    const r = MI.chooseFile('m', 'B', 'text', { fsLike });
    expect(r.file).toBeUndefined();
    expect(r.error).toMatch(/no free file name/);
  });

  it('the NOTE line', () => {
    expect(MI.noteLine({ id: 'T1', path: 'scripts/.queue/mission/T1.md', kb: 18 })).toBe(
      'NOTE: T1: the mission (18 KB) was moved to scripts/.queue/mission/T1.md to keep queue.json small; the agent reads it as before.',
    );
    expect(MI.noteLine({ id: 'T1', path: 'm/T1+2.md', kb: 18, renamed: true, taken: 'm/T1.md' })).toBe(
      'NOTE: T1: the mission (18 KB) was moved to m/T1+2.md to keep queue.json small; the agent reads it as before. ' +
        'm/T1.md already holds other text, so it was left as it is.',
    );
    expect(MI.noteLine({ id: 'T1', path: 'm/T1.md', kb: 18, reused: true })).toBe(
      'NOTE: T1: the mission (18 KB) was moved to m/T1.md to keep queue.json small; the agent reads it as before. ' +
        'The file already held this text.',
    );
  });
});

// ---- queue.mjs against a temporary folder -------------------------------------------------------------------------

/** A temporary queue (data folder = QUEUE_ROOT, so a mission path is "mission/<id>.md") with an optional limit. */
function project(config: object = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-mission-max-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-11-01T00:00:00.000Z', limits: {}, resolved: [], tasks: [] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  // The owner mark (lib/ownerMark.js) is new per project key; this test compares whole missions, so it is off here.
  fs.writeFileSync(configFile, JSON.stringify({ injection: { ownerMark: false }, ...config }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const tasks = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Task[];
  const get = (id: string) => tasks().find((t) => t.id === id)!;
  const task = (id: string, mission: string) => ({
    id,
    title: `Task ${id}`,
    domain: 'dom',
    class: 'K',
    mission,
    value: 5,
    content_min: 120,
  });
  const add = (id: string, mission: string, ...flags: string[]) => {
    const file = path.join(folder, `add-${id}.json`);
    fs.writeFileSync(file, JSON.stringify(task(id, mission)));
    return run('add', '--file', file, ...flags);
  };
  return { folder, env, run, tasks, get, task, add, missionDir: path.join(folder, 'mission') };
}

/** A mission length just over the fixed limit, and its size in KB for the NOTE line. */
const OVER = 17000;
const KB = MI.sizeKb(longText(OVER));

const NOTE = (id: string, p: string, kb: number) =>
  `NOTE: ${id}: the mission (${kb} KB) was moved to ${p} to keep queue.json small; the agent reads it as before.`;

describe('queue.mjs add and edit move a long inline mission', () => {
  it('under the limit nothing changes: the text stays inline and no file is written', () => {
    const p = project();
    const text = longText(16000);
    const r = p.add('U1', text);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(p.get('U1').mission).toBe(text);
    expect(fs.existsSync(p.missionDir)).toBe(false);
    expect(r.out).not.toContain('NOTE:');
  }, 60_000);

  it('over the limit (default 16000) the text moves to mission/<id>.md, the path is stored, the text is intact', () => {
    const p = project();
    const text = longText(20000);
    const r = p.add('O1', text);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(p.get('O1').mission).toBe('mission/O1.md');
    expect(fs.readFileSync(path.join(p.missionDir, 'O1.md'), 'utf8')).toBe(text);
    expect(r.out.split('\n')).toContain(NOTE('O1', 'mission/O1.md', MI.sizeKb(text)));
    // queue.json no longer carries the text.
    expect(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).not.toContain(text.slice(0, 200));
  }, 60_000);

  it('an existing file with other text is never overwritten: the mission goes to <id>+2.md and the line says so', () => {
    const p = project();
    fs.mkdirSync(p.missionDir);
    fs.writeFileSync(path.join(p.missionDir, 'C1.md'), 'the board wrote this');
    const text = longText(OVER);
    const r = p.add('C1', text);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(p.missionDir, 'C1.md'), 'utf8')).toBe('the board wrote this');
    expect(fs.readFileSync(path.join(p.missionDir, 'C1+2.md'), 'utf8')).toBe(text);
    expect(p.get('C1').mission).toBe('mission/C1+2.md');
    expect(r.out).toContain(
      `${NOTE('C1', 'mission/C1+2.md', KB)} mission/C1.md already holds other text, so it was left as it is.`,
    );
  }, 60_000);

  it('an existing file with the same text is reused, not written again', () => {
    const p = project();
    const text = longText(OVER);
    fs.mkdirSync(p.missionDir);
    fs.writeFileSync(path.join(p.missionDir, 'S1.md'), text);
    const r = p.add('S1', text);
    expect(r.code).toBe(0);
    expect(p.get('S1').mission).toBe('mission/S1.md');
    expect(fs.readdirSync(p.missionDir)).toEqual(['S1.md']);
    expect(r.out).toContain('The file already held this text.');
  }, 60_000);

  it('edit moves a long mission as well, and the changelog holds the path, not the text', () => {
    const p = project();
    expect(p.add('E1', 'Short.').code).toBe(0);
    const text = longText(OVER);
    const r = p.run('edit', 'E1', '--json', JSON.stringify({ mission: text }));
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(p.get('E1').mission).toBe('mission/E1.md');
    expect(fs.readFileSync(path.join(p.missionDir, 'E1.md'), 'utf8')).toBe(text);
    expect(r.out).toContain(NOTE('E1', 'mission/E1.md', KB));
    const queue = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    expect(JSON.stringify(queue.changelog)).not.toContain(text.slice(0, 200));
    // An edit of another field leaves an inline mission alone.
    expect(p.add('E2', 'Short too.').code).toBe(0);
    expect(p.run('edit', 'E2', '--json', JSON.stringify({ title: 'Renamed' })).out).not.toContain('NOTE:');
    expect(p.get('E2').mission).toBe('Short too.');
  }, 60_000);

  it('--answer-json (add, edit, also with --json input) carries the moved path and prints no NOTE line', () => {
    const p = project();
    const text = longText(OVER);
    const a = p.add('J1', text, '--answer-json');
    expect(a.code).toBe(0);
    expect(a.out.trim().split('\n')).toHaveLength(1);
    const aj = JSON.parse(a.out);
    expect(aj.ok).toBe(true);
    expect(aj.missionMoved).toEqual([{ id: 'J1', path: 'mission/J1.md', kb: KB, chars: OVER, renamed: false, reused: false }]);

    expect(p.add('J2', 'Short.').code).toBe(0);
    const e = p.run('edit', 'J2', '--json', JSON.stringify({ mission: longText(OVER, 'y') }), '--answer-json');
    expect(e.code).toBe(0);
    expect(e.out.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(e.out).missionMoved).toEqual([
      { id: 'J2', path: 'mission/J2.md', kb: KB, chars: OVER, renamed: false, reused: false },
    ]);

    // add --json '{...}' (the task as JSON input) with --answer-json: the same one JSON line.
    const text3 = longText(OVER, 'z');
    const j = p.run('add', '--json', JSON.stringify(p.task('J3', text3)), '--answer-json');
    expect(j.err).toBe('');
    expect(j.code).toBe(0);
    expect(j.out.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(j.out).missionMoved).toEqual([
      { id: 'J3', path: 'mission/J3.md', kb: KB, chars: OVER, renamed: false, reused: false },
    ]);
    expect(p.get('J3').mission).toBe('mission/J3.md');
    expect(fs.readFileSync(path.join(p.missionDir, 'J3.md'), 'utf8')).toBe(text3);
    // The same --json input without --answer-json prints the NOTE line with the text answer.
    const k = p.run('add', '--json', JSON.stringify(p.task('J5', longText(OVER, 'w'))));
    expect(k.out).toContain(NOTE('J5', 'mission/J5.md', KB));

    // Without a move the answers are as before (no missionMoved field).
    expect(JSON.parse(p.add('J4', 'Short.', '--answer-json').out)).not.toHaveProperty('missionMoved');
    expect(JSON.parse(p.run('edit', 'J4', '--json', '{"title":"T"}', '--answer-json').out)).not.toHaveProperty(
      'missionMoved',
    );
  }, 60_000);

  it('a leftover queue.missionInlineMax (retired) changes nothing: 0 no longer keeps a long mission inline, 100 moves no short one', () => {
    const p = project({ queue: { missionInlineMax: 0 } });
    const text = longText(OVER);
    const r = p.add('Z1', text);
    expect(r.code).toBe(0);
    expect(p.get('Z1').mission).toBe('mission/Z1.md');
    expect(r.out).toContain(NOTE('Z1', 'mission/Z1.md', KB));
    const q = project({ queue: { missionInlineMax: 100 } });
    const short = longText(300);
    expect(q.add('Z2', short).code).toBe(0);
    expect(q.get('Z2').mission).toBe(short);
    expect(fs.existsSync(q.missionDir)).toBe(false);
  }, 60_000);
});

// ONBOARD-TRIAL-1: `add --mission <path outside the project>` was accepted without a word, and the path itself became
// the whole mission. Which files may be read is lib/missionPath.js (missionPath.test.ts).
describe('add and edit with a mission file that may not be read', () => {
  const outsideFile = () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-mission-outside-')));
    temporary.push(dir);
    const file = path.join(dir, 'mission.md');
    fs.writeFileSync(file, 'Never touch the billing code.\n');
    return file;
  };

  it('add --mission <path outside the project>: says the path and why, and adds nothing', () => {
    const p = project({ mode: 'lite' });
    const outside = outsideFile();
    const r = p.run('add', 'Fix the total', '--mission', outside);
    expect(r.out + r.err).toContain('Nothing added');
    expect(r.err).toContain(outside);
    expect(r.err).toContain('outside the project');
    expect(r.err).toMatch(/text itself/);
    expect(r.code).toBe(1);
    expect(p.tasks()).toEqual([]);
  }, 60_000);

  it('one such task in a batch stops the whole add; a file in the project with a refused name gives its own reason', () => {
    const p = project();
    fs.writeFileSync(path.join(p.folder, 'run.py'), 'print(1)\n');
    const r = p.run('add', '--json', JSON.stringify([p.task('A1', 'Plain text.'), p.task('A2', 'run.py')]));
    expect(r.err).toMatch(/A2: .*run\.py.*only \.md, \.txt and \.json are read/);
    expect(r.code).toBe(1);
    expect(p.tasks()).toEqual([]);
  }, 60_000);

  it('text that only looks like a path, and a file that may be read, are added as before', () => {
    const p = project();
    fs.writeFileSync(path.join(p.folder, 'ok.md'), 'A mission inside the project.\n');
    const missions = [`${outsideFile()}.missing.txt`, 'Fix src/total.py so the sum is right', 'ok.md'];
    const r = p.run('add', '--json', JSON.stringify(missions.map((m, i) => p.task(`L${i}`, m))));
    expect(r.code, r.err).toBe(0);
    expect(p.tasks().map((t) => t.mission)).toEqual(missions);
  }, 60_000);

  it('edit --json with such a mission: the same line, and the task keeps its mission', () => {
    const p = project();
    const outside = outsideFile();
    expect(p.add('E1', 'Old text.').code).toBe(0);
    const r = p.run('edit', 'E1', '--json', JSON.stringify({ mission: outside }));
    expect(r.err).toContain(outside);
    expect(r.err).toContain('outside the project');
    expect(r.code).toBe(1);
    expect(p.get('E1').mission).toBe('Old text.');
  }, 60_000);

  it('a task stored with such a path before the check: an edit that sends the path along unchanged lands, a new one is refused', () => {
    const p = project();
    const stored = outsideFile();
    seedQueue(p.folder, { projects: {}, tasks: [{ ...p.task('S1', stored), status: 'waiting' }], extra: { limits: {} } });
    const same = p.run('edit', 'S1', '--json', JSON.stringify({ mission: stored, title: 'Renamed' }));
    expect(same.code, same.err).toBe(0);
    expect(p.get('S1')).toMatchObject({ title: 'Renamed', mission: stored });
    const other = p.run('edit', 'S1', '--json', JSON.stringify({ mission: outsideFile(), title: 'Again' }));
    expect(other.err).toContain('outside the project');
    expect(other.code).toBe(1);
    expect(p.get('S1')).toMatchObject({ title: 'Renamed', mission: stored });
  }, 60_000);

  it.each(['EACCES', 'EPERM'])('a path the system will not let the queue look at (%s) counts as a file and stops the add', (code) => {
    const p = project();
    const locked = path.join(path.dirname(outsideFile()), 'locked.md');
    // File modes do not lock a file for its owner on Windows or for root, so a preload makes stat fail for this one path.
    const preload = path.join(p.folder, 'locked-stat.cjs');
    fs.writeFileSync(
      preload,
      "const fs = require('node:fs');\nconst real = fs.statSync;\n" +
        `fs.statSync = (f, ...rest) => {\n  if (String(f) === ${JSON.stringify(locked)}) throw Object.assign(new Error('locked'), { code: '${code}' });\n` +
        '  return real(f, ...rest);\n};\n',
    );
    const r = spawnSync(process.execPath, ['--require', preload, QUEUE, 'add', '--json', JSON.stringify(p.task('P1', locked))], { encoding: 'utf8', env: p.env });
    expect(r.stderr).toContain('Nothing added');
    expect(r.stderr).toContain(locked);
    expect(r.status).toBe(1);
    expect(p.tasks()).toEqual([]);
  }, 60_000);
});

// ---- The agent's mission build reads the moved file exactly as before ---------------------------------------------

describe('the agent reads a moved mission exactly as an inline one', () => {
  /**
   * Adds T with `text`, marks it picked (as pick would) and returns the track file trackFile writes for it. With
   * `inline` the text is put back into queue.json by hand (the limit is fixed, so no setting keeps it inline).
   */
  const trackFor = (text: string, inline = false) => {
    const p = project();
    expect(p.add('T', text).code).toBe(0);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.assign(q.tasks[0], { status: 'picked', picked_by: 'tester', branch: 'queue/T' }, inline ? { mission: text } : {});
    fs.writeFileSync(file, JSON.stringify(q));
    const out = path.join(p.folder, 'track.md');
    const r = p.run('trackFile', 'T', '--out', out);
    expect(r.code, r.err + r.out).toBe(0);
    return { p, track: fs.readFileSync(out, 'utf8') };
  };

  it('trackFile gives the same track block for the moved mission as for the same text inline', () => {
    const text = longText(OVER);
    const moved = trackFor(text);
    const inline = trackFor(text, true);
    expect(moved.p.get('T').mission).toBe('mission/T.md');
    expect(inline.p.get('T').mission).toBe(text);
    expect(moved.track).toContain(text);
    expect(moved.track).toBe(inline.track);
  }, 60_000);

  it('readMission (cli/context.mjs) returns the moved text and its path', () => {
    const p = project();
    const text = longText(OVER);
    expect(p.add('R1', text).code).toBe(0);
    // A small script in the temporary folder imports context.mjs with the same environment as the CLI.
    const script = path.join(p.folder, 'read-mission.mjs');
    fs.writeFileSync(
      script,
      `import { readMission, read } from ${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'context.mjs')).href)};\n` +
        "const o = read().tasks.find((x) => x.id === 'R1');\n" +
        'process.stdout.write(JSON.stringify(readMission(o)));\n',
    );
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: p.env });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ text, path: 'mission/R1.md' });
  }, 60_000);
});

// cicd-RV62 (review of FRICTION-SMALL-1, tests#1 L1): the --answer-json answers of add and edit carry the
// `parkedDependency` key (cli/tasks.mjs, cli/taskEdit.mjs) when a new depends_on names a parked task, and leave it out
// otherwise. The warning text itself is unit-tested in parkDeps.test.ts; here only the key in the CLI answer.
describe('the parkedDependency key in the add and edit --answer-json answers', () => {
  it('add and edit name a new dependency on a parked task; without one the key is absent', () => {
    const p = project();
    const parked = { by: 'owner', at: new Date().toISOString(), reason: 'scope freeze' };
    fs.writeFileSync(
      path.join(p.folder, 'queue.json'),
      JSON.stringify({ created: '2026-11-01T00:00:00.000Z', limits: {}, resolved: [], tasks: [{ ...p.task('PARK-1', 'Parked.'), status: 'waiting', parked }] }),
    );
    const lastJson = (out: string) => JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? 'null');
    const dep = p.run('add', '--json', JSON.stringify({ ...p.task('NEW-1', 'Short.'), depends_on: ['PARK-1'] }), '--answer-json');
    expect(dep.code, dep.err).toBe(0);
    expect(lastJson(dep.out).parkedDependency).toEqual([expect.stringContaining('PARK-1')]);
    const free = p.run('add', '--json', JSON.stringify(p.task('NEW-2', 'Short.')), '--answer-json');
    expect(free.code, free.err).toBe(0);
    expect(lastJson(free.out)).not.toHaveProperty('parkedDependency');
    const edit = p.run('edit', 'NEW-2', '--json', JSON.stringify({ depends_on: ['PARK-1'] }), '--answer-json');
    expect(edit.code, edit.err).toBe(0);
    expect(lastJson(edit.out).parkedDependency).toEqual([expect.stringContaining('PARK-1')]);
  }, 60_000);
});

// TASKQ-HINTS-1: the add-time hints through queue.mjs (the rules are unit-tested in ownershipHints.test.ts and
// startChecks.test.ts): an orchestrator-written guard task without must-never words is added with one WARNING, a task that
// owns one side of a mirror pair gets the MIRROR HINT with a ready --files fix, and an edit of a running task's mission
// says the add checks as warnings while the edit lands. Run from the temporary folder, so no track branch is seen.
describe('TASKQ-HINTS-1: add and edit print the mirror hint and the guard warning, never refuse on them', () => {
  const O = 'plugin/scripts/orchestrator/';
  const inFolder = (p: ReturnType<typeof project>) => {
    const env: Record<string, string | undefined> = { ...p.env };
    for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
    return (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: p.folder });
      return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
    };
  };

  it('add --file: a guard task from the orchestrator is added with one warning, and the mirror hint is printed', () => {
    const p = project();
    const file = path.join(p.folder, 'add-g1.json');
    const g1 = {
      ...p.task('G1', 'Change the add path.'),
      title: 'Push guard for chat lines',
      added_by: 'orchestrator-1812',
      owned_files: [`${O}cli/tasks.mjs`],
      acceptance: ['A push line is refused (test)'],
    };
    fs.writeFileSync(file, JSON.stringify([g1]));
    const r = inFolder(p)('add', '--file', file);
    expect(r.code, r.err).toBe(0);
    expect(p.tasks().map((t) => t.id)).toEqual(['G1']);
    // One line at the add (ADD-ONE-LINE-1), and each warning in full with --warnings.
    expect(r.out.split(/\r?\n/).filter((l) => /^(WARNING|NOTE|MIRROR HINT)/.test(l)), r.out).toHaveLength(1);
    const lines = inFolder(p)('add', '--warnings', 'G1').out.split(/\r?\n/);
    expect(lines.filter((l) => l.startsWith('WARNING: G1: a guard task ('))).toHaveLength(1);
    const mirror = lines.filter((l) => l.startsWith('MIRROR HINT G1: '));
    expect(mirror).toHaveLength(1);
    expect(mirror[0]).toContain(`edit G1 --files ${O}cli/tasks.mjs,${O}cli/taskEdit.mjs`);
  }, 60_000);

  it('edit --json mission on a running task: warnings only, and the edit lands', () => {
    const p = project();
    const running = {
      ...p.task('R1', 'Old mission.'),
      status: 'running',
      started: '2026-12-18T00:00:00.000Z',
      added_by: 'orchestrator',
      owned_files: [`${O}merge-track.mjs`],
    };
    seedQueue(p.folder, { projects: {}, tasks: [running], extra: { limits: {} } });
    const mission = 'New mission for the merge.\n\n## Content\n1. a\n2. b\n3. c\n4. d\n5. e\n6. f\n';
    const r = inFolder(p)('edit', 'R1', '--json', JSON.stringify({ mission }));
    expect(r.code, r.err).toBe(0);
    expect(p.get('R1').mission).toBe(mission);
    expect(r.out).toContain('WARNING: R1: a K task with 6 numbered content points (over 5)');
    expect(r.out).toContain('MIRROR HINT R1: ');
    expect(r.out).toMatch(/WARNING: R1: strict add .*no acceptance.*\(an edit is not refused on it\)/);
  }, 60_000);

  // The rule text is the same in startChecks guardWordLine and missionText mustNeverWarning, so a D+ task from the
  // orchestrator meets both: cli/tasks.mjs and cli/taskEdit.mjs print one of the two, not both.
  it('a D+ guard task from the orchestrator gets exactly one guard WARNING, through add and through edit', () => {
    const p = project();
    const file = path.join(p.folder, 'add-d1.json');
    const d1 = {
      ...p.task('D1', 'Tighten the check.'),
      class: 'D+',
      added_by: 'orchestrator-1812',
      owned_files: ['lib/check.js'],
      acceptance: ['A bad line is refused (test)'],
    };
    fs.writeFileSync(file, JSON.stringify([d1]));
    const add = inFolder(p)('add', '--file', file);
    expect(add.code, add.err).toBe(0);
    expect(p.tasks().map((t) => t.id)).toEqual(['D1']);
    const guardLines = (out: string) => out.split(/\r?\n/).filter((l) => l.startsWith('WARNING: D1: a guard task (class D+)'));
    expect(guardLines(inFolder(p)('add', '--warnings', 'D1').out)).toHaveLength(1);
    const edit = inFolder(p)('edit', 'D1', '--json', JSON.stringify({ mission: 'Tighten the check, second take.' }));
    expect(edit.code, edit.err).toBe(0);
    expect(p.get('D1').mission).toBe('Tighten the check, second take.');
    expect(guardLines(edit.out)).toHaveLength(1);
  }, 60_000);

  // lib/ownershipHints.js testImporterHints with its real readers: fs and `git grep -l -w -F` in a temporary git repo.
  it('add names the tracked test file that imports an owned source file, and leaves out <stem>.test and an unrelated test', () => {
    const p = project();
    const repo = path.join(p.folder, 'repo');
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), text);
    };
    write('lib/widgetCore.js', 'module.exports = { size: () => 1 };\n');
    write('tests/panel.test.ts', "import w from '../lib/widgetCore.js';\nit('x', () => w);\n");
    write('tests/widgetCore.test.ts', "import w from '../lib/widgetCore.js';\nit('y', () => w);\n");
    write('tests/other.test.ts', "// widgetCore is only named here\nimport o from '../lib/other.js';\n");
    execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
    const file = path.join(p.folder, 'add-w1.json');
    fs.writeFileSync(file, JSON.stringify([{ ...p.task('W1', 'Change the widget size.'), owned_files: ['lib/widgetCore.js'] }]));
    const r = inFolder(p)('add', '--file', file);
    expect(r.code, r.err).toBe(0);
    const notes = inFolder(p)('add', '--warnings', 'W1').out.split(/\r?\n/).filter((l) => l.startsWith('NOTE: W1: test files that import'));
    expect(notes).toEqual([
      'NOTE: W1: test files that import its owned source files directly and the task does not own: tests/panel.test.ts. ' +
        'If the change breaks what they test: ravenseat edit W1 --add-files tests/panel.test.ts',
    ]);
  }, 60_000);
});
