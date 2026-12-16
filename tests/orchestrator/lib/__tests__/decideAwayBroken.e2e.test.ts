// decideAwayBroken.e2e.test.ts: `ravenseat decide` (cli/decide.mjs) names a queued-asks.json that does not parse in
// its away hint instead of saying nothing (it counted 0 open), run as a process against a temporary queue (AUTO-2b-RV1).
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const QUEUE = resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('decide: the away hint names a broken queued-asks.json', () => {
  it('a file that does not parse is named; a missing file prints no away line', () => {
    const folder = mkdtempSync(join(tmpdir(), 'ravenseat-decide-away-'));
    made.push(folder);
    seedQueue(folder, { tasks: [{ id: 'T-5', title: 'Add export', status: 'proposed', class: 'K', value: 3, domain: 'client', mission: 'x' }] });
    const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') });
    const run = () => execFileSync(process.execPath, [QUEUE, 'decide'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(run()).not.toMatch(/Away mode:/);
    writeFileSync(join(folder, 'queued-asks.json'), '{"ask-1": {"status": "queued"');
    const out = run();
    expect(out).toMatch(/Away mode: .*queued-asks\.json does not parse/);
    expect(out).toMatch(/the queued asks cannot be counted/);
  });
});
