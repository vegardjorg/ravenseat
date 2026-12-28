// =============================================================
// prepushEvidence.test.ts: the pre-push record and the push verdict on it (lib/prepushEvidence.js, PREPUSH-1).
//
// Locks: with push.ciProof on and push.prepush set, a push is BLOCKED unless a green record of exactly the tip exists
// (in push mode owner only a red one blocks; else missing, red, timed out and another tip all block, each with the fix line); ciProof off adds nothing; push.prepush
// unset says "not set up" and blocks nothing. The record round-trips through the data folder; a broken file is no
// record. A dirty tree is read from git's porcelain output (tracked changes, renames, and untracked files only under the
// source folders, so a foreign untracked folder such as .codex-attachments/ does not block a run).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const PE = require('../../../../plugin/scripts/orchestrator/lib/prepushEvidence.js');

const TIP = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
// PUSH-DOCS-1: in push mode owner only a red run blocks (its own describe); the other modes keep the rule tested here.
const cfg = { push: { mode: 'threshold', ciProof: true, prepush: 'npm run prepush' } };
const rec = (o: object = {}) => ({ v: 1, sha: TIP, ok: true, exit: 0, timedOut: false, command: 'npm run prepush', sec: 90, ...o });

describe('verdict: ciProof on and push.prepush set', () => {
  it('a missing record blocks, with the fix line', () => {
    const v = PE.verdict({ cfg, evidence: null, sha: TIP });
    expect(v).toMatchObject({ state: 'missing', blocked: true });
    expect(v.text).toMatch(/run ravenseat prepush/);
  });

  it('a red record of the tip blocks', () => {
    const v = PE.verdict({ cfg, evidence: rec({ ok: false, exit: 1 }), sha: TIP });
    expect(v).toMatchObject({ state: 'red', blocked: true });
    expect(v.text).toMatch(/exit 1/);
  });

  it('a timed-out record blocks and says so', () => {
    const v = PE.verdict({ cfg, evidence: rec({ ok: false, exit: null, timedOut: true }), sha: TIP });
    expect(v).toMatchObject({ state: 'red', blocked: true });
    expect(v.text).toMatch(/timed out/);
  });

  it('a green record of another tip blocks', () => {
    const v = PE.verdict({ cfg, evidence: rec({ sha: OTHER }), sha: TIP });
    expect(v).toMatchObject({ state: 'stale', blocked: true });
    expect(v.text).toMatch(/run ravenseat prepush/);
  });

  it('a green record of exactly the tip passes', () => {
    expect(PE.verdict({ cfg, evidence: rec(), sha: TIP })).toMatchObject({ state: 'green', blocked: false });
  });

  it('AUD-B2-1 (7a): a green record of the tip made with another push.prepush command, or with none, blocks', () => {
    const old = PE.verdict({ cfg, evidence: rec({ command: 'npm run old-prepush' }), sha: TIP });
    expect(old).toMatchObject({ state: 'stale', blocked: true });
    expect(old.text).toMatch(/npm run old-prepush.*run ravenseat prepush/);
    // a red run of another command is stale too (the run to fix is the configured one)
    expect(PE.verdict({ cfg, evidence: rec({ command: 'npm run old-prepush', ok: false, exit: 1 }), sha: TIP })).toMatchObject({ state: 'stale', blocked: true });
    for (const command of [null, undefined, ''])
      expect(PE.verdict({ cfg, evidence: rec({ command }), sha: TIP })).toMatchObject({ state: 'stale', blocked: true });
    // the configured command is compared trimmed, as commandOf reads it
    expect(PE.verdict({ cfg: { push: { ...cfg.push, prepush: '  npm run prepush ' } }, evidence: rec(), sha: TIP }).state).toBe('green');
  });
});

