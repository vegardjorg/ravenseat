// =============================================================
// queueBoardHooks.test.ts: the board's Hooks panel (HOOKS-BOARD-1): queue-board/api/hooks.mjs and the pure part of
// queue-board/board/hooks.js.
//
// Locks: (1) the list shape: every catalog sample with event, purpose, blockable, on/off, the copy state and the last
// run from hooks.log, and the project's own hooks as read-only rows; (2) enable then disable on a temp project goes
// through lib/hookCatalog.js (the same code as `ravenseat hooks enable|disable`); (3) env variables are sent as
// set / not set only, never their value; (4) demo mode refuses both routes. Unit level: no server, no child process.
// =============================================================
import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { hooksList, hooksToggle, hookRoutes, sampleEnv, shownCmd, lastRuns, DEMO_REFUSAL } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

const require = createRequire(import.meta.url);
const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const HC = require(path.join(ORCH, 'lib', 'hookCatalog.js'));
const V = require(path.join(ORCH, 'queue-board', 'board', 'hooks.js'));

const temps: string[] = [];
function project(config: Record<string, unknown> = { baseBranch: 'main' }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-boardhooks-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  const folder = path.join(root, '.queue');
  fs.mkdirSync(folder);
  return { root, configFile, folder };
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});
const readConfig = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
type Sample = { name: string; on: boolean; blocking: boolean; copy: string; env: { name: string; set: boolean }[]; last: unknown };

describe('GET list shape', () => {
  it('lists every catalog sample off, with event, purpose and blockable, and no own hooks on a fresh project', () => {
    const p = project();
    const r = hooksList({ ...p, env: {} });
    expect(r.ok).toBe(true);
    expect(r.configError).toBeNull();
    expect(r.samples.map((s: { name: string }) => s.name)).toEqual(HC.SAMPLES.map((s: { name: string }) => s.name));
    for (const s of r.samples) {
      const c = HC.sampleFor(s.name);
      expect(s).toMatchObject({ event: c.event, purpose: c.purpose, blockable: c.blockable, on: false, blocking: false, copy: 'none', shipped: true, last: null });
    }
    expect(r.own).toEqual([]);
  });

  it('shows own hooks read only, marks an edited copy, and takes the last run per hook from hooks.log', () => {
    const p = project({
      hooks: {
        'after.merge': [{ cmd: ['node', 'scripts/notify.mjs'], required: true }],
        'before.merge': [{ cmd: ['node', '.ravenseat/hooks/diff-hygiene.mjs', '--block'], required: false }],
      },
    });
    fs.mkdirSync(path.join(p.root, '.ravenseat', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(p.root, '.ravenseat', 'hooks', 'diff-hygiene.mjs'), '// my own version\n');
    const rows = [
      { time: '2026-12-18T10:00:00.000Z', event: 'before.merge', hook: 'diff-hygiene.mjs', result: 'crashed', exit: 1 },
      'not json',
      { time: '2026-12-18T11:00:00.000Z', event: 'before.merge', hook: 'diff-hygiene.mjs', result: 'ok', exit: 0, note: '"2 notes"' },
      { time: '2026-12-18T09:00:00.000Z', event: 'after.merge', hook: 'notify.mjs', result: 'timeout', exit: null },
    ];
    fs.writeFileSync(path.join(p.folder, 'hooks.log'), rows.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n');
    const r = hooksList({ ...p, env: {} });
    const d = r.samples.find((s: Sample) => s.name === 'diff-hygiene');
    expect(d).toMatchObject({ on: true, blocking: true, copy: 'edited' });
    expect(d.last).toEqual({ time: '2026-12-18T11:00:00.000Z', result: 'ok', exit: 0, note: '"2 notes"' });
    expect(r.own).toEqual([
      { event: 'after.merge', name: 'notify.mjs', cmd: 'node scripts/notify.mjs', required: true, last: { time: '2026-12-18T09:00:00.000Z', result: 'timeout', exit: null, note: null } },
    ]);
    const view = V.hooksView(r);
    expect(view.onCount).toBe(1);
    expect(view.samples.find((s: { name: string }) => s.name === 'diff-hygiene').marks).toEqual(['On', 'Blocks', 'Edited by you']);
    expect(view.own[0].lastText).toBe('Last run at 2026-12-18 09:00: timed out.');
  });

  it('reports a broken config instead of throwing', () => {
    const p = project();
    fs.writeFileSync(p.configFile, '{ broken');
    const r = hooksList({ ...p, env: {} });
    expect(r.configError).toMatch(/not valid JSON/);
    expect(r.samples.every((s: Sample) => !s.on)).toBe(true);
  });
});

describe('enable then disable round trip', () => {
  it('runs hookCatalog: on copies the sample and wires it, off removes the entry and keeps the file', () => {
    const p = project();
    const on = hooksToggle({ name: 'migration-safety', on: true, block: true }, p);
    expect(on.status).toBe(200);
    expect(on.answer.ok).toBe(true);
    expect(readConfig(p.configFile).hooks['before.merge']).toEqual([{ cmd: ['node', '.ravenseat/hooks/migration-safety.mjs', '--block'], required: false }]);
    const file = path.join(p.root, '.ravenseat', 'hooks', 'migration-safety.mjs');
    expect(fs.readFileSync(file, 'utf8')).toBe(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'migration-safety.mjs'), 'utf8'));
    const listed = hooksList({ ...p, env: {} }).samples.find((s: Sample) => s.name === 'migration-safety');
    expect(listed).toMatchObject({ on: true, blocking: true, copy: 'same' });

    const off = hooksToggle({ name: 'migration-safety', on: false }, p);
    expect(off.status).toBe(200);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    expect(hooksList({ ...p, env: {} }).samples.find((s: Sample) => s.name === 'migration-safety').on).toBe(false);
  });

  it('a sample on several events: on wires each of them, off removes each of them', () => {
    const p = project();
    const { events } = HC.SAMPLES.find((x: { name: string }) => x.name === 'jira-sync');
    expect(events.length).toBeGreaterThan(1);
    expect(hooksToggle({ name: 'jira-sync', on: true }, p).status).toBe(200);
    expect(Object.keys(readConfig(p.configFile).hooks).sort()).toEqual([...events].sort());
    expect(hooksToggle({ name: 'jira-sync', on: false }, p).status).toBe(200);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
  });

  it('refuses an unknown sample, a non-boolean on and --block on a sample that never blocks, writing nothing', () => {
    const p = project();
    const before = fs.readFileSync(p.configFile, 'utf8');
    expect(hooksToggle({ name: '../evil', on: true }, p).status).toBe(400);
    expect(hooksToggle({ name: 'diff-hygiene', on: 'yes' }, p).status).toBe(400);
    expect(hooksToggle({ name: 'slack-queue-idle', on: true, block: true }, p).status).toBe(400);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
  });
});

