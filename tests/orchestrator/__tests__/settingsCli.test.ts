// =============================================================
// settingsCli.test.ts: `ravenseat settings` (read) and `ravenseat settings set` (cli/settings.mjs) against a temporary
// queue (plans/innstillinger-vurdering-2026-11-12.md, steps 4 and 5).
//
// Reading: lite hides the full-only rows behind one count line per category, --advanced marks the advanced rows, --all
// shows the full-only ones with the reason, --json gives the grouped rows.
// Writing, the weakening pattern (the plan's table, step 5):
//   (a) refused from a track worktree, whatever the flags say; and the push guard denies it to queue agents
//   (b) a weakening value is written with one WARNING line (SEC-EASE-1); with approvals.ask on, without
//       --i-understand --by owner it prints the warning texts and exits 1; nothing is written
//   (c) a stronger value (and a value that is no guard) needs no flag
//   (d) a weakening that goes through writes a setting-weakened row in the time log
//   (e) queue.config.json keeps its form: order, indentation, one-line lists and _comment keys
// and the row's store decides the file: queue.config.json or queue.json.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';
import { cleanGitEnv, copyRepoWithOrigin } from './fixtures/gitTemplate';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
let root = '';
let env: NodeJS.ProcessEnv = {};
const configFile = () => path.join(root, 'queue.config.json');
const timeLog = () => path.join(root, 'times.jsonl');
const queue = () => JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8'));
const logRows = () =>
  fs.existsSync(timeLog())
    ? fs
        .readFileSync(timeLog(), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

/** Runs queue.mjs async (spawnSync blocks the vitest worker on a loaded machine). */
const ravenseat = (args: string[], cwd = root) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [QUEUE, ...args], { cwd, env });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-settings-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: timeLog(),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  delete env.QUEUE_SESSION;
  fs.writeFileSync(configFile(), '{\n  "mode": "full"\n}\n');
  // The queue `ravenseat init` writes, by file (SEED-QUEUE-1). The
  // first-run test below still runs init itself. GL-1b: maxConcurrent pinned to the registry default (DEFAULT_LIMITS, 5):
  // since V4 the seed writes init's new-queue 3 (WIP-DEFAULT), which made the row "changed" and moved advise's "now".
  seedQueue(path.join(root, 'q'), { mode: 'full', limits: { maxConcurrent: 5 } });
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('ravenseat settings (read)', () => {
  it('lite: the full-only rows are left out with a count line, and advanced rows only with --advanced, marked', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "lite"\n}\n');
    const r = await ravenseat(['settings']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Mode: lite. Weakened guards: none.');
    expect(r.out).toContain('Limits and cost');
    expect(r.out).toMatch(/limits\.maxConcurrent +5/);
    expect(r.out).not.toContain('limits.maxDPlus');
    // SETTINGS-HIDE-1: only the public rows are listed; planReview.classes is the public full-only one.
    expect(r.out).toMatch(/\+ \d+ advanced \(--advanced\)/);
    // The same line first counts an advanced row of that category, when it has one (review.classK).
    expect(r.out).toMatch(/\+ (?:\d+ advanced \(--advanced\), )?1 full mode only \(--all\)/);
    expect(r.out).not.toContain('[advanced]');
    const adv = await ravenseat(['settings', '--advanced']);
    expect(adv.out).toMatch(/remote +origin .*\[advanced\]/);
    expect(adv.out).not.toContain('planReview.classes');
    const all = await ravenseat(['settings', '--all']);
    expect(all.out).toMatch(/planReview\.classes .*\[full mode only: /);
    // An internal row is not listed, not even with --all.
    expect(all.out).not.toContain('limits.maxDPlus');
    expect(all.out).not.toMatch(/^ +maxFixRounds /m);
  });

  it('a category, --changed and --json', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "full",\n  "gitSurface": "off",\n  "secretScan": { "enabled": false }\n}\n');
    const gates = await ravenseat(['settings', 'gates']);
    expect(gates.out.split('\n')).toContain('Gates');
    expect(gates.out).not.toContain('Tests and evidence');
    expect(gates.out).not.toContain('Limits and cost');
    const changed = await ravenseat(['settings', '--changed']);
    expect(changed.out).toMatch(/secretScan\.enabled +off .*\[weakened\]/);
    expect(changed.out).not.toContain('limits.maxConcurrent');
    // SETTINGS-HIDE-1: gitSurface is internal, so it has no row, but the first line still names it as weakened.
    expect(changed.out).not.toMatch(/^ +gitSurface /m);
    expect(changed.out.split('\n')[0]).toBe('Mode: full. Weakened guards: 2 (secretScan.enabled off, gitSurface off).');
    const json = JSON.parse((await ravenseat(['settings', '--json'])).out);
    expect(json.mode).toBe('full');
    expect(json.weakened.map((w: { key: string; internal?: boolean }) => [w.key, !!w.internal])).toEqual([
      ['secretScan.enabled', false],
      ['gitSurface', true],
    ]);
    expect(json.categories.map((c: { id: string }) => c.id)).toContain('guards');
  });

  // M1: one row in full, a key prefix as a list, and an unknown name with the nearest keys (exit 1).
  it('settings <key> shows one row in full; a prefix lists its rows; an unknown name suggests the nearest and exits 1', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "full",\n  "gitSurface": "off"\n}\n');
    const one = await ravenseat(['settings', 'gitSurface']);
    expect(one.code, one.err).toBe(0);
    expect(one.out).toContain('Git hooks and config (gitSurface)');
    expect(one.out).toContain('Now: off (set in queue.config.json). Weaker than the default.');
    expect(one.out).toContain('Default: warn.');
    expect(one.out).toContain('Protects against: ');
    expect(one.out).toContain('Change it: ravenseat settings set gitSurface <stop|warn|off>');
    // SETTINGS-HIDE-1: an internal row is still shown in full by its key, and says it is not listed.
    expect(one.out).toContain('Internal: not listed by ravenseat settings');
    // OUTSIDE-FIX-1: a row made on request (rowFor), which SETTINGS does not list, as `settings set` takes it.
    const model = await ravenseat(['settings', 'models.track']);
    expect(model.code, model.err).toBe(0);
    expect(model.out).toContain('Model for track (models.track)');
    const group = await ravenseat(['settings', 'push.']);
    expect(group.code, group.err).toBe(0);
    expect(group.out).toMatch(/push\.mode +/);
    expect(group.out).not.toMatch(/^ +push\.heldLine /m);
    expect(group.out).not.toMatch(/^ +gates\.quick /m);
    // A prefix with only internal rows is no list.
    expect((await ravenseat(['settings', 'learning.'])).code).toBe(1);
    const wrong = await ravenseat(['settings', 'push.mod']);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/No setting or category "push\.mod"\. Did you mean push\.mode/);
    // A category still works as before.
    expect((await ravenseat(['settings', 'gates'])).out.split('\n')).toContain('Gates');
  });
});

