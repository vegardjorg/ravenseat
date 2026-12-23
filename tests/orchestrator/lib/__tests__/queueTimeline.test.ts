// =============================================================
// queueTimeline.test.ts: the server side of the board's Timeline tab (roadmap TIDSLINJE T-A;
// plans/gantt-utredning-2026-11-18.md, section 6).
//
// Locks: (1) the settings: board.timeline on in full and off in lite (unless the file sets it), the horizon 3 days
// (clamped 1 to 14), rows by focus step or project, each with a registry row in Board that weakens nothing; (2) the
// payload: the schedule from queueSchedule as it is, the tasks done in the last day with their track and review times,
// the project of every task and the register's titles; (3) read-only: the queue it is given is unchanged; (4) the
// cache key changes with the queue's bytes, the settings and the minute.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TL = require('../../../../plugin/scripts/orchestrator/lib/timelineLayout.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
const SC = require('../../../../plugin/scripts/orchestrator/lib/queueSchedule.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const resolved = (own: object) => KK.resolveOwn(KK.merge(KK.STANDARD, own), own);
const H = 3_600_000;
const NOW = Date.UTC(2026, 10, 22, 12, 0);
const iso = (ms: number) => new Date(ms).toISOString();

describe('the settings', () => {
  it('STANDARD: the tab on; the horizon, rows, drag and band are no settings (SETTINGS-CUT-A)', () => {
    expect(KK.STANDARD.board.timeline).toBe(true);
    expect(KK.STANDARD.board.timelineHorizonDays).toBeUndefined();
    expect(KK.boardTimeline(resolved({}))).toEqual({ on: true });
    expect(KK.boardTimeline(resolved({ board: { timelineHorizonDays: 9, timelineRows: 'project' } }))).toEqual({ on: true });
    expect(KK.boardTimeline(null)).toEqual({ on: true });
  });
  it('lite turns the tab off unless the file sets it', () => {
    expect(KK.boardTimeline(resolved({ mode: 'lite' })).on).toBe(false);
    expect(KK.boardTimeline(resolved({ mode: 'lite', board: { timeline: true } })).on).toBe(true);
  });
  it('the tab has a registry row in Board that weakens nothing; its old sub-settings have none', () => {
    const tab = R.rowFor('board.timeline');
    expect(tab.category).toBe('board');
    expect(tab.type).toBe('onoff');
    expect(tab.defaultByMode).toEqual({ lite: false, full: true });
    expect(tab.weakens).toBeNull();
    expect(R.rowFor('board.timelineHorizonDays')).toBeFalsy();
    expect(R.rowFor('board.timelineRows')).toBeFalsy();
  });
});

const task = (id: string, extra: object) => ({
  id,
  title: `Task ${id}`,
  domain: id,
  class: 'K',
  value: 5,
  content_min: 60,
  status: 'waiting',
  depends_on: [],
  waiting_on: [],
  owned_files: [`f/${id}.ts`],
  added_by: 'test',
  added_at: iso(NOW - 48 * H),
  ...extra,
});
const queue = () => ({
  created: iso(NOW - 72 * H),
  limits: { maxConcurrent: 2 },
  projects: { ex: { title: 'Example', prefixes: ['EX-'] }, ot: { title: 'Other', prefixes: ['OT-'] } },
  tasks: [
    task('EX-1', {}),
    task('OT-1', { status: 'running', started: iso(NOW - H) }),
    task('EX-2', { status: 'done', started: iso(NOW - 6 * H), delivered: iso(NOW - 4 * H), done: iso(NOW - 3 * H) }),
    task('EX-3', { status: 'done', started: iso(NOW - 60 * H), done: iso(NOW - 50 * H) }),
    task('EX-4', { status: 'cancelled', started: iso(NOW - 5 * H), done: iso(NOW - 2 * H) }),
    task('EX-5', { status: 'done', project: 'ot', started: iso(NOW - 2 * H), done: iso(NOW - H) }),
  ],
});

/** The Timeline tab itself (board/timeline.js): the functions cut out of the real file, with elements as plain objects. */
describe('the last 6 hours or the whole last day (TIMELINE-CALM-1)', () => {
  const src = readFileSync(join(CLIENT, 'board/timeline.js'), 'utf8');
  const el = (tag: string, attrs: any, ...children: any[]) => ({ tag, attrs: attrs ?? {}, children: children.flat(Infinity).filter(Boolean) });
  const all = (n: any): any[] => [n, ...(n.children ?? []).flatMap(all)];
  /** The tab on `payload` with `saved` in the browser's storage; draw() draws it and gives every element. */
  const tab = (saved: string | null, payload: any = null) => {
    const drawn: { chart: any; table: any; past: any } = { chart: null, table: null, past: null };
    const kept = { value: saved };
    const main = { children: [] as any[], append: (v: any) => main.children.push(v) };
    const view = (tag: string, attrs: any, ...children: any[]) => {
      const e = el(tag, attrs, ...children) as any;
      e.append = (...more: any[]) => e.children.push(...more.flat(Infinity).filter(Boolean));
      return e;
    };
    const globals: Record<string, unknown> = {
      TL_STORE: 'k',
      TL_RANGES: { days: { days: 3 } },
      store: { getItem: () => kept.value, setItem: (_: string, v: string) => { kept.value = v; } },
      window: { QueueTimelineLayout: TL },
      t: { timeline: { data: payload } },
      main,
      el: view,
      draw: () => undefined,
      timelineOn: () => true,
      timelineRows: () => 'step',
      timelineRange: () => ({ days: 3 }),
      timelineToday: () => undefined,
      toggletip: () => null,
      timelineSwitch: () => null,
      tlSetRows: () => undefined,
      tlDragOn: () => false,
      timelineChart: (_d: any, rows: any, _horizon: any, _range: any, past: any) => ((drawn.chart = rows), (drawn.past = past), null),
      timelineTable: (_d: any, rows: any) => ((drawn.table = rows), null),
      timelineLegend: () => null,
      longFold: () => null,
      timelineCannot: () => null,
      restoreTimelineFocus: () => undefined,
    };
    const names = ['timelinePrefs', 'saveTimelinePrefs', 'timelinePast', 'drawTimeline'];
    const code = names.map((n) => new RegExp(`^function ${n}\\([\\s\\S]*?^\\}`, 'm').exec(src)?.[0] ?? '').join('\n');
    // eslint-disable-next-line no-new-func
    const f = new Function(...Object.keys(globals), `let tlFocus, tlChart, tlDrawnLay = null; const tlPlace = new Map();\n${code}\nreturn { ${names.join(', ')} };`)(...Object.values(globals));
    const draw = () => {
      main.children = [];
      drawn.chart = drawn.table = null;
      f.drawTimeline();
      const nodes = main.children.flatMap(all);
      return { drawn, texts: nodes.map((n) => n.attrs?.text).filter(Boolean), button: nodes.find((n) => n.attrs?.['data-focus'] === 'tl:past') };
    };
    return { prefs: f.timelinePrefs, draw, kept };
  };
  const payload = () => {
    const q = queue();
    q.tasks.push(task('EX-9', { status: 'done', started: iso(NOW - 12 * H), done: iso(NOW - 10 * H) }));
    return QT.timelineData(q, { now: NOW });
  };
  const ids = (rows: any[]) => rows.flatMap((r) => r.items.map((x: any) => x.id));

  it('a saved choice that is missing, broken or unknown gives the last 6 hours; the whole day is remembered', () => {
    for (const saved of [null, '', '{', 'null', '7', '{"past":"week"}', '{"display":"table"}']) expect(tab(saved).prefs().past, String(saved)).toBe('recent');
    expect(tab('{"past":"day"}').prefs().past).toBe('day');
  });

  it('the chart and the table open on the last 6 hours and say how many are hidden; the button shows the day and goes back', () => {
    for (const display of ['chart', 'table'] as const) {
      const b = tab(JSON.stringify({ display }), payload());
      const first = b.draw();
      expect(ids(first.drawn[display]), display).toEqual(expect.arrayContaining(['EX-2', 'EX-5', 'OT-1', 'EX-1']));
      expect(ids(first.drawn[display]), display).not.toContain('EX-9');
      expect(first.texts).toContain('Finished work from the last 6 hours. 1 finished task from earlier in the last day is hidden.');
      expect(first.button.attrs.text).toBe('Show the whole last day');

      first.button.attrs.onclick();
      const day = b.draw();
      expect(ids(day.drawn[display]), display).toContain('EX-9');
      // The chart cuts its axis by the same choice; without it the day's bars would be cut at 6 hours.
      if (display === 'chart') expect(day.drawn.past).toBe('day');
      expect(day.texts).toContain('Finished work from the whole last day.');
      expect(JSON.parse(b.kept.value as string)).toMatchObject({ display, past: 'day' });

      day.button.attrs.onclick();
      expect(ids(b.draw().drawn[display]), display).not.toContain('EX-9');
    }
  });

  it('only older finished work: no empty day is claimed, and the button is there', () => {
    const q = { ...queue(), tasks: [task('EX-9', { status: 'done', started: iso(NOW - 12 * H), done: iso(NOW - 10 * H) })] };
    const { texts, button } = tab(null, QT.timelineData(q, { now: NOW })).draw();
    expect(texts).toContain('Nothing finished in the last 6 hours and nothing is planned.');
    expect(button).toBeTruthy();
  });
});

describe('the payload', () => {
  it('the schedule as queueSchedule gives it, unchanged', () => {
    const q = queue();
    const d = QT.timelineData(q, { now: NOW });
    expect(d.schedule).toEqual(SC.schedule(queue(), { now: NOW }));
  });
  it('ran: the tasks done in the last day, with start, delivered and end; not cancelled, not older', () => {
    const d = QT.timelineData(queue(), { now: NOW });
    expect(d.ran.map((r: any) => r.id)).toEqual(['EX-2', 'EX-5']);
    expect(d.ran[0]).toEqual({ id: 'EX-2', title: 'Task EX-2', class: 'K', start: iso(NOW - 6 * H), delivered: iso(NOW - 4 * H), end: iso(NOW - 3 * H) });
    expect(d.ran[1].delivered).toBe(null);
  });
  it('the project of every task, by the register, and the titles', () => {
    const d = QT.timelineData(queue(), { now: NOW });
    expect(d.projects['EX-1']).toBe('ex');
    expect(d.projects['OT-1']).toBe('ot');
    expect(d.projects['EX-5']).toBe('ot');
    expect(d.projectTitles).toEqual({ ex: 'Example', ot: 'Other' });
    expect(d.titles['EX-1']).toBe('Task EX-1');
  });
  it('read-only: the queue it is given is unchanged', () => {
    const q = queue();
    const before = JSON.stringify(q);
    QT.timelineData(q, { now: NOW });
    expect(JSON.stringify(q)).toBe(before);
  });
  it('the cache key follows the queue bytes, the settings and the minute', () => {
    const k = (over: any = {}) => QT.cacheKey({ queueStamp: 'a:1', settings: { on: true, horizonDays: 3, rows: 'step' }, now: NOW, ...over });
    expect(k()).toBe(k({ now: NOW + 20_000 }));
    expect(k()).not.toBe(k({ now: NOW + 61_000 }));
    expect(k()).not.toBe(k({ queueStamp: 'a:2' }));
    expect(k()).not.toBe(k({ settings: { on: true, horizonDays: 4, rows: 'step' } }));
  });
});
