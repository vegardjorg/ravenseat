// =============================================================
// codexSession.test.ts: what the owner wrote in a Codex chat, read from the session file (lib/clients/codex/session.js,
// lib/approval/transcript.js; SELF-ACCESS-1). Hand-made files in a temp folder; no process, and never a call to codex.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asks, compacted, padding, runs, says, THREAD, waitingGit, writeSession, type Row } from './codexSessionRows';
import * as AG from './antigravitySessionRows';

const require = createRequire(import.meta.url);
const CS = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/session.js');
const { ownerAnswerOfTranscript } = require('../../../../plugin/scripts/orchestrator/lib/approval/transcript.js');

const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-session-'));
afterAll(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const answer = (rows: (Row | string)[], source: unknown = 'vscode') => ownerAnswerOfTranscript(writeSession(HOME, rows, { source }));
const QUESTION = 'May I approve A-1?';
/** What the queue sends to wake an idle Codex session, word for word. */
const WAKE = 'Ravenseat: the queue changed. Run ravenseat pulse-check.';

let turns = 0;
/**
 * One message in a terminal session: the two rows codex-cli 0.179.0 wrote on 2026-12-27, with every field and mark they had.
 * The ids and the text are made up. trigger: "user" for a terminal turn, typed or given as `codex "<text>"` (an accepted limit:
 * the two count alike), "queue" for what `codex queue` sent to an idle session (during a running turn: not measured).
 */
const terminal = (text: string, trigger: string): Row[] => {
  const at = Date.now() - 5000;
  const [timestamp, turn, id] = [new Date(at).toISOString(), `turn-t${(turns += 1)}`, `msg_t${turns}`];
  const started = {
    type: 'task_started',
    turn_attribution: { turn_id: turn, turn_trigger: trigger, parent_turn_id: null, initiating_agent_path: null, root_turn_id: turn },
    turn_id: turn, root_turn_id: turn, started_at: Math.floor(at / 1000), model_context_window: 258400, collaboration_mode_kind: 'default',
  };
  const message = {
    type: 'message', id, role: 'user', content: [{ type: 'input_text', text }],
    internal_chat_message_metadata_passthrough: { turn_id: turn, create_time: at / 1000, content_item_kinds: ['user.text'], content_item_metadata: [{ provenance: { type: 'user' } }] },
  };
  const source = { id: { message_id: id, turn_id: turn, role: 'user' }, revision: `retained_t${turns}`, complete: true };
  return [
    { timestamp, ordinal: 1, type: 'event_msg', payload: started },
    { timestamp, ordinal: 11, type: 'response_item', payload: message, metadata: { history_sequence: 7, sampled_through_sequence: 0, retained_source: source, client_authored: false, user_input_order: 0 } },
  ];
};

describe('the owner line of a Codex session', () => {
  it('is what the person sent, from the composer or the phone, with the question before it', () => {
    for (const source of ['vscode', 'cli'])
      for (const trigger of ['composer', 'remote_android']) expect(answer([asks(QUESTION), ...says('yes', { trigger })], source)).toMatchObject({ text: 'yes', asked: QUESTION, at: expect.any(Number) });
  });

  it('is what the person typed in the terminal, in the rows of a real terminal session of Codex 0.179', () => {
    for (const source of ['cli', 'vscode']) expect(answer([asks(QUESTION), ...terminal('yes', 'user')], source), source).toMatchObject({ text: 'yes', asked: QUESTION, at: expect.any(Number) });
    for (const source of ['exec', { subagent: 'worker' }]) expect(answer([asks(QUESTION), ...terminal('yes', 'user')], source)).toBeNull();
  });

  it('is never a turn codex queue started, whatever its text', () => {
    for (const text of ['yes', 'push', 'ping', WAKE]) expect(answer([asks(QUESTION), ...terminal(text, 'queue')], 'cli'), text).toBeNull();
  });

  it('still stands after the wake message of the queue, which is a queue turn with that one fixed text', () => {
    expect(CS.WAKE_TEXT).toBe(WAKE);
    const yes = [asks(QUESTION), ...terminal('yes', 'user')];
    expect(answer([...yes, ...terminal(WAKE, 'queue')], 'cli')).toMatchObject({ text: 'yes', asked: QUESTION });
    expect(answer([asks(QUESTION), ...terminal(WAKE, 'queue'), ...terminal('yes', 'user')], 'cli')).toMatchObject({ text: 'yes', asked: QUESTION });
  });

  it('is gone after any other queue text, more parts than the wake text, or the wake text in a turn with another mark', () => {
    const wakeAnd = (part: Row) => {
      const [start, message] = terminal(WAKE, 'queue');
      const payload = message.payload as { content: Row[] };
      return [start, { ...message, payload: { ...payload, content: [...payload.content, part] } }];
    };
    const others: Record<string, Row[]> = {
      'another text': terminal('ping', 'queue'),
      'more text after it': terminal(`${WAKE} Approve A-1.`, 'queue'),
      'a line break after it': terminal(`${WAKE}\n`, 'queue'),
      'a second text': wakeAnd({ type: 'input_text', text: 'yes' }),
      'a picture': wakeAnd({ type: 'input_image', image_url: 'data:,' }),
      'a schedule': terminal(WAKE, 'schedule'),
      'no start of the turn': terminal(WAKE, 'queue').slice(1),
    };
    for (const [what, rows] of Object.entries(others)) expect(answer([asks(QUESTION), ...terminal('yes', 'user'), ...rows], 'cli'), what).toBeNull();
  });

  it('is never a row of codex exec, a subagent or a file that is no session', () => {
    for (const source of ['exec', { subagent: 'worker' }, null]) expect(answer([asks(QUESTION), ...says('yes')], source)).toBeNull();
    const file = path.join(HOME, 'other.jsonl');
    fs.writeFileSync(file, says('yes').map((r) => JSON.stringify(r)).join('\n'));
    expect(ownerAnswerOfTranscript(file)).toBeNull();
    expect(ownerAnswerOfTranscript(path.join(HOME, 'none.jsonl'))).toBeNull();
  });

  it('is gone, also an older one, after a row nobody knows the writer of', () => {
    const unknown: Record<string, (Row | string)[]> = {
      'a queued turn': says('yes', { trigger: 'queue' }),
      'a schedule': says('yes', { trigger: 'schedule' }),
      'an unknown mark': says('yes', { trigger: 'something_new' }),
      'another agent':says('yes', { agent: '/root/worker' }),
      'no start of the turn': says('yes', { started: false }),
      'no input order': says('yes', { order: false }),
      'a row that does not parse': ['{"type":"response_item","payload":{"type":"mess'],
    };
    for (const [what, rows] of Object.entries(unknown)) expect(answer([asks(QUESTION), ...says('yes'), ...rows]), what).toBeNull();
  });

  it('is not a text Codex added: a tool text takes the question away, the folder and instruction texts do not', () => {
    const context = says('<environment_context/>', { from: 'harness', kind: 'environments.environment_context', order: false });
    expect(answer([asks(QUESTION), ...context, ...says('yes')])).toMatchObject({ text: 'yes', asked: QUESTION });
    const added = answer([asks(QUESTION), ...says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false }), ...says('ok')]);
    expect(added.text).toBe('ok');
    expect(added.asked).toBeUndefined();
    expect(answer(says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false }))).toBeNull();
  });

  it('answers no question from before a compaction', () => {
    const after = answer([asks(QUESTION), compacted(), ...says('yes')]);
    expect([after.text, after.asked]).toEqual(['yes', undefined]);
  });

  it('is read at the end of a long file; with the start of its turn before the part read, nobody knows who sent it', () => {
    const [start, text] = says('yes');
    expect(answer([padding(), asks(QUESTION), start, text])).toMatchObject({ text: 'yes', asked: QUESTION });
    expect(answer([asks(QUESTION), start, padding(), text])).toBeNull();
  });
});

