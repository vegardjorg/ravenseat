// OWNER-RECORD-PROTECT-1: the spent owner-record store shows its own loss. A deleted, truncated, changed or redirected
// store never makes a used owner line count as fresh (fail closed), and a line said after the loss passes at once.
import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { appendFileSync, chmodSync, closeSync, existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');

const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');

/** A spent marker's file name (spend.js: the first 40 hex of the key's sha256). */
const hashKey = (key: string) => require('node:crypto').createHash('sha256').update(key).digest('hex').slice(0, 40);
/** One owner chat row as Claude Code writes it (a user row with origin human). */
const ownerRow = (uuid: string, text: string, at: number) =>
  JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid, timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });

const made: string[] = [];
// The spend list is per process and settleOwnerSpends('allow') keeps it (one hook process per call in real use), so
// each test empties it after itself: no spend of one test is counted or given back by a later one (review
// FIX-APPROVAL-LOCKOUT-1 tests#2 L1). 'deny' empties it; the records it gives back sit in this test's own temp folder.
afterEach(() => {
  SP.settleOwnerSpends('deny');
});
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A copy of a held transcript under another path. A hold ends with its hook process, so the retry's is not held. */
const notHeld = (transcript: string) => {
  writeFileSync(`${transcript}.retry`, readFileSync(transcript));
  return `${transcript}.retry`;
};

/** A data folder and its witness in a fresh temp folder. */
function store(tag: string) {
  const root = mkdtempSync(join(tmpdir(), `owner-protect-${tag}-`));
  made.push(root);
  const folder = join(root, 'data');
  const witness = join(root, 'git', 'owner-said-spent.witness');
  const spend = (key: string, at: number, now: number) => SP.spendOwnerLineWhy(folder, key, { atOf: () => at, witness, now });
  const ledger = join(folder, SP.SPENT_DIR, SP.LEDGER_FILE);
  return { root, folder, witness, spend, ledger };
}

