// =============================================================
// queueQuestionRegistered.test.ts: receive compares the track's `ownerQuestions=<n>` with the questions the track
// registered with `ravenseat question` (section 6.3 of plans/autonomi-nivaa-utredning.md).
//
// Why: a question written as free text in the report has no category, context or consequence, so the owner would get
// a card with no advice. Receive stops before review and sends the delivery back as a fix round with the exact
// `ravenseat question` command (audit gap 1, receiveChecks.unregisteredQuestions); off, the card is marked as before.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { cleanGitEnv } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;

const queue = () => ({
  tasks: [],
  question: {
    'Q-A': { type: 'question', text: 'First?', track: 'T-1' },
    'Q-B': { type: 'question', text: 'Second?', track: 'T-1' },
    'Q-C': { type: 'question', text: 'Other track?', track: 'T-2' },
    'Q-D': { type: 'question', text: 'From the orchestrator?' },
  },
});

describe('registeredQuestions', () => {
  it('lists the open questions the track registered, in id order', () => {
    expect(L.registeredQuestions(queue(), 'T-1', 2)).toEqual({ registered: ['Q-A', 'Q-B'], unfilled: 0 });
  });

  it('counts what the track said it asked but did not register as unfilled', () => {
    expect(L.registeredQuestions(queue(), 'T-1', 3)).toEqual({ registered: ['Q-A', 'Q-B'], unfilled: 1 });
    expect(L.registeredQuestions(queue(), 'T-3', 2)).toEqual({ registered: [], unfilled: 2 });
  });

  it('never counts below zero, and a bad count is zero', () => {
    expect(L.registeredQuestions(queue(), 'T-1', 1)).toEqual({ registered: ['Q-A', 'Q-B'], unfilled: 0 });
    expect(L.registeredQuestions(queue(), 'T-1', 'x')).toEqual({ registered: ['Q-A', 'Q-B'], unfilled: 0 });
    expect(L.registeredQuestions({}, 'T-1', 1)).toEqual({ registered: [], unfilled: 1 });
  });

  it('the receive note says what happened in one line, and nothing when all are registered', () => {
    expect(L.registeredQuestionNote('T-1', { registered: ['Q-A'], unfilled: 1 }, 'ravenseat')).toBe(
      'NOTE: T-1 asked 1 owner question as free text instead of registering it with ravenseat question. ' +
        'The card says "Not filled in by the agent" (no category, context or consequence). Registered: Q-A.',
    );
    expect(L.registeredQuestionNote('T-1', { registered: [], unfilled: 2 }, 'ravenseat')).toContain('asked 2 owner questions as free text');
    expect(L.registeredQuestionNote('T-1', { registered: ['Q-A'], unfilled: 0 }, 'ravenseat')).toBeNull();
  });

  it('the stop line names the track, how many are missing and the exact command with every card field', () => {
    const line = L.registeredQuestionNote('T-1', { registered: ['Q-A'], unfilled: 2 }, 'ravenseat', { stop: true });
    expect(line).not.toContain('\n');
    expect(line).toMatch(/^STOP: T-1 said it asked 3 owner questions but registered 1 \(2 missing\)/);
    for (const f of ['ravenseat question <id>', '--text', '--category', '--context', '--if-yes', '--if-no', '--recommendation', '--choice'])
      expect(line).toContain(f);
    expect(L.registeredQuestionNote('T-1', { registered: [], unfilled: 0 }, 'ravenseat', { stop: true })).toBeNull();
  });
});

