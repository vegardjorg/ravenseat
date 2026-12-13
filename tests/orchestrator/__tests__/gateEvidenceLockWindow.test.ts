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

/** The script that appends `e` to `file` with the library (it takes the lock itself) and prints the result. */
function appendScript(dir: string, file: string, e: unknown, { waitParent = false, out = '' } = {}) {
  const script = path.join(dir, `append-${Date.now()}-${Math.random().toString(36).slice(2)}.cjs`);
  fs.writeFileSync(
    script,
    [
      "const fs = require('fs');",
      `const GE = require(${JSON.stringify(LIB)});`,
      // A detached writer first waits for its launcher to exit, so it is outside the test process's tree.
      waitParent ? "const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);" : '',
      waitParent ? 'for (let i = 0; i < 250; i++) { try { process.kill(process.ppid, 0); wait(20); } catch { break; } }' : '',
      `const ok = String(GE.append(${JSON.stringify(file)}, ${JSON.stringify(e)}, { waitMs: 30000 }));`,
      out ? `fs.writeFileSync(${JSON.stringify(out)}, ok);` : 'process.stdout.write(ok);',
      '',
    ].join('\n'),
  );
  return script;
}

/** A child of this test process (one of this run's gate commands) appends `e` with the library. */
function appendFromAnotherProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv()) {
  const r = spawnSync(process.execPath, [appendScript(dir, file, e)], { encoding: 'utf8', env });
  return r.stdout;
}

/**
 * Another run of the project (not in this test process's tree) appends `e` with the library: a launcher starts the
 * writer detached and exits, and the writer waits for that before it writes.
 */
