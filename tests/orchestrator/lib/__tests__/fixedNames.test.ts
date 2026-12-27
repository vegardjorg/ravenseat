// FRIC-FIXED-1 (FR-192): the short names on a reviewer's FIXED line (cli/reviewItem.mjs fixedNames, withShortNames), and
// which open items they close through namedDeltaCloses. Pure: no process. The CLI flow is in reviewItemsFlow.test.ts.
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');

const cli = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
const GREEN = 'FINDINGS H=0 M=0 L=0';
const item = (key: string, over: object = {}) => ({
  key, code: key.split(':')[1], severity: key.split(':')[1][0], mark: 'defer', class: 'other', file: 'lib/a.ts', line: 3,
  text: 't', status: 'open', disposition: null, reviewer: key.split('#')[0], round: 1, ...over,
});
const task = (...items: object[]) => ({
  id: 'A', review_items: items, review_sha: 'tip2', review_at: '2026-12-24T09:00:00.000Z',
  resumed: [{ reason: 'fix', time: '2026-12-24T08:00:00.000Z' }],
});

/** The keys the answer closes on the task, and the names that stay open with why, as registerReviewItems does it. */
async function closes(o: object, answer: string, over: object = {}) {
  const { fixedKeys, fixedNames, withShortNames, namedDeltaCloses } = await cli();
  const report = { ...RES.reportFindings(answer), fixed: fixedKeys(answer), names: fixedNames(answer) };
  const r = { type: 'reviewer-design', time: '2026-12-24T10:00:00.000Z', report, bound: { sha: 'tip2', round: 2 }, ...over };
  const { reports, left } = withShortNames(o, [r]);
  return { closed: namedDeltaCloses(o, reports).map((c: { key: string }) => c.key), left: left.map((x: { name: string; why: string }) => `${x.name}: ${x.why}`) };
}
const D = (code: string, round = 1) => `reviewer-design#${round}:${code}`;

