// =============================================================
// modelClassSettings.test.ts: models.byClass.<class> and models.effortByClass.<class> as settings (MODEL-CLASS-SET-1).
//
// The path is the one `ravenseat settings set` and the board's POST /api/setting take: rowFor, parseValue, pathOf and
// setJsonText (lib/settingsRegistry.js, lib/settingsView.js), then the routing a start reads (lib/modelRouting.js) and
// the Claude start line. The same through the real CLI and board server: queueBoardServe.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js') as any;
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const CLASSES = ['U', 'K', 'D', 'D+'];

/** What `settings set <key> <raw>` does with the file's text. */
function set(text: string | null, key: string, raw: string): string | null {
  const p = SV.parseValue(R.rowFor(key), raw);
  if ('error' in p) throw new Error(p.error);
  return SV.setJsonText(text, SV.pathOf(key), p.value);
}
const errorOf = (key: string, raw: string): string => SV.parseValue(R.rowFor(key), raw).error ?? '';
const models = (text: string | null) => JSON.parse(text ?? '{}').models;
const route = (text: string | null, cls: string) => MR.resolveTaskRouting({ class: cls }, models(text));
/** The Claude agent call for the next track of the class, as cli/run.mjs builds it. */
function nextTrack(text: string | null, cls: string) {
  const r = route(text, cls);
  const task = { id: 'T1', title: 'T', domain: 'core', class: cls, mission: 'Work.' };
  const d = MD.missionDescriptor(task, { client: 'claude', promptFile: 'prompt-T1.md', model: r.model, effort: r.effort, explicitEffort: r.explicitEffort });
  return { line: CL.clientFor('claude').startLine(d) as string, model: CL.clientFor('claude').dispatch(d).model as string | null };
}
const valueNow = (text: string | null, key: string) => SV.valueOf(R.rowFor(key), { config: { models: models(text) } });

describe('settings set for a task class', () => {
  it.each(CLASSES)('models.byClass and models.effortByClass for class %s: the next track of the class starts with the value', (cls) => {
    let text = set('{\n  "mode": "full"\n}\n', `models.byClass.${cls}`, 'sonnet');
    text = set(text, `models.effortByClass.${cls}`, 'low');
    expect(models(text)).toEqual({ byClass: { [cls]: 'sonnet' }, effortByClass: { [cls]: 'low' } });
    expect(nextTrack(text, cls).line).toContain('model=sonnet · effort=low');
    expect(valueNow(text, `models.byClass.${cls}`)).toBe('sonnet');
    expect(valueNow(text, `models.effortByClass.${cls}`)).toBe('low');
    // The other classes keep the client's default.
    for (const other of CLASSES.filter((c) => c !== cls)) expect(route(text, other)).toMatchObject({ model: null, explicitEffort: null });
  });

  it('D and D+ are two keys: one is written without the other', () => {
    const text = set('{ "models": { "byClass": { "D": "opus" } } }', 'models.byClass.D+', 'fable');
    expect(models(text)).toEqual({ byClass: { D: 'opus', 'D+': 'fable' } });
    expect(models(set(text, 'models.byClass.D', 'none'))).toEqual({ byClass: { 'D+': 'fable' } });
  });

  it('is a public row that weakens no guard, saved in queue.config.json, and is not in the fixed list', () => {
    for (const key of ['models.byClass.D+', 'models.effortByClass.K']) {
      expect(R.rowFor(key)).toMatchObject({ key, category: 'limits', edit: 'set', store: 'config', weakens: null });
      expect(R.isPublic(key)).toBe(true);
      expect(R.SETTINGS.some((r: { key: string }) => r.key === key)).toBe(false);
    }
    const d = SV.detailLines('models.byClass.D+', { config: { models: { byClass: { 'D+': 'opus' } } } }).join('\n');
    expect(d).toContain('Now: opus');
    expect(d).toContain('Default: none.');
    expect(d).toContain('opus, sonnet, haiku, fable');
    expect(d).not.toContain('Internal:');
  });

  it('models missing in the file: it is made with only the new key, and a missing file is made the same way', () => {
    expect(JSON.parse(set('{ "mode": "full" }', 'models.byClass.K', 'haiku')!)).toEqual({ mode: 'full', models: { byClass: { K: 'haiku' } } });
    expect(JSON.parse(set(null, 'models.effortByClass.D+', 'max')!)).toEqual({ models: { effortByClass: { 'D+': 'max' } } });
  });

  it('a file that is not valid JSON is refused for a value and for none, so nothing is written', () => {
    for (const raw of ['sonnet', 'none']) expect(() => set('{ "models": ', 'models.byClass.K', raw), raw).toThrow(SyntaxError);
    for (const raw of ['low', 'none']) expect(() => set('[]', 'models.effortByClass.K', raw), raw).toThrow('must be a JSON object');
  });
});

