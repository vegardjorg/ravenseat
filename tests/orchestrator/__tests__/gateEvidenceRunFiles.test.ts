// =============================================================
// gateEvidenceRunFiles.test.ts: EVIDENCE-LOCK-1, the gate evidence lock is held only to open a run's window and to
// record, so one long full run never stalls every other gate of the project.
//
// Measured 13.12: one merge's full run held the project's evidence lock for 1,605 s, and three receives (plans of
// 30-120 s) waited 20-30 min each. Locks: (A1/A4) two real gates.mjs runs of one project with 2 gate slots run their
// commands at the same time, and a short run next to a long one ends in about its own time; both green, neither
// tampered; (A2, RT-03) a store change made outside the lock (a direct write, a nested library write, a file put into
// the run folder) is still red tampered and dropped, while another run's locked write during the window is kept and not
// flagged; (A3) a run that died while recording leaves no lock and no window that blocks.
// Temporary folders only: never the real store or the real queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { ID, ORCH, registerTempCleanup, temporary } from './helpers/gateEvidenceFlowProject';
import * as GE from '../../../plugin/scripts/orchestrator/lib/gateEvidence';
import * as GQ from '../../../plugin/scripts/orchestrator/lib/gateQueue';

registerTempCleanup();

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const LIB = path.join(ORCH, 'lib', 'gateEvidence.js');

function tempDir(prefix = 'queue-evrun-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
}

const runEntry = (time: string, sha = A) => GE.entry({ kind: 'quick', sha, clean: true, exit: 0, gates: ['npm test'], time } as never);
const times = (file: string) => GE.readStore(file).entries.map((x) => x.time ?? x.kind);

/** A pid that is certainly not running: a child that has exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', env: cleanEnv() });
  return Number(r.stdout);
}

/** Another process appends `e` with the library (it takes the lock itself) and prints true or false. */
function appendFromProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv()) {
  const script = path.join(dir, `append-${Date.now()}-${Math.random().toString(36).slice(2)}.cjs`);
  fs.writeFileSync(script, `const GE = require(${JSON.stringify(LIB)});\nprocess.stdout.write(String(GE.append(${JSON.stringify(file)}, ${JSON.stringify(e)}, { waitMs: 30000 })));\n`);
  return spawnSync(process.execPath, [script], { encoding: 'utf8', env }).stdout;
}

describe('EVIDENCE-LOCK-1 (A2, RT-03): a run window tells a locked write from tampering', () => {
  it('no lock is held while the window is open; another run\'s locked append is kept and not flagged; the store compacts after', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const o = GE.openWindow(file, { env: cleanEnv() });
    expect(o.opened).toBe(true);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    expect(GE.liveWindows(file)).toHaveLength(1);
    // Another run of the project records meanwhile (a receive, the done command's entry): under the lock.
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    expect(times(file)).toEqual(['old', 'other']);
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['old', 'other', 'run']);
    expect(GE.readStore(file).entries.at(-1)).not.toHaveProperty('tampered');
    // No window open any more: everything is in the compacted file, the run folder holds no entry.
    expect(GE.liveWindows(file)).toHaveLength(0);
    expect(fs.readdirSync(GE.runDir(file)).filter((n) => n !== 'windows')).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((x: { time: string }) => x.time)).toEqual(['old', 'other', 'run']);
  }, 60_000);

  it('a direct write to the store during the window is dropped and the run is red tampered', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const o = GE.openWindow(file, { env: cleanEnv() });
    // A second session writes outside the lock (the store's own writer, no lock taken).
    GE.writeStore(file, GE.add(GE.readStore(file), runEntry('forged', B)));
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: true });
    expect(times(file)).toEqual(['old', 'run']);
    expect(GE.readStore(file).entries.at(-1)).toMatchObject({ ok: false, tampered: true, tamper_reason: 'the evidence store changed during the run' });
    expect(GE.verdict(GE.readStore(file).entries, { sha: B, commands: ['npm test'] })).toBe('missing');
  });

  it('a gate command of the run appends with the library (it inherits the window mark): red tampered, the entry dropped', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const o = GE.openWindow(file, { env: cleanEnv() });
    // Another run's window is open too, so a locked writer would seal a run file; the nested one never does.
    const other = GE.openWindow(file, { env: cleanEnv() });
    const nested = { ...cleanEnv(), QUEUE_EVIDENCE_LOCK: GE.lockToken(file) };
    expect(appendFromProcess(dir, file, runEntry('forged', B), nested)).toBe('true');
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() });
    expect(r.tampered).toBe(true);
    expect(times(file)).toEqual(['run']);
    GE.closeWindow(other.window);
  }, 60_000);

  it('a file put into the run folder without the lock is never read, and the run is red tampered; a sealed one of another run stays', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const o = GE.openWindow(file, { env: cleanEnv() });
    // Another run records under the lock while this window is open: a sealed run file.
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    // A gate command writes a green entry into the run folder by hand.
    fs.writeFileSync(path.join(GE.runDir(file), '999999999999-forged.json'), JSON.stringify(runEntry('forged', B)));
    expect(times(file)).toEqual(['other']);
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() });
    expect(r.tampered).toBe(true);
    expect(times(file)).toEqual(['other', 'run']);
    expect(GE.readStore(file).entries.at(-1)).toMatchObject({ ok: false, tampered: true });
    expect(fs.existsSync(path.join(GE.runDir(file), '999999999999-forged.json'))).toBe(false);
  }, 60_000);

  it('two windows side by side: the first to record seals its own file, the other is not tampered, both entries stay in order', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const long = GE.openWindow(file, { env: cleanEnv() });
    const short = GE.openWindow(file, { env: cleanEnv() });
    expect(GE.recordRun({ file, before: short.window, entry: runEntry('short'), env: cleanEnv() })).toEqual({ recorded: true, tampered: false });
    // The long run's window is still open, so the short run's entry is a sealed run file a reader sees at once.
    expect(times(file)).toEqual(['short']);
    expect(fs.existsSync(file)).toBe(false);
    expect(GE.recordRun({ file, before: long.window, entry: runEntry('long'), env: cleanEnv() })).toEqual({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['short', 'long']);
    expect(GE.liveWindows(file)).toHaveLength(0);
  });
});

