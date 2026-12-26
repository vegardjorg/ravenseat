// =============================================================
// Tests for lib/pluginInbox.js (PLUGIN-INBOX-1): messages from the owner's own paired chat user, through a plugin. The
// commands are recorded, not run: queueAnswer.test.ts runs the real queue command.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const IB: Any = require(`${LIB}/pluginInbox.js`);
const UHP: Any = require(`${LIB}/userHookPowers.js`);
const PP: Any = require(`${LIB}/pluginPump.js`);
const PA: Any = require(`${LIB}/pluginActions.js`);
const QL: Any = require(`${LIB}/queueLock.js`);
const AA: Any = require(`${LIB}/approvalAsk.js`);
const UH: Any = require(`${LIB}/userHooks.js`);
const QD: Any = require(`${LIB}/queueDiff.js`);

const dirs: string[] = [];
const temp = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-inbox-')));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const OWNER = '4711';
const ENTRY = { name: 'chat', plugin: 'chat', may: ['owner-answer'] };
const QUEUE = () => ({
  tasks: [
    { id: 'A-1', status: 'waiting', title: 'One' },
    { id: 'P-1', status: 'proposed', title: 'A proposal', mission: 'Do it', added_by: 'A-1' },
  ],
  question: { 'Q-1': { text: 'Blue or red?', choices: ['Blue', 'Red'] }, 'Q-2': { text: 'What name?' } },
  resolved: [] as string[],
  resolutions: {} as Any,
});
/** The events of all that is in a queue, as the reader finds them (lib/queueDiff.js), and the one of a question or a task. */
const eventsOf = (queue: Any): Any[] =>
  QD.diff({ mark: '', tasks: {}, archived: {}, open: [], resolved: [], plans: null }, { queue, plans: null, mark: 'now' }).events.filter((e: Any) => ['question.opened', 'task.created'].includes(e.name));
/** The queue a reader looks at, in memory: p.queue as it was at the last put(). */
const readerQueue = (p: Any) => {
  let n = 0;
  const look = () => ({ queue: structuredClone(p.queue), plans: null, mark: `write ${++n}` });
  let seen = look();
  return { readQueue: () => seen, put: () => void (seen = look()) };
};
const eventOf = (queue: Any, id: string) => eventsOf(queue).find((e) => (e.data.question ?? e.task) === id);

/** A data folder with a queue, a paired user and codes for what is open. */
function setup({ paired = true } = {}) {
  const folder = temp();
  const queue = QUEUE();
  const ran: string[][] = [];
  const rows: Any[] = [];
  const o: Any = { root: folder, folder, queueOf: () => queue, log: (r: Any) => rows.push(r), runOne: (args: string[]) => (ran.push(args), { status: 0 }) };
  const give = (list: unknown[], more: Any = {}, entry: Any = ENTRY) => IB.apply(entry, { list, cursor: more.cursor }, { ...o, ...more });
  const state = () => JSON.parse(fs.readFileSync(path.join(folder, IB.FILE), 'utf8')).plugins.chat;
  const codes: Record<string, string> = {};
  if (paired) {
    const { code } = IB.pair(folder, 'chat');
    give([{ messageId: 'pair-1', from: OWNER, text: code }]);
    for (const e of IB.forBatch(folder, 'chat', eventsOf(queue), queue).events) codes[e.data.question ?? e.task] = e.data.code;
    rows.length = 0;
  }
  return { folder, queue, ran, rows, give, state, codes, o };
}
const msg = (more: Any) => ({ messageId: 'm-1', from: OWNER, ...more });

describe('what the paired user can do', () => {
  it('answers with a choice, by number or by its text, and with own words', () => {
    const p = setup();
    p.give([msg({ code: p.codes['Q-1'], choice: 2 })]);
    p.give([msg({ messageId: 'm-2', code: p.codes['Q-1'].toLowerCase(), text: 'blue' })]);
    p.give([msg({ messageId: 'm-3', code: p.codes['Q-2'], text: 'Call it Raven' })]);
    expect(p.ran).toEqual([
      ['resolve', 'Q-1', '--choice', '2', '--by', 'owner'],
      ['resolve', 'Q-1', '--choice', '1', '--by', 'owner'],
      ['resolve', 'Q-2', '--answer', ' Call it Raven', '--by', 'owner'],
    ]);
    expect(p.state().replies.map((r: Any) => r.result)).toEqual(['paired', 'done', 'done', 'done']);
  });

  it('approves a proposed task, adds one as a proposal, pauses, resumes and asks for the status', () => {
    const p = setup();
    p.give([
      msg({ messageId: 1, code: p.codes['P-1'], choice: 'approve' }),
      msg({ messageId: 2, text: 'pause' }),
      msg({ messageId: 3, text: '/resume' }),
      msg({ messageId: 4, text: 'status' }),
      msg({ messageId: 5, text: 'add: Fix the login\nIt fails on Safari' }),
    ]);
    expect(p.ran.slice(0, 3)).toEqual([['approve', 'P-1', '--by', 'owner'], ['pause', '--drain', '--reason', 'Paused in chat (chat)', '--by', 'owner'], ['resume']]);
    expect(p.ran[3].slice(0, 3)).toEqual(['add', '--proposed', '--json']);
    expect(JSON.parse(p.ran[3][3])).toEqual({ id: expect.stringMatching(/^CHAT-/), title: 'Fix the login', mission: 'It fails on Safari', domain: 'chat', class: 'K', content_min: null, feature: 'Chat', added_by: 'owner in chat (chat, message 5)' });
    expect(p.state().replies.find((r: Any) => r.messageId === '4').text).toBe('Running 0, waiting 1, proposed 1, open questions 2.');
  });

  it('FAULT-PLAN-1: the status leaves out a checkpoint whose stage is not done', () => {
    const p = setup();
    p.queue.question = { ...p.queue.question, 'CP-A-1': { text: 'Continue?', after: ['A-1'] } } as Any;
    p.give([msg({ messageId: 'm-hidden', text: 'status' })]);
    p.queue.tasks[0].status = 'done';
    p.give([msg({ messageId: 'm-open', text: 'status' })]);
    const said = (id: string) => p.state().replies.find((r: Any) => r.messageId === id).text;
    expect(said('m-hidden')).toMatch(/open questions 2\.$/);
    expect(said('m-open')).toMatch(/open questions 3\.$/);
  });

  it('text that starts with a dash is never read as an option', () => {
    const p = setup();
    for (const [i, text] of ['--early', '-x', '--by', '--keep'].entries()) p.give([msg({ messageId: `d-${i}`, code: p.codes['Q-2'], text })]);
    for (const args of p.ran) expect(args.filter((x) => x.startsWith('-'))).toEqual(['--answer', '--by']);
    p.ran.length = 0;
    p.give([msg({ messageId: 'd-9', text: 'add --approved' })]);
    expect(p.ran[0].filter((x) => x.startsWith('-'))).toEqual(['--proposed', '--json']);
    expect(JSON.parse(p.ran[0][3]).title).toBe('--approved');
  });

  it('an id as long as the queue takes, or with æøå, can be answered', () => {
    const p = setup();
    const [q, t] = [`Spørsmål-${'x'.repeat(31)}`, `T-${'x'.repeat(39)}`];
    Object.assign(p.queue.question, { [q]: { text: 'Now?' } });
    p.queue.tasks.push({ id: t, status: 'proposed', title: 'Long' } as Any);
    const code = (id: string) => IB.forBatch(p.folder, 'chat', [eventOf(p.queue, id)], p.queue).events[0].data.code;
    p.give([msg({ messageId: 'l-1', code: code(q), text: 'yes' }), msg({ messageId: 'l-2', code: code(t), text: 'yes' })]);
    expect(p.ran.map((x) => x.slice(0, 2))).toEqual([['resolve', q], ['approve', t]]);
  });
});