describe('env shown as set or not set, never the value', () => {
  it('reads the variable names from the shipped samples', () => {
    expect(sampleEnv(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'ntfy-owner-needed.mjs'), 'utf8'))).toEqual(['NTFY_TOPIC']);
    expect(sampleEnv(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'slack-queue-idle.mjs'), 'utf8'))).toEqual(['SLACK_WEBHOOK_URL']);
    expect(sampleEnv(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'diff-hygiene.mjs'), 'utf8'))).toEqual([]);
  });

  it('sends { name, set } only; the value is nowhere in the answer', () => {
    const p = project();
    const secret = 'fake-https://hooks.example/T000/B000/XXXX';
    const r = hooksList({ ...p, env: { SLACK_WEBHOOK_URL: secret, NTFY_TOPIC: '' } });
    expect(r.samples.find((s: Sample) => s.name === 'slack-queue-idle').env).toEqual([{ name: 'SLACK_WEBHOOK_URL', set: true }]);
    expect(r.samples.find((s: Sample) => s.name === 'ntfy-owner-needed').env).toEqual([{ name: 'NTFY_TOPIC', set: false }]);
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(JSON.stringify(V.hooksView(r))).not.toContain(secret);
  });
});

describe('own hook commands shown redacted', () => {
  // KS-S62 (review KS-S57 tests L2): fail closed. A redaction that fails gives storeText's WITHHELD text, and the page
  // shows that, never the raw command. The shared module's storeText is swapped by hand and put back.
  it('a failed redaction shows the WITHHELD text, never the raw command', () => {
    const ST = require(path.join(ORCH, 'lib', 'storeText.js'));
    const saved = ST.storeText;
    ST.storeText = () => ST.WITHHELD;
    try {
      const out = shownCmd(['node', 'n.mjs', 'https://hooks.example/fake-secret-path']);
      expect(out).toBe(ST.WITHHELD);
      expect(out).not.toContain('fake-secret-path');
    } finally {
      ST.storeText = saved;
    }
  });

  // KS-S62 r2 (review tests L2): storeText gets at most 4000 characters, so a long command is never redacted in full
  // only to be cut later; a URL straddling the cut reaches it as its first part only.
  it('storeText receives the command cut to 4000 characters', () => {
    const ST = require(path.join(ORCH, 'lib', 'storeText.js'));
    const saved = ST.storeText;
    const got: string[] = [];
    ST.storeText = (t: string) => (got.push(t), saved(t));
    try {
      shownCmd(['x'.repeat(3980), 'https://hooks.example/T000/B000/fakewebhookpath']);
      expect(got).toHaveLength(1);
      expect(got[0]).toHaveLength(4000);
      expect(got[0].endsWith(' https://hooks.examp')).toBe(true);
    } finally {
      ST.storeText = saved;
    }
  });

  it('cuts URLs to scheme and host, redacts name=value secrets and control characters, and never sends the raw value', () => {
    const hookPath = ['T000', 'B000', 'fakewebhookpath0000000000'].join('/');
    const token = 'fake-tok3n-0123456789abcdef';
    expect(shownCmd(['node', 'n.mjs', `https://hooks.example/services/${hookPath}?x=1`, `--token=${token}`, 'a\r\nb'])).toBe('node n.mjs https://hooks.example/… --token=[REDACTED:generic-secret] a  b');
    expect(shownCmd(['curl', 'https://user:pw@host.example:8443'])).toBe('curl https://host.example:8443/…');
    expect(shownCmd(['node', 'a.mjs', 'https://plain.example'])).toBe('node a.mjs https://plain.example');
    expect(shownCmd(['node', 'x'.repeat(400)])).toHaveLength(300);
    // KS-S62 (review KS-S57 tests L2): an upper case scheme is cut the same way. (The 4000-character slice is checked
    // on what storeText receives, in the next test: the shown text is cut to 300 anyway.)
    expect(shownCmd(['node', `HTTPS://Hooks.Example/${hookPath}`])).toBe('node HTTPS://Hooks.Example/…');
    const p = project({ hooks: { 'after.merge': [{ cmd: ['node', 'scripts/notify.mjs', `https://hooks.example/${hookPath}`], required: false }] } });
    const r = hooksList({ ...p, env: {} });
    expect(r.own[0].cmd).toBe('node scripts/notify.mjs https://hooks.example/…');
    expect(JSON.stringify(r)).not.toContain(hookPath);
  });
});

