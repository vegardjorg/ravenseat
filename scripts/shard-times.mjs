#!/usr/bin/env node
// =============================================================
// scripts/shard-times.mjs: makes scripts/shard-times.json, the measured seconds per test file on Windows CI.
//
// Why: the slowest Windows shard sets how long CI takes. test-sequencer.mjs packs the shards by this table; a file it does
// not name gets the older estimate (slow-e2e.json, then the file size). Nothing else reads the table.
//
// How: the shard jobs upload vitest's JSON reports (the ones scripts/ci-shard-coverage.mjs checks). Download them, then
// run this. It prints the slowest shard as measured, and simulated with the estimate and with the table; --write saves it.
//   gh run download <run id> --pattern "vitest-shard-*" --dir <dir>
//   node scripts/shard-times.mjs --reports <dir> --run <run id> [--write]
//
// The simulation: each vitest project is split on its own, as vitest does it (groupOf); a shard's seconds are the sum of its files' times, times the run's own ratio of wall time to file time
// (the forks run side by side). It leaves out what a report does not hold, such as checkout and npm ci.
// Exit code: 0 done, 1 the reports cannot be used (nothing is written), 2 usage error.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startedAs } from '../plugin/scripts/orchestrator/lib/projectRoot.js';
import { newestAttempts } from './ci-shard-coverage.mjs';
import { SLOW_LIST } from './test-changed.mjs';
import { isUnitFile } from './test-pools.mjs';
import { balancedShard, SHARD_TIMES, shardTime, slowTimes } from './test-sequencer.mjs';

const { parseJson } = createRequire(import.meta.url)('../plugin/scripts/orchestrator/lib/stateFile.js');
const ROOT =path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ABOUT = 'Seconds per test file on Windows CI, used only to split the CI shards (scripts/test-sequencer.mjs). Made by scripts/shard-times.mjs from the vitest-shard reports of one run.';

/** A report's absolute path (another machine's) as the repo path `exists` knows, or null when no such file is here. Pure. */
export function repoPath(name, exists) {
  const parts = String(name).replace(/\\/g, '/').split('/');
  for (let i = 0; i < parts.length; i++) {
    const rel = parts.slice(i).join('/');
    if (rel && !path.posix.isAbsolute(rel) && !/^[A-Za-z]:/.test(rel) && exists(rel)) return rel;
  }
  return null;
}

/**
 * The times in the shard reports: { times: Map of repo path to seconds, walls: seconds per shard, gone: files no longer
 * here }. A report without test results throws: a table from half a run would pack the other half by guess. Pure.
 */
export function measure(reports, exists) {
  const times = new Map();
  const walls = [];
  const gone = [];
  for (const { file, json } of reports) {
    const results = Array.isArray(json?.testResults) ? json.testResults : [];
    if (!results.length || !Number.isFinite(json.startTime)) throw new Error(`${file} has no test results`);
    let end = json.startTime;
    for (const t of results) {
      const ms = t.endTime - t.startTime;
      if (!Number.isFinite(ms) || ms < 0) throw new Error(`${file} has no usable time for ${t.name}`);
      end = Math.max(end, t.endTime);
      const rel = repoPath(t.name, exists);
      if (rel) times.set(rel, (times.get(rel) ?? 0) + ms / 1000);
      else gone.push(t.name);
    }
    walls.push((end - json.startTime) / 1000);
  }
  return { times, walls, gone };
}

/** The vitest.config.mjs project a test file runs in: vitest splits each project's files over the shards on its own. Pure. */
export function groupOf(rel, text) {
  if (/vi\.setConfig\(\{\s*maxConcurrency/.test(text)) return 'e2e-concurrent';
  return isUnitFile(rel, text) ? 'unit' : 'e2e';
}

/** The files of each of `count` shards when every group is packed by `timeOf` (ms) on its own, as vitest does. Pure. */
export function splitShards(files, count, timeOf, group) {
  const groups = new Map();
  for (const f of files) {
    const name = group(f);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(f);
  }
  return Array.from({ length: count }, (_, i) => [...groups.values()].flatMap((list) => balancedShard(list, { index: i + 1, count, timeOf })));
}

/**
 * The table's text: one file per line, sorted, in tenths of a second. At least 0.1: a report leaves out a file's start and
 * imports, and files of 0 s would all land on the same shard. Pure.
 */
export function tableText(times, { run, measured }) {
  const files = Object.fromEntries([...times].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, sec]) => [f, Math.max(1, Math.round(sec * 10)) / 10]));
  return `${JSON.stringify({ about: ABOUT, run, measured, files }, null, 2)}\n`;
}

function readReports(dir) {
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /^vitest-shard-\d+\.json$/.test(path.basename(f)));
  if (!files.length) throw new Error(`no vitest-shard-<n>.json under ${dir}`);
  const found = files.map((f) => ({ file: path.basename(f), folder: path.basename(path.dirname(path.join(dir, f))), at: path.join(dir, f) }));
  return newestAttempts(found).map((r) => ({ file: r.file, json: parseJson(fs.readFileSync(r.at, 'utf8')) }));
}

export function main(argv, { root = ROOT, say = console.log } = {}) {
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const dir = opt('--reports');
  const run = opt('--run');
  if (!dir || !/^\d+$/.test(run ?? '')) {
    say('Use: node scripts/shard-times.mjs --reports <dir> --run <run id> [--write]');
    return 2;
  }
  try {
    const reports = readReports(dir);
    const { times, walls, gone } = measure(reports, (rel) => fs.existsSync(path.join(root, rel)));
    const text = tableText(times, { run: Number(run), measured: new Date(reports[0].json.startTime).toISOString().slice(0, 10) });
    const table = new Map(Object.entries(JSON.parse(text).files));
    const slow = slowTimes(fs.readFileSync(path.join(root, SLOW_LIST), 'utf8'));
    const size = (f) => fs.statSync(path.join(root, f)).size;
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const ratio = sum(walls) / sum([...times.values()]);
    const group = (f) => groupOf(f, fs.readFileSync(path.join(root, f), 'utf8'));
    const slowest = (timeOf) => Math.max(...splitShards([...times.keys()], walls.length, timeOf, group).map((list) => sum(list.map((f) => times.get(f))))) * ratio;
    const before = slowest((f) => shardTime(f, size(f), { slow }));
    const after = slowest((f) => shardTime(f, size(f), { table, slow }));
    say(`shard-times: run ${run}, ${walls.length} shards, ${times.size} test files${gone.length ? `, ${gone.length} no longer here` : ''}`);
    say(`slowest shard: ${Math.round(Math.max(...walls))} s measured; simulated ${Math.round(before)} s with the estimate, ${Math.round(after)} s with the table (${Math.round(before - after)} s shorter)`);
    if (argv.includes('--write')) {
      fs.writeFileSync(path.join(root, SHARD_TIMES), text);
      say(`wrote ${SHARD_TIMES}`);
    }
    return 0;
  } catch (e) {
    say(`shard-times: nothing written: ${e.message}`);
    return 1;
  }
}

if (startedAs(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
