/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardSettingsGroups.test.ts: the settings registry in the board's gear (board/settings.js registrySections) and
// the shared warning dialog with the slide (board/api.js confirmWeaken), plans/innstillinger-vurdering-2026-11-12.md
// steps 6 and 6b.
//   - every category is drawn with its basic rows first and the Advanced ones folded (closed) under them; in lite the
//     full-only rows are behind one closed line, so maxDPlus has no field there; each row says where it is saved;
//   - a guard weaker than the default gives a banner and a Weakened mark;
//   - (b) tapping the weaker option changes nothing by itself: the control goes back, the dialog shows the row's three
//     texts, and Cancel, Escape, Close and a click outside send nothing;
//   - (c) a single click or one key press on the handle does not complete the slide; holding ArrowRight for about a
//     second does, by keyboard on a real slider (role, aria-valuenow, aria-valuetext), and only then is the change sent
//     with confirm: 'weaken'. A change that weakens nothing is sent at once.
// The whole board runs in jsdom with a mock server (no network); the answers are built by the server's own functions.
// =============================================================
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
  board: (queue: unknown, option?: unknown) => any;
  settings: (queue: unknown, option?: unknown) => any[];
  settingsGroups: (queue: unknown, option?: unknown) => any;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

function makeQueue() {
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  return { created: iso, limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The config the mock server answers with (changed per test). */
let config = KK.merge(KK.STANDARD, { mode: 'lite' });
const posts: { path: string; body: any }[] = [];
const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false, update: null } };

/** A test may change the server's answer (SU-1: a Reset whose value is in confirmFor). */
let tweak = (a: any) => a;
function settingsAnswer() {
  return tweak(settingsAnswerOf());
}
function settingsAnswerOf() {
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

const panel = () => document.getElementById('panel') as HTMLElement;
const category = (id: string) => panel().querySelector(`[data-category="${id}"]`) as HTMLElement;
const row = (key: string) => panel().querySelector(`[data-key="${key}"]`) as HTMLElement;
const dialog = () => document.getElementById('guard') as HTMLElement;
const dialogOpen = () => !(document.getElementById('guard-background') as HTMLElement).hidden;
const handle = () => document.getElementById('slide-handle') as HTMLElement;
const settingPosts = () => posts.filter((p) => p.path === '/api/setting' || p.path === '/api/proposals');
const key = (el: Element, type: 'keydown' | 'keyup', k: string, o: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...o }));
const pointer = (el: Element, type: string, x: number) => {
  const e = new MouseEvent(type, { bubbles: true, clientX: x }) as MouseEvent & { pointerId: number };
  e.pointerId = 1;
  el.dispatchEvent(e);
};

async function redraw(o: object) {
  config = KK.merge(KK.STANDARD, o);
  // Close the panel and open the gear again (the board's scripts keep their names to themselves), which fetches anew.
  (panel().querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement | null)?.click();
  await flush();
  (document.getElementById('settings') as HTMLButtonElement).click();
  await flush();
}

beforeAll(async () => {
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  const w = window as any;
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body ?? '{}');
      posts.push({ path: filePath, body });
      // The server's weakening rule for the gear's Cloud section (queue-board.mjs cloud-setting): 422 without the yes.
      if (body.type === 'cloud-setting' && body.value === 'auto' && body.confirm !== 'weaken') {
        const row = RG.rowFor('cloud.collect');
        const answer = { ok: false, weaken: true, key: row.key, title: row.title, protects: row.protects, whyNot: row.whyNot, changes: row.changes, message: 'This weakens a guard', fromText: 'ask', toText: 'auto', undoCommand: 'ravenseat settings set cloud.collect ask' };
        return { ok: false, status: 422, json: async () => answer };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
    }
    if (filePath.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => settingsAnswer() };
    if (filePath.startsWith('/api/state'))
      return {
        ok: true,
        status: 200,
        json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
      };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'])
    (0, eval)(clientSource(f));
  await flush();
  (document.getElementById('settings') as HTMLButtonElement).click();
  await flush();
}, 60_000);

beforeEach(() => {
  posts.length = 0;
});