describe('PUSH-DOCS-1: push mode owner, where the word of the owner decides', () => {
  // No push.mode is owner (the default), so both forms are the same.
  for (const [name, push] of [['owner', { ...cfg.push, mode: 'owner' }], ['the default', { ciProof: true, prepush: 'npm run prepush' }]] as const)
    it(`${name}: a missing or old run is said and blocks nothing, a red one blocks, and an agent keeps the rule`, () => {
      const old = { missing: null, stale: rec({ sha: OTHER }) };
      for (const [state, evidence] of Object.entries(old)) {
        const v = PE.verdict({ cfg: { push }, evidence, sha: TIP });
        expect(v).toMatchObject({ state, blocked: false });
        expect(v.text).toMatch(/run ravenseat prepush/);
        expect(PE.verdict({ cfg: { push }, evidence, sha: TIP, agent: true })).toMatchObject({ state, blocked: true });
      }
      expect(PE.verdict({ cfg: { push }, evidence: rec({ command: 'npm run old-prepush' }), sha: TIP })).toMatchObject({ state: 'stale', blocked: false });
      expect(PE.verdict({ cfg: { push }, evidence: rec({ ok: false, exit: 1 }), sha: TIP })).toMatchObject({ state: 'red', blocked: true });
      // A red run holds also while the tip has no full or CI proof; for an agent that proof is the one next step.
      const proof = { verdict: 'missing', proof: null };
      expect(PE.verdict({ cfg: { push }, evidence: rec({ ok: false, exit: 1 }), sha: TIP, proof })).toMatchObject({ state: 'red', blocked: true });
      expect(PE.verdict({ cfg: { push }, evidence: null, sha: TIP, proof, agent: true })).toMatchObject({ state: 'after-proof', blocked: false });
    });
  it('only docs since a commit CI proved: covered, with that commit named', () => {
    const v = PE.verdict({ cfg, evidence: null, sha: TIP, proof: { verdict: 'green', proof: 'ci', docsOnly: true, base: OTHER } });
    expect(v).toEqual({ state: 'covered', blocked: false, text: 'pre-push: covered by the green CI run on bbbbbbbb, only docs since' });
  });
});

describe('verdict with the push proof (CIPROOF-PREPUSH-1: one proof per tip)', () => {
  it('a green full, delta or CI proof covers the pre-push run, also with a missing or red record', () => {
    const words: Record<string, string> = { full: 'green full run', delta: 'green delta proof', ci: 'green CI run' };
    for (const proof of ['full', 'delta', 'ci'])
      for (const evidence of [null, rec({ ok: false, exit: 1 }), rec({ sha: OTHER })]) {
        const v = PE.verdict({ cfg, evidence, sha: TIP, proof: { verdict: 'green', proof } });
        expect(v).toMatchObject({ state: 'covered', blocked: false });
        expect(v.text).toContain(words[proof]);
      }
  });
  it('a missing or red full/CI proof: the pre-push run never blocks beside it (that proof is the next step)', () => {
    for (const verdict of ['missing', 'red']) expect(PE.verdict({ cfg, evidence: null, sha: TIP, proof: { verdict, proof: null } })).toMatchObject({ state: 'after-proof', blocked: false });
  });
  // PUSH-HOLDS-CUT-2: push.fullGateAsk is retired. The proof itself blocks when it is missing (a required pre-push run) or
  // red (always), so the record defers to it there, and only there (the pushBatch tests hold the block itself).
  it('a retired push.fullGateAsk changes nothing; with prepushRequired off only a red proof is the next step', () => {
    const old = { push: { ...cfg.push, fullGateAsk: false } };
    for (const verdict of ['missing', 'red']) expect(PE.verdict({ cfg: old, evidence: null, sha: TIP, proof: { verdict, proof: null } })).toMatchObject({ state: 'after-proof', blocked: false });
    const free = { push: { ...cfg.push, prepushRequired: false } };
    expect(PE.verdict({ cfg: free, evidence: null, sha: TIP, proof: { verdict: 'missing', proof: null } })).toMatchObject({ state: 'not-required', blocked: false });
    expect(PE.verdict({ cfg: free, evidence: null, sha: TIP, proof: { verdict: 'red', proof: null } })).toMatchObject({ state: 'after-proof', blocked: false });
  });
  it('gates off keeps the old rule, and without a proof the record decides as before', () => {
    expect(PE.verdict({ cfg, evidence: null, sha: TIP, proof: { verdict: 'off', proof: null } })).toMatchObject({ state: 'missing', blocked: true });
    expect(PE.verdict({ cfg, evidence: null, sha: TIP, proof: null })).toMatchObject({ state: 'missing', blocked: true });
    // ciProof off: nothing, whatever the proof.
    expect(PE.verdict({ cfg: { push: { prepush: 'x' } }, evidence: null, sha: TIP, proof: { verdict: 'missing' } }).state).toBe('off');
  });
});

