// =============================================================
// queueSmall.test.ts: the small-task guard in the work queue.
//
// A small task must not become its own track: <= 10 min is fixed in the session when the points in the text hold
// (otherwise the owner picks "fix now" or the batch queue), a larger but still small task goes to the batch queue at any value, and without value (uncertain priority) the owner is
// asked. Then the warnings after an add: one line per task, one size advice, and the full text kept (lib/startChecks.js
// foldWarnings, lib/taskSize.js). The tests assert the pure functions that `queue.mjs add` calls.
// =============================================================
import { describe, it, expect } from 'vitest';

type Task = Record<string, unknown> & { id: string };
/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  smallTaskError: (o: Task, tasks?: Task[], resolved?: string[]) => string[];
};
type Shared = { ids: string[]; line: (ids: string[]) => string };
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks') as {
  foldWarnings: (ids: string[], lines: string[], o?: { shared?: Shared[]; ownedOf?: (id: string) => string[]; isProtected?: (f: string) => boolean; ravenseat?: string }) => { lines: string[]; full: Record<string, string[]> };
  startKey: (t: Record<string, unknown>, missionText?: string) => string;
  missionPathLine: (t: object, paths: string[]) => string | null;
  ownedPathLines: (t: object, findings: { missing?: { path: string; near?: string }[]; newExists?: string[] }) => string[];
  sharedOwnerLine: (t: object, tasks: object[]) => string | null;
  tempPathLine: (t: object) => string | null;
  ownershipProseLine: (t: object) => string | null;
  ownsProtectedLine: (id: string, file: string) => string;
  namesProtectedLine: (id: string, file: string) => string;
  namedProtectedNote: (id: string, files: string[]) => string;
};
const V = require('../../../../plugin/scripts/orchestrator/lib/logic/validate') as { parkedDependencyWarnings: (t: object, tasks: object[]) => string[] };
const Z = require('../../../../plugin/scripts/orchestrator/lib/catalogZones') as { noteLine: (id: string, hits: object[]) => string | null };
const CL = require('../../../../plugin/scripts/orchestrator/lib/criteriaLint') as { lintLine: (t: object, findings: object[]) => string | null };
const HS = require('../../../../plugin/scripts/orchestrator/lib/helperScan') as { hiddenCharWarning: (id: string, text: string) => string | null };
const OH = require('../../../../plugin/scripts/orchestrator/lib/ownershipHints') as { hintLines: (t: object, tasks: object[]) => string[] };
const TL = require('../../../../plugin/scripts/orchestrator/lib/taskLinks') as { warningLine: (rows: object[]) => string | null };
const S = require('../../../../plugin/scripts/orchestrator/lib/taskSize') as {
  addWarnings: (tasks: Record<string, unknown>[], o?: { lite?: boolean; proposal?: boolean; addChecks?: boolean; missionOf?: (t: { mission: string }) => string }) => string[];
};
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems') as {
  batchTask: (x: { source: Record<string, unknown>; items: unknown[]; id: string; lite: boolean }) => Task;
};
/* eslint-enable @typescript-eslint/no-require-imports */

const up = (field: Record<string, unknown> = {}): Task => ({
  id: 'A',
  class: 'K',
  status: 'waiting',
  value: 4,
  content_min: 5,
  depends_on: [],
  waiting_on: [],
  ...field,
});

