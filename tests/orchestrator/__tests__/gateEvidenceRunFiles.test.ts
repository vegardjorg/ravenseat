// =============================================================
// gateEvidenceRunFiles.test.ts: EVIDENCE-LOCK-1, the gate evidence lock is held only to open a run's window and to
// record, so one long full run never stalls every other gate of the project.
//
// Measured 13.12: one merge's full run held the project's evidence lock for 1,605 s, and three receives (plans of
// 30-120 s) waited 20-30 min each. Locks: (A1/A4) two real gates.mjs runs of one project with 2 gate slots run their
// commands at the same time, and a short run next to a long one ends in about its own time; both green, neither
// tampered; (A2, RT-03) a store change made outside the lock (a direct write, a nested library write, a file put into
// the run folder) is still red tampered and dropped, while another run's locked write during the window is kept and not
// flagged; (A3) a run that died while recording leaves no lock and no window that blocks. Review r1 red team: a gate
// command (a child of the recording run) that hand-writes a run file and its sealed line, or appends through the library
// with an empty env, is red tampered and its entry never read. Review r2: an orphaned writer (its parent exited) is
// refused; with one tampered and one honest window open together only the tampered one is red (each window's own check
// decides, a note is a warning); friction: a window whose main thread is blocked 20 s, or whose OS query fails and then
// is slow, keeps an honest concurrent write green, and a record that cannot read the process list records nothing,
// is not tampered and leaves no lock or window; a handed-over window (the fast lane's cap) leaves only a marker.
// Review r3: the orphan test's writer is a known writer, so only the orphan check refuses it (M2); a grandchild
// `node -e <forged append> <dir>/orchestrator/gates.mjs` under a live keepalive is refused by the script check (H1);
// a writer that stopped waiting while the window could not read the list, or whose watch never beat, is unverified,
// never tampered (M1). The windows here are given the test's known writers (writersOf). The OS logic itself:
// lib/__tests__/evidenceWitness.test.ts.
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
import * as W from '../../../plugin/scripts/orchestrator/lib/evidenceWitness';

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

/** The test's known writers (review r3 H1: the OS check takes node's script and compares it with these resolved paths). */
const writersOf = (dir: string) => [path.join(dir, 'h', 'orchestrator', 'gates.mjs'), path.join(dir, 'cli', 'orchestrator', 'ravenseat.mjs'), path.join(dir, 'orchestrator', 'gates.mjs')];
const ESM_REQUIRE = "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);\n";

/**
 * Another process appends `e` with the library (it takes the lock itself) and prints true or false. It stands in for
 * the ravenseat CLI (receive, merge done): its script is <dir>/cli/orchestrator/ravenseat.mjs, one of the known writers
 * the holder's window is given (writersOf).
 */
function appendFromProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv(), { ackWaitMs = 120_000 } = {}) {
  const script = writersOf(dir)[1];
  if (!fs.existsSync(script)) {
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(
      script,
      ESM_REQUIRE +
        'const [lib, file, e, ack] = process.argv.slice(2); const GE = require(lib);\n' +
        'process.stdout.write(String(GE.append(file, JSON.parse(e), { waitMs: 30000, ackWaitMs: Number(ack) })));\n',
    );
  }
  return spawnSync(process.execPath, [script, LIB, file, JSON.stringify(e), String(ackWaitMs)], { encoding: 'utf8', env }).stdout;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WLIB = path.join(ORCH, 'lib', 'evidenceWitness.js');
/**
 * A file another process reads: written whole (tmp, then rename), so it never reads half of it. Windows refuses the
 * rename (EPERM/EBUSY) while another process has the target open, so it tries up to 5 times, 50-200 ms apart, as
 * fileBackend.writeText does (FORGE-RETRY-1: RT-03 went red under load on that refusal). Used inside the child scripts.
 */
const PUT =
  "const put = (f, t) => { fs.writeFileSync(f + '.part', t); for (let i = 1; ; i++) { try { fs.renameSync(f + '.part', f); return; } catch (err) {\n" +
  "  if (i >= 5 || (err.code !== 'EPERM' && err.code !== 'EBUSY')) throw err;\n" +
  '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(200, 50 * i)); } } };\n';
/** The same rename with retries, for the test's own writes into a control folder the run reads. */
function renameRetry(from: string, to: string) {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= 5 || (code !== 'EPERM' && code !== 'EBUSY')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(200, 50 * i));
    }
  }
}

