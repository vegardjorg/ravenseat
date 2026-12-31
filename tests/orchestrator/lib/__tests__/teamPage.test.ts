// =============================================================
// teamPage.test.ts: the page Team on the board (TEAM-2), hooks-examples/team/page.mjs and team.html.
//
// What `team status --json` says is a function of the test: no git and no process. Each answer of page.mjs is read with the board's own
// reader (lib/pluginPanels.js readAnswer) and then given to the page, so one the board would refuse, or the page cannot read, fails here.
// The script of team.html runs on a small stand-in page (class El, no layout). In a real one: boardPlugins.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';
import { COLUMNS, ROWS_MAX, page as answer } from '../../../../plugin/docs/queue/hooks-examples/team/page.mjs';
import PP from '../../../../plugin/scripts/orchestrator/lib/pluginPanels.js';
import QB from '../../../../plugin/scripts/orchestrator/lib/queueBoard.js';

type Obj = Record<string, any>;
const HTML = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/hooks-examples/team/team.html'), 'utf8');
const NOW = Date.now();
const before = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
/** Markup made at run time. */
const MARKUP = `<${['im', 'g'].join('')} src=x><b>bold</b>`;

/** A shared task with every field of the contract. */
const task = (id: string, over: Obj = {}): Obj => ({
  format: 1, id, title: `Title ${id}`, description: '', responsible: null, status: 'open', startedBy: null, localId: null, branch: null, files: [], db: [], shared: [],
  link: null, waitsFor: null, addedBy: 'ola', since: before(60), updatedAt: before(30), mark: 'm1', state: 'ok', mine: false, old: false, ...over,
});
const person = (name: string, over: Obj = {}): Obj => ({ name, updatedAt: before(5), old: false, state: 'ok', ...over });
/** team status --json, with every field the contract has. */
const status = (over: Obj = {}): Obj => ({
  format: 1, me: 'ola', joined: true, lastExchange: before(4), lastFault: null, people: [person('ola'), person('kari')], tasks: [], overlaps: [], waitingOnMe: [], ...over,
});
const FULL = () =>
  status({
    tasks: [
      task('t-aaaaaaaa', { title: 'Login form', description: 'With a reset link', responsible: 'kari', startedBy: 'kari', status: 'working', files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'], link: 'https://github.com/example/app/issues/7', waitsFor: { id: 't-cccccccc', name: 'ola', since: before(9) } }),
      task('t-bbbbbbbb', { title: 'Search', files: ['src/s.ts'], db: ['orders'] }),
      task('t-cccccccc', { title: 'Export', responsible: 'ola', startedBy: 'ola', status: 'review', mine: true, localId: 'A-1' }),
    ],
    overlaps: [{ id: 't-cccccccc', localId: 'A-1', with: { id: 't-aaaaaaaa', title: 'Login form', name: 'kari', since: before(60), status: 'working' }, files: ['src/a.ts'], db: [], freeAgain: false }],
    waitingOnMe: [{ id: 't-aaaaaaaa', title: 'Login form', name: 'kari', since: before(9) }],
  });

const said = (s: unknown) => ({ code: 0, out: typeof s === 'string' ? s : JSON.stringify(s), err: '', late: false });
/** One panel as the board gives it to the page. */
async function panel(name: string, ask: () => Promise<Obj>, over: Obj = {}) {
  let read: Obj;
  try {
    read = PP.readAnswer(JSON.stringify(await answer(name, { ask, now: NOW })));
  } catch (e) {
    read = { error: (e as Error).message };
  }
  return { name, title: name, data: read.data ?? null, error: read.error ?? null, ageSec: read.data ? 0 : null, running: false, ...over };
}
const panels = (s: unknown, names = ['team', 'team-2', 'team-3']) => Promise.all(names.map((n) => panel(n, async () => said(s))));

// ---- The stand-in page ----

/** One element: what team.html and these tests use of a real one, no more. */
class El {
  parent: El | null = null;
  nodes: (El | string)[] = [];
  attrs = new Map<string, string>();
  listeners: [string, (e: Obj) => unknown][] = [];
  dataset: Obj = {};
  value = '';
  hidden = false;
  open = false;
  selected = false;
  constructor(public tag: string, public doc: Obj) {}
  get id() {
    return this.attrs.get('id') ?? '';
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
    if (k === 'value') this.value = String(v);
  }
  get textContent(): string {
    return this.nodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join(' ');
  }
  set textContent(v: string) {
    this.nodes = [String(v)];
  }
  append(...nodes: (El | string)[]) {
    for (const n of nodes) if (n instanceof El) n.parent = this;
    this.nodes.push(...nodes);
  }
  replaceChildren(...nodes: (El | string)[]) {
    if (this.all().includes(this.doc.activeElement)) this.doc.activeElement = null; // as a browser does
    this.nodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: (e: Obj) => unknown) {
    this.listeners.push([type, fn]);
  }
  fire(type: string) {
    for (const [on, fn] of this.listeners) if (on === type) fn({ type, target: this, preventDefault: () => undefined });
  }
  focus() {
    this.doc.activeElement = this;
  }
  select() {
    this.selected = true;
  }
  all(): El[] {
    return this.nodes.flatMap((n) => (n instanceof El ? [n, ...n.all()] : []));
  }
}

/** The page with its script running. give: an answer from the board. */
function open({ copies = true } = {}) {
  const doc: Obj = { activeElement: null, hidden: false, copied: [] as string[] };
  const root = new El('body', doc);
  for (const [, tag, id] of HTML.slice(HTML.indexOf('<body>'), HTML.indexOf('<script>')).matchAll(/<(\w+) [^>]*?id="([\w-]+)"/g)) {
    const e = new El(tag, doc);
    e.setAttribute('id', id);
    root.append(e);
  }
  const find = (id: string) => root.all().find((e) => e.id === id) ?? null;
  Object.assign(doc, {
    createElement: (tag: string) => new El(tag, doc),
    getElementById: find,
    addEventListener: () => undefined,
    execCommand: () => copies && !!doc.copied.push(doc.activeElement.value),
  });
  const parent = { asked: [] as Obj[], postMessage: (m: Obj) => void parent.asked.push(m) };
  let hear: (e: Obj) => void = () => undefined;
  const waits: number[] = [];
  const script = HTML.slice(HTML.indexOf('<script>') + 8, HTML.indexOf('</script>'));
  vm.runInNewContext(script, { document: doc, parent, addEventListener: (_: string, fn: typeof hear) => (hear = fn), setTimeout: (_: unknown, ms: number) => waits.push(ms), clearTimeout: () => undefined });
  const tidy = (e: El | null) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
  return {
    parent, doc, waits, find, root,
    give: (data: unknown, source: unknown = parent) => hear({ source, data: { ravenseat: 1, get: 'panels', id: null, data } }),
    shown: () => tidy(find('view')),
    state: () => tidy(find('state')),
    said: () => tidy(find('said')),
    titles: () => find('view')!.all().filter((e) => e.tag === 'h2').map(tidy),
    part: (title: string) => tidy(find('view')!.all().find((e) => e.tag === 'section' && tidy(e).startsWith(title)) ?? null),
    set(id: string, value: string, type = 'input') {
      find(id)!.value = value;
      find(id)!.fire(type);
      if (type === 'input') find('form')!.fire('input');
    },
    click: (id: string) => find(id)!.fire('click'),
  };
}
async function shownFor(s: unknown) {
  const p = open();
  p.give(await panels(s));
  return p;
}

// ---- What the page shows ----

describe('acceptance 1: the page shows people, tasks and overlaps', () => {
  it('who waits for me first, then overlaps, then the tasks by responsible person with nobody first', async () => {
    const p = await shownFor(FULL());
    expect(p.titles()).toEqual(['Waiting for you', 'Overlaps with your tasks', 'Nobody yet, 1 task', 'ola (you), 1 task', 'kari, 1 task']);
    expect(p.part('Waiting for you')).toMatch(/kari waits for Export since .*\d\d:\d\d\. To go on with: Login form$/);
    expect(p.part('Overlaps')).toMatch(/A-1 kari has src\/a\.ts in Login form since .* ● Working/);
    expect(p.part('Nobody yet')).toContain('Search');
    expect(p.part('Nobody yet')).toContain('database: orders, src/s.ts');
    expect(p.part('ola (you)')).toMatch(/Export .*In review.*your A-1/);
    expect(p.part('kari')).toMatch(/Login form .*Working.*Waits for ola\. Description With a reset link.*4 files and other parts src\/a\.ts src\/b\.ts src\/c\.ts src\/d\.ts/);
    expect(p.find('t-aaaaaaaa-link-text')!.value).toBe('https://github.com/example/app/issues/7');
    expect(p.state()).toMatch(/^Last exchange with the team: .*\d\d:\d\d\.$/);
  });

  it('an overlap that is free again says so', async () => {
    const s = FULL();
    s.overlaps[0].freeAgain = true;
    expect((await shownFor(s)).part('Overlaps')).toContain('Free again: Login form is no longer in the way.');
  });

  it.each<[string, Obj, string | RegExp, string | RegExp]>([
    ['not joined', { joined: false, me: null, lastExchange: null, people: [] }, /^You have not joined a team here.*The others will then see your name/, ''],
    ['alone, with an empty list', { people: [person('ola')] }, /No tasks yet The list is empty.*You are alone so far/, /^Last exchange/],
    ['no exchange yet', { lastExchange: null }, 'No tasks yet', 'No exchange with the team yet.'],
    ['offline', { lastFault: 'could not reach the shared repo.' }, 'No tasks yet', /Last fault: could not reach the shared repo\. Your own work goes on\.$/],
    ['a task that cannot be read', { tasks: [{ id: 't-dddddddd', state: 'unreadable' }] }, 'Cannot be shown t-dddddddd This task cannot be read. The others are not affected.', ''],
    ['a newer task', { tasks: [{ id: 't-dddddddd', state: 'newer' }] }, 'This task needs a newer Ravenseat.', ''],
    ['a person who is old', { people: [person('ola'), person('kari', { old: true })] }, /kari, 0 tasks Not heard from since /, ''],
    ['a person who cannot be read', { people: [person('ola'), { name: 'kari', state: 'unreadable' }] }, 'kari, 0 tasks What this person last sent cannot be read.', ''],
    ['a person with a newer version', { people: [person('ola'), person('kari', { state: 'newer' })] }, 'kari, 0 tasks Uses a newer Ravenseat.', ''],
    ['a task with no news', { tasks: [task('t-dddddddd', { responsible: 'kari', startedBy: 'kari', status: 'pr', old: true })] }, /Pull request is open.*No news for a day/, ''],
  ])('%s', async (_name, over, shown, state) => {
    const p = await shownFor(status(over));
    if (typeof shown === 'string') expect(p.shown()).toContain(shown);
    else expect(p.shown()).toMatch(shown);
    if (state) expect(p.state()).toMatch(state);
  });

  it('dropped tasks and those delivered over a week ago are left out', async () => {
    const done = { status: 'delivered', startedBy: 'kari', responsible: 'kari' };
    const p = await shownFor(status({ tasks: [task('t-dddddddd', { ...done, title: 'New' }), task('t-eeeeeeee', { ...done, title: 'Past', updatedAt: before(8 * 24 * 60) }), task('t-ffffffff', { status: 'dropped', title: 'Gone' })] }));
    expect(p.shown()).toContain('New');
    expect(p.shown()).not.toMatch(/Past|Gone/);
  });
});

describe('when status fails', () => {
  it.each<[string, Obj, string]>([
    ['fails', { code: 1, out: '', err: 'trace\nteam: the clone is gone\n', late: false }, 'team status failed: team: the clone is gone'],
    ['is slow', { code: 1, out: '', err: '', late: true }, 'team status gave no answer in 15 seconds'],
    ['is empty', said('  '), 'team status printed nothing'],
    ['is not JSON', said('hello'), 'team status did not print one JSON object'],
    ['has another format', said({ ...status(), format: 2 }), 'team status has another format than this page'],
  ])('%s: the page says so and keeps the last picture with its time', async (_name, r, words) => {
    const p = open();
    const failed = await panel('team', async () => r);
    p.give([failed]);
    expect([p.shown(), p.state()]).toEqual(['', expect.stringContaining(`Could not be updated: ${words}`)]);
    const [good] = await panels(FULL(), ['team']);
    p.give([{ ...good, error: failed.error, ageSec: 600 }]); // as the board does: the last good answer stays
    expect(p.shown()).toContain('Login form');
    expect(p.state()).toMatch(/This picture is from .*\d\d:\d\d\./);
  });

  it('no answer yet, a silent board and no panels each say what they are, and only the board is heard', async () => {
    const p = open();
    expect(p.parent.asked).toEqual([{ get: 'panels' }]);
    p.give(await panels(FULL()), {});
    expect(p.shown()).toBe('Waiting for the first answer …');
    p.give(null);
    expect(p.state()).toContain('The board has no answer now.');
    expect(p.waits.at(-1)).toBe(3000);
    p.give([]);
    expect(p.shown()).toContain('the plugin is off');
    p.give(await panels(FULL()));
    expect(p.waits.at(-1)).toBe(30_000);
    p.give(null);
    expect(p.shown()).toContain('Login form'); // the last picture stays
  });
});

describe('a long list', () => {
  const many = (n: number) => status({ tasks: Array.from({ length: n }, (_, i) => task(`t-${String(i).padStart(8, '0')}`)) });

  it('is dealt out over the panels, and what does not fit is counted', async () => {
    const p = open();
    p.give(await panels(many(70)));
    expect(p.titles()[0]).toBe('Nobody yet, 70 tasks'); // 57 of them are shown
    expect(p.state()).toContain('13 more rows are not shown here. See all with: ravenseat team status');
    expect((await shownFor(many(40))).state()).not.toContain('not shown');
    const s = many(140);
    s.tasks.forEach((t: Obj, i: number) => (t.responsible = i % 2 ? 'kari' : 'ola'));
    s.tasks[1].status = 'dropped';
    expect((await shownFor(s)).titles()).toEqual(['ola (you), 70 tasks', 'kari, 69 tasks']);
  });

  it('20 rows of the longest texts, in a script of 3 bytes a letter, are within what the board takes', async () => {
    const long = '漢"\\'.repeat(2000);
    const t = { title: long, description: long, responsible: long, startedBy: long, status: 'working', waitsFor: { id: long, name: long, since: before(1) }, localId: long, mine: true, old: true, files: Array(500).fill(long), db: [long], shared: [long], link: `https://example.com/${'x'.repeat(5000)}` };
    const rows = await panels(status({ me: long, lastFault: long, people: [person(long)], tasks: Array.from({ length: 60 }, () => task(long, t)) }));
    expect(rows.map((r) => [r.error, r.data?.rows.length])).toEqual([[null, 20], [null, 20], [null, 20]]);
    expect(rows[0].data!.columns).toEqual(COLUMNS);
    expect(ROWS_MAX).toBe(20);
    expect(JSON.stringify(rows)).not.toContain('example.com'); // a cut link leads somewhere else
    const p = open();
    p.give(rows);
    expect(p.shown()).toContain('The link is too long to show here.');
  });

  it('a link takes no room from the files, and one that does not fit is said on the card, never cut', async () => {
    const link = 'https://github.com/example/app/issues/7';
    const files = ['a', 'b', 'c'].map((x) => `src/${x.repeat(46)}`);
    const long = (n: number) => `https://linear.app/x/issue/ENG-1/${'s'.repeat(n - 33)}`;
    const p = await shownFor(status({ tasks: [task('t-dddddddd', { link, files }), task('t-eeeeeeee', { link: long(180) }), task('t-ffffffff', { link: long(300) }), task('t-gggggggg', { link: long(300), status: 'delivered' })] }));
    expect(p.shown()).toContain(files.join(', '));
    expect(p.find('t-dddddddd-link-text')!.value).toBe(link);
    expect(p.find('t-eeeeeeee-link-text')!.value).toBe(long(180));
    for (const id of ['t-ffffffff', 't-gggggggg']) expect(p.find(`${id}-link-text`), id).toBeNull();
    expect(p.shown()).toMatch(/The link is too long to show here\. Get it with: ravenseat team status Set who/);
    expect(p.shown()).toMatch(/The link is too long to show here\. Get it with: ravenseat team status --json ola \(you\)/); // the text has no delivered tasks
  });

  it('20 tasks with long links and texts still fit, each link whole or said to be too long', async () => {
    const link = `https://github.com/example/app/issues/${'7'.repeat(140)}`;
    const p = await shownFor(status({ tasks: Array.from({ length: 50 }, (_, i) => task(`t-${String(i).padStart(8, '0')}`, { link, title: 'x'.repeat(200), description: 'y'.repeat(300), files: Array(9).fill('src/some/file.ts') })) }));
    expect(p.state()).not.toContain('Could not be updated');
    const cards = p.find('view')!.all().filter((e) => e.tag === 'li' && e.textContent.includes('Set who is responsible'));
    expect(cards).toHaveLength(50);
    for (const c of cards) expect(c.all().some((e) => e.value === link) || c.textContent.includes('The link is too long to show here.')).toBe(true);
  });

  it('a task whose link changed between two panels is shown once', async () => {
    const one = status({ tasks: [task('t-dddddddd', { link: 'https://example.com/1' })] });
    const two = status({ tasks: [task('t-dddddddd', { link: 'https://example.com/2' })] });
    const p = open();
    p.give([...(await panels(one, ['team'])), ...(await panels(two, ['team']))]);
    expect(p.titles()[0]).toBe('Nobody yet, 1 task');
  });
});

describe('acceptance 2: text from a colleague is plain text', () => {
  it('markup in every field makes no element, and is shown as it was written', async () => {
    const t = task(MARKUP, { title: MARKUP, description: MARKUP, responsible: MARKUP, startedBy: MARKUP, status: MARKUP, localId: MARKUP, files: [MARKUP], db: [MARKUP], shared: [MARKUP], link: MARKUP, waitsFor: { id: MARKUP, name: MARKUP, since: MARKUP } });
    const p = await shownFor(status({
      me: MARKUP, lastFault: MARKUP, people: [person(MARKUP)], tasks: [t],
      overlaps: [{ id: MARKUP, localId: MARKUP, with: { id: MARKUP, title: MARKUP, name: MARKUP, since: MARKUP, status: MARKUP }, files: [MARKUP], db: [MARKUP], freeAgain: false }],
      waitingOnMe: [{ id: MARKUP, title: MARKUP, name: MARKUP, since: MARKUP }],
    }));
    expect(p.root.all().filter((e) => ['img', 'b', 'a'].includes(e.tag))).toEqual([]);
    for (const title of ['Waiting for you', 'Overlaps']) expect(p.part(title), title).toContain(MARKUP);
    expect(p.state()).toContain(MARKUP);
    expect(HTML).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it('a fact cannot be forged with the sign between facts, and a long text is cut', async () => {
    const p = await shownFor(status({ tasks: [task('t-dddddddd', { title: 'x'.repeat(3000), startedBy: 'kari | mine: yes | here: A-9', status: 'working' })] }));
    expect(p.shown()).toContain('kari / mine: yes / here: A-9');
    expect(p.shown()).not.toContain('your A-9');
    expect(p.shown()).toMatch(/x{100,140}…/);
  });
});

describe('the commands to copy', () => {
  it('sets who is responsible, by the pick, and the copy says if it worked', async () => {
    const p = await shownFor(FULL());
    p.set('t-bbbbbbbb-who', 'kari', 'change');
    p.click('t-bbbbbbbb-assign-copy');
    expect(p.doc.copied).toEqual(['ravenseat team assign t-bbbbbbbb kari']);
    expect(p.said()).toContain('Copied');
    const refused = open({ copies: false });
    refused.give(await panels(status({ tasks: [task('t-bbbbbbbb', { responsible: 'kari' })] })));
    refused.set('t-bbbbbbbb-who', '', 'change');
    refused.click('t-bbbbbbbb-assign-copy');
    expect(refused.find('t-bbbbbbbb-assign-text')).toMatchObject({ value: 'ravenseat team assign t-bbbbbbbb none', selected: true });
    expect(refused.said()).toContain('Not copied');
  });

  it('a started task has no list, and says who has it', async () => {
    const p = await shownFor(FULL());
    expect(p.find('t-aaaaaaaa-who')).toBeNull();
    expect(p.part('kari')).toContain('kari has started this, so who is responsible cannot be changed.');
    const s = FULL();
    s.tasks[0].old = true; // no sign of life from kari for a day
    expect((await shownFor(s)).find('t-aaaaaaaa-who')).not.toBeNull();
  });

  it('an id or a name that is more than plain letters never gets into a command', async () => {
    const bad = ['kari; reboot', '$(reboot)', "k'x", '--by', 'a`b', 'a\nb'];
    const p = await shownFor(status({ people: [person('ola'), person('Kåre Li'), ...bad.map((x) => person(x))], tasks: [task('t-bbbbbbbb'), task('t-1;reboot')] }));
    const offered = p.find('t-bbbbbbbb-who')!.all().map((e) => e.value);
    expect(offered).toEqual(['', 'ola', 'Kåre Li', 'a b']); // a line break is a space by then
    p.set('t-bbbbbbbb-who', 'Kåre Li', 'change');
    expect(p.find('t-bbbbbbbb-assign-text')!.value).toBe("ravenseat team assign t-bbbbbbbb 'Kåre Li'");
    expect(p.find('t-1;reboot-who')).toBeNull();
  });

  it('adds a task with the text in quotes that hold in bash and PowerShell', async () => {
    const p = await shownFor(FULL());
    expect(p.find('adding')!.hidden).toBe(false);
    p.set('title', `Don't "break" $(it) \`now\``);
    p.set('description', 'Line one\nline ’two');
    p.set('responsible', 'kari');
    p.set('link', 'javascript:x');
    expect(p.find('add-command')!.textContent).toContain('A link starts with https://');
    p.set('link', 'https://linear.app/x/issue/ENG-1');
    p.click('add-it-copy');
    expect(p.doc.copied).toEqual([`ravenseat team add 'Donʼt ”break” $(it) \`now\`' --description 'Line one line ʼtwo' --responsible kari --link 'https://linear.app/x/issue/ENG-1'`]);
  });

  it('a text that is too long gives no command and says so: the browser cuts nothing', async () => {
    expect(HTML).not.toContain('maxlength');
    const p = await shownFor(FULL());
    const link = `https://linear.app/x/issue/ENG-1/${'s'.repeat(467)}`;
    p.set('title', 'Login');
    p.set('link', link);
    expect(p.find('add-it-text')!.value).toBe(`ravenseat team add 'Login' --link '${link}'`);
    for (const [id, value, words] of [['link', `${link}s`, 'The link has 501 characters, and there is room for 500.'], ['title', 'x'.repeat(201), 'The title has 201 characters, and there is room for 200.'], ['description', 'x'.repeat(2001), 'The description has 2001 characters, and there is room for 2000.']]) {
      const was = p.find(id)!.value;
      p.set(id, value);
      expect(p.find('add-it-text'), id).toBeNull();
      expect(p.find('add-command')!.textContent, id).toContain(words);
      p.set(id, was);
    }
    p.set('link', "https://example.com/it's"); // the quotes of the command would change it
    expect(p.find('add-command')!.textContent).toContain('has no spaces, quotes');
  });

  it('a new picture keeps the focus, the open folds, the pick and what is typed; the winner of two picks is just shown', async () => {
    const p = await shownFor(FULL());
    const fold = p.find('t-bbbbbbbb-set')!;
    fold.open = true;
    fold.fire('toggle');
    p.set('t-bbbbbbbb-who', 'ola', 'change');
    p.set('title', 'Half a title');
    p.find('t-bbbbbbbb-who')!.focus();
    const next = FULL();
    next.tasks[1].responsible = 'kari';
    p.give(await panels(next));
    expect(p.part('kari, 2 tasks')).toContain('Search');
    expect(p.find('t-bbbbbbbb-set')).not.toBe(fold);
    expect(p.find('t-bbbbbbbb-set')!.open).toBe(true);
    expect(p.doc.activeElement).toBe(p.find('t-bbbbbbbb-who'));
    expect([p.find('t-bbbbbbbb-who')!.value, p.find('title')!.value]).toEqual(['ola', 'Half a title']);
    expect(p.state()).not.toMatch(/fault|updated/);
  });
});

it('its colours are those of the board, light and dark (D-0001)', () => {
  const css = HTML.slice(0, HTML.indexOf('</style>'));
  const [light, dark] = css.split('@media (prefers-color-scheme: dark)').map((x) => [...x.matchAll(/--color-([\w-]+): (#\w+);/g)].map((m) => [m[1], m[2]]));
  expect(dark.map(([name]) => name)).toEqual(light.map(([name]) => name));
  for (const [mode, all] of [['light', light], ['dark', dark]] as const) for (const [name, value] of all) expect(value, `${mode} ${name}`).toBe((QB.PALETTE as Obj)[mode][name]);
  expect(css.replace(/--color-[\w-]+: #\w+;/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});
