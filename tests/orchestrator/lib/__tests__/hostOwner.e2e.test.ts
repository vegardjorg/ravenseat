/* e2e-ok: runs queue.mjs, setup.mjs, merge-track.mjs and one real board in a temporary folder (the call sites of HOST-OWNER-1, and a click that must pass the running board's process) */
// =============================================================
// hostOwner.e2e.test.ts: the owner check at its real entries (HOST-OWNER-1, HOST-OWNER-2): queue.mjs, setup.mjs,
// merge-track.mjs and the board, and who becomes the host after "orchestrator stop".The rules are in hostOwner.test.ts. The commands see a made list of the programs above them (helpers/programsAbove.cjs),
// except the board's click, which reads the machine's own list with everything above the board cut off, as when the terminal
// that started it is closed. So the answers are the same when the suite runs under Codex or Antigravity.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import * as AG from './antigravitySessionRows';
import * as CX from './codexSessionRows';
import { boardOpen, boardOrigin, START_LINE } from './boardKey';
import { startBoard } from './helpers/startBoard';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = createRequire(import.meta.url);
const APB = load(path.join(SCRIPTS, 'lib', 'agentPushBlock.js'));
const CL = load(path.join(SCRIPTS, 'lib', 'clients', 'index.js'));
const UNDER_CODEX = 'bash.exe,codex.exe,WindowsTerminal.exe';
const UNDER_AGY = 'bash.exe,agy.exe,WindowsTerminal.exe';
const UNCLEAR = 'bash.exe';
const TASK = { id: 'EX-1', title: 'A small thing', mission: 'Change one line.', class: 'K', domain: 'docs', project: 'example', status: 'waiting' };

let root = '';
let folder = '';
let config = '';
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-owner-'));
  folder = path.join(root, 'q');
  config = path.join(root, 'queue.config.json');
  fs.mkdirSync(folder);
  fs.writeFileSync(config, '{}\n');
  seedQueue(folder, { tasks: [TASK] });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const recordHost = (host: string) => fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify({ session: 'orch', updated: new Date().toISOString(), event: 'pulse', host }));
const envOf = (above: string, set: Record<string, string> = {}) =>
  cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl'), DISABLE_UPDATES: '1', TEST_PROGRAMS_ABOVE: above, ...set });
const run = (script: string, args: string[], above: string, set: Record<string, string> = {}) => runNode(path.join(SCRIPTS, script), args, { cwd: root, env: envOf(above, set) });
const state = () => fs.readFileSync(path.join(folder, 'queue.json'), 'utf8') + fs.readFileSync(config, 'utf8');