describe('OWNER-RECORD-PROTECT-1: a lost spent store fails closed for old lines, open for new ones', () => {
  it('a fresh owner line passes once, and its reuse is refused', () => {
    const s = store('fresh');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    expect(s.spend('uuid:a', 500, 1100)).toBe(SP.SPENT_ALREADY);
    expect(s.spend('uuid:b', 1200, 1300)).toBe(true);
  });

  it('a deleted spent folder keeps the used line spent, and a line said after the loss passes at once', () => {
    const s = store('deleted');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
    // An unspent line said before the loss is not provably unspent either: spent.
    expect(s.spend('uuid:old', 900, 2100)).toBe(SP.SPENT_ALREADY);
    // A new owner line after the loss: no repair step, it answers normally.
    expect(s.spend('uuid:new', 2200, 2300)).toBe(true);
    expect(s.spend('uuid:new', 2200, 2400)).toBe(SP.SPENT_ALREADY);
  });

  it('the whole data folder deleted still reads as a loss through the witness', () => {
    const s = store('folder');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    rmSync(s.folder, { recursive: true, force: true });
    expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
    expect(s.spend('uuid:new', 2500, 2600)).toBe(true);
  });

  it('a truncated or cut log keeps the used lines spent', () => {
    const s = store('truncated');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    expect(s.spend('uuid:b', 1100, 1200)).toBe(true);
    // Cut to the first row, and the second line's marker removed.
    const first = readFileSync(s.ledger, 'utf8').split('\n')[0];
    writeFileSync(s.ledger, `${first}\n`);
    unlinkSync(join(s.folder, SP.SPENT_DIR, require('node:crypto').createHash('sha256').update('uuid:b').digest('hex').slice(0, 40)));
    expect(s.spend('uuid:b', 1100, 3000)).toBe(SP.SPENT_ALREADY);
    // Emptied.
    const t = store('emptied');
    expect(t.spend('uuid:a', 500, 1000)).toBe(true);
    writeFileSync(t.ledger, '');
    rmSync(join(t.folder, SP.SPENT_DIR, require('node:crypto').createHash('sha256').update('uuid:a').digest('hex').slice(0, 40)));
    expect(t.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
    expect(t.spend('uuid:c', 2100, 2200)).toBe(true);
  });

  it('a changed row, a broken witness or a missing witness reads as a loss', () => {
    const s = store('changed');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    const row = JSON.parse(readFileSync(s.ledger, 'utf8').split('\n')[0]);
    writeFileSync(s.ledger, `${JSON.stringify({ ...row, k: 'f'.repeat(40) })}\n`);
    rmSync(join(s.folder, SP.SPENT_DIR, row.k));
    expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);

    const w = store('witness');
    expect(w.spend('uuid:a', 500, 1000)).toBe(true);
    writeFileSync(w.witness, 'not json');
    expect(w.spend('uuid:x', 800, 2000)).toBe(SP.SPENT_ALREADY);

    const m = store('nowitness');
    expect(m.spend('uuid:a', 500, 1000)).toBe(true);
    const k = JSON.parse(readFileSync(m.ledger, 'utf8').split('\n')[0]).k;
    unlinkSync(m.witness);
    writeFileSync(m.ledger, '');
    rmSync(join(m.folder, SP.SPENT_DIR, k));
    // The log was emptied and the witness removed: the log's last change bounds the loss.
    expect(m.spend('uuid:a', 500, Date.now() + 60_000)).toBe(SP.SPENT_ALREADY);
  });

  it('TMP or TEMP pointed elsewhere moves neither the store nor its witness', () => {
    const s = store('tmp');
    const before = SP.spentWitnessFile(s.folder);
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    const saved = { TMP: process.env.TMP, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR };
    const other = mkdtempSync(join(tmpdir(), 'owner-protect-other-'));
    made.push(other);
    try {
      process.env.TMP = other;
      process.env.TEMP = other;
      process.env.TMPDIR = other;
      expect(SP.spentWitnessFile(s.folder)).toBe(before);
      expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
      expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { atOf: () => 500, now: 2100 })).toBe(SP.SPENT_ALREADY);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  // BATCH-S26 security round 4: two lines the shell reading cannot follow, with no parsing change. Their effect on disk
  // is played here: TMP/TEMP point at the record folder, then "$TMP/x" (the log, a marker, the folder) is removed.
  for (const [form, target] of [
    ['bash `>/dev/null . ./t.sh; rm -rf "$TMP/x"` (t.sh sets TMP to the record folder)', 'ledger'],
    ['PowerShell `./t.ps1; Remove-Item -Recurse $env:TMP/x` (process-wide $env:TMP set to the record folder)', '.'],
  ] as const) {
    it(`a TMP redirect onto the record folder: ${form}`, () => {
      const s = store(`redirect-${target === '.' ? 'ps' : 'sh'}`);
      expect(s.spend('uuid:a', 500, 1000)).toBe(true);
      const saved = { TMP: process.env.TMP, TEMP: process.env.TEMP };
      try {
        process.env.TMP = join(s.folder, SP.SPENT_DIR);
        process.env.TEMP = process.env.TMP;
        const k = require('node:crypto').createHash('sha256').update('uuid:a').digest('hex').slice(0, 40);
        rmSync(join(process.env.TMP, k), { force: true });
        rmSync(join(process.env.TMP, target), { recursive: true, force: true });
        expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
        expect(s.spend('uuid:fresh', 2500, 2600)).toBe(true);
        expect(s.spend('uuid:fresh', 2500, 2700)).toBe(SP.SPENT_ALREADY);
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });
  }

  it('the loss is one reset row in the log and one line in owner-said-auto.jsonl, written once', () => {
    const s = store('log');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
    expect(s.spend('uuid:a', 500, 2100)).toBe(SP.SPENT_ALREADY);
    const rows = readFileSync(s.ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0].reset).toBe(1000);
    const log = readFileSync(join(s.folder, SP.AUTO_SAID_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log.filter((e) => e.spent_store_lost)).toHaveLength(1);
  });

  it('a check only (ownerLineUnspent) reads the loss the same way and writes nothing', () => {
    const s = store('check');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    expect(SP.ownerLineUnspent(s.folder, 'uuid:a', { atOf: () => 500, witness: s.witness, now: 2000 })).toBe(false);
    expect(SP.ownerLineUnspent(s.folder, 'uuid:new', { atOf: () => 2500, witness: s.witness, now: 3000 })).toBe(true);
    expect(existsSync(join(s.folder, SP.SPENT_DIR))).toBe(false);
  });

  it('a refused call gives its line back through the log too', () => {
    SP.settleOwnerSpends('deny'); // the spends earlier tests of this process left in its list
    const s = store('refund');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    expect(SP.settleOwnerSpends('deny')).toBe(1);
    expect(s.spend('uuid:a', 500, 1200)).toBe(true);
    expect(SP.settleOwnerSpends('allow')).toBe(0);
    expect(s.spend('uuid:a', 500, 1300)).toBe(SP.SPENT_ALREADY);
  });

  // r1 (tests H1): the plain "rm marker" form. The log stays whole, so it is no loss; the log's row alone keeps it spent.
  it('a deleted marker alone (the log intact) keeps the used line spent, with no loss recorded', () => {
    const s = store('marker');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    unlinkSync(join(s.folder, SP.SPENT_DIR, hashKey('uuid:a')));
    expect(s.spend('uuid:a', 500, 2000)).toBe(SP.SPENT_ALREADY);
    expect(SP.ownerLineUnspentWhy(s.folder, 'uuid:a', { atOf: () => 500, witness: s.witness, now: 2100 })).toBe(SP.SPENT_ALREADY);
    // An unused line said before the marker went still passes: nothing was lost, so nothing older is closed.
    expect(s.spend('uuid:b', 400, 2200)).toBe(true);
    const rows = readFileSync(s.ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.some((r) => r.reset != null)).toBe(false);
    expect(existsSync(join(s.folder, SP.AUTO_SAID_FILE))).toBe(false);
  });

  it('a store with no log and no witness yet (first use) keeps working as before', () => {
    const s = store('first');
    expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { witness: s.witness })).toBe(true);
    expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { witness: s.witness })).toBe(SP.SPENT_ALREADY);
    // The default witness place (beside a data folder with no .git above it) works the same way.
    const d = store('default');
    expect(SP.spendOwnerLineWhy(d.folder, 'uuid:b')).toBe(true);
    expect(SP.spendOwnerLineWhy(d.folder, 'uuid:b')).toBe(SP.SPENT_ALREADY);
    expect(existsSync(SP.spentWitnessFile(d.folder))).toBe(true);
  });
});