describe('smallTaskError', () => {
  it('<= 10 min: fixed in the session when the points hold, and only otherwise the owner picks fix now or the batch queue', () => {
    for (const o of [up(), up({ content_min: 10 }), up({ value: undefined })]) {
      const [text, ...rest] = L.smallTaskError(o);
      expect(rest).toEqual([]);
      const [direct, ask] = text.split('Otherwise');
      expect(direct).toMatch(/do not add it to the queue\. Fix it in this session, without a question, when all of this holds: /);
      for (const point of ['the user asked for it', 'one place', 'the fix is known', 'easy to undo', 'no active task owns the file', 'not a protected path'])
        expect(direct, point).toContain(point);
      expect(direct).toMatch(/run the check that covers it, commit with a pathspec/);
      expect(direct).not.toMatch(/ask the owner/i);
      expect(ask).toMatch(/an agent proposed it.*Ask the owner: fix now \(recommended\) or batch queue \("batched": true/);
    }
    expect(L.smallTaskError(up({ batched: true }))).toEqual([]);
  });

  it('<= 10 min without value: still refused, also in the batch queue, and the text says to set value', () => {
    expect(L.smallTaskError(up({ value: undefined })).join()).toMatch(/"batched": true, with a value\)/);
    expect(L.smallTaskError(up()).join()).not.toMatch(/with a value/);
    expect(L.smallTaskError(up({ value: undefined, batched: true })).join()).toMatch(/the priority is uncertain/);
  });

  it('over 10 min and below the class lower target: batch queue', () => {
    expect(L.smallTaskError(up({ content_min: 30 })).join()).toMatch(
      /batch queue with "batched": true/,
    );
    expect(L.smallTaskError(up({ content_min: 30, batched: true }))).toEqual([]);
    expect(L.smallTaskError(up({ class: 'D', content_min: 20 })).join()).toMatch(/batch queue/);
  });

  it('a K task of 40 minutes with value 8 is refused with the batch hint; the value never lets a small task through', () => {
    for (const value of [1, 7, 8, 10])
      expect(L.smallTaskError(up({ content_min: 40, value })).join()).toMatch(/40 min, below 90 for K.*"batched": true.*"own_track": "<reason>"/);
    expect(L.smallTaskError(up({ class: 'U', content_min: 40, value: 9 })).join()).toMatch(/below 45 for U/);
  });

  it('a too small task with own_track and a reason is added, at any value', () => {
    for (const value of [4, 8, 10]) expect(L.smallTaskError(up({ content_min: 40, value, own_track: 'blocks a release' }))).toEqual([]);
  });

  // The base gate and the CI watch write their fix tasks into the queue without this check (cli/baseHealth.mjs,
  // cli/ciWatch.mjs; queueBaseGate and queueCiWatch tests). The ones that go through add bring batched or own_track.
  it('a review fix the queue makes passes by the fields it brings; a name in added_by alone lets nothing through', () => {
    const made = RI.batchTask({ source: { id: 'S' }, items: [], id: 'S-REST', lite: false });
    expect(made).toMatchObject({ added_by: 'ravenseat review-item', content_min: 30 });
    expect(L.smallTaskError({ ...up(), ...made })).toEqual([]);
    for (const added_by of ['base gate', 'gate agent', 'ravenseat review-item'])
      expect(L.smallTaskError(up({ content_min: 30, value: 8, added_by })), added_by).toHaveLength(1);
  });

  it('uncertain priority (no value): ask the owner', () => {
    expect(L.smallTaskError(up({ value: undefined })).join()).toMatch(/Ask the owner/);
    expect(L.smallTaskError(up({ content_min: 30, value: undefined })).join()).toMatch(
      /the priority is uncertain/,
    );
  });

  it('does not trigger at the right size, without content_min, for D+, own_track, an owner question or a blocking task', () => {
    expect(L.smallTaskError(up({ content_min: 90 }))).toEqual([]);
    expect(L.smallTaskError(up({ class: 'D', content_min: 40 }))).toEqual([]);
    expect(L.smallTaskError(up({ content_min: undefined }))).toEqual([]);
    expect(L.smallTaskError(up({ class: 'D+' }))).toEqual([]);
    expect(L.smallTaskError(up({ own_track: 'the owner asked for it' }))).toEqual([]);
    expect(L.smallTaskError(up({ waiting_on: ['Q1'] }))).toEqual([]);
    expect(L.smallTaskError(up({ waiting_on: ['Q1'] }), [], ['Q1']).join()).toMatch(/fix now/);
    const b = { id: 'B', status: 'waiting', depends_on: ['A'] };
    expect(L.smallTaskError(up(), [b])).toEqual([]);
  });

  it('own_track must be a reason', () => {
    expect(L.smallTaskError(up({ own_track: '' })).join()).toMatch(/own_track must be/);
    expect(L.smallTaskError(up({ own_track: true })).join()).toMatch(/own_track must be/);
  });
});

