// =============================================================
// review2212Small.test.ts: the small faults of the outside review of 22.12 (REVIEW-2212-SMALL-1).
//   1. a usage limit pause a newer reading has lifted never comes back from the older record,
//   3. a guard script that is no test is never an automatic grant,
//   4. the Undo of a model choice is still there when the statistics page is drawn again,
//   5. models.<agent> takes only names of agents that exist,
//   6. the flag harvest leaves git's own flags out and reads a flag with a capital whole,
//   7. the thinking card says 0 %, not "Not recorded yet", when every recorded share is 0.
// Fault 2 (a limit type the status line has no window for) stays as it is: usageLimitScope.test.ts pins it.
// Pure: no process; the first part writes to a temporary data folder.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { staleDocFlags, usageFlags } from '../../../../scripts/lib/repoGuardScans.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const UL = require(`${LIB}/usageLimit.js`) as any;
const GD = require(`${LIB}/grantDecision.js`) as any;
const R = require(`${LIB}/settingsRegistry.js`) as any;

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('1. a pause a newer reading has lifted never comes back', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  // The hook calls recordFor with the real clock, so the times are around it.
  const START = Date.now() - 60 * MIN;
  const iso = (ms: number) => new Date(ms).toISOString();
  const hit = (min: number, type: string | null, hours: number) => ({ until: iso(START + hours * HOUR), at: iso(START + min * MIN), type, source: 'transcript' });
  const window = (min: number, percent: number, resets: number | null = null) => ({ used_percentage: percent, resets_at: resets, measured: iso(START + min * MIN) });
  const reading = (seven: object | null, five: object | null = null) => ({ session: 'orch-1', seen: iso(START), five_hour: five, seven_day: seven });
  const at = (min: number) => START + min * MIN;

  it('a 5-hour hit after the weekly pause was lifted pauses only until the 5-hour reset', () => {
    const low = reading(window(10, 1));
    const rec = UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'five_hour', 3), null, at(20));
    expect(UL.effective(rec, 'account', at(25), low)).toMatchObject({ until: iso(START + 3 * HOUR), type: 'five_hour' });
    // Without a reading of the weekly window both hold.
    expect(UL.effective(rec, 'account', at(25), null)).toMatchObject({ until: iso(START + 30 * HOUR), type: 'seven_day' });
  });

  it('the weekly part lifted, the 5-hour part over by its own reset: nothing holds', () => {
    const rec = UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'five_hour', 3), null, at(20));
    const later = START + 4 * HOUR;
    const passed = reading(window(30, 1), window(15, 100, (START + 3 * HOUR) / 1000));
    expect(UL.effective(rec, 'queue', later, passed)).toBeNull();
  });

  it('the same window hit again with an earlier reset does not bring the lifted, later one back', () => {
    const low = reading(window(10, 1));
    expect(UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'seven_day', 5), null, at(20), low).until).toBe(iso(START + 5 * HOUR));
    // Nothing lifted it: the later reset holds, as before.
    expect(UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'seven_day', 5), null, at(20)).until).toBe(iso(START + 30 * HOUR));
  });

  it('three kinds hit: each keeps its own reset and its own hit time, and ends by itself', () => {
    const two = UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'five_hour', 3), null, at(20));
    const rec = UL.recordFor(two, hit(30, 'seven_day_opus', 50), null, at(30));
    const parts = [['seven_day', 30, 0], ['five_hour', 3, 20], ['seven_day_opus', 50, 30]] as const;
    expect(rec.hits).toEqual(parts.map(([type, hours, min]) => ({ type, until: iso(START + hours * HOUR), at: iso(at(min)) })));
    expect(rec).toMatchObject({ until: iso(START + 50 * HOUR), type: 'seven_day_opus', at: iso(START), last: iso(at(30)) });
    // One whose reset has passed is gone from the next record; the other two stay.
    const next = UL.recordFor(rec, hit(240, 'seven_day', 40), null, at(240));
    expect(next.hits.map((h: any) => [h.type, h.until])).toEqual([['seven_day_opus', iso(START + 50 * HOUR)], ['seven_day', iso(START + 40 * HOUR)]]);
  });

  it('an old hit of unknown type beside a typed one: each is lifted by its own rule', () => {
    const rec = UL.recordFor(hit(0, null, 30), hit(20, 'five_hour', 3), null, at(20));
    expect(rec.hits.map((h: any) => h.type)).toEqual([null, 'five_hour']);
    expect(UL.effective(rec, 'account', at(25), null)).toMatchObject({ until: iso(START + 30 * HOUR), type: null });
    // Every window low after the unknown hit but before the 5-hour one: only the unknown one is over.
    expect(UL.effective(rec, 'account', at(25), reading(window(10, 1), window(10, 1)))).toMatchObject({ until: iso(START + 3 * HOUR), type: 'five_hour' });
    // One window still full: the unknown one holds.
    expect(UL.effective(rec, 'account', at(25), reading(window(10, 100), window(10, 1)))).toMatchObject({ until: iso(START + 30 * HOUR), type: null });
  });

  it('the same window hit again with a later reset: the later reset holds, alone and beside another kind', () => {
    const one = UL.recordFor(hit(0, 'five_hour', 3), hit(20, 'five_hour', 5), null, at(20));
    expect(one).toMatchObject({ until: iso(START + 5 * HOUR), at: iso(START), last: iso(at(20)) });
    expect(one.hits).toBeUndefined();
    const both = UL.recordFor(UL.recordFor(hit(0, 'five_hour', 3), hit(10, 'seven_day', 30), null, at(10)), hit(20, 'five_hour', 5), null, at(20));
    expect(both.hits.find((h: any) => h.type === 'five_hour')).toEqual({ type: 'five_hour', until: iso(START + 5 * HOUR), at: iso(at(20)) });
  });

  /** A data folder with the bound session orch-1, a saved pause and that session's reading. */
  function folder(rec: object, bound: object | null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-2212-'));
    temporary.push(dir);
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify({ session_id: 'orch-1' }));
    fs.writeFileSync(path.join(dir, 'rate-limits.json'), JSON.stringify({ time: iso(START), client: 'claude', bound }));
    UL.write(dir, rec);
    return dir;
  }

  it('as the hook saves it (read, recordFor, write): the lifted pause is not in the new record, an account stays', () => {
    const accounts = { 'work-2': hit(0, 'seven_day', 40) };
    const dir = folder({ ...hit(0, 'seven_day', 30), accounts }, reading(window(10, 1)));
    UL.write(dir, UL.recordFor(UL.read(dir), hit(20, 'five_hour', 3), null));
    expect(UL.read(dir)).toEqual({ ...hit(20, 'five_hour', 3), accounts });
  });

  it('the pulse saves a part that is over, so it stays over when the reading is gone', () => {
    const both = UL.recordFor(hit(0, 'seven_day', 30), hit(20, 'five_hour', 3), null, at(20));
    const dir = folder(both, reading(window(30, 1), window(30, 100)));
    expect(UL.dropLifted(dir)).toBeNull();
    expect(UL.effective(UL.read(dir), 'account')).toMatchObject({ until: iso(START + 3 * HOUR), type: 'five_hour' });
  });

  it('a saved pause that starts with a BOM (a Windows editor adds one) is still read', () => {
    const rec = hit(0, 'seven_day', 30);
    const dir = folder(rec, null);
    fs.writeFileSync(path.join(dir, 'usage-limit.json'), `﻿${JSON.stringify(rec)}`);
    expect(UL.read(dir)).toEqual(rec);
  });

  it('a record saved before this change (types, one reset) still needs every window', () => {
    const old = { ...hit(0, 'seven_day', 30), last: iso(at(20)), types: ['seven_day', 'five_hour'] };
    expect(UL.liftedBy(old, reading(window(30, 1)), at(40))).toBeNull();
    expect(UL.liftedBy(old, reading(window(30, 1), window(30, 4)), at(40))).toMatchObject({ windows: [{ percent: 1 }, { percent: 4 }] });
  });
});

