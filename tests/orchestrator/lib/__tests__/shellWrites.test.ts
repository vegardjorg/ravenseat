// SHELLWRITES-QUOTE-FP-1 (outside audit 18.12, claim 1): the owner record guard read a backtick pair or a $(…) inside
// single quotes as a command substitution, so a commit message or a node script asked in the main session. Bash and
// PowerShell never expand inside single quotes. A PowerShell assignment and an if (…) block read as a run-time command
// word asked too. A real substitution outside single quotes still asks.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import path from 'node:path';

import * as SW from '../../../../plugin/scripts/orchestrator/lib/approval/shellWrites';
import * as SC from '../../../../plugin/scripts/orchestrator/lib/shellCommands';

const join = path.join;

describe('SHELLWRITES-QUOTE-FP-1: single quotes are literal text', () => {
  const proj = path.resolve('/home/fake-user/.claude/projects/c--work-repo');
  const transcript = join(proj, '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string) => SW.ownerRecordShellFinding(command, where);

  it.each([
    "git commit -m 'fix `eval` in the parser' -- a.js",
    "git commit -m 'run `rm -rf x` by hand' -- a.js",
    "git commit -m 'use $(eval x) in docs' -- a.js",
    "node -e 'console.log(`count ${1 + 1}`)'",
    "echo 'a `b` c' \"plain\" 'd $(e) f'",
    "echo \"it's\" 'fix `eval`'",
    '$a = 1; if ($a) { Write-Output $a }',
    "$msg = 'x'; if ($msg -eq 'x') { Write-Output 'ok' }",
    // general-RV5: a # after the condition, as a comment or inside a word, takes nothing from it
    'if ($c) { Write-Output ok } # note',
    'if ($c) { git show url#frag }',
  ])('a literal line passes: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  it.each([
    'echo `eval x`',
    // PowerShell reads no \ escape, so the quote pairs differ and the backtick pair is outside quotes there
    "echo \\' 'fix `eval`'",
    'echo $(eval x)',
    'echo "fix `eval x`"',
    'echo "$(eval x)"',
    "echo \"it's `eval x`\"",
    "echo \\'`eval x`\\'",
    "echo 'a' `eval x` 'b'",
    "echo \"a\\\" '$(eval x)' \"",
    "echo \"a`\" '$(eval x)' \"",
    "echo 'open `eval x`",
    'if ($c) { x }; $c',
    'if ($c) { & $c }',
    'if ($c)\nthen x; fi',
    'if ($c) { x }\n($c)',
    "echo \\\" ; $c ; echo \"if ($c) {\"",
    "echo $'\\'' ; $c ; echo 'if ($c) {'",
    'if ($c > ' + "'" + data + "/owner-said-spent/x') { x }",
    // AUDIT-1812E-HOTFIX-1 (a) bash's $'…' ends at an unescaped quote, (b) PowerShell's curly quotes, (c) a $( body's
    // end never flips the double quote state, (d) a condition in a # comment exempts nothing.
    "echo $'\\'' $(eval x) ''",
    "echo \\$'\\' $(eval x) ''",
    'echo “ \'$(eval x)\' ”',
    'echo „ \'$(eval x)\' ”',
    "echo $(echo '(') \" ) ' $(eval x) ' \"",
    'c=rm; $c -rf /x # <( if ($c) { )',
    // general-RV5: curly single quotes hide a body in PowerShell only (bash runs it), and any # before a condition,
    // also inside a word, ends the reading (fail closed)
    'echo ‘$(eval x)’',
    'git show url#frag; if ($c) { x }',
  ])('a substitution or a run-time command word outside single quotes still asks: %s', (command) => {
    expect(finding(command)?.decision, command).toBe('ask');
  });
});

// PWSH-ASSIGN-RED-1: PowerShell's `$id=$null` (a constant, no space) and a loop variable as a block's first statement
// are expression statements; a value from a command, a name bash can set, or a call through the variable still asks.
describe('PWSH-ASSIGN-RED-1: a constant assignment and a block value are no command word', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, env = {}) => SW.ownerRecordShellFinding(command, { ...where, env: { ...where.env, ...env } });

  it.each([
    '$id=$null; git log -1',
    '$ok=$TRUE; $n=3; $x=-1.5; git status',
    'foreach ($n in 1..3) { $n }',
    '$id=$null; gh run list --limit 1; git log -1; foreach ($n in 1..3) { $n }',
  ])('passes: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  it.each([
    '$id=rm x',
    '$id=$c; git log -1',
    'id=rm; $id=$null',
    'foreach ($n in 1..3) { $n; & $n }',
    'foreach ($n in 1..3) { & $n }',
    '{ $n }',
  ])('asks: %s', (command) => {
    expect(finding(command)?.decision, command).toBe('ask');
  });

  it('a name the environment sets stays a run-time command word', () => {
    expect(finding('$id=$null; git log -1', { id: 'rm' })?.decision).toBe('ask');
  });
});

// SHELL-READ-FP-1 (FR-168): a line of only static .NET getter calls with literal arguments, piped at most to readers, is
// a read. Everything else that starts with a [Type]:: word is still a command word the guard cannot read.
describe('SHELL-READ-FP-1: a static .NET getter read is no run-time write', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string) => SW.ownerRecordShellFinding(command, where);
  const GET = '[Environment]::GetEnvironmentVariable("Path", "User")';

  it.each([
    `${GET} -split ";" | Select-String -SimpleMatch "agy"`,
    GET,
    `${GET}; [System.IO.File]::Exists('C:\\x y\\agy.exe')`,
    `${GET}\n[IO.Path]::GetFullPath("a")`,
    "[Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::User) -split ';' | sort-object | select-object -First 5",
    '[environment]::getenvironmentvariables() | Out-String',
    `pwsh -NoProfile -c '${GET}'`,
  ])('passes: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  it.each([
    '[IO.File]::WriteAllText("x", "y")',
    '[System.IO.File]::Delete("x")',
    '[IO.Path]::GetTempFileName()',
    '[Environment]::SetEnvironmentVariable("a", "b", "User")',
    `${GET}; [IO.File]::WriteAllText("x", "y")`,
    `${GET} | Set-Content x`,
    `${GET} | Out-File x`,
    `${GET} > x`,
    `${GET} | Remove-Item`,
    `${GET} | ForEach-Object { & $_ }`,
    `${GET} | iex`,
    `& (${GET})`,
    `. (${GET})`,
    `& ${GET}`,
    '[Environment]::GetEnvironmentVariable($(rm x))',
    '[Environment]::GetEnvironmentVariable("$(rm x)")',
    '[Environment]::GetEnvironmentVariable("a\u201d); rm x; (\u201c")',
    `echo "a; ${GET}"; $c x`,
    `${GET}; $c x`,
    '$c x',
    '[Environment]::$m("x")',
    '[Foo.Environment]::GetEnvironmentVariable("x")',
  ])('asks: %s', (command) => {
    expect(finding(command), command).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
  });

  // REVIEW-SMALL-PACK-1 (M1): blank lines between the calls doubled the time per call when something else ended the line.
  it.each([';', ' ; ', '; ', '\n', '\r\n', '\n\n', '\r\n\r\n', ' \n\t\n ', ';\n\n', '\n\n; '])('every separator form reads the same: %j', (sep) => {
    expect(finding([GET, GET, GET].join(sep))).toBeNull();
    expect(finding(`${[GET, GET, GET].join(sep)}${sep}$c x`)).toMatchObject({ decision: 'ask' });
  });

  it('calls next to each other with no separator are not that read', () => {
    for (const sep of ['', ' ', '\t']) expect(finding([GET, GET].join(sep)), JSON.stringify(sep)).toMatchObject({ decision: 'ask' });
  });

  // 22 first: with the old pattern it is slow but ends (about 0.4 s), so the test turns red instead of hanging on 40.
  // `( )`: the space inside empty parentheses had two readings as well.
  it.each([
    [22, '()'],
    [40, '()'],
    [22, '( )'],
    [40, '( )'],
  ])('%i calls %s with blank lines between them and another end take under 100 ms', (n, end) => {
    const call = `[Environment]::GetLogicalDrives${end}`;
    expect(finding(`${call}\n\n${call}`)).toBeNull();
    const line = `${Array(n).fill(call).join('\n\n')}\n\n$c x`;
    expect(line.length).toBeLessThanOrEqual(2000);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const from = performance.now();
      expect(finding(line)).toMatchObject({ decision: 'ask' });
      best = Math.min(best, performance.now() - from);
    }
    // The old pattern took about 400 ms for 22 calls; 100 leaves room for a loaded machine.
    expect(best).toBeLessThan(100);
  });

  it('a line of only getters over 2000 characters is read as before, so it asks', () => {
    const line = (n: number) => Array(n).fill(GET).join('; ');
    const short = line(36);
    const long = line(37);
    expect(short.length).toBeLessThanOrEqual(2000);
    expect(long.length).toBeGreaterThan(2000);
    expect(finding(short)).toBeNull();
    expect(finding(long)).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
  });
});