describe('verdict: off and not set up', () => {
  it('ciProof off adds nothing (the local full gate is the proof)', () => {
    expect(PE.verdict({ cfg: { push: { prepush: 'x' } }, evidence: null, sha: TIP })).toEqual({ state: 'off', blocked: false, text: null });
  });

  it('push.prepush unset says not set up and blocks nothing', () => {
    const v = PE.verdict({ cfg: { push: { ciProof: true } }, evidence: null, sha: TIP });
    expect(v).toMatchObject({ state: 'not-set-up', blocked: false });
    expect(v.text).toMatch(/^pre-push: not set up/);
  });

  it('push.prepushRequired off (the owner switch) blocks nothing, missing or red, and shows the last result', () => {
    const off = { push: { ...cfg.push, prepushRequired: false } };
    expect(PE.verdict({ cfg: off, evidence: null, sha: TIP })).toMatchObject({ state: 'not-required', blocked: false });
    const red = PE.verdict({ cfg: off, evidence: rec({ ok: false, exit: 1, sha: OTHER }), sha: TIP });
    expect(red).toMatchObject({ state: 'not-required', blocked: false });
    expect(red.text).toMatch(/last run red on bbbbbbbb/);
    expect(PE.blockedTexts({ cfg: off, folder: os.tmpdir(), sha: TIP })).toEqual([]);
    // true or unset keeps the block
    expect(PE.verdict({ cfg: { push: { ...cfg.push, prepushRequired: true } }, evidence: null, sha: TIP }).blocked).toBe(true);
  });
});

describe('the record in the data folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-prepush-ev-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('write then check: green at the tip passes, blockedTexts is empty; at another tip it blocks', () => {
    PE.write(dir, { sha: TIP, ok: true, exit: 0, command: 'npm run prepush', sec: 12 });
    expect(PE.read(dir)).toMatchObject({ v: 1, sha: TIP, ok: true });
    expect(PE.blockedTexts({ cfg, folder: dir, sha: TIP })).toEqual([]);
    expect(PE.blockedTexts({ cfg, folder: dir, sha: OTHER })).toHaveLength(1);
  });

  it('a broken or foreign file is no record', () => {
    fs.writeFileSync(PE.fileIn(dir), '{ not json');
    expect(PE.read(dir)).toBeNull();
    fs.writeFileSync(PE.fileIn(dir), JSON.stringify({ sha: TIP, ok: true }));
    expect(PE.read(dir)).toBeNull();
    expect(PE.check({ cfg, folder: dir, sha: TIP }).state).toBe('missing');
  });

  it('PUSH-DOCS-1: a record that is there and cannot be read holds in every push mode; no record holds nothing in mode owner', () => {
    const owner = { push: { ...cfg.push, mode: 'owner' } };
    for (const text of ['{ not json', JSON.stringify({ sha: TIP, ok: true })]) {
      fs.writeFileSync(PE.fileIn(dir), text);
      for (const c of [owner, { push: { ...cfg.push, mode: 'threshold' } }]) {
        const v = PE.check({ cfg: c, folder: dir, sha: TIP });
        expect(v).toMatchObject({ state: 'missing', blocked: true });
        expect(v.text).toContain('could not be read, so a red run may be hidden');
      }
    }
    // A file the disk refuses is there too; a green proof of the tip covers it, as it covers a red run.
    const denied = { fs: { readFileSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }, statSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } } };
    expect(PE.check({ cfg: owner, folder: dir, sha: TIP }, denied).blocked).toBe(true);
    expect(PE.check({ cfg: owner, folder: dir, sha: TIP, proof: { verdict: 'green', proof: 'ci' } }, denied).blocked).toBe(false);
    fs.rmSync(PE.fileIn(dir));
    expect(PE.check({ cfg: owner, folder: dir, sha: TIP })).toMatchObject({ state: 'missing', blocked: false });
  });
});

