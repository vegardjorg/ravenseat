// =============================================================
// gateHealth.js: the gate health view (`ravenseat gates --health`): per gate command how many runs, how many red, how
// many flaky, the p50/p95 seconds, the slowest, and the commands that were never red over many runs.
//
// WHY: a gate costs time on every run, and a gate that never goes red may not catch anything (a test that asserts on a
// test double, a check whose pattern matches nothing). Both are invisible run by run. Read from the time log's `gate`
// rows (lib/timeLogRows.js gateRow) and `flakyGate` rows (lib/eventRows.js), across the monthly archives, so the
// history is long enough to say "never red in 50 runs".
//
// Why its own view under `gates` and not in `ravenseat cost` or `doctor`: cost is about money and doctor about the
// setup; this is about the gates themselves (time and whether they catch anything), it is read-only and it needs no
// gate slot, so it lives with the command that runs them.
//
// Counting:
//   - a run of a command: the command is in the row's `gates`; red: it is in `failed`;
//   - flaky: in the row's `flaky` (a track's red-then-green rerun), or in a flakyGate row from the base gate. A track's
//     flakyGate row is skipped: its gate row already carries `flaky`, so it would count twice;
//   - seconds: the row's `durations[command]` (newer rows); a single-command row without it uses the run's
//     `duration_s`; otherwise the run is not timed for that command (`timed` < `runs`);
//   - p50/p95: nearest rank over the timed runs;
//   - never red: at least `minRuns` runs, none red and none flaky.
//   - the load factor: over the last `window` green timed runs of a command (red runs are left out: a fast fail or a
//     timeout says nothing about speed), `best` is the fastest and `latest` the newest. `loadNow` = latest / best.
//     `loadCalm` = the p50 of the last `recent` runs on a calm machine / best. A run is calm when its free memory
//     (`min_free_memory_pct`, else `start_free_memory_pct`) was at least `calmFreePct` (the load guard's "all slots"
//     level). A high loadNow with a low loadCalm is a busy machine; a high loadCalm is a gate that became slower.
//     Both are null below MIN_FACTOR_RUNS green timed runs; loadCalm also below MIN_CALM_RUNS calm runs: not measured,
//     so a high loadNow alone never says busy (STATS-BOARD-NOISE-1).
//   - reuse: the GF-6 measurement (lib/gateReuse.js), how many runs an earlier green run on the same tree, setup and
//     toolchain would have spared. One line; it skips nothing.
//   - layers (GATE-COUNT-1): per gate layer, the rows whose `layers` name it, over the rows that record `layers`;
//     GATE-COUNT-2: and apart, the gateLayer rows (a layer that acted outside a gates.mjs run).
//   - rerun green (TSTL-8C c): per command the last red run on a clean tree is kept by its `sha`; a later green run of
//     that command on the same sha, also clean, counts one `rerunGreen` (and clears the red, so a pair counts once).
//     A dirty-tree run never pairs: the uncommitted change may be what turned it green. Shown apart from flaky (a
//     flaky run is red-then-green inside one run; this is two runs), and it does not count as flaky.
//   - flaky files (TSTL-8C d): a row with `flaky_files` and no `flaky` (a file rerun where some files went green but
//     the run stayed red) adds one to `flakyFiles.runs`, and its files to the top list. A row with `flaky` is already
//     counted as a flaky run, so its files are not counted again.
// Pure functions without I/O. Tested in lib/__tests__/gateHealth.test.ts.
// =============================================================
'use strict';

const GR = require('./gateReuse.js');
const LS = require('./loadSlots.js');
const { LAYER_IDS } = require('./timeLogRows.js');

