// =============================================================
// xreviewFlow.test.ts: `ravenseat xreview pack|import|list|judge` through the real CLI (cli/xreview.mjs, XR-1).
//
// Locks: (1) pack writes one neutral package bound to the branch tip, without the private file and with the secret
// masked, and records it on the task; (2) import reads the answer, refuses a file with a half row and writes nothing,
// and otherwise appends review:external:<name> rows with stage review and the package's sha; without a package it
// refuses; (3) list shows the runs and the verdicts, judge records a verdict; (4) the fix-round file holds plain
// file:line findings, never the source; (5) pack, import and judge refuse inside a track worktree.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT). Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
// A made-up value in a provider's key format, built at run time so no key-shaped text sits in the repo.
const FAKE_KEY = ['ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('');
const NAME = ['side', 'check'].join('-');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

/** A project with task A-1 in review: its branch adds src/a.ts (with a key) and notes/plan.md (a private path). */
function setup() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-xreview-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'develop');
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g('add', '--', 'README.md');
  g('commit', '-q', '-m', 'start');
  g('checkout', '-q', '-b', 'queue/A-1');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.mkdirSync(path.join(repo, 'notes'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), `export const k = '${FAKE_KEY}';\n`);
  fs.writeFileSync(path.join(repo, 'notes', 'plan.md'), 'private plan text\n');
  g('add', '--', 'src/a.ts', 'notes/plan.md');
  g('commit', '-q', '-m', 'the change');
  const tip = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'develop');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(path.join(scratch, 'A-1'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'A-1', 'track-result.md'), 'RESULT status=DONE\nThe save path checks its result now.\n');
  const t = {
    id: 'A-1', title: 'Task A-1', domain: 'dom-a', class: 'K', mission: 'The mission.', value: 6, content_min: 100,
    status: 'review', depends_on: [], waiting_on: [], owned_files: ['src/a.ts'], branch: 'queue/A-1', scratchpad: scratch,
    acceptance: ['the save result is checked'], done_when: 'npm test',
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [t] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', privatePaths: ['notes/'] }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const runIn = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const run = (...args: string[]) => runIn(folder, ...args);
  const logFile = path.join(folder, 'findings.jsonl');
  const rows = () =>
    fs.existsSync(logFile)
      ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const task = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks[0];
  return { run, runIn, rows, task, folder, tip };
}

const answer = (rows: Record<string, unknown>[]) => rows.map((r) => JSON.stringify(r)).join('\n');
const good = { severity: 'M', class: 'unchecked-error', file: 'src/a.ts', line: 1, summary: 'the result is ignored', fix_hint: 'check it', catchable_by: 'test' };

describe('xreview pack', () => {
  it('writes one neutral package bound to the tip, without private files and with secrets masked', () => {
    const p = setup();
    const out = path.join(p.folder, 'out');
    const r = p.run('xreview', 'pack', 'A-1', '--out', out);
    expect(r.code, r.error + r.out).toBe(0);
    const files = fs.readdirSync(out);
    expect(files).toEqual([`A-1-${p.tip.slice(0, 12)}.md`]);
    const text = fs.readFileSync(path.join(out, files[0]), 'utf8');
    expect(text).toContain(p.tip);
    expect(text).toContain('src/a.ts');
    expect(text).toContain('the save result is checked');
    expect(text).toContain('The save path checks its result now.');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain('notes/plan.md');
    expect(text).not.toMatch(/reviewer|ravenseat|claude|external review/i);
    expect(p.task().xreview.packs).toMatchObject([{ sha: p.tip }]);
  });
});

describe('xreview import', () => {
  it('refuses without a package, refuses a half row and writes nothing, then appends whole rows', () => {
    const p = setup();
    const file = path.join(p.folder, 'answer.jsonl');
    fs.writeFileSync(file, answer([good]));
    const none = p.run('xreview', 'import', 'A-1', '--source', NAME, file);
    expect(none.code).not.toBe(0);
    expect(none.out + none.error).toMatch(/xreview pack A-1/);
    expect(p.run('xreview', 'pack', 'A-1', '--out', path.join(p.folder, 'out')).code).toBe(0);
    fs.writeFileSync(file, answer([good, { ...good, severity: undefined }]));
    const bad = p.run('xreview', 'import', 'A-1', '--source', NAME, file);
    expect(bad.code).not.toBe(0);
    expect(bad.out + bad.error).toMatch(/line 2: .*severity/);
    expect(p.rows()).toEqual([]);
    fs.writeFileSync(file, answer([good, { ...good, severity: 'L', summary: 'a second one', catchable_by: 'lint' }]));
    const ok = p.run('xreview', 'import', 'A-1', '--source', NAME, file);
    expect(ok.code, ok.error + ok.out).toBe(0);
    expect(p.rows()).toMatchObject([
      { id: 'F-1', caught_by: `review:external:${NAME}`, stage: 'review', commit: p.tip, task: 'A-1', severity: 'M' },
      { id: 'F-2', severity: 'L' },
    ]);
    // The task records the run without the source name (the name stays in the owner's finding log).
    const imp = p.task().xreview.imports;
    expect(imp).toMatchObject([{ sha: p.tip, ids: ['F-1', 'F-2'] }]);
    expect(JSON.stringify(p.task())).not.toContain(NAME);
  });
});

