// =============================================================
// auditFlow.test.ts: `ravenseat audit` end to end on a fixture git repo (cli/audit.mjs, AU-2): init builds the unit
// map, next hands out units within a cap and a token budget, record refuses a half answer as a whole, a thin answer is
// shallow (never covered), resume continues where a session stopped, a confirmed finding also lands in the finding log
// with stage audit, a re-run carries unchanged units, diff calls a fixed finding fixed only after a re-check, and the
// report and SARIF are derived. Also the shipped checklist: every item has an id, CWE, ASVS ref and a version.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as AU from '../../../../plugin/scripts/orchestrator/cli/audit.mjs';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLog.js');

const CHECKLIST = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'audit-checklists', 'security.json');
const DAY1 = Date.parse('2026-12-11T10:00:00Z');
const DAY2 = Date.parse('2026-12-12T10:00:00Z');
const FP = 'CWE-862:src/server.js:handleApprove';

let root = '';
let dataDir = '';

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnvNoGit() });
}

function write(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

const opts = (over: Record<string, unknown> = {}) => ({ root, dataDir, flogRoot: root, maxFiles: 2, ...over });

const authzCovered = (unit: string, file: string, over: Record<string, unknown> = {}) => ({
  unit,
  status: 'covered',
  reviewed: [file],
  steps: 8,
  items: {
    'SEC-AUTHZ-01': `ok@${file}:1`,
    'SEC-AUTHZ-02': `ok@${file}:2`,
    'SEC-AUTHZ-03': `ok@${file}:1`,
    'SEC-AUTHZ-04': 'n/a:no request bodies',
  },
  ...over,
});

const srcFinding = () => ({
  unit: 'sec:src:AUTHZ',
  status: 'finding',
  reviewed: ['src/server.js', 'src/auth.js'],
  steps: 9,
  agent: 'rv-1',
  items: {
    'SEC-AUTHZ-01': 'finding',
    'SEC-AUTHZ-02': 'ok@src/auth.js:2',
    'SEC-AUTHZ-03': 'n/a:no browser client',
    'SEC-AUTHZ-04': 'ok@src/server.js:1',
  },
  fingerprints: [FP],
  findings: [
    {
      fingerprint: FP,
      verdict: 'confirmed',
      title: 'Approve handler does not check the key',
      severity: 'H',
      severity_reason: 'Any local caller can approve a task.',
      checklist_item: 'SEC-AUTHZ-01',
      cwe: 'CWE-862',
      class: 'access-control',
      trace: [
        { kind: 'entrypoint', file: 'src/server.js', line: 2, note: 'approve route' },
        { kind: 'sink', file: 'src/server.js', line: 3, note: 'writes approved' },
      ],
      exploit: 'A local page posts to the approve route and the task is approved.',
      fix: 'Check the key before the handler runs.',
    },
  ],
});

function units(runId: string) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'audit', runId, 'units.json'), 'utf8')) as {
    id: string;
    state: string;
    shallow?: boolean;
    carried?: boolean;
  }[];
}
const stateOf = (runId: string, id: string) => units(runId).find((u) => u.id === id)?.state;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-flow-'));
  dataDir = path.join(root, 'scripts', '.queue');
  git('init', '-q');
  git('config', 'user.email', 'audit@example.invalid');
  git('config', 'user.name', 'Audit Test');
  git('config', 'core.autocrlf', 'false');
  write('main.js', 'fixture\nsecond line\n');
  write('src/server.js', 'const auth = require("./auth");\nfunction handleApprove(req) {\n  return approve(req.id);\n}\n');
  write('src/auth.js', 'module.exports = {\n  check: (k) => k === process.env.KEY,\n};\n');
  write('lib/util.js', 'exports.x = 1;\nexports.y = 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('the shipped security checklist', () => {
  it('has a version, a pinned ASVS version, and per item an id, CWE ids, an ASVS ref and a version (acceptance 2)', () => {
    const c = JSON.parse(fs.readFileSync(CHECKLIST, 'utf8'));
    expect(c.lens).toBe('security');
    expect(c.version).toBe('1.0.0');
    expect(c.asvs_version).toMatch(/^\d+\.\d+(\.\d+)?$/);
    expect(c.sections.length).toBeGreaterThanOrEqual(8);
    const ids = new Set<string>();
    for (const s of c.sections) {
      expect(s.id).toMatch(/^[A-Z][A-Z0-9_]{1,31}$/);
      expect(s.items.length).toBeGreaterThan(0);
      for (const it of s.items) {
        expect(it.id, it.id).toMatch(new RegExp(`^SEC-${s.id}-[0-9]{2}$`));
        expect(ids.has(it.id), `${it.id} twice`).toBe(false);
        ids.add(it.id);
        expect(it.cwe.length, it.id).toBeGreaterThan(0);
        for (const cwe of it.cwe) expect(cwe, it.id).toMatch(/^CWE-[1-9][0-9]*$/);
        expect(it.asvs, it.id).toMatch(/^V[0-9]+\.[0-9]+\.[0-9]+$/);
        expect(it.version, it.id).toMatch(/^\d+\.\d+\.\d+$/);
        expect(String(it.text).length, it.id).toBeGreaterThan(20);
      }
    }
  });

  it('loads with a stable hash, and a project file adds items but cannot reuse a shipped id', () => {
    const a = AU.loadChecklist({ root, lens: 'security' });
    expect(a.version).toBe('1.0.0');
    expect(a.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(AU.loadChecklist({ root, lens: 'security' }).hash).toBe(a.hash);
    const extra = path.join(root, 'docs', 'queue', 'audit-checklists', 'security.json');
    fs.mkdirSync(path.dirname(extra), { recursive: true });
    fs.writeFileSync(extra, JSON.stringify({ sections: [{ id: 'AUTHZ', items: [{ id: 'SEC-AUTHZ-01', text: 'x'.repeat(30), cwe: ['CWE-1'], asvs: 'V1.1.1', version: '1.0.0' }] }] }));
    expect(() => AU.loadChecklist({ root, lens: 'security' })).toThrow(/SEC-AUTHZ-01/);
    fs.rmSync(path.join(root, 'docs'), { recursive: true, force: true });
  });
});

