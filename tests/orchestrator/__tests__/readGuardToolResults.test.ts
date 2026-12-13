// =============================================================
// readGuardToolResults.test.ts (TOK-3 step 1): the read guard counts a whole Read of a saved tool output, never stops it.
//
// A large tool output is saved as <session>/tool-results/<id>.txt, and an agent that Reads it whole pays 5 to 25k tokens
// each time. Step 1 is measurement only: hook-read-guard.mjs writes one time-log row (event guard-log, guard read, rule
// tool-output-whole, the file size in bytes, never the path) for such a Read without offset and limit, and lets it
// through. A Read with offset or limit, or of another file, writes no row.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-read-guard.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tok3-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const folder = path.join(root, 'q');
fs.mkdirSync(folder);
fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
const saved = path.join(root, 'home', '.claude', 'projects', 'p', 'sess-1', 'tool-results', 'toolu_01abc.txt');
fs.mkdirSync(path.dirname(saved), { recursive: true });
fs.writeFileSync(saved, 'line\n'.repeat(400));
const other = path.join(root, 'notes.txt');
fs.writeFileSync(other, 'a\n');

const OS_KEYS = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/i;
function run(toolInput: object, log: string) {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (OS_KEYS.test(k) && v != null) env[k] = v;
  Object.assign(env, {
    HOME: path.join(root, 'home'),
    USERPROFILE: path.join(root, 'home'),
    VITEST: '1',
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'no-config.json'),
    QUEUE_TIME_LOG: log,
    READ_HINT_STATE: path.join(root, 'hint'),
  });
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ agent_type: 'track', agent_id: 'a1', cwd: root, tool_name: 'Read', tool_input: toolInput }),
    encoding: 'utf8',
    env,
    cwd: root,
    timeout: 30_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}
const rows = (log: string) =>
  fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

describe('the read guard counts whole Reads of saved tool outputs (TOK-3)', () => {
  it('a whole Read of tool-results/x.txt is logged with its size and allowed', () => {
    const log = path.join(root, 'whole.jsonl');
    const out = run({ file_path: saved }, log);
    expect(out).not.toMatch(/"permissionDecision":"deny"/);
    const r = rows(log).filter((x) => x.rule === 'tool-output-whole');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ event: 'guard-log', guard: 'read', agent_type: 'track', bytes: fs.statSync(saved).size });
    expect(JSON.stringify(r[0])).not.toContain('toolu_01abc');
  });

  it('a Read with offset or limit, or of another file, is not logged', () => {
    const log = path.join(root, 'part.jsonl');
    run({ file_path: saved, offset: 1, limit: 50 }, log);
    run({ file_path: saved, limit: 50 }, log);
    run({ file_path: saved, offset: 100 }, log);
    run({ file_path: other }, log);
    expect(rows(log).filter((x) => x.rule === 'tool-output-whole')).toEqual([]);
  });
});
