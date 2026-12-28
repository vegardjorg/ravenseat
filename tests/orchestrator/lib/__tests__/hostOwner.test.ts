// =============================================================
// hostOwner.test.ts: who may make an owner call, by the programs above the command (lib/approval/hostOwner.js, HOST-OWNER-1).
//
// On process lists, a recorded host and a board note passed in: no process is started and no process list is read. The real
// entries (queue.mjs, setup.mjs, merge-track.mjs, the board) are in hostOwner.e2e.test.ts.
// =============================================================
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import * as AG from './antigravitySessionRows';
import { asks, runs, says, THREAD, writeSession } from './codexSessionRows';

const require = createRequire(import.meta.url);
const HO = require('../../../../plugin/scripts/orchestrator/lib/approval/hostOwner.js');

type Row = { pid: number; ppid: number; name: string; cmd: string; started?: number };
/** A chain, nearest first: a name, or [name, command line]. Started one second apart, the nearest last. */
const chain = (...rows: (string | [string, string])[]): Row[] =>
  rows.map((r, i) => {
    const [name, cmd] = Array.isArray(r) ? r : [r, r];
    return { pid: 100 + i, ppid: 101 + i, name, cmd, started: 1_000_000 - i * 1000 };
  });

const CODEX = chain('bash.exe', 'codex.exe', 'WindowsTerminal.exe');
const AGY = chain('powershell.exe', 'agy.exe', 'WindowsTerminal.exe');
const CLAUDE = chain('bash.exe', 'claude.exe', 'WindowsTerminal.exe');
const TERMINAL = chain('pwsh.exe', 'WindowsTerminal.exe', 'explorer.exe');
const CUT = chain('bash.exe', 'node.exe');
/** A Claude Code builder a runner of another client started detached: the runner's own parent has exited. */
const BUILDER = chain('bash.exe', 'claude.exe', ['node.exe', 'node client-runner.mjs']);
const BOARD_CMD = '"C:\\Program Files\\nodejs\\node.exe" C:\\x\\scripts\\orchestrator\\queue-board.mjs --port 2000';
/** A click on a board whose terminal is closed: nothing stands above it any more. */
const CLICK = chain(['node.exe', BOARD_CMD]);
const NOTE = { pid: 100, started: new Date(1_000_500).toISOString() };

type Call = { name: string; args: string[]; config?: object; queue?: () => object; interactive?: boolean };
const ask = (call: Call, list: Row[] | null, o: { host?: string; board?: object | null } = {}): string | null =>
  HO.check(call, { list: () => list, host: o.host ?? 'claude', board: () => o.board ?? null, pid: 100 });

const line = (text: string): Call => {
  const [name, ...args] = text.split(' ');
  return { name, args };
};

/** Every form calls.js overrideOf knows, the commands of the mission first. */
const OWNER_CALLS = [
  'away on --by owner',
  'decide --seen Q-1 --by owner',
  'settings set queue.x 1 --by owner',
  'plan accept PLAN-1 --set-by owner', // the plan inbox (cli/planInbox.mjs): accept, decline and merge
  'plan decline PLAN-1 --set-by owner',
  'plan merge PLAN-1 --into PLAN-2 --set-by owner',
  'edit A-1 --add-files a.js --by owner',
  'edit A-1 --add-files a.js --by=owner',
  'approve A-1 --by theBoard',
  'plan prioritize PLAN-1 --set-by=Owner',
  'mode lite --i-understand',
  'merge A-1 --allow-guard',
  'merge A-1 --force',
  'merge-track queue/A-1 --allow-guard',
  'surface accept',
  'owner-log accept',
  'helpers approve x',
  'decide --apply-recommended',
  'board --key-file x',
  'pr --post',
  'settings set permissions.queueWork on',
  'setup --preset solo --i-understand --by owner',
  // A session's own setup (HOST-UNDO-1).
  'setup --client codex --apply',
  'setup --client antigravity --undo 2026-12-26 --apply',
  'setup --settings',
  'setup --settings local --adopt-permissions',
  'setup --claude-md',
  'setup --overwrite --target ../x',
  'setup --update',
  'setup --upgrade',
].map(line);

/** The powers and pairings, which carry no owner value. */
const POWER_CALLS = [
  'plugins pair phone --may owner-answer',
  'plugins pair phone',
  'hooks pair phone',
  'plugins add ./phone --yes --may owner-answer,push-force',
  'plugins add ./phone --yes --may=all',
].map(line);

const OFF = { approvals: { ask: false } };
const WEAKER: Call[] = [
  { ...line('settings set secretScan.enabled off'), config: OFF },
  { ...line('settings set secretScan.enabled off'), config: {} },
  { ...line('settings set gitSurface off'), config: { ...OFF, gitSurface: 'stop' } },
  { ...line('settings set proposals.autoAccept.enabled on'), config: OFF, queue: () => ({}) },
];
const STRONGER: Call[] = [
  { ...line('settings set secretScan.enabled on'), config: { ...OFF, secretScan: { enabled: false } } },
  { ...line('settings set gitSurface stop'), config: { ...OFF, gitSurface: 'off' } },
  { ...line('settings set proposals.autoAccept.enabled off'), config: OFF, queue: () => ({ proposals: { autoAccept: { enabled: true } } }) },
  { ...line('settings set communication.mode engineer'), config: OFF },
];
/** Always recorded as the owner's, with no --by: they publish, take a protection away or rewrite the owner's files. */
const HARM_CALLS = [
  'share on',
  'share on --public-ok --yes',
  'share on --yes --dry-run', // share knows no --dry-run, so this turns it on
  'backup on D:/x --yes',
  'backup restore D:/x',
  'backup restore D:/x --project a --machine b --yes',
  'private remove notes/',
  'secrets clean',
  'secrets clean --yes',
  'secrets ignore 0123456789abcdef --note x',
].map(line);

/** The config with one path agents may not read, and one they may. */
const NO_READ = { privatePaths: [{ path: 'notes/', read: false }, 'open/'] };
const json = (name: string, ...args: string[]): Call => ({ name, args });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'host-owner-json-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const file = (name: string, text: string) => {
  fs.writeFileSync(path.join(TMP, name), text);
  return path.join(TMP, name);
};
/**
 * One form each of a command that is routine otherwise (HOST-OWNER-2), and the forms next to it that pass. `checks turn-on`
 * for a card that shares the queue files is tested below with a project's own card: no built-in card does.
 */
