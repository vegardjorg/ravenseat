// =============================================================
// backupRestore.test.ts: `ravenseat backup restore`, from a real backup repo into another folder, through the real command.
//
// Why: this is the one time the backup has to work, on a computer where nothing else does yet. So the backup is made by the
// real backup, the repo is a local bare one, and what comes back is read from the files. A repo is also other people's
// data: a path that leads out, a damaged file and a newer format must change nothing here.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';
import { project, SCRIPTS, task, tmp } from './redteam/project';

/* eslint-disable @typescript-eslint/no-require-imports */
const B = require('../../../plugin/scripts/orchestrator/lib/backup.js');
const QA = require('../../../plugin/scripts/orchestrator/lib/queueArchive.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const OLD = process.platform === 'win32' ? 'D:/old-computer/scratch' : '/home/old-computer/scratch';
const MAN = 'manifest.json';
const read = (file: string): Any => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A project whose commands see nothing of this test run's own session. */
function plain(tasks: object[] = []) {
  const p = project({ tasks });
  const env = p.env as Record<string, string | undefined>;
  for (const k of ['RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN', 'RAVENSEAT_HOST', 'QUEUE_HOOK', 'QUEUE_TICK']) env[k] = undefined;
  const lead = (h: string) => {
    env.RAVENSEAT_HOST = h;
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ host: h }));
  };
  const queue = () => read(path.join(p.folder, 'queue.json'));
  const byId = (id: string) => queue().tasks.find((t: Any) => t.id === id);
  return { ...p, lead, queue, byId };
}

/** The queue of the old computer: one task of each kind, an archive, a plan with its document, decisions, notes. */
const OLD_TASKS = () => [
  task('A'),
  {
    ...task('RUN'), status: 'running', started: '2026-12-01T10:00:00.000Z', branch: 'queue/RUN', scratchpad: OLD,
    attempts: [{ id: 'RUN#1', state: 'running', started: '2026-12-01T10:00:00.000Z', work_root: OLD, artifacts: { report: `${OLD}/RUN/track-result.md` } }],
  },
  { ...task('PICK'), status: 'picked', picked_by: 'someone', picked_at: '2026-12-01T10:00:00.000Z', branch: 'queue/PICK' },
  { ...task('GONE'), status: 'review', branch: 'queue/GONE', delivered: '2026-12-01T11:00:00.000Z', review_package: `${OLD}/rev-GONE` },
  { ...task('HERE'), status: 'review', branch: 'queue/HERE', delivered: '2026-12-01T11:00:00.000Z', review_package: `${OLD}/rev-HERE` },
];

function oldComputer({ bare = path.join(tmp('br-to-'), 'backup.git'), tasks = OLD_TASKS(), host = null as string | null } = {}) {
  const p = plain(tasks);
  if (host) p.lead(host);
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(p.folder, rel)), { recursive: true });
    fs.writeFileSync(path.join(p.folder, rel), text);
  };
  put('queue-archive.json', QA.markerText?.() ?? JSON.stringify({ version: 2, layout: 'months', folder: 'queue-archive' }));
  put('queue-archive/2026-11.json', JSON.stringify({ version: 1, tasks: [{ ...task('OLD-1'), status: 'done', archived_at: '2026-11-20T10:00:00.000Z' }, { ...task('A'), status: 'done', archived_at: '2026-11-20T10:00:00.000Z' }] }));
  put('plans.json', JSON.stringify({ version: 1, entries: [{ id: 'P-1', title: 'A plan', type: 'plan', sources: [{ path: 'plans/p1.md' }] }] }));
  put('owner-log.json', JSON.stringify({ version: 1, rows: [{ key: 'k1', answer: 'yes' }] }));
  put('handover-ongoing.md', 'the handover note\n');
  put('mission/deep/er/note.md', 'a long mission\n');
  fs.mkdirSync(path.join(p.repo, 'plans'));
  fs.writeFileSync(path.join(p.repo, 'plans', 'p1.md'), '# The plan\n');
  fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'plans/\n');
  const r = p.run('backup', 'on', bare, '--yes');
  if (r.code !== 0) throw new Error(r.out);
  const { project: name, machine } = read(path.join(p.folder, B.CHOICE_FILE));
  return { ...p, bare, name, machine, own: `projects/${name}/${machine}` };
}

/** The same project cloned on a new computer: no queue, no config, in another folder. */
function newComputer() {
  const p = plain();
  fs.rmSync(path.join(p.folder, 'queue.json'));
  fs.rmSync(p.configFile);
  return p;
}

