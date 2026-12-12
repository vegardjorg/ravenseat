// =============================================================
// gitSurfaceBaseline-setting.test.ts: ravenseat surface, the gitSurface setting and ravenseat doctor, split from
// gitSurfaceBaseline.test.ts (TEST-SPLIT-1). Locks (7) and (10) there.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { OK_GATE, PLANT_GATE, PUSH_CHECK, project, registerTempCleanup } from './helpers/gitSurfaceProject';

const require = createRequire(import.meta.url);
const baselineLib = () => require('../../../plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js');

registerTempCleanup();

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

  it('accept is refused without --by owner and from a track worktree; the push guard denies it to agents', () => {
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

    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
    for (const command of ['ravenseat surface', 'ravenseat surface accept --by owner', 'node scripts/orchestrator/queue.mjs surface accept --by owner']) {
      expect(PG.assess(command, { agentType: 'track', branch: 'queue/A', environment: null })?.decision, command).toBe('deny');
    }
  });

  it('the file guards name the baseline for queue agents, as they do the evidence store', () => {
    const WG = require('../../../plugin/scripts/orchestrator/lib/writeGuard.js');
    const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join('C:\\data', 'git-surface.json'), folder: 'C:\\data', guardedTypes: [] })).not.toBeNull();
    expect(GE.tamperReason('rm .queue/git-surface.json')).toMatch(/git-surface/);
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

  it('warn: a gate that plants a hook is named, the run stays green and not tampered', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] }, gitSurface: 'warn' }, { 'plant.cjs': PLANT_GATE });
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('gitSurface is warn');
    expect(r.err).toContain('hook added: post-merge');
    expect(p.evidence().at(-1)).toMatchObject({ ok: true });
    expect(p.evidence().at(-1)?.tampered).toBeFalsy();
    expect(p.find().status).toBe('review');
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
    expect(check()).toMatchObject({ status: 'OK' });
    expect(check().message ?? JSON.stringify(check())).toContain('gitSurface is off');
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
    expect(baselineLib().modeOf({ gitSurface: 'nope' })).toBe('stop');
    expect(baselineLib().modeOf({})).toBe('stop');
    expect(baselineLib().modeOf({ gitSurface: 'off' })).toBe('off');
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
