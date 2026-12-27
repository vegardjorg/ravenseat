// =============================================================
// hostDispatch.test.ts: HN-4, dispatch through the host. The helper agents (reviewers, triage) are neutral descriptors
// ({ role, prompt, message }) that the running host's adapter turns into its own lines; each adapter recognizes its
// own start lines (isDispatchLine); the "send it to the running track" advice is the host's relayWord(); the mission
// addendum is the task's client's. With the Claude host every line is byte-identical to the lines before HN-4; with a
// Codex host (injected) the lines come from the Codex adapter.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MERGE = require('../../../../plugin/scripts/orchestrator/lib/logic/merge.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const EXT = require('../../../../plugin/scripts/orchestrator/lib/logic/external.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { agentRef } = require('../../../../plugin/scripts/orchestrator/lib/projectRoot.js');

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');

const codex = CL.clientFor('codex');
const claude = CL.clientFor('claude');
const antigravity = CL.clientFor('antigravity');

// receiveRecord.mjs's reviewer descriptors (one with a binding message, one custom helper) and fill's triage helper.
const reviewers = [
  { role: 'reviewer-docs', prompt: 'C:\\s\\review-X-docs.md', bare: false },
  { role: 'my-helper', prompt: 'C:\\s\\review-X-my.md', bare: true, message: 'Review X; read C:\\s\\review-X-my.md' },
];
const triage = () => T.triageStep({ id: 'TK-1' }, 'C:\\s\\triage-TK-1.md').agent;

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.RAVENSEAT_HOST;
  process.env.RAVENSEAT_HOST = 'claude';
});
afterEach(() => {
  if (saved === undefined) delete process.env.RAVENSEAT_HOST;
  else process.env.RAVENSEAT_HOST = saved;
});

describe('HN-4 acceptance 1: with the Claude host the fill and receive agent lines are unchanged', () => {
  it('receive: the reviewer block is the pre-HN-4 Claude block, byte for byte', () => {
    const docs = agentRef('reviewer-docs');
    expect(MERGE.concurrentBlock(reviewers)).toEqual([
      'Start these in the SAME turn:',
      expect.stringMatching(new RegExp(`^  subagent_type=${docs.replace(':', ':')}( · model=\\w+)? · message: the content of C:\\\\s\\\\review-X-docs\\.md$`)),
      expect.stringMatching(/^ {2}subagent_type=my-helper( · model=\w+)? · message: Review X; read C:\\s\\review-X-my\.md$/),
    ]);
    // The neutral `role` and the older `subagent_type` give the same line (the Claude adapter takes both).
    const legacy = reviewers.map(({ role, ...rest }) => ({ subagent_type: role, ...rest }));
    expect(MERGE.concurrentBlock(reviewers)).toEqual(claude.sameTurnBlock(legacy));
    // Written out in full, so a lost model or effort part is seen (the lines above take a line without one).
    expect(MERGE.concurrentBlock([{ ...reviewers[1], model: 'sonnet', effort: 'high' }])).toEqual([
      'Start these in the SAME turn:',
      '  subagent_type=my-helper · model=sonnet · effort=high · message: Review X; read C:\\s\\review-X-my.md',
    ]);
  });

  it('fill: the triage helper is a neutral descriptor and its line is the pre-HN-4 one', () => {
    const agent = triage();
    expect(agent).toMatchObject({ id: 'TK-1', role: T.TRIAGE, prompt: 'C:\\s\\triage-TK-1.md' });
    expect(agent).not.toHaveProperty('subagent_type');
    const lines = CL.sameTurnLines([], [agent]);
    expect(lines[0]).toBe('Start these in the SAME turn:');
    expect(lines[1]).toMatch(new RegExp(`^  subagent_type=${agentRef(T.TRIAGE)}( · model=\\w+)? · message: You are the triage helper for track TK-1`));
    expect(lines).toEqual(claude.sameTurnBlock([{ ...agent, subagent_type: agent.role }]));
  });

  it('the relay advice is still "SendMessage", and the Claude lines are its own', () => {
    expect(CL.relayWord()).toBe('SendMessage');
    const [, line] = MERGE.concurrentBlock(reviewers);
    expect(CL.dispatchAdapterOf(line, { helper: true })).toBe(claude);
    expect(claude.dispatchHeader).toBe('Start these in the SAME turn:');
  });

  it('a wrong RAVENSEAT_HOST never breaks the advice text (default words), but a start block refuses it', () => {
    process.env.RAVENSEAT_HOST = 'no-such-client';
    expect(CL.relayWord()).toBe('SendMessage');
    expect(() => MERGE.concurrentBlock(reviewers)).toThrow(/Unknown client "no-such-client"/);
    // A task that waits because of it says so, never "the owner runs it by hand" (HN-1 review).
    const wait = SEL.clientWait({ id: 'A-1', client: 'claude' });
    expect(wait).toMatch(/^no task starts: Unknown client "no-such-client".*RAVENSEAT_HOST/);
    expect(wait).not.toContain('by hand');
  });

  it('autonomy still lifts the Claude reviewer block from a receive output', () => {
    const block = MERGE.concurrentBlock(reviewers);
    const out = ['RESULT status=DONE', ...block, 'Merge (after an approved review, from Bash): ravenseat merge X'].join('\n');
    expect(AU.liftReceiveLines(out, 'X')).toEqual({ reviewers: block, merge: 'Merge (after an approved review, from Bash): ravenseat merge X', ready: false });
  });
});

