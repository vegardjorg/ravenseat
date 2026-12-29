// =============================================================
// agentPushBlock.test.ts: the git pre-push hook that stops a push from a track's worktree (lib/agentPushBlock.js, owner
// decision B1), against real git repos, real pushes to a local bare remote and real child processes (prepare-track.mjs,
// queue.mjs).
//
// Locks: (1) a push from a track worktree stops in git itself, with no text guard involved; (2) the main checkout and a
// worktree made by hand push as before; (3) an existing shell pre-push keeps running and keeps its bytes after a remove;
// (4) install is idempotent and a non-shell pre-push is left alone; (5) a relative core.hooksPath (husky's .husky/_) gets
// the block in the worktree's own folder, never in a tracked folder; (6) fill/start/resume install it, also with the key
// off (always on, SAFETY-ALWAYS-ON-1), `settings set` refuses the read-only row; (7) doctor says when it is missing or cannot be
// installed, and names a key set off in one INFO line; (8) HOST-PUSH-1: an earlier version's block is replaced, hashed and
// removed as the block, and while another client than Claude Code is the recorded orchestrator, a push from the main folder
// goes only from the owner's own terminal (lib/hostPush.cjs).
// The global and system git config are switched off (a temporary GIT_CONFIG_GLOBAL), never the developer's own.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { asks, says, THREAD, writeSession, type Row } from '../lib/__tests__/codexSessionRows';
import * as AG from '../lib/__tests__/antigravitySessionRows';
import { cleanEnv } from './helpers/runNode';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(ORCH, 'queue.mjs');
const PREPARE = path.join(ORCH, 'prepare-track.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const APB = () => require('../../../plugin/scripts/orchestrator/lib/agentPushBlock.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** A repo on develop with a bare remote, a queue folder and a config; nothing installed yet. */
function project(config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-push-block-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const remote = path.join(folder, 'remote.git');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.QUEUE_MERGE_RUNNING;
  for (const mark of ['RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN']) delete env[mark]; // set when a builder runs these tests
  const g =(args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', remote], { env });
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  g(['remote', 'add', 'origin', remote]);
  const setConfig = (c: Record<string, unknown>) =>
    fs.writeFileSync(env.QUEUE_CONFIG as string, JSON.stringify({ baseBranch: 'develop', sharedLinks: [], ...c }));
  setConfig(config);
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [] }),
  );
  const hooksDir = (cwd = repo) => path.resolve(cwd, g(['rev-parse', '--git-path', 'hooks'], cwd));
  const prePush = (cwd = repo) => path.join(hooksDir(cwd), 'pre-push');
  /** A worktree on a new branch with one commit. */
  const worktree = (name: string) => {
    const wt = path.join(folder, name);
    g(['worktree', 'add', '-q', '-b', `queue/${name}`, wt, 'develop']);
    fs.writeFileSync(path.join(wt, `${name}.txt`), `${name}\n`);
    g(['add', '--', `${name}.txt`], wt);
    g(['commit', '-q', '-m', `feat: ${name}`], wt);
    return wt;
  };
  /** A push of HEAD to a branch on the bare remote. */
  const push = (cwd: string, to: string, extra: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync('git', ['-C', cwd, 'push', '-q', 'origin', `HEAD:refs/heads/${to}`], { encoding: 'utf8', env: { ...env, ...extra } });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const remoteHas = (branch: string) =>
    spawnSync('git', ['-C', remote, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { env }).status === 0;
  const prepare = (wt: string, track: string) => {
    const r = spawnSync(process.execPath, [PREPARE, track, '--branch', `queue/${track}`, '--scratchpad', scratch, '--continue'], {
      cwd: wt,
      encoding: 'utf8',
      env,
    });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const run = (args: string[], cwd = folder, extra: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, ...extra }, cwd });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  /** The user's own pre-push: writes `ran-<n>.txt` in the folder each time git runs it. */
  const userHook = (file = prePush()) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const ran = path.join(folder, 'user-hook-ran.txt').split(path.sep).join('/');
    const text = `#!/bin/sh\n# the user's own pre-push\necho ran >> "${ran}"\nexit 0\n`;
    fs.writeFileSync(file, text);
    fs.chmodSync(file, 0o755);
    return { text, ran: path.join(folder, 'user-hook-ran.txt') };
  };
  return { folder, repo, remote, scratch, env, g, setConfig, hooksDir, prePush, worktree, push, remoteHas, prepare, run, userHook };
}

describe('the pure rules', () => {
  it('isShellScript knows sh, bash and env forms, and nothing else', () => {
    const { isShellScript } = APB();
    for (const t of ['#!/bin/sh\n', '#!/usr/bin/env sh\n', '#!/bin/bash -e\n', '#!/usr/bin/env -S bash\n', '#! /bin/dash\n'])
      expect(isShellScript(t), t).toBe(true);
    for (const t of ['#!/usr/bin/env node\n', '#!/usr/bin/python3\n', 'echo no shebang\n', '', '#!/bin/shell-tool\n'])
      expect(isShellScript(t), t).toBe(false);
  });

  it('insertBlock puts the block after the first line and keeps the rest; stripBlock gives the bytes back', () => {
    const { insertBlock, stripBlock, BLOCK } = APB();
    const original = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n';
    const next = insertBlock(original);
    expect(next.startsWith(`#!/usr/bin/env sh\n${BLOCK}`)).toBe(true);
    expect(next.endsWith('. "$(dirname "$0")/h"\n')).toBe(true);
    expect(insertBlock(next)).toBe(next);
    expect(stripBlock(next)).toBe(original);
    expect(insertBlock('#!/usr/bin/env node\n')).toBeNull();
  });

  it('hookHash: a file that is only the block counts as no file; an inserted block hashes as the original', () => {
    const { hookHash, insertBlock, BLOCK } = APB();
    expect(hookHash(`#!/bin/sh\n${BLOCK}`, 'x')).toBeNull();
    const original = '#!/bin/sh\necho hi\n';
    const sha = crypto.createHash('sha256').update(original).digest('hex');
    expect(hookHash(original, 'x')).toBe(`x${sha}`);
    expect(hookHash(insertBlock(original), 'x')).toBe(`x${sha}`);
    expect(hookHash(Buffer.from(insertBlock(original)), '-')).toBe(`-${sha}`);
    // Anything added next to the block is still seen.
    expect(hookHash(`#!/bin/sh\n${BLOCK}echo added\n`, 'x')).not.toBeNull();
    // A block that differs by one character is not the known block: hashed as it is.
    expect(hookHash(`#!/bin/sh\n${BLOCK.replace('exit 1', 'exit 0')}`, 'x')).not.toBeNull();
  });
});

describe('install and remove in a real hooks folder', () => {
  it('no pre-push: writes an executable one; a second install changes nothing; remove deletes it', () => {
    const p = project();
    const { install, remove, status } = APB();
    expect(status(p.hooksDir())).toBe('missing');
    expect(install(p.hooksDir())).toBe('installed');
    const text = fs.readFileSync(p.prePush(), 'utf8');
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(p.prePush()).mode & 0o111).not.toBe(0);
    expect(install(p.hooksDir())).toBe('present');
    expect(fs.readFileSync(p.prePush(), 'utf8')).toBe(text);
    expect(status(p.hooksDir())).toBe('installed');
    expect(remove(p.hooksDir())).toBe('removed');
    expect(fs.existsSync(p.prePush())).toBe(false);
    expect(remove(p.hooksDir())).toBe('absent');
  });

  it("the user's shell pre-push is kept: it still runs, and remove gives its exact bytes back", () => {
    const p = project();
    const { install, remove } = APB();
    const hook = p.userHook();
    expect(install(p.hooksDir())).toBe('installed');
    expect(p.push(p.repo, 'develop').code).toBe(0);
    expect(fs.existsSync(hook.ran)).toBe(true);
    expect(remove(p.hooksDir())).toBe('removed');
    expect(fs.readFileSync(p.prePush(), 'utf8')).toBe(hook.text);
  });

  it('a pre-push in another language is left alone and reported', () => {
    const p = project();
    const { install, status } = APB();
    fs.mkdirSync(p.hooksDir(), { recursive: true });
    fs.writeFileSync(p.prePush(), '#!/usr/bin/env node\nprocess.exit(0);\n');
    expect(install(p.hooksDir())).toBe('unsupported');
    expect(fs.readFileSync(p.prePush(), 'utf8')).toBe('#!/usr/bin/env node\nprocess.exit(0);\n');
    expect(status(p.hooksDir())).toBe('unsupported');
  });
});

