// =============================================================
// pushGuardBigLog.test.ts: the push guard's "what must stay out of git" deny (hook-push-guard.mjs trackingDeny) on a big
// history and on a history git cannot read (ARK-1 T2, architecture review A1a).
//
// Locks: (1) a first push whose `git log --name-only` prints more than 1 MB (6000 long file names, made with git mktree)
// and tracks a private path is still DENIED: the old 1 MB buffer turned the overflow into "nothing to deny"; (2) a push
// whose commits git cannot read (a missing tree object) is denied with "could not read", never let through unchecked;
// (3) a src:dst push to a new batch/ branch is checked on the commits the source adds (HF2-PUSH A1, below).
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A repo on main with one commit holding `names` (one shared blob) and secret/key.txt; no remote (a first push). */
function bigRepo(names: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-biglog-'));
  temporary.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[], input?: string) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', input, maxBuffer: 1 << 28, env: cleanEnvNoGit() }).trim();
  g(['init', '-q', '-b', 'main']);
  const blob = g(['hash-object', '-w', '--stdin'], 'x\n');
  const secretTree = g(['mktree'], `100644 blob ${blob}\tkey.txt\n`);
  const pad = 'n'.repeat(200);
  let rows = `040000 tree ${secretTree}\tsecret\n`;
  for (let i = 0; i < names; i++) rows += `100644 blob ${blob}\tf${String(i).padStart(5, '0')}-${pad}.txt\n`;
  const tree = g(['mktree'], rows);
  const commit = g(['commit-tree', tree, '-m', 'start']);
  g(['update-ref', 'refs/heads/main', commit]);
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  // Only the tracking deny is under test: the other push questions are off.
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'main',
      privatePaths: ['secret/'],
      secretScan: { enabled: false },
      push: { controlsWarning: false, minTasks: 0 },
    }),
  );
  const env = cleanEnvNoGit({ QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo });
  const push = () => {
    const r = spawnSync(process.execPath, [HOOK], {
      cwd: repo,
      env,
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command: 'git push origin main' }, cwd: repo }),
      timeout: 60_000,
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  return { repo, g, tree, push };
}

describe('push guard: the tracking deny on a big or unreadable history', () => {
  it('denies a private path in a first push whose file list is over 1 MB', () => {
    const r = bigRepo(6000);
    // The premise: the list git prints is over the old 1 MB default buffer.
    expect(r.g(['log', '--format=', '--name-only', 'refs/heads/main', '--']).length).toBeGreaterThan(1024 * 1024);
    const out = r.push();
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/privatePaths: secret\/key\.txt/);
  }, 90_000);

  // Test-speed-RV1: git C-quotes a name with a quote even with core.quotepath off; the -z list reads it as it is.
  it('denies a private path whose name git would C-quote, over two commits', () => {
    const r = bigRepo(1);
    const blob = r.g(['hash-object', '-w', '--stdin'], 'y\n');
    const inner = r.g(['mktree'], `100644 blob ${blob}\ta"b.txt\n`);
    const tree = r.g(['mktree'], `040000 tree ${inner}\tsecret\n`);
    const head = r.g(['rev-parse', 'main']);
    // The premise: the second commit adds only the quoted name, and git prints it C-quoted.
    r.g(['update-ref', 'refs/heads/main', r.g(['commit-tree', tree, '-p', head, '-m', 'quoted'])]);
    // The first commit is on the remote already, so the push carries the second one only.
    r.g(['update-ref', 'refs/remotes/origin/main', head]);
    expect(r.g(['-c', 'core.quotepath=off', 'log', '-1', '--format=', '--name-only', '--diff-filter=A'])).toBe('"secret/a\\"b.txt"');
    const out = r.push();
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toContain('privatePaths: secret/a"b.txt)');
  }, 90_000);

  it('denies, with "could not read", when git cannot read the commits', () => {
    const r = bigRepo(2);
    // Take the root tree object away: rev-parse still works, git log --name-only fails.
    const obj = path.join(r.repo, '.git', 'objects', r.tree.slice(0, 2), r.tree.slice(2));
    fs.chmodSync(obj, 0o644);
    fs.rmSync(obj);
    const out = r.push();
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/could not read/);
  }, 90_000);
});

// HF2-PUSH A1 (confirmed live 16.12), folded in from pushGuardBatchSource.test.ts (E2E-RATCHET-1): `git push origin
// <sha>:refs/heads/batch/<day>-<n>` (and the proofStep form `main:refs/heads/batch/...`) is checked on the commits the
// source has and the remote lacks, so it is no longer denied with "could not read" and, with push.ciProof on, gets no
// push-branch question; a private path in those commits still denies; a source git cannot read still denies; a push to
// another remote keeps the whole-history check; the secret check reads the source too.
const AWS = ['AK', 'IA', 'QX7TFAKE', 'KEY4PUSH'].join('');

