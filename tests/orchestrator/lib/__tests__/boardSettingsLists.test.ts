// =============================================================
// boardSettingsLists.test.ts: Settings starts with the settings, and a long list is short (board/settings.js,
// BOARD-SETTINGS-1): the first five entries of a list setting, the banner as one line, and the Hooks page in the search.
//
// The real functions run on a small stand-in page (class N), with the names they take from the other board scripts passed
// in. The same things through the real gear button and a real save are in queueBoardDecideRefresh.test.ts.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any, @typescript-eslint/no-implied-eval */
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js') as any;

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8').replace(/\r\n/g, '\n');

/** One element of the stand-in page: only what these functions use of a real one. */
class N {
  parent: N | null = null;
  kids: (N | string)[] = [];
  attrs: Record<string, string> = {};
  on: Record<string, (e: any) => void> = {};
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined };
  constructor(public tag: string) {}
  set className(v: string) {
    this.attrs.class = v;
  }
  get className() {
    return this.attrs.class ?? '';
  }
  get id() {
    return this.attrs.id;
  }
  set textContent(v: string) {
    this.kids = [v];
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join('');
  }
  get hidden() {
    return 'hidden' in this.attrs;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
  }
  addEventListener(k: string, fn: (e: any) => void) {
    this.on[k] = fn;
  }
  append(...c: (N | string)[]) {
    for (const x of c) if (x instanceof N) x.parent = this;
    this.kids.push(...c);
  }
  replaceChildren(...c: (N | string)[]) {
    this.kids = [];
    this.append(...c);
  }
  replaceWith(x: N) {
    const p = this.parent!;
    p.replaceChildren(...p.kids.map((k) => (k === this ? x : k)));
  }
  click() {
    this.on.click?.({ target: this, preventDefault: () => undefined });
  }
  focus() {}
  closest(): null {
    return null;
  }
  all(): N[] {
    return this.kids.flatMap((k) => (k instanceof N ? [k, ...k.all()] : []));
  }
  /** A tag, .class or [data-x], with commas between. */
  querySelectorAll(selector: string): N[] {
    const one = (n: N, s: string) =>
      s[0] === '.' ? n.className.split(' ').includes(s.slice(1)) : s[0] === '[' ? s.slice(6, -1) in n.dataset : n.tag === s.replace(/[:[].*/, '');
    return this.all().filter((n) => selector.split(',').some((s) => one(n, s.trim())));
  }
  querySelector(selector: string): N | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const body = new N('body');
const document = { createElement: (tag: string) => new N(tag), addEventListener: () => undefined };

/** One top-level declaration of settings.js: a function to its closing brace, a const to its first `;`. */
function decl(src: string, name: string): string {
  const m = new RegExp(`^function ${name}\\(|^const ${name} =`, 'm').exec(src);
  if (!m) throw new Error(`not found: ${name}`);
  const isConst = m[0].startsWith('const');
  return src.slice(m.index, src.indexOf(isConst ? ';\n' : '\n}\n', m.index) + 2);
}
const NAMES = [
  'LIST_COMMANDS', 'LIST_FIRST', 'listEntry', 'listEntries',
  'WEAKENED_FOLD_KEY', 'WEAKENED_WORDS', 'weakenedSignature', 'weakenedFolded', 'rememberWeakenedFold', 'weakenedSafetyLink', 'weakenedBanner', 'weakenedHead',
  'SETTINGS_SYNONYMS', 'SEARCH_STOP', 'searchWords', 'wordHit', 'settingsSearch', 'SEARCH_SECTIONS', 'sectionHit',
];
function settings(o: { demo?: boolean; stored?: Map<string, string> } = {}) {
  const stored = o.stored ?? new Map<string, string>();
  const opened: string[] = [];
  const page: Record<string, unknown> = {
    document,
    $: (id: string) => body.all().find((n) => n.id === id) ?? null,
    store: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
    icon: () => new N('svg'),
    cliChip: (text: string) => text,
    ownTarget: () => null,
    settingLink: (_: string, text: string) => text,
    tabOfPart: () => '',
    openSafety: () => opened.push('safety'),
    openPlugins: () => opened.push('plugins'),
    pluginsLink: () => (o.demo ? null : new N('p')),
  };
  const src = read('board/settings.js');
  const el = /^function el\([\s\S]*?^\}/m.exec(read('board/core.js'))![0];
  const S = new Function(...Object.keys(page), `${el}\n${read('board/longlist.js')}\n${NAMES.map((n) => decl(src, n)).join('\n')}\nreturn { ${NAMES.join(', ')} };`)(
    ...Object.values(page),
  ) as any;
  return { S, stored, opened };
}
const rows = (root: N) => root.querySelectorAll('.ll-row').map((r) => r.textContent);
const button = (root: N, text: string) => root.querySelectorAll('button').find((b) => b.textContent === text);

beforeEach(() => body.replaceChildren());

describe('a list setting shows its first five entries', () => {
  const paths = Object.freeze(Array.from({ length: 91 }, (_, i) => `src/file-${i + 1}.json`));
  const row = (value: unknown) => ({ key: 'protectedPaths', title: 'Protected paths', store: 'config', value });

  it('91 entries: five and Show all 91, which shows every one; the value itself is never changed', () => {
    const list = settings().S.listEntries(row(paths));
    expect(rows(list)).toEqual(paths.slice(0, 5));
    button(list, 'Show all 91')!.click();
    expect(rows(list)).toEqual(paths);
    button(list, 'Show fewer')!.click();
    expect(rows(list)).toEqual(paths.slice(0, 5));
    expect(paths).toHaveLength(91);
  });

  it('six entries: the sixth is reachable; five: no button', () => {
    const { S } = settings();
    expect(button(S.listEntries(row(paths.slice(0, 6))), 'Show all 6')).toBeDefined();
    expect(S.listEntries({ ...row(paths.slice(0, 5)), key: 'other' }).querySelectorAll('button')).toEqual([]);
  });

  it('an object is its name and command; without a name, its first text field; without any text, its JSON', () => {
    const { S } = settings();
    const list = S.listEntries(
      row([
        { name: 'eslint', command: 'npx eslint {changed}', files: ['*.js'], budgetSec: 120 },
        { budgetSec: 5, label: 'Types', cmd: ['npx', 'tsc'] },
        { budgetSec: 5, note: 'only a note' },
        { command: 'npm test' },
        { budgetSec: 5 },
      ]),
    );
    expect(rows(list)).toEqual(['eslint npx eslint {changed}', 'Types npx tsc', 'only a note', 'npm test', '{"budgetSec":5}']);
  });

  it('an empty list is one plain line', () => {
    const list = settings().S.listEntries(row([]));
    expect(list.kids[0].textContent).toBe('No entries.');
    expect(list.querySelector('.ll')).toBeNull();
  });

  it('a long path or command wraps inside the panel', () => {
    expect(read('board.css')).toMatch(/\.registry-list \.ll-row \{\s*overflow-wrap: anywhere;/);
  });
});

describe('the banner for the weakened guards is one line that opens', () => {
  const one = { key: 'secretScan.enabled', title: 'Secret scan before push', valueText: 'off' };
  const quarantine = { key: 'gates.quarantine', title: 'Flaky-test quarantine', valueText: 'report', internal: true };
  const other = { key: 'x.y', title: 'Other guard', valueText: 'off', internal: true };
  const view = (...weakened: unknown[]) => ({ weakened, internal: [{ key: 'x.y', protects: 'A bad thing.' }] });

  it('closed, it keeps its colour and its count; one click shows every guard', () => {
    const { S } = settings();
    const banner = S.weakenedHead(view(one, quarantine));
    body.append(banner);
    expect(banner.querySelector('ul').hidden).toBe(true);
    expect(banner.className).toBe('settings-weakened');
    expect(banner.querySelector('.settings-weakened-open').textContent).toBe('2 guards are weaker than the default');
    const css = read('board.css');
    expect(css).toMatch(/\.settings-weakened \{[^}]*background: var\(--color-error-container\);\s*color: var\(--color-on-error-container\);/);
    expect(css).not.toContain('data-folded');
    banner.querySelector('.settings-weakened-open').click();
    const open = body.kids[0] as N;
    expect(open.querySelector('ul')!.hidden).toBe(false);
    expect(open.querySelectorAll('li')).toHaveLength(2);
  });

  it('another guard weakened later opens it in full; opened by the viewer, it stays open', () => {
    const { S, stored } = settings();
    S.weakenedHead(view(one));
    expect(S.weakenedHead(view(one, quarantine)).querySelector('ul').hidden).toBe(false);
    stored.set(S.WEAKENED_FOLD_KEY, '');
    expect(S.weakenedHead(view(one)).querySelector('ul').hidden).toBe(false);
    expect(S.weakenedHead(view())).toBeNull();
  });

  it('says in words what a guard without a control here means, and its name opens Safety options', () => {
    const { S, opened } = settings();
    const items = S.weakenedHead(view(quarantine, other)).querySelectorAll('li') as N[];
    expect(items.map((x) => x.textContent)).toEqual([
      'Flaky-test quarantine: a gate that is red only in flaky tests you listed counts as green (gates.quarantine report)',
      'Other guard: it guards against: A bad thing (x.y off)',
    ]);
    items[0].querySelector('a')!.click();
    expect(opened).toEqual(['safety']);
  });
});

describe('the search in Settings finds the Plugins tab', () => {
  const registry = SV.settingsView({ config: {}, queue: {}, publicOnly: true }).categories.flatMap((c: any) => c.rows);
  /** The sections a search finds among the real settings, mapped as searchResults does; it draws the first 40. */
  const found = (S: any, query: string) => {
    const sections = S.SEARCH_SECTIONS.filter((s: any) => s.part === 'plugins' && s.when({})).map((s: any) => ({ key: `section:${s.part}`, title: s.title, explanation: s.what, keywords: s.keywords, level: 'basic', section: s }));
    return S.settingsSearch([...registry, ...sections], query).slice(0, 40).flatMap((h: any) => (h.row.section ? [h.row.section] : []));
  };
  const WORDS = ['plugin', 'plugins', 'module', 'integration', 'extension', 'hook', 'jira', 'slack', 'catalog'];

  it.each(WORDS)('%s finds it, and the hit opens it', (word) => {
    const { S, opened } = settings();
    const [hit] = found(S, word);
    expect(hit?.title).toBe('Plugins');
    S.sectionHit(hit).querySelector('a').click();
    expect(opened).toEqual(['plugins']);
  });

  it('no hit in demo mode, where there is no link', () => {
    const { S } = settings({ demo: true });
    for (const word of WORDS) expect(found(S, word), word).toEqual([]);
  });
});
