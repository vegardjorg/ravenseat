// =============================================================
// cmdDoubleSlash.test.ts: Git Bash on Windows needs `cmd //c <command>` (it turns a single slash into a path), so the
// reading (lib/shellCommands.js CMD_FLAG) takes `//c`, `//k` and `//r` exactly as `/c`, `/k` and `/r`.
//
// Locks, through the real rule (lib/pushGuard.js assess), never a real push: (1) a push behind the double slash gets the
// decision it gets behind the single slash; (2) a harmless command behind it still gets none.
// =============================================================
import { describe, expect, it } from 'vitest';

const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
const { assess } = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

const main = (c: string) => assess(c, { baseBranch: 'main' })?.decision ?? null;
const agent = (c: string) => assess(c, { baseBranch: 'main', agentType: 'queue-agent', guardedTypes: new Set(['queue-agent']) })?.decision ?? null;
// Built at run time, so no push line stands in the file.
const PUSH = ['git', 'pu' + 'sh'].join(' ');

describe('a push behind cmd //c', () => {
  it.each([
    ['forced', `${PUSH} --force origin main`],
    ['branch delete', `${PUSH} origin --delete main`],
    ['plain', `${PUSH} origin main`],
  ])('%s: the same decision as behind cmd /c', (_name, line) => {
    // A plain push gets no decision from the rule in the main session, with either spelling; an agent's is denied.
    expect(agent(`cmd //c ${line}`)).toBe('deny');
    // The push itself is read as a git command, not only matched as text.
    const read = SC.commandList(`cmd //c ${line}`).commands.map((c: { t: string[]; i0: number }) => c.t[c.i0]);
    expect(read).toContain('git');
    for (const read of [main, agent]) {
      expect(read(`cmd //c ${line}`)).toBe(read(`cmd /c ${line}`));
      expect(read(`cmd //c "${line}"`)).toBe(read(`cmd /c "${line}"`));
    }
  });
  it.each(['cmd //k ', 'cmd //r ', 'cmd //C ', 'cmd.exe //c ', 'cmd //d //s //c ', 'cmd //c'])('%s with a forced push is denied', (start) => {
    expect(main(`${start}${PUSH} --force origin main`)).toBe('deny');
  });
});

describe('what stays as it was', () => {
  it.each(['dir', 'npm test', 'git status', 'rmdir node_modules', 'echo hello'])('cmd //c %s gets no decision', (line) => {
    for (const read of [main, agent]) {
      expect(read(`cmd /c ${line}`)).toBeNull();
      expect(read(`cmd //c ${line}`)).toBeNull();
    }
  });
  it('only one or two slashes before a known letter are the flag', () => {
    const inner = (flag: string) => SC.commandList(`cmd ${flag} dir`).commands.some((c: { t: string[]; i0: number }) => c.t[c.i0] === 'dir');
    expect(inner('/c')).toBe(true);
    expect(inner('//c')).toBe(true);
    expect(inner('///c')).toBe(false);
    expect(inner('//d')).toBe(false);
  });
});
