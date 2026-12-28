// =============================================================
// machinesSetup.test.ts: add, list and remove another machine (MACH-SETUP-1), hooks-examples/machines/setup.mjs and index.mjs.
//
// No process starts and nothing waits: ssh, ssh-keygen and git are stand-ins that are passed in, and the real ssh.mjs is
// between them and setup.mjs. The stand-in for the other machine answers each verb of worker.mjs from a table (`there`).
// =============================================================
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import * as HC from '../../../../plugin/scripts/orchestrator/lib/hookCatalog.js';
import { stop } from '../../../../plugin/docs/queue/hooks-examples/machines/control.mjs';
import { main } from '../../../../plugin/docs/queue/hooks-examples/machines/index.mjs';
import { add, checkedOf, list, readyOf, remove } from '../../../../plugin/docs/queue/hooks-examples/machines/setup.mjs';
import { readLink, run } from '../../../../plugin/docs/queue/hooks-examples/machines/ssh.mjs';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const FOLDER = fileURLToPath(new URL('../../../../plugin/docs/queue/hooks-examples/machines/', import.meta.url));
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const temp = () => {
  temps.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs setup '))));
  return temps.at(-1)!;
};

const TARGET = 'ola@192.0.2.20'; // an address for examples (RFC 5737): no machine has it, also if a stand-in is ever left out
const blobOf = (seed: string) => {
  const text = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
  return Buffer.concat([text(Buffer.from('ssh-ed25519')), text(createHash('sha256').update(seed).digest())]).toString('base64');
};
const HOST_KEY = blobOf('the machine');
const PRINT = `SHA256:${createHash('sha256').update(Buffer.from(HOST_KEY, 'base64')).digest('base64').replace(/=+$/, '')}`;
const BASE = 'a'.repeat(40);
const TIP = 'b'.repeat(40);
const client = (signed_in = 'yes') => ({ found: 'yes', version: '9.9.9', signed_in });
const NONE = { found: 'no', version: null, signed_in: 'unknown' };
const CHECK = {
  ok: true, git: '2.50.0', node: '22.1.0', account: 'agent', platform: 'linux', path: '/usr/bin:/bin', signs: { ssh_keys: 'no', github_login: 'no' },
  clients: { claude: client(), codex: NONE, antigravity: NONE },
};
const DONE = { status: 'ended', reason: 'done', exit_code: 0, signal: null, tip: TIP };
const data = (text: string, next: number) => ({ ok: true, at: 0, next, data: Buffer.from(text).toString('base64') });
const lines = (...answers: object[]) => ({ out: answers.map((a) => `RVS1 ${JSON.stringify(a)}\n`).join(''), code: (answers.at(-1) as Any).ok ? 0 : 1 });

/** This computer and the other machine. `there[verb]` is an answer, a result of ssh, or a function that gives one. */
function setup(change: object = {}) {
  const w: Any = { home: temp(), out: [], calls: [], verbs: [], git: [], waits: 0, letIn: true, ownSsh: false, down: '', banner: '', reads: 0 };
  w.there = {
    install: { ok: true },
    check: { ...CHECK, ...change },
    clean: { ok: true, removed: true },
    prepare: { ok: true, repo: '/home/agent/.ravenseat-worker/x/repos/ravenseat-setup.git', runs: '/r' },
    start: { ok: true },
    state: { ok: true, state: { status: 'running' } },
    // The first read says a piece and goes on until it is cut. The next one, from there, sees the end.
    read: () => (w.reads++ ? lines({ ok: true, end: true, next: 5, state: DONE }) : { ...lines(data('start', 5)), hang: true }),
    stop: { ok: true, stopped: true },
    uninstall: { ok: true, removed: true },
    dropKey: { ok: true, removed: 1 },
  };
  const ssh = (args: string[], input: string) => {
    if (w.down) return { code: 255, err: w.down };
    if (!args.includes('-F')) {
      w.own = { args, input };
      if (w.ownSsh) w.letIn = true;
      return { code: w.ownSsh ? 0 : 255 };
    }
    const config = fs.readFileSync(args[args.indexOf('-F') + 1], 'utf8');
    if (/PreferredAuthentications none/.test(config)) {
      fs.writeFileSync(/UserKnownHostsFile "(.*)"/.exec(config)![1], `ravenseat-machine ssh-ed25519 ${HOST_KEY}\n`);
      return { code: 255, err: `${w.banner}Permission denied (publickey).` };
    }
    if (!w.letIn) return { code: 255, err: 'ola@192.0.2.20: Permission denied (publickey,password).' };
    const verb = /worker\.mjs (\w+)/.exec(args.at(-1)!)?.[1] ?? (input.includes('worker.mjs.${process.pid}') ? 'install' : 'dropKey');
    w.verbs.push(verb);
    if (verb === 'start') w.order = JSON.parse(input);
    if (verb === 'read') (w.from ??= []).push(JSON.parse(input).from);
    const r = typeof w.there[verb] === 'function' ? w.there[verb](input) : w.there[verb];
    return 'ok' in r ? lines(r) : r;
  };
  const start = (program: string, args: string[], opts: Any) => {
    const child: Any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    let input = '';
    let over = false;
    const finish = (code: number | null) => {
      if (over) return;
      over = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code));
    };
    child.kill = () => finish(null);
    w.calls.push({ program, args, opts });
    child.stdin.on('data', (d: Buffer) => (input += d));
    child.stdin.on('end', () => {
      let r: Any = { code: 0 };
      if (program === 'ssh') r = ssh(args, input);
      else {
        const file = args[args.indexOf('-f') + 1];
        fs.writeFileSync(file, 'fake-private-key\n');
        fs.writeFileSync(`${file}.pub`, `ssh-ed25519 ${blobOf('our key')} x\n`);
      }
      if (r.out) child.stdout.write(r.out);
      if (r.err) child.stderr.write(r.err);
      if (!r.hang) finish(r.code ?? 0);
    });
    return child;
  };
  w.deps = {
    home: w.home,
    user: 'ola-here',
    start,
    git: async (_cwd: string, args: string[], env: object) => {
      w.git.push({ args, env });
      return { code: 0, out: args[0] === 'rev-parse' ? BASE : '', err: '' };
    },
    bringHome: async (o: Any) => {
      w.home_ = o;
      fs.writeFileSync(path.join(o.worktree, 'came-home.txt'), 'ok\n');
      return { ok: true, tip: TIP };
    },
    wait: async () => void w.waits++,
    out: (l: string) => w.out.push(l),
  };
  w.add = async (...more: string[]) => {
    w.out.length = 0;
    return add(['mac-mini', TARGET, ...more], w.deps);
  };
  w.approve = () => w.add('--fingerprint', PRINT);
  w.remove = async () => {
    w.out.length = 0;
    return remove(['mac-mini'], w.deps);
  };
  w.text = () => w.out.join('\n');
  w.link = () => readLink('mac-mini', { home: w.home });
  w.dir = path.join(w.home, '.ravenseat', 'machines', 'mac-mini');
  return w;
}

