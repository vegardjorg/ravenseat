// =============================================================
// parkEditCli.test.ts: `ravenseat edit` and the reserved auto park labels (PARK-MERGE-1B), against a temporary queue
// (never the real one). validate() refuses a `parked.by` reserved for the queue's own auto park unless the edit keeps
// the task's stored park; cli/taskEdit.mjs passes the task as it was ({ before }). Red first: without it, every edit of
// an auto-parked task was refused.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';

const QUEUE_MJS = path.join(__dirname, '../../../plugin/scripts/orchestrator/queue.mjs');
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  project: 'app',
  ...extra,
});
const parked = (by: string) => ({ by, at: ago(5), key: 'k', wait_on: ['x'] });
const byId = (q: { tasks: { id: string }[] }, id: string) => q.tasks.find((o) => o.id === id) as Record<string, unknown>;

describe('ravenseat edit and an auto park', () => {
  it('an edit of an auto-parked task passes and keeps the park; `edit --json` minting a reserved park is refused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-edit-'));
    try {
      const review = task('R', { status: 'review', branch: 'queue/R', delivered: ago(60), parked: parked('auto-unblock') });
      const q = { created: ago(100), limits: { maxConcurrent: 3 }, resolved: [], question: {}, projects: { app: { title: 'App', prefixes: [] } }, tasks: [review, task('N')] };
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(q, null, 2));
      const env = cleanEnv({ QUEUE_FOLDER: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
      const ok = runNode(QUEUE_MJS, ['edit', 'R', '--description', 'a short note'], { cwd: dir, env });
      expect(ok.out).not.toMatch(/reserved/);
      expect(ok.code).toBe(0);
      const mint = runNode(QUEUE_MJS, ['edit', 'N', '--json', JSON.stringify({ parked: parked('autonomy') })], { cwd: dir, env });
      expect(mint.code).not.toBe(0);
      expect(mint.out).toMatch(/reserved for the queue's own auto park/);
      const after = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
      expect(byId(after, 'R').parked).toMatchObject({ by: 'auto-unblock' });
      expect(byId(after, 'N').parked).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolve --by with a reserved name is refused before anything is resolved, so no answer is lost', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-resolve-'));
    try {
      const q = { created: ago(100), limits: { maxConcurrent: 3 }, resolved: [], question: { q1: { type: 'question', text: 'Go on?', added_at: ago(10) } }, projects: { app: { title: 'App', prefixes: [] } }, tasks: [task('N', { waiting_on: ['q1'] })] };
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(q, null, 2));
      const env = cleanEnv({ QUEUE_FOLDER: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
      const r = runNode(QUEUE_MJS, ['resolve', 'q1', '--answer', 'Stop', '--by', 'Auto Unblock'], { cwd: dir, env });
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/Nothing resolved: .*reserved for the queue's own auto park/);
      const after = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
      expect(after.resolved).toEqual([]);
      expect(after.resolutions?.q1).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
