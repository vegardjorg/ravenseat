// =============================================================
// store.test.ts: the storage layer (lib/store/, LAGRING-1a, steps 1-3 of plans/lagring-gjennomgang-2026-11-24.md).
//
// Locks: (1) the family register knows the data folder's entries, and tells a crashed write's tmp file from a family;
// (2) FileBackend writes through a unique tmp name, removes it on ANY failure (also a failed write, not only a failed
// rename), keeps <file>.prev when the family asks for it, and a corrupt file with onCorrupt 'fail' throws with the way
// back; (3) nextId reserves: a deleted id is never handed out again, and two callers that read the same snapshot still
// get two ids; (4) update and withLock run under the store lock (queueLock's generation rule), so a concurrent writer's
// record is kept; (5) scan lists unknown entries and orphaned tmp files, and sweepTmp --dry deletes nothing.
// Temporary data folders only.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FB = require('../../../../plugin/scripts/orchestrator/lib/store/fileBackend.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const S = require('../../../../plugin/scripts/orchestrator/lib/store/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');

const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-store-'));
  made.push(d);
  return d;
};
/** A pid that is certainly not running (above the usual pid range). */
const DEAD_PID = 2_000_000_001;

describe('the family register', () => {
  it('knows the data folder families, and a tmp file is never a family', () => {
    for (const n of ['queue.json', 'queue.json.prev', 'plans.json', 'catalog-accepted.json', 'gate-evidence.json', 'owner-log.json', 'approval-waits.json', 'times.jsonl', 'times-2026-10.jsonl', 'findings-2026-10.2.jsonl', 'merge-state-A-1.json', 'id-reservations.json'])
      expect(FAM.classify(n, false)?.name, n).toBeTruthy();
    for (const d of ['mission', 'snapshots', 'processes', '.lockState', '.storeLock', 'collect'])
      expect(FAM.classify(d, true)?.name, d).toBeTruthy();
    expect(FAM.classify('my-own-notes.txt', false)).toBeNull();
    expect(FAM.isTmpName(`plans.json.${DEAD_PID}.tmp`)).toBe(true);
    expect(FAM.isTmpName(`plans.json.${DEAD_PID}.a1b2c3.tmp`)).toBe(true);
    expect(FAM.classify(`plans.json.${DEAD_PID}.tmp`, false)).toBeNull();
  });

  it('every family names its writers, backup, onCorrupt and share; git-tracked families are file-only', () => {
    for (const f of FAM.all()) {
      expect(Array.isArray(f.writers) && f.writers.length, f.name).toBeTruthy();
      expect(['prev', 'tiers', 'none']).toContain(f.backup);
      expect(['fail', 'empty', 'broken', 'restorePrev', 'skip']).toContain(f.onCorrupt);
      expect(['never', 'optIn']).toContain(f.share);
      if (f.root === 'tree') expect(f.backend, f.name).toBe('file-only');
    }
    expect(FAM.family('plans').backup).toBe('prev');
    expect(FAM.family('decisions').idScheme).toBe('D');
    expect(FAM.family('guards').idScheme).toBe('G');
  });
});

