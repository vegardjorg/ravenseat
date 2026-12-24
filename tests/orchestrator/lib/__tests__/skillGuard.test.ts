// skillGuard.test.ts (SKILL-MAIN-1): a known large outside skill is refused in the bound orchestrator session only.
// The files are passed in (fsImpl, tail); the real hook runs in hooksOutsideProject.test.ts. The Skill payload is as in a real
// call in a transcript ({ skill, args }); the hook payload around it is made up from the documented fields.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const G = createRequire(import.meta.url)(path.join(SRC, 'lib', 'skillGuard.js'));

const BOUND = { 'orchestrator.json': JSON.stringify({ session_id: 'orch' }) };
const payload = (over: object = {}) => ({
  hook_event_name: 'PreToolUse',
  session_id: 'orch',
  transcript_path: 't.jsonl',
  tool_name: 'Skill',
  tool_input: { skill: 'claude-api', args: 'Only: the list price per million tokens' },
  ...over,
});
const ask = (raw: unknown, files: Record<string, string> = BOUND, transcript = ''): string =>
  G.answer(typeof raw === 'string' ? raw : JSON.stringify(raw), {
    folder: () => 'data',
    fsImpl: {
      readFileSync: (f: string) => {
        const text = files[path.basename(f)];
        if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return text;
      },
    },
    tail: () => transcript,
  });
const skill = (name: unknown) => payload({ tool_input: { skill: name } });
const notice = (...said: string[]) => ({ ...BOUND, 'skill-notice.json': JSON.stringify({ older: { pos: 1, said } }) });
const typed = (text: string) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });

describe('acceptance 1: a known large skill in the bound orchestrator session', () => {
  it('claude-api is refused with one line that says to use a helper agent', () => {
    const h = JSON.parse(ask(payload())).hookSpecificOutput;
    expect(h.permissionDecision).toBe('deny');
    expect(h.permissionDecisionReason).toMatch(/^LARGE SKILL: claude-api .*Start a helper agent with the question/);
    expect(h.permissionDecisionReason).not.toContain('\n');
  });
  it('a skill the notice after a compaction has measured as large is refused too', () => {
    expect(ask(skill('big-docs'), notice('big-docs'))).toContain('LARGE SKILL: big-docs');
  });
  it('the same skill from a plugin, in capitals or with a slash is refused', () => {
    for (const s of ['other:claude-api', '/Claude-API', 'Other:Claude-API']) expect(ask(skill(s))).toContain('LARGE SKILL');
  });
  it('a payload without agent fields (an older Claude Code) counts as the main session only when it is the bound one', () => {
    expect(ask(payload())).not.toBe('');
    expect(ask(payload({ session_id: 'other' }))).toBe('');
  });
});

