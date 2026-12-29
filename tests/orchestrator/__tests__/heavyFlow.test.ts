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
// HEAVY-WAIT-SLICES-1: from a track's worktree `ravenseat heavy` waits in slices (lib/waitMode.js): see that describe.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { copyRepo, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { cleanEnv } from './helpers/runNode';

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

  it('REDTEAM-RETRY-1: its output is a sign of life while it runs, in the slot and on the output file of its wait-mode run', () => {
    const p = project();
    const out = path.join(p.folder, 'heavy-abc.out');
    fs.writeFileSync(out, '');
    fs.utimesSync(out, 1_700_000_000, 1_700_000_000);
    const script = path.join(p.folder, 'work.js');
    fs.writeFileSync(
      script,
      `const fs = require('fs');
console.log('one file done');
const end = Date.now() + 20000;
const look = () => {
  let p = {};
  try { p = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(p.queueRoot, 'slot-0', 'progress.json'))}, 'utf8')); } catch {}
  if (p.outputAt && fs.statSync(${JSON.stringify(out)}).mtimeMs > 1700000001000) process.exit(0);
  if (Date.now() > end) { console.log('no sign of life: ' + JSON.stringify(p)); process.exit(6); }
  console.log('.');
  setTimeout(look, 500);
};
look();
`,
    );
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', '--', 'node', script], {
      encoding: 'utf8',
      env: { ...p.env, RAVENSEAT_WAIT_CREDIT: path.join(p.folder, 'heavy-abc.wait') },
      cwd: p.folder,
      timeout: 50_000,
      windowsHide: true,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(fs.existsSync(path.join(p.queueRoot, 'slot-0'))).toBe(false);
  });

  it('WT-BUSY-1: its row has the cwd and the worktrees of the whole command, so a long command from the main checkout keeps the folder it names', () => {
    const p = project();
    const copy = path.join(p.folder, 'row.json');
    const wt = path.join(p.folder, '.claude', 'worktrees', 'agent-abc123');
    const js = "const e=process.env;require('fs').copyFileSync(require('path').join(e.CHECK_DIR,'slot-0','holder.json'),e.ROW_COPY)";
    const files = Array.from({ length: 8 }, (_, i) => `tests/a-long-folder-name/file-${i}.test.ts`).join(' ');
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', '--', `${nodeLine(js)} -- ${files} --root ${wt}`], {
      encoding: 'utf8',
      env: { ...p.env, CHECK_DIR: p.queueRoot, ROW_COPY: copy },
      cwd: p.folder,
      timeout: 50_000,
      windowsHide: true,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const row = JSON.parse(fs.readFileSync(copy, 'utf8'));
    expect(fs.realpathSync.native(row.cwd)).toBe(fs.realpathSync.native(p.folder));
    expect(row.command).not.toContain('worktrees');
    expect(row.worktrees).toEqual([path.join('.claude', 'worktrees', 'agent-abc123')]);
    const { busyRun } = require(path.join(HERE, 'lib', 'tidy.js'));
    expect(busyRun(wt, { cfg: {}, rows: [row] })).toMatch(/a live heavy run/);
    expect(busyRun(`${wt}4`, { cfg: {}, rows: [row] })).toBeNull();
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
    // SCAN-RUN-1: heavy gives its wait no deadline, so it does not name one.
    expect(out).toContain('The wait has no time limit of its own');
    expect(out).not.toContain('gateQueue.maxWaitMin');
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
    // HEAVY-WAIT-SLICES-1: a track may run the RUNNING line's Next command.
    expect(project().hook('ravenseat heavy --wait heavy-mbx1k2a3f9c1')).toBe(null);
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
    QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queueRoot, QUEUE_GATE_BEAT_MS: '200',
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
    // The holders are untouched and no other slot was made; its own row is gone with the run (SMALL8-REST-1).
    expect(fs.readdirSync(p.queueRoot).sort()).toEqual(['fast', 'now', 'slot-0']);
    expect(fs.readdirSync(path.join(p.queueRoot, 'now', 'waiting'))).toEqual([]);
    expect(fs.readdirSync(path.join(p.queueRoot, 'fast'))).toEqual(['slot-0']);
    expect(JSON.parse(fs.readFileSync(path.join(p.queueRoot, 'slot-0', 'holder.json'), 'utf8')).project).toBe('other');
    expect(Date.now() - t0).toBeLessThan(80_000);
  }, 100_000);

  it('general-RV39: a row in nowRoot is one busyRun reads, from either lane, and no lane counts it', () => {
    const T = require(path.join(HERE, 'lib', 'tidy.js'));
    const GQ = require(path.join(HERE, 'lib', 'gateQueue.js'));
    const p = nowProject();
    const wt = path.join(p.folder, '.claude', 'worktrees', 'agent-abc123');
    const env = { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: p.queueRoot };
    const roots = [{}, { QUEUE_GATE_LANE: 'fast' }].map((lane) => T.nowRoot(GQ.setupFrom({}, { ...env, ...lane })));
    expect(roots).toEqual([path.join(p.queueRoot, 'now'), path.join(p.queueRoot, 'now')]);
    // busyRun skips the row of its own process, so the row is the parent's, which lives as long as this test.
    GQ.joinLine(roots[0], { pid: process.ppid, kind: 'heavy --now', cwd: wt, arrived: new Date().toISOString() });
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      expect(T.busyRun(wt, { cfg: {} })).toMatch(/a live heavy --now run/);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    for (const lane of GQ.laneRoots(GQ.setupFrom({}, env))) expect(GQ.readLine(lane.root, { prune: false })).toEqual([]);
  });

  it('SMALL8-REST-1: while it runs, the cleanup keeps the folder it works in or names; a dead or unreadable row keeps nothing', () => {
    const p = nowProject();
    const wt = path.join(p.folder, '.claude', 'worktrees', 'agent-abc123');
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(p.folder, 'vitest.config.mjs'), 'export default { test: { globals: true } };\n');
    // Asked from inside the run, as the cleanup of another process would: lib/tidy.js reads the rows from the files.
    const seen = path.join(p.folder, 'seen.json');
    const waiting = path.join(p.queueRoot, 'now', 'waiting');
    fs.mkdirSync(waiting, { recursive: true });
    const gone = spawnSync(process.execPath, ['-e', ''], { env: cleanEnv({}), windowsHide: true }).pid;
    const dead = path.join(waiting, `${gone}-1.json`);
    fs.writeFileSync(dead, JSON.stringify({ pid: gone, kind: 'heavy --now', cwd: `${wt}4`, worktrees: [`${wt}4`] }));
    fs.writeFileSync(path.join(waiting, '1-2.json'), '{ "pid": ');
    // The dead row is put back before the question, so the reader is asked about one too. Then the run's own row is made
    // old: only its heartbeat (200 ms here) makes it new again.
    const ask =
      `const fs = require('fs'); const dir = ${JSON.stringify(waiting)}; const rows = fs.readdirSync(dir);` +
      `fs.writeFileSync(${JSON.stringify(dead)}, ${JSON.stringify(fs.readFileSync(dead, 'utf8'))});` +
      `const T = require(${JSON.stringify(path.join(HERE, 'lib', 'tidy.js'))}); const cfg = { projectName: 'x' };` +
      `process.env.QUEUE_GATE_QUEUE = 'on';` +
      `const busy = [${JSON.stringify(wt)}, ${JSON.stringify(p.folder)}, ${JSON.stringify(`${wt}4`)}].map((f) => T.busyRun(f, { cfg }));` +
      `const own = dir + '/' + rows.find((n) => n !== '1-2.json' && n !== ${JSON.stringify(path.basename(dead))});` +
      `fs.utimesSync(own, 1, 1); const end = Date.now() + 10000;` +
      `while (fs.statSync(own).mtimeMs < 5000 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));` +
      `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ rows, busy, beats: fs.statSync(own).mtimeMs >= 5000 }));`;
    const test = path.join(wt, 'one.test.js');
    fs.writeFileSync(test, `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nit('asks', async () => { ${ask} }, 30000);\n`);
    const r = p.heavy('--now', '--', 'node', VITEST, 'run', '.claude/worktrees/agent-abc123/one.test.js');
    expect(r.code, r.out + r.err).toBe(0);
    const { rows, busy: [named, cwd, other], beats } = JSON.parse(fs.readFileSync(seen, 'utf8'));
    expect(named).toMatch(/a live heavy --now run \(pid \d+\) still uses it/);
    expect(cwd).toMatch(/a live heavy --now run/);
    expect(other).toBeNull();
    expect(beats, 'the heartbeat of the row').toBe(true);
    // The start took away the row of the killed run, never one it cannot read; its own row is gone with the run.
    expect(rows).not.toContain(path.basename(dead));
    expect(rows).toHaveLength(2);
    expect(fs.readdirSync(waiting).sort()).toEqual(['1-2.json', path.basename(dead)].sort());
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

// SCAN-RUN-1: the time-out ended only the shell, and the command under it ran on.
// SCAN-RUN-1 fix round 1: the detached runner's own timer is what ends a run at its cap. The pure rules: lib/__tests__/waitRunner.test.ts.
describe('the detached runner at its cap (lib/waitRunner.js)', () => {
  const HOUR = 3_600_000;
  /** The real runner with a cap of 1 s on a command that ends by itself after 4 s; gives its done file. */
  async function run({ gap = false, woke = false }) {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-flow-runner-'));
    temporary.push(data);
    const folder = path.join(data, 'runs');
    fs.mkdirSync(folder);
    // Proven sleep that covers the whole run, so no time of it counts.
    const start = Date.now() - HOUR;
    if (gap) fs.writeFileSync(path.join(data, 'stuck-sweep.json'), JSON.stringify({ sleep_gaps: [{ start, end: start + 2 * HOUR }], sleep_seen_at: new Date().toISOString() }));
    // The clock of a machine that slept an hour from 0.5 s into the run, with nothing in its log yet.
    const clock = path.join(data, 'clock.cjs');
    fs.writeFileSync(clock, `const now = Date.now, t0 = now(); Date.now = () => now() + (now() - t0 > 500 ? ${HOUR} : 0);\n`);
    const job = path.join(data, 'job.cjs');
    fs.writeFileSync(job, 'setTimeout(() => process.exit(0), 4000);\n');
    const done = path.join(folder, 'r.done.json');
    const args = [path.join(HERE, 'lib', 'waitRunner.js'), done, path.join(folder, 'r.pid'), '1', '-', 'r', '--', job];
    const child = spawn(process.execPath, [...(woke ? ['-r', clock] : []), ...args], { cwd: data, env: cleanEnv({ QUEUE_FOLDER: data }), stdio: 'ignore', windowsHide: true });
    await new Promise((resolve) => child.on('close', resolve));
    return JSON.parse(fs.readFileSync(done, 'utf8'));
  }

  it('goes on past the cap for proven sleep, and right after a wake; without either it ends the run', async () => {
    const [slept, woke, awake] = await Promise.all([run({ gap: true }), run({ woke: true }), run({})]);
    expect(slept).toEqual({ exit: 0, endedAt: expect.any(String) });
    expect(woke).toEqual({ exit: 0, endedAt: expect.any(String) });
    expect(awake).toMatchObject({ exit: 1, timedOut: true });
  }, 60_000);
});

describe('ravenseat prepush at its time limit', () => {
  it('ends the whole process tree, and records the run red', async () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-tree-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo, { branch: 'main', files: { 'a.txt': 'a\n' }, message: 'start' });
    const alive = path.join(folder, 'alive.txt');
    const job = path.join(folder, 'job.cjs');
    const ended = path.join(folder, 'ended.txt');
    // Ends by itself after 20 s and says so: a job left running holds the output pipe, so the spawn below lasts that long.
    fs.writeFileSync(
      job,
      `const fs = require('fs'); console.log('job-started'); setInterval(() => fs.appendFileSync(${JSON.stringify(alive)}, 'x'), 50);` +
        ` setTimeout(() => { fs.writeFileSync(${JSON.stringify(ended)}, 'x'); process.exit(0); }, 20000);\n`,
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', push: { prepush: `node "${job}" && echo after`, prepushTimeoutSec: 4 } }));
    const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo });
    const r = spawnSync(process.execPath, [path.join(HERE, 'prepush.mjs')], { encoding: 'utf8', env, cwd: repo, timeout: 60_000, windowsHide: true });
    const out = `${r.stdout}${r.stderr}`;
    expect(out).toContain('job-started'); // still shown as it comes
    expect(out).toContain('timed out after 4 s');
    expect(r.status, out).toBe(1);
    expect(fs.existsSync(ended), 'the command ran on to its own end').toBe(false);
    const size = fs.statSync(alive).size;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(fs.statSync(alive).size, 'the command still runs').toBe(size);
  }, 90_000);
});