const FACTS = ['Your code and its git history will be on that machine.', expect.stringMatching(/^An agent there can read and change everything its account can/)];

describe('acceptance 1: the fingerprint', () => {
  it('add without an approved fingerprint stores and sends nothing, and prints the full command that approves it', async () => {
    const w = setup();
    expect(await w.add()).toBe(1);
    expect(w.out).toEqual([
      ...FACTS,
      `mac-mini answers. Its fingerprint: ${PRINT} (ssh-ed25519)`,
      'Compare it with what this command shows on that machine itself: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub',
      'If an assistant runs this: show the fingerprint to the user and wait for their yes.',
      'Nothing is stored or sent yet. Only when it is the same, run:',
      `ravenseat machines add mac-mini ${TARGET} --fingerprint ${PRINT}`,
    ]);
    expect(fs.readdirSync(w.home)).toEqual([]);
    expect(w.verbs).toEqual([]);
    expect(w.calls).toHaveLength(1); // the first contact, which cannot sign in
  });

  it('another fingerprint than the one shown stores and sends nothing, and says so', async () => {
    const w = setup();
    expect(await w.add(`--fingerprint=SHA256:${'x'.repeat(43)}`)).toBe(1);
    expect(w.text()).toContain('This is NOT the fingerprint you gave');
    expect(w.out.at(-1)).toBe(`ravenseat machines add mac-mini ${TARGET} --fingerprint ${PRINT}`);
    expect(fs.readdirSync(w.home)).toEqual([]);
    expect(w.verbs).toEqual([]);
  });

  it('wrong arguments give the usage or the rule, and no call', async () => {
    const w = setup();
    for (const args of [[], ['mac-mini'], ['a', TARGET, 'c'], ['a', TARGET, '--yes'], ['Mac Mini', TARGET], ['a', '-oProxyCommand=x@y']]) expect(await add(args, w.deps), args.join(' ')).toBe(2);
    expect(w.calls).toEqual([]);
  });
});

