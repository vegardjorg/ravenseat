// =============================================================
// setupPush.test.ts: the setup question "how do you push?" (lib/setupPresets.js, setup.mjs pushQuestionFor and pushRun)
// and the owner line a push.mode change towards automatic needs (cli/settings.mjs setSetting).
//
// Why: per-merge pushes with no word per push, so the one word that turns it on must be the owner's, and a project that
// already runs must never be moved to it by setup. The git answers and the writer are passed in; the run against a real
// clone is in tests/orchestrator/__tests__/settingsCli.test.ts.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pushArgs, pushQuestionFor, pushRun } from '../../../../plugin/scripts/orchestrator/setup.mjs';

const require = createRequire(import.meta.url);
const SP = require('../../../../plugin/scripts/orchestrator/lib/setupPresets.js');

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-setup-push-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A tip in the stand-in's reflog: number 1 is the newest push. */
const tipOf = (i: number) => String(i + 1).padStart(40, 'a');

/**
 * A git stand-in: one push more than `sizes`, newest first, where sizes[i] is the first-parent commits push i sent on top
 * of the push before it; `fetches` fetches in the reflog. `broken` is the one range git fails on.
 */
const gitOf = (sizes: number[], { fetches = 0, broken = -1 } = {}) => (args: string[]) => {
  if (args[0] === 'reflog')
    return [
      ...Array.from({ length: sizes.length + 1 }, (_, i) => `${tipOf(i)}\tupdate by push`),
      ...Array.from({ length: fetches }, (_, i) => `${String(i + 1).padStart(40, 'b')}\tfetch origin: fast-forward`),
    ].join('\n');
  const range = args.find((x) => x.includes('..'));
  if (args[0] !== 'rev-list' || !range) return null;
  const [from, to] = range.split('..').map((sha) => Number(sha.replace(/^a+/, '')) - 1);
  if (broken >= to && broken < from) return null;
  return String(sizes.slice(to, from).reduce((a, b) => a + b, 0));
};
const suggest = (sizes: number[], o = {}) => SP.suggestPush(SP.pushHistory({ git: gitOf(sizes, o) }));

/** A project folder with a config, and with a queue when `queue` is set. */
const project = (push: object | null, { queue = false, workflow = false } = {}) => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'queue.config.json'), `${JSON.stringify({ dataFolder: 'data', baseBranch: 'main', ...(push ? { push } : {}) }, null, 2)}\n`);
  fs.mkdirSync(path.join(dir, 'data'));
  if (queue) fs.writeFileSync(path.join(dir, 'data', 'queue.json'), '{ "tasks": [] }\n');
  if (workflow) {
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'on: push\n');
  }
  return dir;
};

describe('the suggestion from the reflog', () => {
  it('a median of at most two commits per push suggests per-merge, more suggests owner, each with the numbers', () => {
    expect(suggest([1, 1, 2, 1, 3])).toMatchObject({ mode: 'per-merge', why: 'the last 6 pushes from this clone typically sent 1 commit each (the median)' });
    expect(suggest([2, 2, 2])?.mode).toBe('per-merge');
    expect(suggest([1, 3])?.mode).toBe('per-merge');
    expect(suggest([2, 3])).toMatchObject({ mode: 'owner', why: expect.stringContaining('2.5 commits each') });
    expect(suggest([20, 18, 22, 20])?.mode).toBe('owner');
  });

  it('one very large push among many small ones is an exception: the habit decides, and the reason names it', () => {
    expect(suggest([1, 2, 1, 1, 300, 1, 2, 1, 1, 2])).toMatchObject({ mode: 'per-merge', why: expect.stringContaining('one push of 300 is left out as an exception') });
  });

  it('two or more very large pushes among small ones suggest owner, and the reason says so', () => {
    expect(suggest([1, 2, 1, 40, 1, 1, 300, 1, 2])).toMatchObject({ mode: 'owner', why: expect.stringContaining('but 2 of them sent more than 20') });
    expect(suggest([1, 2, 1, 20, 1, 1, 20, 1, 2])?.mode).toBe('per-merge');
  });

  it('reads the newest pushes only, so a long reflog costs a bounded number of git calls', () => {
    const calls: string[][] = [];
    const git = gitOf(Array.from({ length: 150 }, (_, i) => (i < 60 ? 1 : 50)));
    const history = SP.pushHistory({ git: (a: string[]) => (calls.push(a), git(a)) });
    expect(SP.suggestPush(history)?.mode).toBe('per-merge');
    expect(calls.length).toBeLessThanOrEqual(31);
  });

  it('no reflog, no remote, too few pushes, nothing sent or a git failure on one interval: no suggestion', () => {
    for (const git of [() => null, () => '', () => `${tipOf(0)}\tfetch origin: fast-forward`, gitOf([1], { fetches: 6 }), gitOf([0, 0, 0, 0])]) expect(SP.suggestPush(SP.pushHistory({ git }))).toBeNull();
    expect(suggest([1, 1, 1, 1], { broken: 2 })).toBeNull();
  });
});

