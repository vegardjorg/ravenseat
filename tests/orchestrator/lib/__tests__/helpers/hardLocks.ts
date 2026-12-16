// =============================================================
// hardLocks.ts: pin locks.mode "hard" for a test file that tests the old file block (LOCK-SOFT-2).
//
// Why: soft is the code default since LOCK-SOFT-2 (a config without `locks` lets two tasks own one ordinary file). The
// tests below were written for the hard block (two tasks on one .js/.txt file block each other) and keep testing that
// path: each calls pinHardLocks() at the top, which points QUEUE_CONFIG at a temp config with only
// { "locks": { "mode": "hard" } } for the whole file and puts the old value back after it.
// =============================================================
import { afterAll, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** Forgets the config both readers cached (lib/queueConfig.js config, lib/logic/base.js cfg). */
function forget() {
  require('../../../../../plugin/scripts/orchestrator/lib/queueConfig.js').config({ fresh: true });
  require('../../../../../plugin/scripts/orchestrator/lib/logic/base.js').resetConfig();
}

/**
 * Registers beforeAll/afterAll for the calling file: QUEUE_CONFIG = a temp file with locks.mode "hard" (plus `extra`).
 * @param {object} [extra] more config keys for the same file
 * @returns {() => string} the path of the temp config (valid inside the tests)
 */
export function pinHardLocks(extra: Record<string, unknown> = {}): () => string {
  let dir = '';
  let file = '';
  const old = process.env.QUEUE_CONFIG;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hard-locks-cfg-'));
    file = path.join(dir, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...extra, locks: { mode: 'hard' } }));
    process.env.QUEUE_CONFIG = file;
    forget();
  });
  afterAll(() => {
    if (old == null) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = old;
    forget();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return () => file;
}
