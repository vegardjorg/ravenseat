/* e2e-ok: runs push-check.mjs and queue.mjs pulse-check in temporary repos (the two smoke tests of FLOW-SHOW-1), and loads the pulse modules, which read their project at load */
// =============================================================
// flowShow.test.ts: FLOW-SHOW-1, three places that show the owner what was hidden before.
//
// Locks: (1) push-check names the merged tasks per feature and what is still open there, also in --json, and its verdict
// and exit code are the same with and without the list; (2) the push guard hook never reads the queue for it; (3) the side
// panel links a split delivery both ways; (4) the pulse names staged files once per set while a task waits to merge.
// push-check and pulse-check run for real on temporary projects; the grouping's own rules are in pushBatch.unit.test.ts.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { project, registerTempCleanup } from '../../__tests__/helpers/queueAttemptProject';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ORCH = path.join(CLIENT, '..');
const collect = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as any;
const pulse = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;

registerTempCleanup();
const source = (file: string) => fs.readFileSync(path.join(ORCH, file), 'utf8').replace(/\r\n/g, '\n');
const OLD = new Date(Date.now() - 3 * 3_600_000).toISOString();
const task = (id: string, status: string, extra: object = {}) => ({
  id, title: `Task ${id}`, status, class: 'K', domain: `dom-${id}`, project: 'app', mission: 'm', value: 5, content_min: 30, depends_on: [], waiting_on: [],
  owned_files: [`lib/${id}.ts`], added_by: 'owner', added_at: OLD, ...extra,
});

describe('push-check lists the merged tasks per feature', { timeout: 120_000 }, () => {
  function setup() {
    const p = project(
      [
        task('A-1', 'done', { feature: 'board', done: OLD }), task('A-2', 'done', { feature: 'board', done: OLD }),
        task('A-3', 'waiting', { feature: 'board' }), task('P-1', 'done', { done: OLD }),
      ] as never,
      { push: { mode: 'threshold', minTasks: 0, controlsWarning: false } },
    );
    p.g(['update-ref', 'refs/remotes/origin/main', 'main']);
    for (const id of ['A-1', 'P-1', 'OLD-1', 'GONE-1', 'A-2']) p.g(['commit', '-q', '--allow-empty', '-m', `work ${id}`, '-m', `Queue-Task: ${id}`]);
    p.g(['commit', '-q', '--allow-empty', '-m', 'from outside the queue']);
    fs.writeFileSync(path.join(p.folder, 'queue-archive.json'), JSON.stringify({ version: 1, tasks: [task('OLD-1', 'done', { feature: 'login', done: OLD, archived_at: OLD })] }));
    const check = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ORCH, 'push-check.mjs'), ...args], { encoding: 'utf8', env: p.env, cwd: p.folder, windowsHide: true });
      return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
    };
    return { ...p, check };
  }

  // e2e-ok: the printed list beside an unchanged verdict and exit code is what the real command shows on a real git range
  it('names the merged and the open tasks of a feature, and the verdict and exit code are the same without the list', () => {
    const p = setup();
    const text = p.check();
    expect(text.out, text.err).toContain(
      ['Merged tasks by feature:', '  board: 2 task(s): A-1, A-2', '    still open: A-3', '  app: 1 task(s): P-1', '  login: 1 task(s): OLD-1', '  other: 1 task(s): GONE-1', ''].join('\n'),
    );
    const json = JSON.parse(p.check('--json').out);
    expect(json.batch.groups[0]).toEqual({ group: 'board', tasks: ['A-1', 'A-2'], open: ['A-3'] });

    // queue.json cannot be read: everything as before, only without the list.
    fs.writeFileSync(path.join(p.folder, 'queue.json'), '{');
    const bare = p.check();
    const verdict = (out: string) => out.split('\n').filter((l) => /^(Batch|Verdict): /.test(l));
    expect(bare.out).not.toContain('Merged tasks by feature');
    expect(verdict(text.out)).toHaveLength(2);
    expect(verdict(bare.out)).toEqual(verdict(text.out));
    expect([text.code, bare.code]).toEqual([2, 2]);
    const { groups, ...rest } = json.batch;
    expect(groups).toHaveLength(4);
    expect(JSON.parse(p.check('--json').out).batch).toEqual(rest);
  });

  it('the push guard hook and pushBatch.js do not read the queue for it', () => {
    expect(source('hook-push-guard.mjs')).not.toMatch(/groupMerged|groupLines|queueArchive|push-check\.mjs'\)/);
    const code = source('lib/pushBatch.js').split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
    expect(code).toContain('function groupMerged(');
    expect(code).not.toMatch(/queue\.json|queueArchive|hookQueueRead/);
  });
});

