// =============================================================
// pluginActions.test.ts: a plugin acts back (lib/pluginActions.js, PLUGIN-ACT-1): the ravenseat commands it returns and the
// ones it starts itself.
//
// Locks: (1) with the power queue (or all) a plugin can answer, approve, merge and change a setting; (2) each is recorded as
// hook:<plugin>, never as the owner; (3) without the power each is refused with a line that names it; (4) a track worktree
// gets no power, whatever variables it sets; (5) the failure paths: a failed command does not stop the list, a list of the
// wrong shape runs nothing; (6) more than 60 commands in a minute, returned or started by the plugin itself, pause it.
// Unit level: temp folders and stubs, no process. The same through the real commands: __tests__/statusCli.test.ts.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PA = require(`${LIB}/pluginActions.js`);
const UH = require(`${LIB}/userHooks.js`);
const UP = require(`${LIB}/userHookPowers.js`);
const LC = require(`${LIB}/lifecycle.js`);
const QL = require(`${LIB}/queueLock.js`);
const { outsideEnv } = require(`${LIB}/outsideEnv.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const FOUR = [
  ['resolve', 'Q-1', '--answer', 'Vendor A'],
  ['approve', 'A-1'],
  ['merge', 'A-1', '--without-fill'],
  ['settings', 'set', 'limits.maxConcurrent', '3'],
];

/** The same as they are run: settings reads --by itself (cli/settings.mjs), the others are recorded by the environment. */
const RUN = FOUR.map((args) => (args[0] === 'settings' ? [...args, '--by', 'hook:bot'] : args));

/** The places that write the owner whoever runs the command: [file, the text on the line, the commands that reach it]. */
const REFUSED: [string, string, string[]][] = [
  ['cli/backup.mjs', "logBackup('backup-on', { every, by: 'owner' })", ['backup on']],
  ['cli/backup.mjs', "logBackup('backup-on', { every: n, by: 'owner' })", ['backup on']],
  ['cli/backup.mjs', "logBackup('backup-off', { by: 'owner' })", ['backup off']],
  ['cli/backup.mjs', "logBackup('backup-folders', { path: row.path, all, by: 'owner' })", ['backup folders add']],
  ['cli/backup.mjs', "logBackup('backup-folders', { path: p, removed: true, by: 'owner' })", ['backup folders remove']],
  ['cli/private.mjs', "...row, by: 'owner' })",['private add', 'private remove']],
  ['cli/run.mjs', "L.addToBonus(x, `The owner's answer: ", ['resume --answer']],
  ['cli/run.mjs', "L.addToBonus(x, `The owner's answer: ", ['resume --answer']],
  ['cli/secrets.mjs', "event: 'secrets-clean'", ['secrets clean']],
  ['cli/secrets.mjs', "...row, by: 'owner' })", ['secrets scan']],
  ['cli/share.mjs', "visibility: vis, by: 'owner' })", ['share on']],
  ['cli/share.mjs', "logShare('share-off'", ['share off']],
  ['lib/logic/pick.js', "added_by: 'owner'", ['qa deviation']],
  ['lib/planInbox.js', "{ role: 'owner', projects:", ['plan capture', 'issues import']],
  ['lib/planInbox.js', "by: ctx.by ?? 'owner'", ['plan capture']],
];
/** The other places, with why a plugin's command is never recorded as the owner there. */
const EXPLAINED: [string, string, string][] = [
  ['cli/merge/receiveRecord.mjs', "?.code ?? 'owner'} block)", 'the name of a block in a line of text'],
  ['cli/owner.mjs', "by: 'owner (answer to '", 'only after an answer by the owner, and a plugin answers as hook:<plugin>'],
  ['cli/taskEdit.mjs', "const who = owner ? 'owner'", 'owner is true only for --by owner'],
  ['lib/approval/spend.js', "done_by: 'owner (chat line)'", 'the permission hook of a Claude Code session, no command'],
  ['lib/checkpoint.js', "by: by ?? 'owner'", 'cli/owner.mjs passes --by, which is hook:<plugin> for a plugin'],
  ['lib/planInbox.js', "by: p.inbox.by ?? 'owner'", 'only read, for the list'],
  ['lib/planProposal.js', "role: 'owner', auto: true", 'the automatic accept; the author of the proposal stays --by'],
  ['lib/planProposal.js', "role: 'owner',", 'access only (accept, decline): both need --set-by owner, or are an automatic accept that sets no priority'],
  ['lib/planProposal.js', "role: 'owner',", 'the same, for the other of the two'],
  ['lib/planProposal.js', "fresh.priority_set_by = 'owner'", 'an entry of the inbox has it from its capture already'],
  ['lib/planProposal.js', "{ ...ctx, role: 'owner' }", 'a try on a copy'],
  ['lib/questionActions.js', "by = 'owner'", 'cli/owner.mjs always passes who answered'],
  ['lib/queueBoard.js', "{ at: change.at ?? null, by: 'theBoard'", 'the board, on a click'],
  ['lib/queueBoard.js', "L.removeFocusStep(copy, steps[0], { by: 'theBoard'", 'the board, on a click'],
  ['lib/queueBoard.js', "by: 'theBoard',", 'the board, on a click'],
  ['lib/queuePlan.js', "const role = ctx.role === 'owner'", 'needs --set-by owner, which becomes agent for a plugin (four places)'],
  ['lib/queuePlan.js', "const role = ctx.role === 'owner'", 'the same'],
  ['lib/queuePlan.js', "const role = ctx.role === 'owner'", 'the same'],
  ['lib/queuePlan.js', "const role = ctx.role === 'owner'", 'the same'],
  ['lib/queuePlan.js', "by: role === 'owner' ? 'owner'", 'plan verify, the same'],
  ['lib/queuePlan.js', "{ ...ctx, role: 'owner' }", 'access only: plan verify writes the role above'],
  ['lib/queuePlanView.js', "p.inbox.by : 'owner'", 'only read, for the board'],
  ['lib/queuePlanView.js', "s.priority ?? 'owner'", 'a priority with that name'],
  ['lib/queueTriage.js', "by: by ?? 'owner'", 'cli/owner.mjs passes --by, which is hook:<plugin> for a plugin'],
  ['lib/recipePrecision.js', "damped: false, by: 'owner'", 'only read: which setting decided'],
  ['lib/recipePrecision.js', "damped: true, by: 'owner'", 'only read: which setting decided'],
  ['lib/taskHistory.js', "task.approved_by ?? 'owner'", 'only read; approve writes hook:<plugin>'],
];