describe('HN-4 acceptance 2: with a Codex host the lines come from the Codex adapter', () => {
  it('receive: the reviewer block is the Codex helper block', () => {
    expect(MERGE.concurrentBlock(reviewers, { hostAdapter: codex })).toEqual([
      'Start these helpers in the SAME turn (Codex host):',
      '  role=reviewer-docs · message: the content of C:\\s\\review-X-docs.md',
      '  role=my-helper · message: Review X; read C:\\s\\review-X-my.md',
    ]);
  });

  it('fill: the triage helper line is the Codex one, and a Codex track has a block of its own', () => {
    const lines = CL.sameTurnLines([], [triage()], { hostAdapter: codex });
    expect(lines[0]).toBe('Start these helpers in the SAME turn (Codex host):');
    expect(lines[1]).toMatch(/^ {2}role=triage · message: You are the triage helper for track TK-1/);
    expect(lines.join('\n')).not.toContain('subagent_type');
    const track = codex.dispatch({
      task_id: 'R7', track_id: 'R7', role: 'track', client: 'codex', class: 'U', worktree: '.claude/worktrees/queue-R7', branch: 'queue/R7',
      base_sha: '0123456789abcdef0123456789abcdef01234567', prompt_file: '/scratch/prompt-R7.md', expects: ['report', 'handover', 'result'],
      effort: 'medium', migr_block: null, new: true, warning: false,
    });
    const both = codex.sameTurnBlock([track, triage()]);
    expect(both[0]).toBe('Start each of these commands in the SAME turn (Codex, full access; each is a run of its own):');
    expect(both[1]).toMatch(/^ {2}codex /);
    expect(both[2]).toBe('Start these helpers in the SAME turn (Codex host):');
  });

  it('fill with more helpers than one turn takes: every group is in the host adapter\'s words', async () => {
    const R = await import('../../../../plugin/scripts/orchestrator/cli/run.mjs');
    const five = Array.from({ length: R.STAGGER_SIZE + 1 }, () => triage());
    const lines = R.staggeredStartLines([], five, R.STAGGER_SIZE, { hostAdapter: codex }) as string[];
    expect(lines[0]).toMatch(/^STAGGER: 5 agent starts in 2 groups/);
    expect(lines.filter((l) => l === 'Start these helpers in the SAME turn (Codex host):')).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('  role=triage '))).toHaveLength(5);
    expect(lines.join('\n')).not.toContain('subagent_type');
  });

  it('away apply: a client without a hook payload cannot have the line checked again, so it does not run', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AWAY = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');
    for (const client of [{}, { hooks: {} }]) expect(AWAY.reassess({ command: 'git status', cwd: '.' }, { client })).toEqual({ ok: false, why: 'the guard could not check it again' });
  });

  it('wait: a host with a proven wakeup gets no advice, an unproven one its own lines, and one without lines a neutral one', async () => {
    const W = await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs');
    const wakeLines = ({ command }: { command: string }) => [`wake with ${command}`];
    const host = (automaticWakeupVerified: boolean) => ({ wakeLines, readiness: { automaticWakeupVerified } });
    expect(W.wakeAdvice(host(true), { cli: 'rs' })).toEqual([]);
    expect(W.wakeAdvice(host(false), { cli: 'rs', pulse: true })).toEqual(['wake with rs wait --pulse']);
    expect(W.wakeAdvice({}, { cli: 'rs' })[0]).toMatch(/^Wakeup: unknown for this host/);
  });

  it('the Codex lines are recognized by the Codex adapter, and autonomy lifts them under the Codex header', () => {
    const block = MERGE.concurrentBlock(reviewers, { hostAdapter: codex });
    expect(CL.dispatchAdapterOf(block[1], { helper: true })).toBe(codex);
    const out = [...block, 'Merge (after an approved review, from Bash): ravenseat merge X'].join('\n');
    expect(AU.liftReceiveLines(out, 'X').reviewers).toEqual(block);
    // Without its header, or mixed with a Claude line, nothing is lifted (fail closed).
    expect(AU.liftReceiveLines([...block.slice(1), 'Merge (from Bash): ravenseat merge X'].join('\n'), 'X').reviewers).toEqual([]);
    const mixed = [block[0], block[1], '  subagent_type=x · message: m', 'Merge (from Bash): ravenseat merge X'].join('\n');
    expect(AU.liftReceiveLines(mixed, 'X').reviewers).toEqual([]);
  });

  it('the relay advice is the Codex adapter\'s words', () => {
    expect(CL.relayWord({ hostAdapter: codex })).toBe(codex.relayWord());
    expect(CL.relayWord({ hostAdapter: codex })).not.toContain('SendMessage');
  });

  it('an Antigravity host keeps its intent form for helpers (role renamed in place to subagent_type)', () => {
    const [line] = MERGE.concurrentBlock([triage()], { hostAdapter: antigravity });
    expect(line.startsWith('Antigravity dispatch intent {"id":"TK-1","subagent_type":"triage",')).toBe(true);
    expect(antigravity.isDispatchLine(line, { helper: true })).toBe(true);
    expect(CL.relayWord({ hostAdapter: antigravity })).toBe('send_message');
  });
});