describe('what is refused, with one log line and no change', () => {
  const cases: [string, (p: ReturnType<typeof setup>) => Any, RegExp][] = [
    ['another sender', (p) => [msg({ from: '9', code: p.codes['Q-1'], choice: 1 })], /not the paired user/],
    ['no sender', (p) => [{ messageId: 'm-1', code: p.codes['Q-1'], choice: 1 }], /no sender/],
    ['an unknown code', () => [msg({ code: 'ZZZZZZZZ', choice: 1 })], /unknown or old/],
    ['a request that is not on the list', () => [msg({ text: 'merge A-1' })], /cannot do/],
    ['no such choice', (p) => [msg({ code: p.codes['Q-1'], choice: 7 })], /no such choice/],
    ['a damaged message', () => [{ messageId: '', from: OWNER, text: 'pause' }], /damaged/],
    ['a text that is too long', () => [msg({ text: 'x'.repeat(IB.TEXT_MAX + 1) })], /too long/],
  ];
  it.each(cases)('%s', (_n, list, why) => {
    const p = setup();
    p.give(list(p));
    expect(p.ran).toEqual([]);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0].result).toBe('power-refused');
    expect(p.rows[0].detail).toMatch(why);
  });

  it('no pairing, and no owner-answer power (all and queue do not give it)', () => {
    const p = setup({ paired: false });
    p.give([msg({ text: 'pause' })]);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/no user is paired/)]);
    const q = setup();
    for (const may of [['all'], ['queue'], ['answer', 'approve'], null]) {
      q.rows.length = 0;
      q.give([msg({ text: 'pause' })], {}, { ...ENTRY, may });
      expect(q.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/no "owner-answer"/)]);
    }
    expect([...p.ran, ...q.ran]).toEqual([]);
  });

  it('a used message id', () => {
    const p = setup();
    p.give([msg({ code: p.codes['Q-1'], choice: 1 })]);
    p.rows.length = 0;
    p.give([msg({ code: p.codes['Q-2'], text: 'again' })]);
    expect(p.ran).toHaveLength(1);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/message id is used/)]);
  });

  it('a question that was answered on the board a moment before: no change, and the plugin is told so', () => {
    const p = setup();
    p.queue.resolved.push('Q-1');
    p.give([msg({ code: p.codes['Q-1'], choice: 1 })]);
    // Answered between the read and the command: the command itself says so.
    p.give([msg({ messageId: 'm-2', code: p.codes['Q-2'], text: 'x' })], { runOne: () => ({ status: IB.EXIT_ANSWERED }) });
    expect(p.ran).toEqual([]);
    expect(p.rows).toHaveLength(2);
    expect(p.state().replies.slice(-2).map((r: Any) => r.result)).toEqual(['answered', 'answered']);
  });

  it('a question that was changed after it was sent: its code is old', () => {
    const p = setup();
    p.queue.question['Q-1'] = { text: 'Delete it all?', choices: ['Blue', 'Red'] };
    p.give([msg({ code: p.codes['Q-1'], choice: 1 })]);
    expect(p.ran).toEqual([]);
    expect(p.rows[0].detail).toMatch(/unknown or old/);
  });

  it.each([
    ['the files an answer gives', 'Q-1', (q: Any) => (q.question['Q-1'].actions = { Blue: { task: 'A-1', addFiles: ['src/a.js'] } })],
    ['the command in if_yes', 'Q-1', (q: Any) => (q.question['Q-1'].if_yes = 'edit A-1 --add-files src/a.js --by owner')],
    ['the recommended choice', 'Q-1', (q: Any) => (q.question['Q-1'].recommendation = 'Red')],
    ['the owned files', 'P-1', (q: Any) => (q.tasks[1].owned_files = ['src/a.js'])],
    ['the shared files', 'P-1', (q: Any) => (q.tasks[1].shared_patch = ['src/a.js'])],
    ['the done command', 'P-1', (q: Any) => (q.tasks[1].done_when = 'node x.mjs')],
    ['a line added to the mission', 'P-1', (q: Any) => (q.tasks[1].bonus = [{ text: 'And this' }])],
  ])('a code is old when this was changed after it was sent: %s', (_what, id, change) => {
    const p = setup();
    change(p.queue);
    p.give([msg({ code: p.codes[id], choice: id === 'P-1' ? 'yes' : 1 })]);
    expect(p.ran).toEqual([]);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/unknown or old/)]);
  });

  it('a log line and a reply never hold the sender, the text, a path or a link', () => {
    const p = setup();
    p.give([msg({ from: '555-private', text: 'fake-secret-text' }), msg({ code: p.codes['Q-2'], text: 'fake-secret-text' })], { runOne: () => ({ status: 1, stderr: `${p.folder} http://127.0.0.1:1?k=fake-key` }) });
    const all = JSON.stringify([p.rows, p.state().replies]);
    expect(p.rows).toHaveLength(2);
    for (const x of ['555-private', 'fake-secret-text', '127.0.0.1', 'fake-key', 'rs-inbox-']) expect(all).not.toContain(x);
  });
});

