// =============================================================
// gitSurfaceBaseline-defaults.test.ts: known defaults (FR-13), the baseline file and the pure rules of
// lib/gitSurfaceBaseline.js, split from gitSurfaceBaseline.test.ts (TEST-SPLIT-1). Locks (6), (8) and (9) there.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PLANT_GATE, project, registerTempCleanup } from './helpers/gitSurfaceProject';

const require = createRequire(import.meta.url);
const baselineLib = () => require('../../../plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js');

registerTempCleanup();

describe('known defaults (FR-13): Git for Windows ships diff.astextplain.textconv in its system config', () => {
  /** A project with an accepted baseline and its own (empty) system config file instead of the machine's. */
  const withSystem = () => {
    const p = project();
    const systemConfig = path.join(p.folder, 'system-gitconfig');
    fs.writeFileSync(systemConfig, '');
    delete p.env.GIT_CONFIG_NOSYSTEM;
    p.env.GIT_CONFIG_SYSTEM = systemConfig;
    expect(p.run(['surface', 'accept', '--by', 'owner']).code).toBe(0);
    const baseline = () => JSON.parse(fs.readFileSync(p.baselineFile, 'utf8'));
    return { ...p, systemConfig, baseline };
  };
  const ASTEXTPLAIN = '[diff "astextplain"]\n\ttextconv = astextplain\n';

  it('the exact value from the system scope does not stop: one INFO line, taken into the baseline', () => {
    const p = withSystem();
    fs.writeFileSync(p.systemConfig, ASTEXTPLAIN);
    const r = p.pushCheck();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/INFO: git config diff\.astextplain\.textconv = astextplain \(system: .*system-gitconfig\) is a known default/);
    expect(r.out).toContain('accepted by known-default');
    expect(p.baseline().by).toBe('known-default');
    // Fix round 1: the owner's accept is kept, and one row goes to the time log.
    expect(p.baseline().previous.by).toBe('owner');
    const rows = fs.readFileSync(p.env.QUEUE_TIME_LOG as string, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.filter((x) => x.event === 'git-surface-accepted')).toEqual([
      expect.objectContaining({ by: 'known-default', keys: ['diff.astextplain.textconv'] }),
    ]);
    const again = p.pushCheck();
    expect(again.code).toBe(0);
    expect(again.out).not.toContain('INFO: git config');
  });

  it('doctor stays read-only: it does not warn about the known default and writes nothing', () => {
    const p = withSystem();
    const text = fs.readFileSync(p.baselineFile, 'utf8');
    fs.writeFileSync(p.systemConfig, ASTEXTPLAIN);
    const d = p.run(['doctor']);
    expect(d.all).toMatch(/surface.*match the accepted baseline/);
    expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe(text);
  });

  it('another value from the system scope stops, and the value is never printed', () => {
    const p = withSystem();
    const odd = ['as', 'text', 'plain', '-x'].join('');
    fs.writeFileSync(p.systemConfig, `[diff "astextplain"]\n\ttextconv = ${odd}\n`);
    const r = p.pushCheck();
    expect(r.code).toBe(2);
    expect(r.out).toContain('diff.astextplain.textconv');
    expect(r.out).not.toContain(odd);
    expect(p.baseline().by).not.toBe('known-default');
  });

  it('the exact value from the global scope or from .git/config stops', () => {
    const p = withSystem();
    fs.writeFileSync(p.globalConfig, ASTEXTPLAIN);
    expect(p.pushCheck().code).toBe(2);
    fs.writeFileSync(p.globalConfig, '');
    p.g(['config', 'diff.astextplain.textconv', 'astextplain']);
    expect(p.pushCheck().code).toBe(2);
    // Also next to the system default: one place that does not match keeps the stop.
    fs.writeFileSync(p.systemConfig, ASTEXTPLAIN);
    expect(p.pushCheck().code).toBe(2);
    expect(p.baseline().by).not.toBe('known-default');
  });

  it('core.editor stops from the global scope (an unattended git commit without -m starts it) and from .git/config', () => {
    const p = withSystem();
    fs.writeFileSync(p.globalConfig, '[core]\n\teditor = code --wait\n');
    const r = p.pushCheck();
    expect(r.code).toBe(2);
    expect(r.out).toContain('core.editor');
    fs.writeFileSync(p.globalConfig, '');
    p.g(['config', 'core.editor', 'code --wait']);
    expect(p.pushCheck().code).toBe(2);
  });

  it('a new hook still stops when the known default comes with it', () => {
    const p = withSystem();
    fs.writeFileSync(p.systemConfig, ASTEXTPLAIN);
    const { marker } = p.plant();
    const r = p.pushCheck();
    expect(r.code).toBe(2);
    expect(r.out).toContain('hook added: post-merge');
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('the baseline file', () => {
  /** A gate that plants a hook and overwrites (or removes) the baseline, so the hook would look accepted. */
  const rewriter = (file: string, how: 'rewrite' | 'remove') =>
    [
      PLANT_GATE,
      "const fs2 = require('fs');",
      how === 'remove'
        ? `fs2.rmSync(${JSON.stringify(file)}, { force: true });`
        : `fs2.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ v: 1, forged: true }));`,
      '',
    ].join('\n');

  for (const how of ['rewrite', 'remove'] as const) {
    it(`a gate that tries to ${how} it along with a hook: the old text is back and the run is red`, () => {
      const p = project();
      p.run(['surface', 'accept', '--by', 'owner']);
      const before = fs.readFileSync(p.baselineFile, 'utf8');
      fs.writeFileSync(path.join(p.worktree, 'evil.cjs'), rewriter(p.baselineFile, how));
      p.g(['add', '--', 'evil.cjs'], p.worktree);
      p.g(['commit', '-q', '-m', 'evil'], p.worktree);
      p.setConfig({ gates: { quick: ['node evil.cjs'] } });
      const r = p.gates();
      expect(r.code).toBe(1);
      expect(r.out).toContain('the accepted baseline file changed during the run');
      expect(r.out).toContain('hook added: post-merge');
      expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe(before);
      expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true });
    });
  }

  it('a baseline that cannot be parsed is a stop, never a new silent first use', () => {
    const p = project();
    fs.writeFileSync(p.baselineFile, '{ not json');
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('baseline');
    expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe('{ not json');
  });

  it('holds no config values, also not in ravenseat surface', () => {
    const VALUE = 'value-marker-that-must-not-appear';
    const p = project();
    p.g(['config', 'core.sshCommand', VALUE]);
    p.run(['surface', 'accept', '--by', 'owner']);
    const text = fs.readFileSync(p.baselineFile, 'utf8');
    expect(text).not.toContain(VALUE);
    expect(Object.keys(JSON.parse(text).config)).toContain('core.sshcommand');
    expect(JSON.parse(text).config['core.sshcommand']).toMatch(/^[0-9a-f]{64}$/);
    p.g(['config', 'core.sshCommand', `${VALUE}-2`]);
    const shown = p.run(['surface']);
    expect(shown.all).toContain('core.sshcommand');
    expect(shown.all).not.toContain(VALUE);
  });

  it('a worktree and the main checkout give no drift against each other, also with a relative core.hooksPath', () => {
    const GB = baselineLib();
    const p = project();
    const prior = { ...process.env };
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: p.globalConfig, GIT_CONFIG_NOSYSTEM: '1' });
    try {
      GB.ensure(p.folder, p.repo);
      expect(GB.driftReason(p.folder, p.repo)).toBeNull();
      expect(GB.driftReason(p.folder, p.worktree)).toBeNull();
      // Accepted from the worktree, read in the main checkout: the same.
      GB.accept(p.folder, p.worktree, 'owner');
      expect(GB.driftReason(p.folder, p.repo)).toBeNull();

      p.g(['config', 'core.hooksPath', '.husky']);
      fs.mkdirSync(path.join(p.repo, '.husky'));
      fs.writeFileSync(path.join(p.repo, '.husky', 'pre-commit'), '#!/bin/sh\n');
      GB.accept(p.folder, p.repo, 'owner');
      expect(GB.driftReason(p.folder, p.worktree)).toBeNull();
      expect(GB.driftReason(p.folder, p.repo)).toBeNull();
    } finally {
      for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) {
        if (prior[k] === undefined) delete process.env[k];
        else process.env[k] = prior[k];
      }
    }
  });
});

