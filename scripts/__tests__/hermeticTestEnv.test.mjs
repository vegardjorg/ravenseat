// =============================================================
// hermeticTestEnv.test.mjs: the test run's environment is the same wherever the run starts (TSTL-3, 2026-12-09).
//
// Why: vitest.config.mjs kept any value the caller had set, and product code reads many RAVENSEAT_*, QUEUE_* and
// CLAUDE_* names. Inside a gate or a track run, that run's own variables (RAVENSEAT_TRACK, QUEUE_SCRATCHPAD, QUEUE_ROOT,
// CLAUDE_PROJECT_DIR) flowed into every child a test spawned (the 07.12 base incident). The config now removes every
// product variable except a short allow-list before it sets its defaults, and sets the time zone unconditionally.
//
// How: a probe process gets planted run variables, loads vitest.config.mjs as vitest does, then spawns a child that prints
// its environment. The child must see none of the planted values.
// =============================================================
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnv, runNode } from '../../tests/orchestrator/__tests__/helpers/runNode.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG = path.join(REPO, 'vitest.config.mjs');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hermetic-env-'));
const PROBE = path.join(DIR, 'probe.mjs');
fs.writeFileSync(
  PROBE,
  [
    "import { spawnSync } from 'node:child_process';",
    "import { pathToFileURL } from 'node:url';",
    'await import(pathToFileURL(process.argv[2]).href);',
    "const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { encoding: 'utf8', windowsHide: true });",
    'process.stdout.write(r.stdout);',
    '',
  ].join('\n'),
);
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

const PLANTED_ROOT = path.join(DIR, 'real-repo');

/** The child's environment when the config is loaded with `planted` on top of a clean environment. */
function childEnv(planted) {
  const r = runNode(PROBE, [CONFIG], { env: cleanEnv(planted), timeoutMs: 60_000 });
  expect(r.code, r.out).toBe(0);
  const env = JSON.parse(r.stdout);
  // Windows keeps the names case-insensitive; compare on upper case.
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
}