// FRICTION-READS-1 (FR-174): a pipeline of only listed PowerShell read commands, whose blocks hold only $_ values,
// literals and comparisons, writes nothing. A parenthesis before $_ made the guard read it as a command word.
describe('FRICTION-READS-1: a PowerShell read with $_ in a block is no write', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  // The list counts on Windows only, so the platform is given here and each row reads the same on every system.
  const finding = (command: string, platform = 'win32') => SW.ownerRecordShellFinding(command, { ...where, platform });
  const EVENTS ="Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=(Get-Date).AddHours(-3)}";
  const FILTER = "Where-Object { ($_.ProviderName -match 'Kernel-Power|Kernel-General') -and ($_.Id -in 1,42) }";
  const READ = `${EVENTS} | ${FILTER}`;
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };

  it.each([
    // The power log read of 22.12 07:16, as it was typed.
    `${EVENTS} | Where-Object { $_.ProviderName -match 'Kernel-Power|Power-Troubleshooter|Kernel-General' } | Select-Object -First 25 TimeCreated, Id, ProviderName, @{n='Msg';e={($_.Message -split "\`n")[0]}} | Format-List`,
    READ,
    `${READ} | Select-Object TimeCreated, Id | Format-Table -AutoSize`,
    `${EVENTS} |\n  Where-Object { !($_.Id -eq 1) } |\n  Sort-Object TimeCreated`,
    "Get-Process | Where-Object { ($_.CPU -gt 10.5) -or ($_.Name -eq 'node') } | Measure-Object",
    'Get-ChildItem C:\\x -Recurse | Where-Object { ($_.LastWriteTime -gt (Get-Date).AddDays(-1)) }',
  ])('passes: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  // Review r3 (security M1): zsh reads `e={(…)` as part of the word, so it may run what bash refuses. Off Windows the
  // line may be a zsh line, so there it is read word by word, as on main.
  it.each(['darwin', 'linux'])('is held as before on %s, where zsh may run the line', (platform) => {
    for (const c of [READ, "Get-Process | Select-Object @{n='a';e={($_.Id) 'rm' '-rf' 'scripts'}}"])
      expect(finding(c, platform), c).toMatchObject(ASKS);
  });

  // zsh may run a listed line, and `if ($a) {` too: a script handed to a named shell passes only when that is PowerShell.
  it('a script handed to a named shell passes only when that shell is PowerShell', () => {
    const read = 'Get-Process | Where-Object { ($_.Id -eq 1) }';
    const condition = 'if ($a) { Get-Process }';
    for (const script of [read, condition]) {
      for (const shell of ['zsh', 'bash', 'sh']) expect(finding(`${shell} -c '${script}'`), `${shell} ${script}`).toMatchObject(ASKS);
      for (const platform of ['win32', 'linux']) expect(finding(`pwsh -Command '${script}'`, platform), `${platform} ${script}`).toBeNull();
    }
    expect(finding(`pwsh -Command 'zsh -c "${read.replace('$', '\\$')}"'`)).toMatchObject(ASKS);
  });

  it('takes the platform of the machine when none is given', () => {
    const got = SW.ownerRecordShellFinding(READ, where);
    if (process.platform === 'win32') expect(got).toBeNull();
    else expect(got).toMatchObject(ASKS);
  });

  it.each([
    ['a write at the end', `${READ} | Set-Content x.txt`],
    ['a write to a file', `${READ} | Out-File x.txt`],
    ['a redirect', `${READ} > x.txt`],
    ['a delete', `${READ} | Remove-Item`],
    ['a write after it', `${READ}; Remove-Item x`],
    ['a write on the next line', `${READ}\nRemove-Item x`],
    ['a write before it', `Remove-Item x; ${READ}`],
    ['an unknown command first', `Get-Foo | ${FILTER}`],
    ['an unknown command in the pipe', `${READ} | Foo-Bar`],
    ['a block that runs commands', `${READ} | ForEach-Object { ($_.Delete()) }`],
    ['a method call in the filter', 'Get-ChildItem x | Where-Object { ($_.Delete()) }'],
    ['a method call with a space', 'Get-ChildItem x | Where-Object { ($_.Delete ()) }'],
    ['a command in the filter','Get-ChildItem x | Where-Object { ($_.Id -eq 1) -or (Remove-Item x) }'],
    ['a call through $_', 'Get-ChildItem x | Where-Object { (& $_.Name) }'],
    ['a run-time string', 'Get-ChildItem x | Where-Object { ($_.Name -eq "$(rm x)") }'],
    ['a block line bash runs', "Get-Process | Where-Object {\n'rm' 'x'\n($_.Id -eq 1) }"],
    ['a table value bash runs', "Get-Process | Select-Object @{a='b'; c='d'; e={ $_ 'rm' ($_.Id) }}"],
    ['a backtick pair bash runs','Get-ChildItem x | Where-Object { ($_.Name -eq "`rm x`n") }'],
  ])('is held as before, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it('a write to the spent owner record at the end of the read is held, with and without a parenthesis', () => {
    const spent = join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');
    for (const read of [READ, `${EVENTS} | Where-Object { $_.Id -eq 42 }`]) {
      expect(finding(`${read} | Set-Content ${spent}`), read).toMatchObject(ASKS);
      expect(finding(`${read} > ${spent}`), read).toMatchObject(ASKS);
    }
  });

  // Review r1 (security H1): bash may get the same line. There a `;` in a table ends a command and `e={$_.Id` is an
  // assignment, so the next word is a command; and `\"` ends no string. `scripts` holds the record, and no line names it.
  it.each([
    ['unspaced block', "Get-Process | Select-Object @{n='a';e={$_.Id 'rm' '-rf' 'scripts' 'x'}}"],
    ['spaced block', "Get-Process | Select-Object @{ n='a'; e={$_.Id 'rm' '-rf' 'scripts' } }"],
    ['nested shell', "Get-Process | Select-Object @{n='a';e={$_.Id 'bash' '-c' 'rm -rf scripts' 'x'}}"],
    ['two properties', "Get-Process | Select-Object @{n='a';e={$_.Id $_.Name 'rm' '-rf' 'scripts'}}"],
    ['Sort-Object', "Get-Process | Sort-Object @{n='a';e={$_.Id 'rm' '-rf' 'scripts' 'x'}}"],
    ['Where-Object after a table', "Get-Process | Where-Object @{n='a';e='b'} 'rm' '-rf' 'scripts'"],
    ['the first command', "Get-WinEvent -FilterHashtable @{LogName='System';ID=1} 'rm' '-rf' 'scripts'"],
    ['a word after a table', "Get-Process | Select-Object @{n='a';e='b'} rm -rf scripts"],
    ['a word after a table and a comma', "Get-Process | Select-Object @{n='a';e={$_.Id}}, rm -rf scripts"],
    ['a string bash closes later', 'Get-Process "C:\\" "; rm -rf scripts #"'],
    ['the same in Where-Object', 'Get-Process | Where-Object { $_.Path -eq "a\\" -or "; rm -rf scripts #" }'],
    ['the same in ForEach-Object', 'Get-Process | ForEach-Object { $_.Path "a\\" "; rm -rf scripts #" }'],
  ])('a line bash would run as a delete is held: %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  // Review r2 (reviewer and security H1), the rule: a listed line is a syntax error in bash, or holds only words that are
  // inert there. A table can set IFS, PATH and the like, and bash then splits `$_` into a command, so a table with no
  // `{ (…) }` or `(Get-Date).AddHours(n)`, which bash refuses, is never listed: it is read word by word, as on main.
  it.each([
    ['IFS in one table', "Get-Process | Select-Object @{n='xrmx-rfxscripts'; IFS='x'; e={ $_.Name }}"],
    ['IFS in the first of two tables', "Get-Process | Select-Object @{n='a'; IFS='x'; e={$_.Name}}, @{n='xrmx-rfxscripts'; e={ $_.Name }}"],
    ['IFS in the second of two tables', "Get-Process | Select-Object @{n='xrmx-rfxscripts'}, @{IFS='x'; e={ $_.Name }}"],
    ['PATH in a table', "Get-Process | Select-Object @{PATH='scripts'; e={ $_.Name }}"],
    ['a spaced lone property', "Get-Process | Select-Object @{n='a'; e={ $_.Name }}"],
    ['a spaced lone property beside a table bash refuses', "Get-Process | Select-Object @{n='a';e={ $_.Name }}, @{n='b';e={($_.Id -gt 1)}}"],
    ['a spaced lone property in a table bash refuses', "Get-Process | Select-Object @{n={($_.Id)}; e={ $_.Name }}"],
    ['an unspaced lone property', "Get-Process | Select-Object Id, @{n='a';e={$_.Name}} | Where-Object { ($_.Id -gt 1) }"],
    ['a table of literals', "Get-WinEvent -FilterHashtable @{LogName='System'; IFS='x'} | Where-Object { ($_.Id -eq 1) }"],
    ['a date bash reads as an array', "Get-WinEvent -FilterHashtable @{LogName='System'; IFS=(Get-Date)} | Where-Object { ($_.Id -eq 1) }"],
    ['a pipe that is a file name in bash, so the line ends there', 'Get-ChildItem C:\\|\nWhere-Object { ($_.Id -eq 1) }'],
    ['a carriage return after a pipe, a command word in bash', 'Get-Process |\r\nWhere-Object { ($_.Id -eq 1) }'],
  ])('a line bash does not refuse, with a word that is not inert there, is not listed: %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    ['a block with a parenthesis', "Get-Process | Select-Object Id, @{n='a';e={($_.Name)}} | Where-Object { ($_.Id -gt 1) }"],
    ['a blank before it, and a special name', "Get-Process | Select-Object @{IFS='x';e={ ($_.Name) }}, @{n='b';e={($_.Id -gt 1)}}"],
    ['a date call, and options after the table', `${EVENTS} -ErrorAction SilentlyContinue -MaxEvents 50 | ${FILTER}`],
    ['no table: every word is an argument', 'Get-ChildItem C:\\ | Where-Object { !($_.Id -eq 1) }'],
  ])('a line bash refuses, or with only inert words, passes: %s: %s', (_why, command) => {
    expect(finding(command), command).toBeNull();
  });

  // One way only to read a line: a pattern with two doubles its time per item, and these end in the test's own time-out.
  it.each([
    ['many filters', `${READ}${" | Where-Object { ($_.Id -in 1,42) -and ($_.Name -like 'a') }".repeat(25)} | Foo-Bar`],
    ['a list with spaces', `Get-Process 'a'${" , 'a'".repeat(27)} | ${FILTER} | Foo-Bar`],
    ['a list with a space after the comma', `Get-Process 'a'${", 'a'".repeat(27)} | ${FILTER} | Foo-Bar`],
    ['numbers in a block', `Get-Process | Where-Object { ($_.Id -in ${'1 , '.repeat(200)} 1) & }`],
    ['a table', `Get-Process | Select-Object ${"@{a='b';c='d'}, ".repeat(60)} Id | ${FILTER} | Foo-Bar`],
    ['a table bash refuses', `Get-Process | Select-Object ${"@{a='b';c='d';e={($_.Id)};f='g'}, ".repeat(40)} Id | ${FILTER} | Foo-Bar`],
    ['a table with many keys', `Get-Process | Select-Object @{${"a='b' ; ".repeat(150)}c={($_.Id)} & } | Foo-Bar`],
    ['blanks', `Get-Process${' '.repeat(800)}|${' '.repeat(800)}${FILTER} | Foo-Bar`],
  ])('a long line that fails at its end is read to the end and held: %s', (_why, line) => {
    expect(line.length).toBeLessThanOrEqual(2000);
    expect(finding(line)).toMatchObject(ASKS);
  });
});