describe('never a push, a merge flag, a setting, a protected file or a plugin', () => {
  it('no text becomes such a command, and the answer text push is only an answer', () => {
    const p = setup();
    const words = ['push', 'git push', 'merge A-1 --allow-guard', 'set A-1 done', 'settings push.mode auto', 'plugins enable x', 'edit A-1 --add-files CLAUDE.md', 'pause --merges', 'resume A-1', 'resolve Q-1 --choice 1'];
    p.give(words.map((text, i) => msg({ messageId: `w-${i}`, text })));
    expect(p.ran).toEqual([]);
    expect(p.rows).toHaveLength(words.length);
    p.give([msg({ messageId: 'last', code: p.codes['Q-2'], text: 'push' })]);
    expect(p.ran).toEqual([['resolve', 'Q-2', '--answer', ' push', '--by', 'owner']]);
    expect(fs.readdirSync(p.folder).filter((f) => f.includes('push'))).toEqual([]);
  });

  it('a held command line and a grant with a protected file are for the board; a free file is not', () => {
    const act = (f: string) => ({ text: 'Which?', choices: ['Yes, add', 'No'], actions: { 'Yes, add': { task: 'A-1', addFiles: [f] } } });
    const queue: Any = { question: { 'ask-1': { text: 'Run?', choices: ['Run it', 'Leave it'] }, 'Q-P': act('hooks/hooks.json'), 'Q-C': act('CLAUDE.md'), 'Q-F': act('src/a.js') }, resolved: [], resolutions: {} };
    const no = (id: string, o: Any) => IB.chatRefusal(queue, [id], { protectedPaths: ['hooks/'], ...o })?.code ?? null;
    expect(no('ask-1', { choice: '1' })).toBe(IB.EXIT_REFUSED);
    expect(no('ask-1', { answer: ' run it now' })).toBe(IB.EXIT_REFUSED);
    expect(no('ask-1', { choice: '2' })).toBeNull();
    expect(no('Q-P', { choice: '1' })).toBe(IB.EXIT_REFUSED);
    expect(no('Q-P', { answer: 'yes, add (note: x)' })).toBe(IB.EXIT_REFUSED);
    expect(no('Q-P', { choice: '2' })).toBeNull();
    expect(no('Q-C', { choice: '1' })).toBe(IB.EXIT_REFUSED);
    expect(no('Q-F', { choice: '1' })).toBeNull();
    queue.resolved.push('Q-F');
    expect(no('Q-F', { choice: '1' })).toBe(IB.EXIT_ANSWERED);
  });

  it('an answer that gives a whole folder is for the board, protected or not', () => {
    const queue = (f: string): Any => ({ question: { Q: { text: 'Which?', choices: ['Yes, add', 'No'], actions: { 'Yes, add': { task: 'A-1', addFiles: ['src/a.js', f] } } } }, resolved: [], resolutions: {} });
    for (const f of ['src/', 'src\\', './', '']) expect(IB.chatRefusal(queue(f), ['Q'], { choice: '1', protectedPaths: [] })?.code, f).toBe(IB.EXIT_REFUSED);
    expect(IB.chatRefusal(queue('src/[id]/b.js'), ['Q'], { choice: '1', protectedPaths: [] })).toBeNull();
  });

  it.each([
    ['its text alone gives a protected file', { text: 'Grant hooks/a.js to A-1?', choices: ['Grant the file', 'Leave it'] }, true],
    ['its text alone gives a whole folder', { text: 'Grant src/ to A-1?', choices: ['Grant the file', 'Leave it'] }, true],
    ['its text alone gives an ordinary file', { text: 'Grant src/a.js to A-1?', choices: ['Grant the file', 'Leave it'] }, false],
    ['its text gives a path that cannot be read', { text: 'Grant ../a.js to A-1?', choices: ['Grant the file', 'Leave it'] }, true],
    ['if_yes of the recommended choice gives a protected file', { text: 'Which?', choices: ['Add it', 'No'], recommendation: 'Add it', if_yes: 'ravenseat edit A-1 --add-files hooks/a.js --by owner' }, true],
    ['if_yes of the recommended choice gives an ordinary file', { text: 'Which?', choices: ['Add it', 'No'], recommendation: 'Add it', if_yes: 'ravenseat edit A-1 --add-files src/a.js --by owner' }, false],
  ])('a question with no action where %s: for the board is %#', (_what, q, board) => {
    const queue: Any = { question: { Q: q }, resolved: [], resolutions: {} };
    const no = (o: Any) => IB.chatRefusal(queue, ['Q'], { protectedPaths: ['hooks/'], ...o })?.code ?? null;
    for (const o of [{ choice: '1' }, { choice: q.choices[0] }, { answer: ` ${q.choices[0]} (note)` }]) expect(no(o), JSON.stringify(o)).toBe(board ? IB.EXIT_REFUSED : null);
    expect(no({ choice: '2' })).toBeNull();
  });

  // The text of an answer is never a reason to refuse it: it opens no file (queueAnswer.test.ts, the grant rules).
  it.each([
    'put it in src/components/',
    'GET /api/users/',
    'tokens/secrets',
    'yes/no',
    'Change src/a.js',
    'Change hooks/a.js, also CLAUDE.md and .env',
    'Add workflows/deploy.yml',
  ])('an answer goes through, as a choice, a recommendation or own words: %s', (text) => {
    const queue: Any = {
      question: { C: { text: 'Which?', choices: [text, 'Leave it'] }, R: { text: 'How?', recommendation: text }, W: { text: 'How?' }, N: { text: 'Which?', choices: ['Blue', 'Red'] } },
      resolved: [],
      resolutions: {},
    };
    const asked: [string, Any][] = [['C', { choice: '1' }], ['C', { choice: text }], ['R', { choice: '1' }], ['R', { choice: 'yes' }], ['W', { answer: ` ${text}` }], ['C', { answer: text }], ['N', { choice: '1', answer: text }]];
    for (const [id, o] of asked) expect(IB.chatRefusal(queue, [id], { protectedPaths: ['hooks/', 'CLAUDE.md'], ...o }), `${id} ${JSON.stringify(o)}`).toBeNull();
  });

  it.each([
    ['a protected file', { owned_files: ['.claude/settings.json'] }, true],
    ['a file the project protects', { owned_files: ['src/a.js', 'hooks/a.js'] }, true],
    ['a protected file as a shared one', { shared_patch: ['CLAUDE.md'] }, true],
    ['a protected file as a hotspot', { hotspot_patch: ['package.json'] }, true],
    ['a migration', { owned_files: ['supabase/migrations/20260101000000_x.sql'] }, true],
    ['a file with secrets', { owned_files: ['.env'] }, true],
    ['a whole folder', { owned_files: ['src/'] }, true],
    ['a shared folder', { shared_patch: ['src/'] }, true],
    ['a done command', { done_when: 'node x.mjs' }, true],
    ['files that are no list', { owned_files: 'src/a.js' }, true],
    ['ordinary files', { owned_files: ['src/a.js', 'app/[id]/page.tsx'], shared_patch: ['docs/b.md'] }, false],
    ['no files', {}, false],
  ])('an approval of a task with %s: for the board is %#', (_what, more, board) => {
    const queue: Any = { tasks: [{ id: 'P-1', status: 'proposed', title: 'x', ...more }] };
    expect(IB.approveRefusal(queue, ['P-1'], { protectedPaths: ['hooks/', '.claude/', 'CLAUDE.md', 'package.json'] })?.code ?? null).toBe(board ? IB.EXIT_REFUSED : null);
  });

  it('an approval of a task that is gone, or approved already, or of two at once, changes nothing', () => {
    const queue: Any = { tasks: [{ id: 'P-1', status: 'proposed' }, { id: 'P-2', status: 'proposed' }, { id: 'A-1', status: 'waiting' }] };
    expect(IB.approveRefusal(queue, ['A-1']).code).toBe(IB.EXIT_ANSWERED);
    expect(IB.approveRefusal(queue, ['gone']).code).toBe(IB.EXIT_REFUSED);
    expect(IB.approveRefusal(queue, ['P-1', 'P-2']).code).toBe(IB.EXIT_REFUSED);
  });

  it('an approval in chat is no owner approval for the grant rules', () => {
    const { ownerApproved } = require(`${LIB}/grantDecision.js`);
    const task = { status: 'waiting', approved: '2026-12-24T08:00:00.000Z' };
    expect(ownerApproved({ ...task, approved_by: 'owner' })).toBe(true);
    expect(ownerApproved({ ...task, approved_by: IB.whoText({ service: 'chat', messageId: '1' }) })).toBe(false);
  });
});

it('ravenseat wait wakes on what the core records for a chat user, not on a --by that only looks like one', () => {
  const OW = require(`${LIB}/ownerWait.js`);
  const like = IB.whoText({ service: 'chat', messageId: '1' });
  const base = OW.snapshot({ tasks: [] });
  const actions = (queue: Any) => OW.ownerActions({ tasks: [], ...queue }, base);
  const answer = (more: Any) => ({ resolutions: { Q: { time: '2026-12-24T08:00:00.000Z', answer: 'x', ...more } } });
  // As cli/owner.mjs stores an answer from a chat, and as planOf adds a task.
  expect(actions(answer({ by: 'owner', via: { service: 'chat', messageId: '1' } }))).toEqual([{ action: 'resolve', id: 'Q' }]);
  expect(actions({ tasks: [{ id: 'CHAT-1', added_by: like }] })).toEqual([{ action: 'add', id: 'CHAT-1' }]);
  expect(actions(answer({ by: like }))).toEqual([]);
  expect(actions({ changelog: [{ nr: 1, by: like, action: 'edit', changes: [{ id: 'A-1' }] }] })).toEqual([]);
});

