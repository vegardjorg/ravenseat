// =============================================================
// boardSafety.test.ts: the board's "Safety options" page (queue-board/board/safety.js, SEC-EASE-4), its pure part.
//
// Locks: (1) the page lists every guard setting of the registry (a row with `protects` or `weakens`, the public and
// the hidden ones) with its name, what it guards, the value now and the default, built from the same /api/settings
// answer Settings reads, and the category titles stay equal to the registry's; (2) Settings has one link to the page
// and the page holds no write call; the empty and error states. Unit level: no DOM, server or process. The page is
// drawn with plain objects: safety.js gets the board helpers it uses (el, api, panel ...) as parameters.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const BOARD = join(ORCH, 'queue-board', 'board');
const S = require(join(BOARD, 'safety.js'));
const R = require(join(ORCH, 'lib', 'settingsRegistry.js'));
const SV = require(join(ORCH, 'lib', 'settingsView.js'));

/** The registry part of GET /api/settings, built as queue-board/api/settings.mjs getSettings builds it. */
function answerFor(config: Record<string, unknown> = {}) {
  return {
    ok: true,
    registry: {
      ...SV.settingsView({ config, queue: {}, migrations: true, publicOnly: true }),
      internal: SV.settingsView({ config, queue: {}, migrations: true, rows: R.SETTINGS.filter((r: any) => !R.isPublic(r.key)) })
        .categories.flatMap((c: any) => c.rows),
    },
  };
}

const guardRows = () => R.SETTINGS.filter((r: any) => !!r.protects || !!r.weakens);

describe('safetyRows: every guard setting of the registry (acceptance 1)', () => {
  it('lists each row with protects or weakens once, public and hidden, with name, guard text, value and default', () => {
    const v = S.safetyRows(answerFor());
    expect(v.error).toBeUndefined();
    const rows = v.groups.flatMap((g: any) => g.rows);
    const want = guardRows().map((r: any) => r.key).sort();
    expect(rows.map((r: any) => r.key).sort()).toEqual(want);
    expect(v.total).toBe(want.length);
    expect(want.length).toBeGreaterThan(20);
    for (const r of rows) {
      const reg = R.rowFor(r.key);
      expect(r.title).toBe(reg.title);
      expect(r.protects).toBe(reg.protects ?? null);
      expect(typeof r.valueText).toBe('string');
      expect(typeof r.standardText).toBe('string');
    }
  });

  it('includes the hidden options the SEC-EASE tasks made, marked internal', () => {
    const rows = S.safetyRows(answerFor()).groups.flatMap((g: any) => g.rows);
    const byKey = new Map(rows.map((r: any) => [r.key, r]));
    for (const key of ['gitSurface', 'guards.onHookFailure', 'fixPlateau', 'merge.partialStop'].filter((k) => R.rowFor(k)?.protects || R.rowFor(k)?.weakens)) {
      expect(byKey.has(key), key).toBe(true);
      expect((byKey.get(key) as any).internal).toBe(!R.isPublic(key));
    }
  });

  it('shows a changed value against its default, and a weakened one', () => {
    const row = guardRows().find((r: any) => r.type === 'onoff' && r.weakens && r.edit === 'set' && r.store === 'config' && !r.defaultByMode && !R.isPublic(r.key));
    expect(row).toBeTruthy();
    const segs = row.key.split('.');
    const config: Record<string, any> = {};
    let at = config;
    segs.slice(0, -1).forEach((s: string) => (at = at[s] = {}));
    const standard = S.safetyRows(answerFor()).groups.flatMap((g: any) => g.rows).find((r: any) => r.key === row.key);
    at[segs.at(-1)!] = !SV.settingsView({ config: {}, queue: {}, rows: [row] }).categories[0].rows[0].standard;
    const now = S.safetyRows(answerFor(config)).groups.flatMap((g: any) => g.rows).find((r: any) => r.key === row.key);
    expect(now.changed).toBe(true);
    expect(now.valueText).not.toBe(standard.valueText);
    expect(now.standardText).toBe(standard.standardText);
    expect(S.safetyRows(answerFor(config)).changed).toBeGreaterThanOrEqual(1);
  });

  it('groups in the registry order, with the registry titles', () => {
    expect(S.SAFETY_CATEGORIES.map((c: any) => [c.id, c.title])).toEqual(R.CATEGORIES.map((c: any) => [c.id, c.title]));
    const ids = S.safetyRows(answerFor()).groups.map((g: any) => g.id);
    const order = R.CATEGORIES.map((c: any) => c.id);
    expect([...ids].sort((a: string, b: string) => order.indexOf(a) - order.indexOf(b))).toEqual(ids);
  });

  it('gives the set command for a settable row, the file for a list, and none for an always-on guard', () => {
    expect(S.safetyCommand({ key: 'gitSurface', edit: 'set', options: ['stop', 'warn', 'off'] })).toBe(
      'ravenseat settings set gitSurface <stop|warn|off>',
    );
    expect(S.safetyCommand({ key: 'limits.x', edit: 'set', options: null })).toBe('ravenseat settings set limits.x <value>');
    expect(S.safetyCommand({ key: 'protectedPaths', edit: 'file', store: 'config' })).toBe('Edit protectedPaths in queue.config.json');
    expect(S.safetyCommand({ key: 'controlFiles.guard', edit: 'read' })).toBeNull();
    const always = S.safetyRows(answerFor()).groups.flatMap((g: any) => g.rows).find((r: any) => r.key === 'controlFiles.guard');
    expect(always.alwaysOn).toBe(true);
    expect(always.command).toBeNull();
  });

  it('the error and empty states: no answer, an error, an older server, no guard rows', () => {
    expect(S.safetyRows(null).error).toBeTruthy();
    expect(S.safetyRows({ error: 'boom' }).error).toBe('boom');
    expect(S.safetyRows({ ok: true }).error).toMatch(/no settings registry/);
    const empty = S.safetyRows({ registry: { categories: [{ id: 'board', rows: [{ key: 'x', title: 'X' }] }], internal: [] } });
    expect(empty).toEqual({ groups: [], total: 0, changed: 0 });
  });
});

