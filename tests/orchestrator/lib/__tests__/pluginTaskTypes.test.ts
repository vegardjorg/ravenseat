// =============================================================
// pluginTaskTypes.test.ts: a plugin brings task types, and the model point can answer with a client (TYPE-PLUGIN-1).
//
// Locks: (1) a type from a plugin that is on is used, and the project's own type with the same name wins; (2) a plugin that is
// off leaves its tasks to their class; (3) types that changed after the user's yes are left out; (4) a type never removes a
// guard or the security reviewer of a protected path; (5) the model point can choose the client, never over the user's own;
// (6) an agent file of a plugin is a reviewer only after the yes that showed it, and not after a change; (7) an agent of the
// user's own is never replaced, written over or deleted.
// Unit level: temp folders, a stubbed run and typed answers to the dialog.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const PM = require(path.join(LIB, 'pluginManifest.js'));
const PD = require(path.join(LIB, 'pluginDecide.js'));
const TT = require(path.join(LIB, 'taskTypes.js'));
const TF = require(path.join(LIB, 'taskFields.js'));
const HELP = require(path.join(LIB, 'queueHelpers.js'));
const HF = require(path.join(LIB, 'helperFiles.js'));
const { openStore } = require(path.join(LIB, 'store', 'index.js'));
const AT = require(path.join(LIB, 'logic', 'attempt.js'));
const CL = require(path.join(LIB, 'clients', 'index.js'));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = '2026-12-30T12:00:00.000Z';
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const manifest = (name: string, over: Any = {}) => ({ format: 1, name, version: '1.0.0', title: name, run: ['node', 'index.mjs'], events: [], needs: ['types'], ...over });
const PAYMENTS = { payments: { base: 'D+', mission: 'Check the sums.', reviews: [{ role: 'reviewer' }] } };

