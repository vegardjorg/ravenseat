// AUDIT-UX-1: friction found running the first scoped audit (AU-SEC-20261211).
// 1) diff names both runs; 2) record lists every shape error in one pass with the expected shape;
// 3) a shallow unit says what evidence would count; 4) record reads a saved agent answer (fenced json block).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as AU from '../../../../plugin/scripts/orchestrator/cli/audit.mjs';

const DAY1 = Date.parse('2026-12-11T10:00:00Z');
const DAY2 = Date.parse('2026-12-12T10:00:00Z');
const FP = 'CWE-862:src/server.js:handleApprove';

let root = '';
let dataDir = '';

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
}

function write(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

const opts = (over: Record<string, unknown> = {}) => ({ root, dataDir, flogRoot: root, maxFiles: 2, ...over });

const covered = (unit: string, items: Record<string, string>, over: Record<string, unknown> = {}) => ({
  unit,
  status: 'covered',
  reviewed: ['src/server.js'],
  steps: 8,
  items,
  ...over,
});

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-ux-'));
  dataDir = path.join(root, 'scripts', '.queue');
  git('init', '-q');
  git('config', 'user.email', 'audit@example.invalid');
  git('config', 'user.name', 'Audit Test');
  git('config', 'core.autocrlf', 'false');
  write('README.md', 'fixture\n');
  write('lib/util.js', 'exports.x = 1;\n');
  write('src/server.js', 'const auth = require("./auth");\nfunction handleApprove(req) {\n  return approve(req.id);\n}\n');
  write('src/auth.js', 'module.exports = {\n  check: (k) => k === process.env.KEY,\n};\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('audit record: every shape error in one pass (AUDIT-UX-1 part 2)', () => {
  it('lists the errors of every finding and every answer at once, with the expected shapes, and writes nothing', () => {
    const run = AU.auditInit(opts({ now: DAY1 })).run.id;
    AU.auditNext(opts({ n: 1, now: DAY1, only: 'sec:src:AUTHZ' }));
    const before = fs.readFileSync(path.join(dataDir, 'audit', run, 'units.json'), 'utf8');
    const bad = {
      unit: 'sec:src:AUTHZ',
      status: 'finding',
      reviewed: ['src/server.js'],
      steps: 9,
      items: {
        'SEC-AUTHZ-01': 'finding',
        'SEC-AUTHZ-02': 'ok@src/auth.js:2',
        'SEC-AUTHZ-03': 'n/a:no browser client',
        'SEC-AUTHZ-04': 'ok@src/server.js:1',
      },
      fingerprints: [FP],
      findings: [
        {
          fingerprint: 'CWE-862:src/server.js:12',
          verdict: 'confirmed',
          title: 'Approve handler does not check the key',
          severity: 'H',
          severity_reason: 'Any local caller can approve a task.',
          checklist_item: 'SEC-AUTHZ-01',
          cwe: 'CWE-862',
          trace: ['src/server.js:2'],
          exploit: 'A local page posts to the approve route.',
          blockers: ['needs a running server'],
        },
      ],
    };
    const other = covered('sec:nope:AUTHZ', { 'SEC-AUTHZ-01': 'ok@src/server.js:1' });
    let msg = '';
    try {
      AU.auditRecord(opts({ answers: [bad, other], now: DAY1 }));
    } catch (e) {
      msg = String((e as Error).message);
    }
    expect(msg).toContain('answers[0]');
    expect(msg).toContain('answers[1]');
    expect(msg).toMatch(/fingerprint must be <CWE or class>:<path>:<symbol>/);
    expect(msg).toMatch(/trace\[0\] must be an object/);
    expect(msg).toMatch(/blockers only on a needs_validation finding/);
    expect(msg).toMatch(/Expected finding shape/);
    expect(msg).toMatch(/Nothing was written/);
    expect(fs.readFileSync(path.join(dataDir, 'audit', run, 'units.json'), 'utf8')).toBe(before);
  });
});

describe('audit record: a shallow unit says what evidence would count (AUDIT-UX-1 part 3)', () => {
  it('all n/a items: the reason points to not_applicable and to ok@file:line evidence', () => {
    AU.auditNext(opts({ n: 1, now: DAY1, only: 'sec:src:AUTHN' }));
    const r = AU.auditRecord(
      opts({
        now: DAY1,
        answers: covered('sec:src:AUTHN', {
          'SEC-AUTHN-01': 'n/a:no login',
          'SEC-AUTHN-02': 'n/a:no login',
          'SEC-AUTHN-03': 'n/a:no login',
          'SEC-AUTHN-04': 'n/a:no login',
        }),
      }),
    );
    expect(r.recorded[0]).toMatchObject({ unit: 'sec:src:AUTHN', state: 'deferred', shallow: true });
    expect(r.shallowReasons[r.recorded[0].unit]).toMatch(/not_applicable/);
    expect(r.shallowReasons[r.recorded[0].unit]).toMatch(/ok@<file>:<line>/);
  });

  it('too few steps: the reason says how many steps count', () => {
    AU.auditNext(opts({ n: 1, now: DAY1, only: 'sec:src:ISOLATION' }));
    const items = Object.fromEntries(
      (AU.loadChecklist({ root }).sections.find((s: { id: string }) => s.id === 'ISOLATION')?.items ?? []).map((i: { id: string }) => [
        i.id,
        'ok@src/server.js:2',
      ]),
    );
    expect(Object.keys(items).length).toBeGreaterThan(0);
    const r = AU.auditRecord(opts({ now: DAY1, answers: covered('sec:src:ISOLATION', items, { steps: 1 }) }));
    expect(r.recorded[0].shallow).toBe(true);
    expect(r.shallowReasons[r.recorded[0].unit]).toMatch(/at least \d+ agent steps/);
  });
});

describe('audit record reads a saved agent answer (AUDIT-UX-1 part 4)', () => {
  it('takes the fenced json block out of the whole answer text', () => {
    const text = 'AUDIT units=1 covered=1 finding=0 blocked=0\n\n```json\n{"unit":"sec:x:AUTHZ","status":"blocked","reason":"no access"}\n```\nHARDENING: none\n';
    expect(AU.parseAnswers(text)).toEqual([{ unit: 'sec:x:AUTHZ', status: 'blocked', reason: 'no access' }]);
  });
});

describe('audit diff names both runs (AUDIT-UX-1 part 1)', () => {
  it('the first line is "<old> -> <new>:", never an empty second id', () => {
    write('src/server.js', 'const auth = require("./auth");\nfunction handleApprove(req) {\n  if (!auth.check(req.key)) throw 0;\n  return approve(req.id);\n}\n');
    git('commit', '-q', '-am', 'change');
    const run2 = AU.auditInit(opts({ now: DAY2 })).run.id;
    const d = AU.auditDiff(opts({}));
    expect(AU.diffText(d).split('\n')[0]).toMatch(new RegExp(`^AU-SEC-20261211 -> ${run2}: new `));
    expect(Array.isArray(d.new)).toBe(true);
  });
});