// HEAVY-WAIT-SLICES-1 through the real entry, ravenseat.mjs: a project with a linked worktree, the slice cut to 1 or 2 s by
// QUEUE_WAIT_BLOCK_SEC. The command prints and ends when the test makes its `go` file, so nothing depends on timing.
describe('ravenseat heavy from a track waits in slices', () => {
  const RAVENSEAT = path.join(HERE, 'ravenseat.mjs');
  type Result = { code: number | null; out: string; err: string };

  function track() {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-slices-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const tree = path.join(folder, 'tree');
    copyRepoWithWorktree(repo, tree, { files: { 'a.txt': 'a\n' }, extraBranch: { name: 'queue/T-1', files: { 'b.txt': 'b\n' }, message: 'b' } });
    const data = path.join(folder, 'data');
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
    // The 5 min subagent cache, only in the main tree's settings (the file is often not in git).
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ subagentPromptCacheTtl: '5m' }));
    // Waits for <name>.go (at most 60 s), then prints and exits with the code the file holds.
    const job = path.join(folder, 'job.cjs');
    fs.writeFileSync(
      job,
      "const fs=require('fs');const f=process.argv[2];console.log('job-started');fs.appendFileSync(f+'.ran','x');const t=Date.now();" +
        "const i=setInterval(()=>{if(!fs.existsSync(f+'.go')&&Date.now()-t<60000)return;clearInterval(i);" +
        "console.log('job-said-this');process.exitCode=Number(fs.readFileSync(f+'.go','utf8'))},50);\n",
    );
    const env = cleanEnv({
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: tree,
      QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
      QUEUE_WAIT_BLOCK_SEC: '1',
      CLAUDE_CONFIG_DIR: path.join(folder, 'no-user-settings'),
      ANTHROPIC_API_KEY: undefined,
    });
    const start = (args: string[], more: Record<string, string> = {}, cwd = tree) => {
      const child = spawn(process.execPath, [RAVENSEAT, 'heavy', ...args], { env: { ...env, ...more }, cwd, windowsHide: true });
      const r: Result = { code: null, out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += String(d)));
      child.stderr.on('data', (d) => (r.err += String(d)));
      return { child, done: new Promise<Result>((resolve) => child.on('close', (code) => resolve({ ...r, code }))) };
    };
    const heavy = (args: string[], more: Record<string, string> = {}, cwd = tree) => start(args, more, cwd).done;
    const name = (n: string) => path.join(folder, n);
    const go = (n: string, code: number) => fs.writeFileSync(name(n) + '.go', String(code));
    return { folder, repo, tree, runs: path.join(data, 'runs'), job, start, heavy, name, go };
  }

  const LONG = { QUEUE_WAIT_BLOCK_SEC: '60' };
  /** The RUNNING line of a call: its run id and the words of the Next command after `heavy`. */
  const running = (r: Result) => {
    const m = /^RUNNING: .+\(run (heavy-[a-z0-9]+)\), started .+\. Next: (?:ravenseat|node \S*ravenseat\.mjs) heavy (--wait \S+) \(Bash timeout \d+\)$/m.exec(r.out);
    expect(m, `${r.out}${r.err}`).not.toBeNull();
    return { id: m![1], next: m![2].split(' ') };
  };
  const until = async (what: string, ok: () => boolean) => {
    const end = Date.now() + 30_000;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited 30 s: ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it('acceptance 1, 2, 5, 6: RUNNING with exit 0, the Next command ends with the exit code and only new output, and the same command again is a run of its own', async () => {
    const p = track();
    const cmd = ['--', 'node', p.job, p.name('a')];
    const first = await p.heavy(cmd, { QUEUE_WAIT_BLOCK_SEC: '5' });
    expect(first.code, first.err).toBe(0);
    expect(first.out.match(/RUNNING/g)).toHaveLength(1);
    expect(first.out).not.toMatch(/In the background/); // the subagents' 5 min cache
    expect(first.err).toMatch(/GATE QUEUE: off/);
    const one = running(first);
    // The same command, and another one, while the first runs: each its own run.
    const two = running(await p.heavy(cmd));
    // --verbose prints the job's lines as they come, so this call shows `job-started` before its slice ends.
    const loud = await p.heavy(['--verbose', '--', 'node', p.job, p.name('b')], { QUEUE_WAIT_BLOCK_SEC: '5' });
    const other = running(loud);
    expect(new Set([one.id, two.id, other.id]).size).toBe(3);
    await until('both runs started the job', () => fs.existsSync(p.name('a.ran')) && fs.readFileSync(p.name('a.ran'), 'utf8') === 'xx');
    p.go('a', 7);
    p.go('b', 0);
    const end = await p.heavy(one.next, LONG);
    expect(end.code).toBe(7); // red as red
    expect(end.out).toContain('job-said-this');
    expect(end.out).toMatch(/ravenseat heavy: command exit 7/);
    expect(`${end.out}${end.err}`).not.toMatch(/RUNNING|GATE QUEUE: off/);
    expect((await p.heavy(two.next, LONG)).code).toBe(7);
    // Next leaves out what an earlier call printed (cicd-RV133, HEAVY-WAIT-SLICES-1 gap#1:L1).
    const rest = await p.heavy(other.next, LONG);
    expect(rest.code).toBe(0);
    expect(loud.out).toContain('job-started');
    expect(rest.out).toContain('job-said-this');
    expect(rest.out).not.toContain('job-started');
  }, 120_000);

  // cicd-RV133 (HEAVY-WAIT-SLICES-1 gap#1:L2): --now goes through the same slices, and stays a run without a slot.
  it('heavy --now in a track: a targeted run longer than the slice gives RUNNING, and Next ends with its exit code', async () => {
    const p = track();
    fs.writeFileSync(path.join(p.tree, 'vitest.config.mjs'), 'export default { test: { globals: true, testTimeout: 60000 } };\n');
    fs.writeFileSync(
      path.join(p.tree, 'slow.test.js'),
      `it('waits for go, then fails', async () => { const fs = await import('node:fs'); while (!fs.existsSync(${JSON.stringify(`${p.name('n')}.go`)})) await new Promise((r) => setTimeout(r, 50)); expect(1).toBe(2); });\n`,
    );
    const plain = { VITEST: '', VITEST_MODE: '', VITEST_POOL_ID: '', VITEST_WORKER_ID: '' };
    const first = await p.heavy(['--now', '--', 'node', VITEST, 'run', 'slow.test.js'], plain);
    expect(first.code, first.err).toBe(0);
    const { next } = running(first);
    p.go('n', 0);
    const end = await p.heavy(next, LONG);
    expect(end.code, `${end.out}${end.err}`).toBe(1);
    expect(end.out).toContain('waits for go, then fails');
    expect(`${first.out}${first.err}${end.out}${end.err}`).toContain('DIRECT RUN (--now)');
    expect(`${first.out}${first.err}${end.out}${end.err}`).not.toMatch(/GATE QUEUE: waiting/);
  }, 120_000);

  it('acceptance 3: a run that ends within the slice prints and exits as with QUEUE_WAIT=off, exit 75 too', async () => {
    const p = track();
    // The log file's name, sizes and times differ from run to run.
    const plain = (r: Result) => ({ code: r.code, out: r.out.replace(/heavy-\S+\.log/g, 'LOG').replace(/\d+(\.\d+)? ?(ms|s|KB)\b/g, 'N'), err: r.err });
    for (const code of [3, 75]) {
      p.go('a', code);
      const cmd = ['--', 'node', p.job, p.name('a')];
      const sliced = await p.heavy(cmd, LONG);
      expect(sliced.code).toBe(code);
      expect(plain(sliced)).toEqual(plain(await p.heavy(cmd, { QUEUE_WAIT: 'off' })));
    }
  }, 120_000);

  it('acceptance 4: in the main tree, with QUEUE_WAIT=off and inside another ravenseat command it waits until done', async () => {
    const p = track();
    // A command that calls heavy with the queue's variables scrubbed, as a done command does (lib/gateEnv.js).
    const nested = p.name('nested.cjs');
    fs.writeFileSync(
      nested,
      "const env={...process.env};for(const k of Object.keys(env))if(k.toUpperCase().startsWith('QUEUE_'))delete env[k];" +
        "env.QUEUE_WAIT_BLOCK_SEC='1';env.QUEUE_GATE_QUEUE='off';env.QUEUE_FOLDER=process.env.QUEUE_FOLDER;env.QUEUE_CONFIG=process.env.QUEUE_CONFIG;" +
        `const r=require('child_process').spawnSync(process.execPath,[${JSON.stringify(RAVENSEAT)},'heavy','--','node',${JSON.stringify(p.job)},${JSON.stringify(p.name('c'))}],{env,stdio:'inherit',windowsHide:true});process.exitCode=r.status;\n`,
    );
    const calls = [
      p.heavy(['--', 'node', p.job, p.name('a')], {}, p.repo),
      p.heavy(['--', 'node', p.job, p.name('b')], { QUEUE_WAIT: 'off' }),
      p.heavy(['--', 'node', nested], { QUEUE_WAIT: 'off' }),
    ];
    await until('all three jobs run', () => ['a.ran', 'b.ran', 'c.ran'].every((f) => fs.existsSync(p.name(f))));
    await new Promise((r) => setTimeout(r, 1500)); // past the 1 s slice
    ['a', 'b', 'c'].forEach((n) => p.go(n, 4));
    for (const r of await Promise.all(calls)) {
      expect(r.code, `${r.out}${r.err}`).toBe(4);
      expect(r.out).not.toMatch(/RUNNING/);
    }
    expect(fs.existsSync(p.runs)).toBe(false);
  }, 120_000);

  it('a call cut off leaves the run going: an unknown id exits 2 with one line that names it, and --wait finds it; a dead runner is red', async () => {
    const p = track();
    const call = p.start(['--', 'node', p.job, p.name('a')], LONG);
    await until('the job runs', () => fs.existsSync(p.name('a.ran')));
    call.child.kill('SIGKILL');
    await call.done;
    const none = await p.heavy(['--wait', 'heavy-nosuchrun']);
    expect(none.code).toBe(2);
    expect(none.out).toBe('');
    expect(none.err.trim().split('\n')).toHaveLength(1);
    const id = /no run heavy-nosuchrun .*Running from this folder: (heavy-[a-z0-9]+)\./.exec(none.err)?.[1] ?? '';
    expect(id, none.err).not.toBe('');
    p.go('a', 6);
    expect((await p.heavy(['--wait', id], LONG)).code).toBe(6);

    const lost = running(await p.heavy(['--', 'node', p.job, p.name('b')]));
    await until('the second job runs', () => fs.existsSync(p.name('b.ran')));
    process.kill(Number(fs.readFileSync(path.join(p.runs, `${lost.id}.pid`), 'utf8')), 'SIGKILL');
    const dead = await p.heavy(lost.next, LONG);
    expect(dead.code).toBe(1);
    expect(dead.err).toMatch(/RED: the run heavy-\S+ ended without a result/);
  }, 120_000);

  it('a runs folder that cannot be written: one line, and the command runs in the foreground until it is done', async () => {
    const p = track();
    fs.writeFileSync(p.runs, 'a file where the folder should be');
    const call = p.start(['--', 'node', p.job, p.name('a')]);
    await until('the job runs', () => fs.existsSync(p.name('a.ran')));
    await new Promise((r) => setTimeout(r, 1500)); // past the 1 s slice
    p.go('a', 5);
    const r = await call.done;
    expect(r.code).toBe(5);
    expect(r.out).toContain('job-said-this');
    expect(r.out).not.toMatch(/RUNNING/);
    expect(r.err.match(/could not start in .* so it runs in the foreground/g)).toHaveLength(1);
  }, 60_000);
});