/** Runs before "never red" says anything. */
const MIN_RUNS = 50;
/** The load factor: green runs looked at for the best time, calm runs for the calm p50, and runs before it says anything. */
const WINDOW = 100;
const RECENT = 10;
const MIN_FACTOR_RUNS = 3;
/** Calm runs before the calm factor says anything; under it loadCalm is null ("not measured"). */
const MIN_CALM_RUNS = 3;
/** Free memory (%) from which a run counts as calm: the load guard's own default for "all slots open" (one source). */
const CALM_FREE_PCT = LS.DEFAULTS.allSlotsFreeMemoryPct;
/** A calm factor from here says the gate itself became slower; a factor now from LOAD_NOW (with a low calm one) says load. */
const SLOWER = 1.5;
const LOAD_NOW = 2;
/** How many flaky files the health view names. */
const TOP_FLAKY_FILES = 5;

const round1 = (x) => Math.round(x * 10) / 10;

/** The load factor of one command from its green timed runs in log order ({ sec, free }), or nulls. */
function loadFactor(green, { window = WINDOW, recent = RECENT, calmFreePct = CALM_FREE_PCT } = {}) {
  const w = green.slice(-window);
  if (w.length < MIN_FACTOR_RUNS) return { best: null, latest: null, loadNow: null, loadCalm: null };
  const best = Math.min(...w.map((g) => g.sec));
  const latest = w[w.length - 1].sec;
  if (!(best > 0)) return { best, latest, loadNow: null, loadCalm: null };
  const calm = w.filter((g) => g.free != null && g.free >= calmFreePct).slice(-recent).map((g) => g.sec).sort((a, b) => a - b);
  return {
    best,
    latest,
    loadNow: round1(latest / best),
    loadCalm: calm.length >= MIN_CALM_RUNS ?round1(percentile(calm, 0.5) / best) : null,
  };
}

/** Nearest-rank percentile of sorted numbers (null for an empty list). */
function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length))) - 1];
}

/**
 * The gate, flakyGate and gateLayer (GATE-COUNT-2) rows from the time log text; other rows and broken lines are
 * skipped. Readers of gate runs filter on event 'gate', so a gateLayer row is only counted by layerCounts.
 */
function rowsFromText(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.includes('"gate"') && !line.includes('"flakyGate"') && !line.includes('"gateLayer"')) continue; // cheap skip before JSON.parse
    try {
      const r = JSON.parse(line);
      if (r?.event === 'gate' || r?.event === 'flakyGate' || r?.event === 'gateLayer') out.push(r);
    } catch {
      // error-ignored: a half-written line; the rest of the log still counts
    }
  }
  return out;
}

/**
 * @param {object[]} rows gate and flakyGate rows
 * @param {{ minRuns?: number, window?: number, recent?: number, calmFreePct?: number }} [opts]
 * @returns {{ runs: number, minRuns: number, commands: { command: string, runs: number, red: number, flaky: number,
 *   timed: number, p50: number|null, p95: number|null, max: number|null, best: number|null, latest: number|null,
 *   loadNow: number|null, loadCalm: number|null, rerunGreen: number }[], neverRed: object[],
 *   flakyFiles: { runs: number, top: { file: string, count: number }[] } }}
 */