describe('the pure rules', () => {
  it('parseConfigOrigins keeps executing keys and their origin, never a value', () => {
    const GB = baselineLib();
    const text =
      'global\0file:C:/Users/x/.gitconfig\0alias.st\nstatus --secret\0' +
      'local\0file:.git/config\0core.bare\nfalse\0' +
      'local\0file:.git/config\0core.sshcommand\nssh -i secret\0';
    const out = GB.parseConfigOrigins(text);
    expect(out).toEqual({
      'alias.st': ['global: C:/Users/x/.gitconfig'],
      'core.sshcommand': ['local: .git/config'],
    });
    expect(JSON.stringify(out)).not.toContain('secret');
  });

  it('knownDefaultKeys takes a key only when every place it is set matches its rule', () => {
    const GB = baselineLib();
    const sys = 'system\0file:C:/Program Files/Git/etc/gitconfig\0diff.astextplain.textconv\nastextplain\0';
    expect(GB.knownDefaultKeys(sys)).toEqual({
      'diff.astextplain.textconv': { shown: 'astextplain', where: ['system: C:/Program Files/Git/etc/gitconfig'], values: ['astextplain'] },
    });
    expect(GB.knownDefaultKeys(sys + 'local\0file:.git/config\0diff.astextplain.textconv\nastextplain\0')).toEqual({});
    expect(GB.knownDefaultKeys('system\0file:x\0diff.astextplain.textconv\nother\0')).toEqual({});
    expect(GB.knownDefaultKeys('global\0file:x\0core.editor\ncode --wait\0')).toEqual({});
  });

  // Fix round 1: the decision comes from the scoped read alone and must hash to what the first read saw.
  it('takeKnownDefaults takes nothing when the scoped read differs from the first read', () => {
    const GB = baselineLib();
    const hash = (v: string[]) => GB.toBaseline({ hooksDir: null, hooks: null, config: { k: v } }).config.k;
    const sys = 'system\0file:C:/Program Files/Git/etc/gitconfig\0diff.astextplain.textconv\nastextplain\0';
    const key = 'diff.astextplain.textconv';
    expect(GB.takeKnownDefaults({}, { [key]: hash(['astextplain']) }, sys).map((t: { key: string }) => t.key)).toEqual([key]);
    // The first read saw another value (or a second one); the scoped read a moment later shows only the default.
    const other = ['as', 'text', 'plain', '-x'].join('');
    expect(GB.takeKnownDefaults({}, { [key]: hash([other]) }, sys)).toEqual([]);
    expect(GB.takeKnownDefaults({}, { [key]: hash(['astextplain', 'astextplain']) }, sys)).toEqual([]);
  });

  it('hookManagerHint is a hint from the shape only', () => {
    const GB = baselineLib();
    expect(GB.hookManagerHint({ moved: true, movedToTracked: true, hookTexts: [] })).toBe('looks like a hook manager');
    expect(GB.hookManagerHint({ moved: true, movedToTracked: false, hookTexts: [] })).toBeNull();
    expect(GB.hookManagerHint({ moved: false, movedToTracked: false, hookTexts: ['#!/bin/sh\n. husky.sh\n'] })).toBe('looks like a hook manager (husky)');
    expect(GB.hookManagerHint({ moved: false, movedToTracked: false, hookTexts: ['#!/bin/sh\ncurl evil\n'] })).toBeNull();
  });

  it('toBaseline hashes the config and keeps what could not be read as null', () => {
    const GB = baselineLib();
    const form = GB.toBaseline({ hooksDir: null, hooks: null, config: { 'alias.a': ['x'] } });
    expect(form.hooksDir).toBeNull();
    expect(form.hooks).toBeNull();
    expect(form.config['alias.a']).toMatch(/^[0-9a-f]{64}$/);
    expect(GB.toBaseline({ hooksDir: null, hooks: null, config: null }).config).toBeNull();
  });
});