// PS-READ-HOLD-1 (FR-205): a read that keeps a value in a variable and shows it in a string was held three times over: on
// `$c=` before the parenthesis, on the string that stands alone, and on `$_.Name` inside "$($_.Name)". Bash refuses such a
// line whole (a `(` after a word, a word after a `)`), so only PowerShell runs it, and there none of the three is a command.
describe('PS-READ-HOLD-1: a PowerShell read that shows variables is no write', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, platform = 'win32', env = {}) =>
    SW.ownerRecordShellFinding(command, { ...where, platform, env: { ...where.env, ...env } });
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };
  const LOAD = '$c=(Get-CimInstance Win32_Processor).LoadPercentage';
  const NODES = "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node' } | Select-Object -First 5";
  const SHOW = 'ForEach-Object { "$($_.ProcessId) $($_.Name)" }';
  // The line of 26.12, as it was typed.
  const READ = `${LOAD}; "CPU $c"; ${NODES} | ${SHOW}`;

  it.each([
    ['the line of FR-205', READ],
    ['the assignment alone', LOAD],
    ['spaces around the =', '$c = (Get-Process node).Count; "$c processes"'],
    ['a string before it', `"load"; ${LOAD}; "CPU $c"`],
    ['a property of the variable', '$p=(Get-Process | Sort-Object CPU)[-1]; "top: $($p.Name) in C:\\x"'],
    ['the show block', `${LOAD}; ${NODES} | ForEach-Object { $_.Name }`],
    ['PL-FINDING-457, an index on a read', '(Get-Content x)[0..80]'],
    ['an index with a reader after it', "(Get-Content 'a b.txt')[0..80] | Select-String -Pattern 'x'"],
    ['a script for PowerShell', `pwsh -NoProfile -Command '${LOAD}; "CPU $c"'`],
  ])('passes, %s: %s', (_why, command) => {
    expect(finding(command), command).toBeNull();
  });

  it('PL-FINDING-457: $env:CI=1 passes as $env:CI = 1 does, on every system', () => {
    for (const platform of ['win32', 'linux']) {
      for (const c of ['$env:CI=1; npm test', '$env:CI = 1; npm test', '$env:CI=$null']) expect(finding(c, platform), c).toBeNull();
      // bash runs the value of $env there when something sets it
      expect(finding('$env:CI=1', platform, { env: 'rm' })).toMatchObject(ASKS);
      for (const c of ['env=rm; $env:CI=1', '$env:CI=$c', '$env:CI=rm x', '$env:$c=1']) expect(finding(c, platform), c).toMatchObject(ASKS);
    }
  });

  it.each([
    ['PowerShell, a call', '& $cmd args'],
    ['PowerShell, a call through a set name', "$x = 'Set-Content'; & $x file"],
    ['PowerShell, a call after the read', `${READ}; & $c file`],
    ['PowerShell, a call of a string', `${LOAD}; & "$c" file`],
    ['PowerShell, a dot call of a string', `${LOAD}; . "$c" file`],
    ['PowerShell, a call in the block', `${LOAD}; ${NODES} | ForEach-Object { & $_.Name }`],
    ['PowerShell, a call in a string', `${LOAD}; "$(& $c file)"`],
    ['PowerShell, a call in the parenthesis', '$c=(& $x file).Count'],
    ['PowerShell, a pipe into a variable', `${LOAD}; ${NODES} | & $c`],
    ['PowerShell, a call that looks like an assignment', '$env:CI = 3; & $env:CI=1 file'],
    ['PowerShell, the same with a plain name', '$x = 3; & $x=1 file'],
    ['PowerShell, the same with a blank', '$x = 3; & $x = file'],
    ['PowerShell, the same after a pipe', 'Get-Process | & $env:CI=1 file'],
    ['bash, a name a quote splits', "en='rm x '; $en\"\"v:CI=1"],
    ['bash, a plain name a quote splits', "i='rm x '; $i''d=1"],
    ['bash, a split name with a blank after it', "i='rm x '; $i\"\"d = 1"],
    // Fix round 1 (M1): a backtick pair over a ; splits it too; PowerShell reads each backtick as an escape there
    ['bash, a name a backtick splits', "en='rm x'; $en`v:CI=1;`"],
    ['bash, a plain name a backtick splits', "i='rm x'; $i`d=1;`"],
    ['bash, a backtick split with a blank after it', "i='rm x'; $i`d = 1;`"],
    ['bash, a backtick right after the $', '$`env:CI=1;`'],
    // Fix round 2 (L1): the same pair in a name with no $, in the = of its own, in a plain name and in a lead word
    ['bash, a plain word a backtick splits', 'r`=1;echo m` f'],
    ['bash, a backtick before a lone =', '$x `= foo; echo rm` f'],
    ['bash, a command name a backtick splits', 'r`echo m;` f'],
    ['bash, a lead word a backtick splits', 'ti`me; echo` f'],
    ['bash, the same behind find -exec', 'find . -exec r`=1;echo m` f'],
    ['PowerShell, a call in a called block', '& { $x = 1; & $x=1 file }'],
    // Fix round 1 (L1): PowerShell 7 reads &&& as && and then a call
    ['PowerShell, a call right after &&', 'git status &&&$x=1 file'],
    ['PowerShell, a call after && and a blank', 'git status && &$env:CI=1 file'],
    ['bash, a variable', '$x file'],
    ['bash, a set variable', 'x=rm; $x file'],
    ['bash, a string', '"$x" file'],
    ['bash, a string with a blank', '"CPU $c"'],
    ['bash, a string before another command', '"CPU $c"; git status'],
    ['bash, the $_ of the last command', 'echo rm; "$($_ file)"'],
    ['bash, a variable after the read', `${READ}; $x file`],
    ['bash, a line before the read runs first', `"$x"\n${READ}`],
    ['bash, a line after the read', `${READ}\n$x file`],
  ])('a command word that is a variable is held, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    ['a redirect', `${READ} > x.txt`],
    ['a redirect in the parenthesis', '$c=(Get-Process > x.txt).Count'],
    ['a write cmdlet in the pipe', `${READ} | Set-Content x.txt`],
    ['a write cmdlet after it', `${READ}; Remove-Item x`],
    ['a write cmdlet before it', `Remove-Item x; ${READ}`],
    ['a write cmdlet in the parenthesis', '$c=(Remove-Item x).Count'],
    ['a write cmdlet in a string', `${LOAD}; "$(Remove-Item x)"`],
    ['a write cmdlet in the block', `${LOAD}; ${NODES} | ForEach-Object { Remove-Item $_.Name }`],
    ['a method call kept in a variable', '$c=(Get-Item x).Delete()'],
    ['a method call with a blank', '$c=(Get-Item x).Delete ()'],
    ['a method call in a string', `${LOAD}; "$($c.Delete())"`],
    ['a method call in the block', `${LOAD}; Get-Item x | ForEach-Object { "$($_.Delete())" }`],
    ['a static call', '$c=([IO.File]::Delete("x")).Count'],
  ])('a line with a write in it is held as before, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    ['an open quote', `${LOAD}; "CPU $c`],
    ['an open parenthesis', '$c=(Get-Process'],
    ['a quote only bash escapes', `${LOAD}; "a\\"; $x file; "b"`],
    ['a quote only PowerShell escapes', `${LOAD}; "a\`"; $x file; "b"`],
    ['a backtick pair', `${LOAD}; "\`$x file\`"`],
    ['a curly quote', `${LOAD}; "a\u201d; $x file; \u201cb"`],
    ['a comment', `# ${READ}\n$x file`],
    ['an unknown command', `$c=(Get-Foo).Count; "CPU $c"`],
    ['an index known at run time', '(Get-Content x)[$i]'],
    ['a variable in braces', `${LOAD}; "\${c}"`],
    ['an escaped end of the parenthesis', '(Get-Content x\\)[0]'],
    ['more than 2000 characters', `${LOAD}; "${'x'.repeat(2000)} $c"`],
  ])('a line the guard cannot read is held, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it('an assignment after && and a value with an escape still pass', () => {
    for (const c of ['git status && $x=1', '$x=`1; git status', 'A=`date; echo x` npm test', 'env "A=1" npm test']) expect(finding(c), c).toBeNull();
  });

  // Fix round 2 (M1): the & calls the block, and the first statement in it is an assignment as anywhere else.
  it.each([
    '& { $x = 1; npm test }',
    '& { $x=1; npm test }',
    '& { $env:CI=1; npm test }',
    'git status; & { $x = Get-Process; npm test }',
    "pwsh -NoProfile -Command '& { $x = 1; npm test }'",
  ])('an assignment first in a called block passes: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  // The hook's own decision function, imported as a library (as guardsUnparsedFlow.test.ts does), so no process starts.
  // The passes are the main session's: a queue agent also meets the hook's unread-command rule (lib/pushGuard.js).
  it('the push guard hook lets the main session read and denies a queue agent the call', async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const { clientFor } = await import('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
    const agent = { agent_type: 'ravenseat:track', agent_id: 'a-read' };
    const hook = (command: string, who = {}) => {
      const payload = { ...who, tool_name: 'PowerShell', tool_input: { command }, cwd: repo };
      const { decision, rule } = decideShell(clientFor().hooks.read(payload), {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root: repo, controlFiles: { guard: true }, guards: {} },
        guardedTypes: () => new Set(['ravenseat:track']),
        git: () => null,
        dataFolder: () => data,
        configFile: () => join(repo, 'queue.config.json'),
        env: where.env,
        readEnvironment: () => null,
        logSecretRead: () => undefined,
      });
      return { decision: decision ?? null, rule: rule ?? null };
    };
    const held = { decision: 'deny', rule: 'owner-record-write' };
    const passes = { decision: null, rule: null };
    expect(hook('$env:CI=1')).toEqual(passes);
    // The list counts on Windows only.
    if (process.platform === 'win32') expect(hook(READ)).toEqual(passes);
    // GUARD-READ-LIST-1: the row per item too.
    const rows = 'Get-Process | ForEach-Object { [pscustomobject]@{N=$_.Name;MB=[int]($_.WS/1MB)} }';
    if (process.platform === 'win32') expect(hook(rows)).toEqual(passes);
    expect(hook(`${rows}; & $c file`, agent)).toEqual(held);
    expect(hook(`${READ}; & $c file`, agent)).toEqual(held);
    expect(hook('$x = 3; & $x=1 file', agent)).toEqual(held);
  });

  // zsh reads `=(…)` and `(…)[…]` in its own way, so where the line may be zsh's it is read word by word, as before.
  it('counts only where PowerShell or bash runs the line', () => {
    for (const platform of ['darwin', 'linux']) for (const c of [READ, '(Get-Content x)[0..80]']) expect(finding(c, platform), c).toMatchObject(ASKS);
    for (const shell of ['zsh', 'bash', 'sh']) expect(finding(`${shell} -c '${LOAD}; "CPU $c"'`), shell).toMatchObject(ASKS);
  });

  it('a long line that fails at its end is read fast', () => {
    for (const line of [
      `${LOAD}${'; "CPU $c $($_.Name)"'.repeat(80)}; $x file`,
      `${LOAD}${`; ${NODES}`.repeat(15)}; $x file`,
      `$c=(Get-Process${' a'.repeat(900)}; $x file`,
      `${LOAD}${' '.repeat(1800)}$x file`,
    ]) {
      expect(line.length).toBeLessThanOrEqual(2000);
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const from = performance.now();
        expect(finding(line)).toMatchObject(ASKS);
        best = Math.min(best, performance.now() - from);
      }
      expect(best, line.slice(0, 80)).toBeLessThan(200);
    }
  });
});