describe('none', () => {
  it.each(CLASSES)('removes the value of class %s, and the client default applies again', (cls) => {
    const before = '{\n  "mode": "full",\n  "models": { "track": "opus" }\n}\n';
    let text = set(set(before, `models.byClass.${cls}`, 'sonnet'), `models.effortByClass.${cls}`, 'max');
    text = set(set(text, `models.byClass.${cls}`, 'none'), `models.effortByClass.${cls}`, 'none');
    expect(models(text)).toEqual({ track: 'opus' });
    expect(route(text, cls)).toEqual(MR.resolveTaskRouting({ class: cls }, {}));
    expect(valueNow(text, `models.byClass.${cls}`)).toBeNull();
  });

  it('with nothing set leaves the text as it is, also without a file', () => {
    const text = '{ "models": { "byClass": { "K": "opus" } } }';
    expect(set(text, 'models.byClass.D', 'none')).toBe(text);
    expect(set(text, 'models.effortByClass.K', 'none')).toBe(text);
    expect(set(null, 'models.byClass.K', 'none')).toBeNull();
  });

  it('written by hand as a value counts as not set, never as a model called none', () => {
    expect(MR.resolveClassModel('K', { byClass: { K: 'none' } })).toBeNull();
    expect(MR.resolveClassModel('K', { byClass: { K: { model: 'None', effort: 'low' } } })).toBeNull();
  });
});

describe('a class entry of the form { model, effort }', () => {
  const file = '{ "models": { "byClass": { "D": { "model": "opus", "effort": "high" } } } }';

  it('is read as before, by the routing and by the setting', () => {
    expect(route(file, 'D')).toEqual({ model: 'opus', effort: 'high', explicitEffort: 'high' });
    expect(valueNow(file, 'models.byClass.D')).toBe('opus');
    expect(valueNow(file, 'models.effortByClass.D')).toBe('high');
  });

  it('keeps its effort when only the model is set, and when the model is removed', () => {
    expect(models(set(file, 'models.byClass.D', 'sonnet'))).toEqual({ byClass: { D: { model: 'sonnet', effort: 'high' } } });
    const only = set(file, 'models.byClass.D', 'none');
    expect(models(only)).toEqual({ byClass: { D: { effort: 'high' } } });
    expect(models(set(only, 'models.byClass.D', 'opus'))).toEqual({ byClass: { D: { effort: 'high', model: 'opus' } } });
  });

  it('a byte order mark in the file is kept', () => {
    const bom = String.fromCharCode(0xfeff);
    const text = set(bom + file, 'models.byClass.D', 'sonnet')!;
    expect(text.startsWith(bom)).toBe(true);
    expect(models(text.slice(1))).toEqual({ byClass: { D: { model: 'sonnet', effort: 'high' } } });
    expect(set(text, 'models.effortByClass.D', 'none')!.startsWith(bom)).toBe(true);
  });

  it('effortByClass wins over its effort, and none removes both, so the class default applies', () => {
    const low = set(file, 'models.effortByClass.D', 'low');
    expect(route(low, 'D')).toMatchObject({ model: 'opus', effort: 'low' });
    const none = set(low, 'models.effortByClass.D', 'none');
    expect(models(none)).toEqual({ byClass: { D: { model: 'opus' } } });
    expect(route(none, 'D')).toMatchObject({ model: 'opus', explicitEffort: null });
  });
});

