// =============================================================
// boardRest.test.ts: small readability rules of the board (BOARD-REST-1), each drawn by the real client files:
//   - a chart label that does not fit beside its bar stands whole above it (board/statistics.js),
//   - the cost tile says "not measured" for a cost nobody measured (board/statistics.js),
//   - the printed report has the 20 tasks with the most denials and says how many it left out (board/statsPrint.js),
//   - Checks explains with a "?", gives one command to copy per guard kind and writes nothing new (board/checks.js),
//   - Edit scrolls its form into view (board/edit.js).
// A unit file: the client files run on a small stand-in page (class El), no DOM and no process.
// =============================================================
import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Listener = (e: { type: string; target: El }) => unknown;

/** One element of the stand-in page: what these client files and tests use of a real one, no more. */
class El {
  parent: El | null = null;
  childNodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, Listener][] = [];
  value = '';
  scrollHeight = 0;
  clientHeight = 0;
  style = { setProperty: () => undefined };
  dataset = new Proxy({} as Record<string, string | undefined>, {
    get: (_, k) => this.attrs.get(`data-${String(k)}`),
    set: (_, k, v) => (this.attrs.set(`data-${String(k)}`, String(v)), true),
  });
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => this.classList.toggle(c, true),
    toggle: (c: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
  };
  constructor(readonly tag: string) {}
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get hidden() {
    return this.attrs.has('hidden');
  }
  set hidden(on: boolean) {
    if (on) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  set title(v: string) {
    this.attrs.set('title', v);
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  get children() {
    return this.childNodes.filter((c): c is El => c instanceof El);
  }
  get nextElementSibling() {
    const all = this.parent?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get isConnected() {
    return true;
  }
  get textContent(): string {
    return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(v);
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof El) {
        n.remove();
        n.parent = this;
      }
      this.childNodes.push(n instanceof El ? n : String(n));
    }
  }
  after(node: El) {
    const all = this.parent!.childNodes;
    node.parent = this.parent;
    all.splice(all.indexOf(this) + 1, 0, node);
  }
  remove() {
    if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((c) => c !== this);
    this.parent = null;
  }
  replaceChildren(...nodes: unknown[]) {
    for (const c of this.children) c.parent = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  contains(other: El | null): boolean {
    return other === this || (!!other?.parent && this.contains(other.parent));
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.push([type, fn]);
  }
  click() {
    for (const [on, fn] of [...this.listeners]) if (on === 'click') fn({ type: 'click', target: this });
  }
  focus(o?: object) {
    page.activeElement = this;
    seen.push(['focus', this.getAttribute('id'), o]);
  }
  scrollIntoView(o?: object) {
    seen.push(['scroll', this.className, o]);
  }
  /** A tag, #id, .class, [attr] or [attr="value"], and :not([attr]); an ancestor before a space, and commas between. */
  matches(selector: string): boolean {
    return selector.split(',').some((one) => {
      const steps = one.trim().split(' ');
      const own = [...steps.pop()!.matchAll(/^[a-z]\w*|[.#][\w-]+|(:not\()?\[([\w-]+)(?:="([^"]*)")?\]\)?/g)].every(([s, not, name, value]) => {
        if (name) return (value === undefined ? this.attrs.has(name) : this.attrs.get(name) === value) !== !!not;
        if (s[0] === '#') return this.attrs.get('id') === s.slice(1);
        return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tag === s;
      });
      return own && (!steps.length || !!this.parent?.closest(steps.join(' ')));
    });
  }
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
  querySelectorAll(selector: string): El[] {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** The focus and scroll calls, in order; what the page was told, sent and copied. */
let seen: unknown[][] = [];
let said: string[] = [];
let sent: unknown[] = [];
let copied: string[] = [];
let clipboard: (text: string) => Promise<void>;

const page = {
  activeElement: null as El | null,
  body: new El('body'),
  addEventListener: () => undefined,
  createElement: (tag: string) => new El(tag),
  createElementNS: (_ns: string, tag: string) => new El(tag),
};
const source = (f: string) => readFileSync(join(CLIENT, 'board', f), 'utf8');
const EL = /^function el\([\s\S]*?^\}/m.exec(source('core.js'))![0];
const panel = new El('aside');
const card = { id: 'A', status: 'waiting', class: 'K', value: 5, content_min: 90 };
const t: any = { view: 'checks', perId: new Map(), details: new Map(), taskForm: null };

const given: Record<string, unknown> = {
  document: page,
  window: { addEventListener: () => undefined },
  navigator: { clipboard: { writeText: (text: string) => clipboard(text) } },
  ResizeObserver: undefined,
  store: { getItem: () => null, setItem: () => undefined },
  main: new El('main'),
  t,
  panel,
  $: () => null,
  message: (text: string) => void said.push(text),
  api: async (...a: unknown[]) => void sent.push(a),
  writeWithGuard: async (...a: unknown[]) => void sent.push(a),
  // The "?" as tips.js makes it, with what its popup would hold (queueBoardTips.test.ts has the real one).
  toggletip: (_id: string, o: { label?: string; extra?: El[] } = {}) => {
    const b = new El('button');
    b.className = 'tip-button';
    b.setAttribute('aria-label', `? About ${o.label}`);
    b.setAttribute('data-popup', (o.extra ?? []).map((x) => x.textContent).join(' '));
    return b;
  },
  // board/clients.js clientField with no other client installed (the choice itself is in boardClients.test.ts).
  clientField: () => ({ field: Object.assign(new El('div'), { style: { setProperty: () => undefined } }), explain: () => undefined, value: () => '' }),
  // board/taskTypes.js with no type to choose (the choice itself is in boardTaskTypes.test.ts).
  typeField: () => null,
  // The panel as panel.js draws it, cut down to the card's actions.
  drawPanel: () => panel.replaceChildren(...[B.taskEditActions(card)].flat()),
};
const files = ['longlist.js', 'statistics.js', 'statsPrint.js', 'checks.js', 'edit.js'].map(source).join('\n');
const out =
  'thinkingCard, reviewerChart, horizontalGraph, costAllInTile, printGuards, checksInspectionSection, checksSecretReadsSection, checksGuardsSection, taskEditActions';
const B = new Function(...Object.keys(given), `${EL}\n${files}\nreturn { ${out}, setWidth: (n) => { GW = n; } };`)(...Object.values(given)) as Record<string, any>;

beforeEach(() => {
  seen = [];
  said = [];
  sent = [];
  copied = [];
  clipboard = async (text) => void copied.push(text);
  B.setWidth(560);
});

const above = (root: El) => root.querySelectorAll('text.label-above');
const labels = (root: El) => above(root).map((x) => x.textContent);
const num = (x: El, k: string) => Number(x.getAttribute(k));

describe('chart labels', () => {
  const role = (name: string, model: string) => ({ name, model, effort: 'high', thinking_pct: 40 });
  const two = () => B.thinkingCard({ state: 'ok', rows: [role('track', 'claude-opus-5-5'), role('fixer', 'claude-opus-5-5')] }) as El;

  it('two models with the same ending can be told apart in Thinking share: both labels stand whole', () => {
    const c = two();
    expect(labels(c)).toEqual(['track (claude-opus-5-5, high)', 'fixer (claude-opus-5-5, high)']);
    // They start inside the drawing, so nothing is cut on the left.
    for (const x of above(c)) expect([x.getAttribute('x'), x.getAttribute('text-anchor')]).toEqual(['4', null]);
  });

  it('a label wider than the whole chart goes over more lines and loses nothing', () => {
    B.setWidth(280);
    const name = 'reviewer-architecture-and-security';
    const c = B.thinkingCard({ state: 'ok', rows: [role(name, 'claude-opus-5-5')] });
    expect(labels(c).length).toBeGreaterThan(1);
    expect(labels(c).join(' ')).toBe(`${name} (claude-opus-5-5, high)`);
  });

  it('the bars and the cap line stay clear of the labels, inside the drawing', () => {
    const c = two();
    const bars = c.querySelectorAll('rect');
    const caps = c.querySelectorAll('line.line-cap');
    expect([bars.length, caps.length]).toEqual([2, 2]);
    above(c).forEach((label, i) => {
      expect(num(bars[i], 'y')).toBeGreaterThan(num(label, 'y'));
      expect(num(caps[i], 'y1')).toBeGreaterThanOrEqual(num(label, 'y'));
      if (i) expect(num(label, 'y') - 12).toBeGreaterThan(num(bars[i - 1], 'y') + num(bars[i - 1], 'height'));
    });
    const height = Number(c.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3]);
    expect(num(bars[1], 'y') + num(bars[1], 'height')).toBeLessThanOrEqual(height - 22);
  });

  it('short labels stay beside their bars', () => {
    const svg = B.horizontalGraph({ groups: [{ rows: [{ label: 'K', parts: [{ val: 1, css: 's-K' }], text: '1', tips: '' }] }], max: 1, format: String, summary: '' });
    expect(labels(svg)).toEqual([]);
    expect(svg.querySelector('text[text-anchor="end"]').textContent).toBe('K');
  });

  it('reviewers lose the prefix they share; the tip and a name that would repeat keep it', () => {
    const row = (type: string) => ({ type, runs: 3, fixes: 1, dismissed: 0, with_findings: 1 });
    const text = (...rows: object[]) => (B.reviewerChart(rows) as El).querySelectorAll('text').map((x) => x.textContent);
    expect(text(row('reviewer-security'), row('reviewer-tests'))).toEqual(expect.arrayContaining(['security', 'tests']));
    expect(text(row('reviewer-tests'), row('tests'))).toEqual(expect.arrayContaining(['reviewer-tests', 'tests']));
    const tips = (B.reviewerChart([row('reviewer-security')]) as El).querySelectorAll('[data-tip]').map((x) => x.getAttribute('data-tip'));
    expect(tips.join('\n')).toMatch(/^reviewer-security: /m);
  });
});

describe('the cost tile', () => {
  const text = (cost: object) => (B.costAllInTile({ windowDays: 14, sections: { top: { costAllIn: { merged: 3, total_usd: 0, ...cost } } } }) as El).textContent;

  it('a cost nobody measured is "not measured": no $0.00 and no trend against the window before', () => {
    for (const total_usd of [null, 0]) {
      const tile = text({ usd: null, total_usd, previous: 13 });
      expect(tile).toContain('not measured');
      expect(tile).not.toContain('$');
      expect(tile).not.toContain('days before');
    }
  });

  it('a real 0 and a number are money, with the trend', () => {
    const zero = text({ usd: 0, previous: 13 });
    expect(zero).toContain('$0.00');
    expect(zero).toContain('↓ $13.00 the 14 days before');
    expect(text({ usd: 11.82, previous: 13 })).toContain('$11.82');
    for (const usd of [0, 11.82]) expect(text({ usd })).not.toMatch(/not measured|at the price of their day/);
  });

  it('says how many tasks have the price of their day', () => {
    expect(text({ usd: 2, direct_median: 1, direct_day_priced: 2, share_pct: 20 })).toContain('2 at the price of their day');
    expect(text({ usd: 2, direct_day_priced: 0 })).not.toContain('at the price of their day');
  });
});

describe('the printed report: Guard decisions', () => {
  const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ track: `T-${i + 1}`, deny: i + 1, ask: 0, rules: ['r1'] }));
  const byRule = [{ rule: 'r1', deny: 9, ask: 1 }];
  const print = (byTrack: object[], over: object = {}) => {
    const c = B.printGuards({ byTrack, byRule, overrides: [], ...over }, 14) as El;
    const tables = c.querySelectorAll('table').map((x) => x.querySelectorAll('tbody tr').map((r) => r.children[0].textContent));
    return { text: c.textContent, tables };
  };

  it('says how many tasks it left out, and prints the 20 with the most denials, main included', () => {
    const { text, tables } = print([...tracks(1082), { track: 'main', deny: 5000, ask: 0, rules: [] }]);
    // The rules stand once, in their own table.
    expect(tables).toEqual([['r1'], ['main', ...Array.from({ length: 19 }, (_, i) => `T-${1082 - i}`)]]);
    expect(text).toContain('The 20 tasks with the most denials, and 1,063 more tasks not printed.');
  });

  it('one left out is one more task', () => {
    expect(print(tracks(21)).text).toContain('and 1 more task not printed.');
  });

  it.each([1, 20])('%i tasks: all printed, and no line about more', (n) => {
    const { text, tables } = print(tracks(n));
    expect(tables[1]).toHaveLength(n);
    expect(text).not.toContain('not printed');
  });

  it('without the rules (an older server) the tasks are the only table', () => {
    const { text, tables } = print(tracks(25), { byRule: undefined });
    expect(tables.map((x) => x.length)).toEqual([20]);
    expect(text).toContain('5 more tasks not printed');
  });
});

