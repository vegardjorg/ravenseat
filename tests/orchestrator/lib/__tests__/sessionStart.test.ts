// =============================================================
// sessionStart.test.ts: lib/sessionStart.js, the queue status a new or resumed session gives (START-STATUS-1).
//
// Locks: the user's one line per queue state, Claude's lines (at most 5, the import line only when it is needed), when it
// stays silent, and that both hook files run hook-session-start.mjs on startup and resume only. The real hook process:
// tests/orchestrator/__tests__/sessionStart-e2e.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const S = require('../../../../plugin/scripts/orchestrator/lib/sessionStart.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const PLUGIN = path.join(__dirname, '..', '..', '..', '..', 'plugin');
const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const minAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const task = (id: string, over: object = {}) => ({
  id, title: `Task ${id}`, mission: 'Do it.', class: 'K', domain: id, project: 'example', status: 'waiting', value: 5, content_min: 30,
  depends_on: [], waiting_on: [], owned_files: [], owner_db: [], shared_patch: [], added_at: minAgo(60), ...over,
});
const queueText = ({ tasks = [], ...extra }: { tasks?: object[]; guidance?: string } = {}) =>
  JSON.stringify({ created: minAgo(90), limits: { maxConcurrent: 3 }, resolved: [], projects: { example: { title: 'Example', prefixes: ['EX-'] } }, ...extra, tasks });

let n = 0;
/** A project folder (main tree, no git process) with the given files; queue.json lies in data/. */
function project(files: Record<string, string>) {
  const main = path.join(base, `p${++n}`);
  fs.mkdirSync(path.join(main, '.git'), { recursive: true });
  fs.mkdirSync(path.join(main, 'data'));
  for (const [name, text] of Object.entries({ 'queue.config.json': '{}', ...files })) fs.writeFileSync(path.join(main, name), text);
  return main;
}
const ask = (main: string, input: object = {}, over: object = {}) =>
  S.answer({ source: 'startup', session: 'me', cwd: main, agent: {}, ...input }, { main, folder: path.join(main, 'data'), env: {}, now: NOW, ...over });
const IMPORT = { 'CLAUDE.md': '# Mine\n\n@CLAUDE.queue.md\n' };

describe('the one line the user sees', () => {
  it.each(['startup', 'resume'])('%s with an empty queue: says it is empty and how to add a task', (source) => {
    const main = project({ 'data/queue.json': queueText() });
    expect(ask(main, { source }).user).toBe("Ravenseat: the queue is empty. Say 'add one task to the queue' and describe it.");
  });

  it('only finished tasks: the queue is empty', () => {
    const main = project({ 'data/queue.json': queueText({ tasks: [task('EX-1', { status: 'done' })] }) });
    expect(ask(main).user).toContain('the queue is empty');
  });

  it.each(['startup', 'resume'])('%s with work: the counts and "start the queue", on one line', (source) => {
    const tasks = [task('EX-1'), task('EX-2'), task('EX-3', { status: 'running' }), task('EX-4', { depends_on: ['EX-3'] }), task('EX-5', { status: 'proposed' })];
    const { user } = ask(project({ 'data/queue.json': queueText({ tasks }) }), { source });
    expect(user).toBe("Ravenseat: 2 ready, 1 running, 1 not ready yet, 1 waiting on you. Say 'start the queue'.");
  });

  it('nothing to start: points to what waits on the user, or to the queue', () => {
    const f = { ready: 0, running: 0, waiting: 2, proposed: 0, onYou: 1, otherMin: null };
    expect(S.userLine(f)).toBe("Ravenseat: 0 ready, 0 running, 2 not ready yet, 1 waiting on you. Say 'what is waiting on me'.");
    expect(S.userLine({ ...f, onYou: 0 })).toBe("Ravenseat: 0 ready, 0 running, 2 not ready yet. Say 'what's in the queue'.");
  });
});

describe('another live orchestrator', () => {
  const withMarker = (cursor: object, tasks: object[] = [task('EX-1')]) =>
    project({ ...IMPORT, 'data/queue.json': queueText({ tasks }), 'data/orchestrator.json': JSON.stringify(cursor) });

  it('is named in place of "start the queue"', () => {
    const r = ask(withMarker({ session: 'orchestrator', session_id: 'other', updated: minAgo(5) }));
    expect(r.user).toBe("Ravenseat: 1 ready, 0 running. Another session ran the queue 5 min ago: go on there, or say 'take over the queue' here if it is closed.");
    expect(r.claude).toContain('Another session ran the queue 5 min ago');
    expect(r.user).not.toContain('start the queue');
  });

  it.each([
    ['this session holds the marker', { session_id: 'me', updated: minAgo(5) }],
    ['the marker is over two hours old', { session_id: 'other', updated: minAgo(121) }],
  ])('%s: "start the queue" as usual', (_name, cursor) => {
    expect(ask(withMarker(cursor)).user).toBe("Ravenseat: 1 ready, 0 running. Say 'start the queue'.");
  });
});

