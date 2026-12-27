// =============================================================
// clientLaunchSelect.test.ts: the CLIENT-LAUNCH-1 wiring in lib/logic/select.js (CLIENT-LAUNCH-WIRE-1, review M1).
// selectNext and state's blocked list use clientLaunch.fillWait with the queue config (cfg()), so a Codex task with
// clients.codex.autoLaunch on takes a fill slot, while autoLaunch off or a launcher that cannot be used keeps it waiting
// with clientWait's reason. clientWait itself stays unchanged. Pure: an injected config file (QUEUE_CONFIG), no process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-client-select-'));
const saved = { QUEUE_CONFIG: process.env.QUEUE_CONFIG, QUEUE_ROOT: process.env.QUEUE_ROOT, RAVENSEAT_HOST: process.env.RAVENSEAT_HOST };
let n = 0;

/** Points cfg() at a fresh config file with this clients block (and optional tracks block). */
function useConfig(extra: object) {
  n += 1;
  const file = path.join(dir, `queue.config.${n}.json`);
  fs.writeFileSync(file, JSON.stringify({ gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, ...extra }));
  process.env.QUEUE_CONFIG = file;
  process.env.QUEUE_ROOT = dir;
  process.env.RAVENSEAT_HOST = 'claude';
  BASE.resetConfig();
}

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  BASE.resetConfig();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const task = (id: string, extra: object = {}) => ({ id, title: id, domain: id.toLowerCase(), class: 'K', status: 'waiting', mission: 'x', ...extra });
const queue = () => ({
  tasks: [task('CL'), task('CX', { client: 'codex', class: 'U' }), task('CW', { client: 'codex', class: 'K' })],
  resolved: [],
  limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
});
const ON = { clients: { codex: { autoLaunch: true, launch: ['node', 'codex-launch.mjs'] } } };
const ids = (q: object) => SEL.selectNext(q).map((v: { id: string }) => v.id);
const blockedOf = (q: object, id: string) => SEL.state(q).blocked.find((b: { id: string }) => b.id === id)?.blockers ?? [];

describe('select.js fill sites use fillWait with the queue config (CLIENT-LAUNCH-1)', () => {
  it('autoLaunch on: the Codex tasks take fill slots next to the Claude task, a writing one too (SELF-CODEX-1)', () => {
    useConfig(ON);
    expect(ids(queue()).sort()).toEqual(['CL', 'CW', 'CX']);
    for (const id of ['CX', 'CW']) expect(blockedOf(queue(), id)).toEqual([]);
    // clientWait itself is unchanged: cloud routing, pick and resume still see the task as another client's
    expect(SEL.clientWait(task('CX', { client: 'codex', class: 'U' }))).toContain('waiting for codex');
  });

  it('autoLaunch on without a launcher of its own: Ravenseat starts Codex itself, through the adapter\'s builder', () => {
    useConfig({ clients: { codex: { autoLaunch: true } } });
    expect(ids(queue()).sort()).toEqual(['CL', 'CW', 'CX']);
  });

  it('autoLaunch off (default) or a launcher that cannot be used: the Codex task waits with clientWait reason', () => {
    for (const extra of [{}, { clients: { codex: { autoLaunch: false } } }, { clients: { codex: { autoLaunch: true, launch: 'node x.mjs' } } }]) {
      useConfig(extra);
      expect(ids(queue()), JSON.stringify(extra)).toEqual(['CL']);
      expect(blockedOf(queue(), 'CX').join(' '), JSON.stringify(extra)).toContain('waiting for codex');
    }
  });

  it('tracks.launch alone is enough as the launcher for a Codex U task with autoLaunch on', () => {
    useConfig({ clients: { codex: { autoLaunch: true } }, tracks: { launch: ['node', 'all.mjs'] } });
    expect(ids(queue())).toEqual(expect.arrayContaining(['CL', 'CX']));
  });
});
