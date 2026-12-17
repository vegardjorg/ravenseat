// =============================================================
// handoverRetireCli.test.ts: HANDOVER-LOG-RETIRE-1 smoke tests (real processes against a temporary data folder).
// (1) `queue.mjs handover` with no sub-command or an unknown one exits non-zero with one usage line.
// (2) queue-takeover.mjs never shows the retired handover-ongoing.md, even when it is the newest handover-*.md: it shows
//     the older handover-<time>.md instead. The pure logic is tested in lib/__tests__/queueHandover.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

describe('handover retire: CLI usage and takeover (HANDOVER-LOG-RETIRE-1)', () => {
  let folder: string;
  const env = () => ({ ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_ROOT: folder });
  const run = (script: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: folder, encoding: 'utf8', env: env() });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-retire-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
    execFileSync('git', [...ID, 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: folder });
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it('handover with no sub-command or an unknown one exits non-zero with the usage line', () => {
    for (const args of [[], ['bogus']]) {
      const r = run('queue.mjs', 'handover', ...args);
      expect(r.code, args.join(' ')).not.toBe(0);
      expect(`${r.out}${r.error}`, args.join(' ')).toMatch(/Use: .*handover <rule "<text>"\|note "<text>" \[--until <date>\]\|drop <n>\|show\|migrate>/);
      expect(fs.existsSync(path.join(folder, 'handover.json'))).toBe(false);
    }
  });

  it('takeover shows the older handover-<time>.md, never the newer retired handover-ongoing.md', () => {
    const older = path.join(folder, 'handover-2026-01-01T10-00.md');
    const retired = path.join(folder, 'handover-ongoing.md');
    fs.writeFileSync(older, '# Handover 2026-01-01\n- OLDER-HANDOVER-TEXT\n');
    fs.writeFileSync(retired, '# Running handover note\n- RETIRED-NOTE-TEXT\n');
    const t = Date.now() / 1000;
    fs.utimesSync(older, t - 3600, t - 3600);
    fs.utimesSync(retired, t, t);
    const r = run('queue-takeover.mjs', '--json');
    expect(r.code, r.error).toBe(0);
    const picture = JSON.parse(r.out) as { handoverNote: { path: string } | null };
    expect(picture.handoverNote?.path).toBe(older);
    expect(r.out).not.toContain('handover-ongoing.md');
    expect(r.out).not.toContain('RETIRED-NOTE-TEXT');
  });

  it('takeover with only the retired note shows no handover note', () => {
    fs.writeFileSync(path.join(folder, 'handover-ongoing.md'), '# Running handover note\n- RETIRED-NOTE-TEXT\n');
    const r = run('queue-takeover.mjs', '--json');
    expect(r.code, r.error).toBe(0);
    expect((JSON.parse(r.out) as { handoverNote: unknown }).handoverNote).toBeNull();
  });
});