describe('3. a guard script is never an automatic grant', () => {
  const guards = (list: object[], extra: Record<string, string> = {}) => (p: string) =>
    ({ '.ravenseat/guards.json': JSON.stringify({ guards: list }), ...extra })[p] ?? null;
  const why = (p: string, readText: (p: string) => string | null) => GD.neverAutoReason(p, { readText });
  const pkg = (scripts: Record<string, string>) => ({ 'package.json': JSON.stringify({ scripts }) });

  it.each([
    ['the command', { command: 'node scripts/check-rows.mjs --strict' }, {}],
    ['the runner', { runner: 'node ./scripts/check-rows.mjs' }, {}],
    ['an npm script', { command: 'npm run rows' }, pkg({ rows: 'npm run rows:all', 'rows:all': 'node scripts/check-rows.mjs && echo ok' })],
    ['a command in another folder', { command: 'cd scripts && node check-rows.mjs' }, {}],
    ['a glob', { command: 'node scripts/*.mjs' }, {}],
    ['the fixture', { fixture: 'scripts/check-rows.mjs' }, {}],
    ['its name without the extension', { command: 'node scripts/check-rows' }, {}],
    ['a path from a variable', { command: 'node ${ROOT}/scripts/check-rows.mjs' }, {}],
    ['a path with backslashes', { command: 'node scripts\\check-rows.mjs' }, {}],
    ['a glob on the file name', { command: 'cd scripts && node check-*.mjs' }, {}],
    ['a glob with braces', { command: 'node tools/{check,list}-rows.mjs' }, {}],
    ['npm run with an option before the script name', { command: 'npm run --silent rows' }, pkg({ rows: 'node scripts/check-rows.mjs' })],
    ['npm with an option and its value first', { command: 'npm --prefix . run rows' }, pkg({ rows: 'node scripts/check-rows.mjs' })],
    ['a package.json with a BOM', { command: 'npm run rows' }, { 'package.json': `﻿${JSON.stringify({ scripts: { rows: 'node scripts/check-rows.mjs' } })}` }],
    ['the config file of a static checker', { command: 'npx eslint -c scripts/check-rows.mjs src' }, {}],
    ['the same name with another extension', { command: 'node dist/check-rows.js' }, {}],
    ['a glob with another extension', { command: 'cd dist && node check-*.js' }, {}],
    ['a glob on the extension', { command: 'cd scripts && node check-rows.*' }, {}],
    ['another case, with backslashes', { command: 'node Scripts\\Check-Rows.MJS' }, {}],
    ['a glob that is the whole folder', { command: 'node scripts/*' }, {}],
  ])('named by %s', (_label, guard, extra) => {
    expect(why('scripts/check-rows.mjs', guards([guard], extra as Record<string, string>))).toMatch(/^a guard script/);
  });

  it('the path itself in another case is the same file (Windows)', () => {
    expect(why('Scripts\\Check-Rows.MJS', guards([{ command: 'node scripts/check-rows.mjs' }]))).toMatch(/^a guard script/);
  });

  it('a typescript guard run by its built .js name is asked, a longer name with the same start is not', () => {
    const list = guards([{ command: 'node dist/check-rows.js' }]);
    expect(why('src/check-rows.ts', list)).toMatch(/^a guard script/);
    for (const p of ['src/check-rows-all.ts', 'src/check.ts', 'src/check-rows.view.ts']) expect(why(p, list), p).toBeNull();
  });

  it('a last part of wildcards alone counts for its folder only', () => {
    for (const command of ['node scripts/*', 'node scripts/**', 'node scripts/*.*', 'cd scripts && node *.js']) expect(why('src/rows.ts', guards([{ command }])), command).toBeNull();
    expect(why('scripts/deep/rows.mjs', guards([{ command: 'node scripts/*' }]))).toMatch(/^a guard script/);
  });

  // Accepted, on purpose: any word of the command counts, so a file named as an npm or shell word is asked once too often.
  it('a file named as a word of the command (run, lint) is asked too', () => {
    const list = guards([{ command: 'npm run lint' }]);
    for (const p of ['src/run.ts', 'scripts/lint.mjs']) expect(why(p, list), p).toMatch(/^a guard script/);
    expect(why('src/runner.ts', list)).toBeNull();
  });

  it('another file, a static check and a folder stop nothing; a registry that cannot be read does', () => {
    const list = [{ command: 'node scripts/check-rows.mjs' }, { command: 'npx eslint scripts/*.mjs' }, { command: 'npx vitest run scripts' }, { command: 'npm run lint' }];
    for (const p of ['scripts/rows.mjs', 'scripts/recheck-rows.mjs', 'src/rows.ts']) expect(why(p, guards(list)), p).toBeNull();
    expect(why('scripts/rows.mjs', () => '{ broken')).toMatch(/cannot be read/);
  });

  it('a broken package.json: an unrelated file is still granted, a script the command names is still asked', () => {
    const readText = guards([{ command: 'npm run rows' }, { command: 'node scripts/check-rows.mjs' }], { 'package.json': '{ broken' });
    expect(why('scripts/cells.mjs', readText)).toBeNull();
    expect(why('scripts/check-rows.mjs', readText)).toMatch(/guard script/);
  });

  it("with this repo's own guards.json and package.json, ordinary source files stop nothing", () => {
    const readText = (p: string) => fs.readFileSync(path.join(__dirname, '../../../..', p), 'utf8');
    for (const p of ['plugin/scripts/orchestrator/lib/usageLimit.js', 'plugin/scripts/orchestrator/cli/merge.mjs', 'scripts/precheck-guards.mjs', 'src/rows.ts'])
      expect(why(p, readText), p).toBeNull();
  });

  // GRANT-AUTO-3 (owner 22.12, point 4): a reviewer checks a guard script instead of the owner.
  it('a protected guard script next to an owned file is a review-grant, its neighbour a plain one', () => {
    const task = { id: 'A-1', title: 'Rows', mission: 'Add a row.', status: 'running', owned_files: ['plugin/scripts/rows.mjs'], approved_by: 'ravenseat' };
    const readText = guards([{ command: 'node plugin/scripts/check-rows.mjs' }]);
    const decide = (p: string) => GD.grantDecision(task, p, { protectedPaths: ['plugin/'], config: {}, readText });
    expect(decide('plugin/scripts/check-rows.mjs')).toMatchObject({ decision: 'grant', rule: 'review-grant', reason: expect.stringMatching(/^review-grant: a guard script/) });
    expect(decide('plugin/scripts/cells.mjs')).toMatchObject({ decision: 'grant', rule: 'plausible' });
  });
});