// GUARD-READ-LIST-1 (FR-234): a pipeline that builds a [pscustomobject] row per item was held on the `$_` right after
// `[int](`. Bash refuses such a line whole (a `(` after the word `MB=[int]`), so only PowerShell runs it, as a value.
describe('GUARD-READ-LIST-1: a PowerShell read that builds a row per item is no write', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, platform = 'win32') => SW.ownerRecordShellFinding(command, { ...where, platform });
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };
  const spent = join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');
  const GROUPS = 'Get-Process | Group-Object ProcessName';
  const SUM = '[int](($_.Group | Measure-Object WorkingSet64 -Sum).Sum/1MB)';
  const row = (table: string) => `${GROUPS} | ForEach-Object { [pscustomobject]@{${table}} }`;
  // The line of 27.12, as it was typed.
  const READ = `${row(`N=$_.Name;C=$_.Count;MB=${SUM}`)} | Sort-Object MB -Descending | Select-Object -First 14 | Format-Table -AutoSize | Out-String`;

  it.each([
    ['the line of FR-234', READ],
    ['the row alone', row(`MB=${SUM}`)],
    ['blanks in the table', row(` N = $_.Name; MB = [int]( $_.WS / 1MB ); T = 'a' `)],
    ['a line break after a pipe', READ.replace(/ \| /, ' |\n  ')],
    ['a script for PowerShell', `pwsh -NoProfile -Command '${READ}'`],
  ])('passes, %s: %s', (_why, command) => {
    expect(finding(command), command).toBeNull();
  });

  it.each([
    ['a call in the block', `${GROUPS} | ForEach-Object { & $_.Name }`],
    ['a dot call beside a cast', row(`MB=${SUM};N=. $c`)],
    ['a call before the row', `${GROUPS} | ForEach-Object { & $c; [pscustomobject]@{MB=${SUM}} }`],
    ['a call after the row', `${GROUPS} | ForEach-Object { [pscustomobject]@{MB=${SUM}}; & $c }`],
    ['a call as a value', row(`N=& $_.Name;MB=${SUM}`)],
    ['a call as a later value', row(`MB=${SUM};N=& $_.Name`)],
    ['a call in the cast', row('MB=[int](& $c x)')],
    ['a call in the inner pipe', row('MB=[int](($_.Group | & $c).Sum/1MB)')],
    ['a call after the line', `${READ}; & $c file`],
    ['a pipe into a variable', `${READ} | & $c`],
    ['bash, a variable before the line', `$c file; ${READ}`],
    ['bash, a line before it runs first', `$c file\n${READ}`],
    ['bash, a line after it', `${READ}\n$c file`],
    // No `[int](` here, so bash does not refuse the line: after `C= ` it runs the next word.
    ['bash, $_ after a blank', row('N=$_.Name;C= $_.Count')],
    ['bash, a cast after a blank', row('N=$_.Name;C= [int]$_.Count')],
    ['bash, a cast with no parenthesis beside a set IFS', row("IFS='x';C= $_.Name")],
  ])('a line where a shell could run a variable or a cast is held, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    ['a write in the block', `${GROUPS} | ForEach-Object { Set-Content ${spent} $_.Name }`],
    ['a write after the row', `${GROUPS} | ForEach-Object { [pscustomobject]@{MB=${SUM}}; Set-Content ${spent} 'a' }`],
    ['a write before the row', `${GROUPS} | ForEach-Object { Remove-Item ${spent}; [pscustomobject]@{MB=${SUM}} }`],
    ['a write as a value', row(`N=(Remove-Item ${spent});MB=${SUM}`)],
    ['a write in the inner pipe', row(`MB=[int](($_.Group | Set-Content ${spent}).Sum/1MB)`)],
    ['a redirect in the block', `${GROUPS} | ForEach-Object { [pscustomobject]@{MB=${SUM}} > ${spent} }`],
    ['a write at the end', `${READ} | Set-Content ${spent}`],
    ['a redirect at the end', `${READ} > ${spent}`],
  ])('a block or a line that writes in the data folder is held, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    ['a method call', row('MB=[int]($_.Delete())')],
    ['a method call on the inner read', row('MB=[int](($_.Group | Measure-Object WS -Sum).Delete())')],
    ['a member call by name', row('MB=[int](($_.Group | ForEach-Object Delete).Sum)')],
    ['a cast not listed', row('MB=[scriptblock]($_.Name)')],
    ['a static call', row("MB=[int]([IO.File]::Delete('x'))")],
    ['a key known at run time', row(`$c=1;MB=${SUM}`)],
    ['a run-time string', row(`N="$(rm x)";MB=${SUM}`)],
    ['a comment that hides the cast from bash', row(`C= $_.Name # ;MB=${SUM}`)],
    ['an unknown command first', READ.replace('Get-Process', 'Get-Foo')],
    ['an open parenthesis', row('MB=[int](($_.WS/1MB)')],
  ])('a row the guard cannot read is held as before, %s: %s', (_why, command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it('counts only where PowerShell or bash runs the line', () => {
    for (const platform of ['darwin', 'linux']) expect(finding(READ, platform), platform).toMatchObject(ASKS);
    for (const shell of ['zsh', 'bash', 'sh']) expect(finding(`${shell} -c '${READ}'`), shell).toMatchObject(ASKS);
  });

  it.each([
    '. $c file',
    '. $PROFILE',
    '. $ENVFILE',
    `${GROUPS} | ForEach-Object { . $_.Name }`,
  ])('the row list adds no new stop, a dot call passes as before: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });

  it('a long row that fails at its end is read fast', () => {
    for (const line of [
      `${row(`${`MB=${SUM};`.repeat(28)}N=1`)} | Foo-Bar`,
      `${row(`MB=[int](${'$_.WS / 1 + '.repeat(140)}1)`)} | Foo-Bar`,
      `${row(`MB=[int](($_.Group | Measure-Object${' a'.repeat(850)}).Sum)`)} | Foo-Bar`,
      `${row(`MB=${' '.repeat(1700)}${SUM}`)} | Foo-Bar`,
    ]) {
      expect(line.length).toBeLessThanOrEqual(2000);
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const from = performance.now();
        expect(finding(line)).toMatchObject(ASKS);
        best = Math.min(best, performance.now() - from);
      }
      expect(best, line.slice(0, 80)).toBeLessThan(200);
    }
  });
});