describe('EVIDENCE-LOCK-1 (A3): a run that dies while recording leaves nothing that blocks', () => {
  it('a dead lock holder is taken over and a dead run\'s window does not count', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const gone = deadPid();
    // The dead run held the lock and had its window open when it died.
    expect(GQ.tryAcquire({ root: GE.lockRoot(file), slots: 1, who: { kind: 'evidence-append' }, pid: gone }).ok).toBe(true);
    fs.mkdirSync(GE.windowsDir(file), { recursive: true });
    fs.writeFileSync(path.join(GE.windowsDir(file), 'gw-dead.json'), JSON.stringify({ pid: gone, until: new Date(Date.now() + 3_600_000).toISOString() }));
    const t0 = Date.now();
    const o = GE.openWindow(file, { env: cleanEnv(), waitMs: 10_000, pollMs: 50 });
    expect(o.opened).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(GE.liveWindows(file, { except: o.window.id })).toEqual([]);
    expect(GE.recordRun({ file, before: o.window, entry: runEntry('after'), env: cleanEnv() })).toEqual({ recorded: true, tampered: false });
    // Compacted at once: the dead window does not hold the store open.
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((x: { time: string }) => x.time)).toEqual(['after']);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
  });
});

describe('EVIDENCE-LOCK-1 (A1, A4): two gate runs of one project run their commands at the same time', () => {
  /** A main checkout (it records evidence) with 2 gate slots; the full gate takes `fullSec`, the quick one `quickSec`. */
  function project(fullSec: number, quickSec: number) {
    const folder = tempDir('queue-evrun-flow-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'main']);
    const script = path.join(folder, 'step.cjs');
    // Writes its start and end time, so the test sees whether the two runs' commands overlapped.
    fs.writeFileSync(
      script,
      "const fs = require('fs'); const [out, sec] = process.argv.slice(2); const t0 = Date.now();\n" +
        "setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ start: t0, end: Date.now() })); }, Number(sec) * 1000);\n",
    );
    const step = (name: string, sec: number) => `node "${script}" "${path.join(folder, `${name}.json`)}" ${sec}`;
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gateQueue: { slots: 2 }, gates: { quick: [step('quick', quickSec)], full: [step('full', fullSec)], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    // Both kinds took 500 s last time, so both are heavy and each takes one of the 2 gate slots.
    const timeLog = path.join(folder, 'times.jsonl');
    fs.writeFileSync(timeLog, ['full', 'quick'].map((kind) => JSON.stringify({ event: 'gate', kind, duration_s: 500 })).join('\n') + '\n');
    const env = cleanEnv({ QUEUE_TIME_LOG: timeLog, QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gq') });
    const start = (...args: string[]) => {
      const t0 = Date.now();
      const child = spawn(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args, '--timeout-sec', '120'], { cwd: repo, env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      const killer = setTimeout(() => child.kill(), 110_000);
      return new Promise<{ code: number | null; out: string; ms: number; ended: number }>((resolve) =>
        child.on('close', (code) => {
          clearTimeout(killer);
          resolve({ code, out, ms: Date.now() - t0, ended: Date.now() });
        }),
      );
    };
    const span = (name: string) => JSON.parse(fs.readFileSync(path.join(folder, `${name}.json`), 'utf8')) as { start: number; end: number };
    const entries = () => GE.readStore(path.join(repo, 'data', GE.FILE_NAME)).entries;
    return { start, span, entries };
  }

  it('a short quick gate next to a running full gate ends in about its own time, not after the full run; both green, neither tampered', async () => {
    const p = project(30, 3);
    const full = p.start('--full');
    // The full run has its window open and its command running before the quick run starts.
    await new Promise((r) => setTimeout(r, 4_000));
    const quick = await p.start('--quick');
    const fullDone = await full;
    const all = `${fullDone.out}\n----\n${quick.out}`;
    expect(fullDone.code, all).toBe(0);
    expect(quick.code, all).toBe(0);
    // A1: the two runs' commands ran at the same time.
    const f = p.span('full');
    const q = p.span('quick');
    expect(q.start, all).toBeLessThan(f.end);
    expect(q.end, all).toBeLessThan(f.end);
    // A4: the quick run (3 s command + the runner's own start-up and bookkeeping) ended while the full run still ran,
    // well before what was left of it; before EVIDENCE-LOCK-1 it waited for the whole full run.
    console.log(`A4 measure: quick run ${quick.ms} ms, full run ${fullDone.ms} ms, quick ended ${fullDone.ended - quick.ended} ms before the full run`);
    expect(quick.ended, all).toBeLessThan(fullDone.ended);
    expect(quick.ms, all).toBeLessThan(20_000);
    expect(all).not.toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(all).not.toMatch(/TAMPERED|tampered/);
    const kinds = p.entries().map((e) => [e.kind, e.ok, e.tampered ?? false]);
    expect(kinds, all).toEqual([
      ['quick', true, false],
      ['full', true, false],
    ]);
  }, 120_000);
});
