/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardPanelXreview.test.ts: "Reviews run by hand" in the detail panel (XR-1 board view, board/panel.js).
//
// Locks: a read-only block, shown only when /api/task gives the task's xreview runs (packs or imports); the packs with
// date and short sha, the imports with source, date and the H/M/L count, the verdict per finding ("open" without one),
// and the judge command as text to copy. No button in the block writes anything. Text is text, never markup.
// The whole board runs in jsdom with a small synthetic queue (no real data); /api/task is stubbed.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clientSource } from './boardClient';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

const CLIENT = join(__dirname, '..', '..', 'queue-board');
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

/** What /api/task gives as `xreview` per task id (lib/xreview.js runs, one task). */
const XREVIEW: Record<string, unknown> = {
  'EX-1': {
    task: 'EX-1',
    packs: [{ time: '2026-11-30T10:00:00.000Z', sha: SHA, file: 'x.md' }],
    imports: [
      { time: '2026-11-30T12:00:00.000Z', sha: SHA, source: 'second-look', count: 2, severity: { H: 1, M: 0, L: 1 }, ids: ['F-0007', 'F-0008'] },
    ],
    findings: [
      { id: 'F-0007', severity: 'H', file: 'src/a.ts', line: 4, excerpt: 'The <b>lock</b> is never released.', verdict: 'accepted' },
      { id: 'F-0008', severity: 'L', file: 'src/b.ts', line: null, excerpt: 'A name could be clearer.', verdict: null },
    ],
  },
  'EX-2': null,
};

function makeQueue() {
  const at = new Date(Date.now() - 86_400_000).toISOString();
  const task = (id: string, value: number) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value,
    content_min: 30,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: at,
  });
  return {
    created: at,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('EX-1', 9), task('EX-2', 8)],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const w = window as any;

beforeAll(async () => {
  const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html.replace(/<!doctype[^>]*>/i, '').replace(/<\/?html[^>]*>/g, '');
  sessionStorage.setItem('queue-board-key', 'testKey');
  localStorage.clear();
  w.CSS = { escape: (s: string) => String(s).replace(/["\\]/g, '\\$&') };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.setInterval = () => 0;
  w.fetch = async (filePath: string) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (filePath.startsWith('/api/state'))
        return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
      const task = /^\/api\/task\?id=([^&]+)/.exec(filePath);
      if (task) {
        const id = decodeURIComponent(task[1]);
        return { ok: true, mission: { text: '', path: null }, branch: null, description: null, sources: [], history: null, xreview: XREVIEW[id] };
      }
      return { ok: true };
    },
  });
  for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', 'board/'])
    (0, eval)(clientSource(f));
  await flush();
}, 60_000);

const panel = () => document.getElementById('panel') as HTMLElement;
async function open(id: string) {
  if (!panel().hidden) (panel().querySelector('.button-icon') as HTMLButtonElement).click();
  const b = document.querySelector(`.summary[data-id="${id}"] .summary-button`) as HTMLButtonElement;
  expect(b, id).not.toBeNull();
  b.click();
  await flush();
  expect(panel().hidden).toBe(false);
}
const block = () => panel().querySelector('.panel-xreview') as HTMLElement | null;

describe('Reviews run by hand in the panel', () => {
  it('shows the packs with date and short sha, and the imports with source, date and H/M/L', async () => {
    await open('EX-1');
    const b = block();
    expect(b).not.toBeNull();
    expect(b!.textContent).toContain('Reviews run by hand');
    const text = b!.textContent ?? '';
    expect(text).toContain(SHA.slice(0, 12));
    expect(text).not.toContain(SHA);
    expect(text).toContain('second-look');
    expect(text).toContain('H 1, M 0, L 1');
    expect(b!.querySelectorAll('time').length).toBeGreaterThanOrEqual(2);
  });

  it('gives the verdict per finding, open without one, and the text as text', async () => {
    await open('EX-1');
    const items = [...block()!.querySelectorAll('.xreview-finding')];
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('F-0007');
    expect(items[0].textContent).toContain('accepted');
    expect(items[0].textContent).toContain('src/a.ts:4');
    expect(items[0].querySelector('b')).toBeNull();
    expect(items[0].textContent).toContain('<b>lock</b>');
    expect(items[1].textContent).toContain('open');
  });

  it('has the judge command to copy and no write button', async () => {
    await open('EX-1');
    const code = [...block()!.querySelectorAll('code')].map((c) => c.textContent);
    expect(code.some((c) => /xreview judge <F-id> accepted\|false-positive\|duplicate/.test(c ?? ''))).toBe(true);
    expect(block()!.querySelectorAll('button')).toHaveLength(0);
  });

  it('is hidden when the task has no runs', async () => {
    await open('EX-2');
    expect(block()).toBeNull();
  });
});
