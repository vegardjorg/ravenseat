// =============================================================
// queueBoardThinkingBox.test.ts: the Statistics "Thinking share of output" card (STATS-THINKING-BOX-1).
//   - board/statistics.js thinkingRows: per role the share, the suggested cap for its model, over or not, the lighter
//     model to try (none for the orchestrator or an unknown model),
//   - thinkingPlan: what Try it for all changes, which roles it leaves out (value already good) and why it is off,
//   - thinkingApply: the writes through the Settings route; a refusal takes back what was set (nothing half applied),
//   - thinkingCard: Not recorded yet without buttons, the bars with the cap line and "over cap" in text, Try it per role
//     over the cap, the all button disabled with its reason, the inline confirm, the refusal text in the card,
//   - classTip: the one map of track class meanings (helptexts.js), null for an unknown label.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(root, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => {
  const m = new RegExp(`\\r?\\n(?:async )?function ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
  if (!m) throw new Error(`no function ${name}`);
  return m;
};
const constNamed = (name: string) => {
  const m = new RegExp(`^const ${name} = [^\\n]*;\\r?$`, 'm').exec(source)?.[0];
  if (!m) throw new Error(`no const ${name}`);
  return m;
};
// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string; more?: { text?: string; settings?: string[] } }>;

type Node = { tag: string; attrs: Record<string, any>; kids: unknown[]; replaceWith?: (n: Node) => void };
const stubEl = (tag: string, attrs: Record<string, any> | null, ...kids: unknown[]): Node => ({
  tag,
  attrs: attrs ?? {},
  kids: kids.flat(2).filter((k) => k != null && k !== false),
});
const textOf = (n: unknown): string =>
  Array.isArray(n)
    ? n.map(textOf).join(' ')
    : n && typeof n === 'object' ? [String((n as Node).attrs?.text ?? ''), ...((n as Node).kids ?? []).map(textOf)].join(' ') : n == null ? '' : String(n);
const find = (n: unknown, pred: (x: Node) => boolean): Node[] => {
  if (!n || typeof n !== 'object') return [];
  if (Array.isArray(n)) return n.flatMap((k) => find(k, pred));
  const x = n as Node;
  return [...(pred(x) ? [x] : []), ...(x.kids ?? []).flatMap((k) => find(k, pred))];
};
const byClass = (n: unknown, cls: string) => find(n, (x) => String(x.attrs?.class ?? '').split(' ').includes(cls));

const NAMES = ['modelFamily', 'thinkingRows', 'thinkingPlan', 'thinkingApply', 'thinkingUndo', 'thinkingWhat', 'thinkingDone', 'thinkingRefused', 'thinkingWrite', 'thinkingCard', 'classTip'];
const CONSTS = ['THINKING_CAP', 'THINKING_CAP_DEFAULT', 'LIGHTER_MODEL'];

let B: Record<string, (...a: any[]) => any>;
const charts: Record<string, any>[] = [];

beforeAll(() => {
  const env: Record<string, unknown> = {
    el: stubEl,
    counts: (x: number, d = 0) => Number(x ?? 0).toFixed(d),
    plural: (n: number, one: string, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`,
    cardTitle: (id: string, text: string, help: string) => stubEl('h4', { id, help }, text),
    settingButton: (key: string) => stubEl('button', { class: 'graph-setting', 'data-key': key, text: 'Model per agent' }),
    horizontalGraph: (o: Record<string, any>) => {
      charts.push(o);
      return stubEl('svg', { class: 'graph-svg', 'aria-label': o.summary });
    },
    writeWithWeaken: () => {
      throw new Error('the test passes its own write');
    },
    HELP_TEXTS,
  };
  // eslint-disable-next-line no-new-func
  B = new Function('env', `with (env) { ${CONSTS.map(constNamed).join('\n')}\n${NAMES.map(fnNamed).join('\n')}; return { ${NAMES.join(', ')} }; }`)(env);
});

const roles = (rows: Record<string, unknown>[]) => ({ state: 'ok', rows });
const SAMPLE = roles([
  { name: 'orchestrator', thinking_pct: 70, model: 'claude-opus-4-1' },
  { name: 'track', thinking_pct: 62, model: 'claude-opus-4-1', effort: 'high' },
  { name: 'reviewer-docs', thinking_pct: 20, model: 'claude-sonnet-4-5' },
  { name: 'security', thinking_pct: null },
]);

