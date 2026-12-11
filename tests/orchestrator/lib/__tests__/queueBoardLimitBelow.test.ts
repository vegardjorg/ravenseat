/**
 * @vitest-environment jsdom
 */
// LIM-BELOW (PL-FINDING-19): a slot limit below what is in use now is refused by the CLI (LIM-1, cli/cost.mjs) unless
// --below-use says it is on purpose. Before, the board showed the refusal with a CLI command to copy and had no way to
// set it anyway. Now /api/limit marks that refusal (belowUse: true), the field keeps the refusal in sight with one
// "Set it anyway" button, and only that button's call passes --below-use to `ravenseat limit`.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientSource } from './boardClient';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, belowUseRefusal } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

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
      env: childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl'), QUEUE_LOAD: 'free=50' }),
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