// GUARD-EDIT-TEXT-1 (FR-240): the '\'' in a mission text ended the quote for this reading, so the words after it became
// commands and `ravenseat edit <id> --json '…'` was held as a write to the owner records.
describe('GUARD-EDIT-TEXT-1: the quoted --json value of ravenseat edit is text in the Bash tool', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const transcript = join(path.resolve('/home/fake-user/.claude/projects/c--work-repo'), '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, bash = true) => SW.ownerRecordShellFinding(command, { ...where, bash });
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };
  const spent = join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');
  const quoted = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const edit = (json: object, id = 'T-1') => `ravenseat edit ${id} --json ${quoted(JSON.stringify(json))}`;

  // The two commands of 27.12, word for word.
  const FR240 = edit(
    {
      mission:
        'Background, data only: plans/codex-tre-proever-2026-12-27.md in the main tree, last section.\n\nlib/clients/codex/session.js accepts a turn as typed by the owner only when turn_trigger is "composer" or "remote_android" (TYPED). Real sessions of codex-cli 0.179.0 from 27.12 show "user" for a message from the person in the terminal, and "queue" for a message sent with codex queue. So today a yes in the Codex terminal is not recognised. That is friction for every Codex user in a terminal.\n\nFix:\n1. Accept "user". codex exec and subagents are already kept out by PERSON.\n2. Export one constant with the fixed wake message: "Ravenseat: the queue changed. Run ravenseat pulse-check." CDX-WAKE-1 sends exactly that text. A queue turn with exactly that text is a machine row that takes nothing away; it can carry no approval.\n3. Correct the comment on what is measured.\n\nDo not start codex. No new setting.\n\nFrom the review of CDX-OWNER-NOTE-1 (M3): session.js does not read CODEX_HOME, on purpose (its comment at line 17: the variable is the caller\'s word). Keep that. Only say in plugin/docs/clients.md, in one calm sentence, that with CODEX_HOME set the chat cannot be read, and what follows from it.\n\nFailure paths: a turn with an unknown mark -> as today, nobody knows the writer (test).',
      acceptance: [
        'A message whose turn has turn_trigger "user" in a session with source cli or vscode counts as the owner line (test with the rows of a real session, red on the old code)',
        'A turn with turn_trigger "queue" never counts as the owner, whatever its text (test)',
        'A queue turn whose whole text is the fixed Ravenseat wake message leaves an earlier owner line standing; any other queue text is treated as today (test of both)',
        "A turn that holds the wake text, or has an unknown mark, must never count as the owner's yes (test)",
      ],
    },
    'CDX-OWNER-WORD-1',
  );
  const AGY = edit(
    {
      title: "A yes in the Antigravity chat counts as the owner's yes",
      content_min: 30,
      acceptance: [
        "A USER_INPUT row with source USER_EXPLICIT in the conversation the call runs in is read as the owner's line, in the desktop app and in the terminal, with the reading rules used for Codex (test)",
        'A builder or reviewer that Ravenseat started never gives an owner line, also when its first row is USER_INPUT and USER_EXPLICIT (test)',
        'A SYSTEM_MESSAGE row, a row that does not parse and a row with an unknown writer return no owner line (test)',
        'A yes in another conversation never opens a step in this one (test)',
        'clients.md says in one calm paragraph how approval works in Antigravity and what the limit is (manual: read the paragraph)',
      ],
      mission:
        "Background: part 13.1 point 3 of plans/status-antigravity-orchestrator-2026-12-27.md in the main tree (measured by Antigravity itself on agy 1.6.4, not by us). The desktop app keeps its conversations under .gemini/antigravity/brain, agy -p under .gemini/antigravity-cli/brain, and agy cannot see the app's conversations. In the terminal version the two share a folder and look the same.\n\nThe owner decided on 27.12: the same trade-off as for Codex. A limit is fine when the user is told about it. So the chat is read in both the app and the terminal. What Ravenseat starts itself carries its marker (isMarked, as in policyCodex.js) and never counts as the owner. An agent that starts agy -p on its own outside Ravenseat is an edge case: describe it, build nothing against it.\n\nPattern: do what lib/clients/codex/session.js does for Codex, as a small reader for Antigravity. Reuse the rules in approval/transcript.js; write no second set of rules. The conversation is named by transcriptPath in the hook payload. Find out how a command that runs outside the hook knows its own conversation. If it cannot, let only the hook open the step and say so in the header.\n\nCheck first, before you build: how does the app store a subagent it started itself (invoke_subagent)? The raw logs are in C:/prosjekter/tester/rs-agy-34dcab23d/out (read only). If something in the file or the payload tells a subagent apart, use it. If nothing does, write that in the limits paragraph and go on.\n\nKeep it small: no new questions, no new settings, no new refusals. A yes that cannot be read falls back to the board, as today. State the limits in one calm paragraph in clients.md: an agent with an open shell can write local files, so this is a layer and not a wall.\n\nDo not read the owner's own conversations; use made-up fixtures with the field names from the report.\n\nFailure paths: no transcript, an unreadable row or an unknown folder -> no owner line, the board as today (test).",
    },
    'AGY-OWNER-APP-1',
  );
  const TEXT = { mission: "It's agreed; `$x` waits. (*) [a] {b} > c\n$(rm x)" };

  it('criterion 1: the recorded command of FR-240 passes, and so does the second one, also with the owner flags', () => {
    for (const c of [FR240, AGY, `${AGY} --by owner --owner-said 'ja' --reading 'AGY-OWNER-APP-1: yes'`]) expect(finding(c), c.slice(0, 60)).toBeNull();
  });

  it('a text with any sign in it passes, wherever --json stands in the call', () => {
    const json = quoted(JSON.stringify(TEXT));
    for (const c of [
      edit(TEXT),
      `ravenseat edit T-1 --json ${quoted(JSON.stringify(TEXT, null, 1))}`,
      `ravenseat edit T-1 --by owner --owner-said 'it'\\''s ok' --json ${json}`,
      `ravenseat edit T-1 --owner-said "yes, it's ok" --json ${json} --reading "T-1: yes"`,
      edit({ mission: `It's about ${spent}; never rm or touch it` }),
    ])
      expect(finding(c), c).toBeNull();
  });

  it('criterion 2: a real write on the same line is held, also through a variable as the command word', () => {
    for (const c of [FR240, edit(TEXT)])
      for (const write of [`rm ${spent}`, `$x ${spent}`, `X=rm; $X ${spent}`, `echo a > ${spent}`, '$(echo rm) y'])
        for (const line of [`${c}; ${write}`, `${c} && ${write}`, `${c}\n${write}`, `${c} | ${write}`, `${write}; ${c}`]) expect(finding(line), line.slice(-90)).toMatchObject(ASKS);
    for (const c of [`${edit(TEXT)} > ${spent}`, `${edit(TEXT)}>${spent}`, `${edit(TEXT)} "$($X ${spent})"`]) expect(finding(c), c).toMatchObject(ASKS);
  });

  it('a value that is not fully quoted is judged as before', () => {
    const json = quoted(JSON.stringify(TEXT));
    for (const c of [
      `ravenseat edit T-1 --json ${json}$x`,
      `ravenseat edit T-1 --json ${json}"$(rm x)"`,
      `ravenseat edit T-1 --json $x${json}`,
      `ravenseat edit T-1 --json ${json.slice(0, -1)}`,
      `ravenseat edit T-1 --json "{\\"mission\\":\\"$(rm ${spent})\\"}"`,
    ]) {
      expect(finding(c), c).toMatchObject(ASKS);
      expect(finding(c), c).toEqual(finding(c, false));
    }
  });

  it('any other call, a field that is run later, text that is no object, and any other tool are judged as before', () => {
    const json = quoted(JSON.stringify(TEXT));
    for (const c of [
      `ravenseat add --json ${json}`,
      `X=1 ravenseat edit T-1 --json ${json}`,
      `ravenseat heavy -- ravenseat edit T-1 --json ${json}`,
      `ravenseat edit T-1 # --json ${json}`,
      `ravenseat edit T-1 $x --json ${json}`,
      `ravenseat edit T-1 --bonus ${json}`,
      edit({ ...TEXT, done_when: 'npm test' }),
      `ravenseat edit T-1 --json ${quoted("it's; $x y")}`,
    ])
      expect(finding(c), c).toMatchObject(ASKS);
    for (const c of [FR240, AGY]) expect(finding(c, false)).toMatchObject(ASKS);
  });

  it('a long line that fails at its end is read fast', () => {
    for (const line of [`ravenseat edit ${"'a'\\''b' ".repeat(4000)}--json 'x`, `ravenseat edit T-1 --json ${"'a'\\'".repeat(8000)}x`, `ravenseat edit${' --json'.repeat(5000)}${' '.repeat(5000)}x`]) {
      const from = performance.now();
      SC.withoutEditText(line);
      expect(performance.now() - from, line.slice(0, 40)).toBeLessThan(500);
    }
  });
});

