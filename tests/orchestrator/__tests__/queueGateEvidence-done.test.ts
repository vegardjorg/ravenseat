// =============================================================
// queueGateEvidence-done.test.ts: what receive says about the gate run, the done command, and a report the client
// refused, split from queueGateEvidence.test.ts (TEST-SPLIT-1). Locks (7) and (8) there.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Queue, RES, ROOT, project, registerTempCleanup } from './helpers/queueGateEvidenceProject';

registerTempCleanup();

describe('what receive says about the run, and the done command', () => {
  const REPORT = `${RES}\n\n# Report A\n`;
  /** Sets fields on the task directly: the done lock refuses ravenseat edit once a task has started. */
  const setTask = (p: ReturnType<typeof project>, fields: Record<string, unknown>) => {
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8')) as Queue;
    Object.assign(q.tasks[0], fields);
    fs.writeFileSync(file, JSON.stringify(q));
  };

  it('the receive lines say the gates ran locally, and how many other files were there', () => {
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] } });
    fs.writeFileSync(path.join(p.worktree, 'scratch-note.txt'), 'not committed\n');
    p.report('A', REPORT);
    const r1 = p.run('receive', 'A');
    expect(r1.code).toBe(0);
    expect(r1.out).toContain("recorded as evidence for that commit; ran locally in the track's worktree, 1 untracked.");
    const r2 = p.run('receive', 'A');
    expect(r2.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run at [^,]+, ran locally in the track's worktree, 1 untracked\); not run again\./);
    expect(p.evidence().at(-1)).toMatchObject({ runner: 'local-worktree', untracked: 1, ignored_present: 0, shared_links: [] });
  });

  it("a track's own green run in its worktree is no evidence: it says so, and receive says why it runs the gates", () => {
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] } });
    // The track's own `gates --quick` in its worktree, on exactly the tip it delivers: green, but not the orchestrator's run.
    const own = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'gates.mjs'), '--quick'], {
      encoding: 'utf8',
      env: p.env,
      cwd: p.worktree,
    });
    expect(own.status).toBe(0);
    expect(own.stdout).toContain('ALL GREEN');
    expect(own.stdout).toContain("not gate evidence: a track's own run in its worktree is informational");
    expect(p.evidence()).toHaveLength(0);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/No green run of ravenseat's own on [0-9a-f]{12} with the current gate setup \(a track's own run is never evidence\)/);
    expect(r.out).toContain('GATES (receive) for A');
  });

  it('an entry from before the coverage fields is reused without a phrase', () => {
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] } });
    p.report('A', REPORT);
    expect(p.run('receive', 'A').code).toBe(0);
    const file = path.join(p.folder, 'gate-evidence.json');
    const store = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of ['runner', 'shared_links', 'untracked', 'ignored_present']) delete store.entries.at(-1)[k];
    fs.writeFileSync(file, JSON.stringify(store));
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\(quick, ravenseat's own run at [^)]+\); not run again\./);
    expect(r.out).not.toContain('ran locally');
  });

  it('the done command gets neither QUEUE_FOLDER nor GITHUB_TOKEN', () => {
    const p = project({});
    const seen = path.join(p.folder, 'done-saw.json');
    const script = path.join(p.folder, 'done.cjs');
    fs.writeFileSync(
      script,
      `require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ queue: process.env.QUEUE_FOLDER || null, token: process.env.GITHUB_TOKEN || null, path: !!(process.env.PATH || process.env.Path) }));\n`,
    );
    setTask(p, { done_when: `node "${script.split(path.sep).join('/')}"` });
    p.env.GITHUB_TOKEN = 'test-token-not-for-done';
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.out).toContain('Done command GREEN');
    expect(r.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(seen, 'utf8'))).toEqual({ queue: null, token: null, path: true });
  });

  it('a done command that changes the executing git config is red and an owner stop, with no record on the task', () => {
    const p = project({});
    setTask(p, { done_when: 'git config core.pager cat' });
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Done command RED');
    expect(r.out).toContain('TAMPERED: git hooks or config changed during the run (git config changed: core.pager)');
    expect(p.find()).not.toHaveProperty('done_check');
    expect(p.find().status).toBe('running');
  });

  it('a gate that changes the executing git config: TAMPERED on screen, an owner stop, red in the store', () => {
    const p = project({ gates: { quick: ['git config core.pager cat'] } });
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Gates RED');
    expect(r.out).toContain('TAMPERED: git hooks or config changed during the run (git config changed: core.pager)');
    expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true, exit: 0 });
    expect(r.error).toContain('the owner decides');
    expect(p.find().status).toBe('running');
    expect(JSON.stringify(p.find())).not.toContain('gate-red');
  });
});

describe('the report can be refused by the client', () => {
  // The track's answer as ravenseat finds it: its transcript and its row in the time log.
  const reply = (p: ReturnType<typeof project>, text: string) => {
    const session = path.join(p.folder, 'transcripts', 'session1', 'subagents');
    fs.mkdirSync(session, { recursive: true });
    const time = new Date().toISOString();
    fs.writeFileSync(
      path.join(session, 'agent-trackA1.jsonl'),
      JSON.stringify({ type: 'assistant', timestamp: time, message: { id: 's1', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n',
    );
    fs.writeFileSync(
      p.timeLog,
      JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'trackA1', agent_type: 'track', tokens: { input: 1, output: 1 } }) + '\n',
    );
  };

  it('no report file: the answer gives the result and the GATE line, and receive says the file is missing', () => {
    const p = project({ mode: 'lite' });
    reply(p, `${RES}\nGATE a fetch result used without checking the error\ntrack-result.md was refused.`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).toContain('A: review · RESULT status=DONE');
    expect(r.out).toContain('WARNING: A has no track-result.md');
    const queue = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')) as Queue;
    expect(queue.tasks.map((o) => o.title).join('\n')).toContain('a fetch result used without checking the error');
  });

  it('a report under the old name is still read', () => {
    const p = project({});
    fs.mkdirSync(path.join(p.scratch, 'A'), { recursive: true });
    fs.writeFileSync(path.join(p.scratch, 'A', 'report.md'), `${RES}\n`);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(path.join(p.scratch, 'A', 'report.md'), later, later);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).toContain('A: review · RESULT status=DONE');
    expect(r.out).not.toContain('has no track-result.md');
  });
});
