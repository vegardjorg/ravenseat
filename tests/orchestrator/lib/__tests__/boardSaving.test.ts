// =============================================================
// boardSaving.test.ts : saving and plugins without events, as a user sees them on the board.
//
// 1. board/api.js: a write without an answer after about 5 seconds gives one line that it is still saving. The real
//    api(), writeWithGuard() and message() are cut out of the scripts and run on a clock the test moves by hand.
//    1b: a task form's save shows at once and is sent in the background (board/edit.js), on a stand-in server.
// 2. board/hooks.js: a plugin without events has no empty "Runs when" line, and its entry is not one of the user's hooks.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-implied-eval */
const require = createRequire(import.meta.url);
const CLIENT = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const A11Y = require(path.join(CLIENT, 'a11y.js'));
const source = (name: string) => fs.readFileSync(path.join(CLIENT, 'board', name), 'utf8').replace(/\r\n/g, '\n');
function part(name: string, from: string, to: string) {
  const s = source(name);
  const [a, b] = [s.indexOf(from), s.indexOf(to)];
  if (a < 0 || b < a) throw new Error(`${from} to ${to} not found in ${name}`);
  return s.slice(a, b);
}

// ---- 1. The saving line ----

const SAVING = /^Still saving/;

/** The board's writes and its message line, with a server that answers when the test says so. */
function page() {
  let now = 0;
  let ids = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const later = (fn: () => void, ms = 0) => (timers.set(++ids, { at: now + ms, fn }), ids);
  const pass = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
    }
    now = end;
  };
  const box = () => {
    const classes = new Set<string>();
    return { hidden: true, textContent: '', style: {}, classes, setAttribute() {}, classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) } };
  };
  const boxes: Record<string, any> = { message: box(), 'undo-message': box() };
  const asked: { ok: (body?: object, status?: number) => void; fail: () => void }[] = [];
  const fetch = () =>
    new Promise((ok, no) =>
      asked.push({ ok: (body = { ok: true }, status = 200) => ok({ ok: status < 400, status, json: async () => body }), fail: () => no(new TypeError('Failed to fetch')) }),
    );
  const src = [part('core.js', '// ---- The toast stack ----', '/**\n * A CLI command'), part('api.js', '// The write calls that are the owner', '// ---- The confirmation on a warning ----')].join('\n');
  const t: any = { key: 'fake-key', stale: null };
  const board = new Function('window', '$', 't', 'fetch', 'setTimeout', 'clearTimeout', 'showKeyBanner', 'confirmGuard', `${src}\nreturn { api, writeWithGuard, message };`)(
    { QueueA11y: A11Y }, (id: string) => boxes[id], t, fetch, later, (id: number) => void timers.delete(id), () => undefined, () => new Promise(() => undefined),
  );
  /** A write as the board's own callers do it: the answer's message, or the error's. */
  const write = (ok: string | null, body: object = { id: 'EX-1' }, filePath = '/api/action') =>
    board.api(filePath, body).then(
      () => ok && board.message(ok),
      (e: Error) => board.message(e.message, true),
    ) as Promise<void>;
  const shown = () => (boxes.message.hidden ? null : (boxes.message.textContent as string));
  return { board, t, write, pass, asked, shown, isError: () => boxes.message.classes.has('error'), waiting: () => timers.size };
}

