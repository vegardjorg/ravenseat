// =============================================================
// gateHealth.test.ts: the gate health view (lib/gateHealth.js, `ravenseat gates --health`): per gate command the runs,
// the red and flaky ones, p50/p95 duration, the slowest, and the commands never red over many runs (a hint that the
// gate may not catch anything). Read from the time log's gate rows (lib/timeLogRows.js gateRow) and flakyGate rows,
// across the rotated archives.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const G = require('../../../../plugin/scripts/orchestrator/lib/gateHealth');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TL = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows');

const T0 = Date.parse('2026-11-01T10:00:00Z');
const at = (i: number) => new Date(T0 + i * 60_000).toISOString();

/** A gate row as gates.mjs writes it. */
const gate = (i: number, o: Record<string, unknown>) =>
  TL.gateRow({ time: at(i), kind: 'quick', exit: 0, durationSec: 1, ...o });

describe('gateRow keeps the per-command durations', () => {
  it('durations is { command: seconds } rounded to 0.1, and left out when not given', () => {
    const row = TL.gateRow({ kind: 'quick', durationSec: 3, exit: 0, gates: ['a', 'b'], durations: { a: 1.234, b: 1.76 } });
    expect(row.durations).toEqual({ a: 1.2, b: 1.8 });
    expect(TL.gateRow({ kind: 'quick', durationSec: 3, exit: 0 })).not.toHaveProperty('durations');
  });
});

describe('gate layer counts (GATE-COUNT-1)', () => {
  it('one line per layer with its count over the rows that record layers; older rows are not counted', () => {
    const rows = [
      gate(0, { gates: ['a'], layers: ['fastLane', 'dynamicBudget'] }),
      gate(1, { gates: ['a'], layers: ['fastLane'] }),
      gate(2, { gates: ['a'], layers: [] }),
      gate(3, { gates: ['a'] }), // an older row without the field
    ];
    const h = G.gateHealth(rows);
    expect(h.layers.recorded).toBe(3);
    const lines: string[] = G.healthLines(h);
    expect(lines).toContain('Gate layers (how many of the 3 run(s) that record layers each one acted on):');
    expect(lines).toContain('  fastLane: 2 run(s)');
    expect(lines).toContain('  dynamicBudget: 1 run(s)');
    expect(lines).toContain('  ciProof: 0 run(s)');
    expect(lines.filter((l) => / run\(s\)$/.test(l) && l.startsWith('  ') && !l.includes(' red, '))).toHaveLength(TL.LAYER_IDS.length);
  });

  it('says so in one line when no row records layers yet', () => {
    const lines: string[] = G.healthLines(G.gateHealth([gate(0, { gates: ['a'] })]));
    expect(lines.filter((l) => l.startsWith('Gate layers'))).toEqual([
      'Gate layers: no gate run in the time log records its layers yet (runs from GATE-COUNT-1 on do).',
    ]);
    expect(lines.some((l) => l.startsWith('  fastLane'))).toBe(false);
  });

  it('GATE-COUNT-2: gateLayer rows count as acts outside a run, apart from the runs, and never as a gate run', () => {
    const layer = (i: number, l: string, source = 'merge') => TL.gateLayerRow({ time: at(i), layer: l, source, track: 'A', sha: 'abc' });
    const rows = [
      gate(0, { gates: ['a'], layers: ['fastLane'] }),
      layer(1, 'deferral', 'receive'),
      layer(2, 'reuseTip'),
      layer(3, 'reuseTip'),
      layer(4, 'reuseReceive'),
      layer(5, 'ciProof', 'push-check'),
      { event: 'gateLayer', layer: 'typo', time: at(6) }, // an unknown layer is skipped
    ];
    const h = G.gateHealth(rows);
    expect(h.runs).toBe(1);
    expect(h.layers.recorded).toBe(1);
    expect(h.layers.outside).toBe(5);
    const by = Object.fromEntries(h.layers.counts.map((c: { layer: string }) => [c.layer, c]));
    expect(by.reuseTip).toEqual({ layer: 'reuseTip', runs: 0, acts: 2 });
    expect(by.fastLane).toEqual({ layer: 'fastLane', runs: 1, acts: 0 });
    const lines: string[] = G.healthLines(h);
    expect(lines).toContain('  deferral: 0 run(s), 1 act(s) outside a run');
    expect(lines).toContain('  reuseReceive: 0 run(s), 1 act(s) outside a run');
    expect(lines).toContain('  ciProof: 0 run(s), 1 act(s) outside a run');
    expect(lines).toContain('  fastLane: 1 run(s)');
    expect(lines.some((l) => l.startsWith('Gate layers (how many of the 1 run(s)') && l.includes('5 act(s) outside a gate run'))).toBe(true);
  });

  it('GATE-COUNT-2: rowsFromText keeps gateLayer rows, and acts show even with no gate run yet', () => {
    const text = [
      JSON.stringify(TL.gateLayerRow({ time: at(0), layer: 'deferral', source: 'receive', track: 'A' })),
      JSON.stringify({ event: 'start', track: 'A' }),
    ].join('\n');
    const rows = G.rowsFromText(text);
    expect(rows.map((r: { event: string }) => r.event)).toEqual(['gateLayer']);
    const lines: string[] = G.healthLines(G.gateHealth(rows));
    expect(lines[0]).toMatch(/^Gate health: No gate runs/);
    expect(lines).toContain('  deferral: 0 run(s), 1 act(s) outside a run');
  });
});