// SETTINGS-HIDE-1: `settings prune` shows the diff first and writes only with --yes, keeping the rest of the file.
describe('ravenseat settings prune', () => {
  it('lists the internal keys with their defaults, changes nothing without --yes, and removes them with it', async () => {
    // B7-SETTINGS-PRUNE-PERMS: only a key equal to its default goes; baseGate.timeoutSec 3600 and privatePaths stay.
    const text = '{\n  "mode": "full",\n  "gates": {\n    "quarantine": "off",\n    "timeoutSec": 600\n  },\n  "largeFileMb": 5,\n  "baseGate": { "timeoutSec": 3600 },\n  "privatePaths": ["notes/"],\n  "push": { "mode": "owner" }\n}\n';
    fs.writeFileSync(configFile(), text);
    const dry = await ravenseat(['settings', 'prune']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain('Would remove 1 internal setting(s) from queue.config.json');
    expect(dry.out).toContain('  - largeFileMb: 5 -> default 5');
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(text);
    const yes = await ravenseat(['settings', 'prune', '--yes']);
    expect(yes.code, yes.err).toBe(0);
    expect(yes.out).toContain('Removed 1 internal setting(s)');
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(text.replace('  "largeFileMb": 5,\n', ''));
    expect((await ravenseat(['settings', 'prune'])).out).toContain('Nothing to do.');
  });
});

describe('ravenseat settings set: the weakening pattern', () => {
  it('(a) is refused from a track worktree, also with the owner flags', async () => {
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: tree, stdio: 'pipe', env: cleanGitEnv() });
    g('init', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const before = fs.readFileSync(configFile(), 'utf8');
    for (const args of [
      ['settings', 'set', 'maxFixRounds', '4'],
      ['settings', 'set', 'gitSurface', 'off', '--i-understand', '--by', 'owner'],
      // SEC-EASE-1 review M1: the one-line weakening (no flags, approvals.ask off) never lets a track weaken a guard.
      ['settings', 'set', 'gitSurface', 'off'],
    ]) {
      const r = await ravenseat(args, tree);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toMatch(/track worktree/);
    }
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });

  // B7-SETTINGS-PRUNE-PERMS (audit 2.7): only a queue/ branch was refused; a linked worktree on a detached HEAD got through.
  it('(a) is refused from a linked worktree on a detached HEAD too', async () => {
    const tree = path.join(root, 'main-tree');
    fs.mkdirSync(tree);
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: tree, stdio: 'pipe', env: cleanGitEnv() });
    g('init', '-q', '-b', 'main');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const linked = path.join(root, 'linked');
    g('worktree', 'add', '-q', '--detach', linked);
    fs.writeFileSync(configFile(), '{\n  "mode": "full",\n  "gates": { "quarantine": "off" }\n}\n');
    const before = fs.readFileSync(configFile(), 'utf8');
    const r = await ravenseat(['settings', 'prune', '--yes'], linked);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/track worktree \(branch detached HEAD in a linked worktree\)/);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
  });

  it('(a) the push guard denies settings set to queue agents, whatever the flags', () => {
    for (const command of [
      'ravenseat settings set maxFixRounds 4',
      'ravenseat settings set gitSurface off --i-understand --by owner',
      'node scripts/orchestrator/queue.mjs settings set secretScan.enabled off --i-understand --by owner',
    ]) {
      expect(PG.assess(command, { agentType: 'track', branch: 'queue/A-1', environment: null })?.decision, command).toBe('deny');
    }
  });

  // SEC-EASE-1 (owner 17.12): with approvals.ask off (the default) a weakening is written with one WARNING line.
  it('(b0) a weakening value with approvals.ask off needs no --i-understand: written, one warning line, logged', async () => {
    // SEC-EASE-3 (owner 17.12): warn is the gitSurface default now, so off is the weaker value here.
    const r = await ravenseat(['settings', 'set', 'gitSurface', 'off']);
    expect(r.code, r.err).toBe(0);
    const warnings = (r.out + r.err).split('\n').filter((l) => l.startsWith('WARNING: this weakens a guard'));
    expect(warnings).toEqual([expect.stringContaining('(gitSurface off)')]);
    expect(r.out + r.err).not.toContain('STOP:');
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).gitSurface).toBe('off');
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([
      expect.objectContaining({ key: 'gitSurface', to: 'off', store: 'config' }),
    ]);
  });

  it('(b) with approvals.ask on, a weakening value without --i-understand --by owner prints the warning and exits 1; nothing is written', async () => {
    const cfg = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    fs.writeFileSync(configFile(), `${JSON.stringify({ ...cfg, approvals: { ask: true } }, null, 2)}\n`);
    const before = fs.readFileSync(configFile(), 'utf8');
    for (const extra of [[], ['--i-understand'], ['--by', 'owner'], ['--i-understand', '--by', 'agent']]) {
      const r = await ravenseat(['settings', 'set', 'gitSurface', 'off', ...extra]);
      expect(r.code, extra.join(' ')).toBe(1);
      const text = r.out + r.err;
      expect(text).toContain('STOP: this weakens a guard (gitSurface off).');
      expect(text).toContain('Protects against: A git hook or git setting added while a track ran');
      expect(text).toContain('Why not: Hooks and settings like core.hooksPath run code');
      expect(text).toContain('What changes: A changed hook or setting no longer stops receive');
      expect(text).toContain('Saved for the project (queue.config.json, remember to commit).');
      expect(text).toContain('settings set gitSurface off --i-understand --by owner');
    }
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });

  it('(c) a stronger value needs no flag, and neither does a value that is no guard', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "full",\n  "gitSurface": "off"\n}\n');
    const r = await ravenseat(['settings', 'set', 'gitSurface', 'warn']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).gitSurface).toBe('warn');
    const n = await ravenseat(['settings', 'set', 'maxFixRounds', '4']);
    expect(n.code, n.err).toBe(0);
    expect(n.out).toContain('maxFixRounds = 4');
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).maxFixRounds).toBe(4);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });

  it('(d) a confirmed weakening is written and logged as setting-weakened, with who and the old and new value', async () => {
    const r = await ravenseat(['settings', 'set', 'secretScan.enabled', 'off', '--i-understand', '--by', 'owner']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).secretScan).toEqual({ enabled: false });
    const rows = logRows().filter((x) => x.event === 'setting-weakened');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'setting-weakened', key: 'secretScan.enabled', from: true, to: false, by: 'owner', store: 'config' });
    expect(Date.parse(rows[0].time)).toBeGreaterThan(0);
  });

  // B7-SETTINGS-PRUNE-PERMS (audit 2.1): a BOM (Notepad, PowerShell) made the idleGuardDays parse throw; the write is
  // atomic (temp file and rename), so no temp file is left next to queue.config.json.
  it('(e0) a file with a leading BOM: settings set learning.idleGuardDays works and the file still parses', async () => {
    fs.writeFileSync(configFile(), '﻿{\n  "mode": "full",\n  "learning": { "idleGuardInfo": false }\n}\n');
    const before = fs.readdirSync(path.dirname(configFile())).sort();
    const r = await ravenseat(['settings', 'set', 'learning.idleGuardDays', '3']);
    expect(r.code, r.err).toBe(0);
    const after = JSON.parse(fs.readFileSync(configFile(), 'utf8').replace(/^﻿/, ''));
    expect(after.learning.idleGuardDays).toBe(3);
    expect(after.learning.idleGuardInfo).toBe(true);
    expect(after.mode).toBe('full');
    // No temp file of the tmp-and-rename write (lib/store/fileBackend.js tmpName: <file>.<pid>.<hex>.tmp) is left, and
    // nothing else was added next to the file (KS-S42, review tests#2 L2: say what the listing compare stands for).
    const listing = fs.readdirSync(path.dirname(configFile()));
    expect(listing.filter((n) => /^queue\.config\.json\.\d+\.[0-9a-f]+\.tmp$/.test(n))).toEqual([]);
    expect(listing.sort()).toEqual(before);
  });

  it('(e) queue.config.json keeps its order, indentation, one-line lists and _comment keys', async () => {
    const text = [
      '{',
      '    "_comment": "ours, see the team wiki",',
      '    "mode": "full",',
      '    "gates": { "quick": ["npm test"], "full": ["npm test", "npm run e2e"] },',
      '    "push": {',
      '        "mode": "owner",',
      '        "minTasks": 10',
      '    }',
      '}',
      '',
    ].join('\n');
    fs.writeFileSync(configFile(), text);
    const r = await ravenseat(['settings', 'set', 'push.minTasks', '5']);
    expect(r.code, r.err).toBe(0);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(text.replace('"minTasks": 10', '"minTasks": 5'));
    // PUSH-AUTO-SETUP-1: a push mode towards automatic is written only with the owner's line, which the log row keeps. A
    // line in the environment (a parent call's) is not this call's line.
    const kept = fs.readFileSync(configFile(), 'utf8');
    env.RAVENSEAT_OWNER_SAID = 'an older line';
    const no = await ravenseat(['settings', 'set', 'push.mode', 'threshold', '--i-understand', '--by', 'owner']);
    expect(no.code).toBe(1);
    expect(no.err).toContain('--owner-said');
    // What the change does is said both times: before the owner's line is asked for, and when it is written.
    const changes = 'threshold: the orchestrator pushes by itself when the batch is ready.';
    expect(no.err).toContain(changes);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(kept);
    const w = await ravenseat(['settings', 'set', 'push.mode', 'threshold', '--by', 'owner', '--owner-said', 'push when a batch is ready']);
    expect(w.code, w.err).toBe(0);
    expect(w.out).toContain(changes);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([
      expect.objectContaining({ key: 'push.mode', to: 'threshold', by: 'owner', said: 'push when a batch is ready' }),
    ]);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(
      text.replace('"minTasks": 10', '"minTasks": 5').replace('"mode": "owner"', '"mode": "threshold"'),
    );
  });

  it('writes to the store the row names: limits and auto-accept go to queue.json, not queue.config.json', async () => {
    const before = fs.readFileSync(configFile(), 'utf8');
    const l = await ravenseat(['settings', 'set', 'limits.maxConcurrent', '3']);
    expect(l.code, l.err).toBe(0);
    expect(queue().limits.maxConcurrent).toBe(3);
    // SEC-EASE-1: without the flags it is written with one warning line (approvals.ask off).
    const ok = await ravenseat(['settings', 'set', 'proposals.autoAccept.enabled', 'on']);
    expect(ok.out + ok.err).toContain('WARNING: this weakens a guard (proposals.autoAccept.enabled');
    expect(ok.code, ok.err).toBe(0);
    expect(queue().proposals.autoAccept.enabled).toBe(true);
    expect(logRows().filter((x) => x.event === 'setting-weakened').map((x) => [x.key, x.store])).toEqual([
      ['proposals.autoAccept.enabled', 'queue'],
    ]);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
  });

  it('refuses what it cannot set: an unknown key, a list, a read-only row and a bad value', async () => {
    for (const [args, message] of [
      [['settings', 'set', 'noSuchKey', '1'], /unknown setting noSuchKey/],
      [['settings', 'set', 'protectedPaths', '[]'], /edit it in queue\.config\.json/],
      [['settings', 'set', 'baseBranch', 'dev'], /read only/],
      [['settings', 'set', 'gitSurface', 'sometimes'], /stop, warn or off/],
      [['settings', 'set', 'limits.maxDPlus', '9'], /cannot be larger than maxConcurrent/],
      [['settings', 'set', 'gitSurface'], /settings set <key> <value>/],
    ] as [string[], RegExp][]) {
      const r = await ravenseat(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(message);
    }
  });
});

