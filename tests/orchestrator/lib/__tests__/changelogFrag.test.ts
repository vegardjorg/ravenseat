/* e2e-ok: runs merge-track.mjs and queue.mjs add in temporary repos (the fold and the add call site of CHANGELOG-FRAG-1) */
// =============================================================
// changelogFrag.test.ts: CHANGELOG-FRAG-1 (owner 13.12). Tracks write changelog.d/<id>.md; the merge folds it into
// CHANGELOG.md under `## Unreleased` in the merge commit and removes the fragment, so no task owns CHANGELOG.md.
// Locks: (A1) merge-track.mjs folds a track's fragment and the fragment is gone; (A2) `ravenseat add` with CHANGELOG.md
// in owned_files warns and drops it, and the one-time migration drops it from waiting tasks and tells running ones by
// bonus; (A3) two tracks with fragments merged one after another give no conflict; (A4) the mission template says so.
// Temporary repos and queues only. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const CF = require('../../../../plugin/scripts/orchestrator/lib/changelogFrag.js');
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const TEMPLATE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'mission-template.md');
// merge-track.mjs refuses a test identity, so the merges here run as a plain one (as mergeOnce.test.ts does).
const IDENT = { GIT_AUTHOR_NAME: 'Frag Merge', GIT_AUTHOR_EMAIL: 'frag-merge@test.local', GIT_COMMITTER_NAME: 'Frag Merge', GIT_COMMITTER_EMAIL: 'frag-merge@test.local' };

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
  return { ...env, ...IDENT, ...extra };
}

const LOG = ['# Changelog', '', 'Intro.', '', '## Unreleased', '', '### Changed', '- An older change.', '', '## 1.0.0 (2026-01-01)', '', '### Added', '- The start.', ''].join('\n');

/** A temporary repo on develop with CHANGELOG.md, and track branches from it, each with its own file and fragment. */
function repoWithTracks(tracks: Record<string, string>) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-frag-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_ROOT: folder, QUEUE_GIT: repo });
  const g = (args: string[]) => execFileSync('git', ['-C', repo, '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', identity: { allow: ['frag-merge@test.local'] } }));
  // seedQueue writes the queue file the way the CLI does (SEED-QUEUE-2).
  seedQueue(folder, { projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 1 } });
  g(['init', '-q', '-b', 'develop']);
  // The repo's own setting, so merge-track.mjs's git calls see the same line endings as these.
  g(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), LOG);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'CHANGELOG.md', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  for (const [id, line] of Object.entries(tracks)) {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'changelog.d'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'lib', `${id}.ts`), `export const x = '${id}';\n`);
    fs.writeFileSync(path.join(repo, 'changelog.d', `${id}.md`), `${line}\n`);
    g(['add', '--', `lib/${id}.ts`, `changelog.d/${id}.md`]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
  }
  const mergeTrack = (id: string) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'merge-track.mjs'), `queue/${id}`], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { folder, repo, g, mergeTrack };
}