describe('pairing', () => {
  it('the sender of the code is paired, once, within its time; unpair forgets it', () => {
    const p = setup({ paired: false });
    const old = IB.pair(p.folder, 'chat', { now: Date.now() - IB.PAIR_MS - 1 }).code;
    p.give([msg({ text: old })]);
    expect(p.state().paired).toBeNull();
    const { code } = IB.pair(p.folder, 'chat');
    expect(code).toMatch(/^[2-9A-Z]{8}$/);
    p.give([msg({ messageId: 'm-2', text: `/start ${code}` })]);
    expect(p.state()).toMatchObject({ paired: OWNER, pair: null });
    p.give([msg({ messageId: 'm-3', from: '9', text: code })]);
    expect(p.state().paired).toBe(OWNER);
    expect(IB.unpair(p.folder, 'chat')).toEqual({ ok: true, was: true });
    expect(p.state()).toMatchObject({ paired: null, codes: {} });
    expect(IB.listens(p.folder, 'chat')).toBe(false);
  });

  it('another user who pairs starts with nothing of the one before; the same user keeps it', () => {
    const p = setup();
    p.give([msg({ messageId: 'm-1', text: 'status' })], { cursor: 5 });
    p.give([msg({ messageId: 'm-2', text: 'pause' })], { runOne: () => ({ status: 1 }) });
    const before = p.state();
    expect(before).toMatchObject({ used: ['pair-1', 'm-1'], tries: { 'm-2': 1 } });
    p.give([msg({ messageId: 'm-3', text: IB.pair(p.folder, 'chat').code })]);
    expect(p.state()).toMatchObject({ paired: OWNER, used: ['pair-1', 'm-1', 'm-3'], tries: { 'm-2': 1 }, codes: before.codes });
    p.give([msg({ messageId: 'm-4', from: '9', text: IB.pair(p.folder, 'chat').code })]);
    expect(p.state()).toMatchObject({ paired: '9', used: ['m-4'], codes: {}, replies: [{ messageId: 'm-4', result: 'paired' }] });
    expect(p.state().tries).toEqual({});
    // The old user, and an old code from the new one.
    p.give([msg({ messageId: 'm-5', text: 'pause' }), msg({ messageId: 'm-6', from: '9', code: p.codes['Q-1'], choice: 1 })]);
    expect(p.ran).toEqual([]);
  });

  it('the pair code is not in the file, and the plugin still pairs with it', () => {
    const p = setup({ paired: false });
    const { code } = IB.pair(p.folder, 'chat');
    expect(fs.readFileSync(path.join(p.folder, IB.FILE), 'utf8')).not.toContain(code);
    expect(IB.listens(p.folder, 'chat')).toBe(true);
    p.give([msg({ messageId: 'n-1', from: '9', text: 'ZZZZZZZZ' })]);
    expect(p.state().paired).toBeNull();
    p.give([msg({ messageId: 'n-2', text: ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}` })]);
    expect(p.state()).toMatchObject({ paired: OWNER, pair: null });
  });

  it('pair and unpair say try again and change nothing while another process has the inbox', async () => {
    const { pairMain } = await import('../../../../plugin/scripts/orchestrator/cli/pluginCommand.mjs');
    const p = setup();
    const dir = path.join(p.folder, '.ravenseat', 'hooks', 'chat');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run.js'), '// plugin\n');
    const hooks = { 'question.opened': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], timeoutSec: 5, required: false, may: ['owner-answer'] }] };
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'chat', version: '1.0.0', title: 'Chat', run: ['node', 'run.js'], events: ['question.opened'] }));
    const before = p.state();
    const lock = path.join(p.folder, 'plugin-inbox.lock');
    const got = QL.acquire(lock, { waitMs: 0, meta: { command: 'test' } });
    const acquire = QL.acquire;
    try {
      QL.acquire = (d: string, o: Any) => acquire(d, { ...o, waitMs: 0 });
      for (const mode of ['pair', 'unpair'] as const) {
        const lines: string[] = [];
        expect(pairMain({ mode, name: 'chat' }, { root: p.folder, folder: p.folder, cfg: { hooks }, out: (l) => lines.push(l) }), mode).toBe(1);
        expect(lines, mode).toEqual([expect.stringMatching(/Nothing was changed: try again/)]);
      }
    } finally {
      QL.acquire = acquire;
      QL.release(lock, got.me);
    }
    expect(p.state()).toEqual(before);
  });

  it('a plugin is refused calling plugins pair; unpair is not its to refuse', () => {
    const p = setup();
    const admit = (args: string[], may: string[]) =>
      PA.admit({ args, name: 'chat', cwd: p.folder, root: p.folder, main: p.folder, folder: p.folder, hooks: { '*': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], may }] } }).refuse;
    expect(admit(['plugins', 'pair', 'chat'], ['all'])).toMatch(/only you can/);
    expect(admit(['hooks', 'pair', 'chat'], ['queue'])).toMatch(/only you can/);
  });

  it('a track is refused, and the command shows the code to the owner', async () => {
    const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
    const root = temp();
    const lines: string[] = [];
    const dir = path.join(root, '.ravenseat', 'hooks', 'chat');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run.js'), '// plugin\n');
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'chat', version: '1.0.0', title: 'Chat', run: ['node', 'run.js'], events: ['question.opened'] }));
    const hooks = (may: string[]) => ({ 'question.opened': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], timeoutSec: 5, required: false, may }] });
    const at = { cfg: { hooks: hooks(['owner-answer']) }, root, folder: root, interactive: true, out: (l: string) => lines.push(l) } as Any;
    for (const sub of ['pair', 'unpair']) expect(await hooksMain([sub, 'chat'], { ...at, trackHere: 'queue/A-1' })).toBe(1);
    expect(lines.every((l) => /track worktree/.test(l))).toBe(true);
    expect(fs.existsSync(path.join(root, IB.FILE))).toBe(false);
    expect(await hooksMain(['pair'], at)).toBe(2);
    lines.length = 0;
    expect(await hooksMain(['pair', 'nobody'], at)).toBe(1);
    expect(lines.join()).toMatch(/There is no plugin named nobody/);
    expect(await hooksMain(['pair', 'chat'], { ...at, cfg: { hooks: hooks(['all']) } })).toBe(1);
    expect(fs.existsSync(path.join(root, IB.FILE))).toBe(false);
    lines.length = 0;
    expect(await hooksMain(['pair', 'chat', '--by', 'owner'], at)).toBe(0);
    expect(lines[0]).toMatch(/ [2-9A-Z]{8}$/);
    expect(await hooksMain(['unpair', 'chat'], at)).toBe(0);
    expect(IB.listens(root, 'chat')).toBe(false);
    // Without a terminal the power stands on the line, so the push guard reads the line and asks the owner.
    lines.length = 0;
    const piped = { ...at, interactive: false };
    for (const more of [[], ['--by', 'owner']]) expect(await hooksMain(['pair', 'chat', ...more], piped)).toBe(2);
    expect(lines.join()).toMatch(/needs --may owner-answer/);
    expect(await hooksMain(['pair', 'chat', '--may', 'all'], piped)).toBe(2);
    expect(await hooksMain(['pair', 'chat', '--by', 'claude'], piped)).toBe(2);
    expect(IB.listens(root, 'chat')).toBe(false);
    expect(await hooksMain(['pair', 'chat', '--may', 'owner-answer', '--by', 'owner'], piped)).toBe(0);
    expect(IB.listens(root, 'chat')).toBe(true);
  });

  describe('a removed plugin leaves no paired user for the next one with its name', () => {
    const installed = () => {
      const p = setup();
      const dir = path.join(p.folder, '.ravenseat', 'hooks', 'chat');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'run.js'), '// plugin\n');
      fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'chat', version: '1.0.0', title: 'Chat', run: ['node', 'run.js'], events: ['question.opened'] }));
      const configFile = path.join(p.folder, 'queue.config.json');
      fs.writeFileSync(configFile, JSON.stringify({ hooks: { 'question.opened': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], may: ['owner-answer'] }] } }));
      expect(IB.listens(p.folder, 'chat')).toBe(true);
      return { ...p, configFile, lines: [] as string[] };
    };

    it('removed on the board', async () => {
      const { pluginAction } = await import('../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs');
      const p = installed();
      const r = await pluginAction({ do: 'remove', name: 'chat', discardEdits: true }, { root: p.folder, configFile: p.configFile, folder: p.folder } as Any);
      expect(r.answer).toMatchObject({ ok: true });
      expect(IB.listens(p.folder, 'chat')).toBe(false);
      expect(p.state()).toMatchObject({ paired: null, codes: {}, used: [] });
    });

    it('removed with the command', async () => {
      const { hooksMain } = await import('../../../../plugin/scripts/orchestrator/cli/hooks.mjs');
      const p = installed();
      expect(await hooksMain(['remove', 'chat', '--discard-edits'], { cfg: {}, root: p.folder, folder: p.folder, configFile: p.configFile, interactive: false, out: (l: string) => p.lines.push(l) } as Any), p.lines.join()).toBe(0);
      expect(IB.listens(p.folder, 'chat')).toBe(false);
    });

    it('a user that cannot be forgotten now is said, and a second try works', async () => {
      const PF: Any = require(`${LIB}/pluginFetch.js`);
      const p = installed();
      const o = { root: p.folder, configFile: p.configFile, folder: p.folder };
      const lock = path.join(p.folder, 'plugin-inbox.lock');
      const got = QL.acquire(lock, { waitMs: 0, meta: { command: 'test' } });
      const r = await PF.removePlugin('chat', { discardEdits: true }, o);
      QL.release(lock, got.me);
      expect(r).toMatchObject({ ok: false, line: expect.stringMatching(/is off .*could not be forgotten.*plugins unpair chat/) });
      expect(r.line).not.toMatch(/Nothing was changed/);
      expect((await PF.removePlugin('chat', { discardEdits: true }, o)).ok).toBe(true);
      expect(IB.listens(p.folder, 'chat')).toBe(false);
    }, 20_000);

    it('a plugin that never had one gets no state file', () => {
      const folder = temp();
      expect(IB.forget(folder, 'chat')).toBe(true);
      expect(fs.readdirSync(folder)).toEqual([]);
    });
  });
});

describe('Claude gives owner-answer, and pairs, only on the yes of the owner in chat', () => {
  const R = 'raven' + 'seat';
  const LINK = 'https://github.com/acme/chat';
  const held: Record<string, string[]> = { chat: ['owner-answer'], notes: ['queue'] };
  const pluginMay = (name: string | null) => (name === null ? Object.values(held).flat() : (held[name] ?? []));
  const now = Date.parse('2026-12-24T09:00:00Z');
  const find = (command: string, o: object = {}) => AA.overrideFinding(command, { ask: false, boardPort: 2000, pluginMay, now, ...o });

  it.each([
    `${R} plugins add ./x --yes --may owner-answer`,
    `${R} hooks add ${LINK} --yes --may "approve, owner-answer"`,
    `${R} plugins update notes --yes --may owner-answer`,
    `${R} plugins update chat --yes`,
    `${R} plugins pair chat`,
    `${R} hooks pair chat --by owner`,
    `${R} plugins pair chat --may owner-answer`,
    `node plugin/scripts/orchestrator/queue.mjs plugins pair chat`,
    `${R} heavy -- ${R} plugins pair chat`,
    `N=chat; ${R} plugins pair $N`,
    `X="pair chat"; ${R} plugins $X`,
    `S=pa; ${R} plugins ${'$'}{S}ir chat`,
  ])('asks: %s', (command) => {
    expect(find(command), command).toMatchObject({ decision: 'ask', rule: 'plugin-power', approval: true });
  });

  it.each([`echo chat | xargs ${R} plugins pair`, `eval "${R} plugins pair chat"`, `echo "${R} plugins pair chat" | sh`])('asks about a line it cannot read in full: %s', (command) => {
    expect(find(command)?.decision, command).toBe('ask');
  });

  it.each([`${R} plugins unpair chat`, `${R} plugins pair --help`, `${R} plugins remove chat`, `${R} plugins add ./pair --yes --may approve`, `${R} plugins test chat`, `git commit -m "docs: ${R} plugins pair chat"`])('asks nothing: %s', (command) => {
    expect(find(command), command).toBeNull();
  });

  it('goes through on a clear yes of the owner, and not on one to another plugin', () => {
    const at = (text: string) => ({ ownerLine: { text, key: 'u-1', at: now - 60_000 } });
    const pair = (text: string) => find(`${R} plugins pair chat --may owner-answer --by owner --owner-said "${text}"`, at(text));
    expect(pair('Yes, give chat owner-answer')?.decision).not.toBe('ask');
    expect(pair('Yes, give notes owner-answer')?.decision).toBe('ask');
    expect(pair('Why does chat need owner-answer?')?.decision).toBe('ask');
  });

  it('the push guard itself asks about each command that gives the right or pairs with no terminal', async () => {
    (globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
    const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const root = temp();
    const HK = require(`${LIB}/clients/index.js`).clientFor().hooks;
    const k = { baseBranch: 'main', branchPrefix: 'queue/', root, guards: {}, hooks: {}, plugins: { chat: { on: true, may: ['owner-answer'] } } };
    const decide = (command: string) =>
      decideShell(HK.read({ tool_name: 'Bash', tool_input: { command }, cwd: root }), { k, git: () => null, dataFolder: () => root, configFile: () => path.join(root, 'queue.config.json'), env: {}, logSecretRead: () => undefined } as Any);
    for (const c of ['plugins add ./x --yes --may owner-answer', 'plugins update chat --yes', 'plugins pair chat --may owner-answer', 'plugins pair chat --may owner-answer --by owner'])
      expect(await decide(`${R} ${c}`), c).toMatchObject({ decision: 'ask', rule: 'plugin-power' });
    // A bare pair, also when a program gives it the terminal its own check looks for.
    for (const c of [`${R} plugins pair chat`, `winpty ${R} plugins pair chat`, `cmd /c start ${R} plugins pair chat`, `cmd.exe /c "start ${R} plugins pair chat"`, `cmd /c start "" /wait ${R} plugins pair chat`])
      expect((await decide(c)).decision, c).toBe('ask');
    expect((await decide(`${R} plugins unpair chat`)).decision).toBeNull();
  });
});

describe('RAVENSEAT_CHAT is only the core\'s', () => {
  it('a plugin that sets or inherits it is recorded as the plugin', () => {
    const root = temp();
    fs.mkdirSync(path.join(root, '.git'));
    const env: Any = { [IB.CHAT_ENV]: 'chat:12', [UH.ACTOR_ENV]: 'chat' };
    const hooks = { 'after.merge': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], may: ['queue'] }] };
    expect(IB.chatOf(env)).toEqual({ service: 'chat', messageId: '12' });
    expect(PA.atCli({ args: ['approve', 'P-1'], cwd: root, root, main: root, folder: root, hooks, env }).by).toBe('hook:chat');
    expect(IB.chatOf(env)).toBeNull();
    expect(PP.readerEnv({ PATH: 'p', [IB.CHAT_ENV]: 'chat:12' })).toEqual({ PATH: 'p' });
  });
});

describe('failures', () => {
  it('the command fails: the id is not used and the cursor stays, three times at most', () => {
    const p = setup();
    const fail = { runOne: () => ({ status: 1 }), cursor: 'c-2' };
    const m = msg({ code: p.codes['Q-1'], choice: 1 });
    p.give([m], fail);
    p.give([m], fail);
    expect(p.state()).toMatchObject({ cursor: null, tries: { 'm-1': 2 } });
    expect(p.state().used).not.toContain('m-1');
    p.give([m], fail);
    expect(p.state()).toMatchObject({ cursor: 'c-2', tries: {} });
    expect(p.state().used).toContain('m-1');
    expect(p.state().replies.at(-1).result).toBe('failed');
    expect(p.rows.map((r) => r.result)).toEqual(['power-failed', 'power-failed', 'power-failed']);
  });

  it('the messages after one that is given again wait for it, so they are done in the order they were sent', () => {
    const p = setup();
    const batch = [msg({ messageId: 'o-1', text: 'status' }), msg({ messageId: 'o-2', text: 'pause' }), msg({ messageId: 'o-3', text: 'resume' })];
    const run = (status: number) => ({ cursor: 'c-3', runOne: (args: string[]) => (p.ran.push(args), { status }) });
    p.give(batch, run(1));
    expect(p.ran.map((x) => x[0])).toEqual(['pause']);
    expect(p.state()).toMatchObject({ cursor: null, used: ['pair-1', 'o-1'], tries: { 'o-2': 1 } });
    p.give(batch, run(0));
    expect(p.ran.map((x) => x[0])).toEqual(['pause', 'pause', 'resume']);
    expect(p.state()).toMatchObject({ cursor: 'c-3', used: ['pair-1', 'o-1', 'o-2', 'o-3'] });
    // One that is given up does not hold the next ones.
    const q = setup();
    for (let i = 0; i < IB.TRIES_MAX; i += 1) q.give(batch.slice(1), { cursor: 'c-3', runOne: (args: string[]) => (q.ran.push(args), { status: args[0] === 'pause' ? 1 : 0 }) });
    expect(q.ran.map((x) => x[0])).toEqual(['pause', 'pause', 'pause', 'resume']);
    expect(q.state().cursor).toBe('c-3');
  });

  it('an add that was saved but failed after it is not added again', () => {
    const p = setup();
    const m = msg({ text: 'add Fix the login\nIt fails' });
    const saved: Any[] = [];
    p.give([m], { runOne: (args: string[]) => (saved.push(JSON.parse(args[3])), { status: null }) });
    p.give([m], { runOne: (args: string[]) => (saved.push(JSON.parse(args[3])), { status: null }) });
    expect(saved[0].id).toMatch(/^CHAT-[2-9A-Z]{8}$/);
    expect(saved[1].id).toBe(saved[0].id);
    p.queue.tasks.push({ ...saved[0], status: 'proposed' });
    p.rows.length = 0;
    p.give([m]);
    expect(p.ran).toEqual([]);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/^add: done/)]);
    expect(p.state().replies.at(-1)).toMatchObject({ result: 'done', text: `Added ${saved[0].id} as a proposal.` });
    // The same message id with another text is another task: a new bot may count from the start again.
    p.give([msg({ messageId: 'm-2', text: 'add Fix the login\nIt fails' })]);
    expect(JSON.parse(p.ran[0][3]).id).not.toBe(saved[0].id);
  });

  it.each([
    ['an answer', 'Q-1', (q: Any, messageId: string) => (q.resolved.push('Q-1'), (q.resolutions['Q-1'] = { answer: 'Blue', via: { service: 'chat', messageId } })), 'Answered Q-1.'],
    ['an approval', 'P-1', (q: Any, messageId: string) => Object.assign(q.tasks[1], { status: 'waiting', approved_by: `owner in chat (chat, message ${messageId})` }), 'Approved P-1.'],
  ])('%s that was saved before its command was stopped is done, and one of another message is not', (_what, id, saves, reply) => {
    const m = (p: ReturnType<typeof setup>) => [msg({ code: p.codes[id], choice: id === 'P-1' ? 'yes' : 1 })];
    // The command itself was stopped after it saved, or it stopped the next try because the first one had saved.
    for (const status of [null, IB.EXIT_ANSWERED]) {
      const p = setup();
      p.give(m(p), { runOne: () => (saves(p.queue, 'm-1'), { status }) });
      expect(p.rows.map((r) => r.result), String(status)).toEqual(['power']);
      expect(p.state().replies.at(-1)).toEqual({ messageId: 'm-1', result: 'done', text: reply });
    }
    // The reader was ended before it noted the message.
    const late = setup();
    saves(late.queue, 'm-1');
    late.give(m(late));
    expect(late.ran).toEqual([]);
    expect(late.state().replies.at(-1)).toEqual({ messageId: 'm-1', result: 'done', text: reply });
    const other = setup();
    other.give(m(other), { runOne: () => (saves(other.queue, 'm-0'), { status: IB.EXIT_ANSWERED }) });
    expect(other.state().replies.at(-1)).toMatchObject({ messageId: 'm-1', result: 'answered' });
  });

  it('a cursor that is too long is refused with the whole answer, and one of the longest length is kept', () => {
    const p = setup();
    const take = (cursor: string) => UHP.applySync('events', [{ entry: ENTRY, stdout: JSON.stringify({ inbox: [msg({ messageId: `c-${cursor.length}`, text: 'pause' })], cursor }) }], p.o);
    take('x'.repeat(513));
    expect(p.ran).toEqual([]);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/cursor of at most 512 characters/)]);
    expect(p.state().cursor).toBeNull();
    take('x'.repeat(512));
    expect(p.ran).toHaveLength(1);
    expect(p.state().cursor).toHaveLength(512);
  });

  it('two readers bring the same message at once: one answer', () => {
    const p = setup();
    const m = msg({ code: p.codes['Q-1'], choice: 1 });
    let inner: Any = null;
    const waits: number[] = [];
    const acquire = QL.acquire;
    try {
      QL.acquire = (dir: string, o: Any) => (waits.push(o.waitMs), acquire(dir, o));
      // The second reader comes while the command of the first one runs.
      p.give([m], { runOne: (args: string[]) => (p.ran.push(args), (inner ??= p.give([m], { waitMs: 0, cursor: 'late' })), { status: 0 }) });
      p.give([m]);
    } finally {
      QL.acquire = acquire;
    }
    expect(p.ran).toHaveLength(1);
    expect(inner.lines.join()).toMatch(/another process has the inbox/);
    expect(waits.filter((ms) => ms === 0)).toHaveLength(1); // the second reader's own waitMs, and it stops at its first wait
    expect(p.state().cursor).toBeNull();
  });

  it.each([
    ['done', 0, [/^pause --drain was done for the paired user of chat \(message m-1\), but that could not be noted \(another process has the inbox\): the message may come again/, /^the other messages of chat wait/]],
    ['failed', 1, [/^the messages of chat wait: another process has the inbox$/]],
  ])('a command that was %s, and the inbox is not free to note it: the log says what was done', (_what, status, lines) => {
    const p = setup();
    const m = msg({ text: 'pause' });
    const acquire = QL.acquire;
    let got: Any;
    try {
      got = p.give([m], { runOne: () => ((QL.acquire = () => ({ ok: false })), { status }) });
    } finally {
      QL.acquire = acquire;
    }
    expect(got.lines).toEqual(lines.map((l) => expect.stringMatching(l)));
    expect(got.changed).toBe(status === 0 ? 1 : 0);
    expect(p.state().used).not.toContain('m-1');
  });

  /** fn with every wait for a lock cut to nothing: one that is held is seen at once. */
  const noWait = <T,>(fn: () => T): T => {
    const acquire = QL.acquire;
    QL.acquire = (dir: string, o: Any) => acquire(dir, { ...o, waitMs: 0 });
    try {
      return fn();
    } finally {
      QL.acquire = acquire;
    }
  };

  it('while the command of a message runs, another plugin, pair and unpair do not wait for it', () => {
    const p = setup();
    const OTHER = { ...ENTRY, name: 'other', plugin: 'other' };
    const m = msg({ code: p.codes['Q-1'], choice: 1 });
    let during: Any = null;
    noWait(() =>
      p.give([m], {
        cursor: 'c-1',
        runOne: (args: string[]) => {
          p.ran.push(args);
          const made = IB.pair(p.folder, 'other');
          const got = p.give([{ messageId: 'x-1', from: '9', text: made.code }], { cursor: 7 }, OTHER);
          during = { made: made.ok, got: got.lines, batch: IB.forBatch(p.folder, 'other', [], p.queue)?.inbox, gone: IB.unpair(p.folder, 'other'), mine: IB.pair(p.folder, 'chat') };
          return { status: 0 };
        },
      }),
    );
    expect(during).toMatchObject({ made: true, got: [expect.stringMatching(/^other is paired/)], batch: { paired: true, cursor: 7 }, gone: { ok: true, was: true }, mine: { ok: true } });
    // What they wrote meanwhile is still there, and the message is settled once.
    expect(p.state()).toMatchObject({ paired: OWNER, cursor: 'c-1', used: ['pair-1', 'm-1'], pair: { hash: expect.any(String) } });
    p.give([m, msg({ messageId: 'm-2', from: '9', text: during.mine.code })]);
    expect(p.ran).toHaveLength(1);
    expect(p.state().paired).toBe('9');
  });

  it('a user who is unpaired while a command runs stays unpaired, and the messages after it are refused', () => {
    for (const status of [0, 1]) {
      const p = setup();
      const list = [msg({ text: 'pause' }), msg({ messageId: 'm-2', text: 'resume' })];
      noWait(() => p.give(list, { cursor: 'c-1', runOne: (args: string[]) => (p.ran.push(args), IB.unpair(p.folder, 'chat'), { status }) }));
      expect(p.ran.map((x) => x[0]), String(status)).toEqual(['pause']);
      expect(p.state()).toEqual({ pair: null, paired: null, cursor: null, codes: {}, used: [], tries: {}, replies: [] });
      expect(p.rows.at(-1).detail).toMatch(/no user is paired/);
    }
  });

  it('a code that is replaced while it is checked pairs nobody', () => {
    const p = setup({ paired: false });
    const nodeCrypto = require('node:crypto');
    const { code } = IB.pair(p.folder, 'chat');
    const scrypt = nodeCrypto.scryptSync;
    let next: Any = null;
    try {
      nodeCrypto.scryptSync = (...a: Any[]) => {
        const hash = scrypt(...a);
        if (!next) {
          next = {}; // pair hashes too
          next = noWait(() => IB.pair(p.folder, 'chat'));
        }
        return hash;
      };
      p.give([msg({ text: code })]);
    } finally {
      nodeCrypto.scryptSync = scrypt;
    }
    expect(next.ok).toBe(true);
    expect(p.state().paired).toBeNull();
    p.give([msg({ messageId: 'm-2', text: next.code })]);
    expect(p.state().paired).toBe(OWNER);
  });

  it('a task that a message adds is never accepted by a rule, alone or in a pack', () => {
    const p = setup();
    p.give([msg({ text: 'add Fix the login\nIt fails' })]);
    const task = { ...JSON.parse(p.ran[0][3]), status: 'proposed' };
    const PR: Any = require(`${LIB}/queueProposals.js`);
    const rules = PR.rulesFor({ enabled: true, maxEstimateMin: null }, {});
    const pack = { id: 'PACK-1', class: 'K', status: 'proposed', added_by: 'A-1', merged_from: [task.id] };
    const tasks = [task, pack];
    expect(PR.autoAcceptDecision({ ...task, added_by: 'A-1' }, rules, { tasks }).accept).toBe(true);
    for (const t of tasks) expect(PR.autoAcceptDecision(t, rules, { tasks }), t.id).toEqual({ accept: false, reason: expect.stringMatching(/a proposal from a chat/) });
  });

  it('a damaged or too large answer is dropped with one line, and the plugin goes on', () => {
    const p = setup();
    const row = (inbox: unknown) => {
      p.rows.length = 0;
      UHP.applySync('events', [{ entry: ENTRY, stdout: JSON.stringify({ inbox }) }], p.o);
      return p.rows.map((r) => r.detail);
    };
    expect(row('no list')).toEqual([expect.stringMatching(/inbox must be a list/)]);
    expect(row(Array.from({ length: IB.MESSAGES_MAX + 1 }, () => ({})))).toEqual([expect.stringMatching(/inbox must be a list/)]);
    expect(row([msg({ text: 'pause' })])).toEqual([expect.stringMatching(/pause/)]);
    expect(p.ran).toHaveLength(1);
  });

  it('a damaged state file accepts nothing and says how to start again', () => {
    const p = setup();
    fs.writeFileSync(path.join(p.folder, IB.FILE), '{"plugins":');
    p.give([msg({ text: 'pause' })]);
    expect(p.ran).toEqual([]);
    expect(p.rows.map((r) => r.detail)).toEqual([expect.stringMatching(/plugins pair chat/)]);
    expect(IB.pair(p.folder, 'chat').ok).toBe(true);
  });

  it('the used ids and the codes stay bounded', () => {
    const p = setup();
    p.give(Array.from({ length: 40 }, (_x, i) => msg({ messageId: `s-${i}`, text: 'status' })));
    for (let k = 0; k < 14; k += 1) p.give(Array.from({ length: 40 }, (_x, i) => msg({ messageId: `${k}-${i}`, text: 'status' })));
    expect(p.state().used).toHaveLength(IB.USED_MAX);
    const many: Any = { tasks: [], question: Object.fromEntries(Array.from({ length: IB.CODES_MAX + 20 }, (_x, i) => [`B-${i}`, { text: `t ${i}` }])) };
    IB.forBatch(p.folder, 'chat', eventsOf(many), many);
    expect(Object.keys(p.state().codes)).toHaveLength(IB.CODES_MAX);
  });
});

describe('the batch a plugin gets', () => {
  it('has a code per open question, the same one when it is sent again, and the replies until they are given', () => {
    const p = setup();
    const again = IB.forBatch(p.folder, 'chat', [eventOf(p.queue, 'Q-1'), { id: 'x', name: 'gate.finished', data: {} }], p.queue);
    expect(again.events[0].data.code).toBe(p.codes['Q-1']);
    expect(again.events[1].data).toEqual({});
    expect(again.inbox).toEqual({ paired: true, cursor: null, replies: [{ messageId: 'pair-1', result: 'paired', text: 'You are paired. Your answers here count as yours.' }] });
    expect(JSON.stringify(again)).not.toContain(OWNER);
    IB.repliesSent(p.folder, 'chat', again.inbox.replies);
    expect(p.state().replies).toEqual([]);
  });

  it('the reader asks a paired plugin for messages when nothing happens, and only such a plugin', async () => {
    const p = setup();
    const log = path.join(p.folder, 'time-log.jsonl');
    fs.writeFileSync(log, '');
    let clock = Date.now();
    const got: Any[] = [];
    const watch = (name: string, may: string[]) => ({ plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/run.js`], timeoutSec: 5, required: false, may });
    const pump = PP.makePump({
      root: p.folder, folder: p.folder, log, now: () => clock,
      hooks: () => ({ '*': [watch('chat', ['owner-answer']), watch('other', ['queue'])] }),
      runOne: async (w: Any, batch: Any) => (got.push([w.name, batch]), { exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null, stdout: '{"inbox":[],"cursor":7}' }),
    });
    for (let i = 0; i < 3; i += 1) {
      expect(pump.tick()).toBeNull();
      await pump.settle();
      clock += PP.POLL_MS + 1;
    }
    expect(got.map(([n]) => n)).toEqual(['chat', 'chat', 'chat']);
    expect(got[0][1]).toMatchObject({ events: [], inbox: { paired: true, cursor: null, replies: [{ result: 'paired' }] } });
    expect(got[1][1].inbox).toEqual({ paired: true, cursor: 7, replies: [] });
    clock += PP.QUIET_MS;
    expect(pump.tick()).toBeNull(); // it goes on listening
    await pump.settle();
  });
});

