/* e2e-ok: git itself is what is tested (its object check, its hooks, its refs and its fast-forward), between two real repositories */
// =============================================================
// machinesHome.test.ts: plugin/docs/queue/hooks-examples/machines/home.mjs (MACH-RETURN-1), the border where work from another
// machine enters main's repo.
//
// Locks: (1) a branch that is not built on the sent commit is refused and the task's branch keeps its tip; (2) no ref but the
// task's branch and our one temporary ref is made or moved, whatever the worker offers; (3) no hook, no file monitor and
// no filter of main's repo runs; (4) git itself refuses a bad object, the second time too, and one it cannot parse; (5) what changed on main in the
// meantime is never overwritten; (6) a broken fetch is tried again with the same call; (7) saveReport writes the one path it
// is given. Two real repositories and a file path as the remote: no SSH and no network.
// Last: the team's shared list (hooks-examples/team/) between two people and one bare repo, the same kind of proof.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const { bringHome, saveReport } = await import('../../../../plugin/docs/queue/hooks-examples/machines/home.mjs');

const BRANCH = 'queue/T1';
const RUN = 'T1-a1';
const REF = `refs/ravenseat/machines/${RUN}`;
const MB = 1024 * 1024;
const LONG = 120_000; // many real git and node processes: the slowest test took 159 s on a busy PC, where the limit is doubled
const SPEC = {
  files: { 'README.md': 'start\n', '.gitignore': 'local.txt\n' },
  extraBranch: { name: BRANCH, files: { 'task.txt': 'sent\n' }, message: 'the sent commit' },
};
const ENV = cleanGitEnv({ GIT_AUTHOR_NAME: 'w', GIT_AUTHOR_EMAIL: 'w@example.invalid', GIT_COMMITTER_NAME: 'w', GIT_COMMITTER_EMAIL: 'w@example.invalid' });

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function tempDir() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-home-')));
  temps.push(dir);
  return dir;
}

function git(cwd: string, args: string[], input?: string) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV, input, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const write = (dir: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
};

/** Main's repo with the task's worktree, and the worker's repo on the same commit. */
function setup() {
  const dir = tempDir();
  const [main, tree, worker] = ['main', 'tree', 'worker'].map((n) => path.join(dir, n));
  copyRepoWithWorktree(main, tree, SPEC);
  copyRepo(worker, SPEC);
  git(worker, ['checkout', '-q', BRANCH]);
  const sent = git(main, ['rev-parse', BRANCH]);
  return {
    dir,
    main,
    tree,
    worker,
    sent,
    /** Commits files on the branch the worker is on, and gives the new tip. */
    commit(files: Record<string, string>) {
      write(worker, files);
      git(worker, ['add', '-f', '--', ...Object.keys(files)]);
      git(worker, ['commit', '-q', '-m', 'work']);
      return git(worker, ['rev-parse', 'HEAD']);
    },
    home: (o: object = {}) => bringHome({ worktree: tree, branch: BRANCH, sentSha: sent, remoteUrl: worker, remoteBranch: BRANCH, runId: RUN, gitEnv: ENV, ...o }),
    refs: () => Object.fromEntries(git(main, ['for-each-ref', '--format=%(refname) %(objectname)']).split('\n').map((l) => l.split(' '))) as Record<string, string>,
  };
}

