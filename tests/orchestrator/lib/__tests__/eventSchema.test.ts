// =============================================================
// eventSchema.test.ts: locks that every event row writer emits schema_v: 1 and matches plugin/docs/events.md (SEAM-3).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const ER = require('../../../../plugin/scripts/orchestrator/lib/eventRows.js');
const TL = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows.js');
const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const DOC_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'events.md');

/** Parses markdown table rows `| \`event\` | fields | ... |` from plugin/docs/events.md -> Map<event, Set<field>>. */
function parseDocumentedEvents(md: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const line of md.split(/\r?\n/)) {
    const m = /^\|\s*`([a-zA-Z0-9_-]+)`\s*\|\s*([^|]+)\|/.exec(line);
    if (!m) continue;
    const event = m[1];
    if (event === 'event' || event === 'schema_v' || event === 'time') continue;
    const fields = new Set<string>(['schema_v', 'time', 'event']);
    for (const fm of m[2].matchAll(/`([a-zA-Z0-9_]+)\??`/g)) fields.add(fm[1]);
    map.set(event, fields);
  }
  return map;
}

describe('event row schema and docs/events.md writer-match (SEAM-3)', () => {
  const docText = fs.readFileSync(DOC_PATH, 'utf8');
  const documented = parseDocumentedEvents(docText);

  it('documents every event in eventRows.EVENTS and guardLog.EVENTS', () => {
    for (const name of ER.EVENTS as Set<string>) {
      expect(documented.has(name), `missing in docs/events.md: ${name}`).toBe(true);
    }
    for (const name of Object.values(GL.EVENTS) as string[]) {
      expect(documented.has(name), `missing in docs/events.md: ${name}`).toBe(true);
    }
    for (const name of ['start', 'done', 'gate', 'gateLayer', 'compact', 'config-changed-outside-cli']) {
      expect(documented.has(name), `missing in docs/events.md: ${name}`).toBe(true);
    }
  });

  it('every real writer emits schema_v: 1 and only fields documented in plugin/docs/events.md', () => {
    const T = '2026-12-08T12:00:00.000Z';
    const samples: Record<string, unknown>[] = [
      ER.fixRoundRow({ time: T, task: 'A', reason: 'fix', round: 1, from: ['reviewer'] }),
      ER.mergeConflictRow({ time: T, task: 'A', files: 2, branch: 'queue/A', guard: true }),
      ER.baseGateRow({ time: T, tip: 'abc', ok: false, run: { durationSec: 2 }, madeRedBy: { task: 'A' }, fixTask: 'A-BASE1', note: 'n' }),
      ER.flakyGateRow({ time: T, tip: 'abc', commands: ['npm test'], source: 'base', task: 'A' }),
      ER.ciWatchRow({ time: T, sha: 'abc', verdict: 'check', runs: 1, red: 1, task: 'CI-1', question: 'Q1', failures: [{ name: 'ci', excerpt: 'fail' }] }),
      ER.triageRow({ time: T, task: 'A', verdict: 'stale', by: 'owner' }),
      ER.loadRow({ time: T, command: 'fill', load: { freeMemoryPct: 50, cpuPct: 10 }, slots: { slots: 2, max: 4, limited: true, by: 'memory', reason: 'low' }, guard: { stop: true, summary: 'full' }, running: 2, override: true }),
      ER.queueSessionStep(null, { kind: 'active', command: 'fill', running: 1, time: T }).row,
      ER.queueSessionStep({ open: true, since: T }, { kind: 'quiet', running: 0, time: T }).row,
      ER.sessionRow({
        time: T,
        reading: { session_id: 'S1', usd: 1.5, duration_s: 60, api_duration_s: 30, context_tokens: 1000, model: 'm', five_hour_pct: 10, seven_day_pct: 20 },
        orchestrator: true,
        trigger: 'statusline',
      }),
      ER.pushRow({ time: T, detectedAt: T, remote: 'origin', branch: 'main', from: 'a', tip: 'b', batch: { tasks: ['A'], taskCount: 1, commits: 2 }, health: 'green', verdict: 'READY' }),
      TL.gateRow({ time: T, track: 'A', branch: 'queue/A', kind: 'quick', gates: ['npm test'], failed: ['npm test'], durationSec: 3, exit: 1, timedOut: true, attempt: 2, errors: { 'npm test': 'err' }, notRun: [], flaky: [], flakyFiles: [], durations: { 'npm test': 3 }, sha: 'abc', clean: true, tree: 't', setupHash: 'h', toolchain: 'tc', evidence: true, waitSec: 1, minFreeMemoryPct: 40, startFreeMemoryPct: 50 }),
      TL.gateLayerRow({ time: T, layer: 'deferral', source: 'receive', track: 'A', sha: 'abc', reason: 'deferred to batch gate' }),
      TL.sessionCompactRow({ time: T, sessionId: 'S1', orchestrator: true }),
      ...TL.trackCompactRows({ time: T, agentId: 'a1', agentType: 'track', track: 'A', before: 0, after: 1 }),
      TL.killedDoneRow({ time: T, start: { wave: 'queue', track: 'A', agent_id: 'a1', agent_type: 'track' }, stat: { cost_usd: 0.5, tokens: { input: 1 } } }),
      GL.row({ guard: 'push', rule: 'npx-unknown', decision: 'deny', agentType: 'track', agentId: 'a1', task: 'A', pkg: 'foo', now: new Date(T) }),
      GL.row({ guard: 'push', rule: 'push-batch', decision: 'ask', agentType: null, now: new Date(T) }),
      GL.row({ guard: 'secrets', rule: 'env-read', decision: 'log', agentType: 'track', now: new Date(T) }),
      GL.outsideCliRow('secretScan.enabled', false, { now: new Date(T), where: 'doctor' }),
    ];

    expect(ER.EVENT_SCHEMA_VERSION).toBe(1);
    expect(TL.EVENT_SCHEMA_VERSION).toBe(1);

    for (const row of samples) {
      expect(row.schema_v, JSON.stringify(row)).toBe(1);
      expect(typeof row.time, JSON.stringify(row)).toBe('string');
      const ev = String(row.event);
      const allowed = documented.get(ev);
      expect(allowed, `event ${ev} missing in docs/events.md`).toBeDefined();
      for (const k of Object.keys(row)) {
        expect(allowed!.has(k), `undocumented field ${ev}.${k} in docs/events.md`).toBe(true);
      }
    }
  });
});
