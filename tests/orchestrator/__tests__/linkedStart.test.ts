// =============================================================
// linkedStart.test.ts: the scripts as real processes, where only a real start shows the fault.
//
// Locks: (1) LINK-GUARDS-2: a script started through a folder link (macOS /var is /private/var, a junction on Windows)
// does its work; before lib/projectRoot.js startedAs it exited 0 and did nothing, which for a gate is a false green;
// (2) importing the same scripts starts nothing; (3) PROJ-DIR-1: through the real entry (ravenseat.mjs) the note about
// RAVENSEAT_PROJECT_DIR is on stderr, once, and stdout stays valid JSON. The rules of the note are unit tested in
// lib/__tests__/projectDirNote.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startedAs } from '../../../plugin/scripts/orchestrator/lib/projectRoot';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnvNoGit, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const REPO = path.resolve(__dirname, '..', '..', '..');
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-linked-')));
const link = path.join(base, 'repo-link');
const empty = path.join(base, 'empty'); // no queue and no config: the default push mode, so nothing is ever pushed

beforeAll(() => {
  fs.mkdirSync(path.join(empty, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(empty, 'plans', 'friction-log.md'), '| FR-1 | 01.01.2026 | a row that waits | open |\n');
  fs.symlinkSync(REPO, link, process.platform === 'win32' ? 'junction' : 'dir');
});
// The link goes first, so removing `base` never reaches the real repo.
afterAll(() => {
  fs.unlinkSync(link);
  fs.rmSync(base, { recursive: true, force: true });
});

const env = () => cleanEnvNoGit({ QUEUE_ROOT: empty, QUEUE_FOLDER: empty, QUEUE_GIT: empty, RAVENSEAT_TEST_RUNS: 'off' });
const CLI = 'plugin/scripts/orchestrator/cli';

// Each script gets a harmless call with an answer of its own; one that misses its start guard exits 0 and says nothing.
const SCRIPTS: [string, string[], number, RegExp][] = [
  [`${CLI}/archive.mjs`, ['archive', '--dry-run'], 1, /No queue yet/],
  [`${CLI}/autoPush.mjs`, ['--run'], 0, /push\.mode is not per-merge, so nothing was pushed/],
  ['scripts/test-phases.mjs', ['--files'], 2, /^$/],
  ['scripts/precheck-guards.mjs', [], 0, /repo guards green/],
  ['scripts/test-changed.mjs', ['--no-such-option'], 2, /test-changed|test:changed/],
  ['scripts/checks-doc-table.mjs', ['--check'], 0, /matches the card files/],
  ['scripts/ci-docs-only.mjs', ['--root', empty], 0, /skip=false/],
  ['scripts/ci-shard-coverage.mjs', [], 2, /--reports <dir>/],
  ['scripts/e2e-growth.mjs', ['--root', empty], 0, /E2E-GROWTH/],
  ['scripts/friction-open.mjs', ['--root', empty], 0, /FRICTION NO TASK: FR-1 /],
  ['scripts/gen-config-docs.mjs', ['--no-such-option'], 1, /unknown argument/],
  ['scripts/red-team-run.mjs', ['no-such-mode'], 1, /red-team-run/],
  ['scripts/shard-times.mjs', [], 2, /--reports <dir>/],
  ['scripts/suite-metric.mjs', ['--no-such-option'], 2, /suite-metric/],
  ['scripts/test-runs.mjs', [], 2, /--propose-slow/],
];

describe('LINK-GUARDS-2: a script started through a folder link', () => {
  it.each(SCRIPTS)('%s does its work', (script, args, code, says) => {
    const r = runNode(path.join(link, script), args, { cwd: empty, env: env() });
    expect({ code: r.code, out: r.out }).toEqual({ code, out: expect.stringMatching(says) });
  }, 100_000);

  it('importing them starts nothing, also with --run on the command line', () => {
    const importer = path.join(base, 'importer.mjs');
    const urls = SCRIPTS.map(([s]) => pathToFileURL(path.join(REPO, s)).href);
    fs.writeFileSync(importer, `for (const u of ${JSON.stringify(urls)}) await import(u);\nconsole.log('imported');\n`);
    const r = runNode(importer, ['--run'], { cwd: empty, env: env() });
    expect({ code: r.code, out: r.out.trim() }).toEqual({ code: 0, out: 'imported' });
  }, 100_000);

  it('a path that cannot be resolved is compared as it is written, as before', () => {
    const gone = path.join(base, 'gone', 'x.mjs');
    expect(startedAs(pathToFileURL(gone).href, gone)).toBe(true);
    expect(startedAs(pathToFileURL(gone).href, path.join(base, 'gone', 'y.mjs'))).toBe(false);
    expect(startedAs(pathToFileURL(gone).href, '')).toBe(false);
  });
});

describe('PROJ-DIR-1: the note through the real entry', () => {
  it('--json: one note on stderr that names both folders, and stdout is JSON; none without the variable', () => {
    const used = path.join(base, 'used');
    const other = path.join(base, 'other');
    copyRepo(used);
    copyRepo(other);
    const data = path.join(used, 'data');
    fs.mkdirSync(data, { recursive: true });
    seedQueue(data);
    const archive = (set: Record<string, string>) =>
      runNode(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs'), ['archive', '--dry-run', '--json'], {
        cwd: used,
        env: cleanEnvNoGit({ QUEUE_FOLDER: data, ...set }),
      });
    const plain = archive({});
    expect(plain.stderr).toBe('');
    const r = archive({ RAVENSEAT_PROJECT_DIR: other });
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true });
    expect(r.stdout).toBe(plain.stdout);
    const lines = r.stderr.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^NOTE: /);
    expect(lines[0]).toContain(used);
    expect(lines[0]).toContain(other);
  }, 100_000);
});