describe('the owner\'s word for a push in a Codex session (SELF-REST-1)', () => {
  const SHA = 'a1'.repeat(20);
  const GIT_DIR = path.join(HOME, 'git');
  const git = (args: string[]) => {
    if (args[0] === 'for-each-ref') return args.includes('refs/heads/') ? 'main\nfeat/x\nfeat/y\n' : 'v1.2.3\nnightly\n';
    if (args.includes('--git-common-dir')) return GIT_DIR;
    return args.includes('refs/tags/v1.2.3') || args.at(-1)?.endsWith('^{commit}') ? SHA : null;
  };
  let folders = 0;
  /** What git's own check says to this chat; each call has a data folder of its own, unless it is given one. */
  const lets = (rows: (Row | string)[], { cfg = {}, source = 'vscode' as unknown, folder = path.join(HOME, `data-${(folders += 1)}`) } = {}) => {
    fs.mkdirSync(folder, { recursive: true });
    return PB.chatLetsPush({ cfg, transcript: writeSession(HOME, rows, { source }), folder, git });
  };
  const ask = (what: string) => asks(`Should I push ${what} at ${SHA.slice(0, 7)}?`);

  it('the word "push", and a yes or an order for the base, a batch/ branch or a tag, let it go, also a second time', () => {
    // The order names no commit, so the tag must stand where it did when it was given: this one is an hour old.
    const tag = path.join(GIT_DIR, 'refs', 'tags', 'v1.2.3');
    fs.mkdirSync(path.dirname(tag), { recursive: true });
    fs.writeFileSync(tag, SHA);
    fs.utimesSync(tag, Date.now() / 1000 - 3600, Date.now() / 1000 - 3600);
    const order = [asks('The tag v1.2.3 is ready.'), ...says('Oppdater tag på github')];
    const folder = path.join(HOME, 'data-again');
    for (const rows of [order, says('push'), [ask('main'), ...says('yes')], [ask('main to batch/'), ...says('ja')], [ask('tag v1.2.3'), ...says('yes')]])
      for (const again of [1, 2]) expect(lets(rows, { folder }), `${JSON.stringify(rows.at(-1))} ${again}`).toEqual({ ok: true });
  });

  it('a "push" the guard used up on a tag still lets that push go, and a newer line of the owner ends it', () => {
    const folder = path.join(HOME, 'data-tag');
    const rows = [asks('The release is ready.'), ...says('push')];
    fs.mkdirSync(folder, { recursive: true });
    const used = PB.pushYesCheck({ transcript: writeSession(HOME, rows), folderOf: () => folder, command: 'git push origin nightly', kind: 'tag', name: 'nightly', tip: SHA, git });
    expect([used.ok, used.ok && used.commit()]).toEqual([true, true]);
    expect(lets(rows, { folder })).toEqual({ ok: true });
    expect(lets([...rows, ...says('stop')], { folder })).toMatchObject({ ok: false, why: expect.stringContaining('let a tag through') });
  });

  it('a yes or a "push" the shell hook used up on this push still lets it go in git\'s own check, which comes after', () => {
    const yes = [ask('main'), ...says('yes')];
    const inHook = (folder: string) => PB.pushYesCheck({ transcript: writeSession(HOME, yes), folderOf: () => folder, command: 'git push origin main', kind: 'base', name: 'main', tip: SHA, git });
    const word = says('push');
    const uses: [Row[], string, (folder: string) => { commit: () => unknown }][] = [
      [yes, 'data-yes-used', inHook],
      [word, 'data-word-used', (folder) => PB.chatWordCheck({ cfg: {}, transcript: writeSession(HOME, word), folder, tip: SHA })],
    ];
    for (const [rows, name, use] of uses) {
      const folder = path.join(HOME, name);
      fs.mkdirSync(folder, { recursive: true });
      expect(use(folder).commit(), name).toBe(true);
      expect(lets(rows, { folder }), name).toEqual({ ok: true });
    }
    // The hook itself lets no second push go on that yes.
    expect(inHook(path.join(HOME, 'data-yes-used'))).toMatchObject({ ok: false, why: expect.stringContaining('already let one push through') });
  });

  describe('EXT-GUARDS-1: a yes to a push of another branch, used up by the shell hook', () => {
    const [ZEROS, OTHER] = ['0'.repeat(40), 'c3'.repeat(20)];
    const chats: [string, (question: string, answer: string) => string][] = [
      ['Codex', (question, answer) => writeSession(HOME, [asks(question), ...says(answer)])],
      ['Antigravity', (question, answer) => AG.writeTranscript(HOME, [AG.asks(question), AG.says(answer)])],
    ];
    const ref = (name: string, sha = SHA) => ({ sha, ref: name.startsWith('refs/') ? name : `refs/heads/${name}`, was: ZEROS });
    /** The hook lets feat/x go on this chat and uses the yes up; then git's own check for each of `pushes`. */
    const afterHook = (transcript: string, pushes: ReturnType<typeof ref>[][]) => {
      const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
      fs.mkdirSync(folder, { recursive: true });
      const inHook = () => PB.pushYesCheck({ transcript, folderOf: () => folder, command: 'git push origin feat/x', kind: 'branch', name: 'feat/x', tip: SHA, git });
      const used = inHook();
      expect([used.ok, used.ok && used.commit()], used.why).toEqual([true, true]);
      expect(inHook()).toMatchObject({ ok: false });
      return pushes.map((refs) => PB.chatLetsPush({ cfg: {}, transcript, folder, git, refs, to: 'origin' }).ok);
    };

    it.each(chats)('%s: it lets that branch go in git\'s own check, which comes after, and no other push', (_, chat) => {
      for (const said of ['yes', 'ja', 'yes, push it', 'push']) {
        const transcript = chat(`Should I push feat/x at ${SHA.slice(0, 7)}?`, said);
        expect(afterHook(transcript, [[ref('feat/x')]]), said).toEqual([true]);
        const others = [[ref('feat/y')], [ref('main')], [ref('batch/x')], [ref('refs/tags/feat/x')], [ref('feat/x'), ref('main')], [ref('feat/x'), ref('feat/y')]];
        // The word "push" is for the branch as it stands, as before; a plain yes is for the commit the question named.
        if (!/push/.test(said)) others.push([ref('feat/x', OTHER)]);
        expect(afterHook(transcript, others), said).toEqual(others.map(() => false));
      }
    });

    it.each(chats)('%s: a "push" for feat/x after a no to feat/y opens feat/x alone, also when the hook has not used it yet', (name, chat) => {
      const at = `at ${SHA.slice(0, 7)}?`;
      const two = (said: string) =>
        name === 'Codex'
          ? writeSession(HOME, [asks(`Should I push feat/y ${at}`), ...says('no'), asks(`feat/y waits. The tag v1.2.3 is out.\n\nShould I push feat/x ${at}`), ...says(said)])
          : AG.writeTranscript(HOME, [AG.asks(`Should I push feat/y ${at}`), AG.says('no'), AG.asks(`feat/y waits. The tag v1.2.3 is out.\n\nShould I push feat/x ${at}`), AG.says(said)]);
      const pushes = [[ref('feat/x')], [ref('feat/y')], [ref('main')], [ref('refs/tags/v1.2.3')], [ref('feat/x'), ref('feat/y')]];
      const alone = [true, false, false, false, false];
      for (const said of ['yes', 'push', 'yes, push it']) {
        expect(afterHook(two(said), pushes), said).toEqual(alone);
        const unused = path.join(HOME, `data-branch-${(folders += 1)}`);
        fs.mkdirSync(unused, { recursive: true });
        expect(pushes.map((refs) => PB.chatLetsPush({ cfg: {}, transcript: two(said), folder: unused, git, refs, to: 'origin' }).ok), `${said}, not used`).toEqual(alone);
      }
      // A "push" with no question, one that names the base, and one that names two branches.
      const opens = (question: string, said: string, own = git) => {
        const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
        fs.mkdirSync(folder, { recursive: true });
        return ['feat/x', 'feat/y', 'main'].filter((b) => PB.chatLetsPush({ cfg: {}, transcript: chat(question, said), folder, git: own, refs: [ref(b)], to: 'origin' }).ok);
      };
      expect(opens('feat/x is merged.', 'push')).toContain('main');
      expect(opens(`Should I push feat/x ${at}`, 'push main')).toContain('main');
      expect(opens('It is ready.', 'push feat/x')).toEqual(['feat/x']);
      expect(opens(`Should I push feat/x ${at}`, 'push', (args) => (args.includes('refs/heads/') ? null : git(args)))).toEqual([]);
    });

    it.each(chats)('%s: a yes or a "push" the hook used for the base opens the base, also when the message names a merged branch', (_, chat) => {
      const at = `at ${SHA.slice(0, 7)}?`;
      const goes = (transcript: string, folder: string, b: string) => PB.chatLetsPush({ cfg: {}, transcript, folder, git, refs: [ref(b)], to: 'origin' }).ok;
      const uses: [string, string, (transcript: string, folder: string) => { commit: () => unknown; why?: string }][] = [
        ['feat/x is merged. Should I push?', 'push', (transcript, folder) => PB.chatWordCheck({ cfg: {}, transcript, folder, tip: SHA })],
        [`feat/x is merged.\n\nShould I push main ${at}`, 'push', (transcript, folder) => PB.chatWordCheck({ cfg: {}, transcript, folder, tip: SHA })],
        ...['yes', 'ja'].map((said): (typeof uses)[number] => [`feat/x is merged.\n\nShould I push main ${at}`, said, (transcript, folder) => PB.pushYesCheck({ transcript, folderOf: () => folder, command: 'git push origin main', kind: 'base', name: 'main', tip: SHA, git })]),
        ['feat/x is merged, should I push?', 'push', (transcript, folder) => PB.chatWordCheck({ cfg: {}, transcript, folder, tip: SHA })],
      ];
      for (const [question, said, use] of uses) {
        const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
        fs.mkdirSync(folder, { recursive: true });
        const transcript = chat(question, said);
        const used = use(transcript, folder);
        expect(used.commit?.(), `${question} ${said}: ${used.why}`).toBe(true);
        expect(goes(transcript, folder, 'main'), `${question} ${said}`).toBe(true);
      }
      // Used for the base, the word opens no branch that it and its question do not name.
      const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
      fs.mkdirSync(folder, { recursive: true });
      const transcript = chat('feat/x is merged, should I push?', 'push');
      expect(goes(transcript, folder, 'main'), 'not used yet').toBe(false);
      PB.chatWordCheck({ cfg: {}, transcript, folder, tip: SHA }).commit();
      expect(['main', 'feat/y'].map((b) => goes(transcript, folder, b))).toEqual([true, false]);
    });

    it('a "push" that names two branches opens each when the hook has let it go', () => {
      const transcript = writeSession(HOME, says('push feat/x and feat/y'));
      const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
      fs.mkdirSync(folder, { recursive: true });
      const goes = (b: string) => PB.chatLetsPush({ cfg: {}, transcript, folder, git, refs: [ref(b)], to: 'origin' }).ok;
      for (const name of ['feat/x', 'feat/y']) {
        const used = PB.branchWordCheck({ transcript, folder, name, src: name, tip: SHA, git });
        expect([used.skip, used.skip && used.commit()], used.why).toEqual([true, true]);
        expect(goes(name), name).toBe(true);
      }
      expect([goes('feat/x'), goes('main')]).toEqual([true, false]);
    });

    it('a no, an old yes and a yes to another branch open nothing', () => {
      const lets = (rows: Row[], more = {}) => {
        const folder = path.join(HOME, `data-branch-${(folders += 1)}`);
        fs.mkdirSync(folder, { recursive: true });
        return PB.chatLetsPush({ cfg: {}, transcript: writeSession(HOME, rows), folder, git, refs: [ref('feat/x')], to: 'origin', ...more });
      };
      expect(lets([ask('feat/x'), ...says('yes')])).toEqual({ ok: true });
      for (const more of [{ to: 'fork' }, { refs: null }]) expect(lets([ask('feat/x'), ...says('yes')], more), JSON.stringify(more)).toMatchObject({ ok: false });
      for (const rows of [[ask('feat/x'), ...says('no, wait')], [ask('feat/x'), ...says('yes', { at: Date.now() - 31 * 60_000 })], [ask('feat/y'), ...says('yes')], [ask('feat/x or feat/y'), ...says('yes')]])
        expect(lets(rows), JSON.stringify(rows)).toMatchObject({ ok: false });
    });
  });

  it('no word, a no, a yes to something else, an agent\'s session or a row nobody knows the writer of let nothing go', () => {
    const no: [string, { ok: boolean }][] = [
      ['no line', lets([ask('main')])],
      ['a no', lets([ask('main'), ...says('no, wait')])],
      ['a yes to another question', lets([asks('May I merge A-1?'), ...says('yes')])],
      ['a yes to leaving it out', lets([asks('Should I skip the push of main?'), ...says('yes')])],
      ['another commit', lets([asks('Should I push main at b2b2b2b?'), ...says('yes')])],
      ['an old yes', lets([ask('main'), ...says('yes', { at: Date.now() - 31 * 60_000 })])],
      ['codex exec', lets(says('push'), { source: 'exec' })],
      ['a schedule', lets(says('push', { trigger: 'schedule' }))],
      ['an unreadable row', lets([...says('push'), '{"type":"resp'])],
      ['approvals.ask', lets(says('push'), { cfg: { approvals: { ask: true } } })],
    ];
    for (const [what, r] of no) expect(r, what).toEqual({ ok: false, why: expect.stringMatching(/\w/) });
  });

  it('push-check reads the session it runs in: with "push" there it may show the push step, and not without it', () => {
    const said = (rows: Row[]) => {
      writeSession(HOME, rows);
      return PB.ownerSaidPush({ env: { CODEX_THREAD_ID: THREAD }, home: HOME, folder: HOME });
    };
    expect(said(says('push'))).toBe(true);
    expect(said([ask('main'), ...says('not now')])).toBe(false);
  });
});

