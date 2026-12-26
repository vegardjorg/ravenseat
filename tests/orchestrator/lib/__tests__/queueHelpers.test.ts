// =============================================================
// queueHelpers.test.ts: the helper agents (lib/queueHelpers.js) where the rules are enforced.
//
//   - which reviewers a task gets: the fixed ones for the class first (the floor), then the helpers that are on AND hit
//     on class, label, changed path, most of the diff, plan or mission points; a switch in queue.json wins over the config;
//   - an existing config with only `reviewers` (no helpers block) behaves as before for the fixed reviewers;
//   - the measurement per helper (runs, median and sum of minutes, tokens and USD, share, findings) and the empty state;
//   - the board's write (helperSwitchArgs turns { name, enabled } into `ravenseat helpers on|off <name>`, nothing else);
//   - `ravenseat helpers on|off` in queue.mjs against a temporary queue (QUEUE_FOLDER), and the cost from set done keeping the
//     per-agent numbers the measurement reads (sumCost in lib/logic/results.js).
// =============================================================
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OK_GATE, project, registerTempCleanup } from '../../__tests__/helpers/gitSurfaceProject';

registerTempCleanup();

/* eslint-disable @typescript-eslint/no-require-imports */
const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
const AG = require('../../../../plugin/scripts/orchestrator/lib/logic/agents.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js');
/* eslint-enable @typescript-eslint/no-require-imports */

/** The plugin defaults merged with an own config, the way queueConfig.config() does it. */
const conf = (own: object = {}) => KK.merge(KK.STANDARD, own);
const types = (o: object, c: object, x: object = {}) =>
  H.reviewersForTask(o, { config: c, ...x }).map((r: { type: string }) => r.type);

describe('reviewersForTask: the fixed reviewers are the floor, the helpers add to them', () => {
  const c = conf();
  it('K gets nothing, U gets the challenger, D and D+ keep their fixed reviewers', () => {
    expect(types({ class: 'K' }, c)).toEqual([]);
    expect(types({ class: 'U' }, c)).toEqual(['reviewer-challenger']);
    expect(types({ class: 'D' }, c)).toEqual(['reviewer']);
    expect(types({ class: 'D+' }, c)).toEqual(['reviewer', 'reviewer-security']);
  });
  it('labels: bug adds the challenger, visual adds design, both on top of the class floor', () => {
    expect(types({ class: 'D', labels: ['bug'] }, c)).toEqual(['reviewer', 'reviewer-challenger']);
    expect(types({ class: 'K', labels: ['visual'] }, c)).toEqual(['reviewer-design']);
    expect(types({ class: 'D+', labels: ['visual', 'bug'] }, c)).toEqual([
      'reviewer',
      'reviewer-security',
      'reviewer-challenger',
      'reviewer-design',
    ]);
  });
  it('the off helpers (tests, gap, docs) never run, whatever hits', () => {
    const o = { class: 'D', labels: ['bug'], plan: 'PL-1' };
    const t = types(o, c, { changedPaths: ['docs/a.md', 'b.md'], missionText: '1. a\n'.repeat(20) });
    expect(t).not.toContain('reviewer-tests');
    expect(t).not.toContain('reviewer-gap');
    expect(t).not.toContain('reviewer-docs');
  });
  it('each helper gets one line on why it was chosen', () => {
    const r = H.reviewersForTask({ class: 'D', labels: ['visual'] }, { config: c });
    expect(r).toEqual([
      { type: 'reviewer', fixed: true, reasons: ['class D'] },
      { type: 'reviewer-design', fixed: false, reasons: ['label visual'] },
    ]);
  });
});