describe('setup shows the question', () => {
  it('a new project with pushes in the reflog: three choices, the suggestion, the default and the command', () => {
    const lines = pushQuestionFor(project({ mode: 'owner' }), { git: gitOf([1, 1, 2, 1]) });
    const text = lines.join('\n');
    expect(lines[0]).toBe('PUSH: ask the owner once: should finished work go to your remote (origin) by itself?');
    // Plain words first, the technical name on the line under it.
    expect(lines[lines.findIndex((l: string) => l.includes('3. Automatically after each merge')) + 1]).toContain('push.mode per-merge: main to origin/main after every merge');
    for (const part of ['1. Only when I say push', '2. Automatically when a batch is ready', '3. Automatically after each merge', 'Suggested: 3', 'No answer: 1'])
      expect(text).toContain(part);
    expect(text).toContain('setup --push <owner|threshold|per-merge> --by owner --owner-said');
  });

  it('no push history: the same question with no suggestion', () => {
    const text = pushQuestionFor(project(null), { git: () => null }).join('\n');
    expect(text).toContain('3. Automatically after each merge');
    expect(text).not.toContain('Suggested');
  });

  it('a later setup run does not ask again; setup --push still shows it', () => {
    const dir = project(null);
    expect(pushQuestionFor(dir, { later: true, git: () => null })).toEqual([]);
    expect(pushQuestionFor(dir, { later: true, always: true, git: () => null }).join('\n')).toContain('PUSH: ask the owner once');
  });

  it('says so when the base is also the production branch', () => {
    const dir = project(null);
    fs.writeFileSync(path.join(dir, 'queue.config.json'), '{ "dataFolder": "data", "baseBranch": "main", "productionBranch": "main" }\n');
    expect(pushQuestionFor(dir, { git: () => null }).join('\n')).toContain('straight to production');
  });

  it('an existing project keeps its mode: no question with a queue or a chosen mode, and nothing is written', () => {
    for (const dir of [project({ mode: 'owner' }, { queue: true }), project({ mode: 'threshold' }), project({ mode: 'per-merge' }, { queue: true })]) {
      const before = fs.readFileSync(path.join(dir, 'queue.config.json'), 'utf8');
      expect(pushQuestionFor(dir, { git: gitOf([1, 1, 2, 1]) })).toEqual([]);
      expect(fs.readFileSync(path.join(dir, 'queue.config.json'), 'utf8')).toBe(before);
    }
  });
});

