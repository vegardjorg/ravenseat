// =============================================================
// costGuard.test.ts: the cost guard.
//
// The rule is enforced in lib/costGuard.js and run by hook-context.mjs in the active orchestrator session. The tests
// prove the threshold logic as pure functions, and the hook end to end as a process against a temporary queue
// (QUEUE_FOLDER, QUEUE_TIME_LOG, QUEUE_TRANSCRIPTS), never the real one.
//   - Warning when a track passes FACTOR (3) x the average cost for its class (finished last 7 days, at least 3), once per track.
//   - Without that history (the first runaway track of a class, red team 18): FACTOR x the task's own estimate, named as such.
//   - The class from the mission file, otherwise the queue's class.
//   - No automatic stop: the output is never decision: block.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type Warning = { id: string; class: string; usd: number; baseline: 'average' | 'estimate'; average: number | null; estimate?: number; basis?: string | null; limit: number; n: number };
type Candidate = { agent: string; type: string; safe: boolean; row: { time: string } | null };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const K = require('../../../../plugin/scripts/orchestrator/lib/costGuard') as {
  FACTOR: number;
  MIN_N: number;
  INTERVAL_MS: number;
  settings: (cfg: unknown) => { mode: 'notify' | 'off'; factor: number };
  classFromMission: (t: string | null) => string | null;
  averagePerClass: (s: unknown) => Record<string, { average: number; n: number }>;
  liveAgents: (rows: unknown[], id: string, o?: { from?: string | null }) => Candidate[];
  shouldMeasure: (t: unknown, now: number, interval?: number) => boolean;
  assess: (a: {
    measurements: { id: string; class: string | null; usd: number; estimate?: { usd: number; basis: string }; status?: string; delivered?: boolean }[];
    average: Record<string, { average: number; n: number }>;
    notified?: Record<string, { usd: number; time: string }>;
    factor?: number;
    minN?: number;
    now?: number;
  }) => { notices: Warning[]; notified: Record<string, { usd: number; time: string }> };
  trackMessage: (v: Warning, factor?: number) => string;
  hookText: (v: Warning[], o?: { factor?: number }) => { systemMessage: string; additionalContext: string } | null;
};

const NOW = Date.parse('2026-10-07T12:00:00Z');
const AVERAGE = { K: { average: 10, n: 4 }, D: { average: 5, n: 2 } };

describe('classFromMission', () => {
  it('reads the table row in the mission file', () => {
    expect(
      K.classFromMission('# X\n\n| | |\n|---|---|\n| Class | K (weight 1.0), estimate about 30 min |\n'),
    ).toBe('K');
    expect(K.classFromMission('| Class | D+ (weight 2.0) |')).toBe('D+');
  });
  it('falls back to "class X" in the title, and gives null without a match', () => {
    expect(K.classFromMission('## TRACK A (Something; source: x; class D, estimate 40 min)')).toBe('D');
    expect(K.classFromMission('no class here')).toBeNull();
    expect(K.classFromMission(null)).toBeNull();
  });
});

describe('averagePerClass', () => {
  it('is sum / n per class from costStatistics', () => {
    expect(
      K.averagePerClass({
        perClass: [
          { class: 'K', n: 3, usd: 31 },
          { class: 'D', n: 0, usd: 0 },
        ],
      }),
    ).toEqual({ K: { average: 10.33, n: 3 } });
  });
});

