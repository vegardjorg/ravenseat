// =============================================================
// hostSession.test.ts: HN-3b (plans/host-neutral-2026-12.md section 1a, forms H and P).
//
// Locks:
//   form H: the readers of the host's own session (askBundle, compactRestore, sessionLogSize, approval/transcript,
//     doctorSummary, clientCanary) read through clientFor(currentHost()) (lib/hostSession.js): with RAVENSEAT_HOST=codex
//     they get the codex adapter, which has no transcripts or entries, so they read nothing (never Claude rows); with
//     the Claude host they read exactly as before.
//   form P: the hook libraries (contextGuard, trackGuard, approvalWait, toolTrouble, readFirstReminder, awayMode,
//     userHookPowers) take the adapter as a `client` option; without one they use the default client, same answers.
// Pure: no process, no CLI; one temp file for the owner-line read.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const HS = require(`${LIB}/hostSession.js`) as any;
const REG = require(`${LIB}/clients/index.js`) as any;
const AB = require(`${LIB}/askBundle.js`) as any;
const CR = require(`${LIB}/compactRestore.js`) as any;
const SLS = require(`${LIB}/sessionLogSize.js`) as any;
const AT = require(`${LIB}/approval/transcript.js`) as any;
const DS = require(`${LIB}/doctorSummary.js`) as any;
const CC = require(`${LIB}/clientCanary.js`) as any;
const KV = require(`${LIB}/contextGuard.js`) as any;
const TG = require(`${LIB}/trackGuard.js`) as any;
const AW = require(`${LIB}/approvalWait.js`) as any;
const TT = require(`${LIB}/toolTrouble.js`) as any;
const RF = require(`${LIB}/readFirstReminder.js`) as any;

const CLAUDE = REG.clientFor();
const row = (o: object) => JSON.stringify(o);
const assistant = (content: object[]) =>
  row({ type: 'assistant', timestamp: '2026-12-18T10:00:00.000Z', message: { id: 'm1', role: 'assistant', content, usage: { input_tokens: 10, cache_read_input_tokens: 5 } } });
const TEXT = [
  row({ type: 'user', message: { role: 'user', content: 'Owner here: merge it when green' } }),
  assistant([{ type: 'text', text: 'I fixed the lock.' }]),
  row({ type: 'system', subtype: 'compact_boundary', content: 'x' }),
].join('\n');

/** currentHost's options for each host: RAVENSEAT_HOST as the readers see it, no recorded cursor. */
const CODEX_HOST = { env: { RAVENSEAT_HOST: 'codex' }, cursor: null };
const CLAUDE_HOST = { env: {}, cursor: null };

describe('hostClient / hostPart (form H resolver)', () => {
  it('RAVENSEAT_HOST=codex gives the codex adapter, which has no transcripts or entries', () => {
    const env = { RAVENSEAT_HOST: 'codex' };
    expect(HS.hostClient({ env }).id).toBe('codex');
    expect(HS.hostPart('transcripts', { env })).toBeNull();
    expect(HS.hostPart('entries', { env })).toBeNull();
  });

  it('no variable and no recorded host is the default client, the same parts as clientFor()', () => {
    const o = { env: {}, cursor: null };
    expect(HS.hostClient(o)).toBe(CLAUDE);
    expect(HS.hostPart('entries', o)).toBe(CLAUDE.entries);
    expect(HS.hostPart('transcripts', o)).toBe(CLAUDE.transcripts);
  });

  it('a recorded host in the cursor is followed; an unknown id reads nothing instead of throwing', () => {
    expect(HS.hostClient({ env: {}, cursor: { host: 'codex' } }).id).toBe('codex');
    expect(HS.hostClient({ env: { RAVENSEAT_HOST: 'fake-client' } })).toBeNull();
    expect(HS.hostPart('entries', { env: { RAVENSEAT_HOST: 'fake-client' } })).toBeNull();
  });
});

