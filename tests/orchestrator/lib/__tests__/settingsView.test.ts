// =============================================================
// settingsView.test.ts: lib/settingsView.js, what `ravenseat settings`, the board's grouped settings and
// `ravenseat settings set` read from the registry (plans/innstillinger-vurdering-2026-11-12.md, steps 4 to 6b).
//
// Why: the registry (lib/settingsRegistry.js) is the one list of settings. This file checks the parts built on it:
//   - the grouping: each category with its basic rows first and the advanced ones marked, in the registry's order;
//   - the lite filter: a full-only row (maxDPlus, maxPerDomain) is not shown in lite but counted on one line, and a
//     category with nothing for lite is one closed line;
//   - the current value, the default for the mode and the weakened guards (the banner and the CLI's first line);
//   - the value parser and the rule for when a change needs the owner's confirmation (only a weaker value);
//   - the shared writer, which keeps the form of queue.config.json (its order, indentation and `_comment` keys).
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const configFor = (own: object) => KK.merge(KK.STANDARD, own);
const view = (o: { own?: object; queue?: object; migrations?: boolean; rows?: unknown[] } = {}) =>
  SV.settingsView({ config: configFor(o.own ?? {}), queue: o.queue ?? { tasks: [] }, migrations: o.migrations ?? true, rows: o.rows });
const rowsOf = (v: any, id: string) => v.categories.find((c: any) => c.id === id).rows;
const keysOf = (v: any, id: string) => rowsOf(v, id).map((r: any) => r.key);

describe('the grouping', () => {
  it('all sixteen categories in the registry order, basic rows first, every row once', () => {
    const v = view();
    expect(v.categories.map((c: any) => c.id)).toEqual(R.CATEGORIES.map((c: any) => c.id));
    for (const c of v.categories) {
      const levels = c.rows.map((r: any) => r.level);
      expect(levels.indexOf('advanced') < 0 || levels.lastIndexOf('basic') < levels.indexOf('advanced'), c.id).toBe(true);
    }
    expect(v.categories.flatMap((c: any) => c.rows.map((r: any) => r.key)).sort()).toEqual(
      R.SETTINGS.map((r: any) => r.key).sort(),
    );
  });

  it('each row says where it is stored, in words', () => {
    const r = (k: string) => view().categories.flatMap((c: any) => c.rows).find((x: any) => x.key === k);
    expect(r('limits.maxConcurrent').storeText).toBe('Saved only for you (queue.json)');
    expect(r('push.mode').storeText).toBe('Saved for the project (queue.config.json, remember to commit)');
  });

  it('the saved line says "remember to commit" only when git tracks or would track the file (finding #20)', () => {
    expect(SV.configSavedText(true)).toBe('Saved for the project (queue.config.json, remember to commit)');
    expect(SV.configSavedText(false)).toBe('Saved for the project (queue.config.json; git ignores it here, so there is nothing to commit)');
  });

  it('maxDb is left out without a migrations folder', () => {
    expect(keysOf(view({ migrations: false }), 'limits')).not.toContain('limits.maxDb');
    expect(keysOf(view({ migrations: true }), 'limits')).toContain('limits.maxDb');
  });
});

describe('the lite filter', () => {
  it('lite marks maxDPlus and maxPerDomain full only, with the reason; full mode does not', () => {
    const lite = rowsOf(view({ own: { mode: 'lite' } }), 'limits');
    const full = rowsOf(view({ own: { mode: 'full' } }), 'limits');
    const f = (rows: any[], k: string) => rows.find((x) => x.key === k);
    expect(f(lite, 'limits.maxDPlus')).toMatchObject({ hidden: true, fullOnly: true, fullWhy: 'lite has one task type (class K)' });
    expect(f(lite, 'limits.maxPerDomain').hidden).toBe(true);
    expect(f(lite, 'limits.maxConcurrent').hidden).toBe(false);
    expect(f(full, 'limits.maxDPlus').hidden).toBe(false);
  });

  it('the CLI in lite: no full-only row, one count line per category, advanced marked only with --advanced', () => {
    const v = view({ own: { mode: 'lite' } });
    const text = SV.cliLines(v, { cli: 'ravenseat' }).join('\n');
    expect(text).toContain('Mode: lite. Weakened guards: none.');
    expect(text).not.toMatch(/limits\.maxDPlus/);
    expect(text).toMatch(/limits\.maxConcurrent/);
    // Limits and cost: maxDb and the rest are advanced, maxDPlus and maxPerDomain full only.
    expect(text).toMatch(/\+ \d+ advanced \(--advanced\), 2 full mode only \(--all\)/);
    expect(text).not.toContain('[advanced]');
    const adv = SV.cliLines(v, { cli: 'ravenseat', advanced: true }).join('\n');
    expect(adv).toMatch(/limits\.maxDb .*\[advanced\]/);
    expect(adv).not.toMatch(/limits\.maxDPlus/);
    const all = SV.cliLines(v, { cli: 'ravenseat', all: true }).join('\n');
    expect(all).toMatch(/limits\.maxDPlus .*\[full mode only: lite has one task type \(class K\)\]/);
  });

  it('full mode shows the same rows without a full-only line', () => {
    const text = SV.cliLines(view({ own: { mode: 'full' } }), { cli: 'ravenseat', advanced: true }).join('\n');
    expect(text).toMatch(/limits\.maxDPlus/);
    expect(text).not.toContain('full mode only');
  });

  it('a category with nothing for lite is one closed line', () => {
    const rows = [
      R.rowFor('limits.maxConcurrent'),
      ...R.SETTINGS.filter((r: any) => r.category === 'plans' && r.modes.length === 1),
    ];
    const v = view({ own: { mode: 'lite' }, rows });
    const plans = v.categories.find((c: any) => c.id === 'plans');
    expect(plans.fullOnlyCategory).toBe(true);
    const lines = SV.cliLines(v, { cli: 'ravenseat' });
    expect(lines).toContain('Plans and focus: full mode only (ravenseat mode full).');
    expect(lines.join('\n')).not.toContain('plans.checkpoint');
  });

  it('--changed shows only what differs from the default, from every level', () => {
    const v = view({ own: { maxFixRounds: 5 }, queue: { tasks: [], limits: { maxConcurrent: 3 } } });
    const text = SV.cliLines(v, { cli: 'ravenseat', changed: true }).join('\n');
    expect(text).toMatch(/limits\.maxConcurrent +3/);
    expect(text).toMatch(/maxFixRounds +5/);
    expect(text).not.toMatch(/limits\.nightRun/);
  });

  it('a category filter keeps one category', () => {
    const text = SV.cliLines(view(), { cli: 'ravenseat', category: 'gates' }).join('\n');
    expect(text.split('\n')).toContain('Gates');
    expect(text).not.toContain('Limits and cost');
    expect(text).not.toContain('Tests and evidence');
    // A new group is found by its id or the start of its title.
    expect(SV.cliLines(view(), { cli: 'ravenseat', category: 'scope' }).join('\n')).toContain('Scope and catalog');
    expect(SV.cliLines(view(), { cli: 'ravenseat', category: 'checks' }).join('\n')).toContain('Checks tab and learning');
  });

  it("a group's note is passed on and printed once under its title", () => {
    const v = view();
    const learning = v.categories.find((c: any) => c.id === 'learning');
    expect(learning.note).toBe(R.CATEGORIES.find((c: any) => c.id === 'learning').note);
    const lines = SV.cliLines(v, { cli: 'ravenseat', category: 'learning' });
    const at = lines.indexOf('Checks tab and learning');
    expect(lines[at + 1]).toBe(`  ${learning.note}`);
    // A group without a note gets no extra line.
    const limits = SV.cliLines(v, { cli: 'ravenseat', category: 'limits' });
    expect(limits[limits.indexOf('Limits and cost') + 1]).toMatch(/^ {2}limits\./);
  });
});