describe('a write that has had no answer for about 5 seconds', () => {
  it('shows one saving line, and the message of the answer takes its place', async () => {
    const p = page();
    const done = p.write('EX-1 is approved');
    p.pass(4900);
    expect(p.shown()).toBeNull();
    p.pass(200);
    expect(p.shown()).toMatch(SAVING);
    expect(p.isError()).toBe(false);
    p.pass(190_000);
    expect(p.shown()).toMatch(SAVING);
    p.asked[0].ok();
    await done;
    expect(p.shown()).toBe('EX-1 is approved');
    p.pass(6000);
    expect(p.shown()).toBeNull();
    expect(p.waiting()).toBe(0);
  });

  it('the line goes away with an answer that has no message of its own', async () => {
    const p = page();
    const done = p.write(null);
    p.pass(5100);
    expect(p.shown()).toMatch(SAVING);
    p.asked[0].ok();
    await done;
    expect(p.shown()).toBeNull();
  });

  it('two writes at once: one line, which stays until the last one has its answer', async () => {
    const p = page();
    const [a, b] = [p.write(null), p.write(null)];
    p.pass(5100);
    expect(p.shown()).toMatch(SAVING);
    p.asked[0].ok();
    await a;
    expect(p.shown()).toMatch(SAVING);
    p.asked[1].ok();
    await b;
    expect(p.shown()).toBeNull();
    p.pass(60_000);
    expect(p.shown()).toBeNull();
  });

  it('two writes at once: the first answer is read in peace, and the line is back while the second waits', async () => {
    const p = page();
    const [a, b] = [p.write('The first is saved'), p.write('The second is saved')];
    p.pass(5100);
    p.asked[0].ok();
    await a;
    p.pass(5900);
    expect(p.shown()).toBe('The first is saved');
    p.pass(1500);
    expect(p.shown()).toMatch(SAVING);
    p.asked[1].ok();
    await b;
    expect(p.shown()).toBe('The second is saved');
  });

  it('a write that answers within 5 seconds never shows it', async () => {
    const p = page();
    const done = p.write(null);
    p.pass(4900);
    p.asked[0].ok();
    await done;
    p.pass(60_000);
    expect(p.shown()).toBeNull();
    expect(p.waiting()).toBe(0);
  });

  it('a write that fails, by its answer or without one, takes the line away and shows the error', async () => {
    for (const end of ['refused', 'no answer']) {
      const p = page();
      const done = p.write('saved');
      p.pass(5100);
      expect(p.shown(), end).toMatch(SAVING);
      if (end === 'refused') p.asked[0].ok({ message: 'The queue is locked' }, 409);
      else p.asked[0].fail();
      await done;
      expect(p.shown(), end).toBe(end === 'refused' ? 'The queue is locked' : A11Y.plainError(0));
      expect(p.isError(), end).toBe(true);
      p.pass(60_000);
      expect(p.shown(), end).toBeNull();
    }
  });

  it('a question back from the guard rules is an answer: the line does not stay under the dialog', async () => {
    const p = page();
    void p.board.writeWithGuard('/api/move', { id: 'EX-1' });
    p.pass(5100);
    expect(p.shown()).toMatch(SAVING);
    p.asked[0].ok({ confirm: true, guard: [] }, 409);
    await new Promise((r) => setImmediate(r));
    expect(p.shown()).toBeNull();
  });

  it('reads, dry runs and previews show nothing', () => {
    const p = page();
    void p.board.api('/api/settings');
    void p.write(null, { ids: ['EX-1'], dry: true }, '/api/bulk');
    void p.write(null, { show: true }, '/api/undo');
    for (const what of ['look', 'update-look', 'test']) void p.write(null, { do: what, name: 'ping' }, '/api/plugin');
    p.pass(60_000);
    expect(p.asked).toHaveLength(6);
    expect(p.shown()).toBeNull();
  });

  it('a write the board stops itself, since its data is old, starts no wait', async () => {
    const p = page();
    p.t.stale = { kind: 'server' };
    await p.write(null);
    expect(p.shown()).toBe(A11Y.STALE_BLOCKED);
    p.pass(60_000);
    expect(p.shown()).toBeNull();
  });
});

// ---- 1b. Edit, cancel and decline are saved in the background ----

