// =============================================================
// modelTaskPick.test.ts: the model and effort of ONE task (MODEL-TASK-PICK-1).
//   - lib/queueTaskEdit.js: the Edit form's model and effort (editFields, editPlan), and runsWith: what the task will run
//     with and where each value comes from, checked against the client's own start line,
//   - queue-board/api/tasks.mjs runView: what GET /api/task sends about it for the open card,
//   - board/edit.js: the form on a small stand-in document (Default first, only a changed value is sent, another
//     client's name is kept).
// The flags on `ravenseat add` and `edit`, and the route on a real server, are in queueTaskEdit.test.ts (processes).
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { runView } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TE = require('../../../../plugin/scripts/orchestrator/lib/queueTaskEdit.js') as any;
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js') as any;
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const BOARD = resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = (f: string) => readFileSync(join(BOARD, f), 'utf8').replace(/\r\n/g, '\n');

const task = (id: string, extra: object = {}) => ({
  id, title: `Task ${id}`, domain: 'ui', class: 'K', value: 5, content_min: 90, mission: `Do ${id}.`, status: 'waiting',
  depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [], ...extra,
});

let dir = '';
const env = process.env.QUEUE_CONFIG;
const useConfig = (own: object) => {
  writeFileSync(process.env.QUEUE_CONFIG!, JSON.stringify(own));
  KK.config({ fresh: true });
  BASE.resetConfig();
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-task-pick-'));
  process.env.QUEUE_CONFIG = join(dir, 'queue.config.json');
  useConfig({});
});
afterEach(() => {
  if (env === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = env;
  BASE.resetConfig();
  rmSync(dir, { recursive: true, force: true });
});

/** What GET /api/task sends about the model and effort of one task, on this config. */
function openCard(t: any, config: object = {}): { run: any } {
  useConfig(config);
  return { run: runView(t) };
}

/** One element of the stand-in document: only what the Edit form and these tests use. */
class Node {
  kids: (Node | string)[] = [];
  attrs = new Map<string, string>();
  on = new Map<string, ((e: object) => void)[]>();
  className = '';
  #value: string | null = null;
  constructor(public tag: string) {}
  get value(): string {
    if (this.tag !== 'select') return this.#value ?? this.attrs.get('value') ?? '';
    return this.#value ?? (this.kids[0] as Node).value;
  }
  /** A select takes only a value it has an option for; another one chooses nothing, as in a browser. */
  set value(v: string) {
    this.#value = this.tag !== 'select' || this.kids.some((o) => (o as Node).value === v) ? v : '';
  }
  get disabled() {
    return this.attrs.has('disabled');
  }
  get textContent(): string {
    return this.kids.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.kids = [v];
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  append(x: Node | string) {
    this.kids.push(x);
  }
  addEventListener(type: string, fn: (e: object) => void) {
    this.on.set(type, [...(this.on.get(type) ?? []), fn]);
  }
  fire(type: string) {
    for (const fn of this.on.get(type) ?? []) fn({ target: this, preventDefault() {} });
  }
  find(hit: (n: Node) => boolean): Node | null {
    if (hit(this)) return this;
    for (const c of this.kids) {
      const n = typeof c === 'string' ? null : c.find(hit);
      if (n) return n;
    }
    return null;
  }
}

/** board/clients.js clientField with no other client installed (the choice itself is in boardClients.test.ts). */
const clientField = () => ({ field: Object.assign(new Node('div'), { style: { setProperty() {} } }), explain() {}, value: () => '' });

describe('the Edit form takes model and effort (lib/queueTaskEdit.js)', () => {
  it('a name and a level are taken trimmed; an empty value removes the choice', () => {
    expect(TE.editFields({ model: ' opus ', effort: 'High' })).toEqual({ error: [], field: { model: 'opus', effort: 'high' } });
    expect(TE.editFields({ model: '', effort: '' })).toEqual({ error: [], field: { model: null, effort: null } });
  });

  it('an effort outside low, medium, high, max is refused with the four values; a name with spaces is refused', () => {
    expect(TE.editFields({ effort: 'huge' }).error).toEqual(['effort must be one of low, medium, high, max']);
    expect(TE.editFields({ model: 'my model' }).error[0]).toMatch(/^model must be 1 to 120 characters/);
  });

  it('editPlan returns only what changed, and refuses a started task', () => {
    const queue = { tasks: [task('A', { model: 'opus' }), task('R', { status: 'running' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { model: 'opus', effort: 'max' })).toEqual({ error: [], field: { effort: 'max' } });
    expect(TE.editPlan(queue, 'A', { model: '' })).toEqual({ error: [], field: { model: null } });
    expect(TE.editPlan(queue, 'A', { effort: '' }).error).toEqual(['nothing changed']);
    expect(TE.editPlan(queue, 'R', { model: 'opus' }).error[0]).toMatch(/only waiting and proposed/);
  });
});

describe('the open card says what the task will run with and where it comes from (GET /api/task)', () => {
  const byClass = { models: { byClass: { K: 'sonnet' }, effortByClass: { K: 'low' } } };
  it.each([
    ['task', { model: 'opus', effort: 'max' }, byClass, 'Model opus (task), effort max (task).'],
    ['task type', {}, byClass, 'Model sonnet (task type), effort low (task type).'],
    ['default', {}, {}, "Model: the agent's own (default), effort medium (default)."],
    ['a mix', { effort: 'high' }, byClass, 'Model sonnet (task type), effort high (task).'],
    ['the default of the agent, set in models.track', {}, { models: { track: 'haiku' } }, 'Model haiku (default), effort medium (default).'],
  ])('from %s', (_name, own, config, text) => {
    expect(openCard(task('A', own), config).run.text).toBe(text);
  });

  it('a name Claude Code does not take is said to be unused, so the card never disagrees with the start line', () => {
    const d = openCard(task('A', { model: 'gpt-5' }), byClass);
    expect(d.run.text).toBe("Model: the agent's own (default), effort low (task type). This client does not take gpt-5 (task).");
    expect(d.run.model).toBe('gpt-5');
  });

  it('a client whose start command sets neither is said to be so, and gets no Claude names to pick from', () => {
    const d = openCard(task('A', { model: 'gpt-5', client: 'codex', class: 'U' }));
    expect(d.run.text).toBe('Model gpt-5 (task), effort medium (default). The start command of this client sets neither.');
    expect(d.run.models).toEqual([]);
  });

  it('a launch command of the project, or of the client, gets the model as it is', () => {
    const launch = ['node', 'run.mjs'];
    const said = 'Model gpt-5 (task), effort medium (default).';
    expect(openCard(task('A', { model: 'gpt-5' }), { tracks: { launch } }).run.text).toBe(said);
    const codex = task('A', { model: 'gpt-5', client: 'codex', class: 'U' });
    expect(openCard(codex, { clients: { codex: { autoLaunch: true, launch } } }).run.text).toBe(said);
    expect(openCard(codex, { tracks: { launch } }).run.text).toMatch(/sets neither/); // run by hand: autoLaunch is off
  });

  it('a task that is not waiting or proposed gets none', () => {
    expect(openCard(task('A', { status: 'running', branch: 'queue/A', started: '2026-12-01T10:00:00.000Z' })).run).toBeNull();
  });

  it('the model and the agent in the text are those the start line prints, for every choice and class', () => {
    for (const models of [{}, { track: 'haiku', 'track-d': 'sonnet' }, { byClass: { K: 'sonnet', D: 'pro' } }])
      for (const cls of ['K', 'D'])
        for (const model of [undefined, 'opus', 'gpt-5']) {
          const t = task('A', { class: cls, ...(model ? { model } : {}) });
          const { run } = openCard(t, { models });
          const r = MR.resolveTaskRouting(t, models);
          const line = CL.clientFor('claude').startLine(MD.missionDescriptor(t, { client: 'claude', promptFile: 'p.md', ...r }));
          const printed = / model=(\S+)/.exec(line)?.[1] ?? null;
          expect(/^Model (\S+) \(/.exec(run.text)?.[1] ?? null, `${cls} ${model} ${JSON.stringify(models)}: ${line}`).toBe(printed);
        }
  });

  it('a proposed task gets the line too', () => {
    expect(openCard(task('A', { status: 'proposed', model: 'opus' })).run.text).toBe('Model opus (task), effort medium (default).');
  });
});

describe('the value of --model and --effort (lib/queueTaskEdit.js flagText)', () => {
  it('is trimmed; no value, an empty one and the next flag all count as empty', () => {
    expect([' opus ', '', undefined, '--effort'].map(TE.flagText)).toEqual(['opus', '', '', '']);
  });
});

describe('the Edit form on the board (board/edit.js)', () => {
  /** edit.js as the page runs it, on this document, with what it takes from the other board scripts. */
  function board(k: any, details: any) {
    const sent: any[] = [];
    const core = source('core.js');
    const at = core.indexOf('function el(');
    const t: any = { taskForm: { id: k.id, mode: 'edit', values: {} }, selected: k.id, perId: new Map([[k.id, { k }]]), details: new Map() };
    if (details) t.details.set(k.id, details);
    const page = new Function(
      'document', 't', 'panel', 'drawPanel', 'api', 'busyButton', 'undoToast', 'message', 'update', 'cliChip', 'clientField', 'typeField',
      `let lastButton = null;\nconst detailsAsked = new Map(), getDetails = () => {};\n${core.slice(at, core.indexOf('\n}\n', at) + 3)}\n${source('edit.js')}\nreturn { taskEditActions, taskFormDirty };`,
    )(
      { createElement: (tag: string) => new Node(tag) }, t, null, () => {}, async (_p: string, body: any) => (sent.push(body), { ok: true }), () => () => {}, () => {}, () => {},
      async () => {}, (s: string) => s, clientField, () => null,
    );
    let body = new Node('body');
    const draw = () => {
      body = new Node('body');
      for (const x of [page.taskEditActions(k)].flat()) if (x) body.append(x);
    };
    draw();
    const select = (id: string) => body.find((n) => n.attrs.get('id') === id)!;
    const pick = (id: string, value: string) => {
      select(id).value = value;
      select(id).fire('change');
    };
    const form = () => body.find((n) => n.tag === 'form');
    return {
      sent, draw, pick, select, form, save: () => form()!.fire('submit'), dirty: () => page.taskFormDirty(),
      text: () => body.textContent, names: (id: string) => select(id).kids.map((o) => (o as Node).textContent),
    };
  }
  const card = (own: object = {}) => ({ id: 'A', status: 'waiting', class: 'K', value: 5, content_min: 90, ...own });
  const details = (run: object) => ({
    mission: { text: 'Do it.' }, description: null,
    run: { model: null, effort: null, models: ['opus', 'sonnet'], efforts: ['low', 'medium', 'high', 'max'], text: '', ...run },
  });

  it('Model and Effort have Default as the first choice, and it is chosen when the task sets none', () => {
    const b = board(card(), details({}));
    expect(b.names('edit-model')).toEqual(['Default', 'opus', 'sonnet']);
    expect(b.names('edit-effort')).toEqual(['Default', 'low', 'medium', 'high', 'max']);
    expect([b.select('edit-model').value, b.select('edit-effort').value]).toEqual(['', '']);
    expect(b.dirty()).toBe(false);
  });

  it('saves only the one that changed; Default sends an empty value, which removes it', () => {
    const b = board(card(), details({ model: 'opus', effort: 'low' }));
    b.pick('edit-effort', '');
    expect(b.dirty()).toBe(true);
    b.draw(); // a redraw (polling) keeps the choice
    expect(b.select('edit-effort').value).toBe('');
    b.save();
    expect(b.sent[0].form).toEqual({ effort: '' });
  });

  it('a value, size or class the CLI set while the form was open is not put back; only what the owner changed is sent', async () => {
    const saved = () => new Promise((done) => setTimeout(done, 0)); // saves of one card are sent one at a time
    const k = card();
    const b = board(k, details({}));
    const type = (id: string, value: string) => {
      b.select(id).value = value;
      b.select(id).fire('input');
    };
    type('edit-description', 'Mine');
    Object.assign(k, { value: 9, content_min: 30, class: 'U' }); // a poll, while the form keeps what it was drawn with
    b.save();
    expect(b.sent[0].form).toEqual({ description: 'Mine' });
    await saved();
    // A changed field is sent; one put back to what it was is not, and then the form has nothing unsaved.
    type('edit-value', '7');
    type('edit-content', '40');
    b.pick('edit-class', 'D');
    b.save();
    expect(b.sent[1].form).toEqual({ value: '7', content_min: '40', class: 'D', description: 'Mine' });
    await saved();
    type('edit-value', '5');
    type('edit-content', '90');
    b.pick('edit-class', 'K');
    type('edit-description', '');
    b.save();
    expect(b.sent[2].form).toEqual({});
  });

  it("another client's model name is shown as chosen and is kept when the form is saved without touching it", () => {
    const b = board(card(), details({ model: 'gpt-5' }));
    expect(b.names('edit-model')).toEqual(['Default', 'opus', 'sonnet', 'gpt-5']);
    expect(b.select('edit-model').value).toBe('gpt-5');
    b.save();
    expect(b.sent[0].form).toEqual({});
    const queue = { tasks: [task('A', { model: 'gpt-5' })], projects: {} };
    expect(TE.editPlan(queue, 'A', { ...b.sent[0].form, value: '7' })).toEqual({ error: [], field: { value: 7 } });
  });

  it('both wait, disabled, until the task is fetched, and then send nothing', () => {
    const b = board(card(), null);
    expect([b.select('edit-model').disabled, b.select('edit-effort').disabled]).toEqual([true, true]);
    b.save();
    expect(b.sent[0].form).toEqual({});
  });

  it('a started task gets the CLI line and no form, as before', () => {
    const b = board(card({ status: 'running' }), details({}));
    expect(b.form()).toBeNull();
    expect(b.text()).toContain('An agent or a person may be working on this task');
  });
});

describe('the open card follows the task (board/panel.js, api.js and edit.js together)', () => {
  /** One top-level function of a board script, as it stands there. */
  const fn = (text: string, name: string) => {
    const at = text.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    return text.slice(at, text.indexOf('\n}\n', at) + 3);
  };
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0));
  };
  /** The parts of the page these tests are not about: they draw and answer nothing. */
  const QUIET = [
    'applyFeatures', 'drawLogo', 'drawUpdateBanner', 'drawDemoBanner', 'landingView', 'tlHeld', 'getCloudQueue', 'getTimeline', 'drawFilter',
    'drawWaitingButton', 'drawDecisionsTab', 'drawChecksTab', 'routeFirstState', 'drawStale', 'drawStatus', 'markable', 'closePanel', 'project',
    'missionSummary', 'placementFacts', 'list2', 'areaTitle', 'cloudFacts', 'discussionSection', 'historySection', 'xreviewFold', 'xreviewSection', 'blockersSection',
    'splitFacts', 'panelMeta', 'toggletip', 'icon', 'missionFold', 'showPanel', 'selectChain', 'syncRoute', 'undoToast', 'message', 'cliChip',
    'typeField',
  ];

  /**
   * The page with one card on a stand-in server: the board's own openPanel, getDetails, drawPanel, update and taskWrite.
   * `server` is what the next answers say; a write puts the form on the task and gives a new state version.
   */
  function page() {
    const server = {
      version: 'v1',
      run: { model: null as string | null, effort: null as string | null },
      branch: undefined as { name: string; exists: boolean; commits: number | null } | undefined,
      down: false,
      stateDown: false,
      hold: null as Promise<void> | null,
    };
    const fetched: string[] = [];
    const sent: any[] = [];
    const answer = () => ({
      mission: { text: 'Do it.' }, description: null, branch: server.branch,
      run: { ...server.run, models: ['opus', 'sonnet'], efforts: ['low', 'medium', 'high', 'max'], text: `Model ${server.run.model}, effort ${server.run.effort}` },
    });
    const api = async (url: string, body: any) => {
      if (url === '/api/task-edit') {
        sent.push(body.form);
        for (const k of ['model', 'effort'] as const) if (k in body.form) server.run[k] = body.form[k] || null;
        server.version += '+';
        return { ok: true };
      }
      fetched.push(url);
      const now = answer(); // what the server read when the call came in
      const { down, hold } = server;
      await hold;
      if (down) throw new Error('no answer');
      return now;
    };
    const k = {
      id: 'A', title: 'Task A', status: 'waiting', class: 'K', value: 5, content_min: 90, depends_on: [], owned_files: [], owner_db: [], remarks: [],
    };
    const stateAnswer = async (_api: unknown, have: any, q: string) => {
      if (server.stateDown) throw new Error('no state');
      return q && have.version === server.version ? { unchanged: true } : { version: server.version, data: { columns: { queue: [k] } } };
    };
    const doc = { createElement: (tag: string) => new Node(tag), activeElement: null as Node | null };
    const panel: any = new Node('aside');
    panel.contains = (n: Node | null) => Boolean(n && panel.find((x: Node) => x === n));
    panel.replaceChildren = (...kids: Node[]) => (panel.kids = kids);
    panel.querySelector = () => null;
    panel.querySelectorAll = () => [];
    const t: any = { key: 'k', version: null, data: null, view: 'flat', selected: null, taskForm: null, marked: new Set(), perId: new Map(), details: new Map() };
    const given: Record<string, unknown> = {
      document: doc, t, panel, api, stateAnswer, window: { QueueA11y: { errorKind: () => null } }, store: { setItem() {} }, busyButton: () => () => {}, clientField,
      ...Object.fromEntries(QUIET.map((name) => [name, () => null])),
    };
    const [core, panelJs, apiJs] = ['core.js', 'panel.js', 'api.js'].map(source);
    const board = new Function(
      ...Object.keys(given),
      `let lastButton = null, drag = null, boosted = null, fetching = false, forceAfter = false, panelDetailsOpen = false;
      const PANEL_DETAILS_STORAGE = '', detailsAsked = new Map();
      const draw = () => { if (t.selected && t.view === 'flat') drawPanel(); };
      const actionsFor = (k) => ({ row: el('div', null, taskEditActions(k)), active: null });
      ${fn(core, 'el')}\n${['openPanel', 'getDetails', 'facts', 'drawPanel'].map((n) => fn(panelJs, n)).join('\n')}
      ${['update', 'indexes'].map((n) => fn(apiJs, n)).join('\n')}\n${source('edit.js')}
      return { openPanel, update };`,
    )(...Object.values(given));
    const byId = (id: string) => panel.find((n: Node) => n.attrs.get('id') === id) as Node;
    return {
      server, fetched, sent, doc, t, byId,
      update: () => board.update().then(settle),
      open: () => (board.openPanel('A'), settle()),
      pressEdit: () => panel.find((n: Node) => n.tag === 'button' && n.textContent === 'Edit').fire('click'),
      set: (id: string, value: string) => {
        byId(id).value = value;
        byId(id).fire(byId(id).tag === 'select' ? 'change' : 'input');
      },
      save: () => (panel.find((n: Node) => n.tag === 'form').fire('submit'), settle()),
      /** All the text of the drawn card. */
      drawn: () => String(panel.textContent),
      /** The text next to "Runs with" in the drawn card, or null when the line is not there. */
      runsWith: () => {
        const list = panel.find((n: Node) => n.className === 'facts panel-finish')?.kids ?? [];
        const at = list.findIndex((n: Node) => n.textContent === 'Runs with');
        return at < 0 ? null : list[at + 1].textContent;
      },
    };
  }
  const opened = async () => {
    const p = page();
    await p.update();
    await p.open();
    return p;
  };

  it('opening a card fetches it once and draws "Runs with"; opening it again fetches it again', async () => {
    const p = await opened();
    expect(p.fetched).toEqual(['/api/task?id=A']);
    expect(p.runsWith()).toBe('Model null, effort null');
    p.server.run.model = 'haiku'; // a models.* setting changed: the state has the same version
    await p.open();
    expect(p.fetched).toHaveLength(2);
    expect(p.runsWith()).toBe('Model haiku, effort null');
  });

  it('the Branch line gives the commit count, or says "commits not counted" when git could not count', async () => {
    const p = page();
    p.server.branch = { name: 'queue/A', exists: true, commits: 2 };
    await p.update();
    await p.open();
    expect(p.drawn()).toContain('queue/A: 2 commit(s) ahead main');
    p.server.branch.commits = null;
    await p.open();
    expect(p.drawn()).toContain('queue/A: commits not counted');
    expect(p.drawn()).not.toContain('null commit');
  });

  it('after Save the open card has the new line, and the form opens with the saved choice', async () => {
    const p = await opened();
    p.pressEdit();
    p.set('edit-model', 'opus');
    await p.save();
    expect(p.sent).toEqual([{ model: 'opus' }]);
    expect(p.runsWith()).toBe('Model opus, effort null');
    p.pressEdit();
    expect([p.byId('edit-model').value, p.byId('edit-model').disabled]).toEqual(['opus', false]);
    expect(p.fetched).toHaveLength(2);
  });

  it('after Save in a view that does not redraw the card (Statistics), it is fetched too', async () => {
    const p = await opened();
    p.t.view = 'statistics';
    p.pressEdit();
    p.set('edit-effort', 'max');
    await p.save();
    expect(p.runsWith()).toBe('Model null, effort max');
  });

  it('a new state version fetches the open card once; an unchanged one, or no open card, fetches nothing', async () => {
    const p = await opened();
    await p.update();
    expect(p.fetched).toHaveLength(1);
    Object.assign(p.server, { version: 'v2', run: { model: 'sonnet', effort: null } }); // ravenseat edit A --model sonnet
    await p.update();
    await p.update();
    expect(p.fetched).toHaveLength(2);
    expect(p.runsWith()).toBe('Model sonnet, effort null');
    p.t.selected = null;
    p.server.version = 'v3';
    await p.update();
    expect(p.fetched).toHaveLength(2);
  });

  it('a new version keeps what the owner has typed and picked in the open form, and Save sends only that', async () => {
    const p = await opened();
    p.pressEdit();
    p.set('edit-effort', 'high');
    p.set('edit-description', 'Mine');
    Object.assign(p.server, { version: 'v2', run: { model: 'sonnet', effort: null } });
    await p.update();
    expect(['edit-model', 'edit-effort', 'edit-description'].map((id) => p.byId(id).value)).toEqual(['sonnet', 'high', 'Mine']);
    // While the owner writes in a field, the form is not drawn again at all.
    const field = p.byId('edit-description');
    p.doc.activeElement = Object.assign(field, { tagName: 'TEXTAREA' });
    Object.assign(p.server, { version: 'v3', run: { model: 'opus', effort: null } });
    await p.update();
    expect(p.byId('edit-description')).toBe(field);
    await p.save();
    expect(p.sent).toEqual([{ description: 'Mine', effort: 'high' }]);
    expect(p.server.run).toEqual({ model: 'opus', effort: 'high' });
  });

  it("a picked name that a new version takes off the list is still the form's choice", async () => {
    const p = await opened();
    p.server.run.model = 'gpt-5';
    await p.open();
    p.pressEdit();
    p.set('edit-model', 'opus');
    p.set('edit-model', 'gpt-5');
    Object.assign(p.server, { version: 'v2', run: { model: 'sonnet', effort: null } });
    await p.update();
    expect(p.byId('edit-model').value).toBe('gpt-5');
  });

  it('an answer from before the save that comes late is dropped', async () => {
    const p = await opened();
    let answerNow = () => {};
    p.server.hold = new Promise((done) => (answerNow = done));
    await p.open(); // asked before the save, answered after it
    p.server.hold = null;
    p.pressEdit();
    p.set('edit-model', 'opus');
    await p.save();
    answerNow();
    await settle();
    expect(p.runsWith()).toBe('Model opus, effort null');
  });

  // Without a new state version only taskWrite itself can drop the older fetch (detailsAsked.delete).
  it('the same when the state could not be fetched after the save: the card is asked for again', async () => {
    const p = await opened();
    let answerNow = () => {};
    p.server.hold = new Promise((done) => (answerNow = done));
    await p.open();
    Object.assign(p.server, { hold: null, stateDown: true });
    p.pressEdit();
    p.set('edit-model', 'opus');
    await p.save();
    answerNow();
    await settle();
    expect(p.fetched).toHaveLength(3);
    expect(p.runsWith()).toBe('Model opus, effort null');
  });

  it('details that arrive while a select in the form has focus do not draw it again (its open list would close)', async () => {
    const p = await opened();
    p.pressEdit();
    const field = p.byId('edit-model');
    p.doc.activeElement = Object.assign(field, { tagName: 'SELECT' });
    Object.assign(p.server, { version: 'v2', run: { model: 'sonnet', effort: null } });
    await p.update();
    expect(p.byId('edit-model')).toBe(field);
    p.doc.activeElement = null;
    p.server.version = 'v3';
    await p.update();
    expect(p.byId('edit-model').value).toBe('sonnet');
  });

  it('a fetch that fails keeps the card and the form as they were, and the next version asks again', async () => {
    const p = await opened();
    p.pressEdit();
    p.set('edit-model', 'opus');
    Object.assign(p.server, { version: 'v2', down: true });
    await p.update();
    expect(p.runsWith()).toBe('Model null, effort null');
    expect([p.byId('edit-model').value, p.byId('edit-model').disabled]).toEqual(['opus', false]);
    Object.assign(p.server, { version: 'v3', down: false, run: { model: null, effort: 'low' } });
    await p.update();
    expect(p.runsWith()).toBe('Model null, effort low');
  });
});
