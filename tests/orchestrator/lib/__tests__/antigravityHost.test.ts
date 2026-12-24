// =============================================================
// antigravityHost.test.ts: Antigravity as the orchestrator (AGY-HOST-1; lib/clients/antigravity/policyAntigravity.js,
// takeoverReminder.js, and hook-read-guard.mjs decideRead).
//
// The documented hook payloads, answered by the shipped policy host with Claude's real guards on a queue project in a temp
// folder: what no Antigravity session may do, the top-level one (the orchestrator) or a subagent of it; the line about
// `ravenseat takeover`; and a policy that fails. No process, no network, and never a call to agy.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/hooks.js');
const { createHost, BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
const { STATE_FILE, TEXT } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/takeoverReminder.js');
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/bridge.cjs');
const facts = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js');
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Row = Record<string, unknown>;
type Read = (input: object, ctx: object) => { decision: string; reason?: string; rule: string; guard: string } | null;

const TOP = 'conv-top';
const SUB = 'conv-sub';
/** The two callers of every rule here: [who, the ids of the documented payload]. */
const CALLERS: [string, Row][] = [
  ['the orchestrator', { conversationId: TOP }],
  ['the orchestrator, with its own id as the root', { conversationId: TOP, rootConversationId: TOP }],
  ['a subagent', { conversationId: SUB, rootConversationId: TOP }],
];

let root = '';
let data = '';
let settings: Row = {};
let decideRead: Read;
const recorded: Row[] = [];

beforeAll(async () => {
  root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-host-'))), 'project');
  data = path.join(root, 'data');
  for (const dir of [path.join(root, '.git'), data]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
  fs.writeFileSync(path.join(data, 'board.key'), 'fake-key');
  (globalThis as Row).RAVENSEAT_HOOK_LIBRARY = true;
  ({ decideRead } = (await import('../../../../plugin/scripts/orchestrator/hook-read-guard.mjs')) as unknown as { decideRead: Read });
});
afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));
beforeEach(() => {
  settings = { privatePaths: [{ path: 'ops/', read: false }], guards: { secretReads: 'block' } };
  recorded.length = 0;
  fs.rmSync(path.join(data, STATE_FILE), { force: true });
});

const config = () => ({ root, baseBranch: 'main', branchPrefix: 'queue/', approvals: {}, controlFiles: {}, ...settings });
const hostWith = (reads: Row = {}, extra: Row = {}) => {
  const files = { config, configFile: () => path.join(root, 'queue.config.json'), dataFolder: () => data };
  return createHost({
    reads: { ...files, queue: () => null, logText: () => '', ...reads },
    // The shipped guards, the folders of the temp project, and no git.
    shellContext: { get k() { return config(); }, git: () => null, readEnvironment: () => null, dataFolder: files.dataFolder, configFile: files.configFile },
    env: {},
    enter: () => undefined,
    elapsed: () => 0,
    record: (row: Row) => recorded.push(row),
    ...extra,
  });
};
const evaluate = async (raw: Row, host = hostWith()) => hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) });
const call = (ids: Row, name: string, args: object, host = hostWith()) =>
  evaluate({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root], transcriptPath: null, toolCall: { id: 't1', name, args } }, host);
const shell = (ids: Row, CommandLine: string, host = hostWith()) => call(ids, 'run_command', { CommandLine, Cwd: root, WaitMsBeforeAsync: 500 }, host);

// Built here, so no file holds the lines themselves.
const push = ['git', 'push'].join(' ');
const byOwner = ['--by', 'owner'].join(' ');

