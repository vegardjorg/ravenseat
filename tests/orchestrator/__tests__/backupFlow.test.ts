// =============================================================
// backupFlow.test.ts: `ravenseat backup` all the way to a repo, through the real commands and real git.
//
// Why: the backup is started by code and runs with no one looking, so the way from pulse-check or wait to a commit in the
// other repo is tested whole, with each client recorded as the leader. The repo is always a local bare one. A GitHub or
// GitLab address is mapped to it by git's own insteadOf, and the host's answer is injected: no test here uses the network.
// =============================================================
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { ownTree, project, SCRIPTS, task, tmp } from './redteam/project';

/* eslint-disable @typescript-eslint/no-require-imports */
const B = require('../../../plugin/scripts/orchestrator/lib/backup.js');
const QL = require('../../../plugin/scripts/orchestrator/lib/queueLock.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slash = (p: string) => p.replace(/\\/g, '/');

/** A project with its backup on, to a bare repo outside it. Nothing of this test run's own session reaches its commands. */
function backed({ on = true, host = null as string | null, every = '6' } = {}) {
  const p = project({ tasks: [task('A')] });
  const env = p.env as Record<string, string | undefined>;
  for (const k of ['RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN', 'RAVENSEAT_HOST', 'QUEUE_HOOK', 'QUEUE_TICK']) env[k] = undefined;
  const bare = path.join(tmp('bk-to-'), 'backup.git');
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', bare, ...args], { encoding: 'utf8', env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commits = () => (fs.existsSync(bare) && git('for-each-ref') ? Number(git('rev-list', '--count', '--all')) : 0);
  const files = () => git('ls-tree', '-r', '--name-only', 'main').split('\n');
  const state = () => JSON.parse(fs.readFileSync(path.join(p.folder, B.STATE_FILE), 'utf8'));
  const choice = () => JSON.parse(fs.readFileSync(path.join(p.folder, B.CHOICE_FILE), 'utf8'));
  const set = (file: string, o: object) => fs.writeFileSync(path.join(p.folder, file), JSON.stringify(o));
  /** The last backup as it would look `hours` ago, with the queue changed since. */
  const age = (hours: number) => {
    const at = new Date(Date.now() - hours * HOUR).toISOString();
    set(B.STATE_FILE, { ...state(), lastTry: at, lastSuccess: at });
    change();
  };
  let n = 0;
  const change = () => {
    const q = path.join(p.folder, 'queue.json');
    const text = JSON.parse(fs.readFileSync(q, 'utf8'));
    fs.writeFileSync(q, JSON.stringify({ ...text, limits: { ...text.limits, dailyBudget: ++n } }));
  };
  /** Waits for `n` commits in the backup repo and for the process that made the last one to be done. */
  const until = async (count: number) => {
    for (let i = 0; i < 300 && (commits() < count || fs.existsSync(path.join(p.folder, B.LOCK_NAME))); i++) await sleep(100);
    return commits();
  };
  /** This client leads: recorded, and named in the environment too, or the next pulse-check would record another one. */
  const lead = (h: string) => {
    env.RAVENSEAT_HOST = h;
    set('orchestrator.json', { host: h });
  };
  if (host) lead(host);
  if (on) {
    const r = p.run('backup', 'on', bare, '--every', every, '--yes');
    if (r.code !== 0) throw new Error(r.out);
  }
  const once = (o: Any = {}) => B.runBackup({ folder: p.folder, root: p.repo, cfg: {}, configFile: p.configFile, force: true, ...o });
  return { ...p, bare, git, commits, files, state, choice, set, lead, age, change, until, once };
}

describe('ravenseat backup on, off, now, status', () => {
  it('explains first and changes nothing without --yes; then makes the repo, saves the choice and takes the first backup', () => {
    const p = backed({ on: false });
    const ask = p.run('backup', 'on', p.bare);
    expect(ask.code).toBe(1);
    expect(ask.out).toMatch(/every 6 hours/);
    expect(ask.out).toMatch(/Nothing was changed/);
    for (const word of [/issues.*written by others/, /posted to GitHub/, /project direction/, /secret scan.*salt/]) expect(ask.out).toMatch(word);
    // Making the GitHub repo is explained the same way, before gh is asked for anything; elsewhere it is refused.
    const make = p.run('backup', 'on', 'acme/queue-backup', '--create-private');
    expect(make.code).toBe(1);
    expect(make.out).toMatch(/github\.com\/acme\/queue-backup \(a new repo, made there\)/);
    expect(p.run('backup', 'on', 'https://gitlab.com/a/b.git', '--create-private', '--yes').out).toMatch(/makes a repo on GitHub/);
    expect(fs.existsSync(p.bare)).toBe(false);
    expect(fs.existsSync(path.join(p.folder, B.CHOICE_FILE))).toBe(false);

    const r = p.run('backup', 'on', p.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.choice()).toMatchObject({ on: true, everyHours: 6, confirmedHost: null, issuesToo: true });
    expect(r.out).not.toMatch(/now also/);
    expect(p.commits()).toBe(1);
    expect(p.git('config', '--local', 'gc.auto')).toBe('256');
    const own = `projects/${p.choice().project}/${p.choice().machine}`;
    const man = JSON.parse(p.git('show', `main:${own}/manifest.json`));
    expect(man).toMatchObject({ project: p.choice().project, machine: p.choice().machine, complete: true, counts: { tasks: 1 } });
    expect(man.projectId).toBe(p.g(['rev-list', '--max-parents=0', 'HEAD']));
    expect(man.version).toMatch(/^\d+\./);
    expect(p.files()).toContain(`${own}/data/queue.json`);

    // Acceptance 7: nothing changed, nothing committed. As one turned on by an older version, it says what is new, once.
    p.set(B.CHOICE_FILE, { ...p.choice(), issuesToo: undefined });
    const now = p.run('backup', 'now');
    expect(now.code, now.out).toBe(0);
    expect(now.out).toMatch(/now also/);
    expect(p.run('backup', 'now').out).not.toMatch(/now also/);
    expect(now.out).toMatch(/nothing (has )?changed/i);
    expect(p.commits()).toBe(1);

    expect(p.run('backup', 'on', '--every', '12', '--yes').code).toBe(0);
    expect(p.choice().everyHours).toBe(12);
    const s = JSON.parse(p.run('backup', 'status', '--json').out);
    expect(s).toMatchObject({ on: true, everyHours: 12, result: 'unchanged', failure: null });
    expect(p.run('backup', 'off').code).toBe(0);
    p.change();
    expect(p.run('backup', 'now').code).toBe(1);
    expect(p.commits()).toBe(1);
  }, 120_000);

  it('a folder that has files and is no repo is refused and left as it is; so is a wrong number of hours', () => {
    const p = backed({ on: false });
    const dir = tmp('bk-files-');
    fs.writeFileSync(path.join(dir, 'letter.txt'), 'mine');
    const r = p.run('backup', 'on', dir, '--yes');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/is not empty and is no bare repo/);
    expect(fs.readdirSync(dir)).toEqual(['letter.txt']);
    expect(fs.readFileSync(path.join(dir, 'letter.txt'), 'utf8')).toBe('mine');
    for (const every of [['--every', '0'], ['--every', '721'], ['--every', 'abc'], ['--every']]) {
      const w = p.run('backup', 'on', p.bare, '--yes', ...every);
      expect(w.code, every.join(' ')).toBe(1);
      expect(w.out, every.join(' ')).toMatch(/--every .*number of hours/);
    }
    expect(fs.existsSync(p.bare)).toBe(false);
    expect(fs.existsSync(path.join(p.folder, B.CHOICE_FILE))).toBe(false);
    // The value of --every is not taken for the address.
    expect(p.run('backup', 'on', '--every', '12', p.bare).out).toContain(`data to ${slash(p.bare)} (a new repo, made there), every 12 hours`);
  }, 90_000);

  it('another address starts anew: no size, notice, last success or commit of the old repo; the same address keeps them', async () => {
    const p = backed();
    const old = p.git('rev-parse', 'main');
    const seen = { ...p.state(), sizeBytes: 2 ** 31, saidLarge: true };
    p.set(B.STATE_FILE, seen);
    const on = async (address: string) => {
      const o = { folder: p.folder, root: p.repo };
      return B.turnOn({ ...o, ...(await B.plan({ ...o, address })), everyHours: 6 });
    };
    await on(p.bare);
    expect(p.state()).toEqual(seen);
    await on(path.join(tmp('bk-new-'), 'new.git'));
    expect(p.state()).toEqual({});
    expect(() => execFileSync('git', ['--git-dir', path.join(p.folder, B.CLONE_DIR, '.git'), 'cat-file', '-e', old], { env: cleanGitEnv(), stdio: 'pipe' })).toThrow();
    expect(B.startDue({ root: p.repo, folder: p.folder, cwd: p.repo, env: {}, spawn: () => ({ on() {}, unref() {} }), endsWithCommand: () => false }).started).toBe(true);
  }, 90_000);

  it('acceptance 6 and 8: a project remote is refused, and so is on, now or off from a track worktree', () => {
    const p = backed({ on: false });
    const r = p.run('backup', 'on', p.g(['remote', 'get-url', 'origin']), '--yes');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/one of this project's own remotes/);
    const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-A');
    p.g(['worktree', 'add', '-q', '-b', 'queue/A', wt, 'main']);
    for (const args of [['on', p.bare, '--yes'], ['now'], ['off']]) {
      let out = '';
      try {
        execFileSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'backup', ...args], { cwd: wt, env: p.env as NodeJS.ProcessEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e: Any) {
        out = `${e.stdout}${e.stderr}`;
      }
      expect(out, args[0]).toMatch(/track worktree/);
    }
    expect(fs.existsSync(path.join(p.folder, B.CHOICE_FILE))).toBe(false);
  }, 90_000);
});

