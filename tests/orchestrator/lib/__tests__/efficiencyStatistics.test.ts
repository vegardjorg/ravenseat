// =============================================================
// efficiencyStatistics.test.ts: the Efficiency block (EFF-0b, lib/statisticsSections.js costFigures, efficiencyBlock,
// efficiencyLines) and its one-source promise.
//
// What the tests prove:
//   - from a fixture time log and queue.json the block gives the expected numbers: cost per accepted task (all in and
//     the direct median), first pass, right first time, lead time, owner interventions, reviewer hit rate, the
//     build/review/fix split and the UNLINKED share as its own line; zero session rows say "no session rows yet",
//   - every item has a one-line help and says whether it is an estimate; $ is labelled "at list price",
//   - `ravenseat cost --json` and the board's sections give the same block on the same fixture (one source),
//   - an empty queue and log give the empty block, and an error in the block leaves only the block out.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { cleanGitEnv } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

const now = Date.now();
const HOUR = 3_600_000;
const iso = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString();
const tokens = (n: number) => ({ input: n, output: n / 10, cache_read: n * 2, cache_written: n / 2 });

// A: merged after one fix round from the reviewer; B: merged first time; C: still running; D: done long ago (outside).
const queue = {
  created: iso(2000),
  limits: {},
  projects: {},
  resolved: [],
  changelog: [],
  tasks: [
    {
      id: 'A',
      title: 'A',
      class: 'K',
      status: 'done',
      content_min: 60,
      added_at: iso(100),
      started: iso(90),
      delivered: iso(60),
      done: iso(48),
      resumed: [{ reason: 'fix', round: 1, from: ['reviewer'] }],
      cost: {
        usd: 2,
        phases: { build: 1.5, review: 0.3, fix: 0.2, fix_rounds: 1 },
        agents: [{ type: 'reviewer', findings: { H: 1, M: 0, L: 0 } }],
      },
    },
    {
      id: 'B',
      title: 'B',
      class: 'K',
      status: 'done',
      content_min: 60,
      added_at: iso(50),
      started: iso(40),
      delivered: iso(30),
      done: iso(24),
      cost: {
        usd: 1,
        phases: { build: 0.8, review: 0.2, fix: 0, fix_rounds: 0 },
        agents: [{ type: 'reviewer', findings: { H: 0, M: 0, L: 0 } }],
      },
    },
    { id: 'C', title: 'C', class: 'K', status: 'running', content_min: 30, added_at: iso(20), started: iso(10) },
    { id: 'D', title: 'D', class: 'K', status: 'done', content_min: 30, added_at: iso(2000), started: iso(1990), done: iso(1980) },
  ],
};
const done = (agent: string, track: string, type: string, hoursAgo: number, n: number) => ({
  event: 'done',
  time: iso(hoursAgo),
  agent_id: agent,
  agent_type: type,
  track,
  model: 'claude-sonnet-4-5',
  tokens: tokens(n),
});
// Two track agents, one reviewer, and one agent without a task id (its label is its own id: unlinked).
const rows = [
  done('a1', 'A', 'track', 60, 100_000),
  done('a2', 'A', 'reviewer', 59, 20_000),
  done('b1', 'B', 'track', 30, 50_000),
  done('x1', 'x1', 'general-purpose', 20, 30_000),
];
const events = TK.usageEvents(rows);
const usdOf = (agent: string) => events.filter((h: any) => h.agent === agent).reduce((s: number, h: any) => s + h.usd, 0);
const total = events.reduce((s: number, h: any) => s + h.usd, 0);

const from = now - SX.EFFICIENCY_DAYS * 86_400_000;
const to = now + 1;
const blockOf = (q = queue, r = rows) => {
  const ev = TK.usageEvents(r);
  return SX.efficiencyBlock({ queue: q, events: ev, from, to, figures: SX.costFigures({ queue: q, rows: r, events: ev, from, to }) });
};
const byKey = (b: any) => Object.fromEntries(b.items.map((x: any) => [x.key, x]));
const money = (x: number) => `$${x.toFixed(2)}`;

