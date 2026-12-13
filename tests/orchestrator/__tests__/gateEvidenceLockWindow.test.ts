// =============================================================
// gateEvidenceLockWindow.test.ts: EVIDENCE-LOCK-1, the gate evidence lock is held only while a run records its evidence.
//
// Measured 13.12: one merge's full run held the project's evidence lock for 1,605 s, and three receives (plans of 30-120 s)
// waited 20-30 min each for it. Locks: (A1/A4) two gates.mjs runs of one project run their commands at the same time,
// and a short run next to a long one ends in about its own time, both green and neither tampered; (A2) the write journal:
// a locked write by another process during a run's window is not tampering, a write outside the lock (a second session, a
// gate command's own append) still is, also when a locked write follows it; (A3) a holder that died while recording is
// taken over; a live holder that never lets go ends the wait with no evidence, never a stuck run.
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
const LIB = path.join(ORCH, 'lib', 'gateEvidence.js');

function tempDir(prefix = 'queue-evlock-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
}

const runEntry = (time: string) => GE.entry({ kind: 'quick', sha: A, clean: true, exit: 0, gates: ['npm test'], time } as never);

/** A pid that is certainly not running: a child that has exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', env: cleanEnv() });
  return Number(r.stdout);
}

/** Runs a small script in another process that appends `e` to `file` with the library (it takes the lock itself). */
function appendFromAnotherProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv()) {
  const script = path.join(dir, `append-${Date.now()}-${Math.random().toString(36).slice(2)}.cjs`);
  fs.writeFileSync(
    script,
    [`const GE = require(${JSON.stringify(LIB)});`, `process.stdout.write(String(GE.append(${JSON.stringify(file)}, ${JSON.stringify(e)}, { waitMs: 30000 })));`, ''].join('\n'),
  );
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  return r.stdout;
}

describe('EVIDENCE-LOCK-1 (A2): the write journal tells a locked write from tampering', () => {
  it('a locked append by another process during the run is not tampering: both entries stay', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    // The run reads the store before its commands; it holds no lock while they run.
    const before = GE.readStoreText(file);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    // Another run of the project records meanwhile (the done command's entry, another receive): under the lock.
    expect(appendFromAnotherProcess(dir, file, GE.doneEntry({ sha: A, command: 'node --version', ok: true, exit: 0, clean: true, step: 'merge', task: 'X' } as never))).toBe('true');
    const r = GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: false });
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time ?? x.kind)).toEqual(['old', expect.any(String), 'run']);
    expect(entries[1]).toMatchObject({ kind: 'done', task: 'X' });
    expect(entries[2]).toMatchObject({ ok: true });
    expect(entries[2]).not.toHaveProperty('tampered');
    // The lock is back after the record.
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
  });

  it('a write outside the lock (a second session) is red tampered, and the store goes back', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.readStoreText(file);
    // A second session writes the store directly, without the lock: no journal line.
    GE.writeStore(file, { version: 1, entries: [...GE.readStore(file).entries, { ...runEntry('forged'), sha: 'b'.repeat(40) }] });
    const r = GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: true });
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['old', 'run']);
    expect(entries.at(-1)).toMatchObject({ ok: false, tampered: true, tamper_reason: 'the evidence store changed during the run' });
  });

  it('a write outside the lock stays tampering when a locked write follows it', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.readStoreText(file);
    GE.writeStore(file, { version: 1, entries: [...GE.readStore(file).entries, runEntry('forged')] });
    expect(appendFromAnotherProcess(dir, file, runEntry('locked'))).toBe('true');
    expect(GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() }).tampered).toBe(true);
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['old', 'run']);
  });

  it("a gate command's own append (its parent's lock token in the environment) writes no journal line: tampering", () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.readStoreText(file);
    const asGateCommand = cleanEnv({ QUEUE_EVIDENCE_LOCK: GE.lockToken(file) });
    expect(appendFromAnotherProcess(dir, file, runEntry('forged'), asGateCommand)).toBe('true');
    expect(GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() }).tampered).toBe(true);
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['old', 'run']);
  });

  it('lockedPath follows the journal from before to now, and a store made by a locked first append counts', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const before = GE.readStoreText(file);
    expect(before).toBeNull();
    GE.append(file, runEntry('one'), { env: cleanEnv() });
    GE.append(file, runEntry('two'), { env: cleanEnv() });
    expect(GE.lockedPath(file, before, GE.readStoreText(file))).toBe(true);
    expect(GE.lockedPath(file, '{"other":1}', GE.readStoreText(file))).toBe(false);
    expect(GE.readJournal(file).map((j) => j.by)).toEqual(['append', 'append']);
  });
});