describe('owner calls at the real entries', { timeout: 180_000 }, () => {
  it('queue.mjs refuses them under Codex before the command runs, and changes nothing', () => {
    fs.writeFileSync(config, '{ "privatePaths": [{ "path": "notes/", "read": false }] }\n');
    // A project's own card that shares the queue files: no built-in card does.
    const cards = path.join(root, 'docs', 'queue', 'checks', 'suggestions');
    fs.mkdirSync(cards, { recursive: true });
    fs.writeFileSync(path.join(cards, 'mine.md'), '---\ntitle: T\ncategory: security\npriority: low\nwhy: W\naction: setting\nsetting: share.queueData\n---\n');
    const before = state();
    for (const args of [
      ['checks', 'turn-on', 'mine'],
      ['private', 'add', 'notes/'],
      ['secrets', 'ignore', '0123456789abcdef'],
      ['add', '--json', '{"id":"EX-2","title":"T","mission":"M","added_by":"owner"}'],
      ['away', 'on', '--by', 'owner'],
      ['edit', 'EX-1', '--add-files', 'a.js', '--by', 'owner'],
      ['plugins', 'pair', 'phone', '--may', 'owner-answer'],
      ['settings', 'set', 'baseGate.enabled', 'false'],
      ['share', 'on', '--public-ok', '--yes'],
      ['backup', 'restore', 'D:/x', '--yes'],
    ]) {
      const r = run('queue.mjs', args, UNDER_CODEX);
      expect(r.code, r.out).toBe(1);
      expect(r.stderr, args.join(' ')).toMatch(/^Refused: .* runs under "codex"\. The owner does it on the board or in your own terminal/);
      expect(r.stdout).toBe('');
    }
    expect(state()).toBe(before);
  });

  it('with Codex recorded, RAVENSEAT_SURFACE=board alone is refused, and the same call from the owner\'s terminal is written', () => {
    recordHost('codex');
    const args = ['settings', 'set', 'secretScan.enabled', 'off'];
    const r = run('queue.mjs', args, UNCLEAR, { RAVENSEAT_SURFACE: 'board' });
    expect(r.code, r.out).toBe(1);
    expect(r.stderr).toMatch(/^Refused: .*the recorded host is "codex"/);
    // The same from a paired chat ends with the inbox's own code (pluginInbox.js EXIT_REFUSED), so it is not tried again.
    const chat = run('queue.mjs', ['approve', 'EX-1', '--by', 'owner'], UNCLEAR, { RAVENSEAT_CHAT: 'phone:1' });
    expect(chat.code, chat.out).toBe(20);
    expect(chat.stderr).toMatch(/^Refused: .*the recorded host is "codex"/);
    const ok = run('queue.mjs', args, 'pwsh.exe,WindowsTerminal.exe');
    expect(ok.code, ok.out).toBe(0);
    expect(JSON.parse(fs.readFileSync(config, 'utf8')).secretScan.enabled).toBe(false);
  });

  it('setup.mjs and merge-track.mjs refuse the same way, and the board does not start', () => {
    const cases: [string, string[], RegExp][] = [
      ['setup.mjs', ['--preset', 'solo', '--i-understand', '--by', 'owner', '--target', root], /^Refused: "setup --i-understand" .* runs under/],
      ['setup.mjs', ['--client', 'codex', '--undo', 'x', '--apply'], /^Refused: "setup --undo --apply" .* runs under/],
      ['merge-track.mjs', ['queue/EX-1', '--allow-guard'], /^Refused: "merge-track --allow-guard" .* runs under/],
      ['queue-board.mjs', ['--no-open', '--port', '1'], /^The board was not started: this command runs under/],
    ];
    for (const above of [UNDER_CODEX, UNDER_AGY])
      for (const [script, args, text] of cases) {
        const r = run(script, args, above);
        expect(r.code, r.out).toBe(1);
        expect(r.stderr, script).toMatch(text);
        expect(r.stdout).toBe('');
      }
    expect(fs.existsSync(path.join(folder, 'board.key'))).toBe(false);
  });

  it('setup --target asks about the host the target project has recorded', () => {
    const target = path.join(root, 'other');
    const data = path.join(target, 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(target, 'queue.config.json'), '{ "dataFolder": "data" }\n');
    fs.writeFileSync(path.join(data, 'orchestrator.json'), JSON.stringify({ host: 'codex' }));
    const args = ['--update', '--target', target];
    const env = { QUEUE_FOLDER: '', QUEUE_CONFIG: '', QUEUE_ROOT: '' };
    const drop = Object.fromEntries(Object.entries(envOf(UNCLEAR)).filter(([k]) => !(k in env)));
    const r = runNode(path.join(SCRIPTS, 'setup.mjs'), args, { cwd: root, env: drop });
    expect(r.code, r.out).toBe(1);
    expect(r.stderr).toMatch(/^Refused: "setup --update" .*the recorded host is "codex"/);
  });

  it('scripts/install.mjs refuses under Codex and writes nothing, and still installs from the owner\'s terminal', () => {
    const target = path.join(root, 'vendored');
    fs.mkdirSync(target);
    const install = (above: string) => run(path.join('..', '..', '..', 'scripts', 'install.mjs'), [target, '--overwrite'], above);
    const r = install(UNDER_CODEX);
    expect(r.code, r.out).toBe(1);
    expect(r.stderr).toMatch(/^Refused: "setup --settings --overwrite" .* runs under/);
    expect(fs.readdirSync(target)).toEqual([]);
    const ok = install('pwsh.exe,WindowsTerminal.exe');
    expect(ok.code, ok.out).toBe(0);
    expect(fs.existsSync(path.join(target, '.claude', 'settings.json'))).toBe(true);
  });

  it.runIf(process.platform === 'win32')('the Windows query takes each program of a chain that is a loop once', () => {
    const { windowsScript } = load(path.join(SCRIPTS, 'lib', 'hostProcess.js'));
    // A made process table in place of the machine's: 11, 12, 13 and back to 11.
    const rows = [[11, 12], [12, 13], [13, 11]].map(([pid, ppid]) => `[pscustomobject]@{ ProcessId = ${pid}; ParentProcessId = ${ppid}; Name = 'p${pid}.exe' }`);
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `function Get-CimInstance { ${rows.join('; ')} }; ${windowsScript(11)}`], { encoding: 'utf8', windowsHide: true, env: envOf(UNCLEAR) });
    expect(JSON.parse(r.stdout).map((p: { pid: number }) => p.pid), r.stderr).toEqual([11, 12, 13]);
  });

  it('with Claude Code recorded, queue.mjs, merge-track.mjs and setup.mjs answer as before the check, also on an unclear chain', () => {
    recordHost('claude');
    fs.writeFileSync(config, '{ "privatePaths": [{ "path": "notes/", "read": false }] }\n');
    const cases = (id: string): [string, string[], number, RegExp][] => [
      ['queue.mjs', ['private', 'add', 'notes/'], 0, /^notes\/ is private: /],
      ['queue.mjs', ['add', '--json', JSON.stringify({ ...TASK, id, status: undefined, added_by: 'owner' })], 0, new RegExp(`^Added: ${id}\n`)],
      // merge-track's own next stop: this temporary folder has no git identity.
      ['merge-track.mjs', ['queue/EX-1', '--allow-guard'], 3, /^The identity guard stopped the merge/],
      ['setup.mjs', ['--preset', 'solo', '--i-understand', '--by', 'owner', '--target', root, '--dry'], 0, /^\[DRY\] Preset solo/],
    ];
    for (const [above, id] of [['bash.exe,claude.exe,WindowsTerminal.exe', 'EX-2'], [UNCLEAR, 'EX-3']])
      for (const [script, args, code, text] of cases(id)) {
        const r = run(script, args, above);
        expect(r.out, `${script} ${above}`).toMatch(text);
        expect(r.code, r.out).toBe(code);
      }
    expect(JSON.parse(fs.readFileSync(config, 'utf8')).privatePaths).toEqual(['notes/']);
  });

  it('after "orchestrator stop" an unclear chain is refused the host and the owner\'s calls only when another client was the last one, also with two queues', () => {
    expect(CL.otherHostMarker({ cwd: root, folder })).toBeNull(); // no git repo yet
    copyRepo(root);
    const cursor = path.join(folder, 'orchestrator.json');
    const marker = path.join(root, '.git', 'ravenseat-host');
    recordHost('codex');
    // The other queue first: a queue writes its own line last.
    const other = path.join(root, 'q2', 'orchestrator.json');
    fs.mkdirSync(path.dirname(other));
    fs.copyFileSync(cursor, other);
    for (const c of [other, cursor]) expect(APB.syncHost(root, 'codex', c)).toBeNull();
    const ownerCall = () => run('queue.mjs', ['edit', 'EX-1', '--add-files', 'a.js', '--by', 'owner'], UNCLEAR);
    const pulse = (above: string) => run('queue.mjs', ['orchestrator', 'pulse', '--session', 'new'], above);
    const stop = () => expect(run('queue.mjs', ['orchestrator', 'stop'], UNCLEAR).code).toBe(0);
    stop();
    const refused = pulse(UNCLEAR);
    expect(refused.code, refused.out).toBe(1);
    expect(refused.stderr).toMatch(/last recorded host was another client.*an ordinary terminal window.*Only the owner deletes .*ravenseat-host, never an agent/);
    expect(fs.existsSync(cursor)).toBe(false);
    const said = ownerCall();
    expect(said.code, said.out).toBe(1);
    expect(said.stderr).toMatch(/^Refused: .*the last recorded host was another client/);
    // Which marker counts: this queue's, one that names no cursor and one that cannot be read; not another queue's.
    const left = () => CL.otherHostMarker({ cwd: root, folder }) !== null;
    const own = fs.readFileSync(marker, 'utf8');
    expect(left()).toBe(true);
    fs.writeFileSync(marker, `x\n${path.join(root, 'other', 'orchestrator.json')}\n`);
    expect(left()).toBe(false);
    fs.writeFileSync(marker, 'x\n');
    expect(left()).toBe(true);
    fs.rmSync(marker);
    expect(left()).toBe(false);
    fs.mkdirSync(marker);
    expect(left()).toBe(true);
    fs.rmdirSync(marker);
    fs.writeFileSync(marker, own);
    // Claude Code takes over with another command than `orchestrator pulse`, so it is the last host now.
    const check = run('queue.mjs', ['pulse-check', '--scratchpad', path.join(root, 's')], 'bash.exe,claude.exe,WindowsTerminal.exe', { QUEUE_SESSION: 'two' });
    expect(fs.existsSync(cursor), check.out).toBe(true);
    expect(JSON.parse(fs.readFileSync(cursor, 'utf8')).host, check.out).toBe('claude');
    // Only the other queue is named now.
    expect(fs.readFileSync(marker, 'utf8').trim().split('\n').slice(1)).toEqual([other]);
    stop();
    expect(ownerCall().code).toBe(0);
    const ok = pulse(UNCLEAR);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.stdout).toContain('host claude');
    // A recorded Claude Code answers by itself, whatever the marker says.
    fs.writeFileSync(marker, own);
    expect(ownerCall().stderr).not.toContain('Refused:');
  });

  // The hook (saidYes with use) and the command after it (check), with the real git of the task's branch.
  it.each(['codex', 'antigravity'])('AGY-FIX-GUARDS-1, %s: a short yes after a merge guard stop counts for the commit that was stopped, and for no other', (client) => {
    const { saidYes, check } = load(path.join(SCRIPTS, 'lib', 'approval', 'hostOwner.js'));
    const repo = path.join(root, 'repo');
    copyRepo(repo, { extraBranch: { name: 'queue/EX-1', files: { 'a.txt': 'a\n' }, message: 'a' } });
    const tip = fs.readFileSync(path.join(repo, '.git', 'refs', 'heads', 'queue', 'EX-1'), 'utf8').trim();
    const args = ['EX-1', '--allow-guard', '--by', 'owner'];
    const argv = ['merge', ...args, '--owner-said', 'yes'];
    const command = `ravenseat ${argv.join(' ')}`;
    const above = ['bash.exe', client === 'codex' ? 'codex.exe' : 'agy.exe', 'WindowsTerminal.exe'].map((name, i) => ({ pid: 100 + i, ppid: 101 + i, name, cmd: name, started: 1000 - i }));
    const counts = (stopped: string, { question = 'Can EX-1 be merged now?', config = {} } = {}) => {
      const home = fs.mkdtempSync(path.join(root, 'home-'));
      const data = path.join(home, 'data'); // a new one each time: a removed one reads as lost records of used lines
      const at = new Date(Date.now() - 60_000).toISOString();
      seedQueue(data, { tasks: [{ ...TASK, status: 'review', blocks: [{ code: 'merge-guard', from: at, stop: { tip: stopped, at } }] }] });
      const transcript = client === 'codex' ? CX.writeSession(home, [CX.asks(question), ...CX.says('yes'), CX.runs(command)]) : AG.writeTranscript(home, [AG.asks(question), AG.says('yes'), AG.runs(command)]);
      const env = client === 'codex' ? { CODEX_THREAD_ID: CX.THREAD } : { ANTIGRAVITY_CONVERSATION_ID: AG.CONV, ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.CONV };
      const k = { root: repo, branchPrefix: 'queue/', ...config };
      const hook = saidYes(command, { transcript, folder: data, config: k, use: true });
      const refused = check({ name: 'merge', args, config: k }, { list: () => above, host: client, board: () => null, pid: 100, folder: data, env, home, cwd: root, argv });
      return [hook, refused === null];
    };
    expect(counts(tip)).toEqual([true, true]);
    expect(counts('b'.repeat(40)), 'another commit').toEqual([false, false]);
    expect(counts(tip, { question: 'Can EX-2 be merged now?' }), 'another task').toEqual([false, false]);
    expect(counts(tip, { config: { branchPrefix: 'other/' } }), 'no such branch').toEqual([false, false]);
    expect(counts(tip, { config: { root: path.join(root, 'not-there') } }), 'git cannot run').toEqual([false, false]);
  });

  it('a click on the running board is written with Codex recorded and the board\'s terminal closed', async () => {
    // The machine's own list up to the board, and nothing above it: what is left when its terminal is gone.
    const closed = path.join(root, 'closed.cjs');
    fs.writeFileSync(
      closed,
      `const M = require('node:module');
const load = M._extensions['.js'];
M._extensions['.js'] = function (module, filename) {
  load.call(this, module, filename);
  if (!/[\\\\/]orchestrator[\\\\/]lib[\\\\/]hostProcess\\.js$/.test(filename)) return;
  const HP = module.exports;
  const real = HP.readProcesses;
  HP.readProcesses = () => {
    const list = HP.chainAbove(real() ?? []);
    return list.slice(0, list.findIndex((p) => /queue-board\\.mjs/.test(p.cmd)) + 1);
  };
};
`,
    );
    const env = envOf('real');
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --require "${closed.replace(/\\/g, '/')}"`;
    const board = await startBoard(root, env); // fails with the output, the key hidden, when the board does not start
    try {
      expect(START_LINE.test(board.output())).toBe(true);
      expect(boardOpen(board.output(), board.keyFile), board.output().replace(/#key=\S+/g, '#key=...')).not.toBeNull();
      recordHost('codex'); // Codex takes the queue over while the owner's board runs
      const r = await fetch(`${board.base}/api/setting`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-queue-key': board.key, ...boardOrigin(board.base) },
        body: JSON.stringify({ key: 'secretScan.enabled', value: 'off', confirm: 'weaken' }),
      });
      const text = await r.text();
      expect(r.status, text).toBe(200);
      expect(JSON.parse(fs.readFileSync(config, 'utf8')).secretScan.enabled, text).toBe(false);
    } finally {
      await board.stop();
    }
  });
});
