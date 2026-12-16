// =============================================================
// Guard cicd-RV32 (KS-S15 review L2): a reviewer's review binding is read from its FIRST user message only
// (lib/reviewItems.js reportsOf -> bindingOf). The first message is the orchestrator's dispatch; a later user message can
// be a SendMessage from any agent, so reading the newest binding would let a track rebind an old clean report to a new
// commit and pass the merge gate without a review of that commit. A reviewer continued for a later round stays bound
// to its first round (the merge gate's unboundHint names it).
//
// Pure: a JSONL transcript in memory through the real queueLogic readers; no process, no git, no files.
// Run: node --test tests/guards/reviewBindingFirstMessage.test.mjs (also in npm run test:guards).
// =============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../plugin/scripts/orchestrator/lib/reviewItems.js');
const L = require('../../plugin/scripts/orchestrator/lib/queueLogic.js');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const row = (o) => JSON.stringify(o);
const user = (content) => row({ type: 'user', message: { content } });
const said = (text) => row({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

test('a later user message with another binding never rebinds the report', () => {
  const transcript = [
    user(R.reviewerMessage('C:\\s\\rev-T\\reviewer-reviewer.md', R.bindingLine({ sha: A, round: 1 }))),
    said('FINDINGS H=0 M=0 L=0'),
    user([{ type: 'text', text: `Please look again. ${R.bindingLine({ sha: B, round: 2 })}` }]),
    said('FINDINGS H=0 M=0 L=0'),
  ].join('\n');
  const [got] = R.reportsOf([{ type: 'reviewer', row: { time: '2026-12-16T00:00:00Z' }, text: transcript }], ['reviewer'], L);
  assert.deepEqual(got.bound, { sha: A, round: 1 }, 'the binding must come from the first user message (the dispatch) only');
  assert.ok(got.report, 'the report is still read');
});

test('a reviewer whose first message has no binding stays unbound, whatever a later message says', () => {
  const transcript = [
    user('Review track T.'),
    user(`Continue. ${R.bindingLine({ sha: B, round: 2 })}`),
    said('FINDINGS H=0 M=0 L=0'),
  ].join('\n');
  const [got] = R.reportsOf([{ type: 'reviewer', row: { time: '2026-12-16T00:00:00Z' }, text: transcript }], ['reviewer'], L);
  assert.equal(got.bound, null);
});
