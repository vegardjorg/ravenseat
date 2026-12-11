// =============================================================
// configDuplicateKeys.test.ts: a top-level key written twice in queue.config.json (IN-12 #1).
//
// Why: an owner put "loadGuard" at the top of a config copied from the example, which already had "loadGuard" lower
// down. JSON.parse keeps the last one in silence, so the change did nothing. Locks that readConfigFile names the
// duplicate key with both line numbers, and that `ravenseat doctor` gives a WARN naming the key, the lines and the
// command that changes one value in place (`ravenseat settings set`). Temporary folders only.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { duplicateTopLevelKeys, readConfigFile } from '../../../../plugin/scripts/orchestrator/lib/queueConfig';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

// The owner's shape: the new block at the top, the example's block further down.
const TWICE = [
  '{',
  '  "loadGuard": { "allSlotsFreeMemoryPct": 15 },',
  '  "baseBranch": "main",',
  '  "notes": "a \\"loadGuard\\": inside a string is no key",',
  '  "board": { "loadGuard": 1 },',
  '  "loadGuard": { "allSlotsFreeMemoryPct": 10 }',
  '}',
  '',
].join('\n');

describe('duplicate top-level keys in queue.config.json', () => {
  it('duplicateTopLevelKeys names the key and every line; nested keys and strings do not count', () => {
    expect(duplicateTopLevelKeys(TWICE)).toEqual([{ key: 'loadGuard', lines: [2, 6] }]);
    expect(duplicateTopLevelKeys('{ "a": 1, "b": { "a": 2 } }')).toEqual([]);
    expect(duplicateTopLevelKeys('not json')).toEqual([]);
  });

  it('readConfigFile carries the duplicates; a clean file has none', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-dupkey-'));
    temporary.push(root);
    const file = path.join(root, 'queue.config.json');
    fs.writeFileSync(file, TWICE);
    const r = readConfigFile(file);
    expect(r.error).toBeNull();
    expect(r.own.loadGuard).toEqual({ allSlotsFreeMemoryPct: 10 });
    expect(r.duplicates).toEqual([{ key: 'loadGuard', lines: [2, 6] }]);
    fs.writeFileSync(file, '{ "baseBranch": "main" }');
    expect(readConfigFile(file)).toEqual({ own: { baseBranch: 'main' }, error: null });
  });

  it('ravenseat doctor WARNs with the key, both lines and the settings set command', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-dupkey-'));
    temporary.push(root);
    const file = path.join(root, 'queue.config.json');
    fs.writeFileSync(file, TWICE);
    const data = path.join(root, 'q');
    fs.mkdirSync(data);
    const env = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_CONFIG: file,
      QUEUE_FOLDER: data,
      QUEUE_GIT: root,
      QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
      QUEUE_HOOKS: path.join(root, 'no-hooks.json'),
      DISABLE_UPDATES: '1',
    };
    const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'doctor'], { encoding: 'utf8', env, cwd: root, timeout: 60_000 });
    const out = r.stdout ?? '';
    expect(out).toMatch(/^WARN {2}config .*"loadGuard" is written twice \(lines 2 and 6\)/m);
    expect(out).toMatch(/only the last one \(line 6\) is used/);
    expect(out).toMatch(/settings set/);
  }, 60_000);
});