// Step B of the settings work: the older commands that write a setting go through the same rule (one shared check in
// cli/settings.mjs), so `settings set` is not the only door that asks.
describe('the older commands follow the same weakening rule', () => {
  it('proposals auto on without --i-understand --by owner prints the warning and exits 1; nothing is written', async () => {
    for (const extra of [[], ['--i-understand'], ['--by', 'owner']]) {
      const r = await ravenseat(['proposals', 'auto', 'on', ...extra]);
      expect(r.code, extra.join(' ')).toBe(1);
      const text = r.out + r.err;
      expect(text).toContain('STOP: this weakens a guard (proposals.autoAccept.enabled on).');
      expect(text).toContain('Protects against: Tasks proposed by agents that start without you seeing them first.');
      expect(text).toContain('Saved only for you (queue.json).');
      expect(text).toContain('Confirm with: ravenseat proposals auto on --i-understand --by owner');
    }
    expect(queue().proposals?.autoAccept?.enabled).not.toBe(true);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });

  it('proposals auto on with the owner flags writes it and logs setting-weakened; off and the other rules need no flag', async () => {
    const ok = await ravenseat(['proposals', 'auto', 'on', '--classes', 'K,U', '--i-understand', '--by', 'owner']);
    expect(ok.code, ok.err).toBe(0);
    expect(queue().proposals.autoAccept).toMatchObject({ enabled: true, classes: ['K', 'U'] });
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([
      expect.objectContaining({ key: 'proposals.autoAccept.enabled', from: false, to: true, by: 'owner', store: 'queue' }),
    ]);
    // Already on: on again (with other rules) is no new weakening.
    expect((await ravenseat(['proposals', 'auto', 'on', '--max-estimate', '30'])).code).toBe(0);
    expect((await ravenseat(['proposals', 'auto', 'off'])).code).toBe(0);
    expect(queue().proposals.autoAccept.enabled).toBe(false);
    expect((await ravenseat(['proposals', 'auto', '--classes', 'K'])).code).toBe(0);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toHaveLength(1);
  });

  it('proposals auto on is refused from a track worktree, also with the owner flags', async () => {
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: tree, stdio: 'pipe', env: cleanGitEnv() });
    g('init', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const r = await ravenseat(['proposals', 'auto', 'on', '--i-understand', '--by', 'owner'], tree);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/track worktree/);
    expect(queue().proposals?.autoAccept?.enabled).not.toBe(true);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });

  it('limit and cloud set need no flag for a value that weakens nothing', async () => {
    const l = await ravenseat(['limit', 'maxConcurrent', '2']);
    expect(l.code, l.err).toBe(0);
    expect(queue().limits.maxConcurrent).toBe(2);
    const c = await ravenseat(['cloud', 'set', 'maxSessions', '2']);
    expect(c.code, c.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).cloud.maxSessions).toBe(2);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });
});