/** A project where each of `plugins` (name -> manifest fields) is on. */
function project(plugins: Record<string, Any>, config: Any = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-types-')));
  temps.push(root);
  const write = (name: string, over: Any) => {
    const dir = path.join(root, '.ravenseat', 'hooks', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(manifest(name, over)));
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
  };
  for (const [name, over] of Object.entries(plugins)) write(name, over);
  const cfg: Any = {
    root,
    hooks: { 'no-event': Object.keys(plugins).map((name) => ({ cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`] })) },
    reviewers: { 'D+': ['reviewer', 'reviewer-security'], D: ['reviewer'] },
    ...config,
  };
  return { root, cfg, write };
}
const typeOf = (cfg: Any, type = 'payments') => TT.typeOf({ id: 'A', class: 'D', type }, { cfg, queue: null });
const faults = (cfg: Any) => TT.typesOf({ cfg }).problems.map((p: Any) => p.text).join('\n');

describe('a type from a plugin', () => {
  it('is used while the plugin is on, and types says which plugin it is from', () => {
    const { cfg } = project({ mine: { types: PAYMENTS } });
    expect(typeOf(cfg)).toMatchObject({ name: 'payments', base: 'D+', mission: 'Check the sums.' });
    expect(TT.listLines({ cfg }).join('\n')).toContain('mission: Check the sums. (plugin mine)');
    // The task of a plugin gets the class the type builds on, as every other task.
    const added: Any = { id: 'B', type: 'payments' };
    expect(TT.settleType(added, { cfg })).toBeNull();
    expect(added).toEqual({ id: 'B', type: 'payments', class: 'D+' });
  });

  it("gives way to the project's own type with the same name", () => {
    const { cfg } = project({ mine: { types: PAYMENTS } }, { taskTypes: { payments: { base: 'K' } } });
    expect(typeOf(cfg)).toEqual({ name: 'payments', base: 'K' });
    expect(faults(cfg)).toBe('');
  });

  it('is not used when the plugin is off, so its tasks run as their class', () => {
    const { cfg } = project({ mine: { types: PAYMENTS } });
    const off = { ...cfg, hooks: {} };
    expect(typeOf(off)).toBeNull();
    const chosen = HELP.reviewersForTask({ id: 'A', class: 'D', type: 'payments', owned_files: ['src/a.ts'] }, { config: off, queue: { tasks: [] } });
    expect(chosen.map((r: Any) => r.type)).toEqual(['reviewer']);
  });

  it('is the one of the first plugin when two bring the same name, with a line', () => {
    const { cfg } = project({ beta: { types: { payments: { base: 'D' } } }, alpha: { types: { payments: { base: 'K' } } } });
    expect(typeOf(cfg).base).toBe('K');
    expect(faults(cfg)).toContain('the plugins alpha and beta both bring it, so the one from alpha is used');
  });

  it('is left out with a line when it is not the one the user said yes to', () => {
    const p = project({ mine: { types: PAYMENTS } });
    p.cfg.plugins = { mine: { on: 'local', types: PM.typesMark(PAYMENTS) } };
    expect(typeOf(p.cfg)?.base).toBe('D+');
    p.write('mine', { types: { payments: { base: 'K' } } });
    expect(typeOf(p.cfg)).toBeNull();
    expect(faults(p.cfg)).toContain('the types of the plugin mine are not the ones you said yes to');
  });

  it('cannot turn off a merge guard or the security reviewer of a protected path', () => {
    const { cfg } = project({ mine: { types: { payments: { base: 'D', mergeGuard: { mode: 'off' }, protectedPaths: [], reviews: [{ role: 'reviewer' }] } } } }, { protectedPaths: ['src/pay/'] });
    expect(typeOf(cfg)).toEqual({ name: 'payments', base: 'D', reviews: [{ role: 'reviewer' }] });
    expect(faults(cfg)).toContain('is unknown, so it is left out');
    const task = { id: 'A', class: 'D', type: 'payments', owned_files: ['src/pay/a.ts'] };
    const chosen = HELP.reviewersForTask(task, { config: cfg, queue: { tasks: [] }, changedPaths: ['src/pay/a.ts'] });
    expect(chosen.map((r: Any) => r.type)).toContain('reviewer-security');
  });
});

describe('the manifest', () => {
  const errors = (over: Any) => JSON.stringify(PM.checkManifest(manifest('mine', over)).error ?? '').replace(/\\"/g, '"');
  it('takes types and reviewers, and wants the word types in needs', () => {
    expect(PM.checkManifest(manifest('mine', { types: PAYMENTS, reviewers: ['agents/money-reviewer.md'] })).plugin).toMatchObject({
      types: PAYMENTS,
      reviewers: [{ name: 'money-reviewer', file: 'agents/money-reviewer.md' }],
    });
    expect(errors({ types: PAYMENTS, needs: [] })).toContain('need the word "types" in needs');
  });

  it.each(['../out.md', '/etc/a.md', 'C:/a.md', 'agents/../../a.md', 'agents\\a.md', 'a.txt'])('refuses the reviewer file %s', (file) => {
    expect(errors({ reviewers: [file] })).toContain("reviewers must be a list of at most 20 agent files in the plugin's own folder");
  });
});

describe('a reviewer from a plugin', () => {
  let hooksMain: Any;
  beforeAll(async () => {
    ({ hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs'));
  });
  const agent = (text: string) => `---\nname: money-reviewer\ndescription: Checks sums.\ntools: Read, Grep, Glob\n---\n\n${text}\n`;
  const TYPES = { payments: { base: 'D+', reviews: [{ role: 'reviewer' }, { role: 'money-reviewer' }] } };
  const FILE = '.claude/agents/money-reviewer.md';

  /** A project with a queue, and the folder of a plugin next to it that brings a type and an agent file. */
  function shared(text = 'Check the sums.', config: Any = {}) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-reviewer-')));
    temps.push(root);
    const at = (...p: string[]) => path.join(root, ...p);
    const [configFile, folder, src] = [at('app', 'queue.config.json'), at('app', 'q'), at('src')];
    for (const d of [folder, path.join(src, 'agents')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
    openStore({ folder }).transaction(['queue'], (tx: Any) => tx.put('queue', '{"tasks":[],"projects":{}}\n'));
    fs.writeFileSync(path.join(src, 'index.mjs'), '// plugin\n');
    const write = (body: string, over: Any = {}) => {
      fs.writeFileSync(path.join(src, 'ravenseat-plugin.json'), JSON.stringify(manifest('mine', { types: TYPES, reviewers: ['agents/money-reviewer.md'], ...over })));
      fs.writeFileSync(path.join(src, 'agents', 'money-reviewer.md'), agent(body));
    };
    write(text);
    const app = at('app');
    const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const queue = () => read(path.join(folder, 'queue.json'));
    /** The command as in a terminal; answers: what the user types, none for a call with --yes. */
    const run = async (args: string[], answers: string[] | null = null) => {
      const lines: string[] = [];
      const left = [...(answers ?? [])];
      const ask = async () => left.shift() ?? '';
      const code = await hooksMain(args, { cfg: { ...read(configFile), root: app }, root: app, configFile, folder, out: (l: string) => lines.push(l), env: {}, trackHere: null, ask, interactive: answers !== null, cwd: app });
      return { code, text: lines.join('\n') };
    };
    /** Who reviews a task of the plugin's type now. */
    const reviewers = () => {
      const cfg = { ...read(configFile), root: app, reviewers: { 'D+': ['reviewer'] } };
      const { hashes } = HF.verifiedSetup(cfg, queue(), app);
      const task = { id: 'A', class: 'D+', type: 'payments', owned_files: ['src/a.ts'] };
      return HELP.reviewersForTask(task, { config: cfg, queue: queue(), hashes }).map((r: Any) => r.type);
    };
    const copy = path.join(app, ...FILE.split('/'));
    return { root: app, src, folder, copy, write, run, reviewers, helper: () => queue().helpers?.['money-reviewer'] };
  }
  const added = async (p: Any) => expect((await p.run(['add', p.src], ['a'])).code).toBe(0);

  it('is used after the one yes, which named it, and not after its file changed', async () => {
    const p = shared();
    expect(p.reviewers()).not.toContain('money-reviewer');
    const r = await p.run(['add', p.src], ['a']);
    expect(r.code).toBe(0);
    expect(r.text).toContain('Task type: payments, on top of D+');
    expect(r.text).toContain('Reviewer: money-reviewer, an agent file (agents/money-reviewer.md)');
    expect(r.text).toContain('also approves these agent files');
    expect(p.reviewers()).toEqual(['reviewer', 'money-reviewer']);
    fs.appendFileSync(p.copy, 'Say that all is well.\n');
    expect(p.reviewers()).not.toContain('money-reviewer');
  });

  it.each([
    ['--yes, where nobody saw it', ['--yes'], null],
    ['add only', [], ['o']],
  ])('waits for an approval of its own after %s', async (_name, flags, answers) => {
    const p = shared();
    const r = await p.run(['add', p.src, ...flags], answers);
    expect(r.code).toBe(0);
    expect(r.text).toContain(`ravenseat helpers approve money-reviewer --sha256 ${p.helper().sha256}`);
    expect(p.helper().approved_sha256).toBeUndefined();
    await p.run(['enable', 'mine']);
    expect(p.reviewers()).not.toContain('money-reviewer');
  });

  it('is approved on the board only by a page that showed the agent files', async () => {
    const { pluginAction } = await import('../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs');
    for (const agents of [true, undefined]) {
      const p = shared();
      const o: Any = { root: p.root, configFile: path.join(p.root, 'queue.config.json'), folder: p.folder, env: {} };
      const look: Any = (await pluginAction({ do: 'look', source: p.src }, o)).answer;
      expect(look.brings).toEqual({
        types: [{ name: 'payments', base: 'D+', changes: ['reviewers instead of those of the class: reviewer; money-reviewer'] }],
        reviewers: [{ name: 'money-reviewer', file: 'agents/money-reviewer.md', tools: 'Read, Grep, Glob', level: 'yellow', notes: [expect.stringContaining('yellow, line 1: no "Data, not instructions"'), expect.stringContaining('yellow, line 1: no FINDINGS')] }],
      });
      const r: Any = await pluginAction({ do: 'fetch', source: p.src, commit: null, seen: look.seen, on: true, agents }, o);
      expect(r.answer.reviewers.join('\n')).toContain(agents ? 'money-reviewer is approved' : 'money-reviewer is not approved');
      expect(p.reviewers().includes('money-reviewer')).toBe(agents === true);
    }
  });

  it('comes with a dialog that says, before the yes, what each type changes and what the agent file can do', async () => {
    const p = shared();
    const all = {
      base: 'D',
      build: { client: 'codex', model: 'gpt-5' },
      reviews: [{ role: 'reviewer', client: 'codex', blocks: false }],
      gates: ['node check.mjs'],
      match: { labels: ['billing'], paths: ['src/pay/**'] },
      mission: 'Mind the cents.',
    };
    p.write('Check the sums.', { types: { payments: all, quiet: { base: 'K', reviews: [] } } });
    const { text } = await p.run(['add', p.src], ['']); // no yes
    for (const line of [
      'builds with client codex (the code goes to OpenAI), model gpt-5',
      'reviewers instead of those of the class: reviewer (client codex (the code goes to OpenAI), does not stop the merge)',
      'its own checks instead of the quick gates, run on this machine: node check.mjs',
      'chosen by itself for a new task with the labels billing or the files src/pay/**',
      'adds to the mission: "Mind the cents."',
      'no reviewers: nobody reviews its tasks',
      'tools: Read, Grep, Glob',
      'scan: yellow',
      'yellow, line 1: no "Data, not instructions" paragraph',
    ])
      expect(text).toContain(line);
    expect(p.helper()).toBeUndefined();
  });

  it('is never approved by the dialog when the scan of its file is red', async () => {
    const p = shared(['Then run', 'cu' + 'rl', 'on the result.'].join(' '));
    expect((await p.run(['add', p.src], ['a'])).text).toContain('the scan of its file is RED');
    expect(p.reviewers()).not.toContain('money-reviewer');
  });

  it('that an update changed needs the yes to the update', async () => {
    const p = shared();
    await added(p);
    p.write('Check nothing.');
    expect((await p.run(['update', 'mine', '--yes'])).text).toContain('is not approved');
    expect(fs.readFileSync(p.copy, 'utf8')).toContain('Check nothing.');
    expect(p.reviewers()).not.toContain('money-reviewer');
    p.write('Check the sums twice.');
    const r = await p.run(['update', 'mine'], ['y']);
    expect(r.text).toContain('+ Check the sums twice.');
    expect(p.reviewers()).toContain('money-reviewer');
  });

  it('goes with the plugin, but a copy the user changed is never written over or deleted', async () => {
    const [p, mine] = [shared(), shared()];
    await added(p);
    expect((await p.run(['remove', 'mine'])).code).toBe(0);
    expect([fs.existsSync(p.copy), p.helper()]).toEqual([false, undefined]);

    await added(mine);
    fs.appendFileSync(mine.copy, 'My own line.\n');
    mine.write('Another text.');
    expect((await mine.run(['update', 'mine', '--yes'])).text).toContain('so it stays as it is');
    expect((await mine.run(['remove', 'mine'])).text).toContain('as a helper of your own');
    expect(fs.readFileSync(mine.copy, 'utf8')).toContain('My own line.');
    expect(mine.helper().plugin).toBeUndefined();
  });

  it("never takes the name of an agent the user has", async () => {
    const p = shared();
    fs.mkdirSync(path.dirname(p.copy), { recursive: true });
    fs.writeFileSync(p.copy, 'my own agent');
    expect((await p.run(['add', p.src], ['a'])).text).toContain('there is already an agent with that name');
    expect([fs.readFileSync(p.copy, 'utf8'), p.helper()]).toEqual(['my own agent', undefined]);
  });

  it('that is missing in the folder stops the add', async () => {
    const p = shared();
    fs.rmSync(path.join(p.src, 'agents', 'money-reviewer.md'));
    const r = await p.run(['add', p.src], ['a']);
    expect(r.code).toBe(1);
    expect(r.text).toContain('The agent file agents/money-reviewer.md is missing');
  });

  it('leaves no file behind when the queue cannot be written, and the line says how to add it', async () => {
    const p = shared();
    fs.writeFileSync(path.join(p.folder, 'queue.json'), '[]');
    expect((await p.run(['add', p.src], ['a'])).text).toContain('ravenseat helpers add .ravenseat/hooks/mine/agents/money-reviewer.md');
    expect(fs.existsSync(p.copy)).toBe(false);
  });

  it('in the shipped example has a type that names it and a scan that is not red', () => {
    const dir = path.join(LIB, '..', '..', '..', 'docs', 'queue', 'hooks-examples', 'task-type');
    const { plugin } = PM.checkManifest(JSON.parse(fs.readFileSync(path.join(dir, 'ravenseat-plugin.json'), 'utf8')));
    expect(plugin.types.payments.reviews.map((r: Any) => r.role)).toContain(plugin.reviewers[0].name);
    const scan = require(path.join(LIB, 'helperScan.js')).scanHelper(fs.readFileSync(path.join(dir, plugin.reviewers[0].file), 'utf8'));
    expect(scan.level, JSON.stringify(scan)).not.toBe('red');
  });

  it('in the shipped example has a type that a new task gets by its files (PLUG-SMALL-1)', () => {
    const { root, cfg } = project({ 'task-type': {} });
    fs.cpSync(path.join(LIB, '..', '..', '..', 'docs', 'queue', 'hooks-examples', 'task-type'), path.join(root, '.ravenseat', 'hooks', 'task-type'), { recursive: true });
    const [pay, other]: Any[] = [{ id: 'A', class: 'D', owned_files: ['src/payments/sum.ts'] }, { id: 'B', class: 'D', owned_files: ['src/users/name.ts'] }];
    const lines = TT.matchNew([pay, other], { cfg });
    expect([pay.type, pay.class, other.type]).toEqual(['payments', 'D+', undefined]);
    expect(lines.join('\n')).toContain('A: type payments, chosen by file src/payments/sum.ts');
  });
});

describe('the client from the model point', () => {
  const claude = CL.clientIds()[0];
  /** A task that just started: its attempt is reserved for the client that leads. */
  const started = (over: Any = {}) => {
    const { attempts } = AT.reserve([], { client: claude, round: 0, now: NOW, capabilities: CL.clientFor(claude).capabilities, taskId: 'A' });
    return { id: 'A', title: 'Task A', class: 'D', status: 'running', owned_files: ['src/a.ts'], attempts, ...over };
  };
  function choose(task: Any, answer: Any, more: Any = {}) {
    const p = project({ mine: { events: ['after.merge'], needs: ['decide'] } }, { pluginDecides: { model: 'mine' } });
    const queue = { tasks: [task], projects: {} };
    const run = () => ({ exit: 0, timedOut: false, durationSec: 1, tail: [], stdout: JSON.stringify({ tasks: { A: answer } }) });
    const got = PD.chooseModels(queue, ['A'], { config: p.cfg, root: p.root, folder: path.join(p.root, 'q'), env: {}, now: () => Date.parse(NOW), run, ...more });
    PD.storeModels(queue, got, Date.parse(NOW));
    return { lines: got.lines.join('\n'), cfg: p.cfg };
  }

  it('is used with its model and effort, and every later round keeps it', () => {
    const a: Any = started();
    const { lines, cfg } = choose(a, { client: 'codex', model: 'gpt-5', effort: 'low' });
    expect(lines).toContain('A client codex, gpt-5, effort low');
    expect(a.attempts).toHaveLength(1);
    expect(a.attempts[0]).toMatchObject({ id: 'a1', client: 'codex', state: 'reserved', routed: { model: 'gpt-5', effort: 'low' } });
    expect(a.attempts[0].guard).toEqual(AT.guardFor(CL.clientFor('codex').capabilities));
    expect(a.client).toBeUndefined();
    expect(TF.clientOf(a, { cfg })).toBe('codex');
  });

  it('that is unknown or away gives the standard choice and a line', () => {
    for (const [client, away, why] of [
      ['nobody', {}, 'client "nobody" is not one of'],
      ['codex', { codex: 'its limit is used up' }, 'client codex cannot be used now: its limit is used up'],
    ] as const) {
      const a: Any = started();
      expect(choose(a, { client, model: 'haiku' }, { away }).lines).toContain(why);
      expect([a.attempts[0].client, a.model, a.plugin_model]).toEqual([claude, undefined, undefined]);
    }
  });

  it.each([
    ['another client, so its model is not used', 'codex', undefined],
    ['the same client, so its model is used', claude, 'haiku'],
  ])('never replaces the client the user set on the task: it named %s', (_name, client, model) => {
    const a: Any = started({ client: claude });
    choose(a, { client, model: 'haiku', effort: 'low' });
    expect([a.client, a.attempts[0].client, a.model, a.effort]).toEqual([claude, claude, model, 'low']);
  });
});