describe('acceptance 2: never a subagent, another session or the owner', () => {
  it('a subagent of the orchestrator passes', () => {
    expect(ask(payload({ agent_id: 'a1', agent_type: 'general-purpose' }))).toBe('');
    expect(ask(payload({ agent_id: 'a1' }))).toBe('');
    expect(ask(payload({ agent_type: 'general-purpose' }))).toBe('');
  });
  it('another session, no bound session and no queue pass', () => {
    expect(ask(payload({ session_id: 'other' }))).toBe('');
    expect(ask(payload(), { 'orchestrator.json': '{}' })).toBe('');
    expect(ask(payload({ session_id: undefined }), { 'orchestrator.json': '{}' })).toBe('');
    expect(ask(payload(), {})).toBe('');
  });
  it('a skill the owner named as a slash command in the newest message passes', () => {
    const later = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'the "human" asked' }] } });
    const command = typed('<command-message>claude-api</command-message>\n<command-name>/claude-api</command-name>');
    const queued = JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: 'use /claude-api.' } });
    for (const t of [command, typed('Look it up with /claude-api, please'), queued]) expect(ask(payload(), BOUND, `${t}\n${later}\n{"half`)).toBe('');
  });
  it('a queued message marked only humanTurn is the owner\'s; the plugin name may be there or not', () => {
    const queued = JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', humanTurn: true, prompt: 'use /claude-api' } });
    expect(ask(payload(), BOUND, queued)).toBe('');
    expect(ask(skill('other:claude-api'), BOUND, queued)).toBe('');
    expect(ask(skill('other:claude-api'), BOUND, typed('/other:claude-api prices'))).toBe('');
  });
  it('a compaction summary, a subagent\'s row or a queued system message that names it is skipped, never the owner\'s', () => {
    const row = JSON.parse(typed('ran /claude-api'));
    const system = { type: 'attachment', attachment: { type: 'queued_command', humanTurn: true, prompt: '<task-notification> /claude-api' } };
    for (const r of [{ ...row, isCompactSummary: true }, { ...row, isSidechain: true }, system]) {
      expect(ask(payload(), BOUND, JSON.stringify(r))).toContain('LARGE SKILL');
      expect(ask(payload(), BOUND, `${typed('/claude-api')}\n${JSON.stringify(r)}`)).toBe('');
    }
  });
  it('the real reader finds the owner\'s message with more than 256 KB after it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-guard-'));
    try {
      fs.writeFileSync(path.join(dir, 'orchestrator.json'), BOUND['orchestrator.json']);
      const file = path.join(dir, 't.jsonl');
      const load = JSON.stringify({ type: 'user', isMeta: true, message: { content: 'x'.repeat(300 * 1024) } });
      const run = (first: string) => {
        fs.writeFileSync(file, [first, load, load, load].join('\n'));
        return G.answer(JSON.stringify(payload({ transcript_path: file })), { folder: () => dir });
      };
      expect(run(typed('/claude-api prices'))).toBe('');
      expect(run(typed('go on'))).toContain('LARGE SKILL');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('the plain name, a path, an older message or a text that is not the owner\'s does not count', () => {
    const notOwner = JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, message: { content: 'the "human" said /claude-api' } });
    for (const t of [typed('what does claude-api cost?'), typed('see docs/claude-api'), `${typed('/claude-api')}\n${typed('go on')}`, notOwner])
      expect(ask(payload(), BOUND, t)).toContain('LARGE SKILL');
  });
});

describe('acceptance 3: own and unknown skills', () => {
  it('the plugin\'s own skills pass, even when the notice file names one', () => {
    for (const s of ['ravenseat:queue', 'ravenseat:board']) expect(ask(skill(s), notice(s))).toBe('');
  });
  it('an unknown skill passes', () => {
    for (const s of ['my-deploy', 'claude-api-helper', 'other:claude-api-helper', 'claude-api:other']) expect(ask(skill(s), notice('big-docs'))).toBe('');
  });
});

describe('acceptance 4: a broken or incomplete payload passes with no output', () => {
  it.each([['', ''], ['half JSON', '{"tool_name":"Skill"'], ['null', 'null'], ['a list', '[]'], ['a number', '7']])('%s', (_name, raw) => {
    expect(ask(raw)).toBe('');
  });
  it('a missing or odd skill name, and another tool', () => {
    for (const input of [undefined, null, {}, 'claude-api', { skill: null }, { skill: 7 }, { skill: '' }]) expect(ask(payload({ tool_input: input }))).toBe('');
    expect(ask(payload({ tool_name: 'Read' }))).toBe('');
  });
  it('a missing or unreadable transcript passes: the owner may have asked for the skill', () => {
    const real = (p: object) => G.answer(JSON.stringify(p), { folder: () => 'data', fsImpl: { readFileSync: () => BOUND['orchestrator.json'] } });
    for (const transcript_path of [undefined, '', path.join(os.tmpdir(), 'skill-guard-none', 't.jsonl')]) expect(real(payload({ transcript_path }))).toBe('');
  });
  it('broken state files pass; a broken notice file still leaves the fixed list', () => {
    expect(ask(payload(), { 'orchestrator.json': '{half' })).toBe('');
    for (const text of ['{half', '[]', '{"s":null}', '{"s":{"said":[7,null]}}']) {
      expect(ask(skill('big-docs'), { ...BOUND, 'skill-notice.json': text })).toBe('');
      expect(ask(payload(), { ...BOUND, 'skill-notice.json': text })).not.toBe('');
    }
  });
});