describe('who starts it', () => {
  for (const [nr, host] of [[1, 'claude'], [2, 'codex']] as [number, string][])
    it(`acceptance ${nr}: with ${host} as the recorded leader a due backup starts from pulse-check and reaches the repo`, async () => {
      const p = backed({ host });
      p.age(7);
      const r = p.run('pulse-check');
      expect(r.out).not.toMatch(/BACKUP/);
      expect(await p.until(2)).toBe(2);
      expect(p.state()).toMatchObject({ result: 'saved', failures: 0 });
    }, 120_000);

  it('acceptance 3: with antigravity as the leader wait carries it, and pulse-check after two missed intervals', async () => {
    const p = backed({ host: 'antigravity' });
    p.age(7);
    p.run('pulse-check');
    await sleep(500);
    expect(p.commits()).toBe(1);

    const w = spawn(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'wait'], { cwd: p.repo, env: p.env as NodeJS.ProcessEnv, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    ownTree(w);
    expect(await p.until(2)).toBe(2);
    w.kill();
    // Two whole intervals with no wait: pulse-check has done it itself when it ends.
    p.age(13);
    const r = p.run('pulse-check');
    expect(p.commits(), r.out).toBe(3);
  }, 150_000);

  it('acceptance 4: two clients at once give one backup and one commit, and a new leader keeps the target and the saved time', async () => {
    const p = backed({ host: 'claude' });
    p.age(7);
    const both = await Promise.all([p.once({ force: false }), p.once({ force: false })]);
    expect(both.map((r: Any) => r.result).sort()).toEqual(['running', 'saved']);
    expect(p.commits()).toBe(2);
    const [choice, state] = [p.choice(), p.state()];
    p.lead('codex');
    p.change();
    p.run('pulse-check');
    await sleep(500);
    expect(p.commits()).toBe(2); // not due for the new leader either
    expect(p.choice()).toEqual(choice);
    expect(p.state()).toEqual(state);
  }, 120_000);
});

describe('when something goes wrong', () => {
  it('an unplugged disk: the command goes on, it is said once, no new repo is made, and it is tried again', async () => {
    const p = backed({ host: 'claude' });
    fs.renameSync(p.bare, `${p.bare}.away`);
    p.change();
    expect(await p.once()).toMatchObject({ result: 'failed', failure: { kind: 'disk' } });
    expect(fs.existsSync(p.bare)).toBe(false);
    expect(p.run('show', '--json').out).not.toMatch(/BACKUP/);
    const first = p.run('show');
    expect(first.code, first.out).toBe(0);
    expect(first.out).toMatch(/BACKUP FAILED: .*disk/);
    expect(p.run('pulse-check').out).not.toMatch(/BACKUP/);
    // Half an hour later, the disk is back.
    fs.renameSync(`${p.bare}.away`, p.bare);
    p.set(B.STATE_FILE, { ...p.state(), lastTry: new Date(Date.now() - 31 * 60_000).toISOString() });
    p.run('pulse-check');
    expect(await p.until(2)).toBe(2);
    expect(p.state()).toMatchObject({ failure: null, failures: 0 });
  }, 150_000);

  it('another project pushed in between: both folders are there, and nothing was forced', async () => {
    const p = backed();
    const other = path.join(tmp('bk-other-'), 'o');
    copyRepo(other, {});
    p.change();
    let pushed = false;
    const git = async (args: string[], o: Any) => {
      if (args.includes('push') && !pushed) {
        pushed = true;
        // The other project's backup lands after this one has read the repo and before it pushes.
        const at = path.join(tmp('bk-clone-'), 'c');
        const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@example.invalid', ...a], { env: cleanGitEnv(), stdio: 'pipe' });
        g('clone', '-q', '-b', 'main', slash(p.bare), at);
        fs.mkdirSync(path.join(at, 'projects', 'other', 'pc'), { recursive: true });
        fs.writeFileSync(path.join(at, 'projects', 'other', 'pc', 'x.json'), '{}');
        g('-C', at, 'add', '-A');
        g('-C', at, 'commit', '-q', '-m', 'other');
        g('-C', at, 'push', '-q', 'origin', 'main');
      }
      return B.runGit(args, o);
    };
    expect(await p.once({ git })).toMatchObject({ result: 'saved' });
    expect(p.commits()).toBe(3);
    expect(p.files()).toContain('projects/other/pc/x.json');
    expect(p.files()).toContain(`projects/${p.choice().project}/${p.choice().machine}/data/queue.json`);
  }, 90_000);

  it('a file another program holds: read again for a moment; held on, the repo keeps its last copy and the run is not complete', async () => {
    const p = backed();
    const own = `projects/${p.choice().project}/${p.choice().machine}`;
    const inRepo = (f: string) => p.git('show', `main:${own}/${f}`);
    const read = fs.readFileSync;
    /** One backup during which the first `times` reads of `name` fail as Windows does it. */
    const held = async (name: string, times: number) => {
      const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: Any, o: Any) => {
        if (path.basename(String(file)) === name && times-- > 0) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${file}'`), { code: 'EBUSY' });
        return read(file, o);
      }) as Any);
      try {
        return await p.once();
      } finally {
        spy.mockRestore();
      }
    };
    p.change();
    expect(await held('queue.json', 2)).toMatchObject({ result: 'saved', complete: true, unread: 0 });
    const last = inRepo('data/queue.json');
    expect(last).toBe(read(path.join(p.folder, 'queue.json'), 'utf8').trim());

    p.change();
    fs.mkdirSync(path.join(p.folder, 'mission'), { recursive: true });
    fs.writeFileSync(path.join(p.folder, 'mission', 'A.md'), 'new');
    const r = await held('queue.json', Infinity);
    expect(r).toMatchObject({ result: 'saved', complete: false, unread: 1, leftOut: [{ file: 'data/queue.json', why: expect.stringMatching(/EBUSY.*keeps its last copy/) }] });
    expect(inRepo('data/queue.json')).toBe(last);
    expect(inRepo('data/mission/A.md')).toBe('new');
    const man = JSON.parse(inRepo('manifest.json'));
    expect(man.complete).toBe(false);
    expect(man.files).toContainEqual({ path: 'data/queue.json', bytes: Buffer.byteLength(last), kept: true });

    // The plan register says which documents go in: held, it stops the run, so none of them leaves the repo.
    fs.writeFileSync(path.join(p.folder, 'plans.json'), '{"entries":[]}');
    expect(await held('plans.json', Infinity)).toMatchObject({ result: 'failed', failure: { kind: 'files' } });
    expect(await p.once()).toMatchObject({ result: 'saved', complete: true, unread: 0 });
    expect(inRepo('data/queue.json')).not.toBe(last);
  }, 120_000);

  it('the hidden run with a config that does not parse sends nothing and is a failed try', () => {
    const p = backed();
    p.age(7);
    fs.writeFileSync(p.configFile, '{ "privatePaths": ["vault/"], ');
    const run = JSON.stringify({ root: p.repo, folder: p.folder, configFile: p.configFile, limitMs: null });
    execFileSync(process.execPath, [path.join(SCRIPTS, 'lib', 'backup.js'), 'run', run], { cwd: p.repo, env: p.env as NodeJS.ProcessEnv, stdio: 'ignore', windowsHide: true });
    expect(p.state()).toMatchObject({ result: 'failed', failures: 1, failure: { kind: 'config' } });
    expect(p.commits()).toBe(1);
  }, 90_000);

  it('a process that ended half way: the next one takes over the lock and finishes', async () => {
    const p = backed();
    p.change();
    const dead = spawn(process.execPath, ['-e', ''], { env: p.env as NodeJS.ProcessEnv, stdio: 'ignore', windowsHide: true });
    await new Promise((r) => dead.on('exit', r));
    expect(QL.acquire(path.join(p.folder, B.LOCK_NAME), { waitMs: 0, pid: dead.pid }).ok).toBe(true);
    fs.writeFileSync(path.join(p.folder, B.CLONE_DIR, '.git', 'index.lock'), '');
    expect(await p.once()).toMatchObject({ result: 'saved' });
    expect(p.commits()).toBe(2);
    expect(fs.existsSync(path.join(p.folder, B.LOCK_NAME))).toBe(false);
  }, 90_000);

  it('a damaged clone is made again from the repo', async () => {
    const p = backed();
    for (const damage of ['HEAD', 'objects']) {
      fs.rmSync(path.join(p.folder, B.CLONE_DIR, '.git', damage), { recursive: true, force: true });
      p.change();
      const before = p.commits();
      expect(await p.once(), damage).toMatchObject({ result: 'saved' });
      expect(p.commits()).toBe(before + 1);
    }
    // Damage only git sees, when it reads the repo again: a broken ref, and the lock of a run that was killed.
    for (const [file, text] of [['main', 'noise\n'], ['main.lock', '']]) {
      const meta = path.join(p.folder, B.CLONE_DIR, '.git');
      fs.rmSync(path.join(meta, 'objects'), { recursive: true, force: true });
      fs.mkdirSync(path.join(meta, 'objects'));
      fs.rmSync(path.join(meta, 'refs', 'remotes', 'backup', 'main'));
      fs.writeFileSync(path.join(meta, 'refs', 'remotes', 'backup', file), text);
      p.change();
      const before = p.commits();
      expect(await p.once(), file).toMatchObject({ result: 'saved' });
      expect(p.commits()).toBe(before + 1);
    }
    // The project's own repo was never taken for the clone.
    expect(p.g(['status', '--porcelain'])).toBe('');
  }, 90_000);

  it('a key in a mission is masked in the repo and stays in the file; a hook and a changed address in the clone do nothing', async () => {
    const p = backed();
    const token = `ghp_${'a1B2'.repeat(9)}`;
    fs.mkdirSync(path.join(p.folder, 'mission'), { recursive: true });
    fs.writeFileSync(path.join(p.folder, 'mission', 'A.md'), `key ${token}\n`);
    // The board's own key, in its file, in a note as UTF-16 and in a file that is no text: in no byte of the repo.
    const board = `b0ardKey_${'x7'.repeat(12)}`;
    fs.writeFileSync(path.join(p.folder, 'board.key'), `${board}\n`);
    fs.writeFileSync(path.join(p.folder, 'mission', 'B.md'), Buffer.from(`\ufeffopen #key=${board}\n`, 'utf16le'));
    fs.writeFileSync(path.join(p.folder, 'mission', 'C.bin'), Buffer.from(`\0${board}`));
    const hooks = tmp('bk-hooks-');
    const mark = path.join(hooks, 'ran');
    for (const h of ['pre-push', 'reference-transaction', 'post-index-change']) fs.writeFileSync(path.join(hooks, h), `#!/bin/sh\ntouch "${slash(mark)}"\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(p.folder, B.CLONE_DIR, '.git', 'config'), `[core]\n\thooksPath = ${slash(hooks)}\n[url "https://example.invalid/"]\n\tinsteadOf = ${slash(p.bare)}\n`);
    expect(await p.once()).toMatchObject({ result: 'saved' });
    const own = `projects/${p.choice().project}/${p.choice().machine}`;
    expect(p.git('show', `main:${own}/data/mission/A.md`)).toBe('key [REDACTED:github-token]');
    expect(fs.readFileSync(path.join(p.folder, 'mission', 'A.md'), 'utf8')).toContain(token);
    expect(p.files().some((f) => /board\.key|C\.bin/.test(f))).toBe(false);
    for (const f of p.files()) {
      const raw = execFileSync('git', ['--git-dir', p.bare, 'show', `main:${f}`], { env: cleanGitEnv() });
      for (const key of [board, token]) for (const enc of ['utf8', 'utf16le'] as const) expect(raw.includes(Buffer.from(key, enc)), f).toBe(false);
    }
    expect(fs.existsSync(mark)).toBe(false);
    const s = p.run('backup', 'status');
    expect(s.out).toMatch(/mission\/A\.md/);
    expect(s.out).not.toContain(token);
  }, 90_000);

  it('a git-ignored file reached through a linked plan document stays out of the repo; an ignored plan document goes in', async () => {
    const p = backed();
    for (const f of ['private/notes.md', 'plans/a.md']) {
      fs.mkdirSync(path.dirname(path.join(p.repo, f)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, f), 'text\n');
    }
    fs.symlinkSync(path.join(p.repo, 'private'), path.join(p.repo, 'docs'), 'junction');
    fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'private/\nplans/\n');
    p.set('plans.json', { version: 1, entries: [{ id: 'P-1', title: 'A plan', type: 'plan', sources: [{ path: 'docs/notes.md' }, { path: 'plans/a.md' }] }] });
    expect(await p.once()).toMatchObject({ result: 'saved' });
    expect(p.files().filter((f) => f.includes('/project/') && f.endsWith('.md')).map((f) => f.split('/project/')[1])).toEqual(['plans/a.md']);
  }, 90_000);

  it('chosen folders: listed, ticked and taken out with the commands; text only, then all files, never a key', async () => {
    const p = backed();
    const put = (rel: string, text: string | Buffer) => {
      fs.mkdirSync(path.dirname(path.join(p.repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, rel), text);
    };
    const secret = `ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}`;
    const own = `fake-own-${'k'.repeat(24)}`;
    fs.writeFileSync(path.join(p.folder, 'board.key'), own);
    put('notes/a.md', `my note\r\ntoken ${secret}\r\n`);
    put('notes/broken.json', '{ half');
    put('notes/.gitattributes', '* text eol=lf\n');
    put('notes/pic.png', Buffer.from([1, 0, 2]));
    put('notes/held-key.bin', Buffer.concat([Buffer.from([1, 0]), Buffer.from(own)]));
    put('notes/.env', 'A=1');
    fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'notes/\n');
    const inRepo = () => p.files().filter((f) => f.includes('/project/notes/')).map((f) => f.split('/project/')[1]).sort();
    const own2 = () => p.files().find((f) => f.endsWith('/manifest.json'))!.replace(/\/manifest\.json$/, '');

    const list = JSON.parse(p.run('backup', 'folders', '--json').out);
    expect(list.folders.find((r: Any) => r.path === 'notes')).toMatchObject({ chosen: false, text: { files: 3 }, other: { files: 2 }, why: null });
    expect(await p.once()).toMatchObject({ result: 'unchanged' });

    expect(p.run('backup', 'folders', 'add', 'notes/').out).toMatch(/notes \(text files only\) goes in/);
    expect(p.choice().folders).toEqual([{ path: 'notes', all: false }]);
    // No text in a folder ticked once is what was asked for, not a backup that is not complete.
    expect(await p.once()).toMatchObject({ result: 'saved', complete: true });
    expect(inRepo()).toEqual(['notes/.gitattributes', 'notes/a.md', 'notes/broken.json']);
    const copy = execFileSync('git', ['--git-dir', p.bare, 'show', `main:${own2()}/project/notes/a.md`], { encoding: 'utf8', env: cleanGitEnv() });
    expect(copy).toMatch(/^my note\r\ntoken \[REDACTED:[\w-]+\]\r\n$/);

    expect(p.run('backup', 'folders', 'add', 'notes', '--all').out).toMatch(/cannot be checked for keys/);
    const all = await p.once();
    expect(all.leftOut).toEqual([{ file: 'project/notes/held-key.bin', why: 'it still held a key' }]);
    expect(inRepo()).toEqual(['notes/.gitattributes', 'notes/a.md', 'notes/broken.json', 'notes/pic.png']);
    // The same address again keeps the choice.
    expect(p.run('backup', 'on', p.bare, '--yes').code).toBe(0);
    expect(p.choice().folders).toEqual([{ path: 'notes', all: true }]);

    for (const [word, why] of [['notes/pic.png', /not one of the folders/], ['../x', /no path in the project/], ['scripts', /not one of/]] as [string, RegExp][]) {
      const r = p.run('backup', 'folders', 'add', word);
      expect(r.code, word).toBe(1);
      expect(r.out, word).toMatch(why);
    }
    expect(p.run('backup', 'folders', 'remove', 'notes').out).toMatch(/Older copies stay in the backup repo's history/);
    expect(await p.once()).toMatchObject({ result: 'saved' });
    expect(inRepo()).toEqual([]);
  }, 120_000);

  it('acceptance 6: a private GitLab repo gets the backup, the same repo turned public does not', async () => {
    const p = backed();
    const remote = 'https://gitlab.com/acme/backup.git';
    const env = { ...cleanGitEnv(), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${slash(p.bare)}.insteadOf`, GIT_CONFIG_VALUE_0: remote };
    p.set(B.CHOICE_FILE, { ...p.choice(), remote });
    p.change();
    const ask = (body: object) => ({ env, host: { fetchJson: async () => body } });
    expect(await p.once(ask({ status: 404, body: {} }))).toMatchObject({ result: 'saved' });
    expect(p.commits()).toBe(2);
    p.change();
    expect(await p.once(ask({ status: 200, body: { visibility: 'public' } }))).toMatchObject({ result: 'failed', failure: { kind: 'public' } });
    expect(p.commits()).toBe(2);
  }, 90_000);
});
