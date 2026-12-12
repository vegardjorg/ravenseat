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
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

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

  it('the orchestrator (no agent_type) gets no gh-cli deny; its writes ask instead (gh1 round 5)', () => {
    for (const k of ['gh gist create x.txt', 'gh api -X POST /gists']) {
      const a = assessed(k, { baseBranch: 'main' });
      expect(`${a?.decision} ${a?.rule}`, k).toBe('ask gh-write');
    }
    expect(decision('gh pr view 3', { baseBranch: 'main' })).toBeNull();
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
  it('round 5 (owner decision): asks whatever approvals.ask says, every gh ask; reads stay free; agents unchanged', () => {
    const OFF = { ...MAIN, approvals: null };
    const SQ = String.fromCharCode(39);
    const NL = String.fromCharCode(10);
    // The write, a lost gh line, gh run indirectly.
    for (const [k, rule] of [
      [gh('issue', 'create', '-t', 'x'), 'gh-write'],
      [`echo ${SQ}x${NL}${gh('issue', 'create')}`, 'gh-write'],
      [`xargs ${gh('issue', 'create')} < a.txt`, 'gh-write'],
    ]) {
      for (const ctx of [OFF, { baseBranch: 'main' }]) {
        const a = assessed(k, ctx);
        expect(`${a?.decision} ${a?.rule}`, k).toBe(`ask ${rule}`);
        expect(a?.approval, k).toBe(true);
      }
    }
    expect(decision(gh('issue', 'view', '4'), OFF)).toBeNull();
    // The queue CLI's overrides still follow approvals.ask.
    const R = 'raven' + 'seat';
    expect(decision(`${R} merge T-1 --allow-dirty`, OFF)).toBeNull();
    expect(`${assessed(gh('issue', 'create'))?.decision} ${assessed(gh('issue', 'create'))?.rule}`).toBe('deny gh-cli');
  });
  it('is an approval: denied in dontAsk and bypassPermissions, where no one sees the dialog', () => {
    const forMode = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js').forMode;
    const a = assessed(gh('issue', 'create'), MAIN);
    expect(forMode(a, 'bypassPermissions').decision).toBe('deny');
    expect(forMode(a, 'default').decision).toBe('ask');
  });
  it('guarded agents keep the deny (gh-cli)', () => {
    expect(`${assessed(gh('issue', 'create'))?.decision} ${assessed(gh('issue', 'create'))?.rule}`).toBe('deny gh-cli');
  });
  // gh1 fix round 1 items 3-6 (security review M1-M4, L1).
  const SQ = String.fromCharCode(39);
  const NL = String.fromCharCode(10);
  const asks = (k: string, ctx: Record<string, unknown> = MAIN) => {
    const a = assessed(k, ctx);
    return a ? `${a.decision} ${a.rule}` : 'allowed';
  };
  it('fix round 1 item 3: every gh command off the read list asks, flags before the subcommand and aliases included', () => {
    for (const k of [
      gh('issue', '-R', 'o/r', 'create', '-t', 'x'),
      gh('issue', '--repo=o/r', 'comment', '5'),
      gh('issue', 'new'),
      gh('pr', 'new'),
      gh('pr', 'review', '3', '--approve'),
      gh('issue', 'delete', '4'),
      gh('issue', 'transfer', '4', 'o/r'),
      gh('issue', 'lock', '4'),
      gh('repo', 'archive', 'o/r'),
      gh('repo', 'rename', 'x'),
      gh('secret', 'set', 'X'),
      gh('variable', 'set', 'X'),
      gh('auth', 'status', '-t'),
      gh('auth', 'status', '--show-token'),
      gh('extension', 'install', 'o/gh-x'),
      gh('alias', 'set', 'a', 'b'),
      gh('run', 'rerun', '1'),
      gh('label', 'create', 'x'),
    ])
      expect(asks(k), k).toBe('ask gh-write');
    for (const k of [gh('auth', 'status'), gh('issue', '-R', 'o/r', 'view', '4'), gh('pr', '--repo=o/r', 'list'), gh('--version')])
      expect(asks(k), k).toBe('allowed');
  });
  it('fix round 1 item 4: gh api with combined short flags or an unknown flag asks; a plain GET stays free', () => {
    for (const k of [
      gh('api', '-iX', 'DELETE', 'repos/o/r/issues/1'),
      gh('api', '-iXPOST', 'repos/o/r/issues'),
      gh('api', '-iFtitle=x', 'repos/o/r/issues'),
      gh('api', 'repos/o/r/issues', '-X=POST'),
      gh('api', 'repos/o/r/issues', '--unknown', 'x'),
    ])
      expect(asks(k), k).toBe('ask gh-write');
    for (const k of [gh('api', '-i', 'repos/o/r'), gh('api', '--paginate', 'repos/o/r/issues', '-q', '.x'), gh('api', '-iX', 'GET', 'user')])
      expect(asks(k), k).toBe('allowed');
  });
  it('fix round 1 item 5: a line that starts with gh but reads as no gh command asks (main) or is denied (agent)', () => {
    const c = [`${'$'}b = @${SQ}`, `It${SQ}s broken`, `${SQ}@`, gh('issue', 'create', '-t', 'x', '--body', '$b')].join(NL);
    expect(asks(c, { ...MAIN, tool: 'PowerShell' })).toBe('ask gh-write');
    expect(asks(c)).toBe('ask gh-write');
    // An unclosed quote no reading resolves: the fallback alone.
    const lost = `echo ${SQ}x${NL}${gh('issue', 'create')}`;
    expect(asks(lost)).toBe('ask gh-write');
    expect(asks(lost, track)).toMatch(/^deny /);
  });
  it('fix round 1 item 6: gh run indirectly (a variable, Start-Process, xargs, npx) asks in the main session', () => {
    for (const k of [
      `${'$'}g=${SQ}gh${SQ}; & ${'$'}g issue create -t x`,
      `Start-Process gh -ArgumentList ${SQ}issue create${SQ}`,
      `echo 5 | xargs gh issue close`,
      `npx gh issue create`,
    ])
      expect(asks(k), k).toBe('ask gh-write');
    for (const k of ['git log --grep "gh issue create"', `${gh('pr', 'view', '3', '--json', 'x')} | node -e "process.stdin.pipe(process.stdout)"`])
      expect(asks(k), k).toBe('allowed');
  });
  it('fix round 2 item 3: a commit message line that starts with gh is no lost gh command; the agent deny names the way out', () => {
    const DQ = String.fromCharCode(34);
    const msg = `git commit -m ${DQ}fix${NL}${NL}${gh('pr', 'view')} is read-only${DQ}`;
    const file = ['git commit -F - <<' + SQ + 'EOF' + SQ, 'fix', '', `${gh('issue', 'create')} was the old way`, 'EOF'].join(NL);
    for (const c of [msg, file]) {
      expect(asks(c), c).toBe('allowed');
      expect(asks(c, track), c).toBe('allowed');
    }
    // A lost gh read is no write either.
    expect(asks(`echo ${SQ}x${NL}${gh('pr', 'view', '3')}`)).toBe('allowed');
    const lost = assessed(`echo ${SQ}x${NL}${gh('issue', 'create')}`, track);
    expect(lost?.reason).toContain(require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js').SHELL_WAY_OUT);
  });
  it('fix round 2 item 4: gh status, the local-only forms and which gh stay free', () => {
    for (const k of [
      gh('status'),
      gh('pr', 'checkout', '3'),
      gh('run', 'download', '1'),
      gh('release', 'download', 'v1'),
      gh('repo', 'clone', 'o/r'),
      gh('browse'),
      'which gh',
    ])
      expect(asks(k), k).toBe('allowed');
  });
  it('the hook: a main session gh write asks (denied in bypassPermissions), with approvals.ask off too; a read passes', () => {
    const hook = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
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
      // Round 5 (owner decision): the GitHub write asks with approvals.ask off too, and is still denied where no one
      // sees the dialog.
      expect(run(create, { approvals: { ask: false } })).toMatch(/^ask: .*only if the owner asked for this post/);
      expect(run(create, { approvals: { ask: false } }, 'dontAsk')).toMatch(/^deny: /);
      expect(run(gh('issue', 'view', '4'), { approvals: { ask: false } })).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

// Salvaged from ghWrite.test.ts (TC-1d). The CLI side (queue branch refusal, a secret in a title) is in
// lib/__tests__/ghOutbound.test.ts and __tests__/ghWrite.test.ts.
describe('Ravenseat\'s own GitHub posts and gh writes inside a substitution', () => {
  const R = 'raven' + 'seat';
  it.each([`${R} issues report --post`, `${R} pr --post`, `${R} release-notes --github --tag v2.0.0 --post`, `bash -c "${R} pr --post"`, 'node plugin/scripts/orchestrator/queue.mjs issues report --post'])(
    'a queue agent is denied %s',
    (command) => expect(decision(command), command).toBe('deny'),
  );
  // GH1-F: a GitHub write as the first command of a $( ) or backtick body is still a command (bash and PowerShell).
  const main = { baseBranch: 'main', mainSession: true };
  it.each([
    'x=$(gh issue create --title t --body b)',
    'echo "$(gh pr comment 1 -b hi)"',
    'x=`gh issue create --title t --body b`',
    '$x = $(gh issue create --title t --body b)',
    'x="$(echo a; gh issue create --title t --body b)"',
  ])('the main session is asked for %s (gh-write)', (command) => {
    const a = assessed(command, main);
    expect(`${a?.decision} ${a?.rule}`, command).toBe('ask gh-write');
  });
  it('a read in a substitution stays free', () => {
    for (const k of ['x=$(gh issue list)', 'echo "$(gh pr view 1)"', 'x=`gh issue list`', '$x = $(gh issue list)']) {
      const a = assessed(k, main);
      expect(a?.decision === 'ask' && a?.rule === 'gh-write', k).toBe(false);
    }
  });
});
