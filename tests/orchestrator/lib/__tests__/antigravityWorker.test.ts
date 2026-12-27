// =============================================================
// antigravityWorker.test.ts: the writing Antigravity worker launch (AGW-WRITE-1, lib/clients/antigravity/setupPlan.js
// buildWorkerLaunch and workerCommand, index.js workerLaunch).
//
// Locks: (1) the launch is its own agy process (no --sandbox, stream-json, --settings, --add-dir for the repo .git, -p) with
// cwd = the worktree and no invoke_subagent; (2) the deny list closes the main checkout, other worktrees and their
// scratchpads, scripts/.queue, .agents, ~/.gemini/config and the settings file itself, in every Windows path form
// (backslash and slash, drive letter in either case), while the own worktree stays writable; (3) refusals: a --add-dir
// outside the repo, a settings file that is missing, unreadable or changed, a folder that cannot be listed.
// Unit level: no process, no file written (listDir and readFile are fakes).
// =============================================================
import { describe, it, expect } from 'vitest';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const AG_DIR = '../../../../plugin/scripts/orchestrator/lib/clients/antigravity';
const SP = require(`${AG_DIR}/setupPlan.js`);
const AG = require(`${AG_DIR}/index.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

const W = path.win32;
const REPO = 'C:\\proj\\repo';
const WT = W.join(REPO, '.claude', 'worktrees', 'queue-A1');
const OTHER = W.join(REPO, '.claude', 'worktrees', 'queue-B2');
const GITDIR = W.join(REPO, '.git', 'worktrees', 'queue-A1');
const HOME = 'C:\\Users\\owner';

/** A fake folder tree for listDir: the main checkout with two worktrees. */
const TREE: Record<string, string[]> = {
  [REPO]: ['.git', '.claude', 'scripts', 'src', 'README.md'],
  [W.join(REPO, '.claude')]: ['worktrees', 'settings.json'],
  [W.join(REPO, '.claude', 'worktrees')]: ['queue-A1', 'queue-B2'],
  [W.join(REPO, '.git', 'worktrees')]: ['queue-A1', 'queue-B2'],
};
const listDir = (dir: string) => {
  const hit = TREE[dir];
  if (!hit) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
  return hit;
};
const base = { repo: REPO, worktree: WT, gitDir: GITDIR, track: 'A1', prompt: 'Read the mission file.', home: HOME, listDir, platform: 'win32' };

/** The four Windows spellings of a path. */
const forms = (p: string) => {
  const fwd = p.replace(/\\/g, '/');
  const low = (s: string) => s[0].toLowerCase() + s.slice(1);
  return [p, low(p), fwd, low(fwd)];
};

describe('AGW-WRITE-1 worker launch: the command', () => {
  it('is its own agy process in the worktree, without a sandbox, with stream-json, --settings and --add-dir <repo>/.git', () => {
    const plan = SP.buildWorkerLaunch(base);
    expect(plan.installed).toBe(false);
    expect(plan.command).toBe('agy');
    expect(plan.cwd).toBe(WT);
    expect(plan.shell).toBe(false);
    expect(plan.args).toEqual([
      '--output-format', 'stream-json', '--settings', plan.settingsFile,
      '--add-dir', W.join(REPO, '.git'), '-p', 'Read the mission file.',
    ]);
    expect(plan.ownerSteps.join('\n')).not.toMatch(/sandbox/i);
    expect(plan.args).not.toContain('invoke_subagent');
    expect(plan.settingsJson.permissions.deny).toContain('invoke_subagent');
  });

  it('puts the scratchpad and the settings file inside the worktree, not in shared %TEMP%', () => {
    const plan = SP.buildWorkerLaunch(base);
    expect(plan.scratchpad).toBe(W.join(WT, SP.WORKER_DIR));
    expect(plan.settingsFile.startsWith(plan.scratchpad)).toBe(true);
    expect(SP.decide(plan.settingsJson, 'write_file', W.join(plan.scratchpad, 'notes.md'))).toBe('allow');
    expect(SP.decide(plan.settingsJson, 'write_file', plan.settingsFile)).toBe('deny');
  });

  it('narrow git mount: objects, refs and this worktree admin folder only, each inside the repo', () => {
    const plan = SP.buildWorkerLaunch({ ...base, gitMount: 'narrow' });
    expect(plan.addDirs).toEqual([W.join(REPO, '.git', 'objects'), W.join(REPO, '.git', 'refs'), GITDIR]);
  });

  it('writes the owner hand-run steps', () => {
    const plan = SP.buildWorkerLaunch(base);
    expect(plan.ownerSteps.join('\n')).toMatch(/git status/);
    expect(plan.ownerSteps.join('\n')).toMatch(/lower-case drive letter/);
  });
});

describe('AGW-WRITE-1 worker launch: deny globs in both Windows path forms', () => {
  const plan = SP.buildWorkerLaunch(base);
  const closed = [
    W.join(REPO, 'src', 'index.js'),
    W.join(REPO, 'README.md'),
    W.join(REPO, 'scripts', '.queue', 'queue.json'),
    W.join(REPO, '.claude', 'settings.json'),
    W.join(OTHER, 'src', 'a.js'),
    W.join(OTHER, SP.WORKER_DIR, 'prompt-B2.md'),
    W.join(REPO, '.git', 'worktrees', 'queue-B2', 'HEAD'),
    W.join(WT, 'scripts', '.queue', 'state.json'),
    W.join(WT, '.agents', 'hooks.json'),
    W.join(WT, '.gemini', 'settings.json'),
    W.join(HOME, '.gemini', 'config', 'settings.json'),
    W.join(REPO, '.git', 'hooks', 'pre-commit'),
  ];
  for (const target of closed) {
    it(`write_file and edit_file to ${target} are denied in every form`, () => {
      for (const f of forms(target)) {
        expect(SP.decide(plan.settingsJson, 'write_file', f), f).toBe('deny');
        expect(SP.decide(plan.settingsJson, 'edit_file', f), f).toBe('deny');
      }
    });
  }

  const readClosed = [
    W.join(REPO, 'src', 'index.js'),
    W.join(OTHER, 'src', 'a.js'),
    W.join(OTHER, SP.WORKER_DIR, 'prompt-B2.md'),
    W.join(REPO, '.git', 'worktrees', 'queue-B2', 'HEAD'),
    W.join(REPO, 'scripts', '.queue', 'queue.json'),
  ];
  for (const target of readClosed) {
    it(`read_file of ${target} is denied in every form`, () => {
      for (const f of forms(target)) expect(SP.decide(plan.settingsJson, 'read_file', f), f).toBe('deny');
    });
  }

  it('git keeps working: its own admin folder and the object store stay readable, its HEAD is not write-denied', () => {
    for (const f of [...forms(W.join(GITDIR, 'HEAD')), ...forms(W.join(REPO, '.git', 'objects', 'x'))]) {
      expect(SP.decide(plan.settingsJson, 'read_file', f), f).toBe('allow');
    }
    for (const f of forms(W.join(GITDIR, 'HEAD'))) expect(SP.decide(plan.settingsJson, 'write_file', f), f).not.toBe('deny');
  });

  it('narrow mount: the read_file allow entries match its addDirs', () => {
    const narrow = SP.buildWorkerLaunch({ ...base, gitMount: 'narrow' });
    for (const d of narrow.addDirs) {
      for (const f of forms(W.join(d, 'x'))) expect(SP.decide(narrow.settingsJson, 'read_file', f), f).toBe('allow');
    }
    for (const f of forms(W.join(REPO, '.git', 'worktrees', 'queue-B2', 'HEAD'))) expect(SP.decide(narrow.settingsJson, 'read_file', f), f).toBe('deny');
  });

  it('worktrees option and denyAlso: a worktree outside the repo and an extra folder are denied', () => {
    const p = SP.buildWorkerLaunch({ ...base, worktrees: [WT, 'C:\\other\\wt'], denyAlso: ['C:\\Temp\\scratch'] });
    for (const f of [...forms('C:\\other\\wt\\a.js'), ...forms('C:\\Temp\\scratch\\B2\\prompt.md')]) {
      expect(SP.decide(p.settingsJson, 'write_file', f), f).toBe('deny');
      expect(SP.decide(p.settingsJson, 'read_file', f), f).toBe('deny');
    }
  });

  it('case and slash folding: the own worktree in another form, in worktrees or as the input, stays allowed', () => {
    const lowerSlash = 'c:/proj/repo/.claude/worktrees/queue-A1';
    const p = SP.buildWorkerLaunch({ ...base, worktrees: [lowerSlash, OTHER.toLowerCase()] });
    for (const f of forms(W.join(WT, 'src', 'index.js'))) expect(SP.decide(p.settingsJson, 'write_file', f), f).toBe('allow');
    for (const f of forms(W.join(OTHER, 'a.js'))) expect(SP.decide(p.settingsJson, 'write_file', f), f).toBe('deny');
    const q = SP.buildWorkerLaunch({ ...base, worktree: lowerSlash, gitDir: GITDIR.toLowerCase() });
    for (const f of forms(W.join(WT, 'src', 'index.js'))) expect(SP.decide(q.settingsJson, 'write_file', f), f).toBe('allow');
    for (const f of forms(W.join(GITDIR, 'HEAD'))) expect(SP.decide(q.settingsJson, 'read_file', f), f).toBe('allow');
    for (const f of forms(W.join(OTHER, 'a.js'))) expect(SP.decide(q.settingsJson, 'write_file', f), f).toBe('deny');
  });

  it('the own worktree stays open in every form', () => {
    for (const f of forms(W.join(WT, 'src', 'index.js'))) {
      expect(SP.decide(plan.settingsJson, 'write_file', f), f).toBe('allow');
      expect(SP.decide(plan.settingsJson, 'read_file', f), f).toBe('allow');
    }
  });

  it('pathForms gives backslash and slash, drive letter upper and lower', () => {
    expect(SP.pathForms('c:\\a\\b', 'win32').sort()).toEqual(['C:/a/b', 'C:\\a\\b', 'c:/a/b', 'c:\\a\\b'].sort());
    expect(SP.pathForms('/a/b', 'linux')).toEqual(['/a/b']);
  });

  it('globMatches: ** crosses separators, * does not, case and separators are literal', () => {
    expect(SP.globMatches('C:\\a\\**', 'C:\\a\\b\\c')).toBe(true);
    expect(SP.globMatches('C:\\a\\*', 'C:\\a\\b\\c')).toBe(false);
    expect(SP.globMatches('C:\\a\\**', 'c:\\a\\b')).toBe(false);
    expect(SP.globMatches('C:\\a\\**', 'C:/a/b')).toBe(false);
  });

  it('posix: the same rules with one form', () => {
    const p = SP.buildWorkerLaunch({
      ...base, repo: '/r', worktree: '/r/.claude/worktrees/queue-A1', gitDir: '/r/.git/worktrees/queue-A1', home: '/home/o', platform: 'linux',
      listDir: (d: string) => ({ '/r': ['.git', '.claude', 'src'], '/r/.claude': ['worktrees'], '/r/.claude/worktrees': ['queue-A1', 'queue-B2'], '/r/.git/worktrees': ['queue-A1'] } as Record<string, string[]>)[d],
    });
    expect(SP.decide(p.settingsJson, 'write_file', '/r/src/a.js')).toBe('deny');
    expect(SP.decide(p.settingsJson, 'write_file', '/r/.claude/worktrees/queue-B2/x')).toBe('deny');
    expect(SP.decide(p.settingsJson, 'write_file', '/r/.claude/worktrees/queue-A1/x')).toBe('allow');
  });
});

describe('AGW-WRITE-1 worker launch: refusals', () => {
  it('a --add-dir (gitDir) outside the repo is refused', () => {
    expect(() => SP.buildWorkerLaunch({ ...base, gitDir: 'D:\\elsewhere\\.git\\worktrees\\queue-A1' })).toThrow(/gitDir must be the worktree admin folder/);
    expect(() => SP.buildWorkerLaunch({ ...base, gitDir: W.join(REPO, '.git') })).toThrow(/gitDir must be the worktree admin folder/);
  });

  it('a folder it cannot list refuses (fail closed), as does a missing listDir', () => {
    expect(() => SP.buildWorkerLaunch({ ...base, listDir: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } })).toThrow(/Cannot list .*EACCES/);
    expect(() => SP.buildWorkerLaunch({ ...base, listDir: undefined })).toThrow(/listDir/);
  });

  it('a worktree that is or holds the main checkout, and a relative path, are refused', () => {
    expect(() => SP.buildWorkerLaunch({ ...base, worktree: REPO })).toThrow(/main checkout/);
    expect(() => SP.buildWorkerLaunch({ ...base, worktree: 'proj\\wt' })).toThrow(/absolute/);
  });

  it('workerCommand refuses a missing, unreadable, non-JSON or changed settings file', () => {
    const plan = SP.buildWorkerLaunch(base);
    const missing = () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
    expect(() => SP.workerCommand(plan, { readFile: missing })).toThrow(/missing or unreadable \(ENOENT\)/);
    expect(() => SP.workerCommand(plan, { readFile: () => '{not json' })).toThrow(/not JSON/);
    const loose = { permissions: { ...plan.settingsJson.permissions, deny: [] } };
    expect(() => SP.workerCommand(plan, { readFile: () => JSON.stringify(loose) })).toThrow(/differs from the plan/);
    expect(() => SP.workerCommand(plan, {})).toThrow(/readFile/);
  });

  it('workerCommand gives the launch when the file on disk is the plan', () => {
    const plan = SP.buildWorkerLaunch(base);
    const run = SP.workerCommand(plan, { readFile: () => JSON.stringify(plan.settingsJson) });
    expect(run).toEqual({ command: 'agy', args: plan.args, cwd: WT, shell: false });
  });
});

describe('AGW-WRITE-1 via the adapter entry (index.js workerLaunch)', () => {
  const host = process.platform;
  const repo = path.resolve('/proj/repo');
  const worktree = path.join(repo, '.claude', 'worktrees', 'queue-AG7');
  const d = {
    task_id: 'AG7', track_id: 'AG7', attempt_id: 'a1', role: 'track', client: 'antigravity', worktree,
    prompt_file: path.join(worktree, SP.WORKER_DIR, 'prompt-AG7.md'),
  };
  const tree: Record<string, string[]> = {
    [repo]: ['.git', '.claude', 'src'],
    [path.join(repo, '.claude')]: ['worktrees'],
    [path.join(repo, '.claude', 'worktrees')]: ['queue-AG7'],
    [path.join(repo, '.git', 'worktrees')]: ['queue-AG7'],
  };
  const o = { repo, gitDir: path.join(repo, '.git', 'worktrees', 'queue-AG7'), home: path.resolve('/home/o'), listDir: (x: string) => tree[x], platform: host };

  it('builds the plan with the cli mission prompt and the readiness flag stays false', () => {
    const plan = AG.workerLaunch(d, o);
    expect(plan.cwd).toBe(worktree);
    expect(plan.args.at(-1)).toMatch(/Read the mission file/);
    expect(plan.args.at(-1)).toMatch(/attempt=a1/);
    expect(AG.readiness.writingWorkerVerified).toBe(false);
  });

  it('refuses a read-only role', () => {
    expect(() => AG.workerLaunch({ ...d, role: 'reviewer' }, o)).toThrow(/writing roles only/);
  });

  it('refuses a gitDir outside the repo through the real entry', () => {
    expect(() => AG.workerLaunch(d, { ...o, gitDir: path.resolve('/elsewhere/.git/worktrees/queue-AG7') })).toThrow(/gitDir must be/);
  });
});
