// =============================================================
// hostNeutralReaders.test.ts: the observability readers read each row or attempt with its own client (HN-3a, form S
// in plans/host-neutral-2026-12.md). Cost, time, turns, comms, the SILENT snapshot, SPINNING, the last answer and the
// subagent list take the client from the row or attempt (lib/clients/index.js source) instead of clientFor() with no
// id. A Codex row is read by the Codex reader (a fake one here: the real adapter has no reader yet, and then the readers
// say "not measured"); a Claude row, or a call that names no client, reads exactly as before. Synthetic data only.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const ROOT = '../../../../plugin/scripts/orchestrator/lib';
const C = require(`${ROOT}/clients/index.js`) as any;
const TK = require(`${ROOT}/timeCost.js`) as any;
const TT = require(`${ROOT}/turnTools.js`) as any;
const CS = require(`${ROOT}/commsStats.js`) as any;
const SS = require(`${ROOT}/silentSnapshot.js`) as any;
const SP = require(`${ROOT}/trackSpin.js`) as any;
const ES = require(`${ROOT}/eventStatistics.js`) as any;
const RS = require(`${ROOT}/logic/results.js`) as any;

const CLAUDE = C.clientFor('claude');
const line = (o: object) => JSON.stringify(o);
const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000 };
const claudeText = [
  line({ type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { content: 'You are track X-1 in the work queue' } }),
  line({
    type: 'assistant',
    timestamp: '2026-12-01T10:00:05Z',
    message: { id: 'm1', model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'I recommend A. Done.' }] },
  }),
  line({
    type: 'assistant',
    timestamp: '2026-12-01T10:02:05Z',
    message: { id: 'm2', model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'Final answer here.' }] },
  }),
].join('\n');

// A fake Codex reader with its own line format ("CX|<row>"): the default (Claude) reader cannot parse these lines, so
// a figure from them proves the Codex reader read them. It counts its parse calls.
function fakeCodex() {
  const calls = { parse: 0 };
  const entries = {
    ...CLAUDE.entries,
    parse: (l: string) => {
      calls.parse++;
      return l.startsWith('CX|') ? CLAUDE.entries.parse(l.slice(3)) : undefined;
    },
  };
  const adapter = { id: 'codex', entries, transcripts: { readTail: () => null }, work: CLAUDE.work };
  return { adapter, calls, sourceOf: (r: any) => ((r?.client ?? r) === 'codex' ? adapter : C.source(r)) };
}
const codexText = claudeText
  .split('\n')
  .map((l) => `CX|${l}`)
  .join('\n');

describe('HN-3a acceptance 1: a codex row reads cost and time through the codex reader', () => {
  it('analyzeTranscript with the codex row reads the codex format (cost, time, turns)', () => {
    const fx = fakeCodex();
    const row = { client: 'codex' };
    const r = TK.analyzeTranscript(codexText, { client: row, sourceOf: fx.sourceOf });
    const claude = TK.analyzeTranscript(claudeText);
    expect(fx.calls.parse).toBe(3);
    expect(r.measured).toBeUndefined();
    expect(r.modelTurns).toBe(2);
    expect(r.cost_usd).toBe(claude.cost_usd);
    expect(r.cost_usd).toBeGreaterThan(0);
    expect(r.duration_s).toBe(125);
    expect(r.active_s).toBe(claude.active_s);
    // The default reader on the same codex lines finds nothing: the figures above came from the codex reader.
    expect(TK.analyzeTranscript(codexText).modelTurns).toBe(0);
  });

  it('the real codex adapter has no reader yet: not measured, never Claude figures', () => {
    const r = TK.analyzeTranscript(claudeText, { client: { client: 'codex' } });
    expect(r.measured).toBe(false);
    expect(r.cost_usd).toBeNull();
    expect(r.modelTurns).toBe(0);
    expect(r.duration_s).toBeNull();
    expect(TK.entriesFor('codex')).toBeNull();
    expect(TK.entriesFor('no-such-client')).toBeNull();
  });

  it('transcriptDigest and sessionUsageStep follow the row client', () => {
    const fx = fakeCodex();
    const d = TK.transcriptDigest(codexText.split('\n'), { client: 'codex', sourceOf: fx.sourceOf });
    expect(d.lines).toBe(3);
    expect(d.stat.modelTurns).toBe(2);
    expect(TK.transcriptDigest(claudeText.split('\n'), { client: 'codex' }).lines).toBe(0);
    const s = TK.sessionUsageStep(null, codexText.split('\n'), { client: 'codex', sourceOf: fx.sourceOf });
    // The last message stays pending until the next prompt (sessionUsageStep's rule), as with the default reader.
    expect(s).toEqual(TK.sessionUsageStep(null, claudeText.split('\n')));
    expect(s.tokens.output).toBe(100);
    const none = TK.sessionUsageStep(null, claudeText.split('\n'), { client: 'codex' });
    expect(none.tokens.output).toBe(0);
  });

  it('turnTools reads a codex transcript entry with the codex reader, and skips one without a reader', () => {
    const detail = TK.analyzeTranscript(claudeText, { detail: true }).detail;
    const fx = fakeCodex();
    const usage0 = fx.adapter.entries.usage;
    let used = 0;
    fx.adapter.entries.usage = (u: unknown) => {
      used++;
      return usage0(u);
    };
    const s = TT.transcriptStats(detail, { client: 'codex', sourceOf: fx.sourceOf });
    expect(used).toBeGreaterThan(0);
    expect(s.usd).toBeCloseTo(TT.transcriptStats(detail).usd, 10);
    const none = TT.transcriptStats(detail, { client: 'codex' });
    expect(none.transcripts).toBe(0);
    expect(none.turns).toBe(0);
    const rep = TT.turnsAndTools({ transcripts: [{ group: 'track', session: null, main: false, detail, client: 'codex' }], roots: [] });
    expect(rep.groups).toEqual([]);
  });
});