describe('the side panel of a split delivery', () => {
  const panel = source('queue-board/board/panel.js');
  const fn = (name: string) => {
    const at = panel.indexOf(`\nfunction ${name}(`);
    expect(at, name).toBeGreaterThan(0);
    return panel.slice(at, panel.indexOf('\n}\n', at) + 3);
  };
  /** The rows the panel draws for `id`: [name, text], a card button as [id]. */
  const rows = (cards: any[], id: string) => {
    const t = { perId: new Map(cards.map((k) => [k.id, { k, col: 'queue' }])) };
    const el = (_tag: string, attr: any, ...children: unknown[]) => attr?.text ?? children.flat(Infinity).join('');
    const draw = new Function('t', 'el', `${fn('facts')}${fn('splitFacts')} return splitFacts;`)(t, el);
    return draw(t.perId.get(id)!.k, (x: string) => `[${x}]`);
  };
  const card = (id: string, status: string, split_from?: string) => ({ id, status, ...(split_from ? { split_from } : {}) });

  it('links the original to its rest and the rest to its original', () => {
    const cards = [card('A', 'done'), card('A-REST', 'waiting', 'A'), card('B', 'done')];
    expect(rows(cards, 'A')).toEqual(['Split', 'Partly delivered, the rest is [A-REST]']);
    expect(rows(cards, 'A-REST')).toEqual(['Split', 'The rest of [A]']);
    expect(rows(cards, 'B')).toEqual([]);
    expect(panel).toMatch(/finish = [\s\S]{0,400}splitFacts\(k, idButton\)/);
  });

  it('says nothing on the original once the rest is done; a rest split again has both', () => {
    expect(rows([card('A', 'done'), card('A-REST', 'done', 'A')], 'A')).toEqual([]);
    expect(rows([card('A-REST', 'done', 'A'), card('A-REST2', 'running', 'A-REST')], 'A-REST')).toEqual([
      'Split', 'Partly delivered, the rest is [A-REST2]', 'Split', 'The rest of [A]',
    ]);
  });
});