function gateHealth(rows, { minRuns = MIN_RUNS, window = WINDOW, recent = RECENT, calmFreePct = CALM_FREE_PCT } = {}) {
  const per = new Map();
  const of = (c) => {
    if (!per.has(c)) per.set(c, { command: c, runs: 0, red: 0, flaky: 0, rerunGreen: 0, secs: [], green: [] });
    return per.get(c);
  };
  let runs = 0;
  /** TSTL-8C c: `${command}\n${sha}` of the last clean red run not yet paired with a green one. */
  const redBySha = new Set();
  /** TSTL-8C d: rows with flaky_files and no flaky, and how often each file was named. */
  let flakyFileRuns = 0;
  const fileCounts = new Map();
  for (const r of rows ?? []) {
    if (r?.event === 'flakyGate') {
      if (String(r.source ?? '').startsWith('track gate')) continue;
      for (const c of r.commands ?? []) of(c).flaky++;
      continue;
    }
    if (r?.event !== 'gate') continue;
    const gates = Array.isArray(r.gates) ? r.gates : [];
    if (!gates.length) continue;
    runs++;
    const failed = new Set(Array.isArray(r.failed) ? r.failed : []);
    const free = Number.isFinite(r.min_free_memory_pct) ? r.min_free_memory_pct : Number.isFinite(r.start_free_memory_pct) ? r.start_free_memory_pct : null;
    const pairable = r.clean === true && typeof r.sha === 'string' && r.sha !== '';
    for (const c of gates) {
      const x = of(c);
      x.runs++;
      if (failed.has(c)) x.red++;
      if (pairable) {
        const key = `${c}\n${r.sha}`;
        if (failed.has(c)) redBySha.add(key);
        else if (redBySha.delete(key)) x.rerunGreen++;
      }
      const d = r.durations?.[c];
      let sec = null;
      if (Number.isFinite(d)) sec = d;
      else if (!r.durations && gates.length === 1 && Number.isFinite(r.duration_s)) sec = r.duration_s;
      if (sec == null) continue;
      x.secs.push(sec);
      if (!failed.has(c)) x.green.push({ sec, free });
    }
    const flaky = Array.isArray(r.flaky) ? r.flaky : [];
    for (const c of flaky) of(c).flaky++;
    const files = Array.isArray(r.flaky_files) ? r.flaky_files.filter((f) => typeof f === 'string' && f) : [];
    if (files.length && !flaky.length) {
      flakyFileRuns++;
      for (const f of new Set(files)) fileCounts.set(f, (fileCounts.get(f) ?? 0) + 1);
    }
  }
  const flakyFiles = {
    runs: flakyFileRuns,
    top: [...fileCounts]
      .map(([file, count]) => ({ file, count }))
      .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
      .slice(0, TOP_FLAKY_FILES),
  };
  const commands = [...per.values()]
    .map(({ secs, green, ...x }) => {
      const s = secs.sort((a, b) => a - b);
      return {
        ...x,
        timed: s.length,
        p50: percentile(s, 0.5),
        p95: percentile(s, 0.95),
        max: s.length ? s[s.length - 1] : null,
        ...loadFactor(green, { window, recent, calmFreePct }),
      };
    })
    .sort((a, b) => (b.p95 ?? -1) - (a.p95 ?? -1) || b.runs - a.runs || a.command.localeCompare(b.command));
  const neverRed = commands.filter((c) => c.runs >= minRuns && c.red === 0 && c.flaky === 0);
  return { runs, minRuns, commands, neverRed, flakyFiles, reuse: GR.gateReuse(rows), layers: layerCounts(rows) };
}

/**
 * GATE-COUNT-1: per gate layer (lib/timeLogRows.js LAYER_IDS) the gate rows that name it in `layers`, over every gate
 * row that records the field (`recorded`; older rows have none, so they are not counted as "no layer acted").
 * GATE-COUNT-2: plus the gateLayer rows (lib/timeLogRows.js gateLayerRow), one per act of a layer outside a gates.mjs
 * run (receive's deferral, merge's reuse, the push check's CI proof), counted apart as `acts` (`outside` in total).
 * @returns {{ recorded: number, outside: number, counts: { layer: string, runs: number, acts: number }[] }}
 */
function layerCounts(rows) {
  const n = new Map(LAYER_IDS.map((id) => [id, { runs: 0, acts: 0 }]));
  let recorded = 0;
  let outside = 0;
  for (const r of rows ?? []) {
    if (r?.event === 'gateLayer') {
      if (!n.has(r.layer)) continue;
      outside++;
      n.get(r.layer).acts++;
      continue;
    }
    if (r?.event !== 'gate' || !Array.isArray(r.layers)) continue;
    recorded++;
    for (const id of new Set(r.layers)) if (n.has(id)) n.get(id).runs++;
  }
  return { recorded, outside, counts: [...n].map(([layer, c]) => ({ layer, runs: c.runs, acts: c.acts })) };
}

/**
 * The layer lines: one per layer with its count (and its acts outside a run, when it has any), or one line when no
 * row records layers yet.
 */
