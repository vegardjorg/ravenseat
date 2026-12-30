// Unit tests for lib/taskTypes.js: the project's own task types (TYPE-DATA-1). That a task without a type gets what it got
// before is taskTypesGolden.test.ts; the commands run in queueTaskEdit.test.ts.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';

const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TT = require(`${LIB}/taskTypes.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;

const FULL = {
  label: 'Payments',
  base: 'D+',
  mission: 'Check currency rounding. Never log card data.',
  build: { client: 'codex', model: 'gpt-5', effort: 'high' },
  reviews: [
    { role: 'reviewer' },
    { name: 'second-look', role: 'reviewer', client: 'claude', model: 'opus', effort: 'high' },
    { role: 'money-reviewer', labels: ['pay'], paths: ['src/pay/**'], mostlyPaths: ['src/**'], blocks: false },
  ],
  gates: ['npm run test:pay'],
  match: { labels: ['payments'], paths: ['src/pay/**'] },
  triggers: [{ on: 'schedule', every: '7d', title: 'Look at the rates', mission: 'Compare them with the bank.' }, { on: 'merge', paths: ['src/pay/**'], start: true }],
};
const cfgOf = (taskTypes: unknown) => QC.merge(QC.STANDARD, { taskTypes });
const task = (more: object = {}) => ({ id: 'T-1', class: 'D', type: 'payments', status: 'waiting', ...more });
const typeOf = (types: unknown, override?: unknown, o: object = task()) => TT.typeOf(o, { cfg: cfgOf(types), queue: { tasks: [o], taskTypes: override } });
const lines = (types: unknown, override?: unknown, tasks: object[] = [task()]) => TT.setupLines({ cfg: cfgOf(types), queue: { tasks, taskTypes: override } }) as string[];

describe('typeOf', () => {
  it('gives the whole type, checked, with every field the plan names', () => {
    expect(typeOf({ payments: FULL })).toEqual({ name: 'payments', ...FULL });
    expect(lines({ payments: FULL })).toEqual([]);
  });

  it('is null for a task without a type, and then reads neither the config nor the queue', () => {
    const none = new Proxy({}, { get: () => { throw new Error('read'); } });
    for (const type of [undefined, null, '', '  ', 7]) expect(TT.typeOf(task({ type }), { cfg: none, queue: none }), String(type)).toBeNull();
  });

  it('takes the override in queue.json over the config: off, client, model and effort', () => {
    expect(typeOf({ payments: FULL }, { payments: { client: 'claude', effort: 'low' } }).build).toEqual({ client: 'claude', model: 'gpt-5', effort: 'low' });
    expect(typeOf({ payments: { base: 'K' } }, { payments: { model: 'opus' } }).build).toEqual({ model: 'opus' });
    expect(typeOf({ payments: FULL }, { payments: { off: true } })).toBeNull();
  });
});

describe('a fault is one line, and the rest holds', () => {
  // [what, the type, its line, what is left of it (null: the task runs as its class)]
  const CASES: [string, unknown, string, object | null][] = [
    ['a base that is not one of the four', { base: 'X', label: 'P' }, 'Task type payments: base is "X", not one of K, U, D, D+, so its tasks run as their class.', null],
    ['no base', { label: 'P', colour: 'red' }, 'Task type payments: it has no base (K, U, D or D+), so its tasks run as their class.', null],
    ['no object', 'D', 'Task type payments: it must be an object with a base, so its tasks run as their class.', null],
    ['an unknown field', { base: 'D', colour: 'red' }, 'Task type payments: the field colour is unknown, so it is left out.', { base: 'D' }],
    ['an unknown field inside', { base: 'D', build: { modell: 'opus', effort: 'low' } }, 'Task type payments: the field build.modell is unknown, so it is left out.', { base: 'D', build: { effort: 'low' } }],
    ['an unknown client', { base: 'D', build: { client: 'nobody', model: 'm' } }, 'Task type payments: build.client names the unknown client "nobody"', { base: 'D', build: { model: 'm' } }],
    ['a wrong effort', { base: 'D', build: { effort: 'huge' } }, 'Task type payments: build.effort must be one of low, medium, high, max, so it is left out.', { base: 'D', build: {} }],
    ['a wrong model', { base: 'D', build: { model: 'two words' } }, 'Task type payments: build.model must be 1 to 120 characters', { base: 'D', build: {} }],
    ['a review without a role', { base: 'D', reviews: [{ client: 'claude' }, { role: 'reviewer' }] }, 'Task type payments: reviews[0] needs role, so it is left out.', { base: 'D', reviews: [{ role: 'reviewer' }] }],
    ['only wrong reviews: not set, never none', { base: 'D', reviews: [{ role: 'No Role' }] }, 'Task type payments: reviews[0].role must be a name', { base: 'D' }],
    ['a wrong condition', { base: 'D', reviews: [{ role: 'reviewer', paths: 'src' }] }, 'Task type payments: reviews[0].paths must be a list of texts, so it is left out.', { base: 'D', reviews: [{ role: 'reviewer' }] }],
    ['wrong gates', { base: 'D', gates: 'npm test' }, 'Task type payments: gates must be a list of texts, so it is left out.', { base: 'D' }],
    ['an unknown trigger', { base: 'D', triggers: [{ on: 'noon' }] }, 'Task type payments: triggers[0].on is "noon", not one of merge, schedule, so it is left out.', { base: 'D' }],
    ['a schedule without a time', { base: 'D', triggers: [{ on: 'schedule' }] }, 'Task type payments: triggers[0] needs every, so it is left out.', { base: 'D' }],
  ];
  it.each(CASES)('%s', (_what, raw, line, left) => {
    const said = lines({ payments: raw });
    expect(said).toHaveLength(1);
    expect(said[0].startsWith(line), said[0]).toBe(true);
    expect(typeOf({ payments: raw })).toEqual(left && { name: 'payments', ...left });
    // add and edit say the same about a task that names it, and start with the task.
    expect(TT.taskLines(task(), { cfg: cfgOf({ payments: raw }) })).toEqual([left ? `WARNING: T-1: ${said[0].replace('Task type payments:', 'in type payments,')}` :expect.stringMatching(/^WARNING: T-1: type payments cannot be used \(.+\), so it runs as class D\.$/)]);
  });

  it('an unknown or deleted type, a name that cannot be used, and a setting that is no object', () => {
    expect(typeOf({})).toBeNull();
    expect(lines({}, undefined, [task(), task({ id: 'T-2' }), task({ id: 'T-3', status: 'done' })])).toEqual(['T-1, T-2: type payments is not in taskTypes, so the class decides.']);
    expect(TT.taskLines(task(), { cfg: cfgOf({}) })).toEqual(['WARNING: T-1: type payments is not in taskTypes, so it runs as class D.']);
    expect(lines({ 'd+': { base: 'K' } }, undefined, [])).toEqual(['Task type "d+": the name is one of the built-in types, so its tasks run as their class.']);
    expect(lines({ 'Pay\u001b[31m': { base: 'K' } }, undefined, [])[0]).toMatch(/^Task type "Pay\\u001b\[31m": the name must be/);
    for (const wrong of ['D', 3, []]) {
      expect(lines(wrong, undefined, []), String(wrong)).toEqual(['Task types: the setting taskTypes must be an object, so no type is read.']);
      expect(typeOf(wrong)).toBeNull();
    }
  });

  it('a comment key beside the types is no type, in the raw file and the override', () => {
    const cfg = { taskTypes: { _note: 'ours', $comment: 'x', payments: { base: 'D' } } };
    const queue = { tasks: [], taskTypes: { _note: 'mine' } };
    expect(TT.setupLines({ cfg, queue })).toEqual([]);
    expect([...TT.typesOf({ cfg, queue }).types.keys()]).toEqual(['payments']);
  });

  it('a damaged override leaves the type of the config', () => {
    const own = { payments: { base: 'D', build: { model: 'opus' } } };
    const whole = { name: 'payments', ...own.payments };
    for (const [override, line] of [
      ['off', 'Task types: taskTypes in queue.json must be an object, so no override is read.'],
      [{ payments: 'off' }, 'Task type payments: queue.json must be an object, so it is left out.'],
      [{ payments: { off: 'yes' } }, 'Task type payments: queue.json.off must be true or false, so it is left out.'],
      [{ payments: { base: 'K' } }, 'Task type payments: the field queue.json.base is unknown, so it is left out.'],
      [{ old: { off: true } }, 'Task type old: queue.json changes it, but it is not in taskTypes, so the change does nothing.'],
    ] as [unknown, string][]) {
      expect(lines(own, override), line).toEqual([line]);
      expect(typeOf(own, override), line).toEqual(whole);
    }
    expect(TT.taskLines(task(), { cfg: cfgOf(own), queue: { taskTypes: 'off' } })).toEqual(['WARNING: T-1: taskTypes in queue.json must be an object, so no override is read.']);
  });

  it('show has room for three lines and names the command for the rest', () => {
    const many = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((n) => [n, {}]));
    const said = TT.showLines({ cfg: cfgOf(many), queue: { tasks: [] } });
    expect(said).toHaveLength(4);
    expect(said[3]).toBe('2 more about task types: ravenseat types');
  });
});

describe('settleType: the class and the type of a new or edited task', () => {
  const settled = (o: Record<string, unknown>, types: unknown = { payments: FULL }, more = {}) => {
    const note = TT.settleType(o, { cfg: cfgOf(types), ...more });
    return { ...o, note };
  };
  it('a task with only a type gets its base; a class it has is kept', () => {
    expect(settled({ type: ' Payments ' })).toEqual({ type: 'payments', class: 'D+', note: null });
    expect(settled({ type: 'payments', class: 'K' })).toEqual({ type: 'payments', class: 'K', note: null });
    // Turned off, it still says what the task is built on.
    expect(settled({ type: 'payments' }, { payments: FULL }, { queue: { taskTypes: { payments: { off: true } } } })).toMatchObject({ class: 'D+' });
  });
  it('without a usable base the task gets D, the class with a review; lite and edit choose themselves', () => {
    expect(settled({ type: 'gone' })).toEqual({ type: 'gone', class: 'D', note: null });
    expect(settled({ type: 'gone' }, {}, { fallback: false })).toEqual({ type: 'gone', note: null });
  });
  it('one of the four is the class itself, and a value that is no text is left out with a line', () => {
    expect(settled({ type: 'd+' })).toEqual({ class: 'D+', note: null });
    expect(settled({ type: 'K', class: 'D' })).toEqual({ class: 'D', note: 'type K is left out: the task has class D' });
    expect(settled({ type: { a: 1 }, class: 'D' })).toEqual({ class: 'D', note: 'type must be text, so it is left out' });
    expect(settled({ type: '', class: 'D' })).toEqual({ class: 'D', note: null });
  });
});

describe('ravenseat types', () => {
  it('lists the four first, then the own ones, each value with where it comes from', () => {
    const cfg = { ...cfgOf({ payments: FULL, bad: {} }), models: { byClass: { K: 'haiku' } } };
    const text = TT.listLines({ cfg, queue: { tasks: [], taskTypes: { payments: { model: 'opus' } } } }) as string[];
    expect(text.filter((l) => /^ {2}\S/.test(l))).toEqual(['  K: built in', '  U: built in', '  D: built in', '  D+: built in', '  payments: on top of D+', '  bad: not in use']);
    expect(text).toContain('    model: haiku (models.byClass.K)');
    expect(text).toContain('    reviews: reviewer, reviewer-security (built in)');
    expect(text).toContain('    client: codex (queue.config.json)');
    expect(text).toContain('    model: opus (queue.json)');
    expect(text).toContain('    label: Payments (queue.config.json)');
    expect(text.at(-1)).toBe('Task type bad: it has no base (K, U, D or D+), so its tasks run as their class.');
  });

  it('shows the model a start would use: one the routed client does not take is left out', () => {
    const shown = (build: unknown) => {
      const cfg = { ...cfgOf({}), clientRoutes: { build }, models: { byClass: { K: 'sonnet' } } };
      return (TT.listLines({ cfg, hostId: 'claude' }) as string[]).slice(2, 4);
    };
    expect(shown('codex')).toEqual(['    client: codex (clientRoutes.build)', "    model: the client's default (built in)"]);
    expect(shown({ client: 'codex', model: 'gpt-5' })[1]).toBe('    model: gpt-5 (clientRoutes.build)');
  });

  it('changes the override and takes it away again, and stores no wrong value', () => {
    const queue: Record<string, unknown> = { tasks: [] };
    const change = (action: string, name: string, field?: string, value?: string) => TT.changeOverride(queue, { cfg: cfgOf({ payments: FULL }), action, name, field, value });
    expect(change('set', 'payments', 'client', 'Claude').text).toBe('payments: client claude.');
    expect(change('off', 'payments').text).toContain('turned off');
    expect(queue.taskTypes).toEqual({ payments: { client: 'claude', off: true } });
    expect(change('set', 'payments', 'effort', 'huge').error).toContain('effort must be one of');
    expect(change('set', 'payments', 'base', 'K').error).toBe('the field is one of client, model, effort');
    expect(change('off', 'nope').error).toBe('there is no type nope in taskTypes');
    expect(change('off', 'K').error).toContain('K is built in');
    change('on', 'payments');
    expect(change('set', 'payments', 'client', 'standard').text).toBe('payments: client as queue.config.json has it.');
    expect(queue).toEqual({ tasks: [] });
    queue.taskTypes = { old: { off: true } };
    expect(change('reset', 'old').error).toBeUndefined();
    expect(queue).toEqual({ tasks: [] });
  });
});

describe('the shape in the config schema', () => {
  it('has every field of a type, and the example of the plan', () => {
    const { properties } = TT.schema();
    expect(Object.keys(properties).sort()).toEqual(Object.keys(FULL).sort());
    expect(Object.keys(properties.build.properties)).toEqual(TT.OVERRIDES);
    expect(Object.keys(properties.reviews.items.properties).sort()).toEqual(['blocks', 'client', 'effort', 'labels', 'model', 'mostlyPaths', 'name', 'paths', 'role']);
    expect(Object.keys(properties.triggers.items.properties).sort()).toEqual(['every', 'mission', 'on', 'paths', 'start', 'title']);
  });
});

describe('two types never share a package', () => {
  const L = require(`${LIB}/queueLogic.js`) as any;
  const { foldBlockers } = require(`${LIB}/logic/fold.js`) as any;
  const small = (id: string, more: object = {}) => ({ id, title: id, domain: 'd', class: 'K', mission: 'm', status: 'waiting', content_min: 20, owned_files: [`${id}.js`], ...more });

  it('a pack of one type keeps it; a mix is refused with the types', () => {
    const pack = (a: object, b: object) => L.batchPack({ tasks: [small('A-1', a), small('A-2', b)] }, ['A-1', 'A-2'], { newId: 'A-S', mission: 'x.md' });
    expect(pack({ type: 'payments' }, { type: 'payments' }).new).toMatchObject({ class: 'K', type: 'payments' });
    expect(pack({}, {}).new).not.toHaveProperty('type');
    expect(pack({ type: 'payments' }, {}).error.join()).toContain('different types (A-1: payments, A-2: none)');
  });

  it('a fold needs the same type', () => {
    const why = (a: object, b: object) => foldBlockers(small('A-1', a), small('A-2', b), [], {}).map((x: { text: string }) => x.text).join();
    expect(why({ type: 'payments' }, {})).toContain('type payments against (none)');
    expect(why({ type: 'payments' }, { type: 'payments' })).toBe('');
  });
});
