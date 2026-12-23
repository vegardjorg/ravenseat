// =============================================================
// boardAdvReview.test.ts (ADV-REVIEW-2): the adversarial review on the board.
//   - the server: what GET /api/state says of it (queue-board/data/advReview.mjs) and the two actions (api/actions.mjs)
//   - the page: the section in Settings, the counter with its box and the last results under Checks. The real code of
//     board/advReview.js draws on a small stand-in page (class El, as in boardTop.test.ts); what it takes from the other
//     board scripts is the real code too where it decides something, else a stand-in that keeps what it was given.
// That a start from the board leaves the Claude agent's start line for the pulse is in __tests__/xreviewFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { advReviewReader, judged, readList } from '../../../../plugin/scripts/orchestrator/queue-board/data/advReview.mjs';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const DEMO = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;

const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];
const NOW = Date.parse('2026-12-23T12:00:00Z');

/** A data folder with this state, and these joint lists by number. */
function folderWith(state: object | string | null, lists: Record<number, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-adv-review-'));
  made.push(dir);
  if (state !== null) fs.writeFileSync(path.join(dir, 'adv-review.json'), typeof state === 'string' ? state : JSON.stringify(state));
  fs.mkdirSync(path.join(dir, 'adv-review'));
  for (const [n, text] of Object.entries(lists)) fs.writeFileSync(path.join(dir, 'adv-review', `AR-${n}-list.md`), text);
  return dir;
}
/** Git with `commits` new ones after A; `broken` answers nothing. */
const gitWith = (o: { commits: number; broken?: boolean }) => (args: string[]) => {
  if (o.broken) return null;
  if (args[0] === 'rev-parse') return `${B}\n`;
  return args.at(-1) === `${A}..${B}` ? `${o.commits}\n` : '0\n';
};
const configWith = (own: object = {}) => ({ adversarialReview: { enabled: true, everyCommits: 20, agents: ['claude'], ...own } });
const noGit = () => {
  throw new Error('git was asked');
};
const read = (o: object) =>
  advReviewReader()({ folder: folderWith({ seq: 1, base: 'main', last: A }), config: configWith(), base: 'main', git: gitWith({ commits: 6 }), demo: false, now: NOW, readLog: () => [], ...o });

const LIST = `# Adversarial review AR-3: ${A.slice(0, 12)}..${B.slice(0, 12)}

Missing answers:
- codex (no answer within 30 minutes)

## Findings

- [H] src/a.ts:4 lost row From: nobody (F-99) [other] From: claude (F-12), codex (F-13)
- [M] src/b.ts:9 wrong sign [other] From: claude (F-14)
- [L] src/c.ts slow [other] From: claude (F-15)
- [L] src/d.ts old [other] From: claude (F-16)

## The whole answer from codex: not all of it is in the asked form, so judge it as text

- [H] made up [other] From: codex (F-77)
`;
const LOG = [{ id: 'F-12', verdict: 'accepted' }, { id: 'F-13' }, { id: 'F-14', verdict: 'false-positive' }, { id: 'F-15', verdict: 'duplicate' }, { id: 'F-16' }];