// CLI-QUESTION-READ-1 (reviewer-challenger#3:L1 and L2 on ASK-ONCE-1).
describe('askedInReport: what the report asks beside the registered questions', () => {
  const q = (added_at: string) => ({ type: 'question', text: 'Which one?', track: 'A', added_at });
  const task = { id: 'A', started: '2026-01-01T00:00:00.000Z' };
  const OLD = { 'Q-OLD': q('2025-12-01T00:00:00.000Z') };
  const BOTH = { ...OLD, 'Q-NEW': q('2026-01-01T01:00:00.000Z') };
  const LONG = `- Q-OLD: still open. ${'More about it. '.repeat(120)}`;
  it.each([
    ['new free text without a question mark', OLD, 1, '- Q-OLD (still open)\n- Tell me which format to use', 1],
    ['new free text that names an unknown id', OLD, 1, '- Q-OLD (still open)\n- Q-GONE: the format', 1],
    ['its question mark is past the cut', OLD, 1, `- Q-OLD (still open)\n- ${'About the format. '.repeat(100)}Which one?`, 1],
    ['the whole item is past the cut', OLD, 1, `${LONG}\n- Which format?`, 1],
    ['paragraphs without list marks', OLD, 1, 'Q-OLD: still open.\n\nTell me which format to use.', 1],
    ["this round's own question without punctuation after its id", BOTH, 2, '- Q-NEW Which format?\n- Q-OLD: An older one?', 0],
    ['only registered questions, one long', BOTH, 2, `${LONG}\n- Q-NEW: Which format?`, 0],
    ['an intro, the options of a question and a closing line are no items', OLD, 1, 'Still open:\n- Q-OLD: which format?\n  - CSV\n  - JSON\n\n  CSV is smaller.\n\nThe rest is built.', 0],
    ['"none" beside it is no item', OLD, 1, '- Q-OLD (still open)\n- None.', 0],
  ])('%s', async (_name, question, count, list, unfilled) => {
    const { askedInReport } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const asked = L.trackQuestion({ result: { ownerQuestions: count }, reportText: `## Owner questions\n\n${list}\n\n## Next\n- Other?\n` });
    expect(askedInReport({ question, resolved: [] }, task, asked)).toMatchObject({ unfilled, registered: Object.keys(question).sort() });
  });
});

// ---- receive: the NOTE line and the marked card ------------------------------------------------------------------

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

// CLI-QUESTION-READ-1 (FR-237): the real command; its output and refusals in detail are in questionShow.test.ts.
describe('queue.mjs question <id>', () => {
  const Q1 = { type: 'question', text: 'Which format?', category: 'product', context: 'The export needs one.', choices: ['CSV', 'JSON'], recommendation: 'CSV', if_yes: 'CSV.', if_no: 'JSON.' };
  const ANSWER = { time: '2026-12-27T06:00:00.000Z', answer: 'CSV', by: 'owner' };
  const setup = () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-qread-'));
    temporary.push(folder);
    seedQueue(folder, { tasks: [], extra: { question: { 'Q-1': Q1, 'Q-2': Q1 }, resolved: ['Q-1'], resolutions: { 'Q-1': ANSWER } } });
    const file = path.join(folder, 'queue.json');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'question', ...args], {
        encoding: 'utf8', windowsHide: true, env: cleanGitEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') }),
      });
    return { file, run, text: () => fs.readFileSync(file, 'utf8') };
  };

  it('with only an id, with or without --json, prints the question with its answer and leaves queue.json unchanged', () => {
    const { file, run, text } = setup();
    const before = text();
    const plain = run('Q-1');
    expect(text()).toBe(before);
    expect(plain.stdout).toContain('answer: CSV (by owner, ');
    const json = run('Q-1', '--json');
    expect(text()).toBe(before);
    expect(JSON.parse(json.stdout)).toMatchObject({ id: 'Q-1', ...Q1, resolution: ANSWER });
    expect(run('Q-GONE')).toMatchObject({ status: 1, stdout: '', stderr: 'Unknown question Q-GONE\n' });
    expect(text()).toBe(before);
    fs.writeFileSync(file, '{ broken');
    const broken = run('Q-1');
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain('queue.json does not parse');
  });

  it('with a field it writes as before, also beside --json', () => {
    const { run, text } = setup();
    const r = run('Q-2', '--text', 'Which formats?', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Question set (1): Q-2');
    expect(JSON.parse(text()).question['Q-2']).toMatchObject({ ...Q1, text: 'Which formats?' });
  });
});