describe('FileBackend', () => {
  it('writes through a unique tmp name and leaves nothing behind', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'plans.json');
    const a = FB.tmpName(file);
    const b = FB.tmpName(file);
    expect(a).not.toBe(b);
    expect(path.basename(a)).toMatch(new RegExp(`^plans\\.json\\.${process.pid}\\.[0-9a-f]{6,}\\.tmp$`));
    FB.writeText(file, '{"n":1}\n');
    expect(fs.readdirSync(dir)).toEqual(['plans.json']);
  });

  it('removes the tmp file when the WRITE throws, not only when the rename does', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'gate-evidence.json');
    fs.writeFileSync(file, '{"entries":[]}\n');
    const full = {
      ...fs,
      writeFileSync: (p: string, text: string) => {
        if (String(p).endsWith('.tmp')) {
          fs.writeFileSync(p, String(text).slice(0, 3));
          throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        }
        return fs.writeFileSync(p, text);
      },
    };
    expect(() => FB.writeText(file, '{"entries":[{"id":1}]}\n', { fs: full })).toThrow(/no space left/);
    expect(fs.readdirSync(dir)).toEqual(['gate-evidence.json']);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"entries":[]}\n');
  });

  it('keeps <file>.prev of the last good state when asked, and a broken file never replaces it', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'plans.json');
    FB.writeText(file, '{"n":1}\n', { backup: 'prev' });
    FB.writeText(file, '{"n":2}\n', { backup: 'prev' });
    expect(JSON.parse(fs.readFileSync(`${file}.prev`, 'utf8')).n).toBe(1);
    fs.writeFileSync(file, '{"n": [');
    FB.writeText(file, '{"n":3}\n', { backup: 'prev' });
    expect(JSON.parse(fs.readFileSync(`${file}.prev`, 'utf8')).n).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(['plans.json', 'plans.json.prev']);
  });

  it('a file this process wrote is copied to .prev without a parse', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'plans.json');
    FB.writeText(file, '{"n":1}\n', { backup: 'prev', json: true });
    const parse = JSON.parse;
    let parses = 0;
    JSON.parse = (...x: Parameters<typeof JSON.parse>) => (parses++, parse(...x));
    try {
      FB.writeText(file, '{"n":2}\n', { backup: 'prev', json: true });
    } finally {
      JSON.parse = parse;
    }
    expect(parses).toBe(0);
    expect(fs.readFileSync(`${file}.prev`, 'utf8')).toBe('{"n":1}\n');
  });

  it('readJson: onCorrupt fail throws with the restore hint; empty gives the fallback', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'plans.json');
    fs.writeFileSync(`${file}.prev`, '{"entries":[{"id":"PL-A"}]}');
    fs.writeFileSync(file, '{"entries": [');
    const describe = (j: { entries?: unknown[] }) => `${j.entries?.length ?? 0} plan(s)`;
    expect(() => FB.readJson(file, { onCorrupt: 'fail', describe })).toThrow(/plans\.json\.prev holds the previous good state \(1 plan\(s\)/);
    expect(FB.readJson(file, { onCorrupt: 'empty', fallback: { none: true } })).toEqual({ none: true });
    expect(FB.readJson(path.join(dir, 'missing.json'), { onCorrupt: 'fail', fallback: 7 })).toBe(7);
  });

  it('readJson caches by mtime and size: a second read of the same file does not parse again', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'catalog-accepted.json');
    fs.writeFileSync(file, '{"version":1,"decisions":{}}');
    FB.readJson(file, { onCorrupt: 'empty', fallback: null, cache: true });
    const parse = JSON.parse;
    let parses = 0;
    JSON.parse = (...x: Parameters<typeof JSON.parse>) => (parses++, parse(...x));
    try {
      expect(FB.readJson(file, { onCorrupt: 'empty', fallback: null, cache: true })).toEqual({ version: 1, decisions: {} });
    } finally {
      JSON.parse = parse;
    }
    expect(parses).toBe(0);
  });
});

describe('nextId with reservation', () => {
  it('a deleted id is never handed out again', () => {
    const st = S.openStore({ folder: tmpDir() });
    expect(st.nextId('D', { atLeast: 1 })).toBe('D-0001');
    // The file of D-0001 was deleted: the caller sees nothing taken, and still gets D-0002.
    expect(st.nextId('D', { atLeast: 1 })).toBe('D-0002');
    expect(st.nextId('G', { atLeast: 1 })).toBe('G-1');
  });

  it('two callers that read the same snapshot of the folder get two ids', () => {
    const folder = tmpDir();
    const one = S.openStore({ folder });
    const two = S.openStore({ folder });
    // Both saw D-0004 as the highest file (atLeast 5): the old rule gave both D-0005.
    const ids = [one.nextId('D', { atLeast: 5 }), two.nextId('D', { atLeast: 5 })];
    expect(new Set(ids).size).toBe(2);
    expect(ids.sort()).toEqual(['D-0005', 'D-0006']);
  });

  it('a broken reservation file continues from its .prev one higher, never handing an id out twice', () => {
    const folder = tmpDir();
    const st = S.openStore({ folder });
    st.nextId('D', { atLeast: 1 });
    st.nextId('D', { atLeast: 1 });
    fs.writeFileSync(path.join(folder, 'id-reservations.json'), '{"ids": [');
    // .prev says D top 1 (one write older); D-0002 may be in use, so the next is D-0003.
    expect(st.nextId('D', { atLeast: 1 })).toBe('D-0003');
    // And the file is good again.
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'id-reservations.json'), 'utf8')).ids.D.top).toBe(3);
  });
});