describe('values, defaults and weakened guards', () => {
  it('reads the value from its store: limits, guidance and queue.config.json', () => {
    const v = view({
      own: { push: { mode: 'threshold' } },
      queue: { tasks: [], limits: { maxConcurrent: 2, nightRun: false }, guidance: 'quiet' },
    });
    const r = (k: string) => v.categories.flatMap((c: any) => c.rows).find((x: any) => x.key === k);
    expect(r('limits.maxConcurrent')).toMatchObject({ value: 2, valueText: '2', standardText: '5', changed: true });
    expect(r('limits.nightRun')).toMatchObject({ value: false, valueText: 'off' });
    expect(r('guidance').value).toBe('quiet');
    expect(r('board.blockedColumn')).toBeUndefined();
    expect(r('push.mode')).toMatchObject({ value: 'threshold', weakened: true });
  });

  it('lite softens gitSurface by default, which is not a weakened guard; off in the file is', () => {
    expect(view({ own: { mode: 'lite' } }).weakened).toEqual([]);
    const off = view({ own: { gitSurface: 'off', secretScan: { enabled: false } } });
    expect(off.weakened.map((w: any) => w.key)).toEqual(['gitSurface', 'secretScan.enabled']);
    expect(off.weakened[1]).toMatchObject({ title: 'Secret scan before push', valueText: 'off' });
    expect(SV.cliLines(off, { cli: 'ravenseat' })[0]).toBe(
      'Mode: full. Weakened guards: 2 (gitSurface off, secretScan.enabled off).',
    );
  });

  it('confirmFor names the options that would weaken from the value now', () => {
    const r = (v: any, k: string) => v.categories.flatMap((c: any) => c.rows).find((x: any) => x.key === k);
    expect(r(view(), 'gitSurface').confirmFor).toEqual(['off']);
    expect(r(view({ own: { gitSurface: 'off' } }), 'gitSurface').confirmFor).toEqual([]);
    expect(r(view(), 'secretScan.enabled').confirmFor).toEqual(['off']);
    expect(r(view(), 'maxFixRounds').confirmFor).toEqual([]);
  });

  // SU-1 item 1: the board's "Show only what I changed" and Reset read changed and resetText.
  it('nothing is changed in a default setup (helpers included), and resetText parses back to the default', () => {
    const all = (v: any) => v.categories.flatMap((c: any) => c.rows);
    expect(all(view()).filter((x: any) => x.changed).map((x: any) => x.key)).toEqual([]);
    const v = view({ own: { push: { mode: 'threshold' }, maxFixRounds: 7 }, queue: { tasks: [], limits: { maxConcurrent: 2 } } });
    for (const x of all(v)) {
      if (x.resetText == null) continue;
      const p = SV.parseValue(R.rowFor(x.key), x.resetText, { limits: {} });
      expect(JSON.stringify(p.value), x.key).toBe(JSON.stringify(x.standard));
    }
    const r = (k: string) => all(v).find((x: any) => x.key === k);
    expect(r('push.mode')).toMatchObject({ changed: true, resetText: 'owner' });
    expect(r('maxFixRounds').resetText).toBe(String(r('maxFixRounds').standard));
    expect(r('limits.maxConcurrent').resetText).toBe('5');
    // A row the board cannot set has no Reset (a list is edited in the file).
    expect(r('gates.quick').resetText).toBeNull();
  });

  // SU-1 item 8: words on the choices; the value sent and stored stays the registry's own.
  it('optionLabels give words for a choice, in the order of options; the values stay as they are', () => {
    const all = view().categories.flatMap((c: any) => c.rows);
    const r = (k: string) => all.find((x: any) => x.key === k);
    expect(r('push.mode').options).toEqual(['owner', 'threshold', 'per-merge']);
    expect(r('push.mode').optionLabels).toEqual(['Only when I say push', 'Automatically when a batch is ready', 'Automatically after each merge']);
    expect(r('limits.nightRun').options).toEqual(['on', 'off']);
    expect(r('limits.nightRun').optionLabels).toEqual(['On: new tasks also start at night', 'Off: pause new tasks in the night window']);
    // Every label row names each of its choices, and a row without labels has none.
    for (const x of all) if (x.optionLabels) expect(x.optionLabels.length, x.key).toBe(x.options.length);
    expect(r('ownerQuestions.reminder').optionLabels).toBeNull();
    // SU-2: the guard choices say what each one does (the stored values stay stop, warn and off).
    expect(r('gitSurface').options).toEqual(['stop', 'warn', 'off']);
    expect(r('gitSurface').optionLabels).toEqual(['Stop until you decide', 'Warn only', 'Off: no check']);
    // The parser still takes the stored values, not the labels.
    expect(SV.parseValue(R.rowFor('push.mode'), 'threshold')).toEqual({ value: 'threshold' });
  });

  // SEC-EASE-2B fix round 1: wiring.stop is a three-value choice (on, warn, off); its edit path end to end in the view.
  it('wiring.stop: set on|warn|off gives true, "warn", false; labels follow choiceLabels; the mode default is unchanged', () => {
    const row = R.rowFor('wiring.stop');
    expect(SV.parseValue(row, 'on')).toEqual({ value: true });
    expect(SV.parseValue(row, 'warn')).toEqual({ value: 'warn' });
    expect(SV.parseValue(row, 'off')).toEqual({ value: false });
    expect(SV.parseValue(row, 'maybe')).toEqual({ error: 'wiring.stop takes on, warn or off.' });
    const all = (v: any) => v.categories.flatMap((c: any) => c.rows);
    const at = (own: object) => {
      const config = KK.resolveOwn(KK.merge(KK.STANDARD, own), own);
      return all(SV.settingsView({ config, queue: { tasks: [] }, migrations: true })).find((x: any) => x.key === 'wiring.stop');
    };
    const full = at({});
    expect(full).toMatchObject({ value: 'warn', standard: 'warn', changed: false, resetText: 'warn' });
    expect(full.options).toEqual(['on', 'warn', 'off']);
    expect(full.optionLabels).toEqual(['Done waits (stop)', 'Warn only', 'Off']);
    expect(at({ mode: 'lite' })).toMatchObject({ value: false, standard: false, changed: false });
    expect(at({ mode: 'lite', wiring: { stop: false } })).toMatchObject({ value: false, changed: false });
    expect(at({ wiring: { stop: true } })).toMatchObject({ value: true, changed: true });
    // off from the warn default weakens the guard and asks; on is stronger and does not.
    expect(SV.needsConfirm(row, false, { now: 'warn', standard: 'warn' })).toBe(true);
    expect(SV.needsConfirm(row, true, { now: 'warn', standard: 'warn' })).toBe(false);
  });

  // SU-1 fix round 1: the danger dialog's from -> to in words, and an undo command that parses back to the value now.
  it('weakenTexts: from and to in the row words, and an undo command only when it sets the value back exactly', () => {
    expect(SV.weakenTexts(R.rowFor('push.mode'), 'threshold', 'owner')).toEqual({
      fromText: 'Only when I say push',
      toText: 'Automatically when a batch is ready',
      undoCommand: 'ravenseat settings set push.mode owner',
    });
    expect(SV.weakenTexts(R.rowFor('secretScan.enabled'), false, true)).toEqual({
      fromText: 'on',
      toText: 'off',
      undoCommand: 'ravenseat settings set secretScan.enabled on',
    });
    // A text with a space is quoted for the shell; a list ("2 entries", "a, b") cannot be set back by the command.
    expect(SV.weakenTexts(R.rowFor('board.title'), 'x', 'My board').undoCommand).toBe(
      "ravenseat settings set board.title 'My board'",
    );
    expect(SV.weakenTexts(R.rowFor('board.title'), 'x', "Ann's board").undoCommand).toBe(
      "ravenseat settings set board.title 'Ann'\\''s board'",
    );
    expect(SV.weakenTexts(R.rowFor('gates.quick'), ['a'], ['a', 'b']).undoCommand).toBeNull();
  });
});

