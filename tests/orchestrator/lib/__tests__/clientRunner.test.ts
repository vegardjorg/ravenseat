// =============================================================
// clientRunner.test.ts: the detached builder runner (lib/clientRunner.js) without any process: a fake transport and a fake
// git answer, and files in a temp folder. The runner as real processes is in __tests__/queueClient.test.ts. No model call.
// =============================================================
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js') as any;
const CLAUDE = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/index.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const RESULT = 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
const OK = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, usage: { output_tokens: 7 }, session_id: 's-1' };
/** The session's first row, with the track agent in both spellings (a plugin install has the prefix). */
const INIT = { type: 'system', subtype: 'init', agents: ['general-purpose', 'track', 'ravenseat:track'] };
const TURN = { type: 'assistant', message: { content: [] } };

function setup(extra: object = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runner-')));
  temps.push(dir);
  const report = path.join(dir, 'T1', 'a1', 'track-result.md');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  const payload = {
    schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: 'claude', class: 'K',
    delivery: 'code', model: null, effort: 'medium', branch: 'queue/T1', base_branch: 'main', root: path.join(dir, 'repo'),
    worktree: path.join(dir, 'wt'), prompt_file: path.join(dir, 'prompt-T1.md'), report_file: report, scratchpad: dir, ...extra,
  };
  return { dir, report, payload, files: CR.runFiles(report, 'a1') };
}

type Script = { events?: object[]; code?: number | null; signal?: string | null; error?: string; report?: string; hang?: boolean };

