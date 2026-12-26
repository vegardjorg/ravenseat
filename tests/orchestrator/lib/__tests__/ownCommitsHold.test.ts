// =============================================================
// ownCommitsHold.test.ts: what push-check says about own commits in push mode per-merge (general-RV62).
//
// Locks: an own commit below a gated merge goes out with it and is no block; one on top is, with the text of the push
// itself (never "ask the owner first", nobody is asked in that mode). The rule is lib/autoPush.js heldExternal; its other
// cases are in autoPush.test.ts.
// /* e2e-ok: one smoke run of push-check.mjs in a temporary repo with a local bare remote (exit code and text together) */
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-own-commits-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));

describe('own commits in mode per-merge', () => {
  it('a newer merge without a green under it holds the own commit between them, and says no-green', () => {
    const commits = [
      { sha: 'm3', source: 'queue' },
      { sha: 'own2', source: 'external' },
      { sha: 'm2', source: 'queue' },
    ];
    const green = { tip: 'm2', status: 'green' };
    expect(AP.heldExternal(commits, { current: green, history: [green] })).toEqual({ held: 1, why: 'no-green' });
  });

  it('the block text is the one of the push; the other modes keep theirs', () => {
    const text = (mode: string, externalWhy: string | null = null) => PB.blockedTexts({ external: 1, externalWhy, mode });
    expect(text('per-merge', 'on-top')).toEqual([AP.externalText(1, 'on-top')]);
    expect(text('per-merge')).toEqual(['1 commit not from the queue: push by hand']);
    expect(text('threshold')).toEqual(['1 external commit(s): ask the owner first']);
    expect(text('owner')).toEqual([]);
  });

  // e2e-ok: the count, the exit code and the text come together only in the script.
  it('push-check: held on top of the last gated merge, free once a green merge is above it', () => {
    const repo = path.join(root, 'work');
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    copyRepoWithOrigin(repo, path.join(root, 'remote.git'), { branch: 'main', gitConfig: { 'user.name': 'queue-test', 'user.email': 'queue-test@example.invalid' } });
    seedQueue(data, { projects: {} });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(
      configFile,
      JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', gates: { quick: ['node --version'] }, push: { mode: 'per-merge', controlsWarning: false } }),
    );
    const env = cleanEnvNoGit({ QUEUE_ROOT: repo, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(data, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(root, 'transcripts') });
    const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
    const pushCheck = () => {
      const r = spawnSync(process.execPath, [path.join(ORCH, 'push-check.mjs')], { encoding: 'utf8', env, cwd: repo, windowsHide: true });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };

    g('commit', '-q', '--allow-empty', '-m', 'docs: my own note');
    const held = pushCheck();
    expect(held.out).toContain(AP.externalText(1, 'on-top'));
    expect(held.out).toContain('1 of them hold the push');
    expect(held.out).not.toMatch(/ask the owner/i);
    expect(held.code).toBe(2);

    g('checkout', '-q', '-b', 'queue/A');
    g('commit', '-q', '--allow-empty', '-m', 'feat: A');
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', '--no-edit', 'queue/A');
    const green = { tip: g('rev-parse', 'main'), branch: 'main', status: 'green', at: new Date().toISOString() };
    fs.writeFileSync(path.join(data, 'base-health.json'), JSON.stringify({ current: green, history: [green] }));
    const free = pushCheck();
    expect(free.out).toContain('they go out with it');
    expect(free.out).not.toMatch(/not from the queue|ask the owner/i);
    expect(free.code, free.out).toBe(0);
  }, 120_000);
});
