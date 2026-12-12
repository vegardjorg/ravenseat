// COMPACT-HOOK-ONCE: hook-after-compact.mjs is registered on two events (plugin/hooks/hooks.json), but the resume
// context is injected once per compaction: PreCompact only writes the fixed summary focus, SessionStart(compact) is the
// one run that injects the queue state and the resume instruction and writes the compaction row. The second part checks
// that nothing the resume needs is lost: resume instruction, queue view, unpushed count, open owner questions, the
// handover note's "Now" part and the orchestrator rules.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import { cleanEnv } from './helpers/runNode';

// Hermetic child env (hermeticEnv.test.ts): no inherited QUEUE_*, RAVENSEAT_* or GIT_*.
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const ORCH = join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const require = createRequire(import.meta.url);
const KV = require(join(ORCH, 'lib', 'contextGuard.js')) as { COMPACT_FOCUS: string };
const HOOKS = JSON.parse(readFileSync(join(ORCH, '..', '..', 'hooks', 'hooks.json'), 'utf8'));

type Entry = { matcher?: string; hooks: { args?: string[] }[] };
const usesFile = (e: Entry) => e.hooks.some((h) => (h.args ?? []).some((a) => a.endsWith('/hook-after-compact.mjs')));

describe('hooks.json: hook-after-compact on exactly one SessionStart (compact) and one PreCompact entry', () => {
  it('no other event and no second registration', () => {
    const events = Object.entries(HOOKS.hooks as Record<string, Entry[]>)
      .map(([event, list]) => [event, list.filter(usesFile)] as const)
      .filter(([, list]) => list.length > 0);
    expect(events.map(([e, list]) => [e, list.length])).toEqual([
      ['SessionStart', 1],
      ['PreCompact', 1],
    ]);
    expect(events.find(([e]) => e === 'SessionStart')![1][0].matcher).toBe('compact');
  });
});

