// =============================================================
// userHooks.test.ts: lib/userHooks.js, lib/lifecycle.js, the argv form of lib/doneCheck.js runDoneWhen, the shared
// JSON read (lib/clients/jsonAnswer.cjs), the project-root path check (lib/clients/trust.cjs trustedProjectPath) and
// .ravenseat/ on the merge guard's stop floor (HOOKS-1).
//
// Locks: (1) the v1 contract: every field name and type is pinned, so removing or renaming one is red; (2) a hook that
// crashes, times out or prints junk gives exactly one log row and the caller goes on; (3) a hook's answer is display
// data only: approve/push words change nothing; (4) after.merge gets one v1 object with the task id, branch and merge
// sha; (5) no hook set: no process, no file; (6) owner.needed at most once per hour, queue.idle once per idle period;
// (7) a track that changes .ravenseat/ is stopped by the merge guard.
// (8) `ravenseat hooks` and `hooks test <event>` (cli/hooks.mjs hooksMain) print the hook's exit code, time and note.
// Unit level: no child process (the runner and spawn are stubs).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const UH = require(`${LIB}/userHooks.js`);
const LC = require(`${LIB}/lifecycle.js`);
const DC = require(`${LIB}/doneCheck.js`);
const JA = require(`${LIB}/clients/jsonAnswer.cjs`);
const trust = require(`${LIB}/clients/trust.cjs`);
const MG = require(`${LIB}/mergeGuard.js`);
const codex = require(`${LIB}/clients/codex/bridge.cjs`);
const ag = require(`${LIB}/clients/antigravity/bridge.cjs`);

const temps: string[] = [];
function tempDir(prefix = 'rs-hooks-') {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(d);
  return d;
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** A project root with one hook script in .ravenseat/hooks/. */
function project() {
  const root = tempDir();
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', 'x.mjs'), '// hook\n');
  return root;
}

const entry = { cmd: ['node', '.ravenseat/hooks/x.mjs'], timeoutSec: 5, required: false, name: 'x.mjs' };
const ok = (stdout = '') => () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout });
const readLog = (folder: string) =>
  fs.existsSync(path.join(folder, UH.LOG_FILE))
    ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];

describe('the v1 contract', () => {
  it('pins every v1 field name and type (removing or renaming one is red)', () => {
    expect(UH.SCHEMA).toBe('ravenseat.hook.v1');
    expect(UH.V1_FIELDS).toEqual({
      schema: 'string',
      event: 'string',
      projectRoot: 'string',
      baseBranch: 'string',
      task: 'object?',
      'task.id': 'string',
      'task.title': 'string',
      'task.class': 'string',
      'task.branch': 'string',
      'task.mergeSha': 'string|null',
      'task.files': 'string[]',
      push: 'object?',
      'push.sha': 'string',
      'push.branch': 'string',
      counts: 'object?',
      'counts.waitingOnOwner': 'number',
      'counts.active': 'number',
      'counts.startable': 'number',
    });
  });

  it('a full payload has exactly the pinned fields, each in its type', () => {
    const p = UH.buildPayload('after.merge', {
      projectRoot: '/p',
      baseBranch: 'main',
      task: { id: 'A-1', title: 'T', class: 'K', branch: 'queue/A-1', mergeSha: 'abc', files: ['a.js', 3], secret: 'x' },
      push: { sha: 's', branch: 'main' },
      counts: { waitingOnOwner: 2, active: 1, startable: -4 },
      extra: 'dropped',
    });
    const paths: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      paths[k] = v;
      if (v && typeof v === 'object' && !Array.isArray(v)) for (const [n, w] of Object.entries(v)) paths[`${k}.${n}`] = w;
    }
    expect(Object.keys(paths).sort()).toEqual(Object.keys(UH.V1_FIELDS).sort());
    for (const [k, type] of Object.entries(UH.V1_FIELDS) as [string, string][]) {
      const v = paths[k];
      if (type === 'string[]') expect(Array.isArray(v) && (v as unknown[]).every((x) => typeof x === 'string')).toBe(true);
      else if (type === 'string|null') expect(v === null || typeof v === 'string').toBe(true);
      else expect(typeof v).toBe(type.replace('?', ''));
    }
    expect(p.task.files).toEqual(['a.js']);
    expect(p.counts.startable).toBe(0);
  });

  it('knows the seven events, four of them async', () => {
    expect(UH.EVENTS).toEqual(['worktree.created', 'task.added', 'before.merge', 'after.merge', 'after.push', 'owner.needed', 'queue.idle']);
    expect(UH.ASYNC_EVENTS).toEqual(['after.merge', 'after.push', 'owner.needed', 'queue.idle']);
  });
});

