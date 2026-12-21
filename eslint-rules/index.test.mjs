// GATE-LINT-1 r1: the local plugin carries a version made from its rule sources, so ESLint's cache key
// (name@version) changes when a rule's logic changes.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('./index.js');

describe('local ESLint plugin meta', () => {
  it('has a name and a source-hash version', () => {
    expect(plugin.meta.name).toBe('local');
    expect(plugin.meta.version).toMatch(/^0\.0\.0-[0-9a-f]{12}$/);
  });

  it('exposes the local rules', () => {
    expect(Object.keys(plugin.rules).sort()).toEqual([
      'archive-aware-stats',
      'date-parse-nan-guard',
      'no-bare-pid-alive',
      'no-direct-tmp-rename',
      'no-hardcoded-claude-dir',
      'no-inherit-stdout',
      'no-new-regexp-in-loop',
      'no-rm-lock-takeover',
      'no-side-effect-in-exported-script',
      'no-sync-io-in-loop',
      'no-unbounded-spawn',
      'no-unchecked-run-out',
      'no-unescaped-attr-selector',
      'no-unquoted-git-paths',
      'no-unsafe-regex-escape',
    ]);
    for (const r of Object.values(plugin.rules)) expect(typeof r.create).toBe('function');
  });
});
