// =============================================================
// ratchetMerge.test.ts: RATCHET-MERGE-1. Two branches that each tighten the same ratchet baseline merge without a
// conflict and keep both tightenings; nothing is ever loosened by the merge. Pure logic (lib/ratchetMerge.js), no git.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RM = require('../../../../plugin/scripts/orchestrator/lib/ratchetMerge.js');

const about = 'SEED-QUEUE-2 ratchet: raw queue.json writes allowed per test file. Only shrinks.';
const text = (files: Record<string, unknown>, extra: Record<string, unknown> = {}) => `${JSON.stringify({ about, files, ...extra }, null, 2)}\n`;
/** The canonical baseline text (FRICTION-SMALL-1 round 2: the tip must be in this form). */
const canon = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const merged = (b: string, o: string, t: string) => {
  const r = RM.mergeRatchet(b, o, t);
  expect(r.ok, r.reason).toBe(true);
  return JSON.parse(r.text);
};

// The shape of rawQueueSeed.baseline.json, where PRECHECK-GUARDS-1, SEED-QUEUE-4 and SEED-QUEUE-5 met on 14.12.
const BASE = { 'a/queueBaseGate.test.ts': 2, 'a/queueClient.test.ts': 1, 'a/queueDecide.test.ts': 7, 'a/runOnce.test.ts': 1 };

describe('ratchet baseline files are recognised', () => {
  it('*.baseline.json anywhere, nothing else', () => {
    expect(RM.isRatchetBaseline('tests/orchestrator/__tests__/redteam/rawQueueSeed.baseline.json')).toBe(true);
    expect(RM.isRatchetBaseline('x\\y\\e2eFiles.baseline.json')).toBe(true);
    expect(RM.isRatchetBaseline('queue.config.json')).toBe(false);
    expect(RM.isRatchetBaseline('plugin/locales/en.json')).toBe(false);
    expect(RM.isRatchetBaseline('baseline.json.bak')).toBe(false);
  });
});