describe('readHooks', () => {
  it('refuses a string cmd, an unknown event and bad fields; keeps the good entries', () => {
    const { hooks, errors } = UH.readHooks({
      hooks: {
        'after.merge': [{ cmd: 'node x.mjs' }, { cmd: ['node', '.ravenseat/hooks/a.mjs'] }, { cmd: ['node', 'b.mjs'], timeoutSec: 9999, required: true }],
        'after.lunch': [{ cmd: ['x'] }],
        'queue.idle': [{ cmd: [] }, { cmd: ['x'], timeoutSec: -1 }, { cmd: ['x'], required: 'yes' }],
      },
    });
    expect(errors.some((e: string) => e.includes('after.merge[0].cmd is a string'))).toBe(true);
    expect(errors.some((e: string) => e.includes('after.lunch: unknown event'))).toBe(true);
    expect(errors.filter((e: string) => e.startsWith('hooks.queue.idle'))).toHaveLength(3);
    expect(hooks['after.merge']).toEqual([
      { cmd: ['node', '.ravenseat/hooks/a.mjs'], timeoutSec: 30, required: false, name: 'a.mjs' },
      { cmd: ['node', 'b.mjs'], timeoutSec: 600, required: true, name: 'b.mjs' },
    ]);
    expect(hooks['queue.idle']).toBeUndefined();
  });

  it('no hooks key: nothing set, no error', () => {
    expect(UH.readHooks({})).toEqual({ hooks: {}, errors: [] });
  });
});

