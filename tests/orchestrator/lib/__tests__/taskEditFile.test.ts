/* e2e-ok: runs queue.mjs edit in a temporary folder (--file against --json, and what a refused edit leaves, through the real CLI) */
// =============================================================
// taskEditFile.test.ts: EDIT-FILE-1, `ravenseat edit <id> --file <json>` reads the same object as --json, with the same
// checks. Runs queue.mjs against a seeded queue in a temporary folder (never the real queue). Last: the owner dialog for a
// protected file asks for --file too (lib/approval/grants.js), in-process.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const QUEUE_MJS = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue.mjs');
const NOW = '2026-12-01T10:00:00.000Z';

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  owned_files: [`lib/${id}.ts`],
  ...extra,
});

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-file-'));
  temporary.push(dir);
  const { file } = seedQueue(dir, {
    projects: {},
    now: NOW,
    tasks: [task('T-1'), task('T-2', { status: 'running', started: NOW, branch: 'queue/T-2', done_when: 'npm test' })],
  });
  const config = path.join(dir, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main' }));
  const env = cleanEnvNoGit({ QUEUE_FOLDER: dir, QUEUE_ROOT: dir, QUEUE_GIT: dir, QUEUE_CONFIG: config, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
  const raw = () => fs.readFileSync(file, 'utf8');
  return {
    run: (...args: string[]) => runNode(QUEUE_MJS, args, { cwd: dir, env }),
    write: (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text),
    raw,
    task: (id: string) => JSON.parse(raw()).tasks.find((t: { id: string }) => t.id === id),
  };
}

describe('ravenseat edit <id> --file', () => {
  it('changes the same fields as --json with the same content', () => {
    const fields = JSON.stringify({ mission: 'Say "yes" && don\'t\nstop: `x` $HOME', value: 8, priority_bonus: 50, owned_files: ['lib/new.ts'], description: ' short ' });
    const a = project();
    const b = project();
    b.write('x.json', `\uFEFF${fields}`); // PowerShell saves a file with a byte order mark
    const inline = a.run('edit', 'T-1', '--json', fields);
    const fromFile = b.run('edit', 'T-1', '--file', 'x.json');
    expect(inline.code, inline.out).toBe(0);
    expect(fromFile.code, fromFile.out).toBe(0);
    expect(fromFile.stdout).toBe(inline.stdout);
    expect(b.task('T-1')).toEqual(a.task('T-1'));
    expect(b.task('T-1')).toMatchObject({ value: 8, priority_bonus: 50, owned_files: ['lib/new.ts'], description: 'short' });
  });

  it('a missing or broken file, no file name, or --json beside it changes nothing and says so in one line', () => {
    const p = project();
    p.write('broken.json', '{\n  "value": 8,\n  oops\n}\n');
    p.write('list.json', '[{"value":8}]');
    p.write('ok.json', '{"value":8}');
    const before = p.raw();
    const refused: [string[], RegExp][] = [
      [['--file', 'none.json'], /^Nothing changed: edit T-1 could not read none\.json: .*ENOENT/],
      [['--file', 'broken.json'], /^Nothing changed: edit T-1 could not read broken\.json: .*JSON/],
      [['--file', 'list.json'], /^edit T-1: --file must be an object of fields/],
      [['--file'], /^Nothing changed: edit T-1 --file needs the path of a JSON file/],
      [['--file', '--by', 'x'], /^Nothing changed: edit T-1 --file needs the path of a JSON file/],
      [['--file', 'ok.json', '--json', '{"value":9}'], /^Nothing changed: edit T-1 takes --file or --json, not both/],
    ];
    for (const [args, says] of refused) {
      const r = p.run('edit', 'T-1', ...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out).toMatch(says);
      expect(r.out.trim().split('\n'), args.join(' ')).toHaveLength(1);
      expect(p.raw()).toBe(before);
    }
  });

  it('a field that needs the owner is refused the same way from a file', () => {
    const p = project();
    const fields = JSON.stringify({ done_when: 'true', owned_files: ['lib/other.ts'] });
    p.write('locked.json', fields);
    const before = p.raw();
    const inline = p.run('edit', 'T-2', '--json', fields);
    const fromFile = p.run('edit', 'T-2', '--file', 'locked.json');
    expect(inline.code).toBe(1);
    expect(inline.out).toMatch(/^Not changed: .*owner/);
    expect(fromFile.code).toBe(1);
    expect(fromFile.out).toBe(inline.out);
    expect(p.raw()).toBe(before);
  });
});

describe('the owner dialog for a protected file and edit --file', () => {
  const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
  const LINE = 'ja, gi Q-1 filen';
  const BASE = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => LINE, ownerSpend: () => true };

  // The guard does not read the file, so it cannot see a protected path in owned_files: it asks, as for add --file.
  it.each(['--file x.json', '--file=x.json'])('edit %s --by owner keeps its dialog, with the setting on and off', (flag) => {
    const command = `ravenseat edit Q-1 ${flag} --by owner --owner-said "${LINE}"`;
    expect(AA.overrideFinding(command, BASE)?.decision).toBe('ask');
    expect(AA.overrideFinding(command, { ...BASE, protectedGrantDialog: 'off' })?.decision).toBe('ask');
  });
});
