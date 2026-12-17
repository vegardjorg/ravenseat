// =============================================================
// falseRefusalsB3.test.ts: AUD-B3-6, the false refusals of the outside audit (bolk 3) rows B18 and B19.
//
// B18: the owner record guard (lib/approvalAsk.js ownerRecordShellFinding) asked on harmless lines: a remove under the
// temp folder variable, a tar that only lists, sc.exe's service verbs. B19: the owner-first hold
// (lib/clients/claude/ownerPending.js isQueueStep) read a queue step inside a commit message or a grep pattern.
// Each case pairs with a real write or step that still asks or holds.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

import * as AA from '../../../../plugin/scripts/orchestrator/lib/approvalAsk';
import { isQueueStep } from '../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending';
import * as GQ from '../../../../plugin/scripts/orchestrator/lib/gateQueue';

const join = path.join;

describe('AUD-B3-6 (B18): the owner record guard reads the temp folder, tar -t and sc query', () => {
  const proj = path.resolve('/home/fake-user/.claude/projects/c--work-repo');
  const transcript = join(proj, '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp };
  const decision = (command: string, x: object = where) => AA.ownerRecordShellFinding(command, x)?.decision ?? null;

  it.each([
    'rm -f "$TMP/test.tmp"',
    'rm -rf "${TEMP}/run-1"',
    'rm -f $TMP/x.log',
    'Remove-Item "$env:TMP\\x.log"',
    'tar -tzf "$ARCHIVE"',
    'tar tvf "$A"',
    'tar --list --file="$A"',
    'sc query "$SVC"',
    'sc.exe queryex "$SVC"',
    'grep -rn "owner-said-spent" plugin',
  ])('a harmless line passes: %s', (command) => {
    expect(decision(command), command).toBeNull();
  });

  it('git clean and find -delete in a track worktree pass (the hook always gives the cwd); in the main tree, which holds the spent record, they ask', () => {
    const wt = { ...where, cwd: join(repo, '.claude', 'worktrees', 'agent-1') };
    for (const c of ['git clean -fd', 'find . -name "*.tmp" -delete']) {
      expect(decision(c, wt), c).toBeNull();
      expect(decision(c), c).toBe('ask');
    }
  });

  it.each([
    ['a variable that is not the temp folder', 'rm -f "$X/test.tmp"'],
    ['$TMPDIR (pinned as a variable that asks, HF2-OWNER B3a)', 'rm -rf "$TMPDIR/x"'],
    ['the temp variable set on the same line', 'TMP=/home/fake-user/.claude/projects/c--work-repo; rm -f "$TMP/a.jsonl"'],
    ['the temp variable set by PowerShell', '$env:TMP = "C:\\x"; Remove-Item "$env:TMP\\a.jsonl"'],
    ['a temp variable with a default', 'rm -f "${TMP:-/home/fake-user/.claude}/projects"'],
    ['the temp variable with more run-time text', 'rm -f "$TMP/$NAME"'],
    ['a lower-case look-alike (another, unset variable)', 'rm -rf "$tmp/"'],
    ['a tar that extracts', 'tar -xzf "$A"'],
    ['a tar that lists and runs a program', 'tar -t --to-command="rm x" -f "$A"'],
    ['a tar with a compress program', 'tar -tI "sh -c x" -f "$A"'],
    ['Set-Content through its alias', 'sc "$F" x'],
  ])('still asks: %s', (_why, command) => {
    expect(decision(command), command).toBe('ask');
  });

  it('a write under the temp folder still asks when the temp folder holds the transcript folder', () => {
    expect(decision('rm -rf "$TMP/c--work-repo"', { ...where, tmp: path.resolve('/home/fake-user/.claude/projects') })).toBe('ask');
    expect(decision('rm -rf "$TMP"', { ...where, tmp: path.resolve('/home/fake-user/.claude') })).toBe('ask');
  });

  it('git clean asks when the folder it cleans holds the transcript folder', () => {
    expect(decision('git clean -fdx', { ...where, cwd: path.resolve('/home/fake-user/.claude') })).toBe('ask');
  });
});

describe('AUD-B3-6 (log review 17.12): a targeted heavy run reads the value of a vitest flag as its value', () => {
  const t = (words: string[]) => GQ.isTargetedRun(words, 5);
  it('a name filter or a root next to test files is still a targeted run', () => {
    expect(t(['npx', 'vitest', 'run', 'tests/a.test.ts', '-t', 'TIDY-SCRATCH-1'])).toBe(true);
    expect(t(['npx', 'vitest', 'run', '-t', 'phantom|fill skips', 'tests/a.test.ts'])).toBe(true);
    expect(t(['npx', 'vitest', 'run', '--root', 'C:/p/.claude/worktrees/agent-1', 'tests/a.test.ts'])).toBe(true);
    expect(t(['npx', 'vitest', 'run', '--testNamePattern', 'a (b)', 'tests/a.test.ts'])).toBe(true);
  });
  it('a name filter alone, a value with $ or a backtick, and a chain in one typed line are not', () => {
    expect(t(['npx', 'vitest', 'run', '-t', 'TIDY-SCRATCH-1'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', '$(rm x)', 'tests/a.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', 'a`b`', 'tests/a.test.ts'])).toBe(false);
    expect(t(['npx vitest run tests/a.test.ts -t a|b'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', 'tests/a.test.ts', 'x|y'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', 'x', 'tests'])).toBe(false);
  });
});

describe('AUD-B3-6 (B19): a queue step is the command run, not text in quotes', () => {
  it.each([
    'git commit -m "fix ravenseat merge bug" -- a.js',
    "git commit -m 'ravenseat fill: one row' -- a.js",
    'grep -rn "ravenseat start" plugin',
    'git commit -m "a; ravenseat resume X" -- a.js',
    'echo done ravenseat merge',
    'ravenseat finding "ravenseat approve is slow"',
  ])('no step: %s', (command) => {
    expect(isQueueStep(command), command).toBeNull();
  });

  it.each([
    ['ravenseat fill --scratchpad x', 'fill'],
    ['cd c:/p && ravenseat merge A-1', 'merge'],
    ['git status; ravenseat resume X --reason fix', 'resume'],
    ['QUEUE_X=1 ravenseat start A', 'start'],
    ['npx ravenseat approve A', 'approve'],
    ['node "C:/Program Files/x/ravenseat.mjs" receive A', 'receive'],
    ['node --no-warnings plugin/scripts/orchestrator/queue.mjs batch pack --auto', 'batch pack'],
    ['& "C:\\p\\ravenseat.cmd" wait', 'wait'],
    ['bash -c "ravenseat fill"', 'fill'],
    ['git commit -m "x" -- a.js && ravenseat merge A', 'merge'],
  ])('a step: %s', (command, step) => {
    expect(isQueueStep(command), command).toBe(step);
  });
});
