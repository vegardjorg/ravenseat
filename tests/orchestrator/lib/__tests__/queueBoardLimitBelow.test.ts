/**
 * @vitest-environment jsdom
 */
// LIM-BELOW (PL-FINDING-19): a slot limit below what is in use now is refused by the CLI (LIM-1, cli/cost.mjs) unless
// --below-use says it is on purpose. Before, the board showed the refusal with a CLI command to copy and had no way to
// set it anyway. Now /api/limit marks that refusal (belowUse: true), the field keeps the refusal in sight with one
// "Set it anyway" button, and only that button's call passes --below-use to `ravenseat limit`.
//
// BOARD-SETTINGS-UX-1 (owner 19.12: "Way too much text in settings on board. Should be tooltips or accordion dropdown.
// Also settings load slow"), the blocks at the end: a Settings row shows its name, its control and at most one short
// line; the rest of its help (what it protects against, what off costs, what it needs, the default and where it is
// saved) folds open under its "?" button, which works by keyboard (a native button; Escape closes it and gives focus
// back). No text and no key is lost. The slow part, the tidy count (git status in every worktree), no longer holds the
// rows: GET /api/settings says pending, and the tidy row fills in from /api/settings?part=tidy after the rows.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import timers from 'node:timers';
import { join } from 'node:path';
import { clientSource, mountBoard, resetBoardWindow } from './boardClient';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, belowUseRefusal } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { setupData, tidyCount, tidyInWorker } from '../../../../plugin/scripts/orchestrator/queue-board/data/setup.mjs';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
  board: (queue: unknown, option?: unknown) => any;
  settings: (queue: unknown, option?: unknown) => any[];
  settingsGroups: (queue: unknown, option?: unknown) => any;
};
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/** The /api/limit handler with the guard rules passing and `run` recording its arguments (or doing `answer`). */
function limitWith(answer: (args: string[]) => any) {
  const calls: string[][] = [];
  const ctx = { guard: () => ({ info: [] }), statistics: () => ({ data: { keyFigures: { usageToday: 0 } } }) };
  const c = {
    info: [] as string[],
    queueNow: () => ({ tasks: [], limits: {} }),
    no: (message: string) => ({ status: 400, answer: { ok: false, message } }),
    run: async (args: string[]) => {
      calls.push(args);
      return answer(args);
    },
  };
  const route = settingRoutes(ctx).limit;
  return { calls, send: (b: object) => route(b, c) };
}

describe('/api/limit and the below-use refusal (server)', () => {
  let folder: string;
  /** `ravenseat limit ...` for real, in a temporary queue, answered the way queue-board.mjs run() answers. */
  const realRun = (args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], {
      env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl'), QUEUE_LOAD: 'free=50' }),
      encoding: 'utf8',
    });
    return r.status === 0
      ? { status: 200, answer: { ok: true, message: r.stdout, info: [] } }
      : { status: 409, answer: { ok: false, message: r.stderr || r.stdout || 'ravenseat failed' } };
  };
  const limits = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')).limits;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-limit-below-'));
    const task = (id: string, status: string) => ({ id, title: id, domain: 'client', class: 'K', status, mission: 'x' });
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [task('A', 'waiting'), task('R1', 'running'), task('R2', 'running'), task('R3', 'running')],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('the real refusal comes back marked belowUse, with the numbers and without the CLI hint; nothing is written', async () => {
    const { calls, send } = limitWith(realRun);
    const r = await send({ name: 'maxConcurrent', val: '2' });
    expect(calls).toEqual([['limit', 'maxConcurrent', '2']]);
    expect(r.status).toBe(409);
    expect(r.answer).toMatchObject({ ok: false, belowUse: true, guardConfirmed: false });
    expect(r.answer.message).toContain('maxConcurrent 2 is below what is in use now: 3 running');
    expect(r.answer.message).not.toContain('--below-use');
    expect(limits().maxConcurrent).toBe(5);
  }, 30_000);

  it('belowUse: true passes --below-use to the CLI, which sets it', async () => {
    const { calls, send } = limitWith(realRun);
    const r = await send({ name: 'maxConcurrent', val: '2', belowUse: true });
    expect(calls).toEqual([['limit', 'maxConcurrent', '2', '--below-use']]);
    expect(r.status, r.answer.message).toBe(200);
    expect(limits().maxConcurrent).toBe(2);
  }, 30_000);

  it('only a strict true sends the flag; a guard confirm already given is echoed back', async () => {
    const { calls, send } = limitWith(() => ({
      status: 409,
      answer: { ok: false, message: 'maxConcurrent 0 is below what is in use now: 3 running.\nTo set it anyway: ravenseat limit maxConcurrent 0 --below-use' },
    }));
    const r = await send({ name: 'maxConcurrent', val: '0', belowUse: 'yes', confirm: true });
    expect(calls).toEqual([['limit', 'maxConcurrent', '0']]);
    expect(r.answer).toMatchObject({ belowUse: true, guardConfirmed: true });
  });

  it('other refusals and successes are returned unchanged', () => {
    const other = { status: 409, answer: { ok: false, message: 'maxDPlus must be at most maxConcurrent' } };
    expect(belowUseRefusal(other, {})).toBe(other);
    const ok = { status: 200, answer: { ok: true, message: 'maxConcurrent: 5 -> 6' } };
    expect(belowUseRefusal(ok, {})).toBe(ok);
  });
});