/**
 * A recording run in a process of its own, as gates.mjs (review r2: the OS check reads the command line, so the script
 * is an orchestrator/gates.mjs): it opens its window, checks new sealed names while it waits (watchWindow, a worker
 * thread), runs a "gate command" (forge.cjs, a CHILD of the run) when the test hands one over, blocks its main thread
 * when told to (block.json: the clean copy's setup, a long synchronous step), and records the entry in go.json. Driven
 * through files in its control folder. `tableFrom`: a module whose processTable replaces the watch's OS query.
 */
function holder(dir: string, file: string, { tableFrom = '', writers = writersOf(dir) } = {}) {
  const ctl = fs.mkdtempSync(path.join(dir, 'ctl-'));
  const script = path.join(dir, 'h', 'orchestrator', 'gates.mjs');
  if (!fs.existsSync(script)) {
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(
      script,
      "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);\n" +
        "const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');\n" +
        PUT +
        'const [lib, file, ctl, tableFrom, writers] = process.argv.slice(2); const GE = require(lib);\n' +
        'const o = GE.openWindow(file, { env: {}, writers: JSON.parse(writers) });\n' +
        "if (!o.opened) { put(path.join(ctl, 'ready.json'), JSON.stringify({ opened: false })); process.exit(1); }\n" +
        // A library without the watch (before review r1) still runs the same flow, so the red run shows the gap itself.
        "if (typeof GE.watchWindow === 'function') GE.watchWindow(o.window, { everyMs: 200, tableFrom: tableFrom || null });\n" +
        "put(path.join(ctl, 'ready.json'), JSON.stringify({ opened: true, id: o.window.id, pid: process.pid }));\n" +
        'let forging = false; let blocked = false;\n' +
        'const t = setInterval(() => {\n' +
        "  if (!forging && fs.existsSync(path.join(ctl, 'forge.cjs'))) {\n" +
        "    forging = true; let out = '';\n" +
        "    const c = spawn(process.execPath, [path.join(ctl, 'forge.cjs')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });\n" +
        "    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));\n" +
        "    c.on('close', (code) => put(path.join(ctl, 'forged.json'), JSON.stringify({ code, out })));\n" +
        '  }\n' +
        "  if (!blocked && fs.existsSync(path.join(ctl, 'block.json'))) {\n" +
        "    blocked = true; const ms = JSON.parse(fs.readFileSync(path.join(ctl, 'block.json'), 'utf8')).ms;\n" +
        "    put(path.join(ctl, 'blocking.json'), '{}');\n" +
        // Blocked (no event loop) until the test says unblock or `ms` ran out, then says so: a condition, not a sleep.
        "    const end = Date.now() + ms; const cell = new Int32Array(new SharedArrayBuffer(4));\n" +
        "    while (!fs.existsSync(path.join(ctl, 'unblock')) && Date.now() < end) Atomics.wait(cell, 0, 0, 20);\n" +
        "    put(path.join(ctl, 'unblocked.json'), '{}');\n" +
        '  }\n' +
        "  if (fs.existsSync(path.join(ctl, 'go.json'))) {\n" +
        // The watch stays on: recordRun stops it under the lock, after this run's own check (review r2 F-H2).
        '    clearInterval(t);\n' +
        "    const r = GE.recordRun({ file, before: o.window, entry: JSON.parse(fs.readFileSync(path.join(ctl, 'go.json'), 'utf8')), env: {} });\n" +
        "    put(path.join(ctl, 'result.json'), JSON.stringify(r)); process.exit(0);\n" +
        '  }\n' +
        '}, 100);\n',
    );
  }
  const child = spawn(process.execPath, [script, LIB, file, ctl, tableFrom, JSON.stringify(writers)], { env: cleanEnv(), windowsHide: true, stdio: 'ignore' });
  const closed = new Promise((r) => child.on('close', r));
  const wait = async (f: string, ms = 60_000) => {
    const end = Date.now() + ms;
    while (!fs.existsSync(path.join(ctl, f))) {
      if (Date.now() > end) throw new Error(`the run wrote no ${f}`);
      await sleep(50);
    }
    return JSON.parse(fs.readFileSync(path.join(ctl, f), 'utf8'));
  };
  const put = (f: string, t: string) => {
    fs.writeFileSync(path.join(ctl, `${f}.part`), t);
    renameRetry(path.join(ctl, `${f}.part`), path.join(ctl, f));
  };
  return {
    pid: child.pid,
    ready: () => wait('ready.json') as Promise<{ opened: boolean; id: string; pid: number }>,
    /** Runs `code` as a gate command of this run (its child) and resolves when it has exited. */
    forge: (code: string) => {
      put('forge.cjs', code);
      return wait('forged.json') as Promise<{ code: number; out: string }>;
    },
    /**
     * Blocks the run's main thread (its watch runs on in its worker thread) until unblock() or `ms` at the most;
     * resolves when the block starts.
     */
    block: (ms: number) => {
      put('block.json', JSON.stringify({ ms }));
      return wait('blocking.json');
    },
    /** Ends the block; the run writes unblocked.json as its main thread runs again. */
    unblock: () => put('unblock', ''),
    /** Has the main thread come out of the block (unblocked.json)? */
    unblocked: () => fs.existsSync(path.join(ctl, 'unblocked.json')),
    record: async (e: unknown) => {
      put('go.json', JSON.stringify(e));
      const r = await wait('result.json');
      await closed;
      return r as { recorded: boolean; tampered: boolean; reason?: string; warning?: string; unverified?: boolean };
    },
  };
}