describe('the settings registry in the gear (step 6)', () => {
  it('draws the categories in order, basic rows first and Advanced folded closed under them', async () => {
    await redraw({ mode: 'full' });
    const ids = [...panel().querySelectorAll('[data-category]')].map((c) => c.getAttribute('data-category'));
    // B8: in the order of the tabs (Cost and speed first, SU-2), and in the registry's order within a tab.
    expect(ids.slice(0, 3)).toEqual(['limits', 'load', 'gates']);
    const limits = category('limits');
    expect(limits.querySelector('h3')?.textContent).toBe('Limits and cost');
    const advanced = limits.querySelector('details[data-fold="advanced"]') as HTMLDetailsElement;
    expect(advanced).not.toBeNull();
    expect(advanced.open).toBe(false);
    expect(advanced.querySelector('summary')?.textContent).toMatch(/^Advanced \(\d+\)$/);
    // A basic row is directly in the category, not in the fold, and the limit keeps its field with the guard rules.
    const basic = row('limits.maxConcurrent');
    expect(basic.closest('details')).toBeNull();
    expect(document.getElementById('g-maxConcurrent')).not.toBeNull();
    // Every advanced row is inside the fold and marked.
    for (const f of advanced.querySelectorAll('[data-key]')) expect(f.textContent).toContain('Advanced');
  });

  it('the split groups (review 2026-11-17): tests, learning and scope have their own section, learning with its note', async () => {
    await redraw({ mode: 'full' });
    const ids = [...panel().querySelectorAll('[data-category]')].map((c) => c.getAttribute('data-category'));
    expect(ids).toEqual(expect.arrayContaining(['gates', 'tests', 'learning', 'scope', 'review']));
    expect(ids.indexOf('tests')).toBe(ids.indexOf('gates') + 1);
    expect(category('gates').querySelector('h3')?.textContent).toBe('Gates');
    expect(category('tests').querySelector('[data-key="testWeakening.enabled"]')).not.toBeNull();
    expect(category('scope').querySelector('[data-key="catalog.planLinks"]')).not.toBeNull();
    expect(category('plans').querySelector('[data-key="catalog.planLinks"]')).toBeNull();
    // One note under the learning heading, before the rows; the other groups have none.
    const note = category('learning').querySelector('.settings-category-note');
    expect(note?.textContent).toMatch(/inspection\.mode.*gates\.fromKnownBugs.*learning\.proposals/);
    expect(category('limits').querySelector('.settings-category-note')).toBeNull();
  });

  it('says where each row is saved', async () => {
    await redraw({ mode: 'full' });
    expect(row('limits.maxConcurrent').textContent).toContain('Saved only for you (queue.json)');
    expect(row('secretScan.enabled').textContent).toContain('Saved for the project (queue.config.json, remember to commit)');
  });

  it('lite: the full-only rows are behind one closed line per category, so maxDPlus has no field', async () => {
    await redraw({ mode: 'lite' });
    expect(panel().textContent).toContain('Mode: lite.');
    const limits = category('limits');
    const line = [...limits.querySelectorAll('details[data-fold="fullonly"]')] as HTMLDetailsElement[];
    expect(line).toHaveLength(1);
    expect(line[0].open).toBe(false);
    expect(line[0].querySelector('summary')?.textContent).toMatch(/^\d+ more apply only in full mode .*Show them$/);
    expect(line[0].querySelector('[data-key="limits.maxDPlus"]')).not.toBeNull();
    expect(document.getElementById('g-maxDPlus')).toBeNull();
    expect(document.getElementById('g-maxConcurrent')).not.toBeNull();
  });

  it('M3: a row that needs another says so, and is dimmed and marked No effect now while that one is off, never hidden', async () => {
    await redraw({ mode: 'full' });
    const r = row('gates.fixWithoutTestWarning');
    expect(r).not.toBeNull();
    const needs = r.querySelector('.registry-requires') as HTMLElement;
    expect(needs.textContent).toBe(`Has effect only when ${RG.rowFor('gates.redOnBase').title} (gates.redOnBase) is on.`);
    // The parent's name links to its row, so the owner finds the switch.
    expect(needs.querySelector('a')?.getAttribute('href')).toBe('#setting-row-gates-redOnBase');
    expect(r.classList.contains('registry-inactive')).toBe(true);
    const badge = r.querySelector('.registry-inactive-badge') as HTMLElement;
    expect(badge.textContent).toBe('No effect now');
    // The tooltip and the screen reader text say why, in words.
    expect(badge.getAttribute('title')).toMatch(/gates\.redOnBase is off now, so this setting does nothing until it is on/);
    // The control stays, and works: the value can be set before the parent is turned on.
    const control = document.getElementById('reg-gates-fixWithoutTestWarning') as HTMLInputElement;
    expect(control).not.toBeNull();
    expect(control.disabled).toBe(false);
    // With the parent on, the line stays and the mark goes.
    await redraw({ mode: 'full', gates: { redOnBase: 'npx vitest run {files}' } });
    expect(row('gates.fixWithoutTestWarning').classList.contains('registry-inactive')).toBe(false);
    expect(row('gates.fixWithoutTestWarning').querySelector('.registry-inactive-badge')).toBeNull();
    expect(row('gates.fixWithoutTestWarning').querySelector('.registry-requires')).not.toBeNull();
    // A value: push.ownerAsk only in owner mode.
    await redraw({ mode: 'full', push: { mode: 'threshold' } });
    expect(row('push.ownerAsk').querySelector('.registry-requires')?.textContent).toBe(
      `Has effect only when ${RG.rowFor('push.mode').title} (push.mode) is owner.`,
    );
    expect(row('push.ownerAsk').classList.contains('registry-inactive')).toBe(true);
    // A row without requires has neither.
    expect(row('push.mode').querySelector('.registry-requires')).toBeNull();
  });

  // M1: the row's protects text was only in the weakening dialog; now it is one line under the explanation.
  it('M1: a row that protects against something has one "Protects against" line under the explanation; advice has none', async () => {
    await redraw({ mode: 'full' });
    for (const k of ['gitSurface', 'gates.full']) {
      const line = row(k).querySelector('.registry-protects') as HTMLElement;
      expect(line, k).not.toBeNull();
      expect(line.textContent, k).toBe(`Protects against: ${RG.rowFor(k).protects}`);
      // Right after the explanation, so it reads as part of it.
      expect(line.previousElementSibling?.classList.contains('setting-explanation'), k).toBe(true);
    }
    for (const k of ['learning.quickGateCard', 'projectName']) expect(row(k).querySelector('.registry-protects'), k).toBeNull();
  });

  it('a guard weaker than the default gives the banner and a Weakened mark; none in the default setup', async () => {
    await redraw({ mode: 'full' });
    expect(document.getElementById('settings-weakened')).toBeNull();
    await redraw({ mode: 'full', secretScan: { enabled: false } });
    const banner = document.getElementById('settings-weakened') as HTMLElement;
    expect(banner.textContent).toContain('One guard is weaker than the default');
    expect(banner.textContent).toContain('Secret scan before push');
    expect(row('secretScan.enabled').textContent).toContain('Weakened');
  });
});

