// =============================================================
// reviewRestSmoke.test.ts: single smoke tests through the real CLI for lines that had only a unit test (BATCH-S35).
//
// Locks: `fill` asks the battery warning (lib/sleepGap.js powerWarning).
// Runs queue.mjs against a temporary queue and git repo (helpers/gateEvidenceFlowProject.ts). Never the main repo.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ORCH, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from './helpers/runNode';

registerTempCleanup();

describe('the battery warning in fill', () => {
  it('fill reads the power once for the session and still answers', () => {
    const p = project({});
    // The machine's own folder is never used: the mark goes in the test's gate queue folder.
    const dir = path.join(p.folder, 'gate-queue');
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: path.join(p.folder, 'repo'),
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'), QUEUE_GATE_QUEUE_DIR: dir,
    });
    const r = runNode(path.join(ORCH, 'queue.mjs'), ['fill', '--max', '0', '--scratchpad', path.join(p.folder, 'scratch')], { env, cwd: p.folder });
    expect(r.code, r.out).toBe(0);
    // Whether the line shows depends on this machine's battery; the noted session shows that fill asked.
    expect(fs.readFileSync(path.join(dir, 'sleep-power-sessions'), 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