describe('two tightenings of one baseline merge into both (RATCHET-MERGE-1)', () => {
  it('neighbouring entries tightened on each side (the conflict git gives) keep both', () => {
    const ours = text({ ...BASE, 'a/queueBaseGate.test.ts': 1 });
    const { 'a/queueClient.test.ts': _gone, ...rest } = BASE;
    const theirs = text(rest);
    expect(merged(text(BASE), ours, theirs).files).toEqual({ 'a/queueBaseGate.test.ts': 1, 'a/queueDecide.test.ts': 7, 'a/runOnce.test.ts': 1 });
  });

  it('the same entry lowered on both sides keeps the stricter value', () => {
    const r = merged(text(BASE), text({ ...BASE, 'a/queueDecide.test.ts': 6 }), text({ ...BASE, 'a/queueDecide.test.ts': 5 }));
    expect(r.files['a/queueDecide.test.ts']).toBe(5);
  });

  it('an entry removed on one side stays removed when the other side lowered it', () => {
    const { 'a/queueDecide.test.ts': _gone, ...rest } = BASE;
    const r = merged(text(BASE), text(rest), text({ ...BASE, 'a/queueDecide.test.ts': 3 }));
    expect(r.files).not.toHaveProperty('a/queueDecide.test.ts');
  });

  it('never loosens: no merged value is above what either side allowed', () => {
    const ours = { ...BASE, 'a/queueBaseGate.test.ts': 1, 'a/queueDecide.test.ts': 6 };
    const theirs = { ...BASE, 'a/runOnce.test.ts': 0, 'a/queueDecide.test.ts': 4 };
    const r = merged(text(BASE), text(ours), text(theirs)).files;
    for (const [k, v] of Object.entries(r)) expect(v as number).toBeLessThanOrEqual(Math.min(ours[k as keyof typeof ours], theirs[k as keyof typeof theirs]));
  });

  it('an entry a side added (a new file with its own count) is kept', () => {
    const r = merged(text(BASE), text({ ...BASE, 'a/new.test.ts': 1 }), text({ ...BASE, 'a/runOnce.test.ts': 0 }));
    expect(r.files['a/new.test.ts']).toBe(1);
    expect(r.files['a/runOnce.test.ts']).toBe(0);
    expect(r.about).toBe(about);
  });

  it('a total max: a raise with a reason and a lowering are both applied, and both reasons kept', () => {
    const base = { about: 'E2E-RATCHET-1', max: 370, reasons: [{ file: 'a.e2e.ts', reason: 'one' }] };
    const ours = { ...base, max: 369 };
    const theirs = { ...base, max: 371, reasons: [...base.reasons, { file: 'b.e2e.ts', reason: 'two' }] };
    const r = merged(JSON.stringify(base), JSON.stringify(ours), JSON.stringify(theirs));
    expect(r.max).toBe(370);
    expect(r.reasons.map((x: { file: string }) => x.file)).toEqual(['a.e2e.ts', 'b.e2e.ts']);
    expect(merged(JSON.stringify(base), JSON.stringify({ ...base, max: 368 }), JSON.stringify(ours)).max).toBe(368);
  });

  describe('two raises of a total max from one start (PL-FINDING-537)', () => {
    type Entry = { file: string; reason: string };
    const one = { file: 'a.e2e.ts', reason: 'one' };
    const two = { file: 'b.e2e.ts', reason: 'two' };
    const three = { file: 'c.e2e.ts', reason: 'three' };
    const side = (max: number, ...reasons: Entry[]) => canon({ about: 'E2E-RATCHET-1', max, reasons: [one, ...reasons] });
    const both = (o: string, t: string) => {
      const r = merged(side(370), o, t);
      return [r.max, r.reasons.map((x: Entry) => x.file)];
    };

    it('each with a reason of its own: both count, and the second is a raise over main', () => {
      expect(both(side(371, two), side(371, three))).toEqual([372, ['a.e2e.ts', 'b.e2e.ts', 'c.e2e.ts']]);
      expect(RM.raisesOverMain(side(370), side(371, two), side(371, three))).toEqual(['max: 371 -> 372']);
    });

    it('the same raise on both sides counts once, also with its reason in other words or beside a raise of its own', () => {
      expect(both(side(371, two), side(371, two))).toEqual([371, ['a.e2e.ts', 'b.e2e.ts']]);
      expect(both(side(371, two), side(371, { ...two, reason: 'said again' }))[0]).toBe(371);
      expect(both(side(372, two, three), side(371, two))).toEqual([372, ['a.e2e.ts', 'b.e2e.ts', 'c.e2e.ts']]);
      const four = { file: 'd.e2e.ts', reason: 'four' };
      expect(both(side(372, two, three), side(372, two, four))[0]).toBe(373);
    });

    it('a raise with no reason of its own is read as the same one, as before', () => {
      expect(both(side(371, two), side(371))[0]).toBe(371);
      expect(both(side(371), side(371))[0]).toBe(371);
    });
  });

  it('entries with a count and a reason (renameAllowed) merge per field', () => {
    const base = { files: { 'x.js': { count: 3, why: 'w' }, 'y.js': { count: 1, why: 'v' } } };
    const ours = { files: { 'x.js': { count: 2, why: 'w' }, 'y.js': { count: 1, why: 'v' } } };
    const theirs = { files: { 'x.js': { count: 3, why: 'w' } } };
    expect(merged(JSON.stringify(base), JSON.stringify(ours), JSON.stringify(theirs))).toEqual({ files: { 'x.js': { count: 2, why: 'w' } } });
  });

  it('keeps CRLF line ends when the base branch has them', () => {
    const r = RM.mergeRatchet(text(BASE), text({ ...BASE, 'a/runOnce.test.ts': 0 }).replace(/\n/g, '\r\n'), text({ ...BASE, 'a/queueDecide.test.ts': 6 }));
    expect(r.text).toMatch(/\r\n/);
    expect(r.text).not.toMatch(/[^\r]\n/);
  });
});

describe('what stays a conflict by hand', () => {
  it('a text both sides changed differently, a key both added with different counts, a side that does not parse', () => {
    expect(RM.mergeRatchet(text(BASE), JSON.stringify({ about: 'one', files: BASE }), JSON.stringify({ about: 'two', files: BASE })).ok).toBe(false);
    expect(RM.mergeRatchet(text(BASE), text({ ...BASE, 'n.ts': 1 }), text({ ...BASE, 'n.ts': 2 })).ok).toBe(false);
    const bad = RM.mergeRatchet(text(BASE), '{ "files": ', text(BASE));
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/does not parse/);
  });
});

