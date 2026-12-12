/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardSettingsSearch.test.ts: SU-2 in the board's Settings (plans: settings UX user stories, recommendations 5,
// 7 and 9; the settings search keywords and synonym table).
//
// What the tests prove:
//   1. The search finds a row by the plain words a new user types (money, timeout, too many agents, database, password,
//      pull request), whole words or word starts, never a short word inside another ("pr" is not "process"), and the
//      migration command does not crowd a "push" search.
//   2. The search box above the tabs: typing shows the hits in place of the tabs, keeps the focus in the box and says
//      the count in a live region; Escape empties it and the tabs come back; a link to a row that is not a hit empties
//      the search and opens the row in its tab.
//   3. Each row shows one short line and a "?" (a button with aria-expanded and aria-controls) for the rest, while the
//      warnings stay in sight: Protects against, the Weakened mark and the changed line are never behind the "?".
//   4. A list row shows its entries one per line and the command that sets it, never only "Edit queue.config.json".
//   5. Every keyword entry belongs to a registry row, so a renamed key cannot leave a dead entry behind.
// The whole board runs in jsdom with a mock server (no network); the answers are built by the server's own functions.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
const RG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const KEYWORDS = require('../../../../plugin/scripts/orchestrator/lib/settings/keywords.json') as Record<string, string[]>;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