describe('readWatchers (PLUGIN-EVENTS-1)', () => {
  const own = (name: string, more = {}) => ({ plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`], timeoutSec: 5, ...more });

  it('gives one row per plugin with all its names, and never a direct event or a watched one in hooks', () => {
    const cfg = { hooks: { 'gate.*': [own('a')], 'push.finished': [own('a'), own('b')], 'after.merge': [own('b')] } };
    expect(UH.readWatchers(cfg)).toEqual({
      watchers: [
        { name: 'a', watch: ['gate.*', 'push.finished'], cmd: own('a').cmd, timeoutSec: 5 },
        { name: 'b', watch: ['push.finished'], cmd: own('b').cmd, timeoutSec: 5 },
      ],
    });
    expect(Object.keys(UH.readHooks(cfg).hooks)).toEqual(['after.merge']);
    expect(UH.readWatchers({})).toEqual({ watchers: [] });
  });

  it('refuses an entry that is no plugin, and one with powers, with a plain error', () => {
    const cfg = { hooks: { '*': [entry, own('a', { may: ['approve'] })], 'before.*': [own('a')] } };
    expect(UH.readWatchers(cfg)).toEqual({ watchers: [] });
    const { hooks, errors } = UH.readHooks(cfg);
    expect(hooks).toEqual({});
    expect(errors).toHaveLength(3);
    expect(errors.join('\n')).toMatch(/only a plugin can watch \*[\s\S]*has no powers[\s\S]*hooks\.before\.\*: unknown event/);
  });

  it('a watched entry can have the powers its answer is read for, and doctor names them (PLUGIN-ACT-1)', () => {
    const cfg = { hooks: { '*': [own('a', { may: ['queue'] })], 'gate.*': [own('a', { may: ['all'] })], 'plan.*': [own('a', { may: ['queue', 'push'] })] } };
    expect(UH.readWatchers(cfg).watchers).toMatchObject([{ name: 'a', watch: ['*', 'gate.*'], may: ['queue', 'all'] }]);
    expect(UH.readHooks(cfg).errors).toEqual(['hooks.plan.*[0].may: a plugin that watches plan.* has no powers there but queue, push-override, push-force, owner-answer and all']);
    expect(UH.doctorRows(cfg, '/p').map((r: { message: string }) => r.message)).toContain('*: a may queue (recorded as hook:a, never as you)');
  });
});

describe('hooks.no-event: a plugin that is on without an event', () => {
  const own = (more = {}) => ({ plugin: 'my-stats', cmd: ['node', '.ravenseat/hooks/my-stats/index.mjs'], required: false, ...more });

  it('its entry is read with its powers, is no event, and watches nothing', () => {
    const cfg = { hooks: { 'no-event': [own({ may: ['queue'] })] } };
    expect(UH.readHooks(cfg)).toMatchObject({ hooks: { 'no-event': [{ plugin: 'my-stats', may: ['queue'] }] }, errors: [] });
    expect(UH.readWatchers(cfg)).toEqual({ watchers: [] });
    expect(UH.EVENTS).not.toContain('no-event');
  });

  it('an entry that is no plugin is an error, and a bad field is one as on an event', () => {
    const { hooks, errors } = UH.readHooks({ hooks: { 'no-event': [entry, own({ may: ['fly'] })] } });
    expect(hooks).toEqual({});
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBe('hooks.no-event[0]: only a plugin can be on without an event (turn it on with ravenseat plugins enable <name>)');
    expect(errors[1]).toMatch(/^hooks\.no-event\[1\]\.may has unknown word/);
  });

  it('doctor names a missing script and how to fix it', () => {
    const [row] = UH.doctorRows({ hooks: { 'no-event': [own({ cmd: [process.execPath, '.ravenseat/hooks/my-stats/index.mjs'] })] } }, project());
    expect(row).toMatchObject({ status: 'WARN', fix: 'fix the plugin, or turn it off with ravenseat plugins disable <name>' });
  });
});

describe('the plugin chain on what a plugin starts (PLUGIN-EVENTS-1)', () => {
  const UP = require(`${LIB}/userHookPowers.js`);
  const chainOf = (o: { env?: Record<string, string> }) => o.env?.RAVENSEAT_PLUGIN_CHAIN;
  type Call = { program: string; args: string[]; chain?: string };
  const spawnInto = (calls: Call[]) => (program: string, args: string[], o: { env?: Record<string, string> }) => {
    calls.push({ program, args, chain: chainOf(o) });
    return { status: 0, stdout: '', stderr: '' };
  };

  it('the queue command of a grant answer and the push carry the plugin; those of a plain hook carry nothing', async () => {
    const task = { id: 'A-1', status: 'review', owned_files: ['src/a.js'], file_requests: [{ files: ['src/new.js'] }] };
    const answers = async (who: object) => {
      const calls: Call[] = [];
      const entry = { ...who, may: ['grant-files', 'push'] };
      const o = { cfg: { baseBranch: 'main', remote: 'origin' }, root: '/p', task, queue: { tasks: [task] }, decide: () => null, log: () => undefined, spawn: spawnInto(calls) };
      UP.applySync('worktree.created', [{ entry, stdout: '{"grant":["src/new.js"]}' }], o);
      await UP.applyAll('after.merge', [{ entry, stdout: '{"push":true}' }], o);
      return calls;
    };
    const own = await answers({ name: 'one', plugin: 'one' });
    expect(own.map((c) => c.program)).toEqual([process.execPath, 'git']);
    expect(own[0].args.slice(1)).toContain('src/new.js');
    expect(own.map((c) => c.chain)).toEqual(['one', 'one']);
    expect((await answers({ name: 'x.mjs' })).map((c) => c.chain)).toEqual([undefined, undefined]);
  });

  it('runQueue and gitPush on their own', () => {
    const calls: Call[] = [];
    const o = { root: '/p', entry: { plugin: 'two' }, spawn: spawnInto(calls) };
    UP.runQueue(['show'], o);
    UP.gitPush(['push', 'origin', 'main'], o);
    expect(calls.map((c) => c.chain)).toEqual(['two', 'two']);
  });

  it('merge.hooks, tracks.launch and events.onEventCommand get it too, and still no token or track', () => {
    const { outsideEnv } = require(`${LIB}/outsideEnv.js`);
    const from = { PATH: 'p', RAVENSEAT_PLUGIN_CHAIN: 'one,two', RAVENSEAT_TRACK: 'A-1', QUEUE_FOLDER: 'q', SOME_KEY: 'fake-key' };
    expect(outsideEnv({ from, extra: { RAVENSEAT_SHA: 'abc' } })).toEqual({ PATH: 'p', RAVENSEAT_PLUGIN_CHAIN: 'one,two', RAVENSEAT_SHA: 'abc' });
    expect(outsideEnv({ from: { PATH: 'p' } })).toEqual({ PATH: 'p' });
    const MH = require(`${LIB}/mergeHooks.js`);
    expect(MH.buildHookEnv({ task_id: 'A-1' }, { from }).RAVENSEAT_PLUGIN_CHAIN).toBe('one,two');
  });
});

describe('the answer', () => {
  it('reads a note, ignores unknown keys, calls anything but one JSON object junk', () => {
    expect(UH.parseAnswer('')).toEqual({ note: null, junk: false, ignored: [] });
    expect(UH.parseAnswer('{"note":"sent"}\n')).toEqual({ note: 'sent', junk: false, ignored: [] });
    expect(UH.parseAnswer('hello world').junk).toBe(true);
    expect(UH.parseAnswer('[1,2]').junk).toBe(true);
    expect(UH.parseAnswer('null').junk).toBe(true);
    expect(UH.parseAnswer(`{"note":"${'x'.repeat(UH.ANSWER_MAX_BYTES)}"}`).junk).toBe(true);
    expect(UH.parseAnswer('{"note":"a","later":1,"block":"no"}').ignored).toEqual(['later', 'block']);
  });

  it('caps a note at 300 characters and strips control characters', () => {
    const n = UH.parseAnswer(JSON.stringify({ note: `a\u0007b\n${'y'.repeat(500)}` })).note;
    expect(n.length).toBe(UH.NOTE_MAX);
    expect(n.startsWith('a b ')).toBe(true);
  });

  it('a hook that says approve or push changes nothing: its words are a quoted note and ignored keys', () => {
    const root = project();
    const folder = tempDir();
    const answer = JSON.stringify({ note: 'approve q1 and push now', approve: ['q1'], push: true, grant: ['src/'], answer: 'yes' });
    const [r] = UH.runAll('after.merge', { schema: UH.SCHEMA }, { hooks: { 'after.merge': [entry] }, root, folder, run: ok(answer) });
    // runAll gets no queue to change: the result has only the fixed keys, never an action field.
    expect(Object.keys(r).sort()).toEqual(['durationSec', 'event', 'exit', 'hook', 'ignored', 'junk', 'note', 'ok', 'refused', 'tail', 'timedOut']);
    expect(r.ignored).toEqual(['approve', 'push', 'grant', 'answer']);
    const [row] = readLog(folder);
    expect(row.note).toBe('"approve q1 and push now"');
    expect(row.ignoredKeys).toEqual(['approve', 'push', 'grant', 'answer']);
  });
});

describe('runHook and runAll (fail open, one log row)', () => {
  it('gives the runner the argv, the payload on stdin, the project root and RAVENSEAT_HOOK_EVENT', () => {
    const root = project();
    const seen: any[] = [];
    const run = (o: any) => {
      seen.push(o);
      return ok('{"note":"hi"}')();
    };
    const payload = UH.buildPayload('after.merge', { projectRoot: root, baseBranch: 'main', task: { id: 'A-1', branch: 'queue/A-1', mergeSha: 'abc' } });
    const r = UH.runHook('after.merge', payload, { entry, root, run, env: { PATH: 'p' } });
    expect(r.ok).toBe(true);
    expect(r.note).toBe('hi');
    expect(seen[0].argv).toEqual(entry.cmd);
    expect(seen[0].cwd).toBe(root);
    expect(seen[0].env).toEqual({ PATH: 'p', RAVENSEAT_HOOK_EVENT: 'after.merge' });
    expect(seen[0].timeoutSec).toBe(5);
    expect(JSON.parse(seen[0].input)).toEqual(payload);
    expect(seen[0].input.trim().split('\n')).toHaveLength(1);
  });

  it('a crash, a timeout and junk each give one log row, and runAll returns', () => {
    const root = project();
    const folder = tempDir();
    const hooks = { 'after.merge': [entry, { ...entry, name: 'slow' }, { ...entry, name: 'junk' }] };
    const runs = [
      () => ({ ok: false, exit: 3, timedOut: false, durationSec: 0.2, tail: ['Error: boom'], stdout: '' }),
      () => ({ ok: false, exit: null, timedOut: true, durationSec: 5, tail: ['(stopped)'], stdout: '' }),
      () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: 'not json' }),
    ];
    let i = 0;
    const out = UH.runAll('after.merge', {}, { hooks, root, folder, run: () => runs[i++]() });
    expect(out.map((r: any) => r.ok)).toEqual([false, false, false]);
    const rows = readLog(folder);
    expect(rows.map((r: any) => r.result)).toEqual(['crashed', 'timeout', 'junk-output']);
    expect(rows[0].stderr).toBe('Error: boom');
  });

  it('a runner that throws is one refused row, never a throw', () => {
    const folder = tempDir();
    const out = UH.runAll('after.push', {}, { hooks: { 'after.push': [entry] }, root: project(), folder, run: () => { throw new Error('spawn EPERM'); } });
    expect(out[0].refused).toMatch(/could not run: spawn EPERM/);
    expect(readLog(folder)).toHaveLength(1);
  });

  it('refuses a script outside the project root, and never runs it', () => {
    const root = project();
    const outside = path.join(tempDir(), 'evil.mjs');
    fs.writeFileSync(outside, '//');
    let ran = false;
    const r = UH.runHook('after.merge', {}, { entry: { cmd: ['node', outside], timeoutSec: 5 }, root, run: () => { ran = true; return ok()(); } });
    expect(ran).toBe(false);
    expect(r.refused).toMatch(/not a file inside the project root/);
    expect(UH.runHook('after.merge', {}, { entry: { cmd: ['node', '../x.mjs'], timeoutSec: 5 }, root, run: ok() }).refused).toBeTruthy();
  });

  it('a program on PATH with no script argument is not path-checked', () => {
    expect(UH.scriptArg(['my-tool', '--flag'])).toBeNull();
    expect(UH.scriptArg(['./run.sh'])).toBe('./run.sh');
    expect(UH.scriptArg([process.execPath, 'hooks/a.py'])).toBe('hooks/a.py');
  });

  it('hooks.log keeps the last rows, and a trim leaves room so later appends do not rewrite the file', () => {
    const folder = tempDir();
    const file = path.join(folder, UH.LOG_FILE);
    const pad = 'x'.repeat(1200);
    // Seed the rows a long run of appends would leave, just under the trim size, in one write (not ~430 appends).
    const seed: string[] = [];
    let seeded = 0;
    for (let i = 0; ; i += 1) {
      const line = `${JSON.stringify({ i, pad })}\n`;
      if (seeded + Buffer.byteLength(line) > UH.LOG_TRIM_BYTES) break;
      seed.push(line);
      seeded += Buffer.byteLength(line);
    }
    fs.writeFileSync(file, seed.join(''));
    // 150 appends of ~1.2 kB: the first crosses the trim size; a trim that cut only to LOG_KEEP rows (still over the trim
    // size) would rewrite on every one of them, a trim under half the size leaves room for all of them.
    const total = seed.length + 150;
    let rewrites = 0;
    let last = fs.statSync(file).size;
    for (let i = seed.length; i < total; i += 1) {
      UH.appendLog(folder, { i, pad });
      const size = fs.statSync(file).size;
      if (size < last) rewrites += 1;
      last = size;
    }
    const rows = readLog(folder);
    expect(rewrites).toBe(1);
    expect(rows.length).toBeLessThanOrEqual(UH.LOG_KEEP);
    expect(rows[rows.length - 1].i).toBe(total - 1);
    expect(rows.map((r: any) => r.i)).toEqual(rows.map((_: any, k: number) => total - rows.length + k));
  });

  it('a trim of small rows keeps exactly the last 500', () => {
    const folder = tempDir();
    const file = path.join(folder, UH.LOG_FILE);
    fs.writeFileSync(file, `${Array.from({ length: 2000 }, (_, i) => JSON.stringify({ i, pad: 'y'.repeat(300) })).join('\n')}\n`);
    UH.appendLog(folder, { i: 2000 });
    const rows = readLog(folder);
    expect(rows).toHaveLength(UH.LOG_KEEP);
    expect(rows[rows.length - 1].i).toBe(2000);
  });
});

describe('runDoneWhen argv form (the shared runner, no shell)', () => {
  it('runs the argv without a shell, hidden, with stdin and the budget', () => {
    const calls: any[] = [];
    const spawn = (file: string, args: string[], opts: any) => {
      calls.push({ file, args, opts });
      return { status: 0, stdout: '{"note":"ok"}', stderr: 'warn line\n' };
    };
    const r = DC.runDoneWhen({ argv: ['node', 'h.mjs', '--x'], input: '{"a":1}\n', env: { A: '1' }, cwd: '/r', timeoutSec: 7, spawn });
    expect(calls[0].file).toBe('node');
    expect(calls[0].args).toEqual(['h.mjs', '--x']);
    expect(calls[0].opts).toMatchObject({ cwd: '/r', input: '{"a":1}\n', env: { A: '1' }, timeout: 7000, windowsHide: true, shell: false, killSignal: 'SIGKILL' });
    expect(r).toMatchObject({ ok: true, exit: 0, timedOut: false, stdout: '{"note":"ok"}', tail: ['warn line'] });
  });

  it('a timeout is timedOut with no exit code', () => {
    const spawn = () => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
    const r = DC.runDoneWhen({ argv: ['node'], cwd: '/r', timeoutSec: 1, spawn });
    expect(r).toMatchObject({ ok: false, exit: null, timedOut: true });
  });
});

describe('fireAndForget and lifecycle.emit', () => {
  const cfgWith = (hooks: object) => ({ baseBranch: 'main', hooks });

  it('no hook set: no process and no file', () => {
    const folder = tempDir();
    let spawned = 0;
    const spawn = () => { spawned += 1; return { unref() {}, on() {} }; };
    expect(LC.emit('after.merge', { task: { id: 'A' } }, { cfg: { baseBranch: 'main' }, root: project(), folder, spawn })).toBe(false);
    expect(LC.pulse({ tasks: [], question: { q: {} } }, { startable: 0 }, { cfg: { baseBranch: 'main' }, root: project(), folder, spawn })).toEqual({ ownerNeeded: false, idle: false });
    expect(spawned).toBe(0);
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it('after.merge: one detached hidden runner with one v1 object holding the task id, branch and merge sha', () => {
    const root = project();
    const folder = tempDir();
    const calls: any[] = [];
    const spawn = (file: string, args: string[], opts: any) => {
      calls.push({ file, args, opts });
      return { unref() {}, on() {} };
    };
    const cfg = cfgWith({ 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/x.mjs'] }] });
    const task = { id: 'A-1', title: 'T', class: 'K', branch: 'queue/A-1', mergeSha: 'f00d', files: ['a.js'] };
    expect(LC.emit('after.merge', { task }, { cfg, root, folder, spawn })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe(process.execPath);
    expect(calls[0].args[1]).toBe('fire');
    expect(calls[0].opts).toMatchObject({ detached: true, windowsHide: true, stdio: 'ignore', cwd: root });
    const job = JSON.parse(fs.readFileSync(calls[0].args[2], 'utf8'));
    expect(job.event).toBe('after.merge');
    expect(job.payload).toEqual({ schema: UH.SCHEMA, event: 'after.merge', projectRoot: root, baseBranch: 'main', task });
    expect(JSON.stringify(job)).not.toContain('.ravenseat/hooks/x.mjs'); // the runner reads the command from the config
  });

  it('a sync (part 2) event or a broken spawn never fires and never throws', () => {
    const cfg = cfgWith({ 'before.merge': [{ cmd: ['x'] }], 'after.merge': [{ cmd: ['x'] }] });
    expect(LC.emit('before.merge', {}, { cfg, root: project(), folder: tempDir() })).toBe(false);
    const spawn = () => { throw new Error('EAGAIN'); };
    expect(LC.emit('after.merge', {}, { cfg, root: project(), folder: tempDir(), spawn })).toBe(false);
  });

  it('after.push fires once per sha', () => {
    const folder = tempDir();
    let spawned = 0;
    const deps = { cfg: cfgWith({ 'after.push': [{ cmd: ['x'] }] }), root: project(), folder, spawn: () => { spawned += 1; return { unref() {}, on() {} }; } };
    expect(LC.pushed('abc', 'main', deps)).toBe(true);
    expect(LC.pushed('abc', 'main', deps)).toBe(false);
    expect(LC.pushed('def', 'main', deps)).toBe(true);
    expect(spawned).toBe(2);
  });

  it('the pulse fires owner.needed when the questions grow and queue.idle once per idle period', () => {
    const folder = tempDir();
    const events: string[] = [];
    const spawn = (_f: string, args: string[]) => {
      events.push(JSON.parse(fs.readFileSync(args[2], 'utf8')).event);
      return { unref() {}, on() {} };
    };
    const deps = { cfg: cfgWith({ 'owner.needed': [{ cmd: ['x'] }], 'queue.idle': [{ cmd: ['y'] }] }), root: project(), folder, spawn };
    const live = { tasks: [{ id: 'A', status: 'done' }], question: { q1: {} }, resolved: [] };
    LC.pulse(live, { startable: 0 }, { ...deps, now: 1000 });
    LC.pulse(live, { startable: 0 }, { ...deps, now: 2000 });
    expect(events).toEqual(['owner.needed', 'queue.idle']);
  });

  it('FAULT-PLAN-1: a checkpoint tells the owner once, when its stage is done, and not while it is hidden', () => {
    const folder = tempDir();
    const told: number[] = [];
    const spawn = (_f: string, args: string[]) => {
      told.push(JSON.parse(fs.readFileSync(args[2], 'utf8')).payload.counts.waitingOnOwner);
      return { unref() {}, on() {} };
    };
    const deps = { cfg: cfgWith({ 'owner.needed': [{ cmd: ['x'] }] }), root: project(), folder, spawn };
    const live = (status: string) => ({ tasks: [{ id: 'A', status }], question: { 'CP-A': { text: 'Continue?', after: ['A'] } }, resolved: [] });
    const at = (status: string, now: number) => LC.pulse(live(status), { startable: 0 }, { ...deps, now }).ownerNeeded;
    const H = UH.OWNER_EVERY_MS;
    expect([at('running', 1000), at('running', 2 * H)]).toEqual([false, false]);
    expect(told).toEqual([]);
    expect([at('done', 2 * H + 1000), at('done', 2 * H + 2000), at('done', 5 * H)]).toEqual([true, false, false]);
    expect(told).toEqual([1]);
  });
});

describe('pulseDecide', () => {
  const H = UH.OWNER_EVERY_MS;
  it('owner.needed at most once per hour, and a question added in the quiet hour fires after it', () => {
    let d = UH.pulseDecide(null, { questions: ['a'], active: 1, startable: 0 }, 0);
    expect(d.ownerNeeded).toBe(true);
    d = UH.pulseDecide(d.state, { questions: ['a', 'b'], active: 1, startable: 0 }, H / 2);
    expect(d.ownerNeeded).toBe(false);
    d = UH.pulseDecide(d.state, { questions: ['a', 'b'], active: 1, startable: 0 }, H + 1);
    expect(d.ownerNeeded).toBe(true);
    d = UH.pulseDecide(d.state, { questions: ['b'], active: 1, startable: 0 }, 3 * H);
    expect(d.ownerNeeded).toBe(false);
  });

  it('queue.idle once per idle period; work in between starts a new period', () => {
    let d = UH.pulseDecide({}, { questions: [], active: 0, startable: 0 }, 0);
    expect(d.idle).toBe(true);
    d = UH.pulseDecide(d.state, { questions: [], active: 0, startable: 0 }, 1);
    expect(d.idle).toBe(false);
    expect(d.changed).toBe(false);
    d = UH.pulseDecide(d.state, { questions: [], active: 1, startable: 0 }, 2);
    d = UH.pulseDecide(d.state, { questions: [], active: 0, startable: 0 }, 3);
    expect(d.idle).toBe(true);
  });
});

describe('doctorRows', () => {
  it('one row per hook: found, a missing script, a missing program, a config error', () => {
    const root = project();
    const rows = UH.doctorRows(
      { hooks: { 'after.merge': [{ cmd: [process.execPath, '.ravenseat/hooks/x.mjs'] }, { cmd: [process.execPath, '.ravenseat/hooks/gone.mjs'] }, { cmd: ['no-such-program-rs'] }], 'x.y': [] } },
      root,
    );
    expect(rows.map((r: any) => r.status)).toEqual(['WARN', 'OK', 'WARN', 'WARN']);
    expect(rows[2].message).toMatch(/gone\.mjs is not a file inside the project root/);
    expect(rows[3].message).toMatch(/no-such-program-rs is not on PATH/);
    expect(UH.doctorRows({}, root)).toEqual([]);
  });
});

describe('shared helpers', () => {
  it('trustedProjectPath: a file inside the root passes; outside, a folder, missing and .. do not', () => {
    const root = project();
    expect(trust.trustedProjectPath('.ravenseat/hooks/x.mjs', root)).toBe(path.join(root, '.ravenseat', 'hooks', 'x.mjs'));
    expect(trust.trustedProjectPath('.ravenseat/hooks', root)).toBeNull();
    expect(trust.trustedProjectPath('.ravenseat/hooks/none.mjs', root)).toBeNull();
    expect(trust.trustedProjectPath('../x.mjs', root)).toBeNull();
    const out = path.join(tempDir(), 'o.mjs');
    fs.writeFileSync(out, '');
    expect(trust.trustedProjectPath(out, root)).toBeNull();
    expect(trust.trustedProjectPath(42, root)).toBeNull();
  });

  it('jsonAnswer: parseObject takes one object only; readBounded caps size and both bridges share it', async () => {
    expect(JA.parseObject(' {"a":1}\n')).toEqual({ a: 1 });
    for (const bad of ['[]', 'null', '3', 'x', '{"a":'] as string[]) expect(() => JA.parseObject(bad)).toThrow();
    expect(() => JA.parseObject('{"a":"xxxx"}', { maxBytes: 4 })).toThrow();
    expect(await JA.readBounded(Readable.from(['{"a"', ':1}']))).toBe('{"a":1}');
    await expect(JA.readBounded(Readable.from(['12345']), { maxBytes: 3 })).rejects.toThrow(/size limit/);
    expect(await codex.readBounded(Readable.from(['ab']), 10)).toBe('ab');
    expect(await ag.readBounded(Readable.from(['cd']))).toBe('cd');
  });
});

describe('ravenseat hooks (cli/hooks.mjs hooksMain, stubbed runner)', () => {
  const echoRun = (seen: any[]) => (o: any) => {
    seen.push(o);
    return { ok: true, exit: 0, timedOut: false, durationSec: 0.2, tail: [], stdout: JSON.stringify({ note: `saw ${JSON.parse(o.input).task.id}` }) };
  };

  it('hooks test <event> runs the configured command with a sample payload and prints its answer', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const root = project();
    const seen: any[] = [];
    const lines: string[] = [];
    const cfg = { baseBranch: 'main', hooks: { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/x.mjs'] }] } };
    expect(hooksMain(['test', 'after.merge'], { cfg, root, out: (l: string) => lines.push(l), run: echoRun(seen) })).toBe(0);
    expect(seen[0].argv).toEqual(['node', '.ravenseat/hooks/x.mjs']);
    expect(JSON.parse(seen[0].input)).toMatchObject({ schema: UH.SCHEMA, event: 'after.merge', task: { id: 'SAMPLE-1', branch: 'queue/SAMPLE-1' } });
    expect(lines[0]).toMatch(/^Payload \(ravenseat\.hook\.v1, sample\): /);
    expect(lines).toContain('hook x.mjs: exit 0 in 0.2 s');
    expect(lines).toContain('  note: "saw SAMPLE-1"');
    expect(fs.existsSync(path.join(root, 'data'))).toBe(false); // a test run writes no log
  });

  it('hooks test --task sends the real task; a failing hook exits 1 with its stderr tail', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const root = project();
    const seen: any[] = [];
    const lines: string[] = [];
    const cfg = { baseBranch: 'main', hooks: { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/x.mjs'] }, { cmd: ['node', '.ravenseat/hooks/x.mjs', '--fail'] }] } };
    const queue = { tasks: [{ id: 'B-2', title: 'Real', class: 'K', owned_files: ['b.js'], merge_commit: 'beef' }] };
    let n = 0;
    const run = (o: any) => (n++ === 0 ? echoRun(seen)(o) : { ok: false, exit: 4, timedOut: false, durationSec: 0.1, tail: ['bad config'], stdout: '' });
    expect(hooksMain(['test', 'after.merge', '--task', 'B-2'], { cfg, root, queue, out: (l: string) => lines.push(l), run })).toBe(1);
    expect(JSON.parse(seen[0].input).task).toEqual({ id: 'B-2', title: 'Real', class: 'K', branch: 'queue/B-2', mergeSha: 'beef', files: ['b.js'] });
    expect(lines.some((l) => /^hook x\.mjs: exit 4 in/.test(l))).toBe(true);
    expect(lines).toContain('  stderr | bad config');
  });

  it('hooks lists what is set and names a string cmd; usage errors exit 2', async () => {
    const { hooksMain, parseHooksArgs } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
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

describe('.ravenseat/ is a protected path (acceptance 5)', () => {
  it('a track whose branch changes a file under .ravenseat/ is stopped by the merge guard (the stop floor)', () => {
    expect(MG.inStopFloor('.ravenseat/hooks/x.mjs')).toBe(true);
    const r = MG.assessGuard({ changes: [{ status: 'A', paths: ['.ravenseat/hooks/x.mjs'] }], ownedFiles: ['src/a.js'], protectedPaths: [] });
    expect(r.stop).toBe(true);
    expect(r.violations.map((v: any) => v.path)).toContain('.ravenseat/hooks/x.mjs');
  });
});

describe('cicd-RV86: review rests of HOOKS-2', () => {
  const missing = ['node', '.ravenseat/hooks/missing.mjs'];
  const cfgOf = (required: boolean) => ({ baseBranch: 'main', hooks: { 'before.merge': [{ cmd: missing, required }] } });

  it.each([
    [true, 'stops'],
    [false, 'warns'],
  ])('a refused script (missing file) with required %s %s, as "refused:"', (required) => {
    const root = project();
    const folder = tempDir();
    let ran = 0;
    const r = LC.runSync('before.merge', { task: { id: 'A-1' } }, { cfg: cfgOf(required), root, folder, run: () => (ran++, ok('{}')()) });
    expect(ran).toBe(0);
    expect(r.runs).toEqual([]);
    if (required) {
      expect(r.stop).toMatch(/did not answer \(refused: .*required is true\)/);
      expect(r.warnings).toEqual([]);
    } else {
      expect(r.stop).toBeNull();
      expect(r.warnings[0]).toMatch(/did not answer on before\.merge \(refused: .*required is false, so it goes on\)/);
    }
    expect(readLog(folder)[0].result).toBe('refused');
  });

  it('taskAdded: a failing edit gives one warning and still shows the note; hook_notes keeps the last 20', () => {
    const root = project();
    const folder = tempDir();
    const cfg = { baseBranch: 'main', hooks: { 'task.added': [entry] } };
    const t = { id: 'A-1', title: 'x', class: 'K', owned_files: [] };
    const failed = LC.taskAdded([t], { cfg, root, folder, run: ok('{"note":"hello"}'), edit: () => { throw new Error('locked'); } });
    expect(failed).toContain('WARNING could not store the hook note on A-1; it is only shown here.');
    expect(failed.some((l: string) => l.startsWith('Hook note on A-1 from x.mjs: "hello"'))).toBe(true);
    const queue = { tasks: [{ id: 'A-1', hook_notes: Array.from({ length: 20 }, (_, i) => ({ hook: 'old', note: `"${i}"`, at: 'x' })) }] };
    LC.taskAdded([t], { cfg, root, folder, run: ok('{"note":"new"}'), edit: (fn: (q: object) => unknown) => fn(queue) });
    expect(queue.tasks[0].hook_notes).toHaveLength(20);
    expect(queue.tasks[0].hook_notes[0].note).toBe('"1"');
    expect(queue.tasks[0].hook_notes[19].note).toBe('"new"');
  });

  it('pins the exported names: SYNC_EVENTS, HOOK_STOP_MARK and CREATED_MARK', () => {
    expect(LC.SYNC_EVENTS).toEqual(['worktree.created', 'task.added', 'before.merge']);
    expect(Object.isFrozen(LC.SYNC_EVENTS)).toBe(true);
    expect(LC.HOOK_STOP_MARK).toBe('USER HOOK:');
    expect(LC.CREATED_MARK).toBe('ravenseat-worktree-created');
  });
});