// ---- FRICTION-SMALL-1: the merge checks a granted baseline; a lowered count passes, a raised one stops for the owner ----
describe('ratchetRaises and raisedBaselines (the counts a branch raises)', () => {
  it("the stop asks for the owner's yes and names the flag that carries it", () => {
    const t = RM.raisedBaselinesText('queue/A-1', [{ path: 'x.baseline.json', raises: ['max: 1 -> 2'] }]);
    expect(t).toMatch(/ask the owner in chat, and on a yes merge with --allow-guard --owner-said "<the owner's line>"/);
    expect(t).toMatch(/Nothing was merged\.$/);
  });


  it('a lowered count, a removed entry and a changed reason text raise nothing', () => {
    const lower = { ...BASE, 'a/queueDecide.test.ts': 5 };
    delete (lower as Record<string, number>)['a/runOnce.test.ts'];
    expect(RM.ratchetRaises(text(BASE), text(lower))).toEqual([]);
    expect(RM.ratchetRaises(text({ f: { count: 2, why: 'x' } }), text({ f: { count: 1, why: 'y, reworded' } }))).toEqual([]);
    expect(RM.ratchetRaises(canon({ max: 10, reasons: [] }), canon({ max: 9, reasons: [{ file: 'a', reason: 'b' }] }))).toEqual([]);
  });

  it('a raised count, a new counted entry and a raised max are each named', () => {
    const r = RM.ratchetRaises(text(BASE), text({ ...BASE, 'a/queueClient.test.ts': 2, 'a/new.test.ts': 1 }));
    expect(r).toEqual(['files.a/queueClient.test.ts: 1 -> 2', 'files.a/new.test.ts: added (1)']);
    expect(RM.ratchetRaises(canon({ max: 10 }), canon({ max: 11 }))).toEqual(['max: 10 -> 11']);
    expect(RM.ratchetRaises(text({ f: { count: 1 } }), text({ f: { count: 3 } }))).toEqual(['files.f.count: 1 -> 3']);
  });

  it('a new or deleted baseline raises nothing; a tip that does not parse is a stop (fail closed)', () => {
    expect(RM.ratchetRaises(null, text(BASE))).toEqual([]);
    expect(RM.ratchetRaises(text(BASE), null)).toEqual([]);
    expect(RM.ratchetRaises(text(BASE), '{ "files": ')[0]).toMatch(/does not parse/);
  });

  // Fix round 1 (security M1, the class): pass only what is provably lower or equal; everything else fails closed.
  it('EXPLOIT: a count replaced by text ("n/a") stops, as do null, an object and a list in its place', () => {
    const hermetic = (v: unknown) => canon({ about: 'x', files: { '__tests__/x.test.ts': v } });
    expect(RM.ratchetRaises(hermetic(2), hermetic('n/a'))).toEqual(['files.__tests__/x.test.ts: was the count 2, is now text']);
    expect(RM.ratchetRaises(hermetic(2), hermetic(null))[0]).toMatch(/was the count 2, is now null/);
    expect(RM.ratchetRaises(hermetic(2), hermetic({ count: 1 }))[0]).toMatch(/was the count 2, is now an object/);
    expect(RM.ratchetRaises(hermetic(2), hermetic([1]))[0]).toMatch(/was the count 2, is now a list/);
    // An entry with counts that became text, and the whole counted map replaced.
    expect(RM.ratchetRaises(text({ f: { count: 1, why: 'x' } }), text({ f: 'none' }))[0]).toMatch(/files\.f: was an entry with counts, is now text/);
    expect(RM.ratchetRaises(text(BASE), canon({ about, files: 'all' }))[0]).toMatch(/^files: was an entry with counts, is now text/);
  });

  it('a new entry without a count in a counted map stops; a new reason in a text list passes', () => {
    expect(RM.ratchetRaises(text(BASE), text({ ...BASE, 'a/new.test.ts': 'n/a' }))).toEqual([
      'files.a/new.test.ts: a new entry without a count (text) in a counted map',
    ]);
    expect(RM.ratchetRaises(text({ f: { count: 1 } }), text({ f: { count: 1 }, g: { why: 'x' } }))[0]).toMatch(/files\.g: a new entry without a count \(an object\)/);
  });

  it('a rename (the same count under a new key) stops', () => {
    expect(RM.ratchetRaises(text({ 'a/old.test.ts': 2 }), text({ 'a/new.test.ts': 2 }))).toEqual(['files.a/new.test.ts: added (2)']);
  });

  it('a list of { file, n } items is matched by key, so a moved item is no escape; unmatched items stop', () => {
    const items = (l: unknown[]) => canon({ items: l });
    const b = items([{ file: 'a', n: 1 }, { file: 'b', n: 5 }]);
    // Reordered and lowered: passes (matched by file, not by index).
    expect(RM.ratchetRaises(b, items([{ file: 'b', n: 4 }, { file: 'a', n: 1 }]))).toEqual([]);
    // Reordered so that index 0 holds a lower number but a's count went up: caught by key.
    expect(RM.ratchetRaises(b, items([{ file: 'b', n: 1 }, { file: 'a', n: 2 }]))).toEqual(['items[file=a].n: 1 -> 2']);
    // Items without a unique key cannot be matched: fail closed.
    expect(RM.ratchetRaises(items([{ n: 1 }, { n: 5 }]), items([{ n: 5 }, { n: 1 }]))[0]).toMatch(/cannot be matched/);
    expect(RM.ratchetRaises(b, items([{ file: 'a', n: 1 }, { file: 'a', n: 0 }]))[0]).toMatch(/cannot be matched/);
    // A plain number list is compared by position: a reorder that raises a position stops.
    expect(RM.ratchetRaises(items([3, 1]), items([1, 3]))).toEqual(['items[1]: 1 -> 3']);
    expect(RM.ratchetRaises(items([3, 1]), items([2, 1]))).toEqual([]);
  });

  // Round 2 (owner design 17.12): the tip must be the canonical text, JSON.stringify(value, null, 2) plus a newline.
  it('EXPLOIT M2: duplicate keys that hide a raise stop (the parsed value would look lowered)', () => {
    const dup = `{\n  "about": "x",\n  "files": {\n    "a.test.ts": 9,\n    "a.test.ts": 1\n  }\n}\n`;
    expect(RM.ratchetRaises(canon({ about: 'x', files: { 'a.test.ts': 2 } }), dup)).toEqual([expect.stringMatching(/^baseline not in canonical form/)]);
  });

  it('CRLF, a BOM, other spacing and trailing text stop as not canonical; the canonical text passes', () => {
    const v = { about: 'x', files: { 'a.test.ts': 1 } };
    const b = canon({ about: 'x', files: { 'a.test.ts': 2 } });
    expect(RM.ratchetRaises(b, canon(v).replace(/\n/g, '\r\n'))).toEqual(['baseline not in canonical form (CRLF line ends)']);
    expect(RM.ratchetRaises(b, String.fromCharCode(0xfeff) + canon(v))).toEqual(['baseline not in canonical form (a BOM)']);
    expect(RM.ratchetRaises(b, JSON.stringify(v))[0]).toMatch(/^baseline not in canonical form \(not JSON\.stringify/);
    expect(RM.ratchetRaises(b, `${canon(v)}\n`)[0]).toMatch(/^baseline not in canonical form/);
    expect(RM.ratchetRaises(b, canon(v))).toEqual([]);
    expect(RM.canonicalProblem(canon(v))).toBeNull();
  });

  it('a base with a BOM is parsed without it (the tip decides)', () => {
    expect(RM.ratchetRaises(String.fromCharCode(0xfeff) + canon({ max: 5 }), canon({ max: 4 }))).toEqual([]);
  });

  it('a non-finite count (1e999) stops; a non-object root is compared too', () => {
    // 1e999 parses as Infinity: not canonical (stringify writes null), and no number it could be proved lower than.
    expect(RM.ratchetRaises(canon({ max: 5 }), '{\n  "max": 1e999\n}\n')[0]).toMatch(/^baseline not in canonical form/);
    expect(RM.ratchetRaises(canon(5), canon(6))).toEqual(['(the file): 5 -> 6']);
    expect(RM.ratchetRaises(canon(5), canon(4))).toEqual([]);
    expect(RM.ratchetRaises(canon({ max: 5 }), canon([5]))).toEqual(['(the file): was an entry with counts, is now a list']);
  });

  /**
   * The repo's baselines under tests/ and scripts/ (relative, with /). Skips node_modules and every dot folder: the
   * untracked copies (scripts/.queue/clean-gate/<run>/..., .claude/worktrees) all sit under one, and the repo keeps no
   * tracked baseline there. A file walk, not git ls-files, so this unit file starts no process.
   */
  const repoBaselines = (root: string): string[] => {
    const out: string[] = [];
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) {
          if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(r);
        } else if (RM.isRatchetBaseline(r)) out.push(r);
      }
    };
    for (const d of ['tests', 'scripts']) if (fs.existsSync(path.join(root, d))) walk(d);
    return out.sort();
  };

  it('the repo baseline list skips untracked copies in dot folders (clean-gate runs) and node_modules', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'ratchet-repo-'));
    try {
      const put = (rel: string, body: string) => {
        fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
        fs.writeFileSync(path.join(tmp, rel), body);
      };
      put('tests/guards/a.baseline.json', canon({ max: 1 }));
      put('scripts/b.Baseline.JSON', canon({ max: 1 }));
      put('scripts/.queue/clean-gate/run1/tests/x/renameAllowed.baseline.json', '{ "files": { "a": { "count": 1 } } }\n');
      put('tests/node_modules/p/c.baseline.json', '{}');
      expect(repoBaselines(tmp)).toEqual(['scripts/b.Baseline.JSON', 'tests/guards/a.baseline.json']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('every *.baseline.json in the repo is canonical, except the known hand-formatted one (reported as a WIRE item)', () => {
    // The committed blob is LF (the checkout may turn it into CRLF on Windows), so the check reads it with LF.
    const root = path.join(__dirname, '..', '..', '..', '..');
    const files = repoBaselines(root);
    expect(files.length).toBeGreaterThanOrEqual(5);
    const notCanonical = files.filter((f) => RM.canonicalProblem(fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')));
    // renameAllowed.baseline.json writes its entries on one line each; a branch that changes it must canonicalize it.
    const KNOWN = ['tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json'];
    expect(notCanonical.filter((f) => !KNOWN.includes(f))).toEqual([]);
  });

  it('raisedBaselines keeps only ratchet baselines that raise', () => {
    const entries = [
      { path: 'x/a.baseline.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 0 }) },
      { path: 'x/b.baseline.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 4 }) },
      { path: 'x/c.json', base: text(BASE), tip: text({ ...BASE, 'a/runOnce.test.ts': 4 }) },
    ];
    expect(RM.raisedBaselines(entries)).toEqual([{ path: 'x/b.baseline.json', raises: ['files.a/runOnce.test.ts: 1 -> 4'] }]);
  });
});

describe('checkBaselinesAtMerge (the merge step, with a fake git)', () => {
  const BL = 'tests/guards/x.baseline.json';
  /**
   * A fake git: the diff (name-status), the merge base and three versions of the baseline; `tipText` null = unreadable;
   * `mainText` (RATCHET-MAIN-1) is the current base tip's version (HEAD or refs/heads/main), default the fork's, null =
   * unreadable.
   */
  const fakeGit = (tipText: string | null, status = 'M', mainText: string | null = text(BASE)) => (...args: string[]) => {
    if (args[0] === 'diff') return { status: 0, stdout: `${status}\0${BL}\0M\0src/a.js\0` };
    if (args[0] === 'merge-base') return { status: 0, stdout: 'fork\n' };
    if (args[0] === 'show') {
      if (args[1] === `fork:${BL}`) return { status: 0, stdout: text(BASE) };
      if (args[1] === `HEAD:${BL}` || args[1] === `refs/heads/main:${BL}`) return mainText == null ? { status: 128, stdout: '' } : { status: 0, stdout: mainText };
      return tipText == null ? { status: 128, stdout: '' } : { status: 0, stdout: tipText };
    }
    return { status: 1, stdout: '' };
  };
  const quiet = () => {
    const err = console.error;
    const log = console.log;
    const lines: string[] = [];
    console.error = (s: string) => lines.push(s);
    console.log = (s: string) => lines.push(s);
    return { lines, restore: () => ((console.error = err), (console.log = log)) };
  };

  it('a lowered baseline passes: no stop, nothing printed', () => {
    const exits: number[] = [];
    const q = quiet();
    try {
      const r = RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 3 })), exit: (c: number) => exits.push(c) });
      expect(r).toEqual([]);
    } finally {
      q.restore();
    }
    expect(exits).toEqual([]);
    expect(q.lines).toEqual([]);
  });

  it('a raised count stops for the owner (exit 4) and names the count; --allow-guard prints it and logs the override', () => {
    const exits: number[] = [];
    const rows: object[] = [];
    const raised = text({ ...BASE, 'a/queueDecide.test.ts': 8 });
    const q = quiet();
    try {
      RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(raised), exit: (c: number) => exits.push(c) });
      RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 'tip', git: fakeGit(raised), allowGuard: true, log: (row: object) => rows.push(row), exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4]);
    expect(q.lines[0]).toMatch(/RATCHET BASELINE: queue\/X raises counts/);
    expect(q.lines[0]).toMatch(/files\.a\/queueDecide\.test\.ts: 7 -> 8/);
    expect(q.lines[0]).toMatch(/--allow-guard/);
    expect(q.lines[1]).toMatch(/OVERRIDDEN \(--allow-guard\)/);
    expect(rows).toEqual([
      expect.objectContaining({ event: 'guard-overridden', branch: 'queue/X', track: 'X', wave: 'queue', baselines: [BL] }),
    ]);
  });

  it('a failed override log write prints its error', () => {
    const q = quiet();
    try {
      RM.checkBaselinesAtMerge({
        branch: 'queue/X',
        tip: 'tip',
        git: fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 8 })),
        allowGuard: true,
        log: () => {
          throw new Error('disk full');
        },
      });
    } finally {
      q.restore();
    }
    expect(q.lines.some((l) => /could not log guard-overridden: disk full/.test(l))).toBe(true);
  });

  it('a branch without a baseline change passes', () => {
    const exits: number[] = [];
    const none = () => ({ status: 0, stdout: 'M\0src/a.js\0' });
    expect(RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: none, exit: (c: number) => exits.push(c) })).toEqual([]);
    expect(exits).toEqual([]);
  });

  // Round 2 (owner design 17.12), no moves: an added, deleted, renamed or copied baseline stops, whatever its content.
  it.each([
    ['a plain add (status A)', 'A', /added: a ratchet baseline is not added, deleted, renamed or copied/],
    ['a plain delete (status D)', 'D', /deleted: /],
    ['a type change (status T)', 'T', /type changed: /],
    // cicd-RV62 (review tests#3 L2): a status letter the step does not know stops too, named by its letter.
    ['an unmerged entry (status U)', 'U', /changed with git status U: /],
    ['an unknown status (X)', 'X', /changed with git status X: /],
  ])('%s stops with exit 4 even with content that would pass', (_label, status, reason) => {
    const exits: number[] = [];
    const q = quiet();
    let r: { path: string; raises: string[] }[] = [];
    try {
      r = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: fakeGit(text({ ...BASE, 'a/runOnce.test.ts': 0 }), status), exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4]);
    expect(r).toEqual([{ path: BL, raises: [expect.stringMatching(reason)] }]);
  });

  it('EXPLOIT M1: a case-only rename (D + A of X.baseline.json -> x.Baseline.JSON) stops on both sides', () => {
    const git = (...a: string[]) =>
      a[0] === 'diff' ? { status: 0, stdout: 'D\0tests/guards/X.baseline.json\0A\0tests/guards/x.Baseline.JSON\0' } : { status: 0, stdout: 'fork\n' };
    const exits: number[] = [];
    const q = quiet();
    let r: { path: string; raises: string[] }[] = [];
    try {
      r = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git, exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4]);
    expect(r.map((x) => x.path)).toEqual(['tests/guards/X.baseline.json', 'tests/guards/x.Baseline.JSON']);
    expect(RM.isRatchetBaseline('a/X.BASELINE.json')).toBe(true);
  });

  it('a base that is not canonical is only noted; the canonical tip decides', () => {
    const exits: number[] = [];
    const q = quiet();
    try {
      const git = (...a: string[]) => {
        if (a[0] === 'show' && a[1] === `fork:${BL}`) return { status: 0, stdout: JSON.stringify({ about, files: BASE }) };
        return fakeGit(text({ ...BASE, 'a/runOnce.test.ts': 0 }))(...a);
      };
      expect(RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git, exit: (c: number) => exits.push(c) })).toEqual([]);
    } finally {
      q.restore();
    }
    expect(exits).toEqual([]);
    expect(q.lines.join('\n')).toMatch(/NOTE tests\/guards\/x\.baseline\.json: the base version is not in canonical form/);
  });

  it('the git calls have a time limit by default (60 s), so a hung git stops the merge', () => {
    expect(RM.gitSpawnOptions('/repo')).toMatchObject({ cwd: '/repo', timeout: 60_000, encoding: 'utf8' });
    expect(RM.gitSpawnOptions('/repo', 5).timeout).toBe(5);
  });

  it('cicd-RV62: the default git spawns git with those options (the time limit is where the call is made)', () => {
    const calls: unknown[][] = [];
    const spawn = (...a: unknown[]) => {
      calls.push(a);
      return { status: 0, stdout: '' };
    };
    RM.defaultGit('/repo', 7, spawn)('diff', '--name-status');
    expect(calls).toEqual([['git', ['diff', '--name-status'], RM.gitSpawnOptions('/repo', 7)]]);
    RM.defaultGit('/repo', undefined, spawn)('show', 'x');
    expect((calls[1][2] as { timeout: number }).timeout).toBe(60_000);
  });

  it('cicd-RV62: a tip that is not in canonical form stops the merge step (exit 4) with the canonical-form reason', () => {
    const exits: number[] = [];
    const q = quiet();
    let r: { path: string; raises: string[] }[] = [];
    try {
      r = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: fakeGit(text({ ...BASE, 'a/runOnce.test.ts': 0 }).replace(/\n/g, '\r\n')), exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4]);
    expect(r).toEqual([{ path: BL, raises: ['baseline not in canonical form (CRLF line ends)'] }]);
  });

  it('fails closed: a diff git cannot give (error or time limit), a missing merge base, an unreadable tip, a tip that does not parse', () => {
    const exits: number[] = [];
    const q = quiet();
    const run = (git: (...a: string[]) => object) => RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git, exit: (c: number) => exits.push(c) });
    try {
      expect(run(() => ({ status: 128, stdout: '' }))[0].raises[0]).toMatch(/git diff HEAD\.\.\.t failed \(exit 128\)/);
      expect(run(() => ({ status: null, stdout: '', error: new Error('spawnSync git ETIMEDOUT') }))[0].raises[0]).toMatch(/ETIMEDOUT/);
      const noFork = (...a: string[]) => (a[0] === 'merge-base' ? { status: 1, stdout: '' } : fakeGit(text(BASE))(...a));
      expect(run(noFork)[0].raises[0]).toMatch(/git merge-base HEAD t failed/);
      expect(run(fakeGit(null))[0]).toEqual({ path: BL, raises: [expect.stringMatching(/git show t:tests\/guards\/x\.baseline\.json failed.*cannot prove/)] });
      expect(run(fakeGit('{ "files": '))[0].raises[0]).toMatch(/does not parse/);
    } finally {
      q.restore();
    }
    expect(exits).toEqual([4, 4, 4, 4, 4]);
  });

  it('AUD-B6-3: raises() is the non-exiting core: a raised baseline is reported, an unchanged or lowered one is not, nothing printed', () => {
    const q = quiet();
    let raised;
    let same;
    let lowered;
    let failed;
    try {
      raised = RM.raises({ tip: 'tip', base: 'refs/heads/main', git: fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 8 })) });
      same = RM.raises({ tip: 'tip', git: fakeGit(text(BASE)) });
      lowered = RM.raises({ tip: 'tip', git: fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 3 })) });
      failed = RM.raises({ tip: 'tip', git: () => ({ status: 128, stdout: '' }) });
    } finally {
      q.restore();
    }
    expect(raised).toEqual([{ path: BL, raises: [expect.stringMatching(/queueDecide/)] }]);
    expect(same).toEqual([]);
    expect(lowered).toEqual([]);
    // Fails closed as the merge step does: a diff git cannot give is a stop with the reason.
    expect(failed[0].raises[0]).toMatch(/git diff HEAD\.\.\.tip failed/);
    expect(q.lines).toEqual([]);
  });

  describe('the line at receive (cli/merge/receive.mjs baselineRaiseLine)', () => {
    const lineOf = async (git: (...a: string[]) => unknown, changedNames = [BL, 'src/a.js']) => {
      const { baselineRaiseLine } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
      return baselineRaiseLine('T-1', { tip: 'tip', base: 'refs/heads/main', changedNames, git } as never) as string | null;
    };

    it("a raised baseline gets one line that names it and the owner's yes; the merge still stops on it", async () => {
      const git = fakeGit(text({ ...BASE, 'a/queueDecide.test.ts': 8 }));
      const line = await lineOf(git);
      expect(line).toMatch(/^RATCHET BASELINE: T-1 /);
      expect(line).toContain(`${BL} (files.a/queueDecide.test.ts: 7 -> 8)`);
      expect(line).toContain("the owner's yes");
      expect(line).not.toContain('\n');
      const exits: number[] = [];
      const q = quiet();
      try {
        RM.checkBaselinesAtMerge({ branch: 'queue/T-1', tip: 'tip', git, exit: (c: number) => exits.push(c) });
      } finally {
        q.restore();
      }
      expect(exits).toEqual([4]);
    });

    it('a key with line breaks from the track stays on the one line', async () => {
      const LS = String.fromCharCode(0x2028); // the Unicode line separator
      const line = await lineOf(fakeGit(text({ ...BASE, [`x\nMerge (from Bash): y${LS}z`]: 1 })));
      expect(line).toContain('Merge (from Bash): y z');
      expect(['\n', '\r', LS].filter((c) => line?.includes(c))).toEqual([]);
    });

    it('no raise, or no baseline in the delivery: no line', async () => {
      expect(await lineOf(fakeGit(text(BASE)))).toBeNull();
      const never = () => {
        throw new Error('git was asked');
      };
      expect(await lineOf(never, ['src/a.js'])).toBeNull();
    });

    it('a baseline that cannot be read gives no line and never throws', async () => {
      expect(await lineOf(fakeGit(null))).toBeNull();
      expect(await lineOf(() => ({ status: 128, stdout: '' }))).toBeNull();
      const broken = () => {
        throw new Error('fake-git');
      };
      expect(await lineOf(broken)).toBeNull();
    });
  });

  // RATCHET-MAIN-1: the 17.12 case (e2eFiles max 361 -> 362, the owner-approved raise committed on main first).
  const E2E = { about: 'e2e files', max: 361, reasons: ['UXD-2'] };
  const onMain = canon({ ...E2E, max: 362, reasons: ['UXD-2', 'PPM-2'] });
  const e2eGit = (tipText: string, mainText: string | null) => (...a: string[]) => {
    if (a[0] === 'show' && a[1] === `fork:${BL}`) return { status: 0, stdout: canon(E2E) };
    return fakeGit(tipText, 'M', mainText)(...a);
  };

  it('RATCHET-MAIN-1: a raise main already carries (merged count <= main) merges without --allow-guard', () => {
    const exits: number[] = [];
    const q = quiet();
    let r: unknown;
    let batch: unknown;
    try {
      r = RM.checkBaselinesAtMerge({ branch: 'queue/X', tip: 't', git: e2eGit(onMain, onMain), exit: (c: number) => exits.push(c) });
      batch = RM.raises({ tip: 't', base: 'refs/heads/main', git: e2eGit(onMain, onMain) });
    } finally {
      q.restore();
    }
    expect(r).toEqual([]);
    expect(batch).toEqual([]);
    expect(exits).toEqual([]);
    // Pure: the same raise against the fork alone still names it, so main is what decides.
    expect(RM.ratchetRaises(canon(E2E), onMain)).toEqual(['max: 361 -> 362']);
    expect(RM.raisesOverMain(canon(E2E), onMain, onMain)).toEqual([]);
  });

  it('RATCHET-MAIN-1: a raise above main still stops; a lowered count still merges; no main text keeps the fork raise', () => {
    const exits: number[] = [];
    const q = quiet();
    let above: { path: string; raises: string[] }[] = [];
    let lowered: unknown;
    let noMain: { path: string; raises: string[] }[] = [];
    try {
      above = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: e2eGit(canon({ ...E2E, max: 363 }), onMain), exit: (c: number) => exits.push(c) });
      lowered = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: e2eGit(canon({ ...E2E, max: 360 }), onMain), exit: (c: number) => exits.push(c) });
      noMain = RM.checkBaselinesAtMerge({ branch: 'b', tip: 't', git: e2eGit(onMain, null), exit: (c: number) => exits.push(c) });
    } finally {
      q.restore();
    }
    // 361 -> 363 on the branch and 361 -> 362 on main land as 364 (both raises applied): above main's 362.
    expect(above).toEqual([{ path: BL, raises: ['max: 362 -> 364'] }]);
    expect(lowered).toEqual([]);
    expect(noMain).toEqual([{ path: BL, raises: ['max: 361 -> 362'] }]);
    expect(exits).toEqual([4, 4]);
    // A tip that is not canonical keeps its stop even when main carries the value.
    expect(RM.raisesOverMain(canon(E2E), onMain, onMain.replace(/\n/g, '\r\n'))).toEqual(['baseline not in canonical form (CRLF line ends)']);
  });

  // GUARD-RESTS-1 fix round 2 (reviewer-tests#2 M1): the fail-closed branches of raisesOverMain, pure.
  it('RATCHET-MAIN-1: a merge mergeRatchet cannot resolve keeps the branch raise (fails closed)', () => {
    const base = canon({ about: 'x', max: 361 });
    // Both sides changed the reason text differently: no three-way value, so main cannot excuse the raise.
    const main = canon({ about: 'main text', max: 362 });
    const tip = canon({ about: 'branch text', max: 362 });
    expect(RM.mergeRatchet(base, main, tip).ok).toBe(false);
    expect(RM.raisesOverMain(base, main, tip)).toEqual(['max: 361 -> 362']);
    // Both sides added the same key with different counts: the same.
    const addMain = canon({ about: 'x', max: 361, extra: 1 });
    const addTip = canon({ about: 'x', max: 361, extra: 2 });
    expect(RM.raisesOverMain(base, addMain, addTip)).toEqual(['extra: added (2)']);
  });

  it('RATCHET-MAIN-1: main carrying one raised key does not excuse a raise of another key', () => {
    const base = canon({ about: 'x', files: { 'a.ts': 1, 'b.ts': 1 } });
    const main = canon({ about: 'x', files: { 'a.ts': 2, 'b.ts': 1 } });
    const tip = canon({ about: 'x', files: { 'a.ts': 2, 'b.ts': 2 } });
    expect(RM.raisesOverMain(base, main, tip)).toEqual(['files.b.ts: 1 -> 2']);
    // The control: without the b.ts raise, the a.ts raise main carries is none.
    expect(RM.raisesOverMain(base, main, main)).toEqual([]);
  });
});
