// =============================================================
// guardLog.test.ts: the guards' own decisions in the time log (lib/guardLog.js), counted per track, and the config
// weakened outside the CLI.
//
// Why: an override or a denial that leaves no row cannot be measured, and the owner's next decision (whether to build
// approval with presence, plans/ekstern-saas-vurdering-2026-11-15.md bolk 10) waits on that number. A row names the
// guard, the rule, the agent type and the task, never the command or a file's content.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// TSTL-7: every folder this file makes is removed after it.
const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
/** A fresh temp folder with the prefix, removed after the file. */
function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = new Date('2026-11-17T10:00:00Z');

describe('a guard row', () => {
  it('has the guard, the rule, the decision, the agent type and the task, and nothing of the command', () => {
    const r = GL.row({ guard: 'push', rule: 'network-call', decision: 'deny', agentType: 'ravenseat:track', agentId: 'a1', task: 'A', now: NOW });
    expect(r).toEqual({
      schema_v: 1,
      time: NOW.toISOString(),
      wave: 'guard',
      track: 'A',
      event: 'guard-deny',
      guard: 'push',
      rule: 'network-call',
      agent_type: 'track',
      agent_id: 'a1',
    });
  });

  it('the main session is "main" with no task; an unknown rule reads as "other"', () => {
    const r = GL.row({ guard: 'push', rule: '', decision: 'ask', agentType: null, now: NOW });
    expect(r).toMatchObject({ event: 'guard-ask', agent_type: 'main', track: null, rule: 'other' });
    expect(r).not.toHaveProperty('agent_id');
  });

  it('a rule or guard name is cut to a plain word, so no command text can ride along', () => {
    const r = GL.row({ guard: 'write', rule: 'curl https://x.example/?k=secret', decision: 'deny', agentType: 'track', now: NOW });
    expect(JSON.stringify(r)).not.toContain('secret');
    expect(r.rule).toMatch(/^[a-z0-9-]+$/);
  });

  it('record appends one line to the log, and does nothing while guardLog.enabled is false', () => {
    const dir = tempDir('gl-');
    const log = path.join(dir, 'times.jsonl');
    GL.record({ guard: 'read', rule: 'private-path', decision: 'deny', agentType: 'track', task: 'A', now: NOW }, { log, cfg: {} });
    GL.record({ guard: 'read', rule: 'private-path', decision: 'deny', agentType: 'track', task: 'A', now: NOW }, { log, cfg: { guardLog: { enabled: false } } });
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'guard-deny', guard: 'read', rule: 'private-path', track: 'A' });
  });
});

describe('the counts per track', () => {
  const rows = [
    { time: '2026-11-17T09:00:00Z', event: 'guard-deny', guard: 'push', rule: 'network-call', track: 'A' },
    { time: '2026-11-17T09:01:00Z', event: 'guard-deny', guard: 'write', rule: 'control-file', track: 'A' },
    { time: '2026-11-17T09:02:00Z', event: 'guard-ask', guard: 'push', rule: 'push-batch', track: null },
    { time: '2026-11-17T09:03:00Z', event: 'guard-deny', guard: 'read', rule: 'auto-loaded', track: 'B' },
    { time: '2026-11-17T09:04:00Z', event: 'force-merged', track: 'C' },
    { time: '2026-11-01T09:00:00Z', event: 'guard-deny', guard: 'push', rule: 'network-call', track: 'OLD' },
    { time: '2026-11-17T09:05:00Z', event: 'done', track: 'A' },
  ];

  it('deny and ask per track, newest window only, with the rules; the main session as "main"', () => {
    const c = GL.counts(rows, { from: Date.parse('2026-11-10T00:00:00Z') });
    expect(c.total).toEqual({ deny: 3, ask: 1 });
    expect(c.byTrack).toEqual([
      { track: 'A', deny: 2, ask: 0, rules: ['control-file', 'network-call'] },
      { track: 'B', deny: 1, ask: 0, rules: ['auto-loaded'] },
      { track: 'main', deny: 0, ask: 1, rules: ['push-batch'] },
    ]);
    expect(c.overrides).toEqual([{ event: 'force-merged', count: 1 }]);
  });

  it('the doctor line says it in one sentence; nothing logged says so too', () => {
    const c = GL.counts(rows, { from: Date.parse('2026-11-10T00:00:00Z') });
    expect(GL.doctorText(c, 7)).toMatch(/3 denied and 1 asked in the last 7 days: A 2, B 1, main 1/);
    expect(GL.doctorText(GL.counts([], {}), 7)).toMatch(/no guard decisions/);
  });
});