// r1 (tests M1): the log's lock keeps the running hash in order across parallel hook processes.
describe('OWNER-RECORD-PROTECT-1: withLedgerLock', () => {
  const lockDir = (tag: string) => {
    const s = store(tag);
    const dir = join(s.folder, SP.SPENT_DIR);
    mkdirSync(dir, { recursive: true });
    return { s, dir, lock: join(dir, 'ledger.lock') };
  };

  it('a free lock is taken and given back, also when the work throws', () => {
    const { dir, lock } = lockDir('lock-free');
    expect(SP.withLedgerLock(dir, () => (existsSync(lock) ? 'held' : 'not held'))).toBe('held');
    expect(existsSync(lock)).toBe(false);
    expect(() =>
      SP.withLedgerLock(dir, () => {
        throw new Error('fake-work-failed');
      }),
    ).toThrow('fake-work-failed');
    expect(existsSync(lock)).toBe(false);
  });

  // FIX-APPROVAL-LOCKOUT-1 (M10): a busy lock is waited for, then fails closed: the work never runs without it.
  it('a lock another process holds is waited for and left in place; the work does not run without it (fail closed)', () => {
    const { dir, lock } = lockDir('lock-held');
    writeFileSync(lock, '');
    const t0 = Date.now();
    let ran = false;
    expect(() =>
      SP.withLedgerLock(
        dir,
        () => {
          ran = true;
        },
        300,
      ),
    ).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
    expect(ran).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(existsSync(lock)).toBe(true);
  });

  it('the default wait outlasts a slow Windows rename under the lock (about 3.2 s)', () => {
    expect(SP.LEDGER_LOCK_WAIT_MS).toBeGreaterThanOrEqual(3500);
  });

  // r1 (review L1): a spend with default options waits past 400 ms for a lock that is given up later. The unit pool
  // runs no second thread, so the holder "lets go" by its lock turning stale (over 10 s old) about 900 ms in.
  it('a spend with default options waits for a lock freed about 900 ms later, then spends (a 400 ms wait would fail)', () => {
    const { s, dir, lock } = lockDir('lock-default-wait');
    writeFileSync(lock, '');
    const t0 = Date.now();
    const freedAt = new Date(t0 - 10_000 + 900);
    utimesSync(lock, freedAt, freedAt);
    const why = SP.spendOwnerLineWhy(s.folder, 'uuid:w', { atOf: () => 500, witness: s.witness, now: 1000 });
    expect(why).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(800);
    expect(existsSync(join(dir, hashKey('uuid:w')))).toBe(true);
    expect(existsSync(lock)).toBe(false);
    SP.settleOwnerSpends('allow');
  });

  it('a stale lock (over 10 s) is taken over and removed after the work', () => {
    const { dir, lock } = lockDir('lock-stale');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(SP.withLedgerLock(dir, () => existsSync(lock))).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('spends and refunds under the lock keep the hash chain whole: no false loss closes an older unused line', () => {
    const { s } = lockDir('lock-chain');
    for (let i = 0; i < 12; i++) expect(s.spend(`uuid:c${i}`, 1000 + i, 2000 + i)).toBe(true);
    expect(SP.settleOwnerSpends('deny')).toBeGreaterThanOrEqual(12);
    for (let i = 0; i < 12; i++) expect(s.spend(`uuid:c${i}`, 1000 + i, 3000 + i)).toBe(true);
    // A line said long before every spend still passes: the store is whole (a broken chain would close it).
    expect(s.spend('uuid:early', 1, 4000)).toBe(true);
    SP.settleOwnerSpends('allow');
  });

  // r2 (tests#2 M1): the real writer waits for a held lock, and two writers' rows keep one whole chain.
  // FIX-APPROVAL-LOCKOUT-1 (M10, acceptance 3): never a spend written without the ledger lock.
  it('spendOwnerLineWhy waits while another process holds ledger.lock, then gives no pass and writes nothing', () => {
    const { s, dir, lock } = lockDir('lock-spend-wait');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    SP.settleOwnerSpends('allow');
    const before = readFileSync(s.ledger, 'utf8');
    writeFileSync(lock, '');
    const t0 = Date.now();
    const why = SP.spendOwnerLineWhy(s.folder, 'uuid:b', { atOf: () => 600, witness: s.witness, now: 1100, lockWaitMs: 300 });
    expect(why).toBe('the spend record could not be written (ELOCKED)');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(existsSync(lock)).toBe(true); // the other holder's lock is not taken from it
    expect(existsSync(join(dir, hashKey('uuid:b')))).toBe(false); // no marker
    expect(readFileSync(s.ledger, 'utf8')).toBe(before); // no log row
    expect(SP.recordSpentKey(s.folder, 'k-push-1', { witness: s.witness, now: 1150, lockWaitMs: 300 })).toBe(false);
    expect(readFileSync(s.ledger, 'utf8')).toBe(before);
    unlinkSync(lock);
    // The lock free again: the line was never spent, so it passes once.
    expect(s.spend('uuid:b', 600, 1200)).toBe(true);
    expect(s.spend('uuid:b', 600, 1300)).toBe(SP.SPENT_ALREADY);
    SP.settleOwnerSpends('allow');
  });

  it('interleaved appends from both writers (spend and recordSpentKey) leave a whole hash chain the witness matches', () => {
    const { s } = lockDir('lock-interleave');
    const sha = (t: string) => require('node:crypto').createHash('sha256').update(t).digest('hex');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    expect(SP.recordSpentKey(s.folder, 'k-push-1', { witness: s.witness, now: 1050 })).toBe(true);
    expect(s.spend('uuid:b', 600, 1100)).toBe(true);
    expect(SP.recordSpentKey(s.folder, 'k-push-2', { witness: s.witness, now: 1150 })).toBe(true);
    SP.settleOwnerSpends('allow');
    const rows = readFileSync(s.ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((r) => r.k)).toEqual([hashKey('uuid:a'), 'k-push-1', hashKey('uuid:b'), 'k-push-2']);
    let h = 'genesis';
    for (const { h: got, ...body } of rows) {
      h = sha(`${h}\n${JSON.stringify(body)}`);
      expect(got).toBe(h);
    }
    const w = JSON.parse(readFileSync(s.witness, 'utf8'));
    expect(w.n).toBe(4);
    expect(w.h).toBe(h);
    expect(rows.some((r) => r.reset != null)).toBe(false);
    // No false loss: an unused line said before every row still passes.
    expect(s.spend('uuid:early', 1, 2000)).toBe(true);
    SP.settleOwnerSpends('allow');
  });
});

// r2 (tests#2 M2): where the witness lives: a .git folder above the data folder, never a .git file (a worktree).
describe('OWNER-RECORD-PROTECT-1: spentWitnessFile', () => {
  const tree = (tag: string) => {
    const root = mkdtempSync(join(tmpdir(), `owner-protect-${tag}-`));
    made.push(root);
    return root;
  };

  it('a .git folder above the data folder holds the witness', () => {
    const root = tree('wit-gitdir');
    mkdirSync(join(root, '.git'));
    const folder = join(root, 'a', 'data');
    const w = SP.spentWitnessFile(folder);
    expect(dirname(w)).toBe(join(root, '.git'));
    expect(basename(w)).toMatch(/^ravenseat-owner-said-spent-[0-9a-f]{12}\.witness$/);
  });

  it('a .git file (a worktree) is passed over for the .git folder further up', () => {
    const root = tree('wit-gitfile');
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, 'wt'));
    writeFileSync(join(root, 'wt', '.git'), 'gitdir: ../.git/worktrees/wt\n');
    const w = SP.spentWitnessFile(join(root, 'wt', 'data'));
    expect(dirname(w)).toBe(join(root, '.git'));
  });

  it('a .git file with no .git folder above falls through to the place beside the data folder', () => {
    const root = tree('wit-gitfile-only');
    writeFileSync(join(root, '.git'), 'gitdir: elsewhere\n');
    const folder = join(root, 'data');
    const w = SP.spentWitnessFile(folder);
    expect(w.startsWith(join(root, '.git'))).toBe(false);
    // KS-S58 (review gap#3 L2): a .git folder above the OS temp folder is a real one the walk may find; only without
    // one is the place beside the data folder expected.
    const above: string[] = [];
    for (let d = dirname(root); above.length < 16 && !above.includes(d); d = dirname(d)) above.push(d);
    const gitAbove = above.find((d) => {
      try {
        return statSync(join(d, '.git')).isDirectory();
      } catch {
        return false;
      }
    });
    if (gitAbove) expect(dirname(w)).toBe(join(gitAbove, '.git'));
    else expect(w).toBe(join(root, '.data.owner-said-spent.witness'));
  });
});

