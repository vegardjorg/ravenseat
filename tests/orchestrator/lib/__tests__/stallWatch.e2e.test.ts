/* e2e-ok: runs queue.mjs pulse-check --stale and run --once in temporary repos (the CLI smoke of STALL-1) */
// =============================================================
// stallWatch.e2e.test.ts: the stall watch through the CLI (STALL-1), against a temporary queue and repo:
//   - `pulse-check --stale <min>` is read-only and exits 17 on a stale pulse, 0 on a fresh one (criterion 1);
//   - `run --once` refuses with exit 18 while a bound orchestrator pulsed within --live-min (criterion 3);
//   - `pulse-check --stale <min> --tick` on a drained queue sends nothing and starts no tick (criterion 4).
//   - HN-1: `orchestrator pulse` records the host client in the same marker (--host, refusal, same-session carry-over);
//     HOST-ID-1: under a codex program it stops, and the other commands go on with the marker unchanged.
// The rules themselves are unit tested in stallWatch.test.ts (and the host rules in clientContract.test.ts).
// =============================================================
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { project, registerTempCleanup, RESULT, task } from '../../__tests__/helpers/queueAttemptProject';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const GIT_ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];
const LOCK_FILE = '.lockRunOnce';

registerTempCleanup();
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

const minAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

/** A temporary repo and queue folder; the orchestrator marker is `cursor`, the queue may be drained. */
function setup({ cursor, drained = false }: { cursor: object; drained?: boolean }) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-stall-')));
  temps.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const gitEnv = cleanEnvNoGit();
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...GIT_ID, ...args], { env: gitEnv, stdio: 'ignore', timeout: 30_000 });
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git(['add', 'README.md']);
  git(['commit', '-q', '-m', 'init']);
  seedQueue(folder, { extra: drained ? { drain: { since: '2026-12-14T08:00:00.000Z', reason: 'night' } } : {} });
  fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify(cursor, null, 2) + '\n');
  const alertFile = path.join(folder, 'alert.txt');
  const notifyCode = `require('fs').appendFileSync(${JSON.stringify(alertFile)}, process.argv[1] + '\\n')`;
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off', notify: { command: [process.execPath, '-e', notifyCode] } }),
  );
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    QUEUE_STUCK_PIGGYBACK: 'off',
    TZ: 'UTC',
  });
  const run = (args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      execFile(process.execPath, [QUEUE_MJS, ...args], { cwd: repo, env: { ...env, ...extra }, timeout: 90_000, encoding: 'utf8' }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, out: `${stdout ?? ''}\n${stderr ?? ''}` });
      });
    });
  const snapshot = () =>
    Object.fromEntries(
      fs
        .readdirSync(folder)
        .filter((f) => f !== 'repo')
        .sort()
        .map((f) => [f, fs.statSync(path.join(folder, f)).isFile() ? fs.readFileSync(path.join(folder, f), 'utf8') : 'dir']),
    );
  return { folder, alertFile, env, run, snapshot };
}