describe('parseValue and needsConfirm', () => {
  const row = (k: string) => R.rowFor(k);
  it('parses on/off, choices (also true/false choices), integers and none', () => {
    expect(SV.parseValue(row('secretScan.enabled'), 'off')).toEqual({ value: false });
    expect(SV.parseValue(row('secretScan.enabled'), 'on')).toEqual({ value: true });
    expect(SV.parseValue(row('gitSurface'), 'warn')).toEqual({ value: 'warn' });
    expect(SV.parseValue(row('baseGate.enabled'), 'off')).toEqual({ value: false });
    expect(SV.parseValue(row('baseGate.enabled'), 'auto')).toEqual({ value: 'auto' });
    expect(SV.parseValue(row('maxFixRounds'), '4')).toEqual({ value: 4 });
    expect(SV.parseValue(row('gates.timeoutSec'), 'none')).toEqual({ value: null });
    expect(SV.parseValue(row('gitSurface'), 'sometimes').error).toMatch(/stop, warn or off/);
    expect(SV.parseValue(row('maxFixRounds'), 'x').error).toMatch(/whole number/);
    expect(SV.parseValue(row('protectedPaths'), '[]').error).toMatch(/queue\.config\.json/);
    expect(SV.parseValue(row('baseBranch'), 'dev').error).toMatch(/read only/);
  });

  it('push.allowBranches takes the batch branch pattern alone and adds it to the list now; all else is by hand', () => {
    const set = (v: string, now?: unknown) => SV.parseValue(row('push.allowBranches'), v, { now });
    expect(set('ravenseat/batch-*', ['feat/*', 'a,b'])).toEqual({ value: ['feat/*', 'a,b', 'ravenseat/batch-*'] });
    expect(set('ravenseat/batch-*', ['ravenseat/batch-*', 'x'])).toEqual({ value: ['ravenseat/batch-*', 'x'] });
    for (const none of [[], null]) expect(set('ravenseat/batch-*', none)).toEqual({ value: ['ravenseat/batch-*'] });
    const wider = ['*', '**', '*a*', '*/*', 'ravenseat/*', 'ravenseat/batch-**', 'ravenseat/batch-*,feat/*', '["ravenseat/batch-*"]', 'RAVENSEAT/batch-*', 'feat/*', 'main', 'none', ''];
    for (const bad of wider) expect(set(bad, ['feat/*']).error, bad).toMatch(/push\.allowBranches takes only ravenseat\/batch-\*.*by hand in queue\.config\.json/);
    // A list now that cannot be read, or that the caller did not give, is never written over.
    for (const now of [undefined, 'feat/*', ['feat/*', 7], [' '], { a: 1 }]) expect(set('ravenseat/batch-*', now).error, JSON.stringify(now)).toMatch(/correct it by hand in queue\.config\.json/);
    expect(SV.detailLines('push.allowBranches', { config: configFor({}) }).join('\n')).toContain('Change it: ravenseat settings set push.allowBranches <value>');
  });

  it('a weaker value needs the confirmation; a stronger or the same value never does', () => {
    const r = row('gitSurface');
    expect(SV.needsConfirm(r, 'warn', { now: 'stop', standard: 'stop' })).toBe(true);
    expect(SV.needsConfirm(r, 'warn', { now: 'off', standard: 'stop' })).toBe(false);
    expect(SV.needsConfirm(r, 'stop', { now: 'off', standard: 'stop' })).toBe(false);
    expect(SV.needsConfirm(r, 'off', { now: 'off', standard: 'stop' })).toBe(false);
    expect(SV.needsConfirm(row('maxFixRounds'), 9, { now: 3, standard: 3 })).toBe(false);
    expect(SV.needsConfirm(row('proposals.autoAccept.enabled'), true, { now: false, standard: false })).toBe(true);
  });
});

describe('setJsonText: the shared writer keeps the form of the file', () => {
  const FILE = [
    '{',
    '    "_comment": "our setup, see the wiki",',
    '    "mode": "full",',
    '    "push": { "mode": "owner", "minTasks": 10 },',
    '    "gates": {',
    '        "quick": ["npm test"]',
    '    }',
    '}',
    '',
  ].join('\n');

  it('replaces a nested scalar in place (not the top-level mode with the same name)', () => {
    const out = SV.setJsonText(FILE, ['push', 'mode'], 'threshold');
    expect(out).toBe(FILE.replace('"mode": "owner"', '"mode": "threshold"'));
  });

  it('adds a missing key at the end of its object with the file\'s own indentation, keeping _comment', () => {
    const out = SV.setJsonText(FILE, ['maxFixRounds'], 5);
    expect(out).toContain('    "_comment": "our setup, see the wiki",');
    expect(out).toContain('    "gates": {\n        "quick": ["npm test"]\n    },\n    "maxFixRounds": 5\n}');
    expect(JSON.parse(out).maxFixRounds).toBe(5);
  });

  it('adds into an existing object, and builds a missing parent object', () => {
    const inGates = SV.setJsonText(FILE, ['gates', 'flakyRerun'], false);
    expect(inGates).toContain('"quick": ["npm test"],\n        "flakyRerun": false\n    }');
    const parent = SV.setJsonText(FILE, ['secretScan', 'enabled'], false);
    expect(JSON.parse(parent).secretScan).toEqual({ enabled: false });
    expect(parent).toContain('"_comment": "our setup, see the wiki"');
    expect(parent.startsWith('{\n    "_comment"')).toBe(true);
  });

  it('a key under features keeps its dot', () => {
    const out = SV.setJsonText('{\n  "features": {}\n}\n', ['features', 'plans.legal'], true);
    expect(JSON.parse(out)).toEqual({ features: { 'plans.legal': true } });
  });

  it('an empty or missing file gives a small object; the same value gives the same text', () => {
    expect(JSON.parse(SV.setJsonText(null, ['maxFixRounds'], 2))).toEqual({ maxFixRounds: 2 });
    expect(SV.setJsonText(FILE, ['push', 'minTasks'], 10)).toBe(FILE);
  });

  it('pathOf finds the segments from STANDARD (a dotted key under features is one key)', () => {
    expect(SV.pathOf('push.mode')).toEqual(['push', 'mode']);
    expect(SV.pathOf('features.a.b', { features: { 'a.b': false } })).toEqual(['features', 'a.b']);
    expect(SV.pathOf('guidance')).toEqual(['guidance']);
  });
});

// ---- Step 7: the doctor row `settings` (doctorRows), and step 8: protectedPaths { add, remove } ----

describe('doctorRows: the doctor row settings', () => {
  const rows = (own: object = {}, queue: object = { tasks: [] }) =>
    SV.doctorRows({ config: KK.resolveOwn(configFor(own), own), queue, own, cli: 'ravenseat' });

  it('no weakened guard gives one OK line', () => {
    expect(rows()).toEqual([expect.objectContaining({ status: 'OK', message: 'no guard is weaker than its default' })]);
  });

  it('guards.agentPackages: a list is a weakened guard, and a bad name gets its own WARN (tc1)', () => {
    const good = rows({ guards: { agentPackages: ['cowsay'] } });
    expect(good.find((x: any) => x.status === 'WARN')?.message).toContain('guards.agentPackages');
    const bad = rows({ guards: { agentPackages: ['cowsay', 'Bad Name'] } });
    const line = bad.find((x: any) => /not npm package names/.test(x.message));
    expect(line?.status).toBe('WARN');
    expect(line?.message).toContain('"Bad Name"');
  });

  it('one WARN line names every guard weaker than its default: protectedPaths [], secretScan off, auto-accept on', () => {
    const r = rows({ protectedPaths: [], secretScan: { enabled: false } }, { tasks: [], proposals: { autoAccept: { enabled: true } } });
    const warn = r.filter((x: any) => x.status === 'WARN');
    expect(warn).toHaveLength(1);
    expect(warn[0].message).toMatch(/^3 guard\(s\) weaker than the default: /);
    expect(warn[0].message).toContain('protectedPaths leaves out every default path');
    expect(warn[0].message).toContain('secretScan.enabled off');
    expect(warn[0].message).toContain('proposals.autoAccept.enabled on');
    expect(warn[0].fix).toContain('ravenseat settings --changed');
    expect(r.some((x: any) => x.status === 'OK')).toBe(false);
  });

  it('a list that leaves out some default paths names how many and which', () => {
    const list = KK.STANDARD.protectedPaths.filter((p: string) => !['.github/', 'Makefile'].includes(p));
    const warn = rows({ protectedPaths: list }).find((x: any) => x.status === 'WARN');
    expect(warn.message).toContain('protectedPaths leaves out 2 default path(s): .github/, Makefile');
  });

  it('lite: the softened defaults are one INFO line, not a weakened guard', () => {
    const r = rows({ mode: 'lite' });
    expect(r.filter((x: any) => x.status === 'WARN')).toEqual([]);
    expect(r).toContainEqual(
      expect.objectContaining({
        status: 'INFO',
        message:
          'lite: dependencyFiles, wiring.stop and reviewItems.stop are softer than in full (set them in queue.config.json for full strength)',
      }),
    );
    // Set in the file, the lite line names only what is still softened.
    const one = rows({ mode: 'lite', gitSurface: 'stop', wiring: { stop: true }, reviewItems: { stop: true } }).find((x: any) => x.status === 'INFO');
    expect(one.message).toBe('lite: dependencyFiles warns instead of stopping (set it in queue.config.json for full strength)');
    expect(rows({ mode: 'lite', gitSurface: 'stop', dependencyFiles: 'stop', wiring: { stop: true }, reviewItems: { stop: true } })).toEqual([
      expect.objectContaining({ status: 'OK' }),
    ]);
  });

  it('protectedPaths remove: one INFO line per removed path; the floor and an unknown path are named as such', () => {
    const r = rows({ protectedPaths: { add: ['secrets/'], remove: ['.github/', 'queue.config.json', 'nope.txt'] } });
    const info = r.filter((x: any) => x.status === 'INFO').map((x: any) => x.message);
    expect(info).toEqual([
      'protectedPaths.remove: .github/ is no longer protected',
      'protectedPaths.remove: queue.config.json stays protected (it is in the floor, which is never removed)',
      'protectedPaths.remove: nope.txt is not a default path, so nothing was removed',
    ]);
    // Removing a default path is a weakened guard too.
    expect(r.find((x: any) => x.status === 'WARN').message).toContain('protectedPaths leaves out 1 default path(s): .github/');
  });

  it('add alone weakens nothing', () => {
    expect(rows({ protectedPaths: { add: ['secrets/'] } })).toEqual([expect.objectContaining({ status: 'OK' })]);
  });

  it('B4: ownership.sharedPatchCollides off is a weakened guard in the WARN line', () => {
    const warn = rows({ ownership: { sharedPatchCollides: false } }).find((x: any) => x.status === 'WARN');
    expect(warn.message).toBe('1 guard(s) weaker than the default: ownership.sharedPatchCollides off');
  });

  it('cloud.collect auto is a weakened guard; mode lite asks when switched but is reported by the lite line only', () => {
    expect(rows({ cloud: { collect: 'auto' } }).find((x: any) => x.status === 'WARN').message).toContain('cloud.collect auto');
    // A lite project (every new one is) is not told it has a weakened guard: the lite INFO line names what lite softens.
    const lite = view({ own: { mode: 'lite' } });
    expect(lite.weakened).toEqual([]);
    const modeRow = rowsOf(lite, 'project').find((r: any) => r.key === 'mode');
    expect(modeRow).toMatchObject({ weakened: false, canWeaken: true, confirmFor: [] });
    // From full, the lite option opens the warning dialog.
    expect(rowsOf(view({ own: { mode: 'full' } }), 'project').find((r: any) => r.key === 'mode').confirmFor).toEqual(['lite']);
  });
});

