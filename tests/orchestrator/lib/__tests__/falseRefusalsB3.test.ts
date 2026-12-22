// =============================================================
// falseRefusalsB3.test.ts: AUD-B3-6, the false refusals of the outside audit (bolk 3) rows B18 and B19.
//
// B18: the owner record guard (lib/approvalAsk.js ownerRecordShellFinding) asked on harmless lines: a remove under the
// temp folder variable, a tar that only lists, sc.exe's service verbs. B19: the owner-first hold
// (lib/clients/claude/ownerPending.js isQueueStep) read a queue step inside a commit message or a grep pattern.
// Each case pairs with a real write or step that still asks or holds.
//
// TEST-CONSOLIDATE-2 (merged in): AUD-B3-6F, the security gaps the AUD-B3-6 review left, below.
//   - cli/heavy.mjs shellWord: a word is joined back as the shell reads it as the same one word (sh: '…' with '\'';
//     cmd.exe: "…" with the trailing backslashes doubled; a " of its own has no safe cmd.exe form: null).
//   - ownerPending.js isQueueStep: each launcher with its own flags (env -i, sudo -u, npx --yes, pwsh -Command …).
//   - approval/shellWrites.js tempWord: PowerShell's env: names ignore case, so Set-Item env:tmp changes $env:TMP.
// The search skip and the text values of lib/gateEvidence.js are in gateEvidence.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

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

describe('AUD-B3-6F (sec M2): heavy joins the words back as the same words', () => {
  it('sh: plain words stay, anything else goes in single quotes with an apostrophe as an escaped one', async () => {
    const { shellWord } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(shellWord('tests/a.test.ts', 'linux')).toBe('tests/a.test.ts');
    expect(shellWord("doesn't run", 'linux')).toBe("'doesn'\\''t run'");
    expect(shellWord('a" > gate-evidence.json "', 'linux')).toBe(`'a" > gate-evidence.json "'`);
    expect(shellWord('$(rm x)', 'linux')).toBe("'$(rm x)'");
    // sh reads a backslash as an escape, so a word with one is quoted.
    expect(shellWord('C:\\x', 'linux')).toBe("'C:\\x'");
  });

  it('cmd.exe: "…" with trailing backslashes doubled; a double quote or a line break has no safe form (null)', async () => {
    const { shellWord } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(shellWord('C:\\x\\a.test.ts', 'win32')).toBe('C:\\x\\a.test.ts');
    expect(shellWord("don't & stop", 'win32')).toBe(`"don't & stop"`);
    expect(shellWord('C:\\my dir\\', 'win32')).toBe('"C:\\my dir\\\\"');
    expect(shellWord('x" & rm gate-evidence.json & "', 'win32')).toBeNull();
    expect(shellWord('a\nrm x', 'win32')).toBeNull();
  });

  it('autonomi-RV12: an empty word stays one empty word; a % has no safe cmd.exe form (it expands inside "…")', async () => {
    const { shellWord } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(shellWord('', 'linux')).toBe("''");
    expect(shellWord('', 'win32')).toBe('""');
    expect(shellWord('%TEMP%', 'win32')).toBeNull();
    expect(shellWord('x%A%&rm y', 'win32')).toBeNull();
    // sh never expands % (a plain word there).
    expect(shellWord('%TEMP%', 'linux')).toBe('%TEMP%');
  });

  it('autonomi-RV12 (tests M1): heavyLine refuses a word without a safe shell form, and argv starts join for display only', async () => {
    const { heavyLine } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(heavyLine(['npx', 'vitest', 'run', 'a" & rm x & "'], { shell: true, platform: 'win32' })).toEqual({ unsafe: 'a" & rm x & "' });
    expect(heavyLine(['npx', 'vitest', '-t', '%X%'], { shell: true, platform: 'win32' })).toEqual({ unsafe: '%X%' });
    expect(heavyLine(['npx', 'vitest', '-t', 'a b'], { shell: true, platform: 'win32' })).toEqual({ line: 'npx vitest -t "a b"' });
    // One word is the whole line as typed, never refused.
    expect(heavyLine(['npm run x -- "%A%"'], { shell: true, platform: 'win32' })).toEqual({ line: 'npm run x -- "%A%"' });
    // plan.shell false (a node argv start): no refusal, the word JSON-quoted for the slot and the length check.
    expect(heavyLine(['node', 'x.mjs', 'a"b'], { shell: false, platform: 'win32' })).toEqual({ line: 'node x.mjs "a\\"b"' });
  });

  // H5 (review 17.12 21:38): cmd.exe expands %VAR% (and %VAR:~m,n%) before it reads quotes, so a cut of NODE_OPTIONS
  // (which holds a ") closed the quoted span and the & after it ran. A % has no safe cmd.exe form: null, bare or quoted.
  it('cmd.exe: a word with a % has no safe form (null); sh keeps it as text', async () => {
    const { shellWord } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(shellWord('x %NODE_OPTIONS:~0,11% & echo INJECTED', 'win32')).toBeNull();
    expect(shellWord('%NODE_OPTIONS:~0,11%', 'win32')).toBeNull();
    expect(shellWord('100%', 'win32')).toBeNull();
    expect(shellWord('%PATH%', 'linux')).toBe('%PATH%');
  });
});