/**
 * A repo with origin/main at c1 (holding secret/old.txt, already on the remote), main at c2 (one new clean file) and a
 * loose commit c3 on c2 that adds secret/new.txt. Built with git plumbing; no remote is ever contacted.
 */
function batchSource(pushConfig: Record<string, unknown>, secretScan: Record<string, unknown> = { enabled: false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-batchsrc-'));
  temporary.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[], input?: string) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', input, env: cleanEnvNoGit() }).trim();
  g(['init', '-q', '-b', 'main']);
  const blob = (text: string) => g(['hash-object', '-w', '--stdin'], text);
  const x = blob('x\n');
  const secretOld = g(['mktree'], `100644 blob ${x}\told.txt\n`);
  const c1 = g(['commit-tree', g(['mktree'], `100644 blob ${x}\ta.txt\n040000 tree ${secretOld}\tsecret\n`), '-m', 'one']);
  const t2 = g(['mktree'], `100644 blob ${x}\ta.txt\n100644 blob ${blob(`key = "${AWS}"\n`)}\tb.txt\n040000 tree ${secretOld}\tsecret\n`);
  const c2 = g(['commit-tree', t2, '-p', c1, '-m', 'two']);
  const secretNew = g(['mktree'], `100644 blob ${x}\tnew.txt\n100644 blob ${x}\told.txt\n`);
  const c3 = g(['commit-tree', g(['mktree'], `100644 blob ${x}\ta.txt\n040000 tree ${secretNew}\tsecret\n`), '-p', c2, '-m', 'three']);
  g(['update-ref', 'refs/heads/main', c2]);
  g(['update-ref', 'refs/remotes/origin/main', c1]);
  g(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'main', privatePaths: ['secret/'], secretScan, push: { controlsWarning: false, minTasks: 0, ...pushConfig } }),
  );
  const hookEnv = cleanEnvNoGit({ QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_SECRET_SCANNER: 'builtin' });
  const run = (command: string) => {
    const r = spawnSync(process.execPath, [HOOK], {
      cwd: repo,
      env: hookEnv,
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command }, cwd: repo }),
      timeout: 60_000,
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput ?? null : null;
  };
  return { c2, c3, run };
}

// PUSH-WORD-ONLY-1 (owner 17.12): in push mode owner (the default) a batch/ push needs the owner's chat "push"; mode
// threshold is the owner's standing word, so the source-reading cases below run in it. The owner-mode deny is checked too.
const PROOF = { ciProof: true, ciProofWorkflows: ['CI'], mode: 'threshold' };

describe('push guard: a push from a source to a new batch/ branch (HF2-PUSH A1)', () => {
  it('in push mode owner a batch/ push without the owner\'s word is denied, the CI proof on or not', () => {
    const r = batchSource({ ciProof: true, ciProofWorkflows: ['CI'], mode: 'owner' });
    const out = r.run(`git push origin ${r.c2}:refs/heads/batch/2026-12-16-1`);
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/only the owner's "push" starts one/);
  }, 90_000);

  it('passes a sha source and the proofStep form with the CI proof on; a private path in the new commits still denies', () => {
    const r = batchSource(PROOF);
    // c2 adds only b.txt; secret/old.txt is already on origin/main, so nothing private leaves.
    expect(r.run(`git push origin ${r.c2}:refs/heads/batch/2026-12-16-1`)?.permissionDecision ?? null).toBeNull();
    expect(r.run('git push origin main:refs/heads/batch/2026-12-16-1')?.permissionDecision ?? null).toBeNull();
    const deny = r.run(`git push origin ${r.c3}:refs/heads/batch/2026-12-16-2`);
    expect(deny?.permissionDecision).toBe('deny');
    expect(deny?.permissionDecisionReason).toMatch(/secret\/new\.txt/);
    expect(deny?.permissionDecisionReason).not.toMatch(/secret\/old\.txt/);
  }, 90_000);

  it('a source git cannot read is denied; another remote keeps the whole-history check', () => {
    const r = batchSource(PROOF);
    const missing = r.run(`git push origin ${'0123456789abcdef'.repeat(3).slice(0, 40)}:refs/heads/batch/2026-12-16-1`);
    expect(missing?.permissionDecision).toBe('deny');
    expect(missing?.permissionDecisionReason).toMatch(/could not read/);
    const other = r.run(`git push other ${r.c2}:refs/heads/batch/2026-12-16-1`);
    expect(other?.permissionDecision).toBe('deny');
    expect(other?.permissionDecisionReason).toMatch(/secret\/old\.txt/);
  }, 90_000);

  it('without the CI proof the batch push asks (push-branch); the secret check reads the source', () => {
    const r = batchSource({}, { enabled: true });
    const out = r.run(`git push origin ${r.c2}:refs/heads/batch/2026-12-16-1`);
    expect(out?.permissionDecision).toBe('ask');
    expect(out?.permissionDecisionReason).toMatch(/not the base branch/);
    // c2 adds b.txt with a key: the secret question names it (never the value).
    expect(out?.permissionDecisionReason).toMatch(/b\.txt:1 \(aws-access-key\)/);
    expect(out?.permissionDecisionReason).not.toContain(AWS);
  }, 90_000);
});