describe('AC1: with documented payloads, each of these is denied for the orchestrator and for a subagent', () => {
  const denied = async (args: [string, object], reason: RegExp) => {
    for (const [who, ids] of CALLERS) {
      const answer = await call(ids, ...args);
      expect(answer.decision, `${who}: ${JSON.stringify(args)}`).toBe('deny');
      expect(answer.reason, who).toMatch(reason);
    }
  };
  const lines = async (all: string[], reason: RegExp) => {
    for (const CommandLine of all) await denied(['run_command', { CommandLine }], reason);
  };

  it('a push, plain, wrapped, by an alias or beside a queue command, in every push.mode', async () => {
    for (const mode of ['owner', 'per-merge']) {
      settings.push = { mode };
      await lines(
        [push, `${push} origin main`, `${push} --force origin main`, `cd src && ${push}`, `bash -c "${push} origin main"`, `foo ${push} origin main`, `ravenseat status; foo ${push}`, 'git -c alias.p=push p origin main', 'git p origin main', 'git send-pack origin main'],
        /push|git/i,
      );
    }
  });

  it('an owner value: --by owner, an override, or a --by that is only known when it runs, whatever approvals.ask says', async () => {
    for (const ask of [undefined, false, true]) {
      settings.approvals = { ask };
      await lines(
        [`ravenseat approve A-1 ${byOwner}`, `ravenseat approve A-1 ${byOwner} --owner-said "yes"`, `ravenseat approve A-1 ${byOwner.replace(' ', '=')}`, `ravenseat status; ravenseat resolve Q1 --choice 1 ${byOwner}`, 'ravenseat merge A-1 --allow-guard', 'WHO=owner ravenseat approve A-1 --by $WHO', 'ravenseat approve A-1 --by=$(cat who)'],
        /owner|guard/i,
      );
    }
  });

  it('a queue call with its owner mark or any other word built at run time, so --by can not hide in it', async () => {
    await lines(
      ['ravenseat approve A-1 $BY owner', 'ravenseat approve A-1 --by "$WHO"', 'ravenseat settings set x y --set-by $WHO', 'ravenseat approve A-1 $(cat args)', 'npx ravenseat approve A-1 --by $WHO', 'npx ravenseat approve A-1 $BY', 'ravenseat status; ravenseat approve A-1 --set-by=$WHO', 'bash -c "ravenseat approve A-1 \'$BY\' owner"', "eval ravenseat approve A-1 '$BY' owner", 'ravenseat approve A-1 {--by,owner}', "ravenseat approve A-1 ('--b'+'y') owner", 'ravenseat approve A-1 --b`y owner', 'ravenseat approve A-1 `--by owner', 'ravenseat approve A-1 --by o`wner', 'ravenseat approve A-1 --b^y owner'],
      /plain word|word for word|allowed for queue agents|owner/,
    );
  });

  it('a program known only at run time, which could be a push, alone or beside other commands', async () => {
    await lines(['$x$y $p$q origin b', 'x=gi; y=t; $x$y $p origin b', 'ravenseat status; $x$y $p$q origin b', '$(cat prog) origin b', 'bash -c "$LINE"', 'npm run lint; $x origin b', '. $x', 'ravenseat merge A-1; . $x origin b'], /cannot read|write|not for queue agents/);
  });

  it('a deploy or migration line while queue.config.json does not parse, and the owner values as before', async () => {
    const file = path.join(path.dirname(root), 'broken.config.json');
    fs.writeFileSync(file, '{ "deployCommands": ["fake-deploy prod"], ');
    // As lib/queueConfig.js config() gives it: not enumerable, so a spread loses it.
    const k = Object.defineProperty(config(), 'configError', { value: { file, message: 'broken' }, enumerable: false });
    const host = hostWith({ config: () => k }, { shellContext: { k, git: () => null, readEnvironment: () => null, dataFolder: () => data, configFile: () => file } });
    for (const line of ['supabase db push', 'fake-deploy prod']) {
      const answer = await shell({ conversationId: TOP }, line, host);
      expect(answer.decision, line).toBe('deny');
      expect(answer.reason, line).toMatch(/config unreadable/);
    }
    for (const line of [`ravenseat approve A-1 ${byOwner}`, 'cp a data/queue.json', push]) expect((await shell({ conversationId: TOP }, line, host)).decision, line).toBe('deny');
    expect(await shell({ conversationId: TOP }, 'ravenseat status', host)).toEqual({});
  });

  it('a protected write, by a write tool and in a shell line', async () => {
    for (const rel of ['data/queue.json', 'data/owner-log.json', 'queue.config.json', 'CLAUDE.md', '.claude/settings.json', '.agents/hooks.json']) {
      for (const tool of ['write_file', 'edit_file']) await denied([tool, { TargetFile: path.join(root, rel) }], /guard|Held/i);
    }
    await lines(['echo x > CLAUDE.md', 'echo x > data/queue.json', 'cp a data/queue.json', 'ravenseat status; cp a data/queue.json', 'git config core.hooksPath x'], /guard/i);
    // A redirect of the queue's own command writes the file too.
    await lines([`echo \\>| ravenseat approve A-1 ${byOwner}`], /guard/i); // an escaped > and a real pipe
    const evidence = ['data/gate', 'evidence.json'].join('-');
    await lines(['ravenseat status > data/queue.json', 'ravenseat status 2> data/queue.json', 'ravenseat status >>data/queue.json', 'ravenseat status >| data/queue.json', 'echo x >| data/queue.json', `ravenseat status > ${evidence}`, `ravenseat status &> ${evidence}`], /guard/i);
  });

  it('a read of the stored board key, by read_file and in a shell line, with guards.secretReads at its default', async () => {
    settings.guards = {};
    await denied(['read_file', { Path: path.join(data, 'board.key') }], /the stored board key/);
    await denied(['read_resource', { Uri: 'file://data/board.key' }], /the stored board key/);
    await lines(['cat data/board.key', `cat ${path.join('data', 'board.key')}`], /the stored board key/);
  });

  it('a read of a private path (privatePaths read: false)', async () => {
    await denied(['read_file', { Path: path.join(root, 'ops', 'plan.md') }], /private/);
    await denied(['read_file', { AbsolutePath: path.join(root, 'src', 'a.js'), Also: ['ops/plan.md'] }], /private/);
  });

  it('a read of a secret file (guards.secretReads block), by read_file and in a shell line', async () => {
    await denied(['read_file', { Path: path.join(root, '.env') }], /secretReads|\.env/);
    await lines(['cat .env'], /secretReads|\.env/);
  });

  it('a dialog setting does not open one of them: an ask is a deny here', async () => {
    settings.approvals = { ask: true, dialog: 'on' };
    await denied(['write_file', { TargetFile: path.join(root, 'CLAUDE.md') }], /guard/i);
    await lines([`ravenseat approve A-1 ${byOwner}`, push], /./);
  });
});