/** One element of a stand-in document: only what the task form and these tests use. */
class Elem {
  kids: (Elem | string)[] = [];
  attrs: Record<string, string> = {};
  on: Record<string, (e: object) => void> = {};
  style = { setProperty() {} };
  className = '';
  own: string | null = null;
  constructor(public tag: string) {}
  get tagName() { return this.tag.toUpperCase(); }
  get id() { return this.attrs.id ?? ''; }
  get value() { return this.own ?? this.attrs.value ?? ''; }
  set value(v: string) { this.own = v; }
  get textContent(): string { return this.kids.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v: string) { this.kids = [v]; }
  setAttribute(k: string, v: unknown) { this.attrs[k] = String(v); }
  append(x: Elem | string) { this.kids.push(x); }
  addEventListener(type: string, f: (e: object) => void) { this.on[type] = f; }
  fire(type: string) { this.on[type]({ target: this, preventDefault() {} }); }
  all(): Elem[] { return [this, ...this.kids.flatMap((c) => (typeof c === 'string' ? [] : c.all()))]; }
  contains(x: unknown) { return this.all().includes(x as Elem); }
  querySelector(css: string) { return this.all().find((x) => (css.startsWith('#') ? x.id === css.slice(1) : x.className.split(' ').includes(css.slice(1)))) ?? null; }
  querySelectorAll() { return [] as Elem[]; }
  closest() { return null; }
  focus() {}
}

/**
 * The board with cards A (waiting) and P (proposed) and A open in the panel: the real task form and saves (edit.js),
 * fetching (api.js, lazyParts.js, getDetails) and card footer. A save waits in `writes` until the test answers it.
 */
