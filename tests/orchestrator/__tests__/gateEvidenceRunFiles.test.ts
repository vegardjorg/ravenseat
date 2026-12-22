// =============================================================
// gateEvidenceRunFiles.test.ts: EVIDENCE-LOCK-1, the gate evidence lock is held only to open a run's window and to
// record, so one long full run never stalls every other gate of the project.
//
// Measured 13.12: one merge's full run held the project's evidence lock for 1,605 s, and three receives (plans of
// 30-120 s) waited 20-30 min each. Locks: (A1/A4) two real gates.mjs runs of one project with 2 gate slots run their
// commands at the same time, and a short run next to a long one ends in about its own time; both green, neither
// tampered; (A2, RT-03) a store change made outside the lock (a direct write, a nested library write, a file put into
// the run folder) is still red tampered and dropped, while another run's locked write during the window is kept and not
// flagged; every window open at a direct write is red, whichever records first (the mark); (A3) a run that died while
// recording leaves no lock and no window that blocks. EVIDENCE-SIMPLIFY-2: who sealed a run file is not checked; one
// red-team note test shows that accepted risk and its limit (via "sealed").
// Temporary folders only: never the real store or the real queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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

/** Another process (receive, merge done) appends `e` with the library, which takes the lock, and prints true or false. */
function appendFromProcess(dir: string, file: string, e: unknown, env: NodeJS.ProcessEnv = cleanEnv()) {
  const script = path.join(dir, 'append.cjs');
  if (!fs.existsSync(script))
    fs.writeFileSync(
      script,
      'const [lib, file, e] = process.argv.slice(2); const GE = require(lib);\n' +
        'process.stdout.write(String(GE.append(file, JSON.parse(e), { waitMs: 30000 })));\n',
    );
  return spawnSync(process.execPath, [script, LIB, file, JSON.stringify(e)], { encoding: 'utf8', env }).stdout;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
 * A recording run in a process of its own, as gates.mjs: it opens its window, runs a "gate command" (forge.cjs, a CHILD
 * of the run) when the test hands one over, and records the entry in go.json. Driven through files in its control folder.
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
        '    clearInterval(t);\n' +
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
    record: async (e: unknown) => {
      put('go.json', JSON.stringify(e));
      const r = await wait('result.json');
      await closed;
      return r as { recorded: boolean; tampered: boolean; reason?: string };
    },
  };
}

/** A gate command's script: the library and a forged green full entry for sha B. */
const forgeHead = (file: string) =>
  `const GE = require(${JSON.stringify(LIB)}); const file = ${JSON.stringify(file)};\n` +
  "const e = GE.entry({ kind: 'full', sha: 'b'.repeat(40), clean: true, exit: 0, gates: ['npm test'], time: 'forged' });\n";