describe('bringHome', () => {
  it('moves the task\'s branch and its files to the returned tip, and removes our ref', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n', 'new.txt': 'new\n' });
    const before = p.refs();
    expect(await p.home()).toEqual({ ok: true, tip });
    expect(p.refs()).toEqual({ ...before, [`refs/heads/${BRANCH}`]: tip });
    expect(fs.readFileSync(path.join(p.tree, 'new.txt'), 'utf8').trim()).toBe('new');
    expect(git(p.tree, ['status', '--porcelain'])).toBe('');
    // main stopped after the work came home and asks again: still home, nothing moves
    expect(await p.home()).toEqual({ ok: true, tip });
    expect(p.refs()).toEqual({ ...before, [`refs/heads/${BRANCH}`]: tip });
  }, LONG);

  it('refuses a returned branch that does not contain the sent commit: the local branch keeps its tip and our ref is kept', async () => {
    const p = setup();
    git(p.worker, ['checkout', '-q', 'main']);
    const other = p.commit({ 'task.txt': 'not built on what was sent\n' });
    git(p.worker, ['branch', '-f', BRANCH, other]);
    const before = p.refs();
    const r = await p.home();
    expect(p.refs()).toEqual({ ...before, [REF]: other });
    expect(r).toMatchObject({ ok: false, outcome: 'refused-work' });
    expect(r.why).toContain('not built on the commit that was sent');
    expect(fs.readFileSync(path.join(p.tree, 'task.txt'), 'utf8').trim()).toBe('sent');
    // the kept ref does not stop the next try
    git(p.worker, ['branch', '-f', BRANCH, p.sent]);
    git(p.worker, ['checkout', '-q', BRANCH]);
    const tip = p.commit({ 'task.txt': 'done\n' });
    expect(await p.home()).toEqual({ ok: true, tip });
    expect(p.refs()).toEqual({ ...before, [`refs/heads/${BRANCH}`]: tip });
  }, LONG);

  it('never makes or moves another ref, when the worker offers tags, other branches and a branch with the name of the base', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    git(p.worker, ['tag', 'light']);
    git(p.worker, ['tag', '-a', '-m', 'x', 'heavy']);
    git(p.worker, ['branch', 'extra']);
    git(p.worker, ['update-ref', 'refs/notes/commits', tip]);
    git(p.worker, ['branch', '-f', 'main', tip]);
    // main's own settings ask for more than the one branch
    for (const [k, v] of [['remote.w.url', p.worker], ['remote.w.fetch', '+refs/*:refs/*'], ['remote.w.tagOpt', '--tags'], ['fetch.prune', 'true'], ['fetch.pruneTags', 'true']]) git(p.main, ['config', k, v]);
    git(p.main, ['tag', 'mine']);
    const before = p.refs();
    expect(await p.home()).toEqual({ ok: true, tip });
    expect(p.refs()).toEqual({ ...before, [`refs/heads/${BRANCH}`]: tip });
    // the worker's branch called main, fetched by name, still only moves the task's branch
    git(p.worker, ['checkout', '-q', 'main']);
    const second = p.commit({ 'task.txt': 'more\n' });
    expect(await p.home({ remoteBranch: 'main', sentSha: tip })).toEqual({ ok: true, tip: second });
    expect(p.refs()).toEqual({ ...before, [`refs/heads/${BRANCH}`]: second });
  }, LONG);

  it('runs no hook and no file monitor of main\'s repo, from the hooks folder or from the settings', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    const left = path.join(p.dir, 'left.txt');
    const slash = (f: string) => f.replace(/\\/g, '/');
    const hooks = path.join(p.main, '.git', 'hooks');
    const events = ['reference-transaction', 'post-index-change', 'post-merge', 'post-checkout', 'pre-auto-gc', 'pre-merge-commit'];
    for (const name of [...events, 'monitor']) fs.writeFileSync(path.join(hooks, name), `#!/bin/sh\necho ${name} >> "${slash(left)}"\n`, { mode: 0o755 });
    git(p.main, ['config', 'core.hooksPath', slash(hooks)]);
    git(p.main, ['config', 'core.fsmonitor', slash(path.join(hooks, 'monitor'))]);
    for (const name of events) {
      git(p.main, ['config', `hook.own-${name}.command`, `echo own-${name} >> "${slash(left)}"`]);
      git(p.main, ['config', `hook.own-${name}.event`, name]);
    }
    fs.rmSync(left, { force: true });
    const r = await p.home();
    expect(fs.existsSync(left) ? fs.readFileSync(left, 'utf8') : 'no hook ran').toBe('no hook ran');
    expect(r).toEqual({ ok: true, tip });
    // the same hooks do run for a plain git call, so the line above proves something
    git(p.main, ['update-ref', 'refs/heads/control', tip]);
    git(p.tree, ['status']);
    expect(fs.readFileSync(left, 'utf8')).toMatch(/^reference-transaction$/m);
    expect(fs.readFileSync(left, 'utf8')).toMatch(/^monitor$/m);
  }, LONG);

  it('refuses a commit with a malformed object, with git\'s own words', async () => {
    const p = setup();
    const tree = git(p.worker, ['rev-parse', 'HEAD^{tree}']);
    const bad = git(p.worker, ['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\nparent ${p.sent}\nauthor nobody 1700000000 +0000\ncommitter nobody 1700000000 +0000\n\nbad\n`);
    git(p.worker, ['update-ref', `refs/heads/${BRANCH}`, bad]);
    const before = p.refs();
    const r = await p.home();
    expect(r).toMatchObject({ ok: false, outcome: 'refused-work' });
    expect(r.why).toMatch(/missingEmail/);
    expect(p.refs()).toEqual(before);
  }, LONG);

  it('refuses a bad object the second time too: the first try leaves nothing behind that git would take as checked', async () => {
    const p = setup();
    // git looks at this file's content only after every object is read
    p.commit({ '.gitmodules': ['[submodule "a"]', '\tpath = a', `\turl = ${'-'.repeat(2)}not-a-url`, ''].join('\n') });
    const before = p.refs();
    for (const n of [1, 2]) {
      expect(await p.home(), `try ${n}`).toMatchObject({ ok: false, outcome: 'refused-work', why: expect.stringMatching(/gitmodulesUrl/) });
      expect(p.refs()).toEqual(before);
    }
  }, LONG);

  it('refuses a commit that git cannot parse, or whose tree is no tree: trying again would not help', async () => {
    const p = setup();
    const body = (tree: string) => `tree ${tree}\nparent ${p.sent}\nauthor w <w@example.invalid> 1700000000 +0000\ncommitter w <w@example.invalid> 1700000000 +0000\n\nbad\n`;
    const make = (type: string, text: string) => git(p.worker, ['hash-object', '-t', type, '-w', '--stdin', '--literally'], text);
    const before = p.refs();
    const cases: [string, string, RegExp][] = [
      ['a broken tree line', make('commit', body('zzz')), /invalid commit/],
      ['a broken tag', make('tag', 'object zzz\ntype commit\ntag x\n\nbad\n'), /invalid tag/],
      ['a file as its tree', make('commit', body(git(p.worker, ['rev-parse', 'HEAD:task.txt']))), /not a tree/],
    ];
    for (const [name, sha, says] of cases) {
      // a worker that sends the object without a look at it: a bundle made by hand
      const pack = spawnSync('git', ['-C', p.worker, 'pack-objects', '--stdout', '-q'], { env: ENV, input: Buffer.from(`${sha}\n`), windowsHide: true });
      const bundle = path.join(p.dir, `${sha}.bundle`);
      fs.writeFileSync(bundle, Buffer.concat([Buffer.from(`# v2 git bundle\n${sha} refs/heads/${BRANCH}\n\n`), pack.stdout]));
      expect(await p.home({ remoteUrl: bundle }), name).toMatchObject({ ok: false, outcome: 'refused-work', why: expect.stringMatching(says) });
      expect(p.refs()).toEqual(before);
    }
    // a worker whose own git stops at the commit before it is sent
    fs.writeFileSync(path.join(p.worker, '.git', 'refs', 'heads', 'odd'), `${cases[0][1]}\n`);
    expect(await p.home({ remoteBranch: 'odd' })).toMatchObject({ ok: false, outcome: 'refused-work', why: expect.stringMatching(/bogus commit object/) });
    expect(p.refs()).toEqual(before);
  }, LONG);

  it('starts no filter that is set up on this machine, whatever the returned .gitattributes asks for', async () => {
    const p = setup();
    const left = path.join(p.dir, 'left.txt');
    const mark = (name: string) => `echo ${name} >> "${left.replace(/\\/g, '/')}"`;
    const own = { 'one.smudge': `${mark('smudge')}; cat`, 'one.clean': `${mark('clean')}; cat`, 'one.required': 'true', 'two.x.process': `${mark('process')}; exit 1`, 'two.x.required': 'true' };
    for (const [k, v] of Object.entries(own)) git(p.main, ['config', `filter.${k}`, v]);
    const tip = p.commit({ '.gitattributes': 'a.bin filter=one\nb.bin filter=two.x\n', 'a.bin': 'pointer a\n', 'b.bin': 'pointer b\n' });
    const r = await p.home();
    expect(fs.existsSync(left) ? fs.readFileSync(left, 'utf8') : 'no filter ran').toBe('no filter ran');
    expect(r).toEqual({ ok: true, tip });
    for (const f of ['a', 'b']) expect(fs.readFileSync(path.join(p.tree, `${f}.bin`), 'utf8').trim()).toBe(`pointer ${f}`);
    // the same filters do run for a plain git call, so the first line proves something
    for (const f of ['a.bin', 'b.bin']) {
      fs.rmSync(path.join(p.tree, f));
      spawnSync('git', ['-C', p.tree, 'checkout', '--', f], { env: ENV, windowsHide: true });
    }
    expect(fs.readFileSync(left, 'utf8')).toMatch(/^smudge$/m);
    expect(fs.readFileSync(left, 'utf8')).toMatch(/^process$/m);
  }, LONG);

  it('does not check out when it cannot turn a filter off', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    git(p.main, ['config', 'filter.a=b.smudge', 'cat']);
    const r = await p.home();
    expect(r).toMatchObject({ ok: false, outcome: 'not-home' });
    expect(r.why).toContain('filter.a=b.smudge');
    expect(p.refs()[`refs/heads/${BRANCH}`]).toBe(p.sent);
    git(p.main, ['config', '--unset', 'filter.a=b.smudge']);
    expect(await p.home()).toEqual({ ok: true, tip });
  }, LONG);

  it('refuses a branch that points at something else than a commit', async () => {
    const p = setup();
    p.commit({ 'task.txt': 'done\n' });
    git(p.worker, ['tag', '-a', '-m', 'x', 'heavy']);
    fs.writeFileSync(path.join(p.worker, '.git', 'refs', 'heads', 'odd'), `${git(p.worker, ['rev-parse', 'refs/tags/heavy'])}\n`);
    const r = await p.home({ remoteBranch: 'odd' });
    expect(r).toMatchObject({ ok: false, outcome: 'refused-work' });
    expect(r.why).toContain('a tag, not a commit');
    expect(p.refs()[`refs/heads/${BRANCH}`]).toBe(p.sent);
  }, LONG);

  it('overwrites nothing when the branch or the worktree changed on main in the meantime', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n', 'local.txt': 'from the worker\n' });
    const notHome = async (why: string) => {
      const r = await p.home();
      expect(r).toMatchObject({ ok: false, outcome: 'not-home' });
      expect(r.why).toContain(why);
    };
    // a changed file
    write(p.tree, { 'task.txt': 'edited here\n' });
    await notHome('changes that are not committed');
    expect(fs.readFileSync(path.join(p.tree, 'task.txt'), 'utf8')).toBe('edited here\n');
    git(p.tree, ['checkout', '-q', '--', 'task.txt']);
    // a file git ignores here, and the worker committed: git would take it without a word
    write(p.tree, { 'local.txt': 'mine\n' });
    await notHome('local.txt');
    expect(fs.readFileSync(path.join(p.tree, 'local.txt'), 'utf8')).toBe('mine\n');
    fs.rmSync(path.join(p.tree, 'local.txt'));
    // another branch in the worktree
    git(p.tree, ['checkout', '-q', '-b', 'elsewhere']);
    await notHome(`not on ${BRANCH}`);
    git(p.tree, ['checkout', '-q', BRANCH]);
    git(p.main, ['branch', '-D', 'elsewhere']);
    expect(p.refs()[`refs/heads/${BRANCH}`]).toBe(p.sent);
    // each of them put right: the same call brings the work home
    expect(await p.home()).toEqual({ ok: true, tip });
    // a commit of main's own on the branch
    write(p.tree, { 'task.txt': 'committed here\n' });
    git(p.tree, ['commit', '-q', '-am', 'local']);
    const own = git(p.tree, ['rev-parse', 'HEAD']);
    await notHome('has moved since the work was sent');
    expect(p.refs()[`refs/heads/${BRANCH}`]).toBe(own);
  }, LONG);

  it('is not home when the fetch stops halfway or cannot be stored, and the same call works later', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    const before = p.refs();
    const failsNow = async () => {
      const r = await p.home();
      expect(r).toMatchObject({ ok: false, outcome: 'not-home' });
      expect(r.why.length).toBeGreaterThan(20);
      expect(p.refs()).toEqual(before);
    };
    // the worker's side dies while it sends: one of its objects cannot be read
    const blob = git(p.worker, ['rev-parse', 'HEAD:task.txt']);
    const object = path.join(p.worker, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
    fs.renameSync(object, path.join(p.dir, 'aside'));
    await failsNow();
    fs.renameSync(path.join(p.dir, 'aside'), object);
    // main cannot store what comes, as with a full disk: a file lies where the packs go
    const pack = path.join(p.main, '.git', 'objects', 'pack');
    fs.rmSync(pack, { recursive: true, force: true });
    fs.writeFileSync(pack, '');
    await failsNow();
    fs.rmSync(pack);
    // no answer at all
    expect(await p.home({ remoteUrl: path.join(p.dir, 'nowhere') })).toMatchObject({ ok: false, outcome: 'not-home' });
    expect(await p.home()).toEqual({ ok: true, tip });
  }, LONG);

  it('takes no name that git could read as an option, a pattern or another ref', async () => {
    const p = setup();
    p.commit({ 'task.txt': 'done\n' });
    const before = p.refs();
    const bad = [
      ...['', '../../heads/main', '-x', '.x', 'a..b', 'x.lock', 'a b', 'x'.repeat(81), undefined].map((runId) => ({ runId })),
      ...['*', 'queue/*', '-x', 'a:refs/heads/main', '', undefined].map((remoteBranch) => ({ remoteBranch })),
      ...['-x', 'a..b', ''].map((branch) => ({ branch })),
      ...['HEAD', p.sent.slice(0, 10), '', undefined].map((sentSha) => ({ sentSha })),
      ...['-x', '', undefined].map((remoteUrl) => ({ remoteUrl })),
      ...['tree', '', undefined].map((worktree) => ({ worktree })),
    ];
    for (const o of bad) expect(await p.home(o), JSON.stringify(o)).toMatchObject({ ok: false, outcome: 'not-home', why: expect.stringContaining('was not called right') });
    expect(p.refs()).toEqual(before);
  }, LONG);

  it('works on the worktree it is given, whatever repository the environment names', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    const gitEnv = { ...ENV, GIT_DIR: path.join(p.worker, '.git'), GIT_WORK_TREE: p.worker, GIT_INDEX_FILE: path.join(p.dir, 'index') };
    expect(await p.home({ gitEnv })).toEqual({ ok: true, tip });
    expect(p.refs()[`refs/heads/${BRANCH}`]).toBe(tip);
  }, LONG);
});