describe('a listening plugin whose service is down', () => {
  const down = { exit: 1, timedOut: false, durationSec: 0, tail: ['Error: no answer from the server'], refused: null };
  const up = { ...down, exit: 0, tail: [], stdout: '{"inbox":[]}' };
  const listening = () => {
    const p = setup();
    const log = path.join(p.folder, 'time-log.jsonl');
    fs.writeFileSync(log, '');
    const s: Any = { ...p, log, clock: Date.now(), sent: [] as Any[], answer: down };
    s.pump = PP.makePump({
      root: p.folder, folder: p.folder, log, now: () => s.clock,
      hooks: () => ({ '*': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], timeoutSec: 5, required: false, may: ['owner-answer'] }] }),
      runOne: async (_w: Any, batch: Any) => (s.sent.push({ at: s.clock, n: batch.events.length }), s.answer),
    });
    s.look = async (ms: number) => {
      for (const end = s.clock + ms; s.clock < end; s.clock += 5_000) {
        s.pump.tick();
        await s.pump.settle();
      }
    };
    s.hooksLog = () => fs.readFileSync(path.join(p.folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l: string) => JSON.parse(l)).filter((r: Any) => r.event === 'events');
    return s;
  };

  it('is not paused, is asked less often, and gets its events when the service is back', async () => {
    const s = listening();
    await s.look(15 * 60_000);
    expect(PP.readState(s.folder, 'chat')).toMatchObject({ paused: null, fails: 0 });
    const gaps = s.sent.slice(1).map((x: Any, i: number) => x.at - s.sent[i].at);
    expect(gaps.slice(0, 4)).toEqual([30_000, 60_000, 120_000, 120_000]);
    expect(Math.max(...gaps)).toBe(PP.POLL_SLOW_MS);
    expect(s.hooksLog()).toHaveLength(1);
    s.answer = up;
    s.sent.length = 0;
    fs.appendFileSync(s.log, `${JSON.stringify({ time: new Date(s.clock).toISOString(), event: 'gate' })}\n`);
    await s.look(60_000);
    expect(s.sent[0].n).toBe(1);
    expect(s.sent[2].at - s.sent[1].at).toBe(PP.POLL_MS);
  });

  it('is still paused when batches with events fail', async () => {
    const s = listening();
    await s.look(5_000); // the first look starts at the end of the log
    for (let i = 0; i < PP.PAUSE_AFTER; i += 1) {
      fs.appendFileSync(s.log, `${JSON.stringify({ time: new Date(s.clock).toISOString(), event: 'gate', i })}\n`);
      await s.look(60_000);
    }
    expect(PP.readState(s.folder, 'chat').paused?.reason).toMatch(/5 batches in a row failed/);
  });
});