describe('EVIDENCE-LOCK-1 (A2, RT-03): a run window tells a locked write from tampering', () => {
  it('no lock is held while the window is open; another run\'s locked append is kept and not flagged; the store compacts after', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const run = holder(dir, file);
    expect((await run.ready()).opened).toBe(true);
    expect(fs.existsSync(path.join(GE.lockRoot(file), 'slot-0'))).toBe(false);
    expect(GE.liveWindows(file)).toHaveLength(1);
    // Another run of the project records meanwhile (a receive, the done command's entry), under the lock.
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

  // Red-team note, ACCEPTED RISK (owner 18.12, EVIDENCE-SIMPLIFY-2; it replaces the five writer-check tests): nothing
  // checks WHO sealed a run file. A gate command written to forge evidence can append through the library with an empty
  // env, or write the file and its sealed line by hand, also from an orphan, a grandchild or another install, and the
  // entry is accepted. This test shows what is left: the entry carries via "sealed" (here and after compaction), so a
  // merge of one task never reuses it (lib/__tests__/gateEvidence.test.ts S-b).
  it('RT note: an entry a gate command seals through the library is accepted, but marked via "sealed" for good', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const run = holder(dir, file);
    await run.ready();
    const forged = await run.forge(forgeHead(file) + 'process.stdout.write(String(GE.append(file, e, { env: {} })));\n');
    expect(forged.out).toBe('true');
    expect(await run.record(runEntry('run'))).toEqual({ recorded: true, tampered: false });
    const compacted = JSON.parse(fs.readFileSync(file, 'utf8')).entries as Array<{ time: string; via?: string }>;
    expect(compacted.map((x) => [x.time, x.via])).toEqual([['forged', 'sealed'], ['run', undefined]]);
  }, 90_000);

  // The honest run records first and puts the store back; the mark it leaves makes the tampering run red all the same.
  it('a direct write by one run\'s gate command: every window open at that time is red, the store put back', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const bad = holder(dir, file);
    await bad.ready();
    const good = holder(dir, file);
    await good.ready();
    await bad.forge(forgeHead(file) + 'GE.writeStore(file, GE.add(GE.readStore(file), e));\n');
    const first = await good.record(runEntry('good'));
    expect(first.tampered).toBe(true);
    const second = await bad.record(runEntry('bad'));
    expect(second.tampered).toBe(true);
    const entries = GE.readStore(file).entries;
    expect(entries.map((x) => x.time)).toEqual(['old', 'good', 'bad']);
    expect(GE.verdict(entries, { sha: B, kinds: ['full'], commands: ['npm test'] })).toBe('missing');
  }, 90_000);

  it('a window opened after a direct write does not bring the forged entry back when it records', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    const first = GE.openWindow(file, { env: cleanEnv() });
    GE.writeStore(file, GE.add(GE.readStore(file), runEntry('forged', B)));
    // Its snapshot holds the forged entry; the first run puts the store back and leaves this one a mark.
    const late = GE.openWindow(file, { env: cleanEnv() });
    expect(GE.recordRun({ file, before: first.window, entry: runEntry('first'), env: cleanEnv() })).toEqual({ recorded: true, tampered: true });
    expect(GE.recordRun({ file, before: late.window, entry: runEntry('late'), env: cleanEnv() })).toEqual({ recorded: true, tampered: true });
    expect(times(file)).toEqual(['old', 'first', 'late']);
    expect(fs.readdirSync(GE.windowsDir(file))).toEqual([]);
  });

  it('a mark written by hand never keeps a direct write: the forged green goes, the dropped red comes back', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const red = { ...runEntry('red'), ok: false };
    GE.append(file, runEntry('old'), { env: cleanEnv() });
    GE.append(file, red, { env: cleanEnv() });
    const o = GE.openWindow(file, { env: cleanEnv() });
    // The red entry is taken out, a green one put in, and the run's own mark says that this store was put back.
    const old = GE.readStore(file).entries.filter((x) => x.time === 'old');
    GE.writeStore(file, { version: 1, entries: [...old, runEntry('forged', B)] });
    const raw = createHash('sha256').update(fs.readFileSync(file, 'utf8')).digest('hex');
    fs.writeFileSync(path.join(GE.windowsDir(file), `${o.window.id}.changed`), JSON.stringify({ raw, files: {} }));
    expect(GE.recordRun({ file, before: o.window, entry: runEntry('run'), env: cleanEnv() })).toEqual({ recorded: true, tampered: true });
    expect(times(file)).toEqual(['old', 'red', 'run']);
  });

  it('three windows and a changed run file: every run is red and the file\'s own text stays, green or red', () => {
    for (const ok of [true, false]) {
      const dir = tempDir();
      const file = GE.storeFile(dir);
      const env = cleanEnv();
      const early = [1, 2].map(() => GE.openWindow(file, { env }));
      GE.append(file, { ...runEntry('kept', B), ok }, { env });
      const [name] = fs.readdirSync(GE.runDir(file)).filter((n) => /^\d{12}-/.test(n));
      const f = path.join(GE.runDir(file), name);
      const text = fs.readFileSync(f, 'utf8');
      const late = GE.openWindow(file, { env });
      fs.writeFileSync(f, JSON.stringify(runEntry('forged', B)));
      // The late window holds the file's real text, so its record puts it back and marks the two early ones.
      expect(GE.recordRun({ file, before: late.window, entry: runEntry('late'), env })).toEqual({ recorded: true, tampered: true });
      expect(fs.readFileSync(f, 'utf8')).toBe(text);
      expect(fs.readdirSync(GE.windowsDir(file)).filter((n) => n.endsWith('.changed'))).toHaveLength(2);
      for (const [i, w] of early.entries())
        expect(GE.recordRun({ file, before: w.window, entry: runEntry(`early${i}`), env })).toMatchObject({ recorded: true, tampered: true });
      expect(times(file)).toEqual(['kept', 'late', 'early0', 'early1']);
      expect(GE.readStore(file).entries[0]).toMatchObject({ ok, via: 'sealed' });
      expect(fs.readdirSync(GE.windowsDir(file))).toEqual([]);
    }
  });

  it('closing a window leaves another window\'s mark; opening one removes the marks of windows that are gone', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const [a, b] = [1, 2].map(() => GE.openWindow(file, { env: cleanEnv() }).window);
    const mark = (id: string) => path.join(GE.windowsDir(file), `${id}.changed`);
    for (const id of [a.id, b.id, 'gw-gone']) fs.writeFileSync(mark(id), '{}');
    GE.closeWindow(a);
    expect([a.id, b.id, 'gw-gone'].map((id) => fs.existsSync(mark(id)))).toEqual([false, true, true]);
    GE.pruneWindows(file);
    expect([b.id, 'gw-gone'].map((id) => fs.existsSync(mark(id)))).toEqual([true, false]);
    GE.closeWindow(b);
  });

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