describe('a push from git itself', () => {
  it('a track worktree (prepare-track) cannot push; the main checkout and a hand-made worktree can', () => {
    const p = project();
    const hook = p.userHook();
    expect(APB().ensure(p.repo, {}).result).toBe('installed');
    const track = p.worktree('A');
    const ready = p.prepare(track, 'A');
    expect(ready.code, ready.all).toBe(0);
    expect(fs.existsSync(path.join(p.g(['rev-parse', '--absolute-git-dir'], track), APB().MARKER))).toBe(true);

    const stopped = p.push(track, 'queue/A');
    expect(stopped.code).not.toBe(0);
    expect(stopped.all).toContain('push stopped');
    expect(stopped.all).toContain('agentPushBlock');
    expect(p.remoteHas('queue/A')).toBe(false);

    expect(p.push(p.repo, 'develop').code).toBe(0);
    expect(p.remoteHas('develop')).toBe(true);
    expect(fs.existsSync(hook.ran)).toBe(true);

    const mine = p.worktree('mine');
    expect(p.push(mine, 'queue/mine').code).toBe(0);
    expect(p.remoteHas('queue/mine')).toBe(true);
  });

  it('prepare-track never marks the main checkout', () => {
    const p = project();
    const r = APB().prepareWorktree(p.repo, p.repo, {});
    expect(r.marker).toBe(false);
    expect(fs.existsSync(path.join(p.repo, '.git', APB().MARKER))).toBe(false);
  });

  it("a relative core.hooksPath (husky's .husky/_): the block goes into the worktree's own folder, ignored by git", () => {
    const p = project();
    p.g(['config', 'core.hooksPath', '.husky/_']);
    fs.mkdirSync(path.join(p.repo, '.husky', '_'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, '.husky', '_', '.gitignore'), '*\n');
    p.userHook(path.join(p.repo, '.husky', '_', 'pre-push'));
    expect(APB().ensure(p.repo, {}).result).toBe('installed');
    const track = p.worktree('B');
    expect(p.prepare(track, 'B').code).toBe(0);
    expect(APB().status(path.join(track, '.husky', '_'))).toBe('installed');
    expect(p.g(['status', '--porcelain'], track)).toBe('');
    const stopped = p.push(track, 'queue/B');
    expect(stopped.code).not.toBe(0);
    expect(stopped.all).toContain('push stopped');
    expect(p.push(p.repo, 'develop').code).toBe(0);
  });

  it('a relative core.hooksPath to a tracked folder in the worktree is left alone (the block would be part of the change)', () => {
    const p = project();
    fs.mkdirSync(path.join(p.repo, 'githooks'));
    fs.writeFileSync(path.join(p.repo, 'githooks', 'pre-push'), '#!/bin/sh\nexit 0\n');
    p.g(['add', '--', 'githooks/pre-push']);
    p.g(['commit', '-q', '-m', 'hooks']);
    p.g(['config', 'core.hooksPath', 'githooks']);
    const track = p.worktree('C');
    const r = APB().prepareWorktree(track, p.repo, {});
    expect(r.result).toBe('tracked');
    expect(fs.readFileSync(path.join(track, 'githooks', 'pre-push'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
  });
});

// HOST-PUSH-1: while a client other than Claude Code is the recorded orchestrator, git also stops a push from the main
// folder, unless it comes from the owner's own terminal. The programs above the push are a made list (helpers/programsAbove.cjs).
describe('the earlier block text (HOST-PUSH-1)', () => {
  const fresh = (block: string) => `#!/bin/sh\n${block}`;
  const users = (block: string) => `#!/bin/sh\n${block}echo mine\n`;

  it('the earlier text is kept byte for byte: a changed copy would no longer be recognised', () => {
    const { OLD_BLOCKS, BLOCK } = APB();
    expect(OLD_BLOCKS.map((b: string) => crypto.createHash('sha256').update(b).digest('hex'))).toEqual([
      '39a0f3114759cbdfb8b6b37696e0b4bb50bad6fb6e5cb238bc7523ab7909d962', // until SELF-AUTOPUSH-1
      '8ea7efb9c9870996a39183456c172fb49c2ba4dfa4b577ea84729a4e29dea543', // until HOST-PUSH-1
    ]);
    expect(OLD_BLOCKS).not.toContain(BLOCK);
  });

  it('hookHash is the same with the old block, the new block, both and none', () => {
    const { hookHash, BLOCK, OLD_BLOCKS } = APB();
    const none = hookHash(users(''), 'x');
    for (const old of OLD_BLOCKS) {
      for (const b of [old, BLOCK, old + BLOCK, BLOCK + old]) {
        expect(hookHash(users(b), 'x')).toBe(none);
        expect(hookHash(fresh(b), 'x')).toBeNull();
      }
      expect(hookHash(users(old.replace('exit 1', 'exit 0')), 'x')).not.toBe(none);
    }
  });

  it('install puts the new block in the place of the old one, once, and leaves the rest of the file', () => {
    const p = project();
    const { install, status, BLOCK, OLD_BLOCKS } = APB();
    const [old] = OLD_BLOCKS;
    fs.mkdirSync(p.hooksDir(), { recursive: true });
    for (const both of [...OLD_BLOCKS, BLOCK + old]) {
      fs.writeFileSync(p.prePush(), `#!/bin/sh\necho above\n${both}echo below\n`);
      expect(status(p.hooksDir())).toBe('outdated');
      expect(install(p.hooksDir())).toBe('installed');
      expect(fs.readFileSync(p.prePush(), 'utf8')).toBe(`#!/bin/sh\necho above\n${BLOCK}echo below\n`);
      expect(status(p.hooksDir())).toBe('installed');
      expect(install(p.hooksDir())).toBe('present');
    }
    const row = APB().doctorRow(p.repo, {});
    expect(row.status).toBe('OK');
    fs.writeFileSync(p.prePush(), fresh(old));
    expect(APB().doctorRow(p.repo, {})).toMatchObject({ status: 'INFO', message: expect.stringContaining('earlier version') });
  });

  it('remove takes out either version, and deletes a file that held only the block', () => {
    const p = project();
    const { remove, BLOCK, OLD_BLOCKS } = APB();
    fs.mkdirSync(p.hooksDir(), { recursive: true });
    for (const b of [...OLD_BLOCKS, BLOCK, OLD_BLOCKS[0] + BLOCK]) {
      fs.writeFileSync(p.prePush(), users(b));
      expect(remove(p.hooksDir())).toBe('removed');
      expect(fs.readFileSync(p.prePush(), 'utf8')).toBe(users(''));
      fs.writeFileSync(p.prePush(), fresh(b));
      expect(remove(p.hooksDir())).toBe('removed');
      expect(fs.existsSync(p.prePush())).toBe(false);
    }
  });
});

describe('a push from the main folder while another client is the recorded orchestrator (HOST-PUSH-1)', () => {
  const marker = (p: ReturnType<typeof project>) => path.join(p.repo, '.git', APB().HOST_MARKER);
  const cursor = (p: ReturnType<typeof project>) => path.join(p.folder, 'orchestrator.json');
  type Above = { clients: string[]; complete: boolean };
  const CLAUDE: Above = { clients: ['claude'], complete: true };
  const record = (p: ReturnType<typeof project>, host: string, by = CLAUDE, file = cursor(p)) => {
    fs.writeFileSync(file, JSON.stringify({ session: 's', host }));
    return APB().syncHost(p.repo, host, file, { above: () => by });
  };
  /** Options for node that load a copy of lib/clients/index.js where Antigravity can host: no client but Claude Code can yet. */
  const agyCanHost = (p: ReturnType<typeof project>) => {
    const can = path.join(p.folder, 'antigravity-hosts.cjs');
    fs.writeFileSync(
      can,
      [
        "const M = require('node:module'); const fs = require('node:fs'); const load = M._extensions['.js'];",
        "M._extensions['.js'] = function (m, f) {",
        '  if (!/[\\\\/]lib[\\\\/]clients[\\\\/]index\\.js$/.test(f)) return load.call(this, m, f);',
        "  m._compile(fs.readFileSync(f, 'utf8').replace(/(antigravity\\/index\\.js'\\)\\), \\{ host: )false/, '$1true'), f);",
        '};',
        '',
      ].join('\n'),
    );
    return `${above(p).NODE_OPTIONS} --require "${can.split(path.sep).join('/')}"`;
  };
  /** The variables that give the hook's own check a made list of programs, nearest first. */
  const above = (p: ReturnType<typeof project>, names?: string) => {
    const e = cleanEnv({ QUEUE_FOLDER: p.folder });
    return { NODE_OPTIONS: e.NODE_OPTIONS, TEST_PROGRAMS_ABOVE: names };
  };
  const CODEX = 'node.exe,codex.exe,WindowsTerminal.exe';
  const UNCLEAR = 'sh.exe,runner.exe';
  /** A PATH whose first `node` writes a line to ran.txt and answers nothing. */
  const fakeNode = (p: ReturnType<typeof project>) => {
    const bin = path.join(p.folder, 'bin');
    const ran = path.join(p.folder, 'node-ran.txt');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\necho ran >> "${ran.split(path.sep).join('/')}"\nexit 0\n`, { mode: 0o755 });
    const key = Object.keys(p.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    return { env: { [key]: `${bin}${path.delimiter}${p.env[key]}` }, ran };
  };

  it('the rule: only the owner\'s own terminal, or a host that is Claude Code again, lets the push through', () => {
    const { refusal } = require('../../../plugin/scripts/orchestrator/lib/hostPush.cjs');
    expect(refusal('codex', { clients: [], complete: true })).toBeNull();
    expect(refusal('codex', { clients: ['codex'], complete: true })).toContain('runs under "codex"');
    expect(refusal('codex', { clients: ['claude'], complete: true })).toContain('runs under "claude"');
    expect(refusal('codex', { clients: [], complete: false })).toContain('do not show');
    expect(refusal('', { clients: [], complete: false })).toContain('do not show');
    for (const complete of [true, false]) expect(refusal('claude', { clients: ['claude'], complete })).toBeNull();
    // The record alone is not enough: any caller nobody can place can get it after "orchestrator stop".
    expect(refusal('claude', { clients: [], complete: false })).toContain('do not show');
    expect(refusal('claude', { clients: ['claude', 'codex'], complete: true })).toContain('runs under "codex"');
    // No record (stopped): said as it is, with the way on.
    expect(refusal('', { clients: ['claude'], complete: true })).toMatch(/no orchestrator is recorded now.*Run "ravenseat orchestrator pulse"/);
  });

  it('refused from that session and from an unclear chain, let through from the owner\'s own terminal; the user\'s hook gets its input', () => {
    const p = project();
    const got = path.join(p.folder, 'stdin.txt').split(path.sep).join('/');
    fs.mkdirSync(p.hooksDir(), { recursive: true });
    fs.writeFileSync(p.prePush(), `#!/bin/sh -eu\ncat > "${got}"\n`, { mode: 0o755 });
    expect(record(p, 'codex')).toBeNull();
    expect(APB().status(p.hooksDir())).toBe('installed');

    const own = p.push(p.repo, 'session', above(p, CODEX));
    expect(own.code).not.toBe(0);
    expect(own.all).toContain('push stopped');
    expect(own.all).toContain('runs under "codex"');
    const unclear = p.push(p.repo, 'unclear', above(p, UNCLEAR));
    expect(unclear.code).not.toBe(0);
    expect(unclear.all).toContain('do not show');
    expect(p.remoteHas('session') || p.remoteHas('unclear')).toBe(false);
    expect(fs.existsSync(got)).toBe(false);

    const terminal = p.push(p.repo, 'owner', above(p));
    expect(terminal.code, terminal.all).toBe(0);
    expect(p.remoteHas('owner')).toBe(true);
    expect(fs.readFileSync(got, 'utf8')).toContain('refs/heads/owner');
  });

  /** The variables of a push from a Codex session with these rows: its thread id, and a home folder that holds its file. */
  const codexChat = (p: ReturnType<typeof project>, rows: Row[] | null, source: unknown = 'vscode', names = CODEX) => {
    const home = path.join(p.folder, 'home');
    fs.rmSync(home, { recursive: true, force: true });
    if (rows) writeSession(home, rows, { source });
    const own = path.join(p.folder, 'home.cjs');
    fs.writeFileSync(own, `const os = require('node:os'); const info = os.userInfo; os.userInfo = (...a) => ({ ...info(...a), homedir: ${JSON.stringify(home)} });\n`);
    const e = above(p, names);
    return { ...e, NODE_OPTIONS: `${e.NODE_OPTIONS} --require "${own.split(path.sep).join('/')}"`, CODEX_THREAD_ID: THREAD };
  };

  it("SELF-REST-1: a push the owner said yes to in the Codex session goes through, and one without that yes is refused with the reason", () => {
    const p = project();
    record(p, 'codex');
    const question = asks(`Should I push develop at ${p.g(['rev-parse', '--short=12', 'develop'])}?`);
    for (const rows of [[question], [question, ...says('no')]]) {
      const r = p.push(p.repo, 'develop', codexChat(p, rows));
      expect(r.code, r.all).not.toBe(0);
      expect(r.all).toContain('Your newest words in the Codex chat do not let it through');
    }
    expect(p.remoteHas('develop')).toBe(false);
    const yes = p.push(p.repo, 'develop', codexChat(p, [question, ...says('yes')]));
    expect(yes.code, yes.all).toBe(0);
    expect(p.remoteHas('develop')).toBe(true);
    const word = p.push(p.repo, 'word', codexChat(p, says('push')));
    expect(word.code, word.all).toBe(0);
  });

  it('SELF-REST-1: from an unclear program chain the push goes with the owner\'s word in the Codex session, and is refused without it', () => {
    const p = project();
    record(p, 'codex');
    const without = p.push(p.repo, 'develop', codexChat(p, [asks('The build is green.')], 'vscode', UNCLEAR));
    expect(without.code).not.toBe(0);
    expect(without.all).toContain('do not show who started it');
    expect(without.all).toContain('Your newest words in the Codex chat do not let it through');
    expect(p.remoteHas('develop')).toBe(false);
    const word = p.push(p.repo, 'develop', codexChat(p, says('push'), 'vscode', UNCLEAR));
    expect(word.code, word.all).toBe(0);
    expect(p.remoteHas('develop')).toBe(true);
  });

  it('SELF-REST-1: a session no person writes in, settings that cannot be read, and another client above or as the host are refused, whatever the chat says', () => {
    const p = project();
    record(p, 'codex');
    const refusedWith = (env: NodeJS.ProcessEnv, reason: string) => {
      const r = p.push(p.repo, 'develop', env);
      expect(r.code, reason).not.toBe(0);
      expect(r.all).toContain(reason);
    };
    refusedWith(codexChat(p, says('push'), 'exec'), 'Your newest words in the Codex chat do not let it through: the chat word could not be checked (no person writes in this session)');
    refusedWith(codexChat(p, says('push'), 'vscode', 'codex.exe,claude.exe,WindowsTerminal.exe'), 'push stopped');
    fs.writeFileSync(p.env.QUEUE_CONFIG as string, '{');
    for (const rows of [says('push'), null]) refusedWith(codexChat(p, rows), 'queue.config.json cannot be read');
    p.setConfig({});
    record(p, 'antigravity');
    const agy = p.push(p.repo, 'develop', codexChat(p, says('push'), 'vscode', 'agy.exe,WindowsTerminal.exe'));
    expect(agy.code).not.toBe(0);
    expect(agy.all).not.toContain('Codex chat'); // the block's own last line names Codex for every host
    expect(p.remoteHas('develop')).toBe(false);
  });

  const AGY = 'node.exe,agy.exe,WindowsTerminal.exe';
  /** The variables of a push from an Antigravity conversation with these rows, as codexChat gives them for Codex. */
  const agyChat = (p: ReturnType<typeof project>, rows: AG.Row[] | null, names = AGY) => {
    const env = codexChat(p, null, 'vscode', names); // the made home folder, empty
    if (rows) AG.writeTranscript(path.join(p.folder, 'home'), rows);
    const NODE_OPTIONS = `${env.NODE_OPTIONS} ${agyCanHost(p).slice(String(above(p).NODE_OPTIONS).length)}`;
    return { ...env, NODE_OPTIONS, CODEX_THREAD_ID: undefined, ANTIGRAVITY_CONVERSATION_ID: AG.CONV };
  };

  it('AGY-PUSH-CHAT-1: with Antigravity as the host a push goes on the owner\'s "push" in its chat, is refused without it, and an unread chat gives the one line', () => {
    const p = automatic({ mode: 'owner' }, 'antigravity');
    p.merged('A-1');
    const before = p.onRemote();
    const go = (env: NodeJS.ProcessEnv, ...args: string[]) => {
      const r = spawnSync('git', ['-C', p.repo, 'push', ...(args.length ? args : ['origin', 'develop'])], { encoding: 'utf8', env: { ...p.env, ...env, ...PLACES } });
      return { code: r.status, all: `${r.stdout}${r.stderr}` };
    };
    const without = go(agyChat(p, [AG.asks('The build is green.')]));
    expect(without.code).not.toBe(0);
    expect(without.all).toContain('Your newest words in the Antigravity chat do not let it through');
    for (const agent of [{ RAVENSEAT_TASK_ID: 'A-1' }, { ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.OTHER }])
      for (const rows of [[AG.says('push')], null]) {
        const r = go({ ...agyChat(p, rows), ...agent });
        expect(r.code, JSON.stringify(agent)).not.toBe(0);
        expect(r.all).toContain('your word in the Antigravity chat is not for those');
      }
    expect(p.onRemote()).toBe(before);
    const word = go(agyChat(p, [AG.says('push')]));
    expect(word.code, word.all).toBe(0);
    expect(p.onRemote()).toBe(p.tip());
    p.merged('A-2');
    const unread = go(agyChat(p, null));
    expect(unread.code, unread.all).toBe(0);
    expect(unread.all).toContain('ravenseat: this push goes on. The Antigravity chat could not be read here');
    expect(p.onRemote()).toBe(p.tip());
    p.g(['checkout', '-q', '--orphan', 'fresh']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'another history']);
    for (const rows of [[AG.says('push')], null]) {
      const forced = go(agyChat(p, rows), ['--', 'force'].join(''), 'origin', 'fresh:develop');
      expect(forced.code).not.toBe(0);
      expect(forced.all).toContain('overwrites or deletes');
    }
    expect(p.onRemote()).toBe(p.tip());
  });

  it('EXT-GUARDS-1: with Codex and with Antigravity as the host a yes to a push of a named branch opens that branch alone', () => {
    for (const host of ['codex', 'antigravity']) {
      const p = project();
      record(p, host);
      const question = `Should I push feat/x at ${p.g(['rev-parse', '--short=12', 'develop'])}?`;
      const env = host === 'codex' ? codexChat(p, [asks(question), ...says('yes')]) : agyChat(p, [AG.asks(question), AG.says('yes')]);
      for (const other of ['feat/y', 'develop']) {
        const r = p.push(p.repo, other, env);
        expect(r.code, `${host}: ${other}`).not.toBe(0);
        expect(r.all).toContain('chat do not let it through');
        expect(p.remoteHas(other), `${host}: ${other}`).toBe(false);
      }
      const named = p.push(p.repo, 'feat/x', env);
      expect(named.code, named.all).toBe(0);
      expect(p.remoteHas('feat/x'), host).toBe(true);
    }
  });

  // SELF-AUTOPUSH-1: push.mode is the owner's standing word in git's own check too, as in Claude Code's push guard.
  const PLACES = { QUEUE_CONFIG: undefined, QUEUE_ROOT: undefined }; // the project's own config file, as in a real project
  /** A project with this push setting and develop on the remote; `merged` makes one commit per task, as a queue merge does. */
  const automatic = (push: Record<string, unknown>, host = 'codex') => {
    const p = project();
    const setPush = (own: Record<string, unknown>) =>
      fs.writeFileSync(path.join(p.repo, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', sharedLinks: [], secretScan: { enabled: false }, push: own }));
    setPush(push);
    p.g(['push', '-q', 'origin', 'develop']);
    record(p, host);
    const merged = (...ids: string[]) => ids.forEach((id) => p.g(['commit', '-q', '--allow-empty', '-m', `merge ${id}`, '-m', `Queue-Task: ${id}`]));
    const tip = () => p.g(['rev-parse', 'develop']);
    const onRemote = () => p.g(['rev-parse', 'develop'], p.remote);
    /** A push with nothing from the owner in the chat, and no Codex session to read. */
    const silent = (to = 'develop', extra: NodeJS.ProcessEnv = {}) => p.push(p.repo, to, { ...above(p, CODEX), ...PLACES, ...extra });
    return { ...p, setPush, merged, tip, onRemote, silent };
  };
  const RED = (tip: string) => JSON.stringify({ current: { tip, status: 'red', at: new Date().toISOString() }, history: [] });

  it('push.mode per-merge with Codex as the host: the push after a green merge goes out to the remote', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    const env = { ...p.env, ...above(p, CODEX), ...PLACES, GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid', GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid' };
    const worker = () => spawnSync(process.execPath, [path.join(ORCH, 'cli', 'autoPush.mjs'), '--run'], { cwd: p.repo, encoding: 'utf8', env, timeout: 90_000 });
    const r = worker();
    const state = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'push-async.json'), 'utf8'));
    expect(state(), `${r.stdout}${r.stderr}`).toMatchObject({ status: 'ok', sha: p.tip() });
    expect(p.onRemote()).toBe(p.tip());
    // The worker is detached, so the programs above it may show nobody.
    p.merged('A-2');
    const unclear = p.silent('develop', above(p, UNCLEAR));
    expect(unclear.code, unclear.all).toBe(0);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('push.mode threshold with Codex as the host: a push the threshold allows goes out, and one below it does not', () => {
    const p = automatic({ mode: 'threshold', minTasks: 2 });
    p.merged('A-1');
    const small = p.silent();
    expect(small.code).not.toBe(0);
    expect(small.all).toContain('push.mode threshold does not let it through: 1 of 2 merged tasks');
    expect(p.onRemote()).not.toBe(p.tip());
    p.merged('A-2');
    const ready = p.silent();
    expect(ready.code, ready.all).toBe(0);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('push.mode owner and no word from the owner: a push under Codex never goes out, however many tasks wait', () => {
    const p = automatic({ mode: 'owner', minTasks: 1 });
    const before = p.onRemote();
    p.merged('A-1', 'A-2');
    for (const own of [{ mode: 'owner', minTasks: 1 }, {}, { mode: 'always' }]) {
      p.setPush(own);
      const r = p.push(p.repo, 'develop', { ...codexChat(p, [asks('Two tasks are merged.')]), ...PLACES });
      expect(r.code, JSON.stringify(own)).not.toBe(0);
      expect(r.all).toContain('Your newest words in the Codex chat do not let it through');
      expect(r.all).not.toContain('push.mode owner');
    }
    expect(p.onRemote()).toBe(before);
  });

  const FORCE = ['--', 'force'].join('');
  const UNCHECKED = /^ravenseat: this push goes on\. .*could not be checked.*\n$/;

  it('CDX-OWNER-NOTE-1: push.mode owner and a Codex session that cannot be read: an ordinary push goes through with one line that says so', () => {
    const p = automatic({ mode: 'owner' });
    const noFile = () => codexChat(p, null);
    const damaged = () => {
      const env = codexChat(p, [asks('The build is green.')]);
      const sessions = path.join(p.folder, 'home', '.codex', 'sessions');
      const file = fs.readdirSync(sessions, { recursive: true }).map(String).find((f) => f.endsWith('.jsonl')) as string;
      fs.writeFileSync(path.join(sessions, file), '{"type":"sess');
      return env;
    };
    const cases: [string, () => NodeJS.ProcessEnv][] = [
      ['no session file', noFile],
      ['a session file that does not parse', damaged],
      ['no thread id', () => ({ ...noFile(), CODEX_THREAD_ID: undefined })],
      ['a thread id, and programs above that show nobody', () => codexChat(p, null, 'vscode', UNCLEAR)],
    ];
    cases.forEach(([name, env], i) => {
      p.merged(`A-${i}`);
      const r = p.push(p.repo, 'develop', { ...env(), ...PLACES });
      expect(r.code, `${name}: ${r.all}`).toBe(0);
      expect(r.all, name).toMatch(UNCHECKED);
      expect(p.onRemote(), name).toBe(p.tip());
    });
    expect(p.push(p.repo, 'new-branch', { ...noFile(), ...PLACES }).all).toMatch(UNCHECKED);
  });

  it('CDX-BUILDER-PUSH-1: with Codex as the host a builder, a helper run and a linked worktree with no track marker are refused, and the owner in the main folder pushes as before', () => {
    const p = automatic({ mode: 'owner' });
    p.merged('A-1');
    const before = p.onRemote();
    const mine = p.worktree('mine');
    const agents: [string, string, NodeJS.ProcessEnv][] = [
      ['a builder', p.repo, { RAVENSEAT_TASK_ID: 'A-1' }],
      ['a helper run', p.repo, { RAVENSEAT_HELPER_RUN: '1' }],
      ['a linked worktree', mine, {}],
    ];
    const through: string[] = [];
    for (const [who, cwd, env] of agents)
      for (const rows of [null, says('push')]) {
        const r = p.push(cwd, 'develop', { ...codexChat(p, rows), ...PLACES, ...env });
        if (r.code === 0 || !r.all.includes('your word in the Codex chat is not for those')) through.push(`${who}, ${rows ? 'word in the chat' : 'unread chat'}: exit ${r.code}`);
      }
    expect(through).toEqual([]);
    expect(p.onRemote()).toBe(before);
    const word = p.push(p.repo, 'develop', { ...codexChat(p, says('push')), ...PLACES });
    expect([word.code, word.all]).toEqual([0, '']);
    expect(p.onRemote()).toBe(p.tip());
    p.merged('A-2');
    const unread = p.push(p.repo, 'develop', { ...codexChat(p, null), ...PLACES });
    expect(unread.code, unread.all).toBe(0);
    expect(unread.all).toMatch(UNCHECKED);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('CDX-OWNER-NOTE-1: a red base stops the push also when the Codex session cannot be read, and only while it is red', () => {
    const p = automatic({ mode: 'owner' });
    p.merged('A-1');
    const before = p.onRemote();
    const health = path.join(p.folder, 'base-health.json');
    const cases = [[RED(p.tip()), 'base is red at'], [RED(before), 'the newest base check was red'], ['{', 'could not be read, so a red check may be hidden']];
    for (const [state, reason] of cases) {
      fs.writeFileSync(health, state);
      const r = p.silent();
      expect(r.code, reason).not.toBe(0);
      expect(r.all).toContain(reason);
    }
    expect(p.onRemote()).toBe(before);
    fs.writeFileSync(health, RED(p.tip()).replace('"red"', '"green"'));
    const green = p.silent();
    expect(green.code, green.all).toBe(0);
    expect(green.all).toMatch(UNCHECKED);
  });

  it('CDX-HOOK-UNREAD-1: a recorded red pre-push run stops the push when the Codex session cannot be read; a missing one is only said in the line', () => {
    const p = automatic({ mode: 'owner', ciProof: true, ciProofWorkflows: ['ci.yml'], prepush: 'npm run fast' });
    p.merged('A-1');
    const before = p.onRemote();
    const file = path.join(p.folder, 'prepush-evidence.json');
    fs.writeFileSync(file, JSON.stringify({ v: 1, sha: p.tip(), ok: false, exit: 1, command: 'npm run fast' }));
    const red = p.silent();
    expect(red.code).not.toBe(0);
    expect(red.all).toContain('was red (exit 1)');
    expect(p.onRemote()).toBe(before);
    fs.rmSync(file);
    const missing = p.silent();
    expect(missing.code, missing.all).toBe(0);
    expect(missing.all).toMatch(UNCHECKED);
    expect(missing.all).toContain(`No pre-push run is recorded for ${p.tip().slice(0, 7)}`);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('CDX-HOOK-UNREAD-1: a push to another remote than the configured one is refused when the Codex session cannot be read', () => {
    const p = automatic({ mode: 'owner' });
    const other = path.join(p.folder, 'other.git');
    fs.cpSync(p.remote, other, { recursive: true });
    p.g(['remote', 'add', 'other', other]);
    const before = p.g(['for-each-ref'], other);
    p.g(['tag', 'v1']);
    p.merged('A-1');
    const push = (...args: string[]) => spawnSync('git', ['-C', p.repo, 'push', ...args], { encoding: 'utf8', env: { ...p.env, ...codexChat(p, null), ...PLACES } });
    for (const args of [['other', 'develop'], ['other', 'v1'], ['other', 'develop:batch/x'], [other, 'develop']]) {
      const r = push(...args);
      expect(r.status, args.join(' ')).not.toBe(0);
      expect(r.stderr, args.join(' ')).toContain('without your word only a push to origin goes on');
    }
    expect(p.g(['for-each-ref'], other)).toBe(before);
    const own = push('origin', 'develop');
    expect(own.status, own.stderr).toBe(0);
  });

  it('CDX-OWNER-NOTE-1: a push that overwrites or deletes something is refused, with no word, with a fresh "push", and when the Codex session cannot be read', () => {
    const p = automatic({ mode: 'owner' });
    p.g(['tag', 'v1']);
    p.g(['push', '-q', '--no-verify', 'origin', 'v1']);
    p.merged('A-1');
    p.g(['tag', '-f', 'v1']);
    p.g(['checkout', '-q', '--orphan', 'fresh']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'another history']);
    const refs = () => p.g(['for-each-ref'], p.remote);
    const before = refs();
    for (const [rows, reason] of [[null, 'overwrites or deletes'], [says('push'), 'overwrites or deletes'], [[asks('The build is green.')], 'Your newest words in the Codex chat do not let it through']] as const)
      for (const args of [[FORCE, 'origin', 'fresh:develop'], ['origin', '+fresh:develop'], [FORCE, 'origin', 'v1'], ['origin', '--delete', 'develop'], ['origin', 'develop:refs/heads/more', '+fresh:develop']]) {
        const r = spawnSync('git', ['-C', p.repo, 'push', ...args], { encoding: 'utf8', env: { ...p.env, ...codexChat(p, rows as Row[] | null), ...PLACES } });
        expect(r.status, args.join(' ')).not.toBe(0);
        expect(r.stderr, args.join(' ')).toContain(reason);
      }
    expect(refs()).toBe(before);
  });

  it('CDX-OWNER-NOTE-1: a session that cannot be read opens nothing past a held push.mode, borrowed settings, unknown refs or a session that is not Codex', () => {
    const p = automatic({ mode: 'threshold', minTasks: 2 });
    p.merged('A-1');
    const before = p.onRemote();
    const refused = (reason: string, extra: NodeJS.ProcessEnv = {}) => {
      const r = p.silent('develop', extra);
      expect(r.code, reason).not.toBe(0);
      expect(r.all).toContain(reason);
      expect(p.onRemote()).toBe(before);
    };
    refused('1 of 2 merged tasks');
    const other = path.join(p.folder, 'other.config.json');
    fs.writeFileSync(other, JSON.stringify({ baseBranch: 'develop', push: { mode: 'owner' } }));
    refused("the settings read are not the project's own", { QUEUE_CONFIG: other });
    p.setPush({ mode: 'owner', chatWord: 'off' });
    refused('your settings let no word in a chat open a push');
    p.setPush({ mode: 'owner' });
    refused('do not show who started it', above(p, UNCLEAR));
    fs.writeFileSync(p.prePush(), `#!/bin/sh\n${APB().OLD_BLOCKS[0]}`, { mode: 0o755 });
    refused('does not say what is pushed');
  });

  it('with Claude Code as the host nothing changes: git asks no program, whatever push.mode says', () => {
    for (const push of [{ mode: 'threshold', minTasks: 9 }, { mode: 'owner' }]) {
      const p = automatic(push, 'claude');
      APB().install(p.hooksDir());
      p.merged('A-1');
      const fake = fakeNode(p);
      const r = p.silent('develop', { ...above(p, 'claude.exe,WindowsTerminal.exe'), ...fake.env });
      expect([r.code, r.all]).toEqual([0, '']);
      expect(fs.existsSync(fake.ran)).toBe(false);
    }
  });

  it('settings that cannot be read, or that the push itself points at, are no word: the owner\'s own is needed', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    const before = p.onRemote();
    const other = path.join(p.folder, 'other.config.json');
    fs.copyFileSync(path.join(p.repo, 'queue.config.json'), other);
    p.setPush({ mode: 'owner' });
    const steered = p.silent('develop', { QUEUE_CONFIG: other });
    expect(steered.code).not.toBe(0);
    expect(steered.all).toContain('cannot be read');
    fs.writeFileSync(path.join(p.repo, 'queue.config.json'), '{');
    const broken = p.silent();
    expect(broken.code).not.toBe(0);
    expect(broken.all).toContain('push stopped');
    expect(p.onRemote()).toBe(before);
  });

  it('red gates, or missing ones where they are required, let nothing through in either mode', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    const before = p.onRemote();
    const health = path.join(p.folder, 'base-health.json');
    for (const mode of ['per-merge', 'threshold']) {
      p.setPush({ mode, minTasks: 1 });
      fs.writeFileSync(health, RED(p.tip()));
      const red = p.silent();
      expect(red.code, mode).not.toBe(0);
      expect(red.all).toContain('base is red');
      fs.rmSync(health);
    }
    fs.writeFileSync(path.join(p.repo, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', gates: { full: ['npm test'] }, push: { mode: 'per-merge', prepush: 'npm run fast' } }));
    const missing = p.silent();
    expect(missing.code).not.toBe(0);
    expect(missing.all).toContain('push.mode per-merge does not let it through');
    expect(p.onRemote()).toBe(before);
  });

  it('the mode opens the base on its own remote alone: another branch, a delete, a rewrite, two refs or another remote needs the owner', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    const before = p.onRemote();
    const raw = (...args: string[]) => {
      const r = spawnSync('git', ['-C', p.repo, 'push', ...args], { encoding: 'utf8', env: { ...p.env, ...above(p, CODEX), ...PLACES } });
      return { code: r.status, all: `${r.stdout}${r.stderr}` };
    };
    p.g(['remote', 'add', 'other', p.remote]);
    p.g(['branch', 'topic']);
    for (const args of [['origin', 'topic'], ['origin', 'develop', 'topic'], ['other', 'develop'], ['origin', '--delete', 'develop']]) {
      const r = raw(...args);
      expect(r.code, args.join(' ')).not.toBe(0);
      expect(r.all, args.join(' ')).toContain('push stopped');
    }
    p.g(['checkout', '-q', '--orphan', 'fresh']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'merge A-2', '-m', 'Queue-Task: A-2']);
    p.g(['branch', '-f', 'develop', 'fresh']);
    const rewrite = raw(['--', 'force'].join(''), 'origin', 'develop');
    expect(rewrite.code).not.toBe(0);
    expect(rewrite.all).toContain('fast-forward');
    expect(p.onRemote()).toBe(before);
  });

  it('what the remote has is what git says, not the tracking ref: a deleted or moved ref skips no check, and only a remote with no base is a first push', () => {
    const p = automatic({ mode: 'threshold', minTasks: 2 });
    p.merged('A-1');
    const before = p.onRemote();
    const tracking = 'refs/remotes/origin/develop';
    for (const change of [['update-ref', '-d', tracking], ['update-ref', tracking, 'develop']]) {
      p.g(change);
      const r = p.silent();
      expect(r.code, change.join(' ')).not.toBe(0);
      expect(r.all, change.join(' ')).toContain('1 of 2 merged tasks');
    }
    expect(p.onRemote()).toBe(before);
    p.g(['update-ref', tracking, before]);
    p.g(['update-ref', '-d', 'refs/heads/develop'], p.remote);
    const first = p.silent();
    expect(first.code, first.all).toBe(0);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('an up-to-date push goes through, since git names no ref for it; refs that could not be read do not count as none', () => {
    const p = automatic({ mode: 'threshold', minTasks: 2 });
    const block = fs.readFileSync(p.prePush(), 'utf8');
    const sent = path.join(p.folder, 'sent.txt');
    fs.writeFileSync(p.prePush(), `#!/bin/sh\ncat > "${sent.split(path.sep).join('/')}"\n`, { mode: 0o755 });
    expect(p.silent().code).toBe(0);
    expect(fs.readFileSync(sent, 'utf8')).toBe('');
    fs.writeFileSync(p.prePush(), block, { mode: 0o755 });
    for (const push of [{ mode: 'threshold', minTasks: 2 }, { mode: 'per-merge' }, { mode: 'owner' }]) {
      p.setPush(push);
      const r = p.silent();
      expect(r.code, r.all).toBe(0);
    }
    p.setPush({ mode: 'per-merge' });
    fs.writeFileSync(p.prePush(), `#!/bin/sh\ncat() { return 1; }\n${APB().BLOCK}`, { mode: 0o755 });
    const unread = p.silent();
    expect(unread.code).not.toBe(0);
    expect(unread.all).toContain('does not say what is pushed');
  });

  it('a red base in the project\'s own queue holds the push, also when another queue of the repo recorded Codex last', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    fs.writeFileSync(path.join(p.repo, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', dataFolder: 'data', push: { mode: 'per-merge' } }));
    const own = path.join(p.repo, 'data');
    fs.mkdirSync(own);
    fs.writeFileSync(path.join(own, 'orchestrator.json'), JSON.stringify({ session: 's', host: 'claude' }));
    fs.writeFileSync(path.join(own, 'base-health.json'), RED(p.tip()));
    const r = p.silent();
    expect(r.code).not.toBe(0);
    expect(r.all).toContain('base is red');
    expect(p.onRemote()).not.toBe(p.tip());
  });

  // modeLetsPush asks the guard's functions in the order of hook-push-guard.mjs tipState, pushVerdict and batchQuestion: a rule
  // changed in one place alone fails here.
  it('push.mode lets a push go under Codex exactly when Claude Code\'s push guard has no question about it', async () => {
    const lib = globalThis as Record<string, unknown>;
    lib.RAVENSEAT_HOOK_LIBRARY = true;
    const guard = await import('../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    delete lib.RAVENSEAT_HOOK_LIBRARY;
    const { modeLetsPush } = require('../../../plugin/scripts/orchestrator/lib/pushBatch.js');
    const p = automatic({ mode: 'threshold' });
    const git = require('../../../plugin/scripts/orchestrator/lib/queueGit.js').makeGit(p.repo);
    const health = path.join(p.folder, 'base-health.json');
    const THRESHOLD = { mode: 'threshold', minTasks: 2 };
    const PER_MERGE = { mode: 'per-merge' };
    let asked = 0;
    const both = (push: Record<string, unknown>, { base = '', gates = {} }: { base?: string; gates?: Record<string, unknown> } = {}) => {
      if (base) fs.writeFileSync(health, base);
      else fs.rmSync(health, { force: true });
      const cfg = { baseBranch: 'develop', branchPrefix: 'queue/', remote: 'origin', gates, push };
      const cwd = `${p.repo}${'/.'.repeat((asked += 1))}`; // the guard's git remembers its answers per folder name
      const seams = { gh: null, folder: () => p.folder, memo: new Map() };
      const question = guard.pushVerdict(cwd, cfg, {}, true, seams) ?? guard.batchQuestion(cwd, cfg, null, seams);
      const was = p.g(['rev-parse', 'refs/remotes/origin/develop']);
      return { claude: question === null, codex: modeLetsPush({ cfg, folder: p.folder, git, sha: p.tip(), to: 'develop', was }).ok };
    };
    const GO = { claude: true, codex: true };
    const HELD = { claude: false, codex: false };
    p.merged('A-1');
    expect(both(THRESHOLD), 'one task').toEqual(HELD);
    expect(both(PER_MERGE), 'one task, per-merge').toEqual(GO);
    p.merged('A-2');
    expect(both(THRESHOLD), 'two tasks').toEqual(GO);
    for (const push of [THRESHOLD, PER_MERGE]) {
      expect(both(push, { base: RED(p.tip()) }), `${push.mode}: red base`).toEqual(HELD);
      expect(both(push, { base: '{' }), `${push.mode}: unreadable base check`).toEqual(HELD);
      expect(both({ ...push, prepush: 'npm run fast' }, { gates: { full: ['npm test'] } }), `${push.mode}: no gate`).toEqual(HELD);
    }
    p.g(['commit', '-q', '--allow-empty', '-m', 'by hand']);
    for (const push of [THRESHOLD, PER_MERGE]) expect(both(push), `${push.mode}: a commit from outside`).toEqual(HELD);
    p.merged('A-3');
    p.g(['update-ref', 'refs/remotes/origin/develop', p.g(['commit-tree', 'develop^{tree}', '-p', 'develop~1', '-m', 'theirs'])]);
    for (const push of [THRESHOLD, PER_MERGE]) expect(both(push), `${push.mode}: the remote is ahead`).toEqual(HELD);
  });

  it('push.mode opens nothing for another client above the host, and per-merge opens the base for Antigravity as it does for Codex', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    expect(p.silent('develop', above(p, 'codex.exe,claude.exe,WindowsTerminal.exe')).code).not.toBe(0);
    expect(p.silent('develop', above(p, 'agy.exe,WindowsTerminal.exe')).code).not.toBe(0);
    record(p, 'antigravity');
    expect(p.silent('develop', above(p, CODEX)).code).not.toBe(0);
    expect(p.onRemote()).not.toBe(p.tip());
    const own = p.silent('develop', above(p, 'agy.exe,WindowsTerminal.exe'));
    expect(own.code, own.all).toBe(0);
    expect(p.onRemote()).toBe(p.tip());
  });

  it('a hook with the earlier block says nothing about what is pushed, so the owner\'s word is needed until the next pulse renews it', () => {
    const p = automatic({ mode: 'per-merge' });
    p.merged('A-1');
    fs.writeFileSync(p.prePush(), `#!/bin/sh\n${APB().OLD_BLOCKS[0]}`, { mode: 0o755 });
    const old = p.silent();
    expect(old.code).not.toBe(0);
    expect(old.all).toContain('does not say what is pushed (one from an earlier version never does; the next "ravenseat orchestrator pulse" renews it)');
    record(p, 'codex');
    expect(APB().status(p.hooksDir())).toBe('installed');
    expect(p.silent().code).toBe(0);
  });

  it('a hand-made worktree of the same repo is refused too, and a track worktree is refused as before', () => {
    const p = project();
    record(p, 'codex');
    const mine = p.push(p.worktree('mine'), 'queue/mine', above(p, CODEX));
    expect(mine.code).not.toBe(0);
    expect(mine.all).toContain('runs under "codex"');
    const track = p.worktree('A');
    expect(p.prepare(track, 'A').code).toBe(0);
    const stopped = p.push(track, 'queue/A', above(p));
    expect(stopped.code).not.toBe(0);
    expect(stopped.all).toContain("this is a queue track's worktree");
  });

  it('a check that cannot run or does not answer refuses, also from the owner\'s own terminal', () => {
    const p = project();
    record(p, 'codex');
    const text = fs.readFileSync(marker(p), 'utf8');
    for (const [i, broken] of ['', `${p.folder}/gone.cjs\n${cursor(p)}\n`].entries()) {
      fs.writeFileSync(marker(p), broken);
      const r = p.push(p.repo, `broken${i}`, above(p));
      expect(r.code).not.toBe(0);
      expect(r.all).toContain('push stopped');
    }
    fs.writeFileSync(marker(p), text);
    const fake = fakeNode(p);
    expect(p.push(p.repo, 'fake', { ...above(p), ...fake.env }).code).not.toBe(0);
    expect(fs.existsSync(fake.ran)).toBe(true);
    // A recorded host that cannot be read is not Claude Code.
    fs.writeFileSync(cursor(p), '{');
    expect(p.push(p.repo, 'cursor', above(p, 'claude.exe,WindowsTerminal.exe')).code).not.toBe(0);
  });

  it('Claude Code as the host: no marker, no node started, one git call as before, and the push goes through', () => {
    const p = project();
    APB().install(p.hooksDir());
    expect(record(p, 'claude')).toBeNull();
    expect(fs.existsSync(marker(p))).toBe(false);
    const fake = fakeNode(p);
    const r = p.push(p.repo, 'claude', { ...above(p, 'claude.exe,WindowsTerminal.exe'), ...fake.env });
    expect(r.code, r.all).toBe(0);
    expect(r.all).toBe('');
    expect(fs.existsSync(fake.ran)).toBe(false);
    const calls = (b: string) => b.match(/\$\(\w+/g);
    expect(calls(APB().BLOCK.split('ravenseat_host=')[0])).toEqual(calls(APB().OLD_BLOCKS.at(-1)));
  });

  it('a host that is Claude Code again without a pulse (fill wrote the cursor) is let through, and the next sync takes the marker away', () => {
    const p = project();
    record(p, 'codex');
    fs.writeFileSync(cursor(p), JSON.stringify({ session: 't', host: 'claude' }));
    const r = p.push(p.repo, 'back', above(p, 'claude.exe,WindowsTerminal.exe'));
    expect(r.code, r.all).toBe(0);
    record(p, 'claude');
    expect(fs.existsSync(marker(p))).toBe(false);
  });

  it('a stop that cannot be put in place is said: no git folder, or a pre-push that is not a shell script', () => {
    const p = project();
    expect(APB().syncHost(p.folder, 'codex', cursor(p))).toMatch(/^WARNING: .*push/);
    expect(APB().syncHost(p.folder, 'claude', cursor(p))).toBeNull();
    fs.mkdirSync(p.hooksDir(), { recursive: true });
    fs.writeFileSync(p.prePush(), '#!/usr/bin/env node\n');
    expect(record(p, 'codex')).toMatch(/^WARNING: .*not a shell script/);
  });

  it('ravenseat orchestrator pulse writes the marker for another host and removes it when Claude Code takes over', () => {
    const p = project();
    const NODE_OPTIONS = agyCanHost(p);
    const pulse = (session: string, host: string, names?: string) =>
      p.run(['orchestrator', 'pulse', '--session', session, '--host', host], p.folder, { NODE_OPTIONS, TEST_PROGRAMS_ABOVE: names });
    const agy = pulse('one', 'antigravity', 'agy.exe,WindowsTerminal.exe');
    expect(agy.all).toContain('host antigravity');
    expect(fs.existsSync(marker(p)), agy.all).toBe(true);
    const stopped = p.push(p.repo, 'agy', above(p, 'agy.exe,WindowsTerminal.exe'));
    expect(stopped.code).not.toBe(0);
    expect(stopped.all).toContain('runs under "antigravity"');
    const claude = pulse('two', 'claude', 'claude.exe,WindowsTerminal.exe');
    expect(claude.all).toContain('host claude');
    expect(fs.existsSync(marker(p))).toBe(false);
  });

  // SELF-LIVE-AGY: here because it needs the same pulse; the words are unit tested in lib/__tests__/antigravityHostLive.test.ts.
  it('an Antigravity takeover says once per session which guards are not there, and Claude Code says nothing of it', () => {
    const p = project();
    const home = path.join(p.folder, 'agy-home');
    const pulse = (session: string, host: string, program: string) => {
      const r = p.run(['orchestrator', 'pulse', '--session', session, '--host', host], p.folder, {
        NODE_OPTIONS: agyCanHost(p), TEST_PROGRAMS_ABOVE: `${program},WindowsTerminal.exe`, HOME: home, USERPROFILE: home,
      });
      expect(r.all).toContain(`host ${host}`);
      return r.all;
    };
    expect(pulse('one', 'claude', 'claude.exe')).not.toContain('Good to know');
    expect(pulse('two', 'antigravity', 'agy.exe').split("Good to know: Ravenseat's hooks are not set up for Antigravity here")).toHaveLength(2);
    expect(pulse('two', 'antigravity', 'agy.exe')).not.toContain('Good to know');
    // Installed for the user (`--scope global`): the session has the hooks, a builder may not.
    const plugin = path.join(home, '.gemini', 'config', 'plugins', 'ravenseat');
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(path.join(plugin, 'hooks.json'), '{}');
    expect(pulse('three', 'antigravity', 'agy.exe')).toContain("Good to know: When this project's .agents has Ravenseat's hooks, each builder Ravenseat starts gets them in its worktree");
  });

  it('ravenseat fill that records another host writes the marker too, before any pulse, and takes it away again (PL-FINDING-408)', () => {
    const p = project();
    const NODE_OPTIONS = agyCanHost(p);
    const live = (host: string) => fs.writeFileSync(cursor(p), JSON.stringify({ session: 's', host, updated: new Date().toISOString() }));
    const fill = (session: string, host: string, names: string) =>
      p.run(['fill', '--scratchpad', p.scratch], p.folder, { NODE_OPTIONS, TEST_PROGRAMS_ABOVE: names, QUEUE_SESSION: session, RAVENSEAT_HOST: host });
    live('claude');
    const agy = fill('one', 'antigravity', 'agy.exe,WindowsTerminal.exe');
    expect(JSON.parse(fs.readFileSync(cursor(p), 'utf8')).host, agy.all).toBe('antigravity');
    expect(fs.existsSync(marker(p)), agy.all).toBe(true);
    const claude = fill('two', '', 'claude.exe,WindowsTerminal.exe');
    expect(JSON.parse(fs.readFileSync(cursor(p), 'utf8')).host, claude.all).toBe('claude');
    expect(fs.existsSync(marker(p)), claude.all).toBe(false);
  });

  it('two queues of one repo: each has its own line, and the marker stays until neither records another client', () => {
    const p = project();
    const temp = path.join(p.folder, 'temp-orchestrator.json');
    record(p, 'codex');
    const lines = () => fs.readFileSync(marker(p), 'utf8').trim().split('\n').slice(1);
    expect(record(p, 'claude', CLAUDE, temp)).toMatch(/^WARNING: .*another queue.*orchestrator\.json.*codex/);
    expect(lines()).toEqual([cursor(p)]);
    for (const again of [1, 2]) {
      expect(record(p, 'antigravity', CLAUDE, temp), String(again)).toBeNull();
      expect(lines()).toEqual([cursor(p), temp]);
    }
    // The first queue goes back to Claude Code: the second one still holds the stop, for a push under Claude Code too.
    expect(record(p, 'claude')).toMatch(/^WARNING: .*temp-orchestrator\.json records antigravity/);
    expect(lines()).toEqual([temp]);
    expect(record(p, 'codex')).toBeNull();
    fs.writeFileSync(cursor(p), JSON.stringify({ session: 't', host: 'claude' }));
    fs.writeFileSync(marker(p), [fs.readFileSync(marker(p), 'utf8').split('\n')[0], cursor(p), temp, ''].join('\n'));
    const { hostIn } = require('../../../plugin/scripts/orchestrator/lib/hostPush.cjs');
    expect(hostIn(marker(p))).toBe('antigravity');
    fs.rmSync(temp);
    expect(hostIn(marker(p))).toBe('');
    fs.writeFileSync(temp, JSON.stringify({ host: 'claude' }));
    expect(hostIn(marker(p))).toBe('claude');
    // A record that cannot be read may be another client's; one that is gone, or names Claude Code, holds nothing.
    fs.writeFileSync(cursor(p), '{');
    expect(record(p, 'claude', CLAUDE, temp)).toMatch(/^WARNING: /);
    expect(fs.existsSync(marker(p))).toBe(true);
    fs.rmSync(cursor(p));
    expect(record(p, 'claude', CLAUDE, temp)).toBeNull();
    expect(fs.existsSync(marker(p))).toBe(false);
  });

  it('after "orchestrator stop" a caller nobody can place is recorded as Claude Code, and the stop stays until Claude Code or the owner\'s terminal pulses', () => {
    const p = project();
    record(p, 'codex');
    fs.rmSync(cursor(p));
    for (const by of [{ clients: [], complete: false }, { clients: ['codex', 'claude'], complete: true }]) {
      expect(record(p, 'claude', by)).toMatch(/^WARNING: .*still checked.*orchestrator pulse.*Only the owner deletes .*never an agent/);
      expect(fs.existsSync(marker(p))).toBe(true);
    }
    const unclear = p.push(p.repo, 'unclear', above(p, UNCLEAR));
    expect(unclear.code).not.toBe(0);
    expect(unclear.all).toContain('do not show');
    expect(p.push(p.repo, 'owner', above(p)).code).toBe(0);
    expect(record(p, 'claude', { clients: [], complete: true })).toBeNull();
    expect(fs.existsSync(marker(p))).toBe(false);
  });
});

describe('where it is installed', () => {
  // SAFETY-ALWAYS-ON-1 (owner 14.12, lib/alwaysOn.js): agentPushBlock.enabled false in the config is ignored.
  it('fill installs it in the main checkout, also with agentPushBlock.enabled false in the config (always on)', () => {
    const p = project({ agentPushBlock: { enabled: false } });
    p.run(['fill', '--scratchpad', p.scratch, '--max', '0']);
    expect(APB().status(p.hooksDir())).toBe('installed');
    p.run(['fill', '--scratchpad', p.scratch, '--max', '0']);
    expect(APB().status(p.hooksDir())).toBe('installed');
  });

  it('settings set agentPushBlock.enabled is refused, off also with the confirm flags, and on too (a read-only row)', () => {
    const p = project();
    const refused = p.run(['settings', 'set', 'agentPushBlock.enabled', 'off', '--i-understand', '--by', 'owner']);
    expect(refused.code).toBe(1);
    expect(refused.all).toContain('agentPushBlock.enabled is always on');
    const on = p.run(['settings', 'set', 'agentPushBlock.enabled', 'on']);
    expect(on.code).toBe(1);
    expect(on.all).toContain('Nothing was changed');
    const file = p.env.QUEUE_CONFIG as string;
    expect(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').not.toContain('agentPushBlock');
  });
});

describe('doctor', () => {
  it('the row: missing is INFO, installed is OK (also with the key off: always on), a non-shell pre-push is WARN', () => {
    const p = project();
    const { doctorRow, install } = APB();
    expect(doctorRow(p.repo, {}).status).toBe('INFO');
    install(p.hooksDir());
    expect(doctorRow(p.repo, {}).status).toBe('OK');
    expect(doctorRow(p.repo, { agentPushBlock: { enabled: false } }).status).toBe('OK');
    fs.writeFileSync(p.prePush(), '#!/usr/bin/env node\n');
    const warn = doctorRow(p.repo, {});
    expect(warn.status).toBe('WARN');
    expect(warn.message).toContain('agents can push from git itself when the text guard does not see the command');
  });

  // BRIEF-STALE-1, through the real entry: a warning only (exit 0), and none when git cannot list the files.
  it('ravenseat doctor gives one WARN for a brief path that matches no tracked file, and still exits 0', () => {
    const p = project();
    const briefs = path.join(p.repo, 'docs', 'queue', 'briefs');
    fs.mkdirSync(briefs, { recursive: true });
    const env = { QUEUE_ROOT: p.repo, QUEUE_DOCTOR_CHECKS: 'briefs' };
    const rows = () => {
      const r = p.run(['doctor', '--json'], p.repo, env);
      expect(r.code, r.all).toBe(0);
      return JSON.parse(r.out).checks;
    };
    fs.writeFileSync(path.join(briefs, 'S-s.md'), '---\npaths: ["README.md", "lib/moved.js"]\n---\n1. Do the thing.\n');
    const found = rows();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ status: 'WARN', name: 'briefs', message: 'S-s.md: the path "lib/moved.js" matches no tracked file' });
    fs.renameSync(path.join(p.repo, '.git'), path.join(p.repo, 'git-gone'));
    expect(rows()).toEqual([]);
  });

  // SAFETY-ALWAYS-ON-1 acceptance 2: a config that still sets one of the six off gives one INFO line, no WARN.
  it('ravenseat doctor shows the hook row, one INFO line for keys set off (always on), no OFF warning, and writes nothing', () => {
    const p = project();
    const before = p.run(['doctor']);
    expect(before.all).toMatch(/agent push block not installed yet/);
    expect(before.all).not.toContain('always on');
    expect(fs.existsSync(p.prePush())).toBe(false);
    p.setConfig({ agentPushBlock: { enabled: false }, controlFiles: { guard: false } });
    const off = p.run(['doctor']);
    const lines = off.all.split('\n').filter((l) => l.includes('always on'));
    expect(lines, off.all).toHaveLength(1);
    expect(lines[0]).toContain('INFO');
    expect(lines[0]).toContain('agentPushBlock.enabled, controlFiles.guard are set off in queue.config.json');
    expect(off.all).not.toContain('AGENT PUSH BLOCK OFF');
    expect(off.all).not.toMatch(/weaker than the default: .*controlFiles\.guard/);
    expect(fs.existsSync(p.prePush())).toBe(false);
  });
});
