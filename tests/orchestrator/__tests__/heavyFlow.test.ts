// =============================================================
// heavyFlow.test.ts: `ravenseat heavy -- <command>` and the PreToolUse hint, with real processes (roadmap 0s V10).
//
// Locks: heavy takes a machine queue slot, runs the command with the slot held (holder kind heavy, with the command and
// a heartbeat), gives the command's exit code back and frees the slot; the command gets QUEUE_GATE_QUEUE=off, so a gate
// inside it never waits for the slot its parent holds; with a slot held by a live process it waits and says so; with
// the queue off it just runs; a missing command is a usage error (exit 2). The hook: a track's bare `npm test` gets
// context pointing at the wrapper (warn, the default, the command runs), a deny with processGuard.heavyQueue deny,
// nothing with off, nothing for the main session, nothing for a line already wrapped, and nothing with the gate queue
// off. Every run has its own temp project and queue root, never the machine's real queue.
// TOKEN-16, --now: a targeted run with one failure (the installed vitest on a fixture test) prints the trimmed digest
// and keeps its exit code, and takes no slot (every slot of both lanes held by a live process, it still starts at
// once); --now on another line is refused with exit 2 and runs nothing. The pure rules: lib/__tests__/heavyNow.test.ts.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const HERE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(HERE, 'queue.mjs');
const HOOK = path.join(HERE, 'hook-push-guard.mjs');
const VITEST = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const { hiddenWindowsEnv } = require(path.join(HERE, 'lib', 'hideWindows.cjs'));

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function project(config: Record<string, unknown> = {}, queueOn = true) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-flow-')));
  temporary.push(folder);
  const data = path.join(folder, 'data');
  fs.mkdirSync(data);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
  const queueRoot = path.join(folder, 'gate-queue');
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: queueOn ? 'on' : 'off',
    QUEUE_GATE_QUEUE_DIR: queueRoot,
  };
  delete env.QUEUE_GIT;
  const heavy = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', ...args], { encoding: 'utf8', env, cwd: folder, timeout: 50_000, windowsHide: true });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  const hook = (command: string, agent: string | null = 'track') => {
    const payload = { tool_name: 'Bash', tool_input: { command }, cwd: folder, ...(agent ? { agent_type: agent, agent_id: 'a1' } : {}) };
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: folder, windowsHide: true });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput ?? {} : null;
  };
  return { folder, env, queueRoot, heavy, hook };
}

/** A node one-liner as a shell word (double quotes on both platforms; the script has none of its own). */
const nodeLine = (js: string) => `node -e "${js}"`;