describe('saveReport', () => {
  it('writes only to the given path, whatever the content says', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'in'));
    const file = path.join(dir, 'in', 'report.md');
    const text = `RESULT status=DONE\nreport: ../other.md\n${path.join(dir, 'other.md')}\n{"path":"../other.md"}\n`;
    expect(await saveReport(Buffer.from(text), file)).toEqual({ ok: true });
    expect(await saveReport(Buffer.from(`${text}again\n`), file)).toEqual({ ok: true });
    expect(fs.readdirSync(dir)).toEqual(['in']);
    expect(fs.readdirSync(path.join(dir, 'in'))).toEqual(['report.md']);
    expect(fs.readFileSync(file, 'utf8')).toBe(`${text}again\n`);
  });

  it('takes control characters out, except newline and tab', async () => {
    const file = path.join(tempDir(), 'report.md');
    const all = Array.from({ length: 0xa0 }, (_, i) => String.fromCharCode(i)).join('');
    expect(await saveReport(Buffer.from(`${all}æ\r\n`), file)).toEqual({ ok: true });
    const printable = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join('');
    expect(fs.readFileSync(file, 'utf8')).toBe(`\t\n${printable}æ\n`);
  });

  it('keeps the first 1 MB of a longer report, and the branch still comes home', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    const file = path.join(p.dir, 'report.md');
    const long = await saveReport(Buffer.from(`RESULT status=DONE\n${'æ'.repeat(MB)}`), file);
    expect(long).toEqual({ ok: true, note: expect.stringContaining('over 1 MB') });
    const saved = fs.readFileSync(file);
    expect(saved.length).toBeLessThanOrEqual(MB);
    expect(saved.length).toBeGreaterThan(MB - 4);
    expect(saved.toString('utf8')).toMatch(/^RESULT status=DONE\næ+$/);
    // bytes that are no text grow when they are written as text: still at most 1 MB
    expect(await saveReport(Buffer.alloc(MB, 0xff), file)).toMatchObject({ ok: true, note: expect.stringContaining('over 1 MB') });
    expect(fs.statSync(file).size).toBeLessThanOrEqual(MB);
    expect(await p.home()).toEqual({ ok: true, tip });
  }, LONG);

  it('says that the report is missing, and the branch still comes home', async () => {
    const p = setup();
    const tip = p.commit({ 'task.txt': 'done\n' });
    const file = path.join(p.dir, 'report.md');
    for (const none of [null, undefined, Buffer.alloc(0)]) expect(await saveReport(none, file)).toEqual({ ok: false, why: 'there is no report from the other machine' });
    expect(fs.existsSync(file)).toBe(false);
    expect(await p.home()).toEqual({ ok: true, tip });
  }, LONG);

  it('says why a report could not be written, and leaves no half file', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'taken', 'x'), { recursive: true });
    for (const file of [path.join(dir, 'taken'), path.join(dir, 'no-folder', 'report.md'), 'report.md', undefined]) {
      const r = await saveReport(Buffer.from('x\n'), file);
      expect(r, String(file)).toMatchObject({ ok: false });
      expect(r.why).toContain('could not be saved');
    }
    expect(fs.readdirSync(dir)).toEqual(['taken']);
  });
});

