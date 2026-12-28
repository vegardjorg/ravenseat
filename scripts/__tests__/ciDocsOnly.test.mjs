// CI-DOCS-1: when a CI run may skip the heavy jobs because only text changed (scripts/ci-docs-only.mjs), that ci.yml
// uses the answer, and that the workflow Ravenseat suggests to users is cheap too. The real entry with real git:
// ciShardCoverage.test.mjs.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decide, greenCommits } from '../ci-docs-only.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const TIP = 'f'.repeat(40);
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const run = (sha, over = {}) => ({ event: 'push', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: sha, ...over });
const runs = (...list) => ({ workflow_runs: list });
const row = (file, status = 'M') => `:100644 100644 1111111 2222222 ${status}\t${file}\n`;
/** A git that knows the ancestors of the tip and the change since each of them; null is a failed call. */
const fakeGit = (changes) => (args) => {
  if (args[0] === 'merge-base') return args[2] in changes ? '' : null;
  if (args.includes('--raw')) return changes[args.at(-2)];
  return null;
};

describe('the text-only decision', () => {
  it('a README-only change after a green commit skips the heavy jobs and names the base', () => {
    expect(decide({ runs: runs(run(A)), tip: TIP, git: fakeGit({ [A]: row('README.md') }) })).toMatchObject({ skip: true, base: A });
  });

  it.each([
    ['a code file', row('README.md') + row('plugin/scripts/orchestrator/queue.mjs')],
    ['a test file', row('README.md') + row('tests/x.test.ts')],
    ['an md file that is not a plain doc', row('plugin/docs/guide.md')],
    ['a deleted README', row('README.md', 'D')],
    ['no changed file', ''],
    ['a diff git cannot give', null],
  ])('%s runs everything', (_what, change) => {
    expect(decide({ runs: runs(run(A)), tip: TIP, git: fakeGit({ [A]: change }) })).toMatchObject({ skip: false, base: '' });
  });

  it.each([
    ['no run list', null],
    ['an empty list', runs()],
    ['an error answer', { message: 'Not Found' }],
    ['a green commit that is not an ancestor', runs(run(B))],
  ])('%s: no green commit is found, so everything runs', (_what, list) => {
    const d = decide({ runs: list, tip: TIP, git: fakeGit({ [A]: row('README.md') }) });
    expect(d).toMatchObject({ skip: false, base: '' });
    expect(d.why).toMatch(/no earlier commit with a green push run/);
  });

  it('a tip that is no full sha runs everything', () => {
    expect(decide({ runs: runs(run(A)), tip: 'main', git: fakeGit({ [A]: row('README.md') }) }).skip).toBe(false);
  });

  it('takes the newest green ancestor', () => {
    const git = fakeGit({ [A]: row('src/a.js'), [B]: row('README.md') });
    expect(decide({ runs: runs(run(TIP.replace(/f/g, 'c')), run(B), run(A)), tip: TIP, git }).base).toBe(B);
  });

  it('counts only completed green push runs on main or batch/', () => {
    const no = [{ conclusion: 'failure' }, { conclusion: 'cancelled' }, { status: 'in_progress' }, { event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_branch: 'x/batch/1' }, { head_branch: null }];
    expect(greenCommits(runs(...no.map((o) => run(A, o)), run(B, { head_branch: 'batch/28.12-1' }), run(B)))).toEqual([B]);
  });
});

describe('ci.yml uses the decision', () => {
  const yml = read('.github/workflows/ci.yml');
  const job = (name) => yml.split(new RegExp(`^  ${name}:\\n`, 'm'))[1].split(/^ {2}[\w-]+:\n/m)[0];

  it('dedupe asks the script with the whole history, and a step that fails gives no answer', () => {
    const d = job('dedupe');
    expect(d).toContain('node scripts/ci-docs-only.mjs --runs "$RUNNER_TEMP/runs.json" --tip "$SHA" >> "$GITHUB_OUTPUT"');
    expect(d).toContain("skip: ${{ steps.look.outputs.skip == 'true' || steps.docs.outputs.skip == 'true' }}");
    expect(d).toMatch(/fetch-depth: 0/);
    expect(d.match(/continue-on-error: true/g)).toHaveLength(2);
    // A job with its own permissions has only those: the checkout needs contents.
    expect(d).toMatch(/permissions:\n {6}actions: read\n {6}contents: read\n/);
  });

  it('the heavy jobs follow skip, lint always runs, and docs-tests runs the tests that read the text', () => {
    for (const name of ['redteam', 'test', 'test-windows']) expect(job(name), name).toContain("if: needs.dedupe.outputs.skip != 'true'");
    expect(job('lint')).not.toMatch(/^ {4}(if|needs):/m);
    expect(job('docs-tests')).toContain("if: needs.dedupe.outputs.docs-base != ''");
    expect(job('docs-tests')).toContain('node scripts/test-changed.mjs "$BASE"');
  });

  it('ci-ok is red when docs-tests should have run and is not green', () => {
    expect(job('ci-ok')).toContain('if [ -n "$DOCS_BASE" ] && [ "$DOCS" != "success" ]; then echo "docs-tests is $DOCS"; exit 1; fi');
  });
});

describe('the workflow Ravenseat writes or suggests', () => {
  const { workflowCost } = require('../../plugin/scripts/orchestrator/lib/pushBatch.js');
  const { taskFor } = require('../../plugin/scripts/orchestrator/lib/kickstart.js');

  it('the template cancels replaced runs and skips text-only pushes, and says what a required check needs', () => {
    const yml = read('plugin/templates/ci-github.yml');
    expect(workflowCost(yml)).toEqual({ push: true, concurrency: true, pathFilter: true });
    expect(yml.split(/^ {2}push:\n/m)[1].split(/^ {2}pull_request:/m)[0]).toMatch(/^ {4}paths-ignore: \['\*\*\/\*\.md', 'docs\/\*\*'\]$/m);
    expect(yml).toMatch(/a required check that never starts/);
  });

  it.each([
    ['kickstart', () => taskFor('ci', {}).mission],
    ['the checks catalog', () => read('plugin/scripts/orchestrator/checks-catalog/suggestions/ci-on-push.md')],
  ])('%s asks for both, and warns about required checks', (_what, text) => {
    const t = text().replace(/\s+/g, ' ');
    expect(t).toContain('`cancel-in-progress: true`');
    expect(t).toMatch(/text-only pushes.{0,10}`paths-ignore` under `on\.push`/);
    expect(t).toMatch(/under `on\.pull_request` when the check is required for merges/);
  });
});
