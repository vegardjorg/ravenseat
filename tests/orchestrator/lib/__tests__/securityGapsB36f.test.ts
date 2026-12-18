// =============================================================
// securityGapsB36f.test.ts: AUD-B3-6F, the security gaps the AUD-B3-6 review left (pure logic, no process starts).
//   - cli/heavy.mjs shellWord: a word is joined back as the shell reads it as the same one word (sh: '…' with '\'';
//     cmd.exe: "…" with the trailing backslashes doubled; a " of its own has no safe cmd.exe form: null).
//   - ownerPending.js isQueueStep: each launcher with its own flags (env -i, sudo -u, npx --yes, pwsh -Command …).
//   - approval/shellWrites.js tempWord: PowerShell's env: names ignore case, so Set-Item env:tmp changes $env:TMP.
// The search skip and the text values of lib/gateEvidence.js are in gateEvidence.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

import * as AA from '../../../../plugin/scripts/orchestrator/lib/approvalAsk';
import { isQueueStep } from '../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending';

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
      const line = `${launcher} ${'-u '.repeat(40)}x`;
      const t0 = Date.now();
      expect(isQueueStep(line), line).toBeNull();
      expect(Date.now() - t0, line).toBeLessThan(500);
    }
    expect(isQueueStep('sudo -u -u ravenseat fill')).toBe('fill');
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
