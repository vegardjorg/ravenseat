/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiSettings.test.ts: board UI tests in one jsdom window: the board's settings panel, its helper agents, help and
// guards, the update banner and the board's words.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardSettingsTabs', () => {
  // =============================================================
  // queueBoardSettingsTabs.test.ts: Settings in logical tabs (board step B8, UX review 2.10: Settings were 8 292 px tall
  // with 29 sections under two tabs in full mode).
  //
  // What the tests prove:
  //   1. Settings are a real tab list (role tablist/tab/tabpanel, one tab stop, aria-controls, arrow keys, Home and End)
  //      with six tabs built on the settings registry's seventeen categories; every category sits in exactly one tab, and
  //      "Cost and speed" holds the queue limits and machine load (SU-2 regrouped the tabs by goal, same ids).
  //   2. The chosen tab is remembered in this browser; an old value ("general"), a value that is no tab and a storage that
  //      throws all give the first tab, and the page still draws.
  //   3. "Logo and mascot" is the very last thing in Settings: the end of the last tab, and last while loading.
  //   4. Each setting is in one place with its real control: no row only says "Changed in ...", no key is drawn twice, and
  //      the own sections (Guidance, Checks, Columns, Cloud, Auto-accept) sit in the tab of their category.
  //   5. The way in to one setting switches to its tab first and still focuses the control: "Turn it off in Settings" in
  //      the Checks view, a link in the weakened banner (a registry row and an own section) and a "Has effect only when"
  //      link. Lite and full mode still fold the Advanced rows and the full-only rows inside each tab.
  // The whole board runs in jsdom with a mock server (no network); the answers are built by the server's own functions.
  // =============================================================
  beforeAll(() => resetBoardWindow());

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

  /** The tabs and the categories each one holds, in order (the owner's B8 grouping). */
  const TABS: [string, string, string[]][] = [
    ['queue', 'Cost and speed', ['limits', 'load']],
    ['checks', 'Checks', ['gates', 'tests', 'learning']],
    ['guards', 'Safety', ['files', 'guards', 'permissions', 'private', 'history']],
    ['helpers', 'Agents and review', ['review', 'scope']],
    ['project', 'Git and push', ['project', 'push']],
    ['board', 'Chat and board', ['board', 'plans', 'cloud']],
  ];

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    return { created: iso, limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  let config = KK.merge(KK.STANDARD, { mode: 'full' });
  /** While true, /api/settings never answers (the loading state stays). */
  let hold = false;
  const state = {
    version: 'v1',
    data: {
      ...T.board(makeQueue()),
      gitError: null,
      logo: false,
      checksPanel: true,
      boardSwitches: {},
      features: { cloud: true },
      cloudSettings: [{ key: 'collect', label: 'When a session has finished', kind: 'choice', choices: ['off', 'ask', 'auto'], value: 'ask', help: 'x' }],
    },
  };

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
      checksPanel: true,
      guidance: 'guided',
      autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
    };
  }

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const panel = () => $('panel');
  const tab = (id: string) => $(`settings-tab-${id}`) as HTMLButtonElement;
  const pane = (id: string) => $(`settings-panel-${id}`);
  const selected = () => panel().querySelector('[role="tab"][aria-selected="true"]')?.id.replace('settings-tab-', '');
  const paneOf = (el: Element | null) => el?.closest('[role="tabpanel"]')?.id.replace('settings-panel-', '');
  const press = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  async function closeSettings() {
    (panel().querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement | null)?.click();
    await flush();
  }
  async function reopen(o: object = { mode: 'full' }) {
    config = KK.merge(KK.STANDARD, o);
    await closeSettings();
    $('settings').click();
    await flush();
  }

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        // A small stand-in for mascot.js, so the gear draws its "Logo and mascot" section.
        w.QueueMascotView = {
          MODE_OPTIONS: [
            { val: 'chatty', text: 'Chatty' },
            { val: 'off', text: 'Off' },
          ],
          mode: () => 'chatty',
          locked: () => false,
          isHidden: () => false,
          setMode() {},
          newState() {},
        };
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
          if (filePath.startsWith('/api/settings')) {
            if (hold) return new Promise(() => {});
            return { ok: true, status: 200, json: async () => settingsAnswer() };
          }
          if (filePath.startsWith('/api/checks'))
            return { ok: true, status: 200, json: async () => ({ report: { found: { kinds: [], ci: [] }, suggestions: [], categories: [] } }) };
          if (filePath.startsWith('/api/state'))
            return {
              ok: true,
              status: 200,
              json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
            };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  beforeEach(async () => {
    hold = false;
    localStorage.removeItem('queue-board-settings-tab');
    await reopen();
  });

  describe('1. a real tab list with six logical tabs', () => {
    it('has the six tabs in order, one tab stop, each controlling its panel, only the chosen one shown', () => {
      const list = panel().querySelector('[role="tablist"]') as HTMLElement;
      expect(list.getAttribute('aria-label')).toBe('Settings');
      const tabs = [...list.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
      expect(tabs.map((x) => x.textContent)).toEqual(TABS.map((x) => x[1]));
      expect(tabs.map((x) => x.id)).toEqual(TABS.map((x) => `settings-tab-${x[0]}`));
      expect(selected()).toBe('queue');
      expect(tabs.filter((x) => x.tabIndex === 0)).toEqual([tab('queue')]);
      for (const [id] of TABS) {
        expect(tab(id).getAttribute('aria-controls')).toBe(`settings-panel-${id}`);
        expect(pane(id).getAttribute('role')).toBe('tabpanel');
        expect(pane(id).getAttribute('aria-labelledby')).toBe(`settings-tab-${id}`);
        expect(pane(id).hidden).toBe(id !== 'queue');
      }
    });

    it('every one of the seventeen categories is in exactly one tab, the one the grouping says', () => {
      expect(RG.CATEGORIES).toHaveLength(17);
      const all = TABS.flatMap((x) => x[2]);
      expect([...all].sort()).toEqual(RG.CATEGORIES.map((c: { id: string }) => c.id).sort());
      for (const [id, , cats] of TABS)
        for (const c of cats) {
          const drawn = panel().querySelectorAll(`[data-category="${c}"]`);
          // Cloud's rows all live in the Cloud section (its real switches), so the category itself may not be drawn.
          if (c === 'cloud' && drawn.length === 0) continue;
          expect(drawn.length, c).toBe(1);
          expect(paneOf(drawn[0]), c).toBe(id);
        }
      // The Cloud section with its real switches is in the Board tab.
      expect(paneOf($('cloud-module'))).toBe('board');
      // "Cost and speed" holds the queue's limits and the machine load.
      expect(paneOf(panel().querySelector('[data-key="limits.maxConcurrent"]'))).toBe('queue');
      expect(paneOf(panel().querySelector('[data-category="load"]'))).toBe('queue');
    });

    it('ArrowRight, ArrowLeft, Home and End move between the tabs, select them and keep focus on the tab', async () => {
      tab('queue').focus();
      press(tab('queue'), 'ArrowRight');
      await flush();
      expect(selected()).toBe('checks');
      expect(document.activeElement).toBe(tab('checks'));
      expect(pane('checks').hidden).toBe(false);
      expect(pane('queue').hidden).toBe(true);
      expect(tab('checks').tabIndex).toBe(0);
      expect(tab('queue').tabIndex).toBe(-1);
      press(tab('checks'), 'End');
      await flush();
      expect(selected()).toBe('board');
      expect(document.activeElement).toBe(tab('board'));
      press(tab('board'), 'ArrowRight');
      await flush();
      expect(selected()).toBe('queue');
      press(tab('queue'), 'ArrowLeft');
      await flush();
      expect(selected()).toBe('board');
      press(tab('board'), 'Home');
      await flush();
      expect(selected()).toBe('queue');
      expect(document.activeElement).toBe(tab('queue'));
    });

    it('a click selects a tab too', async () => {
      tab('guards').click();
      await flush();
      expect(selected()).toBe('guards');
      expect(pane('guards').hidden).toBe(false);
    });
  });

  describe('2. the chosen tab is remembered in this browser, and the page works without it', () => {
    it('is saved and opens again on that tab', async () => {
      tab('project').click();
      await flush();
      expect(localStorage.getItem('queue-board-settings-tab')).toBe('project');
      await reopen();
      expect(selected()).toBe('project');
    });

    it('an old value (general), a value that is no tab, or a storage that throws gives the first tab', async () => {
      for (const v of ['general', 'nonsense']) {
        localStorage.setItem('queue-board-settings-tab', v);
        await reopen();
        expect(selected(), v).toBe('queue');
      }
      // The old "Helper agents" tab keeps its id, so a viewer who had it open lands on Agents.
      localStorage.setItem('queue-board-settings-tab', 'helpers');
      await reopen();
      expect(selected()).toBe('helpers');
      const proto = Object.getPrototypeOf(localStorage);
      const get = proto.getItem;
      const set = proto.setItem;
      proto.getItem = () => {
        throw new Error('blocked');
      };
      proto.setItem = () => {
        throw new Error('blocked');
      };
      try {
        await reopen();
        expect(selected()).toBe('queue');
        tab('board').click();
        await flush();
        expect(selected()).toBe('board');
      } finally {
        proto.getItem = get;
        proto.setItem = set;
      }
    });
  });

  describe('3. "Logo and mascot" is the very last thing in Settings', () => {
    it('ends the last tab (Board), after the Cloud section', () => {
      const last = pane(TABS.at(-1)![0]);
      const mascot = last.lastElementChild as HTMLElement;
      expect(mascot.querySelector('legend')?.textContent).toBe('Logo and mascot');
      // The tabs sit in one body (SU-2: a search redraws only that), which is the last thing in the panel.
      expect($('settings-body').lastElementChild).toBe(last);
      expect(panel().lastElementChild).toBe($('settings-body'));
    });

    it('is last while the settings are still loading, too', async () => {
      hold = true;
      await closeSettings();
      $('settings').click();
      await flush();
      const legend = (panel().lastElementChild as HTMLElement).querySelector('legend');
      expect(legend?.textContent).toBe('Logo and mascot');
      hold = false;
    });
  });

  describe('4. each setting is in one place, with its real control', () => {
    it('no row only says "Changed in ...", and no key is drawn twice', () => {
      expect(panel().textContent).not.toMatch(/Changed in /);
      const keys = [...panel().querySelectorAll('[data-key]')].map((x) => x.getAttribute('data-key'));
      expect(keys.length).toBeGreaterThan(100);
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of ['guidance', 'board.mascot', 'board.blockedColumn', 'checksPanel.mode', 'features.cloud', 'helpers'])
        expect(panel().querySelector(`[data-key="${k}"]`), k).toBeNull();
      // A module with its own registry row (a real switch) is not listed again under "Modules (read only)".
      expect(panel().querySelector('[data-key="features.focus"]')).not.toBeNull();
      expect($('setting-modules')).toBeNull();
    });

    it('the own sections sit in the tab of their category', () => {
      expect(paneOf($('guidance-quiet'))).toBe('board');
      expect(paneOf($('board-blocked-column'))).toBe('board');
      expect(paneOf($('checks-panel'))).toBe('checks');
      // Auto-accept sits with its registry rows (category limits), in Cost and speed.
      expect(paneOf($('aa-enabled'))).toBe('queue');
      expect(paneOf($('setting-helpers'))).toBe('helpers');
      expect(paneOf($('cloud-setting-collect'))).toBe('board');
      // Cloud is one section with one heading: the category's rows without a switch there (the hidden paths) sit in it.
      const cloud = [...pane('board').querySelectorAll('h3')].filter((h) => h.textContent === 'Cloud');
      expect(cloud).toHaveLength(1);
      expect(cloud[0].closest('[data-category="cloud"]')?.querySelector('[data-key="cloudHidden"]')).not.toBeNull();
      // Undo is a safety net: with History and storage in Safety (SU-2).
      expect(paneOf($('setting-undo'))).toBe('guards');
      // The theme is in the Chat and board tab; Help stays above the tabs, reachable from every tab.
      expect(paneOf(panel().querySelector('.theme-option input[name="theme-option"]'))).toBe('board');
      expect(paneOf($('setting-help'))).toBeUndefined();
    });

    it('full mode folds the Advanced rows inside the tab; lite folds the full-only rows', async () => {
      const adv = pane('queue').querySelector('[data-category="limits"] details[data-fold="advanced"]') as HTMLDetailsElement;
      expect(adv).not.toBeNull();
      expect(adv.open).toBe(false);
      expect(panel().textContent).toContain('Mode: full.');
      await reopen({ mode: 'lite' });
      expect(panel().textContent).toContain('Mode: lite.');
      expect(pane('queue').querySelector('[data-category="limits"] details[data-fold="fullonly"]')).not.toBeNull();
      // The mode line sits above the tabs, so it is seen from every tab.
      expect(paneOf(panel().querySelector('.settings-mode'))).toBeUndefined();
    });
  });

  describe('5. a way in to one setting switches to its tab first and focuses the control', () => {
    it('"Turn it off in Settings" in the Checks view opens the Checks tab on the switch', async () => {
      localStorage.setItem('queue-board-settings-tab', 'project');
      await closeSettings();
      $('show-checks').click();
      await flush();
      const line = document.querySelector('.checks-view .checks-off-hint button') as HTMLButtonElement;
      expect(line).not.toBeNull();
      line.click();
      await flush();
      expect(selected()).toBe('checks');
      expect(pane('checks').hidden).toBe(false);
      expect(document.activeElement).toBe($('checks-panel'));
    });

    it('a link in the weakened banner switches to the row\'s tab and focuses its control', async () => {
      await reopen({ mode: 'full', secretScan: { enabled: false } });
      expect(selected()).toBe('queue');
      const banner = $('settings-weakened');
      // The banner is above the tabs, so it is seen from every tab.
      expect(paneOf(banner)).toBeUndefined();
      const link = [...banner.querySelectorAll('a')].find((a) => a.textContent === RG.rowFor('secretScan.enabled').title) as HTMLAnchorElement;
      link.click();
      await flush();
      expect(selected()).toBe('guards');
      // secretScan.enabled is an Advanced row: its closed fold is opened so the switch can take focus.
      expect(($('reg-secretScan-enabled').closest('details') as HTMLDetailsElement).open).toBe(true);
      expect(document.activeElement).toBe($('reg-secretScan-enabled'));
      expect(location.hash).not.toContain('setting');
    });

    it('a weakened setting with its own section links to that section\'s control', async () => {
      await reopen({ mode: 'full', proposals: { autoAccept: { enabled: true } } });
      const banner = $('settings-weakened');
      const link = [...banner.querySelectorAll('a')].find((a) => a.textContent === RG.rowFor('proposals.autoAccept.enabled').title) as HTMLAnchorElement;
      expect(link).toBeTruthy();
      tab('board').click();
      await flush();
      link.click();
      await flush();
      expect(selected()).toBe('queue');
      expect(document.activeElement).toBe($('aa-enabled'));
    });

    it('a "Has effect only when" link opens the fold its row is in and focuses the control', async () => {
      tab('checks').click();
      await flush();
      const needs = panel().querySelector('[data-key="gates.fixWithoutTestWarning"] .registry-requires a') as HTMLAnchorElement;
      expect(needs.getAttribute('href')).toBe('#setting-row-gates-redOnBase');
      needs.click();
      await flush();
      expect(selected()).toBe('checks');
      // gates.redOnBase is edited in queue.config.json (no control on the board), so its row takes focus itself, without
      // becoming a tab stop; the Advanced fold it sits in is opened.
      const parent = $('setting-row-gates-redOnBase');
      expect(document.activeElement).toBe(parent);
      expect(parent.tabIndex).toBe(-1);
      expect((parent.closest('details') as HTMLDetailsElement).open).toBe(true);
    });
  });
});