// r1 (tests M2): the real caller, ownerAnswerOptions, reads the line's time from the transcript.
describe('OWNER-RECORD-PROTECT-1: ownerAnswerOptions after a loss', () => {
  const session = (tag: string) => {
    const s = store(tag);
    const transcript = join(s.root, 'session.jsonl');
    const t0 = Date.now();
    writeFileSync(transcript, `${ownerRow('old-1', 'ja', t0 - 60_000)}\n`);
    return { ...s, transcript, t0, add: (uuid: string, at: number) => appendFileSync(transcript, `${ownerRow(uuid, 'ja', at)}\n`) };
  };

  it('a used line stays spent after the store is deleted; a line said after the loss passes once', () => {
    const s = session('caller');
    const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
    expect(o.ownerSpend('uuid:old-1')).toBe(true);
    SP.settleOwnerSpends('allow');
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    expect(o.ownerSpend('uuid:old-1')).toBe(SP.SPENT_ALREADY);
    s.add('new-1', s.t0 + 60_000);
    expect(o.ownerSpend('uuid:new-1')).toBe(true);
    expect(o.ownerSpend('uuid:new-1')).toBe(SP.SPENT_ALREADY);
    SP.settleOwnerSpends('allow');
  });

  it('after a loss, a key that is not the newest owner line has no known time and counts as spent', () => {
    const s = session('caller-key');
    const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
    expect(o.ownerSpend('uuid:old-1')).toBe(true);
    SP.settleOwnerSpends('allow');
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    s.add('new-2', s.t0 + 60_000);
    expect(o.ownerSpend('uuid:not-in-transcript')).toBe(SP.SPENT_ALREADY);
  });

  it('a held call (HELD_SPENDS) reads the loss the same way and writes no marker', () => {
    const s = session('caller-held');
    const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
    expect(o.ownerSpend('uuid:old-1')).toBe(true);
    SP.settleOwnerSpends('allow');
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    SP.holdOwnerSpend(s.transcript);
    expect(o.ownerSpend('uuid:old-1')).toBe(SP.SPENT_ALREADY);
    s.add('new-3', s.t0 + 60_000);
    expect(o.ownerSpend('uuid:new-3')).toBe(true);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey('uuid:new-3')))).toBe(false);
    expect(SP.ownerAnswerOptions(notHeld(s.transcript), () => s.folder).ownerSpend('uuid:new-3')).toBe(true);
    SP.settleOwnerSpends('allow');
  });
});

