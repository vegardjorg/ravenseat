// =============================================================
// gateBaseEnvFlow.test.ts: gates.mjs gives its --quick/--full commands QUEUE_GATE_BASE, the commit to diff against.
//
// Why: a gate that runs only the tests a change can reach (`node scripts/test-changed.mjs --gate`) must diff against what
// the track forked from. In a track's worktree that is the fork point against the base branch; after `ravenseat merge`
// HEAD is the base branch, so it is the merge step's --track-base. With no own commits (the main checkout) there is no
// such commit and the variable is not set, also when the caller's environment had one: the gate must then run everything.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const GATES = path.join(path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator'), 'gates.mjs');
const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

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

/** Writes the QUEUE_GATE_BASE the gate command saw (or "unset") into the file named in argv[2]. */
const SHOW = "require('node:fs').writeFileSync(process.argv[2], process.env.QUEUE_GATE_BASE ?? 'unset');";

/** base1: writes the arguments after argv[2] into the file named in argv[2]: what the shell got after {base} was filled. */
const ARGS = "require('node:fs').writeFileSync(process.argv[2], process.argv.slice(3).join(' '));";

function project(gates?: (seen: string) => Record<string, unknown>) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-base-env-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const seen = path.join(folder, 'seen.txt');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'show.cjs'), SHOW);
  fs.writeFileSync(path.join(repo, 'args.cjs'), ARGS);
  g('add', '--', 'show.cjs', 'args.cjs');
  g('commit', '-q', '-m', 'start');
  const configFile = path.join(folder, 'queue.config.json');
  const own = gates ? gates(JSON.stringify(seen)) : { quick: [`node show.cjs ${JSON.stringify(seen)}`] };
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: own }));
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
    // A stale value from the caller must never reach the commands.
    QUEUE_GATE_BASE: 'stale-from-the-caller',
  };
  const runAs = (kind: string, ...extra: string[]) => {
    fs.rmSync(seen, { force: true });
    const r = spawnSync(process.execPath, [GATES, kind, '--cwd', repo, ...extra], { env: env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}`, base: fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : null };
  };
  const run = (...extra: string[]) => runAs('--quick', ...extra);
  /** The newest gate evidence entry: a quick run narrowed to its base names it (PUSH-HOLDS-CUT-2). */
  const evidence = () => GE.readStore(GE.storeFile(data)).entries.at(-1);
  return { g, run, runAs, repo, evidence };
}

describe('QUEUE_GATE_BASE for the gate commands', () => {
  it('a branch with its own commit gets the fork point; the base branch itself (no own commits) gets none', () => {
    const p = project();
    const fork = p.g('rev-parse', 'HEAD');
    let r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe('unset');

    p.g('switch', '-q', '-c', 'queue/A-1');
    fs.writeFileSync(path.join(p.g('rev-parse', '--show-toplevel'), 'a.txt'), 'a\n');
    p.g('add', '--', 'a.txt');
    p.g('commit', '-q', '-m', 'A');
    r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe(fork);
    // Nothing says that this command narrowed its run, so the evidence names no base.
    expect(p.evidence()).toMatchObject({ kind: 'quick', ok: true });
    expect(p.evidence()).not.toHaveProperty('base');
  });

  it('--track-base (the merge step after the merge) wins over the fork point', () => {
    const p = project();
    const fork = p.g('rev-parse', 'HEAD');
    const r = p.run('--track-base', fork, '--track-tip', fork);
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe(fork);
  });
});

describe('base1: the {base} placeholder in a gate command', () => {
  const targeted = (seen: string) => `node args.cjs ${seen} --changed {base} --passWithNoTests`;
  const both = (seen: string) => ({ quick: [targeted(seen)], full: [targeted(seen)] });
  const ownCommit = (p: ReturnType<typeof project>) => {
    const fork = p.g('rev-parse', 'HEAD');
    p.g('switch', '-q', '-c', 'queue/A-1');
    fs.writeFileSync(path.join(p.repo, 'a.txt'), 'a\n');
    p.g('add', '--', 'a.txt');
    p.g('commit', '-q', '-m', 'A');
    return fork;
  };

  it('a --quick run with a base fills {base} with the sha; with no base it runs the fallback (the whole suite) and says so', () => {
    const p = project(both);
    let r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe('--passWithNoTests');
    expect(r.all).toContain('{base}: this run has no base commit to diff against, so `node args.cjs');
    expect(p.evidence()).not.toHaveProperty('base');
    const fork = ownCommit(p);
    r = p.run();
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe(`--changed ${fork} --passWithNoTests`);
    expect(p.evidence()).toMatchObject({ kind: 'quick', ok: true, base: fork });
    // The result line keeps the configured text.
    expect(r.all).toContain('--changed {base} --passWithNoTests');
  });

  it('a --full run never fills it (the push proof runs everything), and gates.targeted false turns the filling off', () => {
    const p = project(both);
    ownCommit(p);
    let r = p.runAs('--full');
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe('--passWithNoTests');
    expect(r.all).toContain('{base}: a full run runs everything');
    const off = project((seen) => ({ ...both(seen), targeted: false }));
    ownCommit(off);
    r = off.run();
    expect(r.code, r.all).toBe(0);
    expect(r.base).toBe('--passWithNoTests');
    expect(r.all).toContain('{base}: gates.targeted is false');
  });

  it('a {base} outside a flag value has no fallback: the gate is red with the reason, the command never starts', () => {
    const p = project((seen) => ({ quick: [`node args.cjs ${seen} {base}`] }));
    const r = p.run();
    expect(r.code).toBe(1);
    expect(r.base).toBeNull();
    expect(r.all).toContain('GATE SETUP: the gate has {base} outside a flag value');
  });
});
