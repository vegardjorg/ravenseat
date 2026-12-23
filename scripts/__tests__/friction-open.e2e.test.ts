// friction-open.e2e.test.ts: scripts/friction-open.mjs --hook as a process, on a throw-away repo folder (OUTPUT-REPEAT-1).
// One smoke test of the wiring (stdin, --root, the record file); the rules are in friction-open.test.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '..', 'friction-open.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fro-e2e-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

it('the hook shows the list to the main session once; a helper agent or a grep gets nothing and leaves the record alone', () => {
  const record = path.join(root, 'plans', '.friction-shown.json');
  fs.mkdirSync(path.dirname(record));
  fs.writeFileSync(path.join(root, 'plans', 'friction-log.md'), '| FR-2 | 05.12.2025 | An open row | cause | USER | open |\n');
  const hook = (command: string, more: object = {}) => {
    const r = spawnSync(process.execPath, [SCRIPT, '--root', root, '--hook'], {
      encoding: 'utf8',
      input: JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...more }),
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  };
  expect(hook('ravenseat pulse-check', { agent_id: 'agent-1' })).toBe('');
  expect(hook('grep -rn pulse-check docs')).toBe('');
  expect(fs.existsSync(record)).toBe(false);
  expect(JSON.parse(hook('ravenseat pulse-check')).hookSpecificOutput.additionalContext).toContain('FRICTION NO TASK: FR-2');
  expect(JSON.parse(fs.readFileSync(record, 'utf8')).lines).toEqual(['FRICTION NO TASK: FR-2 An open row']);
  expect(hook('ravenseat pulse-check')).toBe('');
});
