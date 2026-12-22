// =============================================================
// modelBoardSimple.test.ts: the Models card in the board's Settings (MODEL-BOARD-SIMPLE-1).
//   - lib/modelPresets.js: the three choices as a table, what each would change, which one is on, the plain words,
//   - board/settings.js modelsSection: the card, drawn with the board's own el on a small stand-in document (Node below);
//     its saves run through the Thinking card's apply and undo (board/statistics.js) and the settings' own parse and
//     write (lib/settingsView.js) on a config text in memory,
//   - api/settings.mjs: GET /api/settings sends the card's data, and a long model name passes POST /api/setting,
//   - which one wins when a class and an agent both have a model (the Claude start line).
// No server and no child process.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const MP = require('../../../../plugin/scripts/orchestrator/lib/modelPresets.js') as any;
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const BOARD = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = (f: string) => readFileSync(join(BOARD, f), 'utf8');
const SETTINGS = source('settings.js');
const STATS = source('statistics.js');

/** One top-level function or const of a board script, up to the next top-level declaration. */
function part(text: string, name: string): string {
  const start = text.search(new RegExp(`^(?:(?:async )?function ${name}\\(|const ${name} =)`, 'm'));
  if (start < 0) throw new Error(`not found: ${name}`);
  const rest = text.slice(start + 1);
  const end = rest.search(/^(?:async )?function |^const |^let |^\/\*\*|^\/\/ /m);
  return end < 0 ? text.slice(start) : text.slice(start, start + 1 + end);
}

const CARD = ['modelsUsed', 'modelsWhat','modelsRefused', 'modelsUndoable', 'modelsAdjusted', 'modelsRow', 'modelsSection', 'foldable', 'openKey', 'isOpen', 'rememberOpen'];
const CODE = [
  part(source('core.js'), 'el'),
  ...['thinkingApply', 'thinkingUndo'].map((n) => part(STATS, n)),
  'let modelsRun = null;',
  ...CARD.map((n) => part(SETTINGS, n)),
  'return modelsSection;',
].join('\n');