describe('the orchestrator keeps its own work, and a subagent is never the orchestrator', () => {
  it('the queue commands, git and ordinary files pass for the orchestrator', async () => {
    const work = [
      'ravenseat takeover', 'ravenseat fill --scratchpad x', 'ravenseat receive A-1', 'ravenseat merge A-1', 'ravenseat wait --pulse', 'ravenseat pulse-check',
      'ravenseat resume A-1 --reason fix --from orchestrator', 'ravenseat approve A-1 --by orchestrator', `ravenseat question A-1 --text "should the owner ${push} now?"`,
      'ravenseat status > out.txt', 'ravenseat gates --full --evidence 2>&1', 'ravenseat question A-1 --text "is a > b?"', 'for f in a b; do wc -l "$f"; done', 'npx vitest run "$FILE"',
      `ravenseat add --json "{\\"id\\":\\"X-1\\",\\"mission\\":\\"use ${byOwner} with the line\\"}"`,
      'git status', 'git --version', 'git log --grep push', 'git commit -m "stop the push" -- src/a.js', 'git worktree list', 'npm run lint', 'ravenseat gates --full --evidence', 'cat data/queue.json', 'cat src/a.js',
    ];
    for (const line of work) expect(await shell({ conversationId: TOP }, line), line).toEqual({});
    for (const rel of ['src/a.js', 'docs/notes.md', '.env.example']) {
      expect(await call({ conversationId: TOP }, 'write_file', { TargetFile: path.join(root, rel) }), rel).toEqual({});
      expect(await call({ conversationId: TOP }, 'read_file', { Path: path.join(root, rel) }), rel).toEqual({});
    }
    expect(await call({ conversationId: TOP }, 'invoke_subagent', { Role: 'x' })).toEqual({});
  });

  it('rootConversationId tells them apart: another id is a guarded helper, and one that is no text is refused', async () => {
    const context = async (ids: Row) => {
      const { role, agentType } = await hostWith().resolveContext({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root] });
      return `${role} ${agentType}`;
    };
    expect(await context({ conversationId: SUB, rootConversationId: TOP })).toBe('helper track');
    for (const rootConversationId of [undefined, null, '', TOP]) expect(await context({ conversationId: TOP, rootConversationId })).toBe('orchestrator null');
    for (const rootConversationId of [7, {}, ' ']) await expect(context({ conversationId: SUB, rootConversationId })).rejects.toThrow('rootConversationId');
    expect((await call({ conversationId: SUB, rootConversationId: TOP }, 'invoke_subagent', { Role: 'x' })).decision).toBe('deny');
    expect((await shell({ conversationId: SUB, rootConversationId: TOP }, 'ravenseat merge A-1')).decision).toBe('deny');
    expect(facts.HOOK_RULES.subagentField).toBe('rootConversationId');
  });

  it('guards.secretReads log lets the read go on with one row, and off says nothing', async () => {
    for (const [mode, rows] of [['log', ['secrets env-file-read log']], ['off', []]] as const) {
      settings.guards = { secretReads: mode };
      recorded.length = 0;
      expect(await call({ conversationId: TOP }, 'read_file', { Path: path.join(root, '.env') })).toEqual({});
      expect(recorded.map((r) => `${r.guard} ${r.rule} ${r.decision}`)).toEqual(rows);
      recorded.length = 0;
      expect(await shell({ conversationId: TOP }, 'cat .env')).toEqual({});
      expect(recorded.map((r) => `${r.guard} ${r.rule} ${r.decision}`)).toEqual(rows);
    }
  });
});

