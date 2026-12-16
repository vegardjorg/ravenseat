// =============================================================
// missionPath.test.ts: the one mission path rule for the board and the CLI (MISSION-PATH-1, audit AU-SEC-20261211 F-865;
// lib/missionPath.js resolveMissionPath, used by cli/context.mjs missionFile/readMission and
// queue-board/data/state.mjs missionFor).
//
// Locks: an absolute path outside the project, `../`, `.env`, `.claude/settings.local.json`, a secret name, a wrong
// extension and a link (junction) out are refused and never read; a scripts/.queue/mission(s)/*.md file and a
// plain docs/*.md file are read; text is not a path. Runs on temporary folders only, never the real project.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const MP = require('../../../../plugin/scripts/orchestrator/lib/missionPath.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mission-path-')));
afterAll(() => {
  // Unlink the junction first, so removing the tree never follows it.
  try {
    fs.unlinkSync(path.join(root, 'docs', 'out'));
  } catch {
    /* already gone */
  }
  fs.rmSync(base, { recursive: true, force: true });
});

const root = path.join(base, 'project');
const outside = path.join(base, 'outside');
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
put(path.join(outside, 'secret.md'), 'OUTSIDE');
put(path.join(root, '.env'), 'TOKEN=fake-x');
put(path.join(root, '.env.md'), 'fake env');
put(path.join(root, '.claude', 'settings.local.json'), '{}');
put(path.join(root, 'scripts', '.queue', 'mission', 'A-1.md'), 'MISSION A');
put(path.join(root, 'scripts', '.queue', 'missions', 'B-1.md'), 'MISSION B');
put(path.join(root, 'scripts', '.queue', 'queue.json'), '{}');
put(path.join(root, 'scripts', '.queue', 'mission', '.hidden.md'), 'x');
put(path.join(root, 'docs', 'plan.md'), 'PLAN');
put(path.join(root, 'docs', 'credentials.json'), '{}');
put(path.join(root, 'docs', 'run.sh'), 'echo');
fs.symlinkSync(outside, path.join(root, 'docs', 'out'), process.platform === 'win32' ? 'junction' : 'dir');

const opts = { roots: [root] };
const resolve = (s: string) => MP.resolveMissionPath(s, opts);

describe('missionPath: refused paths are never read', () => {
  it('refuses an absolute path outside the project', () => {
    expect(resolve(path.join(outside, 'secret.md'))).toEqual({ refused: expect.any(String) });
  });
  it('refuses ../ out of the root', () => {
    expect(resolve('../outside/secret.md')).toEqual({ refused: expect.any(String) });
    expect(resolve('docs/../../outside/secret.md')).toEqual({ refused: expect.any(String) });
  });
  it('refuses .env and env style names', () => {
    expect(resolve('.env')).toEqual({ refused: expect.any(String) });
    expect(resolve('.env.md')).toEqual({ refused: expect.any(String) });
  });
  it('refuses .claude/settings.local.json (a hidden part)', () => {
    expect(resolve('.claude/settings.local.json')).toEqual({ refused: expect.any(String) });
    expect(resolve('.claude\\settings.local.json')).toEqual({ refused: expect.any(String) });
  });
  it('refuses a link (junction) out of the project', () => {
    expect(resolve('docs/out/secret.md')).toEqual({ refused: expect.any(String) });
  });
  it('refuses credential names, other extensions and hidden parts inside the mission folder', () => {
    expect(resolve('docs/credentials.json')).toEqual({ refused: expect.any(String) });
    expect(resolve('docs/run.sh')).toEqual({ refused: expect.any(String) });
    expect(resolve('scripts/.queue/queue.json')).toEqual({ refused: expect.any(String) });
    expect(resolve('scripts/.queue/mission/.hidden.md')).toEqual({ refused: expect.any(String) });
  });
});