describe('thinkingRows: share, cap per model, over, and what to try', () => {
  it('only the roles that record it; the label has model and effort; the cap follows the model; the orchestrator tries nothing', () => {
    const rows = B.thinkingRows(SAMPLE);
    expect(rows.map((r: any) => [r.label, r.pct, r.cap, r.over, r.next])).toEqual([
      ['Orchestrator (claude-opus-4-1)', 70, 50, true, null],
      ['track (claude-opus-4-1, high)', 62, 50, true, 'sonnet'],
      ['reviewer-docs (claude-sonnet-4-5)', 20, 40, false, 'haiku'],
    ]);
  });

  it('a share equal to the cap is not over it; one point more is', () => {
    const over = (model: string, thinking_pct: number) => B.thinkingRows(roles([{ name: 'track', thinking_pct, model }]))[0].over;
    for (const [model, cap] of [['opus', 50], ['sonnet', 40], ['haiku', 30]] as const) {
      expect(over(model, cap), model).toBe(false);
      expect(over(model, cap + 1), model).toBe(true);
    }
  });

  it('an unknown model gets the default cap and nothing to try; no recorded share gives null', () => {
    expect(B.thinkingRows(roles([{ name: 'track', thinking_pct: 55 }]))[0]).toMatchObject({ cap: 50, over: true, next: null, label: 'track' });
    expect(B.thinkingRows(roles([{ name: 'track', thinking_pct: null }]))).toBeNull();
    expect(B.thinkingRows({ state: 'error' })).toBeNull();
    expect(B.thinkingRows(undefined)).toBeNull();
  });
});

describe('thinkingPlan: Try it for all', () => {
  it('changes the roles over the cap with a model to try; roles under the cap are left out as already good', () => {
    const plan = B.thinkingPlan(B.thinkingRows(SAMPLE));
    expect(plan.change.map((r: any) => r.role)).toEqual(['track']);
    expect(plan.good.map((r: any) => r.role)).toEqual(['reviewer-docs']);
    expect(plan.reason).toBeNull();
  });

  it('all roles under the cap: off, with the reason', () => {
    const plan = B.thinkingPlan(B.thinkingRows(roles([{ name: 'track', thinking_pct: 10, model: 'opus' }])));
    expect(plan.change).toEqual([]);
    expect(plan.reason).toBe('Every role is under its cap: its value is already good.');
  });
});

describe('thinkingApply: the Settings write, nothing half applied', () => {
  it('writes models.<role> = the lighter model for each, and says what it changed', async () => {
    const calls: string[] = [];
    const write = async (k: string, v: string) => (calls.push(`${k}=${v}`), { ok: true });
    const change = B.thinkingPlan(B.thinkingRows(SAMPLE)).change;
    const r = await B.thinkingApply(change, write);
    expect(r).toMatchObject({ ok: true, error: null });
    expect(calls).toEqual(['models.track=sonnet']);
    expect(B.thinkingDone(r.applied)).toBe('Model per agent changed: track to sonnet. New agents use it; the bars follow as they run.');
  });

  it('a refusal puts a role back to the value it had, and names one that could not be put back', async () => {
    const calls: string[] = [];
    const change = [
      { role: 'a', name: 'a', next: 'sonnet', set: 'opus' },
      { role: 'b', name: 'b', next: 'haiku', set: null },
    ];
    const refuseB = async (k: string, v: string) => {
      calls.push(`${k}=${v}`);
      if (k === 'models.b') throw new Error('No.');
      return { ok: true };
    };
    expect(await B.thinkingApply(change, refuseB)).toMatchObject({ ok: false, applied: [] });
    expect(calls).toEqual(['models.a=sonnet', 'models.b=haiku', 'models.a=opus']);
    const stuck = async (_k: string, v: string) => {
      if (v !== 'sonnet') throw new Error('No.');
      return { ok: true };
    };
    const r = await B.thinkingApply(change, stuck);
    expect(B.thinkingRefused(r)).toBe('Stopped: No. Still changed, could not be put back: a to sonnet.');
  });

  it('a refusal stops the run and takes back what was already set', async () => {
    const calls: string[] = [];
    const write = async (k: string, v: string) => {
      calls.push(`${k}=${v}`);
      if (k === 'models.b' && v !== 'none') throw new Error('models is a object: edit it in queue.config.json.');
      return { ok: true };
    };
    const change = [
      { role: 'a', name: 'a', next: 'sonnet' },
      { role: 'b', name: 'b', next: 'haiku' },
    ];
    const r = await B.thinkingApply(change, write);
    expect(r).toEqual({ ok: false, applied: [], error: 'models is a object: edit it in queue.config.json.' });
    expect(calls).toEqual(['models.a=sonnet', 'models.b=haiku', 'models.a=none']);
  });

  it('a cancelled guard dialog (null) counts as a refusal', async () => {
    const r = await B.thinkingApply([{ role: 'a', name: 'a', next: 'sonnet' }], async () => null);
    expect(r).toMatchObject({ ok: false, error: 'Cancelled.' });
  });
});

