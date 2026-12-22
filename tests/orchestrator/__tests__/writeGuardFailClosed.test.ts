// writeGuardFailClosed.test.ts (HOOK-FAILCLOSED-1 a, c): the write guard and the read guard fail CLOSED when their own
// decision breaks. Claude Code runs a call on any hook exit but 2 or a JSON deny, so a guard that swallowed an error
// (main().catch(() => undefined)) let every write or private read through on a bug in itself. Each case runs a copy of
// the hook and lib/ in a temporary folder with one module broken: stdin that does not parse, a rule module that throws
// on load, a rule that throws when called. guards.onHookFailure "allow" keeps the owner's choice for the write guard (no
// answer); the read guard denies under allow too (SEC-EASE-3A). The read guard stays open for the main session and after its privatePaths decision.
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

type Run = { code: number | null; out: any; stderr: string };

/**
 * The child's env (HE-1, redteam/hermeticEnv.test.ts): the parent's, without GIT_*, HOME and RAVENSEAT_*, so the hook
 * never reads the developer's repo, home or track; then `set` on top.
 */
function hermeticEnv(set: Record<string, string>): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete e[k];
  return { ...e, ...set };
}

/**
 * A copy of `hook` and lib/ (without tests) in a temporary project; `files` replaces each named file under lib/ (or
 * the hook's own folder with a `../` prefix) by its text. `config` is the project's queue.config.json. Returns a runner
 * that feeds the hook a raw stdin string.
 */
