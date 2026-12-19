// =============================================================
// hostNeutralDefaults.test.ts: the last core readers that asked clientFor() without an id now read the host
// (HN-10, plans/host-neutral-2026-12.md section 1a): the form P defaults (lib/hostSession.js hostClient), the form S
// fallbacks with no row or attempt, and the default mission addendum. With RAVENSEAT_HOST=codex each reader, given
// Claude-shaped input and no client, reads nothing Claude-shaped; with an unknown host id (hostClient() null) none
// throws; with the Claude host they read as before. Pure: no process; files only in a temp folder.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BASELINE } from '../../../../eslint-rules/client-for-host.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const ORCH = '../../../../plugin/scripts/orchestrator';
const AW = require(`${ORCH}/lib/approvalWait.js`);
const AM = require(`${ORCH}/lib/awayMode.js`);
const CG = require(`${ORCH}/lib/contextGuard.js`);
const ER = require(`${ORCH}/lib/eventRows.js`);
const ES = require(`${ORCH}/lib/eventStatistics.js`);
const FR = require(`${ORCH}/lib/fixRound.js`);
const EXT = require(`${ORCH}/lib/logic/external.js`);
const RF = require(`${ORCH}/lib/readFirstReminder.js`);
const TK = require(`${ORCH}/lib/timeCost.js`);
const TT = require(`${ORCH}/lib/toolTrouble.js`);
const TA = require(`${ORCH}/lib/trackActivity.js`);
const TG = require(`${ORCH}/lib/trackGuard.js`);
const SP = require(`${ORCH}/lib/trackSpin.js`);
const UHP = require(`${ORCH}/lib/userHookPowers.js`);
const MT = require(`${ORCH}/missionText.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

// Claude-shaped rows: an assistant turn with usage, and an open Read call (no result yet).
const TURN = JSON.stringify({ type: 'assistant', timestamp: '2026-12-19T10:00:00.000Z', message: { id: 'm1', model: 'claude-x', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: 'RESULT status=DONE' }] } });
const READ = JSON.stringify({ type: 'assistant', timestamp: '2026-12-19T10:00:01.000Z', message: { id: 'm2', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/repo/docs/a.md' } }] } });
const TEXT = `${TURN}\n${READ}\n`;
const STATUS = { session_id: 'S', cost: { total_cost_usd: 1.5, total_duration_ms: 90_000 }, context_window: { total_input_tokens: 5000 }, model: { id: 'm' } };
const DENIED = { hook_event_name: 'PermissionDenied', agent_id: 'ag1', agent_type: 'track', tool_name: 'Bash', tool_input: { command: 'x' }, reason: 'r' };

let dir = '';
let sub = '';
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn10-'));
  fs.mkdirSync(path.join(dir, 'S1', 'subagents'), { recursive: true });
  sub = path.join(dir, 'S1', 'subagents', 'agent-a1.jsonl');
  fs.writeFileSync(sub, TEXT);
  fs.writeFileSync(path.join(dir, 'S1.jsonl'), TEXT);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// The readers ask currentHost() with process.env, so the host is set there; every value is put back after each test.
const SAVED = { RAVENSEAT_HOST: process.env.RAVENSEAT_HOST, QUEUE_TRANSCRIPTS: process.env.QUEUE_TRANSCRIPTS };
const setEnv = (k: keyof typeof SAVED, v: string | undefined) => {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};
afterEach(() => {
  for (const [k, v] of Object.entries(SAVED)) setEnv(k as keyof typeof SAVED, v);
});

const host = (id: string) => setEnv('RAVENSEAT_HOST', id);

describe('HN-10: the readers that named no client read the host', () => {
  it('the Claude host reads the Claude rows as before (the fixtures are real Claude shapes)', () => {
    host('claude');
    expect(AW.pendingToolUse(TEXT)).toEqual({ id: 'toolu_1', tool: 'Read' });
    expect(CG.countTurns(TEXT).n).toBeGreaterThan(0);
    expect(TG.lastContext(TEXT)).not.toBeNull();
    expect(RF.readPaths(TEXT)).toEqual(['/repo/docs/a.md']);
    expect(ER.sessionReading(STATUS)).toMatchObject({ session_id: 'S', usd: 1.5 });
    expect(Object.keys(TT.record({}, DENIED))).toEqual(['ag1']);
    expect(FR.sessionOfTranscript(sub)).toBe('S1');
    expect([...ES.readAgentsBySession(dir, ['S1']).get('S1')]).toEqual(['a1']);
    expect(TK.entriesFor(undefined)).not.toBeNull();
    expect(TK.analyzeTranscript(TEXT).measured).not.toBe(false);
    setEnv('QUEUE_TRANSCRIPTS', dir);
    expect(TA.transcriptsRoot('/repo')).toBe(dir);
    expect(TA.findTranscript(dir, 'a1')).toBe(sub);
  });

  for (const id of ['codex', 'nope']) {
    const what = id === 'codex' ? 'a codex host reads nothing Claude-shaped' : 'an unknown host id (hostClient() null) reads nothing and never throws';
    describe(what, () => {
      it('form P: approvalWait, contextGuard, trackGuard, readFirstReminder, eventRows, toolTrouble', () => {
        host(id);
        expect(AW.pendingToolUse(TEXT)).toBeNull();
        expect(AW.subagentDir(path.join(dir, 'S1.jsonl'))).toBeNull();
        expect(AW.waitingAgents(path.join(dir, 'S1', 'subagents'), { maxIdleMs: 0 })).toEqual([]);
        expect(CG.countTurns(TEXT)).toEqual({ n: 0, last: null });
        expect(CG.countCompactions(TEXT)).toBe(0);
        expect(TG.lastContext(TEXT)).toBeNull();
        expect(TG.subagentTranscript({ agent: { id: 'a1' }, transcript: path.join(dir, 'S1.jsonl') }, fs.existsSync)).toBeNull();
        expect(RF.readPaths(TEXT)).toEqual([]);
        expect(RF.missionOf(TEXT)).toBe('');
        expect(ER.sessionReading(STATUS)).toBeNull();
        expect(TT.record({}, DENIED)).toEqual({});
      });

      it('form P: the push re-check and the push judge refuse without the host hook reader (fail closed, no child)', async () => {
        host(id);
        expect(AM.reassess({ command: 'git push origin main', cwd: dir })).toEqual({ ok: false, why: 'the guard could not check it again' });
        expect(await UHP.decideWithGuard('git push origin main', { root: dir })).toEqual({ decision: 'deny', reason: expect.stringContaining('no hook reader') });
      });

      it('form S: timeCost, eventRows usage, eventStatistics, fixRound, trackActivity, trackSpin', () => {
        host(id);
        expect(TK.entriesFor(undefined)).toBeNull();
        expect(TK.analyzeTranscript(TEXT)).toMatchObject({ measured: false, cost_usd: null });
        expect(TK.sessionUsageStep(null, TEXT.split('\n'))).toEqual(TK.emptySessionUsage());
        expect(TK.apiErrorKind({ type: 'system', subtype: 'api_error', error: 'rate_limit' })).toBeNull();
        expect(TK.isNotification({ type: 'user', message: { content: 'x' } })).toBe(false);
        const tokens = TK.emptyTokens();
        TK.addUsage(tokens, { input_tokens: 10 });
        expect(tokens.input).toBe(0);
        expect(ER.updateSessionUsage(dir, { session: 'S1', transcript: sub })).toBeNull();
        expect(fs.existsSync(path.join(dir, ER.SESSION_USAGE_FILE))).toBe(false);
        expect([...ES.readAgentsBySession(dir, ['S1']).get('S1')]).toEqual([]);
        expect(FR.sessionOfTranscript(sub)).toBeNull();
        setEnv('QUEUE_TRANSCRIPTS', dir);
        expect(TA.transcriptsRoot('/repo')).toBeNull();
        expect(TA.findTranscript(dir, 'a1')).toBeNull();
        expect(SP.measure(sub)).toBeNull();
      });
    });
  }

  it('the mission addendum: an unknown task client gets the host text; no host adapter gives neutral words, never a throw', () => {
    const owner = (h: string) => {
      host(h);
      const block = EXT.trackBlock({ id: 'P', title: 't', class: 'K', client: 'bogus' }, { tasks: [] }, { text: 'x', catalog: [], briefs: [] });
      return String(block).split('\n').find((l: string) => l.startsWith('**Ownership in the queue:**')) ?? '';
    };
    expect(owner('antigravity')).toContain('report the problem to the orchestrator instead of expanding ownership.');
    expect(owner('nope')).toContain('if you need to, say it in the report instead of editing it.');
    const common = (h: string) => {
      host(h);
      return MT.makeQueueCommon('## Common protocol\n<CLIENT_CONTEXT_CAP>\n', '/s');
    };
    expect(common('codex')).toContain('**When your context is nearly full**');
    expect(common('nope')).toContain('<CLIENT_CONTEXT_CAP>');
  });

  it('the lint baseline keeps only the HN-6 readers (rateLimits.js, usageLimit.js)', () => {
    expect(Object.values(BASELINE).map((x: { task: string }) => x.task)).toEqual(['HN-6', 'HN-6']);
    expect(Object.keys(BASELINE).sort()).toEqual(['plugin/scripts/orchestrator/lib/rateLimits.js', 'plugin/scripts/orchestrator/lib/usageLimit.js']);
  });
});