describe('a weakened config with no setting-weakened row', () => {
  const weakened = [
    { key: 'secretScan.enabled', value: false },
    { key: 'agentGuard.enabled', value: false },
  ];
  it('names the weakened keys the CLI never logged; one logged through the CLI is fine', () => {
    const rows = [{ event: 'setting-weakened', key: 'secretScan.enabled', to: false }];
    expect(GL.outsideCli(weakened, rows)).toEqual(['agentGuard.enabled']);
  });

  it('one already reported with the same value is not reported again', () => {
    const rows = [{ event: 'config-changed-outside-cli', key: 'agentGuard.enabled', to: false }];
    expect(GL.outsideCli(weakened, rows)).toEqual(['secretScan.enabled']);
  });

  it('a logged weakening to another value does not cover this one', () => {
    const rows = [{ event: 'setting-weakened', key: 'secretScan.enabled', to: 'x' }];
    expect(GL.outsideCli([{ key: 'secretScan.enabled', value: false }], rows)).toEqual(['secretScan.enabled']);
  });
});

// B7-SETTINGS-PRUNE-PERMS (audit 2.4): receive checked only weakened rows (a hand-set tracks.launch went unseen), and
// protectedPaths was compared resolved, so a new default path in a plugin update read as a change outside the CLI.
describe('outsideCliFindings: what receive and doctor report as changed outside the CLI', () => {
  it('receive reports a tracks.launch change made outside the CLI, logged as the value in the file', () => {
    const cfg = { tracks: { launch: ['node', 'launch.mjs'] } };
    const found = GL.outsideCliFindings({ weakened: [], cfg, own: cfg, rows: [] });
    expect(found).toEqual([{ key: 'tracks.launch', value: ['node', 'launch.mjs'] }]);
    const text = GL.outsideCliText(found.map((f: { key: string }) => f.key), 'ravenseat');
    expect(text).toMatch(/^CONFIG CHANGED OUTSIDE THE CLI: tracks\.launch was changed/);
    expect(text).toContain('edited in queue.config.json by hand');
    expect(text).not.toContain('settings set <key>');
    // Once logged, the same value is not reported again.
    const row = GL.outsideCliRow('tracks.launch', found[0].value, { now: new Date('2026-12-17T00:00:00Z') });
    expect(GL.outsideCliFindings({ weakened: [], cfg, own: cfg, rows: [row] })).toEqual([]);
  });

  it('a hand edit of push.prepush (the shell command prepush runs) is reported like tracks.launch', () => {
    const cfg = { push: { prepush: 'npm test', prepushTimeoutSec: 600 } };
    const found = GL.outsideCliFindings({ weakened: [], cfg, own: cfg, rows: [] });
    expect(found).toEqual([{ key: 'push.prepush', value: 'npm test' }]);
    expect(GL.outsideCliText(['push.prepush'], 'ravenseat')).toContain('push.prepush is edited in queue.config.json by hand');
    expect(GL.outsideCliFindings({ weakened: [], cfg: { push: { prepush: null } }, own: {}, rows: [] })).toEqual([]);
  });

  it('a hand edit of a client\'s launcher command is reported for every client, the user\'s own too, without its value', () => {
    const launch = ['node', 'launch.mjs', '--token', 'fake-token-789'];
    const cfg = { clients: { codex: { autoLaunch: true, launch }, goose: { launch }, antigravity: { launch: null }, opencode: { launch: [] } } };
    const rows: unknown[] = [];
    const report = () => GL.outsideCliReport({ load: () => ({ weakened: [], cfg, own: cfg, rows }), append: (r: unknown) => rows.push(r) });
    expect(report().join()).toContain('clients.codex.launch, clients.goose.launch were changed');
    expect(JSON.stringify(rows)).not.toContain('fake-token-789');
    expect(report()).toEqual([]);
  });

  it('a new standard protected path gives no config-changed-outside-cli', () => {
    const own = { protectedPaths: ['hooks/', 'queue.config.json'] };
    // Logged once as the file writes it; the plugin then adds a default path, so the resolved list changes.
    const rows = [GL.outsideCliRow('protectedPaths', own.protectedPaths)];
    const resolvedAfterUpdate = [...own.protectedPaths, 'new-default/'];
    const weakened = [{ key: 'protectedPaths', value: resolvedAfterUpdate }];
    expect(GL.outsideCliFindings({ weakened, cfg: {}, own, rows })).toEqual([]);
    // A real edit of the file is still reported, with the file's value as `to`.
    const edited = { protectedPaths: ['hooks/'] };
    expect(GL.outsideCliFindings({ weakened, cfg: {}, own: edited, rows })).toEqual([{ key: 'protectedPaths', value: ['hooks/'] }]);
    // A row logged before (the resolved list) still covers it.
    expect(GL.outsideCli(weakened, [GL.outsideCliRow('protectedPaths', resolvedAfterUpdate)], { own: edited })).toEqual([]);
  });

  it('the fix names settings set only for keys it can write', () => {
    expect(GL.outsideCliFix(['secretScan.enabled'], 'ravenseat')).toBe(
      'ravenseat settings set <key> <value> --i-understand --by owner is the way that logs it',
    );
    const both = GL.outsideCliFix(['secretScan.enabled', 'merge.hooks.preGate'], 'ravenseat');
    expect(both).toContain('settings set <key>');
    expect(both).toContain('merge.hooks.preGate is edited in queue.config.json by hand');
  });
});