/** A gate command's script: the libraries, a forged green full entry for sha B, its text and hash. */
const forgeHead = (file: string) =>
  "const fs = require('fs'); const path = require('path'); const crypto = require('crypto');\n" +
  `const GE = require(${JSON.stringify(LIB)}); const W = require(${JSON.stringify(WLIB)}); const file = ${JSON.stringify(file)};\n` +
  "const e = GE.entry({ kind: 'full', sha: 'b'.repeat(40), clean: true, exit: 0, gates: ['npm test'], time: 'forged' });\n" +
  "const text = JSON.stringify(e); const hash = crypto.createHash('sha256').update(text).digest('hex');\n";

const fullCfg = { gates: { full: ['npm test'] } };

describe('EVIDENCE-LOCK-1 (A2, RT-03): a run window tells a locked write from tampering', () => {
  it('no lock is held while the window is open; another run\'s locked append is kept and not flagged; the store compacts after', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const run = holder(dir, file);
    expect((await run.ready()).opened).toBe(true);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    expect(GE.liveWindows(file)).toHaveLength(1);
    // Another run of the project records meanwhile (a receive, the done command's entry): under the lock, from a
    // process outside the run's tree; the run's OS check confirms it.
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    expect(times(file)).toEqual(['old', 'other']);
    const r = await run.record(runEntry('run'));
    expect(r).toEqual({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['old', 'other', 'run']);
    expect(GE.readStore(file).entries.at(-1)).not.toHaveProperty('tampered');
    // No window open any more: everything is in the compacted file, the run folder holds no entry.
    expect(GE.liveWindows(file)).toHaveLength(0);
    expect(fs.readdirSync(GE.runDir(file)).filter((n) => n !== 'windows')).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((x: { time: string }) => x.time)).toEqual(['old', 'other', 'run']);
  }, 90_000);

  // Review r1 H (red team): a gate command writes a run file AND its sealed line by hand, with its own pid, start time
  // and even a witness child; a second file claims a live process outside the run (the test runner) as its writer.
  it('RT: a gate command that hand-writes a run file and its sealed line is red tampered, and the entry is never read', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    const forged = await run.forge(
      forgeHead(file) +
        PUT +
        'const dir = GE.runDir(file); fs.mkdirSync(dir, { recursive: true });\n' +
        "const seal = (name, pid, start) => { let s = {}; try { s = JSON.parse(fs.readFileSync(path.join(dir, 'sealed.json'), 'utf8')); } catch {} s[name] = { hash, pid, start }; put(path.join(dir, 'sealed.json'), JSON.stringify(s)); };\n" +
        "const own = '000000000098-forged.json'; const wit = W.startWitness(own, hash);\n" +
        'put(path.join(dir, own), text); seal(own, process.pid, W.selfStartMs());\n' +
        `const claimed = '000000000099-forged.json'; put(path.join(dir, claimed), text); seal(claimed, ${process.pid}, ${W.selfStartMs()});\n` +
        "setTimeout(() => { if (wit) wit.stop(); process.stdout.write('forged'); }, 3000);\n",
    );
    expect(forged.out).toBe('forged');
    const r = await run.record(runEntry('run'));
    expect(r.tampered).toBe(true);
    expect(r.reason).toMatch(/writer the OS did not confirm/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['run']);
    expect(entries.at(-1)).toMatchObject({ ok: false, tampered: true });
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
    expect(GE.pushProof({ folder: dir, sha: B, cfg: fullCfg }).verdict).not.toBe('green');
    expect(fs.readdirSync(GE.runDir(file)).filter((n) => n.includes('forged'))).toEqual([]);
  }, 90_000);

  // Review r1 H (red team): a gate command strips QUEUE_EVIDENCE_LOCK and the run mark (env {}) and appends a green full
  // entry with the library, which takes the lock and seals it.
  it('RT: a gate command that appends through the library with an empty env is red tampered, and the entry is never read', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    const forged = await run.forge(forgeHead(file) + 'process.stdout.write(String(GE.append(file, e, { env: {} })));\n');
    expect(forged.out).toBe('true');
    const r = await run.record(runEntry('run'));
    expect(r.tampered).toBe(true);
    expect(r.reason).toMatch(/runs inside a gate run/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['run']);
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
    expect(GE.pushProof({ folder: dir, sha: B, cfg: fullCfg }).verdict).not.toBe('green');
  }, 90_000);

  // Review r2 F-M1 (owner 13.12): each window's own check decides; another window's note is only a warning. A gate
  // command of `bad` appends through the library with an empty env, so the OS ties the write to `bad`'s tree.
  it('one tampered window and one honest window open together: only the tampered one is red, the honest one keeps its green', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const bad = holder(dir, file);
    await bad.ready();
    const good = holder(dir, file);
    await good.ready();
    const forged = await bad.forge(forgeHead(file) + 'process.stdout.write(String(GE.append(file, e, { env: {} })));\n');
    expect(forged.out).toBe('true');
    // The honest run records first: it removes the forged file, but its own snapshot and writers are intact.
    const first = await good.record(runEntry('good'));
    expect(first).toMatchObject({ recorded: true, tampered: false });
    // The tampering run's own watch saw its gate command's write, though the file is gone now.
    const second = await bad.record(runEntry('bad'));
    expect(second.tampered).toBe(true);
    expect(second.reason).toMatch(/runs inside a gate run/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => [x.time, x.ok, x.tampered ?? false])).toEqual([
      ['old', true, false],
      ['good', true, false],
      ['bad', false, true],
    ]);
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
  }, 90_000);

  // A change no OS check can tie to a run (a direct write to the compacted file) is seen by each window's own watch, so
  // the tampering run is red even when the other run records first and puts the store back.
  it('a direct write by one run\'s gate command: each window that saw it is red by its own check, the store put back', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const bad = holder(dir, file);
    await bad.ready();
    const good = holder(dir, file);
    await good.ready();
    await bad.forge(forgeHead(file) + 'GE.writeStore(file, GE.add(GE.readStore(file), e));\n');
    await sleep(1_500); // a few watch ticks
    const first = await good.record(runEntry('good'));
    expect(first.tampered).toBe(true);
    const second = await bad.record(runEntry('bad'));
    expect(second.tampered).toBe(true);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['old', 'good', 'bad']);
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
  }, 90_000);

  // Review r2 H (red team, Windows path): a gate command starts an intermediate that starts the writer with env {} and
  // exits at once, so the writer's parent is dead and the walk up to the run ends there. On Linux the orphan lands under
  // pid 1. Review r3 M2: the writer IS a known writer (<dir>/orchestrator/gates.mjs, in the window's list), so only the
  // orphan check can refuse it.
  it('RT: an orphaned writer (its parent exited) that appends with an empty env is refused, and the run is red', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    const done = path.join(dir, 'orphan-done.txt');
    const writer = writersOf(dir)[2];
    fs.mkdirSync(path.dirname(writer), { recursive: true });
    fs.writeFileSync(writer, ESM_REQUIRE + forgeHead(file) + `fs.writeFileSync(${JSON.stringify(done)}, String(GE.append(file, e, { env: {}, ackWaitMs: 20000 })));\n`);
    const middle = path.join(dir, 'orphan-middle.cjs');
    fs.writeFileSync(
      middle,
      "const { spawn } = require('child_process');\n" +
        `spawn(process.execPath, [${JSON.stringify(writer)}], { detached: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot || '' }, windowsHide: true }).unref();\n` +
        'process.exit(0);\n',
    );
    const forged = await run.forge(
      "const fs = require('fs'); const { spawnSync } = require('child_process');\n" +
        `spawnSync(process.execPath, [${JSON.stringify(middle)}], { stdio: 'ignore', windowsHide: true });\n` +
        `const end = Date.now() + 60000; const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(done)}) || Date.now() > end) { clearInterval(t); process.stdout.write(fs.existsSync(${JSON.stringify(done)}) ? fs.readFileSync(${JSON.stringify(done)}, 'utf8') : 'none'); } }, 100);\n`,
    );
    expect(forged.out).toBe('true');
    const r = await run.record(runEntry('run'));
    expect(r.tampered).toBe(true);
    expect(r.reason).toMatch(/lost its parent/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['run']);
    expect(GE.pushProof({ folder: dir, sha: B, cfg: fullCfg }).verdict).not.toBe('green');
  }, 90_000);

  // Review r3 H1 (red team, the grandchild exploit): a gate command starts I; I starts a detached keepalive P and exits;
  // P (alive, so its child is no orphan) then starts W = node -e "<forged append>" <dir>/orchestrator/gates.mjs. The
  // walk from W ends at the dead I, and the r2 name rule saw gates.mjs on W's line. The script check (node's first
  // argument after its options, never after -e) is the only check that refuses it: the named file is a known writer.
  it('RT: a grandchild `node -e <forged append> <dir>/orchestrator/gates.mjs` under a live keepalive is refused, and the run is red', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    const named = writersOf(dir)[2];
    fs.mkdirSync(path.dirname(named), { recursive: true });
    fs.writeFileSync(named, '// the file the forged line names; never run\n');
    const done = path.join(dir, 'gc-done.txt');
    const code = path.join(dir, 'gc-code.txt');
    fs.writeFileSync(code, forgeHead(file) + `fs.writeFileSync(${JSON.stringify(done)}, String(GE.append(file, e, { env: {}, ackWaitMs: 20000 })));\n`);
    const keepalive = path.join(dir, 'gc-keepalive.cjs');
    fs.writeFileSync(
      keepalive,
      "const fs = require('fs'); const { spawn } = require('child_process');\n" +
        `setTimeout(() => { const w = spawn(process.execPath, ['-e', fs.readFileSync(${JSON.stringify(code)}, 'utf8'), ${JSON.stringify(named)}], { stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot || '' }, windowsHide: true }); w.on('close', () => process.exit(0)); }, 1500);\n`,
    );
    const middle = path.join(dir, 'gc-middle.cjs');
    fs.writeFileSync(
      middle,
      "const { spawn } = require('child_process');\n" +
        `spawn(process.execPath, [${JSON.stringify(keepalive)}], { detached: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot || '' }, windowsHide: true }).unref();\n` +
        'process.exit(0);\n',
    );
    const forged = await run.forge(
      "const fs = require('fs'); const { spawnSync } = require('child_process');\n" +
        `spawnSync(process.execPath, [${JSON.stringify(middle)}], { stdio: 'ignore', windowsHide: true });\n` +
        `const end = Date.now() + 60000; const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(done)}) || Date.now() > end) { clearInterval(t); process.stdout.write(fs.existsSync(${JSON.stringify(done)}) ? fs.readFileSync(${JSON.stringify(done)}, 'utf8') : 'none'); } }, 100);\n`,
    );
    expect(forged.out).toBe('true');
    const r = await run.record(runEntry('run'));
    expect(r.tampered).toBe(true);
    expect(r.reason).toMatch(/node option -e before the script/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['run']);
    expect(GE.pushProof({ folder: dir, sha: B, cfg: fullCfg }).verdict).not.toBe('green');
  }, 90_000);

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

  it('a file put into the run folder without the lock is never read, and the run is red tampered; a sealed one of another run stays', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    // Another run records under the lock while this window is open: a sealed run file.
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    // Somebody writes a green entry into the run folder by hand, with no sealed line.
    fs.writeFileSync(path.join(GE.runDir(file), '999999999999-forged.json'), JSON.stringify(runEntry('forged', B)));
    expect(times(file)).toEqual(['other']);
    const r = await run.record(runEntry('run'));
    expect(r.tampered).toBe(true);
    expect(times(file)).toEqual(['other', 'run']);
    expect(GE.readStore(file).entries.at(-1)).toMatchObject({ ok: false, tampered: true });
    expect(fs.existsSync(path.join(GE.runDir(file), '999999999999-forged.json'))).toBe(false);
  }, 90_000);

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
    const waitMs = 10_000;
    const o = GE.openWindow(file, { env: cleanEnv(), waitMs, pollMs: 50 });
    // The dead holder never releases, and its slot has no heartbeat (the age rule is hours), so the only way to open
    // inside the wait is the dead-pid takeover: a wait that ran out gives opened false with gaveUp. Judged by the
    // library's own wait and not by a wall-clock bound, which a loaded gate broke twice (5082 ms, then 9398 ms).
    expect(o.opened, JSON.stringify({ gaveUp: o.gaveUp, waitedMs: o.waitedMs })).toBe(true);
    expect(o.gaveUp).toBeUndefined();
    expect(GE.liveWindows(file, { except: o.window.id })).toEqual([]);
    expect(GE.recordRun({ file, before: o.window, entry: runEntry('after'), env: cleanEnv() })).toEqual({ recorded: true, tampered: false });
    // Compacted at once: the dead window does not hold the store open.
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((x: { time: string }) => x.time)).toEqual(['after']);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
  });
});

