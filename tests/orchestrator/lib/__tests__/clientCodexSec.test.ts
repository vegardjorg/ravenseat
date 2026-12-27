// =============================================================
// clientCodexSec.test.ts: the Codex adapter fixes of CX-SEC-1 (audit plans/codex-antigravity-middleware-audit-2026-12-12.md,
// part B). Pure: no process, no network; one temp folder for the policy path that is a folder.
//
// Locks: (1) patchPaths.fromShell reads the plain apply_patch heredoc by its paths and refuses every other line that
// names apply_patch (the flipped rule of fix round 2), except a grep/rg/git grep/findstr/Select-String pattern with no
// pipe into a shell and a lone git commit message, which go to the shell rule; (2) bridge.run checks the payload before the policy's resolveContext, trustedPolicyPath refuses the
// fixtures and a folder, and failClosedOn turns EPIPE and a crash into exit 2; (3) setupPlan refuses a UNC path and a
// trailing backslash on Windows; events survive two error events in a row and a usage without cached_input_tokens;
// (4) the end checklist of a Codex track has no commit or gates step, and the default checklist keeps both.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

/* eslint-disable @typescript-eslint/no-require-imports */
const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PP = require(path.join(ORCH, 'lib', 'clients', 'codex', 'patchPaths.js'));
const bridge = require(path.join(ORCH, 'lib', 'clients', 'codex', 'bridge.cjs'));
const { buildHookPlan } = require(path.join(ORCH, 'lib', 'clients', 'codex', 'setupPlan.js'));
const events = require(path.join(ORCH, 'lib', 'clients', 'codex', 'events.js'));
const { missionChecklist } = require(path.join(ORCH, 'missionText.js'));
/* eslint-enable @typescript-eslint/no-require-imports */

const cwd = path.resolve(__dirname, 'example-worktree');
const patch = '*** Begin Patch\n*** Add File: CLAUDE.md\n+x\n*** End Patch';
const heredoc = (head: string) => `${head} <<'EOF'\n${patch}\nEOF\n`;

