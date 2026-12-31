// =============================================================
// boardBackup.test.ts: the backup on the board.
//   - the server: what GET /api/state says of it and the start of a due backup (queue-board/data/backup.mjs), and the
//     actions (api/actions.mjs), which run the terminal's own command
//   - the page: the section Backup in Settings (board/backup.js), drawn on a small stand-in page (class El)
// The command itself and a backup that reaches a repo are in __tests__/backupFlow.test.ts. No test here starts a process:
// the start of a backup, git and the command are passed in.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes, inTurn } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { writeTools } from '../../../../plugin/scripts/orchestrator/queue-board/api/writeTools.mjs';
// @ts-expect-error: a plain .mjs module without types
import { backupReader, startDueBackup, teamAnswer, teamIsOn } from '../../../../plugin/scripts/orchestrator/queue-board/data/backup.mjs';
// @ts-expect-error: a plain .mjs module without types
import { openFolders } from '../../../../plugin/docs/queue/hooks-examples/team/folders.mjs';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const B = require('../../../../plugin/scripts/orchestrator/lib/backup.js') as any;
const DEMO = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;
const PA = require('../../../../plugin/scripts/orchestrator/lib/pluginActions.js') as any;
const HO = require('../../../../plugin/scripts/orchestrator/lib/approval/hostOwner.js') as any;

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-27T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A main tree with a data folder; `choice` and `state` are backup.json and backup-state.json (a string goes in as it is). */
function place({ choice = null as object | string | null, state = null as object | string | null, host = null as string | null } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'board-bk-')));
  made.push(root);
  const folder = path.join(root, 'scripts', '.queue');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  const put = (name: string, x: object | string) => fs.writeFileSync(path.join(folder, name), typeof x === 'string' ? x : JSON.stringify(x));
  put('queue.json', '{"tasks":[]}');
  if (choice) put(B.CHOICE_FILE, choice);
  if (state) put(B.STATE_FILE, state);
  if (host) put('orchestrator.json', { host });
  return { root, folder, put };
}
const ON = { on: true, remote: 'https://github.com/acme/queue-backup.git', everyHours: 6, project: 'p', machine: 'm', confirmedHost: null };
const SAVED = { result: 'saved', lastTry: iso(T0), lastSuccess: iso(T0), failure: null, failures: 0, leftOut: [], masked: [{ file: 'a.md', count: 2 }], files: 12, sizeBytes: 3 * 2 ** 20 };
const FAILED = { ...SAVED, result: 'failed', lastTry: iso(T0 + 7 * HOUR), failure: { kind: 'network', text: 'the host did not answer' }, failures: 2 };
const read = (o: Parameters<typeof place>[0] = {}, more: object = {}) => backupReader({ hasGh: () => false, hooks: () => ({}) })({ folder: place(o).folder, demo: false, ...more });

/** What `ravenseat team folders --json` prints, from the plugin's own status() on what it remembers here. */
function teamJson(remembered: object = {}) {
  process.env.RAVENSEAT_CLI ??= path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue.mjs');
  const side = { read: () => ({ format: 1, ...remembered }) };
  return JSON.stringify({ me: 'ola', ...openFolders({ share: { root: '' }, side, folder: '' }).status() });
}
const NOT_JOINED = 'team: you have not joined a team in this project. Start with: ravenseat team join <repo url> --name <your name>';
const TEAM_ENTRY = { cmd: ['node', '.ravenseat/hooks/team/index.mjs'], plugin: 'team' };
const TEAM_ON = { 'task.status-changed': [TEAM_ENTRY] };

describe('the server: the state of the backup', () => {
  it('says on or off, where to, how often, the last result and the size in words', () => {
    expect(read()).toMatchObject({ on: false, remote: null, error: null, problem: null });
    expect(read({ choice: ON, state: SAVED })).toMatchObject({ on: true, remote: ON.remote, everyHours: 6, result: 'saved', lastSuccess: iso(T0), files: 12, size: '3.0 MB', error: null });
  });

  it('failure path: a state that cannot be read is an error with the reason, with the choice still shown; nothing is thrown', () => {
    expect(read({ choice: ON, state: '{ half' })).toMatchObject({ on: true, remote: ON.remote, error: expect.stringContaining(B.STATE_FILE) });
    expect(read({ choice: '{ half' })).toMatchObject({ on: false, problem: expect.stringMatching(/damaged/) });
    const broken = backupReader({ hasGh: () => false, status: () => { throw new Error('EIO: disk'); } });
    expect(broken({ folder: place().folder, demo: false })).toMatchObject({ on: false, leftOut: [], error: 'EIO: disk' });
  });

  it('gh is looked for once in a while, not on every poll, and demo mode reads nothing of this project', () => {
    let looks = 0;
    const now = backupReader({ hasGh: () => (looks += 1) > 0 });
    const { folder } = place({ choice: ON });
    for (const at of [T0, T0 + 15_000, T0 + 30_000]) expect(now({ folder, demo: false, now: at }).gh).toBe(true);
    expect(looks).toBe(1);
    expect(now({ folder, demo: true, now: T0 + HOUR })).toMatchObject({ on: false, remote: null, gh: false });
    expect(looks).toBe(1);
  });

  it('a joined team is asked for in the background and seldom, and never without the plugin or in demo mode', async () => {
    let [asked, hooks, answer] = [0, {} as object, { ok: true, text: teamJson() }];
    const now = backupReader({ hasGh: () => false, hooks: () => hooks, ask: async () => ((asked += 1), answer) });
    const { folder } = place();
    const team = async (at: number, demo = false) => {
      now({ folder, demo, now: at });
      await new Promise((r) => setTimeout(r, 0));
      return now({ folder, demo, now: at }).team;
    };
    expect([await team(T0), asked]).toEqual([false, 0]);
    hooks = TEAM_ON;
    expect([await team(T0, true), asked]).toEqual([false, 0]);
    expect([await team(T0), await team(T0 + 15_000), asked]).toEqual([true, true, 1]);
    answer = { ok: false, text: NOT_JOINED };
    expect([await team(T0 + HOUR), asked]).toEqual([false, 2]);
  });

  it('failure path: an answer that says nothing of a team keeps what was known, and is never a team by itself', async () => {
    let answer = { ok: false, text: 'Command failed: node queue.mjs team folders --json' };
    const now = backupReader({ hasGh: () => false, hooks: () => TEAM_ON, ask: async () => answer });
    const { folder } = place();
    const seen: boolean[] = [];
    const unknown = answer;
    for (const [i, a] of [unknown, { ok: true, text: teamJson() }, unknown, { ok: true, text: 'no JSON' }, { ok: false, text: NOT_JOINED }, unknown].entries()) {
      answer = a;
      now({ folder, demo: false, now: T0 + i * HOUR });
      await new Promise((r) => setTimeout(r, 0));
      seen.push(now({ folder, demo: false, now: T0 + i * HOUR }).team);
    }
    expect(seen).toEqual([false, true, true, true, false, false]);
  });
});