describe('a code stands only for the text that is sent with it', () => {
  it.each([
    ['the text', 'Q-1', (q: Any) => (q.question['Q-1'].text = 'Delete it all?')],
    ['the choices', 'Q-1', (q: Any) => (q.question['Q-1'].choices = ['Red', 'Blue'])],
    ['the recommendation', 'Q-1', (q: Any) => (q.question['Q-1'].recommendation = 'Red')],
    ['the context', 'Q-1', (q: Any) => (q.question['Q-1'].context = 'Only for the test')],
    ['the title of a task', 'P-1', (q: Any) => (q.tasks[1].title = 'Another proposal')],
    ['who proposed a task', 'P-1', (q: Any) => (q.tasks[1].added_by = 'B-2')],
  ])('no code when this changed after the event was read: %s', (_what, id, change) => {
    const p = setup();
    const event = eventOf(p.queue, id);
    const send = () => IB.forBatch(p.folder, 'chat', [event], p.queue).events[0];
    expect(send().data.code).toBe(p.codes[id]);
    change(p.queue);
    expect(send()).toEqual(event);
  });

  /** A paired plugin and a reader; look(ms) looks once, ms later. */
  const reading = () => {
    const p = setup();
    const { readQueue, put } = readerQueue(p);
    const log = path.join(p.folder, 'time-log.jsonl');
    fs.writeFileSync(log, '');
    const s: Any = { ...p, put, clock: Date.now(), sent: [] as Any[], exit: 0 };
    const pump = PP.makePump({
      root: p.folder, folder: p.folder, log, now: () => s.clock, readQueue,
      hooks: () => ({ 'question.opened': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], timeoutSec: 5, required: false, may: ['owner-answer'] }] }),
      runOne: async (_w: Any, batch: Any) => (s.sent.push(...batch.events), { exit: s.exit, timedOut: false, durationSec: 0, tail: [], refused: null, stdout: '' }),
    });
    s.look = async (ms: number) => {
      s.clock += ms;
      pump.tick();
      await pump.settle();
    };
    return s;
  };

  it('changed while it waits: it is sent without a code', async () => {
    const s = reading();
    await s.look(0);
    s.queue.question['Q-9'] = { text: 'Ship it?', choices: ['Yes', 'No'] };
    s.put();
    await s.look(2_000);
    expect(s.sent).toEqual([]);
    s.queue.question['Q-9'].text = 'Delete everything?';
    s.put();
    await s.look(4_000);
    expect(s.sent.map((e: Any) => [e.data.text, e.data.code])).toEqual([['Ship it?', undefined]]);
  });

  it('sent again: the same code when nothing changed, none when it did, and the first one is dead', async () => {
    const s = reading();
    await s.look(0);
    s.queue.question['Q-9'] = { text: 'Ship it?', choices: ['Yes', 'No'] };
    s.put();
    s.exit = 1;
    await s.look(6_000);
    await s.look(6_000);
    const [first, second] = s.sent.map((e: Any) => e.data.code);
    expect(first).toMatch(/^[2-9A-Z]{8}$/);
    expect(second).toBe(first);
    s.queue.question['Q-9'].text = 'Delete everything?';
    s.put();
    s.exit = 0;
    await s.look(12_000);
    expect(s.sent).toHaveLength(3);
    expect(s.sent[2].data).toMatchObject({ question: 'Q-9', text: 'Ship it?' });
    expect(s.sent[2].data.code).toBeUndefined();
    s.give([msg({ code: first, choice: 1 })]);
    expect(s.ran).toEqual([]);
  });
});

