// RuleTester for local/archive-aware-stats. The first invalid case is the original bug (cli/run.mjs and four more
// readers before 50f85472); the first valid case is its fix.
import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule from './archive-aware-stats.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('archive-aware-stats', rule, {
  valid: [
    // The fix (audit 11.12): the queue goes in with its archive.
    `const queue = read(); const costModel = CE.costModel(require('./lib/queueArchive.js').withArchive(queue, FOLDER));`,
    `const queue = read(); const m = CE.costModel(qa().withArchive(queue, FOLDER), { now });`,
    `const all = QARCH.withArchive(read(), FOLDER); const m = CE.costModel(all); const b = S.ageBounds(all, { now });`,
    // A parameter: the caller decides.
    `function nextCost(queue) { return CE.costModel(queue); }`,
    // Inside its own module: a plain call.
    `function costModel(queue) { return 1; } function f(q) { return costModel(q); }`,
    `const p = CH.forecast({ queue: QARCH.withArchive(read(), FOLDER), events });`,
    `function g(queue) { return CH.forecast({ queue, events }); }`,
    // Another forecast (no queue option).
    `const f = QF.forecast({ done, remaining: 3 });`,
  ],
  invalid: [
    // The original bug: archiveDoneAfterDays 1 left queue.json with almost no done work for the model.
    {
      code: `const queue = read(); const costModel = CE.costModel(queue);`,
      errors: [{ messageId: 'bare' }],
    },
    {
      code: `const queue = read(); ageLimits = S.ageBounds(queue, { now });`,
      errors: [{ messageId: 'bare' }],
    },
    {
      code: `const p = CH.forecast({ queue: read(), events, now });`,
      errors: [{ messageId: 'bare' }],
    },
    {
      code: `const queue = read(); const p = CH.forecast({ queue, events });`,
      errors: [{ messageId: 'bare' }],
    },
  ],
});
