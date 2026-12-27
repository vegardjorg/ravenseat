// =============================================================
// hostProcess.test.ts: the programs above a command (lib/hostProcess.js, HOST-ID-1), on process lists passed in.
//
// The first block is the question the guard stands on: does the chain on Windows tell the owner's own terminal from an
// agent's shell? REAL_LISTS holds one list per kind, as `ravenseat orchestrator programs` prints it (its `from` says
// whether it is recorded); the other lists are written by hand in the shape readProcesses returns. No process is started
// here. The claim rules on top are in clientContract.test.ts, and the real walk through the CLI in stallWatch.e2e.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const HP = require('../../../../plugin/scripts/orchestrator/lib/hostProcess.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { HOST_MARKER } = require('../../../../plugin/scripts/orchestrator/lib/agentPushBlock.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { roots } = require('../../../../plugin/scripts/orchestrator/lib/projectRoot.js');

type Row = { name: string; cmd?: string; started?: number };
/** A chain, nearest first: each row's parent is the next one, and the last one's parent (pid 1) has exited. */
const chain = (...rows: Row[]) => rows.map((r, i) => ({ pid: 100 + i, ppid: i === rows.length - 1 ? 1 : 101 + i, cmd: r.name, ...r }));
const above = (...rows: Row[]) => HP.programsAbove(chain(...rows), { pid: 100 });