describe('history (owner decision B5): where the history lives', () => {
  const row = (k: string) => R.rowFor(k);
  it('rotateTimeLog takes monthly or off; archiveDoneAfterDays a whole number or none', () => {
    expect(SV.parseValue(row('history.rotateTimeLog'), 'off')).toEqual({ value: 'off' });
    expect(SV.parseValue(row('history.rotateTimeLog'), 'monthly')).toEqual({ value: 'monthly' });
    expect(SV.parseValue(row('history.rotateTimeLog'), 'weekly').error).toMatch(/monthly or off/);
    expect(SV.parseValue(row('history.archiveDoneAfterDays'), '60')).toEqual({ value: 60 });
    expect(SV.parseValue(row('history.archiveDoneAfterDays'), 'none')).toEqual({ value: null });
    expect(SV.parseValue(row('history.archiveDoneAfterDays'), 'x').error).toMatch(/whole number.*\(or none\)/);
  });

  it('turning either off is not a weakening: no confirmation, no WARN', () => {
    expect(SV.needsConfirm(row('history.rotateTimeLog'), 'off', { now: 'monthly', standard: 'monthly' })).toBe(false);
    expect(SV.needsConfirm(row('history.archiveDoneAfterDays'), null, { now: 30, standard: 30 })).toBe(false);
    const r = SV.doctorRows({ config: configFor({ history: { rotateTimeLog: 'off', archiveDoneAfterDays: null } }), queue: { tasks: [] }, cli: 'ravenseat' });
    expect(r.filter((x: any) => x.status === 'WARN')).toEqual([]);
  });

  it('doctor: an INFO line for each one that is off, with the size when it is large; nothing when both are on', () => {
    const lines = (own: object, facts: object = {}) =>
      SV.historyLines(configFor(own), { cli: 'ravenseat', ...facts }).map((x: any) => `${x.status} ${x.message}`);
    expect(lines({})).toEqual([]);
    const off = lines({ history: { rotateTimeLog: 'off', archiveDoneAfterDays: null } });
    expect(off).toHaveLength(2);
    expect(off[0]).toMatch(/^INFO TIME LOG ROTATION OFF \(history\.rotateTimeLog: off\)/);
    expect(off[1]).toMatch(/^INFO DONE TASKS STAY IN queue\.json \(history\.archiveDoneAfterDays: none\)/);
    expect(off.join(' ')).not.toMatch(/MB/);
    const big = lines(
      { history: { rotateTimeLog: 'off', archiveDoneAfterDays: null } },
      { timeLog: { bytes: 60 * 1024 * 1024, rows: 200000 }, queue: { bytes: 4 * 1024 * 1024, finished: 3000 } },
    );
    expect(big[0]).toContain('60 MB, 200000 rows');
    expect(big[1]).toContain('3000 done or cancelled tasks, 4 MB');
    // Small sizes are not worth a word.
    const small = lines({ history: { rotateTimeLog: 'off' } }, { timeLog: { bytes: 1024, rows: 3 } });
    expect(small[0]).not.toMatch(/MB/);
  });

  it('doctor: a broken archive file is a WARN (nothing moves until it is fixed)', () => {
    const r = SV.historyLines(configFor({}), { cli: 'ravenseat', archive: { state: 'broken', error: 'x does not parse' } });
    expect(r).toEqual([expect.objectContaining({ status: 'WARN', message: expect.stringMatching(/x does not parse/) })]);
  });

  it('doctorRows passes the facts on: the history lines come after the guard line', () => {
    const r = SV.doctorRows({ config: configFor({ history: { rotateTimeLog: 'off' } }), queue: { tasks: [] }, cli: 'ravenseat', history: {} });
    expect(r.map((x: any) => x.status)).toEqual(['OK', 'INFO']);
  });
});

describe('protectedPaths: the object form { add, remove } (step 8)', () => {
  const resolved = (own: object) => KK.resolveOwn(configFor(own), own).protectedPaths;

  it('the list form works as before: it replaces the defaults; [] leaves only the floor to mergeGuard', () => {
    expect(resolved({ protectedPaths: ['a/'] })).toEqual(['a/']);
    expect(resolved({ protectedPaths: [] })).toEqual([]);
    expect(resolved({})).toEqual(KK.STANDARD.protectedPaths);
  });

  it('add extends the defaults; remove takes paths out of them, never out of the floor', () => {
    const list = resolved({ protectedPaths: { add: ['secrets/', '.github/'], remove: ['.github/', 'Makefile', 'QUEUE.CONFIG.JSON', '.claude/'] } });
    expect(list).toContain('secrets/');
    expect(list).not.toContain('Makefile');
    // add and remove of the same path: remove wins (the owner asked for it out), and the floor stays whatever remove says.
    expect(list).not.toContain('.github/');
    expect(list).toContain('queue.config.json');
    expect(list).toContain('.claude/');
    expect(list.length).toBe(KK.STANDARD.protectedPaths.length - 2 + 1);
  });

  it('a malformed object keeps the defaults (the stronger reading); doctor names it', () => {
    expect(resolved({ protectedPaths: { remove: '.github/' } })).toEqual(KK.STANDARD.protectedPaths);
    expect(resolved({ protectedPaths: { drop: ['.github/'] } })).toEqual(KK.STANDARD.protectedPaths);
  });

  it('removing a default path weakens the guard (settings, the banner, needsConfirm); add and a floor path do not', () => {
    const r = R.rowFor('protectedPaths');
    const std = KK.STANDARD.protectedPaths;
    expect(r.weakens({ remove: ['.github/'] }, std)).toBe(true);
    expect(r.weakens({ add: ['x/'] }, std)).toBe(false);
    expect(r.weakens({ remove: ['queue.config.json'] }, std)).toBe(false);
    expect(SV.needsConfirm(r, { remove: ['.github/'] }, { now: std, standard: std })).toBe(true);
    // The view reads the object form as well as the resolved list config() makes of it.
    expect(view({ own: { protectedPaths: { remove: ['.github/'] } } }).weakened.map((w: any) => w.key)).toEqual(['protectedPaths']);
    expect(view({ own: { protectedPaths: { remove: ['queue.config.json'] } } }).weakened).toEqual([]);
    // A list that leaves out only floor paths changes nothing, so it weakens nothing.
    expect(r.weakens(std.filter((p: string) => p !== 'queue.config.json'), std)).toBe(false);
  });
});