describe('gateHealth', () => {
  it('per command: runs, red, flaky, p50 and p95, slowest first', () => {
    const rows = [
      ...Array.from({ length: 20 }, (_, i) =>
        gate(i, { gates: ['lint', 'test'], durations: { lint: 2, test: 10 + i }, durationSec: 12 + i }),
      ),
      gate(30, { gates: ['lint', 'test'], failed: ['test'], exit: 1, durations: { lint: 2, test: 50 } }),
      // A flaky run (red, then green on the rerun): green, with `flaky`.
      gate(31, { gates: ['lint', 'test'], flaky: ['test'], durations: { lint: 2, test: 12 } }),
      // The base gate's flaky check writes a flakyGate row of its own.
      { time: at(32), event: 'flakyGate', tip: 'abc', commands: ['lint'], source: 'base gate' },
    ];
    const h = G.gateHealth(rows, { minRuns: 50 });
    expect(h.runs).toBe(22);
    const test = h.commands.find((c: { command: string }) => c.command === 'test');
    expect(test).toMatchObject({ runs: 22, red: 1, flaky: 1, timed: 22 });
    expect(test.p50).toBe(19);
    expect(test.p95).toBe(29);
    expect(h.commands[0].command).toBe('test'); // slowest by p95 first
    const lint = h.commands.find((c: { command: string }) => c.command === 'lint');
    expect(lint).toMatchObject({ red: 0, flaky: 1 });
  });

  it('a single-command run without durations uses the run total; a multi-command one has no per-command time', () => {
    const h = G.gateHealth([gate(1, { gates: ['only'], durationSec: 7 }), gate(2, { gates: ['x', 'y'], durationSec: 9 })]);
    expect(h.commands.find((c: { command: string }) => c.command === 'only')).toMatchObject({ timed: 1, p50: 7 });
    expect(h.commands.find((c: { command: string }) => c.command === 'x')).toMatchObject({ runs: 1, timed: 0, p50: null });
  });

  it('never red over at least minRuns runs gives the hint; fewer runs or one red does not', () => {
    const rows = [
      ...Array.from({ length: 50 }, (_, i) => gate(i, { gates: ['quiet', 'caught'], durations: { quiet: 1, caught: 1 } })),
      gate(60, { gates: ['caught'], failed: ['caught'], exit: 1 }),
      ...Array.from({ length: 10 }, (_, i) => gate(70 + i, { gates: ['young'] })),
    ];
    const h = G.gateHealth(rows, { minRuns: 50 });
    expect(h.neverRed.map((c: { command: string }) => c.command)).toEqual(['quiet']);
    const text = G.healthLines(h).join('\n');
    expect(text).toMatch(/never red in 50 run\(s\)/);
    expect(text).toMatch(/quiet/);
    expect(text).toMatch(/try breaking the code it guards and see that it goes red/);
    expect(text).not.toMatch(/never red.*young/);
  });

  it('reads the gate rows straight from the log text, skipping other rows and broken lines', () => {
    const text = [
      JSON.stringify(gate(1, { gates: ['a'] })),
      '{"event":"gate", broken',
      JSON.stringify({ time: at(2), event: 'done', agent_id: 'x', tokens: {} }),
      JSON.stringify({ time: at(3), event: 'flakyGate', commands: ['a'] }),
    ].join('\n');
    const rows = G.rowsFromText(text);
    expect(rows.map((r: { event: string }) => r.event)).toEqual(['gate', 'flakyGate']);
  });

  it('an empty log says so', () => {
    expect(G.healthLines(G.gateHealth([])).join('\n')).toMatch(/No gate runs in the time log/);
  });

  it('has the GF-6 reuse measurement line (lib/gateReuse.js), in the JSON too', () => {
    const k = { gates: ['t'], sha: 'a1', clean: true, tree: 'x', setupHash: 's', toolchain: 'c', durationSec: 4 };
    const h = G.gateHealth([gate(0, k), gate(1, { ...k, sha: 'a2' })]);
    expect(h.reuse).toMatchObject({ total: 2, hits: 1, savedSec: 4 });
    expect(G.healthLines(h)).toContain('Would reuse (GF-6 measurement): 1 of 2 runs, 4 s saved (0 same commit, 0 unknown)');
  });
});

