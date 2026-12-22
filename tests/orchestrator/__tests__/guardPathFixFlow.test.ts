// =============================================================
// guardPathFixFlow.test.ts: merge's done step (lib/wiringApply.js autoWireStep) on a real git repo after a --no-ff merge:
// a dead test path in .ravenseat/guards.json is applied and closed by itself in mode safe, and a path that is still
// there leaves the base and the item alone (GUARD-PATH-AUTO-1). Only the quick gate is faked. The classifier's cases are
// in lib/__tests__/guardPathFix.test.ts.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanEnv } from './helpers/runNode';

const WA = require('../../../plugin/scripts/orchestrator/lib/wiringApply.js');

const REG = '.ravenseat/guards.json';
const OLD = 'tests/guards/insp-53.test.mjs';
const PARENT = 'tests/guards/insp-46.test.mjs';
const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pathfix-'));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

/** A repo where track T-1 (deleting OLD or not) is merged into main, main having moved meanwhile. */
function merged({ deletes }: { deletes: boolean }) {
  const root = tmp();
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  const write = (f: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
  write(OLD, 'old\n');
  write(PARENT, 'parent\n');
  write(REG, `${JSON.stringify({ version: 1, guards: [{ id: 'G-41', command: `node --test ${OLD}`, status: 'active' }] }, null, 2)}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'queue/T-1');
  if (deletes) git('rm', '-q', OLD);
  write(PARENT, 'parent and old\n');
  git('commit', '-q', '-am', 'track');
  const trackTip = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  write('other.txt', 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main moved');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'queue/T-1');
  const full = `replace \`${OLD}\` with \`${PARENT}\``;
  const queue = { tasks: [{ id: 'T-1', status: 'review', wiring: [{ id: 'W1', file: REG, text: full, full, status: 'open' }] as Record<string, unknown>[] }] };
  const lines: string[] = [];
  const copyDir = path.join(tmp(), 'copy');
  const ctx = {
    id: 'T-1', trackTip, root, base: 'main', config: { autonomy: { transitions: 'safe' } }, folder: tmp(),
    copy: () => ({
      at: (sha: string) => {
        git('worktree', 'add', '-q', '--detach', copyDir, sha);
        return copyDir;
      },
      remove: () => git('worktree', 'remove', '--force', copyDir),
    }),
    read: () => queue,
    edit: (fn: (q: unknown) => unknown) => fn(queue),
    report: () => null,
    gate: () => ({ ok: true }),
    log: (l: string) => lines.push(l),
  };
  return { ctx, git, queue, lines, registry: () => fs.readFileSync(path.join(root, REG), 'utf8') };
}

describe('autoWireStep: a path fix in guards.json after a real merge', () => {
  it('the deleted path is swapped for its merged parent, the item closed and the owner told', () => {
    const { ctx, git, queue, lines, registry } = merged({ deletes: true });
    expect(WA.autoWireStep(ctx)).toMatchObject({ kind: 'applied', applied: ['W1'], closed: ['W1'] });
    expect(registry()).toContain(`"command": "node --test ${PARENT}"`);
    expect(git('status', '--porcelain')).toBe('');
    expect(queue.tasks[0].wiring[0]).toMatchObject({ status: 'done', commit: git('rev-parse', 'HEAD') });
    expect(lines.join('\n')).toContain(`auto-applied: path fix T-1 W1 (${REG} G-41 command: ${OLD} -> ${PARENT})`);
    expect(git('log', '-1', '--format=%B')).toMatch(/path fix[\s\S]*Queue: orchestrator/);
  });

  it('a path that still exists: the base and the item stay as they are, with the reason', () => {
    const { ctx, git, queue, lines, registry } = merged({ deletes: false });
    const before = git('rev-parse', 'HEAD');
    expect(WA.autoWireStep(ctx).kind).toBe('off');
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(registry()).toContain(OLD);
    expect(queue.tasks[0].wiring[0].status).toBe('open');
    expect(lines.join('\n')).toMatch(/W1: waits for the owner's yes/);
  });
});
