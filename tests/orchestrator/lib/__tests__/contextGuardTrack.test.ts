// =============================================================
// contextGuardTrack.test.ts: the context guards after automatic compaction (lib/contextGuard.js).
//
// The rules are enforced in lib/contextGuard.js and used by hook-track-context.mjs (PostToolUse), hook-context.mjs
// (UserPromptSubmit, the pause advice) and hook-track-end.mjs (SubagentStop). The tests prove them there: the pure
// functions, and the two track hooks run as processes with a fake transcript, a temporary queue file and (for the end
// gate) a temporary git repo, never the real ones.
//   - A track may compact once: one reminder after the first compaction, PARTIAL at the second or at the hard limit.
//   - The pause advice is given only to the orchestrator, only over 150k and only for whole words.
//   - The end gate blocks ONCE a track that stops without own commits and without an end line, and fails open.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, appendFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type TrackAnswer = null | { key: string; cause: string; message: string; compactions: number };

/* eslint-disable @typescript-eslint/no-require-imports */
const KV = require('../../../../plugin/scripts/orchestrator/lib/contextGuard') as {
  TRACK_HARD_LIMIT: number;
  COMPACT1_MESSAGE: string;
  PAUSE_TIP: string;
  END_REASON: string;
  assessTrackContext: (a: {
    agentType?: string | null;
    compactions?: number;
    context?: number | null;
    hardLimit?: number;
    triggered?: (string | number)[];
  }) => TrackAnswer;
  isPauseMessage: (p: string) => boolean;
  pauseAdvice: (a: {
    prompt: string;
    n: number | null;
    orchestrator: boolean;
    threshold?: number;
    mode?: 'auto' | 'manual';
  }) => null | { systemMessage: string };
  hasEndLine: (a: { lastMessage?: string | null; text?: string | null }) => boolean;
  assessEndGate: (a: {
    agentType?: string | null;
    commits: number | null;
    hasEndLine: boolean;
    alreadyBlocked: boolean;
    stopHookActive?: boolean;
  }) => null | { decision: string; reason: string };
};

describe('assessTrackContext', () => {
  it('0 compactions below the hard limit: nothing', () => {
    expect(KV.assessTrackContext({ agentType: 'track', compactions: 0, context: 200_000 })).toBeNull();
  });
  it('1 compaction: one reminder, no PARTIAL, and only once', () => {
    const s = KV.assessTrackContext({ agentType: 'track', compactions: 1, context: 60_000 });
    expect(s).toMatchObject({ key: 'compact1', compactions: 1 });
    expect(s?.message).toBe(KV.COMPACT1_MESSAGE);
    expect(s?.message).not.toMatch(/PARTIAL/);
    expect(KV.assessTrackContext({ agentType: 'track', compactions: 1, triggered: ['compact1'] })).toBeNull();
  });
  it('2 compactions: PARTIAL with the count, also when the reminder was given', () => {
    const s = KV.assessTrackContext({
      agentType: 'track-d',
      compactions: 2,
      context: null,
      triggered: ['compact1'],
    });
    expect(s).toMatchObject({ key: 'partial', cause: 'compaction', compactions: 2 });
    expect(s?.message).toMatch(/compacted 2 times.*deliver PARTIAL/);
    expect(KV.assessTrackContext({ agentType: 'track', compactions: 3, triggered: ['partial'] })).toBeNull();
  });
  it('the hard limit without compaction gives PARTIAL; an old state (number threshold) counts as given', () => {
    const s = KV.assessTrackContext({ agentType: 'track', compactions: 0, context: 290_000 });
    expect(s).toMatchObject({ key: 'partial', cause: 'hard' });
    expect(KV.TRACK_HARD_LIMIT).toBe(280_000);
    expect(KV.assessTrackContext({ agentType: 'track', context: 290_000, triggered: [280_000] })).toBeNull();
  });
  // trackContext.partialK (off switch, owner request 02.12): 0 = no PARTIAL at all (neither the 2nd compaction nor the
  // hard limit); the first compaction reminder stays. TRACK_CONTEXT_WARNING wins over the setting.
  it('trackContext.partialK: 0 is off, a number sets the hard limit, the env var wins', () => {
    const P = (KV as unknown as { trackPartial: (env: object, cfg: object) => { off: boolean; hardLimit: number } }).trackPartial;
    expect(P({}, {})).toEqual({ off: false, hardLimit: 280_000 });
    expect(P({}, { trackContext: { partialK: 0 } })).toEqual({ off: true, hardLimit: 280_000 });
    expect(P({}, { trackContext: { partialK: 150 } })).toEqual({ off: false, hardLimit: 150_000 });
    expect(P({ TRACK_CONTEXT_WARNING: '200000' }, { trackContext: { partialK: 0 } })).toEqual({ off: false, hardLimit: 200_000 });
    const off = { agentType: 'track', partialOff: true } as never;
    expect(KV.assessTrackContext({ ...(off as object), compactions: 2, context: 400_000 } as never)).toBeNull();
    expect(KV.assessTrackContext({ ...(off as object), compactions: 1 } as never)).toMatchObject({ key: 'compact1' });
    expect(KV.assessTrackContext({ agentType: 'track', compactions: 2 })).toMatchObject({ key: 'partial' });
  });
  it('other agent types and the main session: no effect', () => {
    expect(KV.assessTrackContext({ agentType: 'reviewer', compactions: 2 })).toBeNull();
    expect(KV.assessTrackContext({ agentType: null, compactions: 2 })).toBeNull();
  });
});

