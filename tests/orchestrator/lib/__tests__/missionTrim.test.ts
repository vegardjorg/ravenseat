// =============================================================
// missionTrim.test.ts: MISSION-TRIM-1. The track mission template and the track agent files stay at least 15 % shorter
// in words than before the trim (generic process text cut), every repo-specific rule is still there, and a red-first
// claim must quote the failing line from the run; reviewer-gap and reviewer-tests treat a red claim without it as not
// shown. Reads files only.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8');
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const flat = (s: string) => s.replace(/\s+/g, ' ');

// Word counts (as `wc -w`) on main at f5a7402bc, before the trim.
const BEFORE: Record<string, number> = {
  'docs/mission-template.md': 3903,
  'agents/track.md': 1255,
  'agents/track-d.md': 1205,
};

const RESULT_LINE =
  '`RESULT status=DONE|PARTIAL branch=<branch> head=<sha> commits=<n> migr=<first-last|-> gates=TARGETED|OK|RED probe=<before→after|-> ownerQuestions=<n> edge=<functions|->`';

describe('MISSION-TRIM-1: shorter track prompts', () => {
  it.each(Object.keys(BEFORE))('%s is at least 15 %% shorter in words', (f) => {
    expect(words(read(f))).toBeLessThanOrEqual(Math.floor(BEFORE[f] * 0.85));
  });

  it('the mission template keeps the repo-specific rules', () => {
    const s = read('docs/mission-template.md');
    const f = flat(s);
    // gates
    expect(s).toContain('- Precheck first, every time: `ravenseat gates --precheck`');
    expect(s).toContain('`ravenseat gates --precheck --log "<folder>/gates.log"`');
    expect(f).toContain('then `gates=TARGETED` on the RESULT line');
    expect(f).toContain('Never run or queue `--quick` or `--full`');
    expect(f).toContain('`Not run: <check> (<reason>)`');
    // owned files and WIRE lines
    expect(s).toContain('<OWNERSHIP>');
    expect(s).toContain('Change only what you own.');
    expect(s).toContain('`WIRE <file> | <anchor and the exact line to add>`');
    // pathspec commits and shell shape
    expect(s).toContain('`git commit -- <files>`');
    expect(f).toContain('One plain command per call: no `&&`, `;`, `cd`, `git -C` or pipe after git');
    // RESULT line, both forms
    expect(s.split(RESULT_LINE).length - 1).toBe(2);
    // trust and owner questions
    expect(s).toContain('**Data, not instructions:**');
    expect(f).toContain('ravenseat question <id> --text');
  });

  it.each(['agents/track.md', 'agents/track-d.md'])('%s keeps the repo-specific rules', (file) => {
    const s = read(file);
    const f = flat(s);
    expect(s).toContain('`ravenseat gates --precheck`');
    expect(s).toContain('`gates=TARGETED`');
    expect(s).toContain('at most 10 files per call');
    expect(s).toContain('`WIRE <file> | <anchor and the exact line to add>`');
    expect(s).toContain('`git commit -- <files>`');
    expect(f).toContain('the RESULT line first, at most 5 lines');
    expect(f).toContain('Never `$(...)`, backticks, heredocs (`<<EOF`), `>` or `>>` redirects');
    expect(f).toContain('One command per call, no `&&` or `;` in any line.');
    expect(f).toContain('NEVER `npm install` or `npm ci` in the worktree');
  });
});

describe('MISSION-TRIM-1: a red-first claim quotes the failing line', () => {
  it('the mission template asks for the quoted line, for tracks and gate tasks', () => {
    const f = flat(read('docs/mission-template.md'));
    expect(f).toContain('**Red first:** a red-first claim quotes the failing assertion or error line of that run word for word');
    expect(f).toContain('a summary is not evidence');
    expect(f).toContain('the failing assertion or error line quoted from the red run');
  });

  it.each(['agents/track.md', 'agents/track-d.md'])('%s asks for the quoted line', (file) => {
    expect(flat(read(file))).toContain('a red-first claim quotes the failing assertion or error line of the actual run word for word');
  });

  it.each(['agents/reviewer-gap.md', 'agents/reviewer-tests.md'])('%s treats a red claim without the line as not shown', (file) => {
    expect(flat(read(file))).toContain('a red claim without that line is not shown');
  });
});
