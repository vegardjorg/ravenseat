// pushGuardFailClosed.test.ts: hook-push-guard.mjs with a broken lib/pushGuard.js (a copy of the hook and lib/ in a
// temporary folder). An internal error must still stop a forced push or a branch delete (deny), and let everything
// else through as before (fails open). Two forms: the module does not load, and assess() throws. And the same when the
// client registry (lib/clients/index.js) does not load, or the registry and the hook reader (hookInput.js) both fail:
// failSafe never goes through the registry, and with no reader at all it reads tool_input.command itself (0w W2c).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { seedQueue } from './helpers/seedQueue';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

/**
 * A copy of the hook and lib/ (without tests), with lib/pushGuard.js replaced by `broken`, or, with `files`, each
 * given file under lib/ (path relative to lib/) replaced by its text.
 */
function brokenHook(broken: string | null, files: Record<string, string> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-failclosed-'));
  temporary.push(folder);
  const scripts = path.join(folder, 'scripts');
  fs.mkdirSync(scripts);
  fs.copyFileSync(path.join(ORCH, 'hook-push-guard.mjs'), path.join(scripts, 'hook-push-guard.mjs'));
  fs.cpSync(path.join(ORCH, 'lib'), path.join(scripts, 'lib'), {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}__tests__`),
  });
  fs.copyFileSync(path.join(scripts, 'lib', 'pushGuard.js'), path.join(scripts, 'lib', 'pushGuardReal.js'));
  if (broken !== null) fs.writeFileSync(path.join(scripts, 'lib', 'pushGuard.js'), broken);
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(scripts, 'lib', rel), text);
  const project = path.join(folder, 'project');
  const data = path.join(project, 'data');
  fs.mkdirSync(data, { recursive: true });
  seedQueue(data, { projects: {} });
  const configFile = path.join(project, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const env = { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: project, QUEUE_GIT: project };
  return (command: string, extra: Record<string, unknown> = {}) => {
    const r = spawnSync(process.execPath, [path.join(scripts, 'hook-push-guard.mjs')], {
      cwd: project,
      env,
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command }, cwd: project, ...extra }),
    });
    return { code: r.status, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null, error: r.stderr };
  };
}

describe.each([
  ['the module does not load', "throw new Error('broken on load');\n"],
  [
    'assess() throws',
    "const real = require('./pushGuardReal.js');\nmodule.exports = { ...real, assess() { throw new Error('broken in assess'); } };\n",
  ],
])('push guard with an internal error (%s)', (_name, broken) => {
  const hook = brokenHook(broken);

  it('denies a forced push, with the reason', () => {
    const r = hook('git push --force origin main');
    expect(r.code).toBe(0);
    expect(r.out?.permissionDecision).toBe('deny');
    expect(r.out?.permissionDecisionReason).toMatch(/internal error/);
    expect(r.error).toMatch(/push-guard: internal error/);
  });

  it('denies a branch delete', () => {
    expect(hook('git push origin --delete feature').out?.permissionDecision).toBe('deny');
  });

  // PUSHGUARD-LAZY-1: lib/pushGuard.js now loads on first use, inside decideShell; a disguised forced push still stops.
  it('denies a disguised forced push (git -c, an env prefix, after a read)', () => {
    expect(hook('git -c x=y push --force origin main').out?.permissionDecision).toBe('deny');
    expect(hook('FOO=1 git push -f origin main').out?.permissionDecision).toBe('deny');
    expect(hook('git status && git push origin +main').out?.permissionDecision).toBe('deny');
  });

  it('lets an ordinary command through (fails open)', () => {
    const r = hook('git status');
    expect(r.code).toBe(0);
    expect(r.out).toBeNull();
  });

  it('lets a plain push through (fails open)', () => {
    const r = hook('git push origin main');
    expect(r.code).toBe(0);
    expect(r.out).toBeNull();
  });
});

const NO_LOAD = "throw new Error('broken on load');\n";

describe.each([
  ['the client registry does not load', { 'clients/index.js': NO_LOAD }],
  ['the registry and the hook reader both fail', { 'clients/index.js': NO_LOAD, 'clients/claude/hookInput.js': NO_LOAD }],
])('push guard when %s', (_name, files) => {
  const hook = brokenHook(null, files);

  it('denies a forced push, with the reason', () => {
    const r = hook('git push --force origin main');
    expect(r.code).toBe(0);
    expect(r.out?.hookEventName).toBe('PreToolUse');
    expect(r.out?.permissionDecision).toBe('deny');
    expect(r.out?.permissionDecisionReason).toMatch(/^push-guard: .*internal error/);
    expect(r.error).toMatch(/push-guard: internal error/);
  });

  it('denies a branch delete', () => {
    expect(hook('git push origin --delete feature').out?.permissionDecision).toBe('deny');
  });

  it('lets an ordinary command and a plain push through (fails open)', () => {
    expect(hook('git status').out).toBeNull();
    expect(hook('git push origin main').out).toBeNull();
  });
});

// PUSHGUARD-LAZY-1: the modules the decision loads on first use (lib/awayMode.js and lib/approvalAsk.js, read for every
// shell line). A load error there is the same internal error as one at the top: the forced push and the disguised
// forced push are denied, with the reason, and nothing is let through silently in their place.
describe.each([['awayMode.js'], ['approvalAsk.js']])('push guard when the lazily loaded lib/%s does not load', (file) => {
  const hook = brokenHook(null, { [file]: NO_LOAD });

  it('denies a forced push and a disguised one, with the reason', () => {
    for (const line of ['git push --force origin main', 'git -c x=y push --force origin main', 'FOO=1 git push origin --delete feature']) {
      const r = hook(line);
      expect(r.code).toBe(0);
      expect(r.out?.permissionDecision).toBe('deny');
      expect(r.out?.permissionDecisionReason).toMatch(/internal error \(broken on load\)/);
    }
  });

  it('lets an ordinary command through (fails open, as for any internal error)', () => {
    expect(hook('git status').out).toBeNull();
  });
});

// KS-S38 (cicd-RV64, review L1/L2): lib/pushGuard.js is the module PUSHGUARD-LAZY-1 made lazy, and a queue agent is the
// payload the push rules are strictest for. With it broken, a track agent's forced push, disguised forced push and
// branch delete are still denied with the internal error reason.
describe('push guard when the lazily loaded lib/pushGuard.js does not load, for a track agent', () => {
  const hook = brokenHook(NO_LOAD);
  const TRACK = { agent_type: 'ravenseat:track', agent_id: 'a-track', tool_name: 'Bash' };

  it('denies a forced push, a disguised one and a branch delete, with the reason', () => {
    for (const line of ['git push --force origin main', 'git -c x=y push --force origin main', 'FOO=1 git push origin --delete feature']) {
      const r = hook(line, TRACK);
      expect(r.code).toBe(0);
      expect(r.out?.permissionDecision).toBe('deny');
      expect(r.out?.permissionDecisionReason).toMatch(/internal error \(broken on load\)/);
    }
  });
});