describe('board console line', () => {
  it('logs a sample name only after the catalog check, so a request cannot forge a line', () => {
    const p = project();
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (s: string) => void lines.push(s);
    try {
      const routes = hookRoutes({ demoOn: false, MAIN_TREE: p.root, FOLDER: p.folder, json: () => undefined });
      routes.hooks({ name: 'evil\r\n12:00:00 hooks enable diff-hygiene: ok', on: true });
      routes.hooks({ name: 'diff-hygiene', on: 'yes' });
    } finally {
      console.log = realLog;
    }
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => !/[\r\n]/.test(l))).toBe(true);
    expect(lines[0]).toMatch(/ hooks enable \(unknown sample\): failed$/);
    expect(lines[1]).toMatch(/ hooks disable diff-hygiene: failed$/);
  });
});

describe('demo mode off', () => {
  it('refuses GET and POST with 409 and writes nothing', () => {
    const p = project();
    const before = fs.readFileSync(p.configFile, 'utf8');
    const sent: { status: number; body: { ok: boolean; message: string } }[] = [];
    const ctx = {
      demoOn: true,
      MAIN_TREE: p.root,
      FOLDER: p.folder,
      json: (_res: unknown, status: number, body: { ok: boolean; message: string }) => sent.push({ status, body }),
    };
    const routes = hookRoutes(ctx);
    routes.getHooks({}, {});
    expect(sent).toEqual([{ status: 409, body: { ok: false, message: DEMO_REFUSAL } }]);
    expect(routes.hooks({ name: 'diff-hygiene', on: true })).toEqual({ status: 409, answer: { ok: false, message: DEMO_REFUSAL } });
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
  });
});

describe('the page texts', () => {
  it('words a missing run, an error answer and the marks', () => {
    expect(V.lastRunText(null)).toBe('Last run: none in the hook log yet.');
    expect(V.lastRunText({ time: '2026-12-18T08:30:00Z', result: 'crashed', exit: 2, note: null })).toBe('Last run at 2026-12-18 08:30: crashed (exit 2).');
    expect(V.hooksView({ ok: false, message: 'Not in demo mode' })).toEqual({ error: 'Not in demo mode' });
    expect(V.hooksView({ ok: true })).toEqual({ error: expect.stringMatching(/no hook list/) });
    expect(V.sampleMarks({ on: false, blocking: false, copy: 'none', shipped: true })).toEqual(['Off']);
  });

  it('lastRuns keeps the newest row per event and hook', () => {
    const m = lastRuns('{"event":"a","hook":"x","result":"ok"}\n{"event":"a","hook":"x","result":"crashed","exit":1}\n');
    expect(m.get('a x')).toMatchObject({ result: 'crashed', exit: 1 });
  });
});