describe('vitest.config.mjs: one hermetic environment for the whole test run', () => {
  it('a spawned child sees none of the calling run’s track, scratch, root or session variables', () => {
    const env = childEnv({
      RAVENSEAT_TRACK: 'fake-track',
      RAVENSEAT_GUARD_META: 'fake-meta',
      RAVENSEAT_GATE_PARENT: '12345',
      QUEUE_SCRATCHPAD: path.join(DIR, 'scratch'),
      QUEUE_TIME_LOG: path.join(DIR, 'time.log'),
      QUEUE_GIT: 'fake-git',
      QUEUE_ROOT: PLANTED_ROOT,
      CLAUDE_PROJECT_DIR: PLANTED_ROOT,
      CLAUDE_PLUGIN_ROOT: PLANTED_ROOT,
    });
    for (const name of ['RAVENSEAT_TRACK', 'RAVENSEAT_GUARD_META', 'RAVENSEAT_GATE_PARENT', 'QUEUE_SCRATCHPAD', 'QUEUE_TIME_LOG', 'QUEUE_GIT', 'CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT']) {
      expect(env[name], name).toBeUndefined();
    }
    // The root is the config's own empty temporary folder, never the planted one.
    expect(env.QUEUE_ROOT).toBeDefined();
    expect(env.QUEUE_ROOT).not.toBe(PLANTED_ROOT);
    expect(path.basename(env.QUEUE_ROOT)).toMatch(/^ravenseat-test-root-/);
  });

  it('the defaults win over planted values, and the time zone is fixed', () => {
    const env = childEnv({ TZ: 'UTC', QUEUE_GATE_QUEUE: 'on', QUEUE_WAIT: 'on', QUEUE_LOAD: 'free=1', QUEUE_GATE_DETACH: 'on' });
    expect(env.TZ).toBe('Europe/Oslo');
    expect(env.QUEUE_GATE_QUEUE).toBe('off');
    expect(env.QUEUE_WAIT).toBe('off');
    // TESTRAM-2: no detached gate worker outlives a test run.
    expect(env.QUEUE_GATE_DETACH).toBe('off');
    expect(env.QUEUE_LOAD).toBe('free=100');
  });

  // TEST-TEMP-TIDY-1, through the real config and its detached child.
  it('a run removes an old compile cache folder of ours in the temp folder and uses the one of today', async () => {
    const tmp = path.join(DIR, 'tmp');
    // The folder that is tidied is the one the cache is in: on Linux and macOS this user's own (test-env.mjs cacheRoot).
    const root = process.getuid ? path.join(tmp, `ravenseat-node-compile-cache-u${process.getuid()}`) : tmp;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const old = path.join(root, 'ravenseat-node-compile-cache');
    const near = `${old}-mine`;
    for (const d of [old, near]) {
      fs.mkdirSync(d, { recursive: true });
      fs.utimesSync(d, 1_700_000_000, 1_700_000_000);
    }
    const env = childEnv({ TMPDIR: tmp, TEMP: tmp, TMP: tmp, NODE_COMPILE_CACHE: undefined, NODE_DISABLE_COMPILE_CACHE: undefined });
    // Node before 22.1 has no compile cache: nothing is set and nothing is removed.
    const [major, minor] = process.versions.node.split('.').map(Number);
    const cached = major > 22 || (major === 22 && minor >= 1);
    expect(path.basename(env.NODE_COMPILE_CACHE ?? '')).toMatch(cached ? /^ravenseat-node-compile-cache-\d{4}-\d{2}-\d{2}$/ : /^$/);
    await expect.poll(() => fs.existsSync(old), { timeout: 30_000, interval: 100 }).toBe(!cached);
    expect(fs.existsSync(near)).toBe(true);
  });

  // CI-4aff35e: through the real config, so a new test file gets the made list without a helper. The names differ from the
  // default, so the machine's own list cannot pass for it.
  it('a command a test starts reads a made list of the programs above it, never the machine’s', () => {
    const { NODE_OPTIONS } = childEnv({ NODE_OPTIONS: undefined });
    expect(NODE_OPTIONS.match(/programsAbove\.cjs/g)).toHaveLength(1);
    const LIST = path.join(DIR, 'list.cjs');
    fs.writeFileSync(LIST, 'process.stdout.write(require(process.argv[2]).readProcesses().map((p) => p.name).join());\n');
    const HOST_PROCESS = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'hostProcess.js');
    const r = runNode(LIST, [HOST_PROCESS], { env: { ...process.env, NODE_OPTIONS, TEST_PROGRAMS_ABOVE: 'made-one,made-two' }, timeoutMs: 60_000 });
    expect(r.stdout, r.out).toBe('made-one,made-two');
    // A test that builds its child's environment itself, without NODE_OPTIONS or with its own (programsAbove.setup.mjs).
    const own = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEST_PROGRAMS_ABOVE: 'made-three' };
    for (const env of [own, { ...own, NODE_OPTIONS: '--no-warnings' }]) {
      const opts = { env, encoding: 'utf8', timeout: 60_000, windowsHide: true };
      expect(spawnSync(process.execPath, [LIST, HOST_PROCESS], opts).stdout).toBe('made-three');
      expect(execFileSync(process.execPath, [LIST, HOST_PROCESS], opts)).toBe('made-three');
    }
  });

  it('the same for a command started without waiting, also through promisify; the test’s own options are not changed', async () => {
    const LIST = path.join(DIR, 'list-async.cjs');
    fs.writeFileSync(LIST, 'process.stdout.write(require(process.argv[2]).readProcesses().map((p) => p.name).join());\n');
    const HOST_PROCESS = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'hostProcess.js');
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEST_PROGRAMS_ABOVE: 'made-four' };
    const child = spawn(process.execPath, [LIST, HOST_PROCESS], { env, timeout: 60_000, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await new Promise((r) => child.on('close', r));
    expect(out).toBe('made-four');
    expect((await promisify(execFile)(process.execPath, [LIST, HOST_PROCESS], { env, timeout: 60_000, windowsHide: true })).stdout).toBe('made-four');
    expect(env.NODE_OPTIONS).toBeUndefined();
  });

  // CI-d4edeac: on Linux no other preload has wrapped exec and execFile first, and every test file failed on loading it.
  it('the setup file loads in a node with no preload, and execFile keeps its promise form', () => {
    const SETUP = path.join(REPO, 'tests', 'orchestrator', '__tests__', 'helpers', 'programsAbove.setup.mjs');
    const PLAIN = path.join(DIR, 'plain.mjs');
    fs.writeFileSync(
      PLAIN,
      `import { pathToFileURL } from 'node:url';\nimport { promisify } from 'node:util';\nimport cp from 'node:child_process';\nawait import(pathToFileURL(process.argv[2]).href);\nconst r = await promisify(cp.execFile)(process.execPath, ['-p', '1'], { env: process.env, windowsHide: true });\nprocess.stdout.write(r.stdout.trim());\n`,
    );
    // node-options-ok: the case is a node without any preload; 'real' keeps the setup of this run from adding one
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: '', TEST_PROGRAMS_ABOVE: 'real' };
    const r = spawnSync(process.execPath, [PLAIN, SETUP], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.stdout, r.stderr).toBe('1');
  });

  it('P0-1: the phase cause file name is removed too, so test-phases takes it before vitest loads the config', () => {
    const env = childEnv({ RAVENSEAT_TEST_PHASE_OUT: path.join(DIR, 'cause.json'), RAVENSEAT_TEST_LIVE_LOG: path.join(DIR, 'live.log') });
    expect(env.RAVENSEAT_TEST_PHASE_OUT).toBeUndefined();
    expect(env.RAVENSEAT_TEST_LIVE_LOG).toBeUndefined();
  });

  // REDTEAM-RETRY-1: the counts of a real vitest run reach red-team-run.mjs. The first run is red only on the message of a
  // busy PC, the second is green.
  it('a real red team run red only on a worker timeout runs once more; with a failed test beside it, once', async () => {
    const { runRedteam } = await import('../red-team-run.mjs');
    const root = path.join(DIR, 'redteam-retry');
    fs.mkdirSync(root);
    const runsFile = path.join(root, 'runs.txt');
    const base = cleanEnv({ CI: '', VITEST: '', VITEST_MODE: '', VITEST_POOL_ID: '', VITEST_WORKER_ID: '', RAVENSEAT_TEST_RUNS: 'off' });
    const go = (failing) => {
      fs.writeFileSync(runsFile, '');
      fs.writeFileSync(
        path.join(root, 'one.test.mjs'),
        `import fs from 'node:fs';\nit('runs', () => {\n  fs.appendFileSync(${JSON.stringify(runsFile)}, 'x');\n` +
          `  if (fs.readFileSync(${JSON.stringify(runsFile)}, 'utf8') === 'x') Promise.reject(new Error('[vitest-worker]: Timeout calling "onTaskUpdate"'));\n` +
          `  expect(1).toBe(${failing ? 2 : 1});\n});\n`,
      );
      const said = [];
      const exit = runRedteam({ args: ['run', '--globals', '--root', root], say: (l) => said.push(l), env: base, stdio: 'ignore' });
      return { exit, runs: fs.readFileSync(runsFile, 'utf8').length, infra: said.filter((l) => l.includes('INFRA')).length };
    };
    expect(go(false)).toEqual({ exit: 0, runs: 2, infra: 1 });
    expect(go(true)).toEqual({ exit: 1, runs: 1, infra: 0 });
  }, 120_000);

  it('P1-5: the GATE PARTIAL line comes once per full run: from the main phase, never from the consistency phase', () => {
    const PHASE_PROBE = path.join(DIR, 'phase-probe.mjs');
    fs.writeFileSync(PHASE_PROBE, "import { pathToFileURL } from 'node:url';\nawait import(pathToFileURL(process.env.PROBE_CONFIG).href);\n");
    const run = (phase) => runNode(PHASE_PROBE, ['--phase', phase], { env: cleanEnv({ PROBE_CONFIG: CONFIG, CI: undefined, RAVENSEAT_FULL_E2E: undefined }), timeoutMs: 60_000 });
    const main = run('main');
    expect(main.code, main.out).toBe(0);
    expect(main.stderr.match(/GATE PARTIAL/g)).toHaveLength(1);
    const consistency = run('consistency');
    expect(consistency.code, consistency.out).toBe(0);
    expect(consistency.stderr).not.toMatch(/GATE PARTIAL/);
  });

  it('the allow-list and non-product variables pass through', () => {
    const env = childEnv({ RAVENSEAT_HIDE_WINDOWS: 'off', RAVENSEAT_TEST_RUNS: 'off', HERMETIC_UNRELATED: 'kept' });
    expect(env.RAVENSEAT_HIDE_WINDOWS).toBe('off');
    expect(env.RAVENSEAT_TEST_RUNS).toBe('off');
    expect(env.HERMETIC_UNRELATED).toBe('kept');
  });

  // TEST-HYGIENE-BUGS-1 (audit 18.12, 1.2): RAVENSEAT_TEST_LOAD was not in KEEP_ENV, so the clean-up removed it before
  // poolFor read process.env, and RAVENSEAT_TEST_LOAD=off never turned the load adaptation off. The child is spawned
  // after poolFor ran, and nothing between them sets the name, so the child seeing it means poolFor saw it too.
  it('RAVENSEAT_TEST_LOAD=off and a gate row file reach poolFor and the run log (kept, not removed)', () => {
    const rowOut = path.join(DIR, 'row.txt');
    const env = childEnv({ RAVENSEAT_TEST_LOAD: 'off', RAVENSEAT_GATE_ROW_OUT: rowOut });
    expect(env.RAVENSEAT_TEST_LOAD).toBe('off');
    expect(env.RAVENSEAT_GATE_ROW_OUT).toBe(rowOut);
  });

  it('RAVENSEAT_TEST_WIDTH is kept, so a run inside a test run takes its width (TEST-WIDTH-1)', () => expect(childEnv({ RAVENSEAT_TEST_WIDTH: '1' }).RAVENSEAT_TEST_WIDTH).toBe('1'));
  it('cross-check: every RAVENSEAT_TEST_* and RAVENSEAT_GATE_* name the config and the scripts it loads read is in KEEP_ENV', () => {
    const text = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
    const config = text('vitest.config.mjs');
    const keep = new Set([...(/const KEEP_ENV = new Set\(\[([\s\S]*?)\]\)/.exec(config)?.[1] ?? '').matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]));
    expect(keep.has('RAVENSEAT_HIDE_WINDOWS'), 'KEEP_ENV is read from the config').toBe(true);
    // The config's own imports (and the reporter's), the files whose reads happen in the vitest process.
    const loaded = [...config.matchAll(/from '\.\/(scripts\/[\w-]+\.mjs)'/g)].map((m) => m[1]);
    expect(loaded).toEqual(expect.arrayContaining(['scripts/test-env.mjs', 'scripts/test-load.mjs', 'scripts/test-pools.mjs', 'scripts/test-sequencer.mjs']));
    const files = ['vitest.config.mjs', ...loaded, 'scripts/test-run-reporter.mjs', 'scripts/test-runs.mjs'];
    // Names the config sets itself after the clean-up (the pool counts for the run log) are written, not read from the caller.
    const setHere = new Set([...config.matchAll(/process\.env\.(RAVENSEAT_\w+)\s*=(?!=)/g)].map((m) => m[1]));
    const read = new Set(files.flatMap((f) => [...text(f).matchAll(/\benv(?:\.|\[')(RAVENSEAT_(?:TEST|GATE)_[A-Z0-9_]+)/g)].map((m) => m[1])));
    expect(read.has('RAVENSEAT_TEST_LOAD'), 'the scan finds the load switch').toBe(true);
    const missing = [...read].filter((n) => !keep.has(n) && !setHere.has(n)).sort();
    expect(missing, 'read by the test run but removed by the KEEP_ENV clean-up').toEqual([]);
  });
});

describe('cleanEnv: a test child gets no detached gate worker unless the test asks for one (TESTRAM-2)', () => {
  it('QUEUE_GATE_DETACH is off by default, carried from the run, and an explicit on in `set` wins', () => {
    expect(cleanEnv({}, {}).QUEUE_GATE_DETACH).toBe('off');
    expect(cleanEnv({}, { QUEUE_GATE_DETACH: 'off' }).QUEUE_GATE_DETACH).toBe('off');
    // Carried through (TESTRAM-2 review tests#3 L1): a run that set it on hands it to its test children.
    expect(cleanEnv({}, { QUEUE_GATE_DETACH: 'on' }).QUEUE_GATE_DETACH).toBe('on');
    expect(cleanEnv({}).QUEUE_GATE_DETACH).toBe('off');
    expect(cleanEnv({ QUEUE_GATE_DETACH: 'on' }).QUEUE_GATE_DETACH).toBe('on');
    expect(cleanEnv({ QUEUE_GATE_DETACH: undefined }).QUEUE_GATE_DETACH).toBeUndefined();
  });
});
