// =============================================================
// sessionStart.test.ts: lib/sessionStart.js, the queue status a new or resumed session gives (START-STATUS-1).
//
// Locks: the user's one line per queue state, Claude's lines (at most 5, the import line only when it is needed), when it
// stays silent, and that both hook files run hook-session-start.mjs on startup and resume only. The real hook process:
// hooksOutsideProject.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const S = require('../../../../plugin/scripts/orchestrator/lib/sessionStart.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const PLUGIN = path.join(__dirname, '..', '..', '..', '..', 'plugin');
const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const minAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-')));
const folderBefore = process.env.QUEUE_FOLDER;
beforeAll(() => {
  process.env.QUEUE_FOLDER = base; // L.state reads usage-limit.json there: a saved limit in the real folder must not count
});
afterAll(() => {
  if (folderBefore === undefined) delete process.env.QUEUE_FOLDER;
  else process.env.QUEUE_FOLDER = folderBefore;
  fs.rmSync(base, { recursive: true, force: true });
});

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

  it('full slots: 0 ready; a batched task is not ready yet, a proposed batched one only waits on the user', () => {
    const running = ['EX-1', 'EX-2', 'EX-3'].map((id) => task(id, { status: 'running' }));
    const tasks = [...running, task('EX-4'), task('EX-5', { batched: true }), task('EX-6', { batched: true, status: 'proposed' })];
    expect(ask(project({ 'data/queue.json': queueText({ tasks }) })).user).toBe(
      "Ravenseat: 0 ready, 3 running, 2 not ready yet, 1 waiting on you. Say 'start the queue'.",
    );
  });

  it('only a proposed task: nothing can start, so it points to what waits on the user', () => {
    const main = project({ 'data/queue.json': queueText({ tasks: [task('EX-1', { status: 'proposed' })] }) });
    expect(ask(main).user).toBe("Ravenseat: 0 ready, 0 running, 1 waiting on you. Say 'what is waiting on me'.");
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
    expect(r.user).toBe("Ravenseat: 1 ready, 0 running. Another session ran the queue 5 min ago: go on there, or say 'take over the queue' here if it is closed. This window can still add tasks, answer questions, plan, or do one task itself.");
    expect(r.claude).toContain('Another session ran the queue 5 min ago');
    for (const way of ['/ravenseat:add-to-queue', 'ravenseat resolve', '/ravenseat:plans', '/ravenseat:pick']) expect(r.claude).toContain(way);
    expect(r.user).not.toContain('start the queue');
  });

  it.each([
    ['this session holds the marker', { session_id: 'me', updated: minAgo(5) }],
    ['the marker is over two hours old', { session_id: 'other', updated: minAgo(121) }],
  ])('%s: "start the queue" as usual', (_name, cursor) => {
    expect(ask(withMarker(cursor)).user).toBe("Ravenseat: 1 ready, 0 running. Say 'start the queue'.");
  });

  it('a live marker without a session_id counts as another session', () => {
    const r = ask(withMarker({ session: 'orchestrator', updated: minAgo(5) }));
    expect(r.user).toContain('Another session ran the queue 5 min ago');
    expect(r.user).not.toContain('start the queue');
    expect(r.claude).toContain('ask before you take over');
  });

  it('a resumed session that holds a live marker has the role, and goes on when the user asks', () => {
    const { claude } = ask(withMarker({ session_id: 'me', updated: minAgo(119) }), { source: 'resume' });
    expect(claude).toContain('This session holds the orchestrator role: go on with the queue when the user asks');
    expect(claude).toContain('start nothing');
    expect(claude).not.toContain('not the orchestrator');
  });

  it('a resumed session whose own marker has expired gets the same lines as a new session', () => {
    const { claude } = ask(withMarker({ session_id: 'me', updated: minAgo(121) }), { source: 'resume' });
    expect(claude).toBe(ask(project({ ...IMPORT, 'data/queue.json': queueText({ tasks: [task('EX-1')] }) })).claude);
    expect(claude).toContain('this session is not the orchestrator');
  });

  const locked = {
    ...fs,
    readFileSync: (file: string, enc: 'utf8') => {
      if (file.endsWith('orchestrator.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return fs.readFileSync(file, enc);
    },
  };
  it.each([
    ['locked', '{}', { fsImpl: locked }],
    ['broken', '{"session_id": ', {}],
    ['not an object', 'null', {}],
  ])('orchestrator.json %s: no start hint, and Claude is told to check first', (_name, marker, over) => {
    const main = project({ 'data/queue.json': queueText({ tasks: [task('EX-1')] }), 'data/orchestrator.json': marker });
    const r = ask(main, {}, over);
    expect(r.user).toBe("Ravenseat: 1 ready, 0 running. Say 'what's in the queue'.");
    const lines = r.claude.split('\n');
    expect(lines).toHaveLength(5); // the import line too
    expect(lines[1]).not.toContain('not the orchestrator');
    expect(lines[3]).toContain('orchestrator.json could not be read');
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
    expect(lines[4]).toContain('CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md do not import CLAUDE.queue.md');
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

  it('rulesImported: .claude/CLAUDE.md counts, with paths from its own folder', () => {
    const main = project({ 'CLAUDE.queue.md': '' });
    fs.mkdirSync(path.join(main, '.claude'));
    const write = (text: string) => fs.writeFileSync(path.join(main, '.claude', 'CLAUDE.md'), text);
    write('@../CLAUDE.queue.md\n');
    expect(S.rulesImported(main)).toBe(true);
    write('@CLAUDE.queue.md\n'); // names .claude/CLAUDE.queue.md, which is not there
    expect(S.rulesImported(main)).toBe(false);
    fs.mkdirSync(path.join(main, 'plugin'));
    fs.writeFileSync(path.join(main, 'plugin', 'CLAUDE.queue.md'), '');
    write('@plugin/CLAUDE.queue.md\n'); // names .claude/plugin/, not plugin/
    expect(S.rulesImported(main)).toBe(false);
  });

  it('rulesImported: a path outside the project is never looked at', () => {
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'CLAUDE.queue.md'), '');
    const looked: string[] = [];
    const fsImpl = { ...fs, existsSync: (p: string) => (looked.push(String(p)), fs.existsSync(p)) };
    const imports = ['@../outside/CLAUDE.queue.md', `@${outside}/CLAUDE.queue.md`, '@//server.invalid/share/CLAUDE.queue.md'];
    expect(S.rulesImported(project({ 'CLAUDE.md': imports.join('\n') }), { fsImpl })).toBe(false);
    expect(looked.filter((p) => /outside|server\.invalid/.test(p))).toEqual([]);
  });

  it('uses the command and skill names of the install', () => {
    const { claude } = ask(project({ 'data/queue.json': queueText() }), {}, { cli: 'node q.mjs', skill: '/queue' });
    expect(claude).toContain('\n/queue takes over');
    expect(claude).toContain('node q.mjs handover show');
    expect(claude).toContain('node q.mjs setup --claude-md');
    expect(claude).not.toContain('ravenseat');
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