describe('the warning dialog with the slide (step 6b)', () => {
  const secretSwitch = () => document.getElementById('reg-secretScan-enabled') as HTMLInputElement;
  const openWarning = async () => {
    await redraw({ mode: 'full' });
    expect(secretSwitch().checked).toBe(true);
    secretSwitch().click(); // the weaker option: off
    await flush();
  };

  it('(b) tapping the weaker option changes nothing; the dialog shows the three texts; Cancel sends nothing', async () => {
    await openWarning();
    expect(dialogOpen()).toBe(true);
    expect(secretSwitch().checked).toBe(true); // put back at once
    const text = dialog().textContent ?? '';
    for (const h of ['What it protects against', 'Why turning it off is not a good idea', 'What changes']) expect(text).toContain(h);
    expect(text).toContain('Saved for the project');
    const cancel = [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement;
    expect(document.activeElement).toBe(cancel);
    cancel.click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([]);
    expect(secretSwitch().checked).toBe(true);
  });

  it('(b) Escape, Close and a click outside send nothing either', async () => {
    await openWarning();
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(dialogOpen()).toBe(false);

    await openWarning();
    (dialog().querySelector('button[aria-label^="Close"]') as HTMLButtonElement).click();
    await flush();
    expect(dialogOpen()).toBe(false);

    await openWarning();
    const background = document.getElementById('guard-background') as HTMLElement;
    background.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([]);
    expect(secretSwitch().checked).toBe(true);
  });

  it('(c) the handle is a real slider; a click or one key press does not complete it', async () => {
    await openWarning();
    const h = handle();
    expect(h.getAttribute('role')).toBe('slider');
    expect(h.getAttribute('tabindex')).toBe('0');
    expect([h.getAttribute('aria-valuemin'), h.getAttribute('aria-valuemax')]).toEqual(['0', '100']);
    expect(h.getAttribute('aria-valuetext')).toBe('Not confirmed');
    // A click (pointer down and up without a drag, then the click).
    pointer(h, 'pointerdown', 10);
    pointer(h, 'pointerup', 10);
    h.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(h.getAttribute('aria-valuenow')).toBe('0');
    // One Enter press, let go at once.
    key(h, 'keydown', 'Enter');
    key(h, 'keyup', 'Enter');
    await wait(200);
    expect(Number(h.getAttribute('aria-valuenow'))).toBeLessThan(100);
    expect(h.getAttribute('aria-valuetext')).toBe('Not confirmed');
    expect(dialogOpen()).toBe(true);
    expect(settingPosts()).toEqual([]);
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(settingPosts()).toEqual([]);
  });

  it('(c) holding ArrowRight for about a second completes it; then OK, and only OK, sends the change', async () => {
    await openWarning();
    const h = handle();
    const ok = () => document.getElementById('weaken-ok') as HTMLButtonElement;
    expect(ok().disabled).toBe(true);
    h.focus();
    key(h, 'keydown', 'ArrowRight');
    // Key repeats while held are ignored (the hold is timed).
    key(h, 'keydown', 'ArrowRight', { repeat: true });
    await wait(400);
    expect(settingPosts()).toEqual([]);
    expect(Number(h.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
    expect(ok().disabled).toBe(true);
    await wait(900);
    expect(h.getAttribute('aria-valuetext')).toBe('Confirmed');
    await flush();
    // SU-1 fix round 1: the key is still held, so OK stays disabled (a held Enter or Space would press it on repeat);
    // it is armed by the key's own keyup, never by a repeat.
    expect(ok().disabled).toBe(true);
    key(h, 'keydown', 'ArrowRight', { repeat: true });
    await flush();
    expect(ok().disabled).toBe(true);
    key(h, 'keyup', 'ArrowRight');
    await flush();
    // SU-1 item W: the end of the slide arms OK (and focuses it); nothing is sent yet.
    expect(dialogOpen()).toBe(true);
    expect(ok().disabled).toBe(false);
    expect(document.activeElement).toBe(ok());
    expect(settingPosts()).toEqual([]);
    ok().click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([
      { path: '/api/setting', body: { key: 'secretScan.enabled', value: 'off', confirm: 'weaken' } },
    ]);
  });

  // SU-1 item W (owner 05.12): one red danger dialog for every weakening on the board.
  it('W: the danger dialog has the red header, the plain title, protects, from -> to and how to undo it', async () => {
    await openWarning();
    expect(dialog().classList.contains('weaken')).toBe(true);
    expect(dialog().querySelector('.weaken-header h2')?.textContent).toBe('This lowers a safety guard');
    expect(dialog().querySelector('.weaken-name')?.textContent).toBe('Secret scan before push: off');
    const text = dialog().textContent ?? '';
    expect(text).toContain(RG.rowFor('secretScan.enabled').protects);
    expect(dialog().querySelector('.weaken-from-to')?.textContent).toBe('Secret scan before push: on -> off.');
    expect(text).toContain('How to undo it');
    expect(text).toContain('ravenseat settings set secretScan.enabled on');
    const h = handle();
    expect(h.getAttribute('aria-label')).toBeTruthy();
    expect((document.getElementById('weaken-ok') as HTMLButtonElement).disabled).toBe(true);
    // A drag let go before the end snaps back, and OK stays disabled.
    Object.defineProperty(h.parentElement!, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(h, 'offsetWidth', { configurable: true, value: 40 });
    pointer(h, 'pointerdown', 0);
    pointer(h, 'pointermove', 150);
    expect(Number(h.getAttribute('aria-valuenow'))).toBeGreaterThan(40);
    pointer(h, 'pointerup', 150);
    expect(h.getAttribute('aria-valuenow')).toBe('0');
    expect((document.getElementById('weaken-ok') as HTMLButtonElement).disabled).toBe(true);
    // End completes the slide by keyboard; OK is then enabled but still has to be pressed. Escape still cancels.
    key(h, 'keydown', 'End');
    await flush();
    expect(h.getAttribute('aria-valuetext')).toBe('Confirmed');
    key(h, 'keyup', 'End');
    await flush();
    expect((document.getElementById('weaken-ok') as HTMLButtonElement).disabled).toBe(false);
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([]);
  });

  it('W: a change that weakens nothing gets no dialog', async () => {
    await redraw({ mode: 'full', secretScan: { enabled: false } });
    secretSwitch().click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(document.getElementById('weaken-ok')).toBeNull();
  });

  it('a change that weakens nothing is sent at once, without the dialog', async () => {
    await redraw({ mode: 'full', secretScan: { enabled: false } });
    secretSwitch().click(); // back on: stronger
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([{ path: '/api/setting', body: { key: 'secretScan.enabled', value: 'on' } }]);
  });

  it('switching auto-accept on opens the same dialog; Cancel leaves it off and saves nothing', async () => {
    await redraw({ mode: 'full' });
    const aa = document.getElementById('aa-enabled') as HTMLInputElement;
    expect(aa.checked).toBe(false);
    aa.click();
    await flush();
    expect(dialogOpen()).toBe(true);
    expect(aa.checked).toBe(false);
    expect(dialog().textContent).toContain('Auto-accept proposals');
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(aa.checked).toBe(false);
    expect(settingPosts()).toEqual([]);
  });

  it('owner decision 2026-11-12: choosing lite in the Mode row of a full project opens the dialog; Cancel sends nothing', async () => {
    await redraw({ mode: 'full' });
    const select = document.getElementById('reg-mode') as HTMLSelectElement;
    expect(select.value).toBe('full');
    select.value = 'lite';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(dialogOpen()).toBe(true);
    expect(select.value).toBe('full');
    expect(dialog().textContent).toContain('Mode');
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(settingPosts()).toEqual([]);
  });

  it('owner decision 2026-11-12: collect auto in the Cloud section opens the dialog on the server\'s 422; Cancel sends nothing more', async () => {
    // The Cloud section is drawn when the board switches are in the state and the cloud module is on.
    state.data = { ...state.data, boardSwitches: {}, features: { cloud: true }, cloudSettings: [{ key: 'collect', label: 'When a session has finished', kind: 'choice', choices: ['off', 'ask', 'auto'], value: 'ask', help: 'x' }] } as typeof state.data;
    state.version = 'v2';
    window.dispatchEvent(new Event('focus'));
    await flush();
    await redraw({ mode: 'full' });
    const select = document.getElementById('cloud-setting-collect') as HTMLSelectElement;
    expect(select).toBeTruthy();
    select.value = 'auto';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(dialogOpen()).toBe(true);
    expect(dialog().textContent).toContain('When a session has finished');
    // SU-1 fix round 1: the 422 path shows from -> to too (the server's fromText and toText).
    expect(dialog().querySelector('.weaken-from-to')?.textContent).toBe(`${RG.rowFor('cloud.collect').title}: ask -> auto.`);
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(dialogOpen()).toBe(false);
    const cloud = posts.filter((p) => p.body?.type === 'cloud-setting');
    expect(cloud).toEqual([{ path: '/api/action', body: { type: 'cloud-setting', key: 'collect', value: 'auto' } }]);
  });
});

// SU-1 item 8: a choice shows words, and sends and stores the registry's own value.
describe('SU-1 item 8: plain labels for choices', () => {
  it('Who pushes shows words; picking one sends the stored value, unchanged', async () => {
    await redraw({ mode: 'full' });
    const select = document.getElementById('reg-push-mode') as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['owner', 'Only when I say push'],
      ['threshold', 'Automatically when a batch is ready'],
    ]);
    // The weaker choice still opens the warning dialog first; Escape sends nothing.
    select.value = 'threshold';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(dialogOpen()).toBe(true);
    // SU-1 fix round 1: the dialog says it in the same words as the list; the raw value only in the undo command.
    expect(dialog().querySelector('.weaken-name')?.textContent).toBe('Who pushes: Automatically when a batch is ready');
    expect(dialog().querySelector('.weaken-from-to')?.textContent).toBe(
      'Who pushes: Only when I say push -> Automatically when a batch is ready.',
    );
    expect(dialog().textContent).toContain('ravenseat settings set push.mode owner');
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(settingPosts()).toEqual([]);
    // Back to the stronger one from threshold: sent at once with the stored value.
    await redraw({ mode: 'full', push: { mode: 'threshold' } });
    const again = document.getElementById('reg-push-mode') as HTMLSelectElement;
    again.value = 'owner';
    again.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(settingPosts()).toEqual([{ path: '/api/setting', body: { key: 'push.mode', value: 'owner' } }]);
  });

  it('Night run keeps its key and its on/off values; only the option words change', async () => {
    await redraw({ mode: 'full' });
    const select = document.getElementById('g-nightRun') as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['on', 'On: new tasks also start at night'],
      ['off', 'Off: pause new tasks in the night window'],
    ]);
  });
});