describe('CX-SEC-1 (1): apply_patch through the shell', () => {
  it('reads apply_patch<<EOF without a space as a patch, so its targets reach the write rule', () => {
    expect(PP.fromShell(`apply_patch<<'EOF'\n${patch}\nEOF\n`, cwd)).toEqual({ paths: [path.join(cwd, 'CLAUDE.md')] });
  });

  it('catches the forms the old reader let through: a runner with option values, .exe, and cd -', () => {
    for (const command of [
      heredoc('nice -n 5 apply_patch'),
      heredoc('env -u FOO apply_patch'),
      heredoc('timeout 5 apply_patch'),
      heredoc('apply_patch.exe'),
      heredoc('C:\\tools\\Apply_Patch.EXE'),
      heredoc('cd - && apply_patch'),
    ]) {
      const result = PP.fromShell(command, cwd);
      expect(result, command).not.toBeNull();
      // Read as a patch (targets) or refused; never resolved against a folder named "-".
      if ('paths' in result) expect(result.paths, command).toEqual([path.join(cwd, 'CLAUDE.md')]);
      else expect(result.refused, command).toMatch(/apply_patch/);
    }
    expect(PP.fromShell(heredoc('cd - && apply_patch'), cwd)).toHaveProperty('refused');
  });

  it('catches quoting tricks and a patch a shell reads from quoted text, a here-document or $(...)', () => {
    for (const command of [
      heredoc("$'apply_patch'"),
      heredoc("'apply'_patch"),
      heredoc('a\\pply_patch'),
      heredoc('! apply_patch'),
      `bash -c "apply_patch <<'EOF'\n${patch}\nEOF"`,
      `echo 'apply_patch <<EOF' | bash`,
      `bash <<'OUTER'\n${heredoc('apply_patch')}OUTER\n`,
      `git commit -m "$(apply_patch <<'EOF'\n${patch}\nEOF\n)"`,
      `cat <<EOF\n$(apply_patch <<'X'\n${patch}\nX\n)\nEOF\n`,
      `grep x <<'EOF'\nit's\nEOF\n${heredoc('apply_patch')}`,
      `git -c alias.x='!apply_patch' x`,
      `python -c "import os; os.system('apply_patch')"`,
    ]) {
      expect(PP.fromShell(command, cwd), command).not.toBeNull();
    }
  });

  // Fix round 1 (review H1, L2): git subcommands that run a command, process substitution, $(...) and backticks, and a
  // script written and run on the same line are read, not taken as data.
  it.each([
      `git rebase -x "apply_patch <<'EOF'\n${patch}\nEOF" HEAD~1`,
      `git submodule foreach 'apply_patch <<EOF'`,
      `git bisect run sh -c 'apply_patch <<EOF'`,
      `git --exec-path=/tmp/x commit -m "apply_patch fix"`,
      `bash <(echo 'apply_patch <<EOF')`,
      `echo 'apply_patch <<EOF' > >(sh)`,
      `bash -c "$(echo 'apply_patch <<EOF')"`,
      'eval `echo \'apply_patch <<EOF\'`',
      `cat <<'EOF' > x.sh\n${heredoc('apply_patch')}EOF\nsh x.sh\n`,
      `printf 'apply_patch <<EOF' > x.sh; bash x.sh`,
      `echo 'apply_patch <<EOF' | tee x.sh; sh x.sh`,
  ])('reads a git subcommand that runs a command, and output a shell reads or a later command runs: %s', (command) => {
    expect(PP.fromShell(command, cwd), command).not.toBeNull();
  });

  // Fix round 2 (owner decision 14.12, the flipped rule): a line that names apply_patch anywhere outside the two
  // exceptions is refused, so a shape the reader never learned to place fails closed.
  it.each([
    // reviewer#1:H1, reviewer#2:H1: an env assignment, a redirect target, GIT_PAGER, git grep -O, rebase -x, submodule
    // foreach, bisect run (unquoted too).
    'X=apply_patch true',
    "GIT_PAGER='apply_patch' git log",
    'GIT_PAGER=apply_patch git grep -n foo',
    'echo x > apply_patch',
    'git grep -Oapply_patch foo',
    'git grep --open-files-in-pager=apply_patch foo',
    'git grep -O apply_patch',
    'git rebase -x apply_patch HEAD~1',
    'git submodule foreach apply_patch',
    'git bisect run apply_patch',
    'git -c alias.x=!apply_patch grep foo',
    // reviewer#2:L1: unquoted apply_patch after a program that is no runner the old list knew.
    'parallel apply_patch ::: a',
    'watch apply_patch',
    'foo apply_patch',
    // reviewer#1:L2: a heredoc body that names it (a script written for a later call).
    `cat <<'EOF' > x.sh\n${heredoc('apply_patch')}EOF\n`,
    "cat <<'EOF' > notes.md\napply_patch <<X\nEOF\n",
    // reviewer#2:L2: an escaped or hidden word (backslash, ANSI-C hex, line continuation, cmd ^, PowerShell backtick, case).
    heredoc('a\\pply_patch'),
    heredoc('apply\\_patch'),
    "$'\\x61pply_patch'",
    'apply_pa\\\ntch',
    'apply^_patch',
    'apply`_patch',
    'APPLY_PATCH',
    // The exceptions do not stretch: a search piped into a shell, a pattern with a substitution, rg --pre, a commit
    // message next to another command or with a substitution, and every other mention.
    'grep -h apply_patch notes.txt | sh',
    'rg -o apply_patch x | xargs -I{} sh -c {}',
    'Select-String apply_patch notes.txt | iex',
    'grep "$(apply_patch)" a.js',
    'rg --pre apply_patch foo',
    'rg --pre=apply_patch foo',
    'grep apply_patch a.js; apply_patch',
    'git commit -m "apply_patch fix" && sh x.sh',
    `git commit -m "$(cat <<'EOF'\nfix: the apply_patch reader\nEOF\n)"`,
    'git -c core.editor=x commit -m "apply_patch fix"',
    'git log --grep="apply_patch"',
    'echo "apply_patch is read by the hook"',
    // An exempt word must read the same in every shell, and grep must stay grep.
    'grep "x\\"; apply_patch; \\"y" a.js',
    'grep "a\nb apply_patch" a.js',
    'grep(){ "$1" < p.txt; }; grep apply_patch',
    'function grep { & $args[0] }; grep apply_patch',
    'PATH=.:$PATH; grep apply_patch',
    'grep -h apply_patch notes.txt | $SHELL',
  ])('refuses a line that names apply_patch outside the two exceptions: %s', (command) => {
    expect(PP.fromShell(command, cwd), command).toHaveProperty('refused', expect.stringMatching(/apply_patch/));
  });

  // Delta review H1: PowerShell ends a quote at a curly quote too, so an exempt word with one is not one word there.
  it.each([
    ['U+2018', `grep 'x‘; apply_patch; ‘y' a.js`],
    ['U+2019', `grep 'x’; apply_patch; ’y' a.js`],
    ['U+201A', `grep 'x‚; apply_patch; ‚y' a.js`],
    ['U+201B', `grep 'x‛; apply_patch; ‛y' a.js`],
    ['U+201C', `grep "x“; apply_patch; “y" a.js`],
    ['U+201D', `grep "x”; apply_patch; ”y" a.js`],
    ['U+201E', `git commit -m "x„; apply_patch; „y"`],
  ])('refuses an exempt word with the curly quote %s, which PowerShell ends a quote at', (_name, command) => {
    expect(PP.fromShell(command, cwd), command).toHaveProperty('refused', expect.stringMatching(/apply_patch/));
  });

  it('refuses a grep pattern that PowerShell splits at curly quotes to run apply_patch', () => {
    const command = `grep 'x’; apply_patch ('*** Begin Patch'+[char]10+'*** Add File: CLAUDE.md'); ‘y' a.js`;
    expect(PP.fromShell(command, cwd), command).toHaveProperty('refused', expect.stringMatching(/apply_patch/));
  });

  it.each([
    // Exception 1: the pattern of grep, rg, git grep, findstr or Select-String, with no pipe into a shell.
    'grep "apply_patch" src/a.js',
    'grep -rn apply_patch src',
    'grep -A 3 -e apply_patch a.js',
    'grep -rn apply_patch . | head -5',
    'cd src && grep -rn applypatch .',
    "rg 'apply_patch <<' plugin",
    "rg -n -g '*.js' apply_patch",
    'git grep -n applypatch',
    'git -C repo grep -e apply_patch',
    'findstr /S /C:"apply_patch" *.js',
    'findstr apply_patch a.js',
    "Select-String -Pattern 'apply_patch' -Path *.js",
    'Select-String apply_patch a.js',
    // Exception 2: the -m / --message value of a git commit that is the only command on the line.
    'git commit -m "apply_patch fix"',
    "git commit -m 'apply_patch: read the cd - form'",
    'git commit -am "fix the applypatch alias"',
    'git commit --message="apply_patch reader"',
    'git -C repo commit -m "apply_patch" -m "second paragraph"',
  ])('leaves a search pattern or a commit message that names apply_patch to the shell rule: %s', (command) => {
    expect(PP.fromShell(command, cwd), command).toBeNull();
  });

  it('still reads a plain apply_patch heredoc by its paths', () => {
    const two = '*** Begin Patch\n*** Update File: a.js\n@@\n-a\n+b\n*** Add File: b/c.md\n+x\n*** End Patch';
    expect(PP.fromShell(`apply_patch <<'EOF'\n${two}\nEOF\n`, cwd)).toEqual({
      paths: [path.join(cwd, 'a.js'), path.join(cwd, 'b', 'c.md')],
    });
    expect(PP.fromShell(`cd sub && applypatch <<"P"\n${two}\nP`, cwd)).toEqual({
      paths: [path.join(cwd, 'sub', 'a.js'), path.join(cwd, 'sub', 'b', 'c.md')],
    });
    expect(PP.fromShell('ls -la', cwd)).toBeNull();
  });
});