describe('4 and 7. the thinking card', () => {
  // The file runs whole (no function is cut out of it), with plain objects for the board's el() and SVG nodes.
  const source = fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/statistics.js'), 'utf8');
  const el = (tag: string, attrs: any, ...kids: any[]) => {
    const n: any = { tag, attrs: attrs ?? {}, kids: kids.flat(Infinity).filter(Boolean) };
    n.append = (...c: any[]) => n.kids.push(...c.flat(Infinity).filter(Boolean));
    n.setAttribute = (k: string, v: string) => (n.attrs[k] = v);
    n.addEventListener = () => {};
    return n;
  };
  const all =(n: any): any[] => (n && typeof n === 'object' ? [n, ...(n.kids ?? []).flatMap(all)] : []);
  const undoOf = (card: any) => all(card).find((x) => String(x.attrs.class ?? '').includes('thinking-undo'));
  const texts = (card: any) => all(card).map((x) => x.attrs.text ?? '').join(' ');
  /** A fresh page: draws the cost tab with these roles and gives its thinking card. `write` is the settings route. */
  function page(write: (k: string, v: string) => Promise<unknown>): (roles: object) => any {
    const doc = {
      addEventListener: () => {},
      getElementById: () => null,
      createElementNS: (_ns: string, tag: string) => Object.defineProperty(el(tag, {}), 'textContent', { set(v: string) { this.attrs.text = v; } }),
    };
    // eslint-disable-next-line no-new-func
    const costTab = new Function('el', 'toggletip', 'store', 't', 'window', 'document', 'helpText', 'writeWithWeaken', `${source}\nreturn costSectionOf;`)(
      el, () => el('button', {}), { getItem: () => null, setItem: () => {} }, { stat: {} }, { addEventListener: () => {} }, doc, () => null,
      (_route: string, { key, value }: { key: string; value: string }) => write(key, value),
    );
    return (roles) => {
      const cost = { roles, phases: [], tokenMix: [], context: { points: [], cap: 300_000, near: 0, source: 'default' } };
      const tab = costTab({ keyFigures: {}, costPerDay: [], windowDays: 14, sections: { cost } });
      return all(tab).find((x) => x.attrs['data-card'] === 'thinking');
    };
  }
  const roles = (model_set: string | null, thinking_pct = 80) => ({ state: 'ok', rows: [{ name: 'track', model: 'opus', thinking_pct, model_set }] });
  const tryIt = (card: any) => all(card).find((x) => String(x.attrs.class ?? '').includes('thinking-try')).attrs.onclick();

  it('Undo is there after the page is drawn again, puts the old value back, and is then gone', async () => {
    const calls: string[] = [];
    const draw = page(async (k: string, v: string) => (calls.push(`${k}=${v}`), { ok: true }));
    expect(undoOf(draw(roles(null)))).toBeUndefined();
    await tryIt(draw(roles(null)));
    const again = draw(roles('sonnet'));
    expect(texts(again)).toContain('track to sonnet');
    await undoOf(again).attrs.onclick();
    expect(calls).toEqual(['models.track=sonnet', 'models.track=none']);
    expect(undoOf(draw(roles(null)))).toBeUndefined();
  });

  it('a model changed somewhere else since is not undone', async () => {
    const draw = page(async () => ({ ok: true }));
    await tryIt(draw(roles(null)));
    const other = draw(roles('haiku'));
    expect(undoOf(other)).toBeUndefined();
    expect(texts(other)).not.toContain('Model per agent changed');
  });

  it('every recorded share at 0: says 0 %, not "Not recorded yet"; no share at all still says that', () => {
    const draw = page(async () => null);
    expect(texts(draw(roles(null, 0)))).toContain('every share is 0 %');
    expect(texts(draw(roles(null, 0)))).not.toContain('Not recorded yet');
    expect(texts(draw({ state: 'ok', rows: [{ name: 'track', thinking_pct: null }] }))).toContain('Not recorded yet.');
  });
});