// GUARD-RECORD-TOOL-1: the hook knows which tool runs a line, so a PowerShell line is not also judged as bash (where the
// `$_.id` after `Id= ` would be a command), and a Bash line not as PowerShell. No known tool: both readings, as before.
describe('GUARD-RECORD-TOOL-1: a line is read as the shell that runs it', () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, tool: string | null = 'PowerShell', platform = 'win32') => SW.ownerRecordShellFinding(command, { ...where, tool, platform });
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };
  const spent = join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');
  const QUEUE = 'Get-Content scripts/.queue/queue.json -Raw | ConvertFrom-Json';
  const row = (table: string) => `${QUEUE} | ForEach-Object { [pscustomobject]@{ ${table} } }`;
  const READ = row('Id= $_.id; State= $_.status');

  const READS = [
    READ,
    `${READ} | Sort-Object Id -Descending | Format-Table -AutoSize`,
    `(${QUEUE}).tasks | Where-Object { $_.status -eq 'ready' -and -not $_.held } | Select-Object -First 5 id, title`,
    `$q = ${QUEUE}; $q.tasks[0].id; "count $($q.tasks.Count)"`,
    `$q = ${QUEUE}\nforeach ($t in $q.tasks) { if ($t.id -eq 'A') { [pscustomobject]@{Id=$t.id;N=[int]($t.n / 2)} } else { $t.title } }`,
    `Get-ChildItem ${spent} | % { [pscustomobject]@{ N= $_.Name; KB= $_.Length/1KB } }`,
    `$q = ${QUEUE}\r\n$q.tasks | % { [pscustomobject]@{ Id= $_.id; Odd= $_.n % 2 } }\r\n`,
  ];

  it.each(READS)('A1: a PowerShell read passes in the PowerShell tool: %s', (command) => {
    for (const platform of ['win32', 'linux', 'darwin']) expect(finding(command, 'PowerShell', platform), platform).toBeNull();
  });

  it('A1: the tool name reaches the check through the hook', async () => {
    const g = globalThis as Record<string, unknown>;
    const before = g.RAVENSEAT_HOOK_LIBRARY;
    g.RAVENSEAT_HOOK_LIBRARY = true;
    const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const HK = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const rule = (tool_name: string, command: string) => {
      const p = HK.read({ tool_name, tool_input: { command }, cwd: repo });
      return hook.decideShell(p, {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root: repo, guards: {} },
        guardedTypes: () => new Set(), dataFolder: () => data, configFile: () => join(data, 'none.json'), env: {}, readEnvironment: () => null, git: () => null,
      }).rule ?? null;
    };
    try {
      // A host that loads the hook as a library calls every shell Bash, so it names no tool here.
      expect(rule('PowerShell', READ)).toBe('owner-record-write');
      delete g.RAVENSEAT_HOOK_LIBRARY;
      expect(rule('PowerShell', READ)).toBeNull();
      expect(rule('Bash', READ)).toBe('owner-record-write');
      expect(rule('PowerShell', `${READ}; Remove-Item ${spent}`)).toBe('owner-record-write');
      expect(rule('Bash', `rm ${spent}`)).toBe('owner-record-write');
    } finally {
      if (before === undefined) delete g.RAVENSEAT_HOOK_LIBRARY;
      else g.RAVENSEAT_HOOK_LIBRARY = before;
    }
  });

  it.each([
    `Remove-Item ${spent}`,
    `${READ} | Set-Content ${spent}`,
    `${READ} > ${spent}`,
    `${READ}; Remove-Item scripts/.queue -Recurse`,
    `${READ}\nRemove-Item scripts/.queue -Recurse`,
    `${READ}; & $c ${spent}`,
    row(`Id= $_.id; N= Remove-Item ${spent}`),
    row(`Id= $_.id; N= (Remove-Item scripts/.queue -Recurse)`),
    row(`Id= $_.id; N= $_.Delete()`),
    row(`Id= $_.id; N= $_.'Delete'()`),
    row(`Id= $_.id; N= [IO.File]::Delete($_.id)`),
    row(`Id= $_.id; N= "$(Remove-Item scripts/.queue -Recurse)"`),
    `Get-ChildItem scripts/.queue | ForEach-Object { Remove-Item $_.FullName; $_.Name }`,
    `Get-ChildItem scripts/.queue | ForEach-Object { if ($_.Name) { 1 } Remove-Item $_.FullName; $_.Name }`,
    `Get-ChildItem scripts/.queue | ForEach-Object Delete; $_.Name`,
    `$q = ${QUEUE}; $q.Attributes = 'Normal'`,
    `Write-Output a\`b (Remove-Item scripts/.queue -Recurse) c\`d`,
    `Write-Output "\\" $(Remove-Item scripts/.queue -Recurse) "\\"`,
    // Fix round 1: a lone CR ends a statement, --% changes the quoting, % 'Delete' calls a method, > between backticks writes.
    `${READ}; Write-Output a\rRemove-Item scripts/.queue -Recurse`,
    `${READ}; Write-Output --% ' | Remove-Item scripts/.queue -Recurse '`,
    `$q = ${QUEUE}; $q.id; Get-ChildItem scripts/.queue | % 'Delete'`,
    'Write-Output a`b >$c d`e',
  ])('A2: a PowerShell line that writes, or that the guard cannot read, is held in its tool: %s', (command) => {
    expect(finding(command), command).toMatchObject(ASKS);
  });

  it.each([
    `rm ${spent}`,
    `echo a > ${spent}`,
    'X=rm; $X scripts/.queue',
    'r\\\nm -rf scripts/.queue',
    '# note \\\nrm -rf scripts/.queue',
    "cat <<'EOF'\na\\\nEOF\nrm -rf scripts/.queue",
    'echo `rm -rf scripts/.queue`',
    'echo "it\'s $(rm -rf scripts/.queue)"',
    "echo $$'\\' $(rm -rf scripts/.queue) ''",
    "cat <<EOF\n\\\" ' $(rm -rf scripts/.queue) '\nEOF",
    READ,
  ])('A2: a Bash line that writes, or that the guard cannot read, is held in its tool: %s', (command) => {
    expect(finding(command, 'Bash'), command).toMatchObject(ASKS);
  });

  it('text that is a command only in the other shell passes in its own', () => {
    for (const [tool, command] of [
      ['PowerShell', 'Write-Output "a`t$c`n"'],
      ['Bash', "echo \\' 'fix `eval`'"],
    ]) {
      expect(finding(command, tool), command).toBeNull();
      expect(finding(command, null), command).toMatchObject(ASKS);
    }
  });

  it('A3: with no known tool name the line is read both ways, as before', () => {
    expect(finding(READ, null)).toMatchObject(ASKS);
    for (const command of [...READS, `rm ${spent}`, 'Write-Output "a`t$c`n"', "echo \\' 'fix `eval`'", 'git status']) {
      const before = SW.ownerRecordShellFinding(command, { ...where, platform: 'win32' });
      for (const tool of [null, '', 'Shell', 'powershell', 'bash']) expect(finding(command, tool), `${tool}: ${command}`).toEqual(before);
    }
  });

  it('a script handed to a named shell is read both ways, except the one below', () => {
    expect(finding(`bash -c '${READ}'`)).toMatchObject(ASKS);
    expect(finding(`pwsh -c '${READ}'`)).toMatchObject(ASKS);
    expect(finding(`pwsh -c '${READ}'`, null)).toMatchObject(ASKS);
  });

  // GUARD-BONUS-TEXT-1 (FR-266): bash hands the one quoted word to PowerShell as it stands.
  const FREE = '$o=Get-CimInstance Win32_OperatingSystem; "free $($o.FreePhysicalMemory) KB"; Get-Process | Sort-Object WS -Descending | Select-Object -First 3 Name';
  it('a script of PowerShell reads in one single-quoted word passes in the Bash tool', () => {
    for (const c of [`powershell -NoProfile -Command '${FREE}'`, `powershell.exe -c '${FREE}'`, `pwsh -c '${READ}'`]) expect(finding(c, 'Bash'), c).toBeNull();
  });

  it('a script that can write, or that is not one single-quoted word, is held as before', () => {
    for (const c of [
      `powershell -c '${FREE}; Remove-Item ${spent}'`,
      `powershell -c '${FREE} > ${spent}'`,
      `powershell -c '${FREE}; & $c ${spent}'`,
      `powershell -c '${FREE}' > ${spent}`,
      `powershell -c '${FREE}'; rm ${spent}`,
      `powershell -c '${FREE}'; $x ${spent}`,
      `powershell -c "${FREE}"`,
      `powershell -c ${FREE}`,
      `powershell -c '${FREE};' '$o.id'`,
      `powershell -c '${FREE};'$x`,
      `# it's\npowershell -c ';${FREE} #'`,
      `bash -c '${FREE}'`,
      `bash -c 'powershell -c "${FREE}"'`,
      `bash -c '${FREE}; rm ${spent}'`,
    ])
      expect(finding(c, 'Bash'), c).toMatchObject(ASKS);
  });

  // Fix round 1 (M1): bash makes several words, or other words, of what stands outside the quotes.
  it.each([
    ['a brace list with a delete', `powershell -c '$o; { '"'"{x,"; }; Remove-Item scripts/.queue -Recurse #'"}`],
    ['a brace list after the quotes', `powershell -c '${FREE}'{a,b}`],
    ['a glob after the quotes', `powershell -c '${FREE}'*`],
    ['a glob between the quotes', `powershell -c '$o; Get-Content '*' -Raw'`],
    ['a plain letter beside the quotes', `powershell -c '${FREE}'x`],
    ['words from xargs', `cat list.txt | xargs powershell -c '${FREE}'`],
    ['words from xargs in the script', `cat list.txt | xargs -I% pwsh -c '$o; Get-Content %'`],
    ['words from xargs after a lead word', `cat list.txt | sudo xargs -n 1 powershell -c '${FREE}'`],
  ])('a script word that is not quoted whole, or that a pipe adds words to, is held as before: %s', (_name, c) => {
    expect(finding(c, 'Bash'), c).toMatchObject(ASKS);
  });

  // PL-FINDING-559: PowerShell runs the words before -c too when they are no switch of its own.
  it.each([
    `powershell Remove-Item scripts/.queue -Recurse -c '$o'`,
    `powershell {Remove-Item,scripts/.queue,-Recurse} -c '$o'`,
    `powershell -NoProfile Remove-Item scripts/.queue -c '$o'`,
    `powershell -NoProfile Bypass -c '$o'`,
    `powershell -ExecutionPolicy {Bypass,Remove-Item,scripts/.queue} -c '$o'`,
    `powershell -ExecutionPolicy Bypass Remove-Item -c '$o'`,
    `pwsh -ExecutionPolicy -c '$o'`,
    `pwsh -File a.ps1 -c '$o'`,
    `pwsh -Foo -c '$o'`,
  ])('a word before -c that is no known switch or its value: held as before: %s', (c) => {
    expect(finding(c, 'Bash'), c).toMatchObject(ASKS);
  });

  it('known switches and their values before -c still pass', () => {
    for (const c of [
      `powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command '${FREE}'`,
      `powershell.exe -nop -ep bypass -WindowStyle Hidden -OutputFormat Text -c '${FREE}'`,
    ])
      expect(finding(c, 'Bash'), c).toBeNull();
  });

  it('a long line that fails at its end is read fast', () => {
    for (const line of [`${row(`${'Id= $_.id; '.repeat(3000)}N= 1`)} | Foo-Bar`, `Get-Content ${'a '.repeat(20000)}"`, `${'('.repeat(20000)}`]) {
      const from = performance.now();
      finding(line);
      expect(performance.now() - from, line.slice(0, 40)).toBeLessThan(2000);
    }
  });
});

