// =============================================================
// queueDrainFlow.test.ts: the queue-wide drain (IN-18), `ravenseat pause --drain [--reason "..."]` and `ravenseat resume`.
//
// Why: the owner said "stop the queue after this, let the running ones finish". Ravenseat had only a per-project pause,
// so the stop lived in the handover note and the orchestrator's memory, and it was lost on compaction. The drain is
// stored in the queue file (queue.drain, next to the project register), so every command and the after-compact text
// read it from there.
//
// Locks: (1) the guard (startGuard) stops new starts while drained, with exit 15 and one line naming `ravenseat resume`;
// --force (the owner's word) passes it, like the project pause; (2) next, fill and start start nothing while drained,
// start --force still starts; (3) resume (a fix round or continuation of a running track) is not touched; (4) bare
// `ravenseat resume` lifts the drain and the queue starts again; (5) pulse-check says "drained: nothing running" once,
// when the last running track is gone.
// Runs ravenseat.mjs (which runs queue commands in-process) against a temporary queue and repo. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();
const EXIT_DRAIN = 15;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Task = Record<string, unknown> & { id: string; status: string };

/** A task with the fields the queue needs; `extra` overrides. */
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 60,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: new Date().toISOString(),
  ...extra,
});

/** A temporary project: a queue folder, a repo on main with one commit, and the run helper. */
function project(tasks: Task[] = [], queueExtra: object = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-drain-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  const queueFile = path.join(folder, 'queue.json');
  fs.writeFileSync(
    queueFile,
    JSON.stringify({ created: OLD_ISO, limits: {}, next_migr: 3600, resolved: [], tasks, ...queueExtra }, null, 2),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const queue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  return { folder, repo, scratch, g, run, queue };
}

describe('the drain guard (pure)', () => {
  const drained = { tasks: [], drain: { since: '2026-12-02T10:00:00.000Z', reason: 'owner break' } };

  it('stops new starts with exit 15 and one line naming ravenseat resume; --force passes it', () => {
    const g = L.startGuard(drained, 0, {});
    expect(g?.stop).toBe('drain');
    expect(g?.code).toBe(EXIT_DRAIN);
    expect(g?.message).not.toContain('\n');
    expect(g?.message).toContain('ravenseat resume');
    expect(L.startGuard(drained, 0, { force: true })).toBeNull();
    expect(L.drainGuard({ tasks: [] })).toBeNull();
  });
});

// CLIENT-LAUNCH-WIRE-TEST-1: here because this file has the start harness (a new end-to-end file is over the baseline).
// clientWaitLines (next) and refuseOtherClient (fill --ids, start) of cli/run.mjs let the launchable Codex task through
// and hold the writing one; pick keeps the plain clientWait. The launch itself: queueClient.test.ts; the select.js and
// cloud.js sites: lib/__tests__/clientLaunch.test.ts. The launcher is a `node -e`, never a real codex.
describe('the run.mjs fill sites with clients.codex.autoLaunch on', () => {
  it('a plain start of a launchable task with no scratchpad writes its mission in the data folder and launches it; an empty name starts nothing', () => {
    const p = codexProject();
    const none = p.run('start', 'CXU', '--scratchpad', '');
    expect(none.code, none.all).not.toBe(0);
    expect(none.all).toContain('ravenseat fill --ids CXU --scratchpad <dir>');
    expect(p.statusOf('CXU')).toBe('waiting');
    // SCRATCH-OUT-TEMP: before, no scratchpad was refused as the empty one is.
    const r = p.run('start', 'CXU');
    expect(r.code, r.all).toBe(0);
    expect(r.all).toContain('LAUNCHED CXU');
    const kept = path.join(p.folder, 'mission', 'tracks');
    expect(fs.existsSync(path.join(kept, 'prompt-CXU.md'))).toBe(true);
    // The launched track works in its own folder in temp, and its mission names the same root.
    const launch = JSON.parse(fs.readFileSync(path.join(kept, 'launch-CXU.json'), 'utf8'));
    expect(path.basename(path.dirname(launch.scratchpad))).toBe('queue-track');
    expect(launch.work_folder).toBe(path.join(launch.scratchpad, 'CXU'));
    expect(path.dirname(launch.report_file)).toBe(launch.work_folder);
    expect(fs.readFileSync(launch.prompt_file, 'utf8')).toContain(launch.scratchpad);
    expect(p.statusOf('CXU')).toBe('running');
  }, 120_000);
  const codexProject = () => {
    const p = project([task('CXU', { client: 'codex', class: 'U', content_min: 100, done_when: 'node -v' }), task('CXK', { client: 'codex', content_min: 100, done_when: 'node -v' })]);
    const launch = [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"];
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', tracks: { launchPrepareWorktree: false }, clients: { codex: { autoLaunch: true, launch } } }));
    const statusOf = (id: string) => p.queue().tasks.find((t: Task) => t.id === id).status;
    return { ...p, statusOf };
  };

  it('next offers the launchable task and lists only the other as waiting; --ids and start refuse that one; pick still prints the hand run', () => {
    const p = codexProject();
    const next = p.run('next');
    expect(next.code, next.all).toBe(0);
    expect(next.all).toMatch(/^CXU /m);
    expect(next.all).not.toContain('WAITING FOR CLIENT CXU');
    expect(next.all).toContain('WAITING FOR CLIENT CXK: waiting for codex');

    for (const args of [['fill', '--ids', 'CXK', '--scratchpad', p.scratch], ['start', 'CXK', '--scratchpad', p.scratch]]) {
      const refused = p.run(...args);
      expect(refused.code, args.join(' ')).not.toBe(0);
      expect(refused.all).toContain('CXK cannot be started as an agent: waiting for codex');
    }
    expect(p.statusOf('CXK')).toBe('waiting');

    const pick = p.run('pick', 'CXU', '--by', 'owner', '--scratchpad', p.scratch);
    expect(pick.code, pick.all).toBe(0);
    expect(pick.all).toContain('codex exec --sandbox read-only');
    // CLW-2B: a class U hand run ends with its report (this attempt's), receive and set done.
    expect(pick.all).toMatch(/^Done \(class U: .*CXU.a1.track-result\.md is saved with RESULT status=DONE attempt=a1 as its first line, .* receive CXU, then .* set CXU done;/m);
    expect(pick.all).not.toContain('LAUNCHED');
    expect(p.statusOf('CXU')).toBe('picked');
  }, 120_000);
});

describe('the drain is visible in one line (show, pulse-check, after-compact)', () => {
  const LINE = /^Queue drained since \d{4}-\d\d-\d\d \d\d:\d\d UTC \(owner break\); `ravenseat resume` to start new tracks\.$/m;

  it('show and pulse-check carry the line while drained, and not after resume', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: OLD_ISO, migr_block: null })]);
    p.run('pause', '--drain', '--reason', 'owner break');
    expect(p.run('show').out).toMatch(LINE);
    const pc = p.run('pulse-check');
    expect(pc.out).toMatch(LINE);
    p.run('resume');
    expect(p.run('show').out).not.toContain('Queue drained');
    expect(p.run('pulse-check').out).not.toContain('Queue drained');
  });

  it('afterCompactText puts the line in the header, so a trimmed show cannot lose it', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const KV = require('../../../plugin/scripts/orchestrator/lib/contextGuard.js');
    const line = L.drainLine({ drain: { since: '2026-12-02T10:00:00.000Z', reason: 'owner break' } });
    const base = { show: 'x'.repeat(20_000), question: [], unpushed: 0, compactions: 1 };
    const t = KV.afterCompactText({ ...base, drain: line });
    expect(t).toMatch(LINE);
    expect(t.indexOf(line)).toBeLessThan(t.indexOf('The queue (ravenseat show):'));
    expect(t.length).toBeLessThanOrEqual(12_000);
    expect(KV.afterCompactText(base)).not.toContain('Queue drained');
  });
});