describe('short names on a FIXED line (FRIC-FIXED-1)', () => {
  it('FIXED: M1 (...). L1 (...). L2 (...) closes all three open items of that role, whatever the severity', async () => {
    const o = task(item(D('M1')), item(D('L1')), item(D('L2')));
    const line = 'FIXED: M1 (learn.js:187). L1 (board/demo.js:90, demo.js line 95 and tests/tips.test.ts:12). L2 (learn.js line 322).';
    expect(await closes(o, `${GREEN}\n${line}`)).toEqual({ closed: [D('M1'), D('L1'), D('L2')], left: [] });
    expect((await closes(o, `- **FIXED:** \`L1\`, L2 and ${D('M1')} (learn.js:187)\n${GREEN}`)).closed).toEqual([D('M1'), D('L1'), D('L2')]);
  });

  it('an ambiguous short name stays open and is named with both keys', async () => {
    const two = await closes(task(item(D('L1')), item(D('L1', 2), { round: 2 })), `${GREEN}\nFIXED: L1 (demo.js:90)`);
    expect(two).toEqual({ closed: [], left: [`l1: it can mean ${D('L1')} or ${D('L1', 2)}`] });
    const client = await closes(task(item(D('L1')), item(D('codex-L1'))), `${GREEN}\nFIXED: L1 (demo.js:90)`);
    expect(client).toEqual({ closed: [], left: [`l1: it can mean ${D('L1')} or ${D('codex-L1')}`] });
    expect((await closes(task(item(D('codex-L1'))), `${GREEN}\nFIXED: L1`)).closed).toEqual([]);
  });

  it('a closed item of an earlier round with the same code makes the name unclear: the older open one stays open', async () => {
    const o = (...items: object[]) => ({ ...task(...items), review_sha: 'tip3', resumed: [1, 2].map(() => ({ reason: 'fix', time: '2026-12-24T08:00:00.000Z' })) });
    const third = { bound: { sha: 'tip3', round: 3 } };
    const shut = { round: 2, status: 'closed', disposition: { kind: 'fixed', ref: 'tip2' } };
    const line = `${GREEN}\nFIXED: L1 (demo.js:90)`;
    expect(await closes(o(item(D('L1')), item(D('L1', 2), shut)), line, third)).toEqual({ closed: [], left: [`l1: it can mean ${D('L1')} or ${D('L1', 2)} (closed)`] });
    // Another reviewer's closed L1 is not this reviewer's, the whole key says which one, and a closed one alone says nothing.
    expect((await closes(o(item(D('L1')), item('reviewer#2:L1', shut)), line, third)).closed).toEqual([D('L1')]);
    expect((await closes(o(item(D('L1')), item(D('L1', 2), shut)), `${GREEN}\nFIXED: ${D('L1')} (demo.js:90)`, third)).closed).toEqual([D('L1')]);
    expect(await closes(o(item(D('L1', 2), shut)), line, third)).toEqual({ closed: [], left: [] });
  });

  it('a name from another role stays open, also when the item is shared with this role', async () => {
    expect(await closes(task(item('reviewer#1:L1')), `${GREEN}\nFIXED: L1 (demo.js:90)`)).toEqual({ closed: [], left: [] });
    const shared = await closes(task(item('reviewer#1:L4', { also: [D('L1')] })), `${GREEN}\nFIXED: L1 (demo.js:90)`);
    expect(shared).toEqual({ closed: [], left: ["l1: reviewer#1:L4 is another reviewer's finding too"] });
    expect((await closes(task(item('reviewer#1:L1')), `${GREEN}\nFIXED: reviewer#1:L1 (demo.js:90)`)).closed).toEqual([]);
  });

  it('an item the same report also lists as a finding stays open', async () => {
    const also = 'FINDINGS H=0 M=0 L=1\nFINDING L1 L defer other @ lib/b.ts:9 | still two controls';
    const listed = { closed: [], left: ['l1: the same report lists it as a finding'] };
    expect(await closes(task(item(D('L1'))), `${also}\nFIXED: L1 (demo.js:90)`)).toEqual(listed);
    // The finding has another code this round, and joined the open item when it was registered.
    const joined = task(item(D('L1'), { also: [D('L3', 2)] }));
    expect(await closes(joined, `${also.replace('L1', 'L3')}\nFIXED: L1 (demo.js:90)`)).toEqual(listed);
  });

  it('a flag in the note clears a short name as a place does, in a green review only (CDX-FIXED-CLOSE-1)', async () => {
    const o = task(item(D('M1')));
    expect(await closes(o, `${GREEN}\nFIXED: M1 (--reading)`)).toEqual({ closed: [D('M1')], left: [] });
    expect((await closes(o, `FINDINGS H=0 M=1 L=0\nFIXED: M1 (--reading)`)).closed).toEqual([]);
  });

  it('a place with any other word beside it closes nothing, whatever the word', async () => {
    for (const note of ['(demo.js:90, I assume)', '(demo.js:90 supposedly)', '(demo.js:90 to be confirmed)'])
      expect((await closes(task(item(D('L1'))), `${GREEN}\nFIXED: L1 ${note}`)).closed, note).toEqual([]);
  });

  it('an unclear note, a vague line or an unknown name closes nothing', async () => {
    const o = task(item(D('L1')));
    const unclear = ['l1: its note holds more than places (file:line) and flags (--name)'];
    // Any prose, also words no list of doubts would have.
    for (const note of ['(partly)', '(demo.js:90, but the label is still there)', '(demo.js:90, I assume)', '(demo.js:90 supposedly)', '(demo.js:90 to be confirmed)', '(demo.js:90, the row has three controls now)', '(looks fine)', '(demo.js)', '(demo.js:90 demo.js:91)'])
      expect(await closes(o, `${GREEN}\nFIXED: L1 ${note}`), note).toEqual({ closed: [], left: unclear });
    expect((await closes(o, `${GREEN}\nFIXED: L1 (demo.js:90). L1 (partly)`)).left).toEqual(unclear);
    for (const line of ['NOT FIXED: L1', 'FIXED: L1, the rest', 'FIXED: L1-L3', 'FIXED: L7 (demo.js:90)', 'FIXED: all', '```\nFIXED: L1\n```'])
      expect(await closes(o, `${GREEN}\n${line}`), line).toEqual({ closed: [], left: [] });
  });

  it('a key named once as fixed and once with a doubt stays open, as the printed line says; a clear note beside it changes nothing', async () => {
    const { fixedKeys } = await cli();
    const why = 'its note holds more than places (file:line) and flags (--name)';
    const key = D('L1');
    const exact = `${GREEN}\nFIXED: ${key}`;
    expect(await closes(task(item(key)), `${exact}\nFIXED: ${key} (partly)`)).toEqual({ closed: [], left: [`${key.toLowerCase()}: ${why}`] });
    expect(await closes(task(item(key)), `${exact}\nFIXED: L1 (partly)`)).toEqual({ closed: [], left: [`l1: ${why}`] });
    // The owner is not told it is answered either (ownFixedKeys reads the same list).
    expect(fixedKeys(`${exact}, ${D('L2')}\nFIXED: ${key} (partly)`)).toEqual([D('L2').toLowerCase()]);
    expect(await closes(task(item(key)), `${exact}\nFIXED: ${key} (demo.js:90)`)).toEqual({ closed: [key], left: [] });
    // Another reviewer's item: the exact key closes it, so no line says that it stays open.
    const other = 'reviewer#1:L1';
    expect(await closes(task(item(other)), `${GREEN}\nFIXED: ${other}\nFIXED: ${other} (demo.js:90)`)).toEqual({ closed: [other], left: [] });
  });

  it('a doubt in one spelling and a clear name in the other leave the item open, in both orders, with the one line of the doubt', async () => {
    const why = 'its note holds more than places (file:line) and flags (--name)';
    const key = D('L1');
    const o = task(item(key), item(D('L2')));
    const pairs = [['L1 (partly)', `${key} (a.js:3)`, 'l1'], [`${key} (partly)`, 'L1 (a.js:3)', key.toLowerCase()]];
    for (const [doubt, clear, name] of pairs)
      for (const [a, b] of [[doubt, clear], [clear, doubt]])
        expect(await closes(o, `${GREEN}\nFIXED: ${a}\nFIXED: ${b}\nFIXED: L2 (a.js:4)`), `${a}, ${b}`).toEqual({ closed: [D('L2')], left: [`${name}: ${why}`] });
  });

  it('an unclear short name prints no line when each open item it can mean is closed by its whole key', async () => {
    const o = task(item(D('L1')), item(D('codex-L1')));
    const both = [`${D('L1')} (a.js:3)`, `${D('codex-L1')} (a.js:4)`];
    for (const names of [['L1', ...both], [...both, 'L1']])
      expect(await closes(o, `${GREEN}\nFIXED: ${names.join(', ')}`)).toEqual({ closed: [D('L1'), D('codex-L1')], left: [] });
    // One of them stays open: the line stands.
    expect(await closes(o, `${GREEN}\nFIXED: L1, ${both[0]}`)).toEqual({ closed: [D('L1')], left: [`l1: it can mean ${D('L1')} or ${D('codex-L1')}`] });
  });

  it('a report of an older commit, of round 1 or that is not green closes nothing, nor does a name for a late finding', async () => {
    const o = task(item(D('L1')));
    const line = 'FIXED: L1 (demo.js:90)';
    expect((await closes(o, `${GREEN}\n${line}`)).closed).toEqual([D('L1')]);
    expect((await closes(o, `${GREEN}\n${line}`, { bound: { sha: 'tip1', round: 2 } })).closed).toEqual([]);
    expect((await closes(o, `${GREEN}\n${line}`, { bound: { sha: 'tip2', round: 1 } })).closed).toEqual([]);
    expect((await closes(o, `FINDINGS H=0 M=1 L=0\n${line}`)).closed).toEqual([]);
    const late = await closes(task(item(D('H1'), { late: true })), `${GREEN}\nFIXED: H1 (demo.js:90)`);
    expect(late).toEqual({ closed: [], left: [`h1: ${D('H1')} came after that review began`] });
  });
});
