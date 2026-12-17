// =============================================================
// hooksCli.test.ts: user hooks as real processes (HOOKS-1): cli/hooks.mjs hooksMain (`ravenseat hooks`,
// `ravenseat hooks test <event>`) and lib/userHooks.js runAll through lib/doneCheck.js runDoneWhen's argv form.
//
// Locks: (1) an after.merge hook reads one ravenseat.hook.v1 JSON object on stdin with the task id, branch and merge
// sha; (2) a hook that crashes, hangs past its timeout or prints junk gives one log row and runAll returns;
// (3) `hooks test <event>` runs the configured command with a sample payload and prints its exit code, time and note;
// (4) `hooks` lists what is set and names a string cmd as a config error.
// Flow level: each hook is a small node script in a temp project root, run as a child process (no shell).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const UH = require('../../../plugin/scripts/orchestrator/lib/userHooks.js');
const { hooksMain, parseHooksArgs } = await import('../../../plugin/scripts/orchestrator/cli/hooks.mjs');

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** A temp project root with the given hook scripts under .ravenseat/hooks/. */
function project(scripts: Record<string, string>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookscli-')));
  temps.push(root);
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  for (const [name, body] of Object.entries(scripts)) fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', name), body);
  return root;
}
const cmd = (name: string) => [process.execPath, `.ravenseat/hooks/${name}`];
const readLog = (folder: string) =>
  fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const ECHO = `
import fs from 'node:fs';
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  fs.writeFileSync('got.json', input);
  fs.writeFileSync('event.txt', process.env.RAVENSEAT_HOOK_EVENT ?? '');
  console.log(JSON.stringify({ note: 'saw ' + JSON.parse(input).task.id }));
});
`;

describe('a real hook process', () => {
  it('after.merge: one v1 JSON object on stdin with the task id, branch and merge sha', () => {
    const root = project({ 'echo.mjs': ECHO });
    const folder = path.join(root, 'data');
    const { hooks } = UH.readHooks({ hooks: { 'after.merge': [{ cmd: cmd('echo.mjs') }] } });
    const payload = UH.buildPayload('after.merge', {
      projectRoot: root,
      baseBranch: 'main',
      task: { id: 'A-1', title: 'T', class: 'K', branch: 'queue/A-1', mergeSha: 'f00d', files: ['a.js'] },
    });
    const [r] = UH.runAll('after.merge', payload, { hooks, root, folder });
    expect(r).toMatchObject({ ok: true, exit: 0, note: 'saw A-1' });
    const text = fs.readFileSync(path.join(root, 'got.json'), 'utf8');
    expect(text.trim().split('\n')).toHaveLength(1);
    const got = JSON.parse(text);
    expect(got).toEqual(payload);
    expect(got).toMatchObject({ schema: 'ravenseat.hook.v1', event: 'after.merge', task: { id: 'A-1', branch: 'queue/A-1', mergeSha: 'f00d' } });
    expect(fs.readFileSync(path.join(root, 'event.txt'), 'utf8')).toBe('after.merge');
    expect(readLog(folder)).toHaveLength(1);
  });

  it('a crash, a hang past the timeout and junk output each give one log row, and the caller goes on', () => {
    const root = project({
      'crash.mjs': "throw new Error('boom');\n",
      'hang.mjs': 'setInterval(() => {}, 1000);\n',
      'junk.mjs': "console.log('hello, not json');\n",
    });
    const folder = path.join(root, 'data');
    const { hooks } = UH.readHooks({
      hooks: { 'after.push': [{ cmd: cmd('crash.mjs') }, { cmd: cmd('hang.mjs'), timeoutSec: 1 }, { cmd: cmd('junk.mjs') }] },
    });
    const t0 = Date.now();
    const out = UH.runAll('after.push', UH.buildPayload('after.push', { projectRoot: root, baseBranch: 'main', push: { sha: 'abc', branch: 'main' } }), { hooks, root, folder });
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(out.map((r: any) => r.ok)).toEqual([false, false, false]);
    const rows = readLog(folder);
    expect(rows.map((r: any) => [r.hook, r.result])).toEqual([
      ['crash.mjs', 'crashed'],
      ['hang.mjs', 'timeout'],
      ['junk.mjs', 'junk-output'],
    ]);
    expect(rows[0].stderr).toMatch(/boom/);
  }, 30_000);
});

describe('ravenseat hooks', () => {
  it('hooks test <event> runs the configured command with a sample payload and prints its answer', () => {
    const root = project({ 'echo.mjs': ECHO });
    const lines: string[] = [];
    const code = hooksMain(['test', 'after.merge'], {
      cfg: { baseBranch: 'main', hooks: { 'after.merge': [{ cmd: cmd('echo.mjs') }] } },
      root,
      out: (l: string) => lines.push(l),
    });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^Payload \(ravenseat\.hook\.v1, sample\): /);
    expect(lines.some((l) => /^hook echo\.mjs: exit 0 in [\d.]+ s$/.test(l))).toBe(true);
    expect(lines).toContain('  note: "saw SAMPLE-1"');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'got.json'), 'utf8')).task.id).toBe('SAMPLE-1');
    expect(fs.existsSync(path.join(root, 'data'))).toBe(false); // a test run writes no log
  });

  it('hooks test with --task sends the real task; a failing hook exits 1 with its stderr tail', () => {
    const root = project({ 'echo.mjs': ECHO, 'crash.mjs': "console.error('bad config'); process.exit(4);\n" });
    const lines: string[] = [];
    const cfg = { baseBranch: 'main', hooks: { 'after.merge': [{ cmd: cmd('echo.mjs') }, { cmd: cmd('crash.mjs') }] } };
    const queue = { tasks: [{ id: 'B-2', title: 'Real', class: 'K', owned_files: ['b.js'], merge_commit: 'beef' }] };
    expect(hooksMain(['test', 'after.merge', '--task', 'B-2'], { cfg, root, queue, out: (l: string) => lines.push(l) })).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'got.json'), 'utf8')).task).toEqual({
      id: 'B-2', title: 'Real', class: 'K', branch: 'queue/B-2', mergeSha: 'beef', files: ['b.js'],
    });
    expect(lines.some((l) => /^hook crash\.mjs: exit 4 in/.test(l))).toBe(true);
    expect(lines).toContain('  stderr | bad config');
  });

  it('hooks lists what is set and names a string cmd; usage errors exit 2', () => {
    const lines: string[] = [];
    const cfg = { baseBranch: 'main', hooks: { 'queue.idle': [{ cmd: ['node', '.ravenseat/hooks/i.mjs'] }], 'owner.needed': [{ cmd: 'node x.mjs' }] } };
    expect(hooksMain([], { cfg, root: os.tmpdir(), out: (l: string) => lines.push(l) })).toBe(1);
    expect(lines).toContain('queue.idle: node .ravenseat/hooks/i.mjs (timeout 30 s, async)');
    expect(lines.some((l) => l.startsWith('CONFIG: hooks.owner.needed[0].cmd is a string'))).toBe(true);
    expect(hooksMain(['test', 'after.lunch'], { cfg, root: os.tmpdir(), out: () => {} })).toBe(2);
    expect(parseHooksArgs(['test'])).toEqual({ error: 'hooks test needs an event' });
    expect(parseHooksArgs(['test', 'queue.idle', '--task', 'X'])).toEqual({ mode: 'test', event: 'queue.idle', task: 'X' });
  });
});