describe('the conditions: class, label, paths, mostlyPaths, plan, mission points', () => {
  const on = conf({
    helpers: {
      'reviewer-tests': { enabled: true },
      'reviewer-gap': { enabled: true },
      'reviewer-docs': { enabled: true },
      'reviewer-design': { paths: ['app/', 'components/**/*.tsx'] },
    },
  });
  it('tests: class D/D+ or label bug', () => {
    expect(types({ class: 'D+' }, on)).toContain('reviewer-tests');
    expect(types({ class: 'K', labels: ['bug'] }, on)).toContain('reviewer-tests');
    expect(types({ class: 'K' }, on)).not.toContain('reviewer-tests');
  });
  it('design: a changed path under a configured UI path', () => {
    const r = H.reviewersForTask({ class: 'K' }, { config: on, changedPaths: ['app\\x.tsx'] });
    expect(r).toEqual([{ type: 'reviewer-design', fixed: false, reasons: ['changes app/x.tsx'] }]);
    expect(types({ class: 'K' }, on, { changedPaths: ['components/a/b/C.tsx'] })).toContain('reviewer-design');
    expect(types({ class: 'K' }, on, { changedPaths: ['components/a.ts', 'lib/app/x.tsx'] })).not.toContain(
      'reviewer-design',
    );
  });
  it('docs: more than half of the changed files are docs/ or *.md, not exactly half', () => {
    expect(types({ class: 'K' }, on, { changedPaths: ['docs/a.txt', 'README.md', 'x.js'] })).toContain(
      'reviewer-docs',
      'reviewer-light',
    );
    expect(types({ class: 'K' }, on, { changedPaths: ['docs/a.txt', 'x.js'] })).not.toContain('reviewer-docs');
    expect(types({ class: 'K' }, on, { changedPaths: [] })).not.toContain('reviewer-docs');
  });
  it('gap: a plan entry, or at least minMissionItems numbered points', () => {
    expect(types({ class: 'K', plan: 'PL-3' }, on)).toContain('reviewer-gap');
    expect(types({ class: 'K' }, on, { missionText: '1. a\n2) b\n'.repeat(4) })).toContain('reviewer-gap');
    expect(types({ class: 'K' }, on, { missionText: '1. a\n2. b\n3. c\n' })).not.toContain('reviewer-gap');
    expect(H.missionItems('1. a\n  12) b\nnot 3. this\n')).toBe(2);
  });
  it('gap: the criteria of a folded part count for its host, also when the host has none', () => {
    const host = { id: 'HOST', class: 'K' };
    const part = (id: string, n: number, extra: object = {}) => ({ id, status: 'cancelled', folded_into: 'HOST', fold: { part: `HOST.${n}` }, ...extra });
    const gap = (o: object, tasks: object[]) =>
      H.reviewersForTask(o, { config: conf(), queue: { tasks: [o, ...tasks] } }).find((r: { type: string }) => r.type === 'reviewer-gap');
    const two = part('P-1', 1, { acceptance: ['One', 'Two'] });
    expect(gap(host, [two])).toEqual({ type: 'reviewer-gap', fixed: false, acceptance: true, reasons: ['acceptance: 2 criteria (2 in folded parts)'] });
    expect(gap({ ...host, acceptance: ['Own'] }, [two]).reasons).toEqual(['acceptance: 3 criteria (2 in folded parts)']);
    // Not a part of this host, done with it already, or without criteria: nothing to check.
    expect(gap(host, [{ ...two, folded_into: 'OTHER' }, { ...two, id: 'P-2', status: 'done' }, part('P-3', 3)])).toBeUndefined();
  });
  it('no condition = never runs, even when on', () => {
    const c = conf({ helpers: { 'my-helper': { enabled: true } } });
    expect(types({ class: 'D', labels: ['bug'] }, c)).not.toContain('my-helper');
    expect(H.conditionText(H.helperSetup(c)['my-helper'])).toMatch(/never runs/);
  });
});

describe('the register is open: builtin and custom helpers are treated alike', () => {
  const c = conf({
    helpers: {
      'my-db-check': {
        enabled: true,
        labels: ['db'],
        path: '.claude\\agents\\my-db-check.md',
        sha256: 'AB'.repeat(32),
        title: 'DB check',
        text: 'Checks the migrations.',
      },
      'reviewer-docs': { source: 'custom', path: 'agents/docs.md' },
    },
  });
  it('source is builtin for the shipped agents and custom (with path and sha256) for the rest', () => {
    const s = H.helperSetup(c);
    expect(s['reviewer-design']).toMatchObject({ source: 'builtin', path: null, sha256: null });
    expect(s['my-db-check']).toMatchObject({
      source: 'custom',
      path: '.claude/agents/my-db-check.md',
      sha256: 'ab'.repeat(32),
      title: 'DB check',
      text: 'Checks the migrations.',
    });
    // An explicit source wins; an invalid hash is not kept.
    expect(s['reviewer-docs']).toMatchObject({ source: 'custom', path: 'agents/docs.md', sha256: null });
    expect(H.helperSetup(conf({ helpers: { x: { sha256: 'nope' } } })).x.sha256).toBeNull();
  });
  it('a custom helper that is approved for its file is selected, switched and measured exactly like a builtin one', () => {
    // The approval lives in queue.json (ravenseat helpers approve), bound to the file's sha256; `hashes` is the file now.
    const sha = 'ab'.repeat(32);
    const approved = { 'my-db-check': { approved_sha256: sha, approved_path: '.claude/agents/my-db-check.md' } };
    const hashes = { 'my-db-check': sha, 'reviewer-docs': null };
    expect(types({ class: 'K', labels: ['db'] }, c, { queue: { helpers: approved }, hashes })).toEqual(['my-db-check']);
    expect(
      types({ class: 'K', labels: ['db'] }, c, {
        queue: { helpers: { 'my-db-check': { ...approved['my-db-check'], enabled: false } } },
        hashes,
      }),
    ).toEqual([]);
    expect(H.parseSwitch('off', 'my-db-check', c)).toEqual({ name: 'my-db-check', enabled: false });
    expect(H.allReviewerTypes(c)).toContain('my-db-check');
    const row = H.helperRows(c, { helpers: approved }, { hashes }).find((r: { name: string }) => r.name === 'my-db-check');
    expect(row).toMatchObject({
      source: 'custom',
      enabled: true,
      review: 'approved',
      canEnable: true,
      measurement: 'No runs yet',
      when: 'When: label db.',
    });
    // Without an approval (or without the file checked) the same config selects nothing (helperCustom.test.ts).
    expect(types({ class: 'K', labels: ['db'] }, c)).toEqual([]);
  });
});