/** One element of the stand-in document: what the card and these tests use of a real one, no more. */
class Node {
  tagName: string;
  parentElement: Node | null = null;
  childNodes: (Node | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, () => unknown][] = [];
  checked = false;
  disabled = false;
  open = false;
  #value: string | null = null;
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get children() {
    return this.childNodes.filter((c): c is Node => c instanceof Node);
  }
  get id() {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(v);
  }
  /** A select's value is its chosen option's, and only a value it has an option for can be chosen, as in a browser. */
  get value(): string {
    if (this.tagName !== 'SELECT') return this.#value ?? this.attrs.get('value') ?? '';
    const options = this.children;
    return this.#value ?? (options.find((x) => x.attrs.has('selected')) ?? options[0]).value;
  }
  set value(v: string) {
    if (this.tagName === 'SELECT' && !this.children.some((x) => x.value === v)) throw new Error(`no option ${v}`);
    this.#value = v;
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
    if (k === 'checked') this.checked = true;
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (Node | string)[]) {
    for (const n of nodes) if (n instanceof Node) n.parentElement = this;
    this.childNodes.push(...nodes);
  }
  replaceChildren(...nodes: (Node | string)[]) {
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: () => unknown) {
    this.listeners.push([type, fn]);
  }
  fire(type: string) {
    if (!this.disabled) for (const [t, fn] of this.listeners) if (t === type) fn();
  }
  focus() {
    if (!this.disabled) document.activeElement = this;
  }
  all(): Node[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  /** One selector step: a tag, #id, .class, [attr], [attr="value"] and :checked. */
  is(step: string): boolean {
    return [...step.matchAll(/^[a-z]+|#[\w-]+|\.[\w-]+|\[([\w-]+)(?:="([^"]*)")?\]|:checked/g)].every(([s, name, value]) => {
      if (s[0] === '#') return this.id === s.slice(1);
      if (s[0] === '.') return (this.attrs.get('class') ?? '').split(' ').includes(s.slice(1));
      if (s[0] === '[') return value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value;
      return s === ':checked' ? this.checked : this.tagName === s.toUpperCase();
    });
  }
  /** `a b` and `a > b`, with commas between. */
  querySelectorAll(selector: string): Node[] {
    const hit = (n: Node | null, steps: string[]): boolean => {
      if (!n || !n.is(steps.at(-1)!)) return false;
      const before = steps.slice(0, -1);
      if (!before.length) return true;
      if (before.at(-1) === '>') return hit(n.parentElement, before.slice(0, -1));
      for (let p = n.parentElement; p; p = p.parentElement) if (hit(p, before)) return true;
      return false;
    };
    const lists = selector.split(',').map((s) => s.trim().split(/\s+/));
    return this.all().filter((n) => lists.some((steps) => hit(n, steps)));
  }
  querySelector(selector: string): Node | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const body = new Node('body');
const document = {
  body,
  activeElement: null as Node | null,
  createElement: (tag: string) => new Node(tag),
  getElementById: (id: string) => body.all().find((n) => n.id === id) ?? null,
  querySelector: (s: string) => body.querySelector(s),
  querySelectorAll: (s: string) => body.querySelectorAll(s),
};

// Every test has its own config file: the clients' dispatch reads models.<agent> from it.
let dir = '';
const env = process.env.QUEUE_CONFIG;
const useConfig = (own: object) => {
  writeFileSync(process.env.QUEUE_CONFIG!, JSON.stringify(own));
  require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').config({ fresh: true }); // eslint-disable-line @typescript-eslint/no-require-imports
  BASE.resetConfig();
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'models-card-'));
  process.env.QUEUE_CONFIG = join(dir, 'queue.config.json');
});
afterEach(() => {
  document.body.replaceChildren();
  if (env === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = env;
  BASE.resetConfig();
  rmSync(dir, { recursive: true, force: true });
});

/** The client's own dispatch, as api/settings.mjs passes it. */
const dispatch = (d: any) => CL.clientFor(d.client).dispatch(d);
const view = (models: object, o: { tasks?: object[]; host?: string } = {}) => {
  useConfig({ models });
  return MP.modelsView({ config: { models }, queue: { tasks: o.tasks ?? [] }, host: o.host ?? 'claude', defaultHost: 'claude', dispatch });
};
/** What a Claude Code task of a class starts with on these settings: the real routing, descriptor and dispatch. */
const started = (cls: string, models: object) => {
  useConfig({ models });
  const r = MR.resolveTaskRouting({ class: cls }, models);
  const task = { id: 'T1', title: 'T', domain: 'core', class: cls, mission: 'Work.' };
  const d = MD.missionDescriptor(task, { client: 'claude', promptFile: 'prompt-T1.md', model: r.model, effort: r.effort, explicitEffort: r.explicitEffort });
  const x = dispatch(d);
  return { agent: x.subagent_type.replace(/^[^:]+:/, ''), model: x.model };
};

/**
 * The card on a config held in memory: a write goes through the settings' parse and write, a reload draws it again.
 * `refuse(key, value, n)` true refuses write number n.
 */
function board(models: object, o: { tasks?: object[]; host?: string; refuse?: (key: string, value: string, n: number) => boolean } = {}) {
  let text = JSON.stringify({ models });
  const writes: string[] = [];
  const store = new Map<string, string>();
  // eslint-disable-next-line no-new-func
  const section = new Function('document', 'store', '$', 'toggletip', 'thinkingWrite', 'getSettings', CODE)(
    document,
    { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    (id: string) => document.getElementById(id),
    (id: string) => Object.assign(document.createElement('button'), { textContent: '?', id: `tip-${id}` }),
    () => { throw new Error('the test passes its own write'); },
    () => { throw new Error('the test passes its own reload'); },
  );
  const now = () => JSON.parse(text).models ?? {};
  const write = async (key: string, value: string) => {
    writes.push(`${key}=${value}`);
    if (o.refuse?.(key, value, writes.length)) throw new Error('The file is locked.');
    const p = SV.parseValue(R.rowFor(key), value);
    if ('error' in p) throw new Error(p.error);
    text = SV.setJsonText(text, SV.pathOf(key), p.value);
    return { ok: true };
  };
  const draw = async () => document.body.replaceChildren(section({ modelChoices: view(now(), o) }, { write, reload: draw }));
  void draw();
  return { now, writes, draw, set: (m: object) => (text = JSON.stringify({ models: m })) };
}

const all = (sel: string) => document.querySelectorAll(sel);
const words = (n: Node | null | undefined) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();
const radio = (id: string) => document.querySelector(`input[name="models-choice"][value="${id}"]`)!;
const pick = (id: string) => {
  for (const x of all('input[name="models-choice"]')) x.checked = x.value === id;
  radio(id).fire('change');
};
const button = (text: string) => all('button').find((b) => words(b) === text);
/** Clicks and waits until the run has drawn the card again (every write is a resolved promise). */
const click = async (text: string) => {
  const b = button(text);
  if (!b) throw new Error(`no button ${text}`);
  b.fire('click');
  await new Promise((r) => setTimeout(r, 0));
};
const marked = () => all('.badge').map((b) => words(b.parentElement?.querySelector('.models-row-title')));
const status = () => document.getElementById('models-status')!;
const field = (key: string) => document.querySelector(`[data-models="${key}"]`)!;

const SAVED = { byClass: { K: 'sonnet' }, effortByClass: { D: 'medium' } };
const BEST = { byClass: { K: 'opus', D: 'opus', 'D+': 'opus', U: 'opus' }, effortByClass: { K: 'high', U: 'high' } };
const lines = () => all('#models-preview li').map(words);

describe('a project with its own launch command (tracks.launch)', () => {
  const launched = (models: object) => {
    const config = { models, tracks: { launch: ['node', 'start.mjs'] } };
    useConfig(config);
    return MP.modelsView({ config, queue: { tasks: [] }, host: 'claude', defaultHost: 'claude', dispatch });
  };

  it('every effort level counts, since the command gets the model and the effort as they are', () => {
    expect(view({}).effortNote).not.toBeNull();
    const v = launched({ byClass: { K: 'sonnet' }, effortByClass: { K: 'low' } });
    expect(v.effortNote).toBeNull();
    expect(v.rows[0]).toMatchObject({ cls: 'K', starts: 'Your launch command gets model sonnet and effort low.', unknown: false });
    expect(launched({}).rows[0].starts).toMatch(/^Your launch command gets no model and effort \w+\.$/);
    // A change of effort alone is no idle change there.
    const best = launched({ byClass: { K: 'opus' } }).presets.find((p: any) => p.id === 'quality');
    expect(best.lines[0].text).toMatch(/^effort standard \(\w+\) to high$/);
  });
});

describe('the three choices (acceptance 1)', () => {
  it('Standard, Save tokens and Highest quality; the one the values are is checked and marked Now', () => {
    for (const [models, label] of [[{}, 'Standard'], [SAVED, 'Save tokens'], [BEST, 'Highest quality']] as const) {
      board(models);
      expect(all('.models-choice .models-row-title').map(words)).toEqual(['Standard', 'Save tokens', 'Highest quality']);
      expect(marked(), label).toEqual([label]);
      expect(all('input[name="models-choice"]').filter((x) => x.checked)).toHaveLength(1);
      expect(document.querySelector('.models-custom')).toBeNull();
    }
  });

  it('own values show as Custom, also an own model for critical tasks beside the Save tokens values; an agent model alone does not', () => {
    for (const models of [{ byClass: { K: 'haiku' } }, { ...SAVED, byClass: { K: 'sonnet', 'D+': 'haiku' } }, { effortByClass: { U: 'max' } }]) {
      board(models);
      expect(marked()).toEqual(['Custom']);
      expect(all('input[name="models-choice"]').some((x) => x.checked)).toBe(false);
    }
    board({ track: 'haiku', 'reviewer-docs': 'sonnet' });
    expect(marked()).toEqual(['Standard']);
  });

  it('is in the first tab, is found by the search, and nothing is drawn for a server without the data', () => {
    // eslint-disable-next-line no-new-func
    const tabs = new Function(`${part(SETTINGS, 'SETTINGS_TABS')}; return SETTINGS_TABS;`)();
    expect(tabs[0].parts[0]).toBe('models');
    expect(part(SETTINGS, 'OWN_PARTS')).toContain('models: { draw: (d) => modelsSection(d) }');
    expect(part(SETTINGS, 'SEARCH_SECTIONS')).toContain("part: 'models', id: 'setting-models'");
    // eslint-disable-next-line no-new-func
    expect(new Function(CODE)()({})).toBeNull();
  });
});

describe('a choice before and after it is saved (acceptance 2)', () => {
  it('shows what it changes per task type and saves nothing until Use; Cancel leaves everything', () => {
    const b = board({});
    pick('save');
    expect(lines()).toEqual([
      "Small task K: model the agent file's own to sonnet",
      "Normal task D: effort standard (high) to medium, agent track-d to track, model: each agent file's own",
      'Critical task D+: no change',
      'Investigation U: no change',
    ]);
    expect(b.writes).toEqual([]);
    button('Cancel')!.fire('click');
    expect(document.getElementById('models-preview')!.childNodes).toHaveLength(0);
    expect(radio('standard').checked).toBe(true);
    expect(document.activeElement).toBe(radio('standard'));
    expect(b.writes).toEqual([]);
  });

  it('Use writes the values and marks the choice; one Undo puts every old value back', async () => {
    const own = { track: 'opus', byClass: { K: 'haiku', D: { model: 'gpt-5', effort: 'low' } }, effortByClass: { 'D+': 'high' } };
    const b = board(own);
    const before = MP.classValues(own);
    pick('quality');
    await click('Use Highest quality');
    expect(MP.classValues(b.now())).toEqual(MP.classValues(BEST));
    expect(marked()).toEqual(['Highest quality']);
    expect(words(status())).toBe('Highest quality is on. New tasks use it.');
    expect(document.activeElement).toBe(document.getElementById('models-undo'));
    await click('Undo');
    expect(MP.classValues(b.now())).toEqual(before);
    expect(b.now().track).toBe('opus');
    expect(marked()).toEqual(['Custom']);
    expect(words(status())).toBe('Undone: the old values are back.');
    expect(button('Undo')).toBeUndefined();
  });

  it('a model that changes because the effort picks another agent is shown, and is the one the task then starts with', async () => {
    const agents = { track: 'sonnet', 'track-d': 'opus' };
    const b = board(agents);
    pick('save');
    expect(lines()[1]).toBe('Normal task D: effort standard (high) to medium, agent track-d to track, model opus to sonnet');
    expect(started('D', b.now())).toEqual({ agent: 'track-d', model: 'opus' });
    await click('Use Save tokens');
    expect(started('D', b.now())).toEqual({ agent: 'track', model: 'sonnet' });
    expect(words(all('.models-starts')[1])).toBe('Starts agent track with model sonnet.');
    // The other way round (a stronger models.track) and an own model that stays are shown too.
    board({ track: 'opus', 'track-d': 'sonnet' });
    pick('save');
    expect(lines()[1]).toContain('model sonnet to opus');
    board({ ...agents, byClass: { U: 'fable' }, effortByClass: { U: 'high' } });
    pick('standard');
    expect(lines()[3]).toBe('Investigation U: effort high to standard (medium), agent track-d to track, model fable to sonnet');
  });

  it('a setting without an effect is said to have none, and a name the client does not take is named', () => {
    board({ track: 'haiku', byClass: { K: 'gpt-5', U: 'haiku' }, effortByClass: { U: 'low', 'D+': 'max' } });
    pick('standard');
    expect(lines()).toEqual([
      'Small task K: model gpt-5 to standard (no effect here)',
      'Normal task D: no change',
      'Critical task D+: effort max to standard (high) (no effect here)',
      'Investigation U: model haiku to standard and effort low to standard (medium) (no effect here)',
    ]);
    pick('save');
    expect(lines()[0]).toBe('Small task K: model haiku (gpt-5 is set but not taken here) to sonnet');
  });

  it('after a choice is saved beside own values, the status says Custom as the card does', async () => {
    const b = board({ byClass: { 'D+': 'haiku' } });
    pick('save');
    await click('Use Save tokens');
    expect(b.now()).toEqual({ byClass: { 'D+': 'haiku', K: 'sonnet' }, effortByClass: { D: 'medium' } });
    expect(marked()).toEqual(['Custom']);
    expect(words(status())).toBe('The values of Save tokens are saved, and the choice is Custom, since you also have values of your own. New tasks use them.');
  });

  it('no Undo once one of the values has been changed since, so a newer value is never overwritten', async () => {
    const b = board({});
    pick('save');
    await click('Use Save tokens');
    expect(button('Undo')).toBeDefined();
    b.set({ ...SAVED, byClass: { K: 'haiku' } });
    await b.draw();
    expect(button('Undo')).toBeUndefined();
  });
});

describe('Adjust: a row per task type (acceptance 3)', () => {
  it('four rows in plain words with the class letter, each with Model and Effort', () => {
    board({ byClass: { D: 'opus' }, effortByClass: { K: 'low' } });
    const rows = all('.models-row');
    expect(rows.map((r) => words(r.querySelector('.models-row-title')))).toEqual(['Small task K', 'Normal task D', 'Critical task D+', 'Investigation U']);
    for (const r of rows) {
      expect([...r.querySelectorAll('label > .setting-meta')].map(words)).toEqual(['Model', 'Effort']);
      expect(r.querySelectorAll('select')).toHaveLength(2);
      expect(document.getElementById(r.getAttribute('aria-labelledby')!)).not.toBeNull();
    }
    expect(MP.CLASS_ROWS.map((x: any) => x.cls).sort()).toEqual([...MR.taskClasses()].sort());
    expect(field('models.byClass.D').value).toBe('opus');
    expect(field('models.effortByClass.K').value).toBe('low');
    expect(words(field('models.effortByClass.D'))).toContain('Standard (high)');
  });

  it('Save writes only the changed values, and Standard in a row removes its value', async () => {
    const b = board({ byClass: { D: 'opus' } });
    await click('Save');
    expect(words(status())).toBe('Nothing to save: no value is changed.');
    field('models.byClass.D').value = 'none';
    field('models.effortByClass.U').value = 'max';
    await click('Save');
    expect(b.writes).toEqual(['models.byClass.D=none', 'models.effortByClass.U=max']);
    expect(b.now()).toEqual({ effortByClass: { U: 'max' } });
    expect(words(status())).toBe('Saved: normal task model to standard, investigation effort to max. New tasks use it.');
    await click('Undo');
    expect(b.now()).toEqual({ byClass: { D: 'opus' } });
  });

  it('says which effort levels run the same, as the client\'s dispatch gives them', () => {
    const note = () => words(document.querySelector('.models-effort-note'));
    board({});
    expect(note()).toBe('Effort with this client: low and medium run the same, and high and max run the same.');
    expect(started('U', { effortByClass: { U: 'low' } })).toEqual(started('U', {}));
    expect(started('D+', { effortByClass: { 'D+': 'max' } })).toEqual(started('D+', {}));
    board({}, { host: 'codex' });
    expect(note()).toBe('Effort changes nothing with this client.');
    board({}, { host: 'antigravity' });
    expect(note()).toBe('Effort with this client: low, medium and max run the same.');
  });
});

describe('a choice promises only what the client does', () => {
  it('every effort a choice sets starts the task another way than the standard does, for every client', () => {
    for (const host of CL.clientIds()) {
      useConfig({ models: {} });
      const run = MP.runner(host, dispatch);
      const presets = MP.presetsFor({ names: host === 'claude', effort: MP.effortGroups(run).length > 1 });
      for (const p of presets)
        for (const [cls, v] of Object.entries<any>(p.set))
          if (v.effort) expect(run(cls, { model: null, effort: v.effort }), `${host} ${p.id} ${cls}`).not.toEqual(run(cls, { model: null, effort: null }));
    }
  });

  it('a client without any effect gets choices that set nothing and say so; one with an effort gets the effort', () => {
    const codex = view({}, { host: 'codex' });
    for (const p of codex.presets.slice(1)) {
      expect(p.changes, p.id).toEqual([]);
      expect(p.text).toBe('Changes nothing here: this client takes no model or effort from the queue.');
    }
    const other = view({}, { host: 'antigravity' });
    expect(other.presets[1].changes.map((c: any) => `${c.key}=${c.next}`)).toEqual(['models.effortByClass.D=medium']);
    expect(other.presets[1].lines[1].text).toBe('effort standard (high) to medium, model pro to inherit');
    // An unknown host has no dispatch: no effect, and the card is still drawn.
    expect(view({}, { host: 'not-a-client' }).presets[1].changes).toEqual([]);
  });
});

describe('Standard (acceptance 4)', () => {
  it('removes every class value, so the routing is the one of an untouched project; the agents keep theirs', async () => {
    const b = board({ track: 'opus', byClass: { K: 'haiku', D: { model: 'opus', effort: 'low' }, U: 'gpt-5' }, effortByClass: { D: 'max', 'D+': 'low' } });
    pick('standard');
    await click('Use Standard');
    for (const cls of MR.taskClasses()) expect(MR.resolveTaskRouting({ class: cls }, b.now()), cls).toEqual(MR.resolveTaskRouting({ class: cls }, {}));
    expect(b.now().track).toBe('opus');
    expect(marked()).toEqual(['Standard']);
  });
});

describe('Save tokens (acceptance 5)', () => {
  it('never touches the model of critical tasks, whatever it is now', async () => {
    for (const model of [undefined, 'opus', 'fable', 'sonnet', 'gpt-5']) {
      const b = board({ byClass: { ...(model ? { 'D+': model } : {}), D: 'opus' }, effortByClass: { 'D+': 'max' } });
      pick('save');
      await click('Use Save tokens');
      expect(MR.resolveClassModel('D+', b.now()) ?? undefined, model).toBe(model);
      expect(b.writes.filter((w) => w.includes('.D+='))).toEqual([]);
    }
  });

  it('a critical task starts with the same agent and model after it, also when the two agents have different models', async () => {
    for (const agents of [{ track: 'opus', 'track-d': 'sonnet' }, { track: 'sonnet', 'track-d': 'opus' }])
      for (const effort of [undefined, 'medium', 'max'])
        for (const model of [undefined, 'gpt-5']) {
          const b = board({ ...agents, byClass: model ? { 'D+': model } : {}, effortByClass: effort ? { 'D+': effort } : {} });
          const before = started('D+', b.now());
          pick('save');
          await click('Use Save tokens');
          expect(started('D+', b.now()), `${JSON.stringify(agents)} ${effort} ${model}`).toEqual(before);
        }
  });

  it('no choice writes an agent model, so the security and core reviewers keep theirs', async () => {
    const agents = { 'reviewer-security': 'opus', reviewer: 'opus', 'reviewer-tests': 'fable' };
    for (const p of MP.PRESETS) {
      const b = board({ ...agents, byClass: { K: 'haiku' }, effortByClass: { K: 'max', D: 'low', 'D+': 'low', U: 'max' } });
      pick(p.id);
      await click(`Use ${p.label}`);
      expect(b.writes.length).toBeGreaterThan(0);
      for (const w of b.writes) expect(w).toMatch(/^models\.(byClass|effortByClass)\.(K|D|D\+|U)=/);
      expect(b.now()).toMatchObject(agents);
    }
  });
});

describe('a write that fails halfway (acceptance 6)', () => {
  it('puts the changed values back and says so', async () => {
    const b = board({ byClass: { K: 'haiku' } }, { refuse: (key) => key === 'models.effortByClass.D' });
    pick('save');
    await click('Use Save tokens');
    expect(b.writes).toEqual(['models.byClass.K=sonnet', 'models.effortByClass.D=medium', 'models.byClass.K=haiku']);
    expect(b.now()).toEqual({ byClass: { K: 'haiku' } });
    expect(status().getAttribute('role')).toBe('alert');
    expect(words(status())).toBe('Not saved: The file is locked. Any value already changed was put back, so everything is as before.');
    expect(marked()).toEqual(['Custom']);
    expect(button('Undo')).toBeUndefined();
  });

  it('keeps the Undo of the save before it when everything was put back', async () => {
    let locked = false;
    const b = board({ byClass: { K: 'haiku' } }, { refuse: () => locked });
    pick('save');
    await click('Use Save tokens');
    locked = true;
    pick('quality');
    await click('Use Highest quality');
    expect(words(status())).toBe('Not saved: The file is locked. Any value already changed was put back, so everything is as before. Undo takes back the save before this one.');
    locked = false;
    await click('Undo');
    expect(b.now()).toEqual({ byClass: { K: 'haiku' } });
    expect(words(status())).toBe('Undone: the old values are back.');
  });

  it('names a value that could not be put back, and Undo tries it again', async () => {
    const b = board({}, { refuse: (_k, _v, n) => n === 2 || n === 3 });
    pick('save');
    await click('Use Save tokens');
    expect(words(status())).toBe('Stopped: The file is locked. Could not be put back: small task model to sonnet. Undo tries again.');
    expect(b.now()).toEqual({ byClass: { K: 'sonnet' } });
    await click('Undo');
    expect(MP.classValues(b.now())).toEqual(MP.classValues({}));
    expect(marked()).toEqual(['Standard']);
  });
});

describe('failure paths: another client, and a model the list does not know', () => {
  it('another client as the host, or for an open task: the model is typed; a finished task does not count', () => {
    for (const o of [{ host: 'codex' }, { tasks: [{ id: 'A', status: 'ready', client: 'codex' }] }]) {
      board({ byClass: { K: 'gpt-5' } }, o);
      expect(field('models.byClass.K').tagName).toBe('INPUT');
      expect(field('models.byClass.K').value).toBe('gpt-5');
      expect(field('models.effortByClass.K').tagName).toBe('SELECT');
    }
    board({}, { tasks: [{ id: 'A', status: 'done', client: 'codex' }, { id: 'B', status: 'ready' }] });
    expect(field('models.byClass.K').tagName).toBe('SELECT');
  });

  it('a typed name is saved, a malformed one is refused with nothing changed, and an empty field is Standard', async () => {
    const b = board({ byClass: { D: 'gpt-5' } }, { host: 'codex' });
    field('models.byClass.K').value = ' gpt-5-mini ';
    field('models.byClass.D').value = '';
    await click('Save');
    expect(b.now()).toEqual({ byClass: { K: 'gpt-5-mini' } });
    field('models.byClass.U').value = 'has spaces';
    await click('Save');
    expect(words(status())).toContain('Not saved: models.byClass.U takes');
    expect(b.now()).toEqual({ byClass: { K: 'gpt-5-mini' } });
  });

  it('with another client the choices set only the effort: the table holds no name that client takes', () => {
    const v = view({ byClass: { K: 'gpt-5' } }, { host: 'codex' });
    for (const p of v.presets.filter((x: any) => x.id !== 'standard')) expect(p.changes.map((c: any) => c.field), p.id).not.toContain('model');
    expect(v.presets[0].changes).toEqual([expect.objectContaining({ key: 'models.byClass.K', set: 'gpt-5', next: 'none' })]);
    expect(v.current).toBeNull();
  });

  it('an unknown model in the config is an option of its own, chosen, said to have no effect here, and kept by a save', async () => {
    const b = board({ byClass: { U: 'gpt-5' } });
    expect(field('models.byClass.U').value).toBe('gpt-5');
    expect(words(document.querySelector('.models-unknown'))).toContain('gpt-5 is kept, but this client does not take the name');
    field('models.effortByClass.U').value = 'low';
    await click('Save');
    expect(b.now()).toEqual({ byClass: { U: 'gpt-5' }, effortByClass: { U: 'low' } });
  });
});

describe('the Thinking card on the shared apply and undo', () => {
  it('its changes carry the full key of the agent model; apply writes them and undo puts the old values back', async () => {
    const names = ['THINKING_CAP', 'THINKING_CAP_DEFAULT', 'LIGHTER_MODEL', 'modelFamily', 'thinkingRows', 'thinkingPlan', 'thinkingApply', 'thinkingUndo'];
    // eslint-disable-next-line no-new-func
    const T = new Function(`${names.map((n) => part(STATS, n)).join('\n')}\nreturn { thinkingRows, thinkingPlan, thinkingApply, thinkingUndo };`)();
    const rows = [
      { name: 'track', model: 'opus', model_set: 'opus', thinking_pct: 80 },
      { name: 'reviewer-docs', model: 'sonnet', thinking_pct: 70 },
    ];
    const { change } = T.thinkingPlan(T.thinkingRows({ state: 'ok', rows }));
    expect(change.map((c: any) => c.key)).toEqual(['models.track', 'models.reviewer-docs']);
    const writes: string[] = [];
    const write = async (key: string, value: string) => writes.push(`${key}=${value}`);
    // The key alone decides: a role name that says something else is not written.
    const r = await T.thinkingApply(change.map((c: any) => ({ ...c, role: 'not-used' })), write);
    expect(r.ok).toBe(true);
    expect(await T.thinkingUndo(r.applied, write)).toEqual([]);
    expect(writes).toEqual(['models.track=sonnet', 'models.reviewer-docs=haiku', 'models.reviewer-docs=none', 'models.track=opus']);
  });
});

describe('with the config file: which one wins, and the board routes', () => {
  it('a class model wins over models.track and models.track-d; without one the agent model applies, as the card says', () => {
    const agents = { track: 'haiku', 'track-d': 'fable' };
    expect(started('K', { ...agents, byClass: { K: 'sonnet' } }).model).toBe('sonnet');
    expect(started('D', { ...agents, byClass: { D: 'opus' } }).model).toBe('opus');
    expect(started('K', agents).model).toBe('haiku');
    expect(started('D', agents).model).toBe('fable');
    board({});
    expect(words(document.querySelector('.models-card'))).toContain('A model set here wins over the model per agent (models.track and models.track-d)');
  });

  it('GET /api/settings sends the card, and a class model over 40 characters passes POST /api/setting', async () => {
    useConfig({ models: SAVED });
    const runs: string[][] = [];
    const r = settingRoutes({
      // No queue is seeded: any JSON object without tasks reads as an empty one, so the config file serves here.
      FILE: process.env.QUEUE_CONFIG,
      CONFIG: {},
      MAIN_TREE: dir,
      json: (_res: unknown, code: number, body: any) => ({ code, body }),
      setup: () => ({ rules: [] }),
      tidySummary: () => ({}),
      weakenCheck: () => null,
      needsWeakenConfirm: () => false,
    });
    const answer = r.getSettings({}, {}, new URL('http://localhost/api/settings'));
    expect(answer.body.message).toBeUndefined();
    expect(answer.body.modelChoices).toMatchObject({ current: 'save', freeText: false });
    expect(answer.body.modelChoices.rows.map((x: any) => x.modelKey)).toEqual(['models.byClass.K', 'models.byClass.D', 'models.byClass.D+', 'models.byClass.U']);
    // An agent's model that is changed while the board runs shows on the next answer (the logic keeps its own config copy).
    writeFileSync(process.env.QUEUE_CONFIG!, JSON.stringify({ models: { ...SAVED, 'track-d': 'haiku' } }));
    const later = r.getSettings({}, {}, new URL('http://localhost/api/settings'));
    expect(later.body.modelChoices.rows[2].starts).toBe('Starts agent track-d with model haiku.');

    const c = { no: (m: string) => ({ no: m }), queueNow: () => ({ tasks: [] }), run: (args: string[]) => runs.push(args) };
    const long = `bedrock/${'m'.repeat(70)}`;
    r.setting({ key: 'models.byClass.K', value: long }, c);
    expect(runs).toEqual([['settings', 'set', 'models.byClass.K', long]]);
    expect(r.setting({ key: 'models.byClass.K', value: 'm'.repeat(121) }, c)).toEqual({ no: 'write a value' });
    expect(r.setting({ key: 'models.track', value: 'm'.repeat(41) }, c)).toEqual({ no: 'write a value' });
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
