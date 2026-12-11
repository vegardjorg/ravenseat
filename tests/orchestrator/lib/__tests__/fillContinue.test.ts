// =============================================================
// fillContinue.test.ts: `ravenseat fill` gives a continue start to a branch with commits, and staggers many starts
// (cli/run.mjs continueExistingBranches and staggeredStartLines, FILL-CONT).
//
// Why (stall log 09.12 18:27): fill gave AM-1 a fresh start although queue/AM-1 had a commit; a fresh prepare-track runs
// `git checkout -B <branch> <base>` and drops that work. And when 9 agents started in one turn, Claude Code refused one
// isolation worktree. So: a branch ahead of the base gets `prepare-track ... --continue` in its prompt and a CONTINUE
// line; more than 4 starts are printed in groups of 4. Runs the real fill against a temporary repo and queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => temporary.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const task = (id: string) => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
});

function setup(ids: string[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-fillcont-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  const limits = { maxConcurrent: 9, maxDPlus: 2, maxPerDomain: 9, maxDb: 6, minFreeMemoryPct: null };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: ids.map(task), limits, resolved: [], next_migr: 100 }));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: null } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const scratch = path.join(folder, 'scratch');
  const fill = () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'fill', '--scratchpad', scratch], {
      encoding: 'utf8',
      env: childEnv({
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: folder,
        QUEUE_GIT: repo,
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
        QUEUE_LOAD: 'free=90',
        QUEUE_LOAD_ADAPTIVE: 'off',
      }),
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const prompt = (id: string) => fs.readFileSync(path.join(scratch, `prompt-${id}.md`), 'utf8');
  return { g, repo, fill, prompt };
}

describe('fill: continue start and staggered starts (FILL-CONT)', () => {
  it('a branch with a commit ahead of the base gets --continue and a CONTINUE line; a fresh task does not', () => {
    const p = setup(['A', 'B']);
    p.g(['branch', 'queue/A']);
    p.g(['switch', '-q', 'queue/A']);
    fs.writeFileSync(path.join(p.repo, 'a.txt'), 'work\n');
    p.g(['add', '--', 'a.txt']);
    p.g(['commit', '-q', '-m', 'A: earlier work']);
    p.g(['switch', '-q', 'main']);
    const f = p.fill();
    expect(f.error).toBe('');
    expect(f.code).toBe(0);
    expect(f.out).toMatch(/CONTINUE A: queue\/A has 1 commit\(s\) ahead of main/);
    expect(f.out).not.toMatch(/CONTINUE B/);
    expect(f.out).not.toMatch(/WARNING: could not add --continue/);
    expect(p.prompt('A')).toMatch(/prepare-track A --branch queue\/A --continue/);
    expect(p.prompt('B')).not.toMatch(/--continue/);
    // Two starts: one same-turn block, no STAGGER line.
    expect(f.out).not.toMatch(/STAGGER/);
    expect(f.out.match(/Start these in the SAME turn:/g)).toHaveLength(1);
  }, 180_000);

  it('more than 4 starts are printed in groups of 4: these 4 now, the next after the first are running', () => {
    const p = setup(['A', 'B', 'C', 'D', 'E', 'F']);
    const f = p.fill();
    expect(f.error).toBe('');
    expect(f.code).toBe(0);
    expect(f.out).toMatch(/STAGGER: 6 agent starts in 2 groups: start these 4 now, the next 2 after the first are running/);
    expect(f.out).toMatch(/Group 2 of 2: start these 2 after group 1 is running\./);
    expect(f.out.match(/Start these in the SAME turn:/g)).toHaveLength(2);
    const lines = f.out.split(/\r?\n/);
    const g1 = lines.findIndex((l) => l.startsWith('STAGGER:'));
    const g2 = lines.findIndex((l) => l.startsWith('Group 2 of 2'));
    // The agent lines of each group (the track lines above STAGGER name the agent too, so they are left out).
    const agentLines = (from: number, to: number) => lines.slice(from, to).filter((l) => /^\s+subagent_type=/.test(l)).length;
    expect(agentLines(g1, g2)).toBe(4);
    expect(agentLines(g2, lines.length)).toBe(2);
  }, 180_000);
});
