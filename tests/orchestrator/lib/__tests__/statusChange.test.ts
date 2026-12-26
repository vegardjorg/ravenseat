// =============================================================
// statusChange.test.ts: the queue commands print a status line only when it changed (STATUS-CHANGE-1).
//
// Through the real queue.mjs against a temporary queue: the count line (follow-ups, findings, captured plans) comes when
// a number changed and once after a compaction, an ended focus is said once, show --full keeps the full lines, and the
// lines that start agents come every time. A missing or unreadable last state prints the line. The pure rules are in
// queueFollow.test.ts (countLine) and queueDiagnose.test.ts (the depends-on-parked lines).
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as { forgetQuiet: (folder: string) => boolean };
const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

let folder = '';
const run = (args: string[], extra: Record<string, string> = {}) => {
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
    QUEUE_ROOT: folder,
    QUEUE_GIT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_LOAD: 'free=90',
    QUEUE_HOOK: undefined,
    ...extra,
  });
  const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], { encoding: 'utf8', env, cwd: folder });
  return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
};
const pulse = () => run(['orchestrator', 'pulse', '--session', 'test']).out;
const git = (...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, encoding: 'utf8', env: cleanEnvNoGit() });
  expect(r.status, r.stderr).toBe(0);
};
const COUNTS = /^COUNTS: .*$/m;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-status-'));
  fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}');
  seedQueue(folder, {
    projects: { app: { title: 'App' }, old: { title: 'Old' } },
    limits: { maxConcurrent: 5 },
    // Nothing is left in the project "old": the focus is done, and the queue continues.
    extra: { focus: { name: 'Goods', from: '2026-10-01T00:00:00.000Z', to: null, order: ['project:old'], rest: 'fill', continue_when_empty: true } },
  });
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the count line', () => {
  it('an unchanged count is printed once, a changed count prints it again, and so does a compaction', () => {
    expect(run(['finding', 'No linter', '--project', 'app']).code).toBe(0);
    expect(pulse()).toMatch(/^COUNTS: 1 new finding \(ravenseat finding list\)$/m);
    expect(pulse()).not.toMatch(COUNTS);
    expect(run(['show']).out).not.toMatch(COUNTS);

    expect(run(['plan', 'capture', 'Dark mode']).code).toBe(0);
    const both = /^COUNTS: 1 new finding .* · 1 captured plan not sorted \(ravenseat plan inbox\)$/m;
    expect(run(['show']).out).toMatch(both);
    expect(pulse()).not.toMatch(COUNTS);

    // After a compaction: the hook's own show leaves the line to the pulse that follows, which prints it once.
    expect(OW.forgetQuiet(folder)).toBe(true);
    expect(run(['show'], { QUEUE_HOOK: '1' }).out).not.toMatch(COUNTS);
    expect(pulse()).toMatch(both);
    expect(pulse()).not.toMatch(COUNTS);

    // show --full has the full lines every time.
    for (let i = 0; i < 2; i++) {
      const full = run(['show', '--full']).out;
      expect(full).toMatch(/^FINDINGS: 1 new from the tracks, not triaged \(PL-FINDING-1\)/m);
      expect(full).toMatch(/^INBOX: 1 captured plan not sorted yet \(PL-DARK-MODE-1\)/m);
      expect(full).toMatch(/^NOTICE: Focus "Goods" is done/m);
    }
  }, 120_000);

  it('a last state that cannot be read prints the line, and unreadable plans give no line and no error', () => {
    expect(run(['finding', 'No linter', '--project', 'app']).code).toBe(0);
    fs.rmSync(path.join(folder, 'waiting-line.json'), { recursive: true, force: true });
    fs.mkdirSync(path.join(folder, 'waiting-line.json')); // neither readable nor writable as a file
    expect(run(['show']).out).toMatch(COUNTS);
    expect(run(['show']).out).toMatch(COUNTS);

    fs.writeFileSync(path.join(folder, 'plans.json'), '{ not json');
    const r = run(['show']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^ACTIVE \(0\):/m);
    expect(r.out).not.toMatch(COUNTS);
  }, 120_000);
});

describe('the ended focus and the agent lines', () => {
  it('"Focus is done" is said once by show and once by fill; START and the agent lines come every time', () => {
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'start');
    const done = /Focus "Goods" is done/;
    pulse(); // names the orchestrator session the lines are remembered for
    expect(run(['show']).out).toMatch(done);
    expect(run(['show']).out).not.toMatch(done);
    expect(run(['fill', '--scratchpad', folder]).out).toMatch(done);

    // Two rounds with every status line quiet: each still tells the session to start its agent.
    const file = path.join(folder, 'queue.json');
    for (const id of ['T-1', 'T-2']) {
      const q = JSON.parse(fs.readFileSync(file, 'utf8'));
      q.tasks.push({ id, title: id, domain: id, class: 'K', project: 'app', status: 'waiting', mission: 'm', content_min: 30, owned_files: [`${id}.js`], depends_on: [], waiting_on: [] });
      fs.writeFileSync(file, JSON.stringify(q));
      const f = run(['fill', '--scratchpad', folder]);
      expect(f.out + f.error).toMatch(/^FILLED 1 /m);
      expect(f.out).not.toMatch(done);
      expect(f.out).toMatch(new RegExp(`^Start these in the SAME turn:\\n {2}subagent_type=\\S+ · message: You are track ${id} .* is binding: read it first`, 'm'));
    }

    // A track nobody started is said in full by every show.
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const t of q.tasks) t.started = new Date(Date.now() - 3 * 3_600_000).toISOString();
    fs.writeFileSync(file, JSON.stringify(q));
    fs.rmSync(path.join(folder, 'times.jsonl'), { force: true });
    for (let i = 0; i < 2; i++) expect(run(['show']).out).toMatch(/^STARTED WITHOUT AGENT \(2\): .*\n {2}T-1 .*\n {2}T-2 /m);

    // A focus that ended with the queue paused starts nothing, so that is said every time.
    q.focus.continue_when_empty = false;
    fs.writeFileSync(file, JSON.stringify(q));
    for (let i = 0; i < 2; i++) expect(run(['show']).out).toMatch(/Focus "Goods" is done.*paused/);
  }, 180_000);
});
