// OWNER-ASK-FIX-1: the owner is not asked twice. The short yes itself is in ownerShortYes.test.ts, the fix round question
// that closes with its findings and the hold set by hand in fixcapEarly.test.ts. Unit level: no process.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const ROOT = resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');
const ER = require('../../../../plugin/scripts/orchestrator/lib/errorRoute.js');
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const { ownerPending, midTurnOwnerMessages } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');

type Any = Record<string, unknown>;

describe('a printed owner command carries --owner-said, so a copied one is not held', () => {
  const FILES = [
    'lib/doneCheck.js', 'lib/logic/questions.js', 'lib/queueDecisions.js', 'lib/questionActions.js', 'lib/queueDiagnose.js', 'lib/ownedFilesAdd.js',
    ...['run', 'reviewItem', 'away', 'merge', 'surface', 'ownerLog', 'unlock', 'owner', 'decide', 'catalog', 'notBuilding', 'tracks', 'taskEdit'].map((n) => `cli/${n}.mjs`),
  ];
  // Not a command to copy: a comment, a usage line, an optional part in brackets, and "needs --by owner" in a refusal.
  const TEXT_ONLY = /^\s*(?:\/\/|\*|\/\*)|usage:|USAGE =|needs --by owner|\[[^\]]*--by owner\]/i;
  const COMMAND = /(?:ravenseat|\$\{(?:cli|CLI|QUEUE)\}|<D-id>|--choice \S+|--answer "…"|same command with)[^`]*?--by owner(?! \$\{[^}]*OWNER_SAID\})/;
  const bare = (text: string) => text.split(/\r?\n/).flatMap((l, i) => (!TEXT_ONLY.test(l) && COMMAND.test(l) ? [`${i + 1}: ${l.trim()}`] : []));

  it('the check finds a bare one', () => {
    expect(bare('  console.log(`Next: ${CLI} surface accept --by owner. Done`);')).toHaveLength(1);
    expect(bare('  console.log(`Next: ${CLI} surface accept --by owner ${OWNER_SAID}. Done`);')).toEqual([]);
  });

  it.each(FILES)('%s prints none without it', (file) => {
    expect(bare(readFileSync(resolve(ROOT, file), 'utf8'))).toEqual([]);
  });

  it('queueDecisions.js runs in the browser, which has no require, and prints the same words there', () => {
    const page: Any = {};
    runInNewContext(readFileSync(resolve(ROOT, 'lib/queueDecisions.js'), 'utf8'), page);
    const D = page.QueueDecisions as { fromInbox: (x: Any) => unknown };
    expect(JSON.stringify(D.fromInbox({ missing_files: [{ id: 'T-1', files: ['package.json'] }] })).replaceAll('\\"', '"')).toContain(`--by owner ${OFA.OWNER_SAID}`);
    expect(readFileSync(resolve(ROOT, 'lib/queueDecisions.js'), 'utf8')).not.toMatch(/\brequire\(/);
  });
});

describe('a design choice the owner has made is not asked again when a reviewer words the gap anew (FR-215)', () => {
  const item = (more: Any = {}) => ({
    key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: 'security-design', file: 'lib/guard.js', line: 4, text: 'Lets a push through.', status: 'open', reviewer: 'reviewer', round: 1, ...more,
  });
  const again = item({ key: 'reviewer#2:M1', round: 2, text: 'A push still passes the guard.' });
  const fixCap = (o: Any, queue: Any) => DC.fixCap(o, queue, {}, { causes: ER.resumeCauses(o) });
  /** Round 0 asked and answered, its fix round has run, and the next review has `items`. */
  const next = (answer: Any, items: Any[], first: Any = {}) => {
    const o: Any = { id: 'T-1', title: 'T', class: 'D', status: 'review', review_at: '2026-12-26T01:43:00.000Z', review_items: [item(first)] };
    const queue: Any = { tasks: [o], resolved: [], question: {} };
    DC.askCapQuestion(queue, o, fixCap(o, queue));
    expect(Q.resolve(queue, ['T-1.fixcap0'], { by: 'owner', ...answer }).error).toEqual([]);
    o.resumed = [{ round: 1, reason: 'fix', time: '2026-12-26T01:59:00.000Z' }];
    o.review_items = [{ ...item(first), status: 'closed', disposition: { kind: 'fixed', ref: 'a'.repeat(40) } }, ...items];
    return fixCap(o, queue);
  };

  it.each(['1', '2'])('ready-made choice %s covers the same line, or another line when the report names the earlier finding', (choice) => {
    for (const x of [again, { ...again, line: 9, text: 'Not closed (see reviewer#1:M1): a push still passes.' }])
      expect(next({ choice }, [x]), x.text as string).toMatchObject({ allowed: true, questionId: 'T-1.fixcap0' });
  });

  it('a FIXED line closes the same reviewer\'s own earlier item, also beside a new finding, and never another reviewer\'s', async () => {
    const { closeByDelta } = await import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
    const open = (key: string) => ({ key, status: 'open', severity: 'M', class: 'access-control', file: 'a.js', line: 4, text: 'x' });
    const o: Any = {
      id: 'T-1', review_items: [open('reviewer#1:M1'), open('reviewer-security#1:M4'), open('reviewer#1:M2')],
      review_sha: 'tip2', review_at: '2026-12-26T09:00:00.000Z', resumed: [{ reason: 'fix', time: '2026-12-26T08:00:00.000Z' }],
    };
    const report = { type: 'reviewer', time: '2026-12-26T10:00:00.000Z', bound: { sha: 'tip2', round: 2 }, report: { counts: { H: 0, M: 1, L: 0 }, items: [], fixed: ['reviewer#1:m1', 'reviewer-security#1:m4'] } };
    closeByDelta(o, [report], [report], '2026-12-26T11:00:00.000Z');
    expect((o.review_items as Any[]).map((x) => [x.key, x.status, (x.disposition as Any)?.ref ?? null])).toEqual([
      ['reviewer#1:M1', 'closed', 'tip2'],
      ['reviewer-security#1:M4', 'open', null],
      ['reviewer#1:M2', 'open', null],
    ]);
  });

  it('a different gap in the same file asks, also when it names another finding or no line is known', () => {
    const asks = { allowed: false, questionId: 'T-1.fixcap1' };
    expect(next({ choice: '1' }, [{ ...again, line: 9 }])).toMatchObject(asks);
    expect(next({ choice: '1' }, [{ ...again, line: 9, text: 'As reviewer#1:M10: a delete passes.' }])).toMatchObject(asks);
    expect(next({ choice: '1' }, [{ ...again, line: null }], { line: null })).toMatchObject(asks);
  });

  it('another file, another class, a finding without a file, or an answer in own words asks', () => {
    const asks = { allowed: false, questionId: 'T-1.fixcap1' };
    expect(next({ choice: '1' }, [{ ...again, file: 'lib/other.js' }])).toMatchObject(asks);
    expect(next({ choice: '1' }, [{ ...again, class: 'architecture' }])).toMatchObject(asks);
    expect(next({ choice: '1' }, [{ ...again, file: null }], { file: null })).toMatchObject(asks);
    expect(next({ answer: 'yes, but keep the log' }, [again])).toMatchObject(asks);
    expect(next({ choice: '1' }, [again, item({ key: 'reviewer#2:M2', file: 'lib/other.js', text: 'New.' })])).toMatchObject(asks);
  });
});

describe('what waits as an owner message (FR-202)', () => {
  const J = (o: object) => JSON.stringify(o);
  const said = J({ type: 'assistant', timestamp: '2026-12-26T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } });
  const q = (sec: string, operation: string, content?: string) => J({ type: 'queue-operation', operation, timestamp: `2026-12-26T10:01:${sec}Z`, ...(content ? { content } : {}) });
  const EVENT = '<event kind="repl-done" at="2026-12-26T10:01:00Z">cell 4 ended</event>';
  const now = Date.parse('2026-12-26T10:02:00Z');
  const waitFor = (...rows: string[]) => ownerPending([said, ...rows].join('\n'), { now });

  it('a queued REPL event does not wait for an answer; an owner message that quotes one does', () => {
    expect(waitFor(q('00', 'enqueue', EVENT))).toMatchObject({ pending: false });
    expect(waitFor(q('00', 'enqueue', `Why this? ${EVENT}`))).toMatchObject({ pending: true });
    expect(waitFor(q('00', 'enqueue', EVENT), q('05', 'enqueue', 'Stop'))).toMatchObject({ pending: true, text: 'Stop' });
  });

  it('messages the owner fetched back to the input field no longer wait', () => {
    expect(waitFor(q('00', 'enqueue', 'Stop'), q('05', 'popAll'))).toMatchObject({ pending: false });
    expect(waitFor(q('00', 'enqueue', 'Stop'), q('05', 'popAll'), q('09', 'enqueue', 'Stop now'))).toMatchObject({ pending: true, text: 'Stop now' });
  });

  it('a REPL event handed over in the middle of a turn gets no receipt; an owner message does', () => {
    const tool = J({ type: 'assistant', timestamp: '2026-12-26T10:00:30Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
    const rows = [tool, q('00', 'enqueue')].join('\n');
    expect(midTurnOwnerMessages(rows, { prompt: EVENT, now })).toEqual([]);
    expect(midTurnOwnerMessages(rows, { prompt: `Why this? ${EVENT}`, now })).toEqual([Date.parse('2026-12-26T10:01:00Z')]);
  });
});

describe('files with passwords are never added by a track itself (370)', () => {
  it.each(['.git-credentials', 'home/.pgpass'])('%s', (file) => {
    const o = { id: 'T-1', status: 'running', owned_files: ['lib/a.js'] };
    expect(OFA.addFilesPlan(o, [file]).add).toEqual([]);
    expect(OFA.addFilesPlan(o, [file], { owner: true }).add).toEqual([file]);
  });
});