describe('ravenseat heavy', () => {
  it('runs the command in a slot, gives its exit code back and frees the slot', () => {
    const p = project();
    const r = p.heavy('--', nodeLine('process.exit(3)'));
    expect(r.code).toBe(3);
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
  });

  it('holds the slot while the command runs, as kind heavy with the command and a heartbeat', () => {
    const p = project();
    const check =
      "const f=require('path').join(process.env.CHECK_DIR,'slot-0','holder.json');" +
      "const h=JSON.parse(require('fs').readFileSync(f,'utf8'));" +
      "process.exit(h.kind==='heavy'&&String(h.command).includes('node')&&h.staleSec>0&&process.env.QUEUE_GATE_QUEUE==='off'?0:6)";
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', '--', nodeLine(check)], {
      encoding: 'utf8',
      env: { ...p.env, CHECK_DIR: p.queueRoot },
      cwd: p.folder,
      timeout: 50_000,
      windowsHide: true,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  });

  it('waits for a slot held by a live process, says so, and runs once it is free', async () => {
    const p = project();
    const dir = path.join(p.queueRoot, 'slot-0');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify({ pid: process.pid, project: 'other', kind: 'full', started: new Date().toISOString(), beatSec: 30, staleSec: 300 }));
    const child = spawn(process.execPath, [QUEUE, 'heavy', '--', nodeLine('process.exit(0)')], { env: p.env, cwd: p.folder, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const done = new Promise<number | null>((resolve) => child.on('close', (c) => resolve(c)));
    const t0 = Date.now();
    while (!/GATE QUEUE: waiting/.test(out) && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 100));
    expect(out).toMatch(/GATE QUEUE: waiting/);
    expect(out).toMatch(/full gates of other/);
    fs.rmSync(dir, { recursive: true, force: true });
    expect(await done).toBe(0);
  }, 60_000);

  it('just runs the command when the gate queue is off', () => {
    const p = project({}, false);
    const r = p.heavy('--', nodeLine('process.exit(4)'));
    expect(r.code).toBe(4);
    expect(fs.existsSync(p.queueRoot)).toBe(false);
  });

  it('a child exiting 255 makes heavy exit 255 with its stderr shown (FR-27)', () => {
    const p = project();
    const r = p.heavy('--', nodeLine("process.stderr.write('child-said-no');process.exit(255)"));
    expect(r.code).toBe(255);
    expect(r.out).toContain('child-said-no');
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
  });

  it('several words starting with node run without a shell, so a long argument passes whole (FR-27)', () => {
    const p = project();
    const r = p.heavy('--', 'node', '-e', 'process.exit(process.argv[1].length===9000?7:8)', 'x'.repeat(9000));
    expect(r.code, r.out).toBe(7);
  });

  it.runIf(process.platform === 'win32')('a shell line over the cmd.exe limit is refused before it starts (FR-27)', () => {
    const p = project();
    const r = p.heavy('--', `echo ${'a.test.ts '.repeat(900)}`);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/8191/);
    expect(r.out).toMatch(/about 20 files/);
    expect(fs.existsSync(p.queueRoot)).toBe(false);
  });

  it('the command gets TEMP and TMP in a per-run folder that is gone after the run (FR-22)', () => {
    const p = project();
    const base = path.join(p.folder, 'tmp');
    fs.mkdirSync(base);
    for (const k of Object.keys(p.env)) if (['TEMP', 'TMP', 'TMPDIR'].includes(k.toUpperCase())) delete p.env[k];
    Object.assign(p.env, { TEMP: base, TMP: base, TMPDIR: base, SEEN: path.join(p.folder, 'seen.json') });
    const js = "require('fs').writeFileSync(process.env.SEEN,JSON.stringify([process.env.TEMP,process.env.TMP]))";
    const r = p.heavy('--', nodeLine(js));
    expect(r.code, r.out).toBe(0);
    const [temp, tmp] = JSON.parse(fs.readFileSync(path.join(p.folder, 'seen.json'), 'utf8'));
    expect(tmp).toBe(temp);
    expect(path.basename(temp)).toMatch(/^ravenseat-gate-run-/);
    expect(path.resolve(path.dirname(temp))).toBe(path.resolve(base));
    expect(fs.existsSync(temp)).toBe(false);
  });

  it('a missing command is a usage error', () => {
    const p = project();
    expect(p.heavy().code).toBe(2);
    expect(p.heavy('--').code).toBe(2);
  });
});

describe('the hook for heavy commands in a track', () => {
  it('warn (the default): context pointing at the wrapper, no decision', () => {
    const out = project().hook('npm test');
    expect(out?.permissionDecision).toBeUndefined();
    expect(out?.additionalContext).toMatch(/heavy -- npm test/);
  });

  it('deny with processGuard.heavyQueue deny, with the command to run instead', () => {
    const out = project({ processGuard: { heavyQueue: 'deny' } }).hook('npx vitest run');
    expect(out?.permissionDecision).toBe('deny');
    expect(out?.permissionDecisionReason).toMatch(/heavy -- npx vitest run/);
  });

  it('nothing with off, for the main session, for a wrapped line, or with the gate queue off', () => {
    expect(project({ processGuard: { heavyQueue: 'off' } }).hook('npm test')).toBe(null);
    expect(project().hook('npm test', null)).toBe(null);
    expect(project().hook('ravenseat heavy -- npm test')).toBe(null);
    expect(project({ gateQueue: { enabled: false } }, false).hook('npm test')).toBe(null);
  });
});