describe('push.mode as the owner\'s standing word (SELF-AUTOPUSH-1)', () => {
  const SHA = 'a1'.repeat(20);
  const PER_MERGE = { mode: 'per-merge' };
  let folders = 0;
  /** Does the mode let `sha` go to `to`? `files`: what the data folder holds. */
  const lets = (push: unknown, { git = waitingGit({ tip: SHA }), files = {}, cfg = {}, ...x }: { git?: (args: string[]) => string | null; files?: Record<string, unknown>; cfg?: Row; [more: string]: unknown } = {}) => {
    const folder = path.join(HOME, `mode-${(folders += 1)}`);
    fs.mkdirSync(folder, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), typeof text === 'string' ? text : JSON.stringify(text));
    return PB.modeLetsPush({ cfg: { baseBranch: 'main', remote: 'origin', push, ...cfg }, folder, git, sha: SHA, to: 'main', ...x });
  };
  const tenTasks = waitingGit({ tip: SHA, ids: Array.from({ length: 10 }, (_, i) => `A-${i + 1}`) });
  const health = (status: string, tip = SHA) => ({ 'base-health.json': { current: { tip, status, at: new Date().toISOString() }, history: [] } });

  it('per-merge lets the base go at once, and threshold when the batch is large enough', () => {
    expect(lets(PER_MERGE)).toEqual({ ok: true });
    expect(lets({ mode: 'threshold' }, { git: tenTasks })).toEqual({ ok: true });
    expect(lets({ mode: 'threshold', minTasks: 1 })).toEqual({ ok: true });
    expect(lets({ mode: 'threshold' })).toEqual({ ok: false, why: expect.stringContaining('1 of 10 merged tasks') });
    // The first push of the base has no batch to count, as in the push guard.
    expect(lets({ mode: 'threshold' }, { git: waitingGit({ tip: SHA, first: true }) })).toEqual({ ok: true });
  });

  it('with git\'s own word for what the remote has (was), only all zeros is a first push, whatever the tracking ref says', () => {
    const [zeros, was] = ['0'.repeat(40), 'b2'.repeat(20)];
    const noRef = (ids: (string | null)[] = ['A-1']) => waitingGit({ tip: SHA, ids, first: true });
    expect(lets({ mode: 'threshold' }, { git: noRef(), was })).toEqual({ ok: false, why: expect.stringContaining('1 of 10 merged tasks') });
    expect(lets(PER_MERGE, { git: noRef([null, 'A-1']), was })).toEqual({ ok: false, why: expect.stringMatching(/not from the queue/) });
    expect(lets(PER_MERGE, { git: noRef(), was })).toEqual({ ok: true });
    expect(lets({ mode: 'threshold' }, { was: zeros })).toEqual({ ok: true });
    expect(lets({ mode: 'threshold' }, { was: zeros, files: health('red') })).toEqual({ ok: false, why: expect.stringContaining('base is red') });
  });

  it('owner, an unknown mode and a config that cannot be read let nothing go', () => {
    for (const push of [undefined, {}, { mode: 'owner' }, { mode: 'always' }]) expect(lets(push, { git: tenTasks }), JSON.stringify(push)).toEqual({ ok: false, why: null });
    expect(lets(PER_MERGE, { cfg: { configError: 'broken' } })).toEqual({ ok: false, why: null });
  });

  it('a red or a missing required gate, a red CI, an unreadable record, a commit from outside and a remote that is ahead hold it, in both modes', () => {
    const CI = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js').CI_FILE;
    const held: [string, Parameters<typeof lets>[1], RegExp][] = [
      ['a red base', { files: health('red') }, /base is red/],
      ['a red base at another commit', { files: health('red', 'd4'.repeat(20)) }, /newest base check was red/],
      ['no gate, and one is required', { cfg: { gates: { full: ['npm test'] } } }, /gate/],
      ['an unreadable record', { files: { 'base-health.json': '{' } }, /could not be read/],
      ['an unreadable CI record', { files: { [CI]: '{' } }, /could not be read/],
      ['a commit from outside', { git: waitingGit({ tip: SHA, ids: [null, 'A-1'] }) }, /^Commit not from the queue waits/],
      ['a remote that is ahead', { git: waitingGit({ tip: SHA, behind: 2 }) }, /2 commit\(s\) not in/],
      ['no git', { git: () => null }, /\w/],
    ];
    for (const mode of ['per-merge', 'threshold'])
      for (const [what, x, why] of held) expect(lets({ mode, minTasks: 1, ...(what.startsWith('no gate') ? { prepush: 'npm run fast' } : {}) }, x), `${mode}: ${what}`).toEqual({ ok: false, why: expect.stringMatching(why) });
    expect(lets(PER_MERGE, { files: health('green') })).toEqual({ ok: true });
    // The first push too: the background push holds it for the same reasons.
    expect(lets(PER_MERGE, { git: waitingGit({ tip: SHA, first: true }), files: health('red') })).toMatchObject({ ok: false });
  });

  it('opens the base alone: no other branch, no delete, no rewrite, and an older or a foreign commit only with a green proof', () => {
    for (const to of ['topic', 'v1.2.3', 'batch/a']) expect(lets(PER_MERGE, { to }), to).toEqual({ ok: false, why: expect.stringContaining('main') });
    for (const sha of ['0'.repeat(40), '', null, 'main']) expect(lets(PER_MERGE, { sha }), String(sha)).toMatchObject({ ok: false });
    expect(lets(PER_MERGE, { was: 'e5'.repeat(20) })).toEqual({ ok: false, why: expect.stringContaining('fast-forward') });
    for (const was of ['0'.repeat(40), 'b2'.repeat(20)]) expect(lets(PER_MERGE, { was }), was).toEqual({ ok: true });
    expect(lets(PER_MERGE, { sha: 'e5'.repeat(20) })).toEqual({ ok: false, why: expect.stringContaining('not on the local main') });
    const older = 'f6'.repeat(20);
    const git = (args: string[]) => (args[0] === 'merge-base' ? '' : waitingGit({ tip: args.some((a) => a.includes(older)) ? older : SHA })(args));
    expect(lets(PER_MERGE, { sha: older, git })).toEqual({ ok: false, why: expect.stringContaining('green proof') });
  });

  it('a batch/ branch goes only while the CI proof is on, and a green CI run counts as the proof of the base', () => {
    const ci = { mode: 'per-merge', prepush: 'npm run fast', ciProof: true, ciProofWorkflows: ['CI'] };
    const none = () => ({ missing: true, code: null, out: '', err: '', timedOut: false });
    expect(lets(ci, { to: 'batch/a', gh: none })).toEqual({ ok: true });
    expect(lets(ci, { to: 'batch/a', sha: '0'.repeat(40), gh: none })).toMatchObject({ ok: false });
    const git = (args: string[]) => (args[0] === 'remote' ? 'https://github.com/o/r.git' : waitingGit({ tip: SHA })(args));
    const run = { databaseId: 1, workflowDatabaseId: 7, workflowName: 'CI', headSha: SHA, status: 'completed', conclusion: 'success', event: 'push' };
    const cfg = { gates: { full: ['npm test'] } };
    expect(lets(ci, { git, cfg, gh: none })).toMatchObject({ ok: false });
    expect(lets(ci, { git, cfg, gh: () => ({ missing: false, code: 0, out: JSON.stringify([run]), err: '', timedOut: false }) })).toEqual({ ok: true });
  });

  it('is no word in the chat: what the owner wrote is still read alone', () => {
    const folder = path.join(HOME, 'mode-chat');
    fs.mkdirSync(folder, { recursive: true });
    const cfg = { baseBranch: 'main', push: PER_MERGE };
    expect(PB.chatLetsPush({ cfg, transcript: writeSession(HOME, [asks('Done.')]), folder, git: waitingGit({ tip: SHA }) })).toMatchObject({ ok: false });
  });
});