describe('switches and backward compatibility', () => {
  it('a switch in queue.json wins over the config, in both directions', () => {
    const c = conf();
    expect(types({ class: 'U' }, c, { queue: { helpers: { 'reviewer-challenger': { enabled: false } } } })).toEqual(
      [],
    );
    expect(
      types({ class: 'D' }, c, { queue: { helpers: { 'reviewer-tests': { enabled: true } } } }),
    ).toEqual(['reviewer', 'reviewer-tests']);
    // Not a boolean: ignored.
    expect(types({ class: 'U' }, c, { queue: { helpers: { 'reviewer-challenger': { enabled: 'no' } } } })).toEqual([
      'reviewer-challenger',
    ]);
  });
  it('an old config with its own reviewers per class keeps them as fixed, also a helper listed there', () => {
    const c = conf({ reviewers: { U: ['reviewer-challenger'], D: ['reviewer', 'reviewer-security'] } });
    const off = { helpers: { 'reviewer-challenger': { enabled: false } } };
    // Listed in reviewers.U: fixed for U, the switch does not stop it there; it is also not listed twice.
    expect(H.reviewersForTask({ class: 'U' }, { config: c, queue: off })).toEqual([
      { type: 'reviewer-challenger', fixed: true, reasons: ['class U'] },
    ]);
    expect(types({ class: 'U' }, c)).toEqual(['reviewer-challenger']);
    expect(types({ class: 'D' }, c)).toEqual(['reviewer', 'reviewer-security']);
    // D+ comes from the plugin default (objects are merged field by field).
    expect(types({ class: 'D+' }, c)).toEqual(['reviewer', 'reviewer-security']);
    expect(H.fixedClasses(c, 'reviewer-challenger')).toEqual(['U']);
  });
  it('without a config at all the plugin defaults apply (the logic modules fall back to them)', () => {
    expect(H.fixedFor({}, 'D+')).toEqual(['reviewer', 'reviewer-security']);
    expect(types({ class: 'U' }, {})).toEqual([]);
  });
  it('allReviewerTypes has the fixed ones and every helper, on or off (cost, read guard)', () => {
    expect(H.allReviewerTypes(conf())).toEqual([
      'reviewer',
      'reviewer-security',
      'reviewer-challenger',
      'reviewer-design',
      'reviewer-tests',
      'reviewer-gap',
      'reviewer-docs',
      'reviewer-light',
      // The intake triage helper (phase intake): counted for the cost, never a reviewer.
      'triage',
    ]);
    expect(AG.reviewerTypes()).toEqual(expect.arrayContaining(['reviewer-docs', 'reviewer-challenger']));
    expect(RES.taskAgentTypes()).toEqual(expect.arrayContaining(['track', 'track-d', 'reviewer-gap']));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const V = require('../../../../plugin/scripts/orchestrator/lib/trackGuard.js');
    expect([...V.readRules({}, {}).types]).toEqual(expect.arrayContaining(['reviewer-challenger', 'reviewer-design']));
  });
  it('the review package lists the reviewers with a "why" line each', () => {
    const s = RES.reviewPackageIndex({
      o: { id: 'A-1', class: 'D', title: 'x' },
      branch: 'queue/A-1',
      stat: '',
      base: 'main',
      migrFolder: null,
      files: { mission: true },
      reviewers: H.reviewersForTask({ class: 'D', labels: ['visual'] }, { config: conf() }),
    });
    expect(s).toContain('## Reviewers');
    expect(s).toContain('- `reviewer`: fixed for the class. why: class D');
    expect(s).toContain('- `reviewer-design`: helper agent. why: label visual');
    expect(s).toContain('`mission.md`');
  });
  // R5 (2026-11-08): a track chose a public API behaviour itself, wrote it under Assumptions, and nobody read it.
  it('the Assumptions section is read to the next heading, and "none" counts as empty', () => {
    const report = '## Owner questions\nnone\n\n## Assumptions\n- parse throws on bad input\n- keeps the old file name\n\n## Gates\nall green';
    expect(RES.assumptionSection(report)).toBe('- parse throws on bad input\n- keeps the old file name');
    expect(RES.assumptionSection('## Assumptions\nNone.\n## Gates\nx')).toBeNull();
    expect(RES.assumptionSection('## Assumptions\n- none\n')).toBeNull();
    expect(RES.assumptionSection('## Gates\nall green')).toBeNull();
    expect(RES.assumptionSection(null)).toBeNull();
    expect(RES.assumptionSection(`## Assumptions\n${'x'.repeat(5000)}`)!.length).toBe(1500);
  });
  it('the review package carries the assumptions with the "should have asked" note, and leaves the section out without them', () => {
    const base = { o: { id: 'A-1', class: 'K', title: 'x' }, branch: 'queue/A-1', stat: '', base: 'main', migrFolder: null, files: {} };
    const s = RES.reviewPackageIndex({ ...base, assumptions: '- parse throws on bad input' });
    expect(s).toContain("## The track's assumptions");
    expect(s).toContain('should have asked');
    expect(s).toContain('- parse throws on bad input');
    expect(RES.reviewPackageIndex(base)).not.toContain("## The track's assumptions");
  });
});

