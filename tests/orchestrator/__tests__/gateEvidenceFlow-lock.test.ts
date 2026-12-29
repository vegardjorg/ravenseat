// =============================================================
// gateEvidenceFlow-lock.test.ts: gateEvidence.mode external (gates.mjs --full), the evidence lock and a nested run, no gate
// slot held while waiting for the lock, and runNode, split from gateEvidenceFlow.test.ts (TEST-SPLIT-1). Lock (5) there.
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { copyRepo } from './fixtures/gitTemplate';
import { ID, ORCH, registerTempCleanup, temporary } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

describe('gateEvidence.mode external: gates.mjs --full', () => {
  function main(config: Record<string, unknown>) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-b2-ext-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    copyRepo(repo, { branch: 'main', files: { 'README.md': 'start\n' }, message: 'start' });
    // The full gate leaves a marker, so the test sees whether it ran here.
    const FULL = `node -e "require('fs').writeFileSync('ran-full.txt','x')"`;
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [FULL] }, ...config }));
    const state = path.join(folder, 'gh-state.json');
    const calls = path.join(folder, 'gh-calls.log');
    const gh = path.join(folder, 'gh.mjs');
    fs.writeFileSync(
      gh,
      [
        "import fs from 'node:fs';",
        'export default (args) => {',
        `  fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');`,
        `  const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));`,
        "  if (args[0] === 'run' && args[1] === 'list') return { code: 0, out: JSON.stringify(s.runs) };",
        "  return { code: 1, out: 'unknown gh call' };",
        '};',
        '',
      ].join('\n'),
    );
    const env = cleanEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: repo,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_CI_GH: gh,
    });
    const sha = g(['rev-parse', 'HEAD']);
    const setRuns = (runs: unknown[]) => fs.writeFileSync(state, JSON.stringify({ runs }));
    setRuns([]);
    const full = (...more: string[]) => {
      fs.rmSync(path.join(repo, 'ran-full.txt'), { force: true });
      const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full', ...more], { env, cwd: repo });
      return { code: r.code, out: r.out, ranHere: fs.existsSync(path.join(repo, 'ran-full.txt')) };
    };
    const evidence = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
      } catch {
        return [];
      }
    };
    const ghCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : []);
    return { folder, repo, sha, setRuns, full, evidence, ghCalls };
  }
  const green = (sha: string, name = 'ci') => ({ databaseId: 7, workflowName: name, name, status: 'completed', conclusion: 'success', headSha: sha, event: 'push', workflowDatabaseId: 11 });

  it('a green listed check on exactly this commit is the full gate: nothing runs here', () => {
    const p = main({ gateEvidence: { mode: 'external', external: ['ci'] } });
    p.setRuns([green(p.sha)]);
    const r = p.full();
    expect(r.code).toBe(0);
    expect(r.ranHere).toBe(false);
    expect(r.out).toContain('EXTERNAL CI GREEN');
    expect(p.evidence().at(-1)).toMatchObject({ sha: p.sha, kind: 'full', ok: true, runner: 'external-ci', external_checks: ['ci'] });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const cfg = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.config.json'), 'utf8'));
    expect(GE.fullGateVerdict({ folder: p.folder, sha: p.sha, cfg })).toBe('green');
    expect(GE.fullGateVerdict({ folder: p.folder, sha: p.sha, cfg: { ...cfg, gateEvidence: { mode: 'own', external: ['ci'] } } })).toBe('missing');
  });

  it('another commit, a red run or an unlisted name: the full gate runs here', () => {
    const p = main({ gateEvidence: { mode: 'external', external: ['ci'] } });
    p.setRuns([green('c'.repeat(40))]);
    const r = p.full();
    expect(r.ranHere).toBe(true);
    expect(r.out).toContain('EXTERNAL CI:');
    p.setRuns([{ ...green(p.sha), conclusion: 'failure' }]);
    expect(p.full().ranHere).toBe(true);
    p.setRuns([green(p.sha, 'lint')]);
    expect(p.full().ranHere).toBe(true);
  });

  it('an empty list counts nothing and says so; own never asks GitHub', () => {
    const p = main({ gateEvidence: { mode: 'external', external: [] } });
    p.setRuns([green(p.sha)]);
    const r = p.full();
    expect(r.ranHere).toBe(true);
    expect(r.out).toMatch(/gateEvidence\.external is empty/);
    expect(p.ghCalls()).toEqual([]);
    const own = main({});
    own.setRuns([green(own.sha)]);
    expect(own.full().ranHere).toBe(true);
    expect(own.ghCalls()).toEqual([]);
  });

  // SCAN-RUN-1: the cleanliness was read only before the commands, so a fixer's run was proof of a commit it did not test.
  it.each([['in place', []], ['in a clean copy', ['--clean']]])('%s: a gate command that changes a tracked file is recorded as not clean, with the file named; untracked output stays clean', (_where, more) => {
    const fixer = `node -e "require('fs').writeFileSync('README.md','fixed')"`;
    const p = main({ gates: { quick: [], full: [fixer] } });
    const r = p.full(...more);
    expect(r.out).toMatch(/^NOT CLEAN: tracked files changed while the gates ran: README\.md\./m);
    expect(p.evidence().at(-1)).toMatchObject({ sha: p.sha, kind: 'full', clean: false });
    const own = main({});
    const o = own.full(...more);
    expect(o.ranHere).toBe(!more.length); // the marker of a clean copy goes with the copy
    expect(o.out).not.toContain('NOT CLEAN');
    expect(own.evidence().at(-1)).toMatchObject({ sha: own.sha, kind: 'full', ok: true, clean: true });
  }, 120_000);

  // Fix round 1: stored as not clean, such a run was skipped by every verdict, and the older green counted again.
  it.each([
    ['red', 'process.exit(1);', {}],
    ['tampered', "fs.writeFileSync(process.argv[2] + '/gate-evidence.json', '{}');", { tampered: true }],
  ])('a %s run that also changed a tracked file still speaks for the commit, over an older green one', (_name, then, more) => {
    const p = main({});
    const script = path.join(p.folder, 'gate.cjs');
    fs.writeFileSync(script, `const fs = require('fs');\nif (fs.existsSync(process.argv[2] + '/later')) {\n  fs.writeFileSync('README.md', 'fixed');\n  ${then}\n}\n`);
    const cfg = { baseBranch: 'main', gates: { quick: [], full: [`node "${script}" "${p.folder}"`], flakyRerun: false } };
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify(cfg));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GE = require('../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const verdicts = () => [
      GE.fullGateVerdict({ folder: p.folder, sha: p.sha, cfg }),
      GE.newestFullBase(GE.readStore(GE.storeFile(p.folder)).entries, { ancestors: [p.sha], cfg })?.verdict,
    ];
    p.full();
    expect(verdicts()).toEqual(['green', 'green']);
    fs.writeFileSync(path.join(p.folder, 'later'), '');
    const r = p.full();
    expect(r.out).toMatch(/^NOT CLEAN: .*README\.md\./m);
    expect(r.code, r.out).toBe(1);
    expect(verdicts(), r.out).toEqual(['red', 'red']);
    expect(GE.readStore(GE.storeFile(p.folder)).entries.at(-1)).toMatchObject({ sha: p.sha, ok: false, clean: true, ...more });
  }, 120_000);
});