describe('CHANGELOG-FRAG-1: fragments, folded at merge', { timeout: 240_000 }, () => {
  it('A1: a track with changelog.d/X.md merges; CHANGELOG.md gains the line under the open release; the fragment is gone', () => {
    const p = repoWithTracks({ X: 'Fixed: The thing X fixed.' });
    const r = p.mergeTrack('X');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('CHANGELOG FOLDED: 1 line(s) from changelog.d/X.md');
    const log = p.g(['show', 'HEAD:CHANGELOG.md']);
    const unreleased = log.slice(log.indexOf('## Unreleased'), log.indexOf('## 1.0.0'));
    expect(unreleased).toContain('### Fixed\n- The thing X fixed.');
    expect(unreleased).toContain('- An older change.');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('');
    // Still the merge commit itself, with the track's tip as its second parent.
    expect(p.g(['rev-parse', 'HEAD^2'])).toBe(p.g(['rev-parse', 'queue/X']));
    expect(p.g(['status', '--porcelain'])).toBe('');
  });

  it('A3: two tracks with fragments merged one after another give no conflict; both lines land', () => {
    const p = repoWithTracks({ A: 'Changed: Change A.', B: 'Changed: Change B.' });
    const a = p.mergeTrack('A');
    expect(a.code, a.out).toBe(0);
    const b = p.mergeTrack('B');
    expect(b.code, b.out).toBe(0);
    expect(b.out).not.toMatch(/MUST BE RESOLVED BY HAND|CONFLICT/);
    const log = p.g(['show', 'HEAD:CHANGELOG.md']);
    expect(log).toContain('### Changed\n- An older change.\n- Change A.\n- Change B.');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('');
  });

  it('CHANGELOG-FRAG-2: the fold strips the task id; a fragment that looks internal is flagged and stays for the release step', () => {
    const p = repoWithTracks({ U: 'Fixed: Merge shows the cost of each task (U-1).', I: 'Changed: Refactored the test suite.' });
    const u = p.mergeTrack('U');
    expect(u.code, u.out).toBe(0);
    expect(u.out).toContain('CHANGELOG FOLDED: 1 line(s) from changelog.d/U.md');
    const i = p.mergeTrack('I');
    expect(i.code, i.out).toBe(0);
    expect(i.out).toContain('CHANGELOG FLAGGED: changelog.d/I.md looks internal');
    const log = p.g(['show', 'HEAD:CHANGELOG.md']);
    expect(log).toContain('### Fixed\n- Merge shows the cost of each task.');
    expect(log).not.toContain('U-1');
    expect(log).not.toContain('Refactored');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('changelog.d/I.md');
    expect(p.g(['status', '--porcelain'])).toBe('');
  });

  it('a fragment in another form is not folded and stays', () => {
    const p = repoWithTracks({ Y: 'just some text' });
    const r = p.mergeTrack('Y');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('CHANGELOG NOT FOLDED');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('changelog.d/Y.md');
  });

  it('L3: only the task\'s own fragment is folded; another task\'s fragment on the branch is left alone', () => {
    const p = repoWithTracks({ X: 'Fixed: The thing X fixed.' });
    p.g(['switch', '-q', 'queue/X']);
    fs.writeFileSync(path.join(p.repo, 'changelog.d', 'Z.md'), 'Added: Not X\'s line.\n');
    p.g(['add', '--', 'changelog.d/Z.md']);
    p.g(['commit', '-q', '-m', 'feat: X writes Z\'s fragment']);
    p.g(['switch', '-q', 'develop']);
    const r = p.mergeTrack('X');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('CHANGELOG FOLDED: 1 line(s) from changelog.d/X.md');
    const log = p.g(['show', 'HEAD:CHANGELOG.md']);
    expect(log).toContain('- The thing X fixed.');
    expect(log).not.toContain("Not X's line.");
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('changelog.d/Z.md');
  });

  it('L2: a fragment committed as a symlink (mode 120000) is refused, never read', () => {
    const p = repoWithTracks({});
    p.g(['switch', '-q', '-c', 'queue/S', 'develop']);
    fs.mkdirSync(path.join(p.repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'lib', 'S.ts'), "export const x = 'S';\n");
    p.g(['add', '--', 'lib/S.ts']);
    // The link's target text is itself a valid fragment line, so only the mode check keeps it out.
    const blobFile = path.join(p.folder, 'link-target.txt');
    fs.writeFileSync(blobFile, 'Fixed: Read through a link.');
    const blob = p.g(['hash-object', '-w', '--', blobFile]);
    p.g(['update-index', '--add', '--cacheinfo', `120000,${blob},changelog.d/S.md`]);
    p.g(['commit', '-q', '-m', 'feat: S']);
    p.g(['switch', '-q', 'develop']);
    const r = p.mergeTrack('S');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/CHANGELOG NOT FOLDED: changelog\.d\/S\.md: mode 120000 \(a symlink\)/);
    expect(p.g(['show', 'HEAD:CHANGELOG.md'])).not.toContain('Read through a link.');
  });

  it('P1-4: a repeat merge of the same task never folds its fragment twice (the base already folded and removed it)', () => {
    const p = repoWithTracks({ X: 'Fixed: The thing X fixed.' });
    expect(p.mergeTrack('X').code).toBe(0);
    // A release between the two merges: the folded line is no longer under ## Unreleased.
    const released = p.g(['show', 'HEAD:CHANGELOG.md']).replace('## Unreleased', '## 1.1.0 (2026-02-01)');
    fs.writeFileSync(path.join(p.repo, 'CHANGELOG.md'), `${released}\n`);
    p.g(['add', '--', 'CHANGELOG.md']);
    p.g(['commit', '-q', '-m', 'release 1.1.0']);
    // A fix round on the track that never synced the base: its tip still holds changelog.d/X.md.
    p.g(['switch', '-q', 'queue/X']);
    fs.writeFileSync(path.join(p.repo, 'lib', 'X.ts'), "export const x = 'X2';\n");
    p.g(['add', '--', 'lib/X.ts']);
    p.g(['commit', '-q', '-m', 'fix: X again']);
    p.g(['switch', '-q', 'develop']);
    const r = p.mergeTrack('X');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/CHANGELOG (NOT )?FOLDED/);
    const log = p.g(['show', 'HEAD:CHANGELOG.md']);
    expect(log.split('- The thing X fixed.').length - 1).toBe(1);
    expect(p.g(['status', '--porcelain'])).toBe('');
  });

  it('P1-4: a failed git step after a clean merge (CHANGELOG.md not on HEAD) puts everything back; the fragment stays', () => {
    const p = repoWithTracks({ X: 'Fixed: The thing X fixed.' });
    // The base drops CHANGELOG.md and ignores it, so the fold's `git add CHANGELOG.md` fails.
    p.g(['rm', '-q', '--', 'CHANGELOG.md']);
    fs.writeFileSync(path.join(p.repo, '.gitignore'), 'CHANGELOG.md\n');
    p.g(['add', '--', '.gitignore']);
    p.g(['commit', '-q', '-m', 'base: no changelog']);
    const r = p.mergeTrack('X');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('CHANGELOG NOT FOLDED: git add failed');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('changelog.d/X.md');
    expect(p.g(['status', '--porcelain', '--ignored'])).toBe('');
    expect(fs.existsSync(path.join(p.repo, 'CHANGELOG.md'))).toBe(false);
    expect(p.g(['rev-parse', 'HEAD^2'])).toBe(p.g(['rev-parse', 'queue/X']));
  });

  it('P1-4: a failed git step while the merge is still open (amend false) puts everything back; the fragment lands', () => {
    const p = repoWithTracks({});
    // Both sides add a line at the end of README.md: a conflict merge-track resolves itself, so the merge is still open.
    p.g(['switch', '-q', '-c', 'queue/X', 'develop']);
    fs.mkdirSync(path.join(p.repo, 'changelog.d'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'changelog.d', 'X.md'), 'Fixed: The thing X fixed.\n');
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'start\ntrack\n');
    p.g(['add', '--', 'changelog.d/X.md', 'README.md']);
    p.g(['commit', '-q', '-m', 'feat: X']);
    p.g(['switch', '-q', 'develop']);
    p.g(['rm', '-q', '--', 'CHANGELOG.md']);
    fs.writeFileSync(path.join(p.repo, '.gitignore'), 'CHANGELOG.md\n');
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'start\nbase\n');
    p.g(['add', '--', '.gitignore', 'README.md']);
    p.g(['commit', '-q', '-m', 'base: no changelog']);
    const r = p.mergeTrack('X');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Resolved automatically: README.md');
    expect(r.out).toContain('CHANGELOG NOT FOLDED: git add failed');
    expect(p.g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'changelog.d'])).toBe('changelog.d/X.md');
    expect(p.g(['status', '--porcelain', '--ignored'])).toBe('');
    expect(p.g(['rev-parse', 'HEAD^2'])).toBe(p.g(['rev-parse', 'queue/X']));
  });

  it('P2: add says nothing about the migration when validation refuses the add (nothing was changed)', () => {
    const p = repoWithTracks({});
    seedQueue(p.folder, {
      tasks: [{ id: 'W', title: 'Task W', domain: 'dom', class: 'K', status: 'waiting', mission: 'The mission for W, long enough.', value: 5, depends_on: [], waiting_on: [], owned_files: ['CHANGELOG.md'] }],
      projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 1 },
    });
    const file = path.join(p.folder, 'bad.json');
    const n = { id: 'N', title: 'Task N', domain: 'dom', class: 'K', mission: 'The mission for N, long enough.', value: 5, content_min: 120, owned_files: ['README.md', 'CHANGELOG.md'] };
    fs.writeFileSync(file, JSON.stringify([n, n]));
    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo, QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl') });
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'add', '--file', file], { cwd: p.repo, env, encoding: 'utf8', timeout: 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(r.status, out).not.toBe(0);
    expect(out).toContain('Nothing added');
    expect(out).not.toContain('CHANGELOG-FRAG-1: CHANGELOG.md dropped');
    expect(out).not.toContain('WARNING: N: CHANGELOG.md dropped');
    expect(fs.existsSync(path.join(p.folder, 'changelog-frag-migrated'))).toBe(false);
    const q = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    expect(q.tasks.find((x: { id: string }) => x.id === 'W').owned_files).toEqual(['CHANGELOG.md']);
  });

  it('fold: a missing group or section is added; an entry is never added twice; a $ stays as it is', () => {
    const plain = CF.fold('# Changelog\n\n## 1.0.0\n- x\n', [{ kind: 'Added', text: 'New $& thing.' }]);
    expect(plain).toBe('# Changelog\n\n## Unreleased\n\n### Added\n- New $& thing.\n\n## 1.0.0\n- x\n');
    const twice = CF.fold(LOG, [{ kind: 'Changed', text: 'An older change.' }]);
    expect(twice).toBe(LOG);
    expect(CF.fold(LOG.replace(/\n/g, '\r\n'), [{ kind: 'Hardened', text: 'H.' }])).toContain('\r\n### Hardened\r\n- H.\r\n');
    expect(CF.isFragment('changelog.d/X-1.md')).toBe(true);
    expect(CF.isFragment('changelog.d/README.md')).toBe(false);
    expect(CF.isFragment('changelog.d/sub/X.md')).toBe(false);
  });

  it('A2: dropOwned and the one-time migration (waiting tasks dropped, running ones told by bonus)', () => {
    const t = { id: 'T', owned_files: ['lib/a.ts', './CHANGELOG.md'] };
    expect(CF.dropOwned(t)).toBe(true);
    expect(t.owned_files).toEqual(['lib/a.ts']);
    const q = {
      tasks: [
        { id: 'W', status: 'waiting', owned_files: ['CHANGELOG.md', 'lib/w.ts'] },
        { id: 'R', status: 'running', owned_files: ['CHANGELOG.md'] },
        { id: 'V', status: 'review', owned_files: ['CHANGELOG.md'] },
      ],
    };
    const bonus: string[] = [];
    const m = CF.migrateQueue(q, (task: { id: string }, text: string) => bonus.push(`${task.id}: ${text}`));
    expect(m).toEqual({ dropped: ['W'], told: ['R'] });
    expect(q.tasks[0].owned_files).toEqual(['lib/w.ts']);
    expect(q.tasks[1].owned_files).toEqual(['CHANGELOG.md']);
    expect(bonus[0]).toMatch(/^R: CHANGELOG-FRAG-1: write your changelog entry as changelog\.d\/R\.md/);
  });

  it('A2: ravenseat add with CHANGELOG.md in owned_files warns and drops it', () => {
    const p = repoWithTracks({});
    const file = path.join(p.folder, 'new.json');
    fs.writeFileSync(
      file,
      JSON.stringify([{ id: 'N', title: 'Task N', domain: 'dom', class: 'K', mission: 'The mission for N, long enough.', value: 5, content_min: 120, owned_files: ['README.md', 'CHANGELOG.md'] }]),
    );
    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo, QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl') });
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'add', '--file', file], { cwd: p.repo, env, encoding: 'utf8', timeout: 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    expect(r.status, out).toBe(0);
    expect(out).toMatch(/^WARNING: N: .*CHANGELOG\.md dropped from owned_files/m);
    const q = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    expect(q.tasks.find((x: { id: string }) => x.id === 'N').owned_files).toEqual(['README.md']);
    expect(fs.existsSync(path.join(p.folder, 'changelog-frag-migrated'))).toBe(true);
  });

  it('a project with its own changelog and no changelog.d: the mission names that file, the one git changed last of several', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-own-log-')));
    temporary.push(root);
    copyRepo(root, { files: { 'CHANGELOG.md': '# Old\n', 'queue.config.json': '{"baseBranch":"main"}\n' } });
    const env = cleanEnv({ QUEUE_FOLDER: path.join(root, 'data'), QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_ROOT: root, QUEUE_GIT: root });
    const g = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, stdio: 'pipe' });
    const mission = () => {
      const out = path.join(root, 'common.md');
      const r = spawnSync(process.execPath, [path.join(ORCH, 'make-queue-common.mjs'), '--out', out], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      return fs.readFileSync(out, 'utf8');
    };
    expect(mission()).toMatch(/- Changelog: .*`CHANGELOG\.md`/);
    fs.writeFileSync(path.join(root, 'CHANGES.rst'), 'Version 2\n');
    g('add', '--', 'CHANGES.rst');
    g('commit', '-q', '-m', 'the new log');
    const own = mission();
    expect(own).toMatch(/- Changelog: .*`CHANGES\.rst`/);
    expect(own).not.toMatch(/changelog\.d|`CHANGELOG\.md`/);
    // CHANGELOG.md that merge folded fragments into: the folder is gone after the last one, and the way of working stays.
    fs.rmSync(path.join(root, 'CHANGES.rst'));
    fs.mkdirSync(path.join(root, 'changelog.d'));
    fs.writeFileSync(path.join(root, 'changelog.d', 'X.md'), 'Fixed: x\n');
    g('add', '-A', '--', 'CHANGES.rst', 'changelog.d');
    g('commit', '-q', '-m', 'a fragment');
    g('rm', '-q', '--', 'changelog.d/X.md');
    g('commit', '-q', '-m', 'folded');
    expect(fs.existsSync(path.join(root, 'changelog.d'))).toBe(false);
    expect(mission()).toContain('write your entry as `changelog.d/<ID>.md`');
  });

  it('A4: the mission template tells tracks to write a fragment, not CHANGELOG.md', () => {
    const t = fs.readFileSync(TEMPLATE, 'utf8');
    expect(t).toMatch(/write your entry as `changelog\.d\/<ID>\.md`/);
    expect(t).toMatch(/never edit\s+CHANGELOG\.md/);
    // CHANGELOG-FRAG-2: only a user-visible change gets one; no task id; internal work writes none.
    expect(t).toMatch(/only for a user-visible change/);
    expect(t).toMatch(/no task id/);
    expect(t).toMatch(/internal work[^\n]*writes none/);
  });
});