async function cards() {
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const cut = (name: string, f: string) => {
    const s = source(name);
    const at = s.search(new RegExp(`^(async )?function ${f}\\(`, 'm'));
    if (at < 0) throw new Error(`${f} not found in ${name}`);
    return s.slice(at, s.indexOf('\n}\n', at) + 3);
  };
  const card = (id: string, status: string) => ({ id, status, class: 'K', value: 5, content_min: 30, estimate: 30 });
  const server = {
    version: 1,
    columns: { queue: [card('A', 'waiting')], proposed: [card('P', 'proposed')] } as Record<string, any[]>,
    description: 'Old text',
    hold: null as Promise<void> | null,
  };
  const writes: { body: any; ok: () => Promise<void>; refuse: (message: string) => Promise<void> }[] = [];
  const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fetch = async (url: string, init: any) => {
    if (url === '/api/task-edit')
      return new Promise((done) => {
        const end = (body: object, status?: number) => (done(answer(body, status)), settle());
        writes.push({ body: JSON.parse(init.body), ok: () => end({ ok: true, log: writes.length }), refuse: (message) => end({ message }, 409) });
      });
    // What the server had when it was asked; the answer can be late.
    const now = url.startsWith('/api/state')
      ? { version: `v${server.version}`, data: { columns: structuredClone(server.columns) } }
      : { mission: { text: 'Do it.' }, description: server.description, run: { model: null, effort: null, models: [], efforts: [], text: 'Model x' } };
    await server.hold;
    return answer(now);
  };
  const box = () => ({ hidden: true, textContent: '', style: {}, setAttribute() {}, classList: { toggle() {} } });
  const boxes: Record<string, any> = { message: box(), 'undo-message': box() };
  const undo: string[] = [];
  let leave: (e: object) => void = () => {};
  const t: any = { key: 'fake-key', view: 'flat', version: null, data: null, stale: null, selected: null, taskForm: null, marked: new Set(), perId: new Map(), details: new Map() };
  const panel = new Elem('aside');
  const given: Record<string, unknown> = {
    t, panel, fetch, window: { QueueA11y: A11Y, addEventListener: (_type: string, f: typeof leave) => (leave = f) }, $: (id: string) => boxes[id], document: { createElement: (tag: string) => new Elem(tag), activeElement: null },
    undoToast: (_nr: number, text: string) => undo.push(text), clientField: () => ({ field: new Elem('div'), explain() {}, value: () => '' }),
    ...Object.fromEntries(['applyFeatures', 'drawLogo', 'drawUpdateBanner', 'drawDemoBanner', 'drawWaitingButton', 'drawStale', 'drawStatus', 'tlHeld', 'markable', 'showKeyBanner', 'cliChip', 'statusSignal', 'typeField'].map((n) => [n, () => null])),
    busyButton: () => () => undefined,
  };
  const page = new Function(...Object.keys(given), `
    let lastButton = null, drag = null, boosted = null, fetching = false, forceAfter = false;
    const detailsAsked = new Map();
    const draw = () => { if (t.selected) drawPanel(); };
    function drawPanel() {
      const x = t.perId.get(t.selected);
      panel.kids = x ? [el('p', { class: 'text', text: t.details.get(t.selected)?.description }), ...[taskEditActions(x.k)].flat().filter(Boolean)] : [];
    }
    ${part('core.js', '// ---- The toast stack ----', '/**\n * A CLI command')}
    ${part('api.js', '// The write calls that are the owner', '// ---- The confirmation on a warning ----')}
    ${cut('core.js', 'el')}${cut('api.js', 'update')}${cut('api.js', 'indexes')}${cut('panel.js', 'getDetails')}${cut('cards.js', 'footerFor')}
    ${cut('lazyParts.js', 'stateAnswer')}${cut('lazyParts.js', 'applyStateDelta')}${source('edit.js')}
    ${part('api.js', "window.addEventListener('beforeunload'", '/** The cards by id')}
    return { update, getDetails, drawPanel, footerFor };`)(...Object.values(given));
  const press = (text: string) => panel.all().find((x) => x.tag === 'button' && x.textContent === text)!.fire('click');
  const open = async (id: string) => {
    t.selected = id;
    t.taskForm = null;
    page.drawPanel();
    await page.getDetails(id);
    await settle();
  };
  await page.update();
  await open('A');
  return {
    server, writes, undo, t, open, press, settle,
    poll: async () => (await page.update(true), settle()),
    field: (id: string) => panel.querySelector(`#${id}`),
    type(id: string, value: string) { const f = this.field(id)!; f.value = value; f.fire('input'); },
    send: () => panel.all().find((x) => x.tag === 'form')!.fire('submit'),
    card: (id: string) => t.perId.get(id)?.k,
    /** The mark on the card and in the panel. */
    marks: (id: string) => [page.footerFor(t.perId.get(id).k, 'queue')?.[0]?.textContent ?? null, panel.querySelector('.task-saving')?.textContent ?? null],
    /** Does the browser ask before the page is closed? */
    asksToStay() { let asks = false; leave({ preventDefault: () => (asks = true) }); return asks; },
    text: () => panel.querySelector('.text')?.textContent,
    said: () => (boxes.message.hidden ? '' : (boxes.message.textContent as string)),
    /** The owner's change is in the queue: the next state has it. */
    stored(id: string, change: object) {
      server.version += 1;
      for (const list of Object.values(server.columns)) for (const k of list) if (k.id === id) Object.assign(k, change);
    },
  };
}