describe('form H readers follow RAVENSEAT_HOST (acceptance 1) and keep the Claude behaviour (acceptance 2)', () => {
  it('askBundle.transcriptTail: rows under the Claude host, nothing under codex', () => {
    const claude = AB.transcriptTail(TEXT, { fromStart: true, host: CLAUDE_HOST });
    expect(claude).toContain('I fixed the lock.');
    expect(AB.transcriptTail(TEXT, { fromStart: true })).toBe(claude); // no host option: this process's host, Claude here
    expect(AB.transcriptTail(TEXT, { fromStart: true, host: CODEX_HOST })).toBe('');
  });

  it('compactRestore.ownerMessages: the owner line under the Claude host, nothing under codex', () => {
    expect(CR.ownerMessages(TEXT, { fromStart: true, host: CLAUDE_HOST })).toEqual(['Owner here: merge it when green']);
    expect(CR.ownerMessages(TEXT, { fromStart: true, host: CODEX_HOST })).toEqual([]);
  });

  it('sessionLogSize.transcriptFor: the session file in the Claude folder, none under codex', () => {
    const session = '0f2a6c1e-1111-4222-8333-944455556666';
    const mainTree = path.join(os.tmpdir(), 'fake-tree');
    const file = SLS.transcriptFor({ session, mainTree, host: CLAUDE_HOST });
    expect(file).toBe(path.join(CLAUDE.transcripts.transcriptsDir(mainTree), `${session}.jsonl`));
    expect(SLS.transcriptFor({ session, mainTree, host: CODEX_HOST })).toBeNull();
  });

  it("approval/transcript.ownerAnswerOfTranscript: the owner's line under the Claude host, null (fail closed) under codex", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn3b-'));
    try {
      const file = path.join(dir, 'fake-session.jsonl');
      fs.writeFileSync(file, `${TEXT}\n`);
      const want = AT.ownerAnswerOf(CLAUDE.transcripts.readTail(file, 1 << 20).text);
      expect(AT.ownerAnswerOfTranscript(file, { host: CLAUDE_HOST })).toEqual(want);
      expect(AT.ownerAnswerOfTranscript(file, { host: CODEX_HOST })).toBeNull();
      expect(AT.ownerLineOfTranscript(file, { host: CODEX_HOST })).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('doctorSummary.readContextFacts: a codex host has no transcripts, so no session is judged (not measured)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hn3b-'));
    try {
      const f = DS.readContextFacts({ root: dir, claudeDir: dir, userConfigFile: path.join(dir, 'none.json'), host: CODEX_HOST });
      expect(f.sessions).toBe(0);
      expect(f.used).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clientCanary: no canary row for a host without one; the Claude canary still words a summary', () => {
    expect(CC.readLatest(os.tmpdir(), { env: { RAVENSEAT_HOST: 'codex' } })).toBeNull();
    const s = { newest: '2.1.330', rows: 4, unknownTypes: [], newer: false, covered: '2.1.300' };
    expect(CC.doctorRow(s, { client: {} })).toBeNull();
    expect(CC.facts(s, { client: {} })).toEqual({ signal: false });
    expect(CC.doctorRow(s)).toEqual(CC.doctorRow(s, { client: CLAUDE }));
    expect(CC.facts(s)).toEqual(CC.facts(s, { client: CLAUDE }));
    // The env the caller passes picks the host for the wording too, not only for readLatest.
    const env = { RAVENSEAT_HOST: 'codex' };
    expect(CC.doctorRow(s, { env })).toBeNull();
    expect(CC.facts(s, { env })).toEqual({ signal: false });
  });
});

/** A non-Claude adapter in a made-up format: rows are plain objects keyed by short marks; answers are tagged. */
const fake = {
  capabilities: { hooks: true },
  entries: {
    MARK: { compaction: '"cb"', compactionQuoted: '"cb"', usage: '"u"', assistant: '"as"', toolUse: '"tu"' },
    parse: (l: string) => {
      try {
        return JSON.parse(l);
      } catch {
        return undefined;
      }
    },
    entry: (r: any) => r,
  },
  hooks: {
    context: (event: string, text: string) => ({ fakeContext: `${event}:${text}` }),
    message: (text: string) => ({ fakeMessage: text }),
    block: (reason: string) => ({ fakeBlock: reason }),
    read: (input: any) => input,
  },
  transcripts: null,
};

