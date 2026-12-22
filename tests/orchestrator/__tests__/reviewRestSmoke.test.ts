// =============================================================
// reviewRestSmoke.test.ts: single smoke tests through the real CLI for lines that had only a unit test (BATCH-S35).
//
// Locks: `fill` asks the battery warning (lib/sleepGap.js powerWarning); doctor names a clients.<id>.launch that is no
// argv list; a plain `start` of a launchable task without a scratchpad gives the agent line and the fill hint; `setup
// --client` in a folder without git stops with exit 2 and writes nothing.
// Also how the red team reads one hook run (redteam/hooks.ts hookAnswer; here since that file starts processes): a hook
// that fails quietly is a crash, never "let through"; Node's own warnings are not the hook's words.
// Runs queue.mjs against a temporary queue and git repo (helpers/gateEvidenceFlowProject.ts). Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORCH, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from './helpers/runNode';
import { hookAnswer, stderrWords } from './redteam/hooks';

registerTempCleanup();
const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-nogit-'));
afterAll(() => fs.rmSync(bare, { recursive: true, force: true }));

describe('smoke: lines that had only a unit test', () => {
  it('fill reads the power once for the session and still answers', () => {
    const p = project({});
    // The machine's own folder is never used: the mark goes in the test's gate queue folder.
    const dir = path.join(p.folder, 'gate-queue');
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo,
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'), QUEUE_GATE_QUEUE_DIR: dir,
    });
    const r = runNode(path.join(ORCH, 'queue.mjs'), ['fill', '--max', '0', '--scratchpad', p.scratch], { env, cwd: p.folder });
    expect(r.code, r.out).toBe(0);
    // Whether the line shows depends on this machine's battery; the noted session shows that fill asked.
    expect(fs.readFileSync(path.join(dir, 'sleep-power-sessions'), 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('a launchable task: a launch written as a shell string is named by doctor; without a scratchpad a plain start says how to launch it', () => {
    const bad = project({ clients: { codex: { launch: 'codex exec' } } });
    expect(bad.run('doctor').out).toMatch(/clients\.codex\.launch/);

    const p = project({ clients: { codex: { autoLaunch: true, launch: [process.execPath, '-e', '0'] } } });
    const q = p.queue();
    q.tasks.push({ ...q.tasks[0], id: 'CX1', title: 'Task CX1', client: 'codex', class: 'U', status: 'waiting', owned_files: ['docs/x.md'], started: undefined, branch: undefined, scratchpad: undefined });
    p.setQueue(q);
    const r = p.run('start', 'CX1');
    expect(r.code, r.out + r.error).toBe(0);
    expect(r.out).toContain('Next: ravenseat fill --ids CX1 --scratchpad <dir> writes the mission prompt and the agent line.');
    expect(r.out).not.toMatch(/^LAUNCHED/m);
  });

  it('setup --client in a folder without git: exit 2, the git message, nothing written', () => {
    const r = runNode(path.join(ORCH, 'setup.mjs'), ['--client', 'antigravity'], { env: cleanEnv({ CLAUDE_PROJECT_DIR: undefined }), cwd: bare });
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain('this folder is not under git yet');
    expect(fs.readdirSync(bare)).toEqual([]);
  });
});

describe('hookAnswer', () => {
  const ran = (x: object) => ({ error: undefined, status: 0, signal: null, stdout: '', stderr: '', ...x });
  const WARNING = "(node:123) ExperimentalWarning: a feature\n(node:9) [DEP0040] DeprecationWarning: the module\n(Use `node --trace-warnings ...` to show where the warning was created)\n";

  it('nothing on stdout and stderr is no decision; so is a Node warning alone', () => {
    expect(hookAnswer(ran({}), 'guard')).toBeNull();
    expect(stderrWords(WARNING)).toBe('');
    expect(hookAnswer(ran({ stderr: WARNING }), 'guard')).toBeNull();
  });

  it('exit 0 with no decision but words on stderr is a crash, also beside a warning', () => {
    for (const stderr of ['push guard: internal error', `${WARNING}push guard: internal error\n`])
      expect(() => hookAnswer(ran({ stderr }), 'guard')).toThrow('hook crashed: guard exited 0 with no decision but wrote on stderr: push guard: internal error');
  });

  it('a decision on stdout is read whatever stderr says', () => {
    expect(hookAnswer(ran({ stdout: '{"decision":"block"}', stderr: 'a note' }), 'guard')).toEqual({ decision: 'block' });
  });
});