describe('an edit, a cancel or a decline of a task', () => {
  it('an edit shows at once with a Saving mark, and what is fetched meanwhile does not put the old value back', async () => {
    const p = await cards();
    p.press('Edit');
    p.type('edit-value', '8');
    p.type('edit-content', '60');
    p.type('edit-description', 'New text');
    p.send();
    const shown = () => [p.card('A').value, p.card('A').estimate, p.text(), p.marks('A'), p.field('edit-value')];
    const now = [8, 60, 'New text', ['Saving …', 'Saving …'], null];
    expect(shown()).toEqual(now);
    expect(p.asksToStay()).toBe(true);
    p.server.version += 1; // someone else's change
    await p.poll();
    await p.open('A');
    expect(shown()).toEqual(now);
    // A state asked for before the save ended and answered after it has the old value: it is not shown either.
    let late = () => {};
    p.server.hold = new Promise((r) => (late = r));
    const polled = p.poll();
    p.stored('A', { value: 8, content_min: 60, estimate: 60 });
    p.server.description = 'New text';
    await p.writes[0].ok();
    expect(p.card('A').value).toBe(8);
    expect(p.marks('A')).toEqual([null, null]);
    expect(p.asksToStay()).toBe(false);
    expect(p.undo).toEqual(['A is changed']);
    p.server.hold = null;
    late();
    await polled;
    expect([p.card('A').value, p.text()]).toEqual([8, 'New text']);
    // The save is over: the server's value counts again.
    p.stored('A', { value: 3 });
    await p.poll();
    expect(p.card('A').value).toBe(3);
  });

  it.each([
    ['cancel', 'A', 'Cancel task', 'Cancelled', 'A is cancelled'],
    ['decline', 'P', 'Decline', 'Declined', 'The proposal P is declined'],
  ])('a %s shows at once, and the card leaves with the state after the save', async (type, id, button, word, done) => {
    const p = await cards();
    await p.open(id);
    p.press(button);
    p.send();
    const mark = `${word}. Saving …`;
    expect([p.card(id).status, p.marks(id), p.field('cancel-reason')]).toEqual(['cancelled', [mark, mark], null]);
    await p.poll();
    expect([p.card(id).status, p.marks(id)]).toEqual(['cancelled', [mark, mark]]);
    expect(p.writes[0].body).toMatchObject({ type, id });
    p.server.version += 1;
    for (const [col, list] of Object.entries(p.server.columns)) p.server.columns[col] = list.filter((k) => k.id !== id);
    await p.writes[0].ok();
    expect(p.card(id)).toBeUndefined();
    expect(p.undo).toEqual([done]);
  });

  it('a refused save puts the old value back, says why and keeps the typed text in the form', async () => {
    const p = await cards();
    p.press('Edit');
    p.type('edit-value', '8');
    p.type('edit-description', 'New text');
    p.send();
    await p.writes[0].refuse('The queue is locked');
    expect([p.card('A').value, p.text(), p.marks('A')]).toEqual([5, 'Old text', [null, null]]);
    expect(p.said()).toContain('A was not changed: The queue is locked');
    expect([p.field('edit-value')!.value, p.field('edit-description')!.value]).toEqual(['8', 'New text']);
    p.send();
    expect(p.writes[1].body.form).toEqual({ value: '8', description: 'New text' });
  });

  it('refused while another card is open: that card is left alone, and the text waits for its form', async () => {
    const p = await cards();
    p.press('Cancel task');
    p.type('cancel-reason', 'Not needed');
    p.send();
    await p.open('P');
    p.press('Edit');
    p.type('edit-description', 'Half a sent');
    await p.writes[0].refuse('The queue is locked');
    expect(p.card('A').status).toBe('waiting');
    expect(p.said()).toContain('open A and press Cancel task');
    expect(p.field('edit-description')!.value).toBe('Half a sent');
    await p.open('A');
    p.press('Cancel task');
    expect(p.field('cancel-reason')!.value).toBe('Not needed');
  });

  it('two saves of one card: the last one wins, they are sent in order, and each failure is told', async () => {
    const p = await cards();
    const edit = (value: string) => {
      p.press('Edit');
      p.type('edit-value', value);
      p.send();
    };
    edit('8');
    edit('9');
    expect([p.card('A').value, p.writes.length]).toEqual([9, 1]);
    await p.writes[0].refuse('First reason');
    expect([p.card('A').value, p.marks('A')[0], p.writes.length]).toEqual([9, 'Saving …', 2]);
    await p.writes[1].refuse('Second reason');
    expect([p.card('A').value, p.field('edit-value')!.value]).toEqual([5, '9']);
    expect(p.said()).toMatch(/First reason[\s\S]*Second reason/);
  });
});

// ---- 2. A plugin without events ----