// r1 (gap H1): the used "push" word markers live in owner-said-spent/ too, and a loss must not make a used word fresh.
describe('OWNER-RECORD-PROTECT-1: the push word markers (pushBatch.js chatWordCheck)', () => {
  const TIP = 'a'.repeat(40);
  const chat = (tag: string) => {
    const s = store(tag);
    mkdirSync(s.folder, { recursive: true });
    const transcript = join(s.root, 'session.jsonl');
    const t0 = Date.now();
    writeFileSync(transcript, `${ownerRow('push-1', 'push', t0 - 60_000)}\n`);
    const check = (now: number) => {
      const r = PB.chatWordCheck({ cfg: { push: { ciWatch: 'github' } }, transcript, folder: s.folder, tip: TIP, timeLog: join(s.folder, 'times.jsonl'), now });
      if (r.skip) expect(r.commit()).toBe(true);
      return r;
    };
    const mark = (uuid: string) => join(s.folder, PB.CHAT_WORD_MARK_DIR, PB.chatWordMarkName(`uuid:${uuid}`));
    return { ...s, transcript, t0, check, mark, add: (uuid: string, at: number) => appendFileSync(transcript, `${ownerRow(uuid, 'push', at)}\n`) };
  };

  it('a fresh push word still passes, and its use is one row in the log', () => {
    const c = chat('word-fresh');
    expect(c.check(c.t0).skip).toBe(true);
    expect(existsSync(c.mark('push-1'))).toBe(true);
    const rows = readFileSync(c.ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.filter((r) => r.k === PB.chatWordMarkName('uuid:push-1'))).toHaveLength(1);
    // A re-push on the same word (its marker in place) still passes and adds no second row.
    expect(c.check(c.t0 + 1000).skip).toBe(true);
    expect(readFileSync(c.ledger, 'utf8').trim().split('\n')).toHaveLength(rows.length);
  });

  it('a deleted word marker alone (the log intact) does not make the used word fresh', () => {
    const c = chat('word-marker');
    expect(c.check(c.t0).skip).toBe(true);
    rmSync(c.mark('push-1'));
    rmSync(join(c.folder, PB.CHAT_WORD_FILE), { force: true });
    expect(c.check(c.t0 + 1000)).toMatchObject({ skip: false, why: expect.stringMatching(/was lost/) });
  });

  it('a deleted spent folder keeps the used word spent; a push said after the loss passes', () => {
    const c = chat('word-folder');
    expect(c.check(c.t0).skip).toBe(true);
    rmSync(join(c.folder, SP.SPENT_DIR), { recursive: true, force: true });
    rmSync(join(c.folder, PB.CHAT_WORD_FILE), { force: true });
    expect(c.check(c.t0 + 1000)).toMatchObject({ skip: false, why: expect.stringMatching(/was lost/) });
    c.add('push-2', c.t0 + 60_000);
    expect(c.check(c.t0 + 61_000).skip).toBe(true);
  });

  it('a cut log (the witness ahead of it) keeps the used word spent', () => {
    const c = chat('word-cut');
    expect(c.check(c.t0).skip).toBe(true);
    writeFileSync(c.ledger, '');
    rmSync(c.mark('push-1'));
    expect(c.check(c.t0 + 1000).skip).toBe(false);
  });
});

// KS-S58 (review rest of OWNER-RECORD-PROTECT-1): old markers, spentKeyUsed, failed writes, and the lock of the other writers.
describe('OWNER-RECORD-PROTECT-1: review rest (KS-S58)', () => {
  const rows = (ledger: string) => readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('gap#2 L1: markers made before the log are taken in by its first write, so deleting one later is no fresh line', () => {
    const s = store('adopt');
    const dir = join(s.folder, SP.SPENT_DIR);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, hashKey('uuid:old')), '');
    const word = PB.chatWordMarkName('uuid:push-old');
    writeFileSync(join(dir, word), '{}');
    writeFileSync(join(dir, 'not-a-marker.txt'), '');
    expect(s.spend('uuid:new', 900, 1000)).toBe(true);
    SP.settleOwnerSpends('allow');
    const ks = rows(s.ledger).map((r) => r.k);
    expect(ks).toEqual(expect.arrayContaining([hashKey('uuid:old'), word, hashKey('uuid:new')]));
    expect(ks).toHaveLength(3);
    unlinkSync(join(dir, hashKey('uuid:old')));
    unlinkSync(join(dir, word));
    expect(s.spend('uuid:old', 500, 1100)).toBe(SP.SPENT_ALREADY);
    expect(SP.spentKeyUsed(s.folder, word, 500, { witness: s.witness, now: 1200 })).toBe(true);
    // The store is whole: an unused line said before every row still passes.
    expect(s.spend('uuid:early', 1, 1300)).toBe(true);
    SP.settleOwnerSpends('allow');
    // A second write takes in nothing again (the store is no longer fresh).
    expect(rows(s.ledger).filter((r) => r.adopted)).toHaveLength(2);
  });

  it('tests#2 L1: spentKeyUsed reads used for a bad folder or key, a logged key, and a lost store with no or an old time', () => {
    expect(SP.spentKeyUsed('', 'k', 1)).toBe(true);
    expect(SP.spentKeyUsed(null, 'k', 1)).toBe(true);
    const s = store('keyused');
    expect(SP.spentKeyUsed(s.folder, '', 1, { witness: s.witness })).toBe(true);
    // A whole store (also a missing one, before any write): an unlogged key is unused, at any time.
    expect(SP.spentKeyUsed(s.folder, 'k-1', NaN, { witness: s.witness, now: 900 })).toBe(false);
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    SP.settleOwnerSpends('allow');
    expect(SP.recordSpentKey(s.folder, 'k-1', { witness: s.witness, now: 1050 })).toBe(true);
    expect(SP.spentKeyUsed(s.folder, 'k-1', 5000, { witness: s.witness, now: 1100 })).toBe(true);
    expect(SP.spentKeyUsed(s.folder, 'k-2', NaN, { witness: s.witness, now: 1100 })).toBe(false);
    // Lost (the log deleted, the witness left): no time (NaN) or a time at or before the loss is used; later is not.
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    expect(SP.spentKeyUsed(s.folder, 'k-2', NaN, { witness: s.witness, now: 2000 })).toBe(true);
    expect(SP.spentKeyUsed(s.folder, 'k-2', 1000, { witness: s.witness, now: 2000 })).toBe(true);
    expect(SP.spentKeyUsed(s.folder, 'k-2', 5000, { witness: s.witness, now: 2000 })).toBe(false);
  });

  it('tests#2 L2: a witness write that fails leaves the log one row ahead, which reads as whole, not as a loss', () => {
    const s = store('witness-fail');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    // A folder where the witness's temp file goes: the next witness write fails, the log row is still written.
    const tmp = `${s.witness}.${process.pid}.tmp`;
    mkdirSync(tmp);
    expect(s.spend('uuid:b', 600, 1100)).toBe(true);
    rmSync(tmp, { recursive: true, force: true });
    SP.settleOwnerSpends('allow');
    expect(JSON.parse(readFileSync(s.witness, 'utf8')).n).toBe(1);
    expect(rows(s.ledger)).toHaveLength(2);
    unlinkSync(join(s.folder, SP.SPENT_DIR, hashKey('uuid:b')));
    expect(s.spend('uuid:b', 600, 1200)).toBe(SP.SPENT_ALREADY);
    expect(s.spend('uuid:early', 1, 1300)).toBe(true);
    SP.settleOwnerSpends('allow');
    expect(rows(s.ledger).some((r) => r.reset != null)).toBe(false);
  });

  it('tests#2 L2: a log append that fails after the marker is written still spends the line once (the marker holds it)', () => {
    const s = store('append-fail');
    expect(s.spend('uuid:a', 500, 1000)).toBe(true);
    // A read-only log: it still reads, but the next append fails (a real file system failure, no mock).
    chmodSync(s.ledger, 0o444);
    let appendFails = false;
    try {
      try {
        appendFileSync(s.ledger, '');
      } catch {
        appendFails = true;
      }
      // Run as root (some containers), read-only does not stop a write: nothing here to test.
      if (!appendFails) return;
      expect(s.spend('uuid:b', 600, 1100)).toBe(true);
    } finally {
      chmodSync(s.ledger, 0o644);
      SP.settleOwnerSpends('allow');
    }
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey('uuid:b')))).toBe(true);
    expect(rows(s.ledger)).toHaveLength(1);
    expect(JSON.parse(readFileSync(s.witness, 'utf8')).n).toBe(1);
    // The marker holds the spend: the line is spent, and the store reads as whole (no loss, no reset).
    expect(s.spend('uuid:b', 600, 1200)).toBe(SP.SPENT_ALREADY);
    expect(s.spend('uuid:early', 1, 1300)).toBe(true);
    SP.settleOwnerSpends('allow');
    expect(rows(s.ledger).some((r) => r.reset != null)).toBe(false);
  });

  // FIX-APPROVAL-LOCKOUT-1 (M10): both wait for a held lock, leave it in place, and write nothing without it.
  it('tests#3 L1: recordSpentKey and the refund wait for a lock another process holds, leave it, and write nothing', () => {
    SP.settleOwnerSpends('deny'); // empties this process's spend list: no spend of an earlier test is counted below
    const s = store('lock-others');
    const dir = join(s.folder, SP.SPENT_DIR);
    const lock = join(dir, 'ledger.lock');
    expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { atOf: () => 500, witness: s.witness, now: 1000, lockWaitMs: 300 })).toBe(true);
    const before = readFileSync(s.ledger, 'utf8');
    writeFileSync(lock, '');
    let t0 = Date.now();
    expect(SP.recordSpentKey(s.folder, 'k-push-1', { witness: s.witness, now: 1050, lockWaitMs: 300 })).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(existsSync(lock)).toBe(true);
    t0 = Date.now();
    // The refund waits as long as the spend did, then gives nothing back: the line stays spent (fail closed).
    expect(SP.settleOwnerSpends('deny')).toBe(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(join(dir, hashKey('uuid:a')))).toBe(true);
    expect(readFileSync(s.ledger, 'utf8')).toBe(before);
    unlinkSync(lock);
    expect(s.spend('uuid:a', 500, 1100)).toBe(SP.SPENT_ALREADY);
  });
});