describe('HN-4: receive\'s summary keeps each adapter\'s own start lines, and only those', () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');

  it('keeps the Codex helper line and the exact Codex track command', async () => {
    const R = await load();
    const [, helper] = MERGE.concurrentBlock(reviewers, { hostAdapter: codex });
    expect(R.summaryKeeps(helper)).toBe(true);
    const track = codex.sameTurnBlock([codex.dispatch({
      task_id: 'R7', track_id: 'R7', role: 'track', client: 'codex', class: 'U', worktree: '.claude/worktrees/queue-R7', branch: 'queue/R7',
      prompt_file: '/scratch/prompt-R7.md', expects: ['report', 'handover', 'result'], effort: 'medium', migr_block: null, new: true, warning: false,
    })])[1];
    expect(R.summaryKeeps(track)).toBe(true);
  });

  it('does not keep a line that only names codex or looks loosely like a helper', async () => {
    const R = await load();
    for (const l of ['  codex said hello', '  codex exec something else', 'codex exec --sandbox danger-full-access x','role=x · message: m', '  role= · message: m'])
      expect(R.summaryKeeps(l)).toBe(false);
    expect(CL.dispatchAdapterOf('  codex said hello')).toBeNull();
  });
});

describe('HN-4: the mission addendum is the task\'s client\'s', () => {
  const task = (client?: string) => ({ id: 'A-1', class: 'K', status: 'waiting', owned_files: [], ...(client ? { client } : {}) });
  const ownLine = (o: object) => EXT.trackBlock(o, { tasks: [o] }, { text: 'x', catalog: [], briefs: [] }).split('\n').find((l: string) => l.startsWith('**Ownership in the queue:**')) ?? '';

  it('an unknown task client falls back to the default (Claude) text and never throws (validate reports the client)', () => {
    expect(() => CL.worker('nosuchclient')).toThrow(/Unknown client/);
    expect(() => ownLine(task('nosuchclient'))).not.toThrow();
    expect(ownLine(task('nosuchclient'))).toContain(claude.missionAddendum({}).reportOutside);
  });

  it('a task without a client keeps the default (Claude) text; a Codex task gets the Codex text', () => {
    expect(ownLine(task())).toContain(claude.missionAddendum({}).reportOutside);
    expect(ownLine(task('codex'))).toContain(codex.missionAddendum({}).reportOutside);
    expect(ownLine(task('codex'))).not.toContain(claude.missionAddendum({}).reportOutside);
  });
});
