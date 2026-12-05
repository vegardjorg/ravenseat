// =============================================================
// redteam/ghCli.test.ts: the GitHub CLI in a queue agent's hands (GH-0, roadmap 1e).
//
// Why: the network guard stopped curl and wget, but not `gh`. A misled track could run `gh gist create`, `gh api -X POST`,
// `gh issue create` or `gh auth token` with the owner's login: data out of the machine, or actions as the owner. Now `gh`
// is denied for every guarded agent except a short read-only allowlist (CI status, pull requests, issues). The
// orchestrator (the main session) gets a permission dialog before its own GitHub writes (gh1, approvals.ask). Only
// strings are assessed here (assess() and the hook run nothing, gh never runs).
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PG = require('../../lib/pushGuard.js');

const track = { baseBranch: 'main', agentType: 'track', branch: 'queue/A', knownPackage: () => false };
const assessed = (k: string, context: Record<string, unknown> = track) => PG.assess(k, context);
const decision = (k: string, context: Record<string, unknown> = track) => assessed(k, context)?.decision ?? null;

describe('a track with the GitHub CLI', () => {
  it('cannot send data out or act as the owner: gh gist create and gh api -X POST are denied with the gh-cli rule', () => {
    for (const k of ['gh gist create notes.txt --public', 'gh api -X POST repos/o/r/issues -f title=x']) {
      const a = assessed(k);
      expect(a?.decision, k).toBe('deny');
      expect(a?.rule, k).toBe('gh-cli');
      expect(a?.reason, k).toMatch(/GitHub CLI/);
    }
  });

  it('can still read CI: gh run view 123 is allowed', () => {
    expect(decision('gh run view 123')).toBeNull();
  });

  it('the same commands hidden in a chain, a nested shell or behind a full path are denied too', () => {
    for (const k of [
      'git status && gh gist create x.txt',
      'echo hi; gh api -X POST /gists',
      'bash -c "gh gist create x.txt"',
      '"C:/Program Files/GitHub CLI/gh.exe" api user',
      '& "C:/Program Files/GitHub CLI/gh.exe" gist create x.txt',
      // Backslash-escaped spaces (the gap the first RT-37 run named, closed 2026-11-21).
      'C:/Program\\ Files/GitHub\\ CLI/gh.exe gist create x.txt',
      'env GH_PAGER= gh auth token',
    ])
      expect(decision(k), k).toBe('deny');
  });

  it('the orchestrator (no agent_type) is not affected', () => {
    expect(decision('gh gist create x.txt', { baseBranch: 'main' })).toBeNull();
    expect(decision('gh api -X POST /gists', { baseBranch: 'main' })).toBeNull();
  });
});