describe('EVIDENCE-LOCK-1 review r2 friction: an honest write is never refused because a window was busy or the OS slow', () => {
  // F-H2, M2: the clean copy's setup (spawnSync git worktree/tar) or the lock wait blocks the run's main thread.
  it('a window whose main thread is blocked still answers, and an honest concurrent write stays green', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    // Blocked until this test ends it (60 s at the most): a write that needed the main thread would wait out the whole
    // block, so the block, not a wall-clock bound that a loaded gate broke (15125 ms), tells the two apart.
    await run.block(60_000);
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    // The watch (a worker thread) acked it while the main thread was still blocked: no wait for the block to end.
    expect(run.unblocked(), 'the write returned only after the block ended').toBe(false);
    run.unblock();
    const r = await run.record(runEntry('run'));
    expect(r).toMatchObject({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['other', 'run']);
  }, 120_000);

  // F-H1: a process list that fails, then comes slowly, gives no verdict until it is read; never a false red.
  it('an honest pair with the OS query failing three times and then slow (3 s) stays green, the write kept', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const table = path.join(dir, 'slow-table.cjs');
    fs.writeFileSync(
      table,
      `const W = require(${JSON.stringify(WLIB)}); let n = 0;\n` +
        'exports.processTable = async () => { n += 1; if (n <= 3) return null; await new Promise((r) => setTimeout(r, 3000)); return W.processTable(); };\n',
    );
    const run = holder(dir, file, { tableFrom: table });
    await run.ready();
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    const r = await run.record(runEntry('run'));
    expect(r).toMatchObject({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['other', 'run']);
  }, 120_000);

  // Review r3 M1: the window's process list fails longer than the writer waits (ackWaitMs), so the writer stops and
  // exits before any check; the first good list then finds it gone. Never red: no evidence, run again.
  it('a writer that stopped waiting while the window could not read the process list is unverified, never tampered', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const flag = path.join(dir, 'table-ok.flag');
    const table = path.join(dir, 'failing-table.cjs');
    fs.writeFileSync(table, `const fs = require('fs'); const W = require(${JSON.stringify(WLIB)});\nexports.processTable = async () => (fs.existsSync(${JSON.stringify(flag)}) ? W.processTable() : null);\n`);
    const run = holder(dir, file, { tableFrom: table });
    await run.ready();
    expect(appendFromProcess(dir, file, runEntry('other', B), cleanEnv(), { ackWaitMs: 1_000 })).toBe('true');
    fs.writeFileSync(flag, '');
    await sleep(2_000); // the watch now reads a list and finds the writer gone
    const r = await run.record(runEntry('run'));
    expect(r).toMatchObject({ recorded: false, tampered: false, unverified: true });
    expect(r.reason).toMatch(/its writer is not running.*run the gate again/);
    expect(GE.readStore(file).entries.filter((x) => x.tampered)).toEqual([]);
  }, 90_000);

  // Review r3 follow-up M1: a session on one plugin version has a window open while the CLI of another install (the next
  // version, the repo copy) writes a merge done entry. That writer cannot be told: no evidence, run again, never red.
  it('a write by another install\'s ravenseat.mjs is unverified for the window, never tampered and never confirmed', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    // This window's install has only its own gates.mjs; <dir>/cli/orchestrator/ravenseat.mjs is another install's CLI.
    const run = holder(dir, file, { writers: [writersOf(dir)[0]] });
    await run.ready();
    expect(appendFromProcess(dir, file, runEntry('other', B))).toBe('true');
    const r = await run.record(runEntry('run'));
    expect(r).toMatchObject({ recorded: false, tampered: false, unverified: true });
    expect(r.reason).toMatch(/another install's Ravenseat script.*run the gate again/);
    expect(GE.readStore(file).entries.filter((x) => x.tampered)).toEqual([]);
  }, 90_000);

  // Review r3 M1, the other path: the window's watch never beat, so a writer stopped waiting for it at once.
  it('a writer that stopped waiting because the window\'s watch never beat is unverified at the record, never tampered', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const o = GE.openWindow(file, { env: cleanEnv() });
    expect(appendFromProcess(dir, file, runEntry('other', B), cleanEnv(), { ackWaitMs: 1_000 })).toBe('true');
    // No watch on this window, and it opened longer ago than a writer waits for a window that does not beat.
    o.window.openedAt = Date.now() - 20_000;
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() });
    expect(r).toMatchObject({ recorded: false, tampered: false, unverified: true });
    expect(GE.liveWindows(file)).toEqual([]);
  }, 60_000);

  // F-H1 at the record: a name nobody could check means no evidence and "run again", never tampered; nothing left behind.
  it('a record that cannot read the process list records no evidence, is not tampered, and leaves no lock and no window', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const o = GE.openWindow(file, { env: cleanEnv() });
    // No watch on this window; the other run's writer stops waiting after 1 s.
    expect(appendFromProcess(dir, file, runEntry('other', B), cleanEnv(), { ackWaitMs: 1_000 })).toBe('true');
    const r = GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv(), tableSync: () => null });
    expect(r).toMatchObject({ recorded: false, tampered: false, unverified: true });
    expect(r.reason).toMatch(/run the gate again/);
    expect(times(file)).toEqual([]);
    // HF2-GATE (B2b): the other run's file is never deleted for a list that could not be read: it is kept aside (with
    // its sealed line), out of the run folder, so it is still never read as evidence.
    const aside = path.join(path.dirname(file), 'gate-evidence.d', 'unverified');
    const kept = fs.readdirSync(aside).filter((n) => !n.endsWith('.seal.json'));
    expect(kept).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(aside, kept[0]), 'utf8')).time).toBe('other');
    expect(fs.existsSync(path.join(aside, `${kept[0]}.seal.json`))).toBe(true);
    expect(r.reason).toMatch(/kept aside/);
    // A later record by another window compacts the store and keeps the folder aside.
    const o2 = GE.openWindow(file, { env: cleanEnv() });
    expect(GE.recordRun({ file, before: o2.window, entry: runEntry('later'), env: cleanEnv() })).toMatchObject({ recorded: true, tampered: false });
    expect(times(file)).toEqual(['later']);
    expect(fs.readdirSync(aside).filter((n) => !n.endsWith('.seal.json'))).toHaveLength(1);
    expect(GE.liveWindows(file)).toEqual([]);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
  }, 60_000);

  // F-H3: the fast lane's capped run closes its window with a hand-over marker before it reruns itself.
  it('a handed-over window leaves a marker with its owner, is not live, and the marker goes with its process', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const o = GE.openWindow(file, { env: cleanEnv() });
    GE.closeWindow(o.window, { handOver: true });
    expect(GE.liveWindows(file)).toEqual([]);
    const marker = JSON.parse(fs.readFileSync(path.join(GE.windowsDir(file), `${o.window.id}.closed`), 'utf8'));
    expect(marker.pid).toBe(process.pid);
    // A marker of a process that is gone is pruned.
    const gone = deadPid();
    fs.writeFileSync(path.join(GE.windowsDir(file), 'gw-gone.closed'), JSON.stringify({ ...marker, pid: gone }));
    GE.pruneWindows(file);
    expect(fs.existsSync(path.join(GE.windowsDir(file), 'gw-gone.closed'))).toBe(false);
    expect(fs.existsSync(path.join(GE.windowsDir(file), `${o.window.id}.closed`))).toBe(true);
  });
});