describe('pause words and pause advice', () => {
  it.each([
    'I have to go now',
    'heading out, see you',
    'brb',
    'be back in an hour',
    'going to bed',
    'Taking a BREAK',
    'pause.',
    'good night',
    'Jeg må reise nå',
    'tilbake om en time',
    'god natt',
  ])('triggers: %s', (p) => expect(KV.isPauseMessage(p)).toBe(true));
  it.each([
    'Add a pauseButton',
    'paused tracks in the board',
    'fix it right away',
    'put it back in the list',
    'run the gates',
    'bortetid i fraværet',
    '<task-notification>pause</task-notification>',
  ])('does not trigger: %s', (p) => expect(KV.isPauseMessage(p)).toBe(false));
  it('only the orchestrator, and only above the threshold', () => {
    expect(KV.pauseAdvice({ prompt: 'pause', n: 151_000, orchestrator: true })?.systemMessage).toBe(KV.PAUSE_TIP);
    expect(KV.pauseAdvice({ prompt: 'pause', n: 150_000, orchestrator: true })).toBeNull();
    expect(KV.pauseAdvice({ prompt: 'pause', n: 300_000, orchestrator: false })).toBeNull();
    expect(KV.pauseAdvice({ prompt: 'pause', n: null, orchestrator: true })).toBeNull();
  });
  it('auto compact mode gives no tip (never mention context size or compaction to the owner); manual keeps it (FL-7)', () => {
    expect(KV.pauseAdvice({ prompt: 'pause', n: 151_000, orchestrator: true, mode: 'auto' })).toBeNull();
    expect(KV.pauseAdvice({ prompt: 'pause', n: 151_000, orchestrator: true, mode: 'manual' })?.systemMessage).toBe(KV.PAUSE_TIP);
  });
  it('the tip names both cache lifetimes: 1 h on a subscription main session, 5 min otherwise', () => {
    expect(KV.PAUSE_TIP).toMatch(/1 h/);
    expect(KV.PAUSE_TIP).toMatch(/subscription/);
    expect(KV.PAUSE_TIP).toMatch(/5 min/);
    expect(KV.PAUSE_TIP).toMatch(/API key/);
  });
});

describe('the SubagentStop end gate', () => {
  const empty = { agentType: 'track', commits: 0, hasEndLine: false, alreadyBlocked: false };
  it('no commit and no end line: block once', () => {
    expect(KV.assessEndGate(empty)).toEqual({ decision: 'block', reason: KV.END_REASON });
    expect(KV.assessEndGate({ ...empty, alreadyBlocked: true })).toBeNull();
    expect(KV.assessEndGate({ ...empty, stopHookActive: true })).toBeNull();
  });
  it('a commit or an end line passes; unknown fails open', () => {
    expect(KV.assessEndGate({ ...empty, commits: 1 })).toBeNull();
    expect(KV.assessEndGate({ ...empty, hasEndLine: true })).toBeNull();
    expect(KV.assessEndGate({ ...empty, commits: null })).toBeNull();
    expect(KV.assessEndGate({ ...empty, agentType: 'general-purpose' })).toBeNull();
  });
  it('trackEnd.gate false: no block', () => {
    expect(KV.assessEndGate({ ...empty, enabled: false } as never)).toBeNull();
  });
  it('hasEndLine: the last message, the text or the SubagentHandback call', () => {
    expect(KV.hasEndLine({ lastMessage: 'RESULT status=DONE branch=queue/X' })).toBe(true);
    expect(KV.hasEndLine({ lastMessage: 'REFUSE X: the base branch is missing' })).toBe(true);
    expect(KV.hasEndLine({ lastMessage: 'Done, everything looks fine.' })).toBe(false);
    const row = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
    const handback = row([
      {
        type: 'tool_use',
        name: 'SubagentHandback',
        input: { message: 'RESULT status=PARTIAL branch=queue/X commits=1' },
      },
    ]);
    expect(KV.hasEndLine({ text: [handback, row([{ type: 'text', text: 'ok' }])].join('\n') })).toBe(true);
    expect(KV.hasEndLine({ text: row([{ type: 'text', text: 'still working' }]) })).toBe(false);
  });
});

