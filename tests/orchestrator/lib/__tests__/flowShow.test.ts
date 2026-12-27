// =============================================================
// flowShow.test.ts: FLOW-SHOW-1, three places that show the owner what was hidden before.
//
// Locks: (1) the push guard hook never reads the queue for push-check's list; (2) the side panel links a split delivery
// both ways; (3) the pulse names staged files once per set while a task waits to merge. Pure or on a stand-in git: the
// real push-check and pulse-check are in __tests__/pulseHungFlow.test.ts, the grouping's rules in pushBatch.unit.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ORCH = path.join(CLIENT, '..');
const collect = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as any;
const pulse = (await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs')) as any;
const { board } = (await import('../../../../plugin/scripts/orchestrator/lib/queueBoard.js')) as any;
const { applySplit } = (await import('../../../../plugin/scripts/orchestrator/lib/partialSplit.js')) as any;

const source = (file: string) => fs.readFileSync(path.join(ORCH, file), 'utf8').replace(/\r\n/g, '\n');
const OLD = new Date(Date.now() - 3 * 3_600_000).toISOString();
const task = (id: string, status: string, extra: object = {}) => ({
  id, title: `Task ${id}`, status, class: 'K', domain: `dom-${id}`, project: 'app', mission: 'm', value: 5, content_min: 30, depends_on: [], waiting_on: [],
  owned_files: [`lib/${id}.ts`], added_by: 'owner', added_at: OLD, ...extra,
});

describe('push-check lists the merged tasks per feature', () => {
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

  it('has the link in the card data the board serves for a real split', () => {
    const queue = { tasks: [task('A', 'done', { done: OLD }), task('B', 'waiting')] };
    expect(applySplit(queue, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: ['lib/A.ts'], text: '' })?.rest).toBe('A-REST');
    const cards = Object.values(board(queue, {}).columns).flat() as any[];
    expect(rows(cards, 'A')).toEqual(['Split', 'Partly delivered, the rest is [A-REST]']);
    expect(rows(cards, 'A-REST')).toEqual(['Split', 'The rest of [A]']);
    // A card that was never split does not grow.
    expect(cards.find((k) => k.id === 'B')).not.toHaveProperty('split_from');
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
});
