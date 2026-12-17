// @vitest-environment jsdom
/* e2e-ok: draws the Safety options page in jsdom; the pure part is the unit file boardSafety.test.ts */
// =============================================================
// boardSafetyPage.e2e.test.ts: the board's "Safety options" page drawn in jsdom (queue-board/board/safety.js,
// SEC-EASE-4). The pure part (which rows, the commands, the states, the Settings link) is in boardSafety.test.ts.
//
// Locks (acceptance 2): the link opens the page, the page makes one GET of /api/settings and nothing else, draws one
// row per guard setting with no field, switch or write button, and shows the error and empty states. In the E2E pool
// only for the DOM (jsdom); no server and no process. The few board helpers safety.js uses are stubbed.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const BOARD = join(ORCH, 'queue-board', 'board');
const R = require(join(ORCH, 'lib', 'settingsRegistry.js'));
const SV = require(join(ORCH, 'lib', 'settingsView.js'));

/** The registry part of GET /api/settings, built as queue-board/api/settings.mjs getSettings builds it. */
function answerFor() {
  return {
    ok: true,
    registry: {
      ...SV.settingsView({ config: {}, queue: {}, migrations: true, publicOnly: true }),
      internal: SV.settingsView({ config: {}, queue: {}, migrations: true, rows: R.SETTINGS.filter((r: any) => !R.isPublic(r.key)) })
        .categories.flatMap((c: any) => c.rows),
    },
  };
}

const g = globalThis as any;
const calls: { path: string; body: unknown }[] = [];

function mountSafety(answer: unknown) {
  document.body.replaceChildren();
  const aside = document.createElement('aside');
  aside.id = 'panel';
  aside.hidden = true;
  document.body.append(aside);
  calls.length = 0;
  g.panel = aside;
  g.t = { selected: 'X-1', setting: {}, help: false };
  g.el = (tag: string, attr: Record<string, any> | null, ...children: any[]) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const b of children.flat()) if (b != null && b !== false) e.append(b);
    return e;
  };
  g.icon = () => document.createElement('span');
  g.showPanel = () => (g.panel.hidden = false);
  g.closePanel = () => (g.panel.hidden = true);
  g.api = async (path: string, body?: unknown) => {
    calls.push({ path, body });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  // A strict script keeps its names to its own eval scope (boardClient.ts), so the page's entry points are handed out.
  const src = readFileSync(join(BOARD, 'safety.js'), 'utf8');
  (0, eval)(`${src}\nObject.assign(globalThis, { safetyLink, openSafety, drawSafety });`);
}

afterEach(() => {
  for (const k of ['panel', 't', 'el', 'icon', 'showPanel', 'closePanel', 'api', 'safetyLink', 'openSafety', 'drawSafety'])
    delete g[k];
});

describe('the Safety options page (acceptance 2)', () => {
  it('opens from the Settings link, makes one GET and draws every guard row read only', async () => {
    mountSafety(answerFor());
    const link = g.safetyLink();
    document.body.append(link);
    link.querySelector('a').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([{ path: '/api/settings', body: undefined }]);
    const panel = g.panel as HTMLElement;
    expect(panel.hidden).toBe(false);
    expect(g.t.selected).toBeNull();
    expect(g.t.setting).toBeNull();
    expect(panel.querySelector('h2')?.textContent).toBe('Safety options');
    expect(panel.querySelectorAll('.safety-row').length).toBe(R.SETTINGS.filter((r: any) => !!r.protects || !!r.weakens).length);
    // Read only: no field, no switch, and the only button closes the page.
    expect(panel.querySelectorAll('input, select, textarea, [role="switch"]').length).toBe(0);
    expect([...panel.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Close']);
    const git = panel.querySelector('[data-key="gitSurface"]');
    expect(git?.textContent).toMatch(/Guards against: /);
    expect(git?.textContent).toMatch(/Now: .+\. Default: .+\./);
    expect(git?.textContent).toMatch(/ravenseat settings set gitSurface /);
  });

  it('shows the error state when the fetch fails, and never writes', async () => {
    mountSafety(new Error('offline'));
    await g.openSafety();
    expect(g.panel.textContent).toMatch(/Could not read the guard settings: offline/);
    expect(calls).toEqual([{ path: '/api/settings', body: undefined }]);
  });

  it('shows the empty state when the registry has no guard rows', async () => {
    mountSafety({ registry: { categories: [], internal: [] } });
    await g.openSafety();
    expect(g.panel.textContent).toMatch(/No guard settings were found/);
  });
});
