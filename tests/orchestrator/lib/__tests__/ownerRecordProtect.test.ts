// OWNER-RECORD-PROTECT-1: the spent owner-record store shows its own loss. A deleted, truncated, changed or redirected
// store never makes a used owner line count as fresh (fail closed), and a line said after the loss passes at once.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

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

  it('a store with no log and no witness yet (first use) keeps working as before', () => {
    const s = store('first');
    expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { witness: s.witness })).toBe(true);
    expect(SP.spendOwnerLineWhy(s.folder, 'uuid:a', { witness: s.witness })).toBe(SP.SPENT_ALREADY);
    // The default witness place (beside a data folder with no .git above it) works the same way.
    const d = store('default');
    expect(SP.spendOwnerLine(d.folder, 'uuid:b')).toBe(true);
    expect(SP.spendOwnerLine(d.folder, 'uuid:b')).toBe(false);
    expect(existsSync(SP.spentWitnessFile(d.folder))).toBe(true);
  });
});
