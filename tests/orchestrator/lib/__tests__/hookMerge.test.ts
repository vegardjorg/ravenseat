// =============================================================
// hookMerge.test.ts: HOOK-MERGE-1 (GUARD-INVENTORY 4.3). The push guard runs the DIALOG-1 shape check and OWNER-FIRST /
// OWNER-ACK in its own process. These cases prove the folded checks give the same decision and the same message as each
// old hook did on its fixtures (the old hooks' message formulas, rebuilt here from their libraries), and that the push
// guard's answer and the folded denials combine as Claude Code combined the separate hooks (a deny wins).
// In process only: the hooks are imported as libraries, no process is started.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
const { foldedDenies, withFolded } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
const { promptShapeDeny } = await import('../../../../plugin/scripts/orchestrator/hook-prompt-shape.mjs');
const { ownerFirstDeny } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
const { shapeOf } = require('../../../../plugin/scripts/orchestrator/lib/promptShape.js');
const OP = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/hookInput.js');

const J = (o: object) => JSON.stringify(o);
const owner = (at: string, text: string) => J({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { role: 'user', content: text } });
const said = (at: string, text: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const shapeOpts = { shape: { hasQueue: () => true, env: {} } };

/** The old hook-prompt-shape.mjs message for one command, from lib/promptShape.js as the old hook built it. */
const oldShapeReason = (command: string) => {
  const s = shapeOf(command);
  return `DIALOG GUARD: a ${s.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${s.fix}.`;
};

describe('HOOK-MERGE-1: the prompt-shape check inside the push guard', () => {
  const fixtures = [
    'git commit -m "x" -- $(git ls-files)',
    'echo "$(date)"',
    "cat <<'EOF' > f\nx\nEOF",
    "node -e \"require('fs').writeFileSync('f','x')\"",
    'git worktree remove c:/p/.claude/worktrees/agent-1',
  ];
  it.each(fixtures)('denies %j with the old hook message', (command) => {
    const p = HK.read({ tool_name: 'Bash', tool_input: { command } });
    const got = foldedDenies(p, shapeOpts);
    expect(got).toEqual([{ decision: 'deny', reason: oldShapeReason(command), rule: 'prompt-shape', guard: 'prompt-shape' }]);
    expect(promptShapeDeny(p, shapeOpts.shape)?.reason).toBe(oldShapeReason(command));
  });

  it('no decision where the old hook gave none: a plain line, another tool, the off switch, no queue', () => {
    expect(foldedDenies(HK.read({ tool_name: 'Bash', tool_input: { command: 'git status' } }), shapeOpts)).toEqual([]);
    expect(foldedDenies(HK.read({ tool_name: 'PowerShell', tool_input: { command: 'echo $(date)' } }), shapeOpts)).toEqual([]);
    const p = HK.read({ tool_name: 'Bash', tool_input: { command: 'echo $(date)' } });
    expect(promptShapeDeny(p, { hasQueue: () => true, env: { QUEUE_PROMPT_SHAPE: 'off' } })).toBeNull();
    expect(promptShapeDeny(p, { hasQueue: () => false, env: {} })).toBeNull();
  });
});

describe('HOOK-MERGE-1: OWNER-FIRST / OWNER-ACK inside the push guard', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  /** A project with a queue and a transcript whose last line is an owner message with no answer. */
  const project = (config: object, text: string, at: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify(config));
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(tr, [said('2026-12-14T10:00:00Z', 'ok'), owner(at, text)].join('\n') + '\n');
    return { dir, tr };
  };

  it('a queue step waits for the answer with the old message; a subagent and a plain line pass', () => {
    const { dir, tr } = project({}, 'Hvorfor?', '2026-12-14T10:01:00Z');
    const command = 'ravenseat fill --scratchpad s';
    const p = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command } });
    const want = OP.denyReason(OP.ownerPending(fs.readFileSync(tr, 'utf8')), OP.isQueueStep(command));
    expect(foldedDenies(p, shapeOpts)).toEqual([{ decision: 'deny', reason: want, rule: 'owner-first', guard: 'owner-first' }]);
    expect(ownerFirstDeny(p)?.reason).toBe(want);
    expect(foldedDenies(HK.read({ cwd: dir, transcript_path: tr, agent_id: 'a1', agent_type: 'ravenseat:track', tool_name: 'Bash', tool_input: { command } }), shapeOpts)).toEqual([]);
    expect(foldedDenies(HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git status' } }), shapeOpts)).toEqual([]);
  });

  it('OWNER-ACK (on): the first call without a command (Monitor) gets the receipt deny once per owner message', () => {
    const { dir, tr } = project({ ownerQuestions: { ack: true } }, 'Ser du dette?', '2026-12-14T10:02:00Z');
    const p = HK.read({ cwd: dir, transcript_path: tr, tool_name: 'Monitor', tool_input: {} });
    const first = foldedDenies(p, shapeOpts);
    expect(first).toHaveLength(1);
    expect(first[0].rule).toBe('owner-ack');
    expect(first[0].reason).toBe(OP.ackReason(OP.ownerPending(fs.readFileSync(tr, 'utf8')), 'Monitor'));
    expect(foldedDenies(p, shapeOpts)).toEqual([]);
  });
});

describe('HOOK-MERGE-1: the push guard answer with the folded denials', () => {
  const shape = { decision: 'deny', reason: 'DIALOG GUARD: x', rule: 'prompt-shape', guard: 'prompt-shape' };
  const ownerD = { decision: 'deny', reason: 'OWNER FIRST: y', rule: 'owner-first', guard: 'owner-first' };
  it('nothing folded: the push guard answer as it was', () => {
    const r = { decision: 'ask', reason: 'push-guard: z', rule: 'r', guard: 'push', pkg: null, note: null, guarded: false };
    expect(withFolded(r, [])).toBe(r);
  });
  it('a folded deny wins over an ask, a context line and no answer, with its own rule and guard', () => {
    for (const r of [
      { decision: 'ask', reason: 'push-guard: z', rule: 'r', guard: 'push', pkg: 'p', note: null, guarded: false },
      { decision: null, note: 'heavy', guarded: true },
      { decision: null, note: null, guarded: false, plain: true },
    ]) {
      const got = withFolded(r, [shape, ownerD]);
      expect(got).toMatchObject({ decision: 'deny', reason: 'DIALOG GUARD: x\nOWNER FIRST: y', rule: 'prompt-shape', guard: 'prompt-shape', pkg: null, plain: false });
      expect(got.note).toBe(r.note);
    }
  });
  it('a push guard deny keeps its rule and puts the folded reasons after its own', () => {
    const r = { decision: 'deny', reason: 'push-guard: no', rule: 'force-push', guard: 'push', pkg: null, note: null, guarded: true };
    expect(withFolded(r, [ownerD])).toEqual({ ...r, reason: 'push-guard: no\nOWNER FIRST: y' });
  });
});
