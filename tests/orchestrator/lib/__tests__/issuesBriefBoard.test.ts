// =============================================================
// issuesBriefBoard.test.ts: the new GitHub issues line in the morning brief (lib/morningBrief.js issuesLine and
// briefLines) and the board's issues (queue-board/api/issues.mjs).
//
// Locks: issues.poll off = no line and no file read; on with a fetched store = the line in the brief, after Waiting on you
// and never counted in it; the demo shows no issues; the board actions run exactly the terminal's `issues import|dismiss|later|poll|every` and refuse bad input.
// Unit level: no server, no child process.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
import { getIssues, issueNumbers } from '../../../../plugin/scripts/orchestrator/queue-board/api/issues.mjs';

const require = createRequire(import.meta.url);
const MB = require('../../../../plugin/scripts/orchestrator/lib/morningBrief.js');
const GI = require('../../../../plugin/scripts/orchestrator/lib/githubIssues.js');
const ST = require('../../../../plugin/scripts/orchestrator/lib/issueStore.js');

const NOW_ISO = '2026-12-18T07:00:00.000Z';
const ON = { issues: { poll: { enabled: true, interval: '1h' } } };
const OFF = { issues: { poll: { enabled: false } } };

/** A store with #3 (new), #5 (left for later) and #7 (dismissed), as the timer writes it. */
function fetchedStore() {
  const list = [3, 5, 7].map((n) => ({ key: String(n), title: `Issue ${n}`, labels: [], author: 'someone', createdAt: NOW_ISO, updatedAt: NOW_ISO }));
  let store = ST.mergeFetched(ST.emptyStore(), 'github', list, { repo: 'owner/name', now: NOW_ISO });
  store = ST.markItems(store, ['github:5'], 'later').store;
  return ST.markItems(store, ['github:7'], 'dismissed').store;
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issues-brief-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writePoll(store: object) {
  fs.mkdirSync(path.join(dir, GI.BODY_DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, GI.BODY_DIR, ST.STORE_FILE), JSON.stringify(store));
}

const facts = (issues: string | null) =>
  MB.briefFacts({ queue: { tasks: [] }, rows: [], summary: {}, from: Date.parse(NOW_ISO) - 3_600_000, to: Date.parse(NOW_ISO), waiting: 2, issues });

describe('the brief line (issuesLine, briefLines)', () => {
  it('is null with issues.poll off, even with a poll file of new issues', () => {
    writePoll(fetchedStore());
    expect(MB.issuesLine({ config: OFF, folder: dir })).toBeNull();
    expect(MB.issuesLine({ config: {}, folder: dir })).toBeNull();
  });

  it('is null when on but nothing was fetched yet, or the file is broken', () => {
    expect(MB.issuesLine({ config: ON, folder: dir })).toBeNull();
    fs.mkdirSync(path.join(dir, GI.BODY_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir, GI.BODY_DIR, ST.STORE_FILE), '{not json');
    expect(MB.issuesLine({ config: ON, folder: dir })).toBeNull();
  });

  it('counts only the new issues when on with a fetched file', () => {
    writePoll(fetchedStore());
    expect(MB.issuesLine({ config: ON, folder: dir, cli: 'rs' })).toBe('You have 1 new issue on GitHub: rs issues review');
  });

  it('puts the line after Waiting on you and never adds it to the waiting count', () => {
    const lines = MB.briefLines(facts('You have 2 new issues on GitHub: ravenseat issues review'));
    const w = lines.findIndex((l: string) => l.startsWith('Waiting on you: 2 '));
    expect(w).toBeGreaterThan(0);
    expect(lines[w + 1]).toBe('You have 2 new issues on GitHub: ravenseat issues review');
  });

  it('has no issue line without one', () => {
    expect(MB.briefLines(facts(null)).some((l: string) => l.includes('GitHub'))).toBe(false);
    expect(MB.briefLines(facts('   ')).some((l: string) => l.includes('GitHub'))).toBe(false);
  });
});

describe('GET /api/issues', () => {
  it('answers with an empty page in the demo, whatever is on', async () => {
    const said: unknown[] = [];
    await getIssues({ demoOn: true, json: (_res: unknown, status: number, body: object) => said.push(status, body) }, null, null);
    expect(said).toEqual([200, expect.objectContaining({ ok: true, page: expect.objectContaining({ on: false, groups: [] }) })]);
  });

  it('?reach=github says public or private when gh can tell, and null when it cannot', async () => {
    const ask = async (detect: () => Promise<object>, over: object = {}) => {
      const said: Record<string, unknown>[] = [];
      const ctx = { MAIN_TREE: dir, detect, remoteUrlOf: () => 'https://github.com/acme/tool.git', json: (_res: unknown, _status: number, body: Record<string, unknown>) => said.push(body), ...over };
      await getIssues(ctx, null, null, new URL('http://127.0.0.1/api/issues?reach=github'));
      return said[0].reach;
    };
    for (const visibility of ['public', 'private']) expect(await ask(async () => ({ visibility }))).toEqual({ repo: 'acme/tool', visibility });
    expect(await ask(async () => ({ visibility: 'unknown' }))).toBeNull();
    expect(await ask(() => Promise.reject(new Error('no gh')))).toBeNull();
    expect(await ask(async () => ({ visibility: 'private' }), { demoOn: true })).toBeNull();
  });
});

describe('the board actions (issues-import, issues-dismiss, issues-later)', () => {
  it('takes only positive whole issue numbers', () => {
    expect(issueNumbers([3, '5', 3])).toEqual([3, 5]);
    for (const bad of [[], [0], [-1], [1.5], ['#3'], ['3; rm'], 'x', null, Array.from({ length: 101 }, (_, i) => i + 1)])
      expect(issueNumbers(bad)).toBeNull();
  });

  function call(b: object) {
    const calls: unknown[] = [];
    const c = {
      info: [],
      queueNow: () => ({ tasks: [] }),
      no: (message: string) => ({ status: 400, answer: { ok: false, message } }),
      run: (args: string[], what: string) => {
        calls.push([args, what]);
        return { status: 200, answer: { ok: true } };
      },
    };
    const r = actionRoutes({}).action(b, c);
    return { r, calls };
  }

  it('runs the same commands as the terminal', () => {
    expect(call({ type: 'issues-dismiss', numbers: [3] }).calls[0]).toEqual([['issues', 'dismiss', '3'], 'issues dismiss #3']);
    expect(call({ type: 'issues-later', numbers: [3, 5] }).calls[0]).toEqual([['issues', 'later', '3', '5'], 'issues later #3 #5']);
    expect(call({ type: 'issues-import', numbers: [3], as: 'task' }).calls[0]).toEqual([['issues', 'import', '3', '--as', 'task'], 'issues import #3 as task']);
    expect((call({ type: 'issues-import', numbers: [3] }).calls[0] as string[][])[0]).toEqual(['issues', 'import', '3', '--as', 'plan']);
  });

  it('takes items of any source, a fetch of one source and its interval', () => {
    const args = (b: object) => (call(b).calls[0] as unknown[])?.[0];
    expect(args({ type: 'issues-later', items: ['github:3', 'linear:ENG-1'] })).toEqual(['issues', 'later', '3', 'linear:ENG-1']);
    expect(args({ type: 'issues-fetch', source: 'linear' })).toEqual(['issues', 'poll', '--source', 'linear']);
    expect(args({ type: 'issues-every', source: 'linear', every: '1m' })).toEqual(['issues', 'every', 'linear', '1m']);
    expect(args({ type: 'issues-every', source: 'linear', every: 'default' })).toEqual(['issues', 'every', 'linear', 'default']);
    expect(args({ type: 'issues-every', source: 'github', every: 'default' })).toEqual(['settings', 'set', 'issues.poll.interval', '24h']);
    expect(args({ type: 'issues-check' })).toEqual(['issues', 'check', '--background']);
    expect(args({ type: 'issues-check', items: ['github:3', 'linear:ENG-1'] })).toEqual(['issues', 'check', '3', 'linear:ENG-1', '--background']);
    for (const bad of [
      { type: 'issues-check', items: [] },
      { type: 'issues-check', items: ['linear:--quiet'] },
      { type: 'issues-later', items: ['--all'] },
      { type: 'issues-later', items: ['github:x'] },
      { type: 'issues-later', items: ['linear:-rf'] },
      { type: 'issues-fetch', source: '--x' },
      { type: 'issues-every', source: 'github', every: '1m' },
      { type: 'issues-every', source: 'linear', every: '--by' },
    ])
      expect(call(bad), JSON.stringify(bad)).toMatchObject({ r: { status: 400 }, calls: [] });
  });

  it('turns the security check of a source off only with the yes of the dialog, and on without one', () => {
    const off = { type: 'issues-security-check', source: 'linear', on: false };
    expect(call({ ...off, on: true }).calls[0]).toEqual([['issues', 'security-check', 'linear', 'on'], 'issues security-check linear on']);
    const [args] = call({ ...off, confirm: 'trust' }).calls[0] as string[][];
    expect(args).toEqual(['issues', 'security-check', 'linear', 'off', '--by', 'owner', '--owner-said', expect.stringContaining('linear is trusted')]);
    for (const bad of [off, { ...off, confirm: true }, { ...off, on: 'false', confirm: 'trust' }, { ...off, source: '--by', confirm: 'trust' }])
      expect(call(bad), JSON.stringify(bad)).toMatchObject({ r: { status: 400 }, calls: [] });
  });

  it('refuses bad numbers and an unknown import target', () => {
    const a = call({ type: 'issues-dismiss', numbers: ['--all'] });
    expect(a.r).toMatchObject({ status: 400 });
    expect(a.calls).toEqual([]);
    const b = call({ type: 'issues-import', numbers: [3], as: 'D+' });
    expect(b.r).toMatchObject({ status: 400 });
    expect(b.calls).toEqual([]);
  });
});
