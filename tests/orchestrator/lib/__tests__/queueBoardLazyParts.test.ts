// =============================================================
// queueBoardLazyParts.test.ts: the one loader for a view in parts (BOARD-LAZY-LOAD-1).
//   - board/lazyParts.js lazyParts: the waves, a draw per part as it lands, the version sent and "unchanged" drawn
//     never, a failing part keeps only its own error, an answer for an old key is dropped (no flicker), a call while a
//     round runs is coalesced; lazyPending: the shared placeholder (status, busy, the text; still with reduced motion);
//   - api/parts.mjs: the ?part= parse with a 400 that names the known parts, the part answer and "unchanged", a 503 for
//     a failing part; the Timeline route (api/views.mjs getSchedule ?part=) through it;
//   - the Settings tab row carries the shared sticky-tabs class (owner 19.12).
// Pure: the client file runs with a stand-in api and el, no DOM, no server, no process.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { answerPart, partBody, partOf } from '../../../../plugin/scripts/orchestrator/queue-board/api/parts.mjs';
import { viewRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */
const BOARD = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = readFileSync(join(BOARD, 'lazyParts.js'), 'utf8');

/** A plain-object el: { tag, attr, children }. */
const stubEl = (tag: string, attr: any, ...children: any[]) => ({ tag, attr: attr ?? {}, children: children.flat().filter((c) => c != null) });
const textOf = (n: any): string => (typeof n === 'string' ? n : `${n.attr?.text ?? ''}${(n.children ?? []).map(textOf).join('')}`);
function client(still = false) {
  const win = { matchMedia: () => ({ matches: still }) };
  // eslint-disable-next-line no-new-func
  return new Function('el', 'window', `${source}\nreturn { lazyParts, lazyPending, lazyBusy };`)(stubEl, win) as any;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A loader whose requests the test answers one by one (by part name). */
function harness(order: string[][] = [['a'], ['b', 'c']]) {
  const { lazyParts } = client();
  let key: unknown = 1;
  const asked: string[] = [];
  const open: { url: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const drawn: [string, any][] = [];
  const rounds: string[][] = [];
  const p = lazyParts({
    api: (url: string) => {
      asked.push(url);
      return new Promise((resolve, reject) => open.push({ url, resolve, reject }));
    },
    url: (part: string, version: string | null) => `/x?k=${key}&part=${part}${version ? `&version=${version}` : ''}`,
    order: () => order,
    key: () => key,
    draw: (name: string, e: any) => drawn.push([name, { ...e }]),
    done: (failed: string[]) => rounds.push(failed),
  });
  const answer = async (part: string, value: unknown) => {
    const i = open.findIndex((o) => o.url.includes(`part=${part}`));
    if (i < 0) throw new Error(`no open request for ${part}: ${open.map((o) => o.url).join(', ')}`);
    const [o] = open.splice(i, 1);
    if (value instanceof Error) o.reject(value);
    else o.resolve(value);
    await flush();
  };
  const all = async () => {
    while (open.length) {
      const part = /part=(\w+)/.exec(open[0].url)![1];
      await answer(part, { version: `${part}-${key}`, data: { part, key } });
    }
  };
  return { p, asked, open, drawn, rounds, answer, all, setKey: (k: unknown) => (key = k) };
}

describe('lazyParts: one view in parts (board/lazyParts.js)', () => {
  it('the first wave at once, the next when its last part answered; each part drawn as it lands', async () => {
    const h = harness();
    h.p.fetch();
    expect(h.asked).toEqual(['/x?k=1&part=a']);
    await h.answer('a', { version: 'a1', data: { n: 1 } });
    expect(h.drawn.map(([n]) => n)).toEqual(['a']);
    expect(h.asked.slice(1)).toEqual(['/x?k=1&part=b', '/x?k=1&part=c']);
    await h.answer('c', { version: 'c1', data: { n: 3 } });
    expect(h.drawn.map(([n]) => n)).toEqual(['a', 'c']);
    await h.answer('b', { version: 'b1', data: { n: 2 }, updating: true });
    expect(h.p.get('b')).toMatchObject({ version: 'b1', data: { n: 2 }, updating: true, error: null });
    expect(h.rounds).toEqual([[]]);
  });

  it('sends each part\'s version; "unchanged" draws nothing, a changed updating mark draws once', async () => {
    const h = harness();
    h.p.fetch();
    await h.all();
    const drawn = h.drawn.length;
    h.p.fetch();
    expect(h.asked.at(-1)).toBe('/x?k=1&part=a&version=a-1');
    await h.answer('a', { unchanged: true });
    await h.answer('b', { unchanged: true });
    await h.answer('c', { unchanged: true });
    expect(h.drawn.length).toBe(drawn);
    h.p.fetch();
    await h.answer('a', { unchanged: true, updating: true });
    expect(h.drawn.length).toBe(drawn + 1);
    expect(h.p.get('a').updating).toBe(true);
  });

  it('a part that fails: only that part has the error, the others draw; the round names it', async () => {
    const h = harness();
    h.p.fetch();
    await h.answer('a', { version: 'a1', data: {} });
    await h.answer('b', new Error('HTTP 503'));
    await h.answer('c', { version: 'c1', data: { ok: true } });
    expect(h.p.get('b')).toMatchObject({ error: 'HTTP 503', data: null });
    expect(h.p.get('a').error).toBeNull();
    expect(h.p.get('c')).toMatchObject({ data: { ok: true }, error: null });
    expect(h.rounds).toEqual([['b']]);
  });

  it('the key changes while a fetch runs: the old answer is dropped (no draw), and the round runs again for the new key', async () => {
    const h = harness([['a']]);
    h.p.fetch();
    h.setKey(2);
    await h.answer('a', { version: 'old', data: { old: true } });
    expect(h.drawn).toEqual([]);
    expect(h.p.get('a')).toBeNull();
    expect(h.asked).toEqual(['/x?k=1&part=a', '/x?k=2&part=a']);
    await h.answer('a', { version: 'new', data: { fresh: true } });
    expect(h.p.get('a')).toMatchObject({ key: 2, data: { fresh: true } });
    // An old failure is dropped too.
    h.p.fetch();
    h.setKey(3);
    await h.answer('a', new Error('HTTP 500'));
    expect(h.drawn.filter(([, e]) => e.error)).toEqual([]);
  });

  it('a call while a fetch runs is kept and runs once after it', async () => {
    const h = harness([['a']]);
    h.p.fetch();
    h.p.fetch();
    h.p.fetch();
    expect(h.asked).toHaveLength(1);
    await h.answer('a', { version: 'a1', data: {} });
    expect(h.asked).toHaveLength(2);
    await h.answer('a', { unchanged: true });
    expect(h.asked).toHaveLength(2);
  });

  it('lazyPending: a busy status with the text; with reduced motion "Loading: " and no movement', () => {
    const p = client().lazyPending('Working …', { class: 'stat-state' });
    expect(p.attr).toMatchObject({ role: 'status', 'aria-busy': 'true', class: 'lazy-pending stat-state' });
    expect(textOf(p)).toBe('Working …');
    expect(textOf(client(true).lazyPending('Working …'))).toBe('Loading: Working …');
    const node = { attr: {} };
    expect(client().lazyBusy(node, false)).toBe(node);
  });
});

describe('api/parts.mjs: the server side of a parts route', () => {
  const url = (q: string) => new URL(`http://x/api/r${q}`);
  it('an unknown part is a 400 that names the known ones; none is null', () => {
    expect(partOf(url(''), ['a', 'b'], 'test')).toEqual({ part: null });
    expect(partOf(url('?part=a'), ['a', 'b'], 'test')).toEqual({ part: 'a' });
    const bad = partOf(url('?part=zz'), ['a', 'b'], 'test');
    expect(bad.error).toEqual({ status: 400, body: { ok: false, message: 'Unknown test part "zz"; known parts: a, b.' } });
  });
  it('the part answer; "unchanged" for its version, the stale mark in both', () => {
    const s = { version: 'v1', data: { n: 1 }, updating: true, stale: { error: 'x', since: 't' } };
    expect(partBody(url('?part=a'), 'a', s)).toEqual({ part: 'a', version: 'v1', updating: true, stale: s.stale, data: { n: 1 } });
    expect(partBody(url('?part=a&version=v1'), 'a', s)).toEqual({ part: 'a', version: 'v1', updating: true, stale: s.stale, unchanged: true });
  });
  it('answerPart: a throw and a rejection are a 503 with the reason; an unknown part builds nothing', async () => {
    const json = (_r: unknown, status: number, body: unknown) => ({ status, body });
    const route = (build: (p: string) => unknown) => ({ known: ['a'], what: 'test', build, failText: 'Could not build it' });
    const boom = () => {
      throw new Error('boom');
    };
    expect(answerPart(json, {}, url('?part=a'), route(boom))).toEqual({ status: 503, body: { ok: false, message: 'Could not build it (boom).' } });
    const denied = async () => {
      throw Object.assign(new Error('x'), { code: 'EACCES' });
    };
    expect(await answerPart(json, {}, url('?part=a'), route(denied))).toEqual({ status: 503, body: { ok: false, message: 'Could not build it (EACCES).' } });
    let built = 0;
    expect(answerPart(json, {}, url('?part=b'), route(() => built++)).status).toBe(400);
    expect(built).toBe(0);
  });
});

describe('GET /api/schedule?part= (the Timeline in parts)', () => {
  const route = (query: string, part: (p: string) => unknown) => {
    const asked: string[] = [];
    let answer: any = null;
    const ctx = {
      json: (_r: unknown, status: number, body: unknown) => (answer = { status, body }),
      schedulePart: (p: string) => {
        asked.push(p);
        return part(p);
      },
      scheduleData: () => {
        throw new Error('the whole payload is not built for a part');
      },
    };
    viewRoutes(ctx).getSchedule({}, {}, new URL(`http://x/api/schedule${query}`));
    return { asked, answer };
  };
  it('the parts are bars, band and backtest, the bars first', () => {
    expect(QT.TIMELINE_PARTS).toEqual(['bars', 'band', 'backtest']);
  });
  it('answers one part with its version and "unchanged"; an unknown part is a 400 naming the parts', () => {
    const p = { version: 'k1', data: { enabled: true, schedule: { tasks: [] } }, updating: false };
    const r = route('?part=bars', () => p);
    expect(r.asked).toEqual(['bars']);
    expect(r.answer).toEqual({ status: 200, body: { part: 'bars', version: 'k1', updating: false, data: p.data } });
    expect(route('?part=band&version=k1', () => p).answer.body).toMatchObject({ part: 'band', unchanged: true });
    const bad = route('?part=all', () => p);
    expect(bad.answer.status).toBe(400);
    expect(bad.answer.body.message).toContain('bars, band, backtest');
    expect(bad.asked).toEqual([]);
  });
  it('a part that fails is a 503 for that part only', () => {
    const fail = () => {
      throw new Error('play failed');
    };
    expect(route('?part=band', fail).answer).toEqual({ status: 503, body: { ok: false, message: 'Could not build the timeline (play failed).' } });
  });
});

describe('Settings: the tab row stays on top when the panel scrolls (owner 19.12)', () => {
  it('the Settings tab row carries the shared sticky-tabs class', () => {
    expect(readFileSync(join(BOARD, 'settings.js'), 'utf8')).toContain("class: 'toggles settings-tabs sticky-tabs',");
  });
});