describe('what is refused, with the allowed values in the text', () => {
  it('an unknown class', () => {
    for (const cls of ['X', 'k', 'D++', 'D.effort', '__proto__', 'constructor'])
      for (const [field, value] of [['byClass', 'opus'], ['effortByClass', 'low'], ['byClass', 'none']]) {
        const e = errorOf(`models.${field}.${cls}`, value);
        expect(e, cls).toContain(`unknown class ${cls}`);
        for (const c of CLASSES) expect(e, cls).toContain(`models.${field}.${c}`);
        expect(R.isPublic(`models.${field}.${cls}`), cls).toBe(false);
      }
    expect(R.rowFor('models.byClass')).toBeNull();
    expect(R.rowFor('models.effortByClass')).toBeNull();
  });

  it('an unknown effort', () => {
    for (const v of ['ultra', 'opus', '3']) expect(errorOf('models.effortByClass.D+', v), v).toBe('models.effortByClass.D+ takes low, medium, high, max or none.');
    expect(SV.parseValue(R.rowFor('models.effortByClass.K'), ' HIGH ')).toEqual({ value: 'high' });
  });

  it('a malformed model name', () => {
    for (const v of ['has spaces', '-dash', 'a"b', 'x'.repeat(121)]) {
      const e = errorOf('models.byClass.K', v);
      expect(e, v).toContain('models.byClass.K takes opus, sonnet, haiku, fable');
      expect(e, v).toContain('1 to 120 characters');
      expect(e, v).toContain('or none');
    }
  });
});

describe('a model name Claude Code does not take', () => {
  it('is saved for the other clients, and the set line warns that Claude runs the class on its default model', () => {
    const text = set('{}', 'models.byClass.D+', 'gpt-5.2');
    expect(route(text, 'D+').model).toBe('gpt-5.2');
    expect(nextTrack(text, 'D+').model).toBe(nextTrack('{}', 'D+').model);
    // cli/settings.mjs prints `<key> = <valueText>`, and the board shows that line.
    const shown = SV.valueText(R.rowFor('models.byClass.D+'), 'gpt-5.2');
    expect(shown).toMatch(/^gpt-5\.2 \(WARNING: Claude Code does not take this model name, so class D\+ runs on the default model for Claude/);
    expect(shown).toContain('opus, sonnet, haiku, fable');
  });

  it('no warning for a name it takes, in any case, or for none', () => {
    const row = R.rowFor('models.byClass.K');
    expect(SV.parseValue(row, 'Opus')).toEqual({ value: 'opus' });
    for (const m of ['opus', 'sonnet', 'haiku', 'fable']) expect(SV.valueText(row, m)).toBe(m);
    expect(SV.valueText(row, null)).toBe('none');
  });

  it('an effort written beside the model is set in the file, not the default', () => {
    const now = (own: object) => (SV.detailLines('models.effortByClass.K', { config: KK.merge(KK.STANDARD, own), own }) as string[]).find((l) => l.startsWith('  Now:'));
    expect(now({ models: { byClass: { K: { model: 'opus', effort: 'high' } } } })).toContain('(set in queue.config.json)');
    expect(now({ models: { byClass: { K: 'opus' } } })).toContain('(the default)');
  });

  it('doctor names one written by hand, and a class, model or effort it ignores', () => {
    const doctor = (own: object) =>
      SV.doctorRows({ config: KK.merge(KK.STANDARD, own), own, queue: { tasks: [] } }).filter((r: { message: string }) => r.message.includes('models.'));
    const [row, ...rest] = doctor({
      models: { byClass: { _why: 'x', K: 'gpt-5', D: { model: 'bad name', effort: 'ultra' }, X: 'opus' }, effortByClass: { U: 'huge' } },
    });
    expect(rest).toEqual([]);
    expect(row.status).toBe('WARN');
    expect(row.message).toContain('models.byClass.K gpt-5 (WARNING: Claude Code does not take this model name');
    expect(row.message).toContain('models.byClass.D: model "bad name" is ignored');
    expect(row.message).toContain('models.byClass.D: effort "ultra" is ignored');
    expect(row.message).toContain('models.byClass.X is ignored: unknown class X');
    expect(row.message).toContain('models.effortByClass.U: effort "huge" is ignored');
    expect(row.message).not.toContain('_why');
    // `none` is refused for an unknown class, so the fix says how that one goes, and names the effort's own key.
    expect(row.fix).toContain('models.effortByClass.<class> <level>');
    expect(row.fix).toContain('an unknown class is deleted by hand in queue.config.json');
    // Only another client's name: nothing is wrong, so INFO.
    expect(doctor({ models: { byClass: { K: 'gpt-5' } } })).toEqual([expect.objectContaining({ status: 'INFO' })]);
    expect(doctor({ models: { track: 'opus', byClass: { K: 'sonnet', D: { model: 'opus', effort: 'high' }, U: 'none' }, effortByClass: { K: 'low' } } })).toEqual([]);
    expect(doctor({})).toEqual([]);
  });
});