// GUARD-BONUS-TEXT-1 (FR-264): '\'' ended the quote for this reading, so a quoted line of code in a --bonus text became
// commands and the edit was held as a write to the owner records.
describe("GUARD-BONUS-TEXT-1: text with '\\'' in it is one argument in the Bash tool", () => {
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript: null, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string, tool: string | null = 'Bash') => SW.ownerRecordShellFinding(command, { ...where, bash: tool === 'Bash', tool });
  const ASKS = { decision: 'ask', rule: 'owner-record-write' };
  const spent = join(data, 'owner-said-spent', 'x').replace(/\\/g, '/');
  // The command of 27.12, word for word.
  const FR264 =
    "ravenseat edit REL-SMALL-1 --bonus 'From the review of QUOTA-PAUSE-REST-1: in lib/stuckSweep.js, after one resume refused by the usage limit pause, '\\''if (paused) continue'\\'' also skips the other sync actions, such as set <id> waiting for a task without an agent. Skip only when a.args[0] is '\\''resume'\\'', with a test in stuckSweep.test.ts.'";

  it('criterion 1: the call of FR-264 passes the hook', async () => {
    const g = globalThis as Record<string, unknown>;
    const before = g.RAVENSEAT_HOOK_LIBRARY;
    g.RAVENSEAT_HOOK_LIBRARY = true;
    const hook = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const HK = createRequire(import.meta.url)('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
    const decide = (command: string) =>
      hook.decideShell(HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: repo }), {
        k: { baseBranch: 'main', branchPrefix: 'queue/', root: repo, guards: {} },
        guardedTypes: () => new Set(), dataFolder: () => data, configFile: () => join(data, 'none.json'), env: {}, readEnvironment: () => null, git: () => null,
      });
    try {
      delete g.RAVENSEAT_HOOK_LIBRARY;
      const passed = decide(FR264);
      expect(passed.rule ?? null, passed.reason).toBeNull();
      expect(passed.decision).toBeNull();
      expect(decide(`${FR264}; rm ${spent}`).rule).toBe('owner-record-write');
    } finally {
      if (before === undefined) delete g.RAVENSEAT_HOOK_LIBRARY;
      else g.RAVENSEAT_HOOK_LIBRARY = before;
    }
  });

  it('any other call with such a text passes too, whatever signs the text holds', () => {
    for (const c of [`ravenseat finding "a (b)" --detail 'it'\\''s; $x > y # z'`, `git commit -m 'don'\\''t; $x' -- a.ts`, `echo it\\'s '$x; y'`]) expect(finding(c), c).toBeNull();
  });

  it('criterion 2: a real write after the text is still held', () => {
    for (const write of [`rm ${spent}`, `$x ${spent}`, `X=rm; $X ${spent}`, `echo a > ${spent}`, '$(echo rm) y'])
      for (const line of [`${FR264}; ${write}`, `${FR264} && ${write}`, `${FR264}\n${write}`, `${FR264} | ${write}`, `${write}; ${FR264}`]) expect(finding(line), line.slice(-90)).toMatchObject(ASKS);
    for (const c of [`${FR264} > ${spent}`, `${FR264}>${spent}`, `${FR264} >> '${spent}'`, `${FR264} "$($X ${spent})"`]) expect(finding(c), c).toMatchObject(ASKS);
    expect(finding(`rm 'it'\\''s' ${spent}`)).toMatchObject(ASKS);
    expect(finding(`bash -c 'echo '\\''a'\\''; rm ${spent}'`)).toMatchObject(ASKS);
  });

  it('an unclosed quote, or a line where the quotes can be read in more than one way, is judged as before', () => {
    for (const c of [
      FR264.slice(0, -1),
      `${FR264} '`,
      `${FR264} # it's`,
      `# '\necho 'a\\' b # '\nrm -rf scripts/.queue`,
      `echo \\\\'a' 'b'; rm -rf scripts/.queue`,
      `echo $'\\'' \\'; rm -rf scripts/.queue #'`,
      `${FR264} <<EOF\nit's\nEOF\nrm -rf scripts/.queue`,
    ])
      expect(finding(c), c.slice(-80)).toMatchObject(ASKS);
  });

  it('PowerShell ends the quote there, so its tool and an unknown tool are judged as before', () => {
    for (const tool of ['PowerShell', null]) expect(finding(FR264, tool)).toMatchObject(ASKS);
  });

  it('a long line that fails at its end is read fast', () => {
    for (const line of [`echo ${"'a'\\''b' ".repeat(8000)}'x`, `echo ${"\\'".repeat(20000)}\``]) {
      const from = performance.now();
      finding(line);
      expect(performance.now() - from, line.slice(0, 40)).toBeLessThan(2000);
    }
  });
});