describe('queueBoardHelpers', () => {
  // =============================================================
  // queueBoardHelpers.test.ts: the "Helper agents" section in the board's settings (board.js). The settings have six real
  // tabs with the arrow keys (B8, all of them in queueBoardSettingsTabs.test.ts); the Agents tab (id helpers, the old
  // Helper agents tab) has the section with one row per helper with what it does, when it
  // runs, a real checkbox with role switch and a label, and the measurement ("No runs yet" when empty). Flipping the
  // switch posts { name, enabled } to /api/helper (the server turns it into `ravenseat helpers on|off`), and a refused write puts
  // the switch back and shows the message. The whole board runs in jsdom with a mock server (no network).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        {
          id: 'A-1',
          title: 'x',
          class: 'U',
          status: 'done',
          done: iso,
          cost: {
            usd: 4,
            agents: [
              { agent: 'a', type: 'track', usd: 3 },
              { agent: 'b', type: 'reviewer-challenger', usd: 1, minutes: 5, tokens: 250_000, findings: { H: 0, M: 1, L: 1 } },
            ],
          },
        },
      ],
      projects: {},
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  const config = KK.merge(KK.STANDARD, {});
  // Two custom helpers (ravenseat helpers add): db-check approved for the file as it is now, new-check never reviewed.
  const SHA = 'ab'.repeat(32);
  const custom = (name: string, o: object = {}) => ({
    source: 'custom',
    path: `.claude/agents/${name}.md`,
    sha256: SHA,
    added_at: '2026-10-30T10:00:00.000Z',
    labels: ['db'],
    enabled: false,
    scan: { level: 'yellow', red: 0, yellow: 1, sha256: SHA, at: '2026-10-30T10:00:00.000Z' },
    ...o,
  });
  let switches: Record<string, object> = {
    'db-check': custom('db-check', { approved_sha256: SHA, approved_path: '.claude/agents/db-check.md', approved_by: 'owner', approved_at: '2026-10-30T11:00:00.000Z' }),
    'new-check': custom('new-check', { scan: { level: 'red', red: 2, yellow: 0, sha256: SHA, at: '2026-10-30T10:00:00.000Z' } }),
  };
  const hashes = { 'db-check': SHA, 'new-check': SHA };
  let refuse = false;
  const posts: { path: string; body: any }[] = [];
  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false, update: null } };

  function settingsAnswer() {
    return {
      ok: true,
      field: [],
      usageToday: 0,
      night: { active: false },
      setup: { rules: [], rulesSource: 'docs/orchestration.md' },
      helpers: H.helperRows(config, { ...makeQueue(), helpers: switches }, { hashes }),
    };
  }

  const panel = () => document.getElementById('panel') as HTMLElement;
  const tab = (id: string) => document.getElementById(`settings-tab-${id}`) as HTMLButtonElement;
  const box = (name: string) => document.getElementById(`helper-${name}`) as HTMLInputElement;

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') {
            const body = JSON.parse(init.body ?? '{}');
            posts.push({ path: filePath, body });
            if (filePath === '/api/helper') {
              if (refuse) return { ok: false, status: 409, json: async () => ({ ok: false, message: 'the queue is locked' }) };
              switches = { ...switches, [body.name]: { ...(switches[body.name] ?? {}), enabled: body.enabled } };
              return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
            }
            if (filePath === '/api/helper-add') {
              if (!String(body.path).endsWith('.md'))
                return { ok: false, status: 400, json: async () => ({ ok: false, message: 'the agent file must be a .md file' }) };
              switches = { ...switches, [body.name || 'added']: custom(body.name || 'added') };
              return { ok: true, status: 200, json: async () => ({ ok: true, message: 'Added', info: [] }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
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
      },
    });
    await flush();
    (document.getElementById('settings') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('the settings tabs', () => {
    it('are real tabs: Cost and speed selected first, one tab stop, Agents and review controls the panel with the helpers', () => {
      const list = panel().querySelector('[role="tablist"]') as HTMLElement;
      expect(list.getAttribute('aria-label')).toBe('Settings');
      expect([...list.querySelectorAll('[role="tab"]')].map((x) => x.textContent)).toContain('Agents and review');
      expect(tab('queue').getAttribute('aria-selected')).toBe('true');
      expect(tab('queue').tabIndex).toBe(0);
      expect(tab('helpers').tabIndex).toBe(-1);
      expect(tab('helpers').getAttribute('aria-controls')).toBe('settings-panel-helpers');
      expect(document.getElementById('settings-panel-helpers')?.getAttribute('role')).toBe('tabpanel');
      expect(document.getElementById('settings-panel-helpers')?.hidden).toBe(true);
    });

    it('the arrow keys reach Agents, select it and keep focus on the tab; the choice is remembered', async () => {
      tab('queue').focus();
      tab('queue').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await flush();
      tab('checks').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await flush();
      tab('guards').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await flush();
      expect(document.getElementById('settings-panel-helpers')?.hidden).toBe(false);
      expect(tab('helpers').getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tab('helpers'));
      expect(document.getElementById('settings-panel-helpers')?.getAttribute('aria-labelledby')).toBe(
        'settings-tab-helpers',
      );
      expect(localStorage.getItem('queue-board-settings-tab')).toBe('helpers');
    });
  });

  describe('the Helper agents tab', () => {
    it('has one row per helper with what it does, when it runs, a labelled switch and the measurement', () => {
      const rows = [...panel().querySelectorAll('.helper-row')] as HTMLElement[];
      expect(rows.map((r) => r.dataset.helper)).toEqual([
        'reviewer-challenger',
        'reviewer-design',
        'reviewer-tests',
        'reviewer-gap',
        'reviewer-docs',
        'reviewer-light',
        'triage',
        'db-check',
        'new-check',
      ]);
      const b = box('reviewer-challenger');
      expect(b.type).toBe('checkbox');
      expect(b.getAttribute('role')).toBe('switch');
      expect(b.checked).toBe(true);
      expect(box('reviewer-tests').checked).toBe(false);
      const label = panel().querySelector('label[for="helper-reviewer-challenger"]') as HTMLLabelElement;
      expect(label.textContent).toContain('Challenger');
      expect(label.textContent).toContain('reviewer-challenger');
      // The description, the condition and the measurement describe the switch.
      const described = (b.getAttribute('aria-describedby') ?? '').split(' ');
      const texts = described.map((id) => document.getElementById(id)?.textContent ?? '');
      expect(texts[0]).toMatch(/prove the delivery wrong/);
      expect(texts[1]).toBe('When: class U or label bug.');
      expect(texts[2]).toContain('1 on 1 task(s)');
      expect(texts[2]).toContain('H=0 M=1 L=1');
    });

    it('a helper without runs says "No runs yet"', () => {
      expect(document.getElementById('helper-reviewer-docs-measure')?.textContent).toBe('No runs yet');
    });

    it('flipping a switch posts { name, enabled } to /api/helper and redraws from the server', async () => {
      const b = box('reviewer-tests');
      b.checked = true;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      expect(posts.at(-1)).toEqual({ path: '/api/helper', body: { name: 'reviewer-tests', enabled: true } });
      expect(box('reviewer-tests').checked).toBe(true);
      expect(box('reviewer-tests').disabled).toBe(false);
    });

    it('a refused write puts the switch back and shows the message by the row', async () => {
      refuse = true;
      const b = box('reviewer-design');
      b.checked = false;
      b.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      refuse = false;
      expect(b.checked).toBe(true);
      const err = b.closest('.helper-row')?.querySelector('.setting-error') as HTMLElement;
      expect(err.hidden).toBe(false);
      expect(err.getAttribute('role')).toBe('alert');
      expect(err.textContent).toBe('the queue is locked');
    });
  });

  describe('custom helpers in the tab', () => {
    const row = (name: string) => panel().querySelector(`.helper-row[data-helper="${name}"]`) as HTMLElement;

    it('an approved custom helper: custom, scan and Approved badges, who approved it, and a working switch', () => {
      const r = row('db-check');
      const badges = [...r.querySelectorAll('.helper-badges .badge')].map((b) => b.textContent);
      expect(badges).toEqual(['custom', 'Scan: yellow', 'Approved']);
      expect(r.querySelector('.helper-review')?.getAttribute('data-review')).toBe('approved');
      expect(box('db-check').disabled).toBe(false);
      expect(document.getElementById('helper-db-check-review')?.textContent).toMatch(/^Approved by owner on \d{4}-\d{2}-\d{2} \d{2}:\d{2}\./);
      expect(box('db-check').getAttribute('aria-describedby')).toContain('helper-db-check-review');
    });

    it('a custom helper that needs review: off, the switch disabled with the reason, Needs review and the red scan', () => {
      const r = row('new-check');
      const b = box('new-check');
      expect(b.checked).toBe(false);
      expect(b.disabled).toBe(true);
      expect(r.classList.contains('helper-locked')).toBe(true);
      const badges = [...r.querySelectorAll('.helper-badges .badge')].map((x) => x.textContent);
      expect(badges).toEqual(['custom', 'Scan: red', 'Needs review']);
      const why = document.getElementById('helper-new-check-review')?.textContent ?? '';
      expect(why).toContain('Not approved yet.');
      expect(why).toContain('review the helper agent new-check');
      expect(why).toContain('never done from the board');
      // The reason describes the switch, so a screen reader hears why it is disabled.
      expect(b.getAttribute('aria-describedby')?.split(' ')).toContain('helper-new-check-review');
    });

    it('a file changed since approval: Changed since approval, the switch off and disabled', async () => {
      switches = { ...switches, 'db-check': { ...(switches['db-check'] as object), enabled: true } };
      (hashes as Record<string, string>)['db-check'] = 'cd'.repeat(32);
      // Open the settings again: the rows are fetched from the server (the tab is remembered). The gear toggles
      // (QA-1a), so the first click closes the open Settings and the second opens them fresh.
      (document.getElementById('settings') as HTMLButtonElement).click();
      await flush();
      (document.getElementById('settings') as HTMLButtonElement).click();
      await flush();
      const r = row('db-check');
      expect(r.querySelector('.helper-review')?.textContent).toBe('Changed since approval');
      expect(r.querySelector('.helper-scan')?.textContent).toBe('Scan: yellow (older file)');
      expect(box('db-check').checked).toBe(false);
      expect(box('db-check').disabled).toBe(true);
      expect(document.getElementById('helper-db-check-review')?.textContent).toContain('for an earlier version of the file');
    });

    it('there is no approve control anywhere in the tab', () => {
      const text = [...panel().querySelectorAll('button')].map((b) => b.textContent ?? '');
      expect(text.some((t) => /approve/i.test(t))).toBe(false);
    });

    it('Add helper posts the pasted path (and name) to /api/helper-add and redraws with the new row', async () => {
      const file = document.getElementById('helper-add-path') as HTMLInputElement;
      const name = document.getElementById('helper-add-name') as HTMLInputElement;
      expect(document.querySelector('label[for="helper-add-path"]')?.textContent).toBe('Path to the agent file');
      file.value = '  C:\\agents\\lint-check.md ';
      name.value = 'lint-check';
      (document.getElementById('helper-add') as HTMLButtonElement).click();
      await flush();
      expect(posts.at(-1)).toEqual({ path: '/api/helper-add', body: { path: 'C:\\agents\\lint-check.md', name: 'lint-check' } });
      expect(row('lint-check')).toBeTruthy();
      expect(box('lint-check').disabled).toBe(true);
    });

    it('a refused add shows the message by the field', async () => {
      const file = document.getElementById('helper-add-path') as HTMLInputElement;
      file.value = 'notes.txt';
      (document.getElementById('helper-add') as HTMLButtonElement).click();
      await flush();
      const err = document.getElementById('helper-add-error') as HTMLElement;
      expect(err.hidden).toBe(false);
      expect(err.getAttribute('role')).toBe('alert');
      expect(err.textContent).toBe('the agent file must be a .md file');
    });
  });
});