describe('guard ids', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const GR = require('../../../../plugin/scripts/orchestrator/lib/guardRegistry.js');
  const input = { title: 'T', explain: 'One sentence.', kind: 'review', against: { lesson: 'l' } };

  it('addGuard takes the reserved id, reserves only for a valid entry, and refuses an id the registry has', () => {
    const reg = GR.empty();
    let asked = 0;
    expect(GR.addGuard(reg, { ...input, title: '' }, { id: () => (asked++, 'G-9') }).error.length).toBeGreaterThan(0);
    expect(asked).toBe(0);
    expect(GR.addGuard(reg, input, { id: () => 'G-7' }).guard.id).toBe('G-7');
    expect(GR.addGuard(reg, input, { id: 'G-7' }).error[0]).toMatch(/G-7 is already in the registry/);
    reg.guards.push({ ...reg.guards[0] });
    expect(GR.duplicateIds(reg)).toEqual([{ id: 'G-7', count: 2 }]);
  });
});

describe('withLock and update', () => {
  it('waits for a lock another live process holds (queueLock), and gives up with the holder named', () => {
    const folder = tmpDir();
    const lockDir = path.join(folder, '.storeLock');
    const got = QL.acquire(lockDir, { pid: process.ppid || 1 });
    expect(got.ok).toBe(true);
    const st = S.openStore({ folder, lockWaitMs: 300 });
    expect(() => st.withLock(() => 1)).toThrow(/lock/i);
    QL.release(lockDir, got.me);
    expect(st.withLock(() => 2)).toBe(2);
  });

  it('is re-entrant in one process: nextId inside withLock does not wait on itself', () => {
    const st = S.openStore({ folder: tmpDir(), lockWaitMs: 300 });
    expect(st.withLock(() => st.nextId('G', { atLeast: 1 }))).toBe('G-1');
  });

  it('two concurrent updates keep both records', async () => {
    const folder = tmpDir();
    const ready = path.join(folder, 'holder-ready');
    // A second process takes the store lock, reads the ledger, waits, then writes its record and lets go.
    const script = path.join(folder, 'holder.cjs');
    fs.writeFileSync(
      script,
      [
        `const S = require(${JSON.stringify(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'store', 'index.js'))});`,
        `const fs = require('node:fs');`,
        `const st = S.openStore({ folder: ${JSON.stringify(folder)} });`,
        `st.update('ledger', (l) => {`,
        `  fs.writeFileSync(${JSON.stringify(ready)}, '1');`,
        `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);`,
        `  return { ...l, decisions: { ...l.decisions, 'D-0001': { fingerprint: 'a', by: 'owner', at: 'x' } } };`,
        `});`,
      ].join('\n'),
    );
    const child = spawn(process.execPath, [script], { stdio: 'ignore' });
    const done = new Promise((r) => child.on('exit', r));
    for (let i = 0; i < 200 && !fs.existsSync(ready); i++) await new Promise((r) => setTimeout(r, 20));
    expect(fs.existsSync(ready)).toBe(true);
    const st = S.openStore({ folder });
    st.update('ledger', (l: { decisions: Record<string, unknown> }) => ({ ...l, decisions: { ...l.decisions, 'D-0002': { fingerprint: 'b', by: 'owner', at: 'y' } } }));
    await done;
    const ledger = JSON.parse(fs.readFileSync(path.join(folder, 'catalog-accepted.json'), 'utf8'));
    expect(Object.keys(ledger.decisions).sort()).toEqual(['D-0001', 'D-0002']);
  }, 20_000);
});

describe('transaction commit cost', () => {
  it('reads each target once: its hash before and its .prev copy come from the same read (queue.json is ~12 MB)', () => {
    const folder = tmpDir();
    const file = path.join(folder, 'plans.json');
    fs.writeFileSync(file, JSON.stringify({ entries: [{ id: 'PL-1' }] }));
    let reads = 0;
    const counting: any = new Proxy(fs, {
      get(target: any, key: string) {
        const real = target[key];
        if (typeof real !== 'function') return real;
        return (...args: any[]) => {
          if (key === 'readFileSync' && path.resolve(String(args[0])) === path.resolve(file)) reads++;
          return real.apply(target, args);
        };
      },
    });
    S.openStore({ folder, lockWaitMs: 0, io: { fs: counting } }).transaction(['plans'], (tx: any) => tx.put('plans', { entries: [] }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ entries: [] });
    expect(JSON.parse(fs.readFileSync(`${file}.prev`, 'utf8'))).toEqual({ entries: [{ id: 'PL-1' }] });
    expect(reads).toBe(1);
  });
});