describe('the track hooks as processes (echoed payload)', () => {
  const ORCHESTRATOR = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  let folder: string;
  const run = (file: string, input: object, extra: Record<string, string> = {}) =>
    execFileSync(process.execPath, [join(ORCHESTRATOR, file)], {
      env: {
        ...process.env,
        // A QUEUE_* variable marks this as a queue project (lib/projectRoot.js queueActive).
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        TRACK_CONTEXT_STATE: join(folder, 'cg'),
        TRACK_END_STATE: join(folder, 'end'),
        TRACK_CONTEXT_WARNING: '',
        TRACK_REPORT_WARNING: '',
        ...extra,
      },
      encoding: 'utf8',
      input: JSON.stringify(input),
    });
  const usage = (n: number) =>
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 1, cache_read_input_tokens: n - 1 },
      },
    });
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary' });

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-compact-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('hook-track-context: a reminder at the 1st compaction, PARTIAL (logged) at the 2nd', () => {
    const tp = join(folder, 'agent-a1.jsonl');
    const input = { agent_type: 'ravenseat:track', agent_id: 'a1', agent_transcript_path: tp };
    writeFileSync(tp, usage(50_000) + '\n');
    expect(run('hook-track-context.mjs', input)).toBe('');
    writeFileSync(tp, [usage(260_000), boundary, usage(40_000)].join('\n') + '\n');
    const one = JSON.parse(run('hook-track-context.mjs', input));
    expect(one.hookSpecificOutput.additionalContext).toContain('You have been compacted once');
    expect(run('hook-track-context.mjs', input)).toBe(''); // once
    writeFileSync(
      tp,
      [usage(260_000), boundary, usage(40_000), usage(260_000), boundary, usage(40_000)].join('\n') + '\n',
    );
    const two = JSON.parse(run('hook-track-context.mjs', input));
    expect(two.hookSpecificOutput.additionalContext).toMatch(/compacted 2 times.*PARTIAL/);
    const log = readFileSync(join(folder, 'times.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    // One compact row per new compaction, then the PARTIAL trigger.
    expect(log.map((r) => r.event)).toEqual(['compact', 'compact', 'contextGuard']);
    expect(log[0]).toMatchObject({ scope: 'track', agent_id: 'a1', agent_type: 'track', compactions: 1 });
    expect(log[1]).toMatchObject({ scope: 'track', agent_id: 'a1', compactions: 2 });
    expect(log[2]).toMatchObject({ event: 'contextGuard', compactions: 2, cause: 'compaction' });
    expect(run('hook-track-context.mjs', input)).toBe('');
    expect(readFileSync(join(folder, 'times.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('hook-track-context: two compactions seen in one call give two rows, with the task from the mission', () => {
    const tp = join(folder, 'agent-a2.jsonl');
    const first = JSON.stringify({ type: 'user', message: { content: 'The mission is in C:\\x\\prompt-T-9.md' } });
    writeFileSync(tp, [first, usage(260_000), boundary, usage(40_000), boundary, usage(40_000)].join('\n') + '\n');
    run('hook-track-context.mjs', { agent_type: 'track-d', agent_id: 'a2', agent_transcript_path: tp });
    const rows = readFileSync(join(folder, 'times.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.event === 'compact');
    expect(rows.map((r) => [r.compactions, r.track, r.agent_type])).toEqual([
      [1, 'T-9', 'track-d'],
      [2, 'T-9', 'track-d'],
    ]);
  });

  it('hook-after-compact: one session row per compaction, orchestrator only for the bound session', () => {
    writeFileSync(join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
    writeFileSync(join(folder, 'orchestrator.json'), JSON.stringify({ session_id: 'orch' }));
    // QUEUE_GIT: a folder that is not a repo, so the unpushed count never reads the real repo.
    const env = { QUEUE_GIT: folder };
    expect(run('hook-after-compact.mjs', { hook_event_name: 'SessionStart', source: 'compact', session_id: 'other' }, env)).toBe('');
    const out = run('hook-after-compact.mjs', { hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch' }, env);
    expect(JSON.parse(out).hookSpecificOutput.hookEventName).toBe('SessionStart');
    // Not a compaction: no row.
    run('hook-after-compact.mjs', { hook_event_name: 'SessionStart', source: 'startup', session_id: 'orch' }, env);
    const rows = readFileSync(join(folder, 'times.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(rows).toEqual([
      { schema_v: 1, time: expect.any(String), event: 'compact', scope: 'session', session_id: 'other', orchestrator: false },
      { schema_v: 1, time: expect.any(String), event: 'compact', scope: 'session', session_id: 'orch', orchestrator: true },
    ]);
  }, 30_000);

  it('hook-track-end: an empty track is blocked once; with a commit or RESULT it passes', () => {
    // A temporary repo: base branch "trunk" (from queue.config.json), one empty track branch and one with a commit.
    const repo = join(folder, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: repo,
        encoding: 'utf8',
      }).trim();
    git('init', '-q', '-b', 'trunk');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'start');
    const start = git('rev-parse', 'HEAD');
    git('branch', 'queue/T-EMPTY');
    git('checkout', '-q', '-b', 'queue/T-DONE');
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    git('add', 'b.txt');
    git('commit', '-q', '-m', 'work');
    git('checkout', '-q', 'trunk');
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk' }));
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { id: 'T-EMPTY', branch: 'queue/T-EMPTY', head_start: start },
          { id: 'T-DONE', head_start: start }, // no branch field: <branchPrefix><id>
        ],
      }),
    );
    const transcript = (id: string, track: string) => {
      const tp = join(folder, `agent-${id}.jsonl`);
      const first = JSON.stringify({
        type: 'user',
        message: { content: `The mission is in C:\\x\\prompt-${track}.md` },
      });
      writeFileSync(tp, [first, usage(10_000)].join('\n') + '\n');
      return tp;
    };
    const input = (id: string, track: string, last = 'Done.') => ({
      hook_event_name: 'SubagentStop',
      agent_type: 'track',
      agent_id: id,
      agent_transcript_path: transcript(id, track),
      last_assistant_message: last,
    });
    const env = { QUEUE_GIT: repo };
    expect(JSON.parse(run('hook-track-end.mjs', input('b1', 'T-EMPTY'), env))).toEqual({
      decision: 'block',
      reason: KV.END_REASON,
    });
    expect(run('hook-track-end.mjs', input('b1', 'T-EMPTY'), env)).toBe(''); // only once
    expect(
      run('hook-track-end.mjs', input('b2', 'T-EMPTY', 'RESULT status=DONE branch=queue/T-EMPTY commits=0'), env),
    ).toBe('');
    expect(run('hook-track-end.mjs', input('b3', 'T-DONE'), env)).toBe(''); // one own commit
    expect(run('hook-track-end.mjs', { ...input('b4', 'T-EMPTY'), agent_type: 'Explore' }, env)).toBe('');
    // F2 (0w W2c): since Claude Code 2.1.271 a track delivers its report as the SubagentHandback call's message, and
    // last_assistant_message is only the closing text (or missing). The gate reads the call from the transcript tail,
    // in the shape Claude Code writes it: a thinking row, the call, then its tool_result.
    const handback = (id: string, report: string, last?: string) => {
      const tp = transcript(id, 'T-EMPTY');
      const rows = [
        { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }] } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: report } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'delivered' }] } },
      ];
      appendFileSync(tp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return {
        hook_event_name: 'SubagentStop',
        agent_type: 'track',
        agent_id: id,
        agent_transcript_path: tp,
        ...(last === undefined ? {} : { last_assistant_message: last }),
      };
    };
    expect(run('hook-track-end.mjs', handback('b6', 'RESULT status=REFUSE branch=queue/T-EMPTY commits=0', ''), env)).toBe('');
    expect(run('hook-track-end.mjs', handback('b7', 'RESULT status=DONE branch=queue/T-EMPTY commits=0'), env)).toBe('');
    expect(JSON.parse(run('hook-track-end.mjs', handback('b8', 'All done, nothing to add.', 'Done.'), env))).toEqual({
      decision: 'block',
      reason: KV.END_REASON,
    });
    // Fails open: an unknown base branch makes git fail, so nothing is blocked.
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'no-such-branch' }));
    expect(run('hook-track-end.mjs', input('b5', 'T-EMPTY'), env)).toBe('');
    // trackEnd.gate false (off switch, owner request 02.12): the empty track is not blocked, so no extra turn.
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk', trackEnd: { gate: false } }));
    expect(run('hook-track-end.mjs', input('b9', 'T-EMPTY'), env)).toBe('');
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk', trackEnd: { gate: true } }));
    expect(JSON.parse(run('hook-track-end.mjs', input('b10', 'T-EMPTY'), env)).decision).toBe('block');
  });
});
