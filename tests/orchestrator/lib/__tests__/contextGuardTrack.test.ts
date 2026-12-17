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
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, appendFileSync, existsSync, statSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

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

// CTX-SOFT-1: one soft checkpoint reminder at softK context or softTurns turns (trackContext; 0 = off, off by default;
// suggested on values 150k / 80 turns).
describe('the soft checkpoint', () => {
  type Soft = { context: number; turns: number; off: boolean };
  const S = KV as unknown as {
    TRACK_SOFT_CONTEXT: number;
    TRACK_SOFT_TURNS: number;
    SOFT_ON_CONTEXT: number;
    SOFT_ON_TURNS: number;
    KEY_SOFT: string;
    trackSoft: (env: object, cfg: object) => Soft;
    countTurns: (text: string, last?: string | null) => { n: number; last: string | null };
    assessSoftCheckpoint: (a: {
      agentType?: string | null;
      context?: number | null;
      turns?: number;
      triggered?: (string | number)[];
      soft?: Soft;
    }) => null | { key: string; cause: string; message: string };
    partialSaid: (t: (string | number)[]) => boolean;
  };
  const on = { context: 150_000, turns: 80, off: false };

  const off = { context: 0, turns: 0, off: true };
  const onCfg = { trackContext: { softK: 150, softTurns: 80 } };

  it('off by default; on with the suggested softK 150 / softTurns 80; 0 per trigger and both 0 = off; the env vars win', () => {
    // Fix round 1: the measurement was net negative over all tracks, so the defaults are 0 (off).
    expect(S.TRACK_SOFT_CONTEXT).toBe(0);
    expect(S.TRACK_SOFT_TURNS).toBe(0);
    expect(S.SOFT_ON_CONTEXT).toBe(150_000);
    expect(S.SOFT_ON_TURNS).toBe(80);
    expect(S.trackSoft({}, {})).toEqual(off);
    expect(S.trackSoft({}, { trackContext: { partialK: 280 } })).toEqual(off);
    expect(S.trackSoft({}, onCfg)).toEqual(on);
    expect(S.trackSoft({}, { trackContext: { partialK: 280, ...onCfg.trackContext } })).toEqual(on);
    expect(S.trackSoft({}, { trackContext: { softK: 120, softTurns: 60 } })).toEqual({ context: 120_000, turns: 60, off: false });
    expect(S.trackSoft({}, { trackContext: { softK: 0, softTurns: 80 } })).toEqual({ context: 0, turns: 80, off: false });
    expect(S.trackSoft({}, { trackContext: { softK: 150 } })).toEqual({ context: 150_000, turns: 0, off: false });
    expect(S.trackSoft({}, { trackContext: { softK: 0, softTurns: 0 } })).toEqual(off);
    expect(S.trackSoft({}, { trackContext: { softK: 'x' } })).toEqual(off);
    expect(S.trackSoft({ TRACK_SOFT_CONTEXT: '90000', TRACK_SOFT_TURNS: '40' }, { trackContext: { softK: 0, softTurns: 0 } })).toEqual({
      context: 90_000,
      turns: 40,
      off: false,
    });
    expect(S.trackSoft({ TRACK_SOFT_CONTEXT: '150000' }, {})).toEqual({ context: 150_000, turns: 0, off: false });
    expect(S.trackSoft({ TRACK_SOFT_CONTEXT: '', TRACK_SOFT_TURNS: '0' }, onCfg)).toEqual(on);
    expect(S.trackSoft({ TRACK_SOFT_CONTEXT: '', TRACK_SOFT_TURNS: '0' }, {})).toEqual(off);
    // PARTIAL off (partialK 0) takes the soft checkpoint with it, unless it has its own setting.
    expect(S.trackSoft({}, { trackContext: { partialK: 0 } })).toEqual(off);
    expect(S.trackSoft({}, { trackContext: { partialK: 0, softTurns: 50 } })).toEqual({ context: 0, turns: 50, off: false });
    expect(S.trackSoft({ TRACK_CONTEXT_WARNING: '200000' }, { trackContext: { partialK: 0, ...onCfg.trackContext } })).toEqual(on);
  });

  it('context or turns, whichever first; once; never after PARTIAL; only tracks', () => {
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 149_999, turns: 79, soft: on })).toBeNull();
    const c = S.assessSoftCheckpoint({ agentType: 'track', context: 150_000, turns: 3, soft: on });
    expect(c).toMatchObject({ key: 'soft', cause: 'context' });
    expect(c?.message).toMatch(/Soft checkpoint: your context is about 150k.*Commit what works.*handover\.md.*finish.*PARTIAL/);
    const t = S.assessSoftCheckpoint({ agentType: 'track-d', context: null, turns: 80, soft: on });
    expect(t).toMatchObject({ key: 'soft', cause: 'turns' });
    expect(t?.message).toMatch(/80 turns/);
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 200_000, triggered: ['soft'], soft: on })).toBeNull();
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 200_000, triggered: ['partial'], soft: on })).toBeNull();
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 200_000, triggered: [280_000], soft: on })).toBeNull();
    expect(S.assessSoftCheckpoint({ agentType: 'reviewer', context: 200_000, soft: on })).toBeNull();
    // A trigger at 0 is off; both off = never.
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 200_000, turns: 5, soft: { context: 0, turns: 80, off: false } })).toBeNull();
    expect(S.assessSoftCheckpoint({ agentType: 'track', context: 900_000, turns: 900, soft: { context: 0, turns: 0, off: true } })).toBeNull();
  });

  it('the new marker keeps old state files readable: "soft" is not a PARTIAL, a number still is', () => {
    expect(S.KEY_SOFT).toBe('soft');
    expect(S.partialSaid(['soft', 'compact1', 'report', 'bash'])).toBe(false);
    expect(S.partialSaid([280_000])).toBe(true);
  });

  it('countTurns: one per message id across reads; rows without an id count each; broken lines are skipped', () => {
    const row = (id: string | null) =>
      JSON.stringify({
        type: 'assistant',
        message: { ...(id ? { id } : {}), content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1 } },
      });
    const first = S.countTurns([row('m1'), row('m1'), row('m2')].join('\n'));
    expect(first).toEqual({ n: 2, last: 'm2' });
    // The rest of turn m2 arrives in the next read: not counted again.
    expect(S.countTurns([row('m2'), row('m3')].join('\n'), first.last)).toEqual({ n: 1, last: 'm3' });
    expect(S.countTurns([row(null), row(null), '{"type":"assistant","message":{"usage"', ''].join('\n'))).toEqual({ n: 2, last: null });
    expect(S.countTurns(JSON.stringify({ type: 'user', message: { content: '"usage"' } }))).toEqual({ n: 0, last: null });
  });

  it('countTurns: a synthetic API error row (usage 0) is no model turn (AUD-B5-2)', () => {
    const real = JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 5 } } });
    const synthetic = JSON.stringify({
      type: 'assistant',
      isApiErrorMessage: true,
      message: { id: 's1', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529' }], usage: { input_tokens: 0, cache_read_input_tokens: 0 } },
    });
    expect(S.countTurns([real, synthetic].join('\n'))).toEqual({ n: 1, last: 'm1' });
    expect(S.countTurns(synthetic)).toEqual({ n: 0, last: null });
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
  it('hasEndLine: only at a line start; PARTIAL mid-sentence is no end line (AUD-B5-2)', () => {
    expect(KV.hasEndLine({ lastMessage: 'Here is the PARTIAL output so far, more to come.' })).toBe(false);
    expect(KV.hasEndLine({ lastMessage: 'I will not REFUSE this, carrying on.' })).toBe(false);
    expect(KV.hasEndLine({ lastMessage: 'PARTIAL: context cap reached, handover written.' })).toBe(true);
    expect(KV.hasEndLine({ lastMessage: 'Summary of the work.\n  PARTIAL handover in handover.md' })).toBe(true);
    expect(KV.hasEndLine({ lastMessage: 'Done.\nRESULT status=DONE branch=queue/X' })).toBe(true);
    const row = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    expect(KV.hasEndLine({ text: row('the PARTIAL output so far') })).toBe(false);
    expect(KV.hasEndLine({ text: row('PARTIAL: out of context') })).toBe(true);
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
        TRACK_SOFT_CONTEXT: '',
        TRACK_SOFT_TURNS: '',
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

  const softOn = () =>
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ trackContext: { softK: 150, softTurns: 80 } }));
  const timeRows = () =>
    readFileSync(join(folder, 'times.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

  it('hook-track-context: the soft checkpoint is off by default (no config, 190k and 100 turns give nothing)', () => {
    const tp = join(folder, 'agent-d1.jsonl');
    writeFileSync(tp, [...Array.from({ length: 99 }, () => usage(20_000)), usage(190_000)].join('\n') + '\n');
    expect(run('hook-track-context.mjs', { agent_type: 'track', agent_id: 'd1', agent_transcript_path: tp })).toBe('');
    expect(() => readFileSync(join(folder, 'times.jsonl'), 'utf8')).toThrow();
  });

  it('hook-track-context: switched on, the soft checkpoint once at 150k (one softCheckpoint row), the hard PARTIAL unchanged after it', () => {
    softOn();
    const tp = join(folder, 'agent-s1.jsonl');
    const input = { agent_type: 'track', agent_id: 's1', agent_transcript_path: tp };
    writeFileSync(tp, usage(140_000) + '\n');
    expect(run('hook-track-context.mjs', input)).toBe('');
    appendFileSync(tp, usage(160_000) + '\n');
    const soft = JSON.parse(run('hook-track-context.mjs', input)).hookSpecificOutput.additionalContext;
    expect(soft).toMatch(/Soft checkpoint: your context is about 160k.*deliver PARTIAL with the rest as a continuation/);
    appendFileSync(tp, usage(170_000) + '\n');
    expect(run('hook-track-context.mjs', input)).toBe(''); // once
    const state = JSON.parse(readFileSync(join(folder, 'cg', 's1.json'), 'utf8'));
    expect(state.triggered).toEqual(['soft']);
    expect(state.compact).toMatchObject({ n: 0, turns: 3 });
    // One row to measure its effect, not repeated.
    expect(timeRows()).toEqual([
      expect.objectContaining({
        event: 'softCheckpoint',
        agent_id: 's1',
        agent_type: 'track',
        context: 160_000,
        turns: 2,
        cause: 'context',
        threshold: 150_000,
      }),
    ]);
    appendFileSync(tp, usage(285_000) + '\n');
    const hard = JSON.parse(run('hook-track-context.mjs', input)).hookSpecificOutput.additionalContext;
    expect(hard).toMatch(/about 285k tokens \(hard limit 280k\).*deliver PARTIAL/);
    expect(hard).not.toMatch(/Soft checkpoint/);
    expect(timeRows().map((r) => r.event)).toEqual(['softCheckpoint', 'contextGuard']);
  });

  it('hook-track-context: a shrunk transcript starts the turn count AND the last message id over', () => {
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ trackContext: { softK: 0, softTurns: 3 } }));
    const turn = (id: string) =>
      JSON.stringify({ type: 'assistant', message: { id, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1 } } });
    const tp = join(folder, 'agent-r1.jsonl');
    const input = { agent_type: 'track', agent_id: 'r1', agent_transcript_path: tp };
    // A long first file: two turns, the last one m2 with a long text.
    const long = JSON.stringify({
      type: 'assistant',
      message: { id: 'm2', content: [{ type: 'text', text: 'x'.repeat(2000) }], usage: { input_tokens: 1 } },
    });
    writeFileSync(tp, [turn('m1'), long].join('\n') + '\n');
    expect(run('hook-track-context.mjs', input)).toBe('');
    expect(JSON.parse(readFileSync(join(folder, 'cg', 'r1.json'), 'utf8')).compact).toMatchObject({ turns: 2, last: 'm2' });
    // A new, shorter file under the same name that starts with the same message id: counted as a new turn (1), not
    // skipped as the rest of the old m2, and the old count is gone.
    writeFileSync(tp, turn('m2') + '\n');
    expect(run('hook-track-context.mjs', input)).toBe('');
    expect(JSON.parse(readFileSync(join(folder, 'cg', 'r1.json'), 'utf8')).compact).toMatchObject({ turns: 1, last: 'm2' });
  });

  it('hook-track-context: 80 turns (one per message id) trigger it; trackContext.softK/softTurns 0 switch it off', () => {
    const turn = (id: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { id, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 19_999 } },
      });
    softOn();
    const tp = join(folder, 'agent-s2.jsonl');
    const input = { agent_type: 'track', agent_id: 's2', agent_transcript_path: tp };
    // 79 turns, each streamed as two rows with the same id: no trigger.
    const rows = Array.from({ length: 79 }, (_, i) => [turn(`m${i}`), turn(`m${i}`)]).flat();
    writeFileSync(tp, rows.join('\n') + '\n');
    expect(run('hook-track-context.mjs', input)).toBe('');
    appendFileSync(tp, turn('m79') + '\n');
    expect(JSON.parse(run('hook-track-context.mjs', input)).hookSpecificOutput.additionalContext).toMatch(
      /Soft checkpoint: you have run 80 turns \(soft limit 80\)/,
    );
    // Off: the same transcripts give nothing.
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ trackContext: { softK: 0, softTurns: 0 } }));
    expect(run('hook-track-context.mjs', { ...input, agent_id: 's3' })).toBe('');
    writeFileSync(join(folder, 'agent-s4.jsonl'), usage(200_000) + '\n');
    expect(run('hook-track-context.mjs', { ...input, agent_id: 's4', agent_transcript_path: join(folder, 'agent-s4.jsonl') })).not.toMatch(
      /Soft checkpoint/,
    );
  });

  it('hook-track-context: a state file from before the soft checkpoint still parses (no turns field; a number = PARTIAL said)', () => {
    softOn();
    const tp = join(folder, 'agent-o1.jsonl');
    writeFileSync(tp, usage(160_000) + '\n');
    mkdirSync(join(folder, 'cg'), { recursive: true });
    writeFileSync(join(folder, 'cg', 'o1.json'), JSON.stringify({ agent_id: 'o1', triggered: ['compact1'], compact: { pos: 0, n: 1 } }));
    expect(run('hook-track-context.mjs', { agent_type: 'track', agent_id: 'o1', agent_transcript_path: tp })).toMatch(/Soft checkpoint/);
    writeFileSync(join(folder, 'cg', 'o2.json'), JSON.stringify({ agent_id: 'o2', triggered: [280_000] }));
    expect(run('hook-track-context.mjs', { agent_type: 'track', agent_id: 'o2', agent_transcript_path: tp })).not.toMatch(/Soft checkpoint/);
  });

  it('hook-track-context: the state file is written through tmp plus rename, never in place (AUD-B5-2)', () => {
    softOn();
    const tp = join(folder, 'agent-w1.jsonl');
    writeFileSync(tp, usage(160_000) + '\n');
    const cg = join(folder, 'cg');
    mkdirSync(cg, { recursive: true });
    const file = join(cg, 'w1.json');
    writeFileSync(file, JSON.stringify({ agent_id: 'w1', triggered: [] }));
    const before = statSync(file, { bigint: true }).ino;
    expect(run('hook-track-context.mjs', { agent_type: 'track', agent_id: 'w1', agent_transcript_path: tp })).toMatch(/Soft checkpoint/);
    // A rename puts a new file under the name (a new inode); an in-place write keeps the old one.
    expect(statSync(file, { bigint: true }).ino).not.toBe(before);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ agent_id: 'w1', triggered: ['soft'] });
    expect(readdirSync(cg).filter((n) => n.endsWith('.tmp'))).toEqual([]);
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

  // TOKEN-POLL-HINT: the incident as separate hook processes (the logic itself: pollGuard.test.ts).
  const T0 = Date.parse('2026-12-15T12:00:00Z');
  const LOG = 'C:/Users/u/scratch/vitest-run.txt';
  const pollCall = (id: string, type: string | undefined, tool: string, input: object, tp?: string) => ({
    ...(type ? { agent_type: type } : {}),
    agent_id: id,
    ...(tp ? { agent_transcript_path: tp } : {}),
    cwd: 'C:/Users/u/wt',
    tool_name: tool,
    tool_input: input,
    tool_response: { stdout: 'ok' },
  });
  const pollStart = { command: `npx vitest run a.test.ts > "${LOG}" 2>&1`, run_in_background: true };
  const pollGrep = (i: number) => ({ command: `grep -a -E "case${i}|FAIL" "${LOG}"` });
  const at = (s: number) => ({ TRACK_POLL_NOW: String(T0 + s * 1000) });
  const hintOf = (out: string) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : '');
  const stateOf = (id: string) => JSON.parse(readFileSync(join(folder, 'cg', `${id}.json`), 'utf8'));

  it('hook-track-context: a background test with its own log, then 4 grep calls with new patterns give one hint at the 4th', () => {
    expect(run('hook-track-context.mjs', pollCall('p1', 'track', 'Bash', pollStart), at(0))).toBe('');
    const outs = [1, 2, 3, 4, 5].map((i) => hintOf(run('hook-track-context.mjs', pollCall('p1', 'track', 'Bash', pollGrep(i)), at(i * 5))));
    expect(outs.slice(0, 3)).toEqual(['', '', '']);
    expect(outs[3]).toBe('Four checks of the same test log in 15 seconds. Wait for the completion notice or continue independent work.');
    expect(outs[4]).toBe('');
    // An ordinary call of a track with nothing else to say writes no state at all.
    run('hook-track-context.mjs', pollCall('p0', 'track', 'Edit', { file_path: 'a.js' }), at(30));
    expect(existsSync(join(folder, 'cg', 'p0.json'))).toBe(false);
  });

  it('hook-track-context: a reviewer and the orchestrator never get the hint and write nothing', () => {
    for (const type of ['reviewer', 'ravenseat:reviewer', undefined]) {
      run('hook-track-context.mjs', pollCall('r1', type, 'Bash', pollStart), at(0));
      for (const i of [1, 2, 3, 4, 5]) expect(run('hook-track-context.mjs', pollCall('r1', type, 'Bash', pollGrep(i)), at(i * 5))).toBe('');
      expect(existsSync(join(folder, 'cg', 'r1.json'))).toBe(false);
    }
  });

  it('hook-track-context: poll and compact/triggered survive each other; the compaction reminder wins over the hint', () => {
    const tp = join(folder, 'agent-p2.jsonl');
    writeFileSync(tp, usage(50_000) + '\n');
    const call = (input: object, s: number) => hintOf(run('hook-track-context.mjs', pollCall('p2', 'track', 'Bash', input, tp), at(s)));
    expect(call(pollStart, 0)).toBe('');
    expect([call(pollGrep(1), 5), call(pollGrep(2), 10), call(pollGrep(3), 15)]).toEqual(['', '', '']);
    expect(stateOf('p2').poll).toMatchObject({ count: 3, hinted: false });
    writeFileSync(tp, [usage(50_000), usage(260_000), boundary, usage(40_000)].join('\n') + '\n');
    const fourth = call(pollGrep(4), 20);
    expect(fourth).toContain('You have been compacted once');
    expect(fourth).not.toContain('Four checks');
    const s = stateOf('p2');
    expect(s.poll).toMatchObject({ count: 4, hinted: false });
    expect(s.compact.n).toBe(1);
    expect(s.triggered.length).toBe(1);
    expect(call(pollGrep(5), 25)).toMatch(/^Four checks of the same test log in 20 seconds\./);
    const after = stateOf('p2');
    expect(after.compact.n).toBe(1);
    expect(after.triggered).toEqual(s.triggered);
    expect(after.poll).toMatchObject({ hinted: true });
  });

  it('hook-track-context: a broken poll state leaves the context checks unchanged', () => {
    const outcome = (id: string, poll: unknown) => {
      const tp = join(folder, `agent-${id}.jsonl`);
      writeFileSync(tp, [usage(260_000), boundary, usage(40_000)].join('\n') + '\n');
      mkdirSync(join(folder, 'cg'), { recursive: true });
      if (poll !== undefined) writeFileSync(join(folder, 'cg', `${id}.json`), JSON.stringify({ agent_id: id, triggered: [], poll }));
      return [hintOf(run('hook-track-context.mjs', pollCall(id, 'track', 'Bash', pollGrep(1), tp), at(5))), stateOf(id).triggered];
    };
    const clean = outcome('b0', undefined);
    expect(clean[0]).toContain('You have been compacted once');
    for (const [i, bad] of ['x', 7, { count: 'x', jobs: 'y', startedAt: {} }, { jobs: [LOG] }].entries())
      expect(outcome(`b${i + 1}`, bad)).toEqual(clean);
  });

  it('hook-after-compact: one session row per compaction, orchestrator only for the bound session', () => {
    seedQueue(folder);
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
