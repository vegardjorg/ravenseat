/* e2e-ok: runs queue.mjs triage --compare and --verdict in a temporary folder (the CLI smoke of TOKEN-12) */
// =============================================================
// triageCompare.test.ts: smoke test of `ravenseat triage <id> --compare` (TOKEN-12) through queue.mjs against a copy of
// the queue, a git repo and a transcripts folder (QUEUE_TRANSCRIPTS) in a temporary folder. The rules themselves are in
// the unit file triageImport.test.ts; this only shows the CLI reads the logged answer, prints the judged sha, writes
// nothing, asks for re-triage after the base moved, and leaves the manual --verdict record working.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js');
const TI = require('../../../../plugin/scripts/orchestrator/lib/triageImport.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('ravenseat triage <id> --compare (TOKEN-12)', () => {
  it('prints the would-be record with the judged sha, writes nothing, asks again after the base moved; --verdict still records', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-triage-compare-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const gitEnv = childEnv();
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const head = g(['rev-parse', 'main']);
    const added = new Date(Date.now() - 86_400_000).toISOString();
    seedQueue(folder, { now: added, extra: { next_migr: 1 }, tasks: [{ id: 'OLD', title: 'Task OLD', domain: 'dom-old', class: 'K', status: 'waiting', mission: 'The mission.', value: 5, content_min: 30, added_at: added }] });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const transcripts = path.join(folder, 'transcripts');
    const sub = path.join(transcripts, 'session-1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const queueFile = path.join(folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    const mission = TI.missionVersion(q.tasks[0], q);
    const rows = [
      { type: 'user', agentId: 'ag1', timestamp: new Date().toISOString(), message: { content: T.triageMessage('OLD', 'p.md', { judged: { head, mission } }) } },
      {
        type: 'assistant',
        agentId: 'ag1',
        timestamp: new Date().toISOString(),
        message: { content: [{ type: 'tool_use', id: 't', name: 'SubagentHandback', input: { message: 'TRIAGE ready\nStill needed.' } }] },
      },
    ];
    fs.writeFileSync(path.join(sub, 'agent-ag1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(sub, 'agent-ag1.meta.json'), JSON.stringify({ agentType: 'ravenseat:triage' }));
    const env = childEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TRANSCRIPTS: transcripts,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_LOAD_ADAPTIVE: 'off',
    });
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env });
    const before = fs.readFileSync(queueFile, 'utf8');

    const c = run('triage', 'OLD', '--compare', '--agent', 'ag1');
    expect(c.stderr).toBe('');
    expect(c.status).toBe(0);
    expect(c.stdout).toContain(`TRIAGE-COMPARE OLD: import: would record ready (judged base ${head}`);
    expect(c.stdout).toContain(`head=${head}`);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);

    fs.writeFileSync(path.join(repo, 'README.md'), 'moved\n');
    g(['commit', '-q', '-am', 'moved']);
    const moved = run('triage', 'OLD', '--compare', '--agent', 'ag1');
    expect(moved.stdout).toContain('TRIAGE-COMPARE OLD: retriage');
    expect(moved.stdout).toContain(`judged base ${head}`);
    expect(moved.stdout).toContain('triage OLD --prompt');
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);

    const manual = run('triage', 'OLD', '--verdict', 'ready');
    expect(manual.status).toBe(0);
    expect(manual.stdout).toMatch(/OLD: triage ready/);
    expect(JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks[0].triage).toMatchObject({ verdict: 'ready', head: g(['rev-parse', 'main']) });
  }, 60_000);
});