describe('the Efficiency block from a fixture', () => {
  const b = blockOf();
  const k = byKey(b);

  it('has the nine figures in a fixed order, the unlinked share last on its own line', () => {
    expect(b.items.map((x: any) => x.key)).toEqual([
      'costAllIn',
      'costDirect',
      'firstPass',
      'rightFirstTime',
      'leadTime',
      'overhead',
      'interventions',
      'reviewerHit',
      'split',
      'unlinked',
    ]);
    expect(b.empty).toBe(false);
    expect(b.days).toBe(28);
  });

  it('cost per accepted task: all measured cost / 2 accepted, and the median of the tasks own cost', () => {
    expect(k.costAllIn.value).toBe(Math.round((total / 2) * 100) / 100);
    expect(k.costAllIn.text).toBe(`${money(total / 2)} at list price`);
    expect(k.costAllIn.tokens).toMatch(/k tokens \(agents only\)$/);
    expect(k.costDirect.value).toBe(1.5);
    expect(k.costDirect.text).toBe('$1.50 at list price');
  });

  it('first pass and right first time: 1 of 2', () => {
    expect(k.firstPass.value).toBe(50);
    expect(k.firstPass.text).toBe('50 % (1 of 2)');
    expect(k.rightFirstTime.text).toBe('50 % (1 of 2)');
  });

  it('lead time: added to done, p50 and p85 by nearest rank', () => {
    // A: 52 h, B: 26 h.
    expect(k.leadTime.value).toBe(26 * 60);
    expect(k.leadTime.text).toBe('p50 26 h, p85 2.2 d');
  });

  it('zero session rows: the overhead says so instead of a number', () => {
    expect(k.overhead.value).toBeNull();
    expect(k.overhead.text).toBe('no session rows yet');
  });

  it('owner interventions per task, reviewer hit rate and the split', () => {
    expect(k.interventions.value).toBe(0);
    expect(k.reviewerHit.value).toBe(50);
    expect(k.reviewerHit.text).toBe('50 % (1 of 2 runs found something, 1 led to a fix round)');
    expect(k.split.text).toBe('$2.30 / $0.50 / $0.20 at list price (fix 7 %)');
  });

  it('the unlinked share: the agent without a task id against all measured cost', () => {
    const share = Math.round((usdOf('x1') / total) * 1000) / 10;
    expect(k.unlinked.value).toBe(share);
    expect(k.unlinked.text).toBe(`${share} % (${money(usdOf('x1'))} of ${money(total)} at list price)`);
    expect(k.unlinked.tokens).toBe('108k tokens');
    expect(k.unlinked.detail).toBe('most: no-task-id, 1 agent(s)');
  });

  it('every figure has a one-line help, and the $ figures are marked as estimates', () => {
    for (const x of b.items) {
      expect(x.help.length).toBeGreaterThan(20);
      expect(x.help).not.toContain('\n');
      expect(x.help).toMatch(/Exact|Estimate/);
    }
    for (const key of ['costAllIn', 'costDirect', 'overhead', 'split', 'unlinked']) expect(k[key].estimate).toBe(true);
    for (const key of ['firstPass', 'leadTime', 'reviewerHit']) expect(k[key].estimate).toBe(false);
  });

  it('a session row turns the overhead into a number', () => {
    const withSession = [...rows, { event: 'session', time: iso(5), session_id: 's1', usd: 4, orchestrator: true }];
    const o = byKey(blockOf(queue, withSession)).overhead;
    expect(o.value).toBe(4);
    expect(o.text).toMatch(/^\$4\.00 at list price, \d+(\.\d)? % of track cost \+ overhead, \$2\.00 per merged change$/);
  });

  it('the text lines carry the same texts', () => {
    const lines = SX.efficiencyLines(b, 'last 28 days');
    expect(lines[0]).toBe('Efficiency (last 28 days; $ at list price):');
    expect(lines).toContain(`  Unlinked cost: ${k.unlinked.text} · ${k.unlinked.tokens} (${k.unlinked.detail})`);
  });

  it('an empty queue and log give the empty block', () => {
    const e = blockOf({ ...queue, tasks: [] }, []);
    expect(e.empty).toBe(true);
    expect(SX.efficiencyLines(e, 'x')).toEqual(['Efficiency (x): no task accepted and no cost measured in the window.']);
  });
});

describe('the board sections carry the block', () => {
  it('as sections.efficiency, the same as the block over the same window', () => {
    const stat = S.statistics(queue, rows, { now });
    const sx = SX.sections({ queue, rows, statistics: stat, now });
    expect(sx.efficiency.items).toEqual(blockOf().items);
  });

  it('an error in the block leaves only the block out, with the reason', () => {
    const stat = S.statistics(queue, rows, { now });
    const sx = SX.sections({ queue, rows, statistics: stat, now, efficiency: { agentsBySession: () => { throw new Error('boom'); } } });
    expect(sx.efficiency).toEqual({ error: 'boom' });
    expect(sx.cost).toBeTruthy();
  });
});

describe('ravenseat cost and the board agree (one fixture)', () => {
  it('cost --json has the same efficiency items as the board sections', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-efficiency-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const transcripts = path.join(folder, 'transcripts');
    const log = path.join(folder, 'times.jsonl');
    fs.mkdirSync(repo);
    fs.mkdirSync(transcripts);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    seedQueue(folder, { projects: {}, extra: { created: queue.created, changelog: [] }, tasks: queue.tasks.map((t) => ({ domain: 'd', mission: 'm', ...t })) });
    fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gates: { quick: ['npm test'] }, baseGate: { enabled: false } }));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'cost', '--json'], {
      encoding: 'utf8',
      env: cleanEnv({
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: folder,
        QUEUE_GIT: repo,
        QUEUE_TIME_LOG: log,
        QUEUE_TRANSCRIPTS: transcripts,
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    const cli = JSON.parse(r.stdout);
    // EVENTS-HONEST-1: the command passes the base gate setting on.
    expect(cli.flow.gatesTwice.text).toMatch(/^The base gate is off, so no merge is checked again\./);
    const stat = S.statistics(queue, rows, { now });
    const board = SX.sections({ queue, rows, statistics: stat, now }).efficiency;
    expect(cli.efficiency.items).toEqual(board.items);
    expect(cli.efficiency.items.find((x: any) => x.key === 'unlinked').value).toBeGreaterThan(0);
  }, 60_000);
});