describe('the measurement per helper', () => {
  const agent = (type: string, usd: number, minutes?: number, tokens?: number, findings?: object) => ({
    agent: `${type}-${usd}`,
    type,
    usd,
    ...(minutes != null ? { minutes } : {}),
    ...(tokens != null ? { tokens } : {}),
    ...(findings ? { findings } : {}),
  });
  const queue = {
    tasks: [
      {
        id: 'A',
        status: 'done',
        done: '2026-10-20T10:00:00Z',
        cost: {
          usd: 10,
          agents: [agent('track', 7), agent('reviewer-challenger', 3, 6, 300_000, { H: 1, M: 0, L: 2 })],
        },
      },
      {
        id: 'B',
        status: 'done',
        done: '2026-10-25T10:00:00Z',
        cost: {
          usd: 20,
          agents: [agent('track-d', 19), agent('reviewer-challenger', 1, 2, 100_000, { H: 0, M: 1, L: 0 })],
        },
      },
      // An older task measured before the per-agent fields: a run with USD only.
      { id: 'C', status: 'done', done: '2026-10-26T10:00:00Z', cost: { usd: 5, agents: [agent('reviewer-challenger', 1)] } },
      // Not done: not counted.
      { id: 'D', status: 'review', cost: { usd: 9, agents: [agent('reviewer-challenger', 9, 9, 9)] } },
    ],
  };
  it('runs, median and sum of minutes, tokens and USD, share of the task cost and findings per run', () => {
    const s = H.helperStatistics(queue, ['reviewer-challenger'])['reviewer-challenger'];
    expect(s.runs).toBe(3);
    expect(s.tasks).toBe(3);
    expect(s.minutes).toEqual({ n: 2, median: 4, sum: 8 });
    expect(s.tokens).toEqual({ n: 2, median: 200_000, sum: 400_000 });
    expect(s.usd).toEqual({ n: 3, median: 1, sum: 5 });
    expect(s.sharePct).toBe(14.3); // 5 of 35
    expect(s.findings).toEqual({ H: 1, M: 1, L: 2, reviewed: 2, perRun: 2 });
    expect(H.measurementText(s)).toContain('3 run(s) on 3 task(s)');
    expect(H.measurementText(s)).toContain('14.3 % of the task cost');
  });
  it('since filters on the done time', () => {
    expect(H.helperStatistics(queue, ['reviewer-challenger'], { since: '2026-10-24T00:00:00Z' })['reviewer-challenger'].runs).toBe(2);
  });
  it('empty state: "No runs yet", no numbers invented', () => {
    const s = H.helperStatistics(queue, ['reviewer-docs'])['reviewer-docs'];
    expect(s).toEqual({
      runs: 0,
      tasks: 0,
      minutes: null,
      tokens: null,
      usd: null,
      sharePct: null,
      findings: { H: 0, M: 0, L: 0, reviewed: 0, perRun: null },
    });
    expect(H.measurementText(s)).toBe('No runs yet');
    expect(H.helperStatistics({}, ['x']).x.runs).toBe(0);
  });
  it('helperRows: one row per helper with the switch, the condition text and the measurement', () => {
    const rows = H.helperRows(conf(), { ...queue, helpers: { 'reviewer-design': { enabled: false } } });
    expect(rows.map((r: { name: string }) => r.name)).toEqual([
      'reviewer-challenger',
      'reviewer-design',
      'reviewer-tests',
      'reviewer-gap',
      'reviewer-docs',
      'reviewer-light',
      'triage',
    ]);
    const design = rows[1];
    expect(design.enabled).toBe(false);
    expect(design.switchedInQueue).toBe(true);
    expect(design.when).toBe('When: label visual.');
    expect(design.measurement).toBe('No runs yet');
    expect(rows[0].when).toBe('When: class U or label bug.');
  });
  it('sumCost keeps the per-agent tokens, minutes and findings the measurement reads', () => {
    const k = RES.sumCost([
      {
        agent: 'a',
        type: 'reviewer-tests',
        tokens: { input: 10, output: 20, cache_read: 30, cache_written: 40 },
        minutes: 3.33,
        findings: { H: 1, M: 2, L: 3, deferrable: [], line: 'x' },
      },
      { agent: 'b', type: 'track', tokens: { input: 1 }, minutes: null },
    ]);
    expect(k.agents[0]).toMatchObject({ type: 'reviewer-tests', tokens: 100, minutes: 3.3, findings: { H: 1, M: 2, L: 3 } });
    expect(k.agents[1]).not.toHaveProperty('minutes');
    expect(k.agents[1]).not.toHaveProperty('findings');
  });
});