describe('thinkingCard', () => {
  it('no role records thinking: "Not recorded yet" and no buttons', () => {
    const card = B.thinkingCard(roles([{ name: 'track', thinking_pct: null }]));
    expect(card.attrs['data-card']).toBe('thinking');
    expect(textOf(card)).toContain('Not recorded yet.');
    expect(find(card, (x) => x.tag === 'button')).toEqual([]);
  });

  it('the bars carry the cap as a dashed line and "over cap" in text; Try it per role over the cap that has a model to try', () => {
    charts.length = 0;
    const card = B.thinkingCard(SAMPLE);
    const o = charts[0];
    expect(o.axisEnd).toBe(100);
    expect(o.groups.map((g: any) => g.rows[0].text)).toEqual(['70 % over cap', '62 % over cap', '20 %']);
    expect(o.groups.map((g: any) => g.strokes[0])).toEqual([
      { val: 50, css: 'line-cap', tips: 'Suggested cap 50 %' },
      { val: 50, css: 'line-cap', tips: 'Suggested cap 50 %' },
      { val: 40, css: 'line-cap', tips: 'Suggested cap 40 %' },
    ]);
    const advice = byClass(card, 'thinking-advice');
    expect(advice).toHaveLength(2);
    expect(textOf(advice[1])).toContain('You can try a lower effort or another model for this role');
    // The orchestrator has no Try it (its model is the main session's): it links to Settings instead.
    expect(byClass(advice[0], 'graph-setting')[0].attrs['data-key']).toBe('models');
    const tries = byClass(card, 'thinking-try');
    expect(tries.map((b) => b.attrs['data-role'])).toEqual(['track']);
    expect(textOf(card)).toContain('Suggested cap (a starting point, not measured)');
  });

  it('all roles under the cap: Try it for all is disabled with the reason', () => {
    const card = B.thinkingCard(roles([{ name: 'track', thinking_pct: 10, model: 'opus' }]));
    const all = byClass(card, 'thinking-all')[0];
    expect(all.attrs.disabled).toBe(true);
    expect(all.attrs['aria-describedby']).toBe('thinking-all-why');
    expect(textOf(find(card, (x) => x.attrs?.id === 'thinking-all-why'))).toContain('Every role is under its cap: its value is already good.');
  });

  it('Try it for all confirms inline: what it sets, and the role under the cap left out as already good', () => {
    const card = B.thinkingCard(SAMPLE);
    const all = byClass(card, 'thinking-all')[0];
    expect(all.attrs.disabled).toBeNull();
    const box = byClass(card, 'thinking-confirm')[0];
    let shown: unknown[] = [];
    (box as any).replaceChildren = (...k: unknown[]) => (shown = k);
    const { go } = all.attrs.onclick();
    expect(textOf(shown)).toContain('This sets track to sonnet.');
    expect(textOf(shown)).toContain('Left out, the value is already good: reviewer-docs (20 %).');
    expect(go.attrs.text).toBe('Change 1 role');
  });

  it('the inline confirm gets no null child when no role is left out (the DOM would print the word null)', () => {
    const card = B.thinkingCard(roles([{ name: 'track', thinking_pct: 62, model: 'claude-opus-4-1' }]));
    let shown: unknown[] = [];
    (byClass(card, 'thinking-confirm')[0] as any).replaceChildren = (...k: unknown[]) => (shown = k);
    byClass(card, 'thinking-all')[0].attrs.onclick();
    expect(shown.map((x: any) => x?.tag)).toEqual(['p', 'div']);
  });

  it('a refused write: the card shows the refusal text and nothing is half applied', async () => {
    const calls: string[] = [];
    const write = async (k: string, v: string) => {
      calls.push(`${k}=${v}`);
      throw new Error('Only the owner can change this.');
    };
    const card = B.thinkingCard(SAMPLE, { write });
    let next: Node | null = null;
    card.replaceWith = (n: Node) => (next = n);
    const r = await byClass(card, 'thinking-try')[0].attrs.onclick();
    expect(r.ok).toBe(false);
    expect(calls).toEqual(['models.track=sonnet']);
    const status = find(next, (x) => x.attrs?.role === 'alert')[0];
    expect(status.attrs.text).toBe('Not changed: Only the owner can change this.');
    expect(status.attrs.class).toBe('setting-error');
  });

  it('after a write the card says what changed, offers nothing more for that role, and Undo puts the old value back', async () => {
    const calls: string[] = [];
    const write = async (k: string, v: string) => (calls.push(`${k}=${v}`), { ok: true });
    let shown: Node = B.thinkingCard(SAMPLE, { write });
    const follow = (n: Node) => ((shown = n), (n.replaceWith = follow), undefined);
    shown.replaceWith = follow;
    await byClass(shown, 'thinking-try')[0].attrs.onclick();
    expect(textOf(shown)).toContain('Model per agent changed: track to sonnet.');
    expect(textOf(shown)).toContain('Already set to sonnet; the bar follows as new agents run.');
    expect(byClass(shown, 'thinking-try')).toEqual([]);
    await byClass(shown, 'thinking-undo')[0].attrs.onclick();
    expect(calls).toEqual(['models.track=sonnet', 'models.track=none']);
    expect(textOf(shown)).toContain("Undone: track to the model in the agent's own file.");
    expect(byClass(shown, 'thinking-undo')).toEqual([]);
    expect(byClass(shown, 'thinking-try')).toHaveLength(1);
  });

  it('a data error says so, without buttons', () => {
    const card = B.thinkingCard({ state: 'error', error: 'x' });
    expect(textOf(card)).toContain('Could not build this view; reload the board.');
    expect(find(card, (x) => x.tag === 'button')).toEqual([]);
  });

  it('the card help names the caps and says they are a starting point, not measured', () => {
    const e = HELP_TEXTS['stat.thinking.card'];
    expect(e.tip).toContain('opus 50 %');
    expect(e.tip.length).toBeLessThanOrEqual(200);
    expect(e.more?.text).toContain('a starting point, not measured');
  });
});