// ---- The page drawn with plain objects (no DOM): the board helpers it uses are handed in as parameters ----
type Node = { tag: string; attr: Record<string, any>; children: any[]; text: () => string };
function node(tag: string, attr: Record<string, any> | null, ...children: any[]): Node {
  const kids = children.flat(Infinity).filter((c) => c != null && c !== false);
  const n: Node = {
    tag,
    attr: attr ?? {},
    children: kids,
    text: () => [n.attr.text ?? '', ...kids.map((c) => (typeof c === 'string' ? c : c.text()))].join(''),
  };
  return n;
}
const walk = (list: any[]): Node[] => list.flatMap((c) => (typeof c === 'string' ? [] : [c, ...walk(c.children)]));

/** safety.js evaluated with fake helpers: the page's entry points, the panel it draws into and the api calls. */
function page(answer: unknown, withSettings = false) {
  const calls: { path: string; body: unknown }[] = [];
  const panel = {
    hidden: true,
    scrollTop: 0,
    shown: [] as any[],
    replaceChildren(...c: any[]) {
      this.shown = c;
    },
    contains: () => false,
    querySelector(sel: string) {
      return sel === '[data-safety]' && walk(this.shown).some((n) => 'data-safety' in n.attr) ? {} : null;
    },
  };
  const t = { selected: 'X-1', setting: {}, help: false };
  const api = async (path: string, body?: unknown) => {
    calls.push({ path, body });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const src = readFileSync(join(BOARD, 'safety.js'), 'utf8');
  const focused: string[] = [];
  const settingsOpened: number[] = [];
  const doc = { getElementById: (id: string) => ({ focus: () => focused.push(id) }), activeElement: null };
  const openSettings = withSettings ? async () => settingsOpened.push(1) : undefined;
  const names = ['el', 'icon', 'api', 'panel', 't', 'showPanel', 'closePanel', 'document', 'openSettings'];
  const make = new Function(...names, `${src}\nreturn { safetyLink, openSafety };`);
  const entry = make(node, () => node('span', null), api, panel, t, () => (panel.hidden = false), () => (panel.hidden = true), doc, openSettings);
  return { ...entry, calls, panel, t, focused, settingsOpened };
}

describe('the page changes nothing by itself (acceptance 2)', () => {
  it('opens from the Settings link, makes one GET and draws every guard row read only', async () => {
    const p = page(answerFor());
    const link = p.safetyLink();
    const a = walk([link]).find((n) => n.tag === 'a')!;
    let prevented = false;
    await a.attr.onclick({ preventDefault: () => (prevented = true) });
    await new Promise((r) => setTimeout(r, 0));
    expect(prevented).toBe(true);
    expect(p.calls).toEqual([{ path: '/api/settings', body: undefined }]);
    expect(p.panel.hidden).toBe(false);
    expect(p.t.selected).toBeNull();
    expect(p.t.setting).toBeNull();
    const nodes = walk(p.panel.shown);
    expect(nodes.find((n) => n.tag === 'h2')?.text()).toBe('Safety options');
    expect(nodes.filter((n) => /\bsafety-row\b/.test(n.attr.class ?? '')).length).toBe(guardRows().length);
    // Read only: no field or switch, and the only button closes the page.
    expect(nodes.filter((n) => ['input', 'select', 'textarea'].includes(n.tag) || n.attr.role === 'switch')).toEqual([]);
    expect(nodes.filter((n) => n.tag === 'button').map((b) => b.attr['aria-label'])).toEqual(['Close']);
    const git = nodes.find((n) => n.attr['data-key'] === 'gitSurface')!.text();
    expect(git).toMatch(/Guards against: /);
    expect(git).toMatch(/Now: .+\. Default: .+\./);
    expect(git).toMatch(/ravenseat settings set gitSurface /);
  });

  it('shows the error state when the fetch fails, and the empty state with no guard rows; one GET each', async () => {
    const bad = page(new Error('offline'));
    await bad.openSafety();
    expect(walk(bad.panel.shown).map((n) => n.text()).join(' ')).toMatch(/Could not read the guard settings: offline/);
    expect(bad.calls).toEqual([{ path: '/api/settings', body: undefined }]);
    const empty = page({ registry: { categories: [], internal: [] } });
    await empty.openSafety();
    expect(walk(empty.panel.shown).map((n) => n.text()).join(' ')).toMatch(/No guard settings were found/);
  });

  it('marks the loading text as a status, and "Back to Settings" focuses the Safety link that opened the page', async () => {
    const p = page(answerFor(), true);
    const opening = p.openSafety();
    const loading = walk(p.panel.shown).find((n) => /Fetching the guard settings/.test(n.attr.text ?? ''));
    expect(loading?.attr.role).toBe('status');
    await opening;
    const back = walk(p.panel.shown).find((n) => n.tag === 'button' && /Back to Settings/.test(n.text()))!;
    p.t.setting = {};
    await back.attr.onclick();
    expect(p.settingsOpened).toEqual([1]);
    expect(p.focused).toEqual(['settings-open-safety', 'settings-open-safety']);
  });

  it('safety.js holds no write call (no POST body to api, no fetch of its own)', () => {
    const src = readFileSync(join(BOARD, 'safety.js'), 'utf8');
    expect(src).not.toMatch(/api\([^)]*,/);
    expect(src).not.toMatch(/\bfetch\(/);
  });
});

describe('Settings links to the page once (acceptance 2)', () => {
  const settings = readFileSync(join(BOARD, 'settings.js'), 'utf8');
  const links = settings.match(/\bsafetyLink\(\)/g)?.length ?? 0;

  it('the board loads safety.js after settings.js (index.html and the server list)', () => {
    const html = readFileSync(join(ORCH, 'queue-board', 'index.html'), 'utf8');
    expect(html.indexOf('/board/safety.js')).toBeGreaterThan(html.indexOf('/board/settings.js'));
    expect(readFileSync(join(ORCH, 'queue-board.mjs'), 'utf8')).toMatch(/'settings\.js',\s*'safety\.js',/);
  });

  it('the wiring anchor in the Settings head is there once (the WIRE line lands)', () => {
    expect(settings.match(/changedToggle\(v\),/g)?.length ?? 0).toBe(1);
    expect(links).toBeLessThanOrEqual(1);
  });

  // The track may not edit settings.js, so the link is the WIRE line of the SEC-EASE-4 result. Before it is applied,
  // the test applies the same line to the text here; after, it checks the file itself. Either way: one link, in the head.
  it('Settings has exactly one link, in the head after the changed-only toggle', () => {
    const wired = links ? settings : settings.replace('changedToggle(v),', 'changedToggle(v),\n    safetyLink(),');
    expect(wired.match(/\bsafetyLink\(\)/g)?.length ?? 0).toBe(1);
    const head = wired.slice(wired.indexOf('function registryHead('), wired.indexOf('// ---- SU-2: search in Settings'));
    expect(head).toMatch(/changedToggle\(v\),\s*safetyLink\(\),/);
  });
});