// SEC-EASE-3 (owner 17.12): the shipped default is allow, so the fail-closed cases pin block.
function hookCopy(hook: string, files: Record<string, string> = {}, config: object = { baseBranch: 'main', guards: { onHookFailure: 'block' } }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-failclosed-'));
  temporary.push(folder);
  const scripts = path.join(folder, 'scripts');
  fs.mkdirSync(scripts);
  fs.copyFileSync(path.join(ORCH, hook), path.join(scripts, hook));
  fs.copyFileSync(path.join(ORCH, 'readHint.js'), path.join(scripts, 'readHint.js'));
  fs.cpSync(path.join(ORCH, 'lib'), path.join(scripts, 'lib'), {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}__tests__`),
  });
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(scripts, 'lib', rel);
    if (fs.existsSync(file)) fs.copyFileSync(file, file.replace(/\.js$/, 'Real.js'));
    fs.writeFileSync(file, text);
  }
  const project = path.join(folder, 'project');
  const data = path.join(project, 'data');
  fs.mkdirSync(data, { recursive: true });
  seedQueue(data, { projects: {} });
  const configFile = path.join(project, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify(config));
  fs.writeFileSync(path.join(project, 'small.txt'), 'one line\n');
  const env = hermeticEnv({
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: project,
    QUEUE_GIT: project,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    READ_HINT_STATE: path.join(folder, 'hint'),
  });
  const run = (stdin: string): Run => {
    const r = spawnSync(process.execPath, [path.join(scripts, hook)], { cwd: project, env, encoding: 'utf8', input: stdin });
    return { code: r.status, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null, stderr: r.stderr };
  };
  return { run, project };
}

const THROW_ON_LOAD = "throw new Error('broken on load');\n";
const writePayload = (project: string, agent = true) =>
  JSON.stringify({
    ...(agent ? { agent_type: 'track', agent_id: 'a-failclosed' } : {}),
    tool_name: 'Write',
    tool_input: { file_path: path.join(project, 'notes.txt'), content: 'x' },
    cwd: project,
  });
const readPayload = (project: string, agent = true) =>
  JSON.stringify({
    ...(agent ? { agent_type: 'track', agent_id: 'a-failclosed' } : {}),
    tool_name: 'Read',
    tool_input: { file_path: path.join(project, 'small.txt') },
    cwd: project,
  });

function expectInternalDeny(r: Run, guard: string) {
  expect(r.code).toBe(0);
  expect(r.out?.permissionDecision).toBe('deny');
  expect(r.out?.permissionDecisionReason).toMatch(new RegExp(`${guard}.*internal error`));
  // One reason line, and never the error's message (it can hold a path).
  expect(r.out?.permissionDecisionReason).not.toMatch(/broken/);
  expect(r.out?.permissionDecisionReason).not.toMatch(/\n/);
}

describe('write guard: an internal error while deciding is a deny', () => {
  it('an intact copy lets a plain write through (the cases below are not a guard that always denies)', () => {
    const { run, project } = hookCopy('hook-write-guard.mjs');
    expect(run(writePayload(project)).out?.permissionDecision).not.toBe('deny');
  });

  it('stdin that does not parse', () => {
    const { run } = hookCopy('hook-write-guard.mjs');
    expectInternalDeny(run('{"agent_type":"track",'), 'write guard');
  });

  it('the rule module throws on load', () => {
    const { run, project } = hookCopy('hook-write-guard.mjs', { 'writeGuard.js': THROW_ON_LOAD });
    expectInternalDeny(run(writePayload(project)), 'write guard');
  });

  it('a rule throws when called (agent and main session)', () => {
    const broken =
      "const real = require('./writeGuardReal.js');\nmodule.exports = { ...real, targetPath() { throw new TypeError('broken rule'); } };\n";
    const { run, project } = hookCopy('hook-write-guard.mjs', { 'writeGuard.js': broken });
    expectInternalDeny(run(writePayload(project)), 'write guard');
    expectInternalDeny(run(writePayload(project, false)), 'write guard');
  });

  it('guards.onHookFailure "allow": no answer, the write runs', () => {
    const { run, project } = hookCopy('hook-write-guard.mjs', { 'writeGuard.js': THROW_ON_LOAD }, { baseBranch: 'main', guards: { onHookFailure: 'allow' } });
    const r = run(writePayload(project));
    expect(r.code).toBe(0);
    expect(r.out).toBeNull();
  });
});

describe('read guard: an internal error before the privatePaths decision is a deny', () => {
  it('an intact copy lets a small read through', () => {
    const { run, project } = hookCopy('hook-read-guard.mjs');
    expect(run(readPayload(project)).out?.permissionDecision).not.toBe('deny');
  });

  it('stdin that does not parse', () => {
    const { run } = hookCopy('hook-read-guard.mjs');
    expectInternalDeny(run('{"agent_type":"track",'), 'read-guard');
  });

  it('the privatePaths rule throws (on load and when called)', () => {
    const onLoad = hookCopy('hook-read-guard.mjs', { 'privatePaths.js': THROW_ON_LOAD });
    expectInternalDeny(onLoad.run(readPayload(onLoad.project)), 'read-guard');
    const broken =
      "const real = require('./privatePathsReal.js');\nmodule.exports = { ...real, readDenied() { throw new TypeError('broken rule'); } };\n";
    const inCall = hookCopy('hook-read-guard.mjs', { 'privatePaths.js': broken });
    expectInternalDeny(inCall.run(readPayload(inCall.project)), 'read-guard');
  });

  it('the main session is never stopped, and the read-hygiene rules after privatePaths stay open', () => {
    const main = hookCopy('hook-read-guard.mjs', { 'privatePaths.js': THROW_ON_LOAD });
    expect(main.run(readPayload(main.project, false)).out).toBeNull();
    const broken =
      "const real = require('./trackGuardReal.js');\nmodule.exports = { ...real, assessReading() { throw new TypeError('broken rule'); } };\n";
    const after = hookCopy('hook-read-guard.mjs', { 'trackGuard.js': broken });
    expect(after.run(readPayload(after.project)).out).toBeNull();
  });

  // SEC-EASE-3A (KS-S56, RV92 L1 of reviewer-tests#3): the timer runs the real guard under block and under allow; the
  // read guard fails closed whatever guards.onHookFailure says.
  it.each(['block', 'allow'])('(c) a read guard too slow to decide denies instead of letting the read run (onHookFailure %s)', async (onHookFailure) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-failclosed-slow-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    seedQueue(data, { projects: {} });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', guards: { onHookFailure } }));
    const env = hermeticEnv({ QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: root, QUEUE_GIT: root, READ_GUARD_BUDGET_MS: '300' });
    const { spawn } = await import('node:child_process');
    const out = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [path.join(ORCH, 'hook-read-guard.mjs')], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'] });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      // Half a payload and no end: a stalled pipe or a machine under load.
      child.stdin.write('{"agent_type":"track","tool_name":"Read",');
      const stop = setTimeout(() => child.kill(), 20000);
      child.on('exit', () => {
        clearTimeout(stop);
        resolve(text);
      });
    });
    const answer = JSON.parse(out).hookSpecificOutput;
    expect(answer.permissionDecision).toBe('deny');
    expect(answer.permissionDecisionReason).toMatch(/did not finish/);
  });

  // SEC-EASE-3A (owner 17.12): the read guard fails closed under allow too (decideFailed checks FAIL_CLOSED). Before
  // KS-S56 this case still expected "no answer, the read runs", the behaviour SEC-EASE-3A removed.
  it('guards.onHookFailure "allow": the read guard still denies (fail closed whatever the setting)', () => {
    const { run, project } = hookCopy('hook-read-guard.mjs', { 'privatePaths.js': THROW_ON_LOAD }, { baseBranch: 'main', guards: { onHookFailure: 'allow' } });
    expectInternalDeny(run(readPayload(project)), 'read-guard');
  });
});

// HOOK-FAILCLOSED-1 review M1: setup --settings removes every rule recorded in <dataFolder>/permissions-deny-managed.json
// that it no longer ships (setup.mjs mergeDeny), so a forged record would make it remove the owner's own deny rule. The
// record is a protected state file like permissions-managed.json.
describe('the deny-rule record is a protected state file', () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const WG = require('../../../plugin/scripts/orchestrator/lib/writeGuard.js') as {
    assessWrite: (x: { agentType: string | null; filePath: string; folder: string; guardedTypes?: Set<string>; platform?: string }) => { reason: string } | null;
  };
  const FOLDER = path.resolve(os.tmpdir(), 'ravenseat-wg-deny', 'q');
  const types = new Set(['reviewer']);
  const at = (f: string) => path.join(FOLDER, f);

  it('denies a queue agent the record and its temporary file; lets the orchestrator and look-alikes through', () => {
    for (const agentType of ['track', 'ravenseat:track', 'track-d', 'ravenseat:reviewer']) {
      expect(WG.assessWrite({ agentType, filePath: at('permissions-deny-managed.json'), folder: FOLDER, guardedTypes: types })?.reason).toMatch(/deny rules/);
      expect(WG.assessWrite({ agentType, filePath: at('permissions-deny-managed.json.3.tmp'), folder: FOLDER, guardedTypes: types })).not.toBeNull();
      expect(WG.assessWrite({ agentType, filePath: at('PERMISSIONS-DENY-MANAGED.json'), folder: FOLDER, guardedTypes: types, platform: 'win32' })).not.toBeNull();
    }
    expect(WG.assessWrite({ agentType: null, filePath: at('permissions-deny-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join(os.tmpdir(), 'app', 'permissions-deny-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
    expect(WG.assessWrite({ agentType: 'track', filePath: at('my-permissions-deny-managed.json'), folder: FOLDER, guardedTypes: types })).toBeNull();
  });
});