/** A git tree on a track branch, for the "refused from a track worktree" checks. */
function trackTree() {
  const tree = path.join(root, 'tree');
  fs.mkdirSync(tree);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: tree, stdio: 'pipe', env: cleanGitEnv() });
  g('init', '-q', '-b', 'queue/A-1');
  g('commit', '-q', '--allow-empty', '-m', 'start');
  return tree;
}

describe('mode lite is a confirmed weakening (owner decision 2026-11-12)', () => {
  const weakened = () => logRows().filter((x) => x.event === 'setting-weakened');
  const mode = () => JSON.parse(fs.readFileSync(configFile(), 'utf8')).mode;

  it('mode lite on a full project without --i-understand --by owner prints the warning and exits 1; nothing is written', async () => {
    const before = fs.readFileSync(configFile(), 'utf8');
    for (const extra of [[], ['--i-understand'], ['--by', 'owner'], ['--i-understand', '--by', 'agent']]) {
      const r = await ravenseat(['mode', 'lite', ...extra]);
      expect(r.code, extra.join(' ')).toBe(1);
      const text = r.out + r.err;
      expect(text).toContain('STOP: this weakens a guard (mode lite).');
      expect(text).toContain('Protects against:');
      expect(text).toMatch(/gitSurface and dependencyFiles/);
      expect(text).toContain('Confirm with: ravenseat mode lite --i-understand --by owner');
    }
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(weakened()).toEqual([]);
  });

  it('with the owner flags it is written and logged; back to full and lite again on lite need no flag', async () => {
    const r = await ravenseat(['mode', 'lite', '--i-understand', '--by', 'owner']);
    expect(r.code, r.err).toBe(0);
    expect(mode()).toBe('lite');
    expect(weakened()).toEqual([expect.objectContaining({ key: 'mode', from: 'full', to: 'lite', by: 'owner', store: 'config' })]);
    expect((await ravenseat(['mode', 'lite'])).code).toBe(0);
    expect((await ravenseat(['mode', 'full'])).code).toBe(0);
    expect(mode()).toBe('full');
    expect(weakened()).toHaveLength(1);
  });

  // SEC-EASE-1: settings set asks for the flags only with approvals.ask on (off: one warning line, see (b0)).
  it('settings set mode lite follows the same rule, and an install without a mode key counts as full', async () => {
    const askOn = '{ "approvals": { "ask": true } }\n';
    fs.writeFileSync(configFile(), askOn);
    const r = await ravenseat(['settings', 'set', 'mode', 'lite']);
    expect(r.code).toBe(1);
    expect(r.out + r.err).toContain('STOP: this weakens a guard (mode lite).');
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(askOn);
    expect((await ravenseat(['mode', 'lite'])).code).toBe(1);
    expect(weakened()).toEqual([]);
  });

  it('is refused from a track worktree, also with the owner flags', async () => {
    const before = fs.readFileSync(configFile(), 'utf8');
    const r = await ravenseat(['mode', 'lite', '--i-understand', '--by', 'owner'], trackTree());
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/track worktree/);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(weakened()).toEqual([]);
  });

  it('the first run is not blocked: a fresh init writes lite with no flag; init --lite on an existing full project asks', async () => {
    // A new project: no queue yet and no mode of its own.
    fs.rmSync(path.join(root, 'q'), { recursive: true, force: true });
    fs.writeFileSync(configFile(), '{}\n');
    const first = await ravenseat(['init']);
    expect(first.code, first.err).toBe(0);
    expect(mode()).toBe('lite');
    // init --lite on a new project is the same first run.
    fs.rmSync(path.join(root, 'q'), { recursive: true, force: true });
    fs.writeFileSync(configFile(), '{}\n');
    expect((await ravenseat(['init', '--lite'])).code).toBe(0);
    expect(mode()).toBe('lite');
    expect(weakened()).toEqual([]);
    // An existing full project: init --lite is the switch, so it asks like mode lite.
    fs.writeFileSync(configFile(), '{\n  "mode": "full"\n}\n');
    const sw = await ravenseat(['init', '--lite']);
    expect(sw.code).toBe(1);
    expect(sw.out + sw.err).toContain('STOP: this weakens a guard (mode lite).');
    expect(sw.out + sw.err).toContain('Confirm with: ravenseat init --lite --i-understand --by owner');
    expect(mode()).toBe('full');
    const ok = await ravenseat(['init', '--lite', '--i-understand', '--by', 'owner']);
    expect(ok.code, ok.err).toBe(0);
    expect(mode()).toBe('lite');
    expect(weakened()).toEqual([expect.objectContaining({ key: 'mode', from: 'full', to: 'lite', by: 'owner' })]);
  });
});

