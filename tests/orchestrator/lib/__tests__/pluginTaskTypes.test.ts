// =============================================================
// pluginTaskTypes.test.ts: a plugin brings task types, and the model point can answer with a client (TYPE-PLUGIN-1).
//
// Locks: (1) a type from a plugin that is on is used, and the project's own type with the same name wins; (2) a plugin that is
// off leaves its tasks to their class; (3) types that changed after the user's yes are left out; (4) a type never removes a
// guard or the security reviewer of a protected path; (5) the model point can choose the client, never over the user's own.
// Unit level: temp folders and a stubbed run.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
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

  it('never replaces the client the user set on the task', () => {
    const a: Any = started({ client: claude });
    choose(a, { client: 'codex', model: 'haiku' });
    expect(a).toMatchObject({ client: claude, model: 'haiku' });
    expect(a.attempts[0].client).toBe(claude);
  });
});