describe('queue.mjs audit (spawned in a fixture repo): flags, and the bridge lands in the project log', () => {
  const QUEUE = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let repo = '';
  let answerDir = '';
  const env = () => {
    const e: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(e)) if (k.startsWith('QUEUE_')) delete e[k];
    return e;
  };
  const cli = (...args: string[]) => {
    const r = execFileSync(process.execPath, [QUEUE, 'audit', ...args, '--json'], { cwd: repo, env: env(), encoding: 'utf8' });
    return JSON.parse(r);
  };

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-cli-'));
    answerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-answer-'));
    const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: cleanEnvNoGit() });
    g('init', '-q');
    g('config', 'user.email', 'audit@example.invalid');
    g('config', 'user.name', 'Audit Test');
    g('config', 'core.autocrlf', 'false');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'server.js'), 'const auth = 1;\nfunction handleApprove(req) {\n  return approve(req.id);\n}\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'fixture');
  });

  afterAll(() => {
    for (const d of [repo, answerDir]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('init, next --n/--tokens/--unit and record <file> parse their flags; the confirmed finding is in the repo\'s finding log', () => {
    const init = cli('init', '--exclude', 'nothing/**', '--exclude', '*.txt');
    expect(init.run).toMatch(/^AU-SEC-\d{8}$/);
    expect(init.units).toBe(8);
    expect(init.excluded).toBe(0);

    const capped = cli('next', '--n', '2', '--tokens', '999999');
    expect(capped.units.map((u: { id: string }) => u.id)).toEqual(['sec:.:AUTHZ', 'sec:.:AUTHN']);
    expect(capped.stop).toBe('cap');
    const budget = cli('next', '--n', '5', '--tokens', '10');
    expect(budget.units).toHaveLength(1);
    expect(budget.overBudget).toBe(true);
    expect(cli('resume').reset).toHaveLength(3);
    expect(cli('next', '--unit', 'sec:.:AUTHZ').units.map((u: { id: string }) => u.id)).toEqual(['sec:.:AUTHZ']);

    const answer = { ...srcFinding(), unit: 'sec:.:AUTHZ', reviewed: ['src/server.js'], items: { ...srcFinding().items, 'SEC-AUTHZ-02': 'ok@src/server.js:2' } };
    const file = path.join(answerDir, 'answer.json');
    fs.writeFileSync(file, JSON.stringify(answer));
    const rec = cli('record', file);
    expect(rec.recorded).toEqual([{ unit: 'sec:.:AUTHZ', state: 'finding', shallow: false }]);
    expect(rec.bridged).toHaveLength(1);
    const rows = FL.read(repo).rows.filter((x: { caught_by: string }) => x.caught_by === 'review:audit');
    expect(rows.map((x: { id: string; stage: string }) => [x.id, x.stage])).toEqual([[rec.bridged[0], 'audit']]);
  });

  it('init --exclude <glob> reaches auditInit (a positive excluded count, fewer units); a missing glob is a usage error', () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-cli-excl-'));
    try {
      const g = (...args: string[]) => execFileSync('git', args, { cwd: own, stdio: 'ignore', env: cleanEnvNoGit() });
      g('init', '-q');
      g('config', 'user.email', 'audit@example.invalid');
      g('config', 'user.name', 'Audit Test');
      g('config', 'core.autocrlf', 'false');
      for (const [rel, text] of [['src/server.ts', 'export const a = 1;\n'], ['web/a.js', 'x();\n'], ['web/b.js', 'y();\n']]) {
        fs.mkdirSync(path.dirname(path.join(own, rel)), { recursive: true });
        fs.writeFileSync(path.join(own, rel), text);
      }
      g('add', '-A');
      g('commit', '-q', '-m', 'fixture');
      const run = (...args: string[]) =>
        spawnSync(process.execPath, [QUEUE, 'audit', 'init', ...args], { cwd: own, env: env(), encoding: 'utf8' });
      const json = (...args: string[]) => {
        const r = run(...args, '--json');
        expect(r.status, r.stderr).toBe(0);
        return JSON.parse(r.stdout);
      };
      // Three files over a cap of two: the parts src and web, 2 x 8 units.
      const all = json('--max-files', '2');
      expect(all.excluded).toBe(0);
      expect(all.units).toBe(16);
      // Without the two .js files the tree fits the cap: one part, 8 units.
      const some = json('--max-files', '2', '--exclude', '*.js');
      expect(some.excluded).toBe(2);
      expect(some.units).toBeLessThan(all.units);
      expect(some.units).toBe(8);
      for (const bad of [['--exclude'], ['--exclude', '--json'], ['src', '--exclude', '--max-files', '2']]) {
        const r = run(...bad);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/--exclude needs a glob/);
      }
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
    }
  });
});

