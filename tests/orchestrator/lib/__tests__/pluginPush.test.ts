// =============================================================
// pluginPush.test.ts: the powers push-override and push-force of a plugin (lib/pluginPush.js, PLUGIN-PUSH-1).
//
// Locks: (1) push-override pushes a branch or a tag also when each of our checks would have refused; (2) all does not give
// push-force, and push-override does not either; (3) a forced push or a delete logs the old commit before it runs, and does
// not run when that cannot be logged; (4) Claude and a track agent are refused as before, and a track's worktree gets no
// power, whatever its own config says; (5) every push here goes to a folder: git is told to allow no other protocol;
// (6) the failure paths: no power, the remote says no (one try), another push holds the lock; (7) the terminal dialogs do
// not give push-force on a plain Enter.
// /* e2e-ok: runs git against a local bare remote in a temporary folder */
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { hooksMain } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const UP = require(`${LIB}/userHookPowers.js`);
const UH = require(`${LIB}/userHooks.js`);
const PUMP = require(`${LIB}/pluginPump.js`);
const PG = require(`${LIB}/pushGuard.js`);
const QL = require(`${LIB}/queueLock.js`);
const SS = require(`${LIB}/secretScan.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// Only a folder can be pushed to: git refuses every other protocol itself.
const GIT_ENV = cleanEnvNoGit({ GIT_ALLOW_PROTOCOL: 'file' });
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, env: GIT_ENV }).trim();

const tempDir = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugpush-')));
  temps.push(dir);
  return dir;
};

let template: string | null = null;
/** A repo on main that is on its bare remote, copied from one made once. */
function project(may: string[], { at = null as string | null } = {}) {
  if (!template) {
    template = tempDir();
    const repo = path.join(template, 'repo');
    git(template, 'init', '-q', '--bare', 'remote.git');
    git(template, 'init', '-q', '-b', 'main', 'repo');
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    git(repo, 'add', '--', 'README.md');
    git(repo, 'commit', '-q', '-m', 'start');
  }
  const dir = tempDir();
  fs.cpSync(template, dir, { recursive: true });
  const bare = path.join(dir, 'remote.git');
  let root = path.join(dir, 'repo');
  if (at) {
    fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    fs.renameSync(root, path.join(dir, at));
    root = path.join(dir, at);
  }
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', '-q', 'origin', 'main');
  const folder = path.join(dir, 'data');
  fs.mkdirSync(folder);
  const p: Any = { dir, root, bare, folder, ran: [], may };
  p.allow = (words: string[]) =>
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', remote: 'origin', hooks: { 'after.merge': [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], may: words }] } }));
  p.allow(may);
  p.commit = (name: string, text = `${name}\n`) => {
    fs.writeFileSync(path.join(root, name), text);
    git(root, 'add', '-f', '--', name);
    git(root, 'commit', '-q', '-m', name);
    return git(root, 'rev-parse', 'HEAD');
  };
  p.amend = () => {
    git(root, 'commit', '-q', '--amend', '-m', 'another start');
    return git(root, 'rev-parse', 'HEAD');
  };
  p.onRemote = (ref: string) => git(bare, 'for-each-ref', '--format=%(objectname)', ref);
  p.rows = () => {
    const file = path.join(folder, UH.LOG_FILE);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  p.pushes = () => p.ran.filter((argv: string[]) => argv[1] === 'push');
  p.direct = {
    cwd: root,
    env: GIT_ENV,
    run: (o: Any) => {
      p.ran.push(o.argv);
      p.atRun?.(o.argv);
      return PUMP.runProgram(o);
    },
  };
  /** The plugin `bot` answers `answer`. more: options of applyAll; direct: those of the push itself. */
  p.ask = (answer: Any, { event = 'after.merge', entry = {}, direct = {}, ...more }: Any = {}) =>
    UP.applyAll(event, [{ entry: { name: 'bot', plugin: 'bot', may: p.may, ...entry }, stdout: JSON.stringify(answer) }], {
      root,
      folder,
      cfg: { baseBranch: 'main', remote: 'origin' },
      direct: { ...p.direct, ...direct },
      ...more,
    });
  return p;
}
const override = (v: Any = { branch: 'main' }) => ({ 'push-override': v });
const force = (v: Any = { branch: 'main' }) => ({ 'push-force': v });

const MIG = { pushCommand: null, environmentFile: null, allowedEnvironment: [] };
const guard = (context: object) => (command: string) => PG.assess(command, { baseBranch: 'main', migrations: MIG, deployCommands: [], mainSession: true, ...context });

describe('acceptance 1: push-override pushes when each check would have refused', () => {
  it.each([
    ['your word', { ownerPushQuestion: () => 'goes only on your word' }, /only on your word/],
    ['the minimum of tasks, the red base and the full gate', { batchQuestion: () => 'the base is red' }, /the base is red/],
    ['push-check', { pushVerdict: () => 'push-check says BLOCKED' }, /push-check says BLOCKED/],
    ['the secret scan', { secretQuestion: () => 'Possible secret: a.js:1' }, /Possible secret/],
    ['private files', { trackingDeny: () => 'a private path is tracked' }, /a private path/],
    ['the missing controls', { controlsQuestion: () => 'this project has no CI' }, /has no CI/],
  ])('%s', async (_name, context, why) => {
    const p = project(['push', 'push-override']);
    const tip = p.commit('a.txt');
    const stopped = await p.ask({ push: true }, { decide: guard(context) });
    expect(stopped.lines.join('\n')).toMatch(why);
    expect(p.onRemote('refs/heads/main')).not.toBe(tip);
    const r = await p.ask(override(), { decide: guard(context) });
    expect(r.changed).toBe(1);
    expect(p.onRemote('refs/heads/main')).toBe(tip);
  });

  it('a commit with a secret and a private file goes out, and one row says so', async () => {
    const p = project(['push-override']);
    p.commit('.env', 'A=1\n');
    const tip = p.commit('key.js', `const k = '${['AKIA', 'IOSFODNN7', 'QWERTYU'].join('')}';\n`);
    expect(SS.scanPush({ cwd: p.root, remote: 'origin', branch: 'main' }).hits.length).toBeGreaterThan(0);
    await p.ask(override());
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ hook: 'bot', by: 'hook:bot', power: 'push-override', result: 'power', event: 'after.merge' });
    expect(p.rows()[0].detail).toMatch(/main to origin/);
    expect(QL.readState(path.join(p.folder, '.pushLock')), 'the lock is given back').toBeNull();
  });

  it('another branch and a tag, also with the power all, and nothing else goes along', async () => {
    const p = project(['all']);
    git(p.root, 'config', 'push.followTags', 'true');
    git(p.root, 'checkout', '-q', '-b', 'feature/x');
    const tip = p.commit('x.txt');
    git(p.root, 'tag', '-a', 'v1', '-m', 'one');
    for (const line of ['git push origin feature/x', 'git push origin v1']) expect(guard({})(line), line).not.toBeNull();
    await p.ask(override({ branch: 'feature/x' }));
    expect(p.onRemote('refs/heads/feature/x')).toBe(tip);
    expect(p.onRemote('refs/tags')).toBe('');
    await p.ask(override({ tag: 'v1' }));
    expect(p.onRemote('refs/tags/v1')).toBe(git(p.root, 'rev-parse', 'v1'));
  });

  it('from each background event, and through the real runners', async () => {
    const p = project(['push-override']);
    for (const event of ['after.push', 'owner.needed', 'queue.idle', 'events']) {
      const tip = p.commit(`${event}.txt`);
      await p.ask(override(), { event });
      expect(p.onRemote('refs/heads/main'), event).toBe(tip);
    }
    // The detached runner of a direct event.
    let tip = p.commit('fire.txt');
    fs.mkdirSync(path.join(p.root, '.ravenseat', 'hooks', 'bot'), { recursive: true });
    fs.writeFileSync(path.join(p.root, '.ravenseat', 'hooks', 'bot', 'index.mjs'), '// bot\n');
    const job = path.join(p.folder, 'job.json');
    fs.writeFileSync(job, JSON.stringify({ event: 'after.merge', payload: {}, folder: p.folder, root: p.root }));
    const stdout = JSON.stringify(override());
    await UH.fireMain(job, { cfg: { baseBranch: 'main', remote: 'origin', hooks: { 'after.merge': [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], may: p.may }] } }, run: () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout }), powers: { queue: {}, direct: p.direct } });
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    // The reader of watched events.
    tip = p.commit('pump.txt');
    const log = path.join(p.folder, 'times.jsonl');
    fs.writeFileSync(log, '');
    let now = Date.parse('2026-12-23T10:00:00.000Z');
    const hooks = { 'gate.*': [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], may: p.may }] };
    const pump = PUMP.makePump({ root: p.root, folder: p.folder, log, hooks: () => hooks, now: () => now, direct: p.direct, runOne: async () => ({ exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null, stdout }) });
    pump.tick();
    fs.appendFileSync(log, `${JSON.stringify({ time: new Date(now + 1).toISOString(), event: 'gate' })}\n`);
    now += 10_000;
    pump.tick();
    await pump.settle();
    expect(p.onRemote('refs/heads/main')).toBe(tip);
  });
});

describe('acceptance 2: all does not give push-force, and no other word does', () => {
  it.each([[['all']], [['push-override']], [['push', 'queue', 'all', 'push-override']]])('%j', async (may) => {
    const p = project(may);
    const old = git(p.root, 'rev-parse', 'main');
    p.amend();
    for (const ask of [{ branch: 'main' }, { delete: 'main' }]) {
      const r = await p.ask(force(ask));
      expect(r.lines.join('\n')).toMatch(/its may list has no "push-force"/);
    }
    expect(p.pushes()).toEqual([]);
    expect(p.onRemote('refs/heads/main')).toBe(old);
    // A plain push of the same branch is not turned into a forced one.
    const r = await p.ask(override());
    expect(r.lines.join('\n')).toMatch(/non-fast-forward|\[rejected\]/);
    expect(p.onRemote('refs/heads/main')).toBe(old);
  });
});

describe('acceptance 3: a forced push logs the old commit before it runs', () => {
  it('a forced push', async () => {
    const p = project(['push-force']);
    const old = git(p.root, 'rev-parse', 'main');
    const tip = p.amend();
    let before: Any[] = [];
    p.atRun = (argv: string[]) => (argv[1] === 'push' ? (before = p.rows()) : null);
    const r = await p.ask(force());
    expect(r.changed).toBe(1);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ power: 'push-force', by: 'hook:bot' });
    expect(before[0].detail).toContain(old);
    expect(p.onRemote('refs/heads/main')).toBe(tip);
    expect(p.rows().map((x: Any) => x.result)).toEqual(['power-started', 'power']);
    expect(p.pushes()[0].join(' ')).toContain(`--force-with-lease=refs/heads/main:${old}`);
    // What the row says is enough to put the branch back.
    git(p.root, 'push', '-q', '--force', 'origin', `${old}:refs/heads/main`);
    expect(p.onRemote('refs/heads/main')).toBe(old);
  });

  it('deleting a remote branch, and one that is not known here is not deleted', async () => {
    const p = project(['push-force']);
    git(p.root, 'push', '-q', 'origin', 'main:refs/heads/old/one');
    let before: Any[] = [];
    p.atRun = (argv: string[]) => (argv[1] === 'push' ? (before = p.rows()) : null);
    await p.ask(force({ delete: 'old/one' }));
    expect(before[0].detail).toContain(git(p.root, 'rev-parse', 'main'));
    expect(p.onRemote('refs/heads/old/one')).toBe('');
    git(p.bare, 'branch', 'unseen', 'main');
    const r = await p.ask(force({ delete: 'unseen' }));
    expect(r.lines.join('\n')).toMatch(/git fetch/);
    expect(p.onRemote('refs/heads/unseen')).not.toBe('');
  });

  it('a row that cannot be written stops the push', async () => {
    const p = project(['push-force']);
    const old = git(p.root, 'rev-parse', 'main');
    p.amend();
    const r = await p.ask(force(), { log: () => false });
    expect(r.lines.join('\n')).toMatch(/could not be logged/);
    expect(p.pushes()).toEqual([]);
    expect(p.onRemote('refs/heads/main')).toBe(old);
  });

  it('commits on the remote that were never fetched here are not overwritten', async () => {
    const p = project(['push-force']);
    const other = path.join(p.dir, 'other');
    git(p.dir, 'clone', '-q', '-b', 'main', p.bare, other);
    fs.writeFileSync(path.join(other, 'theirs.txt'), 'theirs\n');
    git(other, 'add', '--', 'theirs.txt');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    p.amend();
    const r = await p.ask(force());
    expect(r.lines.join('\n')).toMatch(/has not fetched/);
    expect(p.onRemote('refs/heads/main')).toBe(git(other, 'rev-parse', 'main'));
    expect(p.rows().at(-1).result).toBe('power-failed');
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
    p.commit('a.txt');
    for (const ask of [override(), force()]) expect((await p.ask(ask)).lines.join('\n')).toMatch(/track worktree/);
    // Started from a worktree, for the main folder.
    const main = project(['push-override']);
    main.commit('a.txt');
    expect((await main.ask(override(), { direct: { cwd: p.root } })).lines.join('\n')).toMatch(/track worktree/);
    expect([...p.pushes(), ...main.pushes()]).toEqual([]);
  });

  it('the power is read from the main folder\'s config, not from what the caller says', async () => {
    const p = project(['push-override']);
    p.commit('a.txt');
    p.allow(['push']);
    expect((await p.ask(override())).lines.join('\n')).toMatch(/its may list has no "push-override"/);
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), '{ broken');
    expect((await p.ask(override())).lines.join('\n')).toMatch(/cannot be read/);
    expect(p.pushes()).toEqual([]);
  });
});

describe('acceptance 5: these tests push only to a folder', () => {
  it('git refuses any other address before it is contacted', async () => {
    const p = project(['push-override']);
    p.commit('a.txt');
    expect(fs.statSync(git(p.root, 'remote', 'get-url', 'origin')).isDirectory()).toBe(true);
    git(p.root, 'remote', 'set-url', 'origin', 'https://fake-user:fake-word@example.invalid/x.git');
    const r = await p.ask(override());
    expect(r.lines.join('\n')).toMatch(/transport 'https' not allowed/);
    expect(JSON.stringify(p.rows())).not.toContain('fake-word');
  });
});

describe('failure paths', () => {
  it('a plugin without the power, a hook that is no plugin, and an event that is waited for', async () => {
    const p = project(['push']);
    p.commit('a.txt');
    expect((await p.ask(override())).lines.join('\n')).toMatch(/its may list has no "push-override"/);
    expect((await p.ask(override(), { entry: { plugin: undefined, may: ['push-override'] } })).lines.join('\n')).toMatch(/only a plugin/);
    expect((await p.ask(override(), { event: 'before.merge', entry: { may: ['push-override'] } })).lines.join('\n')).toMatch(/read on after\.merge/);
    expect(p.pushes()).toEqual([]);
    expect(p.rows()).toHaveLength(3);
  });

  it('an answer with the wrong shape is ignored with a line', async () => {
    const p = project(['push-override', 'push-force']);
    for (const bad of [true, 'main', {}, { branch: '' }, { branch: '-f' }, { branch: 7 }, { branch: 'a', tag: 'b' }, { delete: 'main' }, { branch: 'main', force: true }])
      expect((await p.ask(override(bad))).lines.join('\n'), JSON.stringify(bad)).toMatch(/push-override must be/);
    for (const bad of [true, { tag: 'v1' }]) expect((await p.ask(force(bad))).lines.join('\n')).toMatch(/push-force must be/);
    expect(p.ran).toEqual([]);
    // Git itself says what a name may be: these would be another refspec.
    for (const name of ['main:other', '*', 'a b', 'a..b', 'x^']) expect((await p.ask(override({ branch: name }))).lines.join('\n'), name).toMatch(/is not a name git accepts/);
    expect(p.pushes()).toEqual([]);
  });

  it('the remote says no: logged, and not tried again', async () => {
    const p = project(['push-override']);
    p.amend();
    const r = await p.ask(override());
    expect(r.changed).toBe(0);
    expect(p.pushes()).toHaveLength(1);
    expect(p.rows()).toHaveLength(1);
    expect(p.rows()[0]).toMatchObject({ result: 'power-failed', power: 'push-override' });
  });

  it('another push is running: waits for the lock, and says so when it is never free', async () => {
    const p = project(['push-override']);
    const tip = p.commit('a.txt');
    const lock = path.join(p.folder, '.pushLock');
    const held = QL.acquire(lock, { waitMs: 0 });
    let looks = 0;
    await p.ask(override(), { direct: { sleep: async () => void (++looks === 3 && QL.release(lock, held.me)) } });
    expect(looks).toBe(3);
    expect(p.onRemote('refs/heads/main')).toBe(tip);

    p.commit('b.txt');
    QL.acquire(lock, { waitMs: 0 });
    let now = Date.now();
    const r = await p.ask(override(), { now: () => now, direct: { sleep: async () => void (now += 60_000) } });
    expect(r.lines.join('\n')).toMatch(/another push .* 10 minutes/);
    expect(p.rows().at(-1).result).toBe('power-failed');
    expect(p.onRemote('refs/heads/main')).toBe(tip);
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
