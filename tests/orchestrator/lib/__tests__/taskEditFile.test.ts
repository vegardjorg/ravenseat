// =============================================================
// taskEditFile.test.ts: EDIT-FILE-1, the owner dialog and `ravenseat edit <id> --file <json>` (lib/approval/grants.js).
// The guard does not read the file, so it cannot see a protected path in its owned_files: it asks, as for add --file.
// The command itself (--file against --json, a broken file, a locked field) runs in ../../__tests__/pulseHoldEdit.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

describe('the owner dialog for a protected file and edit --file', () => {
  const LINE = 'ja, gi Q-1 filen';
  const BASE = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => LINE, ownerSpend: () => true };
  const finding = (rest: string, o: object = BASE) => AA.overrideFinding(`ravenseat edit Q-1 ${rest} --by owner --owner-said "${LINE}"`, o);

  it.each(['--file x.json', '--file=x.json'])('edit %s --by owner keeps its dialog, with the setting on and off', (flag) => {
    expect(finding(flag)?.decision).toBe('ask');
    expect(finding(flag, { ...BASE, protectedGrantDialog: 'off' })?.decision).toBe('ask');
  });

  it('--json with readable fields still passes on the owner line, and a protected file in it still asks', () => {
    expect(finding(`--json '{"done_when":"npm test"}'`)).toBeNull();
    expect(finding(`--json '{"owned_files":["queue.config.json"]}'`)?.decision).toBe('ask');
  });
});