describe('rerun green and flaky files (TSTL-8C)', () => {
  const by = (h: { commands: { command: string }[] }, c: string) => h.commands.find((x) => x.command === c);

  it('a red, then a later green run of the same command on the same clean commit counts one rerunGreen, apart from flaky', () => {
    const rows = [
      gate(0, { gates: ['lint', 'test'], failed: ['test'], exit: 1, sha: 's1', clean: true }),
      gate(1, { gates: ['other'], sha: 's1', clean: true }), // another command between them does not break the pair
      gate(2, { gates: ['lint', 'test'], sha: 's1', clean: true }),
      gate(3, { gates: ['test'], sha: 's1', clean: true }), // a second green: the red is already paired
    ];
    const h = G.gateHealth(rows);
    expect(by(h, 'test')).toMatchObject({ red: 1, rerunGreen: 1, flaky: 0 });
    expect(by(h, 'lint')).toMatchObject({ rerunGreen: 0 });
    const lines: string[] = G.healthLines(h);
    expect(lines).toContain('Rerun green (red, then green on a later run of the same clean commit; not counted as flaky): test (1)');
    expect(lines.some((l) => l.startsWith('Flaky ('))).toBe(false);
  });

  it('keeps the last red per sha: two red runs then one green count one pair; a green on another sha counts none', () => {
    const rows = [
      gate(0, { gates: ['t'], failed: ['t'], exit: 1, sha: 'a', clean: true }),
      gate(1, { gates: ['t'], failed: ['t'], exit: 1, sha: 'a', clean: true }),
      gate(2, { gates: ['t'], sha: 'b', clean: true }),
      gate(3, { gates: ['t'], sha: 'a', clean: true }),
      gate(4, { gates: ['t'], sha: 'a', clean: true }),
    ];
    expect(by(G.gateHealth(rows), 't')).toMatchObject({ red: 2, rerunGreen: 1 });
  });

  it('a dirty-tree run never pairs, red or green, and a row without sha does not either', () => {
    const dirtyRed = [gate(0, { gates: ['t'], failed: ['t'], exit: 1, sha: 'a', clean: false }), gate(1, { gates: ['t'], sha: 'a', clean: true })];
    const dirtyGreen = [gate(0, { gates: ['t'], failed: ['t'], exit: 1, sha: 'a', clean: true }), gate(1, { gates: ['t'], sha: 'a', clean: false })];
    const noSha = [gate(0, { gates: ['t'], failed: ['t'], exit: 1, clean: true }), gate(1, { gates: ['t'], clean: true })];
    for (const rows of [dirtyRed, dirtyGreen, noSha]) {
      const h = G.gateHealth(rows);
      expect(by(h, 't')).toMatchObject({ rerunGreen: 0 });
      expect(G.healthLines(h).some((l: string) => l.startsWith('Rerun green'))).toBe(false);
    }
  });

  it('a row with flaky_files and no flaky counts in flakyFiles with the top files; a row with flaky does not', () => {
    const rows = [
      gate(0, { gates: ['t'], failed: ['t'], exit: 1, flakyFiles: ['a.test.ts', 'b.test.ts'] }),
      gate(1, { gates: ['t'], failed: ['t'], exit: 1, flakyFiles: ['a.test.ts'] }),
      gate(2, { gates: ['t'], flaky: ['t'], flakyFiles: ['c.test.ts'] }), // a flaky run: counted as flaky already
    ];
    const h = G.gateHealth(rows);
    expect(h.flakyFiles).toEqual({ runs: 2, top: [{ file: 'a.test.ts', count: 2 }, { file: 'b.test.ts', count: 1 }] });
    expect(by(h, 't')).toMatchObject({ flaky: 1 });
    expect(G.healthLines(h)).toContain('Flaky files (green on a file rerun while the run stayed red): 2 run(s); most often a.test.ts (2), b.test.ts (1)');
  });

  it('names at most 5 flaky files, and no line without any', () => {
    const files = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];
    const h = G.gateHealth([gate(0, { gates: ['t'], failed: ['t'], exit: 1, flakyFiles: files })]);
    expect(h.flakyFiles.top).toHaveLength(5);
    expect(G.healthLines(G.gateHealth([gate(0, { gates: ['t'] })])).some((l: string) => l.startsWith('Flaky files'))).toBe(false);
  });
});