// FIX-APPROVAL-LOCKOUT-1 (H1, acceptance 1): the real caller spends compound keys (findings.js: `<line key>\u0000...`).
describe('FIX-APPROVAL-LOCKOUT-1: compound spend keys after a ledger loss', () => {
  const session = (tag: string) => {
    const s = store(tag);
    const transcript = join(s.root, 'session.jsonl');
    const t0 = Date.now();
    writeFileSync(transcript, `${ownerRow('old-1', 'ja', t0 - 60_000)}\n`);
    return { ...s, transcript, t0, add: (uuid: string, at: number) => appendFileSync(transcript, `${ownerRow(uuid, 'ja', at)}\n`) };
  };
  const forms = (line: string) => [`${line}\u0000assent`, `${line}\u0000grant\u0000ASK-1`, `${line}\u0000decide\u0000ask-1`];

  for (const [i, kind] of ['assent', 'grant', 'call'].entries()) {
    it(`after the ledger is lost, a new owner line (${kind} key) is accepted once and refused the second time`, () => {
      const s = session(`h1-${kind}`);
      const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
      expect(o.ownerSpend(forms('uuid:old-1')[i])).toBe(true);
      SP.settleOwnerSpends('allow');
      rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
      // The used line stays spent, under the same compound key.
      expect(o.ownerSpend(forms('uuid:old-1')[i])).toBe(SP.SPENT_ALREADY);
      s.add('new-1', s.t0 + 60_000);
      expect(o.ownerSpend(forms('uuid:new-1')[i])).toBe(true);
      expect(o.ownerSpend(forms('uuid:new-1')[i])).toBe(SP.SPENT_ALREADY);
      SP.settleOwnerSpends('allow');
    });
  }

  it('after a reset row (the store lost once), later new lines keep passing once each', () => {
    const s = session('h1-reset');
    const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
    expect(o.ownerSpend('uuid:old-1\u0000assent')).toBe(true);
    SP.settleOwnerSpends('allow');
    writeFileSync(s.ledger, '{"broken":true}\n'); // a changed log: a loss, recorded as one reset row
    s.add('new-a', s.t0 + 60_000);
    expect(o.ownerSpend('uuid:new-a\u0000assent')).toBe(true);
    s.add('new-b', s.t0 + 120_000);
    expect(o.ownerSpend('uuid:new-b\u0000grant\u0000ASK-2')).toBe(true);
    expect(o.ownerSpend('uuid:new-b\u0000grant\u0000ASK-2')).toBe(SP.SPENT_ALREADY);
    SP.settleOwnerSpends('allow');
  });

  // TEST-PROD-BUGS-1 (audit 18.12 2A.2): an allow settles this process's spend list. Before, it left the list full, so
  // every settleOwnerSpends('allow') above was a no-op and a later deny in the same process gave back a line an allowed
  // call had already used. The key is the compound form findings.js overrideFinding spends (line, assent, call, ids).
  it('an allow settles the spend list: a later deny gives nothing back and the used compound key stays spent', () => {
    SP.settleOwnerSpends('deny'); // empties this process's spend list: no spend of an earlier test is counted below
    const s = session('settle-allow');
    const o = SP.ownerAnswerOptions(s.transcript, () => s.folder);
    const used = 'uuid:old-1\u0000assent\u0000decide\u0000ASK-1';
    expect(o.ownerSpend(used)).toBe(true);
    expect(SP.settleOwnerSpends('allow')).toBe(0);
    expect(SP.settleOwnerSpends('deny')).toBe(0);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(used)))).toBe(true);
    expect(o.ownerSpend(used)).toBe(SP.SPENT_ALREADY);
    // Never loosened: a deny right after its own spend still gives that line back, once, and the retry spends it again.
    s.add('new-1', s.t0 + 60_000);
    const fresh = 'uuid:new-1\u0000assent\u0000decide\u0000ASK-2';
    expect(o.ownerSpend(fresh)).toBe(true);
    expect(SP.settleOwnerSpends('deny')).toBe(1);
    expect(o.ownerSpend(fresh)).toBe(true);
    expect(SP.settleOwnerSpends('allow')).toBe(0);
    expect(o.ownerSpend(fresh)).toBe(SP.SPENT_ALREADY);
    expect(o.ownerSpend(used)).toBe(SP.SPENT_ALREADY);
  });

  it('spendKeyAt: only the line part of the key is matched; another line, an empty part or no answer is unknown', () => {
    const a = { key: 'uuid:n', at: 5000, loose: { earlier: [{ key: 'uuid:e', text: 'ja', at: 4000 }, { key: 'uuid:f', text: 'ja' }] } };
    expect(SP.spendKeyAt(a, 'uuid:n')).toBe(5000);
    expect(SP.spendKeyAt(a, 'uuid:n\u0000assent')).toBe(5000);
    expect(SP.spendKeyAt(a, 'uuid:e\u0000grant\u0000A')).toBe(4000);
    expect(SP.spendKeyAt(a, 'uuid:f\u0000assent')).toBeNaN(); // an older line with no time: spent after a loss
    expect(SP.spendKeyAt(a, 'uuid:nn\u0000assent')).toBeNaN();
    expect(SP.spendKeyAt(a, '\u0000uuid:n')).toBeNaN();
    expect(SP.spendKeyAt(null, 'uuid:n')).toBeNaN();
    expect(SP.spendKeyAt({ key: 'uuid:n' }, 'uuid:n')).toBeNaN();
  });
});

