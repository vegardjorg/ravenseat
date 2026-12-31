// =============================================================
// pluginCreate.test.ts: lib/pluginCreate.js (`ravenseat plugins new` and `plugins test <name>`, PLUGIN-CREATE-1) and the
// Plugins tab's part of queue-board/api/hooks.mjs.
//
// Locks: (1) a new plugin runs green with no edits, for each direct event and for watched ones; (2) a name that is taken or
// not allowed gives one line and writes nothing; (3) a test run says first that it is real, is stopped at the time limit,
// and shows no env value; (4) the read route gives only files in the plugin folder; (5) the fetch route does nothing
// without the commit that was shown; (6) every route is refused in demo mode (the key: pluginRoutes.test.ts).
// Two tests start node: a template that is green has to be run, and so has a script that hangs. The network is a stand-in.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cmdHooks, hooksMain, parseHooksArgs } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';
import { hookRoutes, hooksList, pluginAction, pluginLog, pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

const require = createRequire(import.meta.url);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const PC = require(path.join(LIB, 'pluginCreate.js'));
const HC = require(path.join(LIB, 'hookCatalog.js'));
const PE = require(path.join(LIB, 'pluginEvents.js'));
const UH = require(path.join(LIB, 'userHooks.js'));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
function project(config: Any = { baseBranch: 'main' }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-create-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify(config));
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  return { root, configFile, folder };
}
const readConfig = (p: Any) => JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
const dirOf = (p: Any, name: string) => path.join(p.root, '.ravenseat', 'hooks', name);
const made = async (p: Any, name = 'my-plugin', event = 'after.merge') => {
  const r = await PC.createPlugin({ name, event }, p);
  expect(r.line).toBeUndefined();
  return dirOf(p, name);
};
/** A stand-in for the run: keeps what it was started with. */
const stub = (answer: Any = {}) => {
  const calls: Any[] = [];
  const run = async (o: Any) => (calls.push(o), { exit: 0, timedOut: false, durationSec: 0.1, tail: [], refused: null, stdout: '', stderr: '', ...answer });
  return { calls, run };
};
const FAKE = 'fake-webhook-value-0123456789';