describe('the server: what the team shares, from the answer of the command', () => {
  it('no team is null, a fault is a problem and never reads as no team, and names from colleagues are cleaned', () => {
    for (const text of [NOT_JOINED, 'team is a plugin that is off, so it has no commands. Turn it on: ravenseat plugins enable team']) expect(teamAnswer({ ok: false, text })).toBeNull();
    expect(teamAnswer({ ok: false, text: 'team: joined.json is damaged.\nmore' })).toEqual({ problem: 'team: joined.json is damaged.' });
    for (const text of ['', 'no JSON', '{"format":1}', '{"format":2}']) expect(teamAnswer({ ok: true, text }), text).toEqual({ problem: expect.any(String) });
    // Built here, so no hidden character stands in this file: one that turns the text around.
    const turned = `plans${String.fromCodePoint(0x202e)}dm`;
    const s = teamAnswer({ ok: true, text: teamJson({ offers: [{ name: 'kari', computer: 'c', path: turned, dir: true, files: 2, bytes: 2048 }], leftOut: [{ path: 'notes/a', why: 'over\n1 MB' }] }) });
    expect(s.offered).toEqual([{ path: turned, name: 'plans dm', dir: true, files: 2, size: B.sizeText(2048), by: ['kari'] }]);
    expect(s.leftOut).toEqual([{ path: 'notes/a', why: 'over 1 MB' }]);
  });

  it('the plugin is seen on an event and on a watched one', () => {
    expect([teamIsOn(undefined), teamIsOn({}), teamIsOn(TEAM_ON), teamIsOn({ 'before.merge': [TEAM_ENTRY] })]).toEqual([false, false, true, true]);
  });
});

describe('the server: the board starts a due backup', () => {
  /** The board's look, with the starts counted and none of this test run's own environment. */
  function look(p: ReturnType<typeof place>, o: object = {}) {
    const calls: any[] = [];
    const spawn = (exe: string, args: string[], opts: any) => (calls.push({ args, opts }), { on() {}, unref() {} });
    const r = startDueBackup({ demoOn: false, root: p.root, folder: p.folder, configFile: null, cwd: p.root, env: {}, now: T0, again: true, spawn, ...o });
    return { r, calls };
  }

  it.each(['claude', 'codex', 'antigravity'])('acceptance 4: with only the board open a due backup starts with %s as the recorded leader', (host) => {
    const { r, calls } = look(place({ choice: ON, host }));
    expect(r).toEqual({ started: true });
    expect(calls).toHaveLength(1);
    // A host that ends all a command started would end a detached one as well, so there the board holds it as its child.
    expect(calls[0].opts.detached).toBe(host !== 'antigravity');
  });

  it('acceptance 5: the board and a leading session at the same time give one backup', async () => {
    const p = place({ choice: ON });
    let pushes = 0;
    const git = async (args: string[]) => {
      if (args.includes('push')) pushes += 1;
      if (args.includes('count-objects')) return { code: 0, stdout: 'size: 1\nsize-pack: 1\n', stderr: '' };
      return { code: 0, stdout: args.includes('write-tree') || args.includes('commit-tree') ? 'a'.repeat(40) : '', stderr: '' };
    };
    // What each start runs (lib/backup.js run), here in this process.
    const running: Promise<any>[] = [];
    const spawn = () => {
      running.push(B.runBackup({ folder: p.folder, root: p.root, cfg: {}, now: () => T0, git, host: { gh: () => { throw new Error('no gh'); }, fetchJson: async () => ({ status: 404, body: {} }) } }));
      return { on() {}, unref() {} };
    };
    look(p, { spawn });
    B.startDue({ root: p.root, folder: p.folder, cwd: p.root, env: {}, now: T0, again: true, spawn });
    const results = (await Promise.all(running)).map((r) => r.result);
    expect(results.filter((r) => r === 'saved')).toHaveLength(1);
    expect(results.every((r) => r === 'saved' || r === 'running')).toBe(true);
    expect(pushes).toBe(1);
    expect(look(p).r).toEqual({ started: false, reason: 'not-due' });
  });

  it('acceptance 6: demo mode starts no backup', () => {
    expect(look(place({ choice: ON }), { demoOn: true })).toEqual({ r: { started: false, reason: 'demo' }, calls: [] });
  });
});