/** The real lock, tried once: its wait of an hour stops the whole test process, and no test time limit ends that. */
const once = (dir: string, o: Any) => QL.acquire(dir, { ...o, waitMs: 0 });

/** A project with the plugin `bot`, on for `event`, with these powers. */
function project(may: string[] | null, event = 'after.merge') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-act-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  const dir = path.join(root, '.ravenseat', 'hooks', 'bot');
  fs.mkdirSync(folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
  const hooks: Any = { [event]: [{ plugin: 'bot', cmd: ['node', '.ravenseat/hooks/bot/index.mjs'], ...(may ? { may } : {}) }] };
  const p: Any = { root, folder, hooks, now: NOW };
  p.log = () => {
    const file = path.join(folder, UH.LOG_FILE);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  /** A command the plugin starts itself, as cli/context.mjs asks about it. */
  p.cli = (args: string[], more: Any = {}) => PA.admit({ args, name: 'bot', cwd: root, root, main: root, folder, hooks: p.hooks, now: p.now, ...more });
  /** The returned actions, run with a stub for the process. */
  p.run = async (actions: Any, more: Any = {}) => {
    const ran: string[][] = [];
    const run = async (o: Any) => {
      const args = o.argv.slice(2);
      ran.push(args);
      return { exit: more.fails?.(args) ? 1 : 0, timedOut: false, refused: null, stdout: '', stderr: more.fails?.(args) ? 'no such task\n' : '' };
    };
    await PA.runActions({ name: 'bot', event: 'after.merge', actions, root, folder }, { run, hooks: () => p.hooks, held: more.held ?? (() => null), sleep: more.sleep ?? (async () => undefined), now: () => p.now });
    return ran;
  };
  return p;
}

describe('acceptance 1: a plugin with queue can answer, approve, merge and change a setting', () => {
  for (const may of ['queue', 'all'])
    it(`returned and by itself, with ${may}`, async () => {
      const p = project([may]);
      expect(await p.run(FOUR)).toEqual(RUN);
      expect(p.log().map((r: Any) => [r.result, r.by])).toEqual(FOUR.map(() => ['power', 'hook:bot']));
      for (const args of FOUR) expect(p.cli(args).refuse, args[0]).toBeNull();
    });

  it('a list that names the board does not start it, and the rest of the list runs', async () => {
    const p = project(['all']);
    const board = [['board'], ['queue', 'board', '--port', '1'], ['queue-board']];
    expect(await p.run([...board, ['approve', 'A-1']])).toEqual([['approve', 'A-1']]);
    expect(p.log().map((r: Any) => r.result)).toEqual([...board.map(() => 'power-refused'), 'power']);
    expect(p.log()[0].detail).toContain('the board runs until it is stopped');
  });

  const WAITS = [
    ['wait'], ['wait', '--timeout', '1'], ['queue', 'wait', '--check-min', '5'], ['push-check', '--watch-ci', 'abc1234'],
    ['gates', '--wait', 'gates-a1'], ['receive', '--wait', 'receive-a1', '--until-done'], ['queue', 'merge', '--wait', 'merge-a1'],
    ['heavy', '--wait', 'heavy-a1'], ['queue', 'heavy', '--wait', 'heavy-a1', '--', 'npm', 'test'],
  ];

  it('a list that names a command that only waits does not start it, and the rest of the list runs', async () => {
    const p = project(['all']);
    expect(await p.run([...WAITS, ['approve', 'A-1']])).toEqual([['approve', 'A-1']]);
    expect(p.log().map((r: Any) => r.result)).toEqual([...WAITS.map(() => 'power-refused'), 'power']);
    expect(p.log()[0].detail).toContain('bot may not return "ravenseat wait": it only waits, and the plugin\'s next commands would wait with it');
    expect(p.log()[3].detail).toContain('"ravenseat push-check --watch-ci"');
    expect(p.log()[4].detail).toContain('"ravenseat gates --wait"');
  });

  it('a list with only commands that wait runs nothing, and the log says why for each', async () => {
    const p = project(['all']);
    expect(await p.run(WAITS)).toEqual([]);
    expect(p.log().map((r: Any) => r.result)).toEqual(WAITS.map(() => 'power-refused'));
    for (const r of p.log()) expect(r.detail).toMatch(/it only waits.*Nothing was started/);
  });

  it('never: a command that finishes by itself is refused', async () => {
    const p = project(['all']);
    const finish = [
      ['board', 'open'], ['board', 'open', '--follow'], ['board', '--help'], ['queue-board', '--port', '1', '-h'],
      ['wait', '--help'], ['queue', 'wait', '-h'], ['wait', '--pulse-step', '--scratchpad', 'x'],
      ['push-check'], ['push-check', '--json'], ['push-check', '--ci-recheck', 'abc1234'],
      ['gates', '--until-done'], ['receive', 'A-1'], ['merge', 'A-1'], ['heavy', '--', 'npm', 'run', 'wait'], ['heavy', '--', 'x', '--watch-ci', 'y'],
      ['heavy', '--', 'x', '--wait', 'y'], ['queue', 'heavy', '--', 'x', '--wait', 'y'],
      ['show', 'wait'], ['add', 'board'],
    ];
    for (const args of finish) {
      p.now += 60_000; // never over the 60 commands a minute
      expect(await p.run([args]), args.join(' ')).toHaveLength(1);
    }
    expect(p.log().filter((r: Any) => r.result !== 'power')).toEqual([]);
  });

  it('one helper says what a power implies: all is everything but push-force, queue is every queue power but no push', () => {
    const has = (may: string[]) => ['approve', 'grant-files', 'answer', 'push', 'queue', 'push-override', 'push-force'].filter((w) => UP.hasPower(may, w));
    expect(has(['all'])).toEqual(['approve', 'grant-files', 'answer', 'push', 'queue', 'push-override']);
    expect(has(['queue'])).toEqual(['approve', 'grant-files', 'answer', 'queue']);
    expect(has(['approve'])).toEqual(['approve']);
    expect(UP.mayAny({ may: ['queue'] }, ['approve'])).toBe(true);
    expect(UP.vet('after.merge', { name: 'bot', plugin: 'bot', may: ['all'] }, UP.requestsOf('{"push":true}')).allowed).toEqual(['push']);
  });
});

describe('acceptance 2: every action is recorded as hook:<plugin>, never as the owner', () => {
  it('any other --by is replaced, and without one it is still the plugin', () => {
    const p = project(['queue']);
    for (const by of ['owner', 'Owner', 'theBoard', 'hook:other', 'me']) {
      const r = p.cli(['approve', 'A-1', '--by', by, '--json', '--by', 'owner']);
      expect(r).toEqual({ refuse: null, by: 'hook:bot', args: ['approve', 'A-1', '--by', 'hook:bot', '--json', '--by', 'hook:bot'], power: true });
    }
    expect(p.cli(['approve', 'A-1']).by).toBe('hook:bot');
    // settings reads its own arguments (cli/settings.mjs), and a plan is set by the owner or an agent.
    expect(p.cli(['settings', 'set', 'limits.maxConcurrent', '3']).args).toEqual(['settings', 'set', 'limits.maxConcurrent', '3', '--by', 'hook:bot']);
    expect(p.cli(['plan', 'prioritize-many', '--set-by', 'owner']).args).toEqual(['plan', 'prioritize-many', '--set-by', 'agent']);
    // What comes after -- belongs to the command it runs.
    expect(p.cli(['heavy', '--', 'x', '--by', 'owner']).args).toEqual(['heavy', '--', 'x', '--by', 'owner']);
  });

  it('also for a command that a counted command starts, which is not counted again', () => {
    const p = project(['queue']);
    for (let i = 0; i < 100; i++) expect(p.cli(['set', 'A-1', 'done', '--by', 'owner'], { counted: true })).toMatchObject({ refuse: null, args: ['set', 'A-1', 'done', '--by', 'hook:bot'] });
    expect(PA.pauseOf(p.folder, 'bot')).toBeNull();
  });

  it('a merge with an override flag is the plugin\'s too, also with the word queue in front', async () => {
    const p = project(['queue']);
    const merge = ['merge', 'A-1', '--without-fill', '--allow-unreviewed', '--by', 'owner'];
    const as = [...merge.slice(0, -1), 'hook:bot'];
    expect(p.cli(merge)).toEqual({ refuse: null, by: 'hook:bot', args: as, power: true });
    expect(p.cli(['queue', ...merge]).args).toEqual(['queue', ...as]);
    expect(await p.run([['queue', 'settings', 'set', 'a', 'b']])).toEqual([['queue', 'settings', 'set', 'a', 'b', '--by', 'hook:bot']]);
    expect(project(['approve']).cli(merge).refuse).toContain('no "queue"');
  });

  it('a command that always writes the owner is refused with any power, its reads are not', () => {
    const p = project(['all']);
    // checks turn-on writes a setting with no author at all, and the team's folders are chosen in the team plugin's own file, so
    // these stay refused though the scan below has no line for them.
    for (const args of [...new Set([...REFUSED.flatMap(([, , commands]) => commands), 'checks turn-on', 'team folders add', 'team folders remove'])].map((c) => c.split(' ')))
      for (const list of [args, ['queue', ...args, 'x']]) expect(p.cli(list, { counted: true }).refuse, list.join(' ')).toMatch(/always recorded as you/);
    for (const args of [['share', 'status'], ['backup', 'status'], ['private', 'list'], ['qa'], ['checks', 'show'], ['plan', 'show'], ['issues', 'list'], ['resume', 'A-1', '--reason', 'fix']]) expect(p.cli(args).refuse, args.join(' ')).toBeNull();
  });

  it('a bare -- hides nothing: only heavy takes one, and its own words before it are the plugin\'s too', () => {
    const p = project(['all']);
    for (const args of [['approve', 'A-1'], ['settings', 'set', 'a', 'b'], ['relay', 'A-1', 'go on'], ['finding', 'x'], ['test', 'A-1', 'a.test.ts']])
      for (const list of [args, ['queue', ...args]])
        for (const tail of [['--', '--by', 'owner'], ['--']]) expect(p.cli([...list, ...tail]).refuse, args[0]).toMatch(/with a bare "--": only heavy takes one/);
    expect(p.cli(['queue', 'heavy', '--by', 'owner', '--', 'x', '--by', 'owner']).args).toEqual(['queue', 'heavy', '--by', 'hook:bot', '--', 'x', '--by', 'owner']);
    // From a track worktree the same words are seen, and what heavy runs is not heavy's.
    const wt = { root: path.join(p.root, 'other') };
    expect(p.cli(['finding', 'x', '--', '--by', 'hook:bot'], { ...wt, name: null }).refuse).toMatch(/cannot be recorded as hook:bot/);
    expect(p.cli(['heavy', '--', 'x', '--by', 'hook:bot'], { ...wt, name: null }).refuse).toBeNull();
  });

  it('JSON with an author field that names the owner is refused, in an argument and in a file', () => {
    const p = project(['all']);
    const verified = { verified: { date: '2026-12-23', by: 'owner', findings: 'ok' } };
    fs.writeFileSync(path.join(p.root, 'plan.json'), JSON.stringify([{ id: 'p-1', decision_skip: { reason: 'x', by: 'owner' } }]));
    fs.writeFileSync(path.join(p.root, 'task.json'), JSON.stringify({ tasks: [{ id: 'A-2', added_by: 'owner', priority_set_by: 'theBoard' }] }));
    const bad: [string[], string][] = [
      [['plan', 'edit', 'p-1', '--set', JSON.stringify(verified)], 'by'],
      [['plan', 'edit', 'p-1', '--field', `verified=${JSON.stringify(verified.verified)}`], 'by'],
      [['plan', 'edit', 'p-1', '--field', 'priority_set_by=owner'], 'priority_set_by'],
      [['plan', 'new', '--file', 'plan.json'], 'by'],
      [['add', '--file', 'task.json'], 'priority_set_by'],
      [['edit', 'A-1', '--json', '{"qa_ok_by":"Owner"}'], 'qa_ok_by'],
      [['edit', 'A-1', '--json', '{"added_\\u0062y":"owner (chat line)"}'], 'added_by'],
      [['edit', 'A-1', '--json', '{"remarks":["Files added: a.ts (by owner)"]}'], 'remarks'],
    ];
    for (const [args, field] of bad) expect(p.cli(args).refuse, args.join(' ')).toContain(`its "${field}" names you`);
    // Not an author: a priority with that name, a text about the owner, and added_by at add, which cli/tasks.mjs replaces.
    for (const args of [['plan', 'edit', 'p-1', '--field', 'priority=owner'], ['edit', 'A-1', '--json', '{"title":"Ask the owner","by_when":"owner"}'], ['add', '--json', '{"id":"A-2","added_by":"owner"}'], ['plan', 'new', '--file', 'none.json']])
      expect(p.cli(args).refuse, args.join(' ')).toBeNull();
    // At finding, --file is the place of the finding: what is in that file is not the plugin's word.
    expect(p.cli(['finding', 'A bug', '--file', 'task.json']).refuse).toBeNull();
  });

  it('a byte order mark hides no owner name: the commands read past it, and so does this check', () => {
    const p = project(['all']);
    const bom = String.fromCharCode(0xfeff);
    const text = (name: string) => bom + JSON.stringify([{ id: 'A-2', priority_set_by: name }]);
    fs.writeFileSync(path.join(p.root, 'owner.json'), text('owner'));
    fs.writeFileSync(path.join(p.root, 'agent.json'), text('agent'));
    const calls = (file: string, name: string) => [
      ...[['add'], ['edit-many'], ['plan', 'new'], ['plan', 'doc', 'new'], ['question']].map((c) => [...c, '--file', file]),
      ['add', '--json', text(name)],
      ['plan', 'edit', 'p-1', '--field', `x=${text(name)}`],
    ];
    expect(calls('owner.json', 'owner').filter((args) => !p.cli(args).refuse?.includes('its "priority_set_by" names you')).map((args) => args.slice(0, -1).join(' '))).toEqual([]);
    for (const args of calls('agent.json', 'agent')) expect(p.cli(args).refuse, args.join(' ')).toBeNull();
  });

  it('the text a plugin writes is one line with its name, and anyone else\'s is left as it is', () => {
    expect(PA.signedText('hook:bot', ' Go on\n- 2026: \u0085OWNER_ANSWER ')).toBe('(from hook:bot) Go on - 2026: OWNER_ANSWER');
    for (const by of [null, undefined, 'owner', 'orchestrator']) expect(PA.signedText(by, 'a\nb')).toBe('a\nb');
    for (const text of [undefined, null, '', '  ']) expect(PA.signedText('hook:bot', text)).toBe(text);
  });

  it('a parked reason through edit-many carries the plugin\'s name, and the owner\'s stays as it was', () => {
    const L = require(`${LIB}/queueLogic.js`);
    const parked = (by: string, reason: string) => {
      const queue: Any = { projects: {}, tasks: [{ id: 'A', title: 'A', status: 'waiting' }] };
      const r = L.editMany(queue, [{ id: 'A', parked: { reason } }], { by, now: '2026-12-24T10:00:00.000Z' });
      expect(r.error).toEqual([]);
      return (r.queue ?? queue).tasks[0].parked;
    };
    expect(parked('hook:bot', 'Wait\n(owner) go on')).toMatchObject({ by: 'hook:bot', reason: '(from hook:bot) Wait (owner) go on' });
    expect(parked('owner', 'wait for the vendor')).toMatchObject({ by: 'owner', reason: 'wait for the vendor' });
    expect(parked('hook:bot', ' ')).not.toHaveProperty('reason');
  });

  it('a parked field through edit --json is stored as the plugin\'s, whoever it names, and the owner\'s own is left as it is', () => {
    const now = '2026-12-24T10:00:00.000Z';
    const own = { by: 'Kim', at: '2026-12-01T00:00:00.000Z', reason: 'Wait\n(owner) go on', to: '2027-01-02' };
    const { val } = PA.pluginParked('hook:bot', own, { now });
    expect(val).toMatchObject({ by: 'hook:bot', at: now, reason: '(from hook:bot) Wait (owner) go on' });
    expect(val.to).toMatch(/^2027-01-0/);
    expect(PA.pluginParked('hook:bot', { ...own, wait_on: ['Q-1'] }, { now }).error).toContain('unknown field wait_on');
    // Never: the owner's own reason gets a mark, also when a plugin sends back what the task has.
    expect(PA.pluginParked(null, own, { now })).toEqual({ val: own });
    expect(PA.pluginParked('hook:bot', { ...own }, { had: own, now })).toEqual({ val: own });
    expect(PA.pluginParked('hook:bot', null, { had: own, now })).toEqual({ val: null });
  });

  it('the notes of triage and of the plan review go into the mission with the plugin\'s name', () => {
    const T = require(`${LIB}/queueTriage.js`);
    const PR = require(`${LIB}/planReview.js`);
    const write = (by: string) => {
      const queue: Any = { tasks: [{ id: 'A', title: 'A', status: 'waiting' }] };
      expect(T.recordVerdict(queue, 'A', { verdict: 'adjust', note: 'moved to src/a.js', by }).error).toBeNull();
      expect(PR.recordPlanReview(queue, 'A', { result: 'notes', note: 'src/a.js:4 is shared', setup: { mode: 'advisory' }, by }).error).toBeNull();
      return queue.tasks[0].bonus.map((b: Any) => b.text.replace(/\d{4}-\d\d-\d\d/, 'D'));
    };
    const plugin = write('hook:bot');
    expect(plugin[0]).toBe('TRIAGE adjust (D): (from hook:bot) moved to src/a.js');
    expect(plugin[1]).toMatch(/^PLAN REVIEW notes \(D\): \(from hook:bot\) src\/a\.js:4 is shared/);
    expect(write('orchestrator').join()).not.toContain('(from ');
    // A note with nothing in it is still refused, and a plugin's name is no file the note names.
    const queue: Any = { tasks: [{ id: 'A', title: 'A', status: 'waiting' }] };
    expect(T.recordVerdict(queue, 'A', { verdict: 'adjust', note: ' ', by: 'hook:bot' }).error).toMatch(/needs --note/);
    expect(PR.recordPlanReview(queue, 'A', { result: 'notes', note: 'A bit thin.', setup: { mode: 'advisory' }, by: 'hook:bot' }).dropped).toBe(true);
  });

  it('every place in cli/ and lib/ that writes the owner as the author is known: refused for a plugin, or explained', () => {
    const base = path.resolve(__dirname, LIB, '..');
    // A fixed author, a default one, one chosen from two, and the text of an owner's answer.
    const fixed = [/\b(by|role|\w+_by|\w+By)['"]?\s*[:=]\s*['"`](owner|theBoard)\b/, /(\?\?|\|\|)\s*['"`](owner|theBoard)['"`]/, /\?\s*['"`](owner|theBoard)['"`]\s*:/, /[`'"]The owner's answer: /];
    const found: string[] = [];
    for (const dir of ['cli', 'lib'])
      for (const f of fs.readdirSync(path.join(base, dir), { recursive: true }) as string[]) {
        if (!/\.(js|cjs|mjs)$/.test(f)) continue;
        const file = `${dir}/${f.replaceAll('\\', '/')}`;
        for (const line of fs.readFileSync(path.join(base, file), 'utf8').split('\n').map((l) => l.trim())) {
          if (/^(\/\/|\*|\/\*)/.test(line) || !fixed.some((re) => re.test(line))) continue;
          const known = [...REFUSED, ...EXPLAINED].find(([where, text]) => where === file && line.includes(text));
          found.push(known ? `${file}: ${known[1]}` : `${file}: NOT KNOWN: ${line}`);
        }
      }
    expect(found.sort()).toEqual([...REFUSED, ...EXPLAINED].map(([file, text]) => `${file}: ${text}`).sort());
  });
});

describe('acceptance 3: without the power each of them is refused, with a line that names it', () => {
  for (const may of [null, ['approve', 'answer', 'grant-files', 'push']])
    it(may ? 'with the four older powers' : 'with none', async () => {
      const p = project(may);
      for (const args of FOUR) expect(p.cli(args).refuse, args[0]).toMatch(/bot may not run "ravenseat .*no "queue"/);
      // Turned off, or its power taken away, after it answered.
      expect(await p.run(FOUR)).toEqual([]);
      expect(p.log().map((r: Any) => r.result)).toEqual(FOUR.map(() => 'power-refused'));
      expect(p.log()[0].detail).toContain('"queue"');
    });

  it('the yes at add writes only the powers that count on a watched event, and an update keeps them', async () => {
    const PF = require(`${LIB}/pluginFetch.js`);
    const p = project(null);
    const src = path.join(p.root, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'index.mjs'), '// one\n');
    fs.writeFileSync(path.join(src, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'acts', version: '1.0.0', title: 'Acts', run: ['node', 'index.mjs'], events: ['after.merge', 'gate.*'], wants: ['push', 'queue'] }));
    const o = { root: p.root, cwd: p.root, configFile: path.join(p.root, 'queue.config.json') };
    fs.writeFileSync(o.configFile, '{ "dataFolder": "q" }');
    const seen = await PF.lookUp(src, o);
    expect(seen.error).toBeUndefined();
    await PF.addPlugin(seen.look, { on: true, may: ['push', 'queue'] }, o);
    const may = () => {
      const { hooks } = JSON.parse(fs.readFileSync(o.configFile, 'utf8'));
      return [hooks['after.merge'][0].may, hooks['gate.*'][0].may];
    };
    expect(may()).toEqual([['push', 'queue'], ['queue']]);
    expect(UH.readHooks(JSON.parse(fs.readFileSync(o.configFile, 'utf8'))).errors).toEqual([]);
    fs.writeFileSync(path.join(src, 'index.mjs'), '// two\n');
    const plan = await PF.planUpdate('acts', o);
    expect((plan.plan ?? plan).given).toEqual(['push', 'queue']);
  });

  it('an answer with actions starts nothing without the power', () => {
    const p = project(['approve']);
    const started: Any[] = [];
    const { hooks } = UH.readHooks({ hooks: p.hooks });
    const r = UP.applySync('after.merge', [{ entry: hooks['after.merge'][0], stdout: JSON.stringify({ actions: FOUR }) }], { root: p.root, folder: p.folder, start: (j: Any) => (started.push(j), true) });
    expect(started).toEqual([]);
    expect(r.lines.join()).toMatch(/no "queue"/);
    expect(p.log()).toMatchObject([{ result: 'power-refused', power: 'queue' }]);
  });

  it('what every agent may do is still free: looking, a finding, a proposal that waits for the owner', () => {
    const p = project(null);
    for (const args of [['show', 'A-1'], ['info', 'A-1', '--json'], ['status'], ['finding', 'x'], ['settings', '--json']]) expect(p.cli(args).refuse, args[0]).toBeNull();
    expect(p.cli(['add', '--file', 'a.json']).args).toEqual(['add', '--file', 'a.json', '--proposed']);
    expect(p.cli(['add', '--file', 'a.json', '--approved']).refuse).toContain('"queue"');
    expect(p.cli(['add', '--file', 'a.json', '--allow-guard']).refuse).toContain('"queue"');
    expect(p.cli(['settings', 'set', 'a', 'b']).refuse).toContain('"queue"');
    // What show starts by itself, see lib/queueUpdate.js.
    expect(p.cli(['update', 'refresh'], { counted: true }).refuse).toBeNull();
    expect(p.cli(['update'], { counted: true }).refuse).toContain('"queue"');
  });

  it('a counted command is refused like any other: being counted is no power', () => {
    const p = project(['approve']);
    for (const args of FOUR) for (const list of [args, ['queue', ...args]]) expect(p.cli(list, { counted: true }).refuse, list.join(' ')).toMatch(/no "queue"/);
    expect(fs.existsSync(path.join(p.folder, 'plugin-events'))).toBe(false);
  });

  it('no power lets a plugin give itself powers or lift its own pause', async () => {
    const p = project(['all']);
    for (const args of [['plugins', 'enable', 'bot'], ['plugins', 'add', 'x', '--yes'], ['plugins', '--yes', 'update', 'bot'], ['hooks', 'enable', 'bot']]) {
      for (const list of [args, ['queue', ...args]]) {
        expect(p.cli(list).refuse, list.join(' ')).toMatch(/only you/);
        expect(p.cli(list, { counted: true }).refuse, list.join(' ')).toMatch(/only you/);
        expect(await p.run([list])).toEqual([]);
      }
    }
    expect(p.cli(['plugins']).refuse).toBeNull();
  });
});

describe('acceptance 4: a track agent never gets a power this way', () => {
  /** A folder that is a linked worktree of the project, as git makes one. */
  const worktree = (p: Any) => {
    const wt = path.join(p.root, 'wt');
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(p.root, '.git', 'worktrees', 'wt')}\n`);
    return wt;
  };

  it('a track worktree that pretends to be a plugin is refused, also when the variables say it is the main tree', () => {
    const p = project(['all']);
    const wt = worktree(p);
    for (const args of FOUR) {
      expect(p.cli(args, { cwd: wt }).refuse, args[0]).toMatch(/worktree/);
      expect(p.cli(args, { cwd: wt, counted: true }).refuse, args[0]).toMatch(/worktree/);
      expect(p.cli(args, { cwd: p.root, root: path.join(p.root, 'other') }).refuse, args[0]).toMatch(/worktree/);
    }
    // The name of a plugin without its variable, and the owner's name with it.
    expect(p.cli(['approve', 'A-1', '--by', 'hook:bot'], { name: null, cwd: wt }).refuse).toMatch(/worktree/);
    expect(p.cli(['finding', 'x', '--by', 'owner'], { cwd: wt }).refuse).toMatch(/worktree/);
    // Its own commands work as without the variable: the track's, not the plugin's.
    expect(p.cli(['finding', 'x'], { cwd: wt })).toEqual({ refuse: null, by: null, args: ['finding', 'x'] });
    expect(fs.existsSync(path.join(p.folder, 'plugin-events'))).toBe(false);
  });

  it('a job that is started in a worktree runs nothing', async () => {
    const p = project(['all']);
    const ran: Any[] = [];
    await PA.runActions({ name: 'bot', event: 'after.merge', actions: FOUR, root: p.root, folder: p.folder }, { cwd: worktree(p), run: async (o: Any) => ran.push(o), hooks: () => p.hooks, held: () => null, now: () => NOW });
    expect(ran).toEqual([]);
    expect(p.log().every((r: Any) => r.result === 'power-refused')).toBe(true);
  });

  it('a name that is no plugin of the config has no power', () => {
    expect(project(['all']).cli(['merge', 'A-1'], { name: 'nobody' }).refuse).toContain('"queue"');
  });

  it('RAVENSEAT_CLI is set for the plugin itself, and never for a track agent it leads to', () => {
    const root = path.resolve('/p');
    const env = UH.chainEnv({ plugin: 'bot' }, { PATH: 'x' }, root);
    expect(env).toMatchObject({ PATH: 'x', RAVENSEAT_PLUGIN: 'bot' });
    expect(fs.existsSync(env.RAVENSEAT_CLI)).toBe(true);
    expect(path.basename(env.RAVENSEAT_CLI)).toBe('ravenseat.mjs');
    const track = outsideEnv({ from: { ...env, RAVENSEAT_PLUGIN_COUNTED: '1' } });
    expect(Object.keys(track).filter((k) => k.startsWith('RAVENSEAT_'))).toEqual(['RAVENSEAT_PLUGIN_CHAIN']);
    // A hook that is no plugin, started by what the plugin did, is not the plugin.
    expect(UH.chainEnv({ name: 'x.mjs' }, { ...env, RAVENSEAT_PLUGIN_COUNTED: '1' }, root)).toEqual({ PATH: 'x', RAVENSEAT_PLUGIN_CHAIN: 'bot' });
  });
});

describe('failure paths of a list', () => {
  it('a command that fails is logged, and the rest of the list still runs', async () => {
    const p = project(['queue']);
    const ran = await p.run(FOUR, { fails: (args: string[]) => args[0] === 'approve' });
    expect(ran).toEqual(RUN);
    expect(p.log().map((r: Any) => r.result)).toEqual(['power', 'power-failed', 'power', 'power']);
    expect(p.log()[1].detail).toContain('no such task');
  });

  it('a command that ran out of time or could not be started is logged with why, and the rest still runs', async () => {
    const p = project(['queue']);
    const ends: Any[] = [{ exit: null, timedOut: true, refused: null }, { exit: null, timedOut: false, refused: 'could not run: no memory' }, { exit: 0, timedOut: true, refused: null }, { exit: 0, timedOut: false, refused: null }];
    await PA.runActions({ name: 'bot', event: 'after.merge', actions: FOUR, root: p.root, folder: p.folder }, { run: async () => ({ stdout: '', stderr: '', ...ends.shift() }), hooks: () => p.hooks, held: () => null, now: () => NOW });
    expect(p.log().map((r: Any) => [r.result, r.detail])).toEqual([
      ['power-failed', 'ravenseat resolve Q-1 failed: stopped after 180 minutes'],
      ['power-failed', 'ravenseat approve A-1 failed: could not run: no memory'],
      ['power-failed', 'ravenseat merge A-1 failed: stopped after 180 minutes'],
      ['power', 'ravenseat settings set'],
    ]);
  });

  it('a list of the wrong shape runs nothing, also when a part of it is right', () => {
    const p = project(['queue']);
    const { hooks } = UH.readHooks({ hooks: p.hooks });
    const bad = [[], 'approve A-1', { 0: ['show'] }, ['approve'], [['approve', 'A-1'], 'merge A-1'], [['approve', 1]], [[]], [['--by', 'owner']], [['approve', 'a\0b']], Array.from({ length: 61 }, () => ['show'])];
    for (const actions of bad) {
      const started: Any[] = [];
      const r = UP.applySync('after.merge', [{ entry: hooks['after.merge'][0], stdout: JSON.stringify({ actions }) }], { root: p.root, folder: p.folder, start: (j: Any) => (started.push(j), true) });
      expect(started, JSON.stringify(actions)).toEqual([]);
      expect(r.lines.join(), JSON.stringify(actions)).toMatch(/actions must be a list/);
    }
    expect(p.log()).toHaveLength(bad.length);
  });

  it('only a plugin can return actions, not a single script', () => {
    const v = UP.vet('after.merge', { name: 'x.mjs', may: ['queue'] }, UP.requestsOf(JSON.stringify({ actions: FOUR })));
    expect(v.allowed).toEqual([]);
    expect(v.line).toMatch(/only a plugin/);
  });
});

describe('when the list runs', () => {
  it('waits while a merge holds the lock, before each command', async () => {
    const p = project(['queue']);
    const looks = [{ task: 'B-1' }, { task: 'B-1' }, null, { task: 'B-2' }, null];
    let slept = 0;
    const ran = await p.run(FOUR.slice(0, 2), { held: () => looks.shift() ?? null, sleep: async () => (slept += 1) });
    expect(ran).toEqual(FOUR.slice(0, 2));
    expect(slept).toBe(3);
  });

  it('a lock that never gets free: the list is given up, and the log says so', async () => {
    const p = project(['queue']);
    const ran = await p.run(FOUR, { held: () => ({ task: 'B-1' }), sleep: async (ms: number) => (p.now += ms) });
    expect(ran).toEqual([]);
    expect(p.log()).toHaveLength(1);
    expect(p.log()[0].detail).toMatch(/4 commands were not run/);
  });

  it('starts one detached process with the job, in the project, without the caller\'s own variables', () => {
    const p = project(['queue']);
    const calls: Any[] = [];
    const stdin: string[] = [];
    const ok = PA.start(
      { name: 'bot', event: 'events', actions: FOUR, root: p.root, folder: p.folder },
      { env: { PATH: 'x', RAVENSEAT_PLUGIN_CHAIN: 'one', RAVENSEAT_TRACK: 'A-1', RAVENSEAT_OWNER_SAID: 'yes', QUEUE_FOLDER: p.folder }, spawn: (...x: Any[]) => (calls.push(x), { on: () => undefined, unref: () => undefined, stdin: { on: () => undefined, end: (s: string) => stdin.push(s) } }) },
    );
    expect(ok).toBe(true);
    const [, args, o] = calls[0];
    expect(o).toMatchObject({ cwd: p.root, detached: true });
    const env = Object.entries(o.env).filter(([k]) => k !== 'NODE_OPTIONS'); // hideWindows.cjs adds it on Windows
    expect(Object.fromEntries(env)).toEqual({ PATH: 'x', QUEUE_FOLDER: p.folder, QUEUE_WAIT: 'off', RAVENSEAT_PLUGIN_CHAIN: 'one,bot', RAVENSEAT_PLUGIN: 'bot', RAVENSEAT_PLUGIN_COUNTED: 'returned' });
    // The file says nothing about where to run, and the secret is only on stdin.
    const text = fs.readFileSync(args.at(-2), 'utf8');
    expect(JSON.parse(text)).toEqual({ event: 'events', actions: FOUR, at: expect.any(Number) });
    expect(stdin).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    for (const seen of [text, args.join(' '), JSON.stringify(o.env)]) expect(seen).not.toContain(stdin[0]);
  });

  it('deletes the plugin\'s lists that are too old to be run, and no other plugin\'s', () => {
    const p = project(['queue']);
    const pending = path.join(p.folder, UH.PENDING_DIR);
    fs.mkdirSync(pending);
    const [old, fresh, other] = [`actions-bot-${NOW - PA.WAIT_MAX_MS}-1-a.json`, `actions-bot-${NOW - PA.WAIT_MAX_MS + 1}-1-a.json`, `actions-bot-two-${NOW - PA.WAIT_MAX_MS}-1-a.json`];
    for (const f of [old, fresh, other]) fs.writeFileSync(path.join(pending, f), '{}');
    expect(PA.start({ name: 'bot', event: 'events', actions: FOUR, root: p.root, folder: p.folder }, { env: {}, now: NOW, spawn: () => ({}) })).toBe(true);
    const left = fs.readdirSync(pending);
    expect(left).toHaveLength(3);
    expect(left).toEqual(expect.arrayContaining([fresh, other]));
  });

  it('runs only the list it was started for, unchanged, and none from a track worktree; at most 10 lists wait', async () => {
    const p = project(['queue']);
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), JSON.stringify({ dataFolder: 'q', hooks: p.hooks }));
    const job = { name: 'bot', event: 'events', actions: [['approve', 'A-1']], root: p.root, folder: p.folder };
    const list = () => {
      let args: string[] = [];
      let secret = '';
      const ok = PA.start(job, { env: {}, spawn: (_: Any, x: string[]) => ((args = x), { stdin: { on: () => undefined, end: (s: string) => (secret = s) } }) });
      return { ok, file: args.at(-2) as string, seal: args.at(-1) as string, secret };
    };
    const ran: string[][] = [];
    const run = async (o: Any) => (ran.push(o.argv.slice(2)), { exit: 0, timedOut: false, refused: null, stdout: '', stderr: '' });
    const pending = path.join(p.folder, UH.PENDING_DIR);
    const main = (l: Any, more: Any = {}) => PA.runMain(l.file, l.seal, { secret: l.secret, run, acquire: once, held: () => null, cwd: p.root, root: p.root, folder: p.folder, ...more });

    // A list an agent wrote beside the plugin's own, and one it changed.
    const mine = list();
    const forged = path.join(pending, `actions-bot-${Date.now()}-1-a.json`);
    fs.writeFileSync(forged, JSON.stringify({ ...job, at: Date.now(), actions: [['approve', 'FORGED']] }));
    await main(mine);
    expect(ran).toEqual([['approve', 'A-1']]);
    const changed = list();
    fs.writeFileSync(changed.file, fs.readFileSync(changed.file, 'utf8').replace('A-1', 'B-1'));
    await main(changed);
    await main(list(), { secret: '' });
    await main(list(), { secret: changed.secret });
    expect(ran).toHaveLength(1);
    expect(p.log().slice(-3)).toEqual(Array(3).fill(expect.objectContaining({ result: 'power-refused', detail: expect.stringContaining('is not the one the plugin returned') })));
    // A list in the folder of another project than the one the process runs in.
    const away = list();
    await main(away, { folder: path.join(p.root, 'other') });
    expect(ran).toHaveLength(1);
    fs.rmSync(away.file);

    // The agent starts the process itself, with a seal and a secret of its own, in its worktree.
    const tree = path.join(p.root, 'wt');
    fs.mkdirSync(tree);
    fs.writeFileSync(path.join(tree, '.git'), 'gitdir: ../.git/worktrees/wt\n');
    const own = list();
    await main(own, { cwd: tree });
    expect(ran).toHaveLength(1);
    expect(p.log().at(-1)).toMatchObject({ result: 'power-refused', detail: expect.stringContaining('a track worktree gets no power from a plugin') });

    expect(Array.from({ length: 10 }, () => list().ok)).toEqual([...Array(9).fill(true), false]); // the forged one still waits
  });

  it('a list that waited too long, or behind one that never ends, is not run: the log says so and its file is gone', async () => {
    const p = project(['queue']);
    const ran: Any[] = [];
    const waits: number[] = [];
    const acquire = (dir: string, o: Any) => (waits.push(o.waitMs), once(dir, o));
    const main = (now: number) => {
      let args: string[] = [];
      let secret = '';
      PA.start({ name: 'bot', event: 'events', actions: FOUR, root: p.root, folder: p.folder }, { env: {}, now, spawn: (_: Any, x: string[]) => ((args = x), { stdin: { on: () => undefined, end: (s: string) => (secret = s) } }) });
      const [file, seal] = args.slice(-2);
      return PA.runMain(file, seal, { secret, run: async (o: Any) => (ran.push(o), { exit: 0 }), hooks: () => p.hooks, acquire, held: () => null, cwd: p.root, root: p.root, folder: p.folder });
    };
    const given = { event: 'events', hook: 'bot', result: 'power-failed', detail: 'the list waited for more than 60 minutes: 4 command(s) were not run' };
    await main(Date.now() - PA.WAIT_MAX_MS - 1);
    expect(p.log()).toEqual([expect.objectContaining(given)]);

    const lock = path.join(p.folder, 'plugin-actions-bot.lock');
    const other = QL.acquire(lock, { waitMs: 0 });
    expect(other.ok).toBe(true);
    await main(Date.now());
    expect(p.log()).toEqual([expect.objectContaining(given), expect.objectContaining(given)]);
    expect(waits).toEqual([PA.WAIT_MAX_MS, PA.WAIT_MAX_MS]); // as long as the log says
    expect(QL.release(lock, other.me)).toBe(true); // the other list's lock was left alone
    expect(ran).toEqual([]);
    expect(fs.readdirSync(path.join(p.folder, UH.PENDING_DIR))).toEqual([]);
  });

  it('every event that waits starts the list once: before.merge does so at the merge, not at the early question', () => {
    const p = project(['queue'], 'before.merge');
    const started: Any[] = [];
    const answer = () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout: JSON.stringify({ actions: [['show']] }) });
    const deps = { cfg: { baseBranch: 'main', hooks: p.hooks }, root: p.root, folder: p.folder, files: [], run: answer, start: (j: Any) => (started.push(j), true), log: () => undefined, now: () => NOW };
    LC.beforeMergeApprove({ id: 'A-1', branch: 'queue/A-1' }, deps);
    expect(started).toEqual([]);
    LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, deps);
    expect(started).toMatchObject([{ name: 'bot', event: 'before.merge', actions: [['show']] }]);

    const added = project(['queue'], 'task.added');
    const lines = LC.taskAdded([{ id: 'A-2', title: 'x' }], { ...deps, cfg: { baseBranch: 'main', hooks: added.hooks }, root: added.root, folder: added.folder });
    expect(started).toHaveLength(2);
    expect(lines.join()).not.toContain('ignored');

    const made = project(['queue'], 'worktree.created');
    const gitDir = path.join(made.root, 'gitdir');
    fs.mkdirSync(gitDir);
    LC.worktreeCreated({ worktree: made.root, gitDir, track: 'A-1', branch: 'queue/A-1' }, { ...deps, cfg: { baseBranch: 'main', hooks: made.hooks }, root: made.root, folder: made.folder });
    expect(started.slice(2)).toMatchObject([{ name: 'bot', event: 'worktree.created', actions: [['show']], root: made.root }]);
  });
});

describe('the row in hooks.log for a command the plugin starts itself', () => {
  it('is there only when the command needed the power', () => {
    const power = (may: string[] | null, args: string[]) => project(may).cli(args).power;
    for (const args of [['show'], ['queue', 'show'], ['status'], ['add', '--file', 'a.json', '--proposed'], ['update', 'refresh'], ['heavy', '--', 'x']]) expect(power(['queue'], args), args.join(' ')).toBe(false);
    expect(power(null, ['add', '--file', 'a.json'])).toBe(false);
    // Without --proposed the task waits for nobody's yes, and that takes the power.
    for (const args of [...FOUR, ['queue', 'approve', 'A-1'], ['add', '--file', 'a.json'], ['add', '--file', 'a.json', '--proposed', '--approved']]) expect(power(['queue'], args), args.join(' ')).toBe(true);
  });
});

describe('the limit of 60 commands a minute', () => {
  it('counts the returned actions: number 61 is not run, the plugin is paused, and so is the rest of the list', async () => {
    const p = project(['queue']);
    const sixty = Array.from({ length: 60 }, (_, i) => ['approve', `A-${i}`]);
    expect(await p.run(sixty)).toHaveLength(60);
    expect(PA.pauseOf(p.folder, 'bot')).toBeNull();
    expect(await p.run(FOUR)).toEqual([]);
    expect(PA.pauseOf(p.folder, 'bot')).toMatchObject({ reason: expect.stringMatching(/more than 60/) });
    expect(p.log().at(-1)).toMatchObject({ result: 'power-refused', detail: expect.stringMatching(/paused.*4 commands were not run/) });
  });

  it('counts the commands the plugin starts itself, together with the returned ones, also without a power', async () => {
    const p = project(['queue']);
    await p.run(Array.from({ length: 30 }, () => ['approve', 'A-1']));
    for (let i = 0; i < 30; i++) expect(p.cli(['show']).refuse).toBeNull();
    expect(p.cli(['show']).refuse).toMatch(/paused.*plugins enable bot/);

    const none = project(null);
    for (let i = 0; i < 60; i++) expect(none.cli(['add', '--file', 'a.json']).refuse).toBeNull();
    expect(none.cli(['add', '--file', 'a.json']).refuse).toMatch(/paused/);
    // It stays paused after the minute, until the user turns it on.
    none.now += 10 * 60_000;
    expect(none.cli(['show']).refuse).toMatch(/paused/);
    PA.clearPause(none.folder, 'bot');
    expect(none.cli(['show']).refuse).toBeNull();
  });

  it('is per plugin and per minute', () => {
    const p = project(['queue']);
    for (let i = 0; i < 300; i++) {
      p.now += 1_100;
      expect(p.cli(['show']).refuse).toBeNull();
      expect(p.cli(['show'], { name: 'other' }).refuse).toBeNull();
    }
  });

  it('the count file is cut when it is large, and the last minute still counts', () => {
    const p = project(['queue']);
    const file = path.join(p.folder, 'plugin-events', 'bot.actions');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, `${NOW - 120_000}\n`.repeat(5_000) + `${NOW - 1_000}\n`.repeat(59));
    expect(p.cli(['show']).refuse).toBeNull();
    expect(fs.readFileSync(file, 'utf8')).toBe(`${NOW - 1_000}\n`.repeat(59) + `${NOW}\n`);
    expect(p.cli(['show']).refuse).toMatch(/more than 60/);
  });

  it('a count that cannot be written refuses the command', () => {
    const p = project(['queue']);
    fs.writeFileSync(path.join(p.folder, 'plugin-events'), 'a file where the folder should be');
    expect(p.cli(['show']).refuse).toMatch(/could not be counted/);
  });
});