/** The same as a real clone, before init: nothing names a data folder or a config file to its commands. */
function cloned(old: { repo: string }) {
  const repo = tmp('br-clone-');
  fs.rmSync(repo, { recursive: true });
  execFileSync('git', ['clone', '-q', old.repo, repo], { env: cleanGitEnv(), stdio: 'ignore' });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { cwd: repo, encoding: 'utf8', env: cleanGitEnv({ CLAUDE_PROJECT_DIR: undefined }), timeout: 170_000, windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { repo, run };
}

const git = (bare: string, args: string[], input?: string) => execFileSync('git', ['--git-dir', bare, ...args], { encoding: 'utf8', env: cleanGitEnv({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' }), input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
/** Puts one file in the repo at any path git can store, also one no working folder could hold; null takes it out. */
function putInRepo(bare: string, parts: string[], text: string | null, mode = '100644') {
  const oid = text === null ? null : git(bare, ['hash-object', '-w', '--stdin'], text);
  const tree = (at: string | null, [first, ...rest]: string[]): string => {
    const rows = at ? git(bare, ['ls-tree', at]).split('\n').filter(Boolean) : [];
    const mine = rows.find((r) => r.endsWith(`\t${first}`));
    const others = rows.filter((r) => r !== mine);
    const row = rest.length ? `040000 tree ${tree(mine?.split(/[ \t]/)[2] ?? null, rest)}\t${first}` : oid && `${mode} blob ${oid}\t${first}`;
    return git(bare, ['mktree'], `${[...others, ...(row ? [row] : [])].join('\n')}\n`);
  };
  const commit = git(bare, ['commit-tree', tree('main^{tree}', parts), '-p', 'main', '-m', 'changed']);
  git(bare, ['update-ref', 'refs/heads/main', commit]);
}
/** Many files in the repo in one commit, all with one text: through an index of its own, a few git calls whatever their number. */
function putAll(bare: string, own: string, files: string[], text: string) {
  const env = cleanGitEnv({ GIT_INDEX_FILE: path.join(tmp('br-index-'), 'index'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' });
  const g = (args: string[], input = '') => execFileSync('git', ['--git-dir', bare, ...args], { encoding: 'utf8', env, input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const oid = g(['hash-object', '-w', '--stdin'], text);
  g(['read-tree', 'main']);
  g(['update-index', '--index-info'], files.map((f) => `100644 ${oid}\t${own}/${f}\n`).join(''));
  g(['update-ref', 'refs/heads/main', g(['commit-tree', g(['write-tree']), '-p', 'main', '-m', 'changed'])]);
}
/** The manifest in the repo with some fields changed (undefined: taken out). */
function manifest(bare: string, own: string, fields: object) {
  const m = JSON.parse(git(bare, ['show', `main:${own}/${MAN}`]));
  putInRepo(bare, [...own.split('/'), MAN], JSON.stringify({ ...m, ...fields }));
}

/** Every file under a folder with its text: what "nothing was changed" is checked with. Locks and logs are left out. */
function all(dir: string) {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && !/\.lock|times\.jsonl/.test(e.name)) out[path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/')] = fs.readFileSync(path.join(e.parentPath, e.name), 'utf8');
  }
  return out;
}

describe('what comes back (acceptance)', () => {
  it('1: a backup made in one folder is restored in a fresh clone in another folder, with tasks, archive, plans, decisions and handover notes', () => {
    const old = oldComputer();
    const p = newComputer();
    const ask = p.run('backup', 'restore', old.bare);
    expect(ask.code, ask.out).toBe(1);
    expect(ask.out).toContain(old.name);
    expect(ask.out).toContain(old.machine);
    expect(ask.out).toMatch(/5 tasks, 1 plan\b/);
    expect(ask.out).toMatch(/complete/);
    expect(ask.out).toMatch(/Nothing was changed/);
    expect(fs.existsSync(path.join(p.folder, 'queue.json'))).toBe(false);

    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(['A', 'RUN', 'PICK', 'GONE', 'HERE']);
    for (const f of ['queue-archive/2026-11.json', 'plans.json', 'owner-log.json', 'handover-ongoing.md', 'mission/deep/er/note.md', 'queue.config.json'])
      expect(fs.readFileSync(path.join(p.folder, f), 'utf8'), f).toBe(fs.readFileSync(path.join(old.folder, f), 'utf8'));
    expect(fs.readFileSync(path.join(p.repo, 'plans', 'p1.md'), 'utf8')).toBe('# The plan\n');
    // A task in both the queue and the archive counts once.
    expect(r.out).toMatch(/5 tasks, 1 in the archive, 1 plan\b/);
    // The way on, and the backup is not on by itself: the old computer's choice is not brought along.
    expect(r.out).toContain(`backup on ${old.bare.replace(/\\/g, '/')} --yes`);
    expect(fs.existsSync(path.join(p.folder, B.CHOICE_FILE))).toBe(false);
    expect(p.run('show').code).toBe(0);

    // This computer then gets its own folder, and the old one keeps its.
    expect(p.run('backup', 'on', old.bare, '--yes').code).toBe(0);
    const mine = read(path.join(p.folder, B.CHOICE_FILE));
    expect(mine.project).toBe(old.name);
    expect(mine.machine).not.toBe(old.machine);
  });

  it('1b: before init, with the config in the backup: the queue lands in the folder that config names, ignored by git', () => {
    const old = oldComputer();
    fs.writeFileSync(old.configFile, JSON.stringify({ dataFolder: '.ravenseat/data', branchPrefix: 'q/' }));
    expect(old.run('backup', 'now').code).toBe(0);
    const { repo, run } = cloned(old);
    // The folder is named before --yes: it is not the default.
    expect(run('backup', 'restore', old.bare).out).toMatch(/The queue goes into \.ravenseat\/data\b/);
    expect(fs.existsSync(path.join(repo, '.ravenseat'))).toBe(false);
    const r = run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(read(path.join(repo, '.ravenseat', 'data', 'queue.json')).tasks).toHaveLength(5);
    expect(read(path.join(repo, 'queue.config.json')).branchPrefix).toBe('q/');
    expect(fs.existsSync(path.join(repo, 'scripts'))).toBe(false);
    expect(execFileSync('git', ['-C', repo, 'status', '--porcelain', '-uall'], { encoding: 'utf8', env: cleanGitEnv() })).not.toContain('.ravenseat/data');
    expect(run('show').out).toContain('RUN');
  });

  it.each([['claude', 'codex'], ['codex', 'antigravity'], ['antigravity', 'claude']])('2: a backup made with %s as leader is restored with %s as leader', (from, to) => {
    const old = oldComputer({ host: from });
    const p = newComputer();
    p.lead(to);
    // Under Codex and Antigravity the client itself may not restore: the owner does it in a terminal of their own.
    (p.env as Any).RAVENSEAT_HOST = undefined;
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.queue().tasks).toHaveLength(5);
    expect(read(path.join(p.folder, 'orchestrator.json')).host).toBe(to);
  });

  it('3: running tasks, and delivered tasks without their branch, come back as waiting', () => {
    const old = oldComputer();
    const p = newComputer();
    p.g(['branch', 'queue/HERE']);
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.queue().tasks.map((t: Any) => `${t.id} ${t.status}`)).toEqual(['A waiting', 'RUN waiting', 'PICK waiting', 'GONE waiting', 'HERE review']);
    expect(p.byId('RUN').attempts[0]).toMatchObject({ state: 'ended', outcome: 'interrupted' });
    expect(p.byId('RUN').remarks.at(-1)).toMatch(/restored from the backup.*was running/);
    expect(p.byId('GONE').remarks.at(-1)).toMatch(/queue\/GONE is not in this clone/);
    expect(p.byId('PICK').picked_by).toBeUndefined();
    expect(p.byId('A').remarks ?? []).toEqual([]);
    // No path of the old computer is left where a command would use it.
    expect(JSON.stringify(p.queue())).not.toContain('old-computer');
    expect(r.out).toMatch(/waiting again: RUN, PICK, GONE/);
  });

  it('3b: before init a delivered task is looked for under the backup\'s own branch prefix; a config that is here keeps its own', async () => {
    const R = require('../../../plugin/scripts/orchestrator/lib/backupRestore.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const old = oldComputer({ tasks: [{ ...task('OWN'), status: 'review', delivered: '2026-12-01T11:00:00.000Z' }] });
    putInRepo(old.bare, [...old.own.split('/'), 'project', 'queue.config.json'], JSON.stringify({ branchPrefix: 'q/' }));
    const p = newComputer();
    p.g(['branch', 'q/OWN']);
    const back = async () => (await R.look({ folder: p.folder, root: p.repo, cfg: { branchPrefix: 'queue/' }, configFile: p.configFile, address: old.bare, env: p.env })).back;
    expect(await back()).toEqual([]);
    fs.writeFileSync(p.configFile, '{}');
    expect(await back()).toMatchObject([{ id: 'OWN', why: expect.stringContaining('queue/OWN') }]);
  });

  it('4: a queue with tasks is never replaced without --yes, and the old files are kept', () => {
    const old = oldComputer();
    const p = plain([task('MINE'), task('MINE-2')]);
    fs.writeFileSync(p.configFile, JSON.stringify({ features: { cloud: false } }));
    fs.mkdirSync(path.join(p.folder, 'queue-archive'));
    fs.writeFileSync(path.join(p.folder, 'queue-archive', '2025-01.json'), JSON.stringify({ version: 1, tasks: [task('OLDER')] }));
    fs.writeFileSync(path.join(p.folder, 'board.key'), 'fake-board-key-1234\n');
    const before = all(p.folder);
    const ask = p.run('backup', 'restore', old.bare);
    expect(ask.code).toBe(1);
    expect(ask.out).toMatch(/2 tasks are here now/);
    expect(all(p.folder)).toEqual(before);

    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    // Not one task of the two queues mixed: the archive month only the old queue had is gone from it.
    expect(p.queue().tasks.map((t: Any) => t.id)).not.toContain('MINE');
    expect(fs.existsSync(path.join(p.folder, 'queue-archive', '2025-01.json'))).toBe(false);
    const [time] = fs.readdirSync(path.join(p.folder, 'before-restore'));
    const kept = all(path.join(p.folder, 'before-restore', time));
    expect(kept['queue.json']).toBe(before['queue.json']);
    expect(kept['queue-archive/2025-01.json']).toBe(before['queue-archive/2025-01.json']);
    expect(Object.keys(kept)).not.toContain('board.key');
    expect(r.out).toContain(`before-restore/${time}`);
    // The config here stays; the backup's one lies beside it and is named.
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before['queue.config.json']);
    expect(r.out).toContain('queue.config.from-backup.json');
    expect(fs.existsSync(path.join(p.folder, 'queue.config.from-backup.json'))).toBe(true);
    // The kept files never go in the next backup.
    expect(B.dataFiles(p.folder).some((f: Any) => f.to.includes('before-restore'))).toBe(false);
  });

  it('5: with two computers in the repo the newest is chosen and the other is named', () => {
    const one = oldComputer();
    const two = oldComputer({ bare: one.bare, tasks: [task('NEWEST')] });
    expect(two.name).toBe(one.name);
    expect(two.machine).not.toBe(one.machine);
    manifest(one.bare, one.own, { time: '2026-01-01T10:00:00.000Z' });
    const p = newComputer();
    const r = p.run('backup', 'restore', one.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(['NEWEST']);
    expect(r.out).toMatch(new RegExp(`also in the repo: ${one.machine} \\(2026-01-01`));

    const other = newComputer();
    expect(other.run('backup', 'restore', one.bare, '--machine', one.machine, '--yes').code).toBe(0);
    expect(other.queue().tasks).toHaveLength(5);
    const none = newComputer().run('backup', 'restore', one.bare, '--machine', 'no-such', '--yes');
    expect(none.code).toBe(1);
    expect(none.out).toContain(two.machine);
  });
});

describe('the issues, the posted reports and the owner\'s choices', () => {
  const IC = require('../../../plugin/scripts/orchestrator/lib/issueCheck.js'); // eslint-disable-line @typescript-eslint/no-require-imports
  const ST = require('../../../plugin/scripts/orchestrator/lib/issueStore.js'); // eslint-disable-line @typescript-eslint/no-require-imports
  const AT = '2026-12-01T10:00:00.000Z';
  const issue = (key: string, more: object = {}) => ({ source: 'github', key, title: `Issue ${key}`, author: 'someone', createdAt: AT, updatedAt: AT, open: true, state: 'new', ...more });
  const check = { at: '2026-12-02T10:00:00.000Z', commit: 'a1'.repeat(20), readAll: true, textHash: 'b2'.repeat(32), type: 'bug', severity: 'low', suspicious: false, status: 'real', places: ['src/a.js:1'], summary: 'It is so', task: 'Fix it' };
  const storeOf = (...items: Any[]) => JSON.stringify({ version: 1, sources: { github: { repo: 'acme/tool' } }, items: Object.fromEntries(items.map((x) => [`github:${x.key}`, x])) });
  const write = (folder: string, files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.writeFileSync(path.join(folder, rel), text);
    }
  };
  const settings = (file: string, issues: object) => fs.writeFileSync(file, JSON.stringify({ ...(fs.existsSync(file) ? read(file) : {}), issues }, null, 2));
  /** The old computer with these files and issue settings in its backup. */
  function withIssues(files: Record<string, string>, issues: object | null = null, tasks?: Any[]) {
    const old = oldComputer(tasks ? { tasks } : {});
    write(old.folder, files);
    if (issues) settings(old.configFile, issues);
    const r = old.run('backup', 'now');
    if (r.code !== 0) throw new Error(r.out);
    return old;
  }
  const line = (out: string, start: string) => out.split('\n').find((l) => l.startsWith(start)) ?? '';

  it('acceptance 1: in an empty folder a dismissed issue stays dismissed, a checked one is not checked again and a posted report is not offered again', () => {
    const p = newComputer();
    // Both computers have the project's first commit, so it stands for the merge that was pushed.
    const sha = p.g(['rev-parse', 'HEAD']);
    const files = {
      'issues/issue-store.json': storeOf(issue('12', { state: 'dismissed' }), issue('13', { check }), issue('14')),
      'issue-reports.json': JSON.stringify({ reported: { [`FIXED@${sha}`]: { at: AT, target: 'acme/tool#12' } } }),
      'direction-approved.json': JSON.stringify({ version: 1, approved: { fields: { what: 'A queue' }, by: 'owner', at: AT }, settled: {} }),
      'secret-scan-ignore.json': JSON.stringify({ version: 1, salt: 'c3'.repeat(16), ignored: [{ hash: 'd4'.repeat(8), at: AT }] }),
    };
    const old = withIssues(files, { onPush: 'comment' }, [{ ...task('FIXED'), status: 'done', merge_commit: sha, issue: { repo: 'acme/tool', number: 12 } }]);
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    for (const [f, text] of Object.entries(files)) expect(fs.existsSync(path.join(p.folder, f)) && fs.readFileSync(path.join(p.folder, f), 'utf8'), f).toBe(text);
    expect(ST.readStore(p.folder).items['github:12'].state).toBe('dismissed');
    const due = IC.due({ folder: p.folder, config: { issues: { check: { enabled: true } } }, sources: ['github'], now: Date.now() });
    expect(due.map((x: Any) => x.key)).toEqual(['14']);

    const gh = path.join(tmp('br-gh-'), 'gh.mjs');
    fs.writeFileSync(gh, 'export default () => ({ code: 0, out: \'{"visibility":"PRIVATE"}\', err: \'\' });\n');
    (p.env as Any).QUEUE_GH = gh;
    p.g(['remote', 'set-url', 'origin', 'https://github.com/acme/tool.git']);
    p.g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    expect(p.run('issues', 'report').out).toMatch(/nothing to report/);
    fs.rmSync(path.join(p.folder, 'issue-reports.json'));
    expect(p.run('issues', 'report').out).toContain('acme/tool#12'); // without the restored log it would be
  });

  it('acceptance 3: a source trusted without a check is not trusted after a restore, one line says so, and the settings here keep their own', () => {
    const old = withIssues({}, { onPush: 'off', check: { enabled: true, trusted: ['github', 'tracker'] } });
    const p = newComputer();
    const says = 'The security check of issues was turned off for github, tracker on the other computer.';
    expect(line(p.run('backup', 'restore', old.bare).out, says)).toMatch(/does not come back.*issues security-check/);
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(r.out.split(says)).toHaveLength(2);
    expect(read(p.configFile).issues).toEqual({ onPush: 'off', check: { enabled: true } });

    const own = newComputer();
    settings(own.configFile, { check: { trusted: ['mine'] } });
    const before = fs.readFileSync(own.configFile, 'utf8');
    expect(own.run('backup', 'restore', old.bare, '--yes').code).toBe(0);
    expect(fs.readFileSync(own.configFile, 'utf8')).toBe(before);
    expect(read(path.join(own.folder, 'queue.config.from-backup.json')).issues.check).toEqual({ enabled: true });
  });

  it('an older backup without these files restores as before: what is here of them stays', () => {
    const old = oldComputer();
    const p = plain([task('MINE')]);
    const mine = { 'issues/issue-store.json': storeOf(issue('12', { state: 'dismissed' })), 'issue-reports.json': '{"reported":{}}', 'direction-approved.json': '{"version":1}', 'secret-scan-ignore.json': '{"version":1}' };
    write(p.folder, mine);
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(p.queue().tasks).toHaveLength(5);
    expect(all(p.folder)).toMatchObject(mine);
  });

  it('the log of posts here and the one in the backup are joined, so nothing posted from either is offered again', () => {
    const row = (n: number, url = 'here') => ({ at: AT, target: `acme/tool#${n}`, url });
    const old = withIssues({ 'issue-reports.json': JSON.stringify({ reported: { 'A@1': row(1, 'there'), 'B@2': row(2, 'there') } }) });
    const p = plain([task('MINE')]);
    const mine = JSON.stringify({ reported: { 'B@2': row(2), 'C@3': row(3) } });
    write(p.folder, { 'issue-reports.json': mine });
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    const joined = { reported: { 'A@1': row(1, 'there'), 'B@2': row(2), 'C@3': row(3) } };
    expect(read(path.join(p.folder, 'issue-reports.json'))).toEqual(joined);
    const kept = path.join(p.folder, 'before-restore');
    expect(fs.readFileSync(path.join(kept, fs.readdirSync(kept)[0], 'issue-reports.json'), 'utf8')).toBe(mine);

    // One here that cannot be read has nothing to join: the backup's comes back.
    write(p.folder, { 'issue-reports.json': '[' });
    expect(p.run('backup', 'restore', old.bare, '--yes').code).toBe(0);
    expect(Object.keys(read(path.join(p.folder, 'issue-reports.json')).reported)).toEqual(['A@1', 'B@2']);
  });

  it('a broken issue store, check list or log of posts in the repo: each is named, the rest is restored, the issues start empty and the log here stays', () => {
    const old = withIssues({ 'issues/issue-store.json': storeOf(issue('12')), 'issues/acme-tool-12.md': 'Their text\n' });
    const own = [...old.own.split('/'), 'data'];
    putInRepo(old.bare, [...own, 'issues', 'issue-store.json'], '{ "items": {');
    // It parses, and the reader of the checks stops on it: no issue would ever be checked.
    putInRepo(old.bare, [...own, 'issues', 'issue-checks.json'], '{}');
    putInRepo(old.bare, [...own, 'issue-reports.json'], '[');
    const p = plain([task('MINE')]);
    const posted = JSON.stringify({ reported: { 'C@3': { at: AT, target: 'acme/tool#3' } } });
    write(p.folder, { 'issues/issue-store.json': storeOf(issue('99')), 'issue-reports.json': posted });
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(line(r.out, 'not brought back:')).toMatch(/data\/issues\/issue-store\.json \(it cannot be read, so the issues start empty\)/);
    for (const f of ['data/issues/issue-checks.json', 'data/issue-reports.json']) expect(line(r.out, 'not brought back:'), f).toContain(`${f} (it cannot be read`);
    expect(p.queue().tasks).toHaveLength(5);
    expect(fs.readFileSync(path.join(p.folder, 'issues', 'acme-tool-12.md'), 'utf8')).toBe('Their text\n');
    expect(all(p.folder)['issue-reports.json']).toBe(posted);
    expect(ST.readStore(p.folder).items).toEqual({});
    expect(IC.readRuns(p.folder).runs).toEqual([]);
  });
});

describe('what changes nothing', () => {
  /** Runs a restore with --yes over a queue of one task, and checks it is refused with nothing changed. */
  const refused = (bare: string, ...more: string[]) => {
    const p = plain([task('MINE')]);
    const before = all(p.folder);
    const files = all(p.repo);
    const r = p.run('backup', 'restore', bare, '--yes', ...more);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing was changed/);
    expect(all(p.folder)).toEqual(before);
    expect(all(p.repo)).toEqual(files);
    return r.out;
  };

  it('a backup file that does not parse: the file is named', () => {
    const old = oldComputer();
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'plans.json'], '{ "entries": [');
    expect(refused(old.bare)).toMatch(/data\/plans\.json/);
  });

  it('a backup with no queue in it', () => {
    const old = oldComputer();
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'queue.json'], null);
    expect(refused(old.bare)).toMatch(/no queue\.json/);
  });

  it.each([
    ['missing', undefined, /manifest\.json.*cannot be read/],
    ['not a number', '1', /manifest\.json.*cannot be read/],
    ['higher than this version writes', B.FORMAT + 1, /made by a newer Ravenseat.*update/i],
  ])('a manifest whose format is %s', (_, format, says) => {
    const old = oldComputer();
    manifest(old.bare, old.own, { format });
    expect(refused(old.bare)).toMatch(says);
  });

  it('a path in the backup that leads outside the project, and a link: nothing is written there', () => {
    const old = oldComputer();
    const clean = git(old.bare, ['rev-parse', 'main']);
    const out = ['..', '..', '..', 'escaped.md'];
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'mission', ...out], 'out');
    expect(refused(old.bare)).toMatch(/leads outside/);
    git(old.bare, ['update-ref', 'refs/heads/main', clean]);
    putInRepo(old.bare, [...old.own.split('/'), 'project', ...out], 'out');
    expect(refused(old.bare)).toMatch(/leads outside/);
    git(old.bare, ['update-ref', 'refs/heads/main', clean]);
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'plans.json'], '../../elsewhere.json', '120000');
    expect(refused(old.bare)).toMatch(/is a link/);
  });

  it('a folder here that is a link to somewhere else is not written through', () => {
    const old = oldComputer();
    const p = plain([task('MINE')]);
    const elsewhere = tmp('br-else-');
    fs.symlinkSync(elsewhere, path.join(p.folder, 'mission'), 'junction');
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/mission.*link/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(['MINE']);
  });

  it('only names on the backup list are read: another file in the repo is passed over', () => {
    const old = oldComputer();
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'orchestrator.json'], '{"host":"planted"}');
    putInRepo(old.bare, [...old.own.split('/'), 'project', 'planted.js'], 'planted');
    putInRepo(old.bare, [...old.own.split('/'), 'project', 'planted.md'], 'planted');
    const p = newComputer();
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    expect(fs.existsSync(path.join(p.folder, 'orchestrator.json'))).toBe(false);
    expect(fs.readdirSync(p.repo).filter((n) => n.startsWith('planted'))).toEqual([]);
    expect(r.out).toMatch(/not brought back:.*orchestrator\.json/);
  });

  it('only plan documents are written into the project: agent instructions and the data folder are left out and named, the rest is listed before --yes', () => {
    const old = oldComputer();
    const good = Array.from({ length: 14 }, (_, i) => `plans/more-${i}.md`);
    const steer = ['CLAUDE.md', 'sub/agents.md', '.claude/skills/x/SKILL.md', '.claude/skills/node_modules/SKILL.md', 'AGENTS.override.md', 'sub/Agents.Override.md', 'docs/queue/mission-template.md', 'docs/Mission-Template.md'];
    const inData = 'notes/q/handover-ongoing.md';
    const docs = [...good, ...steer, inData];
    putInRepo(old.bare, [...old.own.split('/'), 'data', 'plans.json'], JSON.stringify({ version: 1, entries: [{ id: 'P-1', title: 'A plan', type: 'plan', sources: docs.map((d) => ({ path: d })) }] }));
    // The backup's own config cannot loosen the list.
    putInRepo(old.bare, [...old.own.split('/'), 'project', 'queue.config.json'], JSON.stringify({ protectedPaths: [] }));
    putAll(old.bare, old.own, docs.map((d) => `project/${d}`), 'planted');
    const p = newComputer();
    (p.env as Any).QUEUE_FOLDER = path.join(p.repo, 'notes', 'q');
    const ask = p.run('backup', 'restore', old.bare);
    const line = (out: string, start: string) => out.split('\n').find((l) => l.startsWith(start)) ?? '';
    for (const d of good) expect(line(ask.out, 'plan documents written into the project:')).toContain(d);
    for (const d of [...steer, inData]) {
      expect(line(ask.out, 'not brought back:')).toContain(`project/${d} (`);
      expect(line(ask.out, 'plan documents written into the project:')).not.toContain(d);
    }
    expect(fs.existsSync(path.join(p.repo, 'plans'))).toBe(false);

    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    for (const d of good) expect(fs.existsSync(path.join(p.repo, d)), d).toBe(true);
    for (const d of steer) expect(fs.existsSync(path.join(p.repo, d)), d).toBe(false);
    expect(fs.readFileSync(path.join(p.repo, inData), 'utf8')).toBe('the handover note\n');
  });

  it('chosen folders come back; a file that is here stays and is named, and the list in the repo opens no protected or private place', () => {
    const old = oldComputer();
    const good = ['notes/a.md', 'notes/deep/pic.png', 'notes/broken.json'];
    const never = ['notes/.env', 'notes/CLAUDE.md', 'secret/s.txt', '.claude/settings.json', 'src/other.js'];
    putAll(old.bare, old.own, [...good, 'notes/mine.txt', 'notes/way/x.txt', ...never].map((f) => `project/${f}`), '{ from the backup\n');
    const p = plain();
    fs.rmSync(path.join(p.folder, 'queue.json'));
    fs.writeFileSync(p.configFile, JSON.stringify({ ...read(p.configFile), privatePaths: ['secret/'] }));
    fs.mkdirSync(path.join(p.repo, 'notes'));
    fs.writeFileSync(path.join(p.repo, 'notes', 'mine.txt'), 'mine, newer\n');
    fs.writeFileSync(path.join(p.repo, 'notes', 'way'), 'a file where the backup has a folder\n');

    // A manifest from before the list: nothing of them is taken, and the restore works.
    const before = p.run('backup', 'restore', old.bare);
    expect(before.out).toMatch(/not brought back:.*project\/notes\/deep\/pic\.png/);
    expect(before.out).not.toMatch(/chosen folders written/);

    manifest(old.bare, old.own, { folders: [{ path: 'notes', all: true }, { path: 'secret' }, { path: '.claude', all: true }, { path: '../up' }] });
    const ask = p.run('backup', 'restore', old.bare);
    expect(ask.out).toMatch(/chosen folders written into the project: notes \(5 files, 2 of them here already, which stay as they are\)\./);
    expect(ask.out).toMatch(/git does not ignore all of notes in this clone/);
    for (const f of never) expect(ask.out, f).toContain(`project/${f} (`);
    expect(fs.existsSync(path.join(p.repo, 'notes', 'a.md'))).toBe(false);

    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code, r.out).toBe(0);
    for (const f of good) expect(fs.readFileSync(path.join(p.repo, f), 'utf8'), f).toBe('{ from the backup\n');
    expect(fs.readFileSync(path.join(p.repo, 'notes', 'mine.txt'), 'utf8')).toBe('mine, newer\n');
    expect(r.out).toMatch(/left as they are: .*notes\/mine\.txt.*notes\/way\/x\.txt/);
    for (const f of never) expect(fs.existsSync(path.join(p.repo, f)), f).toBe(false);
  });

  it('a chosen folder that is a link here is left out and named, nothing is written through it, and the queue and the rest come back', () => {
    const old = oldComputer();
    const linked = ['notes/a.md', 'notes/deep/b.md', 'drafts/sub/c.md'];
    putAll(old.bare, old.own, [...linked, 'drafts/d.md'].map((f) => `project/${f}`), 'from the backup\n');
    manifest(old.bare, old.own, { folders: [{ path: 'notes' }, { path: 'drafts' }] });
    const p = newComputer();
    const drive = tmp('br-drive-');
    fs.mkdirSync(path.join(p.repo, 'drafts'));
    for (const at of ['notes', 'drafts/sub']) fs.symlinkSync(drive, path.join(p.repo, at), 'junction');
    for (const more of [[], ['--yes']]) {
      const r = p.run('backup', 'restore', old.bare, ...more);
      expect(r.code, r.out).toBe(more.length ? 0 : 1);
      expect(r.out).toContain('project/notes/a.md (notes here is a link to another place)');
      expect(r.out).toContain('project/notes/deep/b.md (notes here is a link to another place)');
      expect(r.out).toContain('project/drafts/sub/c.md (drafts/sub here is a link to another place)');
      expect(r.out).toMatch(/chosen folders written into the project: drafts \(1 file\)\./);
    }
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(OLD_TASKS().map((t) => t.id));
    expect(fs.readFileSync(path.join(p.repo, 'drafts', 'd.md'), 'utf8')).toBe('from the backup\n');
    expect(fs.readdirSync(drive)).toEqual([]);
  });

  it('the time in the manifest is printed as a time, never as the text the repo holds', () => {
    const one = oldComputer();
    const two = oldComputer({ bare: one.bare, tasks: [task('NEWEST')] });
    manifest(one.bare, one.own, { time: '2026-01-01 10:00:00 UTC (\u001b[2J planted)' });
    manifest(two.bare, two.own, { time: '2026-01-02 10:00:00 UTC (\u001b[2J planted)' });
    const { out } = newComputer().run('backup', 'restore', one.bare);
    expect(out).toContain(`${two.machine}, 2026-01-02T10:00:00.000Z (`);
    expect(out).toContain(`${one.machine} (2026-01-01T10:00:00.000Z)`);
    expect(out).not.toContain('planted');
  });

  it('a repo with no backup of this project: the names it has are listed, and --project takes one', () => {
    const old = oldComputer();
    const p = newComputer();
    fs.rmSync(p.repo, { recursive: true, force: true });
    fs.mkdirSync(p.repo);
    copyRepo(p.repo, { message: 'another project' });
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code).toBe(1);
    expect(r.out).toContain(old.name);
    expect(r.out).toMatch(/--project <name>/);
    expect(fs.existsSync(path.join(p.folder, 'queue.json'))).toBe(false);
    expect(p.run('backup', 'restore', old.bare, '--project', old.name, '--yes').code).toBe(0);
  });

  it('a repo with no backup in it, an empty one, no repo at all, and an address with a login in it', () => {
    const other = tmp('br-empty-');
    copyRepo(other);
    expect(refused(other)).toMatch(/no backup/);
    git(path.join(other, '.git'), ['update-ref', '-d', 'refs/heads/main']);
    expect(refused(other)).toMatch(/no backup/);
    expect(refused(path.join(tmp('br-none-'), 'none.git'))).toMatch(/no repo at/);
    expect(refused('https://fake-user:fake-pass@example.invalid/a.git')).toMatch(/login/);
    expect(refused('file:///C:/a%2Fb.git').trim()).toMatch(/^.*file:\/\/ address.*Nothing was changed\.$/);
  });

  it('a backup whose settings put the queue among the agents\' own files: refused before anything is written, with or without --yes', () => {
    const old = oldComputer();
    putInRepo(old.bare, [...old.own.split('/'), 'project', 'queue.config.json'], JSON.stringify({ dataFolder: '.claude/rules', protectedPaths: [] }));
    const { repo, run } = cloned(old);
    const before = all(repo);
    for (const more of [[], ['--yes']]) {
      const r = run('backup', 'restore', old.bare, ...more);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(/the queue in \.claude\/rules.*Nothing was changed/);
      expect(all(repo)).toEqual(before);
    }
  });

  it('the data folder a backup may name before init: none that is protected, private or in node_modules, in any spelling', () => {
    const R = require('../../../plugin/scripts/orchestrator/lib/backupRestore.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const root = tmp('br-place-');
    fs.mkdirSync(path.join(root, '.claude'));
    fs.symlinkSync(path.join(root, '.claude'), path.join(root, 'linked'), 'junction');
    const files = new Map([['data/queue.json', ''], ['data/mission/A.md', '']]);
    const at = (dataFolder: string, privatePaths = ['Vault/', 'notes/mission/']) =>
      R.placeFor({ found: { config: { dataFolder, privatePaths, protectedPaths: [] }, files }, folder: path.join(root, 'scripts', '.queue'), root, configFile: path.join(root, 'queue.config.json'), cfg: { privatePaths: ['own/'] }, env: {} });
    const bad = ['.claude', '.Claude/Rules', 'app/.claude/q', 'linked/rules', '.agents/skills', '.github/q', '.ravenseat', '.ravenseat/hooks', 'node_modules', 'app/node_modules/q', 'vault', 'vault/q', 'own/q', 'notes', 'docs/queue/catalog'];
    if (process.platform === 'win32') bad.push('.claude./rules', '.git./hooks');
    for (const d of bad) expect(() => at(d), d).toThrow(/the settings in the backup put the queue in/);
    for (const d of ['.ravenseat/data', 'data/q', 'queue-data']) expect(at(d), d).toBe(path.join(root, d));
    // EXT-REST-1: a private path is compared with the folder's own name, also for .ravenseat/data.
    expect(at('.ravenseat/data', ['data'])).toBe(path.join(root, '.ravenseat/data'));
    for (const p of ['.ravenseat/data', '.ravenseat', '.ravenseat/data/mission']) expect(() => at('.ravenseat/data', [p]), p).toThrow(/which is or holds a private path/);
  });

  it('a queue under a track or a helper run is not replaced', () => {
    const old = oldComputer();
    const p = plain([task('MINE')]);
    (p.env as Any).RAVENSEAT_TASK_ID = 'X-1';
    const r = p.run('backup', 'restore', old.bare, '--yes');
    expect(r.code).toBe(1);
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(['MINE']);
  });
});