describe('queue.mjs receive with owner questions', () => {
  /** Task A on queue/A with one commit; the report says ownerQuestions=<asked>; `question` is the queue's question map. */
  const setup = (asked: number, question: object, config: object | null = null) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-qreg-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (file: string, text: string) => {
      fs.writeFileSync(path.join(repo, file), text);
      g(['add', '--', file]);
    };
    g(['init', '-q', '-b', 'main']);
    put('a.txt', 'start\n');
    g(['commit', '-q', '-m', 'start']);
    g(['switch', '-q', '-c', 'queue/A']);
    put('a.txt', 'track A\n');
    g(['commit', '-q', '-m', 'track A']);
    g(['switch', '-q', 'main']);
    const task = {
      id: 'A',
      title: 'Task A',
      domain: 'dom-A',
      class: 'K',
      status: 'running',
      mission: 'The mission for A.',
      value: 5,
      content_min: 60,
      depends_on: [],
      waiting_on: [],
      owned_files: ['a.txt'],
      started: '2026-01-01T00:00:00.000Z',
      branch: 'queue/A',
      migr_block: null,
      scratchpad: scratch,
    };
    seedQueue(folder, { now: task.started, extra: { next_migr: 3600, question }, tasks: [task] });
    if (config) fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify(config));
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    fs.writeFileSync(
      path.join(scratch, 'A', 'track-result.md'),
      `RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=${asked} edge=-\n\n` +
        '## Owner questions\n1. Should the export include archived rows?\n',
    );
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    delete env.QUEUE_CONFIG;
    const receive = (...more: string[]) =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'receive', 'A', ...more], { encoding: 'utf8', env, cwd: folder });
    /** The track agent's last answer, in its transcript and the time log. */
    const reply = (text: string) => {
      const session = path.join(folder, 'transcripts', 'session1', 'subagents');
      fs.mkdirSync(session, { recursive: true });
      const time = new Date().toISOString();
      const rows = [
        { type: 'user', timestamp: time, message: { content: 'You are track A.' } },
        { type: 'assistant', timestamp: time, message: { id: 's1', model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } },
      ];
      fs.writeFileSync(path.join(session, 'agent-trackA1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
      fs.appendFileSync(env.QUEUE_TIME_LOG!, `${JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'trackA1', agent_type: 'track', tokens: { input: 1 }, model: 'claude-opus-5-5' })}\n`);
    };
    const task0 = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0];
    return { receive, reply, task0, scratch };
  };
  const block = (t: any) => (t.blocks ?? []).find((b: any) => b.code === 'track-question' && !b.to);

  it('a question in free text: receive stops before review with one STOP line and sends the delivery back as a fix round', () => {
    const m = setup(1, {});
    const r = m.receive();
    expect(r.status).not.toBe(0);
    const stop = r.stdout.split('\n').filter((l) => l.startsWith('STOP: A '));
    expect(stop).toHaveLength(1);
    expect(stop[0]).toContain('registered 0 (1 missing)');
    expect(stop[0]).toContain('question <id> --text');
    const t = m.task0();
    expect(t.status).toBe('review');
    expect(block(t)).toBeUndefined();
    expect((t.blocks ?? []).find((b: any) => !b.to)).toMatchObject({ code: 'gate-red' });
    expect(t.resumed).toMatchObject([{ round: 1, reason: 'fix' }]);
    // The brief names the findings file, which carries the stop line and the free-text question to register.
    const brief = fs.readFileSync(path.join(m.scratch, 'prompt-A-r1.md'), 'utf8');
    const findings = path.join(m.scratch, 'findings-A-r1.md');
    expect(brief).toContain(findings);
    expect(fs.readFileSync(findings, 'utf8')).toContain('question <id> --text');
    expect(fs.readFileSync(findings, 'utf8')).toContain('Should the export include archived rows?');
  });

  it('with receiveChecks.unregisteredQuestions off: one NOTE line, the card marked, and the delivery still goes to review', () => {
    const m = setup(1, {}, { receiveChecks: { unregisteredQuestions: false } });
    const r = m.receive();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('NOTE: A asked 1 owner question as free text instead of registering it with');
    const t = m.task0();
    expect(t.status).toBe('review');
    expect(block(t)).toMatchObject({ unfilled: 1, registered: [] });
  });

  it('every question registered: no NOTE, and the card lists them', () => {
    const m = setup(1, { 'Q-X': { type: 'question', text: 'Archived rows?', track: 'A', category: 'product', added_at: '2026-01-01T01:00:00.000Z' } });
    const r = m.receive();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('as free text');
    expect(block(m.task0())).toMatchObject({ unfilled: 0, registered: ['Q-X'] });
    // IN-9 #61: the reminder line the orchestrator repeats in the chat, for every open owner question.
    expect(r.stdout).toContain('1 waiting on you: Q-X');
  });

  // ASK-ONCE-1 (reviewer#1:M2): with the older one counted, unfilled was 0 and the free text had no card.
  it("a question from an earlier round does not stand in for this round's free text", () => {
    const m = setup(1, { 'Q-OLD': { type: 'question', text: 'An older one?', track: 'A', category: 'product', added_at: '2025-12-01T00:00:00.000Z' } });
    const r = m.receive();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(block(m.task0())).toMatchObject({ unfilled: 1, registered: [] });
  });

  // ASK-ONCE-1 (reviewer-challenger#2:L1): the older question counted in ownerQuestions=<n> got a second card.
  it.each([
    ['listed alone', 1, '- Q-OLD (still open)', 0],
    ['listed beside this round\'s own', 2, '- Q-NEW: Which format?\n- Q-OLD: An older one?', 0],
    ['listed, but only new free text is counted', 1, '- Q-OLD (still open)\n- Should it cover PowerShell?', 1],
  ])('a still-open question from an earlier round, %s', (_name, asked, list, unfilled) => {
    const q = (added_at: string) => ({ type: 'question', text: 'Which one?', track: 'A', category: 'product', added_at });
    const own = asked === 2 ? { 'Q-NEW': q('2026-01-01T01:00:00.000Z') } : {};
    const m = setup(asked, { 'Q-OLD': q('2025-12-01T00:00:00.000Z'), ...own });
    const file = path.join(m.scratch, 'A', 'track-result.md');
    fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').split('\n')[0]}\n\n## Owner questions\n\n${list}\n`);
    const r = m.receive();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.includes('as free text')).toBe(unfilled > 0);
    expect(block(m.task0())).toMatchObject({ unfilled, registered: [...Object.keys(own), 'Q-OLD'] });
  });

  // RECEIVE-ALL-1 (reviewer-security#1:M1): the reply was recorded first, so it hid the report's question and its PARTIAL.
  it("a reply that says DONE does not hide what the report says; the orchestrator's --result does", () => {
    const m = setup(1, { 'Q-X': { type: 'question', text: 'Archived rows?', track: 'A', category: 'product', added_at: '2026-01-01T01:00:00.000Z' } });
    const file = path.join(m.scratch, 'A', 'track-result.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('status=DONE', 'status=PARTIAL'));
    m.reply('RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-');
    const r = m.receive();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.split('\n').filter((l) => l.startsWith("NOTE: A's reply says "))).toHaveLength(1);
    expect(m.task0()).toMatchObject({ delivered_partial: true, result: { status: 'PARTIAL', ownerQuestions: 1 } });
    expect(block(m.task0())).toMatchObject({ registered: ['Q-X'] });
    const own = m.receive('--result', 'RESULT status=DONE branch=queue/A commits=1 ownerQuestions=0');
    expect(own.stdout).not.toContain("NOTE: A's reply says ");
    expect(m.task0().result).toMatchObject({ status: 'DONE', ownerQuestions: 0 });
  });

  it('no open owner question: no reminder line', () => {
    const r = setup(0, {}).receive();    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('waiting on you');
  });
});