const envelope = { hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command: 'ls' } };
function io(body: string) {
  const out = { output: '', error: '' };
  return {
    out,
    streams: {
      input: Readable.from([body]),
      output: { write: (s: string) => void (out.output += s) },
      error: { write: (s: string) => void (out.error += s) },
    },
  };
}

describe('CX-SEC-1 (2): the bridge', () => {
  it('checks the payload before resolveContext sees it', async () => {
    for (const payload of [
      [],
      { ...envelope, hook_event_name: 'NoSuchEvent' },
      { ...envelope, session_id: '../../etc' },
      { ...envelope, session_id: 's\u0000' },
      { ...envelope, agent_id: 'a/../../b' },
      { ...envelope, tool_input: 'ls' },
    ]) {
      let resolved = 0;
      const policyModule = {
        resolveContext: () => {
          resolved++;
          return { client: 'codex', session: 's1', role: 'track' };
        },
        decide: () => ({ kind: 'pass' }),
      };
      const a = io(JSON.stringify(payload));
      expect(await bridge.run({ ...a.streams, policyModule }), JSON.stringify(payload)).toBe(2);
      expect(resolved, JSON.stringify(payload)).toBe(0);
      expect(a.out.output).toBe('');
    }
  });

  it('never trusts a policy in the fixtures folder, nor a folder named as a policy host', () => {
    const fixtures = path.join(bridge.TRUSTED_ROOT, 'lib', 'clients', 'codex', 'fixtures');
    for (const name of ['policyDeny.cjs', 'policyHangBusy.cjs', 'policyHangIdle.cjs'])
      expect(bridge.trustedPolicyPath(path.join(fixtures, name)), name).toBeNull();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-sec-1-'));
    try {
      fs.mkdirSync(path.join(tmp, 'policyDir.js'));
      expect(bridge.trustedPolicyPath(path.join(tmp, 'policyDir.js'), tmp)).toBeNull();
      fs.writeFileSync(path.join(tmp, 'policyHost.cjs'), 'module.exports = {};\n');
      expect(bridge.trustedPolicyPath(path.join(tmp, 'policyHost.cjs'), tmp)).toBe(fs.realpathSync(path.join(tmp, 'policyHost.cjs')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ends with exit 2 on EPIPE on stdout or stderr and on a crash, never Node exit 1', () => {
    for (const source of ['stdout', 'stderr', 'uncaughtException', 'unhandledRejection'] as const) {
      const streams = { stdout: new EventEmitter(), stderr: new EventEmitter(), proc: new EventEmitter() };
      const codes: number[] = [];
      bridge.failClosedOn({ ...streams, exit: (code: number) => codes.push(code) });
      const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      if (source === 'stdout' || source === 'stderr') streams[source].emit('error', epipe);
      else streams.proc.emit(source, epipe);
      expect(codes, source).toEqual([2]);
    }
  });
});

describe('CX-SEC-1 (3): setup plan paths and the event reader', () => {
  const win = { node: 'C:\\node\\node.exe', bridge: 'C:\\rs\\bridge.cjs', policy: 'C:\\rs\\policy.js', platform: 'win32' };

  it('refuses a UNC or device path and a trailing backslash in a Windows plan', () => {
    expect(() => buildHookPlan(win)).not.toThrow();
    for (const bad of ['\\\\evil\\share\\bridge.cjs', '//evil/share/bridge.cjs', '\\\\?\\C:\\rs\\bridge.cjs'])
      expect(() => buildHookPlan({ ...win, bridge: bad }), bad).toThrow(/UNC|device/);
    expect(() => buildHookPlan({ ...win, node: 'C:\\node\\' })).toThrow(/backslash/);
  });

  it('survives two error events in a row (a reconnect) and keeps the first message', () => {
    let state = events.initial('a1');
    for (const e of [
      { type: 'thread.started', thread_id: 't' },
      { type: 'turn.started' },
      { type: 'error', message: 'Reconnecting... 1/5' },
      { type: 'error', message: 'Reconnecting... 2/5' },
      { type: 'turn.failed', error: { message: 'stream closed' } },
    ])
      state = events.reduce(state, e);
    expect(state.state).toBe('failed');
    expect(state.error).toBe('Reconnecting... 1/5');
    expect(() => events.reduce(state, { type: 'error', message: 'late' })).toThrow(/terminal/);
  });

  it('reads a usage without cached_input_tokens as not measured, and still refuses a bad count', () => {
    expect(events.usage({ input_tokens: 10, output_tokens: 2 })).toEqual({ input: 10, output: 2, cached: null });
    let state = events.initial('a1');
    for (const e of [
      { type: 'thread.started', thread_id: 't' },
      { type: 'turn.started' },
      { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 1 } },
    ])
      state = events.reduce(state, e);
    expect(state.usage).toEqual({ input: 3, output: 1, cached: null });
    expect(() => events.usage({ input_tokens: 1, output_tokens: 0, cached_input_tokens: -1 })).toThrow(/Invalid/);
    expect(() => events.usage({ input_tokens: 1, output_tokens: 0, cached_input_tokens: 'x' })).toThrow(/Invalid/);
    expect(() => events.usage({ output_tokens: 0 })).toThrow(/Invalid/);
  });
});

describe('CX-SEC-1 (4): the end checklist of a Codex track', () => {
  const task = { id: 'X', client: 'codex', owned_files: ['a.js'], acceptance: ['works'], done_when: 'node a.js' };

  it('has the commit and gates steps (it writes since SELF-CODEX-1), and its report is the final message', () => {
    const text: string = missionChecklist(task, { tests: 'npx vitest run {files}' });
    expect(text).toMatch(/Committed with a pathspec/);
    expect(text).toMatch(/gates --precheck/);
    expect(text).toMatch(/Do not push, merge/);
    expect(text).toMatch(/final message is the whole track-result\.md, the RESULT line first/);
  });

  it('keeps both for a Claude track and a task without a client', () => {
    for (const t of [{ ...task, client: 'claude' }, { ...task, client: undefined }, null]) {
      const text: string = missionChecklist(t);
      expect(text).toMatch(/git commit -m/);
      expect(text).toMatch(/gates --precheck/);
    }
  });
});
