// =============================================================
// pulseCheckNoise.test.ts: pulse-check says a finished run once (FR-57) and never calls an agent that waits in the gate
// queue GONE or SILENT (FR-58). cli/pulseCheck.mjs.
//
// Why: FR-57, a round had about 30-45 ACTION lines, most of them RUN lines for runs that ended days ago, so the real ones
// drowned. FR-58, pulse-check said GONE for an agent that was alive and waiting for a gate slot for its own tests; the
// hint would have started a second agent on the same branch.
//
// Locks: (1) a finished or lost wait-mode run gets its RUN line on one tick and never again, while a run that finishes
// later still gets its own line once; (2) a track whose session ended but which waits in the gate queue (a live ticket or
// a held slot) gets a WAITING line, never GONE and never SILENT.
// Runs queue.mjs against a temporary queue, repo and gate queue folder (helpers/queueAttemptProject.ts). Never the main repo.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, registerTempCleanup, task, trackTemp } from '../../__tests__/helpers/queueAttemptProject';
import os from 'node:os';

registerTempCleanup();

const OLD = Date.now() - 3 * 3_600_000;
const OLD_ISO = new Date(OLD).toISOString();

/** A wait-mode run's files in <folder>/runs: finished (exit 0) or lost (a dead pid, no result). */
function runFiles(folder: string, id: string, kind: 'done' | 'lost') {
  const runs = path.join(folder, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const command = id.split('-')[0];
  fs.writeFileSync(
    path.join(runs, `${id}.json`),
    JSON.stringify({ id, command, args: ['--quick'], what: `ravenseat ${command} --quick`, startedAt: OLD_ISO }),
  );
  fs.writeFileSync(path.join(runs, `${id}.out`), 'GREEN\n');
  if (kind === 'done') fs.writeFileSync(path.join(runs, `${id}.done.json`), JSON.stringify({ exit: 0 }));
  else fs.writeFileSync(path.join(runs, `${id}.pid`), '999999');
}

const runLines = (out: string) => out.split('\n').filter((l) => l.startsWith('RUN '));

describe('FR-57: a finished run is said once', () => {
  it('red first: the RUN line of a finished or lost run is not repeated on the next tick', () => {
    const p = project([]);
    runFiles(p.folder, 'gates-aaa111', 'done');
    runFiles(p.folder, 'receive-bbb222', 'lost');
    const first = p.run(['pulse-check']);
    expect(runLines(first.out)).toHaveLength(2);
    expect(first.out).toMatch(/^RUN gates-aaa111 finished \(exit 0\): .*Next: ravenseat gates --wait gates-aaa111$/m);
    expect(first.out).toMatch(/^RUN receive-bbb222 ended without a result: /m);
    // The next tick: nothing new, so the old runs are not said again.
    const second = p.run(['pulse-check']);
    expect(runLines(second.out)).toEqual([]);
    expect(second.out).toBe('SILENT\n');
    // A run that finishes later is still said, once.
    runFiles(p.folder, 'merge-ccc333', 'done');
    expect(runLines(p.run(['pulse-check']).out)).toEqual([expect.stringMatching(/^RUN merge-ccc333 finished/)]);
    expect(runLines(p.run(['pulse-check']).out)).toEqual([]);
  });

  it('the memory forgets runs whose files are gone (housekeeping removed them)', () => {
    const p = project([]);
    runFiles(p.folder, 'gates-ddd444', 'done');
    p.run(['pulse-check']);
    for (const n of fs.readdirSync(path.join(p.folder, 'runs'))) if (n.startsWith('gates-ddd444')) fs.rmSync(path.join(p.folder, 'runs', n));
    p.run(['pulse-check']);
    const said = JSON.parse(fs.readFileSync(path.join(p.folder, 'pulse-check-said.json'), 'utf8'));
    expect(Object.keys(said.runs ?? {})).toEqual([]);
  });
});

describe('FR-58: an agent waiting in the gate queue is not GONE', () => {
  /** A running attempt whose agent wrote its last row three hours ago and whose session ended (as IN-16's GONE test). */
  function died(p: ReturnType<typeof project>) {
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(OLD - 60_000).toISOString();
      o.started = new Date(OLD - 60_000).toISOString();
    });
    const t = p.transcript('agent1', 'A');
    fs.utimesSync(t, OLD / 1000, OLD / 1000);
    const rows = [
      { time: OLD_ISO, wave: 'queue', track: 'A', event: 'start', agent_id: 'agent1', agent_type: 'track' },
      { time: new Date(OLD + 60_000).toISOString(), event: 'session', session_id: 'session', trigger: 'end' },
    ];
    fs.appendFileSync(p.timeLog, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }

  /** A gate queue folder for this project only, with A's live ticket in line (or holding slot 1). */
  function gateQueue(p: ReturnType<typeof project>, how: 'waits' | 'holds') {
    const root = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-gate-')));
    // The test helper turns the gate queue off (helpers/runNode.ts cleanEnv); this test needs it on, in its own folder.
    p.env.QUEUE_GATE_QUEUE = 'on';
    p.env.QUEUE_GATE_QUEUE_DIR = root;
    const now = new Date().toISOString();
    const t = { pid: process.pid, arrived: now, started: now, project: 'p', kind: 'quick', track: 'A', command: 'npx vitest run x', class: 'track' };
    if (how === 'waits') {
      fs.mkdirSync(path.join(root, 'waiting'), { recursive: true });
      fs.writeFileSync(path.join(root, 'waiting', `${process.pid}-${Date.parse(now)}.json`), `${JSON.stringify(t)}\n`);
    } else {
      fs.mkdirSync(path.join(root, 'slot-0'), { recursive: true });
      fs.writeFileSync(path.join(root, 'slot-0', 'holder.json'), `${JSON.stringify(t)}\n`);
    }
    return root;
  }

  it('red first: a gone-looking track with a live ticket in line is WAITING, not GONE or SILENT', () => {
    const p = project([task('A')]);
    died(p);
    // Without a ticket it is GONE (the IN-16 line stays).
    p.env.QUEUE_GATE_QUEUE = 'on';
    p.env.QUEUE_GATE_QUEUE_DIR = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-gate-')));
    expect(p.run(['pulse-check']).out).toMatch(/^GONE A: /m);
    gateQueue(p, 'waits');
    const r = p.run(['pulse-check']);
    expect(r.out).not.toMatch(/^GONE A/m);
    expect(r.out).not.toMatch(/^SILENT A/m);
    expect(r.out).toMatch(/^WAITING A: waiting for a gate slot \(place 1\); not silent$/m);
  });

  it('a gone-looking track that holds a gate slot is WAITING, not GONE', () => {
    const p = project([task('A')]);
    died(p);
    const root = gateQueue(p, 'holds');
    const view = require('../../../../plugin/scripts/orchestrator/lib/gateQueueView.js').snapshot({ root, slots: 1 });
    // The fixture must be a holder the view reads; otherwise the check below proves nothing.
    expect(view.holders.map((h: { track: string }) => h.track)).toEqual(['A']);
    const r = p.run(['pulse-check']);
    expect(r.out).not.toMatch(/^GONE A/m);
    expect(r.out).not.toMatch(/^SILENT A/m);
    expect(r.out).toMatch(/^WAITING A: running its gate in slot 1; not silent$/m);
  });
});
