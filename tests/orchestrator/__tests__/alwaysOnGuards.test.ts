// =============================================================
// alwaysOnGuards.test.ts (E2E): controlFiles.fingerprint is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js). A child
// process loads cli/tracks.mjs with a queue.config.json that still sets the key off: start and fill record the main
// tree's control files on the task all the same (recordControlFp), so receive has a fingerprint to compare. A child,
// since cli/context.mjs reads the config once when it loads. The other keys: lib/__tests__/alwaysOnGuards.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const url = (rel: string) => pathToFileURL(path.join(ORCH, rel)).href;

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

describe('controlFiles.fingerprint (acceptance 1)', () => {
  it('set off in the config: the start still records control_fp, and an edit of a control file shows in the compare', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-always-on-'));
    temps.push(root);
    const cfg = path.join(root, 'queue.config.json');
    fs.writeFileSync(cfg, JSON.stringify({ controlFiles: { fingerprint: false } }));
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'rules\n');
    const env: Record<string, string | undefined> = { ...process.env, QUEUE_ROOT: root, QUEUE_CONFIG: cfg, QUEUE_FOLDER: root, QUEUE_GIT: root };
    delete env.QUEUE_SCRATCHPAD;
    const code = `
      const c = await import(${JSON.stringify(url('cli/context.mjs'))});
      const t = await import(${JSON.stringify(url('cli/tracks.mjs'))});
      const fs = await import('node:fs');
      const path = await import('node:path');
      const o = t.recordControlFp({ id: 'X' });
      fs.writeFileSync(path.join(${JSON.stringify(root)}, 'CLAUDE.md'), 'rules, edited\\n');
      const CF = c.require('./lib/controlFiles.js');
      const changes = o.control_fp ? CF.compare(o.control_fp, CF.fingerprint(t.controlWhere())) : null;
      console.log(JSON.stringify({ off: c.CONFIG.controlFiles?.fingerprint, recorded: !!o.control_fp, changes }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: root });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop() as string);
    expect(out.off).toBe(false);
    expect(out.recorded).toBe(true);
    expect(out.changes).toEqual([{ name: 'CLAUDE.md', change: 'changed' }]);
  });
});
