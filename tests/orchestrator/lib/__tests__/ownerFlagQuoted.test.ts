// =============================================================
// ownerFlagQuoted.test.ts: DECIDE-APPLY-NODIALOG-1. An owner flag (--by owner) that stands inside a quoted value is
// data, not an owner call. shellCommands.js reads a line with a backslash two ways (bash escapes and none); only the
// reading the running shell uses (approvals.tool) decides whether the flag is a flag. Pure (no process).
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const ON = { ask: true, boardPort: 2000 };
// The repro (owner 18.12): an add whose JSON mission names the owner flags, with escaped quotes in a double-quoted value.
const REPRO = 'ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"use --by owner --owner-said with the line\\"}"';

describe('DECIDE-APPLY-NODIALOG-1: owner flag words in a quoted value', () => {
  it('the line has a bash reading and a no-escape reading, labelled', () => {
    const read = SC.commandList(REPRO);
    expect(read.readings.length).toBeGreaterThanOrEqual(2);
    expect(read.kinds?.slice(0, 2)).toEqual(['ps', 'posix']);
  });

  it('the Bash tool: the repro line is not held as an owner call', () => {
    expect(AA.overrideFinding(REPRO, { ...ON, tool: 'Bash' })).toBeNull();
  });

  it('tool not known: any shell reading that sees the flag holds the line (fail closed)', () => {
    expect(AA.overrideFinding(REPRO, ON)?.rule).toBe('override-by-owner');
  });

  it('the same flag outside quotes is still held, with and without a backslash elsewhere on the line', () => {
    const plain = 'ravenseat add --json x.json --by owner';
    const mixed = 'ravenseat add --json "{\\"id\\":\\"X-1\\"}" --by owner';
    for (const tool of ['Bash', 'PowerShell', undefined]) {
      expect(AA.overrideFinding(plain, { ...ON, tool })?.rule, `${tool} plain`).toBe('override-by-owner');
      expect(AA.overrideFinding(mixed, { ...ON, tool })?.rule, `${tool} mixed`).toBe('override-by-owner');
    }
  });

  it('the PowerShell tool keeps today\'s reading: the no-escape reading sees the flag, so it is held', () => {
    expect(AA.overrideFinding(REPRO, { ...ON, tool: 'PowerShell' })?.rule).toBe('override-by-owner');
  });

  // general-RV5 (AUDIT-1812E-HOTFIX-1 tests L2): the push guard's own assess hands the hook's tool on (context.tool).
  it('through pushGuard assess: the repro passes for the Bash tool and asks for PowerShell or an unknown tool', () => {
    const rule = (tool?: string) => PG.assess(REPRO, { baseBranch: 'main', mainSession: true, tool, approvals: ON })?.rule ?? null;
    expect(rule('Bash')).toBeNull();
    for (const tool of ['PowerShell', 'Monitor', undefined]) expect(rule(tool), String(tool)).toBe('override-by-owner');
  });

  it('a flag only bash sees (hidden from the no-escape reading) is held for Bash and for an unknown tool', () => {
    // bash: `\"` is a literal quote, so --by owner is a real flag; the no-escape reading has it inside "...".
    const line = 'ravenseat add X-1 \\" --by owner \\"';
    expect(AA.overrideFinding(line, { ...ON, tool: 'Bash' })?.rule).toBe('override-by-owner');
    // AUDIT-1812E-HOTFIX-1: an unknown tool (undefined, Monitor, a client tool) holds it too.
    for (const tool of [undefined, 'Monitor', 'run_command']) {
      expect(AA.overrideFinding(line, { ...ON, tool })?.rule, String(tool)).toBe('override-by-owner');
    }
  });
});
