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

  it('an unbound session gets the focus on PreCompact and no resume context after it', () => {
    expect(run({ hook_event_name: 'PreCompact', trigger: 'auto', session_id: 'other' })).toBe(KV.COMPACT_FOCUS);
    expect(run({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'other' })).toBe('');
  }, 30_000);
});