function makeQueue() {
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  return { created: iso, limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let config = KK.merge(KK.STANDARD, { mode: 'full' });
const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false, update: null } };
function settingsAnswer() {
  const queue = makeQueue();
  const mode = config.mode === 'lite' ? 'lite' : 'full';
  return {
    ok: true,
    mode,
    field: T.settings(queue, { migrations: false, mode }),
    registry: T.settingsGroups(queue, { config, migrations: false }),
    usageToday: 0,
    night: { active: false },
    setup: { rules: [], rulesSource: 'docs/orchestration.md' },
    helpers: [],
    autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
  };
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const panel = () => $('panel');
const row = (key: string) => panel().querySelector(`[data-key="${key}"]`) as HTMLElement;
const box = () => $('settings-search') as HTMLInputElement;
const press = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

async function reopen(o: object = { mode: 'full' }) {
  config = KK.merge(KK.STANDARD, o);
  (panel().querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement | null)?.click();
  await flush();
  $('settings').click();
  await flush();
}
async function type(text: string) {
  box().focus();
  box().value = text;
  box().dispatchEvent(new Event('input', { bubbles: true }));
  await wait(150);
  await flush();
}

/** The search over the registry as the board gets it, best first: the keys. */
function search(query: string): string[] {
  const v = settingsAnswer().registry;
  const groups = Object.fromEntries(v.categories.map((c: any) => [c.id, c.title]));
  const rows = v.categories.flatMap((c: any) => c.rows);
  return (window as any).__settingsSearch(rows, query, (r: any) => groups[r.category]).map((h: any) => h.row.key);
}

beforeAll(async () => {
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  w.fetch = async (filePath: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
    if (filePath.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => settingsAnswer() };
    if (filePath.startsWith('/api/state'))
      return {
        ok: true,
        status: 200,
        json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
      };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js'])
    (0, eval)(clientSource(f));
  // The board's scripts share one scope; the test takes the search function out of it.
  (0, eval)(`${clientSource('board/')}\nwindow.__settingsSearch = settingsSearch;\nwindow.__splitHelp = splitHelp;
window.__registryField = registryField;`);
  await flush();
}, 60_000);

beforeEach(async () => {
  localStorage.removeItem('queue-board-settings-tab');
  localStorage.removeItem('queue-board-settings-changed-only');
  await reopen();
});

describe('1. the search finds a setting by the words a new user types', () => {
  it('money, timeout, too many agents, database, password and pull request land on the right rows', () => {
    expect(search('money').slice(0, 3)).toContain('limits.dailyBudget');
    const timeout = search('timeout').slice(0, 6);
    for (const k of ['gates.timeoutSec', 'baseGate.timeoutSec', 'doneCheck.timeoutSec']) expect(timeout, k).toContain(k);
    expect(search('gates keep timing out').slice(0, 6)).toContain('baseGate.timeoutSec');
    expect(search('too many agents').slice(0, 3)).toContain('limits.maxConcurrent');
    expect(search('database').slice(0, 5)).toContain('migrations.folder');
    expect(search('password').slice(0, 5)).toContain('secretScan.enabled');
    expect(search('pull request').slice(0, 3)).toContain('push.pr');
    expect(search('night').slice(0, 3)).toContain('limits.nightRun');
  });

  it('matches whole words or word starts: "pr" never finds processGuard, and nonsense finds nothing', () => {
    const pr = search('pr');
    expect(pr).toContain('push.pr');
    expect(pr.filter((k) => k.startsWith('processGuard.'))).toEqual([]);
    expect(search('zzqx')).toEqual([]);
    expect(search('   ')).toEqual([]);
  });

  it('finds a row by its key, pasted as written or typed in lower case', () => {
    expect(search('fixWithoutTestWarning')[0]).toBe('gates.fixWithoutTestWarning');
    expect(search('fixwithouttestwarning')[0]).toBe('gates.fixWithoutTestWarning');
    expect(search('gates.fixWithoutTestWarning')[0]).toBe('gates.fixWithoutTestWarning');
  });

  it('a "push" search shows the git push rows first, not the database migration command', () => {
    const push = search('push');
    expect(push[0]).toBe('push.mode');
    expect(push.slice(0, 10)).not.toContain('migrations.pushCommand');
  });
});

describe('2. the search box above the tabs', () => {
  it('shows the hits in place of the tabs, keeps the focus, says the count; Escape brings the tabs back', async () => {
    expect(($('settings-search').closest('[role="search"]') as HTMLElement).querySelector('label')?.textContent).toBe('Find a setting');
    await type('money');
    expect(document.activeElement).toBe(box());
    expect(panel().querySelector('[role="tablist"]')).toBeNull();
    const hits = [...panel().querySelectorAll('#settings-search-results [data-key]')].map((x) => x.getAttribute('data-key'));
    expect(hits.slice(0, 3)).toContain('limits.dailyBudget');
    expect($('settings-search-status').getAttribute('role')).toBe('status');
    expect($('settings-search-status').textContent).toMatch(/settings? match(es)? "money"/);
    // Each hit says where it lives: its tab and its group.
    expect(row('limits.dailyBudget').closest('.settings-hit')?.querySelector('.settings-hit-where')?.textContent).toBe(
      'Cost and speed › Limits and cost',
    );
    press(box(), 'Escape');
    await flush();
    expect(box().value).toBe('');
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
    expect($('settings-search-status').textContent).toBe('');
  });

  it('says so when nothing matches, and opens empty the next time Settings opens', async () => {
    await type('zzqx');
    expect($('settings-search-status').textContent).toContain('No setting matches "zzqx"');
    await reopen();
    expect(box().value).toBe('');
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
  });

  it('a link to a row that is not a hit empties the search and opens the row in its tab', async () => {
    await type('fixwithouttestwarning'); // one word: only the key part hits, so gates.redOnBase is not a hit
    const needs = row('gates.fixWithoutTestWarning').querySelector('.registry-requires a') as HTMLAnchorElement;
    needs.click();
    await flush();
    expect(box().value).toBe('');
    expect(document.activeElement).toBe($('setting-row-gates-redOnBase'));
  });
});

describe('3. one short line and a "?" per row; the warnings stay in sight', () => {
  it('the "?" is a button that opens the rest of the text in place', () => {
    const r = row('secretScan.atReceive');
    const help = r.querySelector('.registry-help-toggle') as HTMLButtonElement;
    expect(help.tagName).toBe('BUTTON');
    expect(help.getAttribute('aria-expanded')).toBe('false');
    const region = $(help.getAttribute('aria-controls') as string);
    expect(region.hidden).toBe(true);
    expect(r.contains(region)).toBe(true);
    // L3: the accessible name holds the visible "?" and the board's "Help for <title>" wording, in the title's case.
    expect(help.getAttribute('aria-label')).toBe(`? Help for ${RG.rowFor('secretScan.atReceive').title}`);
    // The short line is the sentence that says what it does ("On: receive scans ..."), not the "Off by default." note.
    const short = r.querySelector('.setting-explanation') as HTMLElement;
    expect(short.textContent).toMatch(/^On: receive scans/);
    expect(RG.rowFor('secretScan.atReceive').explanation.includes(short.textContent as string)).toBe(true);
    expect(region.textContent).toContain('Off by default.');
    help.click();
    expect(help.getAttribute('aria-expanded')).toBe('true');
    expect(region.hidden).toBe(false);
    expect(region.textContent).toContain('default:');
    help.click();
    expect(region.hidden).toBe(true);
  });

  it('Protects against, the Weakened mark and the changed line are never behind the "?"', async () => {
    await reopen({ mode: 'full', secretScan: { enabled: false } });
    const r = row('secretScan.enabled');
    const region = r.querySelector('.registry-more') as HTMLElement;
    for (const sel of ['.registry-protects', '.badge.tone-bad', '.registry-changed-line']) {
      const x = r.querySelector(sel) as HTMLElement;
      expect(x, sel).not.toBeNull();
      expect(region.contains(x), sel).toBe(false);
    }
  });

  it('every row\'s short line says what it does, never only a default note, a "Needs" note or a side note (M2)', () => {
    const split = (window as any).__splitHelp;
    const note = /^(?:(?:On|Off) by default\.|Needs [^ ]+[ ,.]|Empty = )/;
    for (const r of RG.SETTINGS) {
      const h = split(r.explanation, !!r.weakens);
      expect(h.short.length, r.key).toBeGreaterThan(15);
      expect(note.test(h.short), `${r.key}: ${h.short}`).toBe(false);
      // Nothing is lost: every sentence is shown or behind the "?".
      for (const w of r.explanation.split(/(?<=[.!?])\s+(?=[A-Z"'(`])/))
        expect([h.short, h.off, h.rest].some((x: string) => x.includes(w)), `${r.key}: ${w}`).toBe(true);
    }
    for (const k of ['secretScan.atReceive', 'permissionsCheck.enabled', 'dbGuard.localOnly', 'gitignoreCheck.enabled', 'share.queueData'])
      expect(split(RG.rowFor(k).explanation).short, k).toMatch(/^On: /);
    expect(split(RG.rowFor('gates.fixWithoutTestWarning').explanation).short).toMatch(/^A fix task/);
    expect(split(RG.rowFor('baseGate.commands').explanation).short).toMatch(/^A list runs after the quick gates/);
  });

  it('a row that can weaken a guard keeps its "Off:" line in sight (L6)', () => {
    const r = row('ownerLog.check');
    const off = r.querySelector('.registry-off') as HTMLElement;
    expect(off?.textContent).toContain('Off: no check; the gates still run.');
    expect((r.querySelector('.registry-more') as HTMLElement).contains(off)).toBe(false);
  });

  it('a row the board cannot set shows its value now in sight, not only behind the "?" (M1)', async () => {
    const v = settingsAnswer().registry.categories.flatMap((c: any) => c.rows);
    const blind = v.filter((x: any) => !x.hidden && (x.edit === 'read' || (x.edit === 'file' && x.type !== 'list')));
    expect(blind.map((x: any) => x.key)).toEqual(expect.arrayContaining(['baseBranch', 'migrations.pushCommand']));
    for (const x of blind) {
      await type(x.key);
      const r = row(x.key);
      expect(r, x.key).not.toBeNull();
      const now = r.querySelector('.registry-now-value') as HTMLElement;
      expect(now?.textContent, x.key).toBe(`now: ${x.valueLabel ?? x.valueText}`);
      expect((r.querySelector('.registry-more') as HTMLElement).contains(now), x.key).toBe(false);
    }
  });

  it('the value now is said in the choice\'s words, not the stored word (fix round 2, L3)', () => {
    // No such row on today's server (every labelled choice is set on the board), so a made-up read-only choice row.
    const r = (window as any).__registryField(
      { key: 'demo.mode', category: 'guards', title: 'Demo mode', explanation: 'What the demo does.', level: 'basic',
        store: 'config', storeText: 'queue.config.json', edit: 'read', type: 'choice', value: 'warn', valueText: 'warn',
        valueLabel: 'Warn only', standardText: 'warn', changed: false, requires: [] },
      { field: [] },
      {},
    ) as HTMLElement;
    expect(r.querySelector('.registry-now-value')?.textContent).toBe('now: Warn only');
  });

  it('only "Off:" and "Off (default):" sentences stay in sight as what off costs (fix round 2, L1)', () => {
    const split = (window as any).__splitHelp;
    for (const k of ['secretScan.allowlist', 'wiring.stop', 'learning.repeats']) expect(split(RG.rowFor(k).explanation, true).off, k).toBe('');
    expect(split(RG.rowFor('ownerLog.check').explanation, true).off).toMatch(/^Off: /);
    expect(split(RG.rowFor('agentGuard.enabled').explanation, true).off).toMatch(/^Off \(default\): /);
  });
});

describe('6. the board\'s own sections and the changed filter in the search', () => {
  it('"dark mode" and "theme" find Theme, "undo" finds Undo last; the hit opens the section in its tab (M3)', async () => {
    for (const [q, part] of [['dark mode', 'theme'], ['theme', 'theme'], ['undo', 'undo'], ['custom helper', 'helperAdd'], ['rules', 'rules']]) {
      await type(q);
      const hits = [...panel().querySelectorAll('#settings-search-results > section')].slice(0, 3);
      expect(hits.map((h) => h.getAttribute('data-section')), q).toContain(part);
    }
    // Fix round 2 (M1): Modules is a hit only while its section is drawn (a module without its own switch), so a hit
    // never leads to nothing.
    await type('');
    const modulesDrawn = !!document.getElementById('setting-modules');
    for (const q of ['modules', 'features', 'plugins']) {
      await type(q);
      expect(!!panel().querySelector('[data-section="modules"]'), q).toBe(modulesDrawn);
    }
    await type('dark mode');
    const hit = panel().querySelector('[data-section="theme"]') as HTMLElement;
    expect(hit.querySelector('.settings-hit-where')?.textContent).toBe('Chat and board › Theme');
    (hit.querySelector('a') as HTMLAnchorElement).click();
    await flush();
    expect(box().value).toBe('');
    expect($('setting-theme').contains(document.activeElement)).toBe(true);
    expect(($('setting-theme').closest('[role="tabpanel"]') as HTMLElement).hidden).toBe(false);
  });

  it('with "Show only what I changed" on, a no-match says the search is limited and offers to search all (M4)', async () => {
    localStorage.setItem('queue-board-settings-changed-only', '1');
    await reopen({ mode: 'full', secretScan: { enabled: false } });
    await type('money');
    const said = $('settings-search-status').textContent as string;
    expect(said).toContain('No changed setting matches "money"');
    expect(said).toContain('only at the settings you changed');
    expect(said).not.toContain('Try another word');
    const all = $('settings-search-all') as HTMLButtonElement;
    expect(all.tagName).toBe('BUTTON');
    all.click();
    await flush();
    expect(localStorage.getItem('queue-board-settings-changed-only')).toBe('0');
    expect(box().value).toBe('money');
    expect(document.activeElement).toBe(box());
    expect(row('limits.dailyBudget')).not.toBeNull();
    expect($('settings-search-status').textContent).toMatch(/settings? match(es)? "money"/);
  });
});

describe('4. a list row shows its entries and how to set them', () => {
  it('gates.quick lists its commands one per line with the command that writes it', () => {
    const r = row('gates.quick');
    const list = r.querySelector('.registry-list') as HTMLElement;
    expect(list).not.toBeNull();
    const value = settingsAnswer().registry.categories.flatMap((c: any) => c.rows).find((x: any) => x.key === 'gates.quick').value;
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(value);
    expect(list.querySelector('.cli-chip code')?.textContent).toBe('ravenseat kickstart gates --apply');
    // Another list row names the file and the key.
    expect(row('push.allowBranches').querySelector('.registry-list')?.textContent).toContain('queue.config.json, key push.allowBranches');
  });
});

describe('5. the keyword file', () => {
  it('has no entry for a key that is not a registry row, and every entry is a list of short words', () => {
    const keys = new Set(RG.SETTINGS.map((r: any) => r.key));
    expect(Object.keys(KEYWORDS).filter((k) => !keys.has(k))).toEqual([]);
    for (const [k, list] of Object.entries(KEYWORDS)) {
      expect(Array.isArray(list), k).toBe(true);
      for (const w of list) expect(typeof w === 'string' && w.length > 0 && w.length <= 40, `${k}: ${w}`).toBe(true);
    }
  });
});
