// PPM-1 wiring: lib/autoPush.js verifyPushArgs with the push guard's real parser (lib/pushGuard.js pushTemplate), and
// the push.mode warning text through lib/settingsView.js. Pure: no process, no git, no file.
import { describe, expect, it } from 'vitest';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/settings/push.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');

describe('verifyPushArgs with the real push guard parser', () => {
  it('accepts the argv pushArgs builds, and refuses force, tags, delete and another source', () => {
    expect(typeof PG.pushTemplate).toBe('function');
    expect(AP.verifyPushArgs(AP.pushArgs({ remote: 'origin', base: 'main' }), { base: 'main' })).toMatchObject({ ok: true });
    const refused: string[][] = [
      ['push', 'origin', '+main'],
      ['push', '--force', 'origin', 'main'],
      ['push', '--tags', 'origin', 'main'],
      ['push', '--delete', 'origin', 'main'],
      ['push', 'origin', 'feat:main'],
      ['push', '--all', 'origin'],
      ['push', 'origin', 'prod'],
    ];
    for (const argv of refused) expect(AP.verifyPushArgs(argv, { base: 'main' }).ok, argv.join(' ')).toBe(false);
  });
});

describe('the push.mode warning in the settings view', () => {
  const rowOf = (config: object) =>
    SV.settingsView({ config })
      .categories.flatMap((c: { rows: { key: string }[] }) => c.rows)
      .find((r: { key: string }) => r.key === 'push.mode');
  it('carries the production line only when the production branch is the base branch', () => {
    expect(rowOf({ baseBranch: 'main', productionBranch: 'main' }).changes).toContain(SP.PRODUCTION_LINE);
    expect(rowOf({ baseBranch: 'main', productionBranch: 'prod' }).changes).not.toContain(SP.PRODUCTION_LINE);
    expect(rowOf({ baseBranch: 'main', productionBranch: null }).changes).not.toContain(SP.PRODUCTION_LINE);
  });
});