const PWSH = { name: 'powershell.exe' };
const BASH = { name: 'bash.exe', cmd: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "ravenseat orchestrator pulse"' };
const WT = { name: 'WindowsTerminal.exe' };
const DESKTOP = { name: 'explorer.exe', cmd: 'C:\\WINDOWS\\Explorer.EXE' };
const CLAUDE = { name: 'claude.exe', cmd: 'claude --continue' };
const CODEX = { name: 'codex.exe', cmd: 'codex.exe exec' };
const CODEX_NODE = { name: 'node.exe', cmd: '"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js" exec' };
const AGY = { name: 'agy.exe', cmd: 'C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe -p' };

/**
 * The two lists the guard stands on. To record one: run `ravenseat orchestrator programs` there, paste its lines over
 * `lines` as they are, and set `from` to 'recorded <date>'. The expected answer stays: if a recorded list does not give
 * it, the rule in lib/hostProcess.js is wrong, not the list.
 */
const REAL_LISTS = [
  {
    where: 'a Claude Code shell',
    from: 'recorded in the orchestrator\'s Claude Code session on Windows 11, 2026-12-24',
    lines: `
      29616 bash.exe
      50684 bash.exe
      58156 bash.exe
      43672 claude.exe
      49164 cmd.exe
      26716 WindowsTerminal.exe
      1608 svchost.exe
      1336 services.exe
      1216 wininit.exe`,
    expected: { clients: ['claude'], complete: true },
  },
  {
    where: 'the owner\'s own terminal',
    from: 'recorded in the owner\'s own terminal on Windows 11, 2026-12-24',
    lines: `
      29148 cmd.exe
      26716 WindowsTerminal.exe
      1608 svchost.exe
      1336 services.exe
      1216 wininit.exe`,
    expected: { clients: [], complete: true },
  },
];

describe('the owner\'s terminal and an agent\'s shell on Windows', () => {
  it.each(REAL_LISTS)('$where ($from)', ({ lines, expected }) => {
    const rows = lines.trim().split('\n').map((l) => /^\s*(\d+) (.+?)\s*$/.exec(l)!);
    // Each program's parent is the next line; the last one's parent has exited.
    const list = rows.map((m, i) => ({ pid: Number(m[1]), ppid: Number(rows[i + 1]?.[1] ?? 1), name: m[2] }));
    expect(HP.programsAbove(list, { pid: list[0].pid })).toEqual(expected);
    // The command prints what was pasted, so a recorded list and the check read the same chain.
    expect(HP.programLines(list, { pid: list[0].pid })).toEqual(rows.map((m) => `${m[1]} ${m[2]}`));
  });

  it('an editor\'s terminal is the owner\'s own, also when the shell that started the editor has exited', () => {
    for (const name of ['Code.exe', 'Code - Insiders.exe', 'Cursor.exe', 'idea64.exe', 'mintty.exe', '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)'])
      expect(above(PWSH, { name }), name).toEqual({ clients: [], complete: true });
    expect(above(PWSH, CODEX, { name: 'Code.exe' })).toEqual({ clients: ['codex'], complete: true });
  });

  it('the owner\'s own terminal: no client, and the chain reaches the terminal or the desktop', () => {
    expect(above(PWSH, WT, DESKTOP)).toEqual({ clients: [], complete: true });
    expect(above({ name: 'cmd.exe' }, DESKTOP)).toEqual({ clients: [], complete: true });
  });

  it('an agent\'s shell in the same terminal: the client is above it', () => {
    expect(above(BASH, CLAUDE, PWSH, WT, DESKTOP)).toEqual({ clients: ['claude'], complete: true });
    expect(above(PWSH, CODEX, CODEX_NODE, { name: 'cmd.exe' }, WT, DESKTOP)).toEqual({ clients: ['codex'], complete: true });
    expect(above(PWSH, AGY, PWSH, WT, DESKTOP)).toEqual({ clients: ['antigravity'], complete: true });
  });

  it('a shell whose starter has exited is not the owner\'s terminal: the chain is not complete', () => {
    expect(above(BASH)).toEqual({ clients: [], complete: false });
    expect(above(BASH, { name: 'svchost.exe' }, { name: 'services.exe' }, { name: 'wininit.exe' })).toEqual({ clients: [], complete: false });
  });

  it('a new program with an exited parent\'s number is not the parent (it started after the child)', () => {
    expect(above({ ...BASH, started: 2000 }, { ...DESKTOP, started: 5000 })).toEqual({ clients: [], complete: false });
    expect(above({ ...BASH, started: 5000 }, { ...DESKTOP, started: 2000 })).toEqual({ clients: [], complete: true });
  });

  it('a list that cannot be read, or that lacks the parent, is unclear', () => {
    for (const list of [null, undefined, [], chain(PWSH, DESKTOP)])
      expect(HP.programsAbove(list, { pid: 7 })).toEqual({ clients: [], complete: false });
  });
});

describe('which program is a client', () => {
  it('codex is seen when a Claude Code process is nearer, and each client is named once', () => {
    expect(above(BASH, CLAUDE, BASH, CODEX, CODEX_NODE, WT, DESKTOP).clients).toEqual(['claude', 'codex']);
  });

  it('a client behind node or bun is seen by its script, also after node\'s own flags', () => {
    const id = (cmd: string, name = 'node') => HP.clientOfProcess({ name, cmd });
    expect(HP.clientOfProcess(CODEX_NODE)).toBe('codex');
    expect(id('node /usr/local/bin/codex exec')).toBe('codex');
    expect(id('node --max-old-space-size=4096 --require /x/hook.js /usr/lib/node_modules/@openai/codex/bin/codex.js')).toBe('codex');
    expect(id('/usr/bin/node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'MainThread')).toBe('claude');
    expect(id('bun /home/x/bin/agy', 'bun')).toBe('antigravity');
  });

  it('a client\'s name in the text of a command is not a client', () => {
    expect(HP.clientOfProcess({ name: 'bash.exe', cmd: 'bash -c "cat node_modules/@openai/codex/README.md; codex --version"' })).toBeNull();
    expect(HP.clientOfProcess({ name: 'node', cmd: 'node queue.mjs orchestrator pulse --host codex' })).toBeNull();
    expect(HP.clientOfProcess({ name: 'node', cmd: 'node lib/clients/codex/index.js' })).toBeNull();
    expect(HP.clientOfProcess({ name: undefined, cmd: undefined })).toBeNull();
  });

  it('someone else\'s script or program whose name starts with codex is not Codex; Codex\'s own programs are', () => {
    const id = (name: string, cmd = name) => HP.clientOfProcess({ name, cmd });
    for (const script of ['scripts/codex-review.mjs', 'codex-launch.mjs', '/usr/local/bin/codex-review', 'tools/codex.js', 'claude-stats.js'])
      expect(id('node.exe', `node ${script} --all`), script).toBeNull();
    for (const name of ['codex-review', 'codex-stats.exe', 'codexbar', 'claude-monitor.exe']) expect(id(name), name).toBeNull();
    for (const name of ['codex', 'Codex.exe', 'codex-command-runner.exe', 'codex-linux-sandbox', 'codex-linux-san', 'codex-x86_64-pc-windows-msvc.exe', 'codex-aarch64-ap', 'codex-exec', 'codex-exec.exe', 'codex-app-server', 'codex-app-serve', 'codex-mcp-server', 'codex-mcp-serve', 'codex-acp'])
      expect(id(name), name).toBe('codex');
  });

  it('ps: a program whose path has spaces keeps its whole name and its own command line', () => {
    const names = '    1     0 /sbin/launchd\n  310     1 /Users/x/My Tools/codex\n  311   310 -zsh\n';
    const commands = '    1 /sbin/launchd\n  310 /Users/x/My Tools/codex exec --json\n  311 -zsh\n';
    const list = HP.parsePs(names, commands);
    expect(list[1]).toEqual({ pid: 310, ppid: 1, name: '/Users/x/My Tools/codex', cmd: '/Users/x/My Tools/codex exec --json' });
    expect(HP.programsAbove(list, { pid: 311 }).clients).toEqual(['codex']);
    // A program that exited between the two answers has no command line; its name still counts.
    expect(HP.parsePs(names, '')[1]).toMatchObject({ pid: 310, cmd: '' });
  });

  it('the printed lines hold the process number and the name only: no folder, no command line', () => {
    const list = chain({ name: '/Users/x/My Tools/codex', cmd: 'codex --key fake-secret' }, { name: 'odd\u001b[31m', cmd: 'y' });
    expect(HP.programLines(list, { pid: 100 })).toEqual(['100 codex', '101 odd[31m']);
    expect(HP.programLines([], { pid: 100 })).toEqual([]);
    expect(HP.programLines(null)).toBeNull();
    // A reused parent number ends the printed chain where the check ends it.
    expect(HP.programLines(chain({ ...BASH, started: 2000 }, { ...DESKTOP, started: 5000 }), { pid: 100 })).toEqual(['100 bash.exe']);
  });

  it('orchestrator programs says in one line that no program is above it, and is silent only on a list it cannot read', async () => {
    const { programsOutput } = (await import('../../../../plugin/scripts/orchestrator/cli/orchestrator.mjs')) as unknown as { programsOutput: (list: object[] | null, o?: object) => string[] | null };
    // As inside agy's sandbox: the list was read, but does not hold the command's own parent.
    for (const list of [[], chain(PWSH, DESKTOP)]) {
      const lines = programsOutput(list, { pid: 7 })!;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^No program is found above this command: .*sandbox/);
    }
    expect(programsOutput(chain(BASH, WT), { pid: 100 })).toEqual(['100 bash.exe', '101 WindowsTerminal.exe']);
    expect(programsOutput(null)).toBeNull();
  });

  it('the owner\'s terminal and Claude Code are never refused for an empty chain: it is accepted as before', () => {
    const empty = HP.programsAbove([], { pid: 7 });
    expect(CL.cursorHost({ env: {}, previous: null, above: () => empty, marker: () => null })).toBe('claude');
    expect(CL.cursorHost({ flag: 'claude', env: {}, previous: { session: 'x', host: 'claude' }, above: () => empty, marker: () => null })).toBe('claude');
  });

  // The hooks let every queue command pass on this (SELF-ACCESS-1). A command that another one
  // starts, as the receive of wait --pulse or of the stuck sweep, has no --host, and its own chain is empty in the sandbox.
  it('a recorded antigravity never becomes claude from an empty chain: by flag, by RAVENSEAT_HOST or by a started command', () => {
    const o = { env: {}, previous: { session: 'x', host: 'antigravity' }, above: () => HP.programsAbove([], { pid: 7 }), marker: () => null };
    const claims = [{ flag: 'claude' }, { env: { RAVENSEAT_HOST: 'claude' } }, {}]; // {}: a started command, in a new or expired session
    for (const claim of claims) expect(() => CL.cursorHost({ ...o, ...claim }), JSON.stringify(claim)).toThrow('The recorded host is "antigravity"');
    expect(() => CL.cursorHost({ ...o, flag: 'claude', sameSession: true })).toThrow('The recorded host is "antigravity"');
    // In the live session a started command keeps the recorded host.
    for (const env of [{}, { RAVENSEAT_HOST: 'claude' }]) expect(CL.cursorHost({ ...o, env, sameSession: true })).toBe('antigravity');
  });

  it('macOS and Linux: the chain always ends at pid 1, so it must hold a terminal', () => {
    const INIT = { name: 'systemd', cmd: '/sbin/init' };
    expect(above({ name: 'bash' }, { name: 'gnome-terminal-' }, INIT)).toEqual({ clients: [], complete: true });
    expect(above({ name: '-zsh' }, { name: 'login' }, { name: '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal' })).toEqual({ clients: [], complete: true });
    expect(above({ name: 'bash' }, INIT)).toEqual({ clients: [], complete: false });
  });

  it('sshd above the shell is the owner\'s own login; a tmux server is not known, so that chain is unclear', () => {
    const INIT = { name: 'systemd', cmd: '/sbin/init' };
    expect(above({ name: 'bash', cmd: '-bash' }, { name: 'sshd' }, { name: 'sshd' }, INIT)).toEqual({ clients: [], complete: true });
    expect(above({ name: 'bash', cmd: '-bash' }, { name: 'sshd-session' }, { name: 'sshd' }, INIT)).toEqual({ clients: [], complete: true });
    // Today's rule: the tmux server's parent is systemd, not the terminal that shows it. It counts only while another
    // client is the recorded host (the refusal then names 'ravenseat orchestrator stop'), or was the last one before a stop.
    expect(above({ name: 'bash', cmd: '-bash' }, { name: 'tmux: server', cmd: 'tmux' }, INIT)).toEqual({ clients: [], complete: false });
    expect(above({ name: 'bash' }, { name: 'codex' }, { name: 'tmux: server', cmd: 'tmux' }, INIT)).toEqual({ clients: ['codex'], complete: false });
  });
});

// HOST-OWNER-2: the claim rules are in clientContract.test.ts; here the one after "orchestrator stop", when no host is recorded
// and only the marker in the git folder (agentPushBlock.js syncHost) tells who the last one was.
describe('a claim to be Claude Code after "orchestrator stop"', () => {
  const UNCLEAR = [above(BASH), above(BASH, CLAUDE), HP.programsAbove(null)];
  const claim = (by: object, marker: () => object | null) => CL.cursorHost({ env: {}, previous: null, above: () => by, marker });

  it('Claude Code was the last host, so no marker is there: every chain but another client\'s takes over', () => {
    for (const by of [...UNCLEAR, above(BASH, CLAUDE, WT), above(PWSH, WT)]) expect(claim(by, () => null)).toBe('claude');
    expect(claim(above(BASH, CODEX, WT), () => null)).toBe('codex'); // nobody named a client (CDX-NEWPC-1)
    expect(() => CL.cursorHost({ flag: 'claude', env: {}, above: () => above(BASH, CODEX, WT) })).toThrow('runs under "codex"');
  });

  it('another client was: an unclear chain is refused and named the terminal first, Claude Code and the own terminal take over unasked', () => {
    const last = { why: 'the last recorded host was another client', file: '/repo/.git/ravenseat-host' };
    for (const by of UNCLEAR)
      expect(() => claim(by, () => last)).toThrow(/^The last recorded host was another client.*an ordinary terminal window.*Only the owner deletes \/repo\/\.git\/ravenseat-host, never an agent\.$/);
    const asked = () => {
      throw new Error('the marker was read');
    };
    for (const by of [above(BASH, CLAUDE, WT), above(PWSH, WT)]) expect(claim(by, asked)).toBe('claude');
    // A recorded host answers by itself.
    expect(CL.cursorHost({ env: {}, previous: { session: 'old', host: 'claude' }, above: () => UNCLEAR[0], marker: asked })).toBe('claude');
  });

  it('only git\'s own "not a git repository" says that no marker was written; any other failure refuses an unclear chain, and no other', () => {
    const ask = (answer: object) => CL.otherHostMarker({ cwd: '/repo', folder: '/repo/q', git: () => answer });
    expect(ask({ status: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' })).toBeNull();
    const failed = [
      { status: null, error: new Error('spawn git ENOENT') },
      { status: null, signal: 'SIGKILL', stderr: '' },
      { status: 128, stderr: "fatal: detected dubious ownership in repository at '/repo'\n" },
      { status: 128, stderr: 'fatal: not a git repository: /gone/.git/worktrees/x\n' },
    ];
    for (const answer of failed) {
      expect(() => claim(UNCLEAR[0], () => ask(answer)), JSON.stringify(answer)).toThrow(/^Git cannot say who the last recorded host was.*"git status"/);
      expect(claim(above(BASH, CLAUDE, WT), () => ask(answer))).toBe('claude');
    }
  });

  it('a first checkout outside any repo (QUEUE_GIT) does not hide the marker of the main checkout, and its line counts through a link too', () => {
    const gitBefore = process.env.QUEUE_GIT;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-marker-'));
    try {
      const folder = path.join(root, 'real', 'q');
      fs.mkdirSync(folder, { recursive: true });
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'junction');
      const git = (_: string, args: string[]) =>
        args[1] === '/outside' ? { status: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' } : { status: 0, stdout: `${root}\n` };
      const left = (cwd: string | string[], own: string) => CL.otherHostMarker({ cwd, folder: own, git }) !== null;
      fs.writeFileSync(path.join(root, HOST_MARKER), `x\n${path.join(folder, 'orchestrator.json')}\n`);
      expect(left('/outside', folder)).toBe(false);
      expect(left(['/outside', '/repo'], folder)).toBe(true);
      expect(left('/repo', path.join(root, 'link', 'q'))).toBe(true);
      expect(left('/repo', path.join(root, 'real', 'other'))).toBe(false);
      // Without a list: the default asks QUEUE_GIT first, then the main checkout.
      process.env.QUEUE_GIT = '/outside';
      const asked: string[] = [];
      const found = CL.otherHostMarker({ folder, git: (cmd: string, args: string[]) => (asked.push(args[1]), git(cmd, args)) });
      expect(asked).toEqual(['/outside', roots().main]);
      expect(found).toMatchObject({ file: path.join(root, HOST_MARKER) });
    } finally {
      if (gitBefore === undefined) delete process.env.QUEUE_GIT;
      else process.env.QUEUE_GIT = gitBefore;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe('chainAbove', () => {
  const pids = (list: object[], pid: number) => HP.chainAbove(list, pid).map((p: { pid: number }) => p.pid);

  it('ends where the parents go in a circle, each program once', () => {
    expect(pids([{ pid: 1, ppid: 2 }, { pid: 2, ppid: 3 }, { pid: 3, ppid: 1 }], 1)).toEqual([1, 2, 3]);
    expect(pids([{ pid: 4, ppid: 4 }], 4)).toEqual([4]); // its own parent, as Windows' System Idle Process
  });

  it('stops after 64 programs, the nearest ones', () => {
    const list = Array.from({ length: 100 }, (_, i) => ({ pid: i + 1, ppid: i + 2 }));
    expect(pids(list, 1)).toEqual(list.slice(0, 64).map((p) => p.pid));
  });
});