// M3 (plans/gjennomgang-friksjon-innstillinger-2026-11-17.md): a row with `requires` in the registry says which row it
// needs, and the view marks it as having no effect now while that row is off. Shown, never hidden; nothing else changes.
describe('requires: the row that has no effect now (M3)', () => {
  const rowOf = (v: any, key: string) => v.categories.flatMap((c: any) => c.rows).find((x: any) => x.key === key);

  it('the default setup: the CI proof workflows count only with the CI proof, which is off, so the row has no effect', () => {
    const r = rowOf(view(), 'push.ciProofWorkflows');
    expect(r.requires).toEqual([
      { key: 'push.ciProof', title: R.rowFor('push.ciProof').title, category: 'push', want: 'on', met: false },
    ]);
    expect(r.inactive).toBe(true);
    expect(r.inactiveBecause).toEqual(['push.ciProof']);
    expect(r.value).toEqual(r.standard);
    expect(r.hidden).toBe(false);
  });

  it('a parent that is on makes the row active; a row without requires has an empty list', () => {
    const r = rowOf(view({ own: { push: { ciProof: true } } }), 'push.ciProofWorkflows');
    expect(r.requires[0].met).toBe(true);
    expect(r.inactive).toBe(false);
    expect(r.inactiveBecause).toEqual([]);
    const plain = rowOf(view(), 'push.mode');
    expect(plain.requires).toEqual([]);
    expect(plain.inactive).toBe(false);
  });

  it('a value: the CI watch numbers only with ciWatch github', () => {
    const off = rowOf(view(), 'push.ciWatchIntervalSec');
    expect(off.requires[0]).toMatchObject({ key: 'push.ciWatch', want: 'github', met: false });
    expect(off.inactive).toBe(true);
    const on = rowOf(view({ own: { push: { ciWatch: 'github' } } }), 'push.ciWatchIntervalSec');
    expect(on.requires[0].met).toBe(true);
    expect(on.inactive).toBe(false);
  });

  it('through a chain: the inspection queue off leaves the recipe numbers without effect, and names the row that is off', () => {
    expect(rowOf(view(), 'learning.recipeMinProposals').inactive).toBe(false);
    const r = rowOf(view({ own: { inspection: { mode: 'off' } } }), 'learning.recipeMinProposals');
    expect(r.requires[0]).toMatchObject({ key: 'learning.recipeDamping', met: true });
    expect(r.inactive).toBe(true);
    expect(r.inactiveBecause).toEqual(['inspection.mode']);
  });

  it('the CLI marks [needs ...], and [no effect now: ... is off] while the parent is off', () => {
    const text = SV.cliLines(view(), { cli: 'ravenseat', all: true }).join('\n');
    expect(text).toMatch(/push\.ciProofWorkflows .*\[needs push\.ciProof\] \[no effect now: push\.ciProof is off\]/);
    expect(text).toMatch(/push\.ciWatchTimeoutMin .*\[needs push\.ciWatch=github\] \[no effect now: push\.ciWatch is off\]/);
    const on = SV.cliLines(view({ own: { push: { ciProof: true, ciWatch: 'github' } } }), { cli: 'ravenseat', all: true }).join('\n');
    expect(on).toMatch(/push\.ciProofWorkflows .*\[needs push\.ciProof\]$/m);
    expect(on).toMatch(/push\.ciWatchTimeoutMin .*\[needs push\.ciWatch=github\](?! \[no effect)/);
  });
});

// M1 (plans/gjennomgang-friksjon-innstillinger-2026-11-17.md, bolk 5b): `ravenseat settings <key>` shows one row in full,
// with the explanation the list leaves out. Read only: nothing here changes a value or a default.
describe('detailLines: one setting in full (M1)', () => {
  const detail = (key: string, o: { own?: object; queue?: object } = {}) =>
    SV.detailLines(key, { config: KK.resolveOwn(configFor(o.own ?? {}), o.own ?? {}), queue: o.queue ?? { tasks: [] }, own: o.own ?? {}, cli: 'ravenseat' });

  // SEC-EASE-3: dependencyFiles is the example row, since gitSurface loses its default per mode with the SEC-EASE-3 WIRE lines.
  it('a choice row with a default per mode: title, group, level, value and source, both defaults, values, texts, command', () => {
    const r = R.rowFor('dependencyFiles');
    const text = detail('dependencyFiles', { own: { mode: 'lite' } }).join('\n');
    expect(text.split('\n')[0]).toBe(`${r.title} (dependencyFiles)`);
    expect(text).toContain('Group: File and read guards. Level: Advanced.');
    expect(text).toContain('Now: warn (the lite default).');
    expect(text).toContain('Default: warn in lite, stop in full.');
    expect(text).toContain('Values: stop or warn.');
    expect(text).toContain(r.explanation);
    expect(text).toContain(`Protects against: ${r.protects}`);
    // In lite, warn is the default already: no value is weaker, so the row gives the general line.
    expect(text).toContain('Weakens a guard: a value that gives less than the default');
    expect(text).toContain(`Why not: ${r.whyNot}`);
    expect(text).toContain(`What changes: ${r.changes}`);
    expect(text).toContain('Saved for the project (queue.config.json, remember to commit).');
    expect(text).toContain('Change it: ravenseat settings set dependencyFiles <stop|warn>');
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it('the source: the file, queue.json or the default; a weakened value is named', () => {
    const file = detail('gitSurface', { own: { mode: 'full', gitSurface: 'off' } }).join('\n');
    expect(file).toContain('Now: off (set in queue.config.json). Weaker than the default.');
    expect(detail('push.mode').join('\n')).toMatch(/Now: \S+ \(the default\)\./);
    const mine = detail('limits.maxConcurrent', { queue: { tasks: [], limits: { maxConcurrent: 3 } } }).join('\n');
    expect(mine).toContain('Now: 3 (set in queue.json).');
  });

  it('requires: the parent is named, and "no effect now" while it is off', () => {
    const off = detail('push.ciProofWorkflows').join('\n');
    expect(off).toMatch(/Needs: .*\(push\.ciProof\) on\./);
    expect(off).toMatch(/No effect now: push\.ciProof is off now/);
    const on = detail('push.ciProofWorkflows', { own: { push: { ciProof: true } } }).join('\n');
    expect(on).toMatch(/Needs: /);
    expect(on).not.toContain('No effect now');
  });

  it('a list is edited in the file, a read-only row says so, a row with no guard says it weakens nothing', () => {
    expect(detail('protectedPaths').join('\n')).toContain('Change it: edit queue.config.json.');
    expect(detail('baseBranch').join('\n')).toContain('Change it: read only here');
    const plain = detail('projectName').join('\n');
    expect(plain).toContain('Weakens a guard: no.');
    expect(plain).not.toContain('Protects against');
  });

  it('an unknown key gives null, and the nearest keys are suggested', () => {
    expect(detail('gitSurfac')).toBe(null);
    expect(SV.suggestKeys('gitSurfac')[0]).toBe('gitSurface');
    expect(SV.suggestKeys('maxconcurrent')).toContain('limits.maxConcurrent');
    expect(SV.suggestKeys('learning.repeat')).toContain('learning.repeats');
  });

  it('a key prefix lists the matching rows (learning. gives the learning keys, nothing else)', () => {
    const keys = SV.matchKeys('learning.');
    expect(keys.length).toBeGreaterThan(3);
    for (const k of keys) expect(k.startsWith('learning.'), k).toBe(true);
    const text = SV.matchLines(view(), 'learning.', { cli: 'ravenseat' }).join('\n');
    expect(text).toMatch(/learning\.repeats +on/);
    expect(text).not.toMatch(/^ +inspection\.mode /m);
    expect(text).toContain('One in full: ravenseat settings <key>.');
  });
});

// ---- SETTINGS-HIDE-1: only the public rows are listed; internal ones still work and can be pruned ----

describe('public only (SETTINGS-HIDE-1)', () => {
  const pub = (own: object = {}) =>
    SV.settingsView({ config: configFor(own), queue: { tasks: [] }, publicOnly: true });

  it('publicOnly lists exactly the public rows, in their categories; a category with none is left out', () => {
    const v = pub();
    const keys = v.categories.flatMap((c: any) => c.rows.map((r: any) => r.key));
    expect(keys.sort()).toEqual(R.PUBLIC_SETTINGS.map((r: any) => r.key).sort());
    expect(v.categories.some((c: any) => c.id === 'learning')).toBe(false);
    // Without the flag, every row is still there (doctor and the other readers see them all).
    expect(view().categories.flatMap((c: any) => c.rows).length).toBe(R.SETTINGS.length);
  });

  it('a weakened internal guard is still named, marked internal; a public one is not marked', () => {
    const v = pub({ agentPushBlock: { enabled: false }, secretScan: { enabled: false } });
    expect(v.weakened).toContainEqual(expect.objectContaining({ key: 'agentPushBlock.enabled', internal: true }));
    const scan = v.weakened.find((w: any) => w.key === 'secretScan.enabled');
    expect(scan).toBeTruthy();
    expect(scan.internal).toBeUndefined();
    const text = SV.cliLines(v, { cli: 'ravenseat', all: true }).join('\n');
    expect(text.split('\n')[0]).toContain('agentPushBlock.enabled off');
    expect(text).not.toMatch(/^ +agentPushBlock\.enabled /m);
    expect(text).toMatch(/^ +push\.mode /m);
  });

  it('detailLines still shows an internal row in full, and says it is not listed; a public row does not', () => {
    const lines = SV.detailLines('agentPushBlock.enabled', { config: configFor({}), queue: {}, own: {}, cli: 'ravenseat' });
    expect(lines.join('\n')).toContain('Internal: not listed by ravenseat settings, the board or settings advise');
    const pubLines = SV.detailLines('push.mode', { config: configFor({}), queue: {}, own: {}, cli: 'ravenseat' });
    expect(pubLines.join('\n')).not.toContain('Internal:');
  });

  it('matchKeys and suggestKeys take the public rows when given them', () => {
    expect(SV.matchKeys('learning.', R.PUBLIC_SETTINGS)).toEqual([]);
    expect(SV.matchKeys('push.', R.PUBLIC_SETTINGS)).toContain('push.mode');
    expect(SV.suggestKeys('maxconcurrent', { rows: R.PUBLIC_SETTINGS })).toContain('limits.maxConcurrent');
    expect(SV.suggestKeys('learning.repeat', { rows: R.PUBLIC_SETTINGS })).not.toContain('learning.repeats');
  });
});

describe('internal keys in the file: doctor INFO line and prune (SETTINGS-HIDE-1)', () => {
  const own = { gates: { quarantine: 'report', timeoutSec: 600 }, baseGate: { timeoutSec: 900 }, largeFileMb: 5, push: { mode: 'owner' } };
  const config = () => KK.resolveOwn(configFor(own), own);

  it('internalSet names each internal key the file sets, with its value and default; public keys are left out', () => {
    const set = SV.internalSet({ config: config(), own });
    expect(set.map((s: any) => s.key)).toEqual(['largeFileMb', 'gates.quarantine', 'baseGate.timeoutSec']);
    // An active value (report, not the default off) is kept; keys at their default go.
    expect(set[1]).toMatchObject({ segs: ['gates', 'quarantine'], valueText: 'report', standardText: 'off', keep: true, why: 'active' });
    expect(set[2]).toMatchObject({ valueText: '900', standardText: '900', keep: false });
    expect(set[0]).toMatchObject({ valueText: '5', standardText: '5', keep: false });
    expect(SV.internalSet({ config: configFor({}), own: {} })).toEqual([]);
  });

  // B7-SETTINGS-PRUNE-PERMS (audit 1.5): prune removed every internal key, also active ones (baseGate.timeoutSec 3600
  // fell back to 900; dataFolder and privatePaths went). Now only a key equal to its default goes.
  it('prune --yes keeps baseGate.timeoutSec 3600, dataFolder and privatePaths, and drops a key equal to its standard', () => {
    const mine = {
      baseGate: { timeoutSec: 3600 },
      dataFolder: '.my-queue',
      privatePaths: ['notes/'],
      largeFileMb: 5,
    };
    const c = KK.resolveOwn(configFor(mine), mine);
    const set = SV.internalSet({ config: c, own: mine });
    const byKey = Object.fromEntries(set.map((s: any) => [s.key, s]));
    expect(byKey['baseGate.timeoutSec']).toMatchObject({ keep: true, why: 'active' });
    expect(byKey['largeFileMb']).toMatchObject({ keep: false });
    let text = `${JSON.stringify(mine, null, 2)}\n`;
    for (const s of set.filter((x: any) => !x.keep)) text = SV.removeJsonText(text, s.segs);
    const after = JSON.parse(text);
    expect(after.baseGate).toEqual({ timeoutSec: 3600 });
    expect(after.dataFolder).toBe('.my-queue');
    expect(after.privatePaths).toEqual(['notes/']);
    expect(after.largeFileMb).toBeUndefined();
    const lines = SV.pruneLines(set);
    expect(lines[0]).toMatch(/^Would remove 1 internal setting/);
    expect(lines.join('\n')).toMatch(/Kept \d+ internal setting\(s\) that still apply/);
    expect(lines.join('\n')).toContain('baseGate.timeoutSec 3600');
  });

  it('never prunes an identity, file-only or guard row even at its default', () => {
    const atDefault = { dataFolder: KK.STANDARD.dataFolder, privatePaths: KK.STANDARD.privatePaths ?? [] };
    const c = KK.resolveOwn(configFor(atDefault), atDefault);
    const set = SV.internalSet({ config: c, own: atDefault });
    for (const s of set) expect(s, s.key).toMatchObject({ keep: true });
  });

  // KS-S42 (review B7-SETTINGS-PRUNE-PERMS tests#1 L1): the test above fed only two identity keys, and privatePaths [] read
  // as active anyway. Here every internal row prune must never remove (identity, edit: 'file', a guard) is set to the
  // very default internalSet compares with, so only the never rule can keep it.
  it('every identity, file-only and guard row at its exact default is kept with why "never"', () => {
    const get = (o: any, key: string) => key.split('.').reduce((a: any, k) => (a && typeof a === 'object' ? a[k] : undefined), o);
    const put = (o: any, key: string, v: unknown) => {
      const segs = key.split('.');
      let at = o;
      for (const s of segs.slice(0, -1)) at = at[s] ??= {};
      at[segs[segs.length - 1]] = v;
    };
    const identity = ['projectName', 'dataFolder', 'timeLog', 'privatePaths'];
    const never = R.SETTINGS.filter(
      (r: any) =>
        !R.isPublic(r.key) && !R.isTunable(r.key) && r.store === 'config' && (identity.includes(r.key) || r.edit === 'file' || r.weakens || r.protects),
    );
    // Pass 1: learn the default internalSet compares with (its standardText) from a probe value per row.
    const probe: any = {};
    for (const r of never) put(probe, r.key, get(KK.STANDARD, r.key) ?? 'probe-value');
    const std = new Map<string, unknown>();
    for (const s of SV.internalSet({ config: KK.resolveOwn(configFor(probe), probe), own: probe })) {
      const row = never.find((r: any) => r.key === s.key);
      if (row && s.why !== 'active' && s.why !== 'stronger') std.set(s.key, get(probe, s.key));
    }
    const kinds = never.filter((r: any) => std.has(r.key));
    expect(kinds.some((r: any) => identity.includes(r.key)), 'an identity row at its default').toBe(true);
    expect(kinds.some((r: any) => r.edit === 'file' && !identity.includes(r.key)), 'a file-only row at its default').toBe(true);
    expect(kinds.some((r: any) => (r.weakens || r.protects) && !identity.includes(r.key)), 'a guard row at its default').toBe(true);
    // Pass 2: each of them alone, at its default, is kept as "never" (not "active").
    for (const r of kinds) {
      const own: any = {};
      put(own, r.key, std.get(r.key));
      const set = SV.internalSet({ config: KK.resolveOwn(configFor(own), own), own });
      expect(set.find((s: any) => s.key === r.key), r.key).toMatchObject({ keep: true, why: 'never' });
    }
  });

  it('doctor: one INFO line naming the keys that repeat their default, and the prune command as the fix', () => {
    const rows = SV.doctorRows({ config: config(), queue: { tasks: [] }, own, cli: 'ravenseat' });
    const info = rows.filter((r: any) => r.status === 'INFO' && /internal setting/.test(r.message));
    expect(info).toHaveLength(1);
    expect(info[0].message).toBe(
      '2 internal setting(s) in queue.config.json only repeat their default: largeFileMb 5, baseGate.timeoutSec 900',
    );
    expect(info[0].fix).toContain('ravenseat settings prune --yes');
    expect(info[0].name).toBe('settings');
  });

  it('a guard set stronger than its default is kept: not named by doctor, not pruned (removing would weaken it)', () => {
    const strict = { mode: 'lite', gitSurface: 'stop' };
    const set = SV.internalSet({ config: KK.resolveOwn(configFor(strict), strict), own: strict });
    expect(set).toEqual([expect.objectContaining({ key: 'gitSurface', keep: true })]);
    expect(SV.internalLine({ config: KK.resolveOwn(configFor(strict), strict), own: strict })).toBe(null);
    const lines = SV.pruneLines(set);
    expect(lines[0]).toBe('queue.config.json sets no internal setting to prune. Nothing to do.');
    expect(lines[1]).toContain('Kept 1 internal guard(s) set stronger than the default');
  });

  it('pruneLines: the diff first, then the next step; after --yes the done line', () => {
    const set = SV.internalSet({ config: config(), own });
    expect(SV.pruneLines(set, { cli: 'ravenseat' })).toEqual([
      'Would remove 2 internal setting(s) from queue.config.json (set to the default or no longer a setting, so nothing changes):',
      '  - largeFileMb: 5 -> default 5',
      '  - baseGate.timeoutSec: 900 -> default 900',
      'Kept 1 internal setting(s) that still apply (removing would change what the queue does): gates.quarantine report.',
      'Nothing was changed. Remove them with: ravenseat settings prune --yes',
    ]);
    expect(SV.pruneLines(set, { applied: true })[0]).toMatch(/^Removed 2 /);
    expect(SV.pruneLines([])).toEqual(['queue.config.json sets no internal setting to prune. Nothing to do.']);
  });
});

// SETTINGS-TUNE-1 (owner 14.12): a TUNABLE key (lib/settingsRegistry.js TUNABLE) is real project or machine tuning, so
// prune and doctor keep it, `settings --changed` lists it when it differs from its default, and plain `settings` and the
// board still list only CORE.
describe('tunable keys: kept by prune and doctor, listed by --changed (SETTINGS-TUNE-1)', () => {
  const own = { scopeNotes: { ignoreNames: ['generated'] }, largeFileMb: 5, testChanged: { workers: 3 } };
  const config = () => KK.resolveOwn(configFor(own), own);

  it('prune on a config that sets scopeNotes.ignoreNames keeps it; the plain internal key is still pruned', () => {
    const set = SV.internalSet({ config: config(), own });
    expect(set.map((s: any) => s.key)).toEqual(['largeFileMb']);
    expect(SV.pruneLines(set).join('\n')).not.toContain('scopeNotes.ignoreNames');
    const line = SV.internalLine({ config: config(), own });
    expect(line.message).toContain('largeFileMb');
    expect(line.message).not.toMatch(/scopeNotes|testChanged/);
  });

  it('a file that sets only tunable keys has nothing to prune and no doctor INFO line', () => {
    const only = { loadGuard: { minFreeMemoryPct: 20 }, hotspots: ['src/nav.ts'], capacity: { resetDay: 1 } };
    const c = KK.resolveOwn(configFor(only), only);
    expect(SV.internalSet({ config: c, own: only })).toEqual([]);
    expect(SV.internalLine({ config: c, own: only })).toBe(null);
  });

  it('--changed lists a tunable key that differs from its default, marked; plain settings and the board list only CORE', () => {
    const v = SV.settingsView({ config: config(), queue: { tasks: [] }, publicOnly: true });
    const listed = v.categories.flatMap((c: any) => c.rows.map((r: any) => r.key));
    expect(listed.every((k: string) => R.isPublic(k))).toBe(true);
    expect(v.tunableChanged.map((r: any) => r.key).sort()).toEqual(['scopeNotes.ignoreNames', 'testChanged.workers']);
    const changed = SV.cliLines(v, { cli: 'ravenseat', changed: true }).join('\n');
    expect(changed).toMatch(/^ +scopeNotes\.ignoreNames .*\[tunable\]/m);
    expect(changed).toMatch(/^ +testChanged\.workers .*\[tunable\]/m);
    expect(changed).toContain('Scope and catalog');
    expect(changed).not.toMatch(/^ +gates\.quarantine /m);
    const plain = SV.cliLines(v, { cli: 'ravenseat', all: true }).join('\n');
    expect(plain).not.toMatch(/scopeNotes\.ignoreNames|testChanged\.workers/);
  });

  it('a tunable key at its default is not listed by --changed', () => {
    const v = SV.settingsView({ config: configFor({}), queue: { tasks: [] }, publicOnly: true });
    expect(v.tunableChanged).toEqual([]);
    expect(SV.cliLines(v, { changed: true }).join('\n')).not.toContain('[tunable]');
  });

  it('detailLines says a tunable key is kept by prune and may be proposed by advise', () => {
    const text = SV.detailLines('scopeNotes.ignoreNames', { config: configFor({}), queue: {}, own: {}, cli: 'ravenseat' }).join('\n');
    expect(text).toContain('Tunable:');
    expect(text).not.toContain('settings prune removes it');
  });
});

// SETTINGS-CUT-A: a board.* toggle that is gone, still in someone's file, is never an error: doctor names it in one
// INFO line with the old value next to what now always applies, and `settings prune` removes it.
describe('retired settings in the file: doctor INFO line and prune (SETTINGS-CUT-A)', () => {
  const own = { board: { mascot: 'off', blockedColumn: true, panelMode: 'beside' } };
  const config = () => KK.resolveOwn(configFor(own), own);

  it('retiredSettings finds each retired key the file sets, in table order; a kept key is not one', () => {
    expect(KK.retiredSettings(own).map((s: any) => [s.key, s.value])).toEqual([
      ['board.mascot', 'off'],
      ['board.blockedColumn', true],
      ['board.panelMode', 'beside'],
    ]);
    expect(KK.retiredSettings({})).toEqual([]);
    expect(KK.retiredSettings(null)).toEqual([]);
  });

  it('doctor: one INFO line (never WARN or FAIL) with the old value and what now applies; the internal line leaves them out', () => {
    const rows = SV.doctorRows({ config: config(), queue: { tasks: [] }, own, cli: 'ravenseat' });
    const retired = rows.filter((r: any) => /no longer settings/.test(r.message));
    expect(retired).toHaveLength(1);
    expect(retired[0]).toMatchObject({ status: 'INFO', name: 'settings' });
    expect(retired[0].message).toBe(
      '3 setting(s) in queue.config.json are no longer settings and are ignored: board.mascot "off" (now always: chatty ' +
        '(each viewer picks in the gear; queue-board.mjs --mascot still overrides)), board.blockedColumn true (now always: ' +
        'no Blocked column), board.panelMode "beside" (now always: float)',
    );
    expect(retired[0].fix).toBe('ravenseat settings prune --yes removes them');
    expect(rows.filter((r: any) => r.status !== 'INFO' && /board\.(mascot|blockedColumn|panelMode)/.test(r.message))).toEqual([]);
    expect(SV.internalLine({ config: config(), own })).toBe(null);
    expect(SV.retiredLine({ own: {} })).toBe(null);
  });

  it('prune removes them like internal keys', () => {
    const set = SV.internalSet({ config: config(), own });
    expect(set.filter((s: any) => s.retired).map((s: any) => s.key)).toEqual(['board.mascot', 'board.blockedColumn', 'board.panelMode']);
    expect(SV.pruneLines(set)[0]).toBe('Would remove 3 internal setting(s) from queue.config.json (set to the default or no longer a setting, so nothing changes):');
  });
});

// SETTINGS-CUT-A2: the plans, focus, features and links toggles take the same road, also a part under features
// ("plans.inbox") and a whole object that only held retired keys (zones, add).
describe('retired settings of bundle A2 in the file (SETTINGS-CUT-A2)', () => {
  const own = {
    focus: { continueWhenEmpty: true },
    plans: { startView: 'overview', inboxTriage: 'idle' },
    features: { 'plans.inbox': false, cloud: true },
    links: { addWarn: false, doctor: true },
    zones: { detect: false },
    add: { largeBatchWarn: 0 },
    compact: { focus: false },
  };
  const config = () => KK.resolveOwn(configFor(own), own);

  it('retiredSettings finds them in table order; the kept keys (inboxTriage, features.cloud, links.doctor) are not ones', () => {
    expect(KK.retiredSettings(own).map((s: any) => [s.key, s.value])).toEqual([
      ['plans.startView', 'overview'],
      ['features.plans.inbox', false],
      ['focus.continueWhenEmpty', true],
      ['links.addWarn', false],
      ['add.largeBatchWarn', 0],
      ['zones.detect', false],
      ['compact.focus', false],
    ]);
  });

  it('doctor: one INFO line naming them, never WARN or FAIL; prune removes them', () => {
    const rows = SV.doctorRows({ config: config(), queue: { tasks: [] }, own, cli: 'ravenseat' });
    const retired = rows.filter((r: any) => /no longer settings/.test(r.message));
    expect(retired).toHaveLength(1);
    expect(retired[0]).toMatchObject({ status: 'INFO', name: 'settings' });
    expect(retired[0].message).toMatch(/^7 setting\(s\) in queue\.config\.json are no longer settings/);
    expect(retired[0].message).toContain('focus.continueWhenEmpty true (now always: off (a focus can still say --continue-when-empty on))');
    expect(rows.filter((r: any) => r.status !== 'INFO' && /startView|continueWhenEmpty|addWarn|largeBatchWarn|zones\.detect|compact\.focus/.test(r.message))).toEqual([]);
    const set = SV.internalSet({ config: config(), own });
    expect(set.filter((s: any) => s.retired).map((s: any) => s.key)).toContain('features.plans.inbox');
  });
});

describe('features.plans.documents, legal and launch in an old file (PLAN-ROOMS-OUT-1)', () => {
  const KEYS = ['features.plans.legal', 'features.plans.launch', 'features.plans.documents'];
  const own = { features: { 'plans.documents': true, 'plans.legal': true, 'plans.launch': true } };
  const config = () => KK.resolveOwn(configFor(own), own);

  it('the config loads without an error, the settings are not listed, and prune removes them', () => {
    const all = view({ own }).categories.flatMap((c: any) => c.rows.map((r: any) => r.key));
    expect(all).toContain('features.plans');
    for (const key of KEYS) expect(all).not.toContain(key);
    expect(R.SETTINGS.map((r: any) => r.key).filter((k: string) => KEYS.includes(k))).toEqual([]);
    const rows = SV.doctorRows({ config: config(), queue: { tasks: [] }, own, cli: 'ravenseat' });
    expect(rows.filter((r: any) => r.status !== 'INFO' && /plans\.(documents|legal|launch)/.test(r.message))).toEqual([]);
    const retired = SV.internalSet({ config: config(), own }).filter((s: any) => s.retired);
    expect(retired.map((s: any) => s.key)).toEqual(KEYS);
    const text = JSON.stringify(own, null, 2);
    expect(JSON.parse(retired.reduce((t: string, s: any) => SV.removeJsonText(t, s.segs), text))).toEqual({});
  });
});

// B7-SETTINGS-PRUNE-PERMS (audit 1.6): the permission switches live in queue.json (per person), but valueOf read only
// queue.config.json, so a checkpoints switch turned off there was never a weakened guard.
describe('permissions.* read from queue.json', () => {
  const row = (k: string) => R.rowFor(k);

  it('permissions.checkpoints off in queue.json reads as off in valueOf and counts as a weakened guard', () => {
    const queue = { tasks: [], permissions: { checkpoints: false } };
    expect(SV.valueOf(row('permissions.checkpoints'), { config: configFor({}), queue })).toBe(false);
    const v = view({ queue });
    expect(v.weakened.map((w: any) => w.key)).toContain('permissions.checkpoints');
    const all = v.categories.flatMap((c: any) => c.rows);
    expect(all.find((r: any) => r.key === 'permissions.checkpoints')).toMatchObject({ value: false, weakened: true });
    // Without the queue.json switch, the project's default applies and nothing is weakened.
    expect(view({ queue: { tasks: [] } }).weakened.map((w: any) => w.key)).not.toContain('permissions.checkpoints');
  });

  it('queue.json wins over queue.config.json field by field; the master off turns every sub-row off', () => {
    const cfg = configFor({ permissions: { tests: true } });
    expect(SV.valueOf(row('permissions.tests'), { config: cfg, queue: {} })).toBe(true);
    expect(SV.valueOf(row('permissions.tests'), { config: cfg, queue: { permissions: { tests: false } } })).toBe(false);
    const off = { permissions: { enabled: false } };
    expect(SV.valueOf(row('permissions.enabled'), { config: cfg, queue: off })).toBe(false);
    expect(SV.valueOf(row('permissions.queueRead'), { config: cfg, queue: off })).toBe(false);
    expect(SV.valueOf(row('permissions.checkpoints'), { config: cfg, queue: off })).toBe(false);
  });

  it('limits.reviewTakesSlot has a default (on), so Reset on the board has a value', () => {
    expect(SV.standardOf(row('limits.reviewTakesSlot'), { config: configFor({}) })).toBe(true);
  });
});

describe('removeJsonText: prune keeps the form of the file', () => {
  const file = [
    '{',
    '  "_comment": "kept",',
    '  "mode": "full",',
    '  "gates": {',
    '    "quick": ["npm test"],',
    '    "quarantine": "report",',
    '    "timeoutSec": 600',
    '  },',
    '  "baseGate": { "timeoutSec": 3600 },',
    '  "push": { "mode": "owner" }',
    '}',
    '',
  ].join('\n');

  it('removes a middle key with its comma, keeping the order, the indentation, one-line lists and _comment', () => {
    const out = SV.removeJsonText(file, ['gates', 'quarantine']);
    expect(out).toBe(file.replace('    "quarantine": "report",\n', ''));
  });

  it('removes a last key with the comma before it, and a first key with the comma after it', () => {
    expect(SV.removeJsonText(file, ['gates', 'timeoutSec'])).toBe(file.replace(',\n    "timeoutSec": 600', ''));
    expect(SV.removeJsonText(file, ['gates', 'quick'])).toBe(file.replace('    "quick": ["npm test"],\n', ''));
  });

  it('a parent object left empty goes with it; the root never does', () => {
    const out = SV.removeJsonText(file, ['baseGate', 'timeoutSec']);
    expect(out).toBe(file.replace('  "baseGate": { "timeoutSec": 3600 },\n', ''));
    expect(JSON.parse(SV.removeJsonText('{ "a": 1 }', ['a']))).toEqual({});
  });

  it('a key the file does not set gives the same text; a BOM is kept; a key under features keeps its dot', () => {
    expect(SV.removeJsonText(file, ['gates', 'nope'])).toBe(file);
    expect(SV.removeJsonText(`\uFEFF${file}`, ['gates', 'quarantine']).startsWith('\uFEFF{')).toBe(true);
    const f = '{ "features": { "plans.legal": true, "cloud": true } }';
    expect(JSON.parse(SV.removeJsonText(f, ['features', 'plans.legal']))).toEqual({ features: { cloud: true } });
  });

  it('every removal leaves the same object as deleting the key (several in a row, as prune does)', () => {
    let out = file;
    for (const segs of [['gates', 'quarantine'], ['baseGate', 'timeoutSec'], ['gates', 'timeoutSec']]) out = SV.removeJsonText(out, segs);
    expect(JSON.parse(out)).toEqual({ _comment: 'kept', mode: 'full', gates: { quick: ['npm test'] }, push: { mode: 'owner' } });
  });

  it('cicd-RV8: when no single cut verifies, the file is written again with its own indentation and line ends', () => {
    // A duplicate key: cutting either one leaves the other, so the text is written out again.
    const crlf = '{\r\n\t"a": 1,\r\n\t"a": 2,\r\n\t"b": 3\r\n}\r\n';
    expect(SV.removeJsonText(crlf, ['a'])).toBe('{\r\n\t"b": 3\r\n}\r\n');
    expect(SV.removeJsonText('{\n    "a": 1,\n    "a": 2,\n    "b": 3\n}\n', ['a'])).toBe('{\n    "b": 3\n}\n');
  });
});
