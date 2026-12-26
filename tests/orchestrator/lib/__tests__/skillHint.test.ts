// =============================================================
// skillHint.test.ts: lib/skillHint.js's phrase table. LANG-WORDS-2 (owner 17.12): English phrases only; a request in
// another language gets no hint (the model reads the message itself).
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SH = require('../../../../plugin/scripts/orchestrator/lib/skillHint.js');

describe('skillHint TABLE', () => {
  it('LANG-WORDS-2: holds no Norwegian phrases or patterns', () => {
    const NORWEGIAN = /[æøå]|\b(?:legg|sett|køen|kjør|parallell|bølge|fordel|agenter|hva|venter|meg|trenger|gjennom|beslutningene|avgjørelsene|gjennomgå|sikkerhet|logikk|arkitektur|tavla|tavlen|vis|åpne)\b/iu;
    for (const row of SH.TABLE) {
      for (const p of row.phrases) {
        expect(p, `${row.skill}: ${p}`).toMatch(/^[a-z' ]+$/);
        expect(p, `${row.skill}: ${p}`).not.toMatch(NORWEGIAN);
      }
      for (const re of row.res ?? []) expect(re.source, row.skill).not.toMatch(NORWEGIAN);
    }
  });

  it('English requests still match; the former Norwegian phrases match nothing', () => {
    expect(SH.matches('please add this to the queue')).toEqual(['add-to-queue']);
    expect(SH.matches('run in parallel')).toEqual(['parallel-wave']);
    expect(SH.matches("what's waiting on me?")).toEqual(['decide']);
    expect(SH.matches('review lib/merge for security')).toEqual(['review']);
    expect(SH.matches('open the board')).toEqual(['board']);
    for (const t of ['legg dette i køen', 'kjør parallelt', 'hva venter på meg', 'gjennomgå lib/merge for sikkerhet', 'åpne tavla'])
      expect(SH.matches(t), t).toEqual([]);
  });

  // ONBOARD-FIX-1: the three messages docs/start-here.md tells a new user to send.
  it('the start-here messages name the queue and add-to-queue skills; other messages give none', () => {
    for (const t of ['Start the queue.', 'please start the queue', 'Take over the queue.', 'Good morning. Take over the queue', 'ok\nStart the queue', 'START THE QUEUE'])
      expect(SH.matches(t), t).toEqual(['queue']);
    for (const t of ['Add one task to the queue. Fix the trial banner.', 'add a task to the queue'])
      expect(SH.matches(t), t).toEqual(['add-to-queue']);
    for (const t of ["don't start the queue yet", 'when did you start the queue?', 'start the queue board', 'Start the queue-board',"What's in the queue?", 'Stop the queue', 'fix the task in the queue'])
      expect(SH.matches(t), t).toEqual([]);
  });
});