describe('cloud.collect auto is a confirmed weakening (owner decision 2026-11-12)', () => {
  const weakened = () => logRows().filter((x) => x.event === 'setting-weakened');
  const collect = () => JSON.parse(fs.readFileSync(configFile(), 'utf8')).cloud?.collect;

  it('cloud set collect auto without the owner flags prints the warning and exits 1; nothing is written', async () => {
    // SEC-EASE-1: settings set keeps the flags only with approvals.ask on; cloud set keeps them always.
    const cfg = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    fs.writeFileSync(configFile(), `${JSON.stringify({ ...cfg, approvals: { ask: true } }, null, 2)}\n`);
    const before = fs.readFileSync(configFile(), 'utf8');
    for (const args of [['cloud', 'set', 'collect', 'auto'], ['settings', 'set', 'cloud.collect', 'auto']]) {
      const r = await ravenseat(args);
      expect(r.code, args.join(' ')).toBe(1);
      const text = r.out + r.err;
      expect(text).toContain('STOP: this weakens a guard (cloud.collect auto).');
      expect(text).toContain('Protects against:');
    }
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(weakened()).toEqual([]);
  });

  it('with the owner flags it is written and logged; off and ask need no flag', async () => {
    const r = await ravenseat(['cloud', 'set', 'collect', 'auto', '--i-understand', '--by', 'owner']);
    expect(r.code, r.err).toBe(0);
    expect(collect()).toBe('auto');
    expect(weakened()).toEqual([expect.objectContaining({ key: 'cloud.collect', from: 'ask', to: 'auto', by: 'owner' })]);
    expect((await ravenseat(['cloud', 'set', 'collect', 'off'])).code).toBe(0);
    expect((await ravenseat(['cloud', 'set', 'collect', 'ask'])).code).toBe(0);
    expect(collect()).toBe('ask');
    expect(weakened()).toHaveLength(1);
  });

  it('is refused from a track worktree, also with the owner flags', async () => {
    const r = await ravenseat(['cloud', 'set', 'collect', 'auto', '--i-understand', '--by', 'owner'], trackTree());
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/track worktree/);
    expect(collect()).toBeUndefined();
  });
});

describe('owner decision 2026-11-12: guidance quiet is no weakening', () => {
  it('guidance quiet needs no flag and logs nothing', async () => {
    const r = await ravenseat(['guidance', 'quiet']);
    expect(r.code, r.err).toBe(0);
    expect(queue().guidance).toBe('quiet');
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([]);
  });
});