describe('ravenseat audit, end to end on a fixture repo (acceptance 1 and 3)', () => {
  let run1 = '';

  it('init builds the unit map: part x section, all planned, with the checklist version and hash', () => {
    const r = AU.auditInit(opts({ now: DAY1 }));
    run1 = r.run.id;
    expect(run1).toBe('AU-SEC-20261211');
    expect(r.run.checklist.version).toBe('1.0.0');
    expect(Object.keys(r.run.parts).sort()).toEqual(['.', 'lib', 'src']);
    const list = units(run1);
    expect(list).toHaveLength(3 * 8);
    expect(list.every((u) => u.state === 'planned')).toBe(true);
    expect(fs.readFileSync(path.join(dataDir, 'audit', run1, 'log.jsonl'), 'utf8')).toMatch(/"event":"run-start"/);
  });

  it('next hands out the first planned units within the cap and marks them in progress', () => {
    const r = AU.auditNext(opts({ n: 2, now: DAY1 }));
    expect(r.units.map((u: { id: string }) => u.id)).toEqual(['sec:.:AUTHZ', 'sec:lib:AUTHZ']);
    expect(r.stop).toBe('cap');
    expect(r.units[0].items.map((i: { id: string }) => i.id)).toEqual(['SEC-AUTHZ-01', 'SEC-AUTHZ-02', 'SEC-AUTHZ-03', 'SEC-AUTHZ-04']);
    expect(stateOf(run1, 'sec:.:AUTHZ')).toBe('in_progress');
  });

  it('record refuses a half answer as a whole: nothing is written', () => {
    const before = fs.readFileSync(path.join(dataDir, 'audit', run1, 'units.json'), 'utf8');
    const half = authzCovered('sec:.:AUTHZ', 'main.js');
    delete (half.items as Record<string, string>)['SEC-AUTHZ-04'];
    expect(() => AU.auditRecord(opts({ answers: [authzCovered('sec:lib:AUTHZ', 'lib/util.js'), half], now: DAY1 }))).toThrow(/missing SEC-AUTHZ-04/);
    expect(fs.readFileSync(path.join(dataDir, 'audit', run1, 'units.json'), 'utf8')).toBe(before);
  });

  it('record stores a whole answer; resume puts the unanswered unit back and next continues there', () => {
    const r = AU.auditRecord(opts({ answers: authzCovered('sec:.:AUTHZ', 'main.js'), now: DAY1 }));
    expect(r.recorded).toEqual([{ unit: 'sec:.:AUTHZ', state: 'covered', shallow: false }]);
    // The session ends here; sec:lib:AUTHZ was handed out but never answered.
    const res = AU.auditResume(opts({ now: DAY1 }));
    expect(res.reset).toEqual(['sec:lib:AUTHZ']);
    expect(stateOf(run1, 'sec:lib:AUTHZ')).toBe('planned');
    const n = AU.auditNext(opts({ n: 2, now: DAY1 }));
    expect(n.units.map((u: { id: string }) => u.id)).toEqual(['sec:lib:AUTHZ', 'sec:src:AUTHZ']);
    expect(stateOf(run1, 'sec:.:AUTHZ')).toBe('covered');
  });

  it('an all-ok answer after very few steps is shallow, never covered', () => {
    const r = AU.auditRecord(opts({ answers: authzCovered('sec:lib:AUTHZ', 'lib/util.js', { steps: 1 }), now: DAY1 }));
    expect(r.recorded[0]).toEqual({ unit: 'sec:lib:AUTHZ', state: 'deferred', shallow: true });
    const u = units(run1).find((x) => x.id === 'sec:lib:AUTHZ');
    expect(u?.shallow).toBe(true);
    expect(u?.state).not.toBe('covered');
  });

  it('evidence outside the unit counts as none: most items without it is shallow too', () => {
    AU.auditNext(opts({ n: 1, now: DAY1, only: 'sec:lib:AUTHN' }));
    const answer = {
      unit: 'sec:lib:AUTHN',
      status: 'covered',
      reviewed: ['lib/util.js'],
      steps: 12,
      items: {
        'SEC-AUTHN-01': 'ok@lib/util.js:1',
        'SEC-AUTHN-02': 'ok@lib/util.js:99',
        'SEC-AUTHN-03': 'ok@src/auth.js:1',
        'SEC-AUTHN-04': 'ok@lib/util.js:400',
      },
    };
    expect(AU.auditRecord(opts({ answers: answer, now: DAY1 })).recorded[0].shallow).toBe(true);
  });

  it('a confirmed finding lands in findings.json and in the finding log with stage audit (acceptance 3)', () => {
    const r = AU.auditRecord(opts({ answers: srcFinding(), now: DAY1 }));
    expect(r.recorded[0].state).toBe('finding');
    expect(r.bridged).toHaveLength(1);
    const findings = JSON.parse(fs.readFileSync(path.join(dataDir, 'audit', run1, 'findings.json'), 'utf8'));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ fingerprint: FP, first_seen: run1, last_seen: run1, finding_log: r.bridged[0] });
    const rows = FL.read(root).rows.filter((x: { caught_by: string }) => x.caught_by === 'review:audit');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: r.bridged[0], stage: 'audit', severity: 'H', class: 'access-control' });
    expect(rows[0].where.files).toEqual(['src/server.js']);
    expect(FL.STAGES).toContain('audit');
  });

  it('next stops cleanly at the token budget', () => {
    const r = AU.auditNext(opts({ n: 10, tokens: 2600, now: DAY1 }));
    expect(r.units).toHaveLength(1);
    expect(r.stop).toBe('budget');
    AU.auditResume(opts({ now: DAY1 }));
  });

  it('report and SARIF are derived from the run: honest coverage, the shallow list, a valid SARIF 2.1.0', () => {
    const rep = AU.auditReport(opts({}));
    expect(rep.text).toMatch(/partial/i);
    expect(rep.text).toMatch(/Shallow/);
    expect(rep.text).toContain('sec:lib:AUTHZ');
    expect(rep.text).toContain(FP);
    expect(fs.existsSync(path.join(dataDir, 'audit', run1, 'report.md'))).toBe(true);
    const s = AU.auditSarif(opts({}));
    expect(s.errors).toEqual([]);
    expect(s.doc.version).toBe('2.1.0');
    expect(s.doc.runs[0].results).toHaveLength(1);
    expect(s.doc.runs[0].results[0].ruleId).toBe('SEC-AUTHZ-01');
  });

  it('a re-run carries unchanged units, re-plans changed and shallow ones, and diff calls the fix fixed only after a re-check', () => {
    write('src/server.js', 'const auth = require("./auth");\nfunction handleApprove(req) {\n  if (!auth.check(req.key)) throw new Error("no");\n  return approve(req.id);\n}\n');
    git('commit', '-q', '-am', 'fix approve');
    const r = AU.auditInit(opts({ now: DAY2 }));
    const run2 = r.run.id;
    expect(run2).toBe('AU-SEC-20261212');
    expect(r.run.prior).toBe(run1);
    const u2 = units(run2);
    expect(u2.find((u) => u.id === 'sec:.:AUTHZ')).toMatchObject({ state: 'covered', carried: true });
    expect(u2.find((u) => u.id === 'sec:src:AUTHZ')?.state).toBe('planned');
    expect(u2.find((u) => u.id === 'sec:lib:AUTHZ')?.state).toBe('planned');

    // Before the re-check the finding is not called fixed.
    let d = AU.auditDiff(opts({}));
    expect(d.counts.fixed).toBe(0);
    expect(d.not_rechecked.map((e: { fingerprint: string }) => e.fingerprint)).toEqual([FP]);

    AU.auditNext(opts({ n: 1, now: DAY2, only: 'sec:src:AUTHZ' }));
    AU.auditRecord(
      opts({
        now: DAY2,
        answers: {
          unit: 'sec:src:AUTHZ',
          status: 'covered',
          reviewed: ['src/server.js', 'src/auth.js'],
          steps: 7,
          items: {
            'SEC-AUTHZ-01': 'ok@src/server.js:3',
            'SEC-AUTHZ-02': 'ok@src/auth.js:2',
            'SEC-AUTHZ-03': 'n/a:no browser client',
            'SEC-AUTHZ-04': 'ok@src/server.js:1',
          },
        },
      }),
    );
    d = AU.auditDiff(opts({}));
    expect(d.fixed.map((e: { fingerprint: string }) => e.fingerprint)).toEqual([FP]);
    expect(d.counts.new).toBe(0);
    // The fix wrote no second finding log row.
    expect(FL.read(root).rows.filter((x: { caught_by: string }) => x.caught_by === 'review:audit')).toHaveLength(1);
  });

  it('an open finding stays "not re-checked" over several runs until its file is read again, and is logged once', () => {
    const DAY = 86_400_000;
    const fps = (list: { fingerprint: string }[]) => list.map((e) => e.fingerprint);
    const logged = () => FL.read(root).rows.filter((x: { caught_by: string }) => x.caught_by === 'review:audit').length;
    AU.auditInit(opts({ now: DAY2 + DAY }));
    AU.auditResume(opts({ now: DAY2 + DAY }));
    write('src/server.js', 'const auth = require("./auth");\nfunction handleApprove(req) {\n  return approve(req.id);\n}\n');
    git('commit', '-q', '-am', 'break approve again');
    AU.auditInit(opts({ now: DAY2 + 2 * DAY }));
    AU.auditNext(opts({ n: 1, now: DAY2 + 2 * DAY, only: 'sec:src:AUTHZ' }));
    AU.auditRecord(opts({ now: DAY2 + 2 * DAY, answers: srcFinding() }));
    const before = logged();
    // Two runs in a row where the part changed and nobody read it.
    for (const n of [3, 4]) {
      write('src/auth.js', `module.exports = {\n  check: (k) => k === process.env.KEY${n},\n};\n`);
      git('commit', '-q', '-am', `change ${n}`);
      AU.auditInit(opts({ now: DAY2 + n * DAY }));
      expect([n, fps(AU.auditDiff(opts({})).not_rechecked)]).toEqual([n, [FP]]);
    }
    expect(AU.auditReport(opts({})).text).toContain('not re-checked 1');
    // Found again: still open, not new, and no second row in the finding log.
    AU.auditNext(opts({ n: 1, now: DAY2 + 4 * DAY, only: 'sec:src:AUTHZ' }));
    AU.auditRecord(opts({ now: DAY2 + 4 * DAY, answers: srcFinding() }));
    expect(AU.auditDiff(opts({})).counts).toMatchObject({ new: 0, still_open: 1, not_rechecked: 0 });
    expect(logged()).toBe(before);
  });

  it('a damaged units.json two runs back does not stop init, and the finding of that run is still kept in unchecked', () => {
    const day = (n: number) => DAY2 + n * 86_400_000;
    const change = (n: number) => {
      write('src/auth.js', `module.exports = {\n  check: (k) => k === process.env.KEY${n},\n};\n`);
      git('commit', '-q', '-am', `change ${n}`);
    };
    change(5);
    const older = AU.auditInit(opts({ now: day(5) })).run.prior;
    fs.writeFileSync(path.join(dataDir, 'audit', older, 'units.json'), '[{');
    change(6);
    const { run } = AU.auditInit(opts({ now: day(6) }));
    expect(run.unchecked.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([FP]);
  });

  it('a finding kept in unchecked is fixed when its file is read again and it is gone', () => {
    const now = DAY2 + 6 * 86_400_000;
    expect(AU.auditDiff(opts({})).counts).toMatchObject({ fixed: 0, not_rechecked: 1 });
    AU.auditNext(opts({ n: 1, now, only: 'sec:src:AUTHZ' }));
    AU.auditRecord(opts({ now, answers: authzCovered('sec:src:AUTHZ', 'src/server.js', { reviewed: ['src/server.js', 'src/auth.js'] }) }));
    const d = AU.auditDiff(opts({}));
    expect(d.counts).toMatchObject({ fixed: 1, not_rechecked: 0 });
    expect(d.fixed[0].fingerprint).toBe(FP);
  });

  it('the report counts a shallow unit as shallow only, next to a deferred one', () => {
    const now = DAY2 + 6 * 86_400_000;
    AU.auditNext(opts({ n: 1, now, only: 'sec:lib:AUTHZ' }));
    AU.auditRecord(opts({ now, answers: authzCovered('sec:lib:AUTHZ', 'lib/util.js', { steps: 1 }) }));
    AU.auditNext(opts({ n: 1, now, only: 'sec:lib:AUTHN' }));
    AU.auditRecord(opts({ now, answers: { unit: 'sec:lib:AUTHN', status: 'deferred', reason: 'no time left' } }));
    expect(AU.auditReport(opts({})).text).toContain('shallow 1, blocked 0, deferred 1,');
  });
});