// KS-S42 (review B7-SETTINGS-PRUNE-PERMS gap#2 L1, tests#2 L1): receive's outsideCliLines (cli/merge/receiveChecks.mjs)
// hands its inputs to outsideCliReport. The success path is also spawned in tests/orchestrator/__tests__/receiveChecks.test.ts;
// here the Note on a failed check, which reverting the catch to `return []` would turn silent.
describe('outsideCliReport: the receive flow for config changed outside the CLI', () => {
  it('a finding: one row appended with the file value and where, and the CONFIG CHANGED line', () => {
    const appended: unknown[] = [];
    const cfg = { tracks: { launch: ['node', 'launch.mjs'] } };
    const lines = GL.outsideCliReport({ load: () => ({ weakened: [], cfg, own: cfg, rows: [] }), append: (r: unknown) => appended.push(r), where: 'receive', cli: 'ravenseat' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^CONFIG CHANGED OUTSIDE THE CLI: tracks\.launch was changed/);
    expect(appended).toEqual([expect.objectContaining({ event: 'config-changed-outside-cli', key: 'tracks.launch', where: 'receive' })]);
  });

  // cicd-RV79 (review KS-S42, reviewer-security L1): a command key's value can carry a token inline, so its row holds a
  // hash of the value, never the value; the hash still keeps the same value from being reported twice.
  it('a command key is logged as a hash of the value, never the value, and still reported once', () => {
    const cfg = { merge: { hooks: { preGate: 'deploy --token fake-token-123' } } };
    const appended: Record<string, unknown>[] = [];
    GL.outsideCliReport({ load: () => ({ weakened: [], cfg, own: cfg, rows: [] }), append: (r: Record<string, unknown>) => appended.push(r) });
    expect(appended).toHaveLength(1);
    expect(JSON.stringify(appended)).not.toContain('fake-token-123');
    expect(appended[0]).not.toHaveProperty('to');
    expect(appended[0].to_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(GL.outsideCliFindings({ weakened: [], cfg, own: cfg, rows: appended })).toEqual([]);
    // A changed value is reported again; a row written before the hash (with `to`) still covers its value.
    const changed = { merge: { hooks: { preGate: 'deploy --token fake-token-456' } } };
    expect(GL.outsideCliFindings({ weakened: [], cfg: changed, own: changed, rows: appended })).toHaveLength(1);
    const oldRow = { event: 'config-changed-outside-cli', key: 'merge.hooks.preGate', to: changed.merge.hooks.preGate };
    expect(GL.outsideCliFindings({ weakened: [], cfg: changed, own: changed, rows: [oldRow] })).toEqual([]);
    // A weakened setting that is no command keeps its plain value (no secret, and views show it).
    expect(GL.outsideCliRow('secretScan.enabled', false)).toMatchObject({ to: false });
  });

  it('nothing changed: no line and no row', () => {
    const append = () => {
      throw new Error('no row expected');
    };
    expect(GL.outsideCliReport({ load: () => ({ weakened: [], cfg: {}, own: {}, rows: [] }), append })).toEqual([]);
  });

  it('a failed check (load or append throws) is a Note naming the error, never silent and never a throw', () => {
    const load = () => {
      throw new Error('time log unreadable');
    };
    expect(GL.outsideCliReport({ load, append: () => {} })).toEqual([
      'Note: the check for config changed outside the CLI did not run (time log unreadable).',
    ]);
    const cfg = { tracks: { launch: ['node', 'x.mjs'] } };
    const append = () => {
      throw new Error('disk full');
    };
    expect(GL.outsideCliReport({ load: () => ({ weakened: [], cfg, own: cfg, rows: [] }), append })[0]).toMatch(/^Note: .*did not run \(disk full\)\.$/);
    expect(GL.outsideCliFailedText('plain')).toBe('Note: the check for config changed outside the CLI did not run (plain).');
  });
});

describe('every merge override is counted', () => {
  it('unreviewed, no-test and catalog overrides count next to the others (0l bolk 4)', () => {
    const rows = ['unreviewed-overridden', 'no-test-overridden', 'catalog-overridden'].map((event) => ({
      time: '2026-11-18T09:00:00Z',
      event,
      track: 'A',
    }));
    const c = GL.counts(rows, { from: Date.parse('2026-11-10T00:00:00Z') });
    expect(c.overrides.map((x: { event: string }) => x.event).sort()).toEqual([
      'catalog-overridden',
      'no-test-overridden',
      'unreviewed-overridden',
    ]);
  });
});

describe('the task a fix round works on', () => {
  // taskFor reads the mission at the top of the subagent's transcript; the fix round's suffix (-r2, -round3) is cut so
  // the round counts on the task it fixes. The regex once lacked the backslash before d and never cut anything.
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const TG = require('../../../../plugin/scripts/orchestrator/lib/trackGuard.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  function taskFromMission(header: string) {
    const keep = { t: TG.subagentTranscript, h: TG.readHeader };
    TG.subagentTranscript = () => 'transcript.jsonl';
    TG.readHeader = () => header;
    try {
      return GL.taskFor({ agent: { id: 'a1', type: 'ravenseat:track' } });
    } finally {
      TG.subagentTranscript = keep.t;
      TG.readHeader = keep.h;
    }
  }

  it('X-r2 and X-round3 map to X; a plain id stays as it is', () => {
    expect(taskFromMission('Read C:\\tmp\\prompt-X-r2.md and follow it')).toBe('X');
    expect(taskFromMission('Read C:\\tmp\\prompt-X-round3.md and follow it')).toBe('X');
    expect(taskFromMission('Read C:\\tmp\\prompt-X.md and follow it')).toBe('X');
    expect(taskFromMission('Read C:\\tmp\\prompt-BORD-2.md and follow it')).toBe('BORD-2');
  });
});

// FL-9: the same guard question again and again in one session goes against the point of the queue. On the Nth ask of
// one pattern (guard, rule, command shape) the ask gets one line with the smallest fix. It never allows anything.
describe('the repeat hint on a guard ask (FL-9)', () => {
  const tmp = () => path.join(tempDir('fl9-'), 'guard-asks.json');
  const ask = (file: string, o: Record<string, unknown> = {}) =>
    GL.askHint({ guard: 'push', rule: 'deploy', shape: 'vercel deploy', session: 's1', file, cfg: {}, ...o });

  it('two asks give no hint, the third gives one line, the fourth none again', () => {
    const f = tmp();
    expect(ask(f)).toBeNull();
    expect(ask(f)).toBeNull();
    const third = ask(f);
    expect(third).toMatch(/3 times this session/);
    expect(third).toMatch(/push guard/);
    expect(third).toMatch(/deploy/);
    // A permissions.allow rule never stops a hook's own ask, so the hint must not offer one (it would only widen the
    // owner's permissions for nothing); it names the guard's own settings and the queue-a-fix route instead.
    expect(third).not.toContain('Bash(vercel deploy:*)');
    expect(third).toMatch(/allow rule .*does not stop/);
    expect(third).toContain('ravenseat settings');
    expect(third).toMatch(/queue a fix: /);
    expect(third).not.toMatch(/\n/);
    expect(ask(f)).toBeNull();
    expect(ask(f)).toBeNull();
  });

  it('a different pattern counts on its own, and so does another session', () => {
    const f = tmp();
    ask(f);
    ask(f);
    expect(ask(f, { shape: 'npm run deploy' })).toBeNull();
    expect(ask(f, { rule: 'push-questions' })).toBeNull();
    expect(ask(f, { session: 's2' })).toBeNull();
    expect(ask(f)).toMatch(/3 times/);
  });

  it('guards.askRepeatHint sets N; 0 never hints; a malformed value keeps 3', () => {
    const f = tmp();
    const two = { cfg: { guards: { askRepeatHint: 2 } } };
    expect(ask(f, two)).toBeNull();
    expect(ask(f, two)).toMatch(/2 times/);
    const g = tmp();
    const off = { cfg: { guards: { askRepeatHint: 0 } } };
    for (let i = 0; i < 6; i++) expect(ask(g, off)).toBeNull();
    const h = tmp();
    const bad = { cfg: { guards: { askRepeatHint: 'often' } } };
    expect(ask(h, bad)).toBeNull();
    expect(ask(h, bad)).toBeNull();
    expect(ask(h, bad)).toMatch(/3 times/);
    expect(GL.STANDARD_ASK_REPEAT).toBe(3);
  });

  it('a question that looks like a false alarm in Ravenseat itself says to queue a fix, not an allow rule', () => {
    const f = tmp();
    const o = { rule: 'unread-push', shape: 'foreach' };
    ask(f, o);
    ask(f, o);
    const line = ask(f, o);
    expect(line).toMatch(/queue a fix: /);
    expect(line).not.toContain('settings.local.json');
    expect(line).not.toContain('ravenseat settings');
  });

  it('guard-asks.json is a registered state family (lib/store/families.js)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect(require('../../../../plugin/scripts/orchestrator/lib/store/families.js').family('guard-asks')?.file).toBe('guard-asks.json');
  });

  it('no session, no counting; a broken state file starts over and never throws', () => {
    const f = tmp();
    for (let i = 0; i < 4; i++) expect(ask(f, { session: undefined })).toBeNull();
    fs.writeFileSync(f, '{ not json');
    expect(ask(f)).toBeNull();
    expect(ask(f)).toBeNull();
    expect(ask(f)).toMatch(/3 times/);
  });

  it('the stored pattern holds the command shape only, never more of the command', () => {
    expect(GL.askShape('git push origin main --force')).toBe('git push');
    expect(GL.askShape('vercel deploy --token abcdef123456')).toBe('vercel deploy');
    expect(GL.askShape('MY_TOKEN=abc123 npx thing')).toBe('*');
    expect(GL.askShape('"C:/x y/gh.exe" api')).toBe('*');
    expect(GL.askShape('ravenseat merge X --allow-red')).toBe('ravenseat merge');
    expect(GL.askShape('npx')).toBe('npx');
    const f = tmp();
    ask(f, { shape: GL.askShape('vercel deploy --token abcdef123456') });
    expect(fs.readFileSync(f, 'utf8')).not.toContain('abcdef123456');
  });

  it('guards.askRepeatHint is a setting: default 3 in STANDARD, a number row in the guards category (FL-9 #3)', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    expect(require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.guards.askRepeatHint).toBe(3);
    const r = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js').rowFor('guards.askRepeatHint');
    /* eslint-enable @typescript-eslint/no-require-imports */
    expect(r?.type).toBe('number');
    // SU-1 item 3: with the command guards it is about (Command and secret guards), not the file guards.
    expect(r?.category).toBe('guards');
    expect(GL.askRepeatEvery(require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD)).toBe(3); // eslint-disable-line @typescript-eslint/no-require-imports
  });

  it('through the push guard hook: the third deploy ask in a session carries the hint, still an ask', () => {
    const folder = tempDir('fl9-hook-');
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SESSION;
    fs.writeFileSync(env.QUEUE_CONFIG as string, JSON.stringify({ baseBranch: 'main', deployCommands: ['vercel deploy'] }));
    const hook = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
    const call = (session: string) => {
      const r = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ session_id: session, tool_name: 'Bash', tool_input: { command: 'vercel deploy --prod' }, cwd: folder }),
        encoding: 'utf8',
        env,
        cwd: folder,
      });
      return JSON.parse(r.stdout).hookSpecificOutput;
    };
    const a = [call('s1'), call('s1'), call('s1'), call('s1')];
    expect(a.map((h) => h.permissionDecision)).toEqual(['ask', 'ask', 'ask', 'ask']);
    expect(a.map((h) => /3 times this session/.test(h.permissionDecisionReason))).toEqual([false, false, true, false]);
    expect(a[2].permissionDecisionReason).toContain('ravenseat settings');
    expect(a[2].permissionDecisionReason).not.toContain('Bash(vercel deploy:*)');
    expect(call('s2').permissionDecisionReason).not.toMatch(/times this session/);
  });
});