describe('acceptance 2: each error gives one line that says what to do', () => {
  const bad = (code: string, why = 'x') => ({ ok: false, code, why });
  /** A run that had ended when the connection was cut: its words are there from the first read on. */
  const endedRun = (w: Any, words: string, change: object) => {
    const state = { ...DONE, ...change };
    w.there.state = { ok: true, state };
    w.there.read = () => {
      const end = { ok: true, end: true, next: 9, state };
      return w.from.at(-1) === 9 || !words ? lines(end) : lines(data(words, 9), end);
    };
  };
  const cases: [string, (w: Any) => void, RegExp][] = [
    ['no SSH server', (w) => (w.down = 'ssh: connect to host 192.0.2.20 port 22: Connection refused'), /Connection refused\. .*Sharing > Remote Login.* On Linux .*sudo apt install openssh-server$/],
    ['no answer', (w) => (w.down = 'ssh: connect to host 192.0.2.20 port 22: Connection timed out'), /asleep, off or on another network: wake it/],
    ['an unknown name', (w) => (w.down = 'ssh: Could not resolve hostname x: Name or service not known'), /check the spelling/],
    ['no node over SSH', (w) => (w.there.install = { out: 'RVS1-PATH /usr/bin:/bin\n', code: 127, err: 'node: command not found' }), /^node was not found over SSH\. PATH there: \/usr\/bin:\/bin\. .*add its folder to PATH in ~\/\.zshrc \(zsh\) or ~\/\.bashrc/],
    ['no client over SSH', (w) => (w.there.check.clients = { claude: NONE, codex: NONE, antigravity: NONE }), /^A client \(claude, codex or agy\) was not found over SSH\. PATH there: \/usr\/bin:\/bin\. .*~\/\.zshrc/],
    ['node too old', (w) => (w.there.check.node = '18.19.0'), /^node +node there is version 18\.19\.0, which is too old: 20 or newer is needed/],
    ['node too old for our script', (w) => (w.there.install = { code: 1, err: 'SyntaxError: Unexpected token\n\nNode.js v12.1.0' }), /^node there is version 12\.1\.0, which is too old: 20 or newer/],
    ['no git', (w) => (w.there.check.git = null), /^git +was not found.*sudo apt install git/],
    ['no git on a Mac', (w) => Object.assign(w.there.check, { git: null, platform: 'darwin' }), /^git +was not found.*xcode-select --install/],
    ['Claude Code as root', (w) => (w.there.check.account = 'root'), /^Claude Code +Claude Code with full access cannot run as root\. Connect with a normal user account/],
    ['another system', (w) => (w.there.check.platform = 'freebsd'), /works with macOS, Linux and Windows only/],
    ['a start file that breaks the call', (w) => (w.there.check = { code: 2, err: 'bashrc: line 3: oops' }), /oops\. Sign in there with SSH and look for an error in that user's shell start files/],
    ['a full disk', (w) => (w.there.prepare = bad('failed', 'ENOSPC: no space left')), /^ENOSPC: no space left\. Fix that on that machine, then run add again/],
    ['the client ends with the connection', (w) => (w.there.state = { ok: true, state: { status: 'ended', reason: 'crashed', tip: BASE } }), /ended when the connection dropped.*sudo loginctl enable-linger ola\./],
    ['the same, and the machine says a name that is a command', (w) => {
      w.there.check.account = 'agent; echo hello';
      w.there.state = { ok: true, state: { status: 'ended', reason: 'crashed', tip: BASE } };
    }, /sudo loginctl enable-linger ola\. If it still ends/],
    ['the client was killed with the connection', (w) => endedRun(w, '', { reason: 'failed', signal: 'SIGHUP', tip: BASE }),/sudo loginctl enable-linger ola\./],
    ['a sign-in error in the test task', (w) => endedRun(w, 'Not logged in · Please run /login', { reason: 'failed', exit_code: 1, tip: BASE }),/^Claude Code is not signed in over SSH\. .*claude auth login/],
    ['another error in the test task', (w) => endedRun(w, 'model is overloaded', { reason: 'failed', exit_code: 1, tip: BASE }),/did not finish \(failed, exit code 1\)\. Its last words: model is overloaded\. Try it by hand/],
    ['the task was not done', (w) => endedRun(w, 'I will not', { tip: BASE }),/did not do the test task\. Its last words: I will not/],
    ['done before the cut', (w) => endedRun(w, 'done', {}),/before the connection could be dropped.*Run add again/],
    ['git cannot send', (w) => (w.deps.git = async (_c: string, a: string[]) => (a[0] === 'push' ? { code: 1, out: '', err: 'fatal: no\nspace' } : { code: 0, out: BASE, err: '' })), /^The test repo could not be sent: fatal: no space\. Fix that/],
    ['the work does not come home', (w) => (w.deps.bringHome = async () => ({ ok: false, outcome: 'refused', why: 'it is not a descendant' })), /did not come home: it is not a descendant/],
  ];
  it.each(cases)('%s', async (_name, change, line) => {
    const w = setup();
    change(w);
    expect(await w.approve()).toBe(1);
    expect(w.out.filter((l: string) => line.test(l)), w.text()).toHaveLength(1);
    expect(w.text()).not.toMatch(/is ready|undefined|\[object/);
    const link = w.link();
    if (link) {
      expect(readyOf(link)).toBeNull();
      expect(w.out.at(-1)).toBe(`mac-mini is not ready. What is done is kept. To go on: ravenseat machines add mac-mini ${TARGET}`);
    }
  });

  it('a client that is not signed in gets its own help line for its system, as the sign-in report has it, and no test task', async () => {
    const report = fs.readFileSync(new URL('../../../../docs/reports/MACH-SIGNIN-1.md', import.meta.url), 'utf8');
    for (const [platform, system] of [['darwin', 'macOS'], ['linux', 'Linux']]) {
      const w = setup({ platform, clients: { claude: client('no'), codex: client('no'), antigravity: client('no') } });
      expect(await w.approve()).toBe(1);
      for (const label of ['Claude Code', 'Codex', 'Antigravity']) {
        const line = new RegExp(`^\\| ${label}, ${system} \\| \`(.*)\` \\|\\r?$`, 'm').exec(report)![1];
        expect(w.out).toContain(`${label.padEnd(12)}  ${line}`);
      }
      expect(w.verbs).toEqual(['install', 'check']);
    }
    expect(report).toContain('(a new file: {"modelProvider": "gemini"})');
  });

  it('a sign-in that cannot be told goes on to the test task, so a key in a variable is no loop', async () => {
    const w = setup({ clients: { claude: client('unknown'), codex: NONE, antigravity: NONE } });
    expect(await w.approve()).toBe(0);
    expect(w.text()).toContain('the test task shows if it is signed in');
  });
});

describe('our key line', () => {
  it('is put there with the user\'s own SSH sign-in, held to the approved identity', async () => {
    const w = setup();
    Object.assign(w, { letIn: false, ownSsh: true });
    expect(await w.approve()).toBe(0);
    expect(w.own.input).toBe(`${w.link().line}\n`);
    for (const o of ['StrictHostKeyChecking=yes', 'UserKnownHostsFile=known_hosts', 'GlobalKnownHostsFile=known_hosts', 'HostKeyAlias=ravenseat-machine', 'BatchMode=yes', 'ControlPath=none', 'ForwardAgent=no'])
      expect(w.own.args[w.own.args.indexOf(o) - 1], o).toBe('-o');
    expect(w.own.args.at(-2)).toBe(TARGET);
    expect(w.calls.find((c: Any) => c.args === w.own.args).opts).toMatchObject({ cwd: w.dir, shell: false, windowsHide: true });
  });

  it('else is one line to paste, and add goes on from there', async () => {
    const w = setup();
    w.letIn = false;
    expect(await w.approve()).toBe(1);
    expect(w.out).toContain(`umask 077; mkdir -p ~/.ssh; printf '\\n%s\\n' '${w.link().line}' >> ~/.ssh/authorized_keys`);
    expect(w.verbs).toEqual([]);
    w.letIn = true; // pasted
    expect(await w.add()).toBe(0); // no fingerprint again: it is stored
  });
});

describe('acceptance 3: the test task', () => {
  it('a machine is ready only after the test task came home through a dropped connection', async () => {
    const w = setup();
    const at: Any = {};
    const { bringHome } = w.deps;
    w.deps.bringHome = async (o: Any) => {
      at.home = readyOf(w.link());
      return bringHome(o);
    };
    expect(await w.approve()).toBe(0);
    expect(w.verbs).toEqual(['install', 'check', 'clean', 'prepare', 'start', 'read', 'state', 'read', 'clean']);
    expect(w.from).toEqual([0, 5]); // the second one goes on where the cut was
    expect(w.waits).toBe(1);
    expect(at.home).toBeNull();
    expect(readyOf(w.link())).toEqual({ at: expect.any(String), clients: ['claude'] });
    expect(w.home_).toMatchObject({ sentSha: BASE, runId: 'setup-claude', remoteBranch: w.order.branch });
    expect(w.order).toMatchObject({ base: BASE, program: 'claude', project: 'ravenseat-setup' });
    const push = w.git.find((g: Any) => g.args[0] === 'push');
    expect(push.args.at(-1)).toBe(`HEAD:refs/heads/${w.order.branch}`);
    expect(push.env.GIT_SSH_COMMAND).toContain('machines/mac-mini/config');
    expect(fs.existsSync(w.home_.worktree)).toBe(false);
    const said = w.out.findIndex((l: string) => /one very small model call with that machine's own login/.test(l));
    expect(said).toBeGreaterThan(0);
    expect(w.out.slice(said + 1)).toEqual(['It started, survived a dropped connection and came home.', 'mac-mini is ready for tasks with Claude Code.', 'Next: ravenseat start <id> --machine mac-mini', 'It runs one task at a time. For more: ravenseat machines limit mac-mini <number>']);
  });

  it('a second add does not pay for a client that is proved, tries a new one, and drops one that is gone', async () => {
    const w = setup();
    await w.approve();
    w.verbs.length = 0;
    expect(await w.add()).toBe(0);
    expect(w.verbs).toEqual(['install', 'check']);
    expect(w.out.slice(0, 2)).toEqual(FACTS);
    w.there.check.clients = { claude: NONE, codex: client(), antigravity: NONE };
    w.reads = 0;
    expect(await w.add()).toBe(0);
    expect(readyOf(w.link())!.clients).toEqual(['codex']);
    w.there.check.clients = { claude: NONE, codex: client('no'), antigravity: NONE };
    expect(await w.add()).toBe(1);
    expect(readyOf(w.link())).toBeNull();
  });

  it('keeps what the check found of each client, also when no client is ready, and only our own words of it', async () => {
    const w = setup({ clients: { claude: client('no'), codex: NONE, antigravity: { found: 'yes', signed_in: 'x\n<b>' }, other: client() } });
    w.deps.git = async () => ({ code: 1, out: '', err: 'no' });
    expect(checkedOf({ dir: w.dir })).toBeNull();
    expect(await w.approve()).toBe(1);
    expect(checkedOf(w.link())).toEqual({
      at: expect.any(String),
      clients: { claude: { found: 'yes', signed_in: 'no' }, codex: { found: 'no', signed_in: 'unknown' }, antigravity: { found: 'yes', signed_in: 'unknown' } },
    });
  });

  it('a short loss of contact after the cut is tried again, a long one is not ready', async () => {
    const w = setup();
    let n = 0;
    const gone = { code: 255, err: 'ssh: connect: Connection timed out' };
    w.there.state = () => (n++ < 2 ? gone : lines({ ok: true, state: { status: 'running' } }));
    expect(await w.approve()).toBe(0);
    const w2 = setup();
    w2.there.state = gone;
    expect(await w2.approve()).toBe(1);
    expect(w2.text()).toMatch(/wake it/);
  });

  it('losses with a contact in between do not add up', async () => {
    const w = setup();
    const gone = { code: 255, err: 'ssh: connect: Connection timed out' };
    const states = [gone, lines({ ok: true, state: { status: 'running' } })];
    w.there.state = () => states.shift();
    // The first read is cut by us. Then: lost, a piece and lost, lost, a piece and lost, the end.
    const reads = [{ ...lines(data('a', 5)), hang: true }, gone, { ...lines(data('b', 6)), code: 255 }, gone, { ...lines(data('c', 7)), code: 255 }, lines({ ok: true, end: true, next: 7, state: DONE })];
    w.there.read = () => reads.shift();
    expect(await w.approve(), w.text()).toBe(0);
    expect(w.from).toEqual([0, 5, 5, 6, 6, 7]);
  });

  it('a test task that is not done in time is stopped, and the machine is not ready', async () => {
    const w = setup();
    let clock = 0;
    w.deps.now = () => clock;
    w.there.read = () => {
      if (!w.reads++) return { ...lines(data('start', 5)), hang: true };
      clock += 5 * 60_000;
      return { code: 255, err: 'ssh: connect: Connection timed out' };
    };
    const cleans = [{ ok: true, removed: true }, { ok: false, code: 'running', why: 'still going' }, { ok: true, removed: true }];
    w.there.clean = () => lines(cleans.shift()!);
    expect(await w.approve()).toBe(1);
    expect(w.text()).toContain('The test task was not done after 5 minutes, so it was stopped. Run add again');
    expect(w.verbs.slice(-5)).toEqual(['state', 'read', 'clean', 'stop', 'clean']);
    expect(readyOf(w.link())).toBeNull();
  });

  it.each([
    ['claude', 'claude', ['-p', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose']],
    ['codex', 'codex', ['exec', '--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy=never', '-']], // - : the mission is on stdin
    ['antigravity', 'agy', ['--dangerously-skip-permissions', '--output-format', 'stream-json', '-p', expect.stringContaining('sh test-task.sh')]],
  ])('%s is started with full access and gets the mission', async (id, program, args) => {
    const w = setup({ clients: { claude: NONE, codex: NONE, antigravity: NONE, [id]: client() } });
    expect(await w.approve()).toBe(0);
    expect(w.order).toMatchObject({ program, args, mission: expect.stringContaining('sh test-task.sh') });
    if (id === 'antigravity') expect(w.order.args.at(-1)).toBe(w.order.mission);
  });

  it('a test run that an add left behind is stopped and removed first', async () => {
    const w = setup();
    let n = 0;
    w.there.clean = () => lines(n++ ? { ok: true, removed: true } : { ok: false, code: 'running', why: 'this run is still going: stop it first' });
    expect(await w.approve()).toBe(0);
    expect(w.verbs.slice(2, 6)).toEqual(['clean', 'stop', 'clean', 'prepare']);
  });

  it('signs of a normal account give a note, and never stop the setup', async () => {
    for (const change of [{ signs: { ssh_keys: 'yes', github_login: 'no' } }, { signs: { ssh_keys: 'no', github_login: 'yes' } }, { account: 'ola-here' }]) {
      const w = setup(change);
      expect(await w.approve()).toBe(0);
      expect(w.text()).toMatch(/looks like your normal account.*separate account/);
    }
    const w = setup();
    await w.approve();
    expect(w.text()).not.toContain('NOTE');
  });
});

describe('a Windows machine (MACH-WIN-1)', () => {
  const windows = (change: object = {}) => {
    const w = setup({ platform: 'win32', path: 'C:\\Windows\\system32', ...change });
    w.banner = 'debug1: Remote protocol version 2.0, remote software version OpenSSH_for_Windows_9.5\r\n';
    return w;
  };
  const commands = (w: Any) => w.calls.filter((c: Any) => c.program === 'ssh').map((c: Any) => c.args.at(-1));

  it('is accepted with the same command: the fingerprint file of Windows, a test task without sh, and ready', async () => {
    const w = windows();
    expect(await w.add()).toBe(1);
    expect(w.out).toContain('Compare it with what this command shows on that machine itself: ssh-keygen -lf C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub');
    const files: string[] = [];
    const { git } = w.deps;
    w.deps.git = async (cwd: string, args: string[], env: object) => {
      if (args[0] === 'add') files.push(args[1], fs.readFileSync(path.join(cwd, args[1]), 'utf8'));
      return git(cwd, args, env);
    };
    expect(await w.approve(), w.text()).toBe(0);
    expect(w.link().system).toBe('windows');
    expect(w.out.slice(-3)[0]).toBe('mac-mini is ready for tasks with Claude Code.');
    expect(files[0]).toBe('test-task.cjs');
    expect(() => new vm.Script(files[1])).not.toThrow(); // read, not run
    expect(w.order.mission).toContain('exactly this one command, in the foreground, and wait until it ends (about 25 seconds): node test-task.cjs\n');
    for (const c of commands(w).slice(2)) expect(c).toMatch(/^cmd \/c "set RVS_SSH=1& cd \/d %USERPROFILE%& [^"]*"$/); // no text for sh
  });

  it('Antigravity gets the mission for Windows in its arguments too', async () => {
    const w = windows({ clients: { claude: NONE, codex: NONE, antigravity: client() } });
    expect(await w.approve(), w.text()).toBe(0);
    expect(w.order.args.at(-1)).toBe(w.order.mission);
    expect(w.order.mission).toContain('node test-task.cjs');
  });

  it('our key is not let in: the file for an administrator is named with its strict rights, and the one for another account', async () => {
    const w = windows();
    w.letIn = false;
    expect(await w.approve()).toBe(1);
    const { line } = w.link();
    const admin = w.out.findIndex((l: string) => l.startsWith('ola is an administrator there'));
    expect(w.out[admin]).toContain('Run as administrator');
    expect(w.out[admin + 1]).toBe(
      ['$f = "$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content -Path $f -Value ', "'', '", line, "'; icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'"].join(''),
    );
    expect(w.out[admin + 2]).toContain('ola is not an administrator');
    expect(w.out[admin + 3]).toContain(`"$HOME\\.ssh\\authorized_keys" -Value '', '${line}'`);
    expect(w.text()).not.toMatch(/umask|chmod|undefined/);
    expect(w.own.args.at(-1)).toBe('cmd /c "set RVS_SSH=1& cd /d %USERPROFILE%& node -"');
    expect(w.own.input).toContain(line);
    w.letIn = true; // pasted
    expect(await w.add()).toBe(0);
  });

  const cases: [string, (w: Any) => void, RegExp][] = [
    ['the task ends with the connection', (w) => (w.there.state = { ok: true, state: { status: 'ended', reason: 'crashed', tip: BASE } }), /ended when the connection dropped, so a task would too\. .*as administrator on that PC: .*Start-Service winmgmt\. .*allow node\.exe/],
    ['the task cannot be started outside the session', (w) => (w.there.start = { ok: false, code: 'outside', why: 'the task could not be started outside the SSH session: Start-Service winmgmt' }), /^the task could not be started outside the SSH session: Start-Service winmgmt$/],
    ['no node', (w) => (w.there.install = { out: 'RVS1-PATH C:\\Windows\r\nRVS1-NO-NODE\r\n', code: 1 }), /^node was not found over SSH\. Path there: C:\\Windows\. .*Environment Variables.*Restart-Service sshd/],
    ['no client', (w) => (w.there.check.clients = { claude: NONE, codex: NONE, antigravity: NONE }), /^A client .* was not found over SSH\. Path there: C:\\Windows\\system32\. .*Restart-Service sshd/],
    ['no git', (w) => (w.there.check.git = null), /^git +was not found.*winget install --id Git\.Git -e/],
    ['not signed in', (w) => (w.there.check.clients = { claude: NONE, codex: NONE, antigravity: client('no') }), /^Antigravity +Antigravity is not signed in over SSH\. .*GEMINI_API_KEY as an environment variable of that user in Windows/],
  ];
  it.each(cases)('%s: one line that says what to do there', async (_name, change, line) => {
    const w = windows();
    change(w);
    expect(await w.approve()).toBe(1);
    expect(w.out.filter((l: string) => line.test(l)), w.text()).toHaveLength(1);
    expect(w.text()).not.toMatch(/is ready|undefined|zshrc|loginctl|Secret Service|sudo/);
  });

  it('no SSH server: how to turn it on in Windows is named, also when nothing answers', async () => {
    for (const why of ['Connection refused', 'Connection timed out']) {
      const w = windows();
      w.down = `ssh: connect to host 192.0.2.20 port 22: ${why}`;
      expect(await w.approve()).toBe(1);
      expect(w.text()).toContain('Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Set-Service sshd -StartupType Automatic; Start-Service sshd');
    }
  });
});

describe('acceptance 4: no terminal', () => {
  it('add never waits for input when there is no terminal', async () => {
    const w = setup();
    const stdin = process.stdin.listenerCount('data') + process.stdin.listenerCount('readable');
    await w.add();
    w.letIn = false;
    await w.approve();
    expect(process.stdin.listenerCount('data') + process.stdin.listenerCount('readable')).toBe(stdin);
    for (const c of w.calls) expect(c.opts.stdio[0], c.program).toBe('pipe'); // ssh cannot ask in our terminal either
    expect(w.own.args).toContain('BatchMode=yes');
    for (const file of ['setup.mjs', 'ssh.mjs', 'index.mjs']) expect(fs.readFileSync(path.join(FOLDER, file), 'utf8'), file).not.toMatch(/process\.stdin|readline|\/dev\/tty/);
  });
});

describe('acceptance 5: the plugin', () => {
  const load = (files: Record<string, Any>) => async (name: string) => files[name] ?? null;

  it('is found, enabled and lists its commands as the other shipped folders do, and it asks for no power', () => {
    const p = HC.folderSamples().find((s: Any) => s.name === 'machines');
    expect(p).toBeTruthy();
    const manifest = JSON.parse(fs.readFileSync(path.join(FOLDER, 'ravenseat-plugin.json'), 'utf8'));
    expect(manifest.wants).toBeUndefined();
    expect(manifest.commands.map((c: Any) => c.name)).toEqual(['add', 'list', 'remove', 'status', 'stop', 'sync', 'limit']);
    expect([...manifest.needs].sort()).toEqual(['commands', 'decide', 'events.all', 'pages', 'panels', 'poll']);
    const root = temp();
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}\n');
    const on = HC.enableSample('machines', { root, configFile, env: {} });
    expect(on.code, on.lines.join('\n')).toBe(0);
    for (const file of ['setup.mjs', 'machines.html']) expect(fs.existsSync(path.join(root, '.ravenseat', 'hooks', 'machines', file)), file).toBe(true);
    expect(fs.readFileSync(configFile, 'utf8')).not.toContain('"may"');
  });

  it('each command goes to its file, and one that is not there yet gives one line', async () => {
    const err: string[] = [];
    const file = Object.fromEntries(['add', 'list', 'remove', 'status', 'stop', 'sync'].map((c) => [c, async (args: string[]) => (args[0] === 'x' ? 7 : 8)]));
    for (const c of ['add', 'list', 'remove']) expect(await main([c, 'x'], { load: load({ 'setup.mjs': file }) })).toBe(7);
    for (const c of ['status', 'stop', 'sync']) {
      expect(await main([c, 'x'], { load: load({ 'control.mjs': file }) })).toBe(7);
      expect(await main([c], { load: load({}), err: (l) => err.push(l) })).toBe(1);
    }
    expect(err).toHaveLength(3);
    expect(err[0]).toMatch(/^machines: this version cannot run "status" yet/);
    expect(await main(['toString'], { load: load({}), err: () => {} })).toBe(2);
  });

  it('a launch goes to launch.mjs, and the timer to a quiet sync with the cursor printed here', async () => {
    const said: string[] = [];
    const o = (files: Record<string, Any>, event?: string) => ({ env: event ? { RAVENSEAT_HOOK_EVENT: event } : {}, load: load(files), out: (l: string) => said.push(l), err: (l: string) => said.push(l) });
    expect(await main([], o({ 'launch.mjs': { launch: async () => 0 } }, 'launch'))).toBe(0);
    expect(await main([], o({}, 'launch'))).toBe(1);
    expect(said.splice(0)).toEqual([expect.stringMatching(/cannot start a task on another machine yet/)]);
    let got: Any;
    expect(await main([], o({ 'control.mjs': { sync: async (...a: Any[]) => ((got = a), 0) } }))).toBe(0);
    expect(got).toEqual([[], { quiet: true }]);
    expect(said.splice(0)).toEqual(['{"cursor":0}']);
    expect(await main([], o({}))).toBe(0);
    expect(await main([], o({ 'control.mjs': { sync: async () => 1 } }))).toBe(1);
    expect(said).toEqual(['{"cursor":0}']);
  });
});

describe('list and remove', () => {
  it('list says what is ready, and asks no machine', async () => {
    const w = setup();
    await list([], w.deps);
    expect(w.out).toEqual(['No machine is added. Add one: ravenseat machines add <name> <user@host>']);
    await w.approve();
    const calls = w.calls.length;
    w.out.length = 0;
    await list([], w.deps);
    expect(w.out).toEqual([`mac-mini  ${TARGET}  ready (Claude Code)`]);
    fs.writeFileSync(path.join(w.dir, 'machine.json'), '{');
    w.out.length = 0;
    await list([], w.deps);
    expect(w.out[0]).toMatch(/^mac-mini {2}The settings of mac-mini are damaged/);
    expect(w.calls).toHaveLength(calls);
  });

  it('remove takes everything away on both sides', async () => {
    const w = setup();
    await w.approve();
    w.verbs.length = 0;
    expect(await w.remove()).toBe(0);
    expect(w.verbs).toEqual(['uninstall', 'dropKey']);
    expect(w.out).toEqual(['mac-mini is removed, there and here.']);
    expect(fs.existsSync(w.dir)).toBe(false);
    expect(await w.remove()).toBe(1);
    expect(w.text()).toContain('There is no machine named mac-mini');
  });

  it('remove is refused while a task runs there or its work is not home, and names sync', async () => {
    const w = setup();
    await w.approve();
    w.verbs.length = 0;
    fs.writeFileSync(path.join(w.dir, 'run.json'), '{}');
    expect(await w.remove()).toBe(1);
    expect(w.text()).toMatch(/Nothing was removed\. First: ravenseat machines sync/);
    expect(w.verbs).toEqual([]);
    fs.renameSync(path.join(w.dir, 'run.json'), path.join(w.dir, 'run-2.json')); // one of more
    expect(await w.remove()).toBe(1);
    expect(w.verbs).toEqual([]);
    fs.rmSync(path.join(w.dir, 'run-2.json'));
    w.there.uninstall = { ok: false, code: 'running', why: 'A-1-a1 is still going: stop it first' };
    expect(await w.remove()).toBe(1);
    expect(w.verbs).toEqual(['uninstall']); // it does not stop a real task
    expect(w.text()).toMatch(/A task runs on mac-mini: A-1-a1\. Nothing was removed\. To stop it there: ravenseat machines stop A-1-a1 --machine mac-mini\./);
    expect(w.link()).toBeTruthy();
  });

  it('after run.json was deleted here: the command that remove names stops the run, and then remove names its work and goes through', async () => {
    const w = setup();
    await w.approve();
    const state = { status: 'ended', reason: 'stopped', base: BASE, tip: TIP, uncommitted: false };
    let going = true;
    w.there.stop = () => lines({ ok: true, stopped: (going = false) || true, state });
    const removedWith: string[][] = [];
    w.there.uninstall = (input: string) => {
      const { known = [] } = JSON.parse(input);
      if (going) return lines({ ok: false, code: 'running', why: 'A-1-a1 is still going: stop it first' });
      if (!known.includes('A-1-a1')) return lines({ ok: false, code: 'left', why: 'there are runs here with work in them', runs: [{ run: 'A-1-a1', state }, { run: 'setup-claude', state }] });
      removedWith.push([...w.out]);
      return lines({ ok: true, removed: true });
    };
    expect(await w.remove()).toBe(1);
    const [, command] = /ravenseat machines stop (\S+ --machine [a-z-]+)/.exec(w.text())!;

    const said: string[] = [];
    const linkOf = (name: string) => ({ name, link: w.link(), run: (verb: string, id: string, input: object, o: object) => run(w.link(), verb, id, input, { start: w.deps.start, ...o }) });
    const cli = process.env.RAVENSEAT_CLI;
    process.env.RAVENSEAT_CLI = fileURLToPath(new URL('../../../../plugin/scripts/orchestrator/queue.mjs', import.meta.url));
    try {
      expect(await stop(command.split(' '), { home: w.home, root: w.home, linkOf, print: (t: string) => said.push(t) })).toBe(0);
    } finally {
      if (cli === undefined) delete process.env.RAVENSEAT_CLI;
      else process.env.RAVENSEAT_CLI = cli;
    }
    expect(said[0]).toContain('Left there: its commits (NOT on a branch here)');

    expect(await w.remove()).toBe(0);
    const named = 'A-1-a1 on mac-mini has ended (stopped), and is deleted with our folder there: its commits (NOT on a branch here), its report and its log.';
    expect(removedWith).toEqual([[named]]); // said before it was deleted, and nothing about a test run of our own
    expect(w.out).toEqual([named, 'mac-mini is removed, there and here.']);
  });

  it('remove says that the disk there is full, and removes nothing', async () => {
    const w = setup();
    await w.approve();
    w.there.uninstall = { ok: false, code: 'disk-full', why: 'the disk there is full, so the end of A-1-a1 cannot be written' };
    expect(await w.remove()).toBe(1);
    expect(w.text()).toBe('On mac-mini: the disk there is full, so the end of A-1-a1 cannot be written. Nothing was removed.');
    expect(w.link()).toBeTruthy();
  });

  it('remove stops a test run that an add left behind', async () => {
    const w = setup();
    await w.approve();
    let n = 0;
    w.there.uninstall = () => lines(n++ ? { ok: true } : { ok: false, code: 'running', why: 'setup-claude is still going: stop it first' });
    expect(await w.remove()).toBe(0);
    expect(w.verbs.slice(-4)).toEqual(['uninstall', 'stop', 'uninstall', 'dropKey']);
  });

  it('a machine that cannot be reached is removed here, and what is left there is named', async () => {
    const w = setup();
    await w.approve();
    const { line, main: id } = w.link();
    w.down = 'ssh: connect to host 192.0.2.20 port 22: Connection timed out';
    expect(await w.remove()).toBe(1);
    expect(fs.existsSync(w.dir)).toBe(false);
    expect(w.text()).toContain(`~/.ravenseat-worker/${id}`);
    expect(w.text()).toContain(line);
  });

  const NO_WORKER = { code: 1, err: "Error: Cannot find module '/home/agent/.ravenseat-worker/x/worker.mjs'" };

  it('a worker that is gone there already, with our key line removed, counts as removed', async () => {
    const w = setup();
    await w.approve();
    const { main: id } = w.link();
    w.there.uninstall = NO_WORKER;
    expect(await w.remove()).toBe(0);
    expect(w.out).toEqual([`mac-mini is removed, there and here. Our script was gone there already. If this folder is still there, delete it: ~/.ravenseat-worker/${id}`]);
    expect(fs.existsSync(w.dir)).toBe(false);
  });

  it.each<[string, (w: Any) => void, boolean]>([
    ['another identity', (w) => (w.down = 'Host key verification failed.'), true],
    ['our key is not let in', (w) => (w.letIn = false), true],
    ['our line is in another file', (w) => (w.there.dropKey = { ok: true, removed: 0 }), false],
    ['no worker, and our line is in another file', (w) => Object.assign(w.there, { uninstall: NO_WORKER, dropKey: { ok: true, removed: 0 } }), false],
  ])('%s: removed here, exit code 1, and what is left there is named', async (_name, change, folder) => {
    const w = setup();
    await w.approve();
    const { line, main: id } = w.link();
    change(w);
    expect(await w.remove()).toBe(1);
    expect(fs.existsSync(w.dir)).toBe(false);
    expect(w.text()).toContain(line);
    expect(w.text().includes(`~/.ravenseat-worker/${id}`)).toBe(folder);
  });

  it('wrong arguments to remove give the usage, and no call', async () => {
    const w = setup();
    for (const args of [[], ['a', 'b'], ['--all']]) expect(await remove(args, w.deps), args.join(' ')).toBe(2);
    expect(w.calls).toEqual([]);
  });

  it('a folder that cannot be deleted there keeps our way in', async () => {
    const w = setup();
    await w.approve();
    w.there.uninstall = { ok: false, code: 'failed', why: 'EACCES: permission denied' };
    expect(await w.remove()).toBe(1);
    expect(w.text()).toMatch(/could not be removed: EACCES.*by hand/);
    expect(w.link()).toBeTruthy();
  });
});
