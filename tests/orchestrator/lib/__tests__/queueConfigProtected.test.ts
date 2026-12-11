// =============================================================
// queueConfigProtected.test.ts: other tools' instruction files are protected paths by default (TTM-3).
//
// AGENTS.md, .agents/, .cursor/, .codex/ and .github/copilot-instructions.md steer other agents the way CLAUDE.md and
// .claude/ steer Claude. Locks that each is in STANDARD.protectedPaths, that a track changing one without owning it is
// stopped by the merge guard, and that owned_files, --allow-guard or a protectedPaths remove lets it through.
// See lib/queueConfig.js (protectedPaths) and lib/mergeGuard.js.
// =============================================================
import { describe, expect, it } from 'vitest';

import { assessGuard, isProtected, resolveProtectedPaths } from '../../../../plugin/scripts/orchestrator/lib/mergeGuard';
import { STANDARD } from '../../../../plugin/scripts/orchestrator/lib/queueConfig';

const changed = (...paths: string[]) => paths.map((p) => ({ status: 'M', paths: [p] }));

const CASES: Array<[entry: string, path: string]> = [
  ['AGENTS.md', 'AGENTS.md'],
  ['AGENTS.md', 'packages/web/AGENTS.md'],
  ['.agents/', '.agents/skills/deploy/SKILL.md'],
  ['**/.agents/', 'packages/web/.agents/skills/x/SKILL.md'],
  ['.cursor/', '.cursor/rules/main.mdc'],
  ['**/.cursor/', 'packages/web/.cursor/rules/web.mdc'],
  ['.codex/', '.codex/config.toml'],
  ['.github/copilot-instructions.md', '.github/copilot-instructions.md'],
];

describe('other tools instruction files in the default protectedPaths', () => {
  it.each(CASES)('%s is a default entry', (entry) => {
    expect(STANDARD.protectedPaths).toContain(entry);
  });

  it.each(CASES)('%s: %s is protected by default', (_entry, p) => {
    expect(isProtected(p, STANDARD.protectedPaths)).toBe(true);
  });

  it.each(CASES)('%s: a track that changes %s without owning it is stopped', (_entry, p) => {
    const r = assessGuard({ changes: changed(p), ownedFiles: ['src/app.ts'], protectedPaths: STANDARD.protectedPaths });
    expect(r.stop).toBe(true);
    expect(r.violations.map((v: { path: string }) => v.path)).toEqual([p]);
  });

  it.each(CASES)('%s: owned_files lets %s through', (_entry, p) => {
    const r = assessGuard({ changes: changed(p), ownedFiles: [p], protectedPaths: STANDARD.protectedPaths });
    expect(r.stop).toBe(false);
    expect(r.violations).toEqual([]);
  });

  it.each(CASES)('%s: --allow-guard overrides the stop for %s', (_entry, p) => {
    const r = assessGuard({ changes: changed(p), protectedPaths: STANDARD.protectedPaths, allowGuard: true });
    expect(r.stop).toBe(false);
    expect(r.overridden).toBe(true);
  });

  it('a protectedPaths remove takes them out, as for any default path outside the floor', () => {
    const remove = ['AGENTS.md', '.agents/', '**/.agents/', '.cursor/', '**/.cursor/', '.codex/', '.github/copilot-instructions.md', '.github/'];
    const { list, removed } = resolveProtectedPaths({ remove });
    expect(removed).toEqual(remove);
    for (const [, p] of CASES) expect(isProtected(p, list), p).toBe(false);
  });

  it('copilot-instructions.md stays protected when a project removes only .github/', () => {
    const { list } = resolveProtectedPaths({ remove: ['.github/'] });
    expect(isProtected('.github/copilot-instructions.md', list)).toBe(true);
    expect(isProtected('.github/workflows/ci.yml', list)).toBe(false);
  });

  it('a look-alike path outside them stays free', () => {
    for (const p of ['docs/agents.md.bak', 'src/cursor/index.ts', 'codex/notes.md', 'docs/copilot-instructions.md'])
      expect(isProtected(p, STANDARD.protectedPaths), p).toBe(false);
  });
});