describe('assess (the threshold)', () => {
  it('notifies above 3x the average (FACTOR), not at or below', () => {
    const r = K.assess({
      measurements: [
        { id: 'A', class: 'K', usd: 30.01 },
        { id: 'B', class: 'K', usd: 30 },
        { id: 'C', class: 'K', usd: 3 },
      ],
      average: AVERAGE,
      now: NOW,
    });
    expect(r.notices).toEqual([{ id: 'A', class: 'K', usd: 30.01, baseline: 'average', average: 10, limit: 30, n: 4 }]);
    expect(Object.keys(r.notified)).toEqual(['A']);
  });

  it('the first runaway track of a class: without class history its own estimate is the baseline, at the same FACTOR', () => {
    // Red team scenario 18: class D has n=2 and U none, so no average is usable; each task's estimate is.
    const r = K.assess({
      measurements: [
        { id: 'D1', class: 'D', usd: 7.51, estimate: { usd: 2.5, basis: 'model' } },
        { id: 'D2', class: 'D', usd: 7.5, estimate: { usd: 2.5, basis: 'model' } },
        { id: 'U1', class: 'U', usd: 4, estimate: { usd: 1.2, basis: 'class' } },
        // A class WITH history keeps the class average, even when its estimate is lower.
        { id: 'K1', class: 'K', usd: 20, estimate: { usd: 1, basis: 'model' } },
      ],
      average: AVERAGE,
      now: NOW,
    });
    expect(r.notices).toEqual([
      { id: 'D1', class: 'D', usd: 7.51, baseline: 'estimate', average: null, estimate: 2.5, basis: 'model', limit: 7.5, n: 2 },
      { id: 'U1', class: 'U', usd: 4, baseline: 'estimate', average: null, estimate: 1.2, basis: 'class', limit: 3.6, n: 0 },
    ]);
    // The messages say which baseline was used.
    const t = K.hookText(r.notices);
    expect(t?.systemMessage).toContain("D1 (D) $7.51 > 3x its estimate $2.5 (limit $7.5; baseline: the task's estimate, the class default, since the class has n=2 finished last 7d, fewer than 3)");
    expect(t?.systemMessage).toContain('U1 (U) $4 > 3x its estimate $1.2 (limit $3.6; baseline: the task\'s estimate, calibrated on the class');
    expect(K.trackMessage(r.notices[0])).toMatch(/^COST_GUARD D1: usage is \$7\.51, over 3x its own estimate \(\$2\.5, the class default; class D has fewer than 3 finished tasks in 7 days\)\. Wrap up/);
    const avg = K.assess({ measurements: [{ id: 'A', class: 'K', usd: 31 }], average: AVERAGE }).notices;
    expect(K.hookText(avg)?.systemMessage).toContain('baseline: the class average, n=4 last 7d');
  });

  it('no baseline at all (no usable average and no estimate above 0): nothing is said', () => {
    const r = K.assess({
      measurements: [
        { id: 'D1', class: 'D', usd: 100, estimate: { usd: 0, basis: 'model' } },
        { id: 'X', class: null, usd: 100 },
      ],
      average: { ...AVERAGE, D: { average: 0, n: 5 } },
    });
    expect(r.notices).toEqual([]);
  });

  it('does not notify when the class has too few finished tasks or an unknown class, and no estimate is given', () => {
    const r = K.assess({
      measurements: [
        { id: 'D1', class: 'D', usd: 100 },
        { id: 'U1', class: 'U', usd: 100 },
        { id: 'X', class: null, usd: 100 },
      ],
      average: AVERAGE,
    });
    expect(r.notices).toEqual([]);
  });

  it('notifies each track once, and forgets tracks no longer running', () => {
    const first = K.assess({
      measurements: [{ id: 'A', class: 'K', usd: 35 }],
      average: AVERAGE,
      now: NOW,
    });
    const others = K.assess({
      measurements: [{ id: 'A', class: 'K', usd: 40 }],
      average: AVERAGE,
      notified: first.notified,
    });
    expect(others.notices).toEqual([]);
    const done = K.assess({ measurements: [], average: AVERAGE, notified: others.notified });
    expect(done.notified).toEqual({});
  });

  it('the hook text notifies the orchestrator and has a message for the track, never block', () => {
    const v = K.assess({ measurements: [{ id: 'A', class: 'K', usd: 45 }], average: AVERAGE }).notices;
    const t = K.hookText(v);
    expect(t?.systemMessage).toMatch(/Cost guard: A \(K\) \$45 > 3x average \$10/);
    expect(t?.additionalContext).toMatch(/SendMessage/);
    expect(K.trackMessage(v[0])).toMatch(/PARTIAL/);
    expect(t).not.toHaveProperty('decision');
    expect(K.hookText([])).toBeNull();
  });

  // COST-OPT (owner 10.12): a track that has delivered (status review or done, or a delivery the queue has seen while it
  // is still running) never gets a notice; on 10.12 OF-1 got one after it had delivered, which was only noise.
  it('a delivered track never gets a notice, whatever its usage', () => {
    const r = K.assess({
      measurements: [
        { id: 'R', class: 'K', usd: 99, status: 'review' },
        { id: 'D', class: 'K', usd: 99, status: 'done' },
        { id: 'S', class: 'K', usd: 99, status: 'running', delivered: true },
        { id: 'A', class: 'K', usd: 99, status: 'running' },
      ],
      average: AVERAGE,
      now: NOW,
    });
    expect(r.notices.map((v) => v.id)).toEqual(['A']);
    expect(Object.keys(r.notified)).toEqual(['A']);
  });

  it('a configured factor moves the threshold and is named in both texts', () => {
    const at4 = (usd: number) =>
      K.assess({ measurements: [{ id: 'A', class: 'K', usd }], average: AVERAGE, factor: 4, now: NOW }).notices;
    expect(at4(35)).toEqual([]);
    const v = at4(41);
    expect(v).toEqual([{ id: 'A', class: 'K', usd: 41, baseline: 'average', average: 10, limit: 40, n: 4 }]);
    expect(K.hookText(v, { factor: 4 })?.systemMessage).toMatch(/A \(K\) \$41 > 4x average \$10/);
    expect(K.trackMessage(v[0], 4)).toMatch(/over 4x the average for class K/);
  });
});