describe('5. models.<agent> takes only agents that exist', () => {
  it('a name no agent has gives no row; a shipped one and a project one do', () => {
    expect(R.rowFor('models.trak')).toBeNull();
    expect(R.isPublic('models.trak')).toBe(false);
    expect(R.rowFor('models.track')?.key).toBe('models.track');
    expect(R.modelAgent('models.my-agent', () => new Set(['my-agent']))).toBe('my-agent');
  });

  it('an agent file that cannot be read does not hide the ones after it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-2212-'));
    temporary.push(dir);
    // A folder named as a file: reading it fails. The good file is inside it, since a recursive listing names a folder
    // before what it holds on every file system; the order of two files side by side is not certain.
    fs.mkdirSync(path.join(dir, 'agents', 'a-broken.md'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', 'a-broken.md', 'b-file.md'), '---\nname: my-agent\n---\n');
    const names = R.agentNames([dir]);
    expect(names.has('my-agent')).toBe(true);
    expect(names.has('b-file')).toBe(true);
  });

  it('with no agent folder to check against, a well-formed name is taken', () => {
    expect(R.modelAgent('models.trak', () => new Set())).toBe('trak');
  });
});

describe('6. the flag harvest', () => {
  it('leaves out the flags of a git call and of a git command in a text', () => {
    const code = [
      "spawnSync('git', ['-C', dir, 'status', '--porcelain', `${x}[`, '--untracked-files=no'], { cwd });",
      "const r = git('merge-base', '--is-ancestor', a, b);",
      "die('run git worktree list --verbose first');",
      "if (a.includes('--mine')) flag('--own-flag');",
    ].join('\n');
    expect([...usageFlags(code)].sort()).toEqual(['--mine', '--own-flag']);
  });

  it('keeps our own flag after a git command in the same line', () => {
    expect([...usageFlags('  pr [--draft]   runs git push --quiet, then stops with --hold')].sort()).toEqual(['--draft', '--hold']);
  });

  it('reads a flag with a capital whole, in the source and in a doc', () => {
    expect([...usageFlags("a.includes('--dryRun')")]).toEqual(['--dryRun']);
    expect(staleDocFlags('Run `ravenseat x --dryRun`.', new Set(['--dry']))).toEqual([{ flag: '--dryRun', line: 1 }]);
  });
});
