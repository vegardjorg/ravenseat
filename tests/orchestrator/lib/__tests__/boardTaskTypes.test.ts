// =============================================================
// boardTaskTypes.test.ts: Settings > Task types on the board (board/taskTypes.js, api/settings.mjs saveType). The page's own
// scripts run on a stand-in for the page and save through the server's own handlers, into a config file in a temp folder.
// A reviewer made from a text, with the real approval, is in helperCustom.test.ts. The rules of a type are in taskTypes.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { planToTaskCall } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const [KK, TT, HELP, EDIT, TG] = ['queueConfig.js', 'taskTypes.js', 'queueHelpers.js', 'queueTaskEdit.js', 'typeTriggers.js'].map((f) => require(path.join(ORCH, 'lib', f)) as any);
/* eslint-enable @typescript-eslint/no-require-imports */
const source = (f: string) => fs.readFileSync(path.join(ORCH, 'queue-board', 'board', f), 'utf8').replace(/\r\n/g, '\n');
/** One top-level function of a board script, as text. */
const fnText = (f: string, name: string) => {
  const src = source(f);
  const from = src.indexOf(`\nfunction ${name}(`);
  return src.slice(from, src.indexOf('\n}\n', from) + 3);
};

const temps: string[] = [];
const envBefore = { QUEUE_CONFIG: process.env.QUEUE_CONFIG, QUEUE_ROOT: process.env.QUEUE_ROOT };
afterAll(() => {
  for (const [k, v] of Object.entries(envBefore)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  KK.config({ fresh: true });
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

/**
 * A stand-in for the page's elements, with only what el() in core.js and board/taskTypes.js use of them: a real page would
 * make this a file for the slow E2E pool. As in a browser, a select has the value of an option it offers, and a control
 * that is disabled or not on the page takes no focus.
 */
class Dom {
  attr: Record<string, string> = {}; kids: (Dom | string)[] = []; on: Record<string, ((e: any) => void)[]> = {};
  parent: Dom | null = null; style = { setProperty: () => {} }; checked = false; open = false; placeholder = '';
  private typed: string | null = null;
  constructor(readonly tag: string, readonly page: { active: Dom | null }) {}
  get tagName() { return this.tag.toUpperCase(); }
  get disabled() { return 'disabled' in this.attr; }
  get textContent(): string { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  set textContent(v: string) { this.kids = [String(v)]; }
  set className(v: string) { this.attr.class = v; }
  get value(): string {
    if (this.tag !== 'select') return this.typed ?? '';
    const options = this.all().filter((x) => x.tag === 'option');
    return (options.find((o) => o.attr.value === this.typed) ?? options.find((o) => 'selected' in o.attr) ?? options[0])?.attr.value ?? '';
  }
  set value(v: string) { this.typed = String(v); }
  setAttribute(k: string, v: string) { this.attr[k] = String(v); if (k === 'checked') this.checked = true; }
  getAttribute(k: string) { return this.attr[k] ?? null; }
  append(...kids: (Dom | string)[]) { for (const k of kids) { if (typeof k !== 'string') k.parent = this; this.kids.push(k); } }
  replaceChildren(...kids: Dom[]) { this.kids = []; this.append(...kids); }
  replaceWith(other: Dom) { const at = this.parent!.kids; other.parent = this.parent; at[at.indexOf(this)] = other; this.parent = null; }
  addEventListener(k: string, f: (e: any) => void) { (this.on[k] ??= []).push(f); }
  dispatchEvent(e: { type: string }) { void this.fire(e.type); }
  fire(k: string) { return Promise.all((this.on[k] ?? []).map((f) => f({ target: this, preventDefault: () => {} }))); }
  click() { if (this.disabled) throw new Error(`${this.textContent} is disabled`); if (this.attr.type === 'checkbox') { this.checked = !this.checked; void this.fire('change'); } return this.fire('click'); }
  focus() { if (!this.disabled) this.page.active = this; }
  all(): Dom[] { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  closest(tag: string): Dom | null { return this.tag === tag ? this : (this.parent?.closest(tag) ?? null); }
  get parentElement() { return this.parent; }
  querySelector(css: string) {
    const [, tag, key, value] = /^(\w*)(?:\[([\w-]+)(?:="(.*)")?\])?$/.exec(css)!;
    return this.all().find((x) => (!tag || x.tag === tag) && (!key || (key in x.attr && (value === undefined || x.attr[key] === value)))) ?? null;
  }
}

/** The section on a project with this config and these tasks: drawn, clicked and typed in as a person does. */
async function board(config: object, tasks: object[] = [], prepare: (root: string) => void = () => {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-types-')));
  temps.push(root);
  const file = path.join(root, 'queue.config.json');
  const FILE = path.join(root, 'queue.json');
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  fs.writeFileSync(FILE, JSON.stringify({ limits: {}, tasks, projects: {} }));
  Object.assign(process.env, { QUEUE_CONFIG: file, QUEUE_ROOT: root });
  prepare(root);
  KK.config({ fresh: true });

  const routes = settingRoutes({
    FILE, CONFIG: KK.config(), MAIN_TREE: root, clearQuick: () => {}, setup: () => ({ rules: [] }), tidySummary: () => ({}),
    json: (_r: unknown, status: number, body: any) => ({ status, body }),
  });
  const shown: { active: Dom | null } = { active: null };
  const panel = new Dom('main', shown);
  const document = {
    createElement: (tag: string) => new Dom(tag, shown),
    getElementById: (id: string) => panel.all().find((x) => x.attr.id === id) ?? null,
  };
  const t: any = { setting: null, data: {} };
  const said: string[] = [];
  const asked: string[] = [];
  const api = async (url: string, body: any) => {
    expect(url).toBe('/api/setting');
    const { status, answer } = await routes.setting(body, {
      no: (message: string) => ({ status: 400, answer: { ok: false, message } }),
      queueNow: () => JSON.parse(fs.readFileSync(FILE, 'utf8')),
      // The one command a test here comes to: `ravenseat types reset <name>`, which takes the change out of queue.json.
      run: async ([group, action, name]: string[]) => {
        expect([group, action]).toEqual(['types', 'reset']);
        const queue = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        delete queue.taskTypes[name];
        fs.writeFileSync(FILE, JSON.stringify(queue));
        return { status: 200, answer: { ok: true, message: 'Reset.' } };
      },
    });
    if (status !== 200) throw Object.assign(new Error(answer.message), { status, answer });
    return answer;
  };
  const page = {
    document, panel, t, api,
    demoOn: () => false, CLIENT_DEMO_TEXT: '', settingsShape: (x: unknown) => x, update: () => {},
    isOpen: () => false, rememberOpen: () => {},
    messageWithInfo: (m: string) => said.push(m),
    pluginDialog: async ({ body }: any) => asked.push(body.textContent),
    focusSetting: (id: string) => {
      const target = document.getElementById(id);
      for (let fold = target?.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
      target?.focus();
    },
    getSettings: async () => {
      const { status, body } = routes.getSettings({}, {}, new URL('http://localhost/api/settings'));
      expect(status, body.message).toBe(200);
      t.setting = body;
      panel.replaceChildren(scripts.typesSection(body));
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const scripts = new Function(...Object.keys(page), [fnText('core.js', 'el'), fnText('settings.js', 'foldable'), fnText('settings.js', 'localTime'), source('taskTypes.js'), 'return { typesSection, typeField };'].join('\n'))(...Object.values(page)) as any;
  await page.getSettings();

  const byId = (id: string) => document.getElementById(id)!;
  return {
    byId, said, asked, document, panel,
    text: () => fs.readFileSync(file, 'utf8'),
    saved: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    write: (c: object) => fs.writeFileSync(file, JSON.stringify(c)),
    /** Opens Settings again. */
    again: () => page.getSettings(),
    /** The pulse's look at the triggers at this time, on the same config and queue; gives its lines. */
    pulse: (now: number) => {
      const read = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
      const edit = (fn: any) => {
        const queue = read();
        const out = fn(queue);
        fs.writeFileSync(FILE, JSON.stringify(queue));
        return out;
      };
      return TG.tick({ folder: root, cfg: KK.config({ fresh: true }), queue: read(), edit, now }).lines;
    },
    tasks: () => JSON.parse(fs.readFileSync(FILE, 'utf8')).tasks,
    focus: () => shown.active?.attr.id,
    fill: (id: string, value: string) => {
      const c = byId(id);
      c.value = value;
      expect(c.value, id).toBe(value); // a choice list takes only what it offers
      void c.fire(c.tag === 'select' ? 'change' : 'input');
    },
    press: (label: string) => panel.querySelector(`button[aria-label="${label}"]`)!.click(),
    /** What Enter in a field of the form does. */
    submit: () => panel.querySelector('form[data-type-form]')!.fire('submit'),
    wrongAt: (id: string) => {
      const c = byId(id);
      const about = (c.getAttribute('aria-describedby') ?? '').split(' ').find((x: string) => x.endsWith('-wrong'));
      return c.getAttribute('aria-invalid') === 'true' && about ? byId(about).textContent : null;
    },
  };
}

describe('criterion 1: a type with two review steps on two providers is made on the board and used by a task', () => {
  it('from the form to the reviewers of a task, with the focus on the next thing to fill in', async () => {
    const b = await board({ baseBranch: 'dev' });
    b.byId('type-make').click();
    expect(b.focus()).toBe('type-new-name');
    b.fill('type-new-name', 'payments');
    b.fill('type-new-base', 'D+');
    expect(b.byId('type-new-name').value).toBe('payments'); // kept when the choice draws the form again
    b.fill('type-new-mission', 'Check currency rounding.');
    for (const [i, role, client, model] of [[0, 'reviewer', 'codex', ''], [1, 'reviewer-tests', 'opencode', 'acme/big']] as const) {
      b.byId('type-new-add-step').click();
      const at = `type-new-reviews[${i}]`;
      expect(b.focus()).toBe(`${at}.role`);
      b.fill(`${at}.role`, role);
      b.fill(`${at}.client`, client);
      if (model) b.fill(`${at}.model`, model);
      expect(b.byId(`${at}.client-help`).textContent).toMatch(/^The code goes to .+\.$/);
    }
    b.byId('type-new-reviews[1].blocks').click();
    await b.submit();

    const reviews = [{ role: 'reviewer', client: 'codex' }, { role: 'reviewer-tests', client: 'opencode', model: 'acme/big', blocks: false }];
    expect(b.saved()).toEqual({ baseBranch: 'dev', taskTypes: { payments: { base: 'D+', mission: 'Check currency rounding.', reviews } } });
    expect(b.said).toEqual(['Task type payments is saved in queue.config.json.']);
    expect(b.focus()).toBe('type-own-0-change');

    // The choice in Add task, and the task the server makes of it.
    const w: any = {};
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('window', source('addtask.js'))(w);
    const cfg = KK.config({ fresh: true });
    expect(TT.choices({ cfg, queue: {} })).toEqual([{ name: 'payments', label: 'payments', base: 'D+' }]);
    const { task } = planToTaskCall({ dry: true, ...w.QueueAddTask.body({ title: 'Round it', type: 'payments' }) });
    TT.settleType(task, { cfg, queue: {} });
    expect(task).toMatchObject({ type: 'payments', class: 'D+' });
    const rows = HELP.reviewersForTask(task, { config: cfg, queue: {} });
    expect(rows).toMatchObject([{ type: 'reviewer', client: 'codex' }, { type: 'reviewer-tests', client: 'opencode', model: 'acme/big', blocks: false }]);
    expect(TT.reviewRoutes(rows, { routes: undefined, cfg, hostId: 'claude' })).toMatchObject({ reviewer: { client: 'codex' }, 'reviewer-tests': { client: 'opencode', model: 'acme/big' } });
  });

  it('a type is changed, its steps are moved and removed, and what the form does not show stays', async () => {
    const [A, B] = [{ role: 'reviewer' }, { role: 'reviewer-docs', paths: ['docs/**'] }];
    const triggers = [{ on: 'merge' }];
    const b = await board({ taskTypes: { site: { $comment: 'ours', base: 'K', reviews: [A, B], triggers } } });
    b.press('Change site');
    b.press('Move step 2 up');
    expect(b.focus()).toBe('type-own-0-reviews[0].role');
    await b.submit();
    expect(b.saved().taskTypes.site).toEqual({ $comment: 'ours', base: 'K', reviews: [B, A], triggers });

    b.press('Change site');
    b.press('Remove step 2');
    b.press('Remove step 1');
    await b.submit();
    expect(b.saved().taskTypes.site).toEqual({ $comment: 'ours', base: 'K', triggers }); // the reviewers of the base again
  });
});

describe('the class in Edit when another type is chosen (board/edit.js, lib/queueTaskEdit.js)', () => {
  /** The Edit form on this task, saved after `picks`: the form that is sent, and what the server gives to `ravenseat edit`. */
  function edit(own: object, picks: [string, string][]) {
    const task = { id: 'A', title: 'A', status: 'waiting', value: 5, content_min: 30, domain: 'x', mission: 'Do it.', owned_files: ['a.js'], ...own };
    const shown: { active: Dom | null } = { active: null };
    const sent: any[] = [];
    const page = {
      document: { createElement: (tag: string) => new Dom(tag, shown) },
      t: { data: { taskTypes: [{ name: 'site', label: 'site', base: 'K' }, { name: 'pay', label: 'pay', base: 'D+' }] }, details: new Map() },
      Event: class { constructor(readonly type: string) {} },
      TASK_CLASSES: ['K', 'D', 'D+', 'U'], TASK_CLASS_NAMES: {}, escapeCloses: () => {}, closeTaskForm: () => {},
      clientField: () => ({ field: new Dom('div', shown), explain: () => {}, value: () => '' }),
      taskWrite: (body: any) => sent.push(body.form),
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const editForm = new Function(...Object.keys(page), [fnText('core.js', 'el'), source('taskTypes.js'), fnText('edit.js', 'editForm'), 'return editForm;'].join('\n'))(...Object.values(page)) as any;
    const form: Dom = editForm(task, { values: {} });
    const at = (id: string) => form.querySelector(`select[id="${id}"]`)!;
    for (const [id, value] of picks) {
      at(id).value = value;
      void at(id).fire('change');
    }
    const klass = at('edit-class').value;
    void form.fire('submit');
    return { klass, sent: sent[0], plan: EDIT.editPlan({ tasks: [task], projects: {} }, 'A', sent[0]) };
  }

  it('the class put back to what the task had is sent and kept, not replaced by the base of the type', () => {
    const r = edit({ class: 'D+' }, [['edit-type', 'site'], ['edit-class', 'D+']]);
    expect(r).toEqual({ klass: 'D+', sent: { type: 'site', class: 'D+' }, plan: { error: [], field: { type: 'site', class: 'D+' } } });
  });

  it('the class that is shown is the one that is sent with a new type; without a new type only a changed one is', () => {
    expect(edit({ class: 'D' }, [['edit-type', 'pay']]).plan.field).toEqual({ type: 'pay', class: 'D+' });
    expect(edit({ class: 'D', type: 'site' }, [['edit-type', '']]).sent).toEqual({ type: '' });
    expect(edit({ class: 'D' }, [['edit-class', 'K'], ['edit-class', 'D']]).sent).toEqual({});
  });

  it.each(['--x', 'A B'])('the type name %s is refused in a post to Edit and to Add task', (type) => {
    expect(EDIT.editFields({ type })).toEqual({ error: ['task type: the name of a type (Settings > Task types)'], field: {} });
    expect(planToTaskCall({ dry: true, plan: null, form: { id: 'A-1', title: 'A', type, domain: 'general', mission: 'Do it.', files: '' } }).error).toEqual(['Task type: the name of a type (Settings > Task types)']);
  });
});

describe('the review steps of a type and the reviewers of its base', () => {
  const at = (i: number, field: string) => `type-new-reviews[${i}].${field}`;
  const start = async (config: object = {}) => {
    const b = await board({ taskTypes: {}, ...config });
    b.byId('type-make').click();
    b.fill('type-new-name', 'site');
    return b;
  };

  it('one reviewer twice is refused with what to do, and with a name on the second step both run', async () => {
    const b = await start();
    b.byId('type-new-add-step').click();
    b.byId('type-new-add-step').click();
    b.fill(at(0, 'role'), 'reviewer');
    b.fill(at(1, 'role'), 'reviewer');
    b.fill(at(1, 'client'), 'codex');
    await b.submit();
    expect(b.wrongAt(at(1, 'role'))).toBe('Reviews[1].role is the same reviewer as step 1: to run it twice, give this step a name.');
    b.fill(at(1, 'name'), 'second');
    await b.submit();
    expect(b.saved().taskTypes.site.reviews).toEqual([{ role: 'reviewer' }, { role: 'reviewer', client: 'codex', name: 'second' }]);
    const cfg = KK.config({ fresh: true });
    expect(HELP.reviewersForTask({ id: 'A', class: 'D', type: 'site' }, { config: cfg, queue: {} })).toMatchObject([{ type: 'reviewer' }, { type: 'reviewer', name: 'second', client: 'codex' }]);
  });

  it('the form offers a shipped reviewer that the project has taken off its lists, and names no reviewer the steps cannot use', async () => {
    const reviewers = { K: ['reviewer'], D: ['reviewer'], 'D+': ['reviewer'], U: [] };
    const b = await start({ reviewers });
    b.byId('type-new-add-step').click();
    const offered = b.byId(at(0, 'role')).all().map((o) => o.attr.value);
    const known: string[] = HELP.knownReviewers(KK.config({ fresh: true }), {});
    expect(offered).toContain('reviewer-security');
    expect(offered.filter((x) => !known.includes(x))).toEqual([]);
  });

  it('says which reviewers of the base the steps replace, and which of them are not among the steps', async () => {
    const b = await start({ reviewers: { D: ['reviewer', 'reviewer-security'] } });
    expect(b.document.getElementById('type-new-replaced')).toBeNull();
    b.byId('type-new-add-step').click();
    b.fill(at(0, 'role'), 'reviewer');
    expect(b.byId('type-new-replaced').textContent).toBe('Your steps replace the reviewers of D: reviewer, reviewer-security. Not among your steps: reviewer-security.');
    b.byId('type-new-add-step').click();
    b.fill(at(1, 'role'), 'reviewer-security');
    expect(b.byId('type-new-replaced').textContent).toBe('Your steps replace the reviewers of D: reviewer, reviewer-security.');
  });
});

describe('a type that makes its own tasks (lib/typeTriggers.js)', () => {
  const HOUR = 3_600_000;
  const lines = (b: Awaited<ReturnType<typeof board>>, name: string) => b.panel.querySelector(`[data-type="${name}"]`)!.all().filter((x) => 'data-trigger' in x.attr).map((x) => x.textContent);

  it('from the form to the task: the start is kept as the yes, and the row says when it ran last and what it made', async () => {
    const b = await board({ taskTypes: {} });
    b.byId('type-make').click();
    b.fill('type-new-name', 'deps');
    b.fill('type-new-base', 'K');
    b.byId('type-new-add-trigger').click();
    expect(b.focus()).toBe('type-new-triggers[0].on');
    b.fill('type-new-triggers[0].paths', 'src/**\nlib/**');
    b.byId('type-new-add-trigger').click();
    b.fill('type-new-triggers[1].on', 'schedule');
    b.fill('type-new-triggers[1].every', 'weekly');
    b.fill('type-new-triggers[1].title', 'Look at the dependencies');
    b.fill('type-new-triggers[1].mission', 'Update what is old.');
    b.byId('type-new-triggers[1].start').click();
    await b.submit();
    expect(b.wrongAt('type-new-triggers[1].every')).toMatch(/12h or 7d/);
    expect(b.focus()).toBe('type-new-triggers[1].every');
    b.fill('type-new-triggers[1].every', '12h');
    await b.submit();
    const schedule = { on: 'schedule', every: '12h', title: 'Look at the dependencies', mission: 'Update what is old.', start: true };
    expect(b.saved().taskTypes.deps).toEqual({ base: 'K', triggers: [{ on: 'merge', paths: ['src/**', 'lib/**'] }, schedule] });
    expect(lines(b, 'deps')).toEqual([
      'Makes a task after a merge that changed src/**, lib/**. It is a proposal. It has made none yet.',
      'Makes a task every 12h. It starts by itself. It has made none yet.',
    ]);

    const now = Date.now();
    expect(b.pulse(now)).toEqual([]);
    expect(b.pulse(now + 13 * HOUR)).toEqual(['TRIGGER deps: made DEPS-AUTO-1 on its schedule, every 12h, approved, as you set for this type.']);
    expect(b.tasks()).toMatchObject([{ id: 'DEPS-AUTO-1', title: 'Look at the dependencies', status: 'waiting' }]);
    await b.again();
    expect(lines(b, 'deps')[1]).toMatch(/^Makes a task every 12h\. It starts by itself\. Last: \d{4}-\d\d-\d\d \d\d:\d\d, DEPS-AUTO-1, still open\.$/);
  });

  it('a start that was written in the file is shown as a proposal, and Change and Save is the yes to it', async () => {
    const b = await board({ taskTypes: { deps: { base: 'K', triggers: [{ on: 'schedule', every: '7d', start: true }] } } });
    expect(lines(b, 'deps')).toEqual(['Makes a task every 7d. It is a proposal: that it starts by itself was not saved here. Choose Change and Save to say yes to that. It has made none yet.']);
    b.press('Change deps');
    await b.submit();
    expect(lines(b, 'deps')).toEqual(['Makes a task every 7d. It starts by itself. It has made none yet.']);

    b.press('Change deps');
    b.press('Remove trigger 1');
    expect(b.focus()).toBe('type-own-0-add-trigger');
    await b.submit();
    expect(b.saved().taskTypes.deps).toEqual({ base: 'K' });
    expect(lines(b, 'deps')).toEqual([]);
  });
});

describe('a type that a plugin brings', () => {
  const hooks = { 'no-event': [{ cmd: ['node', '.ravenseat/hooks/mine/index.mjs'] }] };
  /** The plugin mine, with the type payments. */
  const plugin = (root: string) => {
    const dir = path.join(root, '.ravenseat', 'hooks', 'mine');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
    const types = { payments: { base: 'D+', build: { client: 'codex' }, reviews: [{ role: 'reviewer' }] } };
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: [], needs: ['types'], types }));
  };

  it('Take it away puts the focus on its on and off button: it has no Change button', async () => {
    const b = await board({ hooks }, [], (root) => {
      plugin(root);
      fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify({ limits: {}, tasks: [], projects: {}, taskTypes: { payments: { effort: 'high' } } }));
    });
    await b.press('Take away what queue.json sets for payments');
    expect(b.panel.querySelector('button[aria-label="Take away what queue.json sets for payments"]')).toBeNull();
    expect(b.focus()).toBe('type-own-0-onoff');
  });

  it('a type of your own with its name is used instead of it, and the save says so', async () => {
    const b = await board({ hooks }, [], plugin);
    b.byId('type-make').click();
    b.fill('type-new-name', 'payments');
    await b.submit();
    expect(b.saved().taskTypes).toEqual({ payments: { base: 'D' } });
    expect(b.said).toEqual(['Task type payments is saved in queue.config.json. It is used instead of the one from the plugin mine.']);
  });

  it('is in the list with the name of the plugin, and can be copied and turned off but not changed or deleted', async () => {
    const b = await board({ hooks }, [], plugin);
    const row = b.panel.querySelector('[data-type="payments"]')!;
    expect(row.textContent).toContain('From the plugin mine');
    expect(row.textContent).toMatch(/on top of D\+ · built by Codex.*, code goes to OpenAI/);
    expect(row.all().filter((x) => x.tag === 'button').map((x) => x.textContent)).toEqual(['Copy', 'Turn off']);
    b.press('Copy payments');
    await b.submit();
    expect(b.saved().taskTypes).toEqual({ 'payments-copy': { base: 'D+', build: { client: 'codex' }, reviews: [{ role: 'reviewer' }] } });
  });
});

describe('criterion 5: a refused value is shown at its field and nothing is saved', () => {
  it.each([
    ['type-new-name', 'My Type', /^The name must be 1 to 40 lower case letters/],
    ['type-new-build.effort', 'enormous', /^Build\.effort/],
    ['type-new-reviews[0].name', 'Second Look', /^(The field r|R)eviews\[0\]\.name/],
    ['type-new-reviews[1].role', 'reviewer', /^Reviews\[1\]\.role is the same reviewer as step 1/],
    ['type-new-reviews[1].name', 'reviewer-docs', /^The name reviewer-docs is also a reviewer: give this step another name\.$/],
    ['type-new-reviews[1].name', 'second', /^Two steps have the name second: give this step another name\.$/],
  ])('%s', async (id, value, why) => {
    const b = await board({ taskTypes: {} });
    const before = b.text();
    b.byId('type-make').click();
    b.fill('type-new-name', 'site');
    b.byId('type-new-add-step').click();
    b.byId('type-new-add-step').click();
    if (id === 'type-new-reviews[1].role' || value === 'second') b.fill(id.replace('[1]', '[0]'), value);
    // An effort outside the list is one the list does not offer, as from an older config.
    if (id.endsWith('effort')) {
      const option = b.document.createElement('option');
      option.setAttribute('value', value);
      b.byId(id).append(option);
    }
    b.fill(id, value);
    await b.submit();
    expect(b.wrongAt(id)).toMatch(why);
    expect(b.focus()).toBe(id);
    expect(b.byId(id).value).toBe(value); // what was typed is still there
    expect(b.text()).toBe(before);
    expect(b.said).toEqual([]);
  });
});

describe('two people, and a type that is deleted', () => {
  it('the later save is told that the type changed, and does not write over it', async () => {
    const b = await board({ taskTypes: { site: { base: 'K' } } });
    b.press('Change site');
    b.fill('type-own-0-mission', 'Mine.');
    b.write({ taskTypes: { site: { base: 'K', mission: 'Theirs.' } } });
    await b.submit();
    expect(b.saved().taskTypes.site.mission).toBe('Theirs.');
    expect(b.byId('type-own-0-said').textContent).toMatch(/^site was changed since you opened it\. Nothing was saved: .* choose "Discard changes" /);
    expect(b.byId('type-own-0-mission').value).toBe('Mine.');
    // What the text says to do works: the form then opens with what is there now, and a save is taken.
    await b.press('Discard the changes to site');
    b.press('Change site');
    expect(b.byId('type-own-0-mission').value).toBe('Theirs.');
    b.fill('type-own-0-mission', 'Both.');
    await b.submit();
    expect(b.saved().taskTypes.site.mission).toBe('Both.');
  });

  it('a delete of a type that changed is refused too, and says to open Settings again: no form is open then', async () => {
    const b = await board({ taskTypes: { site: { base: 'K' } } });
    b.write({ taskTypes: { site: { base: 'K', mission: 'Theirs.' } } });
    await b.press('Delete site');
    expect(b.saved().taskTypes.site.mission).toBe('Theirs.');
    expect(b.panel.querySelector('[data-type="site"]')!.textContent).toMatch(/Nothing was deleted: open Settings again/);
  });

  it('a new type never replaces one that is there', async () => {
    const b = await board({ taskTypes: { site: { base: 'K' } } });
    b.byId('type-make').click();
    b.fill('type-new-name', 'site');
    await b.submit();
    expect(b.wrongAt('type-new-name')).toMatch(/^There is a type site already.*[^.]\.$/);
    expect(b.saved()).toEqual({ taskTypes: { site: { base: 'K' } } });
  });

  it('deleting says how many open tasks use it and what they run as', async () => {
    const task = (id: string, status: string) => ({ id, title: id, status, class: 'K', type: 'site', domain: 'x', owned_files: [] });
    const b = await board({ baseBranch: 'dev', taskTypes: { site: { base: 'K' } } }, [task('A', 'waiting'), task('B', 'waiting'), task('C', 'done')]);
    await b.press('Delete site');
    expect(b.asked).toEqual(['2 open tasks use it. They stay in the queue and run as the base, K.']);
    expect(b.saved().taskTypes?.site).toBeUndefined();
    expect(b.saved().baseBranch).toBe('dev');
  });

  it('a type with a fault is listed with the fault, and can be opened and put right', async () => {
    const b = await board({ taskTypes: { site: { base: 'X' }, 'Bad Name': 5 } });
    expect(b.panel.querySelector('[data-type="site"]')!.textContent).toContain('base is "X", not one of K, U, D, D+');
    expect(b.panel.textContent).toContain('the name must be 1 to 40 lower case letters, digits and dashes');
    b.press('Change site');
    b.fill('type-own-0-base', 'D');
    await b.submit();
    expect(b.saved().taskTypes.site).toEqual({ base: 'D' });
  });
});
