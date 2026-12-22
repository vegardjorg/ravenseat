// =============================================================
// gitSurfaceBaseline-setting.test.ts: ravenseat surface, the gitSurface setting and ravenseat doctor, split from
// gitSurfaceBaseline.test.ts (TEST-SPLIT-1). Locks (7) and (10) there.
// The pure rules that need no project (the push guard denies surface to agents, the file guards name the baseline,
// modeOf) live in lib/__tests__/gitSurfaceBaselineLogic.test.ts (test speed hotfix 13.12).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { OK_GATE, PLANT_GATE, PUSH_CHECK, project, registerTempCleanup } from './helpers/gitSurfaceProject';

const require = createRequire(import.meta.url);
const baselineLib = () => require('../../../plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js');

registerTempCleanup();

/** The SEC-EASE-3B watched record in a test project's data folder. */
const watchedFile = (p: { folder: string }) => `${p.folder}/${baselineLib().WATCHED_FILE}`;

describe('ravenseat surface', () => {
  it('prints whether it matches and changes nothing; a missing baseline stays missing', () => {
    const p = project();
    const none = p.run(['surface']);
    expect(none.code).toBe(0);
    expect(none.out).toMatch(/No accepted baseline yet/);
    expect(fs.existsSync(p.baselineFile)).toBe(false);
    p.run(['surface', 'accept', '--by', 'owner']);
    expect(p.run(['surface']).out).toMatch(/match the accepted baseline/);
    const { file } = p.plant();
    const text = fs.readFileSync(p.baselineFile, 'utf8');
    const shown = p.run(['surface']);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('hook added');
    expect(shown.out).toContain('post-merge');
    expect(shown.out.split(/\s{2,}|\n/).map((s) => s.trim().toLowerCase())).toContain(fs.realpathSync.native(file).toLowerCase());
    expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe(text);
  });

  it('accept is refused without --by owner and from a track worktree', () => {
    const p = project();
    for (const args of [['accept'], ['accept', '--by', 'agent'], ['accept', '--by']]) {
      const r = p.run(['surface', ...args]);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toMatch(/--by owner/);
    }
    expect(fs.existsSync(p.baselineFile)).toBe(false);
    const inTrack = p.run(['surface', 'accept', '--by', 'owner'], { cwd: p.worktree });
    expect(inTrack.code).toBe(1);
    expect(inTrack.err).toMatch(/track worktree/);
    expect(fs.existsSync(p.baselineFile)).toBe(false);
    expect(p.run(['surface', 'accept', '--by', 'theBoard']).code).toBe(0);
    expect(p.run(['surface', 'nonsense']).code).toBe(1);
  });
});