// FIX-APPROVAL-LOCKOUT-1 (M11, acceptance 2): one call's keys are spent all or none.
describe('FIX-APPROVAL-LOCKOUT-1: spendOwnerLinesWhy checks every key before it writes', () => {
  const rows = (ledger: string) => readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('a decide refused on one spent id (0 answers applied) spends none of its other keys', () => {
    SP.settleOwnerSpends('deny'); // empties this process's spend list: no spend of an earlier test is counted below
    const s = store('m11-none');
    const opts = { atOf: () => 500, witness: s.witness };
    const [a, b, c] = ['uuid:l\u0000grant\u0000ASK-1', 'uuid:l\u0000grant\u0000ASK-2', 'uuid:l\u0000grant\u0000ASK-3'];
    expect(SP.spendOwnerLinesWhy(s.folder, [b], { ...opts, now: 1000 })).toBe(true);
    // b's spend stays in this process's list (no settle yet), so the deny below has exactly it to give back.
    const before = readFileSync(s.ledger, 'utf8');
    // b is spent (listed second, so a would be burned by a key-by-key spend): nothing is written.
    expect(SP.spendOwnerLinesWhy(s.folder, [a, b, c], { ...opts, now: 1100 })).toBe(SP.SPENT_ALREADY);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(a)))).toBe(false);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(c)))).toBe(false);
    expect(readFileSync(s.ledger, 'utf8')).toBe(before);
    // A deny gives back only b's own earlier spend: the refused call added nothing to give back.
    expect(SP.settleOwnerSpends('deny')).toBe(1);
    expect(SP.spendOwnerLinesWhy(s.folder, [b], { ...opts, now: 1150 })).toBe(true);
    // The unspent ids still answer once, in a later call.
    expect(SP.spendOwnerLinesWhy(s.folder, [a, c], { ...opts, now: 1200 })).toBe(true);
    expect(SP.spendOwnerLinesWhy(s.folder, [a], { ...opts, now: 1300 })).toBe(SP.SPENT_ALREADY);
    SP.settleOwnerSpends('allow');
    expect(rows(s.ledger).filter((r) => r.refund == null).map((r) => r.k)).toEqual([hashKey(b), hashKey(b), hashKey(a), hashKey(c)]);
  });

  it('all keys free: every key is spent in one step, one log row each, and a deny gives them all back', () => {
    SP.settleOwnerSpends('deny'); // empties this process's spend list: no spend of an earlier test is counted below
    const s = store('m11-all');
    const opts = { atOf: () => 500, witness: s.witness };
    const keys = ['uuid:l\u0000grant\u0000ASK-1', 'uuid:l\u0000grant\u0000ASK-2'];
    expect(SP.spendOwnerLinesWhy(s.folder, keys, { ...opts, now: 1000 })).toBe(true);
    expect(rows(s.ledger).map((r) => r.k)).toEqual(keys.map(hashKey));
    expect(SP.settleOwnerSpends('deny')).toBe(2);
    expect(SP.spendOwnerLinesWhy(s.folder, keys, { ...opts, now: 1100 })).toBe(true);
    SP.settleOwnerSpends('allow');
  });

  // Review FIX-APPROVAL-LOCKOUT-1 tests#1 L2: a key named twice in one call is spent once (one marker, one log row).
  it('a duplicate key in one call is spent once', () => {
    const s = store('m11-dup');
    const k = 'uuid:l\u0000grant\u0000ASK-9';
    expect(SP.spendOwnerLinesWhy(s.folder, [k, k], { atOf: () => 500, witness: s.witness, now: 1000 })).toBe(true);
    expect(rows(s.ledger).map((r) => r.k)).toEqual([hashKey(k)]);
    expect(SP.settleOwnerSpends('deny')).toBe(1);
  });

  // r1 (review M2): a marker write that fails halfway takes back the markers this call made, and writes no log row.
  it('a failed second marker write removes the first marker, writes no log row and leaves nothing to give back', () => {
    SP.settleOwnerSpends('deny'); // empties this process's spend list: no spend of an earlier test is counted below
    const s = store('m11-rollback');
    const opts = { atOf: () => 500, witness: s.witness };
    expect(SP.spendOwnerLinesWhy(s.folder, ['uuid:first-row'], { ...opts, now: 900 })).toBe(true);
    // The first-row spend stays in this process's list (no settle yet): the deny below counts only it.
    const before = readFileSync(s.ledger, 'utf8');
    const [a, b] = ['uuid:l\u0000grant\u0000ASK-1', 'uuid:l\u0000grant\u0000ASK-2'];
    const opened: string[] = [];
    const openMarker = (file: string) => {
      if (opened.length === 1) throw Object.assign(new Error('fake-disk-error'), { code: 'EIO' });
      closeSync(openSync(file, 'wx'));
      opened.push(file);
    };
    expect(SP.spendOwnerLinesWhy(s.folder, [a, b], { ...opts, now: 1000, openMarker })).toBe('the spend record could not be written (EIO)');
    expect(opened).toEqual([join(s.folder, SP.SPENT_DIR, hashKey(a))]);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(a)))).toBe(false);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(b)))).toBe(false);
    expect(readFileSync(s.ledger, 'utf8')).toBe(before);
    expect(SP.settleOwnerSpends('deny')).toBe(1); // only the first-row spend above: the failed call added nothing
    // Nothing was spent: both keys still answer once.
    expect(SP.spendOwnerLinesWhy(s.folder, [a, b], { ...opts, now: 1100 })).toBe(true);
    expect(SP.spendOwnerLinesWhy(s.folder, [a], { ...opts, now: 1200 })).toBe(SP.SPENT_ALREADY);
    SP.settleOwnerSpends('allow');
  });

  it('a key with no time after a loss stops the whole call, and bad input gives no pass', () => {
    const s = store('m11-lost');
    expect(SP.spendOwnerLinesWhy(s.folder, ['uuid:x'], { atOf: () => 500, witness: s.witness, now: 1000 })).toBe(true);
    SP.settleOwnerSpends('allow');
    rmSync(join(s.folder, SP.SPENT_DIR), { recursive: true, force: true });
    const atOf = (k: string) => (k.startsWith('uuid:new') ? 2000 : NaN);
    expect(SP.spendOwnerLinesWhy(s.folder, ['uuid:new\u0000a', 'uuid:old\u0000b'], { atOf, witness: s.witness, now: 2100 })).toBe(SP.SPENT_ALREADY);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey('uuid:new\u0000a')))).toBe(false);
    expect(SP.spendOwnerLinesWhy(s.folder, ['uuid:new\u0000a'], { atOf, witness: s.witness, now: 2200 })).toBe(true);
    SP.settleOwnerSpends('allow');
    expect(SP.spendOwnerLinesWhy(s.folder, [], { witness: s.witness })).toBe('the owner line has no key');
    expect(SP.spendOwnerLinesWhy(s.folder, ['uuid:y', ''], { witness: s.witness })).toBe('the owner line has no key');
    expect(SP.spendOwnerLinesWhy('', ['uuid:y'], { witness: s.witness })).toBe('no data folder is known');
  });

  it('ownerAnswerOptions ownerSpend.all: all or none on the real caller, and a held call writes nothing', () => {
    const s = store('m11-caller');
    const transcript = join(s.root, 'session.jsonl');
    writeFileSync(transcript, `${ownerRow('l1', 'ja', Date.now())}\n`);
    const o = SP.ownerAnswerOptions(transcript, () => s.folder);
    const [a, b] = ['uuid:l1\u0000grant\u0000ASK-1', 'uuid:l1\u0000grant\u0000ASK-2'];
    expect(o.ownerSpend(b)).toBe(true);
    SP.settleOwnerSpends('allow');
    expect(o.ownerSpend.all([a, b])).toBe(SP.SPENT_ALREADY);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(a)))).toBe(false);
    SP.holdOwnerSpend(transcript);
    expect(o.ownerSpend.all([a])).toBe(true);
    expect(o.ownerSpend.all([a, b])).toBe(SP.SPENT_ALREADY);
    expect(existsSync(join(s.folder, SP.SPENT_DIR, hashKey(a)))).toBe(false);
    expect(SP.ownerAnswerOptions(notHeld(transcript), () => s.folder).ownerSpend.all([a])).toBe(true);
    SP.settleOwnerSpends('allow');
  });
});
