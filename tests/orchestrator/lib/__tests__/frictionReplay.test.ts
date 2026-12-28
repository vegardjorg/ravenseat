// =============================================================
// frictionReplay.test.ts: lines the guard refused in the week before 2026-12-28 that only read or only store a text, and
// the lines next to them that must be judged as before. Pure: calls the decision functions, starts no process.
// =============================================================

import { describe, expect, it } from 'vitest';

import * as SW from '../../../../plugin/scripts/orchestrator/lib/approval/shellWrites';
import { shapeOf } from '../../../../plugin/scripts/orchestrator/lib/promptShape';
import { assess } from '../../../../plugin/scripts/orchestrator/lib/pushGuard';

const R = 'raven' + 'seat';
const PUSH = ['git', 'push'].join(' ');
const AGENT = { baseBranch: 'main', agentType: 'track', branch: 'queue/T-1', branchPrefix: 'queue/' };
const RECORDS = { transcript: '/h/.claude/projects/p/s.jsonl', folderOf: () => '/repo/scripts/.queue', cwd: '/repo', platform: 'linux' as const, env: {} };

/** Every rule that stops the line, from the push guard (as a track agent) and the owner record check. */
const stops = (command: string, tool = 'Bash') => {
  const push = assess(command, { ...AGENT, tool });
  const record = SW.ownerRecordShellFinding(command, { ...RECORDS, bash: tool === 'Bash', tool });
  return [push?.rule, record?.rule].filter(Boolean).join(' ');
};

describe('a search is a read', () => {
  it.each([
    `git grep -n -E "ravenseat issues (review|import|list)|ravenseat pick" -- plugin/scripts/orchestrator/usage plugin/docs/commands.md`,
    `git -C C:/p/r grep -n -E "${PUSH} of|and push of|tag push of" -- plugin/scripts/orchestrator tests/orchestrator`,
    `grep -nE "heavy --|timeout [0-9]+|ravenseat bisect" C:/p/r/tests/pushGuard.test.ts`,
    `git grep -n -E "pr --post|issues report|gh pr create|a yes in chat|OWNER_ONLY|own yes" -- tests/orchestrator/lib`,
    `cd /c/p/r && git grep -n -E "deliver <id>|${R} deliver|${PUSH}" -- plugin/docs | cut -c1-200 | head -20`,
    `git log --oneline --grep='${PUSH} origin main' -5`,
    `env | grep -oE "^(QUEUE|RAVENSEAT|CLAUDE_PROJECT)[A-Z_]*=.{0,120}"`,
  ])('passes: %s', (command) => expect(stops(command)).toBe(''));

  it.each([
    [`grep -n "a|b" x.txt; ${PUSH} origin main`],
    [`grep -n "a|b" x.txt && ${PUSH} origin main`],
    [`grep -rh "${PUSH} origin main" notes | sh`],
    [`grep -rh "${PUSH} origin main" notes | xargs -0 bash -c`],
    [`grep -n "$(${PUSH} origin main)" x.txt`],
    [`grep -n "\`${PUSH} origin main\`" x.txt`],
    [`rg --pre "${R} merge T-1" "a" x.txt; ${R} merge T-1`],
    [`grep() { eval "$2"; }; grep -n "${PUSH} origin main"`],
    [`grep -n "${PUSH} origin main" x.txt; eval "$_"`],
    [`grep -n "a" x.txt; ${R} merge T-1`],
    // Bash nests quotes in a brace expansion, so what looks like the pattern here is a live command.
    [`echo "\${x:-"'"}" '; grep -n ' ; ${PUSH} origin main ; echo ' f ' \\'`],
    [`env \${x:-A=1;grep 'bash' -c '${PUSH} origin main'}`],
    [`env \${x:-A=1;grep '${PUSH} origin main;' x.txt}`],
  ])('is still stopped: %s', (command) => expect(stops(command)).not.toBe(''));

  it('a brace expansion outside quotes keeps the question the main session gets', () => {
    const main = (c: string) => assess(c, { baseBranch: 'main', tool: 'Bash' })?.rule;
    expect(main(`env \${x:-A=1;grep '${PUSH} origin main;' x.txt}`)).toBe('unread-push');
    expect(main(`echo \${x:-"\${y:-"'"}"} '; grep ' ; ${PUSH} origin main ; echo ' f ' \\'`)).toBe('unread-push');
  });
  it('a plain variable name in braces changes nothing', () => {
    for (const x of ['"${x}"', '${HOME}', "'${x:-a}'", '"\\${x:-a}"']) expect(stops(`echo ${x}; grep -n '${PUSH} origin main' x.txt`), x).toBe('');
  });
});

