// =============================================================
// pluginPanels.test.ts (PLUGIN-PANELS-1): a plugin's panels on the server: the manifest (lib/pluginManifest.js), the runner
// (lib/pluginPanels.js) and the route (queue-board/api/hooks.mjs).
//
// Locks: a plugin that hangs never delays a request; a failed run keeps the last answer with its age; a wrong or too large
// answer is refused with its reason; a plugin that is off has no panel, and its run is stopped. The run is a stand-in. The
// page is in boardPlugins.test.ts, and real processes on a running board are in __tests__/pluginRoutes.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { hookRoutes, pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const PP = require(path.join(LIB, 'pluginPanels.js'));
const PM = require(path.join(LIB, 'pluginManifest.js'));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const PANEL = { name: 'merges', title: 'Merges today', run: ['node', 'panel.mjs'] };
const manifest = (over: Any = {}) => ({ format: 1, name: 'ping', version: '1.0.0', title: 'Ping a room', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['panels'], board: { panels: [PANEL] }, ...over });
/** A project with the plugin ping, on or off. */
function project({ on = true, plugin = manifest(), script = true }: Any = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-panels-')));
  temps.push(root);
  const dir = path.join(root, '.ravenseat', 'hooks', 'ping');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(plugin));
  fs.writeFileSync(path.join(dir, 'index.mjs'), '');
  if (script) fs.writeFileSync(path.join(dir, 'panel.mjs'), '');
  const configFile = path.join(root, 'queue.config.json');
  const turn = (isOn: boolean) => fs.writeFileSync(configFile, JSON.stringify(isOn ? { hooks: { 'after.merge': [{ plugin: 'ping', cmd: ['node', '.ravenseat/hooks/ping/index.mjs'], required: false }] } } : {}));
  turn(on);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  return { root, configFile, folder, turn };
}
const ended = (stdout: unknown, more: Any = {}) => ({ exit: 0, timedOut: false, durationSec: 0.1, tail: [], refused: null, stderr: '', stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), ...more });
/**
 * Until the runs look() has started are called and settled. look() starts a run in a setImmediate, and immediates run in
 * order, so one queued now comes after it. A timer does not: one that is due goes first (CI-4aff35e, a slow runner).
 */
const rest = () => new Promise((r) => setImmediate(r));