describe('the board write (helperSwitchArgs) and the switch in queue.mjs', () => {
  const names = ['reviewer-design', 'reviewer-tests'];
  it('turns { name, enabled } into ravenseat helpers on|off <name>, and refuses anything else', () => {
    expect(B.helperSwitchArgs({ name: 'reviewer-tests', enabled: true }, names)).toEqual({
      args: ['helpers', 'on', 'reviewer-tests'],
    });
    expect(B.helperSwitchArgs({ name: 'reviewer-design', enabled: false }, names)).toEqual({
      args: ['helpers', 'off', 'reviewer-design'],
    });
    expect(B.helperSwitchArgs({ name: 'reviewer-gap', enabled: true }, names).error).toMatch(/unknown helper/);
    expect(B.helperSwitchArgs({ name: '--json', enabled: true }, [...names, '--json']).error).toMatch(/unknown/);
    expect(B.helperSwitchArgs({ name: 'reviewer-tests', enabled: 'true' }, names).error).toMatch(/true or false/);
    expect(B.helperSwitchArgs(null, names).error).toBeTruthy();
  });

  it('ravenseat helpers on|off writes queue.json under the lock and the list shows it; unknown names are refused', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-helpers-'));
    try {
      const folder = path.join(root, 'q');
      fs.mkdirSync(folder);
      const env = {
        ...process.env,
        QUEUE_ROOT: root,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: path.join(root, 'no-config.json'),
        QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      };
      const ravenseat = (...args: string[]) =>
        spawnSync(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
          cwd: root,
          encoding: 'utf8',
          env,
        });
      expect(ravenseat('init').status).toBe(0);
      const on = ravenseat('helpers', 'on', 'reviewer-tests');
      expect(on.status, on.stderr).toBe(0);
      expect(on.stdout).toContain('reviewer-tests: on');
      expect(ravenseat('helpers', 'off', 'reviewer-challenger').status).toBe(0);
      const queue = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
      expect(queue.helpers).toEqual({
        'reviewer-tests': { enabled: true },
        'reviewer-challenger': { enabled: false },
      });
      const list = ravenseat('helpers');
      expect(list.stdout).toMatch(/^on {2}reviewer-tests:/m);
      expect(list.stdout).toMatch(/^off reviewer-challenger:/m);
      expect(list.stdout).toContain('No runs yet');
      const json = JSON.parse(ravenseat('helpers', '--json').stdout);
      expect(json.find((r: { name: string }) => r.name === 'reviewer-tests').enabled).toBe(true);
      const bad = ravenseat('helpers', 'on', 'not-a-helper');
      expect(bad.status).not.toBe(0);
      expect(bad.stderr + bad.stdout).toMatch(/not a helper/);
      expect(ravenseat('helpers', 'maybe', 'reviewer-tests').status).not.toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

// withAgentName must leave exactly one name key, the registered one, for every way YAML lets a file write that key
// (the same forms lib/helperScan.js reads). A second `name:` next to a quoted one would let a reader pick the other.
describe('withAgentName replaces the name key in every form a YAML reader sees', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const HS = require('../../../../plugin/scripts/orchestrator/lib/helperScan.js');
  const set = (text: string) => H.withAgentName(text, 'b');
  const names = (text: string) =>
    HS.readFrontmatter(text.split(/\r?\n/)).entries.filter((e: { key: string }) => e.key.toLowerCase() === 'name');
  const cases: [string, string, string][] = [
    ['double quoted', '---\n"name": other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['single quoted', "---\ntools: Read\n'name': other\n---\nbody", '---\ntools: Read\nname: b\n---\nbody'],
    ['escaped', '---\n"n\x61me": other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['look alike case', '---\nName: other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['a tag before it', '---\n!!str name: other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['space before the colon', '---\nname   : other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['explicit key', '---\n? name\n: other\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['a block value', '---\nname: >-\n  other\n  words\ntools: Read\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['given twice', '---\nname: a\ntools: Read\n"name": other\n---\nbody', '---\nname: b\ntools: Read\n---\nbody'],
    ['indented as a whole', '---\n  "name": a\n  tools: Read\n---\nbody', '---\n  name: b\n  tools: Read\n---\nbody'],
    ['indented, no name', '---\n  tools: Read\n---\nbody', '---\n  name: b\n  tools: Read\n---\nbody'],
    ['a comment is not the key', '---\n# name: other\ntools: Read\n---\nbody', '---\nname: b\n# name: other\ntools: Read\n---\nbody'],
    ['flow mapping', '---\n{"name": other, tools: Read}\n---\nbody', '---\n{name: b, tools: Read}\n---\nbody'],
    ['flow mapping, no name', '---\n{tools: Read}\n---\nbody', '---\n{name: b, tools: Read}\n---\nbody'],
    ['flow mapping, twice', "---\n{name: a, tools: Read, 'name': c}\n---\nbody", '---\n{name: b, tools: Read}\n---\nbody'],
    ['flow mapping, twice in the middle', '---\n{tools: Read, Name: a, description: d, name: c}\n---\nbody', '---\n{tools: Read, name: b, description: d}\n---\nbody'],
    ['flow mapping on more lines', '---\n{ tools: Read,\n  "name": c,\n  description: d }\n---\nbody', '---\n{ tools: Read,\n  name: b,\n  description: d }\n---\nbody'],
  ];
  it.each(cases)('%s', (_n, input, want) => {
    const out = set(input);
    expect(out).toBe(want);
    expect(names(out).map((e: { key: string; value: string }) => `${e.key}=${e.value}`)).toEqual(['name=b']);
  });

  it('CRLF stays CRLF and the body is untouched', () => {
    expect(set('---\r\n"name": other\r\ntools: Read\r\n---\r\nname: in the body\r\n')).toBe(
      '---\r\nname: b\r\ntools: Read\r\n---\r\nname: in the body\r\n',
    );
  });
});

describe('REVIEW-K-KEEP-1: review.classK off keeps only the asked reviewers when every one of them can run', () => {
  const file = 'src/auth/Login.tsx';
  const diff = [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1,0 +1,1 @@', '+  await supabase.auth.signInWithPassword({ email, password });', ''].join('\n');
  const blocked = (name: string) => ({ [name]: { source: 'custom', path: `${name}.md` } });
  const off = (reviewer: string, helpers: object = {}) => conf({ review: { classK: false, signals: { auth: { reviewer } } }, helpers });
  const task = { id: 'T-1', class: 'K', labels: ['visual'] };
  const x = { changedPaths: [file], diff, tested: true };

  it('all reviewers come when the security path asks for a blocked reviewer-security and a signal lifts another one', () => {
    expect(types(task, off('reviewer-tests', blocked('reviewer-security')), x)).toEqual(['reviewer-design', 'reviewer', 'reviewer-tests']);
  });
  it('all reviewers come when a signal asks for a blocked reviewer and the security path keeps reviewer-security', () => {
    expect(types(task, off('mine', blocked('mine')), x)).toEqual(['reviewer-design', 'reviewer', 'reviewer-security']);
  });
  it('with nothing blocked only the asked ones come, as before', () => {
    expect(types(task, off('reviewer-tests'), x)).toEqual(['reviewer-security', 'reviewer-tests']);
    expect(types(task, off('reviewer-security'), x)).toEqual(['reviewer-security']);
    expect(types(task, off('reviewer-tests'), { ...x, changedPaths: ['src/a.ts'], diff: '' })).toEqual([]);
  });
  it('COUNT-FAIL-1: a blocked reviewer that a signal or the security path asked for is named, with why; nothing blocked gives no line', () => {
    const line = (config: object, o: object = task, more: object = x) => {
      const blockedAsked: object[] = [];
      const list = types(o, config, { ...more, blockedAsked });
      return { list, line: H.blockedReviewerLine(blockedAsked, H.helperSetup(config)) };
    };
    const plain = 'src/Login.tsx';
    // Nobody else on the list: the case receive said "No reviewer" for.
    const alone = line(off('mine', blocked('mine')), { id: 'T-2', class: 'K' }, { ...x, changedPaths: [plain], diff: diff.split(file).join(plain) });
    expect(alone.list).toEqual([]);
    expect(alone.line).toMatch(/^REVIEWER BLOCKED: asked for but not started: mine \(signal auth.*\)\. mine: the agent file could not be checked/);
    expect(line(off('reviewer-tests', blocked('reviewer-security'))).line).toContain(`reviewer-security (security path ${file})`);
    expect(line(off('reviewer-tests')).line).toBeNull();
  });
  // e2e-ok: receive prints the line and copies it to its summary; only the command shows both.
  it('COUNT-FAIL-1: receive names the blocked reviewer, above and in the summary', () => {
    const p = project(
      { gates: { quick: [OK_GATE] }, review: { classK: false, signals: { auth: { reviewer: 'mine' } } }, helpers: blocked('mine') },
      { 'src/Login.tsx': 'export const go = () => supabase.auth.signInWithPassword({ email, password });\n' },
    );
    const r = p.run(['receive', 'A']);
    const lines = r.all.split(/\r?\n/).filter((l) => l.startsWith('REVIEWER BLOCKED: '));
    expect(lines, r.all).toHaveLength(2);
    expect(lines[0]).toMatch(/asked for but not started: mine \(signal auth/);
    expect(r.all).not.toContain('No reviewer: ');
  }, 60_000);
});

describe('REVIEW-RAISEPATHS-1: narrow security/batch/audit lifts for class K', () => {
  const c = conf();
  it('lifts K to reviewer + reviewer-security on narrow security paths, excluding test files and plain scripts', () => {
    for (const file of [
      'plugin/scripts/orchestrator/hook-push-guard.mjs',
      'plugin/scripts/orchestrator/lib/writeGuard.js',
      'plugin/scripts/orchestrator/lib/approval/ownerCall.js',
      'src/auth/session.ts',
      'supabase/rls/policies.sql',
      'db/migrations/001_init.sql',
    ]) {
      expect(types({ id: 'FEAT-1', class: 'K' }, c, { changedPaths: [file] }), file).toEqual(['reviewer', 'reviewer-security']);
    }
    // Plain scripts, package.json, and test-only guard tests do NOT get lifted.
    expect(types({ id: 'FEAT-2', class: 'K' }, c, { changedPaths: ['scripts/util.mjs', 'package.json'] })).toEqual([]);
    expect(types({ id: 'FEAT-3', class: 'K' }, c, { changedPaths: ['tests/guards/gate-1.test.mjs'] })).toEqual([]);
  });

  const many = Array.from({ length: 8 }, (_, i) => `src/m${i}.ts`);

  it('a large batch alone (>= 8 product files) lifts reviewer and not reviewer-security, on K and U', () => {
    const pack = { id: 'KS-S99', class: 'K', merged_from: ['A', 'B'] };
    expect(types(pack, c, { changedPaths: many })).toEqual(['reviewer']);
    expect(types({ ...pack, class: 'U' }, c, { changedPaths: many })).toEqual(['reviewer-challenger', 'reviewer']);
    const [r] = H.reviewersForTask(pack, { config: c, changedPaths: many });
    expect(r).toMatchObject({ type: 'reviewer', raised: true, reasons: ['large batch (2 tasks, 8 files)'] });
  });

  it('a large batch keeps reviewer-security for a security path, an audit or security fix (also a packed one) and a diff signal', () => {
    const both = ['reviewer', 'reviewer-security'];
    const pack = { id: 'KS-S99', class: 'K', merged_from: ['A', 'B'] };
    expect(types(pack, c, { changedPaths: [...many, 'src/auth/session.ts'] })).toEqual(both);
    expect(types({ ...pack, id: 'AUDIT-FIX-1' }, c, { changedPaths: many })).toEqual(both);
    // batch pack and fold copy the parts' labels to the pack, but not their ids.
    expect(types({ ...pack, labels: ['security'] }, c, { changedPaths: many })).toEqual(both);
    expect(types({ ...pack, merged_from: ['A', 'AUDIT-FIX-2'] }, c, { changedPaths: many })).toEqual(both);
    const queue = { tasks: [{ id: 'A', merged_from: ['C', 'SEC-4'] }, { id: 'B', merged_from: ['A'] }] };
    expect(types(pack, c, { changedPaths: many, queue })).toEqual(both);
    const security = H.reviewersForTask({ ...pack, merged_from: ['A', 'AUDIT-FIX-2'] }, { config: c, changedPaths: many })[1];
    expect(security.reasons).toEqual(['audit/security fix']);

    const file = 'src/m0.ts';
    const diff = [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1,1 +1,2 @@', ' const a = 1;', `+el.${['inner', 'HTML'].join('')} = value;`].join('\n');
    expect(types(pack, c, { changedPaths: many, diff })).toEqual(both);
  });

  it('a packed audit, guard, hook or permission part lifts reviewer-security, also in a small pack or a fold of one, on K and U', () => {
    const both = ['reviewer', 'reviewer-security'];
    const pack = (part: string, more: object = {}) => ({ id: 'KS-S99', class: 'K', merged_from: ['A', part], ...more });
    for (const part of ['AUD-B6-1', 'HOOKS-1', 'GUARDS-STALL-1', 'PERM-12', 'AUDITS-2', 'PERMISSIONS-1']) expect(types(pack(part), c, { changedPaths: many }), part).toEqual(both);
    for (const part of ['AUDIO-1', 'PERMALINK-2', 'SECTION-3']) expect(types(pack(part), c, { changedPaths: many }), part).toEqual(['reviewer']);
    expect(types(pack('AUDIT-FIX-1'), c, { changedPaths: ['src/app.ts'] })).toEqual(both);
    expect(types(pack('A', { merged_from: ['AUDIT-FIX-1'] }), c, { changedPaths: ['src/app.ts'] })).toEqual(both);
    expect(types(pack('AUDIT-FIX-1', { class: 'U' }), c, { changedPaths: many })).toEqual(['reviewer-challenger', ...both]);
    // A reviewer-security of the project's own that is not approved is never chosen; reviewer still is.
    const blocked = conf({ helpers: { 'reviewer-security': { source: 'custom', path: 'agents/security.md' } } });
    expect(types(pack('AUDIT-FIX-1'), blocked, { changedPaths: many })).toEqual(['reviewer']);
  });

  it('a picture lifts nothing by its name or its number; an SVG, a guard next to it and a security id still do', () => {
    const both = ['reviewer', 'reviewer-security'];
    const shot = 'assets/screenshots/light-21-checks-guards.jpg';
    const shots = Array.from({ length: 42 }, (_, i) => `assets/screenshots/${i}.PNG`);
    const pack = { id: 'KS-S99', class: 'K', merged_from: ['A', 'B'] };
    expect(types({ id: 'SHOTS-1', class: 'K' }, c, { changedPaths: [shot, ...shots, 'docs/board.md'] })).toEqual([]);
    expect(types(pack, c, { changedPaths: [shot, ...shots, 'docs/board.md'] })).toEqual([]);
    expect(types({ id: 'SHOTS-1', class: 'K' }, c, { changedPaths: [shot, 'lib/writeGuard.js'] })).toEqual(both);
    expect(types({ id: 'SHOTS-1', class: 'K' }, c, { changedPaths: ['assets/guards.svg'] })).toEqual(both);
    expect(types({ id: 'AUDIT-FIX-1', class: 'K' }, c, { changedPaths: [shot] })).toEqual(both);
  });

  it('lifts audit/security fix tasks on class K, and leaves a small batch alone', () => {
    expect(types({ id: 'KS-S98', class: 'K', merged_from: ['A', 'B'] }, c, { changedPaths: many.slice(0, 4) })).toEqual([]);
    expect(types({ id: 'AUDIT-FIX-1', class: 'K' }, c, { changedPaths: ['src/app.ts'] })).toEqual(['reviewer', 'reviewer-security']);
    expect(types({ id: 'T-1', class: 'K', labels: ['security'] }, c, { changedPaths: ['src/app.ts'] })).toEqual(['reviewer', 'reviewer-security']);
  });
});