describe('audit init leaves non-code files out of the parts (AU-5)', () => {
  it('excludeRegex: a bare glob matches a name anywhere, a glob with a slash from the root, a folder takes its subtree', () => {
    expect(AU.excludeRegex('*.css').test('web/board.css')).toBe(true);
    expect(AU.excludeRegex('*.css').test('web/board.js')).toBe(false);
    expect(AU.excludeRegex('vendor').test('web/vendor/x.js')).toBe(true);
    expect(AU.excludeRegex('docs/**').test('docs/a/b.txt')).toBe(true);
    expect(AU.excludeRegex('docs/**').test('src/docs/b.txt')).toBe(false);
    expect(AU.excludeRegex('src/**/gen-*.js').test('src/a/b/gen-x.js')).toBe(true);
    expect(AU.excludeRegex('src/**/gen-*.js').test('src/gen-x.js')).toBe(true);
    expect(() => AU.excludeRegex('  ')).toThrow(/--exclude needs a glob/);
  });

  it('excludeRegex: case does not matter, and a Windows path, a leading ./ and a trailing slash read as the plain glob', () => {
    expect(AU.excludeRegex('*.CSS').test('web/board.css')).toBe(true);
    expect(AU.excludeRegex('docs/**').test('Docs/A.txt')).toBe(true);
    for (const glob of ['docs\\api', '.\\docs\\api', './docs/api', 'docs/api/', 'docs\\api\\']) {
      expect([glob, AU.excludeRegex(glob).test('docs/api/x.js')]).toEqual([glob, true]);
      expect([glob, AU.excludeRegex(glob).test('src/docs/api/x.js')]).toEqual([glob, false]);
    }
  });

  it('a re-run with another --exclude plans the part it changes again and carries the part it does not touch', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-excl-rerun-'));
    try {
      const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: cleanEnvNoGit() });
      g('init', '-q');
      g('config', 'user.email', 'audit@example.invalid');
      g('config', 'user.name', 'Audit Test');
      g('config', 'core.autocrlf', 'false');
      for (const rel of ['main.js', 'src/a.js', 'src/b.js', 'lib/x.js']) {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), `one(${JSON.stringify(rel)});\ntwo();\n`);
      }
      g('add', '-A');
      g('commit', '-q', '-m', 'fixture');
      const o = { root: repo, dataDir: path.join(repo, 'scripts', '.queue'), flogRoot: repo, maxFiles: 2 };
      AU.auditInit({ ...o, now: DAY1 });
      for (const only of ['sec:lib:AUTHZ', 'sec:src:AUTHZ']) AU.auditNext({ ...o, n: 1, now: DAY1, only });
      AU.auditRecord({
        ...o,
        now: DAY1,
        answers: [authzCovered('sec:lib:AUTHZ', 'lib/x.js'), authzCovered('sec:src:AUTHZ', 'src/a.js', { reviewed: ['src/a.js', 'src/b.js'] })],
      });
      const rerun = (now: number, exclude: string[]) => {
        const r = AU.auditInit({ ...o, now, exclude });
        const list = JSON.parse(fs.readFileSync(path.join(r.dir, 'units.json'), 'utf8')) as { id: string; state: string; carried?: boolean }[];
        return ['sec:lib:AUTHZ', 'sec:src:AUTHZ'].map((id) => {
          const u = list.find((x) => x.id === id);
          return [id, u?.state, !!u?.carried];
        });
      };
      // The same command again carries both; without src/b.js the src part is another part, so it is planned again.
      expect(rerun(DAY2, [])).toEqual([['sec:lib:AUTHZ', 'covered', true], ['sec:src:AUTHZ', 'covered', true]]);
      expect(rerun(DAY2 + 86_400_000, ['src/b.js'])).toEqual([['sec:lib:AUTHZ', 'covered', true], ['sec:src:AUTHZ', 'planned', false]]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('excludeFiles: the default extension list is case-insensitive; a dotfile without an extension stays', () => {
    const r = AU.excludeFiles(['a/b.CSS', 'a/c.js', 'yarn.lock', 'x.min.js.map', '.env', 'README.md', 'icon.svg'], { globs: [] });
    expect(r.kept).toEqual(['a/c.js', '.env']);
    expect(r.excluded).toEqual(['a/b.CSS', 'yarn.lock', 'x.min.js.map', 'README.md', 'icon.svg']);
  });

  it('a scope with a large .css file gives no oversized part; run.json lists the css path and the --exclude glob', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-excl-'));
    try {
      const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: cleanEnvNoGit() });
      g('init', '-q');
      g('config', 'user.email', 'audit@example.invalid');
      g('config', 'user.name', 'Audit Test');
      g('config', 'core.autocrlf', 'false');
      const put = (rel: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), text);
      };
      put('web/board.css', '.a { color: red; }\n'.repeat(5000));
      put('web/board.js', 'export const x = 1;\n');
      put('web/gen/big.js', 'x();\n'.repeat(5000));
      g('add', '-A');
      g('commit', '-q', '-m', 'fixture');
      const data = path.join(repo, 'scripts', '.queue');
      const r = AU.auditInit({ root: repo, dataDir: data, now: DAY1, maxLines: 100, exclude: ['web/gen/**'] });
      expect(r.oversized).toEqual([]);
      // Without the css file the whole tree fits the cap: one part, the root.
      expect(Object.keys(r.run.parts)).toEqual(['.']);
      expect(r.run.parts['.'].files).toBe(1);
      expect(r.run.excluded.files).toEqual(['web/board.css', 'web/gen/big.js']);
      expect(r.run.excluded.globs).toEqual(['web/gen/**']);
      expect(r.run.excluded.extensions).toContain('css');
      const onDisk = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8'));
      expect(onDisk.excluded.files).toContain('web/board.css');
      // Every unit answered is still not the whole repo: the board and the report use one rule.
      const unitsFile = path.join(r.dir, 'units.json');
      const done = JSON.parse(fs.readFileSync(unitsFile, 'utf8')).map((u: object) => ({ ...u, state: 'not_applicable', reason: 'test' }));
      fs.writeFileSync(unitsFile, JSON.stringify(done));
      const rep = AU.auditReport({ root: repo, dataDir: data });
      expect(rep.complete).toBe(false);
      expect(rep.text).toContain('Left out with --exclude (partial by definition): web/gen/**');
      fs.writeFileSync(path.join(r.dir, 'run.json'), JSON.stringify({ ...onDisk, excluded: { ...onDisk.excluded, globs: [] } }));
      expect(AU.auditReport({ root: repo, dataDir: data }).complete).toBe(true);
      expect(() => AU.auditInit({ root: repo, dataDir: data, now: DAY1, exclude: ['web'] })).toThrow(/is excluded/);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