describe('foldWarnings: one line per task after an add', () => {
  const three = (id: string) => [
    `WARNING: ${id}: class D with no owned_files: nothing is promised. Add them: ravenseat edit ${id} --files <files>.`,
    `WARNING: ${id}: content_min 20 is below the size floor 32 (max of 4 owned files x 8); consider content_min 32.`,
    `NOTE: ${id}: files that import run (named in the mission) and the task does not own, read or share: src/b.js.`,
  ];

  it('six tasks with warnings give at most six warning lines, and none is lost from the full text', () => {
    const ids = ['A', 'A-1', 'B', 'C', 'D', 'E'];
    const lines = ids.flatMap(three);
    const project = { ids, line: (x: string[]) => `WARNING: without project (ends up in Sort): ${x.join(', ')}. Fix with edit-many.` };
    const r = SC.foldWarnings(ids, lines, { shared: [project] });
    expect(r.lines).toHaveLength(6);
    expect(r.lines[1]).toBe(
      'WARNING: A-1: 4 warnings: class D with no owned_files; content_min 20 is below the size floor 32 (max of 4 owned files x 8); ' +
        'files that import run (named in the mission) and the task does not own, read or share: src/b.js; without project (ends up in Sort). ' +
        'In full: ravenseat add --warnings A-1',
    );
    for (const id of ids) expect(r.full[id]).toEqual([...three(id), project.line([id])]);
  });

  it('a single warning is said whole, and a line about no added task is left as it is', () => {
    const [one] = three('A');
    const r = SC.foldWarnings(['A', 'B'], ['AUTO-GRANT: A owns src/x.js', one, 'WARNING: C: not in this add']);
    expect(r).toEqual({ lines: ['AUTO-GRANT: A owns src/x.js', 'WARNING: C: not in this add', one], full: {} });
  });

  it('a shared line stays one line for the tasks without a warning of their own', () => {
    const project = { ids: ['A', 'B', 'C'], line: (x: string[]) => `WARNING: without project: ${x.join(', ')}` };
    const r = SC.foldWarnings(['A', 'B', 'C'], [three('A')[0]], { shared: [project] });
    expect(r.lines).toHaveLength(2);
    expect(r.lines).toContain('WARNING: without project: B, C');
    expect(r.full.A).toEqual([three('A')[0], 'WARNING: without project: A']);
    // One task left, with two shared topics: still one line for it.
    const link = { ids: ['B'], line: (x: string[]) => `WARNING: task links: ${x[0]}: a dead link` };
    const two = SC.foldWarnings(['B'], [], { shared: [{ ...project, ids: ['B'] }, link] });
    expect(two.lines).toEqual(['WARNING: B: 2 warnings: without project; task links: a dead link. In full: ravenseat add --warnings B']);
  });

  it('the files to add come first, in one edit command for all of them', () => {
    const lines = [
      three('A')[1],
      'NOTE: A: the test file of an owned source file is not owned: t/a.test.js. If the track is to change the test, add it now: ravenseat edit A --add-files t/a.test.js.',
      'MIRROR HINT A: src/a.js without src/m.js (they change together). If the change reaches them, own them now: ravenseat edit A --files src/a.js,src/m.js',
      'NOTE: A: files that import run and the task does not own: src/b.js, t/a.test.js. If the track must change a caller: ravenseat edit A --add-files src/b.js,t/a.test.js',
    ];
    const r = SC.foldWarnings(['A'], lines, { ownedOf: () => ['src/a.js'] });
    expect(r.lines).toEqual([
      'WARNING: A: 4 warnings: files to add if the track changes them: ravenseat edit A --add-files t/a.test.js,src/m.js,src/b.js; ' +
        'content_min 20 is below the size floor 32 (max of 4 owned files x 8). In full: ravenseat add --warnings A',
    ]);
    expect(r.full.A).toEqual(lines);
    // A task with no files gets them with --files, which sets the list; the placeholder <files> is no file.
    const none = SC.foldWarnings(['A'], [three('A')[0], lines[1]]);
    expect(none.lines[0]).toMatch(/^WARNING: A: 2 warnings: files to add if the track changes them: ravenseat edit A --files t\/a\.test\.js; class D with no owned_files\./);
  });

  it('a protected file is named as protected and never put in the edit command', () => {
    const lines = [
      'WARNING: A: class D with no owned_files. List them now: ravenseat edit A --files .claude/settings.json (the protected paths the mission names; add the rest).',
      'NOTE: A: files that import run and the task does not own: src/b.js. If the track must change a caller: ravenseat edit A --add-files src/b.js',
    ];
    const isProtected = (f: string) => f.startsWith('.claude/');
    expect(SC.foldWarnings(['A'], lines, { isProtected }).lines).toEqual([
      'WARNING: A: 2 warnings: files to add if the track changes them: ravenseat edit A --files src/b.js; ' +
        'protected, in no ready command: .claude/settings.json; class D with no owned_files. In full: ravenseat add --warnings A',
    ]);
    // Only protected ones: no command at all.
    expect(SC.foldWarnings(['A'], [lines[0], three('A')[1]], { isProtected }).lines[0]).not.toContain(' edit A ');
  });

  it('the not-building hint is on the line of its task', () => {
    const info = 'INFO not-building: A looks like PL-1 "A poll" (keyword poll): chosen not to build. Advice only, nothing is stopped.';
    const r = SC.foldWarnings(['A'], [info, three('A')[0]]);
    expect(r.lines).toEqual(['WARNING: A: 2 warnings: not-building: looks like PL-1 "A poll" (keyword poll); class D with no owned_files. In full: ravenseat add --warnings A']);
    expect(r.full.A).toEqual([info, three('A')[0]]);
    // The line that counts the rest is about no task.
    const more = 'INFO not-building: and 3 more (ravenseat catalog show lists the entries).';
    expect(SC.foldWarnings(['A'], [more, info]).lines).toEqual([more, info]);
  });

  // What each warning names, which the folded line must keep: paths, other tasks and plans, code points.
  const deep = 'src/features/orders/components/list/OrderListTableHeader.tsx';
  const deepReadme = 'src/features/orders/components/list/README.md';
  const task = (o = {}) => ({ id: 'A', class: 'D', value: 5, owned_files: ['src/a.js', deep], ...o });
  const kinds: [string, string | null, string[]][] = [
    ['named paths', SC.missionPathLine(task(), ['lib/store.js', deep, '.github/']), ['lib/store.js', deep, '.github/']],
    ['owned paths that are missing', SC.ownedPathLines(task(), { missing: [{ path: 'src/a.js' }, { path: deep }] })[0], ['src/a.js', deep]],
    ['a missing owned path without a folder or ending', SC.ownedPathLines(task(), { missing: [{ path: 'Makefil', near: 'Makefile' }] })[0], ['Makefil (did you mean Makefile?)']],
    ['a protected file without a folder or ending', 'NOTE: A names protected file(s) it does not own: Dockerfile (recorded as named_protected). No question now: receive asks.', ['Dockerfile']],
    ['a new file that exists', SC.ownedPathLines(task(), { newExists: [deep] })[0], [deep]],
    // README.md files: hard-locked, so the warning comes (a shared ordinary file gives none).
    ['shared files', SC.sharedOwnerLine(task({ owned_files: ['README.md', deepReadme] }), [{ id: 'B', status: 'waiting', value: 9, owned_files: ['README.md', deepReadme] }, { id: 'C-2', status: 'running', owned_files: [deepReadme] }]), ['B (waiting: README.md, ' + deepReadme + ')', 'C-2 (running: ' + deepReadme + ')']],
    ['a temporary path', SC.tempPathLine(task({ mission: 'Read /tmp/notes.md first.' })), ['/tmp/']],
    ['ownership in the mission', SC.ownershipProseLine(task({ mission: `Owned files: src/b.js, ${deep}x` })), ['src/b.js', `${deep}x`]],
    ['hidden characters', HS.hiddenCharWarning('A', `a\nb${String.fromCodePoint(0x202e)}c${String.fromCodePoint(0x200b)}`), ['invisible or control characters', 'U+202E (bidi, line 2)', 'U+200B (line 2)']],
    ['files changed together before', OH.hintLines(task(), ['B', 'C', 'D', 'E'].map((id) => ({ id, status: 'done', changed_files: ['src/a.js', `${deep}x`, 'src/z.js'] })))[0], [`${deep}x`, 'src/z.js']],
    ['task links', TL.warningLine([{ id: 'A', plan: 'PL-9', problems: [{ kind: 'plan', id: 'PL-9' }, { kind: 'plan', id: 'PL-8' }] }]), ['plan PL-9', 'plan PL-8']],
    ['a protected path, owned', SC.ownsProtectedLine('A', deep), [deep]],
    ['a protected path, named', SC.namesProtectedLine('A', deep), [deep]],
    ['protected files, named', SC.namedProtectedNote('A', ['.github/workflows/ci.yml', deep]), ['.github/workflows/ci.yml', deep]],
    ['a parked dependency', V.parkedDependencyWarnings(up({ depends_on: ['B-1'] }), [up({ id: 'B-1', depends_on: ['C-3'] }), up({ id: 'C-3', depends_on: ['P-2'] }), up({ id: 'P-2', parked: { at: '2026-12-01T00:00:00.000Z', by: 'owner', reason: 'after the release' } })])[0], ['B-1', 'P-2', 'C-3']],
    ['a sensitive zone', Z.noteLine('A', [{ id: 'D-0001', title: 'Sign-in', why: 'files', detail: deep, reason: 'session code.' }]), ['D-0001', deep]],
    ['acceptance criteria', CL.lintLine(task(), [{ rule: 'AC3', items: [1], detail: '10 parts, split it' }, { rule: 'AC2', items: [1, 3], detail: 'end with (test) or (cmd: <command>)' }]), ['acceptance criteria: A1 fails AC3; A1, A3 fail AC2; ']],
  ];
  it.each(kinds)('the folded line keeps what the warning names: %s', (_kind, line, facts) => {
    // The link problems are a line several tasks can share, so it comes in as one.
    const link = line!.startsWith('WARNING: task links');
    const other = 'WARNING: A: added without branch: only the queue sets this field.';
    const r = SC.foldWarnings(['A'], link ? [other] : [line!, other], { shared: link ? [{ ids: ['A'], line: () => line! }] : [] });
    expect(r.lines).toHaveLength(1);
    for (const f of facts) expect(r.lines[0]).toContain(f);
    expect(r.full.A).toContain(line);
  });

  it('a task without project and feature hears both, without its own id again', () => {
    const line = (x: string[]) => `WARNING: without project (ends up in Sort): ${x.join(', ')}; without feature: ${x.join(', ')}. Fix with edit-many.`;
    expect(SC.foldWarnings(['A'], [three('A')[0]], { shared: [{ ids: ['A'], line }] }).lines[0]).toContain('; without project (ends up in Sort), without feature. In full:');
  });

  it('the key of what add said changes with each field the start checks read, and with the mission text', () => {
    const t = { id: 'A', title: 'T', class: 'D', content_min: 40, owned_files: ['a.js'], mission: 'm.md' };
    const key = SC.startKey(t, 'Change a.js.');
    expect(SC.startKey({ ...t, value: 9, status: 'running' }, 'Change a.js.')).toBe(key);
    expect(SC.startKey(t, 'Change b.js.')).not.toBe(key);
    const changed = { title: 'U', class: 'K', content_min: 50, owned_files: ['a.js', 'b.js'], reads: ['c.js'], shared_patch: ['f'], hotspot_patch: ['h.js'], labels: ['x'], acceptance: ['y'], done_when: 'z', no_criteria_reason: 'w' };
    for (const [field, v] of Object.entries(changed)) expect(SC.startKey({ ...t, [field]: v }, 'Change a.js.'), field).not.toBe(key);
  });

  it('a long warning is cut on the line and whole in the full text', () => {
    const long = `WARNING: A: ${'x'.repeat(300)}`;
    const r = SC.foldWarnings(['A'], [long, three('A')[0]]);
    expect(r.lines[0].length).toBeLessThan(300);
    expect(r.full.A[0]).toBe(long);
  });
});