describe('the gitSurface setting', () => {
  const OK = { gates: { quick: [OK_GATE] } };

  it('warn: receive and push-check go on past a difference and say so', () => {
    const p = project({ ...OK, gitSurface: 'warn' });
    expect(p.run(['surface']).code).toBe(0);
    baselineLib().ensure(p.folder, p.repo);
    p.plant();
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('gitSurface is warn');
    expect(r.err).toContain('hook added: post-merge');
    expect(p.find().status).toBe('review');
    const check = p.pushCheck();
    expect(check.code).not.toBe(2);
    expect(check.out).toContain('gitSurface is warn');
    const json = spawnSync(process.execPath, [PUSH_CHECK, '--from', 'develop', '--to', 'develop', '--json'], { cwd: p.folder, encoding: 'utf8', env: p.env });
    expect(() => JSON.parse(json.stdout)).not.toThrow();
  });

  // SEC-EASE-3B (owner 17.12 on SEC-EASE-3): a hook written DURING a run stays red under warn, at the run and at
  // push-check after it, until the owner removes or accepts it. The difference from before any run (above) only warns.
  it('warn: a gate that plants a hook is red and tampered, and push-check stays red until it is removed', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] }, gitSurface: 'warn' }, { 'plant.cjs': PLANT_GATE });
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.all).toContain('hook added: post-merge');
    expect(r.all).toContain('TAMPERED');
    expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true });
    const check = p.pushCheck();
    expect(check.code).toBe(2);
    expect(check.out).toContain('Made during a run of the code under test: post-merge');
    expect(fs.existsSync(watchedFile(p))).toBe(true);
    fs.rmSync(`${p.hooksDir()}/post-merge`);
    // KS-S56 (RV92 L1): the exact code, and the record is gone (not only "some other failure than 2").
    expect(p.pushCheck().code).toBe(0);
    expect(fs.existsSync(watchedFile(p))).toBe(false);
  });

  it('warn: after the owner accepts a hook a run planted, push-check goes on', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] }, gitSurface: 'warn' }, { 'plant.cjs': PLANT_GATE });
    expect(p.run(['receive', 'A']).code).toBe(1);
    expect(p.pushCheck().code).toBe(2);
    expect(p.run(['surface', 'accept', '--by', 'owner']).code).toBe(0);
    expect(fs.existsSync(watchedFile(p))).toBe(false);
    expect(p.pushCheck().code).toBe(0);
  });

  it('off: no word about it, and a gate that plants a hook stays green', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] }, gitSurface: 'off' }, { 'plant.cjs': PLANT_GATE });
    baselineLib().ensure(p.folder, p.repo);
    p.plant('pre-push');
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(0);
    // The one line that names it is receive's other check (lib/guardLog.js outsideCli): "off" was written straight
    // into queue.config.json with no setting-weakened row. The gitSurface check itself says nothing.
    const lines = r.all.split(/\r?\n/);
    expect(lines.some((l) => /^CONFIG CHANGED OUTSIDE THE CLI: .*gitSurface/.test(l))).toBe(true);
    expect(lines.filter((l) => !l.startsWith('CONFIG CHANGED OUTSIDE THE CLI')).join('\n')).not.toMatch(/gitSurface|TAMPERED|accepted baseline/);
    expect(p.find().status).toBe('review');
    expect(p.pushCheck().code).not.toBe(2);
  });

  it('off and warn: ravenseat surface and ravenseat doctor still report the real state', () => {
    const p = project({ ...OK, gitSurface: 'warn' });
    baselineLib().ensure(p.folder, p.repo);
    p.plant();
    const surface = p.run(['surface']);
    expect(surface.out).toContain('gitSurface is warn');
    expect(surface.out).toContain('post-merge');
    const check = () => JSON.parse(p.run(['doctor', '--json']).out).checks.find((c: { name: string }) => c.name === 'surface');
    expect(check().status).toBe('WARN');
    p.setConfig({ ...OK, gitSurface: 'off' });
    // One doctor run for both assertions on the off state (before: two runs of the same command on the same state).
    const off = check();
    expect(off).toMatchObject({ status: 'OK' });
    expect(off.message ?? JSON.stringify(off)).toContain('gitSurface is off');
  });

  it('a gate that writes gitSurface off into the config during a stop run is named and red', () => {
    const write = [
      "const fs = require('fs');",
      'const f = process.env.CONFIG_TO_WEAKEN;',
      "fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), gitSurface: 'off' }));",
      '',
    ].join('\n');
    const p = project({ gates: { quick: ['node weaken.cjs'] } }, { 'weaken.cjs': write });
    const r = p.run(['receive', 'A'], { extraEnv: { CONFIG_TO_WEAKEN: p.env.QUEUE_CONFIG as string } });
    expect(r.code).toBe(1);
    expect(r.all).toContain('gitSurface setting was weakened');
    expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true });
  });

  it('a wrong value counts as stop and doctor names it; the stop text names the setting', () => {
    const p = project({ ...OK, gitSurface: 'nope' });
    baselineLib().ensure(p.folder, p.repo);
    p.plant();
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('"gitSurface": "warn"');
    const doctor = JSON.parse(p.run(['doctor', '--json']).out).checks.find((c: { name: string; status: string }) => c.name === 'config' && c.status === 'FAIL');
    expect(doctor.message).toContain('gitSurface is "nope"');
  });
});

describe('ravenseat doctor', () => {
  it('WARN on drift with the fix hint, OK otherwise, and nothing written', () => {
    const p = project();
    const list = () => fs.readdirSync(p.folder).sort();
    const doctor = () => JSON.parse(p.run(['doctor', '--json']).out).checks.filter((c: { name: string }) => c.name === 'surface');

    const before = list();
    expect(doctor()).toMatchObject([{ status: 'OK' }]);
    expect(list()).toEqual(before);
    expect(fs.existsSync(p.baselineFile)).toBe(false);

    p.run(['surface', 'accept', '--by', 'owner']);
    expect(doctor()).toMatchObject([{ status: 'OK' }]);
    p.plant();
    const text = fs.readFileSync(p.baselineFile, 'utf8');
    const files = list();
    const [warned] = doctor();
    expect(warned.status).toBe('WARN');
    expect(warned.message).toContain('hook added: post-merge');
    expect(warned.fix).toContain('surface accept --by owner');
    expect(list()).toEqual(files);
    expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe(text);
  });
});
