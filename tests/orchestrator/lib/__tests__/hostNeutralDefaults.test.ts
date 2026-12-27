// =============================================================
// hostNeutralDefaults.test.ts: the last core readers that asked clientFor() without an id now name their client
// (HN-10, plans/host-neutral-2026-12.md section 1a). The form S fallbacks with no row or attempt and the default
// mission addendum read the host: with RAVENSEAT_HOST=codex they read nothing Claude-shaped, and with an unknown host
// id (hostClient() null) none throws. The form P defaults (the hook libraries) read the hook surface client
// (lib/clients/hookSurface.js hookClient, fix round 2, review M1): a Claude hook payload is read as Claude under any
// host, so the guard hooks never fail open. Pure: no process; files only in a temp folder.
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
const CL = require(`${ORCH}/lib/clients/index.js`);
const HS = require(`${ORCH}/lib/clients/hookSurface.js`);
const { clientFor } = require(`${ORCH}/lib/clients/index.js`);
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

  it('form P: the hook libraries default to the hook surface client (lib/clients/hookSurface.js), never the host', () => {
    host('codex');
    expect(HS.hookClient()).toBe(clientFor());
    expect(HS.hookClient()).not.toBeNull();
  });

  // Review M1 (fix round 2): a Claude hook passes no client and reads its own payload, so a non-Claude host
  // (RAVENSEAT_HOST or a recorded takeover) must not make the guard hooks read nothing and pass.
  for (const id of ['codex', 'nope']) {
    describe(`a Claude hook under host "${id}" still reads its Claude payload (form P)`, () => {
      it('the track-end gate still finds the transcript and blocks an empty delivery', () => {
        host(id);
        const tp = TG.subagentTranscript({ agent: { id: 'a1' }, transcript: path.join(dir, 'S1.jsonl') }, fs.existsSync);
        expect(tp).toBe(sub);
        const empty = `${READ}\n`;
        expect(CG.hasEndLine({ text: empty })).toBe(false);
        expect(CG.hasEndLine({ text: TEXT })).toBe(true);
        expect(CG.assessEndGate({ agentType: 'track', commits: 0, hasEndLine: false, alreadyBlocked: false })).toMatchObject({ decision: 'block' });
      });

      it('approvalWait, contextGuard, trackGuard, readFirstReminder, eventRows, toolTrouble read as with the Claude host', () => {
        host(id);
        expect(AW.pendingToolUse(TEXT)).toEqual({ id: 'toolu_1', tool: 'Read' });
        expect(AW.subagentDir(path.join(dir, 'S1.jsonl'))).toBe(path.join(dir, 'S1', 'subagents'));
        expect(CG.countTurns(TEXT).n).toBeGreaterThan(0);
        expect(TG.lastContext(TEXT)).not.toBeNull();
        expect(RF.readPaths(TEXT)).toEqual(['/repo/docs/a.md']);
        expect(ER.sessionReading(STATUS)).toMatchObject({ session_id: 'S', usd: 1.5 });
        expect(Object.keys(TT.record({}, DENIED))).toEqual(['ag1']);
      });
    });
  }

  it('form P: a passed adapter without hooks or transcripts reads nothing, and the push checks refuse (fail closed, no child)', async () => {
    const bare = { id: 'bare' };
    expect(AW.pendingToolUse(TEXT, { client: bare })).toBeNull();
    expect(AW.subagentDir(path.join(dir, 'S1.jsonl'), { client: bare })).toBeNull();
    expect(CG.countTurns(TEXT, null, { client: bare })).toEqual({ n: 0, last: null });
    expect(TG.lastContext(TEXT, { client: bare })).toBeNull();
    expect(TG.subagentTranscript({ agent: { id: 'a1' }, transcript: path.join(dir, 'S1.jsonl') }, fs.existsSync, { client: bare })).toBeNull();
    expect(ER.sessionReading(STATUS, Date.now(), bare)).toBeNull();
    expect(TT.record({}, DENIED, Date.now(), null, null, bare)).toEqual({});
    expect(AM.reassess({ command: 'git push origin main', cwd: dir }, { client: bare })).toEqual({ ok: false, why: 'the guard could not check it again' });
    expect(await UHP.decideWithGuard('git push origin main', { root: dir, client: bare })).toEqual({ decision: 'deny', reason: expect.stringContaining('no hook reader') });
  });

  for (const id of ['codex', 'nope']) {
    const what = id === 'codex' ? 'a codex host reads nothing Claude-shaped' : 'an unknown host id (hostClient() null) reads nothing and never throws';
    describe(what, () => {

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
    // SELF-CORE-1: a task without a client gets its host's checklist and common protocol, one that names a client keeps it.
    for (const h of ['claude', 'codex', 'antigravity'])
      for (const c of [undefined, 'claude', 'codex']) {
        host(h);
        const list = (client?: string) => MT.missionChecklist({ id: 'P', class: 'K', client, owned_files: ['a.js'] }, { cli: 'ravenseat', cls: 'K' });
        expect(list(c)).toBe(list(c ?? h));
        expect(CL.commonArgs(c)).toEqual(CL.commonArgs(c ?? h));
      }
    // HOST-AUDIT-FIX-1: commonArgs passes no client only for a Claude task, so without one the protocol has Claude's text.
    const claude = common('claude');
    expect(claude).not.toContain('<CLIENT_CONTEXT_CAP>');
    expect(common('codex')).toBe(claude);
    expect(common('nope')).toBe(claude);
  });

  it('the lint baseline is empty: the HN-6 readers (rateLimits.js, usageLimit.js) were the last', () => {
    expect(BASELINE).toEqual({});
  });
});