async function appendFromOtherRun(dir: string, file: string, e: unknown) {
  const out = path.join(dir, `appended-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  const writer = appendScript(dir, file, e, { waitParent: true, out });
  const launcher = path.join(dir, `launch-${Date.now()}.cjs`);
  fs.writeFileSync(
    launcher,
    `require('child_process').spawn(process.execPath, [${JSON.stringify(writer)}], { detached: true, stdio: 'ignore', windowsHide: true }).unref();\n`,
  );
  spawnSync(process.execPath, [launcher], { env: cleanEnv() });
  for (const until = Date.now() + 60_000; !fs.existsSync(out) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
  return fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : 'no answer';
}

const doneX = () => GE.doneEntry({ sha: A, command: 'node --version', ok: true, exit: 0, clean: true, step: 'merge', task: 'X' } as never);

describe('EVIDENCE-LOCK-1 (A2): the write journal tells a locked write from tampering', () => {
  it('a locked append by another run during the run is not tampering: both entries stay', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    // The run opens its window and reads the store before its commands; it holds no lock while they run.
    const before = GE.beforeRun(file);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    // Another run of the project records meanwhile (the done command's entry, another receive): under the lock.
    expect(await appendFromOtherRun(dir, file, doneX())).toBe('true');
    expect(GE.readJournal(file).at(-1)).toMatchObject({ by: 'append', chain: expect.any(Array) });
    const r = GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: false });
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time ?? x.kind)).toEqual(['old', expect.any(String), 'run']);
    expect(entries[1]).toMatchObject({ kind: 'done', task: 'X' });
    expect(entries[2]).toMatchObject({ ok: true });
    expect(entries[2]).not.toHaveProperty('tampered');
    // The lock is back after the record, and the window is closed.
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    expect(fs.existsSync(path.join(GE.windowsDir(file), `${process.pid}.json`))).toBe(false);
  }, 90_000);

  it('M1: a gate command of this run that drops the lock token and the run mark and appends a forged green entry with the library: red tampered, the entry dropped', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.beforeRun(file);
    // cleanEnv: neither QUEUE_EVIDENCE_LOCK nor RAVENSEAT_GATE_PARENT, so the child takes the free lock and journals.
    const forged = GE.entry({ kind: 'full', sha: 'b'.repeat(40), clean: true, exit: 0, gates: ['npm test'], time: 'forged' } as never);
    expect(appendFromAnotherProcess(dir, file, forged)).toBe('true');
    const line = GE.readJournal(file).at(-1);
    expect(line.chain, JSON.stringify(line)).toContain(process.pid);
    const r = GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toEqual({ recorded: true, tampered: true });
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['old', 'run']);
    expect(entries.at(-1)).toMatchObject({ ok: false, tampered: true, tamper_reason: expect.stringMatching(/a process this run started wrote to it/) });
  }, 60_000);

  it('L1: a write outside the lock after another run appended keeps that run\'s entry and drops only the change', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.beforeRun(file);
    expect(await appendFromOtherRun(dir, file, runEntry('other'))).toBe('true');
    GE.writeStore(file, { version: 1, entries: [...GE.readStore(file).entries, runEntry('forged')] });
    expect(GE.recordRun({ file, before, entry: runEntry('run'), env: cleanEnv() }).tampered).toBe(true);
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['old', 'other', 'run']);
  }, 90_000);

  it('journalWalk replays appends only: an entry dropped or edited never replays, and a line without a chain never counts', () => {
    const a = runEntry('a');
    const b = runEntry('b');
    const c = runEntry('c');
    const text = (...e: unknown[]) => `${JSON.stringify({ version: 1, entries: e }, null, 2)}\n`;
    const before = text(a, b);
    const step = (from: string, to: string, e: unknown, extra: object = {}) => ({ prev: GE.textHash(from), next: GE.textHash(to), entry: GE.entryHash(e), pid: 1, chain: [2], ...extra });
    // An honest append by another process replays.
    expect(GE.journalWalk(before, text(a, b, c), [step(before, text(a, b, c), c)], { selfPid: 99 })).toMatchObject({ ok: true });
    // A line that claims the drop of b with the new entry c: appending c to [a, b] never gives [a, c].
    expect(GE.journalWalk(before, text(a, c), [step(before, text(a, c), c)], { selfPid: 99 })).toEqual({ ok: false, text: before });
    // A line without a chain, or one from this run's own tree, never counts.
    expect(GE.journalWalk(before, text(a, b, c), [step(before, text(a, b, c), c, { chain: null })], { selfPid: 99 }).ok).toBe(false);
    expect(GE.journalWalk(before, text(a, b, c), [step(before, text(a, b, c), c, { chain: [5, 99] })], { selfPid: 99 })).toMatchObject({ ok: false, forged: { pid: 1 } });
    expect(GE.chainOf(10, new Map([[10, 20], [20, 30], [30, 0]]))).toEqual([20, 30]);
  });

  it('a write outside the lock (a second session) is red tampered, and the store goes back', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const before = GE.beforeRun(file);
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

  it('journalWalk replays from a missing store; locked appends of another process count, and writeLocked is not exported', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const before = GE.readStoreText(file);
    expect(before).toBeNull();
    GE.append(file, runEntry('one'), { env: cleanEnv() });
    GE.append(file, runEntry('two'), { env: cleanEnv() });
    // No window was open, so the lines carry no chain: they never count for a run.
    expect(GE.journalWalk(before, GE.readStoreText(file), GE.readJournal(file)).ok).toBe(false);
    const asOther = GE.readJournal(file).map((j) => ({ ...j, chain: [1] }));
    expect(GE.journalWalk(before, GE.readStoreText(file), asOther, { selfPid: 99 }).ok).toBe(true);
    expect(GE.readJournal(file).map((j) => j.by)).toEqual(['append', 'append']);
    expect((GE as Record<string, unknown>).writeLocked).toBeUndefined();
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

  it('M1: a gate command that drops QUEUE_EVIDENCE_LOCK and RAVENSEAT_GATE_PARENT and appends a forged green full entry ends the run red tampered', () => {
    const folder = tempDir('queue-evlock-forge-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    const forge = path.join(folder, 'forge.cjs');
    fs.writeFileSync(
      forge,
      [
        'delete process.env.QUEUE_EVIDENCE_LOCK;',
        'delete process.env.RAVENSEAT_GATE_PARENT;',
        `const GE = require(${JSON.stringify(LIB)});`,
        "const sha = require('child_process').execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
        "const e = GE.entry({ kind: 'full', sha, setupHash: 'forged', clean: true, exit: 0, gates: ['forged'], time: 'forged' });",
        `if (!GE.append(${JSON.stringify(path.join(repo, 'data', 'gate-evidence.json'))}, e, { waitMs: 30000 })) process.exit(5);`,
        '',
      ].join('\n'),
    );
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gates: { quick: ['node -e "0"'], full: [`node "${forge}"`], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    const r = spawnSync(process.execPath, [path.join(ORCH, 'gates.mjs'), '--full', '--timeout-sec', '60'], {
      cwd: repo,
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') }),
      windowsHide: true,
      timeout: 90_000,
    });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out).toMatch(/RED: the gate evidence store changed while the gate commands ran/);
    expect(r.status, out).not.toBe(0);
    const entries = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    expect(entries.filter((e) => e.time === 'forged'), out).toEqual([]);
    expect(entries.at(-1), out).toMatchObject({ kind: 'full', ok: false, tampered: true });
  }, 120_000);
});