describe('setup --push <mode>', () => {
  const run = (dir: string, o: object, ok = true) => {
    const calls: string[][] = [];
    const out = pushRun(dir, { ...o, write: (...a: string[]) => (calls.push(a), { ok, text: 'refused' }) });
    return { calls, out };
  };

  it('per-merge with GitHub Actions found also turns the CI watch on; without a workflow, or in another mode, it does not', () => {
    expect(run(project(null, { workflow: true }), { mode: 'per-merge', owner: ['--by', 'owner', '--owner-said', '3'] }).calls).toEqual([
      ['push.mode', 'per-merge', '--by', 'owner', '--owner-said', '3'],
      ['push.ciWatch', 'github'],
    ]);
    expect(run(project(null), { mode: 'per-merge' }).calls.map((c) => c[0])).toEqual(['push.mode']);
    expect(run(project(null, { workflow: true }), { mode: 'threshold' }).calls.map((c) => c[0])).toEqual(['push.mode']);
    expect(run(project({ ciWatch: 'github' }, { workflow: true }), { mode: 'per-merge' }).calls.map((c) => c[0])).toEqual(['push.mode']);
  });

  it('a refused mode leaves the CI watch alone and fails; --dry writes nothing', () => {
    const refused = run(project(null, { workflow: true }), { mode: 'per-merge' }, false);
    expect(refused.calls.map((c) => c[0])).toEqual(['push.mode']);
    expect(refused.out.failed).toBe(1);
    const dry = run(project(null, { workflow: true }), { mode: 'per-merge', dry: true });
    expect(dry.calls).toEqual([]);
    expect(dry.out.lines.join('\n')).toContain('push.ciWatch');
  });

  it('a CI watch that cannot be turned on takes the mode back, and says so when that fails too', () => {
    const failing = (dir: string, fails: string[]) => {
      const calls: string[] = [];
      const write = (...a: string[]) => {
        calls.push(`${a[0]} ${a[1]}`);
        return { ok: !fails.includes(`${a[0]} ${a[1]}`), text: '' };
      };
      return { calls, out: pushRun(dir, { mode: 'per-merge', write }) };
    };
    const back = failing(project({ mode: 'threshold' }, { workflow: true }), ['push.ciWatch github']);
    expect(back.calls).toEqual(['push.mode per-merge', 'push.ciWatch github', 'push.mode threshold']);
    expect(back.out.failed).toBe(1);
    expect(back.out.lines.join('\n')).toContain('push.mode is threshold again');
    const stuck = failing(project(null, { workflow: true }), ['push.ciWatch github', 'push.mode owner']);
    expect(stuck.out.failed).toBe(1);
    expect(stuck.out.lines.join('\n')).toContain('it is per-merge now, with no CI watch');
    // Already per-merge before the call: the call did not turn it on, so it is not taken back.
    expect(failing(project({ mode: 'per-merge' }, { workflow: true }), ['push.ciWatch github']).calls).toEqual(['push.mode per-merge', 'push.ciWatch github']);
  });

  it('is refused from a linked worktree (a track), whatever the flags say', () => {
    const { calls, out } = run(project(null), { mode: 'per-merge', owner: ['--by', 'owner', '--owner-said', '3'], track: 'queue/A-1' });
    expect(calls).toEqual([]);
    expect(out.failed).toBe(1);
    expect(out.lines.join('\n')).toContain('track worktree');
  });

  it('the arguments: no mode asks, a wrong mode or a stray flag is a usage error, the owner line is passed on', () => {
    expect(pushArgs(['--push'])).toMatchObject({ mode: null, dry: false });
    expect(pushArgs(['--push', '--dry'])).toMatchObject({ mode: null, dry: true });
    expect(pushArgs(['--push', 'always']).error).toContain('owner|threshold|per-merge');
    expect(pushArgs(['--push', 'owner', '--settings']).error).toContain('--settings');
    expect(pushArgs(['--push', 'per-merge', '--by', 'owner', '--owner-said', 'push --by itself'])).toMatchObject({
      mode: 'per-merge',
      owner: ['--by', 'owner', '--owner-said', 'push --by itself'],
    });
  });
});

describe('the owner line for a mode change (settings set push.mode)', () => {
  const line = (from: string, to: string, o: object = {}) => SP.pushModeRefusal({ from, to, ...o });

  it('towards automatic without the owner and a line of theirs is refused, with the command', () => {
    for (const [from, to] of [['owner', 'threshold'], ['owner', 'per-merge'], ['threshold', 'per-merge']])
      for (const o of [{}, { by: 'owner' }, { said: 'push after each merge' }, { by: 'track', said: 'push after each merge' }]) {
        const text = line(from, to, o);
        expect(text, `${from} ${to} ${JSON.stringify(o)}`).toContain('Nothing was changed');
        expect(text).toContain(`settings set push.mode ${to} --by owner --owner-said`);
      }
  });

  it('with the line it goes through; towards owner, or no change, needs no line', () => {
    expect(line('owner', 'per-merge', { by: 'owner', said: 'push after each merge' })).toBeNull();
    for (const [from, to] of [['per-merge', 'owner'], ['threshold', 'owner'], ['per-merge', 'threshold'], ['per-merge', 'per-merge']]) expect(line(from, to)).toBeNull();
  });
});
