// =============================================================
// hotFiles.test.ts: the hot file warning at receive (HOT-GROW-1, lib/hotFiles.js). A changed file over 1,500 lines
// with more than 30 commits in 14 days gets ONE warning line suggesting a split, never a stop. The limits are
// constants, not settings. Pure: git is a fake runner, no process starts here.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HF = require('../../../../plugin/scripts/orchestrator/lib/hotFiles.js');
const STANDARD = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD;

/** A fake git: `log` answers the name-only log, `show` the file text per path; every call is recorded. */
function fakeGit({ log = '', files = {} as Record<string, string>, fail = false } = {}) {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    if (fail) throw new Error('git is gone');
    if (args.includes('log')) return log;
    const spec = args.find((x) => x.includes(':')) ?? '';
    const p = spec.slice(spec.indexOf(':') + 1);
    return files[p] ?? null;
  };
  return { run, calls };
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
const logFor = (counts: Record<string, number>) =>
  Object.entries(counts)
    .flatMap(([f, n]) => Array.from({ length: n }, () => `${HF.MARK}\n${f}\n`))
    .join('');

describe('hotFiles: limits are constants (acceptance 2)', () => {
  it('has the owner limits as constants: 1,500 lines, 30 commits, 14 days', () => {
    expect(HF.LINES).toBe(1500);
    expect(HF.COMMITS).toBe(30);
    expect(HF.DAYS).toBe(14);
  });

  it('adds no setting: the standard config has no hotFiles key', () => {
    expect(STANDARD).not.toHaveProperty('hotFiles');
  });

  it('isHot needs both limits passed, strictly over', () => {
    expect(HF.isHot({ lines: 1501, commits: 31 })).toBe(true);
    expect(HF.isHot({ lines: 1500, commits: 31 })).toBe(false);
    expect(HF.isHot({ lines: 1501, commits: 30 })).toBe(false);
    expect(HF.isHot({ lines: null, commits: 99 })).toBe(false);
  });
});

describe('hotFiles: pure parts', () => {
  it('commitCounts counts each path once per commit, split on the mark (git prints no blank line between commits)', () => {
    const m = HF.MARK;
    const c = HF.commitCounts(`${m}\na.js\nb.js\n${m}\n${m}\na.js\r\nc.js\n`);
    expect(c.get('a.js')).toBe(2);
    expect(c.get('b.js')).toBe(1);
    expect(c.get('c.js')).toBe(1);
    expect(c.has(m)).toBe(false);
  });

  it('countLines counts a last line without a newline, and 0 for empty text', () => {
    expect(HF.countLines('')).toBe(0);
    expect(HF.countLines('a\nb')).toBe(2);
    expect(HF.countLines('a\nb\n')).toBe(2);
    expect(HF.countLines(null)).toBe(null);
  });

  it('conflictPaths reads the files merge-track lists to resolve by hand', () => {
    const out = [
      'Conflicts in 2 files.',
      '',
      'MUST BE RESOLVED BY HAND (the merge is left in place; git merge --abort undoes it):',
      '  src/a.js: both sides changed the same lines',
      '  src/b c.js: deleted on one side',
      '',
      'Next step',
    ].join('\n');
    expect(HF.conflictPaths(out)).toEqual(['src/a.js', 'src/b c.js']);
    expect(HF.conflictPaths('No conflicts.')).toEqual([]);
  });
});

describe('hotFiles: the receive line (acceptance 1)', () => {
  it('one warning line for a changed file over both limits, naming the split', () => {
    const big = 'plugin/scripts/orchestrator/cli/merge/receive.mjs';
    const git = fakeGit({ log: logFor({ [big]: 41, 'small.js': 50, 'cold.js': 2 }), files: { [big]: lines(1834), 'small.js': lines(20), 'cold.js': lines(3000) } });
    const out = HF.receiveLines('T-1', [big, 'small.js', 'cold.js'], { ref: 'abc123', run: git.run });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^HOTFILE: T-1/);
    expect(out[0]).toContain(`${big} (1834 lines, 41 commits in 14 days)`);
    expect(out[0]).toMatch(/split/i);
    expect(out[0]).toMatch(/never a stop/);
    expect(out[0]).not.toContain('small.js');
    expect(out[0]).not.toContain('cold.js');
  });

  it('several hot files still give one line', () => {
    const git = fakeGit({ log: logFor({ 'a.js': 31, 'b.js': 40 }), files: { 'a.js': lines(1600), 'b.js': lines(2000) } });
    const out = HF.receiveLines('T-2', ['a.js', 'b.js'], { ref: 'tip', run: git.run });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('2 file(s)');
  });

  it('reads the line count only for files over the commit limit, at the delivered ref', () => {
    const git = fakeGit({ log: logFor({ 'a.js': 31, 'b.js': 3 }), files: { 'a.js': lines(10), 'b.js': lines(5000) } });
    expect(HF.receiveLines('T-3', ['a.js', 'b.js'], { ref: 'tip9', run: git.run })).toEqual([]);
    const shows = git.calls.filter((c) => !c.includes('log'));
    expect(shows).toHaveLength(1);
    expect(shows[0].join(' ')).toContain('tip9:a.js');
    const log = git.calls.find((c) => c.includes('log'))!;
    expect(log.join(' ')).toContain('--since=14.days.ago');
    expect(log).toContain('tip9');
    // A bare --format=@@... is "invalid --pretty format" to git; tformat: makes it a literal line per commit.
    expect(log).toContain(`--format=tformat:${HF.MARK}`);
    // Unquoted paths whatever runner is injected (gate-23): a C-quoted name would never match a changed file.
    expect(log.slice(0, 2)).toEqual(['-c', 'core.quotepath=off']);
  });

  it('never a stop: a git failure, no files or no ref give no line and no throw', () => {
    expect(HF.receiveLines('T-4', ['a.js'], { ref: 'tip', run: fakeGit({ fail: true }).run })).toEqual([]);
    expect(HF.receiveLines('T-4', [], { ref: 'tip', run: fakeGit().run })).toEqual([]);
    expect(HF.receiveLines('T-4', ['a.js'], { ref: null, run: fakeGit().run })).toEqual([]);
  });
});
