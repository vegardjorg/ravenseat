// SHELLWRITES-QUOTE-FP-1 (outside audit 18.12, claim 1): the owner record guard read a backtick pair or a $(…) inside
// single quotes as a command substitution, so a commit message or a node script asked in the main session. Bash and
// PowerShell never expand inside single quotes. A PowerShell assignment and an if (…) block read as a run-time command
// word asked too. A real substitution outside single quotes still asks.
import { describe, expect, it } from 'vitest';
import path from 'node:path';

import * as SW from '../../../../plugin/scripts/orchestrator/lib/approval/shellWrites';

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
  ])('a substitution or a run-time command word outside single quotes still asks: %s', (command) => {
    expect(finding(command)?.decision, command).toBe('ask');
  });
});