describe('queueBoardHelpPanel', () => {
  // =============================================================
  // queueBoardHelpPanel.test.ts: the "How to use the board" help (board steps B9 and B30, UX review H1: the help was a
  // wall of 13 sections that started with the most advanced one, with no contents and no way in from the rooms).
  //
  // What the tests prove:
  //   1. B9: help opened from Settings has "Back to menu", which goes back to Settings with focus on the button that
  //      opened the help. Opened from anywhere else there is no Back to menu, and Esc and Close still return focus.
  //   2. B30: a contents list sits at the top. Each entry jumps to its section and moves focus to the section heading,
  //      and the board's hash (where the key lives) is never touched.
  //   3. B30: the sections come in the order of use: what the board shows, Waiting on you and Decisions, picking and
  //      running work first; Areas is the last section before the legend.
  //   4. B30: each room's own header has a small "?" ("Help for <room>") that opens the help at that room's section,
  //      with focus on its heading; closing the help puts focus back on the "?".
  // The whole board runs in jsdom with a mock server (no network); the state is built by the server's own function.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    return {
      created: iso,
      limits: {},
      tasks: [{ id: 'EX-1', title: 'A task', status: 'waiting', class: 'K', project: 'ex', estimate_min: 30, registered: iso }],
      projects: { ex: { title: 'Example' } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  const state = {
    version: 'v1',
    data: { ...T.board(makeQueue()), gitError: null, logo: false, checksPanel: true, boardSwitches: {}, features: {} },
  };

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const panel = () => $('panel');
  const press = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const helpOpen = () => !panel().hidden && $('panel-title')?.textContent === 'How to use the board';
  const sectionIds = () => [...panel().querySelectorAll('section.help-del')].map((s) => s.id);
  const button = (root: ParentNode, text: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

  async function closeAll() {
    (panel().querySelector('.panel-header button[aria-label="Close"]') as HTMLButtonElement | null)?.click();
    await flush();
  }
  async function room(tabId: string) {
    $(tabId).click();
    await flush();
  }

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', '../lib/queueDecisions.js', 'board/'],
      skip: ['matchMedia'],
      before() {
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        w.QueueMascotView = {
          MODE_OPTIONS: [{ val: 'chatty', text: 'Chatty' }],
          mode: () => 'chatty',
          locked: () => false,
          isHidden: () => false,
          setMode() {},
          newState() {},
        };
        w.fetch = async (filePath: string, init?: { method?: string }) => {
          if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
          // Settings and statistics never answer: the parts that need no server are drawn, which is all these tests read.
          if (filePath.startsWith('/api/settings') || filePath.startsWith('/api/statistics')) return new Promise(() => {});
          if (filePath.startsWith('/api/checks'))
            return { ok: true, status: 200, json: async () => ({ report: { found: { kinds: [], ci: [] }, suggestions: [], categories: [] } }) };
          if (filePath.startsWith('/api/state'))
            return {
              ok: true,
              status: 200,
              json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
            };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  beforeEach(async () => {
    await closeAll();
    await room('room-queue');
    await room('show-flat');
  });

  /** Opens Settings from the gear and the help from its "How to use the board" button. */
  async function helpFromSettings() {
    $('settings').click();
    await flush();
    button(panel(), 'How to use the board')!.click();
    await flush();
  }

  describe('1. B9: Back to menu', () => {
    it('help opened from Settings goes back to Settings with focus on the button that opened it', async () => {
      await helpFromSettings();
      expect(helpOpen()).toBe(true);
      const back = button(panel(), 'Back to menu');
      expect(back).toBeDefined();
      // It sits in the panel header, before the contents, so it is near the start of the tab order.
      expect(back!.closest('.panel-header')).not.toBeNull();
      back!.click();
      await flush();
      expect($('panel-title').textContent).toBe('Settings');
      expect(document.activeElement?.textContent?.trim()).toBe('How to use the board');
      expect(panel().contains(document.activeElement)).toBe(true);
    });

    it('Esc from help opened in Settings closes the panel and focus goes back to the gear', async () => {
      $('settings').focus();
      await helpFromSettings();
      press(panel(), 'Escape');
      await flush();
      expect(panel().hidden).toBe(true);
      expect(document.activeElement).toBe($('settings'));
    });

    it('help opened from a room has no Back to menu (the gear did not open it)', async () => {
      await room('show-decisions');
      (document.querySelector('[aria-label="Help for Decisions"]') as HTMLButtonElement).click();
      await flush();
      expect(helpOpen()).toBe(true);
      expect(button(panel(), 'Back to menu')).toBeUndefined();
    });
  });

  describe('2. B30: the contents list', () => {
    it('sits right under the header and links every section and the legend, in order', async () => {
      await helpFromSettings();
      const nav = panel().querySelector('nav[aria-label="Contents"]') as HTMLElement;
      expect(nav).not.toBeNull();
      expect(nav.previousElementSibling?.classList.contains('panel-header')).toBe(true);
      const links = [...nav.querySelectorAll('a')];
      expect(links.map((a) => a.getAttribute('href'))).toEqual([...sectionIds(), 'help-legend'].map((id) => `#${id}`));
      for (const a of links) expect(a.textContent?.trim().length).toBeGreaterThan(0);
    });

    it('a link moves focus to its section heading and leaves the hash alone', async () => {
      await helpFromSettings();
      const before = location.hash;
      const link = panel().querySelector('nav[aria-label="Contents"] a[href="#help-keyboard"]') as HTMLAnchorElement;
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(click);
      await flush();
      expect(click.defaultPrevented).toBe(true);
      expect(location.hash).toBe(before);
      const heading = $('help-keyboard').querySelector('h3') as HTMLElement;
      expect(document.activeElement).toBe(heading);
      // The heading takes focus without becoming a tab stop.
      expect(heading.tabIndex).toBe(-1);
      expect($('help-keyboard').getAttribute('aria-labelledby')).toBe(heading.id);
    });
  });

  describe('3. B30: sections in the order of use', () => {
    it('starts with the basics and ends with Areas before the legend', async () => {
      await helpFromSettings();
      const ids = sectionIds();
      expect(ids.slice(0, 3)).toEqual(['help-board', 'help-waiting', 'help-work']);
      expect(ids[ids.length - 1]).toBe('help-areas');
      // Every room with a "?" has its section.
      for (const id of ['help-focus', 'help-plans', 'help-checks', 'help-statistics']) expect(ids).toContain(id);
      // The advanced parts come after the rooms (QA-1d: the "Filter, tabs and grouping" section was "Selection, ...").
      for (const late of ['help-filters', 'help-bulk', 'help-batch', 'help-keyboard'])
        expect(ids.indexOf(late)).toBeGreaterThan(ids.indexOf('help-statistics'));
      // The legend follows the sections, and is the last thing linked.
      const legend = $('help-legend');
      expect(legend).not.toBeNull();
      expect(legend.compareDocumentPosition($('help-areas')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    });

    it('the first section says what the rooms are and where the help lives', async () => {
      await helpFromSettings();
      const text = $('help-board').textContent ?? '';
      for (const word of ['Queue', 'Decisions', 'Plans', 'Checks', 'In queue', 'In progress', 'Review', 'Built', 'Settings'])
        expect(text).toContain(word);
    });
  });

  describe('4. B30: a "?" in each room header', () => {
    /** Clicks the room's "?", checks the help opens on its section with focus on the heading, then closes again. */
    async function check(name: string, sectionId: string, header: string) {
      const q = document.querySelector(`[aria-label="Help for ${name}"]`) as HTMLButtonElement;
      expect(q, name).not.toBeNull();
      expect(q.closest(header), name).not.toBeNull();
      // Never in the fixed top (B6/B16).
      expect(q.closest('.top'), name).toBeNull();
      expect(q.textContent?.trim()).toBe('?');
      q.focus();
      q.click();
      await flush();
      expect(helpOpen(), name).toBe(true);
      expect(document.activeElement, name).toBe($(sectionId).querySelector('h3'));
      press(panel(), 'Escape');
      await flush();
      expect(panel().hidden, name).toBe(true);
      expect((document.activeElement as HTMLElement)?.getAttribute('aria-label'), name).toBe(`Help for ${name}`);
    }

    it('the queue: in the In queue column header', async () => {
      await check('the queue', 'help-work', '.col-header');
    });

    it('Decisions: in the room header', async () => {
      await room('show-decisions');
      await check('Decisions', 'help-waiting', '.decide-head');
    });

    it('Checks: in the room header', async () => {
      await room('show-checks');
      await check('Checks', 'help-checks', '.checks-head');
    });

    it('Focus: in the focus toolbar', async () => {
      await room('show-plan');
      await check('Focus', 'help-focus', '.plan-tool');
    });

    it('Statistics: in a header of its own, also while the figures load', async () => {
      await room('show-statistics');
      await check('Statistics', 'help-statistics', '.stat-head');
    });

    it('Plans: the Plans room draws its "?" in the breadcrumb line', () => {
      const src = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
      expect(src).toMatch(/roomHelp\('plans', 'Plans'/);
    });

    it('each "?" is one shared style: 24 px drawn, a 36 px hit area, and no colour of its own', () => {
      const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
      const block = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));
      expect(block('.room-help')).toContain('width: 24px');
      // 24 + 2 x 6 = 36 px to hit with a mouse.
      expect(block('.room-help::after')).toContain('inset: -6px');
      for (const sel of ['.room-help', '.room-help::after', '.help-contents', '.help-back'])
        expect(block(sel), sel).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
  });
});

describe('queueBoardGuards', () => {
  // =============================================================
  // queueBoardGuards.test.ts: the Guards and Repeated failures sections of the board's Checks tab.
  //   - The guard registry (report.guards, cli/inspection.mjs guardsBoard) shows each guard with its kind, its one-sentence
  //     explanation, what it guards against and, for a gate, "caught N times since built".
  //   - The open inspection entries (report.inspection) show the failure, the counts and the status with the proposal id; a
  //     built entry with no registry entry says how to add one.
  //   - Nothing to show: a short line, never an empty section.
  // The whole board runs in jsdom with a small synthetic queue and report (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as { STANDARD: Record<string, unknown>; features: (cfg?: unknown) => Record<string, boolean>; boardSwitches: (cfg?: unknown, queue?: unknown) => Record<string, boolean> };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      checksPanel: true,
    },
  };

  const baseReport = {
    stacks: [],
    found: { kinds: [], ci: [] },
    suggestions: [],
    categories: [],
    catalogErrors: [],
    knownBugs: null,
  };
  let report: Record<string, unknown> = {
    ...baseReport,
    guards: {
      file: '.ravenseat/guards.json',
      error: null,
      guards: [
        {
          id: 'G-1',
          title: 'Secret scan before commit',
          explain: 'Stops a key in a config file before it reaches CI.',
          kind: 'gate',
          status: 'active',
          built: '2026-11-01',
          task: 'INSP-1',
          command: 'npm run scan',
          against: { signature: 'abc123def456', lesson: 'npm run scan: leaks found' },
          measures: { runs: 9, redRuns: 4, caughtSince: 3, lastRed: '2026-11-10T10:00:00Z' },
        },
      ],
    },
    inspection: {
      mode: 'on',
      minRepeats: 2,
      windowDays: 30,
      entries: [
        { id: 'sig000000001', name: 'npm test', excerpt: 'Error: sample value missing', count: 5, incidents: 3, firstSeen: iso, lastSeen: iso, sources: ['gate'], status: 'proposed', proposal: 'INSP-2', snoozedUntil: null, unregistered: false },
        { id: 'sig000000002', name: 'ci: CI / lint', excerpt: 'rule x', count: 2, incidents: 2, firstSeen: iso, lastSeen: iso, sources: ['ci'], status: 'built', proposal: 'INSP-3', snoozedUntil: null, unregistered: true },
      ],
    },
    secretReads: {
      mode: 'log',
      days: 7,
      total: 3,
      byTrack: [
        { track: 'EX-1', count: 2, blocked: 0, rules: ['env-dump', 'env-file-read'] },
        { track: 'EX-2', count: 1, blocked: 1, rules: ['key-file-read'] },
      ],
    },
  };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/checks')
                ? { ok: true, report }
                : {},
        });
      },
    });
    await flush();
  }, 60_000);

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const section = (title: string) => {
    const h = [...document.querySelectorAll('h3')].find((x) => x.textContent === title);
    return h?.parentElement?.textContent ?? '';
  };

  describe('the Guards and Repeated failures sections', () => {
    it('lists the guards with kind, explanation, what they guard against and the measures', async () => {
      $('show-checks').click();
      await flush();
      const text = document.body.textContent ?? '';
      expect(text).toContain('Guards');
      expect(text).toContain('Secret scan before commit');
      expect(text).toContain('Stops a key in a config file before it reaches CI.');
      expect(text).toContain('npm run scan: leaks found');
      expect(text).toContain('Caught 3 times since built');
      expect(section('Guards')).toContain('Gate');
    });

    it('lists the inspection entries with counts, status and the proposal, and the missing registry entry', () => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('Repeated failures');
      expect(text).toContain('npm test');
      expect(text).toContain('3 incidents');
      expect(text).toContain('Proposed: INSP-2');
      expect(text).toContain('guards add --from-task INSP-3');
    });

    it('lists the secret reads by agents per track with the rule in words and the hint (guards.secretReads)', () => {
      const s = section('Secret reads by agents (last 7 days)');
      expect(s).toContain('EX-1: ');
      expect(s).toContain('2 reads (printed the environment, printed a .env file)');
      expect(s).toContain('1 read, 1 blocked (printed a key file)');
      expect(s).toContain('psql "$DATABASE_URL"');
      expect(s).toContain('allowed and logged');
    });

    it('says so when there is nothing yet, and inspection off is named', async () => {
      report = { ...baseReport, guards: { file: '.ravenseat/guards.json', error: null, guards: [] }, inspection: { mode: 'off', minRepeats: 2, windowDays: 30, entries: [] } };
      $('show-checks').click();
      document.querySelector<HTMLButtonElement>('.checks-head button.button-outline')?.click();
      await flush();
      const text = document.body.textContent ?? '';
      expect(text).toContain('No guards in the registry yet');
      expect(text).toContain('The inspection queue is off');
      expect(text).not.toContain('Secret reads by agents');
    });
  });
});