/** TOKEN-16: a temp project whose every slot (normal and fast lane) is held by this live process. */
function nowProject() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-now-')));
  temporary.push(folder);
  const data = path.join(folder, 'data');
  fs.mkdirSync(data);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const queueRoot = path.join(folder, 'gate-queue');
  // Every slot of both lanes is held by this live process: a run that took a slot would wait.
  const holder = { pid: process.pid, project: 'other', kind: 'full', started: new Date().toISOString(), beatSec: 30, staleSec: 300 };
  for (const dir of [path.join(queueRoot, 'slot-0'), path.join(queueRoot, 'fast', 'slot-0')]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify(holder));
  }
  // The child vitest must not think it runs inside this vitest; NO_COLOR is removed so the colours of a real run stay.
  // NODE_OPTIONS keeps only the hide preload (TEST-WINHIDE-GAPS-1): the temp vitest.config.mjs below does not add it,
  // so without it the nested vitest and its workers opened console windows on Windows.
  const { NO_COLOR: _noColor, ...base } = process.env;
  const env: Record<string, string | undefined> = {
    ...base,
    FORCE_COLOR: '1', CI: '', VITEST: '', VITEST_MODE: '', VITEST_POOL_ID: '', VITEST_WORKER_ID: '',
    NODE_OPTIONS: hiddenWindowsEnv({ RAVENSEAT_HIDE_WINDOWS: process.env.RAVENSEAT_HIDE_WINDOWS }, process.platform).NODE_OPTIONS ?? '',
    QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queueRoot,
  };
  delete env.QUEUE_GIT;
  const heavy = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', ...args], { encoding: 'utf8', env, cwd: folder, timeout: 90_000, windowsHide: true });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  return { folder, queueRoot, heavy };
}

describe('ravenseat heavy --now (TOKEN-16)', () => {
  it('a targeted run with one failure prints the trimmed digest, keeps exit 1 and takes no slot', () => {
    const p = nowProject();
    const passing = Array.from({ length: 20 }, (_, i) => `  it('passes ${i}', () => { expect(${i}).toBe(${i}); });`);
    fs.writeFileSync(
      path.join(p.folder, 'one.test.js'),
      ["describe('math', () => {", ...passing, "  it('adds wrong', () => { expect(2 + 2).toBe(5); });", '});', ''].join('\n'),
    );
    // Globals through a config file: --globals is not on isTargetedRun's flag allow list (sec M1), so on the line it
    // would make --now refuse the run (exit 2). The config needs no import, so the temp folder needs no node_modules.
    fs.writeFileSync(path.join(p.folder, 'vitest.config.mjs'), 'export default { test: { globals: true } };\n');
    const t0 = Date.now();
    const r = p.heavy('--now', '--', 'node', VITEST, 'run', 'one.test.js');
    expect(r.code).toBe(1);
    expect(r.err).toContain('DIRECT RUN (--now): a targeted run');
    expect(r.err).not.toMatch(/GATE QUEUE: waiting|FAST LANE/);
    expect(r.out).toContain('FAIL  one.test.js > math > adds wrong');
    expect(r.out).toContain('expected 4 to be 5');
    expect(r.out).toMatch(/ravenseat heavy: command exit 1; .*1 failed \| 20 passed \(21\).*full log: /);
    expect(r.out).not.toContain('passes 3');
    expect(r.out).not.toMatch(/\u001b\[/);
    // The holders are untouched and no other slot was made.
    expect(fs.readdirSync(p.queueRoot).sort()).toEqual(['fast', 'slot-0']);
    expect(fs.readdirSync(path.join(p.queueRoot, 'fast'))).toEqual(['slot-0']);
    expect(JSON.parse(fs.readFileSync(path.join(p.queueRoot, 'slot-0', 'holder.json'), 'utf8')).project).toBe('other');
    expect(Date.now() - t0).toBeLessThan(80_000);
  }, 100_000);

  it('--now on a line that is not a targeted run is refused with exit 2 and runs nothing', () => {
    const p = nowProject();
    const marker = path.join(p.folder, 'ran.txt');
    const r = p.heavy('--now', '--', 'node', '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/ravenseat heavy --now: only a targeted vitest run .* nothing ran/);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