describe('the lines Claude gets', () => {
  it('the same counts, the saved rules by reference, the skill that takes over; no import line when it is there', () => {
    const lines = ask(project({ ...IMPORT, 'data/queue.json': queueText({ tasks: [task('EX-1')] }) })).claude.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('1 ready, 0 running');
    expect(lines[1]).toContain('/ravenseat:queue takes over');
    expect(lines[1]).toContain('start nothing');
    expect(lines[2]).toContain('ravenseat handover show');
  });

  it('the rules are not imported: one more line with the fix, and never more than five', () => {
    const main = project({ 'CLAUDE.md': 'See CLAUDE.queue.md.\n', 'data/queue.json': queueText({ tasks: [task('EX-1')] }), 'data/orchestrator.json': JSON.stringify({ session_id: 'other', updated: minAgo(1) }) });
    const lines = ask(main).claude.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toContain('do not import CLAUDE.queue.md');
    expect(lines[4]).toContain('ravenseat setup --claude-md');
  });

  it('rulesImported: CLAUDE.local.md counts, and another path only when its file exists', () => {
    expect(S.rulesImported(project({ 'CLAUDE.local.md': '@CLAUDE.queue.md\r\n' }))).toBe(true);
    const other = project({ 'CLAUDE.md': '@plugin/CLAUDE.queue.md\n' });
    expect(S.rulesImported(other)).toBe(false);
    fs.mkdirSync(path.join(other, 'plugin'));
    fs.writeFileSync(path.join(other, 'plugin', 'CLAUDE.queue.md'), '');
    expect(S.rulesImported(other)).toBe(true);
  });
});

describe('silent', () => {
  const good = () => project({ 'data/queue.json': queueText({ tasks: [task('EX-1')] }) });

  it.each([
    ['a subagent', { agent: { id: 'a1' } }, {}],
    ['a compaction', { source: 'compact' }, {}],
    ['a clear', { source: 'clear' }, {}],
    ['a launched track', {}, { env: { RAVENSEAT_TASK_ID: 'EX-1' } }],
    ['a helper run', {}, { env: { RAVENSEAT_HELPER_RUN: '1' } }],
  ])('%s', (_name, input, over) => {
    const main = good();
    expect(ask(main)).not.toBeNull();
    expect(ask(main, input, over)).toBeNull();
  });

  it('a track in a linked worktree', () => {
    const main = good();
    const admin = path.join(main, '.git', 'worktrees', 'wt');
    const wt = path.join(main, 'wt');
    fs.mkdirSync(admin, { recursive: true });
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(admin, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${admin}\n`);
    expect(ask(main, { cwd: wt })).toBeNull();
  });

  it('quiet guidance', () => {
    expect(ask(project({ 'data/queue.json': queueText({ guidance: 'quiet' }) }))).toBeNull();
  });

  it('queue.json missing, broken or without a task list', () => {
    expect(ask(project({}))).toBeNull();
    for (const text of ['{"tasks": [', '', 'null', '{}', '{"tasks":{}}']) expect(ask(project({ 'data/queue.json': text })), text).toBeNull();
  });

  it('queue.json locked by another program', () => {
    const fsImpl = {
      ...fs,
      readFileSync: (file: string, enc: 'utf8') => {
        if (file.endsWith('queue.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return fs.readFileSync(file, enc);
      },
    };
    expect(ask(good(), {}, { fsImpl })).toBeNull();
  });
});

describe('the hook registration', () => {
  it.each(['hooks/hooks.json', 'settings.queue.json'])('%s: hook-session-start.mjs on startup and resume only, 10 s, fails open', (file) => {
    const groups = JSON.parse(fs.readFileSync(path.join(PLUGIN, file), 'utf8')).hooks.SessionStart as any[];
    const mine = groups.filter((g) => JSON.stringify(g).includes('hook-session-start.mjs'));
    expect(mine).toHaveLength(1);
    expect(mine[0].matcher).toBe('startup|resume');
    expect(mine[0].hooks).toHaveLength(1);
    expect(mine[0].hooks[0].timeout).toBe(10);
    expect(mine[0].hooks[0].onFailure).toBeUndefined();
  });
});