describe('HN-3a acceptance 2: Claude rows read as before', () => {
  it('no client, a legacy row without the field and a claude row give the same result', () => {
    const before = TK.analyzeTranscript(claudeText, { detail: true });
    expect(TK.analyzeTranscript(claudeText, { detail: true, client: {} })).toEqual(before);
    expect(TK.analyzeTranscript(claudeText, { detail: true, client: { client: null } })).toEqual(before);
    expect(TK.analyzeTranscript(claudeText, { detail: true, client: 'claude' })).toEqual(before);
    expect(before.measured).toBeUndefined();
    expect(before.cost_usd).toBeGreaterThan(0);
    expect(TK.entriesFor(undefined)).toBe(CLAUDE.entries);
    expect(TK.entriesFor({ client: 'claude' })).toBe(CLAUDE.entries);
  });

  it('turnTools, comms, the snapshot and the last answer match the default for a claude row', () => {
    const detail = TK.analyzeTranscript(claudeText, { detail: true }).detail;
    expect(TT.transcriptStats(detail, { client: { client: 'claude' } })).toEqual(TT.transcriptStats(detail));
    const now = Date.parse('2026-12-01T12:00:00Z');
    expect(CS.analyze(claudeText, { now, client: 'claude' })).toEqual(CS.analyze(claudeText, { now }));
    expect(SS.transcriptTail(claudeText, { client: {} })).toEqual(SS.transcriptTail(claudeText));
    expect(SS.transcriptTail(claudeText).length).toBeGreaterThan(0);
    expect(RS.lastAnswer(claudeText, { client: 'claude' })).toBe('Final answer here.');
    expect(RS.lastAnswer(claudeText)).toBe('Final answer here.');
  });
});

describe('HN-3a: the other readers say not measured for a client without a reader', () => {
  it('comms, snapshot, background jobs and the last answer read nothing for codex', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const r = CS.analyze(claudeText, { now, client: 'codex' });
    expect(r.measured).toBe(false);
    expect(r.days).toEqual([]);
    expect(SS.transcriptTail(claudeText, { client: 'codex' })).toEqual([]);
    expect(SS.openBackgroundJobs(claudeText, { client: 'codex' })).toEqual([]);
    expect(RS.lastAnswer(claudeText, { client: 'codex' })).toBeNull();
  });

  it('trackSpin.measure reads the attempt client: none without a reader, the attempt client named', () => {
    expect(SP.measure('no-file', { attempt: { client: 'codex' } })).toBeNull();
    const seen: unknown[] = [];
    SP.measure('no-file', { attempt: { client: 'codex' }, sourceOf: (r: unknown) => (seen.push(r), null) });
    expect(seen).toEqual([{ client: 'codex' }]);
    expect(SP.attemptClient({ client: 'Codex', attempts: [{}] })).toEqual({ client: 'codex' });
    expect(SP.attemptClient({ client: 'claude', attempts: [{ client: 'antigravity' }] })).toEqual({ client: 'antigravity' });
    expect(SP.attemptClient({ runner: 'codex' })).toEqual({ client: 'codex' });
    expect(SP.attemptClient({})).toEqual({ client: null });
  });

  it('readAgentsBySession lists with the row client; a codex session lists none', () => {
    let asked: unknown = null;
    const fake = { transcripts: { listSubagents: (_dir: string, id: string) => (asked = id, [{ agent: 'a1' }]) } };
    const m = ES.readAgentsBySession('dir', ['s1'], { client: 'codex', sourceOf: () => fake });
    expect(asked).toBe('s1');
    expect([...m.get('s1')]).toEqual(['a1']);
    const none = ES.readAgentsBySession('dir', ['s1'], { client: 'codex' });
    expect([...none.get('s1')]).toEqual([]);
  });

  it('hostTranscripts: the default host reads Claude transcripts, a codex host gets the empty reader', () => {
    expect(ES.hostTranscripts({ env: {}, cursor: null })).toBe(CLAUDE.transcripts);
    const tr = ES.hostTranscripts({ env: { RAVENSEAT_HOST: 'codex' } });
    expect(tr).toBe(ES.NO_TRANSCRIPTS);
    expect(tr.none).toBe(true);
    expect(tr.transcriptsDir('x')).toBe('');
    expect(tr.listTranscripts('')).toEqual([]);
    expect([...tr.readLines('f')]).toEqual([]);
  });
});