describe('AUD-B3-6F (sec L1, tests M1): a queue step behind a launcher and its flags', () => {
  it.each([
    ['env -i ravenseat fill', 'fill'],
    ['env -u HOME QUEUE_X=1 ravenseat start A', 'start'],
    ['env -C /work ravenseat merge A', 'merge'],
    ['command -p ravenseat merge A', 'merge'],
    ['time -p ravenseat receive A', 'receive'],
    ['exec -a rs ravenseat fill', 'fill'],
    ['sudo -u fake-user ravenseat fill', 'fill'],
    ['sudo -E -H ravenseat fill', 'fill'],
    ['timeout -s KILL 600 ravenseat wait', 'wait'],
    ['npx --yes ravenseat approve A', 'approve'],
    ['npx -p ravenseat ravenseat fill', 'fill'],
    ['npx -y -q ravenseat triage', 'triage'],
    ['pnpm dlx ravenseat fill', 'fill'],
    ['npm exec -- ravenseat fill', 'fill'],
    ['yarn ravenseat fill', 'fill'],
    ['pnpx ravenseat fill', 'fill'],
    ['bunx ravenseat fill', 'fill'],
    ['echo A | xargs -I {} ravenseat merge {}', 'merge'],
    ['echo A | xargs -n 1 ravenseat start', 'start'],
    ['nice -n 10 ravenseat fill', 'fill'],
    ['cmd /d /s /c ravenseat fill', 'fill'],
    ['cmd.exe /C ravenseat fill', 'fill'],
    ['pwsh -Command ravenseat fill', 'fill'],
    ['pwsh -NoProfile -ExecutionPolicy Bypass -Command ravenseat merge A', 'merge'],
    ['powershell.exe -NoLogo -c ravenseat wait', 'wait'],
    ['nohup env -i npx --yes ravenseat fill', 'fill'],
  ])('a step: %s', (command, step) => {
    expect(isQueueStep(command), command).toBe(step);
  });

  it.each([
    'env -i ravenseat show',
    'sudo -u fake-user ravenseat info A',
    'git commit -m "npx --yes ravenseat fill" -- a.js',
    'echo env -i ravenseat fill',
    'pwsh -File ravenseat.ps1',
    'timeout 600',
  ])('no step: %s', (command) => {
    expect(isQueueStep(command), command).toBeNull();
  });

  // autonomi-RV12 (tests L1): the quoted-script form of a launcher (its script read as a command line of its own).
  it.each([
    ['pwsh -Command "ravenseat fill"', 'fill'],
    ["bash -c 'ravenseat merge A'", 'merge'],
    ['sh -c "cd x && ravenseat start A"', 'start'],
    ['cmd /c "ravenseat wait"', 'wait'],
  ])('a quoted-script step: %s', (command, step) => {
    expect(isQueueStep(command), command).toBe(step);
  });

  it('autonomi-RV12 (sec L1): repeated launcher flags without a step answer at once (no exponential backtracking)', () => {
    for (const launcher of ['sudo -u', 'timeout -s', 'xargs -I']) {
      // autonomi-RV15: a long line and a wide bound: exponential work never ends at 400 flags, and a busy machine passes.
      const line = `${launcher} ${'-u '.repeat(400)}x`;
      const t0 = Date.now();
      expect(isQueueStep(line), launcher).toBeNull();
      expect(isQueueStep(`${launcher} ${'-- '.repeat(400)}x`), launcher).toBeNull();
      expect(Date.now() - t0, launcher).toBeLessThan(5000);
    }
    expect(isQueueStep('sudo -u -u ravenseat fill')).toBe('fill');
  });

  // autonomi-RV18 (sec L2): one reading per launcher word. Each of these had two of equal length (`--` or a dash word as
  // the duration, a flag's value as the next launcher, `yarn exec` as one launcher or two), so repeats cost 2^n and 400
  // of them never answer. The wide bound is only there so a regression is a red test, not a suite that hangs: vm's timeout
  // stops a regex that is still backtracking, which a test timeout cannot.
  const bounded = (fn: () => unknown, ms = 30_000) => vm.runInNewContext('fn()', { fn }, { timeout: ms });
  it('the bound ends a regex that backtracks 2^n', () => {
    expect(() => bounded(() => /^(?:a|a)*$/.test(`${'a'.repeat(60)}b`), 200)).toThrow(/timed out/);
  });
  it.each(['timeout -- A=1', 'timeout -x A=1', 'timeout -x time', 'timeout -s A=1 nohup', 'timeout -s nohup nohup', 'sudo -u A=1', 'sudo -u nohup', 'xargs -I nohup', 'xargs -n A=1', 'yarn exec'])(
    'repeated "%s" gets an answer',
    (part) => {
      expect(bounded(() => isQueueStep(`${`${part} `.repeat(400)}x`))).toBeNull();
    },
  );
  it('the word after sudo -u is the user, also when it is ravenseat: `fill` is then the program, no queue step', () => {
    expect(isQueueStep('sudo -u ravenseat fill')).toBeNull();
    expect(isQueueStep('sudo -u ravenseat ravenseat fill')).toBe('fill');
  });
  it.each([
    'timeout 1.5h ravenseat fill',
    'timeout .5 ravenseat fill',
    'timeout $T ravenseat fill',
    'timeout "$T" ravenseat fill',
    'timeout infinity ravenseat fill',
    'timeout -k 5 10 env A=1 ravenseat fill',
    'yarn exec ravenseat fill',
    'yarn exec -- ravenseat fill',
    'yarn dlx ravenseat fill',
    'sudo -u fake-user A=1 ravenseat fill',
    'sudo -u  -- ravenseat fill',
  ])('still a step: %s', (command) => {
    expect(isQueueStep(command), command).toBe('fill');
  });

  // autonomi-RV15 (sec L1): a lone -- ends the launcher's own options.
  it.each([
    'sudo -u -- ravenseat fill',
    'sudo -- ravenseat fill',
    'env -- ravenseat fill',
    'env -i -- A=1 ravenseat fill',
    'timeout -- 5 ravenseat fill',
    'timeout -s KILL -- 5 ravenseat fill',
    'nohup -- ravenseat fill',
    'nice -n 5 -- ravenseat fill',
    'command -- ravenseat fill',
    'npx -- ravenseat fill',
  ])('a lone -- before the program: %s', (command) => {
    expect(isQueueStep(command), command).toBe('fill');
  });
  it.each(['echo -- ravenseat fill', 'git log -- ravenseat fill', 'sudo -- grep ravenseat fill'])('still no step: %s', (command) => {
    expect(isQueueStep(command), command).toBeNull();
  });
});