describe('one compaction (PreCompact, then SessionStart compact) for the bound orchestrator', () => {
  let folder: string;
  const run = (input: object) =>
    execFileSync(process.execPath, [join(ORCH, 'hook-after-compact.mjs')], {
      env: childEnv({
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        // Not a repo: the unpushed count never reads the real repo.
        QUEUE_GIT: folder,
      }),
      encoding: 'utf8',
      input: JSON.stringify(input),
    });
  const rows = () =>
    existsSync(join(folder, 'times.jsonl'))
      ? readFileSync(join(folder, 'times.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-compact-once-'));
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { id: 'Q-1', title: 'a question task', status: 'blocked', question: { text: 'Pick one?', recommendation: 'A' } },
        ],
      }),
    );
    writeFileSync(join(folder, 'orchestrator.json'), JSON.stringify({ session_id: 'orch' }));
    writeFileSync(join(folder, 'handover-ongoing.md'), '# Handover\n\n## Now\n- NOW-MARKER: merge batch 7 next\n\n## Archive\nold\n');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('the resume context comes once, from SessionStart; PreCompact gives only the focus and writes nothing', () => {
    const pre = run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'orch', custom_instructions: '' });
    expect(pre).toBe(KV.COMPACT_FOCUS);
    expect(pre).not.toMatch(/\[hook-after-compact\]|RESUME|The queue \(ravenseat show\)/);
    expect(rows()).toEqual([]); // no compaction row before the summary exists

    const post = run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch' });
    const ctx = JSON.parse(post).hookSpecificOutput.additionalContext as string;
    const both = pre + ctx;
    expect(both.match(/\[hook-after-compact\]/g)).toHaveLength(1);
    expect(both.match(/The queue \(ravenseat show\)/g)).toHaveLength(1);
    expect(rows().filter((r) => r.event === 'compact')).toHaveLength(1);
  }, 30_000);

  it('nothing the resume needs is lost: instruction, queue view, unpushed, questions, handover Now, rules', () => {
    run({ hook_event_name: 'PreCompact', trigger: 'manual', session_id: 'orch', custom_instructions: '' });
    const ctx = JSON.parse(run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch' }))
      .hookSpecificOutput.additionalContext as string;
    expect(ctx).toMatch(/^\[hook-after-compact\]/);
    expect(ctx).toMatch(/RESUME/);
    expect(ctx).toContain('The queue (ravenseat show):');
    expect(ctx).toMatch(/Unpushed commits on \S+: unknown/);
    expect(ctx).toMatch(/owner questions/i);
    expect(ctx).toContain('NOW-MARKER: merge batch 7 next');
    expect(ctx).not.toContain('## Archive');
    expect(ctx).toMatch(/Orchestrator rules/);
  }, 30_000);

  it('U5: the bound orchestrator also gets the shell and git bullets, its PreCompact snapshot and the owner messages', () => {
    const transcript = join(folder, 'orch.jsonl');
    writeFileSync(
      transcript,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'OWNER-ONE: merge A-1 first' } }),
        JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'TOOL-OUT' }] } }),
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'OWNER-TWO: then push' } }),
      ].join('\n') + '\n',
    );
    run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'orch', custom_instructions: '' });
    expect(existsSync(join(folder, 'compact-snapshot.json'))).toBe(true);
    const ctx = JSON.parse(run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch', transcript_path: transcript }))
      .hookSpecificOutput.additionalContext as string;
    expect(ctx).toContain('Shell shape and git');
    expect(ctx).toContain('Snapshot before the compaction');
    expect(ctx).toContain('"OWNER-ONE: merge A-1 first"');
    expect(ctx).toContain('"OWNER-TWO: then push"');
    expect(ctx).not.toContain('TOOL-OUT');
  }, 30_000);

  it('U5: a queue track session (RAVENSEAT_TASK_ID) gets its track block and the bullets, not the queue view', () => {
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({ tasks: [{ id: 'T-9', title: 'a track', status: 'running', branch: 'queue/T-9', owned_files: ['lib/x.js'], acceptance: ['x works'], done_when: 'npm run x' }] }),
    );
    const out = execFileSync(process.execPath, [join(ORCH, 'hook-after-compact.mjs')], {
      env: childEnv({
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        QUEUE_GIT: folder,
        RAVENSEAT_TASK_ID: 'T-9',
      }),
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'track-session', cwd: folder }),
    });
    const ctx = JSON.parse(out).hookSpecificOutput.additionalContext as string;
    for (const w of ['T-9', 'lib/x.js', '1. x works', 'npm run x', 'git status --short', 'Shell shape and git']) expect(ctx, w).toContain(w);
    expect(ctx).not.toContain('The queue (ravenseat show)');
  }, 30_000);

  it('V3 P0-5: with a large queue the whole context stays under 10,000 characters and keeps the U5 blocks', () => {
    const long = 'x'.repeat(150);
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: Array.from({ length: 120 }, (_, i) => ({ id: `W-${i}`, title: `waiting task ${i} ${long}`, status: 'waiting', owned_files: [`f${i}.js`] })),
      }),
    );
    const transcript = join(folder, 'orch.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'OWNER-BIG: keep going' } }) + '\n');
    run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'orch', custom_instructions: '' });
    const ctx = JSON.parse(run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch', transcript_path: transcript }))
      .hookSpecificOutput.additionalContext as string;
    expect(ctx.length).toBeLessThanOrEqual(10_000);
    expect(ctx).toContain('Shell shape and git');
    expect(ctx).toContain('Snapshot before the compaction');
    expect(ctx).toContain('"OWNER-BIG: keep going"');
    expect(ctx.indexOf('Shell shape and git')).toBeLessThan(ctx.indexOf('The queue (ravenseat show):'));
  }, 30_000);

  it('V3 P0-5: afterCompactText keeps the restore block and trims the queue view under the limit', () => {
    const CG = require(join(ORCH, 'lib', 'contextGuard.js'));
    const text = CG.afterCompactText({ show: 'S'.repeat(30_000), question: [], unpushed: 0, compactions: 1, restore: 'RESTORE-MARKER '.repeat(150) });
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(text).toContain('RESTORE-MARKER');
    expect(text).toMatch(/truncated; run ravenseat show\)$/);
  });

  it('V3 P0-6: a subagent with the orchestrator\'s session_id keeps its own snapshot, gets no resume and leaves the wind-down', () => {
    writeFileSync(join(folder, 'orchestrator.json'), JSON.stringify({ session_id: 'orch', windDown: { session_id: 'orch', at: '2026-12-12T10:00:00Z' } }));
    const before = readFileSync(join(folder, 'orchestrator.json'), 'utf8');
    run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'orch', custom_instructions: '' });
    const snap = () => JSON.parse(readFileSync(join(folder, 'compact-snapshot.json'), 'utf8')).sessions;
    const orchSnap = snap().orch;
    run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'orch', agent_id: 'sub-1', agent_type: 'ravenseat:track', custom_instructions: '' });
    expect(snap().orch).toEqual(orchSnap);
    expect(Object.keys(snap())).toHaveLength(2);
    const out = run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch', agent_id: 'sub-1', agent_type: 'ravenseat:track', cwd: folder });
    expect(out).not.toContain('RESUME');
    expect(out).not.toContain('The queue (ravenseat show)');
    expect(readFileSync(join(folder, 'orchestrator.json'), 'utf8')).toBe(before);
    expect(rows().filter((r) => r.event === 'compact').every((r) => r.orchestrator === false)).toBe(true);
  }, 30_000);

  it('an unbound session gets the focus on PreCompact and no resume context after it', () => {
    expect(run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'other' })).toBe(KV.COMPACT_FOCUS);
    expect(run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'other' })).toBe('');
  }, 30_000);
});