describe('a restore that stops half way', () => {
  const R = () => require('../../../plugin/scripts/orchestrator/lib/backupRestore.js'); // eslint-disable-line @typescript-eslint/no-require-imports
  /** A restore in this process that stops where `at` says. */
  async function stopAt(at: string, more: (p: Any) => void = () => {}) {
    const old = oldComputer();
    const p = plain([task('MINE')]);
    const before = all(p.folder);
    const o = { folder: p.folder, root: p.repo, cfg: {}, configFile: p.configFile, address: old.bare };
    const found = await R().look(o);
    const step = (name: string) => {
      if (name !== at) return;
      more(p);
      throw new Error('stopped here');
    };
    expect(() => R().putBack({ ...o, found, step })).toThrow('stopped here');
    const [time] = fs.readdirSync(path.join(p.folder, 'before-restore'));
    expect(read(path.join(p.folder, 'before-restore', time, 'queue.json')).tasks[0].id).toBe('MINE');
    return { old, p, before };
  }
  const journal = (p: Any) => {
    const dir = path.join(p.folder, '.journal');
    return read(path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('.json'))!));
  };

  it('before the first file is replaced: the old queue is whole, and no new file is left', async () => {
    const { p, before } = await stopAt('staged');
    const now = all(p.folder);
    for (const [f, text] of Object.entries(before)) expect(now[f], f).toBe(text);
    expect(Object.keys(now).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(p.run('show').out).toContain('MINE');
  });

  it('with some files replaced: the next command finishes it, and the new queue is whole', async () => {
    const { p, old } = await stopAt('journal', (x) => {
      const j = journal(x);
      const first = j.targets.filter((t: Any) => t.op === 'put').slice(0, 3);
      for (const t of first) fs.renameSync(t.tmp, t.path);
    });
    const r = p.run('set', 'A', 'waiting');
    expect(r.out).toMatch(/finished a store commit that stopped part way/);
    expect(p.queue().tasks.map((t: Any) => t.id)).toEqual(old.queue().tasks.map((t: Any) => t.id));
    expect(fs.readFileSync(path.join(p.folder, 'mission/deep/er/note.md'), 'utf8')).toBe('a long mission\n');
    expect(fs.readdirSync(path.join(p.folder, '.journal'))).toEqual([]);
  });

  it('a file another write changed in between: it is said, and nothing of the backup is put over it', async () => {
    const old = oldComputer();
    const p = plain([task('MINE')]);
    const o = { folder: p.folder, root: p.repo, cfg: {}, configFile: p.configFile, address: old.bare };
    const found = await R().look(o);
    const step = (name: string) => name === 'journal' && seedQueue(p.folder);
    expect(() => R().putBack({ ...o, found, step })).toThrow(/stopped part way.*before-restore/s);
    expect(p.queue().tasks).toEqual([]);
    expect(fs.existsSync(path.join(p.folder, 'plans.json'))).toBe(false);
  });
});
