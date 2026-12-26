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

const REPORT = `${RES}\n\n# Report A\n`;
/** Sets fields on the task directly: the done lock refuses ravenseat edit once a task has started. */
const setTask = (p: ReturnType<typeof project>, fields: Record<string, unknown>) => {
  const file = path.join(p.folder, 'queue.json');
  const q = JSON.parse(fs.readFileSync(file, 'utf8')) as Queue;
  Object.assign(q.tasks[0], fields);
  fs.writeFileSync(file, JSON.stringify(q));
};

describe('what receive says about the run, and the done command', () => {

  // TEST-TRIM-1: one project for what was four (the track's own run, the receive lines, an entry from before the
  // coverage fields, and the done command's environment): each step is the next receive on the same tip.
  it("a track's own green run is no evidence; the receive lines say where the gates ran; an older entry is reused without a phrase; the done command runs scrubbed", () => {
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
    // The done command gets neither QUEUE_FOLDER nor GITHUB_TOKEN.
    const seen = path.join(p.folder, 'done-saw.json');
    const script = path.join(p.folder, 'done.cjs');
    fs.writeFileSync(
      script,
      `require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ queue: process.env.QUEUE_FOLDER || null, token: process.env.GITHUB_TOKEN || null, path: !!(process.env.PATH || process.env.Path) }));\n`,
    );
    setTask(p, { done_when: `node "${script.split(path.sep).join('/')}"` });
    p.env.GITHUB_TOKEN = 'test-token-not-for-done';
    fs.writeFileSync(path.join(p.worktree, 'scratch-note.txt'), 'not committed\n');
    p.report('A', REPORT);
    const r1 = p.run('receive', 'A');
    expect(r1.code).toBe(0);
    expect(r1.out).toMatch(/No green run of ravenseat's own on [0-9a-f]{12} with the current gate setup \(a track's own run is never evidence\)/);
    expect(r1.out).toContain('GATES (receive) for A');
    expect(r1.out).toContain("recorded as evidence for that commit; ran locally in the track's worktree, 1 untracked.");
    expect(r1.out).toContain('Done command GREEN');
    expect(JSON.parse(fs.readFileSync(seen, 'utf8'))).toEqual({ queue: null, token: null, path: true });
    const r2 = p.run('receive', 'A');
    expect(r2.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run at [^,]+, ran locally in the track's worktree, 1 untracked\); not run again\./);
    // The quick gate's entry (the done command's run has an entry of its own).
    expect(p.evidence().filter((e) => e.kind === 'quick').at(-1)).toMatchObject({ runner: 'local-worktree', untracked: 1, ignored_present: 0, shared_links: [] });
    // An entry from before the coverage fields is reused without a phrase.
    const file = path.join(p.folder, 'gate-evidence.json');
    const store = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const e of store.entries) for (const k of ['runner', 'shared_links', 'untracked', 'ignored_present']) delete e[k];
    fs.writeFileSync(file, JSON.stringify(store));
    const r3 = p.run('receive', 'A');
    expect(r3.code).toBe(0);
    expect(r3.out).toMatch(/\(quick, ravenseat's own run at [^)]+\); not run again\./);
    expect(r3.out).not.toContain('ran locally');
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

describe('RECEIVE-SNAPSHOT-1: receive binds the package to the tip it started with', () => {
  // RECEIVE-SNAPSHOT-1 (logic review 13.12, LOG-2): receive pins the branch tip, the base and the merge base when it
  // starts, reads the diff and the files by those commits, and records nothing when the branch moved while it ran: a
  // commit during the receive gate (or the done command) gives a superseded receive, never a package with the diff of one
  // commit and the review binding of another. A base that moves during the gate leaves the package at the pinned base.
  // The pure pin check is in lib/__tests__/receivePin.test.ts.
  /**
   * A command that makes one commit (on the branch in its worktree, or on the base in the main repo) the first time;
   * once the file is there it makes none. It exits 0.
   */
  const committing = (p: ReturnType<typeof project>, where: 'branch' | 'base'): string => {
    const script = path.join(p.folder, `commit-${where}.js`);
    const repo = where === 'base' ? p.repo.split(path.sep).join('/') : null;
    fs.writeFileSync(
      script,
      [
        "const fs = require('fs');",
        "const path = require('path');",
        "const { execFileSync } = require('child_process');",
        `const dir = ${repo ? JSON.stringify(repo) : 'process.cwd()'};`,
        `const file = ${JSON.stringify(where === 'base' ? 'lib/BASE.ts' : 'lib/C.ts')};`,
        'if (!fs.existsSync(path.join(dir, file))) {',
        "  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });",
        "  fs.writeFileSync(path.join(dir, file), 'export const c = 1;\\n');",
        "  const id = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];",
        "  execFileSync('git', ['-C', dir, ...id, 'add', '--', file]);",
        "  execFileSync('git', ['-C', dir, ...id, 'commit', '-q', '-m', 'during the gate']);",
        '}',
        'process.exit(0);',
      ].join('\n'),
    );
    return `node "${script.split(path.sep).join('/')}"`;
  };
  const config = (p: ReturnType<typeof project>, quick: string[]) =>
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, gates: { quick } }));

  // No row for a red gate: cli/merge/evidence.mjs receiveGates checks the pin right after the gate run, before it reads
  // the run's exit code, so green and red stop at the same line.
  it.each([
    ['the gate', false],
    ['the done command', true],
  ] as const)('RECEIVE-SNAPSHOT-1: a commit during %s gives a superseded receive; receive again packages the new tip', (_what, done) => {
    const p = project({});
    const command = committing(p, 'branch');
    config(p, done ? ['node -e "process.exit(0)"'] : [command]);
    if (done) setTask(p, { done_when: command });
    const tipA = p.tip();
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(p.tip()).not.toBe(tipA);
    expect(r.out + r.error).toContain('branch moved during receive, receive again');
    expect(r.code).not.toBe(0);
    // Nothing recorded on the task: still running, no review binding, no gate or done check, no package, no blocker.
    const t = p.find();
    expect(t.status).toBe('running');
    for (const field of ['review_sha', 'gate_check', 'done_check', 'review_package']) expect(t).not.toHaveProperty(field);
    expect(t.blocks ?? []).toEqual([]);

    // Receive again: the new tip is pinned, the command makes no commit now, and the package is that tip's.
    const r2 = p.run('receive', 'A');
    expect(r2.code).toBe(0);
    const t2 = p.find();
    expect(t2.status).toBe('review');
    expect(t2.review_sha).toBe(p.tip());
    expect((t2.gate_check as { tip: string }).tip).toBe(p.tip());
    expect(fs.readFileSync(path.join(p.scratch, 'rev-A', 'diff.patch'), 'utf8')).toContain('lib/C.ts');
  });

  /** A gate command that runs `body` (JS lines, with fs and path) the first time only; a marker file keeps it to once. */
  const once = (p: ReturnType<typeof project>, name: string, body: string[]): string => {
    const script = path.join(p.folder, `${name}.js`);
    const marker = path.join(p.folder, `${name}.done`).split(path.sep).join('/');
    fs.writeFileSync(
      script,
      [
        "const fs = require('fs');",
        "const path = require('path');",
        `if (!fs.existsSync(${JSON.stringify(marker)})) {`,
        `  fs.writeFileSync(${JSON.stringify(marker)}, 'x');`,
        ...body.map((l) => `  ${l}`),
        '}',
        'process.exit(0);',
      ].join('\n'),
    );
    return `node "${script.split(path.sep).join('/')}"`;
  };
  /** Nothing recorded on the task: still running, no review binding, no gate or done check, no package, no blocker. */
  const nothingRecorded = (p: ReturnType<typeof project>) => {
    const t = p.find();
    expect(t.status).toBe('running');
    for (const field of ['review_sha', 'gate_check', 'done_check', 'review_package']) expect(t).not.toHaveProperty(field);
    expect(t.blocks ?? []).toEqual([]);
  };

  it('RECEIVE-SNAPSHOT-1 (KS-S26): a report rewritten during the gate with its old mtime gives a superseded receive', () => {
    // Review security#2 L1: the pin compared only path and time; the size and the content hash now catch a rewrite that
    // keeps the mtime. Review gap#2 L1: the report swap in the receive flow, not only in the pure pin test.
    const p = project({});
    const file = path.join(p.scratch, 'A', 'track-result.md').split(path.sep).join('/');
    config(p, [
      once(p, 'swap-report', [
        `const st = fs.statSync(${JSON.stringify(file)});`,
        `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(`${RES}\n\n# Report B, written during the gate\n`)});`,
        `fs.utimesSync(${JSON.stringify(file)}, st.atime, st.mtime);`,
      ]),
    ]);
    p.report('A', REPORT);
    const before = fs.statSync(file).mtimeMs;
    const r = p.run('receive', 'A');
    expect(fs.statSync(file).mtimeMs).toBe(before);
    expect(r.code).not.toBe(0);
    expect(r.out + r.error).toContain('a new report came in during receive');
    nothingRecorded(p);
    // Receive again reads the new report, and the gate no longer changes it.
    const r2 = p.run('receive', 'A');
    expect(r2.code, r2.out + r2.error).toBe(0);
    expect(fs.readFileSync(path.join(p.scratch, 'rev-A', 'trackReport.md'), 'utf8')).toContain('Report B');
  });

  it("RECEIVE-SNAPSHOT-1 (KS-S26): the task's active attempt switching during the gate gives a superseded receive", () => {
    // Review gap#2 L1: the attempt switch in the receive flow, not only in the pure pin test.
    // The other process changes the task through the queue's own edit (cli/context.mjs, under the queue lock), as a
    // fill or resume in another session would; the gate's own environment is scrubbed, so the script names the queue.
    const p = project({});
    const slash = (x: string) => x.split(path.sep).join('/');
    const script = path.join(p.folder, 'switch-attempt.mjs');
    const marker = slash(path.join(p.folder, 'switch-attempt.done'));
    fs.writeFileSync(
      script,
      [
        "import fs from 'node:fs';",
        "import { pathToFileURL } from 'node:url';",
        `if (!fs.existsSync(${JSON.stringify(marker)})) {`,
        `  fs.writeFileSync(${JSON.stringify(marker)}, 'x');`,
        `  Object.assign(process.env, ${JSON.stringify({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo })});`,
        `  const { edit } = await import(pathToFileURL(${JSON.stringify(slash(path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'context.mjs')))}).href);`,
        "  edit((q) => { const t = q.tasks.find((x) => x.id === 'A'); t.attempts = [...(t.attempts || []), { id: 'att-switched', round: 9, state: 'running' }]; });",
        '}',
        'process.exit(0);',
      ].join('\n'),
    );
    config(p, [`node "${slash(script)}"`]);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).not.toBe(0);
    expect(r.out + r.error).toContain("the task's active attempt changed during receive");
    expect(r.out + r.error).toContain('now att-switched');
    nothingRecorded(p);
  });

  it('RECEIVE-SNAPSHOT-1 (KS-S26): no local base branch is a stop before anything is written, never the bare name', () => {
    // Review security#3 L1: without refs/heads/<base> the scope, the commit log and the merge base fell back to the bare
    // name, which a tag of that name wins. Now receive stops and says so.
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] } });
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk', maxFixRounds: 3, gates: { quick: ['node -e "process.exit(0)"'] } }));
    p.g(['tag', 'trunk', p.g(['rev-parse', 'refs/heads/develop'])]);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).not.toBe(0);
    expect(r.out + r.error).toContain('has no local branch (refs/heads/trunk)');
    nothingRecorded(p);
    expect(fs.existsSync(path.join(p.scratch, 'rev-A'))).toBe(false);
  });

  it('RECEIVE-SNAPSHOT-1: a base that moves during the gate leaves the package at the pinned base', () => {
    const p = project({});
    config(p, [committing(p, 'base')]);
    const forkPoint = p.g(['merge-base', 'develop', 'queue/A']);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(p.g(['rev-parse', 'develop'])).not.toBe(forkPoint);
    expect(r.code).toBe(0);
    const t = p.find();
    expect(t.review_sha).toBe(p.tip());
    expect(t.review_base).toBe(forkPoint);
    const diff = fs.readFileSync(path.join(p.scratch, 'rev-A', 'diff.patch'), 'utf8');
    expect(diff).toContain('lib/A.ts');
    expect(diff).not.toContain('lib/BASE.ts');
  });

  it('RECEIVE-SNAPSHOT-1 (review M1): a tag named like the base never becomes the pinned base; the secret scan still finds the key', () => {
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] }, secretScan: { atReceive: true } });
    // The built-in patterns, whatever is on PATH (the wiring is under test, not gitleaks' rules).
    (p.env as Record<string, string | undefined>).QUEUE_SECRET_SCANNER = 'builtin';
    const key = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), `export const token = '${key}';\n`);
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'key'], p.worktree);
    const keyCommit = p.tip();
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    p.g(['add', '--', 'lib/A.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'after the key'], p.worktree);
    const forkPoint = p.g(['merge-base', 'refs/heads/develop', 'queue/A']);
    // A tag named develop at the track's key commit: the bare name resolves to it before refs/heads/develop, so a base
    // pinned by the bare name would scan only the last commit and miss the key.
    p.g(['tag', 'develop', keyCommit]);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code, r.out + r.error).toBe(0);
    const t = p.find();
    expect(t.review_sha).toBe(p.tip());
    expect(t.review_base).toBe(forkPoint);
    expect(fs.readFileSync(path.join(p.scratch, 'rev-A', 'diff.patch'), 'utf8')).toContain('lib/OK.ts');
    expect(r.out).toMatch(/SECRET: .*lib\/OK\.ts:1 \(github-token\)/);
    expect(r.out).not.toContain(key);
    expect(((t.blocks ?? []) as { code: string; to?: string }[]).find((b) => !b.to)?.code).toBe('secret-found');
  });
});