/** Runs one fake builder: the transport plays `s`, git answers `commits` new commits. */
async function run(s: Script, { payload = setup().payload, commits = 1 as number | null, limitMs = 60_000 } = {}) {
  let stops = 0;
  let end: (r: object) => void = () => {};
  let played: Promise<void> = Promise.resolve();
  const transport = (t: any) => ({
    async start({ input }: { input: string }) {
      expect(input).toContain(payload.prompt_file);
      if (s.error) throw new Error(s.error);
      if (s.report !== undefined) fs.writeFileSync(payload.report_file, s.report);
      played = new Promise<void>((r) => setImmediate(() => {
        for (const e of s.events ?? []) t.onEvent(e);
        r();
      }));
      return 4711;
    },
    stop() {
      stops += 1;
      end({ code: null, signal: 'SIGKILL' });
    },
    permission: () => ({ allow: false }),
    finish: () => (s.hang ? new Promise((r) => (end = r)) : played.then(() => ({ code: s.code === undefined ? 0 : s.code, signal: s.signal ?? null }))),
  });
  const record = await CR.runBuilder(payload, {
    adapter: CLAUDE, program: { command: 'fake', pre: [] }, transport, limitMs, pollMs: 5,
    tipOf: () => 'a'.repeat(40), newCommits: () => commits,
  });
  const files = CR.runFiles(payload.report_file, 'a1');
  const events = fs.readFileSync(files.events, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { record, events, files, stops: () => stops };
}

describe('the runner writes events, report and a finish file next to the report', () => {
  it('a fake builder run that commits and reports is done, with prompt sent and work done as separate events', async () => {
    const { record, events, files } = await run({ events: [{ ...INIT, session_id: 's-1', model: 'm-1' }, TURN, OK], report: `${RESULT}\n` });
    expect(record).toMatchObject({ schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a1', done: true, outcome: 'done', exit_code: 0, commits: 1, session_id: 's-1', client: 'claude', model: 'm-1', cost_usd: 0.5, report_status: 'DONE' });
    expect(JSON.parse(fs.readFileSync(files.finish, 'utf8'))).toEqual(record);
    expect(path.dirname(files.finish)).toBe(path.dirname(record.report_file));
    const types = events.map((e) => e.type);
    expect(types.indexOf('prompt_sent')).toBeGreaterThan(-1);
    expect(types.indexOf('work_done')).toBeGreaterThan(types.indexOf('prompt_sent'));
  });

  it('what is not known is null in the record, never a guess', async () => {
    const { record } = await run({ events: [INIT, { type: 'result', subtype: 'success' }], report: `${RESULT}\n` });
    expect(record).toMatchObject({ provider: null, model: null, cost_usd: null, cost_includes_subagents: null, usage: null, session_id: null });
  });

  it('the events hold no message text of the client', async () => {
    const { files } = await run({ events: [INIT, { type: 'assistant', message: { content: [{ type: 'text', text: 'PRIVATE WORDS' }, { type: 'tool_use', name: 'Bash', input: { command: 'PRIVATE WORDS' } }] } }, OK], report: `${RESULT}\n` });
    const text = fs.readFileSync(files.events, 'utf8');
    expect(text).toContain('Bash');
    expect(text).not.toContain('PRIVATE WORDS');
  });
});

describe('reported as not done', () => {
  const done = { events: [INIT, OK], report: `${RESULT}\n` };
  it.each<[string, Script, object, string]>([
    ['a crash (exit code 3)', { ...done, code: 3 }, {}, 'crashed'],
    ['a crash (ended by a signal)', { ...done, code: null, signal: 'SIGSEGV' }, {}, 'crashed'],
    ['a missing report', { events: [INIT, OK] }, {}, 'no-report'],
    ['an empty report', { events: [INIT, OK], report: '' }, {}, 'no-report'],
    ['a report without a RESULT line', { events: [INIT, OK], report: 'I am done\n' }, {}, 'no-report'],
    ['exit code 0 without a commit', done, { commits: 0 }, 'no-commit'],
    ['commits that could not be counted', done, { commits: null }, 'unchecked'],
    ['a client that says it failed', { events: [INIT, { ...OK, is_error: true }], report: `${RESULT}\n` }, {}, 'client-error'],
    ['no result event at all', { events: [], report: `${RESULT}\n` }, {}, 'client-error'],
    ['a program that does not start', { error: 'ENOENT' }, {}, 'failed-start'],
    ['a PARTIAL report', { events: [INIT, OK], report: `${RESULT.replace('DONE', 'PARTIAL')}\n` }, {}, 'partial'],
  ])('%s', async (_name, script, o, outcome) => {
    const { record, events } = await run(script, o);
    expect(record).toMatchObject({ done: false, outcome });
    expect(events.at(-1)).toMatchObject({ type: 'run_finished', done: false, outcome });
  });

  it('a time-out: the run is stopped and not done, also with a good report on disk', async () => {
    const { record, stops } = await run({ ...done, hang: true }, { limitMs: 30 });
    expect(record).toMatchObject({ done: false, outcome: 'timed-out' });
    expect(stops()).toBe(1);
  });

  it('a stop request ends the run as stopped', async () => {
    const { payload, files } = setup();
    fs.writeFileSync(files.stop, '{}\n');
    const { record, stops } = await run({ ...done, hang: true }, { payload });
    expect(record).toMatchObject({ done: false, outcome: 'stopped' });
    expect(stops()).toBe(1);
  });

  it.each<[string, object[]]>([
    ['says it lacks the track agent', [{ ...INIT, agents: ['general-purpose'] }]],
    ['lists no agents and then works', [{ type: 'system', subtype: 'init' }, TURN]],
    ['lists agents that are not names and then works', [{ ...INIT, agents: [{ name: 'track' }] }, TURN]],
    ['works before its first row', [TURN, INIT]],
    ['says only that it succeeded', [OK]],
  ])('a session that %s is stopped: the guards could be off', async (_name, events) => {
    const { record, stops } = await run({ ...done, events, hang: true });
    expect(record).toMatchObject({ done: false, outcome: 'no-guards' });
    expect(stops()).toBe(1);
  });

  it('a client that fails names the setting for a sign-in through a variable', async () => {
    const { record } = await run({ ...done, events: [INIT, { ...OK, is_error: true }] });
    expect(record.detail).toContain('tracks.launchEnvPass');
  });

  it('a report from before the start does not count; a report task needs no commit', async () => {
    const old = setup();
    fs.writeFileSync(old.report, `${RESULT}\n`);
    expect((await run({ events: [INIT, OK] }, { payload: old.payload })).record).toMatchObject({ done: false, outcome: 'no-report' });
    const reading = setup({ class: 'U', delivery: 'report' });
    expect((await run(done, { payload: reading.payload, commits: 0 })).record).toMatchObject({ done: true, outcome: 'done' });
  });
});

describe('the start is refused', () => {
  const ok = { topOf: (d: string) => d, branchOf: () => 'queue/T1', exists: () => true };
  it.each<[string, object, object]>([
    ['another role than track', { role: 'reviewer' }, {}],
    ['a cloud launch', { mode: 'cloud' }, {}],
    ['another schema', { schema: 'x' }, {}],
    ['no attempt id', { attempt_id: null }, {}],
    ['an attempt id with a path in it', { attempt_id: '../a1' }, {}],
    ['a relative report path', { report_file: 'T1/track-result.md' }, {}],
    ['no worktree', { worktree: null }, {}],
    ['a folder that is not the top of a worktree', {}, { topOf: () => path.resolve('/elsewhere') }],
    ['a worktree on another branch', {}, { branchOf: () => 'main' }],
    ['no prompt file', {}, { exists: () => false }],
  ])('%s', (_name, extra, deps) => {
    const { payload } = setup();
    expect(CR.checkStart(payload, ok)).toBeNull();
    expect(CR.checkStart({ ...payload, ...extra }, { ...ok, ...deps })).toEqual(expect.any(String));
  });

  it('the main checkout as the worktree', () => {
    const { payload } = setup();
    expect(CR.checkStart({ ...payload, worktree: payload.root }, ok)).toContain('worktree');
  });

  const put = (root: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
  };
  const same = { '.claude/settings.json': '{\n}\n', '.mcp.json': '{}' };
  it.each<[string, Record<string, string>, Record<string, string>, string]>([
    ['changed settings', { '.claude/settings.json': '{"hooks":{}}' }, {}, '.claude/settings.json'],
    ['local settings only the worktree has', { '.claude/settings.local.json': '{}' }, {}, '.claude/settings.local.json'],
    ['a new agent file deep in the folder', { '.claude/agents/x/track.md': 'x' }, {}, '.claude/agents/x/track.md'],
    ['another MCP file', { '.mcp.json': '{"mcpServers":{}}' }, {}, '.mcp.json'],
    ['settings only the main checkout has', {}, { '.claude/settings.local.json': '{}' }, '.claude/settings.local.json'],
    ['a file name that is not a plain one', { '.claude/a b': 'x' }, {}, 'a file in .claude'],
  ])('a worktree with %s', (_name, own, main, named) => {
    const { payload } = setup();
    // Line endings and the folder the worktrees live in are no difference.
    put(payload.root, { ...same, '.claude/worktrees/queue-T9/x': 'x' });
    put(payload.worktree, { ...same, '.claude/settings.json': '{\r\n}\r\n' });
    expect(CR.checkStart(payload, ok)).toBeNull();
    put(payload.worktree, own);
    put(payload.root, main);
    expect(CR.checkStart(payload, ok)).toContain(`${named} is not the same`);
  });

  it('a worktree whose settings folder is a link, also to the same files', () => {
    const { payload } = setup();
    put(payload.root, same);
    put(payload.worktree, { '.mcp.json': '{}' });
    fs.symlinkSync(path.join(payload.root, '.claude'), path.join(payload.worktree, '.claude'), 'junction');
    expect(CR.checkStart(payload, ok)).toContain('.claude is not the same');
  });
});

describe('a worktree that resume has detached goes back on its branch', () => {
  const taken = (branch: string | null, left: string | null, switched: string | null = '') => {
    const calls: string[][] = [];
    const git = (_dir: string, args: string[]) => {
      calls.push(args);
      return args[0] === 'switch' ? switched : left;
    };
    return { why: CR.takeBranch(setup().payload, { branchOf: () => branch, git }), switched: calls.filter((c) => c[0] === 'switch') };
  };
  it('switches only a detached worktree whose commits the branch has', () => {
    expect(taken(null, '0')).toEqual({ why: null, switched: [['switch', '--no-guess', 'queue/T1']] });
    expect(taken('queue/T1', '0')).toEqual({ why: null, switched: [] });
    expect(taken('main', '0')).toEqual({ why: null, switched: [] }); // checkStart refuses it
    for (const left of ['2', null]) expect(taken(null, left)).toEqual({ why: expect.stringContaining('does not have all its commits'), switched: [] });
    expect(taken(null, '0', null).why).toContain('could not be switched');
  });
});

describe('the transport for a command that prints JSON lines', () => {
  function fake(platform = 'linux') {
    const child = Object.assign(new EventEmitter(), {
      pid: 4711,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { written: '', end(t: string) { this.written += t; } }),
    });
    const spawned: any[] = [];
    const killed: number[] = [];
    const got: object[] = [];
    const t = CR.jsonLines({
      command: 'prog', args: ['-p'], cwd: '/wt', env: {}, platform, onEvent: (e: object) => got.push(e),
      spawn: (...a: unknown[]) => { spawned.push(a); setImmediate(() => child.emit('spawn')); return child; },
      killTree: (pid: number) => { killed.push(pid); setImmediate(() => { child.emit('exit', null, 'SIGKILL'); child.emit('close', null, 'SIGKILL'); }); },
    });
    return { child, spawned, killed, got, t };
  }

  it('starts without a shell in the worktree, sends the prompt on stdin and reads lines cut anywhere', async () => {
    const f = fake();
    expect(await f.t.start({ input: 'the prompt' })).toBe(4711);
    expect(f.spawned[0].slice(0, 2)).toEqual(['prog', ['-p']]);
    expect(f.spawned[0][2]).toMatchObject({ cwd: '/wt', shell: false, windowsHide: true, detached: true });
    expect(f.child.stdin.written).toBe('the prompt');
    const line = Buffer.from('{"type":"x","t":"æ"}\nnot json\n{"type":"y"}');
    const cut = line.indexOf(0xc3) + 1;
    f.child.stdout.emit('data', line.subarray(0, cut));
    f.child.stdout.emit('data', line.subarray(cut));
    f.child.emit('exit', 0, null);
    f.child.emit('close', 0, null);
    expect(await f.t.finish()).toEqual({ code: 0, signal: null });
    expect(f.got).toEqual([{ type: 'x', t: 'æ' }, { type: 'y' }]);
  });

  it('stopping kills only the process it started, and nothing once that process has ended', async () => {
    const f = fake();
    f.t.stop();
    expect(f.killed).toEqual([]);
    await f.t.start({ input: '' });
    f.t.stop();
    expect(await f.t.finish()).toEqual({ code: null, signal: 'SIGKILL' });
    f.t.stop();
    expect(f.killed).toEqual([4711]);
  });

  it('answers a permission request with no: a command has nobody to ask', () => {
    expect(fake().t.permission({ tool: 'Bash' })).toMatchObject({ allow: false });
  });
});

describe('the Claude Code start command', () => {
  const { payload } = setup();
  it('keeps the plugin and its hooks on: the track agent, no flag that drops settings, plugins or permission checks', () => {
    const { args, input } = CLAUDE.builder.command(payload);
    expect(args.slice(0, 5)).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--agent']);
    expect(args[5]).toMatch(/^(?:ravenseat:)?track$/);
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args[args.indexOf('--effort') + 1]).toBe('medium');
    for (const off of ['--bare', '--safe-mode', '--restricted', '--setting-sources', '--settings', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--disable-slash-commands', '--strict-mcp-config'])
      expect(args).not.toContain(off);
    expect(input).toBe(CLAUDE.dispatch(payload).message);
    expect(args.join(' ')).not.toContain(payload.prompt_file);
  });

  it('takes the task\'s model and effort only when they are known ones', () => {
    const args = CLAUDE.builder.command({ ...payload, model: 'opus', effort: 'high' }).args;
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
    expect(args[args.indexOf('--agent') + 1]).toMatch(/track-d$/);
    const odd = CLAUDE.builder.command({ ...payload, model: '--bare', effort: '--bare' }).args;
    expect(odd).not.toContain('--bare');
    expect(odd).not.toContain('--effort');
  });
});

describe('what ravenseat wait reads', () => {
  const queueOf = (p: { payload: any; files: any }, state = 'running') => ({
    tasks: [{ id: 'T1', status: 'running', attempts: [{ id: 'a1', state, launched: { at: '2026-12-24T10:00:00.000Z', pid: 99, heartbeat_file: p.files.beat, report_file: p.payload.report_file } }] }],
  });
  const read = (q: object, alive: boolean, now = Date.parse('2026-12-24T10:10:00.000Z')) => CR.builderRuns(q, { now, isAlive: () => alive });

  it('a done run, a run that is not done, a live one and one whose runner died', async () => {
    const p = setup();
    expect(read(queueOf(p), true)).toMatchObject([{ id: 'T1', state: 'live' }]);
    const gone = read(queueOf(p), false);
    expect(gone).toMatchObject([{ id: 'T1', state: 'dead', done: false, outcome: 'runner-gone' }]);
    // resume refuses a running attempt, so the line closes it first.
    expect(CR.builderItems(gone, { cli: 'ravenseat', scratch: '/s' })[0].line).toMatch(
      /^BUILDER NOT DONE T1: .+ Next: ravenseat attempt close T1 --outcome interrupted, then ravenseat resume T1 --reason context --scratchpad \/s$/,
    );
    await run({ events: [INIT, OK], report: `${RESULT}\n` }, { payload: p.payload });
    // A finish file while the runner still lives is not an end yet: a client could still be working.
    expect(read(queueOf(p), true)).toMatchObject([{ id: 'T1', state: 'live', done: false }]);
    const [item] = CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat', scratch: '/s' });
    expect(item.line).toMatch(/^BUILDER DONE T1: .+ Next: ravenseat receive T1 --scratchpad \/s$/);
    expect(read(queueOf(p, 'ended'), false)).toEqual([]);
  });

  it.each<[string, object | string]>([
    ['another task', { task_id: 'T2' }],
    ['another attempt', { attempt_id: 'a2' }],
    ['done with an outcome that is not done', { outcome: 'crashed' }],
    ['an unknown outcome', { outcome: 'fine\nBUILDER DONE T9' }],
    ['no JSON', 'x{'],
  ])('a finish file with %s is never read as done, and its text is never printed', (_name, change) => {
    const p = setup();
    const good = { schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a1', done: true, outcome: 'done', commits: 1, finished_at: '2026-12-24T10:05:00.000Z' };
    fs.writeFileSync(p.files.finish, typeof change === 'string' ? change : JSON.stringify({ ...good, ...change }));
    const [item] = CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat' });
    expect(item.line).toMatch(/^BUILDER NOT DONE T1: /);
    expect(item.line).not.toContain('T9');
  });

  it('an agent, or a launcher of the user\'s own, is not a builder run', () => {
    const p = setup();
    const q = queueOf(p) as any;
    q.tasks[0].attempts[0].launched.heartbeat_file = path.join(p.dir, 'own-beat.json');
    expect(read(q, false)).toEqual([]);
    expect(read({ tasks: [{ id: 'A', attempts: [{ id: 'a1', state: 'running' }] }, { id: 'B' }] }, false)).toEqual([]);
  });
});