// SU-1 item 1 (US9): "what did I change, and how do I undo it?" on the board.
describe('SU-1 item 1: Show only what I changed, and Reset', () => {
  const toggle = () => document.getElementById('settings-changed-only') as HTMLInputElement;
  const label = () => panel().querySelector('label[for="settings-changed-only"]')?.textContent;
  const resetOf = (k: string) => row(k).querySelector('.registry-reset') as HTMLButtonElement | null;
  afterEach(() => {
    localStorage.removeItem('queue-board-settings-changed-only');
    tweak = (a: any) => a;
  });

  it('a default setup: (0), no changed line, and an unchanged row says its default once', async () => {
    await redraw({ mode: 'full' });
    expect(label()).toBe('Show only what I changed (0)');
    expect(toggle().checked).toBe(false);
    expect(panel().querySelector('.registry-changed-line')).toBeNull();
    const meta = [...row('maxFixRounds').querySelectorAll('.setting-meta')].map((p) => p.textContent).join(' ');
    expect(meta).toContain('default: ');
    expect(meta).not.toContain('now: ');
  });

  it('a changed row has the changed line with Reset, which sends the default through /api/setting at once', async () => {
    await redraw({ mode: 'full', push: { mode: 'threshold' }, maxFixRounds: 7 });
    expect(label()).toBe('Show only what I changed (2)');
    expect(row('push.mode').querySelector('.registry-changed-line')?.textContent).toBe('Changed from the default (owner).Reset');
    expect(row('secretScan.enabled').querySelector('.registry-changed-line')).toBeNull();
    resetOf('push.mode')!.click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(settingPosts()).toEqual([{ path: '/api/setting', body: { key: 'push.mode', value: 'owner' } }]);
  });

  it('a changed limit resets through its own path (/api/limit)', async () => {
    const before = posts.length;
    await redraw({ mode: 'full' });
    tweak = (a: any) => {
      for (const c of a.registry.categories)
        for (const r of c.rows) if (r.key === 'limits.maxConcurrent') Object.assign(r, { changed: true, resetText: '5' });
      return a;
    };
    await redraw({ mode: 'full' });
    resetOf('limits.maxConcurrent')!.click();
    await flush();
    expect(posts.slice(before).filter((p) => p.path === '/api/limit')).toEqual([{ path: '/api/limit', body: { name: 'maxConcurrent', val: '5' } }]);
  });

  it('a Reset whose value would weaken a guard opens the same warning dialog; Cancel sends nothing', async () => {
    tweak = (a: any) => {
      for (const c of a.registry.categories) for (const r of c.rows) if (r.key === 'push.mode') r.confirmFor = ['owner'];
      return a;
    };
    await redraw({ mode: 'full', push: { mode: 'threshold' } });
    resetOf('push.mode')!.click();
    await flush();
    expect(dialogOpen()).toBe(true);
    key(dialog(), 'keydown', 'Escape');
    await flush();
    expect(settingPosts()).toEqual([]);
  });

  it('the switch shows only the changed rows of every tab in one list, is remembered, and a link to a hidden row turns it off', async () => {
    await redraw({ mode: 'full', push: { mode: 'threshold' }, maxFixRounds: 7 });
    toggle().click();
    await flush();
    expect(localStorage.getItem('queue-board-settings-changed-only')).toBe('1');
    expect(panel().querySelector('[role="tablist"]')).toBeNull();
    expect(row('push.mode')).not.toBeNull();
    expect(row('maxFixRounds')).not.toBeNull();
    expect(row('secretScan.enabled')).toBeNull();
    // The rows are not folded away in this list.
    expect(row('maxFixRounds').closest('details')).toBeNull();
    await redraw({ mode: 'full', push: { mode: 'threshold' }, maxFixRounds: 7 });
    expect(toggle().checked).toBe(true);
    expect(panel().querySelector('[role="tablist"]')).toBeNull();
    // Nothing changed: one plain line.
    await redraw({ mode: 'full' });
    expect(document.getElementById('settings-changed-list')?.textContent).toBe('Nothing differs from the default.');
    // A link to an unchanged setting ("Has effect only when" on a changed row) draws the tabs again and focuses it.
    await redraw({ mode: 'full', gates: { fixWithoutTestWarning: false } });
    (row('gates.fixWithoutTestWarning').querySelector('.registry-requires a') as HTMLAnchorElement).click();
    await flush();
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
    expect(row('gates.redOnBase').contains(document.activeElement)).toBe(true);
    expect(localStorage.getItem('queue-board-settings-changed-only')).toBe('0');
  });

  // SU-1 fix round 1: a row with its own section links there; a Reset that removes its row moves focus on, not to body.
  it('a changed row with its own section links to that section, which turns the list off and focuses it', async () => {
    localStorage.setItem('queue-board-settings-changed-only', '1');
    tweak = (a: any) => {
      for (const c of a.registry.categories) for (const r of c.rows) if (r.key === 'checksPanel.mode') r.changed = true;
      return a;
    };
    await redraw({ mode: 'full' });
    const link = row('checksPanel.mode').querySelector('a') as HTMLAnchorElement;
    expect(link.textContent).toBe('Checks');
    link.click();
    await flush();
    expect(localStorage.getItem('queue-board-settings-changed-only')).toBe('0');
    expect(panel().querySelector('[role="tablist"]')).not.toBeNull();
    expect(document.getElementById('checks-panel')?.contains(document.activeElement)).toBe(true);
  });

  it('a Reset in the list focuses the next Reset, and the switch when the list is empty', async () => {
    localStorage.setItem('queue-board-settings-changed-only', '1');
    await redraw({ mode: 'full', push: { mode: 'threshold' }, maxFixRounds: 7 });
    // The server writes the default; the list drawn after the Reset no longer has the row.
    config = KK.merge(KK.STANDARD, { mode: 'full', maxFixRounds: 7 });
    resetOf('push.mode')!.click();
    await flush();
    expect(row('push.mode')).toBeNull();
    expect(document.activeElement).toBe(resetOf('maxFixRounds'));
    config = KK.merge(KK.STANDARD, { mode: 'full' });
    resetOf('maxFixRounds')!.click();
    await flush();
    expect(document.getElementById('settings-changed-list')?.textContent).toBe('Nothing differs from the default.');
    expect(document.activeElement).toBe(toggle());
  });
});
