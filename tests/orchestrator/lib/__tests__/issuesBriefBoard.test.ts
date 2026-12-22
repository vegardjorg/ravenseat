// =============================================================
// issuesBriefBoard.test.ts: the new GitHub issues line in the morning brief (lib/morningBrief.js issuesLine and
// briefLines) and the board's issues row (queue-board/api/actions.mjs issuesPanel, issueNumbers and the issues
// actions), ISSUES-POLL-2.
//
// Locks: issues.poll off = no line and no file read; on with a fetched poll file = the line in the brief, after
// Waiting on you and never counted in it; the panel lists the issues to go through, marks the new ones and keeps a
// non-GitHub url out; the board actions run exactly the terminal's `issues import|dismiss|later` and refuse bad input.
// Unit level: no server, no child process.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { actionRoutes, issueNumbers, issuesPanel } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';

const require = createRequire(import.meta.url);
const MB = require('../../../../plugin/scripts/orchestrator/lib/morningBrief.js');
const GI = require('../../../../plugin/scripts/orchestrator/lib/githubIssues.js');

const NOW_ISO = '2026-12-18T07:00:00.000Z';
const ON = { issues: { poll: { enabled: true, interval: '1h' } } };
const OFF = { issues: { poll: { enabled: false } } };

/** A store with #3 (new), #5 (seen, left for later) and #7 (dismissed), as the timer writes it. */
function fetchedStore() {
  const list = [3, 5, 7].map((n) => ({ number: n, title: `Issue ${n}`, labels: [], author: 'someone', createdAt: NOW_ISO, updatedAt: NOW_ISO }));
  let store = GI.mergeFetched(GI.emptyStore(), list, { repo: 'owner/name', now: NOW_ISO });
  store = GI.markIssues(store, [5], 'seen').store;
  return GI.markIssues(store, [7], 'dismissed').store;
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
  fs.writeFileSync(path.join(dir, GI.BODY_DIR, GI.POLL_FILE), JSON.stringify(store));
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
    fs.writeFileSync(path.join(dir, GI.BODY_DIR, GI.POLL_FILE), '{not json');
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

describe('the board panel (issuesPanel)', () => {
  it('is empty and off with issues.poll off', () => {
    expect(issuesPanel(fetchedStore(), GI.pollSetup(OFF))).toEqual({ enabled: false, count: 0, line: null, issues: [], more: 0 });
  });

  it('lists the issues to go through, marks the new ones, and counts only new', () => {
    const p = issuesPanel(fetchedStore(), GI.pollSetup(ON));
    expect(p.enabled).toBe(true);
    expect(p.count).toBe(1);
    expect(p.line).toBe('You have 1 new issue on GitHub: ravenseat issues review');
    expect(p.issues.map((x: { number: number; new: boolean }) => [x.number, x.new])).toEqual([
      [3, true],
      [5, false],
    ]);
    expect(p.issues[0].url).toBe('https://github.com/owner/name/issues/3');
  });

  it('drops a url that is not a GitHub one', () => {
    const store = fetchedStore();
    store.issues['3'].url = 'javascript:alert(1)';
    expect(issuesPanel(store, GI.pollSetup(ON)).issues[0].url).toBeNull();
  });

  it('is an empty list on a fresh store', () => {
    const p = issuesPanel(GI.emptyStore(), GI.pollSetup(ON));
    expect(p).toMatchObject({ enabled: true, count: 0, line: null, issues: [], more: 0 });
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

  it('refuses bad numbers and an unknown import target', () => {
    const a = call({ type: 'issues-dismiss', numbers: ['--all'] });
    expect(a.r).toMatchObject({ status: 400 });
    expect(a.calls).toEqual([]);
    const b = call({ type: 'issues-import', numbers: [3], as: 'D+' });
    expect(b.r).toMatchObject({ status: 400 });
    expect(b.calls).toEqual([]);
  });
});
