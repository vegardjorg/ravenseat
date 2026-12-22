// =============================================================
// hostUsageQuota.test.ts: usage and quota per host (HN-6, plans/host-neutral-2026-12.md).
//
// Proves: a host with no usage reader (Codex, Antigravity today) reads "not measured", never the Claude status line's
// numbers (lib/rateLimits.js readObserved, observedWindow); a reading is used only by the host whose client wrote it
// (legacy readings without a client are the default client's); an adapter's optional rateWindows(input) and
// usageLimitFrom(input) are used when present, and without them a client with no hooks or entries gives null
// (lib/usageLimit.js decide); the capacity provider names the running host, not 'claude' (lib/capacityProvider.js).
// Unit level: temporary folders only, no process.
// =============================================================
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RL = require('../../../../plugin/scripts/orchestrator/lib/rateLimits.js') as any;
const UL = require('../../../../plugin/scripts/orchestrator/lib/usageLimit.js') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/capacityProvider.js') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;

const NOW = Date.parse('2026-12-19T12:00:00Z');
const future = (h: number) => (NOW + h * 3_600_000) / 1000;
const claudeReading = (extra: object = {}) => ({
  time: new Date(NOW - 5 * 60_000).toISOString(),
  five_hour: { used_percentage: 100, resets_at: future(2) },
  seven_day: { used_percentage: 74, resets_at: future(40) },
  ...extra,
});

const dirs: string[] = [];
function folderWith(reading: object | null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn6-'));
  dirs.push(dir);
  if (reading) fs.writeFileSync(path.join(dir, RL.FILE), JSON.stringify(reading));
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe('HN-6 quota per host (lib/rateLimits.js)', () => {
  it('a host with no usage reader shows not measured, never a Claude number', () => {
    for (const host of ['codex', 'antigravity']) {
      const dir = folderWith(claudeReading({ client: 'claude' }));
      const seen = RL.readObserved(dir, { env: { RAVENSEAT_HOST: host } });
      expect(seen).toBeNull();
      const week = RL.observedWindow(seen, 'seven_day', { now: NOW });
      expect(week.error).toMatch(/^not measured/);
      expect('percent' in week).toBe(false);
      // A legacy reading (no client field) is the default client's: still never a Codex or Antigravity number.
      expect(RL.readObserved(folderWith(claudeReading()), { env: { RAVENSEAT_HOST: host } })).toBeNull();
    }
  });

  it('the host that wrote the reading reads it as before (legacy readings are the default client)', () => {
    const tagged = RL.readObserved(folderWith(claudeReading({ client: 'claude' })), { env: {} });
    expect(tagged?.seven_day?.used_percentage).toBe(74);
    const legacy = RL.readObserved(folderWith(claudeReading()), { env: {} });
    expect(RL.observedWindow(legacy, 'seven_day', { now: NOW })).toMatchObject({ percent: 74 });
  });

  it('a reading another client wrote is not the host\'s; anyClient gives the raw file (the status line\'s own compare)', () => {
    const dir = folderWith(claudeReading({ client: 'codex' }));
    expect(RL.readObserved(dir, { env: {} })).toBeNull();
    expect(RL.readObserved(dir, { anyClient: true })?.client).toBe('codex');
    expect(RL.readObserved(folderWith(null), { anyClient: true })).toBeNull();
  });

  it('fromStatusInput reads through the adapter: rateWindows when present, null (not measured) without a reader', () => {
    const input = { rate_limits: { seven_day: { used_percentage: 42, resets_at: future(10) } } };
    const claude = RL.fromStatusInput(input, NOW);
    expect(claude).toMatchObject({ time: new Date(NOW).toISOString(), five_hour: null, seven_day: { used_percentage: 42 }, client: 'claude' });
    expect(RL.fromStatusInput(input, NOW, { adapter: C.clientFor('codex') })).toBeNull();
    expect(RL.fromStatusInput(input, NOW, { adapter: C.clientFor('antigravity') })).toBeNull();
    const own = { id: 'fake', capabilities: { hooks: false }, rateWindows: () => ({ five_hour: { used_percentage: 9, resets_at: future(1) } }) };
    expect(RL.fromStatusInput({}, NOW, { adapter: own })).toMatchObject({ five_hour: { used_percentage: 9 }, seven_day: null, client: 'fake' });
    expect(RL.fromStatusInput({}, NOW, { adapter: { id: 'fake', rateWindows: () => null } })).toBeNull();
  });
});

describe('HN-6 usage limit per client (lib/usageLimit.js decide)', () => {
  const rejected = JSON.stringify({ type: 'assistant', quotaLimits: { status: 'rejected', resetsAt: future(3), rateLimitType: 'five_hour' } });

  it('a client with no usage reader never pauses on Claude data (transcript or status line)', () => {
    for (const id of ['codex', 'antigravity']) {
      const rec = UL.decide({ error: 'rate_limit' }, { tail: rejected, observed: claudeReading({ client: 'claude' }), now: NOW, adapter: C.clientFor(id) });
      expect(rec).toBeNull();
    }
  });

  it('the default client decides from its transcript and its own status line reading as before', () => {
    expect(UL.decide({ error: 'rate_limit' }, { tail: rejected, now: NOW })).toMatchObject({ type: 'five_hour', source: 'transcript' });
    expect(UL.decide({ error: 'rate_limit' }, { observed: claudeReading(), now: NOW })).toMatchObject({ type: 'five_hour', source: 'statusline' });
    // A reading another client wrote is not this session's window.
    expect(UL.decide({ error: 'rate_limit' }, { observed: claudeReading({ client: 'codex' }), now: NOW })).toBeNull();
  });

  it('an adapter with usageLimitFrom(input) decides from it (source client)', () => {
    const own = { id: 'fake', usageLimitFrom: (input: any) => (input?.error === 'quota' ? { resetsAt: future(5), type: 'seven_day' } : null) };
    expect(UL.decide({ error: 'quota' }, { now: NOW, adapter: own })).toMatchObject({ type: 'seven_day', source: 'client', until: new Date(future(5) * 1000).toISOString() });
    expect(UL.decide({ error: 'other' }, { now: NOW, adapter: own })).toBeNull();
    const noTime = { id: 'fake', usageLimitFrom: () => ({ resetsAt: null, type: null }) };
    expect(UL.decide({}, { now: NOW, adapter: noTime })).toMatchObject({ source: 'default', until: new Date(NOW + UL.DEFAULT_PAUSE_MS).toISOString() });
  });
});

describe('HN-6 capacity provider names the running host (lib/capacityProvider.js)', () => {
  it('no client given: the host from RAVENSEAT_HOST, never a fixed claude', () => {
    expect(CP.providerClient(null, { env: { RAVENSEAT_HOST: 'codex' } })).toBe('codex');
    expect(CP.providerClient(undefined, { env: { RAVENSEAT_HOST: 'antigravity' } })).toBe('antigravity');
    expect(CP.providerClient('claude', { env: { RAVENSEAT_HOST: 'codex' } })).toBe('claude');
  });
});
