// =============================================================
// batchS31Flow.test.ts (BATCH-S31): the few checks of this batch that need a real process or a real git repo. The rules
// are unit tested in tests/orchestrator/lib/__tests__ (morningBrief, ownershipHints, orchestratorHelp, precheckGuardTests).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { project, registerTempCleanup, SCRIPTS, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const H = 3_600_000;

describe('autonomi-RV14: the morning brief as printed, and who the hook counts as the owner', () => {
  it('since --brief prints the short brief, and with --json gives { window, brief }', () => {
    const p = project([task('A', { status: 'done', done: new Date(Date.now() - H).toISOString() })]);
    const text = p.run(['since', '--window', '24h', '--brief']);
    expect(text.code, text.error).toBe(0);
    expect(text.out).toMatch(/^Morning brief/);
    expect(text.out.trim().split(/\r?\n/).length).toBeLessThanOrEqual(14);
    const json = JSON.parse(p.run(['since', '--window', '24h', '--brief', '--json']).out);
    expect(Object.keys(json).sort()).toEqual(['brief', 'window']);
    expect(json.brief[0]).toMatch(/^Morning brief/);
  }, 60_000);

  it('hook-context: a track session, a system message and a loop prompt get no brief and leave the record; the owner gets it once', () => {
    const p = project([task('A')]);
    const active = path.join(p.folder, 'owner-active.json');
    const old = JSON.stringify({ at: new Date(Date.now() - 6 * H).toISOString() });
    fs.writeFileSync(active, old);
    const transcript = p.transcript('main', 'A', path.join(p.folder, 'session'));
    const turn = (prompt: string, over: Record<string, unknown> = {}) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-context.mjs')], {
        input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: transcript, prompt, cwd: p.repo, ...over }),
        encoding: 'utf8',
        env: p.env,
        cwd: p.folder,
      });
      return r.stdout ?? '';
    };
    p.branch('A');
    expect(turn('hello', { cwd: p.worktree('A') })).not.toContain('Morning brief');
    expect(turn('hello', { agent_id: 'a-1' })).not.toContain('Morning brief');
    expect(turn('<task-notification>x</task-notification>')).not.toContain('Morning brief');
    expect(turn('Run ravenseat pulse-check --until 07:00 and act on it.')).not.toContain('Morning brief');
    expect(fs.readFileSync(active, 'utf8')).toBe(old);
    expect(turn('hello')).toContain('Morning brief');
    expect(turn('hello again')).not.toContain('Morning brief');
  }, 60_000);
});

describe('autonomi-RV14: the hints of add and edit in a real repo', () => {
  const files = {
    'lib/widgetCore.js': 'function widgetSize() { return 1; }\nmodule.exports = { widgetSize };\n',
    'cli/show.mjs': "import W from '../lib/widgetCore.js';\nconsole.log(W.widgetSize());\n",
    'tests/panel.test.ts': "import w from '../lib/widgetCore.js';\nit('x', () => w);\n",
  };
  const withFiles = (tasks: ReturnType<typeof task>[]) => {
    const p = project(tasks);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(p.repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, rel), text);
    }
    p.g(['add', '-A']);
    p.g(['commit', '-q', '-m', 'files']);
    return p;
  };

  it('edit of the mission names the test file that imports an owned source, as add does; from a track branch it prints no hint', () => {
    const p = withFiles([task('W1', { status: 'running', owned_files: ['lib/widgetCore.js'] })]);
    const edit = (mission: string, cwd = p.folder) => p.run(['edit', 'W1', '--json', JSON.stringify({ mission })], cwd);
    const r = edit('Change the widget width.');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('NOTE: W1: test files that import its owned source files directly and the task does not own: tests/panel.test.ts.');
    p.branch('W1');
    const inTrack = edit('Change the widget height.', p.worktree('W1'));
    expect(inTrack.out).not.toContain('NOTE: W1: test files that import');
  }, 90_000);

  it('autonomi-RV15: callerHints with its real readers names the file that calls an export the mission names', async () => {
    const p = withFiles([]);
    const { callerHints } = await import('../../../plugin/scripts/orchestrator/cli/add.mjs');
    const t = { ...task('W2'), mission: 'Change widgetSize to take a unit.', owned_files: ['lib/widgetCore.js'] };
    const lines = callerHints([t], { root: p.repo });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('cli/show.mjs');
    expect(callerHints([t], { root: path.join(p.folder, 'no-such-folder') })).toEqual([]);
  }, 60_000);
});