describe('stall watch through the CLI (STALL-1)', { concurrent: true, timeout: 120_000 }, () => {
  it('pulse-check --stale is read-only: exit 17 on a pulse older than N minutes, exit 0 on a fresh one', async () => {
    const stale = setup({ cursor: { session: 'orch', updated: minAgo(45), event: 'pulse-check', session_id: 'fake-session' } });
    const before = stale.snapshot();
    const r = await stale.run(['pulse-check', '--stale', '30']);
    expect(r.code, r.out).toBe(17);
    expect(r.out).toMatch(/STALE: the orchestrator's last pulse was 45 min ago/);
    expect(stale.snapshot()).toEqual(before);

    const fresh = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse-check' } });
    const f = await fresh.run(['pulse-check', '--stale', '30']);
    expect(f.code, f.out).toBe(0);
    expect(f.out).toMatch(/FRESH: /);
  });

  it('run --once refuses (exit 18) while a bound orchestrator pulsed within --live-min, and takes no lock', async () => {
    const live = setup({ cursor: { session: 'orch', updated: minAgo(3), event: 'fill', session_id: 'fake-session' } });
    const before = live.snapshot();
    const r = await live.run(['run', '--once', '--dry-run', '--live-min', '30']);
    expect(r.code, r.out).toBe(18);
    expect(r.out).toMatch(/STOP: another orchestrator is active/);
    expect(fs.existsSync(path.join(live.folder, LOCK_FILE))).toBe(false);
    expect(live.snapshot()).toEqual(before);
  });

  it('pulse-check --stale --tick on a drained queue: no alert, no tick, the queue stays stopped', async () => {
    const drained = setup({ cursor: { session: 'orch', updated: minAgo(90), event: 'pulse-check' }, drained: true });
    const before = drained.snapshot();
    const r = await drained.run(['pulse-check', '--stale', '30', '--tick']);
    expect(r.code, r.out).toBe(17);
    expect(r.out).toMatch(/drained/);
    expect(r.out).not.toMatch(/RUN --once/);
    expect(fs.existsSync(drained.alertFile)).toBe(false);
    expect(drained.snapshot()).toEqual(before);
  });

  it('pulse-check --stale --tick on a stale pulse: one alert per stale period and a run --once tick each time', async () => {
    const stale = setup({ cursor: { session: 'orch', updated: minAgo(50), event: 'pulse-check', session_id: 'fake-session' } });
    const first = await stale.run(['pulse-check', '--stale', '30', '--tick']);
    expect(first.code, first.out).toBe(17);
    expect(first.out).toMatch(/ALERT sent through notify\.command/);
    expect(first.out).toMatch(/TICK: run --once --live-min 30 \(no --auto-merge/);
    expect(first.out).toMatch(/RUN --once: received 0, merged 0/);
    // A second tick never alerts again: the same stale period says "already sent" (lib/stallWatch.js staleTick, unit
    // tested); until the tick's own steps stop writing the marker (the context.mjs wiring, QUEUE_TICK), the first tick's
    // fill may have made the pulse look fresh, which alerts nothing either.
    const second = await stale.run(['pulse-check', '--stale', '30', '--tick']);
    expect([0, 17], second.out).toContain(second.code);
    expect(second.out).not.toMatch(/ALERT sent/);
    const alerts = fs.readFileSync(stale.alertFile, 'utf8').trim().split('\n');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/^Ravenseat: the orchestrator has not pulsed for 50 min/);
  });
});

// HN-1 (owner 18.12): the takeover records the host client in the marker. The rules (lib/clients/index.js currentHost,
// cursorHost) are unit tested in clientContract.test.ts; here the CLI wiring: `orchestrator pulse` writes `host`, refuses a
// client without host: true and leaves the marker unchanged, and the same session carries the recorded host.
describe('the orchestrator marker records the host (HN-1)', { concurrent: true, timeout: 120_000 }, () => {
  const NO_HOST = { RAVENSEAT_HOST: '', QUEUE_SESSION: '', QUEUE_TICK: '' };
  const marker = (folder: string) => fs.readFileSync(path.join(folder, 'orchestrator.json'), 'utf8');
  // Codex cannot host today (lib/clients/index.js ENTRIES); the refusal names it.
  const REFUSED = /Client "codex" cannot host the orchestrator here/;

  it('--host records the host; a non-host from RAVENSEAT_HOST or --host exits non-zero and leaves the marker unchanged', async () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse' } });
    const ok = await s.run(['orchestrator', 'pulse', '--session', 'orch', '--host', 'Claude'], NO_HOST);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(/Orchestrator marker: "orch", host claude,/);
    expect(JSON.parse(marker(s.folder))).toMatchObject({ session: 'orch', host: 'claude' });
    const before = marker(s.folder);
    for (const [args, extra] of [
      [['orchestrator', 'pulse', '--session', 'orch'], { ...NO_HOST, RAVENSEAT_HOST: 'codex' }],
      [['orchestrator', 'pulse', '--session', 'orch', '--host', 'codex'], NO_HOST],
    ] as const) {
      const r = await s.run([...args], extra);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(REFUSED);
      expect(marker(s.folder)).toBe(before);
    }
  });

  it('the same session carries the recorded host; a new session does not inherit it', async () => {
    // A recorded host that cannot host (a hand edit): the same live session carries it, so its pulse is refused and the
    // marker stays as it was ...
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse', host: 'codex' } });
    const before = marker(s.folder);
    const same = await s.run(['orchestrator', 'pulse', '--session', 'orch'], NO_HOST);
    expect(same.code, same.out).not.toBe(0);
    expect(same.out).toMatch(REFUSED);
    expect(marker(s.folder)).toBe(before);
    // ... while a new session records the default host, and its next pulse without --host keeps it. (From a recorded codex
    // that depends on the programs above the command, HOST-ID-1: 'from a recorded codex ...' below.)
    const n = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse' } });
    const fresh = await n.run(['orchestrator', 'pulse', '--session', 'orch 2'], NO_HOST);
    expect(fresh.code, fresh.out).toBe(0);
    expect(JSON.parse(marker(n.folder))).toMatchObject({ session: 'orch 2', host: 'claude' });
    const again = await n.run(['orchestrator', 'pulse', '--session', 'orch 2'], NO_HOST);
    expect(again.code, again.out).toBe(0);
    expect(JSON.parse(marker(n.folder))).toMatchObject({ session: 'orch 2', host: 'claude' });
  });

  // HOST-ID-1 through the real entry and the real process list: a program named codex starts the command. The programs
  // are small scripts behind node in the client's own package folder, which is how an npm install of either client runs.
  const PACKAGE_SCRIPT = { codex: '@openai/codex/bin/codex.js', claude: '@anthropic-ai/claude-code/cli.js' };
  const under = (s: { folder: string; env: NodeJS.ProcessEnv }, programs: (keyof typeof PACKAGE_SCRIPT)[], args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const files = programs.map((name) => {
        const file = path.join(s.folder, 'node_modules', PACKAGE_SCRIPT[name]);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
          file,
          "const r = require('node:child_process').spawnSync(process.execPath, process.argv.slice(2), { stdio: 'inherit', windowsHide: true });\nprocess.exit(r.status ?? 1);\n",
        );
        return file;
      });
      execFile(process.execPath, [...files, QUEUE_MJS, ...args], { cwd: path.join(s.folder, 'repo'), env: { ...s.env, ...NO_HOST }, timeout: 90_000, encoding: 'utf8' }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr });
      });
    });

  it('orchestrator pulse stops when a codex program is above it, also with a claude program in between', async () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse', host: 'claude' } });
    const before = marker(s.folder);
    for (const programs of [['codex'], ['codex', 'claude']] as const) {
      const r = await under(s, [...programs], ['orchestrator','pulse', '--session', 'orch 2', '--host', 'claude']);
      expect(r.code, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toMatch(/This command runs under "codex", so it cannot make "claude" the orchestrator's host/);
      expect(marker(s.folder)).toBe(before);
    }
  });

  it('an expired claude marker under its old name is checked again: orchestrator pulse without --session stops', async () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(150), event: 'pulse', host: 'claude' } });
    const before = marker(s.folder);
    const r = await under(s, ['codex'], ['orchestrator', 'pulse']);
    expect(r.code, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toMatch(/This command runs under "codex"/);
    expect(marker(s.folder)).toBe(before);
  });

  it('start, set, fill and pulse-check go on: the recorded host is unchanged, and one line says so', async () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse', host: 'claude' } });
    seedQueue(s.folder, { tasks: [{ id: 'EX-1', title: 'A small thing', mission: 'Change one line.', class: 'K', domain: 'docs', project: 'example', status: 'waiting' }] });
    const before = marker(s.folder);
    const status = () => JSON.parse(fs.readFileSync(path.join(s.folder, 'queue.json'), 'utf8')).tasks[0].status;
    for (const [args, after] of [
      [['start', 'EX-1'], 'running'],
      [['set', 'EX-1', 'review'], 'review'],
      [['fill', '--scratchpad', s.folder], 'review'],
      [['pulse-check'], 'review'],
    ] as const) {
      const r = await under(s, ['codex'], [...args, '--session', 'orch 2']);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stderr.match(/NOTE: the orchestrator marker is unchanged \(host claude\): This command runs under "codex"/g), r.stderr).toHaveLength(1);
      expect(status()).toBe(after);
      expect(marker(s.folder)).toBe(before);
    }
  });

  it('receive, resume and triage go on under codex too, with a real delivery: the same one line, the marker unchanged', async () => {
    const p = project([task('A'), task('B')], { gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off' });
    expect(p.run(['start', 'A']).code).toBe(0);
    p.branch('A');
    p.report('A', RESULT('A'));
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ session: 'orch', updated: minAgo(5), event: 'pulse', host: 'claude' }));
    const before = marker(p.folder);
    for (const [args, done] of [
      [['receive', 'A'], () => expect(p.find('A').status).toBe('review')],
      [['resume', 'A', '--reason', 'context'], (out: string) => expect(out).toContain('RESUME A-r1 (context)')],
      [['triage', 'B', '--verdict', 'ready'], () => expect(p.find('B').triage).toMatchObject({ verdict: 'ready' })],
    ] as const) {
      const r = await under(p, ['codex'], [...args, '--session', 'orch 2']);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stderr.match(/NOTE: the orchestrator marker is unchanged \(host claude\): This command runs under "codex"/g), r.stderr).toHaveLength(1);
      expect(marker(p.folder)).toBe(before);
      done(r.stdout);
    }
  });

  // The real pulseCursor and marker file, with the programs above passed in: which ones run this test is not known here.
  it('from a recorded codex a new session takes over in the owner\'s terminal, and not on an unclear chain', () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse', host: 'codex' } });
    const before = marker(s.folder);
    const script = path.join(s.folder, 'pulse.mjs');
    const context = pathToFileURL(path.join(path.dirname(QUEUE_MJS), 'cli', 'context.mjs')).href;
    fs.writeFileSync(
      script,
      `const { pulseCursor } = await import(${JSON.stringify(context)});\n` +
        "try { pulseCursor('pulse', { strict: true, above: () => ({ clients: [], complete: process.argv.includes('--complete') }) }); }\n" +
        'catch (e) { console.log(e.message); }\n',
    );
    const pulse = (...more: string[]) =>
      execFileSync(process.execPath, [script, 'orchestrator', 'pulse', '--session', 'orch 2', ...more], { cwd: path.join(s.folder, 'repo'), env: { ...s.env, ...NO_HOST }, encoding: 'utf8', timeout: 60_000 });
    expect(pulse()).toMatch(/The recorded host is "codex"/);
    expect(marker(s.folder)).toBe(before);
    expect(pulse('--complete')).toBe('');
    expect(JSON.parse(marker(s.folder))).toMatchObject({ session: 'orch 2', host: 'claude' });
  });

  it('orchestrator programs prints a process number and a name per line, and changes nothing', async () => {
    const s = setup({ cursor: { session: 'orch', updated: minAgo(5), event: 'pulse', host: 'claude' } });
    const before = marker(s.folder);
    const r = await under(s, ['codex'], ['orchestrator', 'programs']);
    expect(r.code, r.stderr).toBe(0);
    const lines = r.stdout.trimEnd().split(/\r?\n/);
    expect(lines[0]).toMatch(/^\d+ (?:node|MainThread)(?:\.exe)?$/); // the codex.js of this test, without its script's name
    for (const l of lines) expect(l).toMatch(/^\d+ [^\\/]+$/);
    expect(r.stdout).not.toContain('codex.js');
    expect(marker(s.folder)).toBe(before);
  });

  it('only orchestrator pulse makes the strict call', () => {
    const cli = path.join(path.dirname(QUEUE_MJS), 'cli');
    const callers = (fs.readdirSync(cli, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.mjs') && path.basename(f) !== 'context.mjs')
      .map((f) => ({ f: f.replace(/\\/g, '/'), calls: fs.readFileSync(path.join(cli, f), 'utf8').match(/^.*\bpulseCursor\(.*$/gm) ?? [] }))
      .filter((x) => x.calls.length);
    expect(callers.map((x) => x.f).sort()).toEqual([
      'merge/receiveChecks.mjs', 'merge/receiveRecord.mjs', 'orchestrator.mjs', 'pulseCheck.mjs', 'run.mjs', 'taskEdit.mjs', 'triage.mjs',
    ]);
    expect(callers.filter((x) => x.calls.some((c) => c.includes('strict'))).map((x) => x.f)).toEqual(['orchestrator.mjs']);
  });
});