// The team's shared list (TEAM-1, hooks-examples/team/) lies here since it is the same kind of proof: what real git takes and
// refuses between repositories. Its rules are unit tested in teamPlugin.test.ts.
describe('two people and one list in a bare repo', () => {
  const CLI = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const TEAM = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'hooks-examples', 'team', 'index.mjs');
  const emptyRepo = (dir: string, url: string) => /* raw-git-init-ok: join takes only a repo without branches, and the template repos all have one */ git(dir, ['init', '-q', '--bare', '--template=', url]);
  const cliBefore = process.env.RAVENSEAT_CLI;
  afterAll(() => {
    if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
    else process.env.RAVENSEAT_CLI = cliBefore;
  });

  it('two take the same task at the same time and one wins, and a send that is cut off counts once', async () => {
    process.env.RAVENSEAT_CLI = CLI;
    const S = await import('../../../../plugin/docs/queue/hooks-examples/team/share.mjs');
    const B = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/backup.js');
    const dir = tempDir();
    const url = path.join(dir, 'list.git');
    emptyRepo(dir, url);
    copyRepo(path.join(dir, 'kari'), SPEC);
    copyRepo(path.join(dir, 'ola'), SPEC);
    const start = (name: string, words: string[]) => {
      const home = path.join(dir, `home-${name}`);
      fs.mkdirSync(home, { recursive: true });
      const env = cleanEnvNoGit({ HOME: home, USERPROFILE: home, RAVENSEAT_CLI: CLI, QUEUE_ROOT: path.join(dir, name) });
      return spawnSync(process.execPath, [TEAM, ...words], { cwd: path.join(dir, name), env, encoding: 'utf8', windowsHide: true });
    };
    for (const name of ['kari', 'ola']) expect(start(name, ['join', url, '--name', name])).toMatchObject({ status: 0, stderr: '' });

    let cut = false;
    const git = async (args: string[], o: object) => {
      const r = await B.runGit(args, o);
      if (!cut || !args.includes('push')) return r;
      cut = false;
      return { ...r, code: 128, stderr: '', timedOut: true };
    };
    const [kari, ola] = await Promise.all(['kari', 'ola'].map((n) => S.openShare({ root: path.join(dir, n), home: path.join(dir, `home-${n}`), git })));
    const facts = { localId: 'A-1', branch: 'queue/A-1', files: ['src/a.ts'], db: [], shared: [] };
    const now = new Date().toISOString();
    for (let round = 0; round < 3; round++) {
      const { record } = await kari.add({ title: `Task ${round}` });
      const got = await Promise.all([kari.change(record!.id, S.take('kari', facts, now)), ola.change(record!.id, S.take('ola', facts, now))]);
      expect(got.map((r) => r.ok).sort()).toEqual([false, true]);
      const winner = got[0].ok ? 'kari' : 'ola';
      for (const share of [kari, ola]) expect((await share.list()).tasks.find((t: { id: string }) => t.id === record!.id)).toMatchObject({ startedBy: winner, responsible: winner });
    }
    cut = true;
    expect(await ola.add({ title: 'Once' })).toMatchObject({ ok: true });
    expect(cut).toBe(false);
    await kari.list();
    const tasks = JSON.parse(start('kari', ['status', '--json']).stdout).tasks as { title: string }[];
    expect(tasks.map((t) => t.title).sort()).toEqual(['Once', 'Task 0', 'Task 1', 'Task 2']);
    expect(spawnSync('git', ['--git-dir', url, 'fsck', '--strict', '--no-dangling', '--no-progress'], { encoding: 'utf8', env: ENV, windowsHide: true })).toMatchObject({ status: 0, stderr: '' });

    fs.rmSync(url, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const gone = start('ola', ['add', 'No repo']);
    expect(gone).toMatchObject({ status: 1, stdout: '' });
    expect(gone.stderr).toMatch(/^team: the team's repo is gone, or your git may not use it [^\n]*\n$/);
    expect(JSON.parse(start('ola', ['status', '--json']).stdout)).toMatchObject({ joined: true, lastFault: expect.stringContaining('is gone') });
  }, LONG);

  it('two starts on the same file at the same time: one stops, the other delivers, and the first can start', async () => {
    const dir = tempDir();
    const url = path.join(dir, 'list.git');
    emptyRepo(dir, url);
    type Row = { status: string; blocks?: { to?: string }[] };
    const people = ['kari', 'ola'].map((name) => {
      const [root, home, folder, task] = [path.join(dir, name), path.join(dir, `home-${name}`), path.join(dir, `queue-${name}`), `${name.toUpperCase()}-1`];
      copyRepo(root, SPEC);
      fs.mkdirSync(home);
      fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ hooks: { 'worktree.created': [{ cmd: ['node', '.ravenseat/hooks/team/index.mjs'], plugin: 'team', may: ['queue'] }] } }));
      const seed = (state: object) => seedQueue(folder, { tasks: [{ id: task, title: `The page of ${name}`, domain: 'web', class: 'D', mission: 'x', owned_files: ['src/a.ts'], ...state }] });
      const env = cleanEnvNoGit({ HOME: home, USERPROFILE: home, RAVENSEAT_CLI: CLI, QUEUE_ROOT: root, QUEUE_FOLDER: folder });
      /** The plugin as the core starts it: a command, or an event with its payload on stdin. */
      const run = (words: string[], event?: string) =>
        new Promise<string>((resolve, reject) => {
          const child = spawn(process.execPath, [TEAM, ...words], { cwd: root, env: { ...env, ...(event ? { RAVENSEAT_HOOK_EVENT: event } : {}) }, windowsHide: true });
          let [out, err] = ['', ''];
          child.stdout.on('data', (d) => (out += d));
          child.stderr.on('data', (d) => (err += d));
          child.on('error', reject);
          child.on('close', (code) => (code === 0 && !err ? resolve(out.trim()) : reject(new Error(`exit ${code}: ${err}`))));
          child.stdin.end(JSON.stringify({ task: { id: task } }));
        });
      seed({ status: 'running' });
      return { name, root, task, seed, run, row: () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0] as Row };
    });
    for (const p of people) await p.run(['join', url, '--name', p.name]);

    const said = await Promise.all(people.map((p) => p.run([], 'worktree.created')));
    const [first, other] = said[0] ? people : [...people].reverse();
    expect([...said].sort()[0]).toBe(''); // the other one just goes on
    const { block } = JSON.parse(said.find(Boolean)!);
    expect(block).toMatch(new RegExp(`^${other.name} has src/a\\.ts in "The page of ${other.name}" since .*: ravenseat team allow ${first.task}$`));
    first.seed({ status: 'waiting', blocks: [{ code: 'user-hook', from: new Date().toISOString(), note: `blocked by your hook node .ravenseat/hooks/team/index.mjs: "${block}"` }] });

    // Merged on the other's own main is not enough: the first one cannot fetch it from there.
    other.seed({ status: 'done', merge_commit: git(other.root, ['rev-parse', 'HEAD']) });
    for (const p of [other, first]) await p.run([], 'events');
    expect(first.row().blocks![0].to).toBeUndefined();
    git(other.root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    await other.run([], 'after.push');
    await first.run([], 'events');
    expect(first.row().blocks![0].to).toEqual(expect.any(String));
    expect(await first.run([], 'worktree.created')).toBe('');
  }, LONG);

  it('a shared folder: a file reaches the other clone, the change comes back, two sends at once both arrive, and leave deletes nothing', async () => {
    const dir = tempDir();
    const url = path.join(dir, 'list.git');
    emptyRepo(dir, url);
    const [kari, ola] = ['kari', 'ola'].map((name) => {
      const [root, home, folder] = [path.join(dir, name), path.join(dir, `home-${name}`), path.join(dir, `queue-${name}`)];
      copyRepo(root, SPEC);
      fs.mkdirSync(home);
      fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true });
      fs.writeFileSync(path.join(root, '.git', 'info', 'exclude'), 'notes/\n');
      seedQueue(folder, { tasks: [] });
      const env = cleanEnvNoGit({ HOME: home, USERPROFILE: home, RAVENSEAT_CLI: CLI, QUEUE_ROOT: root, QUEUE_FOLDER: folder });
      const run = (words: string[], more: Record<string, string> = {}) =>
        new Promise<string>((resolve, reject) => {
          const child = spawn(process.execPath, [TEAM, ...words], { cwd: root, env: { ...env, ...more }, windowsHide: true });
          let said = '';
          for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (said += d));
          child.on('error', reject);
          child.on('close', (code) => (code === 0 ? resolve(said) : reject(new Error(`exit ${code}: ${said}`))));
          child.stdin.end('{}');
        });
      const at = (f: string) => path.join(root, 'notes', f);
      return { run, look: () => run([], { RAVENSEAT_HOOK_EVENT: 'events' }), write: (f: string, text: string) => fs.writeFileSync(at(f), text), read: (f: string) => fs.readFileSync(at(f), 'utf8'), root };
    });
    for (const [p, name] of [[kari, 'kari'], [ola, 'ola']] as const) await p.run(['join', url, '--name', name]);
    fs.mkdirSync(path.join(kari.root, 'notes'));
    kari.write('plan \u00e5.md', 'one\r\n');
    await expect(kari.run(['folders', 'add', 'notes'], { RAVENSEAT_TASK_ID: 'A-1' })).rejects.toThrow("the owner's own choice, so it is not made from a task");
    expect(await kari.run(['folders', 'add', 'notes'])).toContain('they stay in its history');
    expect(await ola.run(['folders', 'add', 'notes'])).toContain('notes is received here');
    expect(ola.read('plan \u00e5.md')).toBe('one\r\n');

    ola.write('plan \u00e5.md', 'two\n');
    await ola.look();
    await kari.look();
    expect(kari.read('plan \u00e5.md')).toBe('two\n');

    kari.write('k.md', 'k');
    ola.write('o.md', 'o');
    await Promise.all([kari.look(), ola.look()]);
    await Promise.all([kari.look(), ola.look()]);
    expect([kari.read('o.md'), ola.read('k.md')]).toEqual(['o', 'k']);

    kari.write('k.md', 'by kari');
    ola.write('k.md', 'by ola');
    await kari.look();
    expect(await ola.look()).toContain('team: notes/k.md was changed both by you and by kari');
    expect([ola.read('k.md'), ola.read('k.kari.md')]).toEqual(['by ola', 'by kari']);

    await ola.run(['leave']);
    expect(fs.readdirSync(path.join(ola.root, 'notes')).sort()).toEqual(['k.kari.md', 'k.md', 'o.md', 'plan \u00e5.md']);
    const names = (branch: string) => git(dir, ['--git-dir', url, '-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', branch]).split('\n');
    expect(names('ravenseat-team-folders')).toEqual(['files/notes/k.md', 'files/notes/o.md', 'files/notes/plan \u00e5.md', 'folders.json', expect.stringMatching(/^people\/kari\./)]);
    expect(names('ravenseat-team').filter((f) => /notes|folders/.test(f))).toEqual([]); // the list itself knows nothing of it
    // The last one to leave clears the files, also one whose name would be a command of its own in the stream to git.
    const branch = 'refs/heads/ravenseat-team-folders';
    git(dir, ['--git-dir', url, '-c', 'core.protectNTFS=false', 'fast-import', '--quiet', '--done'], `commit ${branch}\ncommitter x <x@example.invalid> 1 +0000\ndata 0\nfrom ${branch}^0\nM 100644 inline "files/notes/odd\\nD folders.json"\ndata 1\nx\ndone\n`);
    await kari.run(['leave']);
    expect(names('ravenseat-team-folders')).toEqual(['folders.json']);
    expect(spawnSync('git', ['--git-dir', url, 'fsck', '--strict', '--no-dangling', '--no-progress'], { encoding: 'utf8', env: ENV, windowsHide: true })).toMatchObject({ status: 0, stderr: '' });
  }, LONG);
});
