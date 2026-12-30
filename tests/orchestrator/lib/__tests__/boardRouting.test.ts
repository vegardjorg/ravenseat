// =============================================================
// boardRouting.test.ts (ROUTE-BOARD-1): the server's side of the Routing tab: what it runs (api/actions.mjs), what it says of the
// clients (data/routing.mjs), and the line about another client on an approve card. What the page draws needs the whole board in
// a DOM, so it is in boardPlugins.test.ts ("the Routing tab"); the check boxes for the other starts of the adversarial review are
// here, on a small stand-in page (class El). The rows and the refusals: routeCommand.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { routingLooks, routingNow } from '../../../../plugin/scripts/orchestrator/queue-board/data/routing.mjs';
// @ts-expect-error: a plain .mjs module without types
import { routeWords } from '../../../../plugin/scripts/orchestrator/cli/route.mjs';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const B = require(`${LIB}/queueBoard.js`) as any;
const D = require(`${LIB}/queueDecisions.js`) as any;
const DEMO = require(`${LIB}/demoMode.js`) as any;
const AR = require(`${LIB}/advReview.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;
const R = require(`${LIB}/settingsRegistry.js`) as any;
const SV = require(`${LIB}/settingsView.js`) as any;
const RT = require(`${LIB}/routeTable.js`) as any;

/** The server's own way from the post to the command. */
async function action(body: any) {
  const ran: string[][] = [];
  const c = { no: (message: string) => ({ status: 400, message }), queueNow: () => ({ tasks: [] }), run: async (args: string[]) => void ran.push(args) };
  const r: any = await actionRoutes({}).action(body, c);
  return { ran, no: r?.message ?? null };
}

describe('the server of the Routing tab', () => {
  it('runs the chat command, and never passes on a word that could be a flag', async () => {
    expect((await action({ type: 'route-set', kind: 'review', client: 'codex', model: 'gpt-5' })).ran).toEqual([['route', 'review', 'codex', 'gpt-5']]);
    expect((await action({ type: 'route-set', kind: 'adversarial', client: 'claude,codex' })).ran).toEqual([['route', 'adversarial', 'claude,codex']]);
    expect((await action({ type: 'route-set', kind: 'review', client: 'codex', effort: 'low' })).ran).toEqual([['route', 'review', 'codex', '--effort', 'low']]);
    for (const effort of ['--by', 'low high', ['low']]) expect(await action({ type: 'route-set', kind: 'review', client: 'codex', effort }), String(effort)).toMatchObject({ ran: [], no: 'invalid effort' });
    expect((await action({ type: 'route-reset' })).ran).toEqual([['route', 'reset']]);
    for (const bad of [{ kind: 'review' }, { kind: 'review', client: '--by' }, { kind: 'review', client: 'codex', model: 'a b' }, { kind: ['review'], client: 'codex' }])
      expect(await action({ type: 'route-set', ...bad }), JSON.stringify(bad)).toMatchObject({ ran: [], no: expect.stringContaining('invalid choice') });
  });

  it('GET /api/routing says why a client cannot be chosen', async () => {
    const deps = { host: 'claude', states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'missing' }, opencode: { state: 'missing' }, grok: { state: 'missing' } }), find: () => ({ command: 'codex', pre: [] }), signedIn: async () => false };
    let sent: any;
    await actionRoutes({ routingDeps: deps, json: (_res: unknown, status: number, body: object) => (sent = { status, ...body }) }).getRouting({}, {});
    expect(sent).toMatchObject({ status: 200, ok: true, refusals: { review: { codex: 'it is not signed in' } }, out: ['codex'] });
    const signedIn = await routingLooks({ ...deps, signedIn: async () => true });
    expect(signedIn.refusals.review.codex).toBeUndefined();
    expect(signedIn.out).toEqual([]);
  });

  it('demo mode refuses both changes as settings', () => {
    for (const type of ['route-set', 'route-reset']) expect(DEMO.refusal('POST', '/api/action', { type })).toMatchObject({ status: 409, answer: { refused: 'settings' } });
  });
});

// ---- The other starts of the adversarial review, on the tab ----
/** One element of a stand-in page: what routing.js and advReview.js use of a real one here, no more (as in boardAdvReview.test.ts). */
class El {
  parentElement: El | null = null;
  childNodes: (El | string)[] = [];
  listeners: [string, () => unknown][] = [];
  [name: string]: any;
  constructor(public tagName: string) {}
  setAttribute(k: string, v: unknown) {
    this[k] = ['checked', 'disabled'].includes(k) ? true : v;
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(String(v));
  }
  append(...nodes: (El | string)[]) {
    for (const n of nodes) if (n instanceof El) n.parentElement = this;
    this.childNodes.push(...nodes);
  }
  replaceChildren(...nodes: (El | string)[]) {
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: () => unknown) {
    this.listeners.push([type, fn]);
  }
  all(): El[] {
    return this.childNodes.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
  }
  contains(other: El) {
    return this.all().includes(other);
  }
  focus() {
    if (!this.disabled) this.page.activeElement = this;
  }
  /** A press on a check box: nothing on one that is off, as in a browser. */
  press() {
    if (this.disabled) return;
    this.focus();
    this.checked = !this.checked;
    for (const [type, fn] of this.listeners) if (type === 'change') fn();
  }
}

/**
 * A post through the server's own handler. Only the command it runs is a stand-in: `settings set` with its real parser, on
 * the text in `s.file` (the real command with this key: __tests__/xreviewFlow.test.ts). `s.refuse`: what the command dies with.
 */
async function serve(url: string, body: any, s: { file: string; refuse: string | null; ran: string[][]; says?: string }) {
  const no = (message: string) => ({ status: 400, answer: { ok: false, message } });
  const run = async (args: string[]) => {
    s.ran.push(args);
    if (args[0] === 'route') {
      const { words, effort } = routeWords(args.slice(1));
      const r = RT.changeText(s.file, { kind: words[0], client: words[1], model: words[2], effort }, { cfg: QC.merge(QC.STANDARD, JSON.parse(s.file)), host: 'claude', refusals: {} });
      s.file = r.text ?? s.file;
      return r.error ? { status: 409, answer: { ok: false, message: r.error } } : { status: 200, answer: { ok: true, message: '' } };
    }
    const [, , key, raw] = args;
    const p = SV.parseValue(R.rowFor(key), raw);
    if (s.refuse ?? p.error) return { status: 409, answer: { ok: false, message: s.refuse ?? p.error } };
    s.file = SV.setJsonText(s.file, key.split('.'), p.value);
    return { status: 200, answer: { ok: true, message: [`${key} = ${raw} (saved).`, s.says].filter(Boolean).join('\n') } };
  };
  const handler = url === '/api/setting' ? settingRoutes({ weakenCheck: () => null, needsWeakenConfirm: () => false }).setting : actionRoutes({}).action;
  return (await handler(body, { no, run, queueNow: () => ({ tasks: [] }) })) as { status: number; answer: any };
}

/** The tab on a config text kept here; a save goes through the server's handler (serve). */
function tab(own: object, { demo = false } = {}) {
  const s = { file: JSON.stringify(own), refuse: null as string | null, posts: [] as any[], ran: [] as string[][], says: '', shown: [] as string[][], done: [] as string[] };
  const config = () => QC.merge(QC.STANDARD, JSON.parse(s.file));
  const page: any = { createElement: (tag: string) => Object.assign(new El(tag), { page }) };
  const main = page.createElement('main');
  page.activeElement = main;
  const byId = (id: string) => main.all().find((n: El) => n.id === id) ?? null;
  const t: any = { view: 'routing', data: { routing: routingNow(config(), { host: 'claude' }) } };
  const given: Record<string, unknown> = {
    document: page, $: byId, main, t, demoOn: () => demo, messageWithInfo: (done: string, answer: any) => void (s.done.push(done), s.shown.push(answer.info ?? [])), pluginDialog: async () => false,
    api: async () => ({}),
    update: async () => void (t.data = { routing: routingNow(config(), { host: 'claude' }) }),
    writeWithGuard: async (url: string, body: any) => {
      s.posts.push([url, body]);
      const r = await serve(url, body, s);
      if (r.status !== 200) throw new Error(r.answer.message);
      return r.answer;
    },
  };
  const source = (f: string) => fs.readFileSync(path.join(CLIENT, 'board', f), 'utf8');
  const elCode = /^function el\([\s\S]*?^\}/m.exec(source('core.js'))![0];
  // eslint-disable-next-line no-new-func
  const code = new Function(...Object.keys(given), [elCode, /^function foldable\([\s\S]*?^\}/m.exec(source('settings.js'))![0], 'const isOpen = () => false; const rememberOpen = () => undefined;', source('advReview.js').replace(/^document\.addEventListener\([\s\S]*?^\}\);/m, ''), source('routing.js'), 'return { drawRouting, advStartsField };'].join('\n'))(...Object.values(given));
  code.drawRouting();
  const press = async (id: string) => {
    byId(id).press();
    await new Promise((r) => setTimeout(r, 0));
  };
  /** What Settings shows of the starts: the same function on the row GET /api/settings sends. */
  const inSettings = () => code.advStartsField(SV.settingsView({ config: config(), queue: {}, migrations: false }).categories.flatMap((c: any) => c.rows).find((r: any) => r.key === KEY)).textContent;
  const ticked = () => AR.STARTS.filter((k: string) => byId(`routing-adv-start-${k}`).checked);
  return { s, page, main, byId, press, inSettings, ticked, starts: () => JSON.parse(s.file).adversarialReview?.starts };
}
const KEY = 'adversarialReview.starts';

describe('ROUTE-NOTE-1: the first note on the Routing tab', () => {
  it('says that one client is enough, in the words of `ravenseat route`, also when only the client that leads is installed', () => {
    const { ONE_CLIENT } = require(`${LIB}/routeTable.js`) as any;
    // The tab gets no answer about any other client here (api gives {}), as on a machine with the leading client alone.
    for (const own of [{}, { clientRoutes: { build: 'antigravity' } }]) {
      const notes = tab(own).main.all().filter((n: El) => [n.class, n.className].includes('routing-note')).map((n: El) => n.textContent);
      expect(notes[0]).toContain(ONE_CLIENT);
      expect(notes.filter((n: string) => n.includes('One client is enough'))).toHaveLength(1);
    }
  });
});

describe('the effort of a choice on the Routing tab', () => {
  /** Chooses a value in one control, as a person does. */
  async function choose(p: ReturnType<typeof tab>, id: string, value: string) {
    const c = p.byId(id);
    c.value = value;
    for (const [type, fn] of c.listeners) if (type === 'change') fn();
    await new Promise((r) => setTimeout(r, 0));
  }
  const shown = (p: ReturnType<typeof tab>, kind: string) => p.byId(`routing-effort-${kind}`).all().find((o: El) => o.selected !== undefined)?.textContent; // el() writes a set attribute as ''
  const routes = (p: ReturnType<typeof tab>) => JSON.parse(p.s.file).clientRoutes;

  it('acceptance 3: the tab shows it, sets it and takes it away; the model and the effort keep each other', async () => {
    const p = tab({ clientRoutes: { review: { client: 'codex', model: 'gpt-5', effort: 'low' } } });
    expect(shown(p, 'review')).toBe('low');
    await choose(p, 'routing-effort-review', 'high');
    expect(p.s.posts.at(-1)).toEqual(['/api/action', { type: 'route-set', kind: 'review', client: 'codex', model: 'gpt-5', effort: 'high' }]);
    expect(routes(p).review).toEqual({ client: 'codex', model: 'gpt-5', effort: 'high' });
    expect(shown(p, 'review')).toBe('high');
    await choose(p, 'routing-model-review', '');
    expect(routes(p).review).toEqual({ client: 'codex', effort: 'high' });
    await choose(p, 'routing-effort-review', '');
    expect(routes(p).review).toBe('codex');
    expect(shown(p, 'review')).toBe('Its usual effort');
  });

  it('for the tasks of the client that leads: without a client chosen, and a model that is taken away leaves the effort', async () => {
    const p = tab({ models: { byClass: { K: 'opus', D: 'opus', 'D+': 'opus' } } });
    await choose(p, 'routing-effort-build', 'max');
    expect(routes(p).build).toEqual({ client: 'claude', effort: 'max' });
    expect(shown(p, 'build')).toBe('max');
    await choose(p, 'routing-model-build', '');
    expect(JSON.parse(p.s.file)).toEqual({ clientRoutes: { build: { client: 'claude', effort: 'max' } } });
    await choose(p, 'routing-effort-build', '');
    expect(routes(p)?.build).toBeUndefined();
  });

  it('says where none can be chosen, that a level is not checked for Antigravity, and that a wrong one is not used', () => {
    const p = tab({ clientRoutes: { build: { client: 'antigravity', effort: 'low' }, review: { client: 'codex', effort: 'huge' } } });
    const row = (kind: string) => p.main.all().find((n: El) => n.tagName === 'tr' && n['data-kind'] === kind)!.textContent;
    expect(row('build')).toContain('Not checked which effort levels Antigravity takes.');
    expect(row('review')).toContain('The effort chosen for Codex is wrong, so it uses its usual one');
    expect(row('issues')).toContain('Always medium.');
    expect(p.byId('routing-effort-issues')).toBeNull();
    for (const kind of ['findings', 'adversarial']) expect(p.byId(`routing-effort-${kind}`).disabled, kind).toBe(true); // no client chosen yet
  });

  it('the external review: one agent takes a model and an effort, two take neither and the row says why', async () => {
    const p = tab({ adversarialReview: { agents: ['codex'] } });
    await choose(p, 'routing-effort-adversarial', 'high');
    expect(JSON.parse(p.s.file)).toEqual({ clientRoutes: { adversarial: { client: 'codex', effort: 'high' } } });
    expect(shown(p, 'adversarial')).toBe('high');
    const two = tab({ adversarialReview: { agents: ['claude', 'codex'] } });
    for (const what of ['model', 'effort']) expect(two.byId(`routing-${what}-adversarial`), what).toBeNull();
    const row = two.main.all().find((n: El) => n.tagName === 'tr' && n['data-kind'] === 'adversarial')!.textContent;
    expect(row).toContain('Choose one agent to set a model and an effort.');
  });
});

describe('the other starts of the adversarial review on the Routing tab', () => {
  it('acceptance 2: each start is a check box that is saved, and Settings shows the same value', async () => {
    const p = tab({ adversarialReview: { starts: ['plan'] } });
    expect(p.ticked()).toEqual(['plan']);
    for (const kind of AR.STARTS) {
      const label = p.main.all().find((n: El) => n.tagName === 'label' && n.for === `routing-adv-start-${kind}`);
      expect(label?.textContent, kind).toMatch(/^(Before|When) /); // words of its own, never the bare name
    }
    await p.press('routing-adv-start-push');
    expect(p.s.posts).toEqual([['/api/action', { type: 'adv-review-starts', starts: ['push', 'plan'] }]]);
    expect(p.s.ran).toEqual([['settings', 'set', KEY, 'push,plan']]);
    expect(p.starts()).toEqual(['push', 'plan']);
    expect(p.page.activeElement.id).toBe('routing-adv-start-push');
    for (const kind of ['investigation', 'dplus']) await p.press(`routing-adv-start-${kind}`);
    expect(p.starts()).toEqual(AR.STARTS);
    expect(p.ticked()).toEqual(AR.STARTS);
    // The text on the tab is the one in Settings, with the value in it.
    expect(p.inSettings()).toContain('push, plan, investigation, dplus');
    expect(p.byId('routing-adv-starts').textContent).toContain(p.inSettings());
    for (const kind of AR.STARTS) await p.press(`routing-adv-start-${kind}`);
    expect(p.s.ran.at(-1)).toEqual(['settings', 'set', KEY, 'none']);
    expect(p.starts()).toEqual([]);
    expect(p.byId('routing-adv-starts').textContent).toContain(p.inSettings());
  });

  it('XREVIEW-OTHER-MODEL-1: turned on from the tab, by itself or by another start, it shows who reads the code and which company gets it', async () => {
    const line = 'codex reads the code for the external review: it goes to OpenAI.';
    for (const id of ['routing-adv-on', 'routing-adv-start-push']) {
      const p = tab({});
      p.s.says = line;
      await p.press(id);
      expect(p.s.ran, id).toHaveLength(1);
      expect(p.s.shown, id).toEqual([[line]]);
    }
    // A refusal is no information, and a setting that says nothing more has none.
    const s = { file: '{}', refuse: 'no\nmore', ran: [] as string[][] };
    expect((await serve('/api/setting', { key: 'adversarialReview.enabled', value: 'on' }, s)).answer.info).toBeUndefined();
    expect((await serve('/api/setting', { key: 'adversarialReview.everyCommits', value: '5' }, { ...s, refuse: null })).answer.info).toEqual([]);
  });

  it('L3: the messages after a save of the switch and of the number read as sentences', async () => {
    const p = tab({});
    await p.press('routing-adv-on');
    const every = p.byId('routing-adv-every')!;
    every.value = '30';
    every.press();
    await new Promise((r) => setTimeout(r, 0));
    expect(p.s.done).toEqual(['External review by itself: on', 'External review every 30 commits']);
  });

  it('a refused save shows the old value and the reason', async () => {
    const p = tab({ adversarialReview: { starts: ['plan'] } });
    p.s.refuse = 'could not write queue.config.json (EACCES)';
    await p.press('routing-adv-start-push');
    expect(p.ticked()).toEqual(['plan']);
    expect(p.starts()).toEqual(['plan']);
    expect(p.main.all().filter((n: El) => n.role === 'alert').map((n: El) => n.textContent)).toEqual(['Not saved: could not write queue.config.json (EACCES)']);
  });

  it('the server refuses a start it does not know, a repeat and what is no list, and runs nothing', async () => {
    const names = 'takes any of push, plan, investigation, dplus';
    const form = 'invalid list of starts';
    const bad: [unknown, string][] = [[['nightly'], names], [['push', 'push'], names], [['--by'], names], [[null], form], [[''], form], ['push', form], [undefined, form]];
    for (const [starts, why] of bad) {
      const s = { file: '{}', refuse: null, ran: [] as string[][] };
      const r = await serve('/api/action', { type: 'adv-review-starts', starts }, s);
      expect(r, JSON.stringify(starts)).toMatchObject({ status: 400, answer: { ok: false, message: expect.stringContaining(why) } });
      expect(s).toMatchObject({ file: '{}', ran: [] });
    }
    expect(DEMO.refusal('POST', '/api/action', { type: 'adv-review-starts', starts: ['push'] }).status).toBe(409);
  });

  it('the starts can be set while the count of commits is off, and not in demo mode', () => {
    expect(tab({}).byId('routing-adv-start-push').disabled).toBeFalsy();
    const demo = tab({}, { demo: true });
    for (const kind of AR.STARTS) expect(demo.byId(`routing-adv-start-${kind}`).disabled, kind).toBe(true);
  });
});

it('L1: a proposal that names another client says so in Decisions, and one that names none has no such line', () => {
  const task = { id: 'EX-1', title: 'A task', class: 'K', status: 'proposed' };
  const linesOf = (own: object) => D.decisions(B.board({ tasks: [{ ...task, ...own }] }).inbox).find((x: any) => x.id === 'EX-1').context.join('\n');
  expect(linesOf({ client_routes: { review: 'codex' } })).toContain('EX-1 client_routes: review runs on codex.');
  expect(linesOf({})).not.toContain('client_routes');
});
