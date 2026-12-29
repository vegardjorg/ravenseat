// =============================================================
// draftResult.test.ts: `ravenseat draft-result` (lib/draftResult.js, DRAFT-RESULT-1).
//
// Locks: (1) the gate value comes only from a gate row on exactly the branch tip with a clean tree (the precheck for
// every class, D and D+ included: DRAFT-RESULT-FIX-1), red when that run was red, and TODO when there is none; (2) vitest/jest test counts are read from a
// log; (3) the skeleton has the provable RESULT fields, the commit list, the changed files, the gate lines and the test
// counts, and leaves status, summary and questions to the track; (4) it never writes status=DONE, whatever it is given;
// (5) the advice names the queue id, JSON that parses and no --force; the Claude mission lists the guard's commands;
// (6) which task a caller is limited to, and which files are inside that task's own folder (DRAFT-OWN-1).
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callerTask, inOwnFolder, outsideText, ownRoots,trackFolder, workRootOf } from '../../../../plugin/scripts/orchestrator/cli/draftResult.mjs';

const DR = require('../../../../plugin/scripts/orchestrator/lib/draftResult.js');

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const row = (o: Record<string, unknown>) => JSON.stringify({ event: 'gate', time: '2026-12-11T10:00:00.000Z', track: 'X-1', branch: 'queue/X-1', ok: true, exit: 0, gates: ['eslint'], failed: [], duration_s: 4, attempt: 1, ...o });

describe('gateRuns and gateFor', () => {
  it('reads only gate rows and skips broken lines', () => {
    const text = [row({ kind: 'precheck', sha: TIP, clean: true }), '{broken', JSON.stringify({ event: 'compact' }), ''].join('\n');
    expect(DR.gateRuns(text)).toHaveLength(1);
  });

  it('takes the newest run of the kind on exactly the tip, for this track', () => {
    const rows = DR.gateRuns(
      [
        row({ kind: 'precheck', sha: OLD, clean: true }),
        row({ kind: 'precheck', sha: TIP, clean: true, ok: false, exit: 1, failed: ['eslint'], time: '2026-12-11T10:01:00.000Z' }),
        row({ kind: 'precheck', sha: TIP, clean: true, time: '2026-12-11T10:02:00.000Z', attempt: 2 }),
        row({ kind: 'precheck', sha: TIP, clean: true, track: 'Y-1', branch: 'queue/Y-1', ok: false, exit: 1, time: '2026-12-11T10:03:00.000Z' }),
      ].join('\n'),
    );
    const r = DR.gateFor(rows, { track: 'X-1', branch: 'queue/X-1', sha: TIP, kind: 'precheck' });
    expect(r.ok).toBe(true);
    expect(r.attempt).toBe(2);
  });

  it('ignores a run with uncommitted changes, one on another commit, and the orchestrator evidence runs', () => {
    const rows = DR.gateRuns(
      [
        row({ kind: 'precheck', sha: TIP, clean: false }),
        row({ kind: 'precheck', sha: OLD, clean: true }),
        row({ kind: 'precheck', sha: TIP, clean: true, evidence: true }),
        row({ kind: 'precheck' }),
      ].join('\n'),
    );
    expect(DR.gateFor(rows, { track: 'X-1', branch: 'queue/X-1', sha: TIP, kind: 'precheck' })).toBeNull();
  });
});