describe('Checks', () => {
  const failure = { id: 'S-1', name: 'Lint', count: 4, incidents: 2, status: 'built', proposal: 'INSP-1', unregistered: true, lastSeen: '2026-12-20T10:00:00Z' };
  const inspection = { mode: 'on', minRepeats: 2, windowDays: 30, entries: [failure] };
  const command = (kind: string) => `ravenseat guards add --from-task INSP-1 --kind ${kind} --explain ""`;
  const COMMANDS = ['gate', 'instruction', 'review', 'none'].map(command);
  const drawn = (...nodes: El[]) => {
    const root = new El('div');
    root.append(...nodes);
    return root;
  };
  /** The failure's row, opened (the board remembers an open row, so a second draw has it open already). */
  const opened = () => {
    const root = drawn(...B.checksInspectionSection(inspection));
    const row = root.querySelectorAll('button').find((b) => b.textContent.startsWith('Lint'))!;
    if (row.getAttribute('aria-expanded') !== 'true') row.click();
    return root;
  };
  const settled = () => new Promise((r) => setTimeout(r, 0));

  it('gets no new write action: the list of actions it can send is the one it had', () => {
    const code = source('checks.js');
    const actions = [...code.matchAll(/\baction: '([a-z-]+)'/g)].map((m) => m[1]);
    expect([...new Set(actions)].sort()).toEqual(['build-gate', 'dismiss', 'gates', 'packs', 'plan', 'quick-add', 'restore', 'setting']);
    // Every write goes through checksWrite, and the one other request is the read of the report.
    expect([...code.matchAll(/\b(?:writeWithGuard|writeWithWeaken|fetch|api)\(([^,)]*)/g)].map((m) => m[1])).toEqual(["`/api/checks${fresh ? '?fresh=1' : ''}`", "'/api/checks'"]);
  });

  it('one Copy button per guard kind, and pressing them all sends nothing', async () => {
    for (const b of opened().querySelectorAll('.checks-copy')) b.click();
    await settled();
    expect(copied).toEqual(COMMANDS);
    expect(sent).toEqual([]);
  });

  it('no clipboard access: each command stands as text that can be selected, and the message says so', async () => {
    clipboard = async () => Promise.reject(new Error('denied'));
    const root = opened();
    expect(root.querySelectorAll('.checks-command code').map((x) => x.textContent)).toEqual(COMMANDS);
    root.querySelector('.checks-copy')!.click();
    await settled();
    expect(said).toEqual([`Could not copy automatically. Select the command and copy it yourself: ${COMMANDS[0]}`]);
  });

  it('a section heading has a "?" with its explanation, and no mouse tooltip', () => {
    const heads = drawn(
      ...B.checksInspectionSection(inspection),
      ...B.checksGuardsSection({ file: 'guards.json', guards: [] }),
      ...B.checksSecretReadsSection({ mode: 'log', days: 7, byTrack: [] }),
    ).querySelectorAll('h3');
    expect(heads).toHaveLength(3);
    for (const [i, want] of ['within 30 days', 'guards.json', 'Printing a secret'].entries()) {
      expect([heads[i].getAttribute('title'), heads[i].querySelector('[title]')]).toEqual([null, null]);
      const help = heads[i].querySelector('.tip-button')!;
      expect(help.getAttribute('aria-label')).toBe(`? About ${heads[i].querySelector('span')!.textContent}`);
      expect(help.getAttribute('data-popup')).toContain(want);
    }
  });
});

describe('Edit on a task card', () => {
  const press = (text: string) => panel.querySelectorAll('button').find((b) => b.textContent === text)!.click();

  it.each([
    ['Edit', 'edit-value'],
    ['Cancel task', 'cancel-reason'],
  ])('%s scrolls the form into view, to the top, with the focus in its first field; closing scrolls nothing', (text, field) => {
    t.taskForm = null;
    (given.drawPanel as () => void)();
    press(text);
    const once = [['focus', field, { preventScroll: true }], ['scroll', 'task-edit', { block: 'start' }]];
    expect(seen).toEqual(once);
    press(text);
    expect(seen).toEqual(once);
    expect(panel.querySelector('form')).toBeNull();
  });
});