describe('config values', () => {
  it('the time limit defaults to 600 s and takes a positive push.prepushTimeoutSec', () => {
    expect(PE.timeoutSecOf({})).toBe(600);
    expect(PE.timeoutSecOf({ push: { prepushTimeoutSec: 120 } })).toBe(120);
    expect(PE.timeoutSecOf({ push: { prepushTimeoutSec: -1 } })).toBe(600);
    expect(PE.commandOf({ push: { prepush: '  ' } })).toBeNull();
  });
});

describe('dirty tree (git status --porcelain --untracked-files=all)', () => {
  it('names tracked changes, untracked files and the new side of a rename; a clean tree is empty', () => {
    expect(PE.dirtyPaths('')).toEqual([]);
    expect(PE.dirtyPaths(' M scripts/a.mjs\n?? tests/new.test.ts\nR  old.js -> new.js\n')).toEqual(['scripts/a.mjs', 'tests/new.test.ts', 'new.js']);
  });

  it('an untracked file outside the source folders (an attachments folder, a run artifact) does not count; a tracked change anywhere does', () => {
    const out = '?? .codex-attachments/a.png\n?? coverage/index.html\n?? notes.md\n?? plugin/x.js\n?? src/y.ts\n M README.md\r\n';
    expect(PE.dirtyPaths(out)).toEqual(['plugin/x.js', 'src/y.ts', 'README.md']);
    expect(PE.dirtyPaths('?? docs/a.md\n', { sourceDirs: ['docs'] })).toEqual(['docs/a.md']);
    expect(PE.SOURCE_DIRS).toEqual(expect.arrayContaining(['plugin', 'scripts', 'tests']));
  });

  it('KS-S23: untracked files under bench/, eslint-rules/, hooks/, demo/ and a root config count; notes.md and .codex-attachments/ do not', () => {
    const counted = ['bench/x.bench.ts', 'eslint-rules/no-x.js', 'hooks/pre-x.mjs', 'demo/seed.mjs', 'vitest.workspace.ts', 'package.json', 'tsconfig.build.json', 'eslint.config.mjs', '.env.local'];
    const skipped = ['notes.md', '.codex-attachments/a.png', 'package-notes.md', 'eslint-report.json', '.envrc'];
    const out = [...counted, ...skipped].map((f) => `?? ${f}`).join('\n');
    expect(PE.dirtyPaths(out)).toEqual(counted);
  });

  it('AUD-B2-1 (7b): a change to a 1-character root file counts (porcelain read by position, not trimmed length)', () => {
    expect(PE.dirtyPaths(' M a\n')).toEqual(['a']);
    expect(PE.dirtyPaths('M  b\r\n D c\n?? d\n')).toEqual(['b', 'c']);
    expect(PE.dirtyPaths('   \n\n')).toEqual([]);
  });

  it('the line names at most five files and the way out', () => {
    const line = PE.dirtyLine(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(line).toMatch(/7 uncommitted or untracked/);
    expect(line).toMatch(/and 2 more/);
    expect(line).toMatch(/commit or remove them first/);
  });
});