describe('the server: the actions run the terminal\'s own command', () => {
  /** POST /api/action with what was run; `fails`: what the command prints when it ends with an error. */
  async function post(body: object, { out = '', fails = null as string | null, team = null as string | null } = {}) {
    const ran: string[][] = [];
    const run = async (args: string[]) => {
      ran.push(args);
      if (args.join(' ') === 'team folders --json') return team?.startsWith('{') ? { status: 200, answer: { ok: true, message: team } } : { status: 409, answer: { ok: false, message: team } };
      return fails == null ? { status: 200, answer: { ok: true, message: out, info: [] } } : { status: 409, answer: { ok: false, message: fails } };
    };
    const no = (message: string) => ({ status: 400, answer: { ok: false, message } });
    return { ...(await actionRoutes({ teamOn: () => team !== null }).action(body, { no, queueNow: () => ({ tasks: [] }), run })), ran };
  }
  const TAIL = 'Nothing was changed. To turn it on: ravenseat backup on D:/copy --every 6 --yes';

  it('acceptance 2: Turn on without a yes gives the explanation of the command; with it the command gets --yes', async () => {
    const ask = await post({ type: 'backup-on', address: ' D:/my copy ' }, { fails: `backup on copies it.\nWhat goes in: the queue.\n\n${TAIL}` });
    expect(ask).toMatchObject({ status: 200, ran: [['backup', 'on', 'D:/my copy']], answer: { ok: true, explain: 'This copies it.\nWhat goes in: the queue.' } });
    expect((await post({ type: 'backup-on', address: 'D:/copy', yes: true })).ran).toEqual([['backup', 'on', 'D:/copy', '--yes']]);
    // Only a real true is a yes.
    expect((await post({ type: 'backup-on', address: 'D:/copy', yes: 'true' }, { fails: TAIL })).ran[0]).not.toContain('--yes');
    expect((await post({ type: 'backup-on', address: 'acme/q', create: true }, { fails: 'x\n\nNothing was changed. To make the private repo and turn it on: ravenseat backup on acme/q --every 6 --create-private --yes' })).ran).toEqual([['backup', 'on', 'acme/q', '--create-private']]);
  });

  it('a host that cannot be asked: the explanation says that this yes also confirms the repo is private', async () => {
    const r = await post({ type: 'backup-on', address: 'git@git.example.org:a/b.git' }, { fails: `Copies.\ngit.example.org cannot be asked whether it is private, so --yes also confirms that it is.\n\n${TAIL}` });
    expect(r.answer.explain).toContain('so your yes also confirms that it is.');
    expect(r.answer.explain).not.toContain('--yes');
  });

  it('failure path: a refused repo is an error with the reason, never an explanation to say yes to', async () => {
    const refused = 'backup on: it is one of this project\'s own remotes, where everyone with access to the project reads it. Nothing was changed.';
    expect(await post({ type: 'backup-on', address: 'https://github.com/a/b.git' }, { fails: refused })).toMatchObject({ status: 409, answer: { ok: false, message: refused } });
  });

  it('acceptance 3: Back up now, the hours and Turn off each run one command, and its error comes back as it is', async () => {
    expect((await post({ type: 'backup-now' })).ran).toEqual([['backup', 'now']]);
    expect((await post({ type: 'backup-off' })).ran).toEqual([['backup', 'off']]);
    expect((await post({ type: 'backup-hours', hours: '12' })).ran).toEqual([['backup', 'on', '--every', '12', '--yes']]);
    expect(await post({ type: 'backup-now' }, { fails: 'The backup failed: no network.' })).toMatchObject({ status: 409, answer: { message: 'The backup failed: no network.' } });
  });

  it('failure path: Back up now while one runs says so, as the command does', async () => {
    expect((await post({ type: 'backup-now' }, { out: 'A backup runs already.' })).answer.message).toBe('A backup runs already.');
  });

  it('no address, a flag as the address and flags as the hours never reach the command', async () => {
    for (const body of [{ type: 'backup-on' }, { type: 'backup-on', address: '  ' }, { type: 'backup-on', address: '--yes' }, { type: 'backup-on', address: 7 }, { type: 'backup-on', address: 'x'.repeat(2001) },
      { type: 'backup-hours' }, { type: 'backup-hours', hours: '--yes' }, { type: 'backup-hours', hours: {} }])
      expect(await post(body), JSON.stringify(body)).toMatchObject({ status: 400, ran: [] });
  });

  it('a backup the board stopped waiting for says what happens next', async () => {
    const r = await post({ type: 'backup-now' }, { fails: 'The board stopped waiting after 200 seconds. The change may or may not be saved: look at the task before you try again.' });
    expect(r.answer.message).toMatch(/^The backup took longer than the board waits/);
    expect(r.answer.message).not.toMatch(/task/);
  });

  it('the folders: the list comes back as rows, a tick runs add or remove, and no flag gets through as a path', async () => {
    const rows = [{ path: 'notes', chosen: false }];
    expect(await post({ type: 'backup-folders', do: 'list' }, { out: JSON.stringify({ problem: null, folders: rows }) })).toMatchObject({ status: 200, ran: [['backup', 'folders', '--json']], answer: { ok: true, folders: rows } });
    expect(await post({ type: 'backup-folders', do: 'list' }, { out: 'no JSON' })).toMatchObject({ status: 400, answer: { ok: false } });
    expect((await post({ type: 'backup-folders', do: 'add', path: 'my notes', all: false })).ran).toEqual([['backup', 'folders', 'add', 'my notes']]);
    expect((await post({ type: 'backup-folders', do: 'add', path: 'notes', all: true })).ran).toEqual([['backup', 'folders', 'add', 'notes', '--all']]);
    expect((await post({ type: 'backup-folders', do: 'remove', path: 'notes', all: true })).ran).toEqual([['backup', 'folders', 'remove', 'notes']]);
    for (const more of [{}, { do: 'on', path: 'x' }, { do: 'add' }, { do: 'add', path: '--all' }, { do: 'remove', path: ' ' }, { do: 'add', path: 7 }]) expect(await post({ type: 'backup-folders', ...more }), JSON.stringify(more)).toMatchObject({ status: 400, ran: [] });
    const slow = await post({ type: 'backup-folders', do: 'list' }, { fails: 'The board stopped waiting after 200 seconds. The change may or may not be saved: look at the task before you try again.' });
    expect(slow.answer.message).toMatch(/^Reading the folders took longer/);
  });

  it('the list has what the team shares, and asks for it only while the plugin team is on', async () => {
    const list = { type: 'backup-folders', do: 'list' };
    const out = JSON.stringify({ problem: null, folders: [] });
    expect(await post(list, { out })).toMatchObject({ ran: [['backup', 'folders', '--json']], answer: { team: null } });
    expect(await post(list, { out, team: NOT_JOINED })).toMatchObject({ status: 200, answer: { ok: true, team: null } });
    const joined = await post(list, { out, team: teamJson({ folders: [{ path: 'notes', dir: true, from: 'mine' }] }) });
    expect(joined).toMatchObject({ ran: [['backup', 'folders', '--json'], ['team', 'folders', '--json']], answer: { team: { problem: null, folders: [{ path: 'notes', files: 0 }] } } });
    expect((await post(list, { out, team: 'team: it is damaged' })).answer).toMatchObject({ ok: true, folders: [], team: { problem: 'team: it is damaged' } });
  });

  it('acceptance 2: a tick for the team runs the command of the terminal, and its refusal comes back as it is', async () => {
    const tick = { type: 'team-folders', do: 'add', path: 'my notes' };
    const added = await post(tick, { out: 'my notes is shared with the team: 1 text file.', team: teamJson({ folders: [{ path: 'my notes', dir: true, from: 'mine' }], lastFault: 'no contact with the team' }) });
    expect(added).toMatchObject({ status: 200, ran: [['team', 'folders', 'add', 'my notes'], ['team', 'folders', '--json']], answer: { ok: true, team: { lastFault: 'no contact with the team', folders: [{ path: 'my notes' }] } } });
    expect((await post({ ...tick, do: 'remove' }, { team: teamJson() })).ran[0]).toEqual(['team', 'folders', 'remove', 'my notes']);
    const refused = 'team: my notes cannot be shared: a private path';
    expect(await post(tick, { fails: refused, team: teamJson() })).toMatchObject({ status: 409, ran: [['team', 'folders', 'add', 'my notes']], answer: { ok: false, message: refused } });
    for (const more of [{ do: 'list' }, { do: 'add', path: '--json' }, { do: 'add', path: ' ' }, { do: 'add', path: 7 }, { do: 'add', path: 'x'.repeat(1001) }]) expect(await post({ type: 'team-folders', path: undefined, ...more }), JSON.stringify(more)).toMatchObject({ status: 400, ran: [] });
    const slow = await post(tick, { fails: 'The board stopped waiting after 200 seconds. The change may or may not be saved: look at the task before you try again.' });
    expect(slow.answer.message).toMatch(/^The exchange with the team took longer .*press Look again/);
  });

  it.each([['team-folders', ['approve']], ['backup-now', ['approve']], ['issues-fetch', ['approve']], ['pause', []]])('while %s runs, the other writes that get through are %j', async (type, through) => {
    const { oneAtATime } = writeTools({});
    const saved: string[] = [];
    let end = () => {};
    const write = async (_: string, b: { type: string }) => {
      if (b.type === type) await new Promise<void>((r) => (end = r));
      saved.push(b.type);
    };
    const both = [type, 'approve'].map((t) => inTurn('/api/action', { type: t }, { oneAtATime, write }));
    await new Promise((r) => setTimeout(r, 0));
    const meanwhile = [...saved];
    end();
    await Promise.all(both);
    expect(meanwhile).toEqual(through);
    expect(saved).toHaveLength(2);
  });

  it.each(['add', 'remove'])('only the owner: what the tick runs for %s is refused for a plugin, a track, a helper and an agent under another client', async (sub) => {
    const [args] = (await post({ type: 'team-folders', do: sub, path: 'notes' }, { team: teamJson() })).ran;
    const { root, folder } = place();
    const hooks = { 'after.merge': [{ cmd: ['node', 'x.mjs'], plugin: 'bot', may: ['all'] }] };
    expect(PA.admit({ args, name: 'bot', cwd: root, root, main: root, folder, hooks, counted: true }).refuse).toMatch(/always recorded as you/);
    expect(HO.ownerCallOf({ name: args[0], args: args.slice(1) })).toBe('team folders');
    // The command asks this before it changes anything (the plugin's blocked).
    for (const [env, who] of [[{ RAVENSEAT_TASK_ID: 'A-1' }, 'task'], [{ QUEUE_HOOK: '1' }, 'hook']] as const) expect(B.blockedHere({ env, cwd: root })).toBe(who);
  });

  it('acceptance 6: demo mode refuses every one of them as a setting', () => {
    for (const type of ['backup-on', 'backup-hours', 'backup-now', 'backup-off', 'backup-folders', 'team-folders'])
      expect(DEMO.refusal('POST', '/api/action', { type }), type).toMatchObject({ status: 409, answer: { refused: 'settings' } });
  });
});

