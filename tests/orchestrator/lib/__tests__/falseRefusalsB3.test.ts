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
import * as TG from '../../../../plugin/scripts/orchestrator/lib/trackGuard';
import * as PG from '../../../../plugin/scripts/orchestrator/lib/pushGuard';

const join = path.join;

describe('AUD-B3-6 (B18): the owner record guard reads the temp folder, tar -t and sc query', () => {
  const proj = path.resolve('/home/fake-user/.claude/projects/c--work-repo');
  const transcript = join(proj, '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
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
    // Fix round 2 (sec M3): the line changes the variable, or the path steps out of the temp folder.
    ['printf -v sets the variable', 'printf -v TMP "%s" /home/fake-user/.claude; rm -rf "$TMP/projects"'],
    ['unset TMP', 'unset TMP; rm -rf "$TMP/projects"'],
    ['read TMP', 'read TMP < f; rm -rf "$TMP/projects"'],
    ['for TMP in', 'for TMP in /home/fake-user/.claude; do rm -rf "$TMP/projects"; done'],
    ['export TMP', 'export TMP; rm -rf "$TMP/x"'],
    ['a .. step out of the temp folder', 'rm -rf "$TMP/../.claude/x"'],
  ])('still asks: %s', (_why, command) => {
    expect(decision(command), command).toBe('ask');
  });

  it('a write under the temp folder still asks when the temp folder holds the transcript folder', () => {
    expect(decision('rm -rf "$TMP/c--work-repo"', { ...where, tmp: path.resolve('/home/fake-user/.claude/projects') })).toBe('ask');
    expect(decision('rm -rf "$TMP"', { ...where, tmp: path.resolve('/home/fake-user/.claude') })).toBe('ask');
  });

  it('$TMP is the temp folder only when the environment sets it', () => {
    expect(decision('rm -f "$TMP/x.log"', { ...where, env: {} })).toBe('ask');
    expect(decision('rm -f "$TEMP/x.log"', { ...where, env: { TMP: tmp } })).toBe('ask');
    expect(decision('rm -f "$TMP/x.log"', { ...where, env: { TMP: tmp } })).toBeNull();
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
    // Fix round 2 (sec M2): a quote, backslash or % in the value can end heavy's "..." quoting in cmd.exe.
    expect(t(['npx', 'vitest', 'run', '-t', '"&calc&"', 'tests/a.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', 'a\\" & calc & \\"', 'tests/a.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', "it's", 'tests/a.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '-t', '%PATH%', 'tests/a.test.ts'])).toBe(false);
  });
});

describe('AUD-B3-6 (log review 17.12): a Read with offset counts the lines from offset', () => {
  const rules = TG.readRules({}, { folder: 'db/migrations' });
  const read = (a: Record<string, unknown>) => TG.assessReading({ agentType: 'track', rules, ...a });
  const mig = '/r/db/migrations/0042_x.sql';
  it('an offset near the end of a long file passes', () => {
    expect(read({ filePath: '/r/a.ts', countLines: 2600, offset: 2400 })).toBeNull();
    expect(read({ filePath: mig, countLines: 900, offset: 800 })).toBeNull();
  });
  it('a whole read, or an offset that still takes too many lines, is still denied', () => {
    expect(read({ filePath: '/r/a.ts', countLines: 2600 })?.reason).toMatch(/the file has 2600 lines/);
    expect(read({ filePath: '/r/a.ts', countLines: 2600, offset: 1 })?.reason).toMatch(/the file has 2600 lines/);
    expect(read({ filePath: '/r/a.ts', countLines: 5000, offset: 10 })?.reason).toMatch(/takes 4991 lines \(from line 10 of 5000\)/);
    expect(read({ filePath: mig, countLines: 900, offset: 2 })?.rule).toBe('large-file');
  });
});

describe('AUD-B3-6 (log review 17.12): the push guard lets a track read projects and keeps Windows paths in Next:', () => {
  const R = 'raven' + 'seat';
  const ctx = { baseBranch: 'main', migrations: {}, deployCommands: [], knownPackage: () => true, agentType: 'track', branch: 'queue/A', branchPrefix: 'queue/', tool: 'Bash', trackTaskIds: () => [] };
  const verdict = (c: string) => PG.assess(c, ctx);
  it('ravenseat projects passes; a word or flag after it is still denied', () => {
    expect(verdict(`${R} projects`)?.decision ?? 'allow').not.toBe('deny');
    expect(verdict(`${R} projects --fix`)?.decision).toBe('deny');
    expect(verdict(`${R} projects x`)?.decision).toBe('deny');
    expect(verdict(`${R} merge A`)?.decision).toBe('deny');
  });
  it('the Next: line keeps the backslashes of a Windows path, and the override is still refused', () => {
    const v = verdict(`${R} draft-result A --scratchpad "C:\\Users\\me\\scratch" --force`);
    expect(v?.decision).toBe('deny');
    const next = String(v?.reason).split('\n').at(-1);
    expect(next).toContain('"C:\\Users\\me\\scratch"');
    expect(next).not.toContain('--force');
    // An escaped flag still comes out plain.
    expect(String(verdict(`${R} show --for\\ce`)?.reason).split('\n').at(-1)).toContain(`${R} show --force`);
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
    'echo then ravenseat-ish text',
    'git log --grep "do ravenseat fill"',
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
    // Fix round 2 (tests M1, sec L1): the launchers and then/do.
    ['env ravenseat fill', 'fill'],
    ['env QUEUE_X=1 ravenseat start A', 'start'],
    ['command ravenseat merge A', 'merge'],
    ['time ravenseat receive A', 'receive'],
    ['timeout 600 ravenseat wait', 'wait'],
    ['nohup ravenseat fill', 'fill'],
    ['exec ravenseat fill', 'fill'],
    ['npx -y ravenseat approve A', 'approve'],
    ['pnpm exec ravenseat triage', 'triage'],
    ['sudo ravenseat fill', 'fill'],
    ['sudo env nohup ravenseat fill', 'fill'],
    ['node ravenseat.mjs fill', 'fill'],
    ['if true; then ravenseat fill; fi', 'fill'],
    ['while true; do ravenseat wait; done', 'wait'],
    ['cmd /c ravenseat fill', 'fill'],
    ['cmd.exe /c "ravenseat fill"', 'fill'],
  ])('a step: %s', (command, step) => {
    expect(isQueueStep(command), command).toBe(step);
  });
});
