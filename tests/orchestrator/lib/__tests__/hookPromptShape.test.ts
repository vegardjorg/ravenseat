// =============================================================
// hookPromptShape.test.ts: promptShapeDeny in hook-prompt-shape.mjs (DIALOG-1), the PERM-12C part.
//
// Why: with approvals.ask off and a Permission prompts group in force, an owner call (resolve, decide, plan, catalog with
// --by owner / --set-by owner) without a readable --owner-said asks the owner in a dialog; at night that stops the queue
// until morning (owner 14.12). The shape check denies it at once with the fix line instead. Pure: no process is started;
// the approval setup and hasQueue are given.
// =============================================================
import { describe, it, expect } from 'vitest';
import { promptShapeDeny } from '../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs';

const R = 'raven' + 'seat';
const LINE = 'ja, ta anbefalingen';
const bash = (command: string, agentId?: string) => ({ tool: { name: 'Bash', input: { command } }, agent: { id: agentId } });
const opts = (setup: unknown = { ask: false, queueWork: { queueWork: true, queueRead: true } }) => ({
  env: {},
  hasQueue: () => true,
  approvals: () => setup,
});

describe('promptShapeDeny: an owner call without --owner-said (PERM-12C)', () => {
  it.each([
    `${R} resolve SETTINGS-CUT-B --choice 1 --by owner`,
    `${R} decide --seen Q-2 --by owner`,
    `${R} plan accept PL-3 --set-by owner`,
  ])('is denied with one fix line, never asked: %s', (command) => {
    const d = promptShapeDeny(bash(command), opts());
    expect(d?.rule).toBe('owner-said-missing');
    expect(d?.reason).toMatch(/^OWNER-SAID GUARD: .*add --owner-said "<the owner's latest chat message, word for word>"/);
    expect(d?.reason).not.toContain('\n');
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
  it('the PowerShell tool gets the owner call deny too (the push guard asks there as well), never the DIALOG-1 shapes', () => {
    const ps = (command: string) => ({ tool: { name: 'PowerShell', input: { command } }, agent: {} });
    expect(promptShapeDeny(ps(`${R} resolve Q-1 --by owner`), opts())?.rule).toBe('owner-said-missing');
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