describe('queueBoardUpdate', () => {
  // =============================================================
  // queueBoardUpdate.test.ts: the update banner on the board (board.js draws `update` from the state with the rules in
  // lib/queueUpdate.js). A newer version shows "ravenseat X is out (you have Y)", the CHANGELOG link and copyable steps; closing it
  // hides it for that version (localStorage) until a newer one is out; the setup notice cannot be closed and goes away
  // when the state no longer carries it. The whole board runs in jsdom with a small synthetic queue (no network).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const U = require('../../../../plugin/scripts/orchestrator/lib/queueUpdate.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [],
      projects: {},
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  // The state the mock server answers with; the tests change it and fire `focus` (the board fetches again).
  let nr = 0;
  let state: { version: string; data: Record<string, unknown> };
  const base = T.board(makeQueue());
  function setUpdate(update: unknown) {
    nr += 1;
    state = { version: `v${nr}`, data: { ...base, gitError: null, logo: false, update } };
  }
  async function refetch() {
    window.dispatchEvent(new Event('focus'));
    await flush();
  }
  const banner = () => document.getElementById('update-banner') as HTMLElement;
  /** The board's POST calls (the X also stores the dismissal on the server, shared with `ravenseat update dismiss`). */
  const posts: { path: string; body: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.4.0', setupVersion: '0.3.0' }));
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return answer(filePath);
        };
        const answer = (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : {},
        });
      },
    });
    await flush();
  }, 60_000);

  describe('the update banner', () => {
    it('shows the new version, the CHANGELOG link and the copyable steps, as a status region', () => {
      const b = banner();
      expect(b.hidden).toBe(false);
      expect(b.getAttribute('role')).toBe('status');
      expect(b.textContent).toContain('ravenseat 0.4.0 is out (you have 0.3.0).');
      const link = b.querySelector('a') as HTMLAnchorElement;
      expect(link.href).toBe('https://github.com/vegardjorg/ravenseat/blob/main/CHANGELOG.md');
      expect(link.rel).toContain('noopener');
      const commands = [...b.querySelectorAll('code')].map((c) => c.textContent);
      expect(commands).toEqual(['claude plugin update ravenseat@ravenseat', '/reload-plugins', 'ravenseat setup --settings']);
      expect(b.querySelectorAll('.cloud-command button').length).toBe(3);
      expect(b.querySelector('.update-banner-close')?.getAttribute('aria-label')).toBe(
        'Close the notice about ravenseat 0.4.0',
      );
    });

    it('closing hides it for that version, also after a new fetch, until a newer version is out', async () => {
      (banner().querySelector('.update-banner-close') as HTMLButtonElement).click();
      expect(banner().hidden).toBe(true);
      expect(localStorage.getItem(U.DISMISS_KEY)).toBe('0.4.0');
      // Also stored on the server, so `ravenseat show` and doctor stay quiet about it too.
      await flush();
      expect(posts).toContainEqual({ path: '/api/update-dismiss', body: { version: '0.4.0' } });
      // A new state with the same version: still hidden.
      setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.4.0', setupVersion: '0.3.0' }));
      await refetch();
      expect(banner().hidden).toBe(true);
      // A newer version: back.
      setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.5.0', setupVersion: '0.3.0' }));
      await refetch();
      expect(banner().hidden).toBe(false);
      expect(banner().textContent).toContain('ravenseat 0.5.0 is out');
    });

    it('the setup notice shows without a close button and goes away when setup has been run', async () => {
      setUpdate(U.notice({ mode: 'plugin', installed: '0.5.0', latest: null, setupVersion: '0.3.0' }));
      await refetch();
      expect(banner().hidden).toBe(false);
      expect(banner().textContent).toContain('last set up for ravenseat 0.3.0');
      // IN-13 #3: no `setup --settings` to copy (it could write the committed settings.json); one action that records
      // setup (the same as `ravenseat setup --record`), and /ravenseat:setup named for a full run.
      expect([...banner().querySelectorAll('code')].map((c) => c.textContent)).toEqual(['/ravenseat:setup']);
      expect(banner().textContent).not.toContain('setup --settings');
      const record = banner().querySelector('.update-setup-record') as HTMLButtonElement;
      expect(record.textContent).toBe('Record setup');
      record.click();
      await flush();
      expect(posts).toContainEqual({ path: '/api/setup-record', body: {} });
      expect(banner().querySelector('.update-banner-close')).toBeNull();
      setUpdate(U.notice({ mode: 'plugin', installed: '0.5.0', latest: null, setupVersion: '0.5.0' }));
      await refetch();
      expect(banner().hidden).toBe(true);
    });

    it('works when localStorage throws (the banner shows, closing is just not remembered)', async () => {
      const proto = Object.getPrototypeOf(window.localStorage);
      const get = proto.getItem;
      const set = proto.setItem;
      proto.getItem = () => {
        throw new Error('blocked');
      };
      proto.setItem = () => {
        throw new Error('blocked');
      };
      try {
        setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.6.0', setupVersion: '0.3.0' }));
        await refetch();
        expect(banner().hidden).toBe(false);
        (banner().querySelector('.update-banner-close') as HTMLButtonElement).click();
        // Not remembered, so it stays: no crash.
        expect(banner().hidden).toBe(false);
      } finally {
        proto.getItem = get;
        proto.setItem = set;
      }
    });

    it('a version dismissed on the server (ravenseat update dismiss) is hidden here too, until a newer one is out', async () => {
      setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.7.0', setupVersion: '0.3.0', dismissed: '0.7.0' }));
      await refetch();
      expect(banner().hidden).toBe(true);
      setUpdate(U.notice({ mode: 'plugin', installed: '0.3.0', latest: '0.8.0', setupVersion: '0.3.0', dismissed: '0.7.0' }));
      await refetch();
      expect(banner().hidden).toBe(false);
      expect(banner().textContent).toContain('ravenseat 0.8.0 is out');
    });
  });
});

