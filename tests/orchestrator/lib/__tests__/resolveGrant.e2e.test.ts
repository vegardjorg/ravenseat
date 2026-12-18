/* e2e-ok: runs queue.mjs resolve in a temporary queue folder (the grant answer through the real CLI) */
// =============================================================
// resolveGrant.e2e.test.ts: the smoke of AUD-B3-5 (B11) through `queue.mjs resolve --choice --by owner`: cmdResolve
// (cli/owner.mjs) reads the FILE GRANT action result with grantResultOf and passes it into grantAnswer. A parked task
// waiting on a grant card whose every file is refused stays parked (GRANT NOT APPLIED); a partial grant lists only the
// granted file. The pure rules are unit tested in autoParkGrant.test.ts; this file pins the wiring between them.
// Temporary queue folder only (QUEUE_FOLDER, QUEUE_GIT, cwd outside any git tree), never the real queue.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const card = (files: string[]) => ({
  type: 'question',
  text: `Add ${files.join(', ')} to G?`,
  category: 'technical',
  context: 'G needs the files to finish its fix.',
  if_yes: 'G owns them and goes on.',
  if_no: 'G stays parked.',
  recommendation: 'Add the files',
  choices: ['Add the files', 'Leave them out'],
  actions: { 'Add the files': { task: 'G', addFiles: files } },
  added_at: ago(20),
});

const AUTO_PARK = { by: C.AUTO_PARK_BY, at: ago(15), reason: 'waits on the owner', wait_on: ['g1'], wait_kind: 'owner' };

// G: in review, parked by the queue while it waits on the grant card g1. OTHER: running, owns the files to refuse.
const tasks = (otherOwns: string[]) => [
  {
    id: 'G',
    title: 'Task G',
    domain: 'd-G',
    class: 'K',
    status: 'review',
    mission: 'Mission for G.',
    owned_files: ['lib/G.ts'],
    branch: 'queue/G',
    delivered: ago(60),
    waiting_on: ['g1'],
  },
  { id: 'OTHER', title: 'Task OTHER', domain: 'd-O', class: 'K', status: 'running', mission: 'Mission for OTHER.', owned_files: otherOwns },
];

describe('queue.mjs resolve: a FILE GRANT answer reads what the action granted', () => {
  let folder: string;
  const run = (args: string[]) =>
    runNode(QUEUE_MJS, args, {
      cwd: folder,
      env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
    });
  const task = (id: string) => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')).tasks.find((o: any) => o.id === id);
  // add refuses the queue's own park name, so the auto park goes on G after the seed (as the pulse would set it).
  const seed = (files: string[], otherOwns: string[]) => {
    const { file, queue } = seedQueue(folder, { tasks: tasks(otherOwns), extra: { question: { g1: card(files) } } });
    queue.tasks.find((o: any) => o.id === 'G').parked = AUTO_PARK;
    writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-resolve-grant-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('every file refused: GRANT NOT APPLIED, the task stays parked with no grant_resume', () => {
    seed(['lib/x.ts', 'lib/y.ts'], ['lib/x.ts', 'lib/y.ts']);
    const r = run(['resolve', 'g1', '--choice', 'Add the files', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GRANT NOT APPLIED G: g1 \(Add the files\) granted no file/);
    expect(r.out).not.toMatch(/GRANT APPROVED/);
    const g = task('G');
    expect(g.owned_files).toEqual(['lib/G.ts']);
    expect(g.parked).toMatchObject({ by: C.AUTO_PARK_BY, grant: { sp: 'g1', answer: 'not-applied' } });
    expect(g.grant_resume).toBeUndefined();
  });

  it('a partial grant: GRANT APPROVED lists only the granted file', () => {
    seed(['lib/x.ts', 'lib/y.ts'], ['lib/y.ts']);
    const r = run(['resolve', 'g1', '--choice', 'Add the files', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GRANT APPROVED G: g1 adds lib\/x\.ts;/);
    expect(r.out).not.toMatch(/GRANT APPROVED G: g1 adds [^;]*lib\/y\.ts/);
    const g = task('G');
    expect(g.owned_files).toEqual(['lib/G.ts', 'lib/x.ts']);
    expect(g.grant_resume?.files ?? g.parked?.grant?.files).toEqual(['lib/x.ts']);
  });
});