describe('the size hints give one advice', () => {
  const size = (o: Record<string, unknown>, opts = {}) => S.addWarnings([{ id: 'A', value: 8, owned_files: ['a.js'], ...o }], opts);

  it('a D+ task of 60 minutes is named as too large, and never refused', () => {
    const o = up({ class: 'D+', content_min: 60, value: 8 });
    expect(L.smallTaskError(o)).toEqual([]);
    expect(size({ class: 'D+', content_min: 60 })).toEqual([expect.stringMatching(/^WARNING: A: too large for D\+ \(content_min 60, the class takes up to 30\)\. .*not a refusal/)]);
  });

  it('each class has its own upper limit, and at the limit nothing is said', () => {
    for (const [c, max] of [['K', 120], ['D', 50], ['U', 75], ['D+', 30]] as const) {
      expect(size({ class: c, content_min: max }), c).toEqual([]);
      expect(size({ class: c, content_min: max + 1 }), c).toHaveLength(1);
    }
    // Lite mode has no class sizes.
    expect(size({ class: 'K', content_min: 170 }, { lite: true })).toEqual([]);
  });

  it('a D+ task is measured by its minutes and the 7-file limit, never by 8 minutes a file', () => {
    const dPlus = (n: number, more = {}) => size({ class: 'D+', content_min: 30, owned_files: Array.from({ length: n }, (_, i) => `f${i}.js`), ...more });
    expect(dPlus(4)).toEqual([]);
    expect(dPlus(6)).toEqual([]);
    expect(dPlus(7)).toEqual([expect.stringMatching(/too large for D\+ \(7 owned files, 7 or more\)/)]);
    // Without a size it gets the size line, as a D+ with one file does.
    expect(dPlus(5, { content_min: undefined })).toEqual([expect.stringMatching(/size not set/)]);
  });

  it('many files say split, never also raise content_min', () => {
    const [l, ...rest] = size({ class: 'K', content_min: 90, owned_files: Array.from({ length: 17 }, (_, i) => `f${i}.js`) });
    expect(rest).toEqual([]);
    expect(l).toMatch(/17 owned files, 7 or more/);
    expect(l).toMatch(/Split it/);
    expect(l).not.toMatch(/consider content_min/);
  });

  it('a floor over the class limit says split too, and the numbered points are a reason on the same line', () => {
    expect(size({ class: 'D', content_min: 40, planned_lines: 900 })[0]).toMatch(/too large for D \(about 90 min by its files and lines, the class takes up to 50\)/);
    const mission = Array.from({ length: 6 }, (_, i) => `${i + 1}. point`).join('\n');
    expect(size({ class: 'K', content_min: 100, mission })).toEqual([expect.stringMatching(/6 numbered content points, over 5/)]);
    // The points are an add check: planChecks.addChecks false turns them off, and only them.
    expect(size({ class: 'K', content_min: 100, mission }, { addChecks: false })).toEqual([]);
    expect(size({ class: 'K', content_min: 170, mission }, { addChecks: false })).toEqual([expect.stringMatching(/too large for K \(content_min 170, the class takes up to 120\)/)]);
  });

  it('the points are counted in the text missionOf gives, not in the path of the mission file', () => {
    const points = Array.from({ length: 6 }, (_, i) => `${i + 1}. point`).join('\n');
    const o = { class: 'K', content_min: 100, mission: 'missions/a.md' };
    expect(size(o)).toEqual([]);
    expect(size(o, { missionOf: (t: { mission: string }) => (t.mission === 'missions/a.md' ? points : '') })).toEqual([expect.stringMatching(/6 numbered content points/)]);
  });

  it("a track's proposal hears its real size, not the points or the missing size, which are for the owner at approval", () => {
    const mission = Array.from({ length: 6 }, (_, i) => `${i + 1}. point`).join('\n');
    expect(size({ class: 'K', content_min: 100, mission }, { proposal: true })).toEqual([]);
    expect(size({ class: 'D' }, { proposal: true })).toEqual([]);
    expect(size({ class: 'D', content_min: 60 }, { proposal: true })).toEqual([expect.stringMatching(/too large for D \(content_min 60/)]);
  });

  it('a D task without a size gets the size line, or the split when its files say so', () => {
    expect(size({ class: 'D' })).toEqual([expect.stringMatching(/class D without content_min \(size not set\)/)]);
    expect(size({ class: 'D', owned_files: Array.from({ length: 8 }, (_, i) => `f${i}.js`) })).toEqual([expect.stringMatching(/too large for D/)]);
  });
});