describe('the session a command runs in', () => {
  it('is the one file of the thread id Codex gives, in the home folder; never CODEX_HOME, a made-up id or one of two files', () => {
    const file = writeSession(HOME, []);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD }, home: HOME })).toBe(file);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD, CODEX_HOME: path.join(HOME, '.codex') }, home: path.join(HOME, 'none') })).toBeNull();
    for (const id of [undefined, '', 'x', '../x', THREAD.replace('0', 'f')]) expect(CS.ownFile({ env: { CODEX_THREAD_ID: id }, home: HOME }), String(id)).toBeNull();
    const copy = path.join(path.dirname(path.dirname(file)), path.basename(file));
    fs.copyFileSync(file, copy);
    expect(CS.ownFile({ env: { CODEX_THREAD_ID: THREAD }, home: HOME })).toBeNull();
    fs.rmSync(copy);
  });

  it('CDX-BUILDER-PUSH-1: is an agent\'s with a task id, in a helper run and in a linked worktree, and not in the main folder or where there is no git', () => {
    const [main, tree] = [path.join(HOME, 'main'), path.join(HOME, 'tree')];
    const gitDir = path.join(main, '.git', 'worktrees', 'tree');
    for (const dir of [gitDir, tree]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${gitDir}\n`);
    const env = { CODEX_THREAD_ID: THREAD };
    expect(CS.isAgent({ ...env, RAVENSEAT_TASK_ID: 'A-1' }, main)).toBe(true);
    expect(CS.isAgent({ ...env, RAVENSEAT_HELPER_RUN: '1' }, main)).toBe(true);
    expect(CS.isAgent(env, tree)).toBe(true);
    expect(CS.isAgent(env, main)).toBe(false);
    expect(CS.isAgent(env, HOME), 'no git repo: no linked worktree').toBe(false);
  });

  it('ran a command only when a tool call after the line has its words in order', () => {
    const at = Date.now() - 5000;
    const args = ['approve', 'A-1', '--note', "it's fine"];
    const file = writeSession(HOME, [asks('ravenseat approve A-1 --note "it\'s fine"', at + 1000), runs('ravenseat approve A-1 --note "it\'s fine"', at + 2000)]);
    expect(CS.ranHere(file, args, at)).toBe(true);
    expect(CS.ranHere(file, args, at + 3000)).toBe(false);
    expect(CS.ranHere(file, ['approve', 'A-12'], at)).toBe(false);
    expect(CS.ranHere(file, ['approve', 'A'], at)).toBe(true); // the words are there; which call it is, the line and the yes say
    for (const none of [NaN, undefined]) expect(CS.ranHere(file, args, none)).toBe(false);
    expect(CS.ranHere(file, [], at)).toBe(false);
    expect(CS.ranHere(writeSession(HOME, [asks('ravenseat approve A-1', at + 1000)]), ['approve', 'A-1'], at)).toBe(false);
  });

  it('knows the command in each form of a tool call, with the quotes that form escapes', () => {
    const at = Date.now() - 5000;
    for (const type of ['custom_tool_call', 'function_call', 'local_shell_call'] as const) {
      const file = writeSession(HOME, [runs('ravenseat approve A-1 --note "it\'s fine"', at + 1000, type)]);
      expect(CS.ranHere(file, ['approve', 'A-1', '--note', "it's fine"], at), type).toBe(true);
      expect(CS.ranHere(file, ['approve', 'A-2'], at), type).toBe(false);
    }
  });
});
