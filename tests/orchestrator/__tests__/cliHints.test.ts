// =============================================================
// cliHints.test.ts: CLI slips get a hint, not a dead end (CMD-HINTS-1).
//   - `settings set baseGate.enabled false`: a true/false choice row takes true/false/yes/no as on/off
//     (cli/settings.mjs choiceAlias), so the value is understood and the weakening rule prints the exact command
//   - `edit <id> --remove-files a,b`: refused with the exact `--files` command that keeps the rest (cli/taskEdit.mjs)
//   - `resume` without --scratchpad: scratchpadHint (cli/tracks.mjs) gives the command with the last scratchpad
//   - `resolve X.q1` when the question is X: questionIdSlip (cli/tracks.mjs) gives the command with the right id
// The CLI runs as a real process against a temporary queue (as settingsCli.test.ts); the two helpers run in a child,
// since the cli modules read the argv and the config when they load.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const TRACKS = pathToFileURL(path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'tracks.mjs')).href;
const SETTINGS = pathToFileURL(path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'settings.mjs')).href;
let root = '';
let env: NodeJS.ProcessEnv = {};
const configFile = () => path.join(root, 'queue.config.json');
const queueJson = () => JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8'));

/** Runs node with the args async (spawnSync blocks the vitest worker on a loaded machine). */
const node = (args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, args, { cwd: root, env });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });
const ravenseat = (args: string[]) => node([QUEUE, ...args]);
/** Evaluates `expr` in a child that has imported cli/tracks.mjs as T and cli/settings.mjs as S; returns its JSON. */
const helper = async (expr: string) => {
  const code = `const T = await import(${JSON.stringify(TRACKS)}); const S = await import(${JSON.stringify(SETTINGS)}); console.log(JSON.stringify(${expr}));`;
  const r = await node(['--input-type=module', '-e', code]);
  expect(r.code, r.err).toBe(0);
  return JSON.parse(r.out.trim().split('\n').at(-1) ?? 'null');
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-hints-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: path.join(root, 'q'),
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  delete env.QUEUE_SESSION;
  delete env.QUEUE_SCRATCHPAD;
  fs.writeFileSync(configFile(), '{\n  "mode": "full"\n}\n');
  seedQueue(path.join(root, 'q'), {
    mode: 'full',
    tasks: [{ id: 'EX-1', title: 'One', mission: 'Do one.', domain: 'cli', class: 'K', owned_files: ['src/a.js', 'src/b.js', 'src/c.js'] }] as any,
  });
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('settings set: true/false on a true/false choice row', () => {
  it('baseGate.enabled false is understood as off: the weakening warning names a command that works', async () => {
    const r = await ravenseat(['settings', 'set', 'baseGate.enabled', 'false']);
    const text = r.out + r.err;
    expect(r.code).toBe(1);
    expect(text).not.toContain('takes auto, on or off');
    expect(text).toContain('STOP: this weakens a guard (baseGate.enabled');
    expect(text).toContain('settings set baseGate.enabled off --i-understand --by owner');
    const ok = await ravenseat(['settings', 'set', 'baseGate.enabled', 'false', '--i-understand', '--by', 'owner']);
    expect(ok.code, ok.out + ok.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).baseGate.enabled).toBe(false);
  });

  it('choiceAlias maps only on a true/false choice row, and leaves other values and rows alone', async () => {
    const r = await helper(`[
      S.choiceAlias({ type: 'choice', choices: ['auto', true, false] }, 'False'),
      S.choiceAlias({ type: 'choice', choices: ['auto', true, false] }, 'yes'),
      S.choiceAlias({ type: 'choice', choices: ['auto', true, false] }, 'auto'),
      S.choiceAlias({ type: 'choice', choices: ['a', 'b'] }, 'false'),
      S.choiceAlias({ type: 'onoff' }, 'false'),
    ]`);
    expect(r).toEqual(['off', 'on', 'auto', 'false', 'false']);
  });
});

describe('edit --remove-files', () => {
  it('is refused with the exact --files command that keeps the rest; nothing changes', async () => {
    const before = queueJson().tasks[0].owned_files;
    const r = await ravenseat(['edit', 'EX-1', '--remove-files', 'src/b.js,src/x.js']);
    const text = r.out + r.err;
    expect(r.code).toBe(1);
    expect(text).toContain('edit has no --remove-files');
    expect(text).toContain('edit EX-1 --files "src/a.js,src/c.js"');
    expect(text).toContain('EX-1 does not own src/x.js');
    expect(queueJson().tasks[0].owned_files).toEqual(before);
  });

  it('an unknown task is named', async () => {
    const r = await ravenseat(['edit', 'EX-9', '--remove-files', 'src/a.js']);
    expect(r.code).toBe(1);
    expect(r.out + r.err).toContain('Unknown task EX-9');
  });
});

