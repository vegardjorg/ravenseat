// =============================================================
// boardSaving.test.ts (BOARD-SAVING-1): two small things a user sees on the board.
//
// 1. board/api.js: a write without an answer after about 5 seconds gives one line that it is still saving. The real
//    api(), writeWithGuard() and message() are cut out of the scripts and run on a clock the test moves by hand.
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
