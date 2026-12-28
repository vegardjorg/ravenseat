// =============================================================
// queueGuidance.test.ts: `ravenseat guidance` and what it reaches, through real queue.mjs and hook processes against a temporary
// repo: the doctor lines, the push question, push-check, and base gate off giving no FAIL.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const SCRIPTS = path.join(ROOT, 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}, 60_000);

function project(config: Record<string, unknown> = {}) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gd-')));
  temporary.push(folder);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@firm.no', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a\n');
  g('add', '--', 'a.txt');
  g('commit', '-q', '-m', 'start');
  const data = path.join(folder, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
  const env = { ...process.env, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: folder, QUEUE_SECRET_SCANNER: 'builtin' };
  const ravenseat = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { cwd: folder, env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  const hook = (command: string) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-push-guard.mjs')], {
      cwd: folder,
      env,
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command }, cwd: folder }),
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  const pushCheck = () => spawnSync(process.execPath, [path.join(SCRIPTS, 'push-check.mjs')], { cwd: folder, env, encoding: 'utf8' }).stdout;
  // A bare origin and one unpushed commit: push-check has something to compare with.
  const origin = () => {
    const bare = path.join(folder, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    g('remote', 'add', 'origin', bare);
    g('push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(folder, 'b.txt'), 'b\n');
    g('add', '--', 'b.txt');
    g('commit', '-q', '-m', 'more');
  };
  return { ravenseat, hook, pushCheck, g, origin, folder };
}

describe('ravenseat guidance', () => {
  it('switches, stores and refuses anything else', () => {
    const p = project();
    expect(p.ravenseat('guidance').out).toContain('Guidance: guided');
    expect(p.ravenseat('guidance', 'quiet').out).toContain('Guidance: quiet');
    expect(p.ravenseat('guidance').out).toContain('Guidance: quiet');
    expect(p.ravenseat('guidance', 'guided').out).toContain('Guidance: guided');
    expect(p.ravenseat('guidance', 'odd').code).toBe(1);
  });

  it('stops the advice in doctor, the push question and push-check, and the secret scan still asks', () => {
    const p = project();
    p.origin();
    expect(p.pushCheck()).toContain('Controls:');
    expect(p.ravenseat('doctor').out).toContain('no CI config found');
    expect(p.hook('git push origin main')?.permissionDecisionReason).toContain('with no gates');
    p.ravenseat('guidance', 'quiet');
    const doctor = p.ravenseat('doctor').out;
    expect(doctor).not.toContain('no CI config found');
    expect(doctor).toContain('guidance is quiet');
    const answer = p.hook('git push origin main');
    expect(answer?.permissionDecisionReason ?? '').not.toContain('with no gates');
    expect(p.pushCheck()).not.toContain('Controls:');
    // Not the secret scan: a key on the branch still asks, with the guidance quiet.
    fs.writeFileSync(path.join(p.folder, 'k.txt'), `${['AKIA', 'IOSFODNN7ABCDEFG'].join('')}\n`);
    p.g('add', '--', 'k.txt');
    p.g('commit', '-q', '-m', 'key');
    const secret = p.hook('git push origin main');
    expect(secret?.permissionDecision).toBe('ask');
    expect(secret?.permissionDecisionReason).toContain('k.txt');
  });

});

describe('ravenseat controls dismiss', () => {
  const GATE = { gates: { quick: ['node -e "process.exit(0)"'] } };
  const reason = (p: ReturnType<typeof project>) => p.hook('git push origin main')?.permissionDecisionReason ?? '';

  it('no CI config with gates there: no push asks about it, push-check says it, and a dismissal makes that one quiet line', () => {
    const p = project(GATE);
    p.origin();
    expect(reason(p)).toMatch(/push\.mode is owner/);
    expect(reason(p)).not.toContain('no CI config');
    // CLIENT-RESTS-1: the command comes before the slash command, which only Claude Code has.
    expect(p.pushCheck()).toMatch(/^Controls: no CI config, so nothing automatic checks this push\. .* kickstart shows the next check to add, .*\(in Claude Code: \/ravenseat:kickstart\)\.$/m);
    const status = p.ravenseat('controls').out;
    expect(status).toContain('A push does not ask about it');
    expect(status).toMatch(/ kickstart shows the next check to add, .*\(in Claude Code: \/ravenseat:kickstart\)\./);
    const d = p.ravenseat('controls', 'dismiss');
    expect(d.code).toBe(0);
    expect(d.out).toContain('no CI config');
    expect(d.out).toContain('ravenseat controls restore');
    // push-check keeps the fact as one quiet line, doctor names the dismissal once.
    expect(p.pushCheck()).toContain('Controls: no CI config (dismissed for this project; undo: ravenseat controls restore).');
    const doctor = p.ravenseat('doctor').out;
    expect(doctor).toContain('no CI config found');
    expect(doctor.split('dismissed for this project').length - 1).toBe(1);
    expect(p.ravenseat('controls').out).toContain('dismissed for this project');
    // The undo.
    expect(p.ravenseat('controls', 'restore').code).toBe(0);
    expect(p.pushCheck()).toContain('so nothing automatic checks this push');
  });

  it('asks when the gates go missing after a dismissal without them; a dismissal of that stops it, and the undo brings it back', () => {
    const p = project(GATE);
    p.origin();
    p.ravenseat('controls', 'dismiss');
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
    expect(reason(p)).toContain('with no gates');
    expect(reason(p)).toContain('ravenseat controls dismiss');
    expect(p.pushCheck()).toContain('Controls: no CI config, no gates, so nothing automatic checks this push');
    p.ravenseat('controls', 'dismiss');
    expect(reason(p)).not.toContain('with no gates');
    p.ravenseat('controls', 'restore');
    expect(reason(p)).toContain('with no gates');
  });

  it('has nothing to dismiss with both controls there, and refuses anything else', () => {
    const p = project(GATE);
    fs.mkdirSync(path.join(p.folder, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(p.folder, '.github', 'workflows', 'ci.yml'), 'on: push\n');
    const d = p.ravenseat('controls', 'dismiss');
    expect(d.code).toBe(0);
    expect(d.out).toContain('Nothing is missing');
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'data', 'queue.json'), 'utf8')).controlsDismissed).toBeUndefined();
    expect(p.ravenseat('controls', 'odd').code).toBe(1);
  });
});

