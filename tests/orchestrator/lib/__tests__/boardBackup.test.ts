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
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { backupReader, startDueBackup } from '../../../../plugin/scripts/orchestrator/queue-board/data/backup.mjs';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const B = require('../../../../plugin/scripts/orchestrator/lib/backup.js') as any;
const DEMO = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;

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
const read = (o: Parameters<typeof place>[0] = {}, more: object = {}) => backupReader({ hasGh: () => false })({ folder: place(o).folder, demo: false, ...more });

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
  async function post(body: object, { out = '', fails = null as string | null } = {}) {
    const ran: string[][] = [];
    const run = async (args: string[]) => {
      ran.push(args);
      return fails == null ? { status: 200, answer: { ok: true, message: out, info: [] } } : { status: 409, answer: { ok: false, message: fails } };
    };
    const no = (message: string) => ({ status: 400, answer: { ok: false, message } });
    return { ...(await actionRoutes({}).action(body, { no, queueNow: () => ({ tasks: [] }), run })), ran };
  }
  const TAIL = 'Nothing was changed. To turn it on: ravenseat backup on D:/copy --every 6 --yes';

  it('acceptance 2: Turn on without a yes gives the explanation of the command; with it the command gets --yes', async () => {
    const ask = await post({ type: 'backup-on', address: ' D:/my copy ' }, { fails: `backup on copies it.\nWhat goes in: the queue.\n\n${TAIL}` });
    expect(ask).toMatchObject({ status: 200, ran: [['backup', 'on', 'D:/my copy']], answer: { ok: true, explain: 'backup on copies it.\nWhat goes in: the queue.' } });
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

  it('acceptance 6: demo mode refuses every one of them as a setting', () => {
    for (const type of ['backup-on', 'backup-hours', 'backup-now', 'backup-off'])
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
