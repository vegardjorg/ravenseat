// =============================================================
// settingsAdvise.test.ts: the settings fit check (lib/settingsAdvise.js, ST-1), `ravenseat settings advise`.
//
// Locks: the advice of the eleven rows with advise() for a few fact sets (machine, the load now, gate times from the
// time log, the project's folders, CI and branches, the daily usage), the Claude Code settings offers, the differences list with "Recommend: X, because Y" and the
// exact set command, the gate times read from the time log, and the coverage rule: a basic or weakening row needs
// advise() or a stated reason why it has none.
// =============================================================
import { describe, expect, it } from 'vitest';

const A = require('../../../../plugin/scripts/orchestrator/lib/settingsAdvise.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const MA = require('../../../../plugin/scripts/orchestrator/lib/machineAdvice.js');

/** A plain fact set: a mid-size Windows machine, no gate times, no migrations, CI and no special branches. */
const base = (over: Record<string, unknown> = {}) => ({
  platform: 'win32',
  memGb: 32,
  cores: 8,
  gateSec: { quick: null, full: null },
  migrationsDir: null,
  ciHosts: ['GitHub Actions'],
  branches: ['main'],
  packs: [],
  dailyUsd: [],
  ...over,
});
const config = (over: Record<string, unknown> = {}) => ({ ...KK.STANDARD, ...over });
const advise = (key: string, facts: object, now: unknown, cfg = config()) => {
  const row = R.rowFor(key);
  expect(typeof row?.advise, `${key} has advise()`).toBe('function');
  return row.advise(facts, { now, config: cfg });
};

describe('the eleven rows with advise()', () => {
  it('names exactly the eleven rows (ST-1 ten, TUNE-OFFER gateQueue.slots)', () => {
    expect([...A.ADVISED_KEYS].sort()).toEqual(
      [
        'gateQueue.enabled',
        'gateQueue.slots',
        'gates.timeoutSec',
        'limits.dailyBudget',
        'limits.maxConcurrent',
        'limits.maxDb',
        'loadGuard.minFreeMemoryPct',
        'migrations.folder',
        'productionBranch',
        'push.controlsWarning',
        'review.packs',
      ].sort(),
    );
    for (const key of A.ADVISED_KEYS) expect(typeof R.rowFor(key)?.advise, key).toBe('function');
  });

  // B7-SETTINGS-PRUNE-PERMS (audit 2.7): advise and doctor read ADVISED_SETTINGS, which lost 3 of the 10 rows.
  it('settings advise lists every ADVISED_SETTINGS row: each row with advise() is in it', () => {
    const advised = R.ADVISED_SETTINGS.map((r: { key: string }) => r.key);
    for (const key of A.ADVISED_KEYS) expect(advised, key).toContain(key);
    // limits.maxDb is an internal row: its advice now reaches `settings advise`.
    const diffs = A.differences({
      facts: base({ migrationsDir: 'supabase/migrations' }),
      config: config(),
      queue: { limits: { maxDb: 6 } },
      rows: R.ADVISED_SETTINGS,
    });
    expect(diffs.map((d: { key: string }) => d.key)).toContain('limits.maxDb');
  });

  it('push.prepush and push.prepushTimeoutSec are known keys (no unknown key in doctor), costGuard a retired one', () => {
    expect(Object.hasOwn(KK.STANDARD.push, 'prepush')).toBe(true);
    expect(KK.STANDARD.push.prepushTimeoutSec).toBe(600);
    expect(Object.keys(KK.RETIRED_SETTINGS)).toContain('costGuard.mode');
  });

  // KS-S42 (review tests#1 L2): the rules doctor's checkConfig (cli/doctor.mjs) applies to a `push` object that sets the
  // two keys, in process: push is a closed object (a key not in STANDARD.push is unknown), the value has the default's
  // type (or the default is null), and the push value rules (lib/pushBatch.js, lib/ciWatch.js) name neither key.
  it('a config that sets push.prepush and push.prepushTimeoutSec passes doctor\'s unknown-key, type and push rules', () => {
    const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
    const CW = require('../../../../plugin/scripts/orchestrator/lib/ciWatch.js');
    const own = { push: { prepush: 'npm test', prepushTimeoutSec: 900 } };
    const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    for (const [n, w] of Object.entries(own.push)) {
      expect(Object.hasOwn(KK.STANDARD.push, n), `push.${n} is a known key`).toBe(true);
      const want = kind(KK.STANDARD.push[n]);
      expect(want === 'null' || kind(w) === want, `push.${n} has the default's type`).toBe(true);
    }
    const problems = [...PB.setupProblems(own.push), ...CW.setupProblems(own.push)];
    expect(problems.filter((p: string) => /prepush/.test(p))).toEqual([]);
  });

  it('advise() stays out of the row as data (the registry snapshot and the JSON view are unchanged)', () => {
    const row = R.rowFor('limits.maxConcurrent');
    expect(Object.keys(row)).not.toContain('advise');
    expect(JSON.stringify(row)).not.toContain('advise');
  });

  it('limits.maxConcurrent: the fixed estimate from RAM and CPU', () => {
    const small = advise('limits.maxConcurrent', base({ memGb: 16, cores: 4 }), 5);
    expect(small.suggest).toBe(4);
    expect(small.because).toMatch(/4 cores, 16 GB/);
    expect(advise('limits.maxConcurrent', base({ memGb: 64, cores: 16 }), 5).suggest).toBe(MA.suggestedTracks({ memGb: 64, cores: 16 }));
    // With the gate queue off, checks run side by side: the core cap is lower.
    const off = advise('limits.maxConcurrent', base({ memGb: 64, cores: 12 }), 5, config({ gateQueue: { ...KK.STANDARD.gateQueue, enabled: false } }));
    expect(off.suggest).toBe(MA.suggestedTracks({ memGb: 64, cores: 12, gateQueue: false }));
    expect(advise('limits.maxConcurrent', base({ memGb: null, cores: null }), 5)).toBeNull();
  });

  it('loadGuard.minFreeMemoryPct: off on macOS, else about 3 GB of the memory, from 10 to 25 %', () => {
    expect(advise('loadGuard.minFreeMemoryPct', base({ platform: 'darwin' }), 10).suggest).toBeNull();
    expect(advise('loadGuard.minFreeMemoryPct', base({ memGb: 16 }), 10).suggest).toBe(19);
    expect(advise('loadGuard.minFreeMemoryPct', base({ memGb: 64 }), null).suggest).toBe(10);
    expect(advise('loadGuard.minFreeMemoryPct', base({ memGb: 8 }), 10).suggest).toBe(25);
    expect(advise('loadGuard.minFreeMemoryPct', base({ memGb: null }), 10)).toBeNull();
  });

  it('gates.timeoutSec: three times the median quick run, when that is over the base gate limit', () => {
    const slow = advise('gates.timeoutSec', base({ gateSec: { quick: 400, full: null } }), null);
    expect(slow.suggest).toBe(1200);
    expect(slow.because).toMatch(/400 s/);
    expect(advise('gates.timeoutSec', base({ gateSec: { quick: 100, full: null } }), 600).suggest).toBeNull();
    expect(advise('gates.timeoutSec', base(), null)).toBeNull();
  });

  it('gateQueue.enabled: on for a normal machine or heavy gates; no opinion on a large machine with light gates', () => {
    expect(advise('gateQueue.enabled', base(), false).suggest).toBe(true);
    expect(advise('gateQueue.enabled', base({ memGb: 128, cores: 32, gateSec: { quick: 300, full: null } }), false).suggest).toBe(true);
    expect(advise('gateQueue.enabled', base({ memGb: 128, cores: 32, gateSec: { quick: 30, full: 60 } }), false)).toBeNull();
  });

  it('migrations.folder: a migrations folder found; none when the folder set is gone', () => {
    const found = advise('migrations.folder', base({ migrationsDir: 'supabase/migrations' }), null);
    expect(found.suggest).toBe('supabase/migrations');
    expect(advise('migrations.folder', base(), null)).toBeNull();
    const gone = advise('migrations.folder', base(), 'db/migrations');
    expect(gone.suggest).toBeNull();
    expect(gone.because).toMatch(/db\/migrations/);
  });

  it('limits.maxDb: 2 with migrations, no opinion without', () => {
    expect(advise('limits.maxDb', base({ migrationsDir: 'supabase/migrations' }), 6).suggest).toBe(2);
    expect(advise('limits.maxDb', base(), 6, config({ migrations: { ...KK.STANDARD.migrations, folder: 'db' } })).suggest).toBe(2);
    expect(advise('limits.maxDb', base(), 6)).toBeNull();
  });

  it('productionBranch: a branch named like production when none is set', () => {
    expect(advise('productionBranch', base({ branches: ['main', 'origin/production'] }), null).suggest).toBe('production');
    expect(advise('productionBranch', base({ branches: ['dev', 'main'] }), null, config({ baseBranch: 'dev' })).suggest).toBe('main');
    expect(advise('productionBranch', base({ branches: ['main'] }), null)).toBeNull();
    expect(advise('productionBranch', base({ branches: ['main', 'prod'] }), 'live')).toBeNull();
  });

  it('review.packs: core and the stacks the manifests show, added to what is on', () => {
    const r = advise('review.packs', base({ packs: ['react'] }), ['supabase']);
    expect(r.suggest).toEqual(['supabase', 'core', 'react']);
    expect(r.because).toMatch(/react/);
    expect(advise('review.packs', base({ packs: ['react'] }), ['core', 'react'])).toBeNull();
  });

  it('push.controlsWarning: on again when there is no CI or no gates', () => {
    expect(advise('push.controlsWarning', base({ ciHosts: [] }), false).suggest).toBe(true);
    expect(advise('push.controlsWarning', base(), false, config({ gates: { ...KK.STANDARD.gates, quick: [], full: [] } })).suggest).toBe(true);
    expect(advise('push.controlsWarning', base(), false, config({ gates: { ...KK.STANDARD.gates, quick: ['npm test'] } }))).toBeNull();
  });

  it('limits.dailyBudget: 1.5 times the highest day, with at least 3 days of usage, only when off', () => {
    const r = advise('limits.dailyBudget', base({ dailyUsd: [4, 10.2, 6] }), null);
    expect(r.suggest).toBe(16);
    expect(r.because).toMatch(/10\.20 USD/);
    expect(advise('limits.dailyBudget', base({ dailyUsd: [4, 10] }), null)).toBeNull();
    expect(advise('limits.dailyBudget', base({ dailyUsd: [4, 10, 6] }), 20)).toBeNull();
  });

  // TUNE-OFFER (owner 10.12): slots from the measured load and recent gate times, naming what else ran.
  it('gateQueue.slots: from free memory, idle cores and gate times; never from the core count alone', () => {
    const live = { freeMemGb: 20, cpuBusyPct: 0, otherProcesses: [{ name: 'chrome', gb: 3.1 }], gateSec: { quick: 300, full: null } };
    const idle = advise('gateQueue.slots', base(live), 1);
    expect(idle.suggest).toBe(2); // 8 idle cores / 4 per heavy gate
    expect(idle.because).toMatch(/20 of 32 GB is free/);
    expect(idle.because).toMatch(/0 % busy/);
    expect(idle.because).toMatch(/also running: chrome 3\.1 GB/);
    expect(idle.because).toMatch(/median of 300 s/);
    // The same 8 cores, but busy with other work: one slot.
    expect(advise('gateQueue.slots', base({ ...live, cpuBusyPct: 60 }), 2).suggest).toBe(1);
    // The same 8 cores, but little free memory: one slot.
    expect(advise('gateQueue.slots', base({ ...live, freeMemGb: 5 }), 2).suggest).toBe(1);
    // A larger idle machine with room: more slots, no fixed cap.
    expect(advise('gateQueue.slots', base({ ...live, cores: 32, memGb: 128, freeMemGb: 100 }), 1).suggest).toBe(8);
    // No gate times yet: the machine alone, said so.
    expect(advise('gateQueue.slots', base({ ...live, gateSec: { quick: null, full: null } }), 1).because).toMatch(/no gate times/);
    // No opinion: light gates, no live reading, or the gate queue off.
    expect(advise('gateQueue.slots', base({ ...live, gateSec: { quick: 30, full: 60 } }), 1)).toBeNull();
    expect(advise('gateQueue.slots', base(), 1)).toBeNull();
    const off = config({ gateQueue: { ...KK.STANDARD.gateQueue, enabled: false } });
    expect(advise('gateQueue.slots', base(live), 1, off)).toBeNull();
    // Edges: a gate exactly at heavyAfterSec is heavy; a raised heavyAfterSec makes it light; no CPU reading, no opinion.
    expect(advise('gateQueue.slots', base({ ...live, gateSec: { quick: 120, full: null } }), 1).suggest).toBe(2);
    const raised = config({ gateQueue: { ...KK.STANDARD.gateQueue, heavyAfterSec: 400 } });
    expect(advise('gateQueue.slots', base(live), 1, raised)).toBeNull();
    expect(advise('gateQueue.slots', base({ ...live, cpuBusyPct: null }), 1)).toBeNull();
  });

  it('gateQueue.slots in differences: the exact settings set command, none when it already fits', () => {
    const facts = base({ freeMemGb: 20, cpuBusyPct: 0, gateSec: { quick: 300, full: null } });
    const one = A.differences({ facts, config: config(), queue: {}, cli: 'ravenseat' }).find((d: { key: string }) => d.key === 'gateQueue.slots');
    expect(one.command).toBe('ravenseat settings set gateQueue.slots 2');
    const fits = config({ gateQueue: { ...KK.STANDARD.gateQueue, slots: 2 } });
    expect(A.differences({ facts, config: fits, queue: {}, cli: 'ravenseat' }).map((d: { key: string }) => d.key)).not.toContain('gateQueue.slots');
  });
});

describe('live load readings (pure parts)', () => {
  it('cpuBusyPct: the busy share between two samples', () => {
    const t = (user: number, idle: number) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
    expect(A.cpuBusyPct([t(100, 100), t(100, 100)], [t(175, 125), t(175, 125)])).toBe(75);
    expect(A.cpuBusyPct([t(1, 1)], [t(1, 1)])).toBeNull();
    expect(A.cpuBusyPct([t(1, 1)], [])).toBeNull();
  });

  it('topByName on the loadSlots.js listing: the three largest programs, one per name', () => {
    const LS = require('../../../../plugin/scripts/orchestrator/lib/loadSlots.js');
    const win = [
      '"chrome.exe","1","Console","1","1 048 576 K"',
      '"chrome.exe","2","Console","1","524,288 K"',
      '"Code.exe","3","Console","1","2,097,152 K"',
      '"node.exe","4","Console","1","102,400 K"',
      '"tiny.exe","5","Console","1","1,024 K"',
      'garbage',
    ].join('\r\n');
    expect(A.topByName(LS.parseProcessList(win, 'win32'))).toEqual([
      { name: 'code', gb: 2 },
      { name: 'chrome', gb: 1.5 },
      { name: 'node', gb: 0.1 },
    ]);
    const ps = ['11 2097152 /usr/bin/firefox', '12 1024 bash', ''].join('\n');
    expect(A.topByName(LS.parseProcessList(ps, 'linux'), 1)).toEqual([{ name: 'firefox', gb: 2 }]);
    expect(A.topByName(null)).toEqual([]);
  });

  it('readLoad: free memory, the busy share and every process summed per name; no listing gives []', () => {
    const samples = [[{ times: { user: 100, idle: 100 } }], [{ times: { user: 175, idle: 125 } }]];
    let n = 0;
    const os = { cpus: () => samples[n++ % 2], freemem: () => 12.34 * 1024 ** 3 };
    const asked: { limit: number; fake: string }[] = [];
    const topProcesses = (o: { limit: number; fake: string }) => {
      asked.push(o);
      return [{ name: 'node.exe', mb: 1024 }, { name: 'node.exe', mb: 1024 }];
    };
    expect(A.readLoad({ os, topProcesses })).toEqual({ freeMemGb: 12.3, cpuBusyPct: 75, otherProcesses: [{ name: 'node', gb: 2 }] });
    // fake '' keeps the listing on also when QUEUE_LOAD is set (loadSlots.js topProcesses gives null for a fake load).
    expect(asked).toEqual([{ limit: 100000, fake: '' }]);
    expect(A.readLoad({ os, topProcesses: () => null }).otherProcesses).toEqual([]);
  });
});

describe('Claude Code settings files and readFacts (reads a temp project)', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  it('readClaudeSettings: local before project before user; missing files set nothing; userFile shown with ~', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tune-offer-'));
    try {
      const root = path.join(tmp, 'proj');
      const home = path.join(tmp, 'home');
      const claude = path.join(home, '.claude');
      fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
      fs.mkdirSync(claude, { recursive: true });
      fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{"subagentPromptCacheTtl":"5m"}');
      fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"subagentPromptCacheTtl":"1h","cleanupPeriodDays":60}');
      fs.writeFileSync(path.join(claude, 'settings.json'), '{"cleanupPeriodDays":365}');
      const env = { RAVENSEAT_CLAUDE_DIR: claude };
      const cs = A.readClaudeSettings(root, env, home);
      expect(cs.values).toEqual({ subagentPromptCacheTtl: '5m', cleanupPeriodDays: 60 });
      expect(cs.from).toEqual({ subagentPromptCacheTtl: '.claude/settings.local.json', cleanupPeriodDays: '.claude/settings.json' });
      expect(cs.userFile).toBe('~/.claude/settings.json'); // backslashes on Windows become forward slashes
      // Only the user file: it decides. No file at all: nothing set, both offered.
      fs.rmSync(path.join(root, '.claude'), { recursive: true });
      expect(A.readClaudeSettings(root, env, home).from).toEqual({ subagentPromptCacheTtl: null, cleanupPeriodDays: 'user settings' });
      fs.rmSync(claude, { recursive: true });
      const none = A.readClaudeSettings(root, env, home);
      expect(none.values).toEqual({ subagentPromptCacheTtl: null, cleanupPeriodDays: null });
      expect(A.offers({ claudeSettings: none })).toHaveLength(2);
      // A user file outside the home folder is shown as it is.
      expect(A.readClaudeSettings(root, env, path.join(tmp, 'elsewhere')).userFile).toBe(path.join(claude, 'settings.json'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('readFacts with live off: the load fields are fixed (null, null, [])', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tune-offer-'));
    try {
      const f = A.readFacts({ root: tmp, config: config(), env: { RAVENSEAT_CLAUDE_DIR: tmp }, live: false });
      expect(f).toMatchObject({ freeMemGb: null, cpuBusyPct: null, otherProcesses: [] });
      expect(f.claudeSettings.values).toEqual({ subagentPromptCacheTtl: null, cleanupPeriodDays: null });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('offers: Claude Code settings, accept-only (TUNE-OFFER)', () => {
  const settings = (files: { name: string; text: string | null }[]) => ({
    ...A.claudeSettingsFrom(files),
    userFile: '~/.claude/settings.json',
  });

  it('claudeSettingsFrom: the first file that sets a key wins; broken files set nothing', () => {
    const cs = A.claudeSettingsFrom([
      { name: '.claude/settings.local.json', text: '{ not json' },
      { name: '.claude/settings.json', text: '{"subagentPromptCacheTtl":"5m"}' },
      { name: 'user settings', text: '{"subagentPromptCacheTtl":"1h","cleanupPeriodDays":90}' },
    ]);
    expect(cs.values).toEqual({ subagentPromptCacheTtl: '5m', cleanupPeriodDays: 90 });
    expect(cs.from.subagentPromptCacheTtl).toBe('.claude/settings.json');
  });

  it('offers each unset key once, with the why and the exact edit; nothing when set', () => {
    const none = A.offers({ claudeSettings: settings([{ name: 'user settings', text: null }]) });
    expect(none.map((o: { key: string }) => o.key)).toEqual(['cleanupPeriodDays', 'subagentPromptCacheTtl']);
    expect(none[0].suggest).toBe(365);
    expect(none[0].because).toMatch(/30 days/);
    expect(none[0].edit).toBe('add "cleanupPeriodDays": 365 to ~/.claude/settings.json (top level; keep every other key)');
    expect(none[1].suggest).toBe('5m');
    expect(none[1].because).toMatch(/never wait past 5 minutes.*1\.25x.*2x/);
    expect(none[1].line).toMatch(/^Offer: "subagentPromptCacheTtl": "5m" in ~\/\.claude\/settings\.json, because /);
    // A value the owner set, also a different one, is their choice: no offer.
    const set = A.offers({ claudeSettings: settings([{ name: 'user settings', text: '{"cleanupPeriodDays":30,"subagentPromptCacheTtl":"1h"}' }]) });
    expect(set).toEqual([]);
    // The suggested value itself, already set: nothing left to offer.
    const same = A.offers({ claudeSettings: settings([{ name: 'user settings', text: '{"cleanupPeriodDays":365,"subagentPromptCacheTtl":"5m"}' }]) });
    expect(same).toEqual([]);
    expect(A.offers({})).toEqual([]);
  });

  it('adviseLines shows the offers after the differences, also when nothing differs', () => {
    const o = A.offers({ claudeSettings: settings([]) });
    const text = A.adviseLines([], { cli: 'ravenseat', offers: o }).join('\n');
    expect(text).toMatch(/fit/i);
    expect(text).toContain('2 Claude Code setting(s) to offer (accept-only; skip is fine)');
    expect(text).toContain('Offer: "cleanupPeriodDays": 365');
    expect(A.adviseLines([], { cli: 'ravenseat' })).toHaveLength(1);
    // With differences: after the last difference, before the closing tune line.
    const diffs = A.differences({ facts: base({ memGb: 16, cores: 4 }), config: config(), queue: {}, cli: 'ravenseat' });
    const lines = A.adviseLines(diffs, { cli: 'ravenseat', offers: o });
    const at = (s: string) => lines.findIndex((l: string) => l.includes(s));
    expect(at('ravenseat settings set limits.maxConcurrent 4')).toBeLessThan(at('to offer'));
    expect(at('to offer')).toBeLessThan(at('/ravenseat:tune'));
    expect(lines[lines.length - 1]).toContain('/ravenseat:tune');
  });
});

describe('differences', () => {
  it('lists only rows whose value differs, each with Recommend and the exact command', () => {
    const cfg = config();
    const facts = base({ memGb: 16, cores: 4, migrationsDir: 'supabase/migrations', packs: [] });
    const diffs = A.differences({ facts, config: cfg, queue: {}, cli: 'ravenseat' });
    const byKey = Object.fromEntries(diffs.map((d: { key: string }) => [d.key, d]));
    expect(byKey['limits.maxConcurrent'].line).toMatch(/^Recommend: 4, because /);
    expect(byKey['limits.maxConcurrent'].command).toBe('ravenseat settings set limits.maxConcurrent 4');
    expect(byKey['migrations.folder'].command).toBe('ravenseat settings set migrations.folder supabase/migrations');
    expect(byKey['review.packs'].command).toBe('ravenseat checks packs --apply');
    // gateQueue.enabled is on already (the default): no difference.
    expect(byKey['gateQueue.enabled']).toBeUndefined();
    expect(A.adviseLines(diffs, { cli: 'ravenseat' }).join('\n')).toContain('ravenseat settings set limits.maxConcurrent 4');
  });

  it('doctor: one INFO row naming the command when something differs, none otherwise', () => {
    const diffs = A.differences({ facts: base({ memGb: 16, cores: 4 }), config: config(), queue: {}, cli: 'ravenseat' });
    const row = A.doctorRow(diffs, { cli: 'ravenseat' });
    expect(row).toMatchObject({ status: 'INFO', name: 'settings' });
    expect(row.fix).toContain('ravenseat settings advise');
    expect(A.doctorRow([], { cli: 'ravenseat' })).toBeNull();
  });

  it('nothing to say when every value fits', () => {
    const lines = A.adviseLines([], { cli: 'ravenseat' });
    expect(lines.join('\n')).toMatch(/fit/i);
  });
});

describe('gate times from the time log', () => {
  it('medians of the last green quick and full runs', () => {
    const rows = [
      { event: 'gate', kind: 'quick', exit: 0, duration_s: 100 },
      { event: 'gate', kind: 'quick', exit: 1, duration_s: 900 },
      { event: 'gate', kind: 'quick', exit: 0, duration_s: 300 },
      { event: 'gate', kind: 'quick', exit: 0, duration_s: 200 },
      { event: 'gate', kind: 'full', exit: 0, duration_s: 50 },
    ];
    const text = rows.map((r) => JSON.stringify(r)).join('\n');
    expect(A.gateSecFromLog(text)).toEqual({ quick: 200, full: 50 });
    expect(A.gateSecFromLog('')).toEqual({ quick: null, full: null });
  });
});

describe('coverage: a basic or weakening row needs advise() or a reason for none', () => {
  it('every such row in the registry has one', () => {
    expect(A.coverageGaps()).toEqual([]);
  });

  it('a new basic or weakening row without either fails', () => {
    const rows = [
      { key: 'x.basic', level: 'basic', weakens: null },
      { key: 'x.weak', level: 'advanced', weakens: () => true },
      { key: 'x.plain', level: 'advanced', weakens: null },
      { key: 'limits.maxConcurrent', level: 'basic', weakens: null, advise: () => null },
      { key: 'mode', level: 'basic', weakens: () => true },
    ];
    expect(A.coverageGaps(rows)).toEqual(['x.basic', 'x.weak']);
  });

  it('every reason is a sentence and names no row that has advise()', () => {
    for (const [key, why] of Object.entries(A.NO_ADVICE as Record<string, string>)) {
      expect(String(why).length, key).toBeGreaterThan(15);
      expect(A.ADVISED_KEYS, key).not.toContain(key);
    }
  });
});
