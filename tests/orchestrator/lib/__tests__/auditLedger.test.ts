// =============================================================
// auditLedger.test.ts: the audit format contract (lib/auditLedger.js): unit ids, the `tree` hash, item verdicts, the
// state table, the finding record and its fingerprint, the diff buckets of two runs, and the SARIF 2.1.0 export.
// Fixtures are small in-memory runs; nothing reads git or the disk.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const A = require('../../../../plugin/scripts/orchestrator/lib/auditLedger.js');

const PART = 'plugin/scripts/orchestrator/queue-board';
const SERVER = `${PART}/server.mjs`;
const AUTH = `${PART}/auth.mjs`;
const BLOB_A = 'a'.repeat(40);
const BLOB_B = 'b'.repeat(40);
const BLOB_C = 'c'.repeat(40);
const ITEMS = ['SEC-AUTHZ-01', 'SEC-AUTHZ-02', 'SEC-AUTHZ-03'];
const UNIT = `sec:${PART}:AUTHZ`;
const FP = `CWE-862:${SERVER}:handleApprove`;

/** A confirmed finding that passes every rule; each test breaks one field. */
function confirmed(over: Record<string, unknown> = {}) {
  return {
    fingerprint: FP,
    verdict: 'confirmed',
    title: 'Approve endpoint does not check the board key',
    severity: 'H',
    severity_reason: 'Any local page can approve a queued task.',
    checklist_item: 'SEC-AUTHZ-01',
    cwe: 'CWE-862',
    class: 'access-control',
    unit: UNIT,
    trace: [
      { kind: 'entrypoint', file: SERVER, line: 210, note: 'POST /api/approve' },
      { kind: 'sink', file: SERVER, line: 236, note: 'writes status=approved' },
    ],
    exploit: 'A page posts to the approve route with a task id and the task is approved.',
    counter_evidence_checked: 'auth.mjs:41 checks the key only on GET routes.',
    ...over,
  };
}

function needsValidation(over: Record<string, unknown> = {}) {
  const f: Record<string, unknown> = confirmed({
    verdict: 'needs_validation',
    blockers: ['the reverse proxy config is not in the repo'],
    validation_plan: 'Ask the owner whether the board port is reachable from other hosts.',
  });
  delete f.severity;
  delete f.severity_reason;
  delete f.exploit;
  return { ...f, ...over };
}

function coveredUnit(over: Record<string, unknown> = {}) {
  return {
    id: UNIT,
    state: 'covered',
    files: [SERVER, AUTH],
    tree: A.treeHash([
      { path: SERVER, blob: BLOB_A },
      { path: AUTH, blob: BLOB_B },
    ]),
    reviewed: [SERVER, AUTH],
    items: { 'SEC-AUTHZ-01': `ok@${AUTH}:41`, 'SEC-AUTHZ-02': 'ok@plugin/x.js:3', 'SEC-AUTHZ-03': 'n/a:no multi-user state' },
    ...over,
  };
}

