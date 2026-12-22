// =============================================================
// proofCadence.test.ts: lib/pushCheck.js, the proof note (CI-PROOF-CADENCE-1, FR-164).
//
// Locks: the note comes only above push.proofNoteCommits (100, 0 = off) unpushed commits since the newest green full run
// or recorded CI proof; a proven tip, a project with neither proof and an unreadable git give none; the text names the
// count, the two ways to a proof and the owner's push word. A stand-in git; the process smoke is in pulseHungFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PC = require('../../../../plugin/scripts/orchestrator/lib/pushCheck.js') as any;
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js') as any;
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-cadence-'));
  temporary.push(d);
  return d;
};

const FULL = 'npm run full';
const cfg = (push: Record<string, unknown> = {}, gates: Record<string, unknown> = { full: [FULL] }) => ({ remote: 'origin', baseBranch: 'main', gates, push });
/** Commit i, 0 the oldest unpushed one. */
const sha = (i: number) => i.toString(16).padStart(40, '0');

/** A linear history of n unpushed commits; `fail` names a git subcommand (or an args text) that fails. */
function gitWith(n: number, { fail = null }: { fail?: RegExp | null } = {}) {
  const calls: string[] = [];
  const git = (args: string[]) => {
    const text = args.join(' ');
    calls.push(text);
    if (fail?.test(text)) return null;
    if (args[0] === 'log') return Array.from({ length: n }, (_, k) => `${sha(n - 1 - k)} ${1_760_000_000 + (n - 1 - k)}`).join('\n');
    if (args[0] === 'rev-list' && args[1] === '--count') {
      const from = args[2].split('..')[0];
      return from === 'o/main' ? `${n}\n` : `${n - 1 - parseInt(from, 16)}\n`;
    }
    return null;
  };
  return { git, calls };
}

/** A data folder whose evidence store holds these full runs. */
function store(runs: { at: number; exit: number }[], c = cfg()) {
  const folder = tempDir();
  let s = GE.readStore(GE.storeFile(folder));
  for (const r of runs)
    s = GE.add(s, GE.entry({ sha: sha(r.at), setupHash: GE.setupHash(c.gates), kind: 'full', exit: r.exit, clean: true, gates: [FULL], failed: r.exit ? [FULL] : [], mainTree: true })) ?? s;
  GE.writeStore(GE.storeFile(folder), s);
  return folder;
}

const note = (o: Record<string, unknown>) => PC.proofNote({ from: 'o/main', to: 'main', cfg: cfg(), folder: tempDir(), ...o });

describe('push.proofNoteCommits', () => {
  it('is 100 when missing or invalid, and 0 turns the note off without a git call', () => {
    expect(PC.noteCommitsOf({})).toBe(100);
    expect(QC.STANDARD.push.proofNoteCommits).toBe(PC.DEFAULT_COMMITS);
    for (const bad of [-1, 2.5, '50', null]) expect(PC.noteCommitsOf(cfg({ proofNoteCommits: bad }))).toBe(100);
    expect(PC.noteCommitsOf(cfg({ proofNoteCommits: 7 }))).toBe(7);
    const g = gitWith(500);
    expect(note({ git: g.git, cfg: cfg({ proofNoteCommits: 0 }) })).toBeNull();
    expect(g.calls).toEqual([]);
  });

  it('setupProblems names a negative, fractional or non-number value, and accepts 0, a whole number and no value', () => {
    for (const bad of [-1, 2.5, '50', null])
      expect(PB.setupProblems({ proofNoteCommits: bad })).toEqual(['push.proofNoteCommits must be a whole number >= 0']);
    for (const good of [{}, { proofNoteCommits: 0 }, { proofNoteCommits: 250 }]) expect(PB.setupProblems(good)).toEqual([]);
  });
});

