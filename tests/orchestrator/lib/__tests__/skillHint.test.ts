// =============================================================
// skillHint.test.ts: the one-line skill hint on a clear owner request (lib/skillHint.js, U5), English and Norwegian,
// at most once per skill per session, never quiet, in a track, for a system message or when the skill is named.
// The wiring: one line in hook-context.mjs (UserPromptSubmit); contextGuard.test.ts's hook runs pass through it unchanged.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import * as SH from '../../../../plugin/scripts/orchestrator/lib/skillHint';

describe('matches: only clear requests', () => {
  it.each([
    ['please add this to the queue', 'add-to-queue'],
    ['Legg det i køen', 'add-to-queue'],
    ['run in parallel please', 'parallel-wave'],
    ['start the next wave', 'parallel-wave'],
    ['kjør parallelt', 'parallel-wave'],
    ['neste bølge nå', 'parallel-wave'],
    ['what is waiting on me?', 'decide'],
    ['hva venter på meg', 'decide'],
    ['review lib/merge for security', 'review'],
    ['security review of the push guard', 'review'],
    ['gjennomgå merge-koden for sikkerhet', 'review'],
    ['open the board', 'board'],
    ['åpne tavla', 'board'],
  ])('%s -> %s', (prompt, skill) => {
    expect(SH.matches(prompt)).toContain(skill);
  });

  it.each(['queued items look fine', 'review this', 'the board meeting', 'a wave of tests', 'what is the queue doing', 'decide later', ''])(
    'no hint for "%s"',
    (prompt) => {
      expect(SH.matches(prompt)).toEqual([]);
    },
  );
});

describe('hookAdvice', () => {
  let state: string;
  beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), 'skill-hint-'));
  });
  afterEach(() => rmSync(state, { recursive: true, force: true }));
  const call = (prompt: string, o: { session?: string; quiet?: boolean; inTrack?: boolean } = {}) =>
    SH.hookAdvice({
      input: { prompt, session: o.session ?? 's1' },
      folder: state,
      env: { SKILL_HINT_STATE: state },
      quiet: o.quiet ?? false,
      inTrack: o.inTrack ?? false,
    });

  it('one line naming the plugin slash command, about 25 tokens', () => {
    const a = call('add it to the queue');
    expect(a?.additionalContext).toMatch(/\/ravenseat:add-to-queue/);
    expect(a!.additionalContext.length / 4).toBeLessThanOrEqual(30);
    expect(a!.additionalContext.split('\n')).toHaveLength(1);
  });

  it('at most once per skill per session; another skill or session still gets one', () => {
    expect(call('add it to the queue')).not.toBeNull();
    expect(call('queue it too')).toBeNull();
    expect(call('open the board')?.additionalContext).toMatch(/ravenseat:board/);
    expect(call('add it to the queue', { session: 's2' })).not.toBeNull();
  });

  it('never in quiet guidance, in a track, for a system message, or when the skill is already named', () => {
    expect(call('add it to the queue', { quiet: true })).toBeNull();
    expect(call('add it to the queue', { inTrack: true })).toBeNull();
    expect(call('<task-notification>add it to the queue</task-notification>')).toBeNull();
    expect(call('/ravenseat:add-to-queue add it to the queue')).toBeNull();
  });

  it('addTo joins the hint to an existing advice line and leaves it alone without a hint', () => {
    const o = { input: { prompt: 'open the board', session: 's9' }, folder: state, env: { SKILL_HINT_STATE: state }, quiet: false, inTrack: false };
    expect(SH.addTo({ additionalContext: '2 waiting on you' }, o)?.additionalContext).toMatch(/^2 waiting on you\n\[skill-hint\]/);
    expect(SH.addTo(null, { ...o, input: { prompt: 'nothing here', session: 's9' } })).toBeNull();
  });
});
