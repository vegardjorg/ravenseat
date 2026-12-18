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
    'rm -rf "$TMP/../.claude/projects"',
    'rm -rf "$TMP\\..\\.claude"',
  ])('still asks: %s', (command) => {
    expect(decision(command), command).toBe('ask');
  });

  it.each(['Remove-Item "$env:TMP\\x.log"', 'Remove-Item -Recurse "$env:TMP\\run-1"', 'rm -f "$TMP/x.log"'])('a plain read passes: %s', (command) => {
    expect(decision(command), command).toBeNull();
  });
});