describe('scan and sweepTmp', () => {
  const seeded = () => {
    const folder = tmpDir();
    fs.writeFileSync(path.join(folder, 'queue.json'), '{"tasks":[]}');
    fs.writeFileSync(path.join(folder, 'my-own-notes.txt'), 'x');
    const orphan = path.join(folder, `plans.json.${DEAD_PID}.tmp`);
    fs.writeFileSync(orphan, '{"half');
    const old = (Date.now() - 3 * 3600_000) / 1000;
    fs.utimesSync(orphan, old, old);
    fs.mkdirSync(path.join(folder, 'mission'));
    const nested = path.join(folder, 'mission', `A-1.md.${DEAD_PID}.ab12cd.tmp`);
    fs.writeFileSync(nested, 'x');
    fs.utimesSync(nested, old, old);
    // A tmp file of this live process is a write in progress, never an orphan.
    fs.writeFileSync(path.join(folder, `owner-log.json.${process.pid}.tmp`), 'x');
    return { folder, orphan, nested };
  };

  it('lists the unknown entries and the orphaned tmp files with age and size', () => {
    const { folder } = seeded();
    const r = S.openStore({ folder }).scan();
    expect(r.unknown.map((u: { name: string }) => u.name)).toEqual(['my-own-notes.txt']);
    const rels = r.orphanTmp.map((t: { rel: string }) => t.rel).sort();
    expect(rels).toEqual([`mission/A-1.md.${DEAD_PID}.ab12cd.tmp`, `plans.json.${DEAD_PID}.tmp`]);
    for (const t of r.orphanTmp) {
      expect(t.ageMs).toBeGreaterThan(3600_000);
      expect(typeof t.size).toBe('number');
    }
  });

  it('sweepTmp dry lists and deletes nothing; without dry it removes only the orphans', () => {
    const { folder, orphan, nested } = seeded();
    const st = S.openStore({ folder });
    const dry = st.sweepTmp({ dry: true });
    expect(dry.removed).toEqual([]);
    expect(dry.listed.length).toBe(2);
    expect(fs.existsSync(orphan) && fs.existsSync(nested)).toBe(true);
    const wet = st.sweepTmp({ dry: false });
    expect(wet.removed.length).toBe(2);
    expect(fs.existsSync(orphan) || fs.existsSync(nested)).toBe(false);
    expect(fs.existsSync(path.join(folder, `owner-log.json.${process.pid}.tmp`))).toBe(true);
    expect(fs.existsSync(path.join(folder, 'my-own-notes.txt'))).toBe(true);
  });
});

// QUEUE-LOCK-1: a reader holding a target open (18.12, a 30-minute grep on queue.json) must name itself, the recovery
// waits longer for it, and shell readers are kept off the data folder. The holder lookup is injected: no real process.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const SH = require('../../../../plugin/scripts/orchestrator/lib/storeHolder.js');