describe('fixes around the switches', () => {
  it('baseGate.enabled: false is valid in doctor', () => {
    const r = project({ baseGate: { enabled: false } }).ravenseat('doctor');
    expect(r.out).not.toMatch(/config .*baseGate\.enabled/);
    expect(r.out).not.toMatch(/FAIL\s+config/);
    // Valid, but a weakened guard: the doctor row settings names it (step 7).
    expect(r.out).toMatch(/WARN\s+settings\s+1 guard\(s\) weaker than the default: baseGate\.enabled off/);
  });

  it('a wrong type there is still a fault', () => {
    expect(project({ baseGate: { enabled: 5 } }).ravenseat('doctor').out).toContain('baseGate.enabled');
  });

  it('push-check respects push.controlsWarning', () => {
    const on = project();
    on.origin();
    expect(on.pushCheck()).toContain('Controls:');
    const off = project({ push: { controlsWarning: false } });
    off.origin();
    const text = off.pushCheck();
    expect(text).toContain('main');
    expect(text).not.toContain('Controls:');
  });

  it('ravenseat settings push.controlsWarning names the dismiss command', () => {
    const r = project().ravenseat('settings', 'push.controlsWarning');
    expect(r.code).toBe(0);
    expect(r.out).toContain('ravenseat controls dismiss');
  });

  it('push.allowBranches lets the main session push that branch, and only that', () => {
    const p = project({ push: { allowBranches: ['feat/*'] } });
    p.g('switch', '-q', '-c', 'feat/x');
    expect(p.hook('git push -u origin feat/x')).toBeNull();
    expect(p.hook('git push origin other')?.permissionDecision).toBe('deny');
  });
});
