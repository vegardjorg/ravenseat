// =============================================================
// queueBoardLazyParts.test.ts: the one loader for a view in parts (BOARD-LAZY-LOAD-1).
//   - board/lazyParts.js lazyParts: the waves, a draw per part as it lands, the version sent and "unchanged" drawn
//     never, a failing part keeps only its own error, an answer for an old key is dropped (no flicker), a call while a
//     round runs is coalesced; lazyPending: the shared placeholder (status, the text; still with reduced motion);
//   - api/parts.mjs: the ?part= parse with a 400 that names the known parts, the part answer and "unchanged", a 503 for
//     a failing part; the Timeline route (api/views.mjs getSchedule ?part=) through it;
//   - the Settings tab row carries the shared sticky-tabs class (owner 19.12);
//   - BOARD-LAZY-LOAD-2: the polled state as a delta (parts.mjs stateDelta, views.mjs getState, lazyParts.js
//     stateAnswer: late or unknown gives the whole state), and /api/since kept per window (views.mjs getSince).
// The client file runs with a stand-in api and el: no DOM, no server, no process (the since cache reads a temp folder).
// =============================================================
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { answerPart, partBody, partOf, stateDelta } from '../../../../plugin/scripts/orchestrator/queue-board/api/parts.mjs';
import { viewRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
const QARCH = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */
const BOARD = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = readFileSync(join(BOARD, 'lazyParts.js'), 'utf8');

/** A plain-object el: { tag, attr, children }. */
const stubEl = (tag: string, attr: any, ...children: any[]) => ({ tag, attr: attr ?? {}, children: children.flat().filter((c) => c != null) });
const textOf = (n: any): string => (typeof n === 'string' ? n : `${n.attr?.text ?? ''}${(n.children ?? []).map(textOf).join('')}`);
function client(still = false) {
  const win = { matchMedia: () => ({ matches: still }) };
  // eslint-disable-next-line no-new-func
  return new Function('el', 'window', `${source}\nreturn { lazyParts, lazyPending, lazyBusy, stateAnswer };`)(stubEl, win) as any;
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

  it('a newer stale.since under the same error draws the part again; the same one draws nothing', async () => {
    const h = harness([['a']]);
    const ask = async (since: string) => {
      h.p.fetch();
      await h.answer('a', { unchanged: true, stale: { error: 'EBUSY', since } });
    };
    h.p.fetch();
    await h.answer('a', { version: 'a1', data: {}, stale: { error: 'EBUSY', since: '10:00' } });
    await ask('10:00');
    expect(h.drawn).toHaveLength(1);
    await ask('10:05');
    expect(h.drawn).toHaveLength(2);
    expect(h.drawn[1][1].stale).toEqual({ error: 'EBUSY', since: '10:05' });
  });

  it('lazyPending: a status with the text and no aria-busy (it can silence a screen reader); with reduced motion "Loading: " and no movement', () => {
    const p = client().lazyPending('Working …', { class: 'stat-state' });
    expect(p.attr).toEqual({ role: 'status', class: 'lazy-pending stat-state' });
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

/** A small state: two columns with cards and two other fields. */
const card = (id: string, title = id) => ({ id, title });
const stateOf = (over: any = {}) => ({ columns: { queue: [card('A'), card('B')], built: [card('C')] }, title: 'x', inbox: { count: 1 }, ...over });

describe('GET /api/state?version=&delta=1 (the poll, BOARD-LAZY-LOAD-2)', () => {
  /** The route over a state the test sets, and the page's side (board/lazyParts.js stateAnswer) with what it asked. */
  function board(first: any) {
    let now = { version: 'v1', data: first };
    let last: any = null;
    const ctx = {
      demoOn: true,
      realConfig: {},
      demoNow: () => ({ on: false, offer: false, setting: true }),
      json: (_r: unknown, status: number, body: unknown) => (last = { status, body: JSON.parse(JSON.stringify(body)) }),
      state: () => now,
    };
    const routes = viewRoutes(ctx);
    const get = (path: string) => {
      routes.getState({}, {}, new URL(`http://x${path}`));
      return last.body;
    };
    const asked: string[] = [];
    const ask = async (path: string) => {
      asked.push(path);
      return get(path);
    };
    return { get, ask, asked, set: (version: string, data: any) => (now = { version, data }) };
  }
  const query = (version: string) => `?version=${encodeURIComponent(version)}`;

  it('an unchanged version is the tiny answer, a client without delta=1 gets the whole state', () => {
    const b = board(stateOf());
    const { version } = b.get('/api/state');
    expect(b.get(`/api/state${query(version)}&delta=1`)).toEqual({ version, unchanged: true });
    b.set('v2', stateOf({ title: 'y' }));
    expect(b.get(`/api/state${query(version)}`).data.title).toBe('y');
  });

  it('sends only the changed cards, order and fields, and the page ends on the same state', async () => {
    const b = board(stateOf({ gone: 1 }));
    const have = b.get('/api/state');
    const before = structuredClone(have.data);
    const next = stateOf({ columns: { queue: [card('B', 'new title')], built: [card('C'), card('A'), card('D')] }, inbox: { count: 2 } });
    b.set('v2', next);
    const raw = b.get(`/api/state${query(have.version)}&delta=1`);
    expect(raw.from).toBe(have.version);
    expect(raw.delta).toEqual({
      set: { inbox: { count: 2 } },
      gone: ['gone'],
      columns: { ids: { queue: ['B'], built: ['C', 'A', 'D'] }, cards: [card('B', 'new title'), card('D')] },
    });
    const answer = await client().stateAnswer(b.ask, have, query(have.version));
    expect(b.asked).toEqual([`/api/state${query(have.version)}&delta=1`]);
    expect(answer).toEqual({ version: raw.version, data: b.get('/api/state').data });
    // The state the page had is not changed in place.
    expect(have.data).toEqual(before);
  });

  it('a delta that is late (the page has another version now) or names an unknown card: the whole state is asked for', async () => {
    const full = { version: 'v9', data: stateOf() };
    const run = async (have: any, delta: any) => {
      const asked: string[] = [];
      const answer = await client().stateAnswer(
        async (path: string) => {
          asked.push(path);
          return path.includes('delta=1') ? { version: 'v3', from: 'v2', delta } : full;
        },
        have,
        '?version=v2',
      );
      return { asked, answer };
    };
    const late = await run({ version: 'v1', data: stateOf() }, { set: {}, gone: [] });
    expect(late).toEqual({ asked: ['/api/state?version=v2&delta=1', '/api/state'], answer: full });
    const unknown = await run({ version: 'v2', data: stateOf() }, { set: {}, gone: [], columns: { ids: { queue: ['Z'] }, cards: [] } });
    expect(unknown.answer).toBe(full);
  });

  it('a version the server no longer keeps (too far behind, a restart) gets the whole state', () => {
    const b = board(stateOf());
    const { version } = b.get('/api/state');
    for (const v of ['v2', 'v3', 'v4', 'v5']) {
      b.set(v, stateOf({ title: v }));
      b.get('/api/state');
    }
    expect(b.get(`/api/state${query(version)}&delta=1`)).toMatchObject({ data: { title: 'v5' } });
  });

  // data/state.mjs takes its version after both fields are set; this holds the route's own hash of them (api/views.mjs).
  it.each(['notBuilding', 'catalogGroups'])('%s changed under the same state version: a new version, and the page never keeps the old entries', async (field) => {
    const b = board(stateOf({ [field]: ['one'] }));
    const first = b.get('/api/state');
    b.set('v1', stateOf({ [field]: ['two'] }));
    const second = await client().stateAnswer(b.ask, first, query(first.version));
    expect(second.data?.[field]).toEqual(['two']);
    expect(second.version).not.toBe(first.version);
    // Back to the first entries in a new state: counted from what this page has, not from the version's first answer.
    b.set('v2', stateOf({ [field]: ['one'] }));
    const third = await client().stateAnswer(b.ask, second, query(second.version));
    expect(third.data[field]).toEqual(['one']);
    expect(b.asked.every((p) => p.includes('delta=1'))).toBe(true);
  });

  it('cards without a unique id: the columns go whole', () => {
    const twice = { queue: [card('A'), card('A')], built: [] };
    expect(stateDelta(stateOf(), stateOf({ columns: twice }))).toEqual({ set: { columns: twice }, gone: [] });
  });

  it('an unchanged answer is handed on as it is, so the page draws nothing', async () => {
    const same = { version: 'v1', unchanged: true };
    expect(await client().stateAnswer(async () => same, { version: 'v1', data: {} }, '?version=v1')).toBe(same);
  });
});

describe('GET /api/since: kept per window until something it is built from changes (BOARD-LAZY-LOAD-2)', () => {
  function since(dir: string) {
    let built = 0;
    let last: any = null;
    const live = { version: 'v1', now: 1_000_000_000_000, fail: false };
    const ctx = {
      FILE: join(dir, 'queue.json'),
      FOLDER: dir,
      TIME_LOG: join(dir, 'times.jsonl'),
      now: () => live.now,
      state: () => {
        if (live.fail) throw new Error('no state');
        return { version: live.version };
      },
      sinceData: (ask: unknown) => ({ n: ++built, ask }),
      json: (_r: unknown, status: number, body: unknown) => (last = { status, body }),
    };
    const routes = viewRoutes(ctx);
    const get = (q = '') => {
      routes.getSince({}, {}, new URL(`http://x/api/since${q}`));
      return last.body.n;
    };
    return { get, live };
  }
  const inFolder = (run: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'since-'));
    try {
      writeFileSync(join(dir, 'queue.json'), '{}');
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('the same window again is not built again; another window is; the first is still kept', () =>
    inFolder((dir) => {
      const s = since(dir);
      expect([s.get(), s.get(), s.get('?window=7d'), s.get('?window=7d'), s.get('?from=5'), s.get()]).toEqual([1, 1, 2, 2, 3, 1]);
    }));

  it('built again after a new state, a queue, time log or seen mark write, and the next minute', () =>
    inFolder((dir) => {
      const s = since(dir);
      expect(s.get()).toBe(1);
      s.live.version = 'v2';
      expect(s.get()).toBe(2);
      let n = 2;
      for (const f of ['queue.json', 'times.jsonl', 'seen.json']) {
        writeFileSync(join(dir, f), `${f} changed`);
        expect(s.get(), f).toBe(++n);
        expect(s.get(), f).toBe(n);
      }
      s.live.now += 60_000;
      expect(s.get()).toBe(n + 1);
    }));

  it('built again after the archive or the config file is written, changed or removed', () =>
    inFolder((dir) => {
      const config = join(dir, 'my.config.json');
      const before = process.env.QUEUE_CONFIG;
      process.env.QUEUE_CONFIG = config;
      try {
        const s = since(dir);
        expect([s.get(), s.get()]).toEqual([1, 1]);
        let n = 1;
        for (const file of [QARCH.archiveFile(dir), config]) {
          for (const text of ['{}', '{ "a": 1 }']) {
            writeFileSync(file, text);
            expect(s.get(), file).toBe(++n);
          }
          // Removed: everything is as it was for the first answer, so that one is given again.
          rmSync(file);
          expect(s.get(), file).toBe(1);
        }
      } finally {
        if (before === undefined) delete process.env.QUEUE_CONFIG;
        else process.env.QUEUE_CONFIG = before;
      }
    }));

  it('a state that cannot be built: no cache, the answer is built each time', () =>
    inFolder((dir) => {
      const s = since(dir);
      s.live.fail = true;
      expect([s.get(), s.get()]).toEqual([1, 2]);
    }));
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