describe('the board shows the drain as it shows a pause (read only)', () => {
  it('"Next up" stops with the drain line and starts nothing', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const B = require('../../../plugin/scripts/orchestrator/lib/queueBoard.js');
    const q = { limits: { maxConcurrent: 2 }, tasks: [task('T1')], drain: { since: '2026-12-02T10:00:00.000Z', reason: 'owner break' } };
    const n = B.nextUp(q, {});
    expect(n.stop).toBe('drain');
    expect(n.text).toContain('Queue drained since 2026-12-02 10:00 UTC (owner break)');
    expect(n.startable).toEqual([]);
    expect(n.whenAvailable).toEqual([]);
    const { drain: _d, ...open } = q;
    expect(B.nextUp(open, {}).stop).toBeNull();
  });
});

describe('plain phrases: "stop new tasks" means pause --drain', () => {
  // The line did not fit CLAUDE.queue.md: it is under 80 lines, but its 6,000-char budget (ownInstructionBudget.test.ts)
  // had about 50 chars left, and the budget is not raised. So the phrases live in plugin/docs/queue/limits-and-safety.md (QUEUE-MD-SPLIT).
  it('docs/queue.md maps the owner phrases to pause --drain and names resume', () => {
    const doc = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'plugin', 'docs', 'queue', 'limits-and-safety.md'), 'utf8');
    const bullet = doc.split('\n').findIndex((l) => l.startsWith('- The drain:') && l.includes('pause --drain'));
    expect(bullet).toBeGreaterThan(-1);
    const near = doc.split('\n').slice(bullet, bullet + 8).join('\n');
    expect(near).toMatch(/stop new tasks/);
    expect(near).toMatch(/let them finish/);
    expect(near).toContain('ravenseat resume');
  });

  // IN-20 FL-6: the other plain phrases of a calm flow, as guidance in docs/queue.md and one pointer line in CLAUDE.queue.md.
  it('docs/queue.md maps leaving, back, cut to n tracks and back to normal; CLAUDE.queue.md points there in one line', () => {
    const doc = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'plugin', 'docs', 'queue', 'limits-and-safety.md'), 'utf8');
    const lines = doc.split('\n');
    const at = lines.findIndex((l) => l.startsWith('- Plain phrases:'));
    expect(at).toBeGreaterThan(-1);
    const near = lines.slice(at, at + 10).join('\n');
    expect(near).toMatch(/I'm leaving/);
    // HANDOVER-LOG-RETIRE-1: leaving saves owner instructions in handover.json, not in the retired note's "Now" part.
    expect(near).toMatch(/handover rule/);
    expect(near).not.toMatch(/"Now"|handover write/);
    expect(near).toMatch(/all saved/);
    expect(near).toMatch(/"back"/);
    expect(near).toMatch(/ravenseat since/);
    expect(near).toMatch(/8 lines/);
    expect(near).toMatch(/cut to <n> tracks/);
    expect(near).toContain('ravenseat limit maxConcurrent');
    expect(near).toMatch(/back to normal/);
    expect(near).toContain('pause --drain');
    const md = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'plugin', 'CLAUDE.queue.md'), 'utf8');
    const pointer = md.split(/\r?\n/).filter((l) => l.includes('"Plain phrases"'));
    expect(pointer.length).toBe(1);
    expect(pointer[0]).toMatch(/I'm leaving/);
  });
});

