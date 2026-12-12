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

  it('exposes the five rules', () => {
    expect(Object.keys(plugin.rules).sort()).toEqual([
      'archive-aware-stats',
      'date-parse-nan-guard',
      'no-inherit-stdout',
      'no-rm-lock-takeover',
      'no-unchecked-run-out',
    ]);
    for (const r of Object.values(plugin.rules)) expect(typeof r.create).toBe('function');
  });
});