describe('queueBoardWords', () => {
  // =============================================================
  // queueBoardWords.test.ts: the board's words and text (board step B31).
  //
  // What the tests prove:
  //   - the bulk dialog's main button says the verb and the count ("Put 3 tasks on hold"), not "Do it", and the label
  //     dialog's button follows the add/remove choice,
  //   - a CLI command the board cannot run itself stands in a copyable "Claude Code:" chip last, not mid-sentence (X6),
  //     and where the board has the control the text names no CLI,
  //   - English text uses a decimal point, never a comma (PL3),
  //   - zero and short durations read naturally ("opened today", "just now", "9 min ago") (PL4),
  //   - a success toast is role="status" and an error toast role="alert" (T-toast),
  //   - the keyboard hint in Decisions uses <kbd> keys and names only the number keys that work (D4).
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as {
    daysOpenText: (d: number) => string;
    agoText: (min: number) => string;
    NUMBER_KEYS: number;
  };
  const P = require('../../../../plugin/scripts/orchestrator/lib/queuePlan.js') as {
    capacity: (reg: unknown, queue: unknown, o?: unknown) => { text: string };
  };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const task = (id: string, status: string, own: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 30,
    status,
    depends_on: [],
    waiting_on: [],
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: iso,
    ...own,
  });
  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('EX-1', 'proposed'), task('EX-3', 'waiting'), task('EX-4', 'waiting'), task('EX-5', 'waiting')],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
    },
  };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const w = window as any;

  beforeAll(async () => {
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/settings')
                ? { ok: false, message: 'not in this test' }
                : { ok: true, can: true, recap: 'Preview.', lines: [], guard: [], version: 'v1' },
        });
      },
    });
    await flush();
  }, 60_000);

  describe('D4: the keyboard hint in Decisions', () => {
    it('shows the keys as <kbd> and names only number keys that work', () => {
      const hint = document.querySelector('.decide-keys') as HTMLElement;
      expect(hint).not.toBeNull();
      const keys = [...hint.querySelectorAll('kbd')].map((k) => k.textContent);
      expect(keys).toEqual(expect.arrayContaining(['j', 'k', 'Enter', 'u']));
      expect(hint.textContent).not.toContain('=');
      // The highest number named is the most options a card has, and never above the keys the handler takes.
      const most = Math.max(...[...document.querySelectorAll('.decide-card')].map((c) => c.querySelectorAll('.decide-options .decide-key').length));
      const numbers = keys.filter((k) => /^\d$/.test(k ?? '')).map(Number);
      expect(Math.max(...numbers)).toBe(Math.min(most, D.NUMBER_KEYS));
      expect(D.NUMBER_KEYS).toBe(4);
    });
  });

  describe('B-dialog: the bulk button says what it does', () => {
    const card = (id: string) => document.querySelector(`.summary[data-id="${id}"][data-markable]`) as HTMLElement;
    const check = (id: string, on = true) => {
      const i = card(id).querySelector('.mark-box input') as HTMLInputElement;
      if (i.checked !== on) i.click();
    };
    const menu = (label: string) =>
      ([...$('optionLine').querySelectorAll('[role="menuitem"], [role="toolbar"] button')] as HTMLButtonElement[]).find(
        (b) => b.textContent?.trim() === label,
      ) as HTMLButtonElement;
    const main = () => $('bulk').querySelector('.guard-buttons .button-filled') as HTMLButtonElement;
    const close = () => $('bulk').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    it('goes to the queue view', async () => {
      $('room-queue').click();
      await flush();
      for (const d of document.querySelectorAll('details')) {
        (d as HTMLDetailsElement).open = true;
        d.dispatchEvent(new Event('toggle'));
      }
      await flush();
      expect(card('EX-3')).not.toBeNull();
    });

    it('"Put on hold" on three tasks says "Put 3 tasks on hold"', async () => {
      for (const id of ['EX-3', 'EX-4', 'EX-5']) check(id);
      menu('Put on hold').click();
      await flush();
      expect(main().textContent).toBe('Put 3 tasks on hold');
      expect($('bulk').textContent).not.toContain('Do it');
      close();
    });

    it('the label button follows the selection and the add/remove choice', async () => {
      check('EX-5', false);
      menu('Label').click();
      await flush();
      expect(main().textContent).toBe('Add the label to 2 tasks');
      const option = $('bulk-label-option') as HTMLSelectElement;
      option.value = 'remove';
      option.dispatchEvent(new Event('change'));
      expect(main().textContent).toBe('Remove the label from 2 tasks');
      close();
    });

    it('X6: "Move to project" names the CLI in a copyable chip last, not in the sentence', async () => {
      menu('Move to project').click();
      await flush();
      expect(main().textContent).toBe('Move 2 tasks');
      const help = $('bulk').querySelector('.field-help') as HTMLElement;
      const chip = help.querySelector('.cli-chip') as HTMLElement;
      expect(chip).not.toBeNull();
      expect(help.lastElementChild).toBe(chip);
      expect(chip.querySelector('.cli-chip-label')?.textContent).toBe('Claude Code:');
      expect(chip.querySelector('code')?.textContent).toBe('ravenseat project <pid> --title "…"');
      expect(chip.querySelector('button')?.textContent).toBe('Copy');
      // The sentence before the chip asks for Claude, without the command.
      expect(help.firstChild?.textContent).toBe('No fitting project? Ask Claude to create one. ');
    });

    it('T-toast: a success toast is role=status, an error toast role=alert', async () => {
      const copy = $('bulk').querySelector('.cli-chip button') as HTMLButtonElement;
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
      copy.click();
      await flush();
      expect($('message').textContent).toBe('The command is copied.');
      expect($('message').getAttribute('role')).toBe('status');
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => Promise.reject(new Error('no')) },
        configurable: true,
      });
      copy.click();
      await flush();
      expect($('message').getAttribute('role')).toBe('alert');
      close();
    });

    it('T-toast: the message box is not an alert before anything is shown', () => {
      expect(read('index.html')).not.toMatch(/id="message"[^>]*role="alert"/);
    });
  });

  describe('X6: where the board has the control, the text names no CLI', () => {
    it('settings and Checks point to the switch, not to ravenseat', () => {
      const settings = read('board/settings.js');
      expect(settings).not.toContain('Claude Code: ravenseat board-setting blocked on|off');
      expect(settings).not.toContain('Also ravenseat checks on|off in Claude Code');
      expect(read('board/checks.js')).not.toContain('or ravenseat checks marker off, hides the dot');
    });

    it('Plans > Legal and the answer form put commands in a chip and name no command the board does itself', () => {
      const legal = read('plans/legal.js');
      expect(legal).not.toContain('The points are added to the entry with ravenseat plan edit');
      expect(legal).not.toContain('Changed with ravenseat plan edit');
      expect(legal).not.toContain('saved with ravenseat resolve');
      expect(legal).toContain('h.cliChip(');
    });

    it('the panel puts the cancel command in the chip', () => {
      expect(read('board/edit.js')).toContain('cliChip(`ravenseat set ${k.id} cancelled --remark "<why>"`)');
    });
  });

  describe('PL3: a decimal point in English text', () => {
    it('the pace in Now uses "2.3", never "2,3"', () => {
      const reg = {
        entries: [
          { id: 'PL-A', priority: 'now', size: 'L', status: 'planned' },
          { id: 'PL-B', priority: 'now', size: 'M', status: 'planned' },
        ],
      };
      const text = P.capacity(reg, { tasks: [] }, { donePerWeek: 2.25 }).text;
      expect(text).toMatch(/about \d+\.\d weeks|about \d+ weeks/);
      expect(text).toContain('2.3 finished queue tasks per week');
      expect(text).not.toMatch(/\d,\d/);
    });
  });

  describe('PL4: natural words for short durations', () => {
    it('days open', () => {
      expect(D.daysOpenText(0)).toBe('opened today');
      expect(D.daysOpenText(1)).toBe('open for 1 day');
      expect(D.daysOpenText(5)).toBe('open for 5 days');
    });

    it('how long ago', () => {
      expect(D.agoText(0)).toBe('just now');
      expect(D.agoText(9)).toBe('9 min ago');
      expect(D.agoText(125)).toBe('2 h 5 min ago');
      expect(D.agoText(3 * 24 * 60)).toBe('3 days ago');
    });

    it('Plans uses the shared words, not "open for 0 d", "min in queue" or "last pulse"', () => {
      const legal = read('plans/legal.js');
      expect(legal).not.toContain('open for ${x.days_open} d');
      expect(legal).not.toContain('min in queue');
      expect(legal).toContain('daysOpenText(');
      const overview = read('plans/overview.js');
      expect(overview).not.toContain('last pulse');
      expect(overview).toContain('agoText(');
    });
  });
});