describe('autonomi-RV15: ownerLineUnspentWhy says a read error in plain words, never as a spent line', () => {
  it('an error while the record is read names its code and gives no pass', async () => {
    const SP = (await import('../../../../plugin/scripts/orchestrator/lib/approval/spend.js')) as any;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'unspent-why-'));
    try {
      // The log is a folder, so the store counts as lost and the line's time is compared with `now`: that read throws.
      fs.mkdirSync(path.join(folder, SP.SPENT_DIR, SP.LEDGER_FILE), { recursive: true });
      const now = { valueOf: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } };
      const o = { atOf: () => 5, witness: path.join(folder, 'no-witness'), now };
      expect(SP.ownerLineUnspentWhy(folder, 'uuid:a', o)).toBe('the spend record could not be read (EACCES)');
      expect(SP.ownerLineUnspent(folder, 'uuid:a', o)).toBe(false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('autonomi-RV12 (sec M1): a search word that the shell can expand into a flag is checked, not skipped', () => {
  it.each(['rg --{pre,x} sh gate-evidence x', 'grep -* gate-evidence a.js', 'rg -[O] gate-evidence x', 'Select-String -Pattern {gate-evidence} -Path a.js'])(
    'checked: %s',
    async (command) => {
      const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
      expect(GE.tamperReason(command), command).toMatch(/only by the orchestrator/);
    },
  );
  it.each(['rg -n --glob "*.ts" gate-evidence tests', 'findstr /s /i gate-evidence *.js', 'grep -n gate-evidence -- *.js'])('still skipped: %s', async (command) => {
    const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    expect(GE.tamperReason(command), command).toBeNull();
  });
});

describe('AUD-B3-6F: a PowerShell env: name in any case changes the temp folder variable', () => {
  const proj = path.resolve('/home/fake-user/.claude/projects/c--work-repo');
  const transcript = path.join(proj, '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const repo = path.resolve('/work/repo');
  const data = path.join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const decision = (command: string) => AA.ownerRecordShellFinding(command, where)?.decision ?? null;

  it.each([
    'Set-Item env:tmp C:\\Users\\fake-user\\.claude; Remove-Item -Recurse "$env:TMP\\projects"',
    'Remove-Item Env:Tmp; Remove-Item -Recurse "$env:TMP\\projects"',
    "[Environment]::SetEnvironmentVariable('tmp', 'C:\\x'); Remove-Item -Recurse \"$env:TMP\\projects\"",
    // autonomi-RV12 (sec M3): a quoted or escaped name, and a line that evaluates text.
    'T"M"P=/home/fake-user/.claude; rm -rf "$TMP/projects"',
    'export T\\MP=/home/fake-user/.claude; rm -rf "$TMP/projects"',
    "declare -x 'TMP'=/home/fake-user/.claude; rm -rf \"$TMP/projects\"",
    'eval "$(printf x)"; rm -rf "$TMP/projects"',
    'iex $s; Remove-Item -Recurse "$env:TMP\\projects"',
    'rm -rf "$TMP/../.claude/projects"',
    'rm -rf "$TMP\\..\\.claude"',
    // BATCH-S26 r1 (sec M1): a name built at run time, in an assignment or as a variable-setting command's argument.
    'declare T${e}MP=/home/fake-user/.claude; rm -rf "$TMP/projects"',
    "$'\\x54MP'=/home/fake-user/.claude; rm -rf \"$TMP/projects\"",
    'T$(:)MP=/home/fake-user/.claude; rm -rf "$TMP/projects"',
    'T{M,}P=/home/fake-user/.claude; rm -rf "$TMP/projects"',
    'printf -v T${e}MP %s /home/fake-user/.claude; rm -rf "$TMP/projects"',
    'read -r T${e}MP <<< /home/fake-user/.claude; rm -rf "$TMP/projects"',
    'Set-Item ("env:T"+"MP") C:\\Users\\fake-user\\.claude; Remove-Item -Recurse "$env:TMP\\projects"',
    'Set-Variable -Name ("T"+"MP") -Value x; Remove-Item -Recurse "$env:TMP\\projects"',
    'New-Item -Path ("env:T"+"MP") -Value x; Remove-Item -Recurse "$env:TMP\\projects"',
    // BATCH-S26 r2 (owner design: a run-time name fails closed in any position and any form).
    'printf -vT${e}MP %s /home/fake-user/.claude; rm -rf "$TMP/projects"',
    'true && printf -v T${e}MP %s /x; rm -rf "$TMP/projects"',
    '{ read T${e}MP <<< /x; }; rm -rf "$TMP/projects"',
    'env -i builtin declare T$e=/x; rm -rf "$TMP/projects"',
    'sudo export T`echo M`P=/x; rm -rf "$TMP/projects"',
    'printf -v T`echo M`P %s /x; rm -rf "$TMP/projects"',
    'declare -n r=$v; r=/x; rm -rf "$TMP/projects"',
    ': ${!n:=/x}; rm -rf "$TMP/projects"',
    '(( $n = 1 )); rm -rf "$TMP/projects"',
    'source ./env.sh; rm -rf "$TMP/projects"',
    // BATCH-S26 r3 (tests M1): . and source at command position after an opener, a prefix or an assignment.
    '. ./env.sh && rm -rf "$TMP/projects"',
    'true && . ./env.sh; rm -rf "$TMP/projects"',
    '{ . ./env.sh; }; rm -rf "$TMP/projects"',
    'A=1 builtin source ./env.sh; rm -rf "$TMP/projects"',
    'echo $(. ./env.sh); rm -rf "$TMP/projects"',
    'Set-Variable -Name:$n -Value x; Remove-Item -Recurse "$env:TMP\\projects"',
    'Remove-Item ("env:T"+"MP"); Remove-Item -Recurse "$env:TMP\\projects"',
    'Set-Item @p; Remove-Item -Recurse "$env:TMP\\projects"',
    // autonomi-RV15: every variable-setting command, the PowerShell aliases and the prefixes.
    ...['export', 'typeset', 'local', 'readonly', 'let', 'env export', 'sudo declare', 'builtin typeset'].map((c) => `${c} T\${e}MP=/x; rm -rf "$TMP/projects"`),
    ...['si', 'ni'].map((c) => `${c} ("env:T"+"MP") x; Remove-Item -Recurse "$env:TMP\\projects"`),
    ...['sv', 'nv'].map((c) => `${c} -Name ("T"+"MP") -Value x; Remove-Item -Recurse "$env:TMP\\projects"`),
    ...['if . ./e.sh; then :; fi', 'while source x; do :; done', 'until . ./e.sh; do :; done', 'for f in a; do source x; done'].map((c) => `${c}; rm -rf "$TMP/projects"`),
    ...['then', 'else', 'elif'].map((w) => `if a; ${w === 'then' ? '' : 'then b; '}${w} . ./e.sh; fi; rm -rf "$TMP/projects"`),
    // Pinned: an arithmetic context with an expansion is not read, so it asks (fail closed).
    'echo $(( $n + 1 )); rm -rf "$TMP/projects"',
    // Pinned: only a package manager's own plain arguments may hold an npm scope.
    'npx x; Set-Item @p/x; rm -rf "$TMP/projects"',
    'T$x=a; rm -rf "$TMP/a=b"',
  ])('still asks: %s', (command) => {
    expect(decision(command), command).toBe('ask');
  });

  it.each([
    'Remove-Item "$env:TMP\\x.log"',
    'Remove-Item -Recurse "$env:TMP\\run-1"',
    'rm -f "$TMP/x.log"',
    'rm -rf "$TMP/x"',
    'set -e; rm -rf "$TMP/run-1"',
    'A=1 rm -rf "$TMP/run-1"',
    // BATCH-S26 r2: a literal name with a run-time value still passes.
    'export P=$HOME/bin; rm -rf "$TMP/run-1"',
    'set -euo pipefail; rm -rf "$TMP/run-1"',
    'printf "%s" x > "$TMP/x.log"',
    'New-Item -ItemType File -Path "$env:TMP\\x.log"',
    'for f in a b; do rm -f "$TMP/x.log"; done',
    // BATCH-S26 r3 (tests M1): a . or source word as an argument is a path, not a sourced file.
    'cp -r . "$TMP/x"',
    'tar -C "$TMP" -xf a.tar .',
    'grep -rn source . > "$TMP/x.log"',
    // autonomi-RV15: an = inside a temp path, and an npm scope, are no names built at run time.
    'rm -rf "$TMP/a=b"',
    'npx @scope/pkg && rm -rf "$TMP/x"',
    'npm install -D @scope/a @scope/b; rm -rf "$TMP/x"',
  ])('a plain read passes: %s', (command) => {
    expect(decision(command), command).toBeNull();
  });

  it('BATCH-S26 r2: nameBuiltAtRunTime reads the name position only (pure)', async () => {
    const SW = await import('../../../../plugin/scripts/orchestrator/lib/approval/shellWrites.js');
    const hit = (s: string) => SW.nameBuiltAtRunTime(s);
    expect(hit('export P=$HOME/bin')).toBe(false);
    expect(hit('declare -x A=$(pwd)')).toBe(false);
    expect(hit('read -r line')).toBe(false);
    expect(hit('Set-Variable -Name x -Value $y')).toBe(false);
    expect(hit('export $X=1')).toBe(true);
    expect(hit('x; local -n r=$1')).toBe(true);
    expect(hit('mapfile -t $a')).toBe(true);
    expect(hit('for $n in a; do :; done')).toBe(true);
    expect(hit('(printf -v$n x)')).toBe(true);
    expect(hit('Set-Variable -Name ($a+$b) -Value 1')).toBe(true);
    expect(hit('T+MP=1')).toBe(true);
    // BATCH-S26 r3 (tests M1): . and source only at command position.
    expect(hit('cp -r . x')).toBe(false);
    expect(hit('tar -C d -xf a.tar .')).toBe(false);
    expect(hit('. ./env.sh')).toBe(true);
    expect(hit('timeout 10 source x')).toBe(true);
    expect(hit('(source x)')).toBe(true);
    expect(hit('`. x`')).toBe(true);
  });
});