/** The route over a project, with a stand-in for the run and a clock the test moves. */
function server(p: Any, run: (o: Any) => Promise<Any>, env: Any = {}) {
  const clock = { at: Date.parse('2026-12-23T12:00:00Z') };
  const calls: Any[] = [];
  const panels = PP.makePanels({ run: (o: Any) => (calls.push(o), run(o)), now: () => clock.at, env });
  const sent: Any[] = [];
  const QUEUE_CONFIG = process.env.QUEUE_CONFIG;
  const ctx = { demoOn: false, MAIN_TREE: p.root, FOLDER: p.folder, json: (_res: Any, status: number, body: Any) => sent.push({ status, body }) };
  const routes = hookRoutes(ctx, { panels }) as Any;
  const ask = async (query = 'panels=1') => {
    process.env.QUEUE_CONFIG = p.configFile;
    try {
      await routes.getPlugins({}, {}, new URL(`http://127.0.0.1/api/plugins?${query}`));
    } finally {
      if (QUEUE_CONFIG === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = QUEUE_CONFIG;
    }
    return sent.at(-1);
  };
  return { ask, calls, clock, ctx };
}

describe('the panels in a plugin\'s file', () => {
  const check = (over: Any) => PM.checkManifest(manifest(over));

  it('are read with their name, title and script; a page still needs a newer Ravenseat', () => {
    const r = check({});
    expect(r.error).toBeNull();
    expect(r.plugin).toMatchObject({ boardParts: false, unknownNeeds: [], panels: [{ name: 'merges', title: 'Merges today', run: ['node', 'panel.mjs'], script: 'panel.mjs' }] });
    expect(check({ board: { pages: [{ title: 'x' }] } }).plugin).toMatchObject({ boardParts: true, panels: [] });
    expect(check({ board: undefined }).plugin.panels).toEqual([]);
  });

  it('a script outside the folder, a name used twice, a missing title and too many panels are refused', () => {
    const panels = (...list: Any[]) => check({ board: { panels: list } }).error;
    expect(panels({ ...PANEL, run: ['node', '../x.mjs'] })).toMatch(/panel merges: the script in run/);
    expect(panels(PANEL, PANEL)).toMatch(/names merges twice/);
    expect(panels({ ...PANEL, title: ' ' })).toMatch(/needs a title/);
    expect(panels({ ...PANEL, name: 'A,b' })).toMatch(/panel/);
    expect(panels(...Array.from({ length: 11 }, (_, i) => ({ ...PANEL, name: `p${i}` })))).toMatch(/at most 10/);
  });
});

describe('an answer', () => {
  const read = (v: unknown) => PP.readAnswer(typeof v === 'string' ? v : JSON.stringify(v));

  it('is a number, a list, a small table or a simple chart', () => {
    expect(read({ kind: 'number', value: 12, unit: 'merges', note: 'since Monday' })).toEqual({ data: { kind: 'number', value: '12', unit: 'merges', note: 'since Monday' } });
    expect(read({ kind: 'list', items: ['a', 2] }).data.items).toEqual(['a', '2']);
    expect(read({ kind: 'table', columns: ['Who', 'N'], rows: [['Ada', 3], ['Bo', null]] }).data.rows).toEqual([['Ada', '3'], ['Bo', '']]);
    expect(read({ kind: 'chart', points: [{ label: 'Mon', value: 0 }, { label: 'Tue', value: 2.5 }] }).data.points[1]).toEqual({ label: 'Tue', value: 2.5 });
  });

  it('of the wrong shape or too large is refused with a plain reason', () => {
    const bad: [unknown, RegExp][] = [
      ['', /printed nothing/],
      ['hello', /not one JSON object/],
      ['[1]', /not one JSON object/],
      [{ kind: 'html', html: 'x' }, /kind must be one of number, list, table, chart/],
      [{ kind: 'number' }, /value/],
      [{ kind: 'number', value: { a: 1 } }, /value/],
      [{ kind: 'list', items: 'a' }, /items/],
      [{ kind: 'list', items: Array(21).fill('a') }, /at most 20/],
      [{ kind: 'table', columns: ['a'], rows: [['1', '2']] }, /as many cells as there are columns/],
      [{ kind: 'table', columns: Array(7).fill('a'), rows: [] }, /at most 6/],
      [{ kind: 'chart', points: [{ label: 'a', value: -1 }] }, /0 or more/],
      [{ kind: 'chart', points: [{ label: 'a', value: '3' }] }, /0 or more/],
      [{ kind: 'number', value: 'x'.repeat(201) }, /at most 200/],
      [{ kind: 'number', value: 1, extra: 'x'.repeat(PP.MAX_BYTES) }, /over 16 KB/],
    ];
    for (const [value, why] of bad) {
      const r = read(value);
      expect(r.data, String(why)).toBeUndefined();
      expect(r.error).toMatch(why);
    }
  });
});

describe('the route: GET /api/plugins?panels=1', () => {
  const N = (value: number) => ended({ kind: 'number', value });

  it('a plugin that hangs never delays a board request', async () => {
    const s = server(project(), () => new Promise(() => {}));
    for (let i = 0; i < 3; i++) {
      const winner = await Promise.race([s.ask(), new Promise((r) => setTimeout(() => r('late'), 2000))]);
      expect(winner).toMatchObject({ status: 200, body: { panels: [{ id: 'ping/merges', title: 'Merges today', data: null, error: null, running: true }] } });
      await rest();
    }
    // The hung run is the only one: no request starts another beside it, and it has a time limit.
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0].timeoutMs).toBe(20_000);
  });

  it('answers with the last answer and asks the plugin again after a minute', async () => {
    let n = 0;
    const p = project();
    const s = server(p, async () => N(++n));
    await s.ask();
    await rest();
    expect((await s.ask()).body.panels[0]).toMatchObject({ data: { value: '1' }, running: false, ageSec: 0 });
    expect(s.calls).toHaveLength(1);
    s.clock.at += 61_000;
    expect((await s.ask()).body.panels[0]).toMatchObject({ data: { value: '1' }, running: true, ageSec: 61 });
    await rest();
    expect((await s.ask()).body.panels[0]).toMatchObject({ data: { value: '2' }, ageSec: 0 });
    // Under pluginPanels.js itself, which ends the script when this process is gone (real processes: pluginRoutes.test.ts).
    expect(s.calls[0]).toMatchObject({ argv: [process.execPath, path.join(LIB, 'pluginPanels.js'), String(process.pid), 'node', '.ravenseat/hooks/ping/panel.mjs'], cwd: p.root });
    expect(s.calls[0].env).toMatchObject({ RAVENSEAT_PLUGIN: 'ping', RAVENSEAT_PLUGIN_PANEL: 'merges' });
  });

  it('a run that is slow, fails or answers wrong keeps the last answer and says why; without one there is only the line', async () => {
    const answers = [N(7), ended('', { exit: null, timedOut: true }), ended('', { exit: 3, stderr: 'at x\nError: no network\n' }), ended('junk'), ended('', { exit: null, refused: 'could not run: ENOENT' })];
    const s = server(project(), async () => answers.shift());
    await s.ask();
    await rest();
    for (const why of [/did not answer in 20 seconds/, /exit 3.*Error: no network/, /not one JSON object/, /ENOENT/]) {
      s.clock.at += 61_000;
      await s.ask();
      await rest();
      const [row] = (await s.ask()).body.panels;
      expect(row.data.value).toBe('7');
      expect(row.error).toMatch(why);
    }
    expect((await s.ask()).body.panels[0].ageSec).toBe(244);

    const none = server(project(), async () => ended('junk'));
    await none.ask();
    await rest();
    expect((await none.ask()).body.panels[0]).toMatchObject({ data: null, error: expect.stringMatching(/not one JSON object/) });
  });

  it('a script that is missing, or a run that throws, is a line and never a failed request', async () => {
    const s = server(project({ script: false }), async () => N(1));
    await s.ask();
    await rest();
    expect((await s.ask()).body.panels[0].error).toMatch(/panel\.mjs is missing/);
    expect(s.calls).toHaveLength(0);
    const t = server(project(), async () => { throw new Error('boom'); });
    await t.ask();
    await rest();
    expect(await t.ask()).toMatchObject({ status: 200, body: { panels: [{ error: expect.stringMatching(/boom/) }] } });
  });

  it('a plugin that is turned off has no panel, its run is stopped, and nothing old comes back', async () => {
    const p = project();
    let stopped = 0;
    let answer: (v: Any) => void = () => {};
    const s = server(p, (o) => new Promise((r) => { answer = r; o.onStop(() => (stopped += 1)); }));
    await s.ask();
    await rest();
    p.turn(false);
    expect((await s.ask()).body.panels).toEqual([]);
    expect(stopped).toBe(1);
    answer(N(1));
    await rest();
    p.turn(true);
    expect((await s.ask()).body.panels[0]).toMatchObject({ data: null, running: true });
  });

  it('runs only what the page asks for: only= names them, not= leaves out', async () => {
    const two = manifest({ board: { panels: [PANEL, { ...PANEL, name: 'time' }] } });
    const s = server(project({ plugin: two }), async () => N(1));
    expect((await s.ask('panels=1&only=ping/time,ping/nope')).body.panels.map((x: Any) => x.id)).toEqual(['ping/time']);
    expect((await s.ask('panels=1&not=ping/time,ping/merges')).body.panels).toEqual([]);
    await rest();
    expect(s.calls.map((c) => c.env.RAVENSEAT_PLUGIN_PANEL)).toEqual(['time']);
  });

  it('an env value is taken out of the data and of the reason, and demo mode refuses', async () => {
    const FAKE = 'fake-token-value-0123456789';
    const plugin = manifest({ env: [{ name: 'PING_PLACE' }] });
    const answers = [ended({ kind: 'list', items: [`x ${FAKE}`] }), ended('', { exit: 1, stderr: `Error: ${FAKE}` })];
    const s = server(project({ plugin }), async () => answers.shift(), { PING_PLACE: FAKE });
    await s.ask();
    await rest();
    s.clock.at += 61_000;
    await s.ask();
    await rest();
    const r = await s.ask();
    expect(r.body.panels[0].data.items[0]).toBe('x [the value of PING_PLACE]');
    expect(r.body.panels[0].error).toMatch(/exit 1/);
    expect(JSON.stringify(r)).not.toContain(FAKE);
    s.ctx.demoOn = true;
    expect(await s.ask()).toMatchObject({ status: 409 });
  });

  it('a plugin whose file does not say "needs": ["panels"], or needs something newer, has its panels listed and never run', async () => {
    for (const needs of [undefined, ['commands'], ['panels', 'from-a-later-version']]) {
      const p = project({ plugin: manifest({ needs }) });
      const s = server(p, async () => N(1));
      expect((await s.ask()).body.panels, String(needs)).toEqual([]);
      await rest();
      expect(s.calls).toHaveLength(0);
      expect((pluginsList({ ...p, env: {} }) as Any).installed[0]).toMatchObject({ panelsRun: false, panels: [{ name: 'merges' }] });
    }
    expect((pluginsList({ ...project(), env: {} }) as Any).installed[0].panelsRun).toBe(true);
  });

  it('a token the script read from a file is taken out of the data, and an env value out of a thrown error', async () => {
    const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_'); // a made-up token in the real form
    const kinds = [
      { kind: 'number', value: token, unit: token, note: token },
      { kind: 'list', items: [`x ${token}`] },
      { kind: 'table', columns: [token], rows: [[token]] },
      { kind: 'chart', points: [{ label: token, value: 2 }] },
    ];
    for (const a of kinds) {
      const r = PP.readAnswer(JSON.stringify(a));
      expect(r.data.kind).toBe(a.kind);
      expect(JSON.stringify(r)).not.toContain(token);
    }
    const FAKE = 'fake-token-value-0123456789';
    const s = server(project({ plugin: manifest({ env: [{ name: 'PING_PLACE' }] }) }), async () => { throw new Error(`boom ${FAKE} ${token}`); }, { PING_PLACE: FAKE });
    await s.ask();
    await rest();
    const { error } = (await s.ask()).body.panels[0];
    expect(error).toMatch(/boom \[the value of PING_PLACE\]/);
    expect(error).not.toContain(token);
  });

  it('the running panels are stopped when the board ends, also at Ctrl+C', async () => {
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
      let stopped = 0;
      const p = project();
      const panels = PP.makePanels({ run: (o: Any) => new Promise(() => o.onStop(() => (stopped += 1))), env: {} });
      const proc = Object.assign(new EventEmitter(), { exit: (c: number) => (codes.push(c), proc.emit('exit', c)) }) as Any;
      const codes: number[] = [];
      PP.stopAtExit(panels.stopAll, proc);
      const plugins = PM.readPlugins(p.root).plugins.map((x: Any) => ({ ...x, on: ['after.merge'] }));
      expect(panels.look(plugins, { root: p.root })).toHaveLength(1);
      await rest();
      expect(stopped).toBe(0);
      proc.emit(signal);
      expect([stopped, codes]).toEqual([1, [code]]);
    }
  });

  it('the list of the Plugins tab names the panels and what each one runs', () => {
    expect((pluginsList({ ...project(), env: {} }) as Any).installed[0].panels).toEqual([{ name: 'merges', title: 'Merges today', run: 'node panel.mjs' }]);
  });
});