describe('the limit field offers "Set it anyway" for the below-use refusal (board)', () => {
  const posts: { path: string; body: any }[] = [];
  const refusal = { ok: false, belowUse: true, guardConfirmed: false, message: 'maxConcurrent 1 is below what is in use now: 3 running. Fill starts nothing new for it until that drops.' };

  beforeAll(async () => {
    // The first call takes the window's snapshot and starts tracking listeners and timers, so the Settings blocks
    // below can put the window back before they mount their own board.
    resetBoardWindow();
    const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
    const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
    document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
    sessionStorage.setItem('queue-board-key', 'testKey');
    localStorage.clear();
    const w = window as any;
    w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.HTMLElement.prototype.scrollIntoView = function () {};
    w.setInterval = () => 0;
    const queue = { created: new Date(Date.now() - 86_400_000).toISOString(), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
    const config = KK.merge(KK.STANDARD, { mode: 'full' });
    const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
    w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}');
        posts.push({ path: filePath, body });
        if (filePath === '/api/limit' && body.belowUse !== true) return { ok: false, status: 409, json: async () => refusal };
        return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
      }
      if (filePath.startsWith('/api/settings'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            mode: 'full',
            field: T.settings(queue, { migrations: false, mode: 'full' }),
            registry: T.settingsGroups(queue, { config, migrations: false }),
            usageToday: 0,
            night: { active: false },
            setup: { rules: [], rulesSource: 'docs/orchestration.md' },
            helpers: [],
            autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
          }),
        };
      if (filePath.startsWith('/api/state'))
        return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'])
      (0, eval)(clientSource(f));
    await flush();
    (document.getElementById('settings') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  it('shows the refusal, and the button resends the value with belowUse: true', async () => {
    const input = document.getElementById('g-maxConcurrent') as HTMLInputElement;
    expect(input).not.toBeNull();
    const field = input.closest('.setting-field') as HTMLElement;
    input.value = '1';
    (input.parentElement!.querySelector('button') as HTMLButtonElement).click();
    await flush();
    const error = field.querySelector('.setting-error') as HTMLElement;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('is below what is in use now: 3 running');
    const again = error.querySelector('button.limit-below-use') as HTMLButtonElement;
    expect(again?.textContent).toBe('Set it anyway');
    expect(document.activeElement).toBe(again);
    again.click();
    await flush();
    expect(posts.filter((p) => p.path === '/api/limit')).toEqual([
      { path: '/api/limit', body: { name: 'maxConcurrent', val: '1' } },
      { path: '/api/limit', body: { name: 'maxConcurrent', val: '1', belowUse: true } },
    ]);
  });
});

// ---- BOARD-SETTINGS-UX-1: less text on the Settings page, and the rows before the slow tidy count ----

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const { BATCHED_BLOCKER } = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const uxQueue = { created: new Date(Date.now() - 86_400_000).toISOString(), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
// A changed row too, so the changed line with its Reset is drawn (state, not help: it stays in sight).
const uxConfig = KK.merge(KK.STANDARD, { mode: 'full', secretScan: { enabled: false } });
const uxView = SV.settingsView({ config: uxConfig, queue: uxQueue, migrations: false, publicOnly: true });
/** One plain row (a switch at its default, no guard, no need) whose help text is taken away. */
const NO_TEXT = uxView.categories
  .flatMap((c: { rows: any[] }) => c.rows)
  .find((r: any) => r.type === 'onoff' && r.edit === 'set' && !r.hidden && !r.changed && !r.protects && !r.requires?.length && !/^(guidance|checksPanel|board|features|helpers|cloud|limits|proposals)\b/.test(r.key));
NO_TEXT.explanation = '';
const HELPER = {
  name: 'reviewer-extra',
  title: 'Extra reviewer',
  source: 'builtin',
  enabled: false,
  text: 'Reads the diff for a second opinion. It costs one more agent run when it hits.',
  when: 'Runs when the task touches the payment folder.',
  fixedIn: [],
};
const BARE_HELPER = { name: 'bare', title: 'Bare helper', source: 'builtin', enabled: false, text: 'Does one thing.', when: '', fixedIn: [] };
const TIDY = { worktrees: 2, branches: 1, size: '5 MB', command: 'ravenseat tidy', at: new Date().toISOString() };

/** The /api/settings answer, built as queue-board/api/settings.mjs getSettings builds it, with the tidy count pending. */
function uxAnswer() {
  return {
    ok: true,
    mode: 'full',
    field: T.settings(uxQueue, { migrations: false, mode: 'full' }),
    registry: {
      ...uxView,
      internal: SV.settingsView({ config: uxConfig, queue: uxQueue, migrations: false, rows: R.SETTINGS.filter((r: { key: string }) => !R.isPublic(r.key)) }).categories.flatMap(
        (c: { rows: unknown[] }) => c.rows,
      ),
    },
    guidance: 'guided',
    checksPanel: true,
    usageToday: 0,
    night: { active: false },
    setup: { rules: [], rulesSource: 'docs/orchestration.md' },
    tidy: { pending: true, command: 'ravenseat tidy' },
    helpers: [HELPER, BARE_HELPER],
    autoAccept: PR.boardData(uxConfig.proposals?.autoAccept, uxQueue),
  };
}

/** Visible: no hidden ancestor and no closed details on the way up. */
function visible(n: Element): boolean {
  for (let x: Element | null = n; x; x = x.parentElement) {
    if ((x as HTMLElement).hidden) return false;
    if (x.tagName === 'DETAILS' && !(x as HTMLDetailsElement).open) return false;
  }
  return true;
}
/**
 * The help paragraphs a reader sees in a row: not the error, not the changed line (state with Reset), not the value
 * line of a row without a control (.registry-now) and not a list row's entries with where to change them (its control).
 */
const shownLines = (row: Element) =>
  [...row.querySelectorAll('p')].filter(
    (p) =>
      visible(p) &&
      p.closest('.setting-field, .registry-field') === row &&
      !p.classList.contains('setting-error') &&
      !p.classList.contains('registry-changed-line') &&
      !p.classList.contains('registry-now') &&
      !p.closest('.registry-list'),
  );
/** Every tab panel and fold open, so each row is looked at as a reader who opened it sees it. */
const openAll = () => {
  for (const p of document.querySelectorAll('[role=tabpanel]')) (p as HTMLElement).hidden = false;
  for (const d of document.querySelectorAll('details')) (d as HTMLDetailsElement).open = true;
};

describe('BOARD-SETTINGS-UX-1 Settings rows (board)', () => {
  const calls: string[] = [];
  let settingsFails = false;

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before: () => {
        const state = { version: 'v1', data: { ...T.board(uxQueue), gitError: null, logo: false, update: null } };
        (window as any).fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/settings')) {
            calls.push(filePath);
            if (settingsFails) return { ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the settings (EACCES).' }) };
            if (filePath.includes('part=tidy')) return { ok: true, status: 200, json: async () => ({ ok: true, tidy: TIDY }) };
            return { ok: true, status: 200, json: async () => uxAnswer() };
          }
          if (filePath.startsWith('/api/state'))
            return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
    (document.getElementById('settings') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  it('acceptance 1: every registry row has its name and its control, and at most one short help line in sight', () => {
    openAll();
    const rows = [...document.querySelectorAll('.registry-field')];
    expect(rows.length).toBeGreaterThan(20);
    for (const row of rows) {
      const key = row.getAttribute('data-key') ?? '';
      expect(R.rowFor(key), key).toBeTruthy();
      expect(row.querySelector('label, .registry-title')?.textContent, key).toBeTruthy();
      expect(row.querySelector('input, select, textarea, .registry-now, .registry-list'), key).not.toBeNull();
      const lines = shownLines(row);
      expect(lines.length, `${key}: ${lines.map((p) => p.textContent).join(' | ')}`).toBeLessThanOrEqual(1);
      for (const p of lines) expect((p.textContent ?? '').length, `${key}: ${p.textContent}`).toBeLessThanOrEqual(200);
    }
  });

  it('acceptance 1: the own sections (Guidance, Checks, Helper agents, Auto-accept) show one short line each', () => {
    openAll();
    for (const id of ['setting-guidance', 'setting-checks', 'setting-helpers', 'setting-auto-accept']) {
      const section = document.getElementById(id)?.closest('section') as HTMLElement;
      expect(section, id).toBeTruthy();
      const own = [...section.querySelectorAll('p.setting-explanation')].filter((p) => visible(p) && !p.closest('.setting-field'));
      expect(own.length, id).toBeLessThanOrEqual(1);
      for (const p of own) expect((p.textContent ?? '').length, `${id}: ${p.textContent}`).toBeLessThanOrEqual(200);
    }
    for (const row of document.querySelectorAll('.helper-row')) expect(shownLines(row).length, row.getAttribute('data-helper') ?? '').toBeLessThanOrEqual(1);
  });

  it('acceptance 2: a native "?" button opens the fold; Escape closes it and gives focus back', () => {
    const row = document.querySelector('.registry-field[data-key="secretScan.enabled"]') as HTMLElement;
    expect(row).not.toBeNull();
    const button = row.querySelector('.registry-help-toggle') as HTMLButtonElement;
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    expect(button.tabIndex).toBe(0);
    const region = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(region.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // Enter and Space on a native button fire its click.
    button.click();
    expect(region.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(region.textContent).toMatch(/Protects against:/);
    region.querySelector('p')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(region.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    button.click();
    // Focus came back to the button, so its tooltip shows: the first Escape only hides that (board/tips.js, capture),
    // the next one closes the fold.
    expect(document.querySelector('[role="tooltip"]:not([hidden])')).not.toBeNull();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('[role="tooltip"]:not([hidden])')).toBeNull();
    expect(region.hidden).toBe(false);
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(region.hidden).toBe(true);
  });

  it('acceptance 2: an own section folds its help the same way (Helper agents)', () => {
    const section = document.getElementById('setting-helpers')?.closest('section') as HTMLElement;
    const button = section.querySelector('.settings-section-head .registry-help-toggle') as HTMLButtonElement;
    expect(button).not.toBeNull();
    const region = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(region.hidden).toBe(true);
    button.click();
    expect(region.textContent).toMatch(/approved it for the file as it is now/);
    button.click();
    expect(region.hidden).toBe(true);
  });

  it("acceptance 3: every sentence of a row's explanation, what it protects against and its default stay in the row", () => {
    for (const c of uxView.categories)
      for (const r of c.rows) {
        const row = document.querySelector(`.registry-field[data-key="${r.key}"]`);
        if (!row) continue; // drawn in its own section: the next tests
        const all = (row.textContent ?? '').replace(/\s+/g, ' ');
        for (const s of String(r.explanation ?? '').split(/(?<=[.!?])\s+(?=[A-Z"'(`])/).filter(Boolean))
          expect(all, `${r.key}: ${s}`).toContain(s.replace(/\s+/g, ' ').trim());
        if (r.protects) expect(all, r.key).toContain(`Protects against: ${r.protects}`);
        expect(all, r.key).toMatch(r.changed ? /Changed from the default/ : /default: /);
      }
  });

  it('acceptance 3: every row is drawn under its own registry key, and a public row is never dropped', () => {
    const drawn = new Set([...document.querySelectorAll('.registry-field')].map((x) => x.getAttribute('data-key')));
    for (const key of drawn) expect(R.rowFor(key), String(key)).toBeTruthy();
    // The keys with their own section in the gear (board/settings.js OWN_SECTION and ownSection).
    const ownSection = (k: string) =>
      ['guidance', 'checksPanel.mode', 'board.mascot', 'features.cloud', 'helpers'].includes(k) ||
      k.startsWith('proposals.autoAccept.') ||
      k.startsWith('cloud.');
    for (const c of uxView.categories) for (const r of c.rows) expect(drawn.has(r.key) || ownSection(r.key), r.key).toBe(true);
  });

  it('acceptance 3: the own sections keep their whole text (Guidance, Checks, Helper agents, Auto-accept, a helper row)', () => {
    const text = (id: string) => (document.getElementById(id)?.closest('section')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text('setting-guidance')).toContain('If no check is set up, nothing reminds you.');
    expect(text('setting-checks')).toContain('Guidance in the Board & Interface tab stops other advice.');
    expect(text('setting-helpers')).toContain('a later change to the file turns it off.');
    expect(text('setting-auto-accept')).toContain('or protected paths, whatever is set here.');
    const helper = document.querySelector('[data-helper="reviewer-extra"]')?.textContent ?? '';
    for (const s of [...HELPER.text.split(/(?<=\.) /), HELPER.when]) expect(helper).toContain(s);
  });

  it('a row with no more help shows no "?" and no empty fold', () => {
    const bare = document.querySelector('[data-helper="bare"]') as HTMLElement;
    expect(bare).not.toBeNull();
    expect(bare.querySelector('.registry-help-toggle')).toBeNull();
    expect(bare.querySelector('.registry-more')).toBeNull();
  });

  // autonomi-RV16: a registry row always has its default and where it is saved, so its "?" opens those and nothing blank.
  it('a registry row with an empty explanation draws no blank help line; its "?" holds only the default and where it is saved', () => {
    const row = document.querySelector(`.registry-field[data-key="${NO_TEXT.key}"]`) as HTMLElement;
    expect(row).not.toBeNull();
    expect(shownLines(row).filter((p) => !p.closest('.registry-more'))).toEqual([]);
    const fold = row.querySelector('.registry-more') as HTMLElement;
    expect([...fold.querySelectorAll('p')].map((p) => p.className)).toEqual(['setting-meta']);
    expect(fold.textContent).toMatch(/^default: ./);
    for (const p of row.querySelectorAll('p:not(.setting-error)')) expect((p.textContent ?? '').trim()).not.toBe('');
  });

  it('a row that can weaken a guard keeps what off costs, what it protects against and what it needs in its fold', () => {
    const rows = uxView.categories.flatMap((c: { rows: any[] }) => c.rows);
    const inFold = (key: string, sel: string) => document.querySelector(`.registry-field[data-key="${key}"] .registry-more ${sel}`);
    const seen = { off: 0, protects: 0, requires: 0 };
    for (const r of rows) {
      if (!document.querySelector(`.registry-field[data-key="${r.key}"] .registry-help-toggle`)) continue;
      if (r.key.startsWith('limits.')) continue; // drawn by settingField
      if (r.protects && ++seen.protects) expect(inFold(r.key, '.registry-protects'), r.key).not.toBeNull();
      if (r.requires?.length && ++seen.requires) expect(inFold(r.key, '.registry-requires'), r.key).not.toBeNull();
      if (r.canWeaken && / Off: /.test(r.explanation) && ++seen.off) expect(inFold(r.key, '.registry-off')?.textContent, r.key).toMatch(/^Off/);
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(0);
  });

  it('the batch-queue reason is said in words on the Timeline, every other reason as it is', () => {
    // The board's scripts are strict, so an eval leaves no global: the one function, cut out of the real file.
    const code = /^function tlReasonInWords\([\s\S]*?^\}/m.exec(clientSource('board/timeline.js'))?.[0];
    const inWords = new Function(`${code}; return tlReasonInWords;`)() as (reason: unknown) => string;
    const said = inWords(BATCHED_BLOCKER);
    expect(said).toMatch(/^in the batch queue: it starts packed into one track/);
    expect(said).not.toMatch(/ravenseat|--json|\{/);
    expect(inWords('waits on A-1')).toBe('waits on A-1');
    expect(inWords(null)).toBe('');
    expect(inWords(undefined)).toBe('');
  });

  it('the rows are drawn before the tidy count; the count fills in from /api/settings?part=tidy', () => {
    expect(calls[0]).toBe('/api/settings');
    expect(calls.indexOf('/api/settings?part=tidy')).toBeGreaterThan(0);
    const tidy = document.querySelector('[data-part="tidy"]') as HTMLElement;
    expect(tidy.textContent).toMatch(/2 merged, clean worktree\(s\) \(5 MB\) and 1 merged branch/);
  });

  it('a failing settings answer shows the error state, never an empty list', async () => {
    settingsFails = true;
    try {
      (document.getElementById('settings') as HTMLButtonElement).click(); // closes
      (document.getElementById('settings') as HTMLButtonElement).click(); // opens again
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      expect(panel.textContent).toMatch(/Could not read the settings: Could not read the settings \(EACCES\)\./);
      expect(panel.querySelector('.registry-field')).toBeNull();
    } finally {
      settingsFails = false;
    }
  });
});

describe('BOARD-SETTINGS-UX-1 GET /api/settings: the rows first, the tidy count after, never a stale value (server)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'settings-ux-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function routes() {
    let tidyCalls = 0;
    const ctx = {
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: () => ({ rules: [] }),
      statistics: () => ({ data: { keyFigures: { usageToday: 0 }, models: {} } }),
      tidySummary: () => {
        tidyCalls += 1;
        return { worktrees: 1, branches: 0, size: '1 MB', command: 'ravenseat tidy' };
      },
    };
    const r = settingRoutes(ctx);
    return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), tidyCalls: () => tidyCalls };
  }

  it('the full answer does not run the tidy count; ?part=tidy runs it and sends it alone', async () => {
    seedQueue(folder);
    const r = routes();
    const full = r.get();
    expect(full.status).toBe(200);
    expect(full.body.tidy).toMatchObject({ pending: true });
    expect(full.body.tidy.command).toMatch(/ tidy$/);
    expect(full.body.registry.categories.length).toBeGreaterThan(0);
    expect(r.tidyCalls()).toBe(0);
    expect(await r.get('?part=tidy')).toEqual({ status: 200, body: { ok: true, tidy: { worktrees: 1, branches: 0, size: '1 MB', command: 'ravenseat tidy' } } });
    expect(r.tidyCalls()).toBe(1);
  });

  // autonomi-RV16: the count held the server's thread (git in every worktree); it runs in a worker thread now.
  it('the tidy count runs in a worker thread: the same figures, while this thread keeps running', async () => {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: folder, env: cleanEnvNoGit({}), encoding: 'utf8' });
    git('init', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-m', 'one');
    git('branch', 'queue/OLD-1');
    const input = { tasks: [], terminalSince: {}, config: KK.merge(KK.STANDARD, { tidy: { minAgeHours: 0 } }), gitRoot: folder, folder, command: 'ravenseat tidy' };
    let ticks = 0;
    // node:timers: the board blocks above replace the global setInterval.
    const beat = timers.setInterval(() => (ticks += 1), 5);
    const value = await tidyInWorker(input);
    timers.clearInterval(beat);
    expect(ticks).toBeGreaterThan(0);
    const { at, ...same } = tidyCount(input);
    expect(at).toBeTruthy();
    expect(same.error).toBeUndefined();
    expect(value).toMatchObject(same);
  }, 30_000);

  it('a worker that cannot start, fails or stops gives an error value, never a hang or a throw', async () => {
    const input = { command: 'ravenseat tidy' };
    const stub = (event: string, arg: unknown) => () => {
      const on: Record<string, (x: unknown) => void> = {};
      setImmediate(() => on[event](arg));
      return { on: (name: string, fn: (x: unknown) => void) => (on[name] = fn), unref() {} };
    };
    const noStart = () => {
      throw new Error('no threads left');
    };
    expect(await tidyInWorker(input, noStart)).toEqual({ error: 'no threads left', command: 'ravenseat tidy' });
    expect(await tidyInWorker(input, stub('error', new Error('git broke\nmore')))).toEqual({ error: 'git broke', command: 'ravenseat tidy' });
    expect(await tidyInWorker(input, stub('exit', 1))).toEqual({ error: 'the tidy count stopped (exit 1)', command: 'ravenseat tidy' });
  });

  it('two requests share one count, the next one uses the kept value, and a reset drops a count under way', async () => {
    const done: ((v: object) => void)[] = [];
    const s = setupData({
      CONFIG: {}, MAIN_TREE: folder, BASE: 'main', HERE: folder, GIT_ROOT: folder, FOLDER: folder,
      REAL: { FOLDER: folder, GIT_ROOT: folder },
      tidyRun: () => new Promise((resolve) => done.push(resolve)),
    });
    const [a, b] = [s.tidySummary({}, {}), s.tidySummary({}, {})];
    expect(done).toHaveLength(1);
    done[0]({ n: 1 });
    expect([await a, await b, await s.tidySummary({}, {})]).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
    s.resetSetup();
    const old = s.tidySummary({}, {});
    s.resetSetup();
    const now = s.tidySummary({}, {});
    expect(done).toHaveLength(3);
    done[2]({ n: 3 });
    expect(await now).toEqual({ n: 3 });
    done[1]({ n: 2 });
    expect(await old).toEqual({ n: 2 });
    expect(await s.tidySummary({}, {})).toEqual({ n: 3 });
  });

  /** setupData whose tidy counts give `answers` in order; `runs()` is how many counts were started. */
  function tidyWith(...answers: (() => Promise<object>)[]) {
    let runs = 0;
    const s = setupData({
      CONFIG: {}, MAIN_TREE: folder, BASE: 'main', HERE: folder, GIT_ROOT: folder, FOLDER: folder,
      REAL: { FOLDER: folder, GIT_ROOT: folder },
      tidyRun: () => answers[runs++](),
    });
    return { s, runs: () => runs };
  }

  // Fix round 1 (reviewer-tests M1): a failed count stood in Settings for five minutes.
  it('a count that ends in an error is not kept: the next call counts again', async () => {
    const { s, runs } = tidyWith(async () => ({ error: 'no threads left', command: 'ravenseat tidy' }), async () => ({ n: 2 }));
    expect(await s.tidySummary({}, {})).toEqual({ error: 'no threads left', command: 'ravenseat tidy' });
    expect(await s.tidySummary({}, {})).toEqual({ n: 2 });
    expect(await s.tidySummary({}, {})).toEqual({ n: 2 }); // the good value is kept
    expect(runs()).toBe(2);
  });

  it('a count that rejects gives a 503 with the reason, and the next request counts again', async () => {
    seedQueue(folder);
    const { s, runs } = tidyWith(() => Promise.reject(new Error('the count broke')), async () => ({ n: 2 }));
    const r = settingRoutes({
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: () => ({ rules: [] }),
      tidySummary: s.tidySummary,
    });
    const get = () => r.getSettings({}, {}, new URL('http://localhost/api/settings?part=tidy'));
    expect(await get()).toEqual({ status: 503, body: { ok: false, message: 'Could not count what tidy would remove (the count broke).' } });
    expect(await get()).toEqual({ status: 200, body: { ok: true, tidy: { n: 2 } } });
    expect(runs()).toBe(2);
  });

  it('a value changed in the queue file between two loads shows on the next load', () => {
    const r = routes();
    seedQueue(folder, { extra: { checksPanel: { mode: 'off' } } });
    expect(r.get().body.checksPanel).toBe(false);
    seedQueue(folder, { extra: { checksPanel: { mode: 'on' } } });
    expect(r.get().body.checksPanel).toBe(true);
  });

  it('an unreadable queue file gives the error answer (503 with a message), never an empty list', () => {
    const r = routes();
    expect(r.get()).toEqual({ status: 503, body: { ok: false, message: 'Could not read the settings (ENOENT).' } });
    expect(r.get('?part=tidy').status).toBe(503);
  });
});

// ---- BOARD-SETTINGS-SPEED-2: the statistics (4.5 s cold on this repo) after the rows too ----
// The ?part=stats route alone is in queueBoardSettingsSpeed.test.ts (a unit file); these need a queue file or jsdom.

describe('BOARD-SETTINGS-SPEED-2 GET /api/settings builds no statistics for the first answer (server)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'settings-speed-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function routes(statistics: () => any) {
    const setupStats: unknown[] = [];
    const r = settingRoutes({
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: (_q: unknown, stat: unknown) => {
        setupStats.push(stat);
        return { rules: [] };
      },
      statistics,
      tidySummary: () => ({}),
    });
    return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), setupStats };
  }

  it('the first answer says stats pending, usageToday null, and Setup gets no models', () => {
    seedQueue(folder);
    const r = routes(() => {
      throw new Error('the first answer must not build the statistics');
    });
    const full = r.get();
    expect(full.status).toBe(200);
    expect(full.body.stats).toEqual({ pending: true });
    expect(full.body.usageToday).toBeNull();
    expect(full.body.registry.categories.length).toBeGreaterThan(0);
    expect(r.setupStats).toEqual([{}]);
  });

  it('a setting saved while the stats part is pending shows on the next load', async () => {
    const r = routes(() => ({ data: { keyFigures: { usageToday: 1 }, models: [] } }));
    seedQueue(folder, { extra: { checksPanel: { mode: 'off' } } });
    expect(r.get().body.checksPanel).toBe(false);
    seedQueue(folder, { extra: { checksPanel: { mode: 'on' } } }); // saved while ?part=stats runs
    expect((await r.get('?part=stats')).status).toBe(200);
    expect(r.get().body.checksPanel).toBe(true);
  });
});

describe('BOARD-SETTINGS-SPEED-2 Settings fills in the statistics after the rows (board)', () => {
  const calls: string[] = [];
  /** The pending ?part=stats answers, resolved by the tests. */
  const waiting: { resolve: (v: any) => void }[] = [];

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before: () => {
        const state = { version: 'v1', data: { ...T.board(uxQueue), gitError: null, logo: false, update: null } };
        (window as any).fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/settings')) {
            calls.push(filePath);
            if (filePath.includes('part=stats')) return new Promise((resolve) => waiting.push({ resolve }));
            if (filePath.includes('part=tidy')) return { ok: true, status: 200, json: async () => ({ ok: true, tidy: TIDY }) };
            return { ok: true, status: 200, json: async () => ({ ...uxAnswer(), usageToday: null, stats: { pending: true } }) };
          }
          if (filePath.startsWith('/api/state'))
            return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  const usage = () => document.querySelector('[data-part="usage-today"]')?.textContent;
  const setupText = () => document.querySelector('[data-part="setup"]')?.textContent ?? '';
  const reopen = async () => {
    const gear = document.getElementById('settings') as HTMLButtonElement;
    if (document.querySelector('[data-part="setup"]')) gear.click(); // closes
    gear.click();
    await flush();
  };

  it('the rows show at once with "loading", then today\'s usage and the models fill in', async () => {
    await reopen();
    expect(calls[0]).toBe('/api/settings');
    expect(calls).toContain('/api/settings?part=stats');
    expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
    expect(usage()).toBe('used today: loading …');
    expect(setupText()).toContain('Model in the last tracks');
    expect(setupText()).toContain('loading …');
    waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 2.5, models: [{ model: 'opus', count: 4 }] }) });
    await flush();
    expect(usage()).toMatch(/^used today: .*2\.5/);
    expect(setupText()).toContain('opus (4)');
  });

  it('a failing ?part=stats shows its error in both places; the rest of the panel stays usable', async () => {
    await reopen();
    waiting.shift()!.resolve({ ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the statistics (EACCES).' }) });
    await flush();
    expect(usage()).toMatch(/^used today: could not read it \(.*EACCES/);
    expect(setupText()).toMatch(/could not read it \(.*EACCES/);
    expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
    expect((document.getElementById('g-maxConcurrent') as HTMLInputElement | null)?.disabled ?? false).toBe(false);
  });

  it('a part that comes after a reload is left alone: the newer load wins', async () => {
    await reopen();
    const old = waiting.shift()!;
    await reopen();
    old.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 99, models: [{ model: 'stale', count: 1 }] }) });
    await flush();
    expect(usage()).toBe('used today: loading …');
    expect(setupText()).not.toContain('stale');
    waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 3, models: [] }) });
    await flush();
    expect(usage()).toMatch(/^used today: .*3/);
    expect(setupText()).toContain('not logged yet');
  });

  // SETTINGS-STATS-WAIT-1: the last figures come at once, marked, and the page asks again until the new ones are ready.
  const answer = (body: object) => waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, ...body }) });
  const asks = () => calls.filter((c) => c.includes('part=stats')).length;
  const old = [{ model: 'opus', count: 4 }];
  /** Runs `test` with the page's timers in hand (setImmediate, which flush uses, stays real). */
  const withTimers = async (test: () => Promise<void>) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await test();
    } finally {
      vi.useRealTimers();
    }
  };

  it('figures being updated show with an updating mark, and the new ones replace them when they are ready', () =>
    withTimers(async () => {
      await reopen();
      answer({ usageToday: 2.5, models: old, updating: true });
      await flush();
      expect(usage()).toMatch(/^used today: .*2\.50 \(updating …\)$/);
      expect(setupText()).toContain('opus (4) (updating …)');
      const before = asks();
      vi.advanceTimersByTime(10_000);
      await flush();
      expect(asks()).toBe(before + 1);
      answer({ usageToday: 4.25, models: [{ model: 'opus', count: 5 }] });
      await flush();
      expect(usage()).toMatch(/^used today: .*4\.25$/);
      expect(setupText()).toContain('opus (5)');
      expect(setupText()).not.toContain('updating');
      vi.advanceTimersByTime(60_000);
      await flush();
      expect(asks()).toBe(before + 1);
    }));

  it('figures from another day (usage null) say updating, never an amount', () =>
    withTimers(async () => {
      await reopen();
      answer({ usageToday: null, models: old, updating: true });
      await flush();
      expect(usage()).toBe('used today: updating …');
      expect(setupText()).toContain('opus (4) (updating …)');
    }));

  it('figures kept after a failed build say why, and a failed ask keeps the last figures', () =>
    withTimers(async () => {
      await reopen();
      answer({ usageToday: 2.5, models: old, stale: { error: 'worker stopped', since: '2026-12-20T10:00:00Z' } });
      await flush();
      expect(usage()).toMatch(/2\.50 \(not updated: worker stopped\)$/);
      expect(setupText()).toContain('opus (4) (not updated: worker stopped)');
      await reopen();
      answer({ usageToday: null, models: old, stale: { error: 'worker stopped' } });
      await flush();
      expect(usage()).toBe('used today: not known (not updated: worker stopped)');
      await reopen();
      answer({ usageToday: 2.5, models: old, updating: true });
      await flush();
      vi.advanceTimersByTime(10_000);
      await flush();
      waiting.shift()!.resolve({ ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the statistics (EACCES).' }) });
      await flush();
      expect(usage()).toMatch(/2\.50 \(not updated: .*EACCES/);
      expect(setupText()).toContain('opus (4) (not updated: ');
    }));

  it('a closed Settings asks no more', () =>
    withTimers(async () => {
      await reopen();
      answer({ usageToday: 2.5, models: old, updating: true });
      await flush();
      const before = asks();
      (document.getElementById('settings') as HTMLButtonElement).click(); // closes
      vi.advanceTimersByTime(60_000);
      await flush();
      expect(asks()).toBe(before);
    }));

  // SETTINGS-POLL-CAP-1: figures that keep updating are asked for less and less often, and never from a hidden tab.
  it('the wait between asks grows to a fixed maximum while the figures keep updating, and the mark stays', () =>
    withTimers(async () => {
      await reopen();
      const waits: number[] = [];
      for (let n = 0; n < 8; n++) {
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        expect(usage()).toMatch(/updating …/);
        const before = asks();
        let s = 0;
        while (asks() === before && s < 200) {
          vi.advanceTimersByTime(1000);
          s += 1;
        }
        waits.push(s);
        await flush();
      }
      expect(waits).toEqual([4, 4, 4, 8, 16, 32, 60, 60]);
      answer({ usageToday: 3, models: old });
      await flush();
      expect(usage()).not.toMatch(/updating/);
    }));

  it('a hidden tab asks nothing while the figures update; shown again it asks once, at once', () =>
    withTimers(async () => {
      const show = async (hidden: boolean) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();
      };
      try {
        await reopen();
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        const before = asks();
        // Hidden and shown again before the wait is over: the wait goes on, no extra ask.
        await show(true);
        await show(false);
        expect(asks()).toBe(before);
        await show(true);
        vi.advanceTimersByTime(600_000);
        await flush();
        expect(asks()).toBe(before);
        expect(usage()).toMatch(/2\.50 \(updating …\)$/);
        await show(false);
        expect(asks()).toBe(before + 1);
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        // Closed while hidden: showing the tab asks nothing.
        await show(true);
        vi.advanceTimersByTime(60_000);
        await flush();
        (document.getElementById('settings') as HTMLButtonElement).click(); // closes
        await show(false);
        expect(asks()).toBe(before + 1);
      } finally {
        delete (document as any).hidden;
      }
    }));
});