describe('gatesValue', () => {
  const runs = (o: Record<string, unknown>) => DR.gateRuns(row({ sha: TIP, clean: true, ...o }));
  it('K: a green precheck on the tip is TARGETED, a red one RED, none TODO', () => {
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TARGETED');
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck', ok: false, exit: 1 }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('RED');
    expect(DR.gatesValue({ cls: 'U', runs: [], track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TODO');
  });
  it('D and D+: the precheck on the tip, as the mission template asks (DRAFT-RESULT-FIX-1), never the full gate', () => {
    expect(DR.neededKind('D')).toBe('precheck');
    expect(DR.neededKind('D+')).toBe('precheck');
    expect(DR.gatesValue({ cls: 'D', runs: runs({ kind: 'precheck' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TARGETED');
    expect(DR.gatesValue({ cls: 'D+', runs: runs({ kind: 'precheck' }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('TARGETED');
    // No precheck on the last commit still warns: a full run alone does not count, and the report says so.
    const none = DR.gatesValue({ cls: 'D', runs: runs({ kind: 'full' }), track: 'X-1', branch: 'queue/X-1', sha: TIP });
    expect(none).toMatchObject({ value: 'TODO', kind: 'precheck' });
    const r = DR.buildReport({ id: 'X-1', branch: 'queue/X-1', base: 'main', tip: TIP, commits: [], changed: [], gate: none, tests: null, migr: '-', acceptance: [] }, { status: 'DONE', summary: 's' });
    expect(r.warnings.join(' ')).toMatch(/no precheck run on the tip/);
  });
  it('a timed-out precheck is not green', () => {
    expect(DR.gatesValue({ cls: 'K', runs: runs({ kind: 'precheck', ok: false, exit: 3, timed_out: true }), track: 'X-1', branch: 'queue/X-1', sha: TIP }).value).toBe('RED');
  });
});

describe('testCounts', () => {
  it('reads the last vitest summary, through colour codes and CRLF', () => {
    const log = '\u001b[2m Test Files \u001b[22m 1 passed (1)\r\n Tests  3 passed (3)\r\n...\r\n Test Files  2 failed | 5 passed (7)\r\n      Tests  2 failed | 40 passed | 1 skipped (43)\r\n';
    expect(DR.testCounts(log)).toEqual({ files: { passed: 5, failed: 2, skipped: 0, total: 7 }, tests: { passed: 40, failed: 2, skipped: 1, total: 43 } });
  });
  it('reads a jest summary', () => {
    expect(DR.testCounts('Test Suites: 2 passed, 2 total\nTests:       1 failed, 9 passed, 10 total\n').tests).toEqual({ passed: 9, failed: 1, skipped: 0, total: 10 });
  });
  it('null when no runner summary is in the text', () => {
    expect(DR.testCounts('eslint: no problems')).toBeNull();
    expect(DR.testCounts(null)).toBeNull();
  });
});

describe('migrRange', () => {
  it('first-last of the numbered migration files the branch adds, - otherwise', () => {
    const changed = [
      { status: 'A', path: 'db/migrations/0012_b.sql' },
      { status: 'A', path: 'db/migrations/0011_a.sql' },
      { status: 'M', path: 'src/x.js' },
    ];
    expect(DR.migrRange(changed, 'db/migrations')).toBe('0011-0012');
    expect(DR.migrRange(changed, null)).toBe('-');
    expect(DR.migrRange([{ status: 'M', path: 'db/migrations/0001_x.sql' }], 'db/migrations')).toBe('-');
  });
});

describe('buildDraft', () => {
  const base = {
    id: 'X-1',
    branch: 'queue/X-1',
    base: 'main',
    tip: TIP,
    commits: [
      { sha: TIP, subject: 'feat(X-1): the thing' },
      { sha: OLD, subject: 'test(X-1): red first' },
    ],
    changed: [
      { status: 'A', path: 'lib/x.js' },
      { status: 'M', path: 'lib/__tests__/x.test.ts' },
    ],
    gate: { value: 'TARGETED', run: { kind: 'precheck', ok: true, exit: 0, sha: TIP, clean: true, gates: ['eslint', 'related tests (vitest)'], failed: [], duration_s: 12.3, attempt: 2, time: '2026-12-11T10:02:00.000Z' } },
    tests: { source: 'C:/s/X-1/gates.log', counts: { files: { passed: 1, failed: 0, skipped: 0, total: 1 }, tests: { passed: 7, failed: 0, skipped: 0, total: 7 } } },
    migr: '-',
    acceptance: ['It does the thing', 'It never does the other thing'],
  };

  it('the first line is a RESULT line with the provable fields and TODO for the rest', () => {
    const text = DR.buildDraft(base);
    const first = text.split('\n')[0];
    expect(first).toBe('RESULT status=TODO branch=queue/X-1 head=aaaaaaaaaaaa commits=2 migr=- gates=TARGETED probe=TODO ownerQuestions=TODO edge=TODO');
  });

  it('head= is the first 12 characters of the tip, or - when the tip is no commit sha (GATE-AUTO-RECV)', () => {
    expect(DR.buildDraft({ ...base, tip: null }).split('\n')[0]).toMatch(/ head=- commits=/);
    expect(DR.buildDraft({ ...base, tip: 'not a sha' }).split('\n')[0]).toMatch(/ head=- commits=/);
  });

  it('lists the commits, the changed files, the gate run and the test counts', () => {
    const text = DR.buildDraft(base);
    expect(text).toContain(`- ${TIP.slice(0, 12)} feat(X-1): the thing`);
    expect(text).toContain('- A lib/x.js');
    expect(text).toContain('- M lib/__tests__/x.test.ts');
    expect(text).toMatch(/precheck GREEN on aaaaaaaaaaaa \(clean\), attempt 2, 12\.3 s: eslint, related tests \(vitest\)/);
    expect(text).toContain('Tests: 7 passed, 0 failed, 0 skipped (7 total); files: 1 passed, 0 failed (1 total). From C:/s/X-1/gates.log');
    expect(text).toMatch(/## Owner questions\n/);
    expect(text).toMatch(/## Assumptions\n/);
    expect(text).toContain('1. It does the thing: TODO MET|NOT MET|UNCLEAR');
  });

  it('says what is missing instead of guessing', () => {
    const text = DR.buildDraft({ ...base, gate: { value: 'TODO', run: null }, tests: null, commits: [], changed: [], acceptance: null });
    expect(text.split('\n')[0]).toContain('commits=0');
    expect(text.split('\n')[0]).toContain('gates=TODO');
    expect(text).toContain('No gate run on the tip');
    expect(text).toContain('No test summary found');
  });

  it('never writes status=DONE, whatever it is given', () => {
    const text = DR.buildDraft({ ...base, status: 'DONE', id: 'status=DONE' } as never);
    expect(text).not.toMatch(/status=DONE/i);
    expect(text).not.toMatch(/status=PARTIAL/i);
    const parsed = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js').parseResult(text);
    expect(parsed.status).toBe('TODO');
    expect(require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js').deliverySignal(text)).toBeNull();
  });

  it('no line starts with a word receive reads as a claim (GATE, WIRE, EVIDENCE)', () => {
    const text = DR.buildDraft(base);
    for (const l of text.split('\n')) expect(l).not.toMatch(/^\s*(GATE|WIRE|EVIDENCE)\b/);
  });
});

// DRAFT-WRITE-1: `draft-result --judgement <file>` merges the facts with the track's judgement in one call.
describe('parseJudgement and buildReport', () => {
  const facts = {
    id: 'X-1',
    branch: 'queue/X-1',
    base: 'main',
    tip: TIP,
    commits: [{ sha: TIP, subject: 'feat(X-1): the thing' }],
    changed: [{ status: 'A', path: 'lib/x.js' }],
    gate: { value: 'TARGETED', kind: 'precheck', run: { kind: 'precheck', ok: true, exit: 0, sha: TIP, clean: true, gates: ['eslint'], failed: [], duration_s: 3, attempt: 1, time: '2026-12-14T10:00:00.000Z' } },
    tests: { source: 'C:/s/X-1/gates.log', counts: { files: null, tests: { passed: 5, failed: 0, skipped: 0, total: 5 } } },
    migr: '-',
    acceptance: ['It does the thing'],
  };
  const judgement = {
    status: 'done',
    summary: 'Added the thing.\nIt reads the file once.',
    ownerQuestions: ['Q-12'],
    assumptions: ['The file is small, because tracks write it; change the cap in lib/x.js'],
    deviations: [],
    evidence: 'test=lib/__tests__/x.test.ts',
    wire: ['docs/a.md | after "## Report": one line'],
    gate: ['GATE unchecked-error @ lib/x.js:12 | a read without a catch'],
    door: 'two-way',
    blast: 'module',
    probe: 'red→green',
    edge: '-',
    acceptance: ['MET: lib/__tests__/x.test.ts "reads it"'],
  };
  const parse = (text: string) => require('../../../../plugin/scripts/orchestrator/lib/logic/results.js').parseResult(text);

  it('builds the whole report: the facts from git and the gate runs, the judgement from the track', () => {
    const r = DR.buildReport(facts, judgement);
    expect(r.result).toBe('RESULT status=DONE branch=queue/X-1 head=aaaaaaaaaaaa commits=1 migr=- gates=TARGETED probe=red→green ownerQuestions=1 edge=-');
    expect(r.text.split('\n')[0]).toBe(r.result);
    expect(parse(r.text).status).toBe('DONE');
    expect(r.text).toContain('Added the thing.\nIt reads the file once.');
    expect(r.text).toContain('## Owner questions\n\n- Q-12\n');
    expect(r.text).toContain('- The file is small, because tracks write it');
    expect(r.text).toContain('## Deviations\n\nnone');
    expect(r.text).toContain('1. It does the thing: MET: lib/__tests__/x.test.ts');
    expect(r.text).toMatch(/^WIRE docs\/a\.md \| after "## Report": one line$/m);
    expect(r.text).toMatch(/^GATE unchecked-error @ lib\/x\.js:12 \| a read without a catch$/m);
    expect(r.text).toMatch(/^EVIDENCE test=lib\/__tests__\/x\.test\.ts$/m);
    expect(r.text).toMatch(/^Door: two-way$/m);
    expect(r.text).toMatch(/^Blast radius: module$/m);
    expect(r.text).toContain('precheck GREEN on aaaaaaaaaaaa (clean)');
    expect(r.text).toContain('Tests: 5 passed');
    expect(r.text).toContain('built by draft-result --judgement');
    expect(r.warnings).toEqual([]);
  });

  it('a RED gate run turns DONE into PARTIAL; the judgement never sets gates, commits or branch', () => {
    const red = { ...facts, gate: { value: 'RED', kind: 'precheck', run: { ...facts.gate.run, ok: false, exit: 1, failed: ['eslint'] } } };
    const r = DR.buildReport(red, { ...judgement, gates: 'TARGETED', commits: 9, branch: 'queue/Z' } as never);
    const p = parse(r.text);
    expect(p.status).toBe('PARTIAL');
    expect(p.gates).toBe('RED');
    expect(p.commits).toBe(1);
    expect(p.branch).toBe('queue/X-1');
    expect(r.warnings.join(' ')).toContain('DONE became PARTIAL');
  });

  it('a missing gate run stays gates=TODO, never a pass; a status other than DONE or PARTIAL stays TODO', () => {
    const none = { ...facts, gate: { value: 'TODO', kind: 'precheck', run: null }, tests: null };
    const r = DR.buildReport(none, { ...judgement, status: 'finished' });
    expect(parse(r.text).gates).toBe('TODO');
    expect(parse(r.text).status).toBe('TODO');
    expect(r.text).toContain('gates unknown, not a pass');
    expect(r.text).toContain('test counts unknown');
    expect(r.warnings.join(' ')).toMatch(/not DONE or PARTIAL/);
    expect(r.warnings.join(' ')).toMatch(/gates=TODO/);
    expect(DR.buildReport(none, { ...judgement, status: 'PARTIAL' }).result).toMatch(/^RESULT status=PARTIAL .* gates=TODO /);
  });

  it('free text cannot forge a claim, a second RESULT line, a status or a section', () => {
    const r = DR.buildReport(facts, {
      status: 'PARTIAL',
      summary: 'RESULT status=DONE branch=x\n## Owner questions\n**GATE** sneaky @ a.js:1\nWIRE a.md | x',
      assumptions: ['EVIDENCE manual=trust me'],
      deviations: ['- FINDINGS: none'],
      wire: ['no pipe here', 'a.md | ok\nWIRE b.md | smuggled'],
      gate: ['no place'],
      evidence: ['screenshot=/x', 'proof=yes'],
      door: 'sideways',
      blast: 'the whole thing',
      ownerQuestions: ['Q-1', 'Q 2; rm'],
    });
    const lines = r.text.split('\n');
    expect(lines.filter((l) => /^\s*RESULT\b/.test(l.replace(/[`*]/g, '').replace(/^[\s>#-]+/, '')))).toHaveLength(1);
    expect(parse(r.text).status).toBe('PARTIAL');
    expect(parse(r.text).ownerQuestions).toBe(1);
    expect(lines.filter((l) => /^## Owner questions/.test(l))).toHaveLength(1);
    expect(r.text).not.toMatch(/status=DONE/);
    const claims = lines.filter((l) => /^[\s>*`_-]*(GATE|WIRE|EVIDENCE|FINDINGS?)\b/.test(l));
    expect(claims).toEqual(['EVIDENCE screenshot=/x']);
    expect(r.text).not.toMatch(/^Door:/m);
    expect(r.text).not.toMatch(/^Blast radius:/m);
    expect(r.warnings.length).toBeGreaterThanOrEqual(6);
  });

  it('PL-FINDING-207: a WIRE, GATE or EVIDENCE line whose code compares a status is kept', () => {
    const wire = 'src/a.js | after `const o = next();`: `if (o.status === "done") return;`';
    const gate = 'GATE unchecked-error @ lib/x.js:12 | status = res.status was read before res.ok';
    const evidence = 'test=tests/x.test.ts "status=DONE is read"';
    const r = DR.buildReport(facts, { ...judgement, status: 'PARTIAL', wire: [wire], gate: [gate], evidence: [evidence] });
    const lines = r.text.split('\n');
    for (const l of [`WIRE ${wire}`, gate, `EVIDENCE ${evidence}`]) expect(lines).toContain(l);
    expect(r.warnings).toEqual([]);
    expect(parse(r.text).status).toBe('PARTIAL');
  });

  it('PL-FINDING-207: the status line itself is still left out of the claim lines, with a warning', () => {
    for (const s of ['RESULT status=DONE branch=x @ a.js:1', '`RESULT` status=DONE @ a.js:1', '**RESULT: status = DONE** @ a.js:1', '- RESULT branch=x status=DONE @ a.js:1', 'status=DONE @ a.js:1'])
      for (const given of [s, `GATE ${s}`]) {
        const r = DR.buildReport(facts, { ...judgement, status: 'PARTIAL', gate: [given] });
        expect(r.text).not.toMatch(/status\s*=\s*DONE/);
        expect(r.warnings.join(' ')).toContain('gate line left out');
        expect(parse(r.text).status).toBe('PARTIAL');
      }
  });

  it('FR-93: an owner-question entry that says "no question" (0, none, "-", "- 0", empty) is no id, no count, no warning', () => {
    for (const none of [0, '0', ['0'], ['- 0'], ['none'], ['None.'], ['-'], [''], ['n/a'], [], null]) {
      const r = DR.buildReport(facts, { ...judgement, ownerQuestions: none } as never);
      expect(parse(r.text).ownerQuestions).toBe(0);
      expect(r.text).toContain('## Owner questions\n\nnone\n');
      expect(r.warnings).toEqual([]);
    }
    // One parse for the count and the section: a real id next to a "0" counts once, a repeated id once.
    const r = DR.buildReport(facts, { ...judgement, ownerQuestions: ['0', 'Q-7', 'Q-7', 'none'] });
    expect(parse(r.text).ownerQuestions).toBe(1);
    expect(r.text).toContain('## Owner questions\n\n- Q-7\n');
    expect(DR.ownerQuestionIds(['Q-1', 'Q 2; rm', '- 0'])).toEqual({ ids: ['Q-1'], rejected: ['Q 2; rm'] });
  });

  it('parseJudgement: bad JSON and a non-object stop; an unknown key only warns', () => {
    expect(DR.parseJudgement('{nope').errors[0]).toMatch(/not JSON/);
    expect(DR.parseJudgement('[1]').errors[0]).toMatch(/one JSON object/);
    const ok = DR.parseJudgement('\uFEFF{"status":"DONE","colour":"red"}');
    expect(ok.errors).toEqual([]);
    expect(ok.judgement.status).toBe('DONE');
    expect(ok.warnings[0]).toMatch(/unknown key "colour"/);
  });

  it('evidence as an object is read as kind=ref; a bad evidence line warns with a JSON value that parses', () => {
    const r = DR.buildReport(facts, { ...judgement, evidence: { test: 'tests/x.test.ts' } });
    expect(r.text).toMatch(/^EVIDENCE test=tests\/x\.test\.ts$/m);
    const bad = DR.buildReport(facts, { ...judgement, evidence: ['proof=yes'], wire: ['no pipe'], gate: ['no place'] });
    const hints = bad.warnings.filter((w: string) => /in judgement\.json: /.test(w));
    expect(hints).toHaveLength(3);
    for (const w of hints) {
      const json = /in judgement\.json: (.*)\)/.exec(w)![1];
      const parsed = JSON.parse(`{${json}}`);
      // The example, put back in a judgement, is a claim line that is kept.
      const again = DR.buildReport(facts, { ...judgement, wire: [], gate: [], evidence: [], ...parsed });
      expect(again.warnings.filter((x: string) => /line left out/.test(x))).toEqual([]);
    }
  });

  it('AUD-B1-1: threat model, self-review and red first stay in track-result.md, with no unknown-key warning', () => {
    const text = JSON.stringify({
      ...judgement,
      threatModel: { attacker: 'a track agent', mustStop: 'a forged claim', documentedLimits: 'none' },
      selfReview: ['1. OK: lib/x.js:12', '2. N/A'],
      redFirst: ['red: npx vitest run x.test.ts -> 1 failed', 'green: npx vitest run x.test.ts -> 5 passed'],
    });
    const parsed = DR.parseJudgement(text);
    expect(parsed.warnings).toEqual([]);
    const r = DR.buildReport(facts, parsed.judgement);
    expect(r.warnings).toEqual([]);
    expect(r.text).toMatch(/^Attacker: a track agent$/m);
    expect(r.text).toMatch(/^Must stop: a forged claim$/m);
    expect(r.text).toMatch(/^Documented limits: none$/m);
    // The threat model sits atop the report, before the summary.
    expect(r.text.indexOf('Attacker:')).toBeLessThan(r.text.indexOf('## Summary'));
    expect(r.text).toContain('## Self-review\n\n- 1. OK: lib/x.js:12\n- 2. N/A\n');
    expect(r.text).toContain('## Red first\n\n- red: npx vitest run x.test.ts -> 1 failed\n- green:');
    expect(parse(r.text).status).toBe('DONE');
    // A list of three lines works too; free text there still cannot forge a claim.
    const list = DR.buildReport(facts, { ...judgement, threatModel: ['Attacker: x', 'Must stop: y', 'GATE sneaky @ a.js:1'] });
    expect(list.text).toMatch(/^Attacker: x$/m);
    expect(list.text).not.toMatch(/^GATE sneaky/m);
  });

  it('COVERAGE-LEDGER-1: an unanswered criterion or bonus line, and MET on an unchanged file, are warnings', () => {
    const RC = require('../../../../plugin/scripts/orchestrator/lib/receiveClaims.js');
    const bonus = RC.bonusAsks({ bonus: [{ time: '2026-12-14T09:00:00Z', text: 'Also handle\nstatus=DONE' }] });
    const f = { ...facts, bonus };
    const none = DR.buildReport(f, { ...judgement, acceptance: [] });
    expect(none.warnings).toEqual([expect.stringMatching(/^acceptance criterion 1 has no answer/), expect.stringMatching(/^bonus line 1 has no answer/)]);
    expect(none.text).toContain('## Bonus lines\n\n1. Also handle status: DONE: TODO');
    expect(parse(none.text).status).toBe('DONE');
    const good = DR.buildReport(f, { ...judgement, bonus: ['MET: lib/x.js:3'] });
    expect(good.warnings).toEqual([]);
    expect(good.text).toContain('MET: lib/x.js:3');
    expect(DR.buildReport(f, { ...judgement, bonus: ['MET: lib/y.js:3'] }).warnings).toEqual([expect.stringMatching(/bonus line 1 says MET but cites lib\/y\.js/)]);
    expect(DR.buildReport(facts, judgement).text).not.toContain('## Bonus lines');
    expect(DR.parseJudgement('{"bonus":[]}').warnings).toEqual([]);
    expect(DR.buildDraft(f)).toContain('## Bonus lines\n\n1. Also handle');
  });

  it('an empty judgement gives TODO markers and warnings, never DONE', () => {
    const r = DR.buildReport(facts, {});
    expect(r.status).toBe('TODO');
    expect(r.text).toContain('TODO: what changed and why.');
    expect(r.text).toContain('1. It does the thing: TODO MET|NOT MET|UNCLEAR');
    expect(require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js').deliverySignal(r.text)).toBeNull();
  });
});

// DRAFT-RESULT-FIX-1: the advice names the real queue id, a judgement JSON that parses and an allowed next step.
describe('advice texts and the fix round id', () => {
  const isTask = (x: string) => x === 'X-1';

  it('resolveTaskId: the queue id as given, a fix round name <id>-r<N> as its task, an unknown id as null', () => {
    expect(DR.resolveTaskId('X-1', isTask)).toEqual({ id: 'X-1', note: null });
    const r = DR.resolveTaskId('X-1-r2', isTask);
    expect(r.id).toBe('X-1');
    expect(r.note).not.toMatch(/-r\d/);
    expect(DR.resolveTaskId('Y-r1', isTask).id).toBeNull();
    expect(DR.resolveTaskId('', isTask).id).toBeNull();
  });

  it('no advice names --force or a -r<digit> id, and every JSON shown parses', () => {
    const texts = [
      DR.ADVICE.usage('ravenseat'),
      DR.ADVICE.noTask('Z-9'),
      DR.ADVICE.badJudgement(['the judgement file is not JSON: x']),
      DR.ADVICE.draftExists('C:/s/X-1/track-result.md', 'X-1'),
      DR.ADVICE.handKept('C:/s/X-1/track-result.hand.md'),
      ...Object.values(DR.CLAIM_HINT),
    ];
    for (const t of texts) {
      expect(t).not.toMatch(/--force/);
      expect(t).not.toMatch(/-r\d/);
    }
    expect(DR.ADVICE.draftExists('f', 'X-1')).toMatch(/Next: .*--judgement/);
    const shown = DR.ADVICE.badJudgement(['x']).split('A valid judgement file: ')[1];
    const parsed = DR.parseJudgement(shown);
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(DR.buildReport({ id: 'X-1', branch: 'queue/X-1', base: 'main', tip: TIP, commits: [], changed: [], gate: { value: 'TARGETED', run: null }, tests: null, migr: '-', acceptance: ['a'] }, parsed.judgement).warnings).toEqual([]);
  });
});

// DRAFT-OWN-1: who runs the command, and which files are the task's own. The real command is in __tests__/receiveClaimsFlow.test.ts.
describe('callerTask and inOwnFolder', () => {
  const tasks = [{ id: 'W' }, { id: 'V', branch: 'topic/v' }, { id: 'P', picked_by: 'someone' }, { id: 'W-r7' }];
  const isTask = (x: string) => tasks.some((t) => t.id === x);
  const from = (answer: string[] | null, inRepo: unknown = { top: 'x' }) => callerTask(tasks, { cwd: os.tmpdir(), ask: () => answer, inRepo: () => inRepo });

  it('a linked worktree is limited to the task of its branch; the main checkout, a hand run and no repository are not', () => {
    expect(from(['/r/.git/worktrees/w', '/r/.git', 'refs/heads/queue/W'])).toEqual({ id: 'W' });
    expect(from(['/r/.git/worktrees/w', '/r/.git', 'refs/heads/topic/v'])).toEqual({ id: 'V' });
    expect(from(['/r/.git/worktrees/w', '/r/.git', 'refs/heads/queue/P'])).toEqual({ any: true });
    expect(from(['.git', '.git', 'refs/heads/queue/W'])).toEqual({ any: true });
    expect(from(null, null)).toEqual({ any: true });
  });

  it('no task is known on a detached HEAD, another branch, or when git fails inside a repository', () => {
    expect(from(['/r/.git/worktrees/w', '/r/.git', 'HEAD'])).toEqual({ id: null });
    expect(from(['/r/.git/worktrees/w', '/r/.git', 'refs/heads/queue/gone'])).toEqual({ id: null });
    expect(from(null)).toEqual({ id: null });
    expect(from([])).toEqual({ id: null });
  });

  describe('the own folder', () => {
    let root = '';
    beforeEach(() => {
      root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-own-unit-')));
      for (const d of ['W', 'V']) fs.mkdirSync(path.join(root, d));
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const own = (...parts: string[]) => inOwnFolder([root, ...parts].join(path.sep), [root], 'W', isTask);

    it('is <id>/ and <id>-r<N>/, there or not yet; never another task, the root itself or a way out with ..', () => {
      expect(own('W', 'track-result.md')).toBe(true);
      expect(own('W-r2', 'sub', 'x.md')).toBe(true);
      expect(own('V', '..', 'W', 'x.md')).toBe(true);
      expect(own('V', 'track-result.md')).toBe(false);
      expect(own('W', '..', 'V', 'track-result.md')).toBe(false);
      expect(own('W', '..', '..', 'x.md')).toBe(false);
      expect(own('prompt-W.md')).toBe(false);
      expect(own('W')).toBe(false);
      expect(own('W-r7', 'track-result.md')).toBe(false); // a task of its own, not a fix round of W
      expect(own('W-rx', 'track-result.md')).toBe(false);
    });

    it('the refusal names the root of the current round, never an older one', () => {
      const [old, now] = [path.join(root, 'older'), path.join(root, 'round')];
      const text = (out: boolean) => outsideText({ file: 'x.md', id: 'W', roots: [old, now], out });
      expect(text(false)).toMatch(/^Nothing written: x\.md is outside the work folder of W\. Run: \S.* draft-result W --scratchpad "/);
      expect(text(false).endsWith(`--scratchpad "${now}"`)).toBe(true);
      expect(text(true).endsWith(`without --out, or name a file in ${path.join(now, 'W')}`)).toBe(true);
    });

    // REVIEW-2612-REST-1: the roots come from the task, never from the --scratchpad the caller names.
    it('its roots are the scratchpad saved on the task, its work root and the root of the current round; any other is outside', () => {
      const at = (name: string) => path.join(root, name);
      const task = { id: 'W', scratchpad: at('saved'), attempts: [{ id: 'a1', work_root: at('older') }, { id: 'a2', work_root: at('round') }] };
      const roots = ownRoots(task, (saved: string) => (saved === at('saved') ? at('work') : saved));
      const inside = (name: string) => inOwnFolder(path.join(at(name), 'W', 'track-result.md'), roots, 'W', isTask);
      expect(['saved', 'work', 'round'].map(inside)).toEqual([true, true, true]);
      expect(['older', 'elsewhere'].map(inside)).toEqual([false, false]);
      expect(ownRoots({ id: 'W', scratchpad: at('saved') }, (saved: string) => saved)).toEqual([at('saved'), at('saved')]);
    });

    it('a work root with a random name is only looked for: a new one is made only when the mission names none', () => {
      const at = (name: string) => path.join(root, name);
      const made: string[] = [];
      const random = (_saved: string, o: { make?: boolean } | null = null) => (o?.make === false ? null : (made.push('x'), at('new')));
      expect(ownRoots({ id: 'W', scratchpad: at('saved'), attempts: [{ id: 'a1', work_root: at('round') }] }, random)).toEqual([at('saved'), at('round'), at('round')]);
      expect(made).toEqual([]);
      expect(ownRoots({ id: 'W', scratchpad: at('saved') }, random)).toEqual([at('saved'), at('new')]);
      expect(made).toEqual(['x']);
      expect(workRootOf({ id: 'W' }, at('saved'), (saved: string) => saved)).toBe(at('saved'));
      expect(workRootOf({ id: 'W', attempts: [{ id: 'a1', work_root: at('round') }] }, at('saved'), random)).toBe(at('round'));
      expect(workRootOf({ id: 'W' }, at('saved'), random)).toBe(at('new'));
    });

    it('the default folder is the newest fix round, never the folder of another task named <id>-r<N>', () => {
      for (const d of ['W-r1', 'W-r2', 'W-r7']) fs.mkdirSync(path.join(root, d));
      expect(trackFolder(root, 'W', isTask)).toBe(path.join(root, 'W-r2'));
    });

    it('follows a link before it compares, also one to a file or folder that is not there', () => {
      fs.symlinkSync(path.join(root, 'V'), path.join(root, 'W', 'link'), 'junction');
      fs.symlinkSync(path.join(root, 'gone'), path.join(root, 'W', 'nowhere'), 'junction');
      expect(own('W', 'link', 'track-result.md')).toBe(false);
      expect(own('W', 'nowhere', 'track-result.md')).toBe(false);
      expect(own('V', '..', 'W', 'link', 'track-result.md')).toBe(false);
    });

    it.runIf(process.platform === 'win32')('the case of the path does not matter on Windows', () => {
      expect(inOwnFolder(path.join(root.toUpperCase(), 'w', 'x.md'), [root.toLowerCase()], 'W', isTask)).toBe(true);
    });
  });
});

describe('the Claude mission lists the queue commands the push guard allows', () => {
  const { missionAddendum, allowedQueueCommands } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/mission.js');
  const { AGENT_QUEUE_COMMANDS } = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

  it('includes draft-result and every command of AGENT_QUEUE_COMMANDS', () => {
    const guards: string = missionAddendum().template.GUARDS.replace(/\n {2}/g, ' ');
    const list = /every queue command except `([^`]*)`/.exec(guards)![1].split(', ');
    expect(list).toContain('draft-result');
    expect(list).toContain('plan show|get|cleanup|inbox'); // inbox: FRICTION-CUT-1, point 7
    expect(list).toEqual(allowedQueueCommands());
    const named = list.flatMap((x) => x.replace(/^read-only /, '').split('/')).map((x) => x.split(' ')[0]);
    for (const name of Object.keys(AGENT_QUEUE_COMMANDS).filter(Boolean)) expect(named).toContain(name);
  });

  it('is built from the list it is given, not a copy', () => {
    expect(allowedQueueCommands({ a: true, '': true, b: ['x', 'y'], c: () => true, e: () => true, d: false })).toEqual([
      'a',
      'b x|y',
      'read-only c/e',
      'add',
      'edit --add-files',
    ]);
  });

  it('every line stays within the width', () => {
    for (const l of missionAddendum().template.GUARDS.split('\n')) expect(l.length).toBeLessThanOrEqual(118);
  });
});
