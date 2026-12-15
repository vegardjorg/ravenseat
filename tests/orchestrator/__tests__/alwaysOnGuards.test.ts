// =============================================================
// alwaysOnGuards.test.ts (E2E): controlFiles.fingerprint is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js). A child
// process loads cli/tracks.mjs with a queue.config.json that still sets the key off: start and fill record the main
// tree's control files on the task all the same (recordControlFp), so receive has a fingerprint to compare. A child,
// since cli/context.mjs reads the config once when it loads. controlFiles.guard on the shell side: hook-push-guard.mjs
// as a child with the key off still denies a track's shell write of the main tree's CLAUDE.md. The other keys:
// lib/__tests__/alwaysOnGuards.test.ts.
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

describe('controlFiles.guard in the push hook (acceptance 1, shell side)', () => {
  it('set off in the config: a track\'s shell line that writes the main tree\'s CLAUDE.md is still denied', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-always-on-hook-'));
    temps.push(root);
    const wt = path.join(root, 'wt');
    const q = path.join(root, 'q');
    fs.mkdirSync(wt);
    fs.mkdirSync(q);
    const cfg = path.join(root, 'queue.config.json');
    fs.writeFileSync(cfg, JSON.stringify({ controlFiles: { guard: false } }));
    const env: Record<string, string | undefined> = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_CONFIG: cfg,
      QUEUE_FOLDER: q,
      QUEUE_TIME_LOG: path.join(q, 'times.jsonl'),
    };
    // CLAUDE.md, not queue.config.json: the state file rule denies a write of the config on its own, before this one.
    const command = `cp x.md ${path.join(root, 'CLAUDE.md').split(path.sep).join('/')}`;
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ session_id: 'ao1', tool_name: 'Bash', agent_type: 'track', agent_id: 'a1', tool_input: { command }, cwd: wt }),
      encoding: 'utf8',
      env,
      cwd: wt,
    });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/CLAUDE\.md/);
  });

  // CI-00fea25: the CI runner's temp folder is a ~N short name (C:\Users\RUNNER~1\...), which the owner record check
  // reads as an unreadable target and answers first; the control-file deny and its reason must still win.
  it('a main tree under a ~N short name folder keeps the control-file deny and its reason', () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-always-on-short-'));
    temps.push(top);
    const root = path.join(top, 'RUNNER~1');
    const wt = path.join(root, 'wt');
    const q = path.join(root, 'q');
    fs.mkdirSync(wt, { recursive: true });
    fs.mkdirSync(q);
    const cfg = path.join(root, 'queue.config.json');
    fs.writeFileSync(cfg, JSON.stringify({}));
    const env: Record<string, string | undefined> = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_CONFIG: cfg,
      QUEUE_FOLDER: q,
      QUEUE_TIME_LOG: path.join(q, 'times.jsonl'),
    };
    const command = `echo x > "${path.join(root, 'CLAUDE.md')}"`;
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ session_id: 'ao2', tool_name: 'Bash', agent_type: 'track', agent_id: 'a2', tool_input: { command }, cwd: wt }),
      encoding: 'utf8',
      env,
      cwd: wt,
    });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/CLAUDE\.md/);
  });
});