describe('the server: the state of the adversarial review', () => {
  it('off: nothing is counted and git is not asked', () => {
    expect(read({ config: configWith({ enabled: false }), git: noGit })).toMatchObject({ enabled: false, count: null, error: null });
  });

  it('the count follows the commits since the last reviewed one', () => {
    const now = advReviewReader();
    const git = { commits: 6 };
    const o = { folder: folderWith({ seq: 1, base: 'main', last: A }), config: configWith(), base: 'main', git: gitWith(git), demo: false, readLog: () => [] };
    expect(now({ ...o, now: NOW })).toMatchObject({ count: 6, every: 20, started: true, error: null });
    git.commits = 7;
    expect(now({ ...o, now: NOW + 31_000 }).count).toBe(7);
  });

  it('before the first pulse and on another base branch the count has not started', () => {
    expect(read({ folder: folderWith(null) })).toMatchObject({ count: null, started: false, error: null });
    expect(read({ base: 'develop' })).toMatchObject({ count: null, started: false });
  });

  it('a git or a state that cannot be read is an error with the reason, never a zero', () => {
    expect(read({ git: gitWith({ commits: 6, broken: true }) })).toMatchObject({ count: null, error: 'git cannot read main' });
    const half = read({ folder: folderWith('{ half') });
    expect(half.count).toBeNull();
    expect(half.error).toMatch(/^its state cannot be read \(/);
  });

  it('a running review says how many of its agents have answered', () => {
    const running = { id: 'AR-2', at: 'x', status: 'running', agents: { claude: { state: 'answered' }, codex: { state: 'waiting' } } };
    expect(read({ folder: folderWith({ seq: 2, last: A, running }) }).running).toEqual({ id: 'AR-2', at: 'x', answered: 1, total: 2, missing: [] });
  });

  it('demo mode reads nothing of this project', () => {
    const v = read({ demo: true, git: noGit, folder: folderWith('{ half', { 3: LIST }) });
    expect(v).toMatchObject({ count: 6, error: null, results: [] });
  });

  it('a list is counted from its findings part only, and the verdicts come from the finding log', () => {
    const l = readList(LIST);
    expect(l).toMatchObject({ findings: 4, missing: ['codex (no answer within 30 minutes)'], groups: [['F-12', 'F-13'], ['F-14'], ['F-15'], ['F-16']] });
    expect(judged(l.groups, LOG)).toEqual({ real: 1, rejected: 1, known: 1, open: 1 });
    expect(judged(l.groups, [])).toBeNull();
    const v = read({ folder: folderWith({ seq: 3, last: A }, { 2: 'cut short', 3: LIST }), readLog: () => LOG });
    expect(v.results).toMatchObject([{ id: 'AR-3', findings: 4, judged: { real: 1 } }, { id: 'AR-2', error: 'The list has no findings part.' }]);
    const lost = read({ folder: folderWith({ seq: 3, last: A }, { 3: LIST }), readLog: () => { throw new Error('busy'); } });
    expect(lost.results[0].judged).toBeNull();
  });
});

describe('the server: the actions', () => {
  /** POST /api/action, with what was run. */
  function post(body: object, folder = folderWith(null)) {
    const ran: string[][] = [];
    const c = { no: (message: string) => ({ status: 400, message }), queueNow: () => ({ tasks: [] }), run: (args: string[]) => ran.push(args) && { status: 200 } };
    return { ...actionRoutes({ FOLDER: folder }).action(body, c), ran };
  }

  it('Run now starts one review, and is refused with the reason while one runs or when the state cannot be read', () => {
    expect(post({ type: 'adv-review-now' })).toEqual({ status: 200, ran: [['xreview', 'now']] });
    expect(post({ type: 'adv-review-now' }, folderWith({ seq: 4, running: { id: 'AR-4', agents: {} } }))).toEqual({
      status: 400, message: 'Nothing was started: AR-4 is still running.', ran: [],
    });
    const half = post({ type: 'adv-review-now' }, folderWith('{ half'));
    expect(half).toMatchObject({ status: 400, ran: [] });
    expect(half.message).toMatch(/cannot be read/);
  });

  it('one or two agents can be set; none, three, a repeat, an unknown one and one that is not ready are refused', () => {
    expect(post({ type: 'adv-review-agents', agents: ['claude', 'codex'] }).ran).toEqual([['settings', 'set', 'adversarialReview.agents', 'claude,codex']]);
    for (const agents of [undefined, [], ['claude', 'claude'], ['claude', 'codex', 'antigravity'], ['--x']])
      expect(post({ type: 'adv-review-agents', agents })).toMatchObject({ status: 400, ran: [] });
    expect(post({ type: 'adv-review-agents', agents: ['antigravity'] })).toMatchObject({ status: 400, message: expect.stringMatching(/^antigravity cannot be chosen: /), ran: [] });
  });

  it('demo mode refuses both', () => {
    for (const type of ['adv-review-now', 'adv-review-agents']) expect(DEMO.refusal('POST', '/api/action', { type }).status).toBe(409);
  });

  it('settings set takes the agents as a list with commas, and still refuses every other list', () => {
    const set = (key: string, v: string) => SV.parseValue(R.rowFor(key), v);
    expect(set('adversarialReview.agents', 'claude, codex')).toEqual({ value: ['claude', 'codex'] });
    for (const bad of ['', 'none', 'claude,claude', 'claude,codex,antigravity', 'gemini']) expect(set('adversarialReview.agents', bad).error, bad).toMatch(/one or two of claude/);
    const other = R.SETTINGS.find((r: any) => r.type === 'list' && r.key !== 'adversarialReview.agents');
    expect(SV.parseValue(other, 'x').error).toMatch(/edit it in/);
  });
});

// ---- The page ----
type Listener = (e: any) => unknown;
/** One element of the stand-in page: what the client code and these tests use of a real one, no more. */
class El {
  tagName: string;
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    for (const p of ['hidden', 'checked', 'disabled'])
      Object.defineProperty(this, p, { get: () => this.attrs.has(p), set: (on) => void (on ? this.attrs.set(p, '') : this.attrs.delete(p)) });
  }
  get id() {
    return this.attrs.get('id') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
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
  replaceChildren(...nodes: (El | string)[]) {
    this.childNodes = [];
    this.append(...nodes);
  }
  replaceWith(node: El) {
    node.parentElement = this.parentElement;
    this.parentElement!.childNodes.splice(this.parentElement!.childNodes.indexOf(this), 1, node);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  fire(type: string, more: object = {}) {
    for (const [on, fn] of this.listeners) if (on === type) fn({ type, target: this, preventDefault: () => undefined, stopPropagation: () => undefined, ...more });
  }
  /** A press: nothing on a disabled one, as in a browser. */
  click() {
    if (this.attrs.has('disabled')) return;
    if (this.attrs.get('type') === 'checkbox') {
      if (!this.attrs.delete('checked')) this.attrs.set('checked', '');
      this.fire('change');
    } else this.fire('click');
  }
  focus() {
    page.activeElement = this;
  }
  all(): El[] {
    return this.childNodes.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
  }
  /** Tags and [attr] or [attr="value"], with commas. */
  querySelectorAll(selector: string): El[] {
    const steps = selector.split(', ').map((s) => /^(\w*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(s)!);
    return this.all().filter((n) => steps.some(([, tag, name, value]) => (!tag || n.tagName === tag.toUpperCase()) && (!name || (value === undefined ? n.attrs.has(name) : n.attrs.get(name) === value))));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const body = new El('body');
const page = {
  activeElement: body as El,
  createElement: (tag: string) => new El(tag),
  querySelector: (s: string) => body.querySelector(s),
  addEventListener: () => undefined,
};
const source = (f: string) => fs.readFileSync(path.join(CLIENT, 'board', f), 'utf8');
const fn = (file: string, name: string) => new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(source(file))![0];
const CODE = [fn('core.js', 'el'), fn('clients.js', 'clientState'), /^const CLIENT_STATES = [\s\S]*?^\};/m.exec(source('clients.js'))![0], source('advReview.js'),
  'return { advReviewSection, advAgentsLanded, drawAdvReview, advReviewResults };'].join('\n');

const byId = (id: string) => body.all().find((n) => n.id === id) as any;
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
let t: any;
let demo = false;
let posts: any[];
let refuse: string | null;
let code: any;

/** The answer of GET /api/settings, with these values and what is known of the clients. */
function settings(own: object = {}, clients: object = { list: [{ id: 'codex', state: 'installed' }, { id: 'antigravity', state: 'installed' }] }) {
  const config = KK.merge(KK.STANDARD, configWith(own));
  return { clients, rows: SV.settingsView({ config, queue: {}, migrations: false }).categories.flatMap((c: any) => c.rows) };
}
/** The page with this state of the review, as after a poll. */
function show(own: object) {
  t.data = { checksPanel: true, advReview: read(own) };
  code.drawAdvReview();
}
/** Settings opened with this answer. */
function openSettings(d: any) {
  byId('panel').replaceChildren(code.advReviewSection(d));
}
const agent = (id: string) => byId('panel').querySelector(`[data-adv-agent="${id}"]`) as El;

beforeEach(() => {
  demo = false;
  posts = [];
  refuse = null;
  t = { data: null, checks: {} };
  body.replaceChildren(...['adv-review-counter', 'adv-review-box', 'panel'].map((id) => {
    const e = new El('div');
    e.setAttribute('id', id);
    (e as any).hidden = id !== 'panel';
    return e;
  }));
  const send = async (_url: string, b: object) => {
    posts.push(b);
    if (refuse) throw new Error(refuse);
    return { ok: true };
  };
  const given: Record<string, unknown> = {
    t,
    document: page,
    $: byId,
    panel: byId('panel'),
    demoOn: () => demo,
    CLIENT_DEMO_TEXT: 'Off in demo mode.',
    registryRow: (d: any, key: string) => d.rows.find((r: any) => r.key === key),
    sectionHelp: (_id: string, _t: string, title: string) => ({ head: title, short: null, region: null }),
    settingSender: (row: any) => (value: string) => void posts.push({ key: row.key, value }),
    registryControl: (row: any, id: string, sender: (v: string) => void) => {
      const c = new El('input') as any;
      c.setAttribute('id', id);
      if (row.type === 'onoff') c.setAttribute('type', 'checkbox');
      c.checked = row.value === true;
      c.addEventListener('change', (e: any) => sender(row.type === 'onoff' ? (c.checked ? 'on' : 'off') : e.value));
      return c;
    },
    changedLine: () => null,
    writeWithGuard: send,
    action: (b: object) => send('', b),
    messageWithInfo: () => undefined,
    update: async () => undefined,
    getSettings: async () => undefined,
    checksAge: () => '2 h ago',
    checksTable: (_c: string, heads: string[], bodies: El[]) => {
      const e = new El('table');
      e.append(heads.join('|'), ...bodies);
      return e;
    },
    openSettingsAt: () => undefined,
    openChecks: () => undefined,
  };
  // eslint-disable-next-line no-new-func
  code = new Function(...Object.keys(given), CODE)(...Object.values(given));
});

describe('Settings: Adversarial review', () => {
  it('on or off, the number of commits and one or two agents can be set on the board', async () => {
    show({});
    openSettings(settings());
    byId('adv-review-enabled').click();
    byId('adv-review-everyCommits').fire('change', { value: '30' });
    byId('adv-agent-codex').click();
    await flush();
    expect(posts).toEqual([
      { key: 'adversarialReview.enabled', value: 'off' },
      { key: 'adversarialReview.everyCommits', value: '30' },
      { type: 'adv-review-agents', agents: ['claude', 'codex'] },
    ]);
  });

  it('the last agent cannot be taken away, and a refused save puts the box back and says why', async () => {
    show({});
    openSettings(settings());
    expect(byId('adv-agent-claude').disabled).toBe(true);
    expect(agent('claude').textContent).toContain('One agent is needed');
    refuse = 'no';
    byId('adv-agent-codex').click();
    await flush();
    expect(byId('adv-agent-codex').checked).toBe(false);
    expect(byId('adv-review-agents').textContent).toContain('no');
  });

  it('where the code is sent stands at each choice, also while it cannot be chosen', () => {
    show({});
    openSettings(settings({}, { list: [], error: 'x' }));
    expect(agent('codex').querySelector('[data-adv-where="codex"]')!.textContent).toContain('The code is sent to OpenAI.');
    expect(agent('antigravity').querySelector('[data-adv-where="antigravity"]')!.textContent).toBe('The code is sent to Google.');
  });

  it.each([
    ['missing', 'it is not installed'],
    ['restart', 'must be restarted first'],
    ['unknown', 'could not see if it is installed'],
  ])('an agent that is %s is shown with the reason and cannot be chosen', (state, why) => {
    show({});
    openSettings(settings({}, { list: [{ id: 'codex', state }] }));
    expect(byId('adv-agent-codex').disabled).toBe(true);
    expect(agent('codex').textContent).toContain(why);
    // The adapter's own reason: installed is not the same as ready.
    expect(byId('adv-agent-antigravity').disabled).toBe(true);
    expect(agent('antigravity').textContent).toContain('not tried in a real session');
  });

  it('an agent that goes missing after it was chosen is kept, marked as not ready, and can be taken away', async () => {
    show({});
    const d = settings({ agents: ['claude', 'codex'] }, { pending: true, list: [{ id: 'codex', state: null }] });
    openSettings(d);
    expect(agent('codex').textContent).not.toContain('Not ready');
    d.clients = { list: [{ id: 'codex', state: 'missing' }] };
    code.advAgentsLanded(d);
    expect(byId('adv-agent-codex').checked).toBe(true);
    expect(agent('codex').textContent).toContain('Not ready');
    expect(agent('codex').textContent).toContain('it is not installed');
    expect(posts).toEqual([]);
    byId('adv-agent-codex').click();
    await flush();
    expect(posts).toEqual([{ type: 'adv-review-agents', agents: ['claude'] }]);
  });

  it('demo mode: every control is off', () => {
    demo = true;
    show({ demo: true });
    openSettings(settings());
    expect(byId('panel').querySelectorAll('input').every((c: any) => c.disabled)).toBe(true);
    expect(byId('panel').textContent).toContain('Off in demo mode.');
  });
});

describe('The counter at the top', () => {
  const counter = () => (byId('adv-review-counter').hidden ? null : byId('adv-review-counter').textContent);
  const running = (n: number) => ({ id: 'AR-4', at: 'x', status: 'running', agents: { claude: { state: n ? 'answered' : 'waiting' }, codex: { state: 'waiting' } } });

  it('shows only when it is on, and follows the commits', () => {
    show({ config: configWith({ enabled: false }) });
    expect(counter()).toBeNull();
    show({});
    expect(counter()).toBe('Review 6/20');
    show({ git: gitWith({ commits: 7 }) });
    expect(counter()).toBe('Review 7/20');
    show({ folder: folderWith({ seq: 4, last: A, running: running(1) }) });
    expect(counter()).toBe('Review running, 1 of 2 in');
  });

  it('the count cannot be read: the counter is hidden and Settings says why', () => {
    show({ git: gitWith({ commits: 6, broken: true }) });
    openSettings(settings());
    expect(counter()).toBeNull();
    expect(byId('panel').textContent).toContain('The counter at the top is hidden: git cannot read main.');
  });

  it('a press shows the last result and what is missing, and Run now starts one review', async () => {
    show({ folder: folderWith({ seq: 3, last: A }, { 3: LIST }), readLog: () => LOG });
    byId('adv-review-counter').click();
    const box = byId('adv-review-box');
    expect(box.hidden).toBe(false);
    for (const x of ['Last result: AR-3', 'Findings4', 'Real1', 'Rejected1', 'Missing: codex (no answer within 30 minutes).']) expect(box.textContent).toContain(x);
    byId('adv-review-run').click();
    await flush();
    expect(posts).toEqual([{ type: 'adv-review-now' }]);
    box.fire('keydown', { key: 'Escape' });
    expect(box.hidden).toBe(true);
    expect(page.activeElement.id).toBe('adv-review-counter');
  });

  it('while one is running Run now is off, with the reason, also in a box that is open', () => {
    show({});
    byId('adv-review-counter').click();
    expect(byId('adv-review-run').disabled).toBe(false);
    show({ folder: folderWith({ seq: 4, last: A, running: running(0) }) });
    expect(byId('adv-review-run').disabled).toBe(true);
    expect(byId('adv-review-box').textContent).toContain('Off while AR-4 is running.');
    byId('adv-review-run').click();
    expect(posts).toEqual([]);
  });

  it('demo mode: Run now is off with the reason', () => {
    demo = true;
    show({ demo: true });
    byId('adv-review-counter').click();
    expect(byId('adv-review-run').disabled).toBe(true);
    expect(byId('adv-review-box').textContent).toContain('Off in demo mode: no review is started from the demo board.');
  });
});

describe('Checks: the last results', () => {
  const text = () => code.advReviewResults().map((e: El) => e.textContent).join('');

  it('lists them with one line on how the review differs from the security audit', () => {
    show({ folder: folderWith({ seq: 3, last: A }, { 2: 'cut short', 3: LIST }), readLog: () => LOG });
    expect(text()).toContain('reads only the new commits and tries to prove them wrong; the security audit (ravenseat audit) goes through all the code with a checklist.');
    expect(text()).toContain(`AR-32 h ago${A.slice(0, 12)}..${B.slice(0, 12)}41111codex (no answer within 30 minutes)`);
    expect(text()).toContain('AR-22 h agoThe list has no findings part.');
  });

  it('verdicts that cannot be read are a dash and a line, never a zero', () => {
    show({ folder: folderWith({ seq: 3, last: A }, { 3: LIST }) });
    expect(text()).toContain('4----');
    expect(text()).toContain('- means not known');
  });
});