describe('staged files in the main checkout', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-flowshow-'));
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  afterEach(() => collect.endPulseRound());
  const sha = 'a'.repeat(40);
  /** One pulse round on a stand-in git: what it says of `tasks`, and the git commands it ran. */
  const read = (tasks: object[], { status = 'M  a.js\0', diff = 'a.js\0', ahead = 1, found = [] as object[], held = new Set<string>() }: any = {}) => {
    const calls: string[] = [];
    const git = (args: string[]) => {
      calls.push(args[0]);
      if (args[0] === 'for-each-ref') return `refs/heads/main ${sha} 0 0\nrefs/heads/queue/R-1 ${sha} ${ahead} 0\n`;
      return args[0] === 'status' ? status : args[0] === 'diff' ? diff : null;
    };
    collect.beginPulseRound({ git });
    return { staged: collect.stagedFiles({ tasks }, { found, heldIds: held }), calls };
  };
  const review = task('R-1', 'review');

  it('names at most five files, what waits and that running tasks go on', () => {
    const names = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f\ng.js'];
    const { staged } = read([review], { status: `${names.map((n) => `M  ${n}`).join('\0')}\0 M not-staged.js\0?? new.js\0`, diff: `${names.join('\0')}\0not-staged.js\0` });
    expect(staged.files).toEqual(names);
    expect(staged.line).toMatch(/^STAGED FILES: a\.js, b\.js, c\.js, d\.js, e\.js \(\+1 more\) /);
    expect(staged.line).toMatch(/1 task\(s\) wait to merge \(R-1\).*until they are committed or unstaged.*Running tasks go on\.$/);
    // A file name with a line break never starts a line of its own.
    expect(read([review], { status: 'A  f\ng.js\0', diff: 'f\ng.js\0' }).staged.line).not.toContain('\n');
  });

  it('is silent when nothing waits, and asks git nothing then', () => {
    expect(read([task('W-1', 'waiting'), task('R-1', 'running')])).toEqual({ staged: null, calls: [] });
    expect(read([review], { held: new Set(['R-1']) }).staged).toBeNull();
    expect(read([task('R-1', 'review', { blocks: [{ code: 'other', from: OLD }] })]).staged).toBeNull();
    // Its commits are all in the base: nothing left to merge.
    expect(read([review], { ahead: 0 }).staged).toBeNull();
    // A running task that has handed in its delivery waits too.
    expect(read([task('R-1', 'running')], { found: [{ id: 'R-1', status: 'DONE' }] }).staged.files).toEqual(['a.js']);
  });

  it('a failed git status or diff gives no line; a stale index entry stops no merge and is not named', () => {
    expect(read([review], { status: null }).staged).toBeNull();
    expect(read([review], { diff: null }).staged).toBeNull();
    expect(read([review], { diff: '' }).staged).toEqual({ files: [], line: null });
  });

  it('is said once per set of files, never again by the clock, and again after the files were cleared', () => {
    const say = (staged: any) => pulse.sayStaged(staged, { folder, cursor: { session: 's' } });
    const one = { files: ['a.js'], line: 'STAGED FILES: a.js' };
    const two = { files: ['a.js', 'b.js'], line: 'STAGED FILES: a.js, b.js' };
    expect(say(one)).toEqual([one.line]);
    expect(say({ ...one, line: 'STAGED FILES: a.js, two tasks wait now' })).toEqual([]);
    const memory = path.join(folder, 'pulse-check-shown.json');
    fs.writeFileSync(memory, fs.readFileSync(memory, 'utf8').replace(/"at": "[^"]+"/, `"at": "${OLD}"`));
    expect(say(one)).toEqual([]);
    expect(say(null)).toEqual([]);
    expect(say(one)).toEqual([]);
    expect(say(two)).toEqual([two.line]);
    expect(say({ files: [], line: null })).toEqual([]);
    expect(say(two)).toEqual([two.line]);
  });

  // e2e-ok: two real pulses share the memory file, and the pulse's other lines must not drop this key from it
  it('the real pulse says it once, and not while no task waits to merge', { timeout: 120_000 }, () => {
    const said = (out: string) => out.split(/\r?\n/).filter((l) => l.startsWith('STAGED FILES: '));
    const p = project([task('R-1', 'review', { branch: 'queue/R-1', started: OLD, delivered: OLD })] as never, { push: { controlsWarning: false } });
    fs.writeFileSync(path.join(p.folder, 'repo', 'mine.txt'), 'mine\n');
    p.g(['add', '--', 'mine.txt']);
    const none = p.run(['pulse-check']);
    expect(said(none.out), none.error).toEqual([]);
    const tip = p.g(['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work']);
    p.g(['update-ref', 'refs/heads/queue/R-1', tip]);
    const first = p.run(['pulse-check']);
    expect(said(first.out), first.error).toEqual([expect.stringMatching(/^STAGED FILES: mine\.txt .*\(R-1\)/)]);
    const second = p.run(['pulse-check']);
    expect(said(second.out)).toEqual([]);
    expect([first.code, second.code]).toEqual([none.code, none.code]);
  });
});
