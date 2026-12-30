// TEST-PICK-GUARD-1: checks of this repo's own content that a small edit elsewhere breaks: one more line in a brief
// (docs/queue/briefs/) pushes another brief over the token cap, and a new branch in queue.mjs falls outside the picker's
// command map. The merge gate runs only the guard tests, so they are here and not in briefs.test.ts or testChanged.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandMap } from '../../scripts/test-changed.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const O = 'plugin/scripts/orchestrator';
const B = require(path.join(REPO, O, 'lib', 'briefs.js'));

// The briefs are local to our own checkout (git-ignored), so a clone, a worktree and CI have none to check.
const noBriefs = !fs.existsSync(path.join(REPO, 'docs', 'queue', 'briefs')) && 'no briefs in this checkout';

const task = (x = {}) => ({ id: 'T-1', title: 'A task', class: 'K', ...x });

/** The task gets exactly these briefs, none cut, within the cap. An unreadable brief is missing from the ids. */
function assertBriefs(fields, ids, fsLike = fs) {
  const s = B.forTask(task(fields), { root: REPO, fsLike });
  const why = JSON.stringify(fields);
  assert.deepEqual(s?.ids, ids, why);
  assert.deepEqual(s.cut, [], why);
  assert.ok(s.tokens <= B.MAX_TOKENS, `${why}: ${s.tokens} tokens, at most ${B.MAX_TOKENS}`);
}

test('S in this repo reaches a task with domain orchestrator that owns shellWrites.js, with P and R, none cut', { skip: noBriefs }, () => { // skip-ok: the briefs are local to our own checkout (git-ignored)
  assertBriefs({ domain: 'orchestrator', owned_files: [`${O}/lib/approval/shellWrites.js`] }, ['S', 'P', 'R']);
});

// BR-2: G (label gate), V (label visual) and S (domain guards, hooks, push) in this repo; each fits with R and P.
test('G, V and S in this repo are chosen by their field and fit the cap with R and P', { skip: noBriefs }, () => { // skip-ok: the briefs are local to our own checkout (git-ignored)
  assertBriefs({ labels: ['gate'] }, ['G', 'P', 'R']);
  assertBriefs({ labels: ['visual'] }, ['V', 'P', 'R']);
  for (const domain of ['guards', 'hooks', 'push']) assertBriefs({ domain }, ['S', 'P', 'R']);
  // A plain task gets none of them; the mission text never chooses one.
  assertBriefs({ domain: 'board', title: 'gate visual guards' }, ['P', 'R']);
});

test('red fixture: a brief that cannot be read fails the check', { skip: noBriefs }, () => { // skip-ok: the briefs are local to our own checkout (git-ignored)
  const locked = {
    ...fs,
    readFileSync: (p, ...rest) => {
      if (path.basename(String(p)) === 'P-project.md') throw new Error('locked');
      return fs.readFileSync(p, ...rest);
    },
  };
  assertBriefs({ domain: 'guards' }, ['S', 'R'], locked); // only P is gone, so the check below fails for that reason
  assert.throws(() => assertBriefs({ domain: 'guards' }, ['S', 'P', 'R'], locked), assert.AssertionError);
});

test('the dispatch block of the real queue.mjs maps every branch', () => {
  const text = fs.readFileSync(path.join(REPO, O, 'queue.mjs'), 'utf8');
  const { map, unmapped } = commandMap(text);
  // The one branch without a command word is the catch-all for a plugin's own command (PLUGIN-CMD-1: `command &&
  // command !== 'help'`): any word may reach it, so every file that names queue.mjs reaching it is right. Any other
  // unmapped branch fails here.
  assert.deepEqual([...unmapped], [`${O}/cli/pluginCommand.mjs`]);
  // merge also loads cli/pulseCheck.mjs: the JAM-9d stuck-sweep piggyback branch (merge --plan) comes before the
  // command branches since HOTFIX-1211, and it is a real dependency of the merge command.
  // cli/update.mjs too: UPGRADE-AUTO-1 runs setup --upgrade after the first merge that follows a plugin update.
  assert.deepEqual([...map.get('merge')].sort(), [`${O}/cli/merge.mjs`, `${O}/cli/pulseCheck.mjs`, `${O}/cli/update.mjs`]);
  assert.deepEqual([...map.get('wiring')], [`${O}/cli/wiring.mjs`]);
  // every import('./cli/x.mjs') in the file is in the map, or is the catch-all above
  const imported = new Set([...text.matchAll(/import\('\.\/(cli\/[\w-]+\.mjs)'\)/g)].map((m) => `${O}/${m[1]}`));
  const mapped = new Set([...map.values(), unmapped].flatMap((s) => [...s]));
  assert.deepEqual([...imported].filter((m) => !mapped.has(m)), []);
});