describe('xreview list and judge', () => {
  it('lists the runs with counts and verdicts; judge records one; the fix file has no source', () => {
    const p = setup();
    expect(p.run('xreview', 'pack', 'A-1', '--out', path.join(p.folder, 'out')).code).toBe(0);
    const file = path.join(p.folder, 'answer.jsonl');
    fs.writeFileSync(file, answer([good, { ...good, severity: 'H', summary: 'an access check is missing', line: 2 }]));
    expect(p.run('xreview', 'import', 'A-1', '--source', NAME, file).code).toBe(0);
    const j = p.run('xreview', 'judge', 'F-1', 'false-positive');
    expect(j.code, j.error + j.out).toBe(0);
    expect(p.run('xreview', 'judge', 'F-1', 'maybe').code).not.toBe(0);
    expect(p.run('xreview', 'judge', 'F-9', 'accepted').code).not.toBe(0);
    const list = p.run('xreview', 'list', 'A-1', '--json');
    expect(list.code, list.error).toBe(0);
    const data = JSON.parse(list.out);
    expect(data).toMatchObject([
      {
        task: 'A-1',
        packs: [{ sha: p.tip }],
        imports: [{ sha: p.tip, source: NAME, severity: { H: 1, M: 1, L: 0 } }],
        findings: [
          { id: 'F-1', verdict: 'false-positive' },
          { id: 'F-2', verdict: null },
        ],
      },
    ]);
    const text = p.run('xreview', 'list');
    expect(text.out).toContain('A-1');
    expect(text.out).toContain(NAME);
    // The fix-round file: plain file:line findings, the rejected one left out, no source anywhere.
    const fix = path.join(p.folder, 'fix.md');
    const f = p.run('xreview', 'list', 'A-1', '--fix-file', fix);
    expect(f.code, f.error + f.out).toBe(0);
    const body = fs.readFileSync(fix, 'utf8');
    expect(body).toContain('src/a.ts:2 an access check is missing');
    expect(body).not.toContain('the result is ignored');
    expect(body).not.toMatch(new RegExp(`${NAME}|external|F-\\d`));
  });
});

describe('statistics per source (item 3)', () => {
  it('list --sources shows counts, verdicts and hand-entered cost; the name stays out of what agents read', () => {
    const p = setup();
    expect(p.run('xreview', 'pack', 'A-1', '--out', path.join(p.folder, 'out')).code).toBe(0);
    const file = path.join(p.folder, 'answer.jsonl');
    fs.writeFileSync(file, answer([good, { ...good, file: 'src/b.ts', summary: 'another one' }]));
    expect(p.run('xreview', 'import', 'A-1', '--source', NAME, file).code).toBe(0);
    expect(p.run('xreview', 'judge', 'F-2', 'false-positive').code).toBe(0);
    const c = p.run('xreview', 'cost', NAME, '--minutes', '25', '--usd', '1.20');
    expect(c.code, c.error + c.out).toBe(0);
    expect(p.run('xreview', 'cost', NAME, '--minutes', 'lots').code).not.toBe(0);
    expect(p.run('xreview', 'cost', 'Bad Name', '--minutes', '5').code).not.toBe(0);
    const j = p.run('xreview', 'list', '--sources', '--json');
    expect(j.code, j.error).toBe(0);
    expect(JSON.parse(j.out)).toMatchObject([{ source: NAME, hm: 2, unique: 1, overlap: 0, falsePositive: 1, minutes: 25, usd: 1.2 }]);
    const text = p.run('xreview', 'list', '--sources');
    expect(text.out).toContain(NAME);
    expect(text.out).toMatch(/25 min/);
    // What an agent reads: the queue (task records, missions) and the fix-round file never hold the source name.
    expect(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).not.toContain(NAME);
    const fix = path.join(p.folder, 'fix.md');
    expect(p.run('xreview', 'list', 'A-1', '--fix-file', fix).code).toBe(0);
    expect(fs.readFileSync(fix, 'utf8')).not.toContain(NAME);
  });
});

describe('inside a track worktree', () => {
  it('pack, import, judge and cost refuse; list still reads', () => {
    const p = setup();
    const tree = path.join(p.folder, 'tree');
    fs.mkdirSync(tree);
    const g = (...args: string[]) => execFileSync('git', ['-C', tree, ...ID, ...args], { stdio: 'pipe' });
    g('init', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    for (const args of [['pack', 'A-1'], ['import', 'A-1', '--source', NAME, 'x.jsonl'], ['judge', 'F-1', 'accepted'], ['cost', NAME, '--minutes', '5']]) {
      const r = p.runIn(tree, 'xreview', ...args);
      expect(r.code).not.toBe(0);
      expect(r.out + r.error).toMatch(/track worktree/);
    }
    expect(p.runIn(tree, 'xreview', 'list').code).toBe(0);
  });
});