const ONE_FORM: Call[] = [
  ...['private add notes/', 'private add notes', 'private add .\\notes\\', 'private add --json notes/'].map((t) => ({ ...line(t), config: NO_READ })),
  // A list that cannot be read may have the path.
  { ...line('private add x/'), config: { privatePaths: { path: 'x/', read: false } } },
  { ...line('private add x/'), config: { configError: { message: 'broken' } } },
];
const JSON_CALLS: Call[] = [
  json('add', '--json', '{"id":"A-2","added_by":"owner"}'),
  json('edit', 'A-1', '--json', '{"answered_by":"theBoard"}'),
  json('edit', 'A-1', '--json', '{"remarks":["Files added: a.ts (by owner)"]}'),
  json('plan', 'edit', 'p-1', '--field', 'priority_set_by=owner'),
  json('plan', 'new', '--file', file('plan.json', '[{"id":"p-1","decision_skip":{"by":"Owner"}}]')),
  json('add', '--file', file('task.json', '{"tasks":[{"id":"A-2","added_by":"owner (chat line)"}]}')),
  json('edit-many', '--file', file('bom.json', '﻿[{"id":"A-1","approved_by":"owner"}]')),
  json('add', '--file', TMP), // no plain file, as a pipe is: it is not read here
];
const NEAR: Call[] = [
  line('checks turn-on allowlist-scan'),
  line('checks turn-on no-such-card'),
  line('checks turn-on queue-backup'), // the backup's card asks, and the command itself refuses to turn it on
  line('checks show queue-backup'),
  line('checks dismiss queue-backup'),
  ...['private add notes/ --no-read', 'private add open/', 'private add notes/sub/', 'private add new/', 'private list'].map((t) => ({ ...line(t), config: NO_READ })),
  line('secrets unignore 0123456789abcdef'),
  json('add', '--json', '{"id":"A-2","added_by":"codex"}', '--approved'),
  json('add', '--file', file('plain.json', '{"id":"A-2","title":"Ask the owner"}')),
  json('add', '--file', path.join(TMP, 'none.json')),
  json('finding', 'A bug', '--file', path.join(TMP, 'plan.json')),
  json('resume', 'A-1', '--answer', 'the owner said yes'),
];
/** The rest of pluginActions.js OWNER_ONLY: routine work an orchestrator of any client does. */
const ROUTINE: Record<string, string[]> = {
  share: ['off'],
  backup: ['off'],
  private: ['add'],
  secrets: ['scan'],
  qa: ['deviation'],
  checks: ['turn-on'],
  plan: ['capture'],
  issues: ['import'],
  resume: ['--answer'],
};
const ROUTINE_CALLS = [
  'share off',
  'share status',
  'backup off',
  'backup now',
  'backup status',
  'private add notes/ --no-read',
  'private list',
  'secrets scan --history',
  'secrets clean --dry-run',
  'qa deviation A-1 text',
  'checks turn-on trail',
  'plan capture title',
  'issues import 4',
  'resume A-1 --answer text',
].map(line);
const ALL = [...OWNER_CALLS, ...POWER_CALLS, ...HARM_CALLS, ...WEAKER, ...ONE_FORM, ...JSON_CALLS];
const words = (c: Call) => [c.name, ...c.args].join(' ');

describe("SELF-ACCESS-1: the owner's yes in the Codex chat, read by the command itself", () => {
  const HOME = path.join(TMP, 'home');
  const FOLDER = path.join(TMP, 'data');
  fs.mkdirSync(FOLDER, { recursive: true });
  const SCRIPTS = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
  const YES = [asks('May I approve A-1?'), ...says('yes')];
  const text = `approve A-1 --by owner`;
  type Opts = { session?: (object | string)[]; argv?: string[]; list?: Row[]; env?: object; source?: unknown; config?: object };
  const run = (command: string, { session, argv, list = CODEX, env = { CODEX_THREAD_ID: THREAD }, source, config = {} }: Opts = {}): string | null => {
    fs.rmSync(HOME, { recursive: true, force: true });
    if (session) writeSession(HOME, session as Parameters<typeof writeSession>[1], { source });
    const c = line(command);
    return HO.check({ ...c, config }, { list: () => list, host: 'codex', board: () => null, pid: 100, folder: FOLDER, env, home: HOME, argv: argv ?? command.split(' ') });
  };
  const ran = runs(`ravenseat ${text}`);

  it('opens the step the owner said yes to', () => {
    expect(run(text, { session: [...YES, ran] })).toBeNull();
    const said = [...text.split(' '), '--owner-said', 'yes'];
    expect(run(text, { argv: said, session: [...YES, runs(`ravenseat ${text} --owner-said "yes"`)] })).toBeNull();
  });

  it('opens nothing with approvals.ask on, and the refusal then names no chat', () => {
    const session = [...YES, ran];
    expect(run(text, { session, config: { approvals: { ask: false } } })).toBeNull();
    const held = run(text, { session, config: { approvals: { ask: true } } });
    expect(held).toMatch(/runs under "codex"/);
    expect(held).not.toMatch(/Codex chat/);
  });

  it('opens a step with no task id when the question has its words, and a merge override with the quoted yes', () => {
    for (const [command, question, said] of [
      ['away on --by owner', 'May I turn away on?', 'yes'],
      ['share on', 'Skal jeg slå share on?', 'ja'],
      ['merge A-1 --allow-guard --by owner --owner-said yes', 'Merge A-1 with --allow-guard?', 'yes'],
    ]) {
      const [head] = command.split(' --owner-said');
      const session = (asked: string, ago = 5000) => [asks(asked, Date.now() - ago - 1000), ...says(said, { at: Date.now() - ago }), runs(`ravenseat ${command}`)];
      const o = { argv: command.split(' ') };
      expect(run(head, { ...o, session: session(question) }), command).toBeNull();
      expect(run(head, { ...o, session: session('May I tidy the docs?') }), command).toMatch(/runs under "codex"/);
      expect(run(head, { ...o, session: session(question, 31 * 60_000) }), `${command}, an old yes`).toMatch(/runs under "codex"/);
    }
  });

  it('GUARD-CMD-TEXT-1: a --reading must name what the owner was asked, also when the call is given a command text', () => {
    const reading = 'T-9: the owner said ja';
    const answer = (head: string, asked: string) =>
      run(head, { argv: [...head.split(' '), '--reading', reading], session: [asks(asked), ...says('ja'), runs(`ravenseat ${head} --reading "${reading}"`)] });
    for (const head of ['add --id T-9 --by owner', 'add --id T-9 --done x --by owner']) {
      expect(answer(head, 'Skal jeg legge til T-9?'), head).toBeNull();
      expect(answer(head, 'Skal jeg rydde i docs?'), head).toMatch(/runs under "codex"/);
    }
  });

  it('opens nothing without a file, for another thread, for a call that session did not make, or for a line that is not the owner own', () => {
    const none: Record<string, Opts> = {
      'no file': {},
      'no thread id': { session: [...YES, ran], env: {} },
      'another thread': { session: [...YES, ran], env: { CODEX_THREAD_ID: THREAD.replace('0', 'f') } },
      'a session that did not run it': { session: YES },
      'a call from before the yes': { session: [runs(`ravenseat ${text}`, Date.now() - 8000), ...YES] },
      'codex exec': { session: [...YES, ran], source: 'exec' },
      'a subagent': { session: [...YES, ran], source: { subagent: 'worker' } },
      'no yes': { session: [YES[0], ran] },
      'a tool text': { session: [YES[0], ...says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false }), ran] },
      'a schedule': { session: [YES[0], ...says('yes', { trigger: 'schedule' }), ran] },
      'a yes to something else': { session: [asks('May I tidy the docs?'), ...says('yes'), ran] },
      'an unreadable row': { session: [...YES, '{"type":', ran] },
    };
    for (const [what, o] of Object.entries(none)) expect(run(text, o), what).toMatch(/runs under "codex"/);
    const setup = 'setup --client codex --apply';
    expect(run(setup, { session: [asks(`May I run ${setup}?`), ...says('yes'), runs(`ravenseat ${setup}`)] })).toMatch(/runs under "codex"/);
  });

  it('lets the step of a decide or a merge of this install through, and of nothing else', () => {
    const under = (cmd: string) => chain(['node.exe', cmd], 'bash.exe', 'codex.exe');
    const node = '"C:\\Program Files\\nodejs\\node.exe"';
    const queue = path.join(SCRIPTS, 'queue.mjs');
    const step = (command: string, cmd: string) => run(command, { list: under(cmd) });
    expect(step('resolve Q-1 --by owner', `${node} "${queue}" decide --seen Q-1 --by owner`)).toBeNull();
    expect(step('merge-track queue/A-1 --allow-guard', `${node} ${queue} merge A-1 --allow-guard`)).toBeNull();
    // As plugin/bin/ravenseat.cmd and plugin/bin/ravenseat (sh) start it.
    const bin = path.resolve(SCRIPTS, '../../bin');
    for (const shim of [`node  "${bin}${path.sep}..${path.sep}scripts${path.sep}orchestrator${path.sep}ravenseat.mjs"`, `node ${bin.replace(/\\/g, '/')}/../scripts/orchestrator/ravenseat.mjs`]) {
      expect(step('resolve Q-1 --by owner', `${shim} decide --seen Q-1 --by owner`), shim).toBeNull();
      expect(step('resolve Q-1 --by owner', `${shim} show`), shim).toMatch(/runs under "codex"/);
    }
    // A shell with that text in its own line is no decide.
    for (const cmd of [`bash -c "/usr/bin/node ${queue} decide --seen Q-1 --by owner"`, `bash x.sh /usr/bin/node ${queue} decide --seen Q-1 --by owner`])
      expect(run('resolve Q-1 --by owner', { list: chain(['bash.exe', cmd], 'codex.exe') }), cmd).toMatch(/runs under "codex"/);
    for (const [command, cmd] of [
      ['resolve Q-1 --by owner', `${node} "${queue}" show`],
      ['resolve Q-1 --by owner', `${node} "${queue}" decide`],
      ['resolve Q-1 --by owner', `${node} "${queue}" merge A-1 --allow-guard`],
      ['resolve Q-1 --by owner', `${node} C:\\tmp\\queue.mjs decide --seen Q-1 --by owner`],
      ['resolve Q-1 --by owner', `${node} C:\\tmp\\x.mjs "${queue}" decide --seen Q-1 --by owner`],
      ['merge-track queue/A-1 --allow-guard', `${node} "${queue}" merge A-1`],
    ])
      expect(step(command, cmd), cmd).toMatch(/runs under "codex"/);
  });
});