describe('a stored text runs nothing', () => {
  const mission = (text: string) => JSON.stringify({ mission: text }).replace(/'/g, `'\\''`);
  it('a long edit with command words, quotes and code in single quotes passes the owner record check', () => {
    const text = `The owner's session loses its role.\n\nRun \`${R} show\`; if (paused) continue; then ${PUSH} | sh > out.txt $HOME "x" `.repeat(40);
    const record = (c: string) => SW.ownerRecordShellFinding(c, { ...RECORDS, bash: true, tool: 'Bash' });
    expect(record(`${R} edit BIND-KEEP-1 --json '${mission(text)}'`)).toBeNull();
    expect(record(`${R} question T-1 --text 'Start-Process or eval? See $x and \`y\`' --category product`)).toBeNull();
    expect(record(`${R} edit T-1 --json '${mission(text)}'; cp x ${RECORDS.transcript}`)?.rule).toBe('owner-record-write');
    // In double quotes bash runs the backticks, so the line is judged as before.
    expect(record(`${R} edit T-1 --reason "\`cp x ${RECORDS.transcript}\`"`)?.rule).toBe('owner-record-write');
  });
});

describe('a quoted flag is a flag, also where a queue command takes a text', () => {
  it.each([
    `${R} question T-1 --text "--by" owner`,
    `${R} question T-1 --text '--by=owner'`,
    `${R} question T-1 --text "--owner-said" "yes"`,
    `${R} finding "--by" owner`,
    `${R} finding "--force"`,
    `${R} edit T-1 --reason "--force"`,
  ])('is still stopped: %s', (command) => expect(stops(command)).not.toBe(''));
});

describe('a queue command that only reads', () => {
  it('is free for an agent, and the same command with a word or flag that writes is not', () => {
    expect(stops(`${R} status --json`)).toBe('');
    expect(stops(`${R} guards`)).toBe('');
    for (const c of ['status T-1 done', 'guards add x', 'resolutions --mark-logged', 'wiring T-1 --apply', 'doctor --fix'])
      expect(stops(`${R} ${c}`), c).toBe('queue-command');
  });
});

describe('the refusal of a backtick in double quotes', () => {
  it('names single quotes for a search pattern', () => {
    expect(shapeOf('grep -n "a `b` c" x.md')?.fix).toContain('for a search pattern, use single quotes');
    expect(shapeOf("grep -n 'a `b` c' x.md")).toBeNull();
  });
});

describe('PowerShell that only reads is a read', () => {
  it.each([
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,@{n='CPU';e={[math]::Round(($_.KernelModeTime+$_.UserModeTime)/1e7)}},@{n='Cmd';e={$_.CommandLine.Substring(0,[math]::Min(170,$_.CommandLine.Length))}} | Sort-Object ProcessId`,
    `if (Get-Process -Id 12800 -ErrorAction SilentlyContinue) {"alive"} else {"ended"}`,
  ])('passes: %s', (command) => {
    expect(SW.ownerRecordShellFinding(command, { ...RECORDS, platform: 'win32', tool: 'PowerShell' })).toBeNull();
  });
  it.each([
    `Get-Process | ForEach-Object { $_.Kill() }; $f.Replace('a','b')`,
    `[math]::Round(1); Remove-Item ${RECORDS.transcript}`,
    `Get-ChildItem | ForEach-Object { & $_.Name.Substring(0,3) }`,
  ])('is still stopped: %s', (command) => {
    expect(SW.ownerRecordShellFinding(command, { ...RECORDS, platform: 'win32', tool: 'PowerShell' })?.rule).toBe('owner-record-write');
  });
});
