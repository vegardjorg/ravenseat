// =============================================================
// shortPath83.test.ts: a Windows 8.3 short path (C:\Users\RUNNER~1\AppData\Local\Temp\...) against its long form,
// through the path normalisers that broke CI three times (PREPUSH-1, owner 15.12).
//
// Why: the GitHub Windows runner's temp folder is C:\Users\RUNNER~1\... while git and fs.realpathSync.native give
// C:\Users\runneradmin\...; a local machine without a short name in its temp path never saw the class, so each case
// went red in CI only:
//   - CI-08a9c23 (f93ceff6): the copy cleanup compared a short base against git's long worktree path;
//   - CI-c601ea1 (f9571c85): fs.realpathSync (the JS one) keeps the short name, only .native expands it;
//   - CI-00fea25 (082a52bc): a ~N folder name made the owner record check answer before the control-file deny.
// The pure cases run everywhere with an injected realpath. The disk cases make a real folder named `runneradmin` and
// use its 8.3 alias RUNNER~1 when the volume makes short names (Windows, 8.3 on; skipped elsewhere, said in the name).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const { samePath } = require(path.join(ORCH, 'lib', 'projectRoot.js'));
const { lockToken } = require(path.join(ORCH, 'lib', 'gateEvidence.js'));
const { ownerRecordShellFinding } = require(path.join(ORCH, 'lib', 'approvalAsk.js'));
const { isUnder } = await import('../../../../plugin/scripts/orchestrator/cleanup-worktree.mjs');
// The push hook's own decision function, imported as a library (no stdin, no exit), as guardsUnparsedFlow does. The flag
// is read at import only and taken away after it, so no other file in the thread sees it.
(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
delete (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY;
const HK = require(path.join(ORCH, 'lib', 'clients', 'index.js')).clientFor().hooks;
const TG = require(path.join(ORCH, 'lib', 'trackGuard.js'));

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const temp = (prefix: string) => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(t);
  return t;
};

const SHORT = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\rs-x';
const LONG = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\rs-x';
/** What fs.realpathSync.native does on the runner: the short name becomes the long one. */
const nativeOnRunner = (p: string) => p.replace(/\\RUNNER~1\\/i, '\\runneradmin\\');
/** What the JS fs.realpathSync does there: the short name stays (the pre-fix normaliser of CI-c601ea1). */
const jsOnRunner = (p: string) => p;

describe('8.3 short path, pure (every platform)', () => {
  it('samePath counts the short and the long form as one folder through the native realpath', () => {
    expect(samePath(SHORT, LONG, 'win32', { realpath: nativeOnRunner })).toBe(true);
    expect(samePath(`${SHORT}\\wt`, `${LONG.toUpperCase()}\\WT`, 'win32', { realpath: nativeOnRunner })).toBe(true);
  });

  it('the class: a normaliser that keeps the short name calls them two folders', () => {
    expect(samePath(SHORT, LONG, 'win32', { realpath: jsOnRunner })).toBe(false);
  });
});

/**
 * A real folder `runneradmin` with AppData\Local\Temp below it, and the same path through its 8.3 alias RUNNER~1, or
 * null when the volume gives no short name (not Windows, or 8.3 names off).
 */
function runnerPaths(): { long: string; short: string } | null {
  if (process.platform !== 'win32') return null;
  const top = temp('rs-83-');
  const long = path.join(top, 'runneradmin', 'AppData', 'Local', 'Temp');
  fs.mkdirSync(long, { recursive: true });
  const short = path.join(top, 'RUNNER~1', 'AppData', 'Local', 'Temp');
  if (!fs.existsSync(short)) return null;
  return { long: fs.realpathSync.native(long), short };
}
const disk = runnerPaths();
// skip-ok: a volume with no 8.3 short names (or not Windows) has no such path; the test name says so
const onDisk = disk ? it : it.skip;
const diskName = (s: string) => (disk ? s : `${s} (skipped: no 8.3 short names on this volume)`);

describe('8.3 short path on disk (C:\\...\\RUNNER~1\\AppData\\Local\\Temp)', () => {
  onDisk(diskName('the class exists here: the JS realpath keeps RUNNER~1, the native one expands it'), () => {
    const { long, short } = disk!;
    expect(fs.realpathSync(short).toLowerCase()).not.toBe(long.toLowerCase());
    expect(fs.realpathSync.native(short).toLowerCase()).toBe(long.toLowerCase());
  });

  onDisk(diskName('samePath (worktree records, CI-08a9c23 and cf3f6894) matches the short and the long form'), () => {
    const { long, short } = disk!;
    const wt = path.join(long, 'queue-snap-x', 'wt-A');
    fs.mkdirSync(wt, { recursive: true });
    expect(samePath(path.join(short, 'queue-snap-x', 'wt-A'), wt)).toBe(true);
    // The pre-fix compare (JS realpath, CI-c601ea1) is the one that fails.
    expect(samePath(path.join(short, 'queue-snap-x', 'wt-A'), wt, 'win32', { realpath: fs.realpathSync })).toBe(false);
  });

  onDisk(diskName('cleanup-worktree isUnder sees a short-form child under its long-form root'), () => {
    const { long, short } = disk!;
    fs.mkdirSync(path.join(long, 'wts', 'a'), { recursive: true });
    expect(isUnder(path.join(short, 'wts', 'a'), path.join(long, 'wts'))).toBe(true);
    expect(isUnder(path.join(long, 'wts', 'a'), path.join(short, 'wts'))).toBe(true);
  });

  onDisk(diskName('lockToken gives one evidence store one token in both spellings, also before its folder exists'), () => {
    const { long, short } = disk!;
    expect(lockToken(path.join(short, 'store', 'gate-evidence.json'))).toBe(lockToken(path.join(long, 'store', 'gate-evidence.json')));
    fs.mkdirSync(path.join(long, 'store2'));
    expect(lockToken(path.join(short, 'store2', 'gate-evidence.json'))).toBe(lockToken(path.join(long, 'store2', 'gate-evidence.json')));
  });
});

describe('a ~N folder name in a main tree path (CI-00fea25, every platform)', () => {
  it("a queue agent's shell write of the main tree's CLAUDE.md keeps the control-file deny and its reason", () => {
    const root = path.join(temp('rs-83-guard-'), 'RUNNER~1');
    const data = path.join(root, 'q');
    const wt = path.join(root, 'wt');
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(wt);
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({}));
    const command = `echo x > "${path.join(root, 'CLAUDE.md')}"`;
    // HF2-OWNER (B3a): a ~N name stands for one folder, so a write far from the owner records no longer trips that check
    // (it answered this line first before); the control-file deny below is what holds.
    expect(ownerRecordShellFinding(command, { folderOf: () => data, cwd: wt })).toBeNull();
    const p = HK.read({ agent_type: 'ravenseat:track', agent_id: 'a-83', tool_name: 'Bash', tool_input: { command }, cwd: wt });
    const r = decideShell(p, {
      k: { baseBranch: 'main', branchPrefix: 'queue/', root, controlFiles: { guard: true } },
      guardedTypes: () => TG.queueAgentTypes(),
      git: () => null,
      dataFolder: () => data,
      configFile: () => configFile,
      env: { ...process.env, QUEUE_ROOT: root, QUEUE_CONFIG: configFile, QUEUE_FOLDER: data },
      readEnvironment: () => null,
      logSecretRead: () => undefined,
    });
    expect(r.decision).toBe('deny');
    // Before the fix the owner record deny won (rule owner-record-write); the control-file rule and reason must.
    expect(r.rule).toBe('control-file');
    expect(r.reason).toMatch(/CLAUDE\.md/);
  });
});
