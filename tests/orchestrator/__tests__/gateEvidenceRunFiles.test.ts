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
// with an empty env, is red tampered and its entry never read; a tamper seen by the run that records first is flagged on
// the tampering run too (tamper note). The OS logic itself: lib/__tests__/evidenceWitness.test.ts.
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

/** Another process appends `e` with the library (it takes the lock itself) and prints true or false. */
function appendFromProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv()) {
  const script = path.join(dir, `append-${Date.now()}-${Math.random().toString(36).slice(2)}.cjs`);
  fs.writeFileSync(script, `const GE = require(${JSON.stringify(LIB)});\nprocess.stdout.write(String(GE.append(${JSON.stringify(file)}, ${JSON.stringify(e)}, { waitMs: 30000 })));\n`);
  return spawnSync(process.execPath, [script], { encoding: 'utf8', env }).stdout;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WLIB = path.join(ORCH, 'lib', 'evidenceWitness.js');
/** A file another process reads: written whole (tmp, then rename), so it never reads half of it. */
const PUT = "const put = (f, t) => { fs.writeFileSync(f + '.part', t); fs.renameSync(f + '.part', f); };\n";

/**
 * A recording run in a process of its own, as gates.mjs: it opens its window, checks new sealed names while it waits
 * (watchWindow), runs a "gate command" (forge.cjs, a CHILD of the run) when the test hands one over, and records the
 * entry in go.json. Driven through files in its control folder.
 */
function holder(dir: string, file: string) {
  const ctl = fs.mkdtempSync(path.join(dir, 'ctl-'));
  const script = path.join(dir, 'holder.cjs');
  if (!fs.existsSync(script)) {
    fs.writeFileSync(
      script,
      "const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');\n" +
        PUT +
        'const [lib, file, ctl] = process.argv.slice(2); const GE = require(lib);\n' +
        'const o = GE.openWindow(file, { env: {} });\n' +
        "if (!o.opened) { put(path.join(ctl, 'ready.json'), JSON.stringify({ opened: false })); process.exit(1); }\n" +
        // A library without the watch (before review r1) still runs the same flow, so the red run shows the gap itself.
        "const watch = typeof GE.watchWindow === 'function' ? GE.watchWindow(o.window, { everyMs: 200 }) : { stop() {} };\n" +
        "put(path.join(ctl, 'ready.json'), JSON.stringify({ opened: true, id: o.window.id, pid: process.pid }));\n" +
        'let forging = false;\n' +
        'const t = setInterval(() => {\n' +
        "  if (!forging && fs.existsSync(path.join(ctl, 'forge.cjs'))) {\n" +
        "    forging = true; let out = '';\n" +
        "    const c = spawn(process.execPath, [path.join(ctl, 'forge.cjs')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });\n" +
        "    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));\n" +
        "    c.on('close', (code) => put(path.join(ctl, 'forged.json'), JSON.stringify({ code, out })));\n" +
        '  }\n' +
        "  if (fs.existsSync(path.join(ctl, 'go.json'))) {\n" +
        '    clearInterval(t); watch.stop();\n' +
        "    const r = GE.recordRun({ file, before: o.window, entry: JSON.parse(fs.readFileSync(path.join(ctl, 'go.json'), 'utf8')), env: {} });\n" +
        "    put(path.join(ctl, 'result.json'), JSON.stringify(r)); process.exit(0);\n" +
        '  }\n' +
        '}, 100);\n',
    );
  }
  const child = spawn(process.execPath, [script, LIB, file, ctl], { env: cleanEnv(), windowsHide: true, stdio: 'ignore' });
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
    fs.renameSync(path.join(ctl, `${f}.part`), path.join(ctl, f));
  };
  return {
    pid: child.pid,
    ready: () => wait('ready.json') as Promise<{ opened: boolean; id: string; pid: number }>,
    /** Runs `code` as a gate command of this run (its child) and resolves when it has exited. */
    forge: (code: string) => {
      put('forge.cjs', code);
      return wait('forged.json') as Promise<{ code: number; out: string }>;
    },
    record: async (e: unknown) => {
      put('go.json', JSON.stringify(e));
      const r = await wait('result.json');
      await closed;
      return r as { recorded: boolean; tampered: boolean; reason?: string };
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

  // Review r1 M: with two windows open, the run that records first must not be the only one flagged.
  it('a tamper by one run is flagged on both: the other run records first and leaves a note, the tampering run is red too', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const bad = holder(dir, file);
    await bad.ready();
    const good = holder(dir, file);
    await good.ready();
    // A gate command of `bad` writes the compacted file directly.
    await bad.forge(forgeHead(file) + 'GE.writeStore(file, GE.add(GE.readStore(file), e));\n');
    const first = await good.record(runEntry('good'));
    expect(first.tampered).toBe(true);
    const second = await bad.record(runEntry('bad'));
    expect(second.tampered).toBe(true);
    expect(second.reason).toMatch(/another run found the evidence store changed/);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['old', 'good', 'bad']);
    expect(entries.slice(1).every((x) => x.tampered === true && x.ok === false)).toBe(true);
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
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
