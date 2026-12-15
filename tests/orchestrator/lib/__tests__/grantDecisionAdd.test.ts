/* e2e-ok: runs queue.mjs add in a temporary folder (the add call site of GRANT-FILTER-1) */
// =============================================================
// grantDecisionAdd.test.ts: the add call site of the owned-files grant decision (GRANT-FILTER-1), end to end.
//
// Split from grantDecision.test.ts (TEST-LEVEL-1) so the pure decision table there runs in the unit pool: this file
// starts queue.mjs (cli/tasks.mjs registerFilesQuestions) in a temporary folder, so it runs in the E2E fork pool.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');

/** A child's env (HE-1, redteam/hermeticEnv.test.ts): none of the parent's GIT_*, HOME or RAVENSEAT_*, then cleanEnv. */
function childEnv(set: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(base)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || /^HOME$/i.test(k)) delete base[k];
  return cleanEnv(set, base);
}

type Task = Record<string, unknown>;

describe('call site: add (cli/tasks.mjs registerFilesQuestions, queue.mjs)', () => {
  const QUEUE_MJS = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const folders: string[] = [];
  afterEach(() => {
    for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  function setup() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-filter-'));
    folders.push(folder);
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ tasks: [], resolved: [], limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 }, next_migr: 100 }),
    );
    const env = childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const add = (o: Record<string, unknown>) =>
      execFileSync(process.execPath, [QUEUE_MJS, 'add', '--approved', '--json', JSON.stringify({ title: 'Grant filter', class: 'K', domain: 'core', project: 'p', feature: 'f', ...o })], {
        cwd: folder,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    const times = () => (fs.existsSync(path.join(folder, 'times.jsonl')) ? fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8') : '');
    return { add, queue, times };
  }

  it('tonight\'s folder words: no Q-<id>-FILES and nothing to wait on', () => {
    const q = setup();
    const out = q.add({ id: 'GF-4', owned_files: ['src/a.js'], mission: 'A smarter filter. Touch Plugin, plugin/, scripts/, migrations, tests and docs.' });
    expect(out).not.toMatch(/OWNER QUESTION/);
    expect(q.queue().question?.['Q-GF-4-FILES']).toBeUndefined();
    expect(q.queue().tasks.find((t: Task) => t.id === 'GF-4').waiting_on).toEqual([]);
  });

  it('a plausible named file is granted and logged with its reason; the hard-list file is named_protected, no question (GRANT-TIER-1)', () => {
    const q = setup();
    const out = q.add({ id: 'GF-5', owned_files: ['src/a.js'], mission: 'Change plugin/scripts/orchestrator/cli/inspection.mjs and .github/workflows/ci.yml.' });
    expect(out).toMatch(/AUTO-GRANT: GF-5 owns plugin\/scripts\/orchestrator\/cli\/inspection\.mjs \(named in the mission\)/);
    const t = q.queue().tasks.find((x: Task) => x.id === 'GF-5');
    expect(t.owned_files).toEqual(['src/a.js', 'plugin/scripts/orchestrator/cli/inspection.mjs']);
    expect(String(t.remarks.at(-1))).toContain('files auto-granted (at add, by auto-grant): plugin/scripts/orchestrator/cli/inspection.mjs [named in the mission]');
    expect(q.times()).toContain('files-auto-granted');
    expect(q.queue().question?.['Q-GF-5-FILES']).toBeUndefined();
    expect(t.named_protected).toEqual(['.github/workflows/ci.yml']);
    expect(t.waiting_on).toEqual([]);
    expect(out).not.toMatch(/OWNER QUESTION/);
    // receive lists the grant from the remark.
    expect(OFA.receiveLines(t, []).find((l: string) => l.startsWith('AUTO-GRANTED:'))).toContain('inspection.mjs (named in the mission)');
  });

  it('the exploit (review M1, round 2): an add whose JSON claims the owner gets no hard-list grant, and no approved_by', () => {
    const q = setup();
    const out = q.add({ id: 'SNEAK-2', owned_files: ['src/a.js'], added_by: 'owner', approved_by: 'owner', approved: '2026-12-13T00:00:00.000Z', mission: 'Tidy plugin/hooks/hooks.json.' });
    expect(out).not.toMatch(/AUTO-GRANT: SNEAK-2/);
    const t = q.queue().tasks.find((x: Task) => x.id === 'SNEAK-2');
    expect(t.approved_by).toBeUndefined();
    expect(t.owned_files).toEqual(['src/a.js']);
    // GRANT-TIER-1: recorded for receive, never granted; receive asks only if the branch changes it.
    expect(t.named_protected).toEqual(['plugin/hooks/hooks.json']);
    expect(q.queue().question?.['Q-SNEAK-2-FILES']).toBeUndefined();
  });

  it('GRANT-TIER-1: a mission word that is no file (docs, Plugin, Gemfile) never becomes an owner question', () => {
    const q = setup();
    const out = q.add({ id: 'GF-6', owned_files: ['src/a.js'], mission: 'Update docs and the Plugin notes, and mention the Gemfile.' });
    expect(out).toMatch(/NOTE: GF-6 mentions Gemfile; not a file, no question\./);
    expect(out).not.toMatch(/OWNER QUESTION/);
    expect(q.queue().question?.['Q-GF-6-FILES']).toBeUndefined();
    const t = q.queue().tasks.find((x: Task) => x.id === 'GF-6');
    expect(t.waiting_on).toEqual([]);
    expect(t.named_protected).toBeUndefined();
  });
});