// ---- Process: `gates.mjs --health` reads the time log and its rotated archives ----
describe('gates.mjs --health', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const f of temporary.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  it('prints the health table from the current log and an archive, runs no gate, and exits 0', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-health-'));
    temporary.push(folder);
    const log = path.join(folder, 'times.jsonl');
    fs.writeFileSync(log, JSON.stringify(gate(1, { gates: ['now-cmd'], durationSec: 4 })) + '\n');
    fs.writeFileSync(path.join(folder, 'times-2026-10.jsonl'), JSON.stringify(gate(-50_000, { gates: ['old-cmd'], durationSec: 2 })) + '\n');
    const configFile = path.join(folder, 'queue.config.json');
    // A gate that would fail loudly if --health ran it.
    fs.writeFileSync(configFile, JSON.stringify({ gates: { quick: ['node -e "process.exit(7)"'] } }));
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs'), '--health'], {
      encoding: 'utf8',
      env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: log },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Gate health/);
    expect(r.stdout).toMatch(/now-cmd/);
    expect(r.stdout).toMatch(/old-cmd/);
    const json = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs'), '--health', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: log },
    });
    expect(JSON.parse(json.stdout).runs).toBe(2);
  });
});

// ---- The load factor: the latest time against the best seen, now and on a calm machine ----
describe('the load factor', () => {
  it('gateRow keeps the free memory at the start of the run', () => {
    expect(TL.gateRow({ kind: 'quick', durationSec: 3, exit: 0, startFreeMemoryPct: 37.5 }).start_free_memory_pct).toBe(37.5);
    expect(TL.gateRow({ kind: 'quick', durationSec: 3, exit: 0 })).not.toHaveProperty('start_free_memory_pct');
  });

  it('is the latest green time over the best green time, and on a calm machine the p50 of the recent calm runs', () => {
    const rows = [
      gate(1, { gates: ['test'], durations: { test: 10 }, startFreeMemoryPct: 60 }), // the best, calm
      gate(2, { gates: ['test'], durations: { test: 11 }, minFreeMemoryPct: 55 }), // calm
      gate(3, { gates: ['test'], durations: { test: 12 }, minFreeMemoryPct: 50 }), // calm
      gate(4, { gates: ['test'], failed: ['test'], exit: 1, durations: { test: 2 } }), // red: never a time for the factor
      gate(5, { gates: ['test'], durations: { test: 24 }, minFreeMemoryPct: 8 }), // the latest, busy
    ];
    const h = G.gateHealth(rows, { calmFreePct: 40 });
    const test = h.commands.find((c: { command: string }) => c.command === 'test');
    expect(test).toMatchObject({ best: 10, latest: 24, loadNow: 2.4, loadCalm: 1.1 });
    const text = G.healthLines(h).join('\n');
    expect(text).toContain('x2.4 now, x1.1 on a calm machine');
    expect(text).toMatch(/LOAD: test .*busy machine/);
    expect(text).not.toMatch(/slower even on a calm machine/);
  });

  it('a gate that became slower on a calm machine says so', () => {
    const rows = [
      gate(1, { gates: ['test'], durations: { test: 10 }, minFreeMemoryPct: 60 }),
      gate(2, { gates: ['test'], durations: { test: 10 }, minFreeMemoryPct: 60 }),
      gate(3, { gates: ['test'], durations: { test: 18 }, minFreeMemoryPct: 60 }),
      gate(4, { gates: ['test'], durations: { test: 19 }, minFreeMemoryPct: 60 }),
      gate(5, { gates: ['test'], durations: { test: 20 }, minFreeMemoryPct: 60 }),
    ];
    const test = G.gateHealth(rows, { calmFreePct: 40 }).commands[0];
    expect(test.loadNow).toBe(2);
    expect(test.loadCalm).toBe(1.8);
    const text = G.healthLines(G.gateHealth(rows, { calmFreePct: 40 })).join('\n');
    expect(text).toMatch(/HINT: test is slower even on a calm machine \(x1\.8 of its best\)/);
    expect(text).not.toMatch(/LOAD: test/);
  });

  it('has no factor with fewer than 3 green timed runs, and no calm factor without a calm run', () => {
    const two = G.gateHealth([gate(1, { gates: ['a'], durations: { a: 5 } }), gate(2, { gates: ['a'], durations: { a: 9 } })]);
    expect(two.commands[0]).toMatchObject({ loadNow: null, loadCalm: null });
    expect(G.healthLines(two).join('\n')).not.toMatch(/ x\d/);
    const busy = G.gateHealth([1, 2, 3].map((i) => gate(i, { gates: ['a'], durations: { a: 5 * i }, minFreeMemoryPct: 5 })), { calmFreePct: 40 });
    expect(busy.commands[0]).toMatchObject({ loadNow: 3, loadCalm: null });
    const text = G.healthLines(busy).join('\n');
    expect(text).toContain('x3 now, not measured on a calm machine');
    expect(text).not.toMatch(/busy machine/); // unknown, so never blamed on the machine
  });

  it('STATS-BOARD-NOISE-1: calm is the load guard\'s own all-slots level, and under 3 calm runs the calm factor is not measured', () => {
    const LS = require('../../../../plugin/scripts/orchestrator/lib/loadSlots.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const at = LS.DEFAULTS.allSlotsFreeMemoryPct;
    expect(G.CALM_FREE_PCT).toBe(at);
    const runs = (calm: number) =>
      [10, 10, 10, 30].map((sec, i) => gate(i, { gates: ['a'], durations: { a: sec }, minFreeMemoryPct: i < calm ? at : at - 1 }));
    expect(G.gateHealth(runs(3)).commands[0]).toMatchObject({ loadNow: 3, loadCalm: 1 });
    expect(G.healthLines(G.gateHealth(runs(3))).join('\n')).toMatch(/LOAD: a .*busy machine/);
    expect(G.gateHealth(runs(2)).commands[0]).toMatchObject({ loadNow: 3, loadCalm: null });
    expect(G.healthLines(G.gateHealth(runs(2))).join('\n')).not.toMatch(/LOAD: a/);
  });

  it('counts the best only over the window of recent green runs', () => {
    const rows = [
      gate(0, { gates: ['a'], durations: { a: 1 } }), // outside a window of 3
      ...[1, 2, 3].map((i) => gate(i, { gates: ['a'], durations: { a: 10 } })),
    ];
    expect(G.gateHealth(rows, { window: 3 }).commands[0]).toMatchObject({ best: 10, loadNow: 1 });
  });
});

// ---- Process: the start memory reaches the gate row, and --health takes the calm level from the load guard ----
describe('gates.mjs and the load factor', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const f of temporary.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });
  const GATES = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs');

  it('a gate run records the free memory at its start', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-load-start-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
    g('init', '-q', '-b', 'develop');
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    g('add', '--', 'README.md');
    g('commit', '-q', '-m', 'start');
    const log = path.join(folder, 'times.jsonl');
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gates: { quick: ['node -e "0"'] }, loadGuard: { minFreeMemoryPct: 10 } }));
    const r = spawnSync(process.execPath, [GATES, '--quick', '--cwd', repo], {
      encoding: 'utf8',
      env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: log, QUEUE_LOAD: 'free=33' },
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const row = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop() as string);
    expect(row.start_free_memory_pct).toBe(33);
  });

  it('--health counts a run as calm from loadGuard.allSlotsFreeMemoryPct', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-load-health-'));
    temporary.push(folder);
    const log = path.join(folder, 'times.jsonl');
    fs.writeFileSync(log, [10, 10, 20].map((d, i) => JSON.stringify(gate(i, { gates: ['t'], durations: { t: d }, minFreeMemoryPct: 35 }))).join('\n') + '\n');
    const health = (allSlots: number) => {
      const configFile = path.join(folder, `queue-${allSlots}.config.json`);
      fs.writeFileSync(configFile, JSON.stringify({ gates: { quick: ['node -e "process.exit(7)"'] }, loadGuard: { allSlotsFreeMemoryPct: allSlots } }));
      return spawnSync(process.execPath, [GATES, '--health'], {
        encoding: 'utf8',
        env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: log },
      }).stdout;
    };
    expect(health(50)).toContain('x2 now, not measured on a calm machine');
    expect(health(30)).toContain('x2 now, x1 on a calm machine');
  });
});
