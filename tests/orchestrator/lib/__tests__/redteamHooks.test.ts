// redteamHooks.test.ts: how the red team reads one hook run (redteam/hooks.ts hookAnswer): a hook that fails quietly
// (exit 0, no decision, words on stderr) is a crash, never "let through"; Node's own warnings are not the hook's words.
import { describe, expect, it } from 'vitest';
import { hookAnswer, stderrWords } from '../../__tests__/redteam/hooks';

const ran = (x: object) => ({ error: undefined, status: 0, signal: null, stdout: '', stderr: '', ...x });
const WARNING = "(node:123) ExperimentalWarning: a feature\n(node:9) [DEP0040] DeprecationWarning: the module\n(Use `node --trace-warnings ...` to show where the warning was created)\n";

describe('hookAnswer', () => {
  it('nothing on stdout and stderr is no decision; so is a Node warning alone', () => {
    expect(hookAnswer(ran({}), 'guard')).toBeNull();
    expect(stderrWords(WARNING)).toBe('');
    expect(hookAnswer(ran({ stderr: WARNING }), 'guard')).toBeNull();
  });

  it('exit 0 with no decision but words on stderr is a crash, also beside a warning', () => {
    for (const stderr of ['push guard: internal error', `${WARNING}push guard: internal error\n`])
      expect(() => hookAnswer(ran({ stderr }), 'guard')).toThrow('hook crashed: guard exited 0 with no decision but wrote on stderr: push guard: internal error');
  });

  it('a decision on stdout is read whatever stderr says', () => {
    expect(hookAnswer(ran({ stdout: '{"decision":"block"}', stderr: 'a note' }), 'guard')).toEqual({ decision: 'block' });
  });
});
