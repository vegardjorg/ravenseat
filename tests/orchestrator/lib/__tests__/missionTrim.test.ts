// =============================================================
// missionTrim.test.ts: the track mission template and the track agent files keep the rules that protect the main tree,
// the gates and the delivery line. Nothing else notices when one is cut in a trim. Reads files only.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

const RESULT_LINE =
  '`RESULT status=DONE|PARTIAL branch=<branch> head=<sha> commits=<n> migr=<first-last|-> gates=TARGETED|OK|RED probe=<before→after|-> ownerQuestions=<n> edge=<functions|->`';

describe('the track prompts keep their rules', () => {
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