// ---- FIX-HOOKS-SAMPLES-1 (external review 18.12): multi-event samples and the toggle race ----

/** A drawn node from the stub el(): its tag, attributes and flattened children. */
type Node = { tag: string; attrs: Record<string, unknown>; children: (Node | string)[] };
const texts = (n: unknown): string[] => {
  if (n == null) return [];
  if (typeof n === 'string') return [n];
  if (Array.isArray(n)) return n.flatMap(texts);
  const o = n as Node;
  return [...(typeof o.attrs?.text === 'string' ? [o.attrs.text] : []), ...texts(o.children)];
};
const codes = (n: unknown): string[] => {
  if (n == null || typeof n === 'string') return [];
  if (Array.isArray(n)) return n.flatMap(codes);
  const o = n as Node;
  return [...(o.tag === 'code' && typeof o.attrs.text === 'string' ? [o.attrs.text] : []), ...codes(o.children)];
};

/**
 * A document stand-in for the board's own el(): its nodes keep what el() sets (Node above), and append() does what the
 * browser's does with a value that is no node: it becomes text (an array with an element in it gives
 * ",[object HTMLElement]").
 */
const fakeDocument = {
  getElementById: () => null,
  createElement: (tag: string) => {
    const attrs: Record<string, unknown> = {};
    const children: unknown[] = [];
    return {
      tag,
      attrs,
      children,
      style: { setProperty: () => undefined },
      addEventListener: () => undefined,
      setAttribute: (k: string, v: unknown) => void (attrs[k] = v),
      append: (x: unknown) => void children.push(x && typeof x === 'object' && 'tag' in x ? x : String(x)),
      set className(v: string) {
        attrs.class = v;
      },
      set textContent(v: string) {
        attrs.text = v;
      },
      get id() {
        return attrs.id;
      },
      toString: () => '[object HTMLElement]',
    };
  },
};
/** The real el() of board/core.js, cut out of the script (the rest of it needs the whole page). */
const realEl = (() => {
  const src = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'core.js'), 'utf8').replace(/\r\n/g, '\n');
  const cut = /^function el\([\s\S]*?\n\}\n/m.exec(src);
  if (!cut) throw new Error('el() not found in board/core.js');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('document', `${cut[0]}\nreturn el;`)(fakeDocument) as (tag: string, attrs: object | null, ...children: unknown[]) => Node;
})();

/**
 * board/hooks.js with its browser globals stubbed (no DOM, no server): the real el() on the document stand-in, the panel
 * records each draw, and `shows` says what the panel holds ("hooks" after a hooks draw; a test sets "card" to navigate
 * away).
 */
function boardPage(get: () => Promise<unknown>) {
  const drawn: unknown[][] = [];
  const panel = {
    hidden: false,
    scrollTop: 0,
    shows: 'none',
    querySelector: (sel: string) => (sel === '[data-hooks]' && panel.shows === 'hooks' ? {} : null),
    replaceChildren: (...c: unknown[]) => {
      drawn.push(c);
      panel.shows = 'hooks';
    },
  };
  const api = async (_url: string, body?: unknown) => (body ? { ok: true } : get());
  const noop = () => undefined;
  const src = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'hooks.js'), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const make = new Function('api', 'message', 'panel', 'document', 'el', 'icon', 'closePanel', 'openSettings', 'demoOn', 't', 'showPanel', `${src}\n;return { setHook, openHooks, hookSampleView, hooksView };`);
  const page = make(api, noop, panel, fakeDocument, realEl, () => ({ tag: 'svg', attrs: {}, children: [] }), noop, noop, () => false, {}, noop);
  return { page, panel, drawn };
}

