// =============================================================
// __tests__/fixtures/pulseParseMeasure.mjs: PULSE-PARSE's before/after timing of the pulse's time log and label work
// (plans/token-and-load-review-2026-12-10.md section 6.1), without a live pulse-check (which writes the orchestrator
// marker and whose stuck sweep can act).
//
//   node pulseParseMeasure.mjs --data <queue data folder> --old <repo root> --new <repo root> [--transcripts <dir>] [--runs <n>]
//
// It copies queue.json and the time log files (times*.jsonl) of --data into a temporary folder and never writes to
// --data. Each side runs in its own node process with the queue env pointed at the copy (QUEUE_FOLDER, QUEUE_TIME_LOG,
// QUEUE_CONFIG) and QUEUE_TRANSCRIPTS at --transcripts (read only; default: the Claude Code transcripts folder of
// the --old repo, as the queue finds it). It times, per pulse:
//   old  what main's pulse did for the log and labels: readTimeLog for findSilent and again for findSpinning (both
//        over activeFrom of the active tasks; the real ones narrow to candidates with a worktree, so this is the upper
//        bound) and attemptRows (a third read, labels from whole transcripts) for the tasks with an open attempt.
//   new  cli/pulseCheck.mjs pulseLog: rows() once and goneRows() (labels from the first 64 KB); cold = no offset
//        sidecar (the first pulse), warm = from the saved offset (every later pulse).
// Prints the median ms of --runs runs (default 5) per line. Read only apart from the temporary copy, removed at the end.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const CLI_DIR = (root) => path.join(root, 'plugin', 'scripts', 'orchestrator', 'cli');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function median(list) {
  const s = [...list].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function timeIt(f, runs) {
  const out = [];
  for (let i = 0; i < runs; i += 1) {
    const t = process.hrtime.bigint();
    f();
    out.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  return median(out).toFixed(1);
}

/** One side, in its own process (fresh module state), with the env already pointing at the copy. */
async function child(side, root, runs) {
  const queue = JSON.parse(fs.readFileSync(path.join(process.env.QUEUE_FOLDER, 'queue.json'), 'utf8'));
  const tasks = queue.tasks ?? [];
  const T = await import(pathToFileURL(path.join(CLI_DIR(root), 'tracks.mjs')).href);
  const active = tasks.filter((o) => ['running', 'review', 'picked'].includes(o?.status));
  if (side === 'old') {
    const ms = timeIt(() => {
      if (active.length) {
        T.readTimeLog({ from: T.activeFrom(active) }); // findSilent
        T.readTimeLog({ from: T.activeFrom(active) }); // findSpinning
      }
      T.attemptRows(tasks.filter((o) => ['running', 'review'].includes(o?.status))); // findGone
    }, runs);
    console.log(`old (main): ${ms} ms per pulse (${active.length} active task(s))`);
    return;
  }
  const P = await import(pathToFileURL(path.join(CLI_DIR(root), 'pulseCheck.mjs')).href);
  const idx = `${process.env.QUEUE_TIME_LOG}.pulse.idx`;
  const once = () => {
    const log = P.pulseLog(queue);
    if (active.length) log.rows();
    log.goneRows();
  };
  const cold = timeIt(() => {
    fs.rmSync(idx, { force: true });
    once();
  }, runs);
  once();
  const warm = timeIt(once, runs);
  console.log(`new (track): cold ${cold} ms, warm ${warm} ms per pulse (${active.length} active task(s))`);
}

/** The child's env (HE-1): none of the caller's GIT_*, QUEUE_* or RAVENSEAT_* settings, plus `extra`. */
function cleanEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
  return { ...env, ...extra };
}

async function main() {
  const side = arg('--child');
  const runs = Number(arg('--runs', '5')) || 5;
  if (side) return child(side, arg('--root'), runs);
  const data = arg('--data');
  const oldRoot = arg('--old');
  const newRoot = arg('--new');
  if (!data || !oldRoot || !newRoot) {
    console.error('Use: node pulseParseMeasure.mjs --data <queue data folder> --old <repo root> --new <repo root> [--transcripts <dir>] [--runs <n>]');
    process.exit(2);
  }
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-parse-measure-'));
  try {
    fs.copyFileSync(path.join(data, 'queue.json'), path.join(copy, 'queue.json'));
    for (const f of fs.readdirSync(data)) if (/^times.*\.jsonl$/.test(f)) fs.copyFileSync(path.join(data, f), path.join(copy, f));
    fs.writeFileSync(path.join(copy, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
    const log = path.join(copy, 'times.jsonl');
    console.log(`copy of ${data}: times.jsonl ${fs.existsSync(log) ? fs.statSync(log).size : 0} bytes`);
    const env = cleanEnv({ QUEUE_FOLDER: copy, QUEUE_CONFIG: path.join(copy, 'queue.config.json'), QUEUE_TIME_LOG: log });
    const transcripts = arg('--transcripts');
    if (transcripts) env.QUEUE_TRANSCRIPTS = transcripts;
    for (const [s, root] of [['old', oldRoot], ['new', newRoot]]) {
      process.stdout.write(execFileSync(process.execPath, [SELF, '--child', s, '--root', root, '--runs', String(runs)], { env, cwd: oldRoot, encoding: 'utf8' }));
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

await main();