describe('missionPath: allowed mission files are read', () => {
  it('reads a scripts/.queue/mission and scripts/.queue/missions file', () => {
    const a = resolve('scripts/.queue/mission/A-1.md');
    expect(a?.file).toBe(path.join(root, 'scripts', '.queue', 'mission', 'A-1.md'));
    expect(fs.readFileSync(a.file, 'utf8')).toBe('MISSION A');
    expect(resolve('scripts/.queue/missions/B-1.md')?.file).toBe(path.join(root, 'scripts', '.queue', 'missions', 'B-1.md'));
  });
  it('reads a plain docs file and an absolute path inside the root', () => {
    expect(resolve('docs/plan.md')?.file).toBe(path.join(root, 'docs', 'plan.md'));
    expect(resolve(path.join(root, 'docs', 'plan.md'))?.file).toBe(path.join(root, 'docs', 'plan.md'));
  });
  it('allows the data folder mission dir when it is not the default', () => {
    put(path.join(root, '.queue-data', 'mission', 'C-1.md'), 'MISSION C');
    const found = MP.resolveMissionPath('.queue-data/mission/C-1.md', { roots: [root], dataFolder: path.join(root, '.queue-data') });
    expect(found?.file).toBe(path.join(root, '.queue-data', 'mission', 'C-1.md'));
    expect(resolve('.queue-data/mission/C-1.md')).toEqual({ refused: expect.any(String) });
  });
  it('reads from a data folder outside the project (temp queue, QUEUE_DIR), with the same name and link rules (HOTFIX-142)', () => {
    const data = path.join(base, 'queue-data');
    put(path.join(data, 'source', 'VA-1.md'), 'MISSION VA');
    put(path.join(data, 'mission', 'VA-S1.md'), 'MISSION PACK');
    put(path.join(data, '.env'), 'TOKEN=fake-x');
    put(path.join(data, 'credentials.json'), '{}');
    put(path.join(data, '.hidden', 'x.md'), 'x');
    const withData = (s: string) => MP.resolveMissionPath(s, { roots: [root], dataFolder: data });
    expect(withData(path.join(data, 'source', 'VA-1.md'))?.file).toBe(path.join(data, 'source', 'VA-1.md'));
    expect(withData(path.join(data, 'mission', 'VA-S1.md'))?.file).toBe(path.join(data, 'mission', 'VA-S1.md'));
    expect(withData('docs/plan.md')?.file).toBe(path.join(root, 'docs', 'plan.md'));
    expect(withData(path.join(data, '.env'))).toEqual({ refused: expect.any(String) });
    expect(withData(path.join(data, 'credentials.json'))).toEqual({ refused: expect.any(String) });
    expect(withData(path.join(data, '.hidden', 'x.md'))).toEqual({ refused: expect.any(String) });
    expect(withData(path.join(outside, 'secret.md'))).toEqual({ refused: expect.any(String) });
    // Without the data folder the same path is outside the project.
    expect(resolve(path.join(data, 'source', 'VA-1.md'))).toEqual({ refused: expect.any(String) });
  });
  it('a data folder inside the project adds no root: its hidden parts stay refused', () => {
    const inside = { roots: [root], dataFolder: path.join(root, 'scripts', '.queue') };
    expect(MP.resolveMissionPath(path.join(root, 'scripts', '.queue', 'queue.json'), inside)).toEqual({ refused: expect.any(String) });
    expect(MP.resolveMissionPath('scripts/.queue/mission/A-1.md', inside)?.file).toBe(path.join(root, 'scripts', '.queue', 'mission', 'A-1.md'));
  });
  it('tries the next root when the first one lacks the file', () => {
    const empty = path.join(base, 'empty');
    fs.mkdirSync(empty, { recursive: true });
    expect(MP.resolveMissionPath('docs/plan.md', { roots: [empty, root] })?.file).toBe(path.join(root, 'docs', 'plan.md'));
  });
  it('gives null for text and for a missing allowed file', () => {
    expect(resolve('Build the thing\nwith two lines')).toBeNull();
    expect(resolve('')).toBeNull();
    expect(resolve('docs/missing.md')).toBeNull();
  });
});

describe('missionPath: readMissionText (hook-context classFor)', () => {
  it('gives the text itself for a multi-line mission and the file text for an allowed path', () => {
    expect(MP.readMissionText('Build\nit', opts)).toBe('Build\nit');
    expect(MP.readMissionText('scripts/.queue/mission/A-1.md', opts)).toBe('MISSION A');
  });
  it('never reads a refused path: outside, ../, .env, .claude settings, a link out', () => {
    for (const s of [path.join(outside, 'secret.md'), '../outside/secret.md', '.env', '.claude/settings.local.json', 'docs/out/secret.md'])
      expect(MP.readMissionText(s, opts)).toBeNull();
  });
});

describe('missionPath: every mission read goes through the shared rule (A2)', () => {
  const src = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator', rel), 'utf8');
  // The old pattern: path.resolve(root, <mission>) read straight with readFileSync.
  const noOwnRead = (text: string) => {
    expect(text).not.toMatch(/readFileSync\(\s*path\.resolve\(\s*root\s*,/);
    expect(text).not.toMatch(/path\.resolve\([^)]*\bo\.mission\b/);
  };
  for (const rel of ['cli/context.mjs', 'queue-board/data/state.mjs']) {
    it(`${rel} uses lib/missionPath.js and resolves no mission path by itself`, () => {
      const text = src(rel);
      expect(text).toMatch(/missionPath\.js/);
      noOwnRead(text);
    });
  }
  // GUARD-RETIRE-B5b: hook-context.mjs read missions only for the retired cost guard (classFor); it reads none now.
  it('hook-context.mjs resolves no mission path by itself', () => {
    const text = src('hook-context.mjs');
    expect(text).not.toMatch(/\.mission\b/);
    noOwnRead(text);
  });
});
