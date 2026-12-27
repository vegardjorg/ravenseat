// =============================================================
// antigravityWorktreeHooks.test.ts: the hook files an Antigravity builder gets in its worktree before Ravenseat starts it
// (AGY-HOST-SETUP-1, lib/clients/antigravity/worktreeHooks.js, asked through lib/clientRunner.js placeFiles). Files in a temp
// folder and a stand-in for git's answers; no process, no agy. With git and a started builder: __tests__/esmProject.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRunner.js`) as any;
const WH = require(`${LIB}/clients/antigravity/worktreeHooks.js`) as any;
const AGY = require(`${LIB}/clients/antigravity/index.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const DIR = '.agents/plugins/ravenseat';
const HOOKS = `${DIR}/hooks.json`;
const MANIFEST = `${DIR}/plugin.json`;
const MARK = `${DIR}/.gitignore`;
const INSTALLED = { [HOOKS]: '{"hooks":1}\n', [MANIFEST]: '{"name":"ravenseat"}\n', [`${DIR}/rules/AGENTS.md`]: 'for the orchestrator\n' };
const PLACED = 'builder antigravity; the Ravenseat hooks are in its worktree';
const OWN = "builder antigravity; its worktree has the project's own committed hooks.json, different from the one in the main checkout, and the builder uses the committed one";
const ONLY_GIT = /^builder antigravity; the Ravenseat hooks could not be placed in its worktree \(.+\): only git's pre-push hook guards it$/;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

let root: string;
let worktree: string;
let committed: string[];
const put = (dir: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};
const text = (f: string) => fs.readFileSync(path.join(worktree, f), 'utf8');
const has = (f: string) => fs.existsSync(path.join(worktree, f));
const commit = (files: Record<string, string>) => {
  put(worktree, files);
  committed.push(...Object.keys(files));
};
/** What git answers in the worktree: the committed files, or the new ones that no ignore file in the folder hides. */
const git = (_dir: string, args: string[]) => {
  const list = (files: string[]) => files.map((f) => `${f}\0`).join('');
  if (!args.includes('--others')) return list(committed);
  const hidden = has(MARK) && text(MARK).split('\n').includes('*');
  return list(hidden ? [] : [HOOKS, MANIFEST, MARK].filter((f) => has(f) && !committed.includes(f)));
};

const payload = () => ({ root, worktree, branch: 'queue/T1', base_branch: 'main', client: 'antigravity', task_id: 'T1' });
const place = (deps: object = { git }) => CR.placeFiles(payload(), AGY, deps) as string;
/** What the launcher, and then the runner, check in the worktree before they start the client. */
const refused = () => CR.settingsWhy(payload(), AGY.builder, { ownedFiles: () => [], baseFiles: () => new Map() }) as string | null;

beforeEach(() => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-agy-hooks-')));
  temps.push(dir);
  root = path.join(dir, 'repo');
  worktree = path.join(dir, 'wt');
  committed = [];
  for (const d of [root, worktree]) fs.mkdirSync(d);
});

describe('a builder gets the hook files in its worktree', () => {
  it('the hooks and the manifest, not the rules of the orchestrator, and the start is not refused for them', () => {
    put(root, INSTALLED);
    expect(place()).toBe(PLACED);
    expect([text(HOOKS), text(MANIFEST)]).toEqual([INSTALLED[HOOKS], INSTALLED[MANIFEST]]);
    expect(fs.readdirSync(path.join(worktree, DIR)).sort()).toEqual(['.gitignore', 'hooks.json', 'plugin.json']);
    expect(refused()).toBeNull();
  });

  it('a later round gets the files as they are in the main checkout now, and none once the setup is undone there', () => {
    put(root, INSTALLED);
    place();
    put(root, { [HOOKS]: '{"hooks":2}\n' });
    expect(refused()).toContain(`${HOOKS} is not the same`);
    expect(place()).toBe(PLACED);
    expect(text(HOOKS)).toBe('{"hooks":2}\n');
    expect(refused()).toBeNull();
    fs.rmSync(path.join(root, '.agents'), { recursive: true });
    expect(place()).toContain('its worktree gets no Ravenseat hooks');
    expect(has('.agents')).toBe(false);
  });

  it('what a builder made of a placed file is put right, not written through a hard link', () => {
    put(root, INSTALLED);
    place();
    const other = path.join(path.dirname(root), 'other.txt');
    fs.writeFileSync(other, 'other\n');
    fs.rmSync(path.join(worktree, HOOKS));
    fs.linkSync(other, path.join(worktree, HOOKS));
    expect(place()).toBe(PLACED);
    expect(text(HOOKS)).toBe(INSTALLED[HOOKS]);
    expect(fs.readFileSync(other, 'utf8')).toBe('other\n');
  });
});

describe('a committed .agents file is never changed', () => {
  it('the project has its own: only the missing part is added, also in a later round and after an undo', () => {
    const own = { '.agents/AGENTS.md': 'ours\n', [MANIFEST]: '{"name":"ravenseat","ours":true}\n' };
    commit(own);
    const kept = () => Object.keys(own).map(text);
    put(root, INSTALLED);
    expect(place()).toBe(PLACED);
    expect([kept(), text(HOOKS)]).toEqual([Object.values(own), INSTALLED[HOOKS]]);
    put(root, { [HOOKS]: '{"hooks":2}\n', [MANIFEST]: 'new\n' });
    place();
    expect([kept(), text(HOOKS)]).toEqual([Object.values(own), '{"hooks":2}\n']);
    fs.rmSync(path.join(root, '.agents'), { recursive: true });
    place();
    expect([kept(), has(HOOKS), has(MARK)]).toEqual([Object.values(own), false, false]);
  });

  it('all of it committed: nothing is written, and one the builder deleted is not put back', () => {
    commit({ [HOOKS]: 'team\n', [MANIFEST]: 'team\n' });
    put(root, INSTALLED);
    expect(place()).toBe(OWN);
    expect([text(HOOKS), has(MARK)]).toEqual(['team\n', false]);
    fs.rmSync(path.join(worktree, HOOKS));
    expect(place()).toMatch(ONLY_GIT);
    expect(has(HOOKS)).toBe(false);
  });

  it('a committed hooks.json counts as the hooks only when it is the one in the main checkout; line endings do not count', () => {
    commit({ [HOOKS]: '{"hooks":1}\r\n' });
    put(root, INSTALLED);
    expect(place()).toBe(PLACED);
    expect(text(HOOKS)).toBe('{"hooks":1}\r\n');
    put(root, { [HOOKS]: '{"hooks":2}\n' });
    expect(place()).toBe(OWN);
    expect([text(HOOKS), text(MANIFEST)]).toEqual(['{"hooks":1}\r\n', INSTALLED[MANIFEST]]);
  });

  it('a file that is there, not committed and not placed by Ravenseat, stays as it is too', () => {
    put(worktree, { [HOOKS]: 'by hand\n' });
    put(root, INSTALLED);
    expect(place()).toMatch(ONLY_GIT);
    expect(text(HOOKS)).toBe('by hand\n');
  });
});

describe('the hook files cannot be placed: one line, never a throw, and nothing half placed', () => {
  it('a file is where the folder goes', () => {
    commit({ '.agents': 'a file\n' });
    put(root, INSTALLED);
    expect(place()).toMatch(ONLY_GIT);
    expect(text('.agents')).toBe('a file\n');
  });

  it('a folder on the way is a link: nothing is written behind it', () => {
    const away = path.join(path.dirname(root), 'away');
    fs.mkdirSync(away);
    fs.symlinkSync(away, path.join(worktree, '.agents'), 'junction');
    put(root, INSTALLED);
    expect(place()).toMatch(ONLY_GIT);
    expect(fs.readdirSync(away)).toEqual([]);
  });

  it('the project committed an ignore file there that lets the files show: they are taken away again', () => {
    commit({ [MARK]: '# ours\n' });
    put(root, INSTALLED);
    expect(place()).toMatch(ONLY_GIT);
    expect([has(HOOKS), text(MARK)]).toEqual([false, '# ours\n']);
  });

  it('git does not answer, or something on the disk stops it halfway', () => {
    put(root, INSTALLED);
    expect(place({ git: () => null })).toMatch(ONLY_GIT);
    expect(has('.agents')).toBe(false);
    fs.mkdirSync(path.join(worktree, MANIFEST, 'x'), { recursive: true }); // a folder where the second file goes
    put(worktree, { [MARK]: WH.IGNORE.text });
    expect(place()).toMatch(ONLY_GIT);
    expect(has(HOOKS)).toBe(false);
  });

  it('AGY-REVIEW-REST-1: a hooks.json that is no guard leaves nothing of this round beside it', () => {
    put(root, INSTALLED);
    put(worktree, { [HOOKS]: 'by hand\n' });
    expect(place()).toMatch(ONLY_GIT);
    expect([text(HOOKS), has(MANIFEST), has(MARK)]).toEqual(['by hand\n', false, false]);
    commit({ [HOOKS]: 'team\n' });
    fs.rmSync(path.join(worktree, HOOKS)); // the builder deleted the committed one
    expect(place()).toMatch(ONLY_GIT);
    expect(has('.agents')).toBe(false);
  });

  it('AGY-REVIEW-REST-1: beside a committed hooks.json of the project the manifest stays, since the builder uses that one', () => {
    commit({ [HOOKS]: 'team\n' });
    put(root, INSTALLED);
    expect(place()).toBe(OWN);
    expect([text(HOOKS), text(MANIFEST), has(MARK)]).toEqual(['team\n', INSTALLED[MANIFEST], true]);
  });

  it('an adapter whose placing throws', () => {
    const adapter = { id: 'x', builder: { place: () => { throw new Error('no'); } } };
    expect(CR.placeFiles(payload(), adapter)).toBe('builder x');
  });

  it('each line fits in what the launch keeps of it', () => {
    for (const said of [WH.SAY.placed, WH.SAY.own, WH.SAY.notSetUp, WH.SAY.failed('git would list them as new files')]) expect(`builder antigravity; ${said}`.length).toBeLessThanOrEqual(200); // lib/trackLauncher.js
  });
});

it('the ignore file passes the check of the settings only with its own text, and only for a client that names it', () => {
  put(root, INSTALLED);
  place();
  expect(CR.settingsWhy(payload(), { settings: ['.agents'] }, { ownedFiles: () => [], baseFiles: () => new Map() })).toContain(`${MARK} is not the same`);
  put(worktree, { [MARK]: `${WH.IGNORE.text}!x\n` });
  expect(refused()).toContain(`${MARK} is not the same`);
});