describe('settings (costGuard.mode and costGuard.factor)', () => {
  it('defaults to notify at FACTOR, today\'s behaviour', () => {
    expect(K.settings({})).toEqual({ mode: 'notify', factor: K.FACTOR });
    expect(K.settings(undefined)).toEqual({ mode: 'notify', factor: 3 });
  });

  it('reads off and a positive factor; an unusable factor keeps the default', () => {
    expect(K.settings({ costGuard: { mode: 'off' } }).mode).toBe('off');
    expect(K.settings({ costGuard: { mode: 'notify', factor: 2.5 } })).toEqual({ mode: 'notify', factor: 2.5 });
    for (const factor of [0, -1, 'x', null]) expect(K.settings({ costGuard: { factor } }).factor, String(factor)).toBe(3);
    // An unknown mode keeps the notice (the safe side: the guard stays on).
    expect(K.settings({ costGuard: { mode: 'quiet' } }).mode).toBe('notify');
  });
});

describe('shouldMeasure', () => {
  it('measures the first time and when the interval has passed', () => {
    expect(K.shouldMeasure({}, NOW)).toBe(true);
    const t = { last_measured: new Date(NOW - 60_000).toISOString() };
    expect(K.shouldMeasure(t, NOW)).toBe(false);
    expect(K.shouldMeasure(t, NOW + K.INTERVAL_MS)).toBe(true);
    expect(K.shouldMeasure(t, NOW, 0)).toBe(true);
  });
});

describe('liveAgents', () => {
  const rows = [
    {
      time: '2026-10-07T10:00:00Z',
      track: 'a1b2c3',
      event: 'start',
      agent_id: 'a1b2c3d4',
      agent_type: 'track',
    },
    {
      time: '2026-10-07T10:30:00Z',
      track: 'A',
      event: 'done',
      agent_id: 'a1b2c3d4',
      tokens: { output: 1 },
    },
    {
      time: '2026-10-07T10:40:00Z',
      track: 'e5f6',
      event: 'start',
      agent_id: 'e5f6g7',
      agent_type: 'track',
    },
    {
      time: '2026-10-07T10:41:00Z',
      track: 'B',
      event: 'done',
      agent_id: 'b9',
      tokens: { output: 1 },
    },
    {
      time: '2026-10-07T10:42:00Z',
      track: 'g',
      event: 'start',
      agent_id: 'gx',
      agent_type: 'general-purpose',
    },
    {
      time: '2026-09-01T10:00:00Z',
      track: 'old',
      event: 'start',
      agent_id: 'old1',
      agent_type: 'track',
    },
    {
      time: '2026-10-07T11:00:00Z',
      track: 'A-r2',
      event: 'done',
      agent_id: 'r2',
      tokens: { output: 1 },
    },
  ];
  it('includes safe ones (label, also fix round) and running track candidates after start', () => {
    const r = K.liveAgents(rows, 'A', { from: '2026-10-07T09:00:00Z' });
    const summary = r.map((x) => [x.agent, x.safe]);
    expect(summary).toEqual([
      ['a1b2c3d4', true],
      ['e5f6g7', false],
      ['r2', true],
    ]);
    expect(r[0].row?.time).toBe('2026-10-07T10:30:00Z');
  });
});