// SHELLWRITES-PREFIX-1 (outside audit 18.12, claims 2-3): a lead word's flags and values hid the command after them,
// timeout was no lead word, and short shell flag forms (bash -ce, pwsh -com, pwsh -encoded) were missed.
describe('SHELLWRITES-PREFIX-1: lead word flags and short shell flag forms', () => {
  const proj = path.resolve('/home/fake-user/.claude/projects/c--work-repo');
  const transcript = join(proj, '0f1e2d3c-4b5a-6978-8a9b-cadbecfd0011.jsonl');
  const repo = path.resolve('/work/repo');
  const data = join(repo, 'scripts', '.queue');
  const tmp = path.resolve('/tmp-fake');
  const where = { transcript, folderOf: () => data, cwd: repo, tmp, env: { TMP: tmp, TEMP: tmp } };
  const finding = (command: string) => SW.ownerRecordShellFinding(command, where);
  const spent = join(data, 'owner-said-spent').replace(/\\/g, '/');

  it.each([
    `env -i rm -rf ${spent}`,
    `env -u HOME rm -rf ${spent}`,
    `env -- rm -rf ${spent}`,
    `command -p rm -rf ${spent}`,
    `sudo -u root rm -rf ${spent}`,
    `sudo -E -- rm -rf ${spent}`,
    `nice -n 5 rm -rf ${spent}`,
    `timeout 5 rm -rf ${spent}`,
    `timeout -s KILL 5s rm -rf ${spent}`,
    `nohup timeout --kill-after=1 5 rm -rf ${spent}`,
    `stdbuf -o L rm -rf ${spent}`,
    `exec -a x rm -rf ${spent}`,
    `find . -exec timeout 5 rm -rf {} ;`,
    // AUDIT-1812F-AFTER-1: env's NAME=value words (and xargs) before the command find runs
    `find . -exec env A=1 rm -rf {} ;`,
    `find . -exec env -i A=1 B=2 rm -rf {} ;`,
    `find . -execdir sudo env A=1 timeout 5 rm -rf {} +`,
    `find . -exec env A=1 bash -c x ;`,
    'find . -exec env A=1 $c {} ;',
    `find . -exec xargs -n 1 rm -rf ;`,
    `bash -ce 'rm -rf ${spent}'`,
    `sh -xc 'rm -rf ${spent}'`,
    `pwsh -com 'Remove-Item ${spent}'`,
    `pwsh -comm 'Remove-Item ${spent}'`,
    `powershell /Command 'Remove-Item ${spent}'`,
    'pwsh -encoded ZQBjAGgAbwA=',
    'pwsh -enc ZQBjAGgAbwA=',
    'powershell -EncodedArguments ZQBjAGgAbwA= -c x',
    "env -S 'rm -rf x'",
  ])('asks: %s', (command) => {
    expect(finding(command)?.decision, command).toBe('ask');
  });

  it.each([
    'env -i node --version',
    'timeout 5 npm test',
    'sudo -u root ls /',
    "bash -ce 'echo ok'",
    "pwsh -NoProfile -com 'Get-ChildItem'",
    'pwsh -ExecutionPolicy Bypass -File x.ps1',
    'nice -n 5 git status',
    'find . -exec env A=1 grep -l x {} ;',
  ])('a normal command stays free: %s', (command) => {
    expect(finding(command), command).toBeNull();
  });
});