describe('a held target (QUEUE-LOCK-1)', () => {
  /** plans.json in a fresh folder, and an fs whose rename ONTO plans.json fails with EPERM `fails` times. */
  const heldSetup = (fails: number) => {
    const folder = tmpDir();
    const file = path.join(folder, 'plans.json');
    fs.writeFileSync(file, JSON.stringify({ entries: [{ id: 'PL-1' }] }));
    const state = { left: fails, refused: 0 };
    const faulty: any = new Proxy(fs, {
      get(target: any, key: string) {
        const real = target[key];
        if (typeof real !== 'function') return real;
        if (key !== 'renameSync') return real.bind(target);
        return (from: string, to: string) => {
          if (path.resolve(String(to)) === path.resolve(file) && state.left > 0) {
            state.left--;
            state.refused++;
            throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM', dest: to });
          }
          return real.call(target, from, to);
        };
      },
    });
    const sleeps: number[] = [];
    const io = { fs: faulty, sleep: (ms: number) => sleeps.push(ms) };
    return { folder, file, state, sleeps, io };
  };
  const grep = () => [{ pid: 4242, name: 'grep.exe' }];

  it('the recovery retries a held rename longer than a normal write: EPERM 12 times, then the commit still lands', () => {
    const { folder, file, state, sleeps, io } = heldSetup(12);
    const st = S.openStore({ folder, lockWaitMs: 0, io, holderOf: grep });
    st.transaction(['plans'], (tx: any) => tx.put('plans', { entries: [] }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ entries: [] });
    expect(state.refused).toBe(12); // 8 in the commit's own rename, 4 more in the recovery's longer one
    expect(st.journals()).toEqual([]);
    // The recovery's waits double from 20 ms (HELD_RETRY); its full budget is about 10 s.
    expect(sleeps.slice(7)).toEqual([20, 40, 80, 160]);
    expect(20 * (2 ** 9 - 1)).toBeGreaterThanOrEqual(10_000);
  });

  it('EPERM always: the error, the WARNING path, the next write and doctor name the holding process', () => {
    const { folder, io } = heldSetup(Infinity);
    const st = S.openStore({ folder, lockWaitMs: 0, io, holderOf: grep });
    let err: any = null;
    try {
      st.transaction(['plans'], (tx: any) => tx.put('plans', { entries: [] }));
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe('EPERM');
    expect(err.message).toContain('plans.json is held open by grep.exe (process 4242)');
    expect(err.message).toContain('stopped part way');
    // The next recovery (doctor --fix, the next command) gives the same name in its reason.
    const again = st.recover().results;
    expect(again).toHaveLength(1);
    expect(again[0].outcome).toBe('failed');
    expect(again[0].reason).toMatch(/^the recovery stopped: EPERM: plans\.json is held open by grep\.exe \(process 4242\)$/);
    // The next write refuses past the journal, and names the holder too.
    expect(() => st.transaction(['plans'], (tx: any) => tx.put('plans', { entries: [{ id: 'PL-2' }] }))).toThrow(/held open by grep\.exe \(process 4242\)/);
    // Doctor's row (cli/store.mjs storeJournalRows): journals({ held }) and the fix text it shows.
    const [j] = st.journals({ held: true });
    expect(j.plan).toBe('forward');
    expect(j.held).toEqual([{ pid: 4242, name: 'grep.exe' }]);
    const fix = SH.heldFixText(j.held, 'ravenseat');
    expect(fix).toContain('held open by grep.exe (process 4242)');
    expect(fix).toMatch(/may end that process .* or wait until it ends; then ravenseat doctor --fix/);
    expect(st.journals()[0].held).toBeUndefined(); // a plain journals() (the write path) does no lookup
  });

  it('autonomi-RV14: the doctor row of a held journal names the process and the owner step, never the --fix that cannot work yet', async () => {
    const { storeJournalRows } = await import('../../../../plugin/scripts/orchestrator/cli/store.mjs');
    const warn = (name: string, text: string, fix: string) => ({ name, text, fix });
    const held = [{ pid: 4242, name: 'grep.exe' }];
    const row = (j: object) => (storeJournalRows as any)(warn, () => [{ id: 'j1', families: ['plans'], file: 'x', ...j }])[0];
    for (const plan of ['forward', 'back']) {
      const r = row({ plan, held });
      expect(r.text).toContain('journal j1 (plans) is left by a store commit that stopped part way; its target is held open by grep.exe (process 4242)');
      expect(r.fix).toMatch(/the owner may end that process/);
    }
    // Without a holder the row is the usual one, and a failed journal is not said to wait for a process.
    expect(row({ plan: 'forward' }).text).toContain('a recovery settles it');
    expect(row({ plan: 'failed', reason: 'gone', held }).text).toContain('it cannot be finished: gone');
  });

  it('without a known holder the text stays "a process holds it open"', () => {
    const { folder, io } = heldSetup(Infinity);
    const st = S.openStore({ folder, lockWaitMs: 0, io, holderOf: () => null });
    expect(() => st.transaction(['plans'], (tx: any) => tx.put('plans', { entries: [] }))).toThrow(/a process holds plans\.json open/);
    expect(st.journals({ held: true })[0].held).toBeUndefined();
  });

  it('holdersOf: parses the lookup, drops duplicates and this process, and is null off Windows or on a failure', () => {
    const run = () => `4242\tgrep.exe\r\n4242\tgrep.exe\r\n${process.pid}\tnode.exe\r\nnoise\r\n77\tCode.exe\r\n`;
    expect(SH.holdersOf(['a.json'], { run })).toEqual([
      { pid: 4242, name: 'grep.exe' },
      { pid: 77, name: 'Code.exe' },
    ]);
    expect(SH.holdersOf('a.json', { platform: 'linux' })).toBeNull();
    expect(SH.holdersOf('a.json', { run: () => null })).toBeNull();
    expect(SH.holdersOf('a.json', { run: () => { throw new Error('x'); } })).toBeNull();
    expect(SH.heldText([{ pid: 1, name: 'a.exe' }, { pid: 2, name: 'b.exe' }])).toBe('held open by a.exe (process 1) and b.exe (process 2)');
    expect(SH.heldText([])).toBe('a process holds it open');
  });
});

describe('shell readers on the data folder (QUEUE-LOCK-1)', () => {
  const root = path.resolve(os.tmpdir(), 'rs-proj');
  const data = path.join(root, 'scripts', '.queue');
  const opts = { hasQueue: () => true, shapeOn: () => true, env: {}, dataFolder: data };
  const call = (name: string, command: string, cwd = root) => ({ tool: { name, input: { command } }, cwd });

  it('a grep or cat on a data folder file is denied with a pointer to ravenseat info', async () => {
    const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
    for (const c of [
      'grep foo scripts/.queue/queue.json',
      'cat scripts/.queue/queue.json',
      'grep -o "\\"id\\":\\"[A-Z0-9-]*\\"[^}]\\{0,3000\\}queueCall" scripts/.queue/queue.json',
      `rg -n x ${JSON.stringify(path.join(data, 'owner-log.json'))}`,
      'git status | grep x ./scripts/.queue/queue.json.prev',
      'head -c 100 < scripts/.queue/queue.json',
      'grep -r foo scripts/.queue',
    ]) {
      const d = promptShapeDeny(call('Bash', c), opts);
      expect(d?.rule, c).toBe('data-folder-read');
      expect(d?.reason, c).toContain('ravenseat info <id> --json');
    }
    for (const c of ['Get-Content scripts\\.queue\\queue.json', 'Select-String -Pattern x -Path scripts/.queue/queue.json', 'findstr /c:"x" scripts\\.queue\\queue.json'])
      expect(promptShapeDeny(call('PowerShell', c), opts)?.rule, c).toBe('data-folder-read');
    // From a subfolder, a relative path that resolves into the data folder.
    expect(promptShapeDeny(call('Bash', 'cat ../scripts/.queue/queue.json', path.join(root, 'plugin')), opts)?.rule).toBe('data-folder-read');
  });

  it('never denies a line whose paths are all outside the data folder', async () => {
    const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
    for (const c of [
      'grep foo plugin/x.js',
      'ravenseat info X --json',
      'ravenseat show --filter queue',
      'grep "scripts/.queue" plugin/x.js',
      'cat scripts/.queue-old/queue.json',
      'cat scripts/queue.json',
      'cat plugin/scripts/.queue/queue.json',
      'echo scripts/.queue/queue.json',
      'ls scripts/.queue',
      'git log -- scripts/.queue/queue.json',
      'node plugin/x.js scripts/.queue/queue.json',
      'grep x',
      'cat',
    ])
      expect(promptShapeDeny(call('Bash', c), opts), c).toBeNull();
    // From a worktree, the same relative path is the worktree's own folder, not the data folder.
    expect(promptShapeDeny(call('Bash', 'cat scripts/.queue/queue.json', path.join(root, '.claude', 'worktrees', 'a')), opts)).toBeNull();
    // Off with the hook's switch, and outside a queue project.
    expect(promptShapeDeny(call('Bash', 'cat scripts/.queue/queue.json'), { ...opts, env: { QUEUE_PROMPT_SHAPE: 'off' } })).toBeNull();
    expect(promptShapeDeny(call('Bash', 'cat scripts/.queue/queue.json'), { ...opts, hasQueue: () => false })).toBeNull();
  });

  it('dataReadDeny reads a Git Bash /c/ path as the Windows one', () => {
    const d = SH.dataReadDeny('cat /c/proj/scripts/.queue/queue.json', { dataFolder: 'C:\\proj\\scripts\\.queue', cwd: 'C:\\proj', platform: 'win32' });
    expect(d?.rule).toBe('data-folder-read');
    expect(SH.dataReadDeny('cat /c/proj/scripts/x.json', { dataFolder: 'C:\\proj\\scripts\\.queue', cwd: 'C:\\proj', platform: 'win32' })).toBeNull();
  });
});
