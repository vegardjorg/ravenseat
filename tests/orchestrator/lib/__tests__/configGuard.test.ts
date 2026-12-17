// =============================================================
// configGuard.test.ts: the push shape of lib/configGuard.js (the guard's answer while queue.config.json is unreadable).
//
// Why (B7-DOCTOR-PERF-WIN, audit 2026-12-17 section 3): `git -C "C:\My Repo" push` slipped past the push shape, because
// the -C value was read as one word without spaces. A Windows path with a space is common (C:\Users\First Last\...).
// Pure: no process, no file.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CG = require('../../../../plugin/scripts/orchestrator/lib/configGuard.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

describe('configGuard push shape', () => {
  it('git -C with a quoted path that has spaces, then push, is a push', () => {
    expect(CG.dangerousKind('git -C "C:\\My Repo" push')).toBe('push');
    expect(CG.dangerousKind("git -C '/home/a b/repo' push origin main")).toBe('push');
    expect(CG.dangerousKind('git -C "C:\\My Repo" -c x=y --no-pager push')).toBe('push');
  });

  it('the old shapes still hold, and a quoted path without push is not one', () => {
    expect(CG.dangerousKind('git -C C:/repo push')).toBe('push');
    expect(CG.dangerousKind('git --no-pager push origin')).toBe('push');
    expect(CG.dangerousKind('git -C "C:\\My Repo" status')).toBeNull();
  });

  it('the unreadable-config answer asks in the main session and denies a queue agent', () => {
    const error = { file: 'queue.config.json', line: 3 };
    expect(CG.assessUnreadableConfig('git -C "C:\\My Repo" push', { error })?.decision).toBe('ask');
    expect(CG.assessUnreadableConfig('git -C "C:\\My Repo" push', { error, guarded: true })?.decision).toBe('deny');
  });
});