describe('help and the command table name the drain', () => {
  it('ravenseat help pause prints the usage; docs/queue.md has a row for pause --drain and for bare resume', () => {
    const p = project();
    const h = p.run('help', 'pause');
    expect(h.out).toContain('pause --drain');
    const doc = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'plugin', 'docs', 'queue', 'commands.md'), 'utf8');
    expect(doc).toMatch(/^\| `pause --drain \[--reason "…"\]` \/ `resume` \|/m);
  });
});

describe('ravenseat pause --drain and resume', () => {
  it('pause --drain stores the drain in the queue file; next, fill and start start nothing; start --force does', () => {
    const p = project([task('T1'), task('T2')]);
    const r = p.run('pause', '--drain', '--reason', 'owner break');
    expect(r.code).toBe(0);
    expect(p.queue().drain?.reason).toBe('owner break');
    expect(typeof p.queue().drain?.since).toBe('string');

    const n = p.run('next');
    expect(n.code).toBe(EXIT_DRAIN);
    expect(n.all).toContain('ravenseat resume');

    const f = p.run('fill', '--scratchpad', p.scratch);
    expect(f.code).toBe(EXIT_DRAIN);
    expect(f.all).toContain('ravenseat resume');
    expect(p.queue().tasks.every((o: Task) => o.status === 'waiting')).toBe(true);

    const fi = p.run('fill', '--ids', 'T1', '--scratchpad', p.scratch);
    expect(fi.code).toBe(EXIT_DRAIN);
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('waiting');

    const s = p.run('start', 'T1');
    expect(s.code).toBe(EXIT_DRAIN);
    expect(s.all).toContain('ravenseat resume');
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('waiting');

    const sf = p.run('start', 'T1', '--force');
    expect(sf.code).toBe(0);
    expect(p.queue().tasks.find((o: Task) => o.id === 'T1').status).toBe('running');
    // Still drained after the owner's forced start.
    expect(p.queue().drain).toBeTruthy();
  });

  it('pause without --drain is a usage error and changes nothing', () => {
    const p = project([task('T1')]);
    const r = p.run('pause');
    expect(r.code).not.toBe(0);
    expect(r.all).toContain('pause --drain');
    expect(p.queue().drain).toBeUndefined();
  });

  it('bare resume lifts the drain; the queue starts again', () => {
    const p = project([task('T1')]);
    p.run('pause', '--drain');
    expect(p.run('next').code).toBe(EXIT_DRAIN);
    const r = p.run('resume');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/resumed|lifted/i);
    expect(p.queue().drain).toBeUndefined();
    const n = p.run('next');
    expect(n.code).toBe(0);
    expect(n.out).toContain('T1');
    // resume with nothing drained says so and changes nothing.
    expect(p.run('resume').out).toMatch(/not drained/i);
  });

  it('resume <id> (a fix round or continuation) is not stopped by the drain', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: OLD_ISO, migr_block: null })]);
    p.g(['branch', 'queue/A']);
    p.run('pause', '--drain');
    const r = p.run('resume', 'A', '--reason', 'context', '--scratchpad', p.scratch);
    expect(r.all).not.toContain('drained');
    expect(r.code).toBe(0);
  });

  it('pulse-check says "drained: nothing running" once, when nothing runs any more', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: OLD_ISO, migr_block: null }), task('T1')]);
    p.run('pause', '--drain');
    // A track still in review: not drained yet, and START is held by the guard.
    const busy = p.run('pulse-check');
    expect(busy.out).not.toMatch(/drained: nothing running/i);
    expect(busy.out).not.toContain('START');
    // The last one is merged (here: set done).
    const q = p.queue();
    q.tasks[0].status = 'done';
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q, null, 2));
    const first = p.run('pulse-check');
    expect(first.out).toMatch(/drained: nothing running/i);
    const second = p.run('pulse-check');
    expect(second.out).not.toMatch(/drained: nothing running/i);
  });
});