describe('form P: the hook libraries take the adapter as a parameter', () => {
  it('contextGuard.countCompactions / countTurns / lastOrchestratorCall / hasEndLine read with the passed adapter', () => {
    const text = [row({ cb: 1, compaction: true }), row({ u: 1, kind: 'assistant', usage: { input: 1 }, messageId: 'a' })].join('\n');
    expect(KV.countCompactions(text, { client: fake })).toBe(1);
    expect(KV.countCompactions(text)).toBe(0); // the Claude reader does not know the made-up rows
    expect(KV.countTurns(text, null, { client: fake })).toEqual({ n: 1, last: 'a' });
    const call = row({ tu: 1, kind: 'assistant', parts: [], tools: [{ input: { command: 'ravenseat receive X' } }], at: 42 });
    expect(KV.lastOrchestratorCall(call, { client: fake })).toBe(42);
    const end = row({ as: 1, kind: 'assistant', parts: [{ kind: 'text', text: 'RESULT status=DONE' }] });
    expect(KV.hasEndLine({ text: end, client: fake })).toBe(true);
    expect(KV.hasEndLine({ text: end })).toBe(false);
  });

  it('contextGuard answers (hookOutput, pauseAdvice, assessEndGate, afterPushClearWindow) are built by the passed adapter', () => {
    const stop = KV.hookOutput({ action: 'stop', limit: 400_000 }, { n: 450_000, orchestrator: true, client: fake });
    expect(Object.keys(stop)).toEqual(['fakeBlock']);
    const claude = KV.hookOutput({ action: 'stop', limit: 400_000 }, { n: 450_000, orchestrator: true });
    expect(claude).toEqual(CLAUDE.hooks.block(stop.fakeBlock));
    const type = [...KV.TRACK_AGENT_TYPES][0];
    const gate = { agentType: type, commits: 0, hasEndLine: false, alreadyBlocked: false };
    expect(KV.assessEndGate({ ...gate, client: fake })).toEqual({ fakeBlock: KV.END_REASON });
    expect(KV.assessEndGate(gate)).toEqual(CLAUDE.hooks.block(KV.END_REASON));
    const pause = { prompt: 'pause', n: 10 ** 9, orchestrator: true, threshold: 1 };
    if (KV.isPauseMessage('pause')) {
      expect(KV.pauseAdvice({ ...pause, client: fake })).toMatchObject({ fakeMessage: KV.PAUSE_TIP });
      expect(KV.pauseAdvice(pause)).toEqual({ ...CLAUDE.hooks.message(KV.PAUSE_TIP), additionalContext: KV.PAUSE_TIP });
    }
  });

  it('trackGuard.lastContext and subagentTranscript use the passed adapter; one without transcripts finds no file', () => {
    const text = row({ u: 1, kind: 'assistant', usage: { input: 10, cacheRead: 5, cacheWritten: 1 } });
    expect(TG.lastContext(text, { client: fake })).toBe(16);
    expect(TG.lastContext(text)).toBeNull();
    const input = { agent: { id: 'fake-agent' }, transcript: path.join('fake-root', 's.jsonl'), session: 's' };
    expect(TG.subagentTranscript(input, () => true, { client: fake })).toBeNull();
    expect(TG.subagentTranscript(input, () => true)).toBe(TG.subagentTranscript(input, () => true, { client: CLAUDE }));
  });

  it('approvalWait reads pending calls and subagent folders with the passed adapter', () => {
    const text = assistant([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }]);
    const claude = AW.pendingToolUse(text);
    expect(claude).toEqual(AW.pendingToolUse(text, { client: CLAUDE }));
    expect(claude?.tool).toBe('Bash');
    expect(AW.pendingToolUse(text, { client: {} })).toBeNull();
    expect(AW.subagentDir(path.join('fake-root', 's.jsonl'), { client: fake })).toBeNull();
    expect(AW.subagentDir(path.join('fake-root', 's.jsonl'))).toBe(CLAUDE.transcripts.subagentsDirOf(path.join('fake-root', 's.jsonl')));
  });

  it('toolTrouble.record reads the payload with the passed adapter; one without hooks leaves the state', () => {
    const now = Date.parse('2026-12-18T10:00:00.000Z');
    const h = { agent: { id: 'fake-agent' }, event: 'PermissionDenied', tool: { name: 'Bash' } };
    const out = TT.record({}, h, now, null, null, fake);
    expect(out['fake-agent'].denied).toHaveLength(1);
    expect(TT.record({}, h, now, null, null, {})).toEqual({});
  });

  it('readFirstReminder.readPaths and missionOf read with the passed adapter', () => {
    const read = row({ tu: 1, tools: [{ name: 'Read', input: { file_path: 'src/a.js' } }] });
    expect(RF.readPaths(read, { client: fake })).toEqual(['src/a.js']);
    expect(RF.readPaths(read)).toEqual([]); // no Claude tool_use row
    expect(RF.readPaths(read, { client: {} })).toEqual([]);
    const mission = row({ kind: 'user', text: 'Your mission is in fake-root/prompt-X.md' });
    expect(RF.missionOf(mission, { client: fake })).toContain('Your mission is in');
    expect(RF.missionOf(mission)).toBe('\n');
  });
});