function layerLines(l) {
  if (!l?.recorded && !l?.outside) return ['Gate layers: no gate run in the time log records its layers yet (runs from GATE-COUNT-1 on do).'];
  return [
    `Gate layers (how many of the ${l.recorded} run(s) that record layers each one acted on` +
      (l.outside ? `, and its ${l.outside} act(s) outside a gate run: receive's deferral, merge's reuse, the push check's CI proof` : '') +
      '):',
    ...l.counts.map((c) => `  ${c.layer}: ${c.runs} run(s)${c.acts ? `, ${c.acts} act(s) outside a run` : ''}`),
  ];
}

/** The lines for `ravenseat gates --health`. */
function healthLines(h) {
  if (!h.runs)
    return [
      'Gate health: No gate runs in the time log yet (every ravenseat gates run adds one).',
      // GATE-COUNT-2: a deferral or reuse is logged without a run, so its count shows even then.
      ...(h.layers?.outside ? layerLines(h.layers) : []),
    ];
  const s = (x) => (x == null ? '?' : `${x} s`);
  const out = [`Gate health (${h.runs} run(s) in the time log and its archives; slowest by p95 first):`];
  const load = (c) =>
    c.loadNow == null ? '' : `, load x${c.loadNow} now, ${c.loadCalm == null ? 'not measured on a calm machine' : `x${c.loadCalm} on a calm machine`}`;
  for (const c of h.commands)
    out.push(
      `  ${c.command}: ${c.runs} run(s), ${c.red} red, ${c.flaky} flaky, p50 ${s(c.p50)}, p95 ${s(c.p95)}, slowest ${s(c.max)}` +
        load(c) +
        (c.timed < c.runs ? ` (timed in ${c.timed} of ${c.runs})` : ''),
    );
  if (h.commands.some((c) => c.loadNow != null))
    out.push('Load: the latest green time against the best one seen (x1 = as fast as ever); a calm machine has enough free memory.');
  for (const c of h.commands) {
    if (c.loadCalm != null && c.loadCalm >= SLOWER)
      out.push(`HINT: ${c.command} is slower even on a calm machine (x${c.loadCalm} of its best): the gate itself became slower.`);
    else if (c.loadCalm != null && c.loadNow >= LOAD_NOW)
      out.push(
        `LOAD: ${c.command} took x${c.loadNow} of its best last time but x${c.loadCalm} on a calm machine: ` +
          'probably a busy machine, not a slower gate.',
      );
  }
  const flaky = h.commands.filter((c) => c.flaky > 0).sort((a, b) => b.flaky - a.flaky);
  if (flaky.length) out.push(`Flaky (red, then green on a rerun): ${flaky.map((c) => `${c.command} (${c.flaky})`).join(', ')}`);
  const rerun = h.commands.filter((c) => c.rerunGreen > 0).sort((a, b) => b.rerunGreen - a.rerunGreen);
  if (rerun.length)
    out.push(
      `Rerun green (red, then green on a later run of the same clean commit; not counted as flaky): ${rerun.map((c) => `${c.command} (${c.rerunGreen})`).join(', ')}`,
    );
  if (h.flakyFiles?.runs)
    out.push(
      `Flaky files (green on a file rerun while the run stayed red): ${h.flakyFiles.runs} run(s); most often ` +
        h.flakyFiles.top.map((f) => `${f.file} (${f.count})`).join(', '),
    );
  for (const c of h.neverRed)
    out.push(
      `HINT: ${c.command} was never red in ${c.runs} run(s) and may not catch anything: try breaking the code it guards ` +
        'and see that it goes red.',
    );
  if (!h.neverRed.length) out.push(`No command has gone ${h.minRuns} or more runs without a red one.`);
  if (h.reuse) out.push(GR.reuseLine(h.reuse));
  if (h.layers) out.push(...layerLines(h.layers));
  return out;
}

module.exports = { MIN_RUNS, WINDOW, RECENT, MIN_CALM_RUNS, CALM_FREE_PCT, SLOWER, LOAD_NOW, percentile, rowsFromText, loadFactor, gateHealth, healthLines, layerCounts, layerLines };