describe('EVIDENCE-LOCK-1 (A1, A4): two gate runs of one project run their commands at the same time', () => {
  /**
   * A main checkout (it records evidence) with 2 gate slots. The quick gate takes `quickSec`; the full gate runs until the
   * test calls release() (`fullCapSec` at the most), so how long it runs is set by the order of events, not by a guess
   * of how slow a loaded machine is (FLAKE-LOAD-2).
   */
  function project(fullCapSec: number, quickSec: number) {
    const folder = tempDir('queue-evrun-flow-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'main']);
    const script = path.join(folder, 'step.cjs');
    // Writes <out>.started when it starts and its start and end time at the end, so the test sees whether the two runs'
    // commands overlapped. With a release file it ends when that file shows up (`sec` at the most).
    const release = path.join(folder, 'release');
    fs.writeFileSync(
      script,
      "const fs = require('fs'); const [out, sec, release] = process.argv.slice(2); const t0 = Date.now();\n" +
        "fs.writeFileSync(out + '.started', String(t0));\n" +
        "const done = () => fs.writeFileSync(out, JSON.stringify({ start: t0, end: Date.now() }));\n" +
        'if (!release) setTimeout(done, Number(sec) * 1000);\n' +
        'else { const t = setInterval(() => { if (fs.existsSync(release) || Date.now() > t0 + Number(sec) * 1000) { clearInterval(t); done(); } }, 50); }\n',
    );
    const step = (name: string, sec: number, until = '') =>
      `node "${script}" "${path.join(folder, `${name}.json`)}" ${sec}${until ? ` "${until}"` : ''}`;
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gateQueue: { slots: 2 }, gates: { quick: [step('quick', quickSec)], full: [step('full', fullCapSec, release)], flakyRerun: false } }),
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
    /** Resolves once the named step's command has started (its .started file). */
    const started = async (name: string) => {
      const f = path.join(folder, `${name}.json.started`);
      const end = Date.now() + 90_000;
      while (!fs.existsSync(f)) {
        if (Date.now() > end) throw new Error(`the ${name} command never started`);
        await sleep(50);
      }
    };
    const entries = () => GE.readStore(path.join(repo, 'data', GE.FILE_NAME)).entries;
    return { start, span, started, release: () => fs.writeFileSync(release, ''), entries };
  }

  it('a short quick gate next to a running full gate ends in its own time, not after the full run; both green, neither tampered', async () => {
    const p = project(90, 3);
    const full = p.start('--full');
    // The full run has its window open and its command running before the quick run starts.
    await p.started('full');
    const quick = await p.start('--quick');
    // Only now may the full command end: a quick run that waited for the full run would wait out the 90 s cap first.
    p.release();
    const fullDone = await full;
    const all = `${fullDone.out}\n----\n${quick.out}`;
    expect(fullDone.code, all).toBe(0);
    expect(quick.code, all).toBe(0);
    // A1: the two runs' commands ran at the same time.
    const f = p.span('full');
    const q = p.span('quick');
    expect(q.start, all).toBeLessThan(f.end);
    // CI-0edd9e7: <= on the end times: the full command ends only after release(), which runs after the quick run ended,
    // so the order is causal; on a fast machine both can fall in the same millisecond.
    expect(q.end, all).toBeLessThanOrEqual(f.end);
    // A4: the quick run (3 s command + the runner's own start-up and bookkeeping) ended, all of it, while the full run's
    // command still ran; before EVIDENCE-LOCK-1 it waited for the whole full run. Judged by order, not by a wall-clock
    // bound (a loaded gate broke the 20 s one), so it holds however slow the machine is.
    console.log(`A4 measure: quick run ${quick.ms} ms, full run ${fullDone.ms} ms, quick ended ${fullDone.ended - quick.ended} ms before the full run`);
    expect(quick.ended, all).toBeLessThanOrEqual(f.end);
    expect(quick.ended, all).toBeLessThan(fullDone.ended);
    expect(all).not.toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(all).not.toMatch(/TAMPERED|tampered/);
    const kinds = p.entries().map((e) => [e.kind, e.ok, e.tampered ?? false]);
    expect(kinds, all).toEqual([
      ['quick', true, false],
      ['full', true, false],
    ]);
  }, 120_000);
});