describe('EVIDENCE-LOCK-1 (A3): a holder that died while recording never blocks', () => {
  it('a dead holder of the lock is taken over and the run records', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const before = GE.readStoreText(file);
    const slotDir = path.join(GE.lockRoot(file), 'slot-0');
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, 'holder.json'), JSON.stringify({ pid: deadPid(), started: new Date().toISOString(), kind: 'record' }));
    const t0 = Date.now();
    expect(GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv(), waitMs: 20_000, onWait: () => {} })).toEqual({ recorded: true, tampered: false });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(fs.existsSync(slotDir)).toBe(false);
  });

  it('a live holder that never lets go ends the wait with no evidence, never a stuck run', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const before = GE.readStoreText(file);
    const held = GQ.tryAcquire({ root: GE.lockRoot(file), slots: 1, who: { kind: 'full', track: 'OTHER' }, pid: process.ppid });
    expect(held.ok).toBe(true);
    const seen: unknown[] = [];
    const r = GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv(), waitMs: 300, pollMs: 50, onWait: (h: unknown) => seen.push(h) });
    expect(r).toEqual({ recorded: false, tampered: false, lockWait: true });
    expect(seen).toHaveLength(1);
    expect(GE.readStoreText(file)).toBeNull();
    GQ.release((held as { slot: unknown }).slot as never);
  });
});

// A1/A4 with the real gates.mjs: two --full runs of one main checkout (both record evidence), the first long, the second
// short, started while the first runs. Before EVIDENCE-LOCK-1 the second waited for the first's whole run.
describe('EVIDENCE-LOCK-1 (A1/A4): two gate runs of one project run their commands at the same time', () => {
  it('a short run next to a long run ends in about its own time; both green, neither tampered', async () => {
    const folder = tempDir('queue-evlock-flow-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    // The first run to start claims the long sleep (6 s); every later one sleeps 1 s.
    const gate = path.join(folder, 'gate.cjs');
    const claim = path.join(folder, 'long.claim');
    const started = path.join(folder, 'started.txt');
    fs.writeFileSync(
      gate,
      [
        "const fs = require('fs');",
        'let long = false;',
        `try { fs.closeSync(fs.openSync(${JSON.stringify(claim)}, 'wx')); long = true; } catch { long = false; }`,
        `fs.appendFileSync(${JSON.stringify(started)}, (long ? 'long' : 'short') + '\\n');`,
        'setTimeout(() => process.exit(0), long ? 6000 : 1000);',
        '',
      ].join('\n'),
    );
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gates: { quick: ['node -e "0"'], full: [`node "${gate}"`], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    const env = cleanEnv({ QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const start = () => {
      const child = spawn(process.execPath, [path.join(ORCH, 'gates.mjs'), '--full', '--timeout-sec', '60'], { cwd: repo, env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      const killer = setTimeout(() => child.kill(), 90_000);
      const t0 = Date.now();
      const done = new Promise<{ code: number | null; out: string; endedAt: number; ms: number }>((resolve) =>
        child.on('close', (code) => {
          clearTimeout(killer);
          resolve({ code, out, endedAt: Date.now(), ms: Date.now() - t0 });
        }),
      );
      return done;
    };
    const long = start();
    // The second run starts once the first one's command runs (it holds the long claim).
    for (const until = Date.now() + 60_000; !fs.existsSync(started) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
    const short = start();
    const [l, s] = await Promise.all([long, short]);
    const both = `${l.out}\n----\n${s.out}`;
    expect(l.code, both).toBe(0);
    expect(s.code, both).toBe(0);
    expect(fs.readFileSync(started, 'utf8').split('\n').filter(Boolean)).toEqual(['long', 'short']);
    // A1/A4: the short run did not wait for the long run's whole run.
    expect(s.endedAt, both).toBeLessThan(l.endedAt);
    expect(both).not.toMatch(/TAMPERED|tampered|EVIDENCE: another gate run of this project/);
    const entries = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    expect(entries.filter((e) => e.kind === 'full')).toHaveLength(2);
    for (const e of entries) expect(e, both).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(repo, 'data', 'gate-evidence.json.lock', 'slot-0'))).toBe(false);
  }, 120_000);
});
