// =============================================================
// queueCloudTracksLogic.test.ts: the pure parts of queueCloudTracks-collect.test.ts (the cloud settings parser and view,
// the setup script suggestion, and the cost figures with cloud tracks), moved out so they run in the unit pool.
// The lib functions are called directly; no process, no repo.
// =============================================================
import { describe, it, expect } from 'vitest';

const NOW = '2026-11-07T10:00:00.000Z';

describe('the settings', () => {
  const C = require('../../../../plugin/scripts/orchestrator/lib/cloudSetup') as {
    parseCloudSetting: (key: string, text: string) => { value?: unknown; error?: string };
    cloudSettingsView: (own?: object) => { key: string; value: unknown }[];
    suggestSetupScript: (files: string[]) => string | null;
  };

  it('has no upper limit on a number, and refuses what is not a setting or a valid value', () => {
    expect(C.parseCloudSetting('maxSessions', '500')).toEqual({ value: 500 });
    expect(C.parseCloudSetting('maxSessions', '0').error).toBeTruthy();
    expect(C.parseCloudSetting('collect', 'auto')).toEqual({ value: 'auto' });
    expect(C.parseCloudSetting('collect', 'sometimes').error).toBeTruthy();
    expect(C.parseCloudSetting('deleteBranch', 'off')).toEqual({ value: false });
    expect(C.parseCloudSetting('nonsense', '1').error).toMatch(/unknown setting/);
  });

  it('shows the default for something invalid in the file', () => {
    const value = (key: string, own: object) => C.cloudSettingsView(own).find((s) => s.key === key)?.value;
    expect(value('collect', {})).toBe('ask');
    expect(value('collect', { collect: 'oops' })).toBe('ask');
    expect(value('deleteBranch', { deleteBranch: false })).toBe(false);
    expect(value('maxSessions', { maxSessions: 12 })).toBe(12);
  });

  it('suggests a setup script from the lockfile, and nothing when none shows what to install', () => {
    expect(C.suggestSetupScript(['README.md', 'package-lock.json'])).toBe('npm ci');
    expect(C.suggestSetupScript(['pnpm-lock.yaml', 'package.json'])).toMatch(/^pnpm/);
    expect(C.suggestSetupScript(['requirements.txt'])).toMatch(/^pip/);
    expect(C.suggestSetupScript(['package.json', 'README.md'])).toBeNull();
  });
});

describe('cost figures with cloud tracks', () => {
  const R = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
    costStatistics: (q: { tasks: object[] }, o?: object) => { total: { n: number }; cloudNotMeasured: number };
  };
  it('leaves a cloud track out of the figures and counts it', () => {
    const cost = { usd: 0.01, measured: NOW, tokens: { sum: 10 }, agents: [] };
    const s = R.costStatistics({
      tasks: [
        { id: 'L', class: 'K', status: 'done', done: NOW, cost: { ...cost, usd: 5 } },
        { id: 'C', class: 'K', status: 'done', done: NOW, cost, cloud: { started: NOW } },
      ],
    });
    expect(s.total.n).toBe(1);
    expect(s.cloudNotMeasured).toBe(1);
  });
});