describe('models.<agent>: the registry row behind Try it', () => {
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');

  it('an agent name gives a settable choice row in queue.config.json that weakens no guard, and is not listed', () => {
    const row = R.rowFor('models.reviewer-docs');
    expect(row).toMatchObject({ key: 'models.reviewer-docs', type: 'choice', edit: 'set', store: 'config', weakens: null });
    for (const v of ['fable', 'opus', 'sonnet', 'haiku', 'none']) expect(SV.parseValue(row, v), v).toEqual({ value: v });
    expect(SV.parseValue(row, 'gpt')).toHaveProperty('error');
    expect(SV.pathOf(row.key)).toEqual(['models', 'reviewer-docs']);
    expect(SV.valueOf(row, { config: { models: { 'reviewer-docs': 'opus' } } })).toBe('opus');
    expect(R.SETTINGS.some((r: any) => String(r.key).startsWith('models.'))).toBe(false);
    expect(SV.detailLines('models.track', { config: { models: { track: 'sonnet' } } }).join('\n')).toContain('Now: sonnet');
  });

  it('a name that is no agent gives no row; models itself is still edited in the file', () => {
    // A task class's keys (byClass.K) have their own row: modelClassSettings.test.ts.
    for (const k of ['byClass', 'effortByClass', 'orchestrator', 'unknown', '', '__proto__', 'constructor', 'a b', 'x'.repeat(61)])
      expect(R.rowFor(`models.${k}`), k).toBeNull();
    expect(R.rowFor(undefined)).toBeNull();
    expect(R.rowFor('models').edit).toBe('file');
  });

  it('a role without a recorded agent type offers no Try it', () => {
    expect(B.thinkingRows(roles([{ name: 'unknown', thinking_pct: 80, model: 'opus' }]))[0]).toMatchObject({ over: true, next: null });
  });
});

describe('classTip: the track class meanings, one map', () => {
  it('K, D, D+ and U have a one-line meaning; an unknown class gives null, no crash', () => {
    for (const c of ['K', 'D', 'D+', 'U']) expect(B.classTip(c), c).toMatch(new RegExp(`^${c.replace('+', '\\+')}: `));
    for (const c of ['X', '', null, undefined, 'constructor', '__proto__']) expect(B.classTip(c), String(c)).toBeNull();
  });
});