// ---- Process: the hook against a temporary queue (never the real one) ----
describe('hook-context.mjs: the cost guard end to end', () => {
  const ORCHESTRATOR = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  let folder: string;

  const env = () => ({
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_GIT: folder,
    QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: join(folder, 'transcripts'),
    // The test's own config (written in beforeEach), so the project's costGuard setting never decides these tests.
    QUEUE_CONFIG: join(folder, 'queue.config.json'),
    COST_GUARD_INTERVAL_MIN: '0',
    COST_GUARD_BY: '',
    CONTEXT_WARNING: '',
    CONTEXT_STOP: '',
    CONTEXT_WIND_DOWN: '',
    CONTEXT_STOP_ORCHESTRATOR: '',
  });
  function run(file: string, args: string[], input?: string) {
    try {
      return execFileSync(process.execPath, [join(ORCHESTRATOR, file), ...args], {
        env: env(),
        // The temporary folder is the tree the hook runs in, so the mission file (folder/X.md) lies inside a root the
        // shared mission path rule allows (lib/missionPath.js, MISSION-PATH-1); a path outside every root is never read.
        cwd: folder,
        encoding: 'utf8',
        input,
        stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return String((e as { stdout?: string }).stdout ?? '');
    }
  }
  /** The orchestrator's transcript: an orchestrator call now and a small context (below all context limits). */
  function transcript() {
    const now = new Date().toISOString();
    const filePath = join(folder, 'orch.jsonl');
    writeFileSync(
      filePath,
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: now,
          message: {
            content: [
              {
                type: 'tool_use',
                name: 'Bash',
                input: { command: 'node scripts/orchestrator/queue.mjs orchestrator pulse' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: now,
          message: {
            content: [{ type: 'text', text: 'ok' }],
            usage: { input_tokens: 1, cache_read_input_tokens: 999 },
          },
        }),
      ].join('\n') + '\n',
    );
    return filePath;
  }
  const hook = (sessionId: string) => {
    const out = run(
      'hook-context.mjs',
      [],
      JSON.stringify({ session_id: sessionId, transcript_path: transcript(), prompt: 'hello' }),
    );
    return out ? JSON.parse(out) : null;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-cost-guard-'));
    mkdirSync(join(folder, 'transcripts'));
    writeFileSync(join(folder, 'queue.config.json'), '{}\n');
    const mission = join(folder, 'X.md');
    writeFileSync(mission, '# X\n\n| | |\n|---|---|\n| Class | K (weight 1.0) |\n');
    const done = new Date(Date.now() - 86_400_000).toISOString();
    const doneK = (id: string) => ({
      id,
      title: id,
      domain: 'client',
      class: 'K',
      status: 'done',
      done,
      mission: 'x',
      cost: { usd: 10, tokens: { sum: 1 }, agents: [], measured: done },
    });
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          doneK('F1'),
          doneK('F2'),
          doneK('F3'),
          {
            id: 'X',
            title: 'X',
            domain: 'client',
            // The queue says D, the mission file says K: the file wins.
            class: 'D',
            status: 'running',
            started: new Date(Date.now() - 3_600_000).toISOString(),
            mission,
          },
        ],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
    // Ten million output tokens: far above $20 with any model price.
    writeFileSync(
      join(folder, 'times.jsonl'),
      JSON.stringify({
        time: new Date().toISOString(),
        wave: 'queue',
        track: 'X',
        event: 'done',
        agent_id: 'agentX',
        agent_type: 'track',
        tokens: { output: 10_000_000 },
      }) + '\n',
    );
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('notifies the orchestrator once when the track passes FACTOR x the average; other sessions get nothing', () => {
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    const out = hook('s1');
    expect(out).not.toHaveProperty('decision');
    // The merged answer keeps its key order (0w W3 moved the systemMessage build to clientFor().hooks.message).
    expect(Object.keys(out)).toEqual(['systemMessage', 'hookSpecificOutput']);
    expect(out.systemMessage).toMatch(/Cost guard: X \(K\)/);
    expect(out.hookSpecificOutput.additionalContext).toMatch(/COST_GUARD X/);
    const state = JSON.parse(readFileSync(join(folder, 'costGuard.json'), 'utf8'));
    expect(Object.keys(state.notified)).toEqual(['X']);
    // Second time: already notified.
    expect(hook('s1')).toBeNull();
  });

  it('the first track of a class (no finished task of it): notified against its own estimate, and the log says so', () => {
    // Make the three finished tasks class U: class K (the mission's) has no history at all.
    const file = join(folder, 'queue.json');
    const q = JSON.parse(readFileSync(file, 'utf8'));
    for (const o of q.tasks) if (o.status === 'done') o.class = 'U';
    writeFileSync(file, JSON.stringify(q));
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    const out = hook('s3');
    expect(out).not.toHaveProperty('decision');
    // K default for 30 content minutes: 0.6 + 30 x 0.022 = 1.3 (queueLogic CALIBRATED.cost), limit 3x.
    expect(out.systemMessage).toMatch(/Cost guard: X \(K\) \$[\d.]+ > 3x its estimate \$1\.3 \(limit \$3\.9; baseline: the task's estimate, the class default, since the class has n=0/);
    expect(out.hookSpecificOutput.additionalContext).toMatch(/COST_GUARD X: usage is \$[\d.]+, over 3x its own estimate \(\$1\.3, the class default; class K has fewer than 3 finished tasks in 7 days\)/);
    const log = readFileSync(join(folder, 'cost-guard-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ id: 'X', class: 'K', baseline: 'estimate', average: null, estimate: 1.3, basis: 'model', limit: 3.9, factor: 3 });
  });

  it('does nothing without an active orchestrator', () => {
    expect(hook('s2')).toBeNull();
  });

  // COST-OPT: the setting. off = no check, no notice, no log row (and no state written).
  it('costGuard.mode off: no notice, no state file and no log row', () => {
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ costGuard: { mode: 'off' } }));
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    expect(hook('s4')).toBeNull();
    expect(existsSync(join(folder, 'costGuard.json'))).toBe(false);
    expect(existsSync(join(folder, 'cost-guard-log.jsonl'))).toBe(false);
  });

  it('costGuard.mode notify with a factor: today\'s notice, at the configured factor, and the log row carries it', () => {
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ costGuard: { mode: 'notify', factor: 4 } }));
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    const out = hook('s5');
    expect(out.systemMessage).toMatch(/Cost guard: X \(K\) \$[\d.]+ > 4x average \$10 \(limit \$40;/);
    expect(out.hookSpecificOutput.additionalContext).toMatch(/COST_GUARD X: usage is \$[\d.]+, over 4x the average/);
    const log = readFileSync(join(folder, 'cost-guard-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ id: 'X', limit: 40, factor: 4 });
  });

  it('a running track whose delivery the queue has seen gets no notice', () => {
    const file = join(folder, 'queue.json');
    const q = JSON.parse(readFileSync(file, 'utf8'));
    const x = q.tasks.find((o: { id: string }) => o.id === 'X');
    // A pulse read its track-result.md after the start (report_seen newer than started): delivered, not yet received.
    x.report_seen = Date.now() - 60_000;
    writeFileSync(file, JSON.stringify(q));
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    expect(hook('s6')).toBeNull();
  });
});