describe('resume without --scratchpad: scratchpadHint', () => {
  it('repeats the command with the newest saved scratchpad, and is empty when none was saved', async () => {
    const r = await helper(`[
      T.scratchpadHint({ tasks: [
        { id: 'A', started: '2026-12-01T00:00:00Z', scratchpad: 'C:/old' },
        { id: 'B', started: '2026-12-10T00:00:00Z', scratchpad: 'C:/new pad' },
        { id: 'C', started: '2026-12-11T00:00:00Z' },
      ] }, ['resume', 'EX-1', '--reason', 'fix']),
      T.scratchpadHint({ tasks: [{ id: 'A' }] }, ['resume', 'EX-1']),
    ]`);
    expect(r[0]).toContain('resume EX-1 --reason fix --scratchpad "C:/new pad"');
    expect(r[1]).toBe('');
  });
});

describe('resolve with a suffixed question id: questionIdSlip', () => {
  it('names the real question id and the command with it fixed; a real id or an unknown one is no slip', async () => {
    const r = await helper(`[
      T.questionIdSlip({ question: { 'QUICK-FAIL-2': {} } }, ['QUICK-FAIL-2.q1'], ['resolve', 'QUICK-FAIL-2.q1', '--choice', '1']),
      T.questionIdSlip({ question: { 'QUICK-FAIL-2': {}, 'QUICK-FAIL-2.q1': {} } }, ['QUICK-FAIL-2.q1'], ['resolve', 'QUICK-FAIL-2.q1']),
      T.questionIdSlip({ question: { 'QUICK-FAIL-2': {} } }, ['QUICK-FAIL-2'], ['resolve', 'QUICK-FAIL-2']),
      T.questionIdSlip({ question: {} }, ['OTHER.q1'], ['resolve', 'OTHER.q1']),
      T.questionIdSlip({ question: { 'X-1': {} } }, ['X-1#2'], ['resolve', 'X-1#2', '--answer', 'go on']),
    ]`);
    expect(r[0]).toContain('QUICK-FAIL-2.q1 is not a question; the question is QUICK-FAIL-2.');
    expect(r[0]).toContain('resolve QUICK-FAIL-2 --choice 1');
    expect(r.slice(1, 4)).toEqual([null, null, null]);
    expect(r[4]).toContain('resolve X-1 --answer "go on"');
  });
});

// example-RV21: the two helpers above run on their own; these run the real commands, so an unwired CLI path turns red.
describe('the CLI paths of the two hints', () => {
  it('resume without --scratchpad prints the command again with the last saved scratchpad', async () => {
    seedQueue(path.join(root, 'q'), {
      mode: 'full',
      tasks: [
        { id: 'EX-1', title: 'One', mission: 'Do one.', domain: 'cli', class: 'K', status: 'running' },
        { id: 'EX-2', title: 'Two', mission: 'Do two.', domain: 'cli', class: 'K', started: '2026-12-10T00:00:00Z', scratchpad: 'C:/last pad' },
      ] as any,
    });
    const r = await ravenseat(['resume', 'EX-1']);
    const text = r.out + r.err;
    expect(r.code, text).not.toBe(0);
    expect(text).toContain('Needs --scratchpad <folder>');
    expect(text).toContain('resume EX-1 --scratchpad "C:/last pad"');
  });

  it('resolve with a suffixed question id is refused with the command for the real id; nothing is resolved', async () => {
    seedQueue(path.join(root, 'q'), {
      mode: 'full',
      extra: { question: { 'EX-1': { text: 'Which one?', choices: ['A', 'B'] } } },
      tasks: [{ id: 'EX-1', title: 'One', mission: 'Do one.', domain: 'cli', class: 'K' }] as any,
    });
    const r = await ravenseat(['resolve', 'EX-1.q1', '--choice', '1']);
    const text = r.out + r.err;
    expect(r.code, text).toBe(1);
    expect(text).toContain('EX-1.q1 is not a question; the question is EX-1.');
    expect(text).toContain('resolve EX-1 --choice 1');
    expect(queueJson().resolved).toEqual([]);
  });
});
