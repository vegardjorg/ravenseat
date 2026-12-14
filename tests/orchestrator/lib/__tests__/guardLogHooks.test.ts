// =============================================================
// guardLogHooks.test.ts (GUARD-LOG-2): the rows the dialog-shape check, OWNER-FIRST/OWNER-ACK and the track-end gate
// write through lib/guardLog.js. Pure: no process is started (the hook smoke tests are in
// tests/orchestrator/__tests__/guardLogHooks-e2e.test.ts).
//
// Why: GUARD-INVENTORY (plans/guard-inventory.md 4.1) found these three hooks unmeasured; their counts had to come from
// transcripts. A row names the guard and a rule word the guard sets, never the command.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js') as any;
const PS = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = new Date('2026-12-14T10:00:00Z');

describe('GUARD-LOG-2: rule words', () => {
  it('a shape kind becomes a word', () => {
    expect(GL.promptShapeRule('command substitution')).toBe('command-substitution');
    expect(GL.promptShapeRule('inline script that writes files')).toBe('inline-script-that-writes-files');
    expect(GL.promptShapeRule('multi-line sed or awk edit')).toBe('multi-line-sed-or-awk-edit');
  });
  it('every kind promptShape.js knows gives a word, not "other"', () => {
    for (const command of ['echo $(date)', "cat <<'EOF' > f\nx\nEOF", 'git worktree remove c:/p/.claude/worktrees/agent-1']) {
      const kind = PS.shapeOf(command)?.kind;
      expect(kind).toBeTruthy();
      expect(GL.promptShapeRule(kind)).not.toBe('other');
    }
  });
  it('a queue step and an agent start become a word', () => {
    expect(GL.ownerFirstRule('fill')).toBe('fill');
    expect(GL.ownerFirstRule('batch pack')).toBe('batch-pack');
    expect(GL.ownerFirstRule('Starting ravenseat:track')).toBe('agent-track');
    expect(GL.ownerFirstRule('Starting reviewer-security')).toBe('agent-reviewer-security');
  });
  it('an empty or odd label is "other", and a long one is cut to 40', () => {
    expect(GL.ruleWord('')).toBe('other');
    expect(GL.ruleWord(null)).toBe('other');
    expect(GL.ruleWord('!!!')).toBe('other');
    const long = GL.ruleWord('a b '.repeat(30));
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
  });
});

describe('GUARD-LOG-2: the rows', () => {
  it('prompt-shape, owner-first and track-end keep their own guard name', () => {
    const shape = GL.row({ guard: 'prompt-shape', rule: GL.promptShapeRule('heredoc'), decision: 'deny', agentType: 'ravenseat:track', task: 'A', now: NOW });
    expect(shape).toMatchObject({ event: 'guard-deny', guard: 'prompt-shape', rule: 'heredoc', agent_type: 'track', track: 'A' });
    const owner = GL.row({ guard: 'owner-first', rule: GL.ownerFirstRule('merge'), decision: 'deny', now: NOW });
    expect(owner).toMatchObject({ event: 'guard-deny', guard: 'owner-first', rule: 'merge', agent_type: 'main', track: null });
    const end = GL.row({ guard: 'track-end', rule: GL.TRACK_END_RULE, decision: 'deny', agentType: 'track', agentId: 'b1', task: 'T-1', now: NOW });
    expect(end).toMatchObject({ event: 'guard-deny', guard: 'track-end', rule: 'no-commit-no-result', agent_id: 'b1', track: 'T-1' });
  });
  it('an OWNER-ACK deny is named owner-ack, also when the push guard writes it under owner-first', () => {
    expect(GL.row({ guard: 'owner-first', rule: 'owner-ack', decision: 'deny', now: NOW }).guard).toBe('owner-ack');
    expect(GL.row({ guard: 'owner-ack', rule: 'owner-ack', decision: 'deny', now: NOW }).guard).toBe('owner-ack');
  });
  it('an unknown guard is still "other"', () => {
    expect(GL.row({ guard: 'mystery', rule: 'x', decision: 'deny', now: NOW }).guard).toBe('other');
  });
  it('counts() counts the new guards per track like the others', () => {
    const rows = [
      GL.row({ guard: 'prompt-shape', rule: 'heredoc', decision: 'deny', task: 'A', now: NOW }),
      GL.row({ guard: 'track-end', rule: GL.TRACK_END_RULE, decision: 'deny', task: 'A', now: NOW }),
      GL.row({ guard: 'owner-first', rule: 'fill', decision: 'deny', now: NOW }),
    ];
    const c = GL.counts(rows);
    expect(c.total.deny).toBe(3);
    expect(c.byTrack.find((x: { track: string }) => x.track === 'A')?.rules).toEqual(['heredoc', 'no-commit-no-result']);
  });
});