// gh1 item 3 (GitHub #4 follow-up): an issue was likely opened from a user's account by their own main session, which
// read a doctor hint as a task. The main session's GitHub writes now get Claude Code's own permission dialog
// (approvals.ask); reads stay free. Built at run time; gh never runs here.
describe('the main session and a GitHub write (gh-write, approvals.ask)', () => {
  const MAIN = { baseBranch: 'main', agentType: null, mainSession: true, approvals: { ask: true } };
  const gh = (...w: string[]) => ['gh', ...w].join(' ');
  const WRITES = [
    ...['create', 'comment', 'edit', 'close', 'reopen'].flatMap((s) => [gh('issue', s, '5'), gh('pr', s, '5')]),
    gh('pr', 'merge', '5', '--squash'),
    gh('gist', 'create', 'x.txt'),
    gh('gist', 'edit', 'abc'),
    ...['create', 'edit', 'upload', 'delete'].map((s) => gh('release', s, 'v1')),
    ...['create', 'delete', 'edit'].map((s) => gh('repo', s, 'o/r')),
    gh('workflow', 'run', 'ci.yml'),
    gh('api', '-X', 'POST', 'repos/o/r/issues'),
    gh('api', '-XPATCH', 'repos/o/r/issues/1'),
    gh('api', '--method=DELETE', 'repos/o/r/issues/1'),
    gh('api', '--method', 'put', 'x'),
    gh('api', 'repos/o/r/issues', '-f', 'title=x'),
    gh('api', 'repos/o/r/issues', '-F', 'body=@a.md'),
    gh('api', 'repos/o/r/issues', '--raw-field', 'title=x'),
    gh('api', 'graphql', '--input', 'q.json'),
    gh('auth', 'token'),
  ];
  it('every write asks, with a reason that names the command and the owner', () => {
    for (const k of WRITES) {
      const a = assessed(k, MAIN);
      expect(`${a?.decision} ${a?.rule}`, k).toBe('ask gh-write');
      expect(a?.approval, k).toBe(true);
      expect(a?.reason, k).toContain(`\`${k.split(' ').slice(0, 3).join(' ')}`);
      expect(a?.reason, k).toMatch(/only if the owner asked for this post/);
    }
  });
  it('hidden in a chain, a nested shell, behind a full path or a comment line, it still asks', () => {
    const SQ = String.fromCharCode(39);
    for (const k of [
      `git status && ${gh('issue', 'create', '-t', 'x')}`,
      `bash -c "${gh('pr', 'comment', '3', '-b', 'x')}"`,
      `"C:/Program Files/GitHub CLI/gh.exe" ${['issue', 'create'].join(' ')}`,
      `# it${SQ}s${String.fromCharCode(10)}${gh('issue', 'create')} # ${SQ}`,
    ])
      expect(decision(k, MAIN), k).toBe('ask');
  });
  it('reads stay free: issue and pr views, gh api GET, run watch, auth status', () => {
    for (const k of [
      gh('issue', 'list'),
      gh('issue', 'view', '4'),
      gh('pr', 'view', '3', '--comments'),
      gh('pr', 'checks', '3'),
      gh('run', 'list', '--commit', 'abc'),
      gh('api', 'repos/o/r/issues'),
      gh('api', '-X', 'GET', 'search/issues', '-f', 'q=x'),
      gh('api', '--method', 'get', 'user'),
      gh('auth', 'status'),
      gh('release', 'view', 'v1'),
      'git log --grep "gh issue create"',
    ])
      expect(decision(k, MAIN), k).toBeNull();
  });
  it('Ravenseat\'s own --post asks once, as outbound-github, not twice', () => {
    const R = 'raven' + 'seat';
    const a = assessed(`${R} issues report --post`, MAIN);
    expect(a?.rule).toBe('outbound-github');
    expect(a?.reason).not.toMatch(/only if the owner asked for this post/);
  });
  it('follows approvals.ask: off (or no approvals context) lets the main session write, as before', () => {
    expect(decision(gh('issue', 'create'), { ...MAIN, approvals: null })).toBeNull();
    expect(decision(gh('issue', 'create'), { baseBranch: 'main' })).toBeNull();
  });
  it('is an approval: denied in dontAsk and bypassPermissions, where no one sees the dialog', () => {
    const forMode = require('../../lib/approvalAsk.js').forMode;
    const a = assessed(gh('issue', 'create'), MAIN);
    expect(forMode(a, 'bypassPermissions').decision).toBe('deny');
    expect(forMode(a, 'default').decision).toBe('ask');
  });
  it('guarded agents keep the deny (gh-cli)', () => {
    expect(`${assessed(gh('issue', 'create'))?.decision} ${assessed(gh('issue', 'create'))?.rule}`).toBe('deny gh-cli');
  });
  it('the hook: a main session gh write asks (denied in bypassPermissions), a read and approvals.ask off pass', () => {
    const hook = path.resolve(__dirname, '..', '..', 'hook-push-guard.mjs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-ghwrite-'));
    try {
      const folder = path.join(root, 'q');
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
      const file = path.join(root, 'queue.config.json');
      const run = (command: string, config: object = {}, permission_mode = 'default') => {
        fs.writeFileSync(file, JSON.stringify(config));
        const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: file };
        const payload = { tool_name: 'Bash', tool_input: { command }, cwd: root, permission_mode };
        const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), encoding: 'utf8', env });
        const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
        return out ? `${out.permissionDecision}: ${out.permissionDecisionReason}` : null;
      };
      const create = gh('issue', 'create', '-t', 'x');
      expect(run(create)).toMatch(/^ask: .*only if the owner asked for this post/);
      expect(run(create, {}, 'bypassPermissions')).toMatch(/^deny: /);
      expect(run(gh('issue', 'view', '4'))).toBeNull();
      expect(run(create, { approvals: { ask: false } })).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