// tc1 item 5: the npx-unknown row names the package (an npm name only), and doctor suggests an install from N asks.
describe('a package agents keep asking for (learning.packageSuggestAt)', () => {
  const ask = (pkg: unknown, rule = 'npx-unknown') => GL.row({ guard: 'push', rule, decision: 'deny', agentType: 'track', pkg, now: NOW });
  it('the row carries the package name only on npx-unknown, and only a valid npm name', () => {
    expect(ask('eslint').package).toBe('eslint');
    expect(ask('@scope/tool').package).toBe('@scope/tool');
    for (const bad of ['npx eslint --fix x.js', 'Eslint', 'a;b', '$(id)', 7, ''])
      expect(ask(bad).package, String(bad)).toBeUndefined();
    expect(ask('eslint', 'network-call').package).toBeUndefined();
  });
  it('counts asks per package in the window from N on, most first; 0 is off', () => {
    const old = { ...ask('prettier'), time: '2026-11-01T00:00:00Z' };
    const rows = [ask('eslint'), ask('eslint'), ask('eslint'), ask('eslint'), ask('cowsay'), ask('cowsay'), ask('cowsay'), old, old, old, ask('tsx')];
    const from = Date.parse('2026-11-10T00:00:00Z');
    expect(GL.packageSuggestions(rows, { from, min: 3 })).toEqual([{ name: 'eslint', count: 4 }, { name: 'cowsay', count: 3 }]);
    expect(GL.packageSuggestions(rows, { from, min: 0 })).toEqual([]);
    expect(GL.packageSuggestAt({})).toBe(3);
    expect(GL.packageSuggestAt({ learning: { packageSuggestAt: 0 } })).toBe(0);
    expect(GL.packageSuggestAt({ learning: { packageSuggestAt: 'x' } })).toBe(0);
  });
  it('fix round 1 item 2: a package the project already has is never suggested (a false deny is no reason to install)', () => {
    const rows = [ask('vitest'), ask('vitest'), ask('vitest'), ask('eslint'), ask('eslint'), ask('eslint')];
    const known = (n: string) => n === 'vitest';
    expect(GL.packageSuggestions(rows, { min: 3, known })).toEqual([{ name: 'eslint', count: 3 }]);
  });
  it('doctor\'s line suggests the install command and installs nothing', () => {
    const t = GL.packageSuggestionText({ name: 'eslint', count: 4 }, 7);
    expect(t).toMatch(/agents asked for eslint 4 times in the last 7 days/);
    expect(t).toContain('`npm i -D eslint`');
    expect(GL.packageSuggestionText({ name: 'x; rm -rf', count: 3 }, 7)).not.toContain('rm');
  });
});