// GN-1 fix round (L1): a gate command that runs gates.mjs again on the SAME store must not wait for the evidence lock its
// parent holds (the lock has no deadline, so a wait lasts until the parent's time budget). The nested run finds the
// store as a user's would: the scrubbed gate env drops every QUEUE_* location, so the config and data folder sit in the repo.
// GQ-1 (incident 07.12): inside a real evidence gate this test's own gates.mjs (in a worktree of Ravenseat's repo) used the
// REAL project's store and lock (lib/projectRoot.js read the plugin checkout as a vendored install) and waited 47 min for
// the lock its own grandparent held. Now: the run mark (RAVENSEAT_GATE_PARENT) survives a script that drops every QUEUE_*
// variable, a nested run on a store an ancestor holds never waits and records nothing (it says so), and the outer run's
// store stays untouched, so the outer run is green and not tampered.
describe('the evidence lock and a nested run on the same store', () => {
  /** A temporary main checkout whose full gate is `full`; the store in data/ of the repo. */
  function nestedRepo(full: (orchGates: string, folder: string) => string) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gn1-nested-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gates: { quick: ['node -e "0"'], full: [full(path.join(ORCH, 'gates.mjs'), folder)], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    const sha = g(['rev-parse', 'HEAD']);
    // Hermetic: no queue variable and no run mark (RAVENSEAT_*) of a gate run this test itself may run inside.
    const env = cleanEnv();
    const outer = () => {
      // The outer run in the main checkout records evidence, so it holds the store's lock while its command runs.
      // TSP-1: the spawn has its own limit (90 s, under the test's 120 s): vitest's limit cannot fire while spawnSync blocks.
      const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--timeout-sec', '60'], { env, cwd: repo });
      return { ms: r.ms, code: r.code, out: r.out };
    };
    const entries = () => JSON.parse(fs.readFileSync(path.join(repo, 'data', 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    return { folder, repo, sha, outer, entries, nestedOut: () => fs.readFileSync(path.join(folder, 'nested.txt'), 'utf8') };
  }

  it('the nested gates.mjs skips its parent\'s lock, records nothing and says so; the outer run stays green', () => {
    const p = nestedRepo((gates, folder) => `node "${gates}" --quick > "${path.join(folder, 'nested.txt')}" 2>&1`);
    const r = p.outer();
    // Well under the 60 s budget: a nested run waiting for its parent's lock would sit there until the budget kills it.
    expect(r.ms, r.out).toBeLessThan(45_000);
    expect(r.out).not.toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(p.nestedOut()).toMatch(/NESTED: this run is inside gate run pid \d+.*records no evidence/);
    expect(r.code, r.out).toBe(0);
    expect(p.entries().find((e) => e.kind === 'quick')).toBeUndefined();
    expect(p.entries().at(-1), r.out).toMatchObject({ sha: p.sha, kind: 'full', ok: true });
  }, 120_000);

  it('also when the gate command drops every QUEUE_* variable before it runs gates.mjs again', () => {
    const p = nestedRepo((gates, folder) => {
      const script = path.join(folder, 'strip.js');
      fs.writeFileSync(
        script,
        [
          "const { spawnSync } = require('child_process');",
          'const env = {};',
          "for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('QUEUE_')) env[k] = v;",
          "const r = spawnSync(process.execPath, [process.argv[2], '--quick'], { env, encoding: 'utf8' });",
          "require('fs').writeFileSync(process.argv[3], (r.stdout || '') + (r.stderr || ''));",
          'process.exit(r.status == null ? 1 : r.status);',
        ].join('\n'),
      );
      return `node "${script}" "${gates}" "${path.join(folder, 'nested.txt')}"`;
    });
    const r = p.outer();
    expect(r.ms, r.out).toBeLessThan(45_000);
    expect(p.nestedOut()).toMatch(/NESTED: .*records no evidence/);
    expect(p.nestedOut()).not.toMatch(/EVIDENCE: another gate run/);
    expect(r.code, r.out).toBe(0);
    expect(p.entries().at(-1), r.out).toMatchObject({ sha: p.sha, kind: 'full', ok: true });
  }, 120_000);
});

// LH-T2 (lock and hang audit 07.12). LH-1: a heavy run waiting for its project's evidence lock must not hold a machine
// gate slot meanwhile (one slow project froze every gate on the machine): it takes its slot, tries the lock once, and
// gives the slot back while it waits.
// LH-2: the lock holder beats like a slot holder and declares no age ceiling, so a live run is never taken over.
describe('LH-T2: no gate slot is held while waiting for the evidence lock, and the lock has a heartbeat', () => {
  function lockRepo(full: string, gateQueue: Record<string, unknown> = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lht2-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(
      path.join(repo, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'main', dataFolder: 'data', gateQueue, gates: { quick: ['node -e "0"'], full: [full], flakyRerun: false } }),
    );
    fs.writeFileSync(path.join(repo, '.gitignore'), 'data/\n');
    g(['add', '--', 'queue.config.json', '.gitignore']);
    g(['commit', '-q', '-m', 'start']);
    // The last full run took 500 s, so this one is heavy and needs a gate slot.
    const timeLog = path.join(folder, 'times.jsonl');
    fs.writeFileSync(timeLog, `${JSON.stringify({ event: 'gate', kind: 'full', duration_s: 500 })}\n`);
    const queueRoot = path.join(folder, 'gq');
    const lock = path.join(repo, 'data', 'gate-evidence.json.lock');
    return { folder, repo, timeLog, queueRoot, lock };
  }

  it('LH-1: while it waits for the evidence lock a live run holds, the run holds no gate slot; it ends NOT COMPLETED', async () => {
    const p = lockRepo('node -e "0"', { maxWaitMin: 0.1 });
    // A live foreign holder of the lock (this test process), beating.
    const slotDir = path.join(p.lock, 'slot-0');
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, 'holder.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString(), kind: 'full', project: 'x', beatSec: 30, staleSec: 300 }));
    const env = cleanEnv({ QUEUE_TIME_LOG: p.timeLog, QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: p.queueRoot });
    const child = spawn(process.execPath, [path.join(ORCH, 'gates.mjs'), '--full', '--timeout-sec', '60'], { cwd: p.repo, env, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    let sawSlot = false;
    const watch = setInterval(() => {
      // From the moment the run says it waits for the lock, it must hold no slot.
      if (out.includes('EVIDENCE: another gate run')) try {
        const h = JSON.parse(fs.readFileSync(path.join(p.queueRoot, 'slot-0', 'holder.json'), 'utf8'));
        if (h.pid === child.pid) sawSlot = true;
      } catch {
        /* no slot held */
      }
      // Keep the fixture holder beating.
      const t = Date.now() / 1000;
      fs.utimesSync(path.join(slotDir, 'holder.json'), t, t);
    }, 50);
    const killer = setTimeout(() => child.kill(), 60_000);
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearInterval(watch);
    clearTimeout(killer);
    expect(out).toMatch(/gives its slot back while it waits for the lock/);
    expect(out).toMatch(/EVIDENCE: another gate run of this project is recording evidence/);
    expect(out).toMatch(/NOT COMPLETED: waited \d+ min for the evidence lock of this project/);
    expect(code, out).toBe(3);
    expect(sawSlot, out).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(slotDir, 'holder.json'), 'utf8')).pid).toBe(process.pid);
  }, 120_000);

  // EVIDENCE-LOCK-1: the lock is held only to open the run's window and to record, so while the gate commands run no one
  // holds it; the window declares the run's pid and the ceiling from its budget instead.
  it('LH-2: no lock is held while the commands run; the run window declares its pid and a ceiling from its budget', () => {
    const copy = path.join(os.tmpdir(), `lht2-holder-${process.pid}-${Date.now()}.json`);
    temporary.push(copy);
    const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lht2-h-'));
    temporary.push(holder);
    const script = path.join(holder, 'copy.js');
    fs.writeFileSync(
      script,
      "const fs = require('fs'), p = require('path'); const [lock, d, out] = process.argv.slice(2);\n" +
        "const w = JSON.parse(fs.readFileSync(p.join(d, fs.readdirSync(d).find((n) => n.endsWith('.json'))), 'utf8'));\n" +
        "fs.writeFileSync(out, JSON.stringify({ ...w, lockHeld: fs.existsSync(p.join(lock, 'slot-0', 'holder.json')) }));\n",
    );
    const p = lockRepo('x');
    const cfg = JSON.parse(fs.readFileSync(path.join(p.repo, 'queue.config.json'), 'utf8'));
    cfg.gates.full = [`node "${script}" "${p.lock}" "${path.join(p.repo, 'data', 'gate-evidence.d', 'windows')}" "${copy}"`];
    fs.writeFileSync(path.join(p.repo, 'queue.config.json'), JSON.stringify(cfg));
    execFileSync('git', ['-C', p.repo, ...ID, 'commit', '-q', '-am', 'gate'], { stdio: 'ignore', env: cleanEnv() });
    const r = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--timeout-sec', '60'], { env: cleanEnv(), cwd: p.repo });
    expect(r.code, r.out).toBe(0);
    // LH-T2c: the ceiling comes from the budget, 3 x 60 s + 600 s.
    const seen = JSON.parse(fs.readFileSync(copy, 'utf8'));
    expect(seen, r.out).toMatchObject({ ceilingSec: 780, lockHeld: false });
    expect(Number.isInteger(seen.pid)).toBe(true);
    expect(fs.existsSync(path.join(p.lock, 'slot-0')), r.out).toBe(false);
    expect(fs.readdirSync(path.join(p.repo, 'data', 'gate-evidence.d', 'windows'))).toEqual([]);
  }, 120_000);
});

// TSP-1 (incident 07.12): the spawn helper every gates.mjs/queue.mjs run above goes through. A child that never ends must not
// block the vitest worker past its own limit (vitest's limit cannot fire while spawnSync blocks), and a child must not see the
// calling gate run's QUEUE_* locations or RAVENSEAT_* run state.
describe('runNode: a time limit and a clean environment for a nested run', () => {
  it('a child that does not end is stopped at the limit and says so', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runnode-'));
    temporary.push(folder);
    const script = path.join(folder, 'hang.js');
    // Ends by itself after 20 s, so the test stays bounded even without a limit (then it is red: 20 s, not stopped).
    fs.writeFileSync(script, "process.stdout.write('started\\n'); setTimeout(() => {}, 20000);\n");
    const r = runNode(script, [], { timeoutMs: 1500 });
    expect(r.timedOut, r.out).toBe(true);
    expect(r.ms, r.out).toBeLessThan(10_000);
    expect(r.out).toContain('started');
    expect(r.out).toMatch(/TIMEOUT: hang\.js stopped after \d+ s \(limit 2 s\)/);
  }, 30_000);

  it('the child sees no QUEUE_* or RAVENSEAT_* of the calling run, QUEUE_GATE_QUEUE=off, and the values the test sets', () => {
    const from = {
      PATH: 'x',
      QUEUE_FOLDER: 'C:/real/queue',
      queue_root: 'C:/real',
      RAVENSEAT_GATE_PARENT: '4242',
      RAVENSEAT_TRACK: 'REAL-1',
      RAVENSEAT_HIDE_WINDOWS: 'off',
    } as NodeJS.ProcessEnv;
    // TESTRAM-2 (5ad76bf7a): cleanEnv also carries QUEUE_GATE_DETACH, default off (no detached gate worker from a child).
    expect(cleanEnv({ QUEUE_ROOT: 'C:/tmp/x', PATH: undefined }, from)).toEqual({
      QUEUE_GATE_DETACH: 'off',
      QUEUE_GATE_QUEUE: 'off',
      QUEUE_ROOT: 'C:/tmp/x',
      RAVENSEAT_HIDE_WINDOWS: 'off',
    });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-runnode-'));
    temporary.push(folder);
    const script = path.join(folder, 'env.js');
    // The two names cleanEnv keeps on purpose (KEEP in helpers/runNode.ts) are there or not by how the suite was started.
    fs.writeFileSync(
      script,
      "process.stdout.write(Object.keys(process.env).filter((k) => /^(QUEUE|RAVENSEAT)_/i.test(k) && !['RAVENSEAT_HIDE_WINDOWS', 'RAVENSEAT_TEST_WIDTH'].includes(k)).sort().join(','));\n",
    );
    const env = cleanEnv({ QUEUE_ROOT: folder }, { ...process.env, RAVENSEAT_GATE_PARENT: '4242', QUEUE_SESSION: 's' });
    const r = runNode(script, [], { env, timeoutMs: 30_000 });
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toBe('QUEUE_GATE_DETACH,QUEUE_GATE_QUEUE,QUEUE_ROOT');
  }, 60_000);
});