function findingUnit(over: Record<string, unknown> = {}) {
  return coveredUnit({
    state: 'finding',
    items: { ...coveredUnit().items, 'SEC-AUTHZ-01': 'finding' },
    fingerprints: [FP],
    ...over,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Criterion 1: a unit id is stable for the same path set; a changed file changes the unit hash.
// ---------------------------------------------------------------------------------------------------------------
describe('unit ids (criterion 1)', () => {
  it('the same path set gives the same unit, whatever the order, duplicates or separators', () => {
    const one = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: PART, files: [SERVER, AUTH] });
    const two = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: `${PART}/`, files: [AUTH, `./${SERVER.replace(/\//g, '\\')}`, AUTH] });
    expect(one.id).toBe(UNIT);
    expect(two).toEqual(one);
    expect(one.files).toEqual([AUTH, SERVER]);
  });
  it('the part is the common folder of the files; files at the root give "."', () => {
    expect(A.partOf([`${PART}/a/x.js`, `${PART}/b/y.js`])).toBe(PART);
    expect(A.partOf(['README.md', 'src/a.js'])).toBe('.');
    expect(A.unitId('sec', '.', 'SUPPLY')).toBe('sec:.:SUPPLY');
  });
  it('parses an id back into lens, part and section', () => {
    expect(A.parseUnitId(UNIT)).toEqual({ lens: 'sec', part: PART, section: 'AUTHZ' });
    expect(A.parseUnitId('sec:a/b')).toBeNull();
    expect(A.parseUnitId('SEC:a/b:AUTHZ')).toBeNull();
    expect(A.parseUnitId('sec:a/b:authz')).toBeNull();
  });
  it('refuses a path that leaves the repo, is absolute or empty', () => {
    expect(() => A.unitId('sec', '../etc', 'AUTHZ')).toThrow(/part/);
    expect(() => A.unitId('sec', '/etc', 'AUTHZ')).toThrow(/part/);
    expect(() => A.unitId('sec', 'C:/x', 'AUTHZ')).toThrow(/part/);
    expect(() => A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: PART, files: [] })).toThrow(/files/);
  });
  // M2: the id is the caller's part path, never derived from the files, and a unit list never repeats an id.
  it('the part is the caller\'s path: required, and every file must lie under it', () => {
    expect(() => A.makeUnit({ lens: 'sec', section: 'AUTHZ', files: [SERVER] })).toThrow(/part/);
    expect(() => A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'src/api', files: [SERVER] })).toThrow(/not under the part/);
    // A file next to the part folder whose name starts the same is not under it.
    expect(() => A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'src/api', files: ['src/api2/x.js'] })).toThrow(/part/);
    expect(A.makeUnit({ lens: 'sec', section: 'SUPPLY', part: '.', files: ['README.md', 'src/a.js'] }).id).toBe('sec:.:SUPPLY');
  });
  it('two different units can never share an id: a unit list with a duplicate id is rejected', () => {
    // Before the fix both took the common folder "a" and got sec:a:AUTHZ; diffRuns kept one of them.
    const grouped = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a', files: ['a/b/x.js', 'a/c/y.js'] });
    const flat = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a', files: ['a/z.js'] });
    expect(() => A.validateUnits([grouped, flat])).toThrow(/units\[1\]\.id.*already the id of units\[0\]/);
    const split = [
      A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a/b', files: ['a/b/x.js'] }),
      A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a/c', files: ['a/c/y.js'] }),
      flat,
    ];
    expect(A.validateUnits(split)).toHaveLength(3);
    expect(() => A.diffRuns({ units: [], findings: [] }, { units: [grouped, flat], findings: [] })).toThrow(/already the id/);
  });
  it('a file is in at most one unit per section; the same file in two sections is fine', () => {
    const outer = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a', files: ['a/z.js', 'a/b/x.js'] });
    const inner = A.makeUnit({ lens: 'sec', section: 'AUTHZ', part: 'a/b', files: ['a/b/x.js'] });
    expect(() => A.validateUnits([outer, inner])).toThrow(/a\/b\/x\.js is already in units\[0\]/);
    const other = A.makeUnit({ lens: 'sec', section: 'INJECTION', part: 'a/b', files: ['a/b/x.js'] });
    expect(A.validateUnits([outer, other])).toHaveLength(2);
    expect(() => A.validateUnits('nope')).toThrow(/list/);
    expect(() => A.validateUnits([{ id: UNIT, state: 'covered' }], { itemIds: { AUTHZ: ITEMS } })).toThrow(/tree/);
  });
  it('the tree hash is stable for the same blobs and changes when one file changes', () => {
    const base = [
      { path: SERVER, blob: BLOB_A },
      { path: AUTH, blob: BLOB_B },
    ];
    const h = A.treeHash(base);
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(A.treeHash([...base].reverse())).toBe(h);
    expect(A.treeHash([base[0], { path: AUTH, blob: BLOB_C }])).not.toBe(h);
    expect(A.treeHash([base[0]])).not.toBe(h);
    expect(A.treeHash([...base, { path: `${PART}/new.mjs`, blob: BLOB_C }])).not.toBe(h);
    // A renamed file with the same content is a change too.
    expect(A.treeHash([base[0], { path: `${PART}/auth2.mjs`, blob: BLOB_B }])).not.toBe(h);
  });
  it('the tree input is one sorted line per file, and a path given twice with two blobs is refused', () => {
    expect(A.treeInput([{ path: SERVER, blob: BLOB_A }, { path: AUTH, blob: BLOB_B }])).toBe(
      `${AUTH}\t${BLOB_B}\n${SERVER}\t${BLOB_A}\n`,
    );
    expect(() => A.treeInput([{ path: AUTH, blob: BLOB_A }, { path: AUTH, blob: BLOB_B }])).toThrow(/twice/);
    expect(() => A.treeInput([{ path: AUTH, blob: 'xyz' }])).toThrow(/blob/);
  });
  it('reads git ls-tree output into tree entries (blobs only)', () => {
    const text = [
      `100644 blob ${BLOB_A}\t${SERVER}`,
      `160000 commit ${BLOB_C}\tvendor/sub`,
      `100755 blob ${BLOB_B}\t${AUTH}`,
      '',
    ].join('\n');
    expect(A.parseLsTree(text)).toEqual([
      { path: SERVER, blob: BLOB_A },
      { path: AUTH, blob: BLOB_B },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Item verdicts and the state table.
// ---------------------------------------------------------------------------------------------------------------
describe('item verdicts', () => {
  it('reads the four forms', () => {
    expect(A.parseItemVerdict(`ok@${AUTH}:41`)).toEqual({ verdict: 'ok', file: AUTH, line: 41 });
    expect(A.parseItemVerdict('finding')).toEqual({ verdict: 'finding' });
    expect(A.parseItemVerdict('n/a:no multi-user state')).toEqual({ verdict: 'n/a', reason: 'no multi-user state' });
    expect(A.parseItemVerdict('blocked:config not in repo')).toEqual({ verdict: 'blocked', reason: 'config not in repo' });
  });
  it('refuses ok without a place, n/a or blocked without a reason, and anything else', () => {
    for (const bad of ['ok', `ok@${AUTH}`, `ok@${AUTH}:0`, 'n/a', 'n/a:  ', 'blocked:', 'fine', '']) {
      expect(A.parseItemVerdict(bad)).toBeNull();
    }
  });
  it('checks the items of a unit against the section item ids', () => {
    expect(A.checkItems({ 'SEC-AUTHZ-01': 'finding' }, ITEMS)).toEqual({
      complete: false,
      missing: ['SEC-AUTHZ-02', 'SEC-AUTHZ-03'],
      unknown: [],
      invalid: [],
      findings: ['SEC-AUTHZ-01'],
      blocked: [],
    });
    expect(A.checkItems({ ...coveredUnit().items, 'SEC-X-09': 'finding', 'SEC-AUTHZ-02': 'ok' }, ITEMS)).toMatchObject({
      complete: false,
      unknown: ['SEC-X-09'],
      invalid: ['SEC-AUTHZ-02'],
    });
  });
});

describe('the state table', () => {
  it('has the eight states', () => {
    expect([...A.STATES].sort()).toEqual(
      ['blocked', 'covered', 'deferred', 'finding', 'in_progress', 'not_applicable', 'out_of_scope', 'planned'].sort(),
    );
  });
  it('allows the working path and refuses a jump past in_progress', () => {
    expect(A.canTransition('planned', 'in_progress')).toBe(true);
    expect(A.canTransition('in_progress', 'covered')).toBe(true);
    expect(A.canTransition('in_progress', 'planned')).toBe(true); // resume
    expect(A.canTransition('covered', 'planned')).toBe(true); // re-run
    expect(A.canTransition('planned', 'covered')).toBe(false);
    expect(A.canTransition('planned', 'finding')).toBe(false);
    expect(A.canTransition('covered', 'finding')).toBe(false);
    expect(() => A.transition({ id: UNIT, state: 'planned' }, 'covered')).toThrow(/planned -> covered/);
  });
  it('back to planned clears the answer', () => {
    const u = A.transition(findingUnit({ agent: 'rv-3' }), 'planned');
    expect(u).toEqual({ id: UNIT, state: 'planned', files: [SERVER, AUTH] });
  });
  it('a covered unit needs reviewed paths, every item verdict and a tree; a full one passes', () => {
    expect(A.validateUnit(coveredUnit(), { itemIds: ITEMS }).state).toBe('covered');
    expect(() => A.validateUnit(coveredUnit({ reviewed: [] }), { itemIds: ITEMS })).toThrow(/reviewed/);
    expect(() => A.validateUnit(coveredUnit({ items: {} }), { itemIds: ITEMS })).toThrow(/items/);
    expect(() =>
      A.validateUnit(coveredUnit({ items: { 'SEC-AUTHZ-01': `ok@${AUTH}:41` } }), { itemIds: ITEMS }),
    ).toThrow(/missing SEC-AUTHZ-02/);
    expect(() => A.validateUnit(coveredUnit({ tree: undefined }), { itemIds: ITEMS })).toThrow(/tree/);
    expect(() => A.validateUnit(coveredUnit({ reviewed: ['other/x.js'] }), { itemIds: ITEMS })).toThrow(/reviewed/);
  });
  it('a covered unit cannot hold a finding item; a finding unit needs one and a fingerprint', () => {
    expect(() => A.validateUnit(findingUnit({ state: 'covered', fingerprints: [] }), { itemIds: ITEMS })).toThrow(
      /finding/,
    );
    expect(A.validateUnit(findingUnit(), { itemIds: ITEMS }).state).toBe('finding');
    expect(() => A.validateUnit(findingUnit({ fingerprints: [] }), { itemIds: ITEMS })).toThrow(/fingerprints/);
    expect(() => A.validateUnit(findingUnit({ fingerprints: ['CWE-862:x.js:12'] }), { itemIds: ITEMS })).toThrow(
      /fingerprint/,
    );
  });
  it('blocked, not_applicable, out_of_scope and deferred need a reason; planned needs nothing', () => {
    for (const state of ['blocked', 'not_applicable', 'out_of_scope', 'deferred']) {
      expect(() => A.validateUnit({ id: UNIT, state }, { itemIds: ITEMS })).toThrow(/reason/);
      expect(A.validateUnit({ id: UNIT, state, reason: 'why' }, { itemIds: ITEMS }).state).toBe(state);
    }
    expect(A.validateUnit({ id: UNIT, state: 'planned' }).state).toBe('planned');
    expect(() => A.validateUnit({ id: UNIT, state: 'done' })).toThrow(/state/);
    expect(() => A.validateUnit({ id: 'nope', state: 'planned' })).toThrow(/id/);
    expect(() => A.validateUnit({ id: UNIT, state: 'planned', carried: true })).toThrow(/carried/);
  });
  it('L2: every file of a unit lies under the part of its id', () => {
    expect(() => A.validateUnit({ id: UNIT, state: 'planned', files: [SERVER, 'src/api/db.js'] })).toThrow(
      /files.*not under the part/,
    );
    expect(() => A.validateUnit(coveredUnit({ files: ['src/api/db.js'], reviewed: ['src/api/db.js'] }), { itemIds: ITEMS })).toThrow(
      /part/,
    );
    expect(A.validateUnit({ id: 'sec:.:SUPPLY', state: 'planned', files: ['README.md'] }).state).toBe('planned');
  });
  it('a re-run carries a covered unit only with the same tree and the same items', () => {
    const prev = coveredUnit();
    expect(A.carryUnit(prev, { tree: prev.tree, itemIds: ITEMS })).toEqual({
      unit: { ...prev, carried: true },
      why: 'unchanged',
    });
    const changed = A.carryUnit(prev, { tree: 'f'.repeat(16), itemIds: ITEMS });
    expect(changed).toEqual({ unit: { id: UNIT, state: 'planned', files: prev.files }, why: 'tree-changed' });
    expect(A.carryUnit(prev, { tree: prev.tree, itemIds: [...ITEMS, 'SEC-AUTHZ-04'] }).why).toBe('checklist-changed');
    expect(A.carryUnit({ id: UNIT, state: 'blocked', reason: 'x' }, { tree: prev.tree, itemIds: ITEMS }).why).toBe(
      'not-covered',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Criterion 2: a finding without CWE, path or evidence is refused; only confirmed gets a severity.
// ---------------------------------------------------------------------------------------------------------------
describe('fingerprints', () => {
  it('builds and parses <CWE or class>:<path>:<symbol>', () => {
    expect(A.fingerprint({ cwe: 'CWE-862', path: SERVER, symbol: 'handleApprove' })).toBe(FP);
    expect(A.fingerprint({ class: 'access-control', path: SERVER, symbol: 'handleApprove' })).toBe(
      `access-control:${SERVER}:handleApprove`,
    );
    expect(A.parseFingerprint(FP)).toEqual({ kind: 'CWE-862', path: SERVER, symbol: 'handleApprove' });
  });
  it('never holds a line number, whitespace or an unknown kind', () => {
    for (const bad of [`CWE-862:${SERVER}:236`, `CWE-862:${SERVER}:handle Approve`, `CWE-862:${SERVER}`, `High:${SERVER}:x`, `CWE-862:../x.js:x`]) {
      expect(A.parseFingerprint(bad)).toBeNull();
    }
    expect(() => A.fingerprint({ cwe: 'CWE-862', path: SERVER, symbol: '236' })).toThrow(/symbol/);
  });
});

describe('the finding record (criterion 2)', () => {
  it('a full confirmed finding passes, with status open by default', () => {
    const f = A.makeFinding(confirmed());
    expect(f).toMatchObject({ fingerprint: FP, verdict: 'confirmed', status: 'open', severity: 'H' });
  });
  it('refuses a finding without a CWE', () => {
    expect(() => A.makeFinding(confirmed({ cwe: undefined }))).toThrow(/cwe/);
    expect(() => A.makeFinding(confirmed({ cwe: '862' }))).toThrow(/cwe/);
    expect(() => A.makeFinding(needsValidation({ cwe: '' }))).toThrow(/cwe/);
  });
  it('refuses a finding without a path (no trace, a trace step without a file or line, a path outside the repo)', () => {
    expect(() => A.makeFinding(confirmed({ trace: undefined }))).toThrow(/trace/);
    expect(() => A.makeFinding(confirmed({ trace: [] }))).toThrow(/trace/);
    expect(() => A.makeFinding(confirmed({ trace: [{ kind: 'sink', line: 3 }] }))).toThrow(/trace\[0\]\.file/);
    expect(() => A.makeFinding(confirmed({ trace: [{ kind: 'sink', file: SERVER }] }))).toThrow(/trace\[0\]\.line/);
    expect(() => A.makeFinding(confirmed({ trace: [{ kind: 'sink', file: '../x.js', line: 1 }] }))).toThrow(/trace/);
    // The fingerprint names a file the trace never reaches: not source-derived.
    expect(() => A.makeFinding(confirmed({ fingerprint: `CWE-862:${AUTH}:check` }))).toThrow(/fingerprint/);
  });
  it('refuses a finding without evidence for its verdict', () => {
    expect(() => A.makeFinding(confirmed({ exploit: '' }))).toThrow(/exploit/);
    expect(() => A.makeFinding(needsValidation({ blockers: [] }))).toThrow(/blockers/);
    expect(() => A.makeFinding(needsValidation({ validation_plan: undefined }))).toThrow(/validation_plan/);
    expect(() => A.makeFinding(confirmed({ verdict: 'rejected', severity: undefined, severity_reason: undefined }))).toThrow(
      /rejection_reason/,
    );
  });
  it('only confirmed gets a severity', () => {
    expect(() => A.makeFinding(confirmed({ severity: undefined }))).toThrow(/severity/);
    expect(() => A.makeFinding(confirmed({ severity: 'critical' }))).toThrow(/severity/);
    expect(() => A.makeFinding(confirmed({ severity_reason: '' }))).toThrow(/severity_reason/);
    expect(() => A.makeFinding(needsValidation({ severity: 'L' }))).toThrow(/severity/);
    expect(() => A.makeFinding(needsValidation({ severity_reason: 'x' }))).toThrow(/severity/);
    const rejected = confirmed({ verdict: 'rejected', rejection_reason: 'the key is checked in the router' });
    expect(() => A.makeFinding(rejected)).toThrow(/severity/);
    const nv = A.makeFinding(needsValidation());
    expect(nv.severity).toBeUndefined();
    expect(nv.status).toBe('open');
  });
  it('a rejected claim is never open', () => {
    const r = confirmed({ verdict: 'rejected', rejection_reason: 'checked in the router', severity: undefined, severity_reason: undefined });
    expect(A.makeFinding(r).status).toBe('false-positive');
    expect(() => A.makeFinding({ ...r, status: 'open' })).toThrow(/status/);
  });
  it('refuses unknown fields, a bad unit, item or verdict, and makes text one line', () => {
    expect(() => A.makeFinding(confirmed({ score: 9 }))).toThrow(/score/);
    expect(() => A.makeFinding(confirmed({ unit: 'nope' }))).toThrow(/unit/);
    expect(() => A.makeFinding(confirmed({ checklist_item: 'authz' }))).toThrow(/checklist_item/);
    expect(() => A.makeFinding(confirmed({ verdict: 'maybe' }))).toThrow(/verdict/);
    expect(A.makeFinding(confirmed({ title: 'two\nlines\u0000 here' })).title).toBe('two lines here');
  });
  it('M1: refuses a fingerprint path outside the unit of the finding', () => {
    // The trace reaches src/api/db.js, but the unit is the queue-board part: a review of an unrelated unit would close it.
    const outside = confirmed({
      fingerprint: 'CWE-862:src/api/db.js:rawQuery',
      trace: [...confirmed().trace, { kind: 'sink', file: 'src/api/db.js', line: 9 }],
    });
    expect(() => A.makeFinding(outside)).toThrow(/outside its unit/);
    expect(A.makeFinding({ ...outside, unit: 'sec:src/api:AUTHZ' }).fingerprint).toBe('CWE-862:src/api/db.js:rawQuery');
    expect(A.makeFinding({ ...outside, unit: 'sec:.:AUTHZ' }).unit).toBe('sec:.:AUTHZ');
  });
  it('L1: the fingerprint kind is the record\'s cwe or class', () => {
    expect(() => A.makeFinding(confirmed({ fingerprint: `CWE-89:${SERVER}:handleApprove` }))).toThrow(/kind/);
    expect(() => A.makeFinding(confirmed({ fingerprint: `injection:${SERVER}:handleApprove` }))).toThrow(/kind/);
    expect(A.makeFinding(confirmed({ fingerprint: `access-control:${SERVER}:handleApprove` })).class).toBe('access-control');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Criterion 3: the diff of two runs gives new / still open / fixed / not re-checked; fixed needs a re-check.
// ---------------------------------------------------------------------------------------------------------------
describe('diffRuns (criterion 3)', () => {
  const UNIT2 = 'sec:src/api:INJECTION';
  const FP2 = 'CWE-89:src/api/db.js:rawQuery';
  const FP3 = 'CWE-22:src/api/files.js:readUpload';
  const FP4 = 'CWE-78:src/api/run.js:spawnShell';
  const f = (fingerprint: string, unit: string, file: string, over: Record<string, unknown> = {}) =>
    A.makeFinding(
      confirmed({
        fingerprint,
        unit,
        cwe: fingerprint.split(':')[0],
        checklist_item: unit === UNIT ? 'SEC-AUTHZ-01' : 'SEC-INJ-01',
        trace: [{ kind: 'sink', file, line: 7 }],
        ...over,
      }),
    );
  const oldRun = {
    units: [findingUnit(), { id: UNIT2, state: 'finding' }],
    findings: [f(FP, UNIT, SERVER), f(FP2, UNIT2, 'src/api/db.js'), f(FP3, UNIT2, 'src/api/files.js')],
  };

  it('sorts every fingerprint into one bucket', () => {
    const newRun = {
      // UNIT was reviewed again (fresh answer); UNIT2 was not reached this run.
      units: [coveredUnit({ state: 'finding', items: { ...coveredUnit().items, 'SEC-AUTHZ-02': 'finding' }, fingerprints: [FP4] }), { id: UNIT2, state: 'planned' }],
      findings: [f(FP4, UNIT, SERVER, { fingerprint: `CWE-78:${SERVER}:spawnShell`, cwe: 'CWE-78' }), f(FP2, UNIT2, 'src/api/db.js')],
    };
    const d = A.diffRuns(oldRun, newRun);
    expect(d.new.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([`CWE-78:${SERVER}:spawnShell`]);
    expect(d.still_open.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([FP2]);
    expect(d.fixed.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([FP]);
    expect(d.not_rechecked.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([FP3]);
    expect(d.counts).toEqual({ new: 1, still_open: 1, fixed: 1, not_rechecked: 1, dismissed: 0 });
  });
  it('an absent finding is fixed only when its unit was reviewed again in the new run', () => {
    const notReached = { units: [{ id: UNIT, state: 'in_progress' }], findings: [] };
    expect(A.diffRuns({ units: [findingUnit()], findings: [f(FP, UNIT, SERVER)] }, notReached).not_rechecked).toHaveLength(1);
    const carried = { units: [coveredUnit({ carried: true })], findings: [] };
    expect(A.diffRuns({ units: [findingUnit()], findings: [f(FP, UNIT, SERVER)] }, carried).fixed).toHaveLength(0);
    const missing = { units: [], findings: [] };
    expect(A.diffRuns({ units: [findingUnit()], findings: [f(FP, UNIT, SERVER)] }, missing).not_rechecked).toHaveLength(1);
    const blocked = { units: [{ id: UNIT, state: 'blocked', reason: 'x' }], findings: [] };
    expect(A.diffRuns({ units: [findingUnit()], findings: [f(FP, UNIT, SERVER)] }, blocked).not_rechecked).toHaveLength(1);
    const rechecked = { units: [coveredUnit()], findings: [] };
    expect(A.diffRuns({ units: [findingUnit()], findings: [f(FP, UNIT, SERVER)] }, rechecked).fixed).toHaveLength(1);
  });
  it('a record marked fixed without a re-check is not re-checked; accepted risk and rejected are dismissed', () => {
    const marked = { units: [{ id: UNIT, state: 'planned' }], findings: [f(FP, UNIT, SERVER, { status: 'fixed' })] };
    const d = A.diffRuns({ units: [], findings: [f(FP, UNIT, SERVER)] }, marked);
    expect(d.fixed).toHaveLength(0);
    expect(d.not_rechecked).toHaveLength(1);
    const accepted = { units: [coveredUnit()], findings: [f(FP, UNIT, SERVER, { status: 'accepted-risk' })] };
    expect(A.diffRuns({ units: [], findings: [f(FP, UNIT, SERVER)] }, accepted).dismissed).toHaveLength(1);
  });
  it('M1: a finding whose fingerprint path is outside its unit is never fixed by a re-review of that unit', () => {
    // A record from disk (written before makeFinding checked this): the unit is UNIT, the path is in src/api.
    const stray = { ...f(FP2, UNIT2, 'src/api/db.js'), unit: UNIT };
    const d = A.diffRuns({ units: [findingUnit()], findings: [stray] }, { units: [coveredUnit()], findings: [] });
    expect(d.fixed).toHaveLength(0);
    expect(d.not_rechecked.map((x: { fingerprint: string }) => x.fingerprint)).toEqual([FP2]);
    // Under the part, but the file belongs to a deeper unit of the same section that was not reviewed again.
    const OUTER = 'sec:src:INJECTION';
    const old = { ...f(FP2, UNIT2, 'src/api/db.js'), unit: OUTER };
    const outerUnit = { id: OUTER, state: 'covered', files: ['src/main.js'], tree: 'a'.repeat(16), reviewed: ['src/main.js'], items: { 'SEC-INJ-01': 'n/a:x' } };
    const inner = { id: UNIT2, state: 'planned', files: ['src/api/db.js'] };
    const d2 = A.diffRuns({ units: [], findings: [old] }, { units: [outerUnit, inner], findings: [] });
    expect(d2.fixed).toHaveLength(0);
    expect(d2.not_rechecked).toHaveLength(1);
    // The same file gone from every unit and its unit reviewed again: nobody read the file, so it is not re-checked.
    const whole = { scope: ['.'], excluded: { extensions: [], globs: [], files: [] } };
    expect(A.diffRuns({ units: [], findings: [old] }, { run: whole, units: [outerUnit], findings: [] }).counts).toMatchObject({ fixed: 0, not_rechecked: 1 });
    expect(A.diffRuns({ units: [], findings: [old] }, { units: [outerUnit], findings: [] }).counts).toMatchObject({ fixed: 0, not_rechecked: 1 });
  });
  // reviewer-security#2:M1: a unit id is only a folder and a section, so a run over other files can answer the same id.
  // reviewer-security#3:M1: a file that is not listed is not known to be deleted, so only a file that was read counts.
  describe('a finding is fixed only when the new run read its file', () => {
    const ID = 'sec:.:AUTHZ';
    const [FILE, OTHER] = ['src/a/x.js', 'src/a/y.js'];
    const old = { units: [], findings: [f(`CWE-862:${FILE}:open`, ID, FILE)] };
    const left = (files: string[] = [], over: object = {}) => ({ extensions: ['css'], globs: [], files, ...over });
    /** The bucket of the finding after a new run whose one unit has these files. */
    const bucket = (run: object | undefined, files: string[], over: object = {}) => {
      const { counts } = A.diffRuns(old, { run, units: [{ id: ID, state: 'covered', files, reviewed: files, ...over }], findings: [] });
      return Object.keys(counts).filter((k) => counts[k]).join();
    };

    it.each([
      ['its file was moved', { scope: ['.'], excluded: left() }, ['src/b/x.js', OTHER]],
      ['its file is there but no longer tracked by git, so in no list', { scope: ['src/a'], excluded: left() }, [OTHER]],
      ['its path now has another case', { scope: ['.'], excluded: left() }, ['src/a/X.js', OTHER]],
      ['its file was deleted', { scope: ['.'], excluded: left() }, [OTHER]],
      ['the run was of another folder with the same unit id', { scope: ['src/b'], excluded: left() }, ['src/b/z.js']],
      ['the run was of a folder whose name starts the same', { scope: ['src/a/x'], excluded: left() }, ['src/a/x/z.js']],
      ['its file was left out with --exclude', { scope: ['.'], excluded: left([FILE], { globs: ['src/a/x.js'] }) }, [OTHER]],
      ['the run was of one other file', { scope: [OTHER], excluded: left() }, [OTHER]],
      ['its extension is now on the list of what is left out', { scope: ['.'], excluded: left([FILE], { extensions: ['css', 'js'] }) }, ['src/a/y.ts']],
      ['the run does not say what it left out', { scope: ['.'] }, [OTHER]],
      ['the list of what was left out has another form', { scope: ['.'], excluded: left([], { files: 'none' }) }, [OTHER]],
      ['the run does not say its scope', { excluded: left() }, [OTHER]],
      ['the run is not given', undefined, [OTHER]],
    ])('not re-checked when %s', (_what, run, files) => {
      expect(bucket(run, files)).toBe('not_rechecked');
    });

    it('not re-checked when its file is in the unit but not among the files that were read, or the answer is shallow', () => {
      const run = { scope: ['.'], excluded: left() };
      expect(bucket(run, [FILE, OTHER], { reviewed: [OTHER] })).toBe('not_rechecked');
      expect(bucket(run, [FILE, OTHER], { shallow: true })).toBe('not_rechecked');
    });

    it('fixed when its file was read again and the finding is gone', () => {
      expect(bucket({ scope: ['.'], excluded: left() }, [FILE, OTHER])).toBe('fixed');
      expect(bucket({ scope: [FILE], excluded: left() }, [FILE])).toBe('fixed');
      expect(bucket(undefined, [FILE])).toBe('fixed');
    });
  });
  it('priorFindings: a record of the prior run wins over the open copy in unchecked, unless it is marked fixed', () => {
    const open = f(FP, UNIT, SERVER);
    const statuses = (findings: object[]) => A.priorFindings({ unchecked: [open] }, findings).map((x: { status: string }) => x.status);
    expect(statuses([f(FP, UNIT, SERVER, { status: 'accepted-risk' })])).toEqual(['accepted-risk']);
    expect(statuses([f(FP, UNIT, SERVER, { status: 'false-positive' })])).toEqual(['false-positive']);
    expect(statuses([f(FP, UNIT, SERVER, { status: 'fixed' })])).toEqual(['open']);
    expect(statuses([])).toEqual(['open']);
  });
  it('rejected claims in the old run are never counted as open', () => {
    const rej = f(FP, UNIT, SERVER, { verdict: 'rejected', rejection_reason: 'x', severity: undefined, severity_reason: undefined, exploit: undefined });
    const d = A.diffRuns({ units: [], findings: [rej] }, { units: [coveredUnit()], findings: [] });
    expect(d.counts).toEqual({ new: 0, still_open: 0, fixed: 0, not_rechecked: 0, dismissed: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Criterion 4: the SARIF 2.1.0 export validates against the required fields.
// ---------------------------------------------------------------------------------------------------------------
describe('SARIF 2.1.0 export (criterion 4)', () => {
  const rules = [{ id: 'SEC-AUTHZ-01', text: 'Every state change checks the caller permission server-side.', cwe: ['CWE-862', 'CWE-863'] }];
  const findings = [
    A.makeFinding(confirmed()),
    A.makeFinding(needsValidation({ fingerprint: `CWE-863:${SERVER}:handleReject`, cwe: 'CWE-863' })),
    A.makeFinding(confirmed({ fingerprint: `CWE-862:${SERVER}:handleUndo`, status: 'accepted-risk', severity: 'M' })),
    A.makeFinding(confirmed({ fingerprint: `CWE-862:${SERVER}:handleOld`, verdict: 'rejected', rejection_reason: 'x', severity: undefined, severity_reason: undefined })),
  ];
  const doc = A.toSarif({ runId: 'AU-SEC-20261206', lens: 'sec', findings, rules, toolVersion: '1.2.3' });

  it('validates against the required fields', () => {
    expect(A.validateSarif(doc)).toEqual([]);
    expect(doc.version).toBe('2.1.0');
    expect(doc.runs[0].tool.driver.name).toBeTruthy();
  });
  it('maps the record as the contract says', () => {
    const results = doc.runs[0].results;
    expect(results).toHaveLength(3); // the rejected claim is not exported
    const byFp = Object.fromEntries(results.map((r: { partialFingerprints: Record<string, string> }) => [r.partialFingerprints['ravenseat/v1'], r]));
    const c = byFp[FP];
    expect(c).toMatchObject({ ruleId: 'SEC-AUTHZ-01', ruleIndex: 0, level: 'error', kind: 'fail' });
    expect(c.locations[0].physicalLocation).toEqual({ artifactLocation: { uri: SERVER, uriBaseId: '%SRCROOT%' }, region: { startLine: 236 } });
    expect(c.codeFlows[0].threadFlows[0].locations).toHaveLength(2);
    const nv = byFp[`CWE-863:${SERVER}:handleReject`];
    expect(nv).toMatchObject({ kind: 'review', level: 'none' });
    expect(byFp[`CWE-862:${SERVER}:handleUndo`].suppressions).toEqual([{ kind: 'external', status: 'accepted', justification: 'accepted-risk' }]);
    expect(byFp[`CWE-862:${SERVER}:handleUndo`].level).toBe('warning');
    expect(doc.runs[0].tool.driver.rules[0].properties.tags).toEqual(['CWE-862', 'CWE-863']);
  });
  it('takes the baseline state from a diff, and a fixed finding is exported as absent', () => {
    const oldRun = { units: [findingUnit()], findings: [A.makeFinding(confirmed({ fingerprint: `CWE-862:${SERVER}:handleGone` }))] };
    const newRun = { units: [coveredUnit({ state: 'finding', items: { ...coveredUnit().items, 'SEC-AUTHZ-01': 'finding' }, fingerprints: [FP] })], findings: [A.makeFinding(confirmed())] };
    const diff = A.diffRuns(oldRun, newRun);
    const out = A.toSarif({ runId: 'AU-SEC-20261207', lens: 'sec', findings: newRun.findings, rules, diff });
    expect(A.validateSarif(out)).toEqual([]);
    const states = out.runs[0].results.map((r: { baselineState: string }) => r.baselineState).sort();
    expect(states).toEqual(['absent', 'new']);
  });
  it('M3: keeps every open finding whose unit was not reviewed again, as unchanged', () => {
    const UNIT2 = 'sec:src/api:INJECTION';
    const stale = A.makeFinding(
      confirmed({ fingerprint: 'CWE-89:src/api/db.js:rawQuery', cwe: 'CWE-89', unit: UNIT2, checklist_item: 'SEC-INJ-01', trace: [{ kind: 'sink', file: 'src/api/db.js', line: 7 }] }),
    );
    const oldRun = { units: [findingUnit(), { id: UNIT2, state: 'finding' }], findings: [A.makeFinding(confirmed()), stale] };
    // UNIT2 not reached this run; its finding is also marked fixed by hand, which is no re-check.
    const newRun = {
      units: [findingUnit(), { id: UNIT2, state: 'planned' }],
      findings: [A.makeFinding(confirmed()), { ...stale, status: 'fixed' }],
    };
    const diff = A.diffRuns(oldRun, newRun);
    expect(diff.counts.not_rechecked).toBe(1);
    const out = A.toSarif({ runId: 'AU-SEC-20261207', lens: 'sec', findings: newRun.findings, rules, diff });
    expect(A.validateSarif(out)).toEqual([]);
    const byFp = Object.fromEntries(out.runs[0].results.map((r: { partialFingerprints: Record<string, string> }) => [r.partialFingerprints['ravenseat/v1'], r]));
    expect(Object.keys(byFp).sort()).toEqual([FP, 'CWE-89:src/api/db.js:rawQuery'].sort());
    expect(byFp['CWE-89:src/api/db.js:rawQuery']).toMatchObject({ baselineState: 'unchanged', properties: { status: 'open' } });
    expect(byFp[FP].baselineState).toBe('unchanged');
  });
  it('L3: encodes each uri segment, so # and ? stay part of the path', () => {
    const file = 'src/a#b/c?d e.js';
    const odd = A.makeFinding(confirmed({ fingerprint: `CWE-862:${file}:x`, unit: 'sec:src:AUTHZ', trace: [{ kind: 'sink', file, line: 1 }] }));
    const loc = A.toSarif({ findings: [odd] }).runs[0].results[0].locations[0].physicalLocation.artifactLocation;
    expect(loc.uri).toBe('src/a%23b/c%3Fd%20e.js');
  });
  it('the validator finds what is missing or inconsistent', () => {
    const broken = JSON.parse(JSON.stringify(doc));
    delete broken.version;
    broken.runs[0].tool.driver.name = '';
    broken.runs[0].results[0].message = {};
    broken.runs[0].results[0].locations[0].physicalLocation.region.startLine = 0;
    broken.runs[0].results[0].ruleIndex = 7;
    broken.runs[0].results[1].level = 'error';
    broken.runs[0].results[1].kind = 'review';
    const errors = A.validateSarif(broken).join('\n');
    expect(errors).toMatch(/version/);
    expect(errors).toMatch(/driver\.name/);
    expect(errors).toMatch(/message/);
    expect(errors).toMatch(/startLine/);
    expect(errors).toMatch(/ruleIndex/);
    expect(errors).toMatch(/kind/);
    expect(A.validateSarif(null)).not.toEqual([]);
    expect(A.validateSarif({ version: '2.1.0', runs: [] })).toEqual([]);
  });
  it('is the same document for the same input', () => {
    expect(JSON.stringify(A.toSarif({ runId: 'AU-SEC-20261206', lens: 'sec', findings: [...findings].reverse(), rules, toolVersion: '1.2.3' }))).toBe(JSON.stringify(doc));
  });
});

describe('run ids', () => {
  it('AU-<LENS>-<yyyymmdd>, with a counter for a second run that day', () => {
    expect(A.runId('sec', new Date('2026-12-06T23:30:00Z'))).toBe('AU-SEC-20261206');
    expect(A.runId('sec', new Date('2026-12-06T10:00:00Z'), 2)).toBe('AU-SEC-20261206-2');
    expect(A.isRunId('AU-SEC-20261206')).toBe(true);
    expect(A.isRunId('AU-sec-2026')).toBe(false);
  });
});