// ROUTE-BOARD-1: who does what. The rules are in lib/__tests__/routeCommand.test.ts, the board's tab in boardPlugins.test.ts. No
// other client is started: the choices are the leading client with a model, and one that is always refused.
describe('ravenseat route', () => {
  // e2e-ok: the command, its file and its exit code are the subject
  it('acceptance 4: prints the rows, and one with a kind and a client changes one', async () => {
    const saved = () => JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    const before = await ravenseat(['route']);
    expect(before.code, before.err).toBe(0);
    for (const title of ['Build', 'Investigate', 'Review', 'Security review', 'Plan check', 'External review', 'Check of findings']) expect(before.out).toContain(title);
    expect(before.out.match(/A Codex reviewer can/g)).toHaveLength(1);
    expect(before.out.match(/One client is enough\. Mix them any way you like\./g)).toHaveLength(1); // no choice yet: once, not per row

    const set = await ravenseat(['route', 'review', 'claude', 'haiku']);
    expect(set.code, set.err).toBe(0);
    expect(saved().clientRoutes).toEqual({ review: { client: 'claude', model: 'haiku' } });
    expect((await ravenseat(['route'])).out).toContain('Review (review): Claude, model haiku.');

    // A name that is refused on every machine, whatever is installed on it.
    const refused = await ravenseat(['route', 'security', 'gemini']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('Nothing was changed.');
    expect(saved().clientRoutes).toEqual({ review: { client: 'claude', model: 'haiku' } });

    expect((await ravenseat(['route', 'reset'])).code).toBe(0);
    expect(saved()).toEqual({ mode: 'full' });
  });

  // XREVIEW-FRESH-EYES-1. e2e-ok: the state the command leaves in the data folder is the subject
  it('L2: a chosen agent for the external review makes it forget the reader it showed before, also when the choice is taken away at once', async () => {
    const state = path.join(root, 'q', 'adv-review.json');
    fs.writeFileSync(state, JSON.stringify({ seq: 0, reader: { name: 'codex', at: '2026-12-27T10:00:00.000Z' } }));
    const set = await ravenseat(['route', 'adversarial', 'claude']);
    expect(set.code, set.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).reader).toBeNull();
    expect((await ravenseat(['route', 'reset'])).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).reader).toBeNull();
  });

  // ROUTE-ADV-SAVE-1: also the way Settings on the board saves (adv-review-agents). The review reads the client set by hand first.
  // e2e-ok: the file the command writes is the subject
  it('settings set adversarialReview.agents takes clientRoutes.adversarial away, also when the list itself is the same', async () => {
    fs.writeFileSync(configFile(), JSON.stringify({ mode: 'full', clientRoutes: { adversarial: 'codex', review: 'codex' }, adversarialReview: { agents: ['claude'] } }, null, 2));
    const set = await ravenseat(['settings', 'set', 'adversarialReview.agents', 'claude']);
    expect(set.code, set.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ mode: 'full', clientRoutes: { review: 'codex' }, adversarialReview: { agents: ['claude'] } });
    expect(set.out).toMatch(/^clientRoutes\.adversarial was taken out of the file: .*codex/m);
    const again = await ravenseat(['settings', 'set', 'adversarialReview.agents', 'claude,codex']);
    expect(again.code, again.err).toBe(0);
    expect(again.out).not.toContain('clientRoutes.adversarial');
  });
});

// ST-1: the fit check. Read only: it lists the rows whose value differs from the advice for this machine and project,
// each with "Recommend: X, because Y" and the exact command, and writes no file.
describe('ravenseat settings advise (read only)', () => {
  const snapshot = () =>
    [configFile(), path.join(root, 'q', 'queue.json'), timeLog()].map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null));

  beforeEach(() => {
    env.QUEUE_MACHINE = 'mem=16,cores=4';
    fs.mkdirSync(path.join(root, 'supabase', 'migrations'), { recursive: true });
    fs.writeFileSync(timeLog(), `${JSON.stringify({ time: new Date().toISOString(), event: 'gate', kind: 'quick', exit: 0, duration_s: 400 })}\n`);
  });

  it('lists the differences with Recommend: X, because Y and the settings set command, and writes nothing', async () => {
    const before = snapshot();
    const r = await ravenseat(['settings', 'advise']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Recommend: 4, because .*4 cores, 16 GB/);
    expect(r.out).toContain('ravenseat settings set limits.maxConcurrent 4');
    expect(r.out).toMatch(/Recommend: supabase\/migrations, because /);
    expect(r.out).toContain('ravenseat settings set migrations.folder supabase/migrations');
    expect(r.out).toMatch(/Recommend: 1200, because .*400 s/);
    expect(r.out).toContain('ravenseat settings set gates.timeoutSec 1200');
    expect(r.out).not.toContain('gateQueue.enabled');
    expect(snapshot()).toEqual(before);
  });

  it('--json gives the same differences as data, and writes nothing', async () => {
    const before = snapshot();
    const r = await ravenseat(['settings', 'advise', '--json']);
    expect(r.code, r.err).toBe(0);
    const json = JSON.parse(r.out);
    const one = json.differences.find((d: { key: string }) => d.key === 'limits.maxConcurrent');
    expect(one).toMatchObject({ now: 5, suggest: 4, command: 'ravenseat settings set limits.maxConcurrent 4' });
    expect(one.line).toMatch(/^Recommend: 4, because /);
    expect(json.facts).toMatchObject({ memGb: 16, cores: 4, migrationsDir: 'supabase/migrations' });
    expect(snapshot()).toEqual(before);
  });

  // TUNE-OFFER: the Claude Code settings offers reach the text and --json output; a key a file sets is not offered.
  it('offers the Claude Code settings no file sets, in the text and as json.offers, and writes nothing', async () => {
    const claudeDir = path.join(root, 'claude-home');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{"cleanupPeriodDays": 90}');
    env.RAVENSEAT_CLAUDE_DIR = claudeDir; // this test only: beforeEach builds a new env
    const before = snapshot();
    const r = await ravenseat(['settings', 'advise']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Claude Code setting(s) to offer (accept-only; skip is fine)');
    expect(r.out).toMatch(/Offer: "subagentPromptCacheTtl": "5m" in .*, because /);
    expect(r.out).not.toContain('Offer: "cleanupPeriodDays"');
    const j = await ravenseat(['settings', 'advise', '--json']);
    expect(j.code, j.err).toBe(0);
    const json = JSON.parse(j.out);
    expect(json.offers.map((o: { key: string }) => o.key)).toEqual(['subagentPromptCacheTtl']);
    expect(json.offers[0]).toMatchObject({ suggest: '5m', suggestText: '"subagentPromptCacheTtl": "5m"' });
    expect(json.facts).toMatchObject({ freeMemGb: null, cpuBusyPct: null, otherProcesses: [] });
    expect(snapshot()).toEqual(before);
  });

  it('settings set --via advise records setting-changed with via advise', async () => {
    const r = await ravenseat(['settings', 'set', 'limits.maxConcurrent', '4', '--via', 'advise']);
    expect(r.code, r.err).toBe(0);
    expect(queue().limits.maxConcurrent).toBe(4);
    const row = logRows().find((x) => x.event === 'setting-changed');
    expect(row).toMatchObject({ key: 'limits.maxConcurrent', from: 5, to: 4, via: 'advise' });
    const plain = await ravenseat(['settings', 'set', 'limits.maxConcurrent', '3']);
    expect(plain.code, plain.err).toBe(0);
    expect(logRows().filter((x) => x.event === 'setting-changed')).toHaveLength(1);
  });
});

