// =============================================================
// limitWaitFill.test.ts: DOMAIN-CAP-REVIEW-1, one real fill. A slot is free, a ready task waits and only a limit stops
// it: fill says so in one line (cli/events.mjs roundHintLines, lib/logic/explain.js limitWaitLine). On 27.12 it printed only
// "Nothing can start now". The rules themselves are unit tests: lib/__tests__/reviewSlots.test.ts.
// =============================================================
import { expect, it } from 'vitest';
import fs from 'node:fs';

import { project, registerTempCleanup, task } from './helpers/queueAttemptProject';

registerTempCleanup();

it('acceptance 3: fill prints one line with the task, the limit and its number, and none for an uncommitted file', () => {
  const core = { domain: 'core' };
  const p = project([
    task('A', { ...core, status: 'running', started: new Date().toISOString() }),
    task('R1', { ...core, status: 'review' }),
    task('N1', { ...core, value: 9 }),
    task('N2', core),
    task('N3', { ...core, owned_files: ['README.md'] }),
  ]);
  const q = p.queue();
  fs.writeFileSync(p.file, JSON.stringify({ ...q, limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 1, maxDb: 6 } }));
  // Another session works in N3's file, so not only the limit stops it: it is not counted in the line.
  fs.appendFileSync(`${p.repo}/README.md`, 'changed\n');
  const f = p.run(['fill']);
  expect(f.code, f.error).toBe(0);
  expect(f.out).toContain('Nothing can start now');
  expect(f.out.split(/\r?\n/).filter((l) => l.includes('maxPerDomain'))).toEqual([
    'HELD BY A LIMIT N1: a slot is free, but 1 task(s) in the domain core run already (limit maxPerDomain 1). 1 more ready task(s) wait on a limit too.',
  ]);
}, 180_000);