// TAG-YES-1 through the real hook and real git (the rules are in lib/__tests__/pushYes.test.ts): the owner's yes lets one
// tag push through once, not a tag made or moved after the question, and a yes about main holds once main has moved.
it('push guard: a yes to the tag question passes once; a yes about main passes while main stands, and holds after a commit', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-yes-'));
  temporary.push(root);
  const repo = path.join(root, 'repo');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  copyRepo(repo);
  const g = (args: string[], env: Record<string, string> = {}) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env: { ...cleanEnvNoGit(), ...env } });
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  g(['tag', 'v0.35.0']);
  // The reflog row's time is the committer's: main moved last an hour ago, before the question.
  g(['commit', '-q', '--allow-empty', '-m', 'next'], { GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 3600} +0000` });
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', secretScan: { enabled: false }, gates: { full: [] }, push: { controlsWarning: false, minTasks: 0, fullGateAsk: false, verdictAsk: false } }));
  const transcript = path.join(root, 'session.jsonl');
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  let n = 0;
  const says = (text: string, min: number) => ({ type: 'assistant', uuid: `a${++n}`, timestamp: at(min), message: { id: `m${n}`, role: 'assistant', content: [{ type: 'text', text }] } });
  // The session answers the owner before it pushes (ownerFirst); the yes still counts.
  const chat = (question: string) => {
    const yes = { type: 'user', origin: { kind: 'human' }, uuid: `u${++n}`, timestamp: at(5), message: { role: 'user', content: 'Yes' } };
    fs.appendFileSync(transcript, [says(question, 10), yes, says('I push it now.', 4)].map((r) => `${JSON.stringify(r)}\n`).join(''));
  };
  const env = cleanEnvNoGit({ QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, CQ_TEST_DIALOG: 'off' });
  const push = (command: string) => {
    const r = spawnSync(process.execPath, [HOOK], { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo, session_id: 's', transcript_path: transcript }) });
    const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {};
    return { decision: out.permissionDecision, text: `${out.permissionDecisionReason ?? ''}${out.additionalContext ?? ''}${r.stderr}` };
  };

  chat('Create the tag v0.35.0, push the tag, publish a release?');
  // The tag was made after that question, so it holds until a question names its commit; then a tag that moves holds too.
  expect(push('git push origin v0.35.0')).toEqual({ decision: 'deny', text: expect.stringContaining('ask again with the commit named') });
  const sha = g(['rev-parse', '--short=7', 'v0.35.0']).trim();
  chat(`Did you mean push of tag v0.35.0 at ${sha}?`);
  const first = g(['rev-parse', 'v0.35.0']).trim();
  const second = g(['rev-parse', 'main']).trim();
  g(['update-ref', 'refs/remotes/origin/main', second]);
  g(['tag', '-f', 'v0.35.0', second]);
  expect(push('git push origin v0.35.0').decision).toBe('deny');
  g(['tag', '-f', 'v0.35.0', first]);
  g(['update-ref', 'refs/remotes/origin/main', first]);
  expect(push('git push origin v0.35.0')).toEqual({ decision: undefined, text: expect.stringContaining('I pushed tag v0.35.0') });
  expect(push('git push origin v0.35.0')).toEqual({ decision: 'deny', text: expect.stringContaining('already let one push through') });
  // Written an hour ago (the file's own time): a question with no commit is enough.
  const hourAgo = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(repo, '.git', 'refs', 'tags', 'v0.35.0'), hourAgo, hourAgo);
  chat('Shall I push the tag v0.35.0?');
  expect(push('git push origin v0.35.0')).toEqual({ decision: undefined, text: expect.stringContaining('I pushed tag v0.35.0') });
  // The row says an hour ago (GIT_COMMITTER_DATE), but its file was written now: that holds until the file is as old.
  chat('Did you mean push of main?');
  expect(push('git push origin main')).toEqual({ decision: 'deny', text: expect.stringContaining('ask again with the commit named') });
  fs.utimesSync(path.join(repo, '.git', 'logs', 'refs', 'heads', 'main'), hourAgo, hourAgo);
  expect(push('git push origin main')).toEqual({ decision: undefined, text: expect.stringContaining('I pushed main') });
  chat('Did you mean push of main?');
  g(['commit', '-q', '--allow-empty', '-m', 'later']);
  expect(push('git push origin main')).toEqual({ decision: 'deny', text: expect.stringContaining('ask again with the commit named') });
}, 90_000);
