// =============================================================
// fullDeltaHint.test.ts: FULL-HINT (FR-50). At the start of `gates.mjs --full`, when only tests and docs changed since
// the newest full run on the first-parent line (lib/gateEvidence.js deltaPlan), one line names `ravenseat gates --delta`
// and the full run goes on. Locks: the line appears for a tests-only change, not for a code change, and never stops
// the run. Runs gates.mjs against a temporary repo and data folder; never the main repo or the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { copyRepo } from './fixtures/gitTemplate';

// Hermetic child env (hermeticEnv.test.ts): no inherited QUEUE_*, RAVENSEAT_* or GIT_*.
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ORCH = path.join(ROOT, 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const HINT = 'delta proves this: ravenseat gates --delta';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function main() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-fullhint-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() }).trim();
  copyRepo(repo, { branch: 'main', files: { 'README.md': 'start\n', 'src/a.js': 'module.exports = 1;\n' }, message: 'start' });
  const FULL = `node -e "process.exit(0)"`;
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', gates: { quick: [FULL], full: [FULL] } }));
  const env = cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
  });
  const full = () => runNode(path.join(ORCH, 'gates.mjs'), ['--full'], { env, cwd: repo });
  const commit = (file: string, text: string) => {
    const abs = path.join(repo, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', `change ${file}`]);
  };
  return { full, commit };
}

describe('FULL-HINT: gates --full names --delta when it would prove the tip', () => {
  it('a tests-only change since a green full run gets the line, and the full run still goes on green', () => {
    const p = main();
    const first = p.full();
    expect(first.code).toBe(0);
    expect(first.out).not.toContain(HINT); // no full run on an ancestor yet
    p.commit('src/a.test.js', 'test\n');
    const r = p.full();
    expect(r.out).toContain(HINT);
    expect(r.code).toBe(0);
    // The hint does not stop the run: the full gate itself ran and was recorded green after the line.
    expect(r.out.indexOf(HINT)).toBeLessThan(r.out.search(/GREEN|OK/));
  });

  it('a code change since the green full run gets no line', () => {
    const p = main();
    expect(p.full().code).toBe(0);
    p.commit('src/a.js', 'module.exports = 2;\n');
    const r = p.full();
    expect(r.code).toBe(0);
    expect(r.out).not.toContain(HINT);
  });
});