// ---- The page ----
type Listener = (e: any) => unknown;
/** One element of the stand-in page: what the client code and these tests use of a real one, no more. */
class El {
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  value = '';
  checked = false;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  constructor(public tag: string) {}
  get id() {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  get lastElementChild() {
    return this.childNodes.filter((c): c is El => c instanceof El).at(-1) ?? null;
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
    if (k === 'value') this.value = String(v);
    if (k === 'checked') this.checked = true;
  }
  setSelectionRange(a: number, b: number) {
    [this.selectionStart, this.selectionEnd] = [a, b];
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(' ');
  }
  set textContent(v: string) {
    this.childNodes = [String(v)];
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parentElement && this.contains(other.parentElement));
  }
  append(...nodes: (El | string)[]) {
    for (const n of nodes) {
      if (n instanceof El) n.parentElement = this;
      this.childNodes.push(n);
    }
  }
  replaceWith(node: El) {
    const up = this.parentElement!;
    node.parentElement = up;
    up.childNodes.splice(up.childNodes.indexOf(this), 1, node);
    if (this.contains(page.activeElement)) page.activeElement = body; // as a browser does
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  fire(type: string, more: object = {}) {
    for (const [on, fn] of this.listeners) if (on === type) fn({ type, target: this, preventDefault: () => undefined, ...more });
  }
  /** A press: nothing on a disabled one, as in a browser. */
  click() {
    if (this.attrs.has('disabled')) return;
    this.focus();
    this.fire('click');
  }
  type(text: string) {
    this.focus();
    this.value = text;
    this.setSelectionRange(text.length, text.length);
    this.fire('input');
  }
  focus() {
    page.activeElement = this;
  }
  all(): El[] {
    return this.childNodes.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
  }
}
const body = new El('body');
const page = { activeElement: body as El, createElement: (tag: string) => new El(tag) };
const source = (f: string) => fs.readFileSync(path.join(CLIENT, 'board', f), 'utf8');
const fn = (file: string, name: string) => new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(source(file))![0];
const CODE = [fn('core.js', 'el'), fn('core.js', 'cliChip'), fn('settings.js', 'localTime'), source('backup.js'), 'return { backupSection, drawBackup };'].join('\n');

const byId = (id: string) => body.all().find((n) => n.id === id) as El;
const flush = () => new Promise((r) => setTimeout(r, 0));
const alerts = () => body.all().filter((n) => n.attrs.get('role') === 'alert').map((n) => n.textContent);
let t: any;
let demo: boolean;
let posts: any[];
let copied: string[];
let answers: (() => any)[]; // what each write gives, in order; a throw is a refusal
let after: object | null; // the state the server has once something was written
let code: any;

/** Settings open at the section, with this state. */
function open(o: Parameters<typeof place>[0] = {}, more: object = {}) {
  t.data = { backup: { ...read(o), ...more } };
  body.childNodes = [];
  body.append(code.backupSection());
}
beforeEach(() => {
  [t, demo, posts, copied, answers, after, page.activeElement] = [{ data: {} }, false, [], [], [], null, body];
  const writeWithGuard = async (where: string, b: object) => {
    posts.push([where, b]);
    return (answers.shift() ?? (() => ({ ok: true, message: '' })))();
  };
  const update = async () => {
    if (after) t.data.backup = after;
    code.drawBackup();
  };
  const sectionHelp = (_id: string, titleId: string, title: string, text: string) => {
    const h = new El('h3');
    h.setAttribute('id', titleId);
    h.textContent = title;
    const p = new El('p');
    p.textContent = text;
    return { head: h, short: p, region: null };
  };
  code = new Function('document', '$', 't', 'demoOn', 'CLIENT_DEMO_TEXT', 'writeWithGuard', 'update', 'sectionHelp', 'copyText', CODE)(
    page, (id: string) => byId(id) ?? null, t, () => demo, 'Off in demo mode.', writeWithGuard, update, sectionHelp, (x: string) => copied.push(x),
  );
});

describe('the page: the section Backup', () => {
  it('acceptance 1: shows on, where to, how often, the last result, the size and how to restore, with a copy button', () => {
    open({ choice: ON, state: SAVED });
    const text = body.textContent;
    for (const x of ['On', ON.remote, 'Every 6 hours', 'Went well: 12 files', '3.0 MB', 'masked in 1 file', `ravenseat backup restore ${ON.remote}`]) expect(text, x).toContain(x);
    body.all().find((n) => n.attrs.get('aria-label')?.startsWith('Copy '))!.click();
    expect(copied).toEqual([`ravenseat backup restore ${ON.remote}`]);
  });

  it('acceptance 1: off, it says so with what goes in, and still how to restore', () => {
    open();
    expect(body.textContent).toMatch(/Off/);
    expect(body.textContent).toMatch(/What goes in/);
    expect(body.textContent).toContain('ravenseat backup restore <repo or folder>');
    expect(byId('backup-now')).toBeUndefined();
    expect(byId('backup-create')).toBeUndefined();
    open({}, { gh: true });
    expect(byId('backup-create')).toBeDefined();
  });

  it('acceptance 2: Turn on shows the explanation first, and only the yes there turns it on', async () => {
    open();
    byId('backup-address').type('D:/copy');
    answers = [() => ({ ok: true, explain: 'Copies the queue to D:/copy.\nWho can read it.' })];
    byId('backup-ask').click();
    await flush();
    expect(posts).toEqual([['/api/action', { type: 'backup-on', address: 'D:/copy', create: false }]]);
    expect(byId('backup-explain').textContent).toContain('Copies the queue to D:/copy.');
    expect(page.activeElement.id).toBe('backup-explain');
    after = read({ choice: { ...ON, remote: 'D:/copy' }, state: SAVED });
    byId('backup-yes').click();
    await flush();
    expect(posts[1]).toEqual(['/api/action', { type: 'backup-on', address: 'D:/copy', create: false, yes: true }]);
    expect(byId('backup-explain')).toBeUndefined();
    expect(page.activeElement.id).toBe('backup-now');
    expect(byId('backup-said').textContent).toMatch(/The backup is on/);
  });

  it('acceptance 2: another address after the explanation takes the yes away, and Cancel sends nothing', async () => {
    open();
    byId('backup-address').type('D:/copy');
    answers = [() => ({ ok: true, explain: 'One.' }), () => ({ ok: true, explain: 'Two.' })];
    byId('backup-ask').click();
    await flush();
    byId('backup-address').type('D:/other');
    expect(byId('backup-yes')).toBeUndefined();
    expect(byId('backup-address').value).toBe('D:/other');
    expect(page.activeElement.id).toBe('backup-address');
    byId('backup-ask').click();
    await flush();
    byId('backup-cancel').click();
    expect(byId('backup-explain')).toBeUndefined();
    expect(page.activeElement.id).toBe('backup-ask');
    expect(posts).toHaveLength(2);
  });

  it('failure path: a refused repo shows the reason at the field, and what was typed stays, also after a poll', async () => {
    open();
    byId('backup-address').type('https://github.com/me/project.git');
    answers = [() => { throw new Error("backup on: it is one of this project's own remotes."); }];
    byId('backup-ask').click();
    await flush();
    t.data.backup = { ...t.data.backup, gh: true };
    code.drawBackup();
    expect(alerts()).toEqual(["backup on: it is one of this project's own remotes."]);
    expect(byId('backup-target').contains(body.all().find((n) => n.attrs.get('role') === 'alert')!)).toBe(true);
    expect(byId('backup-address').value).toBe('https://github.com/me/project.git');
  });

  it('acceptance 3: Back up now, the hours, the target and Turn off each send their action and show their error in place', async () => {
    const presses: [string, string, object][] = [
      ['backup-now', 'backup-buttons', { type: 'backup-now' }],
      ['backup-off', 'backup-buttons', { type: 'backup-off' }],
      ['backup-hours-save', 'backup-often', { type: 'backup-hours', hours: '12' }],
      ['backup-ask', 'backup-target', { type: 'backup-on', address: 'D:/new', create: false }],
    ];
    open({ choice: ON, state: SAVED });
    byId('backup-hours').type('12');
    byId('backup-address').type('D:/new');
    for (const [button, where, sent] of presses) {
      posts.length = 0;
      answers = [() => { throw new Error(`no: ${button}`); }];
      byId(button).click();
      await flush();
      expect(posts).toEqual([['/api/action', sent]]);
      expect(alerts()).toEqual([`no: ${button}`]);
      expect(byId(where).textContent, button).toContain(`no: ${button}`);
      expect(page.activeElement.id).toBe(button);
    }
    expect(body.textContent).toMatch(/files already in the backup stay there/);
  });

  it('failure path: Back up now while one runs says that one is running, and a second press while it waits sends nothing', async () => {
    open({ choice: ON, state: SAVED }, { running: true });
    expect(body.textContent).toContain('Running now');
    let done = (_: object) => {};
    answers = [() => new Promise((r) => (done = r))];
    byId('backup-now').click();
    byId('backup-now').click();
    expect(posts).toHaveLength(1);
    done({ ok: true, message: 'A backup runs already.' });
    await flush();
    expect(byId('backup-said').attrs.get('role')).toBe('status');
    expect(byId('backup-said').textContent).toBe('A backup runs already.');
  });

  it('failure path: a failed backup says why in plain words and when it is tried again', () => {
    open({ choice: ON, state: FAILED }, { nextTry: '2099-01-02T03:04:00.000Z' });
    expect(body.textContent).toContain('the host did not answer.');
    expect(body.textContent).toMatch(/tried again 2099-01-0\d \d\d:\d\d/);
    open({ choice: ON, state: FAILED }, { nextTry: iso(T0 - HOUR) });
    expect(body.textContent).toMatch(/tried again within a minute/);
  });

  it('failure path: a state that cannot be read is said, and the section is drawn with its buttons', () => {
    open({ choice: ON, state: '{ half' });
    expect(body.textContent).toContain(B.STATE_FILE);
    expect(byId('backup-now')).toBeDefined();
    open({ choice: '{ half' });
    expect(body.textContent).toMatch(/damaged/);
    expect(byId('backup-ask')).toBeDefined();
    // An older server sends nothing: no section, and the rest of Settings is drawn.
    t.data = {};
    expect(code.backupSection()).toBeNull();
  });

  it('files left out are named, so a backup that is not whole never reads as whole', () => {
    open({ choice: ON, state: { ...SAVED, leftOut: [{ file: 'plans/big.md', why: 'too large' }] } });
    expect(body.textContent).toContain('Not complete. Left out: plans/big.md (too large).');
    expect(body.textContent).not.toContain('Went well');
  });

  describe('the folders to choose', () => {
    const size = (words: string, files = 1) => ({ files, bytes: 1, words });
    const ROWS = [
      { path: 'notes', dir: true, chosen: false, all: false, why: null, text: size('12 text files, 1.2 MB', 12), other: size('3 other files, 2.0 MB', 3), more: false, big: ['notes/film.mp4'], inside: [{ path: 'notes/.env', why: 'a key file' }], insideMore: 2 },
      { path: 'todo.txt', dir: false, chosen: false, all: false, why: null, text: size('1 text file, 0.1 MB'), other: size('0 other files', 0), more: false, big: [], inside: [], insideMore: 0 },
      { path: 'node_modules', dir: true, chosen: false, all: false, why: 'can be made again' },
    ];
    /** A tick from the keyboard: the space bar changes the box that has the focus, and nothing else. */
    const space = (id: string) => {
      const box = page.activeElement;
      expect(box.id).toBe(id);
      box.checked = !box.checked;
      box.fire('change');
    };
    const label = (id: string) => body.all().find((n) => n.attrs.get('for') === id)?.textContent;
    async function shown() {
      open({ choice: ON, state: SAVED });
      expect(byId('backup-folders').textContent).toContain('None is chosen.');
      answers = [() => ({ ok: true, folders: ROWS })];
      byId('backup-folders-show').click();
      await flush();
    }

    it('nothing is counted before the owner asks; then each has its size, what stays out and why some cannot be chosen', async () => {
      await shown();
      expect(posts).toEqual([['/api/action', { type: 'backup-folders', do: 'list' }]]);
      expect([label('backup-folder-0'), label('backup-folder-1')]).toEqual(['notes/: 12 text files, 1.2 MB', 'todo.txt: 1 text file, 0.1 MB']);
      expect([byId('backup-folder-0').checked, byId('backup-folder-1').checked, byId('backup-folder-0-all')]).toEqual([false, false, undefined]);
      const text = byId('backup-folders').textContent;
      for (const x of ['3 other files, 2.0 MB: a second tick takes them too.', 'left out: notes/film.mp4', 'notes/.env (a key file) and 2 more', 'Cannot be chosen: node_modules (can be made again).']) expect(text).toContain(x);
      expect(page.activeElement.id).toBe('backup-folders-show');
    });

    it('a folder that was not counted says so, and still has its second tick', async () => {
      open({ choice: { ...ON, folders: [{ path: 'later', all: false }] }, state: SAVED });
      const row = { ...ROWS[1], path: 'later', dir: true, more: true, text: size('text files not counted', 0), other: size('other files not counted', 0) };
      answers = [() => ({ ok: true, folders: [{ ...row, chosen: true }, { ...row, path: 'next' }] })];
      byId('backup-folders-show').click();
      await flush();
      expect(label('backup-folder-0')).toBe('later/: text files not counted');
      expect(label('backup-folder-0-all')).toBe('Also pictures and other files: other files not counted. They cannot be checked for keys.');
      expect(byId('backup-folder-1-more').textContent).toBe('other files not counted: a second tick takes them too.');
    });

    it('acceptance 5: ticks are saved with the keyboard alone, and the focus stays on the box', async () => {
      await shown();
      posts.length = 0;
      byId('backup-folder-0').focus();
      after = read({ choice: { ...ON, folders: [{ path: 'notes', all: false }] }, state: SAVED });
      answers = [() => ({ ok: true, message: 'backup: notes (text files only) goes in from the next backup on.\nmore' })];
      space('backup-folder-0');
      expect(byId('backup-folder-0').checked).toBe(true);
      await flush();
      expect(posts).toEqual([['/api/action', { type: 'backup-folders', do: 'add', path: 'notes', all: false }]]);
      expect(byId('backup-said').textContent).toBe('notes (text files only) goes in from the next backup on.');
      expect([page.activeElement, page.activeElement.checked]).toEqual([byId('backup-folder-0'), true]);
      // The second tick says its size and that keys cannot be looked for.
      expect(label('backup-folder-0-all')).toBe('Also pictures and other files: 3 other files, 2.0 MB. They cannot be checked for keys.');
      byId('backup-folder-0-all').focus();
      after = read({ choice: { ...ON, folders: [{ path: 'notes', all: true }] }, state: SAVED });
      space('backup-folder-0-all');
      await flush();
      expect(posts[1][1]).toEqual({ type: 'backup-folders', do: 'add', path: 'notes', all: true });
      expect([page.activeElement.id, page.activeElement.checked]).toEqual(['backup-folder-0-all', true]);
      byId('backup-folder-0').focus();
      after = read({ choice: { ...ON, folders: [] }, state: SAVED });
      space('backup-folder-0');
      await flush();
      expect(posts[2][1]).toEqual({ type: 'backup-folders', do: 'remove', path: 'notes' });
      expect([byId('backup-folder-0').checked, byId('backup-folder-0-all')]).toEqual([false, undefined]);
    });

    it('failure path: a refused tick goes back and says why in place; a tick while one is saved changes nothing', async () => {
      await shown();
      posts.length = 0;
      let refuse = () => {};
      answers = [() => new Promise((_, no) => (refuse = () => no(new Error('backup folders: notes cannot be chosen: a private path.'))))];
      byId('backup-folder-0').focus();
      space('backup-folder-0');
      byId('backup-folder-1').focus();
      space('backup-folder-1');
      expect([posts.length, byId('backup-folder-1').checked]).toEqual([1, false]);
      refuse();
      await flush();
      expect(byId('backup-folder-0').checked).toBe(false);
      expect(byId('backup-folders').textContent).toContain('notes cannot be chosen: a private path.');
    });

    it('a chosen folder that is gone is still shown with its tick and the reason', async () => {
      open({ choice: { ...ON, folders: [{ path: 'gone', all: false }] }, state: SAVED });
      expect(byId('backup-folders').textContent).toContain('Chosen: gone (text files only).');
      answers = [() => ({ ok: true, folders: [{ path: 'gone', dir: true, chosen: true, all: false, why: 'it is not there any more' }] })];
      byId('backup-folders-show').click();
      await flush();
      expect(byId('backup-folder-0').checked).toBe(true);
      expect(byId('backup-folders').textContent).toContain('Not in the next backup: it is not there any more.');
    });

    describe('Share with the team', () => {
      const team = (remembered: object = {}) => teamAnswer({ ok: true, text: teamJson(remembered) });
      const offer = (p: string, more: object = {}) => ({ name: 'kari', computer: 'c2', path: p, dir: true, files: 3, bytes: 2 ** 20, ...more });
      const NOTES = { path: 'notes', dir: true, from: 'mine' };
      /** The list with this team. */
      async function withTeam(answer: object | null, o: Parameters<typeof place>[0] = { choice: ON, state: SAVED }, more: object = { team: true }) {
        open(o, more);
        answers = [() => ({ ok: true, folders: ROWS, team: answer })];
        byId('backup-folders-show').click();
        await flush();
        posts.length = 0;
      }
      const html = (n: El): unknown => [n.tag, [...n.attrs], n.childNodes.map((c) => (typeof c === 'string' ? c : html(c)))];

      it('acceptance 1: each row has the tick with a team, and without one the page is what it was', async () => {
        await shown();
        const before = html(byId('backup-folders'));
        await withTeam(null, undefined, { team: false });
        expect(html(byId('backup-folders'))).toEqual(before);
        expect(byId('backup-folders').textContent).not.toMatch(/team/i);
        open({}, { team: false });
        expect(byId('backup-folders')).toBeUndefined();

        await withTeam(team());
        for (const id of ['backup-folder-0', 'backup-folder-1']) expect([label(id), label(`${id}-share`), byId(`${id}-share`).checked]).toEqual(['In the backup', 'Share with the team', false]);
        expect(byId('backup-folder-0-name').textContent).toBe('notes/: 12 text files, 1.2 MB');
        // Without a backup the list is there for the team alone.
        await withTeam(team(), {});
        expect([byId('backup-folder-0'), label('backup-folder-0-share')]).toEqual([undefined, 'Share with the team']);
      });

      it('acceptance 4: the form says who can read it and that the history stays, before the tick and at the row after it', async () => {
        await withTeam(team());
        const facts = /Everyone who can read the team's repo can read the files, and they stay in its history, also after you untick/;
        expect(byId('backup-team-facts').textContent).toMatch(facts);
        expect(byId('backup-folder-0-share').attrs.get('aria-describedby')).toContain('backup-team-facts');
        expect(byId('backup-folder-0-notes').textContent).not.toMatch(facts);
        answers = [() => ({ ok: true, message: 'notes is shared with the team: 12 text files.\nmore', team: team({ folders: [NOTES] }) })];
        byId('backup-folder-0-share').focus();
        space('backup-folder-0-share');
        expect(byId('backup-folder-0-notes').textContent).toMatch(facts);
        await flush();
        expect(byId('backup-folder-0-notes').textContent).toMatch(facts);
      });

      it('acceptance 2: a tick is sent with the keyboard alone and the focus stays; a refusal puts it back with the reason at its row', async () => {
        await withTeam(team());
        byId('backup-folder-0-share').focus();
        answers = [() => ({ ok: true, message: 'notes is shared with the team: 12 text files.\nmore', team: team({ folders: [NOTES] }) }), () => { throw new Error('team: todo.txt cannot be shared: a private path'); }];
        space('backup-folder-0-share');
        await flush();
        expect(posts).toEqual([['/api/action', { type: 'team-folders', do: 'add', path: 'notes' }]]);
        expect(byId('backup-said').textContent).toBe('notes is shared with the team: 12 text files.');
        expect([page.activeElement, page.activeElement.checked, byId('backup-folder-0').checked]).toEqual([byId('backup-folder-0-share'), true, false]);

        byId('backup-folder-1-share').focus();
        space('backup-folder-1-share');
        await flush();
        expect(byId('backup-folder-1-share').checked).toBe(false);
        expect(byId('backup-folder-1-share-error')).toBeUndefined();
        expect(byId('backup-folder-1-error').textContent).toBe('team: todo.txt cannot be shared: a private path');
        expect(byId('backup-folder-1-share').attrs.get('aria-describedby')).toContain('backup-folder-1-error');
        expect(alerts()).toHaveLength(1);
      });

      it('failure path: an exchange that did not go through keeps the tick and says so at its row; one tick at a time', async () => {
        await withTeam(team());
        answers = [() => ({ ok: true, message: 'x', team: team({ folders: [NOTES], lastFault: 'no contact with the team' }) })];
        byId('backup-folder-0-share').focus();
        space('backup-folder-0-share');
        byId('backup-folder-1-share').focus();
        space('backup-folder-1-share');
        await flush();
        expect([posts.length, byId('backup-folder-0-share').checked, byId('backup-folder-1-share').checked]).toEqual([1, true, false]);
        expect(byId('backup-folder-0-error').textContent).toBe('Your choice is saved, but the exchange did not go through: no contact with the team. It is tried again by itself.');
      });

      it('acceptance 3: what a colleague offers shows with name and size, and is ticked to receive in the same place', async () => {
        await withTeam(team({ offers: [offer('plans'), offer('Notes', { name: 'per', files: 1 })] }));
        expect(byId('backup-team-0-name').textContent).toBe(`plans/: 3 files, ${B.sizeText(2 ** 20)}, from kari`);
        expect(byId('backup-team-1-name')).toBeUndefined(); // Notes is this computer's notes
        expect(byId('backup-folder-0-notes').textContent).toMatch(/^per offers it too \(1 file, /);
        expect(label('backup-team-0-share')).toBe('Receive it, and share your changes');
        byId('backup-team-0-share').focus();
        answers = [() => ({ ok: true, message: 'plans is received here.', team: team({ folders: [{ path: 'plans', dir: true, from: 'offered' }], offers: [offer('plans')] }) })];
        space('backup-team-0-share');
        await flush();
        expect(posts[0][1]).toEqual({ type: 'team-folders', do: 'add', path: 'plans' });
        expect([page.activeElement.id, page.activeElement.checked]).toEqual(['backup-team-0-share', true]);
      });

      it('a shared row says the last exchange, the files with two versions and what is not shared, and a folder the backup refuses is still there', async () => {
        const at = iso(T0);
        const folders = [NOTES, { path: 'node_modules', dir: true, from: 'mine' }];
        const files = [{ path: 'notes/a.md', base: 'x', waiting: { copy: 'notes/a.kari.md', by: 'kari' } }];
        await withTeam(team({ folders, files, offers: [offer('notes')], leftOut: [{ path: 'notes/b.png', why: 'it is no text' }, { path: 'notes2/c', why: 'no' }], lastExchange: at }));
        const text = byId('backup-folder-0-notes').textContent;
        expect(text).toMatch(/Shared with kari, last exchange 2026-12-27 \d\d:\d\d\./);
        expect(text).toContain('Two versions: notes/a.md is yours, notes/a.kari.md is from kari.');
        expect(text).toContain('Not shared: notes/b.png (it is no text).');
        expect(byId('backup-folder-2-share').checked).toBe(true);
      });

      it('failure path: what is shared could not be read, so that is said and no tick stands there as off', async () => {
        await withTeam({ problem: 'team: joined.json is damaged' });
        expect(byId('backup-folders').textContent).toContain('What the team shares could not be read: joined.json is damaged.');
        expect(byId('backup-folder-0-share')).toBeUndefined();
        expect(byId('backup-folder-0')).toBeDefined();
      });
    });
  });

  it('a poll keeps the focus and the place in the field, and draws nothing when nothing changed', () => {
    open({ choice: ON, state: SAVED });
    byId('backup-address').type('D:/half');
    byId('backup-address').setSelectionRange(2, 3);
    const same = byId('backup-body');
    code.drawBackup();
    expect(byId('backup-body')).toBe(same);
    t.data.backup = { ...t.data.backup, running: true };
    code.drawBackup();
    expect(byId('backup-body')).not.toBe(same);
    expect(page.activeElement).toBe(byId('backup-address'));
    expect([page.activeElement.value, page.activeElement.selectionStart, page.activeElement.selectionEnd]).toEqual(['D:/half', 2, 3]);
  });

  it('acceptance 6: in demo mode every control is off and the section says why', () => {
    demo = true;
    open({}, { gh: true });
    expect(body.textContent).toContain('Off in demo mode.');
    const controls = byId('backup-body').all().filter((n) => ['button', 'input'].includes(n.tag) && !n.attrs.get('aria-label')?.startsWith('Copy '));
    expect(controls.length).toBeGreaterThan(1);
    for (const c of controls) expect(c.attrs.has('disabled'), c.id).toBe(true);
  });
});

describe('the page: where the section is', () => {
  it('is first in the tab Git & Push, is found by the words an owner types, and its script is loaded', () => {
    const settings = source('settings.js');
    expect(settings).toMatch(/id: 'project', text: 'Git & Push', parts: \['backup', /);
    const words = /part: 'backup'[\s\S]*?keywords: \[([^\]]*)\]/.exec(settings)![1];
    for (const w of ['backup', 'restore', 'lost computer']) expect(words).toContain(`'${w}'`);
    expect(fs.readFileSync(path.join(CLIENT, 'index.html'), 'utf8')).toContain('<script src="/board/backup.js" defer></script>');
  });
});
