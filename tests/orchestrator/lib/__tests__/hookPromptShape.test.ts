// =============================================================
// hookPromptShape.test.ts: promptShapeDeny in hook-prompt-shape.mjs (DIALOG-1), the PERM-12C part.
//
// Why: with approvals.ask off and a Permission prompts group in force, an owner call (resolve, decide, plan, catalog with
// --by owner / --set-by owner) without a readable --owner-said asks the owner in a dialog; at night that stops the queue
// until morning (owner 14.12). The shape check denies it at once with the fix line instead. Pure: no process is started;
// the approval setup and hasQueue are given.
// =============================================================
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { promptShapeDeny, OFF_LINE, approvalSetup } from '../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs';

const require = createRequire(import.meta.url);

const R = 'raven' + 'seat';
const LINE = 'ja, ta anbefalingen';
const bash = (command: string, agentId?: string) => ({ tool: { name: 'Bash', input: { command } }, agent: { id: agentId } });
const opts = (setup: unknown = { ask: false, queueWork: { queueWork: true, queueRead: true } }) => ({
  env: {},
  hasQueue: () => true,
  shapeOn: () => true,
  approvals: () => setup,
});

describe('promptShapeDeny: an owner call without --owner-said (PERM-12C; LOCK-GUARD-1 removed the deny)', () => {
  it.each([
    `${R} resolve SETTINGS-CUT-B --choice 1 --by owner`,
    `${R} decide --seen Q-2 --by owner`,
    `${R} plan accept PL-3 --set-by owner`,
  ])('LOCK-GUARD-1: is never denied here (the push guard reads the newest owner line itself): %s', (command) => {
    expect(promptShapeDeny(bash(command), opts())).toBeNull();
  });
  it.each([
    `${R} resolve SETTINGS-CUT-B --choice 1 --by owner --owner-said "${LINE}"`,
    `${R} plan accept PL-3 --set-by owner --owner-said "${LINE}"`,
  ])('passes with a readable --owner-said (the push guard checks the line itself): %s', (command) => {
    expect(promptShapeDeny(bash(command), opts())).toBeNull();
  });
  it('approvals.ask on keeps its dialog: no deny', () => {
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), opts({ ask: true, queueWork: true }))).toBeNull();
  });
  it('no group in force, no setup, or a setup that throws: no deny', () => {
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), opts({ ask: false, queueWork: false }))).toBeNull();
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), opts(null))).toBeNull();
    const throws = {
      env: {},
      hasQueue: () => true,
      approvals: () => {
        throw new Error('fake-unreadable');
      },
    };
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), throws)).toBeNull();
  });
  it('a subagent, a project without a queue, QUEUE_PROMPT_SHAPE=off or another tool: no deny', () => {
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`, 'agent-1'), opts())).toBeNull();
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), { ...opts(), hasQueue: () => false })).toBeNull();
    expect(promptShapeDeny(bash(`${R} resolve Q-1 --by owner`), { ...opts(), env: { QUEUE_PROMPT_SHAPE: 'off' } })).toBeNull();
    expect(promptShapeDeny({ tool: { name: 'Write', input: { command: `${R} resolve Q-1 --by owner` } } }, opts())).toBeNull();
  });
  it('the PowerShell tool gets no owner call deny either (LOCK-GUARD-1), and never the bash-only shapes', () => {
    const ps = (command: string) => ({ tool: { name: 'PowerShell', input: { command } }, agent: {} });
    expect(promptShapeDeny(ps(`${R} resolve Q-1 --by owner`), opts())).toBeNull();
    expect(promptShapeDeny(ps(`${R} resolve Q-1 --by owner --owner-said "${LINE}"`), opts())).toBeNull();
    expect(promptShapeDeny(ps('echo "$(date)"'), opts())).toBeNull();
  });
  it('a plain line never reads the setup', () => {
    let reads = 0;
    const approvals = () => {
      reads += 1;
      return { ask: false, queueWork: true };
    };
    const o = { env: {}, hasQueue: () => true, approvals };
    expect(promptShapeDeny(bash('git status --short'), o)).toBeNull();
    expect(promptShapeDeny(bash(`${R} show Q-1`), o)).toBeNull();
    expect(reads).toBe(0);
  });
  it('the DIALOG-1 shapes are denied as before', () => {
    expect(promptShapeDeny(bash('echo "$(date)"'), opts())?.reason).toMatch(/^DIALOG GUARD: a command substitution/);
  });
});

describe('promptShapeDeny: DIALOG-SHAPE-2 (kill, redirect, PowerShell, the hidden off row)', () => {
  const ps = (command: string, agentId?: string) => ({ tool: { name: 'PowerShell', input: { command } }, agent: { id: agentId } });
  it.each([
    ['taskkill /PID 4242 /F', bash],
    ['kill 4242', bash],
    ['Stop-Process -Id 4242', ps],
    ['taskkill /PID 4242 /F', ps],
  ])('a hand kill %j in the main session is denied with the run stop fix', (command, make) => {
    const d = promptShapeDeny(make(command), opts());
    expect(d?.rule).toBe('process-kill-by-hand');
    expect(d?.reason).toContain('ravenseat run stop <run-id>');
    expect(d?.reason).toContain('ravenseat status --runs');
  });
  it('TRACK-NO-KILL-1: a track that runs taskkill or Stop-Process is denied with its own way around, in both shells', () => {
    for (const p of [bash('taskkill /PID 4242 /F', 'agent-1'), ps('taskkill /PID 4242 /F', 'agent-1'), ps('Stop-Process -Id 4242', 'agent-1'), ps('kill 4242', 'agent-1')]) {
      const d = promptShapeDeny(p, opts());
      expect(d?.rule).toBe('process-kill-by-hand');
      expect(d?.reason).toContain('its own stop command or its time limit');
      expect(d?.reason).not.toContain('ravenseat run stop');
      expect(promptShapeDeny(p, { ...opts(), shapeOn: () => false })).toBeNull();
    }
  });
  it('TRACK-NO-KILL-1: a payload with no agent id gets the main session text', () => {
    for (const agent of [undefined, {}, { id: '' }]) {
      const d = promptShapeDeny({ tool: { name: 'Bash', input: { command: 'taskkill /PID 4242' } }, agent } as never, opts());
      expect(d?.reason).toContain('ravenseat run stop <run-id>');
      expect(d?.reason).not.toContain('its own stop command');
    }
  });
  it('TRACK-NO-KILL-1: a POSIX kill, quoted text and a commit message from a track are no shape deny', () => {
    for (const c of ['kill 4242', 'kill -9 4242', 'grep -n "taskkill" a.js', 'git commit -m "x; taskkill y" -- a.js'])
      expect(promptShapeDeny(bash(c, 'agent-1'), opts()), c).toBeNull();
  });
  it('a redirect into a file is denied in both shells, for agents too; a null target is not', () => {
    expect(promptShapeDeny(bash('echo x >> file'), opts())?.rule).toBe('file-write-by-redirect');
    expect(promptShapeDeny(bash('cmd > file', 'agent-1'), opts())?.rule).toBe('file-write-by-redirect');
    expect(promptShapeDeny(ps('echo x >> file'), opts())?.rule).toBe('file-write-by-redirect');
    expect(promptShapeDeny(bash('git status > /dev/null 2>&1'), opts())).toBeNull();
    expect(promptShapeDeny(ps('git status 2>&1 > $null'), opts())).toBeNull();
  });
  // FR-139 (owner 17.12): a Bash `cp <tool-results file> <scratchpad file>` in the main session raised a command dialog.
  it.each([
    'cp /c/Users/x/tool-results/a.txt /c/Users/x/scratchpad/a.txt',
    'mv old.md new.md',
    'git status && cp a b',
    'cp -r dir1 dir2',
  ])('a Bash file copy or move %j is denied with the Read and Write hint, for agents too', (command) => {
    for (const p of [bash(command), bash(command, 'agent-1')]) {
      const d = promptShapeDeny(p, opts());
      expect(d?.rule).toBe('file-copy-or-move');
      expect(d?.reason).toContain('use Read and Write, or pass the original path to the agent');
    }
  });
  it('FR-139: git mv, a cp or mv inside quotes or a word, and the PowerShell tool are no copy-or-move deny', () => {
    for (const c of ['git mv a b', 'git grep -n "cp a b"', "echo 'mv x y'", 'npm run cpu-check', 'ls mvn']) expect(promptShapeDeny(bash(c), opts())).toBeNull();
    expect(promptShapeDeny(ps('cp a b'), opts())).toBeNull();
  });
  it('FR-139 fix round 1: cp or mv after ; && or a newline inside double quotes is text, no deny; bare ones still are', () => {
    for (const c of ['git commit -m "a; mv x y" -- a.js', 'echo "a && cp b c"', 'git commit -m "first line\ncp is mentioned here" -- a.js'])
      expect(promptShapeDeny(bash(c), opts()), c).toBeNull();
    for (const c of ['cp a b', 'x; mv a b']) expect(promptShapeDeny(bash(c), opts())?.rule, c).toBe('file-copy-or-move');
  });
  it('every shape deny ends with the one line that names the default and the hidden switch', () => {
    for (const p of [bash('echo $(date)'), bash('kill 4242'), ps('echo x >> file')]) {
      const lines = String(promptShapeDeny(p, opts())?.reason).split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toBe(OFF_LINE);
    }
    expect(OFF_LINE).toMatch(/^I stopped this by default \(.*permission dialog.*\)\. To change it: ravenseat settings set guards\.promptShape off\.$/);
  });
  it('the off row (guards.promptShape false) lets the command through; QUEUE_PROMPT_SHAPE=off still works', () => {
    const off = { ...opts(), shapeOn: () => false };
    for (const p of [bash('echo $(date)'), bash('kill 4242'), bash('echo x >> file'), ps('Stop-Process -Id 1')]) expect(promptShapeDeny(p, off)).toBeNull();
    expect(promptShapeDeny(bash('kill 4242'), { ...opts(), env: { QUEUE_PROMPT_SHAPE: 'off' } })).toBeNull();
  });
  it('the off row is read only when a shape is found', () => {
    let reads = 0;
    const o = { ...opts(), shapeOn: () => (reads += 1) > 0 };
    expect(promptShapeDeny(bash('git status --short'), o)).toBeNull();
    expect(promptShapeDeny(ps('Get-ChildItem'), o)).toBeNull();
    expect(reads).toBe(0);
  });
  it('the off row is a hidden (internal) guards row, on by default', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    const row = R.rowFor('guards.promptShape');
    expect(row).toMatchObject({ category: 'files', type: 'onoff' });
    expect(row.weakens).toBeNull();
    expect(R.CORE).not.toContain('guards.promptShape');
  });
});

// KS-S30 (example-RV32, EX-S18 review L1): the hook reads the groups the way the push guard does, record included.
describe('approvalSetup: the permissions-managed.json record (as the push guard reads it)', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const PR = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');
  const PS = require('../../../../plugin/scripts/orchestrator/lib/permissionSync.js');
  const withFolder = (record: string | null) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-s30-shape-'));
    if (record != null) fs.writeFileSync(PS.recordFile(dir), record);
    const qc = { config: () => ({}), dataFolder: () => dir };
    try {
      return approvalSetup(qc);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  it('a group whose allow rules Ravenseat wrote is in force though the config has it off; no record adds nothing; a broken one fails closed', () => {
    const rule = PR.rulesFor({ switches: { enabled: true, queueWork: true } }).allow[0];
    expect(withFolder(JSON.stringify({ allow: [rule] })).queueWork).toMatchObject({ queueWork: true });
    expect(withFolder(null).queueWork).toBe(false);
    expect(withFolder('{ not json').queueWork).toBe(true);
    // With no data folder at all: the config alone.
    expect(approvalSetup({ config: () => ({}), dataFolder: () => { throw new Error('no folder'); } }).queueWork).toBe(false);
  });
});
