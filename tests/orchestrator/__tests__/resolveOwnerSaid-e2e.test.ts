// =============================================================
// resolveOwnerSaid-e2e.test.ts: `resolve <id> --choice <n> --by owner --owner-said "<line>"` through the real CLI.
//
// Why (cicd-RV17, review rest from PERM-12C): the unit test in lib/__tests__/approvalAsk.test.ts checks only the split
// helper (ownerSaidSplit). The bug of 14.12 was in how cmdResolve (cli/owner.mjs) read its ids after that split, so
// this smoke runs the real command against a seeded temporary queue, never the real one.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const QUEUE_MJS = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

describe('resolve with --owner-said (PERM-12C)', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-owner-said-'));
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

  it('resolves the one id with the chosen choice and keeps the owner line out of the ids', () => {
    seedQueue(folder, {
      extra: {
        question: {
          'SETTINGS-CUT-B': { type: 'question', text: 'Cut the settings?', choices: ['Keep it', 'Cut it'], added_at: '2026-12-14T10:00:00.000Z' },
        },
      },
    });
    const r = runNode(
      QUEUE_MJS,
      ['resolve', 'SETTINGS-CUT-B', '--choice', '1', '--by', 'owner', '--owner-said', 'owner 11.12 standing rule: keep it'],
      {
        cwd: folder,
        env: cleanEnv({
          QUEUE_ROOT: folder,
          QUEUE_FOLDER: folder,
          QUEUE_GIT: folder,
          QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
          QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        }),
      },
    );
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toMatch(/^Resolved: SETTINGS-CUT-B \(choice: Keep it\)$/m);
    expect(r.out).not.toMatch(/standing rule/);
    const queue = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    expect(Object.keys(queue.resolutions ?? {})).toEqual(['SETTINGS-CUT-B']);
    expect(queue.resolutions['SETTINGS-CUT-B'].answer).toBe('Keep it');
  });
});