describe('plugins new', () => {
  it('a new plugin runs green with plugins test with no edits, for each event', async () => {
    const p = project();
    const events = [...UH.EVENTS, '*', 'gate.*', 'task.merged', 'log.undone'];
    const results = await Promise.all(
      events.map(async (event: string, i: number) => {
        await made(p, `new-${i}`, event);
        return PC.testPlugin(`new-${i}`, {}, { root: p.root, cfg: readConfig(p) });
      }),
    );
    for (const [i, r] of results.entries()) {
      expect(r, events[i]).toMatchObject({ ok: true, green: true, event: events[i], exit: 0, junk: false });
      expect(PE.isWatch(events[i]) ? r.stderr.length : r.note?.length, events[i]).toBeGreaterThan(0);
      expect(JSON.stringify(r), events[i]).not.toMatch(/undefined|NaN/);
    }
    const { plugins, problems } = HC.installedPlugins({ root: p.root });
    expect(problems).toEqual([]);
    expect(plugins).toHaveLength(events.length);
    for (const [i, event] of events.entries()) expect(HC.enableSample(`new-${i}`, p).code, event).toBe(0);
    expect(UH.readHooks(readConfig(p)).errors).toEqual([]);
  }, 60_000);

  // The run above starts node for a few watched names. The rest get the same script, and a sample they take.
  it('every name that can be watched gives the same script and a test with an event it takes', async () => {
    const p = project();
    const names = [...new Set([...Object.values(PE.PUBLIC), ...PE.QUEUE_NAMES, ...PE.GROUPS.map((g: string) => `${g}.*`), '*', 'log.sample'])] as string[];
    expect(names.length).toBeGreaterThan(20);
    const scripts = new Set<string>();
    const { calls, run } = stub();
    for (const [i, event] of names.entries()) {
      const dir = await made(p, `watch-${i}`, event);
      scripts.add(fs.readFileSync(path.join(dir, 'index.mjs'), 'utf8').replaceAll(`watch-${i}`, 'NAME').replace(`(${event})`, '(EVENT)'));
      expect(await PC.testPlugin(`watch-${i}`, {}, { root: p.root, run }), event).toMatchObject({ ok: true, green: true, event });
      const { events } = JSON.parse(calls[i].input);
      expect(events, event).toHaveLength(1);
      expect(PE.takes([event], events[0].name), event).toBe(true);
    }
    expect(scripts.size).toBe(1);
  });

  it('a name that is taken or not allowed, and an unknown event, give one plain line and write nothing', async () => {
    const p = project({ plugins: { recorded: { on: false } }, hooks: { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/wired/index.mjs'] }] } });
    fs.mkdirSync(dirOf(p, 'taken'), { recursive: true });
    const before = fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'));
    const cases: [Any, Any, RegExp][] = [
      ['taken', 'after.merge', /already there/],
      ['recorded', 'after.merge', /already added/],
      ['wired', 'after.merge', /plugins disable wired/],
      ['diff-hygiene', 'after.merge', /sample/],
      ['stats', 'after.merge', /ravenseat command/],
      ['con', 'after.merge', /device name/],
      ['My-Plugin', 'after.merge', /lower case/],
      ['../out', 'after.merge', /lower case/],
      ['', 'after.merge', /needs a name/],
      [undefined, 'after.merge', /needs a name/],
      ['good', 'after.lunch', /Unknown event after\.lunch/],
      ['good', undefined, /needs an event/],
    ];
    for (const [name, event, line] of cases) {
      const r = await PC.createPlugin({ name, event }, p);
      expect(r.ok, String(name)).toBe(false);
      expect(r.line, String(name)).toMatch(line);
      expect(r.line, String(name)).toMatch(/Nothing was changed\.$/);
      expect(r.line.includes('\n'), String(name)).toBe(false);
    }
    expect(fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'))).toEqual(before);
    expect(fs.existsSync(path.join(p.root, '.ravenseat', 'out'))).toBe(false);
  });

  it('what the user wants goes in the text for Claude, never in a file', async () => {
    const p = project();
    const r = await PC.createPlugin({ name: 'my-plugin', event: 'after.push', want: '*/ post it\nto us' }, p);
    for (const part of ['my-plugin', 'after.push', '*/ post it\nto us', r.folder]) expect(r.claude).toContain(part);
    const pages = r.claude.match(/^- (.+\.md)/gm).map((l: string) => l.slice(2));
    expect(pages).toHaveLength(2);
    for (const page of pages) expect(fs.existsSync(page), page).toBe(true);
    for (const f of r.files) expect(fs.readFileSync(path.join(r.folder, f), 'utf8')).not.toContain('post it');
    expect(readConfig(p).hooks).toBeUndefined();
  });

  it('the command makes one, and is refused from a track', async () => {
    const p = project();
    const lines: string[] = [];
    const main = (args: string[], more: Any = {}) => hooksMain(args, { cfg: readConfig(p), ...p, out: (l: string) => lines.push(l), env: {}, ...more });
    expect(await main(['new', 'my-plugin', '--event', 'after.merge', '--want', 'a ping'], { trackHere: 'queue/A-1' })).toBe(1);
    expect(fs.existsSync(dirOf(p, 'my-plugin'))).toBe(false);
    expect(await main(['new', 'my-plugin', '--event', 'after.merge', '--want', 'a ping'])).toBe(0);
    expect(lines.join('\n')).toMatch(/ravenseat plugins test my-plugin[\s\S]*a ping/);
    expect(await main(['new', 'my-plugin', '--event', 'after.merge'])).toBe(1);
    expect(await main(['new', 'other'])).toBe(2);
  });
});

describe('plugins test <name>', () => {
  it('a test run that hangs is stopped at its time limit, and that is said', async () => {
    const p = project();
    const dir = await made(p);
    const file = path.join(dir, 'ravenseat-plugin.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), timeoutSec: 1 }));
    fs.writeFileSync(path.join(dir, 'index.mjs'), 'setInterval(() => {}, 1000);\n');
    const r = await PC.testPlugin('my-plugin', {}, { root: p.root });
    expect(r).toMatchObject({ ok: true, green: false, timedOut: true, limitSec: 1 });
    expect(PC.testLines(r)[0]).toMatch(/STOPPED at its time limit \(1 s\)/);
  }, 30_000);

  it('says that it is a real run before it runs', async () => {
    const p = project();
    await made(p);
    const { calls, run } = stub();
    const plan = await PC.planTest('my-plugin', {}, { root: p.root });
    expect(plan.warning).toMatch(/for real/);
    const first = await pluginAction({ do: 'test', name: 'my-plugin' }, { ...p, run });
    expect(first.answer).toMatchObject({ ok: true, ran: false, warning: plan.warning });
    expect(calls).toHaveLength(0);
    const second = await pluginAction({ do: 'test', name: 'my-plugin', run: true }, { ...p, run });
    expect(second.answer).toMatchObject({ ran: true, green: true });
    expect(calls).toHaveLength(1);
    const lines: string[] = [];
    await hooksMain(['test', 'my-plugin', '--task', 'NO-1'], { cfg: {}, root: p.root, out: (l: string) => lines.push(l) });
    expect(lines).toEqual(['Unknown task NO-1.']);
  });

  it('is refused from a track worktree before anything runs; hooks test <event> is as before', async () => {
    const p = project();
    const dir = await made(p);
    fs.writeFileSync(path.join(dir, 'index.mjs'), `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(path.join(p.root, 'ran'))}, 'x');\n`);
    const lines: string[] = [];
    const out = (l: string) => lines.push(l);
    expect(await hooksMain(['test', 'my-plugin'], { cfg: readConfig(p), root: p.root, out, env: process.env, trackHere: 'queue/A-1' })).toBe(1);
    const was = process.exitCode;
    try {
      const command = (...args: string[]) =>
        cmdHooks({ context: { a: ['plugins', ...args], CONFIG: readConfig(p), KK: { configFile: () => p.configFile }, MAIN_TREE: p.root, read: () => null }, trackBranchHere: () => 'queue/A-1', out });
      expect(await command('test', 'my-plugin')).toBe(1);
      expect(lines).toHaveLength(2);
      for (const l of lines) expect(l).toMatch(/plugins test cannot be run from inside a track worktree \(branch queue\/A-1\).*Nothing was run\.$/);
      expect(await command('test', 'after.merge')).toBe(0);
      expect(lines[2]).toMatch(/^No hook set for after\.merge/);
    } finally {
      process.exitCode = was;
    }
    expect(fs.existsSync(path.join(p.root, 'ran'))).toBe(false);
  });

  it('gives it its folder, its time limit and a real task; shows no env value, also not one that was cut', async () => {
    const p = project();
    const dir = await made(p);
    const file = path.join(dir, 'ravenseat-plugin.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), env: [{ name: 'MY_PLACE' }] }));
    const env = { PATH: 'x', MY_PLACE: FAKE, OTHER_TOKEN: `${FAKE}-2` };
    const note = `${'a'.repeat(285)} ${FAKE}`; // the note is cut inside the value
    const { calls, run } = stub({ exit: 3, stdout: JSON.stringify({ note }), stderr: `sent to ${FAKE}\nwith ${FAKE}-2\n` });
    const task = { id: 'A-1', title: 'Real', class: 'K', owned_files: [] };
    const r = await PC.testPlugin('my-plugin', { task }, { root: p.root, env, run });
    expect(calls[0]).toMatchObject({ cwd: p.root, timeoutMs: 30_000, env: { RAVENSEAT_PLUGIN_DIR: dir, RAVENSEAT_HOOK_EVENT: 'after.merge', MY_PLACE: FAKE } });
    expect(JSON.parse(calls[0].input).task).toMatchObject({ id: 'A-1', branch: 'queue/A-1' });
    expect(r).toMatchObject({ green: false, exit: 3 });
    expect(JSON.stringify(r)).not.toContain(FAKE.slice(0, 12));
    expect(r.stderr[1]).toBe('with [the value of OTHER_TOKEN]');
  });

  it('masks a value with more lines, one at a cut, and one whose name is in another case on Windows', async () => {
    const p = project();
    await made(p);
    const LINES = ['fake-line-one-0123', 'ab', 'fake-line-two-4567'];
    const env = { MY_KEY: LINES.join('\n') };
    const { run } = stub({ exit: 1, stderr: `it says\n${LINES.join('\n')}\nand ${LINES[2]} alone\n` });
    const r = await PC.testPlugin('my-plugin', {}, { root: p.root, env, run });
    expect(r.stderr).toEqual(['it says', '[the value of MY_KEY]', 'and [the value of MY_KEY] alone']);

    const mask = PC.masker(['my_place'], { MY_PLACE: FAKE }, { platform: 'win32' });
    expect(mask(`to ${FAKE}`)).toBe('to [the value of MY_PLACE]');
    expect(PC.masker(['my_place'], { MY_PLACE: FAKE }, { platform: 'linux' })(FAKE)).toBe(FAKE);
    expect(mask(`cut at the end ${FAKE.slice(0, 9)}`)).toBe('cut at the end [the value of MY_PLACE]');
    expect(mask(`"cut with a sign ${FAKE.slice(0, 5)}…"`)).toBe('"cut with a sign [the value of MY_PLACE]…"');
    expect(mask(`${FAKE.slice(-9)} cut at the start`)).toBe('[the value of MY_PLACE] cut at the start');
    expect(mask('nothing to hide')).toBe('nothing to hide');
  });

  it('a setting with a secret-like name and a plain value does not break the answer', async () => {
    const p = project();
    await made(p);
    const env = { X_AUTH_ENABLED: 'true', KEY_ROTATION: 'false', TOKEN_LIMIT: '4000', DB_PASS: '48151623' };
    const { run } = stub({ stdout: '{"note":"it is true","extra":true,"n":4000,"other":false}', stderr: 'pin 48151623' });
    const r = await PC.testPlugin('my-plugin', {}, { root: p.root, env, run });
    expect(r).toMatchObject({ green: true, junk: false, note: 'it is true' });
    // A number can be a password: the answer is read, and what is shown still hides it.
    expect(r.stderr).toEqual(['pin [the value of DB_PASS]']);
    const pin = await PC.testPlugin('my-plugin', {}, { root: p.root, env, run: stub({ stdout: '{"note":"pin 48151623","n":48151623}' }).run });
    expect(pin).toMatchObject({ junk: false, note: 'pin [the value of DB_PASS]' });
  });

  it('a real secret value and each name under env stay masked, also a plain value of a listed name', () => {
    const env = { X_AUTH_ENABLED: 'true', MY_TOKEN: FAKE, MY_FLAG: 'true' };
    expect(PC.masker([], env)(`true ${FAKE}`)).toBe('true [the value of MY_TOKEN]');
    expect(PC.masker(['MY_FLAG'], env)('is true')).toBe('is [the value of MY_FLAG]');
    expect(PC.masker(['X_AUTH_ENABLED'], env, { numbers: false })('is true')).toBe('is [the value of X_AUTH_ENABLED]');
    expect(PC.masker(['MY_PIN'], { MY_PIN: '48151623' }, { numbers: false })('is 48151623')).toBe('is [the value of MY_PIN]');
  });

  it('refuses a name that is no plugin, an event it does not run on, and a sample that is not installed', async () => {
    const p = project();
    await made(p);
    const { calls, run } = stub();
    const line = async (name: string, what: Any = {}) => (await PC.testPlugin(name, what, { root: p.root, run })).line;
    expect(await line('nobody')).toMatch(/no plugin named nobody/);
    expect(await line('my-plugin', { event: 'after.push' })).toMatch(/does not run on after\.push\. It runs on after\.merge/);
    expect(await line('notify-sound')).toMatch(/not installed/);
    HC.enableSample('notify-sound', p);
    expect((await PC.testPlugin('notify-sound', {}, { root: p.root, run })).green).toBe(true);
    expect(calls[0].argv).toEqual(['node', '.ravenseat/hooks/notify-sound.mjs']);
  });

  it('a plugin with no events has no sample to run: the line names its command', async () => {
    const p = project();
    const file = path.join(await made(p), 'ravenseat-plugin.json');
    const { events: _events, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { calls, run } = stub();
    const line = async (more: Any) => {
      fs.writeFileSync(file, JSON.stringify({ ...rest, ...more }));
      return (await PC.testPlugin('my-plugin', {}, { root: p.root, run })).line;
    };
    expect(await line({ commands: [{ name: 'report', run: ['node', 'index.mjs'] }] })).toMatch(/^my-plugin runs on no event, so there is no sample to test it with\. Try it with: ravenseat my-plugin report/);
    expect(await line({ board: { pages: [{ name: 'week', title: 'Week', file: 'week.html' }] } })).toMatch(/^my-plugin runs on no event, so there is no sample to test it with\. Its panels and pages are on the board/);
    expect(calls).toHaveLength(0);
  });

  it('the arguments: a name runs a plugin, an event runs its hooks as before', () => {
    expect(parseHooksArgs(['test', 'my-plugin', '--event', 'after.push'])).toEqual({ mode: 'testPlugin', name: 'my-plugin', event: 'after.push', task: null });
    expect(parseHooksArgs(['test', 'after.merge'])).toEqual({ mode: 'test', event: 'after.merge', task: null });
    expect(parseHooksArgs(['test', 'my-plugin', '--event']).error).toMatch(/--event needs/);
    expect(parseHooksArgs(['test', 'my-plugin', '--yes']).error).toMatch(/unexpected/);
  });
});

describe('the text of a plugin file', () => {
  it('the read route gives only files in the plugin folder', async () => {
    const p = project();
    const dir = await made(p);
    await made(p, 'other');
    fs.writeFileSync(path.join(p.root, 'outside.txt'), 'outside');
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib', 'a.mjs'), 'export {};\n');
    fs.symlinkSync(p.folder, path.join(dir, 'linked'), 'junction');
    fs.writeFileSync(path.join(p.folder, 'queue.json'), '{}');
    const listed = await PC.listPluginFiles('my-plugin', p);
    expect(listed.files.map((f: Any) => f.file)).toEqual(['index.mjs', 'lib/a.mjs', 'ravenseat-plugin.json']);
    expect((await PC.readPluginFile('my-plugin', 'lib/a.mjs', p)).text).toBe('export {};\n');
    const up = ['..', '..', '..'].join('/');
    for (const file of [`${up}/outside.txt`, '../other/index.mjs', path.join(p.root, 'outside.txt'), path.join(dir, 'index.mjs'), './index.mjs', 'lib', 'lib/../index.mjs', 'lib\\a.mjs', 'linked/queue.json', 'index.mjs::$DATA', 'index.mjs.', '', null]) {
      const r = await PC.readPluginFile('my-plugin', file, p);
      expect(r.ok, String(file)).toBe(false);
      expect(r.text, String(file)).toBeUndefined();
    }
    for (const name of ['..', '.', '', 'my-plugin/lib', '../../q', 'MY-PLUGIN', null]) expect((await PC.listPluginFiles(name, p)).ok, String(name)).toBe(false);
  });

  it('a private file, one that is not text and one that is too large are not shown; env values and hidden characters neither', async () => {
    const p = project();
    const dir = await made(p);
    fs.writeFileSync(path.join(dir, '.env'), `A=${FAKE}`);
    fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.from([1, 0, 2]));
    fs.writeFileSync(path.join(dir, 'big.txt'), 'a'.repeat(PC.READ_MAX_BYTES + 1));
    fs.writeFileSync(path.join(dir, 'b.txt'), `x ${FAKE}\n‮y\n`);
    expect((await PC.readPluginFile('my-plugin', '.env', p)).line).toMatch(/often hold secrets/);
    expect((await PC.readPluginFile('my-plugin', 'a.bin', p)).line).toMatch(/not a text file/);
    expect((await PC.readPluginFile('my-plugin', 'big.txt', p)).line).toMatch(/256 KB/);
    expect((await PC.readPluginFile('my-plugin', 'b.txt', { ...p, env: { MY_KEY: FAKE } })).text).toBe('x [the value of MY_KEY]\n<U+202E>y\n');
    expect((await PC.listPluginFiles('my-plugin', p)).files.find((f: Any) => f.file === '.env').hidden).toBe(true);
  });
});

describe('the routes of the Plugins tab', () => {
  const SHA = '1'.repeat(40);
  const LINK = 'https://github.com/acme/my-plugin';
  const manifest = { format: 1, name: 'my-plugin', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'], wants: ['push'], env: [{ name: 'MY_PLACE', required: true }] };
  /** A source folder: a look and a fetch of it need no network. */
  function source(p: Any) {
    const dir = path.join(p.root, 'source');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// one\n');
    return dir;
  }
  const act = async (p: Any, b: Any, more: Any = {}) => pluginAction(b, { ...p, env: {}, ...more });

  it('the fetch route does nothing without the confirmed commit', async () => {
    const p = project();
    const urls: string[] = [];
    const io = { fetchImpl: async (url: string) => (urls.push(url), new Response('{}', { status: 404 })) };
    const before = fs.readFileSync(p.configFile, 'utf8');
    const seen = 'a'.repeat(64);
    for (const b of [{}, { commit: null, seen }, { commit: '', seen }, { commit: 'main', seen }, { commit: SHA.slice(0, 7), seen }, { commit: [SHA], seen }, { commit: SHA }]) {
      const r = await act(p, { do: 'fetch', source: LINK, on: true, may: ['push'], ...b }, { io });
      expect(r.status, JSON.stringify(b)).toBe(400);
      expect(r.answer.message).toMatch(/^Nothing was fetched/);
    }
    expect((await act(p, { do: 'update', name: 'my-plugin' }, { io })).status).toBe(400);
    expect(urls).toEqual([]);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
  });

  it('a fetch where the commit is another one than was shown adds nothing', async () => {
    const p = project();
    const other = '2'.repeat(40);
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      if (url.startsWith('https://raw.githubusercontent.com/')) return new Response(JSON.stringify(manifest));
      if (url.includes('/commits/')) return new Response(other);
      return new Response('{}', { status: 404 });
    };
    const look = await act(p, { do: 'look', source: LINK }, { io: { fetchImpl } });
    expect(look.answer).toMatchObject({ ok: true, commit: other });
    const r = await act(p, { do: 'fetch', source: LINK, commit: SHA, seen: look.answer.seen, on: false }, { io: { fetchImpl } });
    expect(r.status).toBe(409);
    expect(r.answer.message).toMatch(/not what you were shown/);
    expect(urls.some((u) => u.includes('codeload'))).toBe(false);
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
  });

  it('look, fetch, off, on, update and remove do what the command does', async () => {
    const p = project();
    const dir = source(p);
    const look = (await act(p, { do: 'look', source: dir })).answer;
    expect(look).toMatchObject({ ok: true, name: 'my-plugin', commit: null, powers: [{ power: 'push' }] });
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
    const yes = { do: 'fetch', source: dir, commit: null, seen: look.seen, on: true, may: ['push'] };
    expect((await act(p, { ...yes, seen: 'x' })).status).toBe(409);
    expect((await act(p, yes)).answer).toMatchObject({ ok: true, name: 'my-plugin', on: true, may: ['push'] });
    expect((await act(p, { do: 'off', name: 'my-plugin' })).answer.ok).toBe(true);
    expect(pluginsList({ ...p, env: {} }).installed[0]).toMatchObject({ on: [], may: [], stored: ['push'] });
    expect((await act(p, { do: 'on', name: 'my-plugin' })).answer.ok).toBe(true);
    expect(readConfig(p).hooks['after.merge'][0].may).toEqual(['push']);

    expect((await act(p, { do: 'update-look', name: 'my-plugin' })).answer).toMatchObject({ upToDate: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// two\n');
    const next = (await act(p, { do: 'update-look', name: 'my-plugin' })).answer;
    // events: what the dialog compares with, to name the new ones before the yes.
    expect(next).toMatchObject({ upToDate: false, given: ['push'], changes: [{ rel: 'index.mjs' }], events: ['after.merge'], laterEvents: [] });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// three\n');
    expect((await act(p, { do: 'update', name: 'my-plugin', commit: null, digest: next.digest })).answer.message).toMatch(/not the one you were shown/);
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// two\n');
    expect((await act(p, { do: 'update', name: 'my-plugin', commit: null, digest: next.digest })).answer).toMatchObject({ ok: true, may: ['push'] });

    fs.writeFileSync(path.join(dirOf(p, 'my-plugin'), 'index.mjs'), '// mine\n');
    expect((await act(p, { do: 'remove', name: 'my-plugin' })).answer).toMatchObject({ ok: false, ask: 'discardEdits' });
    expect(readConfig(p).plugins['my-plugin']).toBeDefined();
    expect((await act(p, { do: 'remove', name: 'my-plugin', discardEdits: false })).answer).toMatchObject({ ok: true, kept: true });
    expect(readConfig(p).plugins?.['my-plugin']).toBeUndefined();
  });

  it('create makes a plugin, and an unknown action or a body without a name is refused', async () => {
    const p = project();
    expect((await act(p, { do: 'create', name: 'my-plugin', event: 'after.merge' })).answer).toMatchObject({ ok: true, files: ['ravenseat-plugin.json', 'index.mjs'] });
    expect((await act(p, { do: 'create', name: 'my-plugin', event: 'after.merge' })).status).toBe(409);
    for (const b of [{}, { do: 'nope' }, { do: 'constructor' }, { do: 'on' }, { do: 'test', name: 3 }]) expect((await act(p, b)).status, JSON.stringify(b)).toBe(400);
  });

  it('the list and the log find the last run by the plugin\'s name, and send no env value', async () => {
    const p = project();
    await made(p, 'my-plugin', 'gate.*');
    const dir = await made(p, 'second');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ ...manifest, name: 'second' }));
    HC.enableSample('my-plugin', p);
    HC.enableSample('second', p);
    const rows = [
      { time: '2026-12-23T10:00:00.000Z', event: 'events', hook: 'my-plugin', result: 'crashed', exit: 1 },
      { time: '2026-12-23T11:00:00.000Z', event: 'after.merge', hook: 'second', result: 'ok', exit: 0, note: `"to ${FAKE}"` },
    ];
    fs.writeFileSync(path.join(p.folder, 'hooks.log'), `${rows.map((r) => JSON.stringify(r)).join('\nbroken\n')}\n`);
    const env = { MY_PLACE: FAKE };
    const list = pluginsList({ ...p, env });
    expect(list.installed.map((x: Any) => [x.name, x.last?.result])).toEqual([['my-plugin', 'crashed'], ['second', 'ok']]);
    expect(list.installed[1].env).toEqual([{ name: 'MY_PLACE', required: true, help: '', set: true }]);
    expect(list.catalog).toHaveLength(HC.SAMPLES.length + HC.folderSamples().length);
    expect(list.installed[1].last.note).toBe('"to [the value of MY_PLACE]"');
    const log = pluginLog({ ...p, env });
    expect(log.rows.map((r: Any) => r.hook)).toEqual(['second', 'my-plugin']);
    expect(log.rows[0].note).toBe('"to [the value of MY_PLACE]"');
    expect(pluginLog({ ...p, name: 'my-plugin', env }).rows).toHaveLength(1);
    // A sample is logged under the name of its script. In the catalog, its note is masked too.
    fs.appendFileSync(path.join(p.folder, 'hooks.log'), `${JSON.stringify({ time: '2026-12-23T12:00:00.000Z', event: 'worktree.created', hook: 'sqlite-test-clone.mjs', result: 'ok', exit: 0, note: `"to ${FAKE}"` })}\n`);
    expect(pluginLog({ ...p, name: 'sqlite-test-clone', env }).rows).toHaveLength(1);
    const after = pluginsList({ ...p, env: { SQLITE_TEST_DB: FAKE } }); // no secret by its name: only the sample names it
    expect(after.catalog.find((s: Any) => s.name === 'sqlite-test-clone').last.note).toBe('"to [the value of SQLITE_TEST_DB]"');
    expect(JSON.stringify(after.catalog)).not.toContain(FAKE);
  });

  it('a log row of a plugin that is removed or cannot be read hides every env value; a hook set up by hand keeps its note', async () => {
    const p = project({ hooks: { 'after.merge': [{ cmd: ['node', 'scripts/own.mjs'] }] } });
    const dir = await made(p, 'broken');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), '{ not json');
    const row = (hook: string) => ({ time: '2026-12-23T10:00:00.000Z', event: 'after.merge', hook, result: 'ok', exit: 0, note: `"to ${FAKE}"`, stderr: `with ${FAKE}` });
    fs.writeFileSync(path.join(p.folder, 'hooks.log'), `${['broken', 'removed', 'own.mjs'].map((h) => JSON.stringify(row(h))).join('\n')}\n`);
    const env = { MY_PLACE: FAKE }; // no secret by its name, and no manifest names it any more
    const rows = pluginLog({ ...p, env }).rows;
    expect(rows.map((r: Any) => [r.hook, r.note])).toEqual([['own.mjs', `"to ${FAKE}"`], ['removed', '"to [the value of MY_PLACE]"'], ['broken', '"to [the value of MY_PLACE]"']]);
    expect(rows[1].stderr).toBe('with [the value of MY_PLACE]');
    expect(hooksList({ ...p, env }).own[0].last.note).toBe(`"to ${FAKE}"`);
    // A variable of a sample that no longer ships is masked there too, with no copy of it and no ntfy plugin installed.
    const own = pluginLog({ ...p, env: { NTFY_TOPIC: FAKE } }).rows[0];
    expect([own.hook, own.note, own.stderr]).toEqual(['own.mjs', '"to [the value of NTFY_TOPIC]"', 'with [the value of NTFY_TOPIC]']);
  });

  it('why a plugin is paused is masked too, also inside the notice', async () => {
    const p = project();
    await made(p, 'my-plugin', 'gate.*');
    HC.enableSample('my-plugin', p);
    const PP = require(path.join(LIB, 'pluginPump.js'));
    const was = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = p.folder;
    try {
      const file = path.join(p.folder, PP.STATE_DIR, 'my-plugin.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ from: 0, pos: { head: null, offset: 0, len: 0, at: 0 }, fails: 3, skipped: 0, paused: { at: 'x', reason: `exit 1, to ${FAKE.slice(0, 12)}…` } }));
      const [row] = pluginsList({ ...p, env: { MY_TOKEN: FAKE } }).installed;
      expect(row.paused).toBe('exit 1, to [the value of MY_TOKEN]…');
      expect(row.notices.join('\n')).toContain('to [the value of MY_TOKEN]…');
      expect(JSON.stringify(row)).not.toContain(FAKE.slice(0, 12));
    } finally {
      if (was === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = was;
    }
  });

  it('a script in a source folder that changed between the look and the yes is not added', async () => {
    const p = project();
    const dir = source(p);
    const look = (await act(p, { do: 'look', source: dir })).answer;
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// other\n');
    const r = await act(p, { do: 'fetch', source: dir, commit: null, seen: look.seen, on: true, may: ['push'] });
    expect(r.status).toBe(409);
    expect(r.answer.message).toMatch(/not what you were shown/);
    // The command holds the look itself while it asks.
    const PF = require(path.join(LIB, 'pluginFetch.js'));
    const seen = await PF.lookUp(dir, p);
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// a third\n');
    expect((await PF.addPlugin(seen.look, { on: false }, p)).line).toMatch(/not the ones you were shown any more/);
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
  });

  it('a config that is not JSON gives a plain line for a test, and the log is still shown', async () => {
    const p = project();
    await made(p);
    fs.writeFileSync(p.configFile, '{ broken');
    fs.writeFileSync(path.join(p.folder, 'hooks.log'), `${JSON.stringify({ event: 'after.merge', hook: 'my-plugin', result: 'ok' })}\n`);
    const { calls, run } = stub();
    const r = await act(p, { do: 'test', name: 'my-plugin', run: true }, { run });
    expect(r.status).toBe(409);
    expect(r.answer.message).toMatch(/not valid JSON, so nothing was run/);
    expect(calls).toHaveLength(0);
    await onBoard(p, {}, async ({ routes, sent }) => {
      await routes.getPluginLog({}, {}, new URL('http://x/?name=my-plugin'));
      expect(sent[0]).toMatchObject({ status: 200, answer: { rows: [{ hook: 'my-plugin' }] } });
    });
  });

  /** The routes on a board of this project, with stand-ins. The board finds its config through QUEUE_CONFIG. */
  async function onBoard(p: Any, deps: Any, work: (o: Any) => Promise<void>) {
    const was = process.env.QUEUE_CONFIG;
    process.env.QUEUE_CONFIG = p.configFile;
    try {
      const sent: Any[] = [];
      const started: Any[] = [];
      const ctx = { demoOn: false, MAIN_TREE: p.root, FOLDER: p.folder, TIME_LOG: path.join(p.root, 'times.jsonl'), json: (_res: Any, status: number, answer: Any) => sent.push({ status, answer }) };
      const routes = hookRoutes(ctx, { ensureReader: (o: Any) => started.push(o), ...deps }) as Any;
      await work({ ctx, routes, sent, started, send: (b: Any) => routes.plugin(b, (fn: Any) => fn()) });
    } finally {
      if (was === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = was;
    }
  }
  const files = (p: Any) => fs.readdirSync(path.join(p.root, '.ravenseat', 'hooks'));

  it('demo mode turned on during a fetch or an update stops the write, and the files are as they were', async () => {
    const p = project();
    const dir = source(p);
    await onBoard(p, {}, async ({ ctx, send, started }) => {
      /** Sends it, turns demo mode on while it runs, and off again after. */
      const demoDuring = async (b: Any) => {
        const answer = send(b);
        expect(ctx.demoOn).toBe(false);
        ctx.demoOn = true;
        const r = await answer;
        ctx.demoOn = false;
        return r;
      };
      const look = (await send({ do: 'look', source: dir })).answer;
      const yes = { do: 'fetch', source: dir, commit: null, seen: look.seen, on: true, may: ['push'] };
      const before = fs.readFileSync(p.configFile, 'utf8');
      const fetched = await demoDuring(yes);
      expect(fetched.status).toBe(409);
      expect(fetched.answer.message).toMatch(/demo mode was turned on.*Nothing was changed\.$/);
      expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
      expect(files(p)).toEqual([]);
      expect(started).toHaveLength(0);

      expect((await send(yes)).answer.ok).toBe(true);
      fs.writeFileSync(path.join(dir, 'index.mjs'), '// two\n');
      const next = (await send({ do: 'update-look', name: 'my-plugin' })).answer;
      const added = fs.readFileSync(p.configFile, 'utf8');
      const update = { do: 'update', name: 'my-plugin', commit: null, digest: next.digest };
      const updated = await demoDuring(update);
      expect(updated.answer.message).toMatch(/demo mode was turned on/);
      expect(fs.readFileSync(p.configFile, 'utf8')).toBe(added);
      expect(fs.readFileSync(path.join(dirOf(p, 'my-plugin'), 'index.mjs'), 'utf8')).toBe('// one\n');
      expect(files(p)).toEqual(['my-plugin']);
      expect((await send(update)).answer.ok).toBe(true);
    });
  });

  it('one fetch or test at a time: the next one is told so, also after demo mode was on; a quick action is not held up', async () => {
    const p = project();
    await made(p);
    let end: Any;
    const held = new Promise<void>((done) => (end = done));
    const { run } = stub();
    let runs = 0;
    /** Only the first run waits, so a second one that should not start fails the test at once. */
    const slowRun = async (o: Any) => {
      runs += 1;
      if (runs === 1) await held;
      return run(o);
    };
    await onBoard(p, { run: slowRun }, async ({ ctx, send }) => {
      const test = { do: 'test', name: 'my-plugin', run: true };
      const first = send(test);
      const busy = { status: 409, answer: { ok: false, message: 'Another plugin is being fetched or tested. Try again when it is done.' } };
      expect(await send(test)).toEqual(busy);
      expect((await send({ do: 'on', name: 'my-plugin' })).answer.ok).toBe(true);
      ctx.demoOn = true;
      expect((await send(test)).answer.message).toMatch(/^Not in demo mode/);
      ctx.demoOn = false;
      expect(await send(test)).toEqual(busy);
      end();
      expect((await first).answer).toMatchObject({ ran: true, green: true });
      expect((await send(test)).answer).toMatchObject({ ran: true });
      expect(runs).toBe(2);
    });
  });

  it('the background reader is started after on, fetch and update, and after nothing else', async () => {
    const p = project();
    const dir = source(p);
    await onBoard(p, { run: stub().run }, async ({ ctx, send, started }) => {
      const starts = async (b: Any) => {
        const n = started.length;
        const r = await send(b);
        return [r.answer.ok, started.length - n];
      };
      const look = (await send({ do: 'look', source: dir })).answer;
      expect(started).toHaveLength(0);
      expect(await starts({ do: 'fetch', source: dir, commit: null, seen: look.seen, on: true })).toEqual([true, 1]);
      expect(started[0]).toMatchObject({ root: p.root, folder: p.folder, log: ctx.TIME_LOG, configFile: p.configFile, hooks: readConfig(p).hooks });
      expect(await starts({ do: 'off', name: 'my-plugin' })).toEqual([true, 0]);
      expect(await starts({ do: 'on', name: 'my-plugin' })).toEqual([true, 1]);
      expect(await starts({ do: 'on', name: 'nobody' })).toEqual([false, 0]);
      expect(await starts({ do: 'test', name: 'my-plugin', run: true })).toEqual([true, 0]);
      fs.writeFileSync(path.join(dir, 'index.mjs'), '// two\n');
      const next = (await send({ do: 'update-look', name: 'my-plugin' })).answer;
      expect(await starts({ do: 'update', name: 'my-plugin', commit: null, digest: next.digest })).toEqual([true, 1]);
      expect(await starts({ do: 'remove', name: 'my-plugin' })).toEqual([true, 0]);
    });
  });

  it('every route is refused in demo mode, and nothing is written', async () => {
    const p = project();
    const sent: Any[] = [];
    const ctx = { demoOn: true, MAIN_TREE: p.root, FOLDER: p.folder, TIME_LOG: null, json: (_res: Any, status: number, answer: Any) => sent.push({ status, answer }) };
    const r = hookRoutes(ctx) as Any;
    const url = new URL('http://x/?name=my-plugin&file=index.mjs');
    for (const get of [r.getPlugins, r.getPluginFile, r.getPluginLog]) await get({}, {}, url);
    const now = (fn: Any) => fn();
    for (const what of ['look', 'fetch', 'update-look', 'update', 'remove', 'on', 'off', 'create', 'test', 'nope']) sent.push(await r.plugin({ do: what, name: 'my-plugin', event: 'after.merge', run: true }, now));
    expect(sent).toHaveLength(13);
    for (const x of sent) expect(x).toMatchObject({ status: 409, answer: { ok: false } });
    for (const x of sent) expect(x.answer.message).toMatch(/^Not in demo mode/);
    expect(fs.existsSync(path.join(p.root, '.ravenseat'))).toBe(false);
  });
});