describe('push.mode from an unknown value in the file (PUSH-AUTO-SETUP-1)', () => {
  it('needs the owner line too, and the row keeps it', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "full",\n  "productionBranch": "main",\n  "push": { "mode": "bogus" }\n}\n');
    const production = 'Your production branch is the base branch: every merge then goes straight to production.';
    const no = await ravenseat(['settings', 'set', 'push.mode', 'per-merge', '--by', 'owner']);
    expect(no.code).toBe(1);
    expect(no.err).toContain(production);
    const r = await ravenseat(['settings', 'set', 'push.mode', 'per-merge', '--by', 'owner', '--owner-said', 'push after each merge']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(production);
    expect(logRows().filter((x) => x.event === 'setting-weakened')).toEqual([
      expect.objectContaining({ key: 'push.mode', to: 'per-merge', by: 'owner', said: 'push after each merge' }),
    ]);
  });
});

describe('settings set push.allowBranches (FLOW-FIX-1)', () => {
  it('adds only the batch branch to the list; a wider pattern is refused with the way to do it by hand, nothing written', async () => {
    fs.writeFileSync(configFile(), '{\n  "push": { "allowBranches": ["feat/*"] }\n}\n');
    const before = fs.readFileSync(configFile(), 'utf8');
    const no = await ravenseat(['settings', 'set', 'push.allowBranches', '*a*']);
    expect(no.code).toBe(1);
    expect(no.err + no.out).toContain('by hand in queue.config.json');
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    const yes = await ravenseat(['settings', 'set', 'push.allowBranches', 'ravenseat/batch-*']);
    expect(yes.code, yes.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).push.allowBranches).toEqual(['feat/*', 'ravenseat/batch-*']);
  });
});

describe('ravenseat setup --push against a real clone (PUSH-AUTO-SETUP-1)', () => {
  it('suggests from the reflog git push writes, refuses with no owner line, and writes the mode and the CI watch with it', async () => {
    const work = path.join(root, 'work');
    copyRepoWithOrigin(work, path.join(root, 'origin.git'), { files: { 'queue.config.json': '{\n  "baseBranch": "main"\n}\n', '.github/workflows/ci.yml': 'on: push\n' } });
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: work, encoding: 'utf8', stdio: 'pipe', env: cleanGitEnv(), windowsHide: true });
    for (let i = 0; i < 4; i += 1) {
      g('commit', '-q', '--allow-empty', '-m', `c${i}`);
      g('push', '-q', 'origin', 'main');
    }
    for (const k of Object.keys(env)) if (/^(QUEUE|RAVENSEAT)_/.test(k)) delete env[k];
    const SETUP = path.join(path.dirname(QUEUE), 'ravenseat.mjs');
    const setup = (...args: string[]) =>
      new Promise<{ code: number | null; out: string }>((resolve, reject) => {
        const p = spawn(process.execPath, [SETUP, 'setup', '--push', ...args], { cwd: work, env, windowsHide: true });
        let out = '';
        for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.on('error', reject);
        p.on('close', (code) => resolve({ code, out }));
      });
    const push = () => JSON.parse(fs.readFileSync(path.join(work, 'queue.config.json'), 'utf8')).push;
    const ask = await setup();
    expect(ask.code, ask.out).toBe(0);
    expect(ask.out).toContain('Suggested: 3, because the last 4 pushes');
    const no = await setup('per-merge');
    expect(no.code, no.out).toBe(1);
    expect(no.out).toContain('Nothing was changed');
    expect(push()).toBeUndefined();
    const yes = await setup('per-merge', '--by', 'owner', '--owner-said', 'push after each merge');
    expect(yes.code, yes.out).toBe(0);
    expect(push()).toEqual({ mode: 'per-merge', ciWatch: 'github' });
  });

  it('setup --preset team writes the batch branch beside the branches the file already allows (FLOW-FIX-1)', () => {
    const work = path.join(root, 'work');
    copyRepoWithOrigin(work, path.join(root, 'origin.git'), { files: { 'queue.config.json': '{\n  "push": { "allowBranches": ["feat/*", "a b,c"] }\n}\n' } });
    for (const k of Object.keys(env)) if (/^(QUEUE|RAVENSEAT)_/.test(k)) delete env[k];
    const r = spawnSync(process.execPath, [path.join(path.dirname(QUEUE), 'ravenseat.mjs'), 'setup', '--preset', 'team'], { cwd: work, env, encoding: 'utf8', windowsHide: true });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(work, 'queue.config.json'), 'utf8')).push).toEqual({ allowBranches: ['feat/*', 'a b,c', 'ravenseat/batch-*'], ciWatch: 'github', pr: 'draft' });
  });

  it('a plain setup asks on the first write and on a dry run, not on a later run', () => {
    const work = path.join(root, 'work');
    copyRepoWithOrigin(work, path.join(root, 'origin.git'), { files: { 'a.txt': 'a\n' } });
    for (const k of Object.keys(env)) if (/^(QUEUE|RAVENSEAT)_/.test(k)) delete env[k];
    const SETUP = path.join(path.dirname(QUEUE), 'ravenseat.mjs');
    const asks = (...args: string[]) =>
      execFileSync(process.execPath, [SETUP, 'setup', ...args], { cwd: work, env, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).includes('PUSH: ask the owner once');
    expect([asks('--dry'), asks(), asks(), asks('--dry')]).toEqual([true, true, false, true]);
  });
});