describe("AGY-OWNER-APP-1: the owner's yes in the Antigravity chat, read by the command itself", () => {
  const HOME = path.join(TMP, 'agy-home');
  const FOLDER = path.join(TMP, 'agy-data');
  fs.mkdirSync(FOLDER, { recursive: true });
  const text = 'approve A-1 --by owner';
  const YES = [AG.asks('May I approve A-1?'), AG.says('yes')];
  const ran = AG.runs(`ravenseat ${text}`);
  type Opts = { rows?: (AG.Row | string)[]; app?: string; conversation?: string; env?: object; config?: object };
  /** The refusal of a command that runs in conversation CONV, or null. */
  const run = (command: string, { rows, app, conversation, env = {}, config = {} }: Opts = {}): string | null => {
    fs.rmSync(HOME, { recursive: true, force: true });
    if (rows) AG.writeTranscript(HOME, rows, { app, conversation });
    const own = { ANTIGRAVITY_CONVERSATION_ID: AG.CONV, ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.CONV, ...env };
    return HO.check({ ...line(command), config }, { list: () => AGY, host: 'antigravity', board: () => null, pid: 100, folder: FOLDER, env: own, home: HOME, cwd: TMP, argv: command.split(' ') });
  };

  it('opens the step the owner said yes to, in the desktop app and in the terminal', () => {
    for (const app of [AG.APP, AG.CLI]) expect(run(text, { rows: [...YES, ran], app }), app).toBeNull();
    expect(run('away on --by owner', { rows: [AG.asks('May I turn away on?'), AG.says('yes'), AG.runs('ravenseat away on --by owner')] })).toBeNull();
  });

  it('opens nothing for a run Ravenseat started or a subagent, also when its first row is the prompt it was given', () => {
    const rows = [AG.says('approve A-1'), AG.runs(`ravenseat ${text}`)]; // both from one clock: ran is as old as the file's load
    expect(run(text, { rows })).toBeNull();
    for (const env of [{ RAVENSEAT_TASK_ID: 'B-1' }, { RAVENSEAT_HELPER_RUN: '1' }, { ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.OTHER }])
      expect(run(text, { rows, env }), JSON.stringify(env)).toMatch(/runs under "antigravity"/);
  });

  it('opens nothing on a yes from another conversation, without a transcript, or on a line that is not the owner own', () => {
    const NOW = Date.now(); // one clock for the rows: YES is as old as the file's load
    const none: Record<string, Opts> = {
      'no transcript': {},
      'an unknown folder': { rows: [...YES, ran], app: 'antigravity-next' },
      'a yes in another conversation': { rows: [...YES, ran], conversation: AG.OTHER },
      'the id of a conversation that did not run it': { rows: YES },
      'a call from before the yes': { rows: [AG.asks('May I approve A-1?', NOW - 9000), AG.runs(`ravenseat ${text}`, NOW - 8000), AG.says('yes', { at: NOW - 5000 })] },
      'no conversation id': { rows: [...YES, ran], env: { ANTIGRAVITY_CONVERSATION_ID: undefined } },
      'a system message': { rows: [YES[0], AG.system('yes, approve A-1'), ran] },
      'a tool result': { rows: [YES[0], AG.toolResult('yes, approve A-1'), ran] },
      'an unknown writer': { rows: [YES[0], AG.says('yes', { source: 'USER_IMPLICIT' }), ran] },
      'an unreadable row': { rows: [...YES, '{"type":', ran] },
      'a yes to something else': { rows: [AG.asks('May I tidy the docs?'), AG.says('yes'), ran] },
    };
    for (const [what, o] of Object.entries(none)) expect(run(text, o), what).toMatch(/runs under "antigravity"/);
    const setup = 'setup --client antigravity --apply';
    expect(run(setup, { rows: [AG.asks(`May I run ${setup}?`), AG.says('yes'), AG.runs(`ravenseat ${setup}`)] })).toMatch(/runs under "antigravity"/);
  });

  it('names its own chat in the refusal, and none with approvals.ask on', () => {
    expect(run(text)).toMatch(/In an Antigravity chat of the desktop app or the terminal the owner's own yes/);
    const held = run(text, { rows: [...YES, ran], config: { approvals: { ask: true } } });
    expect(held).toMatch(/runs under "antigravity"/);
    expect(held).not.toMatch(/ chat /);
  });
});

describe('AGY-FIX-GUARDS-1: a short yes to a plain merge question after the merge guard stopped the task', () => {
  const REPO = path.join(TMP, 'merge-repo');
  const REF = path.join(REPO, '.git', 'refs', 'heads', 'queue', 'T-1');
  const HOME = path.join(TMP, 'merge-home');
  const command = 'merge T-1 --allow-guard --by owner';
  let tip = '';
  beforeAll(() => {
    copyRepo(REPO, { extraBranch: { name: 'queue/T-1', files: { 'a.txt': 'a\n' }, message: 'a' } });
    tip = fs.readFileSync(REF, 'utf8').trim();
  });
  const CLIENTS: [string, (question: string) => { list: Row[]; env: object; transcript: string }][] = [
    ['codex', (q) => ({ list: CODEX, env: { CODEX_THREAD_ID: THREAD }, transcript: writeSession(HOME, [asks(q), ...says('yes'), runs(`ravenseat ${command} --owner-said yes`)]) })],
    ['antigravity', (q) => ({
      list: AGY,
      env: { ANTIGRAVITY_CONVERSATION_ID: AG.CONV, ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.CONV },
      transcript: AG.writeTranscript(HOME, [AG.asks(q), AG.says('yes'), AG.runs(`ravenseat ${command} --owner-said yes`)]),
    })],
  ];
  /** Does the yes count, for the hook (which uses it up) and for the command after it? stop: the commit the merge guard stopped. */
  const counts = (client: string, stop: string | null, { question = 'Can T-1 be merged now?', config = {} } = {}) => {
    fs.rmSync(HOME, { recursive: true, force: true });
    const FOLDER = fs.mkdtempSync(path.join(TMP, 'merge-data-')); // a new one each time: a removed one reads as lost records of used lines
    const at = new Date(Date.now() - 60_000).toISOString();
    const blocks = stop ? [{ code: 'merge-guard', from: at, stop: { tip: stop, at } }] : [];
    fs.writeFileSync(path.join(FOLDER, 'queue.json'), JSON.stringify({ tasks: [{ id: 'T-1', status: 'review', blocks }] }));
    const { list, env, transcript } = CLIENTS.find(([name]) => name === client)![1](question);
    const k = { root: REPO, branchPrefix: 'queue/', ...config };
    const argv = [...command.split(' '), '--owner-said', 'yes'];
    const hook = HO.saidYes(`ravenseat ${argv.join(' ')}`, { transcript, folder: FOLDER, config: k, use: true });
    const cli = HO.check({ ...line(command), config: k }, { list: () => list, host: client, board: () => null, pid: 100, folder: FOLDER, env, home: HOME, cwd: TMP, argv });
    return [hook, cli === null];
  };

  it.each(CLIENTS.map(([client]) => client))('%s: it counts for the commit that was stopped, and for no other', (client) => {
    expect(counts(client, tip)).toEqual([true, true]);
    expect(counts(client, 'b'.repeat(40)), 'another commit').toEqual([false, false]);
    expect(counts(client, null), 'no stop').toEqual([false, false]);
    expect(counts(client, tip, { question: 'Can T-2 be merged now?' }), 'another task').toEqual([false, false]);
  });

  it.each(CLIENTS.map(([client]) => client))('%s: with no readable tip of the task branch it does not count', (client) => {
    expect(counts(client, tip, { config: { branchPrefix: 'other/' } }), 'no such branch').toEqual([false, false]);
    expect(counts(client, tip, { config: { root: path.join(TMP, 'not-there') } }), 'no repository').toEqual([false, false]);
  });
});

describe("CLIENT-GH-POST-1: a GitHub post with the owner's yes, in a session Codex or Antigravity leads", () => {
  // Built at run time: no file holds the split form itself.
  const P = ['--po', 'st'].join('');
  const SPLIT = 'a=--po; ravenseat pr ${a}st';
  const post = `pr ${P}`;
  const QUESTION = `May I run \`ravenseat ${post}\`?`;
  const node = 'node.exe';
  let n = 0;
  type Opts = { asked?: string; said?: string; hook?: boolean; list?: Row[] | null; env?: object; config?: object; ran?: string; source?: unknown; shown?: number; host?: string; last?: () => object | null };
  /** One session of each client: the data folder and the file of its chat. */
  const SESSIONS = {
    codex: {
      shell: 'codex.exe',
      env: { CODEX_THREAD_ID: THREAD } as object,
      write: (home: string, o: Opts, command: string) =>
        writeSession(home, [asks(o.asked ?? QUESTION), ...(o.said === '' ? [] : says(o.said ?? 'yes')), runs(o.ran ?? `ravenseat ${command}`)], { source: o.source }),
    },
    antigravity: {
      shell: 'agy.exe',
      env: { ANTIGRAVITY_CONVERSATION_ID: AG.CONV, ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.CONV } as object,
      write: (home: string, o: Opts, command: string) =>
        AG.writeTranscript(home, [AG.asks(o.asked ?? QUESTION), ...(o.said === '' ? [] : [AG.says(o.said ?? 'yes')]), AG.runs(o.ran ?? `ravenseat ${command}`)]),
    },
  };
  type Client = keyof typeof SESSIONS;
  /** The line the client ran, as the shell right below it shows it. */
  const under = (client: Client, line: string, ...between: (string | [string, string])[]) =>
    chain(...between, ['powershell.exe', `powershell.exe -NoProfile -Command "${line}"`], SESSIONS[client].shell, 'WindowsTerminal.exe');
  const session = (client: Client, command = post, o: Opts = {}) => {
    const dir = path.join(TMP, `post-${(n += 1)}`);
    const [home, folder] = [path.join(dir, 'home'), path.join(dir, 'data')];
    fs.mkdirSync(folder, { recursive: true });
    const transcript = SESSIONS[client].write(home, o, command);
    const config = o.config ?? {};
    const hook = () => HO.saidYes(`ravenseat ${command}`, { transcript, folder, config, use: true });
    if (o.hook !== false) hook();
    const list = o.list === undefined ? under(client, `ravenseat ${command}`) : o.list;
    const at = { list: () => list, host: o.host ?? client, last: o.last, board: () => null, pid: 100, folder, env: { ...SESSIONS[client].env, ...o.env }, home, cwd: TMP, argv: command.split(' '), shown: 'shown' in o ? o.shown : Date.now() - 10_000 };
    const c = { ...line(command), config };
    return { hook, check: () => HO.check(c, at) as string | null, last: () => HO.postRefusal(list, c, at) as string | null | undefined };
  };
  const CLIENTS = Object.keys(SESSIONS) as Client[];

  it.each(CLIENTS)('%s: the yes opens the post named in the question, once', (client) => {
    const asked = [(c: string) => `Shall I post it with \`ravenseat ${c}\`?`, (c: string) => `Skal jeg poste dette med ravenseat ${c}?`, (c: string) => `Shall I run \`${c}\` now?`];
    for (const [i, command] of [post, `issues report ${P}`, `release-notes --github --tag v2 ${P}`].entries()) {
      const s = session(client, command, { asked: asked[i](command), hook: false });
      expect(s.hook(), command).toBe(true);
      expect(s.check(), command).toBeNull();
      expect(s.last(), command).toBeNull();
      // The hook gives the yes no second time, and a call that got past the hook finds it used.
      expect(s.hook(), command).toBe(false);
      expect(s.check(), command).toMatch(new RegExp(`runs under "${client}"`));
      expect(s.last(), command).toMatch(/yes/);
    }
  });

  it.each(CLIENTS)('%s: no yes, a yes to something else, or one that no hook has checked opens nothing', (client) => {
    const none: Record<string, [Opts, string?]> = {
      'no answer': [{ said: '' }],
      'a no': [{ said: 'no' }],
      'a yes to other work': [{ asked: 'May I tidy the docs?' }],
      'a yes to another kind of post': [{ asked: `May I run \`ravenseat issues report ${P}\`?` }],
      'a yes to a post with another name': [{ asked: `May I run \`ravenseat pr --name b ${P}\`?` }],
      'a yes to other work, with the command beside the question': [{ asked: `\`ravenseat ${post}\` comes later. May I tidy the docs?` }],
      'a yes to a question that says not to': [{ asked: `May I go on and not run \`ravenseat ${post}\`?` }],
      'a yes to the post without its name': [{}, `pr --name b ${P}`],
      'hooks not installed': [{ hook: false }],
      'approvals.ask on': [{ config: { approvals: { ask: true } } }],
      'a run Ravenseat started': [{ env: client === 'codex' ? { CODEX_THREAD_ID: undefined } : { RAVENSEAT_TASK_ID: 'B-1' } }],
      ...(client === 'codex' ? { 'a subagent': [{ source: { subagent: 'worker' } }], 'codex exec': [{ source: 'exec' }] } : { 'a subagent': [{ env: { ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.OTHER } }] }),
    };
    for (const [what, [o, command]] of Object.entries(none)) {
      const s = session(client, command, o);
      expect(s.check(), what).toMatch(/runs under .*your own terminal/);
      expect(s.last(), what).toMatch(/yes/);
    }
  });

  const tag = (t: string) => `release-notes --github --tag ${t} ${P}`;
  const opens = (asked: string, command: string) => session('codex', command, { asked, hook: false }).hook();

  it('the question may hold the whole command in backticks, in quotes or in plain words', () => {
    for (const [asked, command] of [
      [`May I run "ravenseat ${tag('v2')}"?`, tag('v2')],
      [`May I run “${tag('v2')}”?`, tag('v2')],
      [`Shall I run 'ravenseat pr --name b ${P}'?`, `pr --name b ${P}`],
      [`Kan jeg kjøre ravenseat ${post} nå?`, post],
      [`May I run **ravenseat ${tag('v1.2')}** (a draft)?`, tag('v1.2')],
      [`May I run \`ravenseat ${post}\` and \`ravenseat issues report ${P}\`?`, post],
    ])
      expect(opens(asked, command), asked).toBe(true);
  });

  it('a question with the words of the command, but not the command as one sequence, opens nothing', () => {
    const opened: string[] = [];
    for (const [asked, command] of [
      [`May I post tag v2 as we did v1, with ravenseat ${tag('v1')}?`, tag('v2')],
      [`May I post tag v2 as we did v1, with \`ravenseat ${tag('v1')}\`?`, tag('v2')],
      [`Shall I ${P} the pr?`, post],
      [`May I run ravenseat ${tag('v2')} v1?`, tag('v2')],
      [`May I run ravenseat ${post} --name b?`, post],
      [`May I run ravenseat ${post} with --name b?`, post],
      [`May I run \`ravenseat ${post}\` with --name b?`, post],
      [`May I run X=1 ravenseat ${post}?`, post],
      [`May I run \`X=1 ravenseat ${post}\`?`, post],
      [`May I run ravenseat ${post}s?`, post],
      [`May I run the-post-asked-about?`, post],
    ])
      if (opens(asked, command)) opened.push(asked);
    expect(opened).toEqual([]);
  });

  it.each(CLIENTS)('%s: a preview first made after the yes, or with no time, posts nothing', (client) => {
    for (const shown of [Date.now(), NaN, undefined]) expect(session(client, post, { shown }).last(), String(shown)).toMatch(/first previewed after your newest line/);
  });

  // macOS and Linux: bash -c gives its own process to the last command, so no line stands between the client and the command.
  it.each(CLIENTS)("%s: with the client right above the command, the hook's mark for this yes stands in for the line", (client) => {
    const list = chain(SESSIONS[client].shell, 'WindowsTerminal.exe');
    const s = session(client, post, { list });
    expect(s.last()).toBeNull();
    expect(s.last()).toMatch(/no unused yes/);
    for (const o of [{ hook: false }, { hook: false, ran: SPLIT }, { said: 'no' }]) expect(session(client, post, { list, ...o }).last(), JSON.stringify(o)).toMatch(/no unused yes/);
  });

  it('a line that is not the plain command alone gets no yes from the hook, in either shell', () => {
    const cmd = `ravenseat ${post}`;
    const forms = [SPLIT, `X=1 ${cmd}`, `x=pr; ravenseat $x ${P}`, `ravenseat $x ${P}`, `ls; ${cmd}`, `echo "${cmd}" | bash`, `bash <<EOF\n${cmd}\nEOF`, `bash <<'EOF'\n${cmd}\nEOF`, `f() { ${cmd}; }; f`, `alias r=ravenseat; r ${post}`, `$env:X = 1; ${cmd}`, `Set-Alias r ravenseat; r ${post}`, `$c = @'\n${cmd}\n'@; iex $c`];
    for (const tool of ['Bash', 'PowerShell', undefined])
      for (const form of forms) {
        const dir = path.join(TMP, `post-${(n += 1)}`);
        fs.mkdirSync(dir, { recursive: true });
        const transcript = SESSIONS.codex.write(path.join(dir, 'home'), {}, post);
        expect(HO.saidYes(form, { transcript, folder: dir, use: true, tool }), `${tool}: ${form}`).toBe(false);
      }
  });

  it.each(CLIENTS)('%s: the line it ran must hold the word itself, and be there to read', (client) => {
    const other = client === 'codex' ? 'agy.exe' : 'codex.exe';
    const hidden: Record<string, [Row[], RegExp]> = {
      'built from a variable': [under(client, SPLIT), /one literal word/],
      'a longer word': [under(client, `ravenseat pr ${P}s`), /one literal word/],
      'built in the line, whole in a shell below it': [under(client, SPLIT, ['bash.exe', `bash -c "ravenseat ${post}"`]), /one literal word/],
      'a script file': [under(client, './x.ps1'), /one literal word/],
      'a shell whose line is hidden': [chain(['bash.exe', ''], SESSIONS[client].shell, 'WindowsTerminal.exe'), /could not be read\. Run it in your own terminal/],
      'a builder of the same client': [chain(['bash.exe', `bash -c "ravenseat ${post}"`], SESSIONS[client].shell, [node, 'node client-runner.mjs'], ['bash.exe', 'bash -c "ravenseat fill"'], SESSIONS[client].shell), /one literal word/],
      'a Claude Code builder': [chain(['bash.exe', `bash -c "ravenseat ${post}"`], 'claude.exe', [node, 'node client-runner.mjs'], SESSIONS[client].shell), /another client/],
      'under another client': [chain(['bash.exe', `bash -c "ravenseat ${post}"`], SESSIONS[client].shell, ['bash.exe', `bash -c "x ${P}"`], other), /another client/],
    };
    for (const [what, [list, why]] of Object.entries(hidden)) expect(session(client, post, { list }).last(), what).toMatch(why);
  });

  it.each(CLIENTS)('%s: with the client hidden, its yes opens no post while it is the recorded or the last host', (client) => {
    const last = () => ({ why: 'the last recorded host was another client' });
    const list: Record<string, Row[] | null> = { 'not readable': null, empty: [], cut: CUT, 'under Claude Code': BUILDER };
    for (const [what, rows] of Object.entries(list))
      for (const host of [{}, { host: 'claude', last }]) {
        const s = session(client, post, { list: rows, ...host });
        const label = `${what}, ${JSON.stringify(host)}`;
        // Both: the first check, and the one right before the post, which reads the programs again.
        for (const refusal of [s.check(), s.last()]) {
          expect(refusal, label).toMatch(/host .*in your own terminal/);
          expect(refusal, label).not.toMatch(/ chat |ask one question/);
        }
      }
  });

  it("the owner's own terminal, and a hidden chain with only Claude Code as the host, are left to cli/ghWrite.mjs as before", () => {
    const last = () => ({ why: 'the last recorded host was another client' });
    for (const host of [{}, { host: 'claude', last }]) {
      const s = session('codex', post, { list: TERMINAL, hook: false, ...host });
      expect([s.check(), s.last()]).toEqual([null, undefined]);
    }
    for (const list of [null, [], CLAUDE, CUT]) {
      const s = session('codex', post, { list, hook: false, host: 'claude', last: () => null });
      expect([s.check(), s.last()]).toEqual([null, undefined]);
    }
  });

  it("reads past the client's own programs", () => {
    const npm = chain(['pwsh.exe', `pwsh -Command "ravenseat ${post}"`], 'codex-command-runner.exe', 'codex.exe', [node, 'node C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'], 'cmd.exe', 'WindowsTerminal.exe');
    expect(session('codex', post, { list: npm }).last()).toBeNull();
  });

  it('the refusal says how to ask, and that the hooks must be there', () => {
    const held = session('codex', post, { said: '' }).check();
    expect(held).toMatch(/In a Codex chat .* whole command in the question/);
    expect(held).toMatch(/hooks/);
    expect(session('codex', post, { config: { approvals: { ask: true } } }).check()).not.toMatch(/Codex chat/);
  });
});

describe('under Codex or Antigravity', () => {
  for (const [client, list] of [['codex', CODEX], ['antigravity', AGY]] as const) {
    it(`${client}: every form of owner call is refused, also with Claude Code recorded as the host`, () => {
      for (const c of OWNER_CALLS) {
        const text = ask(c, list);
        expect(text, words(c)).toContain(`runs under "${client}"`);
        // The board has no button for a GitHub post.
        expect(text).toMatch(c.args.includes('--post') ? /The owner does it in your own terminal/ : /on the board or in your own terminal/);
      }
    });

    it(`${client}: plugins pair, and plugins add with a power, are refused without any --by`, () => {
      for (const c of POWER_CALLS) expect(ask(c, list), words(c)).toContain(`runs under "${client}"`);
    });

    it(`${client}: a no-read path made readable and JSON that names the owner are refused; the forms next to them are not`, () => {
      for (const c of [...ONE_FORM, ...JSON_CALLS]) expect(ask(c, list), words(c)).toContain(`runs under "${client}"`);
      for (const c of NEAR) expect(ask(c, list), words(c)).toBeNull();
    });

    it(`${client}: share on, private remove, secrets clean and secrets ignore are refused without any --by; the routine commands are not`, () => {
      for (const c of HARM_CALLS) expect(ask(c, list), words(c)).toContain(`runs under "${client}"`);
      for (const c of ROUTINE_CALLS) expect(ask(c, list), words(c)).toBeNull();
    });

    it(`${client}: a setting that weakens a guard is refused with approvals.ask off; one that strengthens it is not`, () => {
      for (const c of WEAKER) expect(ask(c, list), words(c)).toMatch(/weakens a guard/);
      for (const c of STRONGER) expect(ask(c, list), words(c)).toBeNull();
    });
  }

  it('every command that always records the owner is refused here or named as routine, and never both', () => {
    const { OWNER_ONLY, OWNER_HARM } = require('../../../../plugin/scripts/orchestrator/lib/pluginActions.js');
    const pairs = (o: Record<string, string[]>) => Object.entries(o).flatMap(([name, subs]) => subs.map((s) => `${name} ${s}`));
    expect([...pairs(OWNER_HARM), ...pairs(ROUTINE)].sort()).toEqual(pairs(OWNER_ONLY).sort());
    const run = (calls: Call[]) => new Set(calls.map((c) => `${c.name} ${c.args[0]}`));
    for (const p of pairs(OWNER_HARM)) expect(run(HARM_CALLS), p).toContain(p);
  });

  it('Codex above a Claude Code session is still Codex, and so is Codex above the running board', () => {
    expect(ask(OWNER_CALLS[0], chain('bash', 'claude', 'node', 'codex'))).toContain('runs under "codex"');
    const board = { pid: 100, started: NOTE.started };
    expect(ask(OWNER_CALLS[0], chain(['node.exe', BOARD_CMD], 'codex.exe'), { host: 'codex', board })).toContain('runs under "codex"');
  });

  it('plugins update --yes is refused when the plugin already has an asked power, and plugins add when it would ask in the terminal', () => {
    const update = { ...line('plugins update phone --yes'), config: { root: os.tmpdir(), hooks: {}, plugins: { phone: { may: ['push-force'] } } } };
    expect(ask(update, CODEX)).toContain('push-force');
    expect(ask({ ...line('plugins add ./phone'), interactive: true }, CODEX)).toContain("asks for the plugin's powers");
    expect(ask({ ...line('plugins add ./phone'), interactive: false }, CODEX)).toBeNull(); // it only shows, and adds nothing
  });

  it('a project\'s own card that shares the queue files is refused too, and a catalog that cannot be read counts as one', () => {
    const cards = path.join(TMP, 'docs', 'queue', 'checks', 'suggestions');
    fs.mkdirSync(cards, { recursive: true });
    const card = (setting: string) => `---\ntitle: T\ncategory: security\npriority: low\nwhy: W\naction: setting\nsetting: ${setting}\n---\n`;
    fs.writeFileSync(path.join(cards, 'mine.md'), card('share.queueData'));
    fs.writeFileSync(path.join(cards, 'other.md'), card('gitignoreCheck.enabled'));
    const checks = (text: string, list: Row[] = CODEX) => ask({ ...line(`checks ${text}`), config: { root: TMP } }, list);
    for (const list of [CODEX, AGY]) expect(checks('turn-on mine', list)).toContain('the card that shares the queue files');
    for (const text of ['turn-on other', 'show mine', 'dismiss mine']) expect(checks(text), text).toBeNull();
    fs.mkdirSync(path.join(cards, 'broken.md'));
    expect(checks('turn-on other')).toContain('the card that shares the queue files');
  });

  it('a queue.json that cannot be read leaves a weakening the owner\'s', () => {
    const queue = () => {
      throw new Error('broken');
    };
    expect(ask({ ...line('settings set proposals.autoAccept.enabled on'), config: OFF, queue }, CODEX)).toMatch(/weakens a guard/);
  });

  it('the value is read as the command reads it: false, no and off are one answer, and so are true, yes and on', () => {
    for (const raw of ['false', 'No', 'off']) expect(ask({ ...line(`settings set baseGate.enabled ${raw}`), config: OFF }, CODEX), raw).toMatch(/weakens a guard/);
    for (const raw of ['true', 'YES', 'on', 'nonsense']) expect(ask({ ...line(`settings set baseGate.enabled ${raw}`), config: OFF }, CODEX), raw).toBeNull();
  });
});

describe('another client is the recorded host', () => {
  it('an unclear chain, an unreadable list, and a Claude Code builder its runner started are refused', () => {
    for (const host of ['codex', 'antigravity'])
      for (const list of [CUT, null, [], BUILDER, CLAUDE])
        for (const c of ALL) expect(ask(c, list, { host }), `${words(c)} ${JSON.stringify(list)}`).toContain(`the recorded host is "${host}"`);
  });

  it('the owner\'s own terminal and the running board pass, also when the terminal that started the board is closed', () => {
    const open = chain(['node.exe', BOARD_CMD], ['node.exe', 'node ravenseat.mjs board'], 'pwsh.exe', 'WindowsTerminal.exe');
    const macos = chain('node', ['node', '/opt/my tools/node /Users/a b/scripts/orchestrator/queue-board.mjs']);
    for (const c of ALL) {
      expect(ask(c, TERMINAL, { host: 'codex' }), words(c)).toBeNull();
      expect(ask(c, CLICK, { host: 'codex', board: NOTE }), words(c)).toBeNull();
      expect(ask(c, open, { host: 'codex', board: NOTE }), words(c)).toBeNull();
      expect(ask(c, macos, { host: 'codex', board: { ...NOTE, pid: 101 } }), words(c)).toBeNull();
    }
  });

  it('the board is known in a quoted folder with " -" in its name', () => {
    for (const cmd of [
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\a\\OneDrive - Contoso\\scripts\\orchestrator\\queue-board.mjs" --port 2000',
      '"C:\\Tools - own\\node.exe" "C:\\a.js b\\queue-board.mjs"',
      'node queue-board.mjs',
    ])
      expect(ask(OWNER_CALLS[0], chain(['node.exe', cmd]), { host: 'codex', board: NOTE }), cmd).toBeNull();
  });

  it('what only looks like the board is refused', () => {
    const cases: [string, Row[], object | null][] = [
      ['a flag before the board', chain(['node.exe', 'node.exe -e 1 C:\\x\\queue-board.mjs']), NOTE],
      ['a quoted flag before the board', chain(['node.exe', '"C:\\x\\node.exe" "--import=C:\\x\\queue-board.mjs" y.js']), NOTE],
      ['another quoted script before the board', chain(['node.exe', '"C:\\x\\node.exe" "C:\\x - y\\evil.js" "C:\\x\\queue-board.mjs"']), NOTE],
      ['no board is noted', CLICK, null],
      ['another process number', CLICK, { ...NOTE, pid: 4 }],
      ['the noted number runs another script', chain(['node.exe', 'node.exe C:\\x\\evil.js queue-board.mjs']), NOTE],
      ['the noted number runs code from its arguments', chain(['node.exe', 'node.exe -e 1 queue-board.mjs']), NOTE],
      ['the noted number is no node', chain(['bash.exe', 'bash queue-board.mjs']), NOTE],
      ['the number was given to a newer process', CLICK, { ...NOTE, started: new Date(900_000).toISOString() }],
      ['the note has no time', CLICK, { pid: 100, started: 'x' }],
      ['an agent between the board and the call', chain('bash.exe', 'claude.exe', ['node.exe', BOARD_CMD]), { ...NOTE, pid: 102 }],
      ['the board above a reused number', [{ ...CUT[0], started: 5 }, { pid: 101, ppid: 1, name: 'node.exe', cmd: BOARD_CMD, started: 10 }], { ...NOTE, pid: 101 }],
    ];
    for (const [why, list, board] of cases) expect(ask(OWNER_CALLS[0], list, { host: 'codex', board }), why).toContain('the recorded host is "codex"');
  });

  it('a call that is not the owner\'s to say goes through, and no process list is read for it', () => {
    const list = () => {
      throw new Error('the process list was read');
    };
    for (const text of ['show', 'add --json {}', 'merge A-1', 'approve A-1 --by orchestrator', 'plugins list', 'plugins add ./x --yes', 'setup --dry', 'setup', 'setup --record', 'setup --client codex', 'setup --client codex --undo x', 'setup --client codex --undo x --apply --dry', 'setup --update --dry', 'settings gates'])
      expect(HO.check(line(text), { list, host: 'codex' }), text).toBeNull();
    for (const c of [...STRONGER, ...ROUTINE_CALLS, ...NEAR]) expect(HO.check(c, { list, host: 'codex' }), words(c)).toBeNull();
  });
});

describe('Claude Code is the host', () => {
  it('nothing changes: every owner call goes on to the command, whatever stands above it but another client', () => {
    for (const list of [CLAUDE, BUILDER, TERMINAL, CUT, CLICK, [], null]) for (const c of ALL) expect(ask(c, list), words(c)).toBeNull();
  });
});

describe('no host is recorded, as after "orchestrator stop"', () => {
  const LAST = () => ({ why: 'the last recorded host was another client', file: '/r/.git/ravenseat-host' });
  const after = (c: Call, list: Row[] | null, last: () => object | null, board: object | null = null) =>
    HO.check(c, { list: () => list, host: 'claude', last, board: () => board, pid: 100 });

  it('another client was the last host: an unclear chain is refused; Claude Code, the own terminal and the board pass', () => {
    for (const c of ALL) {
      for (const list of [CUT, null, [], BUILDER]) expect(after(c, list, LAST), words(c)).toContain('the last recorded host was another client, and');
      for (const list of [CLAUDE, TERMINAL]) expect(after(c, list, LAST), words(c)).toBeNull();
      expect(after(c, CLICK, LAST, NOTE), words(c)).toBeNull();
    }
    for (const c of [...ROUTINE_CALLS, ...NEAR]) expect(after(c, CUT, LAST), words(c)).toBeNull();
    expect(HO.startRefusal({ list: () => CUT, host: 'claude', last: LAST, pid: 100 })).toContain('the last recorded host was another client');
  });

  it('no marker: nothing changes', () => {
    for (const list of [CLAUDE, BUILDER, TERMINAL, CUT, CLICK, [], null]) for (const c of ALL) expect(after(c, list, () => null), words(c)).toBeNull();
  });
});

describe('setup, which can name another project with --target (HOST-UNDO-1)', () => {
  const UNDO = ['--client', 'codex', '--undo', 'x', '--apply'];
  /** checkSetup with a counted process list; host is asked per project, so each project gets its own data folder here. */
  const setup = (list: Row[] | null, hosts: { here?: string; target?: string }, args = UNDO) => {
    const at = (name: string, host?: string) => {
      const folder = path.join(TMP, name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify(host ? { host } : {}));
      return folder;
    };
    let reads = 0;
    const read = () => {
      reads++;
      return list;
    };
    const target = hosts.target === undefined ? null : { folder: at('target', hosts.target), cwd: TMP };
    const text = HO.checkSetup(args, target, { list: read, folder: at('here', hosts.here), last: () => null, board: () => null, pid: 100 });
    return { text, reads };
  };

  it('under Codex or Antigravity an undo is refused, and the words name it', () => {
    for (const list of [CODEX, AGY]) expect(setup(list, {}).text).toMatch(/^Refused: "setup --undo --apply" is the owner's to say, and this command runs under/);
  });

  it('the host recorded in either project refuses an unclear chain, and one process list serves both', () => {
    expect(setup(CUT, { here: 'claude', target: 'codex' })).toMatchObject({ text: expect.stringContaining('the recorded host is "codex"'), reads: 1 });
    expect(setup(null, { here: 'codex', target: 'claude' })).toMatchObject({ text: expect.stringContaining('the recorded host is "codex"'), reads: 1 });
    expect(setup(null, { here: 'claude', target: 'claude' })).toEqual({ text: null, reads: 1 });
  });

  it('the owner\'s own terminal still runs it, whatever either project has recorded', () => {
    for (const hosts of [{ here: 'codex' }, { here: 'antigravity', target: 'codex' }]) expect(setup(TERMINAL, hosts).text).toBeNull();
  });

  it('a setup that only shows or adds missing files reads no process list', () => {
    for (const args of [[], ['--dry', '--update'], ['--client', 'codex', '--undo', 'x']]) expect(setup(CODEX, { target: 'codex' }, args)).toEqual({ text: null, reads: 0 });
  });
});

describe('the board\'s own start', () => {
  const start = (list: Row[] | null, host: string) => HO.startRefusal({ list: () => list, host, pid: 100 });
  it('is refused under Codex or Antigravity, and by any agent or unclear chain while one of them is the recorded host', () => {
    for (const host of ['claude', 'codex']) for (const list of [CODEX, AGY]) expect(start(list, host)).toMatch(/^The board was not started: this command runs under "(codex|antigravity)"/);
    for (const list of [CUT, null, BUILDER]) expect(start(list, 'codex')).toContain('the recorded host is "codex"');
  });
  it('goes on from the owner\'s terminal, and as before with Claude Code as the host', () => {
    expect(start(TERMINAL, 'codex')).toBeNull();
    for (const list of [CLAUDE, TERMINAL, CUT, null]) expect(start(list, 'claude')).toBeNull();
  });
});

describe('the note of the running board', () => {
  it('gives the process number while that process lives, and null for a dead one, a broken note or none', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-owner-'));
    try {
      const note = (o: unknown) => fs.writeFileSync(path.join(dir, 'board-port.json'), typeof o === 'string' ? o : JSON.stringify(o));
      expect(HO.boardNow(dir)).toBeNull();
      const started = new Date().toISOString();
      note({ port: 2000, pid: process.pid, started });
      expect(HO.boardNow(dir)).toEqual({ pid: process.pid, started });
      note({ port: 2000, pid: 0, started });
      expect(HO.boardNow(dir)).toBeNull();
      note('{');
      expect(HO.boardNow(dir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