describe('multi-event samples on the board', () => {
  it('lists every event of a multi-event sample, on when any event runs it, with the newest run over its events', () => {
    const p = project({ hooks: { 'after.push': [{ cmd: ['node', '.ravenseat/hooks/linear-sync.mjs'], required: false }] } });
    const rows = [
      { time: '2026-12-18T09:00:00.000Z', event: 'task.added', hook: 'linear-sync.mjs', result: 'ok', exit: 0 },
      { time: '2026-12-18T12:00:00.000Z', event: 'after.push', hook: 'linear-sync.mjs', result: 'crashed', exit: 1 },
      { time: '2026-12-18T10:00:00.000Z', event: 'after.merge', hook: 'linear-sync.mjs', result: 'ok', exit: 0 },
    ];
    fs.writeFileSync(path.join(p.folder, 'hooks.log'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const r = hooksList({ ...p, env: {} });
    const s = r.samples.find((x: Sample) => x.name === 'linear-sync');
    expect(s).toMatchObject({ events: ['task.added', 'after.merge', 'after.push'], onEvents: ['after.push'], on: true, blocking: false });
    expect(s.last).toMatchObject({ time: '2026-12-18T12:00:00.000Z', result: 'crashed' });
    // Enable wires all three; disable removes all three.
    const q = project();
    expect(hooksToggle({ name: 'linear-sync', on: true }, q).status).toBe(200);
    expect(hooksList({ ...q, env: {} }).samples.find((x: Sample) => x.name === 'linear-sync').onEvents).toEqual(['task.added', 'after.merge', 'after.push']);
    // The page draws each event as its own code mark, once: the switch does not name them again (BOARD-SETTINGS-1).
    const view = V.hooksView(r).samples.find((x: { name: string }) => x.name === 'linear-sync');
    expect(view.events).toEqual(['task.added', 'after.merge', 'after.push']);
    const row = boardPage(async () => r).page.hookSampleView(view);
    // The name line's code marks are the events (the env names come later, in the "Needs:" line).
    expect(codes(row.children[0])).toEqual(['task.added', 'after.merge', 'after.push']);
    expect(texts(row)).toContain(' On for this project');
    expect(texts(row).join('').match(/after\.push/g)).toHaveLength(1);
    // An older server with `event` only still draws its one event.
    expect(V.hooksView({ ok: true, samples: [{ name: 'x', event: 'queue.idle', env: [] }], own: [] }).samples[0].events).toEqual(['queue.idle']);
  });
});

// FIX-REVIEW-1812C-1 (H1): the browser showed ",[object HTMLElement]" where the event and env names belong.
describe('event and env names in the Hooks panel, drawn with the real el()', () => {
  it('are code elements with separators between them, never "[object HTMLElement]" text', () => {
    const p = project();
    const view = V.hooksView(hooksList({ ...p, env: { LINEAR_API_KEY: 'fake-key' } })).samples.find((x: { name: string }) => x.name === 'linear-sync');
    const row = boardPage(async () => null).page.hookSampleView(view);
    expect(texts(row).join('')).not.toContain('[object');
    expect(texts(row.children[0]).join('')).toContain('task.added, after.merge, after.push');
    expect(view.env.length).toBeGreaterThan(1);
    expect(codes(row)).toEqual(['task.added', 'after.merge', 'after.push', ...view.env.map((e: { name: string }) => e.name)]);
    expect(texts(row).join('')).toContain('LINEAR_API_KEY (set), ');
  });

  it('el() flattens children at any depth and leaves null and false out', () => {
    const e = realEl('p', null, 'a', [null, ['b', [realEl('code', { text: 'c' }), false]]]);
    expect(texts(e)).toEqual(['a', 'b', 'c']);
    expect(codes(e)).toEqual(['c']);
  });
});

describe('the toggle race', () => {
  async function toggleThenAnswer(navigateAway: boolean) {
    const p = project();
    const list = hooksList({ ...p, env: {} });
    const pending: ((v: unknown) => void)[] = [];
    const b = boardPage(() => new Promise((r) => pending.push(r)));
    const opening = b.page.openHooks();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!(list);
    await opening;
    const before = b.drawn.length;
    const error = { hidden: true, textContent: '' };
    const toggling = b.page.setHook('diff-hygiene', true, false, 'hooks-switch-diff-hygiene', error);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    if (navigateAway) b.panel.shows = 'card';
    pending.shift()!(list);
    await toggling;
    return { drawnAfter: b.drawn.length - before, shows: b.panel.shows };
  }

  it('a toggle whose list comes back after navigating away does not draw into the other panel', async () => {
    expect(await toggleThenAnswer(true)).toEqual({ drawnAfter: 0, shows: 'card' });
  });

  it('a toggle on the open Hooks page still redraws it', async () => {
    expect(await toggleThenAnswer(false)).toEqual({ drawnAfter: 1, shows: 'hooks' });
  });
});