type Node = { tag: string; text: string };
/** Draws with a small el(): the text of a node is its own text and that of its children. */
function hooksPage() {
  const flat = (x: any): string => (x == null || x === false ? '' : Array.isArray(x) ? x.map(flat).join('') : typeof x === 'object' ? x.text : String(x));
  const el = (tag: string, attrs: any, ...children: any[]): Node => ({ tag, text: (attrs?.text ?? '') + flat(children) });
  const longList = (o: any): Node => ({ tag: 'div', text: o.rows.map((r: any) => o.row(r).text).join('\n') });
  return new Function('document', 'el', 'longList', 'module', `${source('hooks.js')}\n;return { pluginsPage, pluginInstalledPart, catalogRow, hooksView, trustFacts };`)({ getElementById: () => null }, el, longList, undefined);
}
const plugin = (over: object = {}) => ({
  name: 'my-stats', version: '1.0.0', title: 'My numbers', description: '', events: [], laterEvents: [], canBlock: false, env: [], source: 'folder',
  on: ['no-event'], may: [], stored: [], paused: null, from: null, commit: null, notices: [], last: null, ...over,
});
const own = (event: string, name: string) => ({ event, name, cmd: `node ${name}`, required: false, last: null });
const USED = 'Nothing in the queue starts it: its commands, panels and pages run when they are used.';

describe('a plugin with only commands, panels or pages', () => {
  const installed = (rows: object[], hooks: object[]) => {
    const h = hooksPage();
    const data = { installed: rows, problems: [], configError: null, catalog: [], hooks: h.hooksView({ ok: true, samples: [], own: hooks }) };
    h.pluginsPage.data = data;
    return h.pluginInstalledPart(data).text as string;
  };

  it('says in plain words that it runs when it is used, with no empty "Runs when" line', () => {
    const text = installed([plugin()], []);
    expect(text).toContain(USED);
    expect(text).not.toContain('Runs when:');
  });

  it('one that fetches issues shows its script and how often, in its row and in the dialog that asks for trust, never "Never"', () => {
    const p = plugin({ issues: { run: 'node issues.mjs', every: '3h' } });
    const row = installed([p], []);
    expect(row).toContain('Fetches issues: node issues.mjs by itself every 3h while it is on');
    expect(row).not.toContain(USED);
    const facts = hooksPage().trustFacts(p).text as string;
    expect(facts).toContain('Fetches issuesnode issues.mjs by itself every 3h while it is on');
    expect(facts).not.toContain('Never');
    expect(hooksPage().trustFacts(plugin()).text).toContain('WhenNever');
  });

  it('its no-event entry is not listed under Your own hooks', () => {
    const only = installed([plugin()], [own('no-event', 'my-stats')]);
    expect(only).not.toContain('Your own hook');
    expect(only).not.toContain('no-event');
    const both = installed([plugin()], [own('no-event', 'my-stats'), own('after.merge', 'mine.mjs')]);
    expect(both).toContain('Your own hooks (1)');
    expect(both).toContain('node mine.mjs');
    expect(both).not.toContain('no-event');
  });

  it('in the catalog too, and a plugin with events keeps its line', () => {
    const h = hooksPage();
    const [none, one] = h.hooksView({ ok: true, samples: [{ name: 'a', purpose: '', events: [], env: [] }, { name: 'b', purpose: '', event: 'after.merge', env: [] }] }).samples;
    expect(h.catalogRow(none).text).toContain(USED);
    expect(h.catalogRow(none).text).not.toContain('Runs when:');
    expect(h.catalogRow(one).text).toContain('Runs when: After a task is merged after.merge');
    expect(installed([plugin({ events: ['after.merge'] })], [])).toContain('Runs when: After a task is merged after.merge');
    // An event this version does not send is still named.
    expect(installed([plugin({ laterEvents: ['new.event'] })], [])).toContain('Runs when: new.event (needs a newer Ravenseat)');
  });
});
