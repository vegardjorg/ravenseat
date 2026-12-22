// =============================================================
// hookTeamSync.test.ts: the after.push step of the team hook samples linear-sync.mjs and jira-sync.mjs
// (plugin/docs/queue/hooks-examples/, HOOKS-TEAMS-1). The rest of their tests is in hookCatalog.test.ts.
//
// Locks: (1) a comment that fails part way keeps what was done before it (the link file is written after the throw),
// so the next push retries only the issues not yet commented; (2) at most 10 comments per push, the note says how many
// wait, and the next push comments the rest. Unit level: fake HTTP only, no child process, no network.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EX = '../../../../plugin/docs/queue/hooks-examples';
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PUSH1 = 'ffeeddccbbaa99887766554433221100ffeeddcc';
const PUSH2 = '0123456789abcdef0123456789abcdef01234567';

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

type Init = { method: string; body?: string };
const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** One sample: its env, how a link looks, and which issue a comment call targets. */
const SAMPLES = [
  {
    file: 'linear-sync.mjs',
    env: { LINEAR_API_KEY: 'fake-lin-api-key-123' },
    link: (n: number) => ({ issue: `ENG-${n}`, issueId: `uuid-${n}`, merged: SHA }),
    /** The issue a comment call is for, or null when the call is not a comment. */
    target: (_url: string, init: Init) => {
      const b = JSON.parse(init.body ?? '{}');
      return String(b.query ?? '').includes('commentCreate') ? String(b.variables.input.issueId) : null;
    },
    issueOf: (n: number) => `uuid-${n}`,
  },
  {
    file: 'jira-sync.mjs',
    env: { JIRA_BASE_URL: 'https://acme.atlassian.net', JIRA_EMAIL: 'bot@example.com', JIRA_API_TOKEN: 'fake-jira-token-456', JIRA_PROJECT: 'ENG' },
    link: (n: number) => ({ issue: `ENG-${n}`, merged: SHA }),
    target: (url: string, init: Init) => {
      const m = /\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(new URL(url).pathname);
      return init.method === 'POST' && m ? decodeURIComponent(m[1]) : null;
    },
    issueOf: (n: number) => `ENG-${n}`,
  },
];

/** A project folder whose link file holds merged, not yet pushed links for tasks T-01 .. T-<count>. */
function projectWith(mod: { linkFile: (root: string) => string }, link: (n: number) => object, count: number) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-teamsync-')));
  temps.push(root);
  const tasks: Record<string, object> = {};
  for (let n = 1; n <= count; n += 1) tasks[`T-${String(n).padStart(2, '0')}`] = link(n);
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  fs.writeFileSync(mod.linkFile(root), JSON.stringify({ tasks }));
  return root;
}

/** Fake HTTP: records the issue of each comment call; failOn(n) makes the n-th comment answer HTTP 500. */
function fakeSend(target: (url: string, init: Init) => string | null, failOn = 0) {
  const commented: string[] = [];
  let count = 0;
  const send = async (url: string, init: Init) => {
    const issue = target(url, init);
    if (issue === null) return reply(200, { data: {} });
    count += 1;
    if (count === failOn) return reply(500, {});
    commented.push(issue);
    return reply(201, { data: { commentCreate: { success: true } }, id: '1' });
  };
  return { commented, send };
}

const push = (root: string, sha: string) => ({ schema: 'ravenseat.hook.v1', event: 'after.push', projectRoot: root, push: { sha, branch: 'main' } });
const readTasks = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')).tasks;

// FIX-REVIEW-1812C-1. jira-sync.mjs has the same two points; another task owns that file.
describe('linear-sync.mjs writeLinks', () => {
  const quiet = { mkdirSync: () => undefined, writeFileSync: () => undefined, rename: async () => undefined, rmSync: () => undefined };

  it('gives each write its own temp file, also many in the same millisecond', async () => {
    const { writeLinks } = await import(`${EX}/linear-sync.mjs`);
    const names: string[] = [];
    const io = { ...quiet, writeFileSync: (f: string) => void names.push(f) };
    await Promise.all(Array.from({ length: 200 }, () => writeLinks('links.json', { tasks: {} }, io)));
    expect(new Set(names).size).toBe(200);
  });

  it('a cleanup that fails too does not hide why the write failed', async () => {
    const { writeLinks } = await import(`${EX}/linear-sync.mjs`);
    const fail = (m: string) => () => {
      throw new Error(m);
    };
    await expect(writeLinks('links.json', { tasks: {} }, { ...quiet, writeFileSync: fail('disk full'), rmSync: fail('cleanup busy') })).rejects.toThrow('disk full');
  });
});

describe.each(SAMPLES)('$file after.push', ({ file, env, link, target, issueOf }) => {
  it('keeps the first comment when the second fails, and the next push retries only the second', async () => {
    const mod = await import(`${EX}/${file}`);
    const root = projectWith(mod, link, 2);
    const first = fakeSend(target, 2);
    expect(await mod.run(push(root, PUSH1), { env, send: first.send, root })).toMatch(/HTTP 500$/);
    expect(first.commented).toEqual([issueOf(1)]);
    const tasks = readTasks(mod.linkFile(root));
    expect(tasks['T-01'].pushed).toBe(PUSH1);
    expect(tasks['T-02'].pushed).toBeUndefined();

    const again = fakeSend(target);
    expect(await mod.run(push(root, PUSH2), { env, send: again.send, root })).toMatch(/commented the push 0123456 on 1 issue$/);
    expect(again.commented).toEqual([issueOf(2)]);
    expect(readTasks(mod.linkFile(root))['T-02'].pushed).toBe(PUSH2);
    expect(readTasks(mod.linkFile(root))['T-01'].pushed).toBe(PUSH1);
  });

  it('comments at most 10 issues per push, says how many wait, and comments the 11th on the next push', async () => {
    const mod = await import(`${EX}/${file}`);
    const root = projectWith(mod, link, 11);
    const first = fakeSend(target);
    expect(await mod.run(push(root, PUSH1), { env, send: first.send, root })).toMatch(/commented the push ffeeddc on 10 issues \(1 on the next push\)$/);
    expect(first.commented).toEqual(Array.from({ length: 10 }, (_, i) => issueOf(i + 1)));
    expect(readTasks(mod.linkFile(root))['T-11'].pushed).toBeUndefined();

    const next = fakeSend(target);
    expect(await mod.run(push(root, PUSH2), { env, send: next.send, root })).toMatch(/commented the push 0123456 on 1 issue$/);
    expect(next.commented).toEqual([issueOf(11)]);
    const third = fakeSend(target);
    expect(await mod.run(push(root, PUSH1), { env, send: third.send, root })).toMatch(/no merged issue waits/);
    expect(third.commented).toEqual([]);
  });
});
