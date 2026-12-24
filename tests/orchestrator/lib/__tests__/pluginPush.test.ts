// =============================================================
// pluginPush.test.ts: the powers push-override and push-force of a plugin (lib/pluginPush.js, PLUGIN-PUSH-1). A unit test:
// the git here is a stub that keeps what it was asked. The same rules with the real git and a local bare remote are in
// autoPushRun.test.ts (PLUGIN-PUSH-1 at its end): acceptance 1 (one check there, each of them here), 2, 3 and 5.
//
// Locks: (0) each check refuses the power push, and push-override pushes; (1) all does not give push-force, and push-override does not either; (2) a forced push or a delete logs the old
// commit before it runs, and does not run when that cannot be logged; (3) Claude and a track agent are refused as before,
// and a track's worktree gets no power, whatever its own config says; (4) the failure paths: no power, the remote says no
// (one try), another push holds the lock; (5) the terminal dialogs do not give push-force on a plain Enter; (6) the config and
// the data folder are the main folder's own, whatever QUEUE_CONFIG, QUEUE_FOLDER and QUEUE_ROOT say.
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hooksMain } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const UP = require(`${LIB}/userHookPowers.js`);
const UH = require(`${LIB}/userHooks.js`);
const PG = require(`${LIB}/pushGuard.js`);
const QL = require(`${LIB}/queueLock.js`);
const PP = require(`${LIB}/pluginPush.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const tempDir = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugpush-')));
  temps.push(dir);
  return dir;
};

/** The commit the stub says the remote branch had. */
const OLD = 'a'.repeat(40);

/** A project folder whose plugin `bot` has the powers in may, and a git that is only a stub. at: the project's folder. */
function project(may: string[], { at = 'repo' } = {}) {
  const dir = tempDir();
  const root = path.join(dir, at);
  const folder = path.join(root, 'data');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(folder);
  const p: Any = { root, folder, ran: [], envs: [], old: OLD, pushed: { exit: 0, stderr: '' } };
  p.allow = (words: string[]) =>
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', remote: 'origin', dataFolder: 'data', hooks: { 'after.merge': [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], may: words }] } }));
  p.allow(may);
  p.rows = () => {
    const file = path.join(folder, UH.LOG_FILE);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  p.pushes = () => p.ran.filter((argv: string[]) => argv[1] === 'push').map((argv: string[]) => argv.slice(1).join(' '));
  const direct = {
    cwd: root,
    env: {},
    run: async ({ argv, env }: { argv: string[]; env: Any }) => {
      p.ran.push(argv);
      p.envs.push(env);
      const ok = { exit: 0, timedOut: false, refused: null, stdout: '', stderr: '' };
      if (argv[1] === 'for-each-ref') return { ...ok, stdout: p.old ? `${p.old} ${argv.at(-1)}\n` : '' };
      if (argv[1] !== 'push') return ok;
      p.before = p.rows();
      p.atPush?.();
      return { ...ok, ...p.pushed };
    },
  };
  /** The plugin answers `answer`. more: options of applyAll; direct: those of the push itself. */
  p.ask = async (answer: Any, { event = 'after.merge', entry = {}, direct: more = {}, ...rest }: Any = {}) => {
    const r = await UP.applyAll(event, [{ entry: { name: 'bot', plugin: 'bot', may, ...entry }, stdout: typeof answer === 'string' ? answer : JSON.stringify(answer) }], { root, folder, cfg: { baseBranch: 'main', remote: 'origin' }, direct: { ...direct, ...more }, ...rest });
    return { ...r, text: r.lines.join('\n') };
  };
  return p;
}
const override = (v: Any = { branch: 'main' }) => ({ 'push-override': v });
const force = (v: Any = { branch: 'main' }) => ({ 'push-force': v });

const MIG = { pushCommand: null, environmentFile: null, allowedEnvironment: [] };
const guard = (context: object) => (command: string) => PG.assess(command, { baseBranch: 'main', migrations: MIG, deployCommands: [], mainSession: true, ...context });

describe('what git is asked', () => {
  it.each([
    ['push-override', override(), 'push --no-follow-tags --recurse-submodules=no -- origin refs/heads/main:refs/heads/main'],
    ['push-override', override({ tag: 'v1' }), 'push --no-follow-tags --recurse-submodules=no -- origin refs/tags/v1:refs/tags/v1'],
    ['push-force', force(), `push --no-follow-tags --recurse-submodules=no --force-with-lease=refs/heads/main:${OLD} -- origin refs/heads/main:refs/heads/main`],
    ['push-force', force({ delete: 'x' }), `push --no-follow-tags --recurse-submodules=no --force-with-lease=refs/heads/x:${OLD} -- origin :refs/heads/x`],
  ])('%s %j', async (word, answer, argv) => {
    const p = project([word]);
    expect((await p.ask(answer)).changed).toBe(1);
    expect(p.pushes()).toEqual([argv]);
  });

  it('a forced push of a branch with no known old commit: only when the remote has none either, and the row says so', async () => {
    const p = project(['push-force']);
    p.old = null;
    expect((await p.ask(force({ branch: 'x' }))).changed).toBe(1);
    expect(p.pushes()).toEqual(['push --no-follow-tags --recurse-submodules=no --force-with-lease=refs/heads/x: -- origin refs/heads/x:refs/heads/x']);
    expect(p.before[0].detail).toMatch(/no old commit is known for x on origin/);
  });

  it('one answer with both words: the plain push first, then the forced one, with rows for each', async () => {
    const p = project(['push-override', 'push-force']);
    expect((await p.ask({ ...force({ branch: 'b' }), ...override({ branch: 'a' }) })).changed).toBe(2);
    expect(p.pushes().map((l: string) => l.split(' ').at(-1))).toEqual(['refs/heads/a:refs/heads/a', 'refs/heads/b:refs/heads/b']);
    expect(p.rows().map((r: Any) => `${r.power} ${r.result}`)).toEqual(['push-override power', 'push-force power-started', 'push-force power']);
  });

  it('readAsk: a name of 200 characters at most, on one line', () => {
    const at = (name: string) => PP.readAsk('push-override', { branch: name }).ask;
    expect(at('b'.repeat(200))).toEqual({ what: 'branch', name: 'b'.repeat(200) });
    for (const bad of ['b'.repeat(201), 'a\nb', 'a\n', '\na', 'a\u0007b', 'a\u0085b']) expect(at(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('acceptance 1: each check refuses the power push, and push-override pushes', () => {
  it.each([
    ['your word', { ownerPushQuestion: () => 'goes only on your word' }, /only on your word/],
    ['the minimum of tasks, the red base and the full gate', { batchQuestion: () => 'the base is red' }, /the base is red/],
    ['push-check', { pushVerdict: () => 'push-check says BLOCKED' }, /push-check says BLOCKED/],
    ['the secret scan', { secretQuestion: () => 'Possible secret: a.js:1' }, /Possible secret/],
    ['private files', { trackingDeny: () => 'a private path is tracked' }, /a private path/],
    ['the missing controls', { controlsQuestion: () => 'this project has no CI' }, /has no CI/],
  ])('%s', async (_name, context, why) => {
    const p = project(['push', 'push-override']);
    expect((await p.ask({ push: true }, { decide: guard(context) })).text).toMatch(why);
    expect(p.ran).toEqual([]);
    expect((await p.ask(override(), { decide: guard(context) })).changed).toBe(1);
    expect(p.pushes()).toHaveLength(1);
  });
});

describe('acceptance 2: all does not give push-force, and no other word does', () => {
  it.each([[['all']], [['push-override']], [['push', 'queue', 'all', 'push-override']]])('%j', async (may) => {
    const p = project(may);
    for (const ask of [{ branch: 'main' }, { delete: 'main' }]) expect((await p.ask(force(ask))).text).toMatch(/its may list has no "push-force"/);
    expect(p.ran).toEqual([]);
    // A caller that says it has the power gets nothing either: the config is read.
    expect((await p.ask(force(), { entry: { may: ['push-force'] } })).text).toMatch(/its may list has no "push-force"/);
    expect(p.ran).toEqual([]);
  });
});

describe('acceptance 3: a forced push logs the old commit before it runs', () => {
  it.each([[{ branch: 'main' }], [{ delete: 'main' }]])('%j', async (ask) => {
    const p = project(['push-force']);
    await p.ask(force(ask));
    expect(p.before).toHaveLength(1);
    expect(p.before[0]).toMatchObject({ power: 'push-force', by: 'hook:bot', result: 'power-started' });
    expect(p.before[0].detail).toContain(OLD);
    expect(p.rows().map((r: Any) => r.result)).toEqual(['power-started', 'power']);
  });

  it('a row that cannot be written stops the push', async () => {
    const p = project(['push-force']);
    expect((await p.ask(force(), { log: () => false })).text).toMatch(/could not be logged/);
    expect(p.pushes()).toEqual([]);
  });

  it('a row that was stored without the old commit stops the push', async () => {
    const p = project(['push-force']);
    const { cleanNote } = UH;
    UH.cleanNote = () => '(note withheld)';
    try {
      expect((await p.ask(force())).text).toMatch(/could not be logged/);
    } finally {
      UH.cleanNote = cleanNote;
    }
    expect(p.pushes()).toEqual([]);
  });
});

describe('acceptance 4: Claude and a track agent are refused as before', () => {
  it.each(['git push --force origin main', 'git push --force-with-lease origin main', 'git push origin --delete old', 'git push origin feature/x', 'git push origin v1'])('%s', (line) => {
    expect(guard({})(line), 'the main session').toMatchObject({ decision: expect.stringMatching(/^(deny|ask)$/) });
    expect(guard({ mainSession: false, agentType: 'ravenseat:track' })(line), 'a track agent').toMatchObject({ decision: 'deny' });
  });

  it('the guard gives a caller that names a plugin nothing', () => {
    for (const lead of ['RAVENSEAT_PLUGIN=bot ', 'RAVENSEAT_PLUGIN=bot RAVENSEAT_HOOK_EVENT=after.merge '])
      expect(guard({ mainSession: false, agentType: 'ravenseat:track' })(`${lead}git push --force origin main`)).toMatchObject({ decision: 'deny' });
  });

  it('a track worktree gets no power, also when its own config gives it', async () => {
    const p = project(['push-override', 'push-force'], { at: '.claude/worktrees/agent-1' });
    for (const ask of [override(), force()]) expect((await p.ask(ask)).text).toMatch(/track worktree/);
    // Started from a worktree, for the main folder.
    const main = project(['push-override']);
    expect((await main.ask(override(), { direct: { cwd: p.root } })).text).toMatch(/track worktree/);
    expect([...p.ran, ...main.ran]).toEqual([]);
  });

  it('a linked worktree in any folder gets no power: its .git is a file with a gitdir; a submodule has one too and is none', async () => {
    const p = project(['push-override', 'push-force']);
    const linked = (gitdir: string) => {
      const at = path.join(p.root, '.git', gitdir);
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'commondir'), '../..\n');
      const folder = tempDir();
      fs.writeFileSync(path.join(folder, '.git'), `gitdir: ${at}\n`);
      return folder;
    };
    const wt = linked('worktrees/one');
    for (const ask of [override(), force()]) {
      expect((await p.ask(ask, { root: wt })).text, 'for the worktree').toMatch(/track worktree/);
      expect((await p.ask(ask, { direct: { cwd: wt } })).text, 'started in the worktree').toMatch(/track worktree/);
    }
    expect(p.ran).toEqual([]);
    expect((await p.ask(override(), { direct: { cwd: linked('modules/one') } })).changed).toBe(1);
  });

  it('the power is read from the main folder\'s config, not from what the caller says', async () => {
    const p = project(['push-override']);
    p.allow(['push']);
    expect((await p.ask(override())).text).toMatch(/its may list has no "push-override"/);
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), '{ broken');
    expect((await p.ask(override())).text).toMatch(/cannot be read/);
    expect(p.ran).toEqual([]);
  });
});

describe('the config and the data folder are the main folder\'s own', () => {
  const NAMES = ['QUEUE_CONFIG', 'QUEUE_FOLDER', 'QUEUE_ROOT'];
  const before = NAMES.map((name) => [name, process.env[name]] as const);
  afterEach(() => {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  const POWERFUL = JSON.stringify({ baseBranch: 'main', remote: 'elsewhere', dataFolder: 'data', hooks: { 'after.merge': [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], may: ['push-override', 'push-force'] }] } });

  it('QUEUE_CONFIG: a config somewhere else gives no power', async () => {
    const p = project(['push']);
    const file = path.join(tempDir(), 'queue.config.json');
    fs.writeFileSync(file, POWERFUL);
    process.env.QUEUE_CONFIG = file;
    for (const ask of [override(), force()]) expect((await p.ask(ask, { entry: { may: ['push-override', 'push-force'] } })).text).toMatch(/its may list has no/);
    expect(p.ran).toEqual([]);
  });

  it('QUEUE_FOLDER: another data folder hides neither the pause, the lock nor the log', async () => {
    const p = project(['push-override']);
    const other = tempDir();
    process.env.QUEUE_FOLDER = other;
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    let looks = 0;
    await p.ask(override(), { folder: other, direct: { sleep: async () => void (++looks && QL.release(lock, held.me)) } });
    expect(looks, 'it waits for the lock of the main folder').toBe(1);
    expect(p.rows()).toHaveLength(1);
    fs.mkdirSync(path.join(p.folder, 'plugin-events'));
    fs.writeFileSync(path.join(p.folder, 'plugin-events', 'bot.paused'), JSON.stringify({ at: '2026-12-23T10:00:00.000Z', reason: 'too many commands' }));
    expect((await p.ask(override(), { folder: other })).text).toMatch(/it is paused/);
    expect(p.rows()).toHaveLength(2);
    expect(p.pushes()).toHaveLength(1);
  });

  it('GIT_DIR and the other names that move git or its config are not passed on, and the rest is', async () => {
    const p = project(['push-force']);
    const moved = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'git_dir'];
    const env = { ...Object.fromEntries(moved.map((k) => [k, 'fake-elsewhere'])), PATH: 'p', GIT_SSH_COMMAND: 'ssh -i k', GIT_ALLOW_PROTOCOL: 'file' };
    expect((await p.ask(force(), { direct: { env } })).changed).toBe(1);
    expect(p.envs.length).toBeGreaterThan(2);
    for (const e of p.envs) {
      expect(Object.values(e)).not.toContain('fake-elsewhere');
      expect(e).toMatchObject({ PATH: 'p', GIT_SSH_COMMAND: 'ssh -i k', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' });
    }
  });

  it('QUEUE_ROOT: a folder inside the project with a config of its own, and a folder outside git, give no power', async () => {
    const p = project(['push']);
    const inside = path.join(p.root, 'docs');
    const outside = tempDir();
    for (const [root, why] of [[inside, /its may list has no/], [outside, /not in a git repository/]] as const) {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'queue.config.json'), POWERFUL);
      process.env.QUEUE_ROOT = root;
      expect((await p.ask(override(), { root, entry: { may: ['push-override'] } })).text).toMatch(why);
    }
    expect(p.ran).toEqual([]);
  });
});

describe('failure paths', () => {
  it('a plugin without the power, a hook that is no plugin, and an event that is waited for', async () => {
    const p = project(['push']);
    expect((await p.ask(override())).text).toMatch(/its may list has no "push-override"/);
    expect((await p.ask(override(), { entry: { plugin: undefined, may: ['push-override'] } })).text).toMatch(/only a plugin/);
    expect((await p.ask(override(), { event: 'before.merge', entry: { may: ['push-override'] } })).text).toMatch(/read on after\.merge/);
    expect(p.ran).toEqual([]);
    expect(p.rows()).toHaveLength(3);
  });

  it('a plugin that is paused', async () => {
    const p = project(['push-override']);
    fs.mkdirSync(path.join(p.folder, 'plugin-events'));
    fs.writeFileSync(path.join(p.folder, 'plugin-events', 'bot.paused'), JSON.stringify({ at: '2026-12-23T10:00:00.000Z', reason: 'too many commands' }));
    expect((await p.ask(override())).text).toMatch(/it is paused \(too many commands\)/);
    expect(p.ran).toEqual([]);
  });

  it('an answer with the wrong shape is ignored with a line', async () => {
    const p = project(['push-override', 'push-force']);
    for (const bad of [true, 'main', {}, { branch: '' }, { branch: '-f' }, { branch: 7 }, { branch: 'a', tag: 'b' }, { delete: 'main' }, { branch: 'main', force: true }])
      expect((await p.ask(override(bad))).text, JSON.stringify(bad)).toMatch(/push-override must be/);
    for (const bad of [true, { tag: 'v1' }]) expect((await p.ask(force(bad))).text).toMatch(/push-force must be/);
    expect(p.ran).toEqual([]);
  });

  it('the remote says no: logged, and not tried again', async () => {
    const p = project(['push-override']);
    p.pushed = { exit: 1, stderr: 'To https://fake-user:fake-word@example.invalid/x.git\n ! [remote rejected] main -> main (protected branch)\n' };
    const r = await p.ask(override());
    expect(r.changed).toBe(0);
    expect(r.text).toMatch(/remote rejected.*protected branch/);
    expect(p.pushes()).toHaveLength(1);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ result: 'power-failed', power: 'push-override' });
    expect(JSON.stringify(p.rows())).not.toContain('fake-word');
  });

  it('another push is running: waits for the lock, and says so when it is never free', async () => {
    const p = project(['push-override']);
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    let looks = 0;
    await p.ask(override(), { direct: { sleep: async () => void (++looks === 3 && QL.release(lock, held.me)) } });
    expect(looks).toBe(3);
    expect(p.pushes()).toHaveLength(1);
    expect(QL.readState(lock), 'the lock is given back').toBeNull();

    QL.acquire(lock, { waitMs: 0 });
    let now = Date.now();
    const r = await p.ask(override(), { now: () => now, direct: { sleep: async () => void (now += 60_000) } });
    expect(r.text).toMatch(/another push .* 10 minutes/);
    expect(p.rows().at(-1).result).toBe('power-failed');
    expect(p.pushes()).toHaveLength(1);
  });

  it('the process that waits is ending: one line, no push and no more waiting', async () => {
    const p = project(['push-override']);
    QL.acquire(path.join(p.folder, '.pushLock'), { waitMs: 0 });
    let looks = 0;
    const r = await p.ask(override(), { ended: () => true, direct: { sleep: async () => void (looks += 1) } });
    expect(r.text).toMatch(/another push was running/);
    expect(looks).toBe(0);
    expect(p.rows().map((x: Any) => x.result)).toEqual(['power-failed']);
    expect(p.ran).toEqual([]);
  });

  it('at most one push of a plugin waits: the next one is refused with a line, and the place is free again after', async () => {
    const p = project(['push-override']);
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    let second: Any = null;
    const sleep = async () => {
      second ??= await p.ask(override({ branch: 'b' }), { direct: { sleep: async () => void expect.unreachable('the second one waits too') } });
      QL.release(lock, held.me);
    };
    expect((await p.ask(override({ branch: 'a' }), { direct: { sleep } })).changed).toBe(1);
    expect(second.text).toMatch(/another push of this plugin waits already: nothing was pushed/);
    expect(p.pushes()).toHaveLength(1);
    expect(p.rows().map((x: Any) => x.result)).toEqual(['power-refused', 'power']);
    expect(fs.readdirSync(p.folder).filter((f) => f.endsWith('.lock'))).toEqual([]);
  });

  it('the push a merge left pending during this one is started after the lock is given back; an older one is not', async () => {
    const p = project(['push-override']);
    const lock = path.join(p.folder, '.pushLock');
    const calls: Any[] = [];
    const trigger = ({ cfg, folder, root }: Any) => void calls.push({ base: cfg.baseBranch, folder, root, free: QL.readState(lock) === null });
    /** What cli/autoPush.mjs writes when a merge meets the lock. */
    const left = (at: number) => fs.writeFileSync(path.join(p.folder, 'push-async.json'), JSON.stringify({ pending_tip: OLD, pending_at: new Date(at).toISOString() }));
    await p.ask(override(), { direct: { trigger } });
    left(Date.now() - 60_000);
    await p.ask(override(), { direct: { trigger } });
    expect(calls).toEqual([]);
    p.atPush = () => left(Date.now());
    await p.ask(override(), { direct: { trigger } });
    expect(calls).toEqual([{ base: 'main', folder: p.folder, root: p.root, free: true }]);
    // A push that never got the lock starts nothing: the one that has it does.
    QL.acquire(lock, { waitMs: 0 });
    left(Date.now() + 60_000);
    await p.ask(override(), { ended: () => true, direct: { trigger } });
    expect(calls).toHaveLength(1);
  });

  it('a power taken away during the wait is gone', async () => {
    const p = project(['push-override']);
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    const sleep = async () => {
      p.allow(['push']);
      QL.release(lock, held.me);
    };
    expect((await p.ask(override(), { direct: { sleep } })).text).toMatch(/its may list has no "push-override"/);
    expect(p.ran).toEqual([]);
  });
});

describe('the terminal dialogs: push-force is given only when the user ticks it', () => {
  const plugin = (dir: string, version: string, wants: string[]) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'bot', version, title: 'Bot', run: ['node', 'index.mjs'], events: ['after.merge'], wants }));
    fs.writeFileSync(path.join(dir, 'index.mjs'), `// ${version}\n`);
  };
  function terminal() {
    const root = tempDir();
    const source = path.join(tempDir(), 'bot');
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const lines: string[] = [];
    const run = async (args: string[], answers: string[]) => {
      lines.length = 0;
      const code = await hooksMain(args, { cfg: {}, root, configFile, cwd: root, env: {}, interactive: true, out: (l: string) => void lines.push(l), ask: async (q: string) => (lines.push(q), answers.shift() ?? '') } as Any);
      return { code, text: lines.join('\n') };
    };
    return { source, run, may: () => JSON.parse(fs.readFileSync(configFile, 'utf8')).plugins.bot.may };
  }

  it('add: Enter gives every other power', async () => {
    const t = terminal();
    plugin(t.source, '1.0.0', ['approve', 'push-force', 'push-override']);
    const r = await t.run(['add', t.source], ['', 'a']);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/\[x\] 1\. approve/);
    expect(r.text).toMatch(/\[ \] 2\. push-force: .*lost for good/);
    expect(r.text).toMatch(/\[x\] 3\. push-override: .*cannot be taken back/);
    expect(t.may()).toEqual(['approve', 'push-override']);
  });

  it.each([
    ['1, +2', ['push-force']],
    ['+2', ['approve', 'push-force']],
    ['1,2', []],
    ['2,+2', ['approve']],
  ])('add: "%s" gives %j: a + ticks it, and its bare number never does', async (answer, may) => {
    const t = terminal();
    plugin(t.source, '1.0.0', ['approve', 'push-force']);
    const r = await t.run(['add', t.source], [answer, 'a']);
    expect(r.text).toContain('+2 ticks push-force');
    expect(t.may()).toEqual(may);
  });

  it('add: an answer that is not understood adds nothing', async () => {
    for (const answer of ['+3', '++2', '+', '0']) {
      const t = terminal();
      plugin(t.source, '1.0.0', ['approve', 'push-force']);
      expect((await t.run(['add', t.source], [answer, 'a'])).text, answer).toMatch(/[Nn]othing was/);
      expect(t.may, answer).toThrow();
    }
  });

  it('update: the same', async () => {
    for (const [answer, may] of [['', ['approve', 'push']], ['+2', ['approve', 'push', 'push-force']]] as const) {
      const t = terminal();
      plugin(t.source, '1.0.0', ['approve']);
      await t.run(['add', t.source], ['', 'a']);
      plugin(t.source, '2.0.0', ['approve', 'push', 'push-force']);
      const r = await t.run(['update', 'bot'], [answer, 'y']);
      expect(r.code, r.text).toBe(0);
      expect(t.may()).toEqual(may);
    }
  });
});