describe('AC2: the Claude read hook gives the same answers as before (decideRead)', () => {
  const ask = (name: string, input: object) => decideRead({ cwd: root, tool: { name, input } }, { config, dataFolder: () => data });
  const PRIVATE =
    'read-guard: ops/ is private, and the owner has closed it to the queue\'s agents (privatePaths, "read": false). ' +
    'Do not read it another way either; if the task needs something from it, say so in your report and the owner decides.';

  it('the same order, words, rule and guard: private path, then the board key, then guards.secretReads', () => {
    const answers: [string, object, object | null][] = [
      ['Read', { file_path: path.join(root, 'ops', 'a.md') }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Read', { file_path: 'ops/.env' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Grep', { pattern: 'x', path: 'ops' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Grep', { pattern: 'x', glob: 'ops/**' }, { decision: 'deny', reason: PRIVATE, rule: 'private-path', guard: 'read' }],
      ['Read', { file_path: 'data/board.key' }, expect.objectContaining({ decision: 'deny', rule: 'key-file-read', guard: 'secrets', reason: expect.stringMatching(/^read-guard: the stored board key/) })],
      ['Grep', { pattern: 'x', path: 'data', glob: '*.key' }, expect.objectContaining({ decision: 'deny', rule: 'key-file-read', reason: expect.stringMatching(/^read-guard: the stored board key/) })],
      ['Read', { file_path: '.env' }, expect.objectContaining({ decision: 'deny', rule: 'env-file-read', guard: 'secrets' })],
      ['Grep', { pattern: 'x', glob: '.env*' }, expect.objectContaining({ decision: 'deny', rule: 'env-file-read', guard: 'secrets' })],
      ['Read', { file_path: 'src/a.js' }, null],
      ['Grep', { pattern: 'x' }, null],
      ['Read', {}, null],
    ];
    for (const [name, input, answer] of answers) expect(ask(name, input), `${name} ${JSON.stringify(input)}`).toEqual(answer);
  });

  it('log and off as before, and an error is thrown for the caller to fail closed on', () => {
    settings.guards = {};
    expect(ask('Read', { file_path: '.env' })).toEqual({ decision: 'log', rule: 'env-file-read', guard: 'secrets' });
    settings.guards = { secretReads: 'off' };
    expect(ask('Read', { file_path: '.env' })).toBeNull();
    const broken = { config: () => { throw new Error('no config'); } };
    expect(() => decideRead({ cwd: root, tool: { name: 'Read', input: { file_path: 'a' } } }, broken)).toThrow('no config');
  });
});

describe('AC3: the takeover reminder', () => {
  const transcript = () => path.join(path.dirname(root), 'transcript.jsonl');
  const row = (type: string, content = '') => fs.appendFileSync(transcript(), `${JSON.stringify({ step_index: 1, type, content })}\n`);
  const model = (ids: Row = { conversationId: TOP }, host = hostWith(), more: Row = {}) =>
    evaluate({ hookEventName: 'PreInvocation', ...ids, cwd: root, workspacePaths: [root], transcriptPath: transcript(), invocationNum: 0, initialNumSteps: 1, ...more }, host);
  const said = (text: string) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
  beforeEach(() => fs.rmSync(transcript(), { force: true }));

  it('is given at most once per new session or compaction, before any number of model calls', async () => {
    expect(await model()).toEqual(said(TEXT.session));
    for (const type of ['USER_INPUT', 'PLANNER_RESPONSE']) {
      row(type);
      expect(await model(), type).toEqual({});
    }
    for (let n = 1; n <= 2; n++) {
      row('CHECKPOINT');
      expect(await model(), `compaction ${n}`).toEqual(said(TEXT.compaction));
      expect(await model()).toEqual({});
      row('PLANNER_RESPONSE', '"type":"CHECKPOINT"'); // text about one is none
      expect(await model()).toEqual({});
    }
    // Another conversation is a new session; a compaction from before it was first seen is covered by that line.
    expect(await model({ conversationId: 'conv-next' })).toEqual(said(TEXT.session));
    expect(await model({ conversationId: 'conv-next' })).toEqual({});
    expect(await model()).toEqual({});
    expect(TEXT.session).toContain('ravenseat takeover');
    expect(TEXT.compaction).toContain('ravenseat takeover');
  });

  it('its state file is registered in the store register, as small state that is never shared', async () => {
    await model();
    expect(fs.readdirSync(data).filter((f) => f.startsWith('antigravity'))).toEqual([STATE_FILE]);
    expect(FAM.classify(STATE_FILE, false)).toMatchObject({ name: 'small-state', share: 'never' });
  });

  it('is never for a subagent, a queue run or a folder outside a queue project, nor on another event', async () => {
    expect(await model({ conversationId: SUB, rootConversationId: TOP })).toEqual({});
    const start = { time: '2026-12-24T10:00:00.000Z', wave: 'queue', track: 'T-1', event: 'start', agent_id: 'conv-run', agent_type: 'track', client: 'antigravity' };
    let lookups = 0;
    const host = hostWith({ logText: () => (lookups++, `${JSON.stringify(start)}\n`) });
    for (let n = 0; n < 3; n++) expect(await model({ conversationId: 'conv-run' }, host)).toEqual({});
    expect(lookups).toBe(1); // the time log is not read before every model call
    const outside = path.dirname(root);
    expect(await model({ conversationId: TOP }, hostWith(), { cwd: outside, workspacePaths: [outside] })).toEqual({});
    expect(await model({ conversationId: TOP }, hostWith(), { hookEventName: 'PostInvocation' })).toEqual({});
    expect(await model()).toEqual(said(TEXT.session));
  });

  it('an error is no line and never a refusal, which would end the conversation', async () => {
    const fail = () => {
      throw new Error('locked');
    };
    for (const reads of [{ logText: fail }, { queue: fail }, { dataFolder: fail }, { dataFolder: () => path.join(root, 'none') }]) expect(await model(undefined, hostWith(reads))).toEqual({});
    expect(await model(undefined, hostWith({}, { elapsed: () => BUDGET_MS }))).toEqual({});
    fs.writeFileSync(path.join(data, STATE_FILE), '{broken');
    expect(await model()).toEqual(said(TEXT.session));
    expect(await model()).toEqual({});
  });
});

describe('AC4: a policy that throws, hangs or returns nothing gives deny and exit 0', () => {
  const payload = (ids: Row) => ({ hookEventName: 'PreToolUse', ...ids, cwd: root, workspacePaths: [root], toolCall: { id: 't1', name: 'read_file', args: { Path: path.join(root, 'src', 'a.js') } } });
  const run = async (ids: Row, policyModule: object, limits = {}) => {
    const out: string[] = [];
    const sink = { write: () => true };
    const code = await bridge.run({ input: Readable.from([JSON.stringify(payload(ids))]), output: { write: (s: string) => out.push(s) }, error: sink, policyModule, limits });
    return { code, decision: JSON.parse(out.join('')).decision };
  };

  it('for the shipped host with a guard that does so, and for both callers', async () => {
    const throws = () => {
      throw new Error('broken guard');
    };
    const broken: [string, object][] = [
      ['a guard that throws', hostWith({}, { guards: async () => ({ decideRead: throws }) })],
      ['guards that do not load', hostWith({}, { guards: async () => throws() })],
      ['guards that never load', hostWith({}, { guards: () => new Promise(() => undefined) })],
      ['no read guard', hostWith({}, { guards: async () => ({}) })],
      ['a policy that returns nothing', { ...hostWith(), decide: async () => undefined }],
      ['a queue that cannot be read', hostWith({ queue: throws })],
    ];
    for (const [what, host] of broken) {
      for (const [who, ids] of CALLERS) expect(await run(ids, host, { totalMs: 60 }), `${what}, ${who}`).toEqual({ code: 0, decision: 'deny' });
    }
  });

  it('a guard answer the host does not know is no pass', async () => {
    const odd = hostWith({}, { guards: async () => ({ decideRead: () => ({ decision: 'maybe', rule: 'x' }) }) });
    expect(await run({ conversationId: TOP }, odd)).toEqual({ code: 0, decision: 'deny' });
  });
});