describe('proofNote', () => {
  it('nothing at the threshold (one git call), the note one commit above it', () => {
    const at = gitWith(100);
    expect(note({ git: at.git })).toBeNull();
    expect(at.calls).toHaveLength(1);
    expect(note({ git: gitWith(101).git })).toMatchObject({ count: 101, base: null, max: 100 });
  });

  it('counts from the newest green full run; a red one proves nothing', () => {
    // 300 commits: green at 50 and 120, red at 290. 179 commits came after 120.
    const folder = store([{ at: 50, exit: 0 }, { at: 120, exit: 0 }, { at: 290, exit: 1 }]);
    const n = note({ git: gitWith(300).git, folder });
    expect(n).toMatchObject({ count: 179, base: sha(120) });
    expect(n.line).toContain(sha(120).slice(0, 7));
    // Green 80 commits ago: under the threshold, so no note.
    expect(note({ git: gitWith(300).git, folder: store([{ at: 219, exit: 0 }]) })).toBeNull();
  });

  it('counts from a CI proof push-check recorded, read from the oldest unpushed commit on', () => {
    const row = (o: Record<string, unknown>) => JSON.stringify({ time: 't', event: 'gateLayer', layer: 'ciProof', source: 'push-check', ...o });
    const log = [row({ sha: sha(150) }), row({ sha: sha(299), layer: 'delta', reason: '"ciProof"' }), '{"layer":"ciProof" broken', ''].join('\n');
    const asked: unknown[] = [];
    const readLog = (from: number | null) => {
      asked.push(from);
      return log;
    };
    const on = cfg({ ciProof: true, ciProofWorkflows: ['CI'] });
    expect(note({ git: gitWith(300).git, readLog, cfg: on })).toMatchObject({ count: 149, base: sha(150) });
    expect(asked).toEqual([1_760_000_000_000]);
    const throws = () => {
      throw new Error('no log');
    };
    expect(note({ git: gitWith(300).git, readLog: throws, cfg: on })).toMatchObject({ count: 300, base: null });
  });

  it('with push.ciProof off the time log is not read: a ciProof row in it never hides the note', () => {
    const asked: unknown[] = [];
    const readLog = (from: number | null) => {
      asked.push(from);
      return JSON.stringify({ event: 'gateLayer', layer: 'ciProof', sha: sha(299) });
    };
    const n = note({ git: gitWith(300).git, readLog });
    expect(n).toMatchObject({ count: 300, base: null });
    expect(n.line).toContain('since the last green full run (');
    expect(asked).toEqual([]);
  });

  it('a proven tip gives no note, whoever read the proof', () => {
    expect(note({ git: gitWith(300).git, verdict: 'green' })).toBeNull();
    expect(note({ git: gitWith(300).git, folder: store([{ at: 299, exit: 0 }]) })).toBeNull();
    expect(note({ git: gitWith(300).git, verdict: 'red' })).toMatchObject({ count: 300 });
  });

  it('no full gate and no CI proof set up: no note; CI proof alone names only that way', () => {
    expect(note({ git: gitWith(300).git, cfg: cfg({}, {}) })).toBeNull();
    const n = note({ git: gitWith(300).git, cfg: cfg({ ciProof: true, ciProofWorkflows: ['CI'] }, {}) });
    expect(n.line).toContain('CI proof on a batch/ branch');
    expect(n.line).toContain('since the last CI proof (');
    expect(n.line).not.toContain('gates --full');
    // On with no workflow named, no CI run ever counts (gateEvidence.js ciProof): the same as not set up.
    expect(note({ git: gitWith(300).git, cfg: cfg({ ciProof: true }, {}) })).toBeNull();
  });

  it('with push.ciProof off (the default) or no workflow named, the line offers only the full run', () => {
    for (const push of [{}, { ciProofWorkflows: ['CI'] }, { ciProof: true, ciProofWorkflows: [' '] }]) {
      const { line } = note({ git: gitWith(300).git, cfg: cfg(push) });
      expect(line).toContain('gates --full');
      expect(line).not.toContain('batch/');
    }
  });

  it('git that fails: no note without the count, and a later failed read counts every commit, never none', () => {
    expect(note({ git: gitWith(300, { fail: /./ }).git })).toBeNull();
    const boom = () => {
      throw new Error('spawn failed');
    };
    expect(note({ git: boom })).toBeNull();
    const folder = store([{ at: 120, exit: 0 }]);
    expect(note({ git: gitWith(300, { fail: /^log/ }).git, folder })).toMatchObject({ count: 300, base: null });
    expect(note({ git: gitWith(300, { fail: /\^o\/main/ }).git, folder })).toMatchObject({ count: 300, base: sha(120) });
  });

  it('the line names the count, both proofs and the push word, on one line, and gives no push command', () => {
    const both = cfg({ ciProof: true, ciProofWorkflows: ['CI'] });
    const { line } = note({ git: gitWith(962).git, cfg: both, branch: 'main', cli: 'rs' });
    expect(line).toMatch(/^PROOF NOTE: 962 unpushed commits on main since the last green full run or CI proof \(none among them; /);
    expect(line).toContain('rs gates --full');
    expect(line).toContain("a CI proof on a batch/ branch, which still needs the owner's push word");
    expect(line).toContain('Nothing is blocked.');
    expect(line).not.toMatch(/\n|git push|\?/);
  });
});