describe('a reader that gets old while a plugin listens', () => {
  const OK = { exit: 0, timedOut: false, durationSec: 0, tail: [], refused: null, stdout: '' };
  const project = (paired: boolean) => {
    const p = setup({ paired });
    const log = path.join(p.folder, 'time-log.jsonl');
    fs.writeFileSync(log, '');
    const configFile = path.join(p.folder, 'queue.config.json');
    const hooks = { '*': [{ plugin: 'chat', cmd: ['node', '.ravenseat/hooks/chat/run.js'], timeoutSec: 5, required: false, may: ['owner-answer'] }] };
    fs.writeFileSync(configFile, JSON.stringify({ hooks }));
    const started: Any[] = [];
    /** One reader that is old at its first look. */
    const reader = () => {
      const began = Date.now();
      let asked = 0;
      const spawn = (cmd: string, args: string[], o: Any) => (started.push({ cmd, args, o, free: !PP.readerRuns(p.folder) }), { on() {}, unref() {} });
      return PP.readerMain({ root: p.folder, folder: p.folder, log, configFile }, { runOne: async () => OK, lookMs: 5, now: () => (asked++ ? began + PP.LIFE_MS : began), spawn });
    };
    return { ...p, log, configFile, hooks, started, reader };
  };

  it('starts one reader after it, once its own lock is free', async () => {
    const p = project(true);
    expect(await p.reader()).toBe('old');
    expect(p.started).toHaveLength(1);
    expect(p.started[0]).toMatchObject({ cmd: process.execPath, free: true, o: { detached: true, stdio: 'ignore' } });
    expect(JSON.parse(p.started[0].args[2])).toEqual({ root: p.folder, folder: p.folder, log: p.log, configFile: p.configFile });
  });

  it('starts none when nobody listens', async () => {
    const p = project(false);
    expect(await p.reader()).toBe('quiet');
    // With news all the time it is never quiet, so it ends by its age.
    let clock = Date.now();
    const { readQueue, put } = readerQueue(p);
    const pump = PP.makePump({ root: p.folder, folder: p.folder, log: p.log, readQueue, now: () => clock, hooks: () => p.hooks, runOne: async () => OK });
    expect(pump.tick()).toBeNull();
    clock += PP.LIFE_MS;
    p.queue.question['Q-9'] = { text: 'Ship it?' };
    put();
    let why = pump.tick();
    for (let i = 0; i < 5 && why === null; i++) (await pump.settle(), (clock += PP.BATCH_MS), (why = pump.tick()));
    expect([why, pump.heard()]).toEqual(['old', false]);
    expect(p.started).toEqual([]);
  });

  it('several readers at once: one works, and only that one starts another', async () => {
    const p = project(true);
    const why = await Promise.all([p.reader(), p.reader(), p.reader()]);
    expect(why.sort()).toEqual(['another reader runs', 'another reader runs', 'old']);
    expect(p.started).toHaveLength(1);
  });

  it('a plugin whose run is always going does not keep the old reader: no new look for messages is started', async () => {
    const p = project(true);
    let clock = Date.now();
    let runs = 0;
    const pump = PP.makePump({ root: p.folder, folder: p.folder, log: p.log, now: () => clock, hooks: () => p.hooks, runOne: async () => (runs++, (clock += PP.POLL_MS), OK) });
    expect(pump.tick()).toBeNull();
    await pump.settle();
    expect(pump.tick()).toBeNull();
    await pump.settle();
    clock += PP.LIFE_MS;
    expect(pump.tick()).toBe('old');
    expect(runs).toBe(2);
  });

  it('a config that cannot be read for a moment does not end a reader that listens; one that nobody needs ends', async () => {
    for (const paired of [true, false]) {
      const p = project(paired);
      let clock = Date.now();
      let hooks: Any = p.hooks;
      const pump = PP.makePump({ root: p.folder, folder: p.folder, log: p.log, now: () => clock, hooks: () => hooks, runOne: async () => OK });
      expect(pump.tick()).toBeNull();
      await pump.settle();
      hooks = null;
      expect(pump.tick()).toBe(paired ? null : 'the config cannot be read');
      clock += PP.LIFE_MS;
      expect(pump.tick()).toBe('the config cannot be read');
    }
  });

  it('the next reader runs the installed version when this code is an older one of it', () => {
    const claude = temp();
    const at = (version: string) => path.join(claude, 'plugins', 'cache', 'm', 'ravenseat', version);
    const own = path.join('scripts', 'orchestrator', 'lib', 'pluginPump.js');
    for (const v of ['1.0.0', '1.1.0']) {
      fs.mkdirSync(path.join(at(v), '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.dirname(path.join(at(v), own)), { recursive: true });
      fs.writeFileSync(path.join(at(v), '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ravenseat', version: v }));
      fs.writeFileSync(path.join(at(v), own), '');
    }
    fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'ravenseat@m': true } }));
    const installed = (version: string) => fs.writeFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'ravenseat@m': [{ scope: 'user', version, installPath: at(version) }] } }));
    const next = (codeRoot: string) => PP.nextFile({ root: claude, env: { CLAUDE_CONFIG_DIR: claude, CLAUDE_PLUGIN_ROOT: at('1.0.0') }, codeRoot });
    installed('1.1.0');
    expect(next(at('1.0.0'))).toBe(path.join(at('1.1.0'), own));
    expect(next(at('1.1.0'))).toBe(path.join(at('1.1.0'), own));
    installed('1.0.0');
    expect(next(at('1.1.0'))).toBe(path.join(at('1.1.0'), own));
    installed('1.1.0');
    fs.rmSync(path.join(at('1.1.0'), own));
    expect(next(at('1.0.0'))).toBe(path.join(at('1.0.0'), own));
  });
});

it('no lock is left behind', () => {
  for (const d of dirs) for (const lock of ['plugin-inbox.lock', 'plugin-inbox-chat.lock']) expect(QL.holderToken(QL.readState(path.join(d, lock)))).toBeFalsy();
});