describe('push-check in push mode per-merge (general-RV62)', () => {
  // e2e-ok: the count, the exit code and the text come together only in the script. The rule: lib/__tests__/ownCommitsHold.test.ts.
  it('an own commit holds on top of the last gated merge and goes along under a green one; nobody is asked', () => {
    const work = path.join(root, 'work');
    copyRepoWithOrigin(work, path.join(root, 'origin.git'), { files: { 'a.txt': 'a\n' } });
    fs.writeFileSync(configFile(), JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', gates: { quick: ['node --version'] }, push: { mode: 'per-merge', controlsWarning: false } }));
    const data = path.join(root, 'q');
    // The local git user is the author of the own commit below (g).
    const own = cleanGitEnv({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', QUEUE_ROOT: work, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile(), QUEUE_GIT: work, QUEUE_TIME_LOG: timeLog(), QUEUE_TRANSCRIPTS: path.join(root, 'transcripts') });
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: work, encoding: 'utf8', stdio: 'pipe', env: cleanGitEnv(), windowsHide: true }).trim();
    const pushCheck = (node: string[] = [], ...args: string[]) => {
      const r = spawnSync(process.execPath, [...node, path.join(path.dirname(QUEUE), 'push-check.mjs'), ...args], { encoding: 'utf8', env: own, cwd: work, windowsHide: true });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };

    g('commit', '-q', '--allow-empty', '-m', 'docs: my own note');
    const held = pushCheck();
    expect(held.out).toMatch(/BLOCKED \(Your commit goes out with the next merge that passes its gate, or with a push by hand: [0-9a-f]{8} docs: my own note/);
    expect(held.out).toContain('1 of them hold the push');
    expect(held.out).not.toMatch(/ask the owner/i);
    expect(held.code).toBe(2);

    g('checkout', '-q', '-b', 'queue/A');
    g('commit', '-q', '--allow-empty', '-m', 'feat: A');
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', '--no-edit', 'queue/A');
    const green = { tip: g('rev-parse', 'main'), branch: 'main', status: 'green', at: new Date().toISOString() };
    fs.writeFileSync(path.join(data, 'base-health.json'), JSON.stringify({ current: green, history: [green] }));
    const free = pushCheck();
    expect(free.out).toContain('they go out with it');
    expect(free.out).not.toMatch(/not from the queue|ask the owner/i);
    expect(free.code, free.out).toBe(0);
    expect(free.out).toContain('Verdict: READY');

    // COUNT-FAIL-1: the same state, but `git rev-list --count` fails: said and BLOCKED, never READY or 0.
    const preload = path.join(root, 'no-count.cjs');
    fs.writeFileSync(
      preload,
      "const cp = require('node:child_process');\nconst real = cp.execFileSync;\n" +
        "cp.execFileSync = (file, args, o) => {\n  if (Array.isArray(args) && args.includes('rev-list') && args.includes('--count')) throw new Error('no count');\n  return real(file, args, o);\n};\n",
    );
    const failed = pushCheck(['--require', preload]).out;
    expect(failed).toMatch(/Verdict: BLOCKED \(.*could not count the commits origin\/main has that are not in main/);
    expect(failed).toContain('NB: could not count');
    expect(failed).toContain('/ could not count the commits unpushed');
    expect(failed).not.toMatch(/READY|\b0 (?:in total|commit\(s\))/);
    expect(JSON.parse(pushCheck(['--require', preload], '--json').out)).toMatchObject({ commits_total: null, back_origin: null, batch: { commits: null, verdict: 'BLOCKED' } });
  }, 120_000);
});

describe('one shared weakening rule, no copy', () => {
  // The older writers of a registry value call cli/settings.mjs guardWeakening; none has its own --i-understand check.
  const cli = (name: string) => fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', name), 'utf8');
  it.each([
    ['owner.mjs', 'proposals.autoAccept.enabled'],
    ['cost.mjs', 'limits.'],
    ['cloud.mjs', 'cloud.'],
  ])('%s uses guardWeakening and logWeakened from settings.mjs for %s', (file, key) => {
    const src = cli(file);
    expect(src).toMatch(/import \{ guardWeakening, logWeakened \} from '\.\/settings\.mjs';/);
    expect(src).toContain('guardWeakening(');
    expect(src).toContain(key);
    expect(src).not.toContain("'--i-understand'");
  });
  it('settings.mjs itself checks the flags in one place', () => {
    expect(cli('settings.mjs').match(/'--i-understand'/g)).toHaveLength(1);
  });
});
