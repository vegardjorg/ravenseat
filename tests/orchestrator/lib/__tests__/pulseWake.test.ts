// =============================================================
// pulseWake.test.ts: the pure check of the event pulse (lib/pulseWake.js) and the run reading it shares with
// pulse-check (lib/pulseRuns.js); WAIT-PULSE, fix round 1 (review gap L1, M1).
//
// Locks: (1) REVIEWERS wakes for a package past the grace with no reviewer started, never for a young one or one a
// reviewer took; (2) STUCK wakes for a quiet running run, never for one that writes output, and never with
// stuck.stuckRun off; (3) a finished RUN gives pulse-check's own line; (4) NO AGENT and SILENT keep the track check's
// keys; (5) a seen key never wakes again; (6) finishedRuns and runItems read runs as pulse-check did: unread finished
// or lost runs once, said ones never, and runItems leaves the memory alone when there is no runs folder.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Item = { key: string; line: string };
type Wake = { keys: string[]; fresh: Item[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PW = require('../../../../plugin/scripts/orchestrator/lib/pulseWake.js') as {
  REVIEWERS_GRACE_MIN: number;
  pulseWake: (facts: object, opts?: object) => Wake;
  inflightReceives: (deliveries: { id: string }[], runs: object[]) => { keep: { id: string }[]; receiving: { id: string; run: string; line: string }[] };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/pulseRuns.js') as {
  SAID_FILE: string;
  readSaid: (folder: string) => Record<string, string>;
  finishedRuns: (folder: string, opts?: object) => { items: { id: string; line: string }[]; present: Set<string> | null };
  runItems: (folder: string, opts?: object) => string[];
  runFacts: (folder: string, now: number) => { id: string; running: boolean; quietMs: number }[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as { setupFrom: (cfg: object) => object };

const NOW = Date.parse('2026-12-11T12:00:00Z');
const MIN = 60_000;
const lines = (w: Wake) => w.fresh.map((x) => x.line);

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

describe('pulseWake: the items that wake the orchestrator', () => {
  it('REVIEWERS: a package past the grace with no reviewer started; not a young one, not one a reviewer took', () => {
    const at = (min: number) => new Date(NOW - min * MIN).toISOString();
    const w = PW.pulseWake({
      now: NOW,
      reviews: [
        { id: 'OLD', at: at(PW.REVIEWERS_GRACE_MIN + 5), started: null },
        { id: 'YOUNG', at: at(PW.REVIEWERS_GRACE_MIN - 5), started: null },
        { id: 'TAKEN', at: at(60), started: at(55) },
      ],
    });
    expect(w.keys).toEqual([`reviewers OLD ${at(PW.REVIEWERS_GRACE_MIN + 5)}`]);
    expect(lines(w)[0]).toMatch(/^REVIEWERS OLD: review package made .+ ago, no reviewer started\. Next: start the reviewer agents ravenseat receive OLD named$/);
  });

  it('STUCK: a running run quiet past stuck.runQuietMin; not one that writes output, and none with stuck.stuckRun off', () => {
    const run = (id: string, quietMin: number) => ({ id, running: true, quietMs: quietMin * MIN, ageMs: 40 * MIN, command: 'gates', what: 'ravenseat gates --quick', track: null });
    const facts = { now: NOW, runs: [run('gates-quiet1', 30), run('gates-busy22', 1)] };
    const on = PW.pulseWake(facts, { setup: SW.setupFrom({}) });
    expect(on.keys).toEqual(['stuckRun:gates-quiet1']);
    expect(lines(on)[0]).toMatch(/^STUCK gates-quiet1: .*run gates-quiet1.*no output for .+\. Next: ravenseat gates --wait gates-quiet1/);
    const off = PW.pulseWake(facts, { setup: SW.setupFrom({ stuck: { stuckRun: false } }) });
    expect(off.keys).toEqual([]);
  });

  it('a finished RUN gives the line pulse-check says; NO AGENT and SILENT keep the track check keys', () => {
    const w = PW.pulseWake({
      now: NOW,
      finished: [{ id: 'receive-abc123', line: 'RUN receive-abc123 finished (exit 0): ravenseat receive A. Next: ravenseat receive --wait receive-abc123' }],
      noAgent: [{ id: 'B' }, { id: 'C', prepared: true, round: 2 }],
      silent: [{ id: 'D', silent_ms: 50 * MIN }],
    });
    expect(w.keys).toEqual(['run receive-abc123', 'no-agent B', 'no-agent C r2', 'silent D']);
    expect(lines(w)).toEqual([
      'RUN receive-abc123 finished (exit 0): ravenseat receive A. Next: ravenseat receive --wait receive-abc123',
      'NO AGENT B: marked running, no agent started. Next: ravenseat pulse-check',
      'NO AGENT C: round 2 prepared, no agent started. Next: ravenseat pulse-check',
      expect.stringMatching(/^SILENT D: no sign of life for .+\. Next: ravenseat explain D$/),
    ]);
  });

  it('a key seen already never wakes again; nothing at all is no item (SILENT)', () => {
    const facts = { now: NOW, noAgent: [{ id: 'B' }], questions: ['Q7'] };
    const w = PW.pulseWake(facts, { seen: ['no-agent B'] });
    expect(w.keys).toEqual(['question Q7', 'no-agent B']);
    expect(w.fresh.map((x) => x.key)).toEqual(['question Q7']);
    expect(PW.pulseWake({ now: NOW })).toEqual({ keys: [], fresh: [] });
  });

  it('PULSE-INFLIGHT-1: no RECEIVE item while a live receive run names the delivery; without a run, or another command, it stays', () => {
    const delivery = { id: 'A-1', status: 'DONE', mtimeMs: NOW - 5 * MIN, file: 'track-result.md' };
    const recv = { id: 'receive-x1', running: true, quietMs: MIN, ageMs: 7 * MIN, command: 'receive', track: 'A-1', args: ['A-1'] };
    const busy = PW.pulseWake({ now: NOW, deliveries: [delivery], runs: [recv] });
    expect(busy.keys).toEqual([]);
    const plain = PW.pulseWake({ now: NOW, deliveries: [delivery] });
    expect(lines(plain)[0]).toMatch(/^RECEIVE A-1: track-result.md DONE/);
    const other = PW.pulseWake({ now: NOW, deliveries: [delivery], runs: [{ ...recv, command: 'gates' }] });
    expect(lines(other)[0]).toMatch(/^RECEIVE A-1:/);
    expect(PW.inflightReceives([delivery], [recv])).toEqual({ keep: [], receiving: [{ id: 'A-1', run: 'receive-x1', line: 'RECEIVING A-1 (run receive-x1, 7 min)' }] });
    expect(PW.inflightReceives([delivery], [{ ...recv, running: false }]).keep).toEqual([delivery]);
  });
});

describe('pulseRuns: the run reading shared with pulse-check', () => {
  const folder = () => {
    const f = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-runs-'));
    temporary.push(f);
    return f;
  };
  const meta = (runs: string, id: string, command: string, startedAt: string) =>
    fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify({ id, command, args: ['--quick'], what: `ravenseat ${command} --quick`, startedAt }));

  it('finishedRuns: unread finished or lost runs once; said, collected and running ones never; runItems marks them said', () => {
    const f = folder();
    const runs = path.join(f, 'runs');
    fs.mkdirSync(runs);
    const old = new Date(Date.now() - 3 * 3600_000).toISOString();
    meta(runs, 'gates-aaa111', 'gates', old);
    fs.writeFileSync(path.join(runs, 'gates-aaa111.out'), 'GREEN\n');
    fs.writeFileSync(path.join(runs, 'gates-aaa111.done.json'), JSON.stringify({ exit: 0 }));
    meta(runs, 'gates-bbb222', 'gates', old);
    fs.writeFileSync(path.join(runs, 'gates-bbb222.out'), 'GREEN\n');
    fs.writeFileSync(path.join(runs, 'gates-bbb222.done.json'), JSON.stringify({ exit: 0 }));
    fs.writeFileSync(path.join(runs, 'gates-bbb222.shown.json'), JSON.stringify({ out: 6, err: 0 }));
    // Still running: this process's own pid and start time (lib/pidIdentity.js holderAlive).
    meta(runs, 'merge-ccc333', 'merge', new Date(Date.now() - process.uptime() * 1000).toISOString());
    fs.writeFileSync(path.join(runs, 'merge-ccc333.pid'), String(process.pid));
    const read = PR.finishedRuns(f, { said: {} });
    expect(read.items.map((x) => x.line)).toEqual(['RUN gates-aaa111 finished (exit 0): ravenseat gates --quick. Next: ravenseat gates --wait gates-aaa111']);
    expect([...(read.present ?? [])].sort()).toEqual(['gates-aaa111', 'gates-bbb222', 'merge-ccc333']);
    expect(PR.finishedRuns(f, { said: { 'gates-aaa111': 'x' } }).items).toEqual([]);
    // The waiter reads only: nothing written. pulse-check's runItems says it once and remembers it.
    expect(fs.existsSync(path.join(f, PR.SAID_FILE))).toBe(false);
    expect(PR.runItems(f)).toHaveLength(1);
    expect(Object.keys(PR.readSaid(f))).toEqual(['gates-aaa111']);
    expect(PR.runItems(f)).toEqual([]);
    expect(PR.runFacts(f, Date.now()).map((x) => x.id)).toEqual(['merge-ccc333']);
  });

  it('PULSE-INFLIGHT-1: a delivery whose receive run is live in the registry gets RECEIVING, a dead run keeps RECEIVE', () => {
    const f = folder();
    const runs = path.join(f, 'runs');
    fs.mkdirSync(runs);
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    const receiveMeta = (id: string, track: string) =>
      fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify({ id, command: 'receive', args: [track, '--scratchpad', 'x'], what: `ravenseat receive ${track}`, startedAt: started }));
    receiveMeta('receive-live01', 'LIVE-1');
    fs.writeFileSync(path.join(runs, 'receive-live01.pid'), String(process.pid));
    // A run whose process is gone: no pid that lives, no done file (runState counts it as not running).
    receiveMeta('receive-dead02', 'DEAD-1');
    fs.writeFileSync(path.join(runs, 'receive-dead02.pid'), '2147480');
    const facts = PR.runFacts(f, Date.now());
    const deliveries = [{ id: 'LIVE-1' }, { id: 'DEAD-1' }, { id: 'NONE-1' }];
    const r = PW.inflightReceives(deliveries, facts);
    expect(r.keep.map((d) => d.id)).toEqual(['DEAD-1', 'NONE-1']);
    expect(r.receiving.map((x) => x.line)).toEqual([expect.stringMatching(/^RECEIVING LIVE-1 \(run receive-live01, \d+ min\)$/)]);
  });

  it('runItems leaves the said memory alone when there is no runs folder (as pulse-check did)', () => {
    const f = folder();
    fs.writeFileSync(path.join(f, PR.SAID_FILE), JSON.stringify({ runs: { 'gates-old999': 'then' } }));
    expect(PR.runItems(f)).toEqual([]);
    expect(PR.readSaid(f)).toEqual({ 'gates-old999': 'then' });
    expect(PR.finishedRuns(f).present).toBeNull();
    expect(PR.runFacts(f, Date.now())).toEqual([]);
  });
});
